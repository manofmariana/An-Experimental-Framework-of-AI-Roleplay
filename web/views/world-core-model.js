/**
 * 世界包 4 类核心基线文件编辑纯逻辑（零 DOM 零网络）。
 *
 * 封装四类世界包作者配置草稿、序列化、客户端预检与脏态快照：
 * 1. world.json（初始世界树 / 时钟 time.clock / 公共动作 actions / 保留 routes 与兄弟字段）；
 * 2. effects.json（数值规则注册表 patterns 与保留 groups）；
 * 3. progression.json（启用/禁用开关、默认模板、经验曲线与加点目标表）；
 * 4. incident.json（突发事件错位算法、7 段公式 expr/consts 与注释字段零丢失保留）。
 */
import { createEmptyActionDraft, normalizeActionDraft, validateAndSerializeActions } from "./char-author-model.js";

const WORLD_MANAGED_KEYS = new Set(["time", "actions", "routes"]);
const EFFECT_REQUIRED_GROUPS = ["stat", "op", "value"];
const VALID_DOWNGRADE_MODES = new Set(["keep", "regrant"]);
const VALID_INCIDENT_METHODS = new Set(["log_ratio", "absolute_diff"]);

export const INCIDENT_FORMULA_SPECS = [
  { key: "d.log_ratio", label: "错位度 D（数量级比值）", varsHint: "可用变量：L_loc, L_geo, L_avg" },
  { key: "d.absolute_diff", label: "错位度 D（绝对差值）", varsHint: "可用变量：L_loc, L_geo, L_avg" },
  { key: "f", label: "错位触发率 f(D)", varsHint: "可用变量：D" },
  { key: "g", label: "休眠稀释 g(T)", varsHint: "可用变量：T" },
  { key: "p_hit", label: "单次命中概率 p_hit", varsHint: "可用变量：f, g" },
  { key: "p_malign", label: "恶性概率 p_malign", varsHint: "可用变量：D" },
  { key: "severity", label: "严重度 severity", varsHint: "可用变量：f, D（可含骰子项）" },
];

export const DEFAULT_PROGRESSION_CONFIG = {
  expPath: "characters.{cid}.exp",
  curve: [
    { untilLevel: 3, perLevel: 10 },
    { untilLevel: 6, perLevel: 30 },
    { untilLevel: null, perLevel: 100 },
  ],
  pointsPerLevel: 3,
  downgrade: "keep",
  skillOptions: 2,
  skillChoices: 1,
  allocate: {
    targets: [],
  },
};

export const DEFAULT_INCIDENT_CONFIG = {
  d: {
    method: "log_ratio",
    log_ratio: {
      expr: "kappa * ln((L_loc + c) / (L_geo + c))",
      consts: { kappa: 33, c: 10 },
    },
    absolute_diff: {
      expr: "L_loc - L_avg",
    },
  },
  f: {
    expr: "(base + amp * tanh((D - shift) / densityScale) ^ 2) * (floor + (1 - floor) * sigmoid((D - shift) / compressScale))",
    consts: { base: 0.3, amp: 0.7, shift: 3, densityScale: 24, floor: 0.4, compressScale: 8 },
  },
  g: {
    expr: "sigmoid(a * ln(T) - b)",
    consts: { a: 0.4205, b: 4.1531 },
  },
  p_hit: { expr: "f * g" },
  p_malign: { expr: "clamp(D + offset, 0, 100)", consts: { offset: 50 } },
  severity: {
    expr: "f * scale + offset + (2d20 - 2) - (d20 - 1)",
    consts: { scale: 50, offset: 10 },
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

function isTerminalShell(value) {
  if (!isPlainObject(value) || !Object.prototype.hasOwnProperty.call(value, "value")) return false;
  return Object.keys(value).every(
    (k) => k === "value" || k === "tags" || k === "detags" || k === "extend_tags" || k === "formula",
  );
}

function unwrapShell(value) {
  return isTerminalShell(value) ? value.value : value;
}

function formatJson(value) {
  return JSON.stringify(value, null, 2);
}

// ---------------------------------------------------------------------------
// 1. 初始世界与公共动作（world.json）
// ---------------------------------------------------------------------------

const ACTION_SHELL_KEYS = [
  "id",
  "name",
  "description",
  "group",
  "notice",
  "requires_target",
  "consumes_action_slot",
  "target_alive",
  "required_abilities",
];

function worldActionDraftOf(raw) {
  if (!isPlainObject(raw)) {
    return normalizeActionDraft({});
  }
  const hasRef = Object.prototype.hasOwnProperty.call(raw, "ref") && raw.ref !== undefined;
  const shells = {};
  const unwrapped = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "ref" || key === "active_when") continue;
    if (ACTION_SHELL_KEYS.includes(key) && isTerminalShell(value)) {
      shells[key] = cloneJson(value);
      unwrapped[key] = cloneJson(value.value);
    } else {
      unwrapped[key] = cloneJson(value);
    }
  }
  const draft = normalizeActionDraft(unwrapped);
  const rawMeta = {};
  if (hasRef) {
    rawMeta.ref = raw.ref;
    rawMeta.refElement = cloneJson(raw);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "active_when") && raw.active_when !== undefined) {
    rawMeta.active_when = raw.active_when;
  }
  if (Object.keys(shells).length > 0) {
    rawMeta.shells = shells;
  }
  if (Object.keys(rawMeta).length > 0) {
    draft.rawMeta = rawMeta;
  }
  return draft;
}

