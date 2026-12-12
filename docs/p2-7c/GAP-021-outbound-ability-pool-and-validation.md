# GAP-021｜行动能力池（`has_abilities`）、输出能力二次纯与过滤与返回侧硬校验

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ③ 作者工具）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — 沉默/禁魔/定身/双控与角色输出能力解耦讨论）
- **涉及文件**：
  - `src/types.ts`（放宽 `DecisionPackageSchema` 沉默+定身仅剩 `inner` 约束）
  - `src/vars/template.ts`、`src/vars/derived.ts`、`src/vars/systemChar.ts`（`ability_list` 类型、`union` 对称差集 `ban`）
  - `src/truth/actionCatalog.ts`、`src/truth/actionsStore.ts`
  - `src/application/activationContexts.ts`、`src/application/actorEffects.ts`
  - `web/views/play-input.js`、`web/views/actions-panel-model.js`、`web/pages/world.js`

## 我原本想做什么

用一套与入向感知 TAG 严格对称的**出向行动能力池（`ability`）**机制，零硬编码表达「沉默」「禁魔」「定身」「束缚」「绝罚」「昏迷」等各类限制效果：
- 角色被沉默时自动禁用发言（`dialogue`）、语音联络与需要出声吟诵的法术动作，而高阶「默发」法术因不依赖 `voice` 仍可释放；
- 角色被禁魔时自动禁用所有需要 `arcane`/`magic` 能力的法术动作，而不影响普通物理攻击与对话；
- 角色同时被沉默 + 定身（丧失 `voice` 与 `body`）时，仍允许输出内心独白（`inner`），不会被决策包契约卡死；
- 绝不用冲突的“禁用 Trigger”或手改从动池打补丁，且注入侧与返回侧强制一致（防 LLM 靠对话历史惯性硬吐已被禁用的发言或法术）。

## 卡在哪

1. **缺乏出向能力模型**：现行 TAG 体系负责入向“谁能看见什么”，但没有对称的出向“角色能做出什么行为/输出什么通道”能力池；若硬塞进普通 TAG 或用多条禁用 Trigger 实现，极易引发条件打架与语义污染。
2. **输出通道写死且与能力池脱节**：`dialogue` / `action` / `inner` 及系统标记写死在代码与前端，无法由世界包声明各输出通道依赖哪些能力。
3. **返回侧缺硬校验且 `DecisionPackageSchema` 过严**：
   - 仅靠注入侧删去提示词/按钮，LLM 仍常因上下文惯性输出被沉默的 `dialogue` 或被禁魔的 `action`；
   - `src/types.ts:320` 现行 `DecisionPackageSchema` 硬性要求 `dialogue` 与 `action` 至少填其一，导致“沉默 + 定身”同时生效时角色即使有 `inner` 也无法合法提交决策包。

## 创作者工具化思路（已讨论收敛）

1. **全局能力注册表（世界包级，如 `abilities.json`）**：
   - 世界包自由定义全体行动能力集合（如 Starfall 的 `voice` / `body` / `move` / `mind` / `arcane` / `divine` / `device`），并支持一等类型 `ability_list`（带注册表校验与专用芯片 UI）。
2. **角色对称双池 + `union` 负向差集（保持从动只读）**：
   - 角色根、装备槽、技能与持续状态均可声明 `attachabilities`（正向赋予）与 `removeabilities`（负向剥夺，与对象侧 `attachtags`/`removetags` 严格对称）；
   - 角色根从动池 `has_abilities = (⋃ attachabilities) \ (⋃ removeabilities)`——与 `has_tag = (⋃ attachtags ∪ sys) \ (⋃ removetags)` 完全同构；
   - 临时沉默/禁魔/定身通过持续状态（`GAP-007`）携带 `removeabilities` 实现，永久残缺通过角色根 `removeabilities` 实现；多重限制叠加时唯有全部解除才精确恢复，永不直接改写从动结果。
3. **输出能力变量化与「TAG 后二次纯与过滤」**：
   - 核心输出通道（`dialogue` / `action` / `inner`、各系统标记）与动作定义（`action.required_abilities`）统一声明 `{ id, description, required_abilities: ability_list }`；
   - 在统一角色注入参考面（`GAP-020`）中，**先走 TAG 过滤，再对 `required_abilities` 执行纯与（`∀ a ∈ required_abilities: a ∈ actor.has_abilities`）二次过滤**；过滤结果直接驱动玩家前端置灰/隐藏与 NPC 提示词开放列表。
4. **返回侧硬校验与 `DecisionPackageSchema` 放宽**：
   - `planActorDecision`（返回侧参考面）对角色提交的 `dialogue` / `action` / `inner` / 系统标记 / 自定义动作执行与注入侧完全同源的能力校验；违反时拒绝并反馈明确错误（NPC 触发结构化纠错重试，玩家侧由 UI 同步拦截）；
   - 放宽 `src/types.ts` 的 `DecisionPackageSchema`：当角色因能力剥夺同时禁用 `dialogue` 与 `action` 时，允许仅提交 `inner`（甚至三者全禁但仍处于可调度态时允许提交空决策跳过，或由 `lock_action` 直接在调度侧挂起）。

## 临时绕法

无（现行既无 `ability_list` / `union.ban`，也无返回侧能力硬校验，且 `DecisionPackageSchema` 在代码层强制要求 `dialogue` 或 `action` 非空）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - 新增纯逻辑模块 `src/vars/abilities.ts`（世界包可选 `abilities.json` → 档内 `sys.abilitiesRegistry`，`SAVE_SCHEMA_VERSION = 37`，同步 `GET/PUT /api/world/abilities` 与 `packDiff`）；
  - `VALUE_TYPES` 新增 `ability_list`，`union` 支持 `ability_list` 对称双池 `has_abilities = (⋃ attachabilities) \ (⋃ removeabilities \ ⋃ ban)` 与显式 `{ ban }` 负向项，`varWrite` 实现 `admin` 严格校验 / `generic` 静默清洗；
  - 动作定义支持可选第 9 键 `required_abilities`，`readActionScope` 实现公共动作 TAG 后二次纯与过滤与私有动作能力过滤，`executeActionMarker` 执行期硬拒；
  - `ActorInjectionProjection` 增 `abilities` 分区并与 `contact`/`leave`/`wake`/`upgrade` 同源联动，新增 `available_outputs` 组装源；`DecisionPackageSchema` 放宽为纯结构契约，由 `validateDecisionAbilities` 统一实施通道能力硬校验与动态最低完整性判据（沉默+定身放行仅 `inner`、全禁放行 `{}`、`action` 标记由自身 `required_abilities` 独立门控），NPC 接入 `CharacterActivation.decide` 语义校验触发结构化纠错重试；
  - 前端 `play-input.js` 纯消费 `actorView.abilities` 置灰受限通道与标记并动态放行提交，`play-stream.js` 兼容空/仅 `inner` 决策卡，声明/画布/状态树/状态栏/占位符全链路支持 `ability_list` 与 `union.ban`。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4、§3.5、§5.2、§9、`docs/GLOSSARY.md`、`docs/VARIABLES.md`、`docs/CODEINDEX.md`
- **关联提交**：工作树待提交（Wave 1E）
