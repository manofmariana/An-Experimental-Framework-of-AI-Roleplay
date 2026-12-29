/**
 * 会话页：满高主从工作台（左存档列表 / 右存档详情）。
 *
 * 左栏按 worldSetId 分组（`<details open>`，组头带存档数与快捷新建），每条存档卡展示
 * 「进行中 / 原生 / 已修改（含改动域）/ 原包缺失」四类徽记，支持行内重命名与删除。
 * 进行中的会话**允许删除**：删除前弹出醒目二次确认，若 LLM 在途由服务端 409
 * SESSION_BUSY 原位提示「LLM 运行中，请先停止生成再删除」。
 *
 * 右栏沿用既有的竞态收口：详情请求 AbortController + 模块级 epoch 守卫，
 * 快速切换 A/B 时晚到响应不得写入 B；四个详情视图（概览/归档/缓存/快照）由
 * 分段控件切换，缓存表用纯 el 构建。
 *
 * 依赖由应用壳注入（el / api / navigate / sendSessionCommand / setTopbarSlot /
 * mountModal），import 期零副作用；文本一律经 textContent 写入，不使用 alert / confirm。
 */
import { createEpochGuard, fetchRunDetail, loadSessionThenNavigate } from "../async-guards.js";
import {
  createBadge,
  createButton,
  createEmptyState,
  createErrorState,
  createInput,
  createLoadingState,
  createModal,
  createSegmented,
  createSplitter,
} from "../ui/index.js";
import { formatSessionTime, openNewSessionModal, packStatusMeta } from "./home.js";

/** 详情容器请求 epoch（模块级）：快速点击 A/B 时，A 的晚到响应不得写入 B 的容器。 */
const detailGuard = createEpochGuard();
/** 详情请求 AbortController（只停无用工作；最终正确性靠 epoch 核验）。 */
let detailAbort = null;

/** 两位补零（时刻展示）。 */
const pad2 = (value) => String(value).padStart(2, "0");

/** 历法分量名可作后缀的单位（拼出「1年2月3日」这类紧凑文本）。 */
const CALENDAR_UNIT_NAMES = new Set(["年", "月", "日", "号", "天", "周", "季", "刻", "时", "小时", "分", "分钟", "秒"]);

/** 日内时刻单位：与日期单位之间空一格，避免「3日9时」黏连。 */
const CALENDAR_CLOCK_UNIT_NAMES = new Set(["时", "小时", "分", "分钟", "秒"]);

/** 变量末端读取：外壳 {value} 取 value，裸值原样。 */
function terminalValueOf(node) {
  if (node === null || typeof node !== "object") return node;
  return Object.hasOwn(node, "value") ? node.value : undefined;
}

/** 单套历法 → 单行文本：优先 format，否则按 T[] 分量拼装（空串 = 无可用文本）。 */
function calendarTimeText(calendar) {
  if (calendar === null || typeof calendar !== "object") return "";
  const format = terminalValueOf(calendar.format);
  if (typeof format === "string" && format !== "") return format;
  const parts = Array.isArray(calendar.T) ? calendar.T : [];
  const pieces = [];
  let suffixOnly = true;
  let clockStarted = false;
  for (const part of parts) {
    if (part === null || typeof part !== "object") continue;
    const name = terminalValueOf(part.name);
    const value = terminalValueOf(part.text ?? part.value);
    if (typeof name !== "string" || name === "" || value === undefined || value === null) continue;
    if (CALENDAR_UNIT_NAMES.has(name)) {
      const clockUnit = CALENDAR_CLOCK_UNIT_NAMES.has(name);
      const lead = clockUnit && !clockStarted && pieces.length > 0 ? " " : "";
      if (clockUnit) clockStarted = true;
      pieces.push(`${lead}${String(value)}${name}`);
    } else {
      suffixOnly = false;
      pieces.push(`${name}: ${String(value)}`);
    }
  }
  if (pieces.length === 0) return "";
  return suffixOnly
    ? pieces.join("")
    : pieces
        .map((piece) => piece.trim())
        .filter((piece) => piece !== "")
        .join(" ");
}

