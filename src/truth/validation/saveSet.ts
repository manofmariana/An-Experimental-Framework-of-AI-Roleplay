/**
 * validateSaveSet：两级校验的第二级。
 *
 * 第一级 = 各 File codec（单文件 JSON/版本/字段类型，readSaveSet 内逐文件过 schema）；
 * 本级 = 完整加载一个 Generation 后的跨文件不变量，失败抛 SaveLoadError("invariant")。
 *
 * 只校验"可提交态"（步边界的完整状态），不校验步中临时态：
 * GenerationRepository 在 commit 重读临时目录后与 loadCurrent/loadPrevious 加载时调用，
 * 与文件 codec 同一入口，保证任何外部可观察到的 Generation 都过同一套校验。
 *
 * v1 检查项全部提取自现状不变量；规则/UI/schema 引用闭包校验待对应实体存在后再补。
 * 动作定义（公共 world.actions + 各角色私有 characters.{cid}.actions）按档内变量模板
 * 做一次完整编译（八键必填 + 可选 required_abilities/公式闭包/路径口径/作用域名字唯一，
 * 所需能力须在档内能力注册表登记）；技能数组
 * （characters.{cid}.skills）按档内模板解码并校验角色内名字唯一。
 * 玩家模型不写死 C0：多个 isPlayer:true 合法（建档期恰一玩家检查是创建规则，
 * 留在 charactersStore.fromManifests，不是存档不变量）。
 *
 * 纯函数零 IO；依赖方向 = truth 内部（SaveSet 类型经 type-import，无运行时环）。
 */
import type { SaveSet } from "../generationRepository.js";
import { parseAbilitiesRegistryOrEmpty, type AbilitiesRegistry } from "../../vars/abilities.js";
import { evalTagsPool } from "../../vars/derived.js";
import { parseEffectsRegistry } from "../../vars/effects.js";
import { characterEvalScope, unitTierOfTree, validateFrameworkTree } from "../../vars/systemChar.js";
import { parseVarsTemplate, type VarsTemplate } from "../../vars/template.js";
import { isTerminalInstance, validateRequiredNodes } from "../../vars/tree.js";
import { isValidLorebookId } from "../../types.js";
import { compileActionScopes } from "../actionsStore.js";
import { compileAllCharacterSkills } from "../skillsStore.js";
import { parseTriggersRegistry } from "../../vars/triggers.js";
import { parsePendingUiEvents, parseUiEventsRegistry } from "../../vars/uiEvents.js";
import { SaveLoadError } from "./errors.js";

/** 角色表键：C0 或 C+非零编号（去 @ 归一化后的落盘形态）。 */
const CID_KEY_PATTERN = /^C(?:0|[1-9]\d*)$/;
/** pipeline/archive 步 kind 的角色步前缀（character:{cid}）。 */
const CHARACTER_KIND_PREFIX = "character:";

function invariant(message: string): never {
  throw new SaveLoadError("invariant", `存档不变量不满足：${message}`);
}

/** ① pipeline：seq 非负整数；current 与 seq/archive 的对应关系。 */
function checkPipeline(save: SaveSet): void {
  const pipeline = save.sys.pipeline;
  const archive = save.archive;
  if (!Number.isInteger(pipeline.seq) || pipeline.seq < 0) {
    invariant(`pipeline.seq 必须为非负整数，实为 ${String(pipeline.seq)}`);
  }
  if (pipeline.current === null) {
    if (pipeline.seq !== 0) {
      invariant(`无进行中步骤（current=null）时 pipeline.seq 必须为 0，实为 ${pipeline.seq}`);
    }
    const nonOpening = archive.filter((entry) => !(entry.seq === 0 && entry.kind === "opening"));
    if (nonOpening.length > 0) {
      invariant(`无进行中步骤（current=null）时 archive 必须为空，实有 ${nonOpening.length} 条`);
    }
  } else if (pipeline.current.seq !== pipeline.seq) {
    invariant(`进行中步骤 seq（${pipeline.current.seq}）≠ pipeline.seq（${pipeline.seq}）`);
  }
}

/** ② archive：允许开局唯一一条 seq=0 opening；其余条目 seq ≥1 整数、严格递增；current 非空时不得触及进行中步骤 seq。 */
function checkArchive(save: SaveSet): void {
  const archive = save.archive;
  const pipeline = save.sys.pipeline;
  let previous = -1;
  for (const entry of archive) {
    const isOpening = entry.seq === 0 && entry.kind === "opening";
    if (!isOpening && (!Number.isInteger(entry.seq) || entry.seq < 1)) {
      invariant(`archive 条目 seq 必须为 ≥1 整数，实为 ${String(entry.seq)}`);
    }
    if (entry.seq <= previous) {
      invariant(`archive 条目 seq 必须严格递增：${entry.seq} 出现在 ${previous} 之后`);
    }
    if (pipeline.current !== null && entry.seq > pipeline.seq - 1) {
      invariant(`archive 条目 seq（${entry.seq}）越界：不得 ≥ 进行中步骤 seq（${pipeline.seq}）`);
    }
    previous = entry.seq;
  }
}

