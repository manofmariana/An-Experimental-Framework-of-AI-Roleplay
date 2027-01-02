/**
 * 世界页触发器 DNF 编辑器数据核心（纯逻辑零 DOM，node:test 可直接 import）。
 *
 * 数据形状与后端触发器定义一致：
 * - 触发器 = { id, name, description?, enabled, bindings, branches, effects }；
 * - 分支 = { id?, readonly?, conditions: string[] }（分支之间为析取 ∨，分支内条件合取 ∧）；
 * - 绑定轴 = { var, source }（外层变量源，0..N 个）；
 * - 效果链 = 共享的 10 类效果之一（object_tag / content_tag / set_var / copy_item /
 *   remove_item / apply_status / remove_status / set_dead / trigger_gm / ui_event），
 *   其中 object_tag / content_tag / set_var 可带 lifecycle。
 *
 * 工作副本从 GET /api/worlds/:setId/triggers 的 triggers 视图建立，维护脏态与保存快照。
 * 内置触发器（`id` 以 `sys_` 开头或含 `readonly: true` 分支）的保护规则：
 * - 禁止删除，禁止修改 id / name / 绑定轴 / 启用状态；
 * - 禁止删除或修改只读核心分支及其条件；
 * - 禁止删改内置效果前缀（只能在其后追加额外效果）；
 * - 允许追加/编辑/删除非只读的作者平行分支与尾部效果。
 * 自定义触发器可增删改启停，自动生成的 id 不冲突且不使用 `sys_` 前缀。
 *
 * buildSavePayload 产出符合后端严格 schema 与防篡改校验的干净数组（去掉前端临时字段，
 * 作者分支不带 readonly: true）；非法内容抛出带定位信息的错误。
 */

export const TRIGGER_LIFECYCLES = ["permanent", "while_true"];

export const TRIGGER_LIFECYCLE_LABELS = {
  permanent: "永久（permanent）",
  while_true: "条件为真期间（while_true）",
};

export const TRIGGER_EFFECT_TYPES = [
  "object_tag",
  "content_tag",
  "set_var",
  "copy_item",
  "remove_item",
  "apply_status",
  "remove_status",
  "set_dead",
  "trigger_gm",
  "ui_event",
];

export const TRIGGER_EFFECT_LABELS = {
  object_tag: "对象 TAG",
  content_tag: "内容 TAG",
  set_var: "设置变量",
  copy_item: "复制条目",
  remove_item: "移除条目",
  apply_status: "施加状态",
  remove_status: "移除状态",
  set_dead: "置为死亡",
  trigger_gm: "触发 GM",
  ui_event: "UI 事件",
};

/** 内置只读触发器 id（与后端核心触发器集合一致）。 */
export const BUILTIN_TRIGGER_IDS = [
  "sys_gm_interval",
  "sys_upgrade_ready",
  "sys_death_cleanup",
  "sys_contact_channel",
];

/** 各内置触发器受保护的内置效果前缀长度（前缀之后可追加自定义效果）。 */
export const BUILTIN_EFFECT_PREFIX_COUNTS = {
  sys_gm_interval: 1,
  sys_upgrade_ready: 1,
  sys_death_cleanup: 1,
  sys_contact_channel: 1,
};

