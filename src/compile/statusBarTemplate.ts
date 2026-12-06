/**
 * 状态栏可定制区契约（纯逻辑，零 IO）。
 *
 * statusbar.json 形状 = { zones: { side?: Part[], bottom?: Part[] } }：side/bottom 是
 * 有序部件列表（缺省空数组），部件 part ∈ menu / card / progress / text。
 * bind 绑变量声明树的绝对路径（world / world.<rest> / characters.<cid> /
 * characters.<cid>.<rest>）：menu 可绑容器/数组/键值映射/末端，card 与 text（bind 形态）
 * 必须是末端，progress 必须是 number 末端；repeat 绑结构化数组，bind 随后相对元素结构解析。
 * condition 恒为绝对路径且必须解析到末端。本层只做 JSON 形状与变量体系语义校验，
 * 不含任何脚本/HTML 能力。
 */
import { z } from "zod";
import type { DeclNode, VarsTemplate } from "../vars/template.js";
import { resolvePath } from "../vars/tree.js";

/** 部件类别封闭集（前端按类别分派渲染，不存在代码/表达式分支）。 */
export const STATUS_PART_KINDS = ["menu", "card", "progress", "text"] as const;
export type StatusPartKind = (typeof STATUS_PART_KINDS)[number];

/** 单个部件：part 决定其余字段的合法组合（见 validateStatusBarTemplate）。 */
export interface StatusBarPart {
  part: StatusPartKind;
  bind?: string | undefined;
  label?: string | undefined;
  condition?: string | undefined;
  repeat?: string | undefined;
  text?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
}

/** 状态栏模板：两个有序部件区（side = 侧栏，bottom = 底栏），缺省空数组。 */
export interface StatusBarTemplate {
  zones: {
    side: StatusBarPart[];
    bottom: StatusBarPart[];
  };
}

const PartSchema = z
  .object({
    part: z.enum(STATUS_PART_KINDS),
    bind: z.string().min(1).optional(),
    label: z.string().min(1).max(80).optional(),
    condition: z.string().min(1).optional(),
    repeat: z.string().min(1).optional(),
    text: z.string().max(4000).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
  })
  .strict();

/** 严格 schema：zones 必填，side/bottom 缺省空数组，未知键与单区第 101 个部件拒绝。 */
export const StatusBarTemplateSchema: z.ZodType<StatusBarTemplate, z.ZodTypeDef, unknown> = z
  .object({
    zones: z
      .object({
        side: z.array(PartSchema).max(100).default([]),
        bottom: z.array(PartSchema).max(100).default([]),
      })
      .strict(),
  })
  .strict();

/** 空模板（每次新建数组：调用方可安全改写，不与共享常量串扰）。 */
export function emptyStatusBarTemplate(): StatusBarTemplate {
  return { zones: { side: [], bottom: [] } };
}

/** 结构解析（严格 schema，缺省区补空数组）；语义机检由 validateStatusBarTemplate 完成。 */
export function parseStatusBarTemplate(raw: unknown): StatusBarTemplate {
  return StatusBarTemplateSchema.parse(raw);
}

/** 绝对路径拆解结果：根（world / 角色合并根）与根内剩余段（空数组 = 根本身）。 */
interface AbsolutePath {
  root: "world" | "character";
  rest: string[];
}

const CID_SEGMENT = /^C\d+$/;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 绝对路径拆解：world / world.<rest> / characters.<cid> / characters.<cid>.<rest>。
 * 拒绝 [*] 通配、空段（含 `..`）、裸 characters 与非 C 数字角色 id。
 */
function splitAbsolutePath(raw: string, where: string): AbsolutePath {
  if (raw.includes("[*]")) throw new Error(`${where}: 路径 "${raw}" 不允许使用 [*] 通配`);
  const segments = raw.split(".");
  if (segments.some((seg) => seg === "")) throw new Error(`${where}: 路径 "${raw}" 含空段`);
  const head = segments[0]!;
  if (head === "world") return { root: "world", rest: segments.slice(1) };
  if (head === "characters") {
    const cid = segments[1];
    if (cid === undefined) throw new Error(`${where}: 路径 "${raw}" 不能只写 characters（缺少角色 id）`);
    if (!CID_SEGMENT.test(cid)) throw new Error(`${where}: 路径 "${raw}" 的角色 id 非法（应为 C 加数字）`);
    return { root: "character", rest: segments.slice(2) };
  }
  throw new Error(`${where}: 路径 "${raw}" 必须以 world 或 characters.<cid> 开头`);
}

/** 绝对路径 → 声明节点（根本身或根内路径；解析失败把定位与原始错误一起抛出）。 */
function resolveAbsolute(template: VarsTemplate, raw: string, where: string): DeclNode {
  const parsed = splitAbsolutePath(raw, where);
  const root = parsed.root === "world" ? template.world : template.character;
  if (parsed.rest.length === 0) return root;
  try {
    return resolvePath(root, parsed.rest.join("."));
  } catch (err) {
    throw new Error(`${where}: 路径 "${raw}" 不可解析（${errorText(err)}）`);
  }
}

