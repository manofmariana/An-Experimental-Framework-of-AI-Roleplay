/**
 * 主页（默认首屏）：把「继续游玩 / 开始新会话」摆在第一屏，并把世界包、最近存档与
 * 角色 / GM / 正文 / 技能四个功能模块的模型分配一并摊开。
 *
 * 依赖全部由应用壳注入（el / api / navigate / setTopbarSlot / sendSessionCommand /
 * getSessionState / mountModal），import 期零副作用——测试可用 fake 依赖直接驱动本页。
 *
 * 数据面四块各自独立降级：世界包、存档、配置任一请求失败只让对应卡片显示错误态，
 * 其余卡片照常渲染，不整页崩。文本一律经 textContent 写入，不使用 alert / confirm。
 *
 * 同时导出三个跨页纯逻辑与「新建会话」弹窗：会话页复用同一分组徽记口径与开局入口，
 * 避免两页各自维护一份世界包选择逻辑。
 */
import { loadSessionThenNavigate } from "../async-guards.js";
import { saveSelectedWorldSet } from "../resource-context.js";
import {
  createBadge,
  createButton,
  createCard,
  createEmptyState,
  createErrorState,
  createIcon,
  createLoadingState,
  createModal,
  createSelect,
} from "../ui/index.js";
import { openingPreviewText } from "../views/openings-model.js";
import { createCreationHost } from "../views/creation-host.js";

/** 下拉框里「显式不使用开场白」的哨兵值（映射为 openingId: null）。 */
const NONE_OPENING_VALUE = "__none__";

/** 四个功能模块的展示口径（顺序即模型分配概览卡顺序）。 */
export const HOME_AGENTS = Object.freeze([
  Object.freeze({ kind: "character", label: "角色" }),
  Object.freeze({ kind: "gm", label: "GM" }),
  Object.freeze({ kind: "prose", label: "正文" }),
  Object.freeze({ kind: "skill", label: "通用生成" }),
]);

/** 存档相对世界包的三态展示口径：文案 + 徽章色调。 */
export const PACK_STATUS_VIEW = Object.freeze({
  native: Object.freeze({ text: "原生", tone: "success" }),
  modified: Object.freeze({ text: "已修改", tone: "warning" }),
  pack_missing: Object.freeze({ text: "原包缺失", tone: "danger" }),
});

/** 未知/缺省状态：既不冒充原生，也不阻断列表。 */
const UNKNOWN_PACK_STATUS = Object.freeze({ text: "未检测", tone: "neutral" });

/**
 * 存档包状态投影：文案、徽章色调、title 与改动域列表（纯函数）。
 * @param {{packStatus?: string, modifiedDomains?: string[]}} run
 */
export function packStatusMeta(run) {
  const status = typeof run?.packStatus === "string" ? run.packStatus : "";
  const view = PACK_STATUS_VIEW[status] ?? UNKNOWN_PACK_STATUS;
  const domains = Array.isArray(run?.modifiedDomains)
    ? run.modifiedDomains.filter((domain) => typeof domain === "string" && domain !== "")
    : [];
  const title = domains.length > 0 ? `改动域：${domains.join(" · ")}` : view.text;
  return { text: view.text, tone: view.tone, title, domains };
}

/** 存档时间展示（毫秒时间戳 → 本地日期时间；非法值回退 —）。 */
export function formatSessionTime(mtimeMs) {
  const value = Number(mtimeMs);
  if (!Number.isFinite(value) || value <= 0) return "—";
  try {
    return new Date(value).toLocaleString("zh-CN");
  } catch {
    return "—";
  }
}

/** 预设协议：显式 protocol 优先，否则按 provider 命名推断（与服务端 inferProtocol 同口径）。 */
export function protocolOfPreset(preset) {
  if (typeof preset?.protocol === "string" && preset.protocol !== "") return preset.protocol;
  const provider = String(preset?.provider ?? "").toLowerCase();
  if (provider === "anthropic" || provider === "claude") return "anthropic";
  if (provider === "google" || provider === "gemini") return "google";
  return "openai";
}

/**
 * 四个功能模块的模型分配投影（纯函数）。
 * 技能未分配按配置页口径回落到 GM 预设；预设缺失/未分配 → configured=false。
 * @param {{presets?: any[], settings?: {agentPresets?: Record<string, string>}}} configView
 */
