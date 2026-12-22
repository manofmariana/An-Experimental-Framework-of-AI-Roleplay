# Ofair 设计文档

> 本文档是架构基准，只记录**当前已实现**的设计。未来规划见 `ROADMAP.md`；术语定义与冲突消解以 `GLOSSARY.md` 为准；难逆取舍的理由见 `adr/`；逐文件职责见 `CODEINDEX.md`。
> 定位：以**异步时序调度、TAG 过滤与声明式占位符组装、自定义变量与数值规则**三套机制为骨架的 AI 角色扮演框架——取代 SillyTavern 式单上下文结构，实现更好的上下文管理、缓存命中率、多角色认知隔离与即时功能拓展。LLM 调用均为无状态 activation，不构成自主 Agent；Agent 版本是基于这些机制的远期产品层（见 ROADMAP P3），不是框架本体。

---

## 1. 设计哲学

### 1.1 SillyTavern 式结构的权衡

ST 式结构 = **单上下文、单人格、全知视角的文本拼接**：

1. 单体 prompt 组装：角色卡 + 世界书 + 全部历史每轮拼成一个大字符串，一个模型同时扮演所有角色。
2. 前缀缓存难命中：世界书按深度插入、历史尾部增长，prompt 前缀每轮都在变化。
3. 无认知隔离：模型天然全知，秘密/谎言/悬疑/戏剧反讽只能靠提示词约束维持。
4. 聊天文本即状态：改一条历史全靠手动编辑文本，无结构化一致性校验。
5. 扩展多以前端补丁形式存在：前后端耦合较紧，新能力开发成本高。

### 1.2 本架构的四条哲学

1. **作者退后，角色自治**：角色是独立的人，不知道自己在作品里。主要角色的台词、决策、记忆由角色自己的 activation 全权负责，任何其他 activation（包括 GM）不得替角色行动、感受、思考。
2. **真相层与视图分离**：结构化事件日志 + 变量库 + 知识账本是唯一真相；正文、角色感知、前端画面都只是真相的渲染视图。视图永远不许反向污染真相。
3. **需要判断的才调用 LLM，纯工序做成确定性服务**：变量落库、感知投递、计时器、骰子——零 LLM。LLM 调用只花在判断和创作上。
4. **通用优先于特供**：核心保持后端无关，模型特定的优化下沉到边缘层。

---

## 2. 总体架构

```
              玩家输入（主控意图）
                      │
                      ▼
        ┌──────────────────────────────┐
        │ 异步时序调度（连续时间轴 DES）  │  机械层（零 LLM）：
        │ 组/先攻/行动周期全派生         │  到期弹出、组划分、计时器、
        └──────────────┬───────────────┘  感知过滤、变量落库、标记执行
                       ▼
        ┌──────────────────────────────┐ ◄── 确定性落账（deltas / VarChange，
        │ 真相层：事件日志 + 变量库       │      步边界原子提交，append-only）
        │ + 变量模板/TAG 附加            │
        └──────────────┬───────────────┘
                       ▼ 全量供给
        ┌──────────────────────────────┐
        │ TAG 过滤（四根内容逐末端求值）  │  零 LLM：读者可见集
        └──────────────┬───────────────┘
                       ▼
        ┌──────────────────────────────┐
        │ 声明式占位符组装（模板×目录）   │  零 LLM：提示词渲染
        └──────────────┬───────────────┘
                       ▼ 提示词
        角色 Activation ×N ──决策包──► GM Activation ──裁决包──► 正文 Activation
        （私域上下文，唤醒制，           （唯一全知者，重裁决/      （纯渲染器，无工具，
         自主决策台词/行动/内心）         世界反应/@ID 转写）        无权改写角色台词）
                       │
                       ▼
        瘦前端（纯渲染器；CLI + WebUI 双实现）
```

注：角色/GM/正文 activation 是无状态调用——每次激活 = 从数据层组装提示词的全新请求，无对话历史、无跨调用缓存、无工具调用能力，不构成自主 Agent。多角色"人格"是调度 + 过滤 + 组装三套机制叠加出的效果；Agent 版本（工具调用能力）是基于这些机制的远期产品层（ROADMAP P3），不是框架本体。

---

## 3. 各 Activation 职责

### 3.1 角色 activation（×N，主要角色）

- **独立私域上下文**：只含该角色能感知的信息。认知隔离由结构保证，不靠"请假装不知道"。
- **无状态**：每次激活 = 从数据层（事件集/角色变量/工作集/正文滑窗）组装提示词的独立请求，连续性靠注入而非对话历史；单一 CharacterActivation 实例服务全部 NPC。
- **唤醒制**（非轮次制）：角色携带 `timer` 变量（**到期时刻**，绝对分钟标量），到期即被调度器弹出；组是程序从角色变量派生的状态。沉睡角色零开销。
- **决策包契约**：`inner` 必填（内心活动与意图）；`action` 与 `dialogue` 至少其一；关系实际变化时追加 `relations`；调度指令追加 `markers`（七标记结构化数组：gm_request/leave/contact/wake/confirm/action/upgrade；`contact` = `{tool, targets, mode?, publicCids?}`（tool = 角色树 `tools` 中的工具名，目标须在该工具的 list 内；mode = private/public，缺省 private，只控制邀请者一侧的扩员；publicCids 可选，缺省该侧全员）；`wake` = `{target}`（同地、后台、无频道、不在自身当前组的目标，至多一个）；`confirm` = `{mode?, publicCids?}`（只控制被邀请者一侧的扩员，缺省 private；被唤醒时忽略）；`action` = `{action: 动作名, targetIds[]}`，每步至多一个且只能与 gm_request 共存；`upgrade` = `{allocations:[{target, points}]}`（target = 加点目标表 id），每步至多一个、可与任意其它标记共存，见 §3.6/§4.4/§5.3）；`visibility` 声明可见域（A = 只对同频道 / B = 只对同地；缺省 = B，A 在无频道时按 B；条目级 TAG 挂载由程序按焊死映射派生，见 §6.1）。角色不得输出 span——`Span`（**时长**，相对量）仅属于 GM 裁决包的 `durations` 字段。
- **联系方式工具注入**：角色决策模板经 `character_tools` 占位符注入自身 `characters.{cid}.tools`（每工具 name/methods/list；仅角色读者，list 空 = 无可联系对象），contact 标记的 tool 名与 targets 由此有据可查。
- **记忆 = 视角化渲染**：角色的记忆是可见事件记录经身份替换的第一人称渲染（自己→我/真名/印象称谓）；人际关系（名字/印象）由角色全权自维护，GM 不参与。
- **isPlayer 变量**：标记该角色当前由玩家操控（缺省 C0）；`await_player` 按 isPlayer 判定而非硬编码 CID——为切换扮演对象、多人操控预留。

### 3.2 GM activation

- 唯一全知者，但**克制**：不替主要角色行动/感受/思考（红线）。引导剧情靠环境旁白吸引注意力，靠 NPC 和世界反应推进。
- **职责**：重裁决、次要 NPC 代演、世界反应、通过 `char_ops` 创角/晋升、通过 `generate_ops` 触发模板类型驱动的结构化实例生成、为每个行动者给出**时长**（`durations` 的 span，相对量；程序锚定当前世界时钟折算为到期时刻）、设置 location、逐事件挂可见性 TAG（内容侧 `{name, level}` 挂载，常规 = cid 类一级，adr/0002）、**narrativity**（包级，进入正文的权重）。
- **裁决包契约**（唯一输出形式，先写事件、后定 durations 与地点 deltas）：

```json
{
  "events": [{"text": "@C1002 的剑刺中 @C1003 左肩，@C1003 后退撞翻烛台",
              "tags": [{"name": "C1002", "level": 1}, {"name": "C1003", "level": 1}],
              "location": "灯塔顶层"}],
  "narrativity": "full",
  "deltas": [{"path": "world.region.harbor.fog", "op": "=", "value": true}],
  "durations": [{"cid": "C1002", "span": {"min": 30}}],
  "location": [{"cid": "C1003", "location": "灯塔顶层"}]
}
```

- **事件数 = GM 计划的新组划分**：普通周期 = 1 个；组分裂/重组时各新组各一个事件。
- **时长纪律**：span 必非 0；普通周期中 durations 的 CID 集合与本轮行动者精确一致且不重复；中途激活（标记触发）时 durations 必须精确覆盖**全体同步组成员 + 刚从同步组离开的成员**（程序强校验，缺少/越界/重复即拒绝重试——覆盖未行动者是周期补完的前提，见 §4.3）。GM 裁决后存在无到期时刻的角色 → 警告日志。
- **事件 tags 校验**：等级范围由 schema 机检（1-7）；名称为自由 TAG 名（现存角色 CID 集防手误校验，未知 CID 形态名拒绝），不合法走解析失败拒绝重试通道；**空数组 = 程序补全本轮全部行动者的 cid 类 TAG 一级**（唯一写入点 = GM 裁决规划器）。
- **事件写作纪律**（提示词协议层约束，不做程序强校验）：**摘要制**——不完整转述台词，做摘要与意义总结；禁人称代词（演员表角色一律 @CID）；保言行顺序、只记已发生；多条目记录事实而非视角、条目间禁止重合；谁实际感知就为谁挂 cid 类 TAG；提示词模板示例禁用真实 CID（用 `<CID_甲>` 抽象占位）。
- **每次激活前的固定判定**：良恶/程度（机械投骰、fortune 占位符注入；常规 GM 用被裁决组的错位度 D，公式见 §4.8）。
- **突发变体**：同一身份的第二种提示词组（矩阵 `gm.incident` 功能组）+ slim 契约（事件文本 + 可选 deltas，独立轻校验）——突发事件机制见 §4.8。

### 3.3 正文 activation（纯渲染器）

- **无工具、无检索权**。世界知识 = 静态世界基调卡 + 世界设定 + 触发 lore（本轮参与者有效 TAG 集并集按 TAG 求值激活的条目，去重按 ID 排序）。
- 注入顺序：协议（含基调卡）→ 世界设定 → 近期事件（演员表渲染）→ 演员表（CID 与名字）→ 触发 lore → 上一轮正文（行文衔接）→ 本轮各角色台词+内心（inner 含意图，作情绪参考；标记不注入）→ 本轮 GM 事件包。正文不注入 GM 公共长期记忆；台词原文所有权在角色 activation，**无权改写**。
- 渲染范围 = GM 包全部事件（一次 GM 包至多一次正文调用，narrativity 包级，skip 则无正文；多组交替 = 蒙太奇叙事，不做玩家视角过滤）。
- **指称占位符**：正文存带 `[[称呼|@CID]]` 的原文（直接引语豁免），渲染看读者——玩家显示渲称呼、角色注入按 relations 渲染、GM 注入渲"称呼（@CID）"、正文 activation 自身的上一轮正文保持原文（格式学习通道）。与事件的 @CID 存储 + 身份替换同一"存储用 CID、渲染看读者"体系（adr/0003）。
- **防出戏**：① 世界基调卡（元设定，静态进前缀，挡 gross 级出戏）；② 触发 lore 条目（挡场景级出戏；秘密条目访问控制 = 标签，不持有对应标签即结构上不进正文）。
- **防添油加醋**：① 硬约束块（必须且只能覆盖本轮 GM 事件）；② 标签隔离；③ 信道分离——台词与关键动作所有权在角色 activation，正文只写结缔组织（最强的一道，结构性保证）。

### 3.3a 通用生成 activation（`skill` / `skill.generate`）

- **单槽泛化定位**：保持既有配置键 `agentPresets.skill`（未指定跟随 `gm`）与模板键 `PROMPT_MATRIX.skill.generate` 不变，前端展示为「通用生成」，同时承担两类任务：① 升级技能候选生成（`SkillActivation.generate`，输出 `{"options":[...]}`，完全兼容既有升级子对话流）；② 模板类型驱动的通用结构化实例生成（`SkillActivation.generateInstances`，输出 `{"items":[{"instance":{...},"action"?:{...},"key"?:string}]}`），供主 GM 裁决包 `generate_ops` 逐条编排或受控端点 `POST /api/session/generate-ops` 独立调用。
- **三源注入协议**：兼容 `character`（`agentName = "skill:<cid>"`）与 `gm`（`agentName = "skill:world"`）双读者投影，向模板附带结构化定向请求消息实现三源汇聚——① **模板类型 Schema 摘要**（`summarizeTypeSchema` 从 `vars-template.json` 递归展开目标自定义类型 `typeName` 及嵌套自定义类型，标注 `required`、`derived` 只读派生字段、`active_when` 与防环护栏）；② **当前情境与基准参考**（`skill.generate` 占位符按读者 TAG 注入角色面板、动作目录，以及经多世界书按书本/条目 TAG 筛选注入的基准参考书与强度/型表参考）；③ **主 GM / 调用方定向规格**（`GenerateOpRequest`：`type_name`、`target_path`、`mode`（`append`|`set`）、`owner_cid`、`count`（1–10）、`spec`、`allowed_nested_types` 白名单、`with_action`、`needs_gm_on_complete` 与已有条目防重列表 `existingNames`）。推荐在模型分配中为 `skill` 槽位配置本地量化小模型（或高性价比小模型），以模板 Schema 约束与参考书为抓手批量稳定产出结构化资产。
- **零副作用预检与原子落盘（`src/application/instanceGenerateEffects.ts`）**：
  - `resolveGenerateTarget`：解析双根路径（`world.<rel>` 或 `characters.<cid>.<rel>`），校验目标容器/数组/映射声明与 `type_name`、`mode` 兼容（`set` 单槽强制 `count=1`），收集既有条目防重列表。
  - `validateGeneratedInstances`：执行于 `structuredActivation` 校验重试环内（失败自动将结构化错误喂回 LLM 重试一次），覆盖数量校验、嵌套自定义类型（如 `quest` 内嵌 `reward_items: item[]` / `reward_skills: skill[]`）递归 `normalizeInstance` + `validateRequiredNodes`、显式 `allowed_nested_types` 非空嵌套白名单拦截、`with_action` 门控与可选 `ActionDefinition` 编译校验及作用域重名检查（公共动作 ∪ 属主私有动作 ∪ 本批已生成动作），以及无具体键的 `map` 目标键合法性与防重检查。
  - `applyGeneratedInstances`：全部写入走 `writeVars` `"program"` 通道（先写实例再按归属写入 `characters.<cid>.actions` 或 `world.actions`），自动触发同根 `cascadeDerived` 并产出标准可逆 `VarChange[]`；`stepGm` 中置于 `char_ops` 之后（可先建角再向新角色发物/发技能/发动作）并随同一个 `draft`、触发器求值与 `adoptTruth` 原子提交，中止不泄漏半状态，精确支持 `rollbackToSeq`。

### 3.4 变量体系

