# GAP-025｜通用前端事件事务化重构升级系统、前端受控 AI 生成与双生命周期挂载

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ④ 提示词与占位符表达力）
- **严重度**：P1
- **发现阶段**：阶段 3（Starfall 建包演进与升级/商店/任务板架构收敛讨论）
- **涉及文件**：
  - `src/vars/uiEvents.ts`、`src/vars/triggers.ts`、`src/vars/playerOverrides.ts`、`src/vars/systemChar.ts`
  - `src/scheduler/derive.ts`、`src/truth/sysStore.ts`、`src/types.ts`
  - `src/agents/skill.ts`、`src/application/instanceGenerateEffects.ts`、`src/application/triggerEffects.ts`、`src/application/actorEffects.ts`、`src/application/activationContexts.ts`、`src/application/gameSession.ts`、`src/application/sessionCoordinator.ts`
  - `src/server/http/routes/activeSession.ts`、`src/server/ws-protocol.ts`、`src/server/ws-controller.ts`、`src/server/display.ts`
  - `web/views/ui-event-host.js`、`web/views/ui-event-host-model.js`、`web/pages/play.js`
  - 拟拆除/迁移的旧升级专线：`src/vars/progression.ts`、`src/application/upgradeEffects.ts`、`src/application/upgradeFlow.ts`、`src/application/skillValidation.ts`、`web/views/upgrade-panel.js`、`web/views/skill-dialogue.js`、`data/assets/baitan/prompts/character.upgrade.prompt.json`

## 我原本想做什么

借助已落地的统一世界包 `ui/` 事件与对称 `pending_ui_events` 机制，把原本硬编码的升级专线彻底收敛为通用前端事件事务，并同步沉淀出面向商店、任务栏、锻造台、抽卡等通用交互系统的底座能力：

1. **升级专线改通用线**：经验/境界/属性点/技能树等规则完全交由世界包 `vars-template.json` + `triggers.json` + `ui/` 自定义，拆除重型硬编码升级专线及步内阻塞挂起状态机；
2. **主动与被动触发统一入口**：无论是结算后被动触发（如击杀敌人获经验达标），还是角色在常规回合主动发起（主动升级、逛商店、查看任务板），全部走「工作集通用标记数组 → Trigger 检测 → 激活 `ui_event`」同一条通道，不再为新业务硬编码专用 `Marker`；
3. **写盘独立与无时序断层**：前端事件的写盘与触发它的那一轮角色行为完全独立（例如角色攻击击杀敌人获经验 → 攻击步提交 → 紧接着在下一个人行动前立刻升级）；
4. **前端事件内受控调用 AI**：在 `ui/` 界面交互过程中，按世界包声明的白名单受控调用框架结构化生成能力（如升级抽技能候选、刷新商店货架、生成任务布告栏委托）；
5. **双生命周期事件形态**：区分「强制即时独占（如升级）」与「持续挂载直到完成（如商店/任务板）」，让无需立即打断主循环的业务支持多人先在主循环自由查看、商讨再做决策；
6. **玩家 / NPC / 未来联机 100% 同构**：同一套事件状态、生成白名单、多轮交互与落盘校验，彻底避免为 NPC 写异构快捷分支。

## 卡在哪

1. **升级系统仍是全栈 2000+ 行重型专线**：
   - `progression.json` / `src/vars/progression.ts` / `upgradeEffects.ts` / `upgradeFlow.ts` / `skillValidation.ts` / `upgrade-panel.js` / `skill-dialogue.js` / 4 条专用 WS 命令与 `character.upgrade` 提示词深度绑定固定 RPG 加点 + 技能三选一模式，表达力受限且维护成本极高；
   - `display.skillChoice` 在一次行动步执行中途用内存 Promise 挂起后端管线，是全框架最脆弱的交互状态机。
2. **前端 `ui/` 事件尚无受控 AI 生成通道**：
   - 后端已有模板类型驱动的通用生成引擎（`SkillActivation.generateInstances` + `instanceGenerateEffects.ts`），但现有 `POST /api/session/generate-ops` 属于“生成即写盘 + 立刻提交 revision”，缺少**零副作用纯预览生成**接口、`ui/events.json` 声明式生成白名单与 `ofair:ui:generate` 协议桥接。
