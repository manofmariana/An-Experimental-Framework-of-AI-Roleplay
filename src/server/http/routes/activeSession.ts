/**
 * activeSession 域路由（活跃会话真相层直接编辑 + 结构编辑档内副本通道）。
 *
 * PUT /api/session/state：薄壳转发 SessionCoordinator.applyDirectEdit（direct_edit 命令入队）；
 * 提交广播 = Coordinator onCommit → transition（前端输入权限立刻跟随 phase 变化）。
 * 错误映射：LLM 在途 → 409 SESSION_BUSY（toApiError 消息约定）；直编域校验失败
 * （payload 形状/角色集合一致性/store schema）一律 400 VALIDATION_ERROR。
 * body 可带可选 baseRevision（状态编辑器乐观并发闸）——非整数 → 400；
 * 与当前 revision 不符 → 409 REVISION_CONFLICT（Coordinator checkRevision）。
 * 成功应答附 revision（保存后的新 revision，前端保存不关窗时刷新闸值）。
 *
 * body 可带可选 sys {varsTemplate?, varsTags?, progression?}（世界页结构编辑档内模式）：
 * 原样并入直编载荷走同一通道（GameSession 侧并入 draft sys 根 → parseSys 严格解析 + normalize +
 * 从动级联 + baseRevision 乐观闸全部沿用；结构不合法 = 400 零落盘）；sys 与 world 可
 * 同携（两个独立域）；无活跃会话 → 404 NO_ACTIVE_SESSION（无会话时 sys 无落点）。
 *
 * GET /api/session/state/sys：活跃会话的结构编辑源——sys 根的
 * varsTemplate/varsTags/tagRegistry/progression + baseRevision；无活跃会话 → 404 NO_ACTIVE_SESSION
 * （前端据此判双模式：有 = 档内模式，无 = 世界包基线模式）。
 */
import type { DirectEditPayload } from "../../../application/sessionCoordinator.js";
import type { CharacterState } from "../../../truth/charactersStore.js";
import { parseSys } from "../../../truth/sysStore.js";
import type { AllocMode, CompiledAllocTarget } from "../../../vars/progression.js";
import { allocTargetPath, gateState } from "../../../vars/progression.js";
import { characterRelPathOf, type VarsTemplate } from "../../../vars/template.js";
import { readTerminal } from "../../../vars/tree.js";
import { ApiError, toApiError } from "../errors.js";
import { parseJsonBody, readBody } from "../response.js";
import type { ApiDeps, Route } from "../router.js";

/** 升级加点面板的一行（每个配置目标一项；enabled=false 时附锁定原因）。 */
export interface AttributeView {
  target: string;
  label: string;
  path: string;
  value: number | null;
  detail: string | null;
  mode: AllocMode;
  modeText: string;
  enabled: boolean;
  lockedReason?: string;
}

/** 读 vars 实例树里的 number 末端现值（缺省/非数值/声明侧缺键 = null）。 */
function numberAt(vars: unknown, template: VarsTemplate, path: string): number | null {
  try {
    const value = readTerminal(vars, template.characterVars, path);
    return typeof value === "number" ? value : null;
  } catch {
    return null;
  }
}

/** origin 目标详情：同层 max/current 实例值拼「上限 X / 当前 Y」（缺一半省略那半，都缺 = null）。 */
function detailAt(vars: unknown, template: VarsTemplate, path: string): string | null {
  if (!path.endsWith(".origin")) return null;
  const base = path.slice(0, -".origin".length);
  const max = numberAt(vars, template, `${base}.max`);
  const current = numberAt(vars, template, `${base}.current`);
  const parts: string[] = [];
  if (max !== null) parts.push(`上限 ${max}`);
  if (current !== null) parts.push(`当前 ${current}`);
  return parts.length === 0 ? null : parts.join(" / ");
}

/** 加点模式的人读文本：fixed 带正负号，dice 直接展示表达式。 */
function modeTextOf(mode: AllocMode): string {
  return mode.kind === "fixed"
    ? `1 点 = ${mode.value >= 0 ? "+" : ""}${mode.value}`
    : `1 点 = ${mode.expr}`;
}

