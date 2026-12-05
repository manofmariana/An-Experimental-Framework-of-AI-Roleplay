/**
 * web/ui/resizer.js 的类型声明（供 TS 测试 import；权威运行时行为见 resizer.js）。
 */

/** 注入的元素构造器：返回任意 DOM 元素桩。 */
export type SplitterElementFactory = (tag: string, className?: string | null, text?: string) => any;

/** 拖动轴：horizontal = 左右拖动（分隔条竖直），vertical = 上下拖动（分隔条水平）。 */
export type SplitterAxis = "horizontal" | "vertical";

/** 增大方向：1 = 正向拖动变大，-1 = 反向拖动变大。 */
export type SplitterDirection = 1 | -1;

/** 尺寸偏好的最小存储接口（浏览器 localStorage 的子集；测试可注入内存桩）。 */
export interface SplitterStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SplitterOptions {
  el: SplitterElementFactory;
  axis?: SplitterAxis;
  direction?: SplitterDirection;
  /** 尺寸下限（缺省 0）。 */
  min?: number;
  /** 尺寸上限：静态数字或每次求值的函数（响应式视口上限）。 */
  max?: number | (() => number);
  /** 复位尺寸；null = 清空尺寸并从存储移除键。 */
  defaultSize?: number | null;
  /** 尺寸偏好的存储键；缺省不持久化。 */
  storageKey?: string;
  /** 读取当前尺寸（布局方持有）。 */
  getSize?: () => number | null;
  /** 应用尺寸（布局方消费）。 */
  setSize?: (size: number | null) => void;
  /** 分隔条可读名称。 */
  ariaLabel?: string;
  /** 文档宿主；缺省 globalThis.document。 */
  doc?: any;
  /** 存储桩；缺省 globalThis.localStorage。 */
  storage?: SplitterStorage | null;
}

export interface SplitterHandle {
  root: any;
  /** 恢复默认尺寸；返回实际应用的尺寸（defaultSize=null 时为 null）。 */
  reset(): number | null;
  /** 钳制后应用一个尺寸；返回实际应用的尺寸。 */
  apply(size: number | null): number | null;
  /** 读取已存尺寸（无键/非法值/存储不可用时 null）。 */
  getStored(): number | null;
  /** 幂等移除全部监听。 */
  dispose(): void;
}

export function createSplitter(options: SplitterOptions): SplitterHandle;
