# 变量体系、数值规则与进度系统

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§3.4`、`§3.6`）｜参考：[VARIABLES.md](../VARIABLES.md) · [GLOSSARY.md](../GLOSSARY.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · **变量与数值规则** · [TAG 与行动能力](./tags-and-abilities.md) · [时间与调度](./scheduler-and-lifecycle.md) · [真相与运行时](./truth-and-runtime.md) · [前端架构](./frontend.md)

---

## 1. 变量体系（原 §3.4）

### 1.1 总览、一根一树与路径语法

- **变量应用 = 确定性代码**：GM 输出的 `deltas` 直接落库，零 LLM、可审计、可回滚——全部变量变更带 `{path, before, after}` 记录。
- **写权限由注入决定**：作者在提示词/占位符里暴露哪些路径，GM 才能写哪些；框架不做内容审查，只在 `仅程序` 字段与从动末端上兜底。
- **一根一树**：
  - `characters` = 目录（CID → 角色树）；`characters.json` = `{characters:{cid:tree}}`。
  - `world` = 单实例树；`world.json` = `{world:tree}`。
  - `events` = 内容数组。
  - `lores` = 多世界书键值映射（`bookId` → 条目数组）。
  - `sys` = 存档元数据（结构副本 + 计数 + pipeline，不进变量树）。
- **四类节点与逻辑末端外壳**：角色树与世界树都是实例树，由容器 / 目录 / 数组 / 末端四类节点组成；末端 = `{value, tags, formula?}` 外壳。**末端是逻辑末端（可挂 TAG、可声明 `formula` 的值位），不是数据结构的叶子**：外壳自身是对象，`value` 才是标量或扁平数组，`tags` 挂在同一外壳上；程序侧真正的叶子在外壳内部，框架语义以整个外壳为末端。TAG 只存末端（及容器/数组/映射/根的隐藏内容侧元槽），无 `vars` 层、无持久化 `systemTags` 侧车。
- **路径语法**：
  - 目录段用键（`characters.C1001`）、数组段用 `[n]`、遍历用 `[*]`（目录 = 每个键、数组 = 每个下标）；写路径拒 `[*]`。
  - 绝对路径（动作定义、`deltas`、占位符、直编）= `<root>.<...>`；根内相对路径（模板 `binds`、公式）= 省略根前缀。
  - `{cid}` / `{actor}` / `{target}` 是模板键名占位，不是路径语法。

### 1.2 末端三属性、存在性与系统末端路径契约

- **三属性正交**：存在性、修改权（`自由` / `仅程序`）、从动（有 `formula`）三者正交。
- **双层存在性口径**：
  - **系统必备（必须存在，框架静态契约层）**：引擎最小运行所需的系统末端路径与沿途骨架，模板不可删改、全体实例必有；
  - **必须启用 / 可选启用（作者实例约束层）**：作者变量默认「可选启用」（缺 = 无值；未启用的可选容器不触发子约束，启用后其下 `required: true` 子项生效），声明 `required: true` 为「必须启用」。
- **写权与从动边界**：`仅程序` 只限制写权（`generic` 与直编拒、`program` 放行）；从动不接收任何手写值。
- **系统末端路径契约与沿途自由分叉**：
  - 由代码常量（`SYSTEM_CHAR_CHILDREN` / `SYSTEM_WORLD_CHILDREN` + `CHARACTER_FIELD_POLICY` / `WORLD_FIELD_POLICY`）定义最小运行系统末端路径并在 `parseVarsTemplate` 递归深合并。
  - 沿途容器/数组（`location`、`level`、`initiative`、`relations`、`tools`、`world.time`、`world.time.periods`）须保持同形态且不可删除，作者可在其下自由挂载任意自定义子字段、子容器或从动公式（如 `location.level`、`location.region`、`relations[*].favor`、`world.time.season`）。
  - 系统末端本身不得重复声明、向下分叉或变更类型/可空/写权。
  - `gender`、`age`、`personality` 与 `location.level` 均属作者可选扩展（由需要的世界包如 `baitan` 在模板中显式声明）。
  - 程序写系统沿途容器（`setVars` / `writeWorldClock`）原样保留已有作者兄弟分叉。
  - `world.time` 仅其系统末端与整容器写为 `仅程序`，其下作者分叉按作者声明开放读写与直编。
  - 完整字段表见生成式手册 [`../VARIABLES.md`](../VARIABLES.md)。

### 1.3 单一写入口与按分类插入

- **`writeVars(root, path, op, value, channel)`**：
  - 三通道：`generic`（GM deltas / 动作 effects / 加点）、`program`（调度、升级账本、技能线、建角、迁移）、`admin`（直编）。
  - 统一流水线：解析声明 → 校验值 → 从动拒写 → 修改权 → 落账 → 整根级联。
  - 包装函数：`applyVarDeltas` = `generic` 包装，`setVars` / `setClock` = `program` 包装；直编 = `admin` 的整树替换（逐路径校验、一次级联），拒改 `仅程序` 字段与身份字段。
- **`仅程序` 字段**：`cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`channel_role`、`channel_methods`、`timer`、`appearance`、`world.time`（系统末端及整容器写）。
- **按分类插入（`insertByCategory`）**：位于 truth 层，按 `item.category` 定位同名分类数组、校验成员与容量后经 `writeVars` 整数组 `=` 落账；未知分类由调用方决定拒绝或落普通库存。

### 1.4 变量模板（`vars-template.json`）与 TAG 附加（`vars-tags.json`）

#### 变量模板（档内副本 = `sys.json` 的 `varsTemplate`）

顶层 = `{world, character, types}` 三棵声明树：

