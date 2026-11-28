import { z } from "zod";
import type { CharacterManifest } from "../agents/character.js";
import { InitiativeSchema, LevelSchema, LocationSchema, PLAYER_CID, type RelationUpdate } from "../types.js";
import { evalTagsPool } from "../vars/derived.js";
import { characterEvalScope, characterFieldPolicy, type FieldPolicy } from "../vars/systemChar.js";
import { dotPathOf, parseAbsPath, type AbsPath, type ContainerDecl } from "../vars/template.js";
import {
  isTerminalInstance,
  normalizeInstance,
  TagMountSchema,
  validateRequiredNodes,
  type InstanceNode,
  type TerminalInstance,
} from "../vars/tree.js";
import { RelationsDataSchema, normalizeCid, type RelationEntry } from "./identity.js";
import { deleteByPath, getByPath, makeVarChange, setByPath, type VarChange } from "./varChanges.js";
import {
  cascadeRoot,
  characterStorePath,
  parseCharacterRest,
  splitCharacterSegments,
  type VarWriteDeps,
} from "./varWrite.js";
import type { WorldStore } from "./worldStore.js";

export const CharacterStateSchema = z.object({
  /** 自身 CID（建角时物化；与 characters 记录键同值；系统只读，deltas/varWrite 拒写） */
  cid: z.string().min(1),
  name: z.string().min(1), gender: z.string(), age: z.string(), personality: z.string().min(1),
  reaction: z.number(), location: LocationSchema,
  timer: z.number().int().finite().nonnegative().nullable(),
  /** 组编号（0 = 单人组；组位置不落盘，由 simulator 按组内先攻最高者派生） */
  group: z.number(),
  /** 最近先攻结果 {value, group}；组编号变化即重置（归 0 除外，留待召回复用） */
  initiative: InitiativeSchema.nullable(),
  /** 频道变量：跨地点联系的"通话中"标识（同一邀请同一 id；null = 无） */
  channel: z.number().nullable(),
  /** 已行动位（行动顺序表：行动置位、周期完成/后台重置清零） */
  acted: z.boolean(),
  /** 本回合已使用过自定义动作（每轮一次；与 acted 同点复位，默认 false） */
  action_used: z.boolean().default(false),
  /** 等级容器：current 当前等级 / upgraded 已兑现奖励的等级（账本；机制唯一写） */
  level: LevelSchema,
  /** 可分配点数账本（已发未花；升级事件发点、加点扣除，机制维护） */
  bonus: z.number().default(0),
  /** 全知权重（0-6；恒定系统字段，不开放白名单写通道） */
  omniscience: z.number().int().min(0).max(6).default(0),
  isPlayer: z.boolean(), relations: RelationsDataSchema,
  /** 在场位（程序维护：组弹出前台/入组 = true，结算进后台/离组 = false；vars 源对 false 者的全部末端虚拟挂载 fappear 六级） */
  appearance: z.boolean().default(false),
  long_term_memory: z.array(z.string()),
  /** 系统末端内容侧 TAG 侧车（系统分支末端路径 → {name, level}[]；只经直编修改，装配/直编时校验） */
  systemTags: z.record(z.string(), z.array(TagMountSchema)).default({}),
  /** 变量树（按 character 模板 normalize 后的形态：末端 = {value, tags, formula?} 外壳） */
  vars: z.record(z.string(), z.unknown()),
});
export type CharacterState = z.infer<typeof CharacterStateSchema>;
/** characters.json 文件 codec（schema_version 单点化后本文件不再盖章）。 */
export const CharactersFileSchema = z.object({
  characters: z.record(z.string(), CharacterStateSchema),
});
export type CharactersFile = z.infer<typeof CharactersFileSchema>;

const CHARACTER_VAR_KEYS = ["timer", "group", "initiative", "channel", "acted", "action_used", "level", "bonus", "location", "appearance"] as const;
export type CharacterVarPatch = Partial<Pick<CharacterState, (typeof CHARACTER_VAR_KEYS)[number]>>;

/**
 * manifest → 初始角色状态：vars 按 character 模板 normalize（简写展开）后
 * 物化 tags 池末端（union 初值，从投影实例取 cid/location/channel 系统字段）；
 * 其余从动末端由装配期整根级联物化。formulaRoot = 实例 formula 的同根解析基准
 * （合并后的 character 根，可绑系统字段与只读 time）。
 */