export function deriveAgentModels(configView) {
  const presets = Array.isArray(configView?.presets) ? configView.presets : [];
  const bindings = configView?.settings?.agentPresets ?? {};
  const byId = new Map();
  for (const preset of presets) {
    if (preset !== null && typeof preset === "object" && typeof preset.id === "string") {
      byId.set(preset.id, preset);
    }
  }
  const gmPreset = typeof bindings.gm === "string" ? byId.get(bindings.gm) : undefined;

  return HOME_AGENTS.map((agent) => {
    const boundId = typeof bindings[agent.kind] === "string" ? bindings[agent.kind] : "";
    let preset = boundId !== "" ? byId.get(boundId) : undefined;
    let fallbackToGm = false;
    if (preset === undefined && agent.kind === "skill" && gmPreset !== undefined) {
      preset = gmPreset;
      fallbackToGm = true;
    }
    if (preset === undefined) {
      return {
        kind: agent.kind,
        label: agent.label,
        configured: false,
        presetName: boundId === "" ? "未指定" : "预设缺失",
        protocol: "—",
        model: "—",
        fallbackToGm: false,
      };
    }
    return {
      kind: agent.kind,
      label: agent.label,
      configured: true,
      presetName: typeof preset.name === "string" && preset.name !== "" ? preset.name : String(preset.id ?? ""),
      protocol: protocolOfPreset(preset),
      model: typeof preset.model === "string" && preset.model !== "" ? preset.model : "—",
      fallbackToGm,
    };
  });
}

/** 最近存档：按修改时间倒序取前 limit 条（不改动入参）。 */
export function sortRunsByRecent(runs, limit = 5) {
  const list = Array.isArray(runs) ? runs : [];
  return list
    .toSorted((left, right) => (Number(right?.mtimeMs) || 0) - (Number(left?.mtimeMs) || 0))
    .slice(0, Math.max(0, limit));
}

/** 缺省挂载点：document.body（测试注入 mountModal）。 */
function defaultMountModal(node) {
  const body = globalThis.document?.body;
  if (body && typeof body.appendChild === "function") body.appendChild(node);
}

/**
 * 新建会话弹窗（主页与会话页共用的唯一开局入口）：
 * 选世界包 → 发 new_session → 成功后关闭弹窗并跳游玩页；失败原地显示原因。
 *
 * @param {{el: Function, api?: Function, sendCommand?: Function, navigate?: Function,
 *          mountModal?: Function, worldSets?: string[], initialSetId?: string,
 *          doc?: any, triggerEl?: any, onCreated?: Function}} options
 * @returns {{overlay: any, close: Function} | null}
 */
