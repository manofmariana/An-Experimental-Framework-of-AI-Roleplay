/**
 * 游玩页流式区 view：
 * 流式卡片（三 agent 同构 panel + 思维链/原始返回/提示词模态 + 回滚/重 roll/编辑菜单）、
 * 过程卡折叠（角色决策 / GM 裁决 / 技能可单卡收起，精简阅读模式默认折叠）、
 * 流式思考链折叠胶囊、Hero 欢迎舞台、panels 卡片 Map、renderHistory 历史回显、
 * dropCardsFrom 重 roll 乐观清卡、钉底滚动。
 *
 * 阅读焦点的稳定性：正文卡、玩家卡与突发卡永不折叠（正文始终完整呈现）；
 * 过程卡折叠态只影响过程正文可见性，流式在途恒展开，卡片头摘要保证收起后仍可读核心信息。
 *
 * 竞态 4 收口（会话绑定 modal 晚到）：showPrompts/showHistoryReasoning 打开时捕获 runId，
 * await 后经 isModalLive（捕获 runId === 当前 runId 且 overlay.isConnected）核验才填内容；
 * 所有 modal 经 trackModal 注册统一生命周期——runId 变化由编排层统一 close
 * （挂 document.body 的也不例外），remove 后 isConnected=false 兜住已发出的晚到响应。
 *
 * 状态所有权：本 view 持有 view 局部态——streamEl/panels/scrollPinned/compactMode（renderPlay
 * 建立，不随会话 reset；reset 规则表见 play.js 头注）。
 *
 * 纯 ESM：el/api/getState/命令通道/trackModal/confirm 全部注入，不 import app.js
 * （import 期零副作用；浏览器 view，内部函数使用 document 全局）。
 */
import { isModalLive } from "../async-guards.js";
import { createHoverCard } from "../ui/index.js";
import { wireNativeDialog } from "../ui/overlays.js";
import { applyAvatarContent, sessionAvatarUrl } from "./avatar-cropper.js";
import { renderSkillDialoguePanel } from "./skill-dialogue.js";
import {
  buildVisibleEntityIndex,
  formatRollDetail,
  summarizeRollBadge,
  tokenizeEnrichedText,
} from "./stage-enrich-model.js";

const BADGE = { character: "【角色】", gm: "【GM】", prose: "【正文】", skill: "【技能】" };
const ENTITY_KIND_LABELS = { character: "角色", status: "状态", skill: "技能", item: "物品", world: "世界" };

/** 可折叠过程卡的类型（正文/玩家/突发卡不在其中：阅读焦点永不折叠）。 */
const FOLD_KINDS = new Set(["character", "gm", "skill"]);

/** 空态默认标题。 */
const EMPTY_TITLE = "开始一段新故事";
/** 空态默认描述。 */
const EMPTY_DESCRIPTION = "选择世界包并命名存档，即可开启新的旅程；也可以继续之前的历史会话。";

/** 生成中文案（流式在途的过程卡摘要）。 */
const STREAMING_SUMMARY = "生成中…";

/** 给节点追加类名（类名表缺失时静默跳过）。 */
function addClass(node, className) {
  node?.classList?.add?.(className);
}

/** 移除节点类名（类名表缺失时静默跳过）。 */
function removeClass(node, className) {
  node?.classList?.remove?.(className);
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(path: string) => Promise<any>} deps.api GET JSON 助手
 * @param {() => any} deps.getState store 只读口（S()）
 * @param {(type: string, fields?: object) => void} deps.sendCmd 默认失败处理命令通道（rollback/重 roll）
 * @param {(type: string, fields?: object) => Promise<any>} deps.sendCommand 精确应答通道（edit_result）
 * @param {(overlay: any) => () => void} deps.trackModal 注册会话绑定 modal，返回 close
 * @param {(msg: string) => boolean} deps.confirm
 * @param {(pinned: boolean) => void} [deps.onScrollPinChange] 钉底状态变化回调（编排层联动滚动提示）
 * @param {boolean} [deps.initialCompact] 初始是否精简阅读（true = 过程卡默认折叠；缺省展开）
 * @param {() => string} [deps.getStatusMode] 视角读取口（realistic / omniscient；缺省 realistic）
 * @param {boolean} [deps.initialEnrich] 初始是否启用实体悬浮卡与内联图标（缺省 true）
 * @param {() => void} [deps.onNewSession] 欢迎舞台「开始新会话」快捷入口
 * @param {() => void} [deps.onOpenSessions] 欢迎舞台「查看历史会话」快捷入口
 */
