/**
 * 游玩页升级加点 modal：把玩家角色的升级投影（加点目标表 + 可分配点数 + 等级）渲染成逐属性点数输入，
 * 合计校验（0 < 总额 ≤ bonus）后回调 onConfirm(allocations)。
 *
 * 每行 = 目标 label + 服务端格式化好的加点模式 modeText + 实例现值 + 可选详情；enabled=false
 * 的行禁用输入、挂 locked 类并给出锁定原因，且不参与合计。
 *
 * 弹窗骨架由通用 modal 组件构建（role=dialog / 关闭钮 / Escape / Tab 焦点陷阱 / 焦点恢复），
 * 根盒补升级面板语义类；关闭收敛到单一入口，会话切换（trackModal 登记的 close）与面板内
 * 取消/确认走同一条路径，保证遮罩、键盘监听与注册表一致摘除。
 *
 * 面板不发送命令：编排层把 upgrade marker 并入下一次玩家输入（与动作面板同一模式）。
 * DOM 经注入 el / mountModal / trackModal，import 期零副作用。
 */
import { createModal } from "../ui/index.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {object} deps.data 升级投影（bonus / level / attributes；其余字段不参与渲染）
 * @param {(overlay: any) => void} [deps.mountModal] 挂载入口（缺省 document.body）
 * @param {(overlay: any) => (() => void)|void} [deps.trackModal] 会话 modal 注册（返回 close）
 * @param {(allocations: {target: string, points: number}[]) => void} deps.onConfirm 确认加点回调
 * @returns {{overlay: any, close: () => void}} 弹窗句柄
 */
export function openUpgradePanel({ el, data, mountModal, trackModal, onConfirm }) {
  const summary = el(
    "div",
    "upgrade-summary muted",
    `可分配点数：${data.bonus}（等级 ${data.level.current}，已兑现 ${data.level.upgraded}）`,
  );

  const rows = el("div", "upgrade-rows");
  const entries = [];
  const attributes = data.attributes ?? [];
  for (const attr of attributes) {
    const locked = attr.enabled === false;
    const row = el("div", locked ? "upgrade-row locked" : "upgrade-row");
    // 名字与后续信息分属独立 span，并各自带分隔符，避免渲染时粘连（如「HPorigin」）
    row.appendChild(el("span", "upgrade-name", attr.label ?? attr.target));
    if (attr.modeText) row.appendChild(el("span", "upgrade-mode", ` · ${attr.modeText}`));
    row.appendChild(
      el("span", "upgrade-value", ` · 现值：${attr.value === null ? "未初始化" : attr.value}`),
    );
    if (attr.detail) row.appendChild(el("span", "muted", ` · ${attr.detail}`));
    if (locked) {
      row.appendChild(el("span", "muted", ` · 未解锁：${attr.lockedReason ?? "条件未满足"}`));
    }
    const input = el("input", "upgrade-input");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.value = "0";
    input.disabled = locked;
    row.appendChild(input);
    if (!locked) entries.push({ attr, input });
    rows.appendChild(row);
  }
  // 无属性与全部被锁是两种不同情况；确认按钮在两种情况下都因合计为 0 保持 disabled
  if (entries.length === 0) {
    if (attributes.length === 0) {
      rows.appendChild(el("div", "muted", "本世界包没有可加点属性"));
    } else {
      const reasons = [
        ...new Set(attributes.map((attr) => attr.lockedReason || "条件未满足")),
      ];
      rows.appendChild(el("div", "muted", `可加点属性全部未解锁：${reasons.join("；")}`));
    }
  }

  const totalLine = el("div", "muted", "已分配 0 点");
  const errorLine = el("div", "line-error");
  const cancel = el("button", "act of-btn of-btn--secondary", "取消");
  cancel.type = "button";
  const confirm = el("button", "act of-btn of-btn--primary", "确认加点");
  confirm.type = "button";
  confirm.disabled = true;

  /** 会话 modal 注册返回的注销入口（关闭时调用；构造期先占位，close 发生在构造之后）。 */
  let tracked = null;

  const modal = createModal({
    el,
    title: "升级加点",
    body: [summary, rows, totalLine, errorLine],
    footer: [cancel, confirm],
    size: "md",
    onClose: () => {
      if (typeof tracked === "function") tracked();
    },
  });
  modal.box.classList?.add?.("upgrade-panel");

  let closed = false;

  /** 唯一关闭入口：摘遮罩并移除文档级键盘监听，再经 onClose 注销会话注册。 */
  function close() {
    if (closed) return;
    closed = true;
    modal.close();
  }

  // trackModal 登记的是 overlay 的 remove 入口：任何先摘遮罩的路径（会话切换）也收敛到
  // close()，保证键盘监听与注册表一并清理，不残留。
  const overlay = modal.overlay;
  const removeOverlay = typeof overlay.remove === "function" ? overlay.remove.bind(overlay) : () => {};
  overlay.remove = () => {
    removeOverlay();
    if (!closed) {
      closed = true;
      modal.close();
    }
  };

  const pointsOf = (input) => Math.max(0, Math.floor(Number(input.value) || 0));
  const total = () => entries.reduce((sum, { input }) => sum + pointsOf(input), 0);
  const refresh = () => {
    const used = total();
    totalLine.textContent = `已分配 ${used} 点，剩余 ${data.bonus - used}`;
    errorLine.textContent = used > data.bonus ? "超出可分配点数" : "";
    confirm.disabled = used <= 0 || used > data.bonus;
  };
  for (const { input } of entries) input.oninput = refresh;

  cancel.onclick = () => close();
  confirm.onclick = () => {
    const allocations = entries
      .map(({ attr, input }) => ({ target: attr.target, points: pointsOf(input) }))
      .filter((item) => item.points > 0);
    if (allocations.length === 0 || total() > data.bonus) return;
    onConfirm(allocations);
    close();
  };

  tracked = typeof trackModal === "function" ? trackModal(overlay) : null;
  if (typeof mountModal === "function") mountModal(overlay);
  else globalThis.document?.body?.appendChild(overlay);

  return { overlay, close };
}