/** 从 world.json 原始内容构建编辑草稿（自动保留 routes、time 兄弟字段与动作外壳）。 */
export function createWorldInstanceDraft(rawWorld) {
  const source = isPlainObject(rawWorld) ? rawWorld : {};
  const timeObj = isPlainObject(source.time) ? source.time : {};
  const hasTimeKey = isPlainObject(source.time);
  const rawClock = timeObj.clock;
  const timeClockShell = isTerminalShell(rawClock) ? cloneJson(rawClock) : null;
  const clockScalar = rawClock === undefined ? 0 : unwrapShell(rawClock);
  const timeExtras = {};
  for (const [key, value] of Object.entries(timeObj)) {
    if (key === "clock") continue;
    timeExtras[key] = cloneJson(value);
  }

  const hasRoutesKey = Object.prototype.hasOwnProperty.call(source, "routes") && source.routes !== undefined;
  const routes = hasRoutesKey ? cloneJson(source.routes) : undefined;

  const hasActionsKey = Object.prototype.hasOwnProperty.call(source, "actions") && source.actions !== undefined;
  const actions = Array.isArray(source.actions) ? source.actions.map((item) => worldActionDraftOf(item)) : [];

  const extras = {};
  for (const [key, value] of Object.entries(source)) {
    if (WORLD_MANAGED_KEYS.has(key)) continue;
    extras[key] = cloneJson(value);
  }

  return {
    clockText: typeof clockScalar === "number" && Number.isFinite(clockScalar) ? String(clockScalar) : String(clockScalar ?? 0),
    timeClockShell,
    timeExtras,
    hasTimeKey,
    hasRoutesKey,
    routes,
    hasActionsKey,
    actions,
    extrasText: Object.keys(extras).length > 0 ? formatJson(extras) : "{}",
  };
}

/** 新建一条合法骨架公共动作草稿（自动避让已有 id / name）。 */
export function createEmptyWorldActionDraft(existingActions = []) {
  return createEmptyActionDraft(existingActions);
}

/** 将「数值路由」页签刚保存的 routes 同步进世界核心草稿基线（不丢其余改动）。 */
export function syncWorldDraftRoutes(draft, nextRoutes) {
  return {
    ...draft,
    hasRoutesKey: true,
    routes: cloneJson(nextRoutes ?? {}),
  };
}

