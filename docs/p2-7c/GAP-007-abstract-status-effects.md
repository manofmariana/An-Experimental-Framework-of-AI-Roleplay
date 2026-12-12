# GAP-007｜抽象持续效果原语（参数化模板、计时器、TAG 压制/可见性、调度影响与豁免/免疫）

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — StarFall 力量体系讨论）
- **涉及文件**：
  - `src/vars/effects.ts`、`src/vars/systemChar.ts`、`src/vars/derived.ts`
  - `src/tags/evaluate.ts`（TAG 临时压制 / suppress 语义）
  - `src/scheduler/derive.ts`、`src/scheduler/simulator.ts`（效果对 `timer` / 行动封锁的影响）
  - `src/truth/charactersStore.ts`、`src/truth/varWrite.ts`
  - `src/application/actorEffects.ts`、`src/application/gmEffects.ts`、`src/application/scheduleEffects.ts`
  - `web/views/status-model.js`、`web/views/status-panel.js`

## 我原本想做什么

让世界包作者能用一套**通用、无业务硬编码**的效果原语，自由构建燃烧、中毒、流血、缓回、致盲、失聪、沉睡、晕厥、祝福、护盾等任意 RPG 持续状态，并让这些效果天然接入 Ofair 的三大支柱（变量树、DES 时间轴调度、TAG 认知隔离），且全程可审计、可回溯。

## 卡在哪

1. **无抽象效果蓝图与角色生效实例**：现行 `effects.json` 只是静态文本正则词条扫描器（供 `scan`/`get_buffs`），角色身上没有带生命周期的持续效果实例，也没有周期结算机制（如每回合按绝对值/百分比/公式改变量）。
2. **无效果计时器**：无法声明效果持续多久（绝对时间分钟或行动轮次/周期）并在到期时确定性自动清理。
3. **TAG 池只能加、不能压制**：现行角色 `tags` 池是纯正向并集，无法实现「致盲（临时剥夺 `vis`）」「失聪（临时剥夺 `aud`）」等结束即恢复的负向感知控制。
4. **效果无法作用于调度与行动封锁**：无法在效果层声明“推迟 `timer` N 分钟（晕厥/僵直）”或“持续封锁主动行动直至到期/被打断（沉睡/石化）”。
5. **无伴随效果定义的豁免、减免与 TAG 免疫**：无法在效果自身声明“过哪项属性/骰子豁免检定”或“持有某免疫 TAG（如防火斗篷附加的免疫燃烧 TAG）则无法挂上”。
6. **效果与物品实例缺少显式内容侧可见性 `tags` 规范**：例如「点燃」效果实例本身应可挂 `{vis@1}` 让同地可见观察者自然看到；物品/效果同时需要区分“附加给持有者的 `attachtags`（决定能力/免疫）”与“自身被观察到的内容侧 `tags`（决定谁能看穿它）”。

## 创作者工具化思路（已讨论收敛）

1. **参数化抽象效果模板（不硬编码业务名）**：
   - 预定义的是**效果行为模式**（如周期性改变目标变量、临时挂载 TAG、临时压制 TAG、推迟/封锁调度、声明数值拦截/溢出等），变化量支持绝对值、百分比与引用外部变量的公式。
   - 「燃烧」「中毒」「流血」等皆为同一抽象模式的不同参数实例化，落入角色变量树受统一回溯与直编管理。
2. **伴随效果定义的豁免与 TAG 免疫**：
   - 效果定义自身携带可选的**免疫 TAG 声明**（目标持有则直接拦截施加）与**豁免/减免判定**（引用目标/施法者变量与骰子公式，如 DND 感知/魅力豁免）。
3. **对称「正向并集 − 负向差集」压制模型（绝不直接修改从动变量）**：
   - 保持所有从动变量（`has_tag`、`has_abilities`、数值派生项）严格只读不可直写，给 `union` 算子增加对称的负向差集通道（命名与 `GAP-013`/`GAP-015`/`GAP-021` 严格一致）：
     - 对象侧 TAG 池：`has_tag = (⋃ attachtags ∪ sys项) \ (⋃ removetags)`（致盲挂 `removetags: ["vis"]`、失聪挂 `removetags: ["aud"]`）；
     - 行动能力池：`has_abilities = (⋃ attachabilities) \ (⋃ removeabilities)`（沉默挂 `removeabilities: ["voice"]`、禁魔挂 `removeabilities: ["arcane"]`，联动 `GAP-021`）；
     - 内容侧移除：`effective_content_tags = (模板附加 ∪ 实例隐藏 tags) \ (⋃ detags)`（隐身通过持续状态向宿主角色根注入 `detags: [{name: "vis", level: 1}]`，与背包容器 `detags` 共享同一底层算子）。
   - 多重同类效果叠加时（如 3 轮锁喉 + 5 轮静默领域），唯有全部携带对应 `removetags`/`removeabilities`/`detags` 的持续状态到期/移除后能力才精确恢复，期间穿脱装备互不干扰、回溯零漂移；数值修正同样通过状态实例上的 `modifiers` 被 `get_buffs` 统一重算（支持减值、百分比与独立乘区 `* 0` 归零），永不直接覆写从动结果。
   - **与 `GAP-022` 结构化 `ref` 联动**：持续状态实例可轻量指向来源处的完整状态定义（如 `world.status_defs.burn`），实例自身仅保存 `remaining` / `stacks` / `source_cid` 等差异项。
