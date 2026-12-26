# GAP-022｜统一骰子入口收口、结构化超链接（`ref`）与条目条件激活（`active_when` / 非数值分段从动）

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ④ 提示词与占位符表达力）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟 — 动态自持骰子、状态单一真相与多阶可成长技能讨论）
- **涉及文件**：
  - `src/shared/dice.ts`（新建或下沉统一 `rollDice`）、`src/ports.ts`、`src/shared/formula.ts`
  - `src/application/actorEffects.ts`（收口直调裸 `DicePort` 的漏网处）
  - `src/vars/template.ts`、`src/vars/tree.ts`、`src/vars/derived.ts`、`src/truth/varWrite.ts`
  - `src/compile/placeholders.ts`、`src/compile/render.ts`
  - `src/truth/actionCatalog.ts`、`src/application/actionEffects.ts`

## 我原本想做什么

通过三项高度正交、零业务硬编码的通用变量与公式原语，解决复杂 RPG 世界包中的三类高频建模痛点：
1. **角色分用途动态骰子**：作者不愿在每个技能里硬编码 `1d20` / `2d6`，而是把骰子做成纯数值变量（例如角色 `dice.attack = 2` 配世界统一面数 `world.dice_faces.attack = 6`，或结构化 `{ counts: number, faces: number }` 各自可从动成长），并在公式中通过统一投掷入口直接调用（不采用易注入出错的 `"2d6+1"` 字符串宏拼公式）；
2. **复杂实体单一真相与多处调用（超链接 `ref`）**：持续状态、公共技能图鉴、标准武器库、世界任务等大对象只在来源处完整存一份，角色身上只挂轻量指针 + 少量实例差异字段（如 `remaining` / `stacks` / `proficiency`），占位符在组装后的渲染阶段按需展开并严守 TAG 过滤；
3. **创建即定好各阶效果的可成长技能（及装备套装/条件天赋）**：技能分「入门 / 小成 / 熟练 / 大成」且每阶受熟练度与主角修为多重条件制约，不仅数值分段跳变，还逐阶解锁全新被动词条、TAG、行动能力、新招式或动作阶段；修为跌落时自动可逆休眠，无需为每个技能手写一堆互咬 Trigger。

## 卡在哪

1. **统一骰子函数尚未 100% 收口且公式不支持动态参数掷骰**：
   - `src/ports.ts:37-48` 已建好 `rollDice(port, face, dice = 1, times = 1, keep = "high")`，但 `src/application/actorEffects.ts:415,425,458` 仍直调裸 `DicePort(20)`；
   - `src/shared/formula.ts:334-341` 自行手写 `for` 循环求值 `NdM`，且词法要求 `N`/`M` 必须是整数字面量，未暴露 `roll(face, dice?, times?, keep?)` 供公式直接传变量参数。
2. **变量树缺乏结构化指针 `ref`**：每挂一个持续状态或学会一个公共技能都只能深拷贝整坨大 JSON，既膨胀存档、又无法在源头修改后热联动，且注入多目标同状态时大量重复消耗 token。
3. **公式不支持分段选择与非数值从动，变量条目无条件激活门控**：
   - `formula.ts` 已支持 `floor`/`ceil`/`round` 与 `== != < <= > >= && || !`，但缺少 `if(cond, a, b)` / `match` 离散分段映射，且 `string` / `boolean` 末端不能声明从动公式（无法从动算出阶位名 `"入门".."大成"` 或伤势文案）；
   - 变量树数组元素/字典条目没有声明式 `active_when` 门槛，无法把“未解锁的后续阶位效果/套装词条/濒死天赋”安静预埋在对象中按条件自动开关。

## 创作者工具化思路（已讨论收敛）

1. **统一 `rollDice` 100% 收口 + 公式一等函数 `roll(...)`**：
   - 将纯函数 `rollDice(port, face, dice, times, keep)` 下沉至 `src/shared/dice.ts`（`src/ports.ts` 原样 re-export），把 `src/application/actorEffects.ts` 与 `src/shared/formula.ts` 全部收口到同一实现；
   - 在 `src/shared/formula.ts` 开放 `roll(face, dice?, times?, keep?)`（原 `NdM` 保留作语法糖直接下译为 `roll(M, N)`），天然支持角色纯数值骰（`dice.attack = 2` + `world.dice_faces.attack` 或 `{ counts, faces }`）动态投掷与优势/劣势检定。
2. **结构化实体超链接（`ref`）与纯展示文案只读插值**：
   - 允许容器/数组元素声明 `ref: "<稳定路径>"` 指向来源对象，并叠加本实例差异字段（overlay）；
   - **安全与工程约束**：
     - 禁止指向裸数组下标（防删元素下标漂移），必须指向 `map` 键路径（如 `world.status_defs.burn`）或按 `id` 寻址（如 `world.quests[id=q01]`）；
     - **动态上下文绑定**：被引用对象内的相对路径（`self.*` / `owner.*`）求值时绑定至调用者上下文（实现多人共用一份技能图鉴却各自按自身熟练度点亮不同阶位）；
     - **渲染期 TAG 隔离**：占位符在组装后的渲染阶段支持折叠/展开 `ref` 及纯展示文案的只读插值，**展开目标字段时必须执行同一读者的 TAG 过滤**（绝不允许超链接绕过认知隔离），并内置最大深度（如 `4`）、环检测与多目标同源引用去重。
