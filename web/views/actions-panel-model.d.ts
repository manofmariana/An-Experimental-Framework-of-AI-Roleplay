/**
 * web/views/actions-panel-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 actions-panel-model.js）。
 */

export interface ActionTargetChoice {
  cid: string;
  name: string;
  isPlayer: boolean;
  alive: boolean;
  unitTier?: "primary" | "secondary";
  unitCount?: number;
  swarmMultiplier?: number;
}

export interface ActionDefinitionLike {
  name?: string;
  group?: boolean;
  description?: string;
  target_alive?: "alive" | "dead" | "any";
  consumes_action_slot?: boolean;
  requires_target?: boolean;
  selectors?: readonly unknown[];
}

export interface ActionSelectorSpecLike {
  name: string;
  label?: string;
  source?: string;
  required?: boolean;
  [key: string]: unknown;
}

export interface ActionSelectorChoice {
  key: string;
  label: string;
}

export interface ActionPanelAvailability {
  enabled: boolean;
  reason: string;
}

export interface ActionMarkerPayload {
  type: "action";
  action: string;
  targetIds: string[];
  selections?: Record<string, string>;
}

export interface BuildActionMarkerOptions {
  requiresTarget?: boolean;
  selections?: Record<string, string>;
  selectorSpecs?: readonly ActionSelectorSpecLike[];
  state?: any;
  actionDef?: ActionDefinitionLike;
}

export const ACTION_CONFLICT_MARKER_TYPES: string[];

export function actionRequiresTarget(actionDef: ActionDefinitionLike | null | undefined): boolean;

export function actionConsumesSlot(actionDef: ActionDefinitionLike | null | undefined): boolean;

export function actionTargetChoices(state: any, actionDef?: ActionDefinitionLike | null): ActionTargetChoice[];

export function actionSelectorSpecs(actionDef: ActionDefinitionLike | null | undefined): ActionSelectorSpecLike[];

export function actionSelectorChoices(
  state: any,
  actionDef: ActionDefinitionLike | null | undefined,
  selectorName: string,
): ActionSelectorChoice[];

export function selectorSelectionValid(
  state: any,
  actionDef: ActionDefinitionLike | null | undefined,
  selectedSelections: Record<string, string> | null | undefined,
): boolean;

export function phaseWaitReason(phase: string): string;

export function actionConflictMarkers(markers: readonly { type?: string }[] | undefined): string[];

export function actionConflictReason(markers: readonly { type?: string }[] | undefined): string;

export function actionPanelAvailability(
  state: any,
  options?: { markers?: readonly { type?: string }[] },
): ActionPanelAvailability;

export function actionItemAvailability(
  state: any,
  actionDef: ActionDefinitionLike | null | undefined,
  options?: { markers?: readonly { type?: string }[] },
): ActionPanelAvailability;

export function targetSelectionValid(
  group: boolean,
  selectedIds: readonly string[] | undefined,
  requiresTarget?: boolean,
): boolean;

export function actionEntries(actions: unknown): any[];

export function buildActionMarker(
  actionName: string,
  group: boolean,
  selectedIds: readonly string[] | undefined,
  options?: BuildActionMarkerOptions,
): ActionMarkerPayload | null;
