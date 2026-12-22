/**
 * 角色页作者编辑纯逻辑（零 DOM 零网络）。
 *
 * 封装三类角色作者数据模型：
 * 1. tools：联络工具列表归一化、联系人列表解析与严格校验；
 * 2. vars：自定义变量初值拆分（隔离 attachtags 与 actions）、按 vars-template 生成缺省初值与补全、JSON 校验与合并回写；
 * 3. vars.actions：私有动作草稿归一化、骨架生成、JSON 段解析与结构/重名校验。
 */

const RESERVED_TOP_VARS = new Set(["attachtags", "actions"]);
const SYSTEM_DERIVED_TOP_VARS = new Set(["has_tag"]);
const VALID_METHODS = new Set(["A", "V"]);
const VALID_TARGET_ALIVE = new Set(["alive", "dead", "any"]);

/** 纯对象判定（排除 null 与数组）。 */
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** JSON 深拷贝（保证草稿与基线引用隔离）。 */
function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// 1. 联络工具（tools）
// ---------------------------------------------------------------------------

/** 单条联络工具 → 可编辑草稿（保留未知扩展键）。 */
export function normalizeToolDraft(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const { name, methods, list, ...extras } = source;
  const normalizedMethods = Array.isArray(methods)
    ? methods.filter((m) => VALID_METHODS.has(m)).filter((m, i, arr) => arr.indexOf(m) === i)
    : [];
  const normalizedList = Array.isArray(list)
    ? list.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  return {
    name: typeof name === "string" ? name : "",
    methods: normalizedMethods,
    list: normalizedList,
    ...(Object.keys(extras).length > 0 ? { extras: cloneJson(extras) } : {}),
  };
}

/** manifest.tools → 草稿数组。 */
export function normalizeToolsList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => normalizeToolDraft(item));
}

/** 联系人文本（逗号/空白分隔）→ 去重非空 CID 数组。 */
export function parseContactListText(text) {
  const parts = String(text ?? "")
    .split(/[\s,，、;；]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const out = [];
  for (const cid of parts) {
    if (!out.includes(cid)) out.push(cid);
  }
  return out;
}

/** CID 数组 → 逗号分隔文本。 */
export function formatContactListText(list) {
  if (!Array.isArray(list)) return "";
  return list.map((item) => String(item ?? "").trim()).filter(Boolean).join(", ");
}

/** 校验并序列化联络工具列表（对齐后端 CharacterToolSchema 口径）。 */
export function validateAndSerializeTools(drafts) {
  if (!Array.isArray(drafts)) {
    return { ok: false, error: "联络工具列表必须是数组" };
  }
  const seenNames = new Set();
  const tools = [];
  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    const label = `联络工具 #${i + 1}`;
    const name = typeof draft?.name === "string" ? draft.name.trim() : "";
    if (name === "") {
      return { ok: false, error: `${label}：工具名称不能为空` };
    }
    if (seenNames.has(name)) {
      return { ok: false, error: `${label}：工具名称「${name}」重复` };
    }
    seenNames.add(name);
    const methods = Array.isArray(draft?.methods)
      ? draft.methods.filter((m) => VALID_METHODS.has(m)).filter((m, idx, arr) => arr.indexOf(m) === idx)
      : [];
    if (methods.length === 0) {
      return { ok: false, error: `${label}（「${name}」）：至少勾选一种媒介（A 音频 / V 视频）` };
    }
    const list = Array.isArray(draft?.list)
      ? draft.list.map((item) => String(item ?? "").trim()).filter(Boolean)
      : [];
    const extras = isPlainObject(draft?.extras) ? cloneJson(draft.extras) : {};
    tools.push({ ...extras, name, methods, list });
  }
  return { ok: true, tools };
}

// ---------------------------------------------------------------------------
// 2. 自定义变量初值（vars，隔离 attachtags / actions）
// ---------------------------------------------------------------------------

/** 拆分 manifest.vars：受管键（attachtags/actions）与自由作者初值（custom）。 */
export function splitCustomVars(rawVars) {
  const source = isPlainObject(rawVars) ? rawVars : {};
  const attachtags = Array.isArray(source.attachtags)
    ? source.attachtags.map((item) => String(item ?? ""))
    : [];
  const hasActionsKey = Object.prototype.hasOwnProperty.call(source, "actions") && source.actions !== undefined;
  const actions = hasActionsKey && Array.isArray(source.actions) ? cloneJson(source.actions) : undefined;
  const custom = {};
  for (const [key, value] of Object.entries(source)) {
    if (RESERVED_TOP_VARS.has(key)) continue;
    custom[key] = cloneJson(value);
  }
  return { attachtags, actions, hasActionsKey, custom };
}

