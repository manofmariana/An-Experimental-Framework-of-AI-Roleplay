/**
 * web/views/play-input.js 的类型声明（供 TS 测试 import；权威运行时行为见 play-input.js）。
 */
export interface PlayInputDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  api: (path: string) => Promise<any>;
  getCharsIdentity: () => { runId: string | null; worldSetId: string };
  /** 当前 store 快照（玩家角色树 tools 的唯一数据源） */
  getState: () => any;
  onInputChange: () => void;
  /** 标记集合变化（动作面板互斥重算） */
  onMarkersChange?: () => void;
  onEnter: () => void;
  onDirective: (mode: "god" | "writing", text: string, key: string) => void;
  onPauseChanged: () => void;
}

export interface PlayInputView {
  mount: () => any;
  getMode: () => "main" | "god";
  slotValue: (key: string) => string;
  buildPayload: () => string | null;
  resetTransient: () => void;
  clearAfterSend: () => void;
  clearDirective: (key: string) => void;
  refreshCids: () => Promise<void>;
  /** 挂断按钮可见性刷新（玩家持频道 = 显示/可用；无频道 = 隐藏/禁用） */
  refreshChannelActions: () => void;
  setEnabled: (can: boolean) => void;
  pauseOptionsPayload: () => { everyStep: boolean; beforeGm: boolean; afterGm: boolean; afterProse: boolean };
  getMarkers: () => readonly {
    type: string;
    target?: string;
    tool?: string;
    targets?: string[];
    /** contact/confirm 扩员模式（缺省 private） */
    mode?: "private" | "public";
    /** public 扩员白名单（省略 = 本方全部合格成员） */
    publicCids?: string[];
  }[];
  setActionSelected: (selected: boolean) => void;
}

export function createPlayInput(deps: PlayInputDeps): PlayInputView;
