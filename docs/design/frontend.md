# 前端架构、状态栏与可定制区

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§10.1–10.5`）｜参考：[GLOSSARY.md](../GLOSSARY.md) · [ADR 0027](../adr/0027-frontend-ui-contract-freeze.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · [变量与数值规则](./vars-and-rules.md) · [TAG 与行动能力](./tags-and-abilities.md) · [时间与调度](./scheduler-and-lifecycle.md) · [真相与运行时](./truth-and-runtime.md) · **前端架构**
>
> 本文档对应原 `DESIGN.md` 的 **§10（§10.1–§10.5）**，描述无构建 Vanilla 前端应用壳、三层样式与组件库、游玩页布局与交互、状态栏与可定制区、作者页主从分栏工作台，以及主页/会话页/多协议配置工作台。

---

## 1. 前端应用壳、样式分层与通用组件（原 §10.1）

### 1.1 无构建三层样式（单出处令牌 + 内置明/暗双模式）

- `web/index.html` 在样式表前以防闪烁脚本同步 `<html data-theme>`（首次跟随 `prefers-color-scheme`，手动切换持久化 `localStorage["ofair.theme"]`）。
- 样式按序引入三层：
  1. `web/tokens.css`：全站唯一允许色彩字面量的样式文件，采用参考 Google AI Studio 的现代干净白板美学基调，对称定义 `[data-theme="light"]` 与 `[data-theme="dark"]` 两套完整 `--of-*` 色板、结构/过渡/布局令牌、自适应细滚动条、`.tabular-nums` 等宽数字、`:focus-visible` 轮廓与 `prefers-reduced-motion`；
  2. `web/components.css`：通用组件 `.of-*` 样式；
  3. `web/style.css`：应用壳、页面布局与状态栏样式。
- 除 `tokens.css` 外禁止裸 `#hex`/`rgb()`/`rgba()`/`hsl()`，由 `test/webCssTokensContract.test.ts` 机械守护。

### 1.2 两级导航应用壳（`web/shell.js`）

分**父级主菜单态**（`.app-shell.is-home`，默认首屏）与 **6 页签工作区态**两层：

- **主菜单态**：全屏隐藏左侧导航 `#side`、导航拖动柄 `.shell-nav-splitter`、窄屏抽屉钮 `.shell-menu-btn` 与工作区页标题；顶栏左侧展示品牌标 `.shell-home-brand`，右侧置有独立的明/暗主题切换钮 `.shell-topbar-theme-btn`（与侧栏底部主题钮双向同步）与页面动作插槽。
- **工作区态**：
  - **左侧导航 `#side`**：分组线性图标可折叠导航，顶部独立「返回主菜单」钮 `.shell-back-home` + 三分组 `游玩 / 创作 / 系统` 共 6 页签 + 底部「深色/浅色模式」切换钮。折叠态经 `localStorage["ofair.navCollapsed"]` 持久化；`< 900px` 转为左侧抽屉 + 遮罩，支持点击遮罩与 `Escape` 关闭，由 `resolveInitialTheme` 与 `setTheme` 维护。
  - **顶栏 `#topbar`**：桌面单层 `48px`，`< 900px` 窄屏支持受控折行与动作区横向滚动防裁切；左侧当前页标题 + 页面上下文插槽 `.shell-topbar-slot`，右侧极简连接圆点/会话与运行态微胶囊 + 页面动作插槽 `.shell-topbar-actions`；经 `setTopbarSlot` / `setPlayTopbarSlot` 随切页清空与恢复。
  - **内容宿主 `#content`**：游玩页常驻不销毁并附加 `.content-play` 锁外层滚动；其余页签按路由 epoch 守卫走「加载态 → 离屏构建 → 整体换入 / 可重试错误态」。
- **响应式断点**：宽屏 `>= 1280px`、中屏 `900px–1279px`、窄屏 `< 900px`。

### 1.3 通用组件库（`web/ui/`）

纯原生 ESM 工厂（`el` 注入、import 期零副作用、不依赖具体页面、全 `textContent`），聚合为六模块（`icons` / `primitives` / `navigation` / `overlays` / `data-display` / `resizer`）与统一出口 `web/ui/index.js`：

- 29 个线性 SVG 图标（`createElementNS` 构造，无 `innerHTML`）；
- 基础控件：按钮、输入、选择、进度条、徽章、Toggle Switch（`role="switch"`）；
- 导航与容器：分段胶囊（`createSegmented`）、页签（`role="tablist"` + 方向键/`Home`/`End` 跳过禁用项）、树（展开记忆 + 键盘操作）；
- 浮层与反馈：弹窗（`role="dialog"` + `Esc` 关闭 + `Tab` 焦点陷阱 + 焦点恢复）、提示条、互斥弹出面板（`createPopover` / `createPopoverGroup`，点击外部与 `Esc` 自动收起）、轻量悬浮卡（`createHoverCard`，悬停/聚焦/点击懒渲染、视口自动翻转钳制与 `Esc`/外部关闭）；
- 尺寸与数据展示：分区拖动柄（`createSplitter`，横/纵拖动、`min`/`max` 钳制、双击恢复默认、持久化与方向键微调）、卡片、表格（空行自动回退空态）、空态、错误态（支持错误码、校验明细列表与重试）、加载态。

### 1.4 可拖动工作台分区与冻结边界

