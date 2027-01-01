/**
 * 可复用数值路由字典编辑器 DOM 层（el 注入，import 期零副作用，零 innerHTML）。
 *
 * 支持两种模式：
 * - `scope = "world"`：世界页通用/跨角色路由工作区，含顶栏说明（「存在即生效，删除即失效；
 *   不含角色根的路径自动对所有启用对应键的角色生效」）、脏态徽记「未保存」、脏态联动「保存路由」按钮、
 *   新增路由按钮与原位校验/后端报错反馈条。
 * - `scope = "character"`：角色页表单内嵌「私有数值路由」区块（无独立保存钮），任意增删改
 *   实时触发 `onChange(getRoutes())` 驱动角色页自身脏态与统一保存按钮。
 *
 * 核心原则：存在即生效、移除即失效（不提供 enabled 开关）。
 * 暴露：{ root, load, getRoutes, isDirty, prefillRoute, validate, markSaved, save, dispose }。
 */
import { createButton, createInput, createSelect } from "../ui/index.js";

const ROUTE_MODES = ["intercept", "overflow"];
const ROUTE_DIRECTIONS = ["decrease", "increase", "both"];
const RESERVED_ROUTE_KEYS = new Set(["value", "tags", "detags", "extend_tags", "formula", "ref", "active_when"]);

const MODE_OPTIONS = [
  { value: "intercept", label: "intercept（拦截）" },
  { value: "overflow", label: "overflow（溢出）" },
];

const DIRECTION_OPTIONS = [
  { value: "decrease", label: "decrease（减少）" },
  { value: "increase", label: "increase（增加）" },
  { value: "both", label: "both（双向）" },
];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unwrapShell(value) {
  return isPlainObject(value) && Object.hasOwn(value, "value") ? value.value : value;
}

function isValidRouteId(key) {
  if (typeof key !== "string") return false;
  if (key.trim() === "" || key !== key.trim()) return false;
  if (key === "*" || RESERVED_ROUTE_KEYS.has(key)) return false;
  if (key.includes(".") || key.includes("[") || key.includes("]")) return false;
  if (/^\d+$/.test(key)) return false;
  return true;
}

function draftFromEntry(id, raw) {
  const rec = isPlainObject(raw) ? raw : {};
  const sourceRaw = unwrapShell(rec.source);
  const modeRaw = unwrapShell(rec.mode);
  const dirRaw = unwrapShell(rec.direction);
  const targetRaw = unwrapShell(rec.target);
  const threshRaw = unwrapShell(rec.threshold);
  const ratioRaw = unwrapShell(rec.ratio);
  const priorityRaw = unwrapShell(rec.priority);
  const describeRaw = unwrapShell(rec.describe);
  const activeWhenRaw = rec.active_when;
  const refRaw = rec.ref;

  return {
    id: String(id ?? ""),
    source: typeof sourceRaw === "string" ? sourceRaw : "",
    mode: ROUTE_MODES.includes(modeRaw) ? modeRaw : "intercept",
    direction: ROUTE_DIRECTIONS.includes(dirRaw) ? dirRaw : "decrease",
    target: typeof targetRaw === "string" ? targetRaw : "",
    threshold:
      typeof threshRaw === "number" && Number.isFinite(threshRaw)
        ? String(threshRaw)
        : typeof threshRaw === "string"
          ? threshRaw
          : "0",
    ratioText: typeof ratioRaw === "number" && Number.isFinite(ratioRaw) ? String(ratioRaw) : "",
    priorityText: typeof priorityRaw === "number" && Number.isFinite(priorityRaw) ? String(priorityRaw) : "",
    active_when: typeof activeWhenRaw === "string" ? activeWhenRaw : "",
    describe: typeof describeRaw === "string" ? describeRaw : "",
    ref: typeof refRaw === "string" ? refRaw : "",
  };
}

