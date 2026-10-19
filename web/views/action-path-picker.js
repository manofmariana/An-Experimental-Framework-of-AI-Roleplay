/**
 * 动作路径选择器 DOM 层（el 注入，import 期零副作用）。
 *
 * 一个「选择路径」钮 → 贴钮弹出级联 dropdown（复用占位符引用菜单的 .ph-menu 交互）：
 * 世界/角色 → 容器逐级展开 → 选中末端把完整路径写入目标（由调用方 onPick 决定落点）；
 * 数组层不展开声明下标，改为手输数字行（动作禁止 [*] 通配），确认后展开元素结构。
 * 列外点击 / Esc 关闭；同一实例只保留一个 dropdown（再次打开先关旧的）。
 *
 * 不持有页面级状态：菜单树由 getMenu 现取（编辑器在模板取数完成后注入），
 * 目标写入由 open(anchor, onPick) 的回调完成。
 */
import { actionPathOf, expandActionArray } from "./action-path-menu.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {() => Array<object>|null} deps.getMenu 现取选择树（null = 路径树不可用）
 */
export function createActionPathPicker({ el, getMenu }) {
  let cleanupCurrent = null;

  /** 关闭当前 dropdown（幂等）。 */
  function close() {
    const cleanup = cleanupCurrent;
    cleanupCurrent = null;
    if (cleanup !== null) cleanup();
  }

  function open(anchor, onPick) {
    close();
    const menu = el("div", "ph-menu");
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${Math.max(0, Math.min(rect.left, window.innerWidth - 760))}px`;

    const trimTo = (depth) => {
      while (menu.children.length > depth) menu.lastElementChild.remove();
    };
    const markActive = (btn) => {
      for (const b of btn.parentElement.querySelectorAll(".ph-menu-item.active")) b.classList.remove("active");
      btn.classList.add("active");
    };
    const choose = (path) => {
      // 先关再写入：避免写入过程触发输入事件时 dropdown 仍挂在 document 上
      close();
      onPick(path);
    };
    const itemButton = (item, depth) => {
      if (item.kind === "endpoint") {
        const b = el("button", "ph-menu-item ph-menu-leaf", item.label);
        b.type = "button";
        b.title = item.path;
        b.onclick = () => {
          const path = actionPathOf(item);
          if (path !== null) choose(path);
        };
        return b;
      }
      const b = el("button", "ph-menu-item", `${item.label} ▸`);
      b.type = "button";
      b.onclick = () => {
        markActive(b);
        if (item.kind === "branch") renderColumn(item.children, depth + 1);
        else renderArrayColumn(item, depth + 1, undefined);
      };
      return b;
    };
    const renderColumn = (items, depth) => {
      trimTo(depth);
      const col = el("div", "ph-menu-col");
      if (items.length === 0) col.appendChild(el("div", "ph-menu-hint", "（无 number 末端）"));
      for (const item of items) col.appendChild(itemButton(item, depth));
      menu.appendChild(col);
    };
    /** 数组层：声明层不展开下标；手输数字后展开元素结构（通配与非法值就地报错）。 */
    const renderArrayColumn = (node, depth, segment) => {
      trimTo(depth);
      const col = el("div", "ph-menu-col");
      const hint = el("div", "ph-menu-hint", "动作路径需具体下标，请手输数字");
      const form = el("div", "ph-menu-axis");
      const input = document.createElement("input");
      input.type = "text";
      input.value = segment ?? "";
      input.placeholder = "数字下标（如 0）";
      const ok = el("button", "act", "确定");
      ok.type = "button";
      const apply = () => {
        const value = input.value.trim();
        if (!/^\d+$/.test(value)) {
          input.classList.add("ph-axis-bad");
          hint.textContent = "动作路径需具体数字下标（不支持 [*]）";
          return;
        }
        renderArrayColumn(node, depth, value);
      };
      ok.onclick = apply;
      input.onkeydown = (event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          apply();
        }
      };
      form.append(input, ok);
      col.append(hint, form);
      if (segment !== undefined) {
        let children = [];
        try {
          children = expandActionArray(node, segment);
        } catch (err) {
          hint.textContent = err.message;
        }
        if (children.length === 0) {
          col.appendChild(el("div", "ph-menu-hint", "（该元素下没有 number 末端）"));
        }
        for (const child of children) col.appendChild(itemButton(child, depth));
      }
      menu.appendChild(col);
    };

    const tree = typeof getMenu === "function" ? getMenu() : null;
    if (!Array.isArray(tree) || tree.length === 0) {
      menu.appendChild(el("div", "ph-menu-hint", "（路径树不可用：请在输入框手输完整路径）"));
    } else {
      renderColumn(tree, 0);
    }

    const onDocDown = (event) => {
      if (!menu.contains(event.target)) close();
    };
    const onKey = (event) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onKey, true);
    cleanupCurrent = () => {
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onKey, true);
      menu.remove();
    };
  }

  return { open, close };
}
