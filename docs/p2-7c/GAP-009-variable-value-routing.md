# GAP-009｜变量数值流重定向与阈值溢出原语（拦截 / 溢出转发）

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟 — StarFall 力量体系讨论）
- **涉及文件**：
  - `src/vars/template.ts`、`src/vars/derived.ts`
  - `src/truth/varWrite.ts`、`src/truth/varChanges.ts`
  - `src/application/actionEffects.ts`

## 我原本想做什么

用一套极简、通用的**变量数值流路由原语**统一表达 RPG 中常见的两类资源联动：
1. **前置拦截（如护盾吸收伤害）**：声明护盾为动态资源变量，指向 `HP` 的负向数值变化会**先流向护盾**，直到护盾降至阈值（如 `0`），剩余未吸收的量才转回扣减 `HP`；
2. **阈值溢出转发（如满怒转临时攻击力、过量治疗转护盾、StarFall 施法负荷超载反噬）**：指向变量 A 的数值变化先作用于 A，当 A 触达指定阈值（上限或下限，不限于下限）后，**溢出的那部分数值自动转入变量 B**（可带换算比例或生成临时增益/减益）。

## 卡在哪

现行变量写入口（`src/truth/varWrite.ts`）对单条数值变更只做“直接落到目标路径 + 从动公式重算”，没有“写入分流/拦截/溢出转发”的声明能力：
- 从动公式（`formula`）是单向无副作用读取，无法在写入 `HP` 时反过来扣减 `shield` 并截断剩余伤害；
- 动作公式虽能手写 `min`/`max` 算单次扣盾，但若护盾由多个不同动作、持续效果（如点燃）或 GM 变更共同消耗，在每处写点重复手写拦截逻辑既不可维护，也无法处理“某角色临时挂上/撤掉护盾”的动态路由。

## 创作者工具化思路（已讨论收敛）

- **保持极简正交，不做多余标签过滤**（真伤绕过/魔抗减免等差异由具体动作公式自行计算，不叠加隐式标签匹配层）。
- 在变量声明或生效持续效果（`GAP-007`）中允许声明**数值流路由规则**：
  - **模式**：`intercept`（前置拦截：先流向代理变量至阈值，余量回落原变量）或 `overflow`（阈值溢出：原变量吃到阈值，余量转发给溢出目标变量）；
  - **触发方向**：增量 / 减量 / 双向；
  - **阈值**：固定数值或引用同根变量路径（不限于下限，可为上限如 `100` 或 `load.max`）；
  - **换算与优先级**：可选转换系数（默认 `1`）与多条路由的排序优先级；
  - **写入口统一收口**：在 `varWrite` 层确定性拆解为两条（或多条）标准 `VarChange`，天然可审计、可回滚、防环路。

## 临时绕法

在每个可能伤害 HP 的动作公式里手工硬编码 `shield` 扣减逻辑，且无法覆盖持续效果或 GM 写入；怒气溢出/负荷超载无法自动化落账。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. 新建 `src/vars/routing.ts`（纯逻辑）：定义 `VALUE_ROUTE_MODES`（`intercept`/`overflow`）、`VALUE_ROUTE_DIRECTIONS`（`increase`/`decrease`/`both`）、`RawValueRouteRuleSchema`、`validateValueRouteRule`、`validateRoutingGraph`（静态有向环检测）与运行期确定性求解器 `planRoutedNumericWrites`（阶段 1 按 `priority` 降序执行 `intercept`，阶段 2 落原变量并按 `priority` 降序执行 `overflow`，支持固定值与动态路径阈值、非零换算比例、链式转发、调用栈环路/深度保护）。
  2. 扩展 `src/vars/template.ts`：`TerminalDecl` 与 `RawNode` 支持 `number` 末端可选 `routing`，在 `types`/内联元素结构/双根构建末尾统一校验并检环。
  3. 接入 `src/truth/varWrite.ts`：`VarWriteDeps` 预留 `dynamicRoutes` 钩子；`generic` 通道的普通 `number` 末端变更自动补齐元素作用域前缀、走 `planRoutedNumericWrites` 拆解为标准 `VarChange[]` 并由末尾 `cascadeDerived` 级联重算（天然可逆回溯）；`admin` 与 `program` 通道保持精确直写。
  4. 前端补齐：`web/views/{var-decl-model,var-canvas-model,var-decl-editor,var-canvas-editor}.js` 与 `web/style.css` 支持可写 `number` 末端 `routing` 规则展示与编辑（全用 `--of-*` token）。
  5. 补齐后端 `test/varRouting.test.ts`（已登记 `scripts/test-suites.json`）及前端 `varDeclModel`/`webVarDeclEditor`/`webVarCanvas` 单测。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4（数值流路由原语）与 `docs/CODEINDEX.md`（`src/vars/routing.ts`）。
- **关联提交**：工作区待提交（Wave 3A-1 全部门禁 `npm run check` 1730/1730 通过）