/** ③ events：id 非空且全局唯一；opening 事件允许 seq=0，其余 seq ≥1 整数（回溯截断锚）。
 *  不设 ≤ pipeline.seq 上界：状态直编允许用户整体替换事件表（loop.ts applyDirectEdit），
 *  注入事件的 seq 由用户给定，可超过当前 pipeline.seq——这是合法可提交态，
 *  回溯按"seq ≤ target 保留"口径截断，不依赖该上界。 */
function checkEvents(save: SaveSet): void {
  const seen = new Set<string>();
  for (const event of save.events) {
    if (event.id.value === "") invariant("事件 id 不能为空");
    if (seen.has(event.id.value)) invariant(`事件 id 重复: ${event.id.value}`);
    seen.add(event.id.value);
    const isOpening = event.seq.value === 0 && event.kind.value === "opening";
    if (!isOpening && (!Number.isInteger(event.seq.value) || event.seq.value < 1)) {
      invariant(`事件 ${event.id.value} 的 seq 必须为 ≥1 整数，实为 ${String(event.seq.value)}`);
    }
  }
}

/** ④ 引用闭包：archive 角色步 cid 必须存在于角色表。 */
function checkReferences(save: SaveSet): void {
  const known = new Set(Object.keys(save.characters));
  for (const entry of save.archive) {
    if (!entry.kind.startsWith(CHARACTER_KIND_PREFIX)) continue;
    const cid = entry.kind.slice(CHARACTER_KIND_PREFIX.length);
    if (!known.has(cid)) invariant(`archive 角色步引用未知角色: ${cid}（${entry.kind}）`);
  }
}

/** ⑤ 角色表键形：C0 或 C+非零编号。多个 isPlayer:true 合法（玩家集合不写死 C0）。 */
function checkCharacters(save: SaveSet): void {
  for (const cid of Object.keys(save.characters)) {
    if (!CID_KEY_PATTERN.test(cid)) {
      invariant(`非法角色 CID 键: ${JSON.stringify(cid)}（必须匹配 C0 或 C+非零编号）`);
    }
  }
}

/** ⑥ lore：书本 ID 合法；同书本内 entries id 唯一；changelog seq 为整数且 bookId 合法（回滚锚）。 */
function checkLore(save: SaveSet): void {
  for (const [bookId, entries] of Object.entries(save.lores.books)) {
    if (!isValidLorebookId(bookId)) invariant(`非法世界书 id: ${bookId}`);
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.id.value)) invariant(`lore 条目 id 重复（${bookId}）: ${entry.id.value}`);
      seen.add(entry.id.value);
    }
  }
  for (const change of save.lores.changelog) {
    if (!isValidLorebookId(change.bookId)) {
      invariant(`lore changelog bookId 非法: ${change.bookId}`);
    }
    if (!Number.isInteger(change.seq)) {
      invariant(`lore changelog seq 必须为整数，实为 ${String(change.seq)}`);
    }
  }
}

/**
 * ⑦ 对象侧 TAG 池（has_tag）：按档内模板重算全部角色有效池并与存值逐名比对
 *（cid/location/channel 常驻池与升级/余额派生项的写路径漏挂安全网——池小、角色少，
 * 每次提交重算可承受）。
 * 求值作用域 = 该角色的整棵树 + 只读 time 分支（与级联同一作用域）；模板由整档校验
 * 入口解析一次后传入（含 scan 绑定的模板需要数值规则注册表）。
 */
function checkTagsPools(save: SaveSet, template: VarsTemplate): void {
  for (const [cid, tree] of Object.entries(save.characters)) {
    const expected = evalTagsPool(
      characterEvalScope(tree as Record<string, unknown>, save.world),
      template.character,
      save.world,
    );
    const shell: unknown = tree["has_tag"];
    const actual = isTerminalInstance(shell) ? shell.value : undefined;
    if (!Array.isArray(actual) || JSON.stringify(actual) !== JSON.stringify(expected)) {
      invariant(`角色 ${cid} 的 has_tag 池与档内模板重算值不一致`);
    }
  }
}