- **容器**：`{children}`；子键禁保留名与下标括号，可选 `required`。
- **结构化数组**：`{array: 元素声明}`，元素 = `{type}` 引用 `types` 或 `{children}` 内联；实例 = 元素对象数组。
  - 可选 `category: true`：数组名注册为分类，元素结构根须直接声明 `string` 末端 `category` 且成员值等于数组名；同一根内同名分类数组拒装；分类数组不得嵌套在数组元素结构内。
  - 可选 `maxItems` + `overflow`：容量上限与溢出策略，两者必须同时给出；容量与分类成员在装配/续档/直编/写入时都强制（整数组、元素级、末端级写入统一经祖先数组预校验）。
  - `overflow` 只在按分类插入时消费，按「是否强制纳入或拒绝新元素 × 淘汰对象是否可手动选择」两轴定义 **5 种策略**：
    1. `force-oldest`（强制插入·淘汰最旧）
    2. `reject`（禁止插入）
    3. `ask-oldest`（可选插入·淘汰最旧）
    4. `force-choose`（强制插入·自选淘汰，不可跳过）
    5. `ask-choose`（可选插入·自选淘汰，可跳过）
  - 后三种为交互策略，经 `inspectCategoryOverflow` + `Display.overflowChoice` / WS `overflow_choice_request` ↔ `overflow_choice` + 前端 `views/overflow-panel.js` 收口；所有插入统一淘汰目标后追加队列末尾，无 UI 场景确定性兜底为淘汰下标 `0`。
- **键值映射**：`{map: {type|children, keys?}}`，元素结构与数组同口径；实例 = 动态键 → 元素对象的普通对象。
  - 按键名 `.键名` 访问、只读遍历层 `[*]`（数组 `[i]` 的严格对偶）。
  - 动态键名须非空、非保留名、不含 `.`/`[`/`]`、非纯数字与 `*`。
  - 可选 `keys` = 封闭定键表（非空不重复，表外键在路径解析/normalize/写入都拒）；省略 = 开放动态键（写入未存在的键自动物化）。
  - 元素结构内 `formula` 以元素结构根为基准、每个动态键各自独立级联。
- **末端**：`{valueType, formula?, nullable?, required?}` 或 `valueType` 简写；`valueType` = `number` / `string` / `boolean` / `number_list` / `string_list` / `tag_list` / `ability_list` / `tag_object_list` / `tag_content_list`（详见 [`./tags-and-abilities.md`](./tags-and-abilities.md)）；`nullable` 允许 `null`。
- **`types`**：结构别名注册表（可解析、无环）。
- **`character` 根保留名**：`attachtags`（对象侧纯名集合，自由）与 `tags` / `has_tag`（`union` 从动池，仅程序；具体命名与对称差集契约见 [`./tags-and-abilities.md`](./tags-and-abilities.md) §1.2）。

#### TAG 附加文件（`vars-tags.json`，档内副本 = `sys.json` 的 `varsTags`）

- 与模板同构：节点级条目扇出到其下全部末端（数组/映射层 `[*]` 占位；数组与映射另有整型挂载 `{tags?, detags?, extend_tags?, array|map}`，扇出到元素结构全部末端）、末端级只挂本末端、`cid` 类按属主分发。
- 附加 TAG 读取期与实例 `tags`/`detags`/`extend_tags` 合并（父 → 子启用子集吞并合并）、不物化进实例值；状态编辑器把合并结果以只读「附加」chips 并入各末端 chips 区显示。
- 详见 [`./tags-and-abilities.md`](./tags-and-abilities.md) §1.3。

#### 概念区分

- 分类数组的 `category`（数组名注册的分类，按根解析）与数值规则的效果分类（§1.6 Effect Category，对象标签/扫描分组）是不同概念，互不参与对方语义。

### 1.5 从动级联与统一公式/骰子底座

- **求值作用域**：该根投影后的整棵树：
  - 角色根 = 角色树 + 只读 `time` 注入（`{y, m, d, h, min}`，来自 `world.time`，不落盘、不可写、不在占位符路径空间）；
  - 世界根 = `world` 树自身。
- **四类从动公式**：
  - `expr`：支持 `number` / `string` / `boolean` 三类标量末端（`binds` 可绑同根三类标量末端或 `scan`；装配期拒绝对从动公式使用含骰子表达式；`boolean` 末端自动将数值比较/逻辑结果归真，`string` 末端严格要求字符串结果）；
  - `get_buffs`：限 `number` 末端（见 §1.6）；
  - `dice_sum`：限 `string` 末端，汇总装备/状态等来源的受限骰子加值表达式为归一化字符串（见 §1.6）；
  - `union`：限 `string_list` / 对象侧集合末端（`cid` / `location` 读取 `location.coords[*].regions ∪ location.name` / `channel` 持频道时并入 `channel_methods` / `upgradable` / `has_bonus` 项从投影实例直读）。
- **公式求值器（`src/shared/formula.ts`）**：
  - 多态求值：`evaluateValue`（`number | string | boolean`）与向后兼容数值入口 `evaluate`；
  - 支持字符串字面量与 `+` 拼接、布尔字面量、欧几里得非负余数 `%` / `mod(a, b)`；
  - 惰性短路分支：`if(cond, then, else)` / `match(c1, v1, ..., default)` / `switch(target, k1, v1, ..., default)`（未命中分支不求值、不消费骰子）；
  - 一等动态掷骰函数：`roll(face, dice?, times?, keep?)`（`NdM` 为语法糖）与受限骰子串动态投掷函数 `roll_expr(expr, diceMult?)`（1–2 参数，`diceMult` 缺省 `1` 且仅倍增骰数不倍增常数项；静态置 `hasDice = true`，从动/`active_when`/触发器均拒绝，短路分支未命中时不掷骰）。
- **统一骰子底座（`src/shared/dice.ts`）**：
  - 全仓全部随机投掷（调度先攻、动作公式、突发结算、状态豁免与周期效果、升级加点）100% 收口至 `rollDice(port, face, dice=1, times=1, keep="high")`（`src/ports.ts` 原样 re-export，全仓零裸调 `DicePort`）。
  - 受限骰子表达式纯原语：`ParsedDiceExpr`、`parseDiceExpr`、`formatDiceExpr`、`normalizeDiceExpr`、`rollDiceExpr(port, expr, diceMultiplier=1)`（经 `src/ports.ts` re-export）。语法仅允许空串或由 `+`/`-` 连接的 `NdM`/`dM` 骰子项（大小写不敏感，`1 <= N <= 1000`、`1 <= M <= 10000`）与整数常数项（`0 <= C <= 1_000_000`），合并同面并按面数升序归一，单面乘后骰数上限 `10000`；`rollDiceExpr` 仅倍增骰数、不倍增常数项，空串或 `diceMultiplier = 0` 不触发 `rollDice` 且零 `RollRecord`；非零骰项全部经 `rollDice` 落入 `RollRecord` 追踪。
  - 零侵入只读追踪器：`wrapDicePort` / `withRollContext` / `annotateRollsSince`——仅在追踪包裹态下采集轻量 `RollRecord[]`（`source` / `label` / `formula` / `face` / `dice` / `times` / `keep` / `rolls: number[][]` / `kept` / `total` / `gate` / `actorCid` / `targetCid`），不改变底层 `DicePort` 调用序列与确定性。
  - 步骤归档：`GameSession` 将非空 `rolls` 作为纯展示旁路元数据随步骤归档于 `result.rolls`（绝不进入 LLM 提示词、`EventsStore` 或 `workingset`），经 `historyProjection.ts` 透传至前端供主舞台骰子角标展示，并天然随回滚同步。
