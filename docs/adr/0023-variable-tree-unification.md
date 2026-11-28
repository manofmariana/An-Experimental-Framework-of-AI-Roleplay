# 变量树统一：单根单树、四类节点、存在性与修改权

**决定**：

### 根与节点

- 变量空间 = 四个内容根 + 一个程序根。`characters` 是**目录**（键 = CID，值 = 该角色的完整实例树）；`world` 是**单实例树**；`events` / `lores` 是**内容数组**，与变量共用节点模型、路径语法与 TAG 过滤，但结构由代码固定，不开放从动公式与通用写入口；`sys` 是存档元数据，**不进变量树**，路径空间为 `sys.<key>`，只由程序读写。
- **一个根 = 一棵树**：根内不再有「类型化字段 + `vars` 子树」的分层。角色树就是该角色的全部**存储**字段；投影可另带只读系统分支（如 `time`），不落盘、不可写。`characters.json` = `{characters:{cid: tree}}`，`world.json` = `{world: tree}`。`CharacterState` 退化为树的门面：读侧保留 typed 访问器（调度器、进度、动作、技能等消费方零改动），写侧统一收敛到 `writeVars`；门面方法（如 `setVars`）如保留，只能是 `writeVars(program)` 的 typed 包装，不得存在第二条写入实现。
- **节点四类**：容器（命名子节点）/ 目录（键控同类子树）/ 数组（下标元素）/ 末端。目录与数组在声明和手册中显式区分，不互相降级：目录段用键、数组段用 `[n]`；`[*]` 在目录上遍历每个键、在数组上遍历每个下标。目录由声明显式标注（本期唯一目录实例 = `characters`）；键控同类子树必须声明为目录，按位置排列的元素必须声明为数组，不能互相冒充。作者变量通常以容器/数组/末端表达。
- 目录/数组也适用存在性：`characters`（目录）、`relations`（数组）的「必须有」只要求节点存在，空目录/空数组合法。
- 框架字段（`cid`/`name`/…/`world.time`）的声明由代码持有，作为同一棵声明树的一部分并入；世界包模板声明作者变量，不得与框架字段同名。声明树仍是末端身份的唯一出处；`types` 结构别名继续用于数组/目录元素结构复用。`events` / `lores` 的固定结构由代码登记，不走世界包模板。
- `systemTags` 侧车并入末端外壳 `tags`：系统字段末端与其他末端一样携带 `{value, tags, formula?}`，不再有第二份 TAG 存储；`characters.json` 不再出现 `vars` / `systemTags` 键。

### 路径

- **绝对路径**（动作定义、deltas、占位符、直编）：`<root>.<...>`，首段是 `characters` / `world` / `events` / `lores`；`sys` 走 `sys.<key>` 程序路径空间。目录段用键，数组段用 `[n]`，遍历用 `[*]`。例：`characters.C1001.name`、`characters.C1001.relations[0].name`、`characters[*].level.current`、`world.time.h`。
- **根内相对路径**（模板 binds、公式）：省略根前缀，从所属根投影后的树顶起算。角色根公式以该角色树为根（`level.current`、`stats.HP.origin`、只读 `time.h`）；世界根公式以 `world` 为根（`time.h`）。公式不跨根取数。
- `[n]` 是精确下标；`[*]` 是遍历（目录 = 每个键、数组 = 每个下标）。`[*]` 只用于读取/从动/附加解析，**写路径不接受通配**。只读 `time` 只进入公式与 TAG condition 的求值作用域（`time.h` 等），**不新增绝对路径**：占位符/动作/加点/直编的路径空间里不存在 `characters.<cid>.time.*`；写时钟只走 `world.time` 的程序通道。
- `{cid}` / `{actor}` / `{target}` 是**模板键名占位**，不是路径语法：装配/执行前替换为具体键（CID / 行动者 / 目标），替换完成后才进入路径解析；它们不与 `[n]` / `[*]` 并列，也不产生遍历。例：`progression.json` 的 `characters.{cid}.stats.HP.origin`、动作输入的 `characters.{actor}.stats.HP.current`。
- 不再有 `vars.` 层级与旧路径别名：写 `characters.C1001.name`，不写 `characters.C1001.vars.name`。所有旧路径（模板、占位符、动作、`expPath` / `allocate.path`、deltas、直编）按新路径一次性切换，不保留兼容别名。
- 路径必须解析到已声明的末端或容器/目录/数组；无法解析 = 拒绝。末端字段选择子（`.value` / `.tags`）沿用既有口径（`DESIGN.md` §3.4），不改变两种路径形态。

