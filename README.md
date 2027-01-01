# Ofair — Open Framework of AI Roleplay

**Ofair** 是一个以**结构化真相层**为核心的开放式 AI 角色扮演框架。

它的骨架由四套协同机制组成：**异步时序调度（DES）、双侧认知隔离 TAG、声明式占位符提示词组装、自定义变量与确定性数值规则引擎**——将世界状态、时间推进、角色可见范围与数值结算收敛到确定性代码中，让 LLM 专注于角色扮演、裁决判断与叙事渲染。

---

## 核心设计原则

- **结构化真相层与视图分离**：世界树、角色树、事件日志、世界书与归档账本构成唯一真相；正文叙事、角色感知与前端界面均是由真相派生的只读投影视图。每次状态变更都沉淀为带 `{before, after}` 的 `VarChange` 与原子 Generation 提交，支持任意步精确回溯与编辑重放。
- **无状态 Activation 流水线**：角色、GM、正文与技能生成均为无状态 LLM 调用——每次激活都从真相层按读者视角即时组装全新提示词，无隐藏对话历史、无自主工具调用权。多角色独立自治与戏感由调度、认知过滤与模板组装共同产生。
- **引擎级认知隔离**：DNF 渠道链双侧解耦 TAG（含 `extend_tags` 条件收紧与 `detags` 链内摘除）、后台虚拟遮蔽、频道/地点可见域与拟真/全知双视角在数据组装期直接生效，读者不可见的数据不会进入对应提示词或拟真状态栏。
- **确定性规则零 LLM**：时间轴推进、自动并组与先攻、统一掷骰、多态公式级联、数值流拦截与溢出、持续状态结算、行动能力门控与角色死亡收口全部由确定性代码执行，可审计、可复现、可回滚。

---

## 总体架构

```mermaid
flowchart TD
    Input["玩家输入 / 连续时间轴推进"] --> DES["异步时序调度 (DES)<br/>绝对分钟时钟 · timer 唤醒 · 自动并组 · 先攻 · 状态计时"]
    DES --> Truth["结构化真相层 (Generation 原子存档)<br/>world / characters / events / lores / archive / sys / prompts"]
    Rules["确定性规则引擎 (零 LLM)<br/>writeVars · 公式级联 · 数值流路由 · 持续状态 · 死亡收口"] <--> Truth
    Truth --> Filter["TAG 认知过滤 (DNF 渠道链 · 双侧解耦)<br/>按读者逐末端求值 · 后台遮蔽 · ref 隔离"]
    Filter --> Compile["声明式占位符渲染引擎<br/>双遍历序 · 防泄漏 sortBy · 只读文案插值"]
    Compile --> Act["无状态 Activation 流水线<br/>角色 ×N (决策包) → GM (裁决包) → 正文 (纯渲染)"]
    Act --> Rules
    Truth --> UI["瘦 WebUI 工作台 (拟真 / 全知双视角)"]
```

---

## 核心机制一览

> 机制的唯一权威规范见 [docs/DESIGN.md](docs/DESIGN.md)；变量节点与系统路径契约见自动生成的作者手册 [docs/VARIABLES.md](docs/VARIABLES.md)。

### 1. 异步时序调度（离散事件时间轴 DES）
- **单一时间真相与声明式多历法**：世界根仅维护绝对分钟标量 `world.time.clock`，纪年、月日、时段与多套平行历法（`world.calendars[]`）全部由作者通过公式从动派生，彻底摆脱地球历法硬编码。
- **全派生轮次与并发场景**：无独立游标快照——系统根据角色 `timer` 弹出最近到期者，按「同地同刻」自动并组并保稳继承组 ID，同组按先攻批行动、异刻/异地多组串行推进。
- **跨地通信与同地唤醒**：支持 `contact` / `confirm` / `leave` 建立音视频通信频道（含私聊/公开扩员）及 `wake` 唤醒同地后台角色。
- **动态突发与生命终态**：支持基于时间跨度与组状态概率驱动的突发事件变体（`gm.incident`）；角色与主控具备独立于休眠（`timer = null`）的死亡生命周期（`alive`），死亡自动解散频道与清理调度态，主控全灭后支持回溯或旁观存活 NPC 推进。