function attributeViewOf(
  target: CompiledAllocTarget,
  player: CharacterState,
  template: VarsTemplate,
): AttributeView {
  const gate = gateState(target.gate, player.vars, player.level);
  const targetPath = allocTargetPath(target, player.cid);
  // 阶段 1 存储读侧：值仍从角色 vars 实例树按角色根内相对路径读取
  const rel = characterRelPathOf(targetPath);
  return {
    target: target.id,
    label: target.label,
    path: targetPath,
    value: rel === undefined ? null : numberAt(player.vars, template, rel),
    detail: rel === undefined ? null : detailAt(player.vars, template, rel),
    mode: target.mode,
    modeText: modeTextOf(target.mode),
    enabled: gate.open,
    ...(gate.reason !== undefined ? { lockedReason: gate.reason } : {}),
  };
}

/** sys 载荷键白名单闸（形状校验与解析在直编通道内）。 */
function checkSysKeys(sys: unknown): void {
  if (typeof sys !== "object" || sys === null || Array.isArray(sys)) {
    throw new ApiError(400, "VALIDATION_ERROR", "sys 必须是对象");
  }
  const keys = Object.keys(sys);
  for (const k of keys) {
    if (k !== "varsTemplate" && k !== "varsTags" && k !== "progression") {
      throw new ApiError(400, "VALIDATION_ERROR", `sys 不支持字段: ${k}`);
    }
  }
  if (keys.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "sys 至少携带 varsTemplate/varsTags/progression 之一");
  }
}

export function activeSessionRoutes(deps: ApiDeps): Route[] {
  return [
    {
      method: "PUT",
      pattern: "/api/session/state",
      handler: async ({ req }) => {
        const body = parseJsonBody(await readBody(req)) as DirectEditPayload & {
          baseRevision?: unknown;
        };
        const { baseRevision, ...payload } = body;
        if (baseRevision !== undefined && (!Number.isInteger(baseRevision) || (baseRevision as number) < 0)) {
          throw new ApiError(400, "VALIDATION_ERROR", "baseRevision 必须是非负整数");
        }
        if (payload.sys !== undefined) {
          if (deps.coordinator.activeSys() === null) {
            throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话（结构编辑档内模式不可用）");
          }
          checkSysKeys(payload.sys);
        }
        try {
          await deps.coordinator.applyDirectEdit(payload, baseRevision as number | undefined);
        } catch (err) {
          const apiErr = toApiError(err);
          // RevisionConflictError（409）原样透传；未分类的直编失败本质是域校验失败
          // （draft 机制保证零副作用），归 400 而非 500
          throw apiErr.status === 500 ? new ApiError(400, "VALIDATION_ERROR", apiErr.message) : apiErr;
        }
        return { note: "已保存，立即生效", revision: deps.coordinator.currentRevision };
      },
    },
    {
      method: "GET",
      pattern: "/api/session/state/sys",
      handler: () => {
        const sys = deps.coordinator.activeSys();
        if (sys === null) {
          throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        }
        return {
          varsTemplate: sys.varsTemplate,
          varsTags: sys.varsTags,
          tagRegistry: sys.tagRegistry,
          progression: sys.progression,
          baseRevision: deps.coordinator.currentRevision,
        };
      },
    },
    {
      method: "GET",
      pattern: "/api/progression",
      handler: () => {
        const sys = deps.coordinator.activeSys();
        if (sys === null) throw new ApiError(404, "NO_ACTIVE_SESSION", "当前无活跃会话");
        const parsed = parseSys(sys);
        const snapshot = deps.coordinator.query("snapshot");
        const characters = (snapshot.state as unknown as { characters: Record<string, CharacterState> }).characters;
        const player = Object.values(characters).find((state) => state.isPlayer) ?? null;
        if (parsed.progression === null) {
          return { enabled: false, player: null, baseRevision: deps.coordinator.currentRevision };
        }
        const cfg = parsed.progression;
        return {
          enabled: true,
          pointsPerLevel: cfg.pointsPerLevel,
          downgrade: cfg.downgrade,
          skillOptions: cfg.skillOptions,
          skillChoices: cfg.skillChoices,
          player:
            player === null
              ? null
              : {
                  cid: player.cid,
                  level: player.level,
                  bonus: player.bonus,
                  // 升级入口只看等级差（bonus 只供显示/预算；余额不为零但等级已处理完 = 不可进入）
                  canUpgrade: player.level.current > player.level.upgraded,
                  attributes: cfg.allocate.map((target) => attributeViewOf(target, player, parsed.template)),
                },
          baseRevision: deps.coordinator.currentRevision,
        };
      },
    },
  ];
}
