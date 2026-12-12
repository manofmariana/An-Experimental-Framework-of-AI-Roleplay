# GAP-002｜缺乏角色与主控死亡机制

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟）
- **涉及文件**：
  - `src/vars/systemChar.ts`
  - `src/scheduler/derive.ts`、`src/scheduler/simulator.ts`、`src/scheduler/invitations.ts`
  - `src/application/actorEffects.ts`、`src/application/gmEffects.ts`、`src/application/actionEffects.ts`、`src/application/contactEffects.ts`、`src/application/activationContexts.ts`
  - `src/truth/charactersStore.ts`
  - `web/views/actions-panel-model.js`、`web/views/status-model.js`、`web/views/status-panel.js`、`web/pages/play.js`

## 我原本想做什么

在类 DND 叙事游玩中，当 NPC 或主控玩家阵亡时，角色应当明确进入「死亡」状态：不再参与正常行动调度、不能被唤醒或远程联系入组、不作为常规活着的目标参与交互，同时保留其尸体/遗物/历史事件真相供其他角色感知与叙事；若主控死亡，玩家应有明确的游玩态出口（如观战、回溯或结局）；若发生复活或回溯，状态应能干净逆转。

## 卡在哪

1. **无框架级生命状态字段**：`src/vars/systemChar.ts` 的框架系统字段中没有存活/死亡状态位。
2. **不能用 `timer = null` 代替死亡**：在现行调度语义中，`timer = null` 表示“后台休眠/未调度”，存在多处冲突：
   - 后台休眠角色仍可被同地角色通过 `wake` 唤醒，或被远程 `contact` 邀请入组；
   - 动作目标候选（`actions-panel-model` / `actionEffects`）仍会将同地休眠角色视为常规对象；
   - 若所有角色（含玩家）都为 `timer = null`，调度器会落入 `deadlock` 强制再次弹出玩家输入，导致“死人继续行动”。
3. **缺少与数值/GM 结算的衔接与前端表现**：战斗或剧情致死时没有标准化的死亡落账通道，状态栏与角色卡也无死亡态语义展示。

## 创作者工具化思路

- **与休眠解耦的框架生命状态**：在角色系统字段提供可审计、可回溯的生命状态（如存活/死亡，或可扩展的生命周期状态枚举），与 `timer = null` 严格分离。
- **确定性调度与交互收口**：死亡角色自动清出当前组与频道、永不被调度弹出、拒绝 `wake` 与 `contact` 邀请、动作系统支持声明动作是否仅对存活/死亡目标可用。
- **与自定义数值解耦的触发接口**：框架不写死“HP 字段名”，允许由 GM 裁决写入、动作效果写入或世界包声明条件触发死亡，并保留完整回溯可逆性（支持复活与回滚）。
- **主控死亡游玩态出口**：主控进入死亡态时，游玩页给出明确状态提示与可选操作（回溯到死亡前、继续旁观/推进世界或结束本局）。

## 临时绕法

无干净绕法；仅靠提示词提醒 GM 和角色“某人已死”属于软约束，既容易被 `wake`/`contact` 或调度死锁打破，也违背“时序与状态是程序问题，不是提示词问题”的核心哲学。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - `src/vars/systemChar.ts` / `src/truth/charactersStore.ts` / `src/truth/saveSchema.ts`：新增角色根必填自由布尔系统末端 `alive`（默认 `true`，`SAVE_SCHEMA_VERSION = 39`），与 `timer = null` 休眠严格分离；GM deltas、动作与管理直编均可改写致死或复活，全走标准 `VarChange` 支持回溯。
  - `src/application/scheduleEffects.ts`：`reconcileDeadCharacters(truth)` 统一处理死亡进入后的幂等确定性清理（频道解散、调度/在场/待答邀请清零与清除指向死者的他人待答邀请），接入 GM 裁决、动作执行、突发步与管理直编全写路径，保留尸体/物品/变量/事件真相。
  - `src/scheduler/simulator.ts` / `src/scheduler/derive.ts` / `src/application/gameSession.ts`：`nextDue`/`reconcileGroups`/`selectFront`/`selectPendingInvitation`/`expectedGmDurationCids` 排除死亡角色；主控阵亡且无存活可用角色时进入终态相位 `player_dead`（`playerAlive = false`），若有存活 NPC 仍持有 timer 则可旁观推进；拒绝主控阵亡后的玩家决策输入。
  - `src/application/actorProjection.ts` / `contactEffects.ts` / `actorEffects.ts` / `src/truth/actionsStore.ts` / `actionEffects.ts`：禁 `wake`/`contact` 死亡目标与死者自身决策；动作定义新增可选键 `target_alive?: "alive" | "dead" | "any"`（缺省 `"alive"`）并前后端三态校验/过滤。
  - 前端 `play-status-model.js`、`play.js`、`actions-panel-model.js`、`actions-panel.js`、`status-model.js`、`status-panel.js`、`style.css`：新增主控阵亡横幅与 `.play-dead-bar` 出口条（回溯上一步、继续旁观、返回会话列表）、动作目标生死过滤、状态栏角色卡 `.is-dead` 弱化态与「已死亡」微标。
  - 重新生成 `docs/VARIABLES.md`，新增 `test/deathLifecycle.test.ts` 与前后端单测，全量 2284/2284 通过。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3 / §4.9 / §5、`docs/CODEINDEX.md` 与 `docs/VARIABLES.md`。
- **关联提交**：工作区未提交（Wave 2C 完成）
