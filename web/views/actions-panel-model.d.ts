/**
 * web/views/actions-panel-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 actions-panel-model.js）。
 */

export interface ActionTargetChoice {
  cid: string;
  name: string;
  isPlayer: boolean;
  alive: boolean;
}

export interface ActionDefinitionLike {
  target_alive?: "alive" | "dead" | "any";
}

export interface ActionPanelAvailability {
  enabled: boolean;
  reason: string;
}

export interface ActionMarkerPayload {
  type: "action";
  action: string;
  targetIds: string[];
}

export const ACTION_CONFLICT_MARKER_TYPES: string[];

export function actionTargetChoices(state: any, actionDef?: ActionDefinitionLike | null): ActionTargetChoice[];

export function phaseWaitReason(phase: string): string;

export function actionConflictMarkers(markers: readonly { type?: string }[] | undefined): string[];

export function actionConflictReason(markers: readonly { type?: string }[] | undefined): string;

export function actionPanelAvailability(
  state: any,
  options?: { markers?: readonly { type?: string }[] },
): ActionPanelAvailability;

export function targetSelectionValid(group: boolean, selectedIds: readonly string[] | undefined): boolean;

export function actionEntries(actions: unknown): any[];

export function buildActionMarker(
  actionName: string,
  group: boolean,
  selectedIds: readonly string[] | undefined,
): ActionMarkerPayload | null;
