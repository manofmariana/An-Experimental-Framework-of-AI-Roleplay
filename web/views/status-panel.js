/**
 * 状态栏宿主 view：侧栏「状态」页与底部状态区两个挂载点（zone 只影响根 class、
 * 底部视角滑块与无模板时的显隐策略）。
 *
 * 两个渲染来源：
 * - statusbar.json 模板（由页面经 getTemplate 注入）：zones[zone] 有部件 → 经
 *   status-model 展开后交给 status-parts 渲染；side 在内容下方固定一枚视角分段胶囊，
 *   bottom 只显示部件；
 * - 无模板：side 在 `.status-tree` 内渲染精简游玩名片——世界时间条 + 紧凑角色名片
 *   （头像/姓名/等级/地点/主控与通话微标/基础资源条），点击任一名片用 createModal
 *   打开完整详情（全部属性、装备与物品、技能、关系/记忆/工具、默认折叠的底层系统区）；
 *   bottom 整区隐藏。
 * 模板部件全部被 condition 过滤时：side 显示空提示，bottom 隐藏。
 *
 * 纯展示 + 一处本地偏好：拟真/全知视角经 localStorage 持久化（key 见 MODE_KEY），
 * 无玩家角色时拟真不可用、强制全知。不注入命令通道、不发快照查询、不触碰流式槽。
 *
 * 世界时间展示作者声明的历法（world.calendars[]）：多套可见历法时，时间条给循环
 * 切换微按钮、详卡给分段按钮组；选中下标只在页内有效，换 runId 重置，所选历法变为
 * denied 时自动回落第一套可见历法。
 *
 * 基线名片与模板部件共用同一揭示 Set：denied 末端模糊、点击揭示（资源条上的揭示会
 * 阻止冒泡，不误开详情），换 runId 清空；已打开的详情弹窗随视角切换重渲、换 runId 关闭。
 * 树节点保持同一实例，重渲保存/还原 scrollTop。
 *
 * el / getState / mode / getTemplate / getVarsTemplate / mountModal 全注入，import 期零副作用。
 */

import { createModal, createSegmented } from "../ui/index.js";
import { wireNativeDialog } from "../ui/overlays.js";
import { applyAvatarContent, sessionAvatarUrl } from "./avatar-cropper.js";
import { buildBaselineStatusView, buildTemplateZones, STATUS_MODE } from "./status-model.js";
import { renderPart } from "./status-parts.js";

/** 视角偏好的 localStorage 键。 */
const MODE_KEY = "ofair.statusMode";

/** 无会话时的占位文案（与侧栏事件页同口径）。 */
const EMPTY_TEXT = "（数据未到——等待服务端推送）";

/** 提示文案：无玩家角色时强制全知。 */
const REALISTIC_UNAVAILABLE_TEXT = "无玩家角色，已切换全知";

/** 视角胶囊的两枚按钮文案与无障碍文案。 */
const REALISTIC_LABEL = "拟真";
const OMNISCIENT_LABEL = "全知";
const MODE_TOGGLE_LABEL = "切换拟真与全知视角";

/** 模板存在但所有部件都被 condition 过滤时的侧栏提示。 */
const EMPTY_TEMPLATE_TEXT = "（模板未产生可见部件）";

/** 无角色的占位文案。 */
const EMPTY_CHARACTERS_TEXT = "（暂无角色）";

/** 空对象卡片列表的占位文案。 */
const EMPTY_ITEMS_TEXT = "（暂无条目）";

/** 简卡尾部提示：可点击查看完整详情。 */
const SHEET_HINT_TEXT = "点击查看完整角色";

/** 世界条右侧的详情入口提示。 */
const WORLD_DETAIL_TEXT = "详情";

/** 历法切换控件的无障碍提示。 */
const CALENDAR_SWITCH_TEXT = "切换历法";

/** 详卡底层系统区的标题。 */
const SYSTEM_SECTION_TITLE = "系统与标签";

/** 地点层级标签（地点只叫层级）。 */
const LEVEL_LABEL = "层级";

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * localStorage 持久化的视角状态（注入 storage 便于 unit 测试；缺省 realistic）。
 * storage 不可用（隐私模式/Node 无 localStorage）时退化为纯内存。
 * @param {{ storage?: { getItem(key: string): string | null, setItem(key: string, value: string): void } | null }} [deps]
 * @returns {{ get: () => string, set: (mode: string) => void, subscribe: (fn: () => void) => () => void }}
 */
