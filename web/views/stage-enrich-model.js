/**
 * 主舞台富化纯逻辑模型（零 DOM、零网络、import 期零副作用）：
 * - sessionIconUrl：校验安全图标文件名并构造会话隔离图标资产 URL；
 * - buildVisibleEntityIndex：严格遵循拟真/全知视角与 status.denied 集合，
 *   提取可见角色、技能、持续状态、装备/物品与世界具名实体，剥离被遮蔽字段；
 * - tokenizeEnrichedText：保护围栏代码块与行内代码，按名称长度降序执行不重叠最长匹配；
 * - formatRollDetail / summarizeRollBadge：掷骰记录明细与角标摘要格式化。
 */

import { sessionAvatarUrl } from "./avatar-cropper.js";

const HIDDEN_TAG_KEYS = new Set(["tags", "detags", "extend_tags", "ref", "active_when"]);

const SAFE_ICON_EXT = /\.(?:png|jpe?g|webp)$/i;
const UNSAFE_FILENAME_CHARS = /[/\\]|\.\.|[\x00-\x1f\x7f]/;

const KIND_PRIORITY = {
  character: 5,
  status: 4,
  skill: 3,
  item: 2,
  world: 1,
};

const KIND_LABELS = {
  character: "角色",
  status: "状态",
  skill: "技能",
  item: "物品",
  world: "世界",
};

const CHAR_EXCLUDED_CONTAINERS = new Set([
  "workingset",
  "relations",
  "tools",
  "pending_invitation",
  "routes",
  "actions",
  "level",
  "location",
  "initiative",
]);

const CHAR_SKIP_FIELDS = new Set([
  "id",
  "name",
  "avatar",
  "icon",
  "gender",
  "age",
  "personality",
  "describe",
  "description",
  "isPlayer",
  "isSecondary",
  "level",
  "location",
  "workingset",
  "relations",
  "tools",
  "pending_invitation",
  "routes",
  "actions",
  "initiative",
  "skills",
  "statuses",
  "group",
  "timer",
  "attachtags",
  "has_tag",
]);

const ENTITY_SKIP_FIELDS = new Set([
  "id",
  "name",
  "icon",
  "describe",
  "description",
]);

const WORLD_EXCLUDED_BRANCHES = new Set([
  "time",
  "directives",
  "incident",
  "actions",
  "routes",
  "calendars",
]);

const ROLL_SOURCE_LABELS = {
  action: "动作",
  initiative: "先攻",
  incident: "突发",
  status_save: "状态豁免",
  status_periodic: "持续效果",
  upgrade: "升级加点",
  other: "检定",
};