- **拓扑级联规则**：
  - **任何写入**（含程序写与 `setClock`）后按依赖图拓扑序整根重算（值变才写回并追加 `VarChange`），不设「程序写不触发级联」的第二语义。
  - `setClock` 另对声明 `time.*` 依赖的角色根级联。
  - 依赖须同根、可解析、无环（拒装）；从动末端无实例时跳过重算。

### 1.6 数值规则扫描（`scan`）与内置 `get_buffs` 算子

- **两种入口，共享引擎**：
  - `expr` 的 `binds` 可声明 `{scan: {source[], pattern, target, base, op?}}`；
  - 一等内置算子 `{op: "get_buffs", base, sources[], pattern?, target?}`（仅 `number` 末端；`pattern` 缺省 `"buff"`；`base` 相对当前元素/根，`sources` 固定按属主根解析并在模板挂载时校验；`map` 元素内省略 `target` 时自动取最近外层 `map` 键名，非 `map` 末端须显式给出 `target`；求值直接复用 `scan` 聚合引擎）。
- **规则注册表**：共享世界包 `effects.json`（档内副本 = `sys.json` 的 `effectsRegistry`），逐段匹配 `source` 文本。含 `scan` / `get_buffs` 的模板缺注册表即拒装；`pattern` 须在档内注册表命中。
- **`pattern` 捕获组**：必须含 `stat` / `op` / `value` 命名捕获组，可选 `percent`（`"%"` 记号）与 `cond`；需要 `+Y%` 的 `pattern` 必须捕获 `percent`，否则 `+20%` 会按 flat `20` 解析。
- **`source` 项形态**：
  - 字符串（归 `other`），或 `{path, group?, groupBy?, groupPrefix?}`：
    - `group` 为常量分类；
    - `groupBy` 相对源宿主对象读取 `string` 分类字段（缺省/空值 = `other`），与 `group` 互斥；
    - `groupPrefix` 只配 `groupBy`，给分类加命名空间；
    - 分类字段须在世界包变量模板中声明为 `string` 末端，否则装配期拒装。
  - `source` / `base` 须同根相对，`groupBy` 相对 owner 且无通配。
- **注册表 `groups` 例外**：只列例外项——`stackable`（缺省 `true`）、`independentMultiplier`（缺省 `false`）；`other` 为保留分类，永远可叠加、归普通乘区。
- **词条类型与换算**：
  - 词条只分 `flat`（`+X`/`-X`）与 `percent`（`+Y%`/`-Y%`），无独立 factor 桶；
  - 乘除简写 `*f`/`/d` 在求值层自动换算为 `percent`（`*1.5→+50%`、`*0.8→-20%`、`/2→-50%`），非正系数拒绝；
  - `cond` 按本公式 `path` 绑定求值（真则采纳、假则跳过）。
- **聚合算法**：
  1. 按分类归组；
  2. 可叠加组 `flat`/`percent` 求和，不可叠加组每桶取绝对值最大（平手取先出现）；
  3. 普通组合并成一个普通乘区，独立组各自成区；
  4. 每个乘区 `max(0, 1 + Σpercent/100)`（四个 `-50%` 清零而不是 `×(-1)`）；
  5. 最终结果 = `(base + flat 总) * 普通乘区 * 独立乘区1 * …`（`flat` 不参与钳制，`count` = 合并后的有效词条数）。
- **容错与报错**：认不出的文本、`stat` 不匹配、运算符/数值非法 = 自然语言忽略；条件求值失败、除零/非正系数 = 抛错拒写。
- **内容侧约定**：`describe` 供注入与人读（省 token）、`effects` 供扫描；扫描只依赖模板声明的路径。

#### 附加骰聚合算子（`dice_sum`）与动作期能力分流（`matched.<relPath>`）

- **职责分离**：常规属性修正走 `scan`/`get_buffs`（加在属性上、伤害公式再读属性），而装备/附魔/状态附带的出伤附加骰（如 `1d4` 火焰、`1d6` 酸液）属于独立的出伤动作层体系，通过 `dice_sum` + `matched.<relPath>` + `roll_expr` 闭环，二者互不覆盖、互不影响。
- **内置算子形态**：`{op: "dice_sum", paths[], dice_field?, ability_field?, abilities?, filter_field?, filter_value?, include_unscoped?}`，**仅允许挂在 `string` 末端**：
  - `paths`：非空同根相对路径数组（允许 `[*]` 展开数组与映射，不得带 `world.`/`characters.` 前缀）；与 `get_buffs` 一致，始终按属主根解析，声明在 `types` 或内联元素内时延后至挂载后校验。
  - **直接末端模式**（省略 `dice_field`）：每条 `path` 须解析到 `string` 或 `string_list` 末端，收集非空受限骰子串并归一化。
  - **结构化条目模式**（声明 `dice_field`）：每条 `path` 解析到容器/元素，其 `dice_field` 须解析到 `string`/`string_list`；可选 `filter_field` 解析到标量末端（省略 `filter_value` 时自动取最近外层 `map` 键名，非 `map` 位置拒装；声明 `filter_value` 时必须配 `filter_field`）；可选 `ability_field` 解析到 `ability_list`/`string_list`；可选固定 `abilities[]`（`parseVarsTemplate` 收到非空 `abilitiesRegistry` 时校验注册表）；`include_unscoped` 缺省 `true`（决定 `ability_field` 为空/缺失的通用词条是否命中能力过滤）。
