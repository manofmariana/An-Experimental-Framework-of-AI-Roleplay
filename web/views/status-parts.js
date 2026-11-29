/**
 * 状态栏内置部件库（框架区 DOM 工厂）：status-model 产出的 PartView → DOM。
 *
 * 部件类别封闭（menu / card / progress / text）：新部件属于框架开发，模板只是无脚本
 * JSON，不提供表达式/HTML 能力。全部文本经 textContent 写入，不拼接 HTML。
 *
 * denied 只在拟真模式由模型层标在部件/末端上：部件根按 path 模糊，点击揭示（揭示
 * 状态由宿主 view 的 Set 记忆）；menu 的模糊在子节点卡片上，根不做整体模糊。
 * missing 部件显示占位文案。
 *
 * 只接注入的 el / renderNode，import 期零副作用，不暴露命令端口。
 */

/** 缺路径占位文案（与模型层同口径；模型层通常已带 display）。 */
const MISSING_TEXT = "（无此变量）";

/** 部件类别 → 根 class（text 用段落语义，其余为块）。 */
const CLASS_BY_KIND = {
  menu: "status-part status-part-menu",
  card: "status-part status-card",
  progress: "status-part status-progress",
  text: "status-part status-text",
};

/** 占位文案：优先模型层给的中文占位，缺失时用本地兜底。 */
function missingText(part) {
  return typeof part.display === "string" ? part.display : MISSING_TEXT;
}

/** 进度百分比：min/max 缺省 0/100，结果钳在 0-100；非法范围按 0。 */
function progressPercent(part) {
  const min = Number.isFinite(part.min) ? part.min : 0;
  const max = Number.isFinite(part.max) ? part.max : 100;
  const value = Number.isFinite(part.value) ? part.value : 0;
  if (!(max > min)) return 0;
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
}

/** 进度数值文本（非有限数按 0）。 */
function progressText(part) {
  return String(Number.isFinite(part.value) ? part.value : 0);
}

/**
 * 部件根 denied 揭示：点击切换宿主 revealed Set 并同步根 class。
 * menu 不走这里（子节点卡片各自揭示，避免整块树模糊）。
 */
function attachReveal(root, part, ctx) {
  if (!part.denied || part.part === "menu" || typeof part.path !== "string") return;
  root.classList.add("status-denied");
  root.title = "点击揭示";
  if (ctx.revealed instanceof Set && ctx.revealed.has(part.path)) {
    root.classList.add("status-revealed");
  }
  root.onclick = () => {
    let next;
    if (typeof ctx.onToggleReveal === "function") {
      next = ctx.onToggleReveal(part.path);
    } else if (ctx.revealed instanceof Set) {
      next = !ctx.revealed.has(part.path);
      if (next) ctx.revealed.add(part.path);
      else ctx.revealed.delete(part.path);
    } else {
      next = false;
    }
    root.classList.toggle("status-revealed", next === true);
  };
}

/**
 * 渲染单个部件。
 * @param {object} part PartView（status-model.buildTemplateZones 产物）
 * @param {{el: (tag: string, className?: string | null, text?: string) => any,
 *          renderNode: (node: object, depth: number) => any,
 *          revealed: Set<string>, onToggleReveal: (path: string) => boolean}} ctx
 * @returns {any} 部件根节点
 */
export function renderPart(part, ctx) {
  const view = part ?? {};
  const kind = typeof view.part === "string" && CLASS_BY_KIND[view.part] ? view.part : "text";
  const root = ctx.el(kind === "text" ? "p" : "div", CLASS_BY_KIND[kind]);
  if (view.missing) root.classList.add("status-missing");

  if (kind === "menu") {
    if (view.node === undefined || view.node === null) {
      root.textContent = missingText(view);
    } else {
      root.appendChild(ctx.renderNode(view.node, 0));
    }
    return root;
  }

  if (kind === "card") {
    const key = ctx.el("span", "status-key", view.label ?? "");
    const value = ctx.el("span", "status-value", view.missing ? missingText(view) : (view.display ?? ""));
    root.append(key, value);
    attachReveal(root, view, ctx);
    return root;
  }

  if (kind === "progress") {
    const label = ctx.el("span", "status-key", view.label ?? "");
    if (view.missing) {
      root.append(label, ctx.el("span", "status-value status-missing", missingText(view)));
      return root;
    }
    const bar = ctx.el("div", "status-progress-bar");
    const fill = ctx.el("div", "status-progress-fill");
    fill.style.width = `${progressPercent(view)}%`;
    bar.appendChild(fill);
    root.append(label, bar, ctx.el("span", "status-value", progressText(view)));
    attachReveal(root, view, ctx);
    return root;
  }

  // text：字面量原样，bind 形态用模型层格式化后的文本
  root.textContent = view.missing
    ? missingText(view)
    : typeof view.text === "string"
      ? view.text
      : (view.display ?? "");
  attachReveal(root, view, ctx);
  return root;
}