### 2. 双侧 TAG 认知隔离、行动能力池与声明式占位符
- **DNF 渠道链与双侧解耦**：内容侧挂载 `tags: string[][]`（外层取 `∨` 表独立渠道，内层取 `∧` 表完整前提；`[]` / `[[]]` = 无约束广播）、链内摘除门槛 `detags: string[]` 与条件收紧规则 `extend_tags` / `host_extend_tags`（仅向已有命中链单调追加门槛，不凭空新开渠道）；对象侧有效持有池 `has_tag = (⋃ attachtags ∪ sys) \ (⋃ removetags)`。仅保留唯一特权记号 `系统全知`（兼容别名 `强制全知`：禁写对象侧、`detags` 不可剥离、`extend_tags.when` 禁配），全类型实例节点（根/容器/数组元素/字典条目/末端）均自带不占业务键名的隐藏内容侧挂载槽。
- **出向行动能力池与返回侧硬校验**：可选全局能力注册表（`abilities.json`）与对称能力池 `has_abilities = (⋃ attachabilities) \ (⋃ removeabilities)`，同时门控核心输出通道（台词/行动/内心/联系/唤醒/升级等）与自定义动作（`required_abilities`）；玩家 UI 置灰、NPC 违规触发精确纠错重试、提交入口兜底硬拒，杜绝“被沉默却照样说话”。
- **声明式占位符与防泄漏渲染**：占位符完全脱离代码、读者无关；支持 `per-entry` / `per-placeholder` 双遍历模式与自下而上多键 `sortBy`（不可见排序键恒排末尾，防止通过顺序反推秘密）、`activeOnly` / `expandRef` / `dedupeRef` 同源折叠去重，以及遵循同一读者 TAG 过滤的 `${self.*}` / `${owner.*}` 纯展示只读插值。

### 3. 单树变量体系与可组合数值规则引擎
- **一根一树、系统末端锁死 + 沿途自由分叉**：角色系统字段与作者变量同住一棵实例树，支持容器、结构化数组（含分类数组与 5 种容量溢出策略）、键值映射（开放/封闭键表）与九种值类型；作者可在系统沿途容器（如 `location`、`level`、`world.time`）下自由挂载业务子字段与从动公式。
- **统一掷骰与多态公式底座**：全框架掷骰统一收口至单一 `rollDice`（支持优势/劣势取高/取低与公式一等函数 `roll(face, dice?, times?, keep?)`）；公式语言支持 `number` / `string` / `boolean` 多态标量、欧几里得余数 `%`/`mod` 与惰性短路 `if`/`match`/`switch`，并支持三类标量的确定性从动级联。
- **词条扫描与乘区聚合**：`effects.json` 正则规则扫描与 `get_buffs` 算子支持按分类归组、可叠加/取最大冲突策略、普通乘区与独立乘区钳零计算。
- **数值流路由原语（`intercept` / `overflow`）**：在 `writeVars` 写入口原生支持前置拦截（如护盾先吸伤、余量扣血）与阈值溢出转发（如满怒转攻击、过量治疗转护盾、负荷超载负比例反噬），确定性拆解为标准 `VarChange[]` 且静态/运行期双重防环。
- **结构化超链接（`ref`）与条目条件激活（`active_when`）**：复杂技能/状态/装备只在源头维护一份真相，角色实例仅存稳定 `ref` 路径与差异覆盖字段（动态上下文绑定调用者）；任意结构条目可挂无骰子布尔 `active_when`，休眠时自动退出 TAG/能力池、加成扫描、数值路由与动作目录，条件满足即无损激活。
- **抽象持续效果原语（`statuses[]`）**：无业务硬编码地统一表达燃烧、中毒、致盲、沉默、隐身、护盾、晕厥、冰封、蓄力读条等持续状态——支持绝对时间/轮次/无限期计时、周期公式结算、免疫 TAG 与施加/周期豁免、对称压制（`removetags`/`removeabilities`/`host_extend_tags`）、动态数值路由、行动封锁（`block_action`）、推迟 `timer` 与多样化到期触发（`clear` / `resume_actor` / `trigger_gm`）。

