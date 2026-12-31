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
  polygonCentroid,
  polygonToSvgPoints,
  polylineToSvgPoints,
} from "./maps-model.js";

const SVG_NS = "http://www.w3.org/2000/svg";
let viewerSeq = 0;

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
  const viewerWindow = typeof globalThis === "object" ? globalThis.window : undefined;
  const onViewerResize = () => updateViewerScaleBar();
  viewerWindow?.addEventListener?.("resize", onViewerResize);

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
    if (typeof svg.createSVGPoint === "function" && typeof svg.getScreenCTM === "function") {
      const ctm = svg.getScreenCTM();
      if (ctm && typeof ctm.inverse === "function") {
        const pt = svg.createSVGPoint();
        pt.x = event.clientX;
        pt.y = event.clientY;
        const transformed = pt.matrixTransform(ctm.inverse());
        if (Number.isFinite(transformed.x) && Number.isFinite(transformed.y)) {
          return { x: roundCoord(transformed.x), y: roundCoord(transformed.y) };
        }
      }
    }
    if (typeof svg.getBoundingClientRect === "function") {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return {
          x: roundCoord(((event.clientX - rect.left) / rect.width) * map.width),
          y: roundCoord(((event.clientY - rect.top) / rect.height) * map.height),
        };
      }
    }
    return null;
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
        previewResult.distanceUnit === "m" || previewResult.distanceUnit === "km"
          ? previewResult.distanceUnit
          : null;
      const distanceText = unit
        ? formatMapDistanceValue(previewResult.totalDistance, unit)
        : formatCoord(previewResult.totalDistance);
      const speedText = unit
        ? formatMapSpeedValue(previewResult.speed, unit)
        : formatCoord(previewResult.speed);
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
          text: isRoad ? "道路寻路" : "直线寻路",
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
      const locations = Array.isArray(map.locations) ? map.locations : [];
      const chars = Array.isArray(map.characters) ? map.characters : [];
      const tip = previewMode
        ? "路线预览模式已开启：点击地点或画布任意位置测算路线"
        : "点击区域、道路、地点或角色标记查看详情";
      infoBar.appendChild(
        el(
          "div",
          "map-viewer__info-empty",
          `可见区域 ${regions.length} · 道路 ${roads.length} · 地点 ${locations.length} · 角色 ${chars.length}（${tip}）`,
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
    let zoom = 1;
    try {
      const rect = typeof state.svg?.getBoundingClientRect === "function" ? state.svg.getBoundingClientRect() : null;
      if (rect && state.width > 0 && state.height > 0) {
        const scales = [];
        if (rect.width > 0) scales.push(rect.width / state.width);
        if (rect.height > 0) scales.push(rect.height / state.height);
        if (scales.length > 0) zoom = Math.min(...scales);
      }
    } catch {
      zoom = 1;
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

  function scheduleViewerScaleBarUpdate() {
    if (typeof globalThis.requestAnimationFrame !== "function") return;
    if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
    scaleBarRaf = globalThis.requestAnimationFrame(() => {
      scaleBarRaf = null;
      if (!disposed) updateViewerScaleBar();
    });
  }

  function renderBody() {
    body.textContent = "";
    scaleBarState = null;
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
    const scale = Math.max(width, height) / 900;
    const strokeW = Math.max(1.2, 1.8 * scale);
    const roadStrokeW = Math.max(2.4, 3.6 * scale);
    const arrowSize = Math.max(8, 12 * scale);
    const fontSize = Math.max(11, 13 * scale);
    const locR = Math.max(5.5, 7 * scale);
    const charR = Math.max(7, 9.5 * scale);

    const svg = createSvgEl(el, "svg", {
      viewBox: `0 0 ${width} ${height}`,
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

    svg.addEventListener?.("click", (ev) => {
      if (previewMode) {
        const pt = clientToSvgPoint(ev, svg, map);
        if (pt) {
          void runPreview({ mapId: map.id, targetX: pt.x, targetY: pt.y });
          return;
        }
      }
      selectedItem = null;
      renderBody();
    });

    // 可见区域（按 depth 升序）
    const regionsGroup = createSvgEl(el, "g", { class: "map-viewer__regions" });
    for (const region of sortRegionsByDepth(map.regions)) {
      const active = selectedItem?.kind === "region" && selectedItem.id === region.id;
      const g = createSvgEl(el, "g", {
        class: `map-canvas__region${active ? " is-selected" : ""}`,
        "data-depth": Math.min(Math.max(0, region.depth ?? 0), 4),
        "data-region-id": region.id,
      });
      const poly = createSvgEl(el, "polygon", {
        points: polygonToSvgPoints(region.polygon),
        class: "map-canvas__region-poly",
        "stroke-width": active ? strokeW * 1.8 : strokeW,
      });
      poly.addEventListener?.("click", (ev) => {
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
      g.appendChild(poly);

      const center = polygonCentroid(region.polygon);
      const displayLv =
        region.effectiveLevel !== null && region.effectiveLevel !== undefined
          ? region.effectiveLevel
          : region.level;
      g.appendChild(
        createSvgEl(
          el,
          "text",
          {
            x: center.x,
            y: center.y,
            class: "map-canvas__region-label",
            "font-size": fontSize,
            "text-anchor": "middle",
            "dominant-baseline": "central",
            "pointer-events": "none",
          },
          `${region.name || region.id} · Lv.${formatCoord(displayLv)}`,
        ),
      );
      regionsGroup.appendChild(g);
    }
    svg.appendChild(regionsGroup);

    // 可见道路层（区域之上、地点与角色之下）
    const roadsGroup = createSvgEl(el, "g", { class: "map-viewer__roads" });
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
        if (previewMode) return;
        ev.stopPropagation?.();
        selectedItem = { kind: "road", id: road.id };
        renderBody();
      };
      hitLine.addEventListener?.("click", onRoadClick);
      visLine.addEventListener?.("click", onRoadClick);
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
        ev.stopPropagation?.();
        if (previewMode) {
          void runPreview({ mapId: map.id, targetLocationId: loc.id });
          return;
        }
        selectedItem = { kind: "location", id: loc.id };
        renderBody();
      });
      dot.addEventListener?.("dblclick", (ev) => {
        if (!hasChild) return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        switchToMap(loc.childMapId);
      });
      const lvText =
        loc.effectiveLevel !== null && loc.effectiveLevel !== undefined
          ? ` Lv.${formatCoord(loc.effectiveLevel)}`
          : "";
      const childMark = hasChild ? " ▸" : "";
      g.append(
        dot,
        createSvgEl(
          el,
          "text",
          {
            x: loc.x,
            y: loc.y - locR - Math.max(4, 5 * scale),
            class: "map-canvas__loc-label",
            "font-size": fontSize * 0.9,
            "text-anchor": "middle",
            "pointer-events": "none",
          },
          `${loc.name || loc.id}${lvText}${childMark}`,
        ),
      );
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
        ev.stopPropagation?.();
        selectedItem = { kind: "character", id: ch.cid };
        renderBody();
      });
      marker.addEventListener?.("pointerenter", () => {
        if (!selectedItem || (selectedItem.kind === "character" && selectedItem.id === ch.cid)) {
          selectedItem = { kind: "character", id: ch.cid };
          renderInfoBar(map);
        }
      });

      g.append(
        marker,
        createSvgEl(
          el,
          "text",
          {
            x: ch.x,
            y: ch.y + charR + fontSize * 0.95,
            class: `map-viewer__char-label${ch.isPlayer ? " is-player" : ""}`,
            "font-size": fontSize * 0.95,
            "text-anchor": "middle",
            "pointer-events": "none",
          },
          ch.name || ch.cid,
        ),
      );
      charsGroup.appendChild(g);
    }
    svg.appendChild(charsGroup);

    const canvasWrap = el("div", "map-viewer__canvas");
    canvasWrap.appendChild(svg);
    const scaleBarEl = el("div", "map-scale-bar");
    const scaleBarLine = el("div", "map-scale-bar__line");
    const scaleBarLabel = el("span", "map-scale-bar__label");
    scaleBarEl.append(scaleBarLine, scaleBarLabel);
    scaleBarEl.hidden = true;
    scaleBarState = { bar: scaleBarEl, line: scaleBarLine, label: scaleBarLabel, map, svg, width, height };
    canvasWrap.appendChild(scaleBarEl);
    updateViewerScaleBar();
    scheduleViewerScaleBarUpdate();
    body.appendChild(canvasWrap);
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
      if (selectedMapId === null || !maps.some((m) => m.id === selectedMapId)) {
        selectedMapId = maps[0]?.id ?? null;
        selectedItem = null;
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
      };
    },
    dispose() {
      disposed = true;
      requestEpoch += 1;
      previewEpoch += 1;
      if (scaleBarRaf !== null) globalThis.cancelAnimationFrame?.(scaleBarRaf);
      scaleBarRaf = null;
      viewerWindow?.removeEventListener?.("resize", onViewerResize);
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
