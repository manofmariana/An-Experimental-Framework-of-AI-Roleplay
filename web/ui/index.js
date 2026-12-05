/**
 * 通用组件统一出口：聚合基础、导航、浮层与数据展示工厂。
 *
 * 仅做 re-export，import 期零副作用。
 */

export { createButton, createInput, createSelect, createProgressBar, createBadge } from "./primitives.js";
export { createTabs, createTree } from "./navigation.js";
export { createModal, createBanner } from "./overlays.js";
export {
  createCard,
  createTable,
  createEmptyState,
  createErrorState,
  createLoadingState,
} from "./data-display.js";
