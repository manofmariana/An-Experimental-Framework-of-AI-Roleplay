# GAP-020｜统一角色注入参考面（Player / NPC 同源过滤投影接口，消除前端重复判定）

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失）
- **严重度**：**P0（最高优先级 · 架构底座）**
- **发现阶段**：阶段 1（模拟 — 玩家/NPC 同构与黑箱零耦合参考面核查）
- **涉及文件**：
  - `src/application/activationContexts.ts`、`src/application/statusbarProjection.ts`、`src/application/actorEffects.ts`
  - `src/server/ws-protocol.ts`、`src/server/http/routes/actions.ts`、`src/server/http/routes/activeSession.ts`
  - `web/views/play-input.js`、`web/views/actions-panel.js`、`web/views/actions-panel-model.js`、`web/pages/play.js`

## 架构不变量要求

玩家与 NPC 必须共享**同一套注入接口与返回接口**作为参考面：
- 以该参考面为界，**参考面之前（真相层、调度、TAG 过滤、能力与候选投影）**与**参考面之后（黑箱内部实现：玩家侧 = 前端展示与按钮翻译；NPC 侧 = 提示词渲染与 LLM 输出）**完全零耦合；
- 返回侧目前已经达标（`DecisionPackageSchema` + `planActorDecision` 单源同构）；
- **注入侧必须补齐同等级别的单源同构与黑箱隔离**——只要符合注入与返回的标准格式，无论黑箱内部是人工界面、LLM、规则 AI 还是外接客户端，系统都能零改代码正常运行。

## 卡在哪（源码核查事实）

1. **前端重复实现后端业务逻辑**：
   - `web/views/play-input.js:225–241` 直接遍历未过滤的全量 `state.characters`，手写 `wakeCandidatesOf(state)` 重算“同地 / `timer` 后台 / 无频道 / 非同组”；
   - `web/views/play-input.js:16–26` 直接读原始 `state.characters` 判断 `leave`（`channel !== null`）可见性、筛选 `tools` 与 `contact`/`confirm` 的 `publicCids` 扩员候选。
2. **玩家端注入数据割裂为多条旁路**：
   - 动作走 `GET /api/actions`（唯一复用了后端 `readActionScope` 同源判定的通道）；
   - 升级走 `GET /api/progression`；
   - 状态栏走 `WS snapshot + denied[]`；
   - 邀请应答走 `pipeline.pendingInvitation`。
3. **直接安全与演进风险**：
   - 后续引入「死亡（`GAP-002`）」「隐身/内容侧屏蔽（`GAP-013`/`GAP-015`）」「Trigger 动态解锁动作（`GAP-005`）」时，前端直接扫全量未过滤 `state.characters` 会造成玩家下拉框直接泄露隐身或已死亡角色，且每次改规则都要前后端双处同步。

## 创作者/框架工具化改造思路

1. **收口单一「角色注入投影接口（Actor Injection Projection）」**：
   - 后端按**100% 纯变量驱动（`GAP-005` + `GAP-017` `pending_invitation`）→ TAG 认知过滤（`has_tag`）→ 行动能力二次纯与过滤（`has_abilities`，`GAP-021`）**的统一管线，为任意角色（无论 `isPlayer` 为 `true` 或 `false`）产出同一份标准投影：
     - 该角色过滤后的可见状态与事件视图（含 `GAP-022` 超链接按同读者 TAG 展开）；
     - 可用输出通道（`dialogue` / `action` / `inner` 及各系统标记的开启/封锁态，联动 `GAP-021`）；
     - 可用动作目录（含 `active_when` 条件激活与数据条目选择器候选——`selectors` 枚举候选集默认同源过 `actor.has_tag` 认知过滤，并与返回侧 `planActorDecision` 复核一致，对接 `GAP-008` / `GAP-022`）；
     - 全部可用系统标记及各自合法候选集（`wake` 候选、`contact` 可用工具与目标及 `publicCids` 候选、`leave` 可用性、`upgrade` 可用性与目标列表、待答邀请视图）。
2. **双黑箱纯消费**：
   - **NPC 黑箱**：消费该统一投影 → 占位符渲染 → 提示词 → LLM → 输出 `DecisionPackage`；
   - **玩家黑箱**：前端直接消费同一份投影（拟真视图）→ 渲染展示与按钮/下拉候选 → 将点击与输入翻译为 `DecisionPackage`；**彻底移除 `web/views/play-input.js` 内所有手写的 `wakeCandidatesOf`、扩员候选与可见性重算代码**。
3. **作为阶段 2 最高优先底座先行落地**：
   - 先立住注入/返回双参考面，后续 `GAP-002`（死亡）、`GAP-005`（Trigger 解锁动作）、`GAP-008`（数据条目选择器）、`GAP-010`（次级单位）、`GAP-013/015`（隐身与双侧 TAG）只需在参考面之前改动一次，玩家与 NPC 自动同时生效。

## 临时绕法

无（目前只能靠代码注释“与后端同口径”人工双端同步维护）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：新增 `src/application/actorProjection.ts`（`buildActorInjectionProjection` / `buildPlayerActorProjection`）作为 Player / NPC 统一注入参考面，下沉 `eligibleGuestCids` 至 `scheduleEffects.ts`；NPC 侧 `activationContexts.ts` 六个角色源与玩家侧 `SessionSnapshotData` / `TransitionChanges` 下行 `actorView`、HTTP `/api/progression` 与 `/api/actions` 全部单源消费；前端 `web/session-store.js`、`web/views/play-input.js`、`web/views/actions-panel-model.js`、`web/views/actions-panel.js`、`web/pages/play.js` 切换为纯消费 `state.actorView`，彻底删除 `wakeCandidatesOf` / `worldClockOf` / `publicMemberCandidatesOf` / `playerToolsOf` / `playerChannelOf` / `characterChoices` 及异步动作/进度轮询竞态链路，并补齐单测与源码契约回归断言。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §9「运行时架构 — 统一角色注入参考面与双黑箱隔离」（同步更新 `docs/CODEINDEX.md`）
- **关联提交**：Wave 0 工作区提交（待统一 commit）
