/**
 * 通用导航组件工厂：页签与树。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 键盘操作与禁用项跳过在工厂内完成，不依赖页面状态。
 */

/** 追加字符串 / 节点 / 节点数组：字符串作为标签文本节点包装。 */
function appendContent(parent, el, content) {
  if (content === undefined || content === null) return;
  if (Array.isArray(content)) {
    for (const item of content) appendContent(parent, el, item);
    return;
  }
  if (typeof content === "string" || typeof content === "number") {
    parent.appendChild(el("span", "of-tree-label", String(content)));
    return;
  }
  parent.appendChild(content);
}

/**
 * 页签：role=tablist，选中项 aria-selected=true 且 tabIndex=0，其余 -1。
 * 方向键 / Home / End 在非禁用项间循环并聚焦目标页签。
 *
 * @param {{el: Function, items?: Array<{id: string, label: string, disabled?: boolean}>,
 *          activeId?: string, ariaLabel?: string, onChange?: Function}} options
 * @returns {{root: any, setActive: Function, getActive: Function}}
 */
export function createTabs({ el, items = [], activeId, ariaLabel, onChange }) {
  const root = el("div", "of-tabs");
  root.setAttribute("role", "tablist");
  if (ariaLabel !== undefined) root.setAttribute("aria-label", ariaLabel);

  const buttons = new Map();
  let active = "";

  function enabledItems() {
    return items.filter((item) => item.disabled !== true);
  }

  function paint() {
    for (const item of items) {
      const button = buttons.get(item.id);
      if (!button) continue;
      const selected = item.id === active;
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
      button.classList.toggle("is-active", selected);
    }
  }

  function setActive(id, options) {
    const item = items.find((candidate) => candidate.id === id);
    if (!item || item.disabled === true) return;
    active = id;
    paint();
    const silent = options !== undefined && options !== null && options.silent === true;
    if (!silent && typeof onChange === "function") onChange(id);
  }

  function onKeydown(event) {
    const key = event?.key;
    const list = enabledItems();
    if (list.length === 0) return;
    const index = list.findIndex((item) => item.id === active);
    let nextIndex;
    if (key === "ArrowRight") {
      nextIndex = index < 0 ? 0 : (index + 1) % list.length;
    } else if (key === "ArrowLeft") {
      nextIndex = index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length;
    } else if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = list.length - 1;
    } else {
      return;
    }

    event.preventDefault?.();
    const target = list[nextIndex];
    if (!target) return;
    setActive(target.id);
    buttons.get(target.id)?.focus?.();
  }

  for (const item of items) {
    const button = el("button", "of-tab", item.label);
    button.type = "button";
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", "false");
    button.tabIndex = -1;
    if (item.disabled === true) button.disabled = true;
    button.onclick = () => {
      if (item.disabled === true) return;
      setActive(item.id);
    };
    button.onkeydown = onKeydown;
    buttons.set(item.id, button);
    root.appendChild(button);
  }

  const preferred = items.find((item) => item.id === activeId && item.disabled !== true);
  const fallback = items.find((item) => item.disabled !== true);
  active = preferred ? preferred.id : (fallback ? fallback.id : "");
  paint();

  return {
    root,
    setActive,
    getActive() {
      return active;
    },
  };
}

/**
 * 树：层级节点渲染、展开/折叠记忆、点击与键盘切换。
 * 有子节点的行带 aria-expanded 与折叠按钮；render 重渲保留已展开集合。
 *
 * @param {{el: Function, nodes?: Array<object>, defaultExpanded?: string[],
 *          renderNode?: Function, onToggle?: Function}} options
 * @returns {{root: any, render: Function, setExpanded: Function, isExpanded: Function}}
 */