/** 校验并组装 world.json 载荷（保留 routes、time 兄弟字段与原有动作外壳/ref）。 */
export function serializeWorldInstanceDraft(draft) {
  const clockTrimmed = String(draft?.clockText ?? "").trim();
  if (!/^\d+$/.test(clockTrimmed)) {
    return { ok: false, error: "初始时钟 time.clock 必须是非负整数（分钟）" };
  }
  const clockNum = Number(clockTrimmed);
  if (!Number.isSafeInteger(clockNum) || clockNum < 0) {
    return { ok: false, error: "初始时钟 time.clock 必须是安全范围内的非负整数" };
  }

  const extrasTrimmed = String(draft?.extrasText ?? "").trim();
  let extras = {};
  if (extrasTrimmed !== "") {
    let parsed;
    try {
      parsed = JSON.parse(extrasTrimmed);
    } catch (err) {
      return { ok: false, error: `世界扩展初值 JSON 格式错误：${err instanceof Error ? err.message : String(err)}` };
    }
    if (!isPlainObject(parsed)) {
      return { ok: false, error: "世界扩展初值必须是 JSON 对象（例如 {}）" };
    }
    for (const reserved of WORLD_MANAGED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(parsed, reserved)) {
        return { ok: false, error: `「${reserved}」由专用表单或页签管理，请勿写入扩展初值 JSON` };
      }
    }
    extras = parsed;
  }

  const rawActions = Array.isArray(draft?.actions) ? draft.actions : [];
  const actionsOut = [];
  const normalDrafts = [];
  const normalPositions = [];

  for (let i = 0; i < rawActions.length; i += 1) {
    const item = rawActions[i];
    if (item?.rawMeta?.ref !== undefined) {
      actionsOut.push(cloneJson(item.rawMeta.refElement ?? { ref: item.rawMeta.ref }));
    } else {
      actionsOut.push(null);
      normalDrafts.push(item);
      normalPositions.push(i);
    }
  }

  if (normalDrafts.length > 0) {
    const validated = validateAndSerializeActions(normalDrafts);
    if (!validated.ok) {
      return { ok: false, error: validated.error.replace(/^私有动作/, "公共动作") };
    }
    for (let k = 0; k < validated.actions.length; k += 1) {
      const pos = normalPositions[k];
      const srcDraft = normalDrafts[k];
      const built = cloneJson(validated.actions[k]);
      const shells = srcDraft?.rawMeta?.shells;
      if (isPlainObject(shells)) {
        for (const [key, shellObj] of Object.entries(shells)) {
          if (Object.prototype.hasOwnProperty.call(built, key) && isPlainObject(shellObj)) {
            built[key] = { ...cloneJson(shellObj), value: built[key] };
          }
        }
      }
      if (srcDraft?.rawMeta?.active_when !== undefined) {
        built.active_when = srcDraft.rawMeta.active_when;
      }
      actionsOut[pos] = built;
    }
  }

  const world = cloneJson(extras);
  const timeExtras = isPlainObject(draft?.timeExtras) ? cloneJson(draft.timeExtras) : {};
  const clockNode = isPlainObject(draft?.timeClockShell)
    ? { ...cloneJson(draft.timeClockShell), value: clockNum }
    : clockNum;
  if (draft?.hasTimeKey || Object.keys(timeExtras).length > 0 || clockNum !== 0 || draft?.timeClockShell) {
    world.time = { ...timeExtras, clock: clockNode };
  }
  if (actionsOut.length > 0 || draft?.hasActionsKey) {
    world.actions = actionsOut;
  }
  if (draft?.hasRoutesKey && draft?.routes !== undefined) {
    world.routes = cloneJson(draft.routes);
  }
  return { ok: true, world };
}

/** world.json 草稿脏态比对快照。 */
export function snapshotWorldInstanceDraft(draft) {
  return JSON.stringify({
    clockText: String(draft?.clockText ?? ""),
    timeClockShell: draft?.timeClockShell ?? null,
    timeExtras: draft?.timeExtras ?? {},
    hasTimeKey: draft?.hasTimeKey === true,
    hasRoutesKey: draft?.hasRoutesKey === true,
    routes: draft?.routes ?? null,
    hasActionsKey: draft?.hasActionsKey === true,
    actions: (draft?.actions ?? []).map((a) => ({
      id: a?.id ?? "",
      name: a?.name ?? "",
      description: a?.description ?? "",
      group: a?.group === true,
      requires_target: a?.requires_target !== false,
      consumes_action_slot: a?.consumes_action_slot !== false,
      notice: a?.notice ?? "",
      requiredAbilitiesText: a?.requiredAbilitiesText ?? "",
      targetAlive: a?.targetAlive ?? "",
      inputsText: a?.inputsText ?? "",
      stagesText: a?.stagesText ?? "",
      selectorsText: a?.selectorsText ?? "",
      rawMeta: a?.rawMeta ?? null,
    })),
    extrasText: String(draft?.extrasText ?? ""),
  });
}

