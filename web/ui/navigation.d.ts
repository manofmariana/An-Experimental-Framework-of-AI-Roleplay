/**
 * web/ui/navigation.js 的类型声明（供 TS 测试 import；权威运行时行为见 navigation.js）。
 */

import type { ElementFactory } from "./primitives.js";

export interface TabItem {
  id: string;
  label: string;
  disabled?: boolean;
}

export interface TabsOptions {
  el: ElementFactory;
  items?: readonly TabItem[];
  activeId?: string;
  ariaLabel?: string;
  onChange?: (id: string, event?: any) => void;
}

export interface TabsSetActiveOptions {
  silent?: boolean;
}

export interface TabsHandle {
  root: any;
  setActive(id: string, options?: TabsSetActiveOptions): void;
  getActive(): string;
}

export function createTabs(options: TabsOptions): TabsHandle;

export interface TreeNode {
  id: string;
  label: string;
  children?: readonly TreeNode[];
  meta?: unknown;
}

export interface TreeOptions {
  el: ElementFactory;
  nodes?: readonly TreeNode[];
  defaultExpanded?: readonly string[];
  renderNode?: (node: TreeNode, depth: number) => any;
  onToggle?: (id: string, expanded: boolean, node: TreeNode) => void;
}

export interface TreeHandle {
  root: any;
  render(nextNodes: readonly TreeNode[]): void;
  setExpanded(id: string, open: boolean): void;
  isExpanded(id: string): boolean;
}

export function createTree(options: TreeOptions): TreeHandle;