4. **计时器与调度交互（统一晕厥 / 冻结 / 沉睡 / 休眠 / 蓄力读条）**：
   - **持续形态多样化**：支持 `fixed`（按绝对时间分钟或行动轮次倒计时结束）与 `indefinite`（无限期持续直至被外部唤醒/打断/解除，例如被冰封、休眠中的远古角色以制造叙事张力）；
   - **周期唤醒/解除检定（可选）**：允许声明每隔固定时间/轮次自动执行一次检定公式（如属性+骰子豁免），通过即提前解除效果；
   - **到期结果多样化**：到期时不限于单纯清除，可声明为 `resume_actor`（解除封锁、角色恢复/重新行动，适用于晕厥/解控）、`trigger_gm`（到期直接激活 GM 结算，适用于蓄力大招/仪式完成）或触发一段预设效果/动作（与 `GAP-005` 通用 Trigger 打通 `on_apply` / `on_turn` / `on_tick` / `on_expire` 生命周期钩子）；
   - 支持一次性延后 `timer` 与持续封锁主动行动（可被 Trigger 如受伤害提前打断）。
5. **效果与物品实例自身的内容侧可见性 `tags`**：
   - 效果实例与物品条目统一支持挂载内容侧可见性 `tags`（`{name, level}`），实现“机械生效（`attachtags`）与认知可见性（内容侧 `tags`）”的完全解耦（典型案例见 `NOTE-author-handbook-cases.md`）。

## 临时绕法

无（现行框架既无周期结算/计时器，也无 TAG 压制与豁免/免疫拦截，全靠提示词软提醒会导致状态漂移与认知穿帮）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. 系统类型与存档版本（`SAVE_SCHEMA_VERSION = 40`）：`src/vars/systemChar.ts` 新增系统类型 `status_effect` 与角色根必填自由可写系统数组 `statuses[]`（支持 `ref`、`active_when`、隐藏槽 `tags`/`detags` 与参数化计时/周期效果/豁免/免疫/正负池/`host_detags`/`modifiers`/`routes`/`block_action`/`delay_timer`/`on_expire`），同步 `charactersStore.ts` / `character.ts`。
  2. 纯逻辑底座：`src/vars/statusEffects.ts` 实现状态读取（展开 `ref` 与 `active_when`）、动态数值路由采集、宿主 `host_detags` 采集、行动封锁判定、下次事件时刻派生与豁免/周期公式求值；`derived.ts` 自动在 `unionTerms` 汇总生效状态的 `attachtags`/`removetags`/`attachabilities`/`removeabilities` 并允许 `string_list` 接入 `scan`/`get_buffs`；`tree.ts` 经 `mergeAttachMounts` 注入宿主 `host_detags`（20 级硬保护）；`varWrite.ts` 自动并入动态 `routes`。
  3. 调度与生命周期：`src/scheduler/{simulator,derive}.ts` 接入 `actionBlocked`、`nextStatusEventAt`、`nextStatusDue` 与 `status_tick`（`phase = "await_status"`）；新建 `src/application/statusEffects.ts` 实现 `applyStatusEffect`、`settleTimeStatuses`、`settleTurnStatuses`，接入 `scheduleEffects`/`actorEffects`/`gmEffects`/`gameSession`/`actorProjection` 并全走标准 `VarChange` 保证完整回溯与死亡收口（尸体保留状态但不触发 tick/恢复）。
  4. 前端呈现：`web/views/{status-model,status-panel,play-status-model,actions-panel-model}.js` 与 `web/style.css` 新增角色持续状态徽章条（拟真 `denied` 遮蔽防泄漏）及 `await_status` 兼容。
  5. 双层测试：新增 `test/statusEffectsUnit.test.ts`（`unit`）与 `test/statusEffects.test.ts`（`application`）及前端状态栏单测。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4（抽象持续效果原语与 `schema_version = 40`），同步 `docs/CODEINDEX.md`、`docs/VARIABLES.md` 与 `docs/p2-7c/README.md`。
- **关联提交**：工作区待提交（Wave 3A 全量门禁 `npm test` 通过）
