# Ofair — Open Framework of AI Roleplay

**Ofair** 是一个以**结构化真相层**为核心、面向多角色自治与复杂规则世界包的开放式 AI 角色扮演框架。

它以四套协同机制取代传统的单上下文文本拼接结构——**异步时序调度（DES）、DNF 渠道链双侧 TAG 与行动能力池、声明式占位符提示词组装、单树变量与确定性规则引擎**——将世界状态、时间推进、空间旅途、认知可见范围与数值结算收敛到确定性代码中，让无状态 LLM Activation 专注于角色扮演、世界裁决与正文叙事。

---

## 核心设计原则

- **结构化真相层与视图分离**：世界树、角色树、事件日志、多世界书、归档账本、系统配置与档内提示词构成七真相文件集（Generation 原子存档，`SAVE_SCHEMA_VERSION = 48`）。正文叙事、角色感知与前端画面均是由真相派生的只读投影视图；每次状态变更均沉淀为可逆 `VarChange[]`，支持任意步精确回溯与编辑重放。
- **无状态 Activation 流水线**：角色（正式角色 / 次级单位）、GM（常规裁决 / 突发 / 创角）、正文与通用实例生成（`skill.generate`）均为无状态 LLM 调用——每次激活均按当前读者视角从真相层现算提示词，无隐藏对话历史、无自主工具调用权。多角色独立人格与戏剧张力由调度、认知过滤与模板组装共同产生。
- **引擎级认知隔离**：DNF 渠道链双侧解耦 TAG（`tags` / `detags` / 路径作用域 `extend_tags` & `host_extend_tags`）、后台虚拟遮蔽、频道与多级地图位置可见域在组装期逐末端生效，读者不可见的信息既不会进入其提示词，也不会泄露至拟真状态栏或前端事件上下文。
- **确定性规则零 LLM**：时间轴推进、并组与先攻、受限骰子表达式、多态公式级联、数值流路由、持续状态草稿时间轴结算、地图寻路与相遇检测、通用 DNF 触发器、行动能力门控与死亡收口全部由确定性代码执行，可审计、可复现、可回滚。
- **框架薄而通用，业务归世界包**：框架不硬编码特定世界观或商业面板；世界包可通过声明式 JSON 配置规则、提示词与占位符，也可在 `ui/` 下自建隔离前端交互页面，并按需为 NPC 配置对称的占位符提示词注入与受控变量回写。

---

## 总体架构

```mermaid
flowchart TD
    Input["玩家输入 / 连续时间轴推进"] --> DES["异步时序调度 (DES)<br/>绝对分钟时钟 · 自动并组 · 先攻 · 持续状态计时 · 旅途遭遇"]
    DES --> Truth["结构化真相层 (Generation 原子存档 v48)<br/>world / characters / events / lores / archive / sys / prompts"]
    Rules["确定性规则引擎 (零 LLM)<br/>writeVars · 公式/掷骰级联 · 数值路由 · 动作管线 · DNF Trigger · 地图寻路"] <--> Truth
    Truth --> Filter["TAG 认知过滤 (DNF 渠道链 · 双侧解耦)<br/>逐末端求值 · 多级位置/频道自动挂载 · 后台遮蔽 · ref 隔离"]
    Filter --> Compile["声明式占位符渲染引擎<br/>落盘四根 + 19 项组装源 · 双遍历序 · 防泄漏 sortBy"]
    Compile --> Act["无状态 Activation 流水线<br/>角色 / 次级单位 (决策包) → GM (裁决/突发/创角) → 正文 / 技能生成"]
    Act --> Rules
    Truth <--> UiEvents["统一世界包事件通道 (ui/ + ofair:ui:*)<br/>玩家隔离 iframe 面板 ↔ NPC pending_ui_events 对称回写"]
    Truth --> UI["无构建 Vanilla 单页 WebUI 工作台 (拟真 / 全知双视角)"]
```

---

## 核心机制一览

> 机制的唯一权威架构规范见 [docs/DESIGN.md](docs/DESIGN.md)；面向人类作者的上手手册见 [docs/AUTHOR_GUIDE.md](docs/AUTHOR_GUIDE.md)；精确的字段与路径契约见自动生成的 [docs/VARIABLES.md](docs/VARIABLES.md)。

