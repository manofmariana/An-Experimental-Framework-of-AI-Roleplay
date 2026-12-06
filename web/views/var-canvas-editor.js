/**
 * 变量结构思维导图画布 DOM 层（el 注入，import 期零副作用，零 innerHTML）。
 *
 * 顶栏：三视图分段切换（世界变量 / 角色模板 / 自定义类型）+ 模式提示；搜索框（回车跳到
 * 下一个命中并居中）+ 系统字段开关；右侧缩放（−/百分比/+）、适应画布、自动整理、展开
 * 全部、折叠二级、未保存徽标与主保存按钮。
 *
 * 主体：点阵舞台（.vc-stage）全幅铺满，内部一层变换视口（.vc-viewport，translate +
 * scale）——底层 SVG 贝塞尔连线（父右中点 → 子左中点），上层节点卡片（按 nodeTone 落
 * .vc-node--* 语义类，直显公式简览 / TAG 胶囊 / 字典预设键预览 / 分类与容量副行，右侧
 * 快捷折叠 / 新增锚点）；左下角类型图例。编辑面板不再是右侧固定工作台：点击节点卡片（或节点上的
 * 「+」）在节点旁展开浮动菜单 .vc-popover——按舞台内屏幕像素坐标定位（不随画布缩放
 * 变模糊），拖动画布 / 缩放时实时贴合目标节点；点空白、× 或 Esc 关闭。
 *
 * 浮层分区：节点名称与类型（重命名 / 6 类节点类型 + 数组 / 字典元素类型联动 / 破坏性
 * 改型二次确认 / 字典限定键名编辑 / 跳转引用类型 / 删除节点）、数组分类与容量
 * （分类数组勾选 + maxItems / overflow 成对容量）、添加子节点与新建
 * 类型与从动公式、TAG 附加。浮层按「选中节点 + 结构指纹」重建，输入期间不重渲、不丢
 * 焦点；操作失败原位报错，保存经注入的 onSave 结果对象分流（冲突 = 一键重新加载）。
 *
 * 无 SVG 命名空间的环境（极简 DOM 桩）自动退化为普通 el 节点构造，单测零报错。
 */

import { createButton, createInput, createSegmented, createSelect, createSwitch } from "../ui/index.js";
import { ARRAY_OVERFLOW_POLICIES } from "./var-decl-model.js";
import { CANVAS_VIEWS, NODE_TONES, NODE_TONE_LABELS } from "./var-canvas-model.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** 节点类型下拉（封闭 6 项：数组 / 字典的元素类型另选）。 */
const TYPE_KIND_OPTIONS = [
  { value: "struct", label: "结构体" },
  { value: "array", label: "数组" },
  { value: "map", label: "键值字典 (Map)" },
  { value: "number", label: "数值" },
  { value: "string", label: "字符串" },
  { value: "boolean", label: "布尔" },
];

/** 数组元素类型下拉；字典只开放引用类型 / 内联结构两种元素。 */
const ARRAY_ELEMENT_OPTIONS = [
  { value: "number", label: "数值" },
  { value: "string", label: "字符串" },
  { value: "tag", label: "TAG（带等级）" },
  { value: "type", label: "引用类型" },
  { value: "inline", label: "内联结构" },
];
const MAP_ELEMENT_OPTIONS = [
  { value: "type", label: "引用类型" },
  { value: "inline", label: "内联结构" },
];

/** 数组容量溢出策略中文标签（值封闭集与声明模型 ARRAY_OVERFLOW_POLICIES 同序）。 */
const OVERFLOW_LABELS = {
  "evict-oldest": "淘汰最旧",
  reject: "拒绝插入",
  "confirm-evict-oldest": "确认淘汰最旧",
  "choose-victim": "选择剔除",
  "choose-replace": "选择替换",
};
const OVERFLOW_OPTIONS = ARRAY_OVERFLOW_POLICIES.map((value) => ({ value, label: OVERFLOW_LABELS[value] ?? value }));

/** 含 scan 绑定的公式只读保护提示。 */
const SCAN_READONLY_MSG = "含数值规则扫描绑定的公式请在 JSON 中直接编辑";

/** TAG 等级候选（1-7）。 */
const TAG_LEVEL_OPTIONS = [1, 2, 3, 4, 5, 6, 7].map((level) => ({ value: String(level), label: `Lv${level}` }));

/** 公式种类候选（number = 无 / 数值表达式 / buff 汇总；string_list = 无 / union；其余 valueType 沿用通用三项保底）。 */
const FORMULA_MODE_OPTIONS = [
  { value: "none", label: "无（普通末端）" },
  { value: "expr", label: "expr 表达式" },
  { value: "union", label: "union 算子" },
];
const FORMULA_MODE_OPTIONS_NUMBER = [
  { value: "none", label: "无（普通末端）" },
  { value: "expr", label: "数值表达式 (expr)" },
  { value: "get_buffs", label: "buff 汇总 (get_buffs)" },
];
const FORMULA_MODE_OPTIONS_STRING_LIST = [
  { value: "none", label: "无（普通末端）" },
  { value: "union", label: "union 并集" },
];

/** 画布操作提示（无注入模式提示时的兜底）。 */
const DEFAULT_HINT = "点击节点就地编辑 · 拖空白平移 · 滚轮缩放 · 拖节点自由排布（Alt 单拖）";

/** 节点拖动的点击/拖动判定阈值（像素）。 */
const DRAG_THRESHOLD = 4;

/** 无舞台尺寸时的兜底锚点（缩放绕中心）。 */
const FALLBACK_STAGE = { w: 480, h: 360 };

/** 浮层与节点 / 舞台边缘的间距（像素）。 */
const POPOVER_GAP = 14;
const POPOVER_MARGIN = 12;

/** 数值取整到一位小数（SVG 路径文本更短）。 */
function round1(value) {
  return Math.round(value * 10) / 10;
}

/** 附加条目可读名。 */
function entryLabel(entry) {
  return "name" in entry ? entry.name : `类·${entry.category}`;
}

/** 文档作用域（访问即抛时降级 null）。 */
function docScope() {
  try {
    return globalThis.document ?? null;
  } catch {
    return null;
  }
}

