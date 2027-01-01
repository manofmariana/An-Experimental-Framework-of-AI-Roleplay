/**
 * 游玩侧只读坐标地图查看器 DOM 层（el / api 注入，import 期零副作用，零 innerHTML）。
 *
 * 导出：
 * - sortRegionsByDepth：按深度升序排列区域，保证子区域绘制在父区域之上；
 * - createMapViewerView：可复用/可单测的只读地图查看器视图控制器（支持道路层、
 *   父子地图跳转、在途旅途轨迹与只读路线预览）；
 * - openMapViewer：基于 createModal 打开游玩页地图查看弹窗。
 */
import {
  createBadge,
  createButton,
  createEmptyState,
  createErrorState,
  createLoadingState,
  createModal,
  createSegmented,
  createSelect,
} from "../ui/index.js";
import {
  computeScaleBarSpec,
  formatMapDistanceValue,
  formatMapSpeedValue,
  polygonToSvgPoints,
  polylineToSvgPoints,
} from "./maps-model.js";
import { regionPolygonsOf } from "./map-geometry.js";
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

const SVG_NS = "http://www.w3.org/2000/svg";
let viewerSeq = 0;

const LAYER_OPTIONS = [
  { key: "regionBounds", label: "区域边界" },
  { key: "regionLabels", label: "区域名称" },
  { key: "parentRegionLabels", label: "父区域水印" },
  { key: "roads", label: "道路" },
  { key: "roadLabels", label: "道路名称" },
  { key: "barriers", label: "不可通行线" },
  { key: "barrierLabels", label: "不可通行线名称" },
  { key: "locationLabels", label: "地点名称" },
  { key: "levelBadges", label: "Lv. 徽标" },
];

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

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

