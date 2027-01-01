/**
 * 开局主角覆写契约与安全合并（纯逻辑，零 IO）。
 *
 * 新会话允许传入玩家对主角开局变量的覆写与头像选择：
 * - PlayerOverridesSchema：vars（相对主角根的点分路径 → 原始值）、avatar（预设头像文件名或 null 清除）、
 *   avatarUpload（自定义上传头像的 Base64 载荷）；
 * - validatePlayerOverridePath：按合并后的 character 声明根解析路径，并复用 CHARACTER_FIELD_POLICY
 *   拦截程序维护字段（program）、恒定系统字段 omniscience、头像路径（走专用字段）与从动公式末端；
 *   可整体覆盖的容器不得含程序维护/从动子字段，数组/映射允许整体覆盖（元素结构由 normalizeInstance 校验）；
 * - applyPlayerOverridesToManifest：在 manifest 深拷贝上合并覆写值（框架字段写入 manifest 对应顶层键，
 *   作者变量按路径深度写入 vars 且保留同级未覆盖字段），返回延迟写字段（bonus 需由 ensurePlayer 之后的
 *   setVars 程序写通道落账，以便从动级联按最终值重算）。
 */
import { z } from "zod";
import { isSafeImageAssetFilename } from "../shared/imageAsset.js";
import { CHARACTER_FIELD_POLICY, characterPolicyPath } from "./systemChar.js";
import {
  isDynamicKeyName,
  splitVarPath,
  type ContainerDecl,
  type DeclNode,
  type TerminalDecl,
} from "./template.js";
import { validateTagListWrite } from "./tree.js";

/** 自定义头像上传载荷：安全图片文件名 + 非空 Base64 文本（可携带 data URI 前缀，由装配层解码校验）。 */
export const PlayerAvatarUploadSchema = z
  .object({
    filename: z
      .string()
      .min(1)
      .refine(isSafeImageAssetFilename, {
        message: "avatarUpload.filename 必须是合法图片文件名（禁止路径分隔符与 ..，仅支持 .png/.jpg/.jpeg/.webp）",
      }),
    dataBase64: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, { message: "avatarUpload.dataBase64 不能为空" }),
  })
  .strict();
export type PlayerAvatarUpload = z.infer<typeof PlayerAvatarUploadSchema>;

/** 开局主角覆写载荷（vars 路径在应用层按角色声明树校验；avatar/avatarUpload 互斥优先级见装配层）。 */
export const PlayerOverridesSchema = z
  .object({
    vars: z.record(z.string(), z.unknown()).optional(),
    avatar: z
      .union([
        z.string().min(1).refine(isSafeImageAssetFilename, {
          message: "avatar 必须是合法图片文件名（禁止路径分隔符与 ..，仅支持 .png/.jpg/.jpeg/.webp）",
        }),
        z.null(),
      ])
      .optional(),
    avatarUpload: PlayerAvatarUploadSchema.optional(),
  })
  .strict();
export type PlayerOverrides = z.infer<typeof PlayerOverridesSchema>;

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/** 覆写路径中禁止出现的原型链敏感键。 */
const UNSAFE_KEY_NAMES: ReadonlySet<string> = new Set(["__proto__", "prototype", "constructor"]);

