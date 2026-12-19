/**
 * 配置页：酒馆级 API 接入与参数工作台（四区）。
 *
 * 顶栏右侧 = 四区 createSegmented 切换：
 * 1. API 连接与预设：左栏预设卡片列表 + 右栏 ST 风格表单。API 来源下拉（12 个主流平台）
 *    决定只显示该来源需要的项——官方源不出现 Base URL，OpenAI 兼容才手填端点；Google
 *    Vertex AI 额外有验证模式 / 项目 ID / 地区；多站点来源（GLM / MiniMax / 硅基流动）
 *    有国内站 / 国际站；密钥下拉旁可直接填写并保存新密钥。反向代理是独立可折叠区
 *    （代理预设保存 / 选择 / 删除 + 代理 URL + 代理密码）。模型区只拉取 LLM 模型并支持
 *    连通性测试；采样参数与高级请求头 / 额外请求体各自折叠。
 * 2. 模型分配：为角色 / GM / 正文 / 技能四个功能模块分别指定模型预设，保存即热生效。
 * 3. 密钥库：按分类新增 / 启用 / 行内重命名 / 删除（删除走 createModal 二次确认），
 *    绝不回填明文。
 * 4. 运行设置：正文滑窗轮数与 GM 强制间隔。
 *
 * 页面持有 configRevision：所有 mutation 携带 baseConfigRevision；成功用返回的
 * {configRevision, view} 原地更新本地状态；409 CONFIG_REVISION_CONFLICT → 提示并
 * 自动重取最新状态。请求体构造纯逻辑在 views/config-form.js。
 * 零 HTML 注入（一律 textContent / el）；web/ui 工厂全部显式 import。
 */
import { api, el, setTopbarSlot } from "../app.js";
import {
  AI_SOURCES,
  AUTH_MODES,
  SECRET_KIND,
  buildAgentPresetsPatch as buildModelAssignmentPatch,
  buildConnectionTestBody,
  buildModelsFetchBody,
  buildPresetPayload,
  buildProxyPresetsPatch,
  buildSecretRenameBody,
  buildSecretWriteBody,
  buildSettingsPatch,
  formatCustomHeadersText,
  getAiSource,
  inferSourceIdFromPreset,
  resolveSourceBaseUrl,
} from "../views/config-form.js";
import {
  createBadge,
  createButton,
  createCard,
  createEmptyState,
  createInput,
  createModal,
  createSegmented,
  createSelect,
  createSplitter,
} from "../ui/index.js";

/** 五类功能模块（与 contracts/config.ts 的 AGENT_KINDS 对齐）。 */
const MODULE_KINDS = ["character", "secondary", "gm", "prose", "skill"];
const MODULE_LABELS = { character: "角色", secondary: "次级单位", gm: "GM", prose: "正文", skill: "通用生成" };
const MODULE_HINTS = {
  character: "角色决策与台词使用的模型预设。",
  secondary: "次级单位与集群单位决策使用的模型预设；未指定 = 跟随角色。",
  gm: "GM 裁决 / 突发 / 建角使用的模型预设。",
  prose: "正文渲染使用的模型预设。",
  skill: "升级技能候选及按模板类型生成物品/任务/动作等结构化实例；推荐分配本地量化小模型；未指定 = 跟随 GM。",
};

/** 密钥分类候选（开放字符串，可手输任意安全分类名；含反代密码分类 proxy）。 */
const SECRET_KIND_OPTIONS = [
  ...new Set([...AI_SOURCES.map((source) => source.secretKind), "proxy", "custom"]),
];

/** Vertex 验证模式（与服务端 authMode 的映射由 config-form 完成）。 */
const VERTEX_AUTH_MODES = [
  { value: "express", label: "快速模式（API 密钥）" },
  { value: "full", label: "完整模式（Bearer Token）" },
];

/** 顶栏四区切换项。 */
const TAB_ITEMS = [
  { value: "presets", label: "API 连接与预设" },
  { value: "bindings", label: "模型分配" },
  { value: "secrets", label: "密钥库" },
  { value: "runtime", label: "运行设置" },
];

/** 协议徽记（三协议各自的短名 + 徽章色调）。 */
const PROTOCOL_META = {
  openai: { label: "OpenAI 兼容", badge: "OpenAI", tone: "accent" },
  anthropic: { label: "Anthropic Claude 原生", badge: "Claude", tone: "warning" },
  google: { label: "Google Gemini 原生", badge: "Gemini", tone: "success" },
};

/** 预设列表宽度偏好（localStorage 键 + 钳制区间）。 */
const PRESET_LIST_WIDTH_KEY = "ofair.configPresetListWidth";
const PRESET_LIST_MIN_WIDTH = 240;
const PRESET_LIST_MAX_WIDTH = 520;
const PRESET_LIST_DEFAULT_WIDTH = 320;

/** 状态条色调只引用设计令牌（零裸色值）。 */
const STATUS_TONE_COLORS = {
  success: "var(--of-success)",
  error: "var(--of-danger)",
  info: "var(--of-text-secondary)",
};

/** 每次挂载的 DOM id 后缀（重复进入配置页时 datalist id 不冲突）。 */
let configPageSeq = 0;
/** 客户端代理预设 id 序号（服务端不生成时也能稳定引用）。 */
let proxyPresetSeq = 0;

/** 新代理预设 id（时间戳 + 序号，页面内唯一）。 */
function nextProxyPresetId() {
  proxyPresetSeq += 1;
  return `proxy-${Date.now().toString(36)}-${proxyPresetSeq}`;
}

/** 协议 id → 展示徽记；旧预设未写 protocol 时按 provider 推导（与服务端同口径）。 */
function protocolOfPreset(preset) {
  const explicit = String(preset?.protocol ?? "");
  if (Object.prototype.hasOwnProperty.call(PROTOCOL_META, explicit)) return explicit;
  const provider = String(preset?.provider ?? "").toLowerCase();
  if (provider === "anthropic" || provider === "claude") return "anthropic";
  if (provider === "google" || provider === "gemini" || provider === "vertex") return "google";
  return "openai";
}

function metaOfPreset(preset) {
  return PROTOCOL_META[protocolOfPreset(preset)] ?? PROTOCOL_META.openai;
}

function authModeOfPreset(preset) {
  const mode = String(preset?.authMode ?? "");
  return AUTH_MODES.some((item) => item.id === mode) ? mode : "default";
}

/** 预设 → 权威来源 id（显式 sourceId 优先，其次 provider / baseUrl / protocol）。 */
function sourceOfPreset(preset) {
  return getAiSource(inferSourceIdFromPreset(preset));
}

/** 反向代理预设表（旧视图没有该字段 = 空表）。 */
function proxyPresetsOf(view) {
  const raw = view?.settings?.proxyPresets;
  return Array.isArray(raw) ? raw : [];
}

/** 密钥分类的可读名（用于分组标题与提示）。 */
function secretKindLabel(kind) {
  if (kind === "proxy") return "反向代理密码";
  if (kind === "custom") return "自定义";
  const source = AI_SOURCES.find((item) => item.secretKind === kind);
  return source === undefined ? kind : source.label;
}

