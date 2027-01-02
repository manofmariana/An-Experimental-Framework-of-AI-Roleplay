# TAG 系统与行动能力池

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§3.5`）｜参考：[GLOSSARY.md](../GLOSSARY.md) · [VARIABLES.md](../VARIABLES.md) · [ADR 0029](../adr/0029-tag-dnf-channel-chains.md) · [ADR 0028](../adr/0028-remove-tag-registry.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · [变量与数值规则](./vars-and-rules.md) · **TAG 与行动能力** · [时间与调度](./scheduler-and-lifecycle.md) · [真相与运行时](./truth-and-runtime.md) · [前端架构](./frontend.md)

---

## 1. TAG 系统（选择层）（原 §3.5）

### 1.1 DNF 渠道链（`TagChains = string[][]`）

TAG 是内容可见性的判定通货。内容侧统一采用两层数组构成的析取范式（DNF）渠道链 `TagChains = string[][]`（见 [`../adr/0029-tag-dnf-channel-chains.md`](../adr/0029-tag-dnf-channel-chains.md)）：

- **外层取或（`∨`）**：每条子数组是一条相互独立的获取/知情渠道，任一条满足即放行。
- **内层取与（`∧`）**：单条渠道链内所有 TAG 须同时被读者持有。
- **规范化**：拒绝空字符串 TAG；链内去重保序，外层按排序集合签名（`chainSignature`）去重保序。
- **空值口径**：外层为空 `[]` 或含空链 `[[]]` 均表示无约束广播（恒通过）；某条渠道链不含感知类 TAG 时，代表该渠道不绑定特定感官载体（如常识、传闻、抽象记忆），只校验链内其余条件。
- **叙事全知**：直接作为普通 `∨` 渠道链单开分支（配合 `vars-tags.json` 根节点一键分发；少数需打破的条目不带或剥离该链即可），无数值等级。

### 1.2 双侧解耦与正负/扩链原语

- **对象侧**（值类型 `tag_object_list`，纯名集合，兼容 `string_list`）：
  - 正向 `attachtags`（角色根 / 装备 / 技能 / 状态）；
  - 负向 `removetags`（可选，根与任意 `attach` 子树递归收集）；
  - 最终有效持有池 **`has_tag`**（`union` 从动公式 `= (⋃ attachtags ∪ sys) \ (⋃ removetags)`，不占用 `tags`）。
- **内容侧**：
  - 正向 `tags: TagChains`（值类型 `tag_content_list` / `tag_list`，`string[][]`）；
  - 负向摘除门槛 `detags: string[]`：统一唯一语义 = 从每条既有渠道链内部剔除指定 TAG（如 `[[A, B, C], [E, B, C]]` 摘除 `B` → `[[A, C], [E, C]]`）；若单元素链 `[B]` 被摘空，**保留空链 `[]`（广播放行）**；`系统全知` / `强制全知` 恒不可剥离。需将渠道替换为全新集合时走直接覆写 `tags`。
  - 条件收紧原语 `extend_tags`：挂在目标路径节点（`vars-tags.json` 节点、实例隐藏槽、`<path>.extend_tags` 写通道与 Trigger），生效范围为该路径及其子树下全部符合条件的内容。支持极简映射 `Record<string, string[]>`（如 `{ "vis": ["真视"] }`、`{ "辨识": ["xvis"] }`）与显式规则数组 `Array<{ when: string | string[]; add: string[] }>`：
    - 非空 `when`：仅向**已存在**且包含 `when` 全部 TAG 的渠道链单调追加 `add`（链内去重，满足交换律与结合律，顺序无关），绝不凭空新开渠道；
    - 全渠道上锁 `{"": ["真视"]}` / `when: ""` / `when: []`：对该路径下全部既有渠道链（含显式空链 `[]`）追加 `add`，并将空数组广播 `[]` 收紧为 `[add]`；含 `系统全知` / `强制全知` 的系统特权链豁免锁定；
    - `when` 禁配 `系统全知` / `强制全知`，非空 `when` 数组内禁含空串。
  - 宿主定向扩链 `host_extend_tags`：持续状态等载体声明后按必填 `path`（相对宿主根路径，`""` = 宿主全树，`"items"` / `"long_term_memory"` / `"workingset[*].inner"` 等 = 对应路径及其子树；支持规则数组 `[{ path, when, add }]` 与路径字典 `Record<path, TagExtendInput>`）注入宿主树，`mergeAttachMounts` 与 `inheritedTagStateAt` 遍历至对应 `path` 时压入向下继承。
  - **全类型实例节点**（角色根、世界根、容器、数组元素、字典条目、末端外壳）均支持不占业务键名的隐藏内容侧 `tags` / `detags` / `extend_tags` 槽。
- **保留键与实例元槽**：
  - `RESERVED_CHILD_KEYS` = `{"value", "tags", "detags", "extend_tags", "formula", "ref", "active_when"}`（全容器统一生效）；
  - `TAG_META_KEYS` = `{"tags", "detags", "extend_tags"}`；
  - `INSTANCE_META_KEYS` = `{"tags", "detags", "extend_tags", "ref", "active_when"}`（状态栏、直编树与占位符路径选择器自动跳过，不作业务键呈现）。

### 1.3 `vars-tags.json` 分层附加、子集合并与精确追加

- `vars-tags.json` 每节点支持 `tags`、`detags` 与 `extend_tags`；其中 `tags` 链元素允许 `string | { category: "cid" | "channel" | "location" }`，解析到角色/世界实例后展开为纯 `string[][]`。
- `array` / `map` 节点除整型挂载 `{tags?, detags?, extend_tags?, array|map}` 外，支持 `element.children` 细粒度按子字段配置。
- `resolveAttachLayers` 保留逐层 `{tags, detags, extend_tags}`；投影期 `mergeAttachMounts`（经 `inheritedTagStateAt` + `applyTagDelta`）自顶向下按固定顺序 `add → detag → extend` 处理：
  - **子集合并 `mergeTagChainsSubset`**：仅在父 → 子自动分发与模板附加合并（`subsetMerge: true`）时启用。合并结果中若非空链 `X` 是另一条链 `Y` 的真子集（`X ⊂ Y`），仅保留更严格的超集 `Y`（如容器 `[A, B]` + 子物品 `[A, B, C]` → `[A, B, C]`）；显式空链 `[]` 永不被非空链吞并。
  - **精确追加 `appendTagChainsExact`**：运行期显式追加（`.tags +=`）**不做**子集合并，确保后加的更宽松渠道（如在 `[A, B, C]` 上显式新增 `[A, B]`）不会被吃掉。
- `extend_tags`（含根部生效状态的 `host_extend_tags`）随载体保存并在投影期向下收集统一应用，卸下状态或移出容器立即复原，无需批量改写子树。
- 典型分工：遮蔽/隐身/透视/反读心走 `extend_tags` / `host_extend_tags`；解密/翻译/放松限制走 `detags`；跨渠道替换复用 Trigger `content_tag`。

### 1.4 自由开放词表、内置协议常量、`系统全知` 与 `extendAllChains`

- **自由开放词表**：TAG 无需预登记，任何非空字符串天然可用（变量挂载、对象侧池、占位符分支与过滤求值均直接按名匹配）。
- **内置协议常量**（`src/tags/registry.ts`）：
  - `TAG_CATEGORIES`：固定 `["cid", "channel", "location"]`；
  - `SYSTEM_TAG_NAMES`：`["aud", "vis", "A", "V", "fappear", "系统全知", "强制全知", "upgrade", "bonus", "cid", "channel", "location"]`；
  - 独立常量：`UPGRADE_TAG = "upgrade"`、`BONUS_TAG = "bonus"`、`FAPPEAR_TAG = "fappear"`、`SYSTEM_OMNISCIENT_TAG = "系统全知"`、`FORCE_OMNISCIENT_TAG = "强制全知"` 与判定函数 `isSystemOmniscientTag`；
  - 经 `GET /api/framework` 下发 `systemTags` 与 `tagCategories` 供前端补全建议（纯 UI 提示，不限制自由输入）。
- **唯一特权记号 `系统全知`**（`强制全知` 保留兼容别名）：
  - 对象侧写通道硬禁写；
  - 内容侧 `detags` 硬保护恒不可剥离；
  - `extend_tags` / `host_extend_tags` 的 `when` 禁配；
  - GM 裁决、正文渲染与状态栏全知视图自动享有全可见（`status = "pass"`、`unmatched = []`）。
- **引擎内置门控统一复用 `extendAllChains`**（对所有既有链追加同一个 TAG；输入为空集合 `[]` 时返回 `[[tag]]`）：
  - 后台角色 `appearance === false`（非自身读者）：非 `workingset` 末端全部渠道链追加 `fappear`；
  - 进度门控：`level.upgraded` 与 `bonus` 末端分别追加 `upgrade` / `bonus`（见 [`./vars-and-rules.md`](./vars-and-rules.md) §2.6）。

### 1.5 求值结果 `FilterResult` 与占位符双侧 `unmatched` 精确分支

- **纯函数求值**（`evaluateTagFilter(input, reader)`，`src/tags/evaluate.ts`，零 IO）：
  - 返回 `FilterResult = { status, content, matched, unmatched }`（`status`: `"pass" | "fail"`；`pass` 返回原 `content`，`fail` 返回 `null`）。
  - 设 `U` 为内容侧全部渠道链经开放类别（`cid` / `channel` / `location`）归一化后的记号并集：`matched` = 读者在 `U` 中实际持有的归一化记号并集（`fail` 侧同样计算），去重排序；`unmatched = U \ matched`（普通读者满足 `matched ∪ unmatched = U` 且互斥）。
  - `系统全知` / `强制全知` 读者恒 `status = "pass"`、`unmatched = []`；若未由普通链命中，`matched` 补入对应的全知记号。
- **占位符双侧精确分支**（`src/compile/placeholders.ts` / `src/compile/render.ts`）：
  - 条目段的 `pass` 与 `fail` 两侧分支均支持 `{ tokens?, unmatched?, template }`（至少提供 `tokens` / `unmatched` 其一，加载期各自排序去重并拒重复键；空数组表示精确空集）。
  - 分支优先级：双约束（`tokens` 与 `unmatched` 同时精确相等） > 单约束（按声明序首条命中） > 该侧缺省 `template`。
  - 多路径条目段聚合：`entryMatched = union(matched)`，`entryUnmatched = union(unmatched) \ entryMatched`。

### 1.6 `.tags` / `.detags` / `.extend_tags` 写通道与非法 TAG 清洗

- **写通道**：`writeVars` 开放 `<任意合法路径>.tags`、`.detags` 与 `.extend_tags`（含根自身），支持 `=` / `+=` / `-=`，经 `VarChange` 完整可回溯；`仅程序` 末端拒写。
  - `.tags`：`=` 替换、`+=` 走 `appendTagChainsExact`（精确并集追加，不做子集吞并）、`-=` 按链签名移除；
  - `.detags`：`=` 替换、`+=` 去重并集保序、`-=` 移除匹配项；
  - `.extend_tags`：`=` 替换、`+=` 按规则签名去重追加、`-=` 按规则签名移除。
- **特权记号禁区**：对象侧禁写 `系统全知` / `强制全知`；`extend_tags` 的 `when` 禁配 `系统全知` / `强制全知`。
- **CID 形态防手误校验**：`cidInstances` 存在时对 CID 形态名（`/^C\d+$/`）执行现存角色集校验：
  - `generic`（GM）通道：自动静默清洗未知 CID（以及 `.tags` 非 `-=` 时已被继承集合覆盖的冗余链），不污染实例；
  - `admin` / `program` 通道：保持严格报错校验。

### 1.7 四根过滤统一收进引擎

- `events` / `lores` / `characters` / `world` 四大内容根同构——末端一律 `{value, tags, detags?, extend_tags?, formula?}` 外壳。
- 投影层按 `resolveAttachLayers` + `mergeAttachMounts` 逐层合成有效 DNF 渠道链后过 `evaluateTagFilter`（后台角色非 `workingset` 末端经 `extendAllChains` 追加 `fappear`，自豁免）。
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
