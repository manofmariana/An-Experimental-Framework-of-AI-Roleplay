/**
 * 世界页核心设定编辑器 DOM 层（el 注入，import 期零副作用，零 innerHTML）。
 *
 * 承载 4 张独立包基线配置卡片：
 * 1. 初始世界与公共动作（world.json）：时钟、公共动作列表、扩展初值 JSON，自动保留 routes 与 time 兄弟字段；
 * 2. 数值规则（effects.json）：patterns 键值对增删改与命名捕获组/正则预检；
 * 3. 进度与升级（progression.json）：启用/禁用开关、默认模板、经验曲线与加点目标表；
 * 4. 突发公式（incident.json）：d.method 与 7 段 expr/consts 编辑、恢复默认标定并保留注释字段。
 *
 * 每卡独立「保存」「还原」与原位校验反馈条；暴露 { root, load, syncRoutesFromWorld, isDirty, dispose }。
 */
import { createButton, createInput, createSelect, createSwitch } from "../ui/index.js";
import {
  INCIDENT_FORMULA_SPECS,
  createDefaultIncidentDraft,
  createDefaultProgressionDraft,
  createEffectsDraft,
  createEmptyEffectPatternDraft,
  createEmptyWorldActionDraft,
  createIncidentDraft,
  createProgressionDraft,
  createWorldInstanceDraft,
  serializeEffectsDraft,
  serializeIncidentDraft,
  serializeProgressionDraft,
  serializeWorldInstanceDraft,
  snapshotEffectsDraft,
  snapshotIncidentDraft,
  snapshotProgressionDraft,
  snapshotWorldInstanceDraft,
  syncWorldDraftRoutes,
} from "./world-core-model.js";

const TARGET_ALIVE_OPTIONS = [
  { value: "", label: "默认（alive）" },
  { value: "alive", label: "仅存活（alive）" },
  { value: "dead", label: "仅死亡（dead）" },
  { value: "any", label: "不限（any）" },
];

const EFFECT_FLAGS_OPTIONS = [
  { value: "", label: "默认（区分大小写）" },
  { value: "i", label: "忽略大小写（i）" },
];

const DOWNGRADE_OPTIONS = [
  { value: "keep", label: "keep（保留已升级等级，不重发）" },
  { value: "regrant", label: "regrant（随等级下降，重修可重发）" },
];

const ALLOC_MODE_OPTIONS = [
  { value: "fixed", label: "fixed（固定增量）" },
  { value: "dice", label: "dice（掷骰公式）" },
];

const INCIDENT_METHOD_OPTIONS = [
  { value: "log_ratio", label: "log_ratio（数量级比值，推荐）" },
  { value: "absolute_diff", label: "absolute_diff（绝对差值，备用）" },
];

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function makeCardFeedback(el) {
  const root = el("div", "world-core-feedback");
  root.hidden = true;
  root.setAttribute("role", "status");
  root.setAttribute("aria-live", "polite");

  function set(message, tone = "info") {
    root.hidden = false;
    root.classList.remove("is-info", "is-success", "is-error");
    root.classList.add(`is-${tone}`);
    root.setAttribute("role", tone === "error" ? "alert" : "status");
    root.textContent = message ?? "";
  }

  return {
    root,
    clear() {
      root.hidden = true;
      root.textContent = "";
      root.classList.remove("is-info", "is-success", "is-error");
    },
    info: (msg) => set(msg, "info"),
    ok: (msg) => set(msg, "success"),
    error: (msg) => set(msg, "error"),
  };
}

function makeField(el, labelText, control, hintText = "") {
  const wrap = el("label", "world-core-field");
  const label = el("span", "world-core-field-label", labelText);
  wrap.append(label, control);
  if (hintText !== "") {
    wrap.appendChild(el("span", "world-core-field-hint", hintText));
  }
  return wrap;
}

function makeTextarea(el, value, options = {}) {
  const node = el("textarea", "of-input world-core-textarea");
  node.value = String(value ?? "");
  node.rows = options.rows ?? 4;
  node.spellcheck = false;
  if (options.placeholder) node.placeholder = options.placeholder;
  if (options.ariaLabel) node.setAttribute("aria-label", options.ariaLabel);
  if (options.onInput) node.oninput = () => options.onInput(node.value);
  return node;
}