### 1. 异步时序调度（DES）与生命终态
- **绝对分钟真相与声明式多历法**：世界根仅维护绝对分钟标量 `world.time.clock`，纪年、日期、时段与多套平行历法（`world.calendars[]`）全部由作者通过公式从动派生。
- **全派生轮次与同步组**：无独立游标快照——系统按角色 `timer` 弹出最近到期者，以坐标优先（`xy` 先于地点名）的同地判定结合同时钟自动并组并保稳继承组 ID，同组按先攻批行动、异地/异刻多组串行推进。
- **跨地通信、同地唤醒与动态突发**：支持 `contact` / `confirm` / `leave` 建立音视频通信频道（含私聊/公开扩员）及 `wake` 唤醒同地后台角色；支持基于时间跨度与错位度概率驱动的突发变体（`gm.incident`）。
- **独立死亡生命周期**：角色与主控具备独立于休眠（`timer = null`）的 `alive` 状态；阵亡自动解散频道并清理调度态与指向死者的邀请，主控全灭后支持回溯或旁观存活 NPC 继续推进。

### 2. DNF 渠道链双侧 TAG、行动能力池与声明式占位符
- **DNF 渠道链与双侧解耦**：内容侧统一表达为 `tags: string[][]`（外层 `∨` 表独立感知渠道，内层 `∧` 表合取前提；`[]` / `[[]]` 为无约束广播），配合链内摘除 `detags: string[]`、条件收紧 `extend_tags` 与路径作用域 `host_extend_tags`（含通用锁语法 `when: ""` / `[]`）；对象侧有效持有池 `has_tag = (⋃ attachtags ∪ sys) \ (⋃ removetags)`，系统自动并入 `cid`、多级坐标区域链、地点名、频道号与 `channel_methods`。
- **自由词表与唯一特权**：自由 TAG 名免预登记；全框架仅保留唯一特权记号 `系统全知`（兼容别名 `强制全知`，恒穿透任意 DNF 渠道链且禁止写入对象侧或被 `detags` 剥离）。所有实例节点均带不占业务键名的隐藏内容侧挂载槽。
- **出向行动能力池与返回侧硬校验**：可选 `abilities.json` 与对称池 `has_abilities = (⋃ attachabilities) \ (⋃ removeabilities)` 同时门控核心输出通道（台词/行动/内心/联系/唤醒/升级等）与自定义动作 `required_abilities`；前端置灰、NPC 违规自动触发精确纠错重试，提交入口兜底硬拒。
- **全声明式占位符与防泄漏渲染**：占位符读者无关，统一涵盖落盘四根（`events`/`lores`/`characters`/`world`）与 19 项程序组装源；支持 `per-entry` / `per-placeholder` 双遍历、自下而上多键 `sortBy`（不可见排序键恒排末尾，防止顺序侧信道泄漏）、双侧 `tokens`/`unmatched` 精确分支，以及同读者 TAG 过滤的只读文案插值。

### 3. 单树变量体系与可组合数值规则引擎
- **一根一树与沿途自由分叉**：系统字段与作者变量同住一棵实例树，支持容器、结构化数组（含分类数组与容量溢出策略）、键值映射（开放/封闭键表）与九种值类型；作者可在系统沿途容器（如 `location`、`level`、`world.time`）下自由挂载业务子字段与从动公式。
- **多态公式、受限骰子表达式与能力分流**：全框架掷骰统一收口至单一 `rollDice` / `rollDiceExpr`（带只读 `RollRecord` 溯源追踪），公式语言支持 `number` / `string` / `boolean` 多态标量、`roll(...)` / `roll_expr(expr, diceMult?)`、欧几里得余数 `%`/`mod` 与惰性短路 `if`/`match`/`switch`；`dice_sum` 从动算子与动作 `matched.<relPath>` 支持按动作能力实时分流装备/状态附加骰，暴击倍率仅翻倍骰数。
- **词条乘区与数值流路由**：`effects.json` 正则扫描与 `get_buffs` 支持归组叠加、冲突取最大与普通/独立乘区；`writeVars` 原生支持 `intercept`（前置拦截，如护盾先吸伤）与 `overflow`（阈值溢出转发与反噬），覆盖通用/私有/跨角色绝对路径并静态+运行期防环。
- **结构化超链接（`ref`）与条件激活（`active_when`）**：复杂物品/技能/状态在源头维护单一真相，角色实例仅存 `ref` 与差异覆写；任意条目可挂 `active_when`，休眠时自动退出 TAG/能力池、加成扫描、数值路由与动作目录。
- **抽象持续效果（`statuses[]`）与草稿时间轴**：统一承载 `fixed_time` / `fixed_turns` / `indefinite` 状态、免疫与豁免、压制池、动态路由、行动封锁与到期动作；`fixed_time` 内置轻量内存草稿时间轴与自动耦合检测（`auto` 动态分流 O(1) `batch` 合并结算与逐刻 `step` 推演，最后 diff 出单次净 `VarChange[]`）；`fixed_turns` 严格在角色自身常规行动结束时结算。
- **多阶段动作管线与纯变量 DNF 触发器**：动作支持 `selectors` TAG 过滤候选、`consumes_action_slot`、`vars → gate → ops / on_fail` 多阶段流水线；`triggers.json` 支持多轴绑定与跨轴等值键剪枝、边沿检测、`while_true` 自动撤回与 10 类确定性效果（含 4 条内置只读核心触发器防篡改）。