3. **缺少主动触发的通用工作集标记通道**：
   - 目前角色决策 `markers` 仍是封闭硬编码枚举（如 `upgrade`），没有供作者自定义的通用字符串标记数组写入 `workingset` 供 `triggers.json` 统一检测，导致主动升级、打开商店、打开任务板等行为无法复用 Trigger 唯一入口。
4. **缺少双生命周期事件形态（强制即时独占 vs 持续挂载直到完成）**：
   - 现有 `pending_ui_events` 仅支持“排队到目标角色下次常规回合再处理”（`on_turn`）：
     - 对**升级**类业务：缺乏触发后立即插队锁定目标角色、不推进时钟、阻止其他常规操作、允许多轮交互的**独占业务子阶段**，也缺乏 NPC/未来远程玩家处理时对观察者显示的“角色/玩家正在处理 XX”等待态广播；
     - 对**商店 / 任务板**类业务：不适合触发后强制暂停立刻决策，需要生成后作为**持续挂载事件**留在前端常驻面板与角色/NPC 占位符中，让同地多个玩家和 NPC 在主循环内共同查看、讨论，直到完成提交或被条件撤回。
5. **多轮事务与 NPC 同构执行闭环缺失**：
   - `ofair:ui:submit` 目前提交即关闭事件，不支持 `done: false` 续留多轮（如连升多级逐级落盘、商店连续购买/刷新）；
   - NPC 侧尚无通用的多轮 `ui_event` 执行器来统一处理 `call_generator` / `submit` / `dismiss` 与预算上限兜底。

## 核心架构方案（已对齐的设计口径）

### 1. 统一主动/被动触发：工作集通用字符串标记数组 + Trigger

- 在角色常规决策输出与 `workingset` 条目中引入**通用意图标记字符串数组**（例如 `intent_flags` / `event_tags: string[]`，具体字段名于实施前定标），替代逐业务硬编码的 `UpgradeMarker` 等专用标记；
- **主动触发**：玩家或 NPC 在常规回合正常表达台词/动作，同时输出意图标记（如 `"upgrade"` / `"open_shop"` / `"open_quest_board"`）写入工作集；`triggers.json` 统一检测该字符串数组是否包含对应标记（结合地点、资源、冷却等常规条件）并激活对应的 `ui_event`；
- **被动触发**：结算后（如攻击击杀获经验、GM 裁决发奖励）`triggers.json` 检测状态条件达标，激活同一套 `ui_event`；
- **写盘独立**：触发事件的行动步本身独立提交落盘；随后前端事件的变量写入走独立提交（独立 revision 与可逆 `VarChange[]`），天然支持击杀当轮结束后、下一人行动前立刻升级，回溯粒度清晰。

### 2. 双生命周期前端事件形态（强制即时独占 vs 持续挂载）

在 `ui_event` 声明与触发契约中区分两种核心事务模式（兼容现有 `on_turn` 常规回合挂载）：

| 维度 | 模式 A：强制即时独占（`blocking / immediate`，典型：升级） | 模式 B：持续挂载直到完成（`persistent / mounted`，典型：商店 / 任务板） |
|---|---|---|
| **调度行为** | 触发步提交后，`deriveNext()` 在推进时钟与下一角色/长 timer 之前**立即插队**派生独占子阶段 `{ type: "ui_event", cid, pendingEvent }`（与 `pendingInvitation` 同级机制）；期间锁定目标角色禁止其他常规操作 | **不暂停主循环、不强制立刻决策**；事件进入持久挂载表，前端以可反复展开/折叠的常驻入口或挂载面板呈现，同时通过占位符持续注入可见角色/NPC 的上下文 |
| **多人协作与写盘** | 多人同时触发 = **多条独立事件、各自独立写盘**（绝不合并为单个大事件）；单机按确定性顺序逐个执行，未来联机可并行处理，全员清空后恢复时钟 | 货架/任务列表一经生成，同地/符合 TAG 作用域的多个玩家与 NPC 均可在**常规主循环**中同时查看并自由商讨、砍价、分配任务；决定后各自提交购买/接取（靠 `baseRevision` 乐观锁保护共享货架/任务），直至显式完成或触发条件（如离开地点）自动卸载 |
| **多轮与刷新** | 独占子阶段内支持多轮 `ofair:ui:generate` 与分轮 `submit({ vars, done: false })`，直到 `done: true` / `dismiss` 才释放锁（原生支撑连升多级、刷新技能池） | 挂载期间随时可按配额 `generate` 刷新、分次 `submit({ done: false })` 购买多件物品或接取多个任务，直到完成条件满足或手动关闭 |
| **观察者与联机同构** | NPC 或未来联机远程玩家处理时，主界面统一显示转圈等待态弹窗/横幅：**「{角色/玩家名} 正在处理 {事件标题}」**（含轮次、生成阶段与中止操作） | 所有可见玩家共享同一份持久化世界状态与挂载面板，联机时天然同步 |

