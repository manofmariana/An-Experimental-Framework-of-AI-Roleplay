/**
 * web/ui/primitives.js 的类型声明（供 TS 测试 import；权威运行时行为见 primitives.js）。
 */

/** 注入的元素构造器：返回任意 DOM 元素桩。 */
export type ElementFactory = (tag: string, className?: string | null, text?: string) => any;

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm";

export interface ButtonOptions {
  el: ElementFactory;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: any;
  title?: string;
  disabled?: boolean;
  type?: string;
  ariaLabel?: string;
  onClick?: (event?: any) => void;
}

export function createButton(options: ButtonOptions): any;

export interface InputOptions {
  el: ElementFactory;
  type?: string;
  value?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  ariaLabel?: string;
  rows?: number;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  onInput?: (value: string, event?: any) => void;
  onChange?: (value: string, event?: any) => void;
}

export function createInput(options: InputOptions): any;

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectOptions {
  el: ElementFactory;
  options?: readonly SelectOption[];
  value?: string;
  disabled?: boolean;
  ariaLabel?: string;
  onChange?: (value: string, event?: any) => void;
}

export function createSelect(options: SelectOptions): any;

export interface ProgressBarOptions {
  el: ElementFactory;
  value?: number;
  min?: number;
  max?: number;
  label?: string;
  showValue?: boolean;
}

export interface ProgressBarUpdate {
  value: number;
  min?: number;
  max?: number;
  label?: string;
}

export interface ProgressBarHandle {
  root: any;
  update(next: ProgressBarUpdate): void;
}

export function createProgressBar(options: ProgressBarOptions): ProgressBarHandle;

export interface BadgeOptions {
  el: ElementFactory;
  text?: string;
  tone?: string;
}

export interface BadgeUpdate {
  text?: string;
  tone?: string;
}

export interface BadgeHandle {
  root: any;
  set(next: BadgeUpdate): void;
}

export function createBadge(options: BadgeOptions): BadgeHandle;