function formatCoord(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function formatChainText(chain) {
  if (!Array.isArray(chain) || chain.length === 0) return "";
  return chain.map((item) => item?.name || item?.id || "").filter(Boolean).join(" › ");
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

function segmentsToPoints(segments, fallbackStart = null, fallbackEnd = null) {
  const pts = [];
  if (Array.isArray(segments) && segments.length > 0) {
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (!seg?.from || !seg?.to) continue;
      if (i === 0) pts.push({ x: seg.from.x, y: seg.from.y });
      pts.push({ x: seg.to.x, y: seg.to.y });
    }
  } else {
    if (fallbackStart && Number.isFinite(fallbackStart.x) && Number.isFinite(fallbackStart.y)) {
      pts.push({ x: fallbackStart.x, y: fallbackStart.y });
    }
    if (fallbackEnd && Number.isFinite(fallbackEnd.x) && Number.isFinite(fallbackEnd.y)) {
      pts.push({ x: fallbackEnd.x, y: fallbackEnd.y });
    }
  }
  return pts;
}

function appendPassabilityParts(parts, entity) {
  if (typeof entity?.speedFactor === "number" && Number.isFinite(entity.speedFactor)) {
    parts.push(`移速 ×${formatCoord(entity.speedFactor)}`);
  }
  if (entity?.passable === false) {
    parts.push("不可通行");
  } else if (entity?.passable === true) {
    parts.push("可通行");
  }
  if (Array.isArray(entity?.requiredAbilities) && entity.requiredAbilities.length > 0) {
    parts.push(`需能力：${entity.requiredAbilities.join("、")}`);
  }
}

/** 按 depth 升序排列可见区域（子区域位于上层，优先接收点击）。 */
export function sortRegionsByDepth(regions) {
  const list = Array.isArray(regions) ? [...regions] : [];
  return list.sort((a, b) => {
    const da = typeof a?.depth === "number" && Number.isFinite(a.depth) ? a.depth : 0;
    const db = typeof b?.depth === "number" && Number.isFinite(b.depth) ? b.depth : 0;
    if (da !== db) return da - db;
    return String(a?.id ?? "").localeCompare(String(b?.id ?? ""));
  });
}

/**
 * 创建只读地图查看器视图（供弹窗与纯单测复用）。
 * @param {{
 *   el: Function,
 *   api?: Function,
 *   initialMode?: "realistic" | "omniscient",
 *   fetchMap?: (mode: "realistic" | "omniscient") => Promise<any>,
 *   previewRoute?: (body: any) => Promise<any>,
 * }} deps
 */
export function createMapViewerView({ el, api, initialMode = "realistic", fetchMap, previewRoute } = {}) {
  const root = el("div", "map-viewer");
  const loadMapData =
    typeof fetchMap === "function"
      ? fetchMap
      : (mode) => api(`/api/session/map?mode=${encodeURIComponent(mode)}`);
  const callPreviewRoute =
    typeof previewRoute === "function"
      ? previewRoute
      : (body) => api("/api/session/map/preview-route", "POST", body);

  let mode = initialMode === "omniscient" ? "omniscient" : "realistic";
  let payload = null; // { enabled, maps, bindings, clock, travelConfig }
  let selectedMapId = null;
  let selectedItem = null; // { kind: "region" | "location" | "road" | "character", id: string } | null
  let loading = false;
  let errorMsg = "";
  let requestEpoch = 0;
  let previewEpoch = 0;
  let previewMode = false;
  let previewLoading = false;
  let previewResult = null;
  let disposed = false;
  let scaleBarState = null;
  let scaleBarRaf = null;
  let layerVisibility = normalizeMapLayerVisibility();
  let layerMenuOpen = false;
  let viewport = null;
  let viewportMapId = null;
  let hoveredItem = null;
  const regionGroupEls = new Map();
  let labelContext = null;
  let panGesture = null;
  let suppressNextClick = false;
  const viewerWindow = typeof globalThis === "object" ? globalThis.window : undefined;
  const onViewerResize = () => updateViewerScaleBar();
  const onViewerKeyDown = (ev) => {
    if (ev?.key === "Escape" && layerMenuOpen) {
      layerMenuOpen = false;
      renderBody();
    }
  };
  viewerWindow?.addEventListener?.("resize", onViewerResize);
  viewerWindow?.addEventListener?.("keydown", onViewerKeyDown);

  // ---- 顶栏：返回上级 / 多图切换 / 寻路模式 / 路线预览 / 拟真 vs 全知 / 刷新 ----
  const toolbar = el("div", "map-viewer__toolbar");
  const toolbarLeft = el("div", "map-viewer__toolbar-group");
  const toolbarRight = el("div", "map-viewer__toolbar-group");

  const parentBtn = createButton({
    el,
    label: "↑ 返回上级",
    variant: "secondary",
    size: "sm",
    onClick: () => {
      const active = getActiveMap();
      if (!active?.parentMapId) return;
      switchToMap(active.parentMapId);
    },
  });
  parentBtn.classList.add("map-viewer__parent-btn");
  parentBtn.hidden = true;

  const mapSelect = createSelect({ el, options: [], ariaLabel: "切换地图" });
  mapSelect.classList.add("map-viewer__map-select");
  mapSelect.onchange = () => {
    switchToMap(mapSelect.value || null);
  };

  const routingBadge = createBadge({ el, text: "直线寻路", tone: "neutral" });
  routingBadge.root.classList.add("map-viewer__routing-badge");
  routingBadge.root.hidden = true;

  const previewToggleBtn = createButton({
    el,
    label: "路线预览",
    variant: "secondary",
    size: "sm",
    onClick: () => {
      previewMode = !previewMode;
      syncToolbar();
      renderBody();
    },
  });
  previewToggleBtn.classList.add("map-viewer__preview-toggle");

  const modeSeg = createSegmented({
    el,
    items: [
      { value: "realistic", label: "拟真（迷雾）" },
      { value: "omniscient", label: "全知" },
    ],
    value: mode,
    size: "sm",
    ariaLabel: "地图视角模式",
    onChange: (next) => {
      const nextMode = next === "omniscient" ? "omniscient" : "realistic";
      if (nextMode === mode && !errorMsg) return;
      clearPreview();
      void load(nextMode);
    },
  });

  const refreshBtn = createButton({
    el,
    label: "刷新",
    variant: "secondary",
    size: "sm",
    onClick: () => void load(mode),
  });

  const revBadge = createBadge({
    el,
    text: mode === "omniscient" ? "全知视图" : "拟真迷雾",
    tone: mode === "omniscient" ? "warning" : "neutral",
  });

  toolbarLeft.append(parentBtn, mapSelect, routingBadge.root);
  toolbarRight.append(previewToggleBtn, revBadge.root, modeSeg.root, refreshBtn);
  toolbar.append(toolbarLeft, toolbarRight);

  const body = el("div", "map-viewer__body");
  const previewBanner = el("div", "map-viewer__preview-banner");
  previewBanner.hidden = true;
  const infoBar = el("div", "map-viewer__info");
  root.append(toolbar, body, previewBanner, infoBar);

  function getMapsList() {
    return Array.isArray(payload?.maps) ? payload.maps : [];
  }

  function hasMapId(mapId) {
    return Boolean(mapId) && getMapsList().some((m) => m.id === mapId);
  }

  function getActiveMap() {
    const maps = getMapsList();
    if (maps.length === 0) return null;
    return maps.find((m) => m.id === selectedMapId) ?? maps[0];
  }

  function clearPreview() {
    previewEpoch += 1;
    previewLoading = false;
    previewResult = null;
    renderPreviewBanner();
  }

  function switchToMap(targetMapId) {
    if (targetMapId !== selectedMapId) {
      viewport = null;
      viewportMapId = null;
      hoveredItem = null;
    }
    if (!targetMapId || !hasMapId(targetMapId)) {
      selectedMapId = targetMapId || null;
      selectedItem = null;
      clearPreview();
      renderBody();
      return;
    }
    selectedMapId = targetMapId;
    selectedItem = null;
    clearPreview();
    renderBody();
  }

  function clientToSvgPoint(event, svg, map) {
    if (!svg || !event || !map) return null;
    const rect = typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
    const vp = viewport ?? createMapViewport(map.width, map.height);
    const point = clientPointToMapPoint(rect, vp, event.clientX, event.clientY);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    return { x: roundCoord(point.x), y: roundCoord(point.y) };
  }

  function ensureViewport(map, width, height) {
    if (!viewport || viewportMapId !== map.id) {
      viewport = createMapViewport(width, height);
      viewportMapId = map.id;
    } else if (viewport.width !== width || viewport.height !== height) {
      viewport = clampMapViewport({ ...viewport, width, height });
    }
    return viewport;
  }

  function resetViewportState() {
    viewport = null;
    viewportMapId = null;
    hoveredItem = null;
  }

  function consumeSuppressedClick() {
    if (!suppressNextClick) return false;
    suppressNextClick = false;
    return true;
  }

  function setViewerHover(item) {
    const prev = hoveredItem;
    if (
      (prev?.kind ?? null) === (item?.kind ?? null) &&
      (prev?.id ?? null) === (item?.id ?? null)
    ) {
      return;
    }
    hoveredItem = item ? { kind: item.kind, id: item.id } : null;
    const hoveredRegionId = hoveredItem?.kind === "region" ? hoveredItem.id : null;
    for (const [rid, node] of regionGroupEls) {
      if (rid === hoveredRegionId) node.classList?.add?.("is-hovered");
      else node.classList?.remove?.("is-hovered");
    }
    refreshViewerLabels();
  }

  function viewerLabelBadge(kind, entity) {
    if (!layerVisibility.levelBadges || !entity) return "";
    if (kind === "location" || kind === "character") {
      const lv = entity.effectiveLevel ?? entity.level;
      return typeof lv === "number" && Number.isFinite(lv) ? `Lv.${formatCoord(lv)}` : "";
    }
    if (kind === "region") {
      const lv = entity.effectiveLevel ?? entity.level;
      return typeof lv === "number" && Number.isFinite(lv) ? `Lv.${formatCoord(lv)}` : "";
    }
    return "";
  }

  function buildViewerLayoutInput(map, width, height, reservedBoxes = []) {
    return {
      mapWidth: width,
      mapHeight: height,
      viewZoom: viewport.zoom,
      layers: layerVisibility,
      selected: selectedItem,
      hovered: hoveredItem,
      reservedBoxes,
      characters: (map.characters ?? []).map((ch) => ({
        ...ch,
        id: ch.cid,
        badge: "",
      })),
      locations: (map.locations ?? []).map((loc) => {
        const lv = viewerLabelBadge("location", loc);
        const child = loc.childMapId && hasMapId(loc.childMapId) ? "▸" : "";
        return { ...loc, badge: [lv, child].filter(Boolean).join(" ") };
      }),
      regions: (map.regions ?? []).map((region) => ({
        ...region,
        badge: viewerLabelBadge("region", region),
      })),
      roads: (map.roads ?? []).map((road) => ({ ...road, badge: "" })),
      barriers: (map.barriers ?? []).map((barrier) => ({ ...barrier, badge: "" })),
    };
  }

  function labelClassNames(item) {
    const classes = ["map-label", `map-label-${item.tier}`];
    if (item.highlighted) classes.push("map-label-highlighted");
    if (item.isWatermark) classes.push("map-label-watermark");
    if (item.muted) classes.push("is-muted");
    if (item.kind === "location") classes.push("map-label-location");
    else if (item.kind === "road") classes.push("map-label-road");
    else if (item.kind === "barrier") classes.push("map-label-barrier");
    else if (item.kind === "character") classes.push("map-label-character");
    else if (item.tier === "parent-region") classes.push("map-label-parent-region");
    else classes.push("map-label-leaf-region");
    return classes.join(" ");
  }

  function buildLabelNode(item, map) {
    const g = createSvgEl(el, "g", {
      class: labelClassNames(item),
      "data-label-key": item.key,
      "data-label-kind": item.kind,
      "data-label-tier": item.tier,
      opacity: item.opacity,
      "pointer-events": "none",
    });
    if ((item.kind === "road" || item.kind === "barrier") && item.angleDeg !== 0) {
      g.setAttribute?.("transform", `rotate(${item.angleDeg} ${item.x} ${item.y})`);
    }
    if (item.hasPill) {
      const pad = Math.max(2, item.fontSize * 0.5);
      g.appendChild(
        createSvgEl(el, "rect", {
          class: "map-label__pill",
          x: roundCoord(item.bbox.x),
          y: roundCoord(item.bbox.y),
          width: roundCoord(item.bbox.width),
          height: roundCoord(item.bbox.height),
          rx: roundCoord(Math.min(item.bbox.height / 2, pad)),
          ry: roundCoord(Math.min(item.bbox.height / 2, pad)),
        }),
      );
    }
    if (item.angleDeg !== 0 && (item.kind === "road" || item.kind === "barrier")) {
      g.appendChild(
        createSvgEl(el, "text", {
          x: item.x,
          y: item.y,
          class:
            item.kind === "barrier"
              ? "map-label__text map-label-barrier__text"
              : "map-label__text map-label-road__text",
          "font-size": item.fontSize,
          "text-anchor": item.textAnchor,
          "dominant-baseline": "central",
          "letter-spacing": 0,
        }, item.text),
      );
    } else {
      g.appendChild(
        createSvgEl(el, "text", {
          x: item.x,
          y: item.y,
          class: "map-label__text",
          "font-size": item.fontSize,
          "text-anchor": item.textAnchor,
          "dominant-baseline": "central",
        }, item.text),
      );
    }
    g.appendChild(createSvgEl(el, "title", null, item.fullText));
    g.setAttribute?.("data-full-text", item.fullText);
    return g;
  }

  function renderViewerLabelGroups(layout) {
    if (!labelContext) return;
    const parentGroup = labelContext.parentGroup;
    const foregroundGroup = labelContext.foregroundGroup;
    parentGroup.textContent = "";
    foregroundGroup.textContent = "";
    for (const item of layout.items) {
      if (item.hidden) continue;
      const node = buildLabelNode(item, labelContext.map);
      if (item.isWatermark) parentGroup.appendChild(node);
      else foregroundGroup.appendChild(node);
    }
  }

  function refreshViewerLabels() {
    if (!labelContext) return;
    const { map, width, height, reservedBoxes } = labelContext;
    const layout = computeMapLabelLayout(buildViewerLayoutInput(map, width, height, reservedBoxes));
    renderViewerLabelGroups(layout);
  }

  function measureReservedBoxes(svg, nodes, vp) {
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

  async function runPreview(reqBody) {
    const epoch = ++previewEpoch;
    previewLoading = true;
    renderPreviewBanner();
    try {
      const resp = await callPreviewRoute({ ...reqBody, mode });
      if (disposed || epoch !== previewEpoch) return;
      previewResult = resp ?? { ok: false, reason: "未返回路线测算结果" };
    } catch (err) {
      if (disposed || epoch !== previewEpoch) return;
      previewResult = { ok: false, reason: err?.message ?? String(err) };
    } finally {
      if (!disposed && epoch === previewEpoch) {
        previewLoading = false;
        renderBody();
      }
    }
  }

  function renderPreviewBanner() {
    previewBanner.textContent = "";
    if (!previewLoading && !previewResult) {
      previewBanner.hidden = true;
      previewBanner.className = "map-viewer__preview-banner";
      return;
    }
    previewBanner.hidden = false;
    if (previewLoading) {
      previewBanner.className = "map-viewer__preview-banner is-loading";
      previewBanner.appendChild(el("span", "map-viewer__preview-text", "正在测算路线…"));
      return;
    }
    if (previewResult.ok === true) {
      previewBanner.className = "map-viewer__preview-banner is-ok";
      const unit =
        previewResult.distanceUnit === "cm" ||
        previewResult.distanceUnit === "m" ||
        previewResult.distanceUnit === "km"
          ? previewResult.distanceUnit
          : null;
      const distanceText = unit
        ? formatMapDistanceValue(previewResult.totalDistance, unit)
        : formatCoord(previewResult.totalDistance);
      const speedUnit = previewResult.speedUnit ?? unit;
      const speedText =
        speedUnit === null || speedUnit === undefined
          ? formatCoord(previewResult.speed)
          : formatMapSpeedValue(previewResult.speed, speedUnit);
      const text = `路线预览：距离 ${distanceText} · 速度 ${speedText} · 预计耗时 ${formatCoord(previewResult.travelMinutes)} 分钟`;
      previewBanner.appendChild(el("span", "map-viewer__preview-text", text));
    } else {
      previewBanner.className = "map-viewer__preview-banner is-error";
      previewBanner.appendChild(
        el("span", "map-viewer__preview-text", `无法通行：${previewResult.reason ?? "未知原因"}`),
      );
    }
    const clearBtn = createButton({
      el,
      label: "清除预览",
      variant: "ghost",
      size: "sm",
      onClick: () => {
        clearPreview();
        renderBody();
      },
    });
    previewBanner.appendChild(clearBtn);
  }

  function syncToolbar() {
    const maps = getMapsList();
    const active = getActiveMap();
    mapSelect.textContent = "";
    if (maps.length === 0) {
      const opt = el("option", null, "无可用地图");
      opt.value = "";
      mapSelect.appendChild(opt);
      mapSelect.disabled = true;
      mapSelect.hidden = true;
      parentBtn.hidden = true;
      routingBadge.root.hidden = true;
    } else {
      for (const m of maps) {
        const opt = el("option", null, m.name || m.id);
        opt.value = m.id;
        opt.selected = active?.id === m.id;
        mapSelect.appendChild(opt);
      }
      mapSelect.disabled = maps.length <= 1;
      mapSelect.hidden = false;
      if (active) mapSelect.value = active.id;

      parentBtn.hidden = !(active?.parentMapId && hasMapId(active.parentMapId));
      routingBadge.root.hidden = !active;
      if (active) {
        const isRoad = active.routingMode === "road";
        routingBadge.set({
          text: isRoad ? "混合寻路" : "直线寻路",
          tone: isRoad ? "accent" : "neutral",
        });
      }
    }
    previewToggleBtn.classList.toggle("is-active", previewMode);
    previewToggleBtn.setAttribute?.("aria-pressed", previewMode ? "true" : "false");
    previewToggleBtn.disabled = maps.length === 0;
    modeSeg.setValue?.(mode);
    revBadge.set({
      text: mode === "omniscient" ? "全知视图" : "拟真迷雾",
      tone: mode === "omniscient" ? "warning" : "neutral",
    });
    refreshBtn.disabled = loading;
  }

  function renderInfoBar(map) {
    infoBar.textContent = "";
    if (!map) {
      infoBar.hidden = true;
      return;
    }
    infoBar.hidden = false;

    if (!selectedItem) {
      const regions = Array.isArray(map.regions) ? map.regions : [];
      const roads = Array.isArray(map.roads) ? map.roads : [];
      const barriers = Array.isArray(map.barriers) ? map.barriers : [];
      const locations = Array.isArray(map.locations) ? map.locations : [];
      const chars = Array.isArray(map.characters) ? map.characters : [];
      const tip = previewMode
        ? "路线预览模式已开启：点击地点或画布任意位置测算路线"
        : "点击区域、道路、不可通行线、地点或角色标记查看详情";
      infoBar.appendChild(
        el(
          "div",
          "map-viewer__info-empty",
          `可见区域 ${regions.length} · 道路 ${roads.length} · 不可通行线 ${barriers.length} · 地点 ${locations.length} · 角色 ${chars.length}（${tip}）`,
        ),
      );
      return;
    }

    const head = el("div", "map-viewer__info-head");
    const meta = el("div", "map-viewer__info-meta");

    if (selectedItem.kind === "character") {
      const ch = (map.characters ?? []).find((c) => c.cid === selectedItem.id);
      if (!ch) {
        selectedItem = null;
        renderInfoBar(map);
        return;
      }
      head.append(
        createBadge({ el, text: ch.isPlayer ? "主控" : "角色", tone: ch.isPlayer ? "accent" : "neutral" }).root,
        el("strong", "map-viewer__info-title", ch.name || ch.cid),
      );
      const chainText = formatChainText(ch.regionChain);
      const parts = [`坐标 (${formatCoord(ch.x)}, ${formatCoord(ch.y)})`];
      if (chainText) parts.push(`区域：${chainText}`);
      else if (ch.region) parts.push(`区域：${ch.region}`);
      if (ch.effectiveLevel !== null && ch.effectiveLevel !== undefined) {
        parts.push(`有效 Lv.${formatCoord(ch.effectiveLevel)}`);
      }
      if (ch.locationName) parts.push(`当前地点：${ch.locationName}`);
      meta.textContent = parts.join(" · ");
      infoBar.append(head, meta);

      if (ch.travel && typeof ch.travel === "object") {
        const rawProgress = typeof ch.travel.progress === "number" && Number.isFinite(ch.travel.progress)
          ? Math.max(0, Math.min(1, ch.travel.progress))
          : 0;
        const pct = Math.round(rawProgress * 100);
        const travelParts = [
          `旅途中：前往 ${ch.travel.destinationName || `(${formatCoord(ch.travel.destinationX)}, ${formatCoord(ch.travel.destinationY)})`}`,
          `进度 ${pct}%`,
          `预计 T=${formatCoord(ch.travel.arriveAt)}`,
        ];
        if (typeof payload?.clock === "number" && Number.isFinite(payload.clock) && typeof ch.travel.arriveAt === "number" && Number.isFinite(ch.travel.arriveAt)) {
          travelParts.push(`剩余 ${Math.max(0, Math.round(ch.travel.arriveAt - payload.clock))} 分钟`);
        }
        const travelBox = el("div", "map-viewer__info-travel");
        const bar = el("div", "map-viewer__travel-bar");
        const fill = el("div", "map-viewer__travel-bar-fill");
        fill.setAttribute("style", `width:${pct}%`);
        bar.appendChild(fill);
        travelBox.append(el("span", "map-viewer__travel-text", travelParts.join(" · ")), bar);
        infoBar.appendChild(travelBox);
      }
      return;
    }

    if (selectedItem.kind === "location") {
      const loc = (map.locations ?? []).find((l) => l.id === selectedItem.id);
      if (!loc) {
        selectedItem = null;
        renderInfoBar(map);
        return;
      }
      head.append(
        createBadge({ el, text: "地点", tone: "neutral" }).root,
        el("strong", "map-viewer__info-title", loc.name || loc.id),
      );
      const chainText = formatChainText(loc.regionChain);
      const parts = [`坐标 (${formatCoord(loc.x)}, ${formatCoord(loc.y)})`];
      if (chainText) parts.push(`区域：${chainText}`);
      if (loc.effectiveLevel !== null && loc.effectiveLevel !== undefined) {
        parts.push(`Lv.${formatCoord(loc.effectiveLevel)}`);
      }
      appendPassabilityParts(parts, loc);
      meta.textContent = parts.join(" · ");

      const actions = el("div", "map-viewer__info-actions");
      actions.appendChild(
        createButton({
          el,
          label: "预览路线",
          variant: "secondary",
          size: "sm",
          onClick: () => void runPreview({ mapId: map.id, targetLocationId: loc.id }),
        }),
      );
      if (loc.childMapId && hasMapId(loc.childMapId)) {
        actions.appendChild(
          createButton({
            el,
            label: "进入子地图 →",
            variant: "primary",
            size: "sm",
            onClick: () => switchToMap(loc.childMapId),
          }),
        );
      }

      infoBar.append(head, meta, actions);
      if (loc.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", loc.description));
      }
      return;
    }

    if (selectedItem.kind === "road") {
      const road = (map.roads ?? []).find((r) => r.id === selectedItem.id);
      if (!road) {
        selectedItem = null;
        renderInfoBar(map);
        return;
      }
      const isOneWay = road.bidirectional === false;
      head.append(
        createBadge({ el, text: isOneWay ? "单向道路" : "道路", tone: isOneWay ? "warning" : "neutral" }).root,
        el("strong", "map-viewer__info-title", road.name || road.id),
      );
      const parts = [];
      if (road.effectiveLevel !== null && road.effectiveLevel !== undefined) {
        parts.push(`Lv.${formatCoord(road.effectiveLevel)}`);
      }
      appendPassabilityParts(parts, road);
      meta.textContent = parts.length > 0 ? parts.join(" · ") : "标准道路";
      infoBar.append(head, meta);
      if (road.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", road.description));
      }
      return;
    }

    if (selectedItem.kind === "barrier") {
      const barrier = (map.barriers ?? []).find((b) => b.id === selectedItem.id);
      if (!barrier) {
        selectedItem = null;
        renderInfoBar(map);
        return;
      }
      const isPassable = barrier.passable === true;
      head.append(
        createBadge({ el, text: isPassable ? "已放行" : "阻断", tone: isPassable ? "success" : "danger" }).root,
        el("strong", "map-viewer__info-title", barrier.name || barrier.id),
      );
      const parts = [isPassable ? "已放行" : "阻断（仅可沿道路跨越）"];
      if (Array.isArray(barrier.requiredAbilities) && barrier.requiredAbilities.length > 0) {
        parts.push(`跨越所需能力：${barrier.requiredAbilities.join("、")}`);
      }
      meta.textContent = parts.join(" · ");
      infoBar.append(head, meta);
      if (barrier.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", barrier.description));
      }
      return;
    }

    if (selectedItem.kind === "region") {
      const region = (map.regions ?? []).find((r) => r.id === selectedItem.id);
      if (!region) {
        selectedItem = null;
        renderInfoBar(map);
        return;
      }
      head.append(
        createBadge({ el, text: "区域", tone: "neutral" }).root,
        el("strong", "map-viewer__info-title", region.name || region.id),
      );
      const effLv =
        region.effectiveLevel !== null && region.effectiveLevel !== undefined
          ? region.effectiveLevel
          : region.level;
      const lvLabel =
        region.level !== undefined && effLv !== region.level
          ? `Lv.${formatCoord(effLv)}（基础 Lv.${formatCoord(region.level)}）`
          : `Lv.${formatCoord(effLv)}`;
      const parts = [`层级深度 ${formatCoord(region.depth)}`, lvLabel];
      appendPassabilityParts(parts, region);
      meta.textContent = parts.join(" · ");
      infoBar.append(head, meta);
      if (region.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", region.description));
      }
    }
  }

  function updateViewerScaleBar() {
    const state = scaleBarState;
    if (!state) return;
    if (!state.map?.scale) {
      state.bar.hidden = true;
      return;
    }
    let zoom = state.viewport?.zoom ?? 1;
    let svgRect = null;
    try {
      svgRect = typeof state.svg?.getBoundingClientRect === "function" ? state.svg.getBoundingClientRect() : null;
      if (svgRect) zoom = viewportDisplayScale(svgRect, state.viewport);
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
    try {
      const hostRect =
        typeof state.container?.getBoundingClientRect === "function" ? state.container.getBoundingClientRect() : null;
      if (hostRect && svgRect && svgRect.width > 0 && svgRect.height > 0 && state.viewport) {
        const vb = viewportToViewBox(state.viewport);
        const fit = Math.min(svgRect.width / vb.width, svgRect.height / vb.height);
        const renderedW = vb.width * fit;
        const renderedH = vb.height * fit;
        const mapLeft = Math.max(8, Math.round(svgRect.left - hostRect.left + (svgRect.width - renderedW) / 2));
        const mapBottom = Math.max(8, Math.round(hostRect.bottom - svgRect.bottom + (svgRect.height - renderedH) / 2));
        state.bar.style.left = `${mapLeft + 12}px`;
        state.bar.style.bottom = `${mapBottom + 12}px`;
      }
    } catch {
      // 桩环境无布局尺寸时保持默认 CSS 定位
    }
  }

  function scheduleViewerScaleBarUpdate() {
    if (typeof globalThis.requestAnimationFrame !== "function") return;
    if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
    scaleBarRaf = globalThis.requestAnimationFrame(() => {
      scaleBarRaf = null;
      if (disposed) return;
      updateViewerScaleBar();
      const context = labelContext;
      if (context && Array.isArray(context.reservedNodes)) {
        const nextBoxes = measureReservedBoxes(context.svg, context.reservedNodes, context.viewport);
        const nextSig = JSON.stringify(nextBoxes);
        if (nextSig !== context.reservedSig) {
          context.reservedBoxes = nextBoxes;
          context.reservedSig = nextSig;
          refreshViewerLabels();
        }
      }
    });
  }

  function viewerZoomPercent() {
    return `${Math.round((viewport?.zoom ?? 1) * 100)}%`;
  }

  function applyViewerZoom(nextZoom, anchorMapX, anchorMapY, map) {
    if (!viewport || !map) return;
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
    renderBody();
  }

  function buildViewerControls(map, canvasWrap) {
    const controls = el("div", "map-canvas-toolbar map-viewer__controls");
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
        renderBody();
      },
    });
    layerBtn.classList.add("map-layer-toggle");
    layerBtn.setAttribute?.("aria-expanded", layerMenuOpen ? "true" : "false");
    layerBtn.setAttribute?.("aria-controls", "map-viewer-layer-popover");

    const popover = el("div", "map-layer-popover");
    popover.id = "map-viewer-layer-popover";
    popover.hidden = !layerMenuOpen;
    popover.setAttribute?.("role", "group");
    popover.setAttribute?.("aria-label", "地图图层");
    for (const option of LAYER_OPTIONS) {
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
        renderBody();
      };
      row.append(checkbox, el("span", "map-layer-option__label", option.label));
      popover.appendChild(row);
    }
    layerWrap.append(layerBtn, popover);
    controls.appendChild(layerWrap);

    const zoomBar = el("div", "map-zoom-bar");
    zoomBar.setAttribute?.("role", "group");
    zoomBar.setAttribute?.("aria-label", "画布缩放");
    const zoomOutBtn = createButton({
      el,
      label: "−",
      variant: "secondary",
      size: "sm",
      ariaLabel: "缩小地图",
      disabled: (viewport?.zoom ?? 1) <= 1 + 1e-6,
      onClick: () => applyViewerZoom((viewport?.zoom ?? 1) / 1.25, null, null, map),
    });
    zoomOutBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__minus");
    const resetBtn = createButton({
      el,
      label: viewerZoomPercent(),
      variant: "ghost",
      size: "sm",
      ariaLabel: "重置缩放到 100%",
      title: "点击重置视口",
      onClick: () => {
        viewport = createMapViewport(viewport.width, viewport.height);
        renderBody();
      },
    });
    resetBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__reset");
    const zoomInBtn = createButton({
      el,
      label: "+",
      variant: "secondary",
      size: "sm",
      ariaLabel: "放大地图",
      disabled: (viewport?.zoom ?? 1) >= 8 - 1e-6,
      onClick: () => applyViewerZoom((viewport?.zoom ?? 1) * 1.25, null, null, map),
    });
    zoomInBtn.classList.add("map-zoom-bar__btn", "map-zoom-bar__plus");
    zoomBar.append(zoomOutBtn, resetBtn, zoomInBtn);
    controls.appendChild(zoomBar);
    canvasWrap.appendChild(controls);
    return { controls, popover };
  }

  function renderBody() {
    body.textContent = "";
    scaleBarState = null;
    labelContext = null;
    syncToolbar();
    renderPreviewBanner();

    if (loading) {
      infoBar.hidden = true;
      body.appendChild(createLoadingState({ el, text: "正在加载坐标地图…" }));
      return;
    }

    if (errorMsg) {
      infoBar.hidden = true;
      body.appendChild(
        createErrorState({
          el,
          title: "地图加载失败",
          message: errorMsg,
          onRetry: () => void load(mode),
        }),
      );
      return;
    }

    const maps = getMapsList();
    if (!payload || payload.enabled === false || maps.length === 0) {
      infoBar.hidden = true;
      body.appendChild(
        createEmptyState({
          el,
          title: "当前世界包未配置坐标地图",
          description: "作者可在世界页「地图」页签中新建地图、上传底图并划分分级区域与地点。",
        }),
      );
      return;
    }

    const map = getActiveMap();
    if (!map) {
      infoBar.hidden = true;
      return;
    }
    selectedMapId = map.id;

    const width = typeof map.width === "number" && map.width > 0 ? map.width : 1000;
    const height = typeof map.height === "number" && map.height > 0 ? map.height : 800;
    const vp = ensureViewport(map, width, height);
    const viewBox = viewportToViewBox(vp);
    const scale = Math.max(width, height) / 900;
    const strokeW = Math.max(1.2, 1.8 * scale);
    const roadStrokeW = Math.max(2.4, 3.6 * scale);
    const arrowSize = Math.max(8, 12 * scale);
    const locR = Math.max(5.5, 7 * scale);
    const charR = Math.max(7, 9.5 * scale);

    const svg = createSvgEl(el, "svg", {
      viewBox: viewBox.attr,
      preserveAspectRatio: "xMidYMid meet",
      class: `map-canvas__svg map-viewer__svg${previewMode ? " is-preview-mode" : ""}`,
      role: "img",
      "aria-label": `坐标地图：${map.name || map.id}`,
    });

    // 网格底纹与背景图
    const defs = createSvgEl(el, "defs");
    const patternId = `map-viewer-grid-${++viewerSeq}`;
    const step = Math.max(20, Math.round(Math.max(width, height) / 20 / 10) * 10);
    const pattern = createSvgEl(el, "pattern", {
      id: patternId,
      width: step,
      height: step,
      patternUnits: "userSpaceOnUse",
    });
    pattern.appendChild(
      createSvgEl(el, "path", {
        d: `M ${step} 0 L 0 0 0 ${step}`,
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

    if (map.backgroundUrl) {
      svg.appendChild(
        createSvgEl(el, "image", {
          href: map.backgroundUrl,
          x: 0,
          y: 0,
          width,
          height,
          preserveAspectRatio: "none",
          class: "map-canvas__bg-image",
        }),
      );
    }

    // 滚轮以鼠标位置为锚点平滑缩放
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
        applyViewerZoom(clampMapViewport({ ...viewport, zoom: viewport.zoom * factor }).zoom, anchor.x, anchor.y, map);
      },
      { passive: false },
    );

    // 拖拽平移：位移达到 4px 阈值才算平移，避免误触地点/道路点击
    svg.addEventListener?.("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0 && ev.button !== 1) return;
      suppressNextClick = false;
      const rect = typeof svg.getBoundingClientRect === "function" ? svg.getBoundingClientRect() : null;
      const startVp = viewport;
      const displayScale = viewportDisplayScale(rect, startVp) || 1;
      const startX = typeof ev.clientX === "number" && Number.isFinite(ev.clientX) ? ev.clientX : 0;
      const startY = typeof ev.clientY === "number" && Number.isFinite(ev.clientY) ? ev.clientY : 0;
      panGesture = { moved: false, startX, startY, button: ev.button ?? 0 };
      const win =
        viewerWindow ??
        (typeof globalThis?.addEventListener === "function" ? globalThis : undefined);
      const onMove = (moveEv) => {
        if (!panGesture) return;
        const mx = typeof moveEv.clientX === "number" && Number.isFinite(moveEv.clientX) ? moveEv.clientX : startX;
        const my = typeof moveEv.clientY === "number" && Number.isFinite(moveEv.clientY) ? moveEv.clientY : startY;
        const dx = mx - startX;
        const dy = my - startY;
        if (!panGesture.moved) {
          if (Math.hypot(dx, dy) < 4) return;
          panGesture.moved = true;
          svg.classList?.add?.("is-panning");
          hoveredItem = null;
        }
        const next = panMapViewportBy(startVp, -dx / displayScale, -dy / displayScale);
        if (next.panX === viewport.panX && next.panY === viewport.panY && next.zoom === viewport.zoom) return;
        viewport = next;
        renderBody();
      };
      const onUp = () => {
        win?.removeEventListener?.("pointermove", onMove);
        win?.removeEventListener?.("pointerup", onUp);
        win?.removeEventListener?.("pointercancel", onUp);
        svg.removeEventListener?.("pointermove", onMove);
        svg.removeEventListener?.("pointerup", onUp);
        svg.removeEventListener?.("pointercancel", onUp);
        const moved = panGesture?.moved === true;
        const button = panGesture?.button ?? 0;
        panGesture = null;
        if (moved && button === 0) suppressNextClick = true;
      };
      win?.addEventListener?.("pointermove", onMove);
      win?.addEventListener?.("pointerup", onUp);
      win?.addEventListener?.("pointercancel", onUp);
      svg.addEventListener?.("pointermove", onMove);
      svg.addEventListener?.("pointerup", onUp);
      svg.addEventListener?.("pointercancel", onUp);
    });

    svg.addEventListener?.("click", (ev) => {
      if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
      layerMenuOpen = false;
      if (previewMode) {
        const pt = clientToSvgPoint(ev, svg, map);
        if (pt) {
          void runPreview({ mapId: map.id, targetX: pt.x, targetY: pt.y });
          return;
        }
      }
      hoveredItem = null;
      selectedItem = null;
      renderBody();
    });
    svg.addEventListener?.("pointerleave", () => {
      if (hoveredItem) setViewerHover(null);
    });

    // 可见区域（按 depth 升序；多地块区域共享同一 <g> 以同步高亮）
    regionGroupEls.clear();
    const regionsGroup = createSvgEl(el, "g", { class: "map-viewer__regions" });
    if (layerVisibility.regionBounds === true) {
      for (const region of sortRegionsByDepth(map.regions)) {
        const active = selectedItem?.kind === "region" && selectedItem.id === region.id;
        const hovered = hoveredItem?.kind === "region" && hoveredItem.id === region.id;
        const g = createSvgEl(el, "g", {
          class: `map-canvas__region${active ? " is-selected" : ""}${hovered ? " is-hovered" : ""}`,
          "data-depth": Math.min(Math.max(0, region.depth ?? 0), 4),
          "data-region-id": region.id,
        });
        regionGroupEls.set(region.id, g);
        const polys = regionPolygonsOf(region);
        for (let pIdx = 0; pIdx < polys.length; pIdx += 1) {
          const poly = createSvgEl(el, "polygon", {
            points: polygonToSvgPoints(polys[pIdx]),
            class: "map-canvas__region-poly",
            "data-poly-index": String(pIdx),
            "stroke-width": active ? strokeW * 1.8 : strokeW,
          });
          poly.addEventListener?.("click", (ev) => {
            if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
            layerMenuOpen = false;
            if (previewMode) {
              const pt = clientToSvgPoint(ev, svg, map);
              if (pt) {
                ev.stopPropagation?.();
                void runPreview({ mapId: map.id, targetX: pt.x, targetY: pt.y });
                return;
              }
            }
            ev.stopPropagation?.();
            selectedItem = { kind: "region", id: region.id };
            renderBody();
          });
          poly.addEventListener?.("pointerenter", () => setViewerHover({ kind: "region", id: region.id }));
          poly.addEventListener?.("pointerleave", () => setViewerHover(null));
          g.appendChild(poly);
        }
        regionsGroup.appendChild(g);
      }
    }
    svg.appendChild(regionsGroup);

    // 不可通行线层（区域之上、道路之下；阻断态醒目虚线，放行态柔和虚线）
    const barriersGroup = createSvgEl(el, "g", { class: "map-viewer__barriers" });
    if (layerVisibility.barriers === true) {
      const barrierStrokeW = Math.max(3, 4.4 * scale);
      for (const barrier of map.barriers ?? []) {
        const active = selectedItem?.kind === "barrier" && selectedItem.id === barrier.id;
        const isPassable = barrier.passable === true;
        const classes = ["map-viewer__barrier", isPassable ? "is-passable" : "is-blocking"];
        if (active) classes.push("is-selected");
        const g = createSvgEl(el, "g", {
          class: classes.join(" "),
          "data-barrier-id": barrier.id,
        });
        const ptsAttr = polylineToSvgPoints(barrier.points);
        const hitLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-viewer__barrier-hit",
          fill: "none",
          "stroke-width": Math.max(14, barrierStrokeW * 4),
        });
        const casing = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-viewer__barrier-casing",
          fill: "none",
          "stroke-width": active ? barrierStrokeW * 1.9 : barrierStrokeW * 1.5,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        });
        const visLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-viewer__barrier-line",
          fill: "none",
          "stroke-width": active ? barrierStrokeW * 1.25 : barrierStrokeW,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        });
        const onBarrierClick = (ev) => {
          if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
          layerMenuOpen = false;
          if (previewMode) return;
          ev.stopPropagation?.();
          selectedItem = { kind: "barrier", id: barrier.id };
          renderBody();
        };
        hitLine.addEventListener?.("click", onBarrierClick);
        casing.addEventListener?.("click", onBarrierClick);
        visLine.addEventListener?.("click", onBarrierClick);
        g.addEventListener?.("pointerenter", () => setViewerHover({ kind: "barrier", id: barrier.id }));
        g.addEventListener?.("pointerleave", () => setViewerHover(null));
        g.append(hitLine, casing, visLine);
        barriersGroup.appendChild(g);
      }
    }
    svg.appendChild(barriersGroup);

    // 可见道路层（区域之上、地点与角色之下）
    const roadsGroup = createSvgEl(el, "g", { class: "map-viewer__roads" });
    if (layerVisibility.roads === true) {
      for (const road of map.roads ?? []) {
        const active = selectedItem?.kind === "road" && selectedItem.id === road.id;
        const isImpassable = road.passable === false;
        const isOneWay = road.bidirectional === false;
        const classes = ["map-viewer__road"];
        if (active) classes.push("is-selected");
        if (isImpassable) classes.push("is-impassable");
        if (isOneWay) classes.push("is-oneway");
        const g = createSvgEl(el, "g", {
          class: classes.join(" "),
          "data-road-id": road.id,
        });
        const ptsAttr = polylineToSvgPoints(road.points);
        const hitLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-viewer__road-hit",
          fill: "none",
          "stroke-width": Math.max(12, roadStrokeW * 3.5),
        });
        const visLine = createSvgEl(el, "polyline", {
          points: ptsAttr,
          class: "map-viewer__road-line",
          fill: "none",
          "stroke-width": active ? roadStrokeW * 1.4 : roadStrokeW,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        });
        const onRoadClick = (ev) => {
          if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
          layerMenuOpen = false;
          if (previewMode) return;
          ev.stopPropagation?.();
          selectedItem = { kind: "road", id: road.id };
          renderBody();
        };
        hitLine.addEventListener?.("click", onRoadClick);
        visLine.addEventListener?.("click", onRoadClick);
        g.addEventListener?.("pointerenter", () => setViewerHover({ kind: "road", id: road.id }));
        g.addEventListener?.("pointerleave", () => setViewerHover(null));
        g.append(hitLine, visLine);

        if (isOneWay && Array.isArray(road.points)) {
          for (let i = 0; i < road.points.length - 1; i += 1) {
            const arrowPts = buildSegmentArrowPoints(road.points[i], road.points[i + 1], arrowSize);
            if (!arrowPts) continue;
            g.appendChild(
              createSvgEl(el, "polygon", {
                points: arrowPts,
                class: "map-viewer__road-arrow",
                "pointer-events": "none",
              }),
            );
          }
        }
        roadsGroup.appendChild(g);
      }
    }
    svg.appendChild(roadsGroup);

    // 在途角色旅途轨迹层
    const travelsGroup = createSvgEl(el, "g", {
      class: "map-viewer__travels",
      "pointer-events": "none",
    });
    for (const ch of map.characters ?? []) {
      if (!ch.travel || typeof ch.travel !== "object") continue;
      const pts = segmentsToPoints(
        ch.travel.segments,
        { x: ch.x, y: ch.y },
        { x: ch.travel.destinationX, y: ch.travel.destinationY },
      );
      if (pts.length >= 2) {
        travelsGroup.appendChild(
          createSvgEl(el, "polyline", {
            points: polylineToSvgPoints(pts),
            class: "map-viewer__travel-line",
            "data-travel-cid": ch.cid,
            fill: "none",
            "stroke-width": Math.max(2, strokeW * 1.4),
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );
      }
      if (Number.isFinite(ch.travel.destinationX) && Number.isFinite(ch.travel.destinationY)) {
        travelsGroup.appendChild(
          createSvgEl(el, "circle", {
            cx: ch.travel.destinationX,
            cy: ch.travel.destinationY,
            r: Math.max(4, locR * 0.7),
            class: "map-viewer__travel-dest",
            "data-travel-dest-cid": ch.cid,
            "stroke-width": strokeW,
          }),
        );
      }
    }
    svg.appendChild(travelsGroup);

    // 路线预览叠加层
    if (previewResult?.ok === true && Array.isArray(previewResult.segments) && previewResult.segments.length > 0) {
      const previewGroup = createSvgEl(el, "g", {
        class: "map-viewer__preview",
        "pointer-events": "none",
      });
      const pts = segmentsToPoints(previewResult.segments);
      if (pts.length >= 2) {
        previewGroup.appendChild(
          createSvgEl(el, "polyline", {
            points: polylineToSvgPoints(pts),
            class: "map-viewer__preview-line",
            fill: "none",
            "stroke-width": Math.max(2.6, strokeW * 1.9),
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );
        const end = pts[pts.length - 1];
        previewGroup.appendChild(
          createSvgEl(el, "circle", {
            cx: end.x,
            cy: end.y,
            r: Math.max(5, locR * 0.85),
            class: "map-viewer__preview-dest",
            "stroke-width": strokeW,
          }),
        );
      }
      svg.appendChild(previewGroup);
    }

    // 可见地点
    const locsGroup = createSvgEl(el, "g", { class: "map-viewer__locations" });
    for (const loc of map.locations ?? []) {
      const active = selectedItem?.kind === "location" && selectedItem.id === loc.id;
      const hasChild = Boolean(loc.childMapId && hasMapId(loc.childMapId));
      const g = createSvgEl(el, "g", {
        class: `map-canvas__location${active ? " is-selected" : ""}${hasChild ? " has-child-map" : ""}`,
        "data-loc-id": loc.id,
      });
      const dot = createSvgEl(el, "circle", {
        cx: loc.x,
        cy: loc.y,
        r: active ? locR * 1.3 : locR,
        class: "map-canvas__loc-dot",
        "stroke-width": strokeW,
      });
      dot.addEventListener?.("click", (ev) => {
        if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
        layerMenuOpen = false;
        ev.stopPropagation?.();
        if (previewMode) {
          void runPreview({ mapId: map.id, targetLocationId: loc.id });
          return;
        }
        selectedItem = { kind: "location", id: loc.id };
        renderBody();
      });
      dot.addEventListener?.("dblclick", (ev) => {
        if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
        if (!hasChild) return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        switchToMap(loc.childMapId);
      });
      dot.addEventListener?.("pointerenter", () => setViewerHover({ kind: "location", id: loc.id }));
      dot.addEventListener?.("pointerleave", () => setViewerHover(null));
      g.append(dot);
      locsGroup.appendChild(g);
    }
    svg.appendChild(locsGroup);

    // 可见角色标记（主控高亮）
    const charsGroup = createSvgEl(el, "g", { class: "map-viewer__characters" });
    for (const ch of map.characters ?? []) {
      const active = selectedItem?.kind === "character" && selectedItem.id === ch.cid;
      const g = createSvgEl(el, "g", {
        class: `map-viewer__char${ch.isPlayer ? " is-player" : ""}${active ? " is-selected" : ""}`,
        "data-cid": ch.cid,
      });
      const marker = createSvgEl(el, "circle", {
        cx: ch.x,
        cy: ch.y,
        r: ch.isPlayer ? charR * 1.15 : charR,
        class: "map-viewer__char-dot",
        "stroke-width": strokeW * 1.2,
      });
      const chainText = formatChainText(ch.regionChain);
      const titleParts = [
        `${ch.name || ch.cid}${ch.isPlayer ? "（主控）" : ""}`,
        `(${formatCoord(ch.x)}, ${formatCoord(ch.y)})`,
      ];
      if (chainText) titleParts.push(chainText);
      if (ch.effectiveLevel !== null && ch.effectiveLevel !== undefined) {
        titleParts.push(`Lv.${formatCoord(ch.effectiveLevel)}`);
      }
      if (ch.travel?.destinationName) {
        titleParts.push(`旅途中 → ${ch.travel.destinationName}`);
      }
      marker.appendChild(createSvgEl(el, "title", null, titleParts.join(" · ")));

      marker.addEventListener?.("click", (ev) => {
        if (consumeSuppressedClick()) { ev.stopPropagation?.(); return; }
        layerMenuOpen = false;
        ev.stopPropagation?.();
        selectedItem = { kind: "character", id: ch.cid };
        renderBody();
      });
      marker.addEventListener?.("pointerenter", () => {
        if (!selectedItem || (selectedItem.kind === "character" && selectedItem.id === ch.cid)) {
          selectedItem = { kind: "character", id: ch.cid };
          renderInfoBar(map);
        }
        setViewerHover({ kind: "character", id: ch.cid });
      });
      marker.addEventListener?.("pointerleave", () => setViewerHover(null));

      g.append(marker);
      charsGroup.appendChild(g);
    }
    svg.appendChild(charsGroup);

    const canvasWrap = el("div", "map-viewer__canvas");
    canvasWrap.appendChild(svg);
    const controls = buildViewerControls(map, canvasWrap);
    const scaleBarEl = el("div", "map-scale-bar");
    const scaleBarLine = el("div", "map-scale-bar__line");
    const scaleBarLabel = el("span", "map-scale-bar__label");
    scaleBarEl.append(scaleBarLine, scaleBarLabel);
    scaleBarEl.hidden = !map.scale;
    scaleBarState = {
      bar: scaleBarEl,
      line: scaleBarLine,
      label: scaleBarLabel,
      container: canvasWrap,
      map,
      svg,
      width,
      height,
      viewport: vp,
    };
    canvasWrap.appendChild(scaleBarEl);
    body.appendChild(canvasWrap);

    updateViewerScaleBar();
    const reservedNodes = [controls.controls, controls.popover, scaleBarEl];
    const reservedBoxes = measureReservedBoxes(svg, reservedNodes, vp);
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
    labelContext = {
      map,
      svg,
      width,
      height,
      viewport: vp,
      reservedNodes,
      reservedBoxes,
      reservedSig: JSON.stringify(reservedBoxes),
      parentGroup,
      foregroundGroup,
    };
    refreshViewerLabels();
    scheduleViewerScaleBarUpdate();
    renderInfoBar(map);
  }

  async function load(nextMode = mode) {
    const targetMode = nextMode === "omniscient" ? "omniscient" : "realistic";
    mode = targetMode;
    loading = true;
    errorMsg = "";
    const epoch = ++requestEpoch;
    renderBody();
    try {
      const resp = await loadMapData(targetMode);
      if (disposed || epoch !== requestEpoch) return;
      payload = resp ?? { enabled: false, maps: [] };
      const maps = getMapsList();
      const previousMapId = selectedMapId;
      if (selectedMapId === null || !maps.some((m) => m.id === selectedMapId)) {
        selectedMapId = maps[0]?.id ?? null;
        selectedItem = null;
        if (selectedMapId !== previousMapId) resetViewportState();
      }
      errorMsg = "";
    } catch (err) {
      if (disposed || epoch !== requestEpoch) return;
      errorMsg = err?.message ?? String(err);
    } finally {
      if (!disposed && epoch === requestEpoch) {
        loading = false;
        renderBody();
      }
    }
  }

  renderBody();

  return {
    root,
    load,
    setMode(nextMode) {
      return load(nextMode);
    },
    selectMap(mapId) {
      switchToMap(mapId);
    },
    selectItem(item) {
      selectedItem = item ? { ...item } : null;
      renderBody();
    },
    previewTo(reqBody) {
      const active = getActiveMap();
      return runPreview({ ...(active ? { mapId: active.id } : {}), ...reqBody });
    },
    clearPreview() {
      clearPreview();
      renderBody();
    },
    setLayerVisibility(patch) {
      layerVisibility = normalizeMapLayerVisibility({ ...layerVisibility, ...(patch ?? {}) });
      renderBody();
      return { ...layerVisibility };
    },
    getLayerVisibility() {
      return { ...layerVisibility };
    },
    getViewport() {
      return viewport ? { ...viewport } : null;
    },
    setViewport(next) {
      const active = getActiveMap();
      if (!active || !next || typeof next !== "object") return viewport ? { ...viewport } : null;
      const width = typeof active.width === "number" && active.width > 0 ? active.width : 1000;
      const height = typeof active.height === "number" && active.height > 0 ? active.height : 800;
      const base = ensureViewport(active, width, height);
      viewport = clampMapViewport({ ...base, ...next, width, height });
      renderBody();
      return { ...viewport };
    },
    resetViewport() {
      const active = getActiveMap();
      if (!active) return null;
      const width = typeof active.width === "number" && active.width > 0 ? active.width : 1000;
      const height = typeof active.height === "number" && active.height > 0 ? active.height : 800;
      viewport = createMapViewport(width, height);
      viewportMapId = active.id;
      renderBody();
      return { ...viewport };
    },
    zoomBy(factor) {
      const active = getActiveMap();
      if (!active || !viewport) return null;
      const n = Number(factor);
      if (!Number.isFinite(n) || n <= 0) return { ...viewport };
      applyViewerZoom(viewport.zoom * n, null, null, active);
      return viewport ? { ...viewport } : null;
    },
    getState() {
      return {
        mode,
        loading,
        errorMsg,
        enabled: payload?.enabled === true,
        selectedMapId,
        selectedItem: selectedItem ? { ...selectedItem } : null,
        previewMode,
        previewLoading,
        previewResult,
        mapsCount: getMapsList().length,
        layerVisibility: { ...layerVisibility },
        viewport: viewport ? { ...viewport } : null,
      };
    },
    dispose() {
      disposed = true;
      requestEpoch += 1;
      previewEpoch += 1;
      panGesture = null;
      labelContext = null;
      if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
      scaleBarRaf = null;
      viewerWindow?.removeEventListener?.("resize", onViewerResize);
      viewerWindow?.removeEventListener?.("keydown", onViewerKeyDown);
    },
  };
}

/** 打开游玩侧只读地图查看器弹窗。 */
export function openMapViewer({
  el,
  api,
  mode = "realistic",
  mountModal = (overlay) => globalThis.document?.body?.appendChild(overlay),
  trackModal = null,
  triggerEl = null,
} = {}) {
  const view = createMapViewerView({ el, api, initialMode: mode });
  let unregister = null;

  const closeBtn = createButton({ el, label: "关闭", variant: "secondary" });
  const modal = createModal({
    el,
    title: "世界地图",
    body: view.root,
    footer: [closeBtn],
    size: "xl",
    triggerEl: triggerEl ?? globalThis.document?.activeElement,
    onClose: () => {
      view.dispose();
      unregister?.();
    },
  });

  if (typeof trackModal === "function") {
    unregister = trackModal(modal.overlay);
  }
  closeBtn.onclick = () => modal.close();
  mountModal?.(modal.overlay);
  void view.load(mode);

  return {
    modal,
    view,
    close: () => modal.close(),
  };
}