function entryObjectOfDraft(draft, { strict = false } = {}) {
  const out = {
    source: strict ? draft.source.trim() : draft.source,
    mode: draft.mode,
    direction: draft.direction,
    target: strict ? draft.target.trim() : draft.target,
    threshold: strict ? draft.threshold.trim() : draft.threshold,
  };
  const ratioTrimmed = draft.ratioText.trim();
  if (ratioTrimmed !== "") {
    const num = Number(ratioTrimmed);
    if (Number.isFinite(num)) out.ratio = num;
    else if (!strict) out.ratio = ratioTrimmed;
  }
  const priorityTrimmed = draft.priorityText.trim();
  if (priorityTrimmed !== "") {
    const num = Number(priorityTrimmed);
    if (Number.isFinite(num)) out.priority = num;
    else if (!strict) out.priority = priorityTrimmed;
  }
  const activeWhenTrimmed = draft.active_when.trim();
  if (activeWhenTrimmed !== "") out.active_when = activeWhenTrimmed;
  if (draft.describe !== "") out.describe = draft.describe;
  const refTrimmed = draft.ref.trim();
  if (refTrimmed !== "") out.ref = refTrimmed;
  return out;
}

function snapshotOf(drafts) {
  return JSON.stringify(
    drafts.map((d) => ({
      id: d.id,
      source: d.source,
      mode: d.mode,
      direction: d.direction,
      target: d.target,
      threshold: d.threshold,
      ratioText: d.ratioText,
      priorityText: d.priorityText,
      active_when: d.active_when,
      describe: d.describe,
      ref: d.ref,
    })),
  );
}