function makeCardShell(el, { title, subtitle, extraActions = [], onSave, onReset }) {
  const section = el("section", "world-core-card");
  const head = el("header", "world-core-card-head");
  const meta = el("div", "world-core-card-meta");
  const titleRow = el("div", "world-core-card-title-row");
  titleRow.appendChild(el("h3", "world-core-card-title", title));
  const dirtyBadge = el("span", "world-core-dirty", "未保存");
  dirtyBadge.hidden = true;
  titleRow.appendChild(dirtyBadge);
  meta.append(titleRow, el("p", "world-core-card-subtitle", subtitle));

  const actions = el("div", "world-core-card-actions");
  for (const btn of extraActions) actions.appendChild(btn);
  const resetBtn = createButton({
    el,
    label: "还原",
    variant: "ghost",
    size: "sm",
    onClick: () => onReset(),
  });
  const saveBtn = createButton({
    el,
    label: "保存",
    variant: "primary",
    size: "sm",
    onClick: () => void onSave(),
  });
  actions.append(resetBtn, saveBtn);
  head.append(meta, actions);

  const feedback = makeCardFeedback(el);
  const body = el("div", "world-core-card-body");
  section.append(head, feedback.root, body);

  function setDirty(dirty, saving = false) {
    dirtyBadge.hidden = !dirty;
    resetBtn.disabled = saving || !dirty;
    saveBtn.disabled = saving || !dirty;
    section.classList.toggle("is-dirty", dirty);
  }

  return { section, body, feedback, saveBtn, resetBtn, setDirty };
}

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(world: Record<string, unknown>) => Promise<{ok: boolean, world?: Record<string, unknown>, note?: string, error?: string}>} deps.onSaveWorld
 * @param {(effects: Record<string, unknown>) => Promise<{ok: boolean, effects?: Record<string, unknown>, note?: string, error?: string}>} deps.onSaveEffects
 * @param {(progression: Record<string, unknown> | null) => Promise<{ok: boolean, progression?: Record<string, unknown> | null, note?: string, error?: string}>} deps.onSaveProgression
 * @param {(incident: Record<string, unknown>) => Promise<{ok: boolean, incident?: Record<string, unknown>, note?: string, error?: string}>} deps.onSaveIncident
 */
