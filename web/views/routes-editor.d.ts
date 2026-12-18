/**
 * web/views/routes-editor.js 的类型声明（供 TS 测试 import；权威运行时行为见 routes-editor.js）。
 */

export interface RouteEntryDraft {
  routeId?: string;
  source?: string;
  mode?: "intercept" | "overflow";
  direction?: "increase" | "decrease" | "both";
  target?: string;
  threshold?: string | number;
  ratio?: number;
  priority?: number;
  active_when?: string;
  describe?: string;
  ref?: string;
}

export interface RoutesSaveResult {
  ok?: boolean;
  note?: string;
  error?: string;
}

export interface RoutesValidationResult {
  ok: boolean;
  routes?: Record<string, Record<string, unknown>>;
  error?: string;
}

export interface RoutesEditorDeps {
  el: (tag: string, className?: string | null, text?: string) => any;
  scope?: "world" | "character";
  onSave?: (
    routes: Record<string, Record<string, unknown>>,
  ) => RoutesSaveResult | void | Promise<RoutesSaveResult | void>;
  onChange?: (routes: Record<string, Record<string, unknown>>) => void;
}

export interface RoutesEditor {
  root: any;
  load(routesMap: Record<string, unknown> | null | undefined): void;
  getRoutes(): Record<string, Record<string, unknown>>;
  isDirty(): boolean;
  prefillRoute(draft?: RouteEntryDraft | null): string | null;
  validate(): RoutesValidationResult;
  markSaved(): void;
  save(): Promise<void>;
  dispose(): void;
}

export function normalizeRoutesMap(routesMap: Record<string, unknown> | null | undefined): Record<string, Record<string, unknown>>;

export function createRoutesEditor(deps: RoutesEditorDeps): RoutesEditor;
