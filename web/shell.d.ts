/**
 * web/shell.js 的类型声明（供 TS 测试 import；权威运行时行为见 shell.js）。
 *
 * 壳是纯工厂：依赖 el / storage / doc 注入，import 期零副作用。
 * DOM 节点统一以 any 表述（与 web/ui/*.d.ts 的注入式约定一致）。
 */
export interface NavItem {
  id: string;
  label: string;
  shortLabel: string;
}

export const NAV_COLLAPSED_KEY: string;

/** 六页签单一出处（冻结数组，顺序即导航顺序）。 */
export const NAV_ITEMS: ReadonlyArray<NavItem>;

export type ConnectionTone = "success" | "warning" | "danger";
export type RunStateTone = "neutral" | "accent" | "warning" | "danger";

/** deriveShellStatus 消费的会话状态切片（其余字段忽略）。 */
export interface ShellSessionState {
  runId?: string | null;
  connection?: string;
  streaming?: unknown;
  pipeline?: ShellPipelineState | null;
}

export interface ShellPipelineState {
  phase?: string;
  interrupted?: boolean;
  pending_incident?: boolean;
}

/** 顶栏展示投影：会话身份、连接态、运行态。 */
export interface ShellStatus {
  runText: string;
  hasSession: boolean;
  connectionTone: ConnectionTone;
  connectionText: string;
  runStateTone: RunStateTone;
  runStateText: string;
}

/** 注入的 storage 面（实现可抛错；壳内部 try/catch 降级纯内存）。 */
export interface ShellStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 注入的文档面（仅键盘监听）。 */
export interface ShellDoc {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export type ShellElFactory = (tag: string, className?: string | null, text?: string) => any;

export interface ShellOptions {
  el: ShellElFactory;
  storage?: ShellStorage | null;
  doc?: ShellDoc | null;
  items?: ReadonlyArray<NavItem>;
  initialPage?: string;
  onNavigate?: (page: string) => void;
}

export interface ShellStateView {
  activePage: string;
  collapsed: boolean;
  drawerOpen: boolean;
}

export interface AppShell {
  root: any;
  nav: any;
  topbar: any;
  content: any;
  setActivePage(page: string): void;
  setCollapsed(next: boolean): void;
  setDrawerOpen(open: boolean): void;
  updateSessionStatus(state?: ShellSessionState | null): void;
  getState(): ShellStateView;
  dispose(): void;
}

export function deriveShellStatus(state?: ShellSessionState | null): ShellStatus;

export function createAppShell(options: ShellOptions): AppShell;