/** 判定声明节点是否为纯公式从动末端（无需作者种子初值）。 */
function isFormulaTerminal(decl) {
  return isPlainObject(decl) && decl.formula !== undefined && decl.formula !== null;
}

/** 依据单条声明节点生成合理缺省初值（undefined 表示跳过，例如公式节点）。 */
export function buildDefaultValueFromDecl(decl, typesMap = {}, visited = new Set()) {
  if (typeof decl === "string") {
    if (decl === "number") return 0;
    if (decl === "string") return "";
    if (decl === "boolean") return false;
    if (decl === "string_list" || decl === "number_list" || decl === "tag_list" || decl === "tag_object_list") {
      return [];
    }
    return null;
  }
  if (!isPlainObject(decl)) return undefined;
  if (isFormulaTerminal(decl)) return undefined;

  if (typeof decl.valueType === "string") {
    if (decl.nullable === true) return null;
    return buildDefaultValueFromDecl(decl.valueType, typesMap, visited);
  }
  if (isPlainObject(decl.children)) {
    const out = {};
    for (const [key, child] of Object.entries(decl.children)) {
      const val = buildDefaultValueFromDecl(child, typesMap, visited);
      if (val !== undefined) out[key] = val;
    }
    return out;
  }
  if (isPlainObject(decl.array)) {
    return [];
  }
  if (isPlainObject(decl.map)) {
    const mapDecl = decl.map;
    const out = {};
    if (Array.isArray(mapDecl.keys) && mapDecl.keys.length > 0) {
      let elemDecl = mapDecl.children !== undefined ? { children: mapDecl.children } : mapDecl.value;
      if (typeof mapDecl.type === "string" && isPlainObject(typesMap[mapDecl.type]) && !visited.has(mapDecl.type)) {
        const nextVisited = new Set(visited);
        nextVisited.add(mapDecl.type);
        elemDecl = typesMap[mapDecl.type];
        for (const k of mapDecl.keys) {
          if (typeof k !== "string" || k === "") continue;
          const val = buildDefaultValueFromDecl(elemDecl, typesMap, nextVisited);
          if (val !== undefined) out[k] = val;
        }
        return out;
      }
      if (elemDecl !== undefined) {
        for (const k of mapDecl.keys) {
          if (typeof k !== "string" || k === "") continue;
          const val = buildDefaultValueFromDecl(elemDecl, typesMap, visited);
          if (val !== undefined) out[k] = val;
        }
      }
    }
    return out;
  }
  if (typeof decl.type === "string" && isPlainObject(typesMap[decl.type]) && !visited.has(decl.type)) {
    const nextVisited = new Set(visited);
    nextVisited.add(decl.type);
    return buildDefaultValueFromDecl(typesMap[decl.type], typesMap, nextVisited);
  }
  return undefined;
}

/** 递归补全缺失的作者变量初值（不覆盖任何已有字段）。 */
function mergeMissingChildren(targetObj, childrenDecl, typesMap, prefix, addedPaths, isTopLevel) {
  if (!isPlainObject(childrenDecl)) return;
  for (const [key, decl] of Object.entries(childrenDecl)) {
    if (isTopLevel && (RESERVED_TOP_VARS.has(key) || SYSTEM_DERIVED_TOP_VARS.has(key))) continue;
    if (isFormulaTerminal(decl)) continue;
    const fullPath = prefix === "" ? key : `${prefix}.${key}`;
    if (!Object.prototype.hasOwnProperty.call(targetObj, key)) {
      const generated = buildDefaultValueFromDecl(decl, typesMap);
      if (generated !== undefined) {
        targetObj[key] = generated;
        addedPaths.push(fullPath);
      }
      continue;
    }
    if (isPlainObject(decl) && isPlainObject(decl.children) && isPlainObject(targetObj[key])) {
      mergeMissingChildren(targetObj[key], decl.children, typesMap, fullPath, addedPaths, false);
    }
  }
}

/** 按 vars-template.character.children 补全尚未填入的作者变量初值。 */
export function fillMissingVarsFromTemplate(existingCustom, varsTemplate) {
  const next = isPlainObject(existingCustom) ? cloneJson(existingCustom) : {};
  const addedPaths = [];
  const children = varsTemplate?.character?.children;
  const typesMap = isPlainObject(varsTemplate?.types) ? varsTemplate.types : {};
  if (isPlainObject(children)) {
    mergeMissingChildren(next, children, typesMap, "", addedPaths, true);
  }
  return { next, addedPaths };
}