// ---------------------------------------------------------------------------
// 2. 数值规则注册表（effects.json）
// ---------------------------------------------------------------------------

/** 从 effects.json 原始内容构建编辑草稿（保留 groups 策略表）。 */
export function createEffectsDraft(rawEffects) {
  const source = isPlainObject(rawEffects) ? rawEffects : {};
  const patternsObj = isPlainObject(source.patterns) ? source.patterns : {};
  const patterns = Object.entries(patternsObj).map(([key, spec]) => ({
    key,
    regex: isPlainObject(spec) && typeof spec.regex === "string" ? spec.regex : "",
    flags: isPlainObject(spec) && spec.flags === "i" ? "i" : "",
  }));
  const groups = isPlainObject(source.groups) ? cloneJson(source.groups) : {};
  return { patterns, groups };
}

/** 新建一条默认包含 stat/op/value 命名捕获组的数值规则草稿。 */
export function createEmptyEffectPatternDraft(existingPatterns = []) {
  const used = new Set(existingPatterns.map((p) => String(p?.key ?? "").trim()));
  let seq = existingPatterns.length + 1;
  while (used.has(`pattern_${seq}`)) seq += 1;
  return {
    key: `pattern_${seq}`,
    regex: "(?<stat>[A-Za-z_][A-Za-z0-9_]*)\\s*(?<op>[+\\-*/])\\s*(?<value>\\d+(?:\\.\\d+)?)",
    flags: "",
  };
}

/** 校验并组装 effects.json 载荷（预检正则语法与必需命名捕获组 stat/op/value）。 */
export function serializeEffectsDraft(draft) {
  const list = Array.isArray(draft?.patterns) ? draft.patterns : [];
  const seen = new Set();
  const patterns = {};

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i] ?? {};
    const label = `数值规则 #${i + 1}`;
    const key = String(item.key ?? "").trim();
    const regex = String(item.regex ?? "");
    const flags = item.flags === "i" ? "i" : "";

    if (key === "") {
      return { ok: false, error: `${label}：规则键名不能为空` };
    }
    if (seen.has(key)) {
      return { ok: false, error: `${label}：规则键名「${key}」重复` };
    }
    seen.add(key);

    if (regex.trim() === "") {
      return { ok: false, error: `${label}（「${key}」）：正则表达式不能为空` };
    }
    for (const group of EFFECT_REQUIRED_GROUPS) {
      if (!regex.includes(`(?<${group}>`)) {
        return { ok: false, error: `${label}（「${key}」）：缺少必需命名捕获组 (?<${group}>...)` };
      }
    }
    try {
      // eslint-disable-next-line no-new
      new RegExp(regex, `${flags}g`);
    } catch (err) {
      return { ok: false, error: `${label}（「${key}」）：正则语法无效（${err instanceof Error ? err.message : String(err)}）` };
    }

    patterns[key] = flags === "i" ? { regex, flags: "i" } : { regex };
  }

  const groups = isPlainObject(draft?.groups) ? cloneJson(draft.groups) : {};
  const effects = Object.keys(groups).length > 0 ? { patterns, groups } : { patterns };
  return { ok: true, effects };
}

/** effects.json 草稿脏态比对快照。 */
export function snapshotEffectsDraft(draft) {
  return JSON.stringify({
    patterns: (draft?.patterns ?? []).map((p) => ({
      key: String(p?.key ?? ""),
      regex: String(p?.regex ?? ""),
      flags: p?.flags === "i" ? "i" : "",
    })),
    groups: draft?.groups ?? {},
  });
}

