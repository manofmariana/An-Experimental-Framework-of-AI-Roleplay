# Activation 职责、注入与提示词编译

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§3.1–3.3a`、`§6`、`§7`、`§8`）｜参考：[GLOSSARY.md](../GLOSSARY.md) · [VARIABLES.md](../VARIABLES.md)
> 专题导航：**Activation 与提示词** · [变量与数值规则](./vars-and-rules.md) · [TAG 与行动能力](./tags-and-abilities.md) · [时间与调度](./scheduler-and-lifecycle.md) · [真相与运行时](./truth-and-runtime.md) · [前端架构](./frontend.md)

---

## 1. 各 Activation 职责（原 §3.1–3.3a）

### 1.1 角色 activation（×N，主要角色）（原 §3.1）

- **独立私域上下文**：只含该角色能感知的信息。认知隔离由结构保证，不靠"请假装不知道"。
- **无状态**：每次激活 = 从数据层（事件集/角色变量/工作集/正文滑窗）组装提示词的独立请求，连续性靠注入而非对话历史；单一 `CharacterActivation` 实例服务全部 NPC。
- **唤醒制**（非轮次制）：角色携带 `timer` 变量（**到期时刻**，绝对分钟标量），到期即被调度器弹出；组是程序从角色变量派生的状态。沉睡角色零开销。
- **决策包契约**：
  - 基础字段：`inner`（内心活动与意图）、`action`、`dialogue`；常规世界（能力未禁用时）要求 `inner` 必填且 `action` 与 `dialogue` 至少其一（出向行动能力池门控下的动态最低完整性判据详见 [`./tags-and-abilities.md`](./tags-and-abilities.md) §2.4）。
  - 关系变化：关系实际变化时追加 `relations`。
  - 调度指令：追加 `markers`（六标记结构化数组：`gm_request` / `leave` / `contact` / `wake` / `confirm` / `action`）：
    - `contact`：`{tool, targets, mode?, publicCids?}`（`tool` = 角色树 `tools` 中的工具名，目标须在该工具的 `list` 内；`mode` = `private` / `public`，缺省 `private`，只控制邀请者一侧的扩员；`publicCids` 可选，缺省该侧全员）。
    - `wake`：`{target}`（同地、后台、无频道、不在自身当前组的目标，至多一个）。
    - `confirm`：`{mode?, publicCids?}`（只控制被邀请者一侧的扩员，缺省 `private`；被唤醒时忽略）。
    - `action`：`{action: 动作名, targetIds[]}`，每步至多一个且只能与 `gm_request` 共存。
  - **通用工作集界面标记**：决策包支持可选 `ui_markers?: string[]`，写入该步 `workingset` 条目的 `ui_markers` 系统末端（`workingset.ui_markers`，仅程序写），供 `triggers.json` 以 `contains(last(c.workingset).ui_markers, "<marker>")` 等条件声明式开启 `immediate` 或 `persistent` 界面事件（详见 [`./vars-and-rules.md`](./vars-and-rules.md) §2）。
  - **同构独占界面事件处理（`CharacterActivation.handleUiEvent`）**：在 `immediate` 界面事件子阶段内，由 `executeNpcUiEventFlow` 复用角色 activation 输出 `NpcUiEventActionSchema`（`call_generator` / `submit({ vars, done, summary })` / `dismiss`），驱动 NPC 与玩家同构的多轮预览生成与校验落盘。
  - `visibility`：声明可见域（`A` = 只对同频道 / `B` = 只对同地；缺省 = `B`，`A` 在无频道时按 `B`；条目级 TAG 挂载由程序按固定映射派生，见 §2.1）。
  - 角色不得输出 `span`——`Span`（**时长**，相对量）仅属于 GM 裁决包的 `durations` 字段。
- **联系方式工具注入**：角色决策模板经 `character_tools` 占位符注入自身 `characters.{cid}.tools`（每工具 `name`/`methods`/`list`；仅角色读者，`list` 空 = 无可联系对象），`contact` 标记的 `tool` 名与 `targets` 由此有据可查。
- **记忆 = 视角化渲染**：角色的记忆是可见事件记录经身份替换的第一人称渲染（自己→我/真名/印象称谓）；人际关系（名字/印象）由角色全权自维护，GM 不参与。
- **`isPlayer` 变量**：标记该角色当前由玩家操控（缺省 `C0`）；`await_player` 按 `isPlayer` 判定而非硬编码 CID——为切换扮演对象、多人操控预留。

### 1.2 GM activation（原 §3.2）

- **定位**：唯一全知者，但**克制**——不替主要角色行动/感受/思考（红线）。引导剧情靠环境旁白吸引注意力，靠 NPC 和世界反应推进。
- **职责**：重裁决、次要 NPC 代演、世界反应、通过 `char_ops` 创角/晋升、通过 `generate_ops` 触发模板类型驱动的结构化实例生成、为每个行动者给出**时长**（`durations` 的 `span`，相对量；程序锚定当前世界时钟折算为到期时刻）、设置 `location`、逐事件挂可见性 TAG（内容侧 `{name, level}` 挂载，常规 = cid 类一级，见 [`../adr/0002-perception-known-by-only.md`](../adr/0002-perception-known-by-only.md)）、以及包级 **`narrativity`**（进入正文的权重）。
- **裁决包契约**（唯一输出形式，先写事件、后定 `durations` 与地点 `deltas`）：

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
- **时长纪律**：
  - `span` 必非 0；
  - 普通周期中 `durations` 的 CID 集合与本轮行动者精确一致且不重复；
  - 中途激活（标记触发）时 `durations` 必须精确覆盖**全体同步组成员 + 刚从同步组离开的成员**（程序强校验，缺少/越界/重复即拒绝重试——覆盖未行动者是周期补完的前提，见 [`../DESIGN.md`](../DESIGN.md) §4.3）；
  - GM 裁决后存在无到期时刻的角色 → 警告日志。
- **事件 `tags` 校验**：契约为 DNF 渠道链 `string[][]`（非空字符串元素；外层 `∨`、内层 `∧`）；名称为自由 TAG 名（现存角色 CID 集防手误校验，未知 CID 形态名拒绝），不合法走解析失败拒绝重试通道；**空数组 `[]` = 程序补全为本轮全部行动者各单开一条 `[cid]` 渠道链**（唯一写入点 = GM 裁决规划器）。
- **事件写作纪律**（提示词协议层约束，不做程序强校验）：
  - **摘要制**：不完整转述台词，做摘要与意义总结；
  - 禁人称代词（演员表角色一律 `@CID`）；
  - 保言行顺序、只记已发生；
  - 多条目记录事实而非视角、条目间禁止重合；
  - 谁实际感知就为谁挂 cid 类 TAG；
  - 提示词模板示例禁用真实 CID（用 `<CID_甲>` 抽象占位）。
- **每次激活前的固定判定**：良恶/程度（机械投骰、`fortune` 占位符注入；常规 GM 用被裁决组的错位度 `D`，公式见 [`../DESIGN.md`](../DESIGN.md) §4.8）。
- **突发变体**：同一身份的第二种提示词组（矩阵 `gm.incident` 功能组）+ slim 契约（事件文本 + 可选 `deltas`，独立轻校验）——突发事件机制见 [`../DESIGN.md`](../DESIGN.md) §4.8。

### 1.3 正文 activation（纯渲染器）（原 §3.3）

- **无工具、无检索权**。世界知识 = 静态世界基调卡 + 世界设定 + 触发 lore（本轮参与者有效 TAG 集并集按 TAG 求值激活的条目，去重按 ID 排序）。
- **注入顺序**：协议（含基调卡）→ 世界设定 → 近期事件（演员表渲染）→ 演员表（CID 与名字）→ 触发 lore → 上一轮正文（行文衔接）→ 本轮各角色台词+内心（`inner` 含意图，作情绪参考；标记不注入）→ 本轮 GM 事件包。正文不注入 GM 公共长期记忆；台词原文所有权在角色 activation，**无权改写**。
- **渲染范围**：GM 包全部事件（一次 GM 包至多一次正文调用，`narrativity` 包级，`skip` 则无正文；多组交替 = 蒙太奇叙事，不做玩家视角过滤）。
- **指称占位符**：正文存带 `[[称呼|@CID]]` 的原文（直接引语豁免），渲染看读者——玩家显示渲称呼、角色注入按 `relations` 渲染、GM 注入渲"称呼（@CID）"、正文 activation 自身的上一轮正文保持原文（格式学习通道）。与事件的 `@CID` 存储 + 身份替换同一"存储用 CID、渲染看读者"体系（见 [`../adr/0003-prose-reference-placeholder.md`](../adr/0003-prose-reference-placeholder.md)）。
- **防出戏**：① 世界基调卡（元设定，静态进前缀，挡 gross 级出戏）；② 触发 lore 条目（挡场景级出戏；秘密条目访问控制 = 标签，不持有对应标签即结构上不进正文）。
- **防添油加醋**：① 硬约束块（必须且只能覆盖本轮 GM 事件）；② 标签隔离；③ 信道分离——台词与关键动作所有权在角色 activation，正文只写结缔组织（最强的一道，结构性保证）。

### 1.4 通用生成 activation（`skill` / `skill.generate`）（原 §3.3a）

- **单槽泛化定位**：保持配置键 `agentPresets.skill`（未指定跟随 `gm`）与模板键 `PROMPT_MATRIX.skill.generate`，前端展示为「通用生成」，承担模板类型驱动的通用结构化实例生成（`SkillActivation.generateInstances`，输出 `{"items":[{"instance":{...},"action"?,"key"?}]}`）：
  1. **GM / 受控直写**：供主 GM 裁决包 `generate_ops` 逐条编排，或受控端点 `POST /api/session/generate-ops` 独立调用落盘；
  2. **界面事件零副作用预览生成**：供 `POST /api/session/ui-event/generate` 与 `executeNpcUiEventFlow` 按 `ui/events.json` 中 `generators` 白名单调用，复用 `validateGeneratedInstances` + `previewGeneratedItems` 在克隆预览副本（含 `previewVars`）上干跑校验，零 live 真相变更，受 `maxCalls` / `npcMaxCalls` 配额与 `AbortSignal` 约束。
- **三源注入协议**：兼容 `character`（`agentName = "skill:<cid>"`）与 `gm`（`agentName = "skill:world"`）双读者投影，向模板附带结构化定向请求消息实现三源汇聚：
  1. **模板类型 Schema 摘要**：`summarizeTypeSchema` 从 `vars-template.json` 递归展开目标自定义类型 `typeName` 及嵌套自定义类型，标注 `required`、`derived` 只读派生字段、`active_when` 与防环护栏；
  2. **当前情境与基准参考**：`skill.generate` 占位符按读者 TAG 注入角色面板、动作目录，以及经多世界书按书本/条目 TAG 筛选注入的基准参考书与强度/型表参考；
  3. **主 GM / 调用方定向规格**（`GenerateOpRequest`）：`type_name`、`target_path`、`mode`（`append` | `set`）、`owner_cid`、`count`（`1–10`）、`spec`、`allowed_nested_types` 白名单、`with_action`、`needs_gm_on_complete` 与已有条目防重列表 `existingNames`。
  - 推荐在模型分配中为 `skill` 槽位配置本地量化小模型（或高性价比小模型），以模板 Schema 约束与参考书为抓手批量稳定产出结构化资产。
- **零副作用预检与原子落盘**（`src/application/instanceGenerateEffects.ts`）：
  - `resolveGenerateTarget`：解析双根路径（`world.<rel>` 或 `characters.<cid>.<rel>`），校验目标容器/数组/映射声明与 `type_name`、`mode` 兼容（`set` 单槽强制 `count=1`），收集既有条目防重列表。
  - `validateGeneratedInstances`：执行于 `structuredActivation` 校验重试环内（失败自动将结构化错误喂回 LLM 重试一次），覆盖：
    - 数量校验；
    - 嵌套自定义类型（如 `quest` 内嵌 `reward_items: item[]` / `reward_skills: skill[]`）递归 `normalizeInstance` + `validateRequiredNodes`；
    - 显式 `allowed_nested_types` 非空嵌套白名单拦截；
    - `with_action` 门控与可选 `ActionDefinition` 编译校验及作用域重名检查（公共动作 ∪ 属主私有动作 ∪ 本批已生成动作）；
    - 无具体键的 `map` 目标键合法性与防重检查。
  - `applyGeneratedInstances`：全部写入走 `writeVars` `"program"` 通道（先写实例再按归属写入 `characters.<cid>.actions` 或 `world.actions`），自动触发同根 `cascadeDerived` 并产出标准可逆 `VarChange[]`；`stepGm` 中置于 `char_ops` 之后（可先建角再向新角色发物/发技能/发动作）并随同一个 `draft`、触发器求值与 `adoptTruth` 原子提交，中止不泄漏半状态，精确支持 `rollbackToSeq`。

---

## 2. 注入与正文（原 §6）

### 2.1 三级记忆注入结构（原 §6.1）

```
[长期记忆]   压缩/种子条目——各对象从自己的库调取
[近期记忆]   近期具体事件——角色从公共事件库经 TAG 过滤拉取可见集 + 身份替换渲染；GM 拉取全部
[当前场景]   最近 N 轮正文（注入条件见 §2.2）+ 当前连续轮中已决策角色的言行（工作集，未落库直接组装）
```

- **角色也注入正文**：防止细节丢失与出戏（已确认的权衡）。正文**不进事件日志**（避免双份真相），但作为注入素材承担"第四级存储"职能。
- **正文滑窗大小可配置**：`settings.json` 的 `proseWindowTurns`（默认 `5`）——最近 N 轮注入正文、更早只注入事件。
- **当前轮未清算内容统一归入角色根与世界根**（全部走标准 `VarChange`，回溯与编辑自动逐字节逆转，无独立工作集旁路）：
  - **角色根 `workingset[]`**（系统结构化数组 `workingset_item`，`write: program`）：角色每步决策追加一条 `{ seq, dialogue?, action?, inner?, leave?, contact?, gm_request?, action_notice? }`，仅写入非空末端外壳：
    - `seq`（步序号）附 `detags: [actorCid]` 剥离角色根 `cid` 继承（若仅剩该门槛则保留空链 `[]` 广播放行），供跨角色 `sortBy: characters[*].workingset[*].seq` 升序交错排列；
    - `dialogue` 挂 `aud` / `vis` 两条独立渠道链并分别并入域链（`visibility = A` 且持频道 → `[channel, method]`，无 `methods` 时为 `[channel]`；否则 `[locationName]`）；
    - `action` 挂 `vis` 并入同上域链；
    - `inner` 挂空 `tags`，天然继承角色根 `[cid]` 渠道链（属主自己与系统全知可见，世界包可在 `vars-tags.json` 附加如 `[["ide"]]` 实现读心）；
    - 四类通知末端（`gm_request` / `leave` / `action_notice` 挂 `[["vis"]]`；`contact` 按目标与 `methods` 笛卡尔积挂 `["aud", target, method?]` 与 `["vis", target, method?]`）直接写入机械文案；
    - 清算时机：`narrativity = skip` 在 GM 步提交时全员清空；`narrativity ≠ skip` 保留至紧随其后的正文步消费 `current_speech` 后在正文步提交时清空（全走 `VarChange`）。
  - **世界根 `directives` 与 `incident`**（`write: program`）：
    - `world.directives.{god, writing}`：WS `directive {mode, text}` 经 `VarChange` 写入，外壳常挂 `[["系统全知"]]` 形成绝对第四面墙（角色读者不可见，GM 模板读 `{world.directives.god}`、正文模板读 `{world.directives.writing}`，`identity: false`）；生命周期当轮一次性——GM 步清 `god`（`narrativity = skip` 连清 `writing`），正文步提交清 `writing`。
    - `world.incident.{text, target_cids}`：突发步写入目标组与文本（`text` 外壳为各目标角色单开 `[cid]` 渠道链，仅目标组角色与系统全知可见，经 `{world.incident.text}` 注入）；GM 结算覆盖目标组时经 `VarChange` 清空。
  - **角色读者读视图保护**：`activationContexts.ts` 对 `workingset` 键跳过后台虚拟扩链 `extendAllChains(tags, "fappear")`（确保本轮离场角色的言行/通知仍按自身 TAG 放行），并对与当前读者同非零组且同先攻值的他人 `workingset[]` 做读视图同值批隔离（剥离言行末端，保留无先攻批次的通知末端，不污染落盘真相）。

### 2.2 连续场景判定（正文注入条件）（原 §6.2）

**连续场景 = 同一个同步组（同一组编号存续期间）的全部轮次。** 组解散/重组即场景断点。

- **正文归档元数据**：每个正文结果记录 `participants: string[]` 与 `scenes: Record<CID, 组编号>`（取该轮行动时、GM 改组前的组编号）。
- **角色**：`participants` 含该角色 CID ∧ 归档 `scenes[CID]` 与其当前组编号相同 → 取最近 N 段，禁止跨角色或跨组正文进入角色上下文。
- **GM**：本轮行动者中至少一人满足上述条件 → 只注入与当前轮连续的正文。
- **正文 activation 永远全量注入**（近期正文不断档，保证文风稳定）。

### 2.3 正文只能被 GM 激活（原 §6.3）

- 无判定轮内玩家直接看角色卡片言行流（零正文成本）；GM 激活后，正文 activation 把 GM 事件包 + 各角色台词内心一次性渲染成小说段落。
- 正文渲染范围 = GM 包全部事件（蒙太奇叙事，不做玩家视角过滤）；`narrativity` 为包级，`skip` 则整段无正文。

---

## 3. 上下文编译与缓存策略（原 §7）

### 3.1 模块化模板与声明式占位符组装（原 §7.1）

#### 模板（`prompts.json` 的 `templates` 键）

- 出厂基线 = 世界包 `data/assets/{setId}/prompts/{object}.{function}.prompt.json`，新会话拷入存档，此后只动档内副本。
- **对象×功能矩阵全量**（单一代码常量 `PROMPT_MATRIX`，定义于 `src/truth/promptsStore.ts`，无兜底，共 7 份）：
  - `character`：`decision`
  - `secondary`：`decision`
  - `skill`：`generate`
  - `gm`：`adjudication`、`incident`、`create_character`
  - `prose`：`render`
- 每份模板 = 有序模块数组，模块 = `{key, role: system|user|assistant, content}`，`content` 内使用 `{{placeholder}}` 占位。
- Web 可编辑（「提示词」页签，对象→功能组两级页签）：有活跃会话时读写档内副本（保存后下一轮激活即生效）；无会话时读写包基线（`?set=` 定位包，新会话生效）。

#### 占位符全声明式与读者无关（`prompts.json` 的 `placeholders` 键）

- 出厂基线 = 世界包 `prompts/placeholders.json`（缺文件/校验失败拒装）。
- 条目结构：`{description, source?, traversal?, sortBy?, segments[]}`。
- **`source` 二分类**：
  - **程序组装类**（`source` 在场，封闭枚举 `ASSEMBLED_SOURCES` 19 值：`prose_window` / `last_prose` / `cast` / `contacts` / `channel_actions` / `incoming_contact` / `incoming_wake` / `wake_candidates` / `timers` / `fortune` / `gm_event` / `incident_target` / `group_members` / `long_term_memory` / `character_tools` / `available_outputs` / `action_options` / `map_context` / `pending_ui_events`）：每个组装源暴露 `content`/`owner` 两个固定可调用末端，命名路径 `{<source>.content}` / `{<source>.owner}`。其中 `pending_ui_events` 仅在角色常规活动轮次（非邀请应答）为当前角色渲染其名下待处理绑定界面事件（含 `npc.prompt`、`payload`、按自身 TAG 读者视野过滤脱壳的 `contextPaths` 切片、`allowedPaths` 白名单、`returnSyntax` 提示与 `ui_event_responses` 必答指令）。
  - **本地落盘四根**（`source` 缺省，路径首段即根——`events` / `lores` / `characters` / `world`）：模板直接写全路由链路径，如 `{events[*].content}`、`{characters[*].workingset[*].dialogue}`、`{world.directives.god}`、`{world.incident.text}`。
- **段（`segments[]`）**：
  - **静态文本**：原样输出。
  - **条目**：`{pass, fail?, sortBy?, skipIfEmpty?, identity?, separator?, merge?}`：
    - `pass` / `fail` 各为缺省注入模板 + `"匹配记号集 → 模板"` 精确匹配分支，未命中走该侧缺省兜底；`fail` 缺省 = 空模板；
    - `skipIfEmpty: true`：`pass` 侧任一路径放行值为空时跳过本段输出（不留下空壳前缀，不影响 `fail` 侧降级分支）；
    - `identity: false`：关闭本段身份替换后处理（缺省 = 做；服务需要直接输出 `@CID`/`cid` 原文的条目）。
- **落盘根遍历结构**：引擎沿路由链找差异点自动归并（公共前缀共享、`[*]` 差异点产子循环，无独立轴声明）；`events`/`lores` 的元素结构 = 系统固定结构（代码内登记供机检）。
- **双遍历模式（`traversal`）与自下而上切片排序（`sortBy`）**：
  - 按条目遍历（`per-entry`，默认）：各条目段独立执行遍历，可为单个条目段单独配置 `segment.sortBy`。
  - 按占位符遍历（`per-placeholder`）：整个占位符共享统一外层遍历，可在顶层配置唯一 `entry.sortBy`；省略 `sortBy` 时按全部条目段共享的首位轴逐实例融合；首尾静态段作为整体前缀/后缀只输出一次，全空切片丢弃，切片间按首个条目段的 `separator` 拼接。
  - `sortBy` 语法：单键对象 `{path, type?: "number"|"string", dir?: "asc"|"desc"}` 或同轴多键数组（tie-breaker；`type` 缺省按变量模板推断——`number` 为数值、其余为字符串；`dir` 缺省 `"asc"`）。
  - **自下而上切片模型**：先沿排序键包含的全部 `[*]` 轴（`sortAxes`）枚举实际存在实例元组，逐键经当前读者 `evaluateTagFilter` 求值（不可见或缺失键无论升降序统一排末尾，防通过排序反推不可见值）并做稳定排序；再将 `sortAxes` 预绑定进 `binding` 渲染每个切片——父级/同级字段直接抽取、兄弟轴与更深下级轴留在内层递归完整展开（内部轴以 `merge ?? separator` 拼接）。
- **编辑期机检**（装配/续档与包基线校验同一函数）：
  - 落盘路径必须解析到末端（支持 Unicode 键名；`tag_list` 原子即止；键值映射 `[*]` 轴支持 `.key` 选择子输出当前动态键名，前端级联菜单同步提供；非法首段/穿越末端拒）；
  - 组装源只许命名路径且禁配 `sortBy`；
  - 多路径路由链最前差异点兼容；
  - `traversal` × `sortBy` 归属：`per-entry` 禁顶层 `sortBy`、`per-placeholder` 禁段级 `sortBy`；无条目段禁配 `sortBy`；
  - `sortBy` 路径须解析到非 `.tags` 末端且至少含一个 `[*]` 轴；
  - 复合排序多键 `sortAxes` 序列完全一致且与条目路径兼容；
  - `per-placeholder` 无 `sortBy` 时全部条目段首位轴一致；
  - 分支记号为非空自由 TAG 名；
  - 未知占位符在模板加载/保存时报错（合法键集 = 目录键集）。
- **Web 可编辑（「提示词」页「占位符」页签，双模式与生效口径同模板编辑）**：
  - 主从分栏编辑器（左搜索列表 + 右完整编辑区）：右栏承载名/`description`/只读 `source` 徽标/顶层遍历模式切换（按条目 / 按占位符）与随模式自动切换显隐的 `sortBy` 多键编辑器（内置剔除 `.tags` 的落盘路径级联选路器）/段列表单（条目段带「关闭身份过滤」勾选）。
  - 模板字段「引用」钮级联寻路：顶层两大类 = **路径**（落盘四根沿结构逐级菜单——`events`/`lores` 为前端镜像固定结构、`characters`/`world` 按当前模式 `varsTemplate`）与 **程序**（组装源列表 → `content`/`owner` 两末端）；选定末端在光标处插入原子引用 chip（整体复制/剪切/删除、内部不可编辑），存储仍序列化为 `{路径}` 纯文本。
  - `source` 不设手选控件——保存时由全部路径调用推导（组装类路径全同一 `source` 且不混落盘根，违反 = 本地报错不提交；服务端机检同口径）。
  - 整份提交（`PUT /api/prompts/placeholders`）过 parse + 编辑期机检（机检上下文按模式供给：档内 = 档内 `sys` 根模板，包基线 = 该包 `vars-template.json` 与 `effects.json`），失败 400 零落盘。

#### 注入面：作者手工路径树 + 路径占位符

- 框架不提供整树 JSON 快照（见 [`../adr/0019-system-field-write-tiers.md`](../adr/0019-system-field-write-tiers.md)）；实体数据（角色面板/物品/关系/动作目录）由世界包在模板静态文案里声明"变量结构"（路径清单），具体值用 `{characters[*].…}` / `{world.actions[*].…}` 等路径占位符渲染。
- 读者作用域由 TAG 过滤天然成立（`cid` 类附加 = 角色读者只见自身，`id` 末端 TAG = 动作目录按可见性整条丢弃）。

#### 管线次序：内容源投影 → TAG 过滤 → 声明式渲染 → 身份替换后处理

1. **投影层**（`src/application/activationContexts.ts`，`RenderHost` 实现）：
   - 按读者限定取数范围：落盘四根全量供给——仅 `prose` 读者两处截取：事件滑窗（取数范围不是过滤）与 `lores` 参与者触发集（保正文 lore 触发制）；`workingset` 经同值批隔离 + 逐条目 TAG 过滤（见 §2.1）。
   - 读者有效 TAG 集 = 落盘 `has_tag` 池纯名集（从动公式已统一并入自身 `cid`、`location.coords[*].regions ∪ location.name`、当前频道编号与 `channel_methods` A/V）；`categoryInstances.location` 汇总各角色 `location.coords[*].regions ∪ location.name`；GM/正文 = 持 `系统全知`（穿透全部渠道链，`unmatched = []`）。
   - `cast` 现建、`lore` 逐调用读档内副本，全部从最新真相逐调用现算。
2. **TAG 过滤**：
   - 引擎逐末端过 TAG 求值器（四根同一路径）。
   - **在场性 = `appearance` 系统布尔 + 虚拟扩链**：对 `appearance=false` 角色（非读者自身）的非 `workingset` 末端执行 `extendAllChains(tags, "fappear")`（不落盘，`[]` → `[["fappear"]]`；持 `fappear` 或 `系统全知` 方可见后台；自豁免：属主 = 读者的子树不扩链——邀请应答时受邀者仍在后台，是后台读者的唯一场景）。
   - `appearance` 程序维护时点：组弹出前台置 `true`（轮首 setup 段）、结算进后台置 `false`（GM 裁决）、入组置 `true`（远程 `confirm` / `wake` 接受按组籍）、离组置 `false`（`leave`/频道清理），全部走 `writeRaw` 随 `changes` 落账。
   - `characters` 根每角色 = 系统分支投影（`cid`/`name`/`location` 等类型化字段呈标准末端外壳，无持久化侧车）+ `vars` 树；**`world`/`characters` 两根供给前做 `vars-tags.json` 附加的读取期合并**（`resolveAttachLayers` + `mergeAttachMounts` 按属主分发并入末端 `tags`/`detags`/`extend_tags` 与宿主状态 `host_extend_tags`，启用子集吞并合并，不物化进实例值）。
   - 放行框规则：全部路径放行 → 放行侧；任一不放行 → 不放行侧（不放行侧路径照常解析、未放行的给空）。
3. **声明式渲染**（`src/compile/render.ts`）：
   - 懒求值：未引用占位符不取数；
   - 渲染后空模块整条丢弃；
   - 空渲染实例/条目在拼接处整条丢弃。
4. **身份替换统一后处理**：
   - 组装源 `identity` 条目与 `events` 根 string 末端过 `renderIdentity`（条目段 `identity: false` = 关闭本段身份过滤）：
     - 角色：`renderForReader` / `renderRefsForReader`；
     - GM：事件保持 `@ID` 原文（cid 模式不动）、指称渲染"称呼（@CID）"；
     - 正文：`renderForGm` 演员表、指称保持原文。

#### 其他约定

- **角色模板不注入演员表**：演员表带真名会让角色不劳而获地知道陌生人名字，污染人际关系库——名字必须靠剧情获得、由角色自己登记 `relations`；`cast` 源供 GM/正文用。`#当前场景` 一律用 `##@CID` 标注。
- **缓存友好 = 编辑约定**：动态内容（近期事件/正文滑窗/`#当前场景`）放尾部模块，由改模板的人自控——DeepSeek 前缀缓存跨消息边界生效，动态置尾则前缀命中。