export function openNewSessionModal({
  el,
  api,
  sendCommand,
  navigate,
  mountModal,
  worldSets = [],
  initialSetId = "",
  doc,
  triggerEl,
  onCreated,
} = {}) {
  if (typeof el !== "function") return null;
  const sets = Array.isArray(worldSets) ? worldSets.filter((id) => typeof id === "string" && id !== "") : [];
  const initial = sets.includes(initialSetId) ? initialSetId : (sets[0] ?? "");

  const body = el("div", "home-new-session");
  body.appendChild(
    el(
      "p",
      "home-new-session-hint",
      sets.length === 0
        ? "尚未检测到世界包。请先在世界页准备一个世界包后再回来新建会话。"
        : "选择世界包后立即创建新会话并进入游玩页。",
    ),
  );

  const select = createSelect({
    el,
    options:
      sets.length === 0
        ? [{ value: "", label: "（没有可用世界包）", disabled: true }]
        : sets.map((id) => ({ value: id, label: id })),
    value: initial,
    disabled: sets.length === 0,
    ariaLabel: "选择世界包",
  });
  body.append(el("label", "home-field-label", "世界包"), select);

  const openingSection = el("div", "ns-opening-section");
  openingSection.hidden = true;
  const openingSelect = createSelect({
    el,
    options: [],
    value: "",
    ariaLabel: "选择开场白",
  });
  const openingPreview = el("div", "ns-opening-preview");
  openingPreview.hidden = true;
  openingSection.append(el("label", "home-field-label", "开场白"), openingSelect, openingPreview);
  body.appendChild(openingSection);

  let modal = null;
  let pending = false;
  let createButtonEl = null;

  function syncCreationState() {
    const wide = creationHost.hasCustomCreator();
    if (modal?.overlay?.classList) {
      modal.overlay.classList.toggle("is-wide-creation", wide);
    }
    if (modal?.box?.classList) {
      modal.box.classList.toggle("is-wide-creation", wide);
    }
    if (createButtonEl) {
      createButtonEl.disabled = pending || sets.length === 0 || !creationHost.isValid();
    }
  }

  const creationHost = createCreationHost({
    el,
    api,
    doc,
    onChange: syncCreationState,
  });
  body.appendChild(creationHost.root);

  let loadedOpenings = [];
  let openingLoadSeq = 0;
  let modalClosed = false;

  function syncOpeningPreview() {
    const chosen = openingSelect.value;
    if (!chosen || chosen === NONE_OPENING_VALUE) {
      openingPreview.textContent = "将以空白开局创建新会话，不写入开场白正文与初始事件。";
      openingPreview.hidden = chosen !== NONE_OPENING_VALUE;
      return;
    }
    const match = loadedOpenings.find((item) => item?.id === chosen);
    const text = openingPreviewText(match);
    openingPreview.textContent = text;
    openingPreview.hidden = text === "";
  }

  async function loadOpeningsFor(setId) {
    const seq = ++openingLoadSeq;
    loadedOpenings = [];
    openingSection.hidden = true;
    openingPreview.hidden = true;
    openingSelect.textContent = "";
    if (typeof api !== "function" || !setId) return;
    try {
      const resp = await api(`/api/worlds/${encodeURIComponent(setId)}/openings`);
      if (modalClosed || seq !== openingLoadSeq) return;
      const list = Array.isArray(resp?.openings) ? resp.openings : [];
      if (list.length === 0) return;
      loadedOpenings = list;
      for (const item of list) {
        const opt = el("option", null, item.title || item.id);
        opt.value = item.id;
        openingSelect.appendChild(opt);
      }
      const noneOpt = el("option", null, "不使用开场白");
      noneOpt.value = NONE_OPENING_VALUE;
      openingSelect.appendChild(noneOpt);
      openingSelect.value = list[0].id;
      openingSection.hidden = false;
      syncOpeningPreview();
    } catch {
      // 拉取失败不阻断建会（按无开场白静默收起选择区）
    }
  }

  openingSelect.onchange = () => syncOpeningPreview();
  select.onchange = () => {
    void loadOpeningsFor(select.value);
    void creationHost.loadForWorld(select.value);
  };

  const errorLine = el("div", "line-error home-new-session-error");
  errorLine.hidden = true;
  body.appendChild(errorLine);

  const cancelButton = createButton({
    el,
    label: "取消",
    variant: "ghost",
    size: "sm",
    onClick: () => modal.close(),
  });
  createButtonEl = createButton({
    el,
    label: "开始冒险",
    variant: "primary",
    size: "sm",
    disabled: sets.length === 0,
    onClick: () => void submit(),
  });

  modal = createModal({
    el,
    title: "新建会话",
    body,
    footer: [cancelButton, createButtonEl],
    size: "sm",
    doc,
    triggerEl,
    onClose: () => {
      modalClosed = true;
      creationHost.destroy();
    },
  });
  (typeof mountModal === "function" ? mountModal : defaultMountModal)(modal.overlay);

  async function submit() {
    if (pending || sets.length === 0) return;
    if (!creationHost.isValid()) {
      errorLine.textContent = creationHost.getError() || "请先完成开局角色定制。";
      errorLine.hidden = false;
      return;
    }
    pending = true;
    errorLine.hidden = true;
    createButtonEl.disabled = true;
    try {
      const payload = { worldSetId: select.value };
      if (loadedOpenings.length > 0) {
        payload.openingId = openingSelect.value === NONE_OPENING_VALUE ? null : openingSelect.value;
      }
      const playerOverrides = creationHost.getPlayerOverrides();
      if (playerOverrides !== undefined) {
        payload.playerOverrides = playerOverrides;
      }
      await sendCommand?.("new_session", payload);
      modal.close();
      if (typeof onCreated === "function") onCreated();
      await navigate?.("play");
    } catch (err) {
      errorLine.textContent = `新建失败：${err?.message ?? String(err)}`;
      errorLine.hidden = false;
    } finally {
      pending = false;
      syncCreationState();
    }
  }

  if (sets.length > 0) {
    select.focus?.();
    void loadOpeningsFor(select.value);
    void creationHost.loadForWorld(select.value);
  }
  return modal;
}