// ---------------------------------------------------------------------------
// 3. 进度与升级配置（progression.json）
// ---------------------------------------------------------------------------

function targetDraftOf(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const mode = isPlainObject(src.mode) ? src.mode : { kind: "fixed", value: 1 };
  const isDice = mode.kind === "dice";
  const target = {
    id: typeof src.id === "string" ? src.id : "",
    label: typeof src.label === "string" ? src.label : "",
    path: typeof src.path === "string" ? src.path : "",
    modeKind: isDice ? "dice" : "fixed",
    modeValueText: isDice
      ? typeof mode.expr === "string"
        ? mode.expr
        : "1d6"
      : typeof mode.value === "number" && Number.isFinite(mode.value)
        ? String(mode.value)
        : "1",
  };
  if (isPlainObject(src.gate)) {
    target.gate = cloneJson(src.gate);
  }
  return target;
}

/** 从 progression.json 原始内容构建编辑草稿（null = 禁用升级机制）。 */
export function createProgressionDraft(rawProgression) {
  const enabled = isPlainObject(rawProgression);
  const src = enabled ? rawProgression : DEFAULT_PROGRESSION_CONFIG;
  const curveRaw = Array.isArray(src.curve) ? src.curve : DEFAULT_PROGRESSION_CONFIG.curve;
  const targetsRaw = Array.isArray(src.allocate?.targets) ? src.allocate.targets : [];
  return {
    enabled,
    expPath: typeof src.expPath === "string" ? src.expPath : "",
    pointsPerLevelText:
      typeof src.pointsPerLevel === "number" && Number.isFinite(src.pointsPerLevel)
        ? String(src.pointsPerLevel)
        : "3",
    downgrade: VALID_DOWNGRADE_MODES.has(src.downgrade) ? src.downgrade : "keep",
    skillOptionsText:
      typeof src.skillOptions === "number" && Number.isInteger(src.skillOptions)
        ? String(src.skillOptions)
        : "3",
    skillChoicesText:
      typeof src.skillChoices === "number" && Number.isInteger(src.skillChoices)
        ? String(src.skillChoices)
        : "1",
    curve: curveRaw.map((seg) => ({
      untilLevelText:
        isPlainObject(seg) && typeof seg.untilLevel === "number" && Number.isInteger(seg.untilLevel)
          ? String(seg.untilLevel)
          : "",
      perLevelText:
        isPlainObject(seg) && typeof seg.perLevel === "number" && Number.isFinite(seg.perLevel)
          ? String(seg.perLevel)
          : "10",
    })),
    targets: targetsRaw.map((t) => targetDraftOf(t)),
  };
}

/** 返回启用状态下的默认升级配置草稿。 */
export function createDefaultProgressionDraft() {
  return createProgressionDraft(DEFAULT_PROGRESSION_CONFIG);
}

