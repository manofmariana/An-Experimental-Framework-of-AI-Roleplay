/**
 * 游玩页升级加点 modal：把 GET /api/progression 的玩家视图渲染成逐属性点数输入，
 * 合计校验（0 < 总额 ≤ pending）后回调 onConfirm(allocations)。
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
      `可分配点数：${data.pending}（等级 ${data.level.current}，已兑现 ${data.level.upgraded}；1 点 = +${data.perPoint} origin）`,
    ),
  );

  const rows = el("div", "upgrade-rows");
  const entries = [];
  for (const attr of data.attributes) {
    const row = el("div", "upgrade-row");
    row.appendChild(el("span", "upgrade-name", attr.target));
    const detail = [`origin ${attr.origin}`];
    if (attr.max !== undefined) detail.push(`上限 ${attr.max}`);
    if (attr.current !== undefined) detail.push(`当前 ${attr.current}`);
    row.appendChild(el("span", "muted", detail.join(" / ")));
    const input = el("input", "upgrade-input");
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.value = "0";
    row.appendChild(input);
    entries.push({ attr, input });
    rows.appendChild(row);
  }
  if (entries.length === 0) rows.appendChild(el("div", "muted", "本世界包没有可加点属性"));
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
    totalLine.textContent = `已分配 ${used} 点，剩余 ${data.pending - used}`;
    errorLine.textContent = used > data.pending ? "超出可分配点数" : "";
    confirm.disabled = used <= 0 || used > data.pending;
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
    if (allocations.length === 0 || total() > data.pending) return;
    onConfirm(allocations);
    close();
  };

  mountModal(overlay);
  if (typeof trackModal === "function") trackModal(overlay);
}