const RESERVED_TRIGGER_PREFIX = "sys_";
const TAG_OPS = ["add", "remove", "replace"];
const OVERFLOW_MODES = ["force-oldest", "reject"];
const CONTENT_TAG_CHANNELS = ["tags", "detags", "extend_tags"];
const BINDING_VAR_PATTERN = /^[A-Za-z_$\u4e00-\u9fff][A-Za-z0-9_$\u4e00-\u9fff]*$/;
const RESERVED_BINDING_NAMES = new Set([
  "world",
  "characters",
  "sys",
  "true",
  "false",
  "null",
  "all",
  "any",
  "count_where",
  "sum_where",
  "len",
  "has_tag",
  "has_ability",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSystemOmniscientTag(name) {
  return name === "系统全知" || name === "强制全知";
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function textOf(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** 触发器是否内置只读（`id` 以 `sys_` 开头或含 `readonly: true` 分支）。 */
export function isBuiltinTrigger(trigger) {
  if (trigger === null || typeof trigger !== "object") return false;
  if (typeof trigger.id === "string" && trigger.id.trim().startsWith(RESERVED_TRIGGER_PREFIX)) return true;
  return Array.isArray(trigger.branches) && trigger.branches.some((branch) => branch?.readonly === true);
}

/** 分支是否只读核心分支。 */
export function isReadonlyBranch(branch) {
  return branch !== null && typeof branch === "object" && branch.readonly === true;
}

/** 内置触发器受保护的效果前缀长度（非内置 = 0）。 */
export function builtinEffectPrefixCount(trigger) {
  if (!isBuiltinTrigger(trigger)) return 0;
  const id = typeof trigger.id === "string" ? trigger.id.trim() : "";
  if (Object.prototype.hasOwnProperty.call(BUILTIN_EFFECT_PREFIX_COUNTS, id)) {
    return BUILTIN_EFFECT_PREFIX_COUNTS[id];
  }
  return 1;
}

/** 指定索引的效果是否属于内置效果前缀（受保护，不可删改）。 */
export function isBuiltinEffect(trigger, effectIndex) {
  return Number.isInteger(effectIndex) && effectIndex >= 0 && effectIndex < builtinEffectPrefixCount(trigger);
}

/** 某类效果的新建默认形状（编辑器添加效果时使用）。 */
export function effectDefaults(type) {
  switch (type) {
    case "object_tag":
      return { type: "object_tag", op: "add", target: "", tag: "" };
    case "content_tag":
      return { type: "content_tag", op: "add", path: "", channel: "tags", tag: "" };
    case "set_var":
      return { type: "set_var", path: "", value: 0 };
    case "copy_item":
      return { type: "copy_item", from: "", to: "" };
    case "remove_item":
      return { type: "remove_item", path: "" };
    case "apply_status":
      return { type: "apply_status", target: "", status: {} };
    case "remove_status":
      return { type: "remove_status", target: "", status_id: "" };
    case "set_dead":
      return { type: "set_dead", target: "" };
    case "trigger_gm":
      return { type: "trigger_gm" };
    case "ui_event":
      return { type: "ui_event", event: "", payload: {} };
    default:
      throw new Error(`未知效果类型: ${String(type)}`);
  }
}

/** 变量路径的默认字面量（预填条件右侧的占位值）。 */
function defaultLiteralForType(type) {
  const normalized = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (normalized === "number" || normalized === "number_list") return "0";
  if (
    normalized === "string" ||
    normalized === "string_list" ||
    normalized === "tag" ||
    normalized === "tag_list" ||
    normalized === "tag_content" ||
    normalized === "tag_object" ||
    normalized === "tag_object_list" ||
    normalized === "ability" ||
    normalized === "ability_list" ||
    normalized === "tag_content_list" ||
    normalized === "tag_ability_list"
  ) {
    return '""';
  }
  if (normalized === "boolean") return "true";
  return "null";
}

function sanitizeIdPart(text) {
  const cleaned = String(text ?? "")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned === "" ? "var" : cleaned;
}

/**
 * 针对变量画布的某个变量路径构造触发器草稿（纯函数，不依赖现有触发器集合）。
 * - root = "character" 或 "world"（也可从带前缀的 path 推断）；
 * - path 可为相对路径（如 hp）或带根前缀的完整路径（如 world.weather / character.hp）；
 * - character.* 自动配置绑定 `{ var: "c", source: "characters[*]" }` 与 `c.<path> == <字面量>` 条件；
 * - world.* 自动配置 `world.<path> == <字面量>` 条件；
 * - 建议 id 以 `t_` 开头（由模型落库时再保证唯一且不与 `sys_` 冲突）。
 */
export function createDraftForVariable(info) {
  const input = isPlainObject(info) ? info : {};
  let rawPath = typeof input.path === "string" ? input.path.trim() : "";
  let root = typeof input.root === "string" ? input.root.trim() : "";
  if (rawPath.startsWith("world.")) root = root === "" ? "world" : root;
  if (rawPath.startsWith("character.") || rawPath.startsWith("characters.")) root = root === "" ? "character" : root;
  if (root !== "world" && root !== "character") root = rawPath.startsWith("character") ? "character" : "world";
  if (rawPath.startsWith(`${root}.`)) rawPath = rawPath.slice(root.length + 1);
  if (root === "character" && rawPath.startsWith("characters.")) rawPath = rawPath.slice("characters.".length);
  rawPath = rawPath.replace(/^\.+/, "").replace(/\.+$/, "");
  if (rawPath === "") rawPath = "value";
  const literal = defaultLiteralForType(input.type);
  const condition = root === "character" ? `c.${rawPath} == ${literal}` : `world.${rawPath} == ${literal}`;
  return {
    id: `t_${root}_${sanitizeIdPart(rawPath)}`,
    name: `变量触发：${root}.${rawPath}`,
    description: `当 ${root}.${rawPath} 满足条件时触发`,
    enabled: true,
    bindings: root === "character" ? [{ var: "c", source: "characters[*]" }] : [],
    branches: [{ id: "b1", readonly: false, conditions: [condition] }],
    effects: [],
  };
}

function normalizeBindings(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    out.push({
      var: typeof item.var === "string" ? item.var : String(item.var ?? ""),
      source: typeof item.source === "string" ? item.source : String(item.source ?? ""),
    });
  }
  return out;
}

function normalizeTrigger(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const trigger = {
    id: typeof source.id === "string" ? source.id : String(source.id ?? ""),
    name: typeof source.name === "string" ? source.name : String(source.name ?? ""),
    ...(typeof source.description === "string" ? { description: source.description } : {}),
    enabled: source.enabled !== false,
    bindings: normalizeBindings(source.bindings),
    branches: [],
    effects: [],
  };
  if (Array.isArray(source.branches)) {
    for (const item of source.branches) {
      if (!isPlainObject(item)) continue;
      const branch = { readonly: item.readonly === true, conditions: [] };
      if (typeof item.id === "string" && item.id !== "") branch.id = item.id;
      if (Array.isArray(item.conditions)) {
        branch.conditions = item.conditions.map((condition) =>
          typeof condition === "string" ? condition : String(condition ?? ""),
        );
      }
      trigger.branches.push(branch);
    }
  }
  if (Array.isArray(source.effects)) {
    trigger.effects = source.effects.filter(isPlainObject).map((effect) => cloneJson(effect));
  }
  return trigger;
}

function validateEnum(value, allowed, at, label) {
  if (typeof value === "string" && allowed.includes(value)) return value;
  throw new Error(`${at}：${label} 非法（可选 ${allowed.join(" / ")}）`);
}

function validateOptionalLifecycle(effect, at) {
  if (effect.lifecycle === undefined || effect.lifecycle === null || effect.lifecycle === "") return undefined;
  if (!TRIGGER_LIFECYCLES.includes(effect.lifecycle)) {
    throw new Error(`${at}：lifecycle 非法（可选 ${TRIGGER_LIFECYCLES.join(" / ")}）`);
  }
  return effect.lifecycle;
}

/** 单个效果清洗为严格 schema 形状（丢弃空可选字段；缺失必填/非法值抛错）。 */
function cleanEffect(effect, triggerId, index) {
  const at = `触发器 "${triggerId}" 的 effects[${index}]`;
  if (!isPlainObject(effect)) throw new Error(`${at} 不是对象`);
  const requireText = (field) => {
    const value = textOf(effect[field]);
    if (value === "") throw new Error(`${at}：${effect.type}.${field} 不能为空`);
    return value;
  };
  switch (effect.type) {
    case "object_tag": {
      const out = {
        type: "object_tag",
        op: validateEnum(effect.op, TAG_OPS, at, "op"),
        target: requireText("target"),
        tag: requireText("tag"),
      };
      const lifecycle = validateOptionalLifecycle(effect, at);
      if (lifecycle !== undefined) out.lifecycle = lifecycle;
      return out;
    }
    case "content_tag": {
      const out = {
        type: "content_tag",
        op: validateEnum(effect.op, TAG_OPS, at, "op"),
        path: requireText("path"),
      };
      let channel = "tags";
      if (effect.channel !== undefined && effect.channel !== null && effect.channel !== "") {
        channel = validateEnum(effect.channel, CONTENT_TAG_CHANNELS, at, "channel");
        out.channel = channel;
      }
      const optTag = textOf(effect.tag);
      if (optTag !== "") out.tag = optTag;
      if (effect.chain !== undefined) {
        if (!Array.isArray(effect.chain) || !effect.chain.every((t) => typeof t === "string" && t !== "")) {
          throw new Error(`${at}：content_tag.chain 须为非空字符串数组`);
        }
        out.chain = [...effect.chain];
      }
      if (effect.chains !== undefined) {
        if (
          !Array.isArray(effect.chains) ||
          !effect.chains.every(
            (c) => Array.isArray(c) && c.every((t) => typeof t === "string" && t !== ""),
          )
        ) {
          throw new Error(`${at}：content_tag.chains 须为二维非空字符串数组`);
        }
        out.chains = effect.chains.map((c) => [...c]);
      }
      if (effect.tags !== undefined) {
        if (!Array.isArray(effect.tags) || !effect.tags.every((t) => typeof t === "string" && t !== "")) {
          throw new Error(`${at}：content_tag.tags 须为非空字符串数组`);
        }
        out.tags = [...effect.tags];
      }
      if (effect.extend_tags !== undefined) {
        if (Array.isArray(effect.extend_tags)) {
          const ok = effect.extend_tags.every((rule) => {
            if (!isPlainObject(rule)) return false;
            const whenOk =
              typeof rule.when === "string"
                ? !isSystemOmniscientTag(rule.when)
                : Array.isArray(rule.when) &&
                  rule.when.every((t) => typeof t === "string" && t !== "" && !isSystemOmniscientTag(t));
            const addOk = Array.isArray(rule.add) && rule.add.length > 0 && rule.add.every((t) => typeof t === "string" && t !== "");
            return whenOk && addOk;
          });
          if (!ok) throw new Error(`${at}：content_tag.extend_tags 规则数组格式非法`);
          out.extend_tags = effect.extend_tags.map((r) => ({
            when: typeof r.when === "string" ? (r.when === "" ? [] : [r.when]) : [...r.when],
            add: [...r.add],
          }));
        } else if (isPlainObject(effect.extend_tags)) {
          const ok = Object.entries(effect.extend_tags).every(
            ([k, v]) =>
              !isSystemOmniscientTag(k) &&
              Array.isArray(v) &&
              v.length > 0 &&
              v.every((t) => typeof t === "string" && t !== ""),
          );
          if (!ok) throw new Error(`${at}：content_tag.extend_tags 简写字典格式非法`);
          out.extend_tags = Object.entries(effect.extend_tags).map(([k, v]) => ({
            when: k === "" ? [] : [k],
            add: [...v],
          }));
        } else {
          throw new Error(`${at}：content_tag.extend_tags 须为简写字典或规则数组`);
        }
      }
      if (channel === "tags" && out.tag === undefined && out.chain === undefined && out.chains === undefined) {
        throw new Error(`${at}：content_tag（channel=tags）需要提供 tag、chain 或 chains 之一`);
      }
      if (channel === "detags" && out.tag === undefined && out.tags === undefined) {
        throw new Error(`${at}：content_tag（channel=detags）需要提供 tag 或 tags 之一`);
      }
      if (channel === "extend_tags" && out.extend_tags === undefined) {
        throw new Error(`${at}：content_tag（channel=extend_tags）需要提供 extend_tags`);
      }
      const lifecycle = validateOptionalLifecycle(effect, at);
      if (lifecycle !== undefined) out.lifecycle = lifecycle;
      return out;
    }
    case "set_var": {
      const path = requireText("path");
      const expr = textOf(effect.expr);
      const out = { type: "set_var", path };
      if (expr !== "") {
        out.expr = expr;
      } else if (effect.value !== undefined) {
        out.value = cloneJson(effect.value);
      } else {
        throw new Error(`${at}：set_var 需要 value 或 expr 之一`);
      }
      const lifecycle = validateOptionalLifecycle(effect, at);
      if (lifecycle !== undefined) out.lifecycle = lifecycle;
      return out;
    }
    case "copy_item": {
      const out = { type: "copy_item", from: requireText("from"), to: requireText("to") };
      if (typeof effect.preserve_tags === "boolean") out.preserve_tags = effect.preserve_tags;
      if (typeof effect.as_ref === "boolean") out.as_ref = effect.as_ref;
      if (effect.overflow !== undefined && effect.overflow !== null && effect.overflow !== "") {
        out.overflow = validateEnum(effect.overflow, OVERFLOW_MODES, at, "overflow");
      }
      if (effect.category_target !== undefined && effect.category_target !== null) {
        if (effect.category_target === "world") {
          out.category_target = "world";
        } else if (isPlainObject(effect.category_target) && effect.category_target.kind === "character") {
          const cid = textOf(effect.category_target.cid);
          if (cid === "") throw new Error(`${at}：category_target.cid 不能为空`);
          out.category_target = { kind: "character", cid };
        } else {
          throw new Error(`${at}：category_target 非法（"world" 或 { kind: "character", cid }）`);
        }
      }
      return out;
    }
    case "remove_item":
      return { type: "remove_item", path: requireText("path") };
    case "apply_status": {
      if (!isPlainObject(effect.status)) throw new Error(`${at}：apply_status.status 须为对象`);
      return {
        type: "apply_status",
        target: requireText("target"),
        status: cloneJson(effect.status),
      };
    }
    case "remove_status": {
      const out = { type: "remove_status", target: requireText("target") };
      let matched = false;
      for (const field of ["status_id", "status_name", "tag"]) {
        const value = textOf(effect[field]);
        if (value !== "") {
          out[field] = value;
          matched = true;
        }
      }
      if (!matched) throw new Error(`${at}：remove_status 至少需要 status_id / status_name / tag 之一`);
      return out;
    }
    case "set_dead":
      return { type: "set_dead", target: requireText("target") };
    case "trigger_gm":
      return { type: "trigger_gm" };
    case "ui_event": {
      const out = { type: "ui_event", event: requireText("event") };
      if (effect.payload !== undefined && effect.payload !== null) {
        if (!isPlainObject(effect.payload)) throw new Error(`${at}：ui_event.payload 须为对象`);
        if (Object.keys(effect.payload).length > 0) out.payload = cloneJson(effect.payload);
      }
      return out;
    }
    default:
      throw new Error(`${at}：未知效果类型 "${String(effect.type)}"`);
  }
}

function cleanBindings(trigger, triggerId) {
  const raw = Array.isArray(trigger.bindings) ? trigger.bindings : [];
  const out = [];
  const seen = new Set();
  raw.forEach((binding, index) => {
    const at = `触发器 "${triggerId}" 的 bindings[${index}]`;
    if (!isPlainObject(binding)) throw new Error(`${at} 不是对象`);
    const varName = textOf(binding.var);
    const source = textOf(binding.source);
    if (varName === "") throw new Error(`${at}：绑定变量名不能为空`);
    if (!BINDING_VAR_PATTERN.test(varName)) throw new Error(`${at}：绑定变量名 "${varName}" 非法`);
    if (RESERVED_BINDING_NAMES.has(varName)) {
      throw new Error(`${at}：绑定变量名 "${varName}" 占用保留标识符`);
    }
    if (source === "") throw new Error(`${at}：绑定源不能为空`);
    if (seen.has(varName)) throw new Error(`${at}：绑定变量名重复: ${varName}`);
    seen.add(varName);
    out.push({ var: varName, source });
  });
  return out;
}

function cleanBranches(trigger, triggerId, builtin) {
  if (!Array.isArray(trigger.branches) || trigger.branches.length === 0) {
    throw new Error(`触发器 "${triggerId}" 至少需要一个分支`);
  }
  const out = [];
  const branchIds = new Set();
  trigger.branches.forEach((branch, index) => {
    if (!isPlainObject(branch)) throw new Error(`触发器 "${triggerId}" 的第 ${index + 1} 条分支不是对象`);
    const conditions = (Array.isArray(branch.conditions) ? branch.conditions : [])
      .map((condition) => (typeof condition === "string" ? condition.trim() : String(condition ?? "").trim()))
      .filter((condition) => condition !== "");
    if (conditions.length === 0) {
      throw new Error(`触发器 "${triggerId}" 的第 ${index + 1} 条分支至少需要 1 个条件`);
    }
    const branchId = textOf(branch.id);
    if (branchId !== "") {
      if (branchIds.has(branchId)) throw new Error(`触发器 "${triggerId}" 的分支 id 重复: ${branchId}`);
      branchIds.add(branchId);
    }
    const readonly = branch.readonly === true;
    if (readonly && !builtin) {
      throw new Error(`自定义触发器 "${triggerId}" 不得将分支标记为只读`);
    }
    const entry = {};
    if (branchId !== "") entry.id = branchId;
    if (readonly) entry.readonly = true;
    entry.conditions = conditions;
    out.push(entry);
  });
  return out;
}

/**
 * 创建触发器编辑模型。
 * @param {object|object[]|null} [initialPayload] GET 返回的 {triggers, raw} 或触发器数组
 */
export function createTriggersModel(initialPayload) {
  let triggers = [];
  let baseline = "[]";
  let selectedId = null;

  function serialize() {
    return JSON.stringify(triggers);
  }

  function load(payload) {
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.triggers)
        ? payload.triggers
        : [];
    triggers = list.filter(isPlainObject).map((item) => normalizeTrigger(item));
    baseline = serialize();
    if (selectedId === null || !triggers.some((trigger) => trigger.id === selectedId)) {
      selectedId = triggers[0]?.id ?? null;
    }
    return triggers;
  }

  function getTriggers() {
    return triggers;
  }

  function getTrigger(id) {
    return triggers.find((trigger) => trigger.id === id) ?? null;
  }

  function requireTrigger(id) {
    const trigger = getTrigger(id);
    if (trigger === null) throw new Error(`触发器不存在: ${String(id)}`);
    return trigger;
  }

  function getSelectedId() {
    return selectedId;
  }

  function getSelected() {
    return selectedId === null ? null : getTrigger(selectedId);
  }

  function select(id) {
    const trigger = getTrigger(id);
    if (trigger === null) return null;
    selectedId = trigger.id;
    return trigger;
  }

  function isDirty() {
    return serialize() !== baseline;
  }

  function markSaved() {
    baseline = serialize();
  }

  function resetToSaved() {
    triggers = JSON.parse(baseline);
    if (selectedId !== null && !triggers.some((trigger) => trigger.id === selectedId)) {
      selectedId = triggers[0]?.id ?? null;
    }
    return triggers;
  }

  function uniqueTriggerId(preferred) {
    let base = typeof preferred === "string" ? preferred.trim() : "";
    if (base.startsWith(RESERVED_TRIGGER_PREFIX)) base = base.slice(RESERVED_TRIGGER_PREFIX.length);
    base = base.replace(/^_+|_+$/g, "");
    if (base === "") base = "t_trigger";
    let candidate = base;
    let suffix = 2;
    while (triggers.some((trigger) => trigger.id === candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  function uniqueBranchId(trigger, preferred) {
    const used = new Set(trigger.branches.map((branch) => branch.id).filter((id) => typeof id === "string" && id !== ""));
    let base = textOf(preferred);
    if (base === "") base = "b1";
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  function ensureCustomBranchIds(trigger) {
    const used = new Set();
    for (const branch of trigger.branches) {
      branch.readonly = false;
      let id = textOf(branch.id);
      if (id === "" || used.has(id)) {
        let candidate = "b1";
        let suffix = 2;
        while (used.has(candidate)) {
          candidate = `b${suffix}`;
          suffix += 1;
        }
        id = candidate;
        branch.id = candidate;
      }
      used.add(id);
    }
  }

  /** 新建自定义触发器（id 自动去重且绝不使用保留前缀）；返回新触发器并选中。 */
  function addCustomTrigger(overrides = {}) {
    const input = isPlainObject(overrides) ? overrides : {};
    const trigger = normalizeTrigger({
      id: uniqueTriggerId(input.id),
      name: typeof input.name === "string" && input.name.trim() !== "" ? input.name : "新触发器",
      description: typeof input.description === "string" ? input.description : "",
      enabled: input.enabled !== false,
      bindings: Array.isArray(input.bindings) ? input.bindings : [],
      branches:
        Array.isArray(input.branches) && input.branches.length > 0
          ? input.branches
          : [{ id: "b1", readonly: false, conditions: ["true"] }],
      effects: Array.isArray(input.effects) ? input.effects : [],
    });
    ensureCustomBranchIds(trigger);
    triggers.push(trigger);
    selectedId = trigger.id;
    return trigger;
  }

  /** 从变量画布快捷预填：新建草稿、选中并返回。 */
  function prefillForVariable(info) {
    const draft = createDraftForVariable(info);
    const trigger = addCustomTrigger(draft);
    selectedId = trigger.id;
    return trigger;
  }

  /** 删除自定义触发器（内置触发器受保护）；选中自动落到相邻项。 */
  function removeTrigger(id) {
    const index = triggers.findIndex((trigger) => trigger.id === id);
    if (index < 0) throw new Error(`触发器不存在: ${String(id)}`);
    if (isBuiltinTrigger(triggers[index])) throw new Error("内置触发器不可删除");
    const [removed] = triggers.splice(index, 1);
    if (selectedId === id) {
      const next = triggers[index] ?? triggers[index - 1] ?? null;
      selectedId = next === null ? null : next.id;
    }
    return removed;
  }

  /** 编辑触发器字段：内置触发器只允许改描述，其余字段一律拒绝。 */
  function setTriggerField(id, patch) {
    const trigger = requireTrigger(id);
    if (!isPlainObject(patch)) throw new Error("触发器字段补丁无效");
    if (isBuiltinTrigger(trigger)) {
      for (const key of Object.keys(patch)) {
        if (key === "description") continue;
        if (key === "id") throw new Error("内置触发器的 id 不可修改");
        if (key === "name") throw new Error("内置触发器的名称不可修改");
        if (key === "enabled") throw new Error("内置触发器不可停用");
        if (key === "bindings") throw new Error("内置触发器的绑定轴不可修改");
        throw new Error(`内置触发器不可修改字段 ${key}`);
      }
      if (Object.prototype.hasOwnProperty.call(patch, "description")) {
        trigger.description = String(patch.description ?? "");
      }
      return trigger;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "id")) {
      const nextId = textOf(patch.id);
      if (nextId === "") throw new Error("触发器 id 不能为空");
      if (nextId.startsWith(RESERVED_TRIGGER_PREFIX)) {
        throw new Error('自定义触发器 id 不得使用系统保留前缀 "sys_"');
      }
      if (triggers.some((item) => item !== trigger && item.id === nextId)) {
        throw new Error(`触发器 id 重复: ${nextId}`);
      }
      const previousId = trigger.id;
      trigger.id = nextId;
      if (selectedId === previousId) selectedId = nextId;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "name")) trigger.name = String(patch.name ?? "");
    if (Object.prototype.hasOwnProperty.call(patch, "description")) {
      trigger.description = String(patch.description ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(patch, "enabled")) trigger.enabled = patch.enabled !== false;
    if (Object.prototype.hasOwnProperty.call(patch, "bindings")) {
      trigger.bindings = normalizeBindings(patch.bindings);
    }
    return trigger;
  }

  function setTriggerEnabled(id, enabled) {
    return setTriggerField(id, { enabled: enabled === true });
  }

  function addBinding(id, binding = {}) {
    const trigger = requireTrigger(id);
    if (isBuiltinTrigger(trigger)) throw new Error("内置触发器的绑定轴不可修改");
    const item = {
      var: typeof binding?.var === "string" ? binding.var : String(binding?.var ?? ""),
      source: typeof binding?.source === "string" ? binding.source : String(binding?.source ?? ""),
    };
    trigger.bindings.push(item);
    return item;
  }

  function updateBinding(id, index, patch = {}) {
    const trigger = requireTrigger(id);
    if (isBuiltinTrigger(trigger)) throw new Error("内置触发器的绑定轴不可修改");
    const binding = trigger.bindings[index];
    if (binding === undefined) throw new Error("绑定条目不存在");
    if (Object.prototype.hasOwnProperty.call(patch, "var")) binding.var = String(patch.var ?? "");
    if (Object.prototype.hasOwnProperty.call(patch, "source")) binding.source = String(patch.source ?? "");
    return binding;
  }

  function removeBinding(id, index) {
    const trigger = requireTrigger(id);
    if (isBuiltinTrigger(trigger)) throw new Error("内置触发器的绑定轴不可修改");
    if (!Number.isInteger(index) || index < 0 || index >= trigger.bindings.length) {
      throw new Error("绑定条目不存在");
    }
    return trigger.bindings.splice(index, 1)[0];
  }

  /** 追加一条非只读析取分支（内置触发器上也可追加作者平行分支）。 */
  function addBranch(id, branch = {}) {
    const trigger = requireTrigger(id);
    const input = isPlainObject(branch) ? branch : {};
    const conditions =
      Array.isArray(input.conditions) && input.conditions.length > 0
        ? input.conditions.map((condition) => (typeof condition === "string" ? condition : String(condition ?? "")))
        : ["true"];
    const next = {
      id: uniqueBranchId(trigger, input.id),
      readonly: false,
      conditions,
    };
    trigger.branches.push(next);
    return next;
  }

  function removeBranch(id, branchIndex) {
    const trigger = requireTrigger(id);
    const branch = trigger.branches[branchIndex];
    if (branch === undefined) throw new Error("分支不存在");
    if (isReadonlyBranch(branch)) throw new Error("内置只读分支不可删除");
    if (trigger.branches.length <= 1) throw new Error("触发器至少需要一个分支");
    return trigger.branches.splice(branchIndex, 1)[0];
  }

  function updateCondition(id, branchIndex, conditionIndex, text) {
    const trigger = requireTrigger(id);
    const branch = trigger.branches[branchIndex];
    if (branch === undefined) throw new Error("分支不存在");
    if (isReadonlyBranch(branch)) throw new Error("内置只读分支的条件不可修改");
    if (!Number.isInteger(conditionIndex) || conditionIndex < 0 || conditionIndex >= branch.conditions.length) {
      throw new Error("条件不存在");
    }
    branch.conditions[conditionIndex] = typeof text === "string" ? text : String(text ?? "");
    return branch;
  }

  function addCondition(id, branchIndex) {
    const trigger = requireTrigger(id);
    const branch = trigger.branches[branchIndex];
    if (branch === undefined) throw new Error("分支不存在");
    if (isReadonlyBranch(branch)) throw new Error("内置只读分支的条件不可修改");
    branch.conditions.push("");
    return branch;
  }

  function removeCondition(id, branchIndex, conditionIndex) {
    const trigger = requireTrigger(id);
    const branch = trigger.branches[branchIndex];
    if (branch === undefined) throw new Error("分支不存在");
    if (isReadonlyBranch(branch)) throw new Error("内置只读分支的条件不可修改");
    if (!Number.isInteger(conditionIndex) || conditionIndex < 0 || conditionIndex >= branch.conditions.length) {
      throw new Error("条件不存在");
    }
    if (branch.conditions.length <= 1) throw new Error("分支至少需要一个条件");
    return branch.conditions.splice(conditionIndex, 1)[0];
  }

  function addEffect(id, type) {
    const trigger = requireTrigger(id);
    const effect = effectDefaults(type);
    trigger.effects.push(effect);
    return effect;
  }

  function updateEffect(id, effectIndex, patch = {}) {
    const trigger = requireTrigger(id);
    const effect = trigger.effects[effectIndex];
    if (effect === undefined) throw new Error("效果不存在");
    if (isBuiltinEffect(trigger, effectIndex)) throw new Error("内置效果不可修改，只可追加额外效果");
    if (!isPlainObject(patch)) throw new Error("效果补丁无效");
    const nextType = Object.prototype.hasOwnProperty.call(patch, "type") ? patch.type : effect.type;
    const base = typeof nextType === "string" && nextType !== effect.type ? effectDefaults(nextType) : { ...effect };
    for (const [key, value] of Object.entries(patch)) {
      if (key === "type") continue;
      if (value === undefined) delete base[key];
      else base[key] = cloneJson(value);
    }
    base.type = nextType;
    trigger.effects[effectIndex] = base;
    return base;
  }

  function removeEffect(id, effectIndex) {
    const trigger = requireTrigger(id);
    const effect = trigger.effects[effectIndex];
    if (effect === undefined) throw new Error("效果不存在");
    if (isBuiltinEffect(trigger, effectIndex)) throw new Error("内置效果不可删除，只可追加额外效果");
    return trigger.effects.splice(effectIndex, 1)[0];
  }

  /** 产出符合后端解析校验的干净触发器数组；非法内容抛错（带定位信息）。 */
  function buildSavePayload() {
    const out = [];
    const seenIds = new Set();
    for (const trigger of triggers) {
      const id = textOf(trigger.id);
      if (id === "") throw new Error("触发器 id 不能为空");
      if (id.startsWith(RESERVED_TRIGGER_PREFIX) && !BUILTIN_TRIGGER_IDS.includes(id)) {
        throw new Error(`触发器 id "${id}" 使用了系统保留前缀 "${RESERVED_TRIGGER_PREFIX}"`);
      }
      if (seenIds.has(id)) throw new Error(`触发器 id 重复: ${id}`);
      seenIds.add(id);
      const name = textOf(trigger.name);
      if (name === "") throw new Error(`触发器 "${id}" 的名称不能为空`);
      const builtin = isBuiltinTrigger(trigger) || BUILTIN_TRIGGER_IDS.includes(id);
      const entry = { id, name };
      const description = textOf(trigger.description);
      if (description !== "") entry.description = description;
      entry.enabled = builtin ? true : trigger.enabled !== false;
      const bindings = cleanBindings(trigger, id);
      if (bindings.length > 0) entry.bindings = bindings;
      entry.branches = cleanBranches(trigger, id, builtin);
      if (builtin) {
        const prefixCount = builtinEffectPrefixCount({ ...trigger, id });
        if (!Array.isArray(trigger.effects) || trigger.effects.length < prefixCount) {
          throw new Error(`内置只读触发器 "${id}" 不可删除内置效果`);
        }
      }
      const effects = Array.isArray(trigger.effects) ? trigger.effects : [];
      entry.effects = effects.map((effect, index) => {
        if (builtin && index < builtinEffectPrefixCount({ ...trigger, id })) return cloneJson(effect);
        return cleanEffect(effect, id, index);
      });
      out.push(entry);
    }
    return out;
  }

  if (initialPayload !== undefined) load(initialPayload);

  return {
    load,
    getTriggers,
    getTrigger,
    getSelectedId,
    getSelected,
    select,
    isDirty,
    markSaved,
    resetToSaved,
    addCustomTrigger,
    prefillForVariable,
    removeTrigger,
    setTriggerField,
    setTriggerEnabled,
    addBinding,
    updateBinding,
    removeBinding,
    addBranch,
    removeBranch,
    updateCondition,
    addCondition,
    removeCondition,
    addEffect,
    updateEffect,
    removeEffect,
    buildSavePayload,
  };
}