/** 详情视图定义（分段控件选项，顺序即展示顺序）。 */
const DETAIL_VIEWS = Object.freeze([
  Object.freeze({ value: "overview", label: "概览与时间线" }),
  Object.freeze({ value: "archive", label: "归档步骤" }),
  Object.freeze({ value: "stats", label: "缓存统计" }),
  Object.freeze({ value: "snapshot", label: "状态快照" }),
]);

/**
 * 按世界包分组（纯函数）：worlds 顺序优先，列表中出现的其他包（含原包缺失）
 * 依次排在后面；只返回确实有存档的组。
 * @param {any[]} runs
 * @param {string[]} worlds
 * @returns {Array<{worldSetId: string, runs: any[]}>}
 */
export function groupRunsByWorldSet(runs, worlds = []) {
  const groups = new Map();
  for (const run of Array.isArray(runs) ? runs : []) {
    const setId =
      typeof run?.worldSetId === "string" && run.worldSetId !== "" ? run.worldSetId : "（未知世界包）";
    if (!groups.has(setId)) groups.set(setId, []);
    groups.get(setId).push(run);
  }
  const declared = Array.isArray(worlds) ? worlds.filter((id) => typeof id === "string") : [];
  const ordered = [
    ...declared.filter((id) => groups.has(id)),
    ...[...groups.keys()].filter((id) => !declared.includes(id)),
  ];
  return ordered.map((worldSetId) => ({ worldSetId, runs: groups.get(worldSetId) ?? [] }));
}

/** 搜索过滤（别名 / ID / 世界包名，大小写不敏感）。 */
export function matchesSessionQuery(run, query) {
  const keyword = String(query ?? "").trim().toLowerCase();
  if (keyword === "") return true;
  return [run?.alias, run?.id, run?.worldSetId]
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase()
    .includes(keyword);
}

/**
 * 渲染会话页。
 * @param {any} root 页面宿主（app.js 传入的 .page-host）
 * @param {{el: Function, api: Function, navigate: Function, sendSessionCommand?: Function,
 *          setTopbarSlot?: Function, mountModal?: Function, storage?: object | null, doc?: any}} deps
 */
