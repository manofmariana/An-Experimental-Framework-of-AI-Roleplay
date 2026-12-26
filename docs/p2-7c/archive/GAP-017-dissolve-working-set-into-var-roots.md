# GAP-017｜移除独立工作集旁路：言行心/通知归角色根、指令/突发归世界根

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ④ 提示词与占位符表达力）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — 言行心内容侧 TAG 与隐身/心灵交流/思维探知推演）
- **涉及文件**：
  - `src/truth/workingSet.ts`、`src/application/workingSetProjection.ts`（目标移除/收口）
  - `src/vars/systemChar.ts`、`src/vars/systemWorld.ts`、`src/truth/sysStore.ts`
  - `src/application/actorEffects.ts`、`src/application/actionEffects.ts`、`src/application/gmEffects.ts`、`src/application/activationContexts.ts`
  - `src/compile/placeholders.ts`、`src/compile/render.ts`

## 我原本想做什么

把原本游离在变量树之外的「工作集（`workingSet`）」与 `speechEntryTagsOf` 硬编码临时 TAG 组装机制彻底收口进统一变量树：
- 角色本轮未清算的**言（`dialogue`）/ 行（`action`）/ 心（`inner`）**及动作/标记通知归入**角色根**；
- 玩家的元层指令（上帝指令 / 写作指令）与世界级突发素材归入**世界根**；
- 言行心作为角色根系统变量，直接在模板级挂好默认内容侧 `tags`（如发言 `aud@L1`、行为 `vis@L1`、内心 `ide@L1`，并天然继承角色根模板附加的 `cid@1`），使隐身、失声、心灵交流、思维探知/防护、远程频道过滤全部经通用 Trigger（`GAP-005`）与统一 TAG 过滤器完成，不再存在平行旁路。

## 卡在哪

1. **双通道割裂**：现行 `workingSet` 独立存于 `sys.json`，言行不落角色树，过滤前由 `src/truth/workingSet.ts` 中的 `speechEntryTagsOf` 硬编码拼装临时 TAG；结果针对角色根的持续效果与 Trigger（如隐身屏蔽 `vis`、心灵交流替换 `aud` 为 `psi`）无法直接作用于角色言行。
2. **内心（`inner`）游离于 TAG 过滤之外**：无法实现思维探知（持有 `ide` 读他人内心）与思维防护（`pide` 阻断基础读心）等常见 RPG 机制。
3. **跨角色顺序还原需占位符支持排序**：将言行心按角色归入各 `characters.{cid}` 后，无判定连聊会产生同一角色多条未清算发言以及跨角色交错发言（`A1 → B1 → A2 → B2`），占位符引擎目前尚无“对多对象遍历结果按字段（如 `seq`）排序”的通用能力。

## 创作者工具化思路

1. **彻底移除独立 `workingSet` 旁路并收口 `InvitationProjection`**：
   - **归角色根**：角色树下统一建立系统父节点 `workingset[]`（每条与 `seq` 并列存放 `dialogue` / `action` / `inner` / `leave` / `contact` / `action_notice` 等末端，各带模板默认内容侧 `tags` 并继承角色根 `cid@1`；有值则写对应文案，无则留空）；GM 清算转写进 `events` 后清空；
   - **待答邀请归角色根**：原内存派生 `InvitationProjection` 一并收口为角色根系统字段 `pending_invitation`（`{ channel, from_cid, methods }`，无则 `null`），使 `confirm` 与其余 6 个系统标记 100% 统一为纯变量驱动（消除最后一个非变量旁路，服务 `GAP-005` 与 `GAP-020`）；
   - **归世界根**：玩家元层指令（`god` / `writing`，挂系统全知频段）与世界级未裁决突发素材归世界根；
   - **回溯零旁路**：所有增删全部走标准 `VarChange`，不再需要 `workingSetProjection.ts` 从 `archive` 反推重建工作集。
2. **删除 `speechEntryTagsOf` 硬编码临时拼装**：
   - 常规同地/远程频道隔离由模板默认内容侧 `tags` + 远程联系 Trigger（`GAP-005`）统一派发；
   - 隐身、沉默、心灵交流、思维探知/防护全走同一套内容侧 `tags` 增删/替换/屏蔽，零特殊分支。
3. **联动占位符按占位符遍历 + 自下而上排序（`GAP-018`）**：
   - 占位符采用「按占位符遍历」+ `sorted by number: characters[*].workingset[*].seq`，依次融合输出同条 `workingset` 下的 `dialogue` / `action` / `leave` 等条目段，严格还原跨角色交错时间顺序。

## 临时绕法

无（现行 `workingSet` 与 `speechEntryTagsOf` 为硬编码内置链路）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - 彻底移除 `src/truth/workingSet.ts`、`src/application/workingSetProjection.ts`、`src/scheduler/invitations.ts` 与 `test/workingSetProjection.test.ts`；`SAVE_SCHEMA_VERSION` 升至 `38`，`sys.json` `PipelineSchema` 移除 `working_set`。
  - 角色根（`src/vars/systemChar.ts` / `src/truth/charactersStore.ts`）新增系统数组 `workingset[]`（`workingset_item`：`seq` 剥离 `cid@1`，非空可选末端 `dialogue`/`action`/`inner`/`leave`/`contact`/`gm_request`/`action_notice` 自带内容侧 TAG，全走 `VarChange`）与系统容器 `pending_invitation`（`kind`/`contact_seq`/`inviter`/`tool`/`mode`/`public_cids`/`pre_wake_timer`/`armed`，全走 `VarChange`）。
  - 世界根（`src/vars/systemWorld.ts` / `src/truth/worldStore.ts`）新增系统容器 `directives.{god, writing}`（常挂 `{系统全知, 20}` 第四面墙）与 `incident.{text, target_cids}`（`text` 挂目标组 `cid@1`），全走 `VarChange`。
  - 调度器 `src/scheduler/derive.ts` 新增纯函数 `selectPendingInvitation(front, chars, clock)` 直接从角色根派生待答邀请；`rollbackTo` 与 `editResult` 彻底移除重建旁路，统一随 `revertVarChanges` 倒序精确还原。
  - `src/compile/placeholders.ts` / `render.ts`：`ASSEMBLED_SOURCES` 移除 `working_set`/`god_directive`/`writing_directive`（剩余 16 源）；条目段新增 `skipIfEmpty` 开关；`activationContexts.ts` 对 `workingset` 跳过后台 `fappear@19` 并对同非零组同先攻他人执行读视图批隔离。
  - 示例包 `data/assets/baitan/`（`placeholders.json` 与 3 份提示词模板）全量切换为基于 `characters[*].workingset[*]`（`per-placeholder` + `sortBy: seq`）、`world.directives.*`、`world.incident.text` 的声明式占位符；前端 `status-model.js` 与 `placeholder-editor.js` 同步收敛系统保留键与 `skipIfEmpty` 控件。
  - 重新生成 `docs/VARIABLES.md`，全量验证 2267/2267 通过。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3 / §4 / §5 / §6.1 / §7.1、`docs/GLOSSARY.md`（Working Set / Directive）、`docs/CODEINDEX.md` 与 `docs/VARIABLES.md`。
- **关联提交**：工作区未提交（Wave 2B 完成）