export function createWorldCoreEditor({ el, onSaveWorld, onSaveEffects, onSaveProgression, onSaveIncident }) {
  const root = el("div", "world-core-editor");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "世界包核心设定");

  let disposed = false;
  let worldBase = createWorldInstanceDraft({});
  let worldDraft = cloneJson(worldBase);
  let worldSnap = snapshotWorldInstanceDraft(worldBase);
  let worldExists = false;

  let effectsBase = createEffectsDraft({});
  let effectsDraft = cloneJson(effectsBase);
  let effectsSnap = snapshotEffectsDraft(effectsBase);

  let progBase = createProgressionDraft(null);
  let progDraft = cloneJson(progBase);
  let progSnap = snapshotProgressionDraft(progBase);

  let incidentBase = createIncidentDraft(null);
  let incidentDraft = cloneJson(incidentBase);
  let incidentSnap = snapshotIncidentDraft(incidentBase);

  const isWorldDirty = () => snapshotWorldInstanceDraft(worldDraft) !== worldSnap;
  const isEffectsDirty = () => snapshotEffectsDraft(effectsDraft) !== effectsSnap;
  const isProgDirty = () => snapshotProgressionDraft(progDraft) !== progSnap;
  const isIncidentDirty = () => snapshotIncidentDraft(incidentDraft) !== incidentSnap;

  function refreshAllDirty() {
    worldCard.setDirty(isWorldDirty(), worldSaving);
    effectsCard.setDirty(isEffectsDirty(), effectsSaving);
    progCard.setDirty(isProgDirty(), progSaving);
    incidentCard.setDirty(isIncidentDirty(), incidentSaving);
  }

  // -------------------------------------------------------------------------
  // Card 1: 初始世界与公共动作（world.json）
  // -------------------------------------------------------------------------

  let worldSaving = false;
  const worldCard = makeCardShell(el, {
    title: "初始世界与公共动作（world.json）",
    subtitle: "设置初始时钟、公共动作列表与世界扩展初值；保存时自动保留 routes 数值路由与 time 兄弟字段。",
    onReset: () => {
      worldDraft = cloneJson(worldBase);
      worldCard.feedback.clear();
      renderWorldBody();
      refreshAllDirty();
    },
    onSave: async () => {
      if (worldSaving) return;
      const serialized = serializeWorldInstanceDraft(worldDraft);
      if (!serialized.ok) {
        worldCard.feedback.error(serialized.error);
        return;
      }
      worldSaving = true;
      worldCard.setDirty(isWorldDirty(), true);
      try {
        const res = await onSaveWorld(serialized.world);
        if (disposed) return;
        if (!res?.ok) {
          worldCard.feedback.error(res?.error ?? "保存失败");
          return;
        }
        worldExists = true;
        worldBase = createWorldInstanceDraft(res.world ?? serialized.world);
        worldDraft = cloneJson(worldBase);
        worldSnap = snapshotWorldInstanceDraft(worldBase);
        worldCard.feedback.ok(res.note ?? "已保存，修改在新会话生效");
        renderWorldBody();
      } catch (err) {
        if (!disposed) worldCard.feedback.error(`保存失败：${err?.message ?? String(err)}`);
      } finally {
        worldSaving = false;
        if (!disposed) refreshAllDirty();
      }
    },
  });

  function renderWorldBody() {
    const body = worldCard.body;
    body.textContent = "";

    const topGrid = el("div", "world-core-grid");
    const clockInput = createInput({
      el,
      value: worldDraft.clockText,
      type: "number",
      min: "0",
      step: "1",
      ariaLabel: "初始时钟（分钟）",
      onInput: (val) => {
        worldDraft.clockText = val;
        worldCard.feedback.clear();
        worldCard.setDirty(isWorldDirty(), worldSaving);
      },
    });
    topGrid.appendChild(
      makeField(el, "初始时钟 time.clock（分钟）", clockInput, "非负安全整数；如 0 表示开局第 0 分钟。"),
    );

    const statusNotes = [];
    statusNotes.push(worldExists ? "当前存在 world.json" : "尚未落盘 world.json（保存即创建）");
    if (worldDraft.hasRoutesKey) {
      const routeCount =
        worldDraft.routes && typeof worldDraft.routes === "object" && !Array.isArray(worldDraft.routes)
          ? Object.keys(worldDraft.routes).length
          : 0;
      statusNotes.push(`保留通用路由 ${routeCount} 条`);
    }
    const timeExtraKeys = Object.keys(worldDraft.timeExtras ?? {});
    if (timeExtraKeys.length > 0) {
      statusNotes.push(`保留 time 兄弟字段：${timeExtraKeys.join(", ")}`);
    }
    const infoChip = el("div", "world-core-meta-pill", statusNotes.join(" · "));
    topGrid.appendChild(infoChip);
    body.appendChild(topGrid);

    // 公共动作列表
    const actionsSection = el("div", "world-core-subsection");
    const actionsHead = el("div", "world-core-subsection-head");
    actionsHead.appendChild(el("strong", "world-core-subsection-title", `公共动作（${worldDraft.actions.length}）`));
    actionsHead.appendChild(
      createButton({
        el,
        label: "+ 新增公共动作",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          worldDraft.actions.push(createEmptyWorldActionDraft(worldDraft.actions));
          worldDraft.hasActionsKey = true;
          worldCard.feedback.clear();
          renderWorldBody();
          worldCard.setDirty(isWorldDirty(), worldSaving);
        },
      }),
    );
    actionsSection.appendChild(actionsHead);

    if (worldDraft.actions.length === 0) {
      actionsSection.appendChild(
        el(
          "div",
          "world-core-empty",
          "暂无公共动作（如需在 world.json 配置公共动作，请先确保变量模板声明了 world.actions）。",
        ),
      );
    } else {
      const list = el("div", "world-core-list");
      worldDraft.actions.forEach((act, idx) => {
        const item = el("div", "world-core-subcard");
        const itemHead = el("div", "world-core-subcard-head");
        const isRef = act?.rawMeta?.ref !== undefined;
        itemHead.appendChild(
          el(
            "span",
            "world-core-subcard-title",
            isRef ? `动作引用 #${idx + 1}（${String(act.rawMeta.ref)}）` : `公共动作 #${idx + 1}：${act.name || act.id || "未命名"}`,
          ),
        );
        itemHead.appendChild(
          createButton({
            el,
            label: "删除",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              worldDraft.actions.splice(idx, 1);
              worldCard.feedback.clear();
              renderWorldBody();
              worldCard.setDirty(isWorldDirty(), worldSaving);
            },
          }),
        );
        item.appendChild(itemHead);

        if (isRef) {
          item.appendChild(
            el("div", "world-core-field-hint", "此条目使用 ref 覆盖引用，保存时将原样保留其结构。"),
          );
        } else {
          const grid = el("div", "world-core-grid");
          grid.append(
            makeField(
              el,
              "ID（唯一）",
              createInput({
                el,
                value: act.id,
                placeholder: "attack",
                onInput: (val) => {
                  act.id = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
            makeField(
              el,
              "名称（唯一）",
              createInput({
                el,
                value: act.name,
                placeholder: "攻击",
                onInput: (val) => {
                  act.name = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
            makeField(
              el,
              "目标存活约束",
              createSelect({
                el,
                options: TARGET_ALIVE_OPTIONS,
                value: act.targetAlive,
                onChange: (val) => {
                  act.targetAlive = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
            makeField(
              el,
              "所需能力（逗号分隔）",
              createInput({
                el,
                value: act.requiredAbilitiesText,
                placeholder: "例如：strike, sight",
                onInput: (val) => {
                  act.requiredAbilitiesText = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
          );
          const switches = el("div", "world-core-switch-row");
          switches.append(
            createSwitch({
              el,
              label: "群组动作（group）",
              checked: act.group === true,
              onChange: (checked) => {
                act.group = checked;
                worldCard.setDirty(isWorldDirty(), worldSaving);
              },
            }).root,
            createSwitch({
              el,
              label: "需要目标（requires_target）",
              checked: act.requires_target !== false,
              onChange: (checked) => {
                act.requires_target = checked;
                worldCard.setDirty(isWorldDirty(), worldSaving);
              },
            }).root,
            createSwitch({
              el,
              label: "消耗行动位（consumes_action_slot）",
              checked: act.consumes_action_slot !== false,
              onChange: (checked) => {
                act.consumes_action_slot = checked;
                worldCard.setDirty(isWorldDirty(), worldSaving);
              },
            }).root,
          );
          item.append(
            grid,
            switches,
            makeField(
              el,
              "描述（description）",
              createInput({
                el,
                value: act.description,
                onInput: (val) => {
                  act.description = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
            makeField(
              el,
              "提示文案（notice）",
              createInput({
                el,
                value: act.notice,
                onInput: (val) => {
                  act.notice = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
          );
          const jsonGrid = el("div", "world-core-grid");
          jsonGrid.append(
            makeField(
              el,
              "输入绑定 inputs（JSON 数组）",
              makeTextarea(el, act.inputsText, {
                rows: 4,
                onInput: (val) => {
                  act.inputsText = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
            makeField(
              el,
              "阶段管线 stages（非空 JSON 数组）",
              makeTextarea(el, act.stagesText, {
                rows: 4,
                onInput: (val) => {
                  act.stagesText = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
          );
          item.append(
            jsonGrid,
            makeField(
              el,
              "选择器 selectors（可选 JSON 数组，留空省略）",
              makeTextarea(el, act.selectorsText, {
                rows: 2,
                onInput: (val) => {
                  act.selectorsText = val;
                  worldCard.setDirty(isWorldDirty(), worldSaving);
                },
              }),
            ),
          );
        }
        list.appendChild(item);
      });
      actionsSection.appendChild(list);
    }
    body.appendChild(actionsSection);

    // 扩展初值 JSON
    body.appendChild(
      makeField(
        el,
        "其余世界扩展初值 JSON（如 calendars 及自定义作者分支）",
        makeTextarea(el, worldDraft.extrasText, {
          rows: 6,
          ariaLabel: "世界扩展初值 JSON",
          onInput: (val) => {
            worldDraft.extrasText = val;
            worldCard.feedback.clear();
            worldCard.setDirty(isWorldDirty(), worldSaving);
          },
        }),
        "time、actions、routes 由专用表单/页签管理，请勿重复写入此 JSON。",
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Card 2: 数值规则（effects.json）
  // -------------------------------------------------------------------------

  let effectsSaving = false;
  const effectsCard = makeCardShell(el, {
    title: "数值规则（effects.json）",
    subtitle: "管理扫描规则 patterns（须含命名捕获组 stat / op / value，可选 percent / cond）。",
    extraActions: [
      createButton({
        el,
        label: "+ 新增规则",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          effectsDraft.patterns.push(createEmptyEffectPatternDraft(effectsDraft.patterns));
          effectsCard.feedback.clear();
          renderEffectsBody();
          effectsCard.setDirty(isEffectsDirty(), effectsSaving);
        },
      }),
    ],
    onReset: () => {
      effectsDraft = cloneJson(effectsBase);
      effectsCard.feedback.clear();
      renderEffectsBody();
      refreshAllDirty();
    },
    onSave: async () => {
      if (effectsSaving) return;
      const serialized = serializeEffectsDraft(effectsDraft);
      if (!serialized.ok) {
        effectsCard.feedback.error(serialized.error);
        return;
      }
      effectsSaving = true;
      effectsCard.setDirty(isEffectsDirty(), true);
      try {
        const res = await onSaveEffects(serialized.effects);
        if (disposed) return;
        if (!res?.ok) {
          effectsCard.feedback.error(res?.error ?? "保存失败");
          return;
        }
        effectsBase = createEffectsDraft(res.effects ?? serialized.effects);
        effectsDraft = cloneJson(effectsBase);
        effectsSnap = snapshotEffectsDraft(effectsBase);
        effectsCard.feedback.ok(res.note ?? "已保存，修改在新会话生效");
        renderEffectsBody();
      } catch (err) {
        if (!disposed) effectsCard.feedback.error(`保存失败：${err?.message ?? String(err)}`);
      } finally {
        effectsSaving = false;
        if (!disposed) refreshAllDirty();
      }
    },
  });

  function renderEffectsBody() {
    const body = effectsCard.body;
    body.textContent = "";
    const groupCount = Object.keys(effectsDraft.groups ?? {}).length;
    if (groupCount > 0) {
      body.appendChild(
        el("div", "world-core-meta-pill", `已保留 groups 分类策略 ${groupCount} 项（保存时原样回写）。`),
      );
    }
    if (effectsDraft.patterns.length === 0) {
      body.appendChild(el("div", "world-core-empty", "当前无扫描规则（空注册表）。点击右上「+ 新增规则」添加。"));
      return;
    }
    const list = el("div", "world-core-list");
    effectsDraft.patterns.forEach((pat, idx) => {
      const card = el("div", "world-core-subcard");
      const head = el("div", "world-core-subcard-head");
      head.appendChild(el("span", "world-core-subcard-title", `规则 #${idx + 1}：${pat.key || "未命名"}`));
      head.appendChild(
        createButton({
          el,
          label: "删除",
          variant: "ghost",
          size: "sm",
          onClick: () => {
            effectsDraft.patterns.splice(idx, 1);
            effectsCard.feedback.clear();
            renderEffectsBody();
            effectsCard.setDirty(isEffectsDirty(), effectsSaving);
          },
        }),
      );
      const grid = el("div", "world-core-grid");
      grid.append(
        makeField(
          el,
          "规则键名（key）",
          createInput({
            el,
            value: pat.key,
            placeholder: "buff",
            onInput: (val) => {
              pat.key = val;
              effectsCard.feedback.clear();
              effectsCard.setDirty(isEffectsDirty(), effectsSaving);
            },
          }),
        ),
        makeField(
          el,
          "正则标志（flags）",
          createSelect({
            el,
            options: EFFECT_FLAGS_OPTIONS,
            value: pat.flags,
            onChange: (val) => {
              pat.flags = val === "i" ? "i" : "";
              effectsCard.setDirty(isEffectsDirty(), effectsSaving);
            },
          }),
        ),
      );
      const regexInput = createInput({
        el,
        value: pat.regex,
        placeholder: "(?<stat>...) (?<op>...) (?<value>...)",
        onInput: (val) => {
          pat.regex = val;
          effectsCard.feedback.clear();
          effectsCard.setDirty(isEffectsDirty(), effectsSaving);
        },
      });
      regexInput.classList.add("world-core-mono");
      card.append(
        head,
        grid,
        makeField(
          el,
          "正则表达式（regex）",
          regexInput,
          "必须包含 (?<stat>...)、(?<op>...)、(?<value>...)，可选 (?<percent>%) 与 (?<cond>...)。",
        ),
      );
      list.appendChild(card);
    });
    body.appendChild(list);
  }

  // -------------------------------------------------------------------------
  // Card 3: 进度与升级（progression.json）
  // -------------------------------------------------------------------------

  let progSaving = false;
  const progCard = makeCardShell(el, {
    title: "进度与升级（progression.json）",
    subtitle: "启用后按经验曲线与加点目标结算升级；关闭并保存将删除 progression.json 禁用升级机制。",
    extraActions: [
      createButton({
        el,
        label: "填充默认模板",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          progDraft = createDefaultProgressionDraft();
          progCard.feedback.info("已填充默认升级模板，请按世界变量路径调整后保存。");
          renderProgBody();
          progCard.setDirty(isProgDirty(), progSaving);
        },
      }),
    ],
    onReset: () => {
      progDraft = cloneJson(progBase);
      progCard.feedback.clear();
      renderProgBody();
      refreshAllDirty();
    },
    onSave: async () => {
      if (progSaving) return;
      const serialized = serializeProgressionDraft(progDraft);
      if (!serialized.ok) {
        progCard.feedback.error(serialized.error);
        return;
      }
      progSaving = true;
      progCard.setDirty(isProgDirty(), true);
      try {
        const res = await onSaveProgression(serialized.progression);
        if (disposed) return;
        if (!res?.ok) {
          progCard.feedback.error(res?.error ?? "保存失败");
          return;
        }
        progBase = createProgressionDraft(res.progression ?? serialized.progression);
        progDraft = cloneJson(progBase);
        progSnap = snapshotProgressionDraft(progBase);
        progCard.feedback.ok(res.note ?? "已保存，修改在新会话生效");
        renderProgBody();
      } catch (err) {
        if (!disposed) progCard.feedback.error(`保存失败：${err?.message ?? String(err)}`);
      } finally {
        progSaving = false;
        if (!disposed) refreshAllDirty();
      }
    },
  });

  function renderProgBody() {
    const body = progCard.body;
    body.textContent = "";

    const toggle = createSwitch({
      el,
      label: progDraft.enabled ? "已启用升级与进度配置" : "未启用（保存将删除 progression.json）",
      checked: progDraft.enabled === true,
      onChange: (checked) => {
        progDraft.enabled = checked;
        progCard.feedback.clear();
        renderProgBody();
        progCard.setDirty(isProgDirty(), progSaving);
      },
    });
    body.appendChild(toggle.root);

    if (!progDraft.enabled) {
      body.appendChild(
        el("div", "world-core-empty", "升级机制当前已关闭。开启开关或点击「填充默认模板」即可配置经验曲线与加点目标。"),
      );
      return;
    }

    const grid = el("div", "world-core-grid");
    grid.append(
      makeField(
        el,
        "经验路径 expPath",
        createInput({
          el,
          value: progDraft.expPath,
          placeholder: "characters.{cid}.exp",
          onInput: (val) => {
            progDraft.expPath = val;
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
        "留空（并清空曲线）表示纯事件式等级。",
      ),
      makeField(
        el,
        "每级点数 pointsPerLevel",
        createInput({
          el,
          value: progDraft.pointsPerLevelText,
          type: "number",
          min: "0",
          onInput: (val) => {
            progDraft.pointsPerLevelText = val;
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
      ),
      makeField(
        el,
        "降级策略 downgrade",
        createSelect({
          el,
          options: DOWNGRADE_OPTIONS,
          value: progDraft.downgrade,
          onChange: (val) => {
            progDraft.downgrade = val === "regrant" ? "regrant" : "keep";
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
      ),
      makeField(
        el,
        "技能候选数 skillOptions",
        createInput({
          el,
          value: progDraft.skillOptionsText,
          type: "number",
          min: "0",
          step: "1",
          onInput: (val) => {
            progDraft.skillOptionsText = val;
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
        "设为 0 关闭升级技能选择流程。",
      ),
      makeField(
        el,
        "技能选择数 skillChoices",
        createInput({
          el,
          value: progDraft.skillChoicesText,
          type: "number",
          min: "1",
          step: "1",
          onInput: (val) => {
            progDraft.skillChoicesText = val;
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
        "当前后端仅支持 1。",
      ),
    );
    body.appendChild(grid);

    // 经验曲线
    const curveSection = el("div", "world-core-subsection");
    const curveHead = el("div", "world-core-subsection-head");
    curveHead.appendChild(el("strong", "world-core-subsection-title", `经验曲线 curve（${progDraft.curve.length}）`));
    curveHead.appendChild(
      createButton({
        el,
        label: "+ 新增分段",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          progDraft.curve.push({ untilLevelText: "", perLevelText: "50" });
          renderProgBody();
          progCard.setDirty(isProgDirty(), progSaving);
        },
      }),
    );
    curveSection.appendChild(curveHead);
    const curveList = el("div", "world-core-list");
    progDraft.curve.forEach((seg, idx) => {
      const row = el("div", "world-core-inline-row");
      row.append(
        makeField(
          el,
          `分段 #${idx + 1} 截至等级（untilLevel）`,
          createInput({
            el,
            value: seg.untilLevelText,
            placeholder: "留空 = 无上限（仅末段）",
            onInput: (val) => {
              seg.untilLevelText = val;
              progCard.setDirty(isProgDirty(), progSaving);
            },
          }),
        ),
        makeField(
          el,
          "每级所需经验（perLevel）",
          createInput({
            el,
            value: seg.perLevelText,
            type: "number",
            min: "1",
            onInput: (val) => {
              seg.perLevelText = val;
              progCard.setDirty(isProgDirty(), progSaving);
            },
          }),
        ),
        createButton({
          el,
          label: "删除",
          variant: "ghost",
          size: "sm",
          onClick: () => {
            progDraft.curve.splice(idx, 1);
            renderProgBody();
            progCard.setDirty(isProgDirty(), progSaving);
          },
        }),
      );
      curveList.appendChild(row);
    });
    curveSection.appendChild(curveList);
    body.appendChild(curveSection);

    // 加点目标表
    const targetSection = el("div", "world-core-subsection");
    const targetHead = el("div", "world-core-subsection-head");
    targetHead.appendChild(
      el("strong", "world-core-subsection-title", `加点目标 allocate.targets（${progDraft.targets.length}）`),
    );
    targetHead.appendChild(
      createButton({
        el,
        label: "+ 新增加点目标",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          progDraft.targets.push({
            id: `STAT_${progDraft.targets.length + 1}`,
            label: "新属性",
            path: "characters.{cid}.stats.NEW.origin",
            modeKind: "fixed",
            modeValueText: "1",
          });
          renderProgBody();
          progCard.setDirty(isProgDirty(), progSaving);
        },
      }),
    );
    targetSection.appendChild(targetHead);
    if (progDraft.targets.length === 0) {
      targetSection.appendChild(el("div", "world-core-empty", "暂无加点目标（仅发点不绑定属性）。"));
    } else {
      const targetList = el("div", "world-core-list");
      progDraft.targets.forEach((t, idx) => {
        const sub = el("div", "world-core-subcard");
        const subHead = el("div", "world-core-subcard-head");
        subHead.appendChild(el("span", "world-core-subcard-title", `目标 #${idx + 1}：${t.label || t.id}`));
        subHead.appendChild(
          createButton({
            el,
            label: "删除",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              progDraft.targets.splice(idx, 1);
              renderProgBody();
              progCard.setDirty(isProgDirty(), progSaving);
            },
          }),
        );
        const tGrid = el("div", "world-core-grid");
        tGrid.append(
          makeField(
            el,
            "ID",
            createInput({
              el,
              value: t.id,
              onInput: (val) => {
                t.id = val;
                progCard.setDirty(isProgDirty(), progSaving);
              },
            }),
          ),
          makeField(
            el,
            "显示名 label",
            createInput({
              el,
              value: t.label,
              onInput: (val) => {
                t.label = val;
                progCard.setDirty(isProgDirty(), progSaving);
              },
            }),
          ),
          makeField(
            el,
            "路径 path",
            createInput({
              el,
              value: t.path,
              placeholder: "characters.{cid}.stats.ATKP.origin",
              onInput: (val) => {
                t.path = val;
                progCard.setDirty(isProgDirty(), progSaving);
              },
            }),
          ),
          makeField(
            el,
            "模式 mode",
            createSelect({
              el,
              options: ALLOC_MODE_OPTIONS,
              value: t.modeKind,
              onChange: (val) => {
                t.modeKind = val === "dice" ? "dice" : "fixed";
                t.modeValueText = t.modeKind === "dice" ? "1d6" : "1";
                renderProgBody();
                progCard.setDirty(isProgDirty(), progSaving);
              },
            }),
          ),
          makeField(
            el,
            t.modeKind === "dice" ? "掷骰表达式 expr" : "每点增量 value",
            createInput({
              el,
              value: t.modeValueText,
              placeholder: t.modeKind === "dice" ? "1d8" : "1",
              onInput: (val) => {
                t.modeValueText = val;
                progCard.setDirty(isProgDirty(), progSaving);
              },
            }),
          ),
        );
        sub.append(subHead, tGrid);
        targetList.appendChild(sub);
      });
      targetSection.appendChild(targetList);
    }
    body.appendChild(targetSection);
  }

  // -------------------------------------------------------------------------
  // Card 4: 突发公式（incident.json）
  // -------------------------------------------------------------------------

  let incidentSaving = false;
  const incidentCard = makeCardShell(el, {
    title: "突发公式（incident.json）",
    subtitle: "配置突发错位度算法与 6 类公式表达式/常量；自动保留 _说明 与各段 _ 注释字段。",
    extraActions: [
      createButton({
        el,
        label: "恢复默认标定",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          incidentDraft = createDefaultIncidentDraft(incidentDraft);
          incidentCard.feedback.info("已恢复默认标定参数（保留原有注释字段），点击保存后生效。");
          renderIncidentBody();
          incidentCard.setDirty(isIncidentDirty(), incidentSaving);
        },
      }),
    ],
    onReset: () => {
      incidentDraft = cloneJson(incidentBase);
      incidentCard.feedback.clear();
      renderIncidentBody();
      refreshAllDirty();
    },
    onSave: async () => {
      if (incidentSaving) return;
      const serialized = serializeIncidentDraft(incidentDraft);
      if (!serialized.ok) {
        incidentCard.feedback.error(serialized.error);
        return;
      }
      incidentSaving = true;
      incidentCard.setDirty(isIncidentDirty(), true);
      try {
        const res = await onSaveIncident(serialized.incident);
        if (disposed) return;
        if (!res?.ok) {
          incidentCard.feedback.error(res?.error ?? "保存失败");
          return;
        }
        incidentBase = createIncidentDraft(res.incident ?? serialized.incident);
        incidentDraft = cloneJson(incidentBase);
        incidentSnap = snapshotIncidentDraft(incidentBase);
        incidentCard.feedback.ok(res.note ?? "已保存，修改在新会话生效");
        renderIncidentBody();
      } catch (err) {
        if (!disposed) incidentCard.feedback.error(`保存失败：${err?.message ?? String(err)}`);
      } finally {
        incidentSaving = false;
        if (!disposed) refreshAllDirty();
      }
    },
  });

  function renderIncidentBody() {
    const body = incidentCard.body;
    body.textContent = "";

    if (incidentDraft.rootNote) {
      body.appendChild(el("div", "world-core-meta-pill", incidentDraft.rootNote));
    }

    body.appendChild(
      makeField(
        el,
        "错位度算法（d.method）",
        createSelect({
          el,
          options: INCIDENT_METHOD_OPTIONS,
          value: incidentDraft.method,
          onChange: (val) => {
            incidentDraft.method = val === "absolute_diff" ? "absolute_diff" : "log_ratio";
            incidentCard.setDirty(isIncidentDirty(), incidentSaving);
          },
        }),
      ),
    );

    const list = el("div", "world-core-list");
    for (const spec of INCIDENT_FORMULA_SPECS) {
      const sec = incidentDraft.formulas[spec.key];
      const sub = el("div", "world-core-subcard");
      const subHead = el("div", "world-core-subcard-head");
      subHead.appendChild(el("span", "world-core-subcard-title", `${spec.label}（${spec.key}）`));
      subHead.appendChild(el("span", "world-core-field-hint", spec.varsHint));
      sub.appendChild(subHead);
      if (sec.note) {
        sub.appendChild(el("div", "world-core-field-hint", sec.note));
      }
      const exprInput = createInput({
        el,
        value: sec.expr,
        onInput: (val) => {
          sec.expr = val;
          incidentCard.feedback.clear();
          incidentCard.setDirty(isIncidentDirty(), incidentSaving);
        },
      });
      exprInput.classList.add("world-core-mono");
      sub.append(
        makeField(el, "表达式 expr", exprInput),
        makeField(
          el,
          "常量表 consts（可选 JSON 对象，留空表示无常量）",
          makeTextarea(el, sec.constsText, {
            rows: 2,
            placeholder: '{"kappa": 33, "c": 10}',
            onInput: (val) => {
              sec.constsText = val;
              incidentCard.feedback.clear();
              incidentCard.setDirty(isIncidentDirty(), incidentSaving);
            },
          }),
        ),
      );
      list.appendChild(sub);
    }
    body.appendChild(list);
  }

  root.append(worldCard.section, effectsCard.section, progCard.section, incidentCard.section);

  return {
    root,
    load({ worldInstance, effects, progression, incident }) {
      worldExists = worldInstance?.exists === true;
      worldBase = createWorldInstanceDraft(worldInstance?.world ?? worldInstance ?? {});
      worldDraft = cloneJson(worldBase);
      worldSnap = snapshotWorldInstanceDraft(worldBase);

      effectsBase = createEffectsDraft(effects?.effects ?? effects ?? {});
      effectsDraft = cloneJson(effectsBase);
      effectsSnap = snapshotEffectsDraft(effectsBase);

      const progRaw = progression && typeof progression === "object" && Object.hasOwn(progression, "progression")
        ? progression.progression
        : progression;
      progBase = createProgressionDraft(progRaw ?? null);
      progDraft = cloneJson(progBase);
      progSnap = snapshotProgressionDraft(progBase);

      incidentBase = createIncidentDraft(incident?.incident ?? incident ?? null);
      incidentDraft = cloneJson(incidentBase);
      incidentSnap = snapshotIncidentDraft(incidentBase);

      worldCard.feedback.clear();
      effectsCard.feedback.clear();
      progCard.feedback.clear();
      incidentCard.feedback.clear();

      renderWorldBody();
      renderEffectsBody();
      renderProgBody();
      renderIncidentBody();
      refreshAllDirty();
    },
    /** 数值路由页签保存后同步 routes 到 world.json 基线与草稿，避免核心设定保存时覆盖。 */
    syncRoutesFromWorld(nextRoutes) {
      worldExists = true;
      worldBase = syncWorldDraftRoutes(worldBase, nextRoutes);
      worldDraft = syncWorldDraftRoutes(worldDraft, nextRoutes);
      worldSnap = snapshotWorldInstanceDraft(worldBase);
      if (!disposed) {
        renderWorldBody();
        worldCard.setDirty(isWorldDirty(), worldSaving);
      }
    },
    isDirty() {
      return isWorldDirty() || isEffectsDirty() || isProgDirty() || isIncidentDirty();
    },
    dispose() {
      disposed = true;
    },
  };
}
