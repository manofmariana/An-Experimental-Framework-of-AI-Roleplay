/**
 * 世界页坐标地图画布编辑器 DOM 层（el / api 注入，import 期零副作用，零 innerHTML）。
 *
 * 布局：
 * - 顶栏：地图切换/新建/删除、四模式绘图分段开关、路径绑定与模板脚手架弹窗、脏态徽标、保存/还原；
 * - 中间画布：SVG 坐标系（底图或网格、按 depth 升序渲染区域多边形与 Lv 标签、拖拽绘矩形/逐点闭合多边形、
 *   拖拽移动地点节点、右下角实时悬浮坐标）；
 * - 右侧属性面板：未选中时编辑地图属性与背景底图管理（上传/选择/删除）；选中区域或地点时编辑对应字段、
 *   防成环父区域下拉、顶点坐标表、继承 level 预览与内容侧 TAG；底部附层级缩进快捷跳转列表。
 *
 * 暴露：{ root, load, isDirty, setTagNames, dispose }。
 */
import {
  createBadge,
  createButton,
  createEmptyState,
  createInput,
  createModal,
  createSegmented,
  createSelect,
} from "../ui/index.js";
import {
  calibrateScaleFromTwoPoints,
  computeScaleBarSpec,
  computeClientRegionLevelPreview,
  createMapsModel,
  formatMapDistanceValue,
  formatMapSpeedValue,
  getDescendantMapIds,
  getDescendantRegionIds,
  makeRectPolygon,
  polygonToSvgPoints,
  polylineToSvgPoints,
  regionDepth,
} from "./maps-model.js";
import {
  projectPointOntoSegment,
  snapPointToMapTargets,
  validateRegionPolygonGeometry,
} from "./map-geometry.js";
import {
  clientPointToMapPoint,
  clampMapViewport,
  computeMapLabelLayout,
  createMapViewport,
  normalizeMapLayerVisibility,
  panMapViewportBy,
  viewportDisplayScale,
  viewportToViewBox,
  zoomMapViewportAt,
} from "./map-label-layout.js";
import {
  analyzeMapTopology,
  resolveRoadPoints,
} from "./map-topology.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const EDITOR_LAYER_OPTIONS = [
  { key: "regionBounds", label: "区域边界" },
  { key: "regionLabels", label: "区域名称" },
  { key: "parentRegionLabels", label: "父区域水印" },
  { key: "roads", label: "道路" },
  { key: "roadLabels", label: "道路名称" },
  { key: "locationLabels", label: "地点名称" },
  { key: "levelBadges", label: "Lv. 徽标" },
];

const TAG_LEVEL_OPTIONS = Array.from({ length: 19 }, (_, index) => {
  const level = index + 1;
  return { value: String(level), label: `Lv${level}` };
});

let mapsDatalistSeq = 0;

function confirmFallback(message) {
  const ask = typeof globalThis.confirm === "function" ? globalThis.confirm : null;
  return ask === null ? true : ask(message);
}

function createSvgEl(el, tag, attrs = null, text = null) {
  const doc = typeof globalThis === "object" ? globalThis.document : undefined;
  const node =
    typeof doc?.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, tag)
      : el(tag);
  if (attrs && typeof node?.setAttribute === "function") {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      node.setAttribute(k, String(v));
    }
  }
  if (text !== null && text !== undefined) {
    node.textContent = String(text);
  }
  return node;
}

function assetUrlOf(setId, filename) {
  return `/api/worlds/${encodeURIComponent(setId)}/map-assets/${encodeURIComponent(filename)}`;
}

