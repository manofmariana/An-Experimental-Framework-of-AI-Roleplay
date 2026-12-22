/**
 * 通用组件统一出口：聚合图标、基础、导航、浮层、数据展示与分区拖动柄工厂。
 *
 * 仅做 re-export，import 期零副作用。
 */

export { ICON_NAMES, createIcon } from "./icons.js";
export {
  createButton,
  createInput,
  createSelect,
  createProgressBar,
  createBadge,
  createSwitch,
  createSegmented,
} from "./primitives.js";
export { createTabs, createTree } from "./navigation.js";
export { createModal, createBanner, createPopover, createPopoverGroup, createHoverCard } from "./overlays.js";
export {
  createCard,
  createTable,
  createEmptyState,
  createErrorState,
  createLoadingState,
} from "./data-display.js";
export { createSplitter } from "./resizer.js";
