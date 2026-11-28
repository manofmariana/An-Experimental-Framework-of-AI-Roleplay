/**
 * 游玩页升级加点 modal：把 GET /api/progression 的玩家视图按目标表渲染成逐属性点数输入，
 * 合计校验（0 < 总额 ≤ bonus）后回调 onConfirm(allocations)。
 *
 * 每行 = 目标 label + 服务端格式化好的加点模式 modeText + 实例现值 + 可选详情；enabled=false
 * 的行禁用输入、挂 locked 类并给出锁定原因，且不参与合计。
 *
 * 面板不发送命令：编排层把 upgrade marker 并入下一次玩家输入（与动作面板同一模式）。
 * DOM 经注入 el / mountModal / trackModal，import 期零副作用。
 */
export function openUpgradePanel({ el, data, mountModal, trackModal, onConfirm }) {
  const overlay = el("div", "modal-overlay");
  const box = el("div", "modal-box upgrade-panel");
  box.appendChild(el("h3", null, "升级加点"));
  box.appendChild(
    el(
      "div",
      "muted",
      `可分配点数：${data.bonus}（等级 ${data.level.current}，已兑现 ${data.level.upgraded}）`,
    ),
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
  box.appendChild(rows);

  const totalLine = el("div", "muted", "已分配 0 点");
  const errorLine = el("div", "line-error");
  const actions = el("div", "modal-actions");
  const cancel = el("button", "act", "取消");
  const confirm = el("button", "act", "确认加点");
  confirm.disabled = true;
  actions.append(cancel, confirm);
  box.append(totalLine, errorLine, actions);
  overlay.appendChild(box);

  const pointsOf = (input) => Math.max(0, Math.floor(Number(input.value) || 0));
  const total = () => entries.reduce((sum, { input }) => sum + pointsOf(input), 0);
  const refresh = () => {
    const used = total();
    totalLine.textContent = `已分配 ${used} 点，剩余 ${data.bonus - used}`;
    errorLine.textContent = used > data.bonus ? "超出可分配点数" : "";
    confirm.disabled = used <= 0 || used > data.bonus;
  };
  for (const { input } of entries) input.oninput = refresh;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    overlay.remove();
  };
  cancel.onclick = close;
  overlay.onclick = (event) => {
    if (event.target === overlay) close();
  };
  confirm.onclick = () => {
    const allocations = entries
      .map(({ attr, input }) => ({ target: attr.target, points: pointsOf(input) }))
      .filter((item) => item.points > 0);
    if (allocations.length === 0 || total() > data.bonus) return;
    onConfirm(allocations);
    close();
  };

  mountModal(overlay);
  if (typeof trackModal === "function") trackModal(overlay);
}