- **级联与动作动态分流（`evalDiceSum` / `enclosingMapKeyOf`）**：
  - 沿途逐段展开 `ref` 叠加，跳过 `enabled === false` 与 `!isNodeActive` 休眠节点；命中条目按交集判定，每条至多计入一次（不重复叠加），最终由 `normalizeDiceExpr` 归一输出。
  - 普通从动级联写入静态全量/固定能力汇总供面板展示；动作阶段表达式与通知中的 `matched.<relPath>`（静态校验 `<relPath>` 须指向角色模板上的 `dice_sum` `string` 末端，且不触发 `{target}` 依赖）在执行期传入当前动作的 `required_abilities` 动态求值 `evalDiceSum`，配合 `roll_expr(matched.bonus_dice.fire, crit_mult)` 实现按动作能力精准分流与暴击翻倍（仅倍增骰数、不倍增常数项）。

### 1.7 数值流路由原语（`src/vars/routing.ts`）

- **路由规则来源集合**（遵循「存在即生效，移除即失效」，无 `enabled` 开关）：
  1. 可写非系统 `number` 末端静态 `routing?: ValueRouteRule[]`；
  2. 系统开放字典 `world.routes`（通用路由，按当前被写角色根解析相对路径与 `active_when`；世界包基线经 `GET/PUT /api/worlds/:setId/routes` 读写 `world.json` 的 `routes` 字典）；
  3. `characters.<cid>.routes`（角色私有路由，支持 `ref` 与 `active_when`，随角色 manifest 经 `PUT /api/characters/:id` 校验往返）；
  4. 作者在 `world`/`character` 任意位置声明的 `value_route` 类型 `map`/`array` 槽位（`template.routeSlots`）；
  5. `statuses[].routes`（支持 `source.*` 按 `source_cid` 展开与跨角色/跨根路径）；
  6. `VarWriteDeps.dynamicRoutes`。
- **两种正交模式**：
  - `intercept`（前置拦截）：先按 `priority` 降序及 `status < private < universal < static` 同优先级序流向代理变量至 `threshold`，余量回落原变量，换算比 `ratio > 0`；
  - `overflow`（阈值溢出）：原变量吃到 `threshold` 后将溢出量按非零 `ratio` 转发至目标变量，允许负比例（如超载反噬）。
- **方向与阈值**：方向支持 `increase` / `decrease` / `both`；阈值支持固定数值或 `number` 末端路径。
- **装配期静态校验**：静态模板规则校验同作用域目标可写性、禁通配/自引用，并做静态有向环检测。
- **运行期执行**：
  - 仅 `generic` 通道经 `planRoutedNumericWrites` 在全系统绝对路径图上确定性拆解为标准 `VarChange[]`（支持链式/跨根转发、休眠节点过滤、调用栈环路/深度保护与多根原子校验回写，随后逐受影响根触发 `cascadeDerived`，天然可审计与回溯）；
  - `admin`（直编）与 `program` 通道保持精确直写，不触发路由。
- **字典与状态数组快捷操作**：开放字典（如 `world.routes.<key>` / `characters.<cid>.routes.<key>`）支持写 `value: null` 幂等删键；`characters.<cid>.statuses` 支持 `+=`（按 `id` upsert）与 `-=`（按 `id` 移除）。
- **编辑支持**：变量模板声明树与画布编辑器同步支持可写 `number` 末端的路由规则编辑。

### 1.8 结构化实体超链接（`ref`）与条目级条件激活（`active_when`）

- **实例行为元槽**：`RESERVED_CHILD_KEYS`（`value` / `tags` / `detags` / `extend_tags` / `formula` / `ref` / `active_when`）与 `INSTANCE_META_KEYS`（`tags` / `detags` / `extend_tags` / `ref` / `active_when`）将 `ref`、`active_when` 与 `tags`/`detags`/`extend_tags` 同列为不占业务键名的保留元槽（状态栏、直编树与占位符路径选择器均自动跳过，不作普通业务子变量呈现）；`writeVars` 支持 `<path>.tags` / `<path>.detags` / `<path>.extend_tags` / `<path>.ref` / `<path>.active_when` 写入与回溯。
- **`ref` 单一真相与 Overlay（`src/vars/refs.ts`）**：
  - 容器、数组元素与字典条目可声明 `ref: "<稳定路径>"` 指向 `world.*` 或同根的 `map` 键路径 / `arrayKey[id=xxx]` 寻址（严格拒绝裸数字下标、通配与跨角色引用）。
  - 读取期以来源对象为基底与实例差异字段递归深合并（最大深度 `4` + 环路检测）。
  - 被引用对象内的公式与条件按调用者动态上下文（`self.*` / `owner.*` / `world.*`）求值，实现多角色共享单一技能/状态定义却各自按自身状态独立计算。
- **`active_when` 条件存续门控（`src/vars/activeWhen.ts`）**：
  - 容器、数组与字典声明/实例均可声明无骰子布尔表达式 `active_when`（支持 `self.*`、`owner.*`、`world.*` 及同根相对路径，求值 fail-closed）。
  - 休眠（`false`）条目自动退出 `union`（`has_tag` / `has_abilities` 正负池）、`scan` / `get_buffs`、数值流路由、动作可见性/执行校验及隐藏 `detags`/`extend_tags` 传播；条件恢复时自动重新激活，零脏状态、回溯零漂移。
- **渲染期 TAG 隔离、同源去重与只读文案插值**：
  - 落盘占位符条目段支持可选 `activeOnly`（缺省 `true`，隐藏休眠条目；`false` 可预览未解锁条目）、`expandRef`（缺省 `true`）与 `dedupeRef`（缺省 `false`，同占位符多实例引用同源时首次完整展开、后续仅保留实例差异与 `id`/`name` 折叠长文案）。
  - 展开基底末端时保留来源侧有效 `tags` 并强制经同一读者 `evaluateTagFilter` 过滤，绝不绕过认知隔离。
  - 放行的字符串末端内 `${self.*}` / `${owner.*}` / `${world.*}` 在渲染期按同一读者 TAG 过滤做只读插值（未放行替换为空串，绝不落盘）。

### 1.9 抽象持续效果原语（`src/vars/statusEffects.ts`、`src/application/statusEffects.ts`）

