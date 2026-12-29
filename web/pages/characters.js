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
import { api, el, navigate, setTopbarSlot } from "../app.js";
import { createResourceContext, loadSelectedWorldSet, saveSelectedWorldSet } from "../resource-context.js";
import {
  createBadge,
  createButton,
  createEmptyState,
  createErrorState,
  createInput,
  createLoadingState,
  createModal,
  createSegmented,
  createSelect,
  createSplitter,
} from "../ui/index.js";
import {
  applyAvatarContent,
  openAvatarCropperModal,
  worldAvatarUrl,
} from "../views/avatar-cropper.js";
import {
  createEmptyActionDraft,
  describeTemplateVarFields,
  fillMissingVarsFromTemplate,
  formatContactListText,
  mergeCharacterVars,
  normalizeActionsDraftList,
  normalizeAvatarField,
  normalizeToolsList,
  parseContactListText,
  parseCustomVarsJson,
  splitCustomVars,
  validateAndSerializeActions,
  validateAndSerializeTools,
} from "../views/char-author-model.js";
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
  const varsParts = splitCustomVars(source.vars);
  const memories = Array.isArray(source.initial_memories) ? source.initial_memories : [];
  const unitTier = source.unit_tier === "secondary" ? "secondary" : "primary";
  const hasLevel = source.level?.current !== undefined && source.level?.current !== null;
  return {
    name: asText(source.name),
    avatar: normalizeAvatarField(source.avatar),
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
    attachtags: varsParts.attachtags.map((name) => asText(name)),
    memories: memories.map((text) => asText(text)),
    tools: normalizeToolsList(source.tools),
    customVarsText: JSON.stringify(varsParts.custom, null, 2),
    actions: normalizeActionsDraftList(varsParts.actions),
    hadActionsKey: varsParts.hasActionsKey,
    routes: normalizeRoutesMap(source.routes),
  };
}