- **变量应用 = 确定性代码**：GM 输出的 deltas 直接落库，零 LLM、可审计、可回滚——全部变量变更带 `{path, before, after}` 记录。GM 的写权限**由注入决定**：作者在提示词/占位符里暴露哪些路径，GM 才能写哪些；框架不做内容审查，只在 `仅程序` 字段与从动末端上兜底。
- **一根一树**：`characters` = 目录（CID → 角色树）、`world` = 单实例树、`events` = 内容数组、`lores` = 多世界书键值映射（bookId → 条目数组）、`sys` = 存档元数据（结构副本 + 计数 + pipeline，不进变量树）。角色树与世界树都是实例树：容器 / 目录 / 数组 / 末端四类节点，末端 = `{value, tags, formula?}` 外壳。**末端是逻辑末端（可挂 TAG、可声明 formula 的值位），不是数据结构的叶子**：外壳自身是对象，`value` 才是标量或扁平数组，`tags` 挂在同一外壳上；程序侧真正的叶子在外壳内部，框架语义以整个外壳为末端。TAG 只存末端外壳（无 `vars` 层、无 `systemTags` 侧车）。`characters.json` = `{characters:{cid:tree}}`、`world.json` = `{world:tree}`。
- **节点与路径**：目录段用键（`characters.C1001`）、数组段用 `[n]`、遍历用 `[*]`（目录 = 每个键、数组 = 每个下标）；写路径拒 `[*]`。绝对路径（动作定义、deltas、占位符、直编）= `<root>.<...>`；根内相对路径（模板 binds、公式）= 省略根前缀。`{cid}`/`{actor}`/`{target}` 是模板键名占位，不是路径语法。
- **末端三属性与双层存在性口径**：存在性、修改权（`自由`/`仅程序`）、从动（有 formula）三者正交。存在性分两层：**系统必备（必须存在，框架静态契约层）** = 引擎最小运行所需的系统末端路径与沿途骨架，模板不可删改、全体实例必有；**必须启用 / 可选启用（作者实例约束层）** = 作者变量默认「可选启用」（缺 = 无值；未启用的可选容器不触发子约束，启用后其下 `required: true` 子项生效），声明 `required: true` 为「必须启用」。`仅程序` 只限制写权（generic 与直编拒、program 放行）；从动不接收任何手写值。
- **系统末端路径契约与沿途自由分叉**：框架不再封锁系统容器/数组，改为由代码常量（`SYSTEM_CHAR_CHILDREN`/`SYSTEM_WORLD_CHILDREN` + `CHARACTER_FIELD_POLICY`/`WORLD_FIELD_POLICY`）定义最小运行系统末端路径并在 `parseVarsTemplate` 递归深合并——沿途容器/数组（`location`、`level`、`initiative`、`relations`、`tools`、`world.time`、`world.time.periods`）须保持同形态且不可删除，作者可在其下自由挂载任意自定义子字段、子容器或从动公式（如 `location.level`、`location.region`、`relations[*].favor`、`world.time.season`）；系统末端本身不得重复声明、向下分叉或变更类型/可空/写权。`gender`、`age`、`personality` 与 `location.level` 均属作者可选扩展（由需要的世界包如 `baitan` 在模板中显式声明）；程序写系统沿途容器（`setVars` / `writeWorldClock`）原样保留已有作者兄弟分叉；`world.time` 仅其系统末端与整容器写为仅程序，其下作者分叉按作者声明开放读写与直编。完整字段表见生成式手册 `docs/VARIABLES.md`。
- **单一写入口**：`writeVars(root, path, op, value, channel)`（`generic` = GM deltas / 动作 effects / 加点；`program` = 调度、升级账本、技能线、建角、迁移；`admin` = 直编）——解析声明 → 校验值 → 从动拒写 → 修改权 → 落账 → 整根级联。`applyVarDeltas` = generic 包装，`setVars`/`setClock` = program 包装；直编 = admin 的整树替换（逐路径校验、一次级联），拒改 `仅程序` 字段与身份字段。`仅程序` 字段：`cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`channel_role`、`channel_methods`、`timer`、`appearance`、`world.time`。按分类插入 = truth 层 `insertByCategory`（按 `item.category` 定位同名分类数组、校验成员与容量后经 `writeVars` 整数组 `=` 落账；未知分类由调用方决定拒绝或落普通库存；动作/UI 接线在后续阶段）。
- **变量模板与 TAG 附加**：变量模板（世界包 `vars-template.json`，档内副本 = sys.json 的 varsTemplate）= `{world, character, types}` 三棵声明树——容器（`{children}`；子键禁保留名与下标括号，可选 `required`）/ 结构化数组（`{array: 元素声明}`，元素 = `{type}` 引用 types 或 `{children}` 内联；实例 = 元素对象数组；可选 `category: true` = 数组名注册为分类、元素结构根须直接声明 string 末端 `category` 且成员值等于数组名——同一根内同名分类数组拒装、分类数组不得嵌套在数组元素结构内；可选 `maxItems` + `overflow` = 容量上限与溢出策略，两者必须同时给出，容量与分类成员在装配/续档/直编/写入时都强制（整数组、元素级、末端级写入统一经祖先数组预校验），`overflow` 只在按分类插入时消费，按「是否强制纳入或拒绝新元素 × 淘汰对象是否可手动选择」两轴定义 5 种策略 = `force-oldest`（强制插入·淘汰最旧）/ `reject`（禁止插入）/ `ask-oldest`（可选插入·淘汰最旧）/ `force-choose`（强制插入·自选淘汰，不可跳过）/ `ask-choose`（可选插入·自选淘汰，可跳过）（后三种为交互策略，经 `inspectCategoryOverflow` + `Display.overflowChoice` / WS `overflow_choice_request` ↔ `overflow_choice` + 前端 `views/overflow-panel.js` 收口，所有插入统一淘汰目标后追加队列末尾，无 UI 场景确定性兜底为淘汰下标 0））/ 键值映射（`{map: {type|children, keys?}}`，元素结构与数组同口径；实例 = 动态键 → 元素对象的普通对象，按键名 `.键名` 访问、只读遍历层 `[*]`（数组 `[i]` 的严格对偶）；动态键名须非空、非保留名 value/tags/formula、不含 `.`/`[`/`]`、非纯数字与 `*`；可选 `keys` = 封闭定键表（非空不重复，表外键在路径解析/normalize/写入都拒），省略 = 开放动态键（写入未存在的键自动物化）；元素结构内 formula 以元素结构根为基准、每个动态键各自独立级联）/ 末端（`{valueType, formula?, nullable?, required?}` 或 valueType 简写；valueType = number/string/boolean/number_list/string_list/tag_list；`nullable` 允许 null）。types = 结构别名注册表（可解析、无环）。character 根保留名 `attachtags`（string_list 纯名集合，自由）与 `tags`（union 从动池 = string_list：terms = attach 子树项 + cid/location/channel/upgradable/has_bonus 系统项，仅程序）。TAG 附加文件（`vars-tags.json`，档内副本 = sys.json 的 varsTags）与模板同构：节点级条目扇出到其下全部末端（数组/映射层 `[*]` 占位；数组与映射另有整型挂载 `{tags, array|map}`，扇出到元素结构全部末端）、末端级只挂本末端、cid 类按属主分发；附加 TAG 读取期与实例 tags 合并、不物化进实例值；状态编辑器把合并结果以只读「附加」chips 并入各末端 chips 区显示。分类数组的 `category`（数组名注册的分类，按根解析）与数值规则的效果分类（§3.4 Effect Category，对象标签/扫描分组）是不同概念，互不参与对方语义。
- **从动级联与统一公式/骰子底座**：求值作用域 = 该根投影后的整棵树——角色根 = 角色树 + 只读 `time` 注入（`{y,m,d,h,min}`，来自 `world.time`，不落盘、不可写、不在占位符路径空间）；世界根 = world 树自身。`expr` 从动支持 **`number` / `string` / `boolean` 三类标量末端**（`binds` 可绑同根三类标量末端或 `scan`；装配期拒绝对从动公式使用含骰子表达式；`boolean` 末端自动将数值比较/逻辑结果归真，`string` 末端严格要求字符串结果）；`get_buffs` 限 `number` 末端，`union` 限 `string_list` 末端（`cid/location/channel/upgradable/has_bonus` 项从投影实例直读）。公式求值器（`src/shared/formula.ts`）支持 `number | string | boolean` 多态求值（`evaluateValue` 与向后兼容数值入口 `evaluate`）、字符串字面量与 `+` 拼接、布尔字面量、欧几里得非负余数 `%` / `mod(a, b)`、惰性短路 `if(cond, then, else)` / `match(c1, v1, ..., default)` / `switch(target, k1, v1, ..., default)`（未命中分支不求值、不消费骰子），以及一等动态掷骰函数 `roll(face, dice?, times?, keep?)`（`NdM` 为语法糖）。全仓全部随机投掷（调度先攻、动作公式、突发结算、状态豁免与周期效果、升级加点）100% 收口至 `src/shared/dice.ts` 的统一 `rollDice(port, face, dice=1, times=1, keep="high")`（`src/ports.ts` 原样 re-export，全仓零裸调 `DicePort`），并支持零侵入只读追踪器 `wrapDicePort` / `withRollContext` / `annotateRollsSince`：仅在追踪包裹态下采集轻量 `RollRecord[]`（`source`/`label`/`formula`/`face`/`dice`/`times`/`keep`/`rolls: number[][]`/`kept`/`total`/`gate`/`actorCid`/`targetCid`），不改变底层 `DicePort` 调用序列与确定性；步骤执行层（`GameSession`）将非空 `rolls` 作为纯展示旁路元数据随步骤归档于 `result.rolls`（绝不进入 LLM 提示词、`EventsStore` 或 `workingset`），经 `historyProjection.ts` 透传至前端供主舞台骰子角标展示，并天然随回滚同步。**任何写入**（含程序写与 `setClock`）后按依赖图拓扑序整根重算（值变才写回并追加 VarChange），不设「程序写不触发级联」的第二语义；`setClock` 另对声明 `time.*` 依赖的角色根级联。依赖须同根、可解析、无环（拒装）；从动末端无实例时跳过重算。
- **数值规则扫描（scan）与内置 `get_buffs` 算子**：公式除 `expr`（binds 可为同根路径或 `{scan: {source[], pattern, target, base, op?}}`）与 `union` 外，还提供一等内置算子 `{op: "get_buffs", base, sources[], pattern?, target?}`（仅 `number` 末端；`pattern` 缺省 `"buff"`；`base` 相对当前元素/根，`sources` 固定按属主根解析并在模板挂载时校验；`map` 元素内省略 `target` 时自动取最近外层 `map` 键名，非 `map` 末端须显式给出 `target`；求值直接复用 `scan` 聚合引擎）。两者共享世界包 `effects.json` 的规则（档内副本 = sys.json 的 effectsRegistry）逐段匹配 source 文本。pattern 必须含 `stat/op/value` 命名捕获组，可选 `percent`（"%" 记号）与 `cond`；需要 `+Y%` 的 pattern 必须捕获 `percent`，否则 `+20%` 会按 flat 20 解析。`source` 项 = 字符串（归 `other`）或 `{path, group?, groupBy?, groupPrefix?}`：`group` 为常量分类，`groupBy` 相对源宿主对象读取 string 分类字段（缺省/空值 = other），两者互斥；`groupPrefix` 只配 `groupBy`、给分类加命名空间；分类字段须在世界包变量模板中声明为 string 末端，否则装配期拒装。注册表可选 `groups` 只列例外：`stackable`（缺省 true）、`independentMultiplier`（缺省 false）；`other` 保留，永远可叠加/普通乘区。词条只分 flat（`+X/-X`）与 percent（`+Y%/-Y%`）；旧 `*f`/`/d` 在求值层自动换算 percent（`*1.5→+50%`、`*0.8→-20%`、`/2→-50%`），非正系数拒绝；不再有 factor 桶或正负符号区。`cond` 按本公式 path 绑定求值（真则采纳、假则跳过）。聚合：按分类归组；可叠加组 flat/percent 求和，不可叠加组每桶取绝对值最大（平手取先出现）；普通组合并成一个普通乘区，独立组各自成区；每个乘区 `max(0, 1 + Σpercent/100)`，四个 -50% 清零而不是 ×(-1)；最终 `(base + flat 总) * 普通乘区 * 独立乘区1 * …`；flat 不参与钳制，count = 合并后的有效词条数。认不出的文本、stat 不匹配、运算符/数值非法 = 自然语言忽略；条件求值失败、除零/非正系数 = 抛错拒写。`source`/`base` 须同根相对，`groupBy` 相对 owner 且无通配；`pattern` 须在档内注册表命中（含 scan / get_buffs 的模板缺注册表即拒装）。内容侧约定：`describe` 供注入与人读（省 token）、`effects` 供扫描；扫描只依赖模板声明的路径。
- **数值流路由原语（`src/vars/routing.ts`）**：支持可写非系统 `number` 末端静态 `routing?: ValueRouteRule[]`、系统开放字典 `world.routes`（通用路由，按当前被写角色根解析相对路径与 `active_when`；世界包基线经 `GET/PUT /api/worlds/:setId/routes` 读写 `world.json` 的 `routes` 字典）、`characters.<cid>.routes`（角色私有路由，支持 `ref` 与 `active_when`，随角色 manifest 经 `PUT /api/characters/:id` 校验往返）、作者在 `world`/`character` 任意位置声明的 `value_route` 类型 `map`/`array` 槽位（`template.routeSlots`）、`statuses[].routes`（支持 `source.*` 按 `source_cid` 展开与跨角色/跨根路径）以及 `VarWriteDeps.dynamicRoutes` 共同参与运行期路由；遵循「存在即生效，移除即失效」（无 `enabled` 开关）；提供正交的 `intercept`（前置拦截：先按 `priority` 降序及 `status < private < universal < static` 同优先级序流向代理变量至 `threshold`，余量回落原变量，换算比 `ratio > 0`）与 `overflow`（阈值溢出：原变量吃到 `threshold` 后将溢出量按非零 `ratio` 转发至目标变量，允许负比例如超载反噬）两种模式；方向支持 `increase`/`decrease`/`both`，阈值支持固定数值或 `number` 末端路径。静态模板规则在装配期校验同作用域目标可写性、禁通配/自引用并做静态有向环检测；运行期仅 `generic` 通道经 `planRoutedNumericWrites` 在全系统绝对路径图上确定性拆解为标准 `VarChange[]`（支持链式/跨根转发、休眠节点过滤、调用栈环路/深度保护与多根原子校验回写，随后逐受影响根触发 `cascadeDerived`，天然可审计与回溯）；`admin`（直编）与 `program` 通道保持精确直写不触发路由。开放字典（如 `world.routes.<key>` / `characters.<cid>.routes.<key>`）支持写 `value: null` 幂等删键；`characters.<cid>.statuses` 支持 `+=`（按 `id` upsert）与 `-=`（按 `id` 移除）。变量模板声明树与画布编辑器同步支持可写 `number` 末端的路由规则编辑。
- **结构化实体超链接（`ref`）与条目级条件激活（`active_when`）**：
  - **实例行为元槽**：`RESERVED_CHILD_KEYS` 与 `INSTANCE_META_KEYS` 将 `ref`、`active_when` 与 `tags`/`detags` 同列为不占业务键名的保留元槽（状态栏、直编树与占位符路径选择器均自动跳过，不作普通业务子变量呈现）；`writeVars` 支持 `<path>.ref` / `<path>.active_when` 写入与回溯。
  - **`ref` 单一真相与 Overlay（`src/vars/refs.ts`）**：容器、数组元素与字典条目可声明 `ref: "<稳定路径>"` 指向 `world.*` 或同根的 `map` 键路径 / `arrayKey[id=xxx]` 寻址（严格拒绝裸数字下标、通配与跨角色引用）；读取期以来源对象为基底与实例差异字段递归深合并（最大深度 4 + 环路检测），被引用对象内的公式与条件按调用者动态上下文（`self.*` / `owner.*` / `world.*`）求值，实现多角色共享单一技能/状态定义却各自按自身状态独立计算。
  - **`active_when` 条件存续门控（`src/vars/activeWhen.ts`）**：容器、数组与字典声明/实例均可声明无骰子布尔表达式 `active_when`（支持 `self.*`、`owner.*`、`world.*` 及同根相对路径，求值 fail-closed）；休眠（`false`）条目自动退出 `union`（`has_tag` / `has_abilities` 正负池）、`scan`/`get_buffs`、数值流路由、动作可见性/执行校验及隐藏 `detags` 传播；条件恢复时自动重新激活，零脏状态、回溯零漂移。
  - **渲染期 TAG 隔离、同源去重与只读文案插值**：落盘占位符条目段新增可选 `activeOnly`（缺省 `true`，隐藏休眠条目；`false` 可预览未解锁条目）、`expandRef`（缺省 `true`）与 `dedupeRef`（缺省 `false`，同占位符多实例引用同源时首次完整展开、后续仅保留实例差异与 `id`/`name` 折叠长文案）。展开基底末端时保留来源侧有效 `tags` 并强制经同一读者 `evaluateTagFilter` 过滤，绝不绕过认知隔离；放行的字符串末端内 `${self.*}` / `${owner.*}` / `${world.*}` 在渲染期按同一读者 TAG 过滤做只读插值（未放行替换为空串，绝不落盘）。
- **抽象持续效果原语（`src/vars/statusEffects.ts`、`src/application/statusEffects.ts`）**：
  - **角色系统分支 `statuses[]`**：角色根新增必填自由可写系统数组 `statuses`（元素类型为系统类型 `status_effect`，默认 `[]`），每条实例支持 `ref` 指向世界定义（如 `world.status_defs.burn`）、`active_when` 条件开关、隐藏内容侧可见性槽 `tags`/`detags`（机械生效与认知可见性解耦）以及参数化字段：`id`/`name`/`describe`/`source_cid`/`stacks`/`enabled`、计时形态 `duration_mode`（`fixed_time` 按绝对分钟 `expires_at` / `fixed_turns` 按剩余轮次 `remaining_turns` / `indefinite` 无限期）、周期结算 `tick_interval`/`next_tick_at`/`turns_until_tick`/`periodic_effects`、免疫与豁免 `immune_tags`/`apply_save`（`negate`/`half`）/`periodic_save`（`tick`/`turn`）、对称池通道 `attachtags`/`removetags`/`attachabilities`/`removeabilities`/`host_detags`、数值修正 `modifiers`（`string_list`，`scan`/`get_buffs` 原生支持）、动态路由 `routes`、调度影响 `block_action`/`delay_timer` 与到期动作 `on_expire`（`clear` / `resume_actor` / `trigger_gm`）。
  - **正负对称与自动联动（绝不直写从动变量）**：`unionTerms`（`attach` 通道）自动汇总生效 `statuses[]` 的 `attachtags`/`removetags`（致盲/失聪）与 `attachabilities`/`removeabilities`（沉默/禁魔）；`mergeAttachMounts` 自动汇总生效状态的 `host_detags` 注入宿主角色根（实现可逆隐身，20 级系统全知不可剥离）；`varWrite` 自动并入生效状态的 `routes`（实现可逆护盾/过载拦截）。多状态叠加时须全部移除/到期才恢复，回溯零漂移。
  - **调度器与生命周期结算**：`SimChar`/`SchedulerCharacter` 派生 `actionBlocked` 与 `nextStatusEventAt`——被封锁角色不作为主动行动者弹出且决策规划器硬拒绝其主动决策，而 `nextStatusDue` 驱动时间轴产出 `status_tick` 命令（`DerivedPhase = "await_status"`），经 `settleTimeStatuses` / `settleTurnStatuses` 按确定性 `VarChange[]` 结算周期效果（走 `applyVarDeltas` 享受数值路由）、周期豁免与到期动作（`resume_actor` 恢复 `timer`、`trigger_gm` 置位 `gm_trigger`），并在末尾执行 `reconcileDeadCharacters` 与 `rederiveGroups`。死亡角色保留尸体上的 `statuses[]` 但不再触发 tick/豁免/行动恢复。前端状态栏将 `statuses` 隔离出作者变量区，并以尊重拟真 `denied` 遮蔽的持续状态徽章条呈现。
- **角色自有数据**：relations / 长期记忆由角色决策包驱动，经 program 通道落账；relations = `{cid, name?, impression?}[]`（消费按元素 cid 匹配）；两者均为自由字段，直编可改。
- **通用 Trigger（纯变量 DNF 触发引擎：`src/vars/triggerExpr.ts`、`src/vars/triggers.ts`、`src/application/triggerEffects.ts`）**：
  - **纯变量 DNF 范式与多轴嵌套量词**：每条触发器声明 0..N 个外层绑定轴 `bindings: [{var, source}]`、1..N 条析取分支 `branches`（分支间 `∨`，分支内纯变量条件合取 `∧`）与共享效果链 `effects`；条件求值无骰子、确定性、`ref` overlay 与 `active_when` 感知，支持 `all` / `any` / `count_where` / `sum_where` / `len` / `has_tag` / `has_ability`（嵌套深度上限 `MAX_QUANTIFIER_DEPTH = 3`）、`${expr}` 与 `%` 模板插值，以及跨轴顶层合取等值键哈希索引剪枝 `evaluateBindingTuples`。
  - **4 条内置只读核心触发器与防篡改**：`parseTriggersRegistry` 始终合并并守护 `sys_gm_interval`、`sys_upgrade_ready`、`sys_death_cleanup`、`sys_contact_channel` 的全部 `readonly: true` 核心分支、绑定轴与内置效果前缀（不允许删改或禁用，允许作者追加平行非只读 `∨` 分支与尾部额外效果）；自定义触发器不得占用 `sys_` 前缀或把分支标为 `readonly: true`。
  - **边沿激活、`while_true` 自动撤回与 10 类效果**：在角色决策、GM 裁决、`status_tick`、编辑重放与状态直编提交点调用 `evaluateTriggers`（最多 `MAX_TRIGGER_PASSES = 8` 轮收敛防死循环）。当前激活绑定及其 `while_true` 撤回快照记录在 `sys.trigger_active`（经 `sys.writeRaw` 产出标准 `VarChange`，回溯完全可逆）：上升沿执行效果（`object_tag` / `content_tag` / `set_var` / `copy_item` / `remove_item` / `apply_status` / `remove_status` / `set_dead` / `trigger_gm` / `ui_event`，复用 `src/truth/varOps.ts` 与 `src/application/statusEffects.ts`），持续为真不重复触发一次性副作用，下降沿倒序撤回 `while_true` 快照并删除激活键。
  - **世界包与通信通道**：世界包可选文件 `triggers.json`（缺文件 = 仅内置触发器）经 `GET/PUT /api/worlds/:setId/triggers` 读写校验并在新会话拷入 `sys.json`；触发器产出的 `ui_event` 随 `CommitNotice` → `SessionTransition.changed.uiEvents` 广播至前端 WS 客户端（含 `rollback_and_continue` 合并窗口，提交失败自动丢弃）。
- **次级单位与创角 GM**：角色按系统末端 `unit_tier`（`"primary" | "secondary"`，缺省 `"primary"`）分为正式角色与次级单位两层。**次级单位是正式角色变量树的严格真子集**：模板层在 `character` 子树任意声明节点上以可选 `secondary: true` 标记次级单位子集（`vars-template.json` 保留），装配与建角仅物化系统必需骨架 + 标记为 `secondary: true` 的声明子树，省略 `level` / `relations` / `initial_memories` / `tools` 等重型字段，不参与频道、联系、唤醒与升级投影；复数群体以系统末端 `unit_count`（非负整数）与从动系统末端 `swarm_multiplier`（非负有限数）表示——多个同质单位共用单一实体与单次 LLM 调用，`vars-template.json` 顶层可选 `swarm_scale`（离散查表 `{kind:"table", values[], overflow?:"clamp"|"linear"}` 或公式 `{kind:"formula", expr}`，公式仅允许变量 `count` 且禁骰子表达式，缺省倍率恒 1）经 `computeSwarmMultiplier` 确定性求值，减员或直编数量时同步重算。提示词矩阵新增 `secondary.decision`（次级单位决策模板）与 `gm.create_character`（创角 GM 模板）；模型配置新增 `agentPresets.secondary` 独立预设槽位（未绑定回落到 `character`）。创角 GM 经 `CharOpRequest`（`create_secondary` / `create_primary` / `promote`）通过 `charCreateEffects` 生成或补齐合规角色树；由于真子集契约，次级单位晋升（`promote`）完整保留原有变量并补齐正式角色重型字段；实体新增与删除均经 `CharactersStore` 实体级可逆 `VarChange` 落账，回溯精确还原。HTTP 层通过 `POST /api/session/char-ops`（载荷 `{baseRevision, op}`：400 非法入参零落盘、404 无活跃会话、409 `REVISION_CONFLICT` / `SESSION_BUSY`）经 `SessionCoordinator.executeCharOp` 串行执行并返回 `{ok:true, data:{cid, revision, snapshot}}`；`actorView.actions.targetCandidates` 对次级单位透传 `unitTier` / `unitCount` / `swarmMultiplier`。
- **wire 与存档**：WS snapshot/transition 与 `PUT /api/session/state` 的 `characters` 一律单树；`GET /api/framework` 下发框架声明 raw + 策略表；`GET/PUT /api/session/state/sys` 增 `progression` 单键。`schema_version = 44`；版本闸只认当前值，旧档与平铺档一律拒载、无迁移。


### 3.5 TAG 系统（选择层）

- **TAG = 内容可见性的判定通货（1–20 级硬范围）**：内容侧挂载 `{name, level}`（同级 = `∨`、跨级 = `∧`），空组无约束，无 TAG = 恒通过（adr/0007）。等级拓宽为 `1–20` 并划定硬范围：
  - **`1 .. P` 级（感知层，`vars-template.json` 可选 `perceptionLevels = P ∈ 1..5`，默认 `1`）**：`LV1` 为本能感知通道（`vis`/`aud`/`cid` 等），`LV2..P` 可选全局必备进阶感知，允许留空；
  - **`(P+1) .. 15` 级（普通认知层）**：从 `P+1` 起步连续向上垒筑，不同认知途径同级取 `∨`，严禁按知识品类拆频段；
  - **`16–19` 级（叙事全知与世界级秘密储备）**：承载世界观内多档叙事全知穿透阶梯（后台角色虚拟挂载 `fappear@19`）；
  - **`20` 级（系统全知强制独占）**：仅面向 GM、正文渲染与状态栏全知视图；**严禁任何双侧/作者/GM TAG 写入 20 级**（作者与写通道合法等级为 `1..19`），且 **20 级恒不可被 `detags` 剥离**。
- **双侧解耦与四象限正负对称**：
  - **对象侧（`tag_object_list`，纯名集合，兼容 `string_list`）**：正向 `attachtags`（角色根/装备/技能/状态），负向 `removetags`（可选，根与任意 `attach` 子树递归收集），最终有效持有池统一正名为 **`has_tag`**（`union` 从动公式 `= (⋃ attachtags ∪ sys) \ (⋃ removetags)`，不再占用 `tags`）；
  - **内容侧（`tag_content_list` / `tag_list`，`{name, level}`）**：正向 `tags`，负向移除 `detags`；**全类型实例节点**（角色根、世界根、容器、数组元素、字典条目、末端）均支持不占业务键名的隐藏内容侧 `tags` 与 `detags` 槽（`RESERVED_CHILD_KEYS = value/tags/detags/formula` 全容器统一生效）。
- **`vars-tags.json` 分层附加与自顶向下合并/剥离**：
  - `vars-tags.json` 每节点成对支持 `tags` 与 `detags`（等级 `1–19`），`array`/`map` 节点除整型挂载 `{tags?, detags?, array|map}` 外支持 `element.children` 细粒度按子字段挂载/移除；
  - `resolveAttachLayers` 保留逐层 `{tags, detags}`，`mergeAttachMounts` 经 `applyTagDelta` 自顶向下依次叠加模板与实例的 `tags`、扣除 `detags`（20 级硬保护），自然支持不透明容器+发光体、角色公开经历与隐身角色等范式。
- **内置 TAG 常量与双全知求值契约**：TAG 为自由开放词表（任何非空字符串天然可用，无需预登记）。`src/tags/registry.ts` 持有协议常量：`TAG_CATEGORIES`（固定 `["cid", "channel", "location"]`）与 `SYSTEM_TAG_NAMES`（含 `aud/vis/A/V/fappear/全知/系统全知/强制全知（兼容别名）/upgrade/bonus` 与三个开放类别同名记号），经 `GET /api/framework` 下发供前端补全建议（纯 UI 提示，不限制自由输入）。`evaluateTagFilter`（纯逻辑零 IO）区分**叙事全知**（`omniscience` 权重 `0..19`，覆盖 `<= N` 级非空组，永不触及 20 级）与**系统全知**（`系统全知` 独占 20 级；GM/正文/全知视图持权重 19 + `系统全知` 穿透全部 1–20 级）；进度门控挂载等级为 `P + 1`（默认 2）。
- **`.tags` / `.detags` 写通道与非法 TAG 清洗**：`writeVars` 开放 `<任意合法路径>.tags` 与 `<任意合法路径>.detags`（含根自身，支持 `=` / `+=` / `-=`，经 `VarChange` 完整可回溯；仅程序末端拒写）。全通道硬拒 20 级及越界等级；对象侧禁写系统全知；`cidInstances` 存在时对 CID 形态名（`/^C\d+$/`）执行防手误校验——`generic`（GM）通道自动静默清洗未知 CID 与已被模板/上级等价覆盖的冗余条目，不污染实例；`admin` / `program` 保持严格报错校验。
- **四根过滤统一收进引擎**：events/lores/characters/world 四大内容根同构——末端一律 `{value, tags, detags?, formula?}` 外壳，投影层按 `resolveAttachLayers` + `mergeAttachMounts` 逐层合成有效 TAG 后过 `evaluateTagFilter`（后台角色虚拟挂载 `fappear@19`，自豁免）。管线接线见 §7.1。
- **出向行动能力池与返回侧硬校验（`src/vars/abilities.ts`）**：
  - **可选全局能力注册表（`abilities.json` → `sys.abilitiesRegistry`）**：声明 `{ abilities: { <id>: { description? } }, channels?: { <channelId>: { description?, required_abilities } } }`，覆盖核心输出通道与系统标记（`dialogue`/`action`/`inner`/`contact`/`wake`/`leave`/`confirm`/`gm_request`/`upgrade`）；缺文件 = 空注册表（对既有世界包零影响）；配置了非空 `channels.*.required_abilities` 时，装配期 `parseSys` 要求模板声明 `character.has_abilities`。同步提供 `GET/PUT /api/world/abilities` 与 `packDiff` 比对。
  - **一等值类型 `ability_list` 与 `union` 对称差集**：角色根、装备、技能、持续状态可声明正向 `attachabilities` 与负向 `removeabilities`（`ability_list`），角色根从动池 `has_abilities = (⋃ attachabilities) \ (⋃ removeabilities \ ⋃ ban)`（`union` 支持显式 `{ ban }` 负向项，不支持 `sys` 项；写通道 `admin` 严格校验注册表、`generic` 静默清洗野能力名）。
  - **动作 `required_abilities` 与 TAG 后二次纯与过滤**：动作定义支持可选第 9 键 `required_abilities`（`ability_list` / `string_list`，缺省 `[]`，编译期校验注册表）；`readActionScope` 对公共动作先 TAG 过滤再执行 `required_abilities ⊆ has_abilities` 纯与过滤，私有动作跳过 TAG 但同样执行能力过滤。
  - **统一注入与返回侧硬校验**：`ActorInjectionProjection` 新增 `abilities` 分区并与 `contact`/`leave`/`wake`/`upgrade` 同源联动；程序组装源新增 `available_outputs`（供 NPC 提示词注入当前开放/禁用通道）；玩家前端 `play-input.js` 纯消费 `actorView.abilities` 置灰受限输入块与标记钮。`DecisionPackageSchema` 放宽为纯结构契约（`inner` 可选、无静态 `action || dialogue` 限制），由 `validateDecisionAbilities` 统一实施通道能力硬校验与动态最低完整性判据（常规世界仍要求 `inner` 必填且 `dialogue`/`action` 至少其一；`dialogue` 与 `action` 同被能力禁用时允许仅提交 `inner`；三者全禁允许空决策 `{}`；`action` 标记由各自 `required_abilities` 独立门控，不与自由行动文案通道混用）。NPC 在 `CharacterActivation.decide` 接入语义校验回调，违规输出携带精确缺失能力错误触发结构化纠错重试；玩家、NPC 与编辑重放同经 `planActorDecision` 与 `executeActionMarker` 硬校验兜底。

### 3.6 进度：经验、等级与点数

- **等级容器**：角色 `level = {current, upgraded}`（系统字段）——`current` 当前等级（事实，可经 delta 写），`upgraded` 是「已处理升级事件的等级」水位（机制唯一写，开局 = current；只在一次升级事件全部处理完后置为 current）。Incident 错位度读 `level.current`；世界包角色文件写完整容器。
- **经验与曲线**：经验是作者变量（模板声明），表示**当前等级内已积累的经验**（每级从 0 起，不是累计总经验）；世界包 `progression.json`（可选，档内副本 = `sys.progression`）声明 `expPath`（`characters.{cid}.<路径>`，装配期解析到合并声明树的 number 末端）与分段曲线 `[{untilLevel, perLevel}]`（`perLevel` = 从当前级升到下一级所需；untilLevel 严格递增、null 只能末段；一级一阈值 = 每段一级）。**只有写 exp 时**结算溢出（GM delta；新档装配时对种子 exp 结算一次）：`while (exp >= 需要) { exp -= 需要; level += 1 }`，余数结转下一级、可一次升多级；升级与 exp 余数、事件式发点同批落账。直编等级/经验不触发结算（人工调试），也不再有每步反查物化；`downgrade=regrant` 时降级把 `upgraded` 一并下调。无配置 = 经验不被消费。
- **事件式发点（bonus 单账本）**：角色 `bonus`（系统字段，已发未花，开局 0）是唯一账本。发点只在 `level.current` 被程序写入且增加时发生：`credit = floor(newLevel − max(oldLevel, upgraded)) × pointsPerLevel`，`credit > 0` 时 `bonus += credit`（等级不增加绝不发点，故无需额外水位字段；`upgraded` 只在升级事件处理完成后推进）。两条写路径都接：① 行动者步开始的曲线物化（`syncProgressLevels`）；② GM deltas 写 `characters.{cid}.level.current`（事件式升级）。状态直编（整体替换）视为人工调试，不自动发点。回档/重放时 bonus 与等级变化在同一批 VarChange 中，反向自然还原。
- **升级标记与面板**：`progression.json` 的 `allocate.targets` 声明加点目标表（每项 `{id, path, label?, mode, gate?}`，id 与 path 均表内唯一）：`path` 是 `characters.{cid}.<路径>` 绝对路径（可落在任意 number 末端，从动变量拒作目标）；`mode` = `{kind:"fixed", value}`（1 点 = +value）或 `{kind:"dice", expr}`（1 点掷一次，增量 = 各次总和）；`gate = {tags?, minLevel?}`（各项满足才可加点：`tags` 所列每个名称都出现在角色 `tags` 池里（池的来源 = 模板 union 项：自身 attachtags / 指定子树 / 系统项；技能、物品、装备的 attachtags 只有被 union 纳入才算），`minLevel` 要求 `level.current` 达到门槛）。DecisionPackage 的 `upgrade` 标记 `{allocations:[{target, points}]}`（target = 目标表 id、正整数点数，至多一个、可与任何其它标记共存）在 planner 内**先于动作**结算：先要求存在未处理等级（`current > upgraded`，否则整步拒绝「没有待处理的等级」）→ 校验总额 ≤ `bonus` → 逐目标解析 `path` 并校验门控（任一目标锁定 = 整步拒绝）→ fixed 按点加 `value`；dice 每点掷一次、整步只投一次（预览副本算出结果，live 复用同一结果，不重掷；编辑重放时若加点请求未变也复用原投掷，改变点数/目标才重掷）→ 同一 `target` 的条目先合并点数；逐目标读实例现值（未初始化按 0），以 `=` 写入「现值 + 增量」（落成显式值） → `bonus -= spent`。**结算不推进 upgraded**（技能线多轮结束后由 planner 一次性置为 current）；非法整步拒绝。`result.upgrade.allocations` 逐条记录 `{target, points, delta, rolls?}`（dice 模式带各次投掷值）。`GET /api/progression` 供游玩页面板（配置 enabled/pointsPerLevel/downgrade/skillOptions/skillChoices + 玩家视图 level/bonus/canUpgrade + 逐目标 attributes（target=id/label/path/mode/modeText/value（null = 未初始化）/detail（同层上限与当前）/enabled/lockedReason?）+ 技能流程参数；目标集 = 档内 `allocate`，缺省 = 无目标），玩家视图的 `canUpgrade = level.current > level.upgraded` 是**唯一入口条件**（bonus 仍返回供显示/预算——余额不为零但等级已处理完不可进入）；锁定目标在面板置灰，确认后把标记并入下一次发送（不另发命令）。**兼容口径**：缺 `allocate` 的档 = 无加点目标（`allocate: []`），升级只发点不加点。门控只作用于**加点结算与玩家面板**；AI 决策面板仍列出全部属性，因此对 NPC 可达目标设门控时，AI 误选未启用目标 = 整步拒绝（与其它非法标记同口径）——作者应避免对 NPC 目标设门控，或在提示词里说明。
- **数值形态约定（作者按形态声明，框架不校验）**：加点只落 `origin` 或 `real`，数值按用途分三种形态——**资源型**（HP/MP）：`origin` 是加点落位、`max` 从动（由 origin + buff 结算）、`current` 是运行值，GM 直调只应作用于 `current`（`max` 从动后引擎天然拒写；`origin` 不进 GM 视图，靠注入/提示词约束，不做引擎硬约束）；**不可加成长型**（如年龄）：`origin` = 开局值、`current` 从动 = `origin + (世界时钟 − 开局时钟)`；**可加成长型**：`origin` 原始值、`theory` 从动（同 current 算法）、`real` 是加点落位且游戏里真正生效的变量。目标表只按 `path` 写值，框架不校验三种形态是否配齐。
- **两个系统 TAG 与两段提示词**：升级入口与余额播报各由一个独立系统 TAG 门控。`upgrade`：tags 池 union 的 `upgradable` 系统项在 `level.current > level.upgraded` 时并入池，投影层在 `level.upgraded` 末端**常挂**该 TAG（不随条件增删，条件只决定池内是否持有），只门控**升级入口/升级语法段**。`bonus`：`has_bonus` 系统项在 `bonus > 0` 时并入池，投影层在 `bonus` 末端**常挂**该 TAG，只门控**余额播报**。两个门控挂载都用独立等级组（2 级；1 级与 vars-tags 的 cid 类属主挂载同级取或，无法单独门控）——池内持有该 TAG = 放行，不持有 = fail。`upgrade_notice` 以 `{characters[*].level.upgraded}` 为门控路径，文案只讲升级（target 取加点目标 id、每点按目标模式的换算生效、可追加 `{"type":"upgrade","allocations":[...]}`、一次处理全部待处理等级、先加点后动作、未启用属性不可加点），**不引用 bonus 路径**；`bonus_notice` 以 `{characters[*].bonus}` 为门控路径，有余额 = 「你有未使用的 N 点属性点数，可以在下次升级时使用」、无余额 = 「你没有多余的属性点」，**每回合都注入**。角色决策模板并列挂 `{{upgrade_notice}}` 与 `{{bonus_notice}}` 两个模块（空模块丢弃）。
- **技能线（多轮子对话，步内一次提交）**：`progression.json` 的 `skillOptions`（缺省 3；0 = 不做技能流程）与 `skillChoices`（缺省 1，当前只支持 1）。升级标记存在时，步内顺序 = 加点（不推进 upgraded）→ `rounds = max(0, current − upgraded)`（升级处理前的差值）→ 同一子对话内连续跑 n 轮：每轮 `skill.generate` 生成候选（输入 = 该角色面板/等级/属性/可分配点数 + 全部动作（公共 ∪ 该角色私有）+ 候选数 + **前几轮候选与最终选择摘要**）→ 框架校验 → 单选或放弃（**玩家 = 界面选择**（Display.skill_choice 请求/应答，WebUI 实现；CLI/headless 无实现时回落 AI），**NPC = `character.upgrade` 契约**；同样显式携带前几轮摘要）→ 记录本轮。所有轮结束后把**完整子对话**写进 `result.upgrade.dialogue`（每轮完整 skill/action 定义 + chosen + 生成/选择原文），选中的技能/同名动作在该步内整组追加到 `skills`/`actions`，与加点、`upgraded = current` 及该步其它 changes **一次提交**（选择不逐轮落盘；不新增 seq，回档/重 roll 天然重跑整步）。**重开编辑**：回滚到该升级步后（它成为当前步），折叠面板可逐轮重新生成（预览副本上跑，不写 live）、编辑候选 JSON、用下拉直接改写本轮选择（含「放弃」）、让 NPC 重新输出选择契约；「应用」= **step-edit**：在 draft 上反向该步原有技能/动作段 → 按新对话校验并重放 → 替换 effects 里的技能段、更新 result.upgrade → `commitTruth` 一次提交（reason=admin_edit，revision+1、不新增 seq）；加点/upgraded/动作等非技能 changes 原样保留。非当前步的面板只读。框架校验：技能四必需键（`effects` 支持 `string` 或键值映射 `{<效果名>: {effect, group?}}`）+ 可选 category schema、技能名角色内唯一（与既有 skills 及前几轮已选不重名）、动作八键/公式可编译/路径口径与既有动作一致、动作名 = 技能名、动作名在角色可见作用域内唯一；违规 = 本次生成/应用失败。失败语义：单轮生成（含校验）重试一次仍失败 = 该轮记 `note`、无技能，继续下一轮；选择失败 = 该轮 `chosen: null` + note；放弃 = `chosen: null` 无 note；`skillOptions=0`/无 progression/`rounds = 0` 时只加点并直接 `upgraded = current`（不发技能）；中断走既有停止通道。`result.upgrade` = `{allocations, spent, remaining, skills?: {rounds:[{options, chosen, note?}]}, dialogue?: {cid, rounds:[{options, chosen, note?, generationRaw?, choiceRaw?}]}}`（无技能流程省略），历史玩家/角色卡按轮展示升级摘要 + 可折叠子对话面板（当前步可编辑）。
- **私有动作的提示词注入**：占位符目录新增 `private_action_catalog`（落盘路径 `characters[*].actions[*]…`）——characters 根的 cid 类 TAG 附加使角色只见自己的私有定义；`character.decision` 与 `skill.generate` / `character.upgrade` 模板在公共动作目录之外并列注入它，GM 不注入私有（GM 不用动作标记）。
- **写权**：`自由` 字段（作者变量、`name/reaction/omniscience`、`level.current/upgraded`、`bonus`、`location`、`initiative`、`relations`、`long_term_memory`、`tools`、`skills/actions`、`world.actions` 及挂载在系统沿途节点下的作者分叉）可经 generic（GM deltas/动作/加点）与 admin（直编）写；`仅程序` 字段（`cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`channel_role`、`channel_methods`、`timer`、`appearance`、`world.time` 系统末端及整容器写）只有 program 通道可写。`level.current` 写入同批结算事件式发点与降级语义；`location` 整体 `=` 校验 `location.name` 非空，其余扩展子字段按模板声明校验。