export function createTree({
  el,
  nodes = [],
  defaultExpanded = [],
  renderNode,
  onToggle,
}) {
  const root = el("div", "of-tree");
  root.setAttribute("role", "tree");

  const expanded = new Set(Array.isArray(defaultExpanded) ? defaultExpanded : []);
  const registry = new Map();

  function childNodesOf(node) {
    return Array.isArray(node.children) ? node.children : [];
  }

  function syncNode(id) {
    const record = registry.get(id);
    if (!record) return;
    const open = expanded.has(id);
    if (record.hasChildren) record.row.setAttribute("aria-expanded", open ? "true" : "false");
    if (record.childrenEl) record.childrenEl.hidden = !open;
    if (record.toggle) {
      record.toggle.textContent = open ? "▾" : "▸";
      record.toggle.setAttribute("aria-label", open ? "收起" : "展开");
    }
  }

  function toggleNode(id) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    syncNode(id);
    const record = registry.get(id);
    if (record && typeof onToggle === "function") onToggle(id, expanded.has(id), record.node);
  }

  function buildNode(node, depth) {
    const nodeEl = el("div", "of-tree-node");
    const row = el("div", "of-tree-row");
    row.setAttribute("role", "treeitem");
    row.tabIndex = 0;

    const children = childNodesOf(node);
    const hasChildren = children.length > 0;
    let toggle = null;

    if (hasChildren) {
      toggle = el("button", "of-tree-toggle");
      toggle.type = "button";
      toggle.setAttribute("aria-label", expanded.has(node.id) ? "收起" : "展开");
      toggle.textContent = expanded.has(node.id) ? "▾" : "▸";
      toggle.onclick = (event) => {
        event?.stopPropagation?.();
        toggleNode(node.id);
      };
      row.setAttribute("aria-expanded", expanded.has(node.id) ? "true" : "false");
      row.appendChild(toggle);
    } else {
      row.appendChild(el("span", "of-tree-spacer"));
    }

    if (typeof renderNode === "function") {
      appendContent(row, el, renderNode(node, depth));
    } else {
      row.appendChild(el("span", "of-tree-label", node.label));
    }

    row.onclick = () => {
      if (hasChildren) toggleNode(node.id);
    };
    row.onkeydown = (event) => {
      const key = event?.key;
      if (!hasChildren) return;
      if (key === "Enter" || key === " " || key === "Space" || key === "Spacebar") {
        event.preventDefault?.();
        toggleNode(node.id);
      } else if (key === "ArrowRight") {
        event.preventDefault?.();
        if (!expanded.has(node.id)) {
          expanded.add(node.id);
          syncNode(node.id);
          if (typeof onToggle === "function") onToggle(node.id, true, node);
        }
      } else if (key === "ArrowLeft") {
        event.preventDefault?.();
        if (expanded.has(node.id)) {
          expanded.delete(node.id);
          syncNode(node.id);
          if (typeof onToggle === "function") onToggle(node.id, false, node);
        }
      }
    };

    nodeEl.appendChild(row);
    let childrenEl = null;
    if (hasChildren) {
      childrenEl = el("div", "of-tree-children");
      childrenEl.hidden = !expanded.has(node.id);
      for (const child of children) childrenEl.appendChild(buildNode(child, depth + 1));
      nodeEl.appendChild(childrenEl);
    }

    registry.set(node.id, { node, row, childrenEl, toggle, hasChildren });
    return nodeEl;
  }

  function render(nextNodes) {
    registry.clear();
    root.textContent = "";
    const list = Array.isArray(nextNodes) ? nextNodes : [];
    for (const node of list) root.appendChild(buildNode(node, 0));
  }

  function setExpanded(id, open) {
    const next = open === true;
    if (next === expanded.has(id)) return;
    if (next) expanded.add(id);
    else expanded.delete(id);
    syncNode(id);
    const record = registry.get(id);
    if (record && typeof onToggle === "function") onToggle(id, next, record.node);
  }

  render(nodes);

  return {
    root,
    render,
    setExpanded,
    isExpanded(id) {
      return expanded.has(id);
    },
  };
}