### 4. 坐标地图、分层区域与旅途寻路
- **多图层级与空间几何（`maps.json`）**：支持父子地图嵌套、多边形分层区域（支持 `extraPolygons` 多地块并集与严格非层级重叠校验）、显式道路端点/连接点拓扑绑定（`location` / `junction` 联动与悬空/孤立诊断）、不可通行障碍物与现实比例尺（`m` / `km` 换算）。
- **混合寻路、实时插值与精确相遇**：支持直线与道路混合最快寻路（全员能力 + 道路/地点 TAG 通行门控，密道自动迷雾隔离）、时钟推进实时坐标插值、按比例尺换算半径的解析相遇检测（`encounter_tick`）与旅途平和唤醒（`peacefulWake`）。
- **多级位置自动挂载 TAG**：角色位置坐标由系统维护有序多级数组 `location.coords`（根地图 → 当前地图，含该图区域链），区域名链与地点名自动汇入对象侧 `has_tag` 与开放类别 `location`，天然支持区域级感知与世界书/触发器联动。

### 5. 统一世界包前端界面（`ui/`）与 NPC 活动轮次对称通道
- **统一纯前端宿主（`ui/` + `ofair:ui:*`）**：世界包可在 `data/assets/{setId}/ui/` 下零配置放置 `ui/<event>/index.html` 或 `ui/<event>.html`，或通过 `ui/events.json` 声明自定义入口、标题与可选 `npc` 块。其中保留事件 `creation` 承载新建会话时的开局创角（`new_session.playerOverrides` + 隔离头像上传），其余事件供游玩期使用。
- **玩家 / NPC 活动轮次严格对称**：触发器 `ui_event` 支持可选 `target`——无 `target` 的全局事件即时广播前端；带 `target` 的绑定角色事件落盘写入可回溯的 `sys.pending_ui_events`，且**严格仅在对应角色的常规活动轮次触发**（不含邀请应答轮），允许显式放弃、不允许漏答：
  - **玩家侧**：进入常规 `await_player` 轮次时自动弹出隔离 `<iframe>` 模态框（附严格按玩家 TAG 视野脱壳的 `world`/`player` 上下文），经 `POST /api/session/ui-event/submit` 受控写回 `player.*`/`self.*`/`world.*` 或提交 `dismiss: true` 放弃；未处理前阻止提交行动步，刷新页面自动恢复待办。
  - **NPC 侧**：对声明了 `npc` 块的事件，通过第 19 个程序组装源 `pending_ui_events`（由世界包占位符 `{{pending_ui_events}}` 控制注入位置）向该 NPC 注入规则说明、载荷、按自身 TAG 过滤脱壳的 `contextPaths` 切片、`allowedPaths` 白名单与 `returnSyntax` 提示；NPC 在决策包 `ui_event_responses` 中逐一提交 `vars` 或 `dismiss: true`，经共享受控落账内核 `applyControlledUiEventVarPatch` 在草稿上预检（失败反馈错误触发重试，零脏写）后落盘 `VarChange[]`。

### 6. 次级单位、创角 GM 与通用实例生成
- **次级单位与群体倍率**：通过 `unit_tier: "secondary"` 实现正式角色变量树的严格真子集（按模板 `secondary: true` 物化），配 `unit_count` 与可配置 `swarm_scale`（查表/公式）实现集群单位单次激活。
- **创角 GM 与通用实例生成器**：支持 `gm.create_character` 运行期建角/晋升（`create_primary` / `create_secondary` / `promote`）及 `skill.generate` 模板类型驱动的通用结构化实例生成（支持嵌套类型、附带动作与 `POST /api/session/generate-ops`）。
- **多世界书、多开场白与受控图片资产**：支持 `lores/{bookId}.json` 多册有序世界书、`openings.json` 多开场白（`seq: 0` 独立开局轮且回滚保留）与 `maps/` / `avatars/` / `icons/` 受控图片资产通道（含前端原生 Canvas 1:1 头像剪裁与会话级隔离落盘）。

---

## WebUI 工作台与工程选型

