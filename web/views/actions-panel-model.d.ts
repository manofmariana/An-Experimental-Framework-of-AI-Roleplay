/**
 * web/views/actions-panel-model.js 的类型声明（供 TS 测试 import；权威运行时行为见 actions-panel-model.js）。
 */

export interface ActionCharacterChoice {
  cid: string;
  name: string;
  isPlayer: boolean;
}

export interface ActionPanelAvailability {
  enabled: boolean;
  reason: string;
}

export function playerCidOf(characters: unknown): string;

export function characterChoices(characters: unknown): ActionCharacterChoice[];

export function phaseWaitReason(phase: string): string;

export function actionPanelAvailability(state: any, playerCid: string): ActionPanelAvailability;

export function targetSelectionValid(target: string, selectedIds: readonly string[] | undefined): boolean;