- **角色系统分支 `statuses[]`**：角色根必填自由可写系统数组 `statuses`（元素类型为系统类型 `status_effect`，默认 `[]`），每条实例支持：
  - 元槽：`ref` 指向世界定义（如 `world.status_defs.burn`）、`active_when` 条件开关、隐藏内容侧可见性槽 `tags` / `detags` / `extend_tags`（机械生效与认知可见性解耦）；
  - 基础参数：`id` / `name` / `describe` / `source_cid` / `stacks` / `enabled`；
  - 计时形态 `duration_mode`：`fixed_time`（按绝对分钟 `expires_at`）/ `fixed_turns`（按角色**自己正常行动**次数 `remaining_turns` 倒数）/ `indefinite`（无限期）；
  - 周期结算：`tick_interval` / `next_tick_at` / `turns_until_tick` / `periodic_effects`；`fixed_time` 状态另支持 `tick_mode`（`"auto"` 缺省：基于不动点周期性过滤判定——以全部生效 `fixed_time` 状态的 `periodic_effects` 写入为种子，沿从动公式与数值路由展开 `periodicClosure`，仅将条件读取命中该闭包的触发器归入 `periodicTriggers` 并收敛其副作用；当周期效果目标或其下游命中 `periodicTriggers` 读取集/其他周期状态读取集、状态受 `periodicTriggers` 管理、读路径命中其他周期源头闭包（含如 `经验→等级→恢复率→生命恢复` 的间接上游链）、或含掷骰/`periodic_save(tick)`/非闭式赋值时自动切入内存草稿时间轴 `"step"`，否则自动 O(1) `"batch"` 快进，非周期触发器与无关通配符不污染判定；亦兼容显式 `"step"` / `"batch"`；作者与 GM 只需声明周期属性即可）与 `wake_scheduler`（布尔，控制是否将 `next_tick_at` 上报给调度器，未显式指定时仅显式 `"batch"` 默认 `false`，`"auto"` / `"step"` 默认 `true`；`expires_at` 始终上报）；`periodic_effects` 公式支持只读局部变量 `ticks`（本批结算周期数）与 `elapsed`（本批经过分钟数，`"step"` 模式下分别为 `1` 与 `tick_interval` 或 `0`）；
  - 免疫与豁免：`immune_tags` / `apply_save`（`negate` / `half`）/ `periodic_save`（`tick` / `turn`）；
  - 对称池通道：`attachtags` / `removetags` / `attachabilities` / `removeabilities` / `host_extend_tags`；
  - 数值与路由：`modifiers`（`string_list`，`scan`/`get_buffs` 原生支持）、`routes`；
  - 调度与到期：`block_action` / `delay_timer`、`on_expire`（`clear` / `resume_actor` / `trigger_gm`）。
- **正负对称与自动联动**（绝不直写从动变量）：
  - `unionTerms`（`attach` 通道）自动汇总生效 `statuses[]` 的 `attachtags`/`removetags`（致盲/失聪）与 `attachabilities`/`removeabilities`（沉默/禁魔）；
  - `mergeAttachMounts` 自动汇总生效状态的 `host_extend_tags`，按每条规则必填的 `path`（`""` 为宿主全树，子路径如 `"items"` / `"long_term_memory"` / `"workingset[*].inner"` 仅作用于对应子树）定向注入宿主角色树（支持非空 `when` 条件扩链与 `when: []` / `""` 路径全渠道上锁，实现可逆隐身、记忆封印、反读心等；`系统全知` 链豁免锁定、不可被 `detags` 剥离且禁配为 `when`）；
  - `varWrite` 自动并入生效状态的 `routes`（实现可逆护盾/过载拦截）。
  - 多状态叠加时须全部移除/到期才恢复，回溯零漂移。
- **调度器与生命周期结算**：
  - `SimChar` / `SchedulerCharacter` 派生 `actionBlocked` 与 `nextStatusEventAt`——被封锁角色不作为主动行动者弹出且决策规划器硬拒绝其主动决策，而 `nextStatusDue` 驱动时间轴产出 `status_tick` 命令（`DerivedPhase = "await_status"`）。
  - 经 `settleTimeStatuses`（轻量内存草稿层 + 共同时间轴推进 `fixed_time`，安全上限 `10000` 步且稳态早退；单次预解析 `parsedSys`/`deps` 复用于耦合重评与每时刻触发器求值，且每当耦合拓扑发生变化如状态增删/`active` 切换/角色死亡/路由变更时自动重评并让新解耦状态动态回归 O(1) `batch` 快进；每个模拟时刻收尾执行死亡收口与通过 `registerTimeTickTriggerEvaluator` 注入的触发器求值，遇中途 `trigger_gm` 立即停顿保留后续 `next_tick_at`，`ui_event` 按 `(event, triggerId, bindingKey)` 去重保留末条；结束后按叶节点/原子外壳/原子数组 diff 出单次净 `VarChange[]` 写回，回溯 100% 可逆）与 `settleTurnStatuses`（在 `planActorDecision` 正常行动结束时结算 `fixed_turns`；仅 `ctx.invitation === undefined` 触发，应答邀请与 GM 裁决均不结算，且按 `snapshotActiveTurnStatusCounts` 跳过本步新挂状态）按确定性 `VarChange[]` 结算周期效果（走 `applyVarDeltas` 享受数值路由）与到期动作（`resume_actor` 恢复 `timer`、`trigger_gm` 置位 `gm_trigger` 与立即触发批），并在末尾执行 `reconcileDeadCharacters` 与 `rederiveGroups`。
  - 死亡角色保留尸体上的 `statuses[]`，但不再触发 tick / 豁免 / 行动恢复。
  - 前端状态栏将 `statuses` 隔离出作者变量区，并以尊重拟真 `denied` 遮蔽的持续状态徽章条呈现。

### 1.10 角色自有数据

- `relations` / 长期记忆（`long_term_memory`）由角色决策包驱动，经 `program` 通道落账。
- `relations` = `{cid, name?, impression?}[]`（消费按元素 `cid` 匹配）。
- 两者均为自由字段，直编可改。

### 1.11 通用 Trigger（纯变量 DNF 触发引擎）