> **严格架构边界**：严禁在 `ui_event` 内部另造“小对话引擎”。凡涉及多人自由叙事、讨论、偷听、记忆沉淀与 GM 裁决的场景（如一群人围着货架讨价还价、讨论谁接委托、以及后续基于 DNF TAG 重做的远程通讯与专门舞台），一律保留在 **Ofair 主循环 + DNF TAG** 内运行；前端事件只承担「结构化事务落盘」与「持久化面板/占位符挂载」。

### 3. 前端事件受控 AI 生成原语（`ofair:ui:generate`）

- **纯预览生成（Dry-run）**：将现有 `GameSession.runGenerateOp` 拆分为「纯生成 + 校验（零副作用、不推 revision）」与「落盘」两段，新增 `POST /api/session/ui-event/generate`；复用 `SkillActivation.generateInstances` 与 `instanceGenerateEffects.ts` 的 `summarizeTypeSchema` / `resolveGenerateTarget` / `validateGeneratedInstances`；
- **第一期边界**：严格限定为**基于 `vars-template.json` 自定义类型的结构化实例预览生成**（可选附带 `action`），不开放无约束裸自由文本 LLM 代理；
- **白名单与防失控治理**：
  - `ui/events.json` 中显式声明 `generators` 白名单（限定 `type_name`、`target_path`、`maxCount`、`withAction`、`autoRun`、`maxCalls`、可选 `npcMaxCalls`）；前端仅能按声明 ID 调用并传入有限 `spec` / `excludeNames`；
  - 读者上下文严格走目标角色视角的 TAG 过滤投影（不泄露全知真相）；
  - 宿主强制单事件串行互斥（复用 `SessionCoordinator.isBusy`）、单次打开调用次数上限、顶栏统一显示“AI 生成中… + 停止”取消按钮，且所有调用统一记入 `llm-recent/` 与 `cache-stats.jsonl`；
  - 最终 `ofair:ui:submit` 落盘时对提交数据（含 `self.actions` 等主动动作）执行二次权威校验（`normalizeInstance` + `ActionDefinitionSchema` 编译与作用域唯一性），防止前端篡改导致真相损坏。

### 4. 玩家 / NPC / 联机完全同构的多轮协议

- **协议扩展**：
  - `iframe ↔ host` 新增 `ofair:ui:generate` / `ofair:ui:generate-result`；
  - `ofair:ui:submit` 新增可选 `done?: boolean`（默认 `true`；`false` 表示本轮落盘后继续保持事件活跃）与可选 `summary?: string`（简要事务摘要，便于后续 GM 裁决与正文自然衔接叙事）；
- **NPC 同构执行**：
  - 强制独占模式下，由通用 `uiEventNpcFlow` 多轮执行器驱动 NPC 输出 `call_generator` / `submit({ vars, done, summary })` / `dismiss`，带硬上限 `maxRounds` 与 `npcMaxCalls` 兜底；
  - 持续挂载模式下，挂载事件的当前数据与可选操作通过占位符持续注入给可见 NPC，NPC 在常规回合的 `character.decision` 中即可参与讨论或经 `ui_event_responses` 提交决策；
  - 无论哪种模式，最终变量落盘全部共用 `applyControlledUiEventVarPatch` 与 `allowedPaths` 白名单。

### 5. 推荐分期路径（先建通用线，再拆旧专线）

