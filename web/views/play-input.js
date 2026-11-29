/**
 * 游玩页输入区 view：
 * 模式页签（主控/上帝）+ 主控面板（三块结构化输入「台词/行动/内心含意图」+ 标记区
 * chips + 参数小表单（联系/记录关系）+ 关系记录区 relations 条目行：
 * 目标 CID + name/impression + 写作指令槽）
 * + 上帝面板（上帝指令槽 + 写作指令槽）+ 暂停选项行。两模式各带独立写作指令槽。
 *
 * 挂断按钮只在玩家角色树 channel 非空时可见/可用（远程通话中的 leave 标记）；
 * 普通同地点组离场不提供按钮，由 GM 结算。
 *
 * 联系表单从玩家角色树的 tools 取工具：工具下拉只列玩家角色的工具，目标候选 =
 * 选中工具 list 内的 knownChars（排除自己），mode 下拉 private/public（缺省 private）；
 * public 可再勾选本方同组同地同时钟、无频道的成员作为 publicCids（全不选 = 缺省全员），
 * 产出 {type:"contact", tool, targets, mode}（只在 public 且有勾选时带 publicCids）；
 * 玩家没有工具 / 工具 list 无可联系对象时给空态且不产出标记。
 *
 * 确认表单：mode 下拉 private/public（缺省 private），public 可勾选本方同组、同地、无频道的
 * 成员作为 publicCids，产出 {type:"confirm", mode}（public 且有勾选时带 publicCids）；
 * 拒绝 = 取消表单、不立标记。确认候选取值不比 timer——应答步 setup 已把玩家 timer 置为
 * 当前时钟，原组成员仍持原 timer，按同时钟比会把人全过滤掉。
 *
 * 唤醒表单的目标候选从 store 直接解析（与后端 wake_candidates 同口径）：同地点、
 * 后台（timer 为 null 或 > 当前时钟）、无频道、不在玩家当前组；产出 {type:"wake", target}。
 *
 * 状态所有权：本 view 持有 transient UI 态——markers 与 relations 草稿 / knownChars（CID 下拉数据源）/
 * blockEls / directiveEls / pauseState（localStorage 跨会话持久化）。reset 规则与 busy 语义见 play.js 头注。
 *
 * 竞态 2 收口（refreshCids）：调用时捕获 {runId, worldSetId}，await 后经
 * sameCharsIdentity 与当前身份比对，不符不写 knownChars（world A→B 逆序响应只接受 B）。
 *
 * 纯 ESM：el/api/身份读取/回调全部注入，不 import app.js（import 期零副作用）。
 */
import { fetchKnownChars, sameCharsIdentity } from "../async-guards.js";

const PAUSE_STORAGE_KEY = "ofair-pause-options";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(path: string) => Promise<any>} deps.api GET JSON 助手
 * @param {() => {runId: string|null, worldSetId: string}} deps.getCharsIdentity CID 数据源身份（store runId + 世界包选择器当前值）
 * @param {() => any} deps.getState 当前 store 快照（玩家角色树 tools 的唯一数据源）
 * @param {() => void} deps.onInputChange 输入/标记变化（play.js 重算发送按钮）
 * @param {() => void} [deps.onMarkersChange] 标记集合变化（play.js 重算动作面板互斥）
 * @param {() => void} deps.onEnter Enter 发送
 * @param {(mode: "god"|"writing", text: string, key: string) => void} deps.onDirective 指令发送（上帝/写作；key = 槽位唯一键；play.js 接线 directive 命令，成功清空对应槽）
 * @param {() => void} deps.onPauseChanged 暂停选项变更（play.js 下发 pause_options）
 */
