/**
 * 游玩页输入区 view：悬浮 Composer 卡片。
 *
 * 结构：上弹扩展大框（默认收起，点下方输入块弹出）→ 顶部外部插槽（邀请应答条）→ 主控面板
 * （三块输入 + 已选摘要行 + 写作指令槽）
 * / 上帝面板（上帝指令 + 写作指令槽）→ 底行工具栏（模式分段、动作/标记/关系/写作/暂停
 * 渐进披露浮层、外部工具插槽、右侧主操作插槽）。
 *
 * 上弹扩展大框同一时刻只编辑一个字段（台词 / 行动 / 内心 / 上帝指令）：点另一块直接切换编辑
 * 目标而不关闭大框，大框与下方输入实时互同步；大框内 Enter 换行、Ctrl/Cmd+Enter 发送、
 * Escape 或右下角圆形按钮收回，发送 / 会话重置 / 切模式 / 禁用时自动收回。
 *
 * 标记与关系不再平铺，收进 Popover；暂停选项用 Toggle Switch 渲染。两者都保留原
 * 业务契约：标记过滤、public 扩员、挂断可见性、暂停互斥与 localStorage 持久化不变。
 *
 * 挂断按钮只在玩家角色的频道投影 canLeave 为真时可见/可用（远程通话中的 leave 标记）；
 * 普通同地点组离场不提供按钮，由 GM 结算。
 *
 * 联系 / 确认 / 唤醒表单与扩员候选纯消费 store 的角色注入投影（actorView）：
 * - 联系工具与目标候选 = contact.tools（后端已归一化、排除自己、现存校验并排序，直接渲染）；
 * - contact 的 public 扩员候选 = contact.publicCandidates（同组同地同时钟且无频道）；
 * - confirm 的 public 扩员候选 = confirm.publicCandidates（不比时钟）；
 * - 唤醒目标候选 = wake.candidates（同地、后台、无频道、非当前组）。
 * 产出 {type:"contact", tool, targets, mode}（public 且有勾选时带 publicCids）、
 * {type:"confirm", mode}（同上）与 {type:"wake", target}。投影缺失 = 一律空面，不本地重算。
 *
 * 关系记录的目标候选仍来自会话角色列表 knownChars（不含玩家自己）。
 *
 * 状态所有权：本 view 持有 transient UI 态——markers 与 relations 草稿 / knownChars /
 * blockEls / directiveEls / pauseState（localStorage 跨会话持久化）。
 *
 * 竞态收口（refreshCids）：调用时捕获 {runId, worldSetId}，await 后经 sameCharsIdentity
 * 与当前身份比对，不符不写 knownChars。
 *
 * 纯 ESM：el/api/身份读取/回调全部注入，不 import app.js。
 */
import { fetchKnownChars, sameCharsIdentity } from "../async-guards.js";
import {
  createIcon,
  createPopover,
  createPopoverGroup,
  createSegmented,
  createSwitch,
} from "../ui/index.js";

const PAUSE_STORAGE_KEY = "ofair-pause-options";

/** 四个可展开字段的标题 / 说明 / 占位文案（与下方输入块同源）。 */
const EXPAND_FIELDS = Object.freeze({
  dialogue: Object.freeze({ label: "台词", note: "可空", placeholder: "说出的话…" }),
  action: Object.freeze({ label: "行动", note: "可空", placeholder: "做的事…" }),
  inner: Object.freeze({ label: "内心（含意图）", note: "GM 可见 · 必填", placeholder: "内心想法与意图（必填）" }),
  god: Object.freeze({ label: "上帝指令", note: "仅 GM 可见", placeholder: "对世界/剧情的直接指令…" }),
});

/** 能力门控覆盖的通道键集（与 actorView.abilities.channels 的键集一致）。 */
const ABILITY_CHANNELS = [
  "dialogue",
  "action",
  "inner",
  "contact",
  "wake",
  "leave",
  "confirm",
  "gm_request",
  "upgrade",
];

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(path: string) => Promise<any>} deps.api GET JSON 助手
 * @param {() => {runId: string|null, worldSetId: string}} deps.getCharsIdentity CID 数据源身份
 * @param {() => any} deps.getState 当前 store 快照（角色注入投影 actorView 的唯一数据源）
 * @param {() => void} deps.onInputChange 输入/标记变化（重算发送按钮）
 * @param {() => void} [deps.onMarkersChange] 标记集合变化（重算动作面板互斥）
 * @param {() => void} deps.onEnter Enter 发送
 * @param {(mode: "god"|"writing", text: string, key: string) => void} deps.onDirective 指令发送
 * @param {() => void} deps.onPauseChanged 暂停选项变更
 */
