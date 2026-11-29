/**
 * 游玩页只读侧栏：状态 / 事件两个视图（session store 投影）。
 *
 * 与对话流解耦：本视图只读 getState() 的当前权威状态并渲染文本——不注入命令通道、
 * 不发快照查询、不触碰流式槽。页签切换只换视图与文本；提交由 transition 触发页面
 * 调 render() 刷新。编辑入口（直接编辑真相层）归页面：独立按钮、LLM 在途禁用；
 * 本视图不承载编辑。
 *
 * 状态面板 timer 结构化显示（移植自 minutesToWorldTime：y 0 基、m/d 1 基，
 * 30 日/月、12 月/年历法）——只改显示层，数据源不变。
 *
 * el/getState 注入，import 期零副作用。
 */

export const SIDE_VIEWS = [
  { id: "state", label: "状态" },
  { id: "events", label: "事件" },
];

/** 绝对分钟 → 结构化世界时间（只读展示用）。 */
function minutesToWorldTime(totalMinutes) {
  let value = Math.max(0, Math.floor(totalMinutes));
  const min = value % 60;
  value = Math.floor(value / 60);
  const h = value % 24;
  value = Math.floor(value / 24);
  const y = Math.floor(value / 365);
  const dayOfYear = value % 365;
  const m = Math.min(12, Math.floor(dayOfYear / 30) + 1);
  const d = dayOfYear - (m - 1) * 30 + 1;
  return { y, m, d, h, min };
}

const pad2 = (n) => String(n).padStart(2, "0");

/** 角色 timer 显示：null 且单人组（group=0）→ 已离开待结算；其余 null → 无计时器；数值 → 结构化世界时间。 */
function formatTimerForPanel(timer, group) {
  if (timer === null || timer === undefined) return group === 0 ? "已离开待结算" : "无计时器";
  if (typeof timer !== "number") return timer;
  const t = minutesToWorldTime(timer);
  return `${t.y}年${t.m}月${t.d}日 ${pad2(t.h)}:${pad2(t.min)}`;
}

/** 角色树末端值（末端 = {value, tags} 外壳；缺键/非外壳 = undefined）。 */
function terminalValue(tree, key) {
  if (tree === null || typeof tree !== "object") return undefined;
  const node = tree[key];
  if (node === null || typeof node !== "object") return undefined;
  return Object.hasOwn(node, "value") ? node.value : undefined;
}

/** 状态面板渲染副本：角色树 timer 末端替换为结构化显示（其余字段原样 JSON）。 */
function formatStateForPanel(data) {
  const clone = JSON.parse(JSON.stringify(data ?? {}));
  for (const c of Object.values(clone.characters ?? {})) {
    const timer = terminalValue(c, "timer");
    if (timer === undefined) continue;
    const display = formatTimerForPanel(timer, terminalValue(c, "group"));
    if (c.timer !== null && typeof c.timer === "object") c.timer.value = display;
    else c.timer = display;
  }
  return JSON.stringify(clone, null, 2);
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {() => object} deps.getState session store 只读快照（runId/world/characters/events）
 * @returns {{root: any, head: any, render: () => void, setView: (view: string) => void, view: () => string}}
 */
export function createSidePanel({ el, getState }) {
  let view = "events";
  const root = el("div");
  root.id = "sidepanel";
  const head = el("div", "btns");
  for (const item of SIDE_VIEWS) {
    const b = el("button", "act", item.label);
    b.onclick = () => setView(item.id);
    head.appendChild(b);
  }
  const out = el("pre", null, "（数据未到——等待服务端推送）");
  root.append(head, out);

  function setView(next) {
    view = next;
    render();
  }

  function render() {
    const state = getState();
    if (state.runId === null || state.runId === undefined) {
      out.textContent = "（数据未到——等待服务端推送）";
      return;
    }
    if (view === "state") {
      out.textContent = formatStateForPanel({ world: state.world, characters: state.characters });
    } else {
      out.textContent = JSON.stringify(state.events, null, 2);
    }
  }

  render();
  return { root, head, render, setView, view: () => view };
}
