/**
 * 世界页：世界包作者工作台（主从分栏 + 五个子工作区）。
 *
 * 结构：全局顶栏注入世界包选择器 + 双模式作用域徽章；页内 .world-subnav 在五个子
 * 工作区之间切换（世界书 / 变量结构 / 数值路由 / 触发器 / 核心设定）。子工作区 DOM 一次构建，
 * 切换只改 hidden——未保存编辑、滚动位与焦点都留在原节点上；只有切换世界包才整页重载
 * （重新捕获不可变 ResourceContext + epoch 守卫，旧包晚到响应不落新包）。
 *
 * 变量结构子工作区是一块思维导图画布：声明树与 TAG 附加由同一编辑模型承载，一次保存
 * 把两份载荷一起提交。数据源仍是双模式：GET /api/session/state/sys 成功 = 档内副本（保存
 * PUT /api/session/state，带 baseRevision 乐观闸；409 原位提示并可一键重拉最新 sys，不做
 * 整页刷新）；404 NO_ACTIVE_SESSION = 包基线（读写世界包文件，新会话生效）。世界书始终
 * 写包文件（运行中会话的副本不随之改变，编辑器里明示）。
 *
 * 触发器子工作区挂 views/triggers-editor：GET/PUT /api/worlds/:setId/triggers；保存失败
 * （含 400 校验错误）原位展示后端错误且不落盘；变量结构画布的「+ Trigger」快捷钮会切到
 * 触发器页签并预填该变量的触发草稿。
 *
 * 核心设定子工作区挂 views/world-core-editor：并行读写 world-instance / effects /
 * progression / incident 四套包基线端点；与数值路由页签互通同步 routes，互不覆盖。
 *
 * 生命周期：会话状态订阅在页面被卸载（root.isConnected === false）后自动退订，画布与各
 * 编辑器一并 dispose；任一子工作区有未保存修改时，页内跳转经离开守卫确认、关闭/刷新浏览器经
 * beforeunload 兜底。反复进出世界页不会累积回调与全局事件监听。所有文本只经 textContent 写入。
 */
import { api, el, setBeforeLeave, setTopbarSlot } from "../app.js";
import { createResourceContext, loadSelectedWorldSet, saveSelectedWorldSet } from "../resource-context.js";
import { subscribeSessionState } from "./play.js";
import {
  createBadge,
  createButton,
  createEmptyState,
  createErrorState,
  createInput,
  createLoadingState,
  createModal,
  createSegmented,
  createSelect,
  createSplitter,
  createSwitch,
  createTabs,
} from "../ui/index.js";
import { collectTagNameCandidates } from "../views/vars-tags-model.js";
import { createVarCanvasEditor } from "../views/var-canvas-editor.js";
import { createVarCanvasModel } from "../views/var-canvas-model.js";
import { createRoutesEditor } from "../views/routes-editor.js";
import { createTriggersEditor } from "../views/triggers-editor.js";
import { createWorldCoreEditor } from "../views/world-core-editor.js";
import { createOpeningsEditor } from "../views/openings-editor.js";
import { createMapsEditor } from "../views/maps-editor.js";
import {
  STRUCT_MODE_HINT,
  buildSysSaveBody,
  isNoActiveSession,
  savedRevision,
} from "../views/var-struct-source.js";

/** 子工作区定义（顺序即导航顺序）。 */
const PANE_DEFS = [
  { id: "lore", label: "世界书" },
  { id: "openings", label: "开场白" },
  { id: "vars", label: "变量结构" },
  { id: "routes", label: "数值路由" },
  { id: "triggers", label: "触发器" },
  { id: "maps", label: "地图" },
  { id: "core", label: "核心设定" },
];

/** 世界书左栏宽度偏好（拖动分隔线持久化）。 */
const LORE_WIDTH_KEY = "ofair.worldLoreWidth";
const LORE_WIDTH_DEFAULT = 300;
const LORE_WIDTH_MIN = 220;
const LORE_WIDTH_MAX = 520;

/** TAG 等级候选（1-19；20 级为系统全知强制独占层，不可挂载）。 */
const TAG_LEVEL_OPTIONS = Array.from({ length: 19 }, (_, index) => {
  const level = index + 1;
  return { value: String(level), label: `Lv${level}` };
});

/** datalist id 序号：同页多条详情复用同一组件也不撞 id。 */
let datalistSeq = 0;