export function createPlayInput({ el, api, getCharsIdentity, getState, onInputChange, onEnter, onDirective, onPauseChanged, onMarkersChange }) {
  /** 三块输入元素 {dialogue, action, inner}（mount 后非空） */
  let blockEls = null;
  /** 指令输入元素（槽位键 → input；mount 后非空；写作指令两槽 = "writing"（主控面板）与 "god_writing"（上帝面板）） */
  let directiveEls = null;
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
  /** 会话角色列表（标记 CID 下拉数据源；不含 C0 玩家自己） */
  let knownChars = [];
  /** 五选项 UI 态（auto 为展示态，不下发；其余四项映射 pause_options 消息字段） */
  let pauseState = { auto: true, everyStep: false, beforeGm: false, afterGm: false, afterProse: false };
  let pauseCheckboxes = null;

  try {
    const saved = JSON.parse(localStorage.getItem(PAUSE_STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") pauseState = { ...pauseState, ...saved };
  } catch {
    /* 损坏的本地存储回退默认（自动继续） */
  }

  function persistPause() {
    localStorage.setItem(PAUSE_STORAGE_KEY, JSON.stringify(pauseState));
  }

  // -------------------------------------------------------------------------
  // 玩家角色树读取：联系表单的工具与可达目标（末端外壳形态；缺失/空一律按空处理）
  // -------------------------------------------------------------------------

  /** 末端外壳的值（{value, tags}；缺键/非外壳 = undefined）。 */
  function terminalValue(node, key) {
    if (node === null || typeof node !== "object") return undefined;
    const terminal = node[key];
    if (terminal === null || typeof terminal !== "object") return undefined;
    return Object.hasOwn(terminal, "value") ? terminal.value : undefined;
  }

  /** CID 归一化（去掉可选的 @ 前缀，与后端同口径）。 */
  function normalizeCid(cid) {
    return cid.startsWith("@") ? cid.slice(1) : cid;
  }

  /** 玩家操控角色 CID：status.playerCid 优先，否则 isPlayer 末端；都没有 = null。 */
  function playerCidOf(state) {
    const statusCid = state?.status?.playerCid;
    if (typeof statusCid === "string" && statusCid !== "") return statusCid;
    const characters = state?.characters;
    if (characters === null || typeof characters !== "object") return null;
    for (const [cid, tree] of Object.entries(characters)) {
      if (terminalValue(tree, "isPlayer") === true) return cid;
    }
    return null;
  }

  /** 玩家角色树 tools 的可联系工具 [{name, list}]（元素 = {name, methods, list} 三末端外壳）。 */
  function playerToolsOf(state) {
    const characters = state?.characters;
    const cid = playerCidOf(state);
    if (cid === null || characters === null || typeof characters !== "object") return [];
    const tree = characters[cid];
    const tools = tree !== null && typeof tree === "object" ? tree.tools : undefined;
    if (!Array.isArray(tools)) return [];
    const result = [];
    for (const item of tools) {
      if (item === null || typeof item !== "object") continue;
      const rawName = terminalValue(item, "name");
      if (typeof rawName !== "string" || rawName.trim() === "") continue;
      const rawList = terminalValue(item, "list");
      const list = Array.isArray(rawList) ? rawList.filter((entry) => typeof entry === "string") : [];
      result.push({ name: rawName.trim(), list });
    }
    return result;
  }

  /** 玩家角色树 channel 末端值（number = 持频道；null/缺键 = 无频道）。 */
  function playerChannelOf(state) {
    const characters = state?.characters;
    const cid = playerCidOf(state);
    if (cid === null || characters === null || typeof characters !== "object") return null;
    const value = terminalValue(characters[cid], "channel");
    return typeof value === "number" ? value : null;
  }

  /** world.time 锚 → 绝对分钟（与后端 y=365d、m=30d 同口径）；缺键/非数字 = null。 */
  function worldClockOf(state) {
    const time = state?.world?.time;
    if (time === null || typeof time !== "object") return null;
    const value = (key) => terminalValue(time, key);
    const y = value("y");
    const m = value("m");
    const d = value("d");
    const h = value("h");
    const min = value("min");
    if (![y, m, d, h, min].every((part) => typeof part === "number" && Number.isFinite(part))) return null;
    return ((((y * 365 + (m - 1) * 30 + (d - 1)) * 24 + h) * 60) + min);
  }

  /**
   * 可唤醒目标（与后端 wake_candidates 同口径）：同地点、后台、无频道、不在玩家当前组。
   * group=0 是单人组：两个单人各是独立组，不按"同组"排除。
   */
  function wakeCandidatesOf(state) {
    const characters = state?.characters;
    const playerCid = playerCidOf(state);
    if (playerCid === null || characters === null || typeof characters !== "object") return [];
    const self = characters[playerCid];
    const selfLocation = self?.location;
    const locationName = terminalValue(selfLocation, "name");
    const group = terminalValue(self, "group");
    const clock = worldClockOf(state);
    if (typeof locationName !== "string" || clock === null) return [];
    return Object.entries(characters)
      .filter(([cid, tree]) => {
        if (cid === playerCid || tree === null || typeof tree !== "object") return false;
        if (terminalValue(tree.location, "name") !== locationName) return false;
        if ((terminalValue(tree, "channel") ?? null) !== null) return false;
        const timer = terminalValue(tree, "timer");
        if (!(timer === null || (typeof timer === "number" && timer > clock))) return false;
        return !(typeof group === "number" && group !== 0 && terminalValue(tree, "group") === group);
      })
      .map(([cid, tree]) => ({
        cid,
        name: typeof terminalValue(tree, "name") === "string" ? terminalValue(tree, "name") : cid,
      }))
      .sort((a, b) => a.cid.localeCompare(b.cid));
  }

  /**
   * 本方 public 扩员候选（后端 eligibleGuestCids 的本地近似；同组、同地点、无频道、非自己，
   * group=0 单人组无成员）：
   * - contact（sameTimer=true）：另要求与玩家同一 timer（邀请者侧按当前组/时钟选人）；
   * - confirm（sameTimer=false）：不比 timer——应答步 setup 已把玩家 timer 置为当前时钟，
   *   原组成员仍持原 timer，按同时钟比会把本地成员全过滤掉。
   */
  function publicMemberCandidatesOf(state, { sameTimer = true } = {}) {
    const characters = state?.characters;
    const playerCid = playerCidOf(state);
    if (playerCid === null || characters === null || typeof characters !== "object") return [];
    const self = characters[playerCid];
    if (self === null || typeof self !== "object") return [];
    const group = terminalValue(self, "group");
    const locationName = terminalValue(self.location, "name");
    const timer = terminalValue(self, "timer") ?? null;
    if (typeof group !== "number" || group === 0 || typeof locationName !== "string") return [];
    return Object.entries(characters)
      .filter(([cid, tree]) => {
        if (cid === playerCid || tree === null || typeof tree !== "object") return false;
        if (terminalValue(tree, "group") !== group) return false;
        if (terminalValue(tree.location, "name") !== locationName) return false;
        if (sameTimer && (terminalValue(tree, "timer") ?? null) !== timer) return false;
        return (terminalValue(tree, "channel") ?? null) === null;
      })
      .map(([cid, tree]) => ({
        cid,
        name: typeof terminalValue(tree, "name") === "string" ? terminalValue(tree, "name") : cid,
      }))
      .sort((a, b) => a.cid.localeCompare(b.cid));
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
   * public 时列本方候选（sameTimer 决定是否按同时钟过滤；全不选 = 缺省全员）。
   */
  function inviteModePicker({ sameTimer = true } = {}) {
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
      const candidates = publicMemberCandidatesOf(getState?.() ?? null, { sameTimer });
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

  /** 挂断按钮可见性（仅持频道角色；无频道隐藏并禁用）。 */
  function refreshChannelActions() {
    if (!leaveBtn) return;
    const hasChannel = playerChannelOf(getState?.() ?? null) !== null;
    leaveBtn.style.display = hasChannel ? "" : "none";
    leaveBtn.disabled = !hasChannel || actionSelected;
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
    // action 只能与 gm_request 共存：动作已选中时拒绝其它标记（按钮已禁用，表单入口兜底）
    if (actionSelected && m.type !== "gm_request") return;
    // 挂断只对频道持有者可用（按钮已隐藏/禁用，状态变化间隙兜底）
    if (m.type === "leave" && playerChannelOf(getState?.() ?? null) === null) return;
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

  function renderMarkerChips() {
    if (!markerChipsEl) return;
    markerChipsEl.textContent = "";
    markers.forEach((m, i) => {
      const chip = el("span", "marker-chip", markerLabel(m));
      const x = el("button", "marker-chip-x", "×");
      x.title = "移除标记";
      x.onclick = () => {
        markers.splice(i, 1);
        renderMarkerChips();
        markersChanged();
      };
      chip.appendChild(x);
      markerChipsEl.appendChild(chip);
    });
  }

  /** 关系记录条目行：目标 CID 标签 + name/impression 输入 + 删除；提交前在输入区可见。 */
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
      x.title = "移除关系记录";
      x.onclick = () => {
        relations.splice(i, 1);
        renderRelations();
        onInputChange();
      };
      row.append(name, impression, x);
      relationsEl.appendChild(row);
    });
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

  /** 联系/确认/唤醒/记录关系需要参数：在标记行展开小表单，确定后加标记/条目并收起。 */
  function openMarkerForm(kind) {
    if (!markerFormEl) return;
    markerFormEl.textContent = "";
    const close = () => {
      markerFormEl.textContent = "";
    };
    if (kind === "relation") {
      const sel = cidSelect(false);
      const ok = el("button", "act marker-btn", "添加");
      ok.onclick = () => {
        if (sel.value) {
          relations.push({ target: sel.value, name: "", impression: "" });
          renderRelations();
          onInputChange();
          close();
        }
      };
      const cancel = el("button", "act marker-btn", "取消");
      cancel.onclick = close;
      markerFormEl.append(el("span", "muted", "关系对象："), sel, ok, cancel);
    } else if (kind === "contact") {
      const state = getState?.() ?? null;
      const tools = playerToolsOf(state);
      if (tools.length === 0) {
        const cancel = el("button", "act marker-btn", "取消");
        cancel.onclick = close;
        markerFormEl.append(
          el("span", "muted contact-empty", "你没有可用的联系方式工具（角色 tools 为空），无法发起联系"),
          cancel,
        );
        return;
      }
      const playerCid = playerCidOf(state);
      const selfCids = new Set(playerCid === null ? [] : [normalizeCid(playerCid)]);
      const toolByName = new Map(tools.map((tool) => [tool.name, tool]));
      const toolSel = el("select");
      for (const tool of tools) {
        const opt = el("option", null, tool.name);
        opt.value = tool.name;
        toolSel.appendChild(opt);
      }
      toolSel.value = tools[0].name;
      const targetHost = el("span", "contact-targets");
      const modePicker = inviteModePicker();
      const ok = el("button", "act marker-btn", "添加");
      /** 当前工具下勾选的目标（knownChars 顺序） */
      const targetBoxes = [];
      const selectedTargets = () => targetBoxes.filter((box) => box.checked).map((box) => box.value);
      const syncAddState = () => {
        ok.disabled = selectedTargets().length === 0;
      };
      /** 目标候选 = 选中工具 list 内的 knownChars（排除玩家自己；工具 list 为空 = 空态） */
      const renderTargets = (tool) => {
        targetHost.textContent = "";
        targetBoxes.length = 0;
        const allowed = new Set(tool.list.map(normalizeCid));
        const candidates = knownChars.filter(
          (candidate) => allowed.has(normalizeCid(candidate.cid)) && !selfCids.has(normalizeCid(candidate.cid)),
        );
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
      // 应答步 setup 已把玩家 timer 置为当前时钟，原组成员仍是原 timer；不比 timer
      const modePicker = inviteModePicker({ sameTimer: false });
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
      const candidates = wakeCandidatesOf(getState?.() ?? null);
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
  }

  // -------------------------------------------------------------------------
  // 暂停选项（localStorage 持久化 + 变更即通知编排层下发 pause_options）。
  // 互斥：自动继续/每轮暂停各自排除其余四项/三项；GM 前·GM 后·正文后可自由组合。
  // -------------------------------------------------------------------------

  function syncPauseCheckboxes() {
    if (!pauseCheckboxes) return;
    for (const [key, box] of Object.entries(pauseCheckboxes)) box.checked = pauseState[key];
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
    syncPauseCheckboxes();
    persistPause();
    onPauseChanged();
  }

  function pauseBar() {
    const bar = el("div", "pause-bar");
    bar.appendChild(el("span", "muted", "暂停："));
    pauseCheckboxes = {};
    for (const [key, label] of [
      ["auto", "自动继续"],
      ["everyStep", "每轮暂停"],
      ["beforeGm", "GM 前"],
      ["afterGm", "GM 后"],
      ["afterProse", "正文后"],
    ]) {
      const wrap = el("label", "pause-opt");
      const box = el("input");
      box.type = "checkbox";
      box.checked = pauseState[key];
      box.onchange = () => onPauseChange(key, box.checked);
      pauseCheckboxes[key] = box;
      wrap.append(box, document.createTextNode(label));
      bar.appendChild(wrap);
    }
    return bar;
  }

  // -------------------------------------------------------------------------
  // 对外接口
  // -------------------------------------------------------------------------

  /** 构建输入区 DOM：模式页签（主控/上帝）+ 两面板 + 暂停选项行（发送/停止/继续行归编排层）。
   *  主控面板 = 三块输入（写作指令槽并入网格第四格，内心同行右列）+ 标记区 + 关系记录区；
   *  上帝面板 = 上帝指令槽（主提交）+ 写作指令槽。写作指令不能独立注入（无发送钮）——
   *  主控模式随主发送捆绑、上帝模式随上帝指令捆绑。模式切换只显隐——面板 DOM 一次性构建，
   *  各槽输入值存于元素本身，切换不丢；模式是用户视图选择，runId reset 不重置。 */
  function mount() {
    const inputArea = el("div");
    inputArea.id = "inputarea";

    // 指令槽（当轮一次性）：写作槽 = 无发送钮纯输入（不能独立注入——主控面板随主发送捆绑、
    // 上帝面板随上帝指令捆绑）；上帝槽 = 上帝面板的主提交（发送钮/Enter），发送时捆绑本面板写作槽。
    // key = 槽位唯一键（清空按槽位；两个写作槽 mode 同为 writing、槽位不同）
    directiveEls = {};
    /** 写作指令槽（无发送钮；onPrimary = 所属面板的主提交动作，Enter 触发） */
    const addWritingSlot = (host, key, note, onPrimary) => {
      const wrap = el("label", "input-block");
      const head = el("span", "input-block-label", "写作指令");
      if (note) head.appendChild(el("span", "muted input-block-note", note));
      const input = el("input");
      input.type = "text";
      input.placeholder = "对正文文风/写法的直接指令…";
      input.onkeydown = (e) => {
        if (e.key === "Enter") onPrimary();
      };
      wrap.append(head, input);
      host.appendChild(wrap);
      directiveEls[key] = input;
    };
    /** 上帝面板主提交：上帝指令 + 捆绑本面板写作指令（各按槽位键回报，成功各自清空） */
    const fireGod = () => {
      const godText = directiveEls.god.value.trim();
      if (!godText) return;
      onDirective("god", godText, "god");
      const writingText = directiveEls.god_writing.value.trim();
      if (writingText) onDirective("writing", writingText, "god_writing");
    };

    // 模式页签（主控 = 三块输入撰写决策包；上帝 = 上帝指令 + 写作指令）
    const modeTabs = el("div", "mode-tabs");
    const panelMain = el("div", "input-mode-panel");
    const panelGod = el("div", "input-mode-panel");
    panelGod.style.display = "none";
    for (const [m, label] of [["main", "主控"], ["god", "上帝"]]) {
      const b = el("button", "act", label);
      b.dataset.mode = m;
      b.classList.toggle("active", m === mode);
      b.onclick = () => {
        mode = m;
        for (const t of modeTabs.querySelectorAll("button")) t.classList.toggle("active", t.dataset.mode === m);
        panelMain.style.display = m === "main" ? "" : "none";
        panelGod.style.display = m === "god" ? "" : "none";
        onInputChange(); // 编排层 refreshSend：上帝模式无主决策包可发，主发送钮收起
      };
      modeTabs.appendChild(b);
    }
    inputArea.appendChild(modeTabs);

    // 主控面板 · 三块：台词（可空）/ 行动（可空）/ 内心含意图（必填）；台词与行动至少填一个
    const blocks = el("div", "input-blocks");
    blockEls = {};
    const addBlock = (key, label, placeholder, note) => {
      const wrap = el("label", "input-block");
      const head = el("span", "input-block-label", label);
      if (note) head.appendChild(el("span", "muted input-block-note", note));
      const input = el("input");
      input.type = "text";
      input.placeholder = placeholder;
      input.oninput = onInputChange;
      input.onkeydown = (e) => {
        if (e.key === "Enter") onEnter();
      };
      wrap.append(head, input);
      blocks.appendChild(wrap);
      blockEls[key] = input;
    };
    addBlock("dialogue", "台词（可空）", "说出的话…");
    addBlock("action", "行动（可空）", "做的事…", "台词与行动至少填一个");
    addBlock("inner", "内心", "内心想法与意图（必填）", "GM 可见，正文作情绪参考");
    // 写作指令槽 = 三块网格第四格（内心同行右列）：无发送钮，随主发送捆绑注入
    addWritingSlot(blocks, "writing", "仅正文可见，随主发送注入", () => onEnter());
    panelMain.appendChild(blocks);

    // 主控面板 · 标记区：chips（可移除）+ 标记按钮；挂断仅频道持有者可见，联系展开参数小表单
    const markerBar = el("div", "marker-bar");
    const markerBtns = el("span", "marker-btns");
    for (const [type, label] of [["gm_request", "GM 请求"], ["confirm", "确认…"]]) {
      const b = el("button", "act marker-btn", label);
      b.onclick = () => (type === "confirm" ? openMarkerForm("confirm") : addMarker({ type }));
      markerBtns.appendChild(b);
      if (type !== "gm_request") conflictMarkerButtons.push(b);
    }
    leaveBtn = el("button", "act marker-btn", "挂断");
    leaveBtn.onclick = () => addMarker({ type: "leave" });
    conflictMarkerButtons.push(leaveBtn);
    const contactBtn = el("button", "act marker-btn", "联系…");
    contactBtn.onclick = () => openMarkerForm("contact");
    conflictMarkerButtons.push(contactBtn);
    const wakeBtn = el("button", "act marker-btn", "唤醒…");
    wakeBtn.onclick = () => openMarkerForm("wake");
    conflictMarkerButtons.push(wakeBtn);
    const relationBtn = el("button", "act marker-btn", "记录关系…");
    relationBtn.onclick = () => openMarkerForm("relation");
    markerBtns.append(leaveBtn, contactBtn, wakeBtn, relationBtn);
    markerChipsEl = el("span", "marker-chips");
    markerFormEl = el("span", "marker-form");
    markerBar.append(markerBtns, markerChipsEl, markerFormEl);
    panelMain.appendChild(markerBar);
    refreshChannelActions(); // 初始可见性（挂断 = 仅持频道时显示）

    // 主控面板 · 关系记录区：已添加的 relations 条目行（目标 + name/impression + 删除）
    relationsEl = el("div", "relations-bar");
    panelMain.appendChild(relationsEl);
    inputArea.appendChild(panelMain);

    // 上帝面板：上帝指令槽（主提交，带发送钮）+ 写作指令槽（无钮，随上帝指令捆绑）
    {
      const wrap = el("label", "input-block");
      const head = el("span", "input-block-label", "上帝指令");
      head.appendChild(el("span", "muted input-block-note", "仅 GM 可见，本轮有效"));
      const row = el("div", "directive-row");
      const input = el("input");
      input.type = "text";
      input.placeholder = "对世界/剧情的直接指令…";
      const btn = el("button", "act marker-btn", "发送");
      btn.onclick = fireGod;
      input.onkeydown = (e) => {
        if (e.key === "Enter") fireGod();
      };
      row.append(input, btn);
      wrap.append(head, row);
      panelGod.appendChild(wrap);
      directiveEls["god"] = input;
    }
    addWritingSlot(panelGod, "god_writing", "仅正文可见，随上帝指令注入", () => fireGod());
    inputArea.appendChild(panelGod);

    inputArea.appendChild(pauseBar());
    return inputArea;
  }

  /** 三块输入 + 标记 + 关系记录 → DecisionPackage JSON（内心必填；台词与行动至少其一；
   *  relations 条目 name/impression 至少其一；不合法返回 null）。 */
  function buildPayload() {
    if (blockEls === null) return null;
    const dialogue = blockEls.dialogue.value.trim();
    const action = blockEls.action.value.trim();
    const inner = blockEls.inner.value.trim();
    if (!inner) return null;
    if (!dialogue && !action) return null;
    const pkg = { inner };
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

  /** runId 变化 transient 统一 reset（规则表见 play.js 头注；pauseState 保留）。 */
  function resetTransient() {
    markers = [];
    renderMarkerChips();
    relations = [];
    renderRelations();
    if (markerFormEl) markerFormEl.textContent = "";
    if (blockEls) for (const k of Object.keys(blockEls)) blockEls[k].value = "";
    if (directiveEls) for (const k of Object.keys(directiveEls)) directiveEls[k].value = "";
    knownChars = [];
    setActionSelected(false);
    refreshChannelActions();
  }

  /** 指令发送成功后清空对应槽位（编排层在 command_result 后调用；按槽位键，同 mode 两槽互不影响）。 */
  function clearDirective(key) {
    if (directiveEls && directiveEls[key]) directiveEls[key].value = "";
  }

  /** 当前输入区模式（"main" | "god"；编排层 refreshSend 据此收起主发送钮）。 */
  function getMode() {
    return mode;
  }

  /** 读槽位当前文本（trim 后；编排层主发送捆绑写作指令用）。 */
  function slotValue(key) {
    return directiveEls && directiveEls[key] ? directiveEls[key].value.trim() : "";
  }

  /** 发送成功后清空三块输入、待发标记与关系记录（含主控面板写作槽——已随主发送捆绑注入）。 */
  function clearAfterSend() {
    if (blockEls) for (const k of Object.keys(blockEls)) blockEls[k].value = "";
    if (directiveEls && directiveEls.writing) directiveEls.writing.value = "";
    markers = [];
    renderMarkerChips();
    relations = [];
    renderRelations();
    if (markerFormEl) markerFormEl.textContent = "";
  }

  /** 输入权限闸（busy 语义见 play.js 头注）：三块禁用/解禁，解禁时聚焦台词框。 */
  function setEnabled(can) {
    if (!blockEls) return;
    for (const k of Object.keys(blockEls)) blockEls[k].disabled = !can;
    if (can) blockEls.dialogue.focus();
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

  return { mount, getMode, slotValue, buildPayload, resetTransient, clearAfterSend, clearDirective, refreshCids, refreshChannelActions, setEnabled, pauseOptionsPayload, getMarkers, setActionSelected };
}
