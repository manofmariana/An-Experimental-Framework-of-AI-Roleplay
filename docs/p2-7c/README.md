# P2-7C 探针工作区（Starfall）

- **验证世界包**：`data/assets/Starfall/`（不动 `baitan` 示例基线）
- **基线提交**：`b2ab66b`（P2-7B 收口基线）
- **启动日期**：2026-12-06
- **当前阶段**：**阶段 2 核心波次与 Wave 5B 体验增强已全部收口，具备切入阶段 3 搭建 `Starfall` 的完整工具链**（排期总览见 [PHASE2-PLAN.md](PHASE2-PLAN.md)：Wave 0 `GAP-020`、Wave 1–3B、Wave 4A、Wave 5A 与 **Wave 5B（`GAP-003` + `GAP-024`）**均已 `done`；仅剩余可选增强 Wave 4B：`GAP-019`、`GAP-016` 可与阶段 3 并行或后置）

本目录集中存放 P2-7C 阶段的全部工作文件（协议、流程模拟记录、单个缺口/Bug 文件、设计稿与观察项记录）。

---

## 0. 三段式流程

1. **阶段 1：理想创作流程模拟（探针）**——完整走一遍从零新建、编辑、配置、校验到试跑一个世界包的全流程，把暴露出的各领域缺口与 Bug 逐一沉淀为本目录下的独立文件，并由人类排序拍板。
2. **阶段 2：修复与补齐缺失工具**——按确认后的优先级集中修复阻塞/高摩擦问题、补齐缺失的创作者工具与契约/校验能力；**每解决一个问题即迁移写入 `docs/DESIGN.md` / `docs/design/`（按需同步 `CODEINDEX.md`/`codeindex/`/`GLOSSARY.md`/`VARIABLES.md`），并在原问题文件标注 `fixed` 后归档至 `docs/p2-7c/archive/`**。
3. **阶段 3：真实创建 `Starfall` 世界包与端到端验证**——在补齐工具后的基线上，由人类主导全部内容设计并真实创建 `data/assets/Starfall/`，完成新会话校验、真实 LLM 手动冒烟迭代与四层自动化验证。

---

## 1. 文件组织与生命周期规则

1. **一问题一文件**：活跃的创作者缺口（`GAP-NNN-<slug>.md`）或疑似框架 Bug（`BUG-NNN-<slug>.md`）单独建一个文件，平铺于 `docs/p2-7c/` 下，并在本页「问题总索引」登记；已闭环 `fixed` 文件统一归档至 `docs/p2-7c/archive/`（零删除，完整保留探针溯源）。
2. **状态流转**：
   - `open`：已发现并记录，待阶段 2 处理或等待决策（留驻 `docs/p2-7c/` 顶层）；
   - `fixed`：对应改动已落地，**相关机制/契约已迁移写入 `docs/DESIGN.md` / `docs/design/`**，并在原问题文件顶部标注 `status: fixed` 及迁移位置/提交，移入 `docs/p2-7c/archive/` 保留作为探针溯源，不删；
   - `deferred`：经评估归入 P3/P4 排期；
   - `wontfix`：明确不做并写清理由。
3. **纪律**：
   - 阶段 1 模拟期间优先把问题完整暴露并落文档，不边模拟边零散改代码；阶段 2 再按优先级集中推进修复与工具补齐。
   - 任何改动落地后，必须同步迁移到 `docs/DESIGN.md` / `docs/design/`（按需同步 `GLOSSARY.md` / `CODEINDEX.md` / `codeindex/` / `VARIABLES.md`），再把原问题文件标为 `fixed` 并归档至 `docs/p2-7c/archive/`。
   - 阶段 3 真实创建 `Starfall` 时，全部世界观、TAG、变量模板、动作、进度、状态栏、提示词/占位符与世界书均由人类主导设计，AI 不自主生成设定。

---

## 2. 理想创作流程边界