### 末端态、存在性与修改权

节点类别之外，还有三个相互正交的维度：

| 维度 | 取值 | 回答的问题 |
|---|---|---|
| 末端态 | 普通 / 从动 | 值从哪来 |
| 存在性 | 可缺 / 必须有 | 能不能缺 |
| 修改权 | 自由 / 仅程序 | 谁能写 |

- **末端态**：
  - 普通：值存储，按修改权写入。
  - 从动：带 formula（`expr` / `union` / `scan`，既有形态见 `DESIGN.md` §3.4、ADR 0017），由整根级联维护。**任何写入通道不接收对从动末端的手写值**；直编提交里的从动值不落账，级联重算覆盖。从动末端的修改权必然是「仅程序」，但「仅程序」不必然从动——「是否从动」单独成列，用来区分「算出来的」与「机制独占但手写」的字段。
  - 从动可以是「可缺」或「必须有」：存在性只要求末端是否存在，值由级联写；「可缺」的从动只在实例存在时参与级联。
- **存在性**：
  - `optional`（可缺）：实例可以缺；缺 = 无值，不报错。作者变量默认「可缺」；模板可显式声明「必须有」。
  - `required`（必须有）：装配（新档）/ 续档（迁移后）/ 直编后必须存在；缺失 = 拒绝并报路径。它只约束存在，不约束值与修改权；允许 null 的字段在声明上显式 nullable（`channel`、`timer`、`initiative.value`、`initiative.group`）。
  - 存在性对四类节点都成立：容器/数组/目录的「必须有」只要求节点存在（空容器/空数组合法）。
- **修改权**：
  - `自由`：GM deltas（若提示词告知）、动作 effects、加点、直编都可写；是否真的让 GM 写，由作者在注入面决定。
  - `仅程序`：**通用写入与直编都拒绝**，只有程序专用通道能写——`setVars` / `setClock` / 升级账本 / 技能线等。建角与存档迁移也属于程序通道。
  - 「仅程序」是修改权，不是末端态；一个字段可以同时是「必须有 + 仅程序」（如 `timer`）或「必须有 + 自由」（如 `initiative`、`name`）。
