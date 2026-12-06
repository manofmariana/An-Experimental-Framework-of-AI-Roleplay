/**
 * web/shell.js 的类型声明（供 TS 测试 import；权威运行时行为见 shell.js）。
 *
 * 壳是纯工厂：依赖 el / storage / doc / matchMedia 注入，import 期零副作用。
 * DOM 节点统一以 any 表述（与 web/ui/*.d.ts 的注入式约定一致）。
 */
export interface NavItem {
  id: string;
  label: string;
  shortLabel: string;
  /** 线性图标名（ICON_NAMES 之一）。 */
  icon: string;
}

export interface NavGroup {
  id: string;
  label: string;
  /** 组内页签 id，顺序即渲染顺序。 */
  items: readonly string[];
}

export const NAV_COLLAPSED_KEY: string;

/** 侧栏宽度的持久化键（像素数）。 */
export const NAV_WIDTH_KEY: string;

/** 明暗主题的持久化键。 */
export const THEME_STORAGE_KEY: string;

/** 主题取值域：亮色 / 暗色。 */
export type ThemeMode = "light" | "dark";

/** 工作区六页签单一出处（冻结数组，主页 home 作为上一级主菜单不列入工作区侧栏页签）。 */
export const NAV_ITEMS: ReadonlyArray<NavItem>;

/** 工作区导航分组单一出处（冻结数组，组内 items 引用 NAV_ITEMS 的 id）。 */
export const NAV_GROUPS: ReadonlyArray<NavGroup>;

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

/** 注入的文档面（键盘监听与主题属性落点）。 */
export interface ShellDocElement {
  setAttribute(name: string, value: string): void;
}

export interface ShellDoc {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
  documentElement?: ShellDocElement | null;
}

/** 注入的媒体查询面：只消费深色偏好结果。 */
export interface ShellMediaQueryList {
  matches: boolean;
}

export type ShellMatchMedia = (query: string) => ShellMediaQueryList | null | undefined;

export interface ResolveInitialThemeOptions {
  storage?: ShellStorage | null;
  matchMedia?: ShellMatchMedia | null;
}

export type ShellElFactory = (tag: string, className?: string | null, text?: string) => any;

export interface ShellOptions {
  el: ShellElFactory;
  storage?: ShellStorage | null;
  doc?: ShellDoc | null;
  matchMedia?: ShellMatchMedia | null;
  items?: ReadonlyArray<NavItem>;
  /** 导航分组；缺省用 NAV_GROUPS，传空数组表示平铺不分组。 */
  groups?: ReadonlyArray<NavGroup> | null;
  initialPage?: string;
  onNavigate?: (page: string) => void;
}

export interface ShellStateView {
  activePage: string;
  collapsed: boolean;
  drawerOpen: boolean;
  theme: ThemeMode;
}

/** 顶栏左右插槽的注入内容：节点或节点数组，缺省即置空。 */
export interface ShellTopbarSlots {
  left?: any;
  right?: any;
}

export interface AppShell {
  root: any;
  nav: any;
  topbar: any;
  content: any;
  setActivePage(page: string): void;
  setCollapsed(next: boolean): void;
  setDrawerOpen(open: boolean): void;
  setTheme(next: ThemeMode): void;
  setTopbarSlot(slots?: ShellTopbarSlots | null): void;
  updateSessionStatus(state?: ShellSessionState | null): void;
  getState(): ShellStateView;
  dispose(): void;
}

/** 解析初始主题：持久化优先，其次系统深色偏好，兜底浅色。 */
export function resolveInitialTheme(options?: ResolveInitialThemeOptions): ThemeMode;

export function deriveShellStatus(state?: ShellSessionState | null): ShellStatus;

export function createAppShell(options: ShellOptions): AppShell;
