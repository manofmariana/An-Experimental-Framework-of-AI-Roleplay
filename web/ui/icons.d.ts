/**
 * web/ui/icons.js 的类型声明（供 TS 测试 import；权威运行时行为见 icons.js）。
 */

import type { ElementFactory } from "./primitives.js";

/** 可用图标名清单（只读数组，长度即图标总数）。 */
export const ICON_NAMES: readonly string[];

export interface IconOptions {
  el?: ElementFactory;
  name?: string;
  size?: number;
  doc?: any;
}

/** 创建线性图标：支持 SVG 命名空间时返回 svg，否则返回 data-icon 占位 span。 */
export function createIcon(options?: IconOptions): any;
