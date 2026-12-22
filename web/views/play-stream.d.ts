/**
 * web/views/play-stream.js 的类型声明（供 TS 测试 import；权威运行时行为见 play-stream.js）。
 */
export interface PlayStreamDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  api: (path: string) => Promise<any>;
  getState: () => any;
  sendCmd: (type: string, fields?: object) => void;
  sendCommand: (type: string, fields?: object) => Promise<any>;
  trackModal: (overlay: any) => () => void;
  confirm: (msg: string) => boolean;
  /** 钉底状态变化回调（仅在真正变化时触发） */
  onScrollPinChange?: (pinned: boolean) => void;
  /** 初始是否精简阅读（true = 过程卡默认折叠；缺省 false = 默认展开过程） */
  initialCompact?: boolean;
  /** 视角读取口（realistic / omniscient；缺省 realistic） */
  getStatusMode?: () => string;
  /** 初始是否启用主舞台实体悬浮卡与内联图标（缺省 true） */
  initialEnrich?: boolean;
  /** 欢迎舞台「开始新会话」快捷入口 */
  onNewSession?: () => void;
  /** 欢迎舞台「查看历史会话」快捷入口 */
  onOpenSessions?: () => void;
}

export interface PlayStreamView {
  mount: () => any;
  isMounted: () => boolean;
  appendLine: (className: string, text: string) => any;
  appendSelfCard: (text: string) => void;
  clearStream: () => void;
  pinScroll: () => void;
  scrollToBottom: (force?: boolean) => void;
  /** 挂入居中白板欢迎舞台（缺省文案：开始一段新故事）；返回空态节点，未挂载时 null。 */
  showEmpty: (title?: string, description?: string) => any;
  /** 重 roll 乐观清卡：移除 data-seq ≥ seq 的卡片（复合命令合并 Transition 到达前防双卡并存）。 */
  dropCardsFrom: (seq: number) => void;
  playerCard: (text: string, seq?: number, action?: any, upgrade?: any, rolls?: any) => any;
  renderHistory: (history: any) => void;
  onStreaming: (msg: any) => void;
  onEditedResult: (edited: any) => void;
  /** 切精简阅读：true = 过程卡折叠为单行胶囊，false = 默认展开；立即同步全部非流式过程卡。 */
  setCompactMode: (compact: boolean) => void;
  getCompactMode: () => boolean;
  /** 开关主舞台实体悬浮卡与内联图标。 */
  setEnrichEnabled: (next: boolean) => void;
  getEnrichEnabled: () => boolean;
  /** 视角或开关变化时安全刷新历史渲染（流式在途时跳过）。 */
  refreshEnrichment: () => void;
}

export function createPlayStream(deps: PlayStreamDeps): PlayStreamView;