/**
 * ⑧ actions：公共 world.actions + 各角色私有 characters.{cid}.actions 按档内模板完整编译——严格键、
 * 来源内 id/name 唯一、私有名不得与公共名重名（跨角色私有可同名）、
 * 公式闭包、路径口径、时间分支与通配禁用、所需能力已在能力注册表登记。
 * 失败 = 拒绝提交/加载。
 */
function checkActions(save: SaveSet, template: VarsTemplate, abilitiesRegistry: AbilitiesRegistry): void {
  try {
    compileActionScopes(save.world, save.characters, template, abilitiesRegistry);
  } catch (error) {
    invariant(`actions 语义校验失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * ⑨ skills：角色 characters.{cid}.skills 按档内模板解码（有实例无声明 = 拒），角色内 name 唯一。
 */
function checkSkills(save: SaveSet, template: VarsTemplate): void {
  try {
    compileAllCharacterSkills(save.characters, template);
  } catch (error) {
    invariant(`skills 语义校验失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * ⑪ triggers：档内触发器定义经 parseTriggersRegistry（合并内置只读核心触发器、表达式/模板
 * 编译、防篡改）完整校验；违规即拒绝提交/加载。
 */
function checkTriggers(save: SaveSet): void {
  try {
    parseTriggersRegistry(save.sys.triggers);
  } catch (error) {
    invariant(`triggers 语义校验失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** ⑫ 界面事件：档内界面事件注册表与待处理界面事件严格解析，违规即拒绝提交/加载。 */
function checkUiEvents(save: SaveSet): void {
  try {
    parseUiEventsRegistry(save.sys.uiEventsRegistry);
    parsePendingUiEvents(save.sys.pending_ui_events ?? []);
  } catch (error) {
    invariant(`uiEvents 语义校验失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * ⑩ 角色框架字段：必须有节点存在性 + 类型之外的语义不变量（tools 名称唯一 /
 * methods A/V 非空无重复 / list CID、channel_role 枚举等）——装配/续档/直编与提交
 * 同一口径，可提交态不得携带非法框架字段。
 */
function checkFrameworkFields(save: SaveSet, template: VarsTemplate): void {
  for (const [cid, tree] of Object.entries(save.characters)) {
    const tier = unitTierOfTree(tree as Record<string, unknown>);
    try {
      validateRequiredNodes(`characters.${cid}`, template.character, tree, {
        ownerRoot: tree,
        worldRoot: save.world,
        tier,
      });
      validateFrameworkTree(tree as Record<string, unknown>, { tier });
    } catch (error) {
      invariant(`角色 ${cid} 框架字段非法：${error instanceof Error ? error.message : String(error)}`);
    }
    if (tier === "secondary") {
      const isPlayerNode = (tree as Record<string, unknown>)["isPlayer"];
      if (isTerminalInstance(isPlayerNode) && isPlayerNode.value === true) {
        invariant(`次级单位 ${cid} 不得标记为玩家 (isPlayer=true)`);
      }
      const channelNode = (tree as Record<string, unknown>)["channel"];
      if (isTerminalInstance(channelNode) && channelNode.value !== null) {
        invariant(`次级单位 ${cid} 不得持有频道 (channel=${String(channelNode.value)})`);
      }
    }
  }
}

/** 档内模板（vars-template + 数值规则注册表 + 能力注册表）解析；失败即 invariant。 */
function parseSaveTemplate(save: SaveSet, abilitiesRegistry?: AbilitiesRegistry): VarsTemplate {
  try {
    return parseVarsTemplate(
      save.sys.varsTemplate,
      parseEffectsRegistry(save.sys.effectsRegistry),
      abilitiesRegistry,
    );
  } catch (error) {
    invariant(`varsTemplate 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * 整档语义校验（可提交态）。任一违规即抛 SaveLoadError("invariant")，消息带具体违规项；
 * 通过则返回 void。检查顺序 = 上列编号顺序（pipeline → archive → events → 引用 → 角色表 →
 * lore → has_tag 池 → actions → skills → 角色框架字段）。
 */
export function validateSaveSet(save: SaveSet): void {
  checkPipeline(save);
  checkArchive(save);
  checkEvents(save);
  checkReferences(save);
  checkCharacters(save);
  checkLore(save);
  let abilitiesRegistry: AbilitiesRegistry;
  try {
    abilitiesRegistry = parseAbilitiesRegistryOrEmpty(save.sys.abilitiesRegistry);
  } catch (error) {
    invariant(`abilitiesRegistry 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const template = parseSaveTemplate(save, abilitiesRegistry);
  checkTagsPools(save, template);
  checkActions(save, template, abilitiesRegistry);
  checkSkills(save, template);
  checkFrameworkFields(save, template);
  checkTriggers(save);
  checkUiEvents(save);
}