Ofair 内置无构建 Vanilla 单页 WebUI，包含六个面向玩家与世界包作者的完整工作台页签：

- **游玩**：主舞台叙事流（含掷骰溯源角标、TAG 安全实体悬浮卡与内联图标）、悬浮展开输入与动作面板、CRPG 精简侧栏（拟真/全知实时切换、多历法、持续状态徽章条、状态栏自定义区、只读坐标地图查看器）、自定义事件弹窗宿主与 Toast 栈、任意步回溯与重 roll、单步/GM/正文暂停控制与状态直编。
- **会话**：基于 Generation 布局的按世界包分组多存档工作台、开局创角与多开场白选择、包差异徽记（`packDiff`）、加载与安全删档。
- **角色 / 世界**：完整世界包与角色 CRUD、多世界书编辑器、多开场白编辑器、DNF 触发器可视化编辑器（含只读核心分支保护）、TAG 分层附加编辑器、**递归网格分区变量画布（内置公式 / 数值路由 / `active_when` / 路径复制）**、浮层交互式坐标地图画布（多边形顶点编辑与吸附、道路拓扑联动拖拽与诊断、比例尺两点标定、防重叠标签布局）。
- **提示词**：8 份对象 × 功能全矩阵提示词模板与声明式占位符可视化编辑器（支持 `unmatched` 分支与档内热更新，保存后下一轮激活即生效）。
- **配置**：支持 **OpenAI 兼容 / Anthropic Claude / Google Gemini & Vertex AI** 多原生协议预设、反向代理与思考强度配置、密钥掩码库与五模块模型分配（`character` / `secondary` / `gm` / `prose` / `skill`），走乐观并发配置事务原子落盘并热应用到运行中会话。

**极简技术栈与机械守护**：
- **运行环境**：Node.js 22+ · TypeScript ESM Strict（`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`），`tsx` 直接运行，零构建步骤。
- **极少依赖**：运行时仅依赖 `openai`、`ws`、`zod` 三个包；前端零打包工具、零 `innerHTML`、原生 ES Modules + CSS 设计令牌（`--of-*`）。
- **自动化验证**：静态依赖图审计（`npm run test:arch` 守护 131 个源码文件、11 条层间禁边与零循环导入）+ 四层 `node:test` 自动化测试套件（`unit` / `contract` / `application` / `integration`，**2960+ 用例**）+ 变量手册防漂移检查。

---

## 快速上手

### 1. 环境准备
确保本机已安装 **Node.js 22+**，克隆仓库后安装依赖：

```bash
npm install
```

### 2. 启动 WebUI
- **Windows 一键启动**：直接双击根目录的 [`Ofair-WebUI.bat`](Ofair-WebUI.bat)（自动检测依赖、启动服务并打开浏览器）。
- **命令行启动（全平台）**：

```bash
npm run serve
```

服务默认监听 `http://127.0.0.1:8787`（可通过项目根目录 `server.json` 或环境变量 `OFAIR_HOST` / `OFAIR_PORT` 自定义，模板见 [`server.json.example`](server.json.example)）。