/** JSON 深拷贝：编辑工作副本与原始数据解耦（非 JSON 值按原样返回）。 */
function cloneJson(value) {
  if (value === undefined || value === null) return value ?? null;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/** TAG 等级归一到 1-19（非法一律 1，与 lorebook 标签文本形态的默认值一致）。 */
function normalizeTagLevel(value) {
  const level = typeof value === "number" ? Math.trunc(value) : Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(level) && level >= 1 && level <= 19 ? level : 1;
}

/** 内容首行摘要：折叠空白、跳过空行、超长截断。 */
function firstLineSummary(text, limit = 64) {
  const line =
    String(text ?? "")
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

/** 确认框：无 globalThis.confirm（测试/极简宿主）时按同意处理。 */
function confirmAction(message) {
  const ask = typeof globalThis.confirm === "function" ? globalThis.confirm : null;
  return ask === null ? true : ask(message);
}

/** 世界包触发器文件 URL（跨会话身份 + 世界包 id 编码）。 */
function triggersUrlOf(ctx) {
  return `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/triggers`;
}

/** 世界包通用数值路由 URL（读写 world.json 的 routes 字典）。 */
function routesUrlOf(ctx) {
  return `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/routes`;
}

/** 世界包 4 类核心基线文件 URL。 */
function coreFileUrlOf(ctx, name) {
  return `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/${name}`;
}

/** 世界包开场白文件 URL。 */
function openingsUrlOf(ctx) {
  return `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/openings`;
}

/** 世界包坐标地图 URL。 */
function mapsUrlOf(ctx) {
  return `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/maps`;
}

/**
 * 原位反馈条：默认隐藏；成功/信息/错误各自落语义类，可带一个行内动作按钮
 * （如 409 的「重新加载」）。返回的 root 由调用方决定挂载位置。
 */
function createFeedback() {
  const root = el("div", "world-feedback");
  const text = el("span", "world-feedback-text");
  const action = el("span", "world-feedback-action");
  root.append(text, action);
  root.hidden = true;
  root.setAttribute("role", "status");
  root.setAttribute("aria-live", "polite");

  function set(message, options = {}) {
    const { tone = "info", actionLabel = "", onAction = null } = options;
    root.hidden = false;
    root.classList.remove("is-error", "is-success", "is-info");
    root.classList.add(`is-${tone}`);
    root.setAttribute("role", tone === "error" ? "alert" : "status");
    text.textContent = message ?? "";
    action.textContent = "";
    if (typeof actionLabel === "string" && actionLabel !== "" && typeof onAction === "function") {
      action.appendChild(
        createButton({
          el,
          label: actionLabel,
          variant: "ghost",
          size: "sm",
          onClick: () => onAction(),
        }),
      );
    }
  }

  return {
    root,
    clear() {
      root.hidden = true;
      text.textContent = "";
      action.textContent = "";
      root.classList.remove("is-error", "is-success", "is-info");
    },
    set,
    note(message) {
      set(message, { tone: "success" });
    },
    error(message, options = {}) {
      set(message, { tone: "error", ...options });
    },
  };
}

/** 子工作区顶部操作栏：左 = 标题 + 说明，右 = 动作组（返回动作容器供追加按钮）。 */
function createPaneBar(titleText, hintText) {
  const root = el("div", "world-pane-bar");
  const text = el("span", "world-pane-bar-text");
  text.appendChild(el("strong", "world-pane-title", titleText));
  if (typeof hintText === "string" && hintText !== "") text.appendChild(el("span", "world-pane-hint", hintText));
  const actions = el("div", "world-pane-actions");
  root.append(text, actions);
  return { root, text, actions };
}

/** 世界书书本 ID 合法性正则（与后端 LOREBOOK_ID_PATTERN 对齐）。 */
const LOREBOOK_ID_RE = /^[A-Za-z0-9_-]+$/;

/** 世界书条目确定性排序：order 升序，同 order 按 id 字典序升序。 */
function compareLoreDrafts(a, b) {
  const oa = typeof a.order === "number" && Number.isFinite(a.order) ? a.order : 0;
  const ob = typeof b.order === "number" && Number.isFinite(b.order) ? b.order : 0;
  if (oa !== ob) return oa - ob;
  return String(a.id ?? "").localeCompare(String(b.id ?? ""));
}

/** 世界书条目草稿（可编辑模型）：uid 是行身份，id 才是落盘值（允许编辑中暂时为空/重复）。 */
function loreDraftsOf(raw) {
  // 世界书文件本体是条目数组；兼容 {entries: []} 包装形态（两者都按数组处理）
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.entries) ? raw.entries : [];
  const drafts = list.map((entry, index) => {
    const tagList = Array.isArray(entry?.content?.tags) ? entry.content.tags : [];
    const rawOrder = entry?.order?.value;
    const order = typeof rawOrder === "number" && Number.isFinite(rawOrder) ? rawOrder : 0;
    return {
      uid: `lore-${index + 1}`,
      id: typeof entry?.id?.value === "string" ? entry.id.value : "",
      content: typeof entry?.content?.value === "string" ? entry.content.value : "",
      order,
      enabled: entry?.enabled?.value !== false,
      tags: tagList
        .filter((tag) => tag !== null && typeof tag === "object" && typeof tag.name === "string" && tag.name.trim() !== "")
        .map((tag) => ({ name: tag.name, level: normalizeTagLevel(tag.level) })),
    };
  });
  drafts.sort(compareLoreDrafts);
  return drafts;
}

/** 世界书条目脏态快照（忽略临时 uid，仅比较实际落盘内容）。 */
function loreSnapshotOf(entries) {
  return JSON.stringify(
    entries.map((entry) => ({
      id: String(entry.id ?? ""),
      content: String(entry.content ?? ""),
      order: typeof entry.order === "number" && Number.isFinite(entry.order) ? entry.order : 0,
      enabled: entry.enabled !== false,
      tags: Array.isArray(entry.tags)
        ? entry.tags.map((tag) => ({ name: String(tag.name ?? ""), level: normalizeTagLevel(tag.level) }))
        : [],
    })),
  );
}

/** 双模式结构数据采集：session = GET sys 成功；pack = 404 NO_ACTIVE_SESSION（其余错误上抛）。 */
async function probeStructSource(ctx) {
  let framework = null;
  try {
    framework = await api("/api/framework");
  } catch {
    framework = null; // 取不到框架声明不阻塞结构编辑（只呈现作者声明）
  }
  try {
    const sysData = await api("/api/session/state/sys");
    return {
      mode: "session",
      framework,
      varsTemplate: sysData?.varsTemplate ?? null,
      varsTags: sysData?.varsTags ?? null,
      tagNames: collectTagNameCandidates(framework, sysData?.varsTags),
      baseRevision: Number.isInteger(sysData?.baseRevision) ? sysData.baseRevision : 0,
    };
  } catch (err) {
    if (!isNoActiveSession(err)) throw err;
    const [varsTemplate, varsTags] = await Promise.all([
      api(ctx.worldFileUrl("vars-template")),
      api(ctx.worldFileUrl("vars-tags")),
    ]);
    return {
      mode: "pack",
      framework,
      varsTemplate,
      varsTags,
      tagNames: collectTagNameCandidates(framework, varsTags),
      baseRevision: 0,
    };
  }
}

export async function renderWorld(root) {
  root.id = "world";
  root.classList.add("world-page");

  // ---- 顶栏：世界包选择器 + 新建/删除世界包 + 双模式作用域徽章（先同步挂节点，异步只改节点内容）----
  const picker = createSelect({ el, options: [], ariaLabel: "选择要编辑的世界包" });
  picker.classList.add("world-set-select");
  const createWorldBtn = createButton({
    el,
    label: "新建世界包",
    variant: "secondary",
    size: "sm",
    title: "新建空白世界包或从现有世界包克隆",
    onClick: () => openCreateWorldModal(),
  });
  const deleteWorldBtn = createButton({
    el,
    label: "删除世界包",
    variant: "danger",
    size: "sm",
    disabled: true,
    title: "永久删除当前选中的世界包目录",
    onClick: () => openDeleteWorldModal(),
  });
  const scopeBadge = createBadge({ el, text: "读取作用域…", tone: "neutral" });
  scopeBadge.root.classList.add("world-scope-badge");
  const topbarLeft = el("div", "world-topbar-context");
  topbarLeft.append(
    el("span", "world-topbar-label", "世界包"),
    picker,
    createWorldBtn,
    deleteWorldBtn,
    scopeBadge.root,
  );
  setTopbarSlot({ left: [topbarLeft] });

  // ---- 工作台骨架：标题 + 子工作区导航 + 加载/错误槽 + 三个面板 ----
  const workbench = el("div", "world-workbench");
  const head = el("div", "world-workbench-head");
  head.append(
    el("h2", "world-workbench-title", "世界构建台"),
    el(
      "div",
      "world-workbench-subtitle",
      "世界书 · 开场白 · 变量结构（声明画布 + TAG 附加）· 数值路由（通用/跨角色路由）· 触发器（DNF 规则）· 核心设定（world/effects/progression/incident）—— 同一世界包的作者工作台；切换子工作区不丢未保存编辑、滚动位与焦点。",
    ),
  );
  const subnav = createTabs({
    el,
    items: PANE_DEFS.map((def) => ({ id: def.id, label: def.label })),
    activeId: PANE_DEFS[0].id,
    ariaLabel: "世界子工作区",
    onChange: (id) => showPane(id),
  });
  subnav.root.classList.add("world-subnav");
  const noticeSlot = el("div", "world-loadstate");
  noticeSlot.hidden = true;
  const pageFeedback = createFeedback();
  const body = el("div", "world-body");
  const panes = new Map();
  for (const def of PANE_DEFS) {
    const pane = el("section", `world-pane world-pane--${def.id}`);
    pane.hidden = def.id !== PANE_DEFS[0].id;
    pane.setAttribute("role", "tabpanel");
    pane.setAttribute("aria-label", def.label);
    panes.set(def.id, pane);
    body.appendChild(pane);
  }
  workbench.append(head, subnav.root, noticeSlot, pageFeedback.root, body);
  root.appendChild(workbench);

  // ---- 页面状态：ctx 在每次切包时重新捕获且不可变；epoch 守卫丢弃旧包晚到结果 ----
  const state = {
    ctx: null,
    mode: "pack",
    baseRevision: 0,
    framework: null,
    varsTemplate: null,
    varsTags: null,
    tagNames: [],
    canvasModel: null,
    canvasEditor: null,
    routesEditor: null,
    triggersEditor: null,
    coreEditor: null,
    openingsEditor: null,
    mapsEditor: null,
    isLoreDirty: () => false,
    loadFailed: false,
  };
  let loadEpoch = 0;
  let snapshot = null;
  let wasConnected = false;
  let unsubscribe = null;
  /** 变量结构子工作区当前是否可见（画布隐藏期容器尺寸为 0，显示时需重排）。 */
  let canvasPaneVisible = false;
  /** 画布是否已在可见状态下自适应过一次（首次显示 fitView，之后 render）。 */
  let canvasPaneVisibleOnce = false;

  /** 销毁画布编辑器：解绑其全局事件监听（切包/重载/页面卸载都必须走这里）。 */
  function disposeCanvasEditor() {
    const editor = state.canvasEditor;
    state.canvasEditor = null;
    state.canvasModel = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 销毁通用路由编辑器（切包/重载/页面卸载都必须走这里）。 */
  function disposeRoutesEditor() {
    const editor = state.routesEditor;
    state.routesEditor = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 销毁触发器编辑器（切包/重载/页面卸载都必须走这里）。 */
  function disposeTriggersEditor() {
    const editor = state.triggersEditor;
    state.triggersEditor = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 销毁核心设定编辑器（切包/重载/页面卸载都必须走这里）。 */
  function disposeCoreEditor() {
    const editor = state.coreEditor;
    state.coreEditor = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 销毁开场白编辑器（切包/重载/页面卸载都必须走这里）。 */
  function disposeOpeningsEditor() {
    const editor = state.openingsEditor;
    state.openingsEditor = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 销毁坐标地图编辑器（切包/重载/页面卸载都必须走这里）。 */
  function disposeMapsEditor() {
    const editor = state.mapsEditor;
    state.mapsEditor = null;
    if (editor === null || editor === undefined) return;
    editor.dispose?.();
  }

  /** 检查全部子工作区是否存在未保存修改。 */
  function hasUnsavedChanges() {
    return (
      state.isLoreDirty?.() === true ||
      state.canvasModel?.isDirty() === true ||
      state.routesEditor?.isDirty?.() === true ||
      state.triggersEditor?.isDirty?.() === true ||
      state.coreEditor?.isDirty?.() === true ||
      state.openingsEditor?.isDirty?.() === true ||
      state.mapsEditor?.isDirty?.() === true
    );
  }

  /** 关闭浏览器 / 刷新页面：任一子工作区有未保存修改时弹原生确认。 */
  function onBeforeUnload(event) {
    if (hasUnsavedChanges()) {
      event.preventDefault();
      event.returnValue = "";
    }
  }

  /** 页面级统一卸载（幂等）：解绑 beforeunload、退订会话状态、销毁画布、解除离开守卫。 */
  let pageCleaned = false;
  function cleanupPage() {
    if (pageCleaned) return;
    pageCleaned = true;
    globalThis.removeEventListener?.("beforeunload", onBeforeUnload);
    if (typeof unsubscribe === "function") unsubscribe();
    unsubscribe = null;
    disposeCanvasEditor();
    disposeRoutesEditor();
    disposeTriggersEditor();
    disposeCoreEditor();
    disposeOpeningsEditor();
    disposeMapsEditor();
    setBeforeLeave(null);
  }

  /** 切换子工作区：只改显隐，已构建 DOM 保活（编辑/滚动/焦点都留在原节点）。 */
  function showPane(id) {
    if (!panes.has(id)) return;
    const wasVisible = canvasPaneVisible;
    for (const [paneId, node] of panes) node.hidden = paneId !== id;
    canvasPaneVisible = id === "vars";
    if (!canvasPaneVisible || wasVisible) return;
    // 画布刚从 hidden 显示：隐藏期量不到尺寸，显示后重排一次；首次显示顺带自适应视图
    const editor = state.canvasEditor;
    if (editor === null || editor === undefined) return;
    if (canvasPaneVisibleOnce) {
      editor.render?.();
    } else {
      editor.fitView?.();
    }
    canvasPaneVisibleOnce = true;
  }

  /** 会话是否活跃（store 侧判据：runId 非空）。 */
  function hasActiveSession(value) {
    return value !== null && value !== undefined && typeof value.runId === "string" && value.runId !== "";
  }

  /** 作用域徽章：加载模式与服务端/客户端会话态不一致时提示重新进入（不静默混用来源）。 */
  function refreshScopeBadge(sessionState) {
    if (state.ctx === null) {
      scopeBadge.set({ text: state.loadFailed ? "加载失败" : "未选择世界包", tone: state.loadFailed ? "danger" : "neutral" });
      return;
    }
    const loadedSession = state.mode === "session";
    if (hasActiveSession(sessionState) !== loadedSession) {
      scopeBadge.set({ text: "作用域已变化 · 重新进入世界页", tone: "warning" });
      return;
    }
    scopeBadge.set(
      loadedSession
        ? { text: "档内副本（变量与 TAG 附加）", tone: "accent" }
        : { text: `包基线 · ${state.ctx.worldSetId}`, tone: "neutral" },
    );
  }

  /** 采集结果 → 页面状态。 */
  function applyStructSource(source) {
    state.mode = source.mode;
    state.framework = source.framework;
    state.varsTemplate = source.varsTemplate;
    state.varsTags = source.varsTags;
    state.tagNames = Array.isArray(source.tagNames) ? source.tagNames : [];
    state.baseRevision = Number.isInteger(source.baseRevision) ? source.baseRevision : 0;
  }

  /**
   * 变量结构统一保存出口：返回编辑器约定结果对象（成功 / 409 冲突 / 普通错误）。
   * session = 一次原子 PUT 直编通道（模板 + TAG 附加整体上送 + 乐观闸）；
   * pack = 顺序写包两文件（模板先、附加后，前者失败即停，后者失败明确告知前半已落盘）。
   */
  async function saveStructAll() {
    if (state.ctx === null) return { ok: false, error: "变量结构尚未就绪，请重新进入本页。" };
    const model = state.canvasModel;
    if (model === null) return { ok: false, error: "变量结构尚未就绪，请重新进入本页。" };
    if (state.mode === "session") {
      try {
        const resp = await api(
          "/api/session/state",
          "PUT",
          buildSysSaveBody({
            varsTemplate: model.getTemplate(),
            varsTags: model.getVarsTagsPayload(),
            baseRevision: state.baseRevision,
          }),
        );
        state.baseRevision = savedRevision(resp, state.baseRevision);
        state.varsTemplate = cloneJson(model.getTemplate());
        state.varsTags = cloneJson(model.getVarsTagsPayload());
        return { ok: true, note: resp?.note ?? "变量模板与 TAG 附加已保存，立即生效" };
      } catch (err) {
        if (err?.code === "REVISION_CONFLICT") {
          return {
            ok: false,
            conflict: true,
            error: "保存失败：会话状态已前进（409）。请重新加载最新会话状态后再编辑。",
            onReload: () => void reloadStruct(),
          };
        }
        return { ok: false, error: `保存失败：${err?.message ?? String(err)}` };
      }
    }
    try {
      await api(state.ctx.worldFileUrl("vars-template"), "PUT", model.getTemplate());
    } catch (err) {
      return { ok: false, error: `变量模板保存失败：${err?.message ?? String(err)}` };
    }
    try {
      await api(state.ctx.worldFileUrl("vars-tags"), "PUT", model.getVarsTagsPayload());
    } catch (err) {
      return { ok: false, error: `变量模板已保存，但 TAG 附加保存失败：${err?.message ?? String(err)}` };
    }
    state.varsTemplate = cloneJson(model.getTemplate());
    state.varsTags = cloneJson(model.getVarsTagsPayload());
    return { ok: true, note: "变量模板与 TAG 附加已保存，新会话生效" };
  }

  /** 重拉最新会话/包结构数据并重建变量结构画布（409 与模板变更后的统一动作）。 */
  async function reloadStruct() {
    if (state.ctx === null) return;
    const epoch = loadEpoch;
    const ctx = state.ctx;
    pageFeedback.set("正在重新加载最新结构数据…", { tone: "info" });
    try {
      const source = await probeStructSource(ctx);
      if (epoch !== loadEpoch) return;
      applyStructSource(source);
      const varsPane = panes.get("vars");
      if (varsPane !== undefined) mountVarsPane(varsPane);
      refreshScopeBadge(snapshot);
      pageFeedback.set(
        state.mode === "session"
          ? "已重新加载最新会话状态；变量结构的未保存编辑已丢弃。"
          : "已重新加载世界包基线；变量结构的未保存编辑已丢弃。",
        { tone: "success" },
      );
    } catch (err) {
      if (epoch !== loadEpoch) return;
      pageFeedback.error(`重新加载失败：${err?.message ?? String(err)}`);
    }
  }

  // -------------------------------------------------------------------------
  // 子工作区 1：世界书（左 = 条目列表，右 = 选中条目详情，中缝可拖动）
  // -------------------------------------------------------------------------

  /**
   * 多世界书主从工作台：支持书本新建/切换/重命名/删除与单本书内条目排序（order 数值 + 上下移 + 拖拽重排）。
   * 每本书独立持有草稿数组（切换书本时若当前有未保存修改先确认）；列表与详情共用同一草稿对象。
   */
  function mountLorePane(pane, rawWorldData) {
    const booksMap = new Map();
    const rawBooks =
      rawWorldData?.lorebooks !== null &&
      typeof rawWorldData?.lorebooks === "object" &&
      !Array.isArray(rawWorldData?.lorebooks)
        ? rawWorldData.lorebooks
        : Array.isArray(rawWorldData?.lorebook)
          ? { default: rawWorldData.lorebook }
          : Array.isArray(rawWorldData)
            ? { default: rawWorldData }
            : {};

    for (const bookId of Object.keys(rawBooks).sort((a, b) => a.localeCompare(b))) {
      const drafts = loreDraftsOf(rawBooks[bookId]);
      booksMap.set(bookId, {
        entries: drafts,
        savedSnapshot: loreSnapshotOf(drafts),
      });
    }

    let currentBookId = booksMap.has("default")
      ? "default"
      : (booksMap.keys().next().value ?? null);
    let loreSaving = false;
    let bookBusy = false;
    let nextUid = 1000;
    const activeEntries = () => (currentBookId !== null ? booksMap.get(currentBookId)?.entries ?? [] : []);
    let selectedUid = activeEntries().length > 0 ? activeEntries()[0].uid : null;
    let searchText = "";
    let filterMode = "all";
    let dragUid = null;
    const rows = new Map(); // uid → 行节点引用（摘要就地刷新用）
    const tagNames = state.tagNames;

    const isLoreDirty = () => {
      if (currentBookId === null) return false;
      const stateOfBook = booksMap.get(currentBookId);
      if (stateOfBook === undefined) return false;
      return loreSnapshotOf(stateOfBook.entries) !== stateOfBook.savedSnapshot;
    };
    state.isLoreDirty = isLoreDirty;

    pane.textContent = "";
    const bar = createPaneBar(
      "世界书（Lorebook）",
      "支持多书本隔离管理（lores/{bookId}.json）与书内排序（order 升序 + id 字典序）；保存写世界包基线，新会话生效——运行中会话的副本不随之改变。",
    );
    const feedback = createFeedback();
    const dirtyBadge = el("span", "world-lore-dirty", "未保存");
    dirtyBadge.setAttribute("role", "status");
    dirtyBadge.hidden = true;
    const saveBtn = createButton({
      el,
      label: "保存当前世界书",
      variant: "primary",
      size: "sm",
      disabled: true,
      onClick: () => {
        if (loreSaving || bookBusy || !isLoreDirty()) return;
        void save();
      },
    });
    saveBtn.classList.add("world-lore-save");
    bar.actions.append(dirtyBadge, saveBtn);

    // ---- 多书本切换与管理栏 ----
    const bookBar = el("div", "world-lore-bookbar");
    const bookLabel = el("label", "world-lore-bookbar-label", "当前世界书");
    const bookSelect = el("select", "of-select world-lore-book-select");
    bookSelect.id = "world-lore-book-select";
    bookSelect.setAttribute("aria-label", "选择世界书");
    bookLabel.setAttribute("for", bookSelect.id);
    const bookPathHint = el("code", "world-lore-book-path");
    const newBookBtn = createButton({
      el,
      label: "+ 新建世界书",
      variant: "secondary",
      size: "sm",
      onClick: () => openCreateBookModal(),
    });
    const renameBookBtn = createButton({
      el,
      label: "重命名",
      variant: "ghost",
      size: "sm",
      onClick: () => openRenameBookModal(),
    });
    const deleteBookBtn = createButton({
      el,
      label: "删除世界书",
      variant: "danger",
      size: "sm",
      onClick: () => openDeleteBookModal(),
    });
    bookBar.append(bookLabel, bookSelect, bookPathHint, newBookBtn, renameBookBtn, deleteBookBtn);

    function syncBookBar() {
      const sortedIds = [...booksMap.keys()].sort((a, b) => a.localeCompare(b));
      bookSelect.textContent = "";
      if (sortedIds.length === 0) {
        const opt = el("option", null, "（暂无世界书）");
        opt.value = "";
        bookSelect.appendChild(opt);
        bookSelect.value = "";
        bookSelect.disabled = true;
      } else {
        bookSelect.disabled = bookBusy || loreSaving;
        for (const id of sortedIds) {
          const count = booksMap.get(id)?.entries.length ?? 0;
          const opt = el("option", null, `${id} (${count})`);
          opt.value = id;
          opt.selected = id === currentBookId;
          bookSelect.appendChild(opt);
        }
        bookSelect.value = currentBookId ?? sortedIds[0];
      }
      const hasBook = currentBookId !== null && booksMap.has(currentBookId);
      renameBookBtn.disabled = !hasBook || bookBusy || loreSaving;
      deleteBookBtn.disabled = !hasBook || bookBusy || loreSaving;
      newBookBtn.disabled = bookBusy || loreSaving;
      bookPathHint.textContent = hasBook ? `{lores.${currentBookId}[*].content}` : "请先新建一本世界书";
    }

    function syncLoreSaveState() {
      const dirty = isLoreDirty();
      dirtyBadge.hidden = !dirty;
      saveBtn.disabled = loreSaving || bookBusy || !dirty || currentBookId === null;
      saveBtn.classList.toggle("is-busy", loreSaving);
      syncBookBar();
    }

    function switchBook(nextBookId) {
      if (nextBookId === currentBookId) return;
      currentBookId = nextBookId;
      const listNow = activeEntries();
      selectedUid = listNow.length > 0 ? listNow[0].uid : null;
      searchText = "";
      searchInput.value = "";
      filterMode = "all";
      filter.setValue("all", { silent: true });
      feedback.clear();
      renderList();
      renderDetail();
      syncLoreSaveState();
    }

    function restoreCurrentBookDraft() {
      if (currentBookId === null || !booksMap.has(currentBookId)) return;
      const cur = booksMap.get(currentBookId);
      const restored = JSON.parse(cur.savedSnapshot).map((item, idx) => ({
        uid: `lore-restored-${(nextUid += 1)}-${idx}`,
        ...item,
      }));
      restored.sort(compareLoreDrafts);
      cur.entries = restored;
    }

    bookSelect.onchange = () => {
      const targetId = bookSelect.value;
      if (!targetId || targetId === currentBookId) return;
      if (isLoreDirty() && !confirmAction("当前世界书有未保存的修改，切换世界书将丢失这些改动。确定切换？")) {
        bookSelect.value = currentBookId ?? "";
        return;
      }
      restoreCurrentBookDraft();
      switchBook(targetId);
    };

    function openBookNameModal({ title, initialValue = "", confirmLabel, hint, onSubmit }) {
      const input = createInput({
        el,
        value: initialValue,
        placeholder: "只允许字母、数字、下划线或连字符（如 geo / magic_rules）",
        ariaLabel: "世界书 ID",
      });
      const errText = el("div", "world-lore-modal-err");
      errText.hidden = true;
      const bodyWrap = el("div", "world-lore-modal-body");
      if (hint) bodyWrap.appendChild(el("div", "muted", hint));
      bodyWrap.append(input, errText);

      const cancel = createButton({ el, label: "取消", variant: "ghost" });
      const confirm = createButton({ el, label: confirmLabel, variant: "primary" });
      const modal = createModal({
        el,
        title,
        body: bodyWrap,
        footer: [cancel, confirm],
        size: "md",
        triggerEl: globalThis.document?.activeElement,
      });

      const showErr = (msg) => {
        errText.textContent = msg;
        errText.hidden = !msg;
      };

      const submit = async () => {
        const val = input.value.trim();
        if (!LOREBOOK_ID_RE.test(val)) {
          showErr("书本 ID 非法：只允许非空字母、数字、下划线或连字符。");
          return;
        }
        confirm.disabled = true;
        cancel.disabled = true;
        try {
          await onSubmit(val, showErr, modal);
        } finally {
          confirm.disabled = false;
          cancel.disabled = false;
        }
      };

      cancel.onclick = () => modal.close();
      confirm.onclick = () => void submit();
      input.onkeydown = (e) => {
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault?.();
          void submit();
        }
      };
      globalThis.document?.body?.appendChild(modal.overlay);
      input.focus?.();
    }

    function openCreateBookModal() {
      if (isLoreDirty() && !confirmAction("当前世界书有未保存的修改，新建并切换将丢失未保存改动。继续？")) {
        return;
      }
      openBookNameModal({
        title: "新建世界书",
        confirmLabel: "创建",
        hint: "新世界书将保存在世界包 lores/{bookId}.json。",
        onSubmit: async (bookId, showErr, modal) => {
          if (booksMap.has(bookId)) {
            showErr(`世界书「${bookId}」已存在。`);
            return;
          }
          bookBusy = true;
          syncLoreSaveState();
          try {
            await api(state.ctx.worldLorebookUrl(bookId), "PUT", []);
            restoreCurrentBookDraft();
            booksMap.set(bookId, { entries: [], savedSnapshot: loreSnapshotOf([]) });
            modal.close();
            switchBook(bookId);
            feedback.note(`已创建世界书「${bookId}」`);
          } catch (err) {
            showErr(err?.message ?? String(err));
          } finally {
            bookBusy = false;
            syncLoreSaveState();
          }
        },
      });
    }

    function openRenameBookModal() {
      if (currentBookId === null) return;
      if (isLoreDirty()) {
        feedback.error("请先保存或放弃当前世界书的未保存改动，再重命名书本。");
        return;
      }
      const fromId = currentBookId;
      openBookNameModal({
        title: `重命名世界书「${fromId}」`,
        initialValue: fromId,
        confirmLabel: "确认重命名",
        hint: "注意：重命名后需同步更新占位符中显式引用旧书本 ID 的路径。",
        onSubmit: async (toId, showErr, modal) => {
          if (toId === fromId) {
            modal.close();
            return;
          }
          if (booksMap.has(toId)) {
            showErr(`目标世界书「${toId}」已存在。`);
            return;
          }
          bookBusy = true;
          syncLoreSaveState();
          try {
            await api(state.ctx.worldLorebookRenameUrl(fromId), "POST", { toId });
            const bookState = booksMap.get(fromId);
            booksMap.delete(fromId);
            if (bookState !== undefined) booksMap.set(toId, bookState);
            currentBookId = toId;
            modal.close();
            syncLoreSaveState();
            feedback.note(`已将世界书「${fromId}」重命名为「${toId}」`);
          } catch (err) {
            showErr(err?.message ?? String(err));
          } finally {
            bookBusy = false;
            syncLoreSaveState();
          }
        },
      });
    }

    function openDeleteBookModal() {
      if (currentBookId === null) return;
      const targetId = currentBookId;
      const cancel = createButton({ el, label: "取消", variant: "ghost" });
      const confirm = createButton({ el, label: "确认删除", variant: "danger" });
      const modal = createModal({
        el,
        title: `删除世界书「${targetId}」`,
        body: el("div", "world-lore-modal-body", `确定从世界包永久删除「${targetId}」（lores/${targetId}.json）？新会话将不再包含该书本。`),
        footer: [cancel, confirm],
        size: "md",
        triggerEl: globalThis.document?.activeElement,
      });
      cancel.onclick = () => modal.close();
      confirm.onclick = async () => {
        confirm.disabled = true;
        cancel.disabled = true;
        bookBusy = true;
        syncLoreSaveState();
        try {
          await api(state.ctx.worldLorebookUrl(targetId), "DELETE");
          booksMap.delete(targetId);
          modal.close();
          const nextId = [...booksMap.keys()].sort((a, b) => a.localeCompare(b))[0] ?? null;
          currentBookId = null;
          switchBook(nextId);
          feedback.note(`已删除世界书「${targetId}」`);
        } catch (err) {
          modal.close();
          feedback.error(`删除失败：${err?.message ?? String(err)}`);
        } finally {
          bookBusy = false;
          syncLoreSaveState();
        }
      };
      globalThis.document?.body?.appendChild(modal.overlay);
    }

    const view = el("div", "world-lore-workbench");
    view.style.setProperty(`--world-lore-width`, `${LORE_WIDTH_DEFAULT}px`);

    // ---- 左栏：搜索 + 启用态筛选 + 新增 + 条目列表 ----
    const side = el("aside", "world-lore-side");
    const sideHead = el("div", "world-lore-side-head");
    const searchInput = createInput({
      el,
      placeholder: "搜索 ID / TAG / 正文",
      ariaLabel: "搜索世界书条目",
      onInput: (value) => {
        searchText = String(value ?? "").trim().toLowerCase();
        renderList();
      },
    });
    searchInput.classList.add("world-lore-search");
    const filter = createSegmented({
      el,
      size: "sm",
      value: "all",
      ariaLabel: "按启用状态筛选条目",
      items: [
        { value: "all", label: "全部" },
        { value: "on", label: "已启用" },
        { value: "off", label: "已停用" },
      ],
      onChange: (value) => {
        filterMode = value;
        renderList();
      },
    });
    filter.root.classList.add("world-lore-filter");
    const addBtn = createButton({
      el,
      label: "+ 新增条目",
      variant: "secondary",
      size: "sm",
      title: "在当前世界书末尾新增一条空白条目",
      onClick: () => addEntry(),
    });
    addBtn.classList.add("world-lore-add");
    sideHead.append(searchInput, filter.root, addBtn);
    const list = el("div", "world-lore-list");
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "世界书条目列表");
    const listEmpty = el("div", "world-lore-side-empty muted", "没有匹配的条目");
    listEmpty.hidden = false;
    side.append(sideHead, list, listEmpty);

    // ---- 中缝：拖动改左栏宽度（偏好持久化）----
    let loreWidth = LORE_WIDTH_DEFAULT;
    const splitter = createSplitter({
      el,
      axis: "horizontal",
      direction: 1,
      min: LORE_WIDTH_MIN,
      max: () =>
        Math.max(LORE_WIDTH_MIN, Math.min(LORE_WIDTH_MAX, Math.round((globalThis.innerWidth ?? 1280) * 0.45))),
      defaultSize: LORE_WIDTH_DEFAULT,
      storageKey: LORE_WIDTH_KEY,
      ariaLabel: "调整世界书条目列表宽度",
      getSize: () => loreWidth,
      setSize: (size) => {
        loreWidth = Number.isFinite(size) ? size : LORE_WIDTH_DEFAULT;
        view.style.setProperty(`--world-lore-width`, `${loreWidth}px`);
      },
    });
    splitter.root.classList.add("world-lore-splitter");

    // ---- 右栏：选中条目详情 ----
    const detail = el("section", "world-lore-detail");
    view.append(side, splitter.root, detail);
    pane.append(bar.root, bookBar, feedback.root, view);

    function entryOf(uid) {
      return activeEntries().find((entry) => entry.uid === uid) ?? null;
    }

    function isFiltered() {
      return searchText !== "" || filterMode !== "all";
    }

    function visibleEntries() {
      return activeEntries().filter((entry) => {
        if (filterMode === "on" && !entry.enabled) return false;
        if (filterMode === "off" && entry.enabled) return false;
        if (searchText === "") return true;
        const haystack = `${entry.id}\n${entry.content}\n${entry.tags.map((tag) => tag.name).join(" ")}`.toLowerCase();
        return haystack.includes(searchText);
      });
    }

    /** 移动条目并按顺序重分配等距 order（0, 10, 20...）以维持确定性排序。 */
    function moveEntryToIndex(fromIndex, toIndex) {
      const listNow = activeEntries();
      if (fromIndex < 0 || toIndex < 0 || fromIndex >= listNow.length || toIndex >= listNow.length) return;
      if (fromIndex === toIndex) return;
      const [moved] = listNow.splice(fromIndex, 1);
      listNow.splice(toIndex, 0, moved);
      listNow.forEach((item, idx) => {
        item.order = idx * 10;
      });
      renderList();
      if (selectedUid === moved.uid) renderDetail();
      syncLoreSaveState();
    }

    function refreshRowRefs(refs, entry) {
      refs.idEl.textContent = entry.id.trim() === "" ? "（未命名）" : entry.id;
      refs.idEl.classList.toggle("is-placeholder", entry.id.trim() === "");
      refs.orderEl.textContent = `#${entry.order}`;
      refs.metaEl.textContent = `${entry.tags.length} TAG`;
      refs.summaryEl.textContent = firstLineSummary(entry.content) || "（正文为空）";
      refs.badgeEl.textContent = entry.enabled ? "启用" : "停用";
      refs.badgeEl.classList.toggle("is-on", entry.enabled);
      refs.badgeEl.classList.toggle("is-off", !entry.enabled);
    }

    function refreshRow(entry) {
      const refs = rows.get(entry.uid);
      if (refs !== undefined) refreshRowRefs(refs, entry);
    }

    function applyActive() {
      for (const [uid, refs] of rows) {
        const active = uid === selectedUid;
        refs.row.classList.toggle("is-active", active);
        refs.mainBtn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }

    function renderRow(entry, index, totalCount, filtered) {
      const row = el("div", "world-lore-item");
      row.draggable = !filtered;

      const mainBtn = el("button", "world-lore-item-main");
      mainBtn.type = "button";
      mainBtn.setAttribute("aria-pressed", "false");
      const top = el("span", "world-lore-item-top");
      const idGroup = el("span", "world-lore-item-id-group");
      const orderEl = el("span", "world-lore-order-badge");
      const idEl = el("span", "world-lore-item-id");
      idGroup.append(orderEl, idEl);
      const badgeEl = el("span", "world-lore-badge");
      top.append(idGroup, badgeEl);
      const metaEl = el("span", "world-lore-item-meta");
      const summaryEl = el("span", "world-lore-item-summary");
      mainBtn.append(top, metaEl, summaryEl);
      mainBtn.onclick = () => select(entry.uid);

      const ops = el("div", "world-lore-item-ops");
      const upBtn = createButton({
        el,
        label: "↑",
        variant: "ghost",
        size: "sm",
        disabled: filtered || index === 0,
        title: filtered ? "筛选模式下禁用排序调整" : "上移",
        ariaLabel: "上移条目",
        onClick: () => moveEntryToIndex(index, index - 1),
      });
      const downBtn = createButton({
        el,
        label: "↓",
        variant: "ghost",
        size: "sm",
        disabled: filtered || index >= totalCount - 1,
        title: filtered ? "筛选模式下禁用排序调整" : "下移",
        ariaLabel: "下移条目",
        onClick: () => moveEntryToIndex(index, index + 1),
      });
      ops.append(upBtn, downBtn);

      if (!filtered) {
        row.ondragstart = (e) => {
          dragUid = entry.uid;
          row.classList.add("is-dragging");
          e.dataTransfer?.setData?.("text/plain", entry.uid);
        };
        row.ondragover = (e) => {
          if (dragUid === null || dragUid === entry.uid) return;
          e.preventDefault();
          row.classList.add("is-drop-target");
        };
        row.ondragleave = () => {
          row.classList.remove("is-drop-target");
        };
        row.ondrop = (e) => {
          e.preventDefault();
          row.classList.remove("is-drop-target");
          if (dragUid === null || dragUid === entry.uid) return;
          const listNow = activeEntries();
          const fromIdx = listNow.findIndex((x) => x.uid === dragUid);
          const toIdx = listNow.findIndex((x) => x.uid === entry.uid);
          dragUid = null;
          moveEntryToIndex(fromIdx, toIdx);
        };
        row.ondragend = () => {
          dragUid = null;
          row.classList.remove("is-dragging");
          for (const r of rows.values()) r.row.classList.remove("is-drop-target");
        };
      }

      row.append(mainBtn, ops);
      const refs = { row, mainBtn, idEl, orderEl, badgeEl, metaEl, summaryEl };
      rows.set(entry.uid, refs);
      refreshRowRefs(refs, entry);
      return row;
    }

    /** 重渲列表：保留左栏滚动位（增删/筛选/搜索都不跳顶）。 */
    function renderList() {
      const top = list.scrollTop;
      list.textContent = "";
      rows.clear();
      addBtn.disabled = currentBookId === null || bookBusy || loreSaving;
      const filtered = isFiltered();
      const items = visibleEntries();
      items.forEach((entry, idx) => list.appendChild(renderRow(entry, idx, items.length, filtered)));
      listEmpty.textContent =
        currentBookId === null
          ? "暂无世界书，请先在上方新建"
          : activeEntries().length === 0
            ? "当前世界书为空，点上方「+ 新增条目」"
            : "没有匹配的条目";
      listEmpty.hidden = items.length > 0;
      list.scrollTop = top;
      applyActive();
    }

    function select(uid) {
      if (selectedUid === uid) return;
      selectedUid = uid;
      applyActive();
      renderDetail();
    }

    function addEntry() {
      if (currentBookId === null) return;
      const listNow = activeEntries();
      nextUid += 1;
      const maxOrder = listNow.reduce((m, item) => Math.max(m, item.order ?? 0), -10);
      const entry = {
        uid: `lore-new-${nextUid}`,
        id: "",
        content: "",
        order: listNow.length === 0 ? 0 : maxOrder + 10,
        enabled: true,
        tags: [],
      };
      listNow.push(entry);
      selectedUid = entry.uid;
      // 新条目必须在列表里可见：清掉会把空条目筛掉的搜索/筛选（不改用户其它编辑）
      if (searchText !== "") {
        searchText = "";
        searchInput.value = "";
      }
      if (filterMode === "off") {
        filterMode = "all";
        filter.setValue("all", { silent: true });
      }
      renderList();
      renderDetail();
      syncLoreSaveState();
      const refs = rows.get(entry.uid);
      refs?.row?.scrollIntoView?.({ block: "nearest" });
    }

    function removeEntry(entry) {
      const listNow = activeEntries();
      const label = entry.id.trim() === "" ? "（未命名条目）" : entry.id;
      if (!confirmAction(`删除条目「${label}」？保存世界书后生效。`)) return;
      const index = listNow.findIndex((item) => item.uid === entry.uid);
      if (index < 0) return;
      listNow.splice(index, 1);
      if (selectedUid === entry.uid) {
        const next = listNow[index] ?? listNow[index - 1] ?? null;
        selectedUid = next === null ? null : next.uid;
      }
      renderList();
      renderDetail();
      syncLoreSaveState();
    }

    /** 右栏详情：ID / 排序权重 / 启用 / TAG chip 编辑器 / 正文 / 删除。 */
    function renderDetail() {
      detail.textContent = "";
      if (currentBookId === null) {
        detail.appendChild(
          createEmptyState({
            el,
            title: "未选择世界书",
            description: "在上方工具栏点「+ 新建世界书」创建一本世界书后即可编写条目。",
          }),
        );
        return;
      }
      const entry = entryOf(selectedUid);
      if (entry === null) {
        detail.appendChild(
          createEmptyState({
            el,
            title: "未选择条目",
            description: "在左侧选择一条世界书条目，或点「+ 新增条目」开始编写。",
          }),
        );
        return;
      }

      const detailHead = el("div", "world-lore-detail-head");
      const heading = el("div", "world-lore-detail-title");
      const nameEl = el("span", "world-lore-detail-name");
      const metaEl = el("span", "world-lore-detail-meta");
      heading.append(nameEl, metaEl);
      const enableSwitch = createSwitch({
        el,
        checked: entry.enabled,
        label: "启用",
        ariaLabel: "条目启用状态",
        onChange: (checked) => {
          entry.enabled = checked;
          refreshRow(entry);
          syncLoreSaveState();
        },
      });
      enableSwitch.root.classList.add("world-lore-enable");
      detailHead.append(heading, enableSwitch.root);

      function syncHeading() {
        nameEl.textContent = entry.id.trim() === "" ? "（未命名条目）" : entry.id;
        metaEl.textContent = `#${entry.order} · ${entry.content.length} 字 · ${entry.tags.length} TAG`;
      }
      syncHeading();

      // ID + 排序权重（order）同行排列
      const identityRow = el("div", "world-lore-identity-row");
      const idField = el("div", "world-lore-field world-lore-field--id");
      const idInput = createInput({
        el,
        value: entry.id,
        placeholder: "如 city_heiyan（同一世界书内唯一）",
        ariaLabel: "条目 ID",
        onInput: (value) => {
          entry.id = value;
          syncHeading();
          refreshRow(entry);
          syncLoreSaveState();
        },
      });
      idInput.id = `world-lore-id-${entry.uid}`;
      idInput.classList.add("world-lore-id-input");
      const idLabel = el("label", "world-lore-field-label", "条目 ID");
      idLabel.setAttribute("for", idInput.id);
      idField.append(idLabel, idInput);

      const orderField = el("div", "world-lore-field world-lore-field--order");
      const orderInput = createInput({
        el,
        type: "number",
        step: 1,
        value: String(entry.order ?? 0),
        placeholder: "0",
        ariaLabel: "排序权重（order）",
        onInput: (value) => {
          const trimmed = String(value ?? "").trim();
          if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") return;
          const num = Number(trimmed);
          if (!Number.isFinite(num)) return;
          entry.order = num;
          syncHeading();
          refreshRow(entry);
          syncLoreSaveState();
        },
        onChange: (value) => {
          const trimmed = String(value ?? "").trim();
          const parsed = trimmed === "" ? 0 : Number(trimmed);
          const nextOrder = Number.isFinite(parsed) ? parsed : 0;
          entry.order = nextOrder;
          orderInput.value = String(nextOrder);
          activeEntries().sort(compareLoreDrafts);
          syncHeading();
          renderList();
          syncLoreSaveState();
        },
      });
      orderInput.id = `world-lore-order-${entry.uid}`;
      orderInput.classList.add("world-lore-order-input");
      const orderLabel = el("label", "world-lore-field-label", "排序权重（order，升序）");
      orderLabel.setAttribute("for", orderInput.id);
      orderField.append(orderLabel, orderInput);
      identityRow.append(idField, orderField);

      // TAG chip 编辑器
      const tagsField = el("div", "world-lore-field");
      tagsField.appendChild(el("label", "world-lore-field-label", "内容 TAG（决定谁读到这条；等级 1-19）"));
      const tagList = el("div", "world-lore-tag-list");
      const tagFeedback = createFeedback();
      const tagAdd = el("div", "world-lore-tag-add");
      const datalistId = `world-lore-tag-names-${(datalistSeq += 1)}`;
      const tagNameInput = createInput({ el, placeholder: "TAG 名称", ariaLabel: "新 TAG 名称" });
      tagNameInput.setAttribute("list", datalistId);
      const datalist = el("datalist");
      datalist.id = datalistId;
      for (const name of tagNames) {
        const option = el("option");
        option.value = name;
        datalist.appendChild(option);
      }
      const tagLevelSelect = createSelect({
        el,
        options: TAG_LEVEL_OPTIONS,
        value: "1",
        ariaLabel: "新 TAG 等级",
      });
      tagLevelSelect.classList.add("world-lore-tag-level-select");
      const tagAddBtn = createButton({
        el,
        label: "添加 TAG",
        variant: "secondary",
        size: "sm",
        onClick: () => addTag(),
      });
      tagAdd.append(tagNameInput, datalist, tagLevelSelect, tagAddBtn);
      tagsField.append(tagList, tagFeedback.root, tagAdd);

      function renderTagChips() {
        tagList.textContent = "";
        if (entry.tags.length === 0) {
          tagList.appendChild(el("span", "muted", "（未附加 TAG）"));
          return;
        }
        entry.tags.forEach((tag, index) => {
          const chip = el("span", "world-lore-tag-chip");
          chip.appendChild(el("span", "world-lore-tag-name", tag.name));
          chip.appendChild(el("span", "world-lore-tag-level", `Lv${tag.level}`));
          const remove = createButton({
            el,
            label: "×",
            variant: "ghost",
            size: "sm",
            title: `移除 TAG ${tag.name}`,
            ariaLabel: `移除 TAG ${tag.name}`,
            onClick: () => {
              entry.tags.splice(index, 1);
              renderTagChips();
              syncHeading();
              refreshRow(entry);
              syncLoreSaveState();
            },
          });
          remove.classList.add("world-lore-tag-remove");
          chip.appendChild(remove);
          tagList.appendChild(chip);
        });
      }

      function addTag() {
        const name = tagNameInput.value.trim();
        if (name === "") {
          tagFeedback.set("TAG 名称不能为空。", { tone: "error" });
          return;
        }
        if (entry.tags.some((tag) => tag.name === name)) {
          tagFeedback.set(`TAG「${name}」已在列表中。`, { tone: "error" });
          return;
        }
        entry.tags.push({ name, level: normalizeTagLevel(tagLevelSelect.value) });
        tagFeedback.clear();
        tagNameInput.value = "";
        renderTagChips();
        syncHeading();
        refreshRow(entry);
        syncLoreSaveState();
      }

      renderTagChips();

      // 正文
      const contentField = el("div", "world-lore-field world-lore-field--content");
      const contentArea = createInput({
        el,
        type: "textarea",
        rows: 16,
        value: entry.content,
        placeholder: "条目正文（玩家 / 角色读到的那段世界设定）",
        ariaLabel: "条目正文",
        onInput: (value) => {
          entry.content = value;
          syncHeading();
          refreshRow(entry);
          syncLoreSaveState();
        },
      });
      contentArea.id = `world-lore-content-${entry.uid}`;
      contentArea.classList.add("world-lore-content");
      const contentLabel = el("label", "world-lore-field-label", "正文");
      contentLabel.setAttribute("for", contentArea.id);
      contentField.append(contentLabel, contentArea);

      const actions = el("div", "world-lore-detail-actions");
      actions.appendChild(
        createButton({
          el,
          label: "删除条目",
          variant: "danger",
          size: "sm",
          onClick: () => removeEntry(entry),
        }),
      );

      detail.append(detailHead, identityRow, tagsField, contentField, actions);
    }

    /** 保存：整份条目数组 PUT 到当前世界书（不发请求于本地校验失败）。 */
    async function save() {
      if (loreSaving || bookBusy || !isLoreDirty() || currentBookId === null) return;
      const bookId = currentBookId;
      const bookState = booksMap.get(bookId);
      if (bookState === undefined) return;
      feedback.clear();
      const entries = bookState.entries;
      const payload = [];
      let skipped = 0;
      for (const entry of entries) {
        const id = entry.id.trim();
        if (id === "") {
          skipped += 1;
          continue;
        }
        payload.push({
          id: { value: id, tags: [] },
          content: { value: entry.content, tags: entry.tags.map((tag) => ({ name: tag.name, level: tag.level })) },
          order: { value: typeof entry.order === "number" && Number.isFinite(entry.order) ? entry.order : 0, tags: [] },
          enabled: { value: entry.enabled, tags: [] },
        });
      }
      if (entries.length > 0 && payload.length === 0) {
        feedback.error("没有可保存的条目：请填写条目 ID。");
        return;
      }
      loreSaving = true;
      syncLoreSaveState();
      try {
        const resp = await api(state.ctx.worldLorebookUrl(bookId), "PUT", payload);
        entries.sort(compareLoreDrafts);
        bookState.savedSnapshot = loreSnapshotOf(entries);
        renderList();
        renderDetail();
        const suffix = skipped > 0 ? `（跳过 ${skipped} 条未填写 ID 的条目）` : "";
        feedback.note(`${resp?.note ?? "已保存"}${suffix}`);
      } catch (err) {
        feedback.error(`保存失败：${err?.message ?? String(err)}`); // 400（如 ID 重复）原位展示
      } finally {
        loreSaving = false;
        syncLoreSaveState();
      }
    }

    renderList();
    renderDetail();
    syncLoreSaveState();
  }

  // -------------------------------------------------------------------------
  // 子工作区 2：变量结构（思维导图画布；声明树 + TAG 附加合一，双模式）
  // -------------------------------------------------------------------------

  /**
   * 挂载画布工作区：画布编辑器自带工具栏、模式提示与保存钮，页内只铺一个宿主容器。
   * 重建前先销毁旧编辑器——其全局事件监听不随 DOM 移除而解绑。
   */
  function mountVarsPane(pane) {
    disposeCanvasEditor();
    pane.textContent = "";
    const host = el("div", "world-canvas-host");
    pane.appendChild(host);

    const canvasModel = createVarCanvasModel({
      template: cloneJson(state.varsTemplate) ?? {},
      varsTags: cloneJson(state.varsTags) ?? {},
      framework: cloneJson(state.framework ?? {}) ?? {},
      storage: globalThis.localStorage,
      storageKey: `ofair.varCanvasOffsets:${state.ctx.worldSetId}`,
      defaultCollapseSecondLevel: true,
    });
    const canvasEditor = createVarCanvasEditor({
      el,
      model: canvasModel,
      tagNames: state.tagNames,
      modeHint: STRUCT_MODE_HINT[state.mode],
      onSave: async () => saveStructAll(),
      onReload: () => void reloadStruct(),
      onAddTrigger: (info) => {
        if (state.ctx === null) return;
        subnav.setActive("triggers");
        state.triggersEditor?.prefillForVariable?.(info);
      },
      onAddRoute: (info) => {
        if (state.ctx === null) return;
        subnav.setActive("routes");
        state.routesEditor?.prefillRoute?.(info);
      },
    });
    state.canvasModel = canvasModel;
    state.canvasEditor = canvasEditor;
    host.appendChild(canvasEditor.root);
    // 已是可见态：构造期就量到了真实尺寸，之后的切换走 render 重排即可
    if (!pane.hidden) canvasPaneVisibleOnce = true;
  }

  // -------------------------------------------------------------------------
  // 子工作区 3：数值路由（通用/跨角色路由字典，写世界包 world.json）
  // -------------------------------------------------------------------------

  function mountRoutesPane(pane, payload) {
    disposeRoutesEditor();
    if (pane === undefined) return;
    pane.textContent = "";
    const editor = createRoutesEditor({
      el,
      scope: "world",
      onSave: async (nextRoutes) => {
        if (state.ctx === null) return { ok: false, error: "数值路由尚未就绪，请重新进入本页。" };
        try {
          const resp = await api(routesUrlOf(state.ctx), "PUT", nextRoutes);
          state.coreEditor?.syncRoutesFromWorld?.(resp?.routes ?? nextRoutes);
          return { ok: true, note: resp?.note ?? "已保存，修改在新会话生效" };
        } catch (err) {
          return { ok: false, error: `保存失败：${err?.message ?? String(err)}` };
        }
      },
    });
    state.routesEditor = editor;
    pane.appendChild(editor.root);
    editor.load(payload?.routes ?? payload ?? {});
  }

  // -------------------------------------------------------------------------
  // 子工作区 4：触发器（左列表 + 右 DNF 编辑器，写世界包基线）
  // -------------------------------------------------------------------------

  function mountTriggersPane(pane, payload) {
    disposeTriggersEditor();
    if (pane === undefined) return;
    pane.textContent = "";
    const editor = createTriggersEditor({
      el,
      onSave: async (next) => {
        if (state.ctx === null) return { ok: false, error: "触发器尚未就绪，请重新进入本页。" };
        try {
          const resp = await api(triggersUrlOf(state.ctx), "PUT", next);
          return { ok: true, note: resp?.note ?? "已保存，修改在新会话生效" };
        } catch (err) {
          return { ok: false, error: `保存失败：${err?.message ?? String(err)}` };
        }
      },
    });
    state.triggersEditor = editor;
    pane.appendChild(editor.root);
    editor.load(payload);
  }

  // -------------------------------------------------------------------------
  // 子工作区 5：核心设定（world.json / effects.json / progression.json / incident.json）
  // -------------------------------------------------------------------------

  function mountCorePane(pane, payloads) {
    disposeCoreEditor();
    if (pane === undefined) return;
    pane.textContent = "";
    const saveCore = async (endpoint, body, key) => {
      if (state.ctx === null) return { ok: false, error: "核心设定尚未就绪，请重新进入本页。" };
      try {
        const resp = await api(coreFileUrlOf(state.ctx, endpoint), "PUT", body);
        return {
          ok: true,
          [key]: resp?.[key],
          note: resp?.note ?? "已保存，修改在新会话生效",
        };
      } catch (err) {
        return { ok: false, error: `保存失败：${err?.message ?? String(err)}` };
      }
    };
    const editor = createWorldCoreEditor({
      el,
      onSaveWorld: (world) => saveCore("world-instance", { world }, "world"),
      onSaveEffects: (effects) => saveCore("effects", { effects }, "effects"),
      onSaveProgression: (progression) => saveCore("progression", { progression }, "progression"),
      onSaveIncident: (incident) => saveCore("incident", { incident }, "incident"),
    });
    state.coreEditor = editor;
    pane.appendChild(editor.root);
    editor.load(payloads);
  }

  function mountOpeningsPane(pane, payload) {
    disposeOpeningsEditor();
    if (pane === undefined) return;
    pane.textContent = "";
    const editor = createOpeningsEditor({
      el,
      tagNames: state.tagNames,
      onSave: async (openings) => {
        if (state.ctx === null) return { ok: false, error: "开场白尚未就绪，请重新进入本页。" };
        try {
          const resp = await api(openingsUrlOf(state.ctx), "PUT", { openings });
          return {
            ok: true,
            openings: Array.isArray(resp?.openings) ? resp.openings : openings,
            note: resp?.note ?? "已保存，修改在新会话生效",
          };
        } catch (err) {
          return { ok: false, error: `保存失败：${err?.message ?? String(err)}` };
        }
      },
    });
    state.openingsEditor = editor;
    pane.appendChild(editor.root);
    const list = Array.isArray(payload?.openings) ? payload.openings : Array.isArray(payload) ? payload : [];
    editor.load(list, { tagNames: state.tagNames });
  }

  function mountMapsPane(pane, payload) {
    disposeMapsEditor();
    if (pane === undefined) return;
    pane.textContent = "";
    const editor = createMapsEditor({
      el,
      api,
      tagNames: state.tagNames,
      confirm: confirmAction,
      onScaffolded: async () => {
        await reloadStruct();
      },
    });
    state.mapsEditor = editor;
    pane.appendChild(editor.root);
    editor.load({
      setId: state.ctx?.worldSetId ?? "",
      maps: payload?.maps ?? null,
      assets: Array.isArray(payload?.assets) ? payload.assets : [],
      tagNames: state.tagNames,
    });
  }

  // -------------------------------------------------------------------------
  // 加载：切包重载全部子工作区（重新捕获不可变 ctx + epoch 守卫）
  // -------------------------------------------------------------------------

  async function load(setId) {
    const epoch = ++loadEpoch;
    const ctx = createResourceContext({ worldSetId: setId });
    disposeCanvasEditor();
    disposeRoutesEditor();
    disposeTriggersEditor();
    disposeCoreEditor();
    disposeOpeningsEditor();
    disposeMapsEditor();
    state.ctx = ctx;
    state.mode = "pack";
    state.baseRevision = 0;
    state.varsTemplate = null;
    state.varsTags = null;
    state.tagNames = [];
    state.framework = null;
    state.loadFailed = false;
    pageFeedback.clear();
    for (const node of panes.values()) node.textContent = "";
    body.hidden = true;
    noticeSlot.hidden = false;
    noticeSlot.textContent = "";
    noticeSlot.appendChild(createLoadingState({ el, text: `正在加载世界包「${ctx.worldSetId}」…` }));

    try {
      const [worldData, source, routesPayload, triggersPayload, worldInstance, effects, progression, incident, openingsPayload, mapsPayload] =
        await Promise.all([
          api(ctx.worldUrl()),
          probeStructSource(ctx),
          api(routesUrlOf(ctx)),
          api(triggersUrlOf(ctx)),
          api(coreFileUrlOf(ctx, "world-instance")),
          api(coreFileUrlOf(ctx, "effects")),
          api(coreFileUrlOf(ctx, "progression")),
          api(coreFileUrlOf(ctx, "incident")),
          api(openingsUrlOf(ctx)),
          api(mapsUrlOf(ctx)),
        ]);
      if (epoch !== loadEpoch) return;

      applyStructSource(source);

      mountLorePane(panes.get("lore"), worldData);
      mountOpeningsPane(panes.get("openings"), openingsPayload);
      mountVarsPane(panes.get("vars"));
      mountRoutesPane(panes.get("routes"), routesPayload);
      mountTriggersPane(panes.get("triggers"), triggersPayload);
      mountMapsPane(panes.get("maps"), mapsPayload);
      mountCorePane(panes.get("core"), { worldInstance, effects, progression, incident });

      refreshScopeBadge(snapshot);
      noticeSlot.textContent = "";
      noticeSlot.hidden = true;
      body.hidden = false;
    } catch (err) {
      if (epoch !== loadEpoch) return;
      state.ctx = null;
      state.loadFailed = true;
      body.hidden = true;
      noticeSlot.hidden = false;
      noticeSlot.textContent = "";
      noticeSlot.appendChild(
        createErrorState({
          el,
          title: "世界包加载失败",
          message: err?.message ?? String(err),
          code: err?.code,
          onRetry: () => void load(setId),
        }),
      );
      scopeBadge.set({ text: "加载失败", tone: "danger" });
    }
  }

  let sets = [];

  function syncPickerOptions(selectedId) {
    picker.textContent = "";
    for (const setId of sets) {
      const option = el("option", null, setId);
      option.value = setId;
      option.selected = setId === selectedId;
      picker.appendChild(option);
    }
    const hasSet = sets.length > 0 && selectedId !== null && selectedId !== "";
    picker.disabled = !hasSet;
    deleteWorldBtn.disabled = !hasSet;
    if (hasSet) picker.value = selectedId;
  }

  function showNoWorldsState() {
    disposeCanvasEditor();
    disposeRoutesEditor();
    disposeTriggersEditor();
    disposeCoreEditor();
    disposeOpeningsEditor();
    disposeMapsEditor();
    state.ctx = null;
    state.loadFailed = false;
    state.isLoreDirty = () => false;
    for (const node of panes.values()) node.textContent = "";
    pageFeedback.clear();
    subnav.root.hidden = true;
    body.hidden = true;
    syncPickerOptions(null);
    scopeBadge.set({ text: "无世界包", tone: "warning" });
    noticeSlot.hidden = false;
    noticeSlot.textContent = "";
    noticeSlot.appendChild(
      createEmptyState({
        el,
        title: "暂无世界包",
        description: "创建一个空白世界包即可直接开始编辑或开启新会话。",
        action: createButton({
          el,
          label: "新建世界包",
          variant: "primary",
          onClick: () => openCreateWorldModal(),
        }),
      }),
    );
  }

  function openCreateWorldModal() {
    const idInput = createInput({
      el,
      value: "",
      placeholder: "例如：my_world（字母、数字、下划线或连字符）",
      ariaLabel: "新世界包 ID",
    });
    let mode = "blank";
    const modeSeg = createSegmented({
      el,
      items: [
        { value: "blank", label: "空白世界包" },
        { value: "clone", label: "从现有世界包克隆" },
      ],
      value: mode,
      ariaLabel: "创建方式",
      onChange: (next) => {
        mode = next === "clone" ? "clone" : "blank";
        sourceWrap.hidden = mode !== "clone";
        sourceWrap.style.display = mode === "clone" ? "" : "none";
      },
    });
    const sourceSelect = createSelect({
      el,
      options:
        sets.length === 0
          ? [{ value: "", label: "（当前无可供克隆的世界包）", disabled: true }]
          : sets.map((id) => ({ value: id, label: id })),
      value: state.ctx?.worldSetId ?? sets[0] ?? "",
      disabled: sets.length === 0,
      ariaLabel: "源世界包",
    });
    const sourceWrap = el("label", "char-field");
    sourceWrap.append(el("span", "char-field__label", "源世界包"), sourceSelect);
    sourceWrap.hidden = true;
    sourceWrap.style.display = "none";

    const idWrap = el("label", "char-field");
    idWrap.append(el("span", "char-field__label", "世界包 ID"), idInput);
    const modeWrap = el("div", "char-field");
    modeWrap.append(el("span", "char-field__label", "创建方式"), modeSeg.root);
    const errText = el("div", "line-error");
    errText.hidden = true;
    const bodyWrap = el("div", "world-pack-modal-body");
    bodyWrap.append(idWrap, modeWrap, sourceWrap, errText);

    const cancel = createButton({ el, label: "取消", variant: "ghost" });
    const confirm = createButton({ el, label: "创建", variant: "primary" });
    const modal = createModal({
      el,
      title: "新建世界包",
      body: bodyWrap,
      footer: [cancel, confirm],
      size: "md",
      triggerEl: globalThis.document?.activeElement,
    });
    const showErr = (msg) => {
      errText.textContent = msg;
      errText.hidden = !msg;
    };
    const submit = async () => {
      const id = idInput.value.trim();
      if (!LOREBOOK_ID_RE.test(id)) {
        showErr("世界包 ID 非法：只允许字母、数字、下划线或连字符。");
        return;
      }
      if (mode === "clone" && (sets.length === 0 || !sourceSelect.value)) {
        showErr("当前没有可供克隆的世界包，请选择「空白世界包」。");
        return;
      }
      const payload = mode === "clone" ? { id, cloneFrom: sourceSelect.value } : { id };
      confirm.disabled = true;
      cancel.disabled = true;
      showErr("");
      try {
        const resp = await api("/api/worlds", "POST", payload);
        sets = Array.isArray(resp?.sets) ? resp.sets : [...sets, id].sort((a, b) => a.localeCompare(b));
        saveSelectedWorldSet(id);
        syncPickerOptions(id);
        subnav.root.hidden = false;
        modal.close();
        await load(id);
        pageFeedback.note(resp?.note ?? `已创建世界包「${id}」`);
      } catch (err) {
        showErr(err?.message ?? String(err));
      } finally {
        confirm.disabled = false;
        cancel.disabled = false;
      }
    };
    cancel.onclick = () => modal.close();
    confirm.onclick = () => void submit();
    idInput.onkeydown = (e) => {
      if (e?.isComposing || e?.keyCode === 229) return;
      if (e?.key === "Enter") {
        e.preventDefault?.();
        void submit();
      }
    };
    globalThis.document?.body?.appendChild(modal.overlay);
    idInput.focus?.();
  }

  function openDeleteWorldModal() {
    const targetId = state.ctx?.worldSetId ?? picker.value;
    if (!targetId) return;
    const msg = el(
      "p",
      "world-pack-delete-warn",
      `即将永久删除世界包「${targetId}」及其目录内全部文件（角色、世界书、变量结构、提示词等）。此操作不可撤销。`,
    );
    const errText = el("div", "line-error");
    errText.hidden = true;
    const bodyWrap = el("div", "world-pack-modal-body");
    bodyWrap.append(msg, errText);

    const cancel = createButton({ el, label: "取消", variant: "ghost" });
    const confirm = createButton({ el, label: "永久删除", variant: "danger" });
    const modal = createModal({
      el,
      title: `删除世界包「${targetId}」`,
      body: bodyWrap,
      footer: [cancel, confirm],
      size: "sm",
      triggerEl: globalThis.document?.activeElement,
    });
    const submit = async () => {
      confirm.disabled = true;
      cancel.disabled = true;
      errText.hidden = true;
      try {
        const resp = await api(`/api/worlds/${encodeURIComponent(targetId)}`, "DELETE");
        sets = Array.isArray(resp?.sets) ? resp.sets : sets.filter((id) => id !== targetId);
        modal.close();
        if (sets.length === 0) {
          showNoWorldsState();
          return;
        }
        const nextSet = sets[0];
        saveSelectedWorldSet(nextSet);
        syncPickerOptions(nextSet);
        subnav.root.hidden = false;
        await load(nextSet);
        pageFeedback.note(resp?.note ?? `已删除世界包「${targetId}」`);
      } catch (err) {
        errText.textContent = err?.message ?? String(err);
        errText.hidden = false;
      } finally {
        confirm.disabled = false;
        cancel.disabled = false;
      }
    };
    cancel.onclick = () => modal.close();
    confirm.onclick = () => void submit();
    globalThis.document?.body?.appendChild(modal.overlay);
  }

  picker.onchange = () => {
    if (
      hasUnsavedChanges() &&
      !confirmAction("世界书、变量结构、数值路由、触发器、地图或核心设定有未保存的修改，切换世界包将丢失这些改动。确定切换？")
    ) {
      picker.value = state.ctx?.worldSetId ?? picker.value;
      return;
    }
    saveSelectedWorldSet(picker.value);
    void load(picker.value);
  };

  // ---- 世界包列表 → 选择器 ----
  try {
    const data = await api("/api/worlds");
    sets = Array.isArray(data?.sets) ? data.sets : [];
  } catch (err) {
    setTopbarSlot({});
    throw err;
  }

  // ---- 离开提醒：页内切换由守卫拦截，关闭 / 刷新浏览器由 beforeunload 兜底 ----
  globalThis.addEventListener?.("beforeunload", onBeforeUnload);
  setBeforeLeave(() => {
    if (!hasUnsavedChanges()) {
      cleanupPage();
      return true;
    }
    if (confirmAction("世界书、变量结构、数值路由、触发器、地图或核心设定有未保存的修改，离开页面将丢失这些改动。确定离开？")) {
      cleanupPage();
      return true;
    }
    return false;
  });

  // ---- 会话状态订阅：作用域徽章；页面卸载后自动退订并销毁画布 ----
  unsubscribe = subscribeSessionState((sessionState) => {
    snapshot = sessionState;
    if (root.isConnected) {
      wasConnected = true;
    } else if (wasConnected) {
      cleanupPage();
      return;
    }
    if (sets.length > 0) refreshScopeBadge(sessionState);
  });

  if (sets.length === 0) {
    showNoWorldsState();
    return;
  }
  const initialSet = loadSelectedWorldSet(sets, sets[0]) ?? sets[0];
  syncPickerOptions(initialSet);
  subnav.root.hidden = false;
  await load(initialSet);
}