1. **阶段 A（纯增量通用底座，零破坏）**：落地工作集通用标记数组、`immediate` 独占子阶段与 `persistent` 持续挂载双模式、`ofair:ui:generate` 纯预览生成与白名单治理、`done: false` 多轮提交、`summary` 回流、NPC 通用多轮执行器以及“角色正在处理 XX”等待态 UI；优先在 `Starfall` 的升级、商店、任务板场景验证手感；
2. **阶段 B（旧升级专线迁移与拆除）**：提供数据驱动的标准 `ui/level_up/` 参考件完成示例世界包迁移，随后彻底移除 `progression.json`、`UpgradeMarker`、`upgradeEffects.ts`、`upgradeFlow.ts`、`skillValidation.ts`、`display.skillChoice` 步内挂起、4 条专用 WS 命令及 `upgrade-panel.js` / `skill-dialogue.js`，完成架构瘦身。

## 待实施前定标的细节

1. **工作集标记数组契约**：具体字段名、是否允许世界包在 `abilities.json` 或 `ui/events.json` 预声明合法标记清单、以及在 Trigger 消费后是否按步自动作用域隔离（只读当前步最新 `workingset` 条目，避免旧步标记重复触发）。
2. **持续挂载事件的可见域与卸载策略**：持续挂载事件如何声明可见范围（单角色 / 同地全部角色 / 指定 TAG 过滤集合），以及卸载条件如何同时支持「显式完成关闭」与「Trigger `while_true` / 离开地点自动撤回」。
3. **NPC 独占 UI-Event 的提示词归属**：将现存 `character.upgrade.prompt.json` 原地泛化为通用 `character.ui_event.prompt.json`（保留 8 份提示词矩阵、作者可完全定制），还是改为框架内置协议外壳直接包裹 `ui/events.json` 中的 `npc.prompt`（提示词矩阵收敛为 7 份）。
4. **旧升级专线的退场节奏**：阶段 A 验证完成后立即在阶段 B 彻底移除旧 `progression.json` 体系，还是短期内保留并存过渡一个版本。

## 临时绕法