- **三通道**：`generic` = GM deltas / 动作 effects / 加点；`program` = 调度、升级账本、技能线、建角、迁移等机制写；`admin` = 状态直编。`自由` = `generic` / `admin` 可写；`仅程序` = 只有 `program` 可写。
- **落地三组（作者变量按「是否从动」再分）**：

  | 类别 | 存在性 | 修改权 | 例 |
  |---|---|---|---|
  | 作者变量 | 可缺（模板可声明必须有） | 自由；声明 formula 后为仅程序（级联） | `stats.HP.current` / `stats.HP.max` |
  | 框架资料字段 | 必须有 | 自由 | `name`、`level`、`bonus`、`location`、`relations`、`long_term_memory`、`initiative` |
  | 框架机制字段 | 必须有 | 仅程序 | `cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`timer`、`world.time`、`appearance` |

  完整字段表见附录 B。
- **校验点**：

  | 时机 | 必须有缺失 | 写仅程序字段 |
  |---|---|---|
  | 装配（新档） | 拒，报路径 | 建角/初始化的程序写可；外部通道拒 |
  | 续档（迁移后） | 拒，报路径 | 迁移的程序写可；外部通道拒 |
  | 直编 | 删除拒；可补齐 | 拒 |
  | 通用写入 | 可写（物化） | 拒 |
  | 程序写 | 可写（物化） | 可写 |

  直编删除「必须有」= 拒绝；直编可以补齐缺失的「必须有」以修复树。`program` 可写「自由」与「仅程序」；从动末端仍只由级联写，程序也不接收对从动末端的手写调用。
- **仅程序字段（通用写入与直编拒绝）**：
  - `cid`、`isPlayer`（身份；建角/建档/迁移由程序写入）。
  - `acted`、`action_used`（回合/行动顺序闸）。
  - `group`、`channel`（调度分组/频道）。
  - `timer`（到期时刻，只由 GM span 折算）。
  - `world.time` 整体（时钟，只由调度 `setClock` 推进）。
  - `appearance`（程序维护的在场位）。
- **自由字段（通用写入可写，若作者在注入面暴露）**：作者普通变量、`name` / `gender` / `age` / `personality` / `reaction` / `omniscience`、`relations`、`long_term_memory`、`level.current` / `level.upgraded`、`bonus`、`location`、`initiative`、`skills` / `actions`、`world.actions`。`level.upgraded` / `bonus` 不再由机制独占；是否让 GM 写，由作者在注入面决定。
- **单一写入口** `writeVars(root, path, op, value, channel)`：
  1. 解析声明（路径存在、节点类别、末端态、存在性）；
  2. 校验值（`valueType` / nullable / 名称集合等既有口径）；
  3. 从动拒写；
  4. 修改权：`仅程序` 字段在 `generic` / `admin` 通道拒绝，`program` 放行；
  5. 存在性：`admin` 删除「必须有」拒绝；`generic` / `program` 对缺失的「必须有」可物化；
  6. 落账（`{path, before, after}` VarChange，随步提交）；
  7. 整根级联。
  - 引擎写 `level.*` / `time.*` 也走这条入口；不存在「程序专用旁路」。
  - 直编是批量写入：同一入口逐路径校验，提交时每根只级联一次；「整体替换」不改变单路径写入语义。
  - 落账 / 提交 / 回溯沿用 `DESIGN.md` §5.3 / §5.4 的 Generation 与 commit 通道，不新增第二套账本。

### 从动求值与级联

- 从动求值作用域 = **所属根投影后的整棵树**：系统字段与其他末端一样在作用域内；投影另带只读的 `time` 分支（`time.{y,m,d,h,min}`，来自 `world.time`，不落盘、不可写）。因此角色根公式可绑 `level.current` 与 `time.h`，世界根公式可绑 `time.h`；绑定是根内相对路径，不跨根。
- TAG condition 的变量求值与从动公式共用同一作用域。这消除两处静默失效：①公式绑系统字段读不到（声明里有、实例取值域里没有）；②条件求值按并入系统分支后的根解析路径，却从作者子树取值。
- 任一写入（任何通道，含程序写 `level.*` / `time.*`）后，对该根做整根级联：按声明依赖图拓扑序重算全部从动末端；值变则写回并追加 VarChange 到同段 changes。不做细粒度失效分析（从动集合小）。既有语义见 `DESIGN.md` §3.4；本条只是把作用域扩到投影后的整棵树、把程序写纳入同一触发。
- 只读 `time` 投影是全局系统输入：`setClock` 写 `world.time` 后，除 world 根级联外，对声明了 `time` 绑定的角色根也做一次级联；`time` 绑定不进入普通跨根依赖图，由调度器统一触发，仍不开放任意跨根公式路径。
- 依赖必须在声明期可解析、同根、无环；跨根 / 成环 / 穿越末端 = 装配期拒绝。运行期依赖末端无实例：`optional` 依赖按「无值」跳过该从动重算（保持现值）；`required` 依赖缺失先被存在性校验拒绝，不应到达求值。

### 旧内容删除

- 删除 `vars.` 前缀与路径别名：角色树字段直接在 `characters.<cid>.*`；不再有 `characters.<cid>.vars` 层，也不保留旧路径的兼容解析。
- 删除 `systemTags` 侧车：末端外壳 `tags` 是唯一 TAG 存储。
- 删除 `SYSTEM_CHAR_KEYS` 的多语义复用：不再用一张「系统键集」同时承担声明并入、实例拒收、写权判定、侧车路径校验；这些职责分别由声明树、存在性表、修改权承担。
- 删除独立的不可写名单/不可变档：机制字段统一为「仅程序」修改权，身份字段也在其中；不再有第三种写权。
- 删除 `perPoint` legacy：`allocate.targets` 是加点目标的唯一来源；缺 `allocate` = 无目标（不再按 `stats.origin` 展开）；`perPoint` 字段不再解析，旧档迁移时丢弃。
- 删除 Web 侧手写系统声明镜像与第二份投影：Web 只消费服务端下发的声明树与实例树，不再维护 `system-char-decl` 式常量、`SYSTEM_WORLD` 镜像或前端 `projectionOf` 回写映射。
- 删除 `characters.json` 的 typed 顶层布局与 `vars` / `systemTags` 键；旧存档按下一节一次性迁移。

### 存档迁移

- 升 `SAVE_SCHEMA_VERSION` 一版；新旧格式不长期共存，新提交只写新 schema。
- 读档检测旧版本 → 内存迁移 → 新 schema 与「必须有」校验 → 首次提交写新版本。迁移失败 = 拒绝加载并报路径，不做部分加载。
- 迁移内容：
  - 角色 `{...typed, vars, systemTags}` → 单树：typed 字段与 `vars` 合并为一棵树；`systemTags` 的每个路径写入对应末端外壳 `tags`；`vars.actions` / `vars.skills` 提到根 `actions` / `skills`；`initiative: null` → `{value: null, group: null}`（容器必须有，两末端值可为 null）。
  - `world.json` 保持 `{world:tree}`，补齐 `time` 的「必须有」字段；缺 `periods` 补默认时段（白天/夜晚，与既有 `defaultWorldTimeInstance` 一致）。
  - 档内路径字符串（`prompts.json` 的占位符路径、动作定义、`progression` 的 `expPath` / `allocate.path`）把 `characters.{cid}.vars.` / `characters[*].vars.` 重写为 `characters.{cid}.` / `characters[*].`；`world.*` 不变；无法重写的路径 = 迁移失败。
  - 旧 `perPoint` 丢弃；旧 `allocate` 缺失 = 无目标。
- 迁移器按 `program` 通道写机制字段（`cid` / `isPlayer` / 调度字段 / `world.time`）；迁移后校验「必须有」是否存在。外部通道不参与迁移写。
- 世界包基线（`data/assets/{setId}/`）不迁移：作者按新模型更新；旧包装配期按新声明 / 路径校验拒绝。

**落地分期**：本 ADR 只定模型与验收口径，排期与逐期验收见 `ROADMAP.md` 的「变量框架重构」一节（阶段 1–4，内部编号，不改全局 P 编号）。

**为什么**：

- **作者视角**：作者日常只做四件事——设计声明树、写初始值、写技能/动作、写公式。统一后他看到的是**一棵树**：所有字段在一处，四类节点有明确标记，末端标出「普通 / 从动」和「可缺 / 必须有 / 自由 / 仅程序」；他只需记**两种路径**（绝对 / 根内相对）和两条下标规则；装配期就能得到路径级错误，而不是运行期静默失败。当前的系统分支 / `vars` 分层、系统键集、高级模式、机制账本等口径，把「字段属于谁」「能不能缺」「能不能改」「值从哪来」混在多个开关里，作者必须同时记住多套规则。
- **存在性为什么独立**：当前代码用一张 `SYSTEM_CHAR_KEYS` 同时回答「声明是否并入」「实例是否允许」「写权是否开放」「侧车路径是否合法」，再用高级模式、写权分档、逐字段特例补充。这是四个不同问题：节点怎么长、值从哪来、能不能缺、谁能写。把存在性拆成「可缺 / 必须有」后，「必须有」不再被误读为「只读」，也不会与「仅程序」混为一谈：前者只要求存在，后者只限制写权。
- **「从动」与「仅程序」是两件事**：从动 = 值由公式算，任何手写值都不接收；仅程序 = 手写通道（通用与直编）不接收，程序专用通道可写。从动末端的修改权必然是仅程序，但仅程序字段不一定从动（`timer`、`cid` 都是手写的机制值）。手册用「是否从动」单独一列，作者才能判断一个字段该改公式、改程序还是改注入。
- **权限 = 注入 + 仅程序**：框架不对 GM 做机制层内容审查；GM 能写什么，取决于作者在提示词/占位符里暴露了哪些路径与语法。唯一机制闸是「仅程序」字段（会破坏调度/身份的不变量）与「必须有」存在性。这保留作者对世界规则的完全控制，也意味着注入不是安全边界：作者把路径写进提示词，就等于允许 GM 写它。`level.upgraded` / `bonus` 是自由字段，是这一取舍的直接结果——它们是内容账本，不是调度/身份不变量；作者若不想让 GM 伪造，就不要暴露。
- **单一写入口**：三通道共用一条校验/落账/级联管线，程序写不能绕过从动/仅程序/存在性，直编也不会形成第二套语义。引擎写 `level.*` / `time.*` 走同一入口，级联触发条件只有「有写入」一个，不再有「系统字段变化不触发级联、靠专用通道补」的特例。
- **整根级联 + 投影作用域**：从动集合小，整根重算比细粒度失效分析简单且可审计；作用域取投影后的整棵树，公式和 TAG condition 看到同一份字段，系统字段不再「声明里有、取值域里没有」。这直接消掉两处静默失效，代价是每次程序写也要跑级联。
- **单树 + 门面**：持久化只有一棵树，作者/编辑器/校验/手册生成器只有一个数据源；`CharacterState` 门面让调度器等读侧零改动，迁移成本集中在写侧和路径字符串。相比「树 + 第二份投影」，少一份漂移源（Web 镜像、`systemTags` 侧车、系统分支投影）。
- **目录与数组分开**：键控与下标是两种寻址语义：`[*]` 在目录上遍历键、在数组上遍历下标；目录的「键」是身份（CID），数组的「下标」是位置。当前 `characters` 根枚举键、数组枚举下标，已经出现两套通配语义；显式区分后，声明、路径、写权、手册都只有一套解释。
- **一次性迁移、不做双格式**：预发布阶段没有长期兼容包袱；双格式会让声明/路径/写入口长期保留两套分支，违背「单一出处」。一次性迁移 + 迁移后严格校验，把风险集中在一次可测试的操作上。
- **删除 `perPoint` / Web 镜像**：`perPoint` 是旧口径的第二套加点语义；Web 镜像/第二份投影是同一份系统声明的第二份维护面。两者都是「同一内容出现两次」，与治理纪律冲突；删除后加点只有 `allocate.targets` 一个来源，声明只有服务端一个来源。

**代价**：

- **改动面大**：模板、占位符、动作定义、`progression` 路径、deltas、直编、Web 编辑器、测试、世界包全部要切换到单树路径；不保留兼容别名，任何遗漏都会在装配/写入时拒绝（这是有意的，但迁移期会很吵）。
- **存档迁移风险**：升版 + 一次性迁移意味着旧档只有一次机会；迁移逻辑要覆盖 typed 字段、`systemTags`、`vars.actions` / `skills`、`initiative: null`、档内路径字符串、`perPoint` 丢弃。迁移失败 = 拒载，没有双格式回退；需要用代表性旧档做回归。
- **存在性校验的副作用**：作者可能把太多字段声明为「必须有」，导致旧档 / 直编大量拒绝；错误信息必须带路径，否则作者难以定位。
- **门面间接层**：`CharacterState` 的 typed 访问器要跟声明树保持同步；读侧零改动，写侧仍要逐处改到 `writeVars`，迁移不是纯自动的。
- **级联成本**：程序写（调度每步的 `acted` / `timer` / `appearance`、`setClock`、升级账本）也会触发整根级联；从动集合小，但高频写下的成本需要实测。时钟推进还要额外级联声明了 `time` 绑定的角色根。若性能不可接受，只能优化实现，不能退回「程序写不触发级联」的第二语义。
- **`level.upgraded` / `bonus` 可被 `generic` 写**：失去「机制账本不可伪造」的机制保证；作者必须用注入面约束。这是权限模型简化的代价。
- **先攻可被直编 /（提示词告知时的）GM 改**：组内行动顺序可被手工调整，这是有意的管理员权力；作者若不想让 GM 调顺序，就不要在注入面暴露 `initiative`。
- **身份字段归「仅程序」**：`cid` / `isPlayer` 不再有「任何通道都拒」的硬闸，程序误写会断引用；身份不变量由程序自身（建角/迁移）守，不再由写权兜底。
- **`world.time` 仅程序**：直编不能改时钟，调试时间只能走程序/迁移通道；作者不能靠直编调时间。
- **手册生成器在 P4**：在生成器落地前，作者手册只能靠 ADR 附录样张；声明树/路径变更期间文档会滞后，需要人工同步。
- **删除 `perPoint` legacy**：旧世界包若没有 `allocate.targets`，加点目标为空；作者必须补目标表，否则升级只能发点不能加点。

## 附录：作者手册样张

> 本附录是 ADR 内的手册样张，不是独立手册文件；机制定义以 `DESIGN.md` §3.4 / §3.5 / §3.6 与 ADR 0021 / 0022 为准。样张只演示作者日常写法。

### A. 一棵树、四类节点、末端两态

```
characters                 目录（键 = CID）
└─ C1001                   角色实例树
   ├─ cid                  required 仅程序 普通
   ├─ name                 required 自由   普通
   ├─ level                required 自由   容器
   │  ├─ current           required 自由   普通
   │  └─ upgraded          required 自由   普通
   ├─ initiative           required 自由   容器（value/group 可 null）
   │  ├─ value             required 自由   普通（nullable）
   │  └─ group             required 自由   普通（nullable）
   ├─ appearance           required 仅程序 普通
   ├─ relations            required 自由   数组
   │  └─ [0]              容器（cid/name/impression）
   ├─ stats                optional 自由   容器（作者声明）
   │  └─ HP
   │     ├─ origin         optional 自由   普通
   │     ├─ max            optional 仅程序 从动
   │     └─ current        optional 自由   普通
   └─ skills               optional 自由   数组（作者声明）