export function createPlayInput({ el, api, getCharsIdentity, getState, onInputChange, onEnter, onDirective, onPauseChanged, onMarkersChange }) {
  /** 三块输入元素 {dialogue, action, inner}（mount 后非空） */
  let blockEls = null;
  /** 三块输入副说明元素 {dialogue, action, inner}（能力门控改写用） */
  let blockNotes = {};
  /** 外部输入权限闸当前态（能力门控放行时输入框可用性跟随它） */
  let inputDisabled = false;
  /** 系统标记按钮引用（type → button；能力门控统一置灰用） */
  let markerButtons = {};
  /** 指令输入元素（槽位键 → input；写作槽 = "writing"（主控）与 "god_writing"（上帝）） */
  let directiveEls = null;
  /** 写作槽包装 {wrap, input}（按槽位键；wrap 受写作开关显隐） */
  let writingSlots = {};
  /** 输入区模式（main = 主控 / god = 上帝）；用户视图选择，runId reset 不重置 */
  let mode = "main";
  /** 待发标记（DecisionPackage.markers；即抛指令位） */
  let markers = [];
  let markerChipsEl = null;
  let markerFormEl = null;
  /** 挂断按钮（仅玩家持频道时可见/可用；无频道隐藏并禁用） */
  let leaveBtn = null;
  /** 动作面板已选中动作（true 时禁止再添加与 action 互斥的标记：只允许 gm_request） */
  let actionSelected = false;
  /** 与 action 互斥的标记按钮（动作选中时禁用） */
  const conflictMarkerButtons = [];
  /** 待发关系记录（DecisionPackage.relations；name/impression 至少其一才合法） */
  let relations = [];
  let relationsEl = null;
  let relationSelect = null;
  /** 会话角色列表（关系表单目标下拉数据源；不含玩家自己） */
  let knownChars = [];
  /** 五选项 UI 态（auto 为展示态，不下发；其余四项映射 pause_options 消息字段） */
  let pauseState = { auto: true, everyStep: false, beforeGm: false, afterGm: false, afterProse: false };
  /** Toggle Switch 手柄（key → createSwitch 返回值） */
  let pauseSwitches = null;

  // -------------------------------------------------------------------------
  // 上弹扩展大框（点下方任一输入块弹出；同一时刻只编辑一个字段）
  // -------------------------------------------------------------------------

  /** Composer 根节点（#inputarea.composer-card；展开时同步 has-expanded-input） */
  let composerRoot = null;
  /** 大框容器（mount 后非空；is-open 与 aria-hidden 控制展开，始终留在布局里） */
  let expandPanel = null;
  let expandTitleEl = null;
  let expandNoteEl = null;
  let expandCountEl = null;
  /** 大框多行编辑区 */
  let expandTextarea = null;
  /** 当前展开字段键（dialogue / action / inner / god；null = 收起） */
  let expandedField = null;
  /** 下方输入外层块（字段键 → label.input-block；.is-expanding 高亮用） */
  let blockWraps = {};

  try {
    const saved = JSON.parse(localStorage.getItem(PAUSE_STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") pauseState = { ...pauseState, ...saved };
  } catch {
    /* 损坏或不可用的本地存储回退默认（自动继续） */
  }

  function persistPause() {
    try {
      localStorage.setItem(PAUSE_STORAGE_KEY, JSON.stringify(pauseState));
    } catch {
      /* 存储不可用 → 只保留内存态 */
    }
  }

  // -------------------------------------------------------------------------
  // 外部插槽与浮层（mount 后非空）
  // -------------------------------------------------------------------------

  let topSlot = null;
  let chipsRow = null;
  let extraChipsSlot = null;
  let extraToolsSlot = null;
  let actionsSlot = null;
  let popoverGroup = createPopoverGroup();
  let writingBtn = null;
  let pauseTrigger = null;
  let markerTrigger = null;
  let relationTrigger = null;
  let markerBadge = null;
  let relationBadge = null;

  // -------------------------------------------------------------------------
  // 角色注入投影读取：玩家频道 / 联系方式工具与候选 / 唤醒与扩员候选
  // （后端统一投影 actorView 的唯一前端消费口；缺失一律空面，不本地重算）
  // -------------------------------------------------------------------------

  /** 角色注入投影（store.actorView；缺失/非对象 = null）。 */
  function actorViewOf(state) {
    const view = state?.actorView;
    return view !== null && typeof view === "object" ? view : null;
  }

  /** 候选数组归一化：非数组 = 空；条目只保 {cid, name}（name 缺失回退 cid）。 */
  function actorCandidatesOf(list) {
    if (!Array.isArray(list)) return [];
    const result = [];
    for (const item of list) {
      if (item === null || typeof item !== "object") continue;
      if (typeof item.cid !== "string" || item.cid === "") continue;
      result.push({ cid: item.cid, name: typeof item.name === "string" && item.name !== "" ? item.name : item.cid });
    }
    return result;
  }

  /** 联系工具（名称 + 已归一化的目标候选）：直接取 contact.tools，空名工具跳过。 */
  function contactToolsOf(state) {
    const tools = actorViewOf(state)?.contact?.tools;
    if (!Array.isArray(tools)) return [];
    const result = [];
    for (const tool of tools) {
      if (tool === null || typeof tool !== "object") continue;
      const name = typeof tool.name === "string" ? tool.name.trim() : "";
      if (name === "") continue;
      result.push({ name, targets: actorCandidatesOf(tool.targets) });
    }
    return result;
  }

  /** 挂断可用性（持有频道才可挂断；投影缺失 = 不可用）。 */
  function canLeaveNow() {
    return actorViewOf(getState?.() ?? null)?.channel?.canLeave === true;
  }

  // -------------------------------------------------------------------------
  // 能力门控：纯消费 actorView.abilities（enabled !== true 或缺失 = 全放行）
  // -------------------------------------------------------------------------

  /** 统一能力门控视图（仅 enabled === true 时启用；其余 = null，所有通道放行）。 */
  function abilitiesOf(state) {
    const abilities = state?.actorView?.abilities;
    if (abilities === null || typeof abilities !== "object" || abilities.enabled !== true) return null;
    return abilities;
  }

  /** 单通道门控（缺失/非法 = 放行；缺失能力名归一化为非空字符串数组）。 */
  function channelGate(key) {
    const abilities = abilitiesOf(getState?.() ?? null);
    if (abilities === null) return { allowed: true, missingAbilities: [] };
    const channels = abilities.channels;
    const gate = channels !== null && typeof channels === "object" ? channels[key] : null;
    if (gate === null || typeof gate !== "object") return { allowed: true, missingAbilities: [] };
    return {
      allowed: gate.allowed !== false,
      missingAbilities: Array.isArray(gate.missingAbilities)
        ? gate.missingAbilities.filter((name) => typeof name === "string" && name !== "")
        : [],
    };
  }

  function channelAllowed(key) {
    return channelGate(key).allowed;
  }

  /** 动态放行开关（仅门控启用时读取；缺失 = 两项均 false）。 */
  function abilityFlags() {
    const abilities = abilitiesOf(getState?.() ?? null);
    return {
      allowInnerOnly: abilities !== null && abilities.allowInnerOnly === true,
      allowEmpty: abilities !== null && abilities.allowEmpty === true,
    };
  }

  /** 通道可用时的副说明原文（inner 在仅内心模式追加提示）。 */
  function baseBlockNote(key) {
    if (key !== "inner") return "可空";
    return abilityFlags().allowInnerOnly && channelAllowed("inner")
      ? "GM 可见 · 必填（可仅提交内心）"
      : "GM 可见 · 必填";
  }

  /** 能力缺失文案（无缺失名 = 通用受限提示）。 */
  function abilityLockedText(gate) {
    return gate.missingAbilities.length > 0 ? `缺少能力：${gate.missingAbilities.join("、")}` : "能力受限";
  }

  /**
   * 同步能力门控 UI：三块输入的禁用/副说明/锁定样式、系统标记按钮置灰、
   * 已被能力禁用的残留标记清理。整体禁用闸（inputDisabled）优先于放行态。
   */
  function syncAbilitiesUi() {
    if (blockEls !== null) {
      for (const key of ["dialogue", "action", "inner"]) {
        const input = blockEls[key];
        if (!input) continue;
        const wrap = blockWraps[key];
        const noteEl = blockNotes[key];
        const gate = channelGate(key);
        if (!gate.allowed) {
          input.disabled = true;
          wrap?.classList?.add?.("is-ability-locked");
          if (noteEl) noteEl.textContent = abilityLockedText(gate);
          if (expandedField === key) closeExpand();
        } else {
          wrap?.classList?.remove?.("is-ability-locked");
          input.disabled = inputDisabled;
          if (noteEl) noteEl.textContent = baseBlockNote(key);
        }
      }
    }
    for (const [type, btn] of Object.entries(markerButtons)) {
      if (!btn) continue;
      const gate = channelGate(type);
      if (!gate.allowed) {
        btn.disabled = true;
        btn.title = abilityLockedText(gate);
      } else {
        btn.title = "";
        btn.disabled = type === "leave" ? !canLeaveNow() || actionSelected : actionSelected && type !== "gm_request";
      }
    }
    const before = markers.length;
    if (before > 0) {
      markers = markers.filter((m) => !ABILITY_CHANNELS.includes(m.type) || channelAllowed(m.type));
      if (markers.length !== before) {
        renderMarkerChips();
        onInputChange();
      }
    }
  }

  /** 扩员 mode 下拉（private 缺省 / public 同组扩员）。 */
  function inviteModeSelect() {
    const sel = el("select", "invite-mode");
    for (const [value, label] of [["private", "private（不扩员）"], ["public", "public（同组扩员）"]]) {
      const opt = el("option", null, label);
      opt.value = value;
      sel.appendChild(opt);
    }
    sel.value = "private";
    return sel;
  }

  /**
   * mode 下拉 + public 扩员勾选区：private 时勾选区隐藏且不渲染候选（不产出 publicCids）；
   * public 时列 getCandidates() 给出的本方候选（全不选 = 缺省全员）。
   * sameTimer 只决定空态提示文案（contact 按同时钟、confirm 不比时钟）。
   */
  function inviteModePicker({ sameTimer = true, getCandidates = () => [] } = {}) {
    const modeSel = inviteModeSelect();
    const host = el("span", "contact-public");
    host.style.display = "none";
    /** 当前 public 勾选的 CID（private 或未渲染 = 空） */
    let readSelected = () => [];
    const renderPublic = () => {
      host.textContent = "";
      host.style.display = "none";
      readSelected = () => [];
      if (modeSel.value !== "public") return;
      host.style.display = "";
      const candidates = actorCandidatesOf(getCandidates());
      if (candidates.length === 0) {
        host.appendChild(
          el(
            "span",
            "muted contact-empty",
            `本方没有可公开的成员（${sameTimer ? "需同组、同地、同时钟、无频道" : "需同组、同地、无频道"}）`,
          ),
        );
        return;
      }
      const boxes = [];
      for (const candidate of candidates) {
        const wrap = el("label", "contact-target");
        const box = el("input");
        box.type = "checkbox";
        box.value = candidate.cid;
        wrap.append(box, document.createTextNode(`${candidate.name}（${candidate.cid}）`));
        host.appendChild(wrap);
        boxes.push(box);
      }
      readSelected = () => boxes.filter((box) => box.checked).map((box) => box.value);
    };
    modeSel.onchange = renderPublic;
    renderPublic();
    return {
      modeSel,
      host,
      mode: () => (modeSel.value === "public" ? "public" : "private"),
      publicCids: () => readSelected(),
    };
  }

  /** 挂断按钮可见性（投影 channel.canLeave；不可挂断 = 隐藏并禁用）+ 能力门控同步。 */
  function refreshChannelActions() {
    if (!leaveBtn) return;
    const canLeave = canLeaveNow();
    leaveBtn.style.display = canLeave ? "" : "none";
    leaveBtn.disabled = !canLeave || actionSelected || !channelAllowed("leave");
    syncAbilitiesUi();
  }

  // -------------------------------------------------------------------------
  // 标记区：结构化指令位，即抛；GM 请求与挂断互斥（UI 层先挡）
  // -------------------------------------------------------------------------

  function markerLabel(m) {
    switch (m.type) {
      case "gm_request": return "GM 请求";
      case "leave": return "挂断";
      case "contact": return `联系（${m.tool}）${m.targets.join("、")}${m.mode === "public" ? "（public）" : ""}`;
      case "wake": return `唤醒（${m.target}）`;
      case "confirm": return `确认（${m.mode ?? "private"}）`;
      default: return m.type;
    }
  }

  function markersChanged() {
    onInputChange();
    if (typeof onMarkersChange === "function") onMarkersChange();
  }

  function addMarker(m) {
    // 能力门控禁用该通道：按钮已置灰，直加与表单入口同样拒绝
    if (!channelAllowed(m.type)) return;
    // action 只能与 gm_request 共存：动作已选中时拒绝其它标记（按钮已禁用，表单入口兜底）
    if (actionSelected && m.type !== "gm_request") return;
    // 挂断只对持有频道的玩家可用（按钮已隐藏/禁用，状态变化间隙兜底）
    if (m.type === "leave" && !canLeaveNow()) return;
    if (m.type === "gm_request") markers = markers.filter((x) => x.type !== "leave");
    if (m.type === "leave") markers = markers.filter((x) => x.type !== "gm_request");
    // 单例标记去重（gm_request/leave/wake/confirm 至多各一条）
    if (m.type === "gm_request" || m.type === "leave" || m.type === "wake" || m.type === "confirm") {
      markers = markers.filter((x) => x.type !== m.type);
    }
    markers.push(m);
    renderMarkerChips();
    markersChanged();
  }

  /** 已选摘要行：标记 chips 与外部 chips 都为空时整行隐藏。 */
  function syncChipsVisibility() {
    if (!chipsRow) return;
    const hasMarkers = markerChipsEl !== null && markerChipsEl.children.length > 0;
    const hasExtra = extraChipsSlot !== null && extraChipsSlot.children.length > 0;
    chipsRow.hidden = !hasMarkers && !hasExtra;
  }

  function refreshMarkerBadge() {
    if (!markerBadge) return;
    const count = markers.length;
    markerBadge.textContent = count > 0 ? String(count) : "";
    markerBadge.hidden = count === 0;
  }

  function renderMarkerChips() {
    if (!markerChipsEl) return;
    markerChipsEl.textContent = "";
    markers.forEach((m, i) => {
      const chip = el("span", "marker-chip", markerLabel(m));
      const x = el("button", "marker-chip-x", "×");
      x.type = "button";
      x.title = "移除标记";
      x.onclick = () => {
        markers.splice(i, 1);
        renderMarkerChips();
        markersChanged();
      };
      chip.appendChild(x);
      markerChipsEl.appendChild(chip);
    });
    refreshMarkerBadge();
    syncChipsVisibility();
  }

  /** 关系记录条目行：目标 CID 标签 + name/impression 输入 + 删除；提交前可见。 */
  function renderRelations() {
    if (!relationsEl) return;
    relationsEl.textContent = "";
    relations.forEach((r, i) => {
      const row = el("span", "relation-row");
      row.appendChild(el("span", "relation-target", r.target));
      const name = el("input");
      name.type = "text";
      name.placeholder = "名字（可选）";
      name.value = r.name;
      name.oninput = () => {
        r.name = name.value;
        onInputChange();
      };
      const impression = el("input");
      impression.type = "text";
      impression.placeholder = "印象（可选）";
      impression.value = r.impression;
      impression.oninput = () => {
        r.impression = impression.value;
        onInputChange();
      };
      const x = el("button", "marker-chip-x", "×");
      x.type = "button";
      x.title = "移除关系记录";
      x.onclick = () => {
        relations.splice(i, 1);
        renderRelations();
        onInputChange();
      };
      row.append(name, impression, x);
      relationsEl.appendChild(row);
    });
    if (relationBadge) {
      relationBadge.textContent = relations.length > 0 ? String(relations.length) : "";
      relationBadge.hidden = relations.length === 0;
    }
  }

  /** 关系目标候选（knownChars 现算；打开关系浮层或刷新 CID 时重建）。 */
  function renderRelationOptions() {
    if (!relationSelect) return;
    const previous = relationSelect.value;
    relationSelect.textContent = "";
    for (const c of knownChars) {
      const opt = el("option", null, `${c.name}（${c.cid}）`);
      opt.value = c.cid;
      relationSelect.appendChild(opt);
    }
    if (previous !== "") relationSelect.value = previous;
  }

  function cidSelect(multiple) {
    const sel = el("select");
    if (multiple) sel.multiple = true;
    for (const c of knownChars) {
      const opt = el("option", null, `${c.name}（${c.cid}）`);
      opt.value = c.cid;
      sel.appendChild(opt);
    }
    return sel;
  }

  /** 联系/确认/唤醒需要参数：在标记浮层内展开小表单，确定后加标记并收起。 */
  function openMarkerForm(kind) {
    if (!channelAllowed(kind)) return;
    if (!markerFormEl) return;
    markerFormEl.textContent = "";
    const close = () => {
      markerFormEl.textContent = "";
    };
    if (kind === "contact") {
      const tools = contactToolsOf(getState?.() ?? null);
      if (tools.length === 0) {
        const cancel = el("button", "act marker-btn", "取消");
        cancel.onclick = close;
        markerFormEl.append(
          el("span", "muted contact-empty", "你没有可用的联系方式工具，无法发起联系"),
          cancel,
        );
        return;
      }
      const toolByName = new Map(tools.map((tool) => [tool.name, tool]));
      const toolSel = el("select");
      for (const tool of tools) {
        const opt = el("option", null, tool.name);
        opt.value = tool.name;
        toolSel.appendChild(opt);
      }
      toolSel.value = tools[0].name;
      const targetHost = el("span", "contact-targets");
      const modePicker = inviteModePicker({
        getCandidates: () => actorViewOf(getState?.() ?? null)?.contact?.publicCandidates,
      });
      const ok = el("button", "act marker-btn", "添加");
      /** 当前工具下勾选的目标 */
      const targetBoxes = [];
      const selectedTargets = () => targetBoxes.filter((box) => box.checked).map((box) => box.value);
      const syncAddState = () => {
        ok.disabled = selectedTargets().length === 0;
      };
      /** 目标候选 = 该工具投影的 targets（后端已归一化、排除自己并排序；空 = 空态） */
      const renderTargets = (tool) => {
        targetHost.textContent = "";
        targetBoxes.length = 0;
        const candidates = tool.targets;
        if (candidates.length === 0) {
          targetHost.appendChild(el("span", "muted contact-empty", "该工具没有可联系的对象"));
          syncAddState();
          return;
        }
        for (const candidate of candidates) {
          const wrap = el("label", "contact-target");
          const box = el("input");
          box.type = "checkbox";
          box.value = candidate.cid;
          box.onchange = syncAddState;
          wrap.append(box, document.createTextNode(`${candidate.name}（${candidate.cid}）`));
          targetHost.appendChild(wrap);
          targetBoxes.push(box);
        }
        syncAddState();
      };
      toolSel.onchange = () => {
        const tool = toolByName.get(toolSel.value);
        if (tool !== undefined) renderTargets(tool);
      };
      ok.onclick = () => {
        const targets = selectedTargets();
        if (targets.length === 0) return;
        const marker = { type: "contact", tool: toolSel.value, targets, mode: modePicker.mode() };
        const publicCids = modePicker.publicCids();
        if (marker.mode === "public" && publicCids.length > 0) marker.publicCids = publicCids;
        addMarker(marker);
        close();
      };
      const cancel = el("button", "act marker-btn", "取消");
      cancel.onclick = close;
      markerFormEl.append(
        el("span", "muted", "工具："),
        toolSel,
        el("span", "muted", "对象（可多选）："),
        targetHost,
        el("span", "muted", "扩员："),
        modePicker.modeSel,
        modePicker.host,
        ok,
        cancel,
      );
      renderTargets(tools[0]);
    } else if (kind === "confirm") {
      // 本方扩员候选由投影给定（不比时钟）
      const modePicker = inviteModePicker({
        sameTimer: false,
        getCandidates: () => actorViewOf(getState?.() ?? null)?.confirm?.publicCandidates,
      });
      const ok = el("button", "act marker-btn", "确定");
      ok.onclick = () => {
        const marker = { type: "confirm", mode: modePicker.mode() };
        const publicCids = modePicker.publicCids();
        if (marker.mode === "public" && publicCids.length > 0) marker.publicCids = publicCids;
        addMarker(marker);
        close();
      };
      const cancel = el("button", "act marker-btn", "取消");
      cancel.onclick = close;
      markerFormEl.append(
        el("span", "muted", "确认接受（拒绝则不立标记）"),
        el("span", "muted", "本方扩员："),
        modePicker.modeSel,
        modePicker.host,
        ok,
        cancel,
      );
    } else if (kind === "wake") {
      const candidates = actorCandidatesOf(actorViewOf(getState?.() ?? null)?.wake?.candidates);
      const cancel = el("button", "act marker-btn", "取消");
      cancel.onclick = close;
      if (candidates.length === 0) {
        markerFormEl.append(
          el(
            "span",
            "muted contact-empty",
            "没有可唤醒的对象（需同地点、后台、无频道、不在你当前组）",
          ),
          cancel,
        );
        return;
      }
      const sel = el("select");
      for (const candidate of candidates) {
        const opt = el("option", null, `${candidate.name}（${candidate.cid}）`);
        opt.value = candidate.cid;
        sel.appendChild(opt);
      }
      sel.value = candidates[0].cid;
      const ok = el("button", "act marker-btn", "添加");
      ok.onclick = () => {
        if (!sel.value) return;
        addMarker({ type: "wake", target: sel.value });
        close();
      };
      markerFormEl.append(el("span", "muted", "唤醒对象："), sel, ok, cancel);
    }
  }

  /**
   * 刷新会话角色列表（竞态 2）：调用时捕获身份，await 后核验——
   * 会话或世界包已切换则晚到响应弃写（不覆盖新身份的 knownChars）。
   */
  async function refreshCids() {
    const captured = getCharsIdentity();
    let list = [];
    try {
      list = await fetchKnownChars(api, captured);
    } catch {
      list = [];
    }
    if (!sameCharsIdentity(captured, getCharsIdentity())) return; // 晚到弃写
    knownChars = list;
    renderRelationOptions();
  }

  // -------------------------------------------------------------------------
  // 暂停选项（localStorage 持久化 + 变更即通知编排层下发 pause_options）。
  // 互斥：自动继续/每轮暂停各自排除其余四项/三项；GM 前·GM 后·正文后可自由组合。
  // -------------------------------------------------------------------------

  function syncPauseUi() {
    if (pauseSwitches) {
      for (const [key, handle] of Object.entries(pauseSwitches)) {
        handle.setChecked(pauseState[key], { silent: true });
      }
    }
    pauseTrigger?.classList.toggle("is-active", !pauseState.auto);
  }

  function onPauseChange(key, checked) {
    pauseState[key] = checked;
    if (key === "auto" && checked) {
      pauseState.everyStep = pauseState.beforeGm = pauseState.afterGm = pauseState.afterProse = false;
    } else if (key === "everyStep" && checked) {
      pauseState.auto = pauseState.beforeGm = pauseState.afterGm = pauseState.afterProse = false;
    } else if ((key === "beforeGm" || key === "afterGm" || key === "afterProse") && checked) {
      pauseState.auto = pauseState.everyStep = false;
    } else if (!checked && key !== "auto" &&
      !pauseState.everyStep && !pauseState.beforeGm && !pauseState.afterGm && !pauseState.afterProse) {
      pauseState.auto = true; // 全部取消 → 回到自动继续
    }
    syncPauseUi();
    persistPause();
    onPauseChanged();
  }

  // -------------------------------------------------------------------------
  // Composer 结构拼装
  // -------------------------------------------------------------------------

  /** 复用一个浮层骨架：线性图标触发钮 + 数量角标 + 面板内滚动体。 */
  function buildPopover({ icon, label, panelClass, placement = "top-start", onOpenChange }) {
    const trigger = el("button", "composer-tool-btn");
    trigger.type = "button";
    trigger.appendChild(createIcon({ el, name: icon }));
    trigger.appendChild(el("span", "composer-tool-label", label));
    const badge = el("span", "composer-tool-count");
    badge.hidden = true;
    trigger.appendChild(badge);
    const body = el("div", `composer-popover-body ${panelClass}`);
    const popover = createPopover({ el, trigger, content: body, placement, ...(onOpenChange ? { onOpenChange } : {}) });
    popover.root.classList.add("composer-popover");
    popoverGroup.add(popover);
    return { trigger, badge, body, popover };
  }

  /** 写作槽开关：当前模式的槽按需展开；有非空文字时保持展开并高亮开关。 */
  function currentWritingSlot() {
    const key = mode === "god" ? "god_writing" : "writing";
    return writingSlots[key] ?? null;
  }

  function syncWritingUi() {
    const slot = currentWritingSlot();
    if (slot) {
      const hasText = slot.input.value.trim() !== "";
      if (hasText) slot.wrap.hidden = false;
      if (writingBtn) writingBtn.classList.toggle("is-active", !slot.wrap.hidden || hasText);
    } else if (writingBtn) {
      writingBtn.classList.remove("is-active");
    }
  }

  function toggleWriting() {
    const slot = currentWritingSlot();
    if (!slot) return;
    if (slot.wrap.hidden && slot.input.value.trim() !== "") {
      slot.wrap.hidden = false;
    } else {
      slot.wrap.hidden = !slot.wrap.hidden;
    }
    syncWritingUi();
    if (!slot.wrap.hidden) slot.input.focus?.();
  }

  // -------------------------------------------------------------------------
  // 上弹扩展大框：点输入块展开、实时写回、右下角收回、大框内 Enter 换行
  // -------------------------------------------------------------------------

  /** 字段对应的下方输入元素（主控三块 / 上帝指令；未挂载或未知字段 = null）。 */
  function expandedInputOf(field) {
    if (field === "god") return directiveEls ? directiveEls.god ?? null : null;
    if (blockEls === null || !Object.hasOwn(blockEls, field)) return null;
    return blockEls[field];
  }

  /** 字段对应的下方外层块（高亮宿主；未知字段 = null）。 */
  function expandedWrapOf(field) {
    return Object.hasOwn(blockWraps, field) ? blockWraps[field] : null;
  }

  /** 字数（不含换行）写入头部计数。 */
  function syncExpandCount() {
    if (expandCountEl === null) return;
    const text = expandTextarea && typeof expandTextarea.value === "string" ? expandTextarea.value : "";
    expandCountEl.textContent = `${text.replace(/\r\n?|\n/g, "").length} 字`;
  }

  /** 清掉所有下方输入块的高亮（切换 / 收起时先清再加）。 */
  function clearExpandHighlight() {
    for (const key of Object.keys(EXPAND_FIELDS)) {
      expandedWrapOf(key)?.classList?.remove?.("is-expanding");
    }
  }

  /**
   * 把大框切到指定字段：展开态、标题/说明/占位/内容/字数、下方高亮与焦点一并同步。
   * 展开与原地切换共用这套写入，切换即重放这套轻量反馈。
   */
  function applyExpandTarget(field, meta, input) {
    expandPanel.classList?.add?.("is-open");
    expandPanel.setAttribute?.("aria-hidden", "false");
    if (expandPanel.dataset) expandPanel.dataset.field = field;
    composerRoot?.classList?.add?.("has-expanded-input");
    if (expandTitleEl !== null) expandTitleEl.textContent = meta.label;
    if (expandNoteEl !== null) expandNoteEl.textContent = meta.note;
    expandTextarea.placeholder = meta.placeholder;
    expandTextarea.setAttribute?.("aria-label", meta.label);
    expandTextarea.value = input.value;
    syncExpandCount();
    clearExpandHighlight();
    expandedWrapOf(field)?.classList?.add?.("is-expanding");
    expandTextarea.focus?.();
  }

  /**
   * 打开（或切换到）指定字段的大框：未展开 = 弹出；已展开且点了另一块 = 原地切换，
   * 不关闭大框。禁用字段不弹；未知字段返回 false。
   */
  function openExpand(field) {
    const meta = Object.hasOwn(EXPAND_FIELDS, field) ? EXPAND_FIELDS[field] : null;
    const input = expandedInputOf(field);
    if (meta === null || input === null || expandPanel === null || expandTextarea === null) return false;
    if (field !== "god" && !channelAllowed(field)) return false;
    if (input.disabled === true) return false;
    // 已展开在该字段：只确保焦点，不重载内容（避免打断正在编辑的文字）
    if (expandedField === field) {
      expandTextarea.focus?.();
      return true;
    }
    // 切走前把大框里尚未触发 oninput 的编辑写回原字段
    if (expandedField !== null) {
      const previous = expandedInputOf(expandedField);
      if (previous !== null && previous.value !== expandTextarea.value) {
        previous.value = expandTextarea.value;
        onInputChange();
      }
    }
    expandedField = field;
    applyExpandTarget(field, meta, input);
    return true;
  }

  /**
   * 收回大框：移除展开态与下方高亮，焦点安全回到原触发的下方输入框（禁用时不夺焦）。
   * 大框保持挂载（不用 hidden 移出），收起过渡动画由样式播完。
   */
  function closeExpand() {
    const previous = expandedField;
    expandedField = null;
    if (expandPanel !== null) {
      expandPanel.classList?.remove?.("is-open");
      expandPanel.setAttribute?.("aria-hidden", "true");
      if (expandPanel.dataset) delete expandPanel.dataset.field;
    }
    composerRoot?.classList?.remove?.("has-expanded-input");
    clearExpandHighlight();
    if (expandTextarea !== null) {
      expandTextarea.value = "";
      expandTextarea.placeholder = "";
    }
    syncExpandCount();
    const target = previous === null ? null : expandedInputOf(previous);
    if (target !== null && target.disabled !== true) target.focus?.();
  }

  /** 大框内 Ctrl/Cmd+Enter 提交：主控走主发送，上帝模式有文本才下发上帝指令。 */
  function submitExpanded() {
    if (expandedField === null || expandTextarea === null) return;
    const target = expandedInputOf(expandedField);
    // 程序化赋值兜底：提交前把大框内容落回下方输入
    if (target !== null && target.value !== expandTextarea.value) {
      target.value = expandTextarea.value;
      syncExpandCount();
      onInputChange();
    }
    if (mode === "god") {
      const text = target !== null ? String(target.value).trim() : "";
      if (text === "") return;
      onDirective("god", text, "god");
      closeExpand();
      return;
    }
    onEnter();
  }

  function mount() {
    popoverGroup = createPopoverGroup();
    const inputArea = el("div", "composer-card");
    inputArea.id = "inputarea";
    composerRoot = inputArea;
    expandedField = null;
    blockWraps = {};
    blockNotes = {};

    // 上弹扩展大框：位于卡片最顶部（topSlot 之前），浮在 Composer 上方独立编辑一个字段
    expandPanel = el("div", "composer-expand-panel");
    // 收起态只由样式隐蔽（透明度/位移/可见性过渡），不用 hidden 移出，收回动画才能播完
    expandPanel.setAttribute?.("aria-hidden", "true");
    {
      const head = el("div", "composer-expand-head");
      expandTitleEl = el("span", "composer-expand-title", "");
      expandNoteEl = el("span", "composer-expand-note", "");
      const meta = el("div", "composer-expand-meta");
      expandCountEl = el("span", "composer-expand-count", "0 字");
      meta.append(expandCountEl, el("span", "composer-expand-hint", "Enter 换行 · Ctrl+Enter 发送"));
      head.append(expandTitleEl, expandNoteEl, meta);

      const body = el("div", "composer-expand-body");
      expandTextarea = el("textarea", "composer-expand-textarea");
      // 大框实时写回下方输入块并刷新字数与发送钮可用性
      expandTextarea.oninput = () => {
        const target = expandedField === null ? null : expandedInputOf(expandedField);
        if (target !== null) target.value = expandTextarea.value;
        syncExpandCount();
        onInputChange();
      };
      // Enter 保留换行；Ctrl/Cmd+Enter 提交；Escape 收回
      expandTextarea.onkeydown = (e) => {
        const key = e?.key ?? "";
        if (key === "Escape") {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          closeExpand();
          return;
        }
        if (key !== "Enter") return;
        if (e?.ctrlKey !== true && e?.metaKey !== true) return;
        e?.preventDefault?.();
        e?.stopPropagation?.();
        submitExpanded();
      };
      const collapse = el("button", "composer-expand-collapse");
      collapse.type = "button";
      collapse.title = "收回大输入框";
      collapse.setAttribute?.("aria-label", "收回大输入框");
      collapse.appendChild(createIcon({ el, name: "arrow-down", size: 16 }));
      collapse.onclick = () => closeExpand();
      body.append(expandTextarea, collapse);
      expandPanel.append(head, body);
    }
    inputArea.appendChild(expandPanel);

    topSlot = el("div", "composer-top-slot");
    topSlot.hidden = true;
    inputArea.appendChild(topSlot);

    directiveEls = {};
    writingSlots = {};

    /** 写作指令槽（无发送钮；onPrimary = 所属面板的主提交动作，Enter 触发）。 */
    const addWritingSlot = (host, key, note, onPrimary) => {
      const wrap = el("div", "composer-writing-slot");
      wrap.hidden = true;
      const field = el("label", "input-block input-block--writing");
      const head = el("span", "input-block-label", "写作指令");
      if (note) head.appendChild(el("span", "muted input-block-note", note));
      const input = el("input", "of-input input-block-input");
      input.type = "text";
      input.placeholder = "对正文文风/写法的直接指令…";
      input.onkeydown = (e) => {
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault?.();
          onPrimary();
        }
      };
      input.oninput = () => {
        if (input.value.trim() !== "") wrap.hidden = false;
        syncWritingUi();
      };
      field.append(head, input);
      wrap.appendChild(field);
      host.appendChild(wrap);
      directiveEls[key] = input;
      writingSlots[key] = { wrap, input };
    };

    /** 上帝面板主提交：上帝指令 + 捆绑本面板写作指令（各按槽位键回报，成功各自清空）。 */
    const fireGod = () => {
      const godText = directiveEls.god.value.trim();
      if (!godText) return;
      onDirective("god", godText, "god");
      const writingText = directiveEls.god_writing.value.trim();
      if (writingText) onDirective("writing", writingText, "god_writing");
    };

    const panelMain = el("div", "input-mode-panel input-mode-panel--main");
    const panelGod = el("div", "input-mode-panel input-mode-panel--god");
    panelGod.hidden = true;

    // 主控面板 · 三块输入：台词 / 行动 / 内心（含意图）
    const blocks = el("div", "input-blocks");
    blockEls = {};
    const addBlock = (key, label, placeholder, note) => {
      const wrap = el("label", "input-block");
      const head = el("span", "input-block-label", label);
      const noteEl = note ? el("span", "muted input-block-note", note) : null;
      if (noteEl !== null) head.appendChild(noteEl);
      const input = el("input", "of-input input-block-input");
      input.type = "text";
      input.placeholder = placeholder;
      // 点击（含点按聚焦）即上弹大框；已展开时点另一块直接切换编辑目标
      input.onclick = () => openExpand(key);
      input.oninput = () => {
        if (expandedField === key) {
          expandTextarea.value = input.value;
          syncExpandCount();
        }
        onInputChange();
      };
      input.onkeydown = (e) => {
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault?.();
          onEnter();
        }
      };
      wrap.append(head, input);
      blocks.appendChild(wrap);
      blockEls[key] = input;
      blockWraps[key] = wrap;
      blockNotes[key] = noteEl;
    };
    addBlock("dialogue", "台词", "说出的话…", "可空");
    addBlock("action", "行动", "做的事…", "可空");
    addBlock("inner", "内心（含意图）", "内心想法与意图（必填）", "GM 可见 · 必填");
    panelMain.appendChild(blocks);

    // 已选摘要行：本视图标记 chips + 外部附加 chips（动作/升级），全空则整行隐藏
    chipsRow = el("div", "composer-chips-row");
    markerChipsEl = el("span", "marker-chips");
    extraChipsSlot = el("span", "composer-chips-extra");
    chipsRow.append(markerChipsEl, extraChipsSlot);
    chipsRow.hidden = true;
    panelMain.appendChild(chipsRow);

    addWritingSlot(panelMain, "writing", "仅正文可见，随主发送注入", () => onEnter());
    inputArea.appendChild(panelMain);

    // 上帝面板：上帝指令（主提交）+ 写作指令槽
    {
      const wrap = el("label", "input-block input-block--god");
      const head = el("span", "input-block-label", "上帝指令");
      head.appendChild(el("span", "muted input-block-note", "仅 GM 可见，本轮有效"));
      const row = el("div", "directive-row");
      const input = el("input", "of-input input-block-input");
      input.type = "text";
      input.placeholder = "对世界/剧情的直接指令…";
      // 点击上帝指令框同样上弹大框；展开时与下方输入实时互同步
      input.onclick = () => openExpand("god");
      input.oninput = () => {
        if (expandedField === "god") {
          expandTextarea.value = input.value;
          syncExpandCount();
        }
      };
      const btn = el("button", "act of-btn of-btn--primary of-btn--sm composer-god-send");
      btn.type = "button";
      btn.textContent = "发送上帝指令";
      btn.onclick = fireGod;
      input.onkeydown = (e) => {
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault?.();
          fireGod();
        }
      };
      row.append(input, btn);
      wrap.append(head, row);
      panelGod.appendChild(wrap);
      directiveEls.god = input;
      blockWraps.god = wrap;
    }
    addWritingSlot(panelGod, "god_writing", "仅正文可见，随上帝指令注入", () => fireGod());
    inputArea.appendChild(panelGod);

    // 底行工具栏：左侧模式分段 + 外部工具插槽 + 标记/关系/写作/暂停；右侧主操作插槽
    const bar = el("div", "composer-bar");
    const tools = el("div", "composer-tools");

    const modeSeg = createSegmented({
      el,
      items: [
        { value: "main", label: "主控" },
        { value: "god", label: "上帝" },
      ],
      value: mode,
      size: "sm",
      ariaLabel: "输入模式",
      onChange: (value) => {
        mode = value === "god" ? "god" : "main";
        closeExpand(); // 切模式收回大框（下方面板随模式显隐）
        panelMain.hidden = mode !== "main";
        panelGod.hidden = mode !== "god";
        if (markerTrigger) markerTrigger.hidden = mode !== "main";
        if (relationTrigger) relationTrigger.hidden = mode !== "main";
        popoverGroup.closeAll();
        syncWritingUi();
        onInputChange();
      },
    });
    tools.appendChild(modeSeg.root);

    extraToolsSlot = el("div", "composer-tools-extra");
    tools.appendChild(extraToolsSlot);

    // 标记浮层
    {
      const ui = buildPopover({ icon: "tag", label: "标记", panelClass: "composer-popover-markers" });
      markerTrigger = ui.trigger;
      markerBadge = ui.badge;
      const grid = el("div", "marker-btn-grid");
      const gmBtn = el("button", "act marker-btn", "GM 请求");
      gmBtn.type = "button";
      gmBtn.onclick = () => addMarker({ type: "gm_request" });
      leaveBtn = el("button", "act marker-btn", "挂断");
      leaveBtn.type = "button";
      leaveBtn.onclick = () => addMarker({ type: "leave" });
      conflictMarkerButtons.push(leaveBtn);
      const contactBtn = el("button", "act marker-btn", "联系…");
      contactBtn.type = "button";
      contactBtn.onclick = () => openMarkerForm("contact");
      conflictMarkerButtons.push(contactBtn);
      const wakeBtn = el("button", "act marker-btn", "唤醒…");
      wakeBtn.type = "button";
      wakeBtn.onclick = () => openMarkerForm("wake");
      conflictMarkerButtons.push(wakeBtn);
      const confirmBtn = el("button", "act marker-btn", "确认…");
      confirmBtn.type = "button";
      confirmBtn.onclick = () => openMarkerForm("confirm");
      conflictMarkerButtons.push(confirmBtn);
      grid.append(gmBtn, contactBtn, wakeBtn, confirmBtn, leaveBtn);
      markerButtons = {
        gm_request: gmBtn,
        contact: contactBtn,
        wake: wakeBtn,
        confirm: confirmBtn,
        leave: leaveBtn,
      };
      markerFormEl = el("span", "marker-form");
      ui.body.append(grid, markerFormEl);
      tools.appendChild(ui.popover.root);
      refreshChannelActions();
    }

    // 关系浮层：目标下拉 + 添加 + 已添加条目（name/impression/删除）
    {
      const ui = buildPopover({
        icon: "users",
        label: "关系",
        panelClass: "composer-popover-relations",
        onOpenChange: (open) => {
          if (open) renderRelationOptions();
        },
      });
      relationTrigger = ui.trigger;
      relationBadge = ui.badge;
      const addRow = el("div", "relation-add");
      relationSelect = cidSelect(false);
      relationSelect.className = "of-select relation-target-select";
      const addBtn = el("button", "act of-btn of-btn--secondary of-btn--sm", "添加关系");
      addBtn.type = "button";
      addBtn.onclick = () => {
        if (!relationSelect.value) return;
        relations.push({ target: relationSelect.value, name: "", impression: "" });
        renderRelations();
        onInputChange();
      };
      addRow.append(relationSelect, addBtn);
      relationsEl = el("div", "relations-list");
      ui.body.append(addRow, relationsEl);
      tools.appendChild(ui.popover.root);
    }

    // 写作开关
    writingBtn = el("button", "composer-tool-btn composer-writing-toggle");
    writingBtn.type = "button";
    writingBtn.title = "展开 / 收起写作指令";
    writingBtn.appendChild(createIcon({ el, name: "edit" }));
    writingBtn.appendChild(el("span", "composer-tool-label", "写作"));
    writingBtn.onclick = toggleWriting;
    tools.appendChild(writingBtn);

    // 暂停浮层：5 项 Toggle Switch，互斥联动与持久化保持原语义
    {
      const ui = buildPopover({
        icon: "sliders",
        label: "暂停",
        panelClass: "composer-popover-pause",
        placement: "top-start",
      });
      pauseTrigger = ui.trigger;
      const host = el("div", "pause-switches");
      pauseSwitches = {};
      for (const [key, label, description] of [
        ["auto", "自动继续", "全部停用，世界自动推进"],
        ["everyStep", "每步暂停", "每个步骤之间都暂停"],
        ["beforeGm", "GM 裁决前", "GM 动手前暂停"],
        ["afterGm", "GM 裁决后", "GM 结算后暂停"],
        ["afterProse", "正文渲染后", "正文写完停下"],
      ]) {
        const handle = createSwitch({
          el,
          checked: pauseState[key] === true,
          label,
          description,
          onChange: (checked) => onPauseChange(key, checked),
        });
        const row = el("div", "pause-switch-row");
        row.appendChild(handle.root);
        host.appendChild(row);
        pauseSwitches[key] = handle;
      }
      ui.body.appendChild(host);
      tools.appendChild(ui.popover.root);
      syncPauseUi();
    }

    actionsSlot = el("div", "composer-actions");
    bar.append(tools, actionsSlot);
    inputArea.appendChild(bar);

    syncWritingUi();
    syncChipsVisibility();
    return inputArea;
  }

  /** 三块输入 + 标记 + 关系记录 → DecisionPackage JSON（内心必填；台词与行动至少其一；
   *  relations 条目 name/impression 至少其一；不合法返回 null）。能力门控禁用某通道时该
   *  字段视为未填写；仅内心模式只要求内心；三者全禁时允许空决策包。 */
  function buildPayload() {
    if (blockEls === null) return null;
    const dialogueAllowed = channelAllowed("dialogue");
    const actionAllowed = channelAllowed("action");
    const innerAllowed = channelAllowed("inner");
    const { allowInnerOnly, allowEmpty } = abilityFlags();
    const dialogue = dialogueAllowed ? blockEls.dialogue.value.trim() : "";
    const action = actionAllowed ? blockEls.action.value.trim() : "";
    const inner = innerAllowed ? blockEls.inner.value.trim() : "";
    if (!allowEmpty) {
      if (innerAllowed && !inner) return null;
      if (!allowInnerOnly && (dialogueAllowed || actionAllowed) && !dialogue && !action) return null;
    }
    const pkg = {};
    if (inner) pkg.inner = inner;
    if (action) pkg.action = action;
    if (dialogue) pkg.dialogue = dialogue;
    if (markers.length > 0) pkg.markers = markers;
    if (relations.length > 0) {
      const rels = [];
      for (const r of relations) {
        const name = r.name.trim();
        const impression = r.impression.trim();
        if (!r.target) return null;
        if (!name && !impression) return null; // relation 至少需要 name 或 impression
        const entry = { target: r.target };
        if (name) entry.name = name;
        if (impression) entry.impression = impression;
        rels.push(entry);
      }
      pkg.relations = rels;
    }
    return JSON.stringify(pkg);
  }

  /** 当前待发标记（只读副本；动作面板互斥判定用）。 */
  function getMarkers() {
    return [...markers];
  }

  /** 动作面板选中态联动：选中动作时禁用与 action 互斥的标记按钮（gm_request 仍可加）。 */
  function setActionSelected(selected) {
    actionSelected = selected === true;
    for (const button of conflictMarkerButtons) button.disabled = actionSelected;
    refreshChannelActions();
  }

  /** runId 变化 transient 统一 reset（pauseState 保留）。 */
  function resetTransient() {
    closeExpand();
    markers = [];
    renderMarkerChips();
    relations = [];
    renderRelations();
    if (markerFormEl) markerFormEl.textContent = "";
    if (blockEls) for (const k of Object.keys(blockEls)) blockEls[k].value = "";
    if (directiveEls) for (const k of Object.keys(directiveEls)) directiveEls[k].value = "";
    knownChars = [];
    renderRelationOptions();
    setActionSelected(false);
    refreshChannelActions();
    syncWritingUi();
    syncChipsVisibility();
  }

  /** 指令发送成功后清空对应槽位（按槽位键，同 mode 两槽互不影响）。 */
  function clearDirective(key) {
    if (directiveEls && directiveEls[key]) directiveEls[key].value = "";
    syncWritingUi();
  }

  /** 当前输入区模式（"main" | "god"；编排层 refreshSend 据此收起主发送钮）。 */
  function getMode() {
    return mode;
  }

  /** 读槽位当前文本（trim 后；编排层主发送捆绑写作指令用）。 */
  function slotValue(key) {
    return directiveEls && directiveEls[key] ? directiveEls[key].value.trim() : "";
  }

  /** 发送成功后清空三块输入、待发标记与关系记录（含主控面板写作槽）。 */
  function clearAfterSend() {
    if (blockEls) for (const k of Object.keys(blockEls)) blockEls[k].value = "";
    closeExpand();
    if (directiveEls && directiveEls.writing) directiveEls.writing.value = "";
    markers = [];
    renderMarkerChips();
    relations = [];
    renderRelations();
    if (markerFormEl) markerFormEl.textContent = "";
    syncWritingUi();
    syncChipsVisibility();
  }

  /** 输入权限闸：三块禁用/解禁，解禁时聚焦台词框（能力门控禁用的字段保持禁用）。 */
  function setEnabled(can) {
    if (!blockEls) return;
    inputDisabled = !can;
    for (const k of Object.keys(blockEls)) blockEls[k].disabled = !can;
    syncAbilitiesUi();
    if (!can) closeExpand(); // 禁用（流式在途 / 非玩家位）时收回大框
    if (can) {
      // 大框展开时保持焦点在大框内，不夺回下方输入
      if (expandedField !== null) expandTextarea?.focus?.();
      else if (!blockEls.dialogue.disabled) blockEls.dialogue.focus();
    }
  }

  /** 当前暂停选项的下发载荷（auto 勾选 = 全 false = 自动继续；camelCase 直发）。 */
  function pauseOptionsPayload() {
    return {
      everyStep: !pauseState.auto && pauseState.everyStep,
      beforeGm: !pauseState.auto && pauseState.beforeGm,
      afterGm: !pauseState.auto && pauseState.afterGm,
      afterProse: !pauseState.auto && pauseState.afterProse,
    };
  }

  /** 展开指定字段的大框（字段不可用或已禁用 = false）。 */
  function expandField(field) {
    return openExpand(field);
  }

  /** 当前展开字段键（收起 = null）。 */
  function getExpandedField() {
    return expandedField;
  }

  return {
    mount,
    getMode,
    slotValue,
    buildPayload,
    resetTransient,
    clearAfterSend,
    clearDirective,
    refreshCids,
    refreshChannelActions,
    syncAbilitiesUi,
    setEnabled,
    pauseOptionsPayload,
    getMarkers,
    setActionSelected,
    syncChipsVisibility,
    expandField,
    collapseExpand: closeExpand,
    getExpandedField,
    get topSlot() {
      return topSlot;
    },
    get extraChipsSlot() {
      return extraChipsSlot;
    },
    get extraToolsSlot() {
      return extraToolsSlot;
    },
    get actionsSlot() {
      return actionsSlot;
    },
    get popoverGroup() {
      return popoverGroup;
    },
  };
}
