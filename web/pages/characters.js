/**
 * 角色页：世界包基线 + 主从分栏的角色编辑工作台。
 *
 * ResourceContext：打开即捕获不可变 ctx，GET/PUT 全程携带 ?set=；切换世界包
 * 重新捕获 ctx 并按请求序号（epoch）守卫，快切包时晚到的旧包响应不会覆盖当前包。
 * 左栏角色主列表只在载入 / 切包时构建一次，切换角色仅改选中态与脏点，因此不重置
 * 滚动位；未保存的编辑按角色 id 暂存内存草稿（切包清空），切回时原样恢复。
 * 右栏三张卡片组织表单，保存沿用既有 payload 契约，成功后原地更新列表摘要与
 * 表单基线，不整页重渲、不丢滚动位置与焦点。
 */
import { api, el, setTopbarSlot } from "../app.js";
import { createResourceContext, loadSelectedWorldSet, saveSelectedWorldSet } from "../resource-context.js";
import {
  createBadge,
  createButton,
  createEmptyState,
  createErrorState,
  createInput,
  createLoadingState,
  createSegmented,
  createSelect,
  createSplitter,
} from "../ui/index.js";
import { createRoutesEditor, normalizeRoutesMap } from "../views/routes-editor.js";

/** 固定标签校验失败的统一文案：attachtags 是无等级纯名集合，不接受「名称,等级」。 */
const TAG_PURE_NAME_HINT = "固定标签是无等级纯名：不要带 ,等级";

/** 左栏宽度（px）：默认 280，可拖 220–420，偏好按 key 持久化。 */
const MASTER_WIDTH_DEFAULT = 280;
const MASTER_WIDTH_MIN = 220;
const MASTER_WIDTH_MAX = 420;
const MASTER_WIDTH_STORAGE_KEY = "ofair.charMasterWidth";

/** 任意值 → 展示文本（null/undefined 记空串）。 */
function asText(value) {
  if (value === undefined || value === null) return "";
  return String(value);
}

/** 可选档案字段（已移出系统末端）：留空 = 不声明该键；有值 = 原样保存并展示。 */
const OPTIONAL_PROFILE_FIELDS = ["gender", "age", "personality"];

/** manifest → 表单值快照；表单与基线共用同一形状，脏态即两者 JSON 不同。 */
function formStateOf(manifest) {
  const source = manifest ?? {};
  const vars = source.vars ?? {};
  const attached = Array.isArray(vars.attachtags) ? vars.attachtags : [];
  const memories = Array.isArray(source.initial_memories) ? source.initial_memories : [];
  const unitTier = source.unit_tier === "secondary" ? "secondary" : "primary";
  const hasLevel = source.level?.current !== undefined && source.level?.current !== null;
  return {
    name: asText(source.name),
    unitTier,
    unitCount: source.unit_count === undefined || source.unit_count === null ? "1" : asText(source.unit_count),
    gender: asText(source.gender),
    age: asText(source.age),
    personality: asText(source.personality),
    level: hasLevel ? asText(source.level.current) : unitTier === "secondary" ? "" : "1",
    locationName: asText(source.location?.name),
    // 地点等级已移出系统末端：缺失时留空，不再默认显示 1
    locationLevel: source.location?.level === undefined || source.location?.level === null ? "" : asText(source.location.level),
    timer: source.timer === undefined || source.timer === null ? "" : asText(source.timer),
    reaction: asText(source.reaction ?? 0),
    attachtags: attached.map((name) => asText(name)),
    memories: memories.map((text) => asText(text)),
    routes: normalizeRoutesMap(source.routes),
  };
}

/** 快照浅拷贝（数组与路由字典独立），避免草稿与基线共用可变引用。 */
function copyForm(form) {
  return {
    ...form,
    attachtags: [...form.attachtags],
    memories: [...form.memories],
    routes: JSON.parse(JSON.stringify(form.routes ?? {})),
  };
}

/**
 * 渲染角色工作台。
 * @param {any} root 页面宿主（每次进入页签新建）
 */