world                      单实例树
├─ time                    required 仅程序 容器（y/m/d/h/min + periods）
└─ actions                 optional 自由   数组（作者声明）
events / lores             内容数组（固定结构，非变量语义）
```

- **四类节点**：容器（`level`）/ 目录（`characters`）/ 数组（`relations`、`skills`、`world.actions`、`events`）/ 末端（`name`、`level.current`）。目录用键，数组用下标；`[*]` 在目录上遍历键、在数组上遍历下标。
- **末端两态**：普通（手写/可写）/ 从动（有公式，算出来的，任何通道不接收手写值）。
- **存在性**：`optional`（可以没有）/ `required`（必须有）。
- **修改权**：`自由`（GM deltas 若被告知、动作/加点、直编都可写）/ `仅程序`（通用写入与直编都拒，只有程序专用通道可写）。从动末端必然是「仅程序」，但「仅程序」不必然从动。
- **只读时间投影**：公式与 TAG condition 的求值作用域另含 `time.{y,m,d,h,min}`（来自 `world.time`，不落盘、不可写）；占位符路径空间不新增 time 分支。写时钟仍只走 `world.time` 的程序通道。

### B. 框架字段表（存在性 / 修改权 / 是否从动）

| 路径 | 存在性 | 修改权 | 是否从动 |
|---|---|---|---|
| `characters.<cid>.cid` | 必须有 | 仅程序 | 否 |
| `characters.<cid>.isPlayer` | 必须有 | 仅程序 | 否 |
| `characters.<cid>.name` / `gender` / `age` / `personality` / `reaction` / `omniscience` | 必须有 | 自由 | 否 |
| `characters.<cid>.level.current` / `level.upgraded` | 必须有 | 自由 | 否 |
| `characters.<cid>.bonus` | 必须有 | 自由 | 否 |
| `characters.<cid>.location.name` / `location.level` | 必须有 | 自由 | 否 |
| `characters.<cid>.relations` | 必须有 | 自由 | 否 |
| `characters.<cid>.long_term_memory` | 必须有 | 自由 | 否 |
| `characters.<cid>.acted` / `action_used` | 必须有 | 仅程序 | 否 |
| `characters.<cid>.group` | 必须有 | 仅程序 | 否 |
| `characters.<cid>.channel` | 必须有（值可 null） | 仅程序 | 否 |
| `characters.<cid>.initiative` | 必须有（value/group 可 null） | 自由 | 否 |
| `characters.<cid>.timer` | 必须有（值可 null） | 仅程序 | 否 |
| `characters.<cid>.appearance` | 必须有 | 仅程序 | 否 |
| `world.time` | 必须有 | 仅程序 | 否 |

说明：
- `world` 根、`characters` 目录、`events` / `lores` 数组均为「必须有」（空合法）；`level` / `location` / `initiative` 容器必须有，其下末端按各自行。修改权通常针对末端/元素、不单独设在容器上；`world.time` 例外——整棵子树仅程序。
- `initiative` 容器必须有，`value` / `group` 两末端为 number 且值可为 `null`（null = 未投先攻，不是末端缺失）；容器不能被直编整体删除，两个末端可被通用写入（提示词告知时的 GM deltas / 动作 / 加点）与直编修改。
- `channel` / `timer` 的末端必须有，值可为 `null`。
- `world.time` 含 `y/m/d/h/min` 五末端 + `periods` 数组，`periods` 可为空数组；整体仅程序，`program` 只允许 `setClock` 写锚，`periods` 由程序/迁移写。
- `appearance` 是程序维护的在场位，归「仅程序」。
- 角色根与 world 根的求值投影另含只读 `time` 分支（来自 `world.time`，不落盘、不可写），不占上表行；`time` 的数据归属仍是 `world.time`。
- 作者变量：默认「可缺 + 自由 + 否」；声明 formula 后 = 「可缺 + 仅程序 + 是」；模板可把存在性改为「必须有」。
- `attachtags` / `tags` 是 character 根的两个保留名（`DESIGN.md` §3.4、ADR 0016），由作者模板声明（框架不把二者列为强制字段；未声明 = 该世界不使用 TAG 池）——若声明：`attachtags` = 自由 + 否（普通 string_list，GM 挂 TAG 的直写点）；`tags` = 仅程序 + 是（union 从动池）。升级/余额的 TAG 门控与角色 TAG 过滤都读 `tags` 池。
- `skills` / `actions` / `world.actions` 是作者声明的普通数组（可缺 + 自由 + 否），除非作者给元素或子树加 formula。

### C. 路径语法

只有两种形态：

| 形态 | 用在哪 | 例 |
|---|---|---|
| 绝对路径 | 动作定义、deltas、占位符、直编 | `characters.C1001.stats.HP.current`、`characters[*].level.current`、`world.time.h` |
| 根内相对 | 模板 binds、公式 | 角色根：`level.current`、`stats.HP.origin`、只读 `time.h`；世界根：`time.h` |

规则：
- 首段 = 根：`characters` / `world` / `events` / `lores`；`sys` 是程序路径空间（`sys.<key>`），不参与变量树。
- 目录段用键：`characters.C1001...`；数组段用 `[n]`：`relations[0].name`、`skills[1].name`；遍历用 `[*]`：`characters[*].level.current`、`relations[*].cid`。
- `[*]` 只读不写；写路径不得含 `[*]`。
- `{cid}` / `{actor}` / `{target}` 是**模板键名占位**，不是路径语法：`characters.{cid}.stats.HP.origin` 在装配前替换为 `characters.C1001...`；`{actor}` / `{target}` 在执行前替换。它们不产生遍历，也不与 `[n]` / `[*]` 混用。
- 没有 `vars.`：写 `characters.C1001.name`，不写 `characters.C1001.vars.name`。
- 末端 `.value` / `.tags` 选择子沿用既有口径；不改变上面的两种形态。

### D. 三个配方

**1. 资源型（HP/MP）**

```
stats.HP
├─ origin    number   optional 自由   普通   // 加点落位；不进 GM 视图
├─ max       number   optional 仅程序 从动   // max = origin + buff
└─ current   number   optional 自由   普通   // 运行值；GM 直调
```

- `max` 带 formula，任何写入通道拒写；GM 只应改 `current`。
- `origin` 是普通末端，但默认不暴露给 GM（靠注入/提示词约束，不是引擎硬约束）。
- 加点目标指向 `characters.{cid}.stats.HP.origin`。

**2. 可加成长型**

```
stats.STR
├─ origin    number   optional 自由   普通   // 原始值/开局值
├─ theory    number   optional 仅程序 从动   // theory = origin + (世界时钟 - 开局时钟)
└─ real      number   optional 自由   普通   // 加点落位与游戏内生效值
```

- `theory` 是从动，按当前世界时间与开局锚求值（`theory = origin + (当前时间 − 开局时间)`；`time.h` 等来自只读 `time` 投影）；`real` 是普通末端，加点写它。
- 加点目标指向 `characters.{cid}.stats.STR.real`；`theory` 只读，用于展示/对照。
- 公式只写根内相对路径；`time.h` 是根内只读投影，不写成跨根绝对路径。

**3. 门控型（加点目标 + `gate`）**

```json
{
  "allocate": {
    "targets": [
      {
        "id": "mag",
        "path": "characters.{cid}.stats.MAG.real",
        "label": "魔力",
        "mode": { "kind": "fixed", "value": 1 },
        "gate": { "tags": ["法师"], "minLevel": 3 }
      }
    ]
  }
}
```

- `gate.tags` 的每个名称都必须在角色 `tags` 池中；`gate.minLevel` 要求 `level.current` 达到门槛。
- 任一目标锁定 = 整个升级步拒绝；加点目标表语义见 ADR 0022，不在本样张重复。此处 `mode.kind: "fixed"` 是加点模式的既有取值（固定增量），与存在性 / 修改权无关。

### E. 五类常见装配期报错

1. **路径不存在**：`characters.C1001.stats.MP.maxx`（拼错/未声明）。报「路径不存在」+ 路径。
2. **类型不符**：`characters.C1001.level.current` 写 `"3"`（number 末端写 string）；`relations[0]` 缺 `cid`；数组元素结构与声明不符。
3. **从动不可写**：delta / effects / 直编写 `characters.C1001.stats.HP.max`（带 formula）。报「从动末端拒写」。
4. **写仅程序字段**：`generic` 或直编写 `characters.C1001.timer` / `world.time.h` / `characters.C1001.group`。报「仅程序字段，当前通道拒绝」。
5. **目录与数组混用**：`characters[0]`（目录用键）、`relations.C1001`（数组用下标）、写路径含 `[*]`、对目录用 `[n]`。报「目录/数组寻址不符」。

存在性补充（不属于上述五类）：
- **「必须有」缺失**：直编删除 `characters.C1001.name` 或 `world.time.periods`；报「必须有字段缺失」+ 路径。

### F. 如何告诉 GM 能写什么

权限 = 注入。作者在提示词里列出可写路径与示例；框架只挡「仅程序」字段与「必须有」存在性，不挡其余路径。样例：

```
本回合你可以用 deltas 修改以下变量（只列可写项；未列出的路径不要写）：

- 角色 HP：characters.C1001.stats.HP.current（number，= / += / -=）
- 角色经验：characters.C1001.exp（number，+=）
- 角色标签：characters.C1001.attachtags（string_list，全量替换）
- 地点：characters.C1001.location（容器，整体 =；name 非空、level ≥ 0）
- 世界天气：world.weather（string，=）

不要写：characters.<cid>.cid / isPlayer（身份）、timer / group / channel /
acted / action_used / appearance（调度/在场）、world.time（时钟）。

输出格式：{"deltas":[{"path":"characters.C1001.stats.HP.current","op":"-=","value":12}]}
```

- 这是提示词契约，不是安全边界：作者把路径写进注入，就等于允许 GM 写它；没写进注入的路径，GM 仍可能猜中，框架只在「仅程序」字段上兜底。
- 想让某字段「只读但可见」，不要放进 deltas 示例；想让某字段「通用与直编都不可写」，把它声明/归类为「仅程序」（框架机制字段，或作者从动变量）。