| 划分 | 范围 | 规则 |
|---|---|---|
| **Assets 内创作**（允许） | 读写 `data/assets/Starfall/` 下全部世界包资产：<br>- **必选**：`vars-template.json`、`vars-tags.json`、`lores/{bookId}.json`（多世界书目录，兼容旧单文件 `lores.json`）、`incident.json`、`player.json`、`characters/*.json`、`prompts/placeholders.json`、`prompts/*.prompt.json`（7 份提示词全矩阵：`character.decision` / `secondary.decision` / `skill.generate` / `gm.adjudication` / `gm.incident` / `gm.create_character` / `prose.render`）<br>- **可选**：`world.json`（含初始世界树与公共 `world.actions`）、`effects.json`、`statusbar.json`、`abilities.json`、`triggers.json`、`openings.json`、`maps.json`、`ui/` 及受控图片资产目录（`maps/`、`avatars/`、`icons/`）<br>（注：自由 TAG 名天然可用，无需预登记。）<br>通过 WebUI 作者页或直接编辑上述文件进行创作，并经 WebUI 新建会话、配置模型、游玩与直编状态验证；参考公开文档（`DESIGN.md` / `design/` / `VARIABLES.md` / `GLOSSARY.md`）与 `baitan` 示例。 | 正常创作行为。 |
| **触线即建问题文件** | ① 必须修改 `src/`、`web/`、`test/` 才能表达某个玩法或界面；<br>② 必须翻 `src/` 源码才知道未写入公开文档的隐含约定；<br>③ 装配期或运行期报错看不出错在哪个文件/字段；<br>④ WebUI 缺对应入口或支持不足，被迫反复手改复杂 JSON 才能继续（可手改 JSON 作为“临时绕法”继续，仍单开 `GAP-NNN` 文件）。 | 新建 `GAP-NNN-<slug>.md` 并登记索引。 |
| **疑似框架 Bug** | 运行行为与现有设计/文档相矛盾的异常。 | 新建 `BUG-NNN-<slug>.md`，由人类决定绕过或修复。 |

---

## 3. 分类与严重度

### 6 类缺口（对齐 ROADMAP C3）

1. **① 数据契约缺失**：缺少支撑玩法/展示的字段、部件或文件类型。
2. **② 校验与错误信息**：报错模糊、缺路径/字段定位、或在运行期才晚爆。
3. **③ 作者工具**：编辑器缺失、无实时预览、导入导出/重置/校验工具不足、被迫手改 JSON。
4. **④ 提示词与占位符表达力**：占位符查询/过滤/格式组装能力不足以清晰传达状态或规则。
5. **⑤ 文档与示例**：隐含约定未写入公开文档，或文档与示例不足以指导独立建包。
6. **⑥ 机制语义**：现有运行机制语义本身阻塞玩法，必须改核心代码。

### 4 级严重度

- **P0 阻塞**：无有效绕法，无法继续建包或完成游玩，必须修改框架。
- **P1 高摩擦**：存在临时绕法，但极易出错、强依赖翻源码或大段易错手写 JSON。
- **P2 中摩擦**：可顺畅完成，但创作体验、校验反馈或表达力存在明显缺口。
- **P3 观察**：轻微不便或远期体验增强，留作参考。

---

## 4. 单问题文件模板

新建 `docs/p2-7c/GAP-NNN-<slug>.md` 或 `BUG-NNN-<slug>.md` 时统一使用以下结构：

```markdown
# GAP-NNN｜<简短标题>

- **状态**：`open`（改完迁移入 `DESIGN.md` 后改为 `fixed`，并补写迁移章节与提交号）
- **类型**：GAP（①–⑥ 选一） / BUG
- **严重度**：P0 / P1 / P2 / P3
- **发现阶段**：阶段 1（模拟） / 阶段 3（建包验证）
- **涉及文件**：

## 我原本想做什么

## 卡在哪 / 现象与复现路径

## 临时绕法

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
- **已迁移至 DESIGN.md**：（章节定位）
- **关联提交**：
```

---

## 5. 问题总索引

### 活跃未闭环项（2 项 `open`）

| ID | 状态 | 类型/分类 | 严重度 | 标题 | 文件 | 备注 |
|---|---|---|---|---|---|---|
| GAP-016 | `open` | ⑥/①/③ | P1 | 纯程序驱动的机制化战斗舞台（零 LLM 遭遇战与战报回流） | [GAP-016-mechanical-combat-stage.md](GAP-016-mechanical-combat-stage.md) | 复用次级单位/多阶段动作/效果/路由 + 声明式纯程序策略 + `.play-stage` 舞台切换 + 战报回流叙事 |
| GAP-019 | `open` | ⑥/①/④ | P1 | 可选语义路由 Activation（轻量决策模型与功能小 GM 分派） | [GAP-019-semantic-router-and-specialized-gms.md](GAP-019-semantic-router-and-specialized-gms.md) | 可开关决策路由 + 声明式场景路由表 + 最高置信度达标分派小 GM + 独立小模型槽位 |

### 已归档完成项（23 项 `fixed`，位于 `archive/`）