/** 校验并组装 progression.json 载荷（未启用时返回 null 表示移除文件）。 */
export function serializeProgressionDraft(draft) {
  if (!draft?.enabled) {
    return { ok: true, progression: null };
  }

  const expPath = String(draft.expPath ?? "").trim();
  const pointsNum = Number(String(draft.pointsPerLevelText ?? "").trim());
  if (!Number.isFinite(pointsNum) || pointsNum < 0) {
    return { ok: false, error: "每级可分配点数（pointsPerLevel）必须是非负有限数字" };
  }
  const downgrade = VALID_DOWNGRADE_MODES.has(draft.downgrade) ? draft.downgrade : "";
  if (downgrade === "") {
    return { ok: false, error: "降级策略（downgrade）只允许 keep 或 regrant" };
  }
  const skillOptionsText = String(draft.skillOptionsText ?? "").trim();
  const skillOptions = Number(skillOptionsText);
  if (!/^\d+$/.test(skillOptionsText) || !Number.isSafeInteger(skillOptions) || skillOptions < 0) {
    return { ok: false, error: "技能候选数（skillOptions）必须是非负整数" };
  }
  const skillChoicesText = String(draft.skillChoicesText ?? "").trim();
  const skillChoices = Number(skillChoicesText);
  if (!/^\d+$/.test(skillChoicesText) || skillChoices !== 1) {
    return { ok: false, error: "技能选择数（skillChoices）当前只支持 1" };
  }

  const curveDraft = Array.isArray(draft.curve) ? draft.curve : [];
  const hasExp = expPath !== "";
  const hasCurve = curveDraft.length > 0;
  if (hasExp !== hasCurve) {
    return { ok: false, error: "expPath 与经验曲线 curve 必须同时填写（或同时留空表示纯事件式等级）" };
  }

  let curveOut;
  if (hasExp) {
    if (!/^characters\.\{cid\}\..+$/.test(expPath)) {
      return { ok: false, error: `expPath 必须形如 characters.{cid}.<路径>（收到「${expPath}」）` };
    }
    curveOut = [];
    let prevUntil = 0;
    for (let i = 0; i < curveDraft.length; i += 1) {
      const seg = curveDraft[i] ?? {};
      const label = `经验曲线分段 #${i + 1}`;
      const untilText = String(seg.untilLevelText ?? "").trim();
      const perText = String(seg.perLevelText ?? "").trim();
      const perLevel = Number(perText);
      if (perText === "" || !Number.isFinite(perLevel) || perLevel <= 0) {
        return { ok: false, error: `${label}：每级所需经验（perLevel）必须是正数` };
      }
      if (untilText === "") {
        if (i !== curveDraft.length - 1) {
          return { ok: false, error: `${label}：只有最后一段允许留空 untilLevel（表示无上限）` };
        }
        curveOut.push({ untilLevel: null, perLevel });
      } else {
        const untilLevel = Number(untilText);
        if (!/^\d+$/.test(untilText) || !Number.isSafeInteger(untilLevel) || untilLevel <= 0) {
          return { ok: false, error: `${label}：untilLevel 必须是正整数（或末段留空）` };
        }
        if (untilLevel <= prevUntil) {
          return { ok: false, error: `${label}：untilLevel（${untilLevel}）必须大于前一段（${prevUntil}）` };
        }
        prevUntil = untilLevel;
        curveOut.push({ untilLevel, perLevel });
      }
    }
  }

  const targetsDraft = Array.isArray(draft.targets) ? draft.targets : [];
  const seenIds = new Set();
  const seenPaths = new Set();
  const targetsOut = [];
  for (let i = 0; i < targetsDraft.length; i += 1) {
    const t = targetsDraft[i] ?? {};
    const labelIdx = `加点目标 #${i + 1}`;
    const id = String(t.id ?? "").trim();
    const path = String(t.path ?? "").trim();
    const label = String(t.label ?? "").trim();
    if (id === "") return { ok: false, error: `${labelIdx}：id 不能为空` };
    if (seenIds.has(id)) return { ok: false, error: `${labelIdx}：id「${id}」重复` };
    seenIds.add(id);

    if (path === "" || !/^characters\.\{cid\}\..+$/.test(path)) {
      return { ok: false, error: `${labelIdx}（「${id}」）：path 必须形如 characters.{cid}.<路径>` };
    }
    if (seenPaths.has(path)) return { ok: false, error: `${labelIdx}（「${id}」）：path「${path}」重复` };
    seenPaths.add(path);

    const valText = String(t.modeValueText ?? "").trim();
    let mode;
    if (t.modeKind === "dice") {
      if (valText === "") return { ok: false, error: `${labelIdx}（「${id}」）：掷骰表达式不能为空` };
      mode = { kind: "dice", expr: valText };
    } else {
      const value = Number(valText);
      if (valText === "" || !Number.isFinite(value)) {
        return { ok: false, error: `${labelIdx}（「${id}」）：固定增量必须是有限数字` };
      }
      mode = { kind: "fixed", value };
    }

    const entry = {
      id,
      ...(label !== "" ? { label } : {}),
      path,
      mode,
      ...(isPlainObject(t.gate) ? { gate: cloneJson(t.gate) } : {}),
    };
    targetsOut.push(entry);
  }

  const progression = {
    ...(hasExp ? { expPath, curve: curveOut } : {}),
    pointsPerLevel: pointsNum,
    downgrade,
    skillOptions,
    skillChoices,
    ...(targetsOut.length > 0 ? { allocate: { targets: targetsOut } } : {}),
  };
  return { ok: true, progression };
}

