/**
 * Ofair WebUI 入口：全局应用壳 + 页签路由 + 共用 fetch 助手。
 * 「游玩」页常驻（DOM 不销毁，流式追加不中断），其余页签每次激活重渲染。
 * 壳提供导航、顶栏状态与内容宿主；路由只负责把页面挂进内容区。
 */
import { createAppShell } from "./shell.js";
import { createErrorState, createLoadingState } from "./ui/index.js";
import { renderPlay, subscribeSessionState } from "./pages/play.js";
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
  play: renderPlay,
  sessions: renderSessions,
  characters: renderCharacters,
  world: renderWorld,
  prompts: renderPrompts,
  config: renderConfig,
};

const shell = createAppShell({
  el,
  initialPage: "play",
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

/** 顶栏页面上下文/动作插槽的转发入口：{ left, right }，缺省即置空。 */
export function setTopbarSlot(slots) {
  shell.setTopbarSlot(slots);
}

/** 登记游玩页的顶栏插槽：当前在游玩页时立即挂载，否则等切回游玩页恢复。 */
export function setPlayTopbarSlot(slots) {
  playTopbarSlots = slots ?? null;
  if (shell.getState().activePage === "play") shell.setTopbarSlot(playTopbarSlots ?? {});
}

/** 页签切换（页内跳转用，如会话页「读取」后跳游玩页）。
 *  非游玩页先挂加载态、离屏构建页面，成功才整体换入——避免半截渲染闪烁；
 *  失败换入错误态（可重试）。顶栏插槽随页签切换清空与恢复。 */
export async function navigate(name) {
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
void navigate("play");
