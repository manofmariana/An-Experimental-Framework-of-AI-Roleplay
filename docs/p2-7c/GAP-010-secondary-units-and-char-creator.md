# GAP-010｜次级单位（真子集、群体衰减、升格正式角色、新提示词对象）与创角 GM

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ④ 提示词与占位符表达力）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — StarFall 生态与遭遇讨论）
- **涉及文件**：
  - `src/types.ts`、`src/vars/template.ts`、`src/vars/systemChar.ts`
  - `src/truth/charactersStore.ts`、`src/truth/promptsStore.ts`、`src/truth/actionsStore.ts`、`src/truth/actionCatalog.ts`
  - `src/scheduler/derive.ts`、`src/scheduler/simulator.ts`
  - `src/agents/`（新增次级单位与创角 GM activation）
  - `src/application/activationContexts.ts`、`src/application/actorEffects.ts`、`src/application/gmEffects.ts`、`src/application/gameSession.ts`
  - `web/pages/prompts.js`、`web/pages/world.js`、`web/views/status-panel.js`、`web/views/actions-panel-model.js`

## 我原本想做什么

在探索、战斗与日常场景中合理承载大量非主角级实体（哥布林、野狼、史莱姆、雇佣兵杂兵、临时召唤物等），既能作为动作目标参与伤害/状态/死亡结算，又不会像正式角色那样携带沉重变量结构或逐个消耗高昂 LLM 开销；并且当叙事发展到某只次级单位变得重要（如驯服的狼成为队友，甚至化形）时，可以平滑升格为正式角色。

## 卡在哪

1. **角色模型一刀切**：现行框架只有单一重型 `characters` 对象——每个实体必须拥有完整角色变量树（装备槽、人设、记忆、联络工具等）并触发独立角色 LLM Activation，无法低成本承载杂兵或野怪群体。
2. **缺少群体单位（复数聚合与衰减）**：遇到一群哥布林/史莱姆时，要么建 N 个实体烧 N 倍 token，要么退化为 GM 纯口述导致无法走动作面板与数值结算；且复数单位需要可配置的非线性叠加衰减（如 1 只 1.0×、2 只 1.8×），防止线性叠加破坏平衡。
3. **缺少从次级单位到正式角色的升格与创角通道**：没有定义次级单位作为正式角色变量树“真子集”的结构契约，也没有专门的创角 GM 通道按需生成次级单位或将次级单位补齐字段升格为正式角色。
4. **提示词矩阵封闭于既有对象**：现行 `PROMPT_MATRIX` 无次级单位对象与创角功能位，作者无法为次级单位定制精简的决策提示词。

## 创作者工具化思路（已讨论收敛）

1. **次级单位 = 正式角色变量树的严格真子集**：
   - 最小化次级单位变量结构（仅保留必要调度/位置/生命态 + 简化数值属性 + 简单动作/技能/效果，直接以数值取代装备槽等复杂槽位，避免“史莱姆长头手脚槽”的荒谬）。
   - **平滑升格（Promote）**：因为是真子集，次级单位转正为正式角色时只需保留现有全部子集数据并补齐缺失字段即可无缝晋升。
2. **可选复数群体 + 衰减叠加**：
   - 支持单只，也支持复数（`count > 1`）作为同一实体行动——**多个单位只调用一次大模型**，数值计算时按作者可配的衰减曲线/公式叠加（如 1→1.0、2→1.8…），减员时同步重算。
3. **全新对象轴与作者自定提示词模板**：
   - 在对象×功能提示词矩阵中引入次级单位对象，其可执行行为与决策格式由作者通过模板自由定义。
4. **将「创角 GM」提上日程**：
   - 引入受控的创角 GM 功能（对应提示词矩阵新功能位），负责按叙事需要生成次级单位实例、创建新正式角色或执行次级单位升格补齐。

## 临时绕法

目前只能把遭遇野怪全部退化为 GM 文本口述（完全脱离动作/效果/状态栏系统），或硬建极少量完整 NPC 充数。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：完成次级单位真子集契约（`unit_tier` / `unit_count` / `swarm_multiplier`、`secondary: true` 标记与顶层 `swarm_scale` 离散查表/公式衰减）、`CharactersStore` 实体级可逆 `VarChange`、提示词矩阵 `secondary.decision` & `gm.create_character`、`agentPresets.secondary` 槽位（未指定跟随 `character`）、`charCreateEffects` 与 `GameSession.executeCharOp`（Batch 1，v44）；完成 `actorProjection` 目标候选元数据透传、`SessionCoordinator.executeCharOp` 与 `POST /api/session/char-ops` HTTP 端点、配置页五模块预设分配、提示词页次级/建角标签、变量画布 `secondary` 开关与 `swarm_scale` 弹窗、角色页 `unit_tier`/`unit_count` 表单、游玩页状态栏次级/数量微标与动作面板尾注，以及单元/集成测试（Batch 2）。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md`（§3.4 次级单位与创角 GM / `schema_version = 44`、§5.2/§5.3 提示词矩阵、§10.4 WebUI 工作台支持、§10.5 五模块模型分配）与 `docs/GLOSSARY.md`（Secondary Unit / Swarm Scale / Char Creator GM）。
- **关联提交**：Batch 1 见 `62241eb`；Batch 2 待 Leader 审核提交。