- **可拖动侧栏宽度**（桌面端隐形高亮分割线拖动调整并持久化，折叠态与 `< 900px` 窄屏自动隐藏）：
  - 左导航右缘：`160–340px`（`ofair.navWidth`）；
  - 游玩页右侧检视栏左缘：`260–640px`（`ofair.sideWidth`）。
  - 游玩页底部工作台采用真悬浮式胶囊句柄自由拖动定位（见 [§2.1](#21-单层顶栏全屏主舞台与真悬浮工作台webpagesplayjs)）。
- **单向数据流与冻结边界**（见 [adr/0027](../adr/0027-frontend-ui-contract-freeze.md)）：视图不藏匿权威业务状态，游玩页视图消费 `session-store` 投影并经 `protocol` 或输入草稿单向发意图；冻结的是应用壳槽位、可定制区挂载/滚动归属与既有状态栏类名向后兼容，视觉参数（令牌数值）可无损调整，主舞台内部呈现与部件库类型集合保持向前可扩展。

---

## 2. 游玩页布局与交互（原 §10.2）

### 2.1 单层顶栏、全屏主舞台与真悬浮工作台（`web/pages/play.js`）

- **顶栏注入（`setPlayTopbarSlot`）**：
  - 左侧：正在游玩世界包的品牌预留展示槽（`.play-world-brand`：预留 LOGO / 艺术字标题 / Slogan 或当前存档别名）、「展开 | 精简」阅读密度切换（持久化 `ofair.streamCompact`）与「词条」主舞台实体悬浮开关（持久化 `ofair.stageEnrich`，默认开启）；
  - 右侧：「地图」按钮与右侧检视栏开关钮（桌面切换 `#play.is-side-collapsed` 并持久化 `ofair.sideCollapsed`，`< 900px` 窄屏切换右侧抽屉 `#play.is-side-open`）。
- **主区 `.play-main`**：由铺满至屏幕最底的**主舞台槽位** `.play-stage` 与右侧只读检视栏 `#sidepanel` 组成（间置右侧栏拖动柄）。
- **底部悬浮复合区 `.play-dock`**：真正的悬浮层覆盖在主舞台上方（外圈点击/滚轮穿透、`#stream` 底部预留净空），支持经顶部胶囊把手在主舞台底部 25% 范围内自由拖动定位（双击复位，持久化 `ofair.dockOffset`；窄屏居中贴底）；内部按固定顺序挂载：
  1. 升级子对话；
  2. 底部状态栏；
  3. 悬浮 Composer 卡片。

### 2.2 主舞台 Hero 欢迎页、开局弹窗、头像与掷骰/实体富文本装饰

源码：`views/play-stream.js` + `views/stage-enrich-model.js` + `views/play-status-model.js`。

- **排印与欢迎舞台**：
  - `#stream` 内容居中限宽 `820px`（滚动条贴主舞台右缘）。
  - 空会话/空历史（含零事件旧存档）经 `isPlayEmpty` 呈现放大居中的 Hero 欢迎舞台（大号标题与主次按钮占据视觉重心），点击「开始新会话」弹出开局弹窗（`.new-session-modal`：世界包卡片选择 + 可选开场白选择 + 可选世界包自定义创角区 + 可选存档命名并经 `/api/sessions/:id/rename` 落盘）。
- **开局自定义创角宿主（`views/ui-event-host.js` + `views/ui-event-host-model.js`）**：
  - 开局创角是统一世界包前端事件机制中的内置保留事件 `creation`：游玩页与主页/会话页的「新建会话」弹窗共用 `createCreationHost`，切换世界包时拉取 `GET /api/worlds/:setId/creation-info`（从 `ui/` 解析 `creation` 事件），无入口则保持隐藏；有入口则自动扩宽弹窗（`.is-wide-creation`）并经 `mountUiIframeHost` 挂载隔离 `<iframe>`（`sandbox="allow-scripts allow-forms allow-same-origin"`，严格核验 `event.source === iframe.contentWindow`）。
  - 统一双向 `postMessage` 协议（`ofair:ui:*`，`protocolVersion: 1`）：
    - **宿主 → 页面 `ofair:ui:init`**（iframe `load` 及收到 `ofair:ui:ready` 时下发）：含 `event: "creation"`、`worldSetId`、`theme`（`"light" | "dark"`）、`playerDefaults`、`characterTemplate`、`avatars`、`maps`（含 `bindings` 与 `backgroundUrl`）、`apiBase`。
    - **页面 → 宿主 `ofair:ui:state`**：`{ valid?, error?, vars?, avatar?, avatarUpload? }`；`valid: false` 时宿主禁用「开始冒险」并展示内联 `error`，提交时由 `buildPlayerOverrides` 合成 `new_session.playerOverrides`（`avatarUpload` 优先于 `avatar`，空覆写自动省略）。
    - **页面 → 宿主 `ofair:ui:resize`**：`{ height }` 经 `[180, 1200]` px 钳制后动态调整 iframe 高度。
    - **页面 ↔ 宿主头像剪裁桥接**：页面发送 `ofair:ui:pick-avatar`（`{ requestId?, characterName? }`）呼起框架内置 `openAvatarCropperModal` 1:1 剪裁弹窗，确认或取消后宿主回发 `ofair:ui:avatar-picked`（`{ requestId, cancelled, filename?, mimeType?, dataBase64? }`）。
- **卡片与头像渲染**：
  - 正文卡无重外框精装排印、操作头常态弱化悬停清晰。
  - 玩家卡与角色/次级单位卡头均通过统一渲染器展示角色头像（`GET /api/session/assets/avatars/:filename`，拟真模式下尊重 `status.denied`，未设置或加载失败平滑回退首字圆标）。
  - 角色决策/GM 裁决/技能步做成可折叠过程卡（默认展开，可一键切「精简」折叠为单行摘要胶囊，亦支持单卡原地展开/收起；流式生成中恒展开并带呼吸指示点）；GM 裁决卡渲染 `travels` 旅途目标与经地图测算覆写后的 `effectiveDurations` 实际耗时（分钟），突发卡对 `peaceful: true` 的旅途唤醒渲染 `.panel-incident--peaceful`「旅途见闻」标题与元数据。
  - 思考链收拢为默认折叠的 `<details class="reasoning-box">` 胶囊。
- **掷骰溯源角标**：凡步骤携带非空 `rolls`（玩家/角色/GM/突发卡），卡头渲染骰子溯源角标（`.stage-roll-badge`），经 `createHoverCard` 悬浮展开每条掷骰的来源、公式、逐颗骰点、优劣势取舍、总值与 `gate` 通过/失败徽标。
- **实体富文本装饰（`stage-enrich-model.js`）**：
  - 定稿叙事文本（决策台词/行动、GM 事件、突发文本、开场白与正文）在真相层保持 100% 纯自然语言（零 LLM 标记）。
  - 渲染期按当前拟真/全知视角与 `status.denied` 动态构建 TAG 安全可见实体词典（覆盖可见角色、技能、持续状态、装备/物品与世界具名条目；拟真模式下被 `denied` 遮蔽的实体不入词典、可见实体内的 `denied` 字段全部剥离防剧透），跳过围栏与行内代码块执行最长匹配高亮并挂载悬浮介绍卡。
  - 实体配置可选 `icon`（`GET /api/session/assets/icons/:filename`）或角色 `avatar` 时自动在词条前插入 `1em` 内联图标（`alt=""` 不污染纯文本、加载失败自动移除）。
  - 切换顶栏「词条」开关或状态栏拟真/全知模式即刻同步刷新。
- **状态横幅与回底钮**：
  - 顶部状态横幅由 `derivePlayBanner` 按**八级优先级**驱动：断线 → 连接中 → 流式生成中 → 已中止 → 突发判定中 → 世界暂停待继续 → 待答邀请 → 就绪隐藏。
  - 上滑松钉时于悬浮工作台上方浮现「↓ 回到底部」胶囊钮。

### 2.3 悬浮 Composer、上弹大输入框与 Popover 渐进披露

源码：`views/play-input.js` + `views/actions-panel.js`。

- **三块输入与上弹大输入框**：
  - 主控模式三块输入（台词 / 行动 / 内心含意图）桌面紧凑三列并排、窄屏自动转单列。
  - 点击任意输入框（台词/行动/内心或上帝指令）在 Composer 正上方以 `opacity`/`transform`/`visibility` 双向平滑动画展开与收回等宽多行大输入框（双向实时同步、`Enter` 换行、滚轮浏览、`Ctrl/Cmd+Enter` 发送）；点击右下圆形向下箭头按钮（或 `Escape`）平滑收回；展开时直接点击下方其他输入框原地无缝切换编辑字段并高亮对应预览框。
- **邀请与摘要行**：待答邀请在卡片顶部以独立应答横条呈现「接受 / 拒绝」；所有已附加动作与标记汇入统一胶囊摘要行（空时隐藏）。
- **底行工具栏 Popover 群**：动作选择（`embedded: true`，支持 `consumes_action_slot: false` 独立开放、`requires_target: false` 免选目标与 `selectors` 数据条目下拉选择器及 `selections` 标记构造）、标记表单（GM 请求/联系/唤醒/确认/挂断）、关系记录、写作指令槽与 5 项暂停 Toggle Switch 均收拢在底行工具栏并经 `createPopoverGroup` 互斥向上弹出。
- **主操作与观察者忙碌卡**：右侧只保留唯一高对比主操作区（发送 / 停止 / 继续）；NPC 处于 `await_ui_event_npc` 独占界面事件子阶段时，主舞台显示观察者忙碌卡（`.play-ui-busy-card`）与停止按钮，同步展示当前角色与事件处理进度（来自 `ui_event_busy` WS 广播）。

### 2.4 统一前端 UI 事件通道、双生命周期事件宿主与 Toast 通知（`views/play-ui-events.js` + `views/ui-event-host.js`）

- 世界包可在 `data/assets/{setId}/ui/` 下放置前端事件页面（零配置自动发现 `ui/<eventName>/index.html` 或 `ui/<eventName>.html`，亦可用可选 `ui/events.json` 映射自定义入口、标题、`mode`（`"on_turn" | "immediate" | "persistent"`）、`scope`（`"actor" | "location" | "global"`）、`generators` 白名单及可选 `npc` 多轮配置；`creation` 为保留事件名，供开局创角共用），由 `GET /api/worlds/:setId/ui/*assetPath` 与 `GET /api/worlds/:setId/ui-events` 托管与发现。
- 收到 `transition.changed.uiEvents` 时，先按序向 `window` 派发可取消的 `CustomEvent("ofair:ui-event", { detail: item, cancelable: true })` 供自定义前端脚本拦截；进入 `await_ui_event_player`（`immediate` 独占）或恢复到玩家常规 `await_player` 轮次（无突发挂起、无待答邀请）时，游玩页通过 `uiEventModalHost.syncPendingEvents()` 拉取未消费事件自动入队弹窗。
- **持续挂载面板筹码栏（`persistent`）**：`mountedEvents` 在主界面以筹码栏常驻展示（不阻塞主循环）；点击筹码调用 `openMountedEvent` 随时打开/重新打开对应事件窗，关闭窗口仅收起而不发送 `dismiss`。
- 未被 `preventDefault()` 取消的条目经 `createUiEventModalHost` 按当前世界包事件表分流（带 `pendingId` 的绑定事件按 `pendingId` 去重，防止重复弹窗）：
  - **命中世界包 `ui/` 事件**：按序入队弹出 `.of-modal.of-ui-event-modal` 隔离 `<iframe>` 弹窗；弹窗打开前拉取 `GET /api/session/ui-event/context`（严格按玩家读者视野经 TAG 过滤并脱壳的 `{ runId, revision, worldSetId, playerCid, world, player, pendingEvents, activeImmediate, mountedEvents, uiBusy }`，绝不暴露其他角色私有树或 `sys`）并经 `ofair:ui:init` 下发；
  - **受控预览生成（`ofair:ui:generate` ↔ `ofair:ui:generate-result`）**：宿主维护单事件串行生成锁，顶栏展示「AI 生成中…」与「停止」取消条，经 `POST /api/session/ui-event/generate` 执行零副作用干跑预览生成（支持克隆副本 `previewVars`、配额计数与 `AbortSignal` 取消）并将结果回传页面；
  - **多轮与最终提交（`ofair:ui:submit`）**：页面提交 `{ requestId?, vars, done?, summary? }`，宿主调用 `POST /api/session/ui-event/submit`（校验路径、类型与 `actions` 编译/作用域唯一性、阻断 `program`/`formula`/`sys.*`/未声明路径、保留既有末端 `tags` 外壳并走 `draft` → 级联重算 → `CommitExecutor` 落盘，支持回溯与 `baseRevision` 乐观并发闸）；`done: false` 时独立提交新 revision、保留事件并回发最新 `ofair:ui:context` 供页面继续下一轮；回执经 `ofair:ui:result` 返回；带 `pendingId` 的非 `persistent` 事件在未提交时关闭弹窗，宿主自动发 `{ baseRevision, event, dismiss: true, pendingId }` 显式放弃并消费该待办（遇 409 自动拉最新 revision 重试一次）；切换会话自动清理。
  - **未命中任何自定义页面**（或事件表加载失败）：退化推入页面右下角堆叠 Toast（`.of-toast-stack`，上限 5 条、可关闭、`4500ms` 自动消失，会话切换时自动清空）。

### 2.5 右侧检视栏（`views/side-panel.js` + `views/status-panel.js`）

- 默认打开「状态」页签，顶部为分段切换「状态 | 事件」与「直接编辑 / 收起」操作钮。
- 状态页将「拟真 | 全知」视角切换收拢为侧栏底部右对齐的统一滑动分段胶囊（吸底固定、不占顶部空间、不展示模板按钮与兜底徽章）。
- 事件页仅保留清爽的结构化事件时间线列表（序号/id/时间/标签/内容/已知者与计数，无原始 JSON 切换）。

---

## 3. 状态栏与可定制区（原 §10.3）

### 3.1 视角投影与 `denied` 语义

- **状态栏 = 人类用户视角的变量渲染层**（不是提示词注入，不是真相）。
- 服务端随 `snapshot`/`transition` 下发 `status = {playerCid, denied[]}`：
  - **拟真模式**：以 `isPlayer` 角色的有效 TAG 集逐末端求值——落盘 `has_tag` 池（从动公式已统一并入自身 `cid`、`location.coords[*].regions ∪ location.name`、频道号与 `channel_methods`）+ `cid`/`channel`/`location` 开放类别实例（`location` 汇总各角色 `coords[*].regions ∪ location.name`），与注入侧同一口径（复用 `actionReaderScope`）；失败末端的绝对路径（`world.time.h` / `characters.C0.skills[0].name`）进 `denied`。
  - **全知模式**：恒空（`系统全知` 穿透全部渠道链，不需要第二套计算）。
  - `appearance=false` 且非玩家自身的角色子树逐末端经 `extendAllChains(tags, "fappear")` 虚拟扩链；`world`/`characters` 两树求值前做 `vars-tags` 读取期合并（`cid` 类按属主分发，含 `extend_tags` 与宿主 `host_extend_tags`）；**不套用升级/余额的进度门控**（那是 GM/正文可见性，玩家自己的点数必须可见）。
- **`denied` 数据照发**：模糊是体验机制，不是安全边界；服务端现阶段不做硬遮蔽。`snapshot` 必带投影；`transition` 仅在投影变化时带 `changed.status`（未携带 = 沿用上次）。

### 3.2 次级单位跨页前端支持

- **配置页**（`web/pages/config.js` + `web/views/config-form.js`）：模型分配覆盖 `character` / `secondary` / `gm` / `prose` / `skill` 五个功能模块（`secondary` 未指定跟随 `character`）。
- **提示词页**（`web/pages/prompts.js`）：导航树与标题支持 `secondary.decision`（次级单位·决策）与 `gm.create_character`（GM·建角）。
- **变量画布**（`web/views/var-decl-model.js` / `var-canvas-model.js` / `var-canvas-editor.js`）：在解析/编辑/保存全程保留顶层 `swarm_scale`，并在 `character` 视图提供「群体衰减」配置弹窗（关闭 / 离散查表含 1–6 只预览与 `clamp`/`linear` 溢出策略 / 公式表达式）以及非系统节点的「次级单位子集（`secondary`）」开关与卡片「次级」微徽标。
- **角色页**（`web/pages/characters.js`）：对非玩家角色开放 `unit_tier`（正式角色/次级单位）分段选择与次级 `unit_count` 数量输入，切换次级时允许省略重型字段。
- **游玩页状态栏**（`web/views/status-model.js` / `status-panel.js`）：将 `unit_tier`/`unit_count`/`swarm_multiplier` 纳入 `SYSTEM_CHAR_KEYS` 与详卡系统区并严格遵守 `denied` 守卫，在角色卡头部展示「次级」与 `×N` 微标（悬浮显示集群倍率）。
- **动作面板**（`web/views/actions-panel-model.js` / `actions-panel.js`）：透传并显示次级/群体目标尾注（如 `哥布林小队 ×3` 或 `史莱姆（次级）`）。

### 3.3 CRPG 基线状态栏（无 `statusbar.json` 模板时，`buildBaselineStatusView`）

- 格式严格跟随档内变量模板 `varsTemplate`（经 `GET /api/session/state/sys` 拉取，实例仅填值，模板声明但未初始化的变量按序占位 `"—"`）。
- 侧栏面向游玩保持克制：顶部单行世界时间条（`world.time` + `periods` 时段）+ 紧凑 CRPG 角色名片列表（主控置顶，仅显示头像、姓名、`Lv.X`、地点名、主控/在场/通话微标与基础资源条；无资源条时以核心数值兜底）。
- 资源条（`.of-resource-bar`）自动识别可消耗 `{current, max}` 资源（`HP`/低血/`MP`/`SP`/通用资源，支持亮/暗双模式语义色与平滑宽度过渡）；其余 `{current, max, origin?}` 复合属性（如 `ATKP`/`ATKM`/`DEFP`/`DEFM`/`PENP`/`PENM`）自动归一为单条 KPI 属性格。
- 点击任意角色名片或世界条经 `createModal` 打开完整角色/世界详情界面（`.sb-sheet-modal`），分展示角色档案与层级、加宽资源条、按模板增殖的全部 KPI 属性网格、装备/物品/技能对象卡片组、关系/记忆/工具，以及默认折叠的底层系统与标签区（`cid`/`tags`/`attachtags`/`timer`/`group`/`acted`/`reaction`/`initiative`）。
- 侧栏与详卡共享拟真/全知视角切换（`localStorage` 持久化）与 `denied` 模糊 + 点击揭示机制。

### 3.4 可定制区与契约

- **存储位置**：
  - 档内副本 `save/{runId}/statusbar.json`（run 根旁路产物，不进 Generation、不推 revision；取舍见 [adr/0024](../adr/0024-statusbar-run-root.md)）；
  - 世界包基线 `data/assets/{setId}/statusbar.json` 可选（缺文件 = 空 `zones`；存在则新会话结构 + 语义机检后拷入，非法拒装）。
- **声明形状**：`{zones:{side?, bottom?}}`，部件 = `{part, bind, condition?, repeat?, label?, text?, min?, max?}`，`part ∈ {menu, card, progress, text}`；纯 JSON 无脚本/HTML 能力（第一重隔离 = 结构事实）。
- **路径与解析规则**：
  - `bind`/`condition` 用变量树绝对路径（`world` / `characters.<cid>` 开头，数组 `键[i]`、键值映射 `键.键名`；`menu` 可绑映射本身或其动态键，其余部件绑动态键下的末端，映射层不接受 `[*]`）；
  - `repeat` 指向结构化数组、`bind` 随后相对元素解析；
  - `progress` 的 `min`/`max` 缺省 `0`/`100`。
  - 非空模板替换该区兜底（`side` / `bottom`）；空 `zones` 时侧栏回退兜底树、底栏隐藏。
- **挂载点与滚动归属**：
  - `side` 挂 `#sidepanel` 状态页签，视角工具条置顶、`.status-parts` / `.status-tree` 独立纵向滚动；
  - `bottom` 挂输入区上方，横向换行、高度受 `--of-status-bottom-max-h` 封顶并内部纵向滚动，空模板或条件全过滤整区隐藏不占位。
- **23 个冻结状态栏类名**（保持向后兼容）：
  - 容器与工具条：`.status-zone` / `.status-zone-side` / `.status-zone-bottom` / `.status-toolbar` / `.status-parts` / `.status-tree` / `.status-empty` / `.status-hint`；
  - 部件与进度条：`.status-part` / `.status-part-menu` / `.status-card` / `.status-progress` / `.status-progress-bar` / `.status-progress-fill` / `.status-text`；
  - 菜单与键值对：`.status-menu` / `.status-menu-head` / `.status-menu-kids` / `.status-key` / `.status-value`；
  - 可见性与缺省态：`.status-denied` / `.status-revealed` / `.status-missing`。
- **存取接口**：`GET/PUT /api/statusbar` 双模式——有活跃会话读写档内副本（PUT 只做 schema + 变量声明语义机检后原子写文件，立即生效，不触直编队列）；无会话读写包基线（`?set=`，PUT 写包文件 + `markStale`，新会话生效）。400 校验失败零落盘；GET 既有文件损坏按 500。Agent 写路径白名单属 P3，本层只有人类 PUT。
- **职责边界**：渲染器与部件库属框架区（`web/` 代码）；世界包作者只组合声明式部件，新部件 = 框架开发。整页美化与新交互范式不在本层。

---

## 4. 作者页主从分栏工作台（原 §10.4）

### 4.1 共用工作台基底与顶栏作用域

- 角色、世界、提示词三个创作页均采用满高主从分栏工作台（桌面各栏独立纵向滚动并配 `createSplitter` 拖动柄，`< 900px` 窄屏降级纵向堆叠、零横向溢出）。
- 世界包选择器、双模式作用域徽章（「档内副本」vs「包基线」）与主保存按钮统一收口到全局单层顶栏（`setTopbarSlot`）。
- 所有跨包读写经不可变 `ResourceContext` 构造 `?set=` URL，切包按 epoch 守卫丢弃晚到响应；400 校验错误与 409 乐观并发冲突均在原位显示（409 附一键重载）且不丢编辑草稿、滚动位置与焦点。
- 角色/世界/提示词三页经 `web/resource-context.js`（`ofair.selectedWorldSet`）跨页记忆当前所选世界包。

### 4.2 角色页

源码：`web/pages/characters.js` + `web/views/char-author-model.js` + `web/views/avatar-cropper.js` + `web/views/routes-editor.js`。

- **左栏**：提供「+ 新建角色」弹窗（`POST /api/characters` 自动分配 `C[1-9][0-9]*`）与可按名字/ID/地点过滤的角色卡片列表（角色头像/首字回退、姓名/等级或次级倍率/ID/地点/脏点，切换角色自动暂存未保存草稿、不重置列表滚动位）。
- **右栏分组表单卡片**：
  - 基础档案顶部内置角色头像编辑区：点击「上传并剪裁头像」弹出零依赖原生 `<canvas>` 1:1 交互剪裁窗——支持拖拽平移、滚轮/滑块缩放、圆/方实时预览与导出 `256×256` WebP/PNG 写回 `POST /api/worlds/:setId/avatars` 并更新角色 `avatar` 字段，亦支持移除头像与回退首字；
  - 非 `C0` 删除角色入口（`DELETE /api/characters/:id`）；
  - 初始位置与调度；
  - 固有标签 `vars.attachtags` 纯名交互式 Chip 增删与逗号拒绝校验 + 结构化初始记忆条目列；
  - 联络工具 `tools` 列表编辑；
  - 自定义变量初值 `vars` 隔离受管键并支持按 `vars-template` 补全缺省字段；
  - 私有动作 `vars.actions` 编辑与校验；
  - 私有数值路由内嵌编辑区（存在即生效、删除即失效，增删改实时同步角色页脏态与草稿快照）。
- **保存与复用**：保存经 `PUT /api/characters/:id` 校验落盘后原地刷新列表摘要，不重渲表单。状态栏名片、完整角色详卡与主舞台角色/玩家卡统一复用 `applyAvatarContent` 平滑展示头像与加载失败回退。

### 4.3 世界页

源码：`web/pages/world.js` + `web/views/openings-model.js` + `web/views/openings-editor.js` + `web/views/var-canvas-model.js` + `web/views/var-canvas-editor.js` + `web/views/routes-editor.js` + `web/views/triggers-model.js` + `web/views/triggers-editor.js` + `web/views/maps-model.js` + `web/views/map-topology.js` + `web/views/map-label-layout.js` + `web/views/maps-editor.js` + `web/views/world-core-model.js` + `web/views/world-core-editor.js`。

- **顶栏世界包管理**：提供世界包选择器、新建世界包弹窗（`POST /api/worlds`，支持最小合法空包骨架或 `cloneFrom` 克隆）与删除世界包入口（`DELETE /api/worlds/:setId`，不做包名与剩余数量保护，允许删空剩 `[]` 并展示引导空态）。
- **7 个独立子工作区**（顶部分段页签切换，一次构建、显隐切换保留状态与滚动位；所有未保存改动共同纳入世界页离开/切包守卫）：

#### ① 世界书
- 主从分栏：左栏搜索 + 全部/启用/停用筛选 + 条目列表；右栏 ID/启用开关/TAG DNF 渠道链可视化 Chip 编辑器/大正文。

#### ② 开场白
- 挂载 `views/openings-editor` + `views/openings-model`，经 `GET/PUT /api/worlds/:setId/openings` 读写 `openings.json`。
- 主从分栏增删改/上下调序、编辑 `id`/`title`/`summary`/`prose` 并实时预览 `.opening-card`、维护配套初始事件与内容侧 TAG DNF 渠道链 `string[][]` 补全、独立保存/还原与脏态离开守卫。

#### ③ 变量结构（全幅思维导图画布 + TAG 附加融合）
- **双模型聚合**：聚合 `var-decl-model` 与 `vars-tags-model` 共享同一实时 `template` 工作副本（新增变量即刻可挂 TAG、重命名节点联动 `renameSubtree` 迁移 TAG、删除变量自动 `removeSubtree` 修剪残留附加）。
- **视图与画布交互**：顶栏切换 `世界变量 / 角色模板 / 自定义类型` 三视图、支持节点搜索定位、画布平移/滚轮缩放/适应画布/一键自动整理与展开折叠；全幅点阵画布按从左向右树形自动排版并绘制 SVG 贝塞尔连线；支持自由拖动节点位置（默认连带子树移动，按 `Alt` 单拖，偏移按包持久化到 `localStorage`）。
- **节点配色与图例**：节点卡片以 7 类双模式令牌边框色（`--of-vc-node-*`：根 / 结构体 / 统一数组 / 键值字典 / 数值 / 字符串 / 布尔，配左下角图例）清晰区分类型，并直显键值字典预设键与已挂 TAG 胶囊。
- **系统节点规则**：
  - **系统末端**始终只读展示且不可隐藏（标「系统核心」徽记、禁改名/改型/删/加子节点/公式）；
  - **系统沿途容器/数组**（如 `location`、`level`、`world.time`、`relations`、`tools`）作为普通可扩展节点呈现——开放快捷 `+` 新增作者子分叉（在作者模板中稀疏物化壳体且绝不复制系统末端，删空最后一个作者子分叉后自动回剪空壳），仅禁止删改沿途节点自身以防破坏系统末端通达性。
- **跨区快捷跳转**：
  - 变量节点卡片操作区提供「+ Trigger」快捷钮一键跳转至「触发器」子工作区并预填草稿；
  - 浮层头部对 `world`/`character` 视图的 `routes` 系统节点与封闭键表字典节点（如 `resources`）提供「管理通用路由 / + 通用路由」快捷入口一键切换至「数值路由」子工作区并预填草稿；
  - `types` 视图的末端静态路由区显式提示「仅适用于同类型内部字段，跨字典键或跨角色请到数值路由或角色页配置」。
- **浮动编辑菜单（`.vc-popover`）**：点击节点卡片或快捷 `+` 钮在节点旁弹出 1:1 清晰浮动编辑菜单（自动避让视口边界、点空白/`Esc` 关闭），支持：
  - 节点重命名；
  - 修改已有节点类型（有子节点/从动公式/内联元素结构/下级 TAG 时原位给出清空警告并二次确认）；
  - 统一数组选元素类型（数值/字符串/TAG/引用类型/内联结构）与结构化数组分类/容量/5 种溢出策略配置；
  - 键值字典选元素类型与编辑可选封闭 `keys` 胶囊；
  - 快捷添加子节点；
  - 编辑 `expr`/`get_buffs`/`dice_sum`/`union` 从动公式（`dice_sum` 限 `string` 末端，含 `scan` 只读保护，不含图形化公式编辑器）；
  - 直接编辑 TAG 附加（含 `{tags, array|map}` 整型挂载）。
- **双模式一次保存**：档内原子 `PUT /api/session/state` 带 409 原位重载；包基线顺序写 `vars-template` 与 `vars-tags`。

#### ④ 数值路由（通用/跨角色路由编辑器）
- 挂载 `views/routes-editor`（`scope="world"`），经 `GET/PUT /api/worlds/:setId/routes` 读写 `world.json` 的 `routes` 字典（400 原位报错零落盘，保存时保留 `world.json` 其余字段并同步更新核心设定基线）。
- 遵循「存在即生效、删除即失效」（无 `enabled` 开关），支持编辑 `source`/`mode`/`direction`/`target`/`threshold`/`ratio`/`priority`/`active_when`/`describe`。

#### ⑤ 触发器（主从分栏 DNF 编辑器）
- 读写世界包 `GET/PUT /api/worlds/:setId/triggers`（400 原位报错零落盘）。
- 左栏陈列内置与自定义触发器列表；右栏编辑绑定轴、DNF 析取分支与共享 10 类效果链；核心只读分支以虚线边框（`.trigger-branch--readonly`）与 `R` 徽章区分且锁定不可删改，作者可追加平行自定义分支与额外效果。

#### ⑥ 地图（坐标画布编辑器）
- 挂载 `views/maps-editor` + `views/maps-model` + `views/map-topology` + `views/map-geometry`，经 `GET/PUT /api/worlds/:setId/maps` 读写 `maps.json`，并调用 `POST /api/worlds/:setId/maps/preview-route` 做保存前试算寻路。`views/map-topology.js` 是零 DOM/零网络纯函数模块：`resolveRoadPoints(map, road)` 解析显式绑定实时坐标；`analyzeMapTopology(map, travelConfig?, options?)` 与后端同口径输出 `nodes`/`components`/`componentCount`/`isolatedLocations`/`danglingEndpoints`；`computeAutoBindCandidates(map, options?)` 为未绑定端点按「地点 > 已有连接点 > 其他道路顶点 > 其他道路线段」生成确定性吸附候选。
- 提供多图切换/新建/删除、六模式绘图分段开关（「选择/拖拽」「绘制矩形区域」「绘制多边形区域」「绘制道路」「放置地点」「试算寻路」）、「拓扑诊断」面板开关、路径绑定弹窗与「一键补入变量模板」脚手架（调 `POST .../scaffold-template` 成功后刷新变量结构面板），以及「旅途设置」弹窗（配置全局 `distanceUnit`/`speedExpr`/`baseSpeed`/`groupSpeedMode`/`roadSnapMaxDistance` 与 `peacefulWake` 参数；标签注明 `speedExpr`/`baseSpeed` 为「距离单位/分钟」、`roadSnapMaxDistance` 按距离单位解释，距离单位留空时沿用各地图比例尺单位）。
- 地图模型扩展：`junctions[]` 与道路可选 `pointRefs[]` 归一化、校验与序列化（空 `junctions` 或全 `null` 的 `pointRefs` 在 `toPayload()` 省略），`selection.kind` 支持 `"junction"`；`addJunction`/`updateJunction`/`moveJunction`/`deleteJunction`/`splitJunction` 维护连接点及引用清理；移动/更新地点与移动连接点自动同步所有绑定道路顶点坐标，删除地点/连接点自动将引用置 `null` 并保留当前坐标；`bindRoadVertex`/`unbindRoadVertex` 落定或解除绑定，`splitRoadSegmentAndBindJunction` 在目标道路边上插入共享 T 路口，`insertRoadVertex`/`deleteRoadVertex` 同步维护 `pointRefs` 槽位，`autoBindMapTopology` 顺序落定地点/连接点/共享顶点/T 路口并返回绑定统计；撤销快照完整包含连接点与绑定，`Ctrl+Z` 可一键还原。
- 联动拖拽与智能吸附：拖动地点或共享连接点时接入道路实时跟随；拖拽或绘制道路顶点在「吸附」开启且未按 `Ctrl`/`Meta` 时按「地点 > 已有连接点 > 其他道路顶点 > 其他道路线段」调用 `snapPointToMapTargets`，显示 `.map-canvas__snap-indicator` 与目标提示；松手/完成绘制自动绑定到地点、连接点、其他道路顶点（复用原绑定或新建共享连接点）或道路线段（新建 T 路口）；原已绑定顶点拖到未吸附位置自动解绑。画布在道路层上方绘制 `.map-canvas__junction` 显式连接点手柄（`degree ≥ 3` 加 `is-major` 样式）、`.map-canvas__topo-bound-loc` 已连通地点环、`.map-canvas__topo-intersection` 几何交点、`.map-canvas__topo-dangling` 悬空端点警示与 `.map-canvas__topo-isolated` 孤立地点警示。
- 「拓扑诊断」可折叠面板实时驱动自 `analyzeMapTopology`：展示连通分量数（`> 1` 高亮告警）、孤立地点与悬空端点列表（显示像素距离，可点击选中地点/道路定位），并提供「一键吸附绑定」（先压入撤销快照，调用 `autoBindMapTopology` 后在反馈栏汇报统计）。右侧属性面板新增连接点属性（名称、X/Y、已接入道路可点击跳转、「拆分/解绑连接点」与「删除连接点」）；道路折线顶点行显示 `地点: …` / `路口: …` 绑定徽标与「解绑」按钮。
- 「试算寻路」模式依次点击画布两点（点击地点自动取地点精确坐标，空白取画布坐标），携带当前草稿 `model.toPayload()` 调用预览端点；成功时绘制 `.map-canvas__test-route` 路径并在反馈栏展示带单位距离、速度与预计耗时，失败时展示不可达/超吸附距离原因；`Esc` 或切换工具/地图清除试算路径。
- SVG 坐标画布：背景底图或网格、按 `depth` 升序渲染区域多边形、道路折线与顶点拖拽、拖拽绘制矩形/逐点闭合多边形/逐点绘制道路（双击、`Enter` 或「完成道路」提交）、拖拽更新地点坐标、悬浮坐标读数；左下角渲染动态比例尺标尺 `.map-scale-bar`（随当前地图 `scale` 自动挑选 1/2/5×10^n 整刻度并随实际显示缩放更新，无 `scale` 时隐藏，与右下角坐标浮窗分居两侧）。画布采用 `viewBox` 视口平移缩放：滚轮以鼠标所在位置为锚点平滑缩放（范围 100%–800%），「选择」模式拖拽画布或任意模式下按住中键 / 空格 + 左键拖拽平移，切换地图重置为 100%；所有鼠标事件（坐标浮窗、点选/拖拽地点与道路顶点、绘制与两点标定）均经 `clientPointToMapPoint` 换算，保证任意缩放平移下坐标准确，比例尺标尺按 `viewportDisplayScale` 实时刷新。
- 画布角控件与标签体系：右上角提供紧凑「图层」弹出菜单（区域边界、区域名称、父区域水印、道路、道路名称、地点名称、Lv. 徽标；道路名默认关闭）与缩放条（`−` / 当前百分比重置 / `+`）。区域/道路/地点标签统一由零 DOM 纯逻辑模块 `views/map-label-layout.js` 的 `computeMapLabelLayout` 布局：父区域作为半透明大水印底标，叶区域/地点/道路按「选中/悬停 > 角色 > 地点 > 叶区域 > 道路 > 父区域水印」优先级进行 2D 碰撞避让与画布边界防裁切，并避让左下角比例尺与右下角坐标浮窗；标签字号随 `viewZoom` 平滑逆缩放，道路名按弧长中点与归一化切线角（`[-85, 85]`）沿线旋转，非高亮长名称按视觉宽度截断；悬停地点/道路/区域实时高亮对应完整标签并 `<title>` 展示完整名称。每个区域/道路/地点支持可选 `labelOffset: { x, y }`（允许负数）与 `labelHidden`，旧 `maps.json` 缺省即自动布局。
- 区域多边形画布顶点编辑：`选择` 模式选中区域后渲染全部顶点手柄 `.map-canvas__region-vertex`（旁附紧凑序号 `.map-canvas__region-vertex-index`）与边中点加点手柄 `.map-canvas__region-midpoint`，半径按 `viewZoom` 逆缩放保持屏幕视觉大小；拖拽顶点实时重绘多边形轮廓、边中点、质心标签并同步右下角坐标读数与右侧顶点表（轻量同步输入框，拖拽结束重建完整面板并校验），画布顶点与右侧顶点表行 `.maps-vertex-row.is-hovered` 双向悬停高亮。按下边中点即 `edgeIndex + 1` 插点并直接进入新顶点拖拽；选中区域边线上双击在投影点插点；顶点上 `Alt`/`Shift` + 点击或右键直接删点，仅剩 3 个顶点时拒绝并提示「多边形至少保留 3 个顶点」；`Shift` + 在选中区域内部拖拽整体平移多边形，按包围盒整体钳制保证贴边不变形。画布顶部「吸附」开关默认开启：拖拽顶点与绘制多边形（点击/移动预览）时收集其他区域的顶点与边线调用 `snapPointToMapTargets`（顶点优先于边线，阈值随显示缩放自适应，`Ctrl`/`Meta` 临时绕过），命中时在顶层渲染 `.map-canvas__snap-indicator` 圆环、十字与目标提示。顶栏提供「撤销」「重做」按钮（禁用态实时反映 `canUndo()`/`canRedo()`）并监听 `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`（焦点在 `input`/`textarea`/`select`/`contenteditable` 时不拦截）；模型以 50 步深拷贝历史栈保存地图数据、路径绑定、旅途配置与当前选中状态，拖拽前/按钮与绘制操作前压入一次快照，保证一次拖拽或一次操作对应一次干净的撤销。选中区域（及实时拖拽中）经 `validateRegionPolygonGeometry` 校验自交与退化面积，异常时给多边形附加 `.is-invalid-geometry` 暖色虚线描边，并在右侧顶点区顶部与底部反馈栏显示非阻塞中文告警。
- 右侧属性面板：底图上传/选择/删除、地图层级与寻路设置（`kind`/`parentMapId`/`parentLocationId`/`routingMode`/`scale`/`encounterDistance`）、比例尺配置（每像素现实距离 `unitsPerPixel` + 单位 `m`/`km`，留空表示不启用比例尺）、「两点标定」工具（进入标定模式后依次点击画布两个已知距离参考点，展示参考点/参考线与提示，弹窗输入两点间实际距离与单位后经 `calibrateScaleFromTwoPoints` 反算写入 `map.scale`，支持 `Esc` 或取消按钮退出）、有比例尺时 `encounterDistance` 标签显示当前地图单位（如「遭遇判定距离（m）」）、防成环父区域下拉、区域/道路/地点属性（含 `passable`/`passableWhen`/`requiredAbilities`/`speedFactor`/`segmentFactors`/`levelRules`/`speedFactorRules` 与内容侧 TAG 挂载，以及「标签微调」分组：隐藏标签复选框、偏移 X / 偏移 Y 数字输入与「重置自动」清除偏移）、顶点坐标表（区域行提供「+」在此点后插入边中点与「×」删点、悬停与画布顶点双向联动；顶部展示几何告警与画布快捷操作提示）、地点自动推导与继承 `level` 预览，以及层级缩进区域/道路/地点快捷列表。`views/maps-model` 同时导出零 DOM 的 `computeScaleBarSpec`、`calibrateScaleFromTwoPoints`、`formatMapDistanceValue` 与 `formatMapSpeedValue` 供编辑端、游玩端与单测复用；`views/map-geometry.js` 集中提供零 DOM 纯几何与校验/吸附函数 `polygonSignedArea`、`polygonArea`、`segmentsProperlyIntersect`、`isPolygonSelfIntersecting`、`validateRegionPolygonGeometry`、`projectPointOntoSegment`、`snapPointToMapTargets`。

#### ⑦ 核心设定（3 类包基线核心文件编辑卡片）
挂载 `views/world-core-editor`，并行读写以下 3 套端点（校验失败均 400 零落盘且成功调用 `markStale()`，新会话生效）：
1. `GET/PUT /api/worlds/:setId/world-instance`：`world.json` 初始时钟 `time.clock`、公共 `actions` 与扩展初值 JSON，保留 `routes`/`time` 兄弟字段与动作末端外壳，并与数值路由页签互通不互相覆盖；同包存在合法 `vars-template.json` 时按 `sessionFactory` 同口径校验；
2. `GET/PUT /api/worlds/:setId/effects`：`effects.json` 扫描规则 `patterns` 增删改与正则/命名捕获组校验；
3. `GET/PUT /api/worlds/:setId/incident`：`incident.json` 错位度算法与 7 段公式 `expr`/`consts`，保留 `_说明`/`_` 注释并提供恢复默认标定。

#### 跨页联动与状态栏模板约定
- **新建会话弹窗**（游玩页 / 主页 / 会话页共用）：选中世界包时异步拉取开场白——有 `1..N` 套时展示下拉（默认首套，附「不使用开场白」映射 `openingId: null`）与摘要/首段预览，无开场白则隐藏。
- **开场白卡片**：游玩页 `renderHistory` 对 `turn.opening` 渲染专属不可变 `.opening-card`（无回滚/重 roll/删除菜单）。
- **只读地图查看器**：游玩页顶栏提供「地图」按钮（有活跃会话时可用），经 `web/views/map-viewer.js` 弹出只读地图查看器，跟随状态栏全知/拟真模式调用 `GET /api/session/map?mode=...` 展示底图、可见区域、可见道路（含单向箭头与禁行虚线）、地点、角色实时坐标（主控高亮）与在途旅途折线/进度条；左下角渲染与当前地图 `scale` 及视口缩放同步的动态比例尺标尺 `.map-scale-bar`（无 `scale` 时隐藏）。查看器与编辑端共用 `views/map-label-layout.js` 及同一套图层/视口能力：画布角图层菜单（7 项，道路名默认关闭）与缩放条、滚轮锚点缩放、拖拽平移（≥4px 位移阈值与点击/路线预览/子图跳转区分，切图重置视口）；角色、地点、区域与道路标签按同一视觉层级与碰撞避让规则渲染，尊重 `labelOffset`/`labelHidden`、角色最高优先带胶囊标记、道路名悬停或开启图层才出现、父区域水印置底、`<title>` 完整名称与悬停高亮。支持多图与视角模式切换、父子地图跳转（返回父图 / 点击含 `childMapId` 的地点进入子图），以及调用 `POST /api/session/map/preview-route` 预览路线距离/速度/耗时或阻断原因——响应带 `distanceUnit` 时以 `formatMapDistanceValue`/`formatMapSpeedValue` 显示带单位距离与速度（如「距离 1.42 km · 速度 75 m/min」），无单位时保持原有纯数字格式。
- **状态栏模板**：`statusbar.json` 不在世界页提供表单，统一经文件直编调整。

### 4.4 提示词页

源码：`web/pages/prompts.js` + `web/views/placeholder-editor.js`。

- **三栏主从工作台**：
  - **左栏**：由服务端 `matrix` 只读驱动的对象×功能导航树（带模块数与脏点，切模板保留草稿）+ 底部「占位符目录」入口；
  - **中栏**：承载模板模块卡片流（增删排/保存保滚动与焦点，400 原位报错）或主从分栏占位符编辑器（左搜索列表 + 右完整编辑区，实时显示 `deriveEntrySource` 推导源，保留 `contenteditable` + 原子引用 chip 级联寻路）；
  - **右栏**：可折叠「占位符参考」抽屉（搜索过滤，点击将 `{{key}}` 直接插入当前聚焦模块的光标处）。
- **包选择**：无活跃会话时顶栏提供世界包选择器经 `?set=` 编辑任意包基线。

---

## 5. 主页、会话页与多协议配置工作台（原 §10.5）

### 5.1 主页（`web/pages/home.js`）

工作区之上的父级主菜单兼默认首屏（`web/shell.js` + `web/app.js`，游玩页保持常驻不销毁）；直连 `/api/worlds`、`/api/sessions`、`/api/config` 呈现五块：

1. 活跃会话续玩 Hero 卡（无会话时引导选包新建）；
2. 主菜单 5 格入口卡（`.home-menu-grid`：会话 / 世界 / 角色 / 提示词 / 配置，配置未就绪或配置出错时高亮警告态）；
3. 世界包陈列架（带存档计数与直达新建/世界/角色/提示词入口，点击作者页自动同步选包记忆）；
4. 最近 5 条存档快捷续玩；
5. 角色/GM/正文/通用生成（`skill`）四个功能模块的模型分配就绪概览。

### 5.2 会话页（`web/pages/sessions.js` + `src/server/http/routes/sessions.ts`）

- 满高主从分栏工作台 + `createSplitter`，全页零 `innerHTML`/`alert`/`confirm`。
- **左栏**：支持实时搜索并按 `worldSetId` 折叠分组陈列存档；`GET /api/sessions` 将每条存档的档内契约副本（`sys`/`prompts`/`lores`/`statusbar`）与当前同名世界包做规范化对比，标注「原生 / 已修改（含改动域）/ 原包缺失」徽记。
- **删除活跃会话**：允许删除正在进行的会话存档——LLM 忙碌时 409 `SESSION_BUSY` 拒删；空闲时先经 `SessionCoordinator.unloadActiveSession` 卸载活跃会话并向 WS 广播 `session_unloaded` 清空前端状态，再删除目录；前端经 `createModal` 醒目二次确认。
- **右栏四分段详情**：概览与时间线 / 归档步骤 / 缓存统计纯 DOM 表 / 状态快照。

### 5.3 多原生协议 LLM 适配与 ST 风格配置工作台

源码：`src/llm/` + `web/pages/config.js` + `web/views/config-form.js`。

- **后端多协议适配器（`DynamicChatAdapter`，`src/llm/adapterFactory.ts`）**：按预设 `protocol` 动态分派并支持热切换免重开会话：
  - 原生支持 **OpenAI 兼容**（`openaiChatAdapter.ts`）、**Anthropic Claude 原生 Messages API**（`anthropicChatAdapter.ts`）与 **Google Gemini / Vertex AI 原生**（`googleChatAdapter.ts`）；
  - 独立可保存反向代理预设（`settings.proxyPresets`，代理密码经 `secrets["proxy"]` 存管不落明文）；
  - 四态认证模式（默认 / Bearer / 自定义头 / 免密钥本地反代）与 `customHeaders`；
  - 完整采样与推理参数：`temperature`/`maxTokens`/`topP`/`frequencyPenalty`/`presencePenalty`/`jsonMode`/`reasoningEffort`/`thinkingBudget`/`extraBody`（前端 `reasoningEffort` 采用自由输入配 `<datalist>` 常见值建议 `none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`，不维护手工模型白名单）；
  - `POST /api/presets/models` 经 `isLlmModelId` 过滤只返回纯 LLM 对话模型；`POST /api/presets/test` 提供连通性探针（绝不回显密钥）。
- **前端四分段工作台**：**API 连接与预设** / **模型分配** / **密钥库** / **运行设置**：
  - 模型分配覆盖 `character` / `secondary` / `gm` / `prose` / `skill` 五个模块（`secondary` 未指定跟随 `character`，`skill` 未指定跟随 `gm`）；
  - 内置 12 个主流 AI 来源（OpenAI 兼容、Google AI Studio、Google Vertex AI、Claude、OpenAI、xAI Grok、Z.AI GLM、MiniMax、DeepSeek、豆包火山方舟、OpenRouter、硅基流动），除 OpenAI 兼容外均按官方来源自适应展示所需项（无需手填官方 URL；Vertex AI 提供快速/完整验证模式、项目 ID 与地区；GLM/MiniMax/硅基流动提供国内/国际站点切换）；
  - 设独立可折叠「反向代理」区与 `baseConfigRevision` 乐观并发闸。