---

## 4. 时间与调度：连续时间轴 DES

### 4.1 时钟与计时器

- **连续时间与绝对分钟真相**（硬性要求，不做时间量子化）。世界时间落盘唯一系统末端 = `world.time.clock`（非负安全整数分钟，`0 <= clock <= Number.MAX_SAFE_INTEGER` ≈ 171 亿年，仅程序写；推进时钟经 `WorldStore.setClock` 只写 `world.time.clock`，保留其外壳 tags 与 `world.time` 下作者兄弟分叉）；内核不再硬编码简化公历或 `periods`。每次 `setClock` 先级联 `world` 根（重算 `world.time.*` 扩展分叉与 `world.calendars[]`），再将整棵 `world.time` 动态只读投影（`projectionOnly`）给角色根的 `time.*` 并级联依赖它的角色根。
- **可配置 `span` 单位换算与声明式多历法 `world.calendars[]`**：GM 裁决包仍输出相对时长 `span = {y?, m?, d?, h?, min?}`，经 `spanToMinutes(span, timeUnits)` 折算并写入 `timer = clock + ...`（`minutesToText` 复用同一单位表）；`vars-template.json` 支持可选顶层 `timeUnits` 覆盖默认地球参考表（`y=518400（360 天）/ m=43200（30 天）/ d=1440 / h=60 / min=1`）。作者可在世界根声明 `world.calendars[]`（标准约定元素 `{ name, T: { name, text }[], format?, period? }`，每个末端均支持可无损 JSON 往返的实例级独立 `formula` 与内容侧 TAG，天然支持负年份、多星历与 TAG 认知隔离）；**不再设立后端专用 `clock` 组装源**（已从 `ASSEMBLED_SOURCES` 移除）——提示词占位符（如 `baitan` 的 `{{time}}`）直接读取变量路径 `{world.calendars[*].format}` 走标准变量 TAG 过滤，前端状态栏直接读取 `world.calendars[]` / `world.time.clock` 并按 `status.denied` 隔离可见历法，多可见历法时提供轻量历法选择菜单。
- **timer 是角色变量**（到期时刻，绝对分钟标量），只能由 GM 裁决派生：GM 输出时长 span，程序锚定当前世界时钟折算 `timer = clock + toMinutes(span)`，钳制 span ≥ 0（`{min:0}` = 立即到期）。角色决策不含 span。**行动耗时概念不存在**——时长是唯一时间跨度设置单元（adr/0001）。
- **调度 = 投影**：扫描全体角色 timer 取最近到期者激活，时钟跳转到该到期时刻——时间轴无独立存储；组、行动顺序、游标、phase 全部从角色变量 + archive seq 序列派生，回溯零特例。
- **时钟模型**：时钟只在弹出最近 timer 时跳转——组运行期间（无论多少行动周期）时钟冻结在当前到期时刻，无"对话期间世界暂停"特例。