---

## WebUI 工作台与工程选型

Ofair 内置无构建 Vanilla 单页 WebUI，包含六个面向玩家与世界包作者的完整工作台页签：

- **游玩**：主舞台叙事流、悬浮输入与动作面板、CRPG 精简侧栏（支持拟真/全知双视角实时切换、多历法切换、持续状态徽章条与角色/世界详卡）、任意步回溯与重 roll、单步/GM/正文暂停点控制、状态直编弹窗。
- **会话**：基于 Generation 布局的多存档管理、新建会话（可选世界包）、加载与灾备回退。
- **角色 / 世界**：角色清单、世界书、TAG 分层附加编辑器、**双模式变量模板编辑器（声明树 + 思维导图画布，内置公式 / 数值路由 / `active_when` 编辑）**、动作/进度/数值规则管理。
- **提示词**：对象 × 功能全矩阵提示词模板编辑与声明式占位符可视化编辑器（支持档内热更新，保存后下一轮激活即生效）。
- **配置**：密钥、API 预设与各 Activation 绑定，经乐观并发配置事务原子落盘并热应用到运行中会话，支持多协议 OpenAI 兼容端点与思考强度配置。

**极简技术栈**：
- **运行环境**：Node.js 22+ · TypeScript ESM Strict（`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`），`tsx` 直接运行，零构建步骤。
- **极少依赖**：运行时仅依赖 `openai`、`ws`、`zod` 三个包；前端零打包工具、原生 ES Modules + CSS 设计令牌（`--of-*`）。
- **机械工程守护**：静态依赖图审计（`npm run test:arch` 守护 11 条层间禁边与零循环导入）+ 四层自动化测试套件（`unit` / `contract` / `application` / `integration`，2350+ 用例）。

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

服务默认监听 `http://127.0.0.1:8787`（可通过项目根目录 `server.json` 或环境变量 `OFAIR_HOST` / `OFAIR_PORT` 自定义，模板见 `server.json.example`）。