模块：`src/vars/triggerExpr.ts`、`src/vars/triggers.ts`、`src/application/triggerEffects.ts`。

- **纯变量 DNF 范式与多轴嵌套量词**：
  - 每条触发器声明 `0..N` 个外层绑定轴 `bindings: [{var, source}]`、`1..N` 条析取分支 `branches`（分支间 `∨`，分支内纯变量条件合取 `∧`）与共享效果链 `effects`。
  - 条件求值无骰子、确定性、`ref` overlay 与 `active_when` 感知，支持 `all` / `any` / `count_where` / `sum_where` / `len` / `has_tag` / `has_ability`（嵌套深度上限 `MAX_QUANTIFIER_DEPTH = 3`）、`${expr}` 与 `%` 模板插值，以及跨轴顶层合取等值键哈希索引剪枝 `evaluateBindingTuples`。
- **4 条内置只读核心触发器与防篡改**：
  - `parseTriggersRegistry` 始终合并并守护 `sys_gm_interval`、`sys_upgrade_ready`、`sys_death_cleanup`、`sys_contact_channel` 的全部 `readonly: true` 核心分支、绑定轴与内置效果前缀（不允许删改或禁用；允许作者追加平行非只读 `∨` 分支与尾部额外效果）。
  - 自定义触发器不得占用 `sys_` 前缀或把分支标为 `readonly: true`。
- **边沿激活、`while_true` 自动撤回与 10 类效果**：
  - 调用时机：角色决策、GM 裁决、`status_tick`、编辑重放与状态直编提交点调用 `evaluateTriggers`（最多 `MAX_TRIGGER_PASSES = 8` 轮收敛防死循环）。
  - 激活快照：当前激活绑定及其 `while_true` 撤回快照记录在 `sys.trigger_active`（经 `sys.writeRaw` 产出标准 `VarChange`，回溯完全可逆）。
  - 边沿语义：上升沿执行效果，持续为真不重复触发一次性副作用，下降沿倒序撤回 `while_true` 快照并删除激活键。
  - 10 类效果：`object_tag` / `content_tag` / `set_var` / `copy_item` / `remove_item` / `apply_status` / `remove_status` / `set_dead` / `trigger_gm` / `ui_event`（复用 `src/truth/varOps.ts` 与 `src/application/statusEffects.ts`）。
- **世界包与通信通道**：
  - 世界包可选文件 `triggers.json`（缺文件 = 仅内置触发器）经 `GET/PUT /api/worlds/:setId/triggers` 读写校验，并在新会话拷入 `sys.json`。
  - 触发器产出的 `ui_event` 按是否声明可选 `target` 分流：
    - 省略 `target`（全局事件）：随 `CommitNotice` → `SessionTransition.changed.uiEvents` 即时广播至前端 WS 客户端（含 `rollback_and_continue` 合并窗口，提交失败自动丢弃）。
    - 指定 `target`（绑定角色事件）：仅在对应角色的常规活动轮次触发——目标角色阵亡或为未配置 `npc` 块的 NPC 时静默忽略；玩家与配置了 `npc` 块的 NPC 均落盘写入 `sys.pending_ui_events`（稳定键 `${targetCid}::${event}::${triggerId}::${bindingKey ?? ""}`，经 `sys.writeRaw` 产出可回溯 `VarChange`，同键幂等更新不重复入队）。

### 1.12 次级单位与创角 GM

- **分层与真子集契约**：
  - 角色按系统末端 `unit_tier`（`"primary" | "secondary"`，缺省 `"primary"`）分为正式角色与次级单位两层。
  - **次级单位是正式角色变量树的严格真子集**：模板层在 `character` 子树任意声明节点上以可选 `secondary: true` 标记次级单位子集（`vars-template.json` 保留）；装配与建角仅物化系统必需骨架 + 标记为 `secondary: true` 的声明子树，省略 `level` / `relations` / `initial_memories` / `tools` 等重型字段，不参与频道、联系、唤醒与升级投影。
- **复数群体表示**：
  - 系统末端 `unit_count`（非负整数）与从动系统末端 `swarm_multiplier`（非负有限数）——多个同质单位共用单一实体与单次 LLM 调用。
  - `vars-template.json` 顶层可选 `swarm_scale`：离散查表 `{kind:"table", values[], overflow?:"clamp"|"linear"}` 或公式 `{kind:"formula", expr}`（公式仅允许变量 `count` 且禁骰子表达式，缺省倍率恒 `1`），经 `computeSwarmMultiplier` 确定性求值，减员或直编数量时同步重算。
- **模板、预设与创角 GM**：
  - 提示词矩阵包含 `secondary.decision`（次级单位决策模板）与 `gm.create_character`（创角 GM 模板）；模型配置包含 `agentPresets.secondary` 独立预设槽位（未绑定回落到 `character`）。
  - 创角 GM 经 `CharOpRequest`（`create_secondary` / `create_primary` / `promote`）通过 `charCreateEffects` 生成或补齐合规角色树。
  - 由于真子集契约，次级单位晋升（`promote`）完整保留原有变量并补齐正式角色重型字段；实体新增与删除均经 `CharactersStore` 实体级可逆 `VarChange` 落账，回溯精确还原。
- **HTTP 与前端透传**：
  - `POST /api/session/char-ops`（载荷 `{baseRevision, op}`：400 非法入参零落盘、404 无活跃会话、409 `REVISION_CONFLICT` / `SESSION_BUSY`）经 `SessionCoordinator.executeCharOp` 串行执行并返回 `{ok:true, data:{cid, revision, snapshot}}`。
  - `actorView.actions.targetCandidates` 对次级单位透传 `unitTier` / `unitCount` / `swarmMultiplier`。

### 1.13 wire 契约与存档版本

- WS snapshot/transition 与 `PUT /api/session/state` 的 `characters` 一律单树。
- `GET /api/framework` 下发框架声明 raw + 策略表（及内置 TAG 常量 `systemTags` / `tagCategories`）。
- `GET/PUT /api/session/state/sys` 含 `progression` 单键。
- 当前 `schema_version = 48`；版本闸只认当前值，不匹配的存档一律拒载、无迁移。

---

## 2. 进度：经验、等级与点数（原 §3.6）

### 2.1 等级容器（`level`）