### 4.2 同步组（派生状态）

**组不是实体、不持有任何变量——它是程序从角色变量派生的状态。**

- **Group 变量 = {组编号， 组位置}**：`组编号=0` = 单人组（恒有值），`[1,n)` = 多人组编号；**组位置总绑定先攻最高者的 CID**（= 其 location；领头者变更则重绑，同值取最小 CID）。
- **成组 = timer 一致 + location 一致（自动）**；邀请可跨地点并入（§4.5）。**GM 不设组，只设各角色的 location/timer**——组划分表面自动、实际由 GM 决定（划分判据都是 GM 写的）。
- **入组劣后**：角色入组时自身位置 ≠ 组位置 → 先攻 -1（远程参与的代价）。
- **单活跃组不变量**：任意时刻只有一个组在前台行动（DES 串行弹出）；同一到期时刻弹出多组 → 逐组串行（按组内最高先攻值降序，同值比该成员 CID 升序），每组跑至 GM 结算为止（GM 给出的时长必非 0，成员推入未来后本组自然让位）。后台判定纯按 timer——前台组成员结构上不可被联系。
- **组 id 指派并保稳**：成员集精确匹配 → 保留原 id；纯增员/纯减员 → 继承原 id（分裂取最大子集，并列取最小 CID）；合组 = 人少并入人多。不由 hash(location+timer) 派生——连续轮每圈重设 timer 都会换 id，连续场景判定即垮。
- `location` 是系统沿途容器（系统末端仅 `location.name`）：`name` 是 GM 裁决时赋予的自由文本（以世界包为参考、提示词管理），同地判定按 `name`；作者可在 `location` 下自由扩展 `level` / `region` / 坐标等字段——若声明 `location.level` 则供突发事件错位度 D 使用（§4.8），未声明时突发错位度按 `D = 0` 中性基线计算（纯时长驱动）。
- 感知隔离按同步组执行：密室私谈、分头行动在结构上成立；跨地点私密性归未来的顶层 TAG 过滤（ROADMAP）。

### 4.3 行动周期与先攻

- **行动周期** = 连续场景内所有成员各行动一次，纯回合制；后行动者经 #当前场景 注入先行动者言行。
- **先攻（initiative）= d20 + reaction**：代码侧确定性投掷，**总值同值即"同时"**——同值者同批激活、互不注入（同时性的迷雾）；意图冲突由 GM 对抗检定叙述。结果写入角色变量，结构为 **{先攻值， 组编号}**——组编号变化即重置（归 0 除外：保留旧值供重新入组复用）；入组时组编号对上 → 复用，否则单独补投插入既有顺序（补投不波及全组）。reaction 是可成长变量，开场全员同值。
- **行动顺序表**：顺序 = 派生（initiative 变量现排，只有前台组用）；**已行动位 = 角色 acted 变量**（快照落盘、随 changes 落账可回溯）；**周期计数 X = 世界变量**（完成 +1、GM 激活清零、达 N 周期末强制 GM）。acted 变化有且仅有四种：行动后 → 已行动；全组已行动 → 全员重置、X+1；组结算进后台 → 全员重置、X 归 0；组减员至单人 → 幸存者重置、X 归 0（新独奏节奏起点）。
- **周期补完**：前台组不变 ⇒ 已行动状态不变、未行动者继续直至全员行动完（中途 GM 不动已行动位，无特例）；人少并入人多的组变动发生在补完之后。

### 4.4 无判定轮与标记

**无判定是周期的默认形态，GM 激活是例外。** 一个行动周期内无人立 GM 请求标记，整个周期即无判定——角色照常输出台词与行为（二者有其一即可），GM 不激活。

- **GM 激活两种触发**：
  1. **标记触发**——周期内有人立 GM 请求标记（或联系标记，见 §4.5）→ **立即激活**（不等周期末——判定不能等，否则其他角色会基于未裁决状态继续行动；但**同先攻批必须全员行动完才激活**，批内同时性不被裁决撕裂）；
  2. **硬保险**——距上次 GM 激活满 N 个行动周期（N = `settings.json` 的 `gmIntervalCycles`，设置页可编辑）→ 周期末激活；**前台仅 1 人时阈值恒为 1**（单人连续行动不成立，每动必结算）。玩家输入计入周期计数。
- **标记（Marker）**：DecisionPackage 的可选 `markers` 数组，每条 `{type, ...params}`——`gm_request` / `leave`（二者互斥）/ `contact{tool, targets[], mode?, publicCids?}`（tool = 角色树 tools 中的工具名，目标须在该工具的 list 内；mode/publicCids 只控制邀请者一侧） / `wake{target}` / `confirm{mode?, publicCids?}`（只控制被邀请者一侧，被唤醒时忽略） / `action{action, targetIds[]}`（每步至多一个且只能与 gm_request 共存）/ `upgrade`。程序只读结构化字段、不做行内文本解析。标记本身即抛、不直入工作集——解析后只有即时程序作用；**注入镜像 = 程序在消费点生成的系统通知条目**（gm_request/leave/contact；confirm 是应答本身、wake 是即时调度作用，二者均不生成），随工作集清算消亡（条目结构/挂载见 §6.1，取舍见 adr/0013）。
- **离开标记**：只对**频道持有者**可用（普通同地点组不输出 leave，离组只由 GM 结算；非持有者输出 leave = 整步拒绝）。程序先清自身频道（principal 清同频道全体 holder 的 channel/role/methods，其他 holder 不动 group/timer），再按本地/异地处理自己：本地（含 group=0 单人）组归 0 后立即重派生（同地同 timer 回原组，timer/appearance/acted 不变）；异地组归 0 + timer 置 null + 在场位置 false（冻结到当前前台组 GM）。离场不触发 GM，结算推迟到下一次 GM 激活；频道生命周期由 leave / 拒绝 / 同地清理 pass 管。
- **唤醒标记**：把**同地点、后台（timer === null 或 timer > clock）、无频道、不在行动者当前组**的角色叫醒进入接受/拒绝。程序当场把目标 timer 置当前时钟（立即到期、进入应答激活），**不改变 group、不分配频道、不触发 GM、不生成通知**；目标按邀请应答流程处理（见 §4.5），接受并入行动者组、拒绝恢复唤醒前 timer 与 group。
- **软保险**（防无判定轮无止境）：提示词层的退出期望管理。

### 4.5 邀请与频道

**邀请 = 两类（kind）共用角色根系统容器 `pending_invitation` 与调度纯函数 `selectPendingInvitation`**：`contact`（远程联系，分配频道）与 `wake`（同地唤醒，不碰频道）。每个受邀者自身落盘 `characters.{cid}.pending_invitation`（`{ kind, contact_seq, inviter, tool, mode, public_cids, pre_wake_timer, armed }`，空态 `kind = null`，全走 `VarChange` 可完全倒序回溯）：`contact` 登记时 `armed = false`、GM 步置 `armed = true`；`wake` 创建即 `armed = true` 并记录 `pre_wake_timer`；应答提交（接受或拒绝）时置空。调度器 `selectPendingInvitation` 直接扫描已 `armed` 的角色按 `contact_seq` 升序、同 `contact_seq` 目标先攻降序选出 `PendingInvitationView`。

- **联系邀请**由**联系标记**发起（工具 = 角色树 `tools` 中的 name，如 电话/视频/远程开门…… + 对象列表）。**目标至少含一个异组角色**（异组 = location 不同，或 location 相同但 timer > 0）；目标只能是**后台角色**（前台组成员结构上不可被联系），且**每个目标须在邀请者该工具的 list 内、与邀请者工具 methods 至少有一个 A/V 交集**（目标多工具取交集最大者，平手按工具名升序；全局交集 = 频道 methods）。**同组目标默认同意**、无需应答激活，单纯赋予频道变量；异组目标按常规顺序应答。
- **延迟生效**（防时钟抢跑）：联系标记**触发 GM 立即结算**（标记本身不进任何注入；其通知条目进工作集、GM 恒见），邀请在**邀请者所在组下一次回到前台时**才激活异组受邀者（timer 置当前时钟、立即到期弹出应答）；若其他组 timer 更早，他们先行动。
- **唤醒邀请**由 **wake 标记**发起：目标须同地、后台、无频道、不在行动者当前组。标记生效即 armed，不触发 GM；下一次派生直接把目标弹出应答（不要求行动者仍在前台——目标已因 timer=clock 进入待答）。投影的 wake 过滤用唤醒前 timer 判后台（当前 timer 已被唤醒改为 clock）。
- **拒绝**（输出理由、不立确认标记）→ 不调用 GM。contact：timer **自动还原**为被邀请前的值，失去频道变量；wake：timer 还原为唤醒前值（preWakeTimer），group 不变、不碰频道（目标回后台）。**接受**（确认标记 + 首轮回复）→ timer 归当前时钟（立即到期）直到 GM 重设，并入发起者所在组（位置 ≠ 组位置 → 先攻 -1），**首轮回复计入本周期已行动**；contact 保留频道，wake 从不分配频道。
- **频道变量（channel）**：联系标记生效即分配给邀请者与全部对象（同一 id），同时写入 `channel_role = principal` 与 `channel_methods`（邀请者工具与各目标选中工具的全局 A/V 交集，固定顺序去重、空交集 = 拒绝整步）；拒绝者失去（role/methods 一并清空）；退组自动清除。职责三合一：**防重入**（频道持有者不进任何联系人列表注入，持有者自身也看不到名单——占位符整体置空）+ **生命周期**（任意两个持有者 location 不同 → 跨场景存在；全同地 → 全清，仍非组位置的持有者离场等结算）+ **频道 TAG**（编号 = channel 开放类别实例，字段 A 言行条目挂 `频道@2` 只对同频道可见；手段 TAG A/V 由程序按 `channel_methods` 临时挂载给**频道持有者**——同地非持有者不获得，组装时并入、不常驻变量）。
- **public/private 扩员（contact/confirm 各自独立）**：contact 的 mode/publicCids 只决定**邀请者一侧**，confirm 的 mode/publicCids 只决定**被邀请者一侧**；缺省 private，互不要求一致。private 只保留 principal；public 在确认时扩员：邀请者侧取邀请者当前组、同地、同时钟、无频道的成员，只写 `channel/role=guest/methods`（group/timer/appearance/acted 不动）；被邀请者侧先按邀请前 timer 取被邀请者原组同地同时钟成员，随被邀请者并入邀请者组（group/timer=clock/appearance=true/acted=false/先攻补投），再写频道字段。publicCids 缺省该侧全员；显式给出时必须是该侧合格子集，否则整步拒绝。guest 不生成额外通知，接受/拒绝/leave 与 principal 共用同一套规则；principal 离开清同频道全体 channel/role/methods。
- **回归原组不需要专门机制**：远程成员 location 未变，GM 依其行为（如挂断电话）把 timer 对齐回原组到期时刻，同地同时自动成组即回归（组 id 保稳延续原组身份）。

### 4.6 防时间脱同步

1. **交互强制对齐**：A 对 B 说话的那一刻，B 的时钟快进到交互时刻。时间偏斜只允许存在于互不感知的区间——而互不感知时偏斜本不可观测，无害。
2. **事件即同步点**：广域可感知事件落地时，感知半径内所有角色被同时唤醒——同步由事件天然完成，无需任何宣告。
3. **感知过滤**：事件可见性 = 引擎对 `{events[*].content}` 逐末端按读者有效 TAG 集求值（落盘池 ∪ 自身 cid，adr/0002；投影全量供给）；绝对时间只在真相层，提示词中的时间/地点经占位符注入。

### 4.7 玩家同构

- **主控是时间轴上的一等实体**：与其他角色变量结构完全一致，行动同样由 GM 订立 timer；绝大多数玩家行动是瞬时的，世界体验上"等玩家"。
- **玩家输入格式与 NPC 输出统一**：输入框三块（台词/行动/内心（含意图））+ 标记按钮 + relations 记录按钮，前端组装为与 NPC 同构的 DecisionPackage；流区卡片与 NPC 决策卡片同构渲染；玩家轮与 NPC 轮同样可编辑（编辑对象 = 组装的决策包 JSON）。
- **暂停选项**：自动继续 / 每轮暂停 / GM 前暂停 / GM 后暂停 / 正文后暂停——前两项各自与其他互斥，后三项自由组合；服务端按会话持有，前端 localStorage 持久化。

### 4.8 突发事件（Incident）

**目的 = 激活长期休眠的组**——让角色不长期待在与自身 level 数量级错位过大的位置。

- **命中评估** = 每次常规 GM 步结束后的标准动作（narrativity≠skip 召唤正文时等正文步结束后），incident 步后不评估：对全体 timer 在未来的组（单人组同算；本次裁决 durations 覆盖的组整组跳过）按组算单次命中概率，多组命中只激活 p 最高者。
- **公式**（结构参考如下；**公式结构与参数唯一出处均为世界包 `incident.json`**，逐世界观可调——求值器 = `src/shared/formula.ts`，各公式可用变量面 = `src/scheduler/incident.ts` 文件头契约。D 双算法已实现：log_ratio 在用、absolute_diff 备用留档，配置选择）：

  ```
  D      = κ·ln((L_loc+c)/(L̄+c))        错位度（log_ratio；L̄ = 组内 level 几何平均；level 无上限）
  f(D)   = (base+amp·tanh²((D−shift)/densityScale)) · (floor+(1−floor)·σ((D−shift)/compressScale))
  g(T)   = σ(a·ln T分钟 − b)             T = timer − clock（剩余休眠分钟）
  p_命中 = f(D)·g(T)                     单次评估概率；实际打断率 = 1−(1−p)^评估次数（复利）
  p_恶性 = clamp(D + malignOffset, 0, 100)
  程度   = f(D)·sevScale + sevOffset + (2d20−2) − (d20−1)
  σ(x)   = 1/(1+e^(−x))
  ```

- **良恶/程度 = 所有 GM 激活前的固定判定**（常规 GM 用被裁决组的 D，突发 GM 用命中组的 D）：现投现算、经 fortune 占位符机械渲染注入、重跑自然重投。
- **突发 GM**：身份 = GM（同一预设、同一全知视野），专用提示词组 = 矩阵 `gm.incident` 功能组（"同一身份 × 不同功能 = 不同提示词组"首个实例）；**slim 契约** = 事件文本 + 可选 deltas，独立轻校验，不复用 durations 覆盖校验。
- **incident 步**（归档 kind=`incident`，**调度透明步**：不是裁决边界、不触发正文衔接）：deltas 落库 + **目标组全员 timer 对齐世界时钟立即到期**（可逆 VarChange）。kind 是管线语义轴、身份是模型预设轴，二者不对齐是设计（adr/0006）。
- **突发内容不落 Event**：突发步将文本与目标组写入世界根 `world.incident.{text, target_cids}`（`text` 外壳挂目标全员 `cid@1`，仅目标组角色与系统全知可见，走标准 `VarChange`），通过 `{world.incident.text}` 声明式注入；GM 结算覆盖目标组时转写为真正 Event 并清空 `world.incident`。无突发正文步——narrativity 由后续常规结算照常决定。

### 4.9 角色与主控死亡生命周期