### 3.2 各 Activation 缓存画像（原 §7.2）

| Activation | 稳定部分 | 每轮变动 | 主要开销 | 缓存要点 |
|---|---|---|---|---|
| 角色 ×N | 人设 + 标签 lore + 长期记忆种子 | 近期事件（身份替换）+ 正文滑窗 + `#当前场景`（`@CID`） | 小 | 占位符现取、动态置尾（编辑约定） |
| 通用生成（`skill.generate`） | 协议 + 类型系统指南 + 基准参考书 lore | 角色面板 + 动作目录 + Schema 摘要 + 定向规格 `spec` | 小 | 推荐本地小模型；前置模板静态复用、后置请求规格 |
| GM | 世界设定 + lore 全文 + 演员表 | 事件流 + 工作集 + 状态快照 + 正文滑窗 | **主输入** | 同上 |
| 正文 | 基调卡 + 世界 lore + 演员表 | 触发 lore + 近期事件 + 上一轮正文 + 本轮 GM 事件包 | **主输出** | 占位符现取、动态置尾（编辑约定） |
| 变量 | —（确定性代码） | deltas | ~零 | 不适用 |

### 3.3 缓存断点（原 §7.3）

- 核心只输出后端无关的中性层边界；翻译为 `cache_control` 等模型特定机制是边缘层的活。
- 当前 DeepSeek 纯前缀缓存，无需显式断点；缓存工作 = 前缀稳定纪律，命中经 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` 埋点验证。

---

## 4. Lorebook 治理（原 §8）

- **触发制与多书本定向编排**：
  - GM 不为正文激活/禁知条目；正文 lore = 本轮参与者有效 TAG 集（各角色 `has_tag` 池 ∪ 自身 `cid`）并集按 TAG 求值激活的条目（投影供给侧逐书本截取，保留各自确定性排序）。
  - 秘密条目访问控制 = 标签（挂在 `content` 末端，如 `灯塔：秘密` 只随持该标签的角色进正文）；无挂载条目 = 广播恒过。
  - 角色/GM 的 lore = 全量供给 + 引擎按读者有效 TAG 集逐末端过滤（GM 持权重 `19` + `系统全知`，恒见全量）。
  - 条目 = `{id, content, order?, enabled?}` 全末端外壳；`order`（缺省视作 `0`）与同权重下的 `id` 字典序共同决定书内确定性排序（`sortLoreEntries`）；`enabled` = 管理界面元数据开关，不参与过滤/激活逻辑。
  - 占位符支持按书本 ID 定向遍历（`{lores.<bookId>[*].content}`）、跨书本全量遍历（`{lores[*][*].content}`）与 `{lores[*].key}` 书本键名选择子，亦可在条目段 `sortBy` 中使用 `order` 排序。
- **档内副本与多世界书存储**：
  - 世界包以 `data/assets/{setId}/lores/{bookId}.json`（单文件 `lores.json` 按 `default` 读取，写入/重命名自动迁移为目录布局）存放多本独立世界书（`bookId` 允许字母/数字/下划线/连字符）。
  - 新会话把世界包全部世界书拷入存档 Generation 内 `lores.json`（`{books, changelog}`），运行期增删改只动副本，不污染 `data/assets/` 原始世界包。
  - `changelog` 逐条记录严格可逆变更（含条目级 `add`/`delete`/`update` 与书本级 `create_book`/`delete_book` + `bookId` + `seq` 锚，回溯按 `changelog` 反向回滚）。
  - 前端「世界」页提供多世界书新建/切换/重命名/删除与书内条目 `order` 编辑、上下移及拖拽重排。
- **角色标签动态维护**：角色固定携带标签（出身/职业等），**GM 可在游戏中授予/摘除标签**（转职、获得知识、状态变化），属于 GM 转写职责的一部分。
