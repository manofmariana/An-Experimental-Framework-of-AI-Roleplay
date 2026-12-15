# GAP-008｜`action`/`skill`/`effect` 概念统一与动作多阶段独立检定管线

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — StarFall 力量体系与 baitan 类型图审视）
- **涉及文件**：
  - `src/truth/actionsStore.ts`、`src/truth/actionCatalog.ts`
  - `src/application/actionEffects.ts`、`src/application/actorEffects.ts`、`src/application/gmEffects.ts`
  - `src/types.ts`、`src/scheduler/derive.ts`
  - `web/views/actions-panel-model.js`、`web/views/actions-panel.js`

## 我原本想做什么

理顺 `action`、`skill`、`item`、`effect` 四者的正交工具关系（消除 `action.effects` 与状态 `effect` 的命名与概念割裂），并让创作者能通过一套**多阶段独立检定管线（Stage Pipeline）**工具自由编排复杂动作：
1. **多阶段独立通过检定**：同一动作内可在不同阶段各自挂载独立检定——例如阶段 1 无条件扣除消耗/负荷；阶段 2 过命中检定（失败直接中止后续阶段）；阶段 3 结算基础伤害；阶段 4 再独立过一次目标豁免检定，通过则向目标施加「点燃」等 `effect` 实例（失败仅跳过该效果、不影响已结算的伤害）；
2. **施加/移除真实 `effect` 实例**：动作可直接向目标或自身挂上/清除由 `GAP-007` 定义的持续效果实例（并携带实例级 `tags`，自动走目标 TAG 免疫）；
3. **直接唤醒 GM & 对接通用技能生成**：叙事型动作可在指定阶段或末尾声明 `triggerGm` 直接唤醒 GM；自创术式/战技则对接 `GAP-014`（主 GM 叙事验证并下达规格 → 通用 `skill.generate` 生成合规技能与动作入库）。

## 卡在哪

1. **`effect` 概念分裂**：在现行 `baitan` 类型体系中，角色/技能上的 `effect` 是状态/词条，而 `action` 里的 `effects` 只是 `{path, op, expr}` 瞬时数字算子，两者完全割裂，动作根本无法施加真正的 `effect`。
2. **落账算子被锁死在 `number` 末端**：`src/truth/actionsStore.ts` 中 `ACTION_EFFECT_OPS` 只有 `=` / `+=` / `-=`，且路径终点强制必须是 `number` 末端。
3. **扁平无阶段、无多检定分支**：现行 `formulas` 按序求值后无条件执行全部 `effects`，既无法表达“命中检定失败就中止”，也无法表达“命中造成伤害后，附加 debuff 再单独过一次豁免检定”。
4. **动作定义无法声明唤醒 GM**：`ActionDefinitionSchema` 为严格 8 键，缺少 `triggerGm` 能力；叙事型动作只能祈祷玩家/NPC 手动多挂一个 `gm_request`。

## 创作者工具化思路（已讨论收敛）

1. **四者正交工具分工**：
   - **`effect`**（`GAP-007`）：附着在目标上的状态/词条实例（被动静态修正 / 持续周期效果 / 计时器控制 / TAG 压制 / 数值流路由，自带内容侧 `tags`）；
   - **`action`**：主动执行的**多阶段管线**（避免再把瞬时算子字段命名为 `effects` 造成混淆）；
   - **`skill` / `item`**：同构的能力与物品载体，各自可携带**被动 `effects`** 与 0~N 个**主动 `actions`**。