- **与休眠解耦的框架生命状态**：角色根系统必备布尔字段 `alive`（`presence: required`, `write: free`，默认 `true`），与 `timer = null`（后台休眠）严格分离。框架不写死 HP 字段名：GM deltas、动作效果或状态直编均可写入 `alive = false`（致死）或 `alive = true`（复活），全程走标准 `VarChange` 支持倒序回溯。
- **确定性死亡清理（`reconcileDeadCharacters`）**：任意写路径（GM 裁决、动作执行、突发步、状态直编）将角色置为 `alive = false` 后，同事务幂等清零其 `timer = null`、`group = 0`、`appearance = false`、`acted = false`、`action_used = false`、`pending_invitation = null` 与频道字段（若死者是频道 `principal`，同步解散同频道全部成员），并清理其他角色指向该死者的未应答邀请；尸体、物品、变量、历史事件与既有 `workingset` 完整保留。GM 裁决同包 `durations` 与突发 `timer` 对齐均跳过已死亡角色。
- **调度与交互硬边界**：
  - `nextDue` / `selectFront` / `reconcileGroups` / `selectPendingInvitation` / `expectedGmDurationCids` 全部排除 `alive === false` 角色（死者恒归 `group = 0`，永不被弹出）。
  - **主控死亡态（`player_dead` 与旁观推进）**：若主控已死但仍有存活 NPC 持有 `timer !== null`，调度器继续推进存活 NPC（`pipeline.playerAlive = false`，旁观模式）；若所有存活角色均无 `timer` 且全部玩家角色均为 `alive === false`，`deriveNext` 返回终态命令 `player_dead`（`phase = "player_dead"`，不再误落 `deadlock` 强制死人行动），`runPipeline` 停等且 `handlePlayerInput` 拒绝主控决策输入。
  - **禁止唤醒/联系死者与动作目标生死校验**：`actorProjection` 剔除死亡候选（自身死亡时收敛全部交互），`resolveContact` / `resolveWakeTarget` / `planActorDecision` 硬拒绝；动作定义支持可选键 `target_alive?: "alive" | "dead" | "any"`（缺省 `"alive"`），前后端同步按三态校验/过滤目标候选。
- **前端呈现与出口**：游玩页主控阵亡时展示死亡横幅与 `.play-dead-bar` 出口条（提供「回溯到上一步」「继续旁观（仅存活 NPC 仍可推进时）」「返回会话列表」）；状态栏名片与详卡对死亡角色渲染 `.is-dead` 弱化态与「已死亡」微标（拟真模式 `alive` 被 `denied` 时不泄露真相）。
- **投骰纪律**：命中判定归档进 incident 步 result（roll 快照：D/T/p/良恶/程度），重跑不重投；回溯过 incident 步 → 沉睡组原样复活（timer 经 VarChange 反向还原）。incident 步同 GM 步语义可编辑（编辑 = 该步的一次新输出：反转旧 effects 后按编辑包重放——deltas 重落库 + 目标组 timer 重新对齐时钟；target/roll 命中快照是投骰凭据不随编辑改变；被停止的突发步无快照不可编辑，回溯即重评重投）。**变量消费重算纪律**：凡消费变量的运算，变量被步外修改后必须支持按新变量重算——命中评估的自变量是地点 level/角色 level/timer，执行钩子又只随步运行触发，因此**编辑常规 GM 步或正文步、回溯落点为结算轮终点（skip GM 步/正文步）、直编变量，三者一律重挂命中评估**，下次续跑/玩家输入前重投（召唤正文的 GM 步不挂——正文步会重跑或已成为 current，由正文钩子负责）。**挂起期间派生相位是盲的**（投骰不进派生层，await_player 可能是假相位）：pipelineInfo 出 `pending_incident` 标志，前端据此屏蔽输入、显示「继续」引导结算。

---

## 5. 真相层与存档

### 5.1 事件记录体系

**单一事件库，@CID 占位，渲染时身份替换。**

- **只有 GM 可以添加新事件**；所有角色（包括玩家）的言行不直接入事件库——未裁决的言行进入**当前轮工作集**，按结构组装后直接注入，直到 GM 裁决时才被转写为事件。
- 记录格式用占位符：`@C1002 对 @C0 做了某事`（**玩家固定为 C0**，角色 ID 为 C+编号）。渲染给某个读者时代码做身份替换：自己 → "我"；认识的人 → 真名；不认识的人 → 人际关系库中的印象称谓。
- **事件元素 = {id, t, seq, kind, location?, content} 全字段末端外壳**（{value, tags, formula?}，与变量树末端同构；时间和地点同样是可挂 tags 的调取对象——实际往哪些字段挂 tags 归 GM 输出契约）。可见性 TAG 挂载在 content 末端：常规 = cid 类一级（谁实际感知挂谁），空数组程序补全本轮全部行动者；感知过滤 = 引擎按读者有效 TAG 集逐末端求值，无地点成分。私密事件 = 只挂自身 cid。
- **事件头**：t 存结构化 clock 值、location 存文本（各为独立末端外壳）；自然语言时间头在注入/显示时经 world.time 的 periods 机械渲染。跨场景对话事件 location 置空（感知不靠它）。
- 真相是第三人称的，**呈现是第一人称的**：编译给角色的内容经身份替换转写为角色本人的认知。

### 5.2 变量库

- `world.json`：`{world: 纯变量树}`——含 `world.time` 沿途容器（唯一系统末端 `world.time.clock` 非负安全整数分钟；作者可在 `world.time` 下自由扩展分叉）、可选 `world.calendars[]` 声明式多历法、作者世界变量树与公共动作定义子树 `world.actions`（元素 = 完整动作定义，见 §5.3）；`TerminalInstance.formula` 存纯净 `RawFormula` 保证落盘/直编/回溯 100% 无损；GM deltas 与直编拒写 `world.time.clock`（调度经 `setClock` 专用通道），放行 `world.time` 下作者分叉与 `world.calendars`。
- `sys.json`（第五根）：`{schema_version, varsTemplate, varsTags, effectsRegistry, abilitiesRegistry, progression, triggers, trigger_active, mapsRegistry, cycles_since_gm, gm_trigger, gm_trigger_batch, pipeline:{seq, current}}`——档内结构两件套 + 数值规则注册表 + 行动能力注册表 + 进度配置 + 通用触发器注册表 + 触发器激活表（`trigger_active`，记录当前激活绑定与 `while_true` 撤回快照）+ 坐标地图注册表（`mapsRegistry`）+ 程序计数键（均经 `sys.*` VarChange 通道落账、回溯可逆）+ 步边界 pipeline；schema_version 是全档唯一盖章点（当前 47）。**版本闸只认当前值**：schema_version 不符（含旧档与平铺档）一律 `version` 类拒载、不部分加载、无旧格式回退与迁移；首次提交只写 v47。pipeline 永不进入 activation 的 world 快照。
- `characters.json`：`{characters:{cid: tree}}` 单文件，C0 与 NPC 同构——角色树 = 框架字段 + 作者变量，节点 = 容器/数组/末端，末端 = `{value, tags, formula?}` 外壳；无 `vars` 层、无 `systemTags` 键（TAG 只在末端外壳）。框架字段：`cid`（= manifest.id，建角时物化，仅程序写）、`name/reaction/omniscience`（自由）、可选 `avatar`（自由可空，仅接受安全图片文件名 `.png`/`.jpg`/`.jpeg`/`.webp`，不进入 LLM 提示词）、`level{current,upgraded}`（自由）、`bonus`（自由账本，开局 0）、`location{name}`（自由，沿途开放坐标等作者分叉）、`initiative{value,group}`（自由，两末端可 null）、`relations{cid,name?,impression?}[]`（自由）、`long_term_memory`（自由）、`tools`（自由；结构化数组，元素 = `{name, methods, list}`——name 工具名全数组唯一、methods = A/V 子集且非空无重复、list = 可达 CID 集合）、`acted/action_used/group/channel/channel_role/channel_methods/timer/appearance/unit_tier/unit_count/swarm_multiplier`（仅程序；channel/timer 可 null，channel_role = principal/guest/null，channel_methods = A/V 子集）、`attachtags`/`tags`（作者模板保留名；tags = union 从动池）。受控图片资产（世界包 `maps/` 10 MB、`avatars/` 2 MB、`icons/` 512 KB，统一经 `src/shared/imageAsset.ts` 文件名与 PNG/JPEG/WebP 魔数双校验）中 `avatars/` 与 `icons/` 在新会话启动时旁路拷入存档 run 根 `save/{runId}/{avatars,icons}/`，由 `GET /api/session/assets/:bucket/:filename` 优先读存档副本、缺失时按 `meta.json.world_set` 回退世界包。作者变量子树（`stats/exp/skills/actions/items/...`）与框架字段同根；私有动作 `actions` 与技能 `skills`（元素 = `{name, describe, effects, attachtags, category?}`，category 为世界包预置分类、可选，需在变量模板的 skill 元素类型中声明为 string 末端；角色内 name 唯一）随角色树落账与回溯。角色只注入自己的面板（含基础/上限/当前），GM 注入全体面板（只含上限/当前，不写基础值）。

### 5.3 存档（Generation 布局，统一 schema_version）

- 路径 `data/users/{username}/save/{runId}/`：`CURRENT`（文本 = 6 位零填充 revision）+ `generations/{revision}/` 七真相文件 = world/characters/events/lores/archive/sys/prompts（四大内容根 + sys 第五根 + 独立的 archive/prompts）。**schema_version 单点化**：只在 sys.json 盖章，版本闸只读 sys 一处（缺 sys.json 或字面量不符 = 拒绝加载且不迁移），其余文件 codec 不携版本字面量。- `prompts.json` = 档内提示词模板副本：新会话把世界包 `prompts/` 矩阵全量模板（`{object}.{function}.prompt.json` = character.decision / character.upgrade / secondary.decision / skill.generate / gm.adjudication / gm.incident / gm.create_character / prose.render）校验后拷入存档（缺文件/校验失败即拒装），运行期编辑只动副本。**动作定义 = 变量树的约定子树（多阶段独立检定管线）**：公共 `world.actions`、私有 `characters.{cid}.actions`（结构化数组，元素含 7 必填键 `id/name/description/group/inputs/stages/notice` 与 5 可选键 `required_abilities/target_alive/consumes_action_slot/requires_target/selectors`；`group` 声明单体/群体目标，`requires_target: false` 免选角色目标，`consumes_action_slot: false` 不受 `action_used` 行动槽限制；`inputs` 支持 `number`/`string`/`boolean`；`id` 与 `name` 在各自来源内唯一，私有名不得与公共名冲突）。公共元素 `id` 末端 TAG 与 `active_when` 是可见性闸（按角色读者求值）；私有元素对属主恒可见。`selectors` 按 `isNodeActive`、`ref` 展开、行动者 `readerScope` TAG 过滤与 `filter` 表达式同源筛选数据条目候选（`ActorActionsView.selectorCandidates` 与 `action_options` 组装源共享 `resolveActionSelectorCandidates`，执行期同源硬复核）。每个阶段支持独立 `vars`、可选通过检定 `gate`、通过操作 `ops`（`set` / `copy` / `remove` / `apply_status` / `remove_status` / `trigger_gm` / `notice`，结构化搬运/移除复用 `src/truth/varOps.ts`，`copy` 默认 `preserve_tags: false` 剥离源实例 TAG，`notice` 经 `workingset_item.action_notice_keys` 实现跨执行幂等）与失败分支 `on_fail`（`ops`/`notice`/`stop`，默认中止后续阶段）。角色经 `DecisionPackage.markers` 的 `action` 标记（`{action, targetIds?, selections?}`）执行，GM 亦可在裁决包 `AdjudicationPackage.actions` 中直接调用确定性动作（归一化 `@CID`、跳过 `action_used` 并抑制递归 `trigger_gm`）。全部变更经标准 `VarChange` 与该步一次提交并支持倒序回溯；编辑含动作的步 = 重投。`/api/actions` 只读返回 `{actions, mode}`；游玩页面板按动作名附加 marker 到本次发送，不发送独立命令。
- **步边界整代提交**：各 Store 是纯内存容器，唯一写盘出口 = `generationRepository.ts`，唯一提交入口 = `commitExecutor.ts`（CommitPlan = transactionId/baseRevision/reason/changes，plan 不落盘）。原子提交：临时目录 → 重读校验 → rename → CURRENT 切换；保留 current+previous，加载遇损坏回退上一代（灾备）。
- 步变化分段 `changes={setup, effects}`（轮首 setup 段 + 本步 effects 段）。
- **旁路产物**留 run 根不进 Generation：`meta.json`（世界包选择）/ `save-meta.json`（别名）/ `cache-stats.jsonl` / `statusbar.json`（状态栏可定制区档内副本；世界包基线同名文件可选，新会话机检后拷入）/ `llm-recent/{agent}.json`（每对象亲身参与的最近 5 轮 `{seq, messages, reasoning}` 滚动窗）。
- **开场白（可选世界包文件 `openings.json`）**：数组结构 `[{id, title, summary?, prose, events?: [{content, tags?: [{name, level 1..19}]}]}]`，严格校验（`id` trim 后非空且互不重复、标题/正文/事件内容非空、TAG 等级 1–19；缺文件返回 `[]`）。WS `new_session` 与 `SessionOptions` 接受 `openingId?: string | null`（省略 = 自动选首套，无开场白则空开局；`null` = 显式跳过；`string` = 按 `id` 精确匹配，找不到在落盘前抛错拒装）。选中后在 Generation 1 初始化提交前确定性写入：`ArchiveStore` 追加唯一 `seq: 0, kind: "opening"` 条目，`EventsStore` 逐条写入 `evt_1..evt_n`（`seq: 0, kind: "opening"`，`t = world.time.clock`，省略 `tags` 默认空数组广播全员可见）。`validateSaveSet` 放行合法 `seq: 0` opening 归档与事件（非 opening 仍须 `seq >= 1`）。`buildHistory` 将开场白投射为独立 `turn: 0`（含 `opening` 字段、不并入第 1 轮玩家/NPC 步）；`proseWindow` / `proseWindowFor` / `proseWindowForRound` / `lastProse` 均纳入开场正文作为全员可见的开局场景与文风锚点。因 `seq: 0`，任意回滚均保留开场白与初始事件，后续事件 ID 由 `scanEventWatermark` 从 `evt_{n+1}` 接续零冲突。HTTP 读写端点：`GET/PUT /api/worlds/:setId/openings`（校验失败 400 零落盘，成功 `markStale()` 新会话生效）。
- **坐标地图系统（可选世界包文件 `maps.json` + 底图资产目录 `maps/`，`sys.json` v46）**：契约与纯空间几何引擎位于 `src/vars/maps.ts`（`MapsRegistrySchema`：`bindings` 默认 `{ mapIdPath: "location.map_id", xPath: "location.x", yPath: "location.y", regionPath: "location.region", levelPath: "location.level" }`，依托角色 `location` 容器沿途分叉扩展，不启用地图的卡零字段负担；`maps[]` 支持多图，每张含唯一 `id`/`name`/`width`/`height`/可选 `background`/分级 `regions[]`/具体 `locations[]`）。区域含多边形顶点 `polygon`（至少 3 点，矩形统一以 4 顶点表达）、可选 `parentId`（禁止悬空与成环）、有限数 `level`、可选 `description` 与内容侧 `tags`（`level` 1–19）；地点含 `(x, y)`、可选显式 `regionId`、可选独立 `level`、可选 `description` 与内容侧 `tags`。射线法 + 边界段判定点包含（`isPointInPolygon`），命中多个区域按 `(depth 降序, 面积升序, id 升序)` 取最内层权威区域；地点有效 `level` 优先使用显式 `loc.level`，缺省继承最内层区域 `level`。新会话将 `maps.json` 拷入存档 `sys.json` 副本（`schema_version = 46`）；`src/application/mapProjection.ts` 提供 `projectMapView`（按拟真/全知 scope 过 TAG 迷雾过滤可见区域、地点与角色位置，隐藏父区域与不可见角色绝不泄露）与占位符组装源 `entries("map_context")`（未启用地图返回 `[]`；向 GM 注入全图概览、角色坐标/区域层级链/`level` 参考基准与邻近地点距离；向角色仅注入经 TAG 过滤后的可见周边与自身位置）。底图资产存于 `data/assets/{setId}/maps/`，文件名禁止路径分隔符/`..`/控制字符，仅限 `.png`/`.jpg`/`.jpeg`/`.webp`、大小上限 10MB 且经文件头魔数校验与扩展名一致。HTTP 端点：`GET/PUT /api/worlds/:setId/maps`（返回 `{ exists, maps, assets }` / 校验落盘）、`POST /api/worlds/:setId/maps/scaffold-template`（一键将路径绑定字段补入 `vars-template.json`，不覆盖已有声明）、`POST /api/worlds/:setId/map-assets`（兼容 JSON Base64 与二进制上传）、`GET/DELETE /api/worlds/:setId/map-assets/:filename` 与游玩投影 `GET /api/session/map?mode=realistic|omniscient`（返回 `{ enabled, bindings, maps, mode, baseRevision }`，含 `backgroundUrl`）。
- **恒冻结**：loadGeneration 返回前 + 每次 commit/adopt 后递归 deepFreeze，查询出口只读，越界写入测试期立刻爆炸。

### 5.4 回溯、编辑与直编

- **draft 机制**：编辑/回滚/直编 = cloneTruth → draft 变异 → commitTruth 一次提交 → adoptTruth（Store 身份不变），失败零副作用。
- **回溯**：`rollbackTo(targetSeq)` = 回到第 targetSeq 步刚完成的位置——倒序反向执行变量变更（before 写回）；archive 截断、events 按 seq 截断、lore 按 changelog 反向回滚；回滚后变量与目标步结束时逐字节一致。回溯丢弃不留底。
- **编辑** = 该步的一次新输出：setup 段保留、`changes.effects` 整段反向后经**同一效果规划器**（`src/application/`）重放（relations/邀请应答/标记/GM 效应无手工复制）；GM 步编辑 = 旧效应整体反向 + 事件按 seq 截断后按编辑包重新提交；正文步只改记录（participants/scenes 原样保留）。interrupted 步（停止后）拒绝继续，必须回溯或编辑。
- **重 roll** = Coordinator 的 `rollback_and_continue` 复合命令（同一队列任务内 rollback→continue，不可插队），只有最新一轮可用。
- **状态直编**（Web 状态栏）：world/characters/events 三域校验后整体替换（characters 载荷 = 单树，逐树 normalize + 必须有 + 框架语义校验；任一失败整体还原），LLM 在途拒绝；变量域经 varDiff 净额并入当前步 changes.effects（archive 记跨步净变更，手动编辑不是独立变更记录），事件域按 seq 截断口径；提交前整根级联（world + 全角色；tags 池随 union 从动重算，级联变更并入本次 changes）再跑一次组派生（rederiveGroups，幂等保稳，组未变则零变更）——直编对齐 timer/location 立即反映到编组；直编 level/bonus 不发点（事件式发点只走机制写通道），也**不触发经验结算**（经验是等级内相对值；直编只改被编辑的字段）；派生现算无缓存，编辑即时生效。直编拒绝改身份与仅程序字段（cid/isPlayer、acted/action_used/group/channel/channel_role/channel_methods/timer/appearance、world.time；服务端校验层拒绝，不只靠前端不渲染输入）。直编 modal =「变量 / 事件」两标签页（一次只显示一个）：变量页 = 树状**状态编辑器**（世界/角色切换；world.time 恒只读；无高级模式开关——**仅程序字段**恒只读并带「仅程序」徽记，自由字段按声明可编：level/bonus/omniscience/location/relations/long_term_memory/name/age/reaction/initiative 等——omniscience 前端钳制 0-6、level 容器 current/upgraded 子字段行编辑、initiative 为 null 时两值齐全整体写回、relations 条目增删（按 cid 追加/按下标摘除）、long_term_memory 行编辑；状态操作 = 末端写值 / 外壳 tags 与 tag_list chip 编辑（条目名称下拉给框架内置系统 TAG 建议，自由输入不受限）/ 结构化数组元素增删（按元素结构物化空白、只动实例不动模板）；从动末端值只读、formula 只读标注（tags 池与带 formula 的变量恒只读）；保存载荷 = 纯变量树工作副本（sys 结构编辑不经本通道）；直编后两域全量级联，从动值回归计算值），事件页 = raw JSON。modal UX：整树重渲保持滚动容器 scrollTop 不跳顶；保存成功不关窗（行内「已保存」短提示 + baseRevision 用保存后新 revision 推进，失败 400/409 行为不变）；取消/点遮罩在有未保存修改时先 confirm 确认。**变量结构编辑归世界页，双模式**：打开时探 GET /api/session/state/sys——有活跃会话 = **档内模式**（数据源 = 会话 sys 根的 varsTemplate/varsTags/progression + baseRevision；保存 = PUT /api/session/state 带 `sys: {varsTemplate, varsTags}`（进度配置为单键 `sys: {progression}`）+ baseRevision 乐观闸，sys 原样并入直编载荷走同一通道——parseSys 严格解析 + normalize + 从动级联沿用，结构不合法 400 零落盘，409 提示重取；保存后立即生效，TAG 名称补全建议来自 `/api/framework` 的 `systemTags` 与当前 `varsTags` 已用名），无活跃会话（404 NO_ACTIVE_SESSION）= **包基线模式**（vars-template.json / vars-tags.json，PUT 经 parseVarsTemplate / parseVarsTags 对拍校验、失败 400 零落盘、markStale 新会话生效；缺文件 GET 回缺省空结构、PUT 创建）；模式指示行常显，编辑器本体两模式复用。编辑器本体：变量模板子区 = 声明树结构编辑（扁平末端五 valueType/结构体/结构化数组（引用类型或内联元素结构）新增、声明删除、类型新建/逐字段定义/删除（被数组元素 {type} 引用类型拒删）、末端 formula 声明编辑/清空（expr + binds / union terms = attach 子树路径项 + sys 系统字段项三勾选），character 域 = 全体角色共享模板、根保留名 attachtags/tags 保护、**character/world 根显示并入框架声明分支**（来自 `GET /api/framework`：系统节点带徽记、全部结构操作禁用——只是显示注入，绝不写回保存载荷；与系统键同名的新增拒绝；formula 校验按并入后根解析，可绑系统 number 末端与只读 time）），TAG 附加子区 = 声明树节点挂附加条目（{name/category, level}，名称下拉给内置系统 TAG 与已有名称建议、自由输入不受限；character 根投影同样并入框架声明分支，系统节点可挂附加条目——与服务端 parseVarsTags 按并入后根校验口径一致；结构化数组整型 {tags, array} 挂载，扇出到元素结构全部末端）；进度配置子区 = progression.json 原文编辑（档内单键提交，包基线/本档无配置只提示不写文件）。