/** 覆写路径禁止的根命名空间前缀（路径相对主角根，不接受绝对根写法）。 */
const FORBIDDEN_PATH_ROOTS = ["world", "characters", "sys"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pathError(relPath: string, reason: string): never {
  throw new Error(`主角覆写路径非法（"${relPath}"）：${reason}`);
}

function invalidValue(relPath: string, expected: string, detail?: string): never {
  throw new Error(
    `主角覆写值类型不合法（路径 "${relPath}"，期望 ${expected}）${detail !== undefined ? `：${detail}` : ""}`,
  );
}

function isDeclWritable(relPath: string, decl: DeclNode): boolean {
  const policyPath = characterPolicyPath(relPath);
  if (policyPath === "omniscience" || policyPath === "avatar") return false;
  if (CHARACTER_FIELD_POLICY[policyPath]?.write === "program") return false;
  if (decl.projectionOnly === true) return false;
  if (decl.kind === "terminal") return decl.formula === undefined;
  if (decl.kind === "container") {
    for (const [key, child] of Object.entries(decl.children)) {
      // location.coords 是程序维护的可选系统字段：不阻断 location 容器（name/作者扩展）整体覆写
      if (relPath === "location" && key === "coords") continue;
      if (!isDeclWritable(`${relPath}.${key}`, child)) return false;
    }
  }
  return true;
}

/** 终端原始值基础类型校验（含 nullable 与全部 valueType 口径）。 */
function validateTerminalValue(relPath: string, decl: TerminalDecl, value: unknown): void {
  const expected = decl.nullable === true ? `${decl.valueType} 或 null` : decl.valueType;
  if (value === null) {
    if (decl.nullable === true) return;
    invalidValue(relPath, expected, "该字段不可为 null");
  }
  switch (decl.valueType) {
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) invalidValue(relPath, expected, "必须是有限数值");
      return;
    case "string":
      if (typeof value !== "string") invalidValue(relPath, expected, "必须是字符串");
      return;
    case "boolean":
      if (typeof value !== "boolean") invalidValue(relPath, expected, "必须是布尔值");
      return;
    case "number_list":
      if (!Array.isArray(value) || value.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
        invalidValue(relPath, expected, "必须是有限数值数组");
      }
      return;
    case "string_list":
    case "tag_object_list":
    case "ability_list":
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        invalidValue(relPath, expected, "必须是字符串数组");
      }
      return;
    case "tag_list":
    case "tag_content_list":
      try {
        validateTagListWrite(value);
      } catch (err) {
        invalidValue(relPath, expected, err instanceof Error ? err.message : "挂载表形状非法");
      }
      return;
  }
}

/** 容器整体覆盖校验（映射到 manifest 的结构化容器：仅允许声明的子键，逐子键递归校验）。 */
function validateOverrideNode(relPath: string, decl: DeclNode, value: unknown): void {
  if (decl.kind === "terminal") {
    validateTerminalValue(relPath, decl, value);
    return;
  }
  if (decl.kind === "container") {
    if (!isPlainObject(value)) {
      invalidValue(relPath, "对象", "容器覆写必须提供对象");
    }
    for (const [key, childValue] of Object.entries(value)) {
      const childDecl = Object.hasOwn(decl.children, key) ? decl.children[key] : undefined;
      if (childDecl === undefined) {
        throw new Error(`主角覆写值含未声明字段（路径 "${relPath}.${key}"）`);
      }
      validateOverrideNode(`${relPath}.${key}`, childDecl, childValue);
    }
    return;
  }
  if (decl.kind === "array") {
    if (!Array.isArray(value)) invalidValue(relPath, "数组", "结构化数组覆写必须提供数组");
    return;
  }
  if (!isPlainObject(value)) invalidValue(relPath, "对象", "映射覆写必须提供对象");
}

/**
 * 将原始值按点分路径深度写入目标对象（支持 `foo[0]` / `foo.0` 数字段 → 数组下标），
 * 保留同级未覆盖字段。路径已由 validatePlayerOverridePath 校验过语法。
 */
function setNestedValue(target: Record<string, unknown>, relPath: string, value: unknown): void {
  const segments = splitVarPath(relPath);
  const last = segments[segments.length - 1];
  if (last === undefined) return;
  let cursor: Record<string, unknown> = target;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const seg = segments[index]!;
    const nextSeg = segments[index + 1]!;
    const nextIsIndex = /^\d+$/.test(nextSeg);
    const existing = cursor[seg];
    if (nextIsIndex) {
      let child: unknown[];
      if (Array.isArray(existing)) {
        child = existing;
      } else {
        child = [];
        cursor[seg] = child;
      }
      cursor = child as unknown as Record<string, unknown>;
    } else {
      let child: Record<string, unknown>;
      if (isPlainObject(existing)) {
        child = existing;
      } else {
        child = {};
        cursor[seg] = child;
      }
      cursor = child;
    }
  }
  cursor[last] = value;
}

// ---------------------------------------------------------------------------
// 路径校验
// ---------------------------------------------------------------------------

/**
 * 校验一条主角变量覆写路径并返回解析到的声明节点。
 *
 * 拒绝：空串、首尾空白、`..`、空段、通配段（`[*]` / `*`）、`world.` / `characters.` / `sys.` 前缀、
 * 未声明路径、程序维护字段（program）、恒定系统字段 omniscience、头像路径 avatar、从动公式末端。
 * 解析到容器时仅允许整体覆盖不含程序维护/从动子字段的可写容器；数组/映射允许整体覆盖。
 */