export async function renderCharacters(root) {
  const page = el("div", "author-page char-page");
  root.appendChild(page);

  // 页级状态位（空态 / 错误态 / 加载态）与工作台互斥显示
  const stateHost = el("div", "author-page-state");
  page.appendChild(stateHost);

  const workbench = el("div", "author-workbench char-workbench");
  const master = el("aside", "author-master char-master");
  master.setAttribute("aria-label", "角色列表");

  const masterHead = el("div", "author-master-head char-master-head");
  const searchInput = createInput({
    el,
    type: "search",
    value: "",
    placeholder: "搜索名字 / ID / 地点",
    ariaLabel: "搜索角色",
    onInput: () => applyFilter(),
  });
  searchInput.classList.add("char-search");
  masterHead.appendChild(searchInput);

  const listHost = el("div", "author-list char-list");
  const listEmpty = el("div", "char-list-empty", "没有匹配的角色");
  listEmpty.hidden = true;
  listEmpty.style.display = "none";
  const listWrap = el("div", "char-list-wrap");
  listWrap.append(listHost, listEmpty);
  master.append(masterHead, listWrap);

  const detail = el("section", "author-detail char-detail");
  detail.setAttribute("aria-label", "角色详情");
  const feedback = el("div", "author-feedback");
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");
  feedback.hidden = true;
  feedback.style.display = "none";
  const feedbackText = el("span", "author-feedback__text");
  feedback.appendChild(feedbackText);
  const detailBody = el("div", "char-detail-body");
  detail.append(feedback, detailBody);

  // 顶栏：左侧世界包选择器 + 不可变基线徽章，右侧脏态徽章 + 主操作
  const setLabel = el("span", "author-topbar-label", "世界包");
  const setSelect = createSelect({
    el,
    options: [],
    ariaLabel: "选择世界包",
    onChange: (value) => {
      saveSelectedWorldSet(value);
      void selectSet(value);
    },
  });
  setSelect.classList.add("author-topbar-select");
  const setBadge = createBadge({ el, text: "", tone: "accent" });
  setBadge.root.classList.add("author-topbar-badge");
  const dirtyBadge = createBadge({ el, text: "未保存修改", tone: "warning" });
  const saveButton = createButton({
    el,
    label: "保存角色",
    variant: "primary",
    disabled: true,
    title: "保存当前角色的修改（写入世界包角色文件，新会话生效）",
    onClick: () => {
      void saveCurrent();
    },
  });
  saveButton.classList.add("author-topbar-save");

  // ---- 页面状态 ----
  /** 世界包 id 列表（服务端 /api/worlds）。 */
  let sets = [];
  /** 打开时捕获的不可变资源上下文；切包才替换。 */
  let currentCtx = null;
  /** 当前包角色条目：[{ id, manifest }]。 */
  let list = [];
  /** 左栏条目引用：id → 每项节点与摘要文本。 */
  const items = new Map();
  /** 当前右栏正在编辑的角色 id。 */
  let selectedId = null;
  /** 当前表单控件引用；无选中角色时为 null。 */
  let fieldRefs = null;
  /** 当前角色的固定标签（无等级纯名数组）。 */
  let tags = [];
  /** 当前角色的初始记忆行（可变文本对象数组）。 */
  let memoryRows = [];
  /** 当前角色的表单基线：与表单形状一致，用于判脏。 */
  let currentBaseline = null;
  /** 当前角色内嵌私有数值路由编辑器实例。 */
  let routesEditor = null;
  /** 未保存草稿：id → { form, baseline }，切包清空。 */
  const drafts = new Map();
  /** 请求序号：切包自增，晚到响应按 epoch 丢弃。 */
  let loadEpoch = 0;
  /** 保存中闸门（防重复提交）。 */
  let saving = false;
  /** 首屏渲染是否已返回：返回后顶栏写入必须先确认页面仍在文档中。 */
  let renderSettled = false;

  // ---- 左右分栏拖动柄 ----
  let masterWidth = MASTER_WIDTH_DEFAULT;
  const applyMasterWidth = (size) => {
    masterWidth = typeof size === "number" && Number.isFinite(size) && size > 0 ? size : MASTER_WIDTH_DEFAULT;
    workbench.style.setProperty("--of-char-master-width", `${masterWidth}px`);
    master.style.width = `${masterWidth}px`;
  };
  applyMasterWidth(MASTER_WIDTH_DEFAULT);
  const splitter = createSplitter({
    el,
    axis: "horizontal",
    direction: 1,
    min: MASTER_WIDTH_MIN,
    max: MASTER_WIDTH_MAX,
    defaultSize: MASTER_WIDTH_DEFAULT,
    storageKey: MASTER_WIDTH_STORAGE_KEY,
    ariaLabel: "调整角色列表宽度",
    getSize: () => masterWidth,
    setSize: applyMasterWidth,
  });
  splitter.root.classList.add("author-splitter");
  workbench.append(master, splitter.root, detail);
  page.appendChild(workbench);
  setPageMode("state");

  installTopbar();
  await loadSets();
  renderSettled = true;

  // -------------------------------------------------------------------------
  // 顶栏与页级状态
  // -------------------------------------------------------------------------

  /** 挂载顶栏插槽（错误态会清空，恢复时必须重挂同一批节点）。 */
  function installTopbar() {
    if (!pageActive()) return; // 已离场：不覆盖其它页的顶栏
    setTopbarSlot({
      left: [setLabel, setSelect, setBadge.root],
      right: [dirtyBadge.root, saveButton],
    });
  }

  /** 清空顶栏插槽（仅本页仍是当前页时）。 */
  function clearTopbar() {
    if (!pageActive()) return;
    setTopbarSlot({});
  }

  /** 本页是否仍是当前页：首屏回归前容器尚未挂载，回归后再按文档连接状态判定。 */
  function pageActive() {
    return !renderSettled || root.isConnected === true;
  }

  /** 徽章显隐：inline display 与 hidden 双写，样式表覆盖 [hidden] 时仍生效。 */
  function setBadgeVisible(badge, visible) {
    badge.root.hidden = !visible;
    badge.root.style.display = visible ? "" : "none";
  }

  /** 页级模式：state = 空/错误/加载态，workbench = 主从分栏。 */
  function setPageMode(mode) {
    const showWorkbench = mode === "workbench";
    workbench.hidden = !showWorkbench;
    workbench.style.display = showWorkbench ? "" : "none";
    stateHost.style.display = showWorkbench ? "none" : "";
  }

  /** 顶栏世界包下拉：选项来自 /api/worlds。 */
  function fillSetOptions() {
    setSelect.textContent = "";
    for (const setId of sets) {
      const option = el("option", null, setId);
      option.value = setId;
      setSelect.appendChild(option);
    }
  }

  /** 载入世界包列表；失败给可重试错误态，空列表给空态。 */
  async function loadSets() {
    stateHost.textContent = "";
    stateHost.appendChild(createLoadingState({ el, text: "正在加载世界包…" }));
    setPageMode("state");
    setBadgeVisible(setBadge, false);

    let payload = null;
    try {
      payload = await api("/api/worlds");
    } catch (error) {
      showPageError("世界包加载失败", error, () => {
        void loadSets();
      });
      return;
    }

    const rawSets = Array.isArray(payload?.sets) ? payload.sets : [];
    sets = rawSets.filter((value) => typeof value === "string" && value !== "");
    if (sets.length === 0) {
      stateHost.textContent = "";
      stateHost.appendChild(
        createEmptyState({
          el,
          title: "没有可用的世界包",
          description: "在 data/assets/ 下创建世界包后刷新本页。",
        }),
      );
      setPageMode("state");
      clearTopbar();
      return;
    }

    fillSetOptions();
    installTopbar();
    stateHost.textContent = "";
    setPageMode("workbench");
    await selectSet(loadSelectedWorldSet(sets, sets[0]) ?? sets[0]);
  }

  /** 页级错误态（可重试）。 */
  function showPageError(title, error, retry) {
    stateHost.textContent = "";
    stateHost.appendChild(
      createErrorState({
        el,
        title,
        message: error?.message ?? String(error),
        code: error?.code,
        onRetry: retry,
      }),
    );
    setPageMode("state");
    clearTopbar();
  }

  // -------------------------------------------------------------------------
  // 世界包切换与角色列表载入
  // -------------------------------------------------------------------------

  /**
   * 切换世界包：捕获不可变 ctx → epoch++ → 清草稿 → 重载列表。
   * 晚到的旧包响应按 epoch 丢弃，不会覆盖当前包。
   */
  async function selectSet(setId) {
    if (typeof setId !== "string" || setId === "") return;
    const ctx = createResourceContext({ worldSetId: setId }); // 捕获即不可变
    const epoch = ++loadEpoch;
    currentCtx = ctx;
    drafts.clear();
    list = [];
    items.clear();
    selectedId = null;
    fieldRefs = null;
    tags = [];
    memoryRows = [];
    currentBaseline = null;
    routesEditor?.dispose?.();
    routesEditor = null;
    setSelect.value = setId;
    setBadge.set({ text: `包基线 · ${ctx.worldSetId}`, tone: "accent" });
    setBadgeVisible(setBadge, true);
    clearFeedback();
    listHost.textContent = "";
    listEmpty.hidden = true;
    listEmpty.style.display = "none";
    showDetailState(createLoadingState({ el, text: "正在加载角色…" }));
    refreshActions();

    try {
      const data = await api(ctx.charactersUrl());
      if (epoch !== loadEpoch) return; // 旧包晚到：丢弃
      applyCharacters(Array.isArray(data) ? data : []);
    } catch (error) {
      if (epoch !== loadEpoch) return;
      showDetailState(
        createErrorState({
          el,
          title: "角色加载失败",
          message: error?.message ?? String(error),
          code: error?.code,
          onRetry: () => {
            void selectSet(setId);
          },
        }),
      );
    }
  }

  /** 列表响应 → 本地条目，并默认选中第一个（搜索命中的优先）角色。 */
  function applyCharacters(raw) {
    list = raw
      .filter((item) => item && typeof item.id === "string" && item.id !== "")
      .map((item) => ({
        id: item.id,
        manifest: item.manifest && typeof item.manifest === "object" ? item.manifest : {},
      }));
    buildList();
    if (list.length === 0) {
      selectedId = null;
      fieldRefs = null;
      currentBaseline = null;
      showDetailState(
        createEmptyState({
          el,
          title: "该世界包还没有角色",
          description: `在 ${currentCtx?.worldSetId ?? "当前包"} 的 characters/ 下新增角色文件后刷新。`,
        }),
      );
      refreshActions();
      return;
    }
    const first = list.find((entry) => matches(entry)) ?? list[0];
    openCharacter(first.id);
  }

  /** 构建左栏列表（只在载入 / 切包时调用，切角色不重建）。 */
  function buildList() {
    listHost.textContent = "";
    items.clear();
    for (const entry of list) {
      const item = buildListItem(entry);
      items.set(entry.id, item);
      listHost.appendChild(item.root);
    }
    applyFilter();
  }

  /** 单条角色卡：首字头像 + 名字 / Lv + id 徽章 / 地点 + 脏点。 */
  function buildListItem(entry) {
    const root = el("button", "author-list-item char-item");
    root.type = "button";
    const avatar = el("span", "char-avatar");
    avatar.setAttribute("aria-hidden", "true");
    const main = el("div", "char-item-main");
    const nameRow = el("div", "char-item-name-row");
    const name = el("span", "char-item-name");
    const level = el("span", "char-item-level");
    nameRow.append(name, level);
    const metaRow = el("div", "char-item-meta");
    const idBadge = createBadge({ el, text: entry.id, tone: "neutral" });
    idBadge.root.classList.add("char-item-id");
    const location = el("span", "char-item-location");
    metaRow.append(idBadge.root, location);
    main.append(nameRow, metaRow);
    const dot = el("span", "char-item-dot");
    dot.title = "有未保存修改";
    dot.setAttribute("aria-label", "有未保存修改");
    dot.hidden = true;
    dot.style.display = "none";
    root.append(avatar, main, dot);
    const item = { id: entry.id, root, avatar, name, level, location, dot };
    applyItemSummary(item, entry.manifest ?? {});
    root.onclick = () => openCharacter(entry.id);
    return item;
  }

  /** 列表摘要：姓名、首字头像、Lv 或次级/数量标记、初始地点名。 */
  function applyItemSummary(item, manifest) {
    const name = asText(manifest.name).trim();
    item.avatar.textContent = Array.from(name)[0] ?? "#";
    item.name.textContent = name === "" ? "（未命名）" : name;
    if (manifest.unit_tier === "secondary") {
      const count = typeof manifest.unit_count === "number" && manifest.unit_count > 1 ? ` ×${manifest.unit_count}` : "";
      item.level.textContent = `次级${count}`;
    } else {
      item.level.textContent = `Lv.${asText(manifest.level?.current ?? 1)}`;
    }
    const place = asText(manifest.location?.name).trim();
    item.location.textContent = place === "" ? "（未设地点）" : place;
  }

  /** 选中态：只改类名与 aria-current，不动列表结构与滚动位。 */
  function setActiveItem(id) {
    for (const [itemId, item] of items) {
      const active = itemId === id;
      item.root.classList.toggle("is-active", active);
      if (active) item.root.setAttribute("aria-current", "true");
      else item.root.removeAttribute("aria-current");
    }
  }

  /** 搜索词（保留输入框原值，不重渲）。 */
  function searchTerm() {
    return searchInput.value.trim().toLowerCase();
  }

  /** 名字 / ID / 地点 命中当前搜索词。 */
  function matches(entry) {
    const term = searchTerm();
    if (term === "") return true;
    const manifest = entry.manifest ?? {};
    const haystack = `${asText(manifest.name)} ${entry.id} ${asText(manifest.location?.name)}`.toLowerCase();
    return haystack.includes(term);
  }

  /** 实时过滤：只切条目的 display，不重建节点，因此滚动位与搜索词都保留。 */
  function applyFilter() {
    let visible = 0;
    for (const entry of list) {
      const item = items.get(entry.id);
      if (!item) continue;
      const matched = matches(entry);
      item.root.hidden = !matched;
      item.root.style.display = matched ? "" : "none";
      if (matched) visible += 1;
    }
    const showEmpty = visible === 0 && list.length > 0;
    listEmpty.hidden = !showEmpty;
    listEmpty.style.display = showEmpty ? "" : "none";
  }

  // -------------------------------------------------------------------------
  // 右栏表单
  // -------------------------------------------------------------------------

  /** 清空右栏内容区（反馈条在读状态位，不在此清）。 */
  function showDetailState(node) {
    routesEditor?.dispose?.();
    routesEditor = null;
    detailBody.textContent = "";
    detailBody.appendChild(node);
  }

  /**
   * 打开角色：先提交（或清除）上一个角色的草稿，再从草稿 / manifest 重建右栏。
   * 只更新右栏与左栏选中态，左栏滚动位不变。
   */
  function openCharacter(id) {
    if (id === selectedId) return;
    const entry = list.find((item) => item.id === id);
    if (!entry) return;
    commitCurrentDraft();
    selectedId = id;
    setActiveItem(id);
    clearFeedback();
    const draft = drafts.get(id);
    const sourceForm = formStateOf(entry.manifest ?? {});
    const seed = draft ? copyForm(draft.form) : copyForm(sourceForm);
    currentBaseline = draft ? copyForm(draft.baseline) : copyForm(sourceForm);
    buildDetail(entry, seed);
    detailBody.scrollTop = 0;
    refreshDirtyUi();
  }

  /** 把当前编辑存进（或移出）草稿表：与基线一致即视为无未保存修改。 */
  function commitCurrentDraft() {
    if (!selectedId || !fieldRefs) return;
    const id = selectedId;
    const form = readForm();
    if (!form) return;
    if (JSON.stringify(form) !== JSON.stringify(currentBaseline)) {
      drafts.set(id, { form: copyForm(form), baseline: copyForm(currentBaseline ?? form) });
    } else {
      drafts.delete(id);
    }
  }

  /** 读当前表单值（与 formStateOf 同形状）。 */
  function readForm() {
    if (!fieldRefs) return null;
    return {
      name: fieldRefs.name.value,
      unitTier: fieldRefs.unitTier,
      unitCount: fieldRefs.unitCount.value,
      gender: fieldRefs.gender.value,
      age: fieldRefs.age.value,
      personality: fieldRefs.personality.value,
      level: fieldRefs.level.value,
      locationName: fieldRefs.locationName.value,
      locationLevel: fieldRefs.locationLevel.value,
      timer: fieldRefs.timer.value,
      reaction: fieldRefs.reaction.value,
      attachtags: [...tags],
      memories: memoryRows.map((row) => row.text),
      routes: routesEditor ? routesEditor.getRoutes() : {},
    };
  }

  /** 当前表单是否偏离基线（无选中角色恒为 false）。 */
  function isDirty() {
    if (!selectedId || !fieldRefs || currentBaseline === null) return false;
    const form = readForm();
    if (!form) return false;
    return JSON.stringify(form) !== JSON.stringify(currentBaseline);
  }

  /** 脏点：当前角色实时判定，其余角色看草稿表。 */
  function paintDirtyDots() {
    for (const [id, item] of items) {
      const dirty = id === selectedId ? isDirty() : drafts.has(id);
      item.dot.hidden = !dirty;
      item.dot.style.display = dirty ? "" : "none";
      item.root.classList.toggle("is-dirty", dirty);
    }
  }

  /** 顶栏动作态：脏态徽章 + 保存可用性。 */
  function refreshActions() {
    setBadgeVisible(dirtyBadge, isDirty());
    saveButton.disabled = saving || selectedId === null || fieldRefs === null || currentCtx === null;
  }

  /** 输入 → 脏态与动作同步。 */
  function refreshDirtyUi() {
    paintDirtyDots();
    refreshActions();
  }

  /** 三张分区卡片（根节点按调用顺序挂进右栏内容区）。 */
  function buildSection(title, hint) {
    const section = el("section", "author-section-card");
    const head = el("header", "author-section-card__head");
    head.appendChild(el("h3", "author-section-card__title", title));
    if (typeof hint === "string" && hint !== "") {
      head.appendChild(el("span", "author-section-card__hint", hint));
    }
    const body = el("div", "author-section-card__body");
    section.append(head, body);
    detailBody.appendChild(section);
    return { root: section, body };
  }

  /** 字段外壳：label 包裹控件，免手写 htmlFor。 */
  function buildField(label, control, wide = false) {
    const wrap = el("label", wide ? "char-field char-field--wide" : "char-field");
    wrap.appendChild(el("span", "char-field__label", label));
    wrap.appendChild(control);
    return wrap;
  }

  /** 文本 / 数字 / 多行输入：同一入口登记进 fieldRefs。 */
  function textField(key, label, value, options = {}) {
    const multiline = options.multiline === true;
    const control = createInput({
      el,
      type: multiline ? "textarea" : options.number === true ? "number" : "text",
      value,
      placeholder: options.placeholder,
      rows: options.rows,
      min: options.min,
      step: options.step,
      ariaLabel: label,
      onInput: refreshDirtyUi,
    });
    fieldRefs[key] = control;
    return buildField(label, control, options.wide === true);
  }

  /** 按角色快照重建右栏卡片。 */
  function buildDetail(entry, seed) {
    routesEditor?.dispose?.();
    routesEditor = null;
    detailBody.textContent = "";
    fieldRefs = {};
    tags = [...seed.attachtags];
    memoryRows = seed.memories.map((text) => ({ text }));

    // 卡片 1：基础档案
    const basics = buildSection("基础档案", "ID 固定，不可修改");
    const basicsGrid = el("div", "char-field-grid");
    const idInput = createInput({ el, value: entry.id, disabled: true, ariaLabel: "角色 ID（不可修改）" });
    idInput.classList.add("char-readonly");
    basicsGrid.appendChild(buildField("ID", idInput));
    basicsGrid.appendChild(textField("name", "名字", seed.name, { placeholder: "角色名字" }));

    const isPlayerEntry = entry.id === "C0" || entry.manifest?.isPlayer === true;
    fieldRefs.unitTier = isPlayerEntry ? "primary" : seed.unitTier;
    const unitCountWrap = textField("unitCount", "初始数量（unit_count）", seed.unitCount, {
      number: true,
      min: 0,
      step: 1,
      placeholder: "默认 1",
    });
    const secondaryHint = el(
      "div",
      "char-field__hint char-field--wide muted",
      "次级单位允许省略等级、关系、初始记忆与联络工具等重型字段，留空将不写入 manifest。",
    );
    const syncUnitTierUi = () => {
      const isSecondary = fieldRefs.unitTier === "secondary";
      unitCountWrap.hidden = !isSecondary;
      unitCountWrap.style.display = isSecondary ? "" : "none";
      secondaryHint.hidden = !isSecondary;
      secondaryHint.style.display = isSecondary ? "" : "none";
    };
    if (!isPlayerEntry) {
      const tierSeg = createSegmented({
        el,
        items: [
          { value: "primary", label: "正式角色" },
          { value: "secondary", label: "次级单位" },
        ],
        value: fieldRefs.unitTier,
        ariaLabel: "单位层级",
        onChange: (next) => {
          fieldRefs.unitTier = next === "secondary" ? "secondary" : "primary";
          syncUnitTierUi();
          refreshDirtyUi();
        },
      });
      basicsGrid.appendChild(buildField("单位层级（unit_tier）", tierSeg.root));
      basicsGrid.appendChild(unitCountWrap);
      basicsGrid.appendChild(secondaryHint);
    }

    basicsGrid.appendChild(textField("gender", "性别（可选）", seed.gender, { placeholder: "性别" }));
    basicsGrid.appendChild(textField("age", "年龄（可选）", seed.age, { placeholder: "年龄（字符串）" }));
    basicsGrid.appendChild(
      textField("level", isPlayerEntry ? "角色等级" : "角色等级（次级可留空）", seed.level, {
        number: true,
        min: 1,
        step: 1,
        placeholder: fieldRefs.unitTier === "secondary" ? "可留空" : "1",
      }),
    );
    basicsGrid.appendChild(
      textField("personality", "性格（可选）", seed.personality, {
        multiline: true,
        rows: 4,
        wide: true,
        placeholder: "1-2 句性格描述（可留空）",
      }),
    );
    basics.body.appendChild(basicsGrid);
    syncUnitTierUi();

    // 卡片 2：初始位置与调度
    const schedule = buildSection("初始位置与调度", "初始快照，新会话生效");
    const scheduleGrid = el("div", "char-field-grid");
    scheduleGrid.appendChild(textField("locationName", "初始地点名", seed.locationName, { placeholder: "地点名" }));
    scheduleGrid.appendChild(
      textField("locationLevel", "地点等级（可选）", seed.locationLevel, {
        number: true,
        min: 1,
        step: 1,
        placeholder: "留空为不声明",
      }),
    );
    scheduleGrid.appendChild(
      textField("timer", "初始 timer 偏移（分钟）", seed.timer, {
        number: true,
        min: 0,
        step: 1,
        placeholder: "留空为 null",
      }),
    );
    scheduleGrid.appendChild(textField("reaction", "反应值", seed.reaction, { number: true, step: 1 }));
    schedule.body.appendChild(scheduleGrid);

    // 卡片 3：固有标签与初始记忆
    const extras = buildSection("固有标签与初始记忆", "固定标签是无等级纯名");
    extras.body.append(buildTagBlock(), buildMemoryBlock());

    // 卡片 4：私有数值路由
    const routesSection = buildSection("私有数值路由", "存在即生效，删除即失效");
    routesEditor = createRoutesEditor({
      el,
      scope: "character",
      onChange: () => refreshDirtyUi(),
    });
    routesEditor.load(seed.routes ?? {});
    routesSection.body.appendChild(routesEditor.root);
  }

  /** 固定标签块：chips + 行内输入（回车 / 粘贴多行添加）。 */
  function buildTagBlock() {
    const block = el("div", "char-block");
    const head = el("div", "char-block__head");
    head.appendChild(el("span", "char-block__title", "固定标签"));
    head.appendChild(el("span", "char-block__hint", "attachtags"));
    const chipHost = el("div", "char-tags");
    const emptyHint = el("span", "char-tags__empty", "（暂无固定标签）");
    const addRow = el("div", "char-tags__add");
    const tagInput = createInput({
      el,
      type: "textarea",
      rows: 1,
      value: "",
      placeholder: "输入或粘贴纯名标签，回车添加",
      ariaLabel: "添加固定标签",
      onInput: () => clearTagHint(),
    });
    tagInput.classList.add("char-tag-input");
    tagInput.onkeydown = (event) => {
      if (event?.key !== "Enter" || event.shiftKey) return;
      event.preventDefault?.();
      addTagsFromInput();
    };
    const addButton = createButton({
      el,
      label: "添加",
      variant: "secondary",
      size: "sm",
      title: "把输入框里的纯名标签加入列表（支持一次粘贴多个）",
      onClick: () => addTagsFromInput(),
    });
    addRow.append(tagInput, addButton);
    const hint = el("div", "char-tags__hint", "");
    hint.hidden = true;
    hint.style.display = "none";
    hint.setAttribute("aria-live", "polite");
    block.append(head, chipHost, emptyHint, addRow, hint);

    /** 重绘 chips（标签顺序即 attachtags 顺序）。 */
    function paintTags() {
      chipHost.textContent = "";
      emptyHint.hidden = tags.length > 0;
      emptyHint.style.display = tags.length > 0 ? "none" : "";
      tags.forEach((tag, index) => {
        const chip = el("span", "char-tag");
        chip.appendChild(el("span", "char-tag__label", tag));
        const remove = el("button", "char-tag__remove", "×");
        remove.type = "button";
        remove.title = `删除固定标签 ${tag}`;
        remove.setAttribute("aria-label", `删除固定标签 ${tag}`);
        remove.onclick = () => {
          tags = tags.filter((_, position) => position !== index);
          paintTags();
          refreshDirtyUi();
        };
        chip.appendChild(remove);
        chipHost.appendChild(chip);
      });
    }

    function clearTagHint() {
      hint.hidden = true;
      hint.style.display = "none";
      hint.textContent = "";
    }

    /**
     * 按空白（含全角空格）拆条目：含 , 或 ，的条目严格拒绝并原位提示，
     * 输入内容保留供作者修正；重复纯名自动去重。
     */
    function addTagsFromInput() {
      const parsed = tagInput.value
        .split(/[\s\u3000]+/)
        .map((part) => part.trim())
        .filter(Boolean);
      if (parsed.length === 0) return;
      const invalid = parsed.find((name) => name.includes(",") || name.includes("，"));
      if (invalid !== undefined) {
        hint.textContent = TAG_PURE_NAME_HINT;
        hint.hidden = false;
        hint.style.display = "";
        return;
      }
      const next = [...tags];
      for (const name of parsed) if (!next.includes(name)) next.push(name);
      tags = next;
      tagInput.value = "";
      clearTagHint();
      paintTags();
      refreshDirtyUi();
    }

    paintTags();
    return block;
  }

  /** 初始记忆块：每行一条可编辑文本 + 上移 / 下移 / 删除 + 添加。 */
  function buildMemoryBlock() {
    const block = el("div", "char-block");
    const head = el("div", "char-block__head");
    head.appendChild(el("span", "char-block__title", "初始记忆"));
    head.appendChild(
      createButton({
        el,
        label: "+ 添加记忆",
        variant: "secondary",
        size: "sm",
        title: "在末尾追加一条初始记忆",
        onClick: () => addMemory(),
      }),
    );
    const memoryHost = el("div", "char-memories");
    const emptyHint = el("div", "char-memories__empty", "（暂无初始记忆）");
    block.append(head, memoryHost, emptyHint);

    /** 重绘记忆行；focusRow 用于结构变化后把焦点还给该行输入框。 */
    function paintMemories(focusRow) {
      memoryHost.textContent = "";
      emptyHint.hidden = memoryRows.length > 0;
      emptyHint.style.display = memoryRows.length > 0 ? "none" : "";
      for (const row of memoryRows) {
        const rowEl = el("div", "char-memory-row");
        const input = createInput({
          el,
          value: row.text,
          placeholder: "一条初始记忆",
          ariaLabel: "初始记忆",
          onInput: (value) => {
            row.text = value;
            refreshDirtyUi();
          },
        });
        input.classList.add("char-memory-input");
        rowEl.appendChild(input);
        const controls = el("div", "char-memory-controls");
        const indexOfRow = () => memoryRows.indexOf(row);
        controls.append(
          createButton({
            el,
            label: "上移",
            variant: "ghost",
            size: "sm",
            title: "上移这条记忆",
            onClick: () => moveMemory(indexOfRow(), -1),
          }),
          createButton({
            el,
            label: "下移",
            variant: "ghost",
            size: "sm",
            title: "下移这条记忆",
            onClick: () => moveMemory(indexOfRow(), 1),
          }),
          createButton({
            el,
            label: "删除",
            variant: "danger",
            size: "sm",
            title: "删除这条记忆",
            onClick: () => removeMemory(indexOfRow()),
          }),
        );
        rowEl.appendChild(controls);
        memoryHost.appendChild(rowEl);
        if (row === focusRow) input.focus?.();
      }
    }

    function addMemory() {
      const row = { text: "" };
      memoryRows.push(row);
      paintMemories(row);
      refreshDirtyUi();
    }

    function removeMemory(index) {
      if (index < 0) return;
      memoryRows.splice(index, 1);
      paintMemories();
      refreshDirtyUi();
    }

    function moveMemory(index, delta) {
      const target = index + delta;
      if (index < 0 || target < 0 || target >= memoryRows.length) return;
      const row = memoryRows[index];
      memoryRows.splice(index, 1);
      memoryRows.splice(target, 0, row);
      paintMemories(row);
      refreshDirtyUi();
    }

    paintMemories();
    return block;
  }

  // -------------------------------------------------------------------------
  // 反馈条
  // -------------------------------------------------------------------------

  /** 顶部原位反馈（成功 / 失败都留在页内，不弹窗、不清表单）。 */
  function showFeedback(tone, text) {
    feedback.classList.remove("is-success", "is-error", "is-info");
    feedback.classList.add(`is-${tone}`);
    feedbackText.textContent = text;
    feedback.hidden = false;
    feedback.style.display = "";
  }

  function clearFeedback() {
    feedback.classList.remove("is-success", "is-error", "is-info");
    feedbackText.textContent = "";
    feedback.hidden = true;
    feedback.style.display = "none";
  }

  // -------------------------------------------------------------------------
  // 保存
  // -------------------------------------------------------------------------

  /**
   * 保存当前角色：payload 契约保持既有形状（剔除废弃顶层 tags、level 保留 upgraded、
   * location/timer/reaction 归一、vars 只覆盖 attachtags）。三项档案字段与地点等级
   * 为可选：留空不写该键（缺省不报错），有值原样保存。成功后原地更新列表摘要与表单
   * 基线，不重建右栏。
   */
  async function saveCurrent() {
    const id = selectedId;
    const ctx = currentCtx;
    const epoch = loadEpoch;
    if (!id || !ctx || saving) return;
    const entry = list.find((item) => item.id === id);
    if (!entry) return;
    const form = readForm();
    if (!form) return;

    const invalidTag = form.attachtags.find((name) => name.includes(",") || name.includes("，"));
    if (invalidTag !== undefined) {
      showFeedback("error", TAG_PURE_NAME_HINT);
      return;
    }
    const routesValidation = routesEditor?.validate?.();
    if (routesValidation && !routesValidation.ok) {
      showFeedback("error", routesValidation.error ?? "私有数值路由校验失败");
      return;
    }
    const nextRoutes = routesValidation?.routes ?? form.routes ?? {};

    const source = entry.manifest ?? {};
    const { tags: _legacyTags, ...base } = source; // 顶层 tags 已废除，不进 payload
    const isSecondary = id !== "C0" && source.isPlayer !== true && form.unitTier === "secondary";
    const locationSource = source.location !== null && typeof source.location === "object" ? source.location : {};
    const location = { ...locationSource, name: form.locationName.trim() };
    const locationLevel = Number(form.locationLevel);
    if (form.locationLevel.trim() === "" || !Number.isFinite(locationLevel)) delete location.level;
    else location.level = locationLevel;
    const memories = form.memories.map((text) => text.trim()).filter(Boolean);
    const manifest = {
      ...base,
      id,
      name: form.name.trim(),
      location,
      timer: form.timer.trim() === "" ? null : Number(form.timer),
      reaction: Number(form.reaction) || 0,
      vars: {
        ...(source.vars ?? {}),
        attachtags: form.attachtags.map((name) => name.trim()).filter(Boolean),
      },
    };
    if (isSecondary) {
      manifest.unit_tier = "secondary";
      const rawCount = form.unitCount.trim();
      const parsedCount = rawCount === "" ? 1 : Number(rawCount);
      if (!Number.isInteger(parsedCount) || parsedCount < 0) {
        showFeedback("error", "初始数量（unit_count）必须是非负整数");
        return;
      }
      manifest.unit_count = parsedCount;
      const rawLevel = form.level.trim();
      if (rawLevel === "") {
        delete manifest.level;
      } else {
        const levelValue = Number(rawLevel) || 1;
        manifest.level = { current: levelValue, upgraded: source.level?.upgraded ?? levelValue };
      }
      if (memories.length > 0) manifest.initial_memories = memories;
      else delete manifest.initial_memories;
      if (Array.isArray(source.relations) && source.relations.length > 0) manifest.relations = source.relations;
      else delete manifest.relations;
    } else {
      delete manifest.unit_tier;
      delete manifest.unit_count;
      const levelValue = Number(form.level) || 1;
      manifest.level = { current: levelValue, upgraded: source.level?.upgraded ?? levelValue };
      manifest.initial_memories = memories;
      manifest.relations = source.relations ?? [];
    }
    for (const key of OPTIONAL_PROFILE_FIELDS) {
      const text = form[key].trim();
      if (text === "") delete manifest[key];
      else manifest[key] = text;
    }
    if (Object.keys(nextRoutes).length > 0) manifest.routes = nextRoutes;
    else delete manifest.routes;

    saving = true;
    saveButton.disabled = true;
    showFeedback("info", "正在保存…");
    try {
      const response = await api(ctx.characterUrl(id), "PUT", manifest);
      if (epoch !== loadEpoch) return; // 已切包：结果不落到新包界面
      entry.manifest = manifest;
      const item = items.get(id);
      if (item) applyItemSummary(item, manifest);
      applyFilter();
      drafts.delete(id);
      // 保存期间可能已切到别的角色：基线只属于当前打开的角色
      if (selectedId === id) {
        routesEditor?.markSaved?.();
        currentBaseline = copyForm(form);
        showFeedback("success", response?.note ?? "已保存");
      }
      paintDirtyDots();
    } catch (error) {
      if (epoch !== loadEpoch) return;
      if (selectedId === id) showFeedback("error", `保存失败：${error?.message ?? String(error)}`);
    } finally {
      saving = false;
      refreshActions();
    }
  }
}
