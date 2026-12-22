# P2-7C 探针工作区（Starfall）

- **验证世界包**：`data/assets/Starfall/`（不动 `baitan` 示例基线）
- **基线提交**：`b2ab66b`（P2-7B 收口基线）
- **启动日期**：2026-12-06
- **当前阶段**：**阶段 2 核心波次与 Wave 5B 体验增强已全部收口，具备切入阶段 3 搭建 `Starfall` 的完整工具链**（排期总览见 [PHASE2-PLAN.md](PHASE2-PLAN.md)：Wave 0 `GAP-020`、Wave 1–3B、Wave 4A、Wave 5A 与 **Wave 5B（`GAP-003` + `GAP-024`）**均已 `done`；仅剩余可选增强 Wave 4B：`GAP-019`、`GAP-016` 可与阶段 3 并行或后置）

本目录集中存放 P2-7C 阶段的全部工作文件（协议、流程模拟记录、单个缺口/Bug 文件、设计稿与观察项记录）。

---

## 0. 三段式流程

1. **阶段 1：理想创作流程模拟（探针）**——完整走一遍从零新建、编辑、配置、校验到试跑一个世界包的全流程，把暴露出的各领域缺口与 Bug 逐一沉淀为本目录下的独立文件，并由人类排序拍板。
2. **阶段 2：修复与补齐缺失工具**——按确认后的优先级集中修复阻塞/高摩擦问题、补齐缺失的创作者工具与契约/校验能力；**每解决一个问题即迁移写入 `docs/DESIGN.md`（按需同步 `CODEINDEX.md`/`GLOSSARY.md`/`VARIABLES.md`），并在原问题文件标注 `fixed`**。
3. **阶段 3：真实创建 `Starfall` 世界包与端到端验证**——在补齐工具后的基线上，由人类主导全部内容设计并真实创建 `data/assets/Starfall/`，完成新会话校验、真实 LLM 手动冒烟迭代与四层自动化验证。

---

## 1. 文件组织与生命周期规则

1. **一问题一文件**：每个创作者缺口（`GAP-NNN-<slug>.md`）或疑似框架 Bug（`BUG-NNN-<slug>.md`）单独建一个文件，平铺于 `docs/p2-7c/` 下，并在本页「问题总索引」登记。
2. **状态流转**：
   - `open`：已发现并记录，待阶段 2 处理或等待决策；
   - `fixed`：对应改动已落地，**相关机制/契约已迁移写入 `docs/DESIGN.md`**，并在原问题文件顶部标注 `status: fixed` 及迁移位置/提交（原文件保留作为探针溯源，不删）；
   - `deferred`：经评估归入 P3/P4 排期；
   - `wontfix`：明确不做并写清理由。
3. **纪律**：
   - 阶段 1 模拟期间优先把问题完整暴露并落文档，不边模拟边零散改代码；阶段 2 再按优先级集中推进修复与工具补齐。
   - 任何改动落地后，必须同步迁移到 `docs/DESIGN.md`（按需同步 `GLOSSARY.md` / `CODEINDEX.md` / `VARIABLES.md`），再把原问题文件标为 `fixed`。
   - 阶段 3 真实创建 `Starfall` 时，全部世界观、TAG、变量模板、动作、进度、状态栏、提示词/占位符与世界书均由人类主导设计，AI 不自主生成设定。

---

## 2. 理想创作流程边界

| 划分 | 范围 | 规则 |
|---|---|---|
| **Assets 内创作**（允许） | 读写 `data/assets/Starfall/` 下全部世界包资产：<br>- **必选**：`tags.json`、`vars-template.json`、`vars-tags.json`、`lores.json`、`incident.json`、`player.json`、`characters/*.json`、`prompts/placeholders.json`、6 份提示词矩阵（`character.decision` / `character.upgrade` / `gm.adjudication` / `gm.incident` / `prose.render` / `skill.generate`）<br>- **可选**：`world.json`（含初始世界树与公共 `world.actions`）、`effects.json`、`progression.json`、`statusbar.json`<br>通过 WebUI 作者页或直接编辑上述文件进行创作，并经 WebUI 新建会话、配置模型、游玩与直编状态验证；参考公开文档（`DESIGN.md` / `VARIABLES.md` / `GLOSSARY.md`）与 `baitan` 示例。 | 正常创作行为。 |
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