### 5.5 认知层

- **记忆 = 可见事件记录的视角化渲染** + relations 人际关系自维护。
- **长期记忆**：各角色 `long_term_memory`（开局 = 世界包角色文件的记忆种子）。
- 记忆压缩与检索：未实现，见 ROADMAP。

---

## 6. 注入与正文

### 6.1 三级记忆注入结构

```
[长期记忆]   压缩/种子条目——各对象从自己的库调取
[近期记忆]   近期具体事件——角色从公共事件库经 TAG 过滤拉取可见集 + 身份替换渲染；GM 拉取全部
[当前场景]   最近 N 轮正文（注入条件见 §6.2）+ 当前连续轮中已决策角色的言行（工作集，未落库直接组装）
```

- 角色也注入正文：防止细节丢失与出戏（已确认的权衡）。正文**不进事件日志**（避免双份真相），但作为注入素材承担"第四级存储"职能。
- 正文滑窗大小可配置：`settings.json` 的 `proseWindowTurns`（默认 5）——最近 N 轮注入正文、更早只注入事件。
- **当前轮未清算内容统一归入角色根与世界根**（全部走标准 `VarChange`，回溯与编辑自动逐字节逆转，无独立工作集旁路）：
  - **角色根 `workingset[]`**（系统结构化数组 `workingset_item`，`write: program`）：角色每步决策追加一条 `{ seq, dialogue?, action?, inner?, leave?, contact?, gm_request?, action_notice? }`，仅写入非空末端外壳：
    - `seq`（步序号）附 `detags: [{ name: actorCid, level: 1 }]` 剥离角色根 `cid@1` 继承，供跨角色 `sortBy: characters[*].workingset[*].seq` 升序交错排列；
    - `dialogue` 挂 `{aud@1, vis@1}` + 域标签（`visibility = A` 且持频道 → `频道@2` + `channel_methods@3`；否则 `地点@2`），`action` 挂 `{vis@1}` + 同上域标签，`inner` 挂空 `tags` 天然继承角色根 `cid@1`（属主自己与系统全知可见，世界包可在 `vars-tags.json` 附加如 `ide@1` 实现读心）；
    - 四类通知末端（`gm_request` / `leave` / `action_notice` 挂 `{vis@1}`；`contact` 挂 `{aud@1, vis@1}` + 目标 `cid@2` + `methods@3`）直接写入机械文案；
    - 清算时机：`narrativity = skip` 在 GM 步提交时全员清空；`narrativity ≠ skip` 保留至紧随其后的正文步消费 `current_speech` 后在正文步提交时清空（全走 `VarChange`）。
  - **世界根 `directives` 与 `incident`**（`write: program`）：
    - `world.directives.{god, writing}`：WS `directive {mode, text}` 经 `VarChange` 写入，外壳常挂 `{系统全知, 20 级}` 形成绝对第四面墙（角色读者 0–19 权重不可见，GM 模板读 `{world.directives.god}`、正文模板读 `{world.directives.writing}`，`identity: false`）；生命周期当轮一次性——GM 步清 `god`（`narrativity = skip` 连清 `writing`），正文步提交清 `writing`。
    - `world.incident.{text, target_cids}`：突发步写入目标组与文本（`text` 外壳挂目标全员 `cid@1`，仅目标组角色与系统全知可见，经 `{world.incident.text}` 注入）；GM 结算覆盖目标组时经 `VarChange` 清空。
  - **角色读者读视图保护**：`activationContexts.ts` 对 `workingset` 键跳过后台虚拟挂载 `{fappear, 19}`（确保本轮离场角色的言行/通知仍按自身 TAG 放行），并对与当前读者同非零组且同先攻值的他人 `workingset[]` 做读视图同值批隔离（剥离言行末端，保留无先攻批次的通知末端，不污染落盘真相）。

### 6.2 连续场景判定（正文注入条件）

**连续场景 = 同一个同步组（同一组编号存续期间）的全部轮次。** 组解散/重组即场景断点。

- **正文归档元数据**：每个正文结果记录 `participants: string[]` 与 `scenes: Record<CID, 组编号>`（取该轮行动时、GM 改组前的组编号）。
- **角色**：`participants` 含该角色 CID ∧ 归档 `scenes[CID]` 与其当前组编号相同 → 取最近 N 段，禁止跨角色或跨组正文进入角色上下文。
- **GM**：本轮行动者中至少一人满足上述条件 → 只注入与当前轮连续的正文。
- **正文 activation 永远全量注入**（近期正文不断档，保证文风稳定）。

### 6.3 正文只能被 GM 激活

- 无判定轮内玩家直接看角色卡片言行流（零正文成本）；GM 激活后，正文 activation 把 GM 事件包 + 各角色台词内心一次性渲染成小说段落。
- 正文渲染范围 = GM 包全部事件（蒙太奇叙事，不做玩家视角过滤）；narrativity 为包级，skip 则整段无正文。

---

## 7. 上下文编译与缓存策略

### 7.1 模块化模板与声明式占位符组装

- **模板** = 档内提示词副本 `prompts.json` 的 `templates` 键（出厂基线 = 世界包 `data/assets/{setId}/prompts/{object}.{function}.prompt.json`，新会话拷入存档，此后只动档内副本）：**对象×功能矩阵全量**（对象轴 = activation 代码枚举 {character, skill, gm, prose}；功能轴 = 每对象封闭枚举 character·decision/upgrade / skill·generate / gm·adjudication/incident / prose·render；映射表 = `truth/promptsStore.ts` 的 PROMPT_MATRIX 单一代码常量，无兜底）；有序模块数组，模块 = `{key, role: system|user|assistant, content}`，content 内 `{{placeholder}}` 占位；Web 可编辑（「提示词」页签，对象→功能组两级页签）：有活跃会话时读写档内副本——保存后下一轮激活即生效，无会话时读写包基线（`?set=` 定位包）——新会话生效。
- **占位符全声明式、定义读者无关**（`prompts.json` 的 `placeholders` 键；出厂基线 = 世界包 `prompts/placeholders.json`，缺文件/校验失败拒装）：条目 = `{description, source?, traversal?, sortBy?, segments[]}`——**source 二分类**：程序组装类（source 在场，封闭枚举 16 值：prose_window/last_prose/cast/contacts/channel_actions/incoming_contact/incoming_wake/wake_candidates/timers/fortune/gm_event/incident_target/group_members/long_term_memory/character_tools/available_outputs；每个组装源暴露 content/owner 两个固定可调用末端，命名路径 `{<source>.content}` / `{<source>.owner}`）｜ 本地落盘四根（source 缺省，路径首段即根——events/lores/characters/world；模板直接写全路由链路径，如 `{events[*].content}`、`{characters[*].workingset[*].dialogue}`、`{world.directives.god}`、`{world.incident.text}`）。段 = 静态文本（原样输出）/ 条目（`{pass, fail?, sortBy?, skipIfEmpty?, identity?, separator?, merge?}`——pass/fail 各为缺省注入模板 + "匹配记号集 → 模板"精确匹配分支，未命中走该侧缺省兜底；fail 缺省 = 空模板；**`skipIfEmpty: true` = `pass` 侧任一路径放行值为空时跳过本段输出（不留下空壳前缀，不影响 `fail` 侧降级分支）**；**identity:false = 关闭本段身份替换后处理**（缺省 = 做；服务需要直接输出 @CID/cid 原文的条目））。落盘根遍历结构 = 引擎沿路由链找差异点自动归并（公共前缀共享、`[*]` 差异点产子循环，无独立轴声明）；events/lores 的元素结构 = 系统固定结构（代码内登记供机检）。**双遍历模式（`traversal`）与自下而上切片排序（`sortBy`）**：按条目遍历（`per-entry`，默认）= 各条目段独立执行遍历，可为单个条目段单独配置 `segment.sortBy`；按占位符遍历（`per-placeholder`）= 整个占位符共享统一外层遍历，可在顶层配置唯一 `entry.sortBy`（省略 `sortBy` 时按全部条目段共享的首位轴逐实例融合；首尾静态段作为整体前缀/后缀只输出一次，全空切片丢弃，切片间按首个条目段的 `separator` 拼接）。`sortBy` 支持单键对象 `{path, type?: "number"|"string", dir?: "asc"|"desc"}` 或同轴多键数组（tie-breaker；`type` 缺省按变量模板推断——`number` 为数值、其余为字符串；`dir` 缺省 `"asc"`）。排序执行采用**自下而上切片模型**：先沿排序键包含的全部 `[*]` 轴（`sortAxes`）枚举实际存在实例元组，逐键经当前读者 `evaluateTagFilter` 求值（不可见或缺失键无论升降序统一排末尾，防通过排序反推不可见值）并做稳定排序；再将 `sortAxes` 预绑定进 `binding` 渲染每个切片——父级/同级字段直接抽取、兄弟轴与更深下级轴留在内层递归完整展开（内部轴以 `merge ?? separator` 拼接）。编辑期机检（装配/续档与包基线校验同一函数）：落盘路径必须解析到末端（支持 Unicode 键名；tag_list 原子即止；键值映射 `[*]` 轴支持 `.key` 选择子输出当前动态键名，前端级联菜单同步提供；非法首段/穿越末端拒）、组装源只许命名路径且禁配 `sortBy`、多路径路由链最前差异点兼容、`traversal` × `sortBy` 归属（`per-entry` 禁顶层 `sortBy`、`per-placeholder` 禁段级 `sortBy`；无条目段禁配 `sortBy`）、`sortBy` 路径须解析到非 `.tags` 末端且至少含一个 `[*]` 轴、复合排序多键 `sortAxes` 序列完全一致且与条目路径兼容、`per-placeholder` 无 `sortBy` 时全部条目段首位轴一致、分支记号为非空自由 TAG 名。未知占位符在模板加载/保存时报错（合法键集 = 目录键集）。Web 可编辑（「提示词」页「占位符」页签，双模式与生效口径同模板编辑）：主从分栏编辑器（左搜索列表 + 右完整编辑区），右栏承载名/description/只读 source 徽标/顶层遍历模式切换（按条目 / 按占位符）与随模式自动切换显隐的 `sortBy` 多键编辑器（内置剔除 `.tags` 的落盘路径级联选路器）/段列表单（条目段带「关闭身份过滤」勾选）+ 模板字段「引用」钮级联寻路（**顶层两大类 = 路径 / 程序**：路径 = 落盘四根沿结构逐级菜单——events/lores 为前端镜像固定结构、characters/world 按当前模式 varsTemplate；程序 = 组装源列表 → content/owner 两末端），选定末端在光标处插入原子引用 chip（整体复制/剪切/删除、内部不可编辑），存储仍序列化为 `{路径}` 纯文本；**source 不设手选控件——保存时由全部路径调用推导**（组装类路径全同一 source 且不混落盘根，违反 = 本地报错不提交；服务端机检同口径）——整份提交（PUT /api/prompts/placeholders）过 parse + 编辑期机检（机检上下文按模式供给：档内 = 档内 sys 根模板，包基线 = 该包 `vars-template.json` 与 `effects.json`），失败 400 零落盘。
- **注入面 = 作者手工路径树 + 路径占位符**（adr/0019）：框架不再提供整树 JSON 快照——`snapshot`/`world_snapshot` 组装源已移除，实体数据（角色面板/物品/关系/动作目录）由世界包在模板静态文案里声明“变量结构”（路径清单），具体值用 `{characters[*].…}` / `{world.actions[*].…}` 等路径占位符渲染；读者作用域由 TAG 过滤天然成立（cid 类附加 = 角色读者只见自身，`id` 末端 TAG = 动作目录按可见性整条丢弃）。
- **管线次序 = 内容源投影 → TAG 过滤 → 声明式渲染 → 身份替换后处理**：投影层（`src/application/activationContexts.ts`，RenderHost 实现）按读者限定取数范围（落盘四根全量供给——仅 prose 读者两处截取：事件滑窗（取数范围不是过滤）与 lores 参与者触发集（保正文 lore 触发制）；working_set 经同值批隔离 + 逐条目 TAG 过滤（§6.1）——读者有效 TAG 集 = tags 池纯名集 ∪ 程序派生（自身 cid/当前地点名/当前频道编号/持频道者的 `channel_methods` A/V 临时挂载）+ 全知权重；GM/正文 = 权重 6 恒过；cast 现建、lore 逐调用读档内副本，全部从最新真相逐调用现算）→ 引擎逐末端过 TAG 求值器（四根同一路径）——**在场性 = appearance 系统布尔 + 虚拟挂载**：对 `appearance=false` 角色的全部末端虚拟挂载 `{fappear, 6 级}`（不落盘、等级代码焊死；权重 6 全知恒见，权重 0-5 读者须持 fappear 纯名方可见后台；自豁免：属主 = 读者的子树不挂载——邀请应答时受邀者仍在后台，是后台读者的唯一场景）；程序维护时点 = 组弹出前台置 true（轮首 setup 段）、结算进后台置 false（GM 裁决）、入组置 true（远程 confirm / wake 接受按组籍）、离组置 false（leave/频道清理），全部走 writeRaw 随 changes 落账；characters 根每角色 = 系统分支投影（cid/name/location 等类型化字段呈标准末端，tags 取自 systemTags 侧车）+ vars 树，**world/characters 两根供给前做 vars-tags 附加的读取期合并**（resolveAttachTags 按属主分发 + 并入末端 tags，不物化进实例值）；放行框全部路径放行 → 放行侧，任一不放行 → 不放行侧，不放行侧路径照常解析、未放行的给空）→ 引擎（`src/compile/render.ts`）渲染（懒求值：未引用占位符不取数；渲染后空模块整条丢弃；空渲染实例/条目在拼接处整条丢弃）→ 身份替换统一后处理（组装源 identity 条目与 events 根 string 末端过 renderIdentity，**条目段 identity:false = 关闭本段身份过滤**：角色 = renderForReader/renderRefsForReader；GM = 事件保持 @ID 原文（cid 模式不动）、指称渲染"称呼（@CID）"；正文 = renderForGm 演员表、指称保持原文）。
- **角色模板不注入演员表**（演员表带真名会让角色不劳而获地知道陌生人名字，污染人际关系库——名字必须靠剧情获得、由角色自己登记 relations）；cast 源供 GM/正文用。#当前场景一律用 `##@CID` 标注。
- **缓存友好 = 编辑约定**：动态内容（近期事件/正文滑窗/#当前场景）放尾部模块，由改模板的人自控——DeepSeek 前缀缓存跨消息边界生效，动态置尾则前缀命中。

### 7.2 各 Activation 缓存画像

| Activation | 稳定部分 | 每轮变动 | 主要开销 | 缓存要点 |
|---|---|---|---|---|
| 角色 ×N | 人设 + 标签 lore + 长期记忆种子 | 近期事件（身份替换）+ 正文滑窗 + #当前场景（@CID） | 小 | 占位符现取、动态置尾（编辑约定） |
| 通用生成（`skill.generate`） | 协议 + 类型系统指南 + 基准参考书 lore | 角色面板 + 动作目录 + Schema 摘要 + 定向规格 `spec` | 小 | 推荐本地小模型；前置模板静态复用、后置请求规格 |
| GM | 世界设定 + lore 全文 + 演员表 | 事件流 + 工作集 + 状态快照 + 正文滑窗 | **主输入** | 同上 |
| 正文 | 基调卡 + 世界 lore + 演员表 | 触发 lore + 近期事件 + 上一轮正文 + 本轮 GM 事件包 | **主输出** | 占位符现取、动态置尾（编辑约定） |
| 变量 | —（确定性代码） | deltas | ~零 | 不适用 |

### 7.3 缓存断点

核心只输出后端无关的中性层边界；翻译为 `cache_control` 等模型特定机制是边缘层的活。当前 DeepSeek 纯前缀缓存，无需显式断点，缓存工作 = 前缀稳定纪律，命中经 `prompt_cache_hit_tokens/miss_tokens` 埋点验证。

---

## 8. Lorebook 治理