/** 快照浅拷贝（数组与字典独立），避免草稿与基线共用可变引用。 */
function copyForm(form) {
  return {
    ...form,
    avatar: normalizeAvatarField(form.avatar),
    attachtags: [...form.attachtags],
    memories: [...form.memories],
    tools: structuredClone(form.tools ?? []),
    customVarsText: typeof form.customVarsText === "string" ? form.customVarsText : "{}",
    actions: structuredClone(form.actions ?? []),
    hadActionsKey: form.hadActionsKey === true,
    routes: structuredClone(form.routes ?? {}),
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
  const createCharBtn = createButton({
    el,
    label: "+ 新建角色",
    variant: "primary",
    size: "sm",
    disabled: true,
    title: "在当前世界包中新建非主控角色",
    onClick: () => openCreateCharacterModal(),
  });
  createCharBtn.classList.add("char-create-btn");
  const searchInput = createInput({
    el,
    type: "search",
    value: "",
    placeholder: "搜索名字 / ID / 地点",
    ariaLabel: "搜索角色",
    onInput: () => applyFilter(),
  });
  searchInput.classList.add("char-search");
  masterHead.append(createCharBtn, searchInput);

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
  /** 当前角色的联络工具草稿列表。 */
  let toolRows = [];
  /** 当前角色的私有动作草稿列表。 */
  let actionRows = [];
  /** 当前角色原本是否含 vars.actions 键。 */
  let currentHadActionsKey = false;
  /** 同包变量模板（用于字段参考与缺省初值补全）。 */
  let currentVarsTemplate = null;
  /** 当前角色的表单基线：与表单形状一致，用于判脏。 */
  let currentBaseline = null;
  /** 当前角色的头像草稿文件名（空串表示未设置/移除）。 */
  let currentAvatar = "";
  /** 头像缓存破坏版本号：上传新头像后递增，防浏览器缓存同名文件。 */
  let avatarVersion = 0;
  /** 当前右栏头像编辑器控件引用。 */
  let avatarPreviewEl = null;
  let avatarRemoveBtn = null;
  let avatarFileLabel = null;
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
          title: "暂无世界包",
          description: "请先前往世界页新建世界包，再回到本页创建和编辑角色。",
          action: createButton({
            el,
            label: "前往世界页新建",
            variant: "primary",
            onClick: () => void navigate("world"),
          }),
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
    toolRows = [];
    actionRows = [];
    currentHadActionsKey = false;
    currentVarsTemplate = null;
    currentBaseline = null;
    currentAvatar = "";
    avatarPreviewEl = null;
    avatarRemoveBtn = null;
    avatarFileLabel = null;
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
      const [data, varsTemplate] = await Promise.all([
        api(ctx.charactersUrl()),
        api(ctx.worldFileUrl("vars-template")).catch(() => null),
      ]);
      if (epoch !== loadEpoch) return; // 旧包晚到：丢弃
      currentVarsTemplate = varsTemplate;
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
          description: `点击左侧「+ 新建角色」在 ${currentCtx?.worldSetId ?? "当前包"} 中创建角色。`,
          action: createButton({
            el,
            label: "+ 新建角色",
            variant: "primary",
            onClick: () => openCreateCharacterModal(),
          }),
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
    const fallbackChar = Array.from(name)[0] ?? "#";
    const avatarFile = normalizeAvatarField(manifest.avatar);
    const avatarUrl =
      currentCtx && avatarFile !== ""
        ? worldAvatarUrl(currentCtx.worldSetId, avatarFile, avatarVersion)
        : null;
    applyAvatarContent(item.avatar, {
      el,
      avatarUrl,
      fallbackChar,
      alt: name || item.id,
    });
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
    avatarPreviewEl = null;
    avatarRemoveBtn = null;
    avatarFileLabel = null;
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
      avatar: currentAvatar,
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
      tools: structuredClone(toolRows),
      customVarsText: fieldRefs.customVarsJson ? fieldRefs.customVarsJson.value : "{}",
      actions: structuredClone(actionRows),
      hadActionsKey: currentHadActionsKey,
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

  /** 顶栏动作态：脏态徽章 + 新建/保存可用性。 */
  function refreshActions() {
    setBadgeVisible(dirtyBadge, isDirty());
    saveButton.disabled = saving || selectedId === null || fieldRefs === null || currentCtx === null;
    createCharBtn.disabled = saving || currentCtx === null;
  }

  /** 输入 → 脏态与动作同步。 */
  function refreshDirtyUi() {
    paintDirtyDots();
    refreshActions();
  }

  /** 分区卡片（根节点按调用顺序挂进右栏内容区；支持可选右侧动作节点）。 */
  function buildSection(title, hint, actionNode = null) {
    const section = el("section", "author-section-card");
    const head = el("header", "author-section-card__head");
    head.appendChild(el("h3", "author-section-card__title", title));
    if (typeof hint === "string" && hint !== "") {
      head.appendChild(el("span", "author-section-card__hint", hint));
    }
    if (actionNode) {
      const actions = el("div", "author-section-card__actions");
      actions.appendChild(actionNode);
      head.appendChild(actions);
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
    toolRows = structuredClone(seed.tools ?? []);
    actionRows = structuredClone(seed.actions ?? []);
    currentHadActionsKey = seed.hadActionsKey === true;
    currentAvatar = normalizeAvatarField(seed.avatar);

    const isPlayerEntry = entry.id === "C0" || entry.manifest?.isPlayer === true;

    // 卡片 1：基础档案（非主控角色右侧提供删除入口）
    const deleteBtn = !isPlayerEntry
      ? createButton({
          el,
          label: "删除角色",
          variant: "danger",
          size: "sm",
          title: `删除角色 ${entry.id}`,
          onClick: () => openDeleteCharacterModal(entry),
        })
      : null;
    const basics = buildSection("基础档案", "ID 固定，不可修改", deleteBtn);

    // 角色头像紧凑控件块
    const avatarEditor = el("div", "char-avatar-editor");
    avatarPreviewEl = el("div", "char-avatar-preview");
    avatarPreviewEl.setAttribute("aria-hidden", "true");
    const avatarInfo = el("div", "char-avatar-editor__info");
    const avatarHeadRow = el("div", "char-avatar-editor__title-row");
    avatarHeadRow.appendChild(el("span", "char-avatar-editor__title", "角色头像"));
    avatarFileLabel = el("span", "char-avatar-editor__meta");
    avatarHeadRow.appendChild(avatarFileLabel);
    const avatarActions = el("div", "char-avatar-editor__actions");
    const uploadAvatarBtn = createButton({
      el,
      label: "上传并剪裁头像",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        if (!currentCtx) return;
        const ctx = currentCtx;
        const epoch = loadEpoch;
        const charId = entry.id;
        const charName = fieldRefs?.name?.value?.trim() || asText(entry.manifest?.name).trim() || charId;
        openAvatarCropperModal({
          el,
          characterId: charId,
          characterName: charName,
          triggerEl: uploadAvatarBtn,
          onConfirm: async ({ filename, dataBase64 }) => {
            const resp = await api(
              `/api/worlds/${encodeURIComponent(ctx.worldSetId)}/avatars`,
              "POST",
              { filename, dataBase64 },
            );
            if (epoch !== loadEpoch) return;
            const savedFilename = normalizeAvatarField(resp?.asset?.filename ?? filename);
            avatarVersion += 1;
            if (selectedId === charId) {
              currentAvatar = savedFilename;
              refreshAvatarEditorUi(entry);
              refreshDirtyUi();
              showFeedback("success", "头像已上传，点击右上角「保存」写入角色档案");
            }
            const listItem = items.get(charId);
            if (listItem) applyItemSummary(listItem, { ...entry.manifest, avatar: savedFilename });
          },
        });
      },
    });
    avatarRemoveBtn = createButton({
      el,
      label: "移除头像",
      variant: "ghost",
      size: "sm",
      onClick: () => {
        if (currentAvatar === "") return;
        currentAvatar = "";
        refreshAvatarEditorUi(entry);
        const listItem = items.get(entry.id);
        if (listItem) {
          const nextManifest = { ...entry.manifest };
          delete nextManifest.avatar;
          applyItemSummary(listItem, nextManifest);
        }
        refreshDirtyUi();
        showFeedback("info", "已移除头像引用，点击右上角「保存」生效（未保存前切走再还原可恢复）");
      },
    });
    avatarActions.append(uploadAvatarBtn, avatarRemoveBtn);
    avatarInfo.append(avatarHeadRow, avatarActions);
    avatarEditor.append(avatarPreviewEl, avatarInfo);
    basics.body.appendChild(avatarEditor);
    refreshAvatarEditorUi(entry);

    const basicsGrid = el("div", "char-field-grid");
    const idInput = createInput({ el, value: entry.id, disabled: true, ariaLabel: "角色 ID（不可修改）" });
    idInput.classList.add("char-readonly");
    basicsGrid.appendChild(buildField("ID", idInput));
    basicsGrid.appendChild(textField("name", "名字", seed.name, { placeholder: "角色名字" }));
    fieldRefs.name.addEventListener?.("input", () => {
      if (currentAvatar === "") refreshAvatarEditorUi(entry);
    });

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

    // 卡片 4：联络工具（tools）
    buildToolsSection(entry, fieldRefs.unitTier === "secondary");

    // 卡片 5：自定义变量初值（vars，隔离 attachtags 与 actions）
    buildCustomVarsSection(seed.customVarsText ?? "{}");

    // 卡片 6：私有动作（vars.actions）
    buildActionsSection();

    // 卡片 7：私有数值路由
    const routesSection = buildSection("私有数值路由", "存在即生效，删除即失效");
    routesEditor = createRoutesEditor({
      el,
      scope: "character",
      onChange: () => refreshDirtyUi(),
    });
    routesEditor.load(seed.routes ?? {});
    routesSection.body.appendChild(routesEditor.root);
  }

  /** 卡片：联络工具（tools）。次级单位无工具时收折为精简提示，按需展开添加。 */
  function buildToolsSection(entry, isSecondaryInitially) {
    const addBtn = createButton({
      el,
      label: "+ 添加工具",
      variant: "secondary",
      size: "sm",
      title: "新增一项联络工具",
      onClick: () => {
        toolRows.push({ name: "", methods: ["A"], list: [] });
        paintTools();
        refreshDirtyUi();
      },
    });
    const section = buildSection("联络工具", "tools · 媒介与可达联系人", addBtn);
    const otherChars = list.filter((item) => item.id !== entry.id);
    const toolsHost = el("div", "char-tools-list");
    const emptyHint = el(
      "div",
      "char-tools__empty muted",
      isSecondaryInitially
        ? "次级单位通常无需联络工具（可点击右上角「+ 添加工具」按需配置）。"
        : "（暂无联络工具）",
    );
    section.body.append(toolsHost, emptyHint);

    function paintTools() {
      toolsHost.textContent = "";
      emptyHint.hidden = toolRows.length > 0;
      emptyHint.style.display = toolRows.length > 0 ? "none" : "";

      toolRows.forEach((tool, idx) => {
        const card = el("div", "char-tool-card");
        const head = el("div", "char-tool-card__head");
        const nameInput = createInput({
          el,
          value: tool.name,
          placeholder: "工具名（例如：电话 / 对讲机）",
          ariaLabel: `工具 #${idx + 1} 名称`,
          onInput: (val) => {
            tool.name = val;
            refreshDirtyUi();
          },
        });
        nameInput.classList.add("char-tool-name");

        const methodsWrap = el("div", "char-tool-methods");
        for (const [code, label] of [["A", "音频 A"], ["V", "视频 V"]]) {
          const checkLabel = el("label", "char-inline-check");
          const checkbox = el("input");
          checkbox.type = "checkbox";
          checkbox.checked = Array.isArray(tool.methods) && tool.methods.includes(code);
          checkbox.onchange = () => {
            const set = new Set(Array.isArray(tool.methods) ? tool.methods : []);
            if (checkbox.checked) set.add(code);
            else set.delete(code);
            tool.methods = ["A", "V"].filter((m) => set.has(m));
            refreshDirtyUi();
          };
          checkLabel.append(checkbox, el("span", null, label));
          methodsWrap.appendChild(checkLabel);
        }

        const removeBtn = createButton({
          el,
          label: "删除",
          variant: "danger",
          size: "sm",
          onClick: () => {
            toolRows.splice(idx, 1);
            paintTools();
            refreshDirtyUi();
          },
        });
        head.append(nameInput, methodsWrap, removeBtn);

        const listWrap = el("div", "char-tool-contacts");
        const listInput = createInput({
          el,
          value: formatContactListText(tool.list),
          placeholder: "联系人 CID，逗号分隔（例如：@C0, @C1002）",
          ariaLabel: `工具 #${idx + 1} 联系人`,
          onInput: (val) => {
            tool.list = parseContactListText(val);
            syncQuickChecks();
            refreshDirtyUi();
          },
        });
        const quickRow = el("div", "char-tool-quick");
        const quickBoxes = [];
        if (otherChars.length > 0) {
          quickRow.appendChild(el("span", "char-tool-quick__label muted", "快速勾选："));
          for (const other of otherChars) {
            const cidToken = `@${other.id}`;
            const cbLabel = el("label", "char-inline-check");
            const cb = el("input");
            cb.type = "checkbox";
            cb.checked = tool.list.includes(cidToken) || tool.list.includes(other.id);
            cb.onchange = () => {
              const next = tool.list.filter((item) => item !== other.id && item !== cidToken);
              if (cb.checked) next.push(cidToken);
              tool.list = next;
              listInput.value = formatContactListText(tool.list);
              refreshDirtyUi();
            };
            cbLabel.append(cb, el("span", null, `${other.manifest?.name ?? other.id} (${other.id})`));
            quickRow.appendChild(cbLabel);
            quickBoxes.push({ cb, rawId: other.id, cidToken });
          }
        }
        function syncQuickChecks() {
          for (const qb of quickBoxes) {
            qb.cb.checked = tool.list.includes(qb.cidToken) || tool.list.includes(qb.rawId);
          }
        }
        listWrap.append(listInput);
        if (otherChars.length > 0) listWrap.append(quickRow);

        card.append(head, listWrap);
        toolsHost.appendChild(card);
      });
    }

    paintTools();
  }

  /** 卡片：自定义变量初值（vars，隔离 attachtags 与 actions）。 */
  function buildCustomVarsSection(seedJsonText) {
    const fillBtn = createButton({
      el,
      label: "按模板补全缺省字段",
      variant: "secondary",
      size: "sm",
      title: "依据同包 vars-template.json 补全尚未填写的作者字段",
      onClick: () => fillMissingFromTemplate(),
    });
    const section = buildSection("自定义变量初值", "vars · 已隔离 attachtags 与 actions", fillBtn);

    const statusLine = el("div", "char-vars-status");
    statusLine.setAttribute("aria-live", "polite");
    const textarea = createInput({
      el,
      type: "textarea",
      rows: 8,
      value: seedJsonText,
      placeholder: "{}",
      ariaLabel: "自定义变量初值 JSON",
      onInput: () => {
        updateStatus();
        refreshDirtyUi();
      },
    });
    textarea.classList.add("char-json-editor");
    fieldRefs.customVarsJson = textarea;

    function updateStatus(customNote = "") {
      const check = parseCustomVarsJson(textarea.value);
      statusLine.classList.remove("is-error", "is-ok");
      if (!check.ok) {
        statusLine.classList.add("is-error");
        statusLine.textContent = check.error;
      } else {
        statusLine.classList.add("is-ok");
        statusLine.textContent = customNote || "JSON 合法";
      }
    }

    function fillMissingFromTemplate() {
      const parsed = parseCustomVarsJson(textarea.value);
      if (!parsed.ok) {
        updateStatus();
        return;
      }
      const { next, addedPaths } = fillMissingVarsFromTemplate(parsed.value, currentVarsTemplate);
      if (addedPaths.length === 0) {
        updateStatus("没有缺失的模板作者字段");
        return;
      }
      textarea.value = JSON.stringify(next, null, 2);
      updateStatus(`已补全 ${addedPaths.length} 个缺省字段：${addedPaths.join("、")}`);
      refreshDirtyUi();
    }

    const templateRefs = describeTemplateVarFields(currentVarsTemplate);
    if (templateRefs.length > 0) {
      const details = el("details", "char-vars-ref");
      details.appendChild(el("summary", "char-vars-ref__summary", `模板字段参考（${templateRefs.length} 项）`));
      const refList = el("div", "char-vars-ref__list");
      for (const ref of templateRefs) {
        const chip = el("span", "char-vars-ref__item", `${ref.path}: ${ref.kind}`);
        refList.appendChild(chip);
      }
      details.appendChild(refList);
      section.body.appendChild(details);
    } else {
      section.body.appendChild(
        el("div", "char-field__hint muted", "当前世界包变量模板暂无自定义角色作者字段，可按需直接填写 JSON。"),
      );
    }

    section.body.append(textarea, statusLine);
    updateStatus();
  }

  /** 卡片：私有动作（vars.actions）。 */
  function buildActionsSection() {
    const expanded = new Set();
    const addBtn = createButton({
      el,
      label: "+ 添加动作",
      variant: "secondary",
      size: "sm",
      title: "为该角色新增一条私有动作骨架",
      onClick: () => {
        const draft = createEmptyActionDraft(actionRows);
        actionRows.push(draft);
        expanded.add(draft);
        paintActions();
        refreshDirtyUi();
      },
    });
    const section = buildSection("私有动作", "vars.actions · 仅对该角色可见", addBtn);
    const actionsHost = el("div", "char-actions-list");
    const emptyHint = el("div", "char-actions__empty muted", "（暂无私有动作）");
    section.body.append(actionsHost, emptyHint);

    function paintActions() {
      actionsHost.textContent = "";
      emptyHint.hidden = actionRows.length > 0;
      emptyHint.style.display = actionRows.length > 0 ? "none" : "";

      actionRows.forEach((action, idx) => {
        const card = el("div", "char-action-card");
        const isOpen = expanded.has(action);
        const head = el("div", "char-action-card__head");
        const titleWrap = el("div", "char-action-card__summary");
        const titleText = el("strong", "char-action-card__name", action.name || "（未命名动作）");
        const idBadge = createBadge({ el, text: action.id || "无ID", tone: "neutral" });
        const groupBadge = createBadge({ el, text: action.group ? "群体" : "单体", tone: "accent" });
        titleWrap.append(titleText, idBadge.root, groupBadge.root);

        const body = el("div", "char-action-card__body");
        body.hidden = !isOpen;
        body.style.display = isOpen ? "" : "none";

        const toggleBtn = createButton({
          el,
          label: isOpen ? "收起" : "展开编辑",
          variant: "ghost",
          size: "sm",
          onClick: () => {
            if (expanded.has(action)) expanded.delete(action);
            else expanded.add(action);
            const openNow = expanded.has(action);
            body.hidden = !openNow;
            body.style.display = openNow ? "" : "none";
            toggleBtn.textContent = openNow ? "收起" : "展开编辑";
          },
        });
        const deleteBtn = createButton({
          el,
          label: "删除动作",
          variant: "danger",
          size: "sm",
          onClick: () => {
            expanded.delete(action);
            actionRows.splice(idx, 1);
            paintActions();
            refreshDirtyUi();
          },
        });
        const headActions = el("div", "char-action-card__controls");
        headActions.append(toggleBtn, deleteBtn);
        head.append(titleWrap, headActions);

        const grid = el("div", "char-field-grid");
        const idInput = createInput({
          el,
          value: action.id,
          placeholder: "例如：strike",
          ariaLabel: `动作 #${idx + 1} id`,
          onInput: (val) => {
            action.id = val;
            idBadge.set({ text: val || "无ID", tone: "neutral" });
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        const nameInput = createInput({
          el,
          value: action.name,
          placeholder: "动作名称",
          ariaLabel: `动作 #${idx + 1} name`,
          onInput: (val) => {
            action.name = val;
            titleText.textContent = val || "（未命名动作）";
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        const descInput = createInput({
          el,
          value: action.description,
          placeholder: "描述动作效果与适用场景",
          ariaLabel: `动作 #${idx + 1} description`,
          onInput: (val) => {
            action.description = val;
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        const noticeInput = createInput({
          el,
          value: action.notice,
          placeholder: "执行通知模板",
          ariaLabel: `动作 #${idx + 1} notice`,
          onInput: (val) => {
            action.notice = val;
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        const groupSeg = createSegmented({
          el,
          items: [
            { value: "single", label: "单体" },
            { value: "group", label: "群体" },
          ],
          value: action.group ? "group" : "single",
          ariaLabel: `动作 #${idx + 1} 目标形态`,
          onChange: (val) => {
            action.group = val === "group";
            groupBadge.set({ text: action.group ? "群体" : "单体", tone: "accent" });
            refreshDirtyUi();
          },
        });
        const flagsWrap = el("div", "char-action-flags");
        const reqTargetLabel = el("label", "char-inline-check");
        const reqTargetCb = el("input");
        reqTargetCb.type = "checkbox";
        reqTargetCb.checked = action.requires_target !== false;
        reqTargetCb.onchange = () => {
          action.requires_target = reqTargetCb.checked;
          refreshDirtyUi();
        };
        reqTargetLabel.append(reqTargetCb, el("span", null, "需要目标（requires_target）"));

        const slotLabel = el("label", "char-inline-check");
        const slotCb = el("input");
        slotCb.type = "checkbox";
        slotCb.checked = action.consumes_action_slot !== false;
        slotCb.onchange = () => {
          action.consumes_action_slot = slotCb.checked;
          refreshDirtyUi();
        };
        slotLabel.append(slotCb, el("span", null, "消耗行动槽（consumes_action_slot）"));
        flagsWrap.append(reqTargetLabel, slotLabel);

        const targetAliveSelect = createSelect({
          el,
          options: [
            { value: "", label: "默认（仅存活）" },
            { value: "alive", label: "alive（仅存活）" },
            { value: "dead", label: "dead（仅死亡）" },
            { value: "any", label: "any（不限生死）" },
          ],
          value: action.targetAlive ?? "",
          ariaLabel: `动作 #${idx + 1} 目标生命态`,
          onChange: (val) => {
            action.targetAlive = val;
            refreshDirtyUi();
          },
        });
        const abilitiesInput = createInput({
          el,
          value: action.requiredAbilitiesText ?? "",
          placeholder: "可选，逗号分隔能力名",
          ariaLabel: `动作 #${idx + 1} 所需能力`,
          onInput: (val) => {
            action.requiredAbilitiesText = val;
            refreshDirtyUi();
          },
        });

        grid.append(
          buildField("动作 ID（id）", idInput),
          buildField("名称（name）", nameInput),
          buildField("描述（description）", descInput, true),
          buildField("通知文本（notice）", noticeInput, true),
          buildField("目标形态（group）", groupSeg.root),
          buildField("目标生命态（target_alive）", targetAliveSelect),
          buildField("选项开关", flagsWrap, true),
          buildField("所需能力（required_abilities）", abilitiesInput, true),
        );

        const inputsTa = createInput({
          el,
          type: "textarea",
          rows: 3,
          value: action.inputsText ?? "[]",
          ariaLabel: `动作 #${idx + 1} inputs JSON`,
          onInput: (val) => {
            action.inputsText = val;
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        inputsTa.classList.add("char-json-editor");
        const stagesTa = createInput({
          el,
          type: "textarea",
          rows: 6,
          value: action.stagesText ?? "[]",
          ariaLabel: `动作 #${idx + 1} stages JSON`,
          onInput: (val) => {
            action.stagesText = val;
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        stagesTa.classList.add("char-json-editor");
        const selectorsTa = createInput({
          el,
          type: "textarea",
          rows: 3,
          value: action.selectorsText ?? "",
          placeholder: "可选，留空表示不声明 selectors",
          ariaLabel: `动作 #${idx + 1} selectors JSON`,
          onInput: (val) => {
            action.selectorsText = val;
            refreshActionHint();
            refreshDirtyUi();
          },
        });
        selectorsTa.classList.add("char-json-editor");

        const hintLine = el("div", "char-vars-status");
        const refreshActionHint = () => {
          const check = validateAndSerializeActions([action]);
          hintLine.classList.remove("is-error", "is-ok");
          if (check.ok) {
            hintLine.classList.add("is-ok");
            hintLine.textContent = "动作结构校验通过";
          } else {
            hintLine.classList.add("is-error");
            hintLine.textContent = check.error;
          }
        };
        refreshActionHint();

        body.append(
          grid,
          buildField("输入绑定（inputs JSON）", inputsTa, true),
          buildField("执行阶段（stages JSON）", stagesTa, true),
          buildField("数据选择器（selectors JSON，可选）", selectorsTa, true),
          hintLine,
        );
        card.append(head, body);
        actionsHost.appendChild(card);
      });
    }

    paintActions();
  }

  // -------------------------------------------------------------------------
  // 新建 / 删除角色弹窗
  // -------------------------------------------------------------------------

  function openCreateCharacterModal() {
    if (!currentCtx) return;
    const ctx = currentCtx;
    const epoch = loadEpoch;
    let tier = "primary";

    const nameInput = createInput({
      el,
      value: "",
      placeholder: "例如：守灯人",
      ariaLabel: "新角色名字",
    });
    const cidInput = createInput({
      el,
      value: "",
      placeholder: "留空自动分配（如 C1005）",
      ariaLabel: "自定义 CID（可选）",
    });
    const locationInput = createInput({
      el,
      value: "初始地点",
      placeholder: "初始地点名",
      ariaLabel: "初始地点",
    });
    const countInput = createInput({
      el,
      type: "number",
      min: 0,
      step: 1,
      value: "1",
      ariaLabel: "初始数量",
    });
    const countWrap = buildField("初始数量（unit_count）", countInput);
    countWrap.hidden = true;
    countWrap.style.display = "none";

    const tierSeg = createSegmented({
      el,
      items: [
        { value: "primary", label: "正式角色" },
        { value: "secondary", label: "次级单位" },
      ],
      value: tier,
      ariaLabel: "单位层级",
      onChange: (next) => {
        tier = next === "secondary" ? "secondary" : "primary";
        countWrap.hidden = tier !== "secondary";
        countWrap.style.display = tier === "secondary" ? "" : "none";
      },
    });

    const errText = el("div", "line-error");
    errText.hidden = true;
    const bodyWrap = el("div", "char-modal-body");
    bodyWrap.append(
      buildField("名字", nameInput),
      buildField("单位层级", tierSeg.root),
      countWrap,
      buildField("自定义 CID（可选）", cidInput),
      buildField("初始地点", locationInput),
      errText,
    );

    const cancel = createButton({ el, label: "取消", variant: "ghost" });
    const confirm = createButton({ el, label: "创建角色", variant: "primary" });
    const modal = createModal({
      el,
      title: "新建角色",
      body: bodyWrap,
      footer: [cancel, confirm],
      size: "md",
      triggerEl: globalThis.document?.activeElement,
    });

    const showErr = (msg) => {
      errText.textContent = msg;
      errText.hidden = !msg;
    };

    const submit = async () => {
      const name = nameInput.value.trim();
      if (name === "") {
        showErr("请输入角色名字。");
        return;
      }
      const customId = cidInput.value.trim();
      if (customId !== "" && !/^C[1-9]\d*$/.test(customId)) {
        showErr("自定义 CID 非法：必须匹配 C[1-9][0-9]*（例如 C1005），不能为 C0。");
        return;
      }
      const locationName = locationInput.value.trim() || "初始地点";
      const payload = {
        ...(customId !== "" ? { id: customId } : {}),
        name,
        isPlayer: false,
        location: { name: locationName },
        timer: 0,
        reaction: 0,
        vars: { attachtags: [] },
      };
      if (tier === "secondary") {
        const parsedCount = Number(countInput.value.trim() === "" ? "1" : countInput.value);
        if (!Number.isInteger(parsedCount) || parsedCount < 0) {
          showErr("初始数量必须是非负整数。");
          return;
        }
        payload.unit_tier = "secondary";
        payload.unit_count = parsedCount;
      } else {
        payload.level = { current: 1, upgraded: 1 };
        payload.relations = [];
        payload.initial_memories = [];
      }

      confirm.disabled = true;
      cancel.disabled = true;
      showErr("");
      try {
        const resp = await api(ctx.charactersUrl(), "POST", payload);
        if (epoch !== loadEpoch) {
          modal.close();
          return;
        }
        const createdEntry = {
          id: resp.id,
          manifest: resp.manifest ?? { ...payload, id: resp.id },
        };
        list.push(createdEntry);
        modal.close();
        buildList();
        openCharacter(createdEntry.id);
        showFeedback("success", resp?.note ?? `已创建角色 ${createdEntry.id}`);
      } catch (err) {
        showErr(err?.message ?? String(err));
      } finally {
        confirm.disabled = false;
        cancel.disabled = false;
      }
    };

    cancel.onclick = () => modal.close();
    confirm.onclick = () => void submit();
    nameInput.onkeydown = (e) => {
      if (e?.isComposing || e?.keyCode === 229) return;
      if (e?.key === "Enter") {
        e.preventDefault?.();
        void submit();
      }
    };
    globalThis.document?.body?.appendChild(modal.overlay);
    nameInput.focus?.();
  }

  function openDeleteCharacterModal(entry) {
    if (!currentCtx || !entry || entry.id === "C0") return;
    const ctx = currentCtx;
    const epoch = loadEpoch;
    const msg = el(
      "p",
      "char-delete-warn",
      `即将从世界包「${ctx.worldSetId}」中永久删除角色「${entry.manifest?.name ?? entry.id}」（${entry.id}）。此操作不可撤销。`,
    );
    const errText = el("div", "line-error");
    errText.hidden = true;
    const bodyWrap = el("div", "char-modal-body");
    bodyWrap.append(msg, errText);

    const cancel = createButton({ el, label: "取消", variant: "ghost" });
    const confirm = createButton({ el, label: "删除角色", variant: "danger" });
    const modal = createModal({
      el,
      title: `删除角色 ${entry.id}`,
      body: bodyWrap,
      footer: [cancel, confirm],
      size: "sm",
      triggerEl: globalThis.document?.activeElement,
    });
    const submit = async () => {
      confirm.disabled = true;
      cancel.disabled = true;
      errText.hidden = true;
      try {
        const resp = await api(ctx.characterUrl(entry.id), "DELETE");
        if (epoch !== loadEpoch) {
          modal.close();
          return;
        }
        drafts.delete(entry.id);
        list = list.filter((item) => item.id !== entry.id);
        selectedId = null;
        fieldRefs = null;
        currentBaseline = null;
        modal.close();
        buildList();
        if (list.length > 0) {
          openCharacter(list[0].id);
        } else {
          showDetailState(
            createEmptyState({
              el,
              title: "该世界包还没有角色",
              description: "点击左侧「+ 新建角色」创建角色。",
            }),
          );
          refreshActions();
        }
        showFeedback("success", resp?.note ?? `已删除角色 ${entry.id}`);
      } catch (err) {
        errText.textContent = err?.message ?? String(err);
        errText.hidden = false;
      } finally {
        confirm.disabled = false;
        cancel.disabled = false;
      }
    };
    cancel.onclick = () => modal.close();
    confirm.onclick = () => void submit();
    globalThis.document?.body?.appendChild(modal.overlay);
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
      if (event?.isComposing || event?.keyCode === 229) return;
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
    const toolsCheck = validateAndSerializeTools(form.tools ?? []);
    if (!toolsCheck.ok) {
      showFeedback("error", toolsCheck.error);
      return;
    }
    const customVarsCheck = parseCustomVarsJson(form.customVarsText ?? "{}");
    if (!customVarsCheck.ok) {
      showFeedback("error", customVarsCheck.error);
      return;
    }
    const actionsCheck = validateAndSerializeActions(form.actions ?? []);
    if (!actionsCheck.ok) {
      showFeedback("error", actionsCheck.error);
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
    const mergedVars = mergeCharacterVars({
      customVars: customVarsCheck.value,
      attachtags: form.attachtags.map((name) => name.trim()).filter(Boolean),
      actions: actionsCheck.actions,
      hadActionsKey: form.hadActionsKey === true,
    });
    const manifest = {
      ...base,
      id,
      name: form.name.trim(),
      location,
      timer: form.timer.trim() === "" ? null : Number(form.timer),
      reaction: Number(form.reaction) || 0,
      vars: mergedVars,
    };
    if (isSecondary && toolsCheck.tools.length === 0 && !Array.isArray(source.tools)) {
      delete manifest.tools;
    } else {
      manifest.tools = toolsCheck.tools;
    }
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
    const nextAvatar = normalizeAvatarField(form.avatar);
    if (nextAvatar !== "") manifest.avatar = nextAvatar;
    else delete manifest.avatar;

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
        currentHadActionsKey = Object.prototype.hasOwnProperty.call(mergedVars, "actions");
        currentBaseline = copyForm({ ...form, hadActionsKey: currentHadActionsKey });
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

  /** 刷新右栏角色头像预览、文件名文案与移除按钮可用态。 */
  function refreshAvatarEditorUi(entry) {
    if (!avatarPreviewEl) return;
    const nameText = fieldRefs?.name?.value?.trim() || asText(entry?.manifest?.name).trim();
    const fallbackChar = Array.from(nameText)[0] ?? "#";
    const avatarUrl =
      currentCtx && currentAvatar !== ""
        ? worldAvatarUrl(currentCtx.worldSetId, currentAvatar, avatarVersion)
        : null;
    applyAvatarContent(avatarPreviewEl, {
      el,
      avatarUrl,
      fallbackChar,
      alt: nameText || entry?.id || "",
    });
    if (avatarFileLabel) {
      avatarFileLabel.textContent = currentAvatar !== "" ? currentAvatar : "未设置（显示首字）";
    }
    if (avatarRemoveBtn) {
      avatarRemoveBtn.disabled = currentAvatar === "";
    }
  }
}
