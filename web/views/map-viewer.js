/**
 * 游玩侧只读坐标地图查看器 DOM 层（el / api 注入，import 期零副作用，零 innerHTML）。
 *
 * 导出：
 * - sortRegionsByDepth：按深度升序排列区域，保证子区域绘制在父区域之上；
 * - createMapViewerView：可复用/可单测的只读地图查看器视图控制器；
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
import { polygonCentroid, polygonToSvgPoints } from "./maps-model.js";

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

function formatCoord(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function formatChainText(chain) {
  if (!Array.isArray(chain) || chain.length === 0) return "";
  return chain.map((item) => item?.name || item?.id || "").filter(Boolean).join(" › ");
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
 * }} deps
 */
export function createMapViewerView({ el, api, initialMode = "realistic", fetchMap } = {}) {
  const root = el("div", "map-viewer");
  const loadMapData =
    typeof fetchMap === "function"
      ? fetchMap
      : (mode) => api(`/api/session/map?mode=${encodeURIComponent(mode)}`);

  let mode = initialMode === "omniscient" ? "omniscient" : "realistic";
  let payload = null; // { enabled, maps, bindings, mode, baseRevision }
  let selectedMapId = null;
  let selectedItem = null; // { kind: "region" | "location" | "character", id: string } | null
  let loading = false;
  let errorMsg = "";
  let requestEpoch = 0;
  let disposed = false;

  // ---- 顶栏：多图切换 / 拟真 vs 全知 / 刷新 ----
  const toolbar = el("div", "map-viewer__toolbar");
  const toolbarLeft = el("div", "map-viewer__toolbar-group");
  const toolbarRight = el("div", "map-viewer__toolbar-group");

  const mapSelect = createSelect({ el, options: [], ariaLabel: "切换地图" });
  mapSelect.classList.add("map-viewer__map-select");
  mapSelect.onchange = () => {
    selectedMapId = mapSelect.value || null;
    selectedItem = null;
    renderBody();
  };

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

  const revBadge = createBadge({ el, text: mode === "omniscient" ? "全知视图" : "拟真迷雾", tone: mode === "omniscient" ? "warning" : "neutral" });

  toolbarLeft.appendChild(mapSelect);
  toolbarRight.append(revBadge.root, modeSeg.root, refreshBtn);
  toolbar.append(toolbarLeft, toolbarRight);

  const body = el("div", "map-viewer__body");
  const infoBar = el("div", "map-viewer__info");
  root.append(toolbar, body, infoBar);

  function getActiveMap() {
    const maps = Array.isArray(payload?.maps) ? payload.maps : [];
    if (maps.length === 0) return null;
    return maps.find((m) => m.id === selectedMapId) ?? maps[0];
  }

  function syncToolbar() {
    const maps = Array.isArray(payload?.maps) ? payload.maps : [];
    mapSelect.textContent = "";
    if (maps.length === 0) {
      const opt = el("option", null, "无可用地图");
      opt.value = "";
      mapSelect.appendChild(opt);
      mapSelect.disabled = true;
      mapSelect.hidden = true;
    } else {
      const active = getActiveMap();
      for (const m of maps) {
        const opt = el("option", null, m.name || m.id);
        opt.value = m.id;
        opt.selected = active?.id === m.id;
        mapSelect.appendChild(opt);
      }
      mapSelect.disabled = maps.length <= 1;
      mapSelect.hidden = maps.length === 0;
      if (active) mapSelect.value = active.id;
    }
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
      const locations = Array.isArray(map.locations) ? map.locations : [];
      const chars = Array.isArray(map.characters) ? map.characters : [];
      infoBar.appendChild(
        el(
          "div",
          "map-viewer__info-empty",
          `可见区域 ${regions.length} · 地点 ${locations.length} · 角色 ${chars.length}（点击区域、地点或角色标记查看详情）`,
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
      meta.textContent = parts.join(" · ");
      infoBar.append(head, meta);
      if (loc.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", loc.description));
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
      meta.textContent = `层级深度 ${formatCoord(region.depth)} · Lv.${formatCoord(region.level)}`;
      infoBar.append(head, meta);
      if (region.description) {
        infoBar.appendChild(el("div", "map-viewer__info-desc", region.description));
      }
    }
  }

  function renderBody() {
    body.textContent = "";
    syncToolbar();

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

    const maps = Array.isArray(payload?.maps) ? payload.maps : [];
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
    const fontSize = Math.max(11, 13 * scale);
    const locR = Math.max(5.5, 7 * scale);
    const charR = Math.max(7, 9.5 * scale);

    const svg = createSvgEl(el, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: "xMidYMid meet",
      class: "map-canvas__svg map-viewer__svg",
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

    svg.addEventListener?.("click", () => {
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
        ev.stopPropagation?.();
        selectedItem = { kind: "region", id: region.id };
        renderBody();
      });
      g.appendChild(poly);

      const center = polygonCentroid(region.polygon);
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
          `${region.name || region.id} · Lv.${formatCoord(region.level)}`,
        ),
      );
      regionsGroup.appendChild(g);
    }
    svg.appendChild(regionsGroup);

    // 可见地点
    const locsGroup = createSvgEl(el, "g", { class: "map-viewer__locations" });
    for (const loc of map.locations ?? []) {
      const active = selectedItem?.kind === "location" && selectedItem.id === loc.id;
      const g = createSvgEl(el, "g", {
        class: `map-canvas__location${active ? " is-selected" : ""}`,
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
        selectedItem = { kind: "location", id: loc.id };
        renderBody();
      });
      const lvText =
        loc.effectiveLevel !== null && loc.effectiveLevel !== undefined
          ? ` Lv.${formatCoord(loc.effectiveLevel)}`
          : "";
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
          `${loc.name || loc.id}${lvText}`,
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
      const maps = Array.isArray(payload.maps) ? payload.maps : [];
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
    getState() {
      return {
        mode,
        loading,
        errorMsg,
        enabled: payload?.enabled === true,
        selectedMapId,
        selectedItem: selectedItem ? { ...selectedItem } : null,
        mapsCount: Array.isArray(payload?.maps) ? payload.maps.length : 0,
      };
    },
    dispose() {
      disposed = true;
      requestEpoch += 1;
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
