/**
 * web/ui/data-display.js 的类型声明（供 TS 测试 import；权威运行时行为见 data-display.js）。
 */

import type { ElementFactory } from "./primitives.js";

export interface EmptyStateOptions {
  el: ElementFactory;
  title?: string;
  description?: string;
  action?: any;
}

export function createEmptyState(options: EmptyStateOptions): any;

export interface ErrorStateOptions {
  el: ElementFactory;
  title?: string;
  message?: string;
  code?: string;
  details?: string | readonly string[];
  onRetry?: () => void;
}

export function createErrorState(options: ErrorStateOptions): any;

export interface LoadingStateOptions {
  el: ElementFactory;
  text?: string;
  inline?: boolean;
}

export function createLoadingState(options: LoadingStateOptions): any;

export interface CardOptions {
  el: ElementFactory;
  title?: string;
  subtitle?: string;
  actions?: readonly any[];
  body?: any;
  tone?: string;
}

export interface CardHandle {
  root: any;
  body: any;
}

export function createCard(options: CardOptions): CardHandle;

export interface TableColumn {
  key: string;
  label: string;
  render?: (row: any, index: number) => any;
}

export interface TableOptions {
  el: ElementFactory;
  columns?: readonly TableColumn[];
  rows?: readonly any[];
  emptyText?: string;
}

export interface TableHandle {
  root: any;
  update(nextRows: readonly any[]): void;
}

export function createTable(options: TableOptions): TableHandle;