### 3. 配置模型与开始游玩
1. 打开浏览器进入 **「配置」** 页签，添加 API 密钥（如 DeepSeek 或任意 OpenAI 兼容接口）并配置预设，将其绑定到各 Activation（也可通过部署级环境变量 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL` 或 `OPENAI_*` 覆盖）。
2. 进入 **「会话」** 页签，选择内置示例世界包 **`baitan`** 新建会话，即可切入 **「游玩」** 页体验完整循环。

### 常用开发与验证命令

```bash
npm run serve              # 启动 WebUI 服务（默认 http://127.0.0.1:8787）
npm run check              # 日常快速门禁：typecheck + 依赖架构审计 + 纯单测套件
npm test                   # 全量四层自动化测试（unit + contract + application + integration）
npm run typecheck          # TypeScript 严格类型检查（tsc --noEmit）
npm run test:arch          # 源码层间依赖与循环导入审计
npm run gen:variables      # 重新生成作者变量手册 docs/VARIABLES.md（加 -- --check 防漂移）
```

---

## 目录结构

```text
.
├── src/
│   ├── shared/          # 零依赖跨层基础工具（统一 dice、多态 formula、路径安全）
│   ├── vars/            # 变量树纯逻辑（模板、实例树、从动、能力池、数值路由、ref、active_when、持续状态）
│   ├── tags/            # DNF 渠道链 TAG 协议常量与纯求值器
│   ├── compile/         # 提示词模板与声明式占位符渲染引擎
│   ├── scheduler/       # 离散事件时间轴（DES）纯派生调度与突发引擎
│   ├── truth/           # 七真相 Store、writeVars 单一写入口、Generation 原子存档与整档校验
│   ├── agents/          # 无状态 Activation（角色 / GM / 正文 / 技能生成）
│   ├── application/     # 会话内核、效果规划器、统一角色投影、配置事务与并发协调器
│   ├── contracts/       # HTTP / WS / 配置共享契约
│   ├── resources/       # 世界包与用户资源仓储
│   └── server/          # HTTP API、WebSocket 控制器与访问控制边界
├── web/                 # 无构建 Vanilla 单页 WebUI（pages / views / CSS tokens）
├── data/
│   ├── assets/baitan/   # 内置完整示例世界包（模板、TAG、占位符、提示词、动作与初始角色）
│   └── users/           # 本地用户配置与 Generation 存档（运行期生成，已 gitignore）
├── test/                # node:test 四层测试套件与测试基建（builders / fakes / harness）
├── scripts/             # 依赖审计、分层测试运行器与变量手册生成器
└── docs/                # 项目文档体系（设计基准、词汇表、变量手册、代码索引、ADR 与路线图）
```

---

## 当前进度与路线图

- **已完成（`SAVE_SCHEMA_VERSION = 47`，P2-7C Wave 0–5B 全量收口）**：
  - 完整核心引擎、Generation 原子存档（`schema_version = 47`）与六页签 WebUI 工作台基线；
  - 底座与规则层（Wave 0–3A）：统一角色注入投影单源参考面、系统末端路径契约与沿途自由分叉、统一掷骰与多态公式、绝对分钟时钟与多历法、DNF 渠道链双侧 TAG（`tags`/`detags`/`extend_tags`）与双侧 `unmatched` 占位符分支、出向行动能力池与返回硬校验、工作集/指令/邀请全面收口至变量根、占位符双遍历与防泄漏 `sortBy`、角色与主控死亡生命周期、数值流路由原语（`intercept`/`overflow`）、`ref` 超链接与 `active_when` 条件激活、参数化抽象持续效果原语；
  - 管线、建包与体验层（Wave 3B–5B）：多阶段动作管线与 TAG 过滤选择器、纯变量 DNF 通用 Trigger、多世界书（`lores/{bookId}.json`）与条目排序、次级单位真子集/群体衰减与创角 GM、模板类型驱动通用结构化实例生成器（`skill.generate`）、世界包与角色 CRUD 闭环、多开场白（`openings.json`）、坐标地图与分层区域（`maps.json`）、原生 Canvas 头像剪裁与受控图片资产通道（`maps/`/`avatars/`/`icons/`）、主舞台掷骰溯源角标与 TAG 安全实体悬浮卡/内联图标。
- **后续工作（P2-7C 剩余）**：
  - 阶段 3 真实创建大型复杂世界包 **`Starfall`** 与端到端冒烟验证；
  - 可选增强 Wave 4B：`GAP-019`（可选语义路由小 GM）、`GAP-016`（纯程序机制化战斗舞台），可与阶段 3 并行或后置。
- **远期规划**：独立工具 Agent、记忆压缩与向量检索、MCP 工具集接入与资产导入器等详见 [docs/ROADMAP.md](docs/ROADMAP.md)。

---

## 文档导航

Ofair 严格执行「**现在** vs **规划**」分离与单一出处原则：

| 文档 | 类别 | 定位 |
|---|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 现在 | **架构基准（总纲）**：`docs/design/`（6 份专题子文档）的入口总览与机制唯一权威出处 |
| [docs/VARIABLES.md](docs/VARIABLES.md) | 现在 | **变量作者手册**：节点形态、存在性/写权、系统路径表与配方（由脚本自动生成） |
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | 现在 | **领域词汇表**：核心术语定义与概念消解的唯一口径 |
| [docs/CODEINDEX.md](docs/CODEINDEX.md) | 现在 | **代码地图（总路由）**：`docs/codeindex/`（6 份分层索引）的入口路由表，覆盖逐文件职责、IO 边界与依赖方向 |
| [docs/adr/](docs/adr/) | 决策 | **架构决策记录（ADR）**：关键难逆取舍的背景与理由 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 规划 | **未来路线图**：仅记录尚未落地的规划项 |
| [docs/p2-7c/PHASE2-PLAN.md](docs/p2-7c/PHASE2-PLAN.md) | 规划 | **当前阶段排期**：P2-7C 创作者探针与工具补齐分波进度 |