/** 规范化路由字典为与编辑器 `getRoutes()` 一致的纯对象快照（供角色页基线比对）。 */
export function normalizeRoutesMap(routesMap) {
  if (!isPlainObject(routesMap)) return {};
  const out = {};
  for (const [id, val] of Object.entries(routesMap)) {
    if (RESERVED_ROUTE_KEYS.has(id) || !isPlainObject(val)) continue;
    out[id] = entryObjectOfDraft(draftFromEntry(id, val), { strict: false });
  }
  return out;
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {"world"|"character"} [deps.scope="world"]
 * @param {(routes: Record<string, object>) => ({ok?: boolean, note?: string, error?: string}|void|Promise<...>)} [deps.onSave]
 * @param {(routes: Record<string, object>) => void} [deps.onChange]
 */
export function createRoutesEditor({ el, scope = "world", onSave, onChange } = {}) {
  const isWorld = scope !== "character";
  const root = el("div", `routes-editor routes-editor--${isWorld ? "world" : "character"}`);
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", isWorld ? "通用数值路由编辑器" : "私有数值路由编辑器");

  let drafts = [];
  let baselineSnapshot = snapshotOf(drafts);
  let saving = false;
  let disposed = false;
  let feedback = { tone: "", text: "" };

  // ---- 顶栏 / 操作区 ----
  const addBtn = createButton({
    el,
    label: "+ 新增路由",
    variant: "secondary",
    size: "sm",
    title: "新增一条数值路由规则",
    onClick: () => addRouteDraft(),
  });
  addBtn.classList.add("routes-add");

  let dirtyBadge = null;
  let saveBtn = null;

  if (isWorld) {
    const bar = el("div", "routes-bar");
    const barText = el("div", "routes-bar-text");
    barText.appendChild(el("strong", "routes-title", "通用数值路由"));
    barText.appendChild(
      el(
        "span",
        "routes-scope-hint",
        "存在即生效，删除即失效；不含角色根的路径自动对所有启用对应键的角色生效",
      ),
    );
    const actions = el("div", "routes-actions");
    dirtyBadge = el("span", "routes-dirty", "未保存");
    dirtyBadge.setAttribute("role", "status");
    dirtyBadge.hidden = true;
    saveBtn = createButton({
      el,
      label: "保存路由",
      variant: "primary",
      size: "sm",
      disabled: true,
      onClick: () => {
        void save();
      },
    });
    saveBtn.classList.add("routes-save");
    actions.append(addBtn, dirtyBadge, saveBtn);
    bar.append(barText, actions);
    root.appendChild(bar);
  } else {
    const charBar = el("div", "routes-char-bar");
    charBar.appendChild(
      el("span", "routes-scope-hint", "存在即生效，删除即失效；不含角色根的路径只对当前角色生效"),
    );
    charBar.appendChild(addBtn);
    root.appendChild(charBar);
  }

  const feedbackEl = el("div", "routes-feedback");
  feedbackEl.hidden = true;
  feedbackEl.setAttribute("role", "status");
  feedbackEl.setAttribute("aria-live", "polite");
  root.appendChild(feedbackEl);

  const listEl = el("div", "routes-list");
  root.appendChild(listEl);

  function setFeedback(tone, text) {
    feedback = { tone: tone ?? "", text: text ?? "" };
    feedbackEl.classList.remove("is-error", "is-success", "is-info");
    if (feedback.text === "") {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
      feedbackEl.setAttribute("role", "status");
      return;
    }
    const resolvedTone =
      feedback.tone === "error" || feedback.tone === "success" ? feedback.tone : "info";
    feedbackEl.hidden = false;
    feedbackEl.classList.add(`is-${resolvedTone}`);
    feedbackEl.setAttribute("role", resolvedTone === "error" ? "alert" : "status");
    feedbackEl.textContent = feedback.text;
  }

  function isDirty() {
    return snapshotOf(drafts) !== baselineSnapshot;
  }

  function syncControls() {
    const dirty = isDirty();
    if (dirtyBadge !== null) dirtyBadge.hidden = !dirty;
    if (saveBtn !== null) {
      saveBtn.disabled = saving || !dirty;
      saveBtn.classList?.toggle?.("is-busy", saving);
    }
  }

  function emitChange() {
    syncControls();
    if (!disposed && typeof onChange === "function") {
      onChange(getRoutes());
    }
  }

  function nextRouteId(preferred) {
    const used = new Set(drafts.map((d) => d.id.trim()).filter(Boolean));
    const base = typeof preferred === "string" && isValidRouteId(preferred.trim()) ? preferred.trim() : "";
    if (base !== "" && !used.has(base)) return base;
    if (base !== "") {
      let n = 2;
      while (used.has(`${base}_${n}`)) n += 1;
      return `${base}_${n}`;
    }
    let idx = drafts.length + 1;
    while (used.has(`route_${idx}`)) idx += 1;
    return `route_${idx}`;
  }

  function addRouteDraft(preset) {
    if (disposed) return null;
    const id = nextRouteId(preset?.routeId);
    const draft = draftFromEntry(id, {
      source: preset?.source ?? "",
      mode: preset?.mode ?? "intercept",
      direction: preset?.direction ?? "decrease",
      target: preset?.target ?? "",
      threshold: preset?.threshold ?? "0",
      ratio: preset?.ratio,
      priority: preset?.priority,
      active_when: preset?.active_when ?? "",
      describe: preset?.describe ?? "",
      ref: preset?.ref ?? "",
    });
    drafts.push(draft);
    setFeedback("", "");
    renderList();
    emitChange();
    return id;
  }

  function removeDraftAt(index) {
    if (disposed || index < 0 || index >= drafts.length) return;
    drafts.splice(index, 1);
    setFeedback("", "");
    renderList();
    emitChange();
  }

  function getRoutes() {
    const out = {};
    drafts.forEach((draft, index) => {
      const key = draft.id.trim() !== "" ? draft.id.trim() : `__draft_${index + 1}`;
      out[key] = entryObjectOfDraft(draft, { strict: false });
    });
    return out;
  }

  function validate() {
    const out = {};
    const seen = new Set();
    for (let i = 0; i < drafts.length; i++) {
      const draft = drafts[i];
      const routeId = draft.id.trim();
      const label = `第 ${i + 1} 条路由`;
      if (!isValidRouteId(routeId)) {
        return {
          ok: false,
          error: `${label}的路由 ID「${draft.id}」非法（须非空，不含 . / [ / ]、非纯数字、非 * 且不可用保留名）`,
        };
      }
      if (seen.has(routeId)) {
        return { ok: false, error: `路由 ID「${routeId}」重复` };
      }
      seen.add(routeId);

      const source = draft.source.trim();
      if (source === "") {
        return { ok: false, error: `路由「${routeId}」的 source 不能为空` };
      }
      if (source.includes("*")) {
        return { ok: false, error: `路由「${routeId}」的 source 不能包含 [*]` };
      }
      if (!ROUTE_MODES.includes(draft.mode)) {
        return { ok: false, error: `路由「${routeId}」的 mode 非法` };
      }
      if (!ROUTE_DIRECTIONS.includes(draft.direction)) {
        return { ok: false, error: `路由「${routeId}」的 direction 非法` };
      }
      const target = draft.target.trim();
      if (target === "") {
        return { ok: false, error: `路由「${routeId}」的 target 不能为空` };
      }
      if (target.includes("*")) {
        return { ok: false, error: `路由「${routeId}」的 target 不能包含 [*]` };
      }
      if (source === target) {
        return { ok: false, error: `路由「${routeId}」的 target 不能与 source 相同` };
      }
      const threshold = draft.threshold.trim();
      if (threshold === "") {
        return { ok: false, error: `路由「${routeId}」的 threshold 不能为空` };
      }
      const ratioText = draft.ratioText.trim();
      if (ratioText !== "") {
        const ratio = Number(ratioText);
        if (!Number.isFinite(ratio)) {
          return { ok: false, error: `路由「${routeId}」的倍率 ratio 必须是有限数字` };
        }
        if (draft.mode === "intercept" && !(ratio > 0)) {
          return { ok: false, error: `路由「${routeId}」为 intercept 模式时，ratio 必须大于 0` };
        }
        if (draft.mode === "overflow" && ratio === 0) {
          return { ok: false, error: `路由「${routeId}」为 overflow 模式时，ratio 不能为 0` };
        }
      }
      const priorityText = draft.priorityText.trim();
      if (priorityText !== "") {
        const priority = Number(priorityText);
        if (!Number.isFinite(priority)) {
          return { ok: false, error: `路由「${routeId}」的优先级 priority 必须是有限数字` };
        }
      }
      out[routeId] = entryObjectOfDraft(draft, { strict: true });
    }
    return { ok: true, routes: out };
  }

  function fieldWrap(labelText, control, options = {}) {
    const opts = typeof options === "boolean" ? { wide: options } : (options ?? {});
    const wrap = el("label", opts.wide ? "routes-field routes-field--wide" : "routes-field");
    wrap.appendChild(el("span", "routes-field-label", labelText));
    wrap.appendChild(control);
    if (typeof opts.hint === "string" && opts.hint.trim() !== "") {
      wrap.appendChild(el("span", "routes-field-hint", opts.hint));
    }
    return wrap;
  }

  function renderList() {
    listEl.textContent = "";
    if (drafts.length === 0) {
      listEl.appendChild(
        el(
          "div",
          "routes-empty",
          isWorld
            ? "暂无通用数值路由，点击「+ 新增路由」添加。"
            : "暂无私有数值路由，点击「+ 新增路由」添加。",
        ),
      );
      return;
    }

    drafts.forEach((draft, index) => {
      const card = el("div", "routes-card");
      card.setAttribute("data-route-index", String(index));

      const cardHead = el("div", "routes-card-head");
      const idInput = createInput({
        el,
        value: draft.id,
        placeholder: "shield_absorb",
        ariaLabel: "路由 ID",
        onInput: (value) => {
          draft.id = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      idInput.classList.add("routes-id-input");

      const removeBtn = createButton({
        el,
        label: "删除",
        variant: "danger",
        size: "sm",
        title: "删除此路由（移除即失效）",
        onClick: () => removeDraftAt(index),
      });
      removeBtn.classList.add("routes-remove");
      cardHead.append(
        fieldWrap("路由 ID", idInput, {
          hint: "唯一标识，如 shield_absorb、rage_absorb、damage_transfer",
        }),
        removeBtn,
      );

      const grid = el("div", "routes-card-grid");

      const sourceInput = createInput({
        el,
        value: draft.source,
        placeholder: "resources.HP.current",
        ariaLabel: "源路径",
        onInput: (value) => {
          draft.source = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      sourceInput.classList.add("routes-source-input");

      const modeSelect = createSelect({
        el,
        options: MODE_OPTIONS,
        value: draft.mode,
        ariaLabel: "路由模式",
        onChange: (value) => {
          draft.mode = ROUTE_MODES.includes(value) ? value : "intercept";
          setFeedback("", "");
          emitChange();
        },
      });
      modeSelect.classList.add("routes-mode-select");

      const dirSelect = createSelect({
        el,
        options: DIRECTION_OPTIONS,
        value: draft.direction,
        ariaLabel: "路由方向",
        onChange: (value) => {
          draft.direction = ROUTE_DIRECTIONS.includes(value) ? value : "decrease";
          setFeedback("", "");
          emitChange();
        },
      });
      dirSelect.classList.add("routes-direction-select");

      const targetInput = createInput({
        el,
        value: draft.target,
        placeholder: "resources.SHIELD.current",
        ariaLabel: "目标路径",
        onInput: (value) => {
          draft.target = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      targetInput.classList.add("routes-target-input");

      const thresholdInput = createInput({
        el,
        value: draft.threshold,
        placeholder: "0",
        ariaLabel: "阈值",
        onInput: (value) => {
          draft.threshold = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      thresholdInput.classList.add("routes-threshold-input");

      const ratioInput = createInput({
        el,
        type: "number",
        step: "any",
        value: draft.ratioText,
        placeholder: "1",
        ariaLabel: "倍率",
        onInput: (value) => {
          draft.ratioText = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      ratioInput.classList.add("routes-ratio-input");

      const priorityInput = createInput({
        el,
        type: "number",
        step: "any",
        value: draft.priorityText,
        placeholder: "0",
        ariaLabel: "优先级",
        onInput: (value) => {
          draft.priorityText = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      priorityInput.classList.add("routes-priority-input");

      const activeWhenInput = createInput({
        el,
        value: draft.active_when,
        placeholder: "resources.SHIELD.current > 0",
        ariaLabel: "条件存续",
        onInput: (value) => {
          draft.active_when = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      activeWhenInput.classList.add("routes-active-when-input");

      const describeInput = createInput({
        el,
        value: draft.describe,
        placeholder: "说明该路由用途",
        ariaLabel: "路由说明",
        onInput: (value) => {
          draft.describe = String(value ?? "");
          setFeedback("", "");
          emitChange();
        },
      });
      describeInput.classList.add("routes-describe-input");

      grid.append(
        fieldWrap("源路径 source", sourceInput, {
          hint: "支持相对路径（resources.HP.current）或跨角色绝对路径（characters.C1.resources.HP.current）",
        }),
        fieldWrap("目标路径 target", targetInput, {
          hint: "支持相对路径（resources.SHIELD.current）或跨角色绝对路径（characters.C2.resources.HP.current）",
        }),
        fieldWrap("模式 mode", modeSelect),
        fieldWrap("方向 direction", dirSelect),
        fieldWrap("阈值 threshold", thresholdInput, {
          hint: "支持数值（如 0）或路径（如 resources.HP.max）",
        }),
        fieldWrap("倍率 ratio（可选，默认 1）", ratioInput),
        fieldWrap("优先级 priority（可选，默认 0）", priorityInput),
        fieldWrap("条件存续 active_when（可选）", activeWhenInput, {
          wide: true,
          hint: "无骰子布尔表达式，满足时该路由生效，留空则常驻生效",
        }),
        fieldWrap("说明 describe（可选）", describeInput, true),
      );

      card.append(cardHead, grid);
      listEl.appendChild(card);
    });
  }

  function load(routesMap) {
    if (disposed) return;
    const raw =
      isPlainObject(routesMap) &&
      Object.keys(routesMap).length === 1 &&
      Object.hasOwn(routesMap, "routes") &&
      isPlainObject(routesMap.routes) &&
      !Object.hasOwn(routesMap.routes, "source")
        ? routesMap.routes
        : routesMap;
    drafts = isPlainObject(raw)
      ? Object.entries(raw)
          .filter(([key, val]) => !RESERVED_ROUTE_KEYS.has(key) && isPlainObject(val))
          .map(([id, val]) => draftFromEntry(id, val))
      : [];
    baselineSnapshot = snapshotOf(drafts);
    setFeedback("", "");
    renderList();
    syncControls();
  }

  function markSaved() {
    baselineSnapshot = snapshotOf(drafts);
    syncControls();
  }

  async function save() {
    if (disposed || !isWorld || saving || !isDirty()) return;
    const check = validate();
    if (!check.ok) {
      setFeedback("error", check.error ?? "路由校验失败");
      return;
    }
    if (typeof onSave !== "function") {
      markSaved();
      setFeedback("success", "已保存");
      return;
    }
    saving = true;
    syncControls();
    try {
      const result = await onSave(check.routes);
      if (disposed) return;
      if (result && result.ok === false) {
        setFeedback("error", result.error ?? "保存失败");
        return;
      }
      markSaved();
      setFeedback("success", result?.note ?? "已保存，修改在新会话生效");
    } catch (err) {
      if (disposed) return;
      setFeedback("error", `保存失败：${err?.message ?? String(err)}`);
    } finally {
      saving = false;
      syncControls();
    }
  }

  function prefillRoute(draft) {
    const id = addRouteDraft(draft ?? {});
    const lastCard = listEl.children?.[listEl.children.length - 1];
    const focusEl = lastCard?.querySelector?.(".routes-source-input") ?? lastCard?.querySelector?.(".routes-id-input");
    focusEl?.focus?.();
    return id;
  }

  function dispose() {
    disposed = true;
  }

  renderList();
  syncControls();

  return {
    root,
    load,
    getRoutes,
    isDirty,
    prefillRoute,
    validate,
    markSaved,
    save,
    dispose,
  };
}
