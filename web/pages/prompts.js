/**
 * 提示词页：三栏主从分栏工作台（左导航 / 中编辑 / 右占位符参考）。
 *
 * 双模式（服务端同判据）：
 * - 有活跃会话 → 档内副本模式（GET /api/session/state/sys 成功）：tagNames 与
 *   varsTemplate 取 sys 根，读写 /api/prompts、/api/prompts/{id}、/api/prompts/placeholders；
 *   顶栏徽章「档内副本 · 下一轮对话生效」，不显示世界包选择器（档内固定作用于当前会话）。
 * - 无活跃会话（错误码 NO_ACTIVE_SESSION）→ 包基线模式：GET /api/worlds 取包列表，
 *   顶栏左侧世界包选择器 + 徽章「包基线 · 新会话生效」；每次选包重新捕获不可变
 *   createResourceContext({ worldSetId }) 并全链路经 ctx.promptsUrl() / ctx.promptUrl(id) /
 *   ctx.placeholdersUrl() / ctx.worldFileUrl("vars-template"|"vars-tags") 读写，带 epoch 守卫
 *   丢弃晚到结果。
 *
 * 左栏 = 服务端 matrix（对象 → 功能名列表，只读）驱动的对象×功能导航树（每组附带模块数
 * 徽标与未保存脏点）+ 底部独立「占位符目录」分组（条目计数）；切换模板把当前编辑中的
 * 草稿保留在内存草稿 Map（切包清空），不重建导航以保住滚动位。
 * 中栏 = 模板编辑态（子栏标题/id 徽标/缓存友好提示/新增模块/保存模板/原位反馈条 +
 * 模块卡片流：序号、key、role、字符行数、上移下移删除、等宽 content 文本域）或占位符
 * 目录态（views/placeholder-editor 主从分栏）。模块增删排序与保存都不丢中栏滚动位与
 * 焦点；保存成功原地更新缓存模板，不重渲模块列表。
 * 右栏 = 占位符参考抽屉（模板编辑态默认展开、占位符态自动收起，可折叠、可拖动调宽）：
 * 搜索过滤 key/description/source，点击把 {{key}} 插入最后聚焦的模块文本域光标处
 * （无聚焦目标时插到最后一个模块末尾并聚焦）。
 *
 * 零 innerHTML（一律 textContent）；web/ui 工厂全部显式 import。
 */
import { api, el, navigate, setTopbarSlot } from "../app.js";
import { createResourceContext, loadSelectedWorldSet, saveSelectedWorldSet } from "../resource-context.js";
import { createBadge, createButton, createEmptyState, createSelect, createSplitter } from "../ui/index.js";
import { createPlaceholderEditor } from "../views/placeholder-editor.js";
import { collectTagNameCandidates } from "../views/vars-tags-model.js";

const OBJECT_LABELS = { character: "角色", secondary: "次级单位", skill: "通用生成", gm: "GM", prose: "正文" };
const FUNCTION_LABELS = {
  decision: "决策",
  upgrade: "升级",
  generate: "生成",
  adjudication: "裁决",
  incident: "突发",
  create_character: "建角",
  render: "渲染",
};
const ROLES = ["system", "user", "assistant"];
/** 占位符目录在导航里的节点 id（与模板键 {object}.{function} 不冲突）。 */
const PH_ID = "__placeholders__";

/** 左导航与右参考栏的宽度偏好（localStorage 键 + 钳制区间）。 */
const NAV_WIDTH_KEY = "ofair.promptsNavWidth";
const REF_WIDTH_KEY = "ofair.promptsRefWidth";
const NAV_MIN_WIDTH = 180;
const NAV_MAX_WIDTH = 460;
const NAV_DEFAULT_WIDTH = 240;
const REF_MIN_WIDTH = 220;
const REF_MAX_WIDTH = 560;
const REF_DEFAULT_WIDTH = 320;