- **触发制与多书本定向编排**：GM 不为正文激活/禁知条目；正文 lore = 本轮参与者有效 TAG 集（各角色 tags 池 ∪ 自身 cid）并集按 TAG 求值激活的条目（投影供给侧逐书本截取，保留各自确定性排序）；秘密条目访问控制 = 标签（挂在 content 末端，如 `灯塔：秘密` 只随持该标签的角色进正文）；无挂载条目 = 广播恒过。角色/GM 的 lore = 全量供给 + 引擎按读者有效 TAG 集逐末端过滤（GM 权重 6 恒见全量）。条目 = `{id, content, order?, enabled?}` 全末端外壳；`order`（缺省视作 0）与同权重下的 `id` 字典序共同决定书内确定性排序（`sortLoreEntries`）；`enabled` = 管理界面元数据开关，不参与过滤/激活逻辑。占位符支持按书本 ID 定向遍历（`{lores.<bookId>[*].content}`）、跨书本全量遍历（`{lores[*][*].content}`）与 `{lores[*].key}` 书本键名选择子，亦可在条目段 `sortBy` 中使用 `order` 排序。
- **档内副本与多世界书存储**：世界包以 `data/assets/{setId}/lores/{bookId}.json`（向后兼容旧单文件 `lores.json` 按 `default` 读取，写入/重命名自动迁移）存放多本独立世界书（`bookId` 允许字母/数字/下划线/连字符）；新会话把世界包全部世界书拷入存档 Generation 内 `lores.json`（`{books, changelog}`），运行期增删改只动副本，不污染 `data/assets/` 原始世界包；`changelog` 逐条记录严格可逆变更（含条目级 `add`/`delete`/`update` 与书本级 `create_book`/`delete_book` + `bookId` + `seq` 锚，回溯按 `changelog` 反向回滚）。前端「世界」页提供多世界书新建/切换/重命名/删除与书内条目 `order` 编辑、上下移及拖拽重排。
- 角色固定携带标签（出身/职业等），**GM 可在游戏中授予/摘除标签**（转职、获得知识、状态变化），属于 GM 转写职责的一部分。

---

## 9. 运行时架构

- **无状态 activation**：构造只持 ChatPort + 档内 PromptsStore（每轮激活读档内模板副本）；全量上下文逐调用传入，实例零跨调用缓存。
- **统一角色注入参考面与双黑箱隔离**（`src/application/actorProjection.ts`）：玩家与 NPC 共享同一套注入与返回参考面，参考面之前（真相、调度、TAG 过滤、可用标记/动作/候选投影）与参考面之后（玩家黑箱 = 前端展示与输入翻译；NPC 黑箱 = 提示词渲染与 LLM 输出）完全零耦合。`buildActorInjectionProjection(truth, parsed, cid, invitation)` 为任意角色产出单源结构化 `ActorInjectionProjection`（`channel` / `contact` / `confirm` / `wake` / `actions` / `upgrade` / `abilities`）：NPC 侧由 `activationContexts.ts` 角色组装源（含 `available_outputs`）直接消费，玩家侧随 `snapshot` / `transition` 下行 `actorView`（`web/session-store.js` 持有，`play-input.js` / `actions-panel*` / `play.js` 纯消费，前端不再重算可见性、时钟、能力门控或候选集），HTTP `/api/progression` 与 `/api/actions` 复用同一单源出口。
- **统一效果规划器**（`src/application/`）：正常输出与编辑重放同一入口——`planActorDecision`（玩家/NPC/编辑统一：工作集/relations/acted/邀请应答/全部标记）/ `planGmAdjudication`（deltas/durations/location/复位/组派生/事件 commit/工作集清算）/ `applyScheduleSetup`（轮首 setup 段落账）。只变异 draft 并返回 changes，永不直接持久化。
- **SessionCoordinator = 单一命令协调器**：唯一串行 mutation 入口（含 new/load）——SessionCommand 分发 + 串行队列 + busy 闸 + baseRevision 乐观并发校验（409）+ rollback_and_continue 复合命令 + stop 队列外中止 + 配置热应用转发；会话切换 = dispose 旧会话 + epoch 递增，旧会话晚到结果丢弃。
- **状态同步**：onCommit → transition 单条增量广播（引用比较求差）；snapshot 用于重连单播/会话切换广播。WS 入站协议唯一权威 = `src/contracts/protocol.ts`，前端唯一适配器 = `web/protocol.js`（契约测试对拍）。
- **配置事务**（`src/application/configService.ts`）：用户三资源（secrets/api-presets/settings）的全部修改走 baseConfigRevision 乐观并发闸 → 草稿 → 解析三 activation（失败零落盘）→ 原子保存 → 同一份 resolved 热应用运行中会话（原地更新 adapter 与滑窗/GM 间隔；失败回滚资源文件）。world/character 域新会话生效。
- **接入边界**：HTTP 与 WS upgrade 统一过 `src/server/accessControl.ts` 纯判定（Host 白名单——loopback 默认放行；WS Origin 须匹配 Host；ipWhitelist 非空必命中），拒绝 → 403。
- **双前端**：CLI 与 WebUI 各是 Display 接口的一个实现，同经 Coordinator 发命令，GameSession 不感知前端。

---

## 10. 前端架构、状态栏与可定制区

### 10.1 前端应用壳、样式分层与通用组件

- **无构建三层样式（单出处令牌 + 内置明/暗双模式）**：`web/index.html` 在样式表前以防闪烁脚本同步 `<html data-theme>`（首次跟随 `prefers-color-scheme`，手动切换持久化 `localStorage["ofair.theme"]`），按序引入 `web/tokens.css`（全站唯一允许色彩字面量的样式文件，采用参考 Google AI Studio 的现代干净白板美学基调，对称定义 `[data-theme="light"]` 与 `[data-theme="dark"]` 两套完整 `--of-*` 色板、结构/过渡/布局令牌、自适应细滚动条、`.tabular-nums` 等宽数字、`:focus-visible` 轮廓与 `prefers-reduced-motion`）、`web/components.css`（通用组件 `.of-*` 样式）与 `web/style.css`（应用壳、页面布局与状态栏样式）。除 `tokens.css` 外禁止裸 `#hex`/`rgb()`/`rgba()`/`hsl()`，由 `test/webCssTokensContract.test.ts` 机械守护。
- **两级导航应用壳（`web/shell.js`）**：分父级主菜单态（`.app-shell.is-home`，默认首屏）与 6 页签工作区态两层——主菜单态全屏隐藏左侧导航 `#side`、导航拖动柄 `.shell-nav-splitter`、窄屏抽屉钮 `.shell-menu-btn` 与工作区页标题，顶栏左侧展示品牌标 `.shell-home-brand`，右侧置有独立的明/暗主题切换钮 `.shell-topbar-theme-btn`（与侧栏底部主题钮双向同步）与页面动作插槽；工作区态呈现分组线性图标可折叠左侧导航 `#side`（顶部独立「返回主菜单」钮 `.shell-back-home` + 三分组 `游玩 / 创作 / 系统` 共 6 页签 + 底部「深色/浅色模式」切换钮，折叠态经 `localStorage["ofair.navCollapsed"]` 持久化，`< 900px` 转为左侧抽屉 + 遮罩，支持点击遮罩与 `Escape` 关闭，由 `resolveInitialTheme` 与 `setTheme` 维护）+ 顶栏 `#topbar`（桌面单层 48px，`< 900px` 窄屏支持受控折行与动作区横向滚动防裁切；左侧当前页标题 + 页面上下文插槽 `.shell-topbar-slot`，右侧极简连接圆点/会话与运行态微胶囊 + 页面动作插槽 `.shell-topbar-actions`；经 `setTopbarSlot` / `setPlayTopbarSlot` 随切页清空与恢复）+ 内容宿主 `#content`（游玩页常驻不销毁并附加 `.content-play` 锁外层滚动，其余页签按路由 epoch 守卫走「加载态 → 离屏构建 → 整体换入 / 可重试错误态」）。响应式两断点：宽屏 `>= 1280px`、中屏 `900px–1279px`、窄屏 `< 900px`。
- **通用组件库（`web/ui/`）**：纯原生 ESM 工厂（`el` 注入、import 期零副作用、不依赖具体页面、全 `textContent`），聚合为六模块（`icons` / `primitives` / `navigation` / `overlays` / `data-display` / `resizer`）与统一出口 `web/ui/index.js`，覆盖 29 个线性 SVG 图标（`createElementNS` 构造，无 `innerHTML`）、按钮、输入、选择、进度条、徽章、Toggle Switch（`role="switch"`）、分段胶囊（`createSegmented`）、页签（`role="tablist"` + 方向键/Home/End 跳过禁用项）、树（展开记忆 + 键盘操作）、弹窗（`role="dialog"` + Esc 关闭 + Tab 焦点陷阱 + 焦点恢复）、提示条、互斥弹出面板（`createPopover` / `createPopoverGroup`，点击外部与 Esc 自动收起）、轻量悬浮卡（`createHoverCard`，悬停/聚焦/点击懒渲染、视口自动翻转钳制与 Esc/外部关闭）、分区拖动柄（`createSplitter`，横/纵拖动、min/max 钳制、双击恢复默认、持久化与方向键微调）、卡片、表格（空行自动回退空态）、空态、错误态（支持错误码、校验明细列表与重试）与加载态。
- **可拖动工作台分区**：桌面端支持两处隐形高亮分割线拖动调整侧栏宽度并持久化——左导航右缘（`160–340px`，`ofair.navWidth`）、游玩页右侧检视栏左缘（`260–640px`，`ofair.sideWidth`），折叠态与 `< 900px` 窄屏自动隐藏；游玩页底部工作台则采用真悬浮式胶囊句柄自由拖动定位（见 10.2）。
- **单向数据流与冻结边界（见 `adr/0027`）**：视图不藏匿权威业务状态，游玩页视图消费 `session-store` 投影并经 `protocol` 或输入草稿单向发意图；冻结的是应用壳槽位、可定制区挂载/滚动归属与既有状态栏类名向后兼容，视觉参数（令牌数值）可无损调整，主舞台内部呈现与部件库类型集合保持向前可扩展。

### 10.2 游玩页布局与交互

- **单层顶栏 + 全屏主舞台 + 真悬浮工作台（`web/pages/play.js`）**：游玩页通过 `setPlayTopbarSlot` 把正在游玩世界包的品牌预留展示槽（`.play-world-brand`：预留 LOGO / 艺术字标题 / Slogan 或当前存档别名）、「展开 | 精简」阅读密度切换（持久化 `ofair.streamCompact`）与「词条」主舞台实体悬浮开关（持久化 `ofair.stageEnrich`，默认开启）注入全局顶栏左侧，把「地图」按钮与右侧检视栏开关钮注入顶栏右侧（桌面切换 `#play.is-side-collapsed` 并持久化 `ofair.sideCollapsed`，`< 900px` 窄屏切换右侧抽屉 `#play.is-side-open`）。主区 `.play-main` 由铺满至屏幕最底的**主舞台槽位** `.play-stage` 与右侧只读检视栏 `#sidepanel` 组成（间置右侧栏拖动柄）。底部复合区 `.play-dock` 作为真正的悬浮层覆盖在主舞台上方（外圈点击/滚轮穿透、`#stream` 底部预留净空），支持经顶部胶囊把手在主舞台底部 25% 范围内自由拖动定位（双击复位，持久化 `ofair.dockOffset`；窄屏居中贴底），内部按固定顺序挂载：升级子对话 → 底部状态栏 → 悬浮 Composer 卡片。
- **主舞台 Hero 欢迎页、开局弹窗、头像与掷骰/实体富文本装饰（`views/play-stream.js` + `views/stage-enrich-model.js` + `views/play-status-model.js`）**：`#stream` 内容居中限宽 820px（滚动条贴主舞台右缘）。空会话/空历史（含零事件旧存档）经 `isPlayEmpty` 呈现放大居中的 Hero 欢迎舞台（大号标题与主次按钮占据视觉重心），点击「开始新会话」弹出开局弹窗（`.new-session-modal`：世界包卡片选择 + 可选开场白选择 + 可选存档命名并经 `/api/sessions/:id/rename` 落盘）。正文卡无重外框精装排印、操作头常态弱化悬停清晰；玩家卡与角色/次级单位卡头均通过统一渲染器展示角色头像（`GET /api/session/assets/avatars/:filename`，拟真模式下尊重 `status.denied`，未设置或加载失败平滑回退首字圆标）；角色决策/GM 裁决/技能步做成可折叠过程卡（默认展开，可一键切「精简」折叠为单行摘要胶囊，亦支持单卡原地展开/收起；流式生成中恒展开并带呼吸指示点）；思考链收拢为默认折叠的 `<details class="reasoning-box">` 胶囊。凡步骤携带非空 `rolls`（玩家/角色/GM/突发卡），卡头渲染骰子溯源角标（`.stage-roll-badge`），经 `createHoverCard` 悬浮展开每条掷骰的来源、公式、逐颗骰点、优劣势取舍、总值与 `gate` 通过/失败徽标。定稿叙事文本（决策台词/行动、GM 事件、突发文本、开场白与正文）在真相层保持 100% 纯自然语言（零 LLM 标记），渲染期经 `stage-enrich-model.js` 按当前拟真/全知视角与 `status.denied` 动态构建 TAG 安全可见实体词典（覆盖可见角色、技能、持续状态、装备/物品与世界具名条目；拟真模式下被 `denied` 遮蔽的实体不入词典、可见实体内的 `denied` 字段全部剥离防剧透），跳过围栏与行内代码块执行最长匹配高亮并挂载悬浮介绍卡；实体配置可选 `icon`（`GET /api/session/assets/icons/:filename`）或角色 `avatar` 时自动在词条前插入 `1em` 内联图标（`alt=""` 不污染纯文本、加载失败自动移除）；切换顶栏「词条」开关或状态栏拟真/全知模式即刻同步刷新。顶部状态横幅由 `derivePlayBanner` 按八级优先级（断线 → 连接中 → 流式生成中 → 已中止 → 突发判定中 → 世界暂停待继续 → 待答邀请 → 就绪隐藏）驱动；上滑松钉时于悬浮工作台上方浮现「↓ 回到底部」胶囊钮。
- **悬浮 Composer、上弹大输入框与 Popover 渐进披露（`views/play-input.js` + `views/actions-panel.js`）**：主控模式三块输入（台词 / 行动 / 内心含意图）桌面紧凑三列并排、窄屏自动转单列；点击任意输入框（台词/行动/内心或上帝指令）在 Composer 正上方以 `opacity`/`transform`/`visibility` 双向平滑动画展开与收回等宽多行大输入框（双向实时同步、`Enter` 换行、滚轮浏览、`Ctrl/Cmd+Enter` 发送），点击右下圆形向下箭头按钮（或 `Escape`）平滑收回，展开时直接点击下方其他输入框原地无缝切换编辑字段并高亮对应预览框。待答邀请在卡片顶部以独立应答横条呈现「接受 / 拒绝」；所有已附加动作、标记与待发升级汇入统一胶囊摘要行（空时隐藏）。动作选择（`embedded: true`，支持 `consumes_action_slot: false` 独立开放、`requires_target: false` 免选目标与 `selectors` 数据条目下拉选择器及 `selections` 标记构造）、标记表单（GM 请求/联系/唤醒/确认/挂断）、关系记录、写作指令槽与 5 项暂停 Toggle Switch 均收拢在底行工具栏并经 `createPopoverGroup` 互斥向上弹出；右侧只保留唯一高对比主操作区（发送 / 停止 / 继续）；升级加点弹窗基于 `createModal` 与 `trackModal` 统一生命周期。
- **前端 UI 事件通道与 Toast 通知（`views/play-ui-events.js`）**：收到 `transition.changed.uiEvents` 时，按序向 `window` 派发可取消的 `CustomEvent("ofair:ui-event", { detail: item, cancelable: true })` 供自定义前端脚本拦截或扩展；未被 `preventDefault()` 取消的条目自动推入页面右下角堆叠 Toast（`.of-toast-stack`，上限 5 条、可关闭、4500ms 自动消失，会话切换时自动清空）。
- **右侧检视栏（`views/side-panel.js` + `views/status-panel.js`）**：默认打开「状态」页签，顶部为分段切换「状态 | 事件」与「直接编辑 / 收起」操作钮；状态页将「拟真 | 全知」视角切换收拢为侧栏底部右对齐的统一滑动分段胶囊（吸底固定、不占顶部空间、不展示模板按钮与兜底徽章）；事件页仅保留清爽的结构化事件时间线列表（序号/id/时间/标签/内容/已知者与计数，无原始 JSON 切换）。

### 10.3 状态栏与可定制区

- **状态栏 = 人类用户视角的变量渲染层**（不是提示词注入，不是真相）。服务端随 snapshot/transition 下发 `status = {playerCid, denied[]}`：拟真模式以 `isPlayer` 角色的有效 TAG 集逐末端求值——tags 池（自身 cid/地点/频道经 union sys 项常驻）∪ 持频道者按 `channel_methods` 临时挂载的 A/V + `omniscience` 权重 + cid/channel/location 开放类别实例，与注入侧同一口径（复用 `actionReaderScope`）；失败末端的绝对路径（`world.time.h` / `characters.C0.skills[0].name`）进 `denied`。全知模式恒空（权重 6 + 强制全知已覆盖全部非空组，不需要第二套计算）。`appearance=false` 且非玩家自身的角色子树逐末端加 `{fappear, 6}` 虚拟挂载；world/characters 两树求值前做 vars-tags 读取期合并（cid 类按属主分发）；**不套用升级/余额的进度门控**（那是 GM/正文可见性，玩家自己的点数必须可见）。
- **denied 数据照发**：模糊是体验机制，不是安全边界；服务端现阶段不做硬遮蔽。snapshot 必带投影；transition 仅在投影变化时带 `changed.status`（未携带 = 沿用上次）。
- **前端配置、提示词、变量画布、角色与游玩页次级单位支持**：配置页（`web/pages/config.js` + `web/views/config-form.js`）模型分配覆盖 `character` / `secondary` / `gm` / `prose` / `skill` 五个功能模块（`secondary` 未指定跟随 `character`）；提示词页（`web/pages/prompts.js`）导航树与标题支持 `secondary.decision`（次级单位·决策）与 `gm.create_character`（GM·建角）；变量画布（`web/views/var-decl-model.js` / `var-canvas-model.js` / `var-canvas-editor.js`）在解析/编辑/保存全程保留顶层 `swarm_scale`，并在 `character` 视图提供「群体衰减」配置弹窗（关闭 / 离散查表含 1–6 只预览与 `clamp`/`linear` 溢出策略 / 公式表达式）以及非系统节点的「次级单位子集（`secondary`）」开关与卡片「次级」微徽标；角色页（`web/pages/characters.js`）对非玩家角色开放 `unit_tier`（正式角色/次级单位）分段选择与次级 `unit_count` 数量输入，切换次级时允许省略重型字段；游玩页状态栏（`web/views/status-model.js` / `status-panel.js`）将 `unit_tier`/`unit_count`/`swarm_multiplier` 纳入 `SYSTEM_CHAR_KEYS` 与详卡系统区并严格遵守 `denied` 守卫，在角色卡头部展示「次级」与 `×N` 微标（悬浮显示集群倍率）；动作面板（`web/views/actions-panel-model.js` / `actions-panel.js`）透传并显示次级/群体目标尾注（如 `哥布林小队 ×3` 或 `史莱姆（次级）`）。
- **前端 CRPG 基线状态栏（无 `statusbar.json` 模板时，`buildBaselineStatusView`）**：格式严格跟随档内变量模板 `varsTemplate`（经 `GET /api/session/state/sys` 拉取，实例仅填值，模板声明但未初始化的变量按序占位 `"—"`）。侧栏面向游玩保持克制：顶部单行世界时间条（`world.time` + `periods` 时段）+ 紧凑 CRPG 角色名片列表（主控置顶，仅显示头像、姓名、`Lv.X`、地点名、主控/在场/通话微标与基础资源条；无资源条时以核心数值兜底）。资源条（`.of-resource-bar`）自动识别可消耗 `{current, max}` 资源（`HP`/低血/`MP`/`SP`/通用资源，支持亮/暗双模式语义色与平滑宽度过渡）；其余 `{current, max, origin?}` 复合属性（如 `ATKP/ATKM/DEFP/DEFM/PENP/PENM`）自动归一为单条 KPI 属性格。点击任意角色名片或世界条经 `createModal` 打开完整角色/世界详情界面（`.sb-sheet-modal`），分展示角色档案与层级、加宽资源条、按模板增殖的全部 KPI 属性网格、装备/物品/技能对象卡片组、关系/记忆/工具，以及默认折叠的底层系统与标签区（`cid`/`tags`/`attachtags`/`timer`/`group`/`acted`/`reaction`/`omniscience`/`initiative`）。侧栏与详卡共享拟真/全知视角切换（localStorage 持久化）与 `denied` 模糊 + 点击揭示机制。
- **可定制区**：档内副本 `save/{runId}/statusbar.json`（run 根旁路产物，不进 Generation、不推 revision；取舍见 adr/0024）；世界包基线 `data/assets/{setId}/statusbar.json` 可选（缺文件 = 空 zones；存在则新会话结构 + 语义机检后拷入，非法拒装）。形状 `{zones:{side?, bottom?}}`，部件 = `{part, bind, condition?, repeat?, label?, text?, min?, max?}`，`part ∈ {menu, card, progress, text}`；纯 JSON 无脚本/HTML 能力（第一重隔离 = 结构事实）。`bind`/`condition` 用变量树绝对路径（`world` / `characters.<cid>` 开头，数组 `键[i]`、键值映射 `键.键名`；`menu` 可绑映射本身或其动态键，其余部件绑动态键下的末端，映射层不接受 `[*]`）；`repeat` 指向结构化数组、`bind` 随后相对元素解析；`progress` 的 `min`/`max` 缺省 0/100。非空模板替换该区兜底（side / bottom）；空 zones 时侧栏回退兜底树、底栏隐藏。
- **挂载点与冻结类名**：`side` 挂 `#sidepanel` 状态页签，视角工具条置顶、`.status-parts` / `.status-tree` 独立纵向滚动；`bottom` 挂输入区上方，横向换行、高度受 `--of-status-bottom-max-h` 封顶并内部纵向滚动，空模板或条件全过滤整区隐藏不占位。23 个冻结状态栏类名（`.status-zone` / `.status-zone-side` / `.status-zone-bottom` / `.status-toolbar` / `.status-parts` / `.status-tree` / `.status-empty` / `.status-hint` / `.status-part` / `.status-part-menu` / `.status-card` / `.status-progress` / `.status-progress-bar` / `.status-progress-fill` / `.status-text` / `.status-menu` / `.status-menu-head` / `.status-menu-kids` / `.status-key` / `.status-value` / `.status-denied` / `.status-revealed` / `.status-missing`）保持向后兼容。
- **存取**：`GET/PUT /api/statusbar` 双模式——有活跃会话读写档内副本（PUT 只做 schema + 变量声明语义机检后原子写文件，立即生效，不触直编队列）；无会话读写包基线（`?set=`，PUT 写包文件 + markStale，新会话生效）。400 校验失败零落盘；GET 既有文件损坏按 500。Agent 写路径白名单属 P3，本层只有人类 PUT。
- **渲染器与部件库属框架区**（`web/` 代码）；世界包作者只组合声明式部件，新部件 = 框架开发。整页美化与新交互范式不在本层。