/** 逗号 / 顿号 / 空白分隔的键名列表（去空去重保序）。 */
function parseKeyList(text) {
  const out = [];
  for (const part of String(text ?? "").split(/[,，、\s]+/)) {
    const key = part.trim();
    if (key !== "" && !out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * 变量结构画布编辑器。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {object} deps.model createVarCanvasModel 产物
 * @param {string[]} [deps.tagNames] 同包 tags.json 注册表条目名（TAG 名称 datalist，自由输入不受限）
 * @param {string} [deps.modeHint] 顶栏模式简短提示
 * @param {() => any} [deps.onSave] 主保存入口（可返回结果对象：{ok, note, error, conflict, onReload}）
 * @param {() => void} [deps.onReload] 冲突/过期时重新加载入口
 * @returns {{root: any, render: () => void, fitView: () => void, focusNode: (id: string) => void,
 *            setFeedback: (spec: object|null) => void, dispose: () => void}}
 */
export function createVarCanvasEditor({ el, model, tagNames = [], modeHint = "", onSave, onReload }) {
  const root = el("div", "vc-workbench");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "变量结构思维导图画布");

  // ---- 交互状态 -------------------------------------------------------------

  /** 节点拖动：{nodeId, startX, startY, lastX, lastY, moved}。 */
  let nodeDrag = null;
  /** 画布平移：{startX, startY, panX, panY}。 */
  let panDrag = null;
  /** 快捷「+」后待聚焦的浮层新增名称输入框。 */
  let pendingAddFocus = false;
  /** 浮层里的新增名称输入框（快捷聚焦目标）。 */
  let addNameInput = null;
  /** 浮层是否展开。 */
  let popoverOpen = false;
  /** 浮层模式："edit"（点击节点编辑）| "add"（点击 + 新增子节点/类型）。 */
  let popoverMode = "edit";
  /** 浮层当前锚定的节点 id（结构与 id 变化时跟随选中节点）。 */
  let popoverNodeId = null;
  /** 浮层结构指纹：变化才重建，输入期间不丢焦点。 */
  let popoverSig = "";
  /** 浮层锚定节点的几何快照（定位用，实时叠加当前视口变换）。 */
  let popoverBox = null;
  /** 搜索命中游标（回车循环）。 */
  let matchCursor = -1;
  /** 当前拖动的页面级监听宿主。 */
  let dragScope = null;
  /** 刚刚发生过拖拽位移：吞掉紧随其后的 click（拖节点不应展开浮层）。 */
  let suppressClick = false;

  // ---- 顶栏 -----------------------------------------------------------------

  const toolbar = el("div", "vc-toolbar");
  const toolbarLeft = el("div", "vc-toolbar-left");
  const toolbarMid = el("div", "vc-toolbar-mid");
  const toolbarRight = el("div", "vc-toolbar-right");
  toolbar.append(toolbarLeft, toolbarMid, toolbarRight);

  const segmented = createSegmented({
    el,
    size: "sm",
    items: CANVAS_VIEWS.map((item) => ({ value: item.id, label: item.label })),
    value: model.getView(),
    ariaLabel: "切换变量结构视图（世界变量 / 角色模板 / 自定义类型）",
    onChange: (value) => {
      try {
        model.setView(value);
      } catch (err) {
        setFeedback({ tone: "error", text: err?.message ?? String(err) });
        return;
      }
      matchCursor = -1;
      closePopover();
      fitView();
    },
  });
  segmented.root.classList.add("vc-views");
  const modeHintEl = el("span", "vc-mode-hint", modeHint === "" ? DEFAULT_HINT : modeHint);
  toolbarLeft.append(segmented.root, modeHintEl);

  const searchInput = createInput({
    el,
    type: "search",
    placeholder: "搜索变量 / 路径 / 类型 / TAG",
    ariaLabel: "搜索画布节点",
    onInput: (value) => {
      matchCursor = -1;
      model.setSearch(String(value ?? ""));
    },
  });
  searchInput.classList.add("vc-search");
  searchInput.onkeydown = (event) => {
    if (event?.key !== "Enter") return;
    event.preventDefault?.();
    jumpToNextMatch();
  };
  const systemSwitch = createSwitch({
    el,
    checked: model.isShowSystem(),
    label: "系统字段",
    ariaLabel: "显示框架系统字段（只读）",
    onChange: (checked) => {
      model.setShowSystem(checked);
    },
  });
  systemSwitch.root.classList.add("vc-system-toggle");
  toolbarMid.append(searchInput, systemSwitch.root);

  const zoomLabel = el("button", "vc-zoom-label", "100%");
  zoomLabel.type = "button";
  zoomLabel.title = "复位到 100%";
  zoomLabel.setAttribute("aria-label", "复位缩放为 100%");
  zoomLabel.onclick = () => zoomTo(1);
  const zoomOutBtn = createButton({
    el,
    label: "−",
    variant: "ghost",
    size: "sm",
    title: "缩小",
    ariaLabel: "缩小画布",
    onClick: () => zoomTo(model.getViewport().zoom / 1.2),
  });
  zoomOutBtn.classList.add("vc-zoom-out");
  const zoomInBtn = createButton({
    el,
    label: "+",
    variant: "ghost",
    size: "sm",
    title: "放大",
    ariaLabel: "放大画布",
    onClick: () => zoomTo(model.getViewport().zoom * 1.2),
  });
  zoomInBtn.classList.add("vc-zoom-in");
  const fitBtn = createButton({
    el,
    label: "适应画布",
    variant: "ghost",
    size: "sm",
    title: "自适应：整棵可见树居中铺满舞台",
    onClick: () => fitView(),
  });
  fitBtn.classList.add("vc-fit");
  const autoBtn = createButton({
    el,
    label: "自动整理",
    variant: "ghost",
    size: "sm",
    title: "清空自由拖动偏移，恢复整齐思维导图排版",
    onClick: () => model.resetLayout(),
  });
  autoBtn.classList.add("vc-auto-layout");
  const expandBtn = createButton({
    el,
    label: "展开全部",
    variant: "ghost",
    size: "sm",
    title: "展开当前视图全部节点",
    onClick: () => model.expandAll(),
  });
  expandBtn.classList.add("vc-expand-all");
  const collapseBtn = createButton({
    el,
    label: "折叠二级",
    variant: "ghost",
    size: "sm",
    title: "收起二级节点的子级，只留根与一级节点",
    onClick: () => model.collapseSecondLevel(),
  });
  collapseBtn.classList.add("vc-collapse-second");
  const dirtyBadge = el("span", "vc-dirty", "未保存");
  dirtyBadge.setAttribute("role", "status");
  dirtyBadge.hidden = true;
  toolbarRight.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, autoBtn, expandBtn, collapseBtn, dirtyBadge);

  const saveBtn =
    typeof onSave === "function"
      ? createButton({
          el,
          label: "保存变量结构",
          variant: "primary",
          size: "sm",
          title: "保存变量模板与 TAG 附加",
          onClick: () => {
            void runSave();
          },
        })
      : null;
  if (saveBtn !== null) {
    saveBtn.classList.add("vc-save");
    toolbarRight.appendChild(saveBtn);
  }

  // ---- 原位反馈条 -----------------------------------------------------------

  const feedbackEl = el("div", "vc-feedback");
  feedbackEl.hidden = true;
  feedbackEl.setAttribute("role", "status");
  feedbackEl.setAttribute("aria-live", "polite");
  const feedbackText = el("span", "vc-feedback-text");
  const feedbackAction = el("span", "vc-feedback-action");
  feedbackEl.append(feedbackText, feedbackAction);

  function setFeedback(spec) {
    feedbackEl.classList.remove("is-info", "is-success", "is-error");
    if (spec === null || spec === undefined) {
      feedbackEl.hidden = true;
      feedbackText.textContent = "";
      feedbackAction.textContent = "";
      return;
    }
    const tone = spec.tone === "error" || spec.tone === "success" ? spec.tone : "info";
    feedbackEl.hidden = false;
    feedbackEl.classList.add(`is-${tone}`);
    feedbackEl.setAttribute("role", tone === "error" ? "alert" : "status");
    feedbackText.textContent = typeof spec.text === "string" ? spec.text : "";
    feedbackAction.textContent = "";
    if (typeof spec.actionLabel === "string" && spec.actionLabel !== "" && typeof spec.onAction === "function") {
      feedbackAction.appendChild(
        createButton({
          el,
          label: spec.actionLabel,
          variant: "ghost",
          size: "sm",
          onClick: () => spec.onAction(),
        }),
      );
    }
  }

  // ---- 舞台 -----------------------------------------------------------------

  const body = el("div", "vc-body");
  const stage = el("div", "vc-stage");
  const viewportEl = el("div", "vc-viewport");
  const edgesRoot = createSvgNode("svg", "vc-edges");
  const nodesRoot = el("div", "vc-nodes");
  nodesRoot.setAttribute("role", "tree");
  nodesRoot.setAttribute("aria-label", "变量结构节点");
  viewportEl.append(edgesRoot, nodesRoot);

  const legend = el("div", "vc-legend");
  legend.setAttribute("aria-hidden", "true");
  legend.appendChild(el("div", "vc-legend-title", "节点类型"));
  const legendGrid = el("div", "vc-legend-grid");
  for (const tone of NODE_TONES) {
    const item = el("span", "vc-legend-item");
    item.appendChild(el("span", `vc-legend-dot vc-legend-dot--${tone}`));
    item.appendChild(el("span", "vc-legend-label", NODE_TONE_LABELS[tone] ?? tone));
    legendGrid.appendChild(item);
  }
  legend.appendChild(legendGrid);
  legend.appendChild(el("div", "vc-legend-hint", DEFAULT_HINT));
  stage.append(viewportEl, legend);

  // ---- 节点旁浮动菜单（全幅画布替代右侧固定工作台） ---------------------------

  const popoverEl = el("div", "vc-popover");
  popoverEl.hidden = true;
  popoverEl.setAttribute("role", "dialog");
  popoverEl.setAttribute("aria-label", "节点编辑器");
  stage.appendChild(popoverEl);

  // TAG 名称候选（自由输入不受限）
  const datalistId = "vc-tag-names";
  const datalist = el("datalist");
  datalist.id = datalistId;
  for (const name of tagNames) {
    const option = el("option");
    option.value = name;
    datalist.appendChild(option);
  }

  root.append(toolbar, feedbackEl, body, datalist);
  body.append(stage);

  // -------------------------------------------------------------------------
  // 舞台尺寸与视口
  // -------------------------------------------------------------------------

  function stageSize() {
    const width = Number(stage.clientWidth);
    const height = Number(stage.clientHeight);
    return {
      w: Number.isFinite(width) && width > 0 ? width : 0,
      h: Number.isFinite(height) && height > 0 ? height : 0,
    };
  }

  function anchorCenter() {
    const size = stageSize();
    return { x: size.w > 0 ? size.w / 2 : FALLBACK_STAGE.w / 2, y: size.h > 0 ? size.h / 2 : FALLBACK_STAGE.h / 2 };
  }

  function zoomTo(target) {
    const current = model.getViewport().zoom;
    if (!Number.isFinite(target) || target <= 0 || current <= 0) return;
    const anchor = anchorCenter();
    model.zoomBy(target / current, anchor.x, anchor.y);
    paintViewport(model.getViewport());
  }

  function fitView() {
    const size = stageSize();
    model.fitToView(size.w, size.h);
    render();
  }

  function focusNode(nodeId) {
    if (typeof nodeId !== "string" || nodeId === "") return;
    model.expandTo(nodeId);
    if (popoverOpen) popoverNodeId = nodeId; // 浮层跟随跳转目标
    model.setSelection(nodeId);
    const size = stageSize();
    model.centerNode(nodeId, size.w, size.h);
    render();
  }

  function jumpToNextMatch() {
    const ids = model.matchIds();
    if (ids.length === 0) return;
    matchCursor = (matchCursor + 1) % ids.length;
    const target = ids[matchCursor];
    if (typeof target === "string") focusNode(target);
  }

  // -------------------------------------------------------------------------
  // 浮层开合与定位
  // -------------------------------------------------------------------------

  /** 打开某节点的浮层（"edit" = 编辑节点；"add" = 新增子节点 / 新建类型）。 */
  function openPopover(nodeId, mode = "edit") {
    popoverOpen = true;
    popoverMode = mode === "add" ? "add" : "edit";
    popoverNodeId = typeof nodeId === "string" && nodeId !== "" ? nodeId : null;
  }

  function closePopover() {
    popoverOpen = false;
    popoverMode = "edit";
    popoverNodeId = null;
    popoverSig = "";
    popoverBox = null;
    addNameInput = null;
    popoverEl.hidden = true;
    popoverEl.textContent = "";
  }

  /**
   * 按节点在舞台内的屏幕矩形定位浮层：默认贴节点右侧，放不下改放左侧，再不行贴右缘；
   * 纵向夹紧在舞台内。舞台尚无真实尺寸时保持默认偏移（不夹）。
   */
  function positionPopover(viewport) {
    if (!popoverOpen || popoverBox === null) return;
    const vp = viewport ?? model.getViewport();
    const zoom = Number.isFinite(vp.zoom) && vp.zoom > 0 ? vp.zoom : 1;
    const nodeLeft = popoverBox.x * zoom + vp.panX;
    const nodeTop = popoverBox.y * zoom + vp.panY;
    const nodeRight = nodeLeft + popoverBox.width * zoom;
    const width = Number(popoverEl.offsetWidth) || 0;
    const height = Number(popoverEl.offsetHeight) || 0;
    const size = stageSize();
    let left = nodeRight + POPOVER_GAP;
    let top = nodeTop;
    if (size.w > 0 && size.h > 0) {
      if (left + width > size.w - POPOVER_MARGIN) {
        const alternative = nodeLeft - width - POPOVER_GAP;
        left = alternative >= POPOVER_MARGIN ? alternative : Math.max(POPOVER_MARGIN, size.w - width - POPOVER_MARGIN);
      }
      top = Math.min(Math.max(POPOVER_MARGIN, top), Math.max(POPOVER_MARGIN, size.h - height - POPOVER_MARGIN));
    }
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  // -------------------------------------------------------------------------
  // SVG / 节点卡片
  // -------------------------------------------------------------------------

  /** 命名空间构造：能用 createElementNS 就用，否则退化为注入 el（极简 DOM 桩零报错）。 */
  function createSvgNode(tag, className) {
    const scope = docScope();
    if (scope !== null && typeof scope.createElementNS === "function") {
      const node = scope.createElementNS(SVG_NS, tag);
      if (className) node.setAttribute("class", className);
      return node;
    }
    return el(tag, className);
  }

  function edgeNode(edge) {
    const classes = ["vc-edge", `vc-edge--${edge.tone}`];
    if (edge.active) classes.push("is-active");
    if (edge.system) classes.push("is-system");
    const path = createSvgNode("path", classes.join(" "));
    const midX = edge.x1 + (edge.x2 - edge.x1) / 2;
    path.setAttribute("d", `M ${round1(edge.x1)} ${round1(edge.y1)} C ${round1(midX)} ${round1(edge.y1)}, ${round1(midX)} ${round1(edge.y2)}, ${round1(edge.x2)} ${round1(edge.y2)}`);
    path.setAttribute("fill", "none");
    path.setAttribute("aria-hidden", "true");
    return path;
  }

  /** 字典预设键预览行（封闭键表才出现；开放动态键不出行）。 */
  function keysRow(node) {
    const row = el("div", "vc-node-keys");
    row.appendChild(el("span", "vc-node-keys-label", "键"));
    if (!Array.isArray(node.mapKeys) || node.mapKeys.length === 0) {
      row.appendChild(el("span", "vc-node-keys-dynamic", "动态键"));
      return row;
    }
    for (const key of node.mapKeys) row.appendChild(el("span", "vc-node-key-chip", key));
    return row;
  }

  /** 结构化数组的分类 / 容量副行（无分类也无容量 = 不出行）。 */
  function arrayMetaRow(node) {
    const row = el("div", "vc-node-keys");
    if (node.arrayCategory === true) row.appendChild(el("span", "vc-node-key-chip", "分类"));
    if (node.arrayMaxItems !== null) row.appendChild(el("span", "vc-node-key-chip", `上限 ${node.arrayMaxItems}`));
    if (node.arrayMaxItems !== null && typeof node.arrayOverflow === "string") {
      row.appendChild(el("span", "vc-node-keys-label", OVERFLOW_LABELS[node.arrayOverflow] ?? node.arrayOverflow));
    }
    return row;
  }

  function nodeCard(node, graph) {
    const classes = ["vc-node", `vc-node--${node.nodeTone}`];
    if (node.id === graph.selectedId) classes.push("is-selected");
    if (node.system) classes.push("is-system");
    if (node.derived) classes.push("is-derived");
    if (graph.matchIds.includes(node.id)) classes.push("is-match");
    if (nodeDrag !== null && nodeDrag.nodeId === node.id) classes.push("is-dragging");
    const card = el("div", classes.join(" "));
    card.setAttribute("data-node-id", node.id);
    card.setAttribute("role", "treeitem");
    card.setAttribute("aria-selected", node.id === graph.selectedId ? "true" : "false");
    card.style.transform = `translate(${round1(node.x)}px, ${round1(node.y)}px)`;
    card.style.width = `${node.width}px`;
    card.style.height = `${node.height}px`;

    const head = el("div", "vc-node-head");
    head.appendChild(el("span", "vc-node-key", node.label === "" ? node.key : node.label));
    head.appendChild(el("span", "vc-node-type", node.typeLabel));
    if (node.system) head.appendChild(el("span", "vc-node-badge vc-node-badge--system", "系统"));
    if (node.derived) head.appendChild(el("span", "vc-node-badge vc-node-badge--derived", "ƒ"));
    card.appendChild(head);

    if (node.formulaText !== "") card.appendChild(el("div", "vc-node-formula", node.formulaText));
    if (node.mapElementKind !== null) card.appendChild(keysRow(node));
    if (node.arrayCategory === true || node.arrayMaxItems !== null) card.appendChild(arrayMetaRow(node));

    if (node.tags.length > 0) {
      const row = el("div", "vc-node-tags");
      for (const entry of node.tags) {
        const chip = el("span", "vc-node-tag");
        chip.appendChild(el("span", "vc-node-tag-name", entryLabel(entry)));
        chip.appendChild(el("span", "vc-node-tag-level", `Lv${entry.level}`));
        row.appendChild(chip);
      }
      card.appendChild(row);
    }

    const ports = el("div", "vc-node-ports");
    if (node.totalChildrenCount > 0) {
      const fold = el("button", "vc-node-fold", node.collapsed ? (node.hiddenDescendantCount > 0 ? String(node.hiddenDescendantCount) : "+") : "−");
      fold.type = "button";
      fold.title = node.collapsed ? "展开子节点" : "折叠子节点";
      fold.setAttribute("aria-label", `${node.collapsed ? "展开" : "折叠"} ${node.label === "" ? node.key : node.label} 的子节点`);
      fold.setAttribute("aria-expanded", node.collapsed ? "false" : "true");
      fold.onclick = (event) => {
        event?.stopPropagation?.();
        model.toggleCollapse(node.id);
      };
      ports.appendChild(fold);
    }
    if (node.canAddChild || node.canAddType) {
      const quickAdd = el("button", "vc-node-quick-add", "+");
      quickAdd.type = "button";
      const addLabel = node.canAddType ? "新建自定义类型" : "新增子节点";
      quickAdd.title = `${addLabel}（节点旁展开新增菜单）`;
      quickAdd.setAttribute("aria-label", `在 ${node.label === "" ? node.key : node.label} 下${addLabel}`);
      quickAdd.onclick = (event) => {
        event?.stopPropagation?.();
        pendingAddFocus = true;
        openPopover(node.id, "add");
        model.setSelection(node.id);
        render();
      };
      ports.appendChild(quickAdd);
    }
    if (ports.children.length > 0) card.appendChild(ports);

    card.onclick = (event) => {
      event?.stopPropagation?.();
      if (suppressClick) {
        suppressClick = false; // 拖拽收尾或 pointerup 已处理过的 click 不重复触发
        return;
      }
      pendingAddFocus = false;
      openPopover(node.id, "edit");
      model.setSelection(node.id);
      render();
    };
    card.addEventListener("pointerdown", (event) => startNodeDrag(event, node.id));
    card.addEventListener("mousedown", (event) => startNodeDrag(event, node.id));
    return card;
  }

  // -------------------------------------------------------------------------
  // 指针交互：空白平移 / 滚轮缩放 / 节点自由拖动
  // -------------------------------------------------------------------------

  function listenDrag(onMove, onUp) {
    const scope = docScope() ?? stage;
    dragScope = scope;
    scope.addEventListener?.("pointermove", onMove);
    scope.addEventListener?.("pointerup", onUp);
    scope.addEventListener?.("pointercancel", onUp);
    return { onMove, onUp, scope };
  }

  function unlistenDrag(handlers) {
    if (handlers === null) return;
    handlers.scope?.removeEventListener?.("pointermove", handlers.onMove);
    handlers.scope?.removeEventListener?.("pointerup", handlers.onUp);
    handlers.scope?.removeEventListener?.("pointercancel", handlers.onUp);
    if (dragScope === handlers.scope) dragScope = null;
  }

  let dragHandlers = null;

  function startNodeDrag(event, nodeId) {
    if (event?.button !== undefined && event.button !== 0) return;
    if (event?.type === "mousedown" && nodeDrag !== null) return;
    const target = event?.target;
    if (target !== undefined && target !== null && typeof target.closest === "function" && target.closest("button") !== null) {
      return; // 锚点按钮自己的点击语义
    }
    const clientX = Number(event?.clientX);
    const clientY = Number(event?.clientY);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    nodeDrag = { nodeId, startX: clientX, startY: clientY, lastX: clientX, lastY: clientY, moved: false };
    suppressClick = false;
    event?.preventDefault?.();
    if (dragHandlers !== null) unlistenDrag(dragHandlers);
    dragHandlers = listenDrag(onNodeDragMove, onNodeDragEnd);
  }

  function onNodeDragMove(event) {
    const drag = nodeDrag;
    if (drag === null) return;
    const clientX = Number(event?.clientX);
    const clientY = Number(event?.clientY);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    if (!drag.moved) {
      if (Math.abs(clientX - drag.startX) <= DRAG_THRESHOLD && Math.abs(clientY - drag.startY) <= DRAG_THRESHOLD) return;
      drag.moved = true;
      drag.lastX = drag.startX;
      drag.lastY = drag.startY;
    }
    const zoom = model.getViewport().zoom;
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const dx = (clientX - drag.lastX) / scale;
    const dy = (clientY - drag.lastY) / scale;
    drag.lastX = clientX;
    drag.lastY = clientY;
    model.moveNode(drag.nodeId, dx, dy, { includeSubtree: event?.altKey !== true });
  }

  function onNodeDragEnd(event) {
    const drag = nodeDrag;
    nodeDrag = null;
    if (dragHandlers !== null) {
      unlistenDrag(dragHandlers);
      dragHandlers = null;
    }
    if (drag === null) return;
    if (!drag.moved) {
      // 无位移 = 点击节点本身：直接打开编辑浮层并渲染（避免 setSelection 重建节点吞掉浏览器 click，也兼容重点击已选节点）
      suppressClick = true;
      pendingAddFocus = false;
      openPopover(drag.nodeId, "edit");
      model.setSelection(drag.nodeId);
      render();
    } else {
      suppressClick = true; // 有位移 = 拖动：紧随的 click 不展开浮层
      render(); // 去掉 is-dragging 视觉态
    }
  }

  function isNodeTarget(event) {
    const target = event?.target;
    if (target === undefined || target === null) return false;
    if (typeof target.closest === "function") return target.closest(".vc-node") !== null;
    return false;
  }

  function isPopoverTarget(event) {
    const target = event?.target;
    if (target === undefined || target === null) return false;
    if (typeof target.closest === "function") return target.closest(".vc-popover") !== null;
    return false;
  }

  function startPan(event) {
    if (event?.button !== undefined && event.button !== 0) return;
    if (isNodeTarget(event)) return;
    if (isPopoverTarget(event)) return; // 浮层内的输入 / 按钮不触发平移、不关闭浮层
    suppressClick = false;
    closePopover(); // 空白处按下 = 收起浮层
    const clientX = Number(event?.clientX);
    const clientY = Number(event?.clientY);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const vp = model.getViewport();
    panDrag = { startX: clientX, startY: clientY, panX: vp.panX, panY: vp.panY };
    stage.classList.add("is-panning");
    if (dragHandlers !== null) unlistenDrag(dragHandlers);
    dragHandlers = listenDrag(onPanMove, onPanEnd);
  }

  function onPanMove(event) {
    if (panDrag === null) return;
    const clientX = Number(event?.clientX);
    const clientY = Number(event?.clientY);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    model.setViewport({ panX: panDrag.panX + (clientX - panDrag.startX), panY: panDrag.panY + (clientY - panDrag.startY) });
    paintViewport(model.getViewport()); // 只变换视口层：平移期不重建节点 DOM
  }

  function onPanEnd() {
    panDrag = null;
    stage.classList.remove("is-panning");
    if (dragHandlers !== null) {
      unlistenDrag(dragHandlers);
      dragHandlers = null;
    }
  }

  function onWheel(event) {
    event?.preventDefault?.();
    const factor = event?.deltaY < 0 ? 1.1 : 1 / 1.1;
    const rect = typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : null;
    const clientX = Number(event?.clientX);
    const clientY = Number(event?.clientY);
    const x = Number.isFinite(clientX) ? clientX - (rect?.left ?? 0) : anchorCenter().x;
    const y = Number.isFinite(clientY) ? clientY - (rect?.top ?? 0) : anchorCenter().y;
    model.zoomBy(factor, x, y);
    paintViewport(model.getViewport()); // 缩放只变换视口层
  }

  stage.addEventListener("pointerdown", startPan);
  stage.addEventListener("mousedown", startPan);
  stage.addEventListener("wheel", onWheel);

  /** Esc 收起浮层（有 document 时全局监听，否则挂在舞台上）。 */
  function onKeyDown(event) {
    if (event?.key !== "Escape") return;
    if (!popoverOpen) return;
    closePopover();
  }
  const keyScope = docScope() ?? stage;
  keyScope.addEventListener?.("keydown", onKeyDown);

  // -------------------------------------------------------------------------
  // 浮层内容
  // -------------------------------------------------------------------------

  function section(title) {
    const sec = el("section", "vc-pop-section");
    sec.appendChild(el("div", "vc-pop-title", title));
    return sec;
  }

  function errorRow() {
    const row = el("div", "vc-pop-error");
    row.hidden = true;
    row.setAttribute("role", "status");
    return row;
  }

  /** 原位报错：先清空，异常消息原样落错误行（浮层内错误不外溢到顶栏）。 */
  function guard(row, action) {
    row.textContent = "";
    row.hidden = true;
    try {
      action();
      return true;
    } catch (err) {
      row.textContent = err?.message ?? String(err);
      row.hidden = false;
      return false;
    }
  }

  /** 节点面包屑（根 → 当前节点完整路径）。 */
  function crumbOf(node, graph) {
    const chain = [];
    let cur = node;
    while (cur !== undefined && cur !== null) {
      chain.unshift(cur);
      cur = cur.parentId === null ? undefined : graph.nodeMap.get(cur.parentId);
    }
    const crumb = el("div", "vc-crumb");
    chain.forEach((item, index) => {
      if (index > 0) crumb.appendChild(el("span", "vc-crumb-sep", "/"));
      crumb.appendChild(el("span", index === chain.length - 1 ? "vc-crumb-part is-current" : "vc-crumb-part", item.label === "" ? item.key : item.label));
    });
    return crumb;
  }

  /** 复选框行（标签包住 input，点文字同样生效）。 */
  function checkRow(text, checked, ariaLabel) {
    const box = el("input");
    box.type = "checkbox";
    box.checked = checked === true;
    box.setAttribute("aria-label", ariaLabel);
    const label = el("label", "vc-pop-check");
    label.append(box, el("span", null, text));
    return { box, label };
  }

  /** 当前节点的类型下拉初始值（数组 / 字典 / 结构体 / 三种标量）。 */
  function kindOfNode(node) {
    if (node.mapElementKind !== null) return "map";
    if (node.arrayElementKind !== null) return "array";
    if (node.nodeTone === "number") return "number";
    if (node.nodeTone === "string") return "string";
    if (node.nodeTone === "boolean") return "boolean";
    return "struct";
  }

  /** 当前节点的元素类别（数组 / 字典才有）。 */
  function elementKindOfNode(node) {
    return node.arrayElementKind ?? node.mapElementKind ?? "";
  }

  /**
   * 类型选择三件套（节点类型 / 元素类型 / 引用类型）。返回读取统一规格的函数。
   * kind 变化时联动显隐元素类型与引用类型下拉，并重置到该 kind 的合法初值。
   */
  function typePicker(initialKind, initialElementKind, initialRef) {
    const typeNames = model.listTypeNames();
    const kindSelect = createSelect({
      el,
      options: TYPE_KIND_OPTIONS,
      value: initialKind,
      ariaLabel: "节点类型",
    });
    kindSelect.classList.add("vc-type-kind");
    const elemSelect = createSelect({ el, options: [], ariaLabel: "元素类型" });
    elemSelect.classList.add("vc-type-elem");
    const refSelect = createSelect({
      el,
      options: typeNames.map((name) => ({ value: name, label: name })),
      value: typeNames.includes(initialRef) ? initialRef : (typeNames[0] ?? ""),
      ariaLabel: "引用类型",
    });
    refSelect.classList.add("vc-type-ref");

    const elemRow = el("div", "vc-pop-row");
    elemRow.append(elemSelect);
    const refRow = el("div", "vc-pop-row");
    refRow.append(refSelect);
    if (typeNames.length === 0) refRow.appendChild(el("span", "vc-pop-note", "尚无类型：请先到「自定义类型」视图新建"));

    /** 该节点类型的元素候选项（字典只开放引用类型 / 内联结构）。 */
    function optionsFor(kind) {
      return kind === "map" ? MAP_ELEMENT_OPTIONS : ARRAY_ELEMENT_OPTIONS;
    }

    /** 重排元素选项并尽量保留原值（不合法则回落该类型首个候选）。 */
    function fillElementOptions(kind, preferred) {
      const options = optionsFor(kind);
      elemSelect.textContent = "";
      for (const option of options) {
        const node = el("option", null, option.label);
        node.value = option.value;
        elemSelect.appendChild(node);
      }
      elemSelect.value = options.some((option) => option.value === preferred) ? preferred : (options[0]?.value ?? "");
    }

    function syncRows() {
      const kind = String(kindSelect.value ?? "struct");
      const needsElement = kind === "array" || kind === "map";
      elemSelect.hidden = !needsElement;
      elemRow.hidden = !needsElement;
      refRow.hidden = !needsElement || String(elemSelect.value ?? "") !== "type";
    }

    fillElementOptions(initialKind, initialElementKind);
    syncRows();
    kindSelect.onchange = () => {
      const kind = String(kindSelect.value ?? "struct");
      if (kind === "array" || kind === "map") fillElementOptions(kind, String(elemSelect.value ?? ""));
      syncRows();
    };
    elemSelect.onchange = () => {
      syncRows();
    };

    /** 读当前选择 → 统一规格（不含 name）；越界元素类别回落到该类型合法值。 */
    function readSpec() {
      const kind = String(kindSelect.value ?? "struct");
      const refName = String(refSelect.value ?? typeNames[0] ?? "");
      if (kind === "array") {
        const raw = String(elemSelect.value ?? "");
        const elementKind = ARRAY_ELEMENT_OPTIONS.some((option) => option.value === raw) ? raw : "number";
        return elementKind === "type" ? { kind: "array", elementKind, typeName: refName } : { kind: "array", elementKind };
      }
      if (kind === "map") {
        const elementKind = String(elemSelect.value ?? "") === "inline" ? "inline" : "type";
        return elementKind === "type" ? { kind: "map", elementKind, typeName: refName } : { kind: "map", elementKind };
      }
      if (kind === "number" || kind === "string" || kind === "boolean") {
        return { kind: "terminal", valueType: kind };
      }
      return { kind: "struct" };
    }

    return {
      kindSelect,
      elemSelect,
      refSelect,
      elemRow,
      refRow,
      readSpec,
    };
  }

  /** 区块 1a：节点名称（重命名）与类型（改型 + 破坏性二次确认）与字典限定键名。 */
  function renderIdentitySection(node) {
    const sec = section("节点名称与类型");
    const err = errorRow();
    sec.appendChild(err);

    if (node.canRename) {
      const row = el("div", "vc-pop-row");
      const input = createInput({ el, placeholder: "节点名称", value: node.key, ariaLabel: "节点名称" });
      input.classList.add("vc-rename-input");
      const submit = () => {
        guard(err, () => {
          const nextId = model.renameNode(node.id, String(input.value ?? "").trim());
          popoverNodeId = nextId;
          render();
        });
      };
      input.onkeydown = (event) => {
        if (event?.key !== "Enter") return;
        event.preventDefault?.();
        submit();
      };
      const btn = createButton({ el, label: "重命名", variant: "secondary", size: "sm", onClick: submit });
      btn.classList.add("vc-rename-submit");
      row.append(input, btn);
      sec.appendChild(row);
    } else {
      sec.appendChild(el("div", "vc-pop-note", "该节点名称固定（框架保留），不可重命名。"));
    }

    if (node.canChangeType) {
      const picker = typePicker(kindOfNode(node), elementKindOfNode(node), node.elementType ?? "");
      const row = el("div", "vc-pop-row");
      row.append(picker.kindSelect);
      sec.appendChild(row);
      sec.appendChild(picker.elemRow);
      sec.appendChild(picker.refRow);

      const confirmRow = el("div", "vc-type-confirm");
      confirmRow.hidden = true;
      const confirmText = el("div", "vc-type-confirm-text");
      const confirmActions = el("div", "vc-pop-row");
      const yesBtn = createButton({ el, label: "确认清空并修改", variant: "danger", size: "sm" });
      yesBtn.classList.add("vc-type-confirm-yes");
      const noBtn = createButton({ el, label: "取消", variant: "ghost", size: "sm" });
      noBtn.classList.add("vc-type-confirm-no");
      confirmActions.append(yesBtn, noBtn);
      confirmRow.append(confirmText, confirmActions);
      sec.appendChild(confirmRow);

      let pendingSpec = null;
      const apply = () => {
        guard(err, () => {
          const spec = picker.readSpec();
          let report = null;
          try {
            report = model.inspectTypeChange(node.id);
          } catch {
            report = null;
          }
          if (report !== null && report.destructive === true) {
            pendingSpec = spec;
            confirmText.textContent = report.summary;
            confirmRow.hidden = false;
            return;
          }
          confirmRow.hidden = true;
          model.changeNodeType(node.id, spec);
        });
      };
      yesBtn.onclick = () => {
        const spec = pendingSpec;
        pendingSpec = null;
        confirmRow.hidden = true;
        if (spec === null) return;
        guard(err, () => {
          model.changeNodeType(node.id, spec);
        });
      };
      noBtn.onclick = () => {
        pendingSpec = null;
        confirmRow.hidden = true;
      };
      const applyBtn = createButton({ el, label: "应用类型", variant: "secondary", size: "sm", onClick: apply });
      applyBtn.classList.add("vc-type-apply");
      const applyRow = el("div", "vc-pop-row");
      applyRow.appendChild(applyBtn);
      sec.appendChild(applyRow);
    }

    if (node.mapElementKind !== null) sec.appendChild(renderMapKeys(node, err));

    if (node.jumpType !== null) {
      const jump = createButton({
        el,
        label: `跳转到类型 ${node.jumpType}`,
        variant: "secondary",
        size: "sm",
        onClick: () => {
          try {
            model.setView("types");
          } catch (error) {
            setFeedback({ tone: "error", text: error?.message ?? String(error) });
            return;
          }
          focusNode(`types:${node.jumpType}`);
        },
      });
      jump.classList.add("vc-jump-type");
      const wrap = el("div", "vc-pop-row");
      wrap.appendChild(jump);
      sec.appendChild(wrap);
    }

    if (node.canDelete) {
      const removeBtn = createButton({
        el,
        label: "删除节点",
        variant: "danger",
        size: "sm",
        onClick: () => {
          try {
            closePopover();
            model.deleteNode(node.id);
            setFeedback(null);
          } catch (error) {
            setFeedback({ tone: "error", text: error?.message ?? String(error) });
          }
        },
      });
      removeBtn.classList.add("vc-delete");
      const wrap = el("div", "vc-pop-row");
      wrap.appendChild(removeBtn);
      sec.appendChild(wrap);
    }

    return sec;
  }

  /** 字典限定键名编辑（胶囊 + 行内输入；留空 = 动态任意键）。 */
  function renderMapKeys(node, parentErr) {
    const wrap = el("div", "vc-map-keys");
    wrap.appendChild(el("div", "vc-map-keys-title", "限定键名（留空 = 动态任意键）"));
    const chips = el("div", "vc-map-keys-list");
    const current = Array.isArray(node.mapKeys) ? [...node.mapKeys] : [];
    if (current.length === 0) chips.appendChild(el("span", "vc-map-keys-hint", "动态键（不限定键名）"));
    for (const key of current) {
      const chip = el("span", "vc-map-key-chip");
      chip.appendChild(el("span", "vc-map-key-name", key));
      const remove = el("button", "vc-map-key-remove", "×");
      remove.type = "button";
      remove.title = "移除该键";
      remove.setAttribute("aria-label", `移除键 ${key}`);
      remove.onclick = () => {
        guard(parentErr, () => {
          model.updateMapKeys(node.id, current.filter((item) => item !== key));
        });
      };
      chip.appendChild(remove);
      chips.appendChild(chip);
    }
    wrap.appendChild(chips);

    const row = el("div", "vc-pop-row");
    const input = createInput({ el, placeholder: "键名（逗号分隔可批量）", ariaLabel: "字典键名" });
    input.classList.add("vc-map-key-input");
    const submit = () => {
      guard(parentErr, () => {
        const added = parseKeyList(input.value);
        if (added.length === 0) throw new Error("键名不能为空");
        const next = [...current];
        for (const key of added) if (!next.includes(key)) next.push(key);
        input.value = "";
        model.updateMapKeys(node.id, next);
      });
    };
    input.onkeydown = (event) => {
      if (event?.key !== "Enter") return;
      event.preventDefault?.();
      submit();
    };
    const btn = createButton({ el, label: "添加键", variant: "secondary", size: "sm", onClick: submit });
    btn.classList.add("vc-map-key-add");
    row.append(input, btn);
    wrap.appendChild(row);
    return wrap;
  }

  /** 区块 1b：结构化数组的分类与容量（maxItems + overflow 成对）。 */
  function renderCapacitySection(node) {
    const sec = section("分类与容量");
    const err = errorRow();
    sec.appendChild(err);
    sec.appendChild(renderArrayOptions(node, err));
    return sec;
  }

  /** 「分类与容量」控件：分类勾选（仅世界 / 角色根内非嵌套数组）+ 容量上限 + 溢出策略 + 应用。 */
  function renderArrayOptions(node, parentErr) {
    const wrap = el("div", "vc-array-options");

    let categoryRow = null;
    if (node.canToggleArrayCategory) {
      categoryRow = checkRow("注册为分类数组（category）", node.arrayCategory === true, "注册为分类数组");
      categoryRow.label.classList.add("vc-array-category");
      categoryRow.box.classList.add("vc-array-category-toggle");
      wrap.appendChild(categoryRow.label);
      wrap.appendChild(el("div", "vc-pop-note", "分类名 = 数组键名；元素结构根须直接声明 string 末端 category。"));
    } else {
      wrap.appendChild(el("div", "vc-pop-note", "分类数组只能声明在世界 / 角色根内且不嵌套在数组元素结构内；此处仅可设置容量。"));
    }

    const columns = el("div", "vc-pop-row");
    const maxInput = createInput({
      el,
      type: "number",
      placeholder: "容量上限（留空=不限）",
      ariaLabel: "容量上限 maxItems",
      value: node.arrayMaxItems === null ? "" : String(node.arrayMaxItems),
      min: 1,
    });
    maxInput.classList.add("vc-array-max");
    const overflowSelect = createSelect({
      el,
      options: OVERFLOW_OPTIONS,
      value: typeof node.arrayOverflow === "string" && node.arrayOverflow !== "" ? node.arrayOverflow : "reject",
      ariaLabel: "溢出策略 overflow",
    });
    overflowSelect.classList.add("vc-array-overflow");
    columns.append(maxInput, overflowSelect);
    wrap.appendChild(columns);

    const applyBtn = createButton({
      el,
      label: "应用容量设置",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        guard(parentErr, () => {
          const text = String(maxInput.value ?? "").trim();
          const options = categoryRow === null ? {} : { category: categoryRow.box.checked === true };
          if (text === "") {
            // 留空 = 解除容量限制（maxItems / overflow 成对清空）
            model.setArrayOptions(node.id, { ...options, maxItems: null, overflow: null });
            return;
          }
          const maxItems = Number(text);
          if (!Number.isInteger(maxItems) || maxItems <= 0) throw new Error("容量上限须为正整数（留空 = 不限）");
          model.setArrayOptions(node.id, { ...options, maxItems, overflow: String(overflowSelect.value ?? "") });
        });
      },
    });
    applyBtn.classList.add("vc-array-apply");
    const applyRow = el("div", "vc-pop-row");
    applyRow.appendChild(applyBtn);
    wrap.appendChild(applyRow);
    return wrap;
  }

  /** 区块 2a：添加子节点（名称 + 6 类节点类型 + 元素类型 + 可选 Map 初始键名）。 */
  function renderAddSection(node) {
    const sec = section("添加子节点");
    const err = errorRow();
    const row = el("div", "vc-pop-row");
    const nameInput = createInput({ el, placeholder: "子节点名称", ariaLabel: "新增子节点名称" });
    nameInput.classList.add("vc-add-name");
    addNameInput = nameInput;
    row.append(nameInput);
    sec.appendChild(row);

    const picker = typePicker("number", "", "");
    picker.kindSelect.classList.add("vc-add-kind");
    picker.elemSelect.classList.add("vc-add-elem");
    picker.refSelect.classList.add("vc-add-typeref");
    sec.appendChild(picker.kindSelect);
    sec.appendChild(picker.elemRow);
    sec.appendChild(picker.refRow);

    const keysRowEl = el("div", "vc-pop-row");
    const keysInput = createInput({ el, placeholder: "初始键名（可选，逗号分隔）", ariaLabel: "字典初始键名" });
    keysInput.classList.add("vc-add-map-keys");
    keysRowEl.appendChild(keysInput);
    keysRowEl.hidden = true;
    sec.appendChild(keysRowEl);

    const syncKeys = () => {
      keysRowEl.hidden = String(picker.kindSelect.value ?? "") !== "map";
    };
    picker.kindSelect.addEventListener?.("change", syncKeys);
    const previousChange = picker.kindSelect.onchange;
    picker.kindSelect.onchange = (event) => {
      if (typeof previousChange === "function") previousChange.call(picker.kindSelect, event);
      syncKeys();
    };
    syncKeys();

    const addBtn = createButton({
      el,
      label: "添加子节点",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        guard(err, () => {
          const spec = { name: String(nameInput.value ?? "").trim(), ...picker.readSpec() };
          if (spec.kind === "map") {
            const keys = parseKeyList(keysInput.value);
            if (keys.length > 0) spec.keys = keys;
          }
          const nextId = model.addChild(node.id, spec);
          popoverMode = "edit";
          popoverNodeId = nextId;
          render();
        });
      },
    });
    addBtn.classList.add("vc-add-submit");
    sec.append(addBtn, err);
    return sec;
  }

  /** 区块 2b：从动公式（无 / expr / get_buffs / union + scan 只读保护）。 */
  function renderFormulaSection(node) {
    const sec = section("从动公式");
    const err = errorRow();
    const formula = node.formula;
    const scanLocked = formula !== null && formula.kind === "expr" && formula.hasScan === true;
    if (scanLocked) sec.appendChild(el("div", "vc-pop-note", SCAN_READONLY_MSG));

    const modeOptions =
      node.valueType === "number"
        ? FORMULA_MODE_OPTIONS_NUMBER
        : node.valueType === "string_list"
          ? FORMULA_MODE_OPTIONS_STRING_LIST
          : FORMULA_MODE_OPTIONS;
    const modeSelect = createSelect({
      el,
      options: modeOptions,
      value: formula === null ? "none" : formula.kind,
      ariaLabel: "公式种类",
      onChange: () => paint(),
    });
    modeSelect.classList.add("vc-formula-mode");
    sec.appendChild(modeSelect);

    const exprRow = el("div", "vc-pop-row");
    const exprInput = createInput({ el, placeholder: "表达式，如 str * 2", ariaLabel: "公式表达式" });
    exprInput.classList.add("vc-formula-expr");
    if (formula !== null && formula.kind === "expr") exprInput.value = formula.expr;
    exprRow.appendChild(exprInput);
    const bindsRow = el("div", "vc-pop-row");
    const bindsArea = createInput({
      el,
      type: "textarea",
      rows: 2,
      placeholder: "binds（每行 标识符=模板路径）",
      ariaLabel: "binds（每行 标识符=模板路径）",
    });
    if (formula !== null && formula.kind === "expr") {
      bindsArea.value = Object.entries(formula.binds ?? {})
        .map(([ident, path]) => `${ident}=${path}`)
        .join("\n");
    }
    bindsArea.classList.add("vc-formula-binds");
    bindsRow.appendChild(bindsArea);

    const unionRow = el("div", "vc-pop-row");
    const attachArea = createInput({
      el,
      type: "textarea",
      rows: 2,
      placeholder: "attach 路径（每行一个同根模板路径）",
      ariaLabel: "union attach 路径（每行一个）",
    });
    if (formula !== null && formula.kind === "union") attachArea.value = formula.paths.join("\n");
    attachArea.classList.add("vc-formula-attach");
    unionRow.appendChild(attachArea);

    const sysRow = el("div", "vc-pop-row");
    const sysCid = checkRow("get_cid()", formula !== null && formula.kind === "union" && formula.sys.cid, "union 含系统字段 cid");
    const sysLocation = checkRow("get_location()", formula !== null && formula.kind === "union" && formula.sys.location, "union 含系统字段 location");
    const sysChannel = checkRow("get_channel()", formula !== null && formula.kind === "union" && formula.sys.channel, "union 含系统字段 channel");
    sysRow.append(sysCid.label, sysLocation.label, sysChannel.label);

    const buffsPanel = el("div", "vc-pop-formula-buffs");
    const buffsBaseRow = el("div", "vc-pop-row");
    const buffsBase = createInput({ el, placeholder: "origin", ariaLabel: "get_buffs 基础值路径" });
    buffsBase.classList.add("vc-formula-buffs-base");
    buffsBase.value = formula !== null && formula.kind === "get_buffs" && formula.base !== "" ? formula.base : "origin";
    buffsBaseRow.appendChild(buffsBase);

    const buffsSourcesRow = el("div", "vc-pop-row");
    const buffsSources = createInput({
      el,
      type: "textarea",
      rows: 3,
      placeholder: "扫描来源路径（每行一条，如 equipments.head[*].effects）",
      ariaLabel: "get_buffs 扫描来源（每行一条）",
    });
    buffsSources.classList.add("vc-formula-buffs-sources");
    if (formula !== null && formula.kind === "get_buffs") {
      buffsSources.value = formula.sources
        .map((source) => (typeof source === "string" ? source : JSON.stringify(source)))
        .join("\n");
    }
    buffsSourcesRow.appendChild(buffsSources);

    const buffsPatternRow = el("div", "vc-pop-row");
    const buffsPattern = createInput({ el, placeholder: "buff", ariaLabel: "get_buffs 规则名" });
    buffsPattern.classList.add("vc-formula-buffs-pattern");
    buffsPattern.value = formula !== null && formula.kind === "get_buffs" ? formula.pattern : "buff";
    buffsPatternRow.appendChild(buffsPattern);

    const buffsTargetRow = el("div", "vc-pop-row");
    const buffsTarget = createInput({ el, placeholder: "留空 = 自动取字典键名", ariaLabel: "get_buffs 目标属性" });
    buffsTarget.classList.add("vc-formula-buffs-target");
    buffsTarget.value = formula !== null && formula.kind === "get_buffs" ? (formula.target ?? "") : "";
    buffsTargetRow.appendChild(buffsTarget);

    buffsPanel.append(
      el("div", "vc-pop-note", "sources 每行一条属主根路径；结构化来源可写 JSON 对象（保留 group / groupBy / groupPrefix）。"),
      buffsBaseRow,
      buffsSourcesRow,
      buffsPatternRow,
      buffsTargetRow,
    );

    const applyBtn = createButton({
      el,
      label: "应用公式",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        guard(err, () => {
          let spec = null;
          if (modeSelect.value === "expr") {
            const binds = {};
            for (const line of String(bindsArea.value ?? "").split("\n")) {
              const text = line.trim();
              if (text === "") continue;
              const eq = text.indexOf("=");
              if (eq <= 0) throw new Error(`binds 行须为 标识符=路径：「${text}」`);
              binds[text.slice(0, eq).trim()] = text.slice(eq + 1).trim();
            }
            spec = { expr: String(exprInput.value ?? "").trim(), binds };
          } else if (modeSelect.value === "union") {
            const terms = [
              { attach: String(attachArea.value ?? "").split("\n").map((item) => item.trim()).filter((item) => item !== "") },
            ];
            if (sysCid.box.checked) terms.push({ sys: "cid" });
            if (sysLocation.box.checked) terms.push({ sys: "location" });
            if (sysChannel.box.checked) terms.push({ sys: "channel" });
            spec = { op: "union", terms };
          } else if (modeSelect.value === "get_buffs") {
            const sources = [];
            for (const line of String(buffsSources.value ?? "").split("\n")) {
              const text = line.trim();
              if (text === "") continue;
              if (text.startsWith("{")) {
                let parsed = null;
                try {
                  parsed = JSON.parse(text);
                } catch {
                  throw new Error(`sources 行 JSON 解析失败：「${text}」`);
                }
                if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
                  throw new Error(`sources JSON 行须为对象：「${text}」`);
                }
                sources.push(parsed);
              } else {
                sources.push(text);
              }
            }
            const base = String(buffsBase.value ?? "").trim();
            const pattern = String(buffsPattern.value ?? "").trim();
            const target = String(buffsTarget.value ?? "").trim();
            spec = {
              op: "get_buffs",
              base,
              sources,
              ...(pattern ? { pattern } : {}),
              ...(target ? { target } : {}),
            };
          }
          model.setFormula(node.id, spec);
        });
      },
    });
    applyBtn.classList.add("vc-formula-submit");

    function paint() {
      const mode = String(modeSelect.value ?? "none");
      exprRow.hidden = mode !== "expr";
      bindsRow.hidden = mode !== "expr";
      unionRow.hidden = mode !== "union";
      sysRow.hidden = mode !== "union";
      buffsPanel.hidden = mode !== "get_buffs";
    }
    paint();

    sec.append(exprRow, bindsRow, unionRow, sysRow, buffsPanel, applyBtn, err);
    return sec;
  }

  /** 区块 3：TAG 附加（条目胶囊 + 行内添加；数组与字典均整型挂载）。 */
  function renderTagsSection(node) {
    const sec = section("TAG 附加");
    if (!node.canAttachTags) {
      if (node.view === "types") {
        sec.appendChild(el("div", "vc-pop-note", "类型库视图不支持 TAG 附加：TAG 只挂在世界变量 / 角色模板的声明节点上。"));
      } else {
        sec.appendChild(
          el("div", "vc-pop-note", "内联数组 / 内联字典元素内部的节点不支持 TAG 附加：请在该数组 / 字典节点本身整型挂载（扇出到元素结构全部末端）。"),
        );
      }
      return sec;
    }

    const err = errorRow();
    const list = el("div", "vc-pop-tags");
    if (node.tags.length === 0) list.appendChild(el("span", "muted", "（未附加 TAG）"));
    node.tags.forEach((entry, index) => {
      const chip = el("span", "vc-node-tag");
      chip.appendChild(el("span", "vc-node-tag-name", entryLabel(entry)));
      chip.appendChild(el("span", "vc-node-tag-level", `Lv${entry.level}`));
      const remove = el("button", "vc-tag-remove", "×");
      remove.type = "button";
      remove.title = "移除该 TAG";
      remove.setAttribute("aria-label", `移除 ${entryLabel(entry)}`);
      remove.onclick = () => {
        guard(err, () => model.setNodeTags(node.id, node.tags.filter((_, index2) => index2 !== index)));
      };
      chip.appendChild(remove);
      list.appendChild(chip);
    });
    sec.appendChild(list);

    if (node.hasLegacyChildren) {
      sec.appendChild(el("div", "vc-pop-note", "该节点存在 children 旧形态附加（本编辑器只读呈现，整型挂载被拒）。"));
      return sec;
    }

    const row = el("div", "vc-pop-row vc-tag-add");
    const nameInput = createInput({ el, placeholder: "TAG 名", ariaLabel: "TAG 名" });
    nameInput.classList.add("vc-tag-name");
    nameInput.setAttribute("list", datalistId);
    const kindSelect = createSelect({
      el,
      options: [
        { value: "name", label: "标签名称" },
        { value: "cid", label: "cid 类别（按属主分发）" },
      ],
      value: "name",
      ariaLabel: "附加条目类别",
      onChange: () => {
        nameInput.disabled = kindSelect.value !== "name";
      },
    });
    kindSelect.classList.add("vc-tag-kind");
    const levelSelect = createSelect({ el, options: TAG_LEVEL_OPTIONS, value: "1", ariaLabel: "TAG 等级（1-7）" });
    levelSelect.classList.add("vc-tag-level");
    const addBtn = createButton({
      el,
      label: "添加 TAG",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        guard(err, () => {
          const level = Number(levelSelect.value);
          if (!Number.isInteger(level) || level < 1 || level > 7) throw new Error("TAG 等级须为 1-7 的整数");
          if (kindSelect.value === "cid") {
            model.setNodeTags(node.id, [...node.tags, { category: "cid", level }]);
            return;
          }
          const name = String(nameInput.value ?? "").trim();
          if (name === "") throw new Error("TAG 名不能为空");
          model.setNodeTags(node.id, [...node.tags, { name, level }]);
        });
      },
    });
    addBtn.classList.add("vc-tag-submit");
    row.append(kindSelect, nameInput, levelSelect, addBtn);
    sec.append(row, err);
    return sec;
  }

  /** 区块 2c：类型库根的新建类型（命名 + 空结构体）。 */
  function renderNewTypeSection() {
    const sec = section("新建类型");
    const err = errorRow();
    const row = el("div", "vc-pop-row");
    const input = createInput({ el, placeholder: "类型名", ariaLabel: "新类型名" });
    input.classList.add("vc-newtype-name");
    addNameInput = input;
    const btn = createButton({
      el,
      label: "新建类型",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        guard(err, () => {
          const nextId = model.addType(String(input.value ?? "").trim());
          popoverMode = "edit";
          popoverNodeId = nextId;
          render();
        });
      },
    });
    btn.classList.add("vc-newtype-submit");
    row.append(input, btn);
    sec.append(row, err);
    return sec;
  }

  /** 结构指纹：模式 / 选中节点 / 视图 / 子节点数 / TAG 数 / 公式文本 / 字典键表变化才重建浮层。 */
  function popoverSignature(node) {
    return [
      popoverMode,
      node.view,
      node.id,
      node.kind,
      node.nodeTone,
      node.typeLabel,
      node.totalChildrenCount,
      node.tags.length,
      node.formulaText,
      node.hasLegacyChildren ? 1 : 0,
      node.canAttachTags ? 1 : 0,
      node.canAddChild ? 1 : 0,
      node.canRename ? 1 : 0,
      node.canChangeType ? 1 : 0,
      node.canDelete ? 1 : 0,
      node.canToggleArrayCategory ? 1 : 0,
      node.arrayCategory ? 1 : 0,
      node.arrayMaxItems === null ? "" : String(node.arrayMaxItems),
      node.arrayOverflow ?? "",
      node.jumpType ?? "",
      Array.isArray(node.mapKeys) ? node.mapKeys.join(",") : "",
      model.listTypeNames().join(","),
    ].join("|");
  }

  /** 浮层锚定节点：存储的 id 不在图谱里时跟随选中节点（重命名 / 新增后 id 已变）。 */
  function popoverTarget(graph) {
    if (!popoverOpen) return null;
    if (popoverNodeId !== null) {
      const hit = graph.nodeMap.get(popoverNodeId);
      if (hit !== undefined) return hit;
    }
    const selected = graph.selectedId === null ? null : graph.nodeMap.get(graph.selectedId) ?? null;
    if (selected === null) return null;
    popoverNodeId = selected.id;
    return selected;
  }

  function renderPopover(graph) {
    if (!popoverOpen) return;
    const node = popoverTarget(graph);
    if (node === null) {
      closePopover();
      return;
    }
    const sig = popoverSignature(node);
    if (sig === popoverSig && popoverEl.hidden === false) {
      // 结构未变：只跟随节点几何（重排 / 拖动后浮层仍贴着目标节点）
      popoverBox = { x: node.x, y: node.y, width: node.width, height: node.height };
      positionPopover(graph.viewport);
      return;
    }
    popoverSig = sig;
    popoverBox = { x: node.x, y: node.y, width: node.width, height: node.height };
    addNameInput = null;
    popoverEl.textContent = "";

    const isAddMode = popoverMode === "add" && (node.canAddChild || node.canAddType);
    popoverEl.setAttribute("data-popover-mode", isAddMode ? "add" : "edit");

    const head = el("div", "vc-popover-head");
    const headMain = el("div", "vc-popover-title");
    headMain.appendChild(crumbOf(node, graph));
    const meta = el("div", "vc-popover-meta");
    if (isAddMode) {
      meta.appendChild(el("span", "vc-node-badge", node.canAddType ? "新建自定义类型" : "添加子节点"));
    } else {
      meta.appendChild(el("span", `vc-node-type vc-node-type--${node.nodeTone}`, node.typeLabel));
      if (node.system) meta.appendChild(el("span", "vc-node-badge", "系统"));
      if (node.derived) meta.appendChild(el("span", "vc-node-badge", "从动"));
    }
    headMain.appendChild(meta);
    const closeBtn = el("button", "vc-popover-close", "×");
    closeBtn.type = "button";
    closeBtn.title = "关闭（Esc）";
    closeBtn.setAttribute("aria-label", "关闭节点编辑器");
    closeBtn.onclick = () => closePopover();
    head.append(headMain, closeBtn);
    popoverEl.appendChild(head);

    if (isAddMode) {
      if (node.canAddType) popoverEl.appendChild(renderNewTypeSection());
      if (node.canAddChild) popoverEl.appendChild(renderAddSection(node));
    } else {
      popoverEl.appendChild(renderIdentitySection(node));
      if (node.canEditArrayOptions) popoverEl.appendChild(renderCapacitySection(node));
      if (node.kind === "declTerminal" || node.kind === "typeDeclTerminal") {
        popoverEl.appendChild(renderFormulaSection(node));
      }
      popoverEl.appendChild(renderTagsSection(node));
    }

    popoverEl.hidden = false;
    positionPopover(graph.viewport);
  }

  // -------------------------------------------------------------------------
  // 整体渲染
  // -------------------------------------------------------------------------

  function syncToolbar(graph) {
    segmented.setValue(graph.view, { silent: true });
    zoomLabel.textContent = `${Math.round(graph.viewport.zoom * 100)}%`;
    dirtyBadge.hidden = graph.dirty !== true;
    if (systemSwitch.isChecked() !== graph.showSystem) systemSwitch.setChecked(graph.showSystem, { silent: true });
  }

  /** 视口变换落地：只改变换层、百分比标签与浮层定位（平移/缩放期不重建节点 DOM）。 */
  function paintViewport(vp) {
    viewportEl.style.transform = `translate(${vp.panX}px, ${vp.panY}px) scale(${vp.zoom})`;
    zoomLabel.textContent = `${Math.round(vp.zoom * 100)}%`;
    positionPopover(vp);
  }

  function renderCanvas(graph) {
    paintViewport(graph.viewport);
    edgesRoot.setAttribute("width", String(Math.max(1, Math.ceil(graph.bounds.maxX + 480))));
    edgesRoot.setAttribute("height", String(Math.max(1, Math.ceil(graph.bounds.maxY + 480))));
    edgesRoot.textContent = "";
    for (const edge of graph.edges) edgesRoot.appendChild(edgeNode(edge));
    nodesRoot.textContent = "";
    for (const node of graph.nodes) nodesRoot.appendChild(nodeCard(node, graph));
  }

  function render() {
    const graph = model.buildGraph();
    syncToolbar(graph);
    renderCanvas(graph);
    renderPopover(graph);
    if (pendingAddFocus) {
      pendingAddFocus = false;
      const target = addNameInput;
      try {
        target?.focus?.();
        target?.scrollIntoView?.({ block: "nearest" });
      } catch {
        /* 极简 DOM 桩无 focus / scrollIntoView：忽略 */
      }
    }
  }

  // -------------------------------------------------------------------------
  // 保存
  // -------------------------------------------------------------------------

  function conflictFeedback(message, reload) {
    const action = typeof reload === "function" ? reload : onReload;
    setFeedback({
      tone: "error",
      text: message,
      ...(typeof action === "function" ? { actionLabel: "重新加载", onAction: () => action() } : {}),
    });
  }

  async function runSave() {
    if (typeof onSave !== "function") return;
    if (saveBtn !== null) saveBtn.disabled = true;
    try {
      const result = await onSave();
      if (result !== null && typeof result === "object" && result.ok === false) {
        if (result.conflict === true) {
          conflictFeedback(
            typeof result.error === "string" && result.error !== "" ? result.error : "保存冲突（409）：请重新加载后再编辑。",
            result.onReload,
          );
        } else {
          setFeedback({ tone: "error", text: typeof result.error === "string" && result.error !== "" ? result.error : "保存失败" });
        }
        return;
      }
      model.markClean();
      setFeedback({ tone: "success", text: typeof result?.note === "string" && result.note !== "" ? result.note : "变量结构已保存" });
      render();
    } catch (err) {
      const code = err?.code;
      const status = err?.status;
      if (code === "REVISION_CONFLICT" || status === 409) {
        conflictFeedback(`保存失败：${err?.message ?? String(err)}`);
      } else {
        setFeedback({ tone: "error", text: `保存失败：${err?.message ?? String(err)}` });
      }
    } finally {
      if (saveBtn !== null) saveBtn.disabled = false;
    }
  }

  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------

  const unsubscribe = model.subscribe(() => render());

  function dispose() {
    unsubscribe();
    if (dragHandlers !== null) {
      unlistenDrag(dragHandlers);
      dragHandlers = null;
    }
    nodeDrag = null;
    panDrag = null;
    keyScope.removeEventListener?.("keydown", onKeyDown);
    stage.removeEventListener?.("pointerdown", startPan);
    stage.removeEventListener?.("mousedown", startPan);
    stage.removeEventListener?.("wheel", onWheel);
  }

  render();
  fitView();

  return { root, render, fitView, focusNode, setFeedback, dispose };
}
