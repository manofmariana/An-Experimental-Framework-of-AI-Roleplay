# TAG 系统与行动能力池

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§3.5`）｜参考：[GLOSSARY.md](../GLOSSARY.md) · [VARIABLES.md](../VARIABLES.md) · [ADR 0007](../adr/0007-tag-level-algebra.md) · [ADR 0028](../adr/0028-remove-tag-registry.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · [变量与数值规则](./vars-and-rules.md) · **TAG 与行动能力** · [时间与调度](./scheduler-and-lifecycle.md) · [真相与运行时](./truth-and-runtime.md) · [前端架构](./frontend.md)

---

## 1. TAG 系统（选择层）（原 §3.5）

### 1.1 等级代数与 1–20 级硬范围

TAG 是内容可见性的判定通货。内容侧挂载 `{name, level}`：同级 = `∨`（或）、跨级 = `∧`（与），空组无约束，无 TAG = 恒通过（见 [`../adr/0007-tag-level-algebra.md`](../adr/0007-tag-level-algebra.md)）。

等级硬范围为 `1–20`，按功能划定四段：

| 等级段 | 名称 | 规则与约束 |
|---|---|---|
| `1 .. P` | 感知层 | `vars-template.json` 可选 `perceptionLevels = P ∈ 1..5`（默认 `1`）；`LV1` 为本能感知通道（`vis` / `aud` / `cid` 等），`LV2..P` 可选全局必备进阶感知，允许留空 |
| `(P+1) .. 15` | 普通认知层 | 从 `P+1` 起步连续向上垒筑，不同认知途径同级取 `∨`，严禁按知识品类拆频段 |
| `16–19` | 叙事全知与世界级秘密储备 | 承载世界观内多档叙事全知穿透阶梯（后台角色虚拟挂载 `fappear@19`） |
| `20` | 系统全知强制独占 | 仅面向 GM、正文渲染与状态栏全知视图；**严禁任何双侧/作者/GM TAG 写入 `20` 级**（作者与写通道合法等级为 `1..19`），且 **`20` 级恒不可被 `detags` 剥离** |

### 1.2 双侧解耦与四象限正负对称

- **对象侧**（值类型 `tag_object_list`，纯名集合，兼容 `string_list`）：
  - 正向 `attachtags`（角色根 / 装备 / 技能 / 状态）；
  - 负向 `removetags`（可选，根与任意 `attach` 子树递归收集）；
  - 最终有效持有池统一正名为 **`has_tag`**（`union` 从动公式 `= (⋃ attachtags ∪ sys) \ (⋃ removetags)`，不占用 `tags`）。
- **内容侧**（值类型 `tag_content_list` / `tag_list`，元素 `{name, level}`）：
  - 正向 `tags`；
  - 负向移除 `detags`；
  - **全类型实例节点**（角色根、世界根、容器、数组元素、字典条目、末端）均支持不占业务键名的隐藏内容侧 `tags` 与 `detags` 槽。
- **保留键与实例元槽**：
  - `RESERVED_CHILD_KEYS` = `{"value", "tags", "detags", "formula", "ref", "active_when"}`（全容器统一生效）；
  - `INSTANCE_META_KEYS` = `{"tags", "detags", "ref", "active_when"}`（状态栏、直编树与占位符路径选择器自动跳过，不作业务键呈现）。

### 1.3 `vars-tags.json` 分层附加与自顶向下合并/剥离

- `vars-tags.json` 每节点成对支持 `tags` 与 `detags`（等级 `1–19`）。
- `array` / `map` 节点除整型挂载 `{tags?, detags?, array|map}` 外，支持 `element.children` 细粒度按子字段挂载/移除。
- `resolveAttachLayers` 保留逐层 `{tags, detags}`，`mergeAttachMounts` 经 `applyTagDelta` 自顶向下依次叠加模板与实例的 `tags`、扣除 `detags`（`20` 级硬保护）。
- 该分层剥离语义自然支持不透明容器 + 发光体、角色公开经历与隐身角色等范式。

### 1.4 自由开放词表、内置协议常量与双全知求值契约

- **自由开放词表**：TAG 无需预登记，任何非空字符串天然可用（变量挂载、对象侧池、占位符 `branches.tokens` 与过滤求值均直接按名匹配）。
- **内置协议常量**（`src/tags/registry.ts`）：
  - `TAG_CATEGORIES`：固定 `["cid", "channel", "location"]`；
  - `SYSTEM_TAG_NAMES`：含 `aud` / `vis` / `A` / `V` / `fappear` / `全知` / `系统全知` / `强制全知`（`系统全知` 的兼容别名）/ `upgrade` / `bonus` 与三个开放类别同名记号；
  - 经 `GET /api/framework` 下发 `systemTags` 与 `tagCategories` 供前端补全建议（纯 UI 提示，不限制自由输入）。
- **双全知求值契约**（`evaluateTagFilter`，纯逻辑零 IO）：
  - **叙事全知**：`omniscience` 权重 `0..19`，覆盖 `<= N` 级非空组，永不触及 `20` 级；
  - **系统全知**：`系统全知` 独占 `20` 级；GM / 正文 / 状态栏全知视图持权重 `19` + `系统全知`，穿透全部 `1–20` 级；
  - **进度门控挂载等级**：`P + 1`（默认 `2` 级，见 [`./vars-and-rules.md`](./vars-and-rules.md) §2.6）。

### 1.5 `.tags` / `.detags` 写通道与非法 TAG 清洗

- **写通道**：`writeVars` 开放 `<任意合法路径>.tags` 与 `<任意合法路径>.detags`（含根自身），支持 `=` / `+=` / `-=`，经 `VarChange` 完整可回溯；`仅程序` 末端拒写。
- **等级与系统全知禁区**：全通道硬拒 `20` 级及越界等级；对象侧禁写 `系统全知`。
- **CID 形态防手误校验**：`cidInstances` 存在时对 CID 形态名（`/^C\d+$/`）执行现存角色集校验：
  - `generic`（GM）通道：自动静默清洗未知 CID 与已被模板/上级等价覆盖的冗余条目，不污染实例；
  - `admin` / `program` 通道：保持严格报错校验。

### 1.6 四根过滤统一收进引擎

- `events` / `lores` / `characters` / `world` 四大内容根同构——末端一律 `{value, tags, detags?, formula?}` 外壳。
- 投影层按 `resolveAttachLayers` + `mergeAttachMounts` 逐层合成有效 TAG 后过 `evaluateTagFilter`（后台角色虚拟挂载 `fappear@19`，自豁免）。
- 管线接线详见 [`./activations-and-prompts.md`](./activations-and-prompts.md) §3.1。

---

## 2. 出向行动能力池与返回侧硬校验（原 §3.5 · `src/vars/abilities.ts`）

### 2.1 可选全局能力注册表（`abilities.json`）

- 世界包可选文件 `abilities.json`（档内副本 = `sys.abilitiesRegistry`），结构：
  `{ abilities: { <id>: { description? } }, channels?: { <channelId>: { description?, required_abilities } } }`。
- 覆盖核心输出通道与系统标记：`dialogue` / `action` / `inner` / `contact` / `wake` / `leave` / `confirm` / `gm_request` / `upgrade`。
- 缺文件 = 空注册表（对不含能力配置的世界包零影响）。
- 配置了非空 `channels.*.required_abilities` 时，装配期 `parseSys` 要求模板声明 `character.has_abilities`。
- `abilities.json` 同时作为附加骰聚合算子 `dice_sum`（`abilities` / `ability_field`）与动作期 `matched.<relPath>` 按能力动态分流的标准能力词表（`parseVarsTemplate` 接收非空能力注册表时校验 `dice_sum.abilities` 已注册）。
- 同步提供 `GET/PUT /api/world/abilities` 与 `packDiff` 比对。

### 2.2 一等值类型 `ability_list` 与 `union` 对称差集

- 角色根、装备、技能、持续状态可声明正向 `attachabilities` 与负向 `removeabilities`（`ability_list`）。
- 角色根从动池：`has_abilities = (⋃ attachabilities) \ (⋃ removeabilities \ ⋃ ban)`（`union` 支持显式 `{ ban }` 负向项，不支持 `sys` 项）。
- 写通道校验：`admin` 严格校验注册表，`generic` 静默清洗野能力名。

### 2.3 动作 `required_abilities` 与 TAG 后二次纯与过滤

- 动作定义支持可选第 9 键 `required_abilities`（`ability_list` / `string_list`，缺省 `[]`，编译期校验注册表）。
- `readActionScope` 过滤流程：
  - **公共动作**：先 TAG 过滤，再执行 `required_abilities ⊆ has_abilities` 纯与过滤；
  - **私有动作**：跳过 TAG 过滤，同样执行 `required_abilities ⊆ has_abilities` 纯与过滤。

### 2.4 统一注入与返回侧硬校验

- **注入与前端联动**：
  - `ActorInjectionProjection` 包含 `abilities` 分区，并与 `contact` / `leave` / `wake` / `upgrade` 同源联动；
  - 程序组装源提供 `available_outputs`（供 NPC 提示词注入当前开放/禁用通道）；
  - 玩家前端 `play-input.js` 纯消费 `actorView.abilities`，置灰受限输入块与标记钮。
- **结构与能力分离校验**：
  - `DecisionPackageSchema` 为纯结构契约（`inner` 可选、无静态 `action || dialogue` 限制）；
  - `validateDecisionAbilities` 统一实施通道能力硬校验与动态最低完整性判据：
    - 常规世界：要求 `inner` 必填且 `dialogue` / `action` 至少其一；
    - `dialogue` 与 `action` 同被能力禁用时：允许仅提交 `inner`；
    - 三者全禁：允许空决策 `{}`；
    - `action` 标记由各自 `required_abilities` 独立门控，不与自由行动文案通道混用。
- **全入口兜底**：
  - NPC 在 `CharacterActivation.decide` 接入语义校验回调，违规输出携带精确缺失能力错误触发结构化纠错重试；
  - 玩家、NPC 与编辑重放同经 `planActorDecision` 与 `executeActionMarker` 硬校验兜底。