### 10.4 作者页主从分栏工作台

- **共用工作台基底与顶栏作用域**：角色、世界、提示词三个创作页均采用满高主从分栏工作台（桌面各栏独立纵向滚动并配 `createSplitter` 拖动柄，`< 900px` 窄屏降级纵向堆叠、零横向溢出）；世界包选择器、双模式作用域徽章（「档内副本」vs「包基线」）与主保存按钮统一收口到全局单层顶栏（`setTopbarSlot`）。所有跨包读写继续经不可变 `ResourceContext` 构造 `?set=` URL，切包按 epoch 守卫丢弃晚到响应，400 校验错误与 409 乐观并发冲突均在原位显示（409 附一键重载）且不丢编辑草稿、滚动位置与焦点。
- **角色页（`web/pages/characters.js` + `web/views/char-author-model.js` + `web/views/avatar-cropper.js` + `web/views/routes-editor.js`）**：左栏提供「+ 新建角色」弹窗（`POST /api/characters` 自动分配 `C[1-9][0-9]*`）与可按名字/ID/地点过滤的角色卡片列表（角色头像/首字回退、姓名/等级或次级倍率/ID/地点/脏点，切换角色自动暂存未保存草稿、不重置列表滚动位）；右栏分组表单卡片（基础档案顶部内置角色头像编辑区，点击「上传并剪裁头像」弹出零依赖原生 `<canvas>` 1:1 交互剪裁窗——支持拖拽平移、滚轮/滑块缩放、圆/方实时预览与导出 256×256 WebP/PNG 写回 `POST /api/worlds/:setId/avatars` 并更新角色 `avatar` 字段，亦支持移除头像与回退首字；含非 `C0` 删除角色入口 `DELETE /api/characters/:id` / 初始位置与调度 / 固有标签 `vars.attachtags` 纯名交互式 Chip 增删与逗号拒绝校验 + 结构化初始记忆条目列 / 联络工具 `tools` 列表编辑 / 自定义变量初值 `vars` 隔离受管键并支持按 `vars-template` 补全缺省字段 / 私有动作 `vars.actions` 编辑与校验 / 私有数值路由内嵌编辑区，存在即生效、删除即失效，增删改实时同步角色页脏态与草稿快照），保存经 `PUT /api/characters/:id` 校验落盘后原地刷新列表摘要，不重渲表单。状态栏名片、完整角色详卡与主舞台角色/玩家卡统一复用 `applyAvatarContent` 平滑展示头像与加载失败回退。
- **世界页（`web/pages/world.js` + `web/views/openings-model.js` + `web/views/openings-editor.js` + `web/views/var-canvas-model.js` + `web/views/var-canvas-editor.js` + `web/views/routes-editor.js` + `web/views/triggers-model.js` + `web/views/triggers-editor.js` + `web/views/maps-model.js` + `web/views/maps-editor.js` + `web/views/world-core-model.js` + `web/views/world-core-editor.js`）**：顶栏提供世界包选择器、新建世界包弹窗（`POST /api/worlds`，支持最小合法空包骨架或 `cloneFrom` 克隆，不含 `tags.json`）与删除世界包入口（`DELETE /api/worlds/:setId`，不做包名与剩余数量保护，允许删空剩 `[]` 并展示引导空态）；顶部分段页签切换 7 个独立子工作区（一次构建、显隐切换保留状态与滚动位）：① **世界书**（主从分栏：左栏搜索 + 全部/启用/停用筛选 + 条目列表，右栏 ID/启用开关/TAG `名称:等级 1–19` 可视化 Chip 编辑器/大正文）；② **开场白**：挂载 `views/openings-editor` + `views/openings-model`，经 `GET/PUT /api/worlds/:setId/openings` 读写 `openings.json`（主从分栏增删改/上下调序、编辑 `id`/`title`/`summary`/`prose` 并实时预览 `.opening-card`、维护配套初始事件与内容侧 TAG `name` + `level 1–19` 补全、独立保存/还原与脏态离开守卫）；③ **变量结构（全幅思维导图画布 + TAG 附加融合）**：聚合 `var-decl-model` 与 `vars-tags-model` 共享同一实时 `template` 工作副本（新增变量即刻可挂 TAG、重命名节点联动 `renameSubtree` 迁移 TAG、删除变量自动 `removeSubtree` 修剪残留附加）；顶栏切换 `世界变量 / 角色模板 / 自定义类型` 三视图、支持节点搜索定位、画布平移/滚轮缩放/适应画布/一键自动整理与展开折叠；**系统末端始终只读展示且不可隐藏**（标「系统核心」徽记、禁改名/改型/删/加子节点/公式），**系统沿途容器/数组**（如 `location`、`level`、`world.time`、`relations`、`tools`）作为普通可扩展节点呈现——开放快捷 `+` 新增作者子分叉（在作者模板中稀疏物化壳体且绝不复制系统末端，删空最后一个作者子分叉后自动回剪空壳），仅禁止删改沿途节点自身以防破坏系统末端通达性；变量节点卡片操作区提供「+ Trigger」快捷钮一键跳转至「触发器」子工作区并预填草稿，浮层头部对 `world`/`character` 视图的 `routes` 系统节点与封闭键表字典节点（如 `resources`）提供「管理通用路由 / + 通用路由」快捷入口一键切换至「数值路由」子工作区并预填草稿，而 `types` 视图的末端静态路由区显式提示「仅适用于同类型内部字段，跨字典键或跨角色请到数值路由或角色页配置」；全幅点阵画布按从左向右树形自动排版并绘制 SVG 贝塞尔连线，节点卡片以 7 类双模式令牌边框色（`--of-vc-node-*`：根/结构体/统一数组/键值字典/数值/字符串/布尔，配左下角图例）清晰区分类型并直显键值字典预设键与已挂 TAG 胶囊，支持自由拖动节点位置（默认连带子树移动，按 Alt 单拖，偏移按包持久化到 `localStorage`）；点击节点卡片或快捷 `+` 钮在节点旁弹出 1:1 清晰浮动编辑菜单（`.vc-popover`，自动避让视口边界、点空白/`Esc` 关闭），支持节点重命名、修改已有节点类型（有子节点/从动公式/内联元素结构/下级 TAG 时原位给出清空警告并二次确认）、统一数组选元素类型（数值/字符串/TAG/引用类型/内联结构）、键值字典选元素类型与编辑可选封闭 `keys` 胶囊、快捷添加子节点、编辑 `expr`/`get_buffs`/`union` 从动公式（含 `scan` 只读保护，不含图形化公式编辑器）与直接编辑 TAG 附加（含 `{tags, array|map}` 整型挂载）；双模式一次保存（档内原子 `PUT /api/session/state` 带 409 原位重载；包基线顺序写 `vars-template` 与 `vars-tags`）；④ **数值路由（通用/跨角色路由编辑器）**：挂载 `views/routes-editor`（`scope="world"`），经 `GET/PUT /api/worlds/:setId/routes` 读写 `world.json` 的 `routes` 字典（400 原位报错零落盘，保存时保留 `world.json` 其余字段并同步更新核心设定基线），遵循「存在即生效、删除即失效」（无 `enabled` 开关），支持编辑 `source`/`mode`/`direction`/`target`/`threshold`/`ratio`/`priority`/`active_when`/`describe`；⑤ **触发器（主从分栏 DNF 编辑器）**：读写世界包 `GET/PUT /api/worlds/:setId/triggers`（400 原位报错零落盘），左栏陈列内置与自定义触发器列表，右栏编辑绑定轴、DNF 析取分支与共享 10 类效果链，核心只读分支以虚线边框（`.trigger-branch--readonly`）与 `R` 徽章区分且锁定不可删改，作者可追加平行自定义分支与额外效果；⑥ **地图（坐标画布编辑器）**：挂载 `views/maps-editor` + `views/maps-model`，经 `GET/PUT /api/worlds/:setId/maps` 读写 `maps.json`，提供多图切换/新建/删除、四模式绘图分段开关（「选择/拖拽」「绘制矩形区域」「绘制多边形区域」「放置地点」）、路径绑定弹窗与「一键补入变量模板」脚手架（调 `POST .../scaffold-template` 成功后刷新变量结构面板）、SVG 坐标画布（背景底图或网格、按 `depth` 升序渲染区域多边形与 `Lv.{level}` 标签、拖拽绘制矩形/逐点闭合多边形、拖拽更新地点坐标、悬浮坐标读数）以及右侧属性面板（底图上传/选择/删除、防成环父区域下拉、顶点坐标表、地点自动推导与继承 `level` 预览、内容侧 TAG 挂载与层级缩进快捷列表）；⑦ **核心设定（4 类包基线核心文件编辑卡片）**：挂载 `views/world-core-editor`，并行读写 `GET/PUT /api/worlds/:setId/world-instance`（`world.json` 初始时钟 `time.clock`、公共 `actions` 与扩展初值 JSON，保留 `routes`/`time` 兄弟字段与动作末端外壳，并与数值路由页签互通不互相覆盖；同包存在合法 `vars-template.json` 时按 `sessionFactory` 同口径校验）、`GET/PUT /api/worlds/:setId/effects`（`effects.json` 扫描规则 `patterns` 增删改与正则/命名捕获组校验）、`GET/PUT /api/worlds/:setId/progression`（`progression.json` 启用/禁用开关、传 `null` 删除文件禁用升级、默认模板、`expPath`/`pointsPerLevel`/`downgrade`（`keep`/`regrant`）/`skillOptions`/`skillChoices`/`curve[]`/`allocate.targets[]` 对拍同包模板校验）与 `GET/PUT /api/worlds/:setId/incident`（`incident.json` 错位度算法与 7 段公式 `expr`/`consts`，保留 `_说明`/`_` 注释并提供恢复默认标定），四套 PUT 校验失败均 400 零落盘且成功调用 `markStale()`（新会话生效）。世界书、开场白、变量结构、数值路由、触发器、地图与核心设定的未保存改动共同纳入世界页离开/切包守卫。新建会话弹窗（游玩页 / 主页 / 会话页共用）选中世界包时异步拉取开场白：有 1..N 套时展示下拉（默认首套，附「不使用开场白」映射 `openingId: null`）与摘要/首段预览，无开场白则隐藏；游玩页 `renderHistory` 对 `turn.opening` 渲染专属不可变 `.opening-card`（无回滚/重 roll/删除菜单）；游玩页顶栏提供「地图」按钮（有活跃会话时可用），经 `web/views/map-viewer.js` 弹出只读地图查看器，跟随状态栏拟真/全知模式调用 `GET /api/session/map?mode=...` 展示底图、可见区域、地点与角色坐标（主控高亮），支持多图与视角模式切换。状态栏模板（`statusbar.json`）不在世界页提供表单，统一经文件直编调整。
- **提示词页（`web/pages/prompts.js` + `web/views/placeholder-editor.js`）**：三栏主从工作台——左栏由服务端 `matrix` 只读驱动的对象×功能导航树（带模块数与脏点，切模板保留草稿）+ 底部「占位符目录」入口；中栏承载模板模块卡片流（增删排/保存保滚动与焦点，400 原位报错）或主从分栏占位符编辑器（左搜索列表 + 右完整编辑区，实时显示 `deriveEntrySource` 推导源，保留 `contenteditable` + 原子引用 chip 级联寻路）；右栏可折叠「占位符参考」抽屉（搜索过滤，点击将 `{{key}}` 直接插入当前聚焦模块的光标处）。无活跃会话时顶栏提供世界包选择器经 `?set=` 编辑任意包基线；角色/世界/提示词三页经 `web/resource-context.js`（`ofair.selectedWorldSet`）跨页记忆当前所选世界包。画布编辑浮层同步开放结构化数组分类/容量/5 种溢出策略配置。

### 10.5 主页、会话页与多协议配置工作台

- **全新主页（`web/pages/home.js`）**：工作区之上的父级主菜单兼默认首屏（`web/shell.js` + `web/app.js`，游玩页保持常驻不销毁）；主页直连 `/api/worlds`、`/api/sessions`、`/api/config` 呈现五块：① 活跃会话续玩 Hero 卡（无会话时引导选包新建）；② 主菜单 5 格入口卡（`.home-menu-grid`：会话 / 世界 / 角色 / 提示词 / 配置，配置未就绪或配置出错时高亮警告态）；③ 世界包陈列架（带存档计数与直达新建/世界/角色/提示词入口，点击作者页自动同步选包记忆）；④ 最近 5 条存档快捷续玩；⑤ 角色/GM/正文/通用生成（`skill`）四个功能模块的模型分配就绪概览。
- **会话页（`web/pages/sessions.js` + `src/server/http/routes/sessions.ts`）**：满高主从分栏工作台 + `createSplitter`，左栏支持实时搜索并按 `worldSetId` 折叠分组陈列存档；`GET /api/sessions` 将每条存档的档内契约副本（`sys`/`prompts`/`lores`/`statusbar`）与当前同名世界包做规范化对比，标注「原生 / 已修改（含改动域）/ 原包缺失」徽记；允许删除正在进行的会话存档（LLM 忙碌时 409 `SESSION_BUSY` 拒删，空闲时先经 `SessionCoordinator.unloadActiveSession` 卸载活跃会话并向 WS 广播 `session_unloaded` 清空前端状态，再删除目录；前端经 `createModal` 醒目二次确认）；右栏四分段详情（概览与时间线 / 归档步骤 / 缓存统计纯 DOM 表 / 状态快照），全页零 `innerHTML`/`alert`/`confirm`。
- **多原生协议 LLM 适配与 ST 风格配置工作台（`src/llm/` + `web/pages/config.js` + `web/views/config-form.js`）**：后端 `DynamicChatAdapter`（`src/llm/adapterFactory.ts`）按预设 `protocol` 动态分派并支持热切换免重开会话——原生支持 **OpenAI 兼容**（`openaiChatAdapter.ts`）、**Anthropic Claude 原生 Messages API**（`anthropicChatAdapter.ts`）与 **Google Gemini / Vertex AI 原生**（`googleChatAdapter.ts`），支持独立可保存反向代理预设（`settings.proxyPresets`，代理密码经 `secrets["proxy"]` 存管不落明文）、四态认证模式（默认 / Bearer / 自定义头 / 免密钥本地反代）、`customHeaders`、完整采样与推理参数（`temperature`/`maxTokens`/`topP`/`frequencyPenalty`/`presencePenalty`/`jsonMode`/`reasoningEffort`/`thinkingBudget`/`extraBody`；前端 `reasoningEffort` 采用自由输入配 `<datalist>` 常见值建议 `none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`，不维护手工模型白名单）；`POST /api/presets/models` 经 `isLlmModelId` 过滤只返回纯 LLM 对话模型，`POST /api/presets/test` 提供连通性探针（绝不回显密钥）。前端配置页收口为四分段工作台（**API 连接与预设** / **模型分配** / **密钥库** / **运行设置**）：模型分配覆盖 `character` / `secondary` / `gm` / `prose` / `skill` 五个模块（`secondary` 未指定跟随 `character`，`skill` 未指定跟随 `gm`）；内置 12 个主流 AI 来源（OpenAI 兼容、Google AI Studio、Google Vertex AI、Claude、OpenAI、xAI Grok、Z.AI GLM、MiniMax、DeepSeek、豆包火山方舟、OpenRouter、硅基流动），除 OpenAI 兼容外均按官方来源自适应展示所需项（无需手填官方 URL；Vertex AI 提供快速/完整验证模式、项目 ID 与地区；GLM/MiniMax/硅基流动提供国内/国际站点切换），并设独立可折叠「反向代理」区与 `baseConfigRevision` 乐观并发闸。

---

## 11. 成本模型

- 单事件窗口成本 ≈ N×角色（小输入小输出，且唤醒制下多数沉睡）+ 0~1×GM（大缓存前缀+结构化输出，按需激活）+ 0~1×正文（中缓存前缀+长输出，仅 GM 激活后）。
- 对比 ST 单次巨长无缓存调用：长会话下本架构**可能更便宜**——多出的调用次数被缓存命中率覆盖；无判定轮使 GM 调用频率从"每圈一次"降为按需。