- 升级暂只能继续使用旧 `progression.json` 硬编码专线；
- 商店/任务栏暂无法在前端 `ui/` 界面中受控按需调用 AI 生成候选，也无法使用持久挂载形态供多人共同浏览并在主循环讨论后再决策，只能由 GM 裁决时用 `generate_ops` 预写入世界树并依赖普通状态栏或文本叙述手动交互。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - **Batch A（通用 UI-Event 双生命周期、工作集标记、受控预览生成与同构 NPC 多轮执行，`SAVE_SCHEMA_VERSION = 49`）**：
    1. `src/vars/triggerExpr.ts`：新增内建 `floor`/`ceil`/`round`/`abs`/`min`/`max`/`if`（惰性）/`contains`/`last`，并支持函数调用结果后缀成员/下标访问（如 `last(c.workingset).ui_markers`）。
    2. `src/vars/systemChar.ts`、`src/types.ts`、`src/truth/charactersStore.ts`、`src/application/actorEffects.ts`：`workingset_item` 新增可选仅程序末端 `ui_markers: string_list`（`CHARACTER_FIELD_POLICY["workingset.ui_markers"]`），`DecisionPackage` 新增可选 `ui_markers?: string[]`。
    3. `src/vars/uiEvents.ts`、`src/vars/triggers.ts`、`src/resources/worldRepository.ts`、`src/application/triggerEffects.ts`、`src/application/activationContexts.ts`：支持 `mode`（`"on_turn" | "immediate" | "persistent"`）、`scope`（`"actor" | "location" | "global"`）、`lifecycle: "while_true"` 下降沿撤回、`generators: Record<string, UiEventGeneratorConfig>` 白名单与 `UiEventNpcConfig.maxRounds`（`1..20`）；`PendingUiEvent` 扩展可选 `mode`/`scope`/`locationName`/`generateCalls`（非 `actor` 持续挂载事件可省略 `targetCid`）。
    4. `src/scheduler/derive.ts`、`src/application/gameSession.ts`：新增 `PendingImmediateUiEvent`、`selectImmediateUiEvent`（存活 → 玩家优先 → `initiative` 降序 → `targetCid` 升序 → `id` 升序）、`NextCommand.ui_event` 与 `DerivedPhase` 的 `"await_ui_event_player" | "await_ui_event_npc"`（紧跟 `prose` 后、先于 `encounter_tick`/`status_tick`/`selectFront`）。
    5. `src/application/instanceGenerateEffects.ts`、`src/application/sessionCoordinator.ts`、`src/server/http/routes/activeSession.ts`：新增 `POST /api/session/ui-event/generate` 干跑预览生成（`previewGeneratedItems`，零 live 副作用，支持克隆副本 `previewVars`、`generators` 白名单、`maxCalls`/`npcMaxCalls` 配额与 `AbortSignal` 中止）；`POST /api/session/ui-event/submit` 支持 `done: false` 多轮独立提交、`summary` 追加 `"world"` 事件与 `actions` 严格编译/作用域唯一校验；`GET /api/session/ui-event/context` 返回 `{ revision, world, player, pendingEvents, activeImmediate, mountedEvents, uiBusy, ... }`。
    6. `src/application/uiEventNpcFlow.ts`、`src/agents/character.ts`、`src/display.ts`、`src/server/display.ts`、`src/server/ws-protocol.ts`：新增 `CharacterActivation.handleUiEvent`（`NpcUiEventActionSchema`）、`executeNpcUiEventFlow` 同构多轮执行器（`autoRun`、逐轮 TAG 切片、干跑重试、`maxRounds` 硬上限）与 `ui_event_busy` WS 进度广播。
    7. `web/views/ui-event-host{,-model}.js`、`web/session-store.js`、`web/protocol.js`、`web/views/play-status-model.js`、`web/pages/play.js`、`web/style.css`：支持 `ofair:ui:generate` / `ofair:ui:generate-result` / `ofair:ui:context`、串行生成锁与「AI 生成中… + 停止」栏、`done: false` 多轮、`persistent` 挂载筹码栏（`openMountedEvent` 关闭不 `dismiss`）及观察者忙碌卡（`.play-ui-busy-card`）。
  - **Batch B（完整拆除旧 `progression` / `upgrade` 专线与 `baitan` 迁移）**：
    - 经用户定标：彻底移除 `progression.json`，经验曲线、等级推进、发点与属性换算全部交由 `triggers.json` 纯变量数学函数与前端 `ui/` 事件自主实现（提示词矩阵收敛为 7 份）。
    - 删除 `src/vars/progression.ts`、`src/application/upgradeEffects.ts`、`src/application/upgradeFlow.ts`、`src/application/skillValidation.ts`、`web/views/upgrade-panel.js`、`web/views/skill-dialogue.js`、`data/assets/baitan/progression.json`、`data/assets/baitan/prompts/character.upgrade.prompt.json`。
    - 移除 `UPGRADE_TAG`/`BONUS_TAG`、`upgradable`/`has_bonus`、`"upgrade"` 输出通道、`"character.upgrade"` 模板、`sys.progression`、`varWrite` 发点/经验结算钩子、`upgrade_generate`/`upgrade_choose`/`upgrade_apply`/`skill_choice` WS 命令、`GET/PUT /api/worlds/:setId/progression`、`GET /api/progression`、`ActorInjectionProjection.upgrade` 与世界核心设置 `progression.json` 卡片（收敛为 `world.json`/`effects.json`/`incident.json` 3 类）。
    - 保留 `level: { current, upgraded }` 与 `bonus` 为普通自由数值系统字段（`incident` 错位度仍读 `level.current`）。
    - 将 `data/assets/baitan/` 迁移至 `triggers.json`（`baitan_exp_level_up` 分段经验函数 + `baitan_level_up_ui` `immediate` 事件）+ `ui/events.json`（`level_up` 含 `generators.skill_choices` 与 `npc` 配置）+ `ui/level_up/{index.html,app.js,style.css}`（前端点数换算与 `1d8` HP 掷骰 + AI 技能预览 + 多级 `done: false`/`true`）。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md`、`docs/design/vars-and-rules.md`（§2）、`docs/design/scheduler-and-lifecycle.md`（§4/§8）、`docs/design/truth-and-runtime.md`（§1.2/§1.3/§1.4/§2）、`docs/design/frontend.md`（§2.3/§2.4/§4.3.7）、`docs/design/activations-and-prompts.md`（§1.1/§1.4/§3.1）、`docs/design/tags-and-abilities.md`（§1.4/§2.1/§2.4）；并同步 `docs/CODEINDEX.md`/`docs/codeindex/*.md`、`docs/GLOSSARY.md`、`docs/AUTHOR_GUIDE.md`、`docs/author/*.md` 与 ADR `0021`/`0022`（标注 Superseded by GAP-025）。
- **关联提交**：分支 `feat/gap-025-ui-event-transactions`（`SAVE_SCHEMA_VERSION = 49`）