export async function renderPrompts(root) {
  root.id = "prompts";

  // ---- 双模式检测：GET sys 成功 = 档内副本；NO_ACTIVE_SESSION = 包基线 ----
  let mode = "session";
  let sysData = null;
  try {
    sysData = await api("/api/session/state/sys");
  } catch (err) {
    if (err?.code !== "NO_ACTIVE_SESSION") throw err;
    mode = "pack";
  }

  let sets = [];
  let worldSetId = null;
  if (mode === "pack") {
    try {
      const worlds = await api("/api/worlds");
      sets = Array.isArray(worlds?.sets) ? worlds.sets : [];
    } catch {
      sets = [];
    }
    worldSetId = loadSelectedWorldSet(sets, sets[0]);
    if (worldSetId === null) {
      setTopbarSlot({});
      root.appendChild(
        createEmptyState({
          el,
          title: "暂无世界包",
          description: "当前没有任何世界包，无法编辑包基线提示词。请前往世界页新建世界包。",
          action: createButton({
            el,
            label: "前往世界页新建",
            variant: "primary",
            onClick: () => void navigate("world"),
          }),
        }),
      );
      return;
    }
  }

  // 引用寻路菜单的框架字段声明（无会话依赖；拉不到 = 仅作者声明，不阻塞编辑）
  let framework = null;
  try {
    framework = await api("/api/framework");
  } catch {
    framework = null;
  }

  // ---- 一次「世代」= 一个不可变 ctx（档内模式 ctx = null，URL 不带 set） ----
  let ctx = mode === "pack" ? createResourceContext({ worldSetId }) : null;
  let loadEpoch = 0;

  let matrix = {};
  let templates = [];
  /** 未保存草稿（模板 id → modules；切包清空，切模板不丢）。 */
  const drafts = new Map();
  /** 有未保存改动的模板 id（导航脏点依据）。 */
  const dirty = new Set();
  let tagNames = [];
  let varsTemplate = null;
  let loreBooks = [];
  let phEntries = [];
  let phSources = [];

  /** 当前选中：{kind:"none"|"template"|"placeholders", id}。 */
  let current = { kind: "none", id: null };
  /** 当前模板视图的原位反馈条与模块容器（保存/插入反馈与 DOM 同步基准）。 */
  let templateStatus = null;
  let moduleList = null;
  /** 最后聚焦的模块文本域（右栏点占位符即插到它的光标处）。 */
  let activeTextarea = null;
  /** 占位符目录编辑器实例（惰性创建；切包重建）。 */
  let phEditor = null;

  const promptUrl = (id) => (ctx === null ? `/api/prompts/${encodeURIComponent(id)}` : ctx.promptUrl(id));
  const placeholdersUrl = () =>
    ctx === null ? "/api/prompts/placeholders" : ctx.placeholdersUrl();

  // -------------------------------------------------------------------------
  // 取数（模板 + 矩阵 + 占位符目录 + 分支记号/变量模板基准）
  // -------------------------------------------------------------------------

  /** 拉取一整代数据（nextCtx = 包基线上下文；null = 档内）。 */
  const loadAll = async (nextCtx) => {
    const [promptsData, phData] = await Promise.all([
      api(nextCtx === null ? "/api/prompts" : nextCtx.promptsUrl()),
      api(nextCtx === null ? "/api/prompts/placeholders" : nextCtx.placeholdersUrl()),
    ]);
    let nextTagNames = [];
    let nextVarsTemplate = null;
    let nextLoreBooks = [];
    if (nextCtx === null) {
      // 档内：当前活跃会话 sys 根（变量模板 + TAG 附加）+ 框架内置系统 TAG + lores 书本列表
      nextTagNames = collectTagNameCandidates(framework, sysData?.varsTags);
      nextVarsTemplate = sysData?.varsTemplate ?? null;
      try {
        const loreData = await api("/api/session/state/lore");
        nextLoreBooks = Array.isArray(loreData?.books) ? loreData.books : [];
      } catch {
        nextLoreBooks = [];
      }
    } else {
      try {
        const [templateData, varsTagsData, loreData] = await Promise.all([
          api(nextCtx.worldFileUrl("vars-template")),
          api(nextCtx.worldFileUrl("vars-tags")).catch(() => null),
          api(nextCtx.worldLorebooksUrl()).catch(() => null),
        ]);
        nextTagNames = collectTagNameCandidates(framework, varsTagsData);
        nextVarsTemplate = templateData ?? null;
        nextLoreBooks = Array.isArray(loreData?.books) ? loreData.books : [];
      } catch {
        // 包损坏或缺文件：仅给框架内置系统 TAG 建议 / 仅系统声明分支，不阻塞编辑
        nextTagNames = collectTagNameCandidates(framework, null);
        nextVarsTemplate = null;
        nextLoreBooks = [];
      }
    }
    return { promptsData, phData, tagNames: nextTagNames, varsTemplate: nextVarsTemplate, loreBooks: nextLoreBooks };
  };

  const applyData = (data) => {
    matrix = data?.promptsData?.matrix ?? {};
    templates = Array.isArray(data?.promptsData?.templates) ? data.promptsData.templates : [];
    phEntries = Array.isArray(data?.phData?.entries) ? data.phData.entries : [];
    phSources = Array.isArray(data?.phData?.sources) ? data.phData.sources : [];
    tagNames = Array.isArray(data?.tagNames) ? data.tagNames : [];
    varsTemplate = data?.varsTemplate ?? null;
    loreBooks = Array.isArray(data?.loreBooks) ? data.loreBooks : [];
    drafts.clear();
    dirty.clear();
    current = { kind: "none", id: null };
    templateStatus = null;
    moduleList = null;
    activeTextarea = null;
    phEditor = null;
    phEditorHost.textContent = "";
  };

  const templateOf = (id) => templates.find((tpl) => tpl.id === id) ?? null;

  const firstTemplateId = () => {
    for (const object of Object.keys(matrix)) {
      const fn = (matrix[object] ?? [])[0];
      if (fn !== undefined) return `${object}.${fn}`;
    }
    return PH_ID;
  };

  // -------------------------------------------------------------------------
  // 骨架：左导航 + 中栏 + 右参考抽屉（两个可拖动分区）
  // -------------------------------------------------------------------------

  const workbench = el("div", "author-workbench prompts-workbench");

  const navPane = el("div", "prompts-nav-pane");
  const navHead = el("div", "prompts-nav-head");
  navHead.appendChild(el("div", "prompts-nav-title", "提示词模板"));
  const navStatus = el("div", "prompts-nav-status muted");
  navHead.appendChild(navStatus);
  const navScroll = el("div", "prompts-nav-scroll");
  navPane.append(navHead, navScroll);

  const mainPane = el("div", "prompts-main-pane");
  const mainBody = el("div", "prompts-main-body");
  mainPane.appendChild(mainBody);

  const refPane = el("div", "prompts-ref-pane");
  const refHead = el("div", "prompts-ref-head");
  const refTitle = el("div", "prompts-ref-title");
  refTitle.appendChild(el("span", "prompts-ref-title-text", "占位符参考"));
  const refMeta = el("span", "prompts-ref-meta muted");
  refTitle.appendChild(refMeta);
  const refSearch = document.createElement("input");
  refSearch.className = "of-input prompts-ref-search";
  refSearch.type = "search";
  refSearch.placeholder = "搜索占位符（key / 说明 / source）";
  refSearch.oninput = () => renderRefList();
  refHead.append(refTitle, refSearch);
  const refList = el("div", "prompts-ref-list");
  refPane.append(refHead, refList);

  let navWidth = NAV_DEFAULT_WIDTH;
  root.style.setProperty("--prompts-nav-width", `${navWidth}px`);
  const navSplitter = createSplitter({
    el,
    axis: "horizontal",
    direction: 1,
    min: NAV_MIN_WIDTH,
    max: NAV_MAX_WIDTH,
    defaultSize: NAV_DEFAULT_WIDTH,
    storageKey: NAV_WIDTH_KEY,
    ariaLabel: "调整提示词导航宽度",
    getSize: () => navWidth,
    setSize: (size) => {
      navWidth = size ?? NAV_DEFAULT_WIDTH;
      root.style.setProperty("--prompts-nav-width", `${navWidth}px`);
    },
  });
  navSplitter.root.classList.add("prompts-nav-splitter");

  let refWidth = REF_DEFAULT_WIDTH;
  root.style.setProperty("--prompts-ref-width", `${refWidth}px`);
  const refSplitter = createSplitter({
    el,
    axis: "horizontal",
    direction: -1,
    min: REF_MIN_WIDTH,
    max: REF_MAX_WIDTH,
    defaultSize: REF_DEFAULT_WIDTH,
    storageKey: REF_WIDTH_KEY,
    ariaLabel: "调整占位符参考宽度",
    getSize: () => refWidth,
    setSize: (size) => {
      refWidth = size ?? REF_DEFAULT_WIDTH;
      root.style.setProperty("--prompts-ref-width", `${refWidth}px`);
    },
  });
  refSplitter.root.classList.add("prompts-ref-splitter");

  /** 占位符目录编辑器的宿主（实例跨选中项切换复用，保留其内部滚动与草稿）。 */
  const phEditorHost = el("div", "prompts-ph-host");

  workbench.append(navPane, navSplitter.root, mainPane, refSplitter.root, refPane);
  root.appendChild(workbench);

  // -------------------------------------------------------------------------
  // 左栏导航（对象分组 × 功能项 + 底部占位符目录；只更新徽标不重建，保住滚动位）
  // -------------------------------------------------------------------------

  const navItems = new Map();

  const createNavItem = (id, label) => {
    const item = el("button", "prompts-nav-item");
    item.type = "button";
    item.dataset.id = id;
    item.appendChild(el("span", "prompts-nav-label", label));
    const count = el("span", "prompts-nav-count");
    const dot = el("span", "prompts-nav-dot");
    dot.hidden = true;
    item.append(count, dot);
    item.onclick = () => select(id);
    navItems.set(id, { root: item, count, dot });
    return item;
  };

  const buildNav = () => {
    navScroll.textContent = "";
    navItems.clear();
    for (const object of Object.keys(matrix)) {
      const group = el("div", "prompts-nav-group");
      group.appendChild(el("div", "prompts-nav-group-head", OBJECT_LABELS[object] ?? object));
      for (const fn of matrix[object] ?? []) {
        group.appendChild(createNavItem(`${object}.${fn}`, FUNCTION_LABELS[fn] ?? fn));
      }
      navScroll.appendChild(group);
    }
    const refGroup = el("div", "prompts-nav-group prompts-nav-group-ref");
    refGroup.appendChild(el("div", "prompts-nav-group-head", "占位符"));
    refGroup.appendChild(createNavItem(PH_ID, "占位符目录"));
    navScroll.appendChild(refGroup);
  };

  const refreshNavBadges = () => {
    for (const [id, node] of navItems) {
      if (id === PH_ID) {
        node.count.textContent = String(phEntries.length);
        node.dot.hidden = true;
        continue;
      }
      const modules = drafts.get(id) ?? templateOf(id)?.modules ?? [];
      node.count.textContent = String(modules.length);
      node.dot.hidden = !dirty.has(id);
    }
  };

  const markNavActive = () => {
    for (const [id, node] of navItems) node.root.classList.toggle("is-active", id === current.id);
  };

  // -------------------------------------------------------------------------
  // 右栏占位符参考（搜索过滤 + 一键插入光标处）
  // -------------------------------------------------------------------------

  const renderRefList = () => {
    const query = refSearch.value.trim().toLowerCase();
    const scrollTop = refList.scrollTop;
    refList.textContent = "";
    const visible = phEntries.filter((entry) => {
      if (query === "") return true;
      return (
        String(entry.key ?? "").toLowerCase().includes(query) ||
        String(entry.description ?? "").toLowerCase().includes(query) ||
        String(entry.source ?? "").toLowerCase().includes(query)
      );
    });
    if (visible.length === 0) {
      refList.appendChild(
        el("div", "prompts-ref-empty muted", query === "" ? "（目录为空）" : "（没有匹配的占位符）"),
      );
    }
    for (const entry of visible) {
      const item = el("button", "prompts-ref-item");
      item.type = "button";
      item.title = entry.description ?? "";
      item.appendChild(el("code", "prompts-ref-key", `{{${entry.key}}}`));
      if (entry.source) {
        item.appendChild(el("span", "prompts-ref-source", `[${entry.source}]`));
      }
      item.appendChild(el("span", "prompts-ref-desc", entry.description ?? ""));
      item.onclick = () => insertPlaceholder(entry.key);
      refList.appendChild(item);
    }
    refMeta.textContent = `${visible.length} / ${phEntries.length}`;
    refList.scrollTop = scrollTop;
  };

  /** 把 {{key}} 插入最后聚焦模块的光标处；无聚焦目标 = 最后一个模块末尾并聚焦。 */
  const insertPlaceholder = (key) => {
    if (current.kind !== "template" || moduleList === null) {
      refMeta.textContent = "切到模板编辑态后可插入";
      return;
    }
    const snippet = `{{${key}}}`;
    let target = activeTextarea;
    if (target !== null && !mainBody.contains(target)) target = null;
    if (target === null) {
      const all = moduleList.querySelectorAll(".prompts-module-content");
      target = all.length > 0 ? all[all.length - 1] : null;
    }
    if (target === null) {
      if (templateStatus !== null) {
        templateStatus.className = "prompts-save-status author-feedback line-error";
        templateStatus.textContent = "先新增一个模块，再插入占位符";
      }
      return;
    }
    const start = typeof target.selectionStart === "number" ? target.selectionStart : target.value.length;
    const end = typeof target.selectionEnd === "number" ? target.selectionEnd : start;
    target.value = `${target.value.slice(0, start)}${snippet}${target.value.slice(end)}`;
    const caret = start + snippet.length;
    try {
      target.setSelectionRange(caret, caret);
    } catch {
      /* 不支持选区的环境忽略 */
    }
    // 复用模块文本域的 input 处理器：同步字符行数 + 标脏导航
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.focus();
    activeTextarea = target;
    if (templateStatus !== null) {
      templateStatus.className = "prompts-save-status author-feedback is-ok";
      templateStatus.textContent = `已插入 {{${key}}}`;
    }
  };

  // -------------------------------------------------------------------------
  // 中栏模板编辑态
  // -------------------------------------------------------------------------

  const readModules = () => {
    if (moduleList === null) return null;
    const modules = [];
    for (const card of moduleList.querySelectorAll(".prompts-module-card")) {
      modules.push({
        key: card.querySelector(".prompts-module-key").value.trim(),
        role: card.querySelector(".prompts-module-role").value,
        content: card.querySelector(".prompts-module-content").value,
      });
    }
    return modules;
  };

  const uniqueModuleKey = (modules) => {
    const taken = new Set(modules.map((mod) => mod.key));
    if (!taken.has("new_module")) return "new_module";
    let i = 2;
    while (taken.has(`new_module_${i}`)) i += 1;
    return `new_module_${i}`;
  };

  const touchTemplate = (id) => {
    if (id === null) return;
    dirty.add(id);
    refreshNavBadges();
  };

  const buildModuleCard = (mod, index, total, templateId) => {
    const card = el("div", "prompts-module-card");

    const head = el("div", "module-head prompts-module-head");
    head.appendChild(el("span", "prompts-module-index", String(index + 1)));

    const keyIn = document.createElement("input");
    keyIn.className = "mod-key prompts-module-key";
    keyIn.type = "text";
    keyIn.value = mod.key ?? "";
    keyIn.placeholder = "模块 key";

    const roleSel = createSelect({
      el,
      options: ROLES.map((role) => ({ value: role, label: role })),
      value: mod.role,
      ariaLabel: "模块角色",
    });
    roleSel.classList.add("mod-role", "prompts-module-role");
    roleSel.onchange = () => touchTemplate(templateId);

    const meta = el("span", "prompts-module-meta muted");

    const up = el("button", "act prompts-module-btn", "↑");
    up.type = "button";
    up.title = "上移";
    up.disabled = index === 0;
    up.onclick = () => moveModule(index, -1);

    const down = el("button", "act prompts-module-btn", "↓");
    down.type = "button";
    down.title = "下移";
    down.disabled = index === total - 1;
    down.onclick = () => moveModule(index, 1);

    const del = el("button", "act danger prompts-module-btn", "删");
    del.type = "button";
    del.title = "删除模块";
    del.onclick = () => removeModule(index);

    head.append(keyIn, roleSel, meta, up, down, del);

    const ta = document.createElement("textarea");
    ta.className = "mod-content prompts-module-content of-textarea";
    ta.rows = 8;
    ta.spellcheck = false;
    ta.value = mod.content ?? "";

    const syncMeta = () => {
      const text = ta.value;
      const lines = text === "" ? 0 : text.split("\n").length;
      meta.textContent = `${text.length} 字 · ${lines} 行`;
    };
    syncMeta();

    ta.onfocus = () => {
      activeTextarea = ta;
    };
    ta.oninput = () => {
      syncMeta();
      touchTemplate(templateId);
    };
    keyIn.oninput = () => touchTemplate(templateId);

    card.append(head, ta);
    return card;
  };

  /** 模块卡片流重渲：前后记录并恢复中栏滚动位；focusIndex 指定的新模块聚焦。 */
  const renderModules = (modules, focusIndex) => {
    if (moduleList === null) return;
    const scrollTop = mainBody.scrollTop;
    activeTextarea = null;
    moduleList.textContent = "";
    const templateId = current.kind === "template" ? current.id : null;
    modules.forEach((mod, index) => {
      moduleList.appendChild(buildModuleCard(mod, index, modules.length, templateId));
    });
    if (modules.length === 0) {
      moduleList.appendChild(el("div", "prompts-module-empty muted", "（暂无模块，点「+ 新增模块」添加）"));
    }
    mainBody.scrollTop = scrollTop;
    if (typeof focusIndex === "number" && focusIndex >= 0) {
      const cards = moduleList.querySelectorAll(".prompts-module-card");
      const target = cards[focusIndex]?.querySelector(".prompts-module-content");
      if (target) {
        target.focus();
        activeTextarea = target;
      }
    }
  };

  const applyModules = (modules, focusIndex) => {
    const id = current.kind === "template" ? current.id : null;
    if (id === null) return;
    drafts.set(id, modules);
    touchTemplate(id);
    renderModules(modules, focusIndex);
  };

  const moveModule = (index, step) => {
    const modules = readModules();
    if (modules === null) return;
    const target = index + step;
    if (target < 0 || target >= modules.length) return;
    const moved = modules[index];
    modules[index] = modules[target];
    modules[target] = moved;
    applyModules(modules, target);
  };

  const removeModule = (index) => {
    const modules = readModules();
    if (modules === null) return;
    modules.splice(index, 1);
    applyModules(modules, null);
  };

  const addModule = () => {
    const modules = readModules();
    if (modules === null) return;
    modules.push({ key: uniqueModuleKey(modules), role: "system", content: "" });
    applyModules(modules, modules.length - 1);
  };

  const saveTemplate = async (id) => {
    if (current.kind !== "template" || current.id !== id) return;
    const statusEl = templateStatus;
    const modules = readModules();
    if (statusEl === null || modules === null) return;
    statusEl.className = "prompts-save-status author-feedback is-pending";
    statusEl.textContent = "保存中…";
    try {
      const resp = await api(promptUrl(id), "PUT", { id, modules });
      // 原地更新缓存模板（不重渲模块列表，滚动位与焦点不动）
      const tpl = templateOf(id);
      if (tpl !== null) tpl.modules = modules;
      drafts.set(id, modules);
      dirty.delete(id);
      refreshNavBadges();
      if (current.kind === "template" && current.id === id && templateStatus === statusEl) {
        statusEl.className = "prompts-save-status author-feedback is-ok";
        statusEl.textContent = resp?.note ?? "已保存";
      }
    } catch (err) {
      // 400 校验错误（未知占位符等）原位显示，编辑内容不动
      if (current.kind === "template" && current.id === id && templateStatus === statusEl) {
        statusEl.className = "prompts-save-status author-feedback line-error";
        statusEl.textContent = `保存失败：${err.message}`;
      }
    }
  };

  const showTemplate = (id) => {
    const tpl = templateOf(id);
    const modules = structuredClone(drafts.get(id) ?? tpl?.modules ?? []);
    mainBody.textContent = "";
    activeTextarea = null;

    const view = el("div", "prompts-template-view");

    const head = el("div", "prompts-template-head");
    const titles = el("div", "prompts-template-titles");
    const parts = id.split(".");
    const object = parts[0] ?? "";
    const fn = parts[1] ?? "";
    titles.appendChild(
      el("h2", "prompts-template-title", `${OBJECT_LABELS[object] ?? object} · ${FUNCTION_LABELS[fn] ?? fn}`),
    );
    titles.appendChild(el("code", "prompts-template-id", id));
    titles.appendChild(
      el("span", "prompts-template-hint muted", "缓存友好：静态内容放前部，动态内容放尾部模块"),
    );
    const actions = el("div", "prompts-template-actions");
    const addBtn = createButton({
      el,
      label: "+ 新增模块",
      variant: "secondary",
      size: "sm",
      onClick: () => addModule(),
    });
    const saveBtn = createButton({
      el,
      label: "保存模板",
      variant: "primary",
      size: "sm",
      onClick: () => {
        void saveTemplate(id);
      },
    });
    actions.append(addBtn, saveBtn);
    head.append(titles, actions);

    const status = el("div", "prompts-save-status author-feedback");
    status.setAttribute("role", "status");
    templateStatus = status;

    moduleList = el("div", "prompts-module-list");
    view.append(head, status, moduleList);
    mainBody.appendChild(view);
    mainBody.scrollTop = 0;
    renderModules(modules, null);
  };

  // -------------------------------------------------------------------------
  // 中栏占位符目录态（委托 views/placeholder-editor 主从分栏编辑器）
  // -------------------------------------------------------------------------

  const ensurePlaceholderEditor = () => {
    if (phEditor !== null) return phEditor;
    phEditorHost.textContent = "";
    phEditor = createPlaceholderEditor({
      el,
      entries: structuredClone(phEntries),
      sources: [...phSources],
      tagNames,
      varsTemplate,
      framework,
      loreBooks,
      save: async (catalog) => {
        const resp = await api(placeholdersUrl(), "PUT", catalog);
        // 刷新共享目录（导航计数 / 右栏参考 / 后续插入都用规范化后的值）；回读失败不否定已成功的保存
        let entries = null;
        try {
          const next = await api(placeholdersUrl());
          if (Array.isArray(next?.entries)) {
            phEntries = next.entries;
            entries = next.entries;
          }
          if (Array.isArray(next?.sources)) phSources = next.sources;
        } catch {
          entries = Object.entries(catalog).map(([key, entry]) => ({
            key,
            description: entry.description ?? "",
            ...(entry.source !== undefined ? { source: entry.source } : {}),
            segments: entry.segments,
          }));
          phEntries = entries;
        }
        refreshNavBadges();
        renderRefList();
        return { note: resp?.note ?? "已保存", entries: structuredClone(entries ?? phEntries) };
      },
    });
    phEditor.mount(phEditorHost);
    return phEditor;
  };

  const showPlaceholders = () => {
    mainBody.textContent = "";
    activeTextarea = null;
    ensurePlaceholderEditor();
    mainBody.appendChild(phEditorHost);
  };

  // -------------------------------------------------------------------------
  // 顶栏（模式徽章 / 世界包选择器 / 主保存 / 参考抽屉显隐）
  // -------------------------------------------------------------------------

  let refUserOpen = true;
  let refToggle = null;

  /** 参考抽屉可见性：只在模板编辑态且用户未收起时展开（占位符态自动让位）。 */
  const applyRefVisibility = () => {
    const visible = current.kind === "template" && refUserOpen;
    refPane.hidden = !visible;
    refPane.classList.toggle("is-collapsed", !visible);
    refSplitter.root.hidden = !visible;
    workbench.classList.toggle("is-ref-collapsed", !visible);
    workbench.classList.toggle("is-placeholder-mode", current.kind === "placeholders");
    if (refToggle !== null) {
      refToggle.classList.toggle("is-active", visible);
      refToggle.setAttribute("aria-pressed", String(visible));
    }
  };

  const saveCurrent = async () => {
    if (current.kind === "placeholders") {
      if (phEditor !== null) await phEditor.saveNow();
      return;
    }
    if (current.kind === "template") await saveTemplate(current.id);
  };

  const switchSet = async (nextId) => {
    if (nextId === null || nextId === worldSetId) return;
    const epoch = (loadEpoch += 1);
    let nextCtx;
    try {
      nextCtx = createResourceContext({ worldSetId: nextId });
    } catch (err) {
      navStatus.className = "prompts-nav-status line-error";
      navStatus.textContent = `切换失败：${err.message}`;
      return;
    }
    navStatus.className = "prompts-nav-status muted";
    navStatus.textContent = `正在加载 ${nextId}…`;
    let data;
    try {
      data = await loadAll(nextCtx);
    } catch (err) {
      if (epoch !== loadEpoch) return; // 晚到的失败不覆盖更新的一次切换
      navStatus.className = "prompts-nav-status line-error";
      navStatus.textContent = `加载失败：${err.message}`;
      if (setSelect !== null) setSelect.value = worldSetId;
      return;
    }
    if (epoch !== loadEpoch) return; // 晚到结果丢弃
    worldSetId = nextId;
    ctx = nextCtx;
    saveSelectedWorldSet(nextId);
    applyData(data);
    buildNav();
    refreshNavBadges();
    renderRefList();
    navStatus.className = "prompts-nav-status muted";
    navStatus.textContent = `正在编辑：${worldSetId}`;
    markNavActive();
    select(firstTemplateId());
  };

  let setSelect = null;

  const buildTopbar = () => {
    const left = [];
    const badge = createBadge({
      el,
      text: mode === "session" ? "档内副本 · 下一轮对话生效" : "包基线 · 新会话生效",
      tone: mode === "session" ? "success" : "accent",
    });
    badge.root.classList.add("author-topbar-badge", "author-scope-badge");
    left.push(badge.root);
    if (mode === "pack") {
      left.push(el("span", "author-topbar-label muted", "世界包"));
      setSelect = createSelect({
        el,
        options: sets.map((setId) => ({ value: setId, label: setId })),
        value: worldSetId,
        ariaLabel: "世界包",
        onChange: (value) => {
          void switchSet(value);
        },
      });
      setSelect.classList.add("author-topbar-select");
      left.push(setSelect);
    }

    const saveBtn = createButton({
      el,
      label: "保存",
      variant: "primary",
      size: "sm",
      onClick: () => {
        void saveCurrent();
      },
    });
    saveBtn.classList.add("author-topbar-save");
    refToggle = createButton({
      el,
      label: "占位符参考",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        refUserOpen = !refUserOpen;
        applyRefVisibility();
      },
    });
    refToggle.classList.add("author-topbar-toggle");
    refToggle.title = "显示 / 隐藏右侧占位符参考";

    setTopbarSlot({ left, right: [saveBtn, refToggle] });
    applyRefVisibility();
  };

  // -------------------------------------------------------------------------
  // 选中切换（模板 ↔ 占位符目录）：先保草稿，再切视图
  // -------------------------------------------------------------------------

  const stashCurrent = () => {
    if (current.kind !== "template" || current.id === null) return;
    const modules = readModules();
    if (modules !== null) drafts.set(current.id, modules);
  };

  function select(id) {
    if (current.id === id && current.kind !== "none") return;
    stashCurrent();
    current = id === PH_ID ? { kind: "placeholders", id: PH_ID } : { kind: "template", id };
    markNavActive();
    if (current.kind === "placeholders") showPlaceholders();
    else showTemplate(id);
    applyRefVisibility();
  }

  // -------------------------------------------------------------------------
  // 首次装配
  // -------------------------------------------------------------------------

  const initialData = await loadAll(ctx);
  applyData(initialData);
  buildNav();
  refreshNavBadges();
  renderRefList();
  navStatus.className = "prompts-nav-status muted";
  navStatus.textContent = mode === "pack" ? `正在编辑：${worldSetId}` : "";
  buildTopbar();
  select(firstTemplateId());
}