### 3. 配置模型与开始游玩
1. 打开浏览器进入 **「配置」** 页签，添加 API 密钥并新建预设（支持 OpenAI 兼容、Anthropic Claude、Google Gemini/Vertex AI），分配给对应模型槽位（也可通过部署级环境变量 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` 或 `OPENAI_*` 覆盖）。
2. 进入 **「会话」** 页签，选择内置示例世界包 **`baitan`** 新建会话，即可切入 **「游玩」** 页体验完整循环。

### 常用开发与验证命令

```bash
npm run serve              # 启动 WebUI 服务（默认 http://127.0.0.1:8787）
npm run check              # 日常快速门禁：typecheck + 依赖架构审计 + 纯单测套件
npm test                   # 全量四层自动化测试（unit + contract + application + integration）
npm run typecheck          # TypeScript 严格类型检查（tsc --noEmit）
npm run test:arch          # 源码层间依赖与循环导入审计
npm run gen:variables      # 重新生成变量契约手册 docs/VARIABLES.md（加 -- --check 防漂移）
```

---

## 目录结构

```text
.
├── src/
│   ├── shared/          # 零依赖跨层基础工具（统一 dice/roll_expr、多态 formula、图片/路径安全）
│   ├── vars/            # 变量树纯逻辑（模板、实例树、从动、能力池、路由、ref/active_when、状态、触发器、地图/旅途、界面事件）
│   ├── tags/            # DNF 渠道链 TAG 协议常量与纯求值器
│   ├── compile/         # 提示词模板、状态栏模板与声明式占位符渲染引擎
│   ├── scheduler/       # 离散事件时间轴（DES）纯派生调度与突发引擎
│   ├── truth/           # 七真相 Store、writeVars 单一写入口、Generation 原子存档与整档校验
│   ├── agents/          # 无状态 Activation（角色 / 次级单位 / GM / 正文 / 通用实例生成）
│   ├── application/     # 会话内核、效果规划器、统一角色/地图/状态栏投影、配置事务与并发协调器
│   ├── contracts/       # HTTP / WS / 配置共享契约
│   ├── resources/       # 世界包与用户资源仓储（含 ui/、maps/、avatars/、icons/ 安全读写）
│   └── server/          # HTTP API、WebSocket 控制器与访问控制边界
├── web/                 # 无构建 Vanilla 单页 WebUI（pages / views / CSS tokens）
├── data/
│   ├── assets/baitan/   # 内置完整示例世界包（模板、TAG、占位符、8 份提示词矩阵、动作与初始角色）
│   └── users/           # 本地用户配置与 Generation 存档（运行期生成，已 gitignore）
├── test/                # node:test 四层测试套件与测试基建（builders / fakes / harness）
├── scripts/             # 依赖审计、四层测试运行器与变量手册生成器
└── docs/                # 项目文档体系（设计基准、人类作者手册、变量契约、词汇表、代码索引、ADR 与路线图）
```

---

## 当前进度与路线图

- **已完成（`SAVE_SCHEMA_VERSION = 48`）**：
  - 完整无状态多 Activation 引擎、Generation 原子存档与六页签 WebUI 工作台；
  - DNF 渠道链双侧 TAG（含路径作用域 `host_extend_tags` 与通用锁）、出向行动能力池、全声明式占位符（19 项组装源 + `unmatched` 分支 + 防泄漏 `sortBy`）；
  - 单树变量体系、受限骰子表达式与 `dice_sum`/`matched.*` 能力分流、数值流路由、`ref`/`active_when`、持续状态草稿时间轴与自动 `auto`/`step`/`batch` 耦合结算、多阶段动作管线、纯变量 DNF 触发器；
  - 坐标地图与分层区域（多地块合并、障碍物与混合最快寻路、拓扑绑定诊断、比例尺与真实距离、精确相遇、多级坐标区域链自动挂载 TAG）；
  - 统一世界包前端事件宿主（`ui/` + `ofair:ui:*` 合并开局创角与游玩期交互）及严格活动轮次对称的 NPC `pending_ui_events` 占位符注入与 `ui_event_responses` 受控回写；
  - 次级单位与群体倍率、创角 GM、模板驱动通用实例生成、多世界书、多开场白、受控图片资产与头像剪裁、多原生 LLM 协议及三层文档体系（工程设计 + 机器契约 + 人类作者手册）。
- **进行中与远期规划**：
  - 持续通过大型复杂世界包实战检验与打磨创作体验；
  - 远期规划（独立工具 Agent、记忆压缩与向量检索、缓存断点边缘层、MCP 工具集、资产导入器与运行观测看板等）见 [docs/ROADMAP.md](docs/ROADMAP.md)。

---

## 文档导航

Ofair 严格执行「**现在** vs **规划**」分离与单一出处原则：

| 文档 | 类别 | 定位 |
|---|---|---|
| [docs/AUTHOR_GUIDE.md](docs/AUTHOR_GUIDE.md) | 现在 | **世界包作者手册（人类版）**：自然语言教程与实战示例，配套 `docs/author/` 专题 |
| [docs/VARIABLES.md](docs/VARIABLES.md) | 现在 | **变量契约手册（机器/AI 版）**：节点形态、存在性/写权、系统路径表与配方（脚本自动生成） |
| [docs/DESIGN.md](docs/DESIGN.md) | 现在 | **架构基准（总纲）**：`docs/design/`（6 份专题子文档）的入口总览与现行机制唯一权威出处 |
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | 现在 | **领域词汇表**：核心术语定义与概念消解的唯一口径 |
| [docs/CODEINDEX.md](docs/CODEINDEX.md) | 现在 | **代码地图（总路由）**：`docs/codeindex/`（6 份分层索引）的入口路由表，覆盖逐文件职责、IO 与依赖方向 |
| [docs/adr/](docs/adr/) | 决策 | **架构决策记录（ADR）**：关键难逆取舍的背景与理由（含 ADR 0029 DNF TAG 重构） |
| [docs/devlogs/](docs/devlogs/) | 日志 | **开发日志与 Release Notes**：各阶段公开发布更新日志归档 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 规划 | **未来路线图**：仅记录尚未落地的规划项 |