export function validatePlayerOverridePath(characterDecl: ContainerDecl, relPath: string): DeclNode {
  if (typeof relPath !== "string" || relPath.length === 0) {
    pathError(String(relPath), "路径不能为空");
  }
  if (relPath.trim() !== relPath) {
    pathError(relPath, "路径首尾不得含空白");
  }
  if (relPath.includes("..")) {
    pathError(relPath, '路径不得包含 ".."');
  }
  for (const root of FORBIDDEN_PATH_ROOTS) {
    if (relPath === root || relPath.startsWith(`${root}.`)) {
      pathError(relPath, `禁止使用 "${root}" 根前缀（路径必须相对主角根）`);
    }
  }
  let segments: string[];
  try {
    segments = splitVarPath(relPath);
  } catch (err) {
    pathError(relPath, err instanceof Error ? err.message : "路径语法非法");
  }
  if (segments.length === 0) pathError(relPath, "路径不能为空");
  for (const seg of segments) {
    if (seg === "" || seg === "*") pathError(relPath, `不允许空段或通配段 "${seg}"`);
    if (seg.includes("[*]")) pathError(relPath, "不允许通配下标 [*]");
    if (UNSAFE_KEY_NAMES.has(seg)) pathError(relPath, `不允许的字段名 "${seg}"`);
  }

  const policyPath = characterPolicyPath(relPath);
  if (policyPath === "omniscience") {
    pathError(relPath, '"omniscience" 是恒定系统字段，不可覆写');
  }
  if (policyPath === "avatar") {
    pathError(relPath, "头像必须通过 avatar / avatarUpload 字段覆写，不得经 vars 路径写入");
  }
  if (CHARACTER_FIELD_POLICY[policyPath]?.write === "program") {
    pathError(relPath, `"${policyPath}" 是程序维护字段（program），禁止开局直写`);
  }

  let node: DeclNode = characterDecl;
  for (let index = 0; index < segments.length; index += 1) {
    const seg = segments[index]!;
    if (node.kind === "terminal") {
      pathError(relPath, `路径穿越末端（段 "${seg}"）`);
    }
    if (node.projectionOnly === true) {
      pathError(relPath, "只读投影节点不可覆写");
    }
    if (node.kind === "container") {
      const child: DeclNode | undefined = Object.hasOwn(node.children, seg) ? node.children[seg] : undefined;
      if (child === undefined) {
        pathError(relPath, `未声明的字段 "${seg}"`);
      }
      node = child;
      continue;
    }
    if (node.kind === "array") {
      if (!/^\d+$/.test(seg)) {
        pathError(relPath, `数组层需要数字下标（段 "${seg}"）`);
      }
      node = node.element;
      continue;
    }
    // map：动态键名合法性 + 封闭键表校验
    if (seg === "*") pathError(relPath, "映射层不允许通配段");
    if (/^\d+$/.test(seg)) pathError(relPath, `映射层不允许数字下标（段 "${seg}"，请使用键名）`);
    if (!isDynamicKeyName(seg)) pathError(relPath, `映射键名 "${seg}" 非法`);
    if (node.keys !== undefined && !node.keys.includes(seg)) {
      pathError(relPath, `映射未声明键 "${seg}"（允许键：${node.keys.join("、")}）`);
    }
    node = node.element;
  }

  if (node.projectionOnly === true) {
    pathError(relPath, "只读投影节点不可覆写");
  }
  if (node.kind === "terminal") {
    if (node.formula !== undefined) {
      pathError(relPath, "目标是从动变量（由系统级联重算），禁止开局直写");
    }
    return node;
  }
  if (node.kind === "container") {
    if (!isDeclWritable(relPath, node)) {
      pathError(relPath, "目标容器含程序维护或从动子字段，禁止整体覆盖");
    }
    return node;
  }
  return node;
}

// ---------------------------------------------------------------------------
// 合并
// ---------------------------------------------------------------------------

/**
 * 将玩家覆写合并到主角 manifest（不修改入参，返回深拷贝结果）：
 * - 框架字段（name/reaction/alive/unit_count/location/level/initiative/long_term_memory/
 *   relations/tools/statuses/routes）写入 manifest 对应顶层键；
 * - bonus 记入 postEnsureVars（ensurePlayer 之后经 setVars 程序写通道落值再级联）；
 * - 其余作者变量按路径深度写入 manifest.vars，保留同级未覆盖字段；
 * - avatar：null 删除、字符串写入；undefined 保持原值。
 */