3. **通用条目级条件激活（`active_when`）+ `if`/`match` 与非数值从动**：
   - **条件存续型生命周期**（与 `GAP-005` 统一）：变量树中任意结构化数组元素、字典条目或容器可挂可选布尔表达式 `active_when`（复用 `formula.ts` 与 `GAP-005` 集合算子 `all`/`any`/`count_where`/`sum_where`）；为真时正常参与 `get_buffs`、`union`（`has_tag` / `has_abilities` 与 `detags`）、动作暴露、动作阶段执行与数值路由，为假时保持休眠（条件可逆、零脏状态、回溯零副作用）；占位符可选 `activeOnly` 控制是否向玩家/模型展示未解锁预览；
   - **公式扩展**：补齐 `mod(a, b)`（或 `%` 取模，服务周期历法 `GAP-011` 与循环计数）、`if(cond, thenVal, elseVal)` / 顺序分段映射 `match(...)`，并放开 `string` 与 `boolean` 末端声明从动公式；
   - **跨场景通用验证**：除多阶可成长技能外，原封不动支持装备套装、职业限定附魔、濒死狂暴/昼夜被动、环境开放动作与动态状态文案。

## 临时绕法

- 动态骰子目前只能在动作里手写近似替代或拆成多个固定面数动作；
- 持续状态与公共技能目前只能完整复制整份 JSON 到每个角色实例；
- 多阶成长技能目前只能靠作者/GM 手动编辑或拆分多个独立技能条目，无法按条件可逆自动解锁/休眠。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - **阶段 2 / Wave 1B（`GAP-022a` 已落地；`GAP-022b` 的 `ref` 超链接与 `active_when` 条目条件激活按排期在 Wave 3A 落地，整体状态暂保持 `open`）**：
    1. 新增 `src/shared/dice.ts`（`DicePort` / `DiceKeep` / `defaultDice` / `rollDice`，零外部依赖；`src/ports.ts` 原样 re-export；`scripts/check-dependencies.ts` 允许 `src/shared/` 同层互引），补完 `src/application/actorEffects.ts` 三处裸调 `DicePort` 与 `src/shared/formula.ts` `NdM` 手写循环，实现全仓随机投掷 100% 收口。
    2. 扩展 `src/shared/formula.ts` 为多态标量求值器（`FormulaValue = number | string | boolean`、`evaluateValue()` + 兼容 `evaluate()`），新增一等动态掷骰函数 `roll(face, dice?, times?, keep?)`（`hasDice=true`）、欧几里得余数 `%` / `mod(a, b)`、字符串字面量与 `+` 拼接、布尔字面量、以及惰性短路 `if` / `match` / `switch`。
    3. `src/vars/template.ts`、`src/vars/derived.ts` 与前端 `web/views/{var-decl-model,var-canvas-editor,var-decl-editor}.js` 同步放开 `string` / `boolean` 末端 `expr` 从动公式与标量 `binds` 绑定（装配期拒装含骰子的从动公式）。
  - **阶段 2 / Wave 3A-2（`GAP-022b` 落地，整体转 `fixed`）**：
    1. 新建 `src/vars/refs.ts`（稳定路径校验禁裸下标、最大深度 4 + 环检测、Overlay 深合并保留来源末端 `tags`、`${self.*}` / `${owner.*}` / `${world.*}` 纯展示只读插值）与 `src/vars/activeWhen.ts`（无骰子布尔表达式编译与 fail-closed 求值）。
    2. 扩展 `src/vars/template.ts`、`src/vars/tree.ts`、`src/vars/derived.ts`、`src/vars/routing.ts`：`ref` / `active_when` 纳入保留元槽；`unionTerms`、`scan`/`get_buffs`、`routing`、`mergeAttachMounts` 自动展开 `ref` 并跳过休眠条目；`varWrite.ts` 与 `saveSet.ts` 透传 `worldRoot` 并开放 `.ref`/`.active_when` 写通道；`actionsStore.ts` / `actionCatalog.ts` / `actionEffects.ts` 支持动作 `ref` 与 `active_when` 可见性/执行期硬校验。
    3. 扩展 `src/compile/placeholders.ts`、`src/compile/render.ts`、`src/application/activationContexts.ts`：落盘条目段新增 `activeOnly` / `expandRef` / `dedupeRef`，渲染期 `ref` 展开严格过当前读者 TAG 过滤，支持同源折叠去重与 TAG 安全 `${...}` 只读插值。
    4. 前端 `web/views/{var-decl-model,var-decl-editor,status-model,var-tree-model,placeholder-path-model,placeholder-editor}.js` 同步扩展保留名、隐藏元槽过滤、模板 `active_when` 编辑与占位符三项开关。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4（从动级联、统一公式/骰子底座、`ref` 超链接与 `active_when` 条件激活），同步 `docs/CODEINDEX.md`、`docs/VARIABLES.md` 与 `docs/p2-7c/README.md`。
- **关联提交**：工作区待提交（Wave 1B + Wave 3A-2 全量门禁 `npm run check` 1754/1754 通过）