function fromManifest(
  manifest: CharacterManifest,
  startMinutes: number,
  characterDecl: ContainerDecl,
  formulaRoot?: ContainerDecl,
): CharacterState {
  const vars = normalizeInstance(
    manifest.vars,
    characterDecl,
    manifest.id,
    undefined,
    true,
    formulaRoot,
  ) as Record<string, unknown>;
  const state: CharacterState = {
    cid: manifest.id,
    name: manifest.name, gender: manifest.gender, age: manifest.age, personality: manifest.personality,
    reaction: manifest.reaction, location: manifest.location,
    timer: manifest.timer === null ? null : startMinutes + manifest.timer,
    group: manifest.group, initiative: manifest.initiative, channel: manifest.channel, acted: manifest.acted,
    action_used: false,
    level: manifest.level, bonus: 0, omniscience: manifest.omniscience, isPlayer: manifest.isPlayer, relations: manifest.relations,
    appearance: false,
    long_term_memory: [...manifest.initial_memories], systemTags: {}, vars,
  };
  vars["tags"] = {
    value: evalTagsPool(characterEvalScope(state), characterDecl),
    tags: [],
  } satisfies TerminalInstance;
  return state;
}

/**
 * 角色状态容器（纯内存，无 IO）：每次变异只改内存；
 * 落盘由 GenerationRepository 在步边界整代提交（存档 v6，唯一写盘出口）。
 */
export class CharactersStore {
  private data: Record<string, CharacterState>;
  /** 从动级联接线（world 时间源 + 档内模板依赖）；未接线 = 按 characterDecl 降级（裸 store 单测）。 */
  private cascade?: { world: WorldStore; deps: VarWriteDeps };

  /**
   * @param characterDecl 档内 character 作者声明子树（实例 normalize / 必须有节点存在性校验，
   *   以及未接线时级联的声明根）。
   */
  constructor(characters: Record<string, CharacterState>, readonly characterDecl?: ContainerDecl | undefined) {
    this.data = JSON.parse(JSON.stringify(characters)) as Record<string, CharacterState>;
    this.assertRequiredPresence();
  }

  /**
   * 级联接线：setVars（及关系/记忆/建角写入）后按合并 character 根整根级联，
   * 求值作用域 = 投影后的整棵树 + 只读 time 分支（来自 world.time）。
   */
  bindCascade(world: WorldStore, deps: VarWriteDeps): void {
    this.cascade = { world, deps };
  }

  /** clone 后重绑：档内模板依赖随接线复制，时间源换到 draft 的 world 实例。 */
  rebindCascade(world: WorldStore): void {
    if (this.cascade !== undefined) this.cascade = { world, deps: this.cascade.deps };
  }

  /**
   * 该角色根整根从动级联：接线后按合并 character 根 + 投影实例（含只读 time）求值，
   * 写回经低层 writeRaw（不再次触发级联）；未接线退回作者声明根（裸 store 单测，
   * 不注入 time→ time 绑定取不到值即跳过）。从动集合小，不做细粒度失效分析。
   */
  private cascadeCharacter(cid: string): VarChange[] {
    const declRoot = this.cascade?.deps.template.character ?? this.characterDecl;
    if (declRoot === undefined) return [];
    return cascadeRoot(
      declRoot,
      () => characterEvalScope(this.get(cid), this.cascade?.world.world),
      (path, shell) => this.writeRaw(cid, path, shell),
    );
  }

  /** 纯工厂：manifests → 初始角色表（建档校验：CID 不重复、C0 与 isPlayer 双向一致）。 */
  static fromManifests(
    manifests: CharacterManifest[],
    startMinutes: number,
    characterDecl: ContainerDecl,
    formulaRoot?: ContainerDecl,
  ): CharactersStore {
    const characters: Record<string, CharacterState> = {};
    for (const manifest of manifests) {
      if (characters[manifest.id] !== undefined) throw new Error(`重复角色 CID: ${manifest.id}`);
      if (manifest.id === PLAYER_CID && !manifest.isPlayer) throw new Error(`${PLAYER_CID} 必须标记为玩家`);
      if (manifest.id !== PLAYER_CID && manifest.isPlayer) throw new Error(`只有 ${PLAYER_CID} 可以标记为玩家: ${manifest.id}`);
      characters[manifest.id] = fromManifest(manifest, startMinutes, characterDecl, formulaRoot);
    }
    return new CharactersStore(characters, characterDecl);
  }

  /** 整代提交的写盘数据源（characters.json 的 characters 载荷）。 */
  saveData(): Record<string, CharacterState> {
    return this.data;
  }