export async function renderSessions(root, deps = {}) {
  const { el, api } = deps;
  const navigate = typeof deps.navigate === "function" ? deps.navigate : () => {};
  const setTopbarSlot = typeof deps.setTopbarSlot === "function" ? deps.setTopbarSlot : () => {};
  const sendSessionCommand = deps.sendSessionCommand;
  const mountModal =
    typeof deps.mountModal === "function"
      ? deps.mountModal
      : (node) => globalThis.document?.body?.appendChild?.(node);

  root.id = "sessions";
  root.classList.add("sessions-page");

  /** 页面内 UI 态（服务端数据在每次 reload 时整体替换）。 */
  const state = {
    runs: [],
    active: null,
    worlds: [],
    query: "",
    selectedId: null,
    renamingId: null,
    errors: new Map(),
  };

  // ---- 顶栏：左 = 存档与包统计，右 = 新建 / 刷新 ----
  const summaryEl = el("span", "sessions-topbar-summary", "会话");
  setTopbarSlot({
    left: summaryEl,
    right: [
      createButton({
        el,
        label: "新建会话",
        variant: "primary",
        size: "sm",
        onClick: () => openNew(),
      }),
      createButton({
        el,
        label: "刷新",
        variant: "ghost",
        size: "sm",
        onClick: () => void reload(),
      }),
    ],
  });

  // ---- 主从两栏骨架 ----
  const workbench = el("div", "sessions-workbench");
  const listPane = el("section", "sessions-list-pane");
  listPane.setAttribute("aria-label", "存档列表");

  const listHead = el("div", "sessions-list-head");
  listHead.append(
    el("div", "sessions-list-title", "存档"),
    createInput({
      el,
      type: "search",
      placeholder: "搜索别名 / ID / 世界包",
      ariaLabel: "搜索存档",
      onInput: (value) => {
        state.query = value;
        renderList();
      },
    }),
  );

  const groupsHost = el("div", "sessions-groups");
  listPane.append(listHead, groupsHost);

  let listWidth = 340;
  const splitter = createSplitter({
    el,
    axis: "horizontal",
    direction: 1,
    min: 240,
    max: 520,
    defaultSize: 340,
    storageKey: "ofair.sessionsListWidth",
    ariaLabel: "调整存档列表宽度",
    doc: deps.doc,
    storage: deps.storage,
    getSize: () => listWidth,
    setSize: (size) => {
      listWidth = Number.isFinite(size) ? size : 340;
      root.style?.setProperty?.("--sessions-list-width", `${listWidth}px`);
    },
  });
  splitter.root.classList.add("sessions-splitter");
  root.style?.setProperty?.("--sessions-list-width", `${listWidth}px`);

  const detailPane = el("section", "sessions-detail-pane");
  detailPane.setAttribute("aria-label", "存档详情");

  workbench.append(listPane, splitter.root, detailPane);
  root.appendChild(workbench);
  renderDetailPlaceholder();

  // -------------------------------------------------------------------------
  // 顶栏统计 / 列表
  // -------------------------------------------------------------------------
  function renderSummary() {
    const packIds = new Set(state.runs.map((run) => run?.worldSetId).filter((id) => typeof id === "string"));
    summaryEl.textContent = `共 ${state.runs.length} 个存档 · ${packIds.size} 个世界包`;
  }

  function renderList() {
    groupsHost.textContent = "";
    if (state.errors.has("list")) {
      const error = state.errors.get("list");
      groupsHost.appendChild(
        createErrorState({
          el,
          title: "存档列表加载失败",
          message: error?.message ?? String(error),
          code: error?.code,
          onRetry: () => void reload(),
        }),
      );
      return;
    }
    if (state.runs.length === 0) {
      groupsHost.appendChild(
        createEmptyState({ el, title: "还没有存档", description: "新建会话后，存档会按世界包分组出现在这里。" }),
      );
      return;
    }

    const groups = groupRunsByWorldSet(state.runs, state.worlds)
      .map((group) => ({ ...group, runs: group.runs.filter((run) => matchesSessionQuery(run, state.query)) }))
      .filter((group) => group.runs.length > 0);

    if (groups.length === 0) {
      groupsHost.appendChild(
        createEmptyState({ el, title: "没有匹配的存档", description: `没有找到与「${state.query}」相关的存档。` }),
      );
      return;
    }

    for (const group of groups) groupsHost.appendChild(renderGroup(group));
  }

  function renderGroup(group) {
    const details = el("details", "sessions-group");
    details.open = true;
    details.setAttribute("data-world-set", group.worldSetId);

    const summary = el("summary", "sessions-group-head");
    const countBadge = createBadge({ el, text: `${group.runs.length}`, tone: "neutral" });
    countBadge.root.classList.add("sessions-group-count");
    const addButton = createButton({
      el,
      label: "+ 新建",
      variant: "ghost",
      size: "sm",
      title: `在 ${group.worldSetId} 新建会话`,
      onClick: (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        openNew(group.worldSetId);
      },
    });
    summary.append(el("span", "sessions-group-name", group.worldSetId), countBadge.root, addButton);
    details.appendChild(summary);

    const body = el("div", "sessions-group-body");
    for (const run of group.runs) body.appendChild(renderCard(run));
    details.appendChild(body);
    return details;
  }

  function renderCard(run) {
    const runId = String(run?.id ?? "");
    const isActive = runId !== "" && runId === state.active;
    const isSelected = runId !== "" && runId === state.selectedId;
    const classes = ["session-card"];
    if (isSelected) classes.push("is-selected");
    if (isActive) classes.push("is-active");

    const card = el("article", classes.join(" "));
    card.setAttribute("data-run-id", runId);
    card.onclick = () => void selectRun(runId);

    const alias = typeof run?.alias === "string" && run.alias !== "" ? run.alias : runId;

    // 行内重命名：只替换标题行，其余徽记与动作保持
    if (state.renamingId === runId) {
      const renameRow = el("div", "session-rename");
      const input = createInput({
        el,
        type: "text",
        value: typeof run?.alias === "string" ? run.alias : "",
        placeholder: runId,
        ariaLabel: "存档别名",
      });
      input.onkeydown = (event) => {
        if (event?.isComposing || event?.keyCode === 229) return;
        if (event?.key === "Enter") {
          event.preventDefault?.();
          void submitRename(runId, input.value);
        } else if (event?.key === "Escape") {
          event.preventDefault?.();
          cancelRename();
        }
      };
      renameRow.append(
        input,
        createButton({
          el,
          label: "保存",
          variant: "primary",
          size: "sm",
          onClick: (event) => {
            event?.stopPropagation?.();
            void submitRename(runId, input.value);
          },
        }),
        createButton({
          el,
          label: "取消",
          variant: "ghost",
          size: "sm",
          onClick: (event) => {
            event?.stopPropagation?.();
            cancelRename();
          },
        }),
      );
      card.appendChild(renameRow);
      input.focus?.();
    } else {
      const head = el("div", "session-card-head");
      head.append(
        el("span", "session-card-name", alias),
        el("span", "session-card-time", formatSessionTime(run?.mtimeMs)),
      );
      card.appendChild(head);
    }

    const badges = el("div", "session-card-badges");
    if (isActive) badges.appendChild(createBadge({ el, text: "进行中", tone: "accent" }).root);
    const pack = packStatusMeta(run);
    const packBadge = createBadge({ el, text: pack.text, tone: pack.tone });
    if (pack.title !== "") packBadge.root.title = pack.title;
    packBadge.root.setAttribute("data-pack-status", String(run?.packStatus ?? "unknown"));
    badges.appendChild(packBadge.root);
    if (pack.domains.length > 0) {
      badges.appendChild(el("span", "session-card-domains", pack.domains.join(" · ")));
    }
    card.appendChild(badges);

    const actions = el("div", "session-card-actions");
    const runError = state.errors.get(runId);
    actions.append(
      createButton({
        el,
        label: "读取",
        variant: "secondary",
        size: "sm",
        onClick: (event) => {
          event?.stopPropagation?.();
          void readRun(runId);
        },
      }),
      createButton({
        el,
        label: "重命名",
        variant: "ghost",
        size: "sm",
        onClick: (event) => {
          event?.stopPropagation?.();
          state.renamingId = runId;
          renderList();
        },
      }),
      createButton({
        el,
        label: "删除",
        variant: "danger",
        size: "sm",
        title: isActive ? "进行中的会话也可以删除（需二次确认）" : "删除该存档",
        onClick: (event) => {
          event?.stopPropagation?.();
          openDeleteModal(run);
        },
      }),
    );
    card.appendChild(actions);

    if (typeof runError === "string" && runError !== "") {
      card.appendChild(el("div", "line-error session-card-error", runError));
    }
    return card;
  }

  function cancelRename() {
    state.renamingId = null;
    renderList();
  }

  async function submitRename(runId, value) {
    const alias = String(value ?? "").trim() || runId;
    try {
      await api(`/api/sessions/${encodeURIComponent(runId)}/rename`, "POST", { alias });
      state.renamingId = null;
      state.errors.delete(runId);
      await reload();
    } catch (err) {
      state.renamingId = null;
      state.errors.set(runId, `重命名失败：${err?.message ?? String(err)}`);
      renderList();
    }
  }

  async function readRun(runId) {
    try {
      await loadSessionThenNavigate({ sendCommand: sendSessionCommand, navigate }, runId);
    } catch (err) {
      state.errors.set(runId, `读取失败：${err?.message ?? String(err)}`);
      renderList();
    }
  }

  // -------------------------------------------------------------------------
  // 删除（进行中会话亦允许；弹出醒目二次确认）
  // -------------------------------------------------------------------------
  function openDeleteModal(run) {
    const runId = String(run?.id ?? "");
    const alias = typeof run?.alias === "string" && run.alias !== "" ? run.alias : runId;
    const isActive = runId === state.active;
    let pending = false;

    const body = el("div", "sessions-delete");
    if (isActive) {
      body.appendChild(
        el("div", "sessions-delete-warning", "该存档正在进行中，删除后将退出当前会话且不可恢复。"),
      );
    }
    body.appendChild(el("p", "sessions-delete-text", `确定删除存档「${alias}」？此操作不可恢复。`));
    const errorLine = el("div", "line-error sessions-delete-error");
    errorLine.hidden = true;
    body.appendChild(errorLine);

    const cancelButton = createButton({
      el,
      label: "取消",
      variant: "ghost",
      size: "sm",
      onClick: () => modal.close(),
    });
    const confirmButton = createButton({
      el,
      label: "删除",
      variant: "danger",
      size: "sm",
      onClick: () => void submit(),
    });

    const modal = createModal({
      el,
      title: "删除存档",
      body,
      footer: [cancelButton, confirmButton],
      size: "sm",
      doc: deps.doc,
    });
    mountModal(modal.overlay);

    async function submit() {
      if (pending) return;
      pending = true;
      errorLine.hidden = true;
      confirmButton.disabled = true;
      try {
        await api(`/api/sessions/${encodeURIComponent(runId)}`, "DELETE");
        modal.close();
        if (state.selectedId === runId) {
          state.selectedId = null;
          renderDetailPlaceholder();
        }
        if (state.renamingId === runId) state.renamingId = null;
        await reload();
      } catch (err) {
        errorLine.textContent =
          err?.code === "SESSION_BUSY"
            ? "LLM 运行中，请先停止生成再删除"
            : `删除失败：${err?.message ?? String(err)}`;
        errorLine.hidden = false;
      } finally {
        pending = false;
        confirmButton.disabled = false;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 详情：未选中引导 + 四视图
  // -------------------------------------------------------------------------
  function renderDetailPlaceholder() {
    detailPane.textContent = "";
    detailPane.appendChild(
      createEmptyState({
        el,
        title: "选择一个存档",
        description: "从左侧按世界包分组的列表里选择存档，这里会显示回放、归档、缓存与状态快照。",
      }),
    );
  }

  async function selectRun(runId) {
    state.selectedId = runId;
    renderList();

    const token = detailGuard.begin();
    detailAbort?.abort(); // 停掉上一请求的剩余 IO（正确性由 epoch 保证）
    const controller = new AbortController();
    detailAbort = controller;
    const apiWithSignal = (path) => api(path, "GET", undefined, { signal: controller.signal });
    const run = state.runs.find((item) => item?.id === runId);

    detailPane.textContent = "";
    detailPane.appendChild(createLoadingState({ el, text: "正在读取存档…" }));

    let data;
    try {
      data = await fetchRunDetail(apiWithSignal, runId);
    } catch (err) {
      if (!detailGuard.isCurrent(token)) return; // 已被更新的点击接管（含 abort），弃写
      const message =
        err?.code === "LEGACY_RUN_UNSUPPORTED"
          ? "旧版存档不可回放（存档格式过旧，不迁移；请新建会话）"
          : `回放加载失败：${err?.message ?? String(err)}`;
      detailPane.textContent = "";
      detailPane.appendChild(
        createErrorState({
          el,
          title: "存档详情加载失败",
          message,
          code: err?.code,
        }),
      );
      return;
    }
    if (!detailGuard.isCurrent(token)) return; // A 晚到：B 已接管容器，弃写
    renderDetail(runId, run, data);
  }

  function renderDetail(runId, run, data) {
    detailPane.textContent = "";

    const head = el("div", "sessions-detail-head");
    const title = el("h2", "sessions-detail-title");
    title.textContent = typeof run?.alias === "string" && run.alias !== "" ? run.alias : runId;
    const sub = el("div", "sessions-detail-sub");
    sub.textContent = `${runId} · ${typeof run?.worldSetId === "string" ? run.worldSetId : "未知世界包"}`;
    head.append(title, sub);

    const toolbar = el("div", "sessions-detail-toolbar");
    const body = el("div", "sessions-detail-body");
    let view = "overview";
    const segmented = createSegmented({
      el,
      items: DETAIL_VIEWS.map((item) => ({ value: item.value, label: item.label })),
      value: view,
      size: "sm",
      ariaLabel: "详情视图",
      onChange: (next) => {
        view = next;
        paint();
      },
    });
    toolbar.appendChild(segmented.root);

    detailPane.append(head, toolbar, body);

    const pack = packStatusMeta(run);
    const pipeline = data.pipeline ?? {};
    const world = data.world ?? {};
    const events = Array.isArray(data.events) ? data.events : [];
    const archive = Array.isArray(data.archive) ? data.archive : [];
    const stats = Array.isArray(data.stats) ? data.stats : [];

    function worldTimeText() {
      const calendars = Array.isArray(world.calendars) ? world.calendars : [];
      const calendarText = calendarTimeText(calendars[0]);
      if (calendarText !== "") return calendarText;

      const time = world.time !== null && typeof world.time === "object" ? world.time : {};
      const y = terminalValueOf(time.y);
      const m = terminalValueOf(time.m);
      const d = terminalValueOf(time.d);
      const h = terminalValueOf(time.h);
      const min = terminalValueOf(time.min);
      if ([y, m, d, h, min].every((part) => Number.isFinite(part))) {
        return `${y}年${m}月${d}日 ${pad2(h)}:${pad2(min)}`;
      }

      const clock = terminalValueOf(time.clock);
      if (typeof clock === "number" && Number.isFinite(clock) && clock >= 0) {
        const total = Math.floor(clock);
        const day = Math.floor(total / 1440) + 1;
        const hour = Math.floor((total % 1440) / 60);
        return `第 ${day} 天 ${pad2(hour)}:${pad2(total % 60)}（${total} 分钟）`;
      }
      return "—";
    }

    function paintOverview() {
      const info = el("div", "sessions-overview");
      info.append(
        el("div", "sessions-overview-line", `世界时间：${worldTimeText()}`),
        el(
          "div",
          "sessions-overview-line",
          `流水线：seq ${pipeline.seq ?? 0} · phase ${pipeline.phase ?? "—"}`,
        ),
        el(
          "div",
          "sessions-overview-line",
          `所属世界包：${typeof run?.worldSetId === "string" ? run.worldSetId : "未知世界包"}${
            pack.domains.length > 0 ? ` · 改动域：${pack.domains.join(" · ")}` : ""
          }`,
        ),
      );
      body.appendChild(info);

      body.appendChild(el("h3", "sessions-section-title", `事件时间线（${events.length}）`));
      if (events.length === 0) {
        body.appendChild(createEmptyState({ el, title: "还没有事件" }));
        return;
      }
      const timeline = el("div", "sessions-timeline");
      for (const event of events) {
        const row = el("div", "sessions-timeline-row");
        row.append(
          el("span", "sessions-timeline-seq", `#${event?.seq?.value ?? "?"}`),
          el("span", "sessions-timeline-tag", `[${event?.id?.value ?? "?"}]`),
          el("span", "sessions-timeline-text", String(event?.content?.value ?? "")),
        );
        timeline.appendChild(row);
      }
      body.appendChild(timeline);
    }

    function paintArchive() {
      body.appendChild(el("h3", "sessions-section-title", `归档步骤（${archive.length}）`));
      if (archive.length === 0) {
        body.appendChild(createEmptyState({ el, title: "还没有归档步骤" }));
        return;
      }
      const list = el("div", "sessions-archive");
      for (const entry of archive) {
        const row = el("div", "sessions-archive-row");
        row.append(
          el("span", "sessions-archive-seq", `seq ${entry?.seq ?? "?"}`),
          el("span", "sessions-archive-kind", String(entry?.kind ?? "—")),
        );
        if (entry?.edited === true) {
          const edited = createBadge({ el, text: "已编辑", tone: "warning" });
          edited.root.classList.add("sessions-archive-edited");
          row.appendChild(edited.root);
        }
        list.appendChild(row);
      }
      body.appendChild(list);
    }

    function paintStats() {
      body.appendChild(el("h3", "sessions-section-title", `缓存统计（${stats.length} 次调用）`));
      if (stats.length === 0) {
        body.appendChild(createEmptyState({ el, title: "还没有缓存统计" }));
        return;
      }
      const table = el("table", "of-table sessions-stats-table");
      const thead = el("thead");
      const headRow = el("tr");
      for (const label of ["轮", "agent", "hit", "miss", "命中率", "output"]) {
        headRow.appendChild(el("th", null, label));
      }
      thead.appendChild(headRow);

      const tbody = el("tbody");      for (const entry of stats) {
        const hit = Number(entry?.hit) || 0;
        const miss = Number(entry?.miss) || 0;
        const total = hit + miss;
        const ratio = total > 0 ? `${((hit / total) * 100).toFixed(1)}%` : "—";
        const row = el("tr");
        for (const value of [entry?.turn, entry?.agent, entry?.hit, entry?.miss, ratio, entry?.output]) {
          row.appendChild(el("td", null, value === undefined || value === null ? "" : String(value)));
        }
        tbody.appendChild(row);
      }
      table.append(thead, tbody);
      const wrap = el("div", "of-table-wrap sessions-stats-wrap");
      wrap.appendChild(table);
      body.appendChild(wrap);
    }

    function paintSnapshot() {
      const sections = [
        { key: "world", label: "world（世界树）", value: world },
        { key: "pipeline", label: "pipeline（流水线）", value: pipeline },
        { key: "characters", label: "characters（角色实例）", value: data.characters ?? {} },
      ];
      for (const section of sections) {
        const details = el("details", "sessions-snapshot");
        details.setAttribute("data-snapshot", section.key);
        details.appendChild(el("summary", "sessions-snapshot-summary", section.label));
        let text = "";
        try {
          text = JSON.stringify(section.value, null, 2);
        } catch {
          text = "（无法序列化）";
        }
        details.appendChild(el("pre", "sessions-snapshot-json", text));
        body.appendChild(details);
      }
    }

    function paint() {
      body.textContent = "";
      if (view === "archive") paintArchive();
      else if (view === "stats") paintStats();
      else if (view === "snapshot") paintSnapshot();
      else paintOverview();
    }

    paint();
  }

  // -------------------------------------------------------------------------
  // 数据装载
  // -------------------------------------------------------------------------
  function openNew(setId) {
    openNewSessionModal({
      el,
      api,
      sendCommand: sendSessionCommand,
      navigate,
      mountModal,
      worldSets: state.worlds,
      initialSetId: typeof setId === "string" ? setId : "",
      doc: deps.doc,
    });
  }

  async function reload() {
    let sessionsData = null;
    try {
      sessionsData = await api("/api/sessions");
      state.errors.delete("list");
    } catch (err) {
      state.errors.set("list", err);
    }

    if (sessionsData !== null && typeof sessionsData === "object") {
      state.runs = Array.isArray(sessionsData.runs) ? sessionsData.runs : [];
      state.active = typeof sessionsData.active === "string" ? sessionsData.active : null;
    } else if (!state.errors.has("list")) {
      state.runs = [];
      state.active = null;
    }

    if (state.selectedId !== null && !state.runs.some((run) => run?.id === state.selectedId)) {
      state.selectedId = null;
      renderDetailPlaceholder();
    }
    renderSummary();
    renderList();
  }

  // 世界包列表（分组顺序与新建弹窗共用；失败只影响分组排序与开局选择，不阻断列表）
  try {
    const worldsData = await api("/api/worlds");
    state.worlds = Array.isArray(worldsData?.sets)
      ? worldsData.sets.filter((id) => typeof id === "string" && id !== "")
      : [];
  } catch {
    state.worlds = [];
  }

  await reload();
}