export async function renderConfig(root) {
  root.id = "config";
  const state = { view: null, revision: 0, tab: "presets" };
  /** 预设编辑态（null = 新建；否则是正在编辑的 preset id）。 */
  const form = { editingId: null };

  configPageSeq += 1;
  const modelListId = `cfg-models-${configPageSeq}`;
  const effortListId = `cfg-efforts-${configPageSeq}`;
  const secretKindListId = `cfg-secret-kinds-${configPageSeq}`;

  // -------------------------------------------------------------------------
  // 通用小件
  // -------------------------------------------------------------------------

  function fieldParts(labelText, control, hintText) {
    const wrap = el("label", "field cfg-field");
    const labelEl = el("span", "cfg-field-label", labelText);
    const hintEl = el("span", "cfg-field-hint muted", typeof hintText === "string" ? hintText : "");
    wrap.append(labelEl, control, hintEl);
    return { wrap, labelEl, hintEl };
  }

  function field(labelText, control, hintText) {
    return fieldParts(labelText, control, hintText).wrap;
  }

  function sectionTitle(text) {
    return el("div", "cfg-section-title", text);
  }

  function option(value, label) {
    const node = el("option", null, label);
    node.value = value;
    return node;
  }

  function setHidden(node, hidden) {
    node.hidden = hidden === true;
    node.style.display = hidden === true ? "none" : "";
  }

  function createStatusBar() {
    const node = el("div", "cfg-status-bar");
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    node.hidden = true;
    node.style.display = "none";
    return node;
  }

  /** 状态条：文案 + 色调类 + 令牌色（不写任何裸色值）。 */
  function setStatus(node, message, tone) {
    const text = message === undefined || message === null ? "" : String(message);
    const visible = text !== "";
    node.textContent = text;
    node.hidden = !visible;
    node.style.display = visible ? "" : "none";
    node.classList.remove("is-success", "is-error", "is-info");
    if (tone) node.classList.add(`is-${tone}`);
    node.style.color = visible && tone ? (STATUS_TONE_COLORS[tone] ?? "") : "";
  }

  /** 删除类二次确认：createModal（禁 confirm / alert）；确认后关闭再执行。 */
  function openConfirm({ title, message, confirmLabel = "确认删除", onConfirm }) {
    const cancel = createButton({ el, label: "取消", variant: "ghost" });
    const confirm = createButton({ el, label: confirmLabel, variant: "danger" });
    const modal = createModal({
      el,
      title,
      body: el("div", "cfg-confirm-message", message),
      footer: [cancel, confirm],
      size: "md",
      triggerEl: document.activeElement,
    });
    cancel.onclick = () => modal.close();
    confirm.onclick = async () => {
      modal.close();
      if (typeof onConfirm === "function") await onConfirm();
    };
    document.body.appendChild(modal.overlay);
    return modal;
  }

  const load = async () => {
    const view = await api("/api/config");
    state.view = view;
    state.revision = Number(view?.settings?.configRevision ?? 0);
  };

  await load();

  // -------------------------------------------------------------------------
  // 顶栏：版本（左）+ 四区切换（右）
  // -------------------------------------------------------------------------
  const revisionLabel = el("span", "cfg-topbar-revision");
  const hotHint = el("span", "cfg-topbar-hint muted", "保存即热生效，无需重启会话");

  function updateTopbarMeta() {
    revisionLabel.textContent = `配置 · 版本 r${state.revision}`;
  }
  updateTopbarMeta();

  const tabSeg = createSegmented({
    el,
    size: "sm",
    value: state.tab,
    ariaLabel: "配置分区",
    items: TAB_ITEMS,
    onChange: (value) => {
      state.tab = value;
      renderTab();
    },
  });
  setTopbarSlot({ left: [revisionLabel, hotHint], right: [tabSeg.root] });

  // -------------------------------------------------------------------------
  // mutation 统一收口：成功更新本地状态 + 全量刷新；409 自动重取
  // -------------------------------------------------------------------------
  let refreshAll = () => {};

  const runMutation = async (statusEl, fn, successMessage = "已保存并热生效") => {
    if (statusEl) setStatus(statusEl, "", null);
    try {
      const result = await fn();
      if (result !== undefined && result !== null && result.view !== undefined) {
        state.view = result.view;
        state.revision = Number(result.configRevision ?? state.revision);
      }
      updateTopbarMeta();
      refreshAll();
      if (statusEl) setStatus(statusEl, successMessage, "success");
      return true;
    } catch (err) {
      if (err?.code === "CONFIG_REVISION_CONFLICT") {
        if (statusEl) {
          setStatus(statusEl, "配置已被他处修改，已自动重取最新状态；请确认后重试", "error");
        }
        try {
          await load();
          updateTopbarMeta();
          refreshAll();
        } catch {
          /* 重取失败保留提示即可 */
        }
      } else if (err?.code === "PRESET_IN_USE") {
        if (statusEl) {
          setStatus(statusEl, "该预设正被模型分配引用，请先在「模型分配」区解除引用", "error");
        }
      } else if (statusEl) {
        setStatus(statusEl, `操作失败：${err?.message ?? String(err)}`, "error");
      }
      return false;
    }
  };

  // =========================================================================
  // Tab 1：API 连接与预设（主从分栏）
  // =========================================================================
  function buildPresetsTab() {
    const pane = el("section", "cfg-pane");
    pane.id = "cfg-pane-presets";

    // ---- 左栏：预设列表 ----
    const listPane = el("div", "cfg-preset-list");
    const listHead = el("div", "cfg-row cfg-preset-head");
    const newButton = createButton({
      el,
      label: "+ 新建预设",
      variant: "primary",
      size: "sm",
      title: "清空表单并新建一个 API 预设",
      onClick: () => resetPresetForm(true),
    });
    const listMeta = el("span", "cfg-preset-count muted");
    listHead.append(newButton, listMeta);
    const cardsHost = el("div");
    listPane.append(listHead, cardsHost);

    let listWidth = PRESET_LIST_DEFAULT_WIDTH;
    const applyListWidth = (size) => {
      listWidth = typeof size === "number" ? size : PRESET_LIST_DEFAULT_WIDTH;
      listPane.style.flex = `0 0 ${listWidth}px`;
      listPane.style.width = `${listWidth}px`;
    };
    applyListWidth(PRESET_LIST_DEFAULT_WIDTH);
    const splitter = createSplitter({
      el,
      axis: "horizontal",
      direction: 1,
      min: PRESET_LIST_MIN_WIDTH,
      max: PRESET_LIST_MAX_WIDTH,
      defaultSize: PRESET_LIST_DEFAULT_WIDTH,
      storageKey: PRESET_LIST_WIDTH_KEY,
      ariaLabel: "调整预设列表宽度",
      getSize: () => listWidth,
      setSize: applyListWidth,
    });
    splitter.root.classList.add("cfg-splitter");

    // ---- 右栏：编辑表单卡片 ----
    const editorCard = createCard({
      el,
      title: "连接与预设",
      subtitle: "选好 API 来源后只显示该来源需要的项；官方来源不需要手填端点。",
    });
    editorCard.root.classList.add("cfg-card");
    const formTitle = el("div", "cfg-editor-title", "新建预设");

    // 预设名称 + API 来源
    const nameInput = createInput({ el, placeholder: "例如：主力 DeepSeek" });
    const sourceSelect = createSelect({
      el,
      value: AI_SOURCES[0].id,
      ariaLabel: "API 来源",
      options: AI_SOURCES.map((source) => ({ value: source.id, label: source.label })),
    });
    const sourceGrid = el("div", "cfg-form-grid");
    sourceGrid.append(
      field("预设名称", nameInput, "仅用于本地区分，可随时改名。"),
      field("API 来源", sourceSelect, "官方来源自动使用内置端点，只有 OpenAI 兼容需要手填 URL。"),
    );

    const sourceEndpointHint = el("div", "cfg-hint muted");

    // OpenAI 兼容专属：端点 + 认证模式 + 自定义认证头
    const baseUrlInput = createInput({
      el,
      placeholder: AI_SOURCES[0].baseUrlPlaceholder ?? "https://your-endpoint.example/v1",
    });
    const baseUrlField = field(
      "自定义端点 URL",
      baseUrlInput,
      "OpenAI 兼容端点必须手动填写；本地反代形如 http://127.0.0.1:8080/v1。",
    );
    const authModeSelect = createSelect({
      el,
      value: "default",
      ariaLabel: "认证模式",
      options: AUTH_MODES.map((item) => ({ value: item.id, label: item.label })),
    });
    const authModeField = field("认证模式", authModeSelect, "默认 = 协议原生认证头；免密钥不发认证头。");
    const authHeaderInput = createInput({ el, placeholder: "例如 X-Api-Key / api-key" });
    const authHeaderField = field(
      "自定义认证头名",
      authHeaderInput,
      "认证模式 = 自定义认证头时必填；密钥值会写入这个请求头。",
    );

    // Google Vertex AI 专属：验证模式 + 项目 ID + 地区
    const vertexAuthModeSelect = createSelect({
      el,
      value: "express",
      ariaLabel: "Vertex 验证模式",
      options: VERTEX_AUTH_MODES,
    });
    const vertexAuthModeField = field(
      "验证模式",
      vertexAuthModeSelect,
      "快速模式用 API 密钥；完整模式用 Bearer Token 并拼项目级端点。",
    );
    const vertexProjectInput = createInput({ el, placeholder: "例如 my-gcp-project" });
    const vertexProjectField = field(
      "项目 ID",
      vertexProjectInput,
      "仅选择非默认地区或完整模式时必填。",
    );
    const vertexRegionSelect = createSelect({ el, value: "us-central1", ariaLabel: "Vertex 地区" });
    const vertexRegionField = field("地区", vertexRegionSelect, "完整模式按地区拼项目级端点。");

    // 多站点来源：国内站 / 国际站
    const siteSelect = createSelect({ el, ariaLabel: "接入站点" });
    const siteField = field("接入站点", siteSelect, "国内站 / 国际站端点不同，按你的账号所在地选择。");

    // 密钥选择 + 一键保存
    const secretSelect = createSelect({
      el,
      value: "",
      ariaLabel: "密钥引用",
      options: [{ value: "", label: "使用该分类当前启用的密钥" }],
    });
    const secretField = fieldParts("API 密钥", secretSelect, "下拉选择已存密钥，或在下方直接填写并保存新密钥。");
    const quickSecretInput = createInput({
      el,
      type: "password",
      placeholder: "填写新密钥（只写入，不回显）",
    });
    const quickSecretButton = createButton({
      el,
      label: "保存密钥",
      variant: "secondary",
      size: "sm",
      title: "把这段密钥存进当前来源的分类，并自动选中",
      onClick: () => {
        void quickSaveSecret();
      },
    });
    const quickSecretRow = el("div", "cfg-inline-row");
    quickSecretRow.append(quickSecretInput, quickSecretButton);
    const secretStatus = createStatusBar();
    const authNoneHint = el(
      "div",
      "cfg-row cfg-hint muted",
      "免密钥模式：适合本地反代 / Ollama / LM Studio，不发送任何认证头。",
    );

    const sourceBlock = el("div", "cfg-source-block");
    sourceBlock.append(
      baseUrlField,
      authModeField,
      authHeaderField,
      vertexAuthModeField,
      vertexProjectField,
      vertexRegionField,
      siteField,
      secretField.wrap,
      quickSecretRow,
      authNoneHint,
      secretStatus,
    );

    // 反向代理（独立可折叠区）
    const proxyDetails = el("details", "cfg-advanced cfg-proxy");
    proxyDetails.appendChild(el("summary", null, "反向代理（可选）"));
    const proxySelect = createSelect({ el, value: "", ariaLabel: "代理预设" });
    const proxySelectField = field("代理预设", proxySelect, "选择已保存的反向代理；「不使用」= 直连官方端点。");
    const proxyNameInput = createInput({ el, placeholder: "例如：本机 Clash" });
    const proxyNameField = field("代理名称（保存为预设时必填）", proxyNameInput, "用于在代理预设下拉里区分。");
    const proxyUrlInput = createInput({ el, placeholder: "http://127.0.0.1:8080" });
    const proxyUrlField = field(
      "代理服务器 URL",
      proxyUrlInput,
      "留空 = 直连官方端点；不行？尝试在 URL 末尾加 /v1。",
    );
    const proxyPasswordInput = createInput({
      el,
      type: "password",
      placeholder: "代理密码（可选，只写入密钥库）",
    });
    const proxyPasswordField = field(
      "代理密码",
      proxyPasswordInput,
      "保存代理预设时自动经密钥库存为 kind: proxy，再把 secretId 写进预设；不落明文。",
    );
    const proxySaveButton = createButton({
      el,
      label: "保存代理预设",
      variant: "secondary",
      size: "sm",
      onClick: () => {
        void saveProxyPreset();
      },
    });
    const proxyDeleteButton = createButton({
      el,
      label: "删除代理预设",
      variant: "danger",
      size: "sm",
      onClick: () => deleteProxyPreset(),
    });
    const proxyActions = el("div", "cfg-row cfg-actions");
    proxyActions.append(proxySaveButton, proxyDeleteButton);
    const proxyStatus = createStatusBar();
    proxyDetails.append(
      proxySelectField,
      proxyNameField,
      proxyUrlField,
      proxyPasswordField,
      proxyActions,
      proxyStatus,
    );

    // 模型选择与拉取（后端已过滤，只保留 LLM 模型）
    const modelInput = createInput({ el, placeholder: "例如 deepseek-chat / gpt-4o" });
    modelInput.setAttribute("list", modelListId);
    const modelList = el("datalist");
    modelList.id = modelListId;
    const modelPick = createSelect({
      el,
      value: "",
      disabled: true,
      ariaLabel: "快速选择模型",
      options: [{ value: "", label: "拉取后可在此快速选择" }],
      onChange: (value) => {
        if (value) modelInput.value = value;
      },
    });
    const modelPickField = field(
      "模型快速选择",
      modelPick,
      "也可以直接在模型输入框输入，或从浏览器候选列表筛选。",
    );
    setHidden(modelPickField, true);
    const modelHint = el("div", "cfg-hint muted");
    const modelField = fieldParts("模型（model）", modelInput, "可手输，也可点「拉取 LLM 模型」后从候选列表点选。");
    modelField.wrap.appendChild(modelHint);

    const fetchModelsButton = createButton({
      el,
      label: "拉取 LLM 模型",
      variant: "secondary",
      size: "sm",
      title: "按当前连接信息请求上游模型列表（后端已过滤，只保留 LLM 模型）",
      onClick: () => {
        void fetchModels();
      },
    });
    const testButton = createButton({
      el,
      label: "测试连通",
      variant: "secondary",
      size: "sm",
      title: "发一条极短探针验证连接",
      onClick: () => {
        void testConnection();
      },
    });
    const modelActions = el("div", "cfg-row cfg-model-actions");
    modelActions.append(fetchModelsButton, testButton);
    const modelStatus = createStatusBar();
    const testStatus = createStatusBar();

    // 采样与推理参数（默认展开）
    const temperatureInput = createInput({
      el,
      type: "number",
      min: 0,
      max: 2,
      step: 0.1,
      placeholder: "0.7",
    });
    const maxTokensInput = createInput({
      el,
      type: "number",
      min: 1,
      step: 1,
      placeholder: "4096",
    });
    const topPInput = createInput({
      el,
      type: "number",
      min: 0,
      max: 1,
      step: 0.05,
      placeholder: "1.0",
    });
    const frequencyInput = createInput({
      el,
      type: "number",
      min: -2,
      max: 2,
      step: 0.1,
      placeholder: "0",
    });
    const presenceInput = createInput({
      el,
      type: "number",
      min: -2,
      max: 2,
      step: 0.1,
      placeholder: "0",
    });
    const jsonModeSelect = createSelect({
      el,
      value: "",
      ariaLabel: "JSON 模式",
      options: [
        { value: "", label: "默认（关）" },
        { value: "true", label: "开启" },
        { value: "false", label: "显式关闭" },
      ],
    });
    const effortInput = createInput({
      el,
      placeholder: "留空默认，如 low / medium / high / max",
    });
    effortInput.setAttribute("list", effortListId);
    const effortList = el("datalist");
    effortList.id = effortListId;
    for (const level of ["none", "minimal", "low", "medium", "high", "xhigh", "max"]) {
      effortList.appendChild(option(level, level));
    }
    const sampleGrid = el("div", "cfg-form-grid");
    sampleGrid.append(
      field("温度 (temperature)", temperatureInput, "0–2，留空走协议默认；越高越发散。"),
      field("最大输出 (maxTokens)", maxTokensInput, "单次回复上限（≥1 整数），留空走默认。"),
      field("核采样 (topP)", topPInput, "0–1，留空走默认；通常与温度二选一。"),
      field("频率惩罚", frequencyInput, "-2–2，留空走默认；降低重复用词。"),
      field("存在惩罚", presenceInput, "-2–2，留空走默认；鼓励引入新话题。"),
      field("JSON 模式", jsonModeSelect, "强制结构化 JSON 输出（默认关）。"),
      field("思考强度 (reasoningEffort)", effortInput, "留空不传；可直接输入任意档位，或从候选值点选。"),
    );
    const samplingDetails = el("details", "cfg-advanced");
    samplingDetails.open = true;
    samplingDetails.appendChild(el("summary", null, "采样与推理参数"));
    samplingDetails.appendChild(sampleGrid);

    // 高级选项（自定义请求头 / 额外请求体）
    const advanced = el("details", "cfg-advanced");
    advanced.appendChild(el("summary", null, "高级选项（自定义请求头 / 额外请求体）"));
    const headersInput = createInput({
      el,
      type: "textarea",
      rows: 3,
      placeholder: "每行一个：X-Api-Key: sk-...\n或 JSON：{ \"X-Foo\": \"Bar\" }",
    });
    const extraBodyInput = createInput({
      el,
      type: "textarea",
      rows: 3,
      placeholder: '{ "seed": 42 }',
    });
    advanced.append(
      field(
        "自定义请求头（customHeaders）",
        headersInput,
        "每行 `Header-Name: Value`，或一个 JSON 对象；值同样过掩码防呆。",
      ),
      field(
        "额外请求体（extraBody）",
        extraBodyInput,
        "JSON 对象，浅合并进请求体；适合上游私有参数。",
      ),
    );

    // 底部操作行
    const saveButton = createButton({
      el,
      label: "保存预设",
      variant: "primary",
      onClick: () => {
        void savePreset();
      },
    });
    const resetButton = createButton({
      el,
      label: "重置表单",
      variant: "secondary",
      onClick: () => resetPresetForm(true),
    });
    const saveStatus = createStatusBar();
    const actionRow = el("div", "cfg-row cfg-actions");
    actionRow.append(saveButton, resetButton);

    const secretKindList = el("datalist");
    secretKindList.id = secretKindListId;
    for (const kind of SECRET_KIND_OPTIONS) secretKindList.appendChild(option(kind, kind));

    editorCard.body.append(
      formTitle,
      sourceGrid,
      sourceEndpointHint,
      sectionTitle("来源配置"),
      sourceBlock,
      sectionTitle("模型"),
      modelField.wrap,
      modelActions,
      modelStatus,
      testStatus,
      modelPickField,
      modelList,
      proxyDetails,
      samplingDetails,
      advanced,
      actionRow,
      saveStatus,
      effortList,
      secretKindList,
    );

    const workbench = el("div", "cfg-workbench");
    workbench.append(listPane, splitter.root, editorCard.root);
    pane.appendChild(workbench);

    // ---- 来源自动推导 ----
    function currentSource() {
      return getAiSource(sourceSelect.value);
    }

    function hasSites(source) {
      return Array.isArray(source.sites) && source.sites.length > 0;
    }

    function currentRegion() {
      const source = currentSource();
      if (source.vertex === true) return vertexRegionSelect.value;
      if (hasSites(source)) return siteSelect.value;
      return "";
    }

    /** 免密钥模式不携带任何 secretId（表单值可能残留上一次选择）。 */
    function selectedSecretId() {
      const source = currentSource();
      if (source.id === "custom_openai" && authModeSelect.value === "none") return "";
      return secretSelect.value;
    }

    function rebuildRegionSelect(source, preferred) {
      const isVertex = source.vertex === true;
      const sites = hasSites(source) ? source.sites : [];
      const select = isVertex ? vertexRegionSelect : siteSelect;
      if (!isVertex && sites.length === 0) return;
      const items = isVertex
        ? (source.regions ?? []).map((region) => ({ value: region, label: region }))
        : sites.map((site) => ({ value: site.id, label: site.label }));
      select.textContent = "";
      for (const item of items) select.appendChild(option(item.value, item.label));
      const fallback = isVertex
        ? source.defaultRegion ?? items[0]?.value ?? ""
        : sites[0]?.id ?? "";
      const wanted = preferred === undefined || preferred === "" ? fallback : preferred;
      select.value = items.some((item) => item.value === wanted) ? wanted : fallback;
    }

    /** 密钥下拉按当前来源分类重建；preferredId 用于编辑预设时保留 secretId。 */
    function renderSecretOptions(preferredId) {
      const kind = currentSource().secretKind;
      const previous = preferredId !== undefined ? String(preferredId) : secretSelect.value;
      const rawRecords = state.view?.secrets?.[kind];
      const records = Array.isArray(rawRecords) ? rawRecords : [];
      secretSelect.textContent = "";
      secretSelect.appendChild(option("", "使用该分类当前启用的密钥"));
      for (const rec of records) {
        const suffix = rec.active ? " · 使用中" : "";
        secretSelect.appendChild(option(rec.id, `${rec.label}（${rec.maskedValue}）${suffix}`));
      }
      if (previous && !records.some((rec) => rec.id === previous)) {
        secretSelect.appendChild(option(previous, `已引用密钥（${previous}）`));
      }
      secretSelect.value = previous || "";
      if (secretSelect.value !== (previous || "")) secretSelect.value = "";
    }

    function renderSourceEndpointHint() {
      const source = currentSource();
      try {
        const baseUrl = resolveSourceBaseUrl({
          sourceId: source.id,
          region: currentRegion(),
          vertexProjectId: vertexProjectInput.value,
          vertexAuthMode: vertexAuthModeSelect.value,
          baseUrl: baseUrlInput.value,
        });
        sourceEndpointHint.textContent = `实际端点：${baseUrl}`;
        sourceEndpointHint.classList.remove("is-error");
      } catch (err) {
        sourceEndpointHint.textContent = err?.message ?? String(err);
        sourceEndpointHint.classList.add("is-error");
      }
    }

    function syncSecretVisibility() {
      const source = currentSource();
      const noKey = source.id === "custom_openai" && authModeSelect.value === "none";
      setHidden(secretField.wrap, noKey);
      setHidden(quickSecretRow, noKey);
      setHidden(authNoneHint, !noKey);
    }

    function syncSource(options = {}) {
      const source = currentSource();
      const isCustom = source.id === "custom_openai";
      const isVertex = source.vertex === true;
      const sites = hasSites(source) ? source.sites : [];

      baseUrlInput.placeholder = source.baseUrlPlaceholder ?? "https://your-endpoint.example/v1";
      setHidden(baseUrlField, !source.needsBaseUrl);
      setHidden(authModeField, !isCustom);
      setHidden(authHeaderField, !isCustom || authModeSelect.value !== "header");
      setHidden(vertexAuthModeField, !isVertex);
      setHidden(vertexProjectField, !isVertex);
      setHidden(vertexRegionField, !isVertex);
      setHidden(siteField, sites.length === 0);
      rebuildRegionSelect(source, options.region);

      const secretLabel = isVertex
        ? `${source.label} API 密钥 / 访问令牌`
        : `${source.label} API 密钥`;
      secretField.labelEl.textContent = secretLabel;
      secretField.hintEl.textContent = isVertex
        ? "快速模式填 API 密钥；完整模式填 Bearer Token。可在下方直接填写并保存。"
        : "下拉选择已存密钥，或在下方直接填写并保存新密钥。";
      renderSecretOptions(options.secretId !== undefined ? options.secretId : "");

      modelField.labelEl.textContent = "模型（model）";
      modelInput.placeholder = source.defaultModel
        ? `例如 ${source.defaultModel}`
        : "填写模型 ID 或接入点 ID";
      modelHint.textContent = source.modelHint ?? "";
      setHidden(modelHint, source.modelHint === undefined);

      syncSecretVisibility();
      syncVertexMode();
      renderSourceEndpointHint();
    }

    function syncVertexMode() {
      const source = currentSource();
      if (source.vertex !== true) return;
      const full = vertexAuthModeSelect.value === "full";
      secretField.labelEl.textContent = full
        ? `${source.label} 访问令牌（Bearer Token）`
        : `${source.label} API 密钥`;
      setHidden(vertexProjectField, false);
    }

    sourceSelect.onchange = () => {
      syncSource({ region: undefined, secretId: "" });
    };
    authModeSelect.onchange = () => {
      setHidden(authHeaderField, authModeSelect.value !== "header");
      syncSecretVisibility();
      renderSourceEndpointHint();
    };
    vertexAuthModeSelect.onchange = () => {
      syncVertexMode();
      renderSourceEndpointHint();
    };
    vertexRegionSelect.onchange = () => renderSourceEndpointHint();
    vertexProjectInput.oninput = () => renderSourceEndpointHint();
    baseUrlInput.oninput = () => renderSourceEndpointHint();

    // ---- 密钥一键保存 ----
    async function quickSaveSecret() {
      const source = currentSource();
      const label = `${source.label} 密钥`;
      let body;
      try {
        body = buildSecretWriteBody({
          label,
          value: quickSecretInput.value,
          kind: source.secretKind,
        });
      } catch (err) {
        setStatus(secretStatus, err?.message ?? String(err), "error");
        return;
      }
      const ok = await runMutation(
        secretStatus,
        () => api("/api/secrets", "POST", { ...body, baseConfigRevision: state.revision }),
        "密钥已保存并自动选中",
      );
      if (!ok) return;
      quickSecretInput.value = "";
      const records = state.view?.secrets?.[source.secretKind];
      const saved = Array.isArray(records) ? [...records].reverse().find((rec) => rec.label === label) : null;
      if (saved !== undefined && saved !== null) renderSecretOptions(saved.id);
    }

    // ---- 反向代理 ----
    function renderProxyOptions(preferredId) {
      const presets = proxyPresetsOf(state.view);
      const previous = preferredId !== undefined ? String(preferredId) : proxySelect.value;
      proxySelect.textContent = "";
      proxySelect.appendChild(option("", "（不使用反向代理）"));
      for (const preset of presets) {
        proxySelect.appendChild(option(preset.id, `${preset.name} · ${preset.url}`));
      }
      if (previous && !presets.some((preset) => preset.id === previous)) {
        proxySelect.appendChild(option(previous, `已引用代理（${previous}）`));
      }
      proxySelect.value = previous || "";
      if (proxySelect.value !== (previous || "")) proxySelect.value = "";
    }

    function applyProxyPreset(id) {
      const preset = proxyPresetsOf(state.view).find((item) => item.id === id) ?? null;
      if (preset === null) {
        proxyUrlInput.value = "";
        proxyNameInput.value = "";
        return;
      }
      proxyUrlInput.value = preset.url;
      proxyNameInput.value = preset.name;
    }

    proxySelect.onchange = () => {
      proxyPasswordInput.value = "";
      applyProxyPreset(proxySelect.value);
    };

    async function saveProxyPreset() {
      const name = proxyNameInput.value.trim();
      const url = proxyUrlInput.value.trim();
      if (!name) {
        setStatus(proxyStatus, "代理预设名称不能为空", "error");
        return;
      }
      if (!url) {
        setStatus(proxyStatus, "代理服务器 URL 不能为空", "error");
        return;
      }

      let secretId;
      const password = proxyPasswordInput.value;
      if (password.trim() !== "") {
        let body;
        try {
          body = buildSecretWriteBody({ label: `代理：${name}`, value: password, kind: "proxy" });
        } catch (err) {
          setStatus(proxyStatus, err?.message ?? String(err), "error");
          return;
        }
        try {
          const data = await api("/api/secrets", "POST", { ...body, baseConfigRevision: state.revision });
          if (data?.view !== undefined) state.view = data.view;
          state.revision = Number(data?.configRevision ?? state.revision);
          const records = state.view?.secrets?.proxy;
          const saved = Array.isArray(records)
            ? [...records].reverse().find((rec) => rec.label === body.label)
            : null;
          secretId = saved?.id;
        } catch (err) {
          setStatus(proxyStatus, `保存代理密码失败：${err?.message ?? String(err)}`, "error");
          return;
        }
      }

      const current = proxyPresetsOf(state.view).map((preset) => ({ ...preset }));
      const selectedId = proxySelect.value;
      const index = current.findIndex((preset) => preset.id === selectedId);
      let savedId;
      let next;
      if (index >= 0) {
        savedId = current[index].id;
        next = current.map((preset, cursor) =>
          cursor === index
            ? { ...preset, name, url, ...(secretId === undefined ? {} : { secretId }) }
            : preset,
        );
      } else {
        savedId = nextProxyPresetId();
        next = [...current, { id: savedId, name, url, ...(secretId === undefined ? {} : { secretId }) }];
      }

      let patch;
      try {
        patch = buildProxyPresetsPatch(next);
      } catch (err) {
        setStatus(proxyStatus, err?.message ?? String(err), "error");
        return;
      }
      const ok = await runMutation(
        proxyStatus,
        () => api("/api/config", "PUT", { ...patch, baseConfigRevision: state.revision }),
        "代理预设已保存",
      );
      if (!ok) return;
      proxyPasswordInput.value = "";
      renderProxyOptions(savedId);
      applyProxyPreset(savedId);
    }

    function deleteProxyPreset() {
      const id = proxySelect.value;
      if (!id) {
        setStatus(proxyStatus, "先选择一个要删除的代理预设", "info");
        return;
      }
      const preset = proxyPresetsOf(state.view).find((item) => item.id === id);
      openConfirm({
        title: "删除代理预设",
        message: `确定删除代理预设「${preset?.name ?? id}」？引用它的预设会回到直连官方端点。`,
        confirmLabel: "删除代理预设",
        onConfirm: async () => {
          const next = proxyPresetsOf(state.view).filter((item) => item.id !== id);
          let patch;
          try {
            patch = buildProxyPresetsPatch(next);
          } catch (err) {
            setStatus(proxyStatus, err?.message ?? String(err), "error");
            return;
          }
          const ok = await runMutation(
            proxyStatus,
            () => api("/api/config", "PUT", { ...patch, baseConfigRevision: state.revision }),
            "代理预设已删除",
          );
          if (!ok) return;
          renderProxyOptions("");
          applyProxyPreset("");
        },
      });
    }

    // ---- 模型 ----
    function fillModelPicker(models) {
      modelList.textContent = "";
      modelPick.textContent = "";
      modelPick.appendChild(
        option("", models.length > 0 ? `从 ${models.length} 个已拉取模型中选择…` : "（未拉取到模型）"),
      );
      for (const model of models) {
        modelList.appendChild(option(model, model));
        modelPick.appendChild(option(model, model));
      }
      modelPick.value = "";
      modelPick.disabled = models.length === 0;
      setHidden(modelPickField, models.length === 0);
    }

    function resetModelPicker() {
      modelList.textContent = "";
      modelPick.textContent = "";
      modelPick.appendChild(option("", "拉取后可在此快速选择"));
      modelPick.value = "";
      modelPick.disabled = true;
      setHidden(modelPickField, true);
    }

    // ---- 表单状态同步 ----
    function presetById(id) {
      return (state.view?.presets ?? []).find((item) => item.id === id) ?? null;
    }

    function selectPreset(id) {
      const preset = presetById(id);
      if (preset === null) return;
      form.editingId = preset.id;
      formTitle.textContent = `编辑预设：${preset.name}`;
      nameInput.value = preset.name;

      const source = sourceOfPreset(preset);
      sourceSelect.value = source.id;
      baseUrlInput.value = preset.baseUrl ?? "";
      authModeSelect.value = authModeOfPreset(preset);
      authHeaderInput.value = preset.authHeaderName ?? "";
      vertexAuthModeSelect.value =
        preset.vertexAuthMode === "full" || (source.vertex === true && preset.authMode === "bearer")
          ? "full"
          : "express";
      vertexProjectInput.value = preset.vertexProjectId ?? "";

      let region = preset.region ?? "";
      if (region === "" && source.vertex === true) region = source.defaultRegion ?? "";
      if (region === "" && Array.isArray(source.sites)) {
        region = source.sites.find((site) => site.url === preset.baseUrl)?.id ?? source.defaultRegion ?? "";
      }

      modelInput.value = preset.model;
      temperatureInput.value = preset.temperature ?? "";
      maxTokensInput.value = preset.maxTokens ?? "";
      topPInput.value = preset.topP ?? "";
      frequencyInput.value = preset.frequencyPenalty ?? "";
      presenceInput.value = preset.presencePenalty ?? "";
      jsonModeSelect.value = preset.jsonMode === true ? "true" : preset.jsonMode === false ? "false" : "";
      effortInput.value = preset.reasoningEffort ?? "";
      headersInput.value = formatCustomHeadersText(preset.customHeaders);
      extraBodyInput.value = preset.extraBody === undefined ? "" : JSON.stringify(preset.extraBody, null, 2);

      syncSource({ region, secretId: preset.secretId ?? "" });
      renderProxyOptions(preset.proxyPresetId ?? "");
      proxyPasswordInput.value = "";
      applyProxyPreset(preset.proxyPresetId ?? "");
      if (preset.proxyUrl) proxyUrlInput.value = preset.proxyUrl;

      resetModelPicker();
      setStatus(saveStatus, "", null);
      renderPresetCards();
    }

    function resetPresetForm(clearStatus) {
      form.editingId = null;
      formTitle.textContent = "新建预设";
      for (const input of [
        nameInput,
        baseUrlInput,
        authHeaderInput,
        vertexProjectInput,
        modelInput,
        temperatureInput,
        maxTokensInput,
        topPInput,
        frequencyInput,
        presenceInput,
        headersInput,
        extraBodyInput,
        quickSecretInput,
        proxyNameInput,
        proxyUrlInput,
        proxyPasswordInput,
      ]) {
        input.value = "";
      }
      sourceSelect.value = AI_SOURCES[0].id;
      authModeSelect.value = "default";
      vertexAuthModeSelect.value = "express";
      jsonModeSelect.value = "";
      effortInput.value = "";
      quickSecretInput.value = "";
      baseUrlInput.value = AI_SOURCES[0].defaultBaseUrl ?? "";
      resetModelPicker();
      renderProxyOptions("");
      applyProxyPreset("");
      syncSource({ region: undefined, secretId: "" });
      if (clearStatus === true) setStatus(saveStatus, "", null);
      setStatus(secretStatus, "", null);
      setStatus(proxyStatus, "", null);
      renderPresetCards();
    }

    function renderPresetCards() {
      cardsHost.textContent = "";
      const presets = Array.isArray(state.view?.presets) ? state.view.presets : [];
      listMeta.textContent = `${presets.length} 个预设`;
      if (presets.length === 0) {
        cardsHost.appendChild(
          createEmptyState({
            el,
            title: "还没有 API 预设",
            description: "点击「+ 新建预设」，选择 API 来源并保存第一把密钥。",
          }),
        );
        return;
      }
      for (const preset of presets) {
        const meta = metaOfPreset(preset);
        const source = sourceOfPreset(preset);
        const cardStatus = createStatusBar();

        const copyButton = createButton({
          el,
          label: "复制",
          variant: "ghost",
          size: "sm",
          title: "复制这个预设",
          onClick: (event) => {
            event?.stopPropagation?.();
            void runMutation(
              cardStatus,
              () =>
                api(`/api/presets/${encodeURIComponent(preset.id)}/duplicate`, "POST", {
                  baseConfigRevision: state.revision,
                }),
              "已复制预设",
            );
          },
        });
        const deleteButton = createButton({
          el,
          label: "删除",
          variant: "danger",
          size: "sm",
          title: "删除这个预设",
          onClick: (event) => {
            event?.stopPropagation?.();
            openConfirm({
              title: "删除 API 预设",
              message: `确定删除预设「${preset.name}」？被模型分配引用的预设会被服务端拒绝（PRESET_IN_USE）。`,
              confirmLabel: "删除预设",
              onConfirm: () =>
                runMutation(
                  cardStatus,
                  () =>
                    api(`/api/presets/${encodeURIComponent(preset.id)}`, "DELETE", {
                      baseConfigRevision: state.revision,
                    }),
                  "已删除预设",
                ),
            });
          },
        });

        const card = createCard({
          el,
          title: preset.name,
          subtitle: `${source.label} · ${preset.model}`,
          actions: [copyButton, deleteButton],
        });
        card.root.classList.add("cfg-preset-card");
        if (preset.id === form.editingId) card.root.classList.add("is-active");

        const badges = el("div", "cfg-row cfg-badge-row");
        badges.appendChild(createBadge({ el, text: meta.badge, tone: meta.tone }).root);
        if (authModeOfPreset(preset) === "none") {
          badges.appendChild(createBadge({ el, text: "免密钥", tone: "neutral" }).root);
        }
        if (authModeOfPreset(preset) === "header") {
          badges.appendChild(createBadge({ el, text: "自定义认证头", tone: "warning" }).root);
        }
        if (preset.proxyUrl) {
          badges.appendChild(createBadge({ el, text: "走反代", tone: "accent" }).root);
        }
        card.body.append(badges, el("div", "cfg-preset-url muted", preset.baseUrl), cardStatus);
        card.root.onclick = () => selectPreset(preset.id);
        cardsHost.appendChild(card.root);
      }
    }

    function presetFormValues() {
      return {
        id: form.editingId ?? undefined,
        name: nameInput.value,
        sourceId: sourceSelect.value,
        region: currentRegion(),
        baseUrl: baseUrlInput.value,
        vertexProjectId: vertexProjectInput.value,
        vertexAuthMode: vertexAuthModeSelect.value,
        model: modelInput.value,
        secretId: selectedSecretId(),
        authMode: authModeSelect.value,
        authHeaderName: authHeaderInput.value,
        proxyPresetId: proxySelect.value,
        proxyUrl: proxyUrlInput.value,
        jsonMode: jsonModeSelect.value,
        reasoningEffort: effortInput.value,
        temperature: temperatureInput.value,
        maxTokens: maxTokensInput.value,
        topP: topPInput.value,
        frequencyPenalty: frequencyInput.value,
        presencePenalty: presenceInput.value,
        customHeaders: headersInput.value,
        extraBody: extraBodyInput.value,
      };
    }

    function probeFormValues() {
      const source = currentSource();
      const custom = source.id === "custom_openai";
      const noKey = custom && authModeSelect.value === "none";
      return {
        presetId: form.editingId ?? undefined,
        sourceId: source.id,
        region: currentRegion(),
        baseUrl: baseUrlInput.value,
        vertexProjectId: vertexProjectInput.value,
        vertexAuthMode: vertexAuthModeSelect.value,
        secretId: selectedSecretId() || undefined,
        apiKey: noKey ? undefined : quickSecretInput.value.trim() || undefined,
        authMode: custom ? authModeSelect.value : undefined,
        authHeaderName: custom ? authHeaderInput.value : "",
        proxyPresetId: proxySelect.value || undefined,
        proxyUrl: proxyUrlInput.value,
        proxyPassword: proxyPasswordInput.value,
      };
    }

    async function savePreset() {
      let preset;
      try {
        preset = buildPresetPayload(presetFormValues());
      } catch (err) {
        setStatus(saveStatus, err?.message ?? String(err), "error");
        return;
      }
      const ok = await runMutation(
        saveStatus,
        () => api("/api/presets", "POST", { preset, baseConfigRevision: state.revision }),
        form.editingId === null ? "预设已创建并热生效" : "预设已保存并热生效",
      );
      if (ok) resetPresetForm(false);
    }

    async function fetchModels() {
      let body;
      try {
        body = buildModelsFetchBody(probeFormValues());
      } catch (err) {
        setStatus(modelStatus, err?.message ?? String(err), "error");
        return;
      }
      setStatus(modelStatus, "正在拉取 LLM 模型列表…", "info");
      fetchModelsButton.disabled = true;
      try {
        const data = await api("/api/presets/models", "POST", body);
        const models = Array.isArray(data?.models)
          ? data.models
              .filter((item) => typeof item === "string" && item.trim() !== "")
              .map((item) => item.trim())
          : [];
        fillModelPicker(models);
        if (models.length === 0) {
          setStatus(modelStatus, "拉取成功，但上游没有返回可用 LLM 模型", "info");
        } else {
          setStatus(modelStatus, `已拉取 ${models.length} 个 LLM 模型，可点选填入`, "success");
        }
      } catch (err) {
        setStatus(modelStatus, `拉取失败：${err?.message ?? String(err)}`, "error");
      } finally {
        fetchModelsButton.disabled = false;
      }
    }

    async function testConnection() {
      let body;
      try {
        body = buildConnectionTestBody({ ...probeFormValues(), model: modelInput.value });
      } catch (err) {
        setStatus(testStatus, err?.message ?? String(err), "error");
        return;
      }
      setStatus(testStatus, "正在测试连通性…", "info");
      testButton.disabled = true;
      try {
        const data = await api("/api/presets/test", "POST", body);
        const latency = data?.latencyMs;
        const preview = String(data?.preview ?? "").trim() || "（空回复）";
        setStatus(testStatus, `连通成功 · ${latency ?? "?"}ms · 回复：${preview}`, "success");
      } catch (err) {
        setStatus(testStatus, `连通失败：${err?.message ?? String(err)}`, "error");
      } finally {
        testButton.disabled = false;
      }
    }

    resetPresetForm(false);
    return {
      root: pane,
      refresh: () => {
        renderPresetCards();
        renderProxyOptions(proxySelect.value);
        renderSecretOptions(secretSelect.value);
        renderSourceEndpointHint();
      },
    };
  }

  // =========================================================================
  // Tab 2：密钥库
  // =========================================================================
  function buildSecretsTab() {
    const pane = el("section", "cfg-pane");
    pane.id = "cfg-pane-secrets";

    const addCard = createCard({
      el,
      title: "新增密钥",
      subtitle: "密钥只写入、不回显；同一分类至多一条启用记录。",
    });
    addCard.root.classList.add("cfg-card");
    const kindInput = createInput({
      el,
      value: SECRET_KIND,
      placeholder: "分类：deepseek / openai / anthropic / google / vertex / proxy …",
    });
    kindInput.setAttribute("list", secretKindListId);
    const labelInput = createInput({ el, placeholder: "标签：例如 主力 key / 备用 key" });
    const valueInput = createInput({
      el,
      type: "password",
      placeholder: "密钥值（只写入，不回显）",
    });
    const addButton = createButton({
      el,
      label: "新增密钥",
      variant: "primary",
      onClick: () => {
        void addSecret();
      },
    });
    const addStatus = createStatusBar();
    const addGrid = el("div", "cfg-form-grid");
    addGrid.append(
      field(
        "密钥分类",
        kindInput,
        "可选全部来源分类（deepseek / openai / anthropic / google / vertex / xai / glm / minimax / doubao / openrouter / siliconflow）与反代密码分类 proxy。",
      ),
      field("标签", labelInput, "用于在下拉与列表中区分多把密钥。"),
      field("密钥值", valueInput, "只写入服务端，公共视图只返回末 4 位掩码。"),
    );
    const addActions = el("div", "cfg-row cfg-actions");
    addActions.appendChild(addButton);
    const secretKindList = el("datalist");
    secretKindList.id = secretKindListId;
    for (const kind of SECRET_KIND_OPTIONS) secretKindList.appendChild(option(kind, kind));
    addCard.body.append(addGrid, addActions, addStatus, secretKindList);

    const listCard = createCard({
      el,
      title: "已存密钥",
      subtitle: "按分类分组；「启用」= 该分类解析预设时的默认密钥。",
    });
    listCard.root.classList.add("cfg-card");
    const listHost = el("div", "cfg-grid");
    const listStatus = createStatusBar();
    listCard.body.append(listHost, listStatus);

    pane.append(addCard.root, listCard.root);

    async function addSecret() {
      let body;
      try {
        body = buildSecretWriteBody({
          label: labelInput.value,
          value: valueInput.value,
          kind: kindInput.value,
        });
      } catch (err) {
        setStatus(addStatus, err?.message ?? String(err), "error");
        return;
      }
      const ok = await runMutation(
        addStatus,
        () => api("/api/secrets", "POST", { ...body, baseConfigRevision: state.revision }),
        "密钥已新增",
      );
      if (ok) {
        labelInput.value = "";
        valueInput.value = "";
      }
    }

    function secretRow(kind, record) {
      const row = el("div", "cfg-row cfg-secret-row");
      const labelEl = el("span", "cfg-secret-label", record.label);
      row.append(labelEl, el("span", "muted cfg-secret-masked", record.maskedValue));
      if (record.active) {
        row.appendChild(createBadge({ el, text: "使用中", tone: "success" }).root);
      }

      const renameWrap = el("span", "cfg-row cfg-rename-row");
      const renameInput = createInput({ el, value: record.label, ariaLabel: "新标签" });
      const renameSave = createButton({
        el,
        label: "保存",
        variant: "primary",
        size: "sm",
        onClick: () => {
          void saveRename();
        },
      });
      const renameCancel = createButton({
        el,
        label: "取消",
        variant: "ghost",
        size: "sm",
        onClick: () => showRename(false),
      });
      renameWrap.append(renameInput, renameSave, renameCancel);
      setHidden(renameWrap, true);

      const activateButton = createButton({
        el,
        label: "启用",
        variant: "secondary",
        size: "sm",
        disabled: record.active,
        title: "切换该分类的启用密钥",
        onClick: () => {
          void runMutation(
            listStatus,
            () =>
              api(
                `/api/secrets/${encodeURIComponent(kind)}/${encodeURIComponent(record.id)}/activate`,
                "POST",
                { baseConfigRevision: state.revision },
              ),
            "已切换启用密钥",
          );
        },
      });
      const renameButton = createButton({
        el,
        label: "重命名",
        variant: "ghost",
        size: "sm",
        onClick: () => showRename(true),
      });
      const deleteButton = createButton({
        el,
        label: "删除",
        variant: "danger",
        size: "sm",
        onClick: () => {
          openConfirm({
            title: "删除密钥",
            message: `确定删除密钥「${record.label}」（${record.maskedValue}）？引用它的预设会回落到该分类的启用密钥。`,
            confirmLabel: "删除密钥",
            onConfirm: () =>
              runMutation(
                listStatus,
                () =>
                  api(
                    `/api/secrets/${encodeURIComponent(kind)}/${encodeURIComponent(record.id)}`,
                    "DELETE",
                    { baseConfigRevision: state.revision },
                  ),
                "已删除密钥",
              ),
          });
        },
      });
      const viewButton = createButton({
        el,
        label: "查看明文",
        variant: "ghost",
        size: "sm",
        title: "仅在服务端开启 allowKeysExposure 时可用",
        onClick: () => {
          void viewPlain();
        },
      });
      const reveal = el("span", "muted cfg-secret-reveal");

      function showRename(show) {
        setHidden(labelEl, show);
        setHidden(renameButton, show);
        setHidden(renameWrap, !show);
        if (show) {
          renameInput.value = record.label;
          renameInput.focus?.();
        }
      }

      async function saveRename() {
        let body;
        try {
          body = buildSecretRenameBody({ label: renameInput.value });
        } catch (err) {
          setStatus(listStatus, err?.message ?? String(err), "error");
          return;
        }
        await runMutation(
          listStatus,
          () =>
            api(
              `/api/secrets/${encodeURIComponent(kind)}/${encodeURIComponent(record.id)}/rename`,
              "POST",
              { ...body, baseConfigRevision: state.revision },
            ),
          "已重命名",
        );
      }

      async function viewPlain() {
        reveal.textContent = "";
        try {
          const data = await api(
            `/api/secrets/${encodeURIComponent(kind)}/${encodeURIComponent(record.id)}/view`,
          );
          reveal.textContent = `明文：${data.value}`;
        } catch (err) {
          reveal.textContent =
            err?.code === "FORBIDDEN"
              ? "服务端未开启密钥明文暴露（allowKeysExposure=false）"
              : `查看失败：${err?.message ?? String(err)}`;
        }
      }

      row.append(activateButton, renameButton, deleteButton, viewButton, renameWrap, reveal);
      return row;
    }

    function renderSecrets() {
      listHost.textContent = "";
      const secrets = state.view?.secrets ?? {};
      const kinds = Object.keys(secrets).sort();
      if (kinds.length === 0) {
        listHost.appendChild(
          createEmptyState({
            el,
            title: "还没有保存的密钥",
            description: "在上方新增第一把密钥；官方来源也可在「API 连接与预设」里一键保存。",
          }),
        );
        return;
      }
      for (const kind of kinds) {
        const records = Array.isArray(secrets[kind]) ? secrets[kind] : [];
        const group = createCard({
          el,
          title: `分类：${kind} · ${secretKindLabel(kind)}`,
          subtitle: `${records.length} 把密钥`,
        });
        group.root.classList.add("cfg-card");
        if (records.length === 0) {
          group.body.appendChild(el("div", "muted", "（该分类还没有密钥）"));
        } else {
          for (const record of records) group.body.appendChild(secretRow(kind, record));
        }
        listHost.appendChild(group.root);
      }
    }

    renderSecrets();
    return { root: pane, refresh: renderSecrets };
  }

  // =========================================================================
  // Tab 3：模型分配
  // =========================================================================
  function buildAssignmentsTab() {
    const pane = el("section", "cfg-pane");
    pane.id = "cfg-pane-bindings";
    const card = createCard({
      el,
      title: "模型分配",
      subtitle: "为角色、次级单位、GM、正文、通用生成五个功能模块分别指定模型预设；保存即热生效。",
    });
    card.root.classList.add("cfg-card");
    const grid = el("div", "cfg-grid");
    const selects = {};
    const previews = {};

    for (const kind of MODULE_KINDS) {
      const item = el("div", "cfg-card cfg-binding-card");
      item.appendChild(el("div", "cfg-binding-title", MODULE_LABELS[kind]));
      item.appendChild(el("div", "cfg-binding-desc muted", MODULE_HINTS[kind]));
      const select = createSelect({
        el,
        value: "",
        ariaLabel: `${MODULE_LABELS[kind]}功能模块使用的预设`,
        options: [{ value: "", label: "（未指定）" }],
        onChange: () => renderAssignmentPreview(kind),
      });
      const preview = el("div", "cfg-row cfg-binding-preview");
      item.append(select, preview);
      grid.appendChild(item);
      selects[kind] = select;
      previews[kind] = preview;
    }

    const saveButton = createButton({
      el,
      label: "保存模型分配",
      variant: "primary",
      onClick: () => {
        void saveAssignments();
      },
    });
    const status = createStatusBar();
    const actions = el("div", "cfg-row cfg-actions");
    actions.appendChild(saveButton);
    card.body.append(grid, actions, status);
    pane.appendChild(card.root);

    function presetOf(id) {
      return (state.view?.presets ?? []).find((item) => item.id === id) ?? null;
    }

    function renderAssignmentPreview(kind) {
      const preview = previews[kind];
      preview.textContent = "";
      const preset = presetOf(selects[kind].value);
      if (preset === null) {
        preview.appendChild(
          el(
            "span",
            "muted",
            kind === "skill"
              ? "未指定 → 跟随 GM 的预设"
              : kind === "secondary"
                ? "未指定 → 跟随角色的预设"
                : "未指定：该功能模块没有可用预设",
          ),
        );
        return;
      }
      const source = sourceOfPreset(preset);
      const proxy = proxyPresetsOf(state.view).find((item) => item.id === preset.proxyPresetId);
      const proxyText = preset.proxyUrl
        ? proxy === undefined
          ? `走反代：${preset.proxyUrl}`
          : `走反代：${proxy.name}`
        : "直连官方端点";
      preview.append(
        createBadge({ el, text: source.label, tone: metaOfPreset(preset).tone }).root,
        el("span", "cfg-binding-model", preset.model),
        el("span", "cfg-binding-url muted", proxyText),
      );
    }

    function render() {
      const assignments = state.view?.settings?.agentPresets ?? {};
      for (const kind of MODULE_KINDS) {
        const select = selects[kind];
        const previous = assignments[kind] ?? "";
        select.textContent = "";
        select.appendChild(option("", "（未指定）"));
        for (const preset of state.view?.presets ?? []) {
          select.appendChild(option(preset.id, `${preset.name} · ${preset.model}`));
        }
        select.value = previous;
        if (select.value !== previous) select.value = "";
        renderAssignmentPreview(kind);
      }
    }

    async function saveAssignments() {
      const patch = buildModelAssignmentPatch({
        character: selects.character.value,
        secondary: selects.secondary.value,
        gm: selects.gm.value,
        prose: selects.prose.value,
        skill: selects.skill.value,
      });
      await runMutation(
        status,
        () => api("/api/config", "PUT", { ...patch, baseConfigRevision: state.revision }),
        "模型分配已保存并热生效",
      );
    }

    render();
    return { root: pane, refresh: render };
  }

  // =========================================================================
  // Tab 4：运行设置
  // =========================================================================
  function buildRuntimeTab() {
    const pane = el("section", "cfg-pane");
    pane.id = "cfg-pane-runtime";
    const card = createCard({
      el,
      title: "运行设置",
      subtitle: "只影响会话编排；保存即热生效，无需重启会话。",
    });
    card.root.classList.add("cfg-card");
    const pwInput = createInput({
      el,
      type: "number",
      min: 0,
      step: 1,
      placeholder: "留空 = 保持当前值（默认 5）",
    });
    const gmInput = createInput({
      el,
      type: "number",
      min: 1,
      step: 1,
      placeholder: "留空 = 保持当前值（默认 3）",
    });
    const grid = el("div", "cfg-form-grid");
    grid.append(
      field(
        "正文滑窗轮数（proseWindowTurns）",
        pwInput,
        "正文提示词回溯的历史轮数；0 = 只带当前轮。",
      ),
      field(
        "GM 强制间隔（gmIntervalCycles）",
        gmInput,
        "每 N 个行动周期强制触发一次 GM 裁决；必须是 ≥1 的整数。",
      ),
    );
    const saveButton = createButton({
      el,
      label: "保存运行设置",
      variant: "primary",
      onClick: () => {
        void saveRuntime();
      },
    });
    const status = createStatusBar();
    const actions = el("div", "cfg-row cfg-actions");
    actions.appendChild(saveButton);
    card.body.append(grid, actions, status);
    pane.appendChild(card.root);

    async function saveRuntime() {
      let patch;
      try {
        patch = buildSettingsPatch({
          proseWindowTurns: pwInput.value,
          gmIntervalCycles: gmInput.value,
        });
      } catch (err) {
        setStatus(status, err?.message ?? String(err), "error");
        return;
      }
      if (Object.keys(patch).length === 0) {
        setStatus(status, "两个字段都为空，没有可保存的改动", "info");
        return;
      }
      await runMutation(
        status,
        () => api("/api/config", "PUT", { ...patch, baseConfigRevision: state.revision }),
        "运行设置已保存并热生效",
      );
    }

    function refresh() {
      const settings = state.view?.settings ?? {};
      if (document.activeElement !== pwInput) pwInput.value = settings.proseWindowTurns ?? "";
      if (document.activeElement !== gmInput) gmInput.value = settings.gmIntervalCycles ?? "";
    }

    refresh();
    return { root: pane, refresh };
  }

  // =========================================================================
  // 装配四区
  // =========================================================================
  const presetsTab = buildPresetsTab();
  const assignmentsTab = buildAssignmentsTab();
  const secretsTab = buildSecretsTab();
  const runtimeTab = buildRuntimeTab();

  const panes = {
    presets: presetsTab.root,
    bindings: assignmentsTab.root,
    secrets: secretsTab.root,
    runtime: runtimeTab.root,
  };
  for (const node of Object.values(panes)) root.appendChild(node);

  refreshAll = () => {
    presetsTab.refresh();
    assignmentsTab.refresh();
    secretsTab.refresh();
    runtimeTab.refresh();
  };

  function renderTab() {
    for (const [name, node] of Object.entries(panes)) {
      const active = name === state.tab;
      node.hidden = !active;
      node.style.display = active ? "" : "none";
    }
  }

  refreshAll();
  renderTab();
}