export function createPlayStream({
  el,
  api,
  getState,
  sendCmd,
  sendCommand,
  trackModal,
  confirm,
  onScrollPinChange,
  initialCompact = false,
  getStatusMode,
  initialEnrich = true,
  onNewSession,
  onOpenSessions,
}) {
  /** 流区根元素（mount 后非空；模块加载早于 renderPlay 的极端时序下方法全部空转） */
  let streamEl = null;
  /** 当前流式卡片：角色按 agent/CID 分轨，避免同轮多角色互相覆盖。 */
  const panels = new Map();
  /** 钉底状态：近底（40px 内）跟随流式输出，用户上滑后松钉不再拽回 */
  let scrollPinned = true;
  /** 居中空态节点（有卡片/历史行时自动摘除；null = 当前无空态）。 */
  let emptyEl = null;
  /** 精简阅读偏好：false = 默认展开过程卡（角色决策 / GM 裁决 / 技能）。 */
  let compactMode = initialCompact === true;
  /** 主舞台实体词条高亮与内联图标总开关。 */
  let enrichEnabled = initialEnrich !== false;
  /** 全部可折叠过程卡的卡态登记（切模式统一同步；清流区一并清空）。 */
  const foldables = new Set();
  /** 当前挂载的悬浮卡实例集（清流/重渲时统一 dispose 防泄漏）。 */
  const activeHoverCards = new Set();

  function disposeHoverCards() {
    for (const hc of activeHoverCards) hc.dispose?.();
    activeHoverCards.clear();
  }

  function registerHoverCard(trigger, renderContent, placement = "top") {
    const hc = createHoverCard({ el, trigger, renderContent, placement });
    activeHoverCards.add(hc);
    return hc;
  }

  function getEntityIndex() {
    const state = getState?.() ?? {};
    const mode = typeof getStatusMode === "function" ? getStatusMode() : "realistic";
    return buildVisibleEntityIndex({ state, mode, runId: state.runId ?? null });
  }

  function buildRollPopoverContent(rolls) {
    const box = el("div", "stage-roll-card");
    box.appendChild(el("div", "stage-roll-card__title", `掷骰记录 · ${rolls.length} 条`));
    for (const record of rolls) {
      const detail = formatRollDetail(record);
      const row = el("div", "stage-roll-row");
      const head = el("div", "stage-roll-row__head");
      head.appendChild(el("span", "stage-roll-row__source", detail.sourceLabel));
      head.appendChild(el("span", "stage-roll-row__label", detail.label));
      if (detail.gateBadge) {
        head.appendChild(
          el("span", `stage-roll-row__gate stage-roll-row__gate--${detail.gateBadge.tone}`, detail.gateBadge.text),
        );
      }
      row.appendChild(head);
      const meta = el("div", "stage-roll-row__meta");
      if (detail.formulaText) meta.appendChild(el("span", "stage-roll-row__formula", detail.formulaText));
      if (detail.diceGroupsText) meta.appendChild(el("span", "stage-roll-row__dice", detail.diceGroupsText));
      if (detail.totalText) meta.appendChild(el("span", "stage-roll-row__total", `总计 ${detail.totalText}`));
      row.appendChild(meta);
      box.appendChild(row);
    }
    return box;
  }

  function renderRollBadge(rolls) {
    if (!Array.isArray(rolls) || rolls.length === 0) return null;
    const summary = summarizeRollBadge(rolls);
    if (summary.count === 0) return null;
    const btn = el("button", `stage-roll-badge stage-roll-badge--${summary.tone}`, summary.badgeText);
    btn.type = "button";
    btn.setAttribute?.("aria-label", `掷骰记录（${summary.count} 条）`);
    registerHoverCard(btn, () => buildRollPopoverContent(rolls), "bottom");
    return btn;
  }

  function buildEntityPopoverContent(entity) {
    const card = el("div", `stage-entity-card stage-entity-card--${entity.kind}`);
    const head = el("div", "stage-entity-card__head");
    const mediaSrc = entity.avatarUrl || entity.iconUrl;
    if (mediaSrc) {
      const img = el("img", entity.avatarUrl ? "stage-entity-card__avatar" : "stage-entity-card__icon");
      img.src = mediaSrc;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => {
        img.remove?.();
      };
      head.appendChild(img);
    }
    const titleWrap = el("div", "stage-entity-card__title-wrap");
    const nameRow = el("div", "stage-entity-card__name-row");
    nameRow.appendChild(el("span", "stage-entity-card__name", entity.name));
    nameRow.appendChild(el("span", "stage-entity-card__kind", ENTITY_KIND_LABELS[entity.kind] ?? entity.kind));
    titleWrap.appendChild(nameRow);
    if (entity.subtitle) {
      titleWrap.appendChild(el("div", "stage-entity-card__subtitle", entity.subtitle));
    }
    head.appendChild(titleWrap);
    card.appendChild(head);
    if (entity.summary) {
      card.appendChild(el("div", "stage-entity-card__summary", entity.summary));
    }
    if (Array.isArray(entity.fields) && entity.fields.length > 0) {
      const fieldsEl = el("div", "stage-entity-card__fields");
      for (const field of entity.fields) {
        const row = el("div", "stage-entity-card__field");
        row.appendChild(el("span", "stage-entity-card__field-key", field.key));
        row.appendChild(el("span", "stage-entity-card__field-val", field.value));
        fieldsEl.appendChild(row);
      }
      card.appendChild(fieldsEl);
    }
    return card;
  }

  function renderEnrichedText(container, rawText, providedIndex) {
    const text = renderRefs(String(rawText ?? ""));
    if (!enrichEnabled) {
      container.textContent = text;
      return;
    }
    const index = providedIndex !== undefined ? providedIndex : getEntityIndex();
    if (!index || !Array.isArray(index.sortedNames) || index.sortedNames.length === 0) {
      container.textContent = text;
      return;
    }
    const tokens = tokenizeEnrichedText(text, index);
    if (tokens.length === 1 && tokens[0].type !== "entity") {
      container.textContent = text;
      return;
    }
    container.textContent = "";
    const makeTextNode = (value) =>
      typeof globalThis.document?.createTextNode === "function"
        ? globalThis.document.createTextNode(value)
        : el("span", null, value);
    for (const tok of tokens) {
      if (tok.type === "code") {
        container.appendChild(el("code", "stage-inline-code", tok.text));
      } else if (tok.type === "entity" && tok.entity) {
        const ref = el("span", `stage-entity-ref stage-entity-ref--${tok.entity.kind}`);
        ref.setAttribute?.("tabindex", "0");
        const iconSrc = tok.entity.iconUrl || tok.entity.avatarUrl;
        if (iconSrc) {
          const img = el("img", "stage-inline-icon");
          img.src = iconSrc;
          img.alt = "";
          img.loading = "lazy";
          img.onerror = () => {
            img.remove?.();
          };
          ref.appendChild(img);
        }
        ref.appendChild(makeTextNode(tok.text));
        registerHoverCard(ref, () => buildEntityPopoverContent(tok.entity), "top");
        container.appendChild(ref);
      } else {
        container.appendChild(makeTextNode(tok.text));
      }
    }
  }

  function agentKind(agent) {
    if (agent === "gm") return "gm";
    if (agent === "prose") return "prose";
    if (agent.startsWith("skill:")) return "skill";
    return "character";
  }

  function panelKey(agent) {
    const kind = agentKind(agent);
    return kind === "character" || kind === "skill" ? agent : kind;
  }

  function characterTitle(agent, fallback = "决策") {
    const rest = agent.startsWith("character:") ? agent.slice("character:".length) : agent;
    return `${fallback} · ${rest.split(":")[0]}`;
  }

  function unwrapLeaf(node) {
    if (
      node &&
      typeof node === "object" &&
      !Array.isArray(node) &&
      Object.hasOwn(node, "value") &&
      Array.isArray(node.tags)
    ) {
      return node.value;
    }
    return node;
  }

  function resolvePlayerCid() {
    const state = getState?.() ?? {};
    if (typeof state.status?.playerCid === "string" && state.status.playerCid !== "") {
      return state.status.playerCid;
    }
    const chars = state.characters && typeof state.characters === "object" ? state.characters : {};
    for (const [cid, node] of Object.entries(chars)) {
      if (node && unwrapLeaf(node.isPlayer) === true) return cid;
    }
    return null;
  }

  function characterAvatarInfo(cid) {
    const state = getState?.() ?? {};
    const chars = state.characters && typeof state.characters === "object" ? state.characters : {};
    const charNode = cid ? chars[cid] : null;
    const deniedList = Array.isArray(state.status?.denied) ? state.status.denied : [];
    const nameDenied = Boolean(cid && deniedList.includes(`characters.${cid}.name`));
    const avatarDenied = Boolean(cid && deniedList.includes(`characters.${cid}.avatar`));
    const rawName = charNode ? unwrapLeaf(charNode.name) : null;
    const nameStr = !nameDenied && typeof rawName === "string" && rawName.trim() !== "" ? rawName.trim() : "";
    const fallbackChar = nameStr !== "" ? [...nameStr][0] : cid ? [...String(cid)][0] : "?";
    const rawAvatar = charNode ? unwrapLeaf(charNode.avatar) : null;
    const avatarFilename =
      !avatarDenied && typeof rawAvatar === "string" && rawAvatar.trim() !== "" ? rawAvatar.trim() : null;
    return {
      avatarUrl: sessionAvatarUrl(avatarFilename, state.runId ?? null),
      fallbackChar: fallbackChar || "?",
      alt: nameStr !== "" ? nameStr : cid ? String(cid) : "",
    };
  }

  function renderPanelAvatar(info) {
    const node = el("span", "panel-avatar");
    node.setAttribute("aria-hidden", "true");
    applyAvatarContent(node, { el, ...info });
    return node;
  }

  // -------------------------------------------------------------------------
  // 过程卡折叠（角色决策 / GM 裁决 / 技能）：流式在途恒展开，其余跟随精简模式
  // -------------------------------------------------------------------------

  /** 该类型卡片是否可折叠。 */
  function isFoldable(kind) {
    return FOLD_KINDS.has(kind);
  }

  /** 单卡当前是否展开：流式在途恒展开；单卡手动覆盖优先，缺省跟随精简模式。 */
  function isCardExpanded(state) {
    if (state.streaming === true) return true;
    return state.foldOverride === null ? compactMode === false : state.foldOverride;
  }

  /** 应用折叠态：根类名 + 正文可见性 + 折叠钮 aria 同步（正文卡不受影响）。 */
  function applyFoldState(state) {
    if (!state || !state.root || !state.foldBtn) return;
    const expanded = isCardExpanded(state);
    state.expanded = expanded;
    if (expanded) removeClass(state.root, "is-collapsed");
    else addClass(state.root, "is-collapsed");
    if (state.body) state.body.hidden = !expanded;
    state.foldBtn.setAttribute?.("aria-expanded", expanded ? "true" : "false");
  }

  /** 摘要压缩为单行并截断（折叠态仍能读出核心信息）。 */
  function summaryText(value, limit = 36) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
  }

  /** 写单卡摘要（无摘要节点的卡片静默跳过）。 */
  function setCardSummary(state, value) {
    if (!state || !state.summaryEl) return;
    state.summaryEl.textContent = summaryText(value);
  }

  /** 决策包摘要：台词优先，其次行动，再次内心想法。 */
  function summarizeDecision(pkg) {
    const source = pkg ?? {};
    for (const key of ["dialogue", "action", "inner"]) {
      const value = source[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    return "";
  }

  /** 裁决包摘要：首条事件文本优先，其次叙事项。 */
  function summarizeAdjudication(pkg) {
    const source = pkg ?? {};
    const events = Array.isArray(source.events) ? source.events : [];
    for (const event of events) {
      if (event !== null && typeof event === "object" && typeof event.text === "string" && event.text !== "") {
        return event.location ? `${event.text}（@${event.location}）` : event.text;
      }
    }
    const narrativity = source.narrativity;
    return typeof narrativity === "string" || typeof narrativity === "number" ? `narrativity ${narrativity}` : "";
  }

  /** 卡内正文纯文本（排除思考链胶囊）：流式结束仍无结构化内容时的摘要兜底。 */
  function cardPlainText(state) {
    if (!state || !state.body) return "";
    const parts = [];
    for (const child of state.body.children ?? []) {
      if (state.reasoningDetails && child === state.reasoningDetails) continue;
      parts.push(child.textContent ?? "");
    }
    return parts.join(" ");
  }

  /** 清空卡内正文并保留仍在显示的思考链胶囊（结构化内容重渲前调用）。 */
  function resetCardBody(state) {
    if (!state || !state.body) return;
    state.body.textContent = "";
    if (state.reasoningDetails && state.reasoningBox && state.reasoningBox.textContent !== "") {
      state.body.appendChild(state.reasoningDetails);
    }
  }

  function agentSlug(agent) {
    return agent.replace(/[^\w-]/g, "-");
  }

  /** 正文指称占位符渲染：[[称呼|@CID]] → 称呼（镜像 src/truth/identity.ts 的 REF 正则，容忍缺 @）。 */
  const renderRefs = (text) => text.replace(/\[\[([^\]|]+)\|@?C\d+\]\]/g, "$1");

  function scrollToBottom(force = false) {
    if (!streamEl) return;
    if (force) setScrollPinned(true);
    if (scrollPinned) streamEl.scrollTop = streamEl.scrollHeight;
  }

  /** 更新钉底状态，仅在真正变化时通知编排层（避免流式滚动高频回调）。 */
  function setScrollPinned(next) {
    if (next === scrollPinned) return;
    scrollPinned = next;
    if (typeof onScrollPinChange === "function") onScrollPinChange(scrollPinned);
  }

  /** 摘除居中空态（无空态时无副作用）。 */
  function clearEmpty() {
    if (emptyEl === null) return;
    const node = emptyEl;
    emptyEl = null;
    node.remove?.();
  }

  /** 欢迎舞台快捷入口：仅对注入了回调的入口渲染按钮（都缺省则不渲染按钮栏）。 */
  function emptyActions() {
    const bar = el("div", "play-empty-actions");
    if (typeof onNewSession === "function") {
      const start = el("button", "act of-btn of-btn--primary play-hero-primary", "开始新会话");
      start.type = "button";
      start.onclick = () => onNewSession();
      bar.appendChild(start);
    }
    if (typeof onOpenSessions === "function") {
      const browse = el("button", "act of-btn of-btn--secondary play-hero-secondary", "查看历史会话");
      browse.type = "button";
      browse.onclick = () => onOpenSessions();
      bar.appendChild(browse);
    }
    return (bar.children?.length ?? 0) > 0 ? bar : null;
  }

  /**
   * 挂入 Hero 欢迎舞台（先摘旧节点）：大号标题 + 描述 + 快捷入口。
   * 标题/描述缺省用本视图的默认文案，快捷入口来自注入的 onNewSession / onOpenSessions。
   * @param {string} [title] 空态标题
   * @param {string} [description] 空态描述
   * @returns {any|null} 空态节点（未挂载时 null）
   */
  function showEmpty(title = EMPTY_TITLE, description = EMPTY_DESCRIPTION) {
    if (!streamEl) return null;
    clearEmpty();
    const wrap = el("div", "play-stream-empty play-hero");
    wrap.appendChild(el("h2", "play-hero-title", title));
    if (description !== undefined && description !== null && description !== "") {
      wrap.appendChild(el("p", "play-hero-desc", description));
    }
    const actions = emptyActions();
    if (actions !== null) wrap.appendChild(actions);
    streamEl.appendChild(wrap);
    emptyEl = wrap;
    return wrap;
  }

  function appendLine(className, text) {
    if (!streamEl) return null;
    clearEmpty();
    const line = el("div", className, text);
    streamEl.appendChild(line);
    scrollToBottom();
    return line;
  }

  function markerLabel(m) {
    switch (m.type) {
      case "gm_request": return "GM 请求";
      case "leave": return "挂断";
      case "contact": return `联系（${m.channel}）${m.targets.join("、")}`;
      case "wake": return `唤醒（${m.target}）`;
      case "confirm": return "确认";
      case "action": return `动作：${m.action}`;
      default: return m.type;
    }
  }

  /** 决策包对象形态判定（允许全禁空包 {} 与仅 inner 包，键须落在决策包白名单内）。 */
  const DECISION_PKG_KEYS = new Set(["action", "inner", "dialogue", "relations", "markers", "visibility"]);

  /** 尝试把玩家输入解析为 DecisionPackage（前端仅用于展示，校验以后端 schema 为准）。 */
  function tryParsePlayerPkg(text) {
    const t = text.trim();
    if (!t.startsWith("{")) return null;
    try {
      const obj = JSON.parse(t);
      if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return null;
      const keys = Object.keys(obj);
      if (keys.some((k) => !DECISION_PKG_KEYS.has(k))) return null;
      return obj;
    } catch {
      return null;
    }
  }

  /** 决策包 → 玩家卡内容（分节 + 标记 chips）——即时渲染与 editedResult 原地重渲共用。 */
  function playerPkgContent(pkg, action, upgrade, seq = 0, entityIndex) {
    const body = el("div", "player-card-blocks");
    for (const sec of decisionSections(pkg, entityIndex)) body.appendChild(sec);
    const actionSection = actionSummarySection(action);
    if (actionSection !== null) body.appendChild(actionSection);
    const upgradeSection = upgradeSummarySection(upgrade);
    if (upgradeSection !== null) body.appendChild(upgradeSection);
    const dialoguePanel = renderSkillDialoguePanel(el, upgrade, {
      seq,
      sendCommand,
      getState,
      npc: false,
    });
    if (dialoguePanel !== null) body.appendChild(dialoguePanel);
    for (const m of pkg.markers ?? []) body.appendChild(el("span", "marker-chip", markerLabel(m)));
    return body;
  }

  /** 玩家卡内容：结构化输入（DecisionPackage JSON）分节渲染，纯文本原样显示。 */
  function playerCardContent(text, action, upgrade, seq = 0, entityIndex) {
    const pkg = tryParsePlayerPkg(text);
    if (pkg) return playerPkgContent(pkg, action, upgrade, seq, entityIndex);
    const span = el("span", "player-card-text");
    renderEnrichedText(span, text, entityIndex);
    return span;
  }

  /** 玩家步编辑种子 = 组装的决策包 JSON（与 NPC 卡编辑同一形态）：
   *  已是决策包 JSON 的输入原样保留；纯文本镜像后端回退映射 { inner, dialogue }。 */
  function playerPkgJson(text) {
    return tryParsePlayerPkg(text) ? text : JSON.stringify({ inner: text, dialogue: text }, null, 2);
  }

  /** 玩家输入卡（标签"你"区分身份；seq > 0 时带 data-kind/seq 寻址与 "..." 菜单——
   *  原始返回/编辑与 NPC 卡同一入口（edit_result），另有回滚；历史卡显示 #N 徽标）。 */
  function playerCard(text, seq, action, upgrade, rolls, entityIndex) {
    const card = el("div", "player-card");
    const state = { kind: "player", text, action, upgrade, contentEl: null };
    card._cardState = state;
    const head = el("div", "player-card-head");
    const identity = el("span", "player-card-identity");
    const playerCid = resolvePlayerCid();
    const avatarInfo = playerCid
      ? characterAvatarInfo(playerCid)
      : { avatarUrl: null, fallbackChar: "你", alt: "你" };
    identity.appendChild(renderPanelAvatar(avatarInfo));
    identity.appendChild(el("span", "player-card-label", "你"));
    head.appendChild(identity);
    const rollBadge = renderRollBadge(rolls);
    if (rollBadge !== null) head.appendChild(rollBadge);
    if (seq > 0) {
      // seq+kind → 卡片寻址（transition.editedResult 原地重渲用）
      card.dataset.kind = "player";
      card.dataset.seq = String(seq);
      const { wrap } = makeMenu([
        { label: "原始返回", onclick: () => openRawModal("player", seq, "玩家", () => playerPkgJson(state.text)) },
        {
          label: "回滚",
          onclick: () => {
            if (confirm(`回到第 ${seq} 步之后？其后的内容将全部丢弃。`)) {
              sendCmd("rollback", { targetSeq: seq });
            }
          },
        },
      ]);
      head.appendChild(wrap);
    }
    card.appendChild(head);
    state.contentEl = playerCardContent(text, action, upgrade, seq, entityIndex);
    card.appendChild(state.contentEl);
    if (seq > 0) card.appendChild(el("span", "seq-badge", `#${seq}`));
    return card;
  }

  // -------------------------------------------------------------------------
  // 结构化卡片（角色决策 / GM 裁决）
  // -------------------------------------------------------------------------

  function cardSection(title, contentNode) {
    const sec = el("div", "card-section");
    sec.appendChild(el("div", "card-title", title));
    sec.appendChild(contentNode);
    return sec;
  }

  /** 动作摘要分节（决策包 action 标记的结算结果；无动作返回 null，不另立动作卡）。 */
  function actionSummarySection(action) {
    if (action === null || typeof action !== "object") return null;
    if (typeof action.actionName !== "string" || typeof action.noticeText !== "string") return null;
    const targets = Array.isArray(action.targets) ? action.targets.join("、") : "";
    const text = `${action.actionName}${targets === "" ? "" : ` → ${targets}`} · ${action.noticeText}`;
    return cardSection("动作", el("div", "card-action", text));
  }

  /** 升级摘要分节（逐条加点结果 + 耗费/余额/等级 + 逐轮技能结果；无升级返回 null）。 */
  function upgradeSummarySection(upgrade) {
    if (upgrade === null || typeof upgrade !== "object") return null;
    if (typeof upgrade.spent !== "number" || typeof upgrade.remaining !== "number") return null;
    const parts = [];
    // 加点结果：target +delta（骰子模式附投骰面值）；旧 result 无 allocations 时保持原格式
    const allocations = Array.isArray(upgrade.allocations) ? upgrade.allocations : [];
    for (const item of allocations) {
      if (item === null || typeof item !== "object") continue;
      if (typeof item.target !== "string" || typeof item.delta !== "number") continue;
      const rolls =
        Array.isArray(item.rolls) && item.rolls.length > 0 && item.rolls.every((n) => typeof n === "number")
          ? `（${item.rolls.join("/")}）`
          : "";
      parts.push(`${item.target} ${item.delta >= 0 ? "+" : ""}${item.delta}${rolls}`);
    }
    parts.push(`耗费 ${upgrade.spent} 点`, `剩余 ${upgrade.remaining} 点`);
    if (typeof upgrade.level === "number") parts.push(`等级 ${upgrade.level}`);
    const skills = upgrade.skills;
    const rounds = skills !== null && typeof skills === "object" && Array.isArray(skills.rounds) ? skills.rounds : [];
    rounds.forEach((round, index) => {
      const label = `技能 第 ${index + 1} 轮`;
      if (round !== null && typeof round === "object" && typeof round.chosen === "string") {
        parts.push(`${label}：选中 ${round.chosen}`);
      } else if (round !== null && typeof round === "object" && typeof round.note === "string" && round.note !== "") {
        parts.push(`${label}：未获得（${round.note}）`);
      } else {
        parts.push(`${label}：放弃`);
      }
    });
    return cardSection("升级", el("div", "card-action", parts.join(" · ")));
  }

  /** 决策包分节（行动/台词/内心想法/人际关系更新；缺省节不显示）——NPC 决策卡与玩家卡共用。 */
  function decisionSections(pkg, entityIndex) {
    const sections = [];
    if (pkg.action) {
      const node = el("div", "card-action");
      renderEnrichedText(node, pkg.action, entityIndex);
      sections.push(cardSection("行动", node));
    }
    if (pkg.dialogue) {
      const node = el("div", "card-action");
      renderEnrichedText(node, pkg.dialogue, entityIndex);
      sections.push(cardSection("台词", node));
    }
    if (pkg.inner) {
      sections.push(cardSection("内心想法", el("div", "card-mono", pkg.inner)));
    }
    if (pkg.relations?.length) {
      const ul = el("ul", "card-list");
      for (const r of pkg.relations) {
        const parts = [];
        if (r.name) parts.push(`名字：${r.name}`);
        if (r.impression) parts.push(`印象：${r.impression}`);
        ul.appendChild(el("li", null, `${r.target} → ${parts.join(" · ")}`));
      }
      sections.push(cardSection("人际关系更新", ul));
    }
    return sections;
  }

  function renderDecisionCard(pkg, action, upgrade, seq = 0, npc = true, entityIndex) {
    const card = el("div", "agent-card");
    for (const sec of decisionSections(pkg, entityIndex)) card.appendChild(sec);
    const actionSection = actionSummarySection(action);
    if (actionSection !== null) card.appendChild(actionSection);
    const upgradeSection = upgradeSummarySection(upgrade);
    if (upgradeSection !== null) card.appendChild(upgradeSection);
    const dialoguePanel = renderSkillDialoguePanel(el, upgrade, {
      seq,
      sendCommand,
      getState,
      npc,
    });
    if (dialoguePanel !== null) card.appendChild(dialoguePanel);
    return card;
  }

  function formatTravelTarget(tr) {
    if (typeof tr?.target_location_name === "string" && tr.target_location_name !== "") {
      return tr.target_location_name;
    }
    if (typeof tr?.target_location_id === "string" && tr.target_location_id !== "") {
      return tr.target_location_id;
    }
    if (typeof tr?.target_x === "number" && typeof tr?.target_y === "number") {
      return `(${tr.target_x}, ${tr.target_y})`;
    }
    return "目的地";
  }

  function renderAdjudicationCard(pkg, entityIndex, effectiveDurations) {
    const card = el("div", "agent-card");
    // 裁决包 v2（M2）：事件数组（事件数 = GM 计划的新组划分）
    for (const ev of pkg.events ?? []) {
      const text = ev.location ? `${ev.text}（@${ev.location}）` : ev.text;
      const node = el("div", "card-action");
      renderEnrichedText(node, text, entityIndex);
      card.appendChild(cardSection("事件", node));
    }
    if (pkg.deltas?.length) {
      const ul = el("ul", "card-list mono");
      for (const d of pkg.deltas) ul.appendChild(el("li", null, `${d.path} ${d.op} ${JSON.stringify(d.value)}`));
      card.appendChild(cardSection("变量变更", ul));
    }
    if (pkg.travels?.length) {
      const ul = el("ul", "card-list");
      for (const tr of pkg.travels) {
        const who = Array.isArray(tr?.cids) ? tr.cids.join(", ") : "";
        ul.appendChild(el("li", null, `${who} → ${formatTravelTarget(tr)}`));
      }
      card.appendChild(cardSection("旅途", ul));
    }
    if (pkg.durations?.length) {
      const ul = el("ul", "card-list mono");
      for (const t of pkg.durations) ul.appendChild(el("li", null, `${t.cid} → +${JSON.stringify(t.span)}`));
      card.appendChild(cardSection("时长", ul));
    }
    if (Array.isArray(effectiveDurations) && effectiveDurations.length > 0) {
      const ul = el("ul", "card-list mono");
      for (const d of effectiveDurations) ul.appendChild(el("li", null, `${d.cid} → +${d.minutes} 分钟`));
      card.appendChild(cardSection("实际耗时（地图测算）", ul));
    }
    if (pkg.location?.length) {
      const ul = el("ul", "card-list");
      for (const l of pkg.location) ul.appendChild(el("li", null, `${l.cid} → ${l.location.name}`));
      card.appendChild(cardSection("地点更新", ul));
    }
    card.appendChild(
      cardSection(
        "meta",
        el("div", "card-meta", `narrativity ${pkg.narrativity} · 事件 ${(pkg.events ?? []).length} 条`),
      ),
    );
    return card;
  }

  /**
   * 突发卡（历史回显）：seq+kind 寻址 + "..." 菜单（原始返回/编辑、回滚、重 roll）——
   * 编辑仅最新步可点（openRawModal 统一判定）；重 roll/回滚走通用命令（命中评估随之重投）。
   * 正文含 @CID 指称，过 renderRefs 身份渲染；副信息 = 目标地点 + 良恶 + 程度（取整）。
   */
  function incidentCard(inc, entityIndex) {
    const isPeaceful = inc.peaceful === true;
    const card = el("div", isPeaceful ? "agent-panel panel-incident panel-incident--peaceful" : "agent-panel panel-incident");
    // seq+kind → 卡片寻址（transition.editedResult 原地重渲用）
    card.dataset.kind = "incident";
    card.dataset.seq = String(inc.seq);
    const state = { raw: inc.raw ?? "", textEl: null };
    card._cardState = state;
    const head = el("div", "panel-head");
    head.appendChild(el("span", "panel-title", isPeaceful ? "旅途见闻" : "突发事件"));
    const rollBadge = renderRollBadge(inc.rolls);
    if (rollBadge !== null) head.appendChild(rollBadge);
    const menuItems = [
      { label: "原始返回", onclick: () => openRawModal("incident", inc.seq, "突发 GM", () => state.raw) },
      {
        label: "回滚",
        onclick: () => {
          if (confirm(`回到第 ${inc.seq} 步之后？其后的内容将全部丢弃。`)) {
            sendCmd("rollback", { targetSeq: inc.seq });
          }
        },
      },
    ];
    if (inc.seq > 1) {
      menuItems.push({
        label: "重 roll",
        // 仅最新步可重 roll（动态判定：流水线 seq 会随回滚/续跑变化；流式在途不可点）
        when: () => getState().streaming === null && inc.seq === getState().pipeline.seq,
        onclick: () => {
          if (confirm(`重 roll 第 ${inc.seq} 步？该步（最新步）的内容将被丢弃并重跑。`)) {
            // 合并 Transition 到达前乐观清掉被重 roll 的旧卡（防新旧双卡并存）
            dropCardsFrom(inc.seq);
            sendCmd("rollback_and_continue", { targetSeq: inc.seq });
          }
        },
      });
    }
    const { wrap } = makeMenu(menuItems);
    head.appendChild(wrap);
    card.appendChild(head);
    const body = el("div", "panel-body");
    state.textEl = el("div", "card-action");
    renderEnrichedText(state.textEl, inc.text, entityIndex);
    body.appendChild(state.textEl);
    body.appendChild(
      el(
        "div",
        "card-meta",
        isPeaceful
          ? `${inc.location} · 旅途平和唤醒`
          : `${inc.location} · ${inc.malignant ? "恶性" : "良性"} · 程度 ${Math.round(inc.severity)}`,
      ),
    );
    card.appendChild(body);
    card.appendChild(el("span", "seq-badge", `#${inc.seq}`));
    return card;
  }

  // -------------------------------------------------------------------------
  // 模态窗（全部经 trackModal 进统一生命周期；异步填充前 isModalLive 核验）
  // -------------------------------------------------------------------------
  /** 注册 + 挂载 + 原生 dialog 关闭接线；返回幂等 close。 */
  function wireOverlay(overlay, closeBtn) {
    const trackedClose = trackModal(overlay);
    let closed = false;
    let wiring = null;
    const close = () => {
      if (closed) return;
      closed = true;
      wiring?.dispose();
      if (overlay.open && typeof overlay.close === "function") overlay.close();
      trackedClose();
    };
    wiring = wireNativeDialog(overlay, {
      closeOnBackdrop: true,
      closeOnEsc: true,
      onClose: close,
    });
    if (closeBtn) closeBtn.onclick = close;
    const supportsClosedBy =
      typeof globalThis.HTMLDialogElement === "function" &&
      "closedBy" in globalThis.HTMLDialogElement.prototype;
    if (!wiring.hasNativeDialog && !supportsClosedBy) {
      overlay.onclick = (e) => {
        if (e.target === overlay) close();
      };
    }
    document.body.appendChild(overlay);
    wiring.open();
    return close;
  }

  /** 提示词弹层：llm-recent 滚动窗取该轮 messages（超窗显示"已轮换出窗"）。 */
  async function showPrompts(agent, turn) {
    const overlay = el("dialog", "modal-overlay");
    const box = el("div", "modal-box");
    const closeBtn = el("button", "act", "关闭");
    const title = `提示词 · 第 ${turn} 轮 · ${agent}`;
    overlay.setAttribute?.("aria-label", title);
    box.appendChild(el("h3", null, title));
    const content = el("div", "modal-content", "（加载中…）");
    box.append(content, closeBtn);
    overlay.appendChild(box);
    wireOverlay(overlay, closeBtn);
    // 打开即捕获 runId（可能为 null 的极端时序：尚未经 snapshot 同步，从 API 兜底取活跃会话）
    const capturedRunId = getState().runId;
    const live = () => isModalLive(capturedRunId, getState().runId, overlay.isConnected);
    try {
      let runId = capturedRunId;
      if (!runId) {
        const sessions = await api("/api/sessions");
        if (!live()) return; // 晚到弃写
        runId = sessions.active;
      }
      if (!runId) {
        content.textContent = "读取失败：当前无活跃会话（还没有 runId）。";
        return;
      }
      const path = `/api/sessions/${runId}/llm-recent/${agentSlug(agent)}`;
      const records = await api(path);
      if (!live()) return; // 晚到弃写（会话已切/modal 已关）
      content.textContent = "";
      // llm-recent 只保留最近 5 轮（滚动窗口）；目标 seq 不在窗内 = 已轮换出窗
      const rec = records.find((r) => r.seq === turn);
      if (!rec) {
        content.textContent = `（第 ${turn} 轮已轮换出窗：llm-recent 只保留最近 5 轮）`;
        return;
      }
      // 提示词模态只显示发送的 messages；思维链只在「思维链」模态出现
      for (const m of rec.messages) {
        content.appendChild(el("div", "prompt-role", `── ${m.role} ──`));
        content.appendChild(el("pre", "prompt-body", m.content));
      }
    } catch (err) {
      if (!live()) return;
      content.textContent = `读取失败：${err.message}`;
    }
  }

  function openViewModal(title, text, cls) {
    const overlay = el("dialog", "modal-overlay");
    overlay.setAttribute?.("aria-label", title);
    const box = el("div", "modal-box");
    const closeBtn = el("button", "act", "关闭");
    box.appendChild(el("h3", null, title));
    const content = el("div", "modal-content");
    content.appendChild(el("pre", "prompt-body", text || "（无）"));
    if (cls) content.firstChild.classList.add(cls);
    box.append(content, closeBtn);
    overlay.appendChild(box);
    wireOverlay(overlay, closeBtn);
  }

  /** 思维链模态（历史卡）：llm-recent 滚动窗内取 seq，超窗显示"已轮换出窗"。 */
  async function showHistoryReasoning(agent, seq) {
    const capturedRunId = getState().runId; // 打开即捕获（点击时身份）
    let text;
    try {
      const records = await api(`/api/sessions/${capturedRunId}/llm-recent/${agentSlug(agent)}`);
      // 晚到核验：会话已切换 → 不展示上一 run 的内容
      if (!isModalLive(capturedRunId, getState().runId, true)) return;
      const rec = records.find((r) => r.seq === seq);
      text = rec ? rec.reasoning || "（该轮无思维链）" : `（第 ${seq} 轮已轮换出窗：llm-recent 只保留最近 5 轮）`;
    } catch (err) {
      if (!isModalLive(capturedRunId, getState().runId, true)) return;
      text = `读取失败：${err.message}`;
    }
    openViewModal(`思维链 · #${seq} · ${agent}`, text, "reasoning");
  }

  /** 头部 "..." 菜单。items: [{label, onclick, disabled?, hidden?, when?}]；when() 在每次打开菜单时动态判定可见性 */
  function makeMenu(items) {
    const wrap = el("span", "menu-wrap");
    const btn = el("button", "head-btn menu-btn", "…");
    btn.title = "更多操作";
    const menu = el("div", "menu");
    menu.hidden = true;
    const refs = {};
    for (const item of items) {
      const b = el("button", "menu-item", item.label);
      if (item.disabled) b.disabled = true;
      if (item.hidden) b.hidden = true;
      b.onclick = (e) => {
        e.stopPropagation();
        menu.hidden = true;
        item.onclick();
      };
      menu.appendChild(b);
      refs[item.label] = b;
    }
    btn.onclick = (e) => {
      e.stopPropagation();
      const wasHidden = menu.hidden;
      for (const m of document.querySelectorAll(".menu")) m.hidden = true;
      if (wasHidden) {
        // 打开前按当前流水线状态重算动态项（如"重 roll"仅最新步可见）
        for (const item of items) {
          if (item.when) refs[item.label].hidden = !item.when();
        }
      }
      menu.hidden = !wasHidden;
    };
    wrap.append(btn, menu);
    return { wrap, refs };
  }

  /**
   * 原始返回模态（编辑已并入）：默认只读；底部「编辑」仅最新步
   * （pipeline.current，按 seq + kind 匹配）可点——点击进入编辑态（保存/取消）。
   * 保存走 edit_result：requestId 精确关联应答，
   * 失败在模态内报错且不退出编辑态；成功退出编辑态。
   */
  function openRawModal(kind, seq, agentName, getRaw) {
    const overlay = el("dialog", "modal-overlay");
    const box = el("div", "modal-box");
    const closeBtn = el("button", "act", "关闭");
    const rawTitle = `原始返回 · #${seq} · ${agentName ?? BADGE[kind]}`;
    overlay.setAttribute?.("aria-label", rawTitle);
    box.appendChild(el("h3", null, rawTitle));

    const content = el("div", "modal-content");
    const ta = el("textarea", "raw-editor");
    ta.rows = 16;
    ta.readOnly = true;
    ta.value = getRaw();
    content.appendChild(ta);

    const footer = el("div", "raw-footer");
    const errEl = el("span", "raw-error");
    const editBtn = el("button", "act", "编辑");
    const editable =
      getState().streaming === null &&
      getState().pipeline.seq === seq &&
      getState().pipeline.kind !== null &&
      (getState().pipeline.kind === kind || getState().pipeline.kind.startsWith(`${kind}:`));
    editBtn.disabled = !editable;
    if (!editable) editBtn.title = "只有最新一步（pipeline.current）可以编辑";
    editBtn.onclick = () => enterEdit();
    footer.append(editBtn, errEl);
    box.append(content, footer, closeBtn);
    overlay.appendChild(box);
    wireOverlay(overlay, closeBtn);

    function enterEdit() {
      ta.readOnly = false;
      ta.focus();
      footer.textContent = "";
      errEl.textContent = "";
      const save = el("button", "act", "保存");
      const cancel = el("button", "act", "取消");
      save.onclick = () => {
        errEl.textContent = "";
        save.disabled = true;
        // requestId 精确关联：本命令的 command_result/command_error 直接决出成败
        sendCommand("edit_result", { text: ta.value }).then(
          () => {
            if (!overlay.isConnected) return; // modal 已随会话切换关闭
            exitEdit(ta.value);
          },
          (err) => {
            if (!overlay.isConnected) return;
            errEl.textContent = `保存失败：${err.message}`;
            save.disabled = false;
          },
        );
      };
      cancel.onclick = () => exitEdit(getRaw());
      footer.append(save, cancel, errEl);
    }

    function exitEdit(text) {
      ta.readOnly = true;
      ta.value = text;
      footer.textContent = "";
      footer.append(editBtn, errEl);
    }
  }

  // -------------------------------------------------------------------------
  // agent 卡片（三 agent 同构）：头部 = 折叠钮(过程卡) + 标题 + 摘要 + 右上角 "..." 菜单
  // 菜单项：思维链 / 原始返回 / 提示词 / 回滚 / 重 roll（仅最新步可点，动态判定）
  // tools="full"：流式轮（思维链/原始返回取本地流式缓存；思考链挂 <details> 胶囊）
  // tools="prompt"：历史轮（思维链取 llm-recent 滚动窗、原始返回取 archive raw）
  // 右下角 #N 徽标 = 该卡 seq。
  // -------------------------------------------------------------------------

  function makeAgentCard(kind, title, agentName, turn, tools = "full", opts = {}) {
    const seq = opts.seq ?? turn;
    const root = el("div", `agent-panel panel-${kind}`);
    // seq+kind → 卡片寻址（transition.editedResult 原地重渲用）
    root.dataset.kind = kind;
    root.dataset.seq = String(seq);
    const foldable = isFoldable(kind);
    const state = {
      root,
      body: null,
      reasoningBox: null,
      reasoningDetails: null,
      rawBox: null,
      proseBlock: null,
      kind,
      agentName,
      streaming: false,
      foldOverride: null,
      foldBtn: null,
      summaryEl: null,
      expanded: true,
    };
    root._cardState = state;

    const head = el("div", "panel-head");
    if (foldable) {
      // 折叠切换钮在头左侧：点按只动这一张卡（流式在途恒展开，不响应）
      const foldBtn = el("button", "panel-fold-btn", "▾");
      foldBtn.type = "button";
      foldBtn.title = "展开 / 收起过程";
      foldBtn.onclick = () => {
        if (state.streaming) return;
        state.foldOverride = !state.expanded;
        applyFoldState(state);
      };
      state.foldBtn = foldBtn;
      head.appendChild(foldBtn);
    }
    if (
      kind === "character" &&
      typeof agentName === "string" &&
      (agentName.startsWith("character:") || agentName.startsWith("secondary:"))
    ) {
      const prefix = agentName.startsWith("secondary:") ? "secondary:" : "character:";
      const cid = agentName.slice(prefix.length).split(":")[0];
      if (cid) head.appendChild(renderPanelAvatar(characterAvatarInfo(cid)));
    }
    head.appendChild(el("span", "panel-title", `${BADGE[kind]} ${title}`));
    if (foldable) {
      // 折叠后仍可读的核心信息（生成中 / 台词 / 事件摘要）
      state.summaryEl = el("span", "panel-summary", "");
      head.appendChild(state.summaryEl);
    }
    const rollBadge = renderRollBadge(opts.rolls);
    if (rollBadge !== null) head.appendChild(rollBadge);

    // 流式内容累积进游离节点（不进 DOM；"..." 菜单的模态视图读取）
    state.rawBox = el("div", "json-stream");

    const menuItems = [];
    if (tools === "full") {
      menuItems.push(
        { label: "思维链", onclick: () => openViewModal(`思维链 · #${seq} · ${agentName}`, state.reasoningBox.textContent, "reasoning") },
        { label: "原始返回", onclick: () => openRawModal(kind, seq, agentName, () => state.rawBox.textContent) },
      );
    } else {
      menuItems.push(
        { label: "思维链", onclick: () => showHistoryReasoning(agentName, seq) },
        { label: "原始返回", onclick: () => openRawModal(kind, seq, agentName, () => opts.raw ?? "") },
      );
    }
    if (agentName) {
      menuItems.push({ label: "提示词", onclick: () => showPrompts(agentName, turn) });
    }
    if (seq > 0) {
      menuItems.push({
        label: "回滚",
        onclick: () => {
          if (confirm(`回到第 ${seq} 步之后？其后的内容将全部丢弃。`)) {
            sendCmd("rollback", { targetSeq: seq });
          }
        },
      });
      if (seq > 1) {
        menuItems.push({
          label: "重 roll",
          // 仅最新步可重 roll（动态判定：流水线 seq 会随回滚/续跑变化；流式在途不可点）
          when: () => getState().streaming === null && seq === getState().pipeline.seq,
          onclick: () => {
            if (confirm(`重 roll 第 ${seq} 步？该步（最新步）的内容将被丢弃并重跑。`)) {
              // 单条复合命令：服务端在同一队列任务内回滚到上一步并续跑（不可插队）；
              // 合并 Transition 到达前乐观清掉被重 roll 的旧卡（防新旧双卡并存）
              dropCardsFrom(seq);
              sendCmd("rollback_and_continue", { targetSeq: seq });
            }
          },
        });
      }
    }
    const { wrap } = makeMenu(menuItems);
    head.appendChild(wrap);
    root.appendChild(head);

    state.body = el("div", "panel-body");
    if (kind === "prose") {
      state.proseBlock = el("div", "prose-block");
      state.body.appendChild(state.proseBlock);
    }
    if (tools === "full") {
      // 思考链折叠胶囊：默认收起，点开才铺开完整思维链
      const details = el("details", "reasoning-box");
      details.open = false;
      details.hidden = true; // 尚无思维链：先不占位
      state.reasoningBox = el("div", "reasoning");
      details.append(el("summary", "reasoning-caption", "思考过程"), state.reasoningBox);
      state.reasoningDetails = details;
      state.body.appendChild(details);
    }
    root.appendChild(state.body);
    if (seq > 0) root.appendChild(el("span", "seq-badge", `#${seq}`));
    if (foldable) {
      foldables.add(state);
      applyFoldState(state);
    }
    return state;
  }

  // -------------------------------------------------------------------------
  // 流式消息与历史回显
  // -------------------------------------------------------------------------

  /** 流式消息（protocol 已过 runId + activationId 身份校验）：卡片创建与流式追加。 */
  function onStreaming(msg) {
    if (!streamEl) return;
    switch (msg.type) {
      case "agent_start": {
        const kind = agentKind(msg.agent);
        // 技能选择复用角色通道（agent 名带 :upgrade）：用服务端标题，不覆盖成"决策"
        const title =
          kind === "character" && !msg.agent.endsWith(":upgrade") ? characterTitle(msg.agent) : msg.title;
        const state = makeAgentCard(kind, title, msg.agent, msg.turn);
        clearEmpty();
        streamEl.appendChild(state.root);
        addClass(state.root, "is-streaming"); // 流式进行中：卡片根带标记（标题旁呼吸光点）
        state.streaming = true;
        setCardSummary(state, STREAMING_SUMMARY);
        applyFoldState(state); // 流式在途恒展开，即使精简模式也不遮实时输出
        panels.set(panelKey(msg.agent), state);
        scrollToBottom();
        break;
      }
      case "reasoning": {
        const state = panels.get(panelKey(msg.agent));
        if (!state?.reasoningBox) break;
        state.reasoningBox.appendChild(document.createTextNode(msg.text));
        if (state.reasoningDetails) state.reasoningDetails.hidden = false;
        scrollToBottom();
        break;
      }
      case "delta": {
        const kind = agentKind(msg.agent);
        const state = panels.get(panelKey(msg.agent));
        if (!state) break;
        // 原始返回一律累积（正文卡的原始返回预留给以后的正则后处理对照）
        state.rawBox?.appendChild(document.createTextNode(msg.text));
        if (kind === "prose" && state.proseBlock) {
          // 每次 delta 从 raw 全文重渲指称占位符（跨 delta 拆开的占位符也能正确渲染）
          state.proseBlock.textContent = renderRefs(state.rawBox.textContent);
        }
        scrollToBottom();
        break;
      }
      case "agent_end": {
        // 流式结束：摘掉卡片根的进行中标记（槽清空与权限重算由 store 订阅处理）
        const ended = panels.get(panelKey(msg.agent));
        if (!ended) break;
        ended.streaming = false;
        removeClass(ended.root, "is-streaming");
        if (ended.kind === "prose" && ended.proseBlock && ended.rawBox) {
          renderEnrichedText(ended.proseBlock, ended.rawBox.textContent);
        }
        // 无结构化内容兜底摘要；随后按精简模式自动折叠为单行过程胶囊
        // （用户在该卡手动展开过则保持展开）
        if (ended.summaryEl && ended.summaryEl.textContent === STREAMING_SUMMARY) {
          setCardSummary(ended, cardPlainText(ended));
        }
        applyFoldState(ended);
        break;
      }
      case "decision": {
        const state = panels.get(panelKey(msg.agent ?? "character"));
        if (state) {
          state.body.appendChild(renderDecisionCard(msg.pkg, undefined, undefined, msg.turn));
          setCardSummary(state, summarizeDecision(msg.pkg));
        }
        scrollToBottom();
        break;
      }
      case "adjudication": {
        const state = panels.get("gm");
        if (state) {
          state.body.appendChild(renderAdjudicationCard(msg.pkg, undefined, msg.effectiveDurations));
          setCardSummary(state, summarizeAdjudication(msg.pkg));
        }
        scrollToBottom();
        break;
      }
      case "retry": {
        appendLine("line-retry", `[解析失败，重试（第 ${msg.attempt + 1} 次）] ${msg.reason}`);
        // 重试黏连修复：清空该 agent 卡片的流式缓存，后续 delta/思维链只显示最新一次尝试
        const state = panels.get(panelKey(msg.agent));
        if (state) {
          if (state.reasoningBox) state.reasoningBox.textContent = "";
          if (state.reasoningDetails) {
            state.reasoningDetails.hidden = true;
            state.reasoningDetails.open = false;
          }
          if (state.rawBox) state.rawBox.textContent = "";
          if (state.proseBlock) state.proseBlock.textContent = "";
        }
        break;
      }
    }
  }

  /** edit_result 提交附带：按 seq+kind 寻址原地重渲该卡（live 与历史卡同构；不整段重渲历史）。 */
  function onEditedResult(edited) {
    if (!streamEl) return;
    if (edited.kind === "player") {
      // 玩家卡：保留卡壳（"你"标签/菜单/#N 徽标），只换内容区（分节 + 标记 chips 同渲染）
      const rootEl = streamEl.querySelector(`[data-kind="player"][data-seq="${edited.seq}"]`);
      const state = rootEl?._cardState;
      if (!state) return;
      const r = edited.result ?? {};
      if (r.decision) {
        const body = playerPkgContent(r.decision, r.action, r.upgrade, edited.seq);
        state.contentEl.replaceWith(body);
        state.contentEl = body;
        state.action = r.action;
        state.upgrade = r.upgrade;
      }
      if (r.raw !== undefined) state.text = r.raw;
      scrollToBottom();
      return;
    }
    if (edited.kind === "incident") {
      // 突发卡：保留卡壳（菜单/#N 徽标/roll 副信息），只换事件文本与 raw 缓存
      const rootEl = streamEl.querySelector(`[data-kind="incident"][data-seq="${edited.seq}"]`);
      const state = rootEl?._cardState;
      if (!state) return;
      const r = edited.result ?? {};
      if (r.incident && state.textEl) renderEnrichedText(state.textEl, r.incident.text);
      if (r.raw !== undefined) state.raw = r.raw;
      scrollToBottom();
      return;
    }
    const kind = agentKind(edited.kind);
    const rootEl = streamEl.querySelector(`[data-kind="${kind}"][data-seq="${edited.seq}"]`);
    const state = rootEl?._cardState ?? panels.get(panelKey(edited.kind));
    if (!state) return;
    const r = edited.result ?? {};
    if (kind === "character" && r.decision) {
      resetCardBody(state); // 保留思考链胶囊，只换结构化正文
      state.body.appendChild(renderDecisionCard(r.decision, r.action, r.upgrade, edited.seq));
      setCardSummary(state, summarizeDecision(r.decision));
    } else if (kind === "gm" && r.adjudication) {
      resetCardBody(state);
      state.body.appendChild(renderAdjudicationCard(r.adjudication, undefined, r.effectiveDurations));
      setCardSummary(state, summarizeAdjudication(r.adjudication));
    } else if (kind === "prose" && r.prose !== undefined && state.proseBlock) {
      renderEnrichedText(state.proseBlock, r.prose);
    }
    if (state.rawBox && r.raw !== undefined) state.rawBox.textContent = r.raw;
    scrollToBottom();
  }

  function renderHistory(history) {
    if (!streamEl) return;
    if (history.mode === "simple") {
      const events = Array.isArray(history.events) ? history.events : [];
      // 无任何历史事件（空存档）：按空历史走欢迎空态，不打印旧存档简化视图标题行
      if (events.length === 0) {
        clearEmpty();
        if (panels.size === 0) showEmpty();
        scrollToBottom();
        return;
      }
      appendLine("line-info", `── 历史（${events.length} 条事件，旧存档简化视图）──`);
      for (const e of events) {
        appendLine("line-info", e.payload);
      }
      return;
    }
    const turns = Array.isArray(history.turns) ? history.turns : [];
    // 零轮历史（空会话）：居中空态替代空历史行；流式卡片在途时保留卡片，不显示空态
    if (turns.length === 0) {
      clearEmpty();
      if (panels.size === 0) showEmpty();
      scrollToBottom();
      return;
    }
    const roundCount = turns.filter((t) => !t.opening).length;
    if (roundCount > 0) {
      appendLine("line-info", `── 历史（${roundCount} 轮）──`);
    } else {
      appendLine("line-info", "── 开场白 ──");
    }
    const entityIndex = enrichEnabled ? getEntityIndex() : null;
    for (const t of turns) {
      // 开场白：专属不可变叙事卡片（无回滚/重 roll/删除菜单，不并入正式轮次）
      if (t.opening) {
        const card = el("div", "opening-card");
        const head = el("div", "opening-card-head");
        head.appendChild(el("span", "opening-card-badge", "开场白"));
        head.appendChild(el("span", "opening-card-title", t.opening.title || "开场白"));
        card.appendChild(head);
        if (typeof t.opening.summary === "string" && t.opening.summary.trim() !== "") {
          card.appendChild(el("div", "opening-card-summary", t.opening.summary));
        }
        const proseEl = el("div", "opening-card-prose");
        renderEnrichedText(proseEl, t.opening.prose ?? "", entityIndex);
        card.appendChild(proseEl);
        streamEl.appendChild(card);
        continue;
      }
      // 卡片按 seq 归位（玩家卡可能处于一轮中间：无判定轮跨周期时角色先行、玩家后动）
      const items = [];
      if (t.playerInput) {
        items.push({
          seq: t.seqs.player ?? t.turn,
          node: playerCard(t.playerInput, t.seqs.player, t.playerAction, t.playerUpgrade, t.playerRolls, entityIndex),
        });
      } else {
        items.push({ seq: t.turn, node: el("div", "line-info npc-round", `── NPC 世界推进 · 轮首 #${t.turn} ──`) });
      }
      // 角色卡：一轮可有多张；历史卡保留独立的 raw / prompt / reasoning / 回滚菜单，但不可编辑。
      for (const character of t.characters) {
        const agent = `character:${character.cid}`;
        const charState = makeAgentCard(
          "character",
          characterTitle(agent),
          agent,
          character.seq,
          "prompt",
          { seq: character.seq, raw: character.raw, rolls: character.rolls },
        );
        if (character.decision) {
          charState.body.appendChild(
            renderDecisionCard(character.decision, character.action, character.upgrade, character.seq, true, entityIndex),
          );
          setCardSummary(charState, summarizeDecision(character.decision));
        } else {
          charState.body.appendChild(el("div", "line-info", character.interrupted ? "（已停止，原始返回可编辑补全）" : "（无结构化决策）"));
          setCardSummary(charState, character.interrupted ? "已停止" : "（无结构化决策）");
        }
        items.push({ seq: character.seq, node: charState.root });
      }
      // GM 卡
      if (t.adjudication) {
        const gmState = makeAgentCard("gm", "裁决", "gm", t.seqs.gm ?? t.turn, "prompt", {
          seq: t.seqs.gm ?? 0,
          raw: t.raws?.gm,
          rolls: t.gmRolls,
        });
        gmState.body.appendChild(renderAdjudicationCard(t.adjudication, entityIndex, t.effectiveDurations));
        setCardSummary(gmState, summarizeAdjudication(t.adjudication));
        items.push({ seq: t.seqs.gm ?? t.turn, node: gmState.root });
      }
      // 正文卡
      if (t.prose) {
        const proseState = makeAgentCard("prose", "正文", "prose", t.seqs.prose ?? t.turn, "prompt", { seq: t.seqs.prose ?? 0, raw: t.raws?.prose });
        renderEnrichedText(proseState.proseBlock, t.prose, entityIndex);
        items.push({ seq: t.seqs.prose ?? t.turn, node: proseState.root });
      }
      // 突发卡（一轮可多条，按 seq 参与排序）
      for (const inc of t.incidents ?? []) {
        items.push({ seq: inc.seq, node: incidentCard(inc, entityIndex) });
      }
      items.sort((a, b) => a.seq - b.seq);
      for (const item of items) streamEl.appendChild(item.node);
    }
    scrollToBottom();
  }

  // -------------------------------------------------------------------------
  // 对外接口
  // -------------------------------------------------------------------------

  /** 构建流区根元素（含钉底滚动监听与初始提示行 + 居中空态）。 */
  function mount() {
    streamEl = el("div");
    streamEl.id = "stream";
    scrollPinned = true;
    // 钉底：用户滚轮上滑（离底 >40px）即松钉，回到底部附近恢复跟随
    streamEl.addEventListener("scroll", () => {
      setScrollPinned(streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 40);
    });
    streamEl.appendChild(el("div", "line-info", "输入你的行动或话语，Enter 发送。agent 的活动会实时显示在上方卡片里。"));
    showEmpty();
    return streamEl;
  }

  /** snapshot/整段重渲前置：清流区 + 清卡片索引 + 钉底。 */
  function clearStream() {
    if (!streamEl) return;
    disposeHoverCards();
    streamEl.textContent = "";
    emptyEl = null; // 清空已摘除空态节点，避免后续 remove 作用在游离节点上
    setScrollPinned(true);
    panels.clear();
    foldables.clear(); // 卡片节点已随流区摘除，折叠登记一并清空
  }

  function pinScroll() {
    setScrollPinned(true);
  }

  /**
   * 重 roll 乐观清卡：移除 data-seq ≥ seq 的卡片。
   * rollback_and_continue 是复合命令——服务端抑制中间广播、任务结束才发合并 Transition，
   * 被重 roll 的旧卡若不清除会与新流式卡并存到暂停才替换；点击即清（乐观模式同
   *  appendSelfCard：命令失败的罕见路径由下一次全量同步归位）。
   */
  function dropCardsFrom(seq) {
    if (!streamEl) return;
    for (const node of streamEl.querySelectorAll("[data-seq]")) {
      if (Number(node.dataset.seq) >= seq) node.remove();
    }
  }

  /** 玩家发言即时上卡（发送方本地回显）并强制滚到底。
   *  寻址 seq = 当前已提交步 + 1（即将提交的玩家步 seq；提交后由 historyPatch 整段归位）。 */
  function appendSelfCard(text) {
    if (!streamEl) return;
    clearEmpty();
    streamEl.appendChild(playerCard(text, getState().pipeline.seq + 1));
    scrollToBottom(true); // 自己发言：强制滚到底看最新进展
  }

  /**
   * 精简阅读开关：true = 过程卡默认折叠为单行胶囊，false = 默认展开。
   * 立即同步全部非流式过程卡，并清空单卡手动覆盖（以新模式为基准重排）。
   */
  function setCompactMode(compact) {
    compactMode = compact === true;
    for (const state of foldables) {
      state.foldOverride = null;
      applyFoldState(state);
    }
  }

  /** 当前是否精简阅读。 */
  function getCompactMode() {
    return compactMode;
  }

  /** 开关主舞台实体悬浮卡与内联图标。 */
  function setEnrichEnabled(next) {
    enrichEnabled = next === true;
  }

  /** 当前是否启用主舞台实体悬浮卡与内联图标。 */
  function getEnrichEnabled() {
    return enrichEnabled;
  }

  /** 视角或词条开关变化时安全重渲历史（流式在途时不打断实时输出）。 */
  function refreshEnrichment() {
    if (!streamEl) return;
    const state = getState?.() ?? {};
    if (state.streaming !== null && state.streaming !== undefined) return;
    if (!state.history) return;
    clearStream();
    renderHistory(state.history);
  }

  return {
    mount,
    isMounted: () => streamEl !== null,
    appendLine,
    appendSelfCard,
    clearStream,
    pinScroll,
    scrollToBottom,
    showEmpty,
    dropCardsFrom,
    playerCard,
    renderHistory,
    onStreaming,
    onEditedResult,
    setCompactMode,
    getCompactMode,
    setEnrichEnabled,
    getEnrichEnabled,
    refreshEnrichment,
  };
}