/** 提取角色变量模板的可编辑字段参考清单（跳过受管键与公式从动末端）。 */
export function describeTemplateVarFields(varsTemplate) {
  const result = [];
  const children = varsTemplate?.character?.children;
  if (!isPlainObject(children)) return result;

  function walk(nodeMap, prefix, isTopLevel) {
    for (const [key, decl] of Object.entries(nodeMap)) {
      if (isTopLevel && (RESERVED_TOP_VARS.has(key) || SYSTEM_DERIVED_TOP_VARS.has(key))) continue;
      if (isFormulaTerminal(decl)) continue;
      const fullPath = prefix === "" ? key : `${prefix}.${key}`;
      if (typeof decl === "string") {
        result.push({ path: fullPath, kind: decl });
      } else if (isPlainObject(decl) && typeof decl.valueType === "string") {
        result.push({ path: fullPath, kind: decl.nullable === true ? `${decl.valueType}?` : decl.valueType });
      } else if (isPlainObject(decl) && isPlainObject(decl.array)) {
        result.push({ path: fullPath, kind: "array" });
      } else if (isPlainObject(decl) && isPlainObject(decl.map)) {
        result.push({ path: fullPath, kind: "map" });
      } else if (isPlainObject(decl) && isPlainObject(decl.children)) {
        result.push({ path: fullPath, kind: "container" });
        walk(decl.children, fullPath, false);
      }
    }
  }

  walk(children, "", true);
  return result;
}