export function applyPlayerOverridesToManifest<T extends Record<string, unknown>>(
  manifest: T,
  overrides: PlayerOverrides,
  characterDecl: ContainerDecl,
): { manifest: T; postEnsureVars: Record<string, unknown> } {
  const next = structuredClone(manifest) as Record<string, unknown>;
  if (!isPlainObject(next["vars"])) next["vars"] = {};
  const vars = next["vars"] as Record<string, unknown>;
  const postEnsureVars: Record<string, unknown> = {};

  for (const [relPath, rawValue] of Object.entries(overrides.vars ?? {})) {
    const decl = validatePlayerOverridePath(characterDecl, relPath);
    if (decl.kind === "terminal") {
      validateTerminalValue(relPath, decl, rawValue);
    } else if (decl.kind === "array") {
      if (!Array.isArray(rawValue)) invalidValue(relPath, "数组", "结构化数组覆写必须提供数组");
    } else if (decl.kind === "container") {
      if (!isPlainObject(rawValue)) invalidValue(relPath, "对象", "容器覆写必须提供对象");
    } else if (!isPlainObject(rawValue)) {
      invalidValue(relPath, "对象", "映射覆写必须提供对象");
    }
    const value = structuredClone(rawValue);

    switch (relPath) {
      case "name":
        if (typeof value !== "string" || value.length === 0) {
          invalidValue(relPath, "非空字符串", "主角名不能为空");
        }
        next["name"] = value;
        break;
      case "reaction":
        next["reaction"] = value;
        break;
      case "alive":
        next["alive"] = value;
        break;
      case "unit_count":
        next["unit_count"] = value;
        break;
      case "location.name": {
        if (typeof value !== "string" || value.length === 0) {
          invalidValue(relPath, "非空字符串", "地点名不能为空");
        }
        const location = isPlainObject(next["location"]) ? next["location"] : {};
        next["location"] = { ...location, name: value };
        break;
      }
      case "level": {
        validateOverrideNode("level", decl, value);
        const current = isPlainObject(next["level"]) ? next["level"] : {};
        next["level"] = { ...current, ...(value as Record<string, unknown>) };
        break;
      }
      case "level.current":
      case "level.upgraded": {
        const field = relPath.slice("level.".length);
        const current = isPlainObject(next["level"]) ? next["level"] : {};
        next["level"] = { ...current, [field]: value };
        break;
      }
      case "initiative": {
        validateOverrideNode("initiative", decl, value);
        const current = isPlainObject(next["initiative"]) ? next["initiative"] : { value: null, group: null };
        next["initiative"] = { ...current, ...(value as Record<string, unknown>) };
        break;
      }
      case "initiative.value":
      case "initiative.group": {
        const field = relPath.slice("initiative.".length);
        const current = isPlainObject(next["initiative"]) ? next["initiative"] : { value: null, group: null };
        next["initiative"] = { ...current, [field]: value };
        break;
      }
      case "long_term_memory":
        next["initial_memories"] = value;
        break;
      case "relations":
        if (!Array.isArray(value)) invalidValue(relPath, "数组", "关系表必须是数组");
        next["relations"] = value;
        break;
      case "tools":
        if (!Array.isArray(value)) invalidValue(relPath, "数组", "工具表必须是数组");
        next["tools"] = value;
        break;
      case "statuses":
        if (!Array.isArray(value)) invalidValue(relPath, "数组", "状态表必须是数组");
        next["statuses"] = value;
        break;
      case "routes":
        if (!isPlainObject(value)) invalidValue(relPath, "对象", "路由字典必须是对象");
        next["routes"] = value;
        break;
      case "bonus":
        postEnsureVars["bonus"] = value;
        break;
      case "location": {
        validateOverrideNode("location", decl, value);
        const entries = value as Record<string, unknown>;
        const location = isPlainObject(next["location"]) ? next["location"] : {};
        if (Object.hasOwn(entries, "name")) {
          const name = entries["name"];
          if (typeof name !== "string" || name.length === 0) {
            invalidValue("location.name", "非空字符串", "地点名不能为空");
          }
          next["location"] = { ...location, name };
        }
        for (const [key, extra] of Object.entries(entries)) {
          if (key === "name") continue;
          if (key === "coords") invalidValue("location.coords", "程序维护字段", "多级坐标由程序写入，禁止开局直写");
          setNestedValue(vars, `location.${key}`, extra);
        }
        break;
      }
      default:
        setNestedValue(vars, relPath, value);
        break;
    }
  }

  if (overrides.avatar === null) {
    delete next["avatar"];
  } else if (typeof overrides.avatar === "string") {
    next["avatar"] = overrides.avatar;
  }
  return { manifest: next as T, postEnsureVars };
}