/** progression.json 草稿脏态比对快照。 */
export function snapshotProgressionDraft(draft) {
  return JSON.stringify({
    enabled: draft?.enabled === true,
    expPath: String(draft?.expPath ?? ""),
    pointsPerLevelText: String(draft?.pointsPerLevelText ?? ""),
    downgrade: String(draft?.downgrade ?? "keep"),
    skillOptionsText: String(draft?.skillOptionsText ?? ""),
    skillChoicesText: String(draft?.skillChoicesText ?? ""),
    curve: (draft?.curve ?? []).map((seg) => ({
      untilLevelText: String(seg?.untilLevelText ?? ""),
      perLevelText: String(seg?.perLevelText ?? ""),
    })),
    targets: (draft?.targets ?? []).map((t) => ({
      id: String(t?.id ?? ""),
      label: String(t?.label ?? ""),
      path: String(t?.path ?? ""),
      modeKind: t?.modeKind === "dice" ? "dice" : "fixed",
      modeValueText: String(t?.modeValueText ?? ""),
      gate: t?.gate ?? null,
    })),
  });
}

// ---------------------------------------------------------------------------
// 4. 突发公式配置（incident.json）
// ---------------------------------------------------------------------------

function readIncidentSection(raw, key) {
  if (key === "d.log_ratio") return raw?.d?.log_ratio;
  if (key === "d.absolute_diff") return raw?.d?.absolute_diff;
  return raw?.[key];
}

function sectionDraftOf(rawSection, defaultSection) {
  const src = isPlainObject(rawSection) ? rawSection : {};
  const fallback = isPlainObject(defaultSection) ? defaultSection : {};
  const expr = typeof src.expr === "string" ? src.expr : typeof fallback.expr === "string" ? fallback.expr : "";
  const constsObj = isPlainObject(src.consts)
    ? src.consts
    : src.consts === undefined && !isPlainObject(rawSection) && isPlainObject(fallback.consts)
      ? fallback.consts
      : undefined;
  const note = typeof src._ === "string" ? src._ : undefined;
  const extras = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "expr" || k === "consts" || k === "_") continue;
    extras[k] = cloneJson(v);
  }
  return {
    expr,
    constsText: constsObj !== undefined ? formatJson(constsObj) : "",
    ...(note !== undefined ? { note } : {}),
    ...(Object.keys(extras).length > 0 ? { extras } : {}),
  };
}

/** 从 incident.json 原始内容构建编辑草稿（保留 _说明、各段 _ 注释与未知扩展字段）。 */
export function createIncidentDraft(rawIncident) {
  const source = isPlainObject(rawIncident) ? rawIncident : DEFAULT_INCIDENT_CONFIG;
  const dObj = isPlainObject(source.d) ? source.d : DEFAULT_INCIDENT_CONFIG.d;
  const method = VALID_INCIDENT_METHODS.has(dObj.method) ? dObj.method : "log_ratio";
  const formulas = {};
  for (const spec of INCIDENT_FORMULA_SPECS) {
    formulas[spec.key] = sectionDraftOf(
      readIncidentSection(source, spec.key),
      readIncidentSection(DEFAULT_INCIDENT_CONFIG, spec.key),
    );
  }
  const rootExtras = {};
  for (const [k, v] of Object.entries(source)) {
    if (k === "_说明" || k === "d" || k === "f" || k === "g" || k === "p_hit" || k === "p_malign" || k === "severity") {
      continue;
    }
    rootExtras[k] = cloneJson(v);
  }
  const dExtras = {};
  for (const [k, v] of Object.entries(dObj)) {
    if (k === "method" || k === "log_ratio" || k === "absolute_diff") continue;
    dExtras[k] = cloneJson(v);
  }
  return {
    rootNote: typeof source._说明 === "string" ? source._说明 : undefined,
    rootExtras,
    dExtras,
    method,
    formulas,
  };
}