/** 相对路径 → 声明节点（repeat 的元素结构上解析 bind）。 */
function resolveRelative(root: DeclNode, raw: string, where: string): DeclNode {
  try {
    return resolvePath(root, raw);
  } catch (err) {
    throw new Error(`${where}: 路径 "${raw}" 不可解析（${errorText(err)}）`);
  }
}

function declKindText(decl: DeclNode): string {
  if (decl.kind === "terminal") return "末端";
  if (decl.kind === "array") return "数组";
  if (decl.kind === "map") return "键值映射";
  return "容器";
}

/** bind 解析目标按部件类别的存在性约束：menu 任意；card/text 末端；progress 末端且 number。 */
function assertBindDecl(part: StatusPartKind, decl: DeclNode, where: string): void {
  if (part === "menu") return;
  if (decl.kind !== "terminal") {
    throw new Error(`${where}: ${part} 部件的 bind 必须解析到末端（当前为${declKindText(decl)}）`);
  }
  if (part === "progress" && decl.valueType !== "number") {
    throw new Error(`${where}: progress 部件的 bind 必须是 number 末端（当前为 ${decl.valueType}）`);
  }
}

/**
 * 语义机检：部件字段组合、bind/condition/repeat 路径的存在性、progress 的数值范围。
 * 抛普通 Error（消息含 `statusbar.json zones.side[0]` 形式的定位），路由层经 validate()
 * 收敛为 400；本函数不改写入参。
 */
export function validateStatusBarTemplate(template: StatusBarTemplate, deps: { template: VarsTemplate }): void {
  validateZone("side", template.zones.side, deps.template);
  validateZone("bottom", template.zones.bottom, deps.template);
}

function validateZone(zone: "side" | "bottom", parts: readonly StatusBarPart[], varsTemplate: VarsTemplate): void {
  parts.forEach((part, index) => validatePart(part, `statusbar.json zones.${zone}[${index}]`, varsTemplate));
}

function validatePart(part: StatusBarPart, loc: string, varsTemplate: VarsTemplate): void {
  const hasBind = part.bind !== undefined;
  const hasText = part.text !== undefined;
  // 1. text 部件 bind/text 恰好其一；其余部件 bind 必填且禁止 text
  if (part.part === "text") {
    if (hasBind === hasText) throw new Error(`${loc}: text 部件必须恰好提供 bind 与 text 之一`);
  } else {
    if (!hasBind) throw new Error(`${loc}: ${part.part} 部件缺少 bind`);
    if (hasText) throw new Error(`${loc}: ${part.part} 部件不允许 text（text 只用于 text 部件）`);
  }
  // min/max 只属于 progress
  if (part.part !== "progress" && (part.min !== undefined || part.max !== undefined)) {
    throw new Error(`${loc}: min/max 只允许用于 progress 部件`);
  }
  // 3/4. bind 解析（repeat 下相对元素结构）；text 字面量形态无 bind
  if (part.bind !== undefined) {
    const bind = part.bind;
    if (part.repeat !== undefined) {
      const repeatDecl = resolveAbsolute(varsTemplate, part.repeat, `${loc}.repeat`);
      if (repeatDecl.kind !== "array") {
        throw new Error(`${loc}.repeat: 路径 "${part.repeat}" 必须解析到结构化数组（当前为${declKindText(repeatDecl)}）`);
      }
      assertBindDecl(part.part, resolveRelative(repeatDecl.element, bind, `${loc}.bind`), `${loc}.bind`);
    } else {
      assertBindDecl(part.part, resolveAbsolute(varsTemplate, bind, `${loc}.bind`), `${loc}.bind`);
    }
  } else if (part.repeat !== undefined) {
    // repeat 只对 bind 有意义（text 字面量没有可重复的元素）
    throw new Error(`${loc}: repeat 需要同时提供 bind`);
  }
  // 5. condition 恒按绝对路径解析到末端（repeat 下同样不相对）
  if (part.condition !== undefined) {
    const conditionDecl = resolveAbsolute(varsTemplate, part.condition, `${loc}.condition`);
    if (conditionDecl.kind !== "terminal") {
      throw new Error(`${loc}.condition: 路径 "${part.condition}" 必须解析到末端（当前为${declKindText(conditionDecl)}）`);
    }
  }
  // 6. progress 的 min/max 缺省 0/100（渲染侧取同一缺省）；按生效值必须 min < max
  if (part.part === "progress") {
    const min = part.min ?? 0;
    const max = part.max ?? 100;
    if (!(min < max)) {
      throw new Error(`${loc}: progress 的 min 必须小于 max（生效范围 ${min}..${max}）`);
    }
  }
}
