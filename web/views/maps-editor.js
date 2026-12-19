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
  computeClientRegionLevelPreview,
  createMapsModel,
  getDescendantRegionIds,
  makeRectPolygon,
  polygonCentroid,
  polygonToSvgPoints,
  regionDepth,
} from "./maps-model.js";

const SVG_NS = "http://www.w3.org/2000/svg";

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
  confirm = confirmFallback,
  onScaffolded = null,
}) {
  const root = el("div", "maps-editor");
  const datalistId = `maps-tag-list-${++mapsDatalistSeq}`;
  const datalist = el("datalist");
  datalist.id = datalistId;

  const model = createMapsModel(null);
  let currentSetId = "";
  let assets = [];
  let tagCandidates = Array.isArray(tagNames) ? [...tagNames] : [];
  let tool = "select"; // select | rect | polygon | location
  let feedbackState = { tone: "", text: "" };
  let saving = false;
  let uploading = false;
  let disposed = false;

  // 绘图 / 拖拽瞬态
  let polyDraft = []; // { x, y }[]
  let rectDrag = null; // { startX, startY, currX, currY }
  let locDrag = null; // { locId, offsetX, offsetY }
  let hoverCoord = null; // { x, y } | null

  // 外部监听清理句柄（dispose 时移除）
  let activeCleanup = null;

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
  syncDatalist();

  // ---- 固定骨架：顶栏 / 反馈条 / 主体（画布 + 右侧属性面板）----
  const toolbar = el("div", "maps-editor__toolbar");
  const toolbarLeft = el("div", "maps-editor__toolbar-group");
  const toolbarCenter = el("div", "maps-editor__toolbar-group");
  const toolbarRight = el("div", "maps-editor__toolbar-group");

  const mapSelect = createSelect({ el, options: [], ariaLabel: "选择要编辑的地图" });
  mapSelect.classList.add("maps-editor__map-select");
  mapSelect.onchange = () => {
    cancelDrawing();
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
      model.deleteMap(map.id);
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
      { value: "location", label: "放置地点" },
    ],
    value: tool,
    size: "sm",
    ariaLabel: "地图编辑工具",
    onChange: (next) => {
      cancelDrawing();
      tool = next || "select";
      updateToolCursor();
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

  toolbarCenter.append(toolSeg.root, bindingsBtn);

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

  toolbarRight.append(dirtyBadge.root, resetBtn, saveBtn);
  toolbar.append(toolbarLeft, toolbarCenter, toolbarRight);

  const feedbackBar = el("div", "maps-editor__feedback");
  feedbackBar.hidden = true;

  const body = el("div", "maps-editor__body");
  const canvasPane = el("div", "maps-editor__canvas-pane");
  const inspectorPane = el("div", "maps-editor__inspector");
  body.append(canvasPane, inspectorPane);

  const coordsReadout = el("div", "map-canvas__coords", "坐标：—");

  root.append(datalist, toolbar, feedbackBar, body);

  // 当前 SVG 引用（拖拽与悬浮坐标计算使用）
  let currentSvg = null;
  let rectPreviewEl = null;
  let polyPreviewGroup = null;
  let locDragGroup = null;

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
  }

  function updateToolCursor() {
    if (!currentSvg) return;
    currentSvg.setAttribute("data-tool", tool);
  }

  function cancelDrawing() {
    clearActiveListeners();
    polyDraft = [];
    rectDrag = null;
    locDrag = null;
    rectPreviewEl = null;
    polyPreviewGroup = null;
    locDragGroup = null;
  }

  function renderFeedback() {
    feedbackBar.textContent = "";
    const hasMsg = Boolean(feedbackState.text);
    const isDrawingPoly = tool === "polygon" && polyDraft.length > 0;
    const isPolyMode = tool === "polygon" && !isDrawingPoly && model.getSelectedMap() !== null;
    const isRectMode = tool === "rect" && model.getSelectedMap() !== null;
    const isLocMode = tool === "location" && model.getSelectedMap() !== null;

    if (!hasMsg && !isDrawingPoly && !isPolyMode && !isRectMode && !isLocMode) {
      feedbackBar.hidden = true;
      return;
    }

    feedbackBar.hidden = false;
    feedbackBar.className = "maps-editor__feedback";
    if (feedbackState.tone === "error") feedbackBar.classList.add("is-error");
    else if (feedbackState.tone === "ok") feedbackBar.classList.add("is-ok");
    else if (feedbackState.tone === "warning") feedbackBar.classList.add("is-warning");

    const textNode = el("span", "maps-editor__feedback-text");
    if (isDrawingPoly) {
      textNode.textContent = `正在绘制多边形：已添加 ${polyDraft.length} 个顶点（点击首点、双击画布或点击「完成多边形」闭合）。`;
    } else if (hasMsg) {
      textNode.textContent = feedbackState.text;
    } else if (isPolyMode) {
      textNode.textContent = "多边形模式：依次点击画布添加顶点，至少 3 个顶点后闭合生成区域。";
    } else if (isRectMode) {
      textNode.textContent = "矩形模式：在画布上按住鼠标并拖拽起止点生成 4 顶点矩形区域。";
    } else if (isLocMode) {
      textNode.textContent = "放置地点模式：点击画布任意位置即可新建地点节点。";
    }
    feedbackBar.appendChild(textNode);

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
  }

  function finishPolygonDraft() {
    const map = model.getSelectedMap();
    if (!map || polyDraft.length < 3) return;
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

  /** 将浏览器指针事件坐标转换为当前 SVG viewBox 内的地图坐标。 */
  function clientToSvgPoint(event, svg) {
    if (!svg || !event) return null;
    const map = model.getSelectedMap();
    if (!map) return null;
    if (typeof svg.createSVGPoint === "function" && typeof svg.getScreenCTM === "function") {
      const ctm = svg.getScreenCTM();
      if (ctm && typeof ctm.inverse === "function") {
        const pt = svg.createSVGPoint();
        pt.x = event.clientX;
        pt.y = event.clientY;
        const transformed = pt.matrixTransform(ctm.inverse());
        if (Number.isFinite(transformed.x) && Number.isFinite(transformed.y)) {
          return { x: transformed.x, y: transformed.y };
        }
      }
    }
    if (typeof svg.getBoundingClientRect === "function") {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return {
          x: ((event.clientX - rect.left) / rect.width) * map.width,
          y: ((event.clientY - rect.top) / rect.height) * map.height,
        };
      }
    }
    return null;
  }

  function clampPointToMap(pt, map) {
    return {
      x: roundCoord(Math.max(0, Math.min(map.width, pt.x))),
      y: roundCoord(Math.max(0, Math.min(map.height, pt.y))),
    };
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

  function renderCanvas() {
    canvasPane.textContent = "";
    currentSvg = null;
    rectPreviewEl = null;
    polyPreviewGroup = null;

    const map = model.getSelectedMap();
    if (!map) {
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
    const scale = Math.max(width, height) / 900;
    const strokeW = Math.max(1.2, 1.8 * scale);
    const locRadius = Math.max(6, 8 * scale);
    const fontSize = Math.max(11, 13 * scale);
    const selected = model.getSelectedEntity();

    const svgWrap = el("div", "map-canvas__stage");
    const svg = createSvgEl(el, "svg", {
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: "xMidYMid meet",
      class: "map-canvas__svg",
      "data-tool": tool,
      role: "img",
      "aria-label": `坐标地图画布：${map.name || map.id}`,
    });
    currentSvg = svg;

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
    const sortedRegions = sortRegionsByDepth(map);
    for (const region of sortedRegions) {
      const isSelected = selected?.kind === "region" && selected.id === region.id;
      const depth = Math.max(0, regionDepth(map, region.id));
      const g = createSvgEl(el, "g", {
        class: `map-canvas__region${isSelected ? " is-selected" : ""}`,
        "data-depth": Math.min(depth, 4),
        "data-region-id": region.id,
      });
      const poly = createSvgEl(el, "polygon", {
        points: polygonToSvgPoints(region.polygon),
        class: "map-canvas__region-poly",
        "stroke-width": isSelected ? strokeW * 1.8 : strokeW,
      });
      poly.addEventListener?.("click", (ev) => {
        if (tool !== "select") return;
        ev.stopPropagation?.();
        model.selectEntity({ kind: "region", id: region.id });
        renderAll();
      });
      g.appendChild(poly);

      const center = polygonCentroid(region.polygon);
      const labelText = `${region.name || region.id} · Lv.${formatCoord(region.level)}`;
      const label = createSvgEl(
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
        labelText,
      );
      g.appendChild(label);
      regionsGroup.appendChild(g);
    }
    svg.appendChild(regionsGroup);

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
    draftGroup.append(rectPreviewEl, polyPreviewGroup);
    svg.appendChild(draftGroup);
    if (polyDraft.length > 0) renderPolyPreview();

    // 地点层
    const locsGroup = createSvgEl(el, "g", { class: "map-canvas__locations" });
    for (const loc of map.locations) {
      const isSelected = selected?.kind === "location" && selected.id === loc.id;
      const preview = computeClientRegionLevelPreview(map, loc);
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
      const lvSuffix = preview.level !== null ? ` Lv.${formatCoord(preview.level)}` : "";
      const label = createSvgEl(
        el,
        "text",
        {
          x: loc.x,
          y: loc.y - locRadius - Math.max(4, 5 * scale),
          class: "map-canvas__loc-label",
          "font-size": fontSize * 0.92,
          "text-anchor": "middle",
          "pointer-events": "none",
        },
        `${loc.name || loc.id}${lvSuffix}`,
      );

      circle.addEventListener?.("pointerdown", (ev) => {
        if (tool !== "select") return;
        if (ev.button !== undefined && ev.button !== 0) return;
        ev.stopPropagation?.();
        const pt = clientToSvgPoint(ev, svg);
        model.selectEntity({ kind: "location", id: loc.id });
        if (!pt) {
          renderAll();
          return;
        }
        locDrag = { locId: loc.id, offsetX: loc.x - pt.x, offsetY: loc.y - pt.y, moved: false };
        locDragGroup = { circle, label };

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
          locDragGroup.label.setAttribute("x", String(next.x));
          locDragGroup.label.setAttribute("y", String(next.y - locRadius - Math.max(4, 5 * scale)));
          hoverCoord = next;
          coordsReadout.textContent = `坐标：(${formatCoord(next.x)}, ${formatCoord(next.y)})`;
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
        if (tool !== "select") return;
        ev.stopPropagation?.();
      });

      g.append(circle, label);
      locsGroup.appendChild(g);
    }
    svg.appendChild(locsGroup);

    // 画布鼠标悬浮坐标
    svg.addEventListener?.("pointermove", (ev) => {
      const pt = clientToSvgPoint(ev, svg);
      if (!pt) return;
      hoverCoord = clampPointToMap(pt, map);
      coordsReadout.textContent = `坐标：(${formatCoord(hoverCoord.x)}, ${formatCoord(hoverCoord.y)})`;
    });
    svg.addEventListener?.("pointerleave", () => {
      if (!locDrag && !rectDrag) {
        hoverCoord = null;
        coordsReadout.textContent = "坐标：—";
      }
    });

    // 矩形绘制拖拽
    svg.addEventListener?.("pointerdown", (ev) => {
      if (tool !== "rect") return;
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
      const ptRaw = clientToSvgPoint(ev, svg);
      if (tool === "select") {
        model.selectEntity(null);
        renderAll();
        return;
      }
      if (!ptRaw) return;
      const pt = clampPointToMap(ptRaw, map);
      if (tool === "location") {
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
        polyDraft.push(pt);
        renderPolyPreview();
        renderFeedback();
      }
    });

    svg.addEventListener?.("dblclick", (ev) => {
      if (tool !== "polygon" || polyDraft.length < 3) return;
      ev.preventDefault?.();
      finishPolygonDraft();
    });

    svgWrap.appendChild(svg);
    canvasPane.append(svgWrap, coordsReadout);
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

  // ---- 右侧属性面板 ----
  function renderInspector() {
    inspectorPane.textContent = "";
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
            onClick: () => {
              const last = region.polygon[region.polygon.length - 1] ?? { x: map.width / 2, y: map.height / 2 };
              const next = [...region.polygon, { x: roundCoord(Math.min(map.width, last.x + 20)), y: roundCoord(last.y) }];
              model.updateRegion(map.id, region.id, { polygon: next });
              renderAll();
            },
          }),
        );
        vertexSection.appendChild(vHead);
        const vList = el("div", "maps-vertex-list");
        region.polygon.forEach((pt, idx) => {
          const row = el("div", "maps-vertex-row");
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
          const rmBtn = createButton({
            el,
            label: "×",
            variant: "ghost",
            size: "sm",
            disabled: region.polygon.length <= 3,
            title: "删除顶点（至少保留 3 个）",
            onClick: () => {
              if (region.polygon.length <= 3) return;
              const next = region.polygon.filter((_, i) => i !== idx);
              model.updateRegion(map.id, region.id, { polygon: next });
              renderAll();
            },
          });
          row.append(el("span", "maps-vertex-idx", `#${idx + 1}`), xInp, yInp, rmBtn);
          vList.appendChild(row);
        });
        vertexSection.appendChild(vList);
        formCard.appendChild(vertexSection);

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
            model.deleteRegion(map.id, region.id);
            setFeedback("ok", `已删除区域「${region.name || region.id}」。`);
            renderAll();
          },
        });
        formCard.appendChild(delRegionBtn);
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
          updateLevelHint();
        };
        const yInput = createInput({ el, type: "number", value: String(loc.y), ariaLabel: "地点 Y 坐标" });
        yInput.step = "any";
        yInput.oninput = () => {
          model.updateLocation(map.id, loc.id, { y: Number(yInput.value) });
          syncDirtyUi();
          renderCanvas();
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

      formCard.append(makeField("地图 ID", idInput), makeField("地图名称", nameInput), whRow);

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
    renderCanvas();
    renderInspector();
  }

  return {
    root,
    load({ setId, maps, assets: nextAssets, tagNames: nextTags } = {}) {
      cancelDrawing();
      currentSetId = typeof setId === "string" ? setId : "";
      assets = Array.isArray(nextAssets) ? [...nextAssets].sort((a, b) => a.localeCompare(b)) : [];
      if (Array.isArray(nextTags)) {
        tagCandidates = [...nextTags];
        syncDatalist();
      }
      model.load(maps ?? null);
      feedbackState = { tone: "", text: "" };
      renderAll();
    },
    setTagNames(nextTags) {
      tagCandidates = Array.isArray(nextTags) ? [...nextTags] : [];
      syncDatalist();
    },
    isDirty() {
      return model.isDirty();
    },
    dispose() {
      disposed = true;
      cancelDrawing();
    },
  };
}