/** 解析自定义 vars JSON 文本（必须是纯对象，禁止夹带受管键 attachtags / actions）。 */
export function parseCustomVarsJson(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") return { ok: true, value: {} };
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `自定义 vars JSON 格式错误：${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "自定义 vars 必须是 JSON 对象（例如 {}）" };
  }
  for (const reserved of RESERVED_TOP_VARS) {
    if (Object.prototype.hasOwnProperty.call(parsed, reserved)) {
      return { ok: false, error: `「${reserved}」由专用卡片管理，请勿写入自定义 vars JSON` };
    }
  }
  return { ok: true, value: parsed };
}

/** 合并角色 vars 回写（保留 customVars + attachtags，按需写入 actions）。 */
export function mergeCharacterVars({ customVars, attachtags, actions, hadActionsKey = false }) {
  const merged = isPlainObject(customVars) ? cloneJson(customVars) : {};
  merged.attachtags = Array.isArray(attachtags) ? [...attachtags] : [];
  if (Array.isArray(actions) && (actions.length > 0 || hadActionsKey)) {
    merged.actions = cloneJson(actions);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// 3. 私有动作（vars.actions）
// ---------------------------------------------------------------------------

/** 生成一条带默认合法骨架的私有动作草稿（自动避让已有 id / name）。 */
export function createEmptyActionDraft(existingDrafts = []) {
  const usedIds = new Set(existingDrafts.map((d) => String(d?.id ?? "").trim()));
  const usedNames = new Set(existingDrafts.map((d) => String(d?.name ?? "").trim()));
  let seq = existingDrafts.length + 1;
  while (usedIds.has(`action_${seq}`) || usedNames.has(`自定义动作 ${seq}`)) {
    seq += 1;
  }
  return {
    id: `action_${seq}`,
    name: `自定义动作 ${seq}`,
    description: "描述该动作的用途与效果",
    group: false,
    requires_target: true,
    consumes_action_slot: true,
    notice: "{actor} 执行了动作。",
    requiredAbilitiesText: "",
    targetAlive: "",
    inputsText: "[]",
    stagesText: JSON.stringify(
      [
        {
          ops: [{ kind: "notice", text: "动作生效。" }],
        },
      ],
      null,
      2,
    ),
    selectorsText: "",
  };
}

/** 单条动作定义 → 可编辑草稿。 */
export function normalizeActionDraft(raw) {
  const source = isPlainObject(raw) ? raw : {};
  return {
    id: typeof source.id === "string" ? source.id : "",
    name: typeof source.name === "string" ? source.name : "",
    description: typeof source.description === "string" ? source.description : "",
    group: source.group === true,
    requires_target: source.requires_target !== false,
    consumes_action_slot: source.consumes_action_slot !== false,
    notice: typeof source.notice === "string" ? source.notice : "",
    requiredAbilitiesText: Array.isArray(source.required_abilities)
      ? source.required_abilities.map((item) => String(item ?? "").trim()).filter(Boolean).join(", ")
      : "",
    targetAlive: typeof source.target_alive === "string" ? source.target_alive : "",
    inputsText: JSON.stringify(Array.isArray(source.inputs) ? source.inputs : [], null, 2),
    stagesText: JSON.stringify(Array.isArray(source.stages) ? source.stages : [], null, 2),
    selectorsText: Array.isArray(source.selectors) ? JSON.stringify(source.selectors, null, 2) : "",
  };
}

/** manifest.vars.actions → 草稿数组。 */
export function normalizeActionsDraftList(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  return rawActions.map((item) => normalizeActionDraft(item));
}

/** 解析草稿数组 → 严格可提交的 ActionDefinition[]（失败带中文错误信息与索引）。 */
export function validateAndSerializeActions(drafts) {
  if (!Array.isArray(drafts)) {
    return { ok: false, error: "私有动作列表必须是数组" };
  }
  const seenIds = new Set();
  const seenNames = new Set();
  const actions = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i] ?? {};
    const prefix = `私有动作 #${i + 1}`;
    const id = typeof draft.id === "string" ? draft.id.trim() : "";
    const name = typeof draft.name === "string" ? draft.name.trim() : "";
    const description = typeof draft.description === "string" ? draft.description.trim() : "";
    const notice = typeof draft.notice === "string" ? draft.notice.trim() : "";

    if (id === "") return { ok: false, index: i, error: `${prefix}：id 不能为空` };
    if (seenIds.has(id)) return { ok: false, index: i, error: `${prefix}：id「${id}」重复` };
    seenIds.add(id);

    if (name === "") return { ok: false, index: i, error: `${prefix}（${id}）：name 不能为空` };
    if (seenNames.has(name)) return { ok: false, index: i, error: `${prefix}（${id}）：name「${name}」重复` };
    seenNames.add(name);

    if (description === "") return { ok: false, index: i, error: `${prefix}（${name}）：description 不能为空` };
    if (notice === "") return { ok: false, index: i, error: `${prefix}（${name}）：notice 不能为空` };

    let inputs;
    try {
      inputs = draft.inputsText?.trim() ? JSON.parse(draft.inputsText) : [];
    } catch (err) {
      return { ok: false, index: i, error: `${prefix}（${name}）：inputs JSON 无效（${err.message}）` };
    }
    if (!Array.isArray(inputs)) {
      return { ok: false, index: i, error: `${prefix}（${name}）：inputs 必须是 JSON 数组` };
    }

    let stages;
    try {
      stages = draft.stagesText?.trim() ? JSON.parse(draft.stagesText) : [];
    } catch (err) {
      return { ok: false, index: i, error: `${prefix}（${name}）：stages JSON 无效（${err.message}）` };
    }
    if (!Array.isArray(stages) || stages.length === 0) {
      return { ok: false, index: i, error: `${prefix}（${name}）：stages 必须是非空 JSON 数组` };
    }
    for (let s = 0; s < stages.length; s += 1) {
      const stage = stages[s];
      if (!isPlainObject(stage) || !Array.isArray(stage.ops)) {
        return { ok: false, index: i, error: `${prefix}（${name}）：stages[${s}] 必须是含 ops 数组的对象` };
      }
    }

    const action = {
      id,
      name,
      description,
      group: draft.group === true,
      inputs,
      stages,
      notice,
    };

    const rawAbilities = String(draft.requiredAbilitiesText ?? "")
      .split(/[\s,，、;；]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (rawAbilities.length > 0) {
      action.required_abilities = [...new Set(rawAbilities)];
    }

    const targetAlive = String(draft.targetAlive ?? "").trim();
    if (targetAlive !== "") {
      if (!VALID_TARGET_ALIVE.has(targetAlive)) {
        return { ok: false, index: i, error: `${prefix}（${name}）：target_alive 只允许 alive / dead / any` };
      }
      action.target_alive = targetAlive;
    }

    if (draft.requires_target === false) {
      action.requires_target = false;
    }
    if (draft.consumes_action_slot === false) {
      action.consumes_action_slot = false;
    }

    const selectorsText = String(draft.selectorsText ?? "").trim();
    if (selectorsText !== "") {
      let selectors;
      try {
        selectors = JSON.parse(selectorsText);
      } catch (err) {
        return { ok: false, index: i, error: `${prefix}（${name}）：selectors JSON 无效（${err.message}）` };
      }
      if (!Array.isArray(selectors)) {
        return { ok: false, index: i, error: `${prefix}（${name}）：selectors 必须是 JSON 数组` };
      }
      if (selectors.length > 0) {
        action.selectors = selectors;
      }
    }

    actions.push(action);
  }

  return { ok: true, actions };
}

// ---------------------------------------------------------------------------
// 4. 头像字段（avatar）归一化
// ---------------------------------------------------------------------------

/** manifest.avatar → 表单草稿字符串（非字符串或空白归为空串）。 */
export function normalizeAvatarField(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}