function sortRegionsByDepth(map) {
  const regions = Array.isArray(map?.regions) ? [...map.regions] : [];
  const depthCache = new Map();
  for (const r of regions) {
    depthCache.set(r.id, Math.max(0, regionDepth(map, r.id)));
  }
  return regions.sort((a, b) => {
    const diff = (depthCache.get(a.id) ?? 0) - (depthCache.get(b.id) ?? 0);
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

function formatCoord(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function buildSegmentArrowPoints(a, b, size) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const tipX = mx + ux * size * 0.7;
  const tipY = my + uy * size * 0.7;
  const baseX = mx - ux * size * 0.55;
  const baseY = my - uy * size * 0.55;
  const halfW = size * 0.55;
  return `${roundCoord(tipX)},${roundCoord(tipY)} ${roundCoord(baseX + nx * halfW)},${roundCoord(baseY + ny * halfW)} ${roundCoord(baseX - nx * halfW)},${roundCoord(baseY - ny * halfW)}`;
}

function parseAbilityCsv(raw) {
  return String(raw ?? "")
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (typeof globalThis.FileReader !== "function") {
      reject(new Error("当前环境不支持读取本地图片文件"));
      return;
    }
    const reader = new globalThis.FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

/**
 * 创建坐标地图画布编辑器。
 * @param {{
 *   el: Function,
 *   api: Function,
 *   tagNames?: string[],
 *   confirm?: (message: string) => boolean,
 *   onScaffolded?: ((resp: any) => void | Promise<void>) | null,
 * }} deps
 */
export function createMapsEditor({
  el,
  api,
  tagNames = [],
  abilityNames = [],
  confirm = confirmFallback,
  onScaffolded = null,
}) {
  const root = el("div", "maps-editor");
  root.tabIndex = -1;
  const datalistId = `maps-tag-list-${++mapsDatalistSeq}`;
  const datalist = el("datalist");
  datalist.id = datalistId;
  const abilityDatalistId = `maps-ability-list-${mapsDatalistSeq}`;
  const abilityDatalist = el("datalist");
  abilityDatalist.id = abilityDatalistId;

  const model = createMapsModel(null);
  let currentSetId = "";
  let assets = [];
  let tagCandidates = Array.isArray(tagNames) ? [...tagNames] : [];
  let abilityCandidates = Array.isArray(abilityNames) ? [...abilityNames] : [];
  let tool = "select"; // select | rect | polygon | road | location
  let feedbackState = { tone: "", text: "" };
  let saving = false;
  let uploading = false;
  let disposed = false;

  // 绘图 / 拖拽瞬态
  let polyDraft = []; // { x, y }[]
  let roadDraft = []; // { x, y }[]
  let rectDrag = null; // { startX, startY, currX, currY }
  let locDrag = null; // { locId, offsetX, offsetY }
  let roadVertexDrag = null; // { roadId, index, moved }
  let junctionDrag = null; // { mapId, junctionId, offsetX, offsetY, moved }
  let regionVertexDrag = null; // { mapId, regionId, index, moved, offsetX, offsetY, fromInsert }
  let regionTranslateDrag = null; // { mapId, regionId, startX, startY, startPolygon, moved }
  let regionSnap = null; // 当前顶点拖拽命中的吸附结果
  let polySnap = null; // 多边形绘制悬停命中的吸附结果
  let snapEnabled = true;
  let hoveredVertexIndex = null;
  let regionOverlayRefs = null;
  let snapIndicatorRef = null;
  let regionGeometryWarningEl = null;
  let lastFeedbackGeometryWarning = "";
  const regionVertexEls = new Map();
  const regionVertexRowEls = new Map();
  const regionVertexInputRefs = new Map();
  let hoverCoord = null; // { x, y } | null
  let layerVisibility = normalizeMapLayerVisibility();
  let layerMenuOpen = false;
  let viewport = null;
  let viewportMapId = null;
  let hoveredEntity = null;
  let labelContext = null;
  let panGesture = null;
  let suppressNextClick = false;
  let spaceHeld = false;
  let topologyPanelOpen = true;
  let testRoute = null; // { mapId, from, to, loading, result }
  let testRouteEpoch = 0;
  let roadRenderRefs = new Map();
  let topoBoundLocEls = new Map();
  let topoIsolatedEls = new Map();

  // 两点标定与比例尺标尺瞬态
  let calibration = null; // { mapId, first: {x,y}|null, second: {x,y}|null, hover: {x,y}|null } | null
  let calibrationGroup = null;
  let calibrationModal = null;
  let calibrationKeyCleanup = null;
  let scaleBarState = null; // { bar, line, label, map, svg, width, height }
  let scaleBarRaf = null;
  let scaleBarResizeCleanup = null;

  // 外部监听清理句柄（dispose 时移除）
  let activeCleanup = null;
  const editorWindow = typeof globalThis === "object" ? globalThis.window : undefined;
  function isEditableTarget(target) {
    if (!target) return false;
    const tag = String(target.tagName ?? "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return target.isContentEditable === true;
  }
  const onEditorSpaceDown = (ev) => {
    if (ev?.isComposing) return;
    if (isEditableTarget(ev?.target)) return;
    if (root?.isConnected === false) return;
    if (ev?.key === "Escape" && tool === "testRoute" && testRoute !== null) {
      clearTestRouteState();
      setFeedback("info", "已清除试算路径。");
      renderCanvas();
      renderFeedback();
      return;
    }
    if (ev?.key === " ") {
      if (calibration !== null) return;
      spaceHeld = true;
      currentSvg?.classList?.add?.("is-pan-ready");
      ev.preventDefault?.();
      return;
    }
    if (ev?.key === "Escape" && layerMenuOpen) {
      layerMenuOpen = false;
      renderCanvas();
    }
  };
  const onEditorSpaceUp = (ev) => {
    if (ev?.key !== " ") return;
    spaceHeld = false;
    currentSvg?.classList?.remove?.("is-pan-ready");
  };
  const onEditorWindowBlur = () => {
    spaceHeld = false;
    currentSvg?.classList?.remove?.("is-pan-ready");
  };
  const onEditorHistoryKeyDown = (ev) => {
    if (ev?.isComposing || ev?.keyCode === 229) return;
    if (!(ev?.ctrlKey === true || ev?.metaKey === true) || ev?.altKey === true) return;
    if (isEditableTarget(ev?.target)) return;
    if (root?.isConnected === false) return;
    const key = typeof ev?.key === "string" ? ev.key.toLowerCase() : "";
    if (key === "z") {
      if (ev.shiftKey === true) {
        if (!model.canRedo()) return;
        ev.preventDefault?.();
        handleRedo();
      } else {
        if (!model.canUndo()) return;
        ev.preventDefault?.();
        handleUndo();
      }
    } else if (key === "y" && ev.shiftKey !== true) {
      if (!model.canRedo()) return;
      ev.preventDefault?.();
      handleRedo();
    }
  };
  editorWindow?.addEventListener?.("keydown", onEditorSpaceDown);
  editorWindow?.addEventListener?.("keydown", onEditorHistoryKeyDown);
  editorWindow?.addEventListener?.("keyup", onEditorSpaceUp);
  editorWindow?.addEventListener?.("blur", onEditorWindowBlur);

  function clearActiveListeners() {
    if (typeof activeCleanup === "function") {
      activeCleanup();
      activeCleanup = null;
    }
  }

  function syncDatalist() {
    datalist.textContent = "";
    for (const name of tagCandidates) {
      if (typeof name !== "string" || name.trim() === "") continue;
      const option = el("option");
      option.value = name;
      datalist.appendChild(option);
    }
  }
  function syncAbilityDatalist() {
    abilityDatalist.textContent = "";
    for (const name of abilityCandidates) {
      if (typeof name !== "string" || name.trim() === "") continue;
      const option = el("option");
      option.value = name;
      abilityDatalist.appendChild(option);
    }
  }
  syncDatalist();
  syncAbilityDatalist();

  // ---- 固定骨架：顶栏 / 反馈条 / 主体（画布 + 右侧属性面板）----
  const toolbar = el("div", "maps-editor__toolbar");
  const toolbarLeft = el("div", "maps-editor__toolbar-group");
  const toolbarCenter = el("div", "maps-editor__toolbar-group");
  const toolbarRight = el("div", "maps-editor__toolbar-group");

  const mapSelect = createSelect({ el, options: [], ariaLabel: "选择要编辑的地图" });
  mapSelect.classList.add("maps-editor__map-select");
  mapSelect.onchange = () => {
    cancelDrawing();
    resetViewportState();
    model.selectMap(mapSelect.value || null);
    renderAll();
  };

  const addMapBtn = createButton({
    el,
    label: "+ 新建地图",
    variant: "secondary",
    size: "sm",
    onClick: () => {
      cancelDrawing();
      resetViewportState();
      model.pushHistorySnapshot("新建地图");
      model.addMap({});
      setFeedback("ok", "已新建地图（请记得保存地图）。");
      renderAll();
    },
  });

  const deleteMapBtn = createButton({
    el,
    label: "删除当前图",
    variant: "danger",
    size: "sm",
    onClick: () => {
      const map = model.getSelectedMap();
      if (!map) return;
      if (!confirm(`确定删除地图「${map.name || map.id}」及其全部区域与地点？`)) return;
      cancelDrawing();
      model.pushHistorySnapshot("删除地图");
      model.deleteMap(map.id);
      resetViewportState();
      setFeedback("ok", `已移除地图「${map.name || map.id}」（保存后生效）。`);
      renderAll();
    },
  });

  toolbarLeft.append(mapSelect, addMapBtn, deleteMapBtn);

  const toolSeg = createSegmented({
    el,
    items: [
      { value: "select", label: "选择 / 拖拽" },
      { value: "rect", label: "绘制矩形区域" },
      { value: "polygon", label: "绘制多边形区域" },
      { value: "road", label: "绘制道路" },
      { value: "location", label: "放置地点" },
      { value: "testRoute", label: "试算寻路" },
    ],
    value: tool,
    size: "sm",
    ariaLabel: "地图编辑工具",
    onChange: (next) => {
      cancelDrawing();
      tool = next || "select";
      updateToolCursor();
      renderCanvas();
      renderFeedback();
    },
  });

  const bindingsBtn = createButton({
    el,
    label: "路径绑定与模板脚手架",
    variant: "secondary",
    size: "sm",
    onClick: () => openBindingsModal(),
  });

  const travelBtn = createButton({
    el,
    label: "旅途设置",
    variant: "secondary",
    size: "sm",
    onClick: () => openTravelModal(),
  });

  const topologyBtn = createButton({
    el,
    label: "拓扑诊断",
    variant: "secondary",
    size: "sm",
    title: "展开或收起道路拓扑诊断面板",
    onClick: () => {
      topologyPanelOpen = !topologyPanelOpen;
      syncTopologyToggle();
      renderTopologyDiagnostics();
      renderCanvas();
    },
  });
  topologyBtn.classList.add("maps-editor__topology-btn");
  topologyBtn.setAttribute?.("aria-pressed", topologyPanelOpen ? "true" : "false");
  if (topologyPanelOpen) topologyBtn.classList.add("is-active");

  toolbarCenter.append(toolSeg.root, bindingsBtn, travelBtn, topologyBtn);

  const dirtyBadge = createBadge({ el, text: "已同步", tone: "neutral" });
  const resetBtn = createButton({
    el,
    label: "还原",
    variant: "ghost",
    size: "sm",
    onClick: () => {
      if (!model.isDirty()) return;
      if (!confirm("确定放弃当前所有未保存的地图修改？")) return;
      cancelDrawing();
      model.reset();
      resetViewportState();
      setFeedback("info", "已还原到上次保存状态。");
      renderAll();
    },
  });
  const saveBtn = createButton({
    el,
    label: "保存地图",
    variant: "primary",
    size: "sm",
    onClick: () => void handleSave(),
  });

  const undoBtn = createButton({
    el,
    label: "撤销",
    variant: "secondary",
    size: "sm",
    title: "撤销上一步操作 (Ctrl+Z)",
    ariaLabel: "撤销",
    disabled: true,
    onClick: () => handleUndo(),
  });
  undoBtn.classList.add("maps-editor__history-btn", "maps-editor__history-btn--undo");
  const redoBtn = createButton({
    el,
    label: "重做",
    variant: "secondary",
    size: "sm",
    title: "重做已撤销的操作 (Ctrl+Y / Ctrl+Shift+Z)",
    ariaLabel: "重做",
    disabled: true,
    onClick: () => handleRedo(),
  });
  redoBtn.classList.add("maps-editor__history-btn", "maps-editor__history-btn--redo");

  toolbarRight.append(undoBtn, redoBtn, dirtyBadge.root, resetBtn, saveBtn);
  toolbar.append(toolbarLeft, toolbarCenter, toolbarRight);

  const unsubscribeModel = model.subscribe(() => {
    syncDirtyUi();
  });

  const feedbackBar = el("div", "maps-editor__feedback");
  feedbackBar.hidden = true;

  const topologyPanel = el("div", "maps-topology-panel");

  const body = el("div", "maps-editor__body");
  const canvasPane = el("div", "maps-editor__canvas-pane");
  const inspectorPane = el("div", "maps-editor__inspector");
  body.append(canvasPane, inspectorPane);

  inspectorPane.addEventListener?.("focusin", (ev) => {
    if (!isEditableTarget(ev?.target)) return;
    model.pushHistorySnapshot();
  });

  const coordsReadout = el("div", "map-canvas__coords", "坐标：—");

  root.append(datalist, abilityDatalist, toolbar, feedbackBar, topologyPanel, body);

  // 当前 SVG 引用（拖拽与悬浮坐标计算使用）
  let currentSvg = null;
  let rectPreviewEl = null;
  let polyPreviewGroup = null;
  let roadPreviewGroup = null;
  let locDragGroup = null;

  root.addEventListener?.("keydown", (ev) => {
    if (ev?.isComposing || ev?.keyCode === 229) return;
    const tag = String(ev?.target?.tagName ?? "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (ev.key === " " && calibration === null) {
      spaceHeld = true;
      currentSvg?.classList?.add?.("is-pan-ready");
      ev.preventDefault?.();
      return;
    }
    if (ev.key === "Escape" && tool === "testRoute") {
      if (testRoute !== null) {
        clearTestRouteState();
        setFeedback("info", "已清除试算路径。");
        renderCanvas();
        renderFeedback();
      }
      return;
    }
    if (ev.key === "Escape" && layerMenuOpen) {
      layerMenuOpen = false;
      renderCanvas();
      return;
    }
    if (tool === "road" && roadDraft.length > 0) {
      if (ev.key === "Enter" && roadDraft.length >= 2) {
        ev.preventDefault?.();
        finishRoadDraft();
      } else if (ev.key === "Escape") {
        ev.preventDefault?.();
        roadDraft = [];
        renderCanvas();
        renderFeedback();
      }
    } else if (tool === "polygon" && polyDraft.length > 0) {
      if (ev.key === "Enter" && polyDraft.length >= 3) {
        ev.preventDefault?.();
        finishPolygonDraft();
      } else if (ev.key === "Escape") {
        ev.preventDefault?.();
        polyDraft = [];
        renderCanvas();
        renderFeedback();
      }
    }
  });

  function setFeedback(tone, text) {
    feedbackState = { tone: tone || "", text: text || "" };
    renderFeedback();
  }

  function syncDirtyUi() {
    const dirty = model.isDirty();
    dirtyBadge.set({
      text: dirty ? "未保存" : "已同步",
      tone: dirty ? "warning" : "neutral",
    });
    resetBtn.disabled = !dirty || saving;
    saveBtn.disabled = saving || !currentSetId;
    syncHistoryUi();
  }

  function syncHistoryUi() {
    undoBtn.disabled = saving || !model.canUndo();
    redoBtn.disabled = saving || !model.canRedo();
  }

  function updateToolCursor() {
    if (!currentSvg) return;
    currentSvg.setAttribute("data-tool", tool);
  }

  function cancelDrawing() {
    clearActiveListeners();
    cancelCalibration();
    panGesture = null;
    clearTestRouteState();
    polyDraft = [];
    roadDraft = [];
    rectDrag = null;
    locDrag = null;
    roadVertexDrag = null;
    junctionDrag = null;
    regionVertexDrag = null;
    regionTranslateDrag = null;
    regionSnap = null;
    polySnap = null;
    hoveredVertexIndex = null;
    hideSnapIndicator();
    rectPreviewEl = null;
    polyPreviewGroup = null;
    roadPreviewGroup = null;
    locDragGroup = null;
  }

  function resetViewportState() {
    viewport = null;
    viewportMapId = null;
    hoveredEntity = null;
    layerMenuOpen = false;
  }

  function detachCalibrationKeydown() {
    if (typeof calibrationKeyCleanup === "function") {
      calibrationKeyCleanup();
      calibrationKeyCleanup = null;
    }
  }

  function resetCalibrationState() {
    detachCalibrationKeydown();
    calibration = null;
    calibrationGroup = null;
  }

  function cancelCalibration() {
    const modal = calibrationModal;
    calibrationModal = null;
    resetCalibrationState();
    if (modal && typeof modal.close === "function") modal.close();
  }

  function exitCalibration({ feedback = null, rerender = true } = {}) {
    const modal = calibrationModal;
    calibrationModal = null;
    resetCalibrationState();
    if (modal && typeof modal.close === "function") modal.close();
    if (feedback !== null && feedback !== undefined) {
      feedbackState = { tone: feedback.tone || "", text: feedback.text || "" };
    }
    if (rerender) {
      renderCanvas();
      renderFeedback();
    }
  }

  function clearTestRouteState() {
    testRouteEpoch += 1;
    testRoute = null;
  }

  function formatTestRouteSummary(result) {
    const unit =
      result?.distanceUnit === "m" || result?.distanceUnit === "km" ? result.distanceUnit : null;
    const distanceText = unit
      ? formatMapDistanceValue(result.totalDistance, unit)
      : formatCoord(result?.totalDistance);
    const speedText = unit
      ? formatMapSpeedValue(result.speed, unit)
      : formatCoord(result?.speed);
    return `试算寻路：距离 ${distanceText} · 速度 ${speedText} · 预计 ${formatCoord(result?.travelMinutes)} 分钟`;
  }

  function testRouteFeedback() {
    if (tool !== "testRoute" || testRoute === null) return null;
    if (testRoute.loading) return { tone: "", text: "试算寻路：正在计算路线…" };
    if (testRoute.result) {
      if (testRoute.result.ok === true) {
        return { tone: "ok", text: formatTestRouteSummary(testRoute.result) };
      }
      return {
        tone: "error",
        text: `试算寻路失败：${testRoute.result.reason ?? "未知原因"}`,
      };
    }
    if (testRoute.from) {
      return {
        tone: "",
        text: `试算寻路：已选择起点 (${formatCoord(testRoute.from.x)}, ${formatCoord(testRoute.from.y)})，请点击终点（点击地点可直接取地点坐标，Esc 清除）。`,
      };
    }
    return null;
  }

  async function runTestRoute(map, from, to) {
    const epoch = ++testRouteEpoch;
    testRoute = { mapId: map.id, from: { ...from }, to: { ...to }, loading: true, result: null };
    renderCanvas();
    renderFeedback();
    if (!currentSetId) {
      if (disposed || epoch !== testRouteEpoch) return;
      testRoute = {
        ...testRoute,
        loading: false,
        result: { ok: false, reason: "当前未绑定世界包，无法试算寻路" },
      };
      renderCanvas();
      renderFeedback();
      return;
    }
    try {
      const resp = await api(
        `/api/worlds/${encodeURIComponent(currentSetId)}/maps/preview-route`,
        "POST",
        {
          mapId: map.id,
          from: { x: from.x, y: from.y },
          to: { x: to.x, y: to.y },
          registry: model.toPayload(),
        },
      );
      if (disposed || epoch !== testRouteEpoch) return;
      if (!testRoute || testRoute.mapId !== map.id) return;
      testRoute = {
        ...testRoute,
        loading: false,
        result: resp ?? { ok: false, reason: "未返回路线测算结果" },
      };
    } catch (err) {
      if (disposed || epoch !== testRouteEpoch) return;
      if (!testRoute || testRoute.mapId !== map.id) return;
      testRoute = {
        ...testRoute,
        loading: false,
        result: { ok: false, reason: err?.message ?? String(err) },
      };
    }
    renderCanvas();
    renderFeedback();
  }

  function handleTestRouteClick(map, point) {
    if (
      testRoute === null ||
      testRoute.mapId !== map.id ||
      testRoute.to !== null ||
      testRoute.result !== null ||
      testRoute.loading
    ) {
      clearTestRouteState();
      testRoute = {
        mapId: map.id,
        from: { x: point.x, y: point.y },
        to: null,
        loading: false,
        result: null,
      };
      renderCanvas();
      renderFeedback();
      return;
    }
    const from = testRoute.from;
    if (!from) return;
    void runTestRoute(map, from, point);
  }

  function renderFeedback() {
    feedbackBar.textContent = "";
    const activeRegion = getSelectedRegion();
    const activeGeometry = activeRegion ? validateRegionPolygonGeometry(activeRegion.polygon) : null;
    const regionWarning = activeGeometry && activeGeometry.ok === false ? activeGeometry.warnings.join("；") : "";
    lastFeedbackGeometryWarning = regionWarning;
    const routeMessage = testRouteFeedback();
    const hasMsg = Boolean(routeMessage?.text) || Boolean(feedbackState.text) || Boolean(regionWarning);
    const isCalibrating = calibration !== null;
    const isDrawingPoly = tool === "polygon" && polyDraft.length > 0;
    const isPolyMode = tool === "polygon" && !isDrawingPoly && model.getSelectedMap() !== null;
    const isDrawingRoad = tool === "road" && roadDraft.length > 0;
    const isRoadMode = tool === "road" && !isDrawingRoad && model.getSelectedMap() !== null;
    const isRectMode = tool === "rect" && model.getSelectedMap() !== null;
    const isLocMode = tool === "location" && model.getSelectedMap() !== null;
    const isTestRouteMode = tool === "testRoute" && model.getSelectedMap() !== null;

    if (!hasMsg && !isCalibrating && !isDrawingPoly && !isPolyMode && !isDrawingRoad && !isRoadMode && !isRectMode && !isLocMode && !isTestRouteMode) {
      feedbackBar.hidden = true;
      return;
    }

    feedbackBar.hidden = false;
    feedbackBar.className = "maps-editor__feedback";
    const rawTone = routeMessage ? routeMessage.tone : feedbackState.tone;
    const feedbackTone = rawTone === "error" ? "error" : regionWarning ? "warning" : rawTone;
    if (feedbackTone === "error") feedbackBar.classList.add("is-error");
    else if (feedbackTone === "ok") feedbackBar.classList.add("is-ok");
    else if (feedbackTone === "warning") feedbackBar.classList.add("is-warning");

    const textNode = el("span", "maps-editor__feedback-text");
    if (isCalibrating) {
      if (calibration.first !== null) {
        textNode.textContent = `两点标定：已选择第 1 个参考点 (${formatCoord(calibration.first.x)}, ${formatCoord(calibration.first.y)})，请点击画布上第 2 个参考点（按 Esc 或点击取消退出）。`;
      } else {
        textNode.textContent = "两点标定：请依次点击画布上两个已知距离的参考点（按 Esc 或点击取消退出）。";
      }
    } else if (isDrawingPoly) {
      textNode.textContent = `正在绘制多边形：已添加 ${polyDraft.length} 个顶点（点击首点、双击画布或点击「完成多边形」闭合）。${regionWarning ? ` ｜ 几何提示：${regionWarning}` : ""}`;
    } else if (isDrawingRoad) {
      textNode.textContent = `正在绘制道路：已添加 ${roadDraft.length} 个顶点（双击画布、按 Enter 或点击「完成道路」提交，Esc 取消）。${regionWarning ? ` ｜ 几何提示：${regionWarning}` : ""}`;
    } else if (routeMessage) {
      textNode.textContent = routeMessage.text;
    } else if (feedbackState.text && regionWarning) {
      textNode.textContent = `${feedbackState.text} ｜ 几何提示：${regionWarning}`;
    } else if (feedbackState.text) {
      textNode.textContent = feedbackState.text;
    } else if (regionWarning) {
      textNode.textContent = `几何提示：${regionWarning}`;
    } else if (isPolyMode) {
      textNode.textContent = "多边形模式：依次点击画布添加顶点，至少 3 个顶点后闭合生成区域。";
    } else if (isRoadMode) {
      textNode.textContent = "道路模式：依次点击画布添加折线顶点，至少 2 个顶点后双击或按 Enter 完成道路。";
    } else if (isRectMode) {
      textNode.textContent = "矩形模式：在画布上按住鼠标并拖拽起止点生成 4 顶点矩形区域。";
    } else if (isLocMode) {
      textNode.textContent = "放置地点模式：点击画布任意位置即可新建地点节点。";
    } else if (isTestRouteMode) {
      textNode.textContent = "试算寻路：依次点击画布起点与终点，将用当前未保存草稿向服务端试算路线（Esc 清除）。";
    }
    feedbackBar.appendChild(textNode);

    if (isCalibrating) {
      const actions = el("div", "maps-editor__feedback-actions");
      const cancelBtn = createButton({
        el,
        label: "取消标定",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          exitCalibration({ feedback: { tone: "info", text: "已取消两点标定。" } });
        },
      });
      actions.append(cancelBtn);
      feedbackBar.appendChild(actions);
    }

    if (isDrawingPoly) {
      const actions = el("div", "maps-editor__feedback-actions");
      const finishBtn = createButton({
        el,
        label: "完成多边形",
        variant: "primary",
        size: "sm",
        disabled: polyDraft.length < 3,
        onClick: () => finishPolygonDraft(),
      });
      const undoBtn = createButton({
        el,
        label: "撤销上一点",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          polyDraft.pop();
          renderCanvas();
          renderFeedback();
        },
      });
      const cancelBtn = createButton({
        el,
        label: "取消绘制",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          polyDraft = [];
          renderCanvas();
          renderFeedback();
        },
      });
      actions.append(finishBtn, undoBtn, cancelBtn);
      feedbackBar.appendChild(actions);
    }

    if (isDrawingRoad) {
      const actions = el("div", "maps-editor__feedback-actions");
      const finishBtn = createButton({
        el,
        label: "完成道路",
        variant: "primary",
        size: "sm",
        disabled: roadDraft.length < 2,
        onClick: () => finishRoadDraft(),
      });
      const undoBtn = createButton({
        el,
        label: "撤销上一点",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          roadDraft.pop();
          renderCanvas();
          renderFeedback();
        },
      });
      const cancelBtn = createButton({
        el,
        label: "取消绘制",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          roadDraft = [];
          renderCanvas();
          renderFeedback();
        },
      });
      actions.append(finishBtn, undoBtn, cancelBtn);
      feedbackBar.appendChild(actions);
    }

    if (isTestRouteMode && testRoute !== null) {
      const actions = el("div", "maps-editor__feedback-actions");
      const clearBtn = createButton({
        el,
        label: "清除试算",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          clearTestRouteState();
          setFeedback("info", "已清除试算路径。");
          renderCanvas();
          renderFeedback();
        },
      });
      actions.append(clearBtn);
      feedbackBar.appendChild(actions);
    }
  }

  function finishPolygonDraft() {
    const map = model.getSelectedMap();
    if (!map || polyDraft.length < 3) return;
    model.pushHistorySnapshot("绘制多边形");
    const region = model.addRegion(map.id, {
      polygon: polyDraft.map((pt) => ({ x: roundCoord(pt.x), y: roundCoord(pt.y) })),
      level: 1,
    });
    polyDraft = [];
    if (region) {
      model.selectEntity({ kind: "region", id: region.id });
      setFeedback("ok", `已创建区域「${region.name}」（可在右侧修改名称、父区域与 level）。`);
    }
    renderAll();
  }

  function finishRoadDraft() {
    const map = model.getSelectedMap();
    if (!map || roadDraft.length < 2) return;
    const draftPoints = roadDraft.map((pt) => ({ x: roundCoord(pt.x), y: roundCoord(pt.y) }));
    const draftSnaps = roadDraft.map((pt) => pt.snapTarget ?? null);
    model.pushHistorySnapshot("绘制道路");
    const road = model.addRoad(map.id, {
      points: draftPoints,
      bidirectional: true,
    });
    roadDraft = [];
    if (road) {
      let boundCount = 0;
      for (let i = 0; i < draftSnaps.length; i += 1) {
        const target = draftSnaps[i];
        if (!target) continue;
        if (applyRoadVertexSnapBinding(map.id, road.id, i, target)) boundCount += 1;
      }
      model.selectEntity({ kind: "road", id: road.id });
      setFeedback(
        "ok",
        boundCount > 0
          ? `已创建道路「${road.name}」并落定 ${boundCount} 个拓扑绑定（可在右侧修改名称、通行与移速规则）。`
          : `已创建道路「${road.name}」（可在右侧修改名称、通行与移速规则）。`,
      );
    }
    renderAll();
  }

  /** 将浏览器指针事件坐标转换为当前 SVG viewBox 内的地图坐标。 */
  function clientToSvgPoint(event, svg) {
    if (!svg || !event) return null;
    const map = model.getSelectedMap();
    if (!map) return null;
    const rect = typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
    const vp = viewport ?? createMapViewport(map.width, map.height);
    const point = clientPointToMapPoint(rect, vp, event.clientX, event.clientY);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    return { x: point.x, y: point.y };
  }

  function clampPointToMap(pt, map) {
    return {
      x: roundCoord(Math.max(0, Math.min(map.width, pt.x))),
      y: roundCoord(Math.max(0, Math.min(map.height, pt.y))),
    };
  }

  function ensureEditorViewport(map, width, height) {
    if (!viewport || viewportMapId !== map.id) {
      viewport = createMapViewport(width, height);
      viewportMapId = map.id;
    } else if (viewport.width !== width || viewport.height !== height) {
      viewport = clampMapViewport({ ...viewport, width, height });
    }
    return viewport;
  }

  function consumeEditorSuppressedClick() {
    if (!suppressNextClick) return false;
    suppressNextClick = false;
    return true;
  }

  function editorLabelBadge(kind, entity, map) {
    if (!layerVisibility.levelBadges || !entity || !map) return "";
    if (kind === "region") {
      return typeof entity.level === "number" && Number.isFinite(entity.level)
        ? `Lv.${formatCoord(entity.level)}`
        : "";
    }
    if (kind === "location") {
      const preview = computeClientRegionLevelPreview(map, entity);
      return preview.level !== null ? `Lv.${formatCoord(preview.level)}` : "";
    }
    return "";
  }

  function buildEditorLayoutInput(map, width, height, reservedBoxes = []) {
    return {
      mapWidth: width,
      mapHeight: height,
      viewZoom: viewport.zoom,
      layers: layerVisibility,
      selected: model.getSelectedEntity(),
      hovered: hoveredEntity,
      reservedBoxes,
      characters: [],
      locations: (map.locations ?? []).map((loc) => ({
        ...loc,
        badge: editorLabelBadge("location", loc, map),
      })),
      regions: (map.regions ?? []).map((region) => ({
        ...region,
        badge: editorLabelBadge("region", region, map),
      })),
      roads: (map.roads ?? []).map((road) => ({ ...road, badge: "" })),
    };
  }

  function editorLabelClassNames(item) {
    const classes = ["map-label", `map-label-${item.tier}`];
    if (item.highlighted) classes.push("map-label-highlighted");
    if (item.isWatermark) classes.push("map-label-watermark");
    if (item.muted) classes.push("is-muted");
    if (item.kind === "location") classes.push("map-label-location");
    else if (item.kind === "road") classes.push("map-label-road");
    else if (item.kind === "character") classes.push("map-label-character");
    else if (item.tier === "parent-region") classes.push("map-label-parent-region");
    else classes.push("map-label-leaf-region");
    return classes.join(" ");
  }

  function buildEditorLabelNode(item) {
    const g = createSvgEl(el, "g", {
      class: editorLabelClassNames(item),
      "data-label-key": item.key,
      "data-label-kind": item.kind,
      "data-label-tier": item.tier,
      opacity: item.opacity,
      "pointer-events": "none",
    });
    if (item.kind === "road" && item.angleDeg !== 0) {
      g.setAttribute?.("transform", `rotate(${item.angleDeg} ${item.x} ${item.y})`);
    }
    if (item.hasPill) {
      const rx = Math.min(item.bbox.height / 2, Math.max(2, item.fontSize * 0.5));
      g.appendChild(
        createSvgEl(el, "rect", {
          class: "map-label__pill",
          x: roundCoord(item.bbox.x),
          y: roundCoord(item.bbox.y),
          width: roundCoord(item.bbox.width),
          height: roundCoord(item.bbox.height),
          rx: roundCoord(rx),
          ry: roundCoord(rx),
        }),
      );
    }
    g.appendChild(
      createSvgEl(
        el,
        "text",
        {
          x: item.x,
          y: item.y,
          class: "map-label__text",
          "font-size": item.fontSize,
          "text-anchor": item.textAnchor,
          "dominant-baseline": "central",
        },
        item.text,
      ),
    );
    g.appendChild(createSvgEl(el, "title", null, item.fullText));
    g.setAttribute?.("data-full-text", item.fullText);
    return g;
  }

  function refreshEditorLabels() {
    const context = labelContext;
    if (!context) return;
    const layout = computeMapLabelLayout(
      buildEditorLayoutInput(context.map, context.width, context.height, context.reservedBoxes),
    );
    context.parentGroup.textContent = "";
    context.foregroundGroup.textContent = "";
    for (const item of layout.items) {
      if (item.hidden) continue;
      const node = buildEditorLabelNode(item);
      if (item.isWatermark) context.parentGroup.appendChild(node);
      else context.foregroundGroup.appendChild(node);
    }
  }

  function setEditorHover(item) {
    const prev = hoveredEntity;
    if (
      (prev?.kind ?? null) === (item?.kind ?? null) &&
      (prev?.id ?? null) === (item?.id ?? null)
    ) {
      return;
    }
    hoveredEntity = item ? { kind: item.kind, id: item.id } : null;
    refreshEditorLabels();
  }

  function measureEditorReservedBoxes(svg, nodes, vp) {
    if (typeof svg?.getBoundingClientRect !== "function") return [];
    let svgRect;
    try {
      svgRect = svg.getBoundingClientRect();
    } catch {
      return [];
    }
    if (!svgRect || !(svgRect.width > 0) || !(svgRect.height > 0)) return [];
    const boxes = [];
    for (const node of nodes) {
      if (!node || node.hidden) continue;
      if (typeof node.getBoundingClientRect !== "function") continue;
      let rect;
      try {
        rect = node.getBoundingClientRect();
      } catch {
        continue;
      }
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
      const right = rect.right ?? rect.left + rect.width;
      const bottom = rect.bottom ?? rect.top + rect.height;
      const a = clientPointToMapPoint(svgRect, vp, rect.left, rect.top);
      const b = clientPointToMapPoint(svgRect, vp, right, bottom);
      boxes.push({
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(b.x - a.x),
        height: Math.abs(b.y - a.y),
      });
    }
    return boxes;
  }

  function applyEditorZoom(nextZoom, anchorMapX, anchorMapY) {
    const map = model.getSelectedMap();
    if (!map || !viewport) return;
    const ax = anchorMapX ?? viewport.panX + viewport.width / (2 * viewport.zoom);
    const ay = anchorMapY ?? viewport.panY + viewport.height / (2 * viewport.zoom);
    const next = zoomMapViewportAt(viewport, nextZoom, ax, ay);
    if (
      next.zoom === viewport.zoom &&
      next.panX === viewport.panX &&
      next.panY === viewport.panY
    ) {
      return;
    }
    viewport = next;
    renderCanvas();
  }

  function buildEditorControls(map, width, height) {
    const controls = el("div", "map-canvas-toolbar maps-editor__controls");
    controls.setAttribute?.("role", "toolbar");
    controls.setAttribute?.("aria-label", "地图视图控制");

    const layerWrap = el("div", "map-layer-control");
    const layerBtn = createButton({
      el,
      label: "图层",
      variant: "secondary",
      size: "sm",
      ariaLabel: "图层显示设置",
      onClick: () => {
        layerMenuOpen = !layerMenuOpen;
        renderCanvas();
      },
    });
    layerBtn.classList.add("map-layer-toggle");
    layerBtn.setAttribute?.("aria-expanded", layerMenuOpen ? "true" : "false");
    layerBtn.setAttribute?.("aria-controls", "map-editor-layer-popover");

    const popover = el("div", "map-layer-popover");
    popover.id = "map-editor-layer-popover";
    popover.hidden = !layerMenuOpen;
    popover.setAttribute?.("role", "group");
    popover.setAttribute?.("aria-label", "地图图层");
    for (const option of EDITOR_LAYER_OPTIONS) {
      const row = el("label", "map-layer-option");
      const checkbox = el("input", "map-layer-checkbox");
      checkbox.type = "checkbox";
      checkbox.checked = layerVisibility[option.key] === true;
      checkbox.setAttribute?.("data-layer", option.key);
      checkbox.setAttribute?.("aria-label", option.label);
      checkbox.onchange = () => {
        layerVisibility = normalizeMapLayerVisibility({
          ...layerVisibility,
          [option.key]: checkbox.checked === true,
        });
        renderCanvas();
      };
      row.append(checkbox, el("span", "map-layer-option__label", option.label));
      popover.appendChild(row);
    }
    layerWrap.append(layerBtn, popover);
    controls.appendChild(layerWrap);

    const snapBtn = createButton({
      el,
      label: "吸附",
      variant: "secondary",
      size: "sm",
      ariaLabel: "智能吸附开关",
      title: snapEnabled
        ? "智能吸附已开启：拖动顶点或绘制多边形时吸附其他区域的顶点与边线（按住 Ctrl/Meta 临时绕过）"
        : "智能吸附已关闭（点击开启）",
      onClick: () => {
        snapEnabled = !snapEnabled;
        polySnap = null;
        regionSnap = null;
        hideSnapIndicator();
        renderCanvas();
        setFeedback("info", snapEnabled ? "智能吸附已开启。" : "智能吸附已关闭。");
      },
    });
    snapBtn.classList.add("map-snap-toggle");
    snapBtn.setAttribute?.("aria-pressed", snapEnabled ? "true" : "false");
    if (snapEnabled) snapBtn.classList.add("is-active");
    controls.appendChild(snapBtn);

    const zoomBar = el("div", "map-zoom-bar");
    zoomBar.setAttribute?.("role", "group");
    zoomBar.setAttribute?.("aria-label", "画布缩放");
    const percent = `${Math.round((viewport?.zoom ?? 1) * 100)}%`;
    const zoomOutBtn = createButton({
      el,
      label: "−",
      variant: "secondary",
      size: "sm",
      ariaLabel: "缩小画布",
      disabled: (viewport?.zoom ?? 1) <= 1 + 1e-6,
      onClick: () => applyEditorZoom((viewport?.zoom ?? 1) / 1.25),
    });
    zoomOutBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__minus");
    const resetBtn = createButton({
      el,
      label: percent,
      variant: "ghost",
      size: "sm",
      ariaLabel: "重置画布缩放到 100%",
      title: "点击重置视口",
      onClick: () => {
        viewport = createMapViewport(width, height);
        renderCanvas();
      },
    });
    resetBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__reset");
    const zoomInBtn = createButton({
      el,
      label: "+",
      variant: "secondary",
      size: "sm",
      ariaLabel: "放大画布",
      disabled: (viewport?.zoom ?? 1) >= 8 - 1e-6,
      onClick: () => applyEditorZoom((viewport?.zoom ?? 1) * 1.25),
    });
    zoomInBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__plus");
    zoomBar.append(zoomOutBtn, resetBtn, zoomInBtn);
    controls.appendChild(zoomBar);
    return { controls, popover };
  }

  function syncMapSelector() {
    const maps = model.getMaps();
    const selectedId = model.getSelectedMapId();
    mapSelect.textContent = "";
    if (maps.length === 0) {
      const opt = el("option", null, "（暂无地图）");
      opt.value = "";
      mapSelect.appendChild(opt);
      mapSelect.disabled = true;
      deleteMapBtn.disabled = true;
      return;
    }
    for (const m of maps) {
      const opt = el("option", null, `${m.name || m.id} (${m.id})`);
      opt.value = m.id;
      opt.selected = m.id === selectedId;
      mapSelect.appendChild(opt);
    }
    mapSelect.disabled = false;
    deleteMapBtn.disabled = false;
    if (selectedId) mapSelect.value = selectedId;
  }

  // ---- 保存 ----
  async function handleSave() {
    if (saving || !currentSetId) return;
    const check = model.validate();
    if (!check.ok) {
      setFeedback("error", `校验未通过：${check.errors.join("；")}`);
      return;
    }
    saving = true;
    saveBtn.disabled = true;
    resetBtn.disabled = true;
    setFeedback("info", "正在保存地图配置…");
    try {
      const payload = model.toPayload();
      const resp = await api(`/api/worlds/${encodeURIComponent(currentSetId)}/maps`, "PUT", payload);
      if (disposed) return;
      model.markSaved();
      setFeedback("ok", resp?.note ?? "已保存地图配置，修改在新会话生效。");
    } catch (err) {
      if (disposed) return;
      setFeedback("error", `保存失败：${err?.message ?? String(err)}`);
    } finally {
      saving = false;
      syncDirtyUi();
    }
  }

  // ---- 路径绑定与模板脚手架弹窗 ----
  function openBindingsModal() {
    const draft = model.getBindings();
    const fields = [
      { key: "mapIdPath", label: "地图 ID 路径", placeholder: "location.map_id" },
      { key: "xPath", label: "X 坐标路径", placeholder: "location.x" },
      { key: "yPath", label: "Y 坐标路径", placeholder: "location.y" },
      { key: "regionPath", label: "区域路径", placeholder: "location.region" },
      { key: "levelPath", label: "层级 level 路径", placeholder: "location.level" },
    ];
    const inputs = {};
    const form = el("div", "maps-bindings-form");
    form.appendChild(
      el(
        "p",
        "maps-bindings-hint",
        "定义角色变量树中用于读取空间位置的路径；默认依托角色 location 容器扩展。点击下方「一键补入变量模板」可将缺失字段写入当前世界包 vars-template.json（不覆盖已有声明）。",
      ),
    );
    for (const f of fields) {
      const row = el("label", "char-field");
      const inp = createInput({
        el,
        value: draft[f.key],
        placeholder: f.placeholder,
        ariaLabel: f.label,
      });
      inputs[f.key] = inp;
      row.append(el("span", "char-field__label", f.label), inp);
      form.appendChild(row);
    }

    const statusLine = el("div", "maps-bindings-status");
    statusLine.hidden = true;
    const setStatus = (tone, msg) => {
      statusLine.textContent = msg;
      statusLine.className = "maps-bindings-status";
      if (tone === "error") statusLine.classList.add("is-error");
      else if (tone === "ok") statusLine.classList.add("is-ok");
      statusLine.hidden = !msg;
    };

    const readCurrent = () => {
      const out = {};
      for (const f of fields) out[f.key] = inputs[f.key].value.trim();
      return out;
    };

    const scaffoldBtn = createButton({
      el,
      label: "一键补入变量模板",
      variant: "secondary",
      onClick: async () => {
        if (!currentSetId) {
          setStatus("error", "尚未选择世界包，无法补入变量模板。");
          return;
        }
        const nextBindings = readCurrent();
        for (const f of fields) {
          if (!nextBindings[f.key]) {
            setStatus("error", `「${f.label}」不能为空。`);
            return;
          }
        }
        scaffoldBtn.disabled = true;
        setStatus("", "正在补入 vars-template.json…");
        try {
          const resp = await api(
            `/api/worlds/${encodeURIComponent(currentSetId)}/maps/scaffold-template`,
            "POST",
            { bindings: nextBindings },
          );
          model.setBindings(nextBindings);
          syncDirtyUi();
          setStatus("ok", resp?.note ?? "已将路径绑定字段补入变量模板，修改在新会话生效。");
          if (typeof onScaffolded === "function") {
            await onScaffolded(resp);
          }
        } catch (err) {
          setStatus("error", `补入失败：${err?.message ?? String(err)}`);
        } finally {
          scaffoldBtn.disabled = false;
        }
      },
    });

    form.append(scaffoldBtn, statusLine);

    const cancelBtn = createButton({ el, label: "取消", variant: "ghost" });
    const applyBtn = createButton({ el, label: "应用路径绑定", variant: "primary" });

    const modal = createModal({
      el,
      title: "路径绑定与模板脚手架",
      body: form,
      footer: [cancelBtn, applyBtn],
      size: "md",
      triggerEl: globalThis.document?.activeElement,
    });

    cancelBtn.onclick = () => modal.close();
    applyBtn.onclick = () => {
      const nextBindings = readCurrent();
      for (const f of fields) {
        if (!nextBindings[f.key]) {
          setStatus("error", `「${f.label}」不能为空。`);
          return;
        }
      }
      model.setBindings(nextBindings);
      syncDirtyUi();
      setFeedback("ok", "已更新路径绑定（请点击「保存地图」落盘）。");
      modal.close();
    };

    globalThis.document?.body?.appendChild(modal.overlay);
    inputs.mapIdPath.focus?.();
  }

  // ---- 旅途全局设置弹窗 ----
  function openTravelModal() {
    const draft = model.getTravelConfig();
    const form = el("div", "maps-bindings-form maps-travel-form");
    form.appendChild(
      el(
        "p",
        "maps-bindings-hint",
        "配置跨地图共用的距离与速度单位、旅途速度表达式、群体取速方式、道路吸附阈值与旅途平和唤醒参数。speedExpr 与 baseSpeed 的单位为「距离单位/分钟」；未指定距离单位时沿用各地图比例尺单位。",
      ),
    );

    const speedExprInput = createInput({
      el,
      value: draft.speedExpr ?? "",
      placeholder: "可选，如 1 + stats.agility * 0.1",
      ariaLabel: "速度表达式",
    });
    const distanceUnitSelect = createSelect({
      el,
      options: [
        { value: "", label: "自动（留空，沿用各地图比例尺单位）" },
        { value: "m", label: "米（m）" },
        { value: "km", label: "千米（km）" },
      ],
      value: draft.distanceUnit ?? "",
      ariaLabel: "距离与速度单位",
    });
    const baseSpeedInput = createInput({
      el,
      type: "number",
      value: String(Number.isFinite(draft.baseSpeed) ? draft.baseSpeed : 1),
      ariaLabel: "基础速度",
    });
    baseSpeedInput.step = "any";
    baseSpeedInput.min = "0.01";

    const groupModeSelect = createSelect({
      el,
      options: [
        { value: "min", label: "最慢队员（min）" },
        { value: "avg", label: "平均值（avg）" },
        { value: "max", label: "最快队员（max）" },
      ],
      value: draft.groupSpeedMode ?? "min",
      ariaLabel: "群体速度模式",
    });

    const snapInput = createInput({
      el,
      type: "number",
      value: draft.roadSnapMaxDistance !== null && draft.roadSnapMaxDistance !== undefined ? String(draft.roadSnapMaxDistance) : "",
      placeholder: "留空使用默认阈值",
      ariaLabel: "道路吸附最大距离",
    });
    snapInput.step = "any";
    snapInput.min = "0";

    const pw = draft.peacefulWake ?? { enabled: false, probability: 0, maxWakesPerTrip: 2 };
    const pwEnableRow = el("label", "maps-checkbox-row");
    const pwEnabled = el("input");
    pwEnabled.type = "checkbox";
    pwEnabled.checked = pw.enabled === true;
    pwEnableRow.append(pwEnabled, el("span", null, "启用旅途平和唤醒（旅途见闻）"));

    const pwProbInput = createInput({
      el,
      type: "number",
      value: String(Number.isFinite(pw.probability) ? pw.probability : 0),
      ariaLabel: "平和唤醒概率",
    });
    pwProbInput.step = "0.05";
    pwProbInput.min = "0";
    pwProbInput.max = "1";

    const pwMaxInput = createInput({
      el,
      type: "number",
      value: String(Number.isInteger(pw.maxWakesPerTrip) ? pw.maxWakesPerTrip : 2),
      ariaLabel: "单次旅途最大唤醒次数",
    });
    pwMaxInput.step = "1";
    pwMaxInput.min = "0";

    const pwGrid = el("div", "maps-inline-grid");
    pwGrid.append(makeField("概率（0–1）", pwProbInput), makeField("单次上限", pwMaxInput));

    const statusLine = el("div", "maps-bindings-status");
    statusLine.hidden = true;
    const setStatus = (tone, msg) => {
      statusLine.textContent = msg;
      statusLine.className = "maps-bindings-status";
      if (tone === "error") statusLine.classList.add("is-error");
      else if (tone === "ok") statusLine.classList.add("is-ok");
      statusLine.hidden = !msg;
    };

    form.append(
      makeField("距离与速度单位（distanceUnit，留空自动沿用地图比例尺单位）", distanceUnitSelect),
      makeField("速度表达式（speedExpr，可选；结果单位为距离单位/分钟）", speedExprInput),
      makeField("基础速度（baseSpeed，距离单位/分钟）", baseSpeedInput),
      makeField("群体速度模式（groupSpeedMode）", groupModeSelect),
      makeField("道路吸附最大距离（roadSnapMaxDistance，按距离单位；留空不限制）", snapInput),
      pwEnableRow,
      pwGrid,
      statusLine,
    );

    const cancelBtn = createButton({ el, label: "取消", variant: "ghost" });
    const applyBtn = createButton({ el, label: "应用旅途设置", variant: "primary" });

    const modal = createModal({
      el,
      title: "旅途设置",
      body: form,
      footer: [cancelBtn, applyBtn],
      size: "md",
      triggerEl: globalThis.document?.activeElement,
    });

    cancelBtn.onclick = () => modal.close();
    applyBtn.onclick = () => {
      const baseSpeed = Number(baseSpeedInput.value);
      const snapRaw = snapInput.value.trim();
      const roadSnapMaxDistance = snapRaw === "" ? null : Number(snapRaw);
      const probability = Number(pwProbInput.value);
      const maxWakesPerTrip = Number(pwMaxInput.value);
      if (!Number.isFinite(baseSpeed) || baseSpeed <= 0) {
        setStatus("error", "基础速度必须为正有限数。");
        return;
      }
      if (roadSnapMaxDistance !== null && (!Number.isFinite(roadSnapMaxDistance) || roadSnapMaxDistance < 0)) {
        setStatus("error", "道路吸附最大距离必须为非负有限数。");
        return;
      }
      if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
        setStatus("error", "平和唤醒概率必须在 0–1 之间。");
        return;
      }
      if (!Number.isInteger(maxWakesPerTrip) || maxWakesPerTrip < 0) {
        setStatus("error", "单次最大唤醒次数必须为非负整数。");
        return;
      }
      model.updateTravelConfig({
        speedExpr: speedExprInput.value.trim(),
        distanceUnit: distanceUnitSelect.value ? distanceUnitSelect.value : null,
        baseSpeed,
        groupSpeedMode: groupModeSelect.value || "min",
        roadSnapMaxDistance,
        peacefulWake: {
          enabled: pwEnabled.checked === true,
          probability,
          maxWakesPerTrip,
        },
      });
      syncDirtyUi();
      setFeedback("ok", "已更新旅途设置（请点击「保存地图」落盘）。");
      modal.close();
    };

    globalThis.document?.body?.appendChild(modal.overlay);
    baseSpeedInput.focus?.();
  }

  // ---- 比例尺两点标定 ----
  function renderCalibrationOverlay() {
    if (!calibrationGroup) return;
    calibrationGroup.textContent = "";
    if (calibration === null) return;
    const first = calibration.first;
    const second = calibration.second;
    const hover = calibration.hover;
    const preview = second !== null ? second : hover;
    if (first !== null && preview !== null) {
      calibrationGroup.appendChild(
        createSvgEl(el, "line", {
          x1: first.x,
          y1: first.y,
          x2: preview.x,
          y2: preview.y,
          class: "map-canvas__calibration-line",
        }),
      );
    }
    if (first !== null) {
      calibrationGroup.appendChild(
        createSvgEl(el, "circle", {
          cx: first.x,
          cy: first.y,
          r: 6,
          class: "map-canvas__calibration-point is-first",
        }),
      );
      calibrationGroup.appendChild(
        createSvgEl(
          el,
          "text",
          { x: first.x + 9, y: first.y - 9, class: "map-canvas__calibration-label" },
          "参考点 1",
        ),
      );
    }
    if (second !== null) {
      calibrationGroup.appendChild(
        createSvgEl(el, "circle", {
          cx: second.x,
          cy: second.y,
          r: 6,
          class: "map-canvas__calibration-point is-second",
        }),
      );
      calibrationGroup.appendChild(
        createSvgEl(
          el,
          "text",
          { x: second.x + 9, y: second.y - 9, class: "map-canvas__calibration-label" },
          "参考点 2",
        ),
      );
    } else if (hover !== null && first !== null) {
      calibrationGroup.appendChild(
        createSvgEl(el, "circle", {
          cx: hover.x,
          cy: hover.y,
          r: 4,
          class: "map-canvas__calibration-point is-hover",
        }),
      );
    }
  }

  function openCalibrationModal(mapId, p1, p2) {
    const map = model.getMap(mapId);
    const pixelDistance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const form = el("div", "maps-bindings-form maps-calibration-form");
    form.appendChild(
      el(
        "p",
        "maps-bindings-hint",
        `已选取两个参考点，画布像素距离 ${formatCoord(pixelDistance)} px。请输入两点间的实际距离与单位，将自动反算每像素现实距离。`,
      ),
    );
    const distanceInput = createInput({
      el,
      type: "number",
      value: "",
      placeholder: "例如 500",
      ariaLabel: "两点间实际距离",
    });
    distanceInput.step = "any";
    distanceInput.min = "0.000001";
    const unitSelect = createSelect({
      el,
      options: [
        { value: "m", label: "米（m）" },
        { value: "km", label: "千米（km）" },
      ],
      value: map?.scale?.unit ?? "m",
      ariaLabel: "实际距离单位",
    });
    const statusLine = el("div", "maps-bindings-status");
    statusLine.hidden = true;
    const setStatus = (tone, msg) => {
      statusLine.textContent = msg;
      statusLine.className = "maps-bindings-status";
      if (tone === "error") statusLine.classList.add("is-error");
      else if (tone === "ok") statusLine.classList.add("is-ok");
      statusLine.hidden = !msg;
    };
    form.append(
      makeField("两点间实际距离", distanceInput),
      makeField("实际距离单位", unitSelect),
      statusLine,
    );

    const cancelBtn = createButton({ el, label: "取消", variant: "ghost" });
    const applyBtn = createButton({ el, label: "应用标定", variant: "primary" });
    const modal = createModal({
      el,
      title: "两点标定比例尺",
      body: form,
      footer: [cancelBtn, applyBtn],
      size: "md",
      triggerEl: globalThis.document?.activeElement,
      onClose: () => {
        if (calibrationModal !== modal) return;
        calibrationModal = null;
        resetCalibrationState();
        setFeedback("info", "已取消两点标定。");
        renderCanvas();
        renderFeedback();
      },
    });
    calibrationModal = modal;
    cancelBtn.onclick = () => modal.close();
    applyBtn.onclick = () => {
      const raw = distanceInput.value.trim();
      const realDistance = Number(raw);
      if (raw === "" || !Number.isFinite(realDistance) || realDistance <= 0) {
        setStatus("error", "两点间实际距离必须为正有限数。");
        return;
      }
      const unit = unitSelect.value === "km" ? "km" : "m";
      const scale = calibrateScaleFromTwoPoints(p1, p2, realDistance, unit);
      if (scale === null) {
        setStatus("error", "无法根据当前两点反算比例尺，请检查两点位置或距离是否有效。");
        return;
      }
      model.updateMap(mapId, { scale });
      const uppText = Number(scale.unitsPerPixel.toFixed(6));
      exitCalibration({
        feedback: {
          tone: "ok",
          text: `已根据两点标定比例尺：1 px = ${uppText} ${scale.unit}（请记得保存地图）。`,
        },
        rerender: false,
      });
      syncDirtyUi();
      renderAll();
    };
    globalThis.document?.body?.appendChild(modal.overlay);
    distanceInput.focus?.();
  }

  function handleCalibrationClick(ev, svg, map) {
    ev?.stopPropagation?.();
    ev?.preventDefault?.();
    if (calibration === null) return;
    const raw = clientToSvgPoint(ev, svg);
    if (!raw) return;
    const pt = clampPointToMap(raw, map);
    if (calibration.first === null) {
      calibration.first = pt;
      calibration.hover = null;
      renderCalibrationOverlay();
      renderFeedback();
      return;
    }
    if (calibration.second !== null) return;
    calibration.second = pt;
    calibration.hover = null;
    renderCalibrationOverlay();
    renderFeedback();
    openCalibrationModal(calibration.mapId, calibration.first, calibration.second);
  }

  function startScaleCalibration() {
    const map = model.getSelectedMap();
    if (!map) return;
    cancelDrawing();
    tool = "select";
    toolSeg.setValue?.("select", { silent: true });
    feedbackState = { tone: "", text: "" };
    calibration = { mapId: map.id, first: null, second: null, hover: null };
    const win = typeof globalThis === "object" ? globalThis.window : undefined;
    const onKeyDown = (ev) => {
      if (ev?.key !== "Escape") return;
      ev.preventDefault?.();
      exitCalibration({ feedback: { tone: "info", text: "已退出两点标定。" } });
    };
    win?.addEventListener?.("keydown", onKeyDown);
    calibrationKeyCleanup = () => win?.removeEventListener?.("keydown", onKeyDown);
    renderCanvas();
    renderFeedback();
  }

  function updateEditorScaleBar() {
    const state = scaleBarState;
    if (!state) return;
    if (!state.map?.scale) {
      state.bar.hidden = true;
      return;
    }
    let zoom = state.viewport?.zoom ?? 1;
    try {
      const rect = typeof state.svg?.getBoundingClientRect === "function" ? state.svg.getBoundingClientRect() : null;
      if (rect) zoom = viewportDisplayScale(rect, state.viewport);
    } catch {
      zoom = state.viewport?.zoom ?? 1;
    }
    const spec = computeScaleBarSpec(state.map.scale, { viewZoom: zoom });
    if (!spec) {
      state.bar.hidden = true;
      return;
    }
    state.bar.hidden = false;
    state.label.textContent = spec.label;
    state.line.setAttribute("style", `width:${Math.round(spec.barPx * 100) / 100}px`);
  }

  function scheduleEditorScaleBarUpdate() {
    if (typeof globalThis.requestAnimationFrame !== "function") return;
    if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
    scaleBarRaf = globalThis.requestAnimationFrame(() => {
      scaleBarRaf = null;
      if (!disposed) updateEditorScaleBar();
    });
  }

  {
    const win = typeof globalThis === "object" ? globalThis.window : undefined;
    const onResize = () => updateEditorScaleBar();
    win?.addEventListener?.("resize", onResize);
    scaleBarResizeCleanup = () => win?.removeEventListener?.("resize", onResize);
  }

  // ---- 区域多边形顶点编辑、吸附与撤销重做辅助 ----
  function setClass(node, name, on) {
    if (!node?.classList) return;
    if (on) node.classList.add?.(name);
    else node.classList.remove?.(name);
  }

  function getSelectedRegion() {
    const map = model.getSelectedMap();
    const selected = model.getSelectedEntity();
    if (!map || selected?.kind !== "region") return null;
    return map.regions.find((r) => r.id === selected.id) ?? null;
  }

  function handleUndo() {
    if (!model.canUndo()) return;
    cancelDrawing();
    if (!model.undo()) return;
    hideSnapIndicator();
    setFeedback("info", "已撤销上一步操作。");
    renderAll();
  }

  function handleRedo() {
    if (!model.canRedo()) return;
    cancelDrawing();
    if (!model.redo()) return;
    hideSnapIndicator();
    setFeedback("info", "已重做上一步操作。");
    renderAll();
  }

  function collectSnapTargets(map, excludeRegionId = null) {
    const points = [];
    const segments = [];
    for (const region of map?.regions ?? []) {
      if (excludeRegionId !== null && region.id === excludeRegionId) continue;
      const polygon = Array.isArray(region.polygon) ? region.polygon : [];
      if (polygon.length === 0) continue;
      const label = region.name || region.id;
      for (let i = 0; i < polygon.length; i += 1) {
        const pt = polygon[i];
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
        points.push({ x: pt.x, y: pt.y, kind: "region-vertex", entityId: region.id, index: i, label });
      }
      if (polygon.length >= 2) {
        for (let i = 0; i < polygon.length; i += 1) {
          const a = polygon[i];
          const b = polygon[(i + 1) % polygon.length];
          if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
            continue;
          }
          segments.push({
            a: { x: a.x, y: a.y },
            b: { x: b.x, y: b.y },
            kind: "region-edge",
            entityId: region.id,
            edgeIndex: i,
            label,
          });
        }
      }
    }
    return { points, segments };
  }

  function snapThresholdFor(svgEl) {
    const map = model.getSelectedMap();
    const rect = typeof svgEl?.getBoundingClientRect === "function" ? svgEl.getBoundingClientRect() : null;
    const vp = viewport ?? (map ? createMapViewport(map.width, map.height) : null);
    const displayScale = vp ? viewportDisplayScale(rect, vp) : 1;
    return Math.max(4, 12 / Math.max(0.25, displayScale || 1));
  }

  function resolveSnapTargetForPoint(rawPoint, map, { excludeRegionId = null, bypass = false } = {}) {
    if (!snapEnabled || bypass || !map) return null;
    const targets = collectSnapTargets(map, excludeRegionId);
    if (targets.points.length === 0 && targets.segments.length === 0) return null;
    const result = snapPointToMapTargets(rawPoint, targets, { threshold: snapThresholdFor(currentSvg) });
    return result.snapped ? result : null;
  }

  function collectRoadSnapTargets(map, excludeRoadId = null) {
    const locations = [];
    const junctions = [];
    const vertices = [];
    const segments = [];
    for (const loc of map?.locations ?? []) {
      if (!loc || !Number.isFinite(loc.x) || !Number.isFinite(loc.y)) continue;
      locations.push({
        x: loc.x,
        y: loc.y,
        kind: "location",
        entityId: loc.id,
        label: loc.name || loc.id,
      });
    }
    for (const junction of map?.junctions ?? []) {
      if (!junction || !Number.isFinite(junction.x) || !Number.isFinite(junction.y)) continue;
      junctions.push({
        x: junction.x,
        y: junction.y,
        kind: "junction",
        entityId: junction.id,
        label: junction.name || junction.id,
      });
    }
    for (const road of map?.roads ?? []) {
      if (excludeRoadId !== null && road.id === excludeRoadId) continue;
      const points = resolveRoadPoints(map, road);
      const roadName = road.name || road.id;
      for (let i = 0; i < points.length; i += 1) {
        vertices.push({
          x: points[i].x,
          y: points[i].y,
          kind: "road-vertex",
          entityId: road.id,
          index: i,
          label: `${roadName} · 顶点 #${i + 1}`,
        });
      }
      for (let i = 0; i < points.length - 1; i += 1) {
        segments.push({
          a: points[i],
          b: points[i + 1],
          kind: "road-segment",
          entityId: road.id,
          edgeIndex: i,
          label: `${roadName} · 线段 #${i + 1}`,
        });
      }
    }
    return { locations, junctions, vertices, segments };
  }

  function resolveRoadSnapForPoint(rawPoint, map, { excludeRoadId = null, bypass = false } = {}) {
    if (!snapEnabled || bypass || !map) return null;
    const groups = collectRoadSnapTargets(map, excludeRoadId);
    const threshold = snapThresholdFor(currentSvg);
    const passes = [
      { points: groups.locations, segments: [] },
      { points: groups.junctions, segments: [] },
      { points: groups.vertices, segments: [] },
      { points: [], segments: groups.segments },
    ];
    for (const targets of passes) {
      if (targets.points.length === 0 && targets.segments.length === 0) continue;
      const result = snapPointToMapTargets(rawPoint, targets, { threshold });
      if (result.snapped) return result;
    }
    return null;
  }

  function snapIndicatorText(snap) {
    const target = snap?.target ?? null;
    if (!target) return "吸附";
    const label = target.label && target.label !== target.entityId ? target.label : target.entityId;
    if (target.kind === "region-vertex") {
      return typeof target.index === "number"
        ? `吸附：${label} · 顶点 #${target.index + 1}`
        : `吸附：${label} · 顶点`;
    }
    if (target.kind === "region-edge") return `吸附：${label} · 边线`;
    if (target.kind === "location") return `吸附：地点 ${label}`;
    if (target.kind === "junction") return `吸附：连接点 ${label}`;
    if (target.kind === "road-vertex") return `吸附：${label}`;
    if (target.kind === "road-segment") return `吸附：${label} · T 路口`;
    return `吸附：${label}`;
  }

  function hideSnapIndicator() {
    const ref = snapIndicatorRef;
    if (!ref?.group) return;
    ref.group.setAttribute?.("visibility", "hidden");
    setClass(ref.group, "is-visible", false);
  }

  function showSnapIndicator(snap) {
    const ref = snapIndicatorRef;
    if (!ref?.group) return;
    if (!snap || snap.snapped !== true) {
      hideSnapIndicator();
      return;
    }
    const unit = ref.screenToMap || 1;
    const x = snap.x;
    const y = snap.y;
    const isEdge = snap.target?.onSegment === true;
    ref.ring.setAttribute?.("cx", String(x));
    ref.ring.setAttribute?.("cy", String(y));
    ref.ring.setAttribute?.("r", String(9 * unit));
    const cross = 13 * unit;
    ref.hLine.setAttribute?.("x1", String(x - cross));
    ref.hLine.setAttribute?.("y1", String(y));
    ref.hLine.setAttribute?.("x2", String(x + cross));
    ref.hLine.setAttribute?.("y2", String(y));
    ref.vLine.setAttribute?.("x1", String(x));
    ref.vLine.setAttribute?.("y1", String(y - cross));
    ref.vLine.setAttribute?.("x2", String(x));
    ref.vLine.setAttribute?.("y2", String(y + cross));
    ref.label.setAttribute?.("x", String(x + 12 * unit));
    ref.label.setAttribute?.("y", String(y - 12 * unit));
    ref.label.textContent = snapIndicatorText(snap);
    setClass(ref.group, "is-edge", isEdge);
    setClass(ref.group, "is-vertex", !isEdge);
    ref.group.setAttribute?.("visibility", "visible");
    setClass(ref.group, "is-visible", true);
  }

  function refreshTopologyLiveVisuals(map) {
    if (!map) return;
    for (const loc of map.locations ?? []) {
      const boundEl = topoBoundLocEls.get(loc.id);
      if (boundEl) {
        boundEl.setAttribute?.("cx", String(loc.x));
        boundEl.setAttribute?.("cy", String(loc.y));
      }
      const isolatedEl = topoIsolatedEls.get(loc.id);
      if (isolatedEl) {
        isolatedEl.setAttribute?.("cx", String(loc.x));
        isolatedEl.setAttribute?.("cy", String(loc.y));
      }
    }
  }

  function refreshRoadLinesLive(mapId) {
    const map = model.getMap(mapId);
    if (!map) return;
    for (const [roadId, refs] of roadRenderRefs) {
      const road = (map.roads ?? []).find((item) => item.id === roadId);
      if (!road) continue;
      const points = resolveRoadPoints(map, road);
      const attr = polylineToSvgPoints(points);
      refs.hitLine?.setAttribute?.("points", attr);
      refs.visLine?.setAttribute?.("points", attr);
      for (const [index, handle] of refs.handles ?? []) {
        const pt = points[index];
        if (!pt) continue;
        handle.setAttribute?.("cx", String(pt.x));
        handle.setAttribute?.("cy", String(pt.y));
      }
    }
    refreshTopologyLiveVisuals(map);
    refreshEditorLabels();
  }

  function applyRoadVertexSnapBinding(mapId, roadId, index, target) {
    const map = model.getMap(mapId);
    if (!map || !target) return false;
    const road = (map.roads ?? []).find((item) => item.id === roadId);
    if (!road || !road.points[index]) return false;
    if (target.kind === "location") {
      return model.bindRoadVertex(map.id, roadId, index, { kind: "location", id: target.entityId });
    }
    if (target.kind === "junction") {
      return model.bindRoadVertex(map.id, roadId, index, { kind: "junction", id: target.entityId });
    }
    if (target.kind === "road-vertex") {
      const targetRoad = (map.roads ?? []).find((item) => item.id === target.entityId);
      if (!targetRoad || targetRoad.id === roadId) return false;
      let targetIndex = target.index;
      const targetPointsNow = resolveRoadPoints(map, targetRoad);
      const sourcePoint = road.points[index];
      if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= targetRoad.points.length) {
        return false;
      }
      if (
        sourcePoint &&
        targetPointsNow[targetIndex] &&
        Math.hypot(
          targetPointsNow[targetIndex].x - sourcePoint.x,
          targetPointsNow[targetIndex].y - sourcePoint.y,
        ) > 1e-3
      ) {
        let bestIndex = -1;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < targetPointsNow.length; i += 1) {
          const distance = Math.hypot(
            targetPointsNow[i].x - sourcePoint.x,
            targetPointsNow[i].y - sourcePoint.y,
          );
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = i;
          }
        }
        if (bestIndex !== -1 && bestDistance <= 1e-3) targetIndex = bestIndex;
      }
      const targetRef = targetRoad.pointRefs?.[targetIndex];
      if (
        targetRef &&
        (targetRef.kind === "location" || targetRef.kind === "junction") &&
        model.bindRoadVertex(map.id, roadId, index, targetRef)
      ) {
        return true;
      }
      const targetPoints = targetPointsNow;
      const targetPoint = targetPoints[targetIndex];
      if (!targetPoint) return false;
      const junction = model.addJunction(map.id, { x: targetPoint.x, y: targetPoint.y });
      if (!junction) return false;
      model.bindRoadVertex(map.id, roadId, index, { kind: "junction", id: junction.id });
      model.bindRoadVertex(map.id, targetRoad.id, targetIndex, { kind: "junction", id: junction.id });
      return true;
    }
    if (target.kind === "road-segment") {
      const targetRoad = (map.roads ?? []).find((item) => item.id === target.entityId);
      if (!targetRoad || targetRoad.id === roadId) return false;
      const sourcePoint = road.points[index];
      if (!sourcePoint) return false;
      let edgeIndex = target.edgeIndex;
      if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= targetRoad.points.length - 1) {
        return false;
      }
      let bestIndex = -1;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let i = 0; i < targetRoad.points.length - 1; i += 1) {
        const a = targetRoad.points[i];
        const b = targetRoad.points[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lenSq = dx * dx + dy * dy;
        let t = 0;
        if (lenSq > 1e-12) {
          t = ((sourcePoint.x - a.x) * dx + (sourcePoint.y - a.y) * dy) / lenSq;
        }
        t = Math.max(0, Math.min(1, t));
        const distance = Math.hypot(sourcePoint.x - (a.x + t * dx), sourcePoint.y - (a.y + t * dy));
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = i;
        }
      }
      if (bestIndex !== -1) edgeIndex = bestIndex;
      const junction = model.splitRoadSegmentAndBindJunction(
        map.id,
        targetRoad.id,
        edgeIndex,
        sourcePoint.x,
        sourcePoint.y,
        roadId,
        index,
      );
      return junction !== null;
    }
    return false;
  }

  function startRoadVertexDrag(ev, map, road, index, { svg }) {
    if (tool !== "select" || spaceHeld) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.stopPropagation?.();
    model.pushHistorySnapshot("移动道路顶点");
    const drag = {
      roadId: road.id,
      index,
      moved: false,
      wasBound: false,
      currentSnap: null,
    };
    roadVertexDrag = drag;
    const win = typeof globalThis === "object" ? globalThis.window : undefined;
    const onMove = (moveEv) => {
      if (!roadVertexDrag || !svg) return;
      const liveMap = model.getMap(map.id) ?? map;
      const liveRoad = (liveMap.roads ?? []).find((item) => item.id === drag.roadId);
      if (!liveRoad || !liveRoad.points[drag.index]) return;
      const mpt = clientToSvgPoint(moveEv, svg);
      if (!mpt) return;
      const raw = clampPointToMap(mpt, liveMap);
      const bypass = moveEv?.ctrlKey === true || moveEv?.metaKey === true;
      const snap = resolveRoadSnapForPoint(raw, liveMap, { excludeRoadId: drag.roadId, bypass });
      drag.currentSnap = snap;
      showSnapIndicator(snap);
      const next = snap ? clampPointToMap({ x: snap.x, y: snap.y }, liveMap) : raw;
      if (!drag.moved) {
        drag.moved = true;
        drag.wasBound = Boolean(liveRoad.pointRefs?.[drag.index]);
        if (drag.wasBound) {
          model.unbindRoadVertex(liveMap.id, liveRoad.id, drag.index);
        }
      }
      if (!model.moveRoadVertex(liveMap.id, drag.roadId, drag.index, next.x, next.y)) return;
      const actual = liveRoad.points[drag.index] ?? next;
      hoverCoord = { x: actual.x, y: actual.y };
      coordsReadout.textContent = `坐标：(${formatCoord(actual.x)}, ${formatCoord(actual.y)})`;
      refreshRoadLinesLive(liveMap.id);
      renderTopologyDiagnostics();
    };
    const onUp = () => {
      clearActiveListeners();
      const finished = roadVertexDrag;
      roadVertexDrag = null;
      hideSnapIndicator();
      suppressNextClick = true;
      if (finished?.moved === true) {
        const liveMap = model.getMap(map.id) ?? map;
        const liveRoad = (liveMap.roads ?? []).find((item) => item.id === finished.roadId);
        if (liveRoad) {
          if (finished.currentSnap?.snapped === true && finished.currentSnap.target) {
            const bound = applyRoadVertexSnapBinding(
              liveMap.id,
              liveRoad.id,
              finished.index,
              finished.currentSnap.target,
            );
            if (bound) {
              setFeedback("ok", "已更新道路顶点并落定拓扑绑定（请记得保存地图）。");
            } else {
              setFeedback("info", "已更新道路顶点坐标（请记得保存地图）。");
            }
          } else if (finished.wasBound) {
            setFeedback("info", "已更新道路顶点并解除原绑定（Ctrl+Z 可撤销，请记得保存地图）。");
          } else {
            setFeedback("info", "已更新道路顶点坐标（请记得保存地图）。");
          }
        }
      }
      renderAll();
    };
    clearActiveListeners();
    win?.addEventListener?.("pointermove", onMove);
    win?.addEventListener?.("pointerup", onUp);
    win?.addEventListener?.("pointercancel", onUp);
    activeCleanup = () => {
      win?.removeEventListener?.("pointermove", onMove);
      win?.removeEventListener?.("pointerup", onUp);
      win?.removeEventListener?.("pointercancel", onUp);
    };
  }

  function startJunctionDrag(ev, map, junction, { svg, circle, hitCircle }) {
    if (tool !== "select" || spaceHeld) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.stopPropagation?.();
    model.selectEntity({ kind: "junction", id: junction.id });
    model.pushHistorySnapshot("移动连接点");
    const start = clientToSvgPoint(ev, svg);
    const offsetX = start ? junction.x - start.x : 0;
    const offsetY = start ? junction.y - start.y : 0;
    junctionDrag = {
      mapId: map.id,
      junctionId: junction.id,
      offsetX,
      offsetY,
      moved: false,
    };
    const win = typeof globalThis === "object" ? globalThis.window : undefined;
    const onMove = (moveEv) => {
      const drag = junctionDrag;
      if (!drag || !svg) return;
      const liveMap = model.getMap(drag.mapId) ?? map;
      const liveJunction = (liveMap.junctions ?? []).find((item) => item.id === drag.junctionId);
      if (!liveJunction) return;
      const mpt = clientToSvgPoint(moveEv, svg);
      if (!mpt) return;
      const raw = { x: mpt.x + drag.offsetX, y: mpt.y + drag.offsetY };
      const next = clampPointToMap(raw, liveMap);
      if (!model.moveJunction(liveMap.id, drag.junctionId, next.x, next.y)) return;
      drag.moved = true;
      const actual = (liveMap.junctions ?? []).find((item) => item.id === drag.junctionId) ?? liveJunction;
      circle?.setAttribute?.("cx", String(actual.x));
      circle?.setAttribute?.("cy", String(actual.y));
      hitCircle?.setAttribute?.("cx", String(actual.x));
      hitCircle?.setAttribute?.("cy", String(actual.y));
      hoverCoord = { x: actual.x, y: actual.y };
      coordsReadout.textContent = `坐标：(${formatCoord(actual.x)}, ${formatCoord(actual.y)})`;
      refreshRoadLinesLive(liveMap.id);
      renderTopologyDiagnostics();
    };
    const onUp = () => {
      clearActiveListeners();
      const moved = junctionDrag?.moved === true;
      junctionDrag = null;
      if (moved) suppressNextClick = true;
      if (moved) {
        setFeedback("info", "已更新连接点坐标并联动接入道路（请记得保存地图）。");
      }
      renderAll();
    };
    clearActiveListeners();
    win?.addEventListener?.("pointermove", onMove);
    win?.addEventListener?.("pointerup", onUp);
    win?.addEventListener?.("pointercancel", onUp);
    activeCleanup = () => {
      win?.removeEventListener?.("pointermove", onMove);
      win?.removeEventListener?.("pointerup", onUp);
      win?.removeEventListener?.("pointercancel", onUp);
    };
  }

  function setHoveredRegionVertex(index) {
    const next = typeof index === "number" && Number.isInteger(index) && index >= 0 ? index : null;
    if (hoveredVertexIndex === next) return;
    hoveredVertexIndex = next;
    for (const [i, node] of regionVertexEls) setClass(node, "is-hovered", i === next);
    for (const [i, row] of regionVertexRowEls) setClass(row, "is-hovered", i === next);
  }

  function regionMidpoint(region, edgeIndex) {
    const polygon = region?.polygon ?? [];
    const n = polygon.length;
    if (n === 0) return { x: 0, y: 0 };
    const a = polygon[edgeIndex % n];
    const b = polygon[(edgeIndex + 1) % n];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function updateRegionOverlayLive(region) {
    const refs = regionOverlayRefs;
    if (!refs || refs.regionId !== region?.id) return;
    const polygon = region.polygon ?? [];
    const n = polygon.length;
    if (refs.polyEl) refs.polyEl.setAttribute?.("points", polygonToSvgPoints(polygon));
    for (let i = 0; i < refs.handles.length && i < n; i += 1) {
      const handle = refs.handles[i];
      const pt = polygon[i];
      handle.circle.setAttribute?.("cx", String(pt.x));
      handle.circle.setAttribute?.("cy", String(pt.y));
      handle.label.setAttribute?.("x", String(pt.x + refs.indexDx));
      handle.label.setAttribute?.("y", String(pt.y + refs.indexDy));
    }
    if (refs.midpoints.length === n) {
      for (let i = 0; i < n; i += 1) {
        const a = polygon[i];
        const b = polygon[(i + 1) % n];
        refs.midpoints[i].setAttribute?.("cx", String((a.x + b.x) / 2));
        refs.midpoints[i].setAttribute?.("cy", String((a.y + b.y) / 2));
      }
    }
    refreshEditorLabels();
  }

  function syncRegionGeometryLive(region) {
    if (!region) return;
    const geometry = validateRegionPolygonGeometry(region.polygon);
    const invalid = geometry.ok === false;
    const refs = regionOverlayRefs;
    if (refs && refs.regionId === region.id && refs.polyEl) {
      setClass(refs.polyEl, "is-invalid-geometry", invalid);
    }
    const warnText = invalid ? geometry.warnings.join("；") : "";
    if (regionGeometryWarningEl) {
      regionGeometryWarningEl.hidden = !invalid;
      regionGeometryWarningEl.textContent = invalid ? `几何提示：${warnText}` : "";
      setClass(regionGeometryWarningEl, "is-warning", invalid);
    }
    if (warnText !== lastFeedbackGeometryWarning) renderFeedback();
  }

  function syncRegionVertexRowLive(index, x, y) {
    const refs = regionVertexInputRefs.get(index);
    if (!refs) return;
    if (refs.xInput && refs.xInput.value !== String(x)) refs.xInput.value = String(x);
    if (refs.yInput && refs.yInput.value !== String(y)) refs.yInput.value = String(y);
  }

  function syncAllRegionVertexRowsLive(region) {
    const polygon = region?.polygon ?? [];
    for (let i = 0; i < polygon.length; i += 1) {
      syncRegionVertexRowLive(i, polygon[i].x, polygon[i].y);
    }
  }

  function deleteRegionVertexFromCanvas(map, region, index) {
    const liveMap = model.getMap(map.id) ?? map;
    const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
    if (!liveRegion) return;
    if (liveRegion.polygon.length <= 3) {
      setFeedback("warning", "多边形至少保留 3 个顶点");
      return;
    }
    model.pushHistorySnapshot("删除顶点");
    const removed = model.deleteRegionVertex(liveMap.id, liveRegion.id, index);
    if (!removed) {
      setFeedback("warning", "多边形至少保留 3 个顶点");
      return;
    }
    hoveredVertexIndex = null;
    setFeedback("ok", `已删除顶点 #${index + 1}（请记得保存地图）。`);
    renderAll();
  }

  function tryInsertRegionVertexOnEdge(map, region, ptRaw) {
    if (!region || !Array.isArray(region.polygon) || region.polygon.length < 2) return false;
    const svgNow = currentSvg;
    const rect = typeof svgNow?.getBoundingClientRect === "function" ? svgNow.getBoundingClientRect() : null;
    const vp = viewport ?? createMapViewport(map.width, map.height);
    const displayScale = viewportDisplayScale(rect, vp) || 1;
    const edgeThreshold = Math.max(4, 10 / Math.max(0.25, displayScale));
    const pt = clampPointToMap(ptRaw, map);
    let best = null;
    const n = region.polygon.length;
    for (let i = 0; i < n; i += 1) {
      const a = region.polygon[i];
      const b = region.polygon[(i + 1) % n];
      const proj = projectPointOntoSegment(pt, a, b);
      if (best === null || proj.distance < best.distance) {
        best = { edgeIndex: i, x: proj.x, y: proj.y, t: proj.t, distance: proj.distance };
      }
    }
    if (!best || best.distance > edgeThreshold) return false;
    model.pushHistorySnapshot("在边上插入顶点");
    const newIndex = model.insertRegionVertex(map.id, region.id, best.edgeIndex + 1, best.x, best.y);
    if (newIndex === -1) return false;
    setFeedback("ok", `已在边上插入顶点 #${newIndex + 1}（请记得保存地图）。`);
    renderAll();
    return true;
  }

  function beginRegionVertexDrag(ev, map, region, index) {
    model.pushHistorySnapshot("移动区域顶点");
    let offsetX = 0;
    let offsetY = 0;
    const startPt = clientToSvgPoint(ev, currentSvg);
    const vertex = region.polygon[index];
    if (startPt && vertex) {
      offsetX = vertex.x - startPt.x;
      offsetY = vertex.y - startPt.y;
    }
    regionVertexDrag = {
      mapId: map.id,
      regionId: region.id,
      index,
      moved: false,
      offsetX,
      offsetY,
      fromInsert: false,
    };
    setHoveredRegionVertex(index);
    const win = editorWindow ?? (typeof globalThis?.addEventListener === "function" ? globalThis : undefined);
    bindRegionVertexDrag(win, map);
  }

  function beginMidpointInsertDrag(ev, map, region, edgeIndex) {
    if (!region) return;
    const mid = regionMidpoint(region, edgeIndex);
    model.pushHistorySnapshot("插入顶点");
    const newIndex = model.insertRegionVertex(map.id, region.id, edgeIndex + 1, mid.x, mid.y);
    if (newIndex === -1) return;
    renderAll();
    const liveMap = model.getMap(map.id) ?? model.getSelectedMap();
    const updatedRegion = liveMap?.regions?.find((r) => r.id === region.id);
    if (!liveMap || !updatedRegion) return;
    regionVertexDrag = {
      mapId: liveMap.id,
      regionId: updatedRegion.id,
      index: newIndex,
      moved: false,
      offsetX: 0,
      offsetY: 0,
      fromInsert: true,
    };
    setHoveredRegionVertex(newIndex);
    const win = editorWindow ?? (typeof globalThis?.addEventListener === "function" ? globalThis : undefined);
    bindRegionVertexDrag(win, liveMap);
    setFeedback("info", `已插入顶点 #${newIndex + 1}（可继续拖动调整位置）。`);
    const inserted = updatedRegion.polygon[newIndex];
    if (inserted) {
      hoverCoord = { x: inserted.x, y: inserted.y };
      coordsReadout.textContent = `坐标：(${formatCoord(inserted.x)}, ${formatCoord(inserted.y)})`;
    }
  }

  function bindRegionVertexDrag(win, fallbackMap) {
    const onMove = (moveEv) => {
      const drag = regionVertexDrag;
      if (!drag) return;
      const svgNow = currentSvg;
      const liveMap = model.getMap(drag.mapId) ?? fallbackMap;
      const liveRegion = liveMap?.regions?.find((r) => r.id === drag.regionId);
      if (!liveRegion || !svgNow) return;
      const mpt = clientToSvgPoint(moveEv, svgNow);
      if (!mpt) return;
      const target = { x: mpt.x + drag.offsetX, y: mpt.y + drag.offsetY };
      const bypass = moveEv?.ctrlKey === true || moveEv?.metaKey === true;
      const snap = resolveSnapTargetForPoint(target, liveMap, {
        excludeRegionId: drag.regionId,
        bypass,
      });
      regionSnap = snap;
      showSnapIndicator(snap);
      const next = snap ? { x: snap.x, y: snap.y } : target;
      if (!model.moveRegionVertex(liveMap.id, drag.regionId, drag.index, next.x, next.y)) return;
      const actual = liveRegion.polygon[drag.index];
      if (!actual) return;
      drag.moved = true;
      drag.fromInsert = false;
      hoverCoord = { x: actual.x, y: actual.y };
      coordsReadout.textContent = `坐标：(${formatCoord(actual.x)}, ${formatCoord(actual.y)})`;
      updateRegionOverlayLive(liveRegion);
      syncRegionVertexRowLive(drag.index, actual.x, actual.y);
      syncRegionGeometryLive(liveRegion);
    };
    const onUp = () => {
      clearActiveListeners();
      const drag = regionVertexDrag;
      regionVertexDrag = null;
      regionSnap = null;
      hideSnapIndicator();
      suppressNextClick = true;
      if (drag?.moved === true) {
        setFeedback("info", "已更新区域顶点坐标（请记得保存地图）。");
      }
      renderAll();
    };
    clearActiveListeners();
    win?.addEventListener?.("pointermove", onMove);
    win?.addEventListener?.("pointerup", onUp);
    win?.addEventListener?.("pointercancel", onUp);
    activeCleanup = () => {
      win?.removeEventListener?.("pointermove", onMove);
      win?.removeEventListener?.("pointerup", onUp);
      win?.removeEventListener?.("pointercancel", onUp);
    };
  }

  function beginRegionTranslateDrag(ev, map, region) {
    const start = clientToSvgPoint(ev, currentSvg);
    if (!start) return;
    model.pushHistorySnapshot("平移区域");
    regionTranslateDrag = {
      mapId: map.id,
      regionId: region.id,
      startX: start.x,
      startY: start.y,
      startPolygon: region.polygon.map((pt) => ({ x: pt.x, y: pt.y })),
      moved: false,
    };
    const win = editorWindow ?? (typeof globalThis?.addEventListener === "function" ? globalThis : undefined);
    const onMove = (moveEv) => {
      const drag = regionTranslateDrag;
      if (!drag) return;
      const svgNow = currentSvg;
      const liveMap = model.getMap(drag.mapId) ?? map;
      const liveRegion = liveMap?.regions?.find((r) => r.id === drag.regionId);
      if (!liveRegion || !svgNow) return;
      const mpt = clientToSvgPoint(moveEv, svgNow);
      if (!mpt) return;
      const dx = mpt.x - drag.startX;
      const dy = mpt.y - drag.startY;
      liveRegion.polygon = drag.startPolygon.map((pt) => ({ x: pt.x, y: pt.y }));
      if (!model.translateRegionPolygon(liveMap.id, drag.regionId, dx, dy)) return;
      const changed = liveRegion.polygon.some(
        (pt, i) => pt.x !== drag.startPolygon[i].x || pt.y !== drag.startPolygon[i].y,
      );
      if (changed) drag.moved = true;
      const first = liveRegion.polygon[0] ?? null;
      if (first) {
        hoverCoord = { x: first.x, y: first.y };
        coordsReadout.textContent = `坐标：(${formatCoord(first.x)}, ${formatCoord(first.y)})`;
      }
      updateRegionOverlayLive(liveRegion);
      syncAllRegionVertexRowsLive(liveRegion);
      syncRegionGeometryLive(liveRegion);
    };
    const onUp = () => {
      clearActiveListeners();
      const drag = regionTranslateDrag;
      regionTranslateDrag = null;
      if (drag?.moved === true) {
        suppressNextClick = true;
        setFeedback("info", "已整体平移区域（请记得保存地图）。");
      }
      renderAll();
    };
    clearActiveListeners();
    win?.addEventListener?.("pointermove", onMove);
    win?.addEventListener?.("pointerup", onUp);
    win?.addEventListener?.("pointercancel", onUp);
    activeCleanup = () => {
      win?.removeEventListener?.("pointermove", onMove);
      win?.removeEventListener?.("pointerup", onUp);
      win?.removeEventListener?.("pointercancel", onUp);
    };
  }

  function renderRegionOverlay(svg, map, region, polyEl, { screenToMap }) {
    const group = createSvgEl(el, "g", {
      class: "map-canvas__region-overlay",
      "data-region-id": region.id,
    });
    const polygon = Array.isArray(region.polygon) ? region.polygon : [];
    const n = polygon.length;
    const vertexRadius = Math.max(2, 6.5 * screenToMap);
    const midpointRadius = Math.max(1.6, 4 * screenToMap);
    const indexFont = Math.max(1.6, 11 * screenToMap);
    const indexDx = 9 * screenToMap;
    const indexDy = -9 * screenToMap;
    const strokePx = Math.max(1, 1.5 * screenToMap);

    const midpoints = [];
    for (let i = 0; i < n; i += 1) {
      const mid = regionMidpoint(region, i);
      const midCircle = createSvgEl(el, "circle", {
        cx: mid.x,
        cy: mid.y,
        r: midpointRadius,
        class: "map-canvas__region-midpoint",
        "data-edge-index": String(i),
        "data-region-id": region.id,
        "stroke-width": Math.max(0.8, 1.2 * screenToMap),
      });
      midCircle.addEventListener?.("pointerdown", (ev) => {
        if (tool !== "select" || spaceHeld || calibration !== null) return;
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.stopPropagation?.();
        const liveMap = model.getMap(map.id) ?? map;
        const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
        if (liveRegion) beginMidpointInsertDrag(ev, liveMap, liveRegion, i);
      });
      midCircle.addEventListener?.("click", (ev) => {
        consumeEditorSuppressedClick();
        ev.stopPropagation?.();
      });
      midCircle.addEventListener?.("contextmenu", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
      });
      group.appendChild(midCircle);
      midpoints.push(midCircle);
    }

    const handles = [];
    for (let i = 0; i < n; i += 1) {
      const pt = polygon[i];
      const circle = createSvgEl(el, "circle", {
        cx: pt.x,
        cy: pt.y,
        r: vertexRadius,
        class: "map-canvas__region-vertex",
        "data-vertex-index": String(i),
        "data-region-id": region.id,
        "stroke-width": Math.max(1.2, 1.6 * screenToMap),
      });
      const label = createSvgEl(
        el,
        "text",
        {
          x: pt.x + indexDx,
          y: pt.y + indexDy,
          class: "map-canvas__region-vertex-index",
          "data-vertex-index": String(i),
          "data-region-id": region.id,
          "font-size": indexFont,
          "text-anchor": "start",
          "dominant-baseline": "central",
        },
        String(i + 1),
      );
      circle.addEventListener?.("pointerenter", () => setHoveredRegionVertex(i));
      circle.addEventListener?.("pointerleave", () => {
        if (regionVertexDrag === null && hoveredVertexIndex === i) setHoveredRegionVertex(null);
      });
      circle.addEventListener?.("pointerdown", (ev) => {
        if (tool !== "select" || spaceHeld || calibration !== null) return;
        if (ev.button === 2) return;
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.stopPropagation?.();
        const liveMap = model.getMap(map.id) ?? map;
        const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
        if (!liveRegion) return;
        if (ev.altKey === true || ev.shiftKey === true) {
          deleteRegionVertexFromCanvas(liveMap, liveRegion, i);
          return;
        }
        beginRegionVertexDrag(ev, liveMap, liveRegion, i);
      });
      circle.addEventListener?.("click", (ev) => {
        consumeEditorSuppressedClick();
        ev.stopPropagation?.();
      });
      circle.addEventListener?.("contextmenu", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (tool !== "select" || calibration !== null) return;
        const liveMap = model.getMap(map.id) ?? map;
        const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
        if (liveRegion) deleteRegionVertexFromCanvas(liveMap, liveRegion, i);
      });
      group.appendChild(circle);
      group.appendChild(label);
      handles.push({ circle, label });
    }

    regionOverlayRefs = {
      regionId: region.id,
      polyEl,
      handles,
      midpoints,
      screenToMap,
      indexDx,
      indexDy,
    };
    regionVertexEls.clear();
    for (let i = 0; i < handles.length; i += 1) regionVertexEls.set(i, handles[i].circle);
    return group;
  }

  // ---- 中间 SVG 画布 ----
  function renderPolyPreview() {
    if (!polyPreviewGroup) return;
    polyPreviewGroup.textContent = "";
    if (polyDraft.length === 0) return;
    const map = model.getSelectedMap();
    const scale = map ? Math.max(map.width, map.height) / 900 : 1;
    const r = Math.max(4, 6 * scale);
    const pointsAttr = polygonToSvgPoints(polyDraft);
    polyPreviewGroup.appendChild(
      createSvgEl(el, "polyline", {
        points: pointsAttr,
        class: "map-canvas__draft-poly",
        "stroke-width": Math.max(1.5, 2 * scale),
      }),
    );
    for (let i = 0; i < polyDraft.length; i += 1) {
      const pt = polyDraft[i];
      polyPreviewGroup.appendChild(
        createSvgEl(el, "circle", {
          cx: pt.x,
          cy: pt.y,
          r: i === 0 ? r * 1.35 : r,
          class: i === 0 ? "map-canvas__draft-point is-first" : "map-canvas__draft-point",
          "stroke-width": Math.max(1.2, 1.5 * scale),
        }),
      );
    }
  }

  function renderRoadPreview() {
    if (!roadPreviewGroup) return;
    roadPreviewGroup.textContent = "";
    if (roadDraft.length === 0) return;
    const map = model.getSelectedMap();
    const scale = map ? Math.max(map.width, map.height) / 900 : 1;
    const r = Math.max(4, 5.5 * scale);
    roadPreviewGroup.appendChild(
      createSvgEl(el, "polyline", {
        points: polylineToSvgPoints(roadDraft),
        class: "map-canvas__draft-road",
        "stroke-width": Math.max(2, 2.8 * scale),
      }),
    );
    for (let i = 0; i < roadDraft.length; i += 1) {
      const pt = roadDraft[i];
      roadPreviewGroup.appendChild(
        createSvgEl(el, "circle", {
          cx: pt.x,
          cy: pt.y,
          r,
          class: "map-canvas__draft-road-point",
          "stroke-width": Math.max(1.2, 1.5 * scale),
        }),
      );
    }
  }

  function renderCanvas() {
    canvasPane.textContent = "";
    currentSvg = null;
    regionVertexEls.clear();
    regionOverlayRefs = null;
    snapIndicatorRef = null;
    hoveredVertexIndex = null;
    regionSnap = null;
    polySnap = null;
    rectPreviewEl = null;
    polyPreviewGroup = null;
    roadPreviewGroup = null;
    calibrationGroup = null;
    scaleBarState = null;
    labelContext = null;
    hoveredEntity = null;
    roadRenderRefs = new Map();
    topoBoundLocEls = new Map();
    topoIsolatedEls = new Map();

    const map = model.getSelectedMap();
    if (!map) {
      resetViewportState();
      canvasPane.appendChild(
        createEmptyState({
          el,
          title: "尚未创建坐标地图",
          description: "点击左上角「+ 新建地图」开始配置坐标系、背景底图、分级区域与地点。",
          action: createButton({
            el,
            label: "+ 新建地图",
            variant: "primary",
            onClick: () => {
              resetViewportState();
              model.pushHistorySnapshot("新建地图");
              model.addMap({});
              renderAll();
            },
          }),
        }),
      );
      return;
    }

    const width = Number.isFinite(map.width) && map.width > 0 ? map.width : 1000;
    const height = Number.isFinite(map.height) && map.height > 0 ? map.height : 800;
    const vp = ensureEditorViewport(map, width, height);
    const viewBox = viewportToViewBox(vp);
    const scale = Math.max(width, height) / 900;
    const strokeW = Math.max(1.2, 1.8 * scale);
    const locRadius = Math.max(6, 8 * scale);
    const selected = model.getSelectedEntity();
    const topologyAnalysis = analyzeMapTopology(map, model.getTravelConfig(), { danglingThresholdPx: 20 });
    const topologyNodeById = new Map(topologyAnalysis.nodes.map((node) => [node.id, node]));
    const showTopologyOverlay = map.routingMode === "road" || topologyPanelOpen;

    const svgWrap = el("div", "map-canvas__stage");
    const svg = createSvgEl(el, "svg", {
      viewBox: viewBox.attr,
      preserveAspectRatio: "xMidYMid meet",
      class: "map-canvas__svg",
      "data-tool": calibration !== null ? "calibrate" : tool,
      role: "img",
      "aria-label": `坐标地图画布：${map.name || map.id}`,
    });
    currentSvg = svg;
    if (spaceHeld) svg.classList?.add?.("is-pan-ready");
    const initialDisplayScale = viewportDisplayScale(
      typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null,
      vp,
    ) || 1;
    const screenToMap = 1 / Math.max(0.05, initialDisplayScale);

    const snapGroup = createSvgEl(el, "g", {
      class: "map-canvas__snap-indicator",
      visibility: "hidden",
      "pointer-events": "none",
    });
    const snapRing = createSvgEl(el, "circle", {
      class: "map-canvas__snap-indicator__ring",
      cx: 0,
      cy: 0,
      r: 9 * screenToMap,
      "stroke-width": Math.max(1.2, 1.8 * screenToMap),
    });
    const snapHLine = createSvgEl(el, "line", {
      class: "map-canvas__snap-indicator__cross",
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      "stroke-width": Math.max(1, 1.4 * screenToMap),
    });
    const snapVLine = createSvgEl(el, "line", {
      class: "map-canvas__snap-indicator__cross",
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      "stroke-width": Math.max(1, 1.4 * screenToMap),
    });
    const snapText = createSvgEl(el, "text", {
      class: "map-canvas__snap-indicator__label",
      x: 0,
      y: 0,
      "font-size": Math.max(1.6, 11 * screenToMap),
      "text-anchor": "start",
      "dominant-baseline": "central",
    });
    snapGroup.append(snapRing, snapHLine, snapVLine, snapText);
    snapIndicatorRef = {
      group: snapGroup,
      ring: snapRing,
      hLine: snapHLine,
      vLine: snapVLine,
      label: snapText,
      screenToMap,
    };

    // 背景图层（底图资产 或 坐标网格）
    const defs = createSvgEl(el, "defs");
    const patternId = `map-grid-${++mapsDatalistSeq}`;
    const gridStep = Math.max(20, Math.round(Math.max(width, height) / 20 / 10) * 10);
    const pattern = createSvgEl(el, "pattern", {
      id: patternId,
      width: gridStep,
      height: gridStep,
      patternUnits: "userSpaceOnUse",
    });
    pattern.appendChild(
      createSvgEl(el, "path", {
        d: `M ${gridStep} 0 L 0 0 0 ${gridStep}`,
        class: "map-canvas__grid-line",
        fill: "none",
        "stroke-width": Math.max(0.8, 1 * scale),
      }),
    );
    defs.appendChild(pattern);
    svg.appendChild(defs);

    svg.appendChild(
      createSvgEl(el, "rect", {
        x: 0,
        y: 0,
        width,
        height,
        fill: `url(#${patternId})`,
        class: "map-canvas__bg",
      }),
    );

    if (map.background && currentSetId) {
      svg.appendChild(
        createSvgEl(el, "image", {
          href: assetUrlOf(currentSetId, map.background),
          x: 0,
          y: 0,
          width,
          height,
          preserveAspectRatio: "none",
          class: "map-canvas__bg-image",
        }),
      );
    }

    // 区域层（按 depth 升序，子区域覆盖父区域并优先接收点击）
    const regionsGroup = createSvgEl(el, "g", { class: "map-canvas__regions" });
    let selectedRegionPolyEl = null;
    if (layerVisibility.regionBounds === true) {
      const sortedRegions = sortRegionsByDepth(map);
      for (const region of sortedRegions) {
        const isSelected = selected?.kind === "region" && selected.id === region.id;
        const depth = Math.max(0, regionDepth(map, region.id));
        const isInvalidGeometry = validateRegionPolygonGeometry(region.polygon).ok === false;
        const g = createSvgEl(el, "g", {
          class: `map-canvas__region${isSelected ? " is-selected" : ""}${isInvalidGeometry ? " is-invalid-geometry" : ""}`,
          "data-depth": Math.min(depth, 4),
          "data-region-id": region.id,
        });
        const poly = createSvgEl(el, "polygon", {
          points: polygonToSvgPoints(region.polygon),
          class: `map-canvas__region-poly${isInvalidGeometry ? " is-invalid-geometry" : ""}`,
          "stroke-width": isSelected ? strokeW * 1.8 : strokeW,
        });
        if (isSelected) selectedRegionPolyEl = poly;
        poly.addEventListener?.("click", (ev) => {
          if (consumeEditorSuppressedClick()) { ev.stopPropagation?.(); return; }
          if (tool !== "select") return;
          layerMenuOpen = false;
          ev.stopPropagation?.();
          const current = model.getSelectedEntity();
          if (current?.kind === "region" && current.id === region.id) return;
          model.selectEntity({ kind: "region", id: region.id });
          renderAll();
        });
        poly.addEventListener?.("dblclick", (ev) => {
          if (tool !== "select" || calibration !== null) return;
          const current = model.getSelectedEntity();
          if (!(current?.kind === "region" && current.id === region.id)) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          const pt = clientToSvgPoint(ev, svg);
          const liveMap = model.getMap(map.id) ?? map;
          const liveRegion = liveMap.regions.find((r) => r.id === region.id);
          if (pt && liveRegion) tryInsertRegionVertexOnEdge(liveMap, liveRegion, pt);
        });
        poly.addEventListener?.("pointerdown", (ev) => {
          if (tool !== "select" || spaceHeld || calibration !== null) return;
          if (ev.button !== undefined && ev.button !== 0) return;
          if (ev.shiftKey !== true) return;
          const current = model.getSelectedEntity();
          if (!(current?.kind === "region" && current.id === region.id)) return;
          ev.stopPropagation?.();
          const liveMap = model.getMap(map.id) ?? map;
          const liveRegion = liveMap.regions.find((r) => r.id === region.id);
          if (liveRegion) beginRegionTranslateDrag(ev, liveMap, liveRegion);
        });
        poly.addEventListener?.("pointerenter", () => setEditorHover({ kind: "region", id: region.id }));
        poly.addEventListener?.("pointerleave", () => setEditorHover(null));
        g.appendChild(poly);
        regionsGroup.appendChild(g);
      }
    }
    svg.appendChild(regionsGroup);

    // 道路层（位于区域之上、地点之下）
    const roadsGroup = createSvgEl(el, "g", { class: "map-canvas__roads" });
    const roadStrokeW = Math.max(2.5, 4 * scale);
    const arrowSize = Math.max(8, 12 * scale);
    if (layerVisibility.roads === true) {
      for (const road of map.roads ?? []) {
        const isSelected = selected?.kind === "road" && selected.id === road.id;
        const isImpassable = road.passable === false;
        const isSecret = Array.isArray(road.tags) && road.tags.length > 0;
        const classes = ["map-canvas__road"];
        if (isSelected) classes.push("is-selected");
        if (isImpassable) classes.push("is-impassable");
        if (isSecret) classes.push("is-secret");
        if (road.bidirectional === false) classes.push("is-oneway");

        const g = createSvgEl(el, "g", {
          class: classes.join(" "),
          "data-road-id": road.id,
        });
        const resolvedPoints = resolveRoadPoints(map, road);
        const ptsAttr = polylineToSvgPoints(resolvedPoints);
        const hitLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-canvas__road-hit",
          fill: "none",
          "stroke-width": Math.max(12, roadStrokeW * 3.5),
        });
        const visLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-canvas__road-line",
          fill: "none",
          "stroke-width": isSelected ? roadStrokeW * 1.45 : roadStrokeW,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        });
        const onSelectRoad = (ev) => {
          if (consumeEditorSuppressedClick()) { ev.stopPropagation?.(); return; }
          if (tool !== "select") return;
          layerMenuOpen = false;
          ev.stopPropagation?.();
          model.selectEntity({ kind: "road", id: road.id });
          renderAll();
        };
        hitLine.addEventListener?.("click", onSelectRoad);
        visLine.addEventListener?.("click", onSelectRoad);
        g.addEventListener?.("pointerenter", () => setEditorHover({ kind: "road", id: road.id }));
        g.addEventListener?.("pointerleave", () => setEditorHover(null));
        g.append(hitLine, visLine);
        const renderRefs = { visLine, hitLine, handles: new Map() };
        roadRenderRefs.set(road.id, renderRefs);

        if (road.bidirectional === false && resolvedPoints.length >= 2) {
          for (let i = 0; i < resolvedPoints.length - 1; i += 1) {
            const arrowPts = buildSegmentArrowPoints(resolvedPoints[i], resolvedPoints[i + 1], arrowSize);
            if (!arrowPts) continue;
            g.appendChild(
              createSvgEl(el, "polygon", {
                points: arrowPts,
                class: "map-canvas__road-arrow",
                "pointer-events": "none",
              }),
            );
          }
        }

        if (isSelected && tool === "select" && resolvedPoints.length >= 2) {
          const handleR = Math.max(5, 6.5 * scale);
          resolvedPoints.forEach((pt, idx) => {
            const handle = createSvgEl(el, "circle", {
              cx: pt.x,
              cy: pt.y,
              r: handleR,
              class: "map-canvas__road-vertex",
              "stroke-width": strokeW,
              "data-vertex-index": String(idx),
            });
            handle.addEventListener?.("pointerdown", (ev) => {
              startRoadVertexDrag(ev, map, road, idx, { svg });
            });
            handle.addEventListener?.("click", (ev) => {
              ev.stopPropagation?.();
            });
            renderRefs.handles.set(idx, handle);
            g.appendChild(handle);
          });
        }

        roadsGroup.appendChild(g);
      }
    }
    svg.appendChild(roadsGroup);

    // 拓扑可视化层（位于道路之上）
    const topologyGroup = createSvgEl(el, "g", {
      class: "map-canvas__topology",
      "pointer-events": "none",
    });
    if (showTopologyOverlay) {
      for (const node of topologyAnalysis.nodes) {
        if (node.kind === "location") {
          const ring = createSvgEl(el, "circle", {
            cx: node.x,
            cy: node.y,
            r: locRadius * 1.75,
            class: "map-canvas__topo-bound-loc",
            "stroke-width": Math.max(1.4, 2 * scale),
          });
          if (node.refId) topoBoundLocEls.set(node.refId, ring);
          topologyGroup.appendChild(ring);
        } else if (node.kind === "intersection") {
          topologyGroup.appendChild(
            createSvgEl(el, "circle", {
              cx: node.x,
              cy: node.y,
              r: Math.max(3.5, 5 * scale),
              class: "map-canvas__topo-intersection",
              "stroke-width": Math.max(1.2, 1.6 * scale),
            }),
          );
        }
      }
      for (const isolated of topologyAnalysis.isolatedLocations) {
        const marker = createSvgEl(el, "circle", {
          cx: isolated.x,
          cy: isolated.y,
          r: locRadius * 2.05,
          class: "map-canvas__topo-isolated",
          "stroke-width": Math.max(1.5, 2 * scale),
        });
        topoIsolatedEls.set(isolated.locationId, marker);
        topologyGroup.appendChild(marker);
        topologyGroup.appendChild(
          createSvgEl(
            el,
            "text",
            {
              x: isolated.x + locRadius * 1.55,
              y: isolated.y - locRadius * 1.55,
              class: "map-canvas__topo-isolated__mark",
              "font-size": Math.max(9, 12 * scale),
              "text-anchor": "middle",
              "dominant-baseline": "central",
            },
            "!",
          ),
        );
      }
      for (const dangling of topologyAnalysis.danglingEndpoints) {
        topologyGroup.appendChild(
          createSvgEl(el, "circle", {
            cx: dangling.x,
            cy: dangling.y,
            r: Math.max(8, 12 * scale),
            class: "map-canvas__topo-dangling",
            "stroke-width": Math.max(1.4, 1.8 * scale),
          }),
        );
      }
    }
    svg.appendChild(topologyGroup);

    // 绘图预览层
    const draftGroup = createSvgEl(el, "g", {
      class: "map-canvas__draft",
      "pointer-events": "none",
    });
    rectPreviewEl = createSvgEl(el, "rect", {
      class: "map-canvas__draft-rect",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      "stroke-width": strokeW * 1.2,
      visibility: "hidden",
    });
    polyPreviewGroup = createSvgEl(el, "g", { class: "map-canvas__draft-poly-group" });
    roadPreviewGroup = createSvgEl(el, "g", { class: "map-canvas__draft-road-group" });
    draftGroup.append(rectPreviewEl, polyPreviewGroup, roadPreviewGroup);
    svg.appendChild(draftGroup);
    if (polyDraft.length > 0) renderPolyPreview();
    if (roadDraft.length > 0) renderRoadPreview();

    // 地点层
    const locsGroup = createSvgEl(el, "g", { class: "map-canvas__locations" });
    for (const loc of map.locations) {
      const isSelected = selected?.kind === "location" && selected.id === loc.id;
      const g = createSvgEl(el, "g", {
        class: `map-canvas__location${isSelected ? " is-selected" : ""}`,
        "data-loc-id": loc.id,
      });
      const circle = createSvgEl(el, "circle", {
        cx: loc.x,
        cy: loc.y,
        r: isSelected ? locRadius * 1.25 : locRadius,
        class: "map-canvas__loc-dot",
        "stroke-width": strokeW,
      });

      circle.addEventListener?.("pointerdown", (ev) => {
        if (tool !== "select") return;
        if (spaceHeld) return;
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.stopPropagation?.();
        const pt = clientToSvgPoint(ev, svg);
        model.selectEntity({ kind: "location", id: loc.id });
        if (!pt) {
          renderAll();
          return;
        }
        model.pushHistorySnapshot("移动地点");
        locDrag = { locId: loc.id, offsetX: loc.x - pt.x, offsetY: loc.y - pt.y, moved: false };
        locDragGroup = { circle };

        const win = typeof globalThis === "object" ? globalThis.window : undefined;
        const onMove = (moveEv) => {
          if (!locDrag) return;
          const mpt = clientToSvgPoint(moveEv, svg);
          if (!mpt) return;
          const next = clampPointToMap({ x: mpt.x + locDrag.offsetX, y: mpt.y + locDrag.offsetY }, map);
          locDrag.moved = true;
          model.moveLocation(map.id, locDrag.locId, next.x, next.y);
          locDragGroup.circle.setAttribute("cx", String(next.x));
          locDragGroup.circle.setAttribute("cy", String(next.y));
          hoverCoord = next;
          coordsReadout.textContent = `坐标：(${formatCoord(next.x)}, ${formatCoord(next.y)})`;
          refreshRoadLinesLive(map.id);
          renderTopologyDiagnostics();
        };
        const onUp = () => {
          clearActiveListeners();
          const moved = locDrag?.moved === true;
          locDrag = null;
          locDragGroup = null;
          if (moved) {
            setFeedback("info", "已更新地点坐标（请记得保存地图）。");
          }
          renderAll();
        };
        clearActiveListeners();
        win?.addEventListener?.("pointermove", onMove);
        win?.addEventListener?.("pointerup", onUp);
        activeCleanup = () => {
          win?.removeEventListener?.("pointermove", onMove);
          win?.removeEventListener?.("pointerup", onUp);
        };
      });

      circle.addEventListener?.("click", (ev) => {
        if (consumeEditorSuppressedClick()) { ev.stopPropagation?.(); return; }
        if (tool === "testRoute") {
          ev.stopPropagation?.();
          handleTestRouteClick(map, { x: loc.x, y: loc.y });
          return;
        }
        if (tool !== "select") return;
        layerMenuOpen = false;
        ev.stopPropagation?.();
      });
      circle.addEventListener?.("pointerenter", () => setEditorHover({ kind: "location", id: loc.id }));
      circle.addEventListener?.("pointerleave", () => setEditorHover(null));

      g.appendChild(circle);
      locsGroup.appendChild(g);
    }
    svg.appendChild(locsGroup);

    // 显式连接点手柄（点选、拖拽、悬停提示）
    if (layerVisibility.roads === true && (map.junctions ?? []).length > 0) {
      const junctionGroup = createSvgEl(el, "g", { class: "map-canvas__junctions" });
      for (const junction of map.junctions ?? []) {
        if (!Number.isFinite(junction.x) || !Number.isFinite(junction.y)) continue;
        const node = topologyNodeById.get(`junction:${junction.id}`);
        const degree = node?.degree ?? 0;
        const isMajor = degree >= 3;
        const isSelected = selected?.kind === "junction" && selected.id === junction.id;
        const g = createSvgEl(el, "g", {
          class: `map-canvas__junction-handle${isMajor ? " is-major" : ""}${isSelected ? " is-selected" : ""}`,
          "data-junction-id": junction.id,
          "data-degree": String(degree),
        });
        const hitCircle = createSvgEl(el, "circle", {
          cx: junction.x,
          cy: junction.y,
          r: Math.max(14, 18 * scale),
          class: "map-canvas__junction-hit",
        });
        const circle = createSvgEl(el, "circle", {
          cx: junction.x,
          cy: junction.y,
          r: isMajor ? Math.max(8, 10 * scale) : Math.max(6, 7.5 * scale),
          class: `map-canvas__junction${isMajor ? " is-major" : ""}${isSelected ? " is-selected" : ""}`,
          "stroke-width": Math.max(1.6, (isMajor ? 3.2 : 2.2) * scale),
          "data-junction-id": junction.id,
          "data-degree": String(degree),
        });
        const title = createSvgEl(
          el,
          "title",
          null,
          `${junction.name || junction.id}${isMajor ? " · 路口" : " · 连接点"}${degree > 0 ? `（${degree} 接入）` : ""}`,
        );
        const onPointerDown = (ev) => {
          if (tool !== "select" || spaceHeld) return;
          if (ev.button !== undefined && ev.button !== 0) return;
          startJunctionDrag(ev, map, junction, { svg, circle, hitCircle });
        };
        hitCircle.addEventListener?.("pointerdown", onPointerDown);
        circle.addEventListener?.("pointerdown", onPointerDown);
        const stopClick = (ev) => {
          consumeEditorSuppressedClick();
          ev.stopPropagation?.();
        };
        hitCircle.addEventListener?.("click", stopClick);
        circle.addEventListener?.("click", stopClick);
        g.append(hitCircle, circle, title);
        junctionGroup.appendChild(g);
      }
      svg.appendChild(junctionGroup);
    }

    // 试算寻路路径预览
    if (tool === "testRoute" && testRoute !== null && testRoute.mapId === map.id) {
      const routeGroup = createSvgEl(el, "g", {
        class: "map-canvas__test-route-group",
        "pointer-events": "none",
      });
      let routePoints = [];
      if (testRoute.result?.ok === true) {
        if (Array.isArray(testRoute.result.points) && testRoute.result.points.length > 0) {
          routePoints = testRoute.result.points;
        } else if (Array.isArray(testRoute.result.segments) && testRoute.result.segments.length > 0) {
          for (let i = 0; i < testRoute.result.segments.length; i += 1) {
            const seg = testRoute.result.segments[i];
            if (!seg?.from || !seg?.to) continue;
            if (i === 0) routePoints.push({ x: seg.from.x, y: seg.from.y });
            routePoints.push({ x: seg.to.x, y: seg.to.y });
          }
        }
      }
      if (routePoints.length >= 2) {
        routeGroup.appendChild(
          createSvgEl(el, "polyline", {
            points: polylineToSvgPoints(routePoints),
            class: "map-canvas__test-route",
            fill: "none",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            "stroke-width": Math.max(4, 6 * scale),
          }),
        );
      }
      if (testRoute.from) {
        routeGroup.appendChild(
          createSvgEl(el, "circle", {
            cx: testRoute.from.x,
            cy: testRoute.from.y,
            r: Math.max(5, 7 * scale),
            class: "map-canvas__test-route-start",
            "stroke-width": Math.max(1.4, 2 * scale),
          }),
        );
      }
      if (testRoute.to) {
        routeGroup.appendChild(
          createSvgEl(el, "circle", {
            cx: testRoute.to.x,
            cy: testRoute.to.y,
            r: Math.max(5, 7 * scale),
            class: "map-canvas__test-route-end",
            "stroke-width": Math.max(1.4, 2 * scale),
          }),
        );
      }
      svg.appendChild(routeGroup);
    }

    // 选中区域的顶点/边中点手柄与序号（仅选择模式）
    if (layerVisibility.regionBounds === true && tool === "select" && calibration === null) {
      const selectedRegion = selected?.kind === "region" ? map.regions.find((r) => r.id === selected.id) : null;
      if (selectedRegion) {
        svg.appendChild(
          renderRegionOverlay(svg, map, selectedRegion, selectedRegionPolyEl, { screenToMap }),
        );
      }
    }

    // 画布鼠标悬浮坐标
    svg.addEventListener?.("pointermove", (ev) => {
      const pt = clientToSvgPoint(ev, svg);
      if (!pt) return;
      let nextPoint = clampPointToMap(pt, map);
      if (tool === "polygon" && calibration === null) {
        const bypass = ev.ctrlKey === true || ev.metaKey === true;
        const snap = resolveSnapTargetForPoint(nextPoint, map, { excludeRegionId: null, bypass });
        if (snap) {
          polySnap = snap;
          showSnapIndicator(snap);
          nextPoint = clampPointToMap({ x: snap.x, y: snap.y }, map);
        } else {
          polySnap = null;
          hideSnapIndicator();
        }
      } else if (tool === "road" && calibration === null) {
        const bypass = ev.ctrlKey === true || ev.metaKey === true;
        const snap = resolveRoadSnapForPoint(nextPoint, map, { excludeRoadId: null, bypass });
        if (snap) {
          showSnapIndicator(snap);
          nextPoint = clampPointToMap({ x: snap.x, y: snap.y }, map);
        } else {
          hideSnapIndicator();
        }
      }
      hoverCoord = nextPoint;
      coordsReadout.textContent = `坐标：(${formatCoord(hoverCoord.x)}, ${formatCoord(hoverCoord.y)})`;
      if (calibration !== null && calibration.first !== null && calibration.second === null) {
        calibration.hover = hoverCoord;
        renderCalibrationOverlay();
      }
    });
    svg.addEventListener?.("pointerleave", () => {
      if (!regionVertexDrag && !regionTranslateDrag) {
        polySnap = null;
        regionSnap = null;
        hideSnapIndicator();
      }
      if (!locDrag && !rectDrag && !roadVertexDrag && !junctionDrag && !panGesture && !regionVertexDrag && !regionTranslateDrag) {
        hoverCoord = null;
        coordsReadout.textContent = "坐标：—";
      }
      setEditorHover(null);
    });

    // 滚轮以鼠标位置为锚点缩放
    svg.addEventListener?.(
      "wheel",
      (ev) => {
        ev.preventDefault?.();
        const delta =
          typeof ev.deltaY === "number" && Number.isFinite(ev.deltaY)
            ? ev.deltaY
            : 0;
        if (delta === 0) return;
        const rect = typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
        const anchor = clientPointToMapPoint(rect, viewport, ev.clientX ?? 0, ev.clientY ?? 0);
        const factor = Math.exp(-delta * 0.0015);
        const nextZoom = clampMapViewport({ ...viewport, zoom: viewport.zoom * factor }).zoom;
        applyEditorZoom(nextZoom, anchor.x, anchor.y);
      },
      { passive: false },
    );

    // 画布平移：选择模式左键拖拽、任意模式中键或空格 + 左键
    svg.addEventListener?.("pointerdown", (ev) => {
      if (calibration !== null) return;
      const button = ev.button ?? 0;
      const isMiddle = button === 1;
      const isSpacePan = spaceHeld && button === 0;
      const isSelectPan = tool === "select" && button === 0;
      if (!isMiddle && !isSpacePan && !isSelectPan) return;
      const target = ev.target;
      if (target?.classList?.contains?.("map-canvas__calibration-capture")) return;
      const isHandle =
        target?.classList?.contains?.("map-canvas__loc-dot") === true ||
        target?.classList?.contains?.("map-canvas__junction") === true ||
        target?.classList?.contains?.("map-canvas__junction-hit") === true ||
        target?.classList?.contains?.("map-canvas__road-vertex") === true ||
        target?.classList?.contains?.("map-canvas__region-vertex") === true ||
        target?.classList?.contains?.("map-canvas__region-midpoint") === true;
      if (isHandle && !isSpacePan && !isMiddle) return;

      suppressNextClick = false;
      const rect = typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
      const startVp = viewport;
      const displayScale = viewportDisplayScale(rect, startVp) || 1;
      const startX = typeof ev.clientX === "number" && Number.isFinite(ev.clientX) ? ev.clientX : 0;
      const startY = typeof ev.clientY === "number" && Number.isFinite(ev.clientY) ? ev.clientY : 0;
      panGesture = { moved: false, button };
      const win =
        editorWindow ??
        (typeof globalThis?.addEventListener === "function" ? globalThis : undefined);
      const onMove = (moveEv) => {
        if (!panGesture) return;
        const mx = typeof moveEv.clientX === "number" && Number.isFinite(moveEv.clientX) ? moveEv.clientX : startX;
        const my = typeof moveEv.clientY === "number" && Number.isFinite(moveEv.clientY) ? moveEv.clientY : startY;
        const dx = mx - startX;
        const dy = my - startY;
        if (!panGesture.moved) {
          if (Math.hypot(dx, dy) < 3) return;
          panGesture.moved = true;
          svg.classList?.add?.("is-panning");
        }
        const next = panMapViewportBy(startVp, -dx / displayScale, -dy / displayScale);
        if (next.panX === viewport.panX && next.panY === viewport.panY && next.zoom === viewport.zoom) return;
        viewport = next;
        renderCanvas();
      };
      const onUp = () => {
        win?.removeEventListener?.("pointermove", onMove);
        win?.removeEventListener?.("pointerup", onUp);
        win?.removeEventListener?.("pointercancel", onUp);
        svg.removeEventListener?.("pointermove", onMove);
        svg.removeEventListener?.("pointerup", onUp);
        svg.removeEventListener?.("pointercancel", onUp);
        clearActiveListeners();
        const moved = panGesture?.moved === true;
        const btn = panGesture?.button ?? 0;
        panGesture = null;
        if (moved && btn === 0) suppressNextClick = true;
      };
      clearActiveListeners();
      win?.addEventListener?.("pointermove", onMove);
      win?.addEventListener?.("pointerup", onUp);
      win?.addEventListener?.("pointercancel", onUp);
      svg.addEventListener?.("pointermove", onMove);
      svg.addEventListener?.("pointerup", onUp);
      svg.addEventListener?.("pointercancel", onUp);
      activeCleanup = () => {
        win?.removeEventListener?.("pointermove", onMove);
        win?.removeEventListener?.("pointerup", onUp);
        win?.removeEventListener?.("pointercancel", onUp);
        svg.removeEventListener?.("pointermove", onMove);
        svg.removeEventListener?.("pointerup", onUp);
        svg.removeEventListener?.("pointercancel", onUp);
      };
    });

    // 矩形绘制拖拽
    svg.addEventListener?.("pointerdown", (ev) => {
      if (tool !== "rect") return;
      if (spaceHeld) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      const pt = clientToSvgPoint(ev, svg);
      if (!pt) return;
      const start = clampPointToMap(pt, map);
      rectDrag = { startX: start.x, startY: start.y, currX: start.x, currY: start.y };
      const win = typeof globalThis === "object" ? globalThis.window : undefined;

      const onMove = (moveEv) => {
        if (!rectDrag || !rectPreviewEl) return;
        const mpt = clientToSvgPoint(moveEv, svg);
        if (!mpt) return;
        const curr = clampPointToMap(mpt, map);
        rectDrag.currX = curr.x;
        rectDrag.currY = curr.y;
        const x = Math.min(rectDrag.startX, curr.x);
        const y = Math.min(rectDrag.startY, curr.y);
        const w = Math.abs(curr.x - rectDrag.startX);
        const h = Math.abs(curr.y - rectDrag.startY);
        rectPreviewEl.setAttribute("x", String(x));
        rectPreviewEl.setAttribute("y", String(y));
        rectPreviewEl.setAttribute("width", String(w));
        rectPreviewEl.setAttribute("height", String(h));
        rectPreviewEl.setAttribute("visibility", "visible");
        coordsReadout.textContent = `坐标：(${formatCoord(curr.x)}, ${formatCoord(curr.y)})`;
      };

      const onUp = () => {
        clearActiveListeners();
        const drag = rectDrag;
        rectDrag = null;
        if (rectPreviewEl) rectPreviewEl.setAttribute("visibility", "hidden");
        if (!drag) return;
        const w = drag.currX - drag.startX;
        const h = drag.currY - drag.startY;
        if (Math.abs(w) < 4 || Math.abs(h) < 4) return;
        model.pushHistorySnapshot("绘制矩形区域");
        const region = model.addRegion(map.id, {
          polygon: makeRectPolygon(drag.startX, drag.startY, w, h),
          level: 1,
        });
        if (region) {
          model.selectEntity({ kind: "region", id: region.id });
          setFeedback("ok", `已创建矩形区域「${region.name}」。`);
        }
        renderAll();
      };

      clearActiveListeners();
      win?.addEventListener?.("pointermove", onMove);
      win?.addEventListener?.("pointerup", onUp);
      activeCleanup = () => {
        win?.removeEventListener?.("pointermove", onMove);
        win?.removeEventListener?.("pointerup", onUp);
      };
    });

    // 画布点击：选择清空 / 多边形加点与闭合 / 放置地点
    svg.addEventListener?.("click", (ev) => {
      if (consumeEditorSuppressedClick()) { ev.stopPropagation?.(); return; }
      if (calibration !== null) {
        handleCalibrationClick(ev, svg, map);
        return;
      }
      if (layerMenuOpen) layerMenuOpen = false;
      const ptRaw = clientToSvgPoint(ev, svg);
      if (tool === "testRoute") {
        if (!ptRaw) return;
        handleTestRouteClick(map, clampPointToMap(ptRaw, map));
        return;
      }
      if (tool === "select") {
        model.selectEntity(null);
        renderAll();
        return;
      }
      if (!ptRaw) return;
      const pt = clampPointToMap(ptRaw, map);
      if (tool === "location") {
        model.pushHistorySnapshot("放置地点");
        const loc = model.addLocation(map.id, { x: pt.x, y: pt.y });
        if (loc) {
          model.selectEntity({ kind: "location", id: loc.id });
          setFeedback("ok", `已放置地点「${loc.name}」于 (${formatCoord(loc.x)}, ${formatCoord(loc.y)})。`);
        }
        renderAll();
        return;
      }
      if (tool === "polygon") {
        // 若点击首点附近且已有 >= 3 个点则自动闭合
        if (polyDraft.length >= 3) {
          const first = polyDraft[0];
          const closeDist = Math.max(10, 14 * scale);
          if (Math.hypot(pt.x - first.x, pt.y - first.y) <= closeDist) {
            finishPolygonDraft();
            return;
          }
        }
        const bypass = ev.ctrlKey === true || ev.metaKey === true;
        const snap = resolveSnapTargetForPoint(pt, map, { excludeRegionId: null, bypass });
        const finalPoint = snap ? clampPointToMap({ x: snap.x, y: snap.y }, map) : pt;
        polySnap = null;
        hideSnapIndicator();
        const prev = polyDraft[polyDraft.length - 1];
        if (prev && Math.hypot(finalPoint.x - prev.x, finalPoint.y - prev.y) <= Math.max(1, 1.5 * scale)) {
          return;
        }
        polyDraft.push(finalPoint);
        renderPolyPreview();
        renderFeedback();
        return;
      }
      if (tool === "road") {
        const bypass = ev.ctrlKey === true || ev.metaKey === true;
        const snap = resolveRoadSnapForPoint(pt, map, { excludeRoadId: null, bypass });
        const finalPoint = snap ? clampPointToMap({ x: snap.x, y: snap.y }, map) : pt;
        hideSnapIndicator();
        const prev = roadDraft[roadDraft.length - 1];
        if (prev && Math.hypot(finalPoint.x - prev.x, finalPoint.y - prev.y) <= Math.max(1, 1.5 * scale)) {
          return;
        }
        roadDraft.push({
          ...finalPoint,
          snapTarget: snap ? { ...snap.target } : null,
        });
        renderRoadPreview();
        renderFeedback();
      }
    });

    svg.addEventListener?.("dblclick", (ev) => {
      if (consumeEditorSuppressedClick()) { ev.stopPropagation?.(); return; }
      if (tool === "select" && calibration === null) {
        const target = ev.target;
        if (
          target?.classList?.contains?.("map-canvas__region-vertex") === true ||
          target?.classList?.contains?.("map-canvas__region-midpoint") === true
        ) {
          return;
        }
        const selRegion = getSelectedRegion();
        if (!selRegion) return;
        const pt = clientToSvgPoint(ev, svg);
        if (!pt) return;
        const liveMap = model.getMap(map.id) ?? map;
        const liveRegion = liveMap.regions.find((r) => r.id === selRegion.id);
        if (liveRegion) tryInsertRegionVertexOnEdge(liveMap, liveRegion, pt);
        return;
      }
      if (tool === "polygon" && polyDraft.length >= 3) {
        ev.preventDefault?.();
        finishPolygonDraft();
      } else if (tool === "road" && roadDraft.length >= 2) {
        ev.preventDefault?.();
        finishRoadDraft();
      }
    });

    if (calibration !== null) {
      calibrationGroup = createSvgEl(el, "g", {
        class: "map-canvas__calibration",
        "pointer-events": "none",
      });
      svg.appendChild(calibrationGroup);
      renderCalibrationOverlay();
      const capture = createSvgEl(el, "rect", {
        x: 0,
        y: 0,
        width,
        height,
        class: "map-canvas__calibration-capture",
      });
      capture.addEventListener?.("click", (ev) => handleCalibrationClick(ev, svg, map));
      svg.appendChild(capture);
    }

    svgWrap.appendChild(svg);
    const scaleBarEl = el("div", "map-scale-bar");
    const scaleBarLine = el("div", "map-scale-bar__line");
    const scaleBarLabel = el("span", "map-scale-bar__label");
    scaleBarEl.append(scaleBarLine, scaleBarLabel);
    scaleBarEl.hidden = !map.scale;
    scaleBarState = {
      bar: scaleBarEl,
      line: scaleBarLine,
      label: scaleBarLabel,
      map,
      svg,
      width,
      height,
      viewport: vp,
    };
    const controls = buildEditorControls(map, width, height);
    canvasPane.append(svgWrap, coordsReadout, scaleBarEl, controls.controls);

    const reservedBoxes = measureEditorReservedBoxes(
      svg,
      [coordsReadout, scaleBarEl, controls.controls, controls.popover],
      vp,
    );
    const parentGroup = createSvgEl(el, "g", {
      class: "map-label-layer map-label-layer--parent",
      "pointer-events": "none",
    });
    const foregroundGroup = createSvgEl(el, "g", {
      class: "map-label-layer map-label-layer--foreground",
      "pointer-events": "none",
    });
    svg.appendChild(parentGroup);
    svg.appendChild(foregroundGroup);
    if (snapIndicatorRef?.group) svg.appendChild(snapIndicatorRef.group);
    labelContext = { map, svg, width, height, reservedBoxes, parentGroup, foregroundGroup };
    refreshEditorLabels();
    updateEditorScaleBar();
    scheduleEditorScaleBarUpdate();
    if (hoverCoord) {
      coordsReadout.textContent = `坐标：(${formatCoord(hoverCoord.x)}, ${formatCoord(hoverCoord.y)})`;
    } else {
      coordsReadout.textContent = "坐标：—";
    }
  }
  // ---- 内容侧 TAG 编辑器 ----
  function buildTagEditor(tags, onChange) {
    const wrap = el("div", "maps-tag-editor");
    const head = el("div", "maps-section-head");
    head.appendChild(el("span", "maps-section-title", "可见性 TAG（留空 = 全员可见）"));
    const addBtn = createButton({
      el,
      label: "+ TAG",
      variant: "ghost",
      size: "sm",
      onClick: () => {
        const next = [...tags, { name: "", level: 1 }];
        onChange(next);
      },
    });
    head.appendChild(addBtn);
    wrap.appendChild(head);

    if (tags.length === 0) {
      wrap.appendChild(el("div", "maps-muted-hint", "未挂载 TAG，默认对所有角色可见。"));
      return wrap;
    }

    const list = el("div", "maps-tag-list");
    tags.forEach((tag, idx) => {
      const row = el("div", "maps-tag-row");
      const nameInput = createInput({
        el,
        value: tag.name ?? "",
        placeholder: "TAG 名称",
        ariaLabel: `TAG ${idx + 1} 名称`,
      });
      nameInput.setAttribute("list", datalistId);
      nameInput.oninput = () => {
        const next = tags.map((t, i) => (i === idx ? { ...t, name: nameInput.value } : t));
        onChange(next, { silent: true });
      };

      const levelSelect = createSelect({
        el,
        options: TAG_LEVEL_OPTIONS,
        value: String(Number.isInteger(tag.level) && tag.level >= 1 && tag.level <= 19 ? tag.level : 1),
        ariaLabel: `TAG ${idx + 1} 等级`,
      });
      levelSelect.classList.add("maps-tag-level");
      levelSelect.onchange = () => {
        const next = tags.map((t, i) => (i === idx ? { ...t, level: Number(levelSelect.value) } : t));
        onChange(next, { silent: true });
      };

      const delBtn = createButton({
        el,
        label: "移除",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          const next = tags.filter((_, i) => i !== idx);
          onChange(next);
        },
      });
      row.append(nameInput, levelSelect, delBtn);
      list.appendChild(row);
    });
    wrap.appendChild(list);
    return wrap;
  }

  // ---- 通行性、移速与动态规则编辑器 ----
  function hasDynamicEntityConfig(entity) {
    if (!entity) return false;
    return (
      entity.passable === false ||
      (typeof entity.passableWhen === "string" && entity.passableWhen.trim() !== "") ||
      (Array.isArray(entity.requiredAbilities) && entity.requiredAbilities.length > 0) ||
      (entity.speedFactor !== undefined && entity.speedFactor !== null) ||
      (Array.isArray(entity.levelRules) && entity.levelRules.length > 0) ||
      (Array.isArray(entity.speedFactorRules) && entity.speedFactorRules.length > 0)
    );
  }

  function buildLevelRulesEditor(rules, onChange) {
    const list = Array.isArray(rules) ? rules : [];
    const wrap = el("div", "maps-rules-editor");
    const head = el("div", "maps-section-head");
    head.append(
      el("span", "maps-section-title", `动态 level 规则（${list.length}）`),
      createButton({
        el,
        label: "+ 规则",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          onChange([...list, { when: "", level: 1 }]);
        },
      }),
    );
    wrap.appendChild(head);
    if (list.length === 0) {
      wrap.appendChild(el("div", "maps-muted-hint", "无动态规则，始终使用基础 level。"));
      return wrap;
    }
    const rows = el("div", "maps-rule-list");
    list.forEach((rule, idx) => {
      const row = el("div", "maps-rule-row");
      const whenInp = createInput({
        el,
        value: rule.when ?? "",
        placeholder: "条件表达式 when",
        ariaLabel: `level 规则 ${idx + 1} 条件`,
      });
      whenInp.oninput = () => {
        const next = list.map((r, i) => (i === idx ? { ...r, when: whenInp.value } : r));
        onChange(next, { silent: true });
      };
      const valInp = createInput({
        el,
        type: "number",
        value: String(Number.isFinite(rule.level) ? rule.level : 1),
        ariaLabel: `level 规则 ${idx + 1} 值`,
      });
      valInp.step = "any";
      valInp.oninput = () => {
        const next = list.map((r, i) => (i === idx ? { ...r, level: Number(valInp.value) } : r));
        onChange(next, { silent: true });
      };
      const rmBtn = createButton({
        el,
        label: "×",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          onChange(list.filter((_, i) => i !== idx));
        },
      });
      row.append(whenInp, valInp, rmBtn);
      rows.appendChild(row);
    });
    wrap.appendChild(rows);
    return wrap;
  }

  function buildSpeedFactorRulesEditor(rules, onChange) {
    const list = Array.isArray(rules) ? rules : [];
    const wrap = el("div", "maps-rules-editor");
    const head = el("div", "maps-section-head");
    head.append(
      el("span", "maps-section-title", `动态移速规则（${list.length}）`),
      createButton({
        el,
        label: "+ 规则",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          onChange([...list, { when: "", speedFactor: 1 }]);
        },
      }),
    );
    wrap.appendChild(head);
    if (list.length === 0) {
      wrap.appendChild(el("div", "maps-muted-hint", "无动态规则，始终使用静态移速系数。"));
      return wrap;
    }
    const rows = el("div", "maps-rule-list");
    list.forEach((rule, idx) => {
      const row = el("div", "maps-rule-row");
      const whenInp = createInput({
        el,
        value: rule.when ?? "",
        placeholder: "条件表达式 when",
        ariaLabel: `移速规则 ${idx + 1} 条件`,
      });
      whenInp.oninput = () => {
        const next = list.map((r, i) => (i === idx ? { ...r, when: whenInp.value } : r));
        onChange(next, { silent: true });
      };
      const valInp = createInput({
        el,
        type: "number",
        value: String(Number.isFinite(rule.speedFactor) ? rule.speedFactor : 1),
        ariaLabel: `移速规则 ${idx + 1} 系数`,
      });
      valInp.step = "any";
      valInp.min = "0.01";
      valInp.oninput = () => {
        const next = list.map((r, i) => (i === idx ? { ...r, speedFactor: Number(valInp.value) } : r));
        onChange(next, { silent: true });
      };
      const rmBtn = createButton({
        el,
        label: "×",
        variant: "ghost",
        size: "sm",
        onClick: () => {
          onChange(list.filter((_, i) => i !== idx));
        },
      });
      row.append(whenInp, valInp, rmBtn);
      rows.appendChild(row);
    });
    wrap.appendChild(rows);
    return wrap;
  }

  function buildPassabilitySection(entity, updateFn, { collapsible = true } = {}) {
    const content = el("div", "maps-passability-fields");

    const passRow = el("label", "maps-checkbox-row");
    const passChk = el("input");
    passChk.type = "checkbox";
    passChk.checked = entity.passable !== false;
    passChk.onchange = () => {
      updateFn({ passable: passChk.checked ? undefined : false }, { rerenderCanvas: true });
    };
    passRow.append(passChk, el("span", null, "可通行（passable）"));

    const passWhenInput = createInput({
      el,
      value: entity.passableWhen ?? "",
      placeholder: "可选，条件表达式（优先于静态开关）",
      ariaLabel: "动态通行条件",
    });
    passWhenInput.oninput = () => {
      updateFn({ passableWhen: passWhenInput.value }, { silent: true });
    };

    const abilitiesInput = createInput({
      el,
      value: Array.isArray(entity.requiredAbilities) ? entity.requiredAbilities.join(", ") : "",
      placeholder: "逗号分隔能力名，如 fly, swim",
      ariaLabel: "通行所需能力",
    });
    abilitiesInput.setAttribute("list", abilityDatalistId);
    abilitiesInput.oninput = () => {
      updateFn({ requiredAbilities: parseAbilityCsv(abilitiesInput.value) }, { silent: true });
    };

    const speedInput = createInput({
      el,
      type: "number",
      value: entity.speedFactor !== undefined && entity.speedFactor !== null && Number.isFinite(entity.speedFactor)
        ? String(entity.speedFactor)
        : "",
      placeholder: "默认 1",
      ariaLabel: "移速系数",
    });
    speedInput.step = "any";
    speedInput.min = "0.01";
    speedInput.oninput = () => {
      const raw = speedInput.value.trim();
      updateFn({ speedFactor: raw === "" ? undefined : Number(raw) }, { silent: true });
    };

    content.append(
      passRow,
      makeField("动态通行条件（passableWhen）", passWhenInput),
      makeField("所需能力（requiredAbilities）", abilitiesInput),
      makeField("移速系数（speedFactor）", speedInput),
      buildLevelRulesEditor(entity.levelRules, (nextRules, opts) => {
        updateFn({ levelRules: nextRules }, { silent: opts?.silent });
      }),
      buildSpeedFactorRulesEditor(entity.speedFactorRules, (nextRules, opts) => {
        updateFn({ speedFactorRules: nextRules }, { silent: opts?.silent });
      }),
    );

    if (!collapsible) return content;
    const details = el("details", "maps-subdetails");
    details.open = hasDynamicEntityConfig(entity);
    details.append(el("summary", "maps-subdetails__summary", "通行性、移速与动态规则"), content);
    return details;
  }

  // ---- 标签微调控件 ----
  function buildLabelTuningSection(entity, updateFn) {
    const content = el("div", "maps-label-tuning");
    const hiddenRow = el("label", "maps-checkbox-row");
    const hiddenChk = el("input");
    hiddenChk.type = "checkbox";
    hiddenChk.checked = entity.labelHidden === true;
    hiddenChk.onchange = () => {
      updateFn({ labelHidden: hiddenChk.checked === true }, { silent: true, rerenderCanvas: true });
    };
    hiddenRow.append(hiddenChk, el("span", null, "隐藏标签"));

    const offset =
      entity.labelOffset &&
      Number.isFinite(entity.labelOffset.x) &&
      Number.isFinite(entity.labelOffset.y)
        ? entity.labelOffset
        : null;
    const xInput = createInput({
      el,
      type: "number",
      value: offset ? String(offset.x) : "",
      placeholder: "自动",
      ariaLabel: "标签偏移 X",
    });
    xInput.step = "any";
    const yInput = createInput({
      el,
      type: "number",
      value: offset ? String(offset.y) : "",
      placeholder: "自动",
      ariaLabel: "标签偏移 Y",
    });
    yInput.step = "any";

    const applyOffset = () => {
      const rawX = String(xInput.value ?? "").trim();
      const rawY = String(yInput.value ?? "").trim();
      if (rawX === "" && rawY === "") {
        updateFn({ labelOffset: null }, { silent: true, rerenderCanvas: true });
        return;
      }
      const nextX = rawX === "" ? 0 : Number(rawX);
      const nextY = rawY === "" ? 0 : Number(rawY);
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return;
      updateFn({ labelOffset: { x: nextX, y: nextY } }, { silent: true, rerenderCanvas: true });
    };
    xInput.oninput = applyOffset;
    yInput.oninput = applyOffset;

    const offsetRow = el("div", "maps-inline-grid");
    offsetRow.append(makeField("偏移 X", xInput), makeField("偏移 Y", yInput));
    const resetBtn = createButton({
      el,
      label: "重置自动",
      variant: "ghost",
      size: "sm",
      title: "清除显式偏移，恢复自动避让",
      onClick: () => {
        xInput.value = "";
        yInput.value = "";
        updateFn({ labelOffset: null }, { silent: true, rerenderCanvas: true });
      },
    });
    const resetRow = el("div", "maps-label-tuning__actions");
    resetRow.appendChild(resetBtn);
    content.append(hiddenRow, offsetRow, resetRow);

    const details = el("details", "maps-subdetails maps-label-tuning__details");
    details.open = entity.labelHidden === true || offset !== null;
    details.append(el("summary", "maps-subdetails__summary", "标签微调"), content);
    return details;
  }

  function syncTopologyToggle() {
    topologyBtn.setAttribute?.("aria-pressed", topologyPanelOpen ? "true" : "false");
    if (topologyPanelOpen) topologyBtn.classList?.add?.("is-active");
    else topologyBtn.classList?.remove?.("is-active");
  }

  function renderTopologyDiagnostics() {
    topologyPanel.textContent = "";
    const map = model.getSelectedMap();
    if (!map) {
      topologyPanel.hidden = true;
      return;
    }
    topologyPanel.hidden = false;
    topologyPanel.className = `maps-topology-panel${topologyPanelOpen ? "" : " is-collapsed"}`;
    const analysis = analyzeMapTopology(map, model.getTravelConfig(), { danglingThresholdPx: 20 });
    const head = el("div", "maps-topology-panel__head");
    const heading = el("div", "maps-topology-panel__heading");
    heading.appendChild(el("span", "maps-topology-panel__title", "拓扑诊断"));
    const componentBadge = el(
      "span",
      `maps-topology-panel__badge${analysis.componentCount > 1 ? " is-warning" : ""}`,
      `连通分量 ${analysis.componentCount}`,
    );
    const isolatedStat = el(
      "span",
      `maps-topology-panel__stat${analysis.isolatedLocations.length > 0 ? " is-warning" : ""}`,
      `孤立地点 ${analysis.isolatedLocations.length}`,
    );
    const danglingStat = el(
      "span",
      `maps-topology-panel__stat${analysis.danglingEndpoints.length > 0 ? " is-warning" : ""}`,
      `悬空端点 ${analysis.danglingEndpoints.length}`,
    );
    heading.append(componentBadge, isolatedStat, danglingStat);

    const actions = el("div", "maps-topology-panel__actions");
    const autoBindBtn = createButton({
      el,
      label: "一键吸附绑定",
      variant: "secondary",
      size: "sm",
      title: "把阈值内未绑定的道路端点自动吸附到地点、已有连接点、其他道路顶点或线段（可撤销）",
      onClick: () => {
        const liveMap = model.getSelectedMap();
        if (!liveMap) return;
        model.pushHistorySnapshot("一键吸附绑定");
        const stats = model.autoBindMapTopology(liveMap.id);
        const summary = `已一键吸附绑定 ${stats.totalBound} 个端点（地点 ${stats.boundToLocations}、连接点 ${stats.boundToJunctions}），新建连接点 ${stats.createdJunctions}（其中 T 路口 ${stats.tJunctions}）。`;
        if (stats.totalBound > 0) setFeedback("ok", summary);
        else setFeedback("info", "未发现阈值内可自动吸附的悬空端点。");
        renderAll();
      },
    });
    autoBindBtn.classList.add("maps-topology-panel__auto-bind");
    const collapseBtn = createButton({
      el,
      label: topologyPanelOpen ? "收起" : "展开",
      variant: "ghost",
      size: "sm",
      onClick: () => {
        topologyPanelOpen = !topologyPanelOpen;
        syncTopologyToggle();
        renderTopologyDiagnostics();
        renderCanvas();
      },
    });
    collapseBtn.classList.add("maps-topology-panel__collapse");
    actions.append(autoBindBtn, collapseBtn);
    head.append(heading, actions);
    topologyPanel.appendChild(head);
    if (!topologyPanelOpen) return;

    const body = el("div", "maps-topology-panel__body");
    if (analysis.componentCount > 1) {
      body.appendChild(
        el(
          "div",
          "maps-topology-panel__warning",
          "路网存在多个互不连通的分量：请检查悬空端点，或为最近目标执行一键吸附绑定。",
        ),
      );
    }
    const buildSection = (title, count, items, emptyText) => {
      const section = el("div", "maps-topology-panel__section");
      section.appendChild(el("span", "maps-topology-panel__section-title", `${title}（${count}）`));
      if (items.length === 0) {
        section.appendChild(el("div", "maps-topology-panel__hint", emptyText));
        return section;
      }
      const list = el("div", "maps-topology-panel__list");
      for (const item of items) list.appendChild(item);
      section.appendChild(list);
      return section;
    };

    const isolatedItems = analysis.isolatedLocations.map((item) => {
      const button = el("button", "maps-topology-panel__item");
      button.type = "button";
      const meta =
        item.nearestDistancePx === null
          ? "无道路"
          : `${formatCoord(item.nearestDistancePx)} px${item.maxSnapDistance !== null ? ` · 上限 ${formatCoord(item.maxSnapDistance)}` : ""}`;
      button.append(
        el("span", "maps-topology-panel__item-main", item.name || item.locationId),
        el("span", "maps-topology-panel__item-meta", meta),
      );
      button.onclick = () => {
        model.selectEntity({ kind: "location", id: item.locationId });
        renderAll();
      };
      return button;
    });
    body.appendChild(
      buildSection("孤立地点", analysis.isolatedLocations.length, isolatedItems, "所有地点均在可吸附范围内。"),
    );

    const danglingItems = analysis.danglingEndpoints.map((item) => {
      const button = el("button", "maps-topology-panel__item");
      button.type = "button";
      button.append(
        el(
          "span",
          "maps-topology-panel__item-main",
          `${item.roadName || item.roadId} · 顶点 #${item.pointIndex + 1}`,
        ),
        el(
          "span",
          "maps-topology-panel__item-meta",
          `距 ${item.nearestLabel} ${formatCoord(item.distancePx)} px`,
        ),
      );
      button.onclick = () => {
        model.selectEntity({ kind: "road", id: item.roadId });
        renderAll();
      };
      return button;
    });
    body.appendChild(
      buildSection("悬空端点", analysis.danglingEndpoints.length, danglingItems, "没有接近却未连通的悬空端点。"),
    );
    topologyPanel.appendChild(body);
  }

  // ---- 右侧属性面板 ----
  function renderInspector() {
    inspectorPane.textContent = "";
    regionVertexRowEls.clear();
    regionVertexInputRefs.clear();
    regionGeometryWarningEl = null;
    const map = model.getSelectedMap();
    if (!map) {
      inspectorPane.appendChild(el("div", "maps-muted-hint", "请先新建或选择一张地图。"));
      return;
    }

    const selected = model.getSelectedEntity();
    const formCard = el("div", "maps-inspector__card");

    if (selected?.kind === "region") {
      const region = map.regions.find((r) => r.id === selected.id);
      if (region) {
        const cardHead = el("div", "maps-inspector__head");
        cardHead.append(
          el("span", "maps-inspector__title", "区域属性"),
          createButton({
            el,
            label: "返回地图属性",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              model.selectEntity(null);
              renderAll();
            },
          }),
        );
        formCard.appendChild(cardHead);

        const idInput = createInput({ el, value: region.id, ariaLabel: "区域 ID" });
        idInput.onchange = () => {
          model.updateRegion(map.id, region.id, { id: idInput.value.trim() });
          renderAll();
        };
        const nameInput = createInput({ el, value: region.name, ariaLabel: "区域名称" });
        nameInput.oninput = () => {
          model.updateRegion(map.id, region.id, { name: nameInput.value });
          syncDirtyUi();
          renderCanvas();
        };
        nameInput.onchange = () => renderAll();

        // 父区域下拉：排除自身及后代，从 UI 上防止成环
        const excluded = getDescendantRegionIds(map, region.id);
        const parentOptions = [
          { value: "", label: "（顶层大区域，无父级）" },
          ...map.regions
            .filter((r) => !excluded.has(r.id))
            .map((r) => ({ value: r.id, label: `${r.name || r.id} (${r.id})` })),
        ];
        const parentSelect = createSelect({
          el,
          options: parentOptions,
          value: region.parentId ?? "",
          ariaLabel: "父区域",
        });
        parentSelect.onchange = () => {
          model.updateRegion(map.id, region.id, { parentId: parentSelect.value || null });
          renderAll();
        };

        const levelInput = createInput({
          el,
          type: "number",
          value: String(Number.isFinite(region.level) ? region.level : 1),
          ariaLabel: "区域 level",
        });
        levelInput.step = "any";
        levelInput.oninput = () => {
          model.updateRegion(map.id, region.id, { level: Number(levelInput.value) });
          syncDirtyUi();
          renderCanvas();
        };

        const descInput = el("textarea", "of-input maps-textarea");
        descInput.rows = 3;
        descInput.value = region.description ?? "";
        descInput.placeholder = "区域地形、危险度或氛围说明（可注入给 GM 参考）";
        descInput.oninput = () => {
          model.updateRegion(map.id, region.id, { description: descInput.value });
          syncDirtyUi();
        };

        formCard.append(
          makeField("区域 ID", idInput),
          makeField("区域名称", nameInput),
          makeField("父级区域（防成环）", parentSelect),
          makeField("区域 level", levelInput),
          makeField("描述", descInput),
        );
        formCard.appendChild(
          buildLabelTuningSection(region, (patch, opts) => {
            model.updateRegion(map.id, region.id, patch);
            syncDirtyUi();
            if (opts?.rerenderCanvas) renderCanvas();
          }),
        );

        // 顶点列表编辑
        const vertexSection = el("div", "maps-vertex-editor");
        const vHead = el("div", "maps-section-head");
        vHead.append(
          el("span", "maps-section-title", `多边形顶点（${region.polygon.length}）`),
          createButton({
            el,
            label: "+ 顶点",
            variant: "ghost",
            size: "sm",
            title: "在末尾追加顶点",
            onClick: () => {
              const liveMap = model.getMap(map.id) ?? map;
              const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
              if (!liveRegion) return;
              const last = liveRegion.polygon[liveRegion.polygon.length - 1] ?? {
                x: liveMap.width / 2,
                y: liveMap.height / 2,
              };
              const nextX = roundCoord(Math.min(liveMap.width, last.x + 20));
              model.pushHistorySnapshot("添加顶点");
              const newIndex = model.insertRegionVertex(liveMap.id, liveRegion.id, liveRegion.polygon.length, nextX, last.y);
              if (newIndex !== -1) {
                setFeedback("ok", `已添加顶点 #${newIndex + 1}（请记得保存地图）。`);
              }
              renderAll();
            },
          }),
        );
        vertexSection.appendChild(vHead);
        const geometryNow = validateRegionPolygonGeometry(region.polygon);
        const geometryBanner = el("div", "maps-geometry-warning");
        geometryBanner.hidden = geometryNow.ok;
        geometryBanner.textContent = geometryNow.ok ? "" : `几何提示：${geometryNow.warnings.join("；")}`;
        regionGeometryWarningEl = geometryBanner;
        vertexSection.appendChild(geometryBanner);
        const vList = el("div", "maps-vertex-list");
        region.polygon.forEach((pt, idx) => {
          const row = el("div", "maps-vertex-row maps-region-vertex-row");
          row.setAttribute?.("data-vertex-index", String(idx));
          if (hoveredVertexIndex === idx) row.classList?.add?.("is-hovered");
          regionVertexRowEls.set(idx, row);
          row.addEventListener?.("pointerenter", () => setHoveredRegionVertex(idx));
          row.addEventListener?.("pointerleave", () => {
            if (hoveredVertexIndex === idx) setHoveredRegionVertex(null);
          });
          const xInp = createInput({ el, type: "number", value: String(pt.x), ariaLabel: `顶点 ${idx + 1} X` });
          xInp.step = "any";
          xInp.oninput = () => {
            const next = region.polygon.map((p, i) => (i === idx ? { ...p, x: Number(xInp.value) } : p));
            model.updateRegion(map.id, region.id, { polygon: next });
            syncDirtyUi();
            renderCanvas();
          };
          const yInp = createInput({ el, type: "number", value: String(pt.y), ariaLabel: `顶点 ${idx + 1} Y` });
          yInp.step = "any";
          yInp.oninput = () => {
            const next = region.polygon.map((p, i) => (i === idx ? { ...p, y: Number(yInp.value) } : p));
            model.updateRegion(map.id, region.id, { polygon: next });
            syncDirtyUi();
            renderCanvas();
          };
          regionVertexInputRefs.set(idx, { xInput: xInp, yInput: yInp });
          const insBtn = createButton({
            el,
            label: "+",
            variant: "ghost",
            size: "sm",
            title: "在此点后插点",
            ariaLabel: `在顶点 ${idx + 1} 后插入顶点`,
            onClick: () => {
              const liveMap = model.getMap(map.id) ?? map;
              const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
              if (!liveRegion) return;
              const count = liveRegion.polygon.length;
              const a = liveRegion.polygon[idx];
              const b = liveRegion.polygon[(idx + 1) % count];
              if (!a || !b) return;
              model.pushHistorySnapshot("插入顶点");
              const newIndex = model.insertRegionVertex(
                liveMap.id,
                liveRegion.id,
                idx + 1,
                (a.x + b.x) / 2,
                (a.y + b.y) / 2,
              );
              if (newIndex !== -1) {
                setFeedback("ok", `已在顶点 #${idx + 1} 后插入顶点 #${newIndex + 1}（请记得保存地图）。`);
              }
              renderAll();
            },
          });
          insBtn.classList.add("maps-vertex-insert-btn");
          const rmBtn = createButton({
            el,
            label: "×",
            variant: "ghost",
            size: "sm",
            disabled: region.polygon.length <= 3,
            title: "删除顶点（至少保留 3 个）",
            onClick: () => {
              const liveMap = model.getMap(map.id) ?? map;
              const liveRegion = liveMap?.regions?.find((r) => r.id === region.id);
              if (!liveRegion) return;
              if (liveRegion.polygon.length <= 3) {
                setFeedback("warning", "多边形至少保留 3 个顶点");
                return;
              }
              model.pushHistorySnapshot("删除顶点");
              const removed = model.deleteRegionVertex(liveMap.id, liveRegion.id, idx);
              if (!removed) {
                setFeedback("warning", "多边形至少保留 3 个顶点");
                return;
              }
              hoveredVertexIndex = null;
              setFeedback("ok", `已删除顶点 #${idx + 1}（请记得保存地图）。`);
              renderAll();
            },
          });
          const rowActions = el("div", "maps-vertex-actions");
          rowActions.append(insBtn, rmBtn);
          row.append(el("span", "maps-vertex-idx", `#${idx + 1}`), xInp, yInp, rowActions);
          vList.appendChild(row);
        });
        vertexSection.appendChild(vList);
        vertexSection.appendChild(
          el(
            "div",
            "maps-region-hint",
            "画布快捷操作：拖动顶点调整位置；拖动边中点或双击边插入顶点；Alt/Shift + 点击或右键顶点删除；按住 Shift 拖动区域可整体平移；按住 Ctrl/Meta 临时绕过吸附。",
          ),
        );
        formCard.appendChild(vertexSection);

        formCard.appendChild(
          buildPassabilitySection(region, (patch, opts) => {
            model.updateRegion(map.id, region.id, patch);
            syncDirtyUi();
            if (opts?.rerenderCanvas) renderCanvas();
            if (!opts?.silent && !opts?.rerenderCanvas) renderInspector();
          }),
        );

        formCard.appendChild(
          buildTagEditor(region.tags, (nextTags, opts) => {
            model.updateRegion(map.id, region.id, { tags: nextTags });
            syncDirtyUi();
            if (!opts?.silent) renderInspector();
          }),
        );

        const delRegionBtn = createButton({
          el,
          label: "删除此区域",
          variant: "danger",
          size: "sm",
          onClick: () => {
            if (!confirm(`确定删除区域「${region.name || region.id}」？（其子区域将提升为顶层，归属地点的显式区域引用将被清空）`)) return;
            model.pushHistorySnapshot("删除区域");
            model.deleteRegion(map.id, region.id);
            setFeedback("ok", `已删除区域「${region.name || region.id}」。`);
            renderAll();
          },
        });
        formCard.appendChild(delRegionBtn);
      }
    } else if (selected?.kind === "road") {
      const road = (map.roads ?? []).find((r) => r.id === selected.id);
      if (road) {
        const cardHead = el("div", "maps-inspector__head");
        cardHead.append(
          el("span", "maps-inspector__title", "道路属性"),
          createButton({
            el,
            label: "返回地图属性",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              model.selectEntity(null);
              renderAll();
            },
          }),
        );
        formCard.appendChild(cardHead);

        const idInput = createInput({ el, value: road.id, ariaLabel: "道路 ID" });
        idInput.onchange = () => {
          model.updateRoad(map.id, road.id, { id: idInput.value.trim() });
          renderAll();
        };
        const nameInput = createInput({ el, value: road.name, ariaLabel: "道路名称" });
        nameInput.oninput = () => {
          model.updateRoad(map.id, road.id, { name: nameInput.value });
          syncDirtyUi();
          renderCanvas();
        };
        nameInput.onchange = () => renderAll();

        const biRow = el("label", "maps-checkbox-row");
        const biChk = el("input");
        biChk.type = "checkbox";
        biChk.checked = road.bidirectional !== false;
        biChk.onchange = () => {
          model.updateRoad(map.id, road.id, { bidirectional: biChk.checked });
          syncDirtyUi();
          renderCanvas();
        };
        biRow.append(biChk, el("span", null, "双向通行（关闭则为单向箭头）"));

        const levelInput = createInput({
          el,
          type: "number",
          value: road.level !== undefined && road.level !== null && Number.isFinite(road.level) ? String(road.level) : "",
          placeholder: "留空继承所在区域 level",
          ariaLabel: "道路 level",
        });
        levelInput.step = "any";
        levelInput.oninput = () => {
          const raw = levelInput.value.trim();
          model.updateRoad(map.id, road.id, { level: raw === "" ? undefined : Number(raw) });
          syncDirtyUi();
        };

        const descInput = el("textarea", "of-input maps-textarea");
        descInput.rows = 3;
        descInput.value = road.description ?? "";
        descInput.placeholder = "道路路况、地形或隐秘通道说明";
        descInput.oninput = () => {
          model.updateRoad(map.id, road.id, { description: descInput.value });
          syncDirtyUi();
        };

        formCard.append(
          makeField("道路 ID", idInput),
          makeField("道路名称", nameInput),
          biRow,
          makeField("独立 level（可选）", levelInput),
          makeField("描述", descInput),
        );
        formCard.appendChild(
          buildLabelTuningSection(road, (patch, opts) => {
            model.updateRoad(map.id, road.id, patch);
            syncDirtyUi();
            if (opts?.rerenderCanvas) renderCanvas();
          }),
        );

        // 折线顶点列表
        const vertexSection = el("div", "maps-vertex-editor");
        const vHead = el("div", "maps-section-head");
        vHead.append(
          el("span", "maps-section-title", `折线顶点（${road.points.length}）`),
          createButton({
            el,
            label: "+ 顶点",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              model.pushHistorySnapshot("添加道路顶点");
              const last = road.points[road.points.length - 1] ?? { x: map.width / 2, y: map.height / 2 };
              const nextX = roundCoord(Math.min(map.width, last.x + 25));
              const newIndex = model.insertRoadVertex(
                map.id,
                road.id,
                road.points.length,
                nextX,
                last.y,
              );
              if (newIndex !== -1) {
                setFeedback("ok", `已添加道路顶点 #${newIndex + 1}（请记得保存地图）。`);
              }
              renderAll();
            },
          }),
        );
        vertexSection.appendChild(vHead);
        const vList = el("div", "maps-vertex-list");
        road.points.forEach((pt, idx) => {
          const row = el("div", "maps-vertex-row maps-road-vertex-row");
          const xInp = createInput({ el, type: "number", value: String(pt.x), ariaLabel: `道路顶点 ${idx + 1} X` });
          xInp.step = "any";
          xInp.oninput = () => {
            if (road.pointRefs?.[idx]) {
              model.unbindRoadVertex(map.id, road.id, idx);
            }
            const next = road.points.map((p, i) => (i === idx ? { ...p, x: Number(xInp.value) } : p));
            model.updateRoad(map.id, road.id, { points: next });
            syncDirtyUi();
            renderCanvas();
            renderTopologyDiagnostics();
          };
          const yInp = createInput({ el, type: "number", value: String(pt.y), ariaLabel: `道路顶点 ${idx + 1} Y` });
          yInp.step = "any";
          yInp.oninput = () => {
            if (road.pointRefs?.[idx]) {
              model.unbindRoadVertex(map.id, road.id, idx);
            }
            const next = road.points.map((p, i) => (i === idx ? { ...p, y: Number(yInp.value) } : p));
            model.updateRoad(map.id, road.id, { points: next });
            syncDirtyUi();
            renderCanvas();
            renderTopologyDiagnostics();
          };
          const rmBtn = createButton({
            el,
            label: "×",
            variant: "ghost",
            size: "sm",
            disabled: road.points.length <= 2,
            title: "删除顶点（至少保留 2 个）",
            onClick: () => {
              if (road.points.length <= 2) return;
              model.pushHistorySnapshot("删除道路顶点");
              const removed = model.deleteRoadVertex(map.id, road.id, idx);
              if (removed) setFeedback("ok", `已删除道路顶点 #${idx + 1}（请记得保存地图）。`);
              renderAll();
            },
          });
          const rowActions = el("div", "maps-vertex-actions");
          rowActions.appendChild(rmBtn);
          row.append(el("span", "maps-vertex-idx", `#${idx + 1}`), xInp, yInp, rowActions);
          const ref = road.pointRefs?.[idx] ?? null;
          if (ref !== null && ref !== undefined) {
            let badgeText = "";
            if (ref.kind === "location") {
              const target = map.locations.find((loc) => loc.id === ref.id);
              badgeText = `地点: ${target ? target.name || target.id : `${ref.id}（缺失）`}`;
            } else if (ref.kind === "junction") {
              const target = (map.junctions ?? []).find((junction) => junction.id === ref.id);
              badgeText = `路口: ${target ? target.name || target.id : `${ref.id}（缺失）`}`;
            } else {
              badgeText = `绑定: ${String(ref.kind ?? "")}:${String(ref.id ?? "")}`;
            }
            const bindingRow = el("div", "maps-vertex-binding");
            bindingRow.appendChild(el("span", "maps-vertex-binding__badge", badgeText));
            const unbindBtn = createButton({
              el,
              label: "解绑",
              variant: "ghost",
              size: "sm",
              title: "解除该顶点的拓扑绑定（保留当前坐标）",
              onClick: () => {
                model.pushHistorySnapshot("解绑道路顶点");
                if (model.unbindRoadVertex(map.id, road.id, idx)) {
                  setFeedback("ok", `已解绑道路顶点 #${idx + 1}（保留当前坐标，请记得保存地图）。`);
                }
                renderAll();
              },
            });
            unbindBtn.classList.add("maps-vertex-binding__unbind");
            bindingRow.appendChild(unbindBtn);
            row.appendChild(bindingRow);
          }
          vList.appendChild(row);
        });
        vertexSection.appendChild(vList);

        // 分段移速系数（可选，长度 === points.length - 1）
        const segCount = Math.max(0, road.points.length - 1);
        const hasSegFactors = Array.isArray(road.segmentFactors) && road.segmentFactors.length > 0;
        const segHead = el("div", "maps-section-head maps-section-head--spaced");
        segHead.append(
          el("span", "maps-section-title", `分段移速系数（${segCount} 段）`),
          createButton({
            el,
            label: hasSegFactors ? "清除分段系数" : "启用分段系数",
            variant: "ghost",
            size: "sm",
            disabled: segCount === 0,
            onClick: () => {
              if (hasSegFactors) {
                model.updateRoad(map.id, road.id, { segmentFactors: undefined });
              } else {
                model.updateRoad(map.id, road.id, {
                  segmentFactors: Array.from({ length: segCount }, () => 1),
                });
              }
              renderAll();
            },
          }),
        );
        vertexSection.appendChild(segHead);
        if (hasSegFactors) {
          const segList = el("div", "maps-segfactor-list");
          for (let i = 0; i < segCount; i += 1) {
            const row = el("div", "maps-segfactor-row");
            const sfInp = createInput({
              el,
              type: "number",
              value: String(Number.isFinite(road.segmentFactors[i]) ? road.segmentFactors[i] : 1),
              ariaLabel: `第 ${i + 1} 段移速系数`,
            });
            sfInp.step = "any";
            sfInp.min = "0.01";
            sfInp.oninput = () => {
              const next = Array.from({ length: segCount }, (_, k) =>
                k === i ? Number(sfInp.value) : (road.segmentFactors[k] ?? 1),
              );
              model.updateRoad(map.id, road.id, { segmentFactors: next });
              syncDirtyUi();
            };
            row.append(el("span", "maps-vertex-idx", `${i + 1}→${i + 2}`), sfInp);
            segList.appendChild(row);
          }
          vertexSection.appendChild(segList);
        }
        formCard.appendChild(vertexSection);

        formCard.appendChild(
          buildPassabilitySection(
            road,
            (patch, opts) => {
              model.updateRoad(map.id, road.id, patch);
              syncDirtyUi();
              if (opts?.rerenderCanvas) renderCanvas();
              if (!opts?.silent && !opts?.rerenderCanvas) renderInspector();
            },
            { collapsible: true },
          ),
        );

        formCard.appendChild(
          buildTagEditor(road.tags, (nextTags, opts) => {
            model.updateRoad(map.id, road.id, { tags: nextTags });
            syncDirtyUi();
            renderCanvas();
            if (!opts?.silent) renderInspector();
          }),
        );

        const delRoadBtn = createButton({
          el,
          label: "删除此道路",
          variant: "danger",
          size: "sm",
          onClick: () => {
            if (!confirm(`确定删除道路「${road.name || road.id}」？`)) return;
            model.pushHistorySnapshot("删除道路");
            model.deleteRoad(map.id, road.id);
            setFeedback("ok", `已删除道路「${road.name || road.id}」。`);
            renderAll();
          },
        });
        formCard.appendChild(delRoadBtn);
      }
    } else if (selected?.kind === "junction") {
      const junction = (map.junctions ?? []).find((item) => item.id === selected.id);
      if (junction) {
        const cardHead = el("div", "maps-inspector__head");
        cardHead.append(
          el("span", "maps-inspector__title", "连接点属性"),
          createButton({
            el,
            label: "返回地图属性",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              model.selectEntity(null);
              renderAll();
            },
          }),
        );
        formCard.appendChild(cardHead);
        formCard.appendChild(el("div", "maps-muted-hint", `连接点 ID：${junction.id}`));

        const nameInput = createInput({
          el,
          value: junction.name ?? "",
          placeholder: "如：冷山北口",
          ariaLabel: "连接点名称",
        });
        nameInput.oninput = () => {
          model.updateJunction(map.id, junction.id, { name: nameInput.value });
          syncDirtyUi();
          renderCanvas();
        };
        nameInput.onchange = () => renderAll();

        const xInput = createInput({
          el,
          type: "number",
          value: String(junction.x),
          ariaLabel: "连接点 X 坐标",
        });
        xInput.step = "any";
        xInput.oninput = () => {
          model.updateJunction(map.id, junction.id, { x: Number(xInput.value) });
          syncDirtyUi();
          renderCanvas();
          renderTopologyDiagnostics();
        };
        const yInput = createInput({
          el,
          type: "number",
          value: String(junction.y),
          ariaLabel: "连接点 Y 坐标",
        });
        yInput.step = "any";
        yInput.oninput = () => {
          model.updateJunction(map.id, junction.id, { y: Number(yInput.value) });
          syncDirtyUi();
          renderCanvas();
          renderTopologyDiagnostics();
        };
        const xyRow = el("div", "maps-inline-grid");
        xyRow.append(makeField("X 坐标", xInput), makeField("Y 坐标", yInput));
        formCard.append(makeField("连接点名称", nameInput), xyRow);

        const connectedRoads = [];
        for (const road of map.roads ?? []) {
          const vertexIndexes = [];
          (road.pointRefs ?? []).forEach((ref, index) => {
            if (ref && ref.kind === "junction" && ref.id === junction.id) {
              vertexIndexes.push(index + 1);
            }
          });
          if (vertexIndexes.length > 0) connectedRoads.push({ road, vertexIndexes });
        }
        const roadsSection = el("div", "maps-topology-links");
        roadsSection.appendChild(
          el("span", "maps-section-title", `已接入道路（${connectedRoads.length}）`),
        );
        if (connectedRoads.length === 0) {
          roadsSection.appendChild(el("div", "maps-muted-hint", "当前没有道路顶点绑定到此连接点。"));
        } else {
          const list = el("div", "maps-quicklist");
          for (const { road, vertexIndexes } of connectedRoads) {
            const item = el("button", "maps-quicklist__item");
            item.type = "button";
            item.append(
              el("span", "maps-quicklist__name", road.name || road.id),
              el("span", "maps-quicklist__meta", `顶点 ${vertexIndexes.map((n) => `#${n}`).join("、")}`),
            );
            item.onclick = () => {
              model.selectEntity({ kind: "road", id: road.id });
              renderAll();
            };
            list.appendChild(item);
          }
          roadsSection.appendChild(list);
        }
        formCard.appendChild(roadsSection);

        const splitBtn = createButton({
          el,
          label: "拆分/解绑连接点",
          variant: "secondary",
          size: "sm",
          title: "解除全部道路对该连接点的引用并删除连接点，保留各道路当前顶点坐标",
          onClick: () => {
            model.pushHistorySnapshot("拆分连接点");
            if (model.splitJunction(map.id, junction.id)) {
              setFeedback("ok", `已拆分连接点「${junction.name || junction.id}」，道路保留当前顶点坐标（请记得保存地图）。`);
            }
            renderAll();
          },
        });
        splitBtn.classList.add("maps-junction-split-btn");
        const deleteBtn = createButton({
          el,
          label: "删除连接点",
          variant: "danger",
          size: "sm",
          onClick: () => {
            if (!confirm(`确定删除连接点「${junction.name || junction.id}」？（接入道路将解除绑定并保留当前坐标）`)) return;
            model.pushHistorySnapshot("删除连接点");
            model.deleteJunction(map.id, junction.id);
            setFeedback("ok", `已删除连接点「${junction.name || junction.id}」（请记得保存地图）。`);
            renderAll();
          },
        });
        deleteBtn.classList.add("maps-junction-delete-btn");
        const actions = el("div", "maps-topology-links__actions");
        actions.append(splitBtn, deleteBtn);
        formCard.appendChild(actions);
      }
    } else if (selected?.kind === "location") {
      const loc = map.locations.find((l) => l.id === selected.id);
      if (loc) {
        const preview = computeClientRegionLevelPreview(map, loc);
        const cardHead = el("div", "maps-inspector__head");
        cardHead.append(
          el("span", "maps-inspector__title", "地点属性"),
          createButton({
            el,
            label: "返回地图属性",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              model.selectEntity(null);
              renderAll();
            },
          }),
        );
        formCard.appendChild(cardHead);

        const idInput = createInput({ el, value: loc.id, ariaLabel: "地点 ID" });
        idInput.onchange = () => {
          model.updateLocation(map.id, loc.id, { id: idInput.value.trim() });
          renderAll();
        };
        const nameInput = createInput({ el, value: loc.name, ariaLabel: "地点名称" });
        nameInput.oninput = () => {
          model.updateLocation(map.id, loc.id, { name: nameInput.value });
          syncDirtyUi();
          renderCanvas();
        };
        nameInput.onchange = () => renderAll();

        const xInput = createInput({ el, type: "number", value: String(loc.x), ariaLabel: "地点 X 坐标" });
        xInput.step = "any";
        xInput.oninput = () => {
          model.updateLocation(map.id, loc.id, { x: Number(xInput.value) });
          syncDirtyUi();
          renderCanvas();
          renderTopologyDiagnostics();
          updateLevelHint();
        };
        const yInput = createInput({ el, type: "number", value: String(loc.y), ariaLabel: "地点 Y 坐标" });
        yInput.step = "any";
        yInput.oninput = () => {
          model.updateLocation(map.id, loc.id, { y: Number(yInput.value) });
          syncDirtyUi();
          renderCanvas();
          renderTopologyDiagnostics();
          updateLevelHint();
        };
        const xyRow = el("div", "maps-inline-grid");
        xyRow.append(makeField("X 坐标", xInput), makeField("Y 坐标", yInput));

        const regionSelect = createSelect({
          el,
          options: [
            { value: "", label: "（按坐标自动推导）" },
            ...map.regions.map((r) => ({ value: r.id, label: `${r.name || r.id} (Lv.${formatCoord(r.level)})` })),
          ],
          value: loc.regionId ?? "",
          ariaLabel: "归属区域",
        });
        regionSelect.onchange = () => {
          model.updateLocation(map.id, loc.id, { regionId: regionSelect.value || null });
          renderAll();
        };

        const levelInput = createInput({
          el,
          type: "number",
          value: loc.level !== undefined && loc.level !== null && Number.isFinite(loc.level) ? String(loc.level) : "",
          placeholder: preview.inherited && preview.level !== null ? `留空继承 Lv.${formatCoord(preview.level)}` : "留空则自动继承区域 level",
          ariaLabel: "地点独立 level",
        });
        levelInput.step = "any";

        const levelHint = el("div", "maps-muted-hint");
        const updateLevelHint = () => {
          const nextPreview = computeClientRegionLevelPreview(map, loc);
          const chainInfo = nextPreview.chainText ? `区域链：${nextPreview.chainText}` : "未命中任何区域";
          if (nextPreview.source === "explicit") {
            levelHint.textContent = `${chainInfo} · 当前使用独立 Lv.${formatCoord(nextPreview.level)}`;
          } else if (nextPreview.source === "inherited") {
            levelHint.textContent = `${chainInfo} · 自动继承 Lv.${formatCoord(nextPreview.level)}`;
          } else {
            levelHint.textContent = `${chainInfo} · 无有效 level`;
          }
        };
        updateLevelHint();

        levelInput.oninput = () => {
          const raw = levelInput.value.trim();
          model.updateLocation(map.id, loc.id, { level: raw === "" ? undefined : Number(raw) });
          syncDirtyUi();
          renderCanvas();
          updateLevelHint();
        };

        const descInput = el("textarea", "of-input maps-textarea");
        descInput.rows = 3;
        descInput.value = loc.description ?? "";
        descInput.placeholder = "地点详情说明";
        descInput.oninput = () => {
          model.updateLocation(map.id, loc.id, { description: descInput.value });
          syncDirtyUi();
        };

        formCard.append(
          makeField("地点 ID", idInput),
          makeField("地点名称", nameInput),
          xyRow,
          makeField("归属区域", regionSelect),
          makeField("独立 level（留空继承）", levelInput),
          levelHint,
          makeField("描述", descInput),
        );
        formCard.appendChild(
          buildLabelTuningSection(loc, (patch, opts) => {
            model.updateLocation(map.id, loc.id, patch);
            syncDirtyUi();
            if (opts?.rerenderCanvas) renderCanvas();
          }),
        );

        formCard.appendChild(
          buildPassabilitySection(loc, (patch, opts) => {
            model.updateLocation(map.id, loc.id, patch);
            syncDirtyUi();
            if (opts?.rerenderCanvas) renderCanvas();
            if (!opts?.silent && !opts?.rerenderCanvas) renderInspector();
          }),
        );

        formCard.appendChild(
          buildTagEditor(loc.tags, (nextTags, opts) => {
            model.updateLocation(map.id, loc.id, { tags: nextTags });
            syncDirtyUi();
            if (!opts?.silent) renderInspector();
          }),
        );

        const delLocBtn = createButton({
          el,
          label: "删除此地点",
          variant: "danger",
          size: "sm",
          onClick: () => {
            if (!confirm(`确定删除地点「${loc.name || loc.id}」？`)) return;
            model.pushHistorySnapshot("删除地点");
            model.deleteLocation(map.id, loc.id);
            setFeedback("ok", `已删除地点「${loc.name || loc.id}」。`);
            renderAll();
          },
        });
        formCard.appendChild(delLocBtn);
      }
    } else {
      // 未选中实体：地图属性 + 背景底图资产管理
      const cardHead = el("div", "maps-inspector__head");
      cardHead.appendChild(el("span", "maps-inspector__title", "地图属性与背景底图"));
      formCard.appendChild(cardHead);

      const idInput = createInput({ el, value: map.id, ariaLabel: "地图 ID" });
      idInput.onchange = () => {
        model.updateMap(map.id, { id: idInput.value.trim() });
        renderAll();
      };
      const nameInput = createInput({ el, value: map.name, ariaLabel: "地图名称" });
      nameInput.oninput = () => {
        model.updateMap(map.id, { name: nameInput.value });
        syncDirtyUi();
        syncMapSelector();
      };
      const wInput = createInput({ el, type: "number", value: String(map.width), ariaLabel: "地图宽度" });
      wInput.min = "1";
      wInput.step = "any";
      wInput.onchange = () => {
        model.updateMap(map.id, { width: Number(wInput.value) });
        renderAll();
      };
      const hInput = createInput({ el, type: "number", value: String(map.height), ariaLabel: "地图高度" });
      hInput.min = "1";
      hInput.step = "any";
      hInput.onchange = () => {
        model.updateMap(map.id, { height: Number(hInput.value) });
        renderAll();
      };
      const whRow = el("div", "maps-inline-grid");
      whRow.append(makeField("宽度", wInput), makeField("高度", hInput));

      const kindSelect = createSelect({
        el,
        options: [
          { value: "", label: "（未指定）" },
          { value: "world", label: "世界图（world）" },
          { value: "submap", label: "子地图（submap）" },
          { value: "scene", label: "场景图（scene）" },
        ],
        value: map.kind ?? "",
        ariaLabel: "地图类型",
      });
      kindSelect.onchange = () => {
        model.updateMap(map.id, { kind: kindSelect.value || undefined });
        syncDirtyUi();
      };

      const routingSelect = createSelect({
        el,
        options: [
          { value: "straight", label: "直线寻路（straight）" },
          { value: "road", label: "道路寻路（road）" },
        ],
        value: map.routingMode ?? "straight",
        ariaLabel: "寻路模式",
      });
      routingSelect.onchange = () => {
        model.updateMap(map.id, { routingMode: routingSelect.value || "straight" });
        syncDirtyUi();
      };

      const scaleValue =
        map.scale !== null && map.scale !== undefined && Number.isFinite(map.scale.unitsPerPixel)
          ? map.scale.unitsPerPixel
          : null;
      const scaleInput = createInput({
        el,
        type: "number",
        value: scaleValue !== null ? String(scaleValue) : "",
        placeholder: "留空表示不启用比例尺",
        ariaLabel: "每像素现实距离",
      });
      scaleInput.step = "any";
      scaleInput.min = "0";
      const scaleUnitSelect = createSelect({
        el,
        options: [
          { value: "m", label: "米（m）" },
          { value: "km", label: "千米（km）" },
        ],
        value: map.scale?.unit === "km" ? "km" : "m",
        ariaLabel: "比例尺单位",
      });

      const encounterInput = createInput({
        el,
        type: "number",
        value: map.encounterDistance !== null && map.encounterDistance !== undefined && Number.isFinite(map.encounterDistance)
          ? String(map.encounterDistance)
          : "",
        placeholder: "留空不启用相遇检测",
        ariaLabel: "遭遇距离",
      });
      encounterInput.step = "any";
      encounterInput.min = "0.01";

      const encounterLabelEl = el(
        "span",
        "char-field__label",
        map.scale?.unit === "m" || map.scale?.unit === "km"
          ? `遭遇判定距离（${map.scale.unit}）`
          : "遭遇判定距离（encounterDistance）",
      );
      const encounterField = el("label", "char-field");
      encounterField.append(encounterLabelEl, encounterInput);

      const syncScaleDependents = () => {
        const current = model.getMap(map.id);
        const unit =
          current?.scale && (current.scale.unit === "m" || current.scale.unit === "km")
            ? current.scale.unit
            : null;
        encounterLabelEl.textContent = unit
          ? `遭遇判定距离（${unit}）`
          : "遭遇判定距离（encounterDistance）";
        syncDirtyUi();
        renderCanvas();
      };

      scaleInput.oninput = () => {
        const raw = scaleInput.value.trim();
        if (raw === "") {
          model.updateMap(map.id, { scale: null });
        } else {
          model.updateMap(map.id, {
            scale: {
              unitsPerPixel: Number(raw),
              unit: scaleUnitSelect.value === "km" ? "km" : "m",
            },
          });
        }
        syncScaleDependents();
      };
      scaleUnitSelect.onchange = () => {
        const unit = scaleUnitSelect.value === "km" ? "km" : "m";
        const raw = scaleInput.value.trim();
        const current = model.getMap(map.id);
        if (raw !== "") {
          model.updateMap(map.id, { scale: { unitsPerPixel: Number(raw), unit } });
          syncScaleDependents();
        } else if (current?.scale) {
          model.updateMap(map.id, {
            scale: { unitsPerPixel: current.scale.unitsPerPixel, unit },
          });
          syncScaleDependents();
        }
      };

      const calibrateBtn = createButton({
        el,
        label: "两点标定",
        variant: "secondary",
        size: "sm",
        onClick: () => startScaleCalibration(),
      });
      const scaleActions = el("div", "maps-scale-actions");
      scaleActions.append(calibrateBtn);
      const scaleRow = el("div", "maps-inline-grid");
      scaleRow.append(
        makeField("每像素现实距离（unitsPerPixel）", scaleInput),
        makeField("比例尺单位", scaleUnitSelect),
      );

      encounterInput.oninput = () => {
        const raw = encounterInput.value.trim();
        model.updateMap(map.id, { encounterDistance: raw === "" ? null : Number(raw) });
        syncDirtyUi();
      };

      const excludedMaps = getDescendantMapIds(model.getMaps(), map.id);
      const parentMapOptions = [
        { value: "", label: "（无父地图，顶层地图）" },
        ...model
          .getMaps()
          .filter((m) => !excludedMaps.has(m.id))
          .map((m) => ({ value: m.id, label: `${m.name || m.id} (${m.id})` })),
      ];
      const parentMapSelect = createSelect({
        el,
        options: parentMapOptions,
        value: map.parentMapId ?? "",
        ariaLabel: "父地图",
      });
      parentMapSelect.onchange = () => {
        const nextParent = parentMapSelect.value || null;
        model.updateMap(map.id, {
          parentMapId: nextParent,
          parentLocationId: null,
        });
        renderAll();
      };

      const parentMapObj = map.parentMapId ? model.getMap(map.parentMapId) : null;
      const parentLocOptions = [
        { value: "", label: parentMapObj ? "（请选择挂载地点）" : "（先选择父地图）" },
        ...(parentMapObj?.locations ?? []).map((l) => ({
          value: l.id,
          label: `${l.name || l.id} (${l.id})`,
        })),
      ];
      const parentLocSelect = createSelect({
        el,
        options: parentLocOptions,
        value: map.parentLocationId ?? "",
        ariaLabel: "父地点",
      });
      parentLocSelect.disabled = !parentMapObj;
      parentLocSelect.onchange = () => {
        model.updateMap(map.id, { parentLocationId: parentLocSelect.value || null });
        syncDirtyUi();
      };

      const modeRow = el("div", "maps-inline-grid");
      modeRow.append(makeField("地图类型", kindSelect), makeField("寻路模式", routingSelect));

      const parentRow = el("div", "maps-inline-grid");
      parentRow.append(makeField("父地图（防成环）", parentMapSelect), makeField("挂载地点", parentLocSelect));

      formCard.append(
        makeField("地图 ID", idInput),
        makeField("地图名称", nameInput),
        whRow,
        modeRow,
        scaleRow,
        el(
          "div",
          "maps-muted-hint",
          "比例尺留空表示不启用（沿用无量纲像素）；启用后按每像素现实距离换算移速与耗时，遭遇判定距离按所选单位解释。",
        ),
        scaleActions,
        encounterField,
        parentRow,
      );

      // 背景底图管理
      const bgSection = el("div", "maps-asset-section");
      bgSection.appendChild(el("span", "maps-section-title", "背景底图（PNG / JPEG / WebP，≤ 10MB）"));

      const assetOptions = [
        { value: "", label: "（无底图，使用坐标网格）" },
        ...assets.map((name) => ({ value: name, label: name })),
      ];
      if (map.background && !assets.includes(map.background)) {
        assetOptions.push({ value: map.background, label: `${map.background}（缺失）` });
      }
      const assetSelect = createSelect({
        el,
        options: assetOptions,
        value: map.background ?? "",
        ariaLabel: "选择背景底图",
      });
      assetSelect.onchange = () => {
        model.updateMap(map.id, { background: assetSelect.value || null });
        syncDirtyUi();
        renderCanvas();
        renderInspector();
      };

      const fileInput = el("input", "maps-file-input");
      fileInput.type = "file";
      fileInput.accept = "image/png,image/jpeg,image/webp";
      fileInput.disabled = uploading || !currentSetId;
      fileInput.setAttribute("aria-label", "上传背景底图");
      fileInput.onchange = async () => {
        const file = fileInput.files?.[0];
        if (!file || !currentSetId) return;
        uploading = true;
        fileInput.disabled = true;
        setFeedback("info", `正在上传底图「${file.name}」…`);
        try {
          const dataBase64 = await readFileAsDataUrl(file);
          const resp = await api(`/api/worlds/${encodeURIComponent(currentSetId)}/map-assets`, "POST", {
            filename: file.name,
            dataBase64,
          });
          if (disposed) return;
          const savedName = resp?.asset?.filename ?? file.name;
          if (!assets.includes(savedName)) {
            assets = [...assets, savedName].sort((a, b) => a.localeCompare(b));
          }
          model.updateMap(map.id, { background: savedName });
          setFeedback("ok", `已上传并绑定底图「${savedName}」（请记得保存地图）。`);
          renderAll();
        } catch (err) {
          if (disposed) return;
          setFeedback("error", `底图上传失败：${err?.message ?? String(err)}`);
        } finally {
          uploading = false;
          fileInput.disabled = false;
          fileInput.value = "";
        }
      };

      const deleteAssetBtn = createButton({
        el,
        label: "删除当前底图资产",
        variant: "danger",
        size: "sm",
        disabled: !map.background || !assets.includes(map.background) || !currentSetId,
        onClick: async () => {
          const filename = map.background;
          if (!filename || !currentSetId) return;
          if (!confirm(`确定从世界包永久删除底图文件「${filename}」？引用它的地图将解除绑定。`)) return;
          try {
            await api(
              `/api/worlds/${encodeURIComponent(currentSetId)}/map-assets/${encodeURIComponent(filename)}`,
              "DELETE",
            );
            if (disposed) return;
            assets = assets.filter((a) => a !== filename);
            for (const m of model.getMaps()) {
              if (m.background === filename) model.updateMap(m.id, { background: null });
            }
            setFeedback("ok", `已删除底图资产「${filename}」。`);
            renderAll();
          } catch (err) {
            if (disposed) return;
            setFeedback("error", `删除底图失败：${err?.message ?? String(err)}`);
          }
        },
      });

      bgSection.append(assetSelect, fileInput, deleteAssetBtn);
      formCard.appendChild(bgSection);
    }

    inspectorPane.appendChild(formCard);

    // 底部快捷跳转列表：区域（按层级缩进）与地点
    const listsCard = el("div", "maps-inspector__card maps-quicklists");
    const regionTitleRow = el("div", "maps-section-head");
    regionTitleRow.appendChild(el("span", "maps-section-title", `区域列表（${map.regions.length}）`));
    listsCard.appendChild(regionTitleRow);

    if (map.regions.length === 0) {
      listsCard.appendChild(el("div", "maps-muted-hint", "暂无区域。可切换至「绘制矩形区域」或「绘制多边形区域」工具创建。"));
    } else {
      const rList = el("div", "maps-quicklist");
      const ordered = buildIndentedRegionOrder(map);
      for (const { region, depth } of ordered) {
        const active = selected?.kind === "region" && selected.id === region.id;
        const item = el("button", `maps-quicklist__item${active ? " is-active" : ""}`);
        item.type = "button";
        item.style.paddingLeft = `${8 + Math.min(depth, 5) * 14}px`;
        const prefix = depth > 0 ? "└ " : "";
        item.append(
          el("span", "maps-quicklist__name", `${prefix}${region.name || region.id}`),
          el("span", "maps-quicklist__meta", `Lv.${formatCoord(region.level)}`),
        );
        item.onclick = () => {
          model.selectEntity({ kind: "region", id: region.id });
          renderAll();
        };
        rList.appendChild(item);
      }
      listsCard.appendChild(rList);
    }

    const locTitleRow = el("div", "maps-section-head maps-section-head--spaced");
    locTitleRow.appendChild(el("span", "maps-section-title", `地点列表（${map.locations.length}）`));
    listsCard.appendChild(locTitleRow);

    if (map.locations.length === 0) {
      listsCard.appendChild(el("div", "maps-muted-hint", "暂无地点。可切换至「放置地点」工具点击画布创建。"));
    } else {
      const lList = el("div", "maps-quicklist");
      for (const loc of map.locations) {
        const active = selected?.kind === "location" && selected.id === loc.id;
        const preview = computeClientRegionLevelPreview(map, loc);
        const item = el("button", `maps-quicklist__item${active ? " is-active" : ""}`);
        item.type = "button";
        const lvTag = preview.level !== null ? `Lv.${formatCoord(preview.level)}${preview.inherited ? "·继" : ""}` : "—";
        item.append(
          el("span", "maps-quicklist__name", loc.name || loc.id),
          el("span", "maps-quicklist__meta", `(${formatCoord(loc.x)}, ${formatCoord(loc.y)}) · ${lvTag}`),
        );
        item.onclick = () => {
          model.selectEntity({ kind: "location", id: loc.id });
          renderAll();
        };
        lList.appendChild(item);
      }
      listsCard.appendChild(lList);
    }

    const roadTitleRow = el("div", "maps-section-head maps-section-head--spaced");
    roadTitleRow.appendChild(el("span", "maps-section-title", `道路列表（${(map.roads ?? []).length}）`));
    listsCard.appendChild(roadTitleRow);

    if (!map.roads || map.roads.length === 0) {
      listsCard.appendChild(el("div", "maps-muted-hint", "暂无道路。可切换至「绘制道路」工具点击画布创建。"));
    } else {
      const rdList = el("div", "maps-quicklist");
      for (const road of map.roads) {
        const active = selected?.kind === "road" && selected.id === road.id;
        const item = el("button", `maps-quicklist__item${active ? " is-active" : ""}`);
        item.type = "button";
        const flags = [];
        if (road.bidirectional === false) flags.push("单向");
        if (road.passable === false) flags.push("禁行");
        if (Array.isArray(road.tags) && road.tags.length > 0) flags.push("秘密");
        const suffix = flags.length > 0 ? ` · ${flags.join("/")}` : "";
        item.append(
          el("span", "maps-quicklist__name", road.name || road.id),
          el("span", "maps-quicklist__meta", `${road.points.length} 点${suffix}`),
        );
        item.onclick = () => {
          model.selectEntity({ kind: "road", id: road.id });
          renderAll();
        };
        rdList.appendChild(item);
      }
      listsCard.appendChild(rdList);
    }

    const junctionTitleRow = el("div", "maps-section-head maps-section-head--spaced");
    junctionTitleRow.appendChild(
      el("span", "maps-section-title", `连接点列表（${(map.junctions ?? []).length}）`),
    );
    listsCard.appendChild(junctionTitleRow);
    if ((map.junctions ?? []).length === 0) {
      listsCard.appendChild(
        el("div", "maps-muted-hint", "暂无连接点。可在道路顶点吸附到其他道路或线段时自动创建。"),
      );
    } else {
      const jList = el("div", "maps-quicklist");
      for (const junction of map.junctions ?? []) {
        const active = selected?.kind === "junction" && selected.id === junction.id;
        const item = el("button", `maps-quicklist__item${active ? " is-active" : ""}`);
        item.type = "button";
        item.append(
          el("span", "maps-quicklist__name", junction.name || junction.id),
          el("span", "maps-quicklist__meta", `(${formatCoord(junction.x)}, ${formatCoord(junction.y)})`),
        );
        item.onclick = () => {
          model.selectEntity({ kind: "junction", id: junction.id });
          renderAll();
        };
        jList.appendChild(item);
      }
      listsCard.appendChild(jList);
    }

    inspectorPane.appendChild(listsCard);
  }

  function makeField(label, control) {
    const wrap = el("label", "char-field");
    wrap.append(el("span", "char-field__label", label), control);
    return wrap;
  }

  function buildIndentedRegionOrder(map) {
    const byParent = new Map();
    const regionIds = new Set(map.regions.map((r) => r.id));
    for (const r of map.regions) {
      const key = r.parentId && regionIds.has(r.parentId) ? r.parentId : "__root__";
      let bucket = byParent.get(key);
      if (!bucket) {
        bucket = [];
        byParent.set(key, bucket);
      }
      bucket.push(r);
    }
    const result = [];
    const seen = new Set();
    const walk = (parentKey, depth) => {
      const kids = byParent.get(parentKey) ?? [];
      for (const r of kids) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        result.push({ region: r, depth });
        walk(r.id, depth + 1);
      }
    };
    walk("__root__", 0);
    for (const r of map.regions) {
      if (!seen.has(r.id)) result.push({ region: r, depth: 0 });
    }
    return result;
  }

  function renderAll() {
    if (disposed) return;
    syncMapSelector();
    syncDirtyUi();
    renderFeedback();
    renderTopologyDiagnostics();
    renderCanvas();
    renderInspector();
  }

  return {
    root,
    load({ setId, maps, assets: nextAssets, tagNames: nextTags, abilityNames: nextAbilities } = {}) {
      cancelDrawing();
      resetViewportState();
      currentSetId = typeof setId === "string" ? setId : "";
      assets = Array.isArray(nextAssets) ? nextAssets.toSorted((a, b) => a.localeCompare(b)) : [];
      if (Array.isArray(nextTags)) {
        tagCandidates = [...nextTags];
        syncDatalist();
      }
      if (Array.isArray(nextAbilities)) {
        abilityCandidates = [...nextAbilities];
        syncAbilityDatalist();
      }
      model.load(maps ?? null);
      feedbackState = { tone: "", text: "" };
      renderAll();
    },
    setTagNames(nextTags) {
      tagCandidates = Array.isArray(nextTags) ? [...nextTags] : [];
      syncDatalist();
    },
    setAbilityNames(nextAbilities) {
      abilityCandidates = Array.isArray(nextAbilities) ? [...nextAbilities] : [];
      syncAbilityDatalist();
    },
    isDirty() {
      return model.isDirty();
    },
    setLayerVisibility(patch) {
      layerVisibility = normalizeMapLayerVisibility({ ...layerVisibility, ...(patch ?? {}) });
      renderCanvas();
      return { ...layerVisibility };
    },
    getLayerVisibility() {
      return { ...layerVisibility };
    },
    getViewport() {
      return viewport ? { ...viewport } : null;
    },
    resetViewport() {
      const map = model.getSelectedMap();
      if (!map) return null;
      const width = Number.isFinite(map.width) && map.width > 0 ? map.width : 1000;
      const height = Number.isFinite(map.height) && map.height > 0 ? map.height : 800;
      viewport = createMapViewport(width, height);
      viewportMapId = map.id;
      renderCanvas();
      return { ...viewport };
    },
    dispose() {
      disposed = true;
      if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
      scaleBarRaf = null;
      scaleBarResizeCleanup?.();
      scaleBarResizeCleanup = null;
      editorWindow?.removeEventListener?.("keydown", onEditorSpaceDown);
      editorWindow?.removeEventListener?.("keydown", onEditorHistoryKeyDown);
      editorWindow?.removeEventListener?.("keyup", onEditorSpaceUp);
      editorWindow?.removeEventListener?.("blur", onEditorWindowBlur);
      unsubscribeModel?.();
      cancelDrawing();
    },
  };
}
