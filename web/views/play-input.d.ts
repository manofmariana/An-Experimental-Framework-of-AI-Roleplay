/**
 * web/views/play-input.js 的类型声明（供 TS 测试 import；权威运行时行为见 play-input.js）。
 */

import type { PopoverGroupHandle } from "../ui/overlays.js";

/** 单通道能力门控（后端 actorView.abilities.channels 的条目）。 */
export interface ActorChannelGate {
  allowed: boolean;
  requiredAbilities: string[];
  missingAbilities: string[];
  description?: string;
}

/** 玩家能力门控视图（actorView.abilities；enabled !== true 时前端全部通道放行）。 */
export interface ActorAbilitiesView {
  enabled: boolean;
  held: string[];
  channels: {
    dialogue: ActorChannelGate;
    action: ActorChannelGate;
    inner: ActorChannelGate;
    contact: ActorChannelGate;
    wake: ActorChannelGate;
    leave: ActorChannelGate;
    confirm: ActorChannelGate;
    gm_request: ActorChannelGate;
    upgrade: ActorChannelGate;
  };
  allowInnerOnly: boolean;
  allowEmpty: boolean;
}

export interface PlayInputDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  api: (path: string) => Promise<any>;
  getCharsIdentity: () => { runId: string | null; worldSetId: string };
  /** 当前 store 快照（角色注入投影 actorView 的唯一数据源） */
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
  /** 能力门控同步：输入块禁用/副说明、标记按钮置灰、残留标记清理 */
  syncAbilitiesUi: () => void;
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
  /** 顶部邀请/提示插槽（mount 后非空；外部挂入待答邀请条并控制 hidden） */
  readonly topSlot: any;
  /** 外部附加 chips 容器（动作/升级摘要；mount 后非空） */
  readonly extraChipsSlot: any;
  /** 底行外部工具插槽（动作 Popover / 升级胶囊；mount 后非空） */
  readonly extraToolsSlot: any;
  /** 右侧主操作插槽（停止 / 继续 / 发送；mount 后非空） */
  readonly actionsSlot: any;
  /** 同一时刻至多展开一个 Composer 浮层（mount 后非空） */
  readonly popoverGroup: PopoverGroupHandle;
  /** 外部增删附加 chip 后刷新摘要行显隐 */
  syncChipsVisibility: () => void;
  /** 上弹扩展大框：按字段键展开（dialogue / action / inner / god）；字段不可用或已禁用返回 false */
  expandField: (field: string) => boolean;
  /** 收回上弹扩展大框（焦点安全回到原触发的下方输入框） */
  collapseExpand: () => void;
  /** 当前展开字段键（收起 = null） */
  getExpandedField: () => string | null;
}

export function createPlayInput(deps: PlayInputDeps): PlayInputView;