export function createStatusMode({ storage } = {}) {
  let store = null;
  try {
    store = storage ?? globalThis.localStorage ?? null;
  } catch {
    store = null; // 访问被禁（沙箱 iframe 等）：仅内存
  }
  let current = STATUS_MODE.REALISTIC;
  try {
    if (store?.getItem(MODE_KEY) === STATUS_MODE.OMNISCIENT) current = STATUS_MODE.OMNISCIENT;
  } catch {
    current = STATUS_MODE.REALISTIC;
  }
  const listeners = new Set();

  function persist(next) {
    try {
      store?.setItem(MODE_KEY, next);
    } catch {
      /* 存储不可写：偏好仅本次页内有效 */
    }
  }

  return {
    get: () => current,
    set(mode) {
      const next =
        mode === STATUS_MODE.OMNISCIENT
          ? STATUS_MODE.OMNISCIENT
          : mode === STATUS_MODE.REALISTIC
            ? STATUS_MODE.REALISTIC
            : null;
      if (next === null) return; // 非法值忽略，不污染已持久化偏好
      current = next;
      persist(next);
      for (const fn of [...listeners]) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * 状态栏 DOM view。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {() => object} deps.getState session store 只读快照
 * @param {{ get: () => string, set: (mode: string) => void, subscribe: (fn: () => void) => () => void }} deps.mode 视角偏好
 * @param {string} [deps.zone] "side"（侧栏，底部渲染视角分段胶囊）| "bottom"（底部区，无模板隐藏）
 * @param {() => object|null} [deps.getTemplate] 当前 statusbar.json 模板（GET /api/statusbar 的 data）
 * @param {() => object|null} [deps.getVarsTemplate] 当前变量模板（GET /api/session/state/sys 的 varsTemplate）
 * @param {(overlay: any) => void} [deps.mountModal] 详情弹窗挂载入口（缺省 document.body）
 * @returns {{root: any, render: () => void}}
 */
export function createStatusPanel({
  el,
  getState,
  mode,
  zone = "side",
  getTemplate,
  getVarsTemplate,
  mountModal,
}) {
  const root = el("div", `status-zone status-zone-${zone}`);
  const tree = el("div", "status-tree");

  /** 侧栏底部视角分段胶囊（bottom zone 为 null）。 */
  let modeFooter = null;
  let modeSeg = null;
  let realisticButton = null;
  let omniscientButton = null;
  let hint = null;
  /** 当前拟真可用性（无玩家角色时点击拟真被忽略并回正）。 */
  let realisticAvailable = true;

  /** 同步两枚视角按钮的 active 类（含点击被抹平后的回正）。 */
  function markActiveMode(omniscient) {
    if (realisticButton !== null) realisticButton.classList.toggle("active", !omniscient);
    if (omniscientButton !== null) omniscientButton.classList.toggle("active", omniscient);
  }

  if (zone === "side") {
    modeFooter = el("div", "status-toolbar status-mode-footer");
    // 吸底右对齐：内容滚动时胶囊不随树位移
    modeFooter.style.justifyContent = "flex-end";
    const segmented = createSegmented({
      el,
      items: [
        { value: STATUS_MODE.REALISTIC, label: REALISTIC_LABEL, title: REALISTIC_LABEL },
        { value: STATUS_MODE.OMNISCIENT, label: OMNISCIENT_LABEL, title: OMNISCIENT_LABEL },
      ],
      value: mode.get(),
      ariaLabel: MODE_TOGGLE_LABEL,
      size: "sm",
      onChange: (next) => {
        // 拟真不可用时点击被抹平：滑块停回全知，偏好保持可用的取值
        if (next === STATUS_MODE.REALISTIC && !realisticAvailable) {
          segmented.setValue(STATUS_MODE.OMNISCIENT, { silent: true });
          markActiveMode(true);
          return;
        }
        mode.set(next);
      },
    });
    modeSeg = segmented;
    // status-mode-switch 是既有的侧栏定位钩子，继续挂在胶囊根上
    modeSeg.root.classList.add("status-mode-seg", "status-mode-switch");
    const segButtons = Array.from(modeSeg.root.children ?? []).filter((node) =>
      node?.classList?.contains?.("of-segmented__item"),
    );
    realisticButton = segButtons[0] ?? null;
    omniscientButton = segButtons[1] ?? null;
    hint = el("span", "status-hint", REALISTIC_UNAVAILABLE_TEXT);
    modeFooter.append(modeSeg.root, hint);
    root.append(tree, modeFooter);
  } else {
    root.append(tree);
  }

  /** 模板部件容器（惰性创建：无模板时保持既有根结构，只有基线树）。 */
  let parts = null;

  /** 已揭示的 denied 路径（换 runId 清空；基线卡与模板部件共用）。 */
  const revealed = new Set();
  /** 用户折叠的根路径（模板 menu 根默认展开）。 */
  const collapsed = new Set();
  /** 用户展开的嵌套路径（模板 menu 嵌套默认收起）。 */
  const expanded = new Set();
  /** 角色卡展开状态（按 cid 记忆；未记录时玩家默认展开、其余收起）。 */
  const charOpen = new Map();
  /** 上次渲染的 runId（undefined = 尚未渲染；null = 无会话）。 */
  let lastRunId;

  /** 当前打开的角色/世界详情弹窗（null = 未打开）。 */
  let sheet = null;

  function ensureParts() {
    if (parts === null) {
      parts = el("div", "status-parts");
      // 始终插在底部视角滑块之前：滑块固定在侧栏右下角，不随内容增长位移
      if (modeFooter !== null && typeof root.insertBefore === "function") root.insertBefore(parts, modeFooter);
      else root.appendChild(parts);
    }
    return parts;
  }

  function renderModeFooter(view) {
    if (modeFooter === null || modeSeg === null) return;
    const omniscient = view.effectiveMode === STATUS_MODE.OMNISCIENT;
    realisticAvailable = view.realisticAvailable;
    // 选中态只回流 UI（silent），避免重渲再次触发 mode.set
    modeSeg.setValue(omniscient ? STATUS_MODE.OMNISCIENT : STATUS_MODE.REALISTIC, { silent: true });
    markActiveMode(omniscient);
    if (realisticButton !== null) {
      realisticButton.disabled = !view.realisticAvailable;
      realisticButton.setAttribute?.("aria-disabled", view.realisticAvailable ? "false" : "true");
    }
    if (hint !== null) hint.hidden = view.realisticAvailable;
  }

  function menuOpen(path, depth) {
    return depth === 0 ? !collapsed.has(path) : expanded.has(path);
  }

  /** 切换 denied 揭示状态（基线卡与模板部件共用同一 Set）。 */
  function onToggleReveal(path) {
    const next = !revealed.has(path);
    if (next) revealed.add(path);
    else revealed.delete(path);
    return next;
  }

  /** 当前选中的历法下标（world.calendars 的下标；默认 0，换 runId 重置）。 */
  let selectedCalendarIndex = 0;

  /** 可见历法：未被 denied，或已在详卡里手动揭示的 denied 历法。 */
  function visibleCalendarsOf(clockView) {
    const calendars = Array.isArray(clockView?.calendars) ? clockView.calendars : [];
    return calendars.filter((calendar) => !calendar.denied || revealed.has(calendar.path));
  }

  /** 当前展示的历法：按选中下标取可见历法；选不中/被 denied 时回落第一套可见历法。 */
  function activeCalendarOf(clockView) {
    const calendars = Array.isArray(clockView?.calendars) ? clockView.calendars : [];
    const visible = visibleCalendarsOf(clockView);
    const selected = calendars[selectedCalendarIndex];
    const active = selected !== undefined && visible.includes(selected) ? selected : visible[0];
    if (active !== undefined) {
      selectedCalendarIndex = active.index;
      return active;
    }
    return {
      index: -1,
      name: "",
      namePath: clockView?.clockPath ?? "world.time.clock",
      text: clockView?.text ?? "—",
      period: clockView?.period ?? null,
      fields: [],
      path: clockView?.path ?? "world.time.clock",
      denied: clockView?.denied === true,
    };
  }

  /** 在可见历法间循环切换（时间条小按钮；详卡分段按钮直接按下标选中）。 */
  function cycleCalendar(calendars) {
    if (calendars.length <= 1) return;
    const current = calendars.findIndex((calendar) => calendar.index === selectedCalendarIndex);
    const next = calendars[(current + 1) % calendars.length];
    if (next === undefined) return;
    selectedCalendarIndex = next.index;
    render();
  }

  /** 给节点挂 denied 模糊与点击揭示；非 denied 原样返回。 */
  function attachDenied(node, field) {
    if (field === null || field === undefined || field.denied !== true) return node;
    if (typeof field.path !== "string") return node;
    node.classList?.add?.("status-denied");
    node.title = "点击揭示";
    if (revealed.has(field.path)) node.classList.add("status-revealed");
    node.onclick = (event) => {
      event?.stopPropagation?.(); // 嵌套卡片各有揭示目标，避免一次点击连锁切换
      node.classList.toggle("status-revealed", onToggleReveal(field.path));
    };
    return node;
  }

  function renderCard(node) {
    const card = el("div", "status-card");
    const key = el("span", "status-key", node.label);
    const value = el("span", "status-value", node.display);
    card.append(key, value);
    if (!node.denied) return card;
    card.classList.add("status-denied");
    card.title = "点击揭示";
    if (revealed.has(node.path)) card.classList.add("status-revealed");
    card.onclick = () => {
      card.classList.toggle("status-revealed", onToggleReveal(node.path));
    };
    return card;
  }

  function renderNode(node, depth) {
    if (node.kind === "terminal") return renderCard(node);
    const details = el("details", "status-menu");
    details.open = menuOpen(node.path, depth);
    const summary = el("summary", "status-menu-head", node.label);
    summary.onclick = (event) => {
      event?.preventDefault?.(); // 由本层记账并显式切换，避免与原生默认切换叠加
      const next = !details.open;
      details.open = next;
      if (depth === 0) {
        if (next) collapsed.delete(node.path);
        else collapsed.add(node.path);
      } else if (next) {
        expanded.add(node.path);
      } else {
        expanded.delete(node.path);
      }
    };
    const kids = el("div", "status-menu-kids");
    for (const child of node.children) kids.appendChild(renderNode(child, depth + 1));
    details.append(summary, kids);
    return details;
  }

  // -------------------------------------------------------------------------
  // 基线状态栏：世界时间条 + CRPG 紧凑名片 + 完整详情弹窗
  // -------------------------------------------------------------------------

  function renderField(label, field) {
    const row = el("div", "sb-field");
    row.appendChild(el("span", "sb-field-label", label));
    const value = el("span", "sb-field-value", field.display);
    attachDenied(value, field);
    row.appendChild(value);
    return row;
  }

  function renderChip(label, field) {
    const chip = el("span", "sb-chip");
    chip.appendChild(el("span", "sb-chip-label", label));
    const value = el("span", null, field.display);
    attachDenied(value, field);
    chip.appendChild(value);
    return chip;
  }

  function sectionHead(title, count) {
    const summary = el("summary", "sb-section-head");
    summary.appendChild(el("span", "sb-section-title", title));
    if (count !== null && count !== undefined) {
      summary.appendChild(el("span", "sb-count-badge", String(count)));
    }
    return summary;
  }

  function sectionBody() {
    return el("div", "sb-section-body");
  }

  /** 通用资源条：圆润细轨 + 填充 + 右对齐等宽数值；denied 点击揭示不冒泡。 */
  function renderResourceBar(resource, wide = false) {
    const bar = el("div", `of-resource-bar of-resource-bar--${resource.tone}`);
    if (wide) bar.classList.add("of-resource-bar--wide");
    if (resource.low) bar.classList.add("is-low");
    bar.appendChild(el("span", "of-resource-bar__label", resource.label));
    const track = el("div", "of-resource-bar__track");
    const fill = el("div", "of-resource-bar__fill");
    fill.style.width = `${resource.percent}%`;
    track.appendChild(fill);
    bar.appendChild(track);
    bar.appendChild(el("span", "of-resource-bar__value", resource.display));
    attachDenied(bar, resource);
    return bar;
  }

  function renderItemCard(item) {
    const card = el("div", "sb-item-card");
    attachDenied(card, item);
    const head = el("div", "sb-item-head");
    head.appendChild(el("span", "sb-item-title", item.title));
    for (const badge of item.badges) head.appendChild(el("span", "sb-item-badge", badge));
    card.appendChild(head);
    if (typeof item.subtitle === "string" && item.subtitle !== "") {
      card.appendChild(el("div", "sb-item-subtitle", item.subtitle));
    }
    if (typeof item.description === "string" && item.description !== "") {
      const description = el("div", "sb-item-desc", item.description);
      if (item.descriptionDenied === true) {
        attachDenied(description, { path: item.descriptionPath, denied: true });
      }
      card.appendChild(description);
    }
    if (Array.isArray(item.fields) && item.fields.length > 0) {
      const fields = el("details", "sb-item-fields");
      fields.appendChild(el("summary", null, "字段"));
      const body = el("div", "sb-item-fields-body");
      for (const field of item.fields) body.appendChild(renderField(field.label, field));
      fields.appendChild(body);
      card.appendChild(fields);
    }
    return card;
  }

  function renderAuthorBlock(block) {
    if (block.kind === "kpi") {
      const wrap = el("div", "sb-kpi-block");
      wrap.appendChild(el("div", "sb-block-title", block.title));
      const grid = el("div", "sb-kpi-grid");
      for (const item of block.items) {
        const cell = el("div", "sb-kpi-item");
        if (item.initialized === false) cell.classList.add("is-uninitialized");
        cell.appendChild(el("span", "sb-kpi-label", item.label));
        const value = el("span", "sb-kpi-value", item.display);
        if (typeof item.subtext === "string" && item.subtext !== "") {
          cell.appendChild(el("span", "sb-kpi-subtext", item.subtext));
        }
        attachDenied(value, item);
        cell.appendChild(value);
        grid.appendChild(cell);
      }
      wrap.appendChild(grid);
      return wrap;
    }

    if (block.kind === "cards") {
      const details = el("details", "sb-section sb-cards-block");
      details.appendChild(sectionHead(block.title, block.count));
      details.appendChild(renderCardsBody(block));
      return details;
    }

    if (block.kind === "group") {
      const details = el("details", "sb-section sb-group");
      details.appendChild(sectionHead(block.title, null));
      const body = sectionBody();
      if (Array.isArray(block.children) && block.children.length > 0) {
        for (const child of block.children) body.appendChild(renderAuthorBlock(child));
      } else if (block.node !== undefined && block.node !== null) {
        body.appendChild(renderNode(block.node, 0));
      } else {
        body.appendChild(el("div", "sb-empty-note", EMPTY_ITEMS_TEXT));
      }
      details.appendChild(body);
      return details;
    }

    return el("div", "sb-empty-note", EMPTY_ITEMS_TEXT);
  }

  function renderCardsBody(block) {
    const body = sectionBody();
    if (block.items.length === 0) {
      body.appendChild(el("div", "sb-empty-note", EMPTY_ITEMS_TEXT));
    } else {
      const list = el("div", "sb-item-cards");
      for (const item of block.items) list.appendChild(renderItemCard(item));
      body.appendChild(list);
    }
    return body;
  }

  /** 世界时间条：当前历法时钟 + 时段徽章 + （多历法时）历法切换；有作者变量时给详情入口。 */
  function renderWorldBar(view) {
    const bar = el("button", "sb-world-bar");
    bar.type = "button";
    const clockView = view.world.clock;
    const active = activeCalendarOf(clockView);
    const calendars = visibleCalendarsOf(clockView);
    const row = el("span", "sb-world-clock-row");
    const clock = el("span", "sb-clock", active.text);
    attachDenied(clock, active);
    row.appendChild(clock);
    if (typeof active.period === "string" && active.period !== "") {
      row.appendChild(el("span", "sb-period-badge", active.period));
    }
    if (calendars.length > 1) {
      row.appendChild(renderCalendarSwitch(calendars, active));
    }
    bar.appendChild(row);
    if (view.world.customBlocks.length > 0) {
      bar.appendChild(el("span", "sb-world-detail-hint", WORLD_DETAIL_TEXT));
    }
    bar.onclick = () => openSheet("world", null);
    return bar;
  }

  /** 时间条上的历法切换微按钮：显示当前历法名，点击循环可见历法且不触发详卡。 */
  function renderCalendarSwitch(calendars, active) {
    const control = el("span", "sb-calendar-switch", active.name);
    control.setAttribute?.("role", "button");
    control.setAttribute?.("tabindex", "0");
    control.setAttribute?.("title", CALENDAR_SWITCH_TEXT);
    control.onclick = (event) => {
      event?.stopPropagation?.();
      event?.preventDefault?.();
      cycleCalendar(calendars);
    };
    return control;
  }

  /** 紧凑角色名片：身份行 + 基础资源条（无资源则取简卡摘要）。 */
  function renderRosterCard(character) {
    const card = el("button", "sb-roster-card");
    card.type = "button";
    if (character.isPlayer) card.classList.add("is-player");
    if (character.alive === false) card.classList.add("is-dead");

    const head = el("div", "sb-roster-head");
    head.appendChild(renderAvatarNode("sb-avatar", character));

    const main = el("div", "sb-roster-main");
    const nameRow = el("div", "sb-roster-name-row");
    nameRow.appendChild(el("span", "sb-name", character.title));
    if (character.level.current.present) {
      const level = el("span", "sb-level", `Lv.${character.level.current.display}`);
      attachDenied(level, character.level.current);
      nameRow.appendChild(level);
      const bonusValue = character.level.bonus.present ? Number(character.level.bonus.value) : 0;
      if ((character.level.pendingLevels ?? 0) > 0 || bonusValue > 0) {
        nameRow.appendChild(el("span", "sb-bonus-dot"));
      }
    }
    if (character.isPlayer) nameRow.appendChild(el("span", "sb-player-badge", "主控"));
    if (character.unitTier === "secondary") {
      nameRow.appendChild(el("span", "sb-secondary-badge", "次级"));
    }
    if (typeof character.unitCount === "number" && character.unitCount > 1) {
      const countBadge = el("span", "sb-unit-count-badge", `×${character.unitCount}`);
      if (typeof character.swarmMultiplier === "number") {
        countBadge.title = `集群倍率 ×${character.swarmMultiplier}`;
      }
      nameRow.appendChild(countBadge);
    }
    if (character.alive === false) nameRow.appendChild(el("span", "sb-dead-badge", "已死亡"));
    const presence = el("span", "sb-presence");
    const presenceDot = el("span", "sb-presence-dot");
    if (character.appearance.display !== "在场") presenceDot.classList.add("is-background");
    presence.append(
      presenceDot,
      el("span", "sb-presence-text", character.appearance.present ? character.appearance.display : "后台"),
    );
    attachDenied(presence, character.appearance);
    nameRow.appendChild(presence);
    if (character.channel !== null) {
      nameRow.appendChild(el("span", "sb-channel-chip", `通话中 · ${character.channel.role}`));
    }
    main.appendChild(nameRow);
    head.appendChild(main);

    if (character.location.name.present) {
      const pill = el("span", "sb-loc-pill", character.location.name.display);
      attachDenied(pill, character.location.name);
      head.appendChild(pill);
    }
    card.appendChild(head);

    if (character.resources.length > 0) {
      const list = el("div", "sb-res-list");
      for (const resource of character.resources) list.appendChild(renderResourceBar(resource));
      card.appendChild(list);
    } else if (character.quickStats.length > 0) {
      const quick = el("div", "sb-quick-stats");
      for (const item of character.quickStats) {
        const cell = el("span", "sb-quick-stat");
        cell.appendChild(el("span", "sb-quick-label", item.label));
        const value = el("span", "sb-quick-value", item.display);
        attachDenied(value, item);
        cell.appendChild(value);
        quick.appendChild(cell);
      }
      card.appendChild(quick);
    }

    if (Array.isArray(character.statuses) && character.statuses.length > 0) {
      card.appendChild(renderStatusesStrip(character.statuses, { compact: true }));
    }

    card.appendChild(el("div", "sb-card-hint", SHEET_HINT_TEXT));
    card.onclick = () => openSheet("character", character.cid);
    return card;
  }

  function renderRoster(view) {
    const roster = el("div", "sb-roster");
    for (const character of view.characters) roster.appendChild(renderRosterCard(character));
    if (view.characters.length === 0) roster.appendChild(el("div", "status-empty", EMPTY_CHARACTERS_TEXT));
    return roster;
  }

  function renderAvatarNode(className, character) {
    const node = el("span", className);
    const runId = getState()?.runId ?? null;
    applyAvatarContent(node, {
      el,
      avatarUrl: sessionAvatarUrl(character.avatarFilename, runId),
      fallbackChar: character.avatarChar,
      alt: character.title || character.cid || "",
    });
    return node;
  }

  // ---- 底部区沿用的展开式基线卡（无模板时整区隐藏） ----

  function renderWorldCard(view) {
    const card = el("div", "sb-world-card");
    const active = activeCalendarOf(view.world.clock);
    const head = el("div", "sb-world-head");
    // 时间与时段是同一被遮蔽字段的两种呈现：整体挂揭示，避免只亮半边
    attachDenied(head, active);
    head.appendChild(el("div", "sb-clock", active.text));
    if (typeof active.period === "string" && active.period !== "") {
      head.appendChild(el("span", "sb-period-badge", active.period));
    }
    card.appendChild(head);
    if (view.world.customBlocks.length > 0) {
      const sections = el("div", "sb-custom-sections");
      for (const block of view.world.customBlocks) sections.appendChild(renderAuthorBlock(block));
      card.appendChild(sections);
    }
    return card;
  }

  function metaLine(character) {
    const meta = el("span", "sb-char-meta");
    let first = true;
    const push = (node) => {
      if (!first) meta.appendChild(el("span", null, " · "));
      first = false;
      meta.appendChild(node);
    };
    if (character.gender.present) push(attachDenied(el("span", null, character.gender.display), character.gender));
    if (character.age.present) push(attachDenied(el("span", null, character.age.display), character.age));
    if (character.level.current.present) {
      push(attachDenied(el("span", null, `Lv.${character.level.current.display}`), character.level.current));
    }
    return meta;
  }

  function renderCharacterHead(character) {
    const head = el("summary", "sb-char-head");
    const identity = el("span", "sb-char-identity");
    identity.appendChild(renderAvatarNode("sb-avatar", character));
    const wrap = el("span", "sb-char-name-wrap");
    const nameRow = el("span", "sb-char-name-row");
    nameRow.appendChild(el("span", "sb-char-name", character.title));
    nameRow.appendChild(el("span", "sb-cid", character.cid));
    if (character.isPlayer) nameRow.appendChild(el("span", "sb-player-badge", "主控"));
    if (character.unitTier === "secondary") {
      nameRow.appendChild(el("span", "sb-secondary-badge", "次级"));
    }
    if (typeof character.unitCount === "number" && character.unitCount > 1) {
      const countBadge = el("span", "sb-unit-count-badge", `×${character.unitCount}`);
      if (typeof character.swarmMultiplier === "number") {
        countBadge.title = `集群倍率 ×${character.swarmMultiplier}`;
      }
      nameRow.appendChild(countBadge);
    }
    if (character.alive === false) nameRow.appendChild(el("span", "sb-dead-badge", "已死亡"));
    const presence = el("span", "sb-presence");
    const presenceDot = el("span", "sb-presence-dot");
    if (character.appearance.display !== "在场") presenceDot.classList.add("is-background");
    presence.append(
      presenceDot,
      el("span", "sb-presence-text", character.appearance.present ? character.appearance.display : "后台"),
    );
    attachDenied(presence, character.appearance);
    nameRow.appendChild(presence);
    wrap.appendChild(nameRow);
    const meta = metaLine(character);
    if (meta.children.length > 0) wrap.appendChild(meta);
    if (character.personality.present) {
      wrap.appendChild(
        attachDenied(el("span", "sb-char-personality", character.personality.display), character.personality),
      );
    }
    identity.appendChild(wrap);

    const points = el("span", "sb-points");
    if (character.level.pendingLevels !== null && character.level.pendingLevels > 0) {
      points.appendChild(el("span", "sb-point-badge", `待兑现 ${character.level.pendingLevels} 级`));
    }
    if (character.level.bonus.present) {
      const bonus = el("span", "sb-point-badge", `余点 ${character.level.bonus.display}`);
      attachDenied(bonus, character.level.bonus);
      points.appendChild(bonus);
    }

    head.append(identity, points);
    return head;
  }

  function renderRelationsSection(character) {
    const details = el("details", "sb-section");
    details.appendChild(sectionHead("关系", character.relations.length));
    const content = sectionBody();
    for (const relation of character.relations) {
      const row = el("div", "sb-rel-row");
      row.appendChild(el("span", "sb-row-name", relation.name));
      if (relation.impression !== "") {
        row.appendChild(el("span", "sb-row-text", relation.impression));
      }
      attachDenied(row, relation);
      content.appendChild(row);
    }
    details.appendChild(content);
    return details;
  }

  function renderMemoriesSection(character) {
    const details = el("details", "sb-section");
    details.appendChild(sectionHead("长期记忆", character.memories.length));
    const content = sectionBody();
    for (const memory of character.memories) {
      const row = el("div", "sb-memory-row");
      const text = el("span", "sb-row-text", memory.text);
      attachDenied(text, memory);
      row.appendChild(text);
      content.appendChild(row);
    }
    details.appendChild(content);
    return details;
  }

  function renderToolsSection(character) {
    const details = el("details", "sb-section");
    details.appendChild(sectionHead("联络工具", character.tools.length));
    const content = sectionBody();
    for (const tool of character.tools) {
      const row = el("div", "sb-tool-row");
      row.appendChild(el("span", "sb-row-name", tool.name !== "" ? tool.name : "—"));
      const methods = tool.methods.length > 0 ? tool.methods.join("/") : "—";
      const reachable = tool.list.length > 0 ? tool.list.join("、") : "—";
      row.appendChild(el("span", "sb-row-muted", `方法 ${methods} · 可达 ${reachable}`));
      attachDenied(row, tool);
      content.appendChild(row);
    }
    details.appendChild(content);
    return details;
  }

  /** 角色持续状态徽章条：名称、层数 ×N（>1）、剩余时间/轮次短文、封锁行动强调与 tooltip。 */
  function renderStatusesStrip(statuses, { compact = false } = {}) {
    const strip = el("div", compact ? "sb-statuses sb-statuses--compact" : "sb-statuses");
    for (const status of statuses) {
      const chip = el("span", status.blocked ? "sb-status-chip sb-status-chip--blocked" : "sb-status-chip");
      if (typeof status.describe === "string" && status.describe !== "") {
        chip.title = status.describe;
        chip.setAttribute?.("title", status.describe);
      }
      chip.appendChild(el("span", "sb-status-name", status.name));
      if (typeof status.stacks === "number" && status.stacks > 1) {
        chip.appendChild(el("span", "sb-status-stacks", `×${status.stacks}`));
      }
      if (typeof status.durationText === "string" && status.durationText !== "") {
        chip.appendChild(el("span", "sb-status-duration", status.durationText));
      }
      strip.appendChild(chip);
    }
    return strip;
  }

  function renderSheetStatuses(character) {
    const section = el("div", "sb-sheet-section sb-sheet-statuses");
    section.appendChild(el("div", "sb-block-title", "持续状态"));
    section.appendChild(renderStatusesStrip(character.statuses));
    return section;
  }

  function renderCharacterBody(character) {
    const body = el("div", "sb-char-body");

    const chips = el("div", "sb-stat-chips");
    if (character.location.name.present) {
      chips.appendChild(renderChip("位置", character.location.name));
      if (character.location.level.present) {
        chips.appendChild(renderChip(LEVEL_LABEL, character.location.level));
      }
    }
    if (character.schedule.timer.present) chips.appendChild(renderChip("时钟", character.schedule.timer));
    if (character.schedule.group.present) chips.appendChild(renderChip("组", character.schedule.group));
    if (character.schedule.acted.present) chips.appendChild(renderChip("行动", character.schedule.acted));
    if (character.schedule.actionUsed.present) {
      chips.appendChild(renderChip("动作", character.schedule.actionUsed));
    }
    if (chips.children.length > 0) body.appendChild(chips);

    if (Array.isArray(character.statuses) && character.statuses.length > 0) {
      body.appendChild(renderStatusesStrip(character.statuses));
    }

    if (character.channel !== null) {
      const bar = el("div", "sb-channel-bar");
      bar.appendChild(el("span", null, `频道 ${String(character.channel.id)}`));
      bar.appendChild(el("span", null, ` · ${character.channel.role}`));
      for (const method of character.channel.methods) {
        bar.appendChild(el("span", "sb-channel-method", method));
      }
      attachDenied(bar, { path: character.channel.path, denied: character.channel.denied });
      body.appendChild(bar);
    }

    if (character.customBlocks.length > 0) {
      const sections = el("div", "sb-custom-sections");
      for (const block of character.customBlocks) sections.appendChild(renderAuthorBlock(block));
      body.appendChild(sections);
    }

    if (character.relations.length > 0) body.appendChild(renderRelationsSection(character));
    if (character.memories.length > 0) body.appendChild(renderMemoriesSection(character));
    if (character.tools.length > 0) body.appendChild(renderToolsSection(character));
    if (character.systemDetails.length > 0) {
      const details = el("details", "sb-section sb-system-section");
      details.appendChild(sectionHead(SYSTEM_SECTION_TITLE, character.systemDetails.length));
      details.appendChild(renderSystemDialogs(character));
      body.appendChild(details);
    }

    return body;
  }

  function renderSystemDialogs(character) {
    const content = sectionBody();
    for (const detail of character.systemDetails) {
      const row = el("div", "sb-detail-row");
      row.appendChild(el("span", "sb-row-name", detail.label));
      const value = el("span", "sb-row-text", detail.display);
      attachDenied(value, detail);
      row.appendChild(value);
      content.appendChild(row);
    }
    return content;
  }

  function renderCharacterCard(character) {
    const details = el("details", "sb-char-card");
    if (character.isPlayer) details.classList.add("is-player");
    if (character.alive === false) details.classList.add("is-dead");
    const remembered = charOpen.get(character.cid);
    details.open = remembered === undefined ? character.isPlayer : remembered;

    const head = renderCharacterHead(character);
    head.onclick = (event) => {
      event?.preventDefault?.(); // 显式记账并切换，避免与原生默认切换叠加
      const next = !details.open;
      details.open = next;
      charOpen.set(character.cid, next);
    };
    details.append(head, renderCharacterBody(character));
    return details;
  }

  /** 渲染基线状态栏（无模板时）。 */
  function renderBaseline(runId, view) {
    tree.style.display = "";
    if (runId === null || view.empty) {
      tree.appendChild(el("div", "status-empty", EMPTY_TEXT));
    } else if (zone === "side") {
      tree.appendChild(renderWorldBar(view));
      tree.appendChild(renderRoster(view));
    } else {
      tree.appendChild(renderWorldCard(view));
      const chars = el("div", "sb-chars");
      for (const character of view.characters) chars.appendChild(renderCharacterCard(character));
      if (view.characters.length === 0) chars.appendChild(el("div", "status-empty", EMPTY_CHARACTERS_TEXT));
      tree.appendChild(chars);
    }
    if (zone === "bottom") {
      root.style.display = "none";
    } else {
      root.style.display = "";
    }
  }

  // -------------------------------------------------------------------------
  // 完整详情弹窗（角色 / 世界）
  // -------------------------------------------------------------------------

  function mountOverlay(overlay) {
    if (typeof mountModal === "function") mountModal(overlay);
    else globalThis.document?.body?.appendChild(overlay);
  }

  function closeSheet() {
    if (sheet === null) return;
    const current = sheet;
    sheet = null;
    current.modal.close();
  }

  function openSheet(kind, cid) {
    const view = buildBaseline(getState() ?? {});
    closeSheet();
    const modal = createModal({
      el,
      title: kind === "world" ? "世界详情" : "角色详情",
      body: null,
      size: "lg",
    });
    modal.box.classList?.add?.("sb-sheet-modal");
    mountOverlay(modal.overlay);
    sheet = { kind, cid, modal };
    renderSheet(view);
  }

  /** 详情弹窗内容随视角/运行重渲；换 runId 由 render 关闭。 */
  function renderSheet(view) {
    if (sheet === null) return;
    const content = sheet.modal.content;
    content.textContent = "";
    if (sheet.kind === "world") {
      content.appendChild(renderWorldSheet(view.world));
      return;
    }
    const character = view.characters.find((item) => item.cid === sheet.cid);
    if (character === undefined) {
      closeSheet();
      return;
    }
    content.appendChild(renderCharacterSheet(character));
  }

  function renderSheetProfile(character) {
    const head = el("div", "sb-sheet-profile");
    if (character.alive === false) head.classList.add("is-dead");
    head.appendChild(renderAvatarNode("sb-avatar sb-sheet-avatar", character));

    const info = el("div", "sb-sheet-id");
    info.appendChild(el("div", "sb-sheet-name", character.title));

    const meta = el("div", "sb-sheet-meta");
    if (character.unitTier === "secondary") {
      meta.appendChild(el("span", "sb-secondary-badge", "次级"));
    }
    if (typeof character.unitCount === "number" && character.unitCount > 1) {
      const countBadge = el("span", "sb-unit-count-badge", `×${character.unitCount}`);
      if (typeof character.swarmMultiplier === "number") {
        countBadge.title = `集群倍率 ×${character.swarmMultiplier}`;
      }
      meta.appendChild(countBadge);
    }
    if (character.alive === false) meta.appendChild(el("span", "sb-dead-badge", "已死亡"));
    if (
      typeof character.swarmMultiplier === "number" &&
      (character.unitTier === "secondary" || (typeof character.unitCount === "number" && character.unitCount > 1))
    ) {
      meta.appendChild(el("span", "sb-sheet-meta-item", `集群倍率 ×${character.swarmMultiplier}`));
    }
    const pushMeta = (text, field) => {
      const item = el("span", "sb-sheet-meta-item", text);
      attachDenied(item, field);
      meta.appendChild(item);
    };
    if (character.gender.present) pushMeta(character.gender.display, character.gender);
    if (character.age.present) pushMeta(character.age.display, character.age);
    if (character.level.current.present) {
      pushMeta(`Lv.${character.level.current.display}`, character.level.current);
    }
    if (character.level.bonus.present) {
      pushMeta(`余点 ${character.level.bonus.display}`, character.level.bonus);
    }
    if (character.exp.present) pushMeta(`经验 ${character.exp.display}`, character.exp);
    if (character.appearance.present) pushMeta(character.appearance.display, character.appearance);
    if (character.channel !== null) {
      meta.appendChild(el("span", "sb-sheet-meta-item", `通话中 · ${character.channel.role}`));
    }
    if (meta.children.length > 0) info.appendChild(meta);

    if (character.location.name.present) {
      const loc = el("div", "sb-sheet-loc");
      loc.appendChild(el("span", "sb-sheet-loc-label", "地点"));
      loc.appendChild(
        attachDenied(el("span", "sb-loc-name", character.location.name.display), character.location.name),
      );
      if (character.location.level.present) {
        loc.appendChild(
          el("span", "sb-sheet-loc-level", ` · ${LEVEL_LABEL} ${character.location.level.display}`),
        );
      }
      info.appendChild(loc);
    }

    if (character.personality.present) {
      info.appendChild(
        attachDenied(el("div", "sb-sheet-personality", character.personality.display), character.personality),
      );
    }

    head.appendChild(info);
    return head;
  }

  function renderSheetResources(character) {
    const section = el("div", "sb-sheet-section sb-sheet-resources");
    section.appendChild(el("div", "sb-block-title", "资源"));
    const list = el("div", "sb-res-list sb-res-list--wide");
    for (const resource of character.resources) {
      const bar = renderResourceBar(resource, true);
      if (resource.initialized && resource.origin !== null) {
        bar.appendChild(el("span", "sb-res-origin", `基础 ${resource.origin}`));
      }
      list.appendChild(bar);
    }
    section.appendChild(list);
    return section;
  }

  function renderCharacterSheet(character) {
    const wrap = el("div", "sb-sheet");
    wrap.appendChild(renderSheetProfile(character));

    if (character.resources.length > 0) wrap.appendChild(renderSheetResources(character));

    if (Array.isArray(character.statuses) && character.statuses.length > 0) {
      wrap.appendChild(renderSheetStatuses(character));
    }

    if (character.customBlocks.length > 0) {
      const sections = el("div", "sb-custom-sections sb-sheet-sections");
      for (const block of character.customBlocks) sections.appendChild(renderAuthorBlock(block));
      wrap.appendChild(sections);
    }

    if (character.relations.length > 0) wrap.appendChild(renderRelationsSection(character));
    if (character.memories.length > 0) wrap.appendChild(renderMemoriesSection(character));
    if (character.tools.length > 0) wrap.appendChild(renderToolsSection(character));

    if (character.systemDetails.length > 0) {
      const system = el("details", "sb-section sb-system-section");
      system.open = false;
      system.appendChild(sectionHead(SYSTEM_SECTION_TITLE, character.systemDetails.length));
      system.appendChild(renderSystemDialogs(character));
      wrap.appendChild(system);
    }

    return wrap;
  }

  function renderWorldSheet(worldView) {
    const wrap = el("div", "sb-world-sheet");

    const clockView = worldView.clock;
    const active = activeCalendarOf(clockView);
    const calendars = visibleCalendarsOf(clockView);

    const head = el("div", "sb-world-sheet-head");
    const clock = el("span", "sb-clock sb-world-clock", active.text);
    attachDenied(clock, active);
    head.appendChild(clock);
    if (typeof active.period === "string" && active.period !== "") {
      head.appendChild(el("span", "sb-period-badge", active.period));
    }
    wrap.appendChild(head);

    // 多套可见历法：分段按钮组，点击实时切换侧栏与详卡展示的历法
    if (calendars.length > 1) {
      const tabs = el("div", "sb-calendar-tabs");
      tabs.setAttribute?.("role", "tablist");
      tabs.setAttribute?.("aria-label", CALENDAR_SWITCH_TEXT);
      for (const calendar of calendars) {
        const tab = el("button", "sb-calendar-tab", calendar.name);
        tab.type = "button";
        const selected = calendar.index === active.index;
        tab.setAttribute?.("role", "tab");
        tab.setAttribute?.("aria-selected", selected ? "true" : "false");
        if (selected) tab.classList.add("is-active");
        tab.onclick = (event) => {
          event?.stopPropagation?.();
          if (calendar.index === selectedCalendarIndex) return;
          selectedCalendarIndex = calendar.index;
          render();
        };
        tabs.appendChild(tab);
      }
      wrap.appendChild(tabs);
    }

    // 当前历法的分量明细（年/月/日/时/分/时段等，逐项走 denied 揭示）
    if (active.fields.length > 0) {
      const fields = el("div", "sb-calendar-fields");
      for (const field of active.fields) {
        const row = el("div", "sb-calendar-field");
        row.appendChild(el("span", "sb-calendar-field-name", field.name));
        const value = el("span", "sb-calendar-field-value", field.value);
        attachDenied(value, field);
        row.appendChild(value);
        fields.appendChild(row);
      }
      wrap.appendChild(fields);
    }

    // 底层绝对分钟：一切历法换算的共同基准（clock 被 denied 时整体模糊）
    if (clockView.clockMinutes !== null) {
      const absolute = el("div", "sb-clock-absolute", `绝对时钟：${clockView.clockMinutes} 分钟`);
      attachDenied(absolute, { path: clockView.clockPath, denied: clockView.clockDenied });
      wrap.appendChild(absolute);
    }

    if (worldView.clock.periods.length > 0) {
      const table = el("div", "sb-period-table");
      table.appendChild(el("div", "sb-block-title", "时段"));
      for (const row of worldView.clock.periods) {
        const line = el("div", "sb-period-row");
        line.appendChild(el("span", "sb-period-key", row.key));
        line.appendChild(el("span", "sb-period-range", `${pad2(row.from)}:00 – ${pad2(row.to)}:00`));
        table.appendChild(line);
      }
      wrap.appendChild(table);
    }

    if (worldView.customBlocks.length > 0) {
      const sections = el("div", "sb-custom-sections sb-sheet-sections");
      for (const block of worldView.customBlocks) sections.appendChild(renderAuthorBlock(block));
      wrap.appendChild(sections);
    } else {
      wrap.appendChild(el("div", "sb-empty-note", EMPTY_ITEMS_TEXT));
    }

    return wrap;
  }

  /** 当前变量模板（页面注入；缺省无模板回退实例形态）。 */
  function currentVarsTemplate() {
    if (typeof getVarsTemplate !== "function") return null;
    try {
      return getVarsTemplate() ?? null;
    } catch {
      return null;
    }
  }

  function buildBaseline(state) {
    return buildBaselineStatusView(
      {
        runId: state.runId ?? null,
        world: state.world,
        characters: state.characters,
        status: state.status,
        varsTemplate: currentVarsTemplate(),
      },
      mode.get(),
    );
  }

  function render() {
    const state = getState() ?? {};
    const runId = state.runId ?? null;
    const baseline = buildBaseline(state);
    renderModeFooter(baseline);

    const runChanged = runId !== lastRunId;
    if (runChanged) {
      lastRunId = runId;
      revealed.clear();
      collapsed.clear();
      expanded.clear();
      charOpen.clear();
      selectedCalendarIndex = 0;
      closeSheet();
    }
    const scrollTop = runChanged ? 0 : tree.scrollTop;

    // 模板区：有原始部件才展开（全是 condition 过滤 = 来自模板的空态，不回退基线）
    const template = typeof getTemplate === "function" ? (getTemplate() ?? null) : null;
    const rawParts = template?.zones?.[zone];
    const zoneParts = Array.isArray(rawParts) ? rawParts : [];
    let templateViews = null;
    if (zoneParts.length > 0) {
      const built = buildTemplateZones({
        template,
        world: state.world,
        characters: state.characters,
        status: state.status,
        mode: mode.get(),
      });
      templateViews = built[zone] ?? [];
    }

    tree.textContent = "";
    if (templateViews !== null) {
      const partsEl = ensureParts();
      partsEl.textContent = "";
      partsEl.style.display = "";
      for (const part of templateViews) {
        partsEl.appendChild(renderPart(part, { el, renderNode, revealed, onToggleReveal }));
      }
      tree.style.display = "none";
      if (zone === "bottom") {
        if (templateViews.length === 0) root.style.display = "none";
        else root.style.display = "";
      } else {
        root.style.display = "";
        if (templateViews.length === 0) {
          partsEl.appendChild(el("div", "status-empty", EMPTY_TEMPLATE_TEXT));
        }
      }
    } else {
      if (parts !== null) {
        parts.textContent = "";
        parts.style.display = "none";
      }
      renderBaseline(runId, baseline);
    }
    tree.scrollTop = scrollTop;

    // 已打开的详情弹窗随本次视图刷新（视角切换即时生效；runId 变化已关闭）
    renderSheet(baseline);
  }

  // 视角切换由订阅统一重渲（点击只改偏好，不重复手调 render）
  mode.subscribe(render);
  render();
  return { root, render };
}

/**
 * 极简 statusbar.json 模板编辑器（modal）：raw JSON 文本 → PUT /api/statusbar。
 *
 * 本地 JSON 解析错误显示在错误行、不发请求；保存失败显示服务端消息（400 校验 / 500
 * 文件损坏）。模板是无脚本 JSON：不做 eval、不把模板文本写入 innerHTML。
 * 打开时从 getTemplate 取当前模板预填；保存成功经 onSaved(data.zones) 交回页面刷新。
 *
 * 所有 DOM 构造与挂载经注入（mountModal / trackModal 可选）；import 期零副作用。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {(path: string, method?: string, body?: unknown) => Promise<any>} deps.api HTTP 助手
 * @param {() => object|null} [deps.getTemplate] 当前模板（预填 textarea）
 * @param {(overlay: any) => void} [deps.mountModal] 挂载入口（缺省 document.body）
 * @param {(overlay: any) => (() => void)|void} [deps.trackModal] 会话 modal 注册（返回 close）
 * @param {(zones: unknown) => void} [deps.onSaved] 保存成功回调
 * @returns {any} overlay（便于测试/调用方持有）
 */
export function openStatusTemplateEditor({ el, api, getTemplate, mountModal, trackModal, onSaved }) {
  const overlay = el("dialog", "modal-overlay");
  overlay.setAttribute("aria-label", "编辑状态栏布局");
  const box = el("div", "modal-box status-template-editor");
  box.appendChild(el("h3", null, "状态栏模板（statusbar.json）"));
  box.appendChild(
    el(
      "div",
      "muted",
      "zones.side / zones.bottom 为有序部件列表（menu / card / progress / text）；保存后立即重渲。模板是无脚本 JSON。",
    ),
  );

  const textarea = el("textarea", "state-editor-textarea");
  textarea.style.minHeight = "40vh"; // 模态框高度自适应时给编辑区一个可用下限
  const current = typeof getTemplate === "function" ? (getTemplate() ?? null) : null;
  textarea.value = JSON.stringify(current ?? { zones: { side: [], bottom: [] } }, null, 2);

  const errorLine = el("div", "line-error");
  const actions = el("div", "modal-actions");
  const saveBtn = el("button", "act", "保存");
  const cancelBtn = el("button", "act", "取消");
  actions.append(saveBtn, cancelBtn);
  box.append(textarea, errorLine, actions);
  overlay.appendChild(box);

  // 注册到会话 modal 生命周期（runId 变化统一关闭）；无 trackModal 时自己摘除
  const tracked = typeof trackModal === "function" ? trackModal(overlay) : null;
  let closed = false;
  let wiring = null;
  function close() {
    if (closed) return;
    closed = true;
    wiring?.dispose();
    if (overlay.open && typeof overlay.close === "function") overlay.close();
    if (typeof tracked === "function") tracked();
    else overlay.remove();
  }

  wiring = wireNativeDialog(overlay, {
    closeOnBackdrop: true,
    closeOnEsc: true,
    onClose: close,
  });
  cancelBtn.onclick = close;
  const supportsClosedBy =
    typeof globalThis.HTMLDialogElement === "function" &&
    "closedBy" in globalThis.HTMLDialogElement.prototype;
  if (!wiring.hasNativeDialog && !supportsClosedBy) {
    overlay.onclick = (event) => {
      if (event?.target === overlay) close();
    };
  }

  let saving = false;
  saveBtn.onclick = async () => {
    if (saving) return;
    errorLine.textContent = "";
    let parsed;
    try {
      parsed = JSON.parse(textarea.value);
    } catch (err) {
      errorLine.textContent = `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`;
      return;
    }
    const zones = parsed?.zones ?? parsed;
    saving = true;
    saveBtn.disabled = true;
    try {
      const data = await api("/api/statusbar", "PUT", { zones });
      const savedZones =
        data !== null && typeof data === "object" && data.zones !== undefined ? data.zones : zones;
      if (typeof onSaved === "function") onSaved(savedZones);
      close();
    } catch (err) {
      errorLine.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  };

  if (typeof mountModal === "function") mountModal(overlay);
  else globalThis.document?.body?.appendChild(overlay);
  wiring.open();
  if (wiring.hasNativeDialog && !overlay.open) {
    queueMicrotask(() => {
      if (!closed) wiring.open();
    });
  }
  return overlay;
}
