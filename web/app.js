/**
 * Ofair WebUI 入口：全局应用壳 + 页签路由 + 共用 fetch 助手。
 * 首屏是主页；「游玩」页常驻（DOM 不销毁，流式追加不中断），其余页签每次激活重渲染。
 * 页面模块经 pageDeps 注入依赖（api/el/navigate/会话命令通道），import 期零副作用。
 * 壳提供导航、顶栏状态与内容宿主；路由只负责把页面挂进内容区。
 */
import { createAppShell } from "./shell.js";
import { createErrorState, createLoadingState } from "./ui/index.js";
import {
  getPlaySessionState,
  renderPlay,
  sendSessionCommand,
  subscribeSessionState,
} from "./pages/play.js";
import { renderHome } from "./pages/home.js";
import { renderSessions } from "./pages/sessions.js";
import { renderCharacters } from "./pages/characters.js";
import { renderWorld } from "./pages/world.js";
import { renderPrompts } from "./pages/prompts.js";
import { renderConfig } from "./pages/config.js";

/** GET/PUT JSON 助手：解包 D3 envelope——成功返回 data，失败抛 Error（带 .code 稳定错误码）。
 *  D4：支持 AbortSignal（第 4 参或 options.signal）；信号只停止无用工作，最终正确性靠
 *  调用方的 epoch/身份检查（navigate 已带路由 epoch）。 */
export async function api(path, method = "GET", body, options = {}) {
  const resp = await fetch(path, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: options.signal,
  });
  const payload = await resp.json();
  if (!resp.ok || (payload && typeof payload === "object" && payload.ok === false)) {
    const err = new Error(payload?.error?.message ?? `HTTP ${resp.status}`);
    err.code = payload?.error?.code;
    throw err;
  }
  return payload?.data;
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const renderers = {
  home: (container) => renderHome(container, pageDeps),
  play: renderPlay,
  sessions: (container) => renderSessions(container, pageDeps),
  characters: renderCharacters,
  world: renderWorld,
  prompts: renderPrompts,
  config: renderConfig,
};

const shell = createAppShell({
  el,
  initialPage: "home",
  onNavigate: (name) => {
    void navigate(name);
  },
});
const content = shell.content;
let playContainer = null; // 游玩页常驻
/** 游玩页注册的顶栏插槽：切离时清空、切回时原样恢复（节点由页面持有）。 */
let playTopbarSlots = null;
/** 路由 epoch（D4）：每次导航 ++epoch；renderer await 完成后 epoch 不符 → 结果丢弃，
 *  快速切页时旧页的晚到渲染/错误不落到新页容器。 */
let routeEpoch = 0;
/** 当前页签名（离开提醒据此判定是否真的换页）。 */
let currentPage = "home";
/** 页面注册的离开守卫：返回 false 则中止跳转（换页成功后自动清空）。 */
let beforeLeave = null;

/** 登记离开守卫（页面卸载时传 null 解除）；非函数入参按解除处理。 */
export function setBeforeLeave(guard) {
  beforeLeave = typeof guard === "function" ? guard : null;
}

/** 顶栏页面上下文/动作插槽的转发入口：{ left, right }，缺省即置空。 */
export function setTopbarSlot(slots) {
  shell.setTopbarSlot(slots);
}

/** 页面依赖注入面：页面模块只吃注入依赖（import 期零副作用），壳负责把真实实现递进去。
 *  含会话命令通道与只读会话快照——主页在游玩页尚未挂载时也能拿到真实连接态/活跃会话。 */
const pageDeps = {
  el,
  api,
  navigate,
  setTopbarSlot,
  sendSessionCommand,
  getSessionState: getPlaySessionState,
  mountModal: (node) => document.body.appendChild(node),
  doc: globalThis.document,
};

/** 登记游玩页的顶栏插槽：当前在游玩页时立即挂载，否则等切回游玩页恢复。 */
export function setPlayTopbarSlot(slots) {
  playTopbarSlots = slots ?? null;
  if (shell.getState().activePage === "play") shell.setTopbarSlot(playTopbarSlots ?? {});
}

/** 页签切换（页内跳转用，如会话页「读取」后跳游玩页）。
 *  非游玩页先挂加载态、离屏构建页面，成功才整体换入——避免半截渲染闪烁；
 *  失败换入错误态（可重试）。顶栏插槽随页签切换清空与恢复。 */
export async function navigate(name) {
  if (typeof beforeLeave === "function") {
    const allowed = beforeLeave(name);
    if (allowed === false) {
      // 守卫拒绝：还原侧栏选中项，本次跳转完全中止（不推进路由 epoch）
      shell.setActivePage(currentPage);
      return;
    }
  }
  beforeLeave = null;
  currentPage = name;
  const epoch = ++routeEpoch;
  shell.setActivePage(name);
  if (name === "play") {
    content.textContent = "";
    if (!playContainer) playContainer = renderPlay();
    content.appendChild(playContainer);
    shell.setTopbarSlot(playTopbarSlots ?? {});
    window.dispatchEvent(new CustomEvent("ofair:page", { detail: { name } }));
    return;
  }
  shell.setTopbarSlot({});
  const loading = createLoadingState({ el, text: "正在加载页面…" });
  content.textContent = "";
  content.appendChild(loading);
  const container = el("div", "page-host");
  try {
    await renderers[name](container);
  } catch (err) {
    if (routeEpoch !== epoch) return; // 旧导航的晚到错误不显示为新页错误
    content.textContent = "";
    content.appendChild(
      createErrorState({
        el,
        title: "页面加载失败",
        message: err?.message ?? String(err),
        code: err?.code,
        onRetry: () => {
          void navigate(name);
        },
      }),
    );
    return;
  }
  if (routeEpoch !== epoch) return;
  content.textContent = "";
  content.appendChild(container);
}

(document.getElementById("app") ?? document.body).appendChild(shell.root);
subscribeSessionState((state) => shell.updateSessionStatus(state));
void navigate("home");