| ID | 状态 | 类型/分类 | 严重度 | 标题 | 文件 | 迁移/备注 |
|---|---|---|---|---|---|---|
| **GAP-020** | `fixed` | ⑥/① | **P0（最高）** | 统一角色注入参考面（Player / NPC 同源过滤投影接口） | [GAP-020-unified-actor-injection-interface.md](GAP-020-unified-actor-injection-interface.md) | 已迁入 `DESIGN.md` §9：`actorProjection.ts` 单源参考面 + `actorView` 下行 + 前端纯消费，彻底删除 `play-input`/`actions-panel` 重复判定 |
| GAP-001 | `fixed` | ①/③/④ | P1 | 不支持多世界书与世界书内部条目排序 | [GAP-001-multi-lorebook-and-ordering.md](GAP-001-multi-lorebook-and-ordering.md) | 已迁入 `DESIGN.md` §3.1/§8、`GLOSSARY.md`、`VARIABLES.md` 与 `CODEINDEX.md`：`lores/{bookId}.json` 多世界书（v43）+ `LoreEntry.order` 排序 + `lores.<bookId>[*]`/`lores[*][*]` 占位符路由 + 世界页多书本管理与拖拽排序 |
| GAP-002 | `fixed` | ⑥/① | P0 | 缺乏角色与主控死亡机制 | [GAP-002-character-death-lifecycle.md](GAP-002-character-death-lifecycle.md) | 已迁入 `DESIGN.md` §4.9 与 `VARIABLES.md`：角色根 `alive`（v39）+ `reconcileDeadCharacters` 确定性清理 + `player_dead`/旁观推进 + 禁 `wake`/`contact` + 动作 `target_alive` + 前端死亡出口与徽记 |
| GAP-003 | `fixed` | ①/③ | P2 | 不支持角色图片头像的导入、剪裁与展示 | [GAP-003-avatar-import-and-crop.md](GAP-003-avatar-import-and-crop.md) | 已迁入 `DESIGN.md` §5.2/§10.2/§10.4、`GLOSSARY.md`、`VARIABLES.md` 与 `CODEINDEX.md`：受控图片资产通道（`avatars/`+`icons/`+会话隔离，v47）+ 原生 `<canvas>` 1:1 剪裁器 `avatar-cropper.js` + 角色页/状态栏/主舞台全视图展示与首字回退 |
| GAP-004 | `fixed` | ①/③/⑥ | P1 | 缺乏开场白（开局叙事与多开场）机制 | [GAP-004-opening-greeting.md](GAP-004-opening-greeting.md) | 已迁入 `DESIGN.md` §5.3/§10.4：`openings.json` + `GET/PUT /api/worlds/:setId/openings` + `openingId` 落账（`seq: 0` 开场归档/初始事件/滑窗/回滚保留）+ 世界页/开局弹窗/游玩页 `.opening-card` |
| GAP-005 | `fixed` | ⑥/①/③ | P0 | 通用 Trigger（事件与条件触发机制） | [GAP-005-generic-trigger.md](GAP-005-generic-trigger.md) | 已迁入 `DESIGN.md` §3.4/§5.2/§10.2/§10.4、`GLOSSARY.md` 与 `CODEINDEX.md`：`triggerExpr`/`triggers`/`triggerEffects` + 4 条只读 `R` 核心触发器 + `sys.json` v41 & `triggers.json` API + WS `uiEvents`/`ofair:ui-event` Toast + 世界页 DNF 编辑器与画布快捷入口 |
| GAP-006 | `fixed` | ③ | P1 | 新建世界包与包内核心设定编辑闭环缺失 | [GAP-006-worldpack-bootstrap-and-authoring.md](GAP-006-worldpack-bootstrap-and-authoring.md) | 已迁入 `DESIGN.md` §10.4 与 `CODEINDEX.md`：世界包新建空包/克隆/无保护删包、角色 CRUD 与 `tools`/`vars`/`vars.actions` 编辑、4 类包基线文件 `world-instance`/`effects`/`progression`/`incident` API 与世界页「核心设定」工作台 |
| GAP-007 | `fixed` | ⑥/① | P0 | 抽象持续效果原语（参数化模板、计时器、TAG 压制/可见性、调度影响与豁免/免疫） | [GAP-007-abstract-status-effects.md](GAP-007-abstract-status-effects.md) | 已迁入 `DESIGN.md` §3.4、`VARIABLES.md` 与 `CODEINDEX.md`：角色根 `statuses[]`（v40）+ `src/vars/statusEffects.ts` & `src/application/statusEffects.ts` + 正负对称池/`host_detags`/动态路由/`status_tick` 调度与豁免免疫 + 前端状态徽章条 |
| GAP-008 | `fixed` | ⑥/① | P0 | `action`/`skill`/`effect` 概念统一与动作多阶段独立检定管线 | [GAP-008-action-effects-branch-and-gm.md](GAP-008-action-effects-branch-and-gm.md) | 已迁入 `DESIGN.md` §5.3/§10.2、`GLOSSARY.md`、`VARIABLES.md` 与 `CODEINDEX.md`：`stages` 多阶段管线 + `varOps.ts` + TAG 过滤 `selectors` + `consumes_action_slot`/`requires_target` + 幂等通知 + GM `pkg.actions` + 动作面板升级 |
| GAP-009 | `fixed` | ⑥/① | P1 | 变量数值流重定向与阈值溢出原语（拦截 / 溢出转发） | [GAP-009-variable-value-routing.md](GAP-009-variable-value-routing.md) | 已迁入 `DESIGN.md` §3.4 与 `CODEINDEX.md`：`src/vars/routing.ts`（`intercept`/`overflow` + 静态/运行期防环）+ `varWrite` `generic` 通道统一拆解标准 `VarChange` + 动态路由扩展口 + 前端声明树/画布编辑器 UI |
| GAP-010 | `fixed` | ⑥/①/④ | P0 | 次级单位（真子集、群体衰减、升格正式角色、新提示词对象）与创角 GM | [GAP-010-secondary-units-and-char-creator.md](GAP-010-secondary-units-and-char-creator.md) | 已迁入 `DESIGN.md` 与 `GLOSSARY.md`：正式角色真子集 + 复数单体调用与衰减公式 + 平滑升格 + `secondary.decision`/`gm.create_character` + `POST /api/session/char-ops` + WebUI 全链路（v44） |
| GAP-011 | `fixed` | ⑥/①/③ | P0 | 统一绝对分钟时间真相（`world.time.clock`）与声明式多历法体系（`world.calendars[]`） | [GAP-011-custom-calendar-display.md](GAP-011-custom-calendar-display.md) | 已迁入 `DESIGN.md` §4.1/§5.2 与 `VARIABLES.md`：仅留 `world.time.clock`、`timeUnits`（360 天年 518400）、实例级 formula 持久化修复、废除后端 `clock` 组装源、前端直读 `world.calendars[]` + 多历法切换 |
| GAP-012 | `fixed` | ①/③/⑥ | P1 | 基于坐标的地图系统、背景图层与分级区域/地点 level | [GAP-012-coordinate-map-and-hierarchical-regions.md](GAP-012-coordinate-map-and-hierarchical-regions.md) | 已迁入 `DESIGN.md` §5.3/§10.4、`GLOSSARY.md` 与 `CODEINDEX.md`：`maps.json` + `maps/` 10MB 魔数校验底图 + 多级区域/`level` 继承 + `sys.json` v46 + `map_context` 迷雾注入 + 全套 API + 世界页画布编辑器与游玩页只读查看器 |
| GAP-013 | `fixed` | ⑥/①/③/⑤ | P0 | 全类型实例级独特 TAG（含角色/容器/数组/字典）与双侧无效 TAG 防护 | [GAP-013-instance-element-tags-and-hygiene.md](GAP-013-instance-element-tags-and-hygiene.md) | 已迁入 `DESIGN.md` §3.5 与 `VARIABLES.md`：全层级隐藏 `tags`/`detags` 槽 + 自顶向下合并剥离 + `.tags`/`.detags` 写通道与清洗 + `vars-tags` `element.children` |
| GAP-014 | `fixed` | ⑥/④/⑤ | P1 | 模板类型驱动的通用结构化实例生成 Activation（技能/物品/任务等）与基准参考范式 | [GAP-014-generalized-asset-generation-activations.md](GAP-014-generalized-asset-generation-activations.md) | 已迁入 `DESIGN.md` §3.2/§3.3a/§7.2/§10.5、`GLOSSARY.md` 与 `CODEINDEX.md`：泛化 `skill` / `skill.generate`（双读者投影 + 三源注入 + 递归 Schema 摘要与嵌套校验 + `with_action` 编译/`program` 落盘）+ GM `generate_ops` + `POST /api/session/generate-ops` |
| GAP-015 | `fixed` | ⑥/①/③/⑤ | P0 | TAG 体系正本清源：内容侧 `tags` / 对象侧 `has_tag` 解耦、1–20 级全知硬范围与双全知重构 | [GAP-015-tag-dual-side-bands-and-omniscience.md](GAP-015-tag-dual-side-bands-and-omniscience.md) | 已迁入 `DESIGN.md` §3.5 与 `GLOSSARY.md`：`tags`/`detags` vs `attachtags`/`removetags`/`has_tag`、`tag_object_list`/`tag_content_list`、1–20 级、可配感知层 `1..P`、叙事全知 0–19 与系统全知 20 独占 |
| GAP-016 | `open` | ⑥/①/③ | P1 | 纯程序驱动的机制化战斗舞台（零 LLM 遭遇战与战报回流） | [GAP-016-mechanical-combat-stage.md](GAP-016-mechanical-combat-stage.md) | 复用次级单位/多阶段动作/效果/路由 + 声明式纯程序策略 + `.play-stage` 舞台切换 + 战报回流叙事 |
| GAP-017 | `fixed` | ⑥/①/④ | P0 | 移除独立工作集旁路：言行心/通知归角色根 `workingset[]`、指令/突发归世界根 | [GAP-017-dissolve-working-set-into-var-roots.md](GAP-017-dissolve-working-set-into-var-roots.md) | 已迁入 `DESIGN.md` §4/§5/§6.1/§7.1、`GLOSSARY.md`、`VARIABLES.md` 与 `CODEINDEX.md`：删 `workingSet`/`workingSetProjection`/`invitations`，收口至 `characters.{cid}.workingset[]`/`pending_invitation` 与 `world.directives`/`world.incident`（v38） |
| GAP-018 | `fixed` | ④/⑥/③ | P0 | 占位符遍历序重构（按条目 / 按占位符）与自下而上排序（`sortBy`） | [GAP-018-placeholder-traversal-and-sorting.md](GAP-018-placeholder-traversal-and-sorting.md) | 已迁入 `DESIGN.md` §7.1 与 `CODEINDEX.md`：双遍历模式 `per-entry`/`per-placeholder` + 自下而上切片排序 `sortBy`（同轴多键 + TAG 防泄漏）+ 编辑器 UI |
| GAP-019 | `open` | ⑥/①/④ | P1 | 可选语义路由 Activation（轻量决策模型与功能小 GM 分派） | [GAP-019-semantic-router-and-specialized-gms.md](GAP-019-semantic-router-and-specialized-gms.md) | 可开关决策路由 + 声明式场景路由表 + 最高置信度达标分派小 GM + 独立小模型槽位 |
| GAP-021 | `fixed` | ⑥/①/③ | P0 | 行动能力池（`has_abilities`）、输出能力二次纯与过滤与返回侧硬校验 | [GAP-021-outbound-ability-pool-and-validation.md](GAP-021-outbound-ability-pool-and-validation.md) | 已迁入 `DESIGN.md` §3.5/§5.2/§9 与 `GLOSSARY.md`：`abilities.json` 注册表 + `ability_list`/`has_abilities`/`ban` + 动作 `required_abilities` TAG 后纯与过滤 + 返回侧硬校验/NPC 重试 + `play-input` 纯消费 |
| GAP-022 | `fixed` | ⑥/①/④ | P1 | 统一骰子入口收口、结构化超链接（`ref`）与条目条件激活（`active_when` / 非数值分段从动） | [GAP-022-unified-dice-refs-and-conditional-activation.md](GAP-022-unified-dice-refs-and-conditional-activation.md) | 已迁入 `DESIGN.md` §3.4 与 `CODEINDEX.md`：`022a`（统一 `rollDice` / 公式扩展 / `string`·`boolean` 从动）+ `022b`（`src/vars/{refs,activeWhen}.ts`、`ref` 稳定路径/Overlay/TAG 隔离展开/`dedupeRef`/只读插值、`active_when` 全系统联动与前端适配）全部落地 |
| GAP-023 | `fixed` | ⑥/①/⑤/③ | P0 | 系统变量末端级路径契约（取消系统容器封锁）与「系统必备 / 作者必须启用」双层口径正本清源 | [GAP-023-system-terminal-path-contract-and-presence-clarity.md](GAP-023-system-terminal-path-contract-and-presence-clarity.md) | 已迁入 `DESIGN.md` §3.4/§4.2/§10.4 与 `VARIABLES.md`：递归深合并锁死系统末端、开放沿途分叉、移出 `gender`/`age`/`personality`/`location.level`、画布系统末端常显只读、拆清双层存在性口径 |
| GAP-024 | `fixed` | ③/① | P2 | 主舞台掷骰溯源角标、文本实体悬浮介绍卡与内联图标渲染 | [GAP-024-stage-roll-badges-entity-tooltips-and-inline-icons.md](GAP-024-stage-roll-badges-entity-tooltips-and-inline-icons.md) | 已迁入 `DESIGN.md` §3.4/§10.1/§10.2、`GLOSSARY.md` 与 `CODEINDEX.md`：`rollDice` 零侵入只读追踪旁路（`result.rolls`）+ `createHoverCard` + `stage-enrich-model.js` TAG 安全实体高亮/悬浮卡/内联图标（零 LLM 标记）+ 顶栏「词条」开关 |

> 附：作者手册典范案例储备见 [NOTE-author-handbook-cases.md](NOTE-author-handbook-cases.md)。

---

## 6. ROADMAP 观察项证据（只记录，不预做）

1. **邀请系统两段式重构**（“建立会话”与“邀请进入会话”解耦）：*待 C2 实测观察*
2. **层间 token 预算分配**：*待 C2 多角色长会话实测观察*
3. **快照 JSON → 自然语言渲染器**：*待 C1/C2 提示词与游玩实测观察*
4. **多组交替事件对 GM 判断的影响**：*待 C2 实测观察*
5. **GM 正文滑窗连续判定细粒度**：*待 C2 实测观察*