  get(cid: string): CharacterState {
    const state = this.data[cid];
    if (!state) throw new Error(`未知角色 CID: ${cid}`);
    return state;
  }
  all(): Readonly<Record<string, CharacterState>> { return this.data; }

  /** 必须有节点存在性（作者声明子树；框架字段由 CharacterStateSchema 保证完整）。 */
  private assertRequiredPresence(): void {
    if (this.characterDecl === undefined) return;
    for (const [cid, state] of Object.entries(this.data)) {
      validateRequiredNodes(`characters.${cid}`, this.characterDecl, state.vars);
    }
  }

  /**
   * 框架字段写入的 typed 校验（writeVars / setVars 共用同一份 CharacterStateSchema）：
   * 把值落到状态副本的相对路径后整状态校验，返回归一化（zod 解析后）的值。
   */
  validateFieldValue(cid: string, rel: string, value: unknown): unknown {
    const state = this.get(cid);
    const head = rel.split(".")[0];
    if (head === undefined || !Object.hasOwn(CharacterStateSchema.shape, head)) {
      throw new Error(`非框架字段路径（characters.${cid}.${rel}）`);
    }
    const copy = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
    setByPath(copy, rel, JSON.parse(JSON.stringify(value ?? null)) as unknown);
    const parsed = CharacterStateSchema.safeParse(copy);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`框架字段值非法（characters.${cid}.${rel}）：${detail}`);
    }
    return getByPath(parsed.data, rel);
  }
  renderLongTerm(cid: string): string { return this.get(cid).long_term_memory.join("\n"); }

  /** 角色有效 TAG 名集（vars.tags 池末端 value = string[] 纯名集合；池缺失/形状异常返回 []）。 */
  tagNames(cid: string): string[] {
    const pool: unknown = this.get(cid).vars["tags"];
    if (typeof pool !== "object" || pool === null || Array.isArray(pool)) return [];
    const value: unknown = (pool as Record<string, unknown>)["value"];
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string");
  }

  /**
   * 低层写入口（varWrite / 从动级联写回专用：调用方负责校验与级联触发）。rest =
   * `characters.<cid>` 之后的规范点路径：首段命中框架字段 = CharacterState 的 typed 字段，
   * 否则 = 作者变量子树（存储落点由适配层映射）。值 = 该路径的整体新值；产出规范路径
   * VarChange。本入口不触发级联（级联自身写回经此，避免递归）；其余程序写走 setVars /
   * 单一写入口。
   */
  writeRaw(cid: string, rest: string, value: unknown): VarChange {
    if (rest === "") throw new Error(`角色路径缺少角色树内的字段段: ${cid}`);
    const state = this.get(cid);
    const storePath = characterStorePath(splitCharacterSegments(parseCharacterRest(rest)));
    const copy = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
    const before = getByPath(copy, storePath);
    setByPath(copy, storePath, value);
    this.data = { ...this.data, [cid]: copy as CharacterState };
    return makeVarChange(`characters.${cid}.${rest}`, before, value);
  }

  /**
   * 关系数组程序写（自由字段）：逐条落账后整根级联（relations 可为从动公式/附加 TAG 的依赖）。
   */
  updateRelations(cid: string, updates: RelationUpdate[]): VarChange[] {
    if (updates.length === 0) return [];
    const state = this.get(cid);
    const relations: RelationEntry[] = state.relations.map((entry) => ({ ...entry }));
    const changes: VarChange[] = [];
    for (const update of updates) {
      const target = normalizeCid(update.target);
      const index = relations.findIndex((entry) => entry.cid === target);
      const previous = index >= 0 ? relations[index] : undefined;
      const next: RelationEntry = { ...(previous ?? { cid: target }) };
      if (update.name !== undefined) next.name = update.name;
      if (update.impression !== undefined) next.impression = update.impression;
      const at = index >= 0 ? index : relations.length;
      if (index >= 0) relations[index] = next;
      else relations.push(next);
      changes.push(makeVarChange(`characters.${cid}.relations.${at}`, previous, next));
    }
    this.data = { ...this.data, [cid]: { ...state, relations } };
    changes.push(...this.cascadeCharacter(cid));
    return changes;
  }

  /** 长期记忆程序写（自由字段）：落账后整根级联（记忆末端可为从动公式的依赖）。 */
  appendLongTerm(cid: string, text: string): VarChange[] {
    const state = this.get(cid); const before = [...state.long_term_memory]; const after = [...before, text];
    this.data = { ...this.data, [cid]: { ...state, long_term_memory: after } };
    return [makeVarChange(`characters.${cid}.long_term_memory`, before, after), ...this.cascadeCharacter(cid)];
  }

  /**
   * 程序字段写通道（program）：timer/group/initiative/channel/acted/action_used/
   * level/bonus/location/appearance。每个键先过框架字段策略（同一份 CHARACTER_FIELD_POLICY）
   * 与 CharacterStateSchema typed 校验，再落 typed 字段；写后整根级联（tags 池与
   * 其他从动末端由级联按投影作用域维护，不设专用刷新通道）。
   */
  setVars(cid: string, patch: CharacterVarPatch): VarChange[] {
    const state = this.get(cid); const changes: VarChange[] = []; const next = { ...state } as Record<string, unknown>;
    for (const key of CHARACTER_VAR_KEYS) {
      const value = patch[key]; if (value === undefined) continue;
      const policy: FieldPolicy | undefined = characterFieldPolicy(key);
      if (policy === undefined) throw new Error(`setVars 只接受框架字段（characters.${cid}.${key}）`);
      const validated = this.validateFieldValue(cid, key, value);
      next[key] = JSON.parse(JSON.stringify(validated)) as unknown;
      changes.push(makeVarChange(`characters.${cid}.${key}`, state[key], validated));
    }
    if (changes.length > 0) {
      this.data = { ...this.data, [cid]: next as CharacterState };
      changes.push(...this.cascadeCharacter(cid));
    }
    return changes;
  }

  ensurePlayer(
    manifest: CharacterManifest,
    startMinutes: number,
    characterDecl: ContainerDecl,
    formulaRoot?: ContainerDecl,
  ): void {
    const existing = this.data[PLAYER_CID];
    if (existing !== undefined) {
      if (!existing.isPlayer) {
        this.data = { ...this.data, [PLAYER_CID]: { ...existing, isPlayer: true } };
      }
      return;
    }
    const player = fromManifest({ ...manifest, id: PLAYER_CID, isPlayer: true }, startMinutes, characterDecl, formulaRoot);
    validateRequiredNodes(`characters.${PLAYER_CID}`, characterDecl, player.vars);
    this.data = { ...this.data, [PLAYER_CID]: player };
    // 建角 = 程序写：初始从动末端按整根级联物化（tags 池已在 fromManifest 物化）
    this.cascadeCharacter(PLAYER_CID);
  }

  /**
   * 回溯一条角色域变更（规范路径 `characters.<cid>.<rest>`：首段命中框架字段 = typed 字段，
   * 否则 = 作者变量子树；`systemTags` 是存储侧车，原样落）。before_exists=false = 删除该路径。
   */
  revertChange(change: VarChange): void {
    let abs: AbsPath;
    try {
      abs = parseAbsPath(change.path);
    } catch {
      throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    }
    if (abs.root !== "characters") throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    const [cidSeg, ...rest] = abs.segments;
    if (cidSeg === undefined || cidSeg.kind !== "key") {
      throw new Error(`charactersStore 无法反向的路径: ${change.path}`);
    }
    const cid = cidSeg.key;
    const state = this.data[cid];
    if (!state) throw new Error(`charactersStore 反向时找不到角色: ${cid}`);
    const head = rest[0];
    // 系统末端 TAG 侧车是存储字段（不在变量树内），规范路径原样落
    const storePath =
      head !== undefined && head.kind === "key" && head.key === "systemTags"
        ? dotPathOf(rest)
        : characterStorePath(splitCharacterSegments(rest));
    const copy = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
    if (change.before_exists === false) deleteByPath(copy, storePath, 1);
    else setByPath(copy, storePath, change.before);
    this.data = { ...this.data, [cid]: copy as CharacterState };
  }

  /**
   * 数据整体替换（错误再同步/直编用：先校验，对象身份保持）。本入口是数据装载而非
   * 变量写：直编调用方在替换后显式跑整根级联（其余场景 = 恢复已级联过的 Generation）。
   */
  restoreSnapshot(characters: Record<string, CharacterState>): void {
    const parsed = z.record(z.string(), CharacterStateSchema).parse(JSON.parse(JSON.stringify(characters)));
    if (this.characterDecl !== undefined) {
      for (const [cid, state] of Object.entries(parsed)) {
        validateRequiredNodes(`characters.${cid}`, this.characterDecl, state.vars);
      }
    }
    this.data = parsed;
  }
}