const CODE_SEGMENT_RE = /```[\s\S]*?```|`[^`\n]+`/g;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTerminalShell(value) {
  return isPlainObject(value) && Object.hasOwn(value, "value") && Array.isArray(value.tags);
}

function unwrapLeaf(value) {
  return isTerminalShell(value) ? value.value : value;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatScalarValue(value) {
  const unwrapped = unwrapLeaf(value);
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (trimmed === "") return null;
    return trimmed.length > 120 ? `${trimmed.slice(0, 117)}…` : trimmed;
  }
  if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) {
    return String(unwrapped);
  }
  if (typeof unwrapped === "boolean") {
    return unwrapped ? "是" : "否";
  }
  return null;
}

function formatSummaryValue(value) {
  const unwrapped = unwrapLeaf(value);
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (Array.isArray(unwrapped)) {
    const parts = unwrapped
      .map((item) => {
        const inner = unwrapLeaf(item);
        return typeof inner === "string" && inner.trim() !== "" ? inner.trim() : null;
      })
      .filter((item) => item !== null);
    return parts.length > 0 ? parts.join("；") : null;
  }
  return null;
}

/**
 * 校验安全图片文件名并构造当前活跃会话的隔离图标资产 URL。
 * 非法文件名（含 /、\、..、控制字符或非允许扩展名）或空值返回 null。
 *
 * @param {string | null | undefined} filename
 * @param {string | number | null | undefined} [runId]
 * @returns {string | null}
 */
export function sessionIconUrl(filename, runId) {
  if (typeof filename !== "string") return null;
  const trimmed = filename.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "..") return null;
  if (UNSAFE_FILENAME_CHARS.test(trimmed)) return null;
  if (!SAFE_ICON_EXT.test(trimmed)) return null;
  const base = `/api/session/assets/icons/${encodeURIComponent(trimmed)}`;
  const run = runId !== undefined && runId !== null ? String(runId) : "";
  return run === "" ? base : `${base}?run=${encodeURIComponent(run)}`;
}

/**
 * 构建当前视角可见的实体词典（零剧透）。
 * 仅在 mode === "realistic" 且 state.status.playerCid 非空时启用 status.denied 过滤；
 * 全知模式或无玩家角色时 denied 视为空集合。
 *
 * @param {{ state?: any, mode?: string, runId?: string | number | null }} options
 * @returns {{ entries: Array<object>, byKey: Map<string, object>, sortedNames: string[] }}
 */
export function buildVisibleEntityIndex({ state, mode = "realistic", runId = null } = {}) {
  const safeState = isPlainObject(state) ? state : {};
  const statusObj = isPlainObject(safeState.status) ? safeState.status : null;
  const playerCid =
    typeof statusObj?.playerCid === "string" && statusObj.playerCid !== ""
      ? statusObj.playerCid
      : null;
  const effectiveMode = playerCid !== null && mode !== "omniscient" ? "realistic" : "omniscient";
  const deniedSet =
    effectiveMode === "realistic" && Array.isArray(statusObj?.denied)
      ? new Set(statusObj.denied.filter((p) => typeof p === "string"))
      : new Set();
  const isDenied = (path) => deniedSet.has(path);
  const effectiveRunId = runId !== undefined && runId !== null ? runId : (safeState.runId ?? null);

  const byKey = new Map();

  function addEntry(entry) {
    if (!entry || typeof entry.name !== "string") return;
    const name = entry.name.trim();
    if ([...name].length < 2) return;
    const normalized = { ...entry, name };
    const existing = byKey.get(name);
    if (!existing || (KIND_PRIORITY[normalized.kind] ?? 0) > (KIND_PRIORITY[existing.kind] ?? 0)) {
      byKey.set(name, normalized);
    }
  }

  function readVisibleString(obj, key, basePath) {
    if (!Object.hasOwn(obj, key)) return null;
    const path = `${basePath}.${key}`;
    if (isDenied(path)) return null;
    const value = unwrapLeaf(obj[key]);
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }

  function readVisibleScalar(obj, key, basePath) {
    if (!Object.hasOwn(obj, key)) return null;
    const path = `${basePath}.${key}`;
    if (isDenied(path)) return null;
    return formatScalarValue(obj[key]);
  }

  function collectFields(obj, basePath, skipKeys, max = 6) {
    const fields = [];
    for (const [key, raw] of Object.entries(obj)) {
      if (HIDDEN_TAG_KEYS.has(key) || skipKeys.has(key)) continue;
      const childPath = `${basePath}.${key}`;
      if (isDenied(childPath)) continue;
      const value = formatScalarValue(raw);
      if (value === null) continue;
      fields.push({ key, value });
      if (fields.length >= max) break;
    }
    return fields;
  }

  function extractEntitySummary(obj, basePath) {
    for (const key of ["describe", "description", "effects"]) {
      if (!Object.hasOwn(obj, key)) continue;
      const path = `${basePath}.${key}`;
      if (isDenied(path)) continue;
      const formatted = formatSummaryValue(obj[key]);
      if (formatted !== null) return formatted;
    }
    return "";
  }

  function extractIconUrl(obj, basePath) {
    if (!Object.hasOwn(obj, "icon")) return null;
    const path = `${basePath}.icon`;
    if (isDenied(path)) return null;
    const raw = unwrapLeaf(obj.icon);
    return typeof raw === "string" ? sessionIconUrl(raw, effectiveRunId) : null;
  }

  function scanNamedEntities(node, currentPath, kind, visited) {
    if (node === null || node === undefined || typeof node !== "object") return;
    if (isTerminalShell(node)) return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        scanNamedEntities(node[i], `${currentPath}[${i}]`, kind, visited);
      }
      return;
    }

    if (!isPlainObject(node)) return;

    const hasName = Object.hasOwn(node, "name");
    const rawName = hasName ? unwrapLeaf(node.name) : null;
    const namePath = `${currentPath}.name`;

    if (hasName && typeof rawName === "string" && rawName.trim() !== "") {
      if (!isDenied(namePath)) {
        addEntry({
          kind,
          name: rawName.trim(),
          subtitle: KIND_LABELS[kind] ?? kind,
          summary: extractEntitySummary(node, currentPath),
          fields: collectFields(node, currentPath, ENTITY_SKIP_FIELDS, 6),
          avatarUrl: null,
          iconUrl: extractIconUrl(node, currentPath),
          path: currentPath,
        });
      }
      for (const [key, value] of Object.entries(node)) {
        if (HIDDEN_TAG_KEYS.has(key) || ENTITY_SKIP_FIELDS.has(key)) continue;
        if (value && typeof value === "object" && !isTerminalShell(value)) {
          scanNamedEntities(value, `${currentPath}.${key}`, kind, visited);
        }
      }
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      if (HIDDEN_TAG_KEYS.has(key)) continue;
      if (value && typeof value === "object" && !isTerminalShell(value)) {
        scanNamedEntities(value, `${currentPath}.${key}`, kind, visited);
      }
    }
  }

  const visited = new Set();

  // 1. 角色及其可见技能、持续状态、装备与物品
  const characters = isPlainObject(safeState.characters) ? safeState.characters : {};
  for (const [cid, charNode] of Object.entries(characters)) {
    if (!isPlainObject(charNode)) continue;
    const base = `characters.${cid}`;
    if (isDenied(`${base}.name`)) continue;

    const name = readVisibleString(charNode, "name", base);
    if (name !== null) {
      const subtitleParts = [];
      if (Object.hasOwn(charNode, "isPlayer") && !isDenied(`${base}.isPlayer`) && unwrapLeaf(charNode.isPlayer) === true) {
        subtitleParts.push("主控");
      } else if (Object.hasOwn(charNode, "isSecondary") && !isDenied(`${base}.isSecondary`) && unwrapLeaf(charNode.isSecondary) === true) {
        subtitleParts.push("次级");
      }
      const level = readVisibleScalar(charNode, "level", base);
      if (level !== null) subtitleParts.push(`Lv.${level}`);
      if (Object.hasOwn(charNode, "location")) {
        const loc = charNode.location;
        if (isPlainObject(loc) && !isTerminalShell(loc)) {
          const locName = readVisibleString(loc, "name", `${base}.location`);
          if (locName !== null) subtitleParts.push(locName);
        } else {
          const locText = readVisibleScalar(charNode, "location", base);
          if (locText !== null) subtitleParts.push(locText);
        }
      }

      const summaryParts = [];
      const gender = readVisibleString(charNode, "gender", base);
      if (gender !== null) summaryParts.push(gender);
      const age = readVisibleScalar(charNode, "age", base);
      if (age !== null) summaryParts.push(`${age}岁`);
      const personality = readVisibleString(charNode, "personality", base);
      if (personality !== null) summaryParts.push(personality);
      if (summaryParts.length === 0) {
        const desc = readVisibleString(charNode, "describe", base) ?? readVisibleString(charNode, "description", base);
        if (desc !== null) summaryParts.push(desc);
      }

      const avatarFile = readVisibleString(charNode, "avatar", base);
      const avatarUrl = avatarFile !== null ? sessionAvatarUrl(avatarFile, effectiveRunId) : null;

      addEntry({
        kind: "character",
        name,
        subtitle: subtitleParts.join(" · "),
        summary: summaryParts.join(" · "),
        fields: collectFields(charNode, base, CHAR_SKIP_FIELDS, 6),
        avatarUrl,
        iconUrl: null,
        path: base,
      });
    }

    for (const [key, value] of Object.entries(charNode)) {
      if (HIDDEN_TAG_KEYS.has(key) || CHAR_EXCLUDED_CONTAINERS.has(key)) continue;
      if (!value || typeof value !== "object" || isTerminalShell(value)) continue;
      const kind = key === "skills" ? "skill" : key === "statuses" ? "status" : "item";
      scanNamedEntities(value, `${base}.${key}`, kind, visited);
    }
  }

  // 2. 世界树可见具名实体
  const world = isPlainObject(safeState.world) ? safeState.world : {};
  for (const [key, value] of Object.entries(world)) {
    if (HIDDEN_TAG_KEYS.has(key) || WORLD_EXCLUDED_BRANCHES.has(key)) continue;
    if (!value || typeof value !== "object" || isTerminalShell(value)) continue;
    scanNamedEntities(value, `world.${key}`, "world", visited);
  }

  const entries = [...byKey.values()].sort((a, b) => {
    const lenDiff = [...b.name].length - [...a.name].length;
    if (lenDiff !== 0) return lenDiff;
    return (KIND_PRIORITY[b.kind] ?? 0) - (KIND_PRIORITY[a.kind] ?? 0);
  });
  const sortedNames = entries.map((entry) => entry.name);

  return { entries, byKey, sortedNames };
}

/**
 * 将文本切分为普通文本、受保护代码段与实体命中段。
 * 保证所有段 .text 拼接后逐字等于原输入 text。
 *
 * @param {string} text
 * @param {{ byKey: Map<string, object>, sortedNames: string[] } | null | undefined} entityIndex
 * @returns {Array<{ type: "text" | "code" | "entity", text: string, entity?: object }>}
 */
export function tokenizeEnrichedText(text, entityIndex) {
  const source = String(text ?? "");
  if (
    source === "" ||
    !entityIndex ||
    !(entityIndex.byKey instanceof Map) ||
    !Array.isArray(entityIndex.sortedNames) ||
    entityIndex.sortedNames.length === 0
  ) {
    return [{ type: "text", text: source }];
  }

  const names = [...new Set(entityIndex.sortedNames.filter((n) => typeof n === "string" && n.length > 0))]
    .sort((a, b) => [...b].length - [...a].length);
  if (names.length === 0) {
    return [{ type: "text", text: source }];
  }

  const entityRe = new RegExp(names.map(escapeRegExp).join("|"), "g");
  const tokens = [];

  function tokenizePlain(chunk) {
    if (chunk === "") return;
    entityRe.lastIndex = 0;
    let cursor = 0;
    let match;
    while ((match = entityRe.exec(chunk)) !== null) {
      if (match.index > cursor) {
        tokens.push({ type: "text", text: chunk.slice(cursor, match.index) });
      }
      const matchedText = match[0];
      const entity = entityIndex.byKey.get(matchedText);
      if (entity) {
        tokens.push({ type: "entity", text: matchedText, entity });
      } else {
        tokens.push({ type: "text", text: matchedText });
      }
      cursor = match.index + matchedText.length;
    }
    if (cursor < chunk.length) {
      tokens.push({ type: "text", text: chunk.slice(cursor) });
    }
  }

  CODE_SEGMENT_RE.lastIndex = 0;
  let lastIndex = 0;
  let codeMatch;
  while ((codeMatch = CODE_SEGMENT_RE.exec(source)) !== null) {
    if (codeMatch.index > lastIndex) {
      tokenizePlain(source.slice(lastIndex, codeMatch.index));
    }
    tokens.push({ type: "code", text: codeMatch[0] });
    lastIndex = codeMatch.index + codeMatch[0].length;
  }
  if (lastIndex < source.length) {
    tokenizePlain(source.slice(lastIndex));
  }

  return tokens.length > 0 ? tokens : [{ type: "text", text: source }];
}

/**
 * 格式化单条掷骰记录为悬浮明细行视图模型。
 *
 * @param {object} record
 * @returns {{
 *   sourceLabel: string,
 *   label: string,
 *   formulaText: string,
 *   diceGroupsText: string,
 *   keptText: string,
 *   totalText: string,
 *   gateBadge: { text: string, tone: "success" | "danger" } | null
 * }}
 */
export function formatRollDetail(record) {
  const r = isPlainObject(record) ? record : {};
  const sourceLabel = ROLL_SOURCE_LABELS[r.source] ?? "检定";
  const label = typeof r.label === "string" && r.label.trim() !== "" ? r.label.trim() : sourceLabel;
  const groups = Array.isArray(r.rolls) ? r.rolls : [];
  const dice = Number.isInteger(r.dice) && r.dice > 0 ? r.dice : 1;
  const face = Number.isInteger(r.face) && r.face > 0 ? r.face : 20;
  const times = Number.isInteger(r.times) && r.times > 0 ? r.times : Math.max(1, groups.length);
  const keep = r.keep === "low" ? "low" : "high";
  const keepLabel = keep === "low" ? "取低" : "取高";

  let formulaText = "";
  if (typeof r.formula === "string" && r.formula.trim() !== "") {
    formulaText = r.formula.trim();
  } else {
    formulaText = `${dice}d${face}${times > 1 ? ` ×${times} ${keepLabel}` : ""}`;
  }

  const keptText = typeof r.kept === "number" && Number.isFinite(r.kept) ? String(r.kept) : "";
  const totalText =
    typeof r.total === "number" && Number.isFinite(r.total)
      ? String(r.total)
      : keptText;

  let diceGroupsText = "";
  if (groups.length > 0) {
    if (times > 1 || groups.length > 1) {
      const formattedGroups = groups
        .map((group) => `[${Array.isArray(group) ? group.join(", ") : ""}]`)
        .join(", ");
      diceGroupsText = keptText !== ""
        ? `${formattedGroups} → ${keepLabel} ${keptText}`
        : formattedGroups;
    } else {
      const firstGroup = Array.isArray(groups[0]) ? groups[0] : [];
      if (firstGroup.length > 1) {
        diceGroupsText = keptText !== ""
          ? `${dice}d${face} → [${firstGroup.join(", ")}] = ${keptText}`
          : `[${firstGroup.join(", ")}]`;
      } else {
        diceGroupsText = `[${firstGroup.join(", ")}]`;
      }
    }
  }

  let gateBadge = null;
  if (isPlainObject(r.gate) && typeof r.gate.passed === "boolean") {
    const outcome = r.gate.passed ? "通过" : "失败";
    const hasDc = typeof r.gate.dc === "number" && Number.isFinite(r.gate.dc);
    gateBadge = {
      text: hasDc ? `${outcome} (DC ${r.gate.dc})` : outcome,
      tone: r.gate.passed ? "success" : "danger",
    };
  }

  return {
    sourceLabel,
    label,
    formulaText,
    diceGroupsText,
    keptText,
    totalText,
    gateBadge,
  };
}

/**
 * 汇总一组掷骰记录的角标摘要文案与色调。
 *
 * @param {Array<object> | null | undefined} rolls
 * @returns {{ count: number, badgeText: string, tone: "neutral" | "success" | "danger" }}
 */
export function summarizeRollBadge(rolls) {
  const list = Array.isArray(rolls) ? rolls.filter((r) => isPlainObject(r)) : [];
  const count = list.length;
  if (count === 0) {
    return { count: 0, badgeText: "", tone: "neutral" };
  }

  let badgeText;
  if (count === 1) {
    const only = list[0];
    const displayNum =
      typeof only.total === "number" && Number.isFinite(only.total)
        ? only.total
        : typeof only.kept === "number" && Number.isFinite(only.kept)
          ? only.kept
          : null;
    badgeText = displayNum !== null ? `🎲 ${displayNum}` : "🎲 1";
  } else {
    badgeText = `🎲 ×${count}`;
  }

  const gated = list.filter((r) => isPlainObject(r.gate) && typeof r.gate.passed === "boolean");
  let tone = "neutral";
  if (gated.some((r) => r.gate.passed === false)) {
    tone = "danger";
  } else if (gated.length === count) {
    tone = "success";
  }

  return { count, badgeText, tone };
}