/**
 * 渲染主页（应用壳的默认首屏）。
 * @param {any} root 页面宿主（app.js 传入的 .page-host）
 * @param {{el: Function, api: Function, navigate: Function, setTopbarSlot?: Function,
 *          getSessionState?: Function, sendSessionCommand?: Function, mountModal?: Function,
 *          storage?: object | null, doc?: any}} deps
 */
export async function renderHome(root, deps = {}) {
  const { el, api } = deps;
  const navigate = typeof deps.navigate === "function" ? deps.navigate : () => {};
  const setTopbarSlot = typeof deps.setTopbarSlot === "function" ? deps.setTopbarSlot : () => {};
  const getSessionState = typeof deps.getSessionState === "function" ? deps.getSessionState : () => null;
  const sendSessionCommand = deps.sendSessionCommand;
  const mountModal = deps.mountModal;

  root.id = "home";
  root.classList.add("home-page");

  const statusLine = el("span", "home-topbar-status");
  const newSessionButton = createButton({
    el,
    label: "新建会话",
    variant: "primary",
    size: "sm",
    onClick: () => openNew({}),
  });
  const refreshButton = createButton({
    el,
    label: "刷新",
    variant: "ghost",
    size: "sm",
    onClick: () => void load(),
  });
  setTopbarSlot({ left: statusLine, right: [newSessionButton, refreshButton] });

  const data = {
    worlds: [],
    worldsError: null,
    sessions: { active: null, runs: [] },
    sessionsError: null,
    config: null,
    configError: null,
  };

  let epoch = 0;

  function openNew(options = {}) {
    openNewSessionModal({
      el,
      api,
      sendCommand: sendSessionCommand,
      navigate,
      mountModal,
      worldSets: data.worlds,
      initialSetId: options.setId ?? "",
      doc: deps.doc,
      onCreated: options.onCreated,
    });
  }

  /** 记住作者页要打开的世界包（存储不可用只影响默认选择，不影响跳转）。 */
  function openPackPage(setId, page) {
    saveSelectedWorldSet(setId, deps.storage);
    return navigate(page);
  }

  function writeStatus() {
    const active = data.sessions.active;
    const suffix = active ? "有进行中的会话" : "尚无进行中的会话";
    const live = getSessionState()?.connection;
    const connectionText = live === "open" ? "已连接" : live === "connecting" ? "连接中" : "未连接";
    statusLine.textContent = `欢迎回来 · ${suffix} · ${connectionText}`;
  }

  async function load() {
    const token = ++epoch;
    root.textContent = "";
    root.appendChild(createLoadingState({ el, text: "正在读取主页…" }));

    const [worldsResult, sessionsResult, configResult] = await Promise.allSettled([
      api("/api/worlds"),
      api("/api/sessions"),
      api("/api/config"),
    ]);
    if (token !== epoch) return; // 刷新连点：旧请求晚到不覆盖新结果

    data.worldsError = worldsResult.status === "rejected" ? worldsResult.reason : null;
    data.worlds =
      worldsResult.status === "fulfilled" && Array.isArray(worldsResult.value?.sets)
        ? worldsResult.value.sets.filter((id) => typeof id === "string" && id !== "")
        : [];

    data.sessionsError = sessionsResult.status === "rejected" ? sessionsResult.reason : null;
    data.sessions =
      sessionsResult.status === "fulfilled" && sessionsResult.value !== null && typeof sessionsResult.value === "object"
        ? {
            active: typeof sessionsResult.value.active === "string" ? sessionsResult.value.active : null,
            runs: Array.isArray(sessionsResult.value.runs) ? sessionsResult.value.runs : [],
          }
        : { active: null, runs: [] };

    data.configError = configResult.status === "rejected" ? configResult.reason : null;
    data.config = configResult.status === "fulfilled" ? configResult.value : null;
    if (data.configError === null && (data.config === null || typeof data.config !== "object")) {
      data.configError = new Error("配置返回为空");
    }

    writeStatus();
    root.textContent = "";
    root.append(buildHero(), buildMainMenu(), buildPacks(), buildRecent(), buildModels());
  }

  // -------------------------------------------------------------------------
  // 1.5 主菜单工作区直达入口（无侧栏主界面的上一级菜单）
  // -------------------------------------------------------------------------
  function buildMainMenu() {
    const nav = el("nav", "home-menu-grid");
    nav.setAttribute("aria-label", "主菜单入口");

    const models = data.configError === null ? deriveAgentModels(data.config) : [];
    const unconfigured = models.filter((model) => model.configured !== true).length;

    const entries = [
      {
        page: "sessions",
        icon: "sessions",
        title: "存档与会话",
        desc:
          data.sessions.runs.length > 0
            ? `${data.sessions.runs.length} 个已有存档，随时读取或管理`
            : "浏览、读取与管理会话存档",
      },
      {
        page: "world",
        icon: "world",
        title: "世界工坊",
        desc:
          data.worlds.length > 0
            ? `${data.worlds.length} 个世界包，编辑变量与世界观`
            : "编辑世界设定、变量结构与规则",
      },
      {
        page: "characters",
        icon: "characters",
        title: "角色档案",
        desc: "创建与调整世界中的角色设定",
      },
      {
        page: "prompts",
        icon: "prompts",
        title: "提示词模板",
        desc: "编排叙事、GM 与通用生成提示词",
      },
      {
        page: "config",
        icon: "config",
        title: "系统配置",
        desc:
          data.configError !== null
            ? "配置读取异常，点击检查连接"
            : unconfigured > 0
              ? `${unconfigured} 个功能模块尚未指定预设`
              : "API 预设、密钥库与模型分配",
        warning: unconfigured > 0 || data.configError !== null,
      },
    ];

    for (const entry of entries) {
      const btn = el("button", entry.warning ? "home-menu-card is-warning" : "home-menu-card");
      btn.type = "button";
      btn.setAttribute("data-nav-target", entry.page);
      const iconWrap = el("span", "home-menu-icon");
      iconWrap.appendChild(createIcon({ el, name: entry.icon, size: 18, doc: deps.doc }));
      const copy = el("span", "home-menu-copy");
      copy.append(
        el("span", "home-menu-title", entry.title),
        el("span", "home-menu-desc", entry.desc),
      );
      btn.append(iconWrap, copy);
      btn.onclick = () => void navigate(entry.page);
      nav.appendChild(btn);
    }
    return nav;
  }

  // -------------------------------------------------------------------------
  // 1. Hero 行动卡
  // -------------------------------------------------------------------------
  function buildHero() {
    const hero = el("section", "home-hero");
    if (data.sessionsError !== null) {
      hero.appendChild(
        createErrorState({
          el,
          title: "存档状态读取失败",
          message: data.sessionsError?.message ?? String(data.sessionsError),
          code: data.sessionsError?.code,
          onRetry: () => void load(),
        }),
      );
      return hero;
    }

    const activeId = data.sessions.active;
    const runs = data.sessions.runs;
    const activeRun = activeId !== null ? runs.find((run) => run?.id === activeId) : undefined;
    const alias = activeRun?.alias ?? activeId;

    const copy = el("div", "home-hero-copy");
    copy.appendChild(el("div", "home-hero-eyebrow", "OFAIR · 开放叙事世界"));

    const actions = el("div", "home-hero-actions");

    if (activeId !== null) {
      copy.appendChild(el("h2", "home-hero-title", alias ?? "进行中的会话"));
      const meta = el("div", "home-hero-meta");
      const packId = typeof activeRun?.worldSetId === "string" ? activeRun.worldSetId : "";
      if (packId !== "") {
        const pack = createBadge({ el, text: packId, tone: "accent" });
        pack.root.classList.add("home-hero-pack");
        meta.appendChild(pack.root);
      }
      meta.appendChild(el("span", "home-hero-meta-text", "存档正在进行中，可以直接回到游玩页继续。"));
      copy.appendChild(meta);

      actions.appendChild(
        createButton({
          el,
          label: "继续游玩",
          variant: "primary",
          size: "md",
          onClick: () => void navigate("play"),
        }),
      );
      actions.appendChild(
        createButton({
          el,
          label: "新建会话",
          variant: "secondary",
          size: "md",
          onClick: () => openNew(),
        }),
      );
    } else {
      copy.appendChild(el("h2", "home-hero-title", "从一个世界包开始"));
      copy.appendChild(
        el(
          "p",
          "home-hero-desc",
          "选择一个世界包即可开启新的旅程；也可以读取已有存档，从上次停下的地方继续。",
        ),
      );
      actions.appendChild(
        createButton({
          el,
          label: "选择世界包开始新会话",
          variant: "primary",
          size: "md",
          onClick: () => openNew(),
        }),
      );
      actions.appendChild(
        createButton({
          el,
          label: "浏览存档",
          variant: "ghost",
          size: "md",
          onClick: () => void navigate("sessions"),
        }),
      );
      actions.appendChild(
        createButton({
          el,
          label: "配置模型",
          variant: "ghost",
          size: "md",
          onClick: () => void navigate("config"),
        }),
      );
    }

    hero.append(copy, actions);
    return hero;
  }

  // -------------------------------------------------------------------------
  // 2. 世界包陈列架
  // -------------------------------------------------------------------------
  function buildPacks() {
    const card = createCard({
      el,
      title: "世界包",
      subtitle: data.worlds.length > 0 ? `${data.worlds.length} 个可用世界包` : "按世界包组织你的旅程",
    });
    card.root.classList.add("home-packs");

    if (data.worldsError !== null) {
      card.body.appendChild(
        createErrorState({
          el,
          title: "世界包读取失败",
          message: data.worldsError?.message ?? String(data.worldsError),
          code: data.worldsError?.code,
          onRetry: () => void load(),
        }),
      );
      return card.root;
    }

    if (data.worlds.length === 0) {
      card.body.appendChild(
        createEmptyState({
          el,
          title: "暂无世界包",
          description: "前往世界页新建空白世界包后即可开始编辑与游玩。",
          action: createButton({
            el,
            label: "前往世界页新建",
            variant: "primary",
            size: "sm",
            onClick: () => void navigate("world"),
          }),
        }),
      );
      return card.root;
    }

    const grid = el("div", "home-pack-grid");
    for (const setId of data.worlds) {
      const count = data.sessions.runs.filter((run) => run?.worldSetId === setId).length;
      const pack = el("article", "home-pack-card");
      pack.setAttribute("data-world-set", setId);

      const head = el("div", "home-pack-head");
      head.append(
        el("span", "home-pack-name", setId),
        createBadge({ el, text: `${count} 个存档`, tone: count > 0 ? "accent" : "neutral" }).root,
      );
      pack.appendChild(head);

      const actions = el("div", "home-pack-actions");
      actions.append(
        createButton({
          el,
          label: "新会话",
          variant: "primary",
          size: "sm",
          onClick: () => openNew({ setId }),
        }),
        createButton({
          el,
          label: "世界",
          variant: "ghost",
          size: "sm",
          onClick: () => void openPackPage(setId, "world"),
        }),
        createButton({
          el,
          label: "角色",
          variant: "ghost",
          size: "sm",
          onClick: () => void openPackPage(setId, "characters"),
        }),
        createButton({
          el,
          label: "提示词",
          variant: "ghost",
          size: "sm",
          onClick: () => void openPackPage(setId, "prompts"),
        }),
      );
      pack.appendChild(actions);
      grid.appendChild(pack);
    }
    card.body.appendChild(grid);
    return card.root;
  }

  // -------------------------------------------------------------------------
  // 3. 最近存档
  // -------------------------------------------------------------------------
  function buildRecent() {
    const recent = sortRunsByRecent(data.sessions.runs, 5);
    const card = createCard({
      el,
      title: "最近存档",
      subtitle: recent.length > 0 ? `最近 ${recent.length} 条` : "读档继续上一次的旅程",
      actions: [
        createButton({
          el,
          label: "全部存档",
          variant: "ghost",
          size: "sm",
          onClick: () => void navigate("sessions"),
        }),
      ],
    });
    card.root.classList.add("home-recent");

    if (data.sessionsError !== null) {
      card.body.appendChild(
        createErrorState({
          el,
          title: "存档读取失败",
          message: data.sessionsError?.message ?? String(data.sessionsError),
          code: data.sessionsError?.code,
          onRetry: () => void load(),
        }),
      );
      return card.root;
    }

    if (recent.length === 0) {
      card.body.appendChild(
        createEmptyState({
          el,
          title: "还没有存档",
          description: "新建一个会话后，存档会出现在这里。",
        }),
      );
      return card.root;
    }

    const list = el("div", "home-recent-list");
    for (const run of recent) {
      const row = el("div", "home-recent-row");
      row.setAttribute("data-run-id", String(run?.id ?? ""));

      const main = el("div", "home-recent-main");
      const pack = packStatusMeta(run);
      const badges = el("div", "home-recent-badges");
      if (run?.id === data.sessions.active) {
        badges.appendChild(createBadge({ el, text: "进行中", tone: "accent" }).root);
      }
      const packBadge = createBadge({ el, text: pack.text, tone: pack.tone });
      if (pack.title !== "") packBadge.root.title = pack.title;
      packBadge.root.setAttribute("data-pack-status", String(run?.packStatus ?? "unknown"));
      badges.appendChild(packBadge.root);

      main.append(
        el("span", "home-recent-name", typeof run?.alias === "string" && run.alias !== "" ? run.alias : String(run?.id ?? "未命名存档")),
        el(
          "span",
          "home-recent-meta",
          `${typeof run?.worldSetId === "string" ? run.worldSetId : "未知世界包"} · ${formatSessionTime(run?.mtimeMs)}`,
        ),
        badges,
      );

      const rowError = el("div", "line-error home-recent-error");
      rowError.hidden = true;

      const loadButton = createButton({
        el,
        label: "读取",
        variant: "secondary",
        size: "sm",
        onClick: async () => {
          loadButton.disabled = true;
          rowError.hidden = true;
          try {
            await loadSessionThenNavigate({ sendCommand: sendSessionCommand, navigate }, String(run?.id ?? ""));
          } catch (err) {
            rowError.textContent = `读取失败：${err?.message ?? String(err)}`;
            rowError.hidden = false;
          } finally {
            loadButton.disabled = false;
          }
        },
      });

      row.append(main, loadButton, rowError);
      list.appendChild(row);
    }
    card.body.appendChild(list);
    return card.root;
  }

  // -------------------------------------------------------------------------
  // 4. 模型分配概览
  // -------------------------------------------------------------------------
  function buildModels() {
    const models = data.configError === null ? deriveAgentModels(data.config) : [];
    const unconfigured = models.filter((model) => model.configured !== true).length;
    const card = createCard({
      el,
      title: "模型分配概览",
      subtitle:
        data.configError !== null
          ? "配置读取失败"
          : unconfigured > 0
            ? `${unconfigured} 个功能模块尚未配置`
            : "四个功能模块均已指定预设",
      actions: [
        createButton({
          el,
          label: "前往配置",
          variant: "ghost",
          size: "sm",
          onClick: () => void navigate("config"),
        }),
      ],
    });
    card.root.classList.add("home-models");

    if (data.configError !== null) {
      card.body.appendChild(
        createErrorState({
          el,
          title: "配置读取失败",
          message: data.configError?.message ?? String(data.configError),
          code: data.configError?.code,
          onRetry: () => void load(),
        }),
      );
      return card.root;
    }

    const grid = el("div", "home-model-grid");
    for (const model of models) {
      const item = el("article", model.configured === true ? "home-model-card" : "home-model-card is-warning");
      item.setAttribute("data-agent-kind", model.kind);

      const head = el("div", "home-model-head");
      head.appendChild(el("span", "home-model-name", model.label));
      head.appendChild(
        createBadge({
          el,
          text: model.configured === true ? model.protocol : "未配置",
          tone: model.configured === true ? "neutral" : "warning",
        }).root,
      );
      item.appendChild(head);

      const presetLine = el("div", "home-model-preset");
      presetLine.textContent = model.fallbackToGm === true ? `${model.presetName}（跟随 GM）` : model.presetName;
      item.append(presetLine, el("div", "home-model-value", model.model));

      if (model.configured !== true) {
        item.appendChild(el("div", "home-model-warning", "该功能模块还不可用：请先在配置页的「模型分配」中指定一个预设。"));
        item.appendChild(
          createButton({
            el,
            label: "前往配置",
            variant: "secondary",
            size: "sm",
            onClick: () => void navigate("config"),
          }),
        );
      }
      grid.appendChild(item);
    }
    card.body.appendChild(grid);
    return card.root;
  }

  await load();
}