| ID | 严重度 | 标题 | 文件 | 迁移目标（`docs/design/`，含原章节映射） |
|---|---|---|---|---|
| GAP-001 | P1 | 不支持多世界书与世界书内部条目排序 | [archive/GAP-001-multi-lorebook-and-ordering.md](archive/GAP-001-multi-lorebook-and-ordering.md) | `docs/design/activations-and-prompts.md`（原 §3.1/§8） |
| GAP-002 | P0 | 缺乏角色与主控死亡机制 | [archive/GAP-002-character-death-lifecycle.md](archive/GAP-002-character-death-lifecycle.md) | `docs/design/scheduler-and-lifecycle.md`（原 §4.9） |
| GAP-003 | P2 | 不支持角色图片头像的导入、剪裁与展示 | [archive/GAP-003-avatar-import-and-crop.md](archive/GAP-003-avatar-import-and-crop.md) | `docs/design/truth-and-runtime.md`（原 §5.2）+ `docs/design/frontend.md`（原 §10.2/§10.4） |
| GAP-004 | P1 | 缺乏开场白（开局叙事与多开场）机制 | [archive/GAP-004-opening-greeting.md](archive/GAP-004-opening-greeting.md) | `docs/design/truth-and-runtime.md`（原 §5.3）+ `docs/design/frontend.md`（原 §10.4） |
| GAP-005 | P0 | 通用 Trigger（事件与条件触发机制） | [archive/GAP-005-generic-trigger.md](archive/GAP-005-generic-trigger.md) | `docs/design/vars-and-rules.md`（原 §3.4）+ `docs/design/truth-and-runtime.md`（原 §5.2）+ `docs/design/frontend.md`（原 §10.2/§10.4） |
| GAP-006 | P1 | 新建世界包与包内核心设定编辑闭环缺失 | [archive/GAP-006-worldpack-bootstrap-and-authoring.md](archive/GAP-006-worldpack-bootstrap-and-authoring.md) | `docs/design/frontend.md`（原 §10.4） |
| GAP-007 | P0 | 抽象持续效果原语（参数化模板、计时器、TAG 压制/可见性、调度影响与豁免/免疫） | [archive/GAP-007-abstract-status-effects.md](archive/GAP-007-abstract-status-effects.md) | `docs/design/vars-and-rules.md`（原 §3.4） |
| GAP-008 | P0 | `action`/`skill`/`effect` 概念统一与动作多阶段独立检定管线 | [archive/GAP-008-action-effects-branch-and-gm.md](archive/GAP-008-action-effects-branch-and-gm.md) | `docs/design/truth-and-runtime.md`（原 §5.3）+ `docs/design/frontend.md`（原 §10.2） |
| GAP-009 | P1 | 变量数值流重定向与阈值溢出原语（拦截 / 溢出转发） | [archive/GAP-009-variable-value-routing.md](archive/GAP-009-variable-value-routing.md) | `docs/design/vars-and-rules.md`（原 §3.4） |
| GAP-010 | P0 | 次级单位（真子集、群体衰减、升格正式角色、新提示词对象）与创角 GM | [archive/GAP-010-secondary-units-and-char-creator.md](archive/GAP-010-secondary-units-and-char-creator.md) | `docs/design/activations-and-prompts.md`（原 §3.4）+ `docs/design/truth-and-runtime.md`（原 §5.2/§5.3）+ `docs/design/frontend.md`（原 §10.4/§10.5） |
| GAP-011 | P0 | 统一绝对分钟时间真相（`world.time.clock`）与声明式多历法体系（`world.calendars[]`） | [archive/GAP-011-custom-calendar-display.md](archive/GAP-011-custom-calendar-display.md) | `docs/design/scheduler-and-lifecycle.md`（原 §4.1）+ `docs/design/truth-and-runtime.md`（原 §5.2） |
| GAP-012 | P1 | 基于坐标的地图系统、背景图层与分级区域/地点 level | [archive/GAP-012-coordinate-map-and-hierarchical-regions.md](archive/GAP-012-coordinate-map-and-hierarchical-regions.md) | `docs/design/truth-and-runtime.md`（原 §5.3）+ `docs/design/frontend.md`（原 §10.4） |
| GAP-013 | P0 | 全类型实例级独特 TAG（含角色/容器/数组/字典）与双侧无效 TAG 防护 | [archive/GAP-013-instance-element-tags-and-hygiene.md](archive/GAP-013-instance-element-tags-and-hygiene.md) | `docs/design/tags-and-abilities.md`（原 §3.5） |
| GAP-014 | P1 | 模板类型驱动的通用结构化实例生成 Activation（技能/物品/任务等）与基准参考范式 | [archive/GAP-014-generalized-asset-generation-activations.md](archive/GAP-014-generalized-asset-generation-activations.md) | `docs/design/activations-and-prompts.md`（原 §3.2/§3.3a/§7.2）+ `docs/design/frontend.md`（原 §10.5） |
| GAP-015 | P0 | TAG 体系正本清源：内容侧 `tags` / 对象侧 `has_tag` 解耦、1–20 级全知硬范围与双全知重构 | [archive/GAP-015-tag-dual-side-bands-and-omniscience.md](archive/GAP-015-tag-dual-side-bands-and-omniscience.md) | `docs/design/tags-and-abilities.md`（原 §3.5） |
| GAP-017 | P0 | 移除独立工作集旁路：言行心/通知归角色根 `workingset[]`、指令/突发归世界根 | [archive/GAP-017-dissolve-working-set-into-var-roots.md](archive/GAP-017-dissolve-working-set-into-var-roots.md) | `docs/design/scheduler-and-lifecycle.md`（原 §4）+ `docs/design/truth-and-runtime.md`（原 §5）+ `docs/design/activations-and-prompts.md`（原 §6.1/§7.1） |
| GAP-018 | P0 | 占位符遍历序重构（按条目 / 按占位符）与自下而上排序（`sortBy`） | [archive/GAP-018-placeholder-traversal-and-sorting.md](archive/GAP-018-placeholder-traversal-and-sorting.md) | `docs/design/activations-and-prompts.md`（原 §7.1） |
| **GAP-020** | **P0（最高）** | 统一角色注入参考面（Player / NPC 同源过滤投影接口） | [archive/GAP-020-unified-actor-injection-interface.md](archive/GAP-020-unified-actor-injection-interface.md) | `docs/design/truth-and-runtime.md`（原 §9） |
| GAP-021 | P0 | 行动能力池（`has_abilities`）、输出能力二次纯与过滤与返回侧硬校验 | [archive/GAP-021-outbound-ability-pool-and-validation.md](archive/GAP-021-outbound-ability-pool-and-validation.md) | `docs/design/tags-and-abilities.md`（原 §3.5）+ `docs/design/truth-and-runtime.md`（原 §5.2/§9） |
| GAP-022 | P1 | 统一骰子入口收口、结构化超链接（`ref`）与条目条件激活（`active_when` / 非数值分段从动） | [archive/GAP-022-unified-dice-refs-and-conditional-activation.md](archive/GAP-022-unified-dice-refs-and-conditional-activation.md) | `docs/design/vars-and-rules.md`（原 §3.4） |
| GAP-023 | P0 | 系统变量末端级路径契约（取消系统容器封锁）与「系统必备 / 作者必须启用」双层口径正本清源 | [archive/GAP-023-system-terminal-path-contract-and-presence-clarity.md](archive/GAP-023-system-terminal-path-contract-and-presence-clarity.md) | `docs/design/vars-and-rules.md`（原 §3.4）+ `docs/design/scheduler-and-lifecycle.md`（原 §4.2）+ `docs/design/frontend.md`（原 §10.4） |
| GAP-024 | P2 | 主舞台掷骰溯源角标、文本实体悬浮介绍卡与内联图标渲染 | [archive/GAP-024-stage-roll-badges-entity-tooltips-and-inline-icons.md](archive/GAP-024-stage-roll-badges-entity-tooltips-and-inline-icons.md) | `docs/design/vars-and-rules.md`（原 §3.4）+ `docs/design/frontend.md`（原 §10.1/§10.2） |
| GAP-025 | P1 | 通用前端事件事务化重构升级系统、前端受控 AI 生成与双生命周期挂载 | [archive/GAP-025-ui-event-transactions-ai-generation-and-upgrade-refactor.md](archive/GAP-025-ui-event-transactions-ai-generation-and-upgrade-refactor.md) | `docs/design/vars-and-rules.md`（§2）+ `docs/design/scheduler-and-lifecycle.md` + `docs/design/truth-and-runtime.md` + `docs/design/frontend.md` + `docs/design/activations-and-prompts.md` + `docs/design/tags-and-abilities.md`（v49，拆除旧升级专线） |

> 附：作者手册典范案例储备见 [NOTE-author-handbook-cases.md](NOTE-author-handbook-cases.md)。

---

## 6. ROADMAP 观察项证据（只记录，不预做）

1. **邀请系统两段式重构**（“建立会话”与“邀请进入会话”解耦）：*待 C2 实测观察*
2. **层间 token 预算分配**：*待 C2 多角色长会话实测观察*
3. **快照 JSON → 自然语言渲染器**：*待 C1/C2 提示词与游玩实测观察*
4. **多组交替事件对 GM 判断的影响**：*待 C2 实测观察*
5. **GM 正文滑窗连续判定细粒度**：*待 C2 实测观察*