2. **动作多阶段独立检定管线（`stages`）与扩展操作集**：
   - **目标与数据条目选择器（默认过行动者 TAG 过滤）**：除既有角色目标 `{target}`（CID）外，动作支持声明**数据条目选择器**（按条件从变量数组/字典筛选非角色实例，如待提交任务 `world.quests[*]`、世界信仰表 `world.beliefs[*]`、背包消耗品、商店商品，绑定为 `{selected}`）；枚举候选集时**默认先经过当前行动者 `has_tag` 认知过滤**，玩家前端动作面板与 NPC 决策包走同一套同构选择通道，且返回侧 `planActorDecision` 须复核所选条目在合法可见候选内；
   - **行动槽消耗开关**：动作支持可选字段 `consumes_action_slot: boolean`（默认 `true`），允许切换信仰、穿脱装备等轻量非战斗交互设为 `false`，不被每回合仅限一次的 `action_used` 卡死；
   - 每个阶段采用统一极简结构：
     - `gate`（可选通过检定）：任意骰子/公式条件表达式（可读 `inputs`、选中数据条目与前序阶段中间结果）；
     - `ops`（通过后执行操作集）：
       - 数值变更（走 `GAP-009` 拦截/溢出路由）；
       - 非数值末端赋值（`string` / `boolean` 等，如推进状态位）；
       - 结构化数组/字典元素的**拷贝搬运、追加与移除**（如将预置奖励 `item` 搬入角色背包、将世界目录条目拷贝进容量 `1..N` 的 `evict-oldest` 滑动数组、扣除提交物或消耗品）；提供 **`preserve_tags: boolean`（默认 `false`）** 防止把源目录的筛选用实例 TAG（如 `西部信仰@1`）错误带进角色已持有槽位，拷贝后交由目标位置的 `vars-tags.json` 接管；
       - 施加/移除 `effect`（走 `GAP-007` 免疫与实例级 `tags`）；
       - 按条件或固定唤醒 GM（`triggerGm`，例如仅当任务含叙事性奖励时唤醒 GM）；
       - 阶段通知与幂等通知条目写入（如“奖励已发放”，防止 GM 重复发放）；
     - `onFail`（未通过时可选分支）：替代操作/失败提示 + `stop` 开关（`true` 中止后续阶段；`false` 仅跳过本阶段继续后续）。
3. **GM 直接调用确定性动作**：
   - 扩展 `AdjudicationPackageSchema`，允许 GM 在裁决复杂剧情（如完成含叙事判定的复杂任务）时，直接声明激活指定的确定性动作（如标准发奖动作），避免让 GM 手抄物品 JSON 或二次绕道 Trigger。
4. **降低创作门槛（联动 `GAP-014`）**：
   - 配套基准动作示例、动作型表与强度参照表，并与泛化后的通用实例生成 Activation 联动，避免作者或主 GM 每次手搓复杂多阶段动作。
   - *注：玩家与 NPC 的动作入口已通过 `world.actions` TAG 过滤实现同源同构（固定系统标记如 `contact`/`wake`/`leave` 仍为硬编码双路径，作者自定义交互一律通过动作 + TAG 解锁保持玩家/NPC 严格同构）。*

## 临时绕法

目前只能把所有法术效果简化为单一无条件数值增减，其余叙事后果与状态附着全部写进 `description` 祈祷玩家记得同时勾选 `gm_request` 并靠 GM 临场自由发挥。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：全面移除动作旧 `effects` 与顶层 `formulas`，落地严格 7 必填键 + 5 可选键的 `stages` 多阶段独立检定管线（`vars`/`gate`/`ops`/`on_fail`）；新增 `src/truth/varOps.ts` 共享结构化操作（`stripInstanceTags`/`copyVarElement`/`removeVarElement`/`mutateContentTags`/`setScalarIdempotent`）；落地 `selectors` TAG 过滤数据条目选择器（玩家/NPC/执行期同源 `resolveActionSelectorCandidates`）、`consumes_action_slot`/`requires_target` 开关、`removeStatusEffect`、幂等通知 `workingset_item.action_notice_keys`、GM 确定性调用 `AdjudicationPackage.actions` 以及前端动作面板完整适配。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §5.3、§10.2；同步更新 `docs/GLOSSARY.md`、`docs/CODEINDEX.md`、`docs/VARIABLES.md`。
- **关联提交**：`5bd94d3`（PR #2 后端内核与示例包/测试迁移）、`944ab22`（PR #4 前端动作面板适配）。