/** 恢复默认标定突发公式草稿（保留现有 _说明 / 各段 _ 注释字段不丢失）。 */
export function createDefaultIncidentDraft(existingDraft) {
  const fresh = createIncidentDraft(DEFAULT_INCIDENT_CONFIG);
  if (existingDraft) {
    if (existingDraft.rootNote !== undefined) fresh.rootNote = existingDraft.rootNote;
    if (isPlainObject(existingDraft.rootExtras)) fresh.rootExtras = cloneJson(existingDraft.rootExtras);
    if (isPlainObject(existingDraft.dExtras)) fresh.dExtras = cloneJson(existingDraft.dExtras);
    for (const spec of INCIDENT_FORMULA_SPECS) {
      const prev = existingDraft.formulas?.[spec.key];
      if (prev?.note !== undefined) {
        fresh.formulas[spec.key].note = prev.note;
      }
    }
  }
  return fresh;
}

/** 校验并组装 incident.json 载荷（保留 _说明、各段 _ 注释与扩展键）。 */
export function serializeIncidentDraft(draft) {
  const method = VALID_INCIDENT_METHODS.has(draft?.method) ? draft.method : "";
  if (method === "") {
    return { ok: false, error: "错位度算法（d.method）只允许 log_ratio 或 absolute_diff" };
  }

  const builtSections = {};
  for (const spec of INCIDENT_FORMULA_SPECS) {
    const sec = draft?.formulas?.[spec.key] ?? {};
    const expr = String(sec.expr ?? "").trim();
    if (expr === "") {
      return { ok: false, error: `突发公式 ${spec.key} 的表达式 expr 不能为空` };
    }
    let consts;
    const constsTrimmed = String(sec.constsText ?? "").trim();
    if (constsTrimmed !== "") {
      let parsed;
      try {
        parsed = JSON.parse(constsTrimmed);
      } catch (err) {
        return {
          ok: false,
          error: `突发公式 ${spec.key} 的 consts JSON 无效：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (!isPlainObject(parsed)) {
        return { ok: false, error: `突发公式 ${spec.key} 的 consts 必须是 JSON 对象` };
      }
      for (const [ck, cv] of Object.entries(parsed)) {
        if (typeof cv !== "number" || !Number.isFinite(cv)) {
          return { ok: false, error: `突发公式 ${spec.key} 的 consts.${ck} 必须是有限数字` };
        }
      }
      if (Object.keys(parsed).length > 0) {
        consts = parsed;
      }
    }
    const obj = {
      ...(isPlainObject(sec.extras) ? cloneJson(sec.extras) : {}),
      ...(sec.note !== undefined ? { _: sec.note } : {}),
      expr,
      ...(consts !== undefined ? { consts } : {}),
    };
    builtSections[spec.key] = obj;
  }

  const incident = {
    ...(draft?.rootNote !== undefined ? { _说明: draft.rootNote } : {}),
    ...(isPlainObject(draft?.rootExtras) ? cloneJson(draft.rootExtras) : {}),
    d: {
      ...(isPlainObject(draft?.dExtras) ? cloneJson(draft.dExtras) : {}),
      method,
      log_ratio: builtSections["d.log_ratio"],
      absolute_diff: builtSections["d.absolute_diff"],
    },
    f: builtSections.f,
    g: builtSections.g,
    p_hit: builtSections.p_hit,
    p_malign: builtSections.p_malign,
    severity: builtSections.severity,
  };
  return { ok: true, incident };
}

/** incident.json 草稿脏态比对快照。 */
export function snapshotIncidentDraft(draft) {
  const formulas = {};
  for (const spec of INCIDENT_FORMULA_SPECS) {
    const sec = draft?.formulas?.[spec.key] ?? {};
    formulas[spec.key] = {
      expr: String(sec.expr ?? ""),
      constsText: String(sec.constsText ?? ""),
      note: sec.note ?? null,
    };
  }
  return JSON.stringify({
    rootNote: draft?.rootNote ?? null,
    method: String(draft?.method ?? "log_ratio"),
    formulas,
  });
}