- 角色 `level = {current, upgraded}`（系统字段）：
  - `current`：当前等级（事实，可经 delta 写）；
  - `upgraded`：「已处理升级事件的等级」水位（机制唯一写，开局 = `current`；只在一次升级事件全部处理完后置为 `current`）。
- Incident 错位度读 `level.current`；世界包角色文件写完整容器。

### 2.2 经验与分段曲线（`progression.json`）

- 经验是作者变量（模板声明），表示**当前等级内已积累的经验**（每级从 `0` 起，不是累计总经验）。
- 世界包 `progression.json`（可选，档内副本 = `sys.progression`）声明：
  - `expPath`：`characters.{cid}.<路径>`（装配期解析到合并声明树的 `number` 末端）；
  - 分段曲线 `[{untilLevel, perLevel}]`（`perLevel` = 从当前级升到下一级所需；`untilLevel` 严格递增、`null` 只能末段；一级一阈值 = 每段一级）。
- **结算时机**：**只有写 exp 时**结算溢出（GM delta；新档装配时对种子 exp 结算一次）：`while (exp >= 需要) { exp -= 需要; level += 1 }`，余数结转下一级、可一次升多级；升级与 exp 余数、事件式发点同批落账。
- **直编与降级口径**：直编等级/经验不触发结算（人工调试），无每步反查物化；`downgrade=regrant` 时降级把 `upgraded` 一并下调。无配置 = 经验不被消费。

### 2.3 事件式发点（`bonus` 单账本）

- 角色 `bonus`（系统字段，已发未花，开局 `0`）是唯一账本。
- 发点只在 `level.current` 被程序写入且增加时发生：`credit = floor(newLevel − max(oldLevel, upgraded)) × pointsPerLevel`，`credit > 0` 时 `bonus += credit`（等级不增加绝不发点，无需额外水位字段；`upgraded` 只在升级事件处理完成后推进）。
- **两条写路径**：
  1. 行动者步开始的曲线物化（`syncProgressLevels`）；
  2. GM deltas 写 `characters.{cid}.level.current`（事件式升级）。
- **直编与回档**：状态直编（整体替换）视为人工调试，不自动发点。回档/重放时 `bonus` 与等级变化在同一批 `VarChange` 中，反向自然还原。

### 2.4 升级标记与面板（`allocate.targets`）

- **加点目标表**（`progression.json` 的 `allocate.targets`）：每项 `{id, path, label?, mode, gate?}`（`id` 与 `path` 均表内唯一）：
  - `path`：`characters.{cid}.<路径>` 绝对路径（可落在任意 `number` 末端，从动变量拒作目标）；
  - `mode`：`{kind:"fixed", value}`（1 点 = `+value`）或 `{kind:"dice", expr}`（1 点掷一次，增量 = 各次总和）；
  - `gate`：`{tags?, minLevel?}`（各项满足才可加点：`tags` 所列每个名称都出现在角色有效标签池里——池的来源 = 模板 `union` 项：自身 `attachtags` / 指定子树 / 系统项，技能、物品、装备的 `attachtags` 只有被 `union` 纳入才算；`minLevel` 要求 `level.current` 达到门槛）。
- **`upgrade` 标记结算**（`DecisionPackage` 的 `{allocations:[{target, points}]}`，`target` = 目标表 `id`、正整数点数，至多一个、可与任何其它标记共存，在 planner 内**先于动作**结算）：
  1. 要求存在未处理等级（`current > upgraded`，否则整步拒绝「没有待处理的等级」）；
  2. 校验总额 ≤ `bonus`；
  3. 逐目标解析 `path` 并校验门控（任一目标锁定 = 整步拒绝）；
  4. `fixed` 按点加 `value`；`dice` 每点掷一次、整步只投一次（预览副本算出结果，live 复用同一结果，不重掷；编辑重放时若加点请求未变也复用原投掷，改变点数/目标才重掷）；
  5. 同一 `target` 的条目先合并点数；逐目标读实例现值（未初始化按 `0`），以 `=` 写入「现值 + 增量」（落成显式值）；
  6. `bonus -= spent`。
  - **结算不推进 `upgraded`**（技能线多轮结束后由 planner 一次性置为 `current`）；非法整步拒绝。
  - `result.upgrade.allocations` 逐条记录 `{target, points, delta, rolls?}`（`dice` 模式带各次投掷值）。
- **游玩页面板接口 `GET /api/progression`**：
  - 返回配置（`enabled` / `pointsPerLevel` / `downgrade` / `skillOptions` / `skillChoices`）+ 玩家视图（`level` / `bonus` / `canUpgrade`）+ 逐目标 `attributes`（`target=id` / `label` / `path` / `mode` / `modeText` / `value`（`null` = 未初始化）/ `detail`（同层上限与当前）/ `enabled` / `lockedReason?`）+ 技能流程参数；目标集 = 档内 `allocate`，缺省 = 无目标。
  - 玩家视图的 `canUpgrade = level.current > level.upgraded` 是**唯一入口条件**（`bonus` 仍返回供显示/预算——余额不为零但等级已处理完不可进入）；锁定目标在面板置灰，确认后把标记并入下一次发送（不另发命令）。
- **兼容与门控边界**：
  - 缺 `allocate` 的档 = 无加点目标（`allocate: []`），升级只发点不加点。
  - 门控只作用于**加点结算与玩家面板**；AI 决策面板仍列出全部属性，因此对 NPC 可达目标设门控时，AI 误选未启用目标 = 整步拒绝（与其它非法标记同口径）——作者应避免对 NPC 目标设门控，或在提示词里说明。

### 2.5 数值形态约定（作者按形态声明，框架不校验）

加点只落 `origin` 或 `real`，数值按用途分三种形态：

- **资源型**（HP/MP）：`origin` 是加点落位、`max` 从动（由 `origin` + buff 结算）、`current` 是运行值；GM 直调只应作用于 `current`（`max` 从动后引擎天然拒写；`origin` 不进 GM 视图，靠注入/提示词约束，不做引擎硬约束）。
- **不可加成长型**（如年龄）：`origin` = 开局值、`current` 从动 = `origin + (世界时钟 − 开局时钟)`。
- **可加成长型**：`origin` 原始值、`theory` 从动（同 `current` 算法）、`real` 是加点落位且游戏里真正生效的变量。
- 目标表只按 `path` 写值，框架不校验三种形态是否配齐。

### 2.6 两个系统 TAG 与两段提示词

- 升级入口与余额播报各由一个独立系统 TAG 门控：
  - **`upgrade`**：标签池 `union` 的 `upgradable` 系统项在 `level.current > level.upgraded` 时并入池，投影层在 `level.upgraded` 末端**常挂**该 TAG（不随条件增删，条件只决定池内是否持有），只门控**升级入口/升级语法段**。
  - **`bonus`**：`has_bonus` 系统项在 `bonus > 0` 时并入池，投影层在 `bonus` 末端**常挂**该 TAG，只门控**余额播报**。
- 两个门控统一复用 `extendAllChains`（向对应末端全部既有渠道链追加 `upgrade` / `bonus`，空集合 `[]` → `[[tag]]`，见 [`./tags-and-abilities.md`](./tags-and-abilities.md) §1.4）——池内持有该 TAG = 放行，不持有 = fail。
- **提示词模块**：
  - `upgrade_notice`：以 `{characters[*].level.upgraded}` 为门控路径，文案只讲升级（`target` 取加点目标 `id`、每点按目标模式的换算生效、可追加 `{"type":"upgrade","allocations":[...]}`、一次处理全部待处理等级、先加点后动作、未启用属性不可加点），**不引用 `bonus` 路径**；
  - `bonus_notice`：以 `{characters[*].bonus}` 为门控路径，有余额 = 「你有未使用的 N 点属性点数，可以在下次升级时使用」、无余额 = 「你没有多余的属性点」，**每回合都注入**；
  - 角色决策模板并列挂 `{{upgrade_notice}}` 与 `{{bonus_notice}}` 两个模块（空模块丢弃）。

### 2.7 技能线（多轮子对话，步内一次提交）

- **配置**：`progression.json` 的 `skillOptions`（缺省 `3`；`0` = 不做技能流程）与 `skillChoices`（缺省 `1`，当前只支持 `1`）。
- **步内顺序**（升级标记存在时）：
  1. 加点（不推进 `upgraded`）；
  2. `rounds = max(0, current − upgraded)`（升级处理前的差值）；
  3. 同一子对话内连续跑 `n` 轮：
     - 每轮 `skill.generate` 生成候选（输入 = 该角色面板/等级/属性/可分配点数 + 全部动作（公共 ∪ 该角色私有）+ 候选数 + **前几轮候选与最终选择摘要**）；
     - 框架校验；
     - 单选或放弃（**玩家** = 界面选择：`Display.skill_choice` 请求/应答，WebUI 实现；CLI/headless 无实现时回落 AI；**NPC** = `character.upgrade` 契约，同样显式携带前几轮摘要）；
     - 记录本轮。
  4. 所有轮结束后把**完整子对话**写进 `result.upgrade.dialogue`（每轮完整 skill/action 定义 + `chosen` + 生成/选择原文），选中的技能/同名动作在该步内整组追加到 `skills` / `actions`，与加点、`upgraded = current` 及该步其它 changes **一次提交**（选择不逐轮落盘；不新增 `seq`，回档/重 roll 天然重跑整步）。
- **重开编辑（step-edit）**：回滚到该升级步后（它成为当前步），折叠面板可逐轮重新生成（预览副本上跑，不写 live）、编辑候选 JSON、用下拉直接改写本轮选择（含「放弃」）、让 NPC 重新输出选择契约；「应用」= 在 `draft` 上反向该步原有技能/动作段 → 按新对话校验并重放 → 替换 `effects` 里的技能段、更新 `result.upgrade` → `commitTruth` 一次提交（`reason=admin_edit`，`revision+1`、不新增 `seq`）；加点/`upgraded`/动作等非技能 `changes` 原样保留。非当前步的面板只读。
- **框架校验**：技能四必需键（`effects` 支持 `string` 或键值映射 `{<效果名>: {effect, group?}}`）+ 可选 `category` schema、技能名角色内唯一（与既有 `skills` 及前几轮已选不重名）、动作定义/公式可编译/路径口径与既有动作一致、动作名 = 技能名、动作名在角色可见作用域内唯一；违规 = 本次生成/应用失败。
- **失败语义**：
  - 单轮生成（含校验）重试一次仍失败 = 该轮记 `note`、无技能，继续下一轮；
  - 选择失败 = 该轮 `chosen: null` + `note`；
  - 放弃 = `chosen: null` 无 `note`；
  - `skillOptions=0` / 无 `progression` / `rounds = 0` 时只加点并直接 `upgraded = current`（不发技能）；
  - 中断走既有停止通道。
- **归档与展示**：`result.upgrade` = `{allocations, spent, remaining, skills?: {rounds:[{options, chosen, note?}]}, dialogue?: {cid, rounds:[{options, chosen, note?, generationRaw?, choiceRaw?}]}}`（无技能流程省略）；历史玩家/角色卡按轮展示升级摘要 + 可折叠子对话面板（当前步可编辑）。

### 2.8 私有动作的提示词注入

- 占位符目录 `private_action_catalog`（落盘路径 `characters[*].actions[*]…`）——`characters` 根的 `cid` 类 TAG 附加使角色只见自己的私有定义。
- `character.decision` 与 `skill.generate` / `character.upgrade` 模板在公共动作目录之外并列注入它；GM 不注入私有（GM 不用动作标记）。

### 2.9 进度相关写权汇总

- **`自由` 字段**：作者变量、`name` / `reaction`、`level.current` / `upgraded`、`bonus`、`location`、`initiative`、`relations`、`long_term_memory`、`tools`、`skills` / `actions`、`world.actions` 及挂载在系统沿途节点下的作者分叉——可经 `generic`（GM deltas / 动作 / 加点）与 `admin`（直编）写。
- **`仅程序` 字段**：`cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`channel_role`、`channel_methods`、`timer`、`appearance`、`world.time` 系统末端及整容器写——只有 `program` 通道可写。
- **特殊写语义**：`level.current` 写入同批结算事件式发点与降级语义；`location` 整体 `=` 校验 `location.name` 非空，其余扩展子字段按模板声明校验。
