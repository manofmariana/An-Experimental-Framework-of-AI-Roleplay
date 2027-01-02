# 时间与调度：连续时间轴 DES

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§4.1–4.9`）｜参考：[GLOSSARY.md](../GLOSSARY.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · [变量与数值规则](./vars-and-rules.md) · [TAG 与行动能力](./tags-and-abilities.md) · **时间与调度** · [真相与运行时](./truth-and-runtime.md) · [前端架构](./frontend.md)
>
> 本文档对应原 `DESIGN.md` 的 **§4（§4.1–§4.9）**，描述连续时间轴离散事件调度（DES）、同步组派生、行动周期与先攻、标记与邀请频道、防脱同步、玩家同构、突发事件（Incident）及角色/主控死亡生命周期的现行设计。

---

## 1. 时钟与计时器（原 §4.1）

- **连续时间与绝对分钟真相**（硬性要求，不做时间量子化）：
  - 世界时间落盘唯一系统末端 = `world.time.clock`（非负安全整数分钟，`0 <= clock <= Number.MAX_SAFE_INTEGER` ≈ 171 亿年，仅程序写）。
  - 推进时钟经 `WorldStore.setClock` 只写 `world.time.clock`，保留其外壳 `tags` 与 `world.time` 下作者兄弟分叉；内核不硬编码简化公历或 `periods`。
  - 每次 `setClock` 先级联 `world` 根（重算 `world.time.*` 扩展分叉与 `world.calendars[]`），再将整棵 `world.time` 动态只读投影（`projectionOnly`）给角色根的 `time.*` 并级联依赖它的角色根。
- **可配置 `span` 单位换算与声明式多历法 `world.calendars[]`**：
  - GM 裁决包输出相对时长 `span = {y?, m?, d?, h?, min?}`，经 `spanToMinutes(span, timeUnits)` 折算并写入 `timer = clock + ...`（`minutesToText` 复用同一单位表）。
  - `vars-template.json` 支持可选顶层 `timeUnits` 覆盖默认地球参考表（`y=518400`（360 天）/ `m=43200`（30 天）/ `d=1440` / `h=60` / `min=1`）。
  - 作者可在世界根声明 `world.calendars[]`（标准约定元素 `{ name, T: { name, text }[], format?, period? }`，每个末端均支持可无损 JSON 往返的实例级独立 `formula` 与内容侧 TAG，天然支持负年份、多星历与 TAG 认知隔离）。
  - 无后端专用 `clock` 组装源：提示词占位符（如 `baitan` 的 `{{time}}`）直接读取变量路径 `{world.calendars[*].format}` 走标准变量 TAG 过滤；前端状态栏直接读取 `world.calendars[]` / `world.time.clock` 并按 `status.denied` 隔离可见历法，多可见历法时提供轻量历法选择菜单。
- **`timer` 是角色变量**（到期时刻，绝对分钟标量），只能由 GM 裁决派生：GM 输出时长 `span`，程序锚定当前世界时钟折算 `timer = clock + toMinutes(span)`，钳制 `span ≥ 0`（`{min:0}` = 立即到期）。角色决策不含 `span`。**行动耗时概念不存在**——时长是唯一时间跨度设置单元（[adr/0001](../adr/0001-timer-sole-time-span-unit.md)）。
- **调度 = 投影**：扫描全体角色 `timer` 取最近到期者激活，时钟跳转到该到期时刻——时间轴无独立存储；组、行动顺序、游标、`phase` 全部从角色变量 + `archive seq` 序列派生，回溯零特例。
- **时钟模型**：时钟只在弹出最近 `timer` 时跳转——组运行期间（无论多少行动周期）时钟冻结在当前到期时刻，无“对话期间世界暂停”特例。

---

## 2. 同步组（派生状态）（原 §4.2）

**组不是实体、不持有任何变量——它是程序从角色变量派生的状态。**

- **Group 变量 = `{组编号, 组位置}`**：`组编号=0` = 单人组（恒有值），`[1,n)` = 多人组编号；**组位置总绑定先攻最高者的 CID**（= 其 `location`；领头者变更则重绑，同值取最小 CID）。
- **成组 = `timer` 一致 + `location` 一致（自动）**；邀请可跨地点并入（见 [§5](#5-邀请与频道原-45)）。**GM 不设组，只设各角色的 `location`/`timer`**——组划分表面自动、实际由 GM 决定（划分判据都是 GM 写的）。
- **入组劣后**：角色入组时自身位置 ≠ 组位置 → 先攻 `-1`（远程参与的代价）。
- **单活跃组不变量**：
  - 任意时刻只有一个组在前台行动（DES 串行弹出）。
  - 同一到期时刻弹出多组 → 逐组串行（按组内最高先攻值降序，同值比该成员 CID 升序），每组跑至 GM 结算为止（GM 给出的时长必非 0，成员推入未来后本组自然让位）。
  - 后台判定纯按 `timer`——前台组成员结构上不可被联系。
- **组 id 指派并保稳**：成员集精确匹配 → 保留原 id；纯增员/纯减员 → 继承原 id（分裂取最大子集，并列取最小 CID）；合组 = 人少并入人多。不由 `hash(location+timer)` 派生——连续轮每圈重设 `timer` 都会换 id，连续场景判定即垮。
- **`location` 沿途容器**：系统末端仅 `location.name`，`name` 是 GM 裁决时赋予的自由文本（以世界包为参考、提示词管理），同地判定按 `name`；作者可在 `location` 下自由扩展 `level` / `region` / 坐标等字段——若声明 `location.level` 则供突发事件错位度 `D` 使用（见 [§8](#8-突发事件incident原-48)），未声明时突发错位度按 `D = 0` 中性基线计算（纯时长驱动）。
- **感知隔离**：按同步组执行——密室私谈、分头行动在结构上成立；跨地点私密性归未来的顶层 TAG 过滤（见 [ROADMAP.md](../ROADMAP.md)）。

---

## 3. 行动周期与先攻（原 §4.3）

- **行动周期** = 连续场景内所有成员各行动一次，纯回合制；后行动者经 `#当前场景` 注入先行动者言行。
- **先攻（`initiative`）= `d20 + reaction`**：
  - 代码侧确定性投掷，**总值同值即“同时”**——同值者同批激活、互不注入（同时性的迷雾）；意图冲突由 GM 对抗检定叙述。
  - 结果写入角色变量，结构为 **`{先攻值, 组编号}`**——组编号变化即重置（归 `0` 除外：保留旧值供重新入组复用）。
  - 入组时组编号对上 → 复用，否则单独补投插入既有顺序（补投不波及全组）。`reaction` 是可成长变量，开场全员同值。
- **行动顺序表**：
  - 顺序 = 派生（`initiative` 变量现排，只有前台组用）。
  - **已行动位 = 角色 `acted` 变量**（快照落盘、随 `changes` 落账可回溯）。
  - **周期计数 `X` = 世界变量**（完成 `+1`、GM 激活清零、达 `N` 周期末强制 GM）。
  - `acted` 变化有且仅有四种：
    1. 行动后 → 已行动；
    2. 全组已行动 → 全员重置、`X+1`；
    3. 组结算进后台 → 全员重置、`X` 归 `0`；
    4. 组减员至单人 → 幸存者重置、`X` 归 `0`（新独奏节奏起点）。
- **周期补完**：前台组不变 ⇒ 已行动状态不变、未行动者继续直至全员行动完（中途 GM 不动已行动位，无特例）；人少并入人多的组变动发生在补完之后。

---

## 4. 无判定轮与标记（原 §4.4）

**无判定是周期的默认形态，GM 激活是例外。** 一个行动周期内无人立 GM 请求标记，整个周期即无判定——角色照常输出台词与行为（二者有其一即可），GM 不激活。

- **GM 激活两种触发**：
  1. **标记触发**——周期内有人立 GM 请求标记（或联系标记，见 [§5](#5-邀请与频道原-45)）→ **立即激活**（不等周期末——判定不能等，否则其他角色会基于未裁决状态继续行动；但**同先攻批必须全员行动完才激活**，批内同时性不被裁决撕裂）；
  2. **硬保险**——距上次 GM 激活满 `N` 个行动周期（`N` = `settings.json` 的 `gmIntervalCycles`，设置页可编辑）→ 周期末激活；**前台仅 1 人时阈值恒为 1**（单人连续行动不成立，每动必结算）。玩家输入计入周期计数。
- **标记（Marker）**：`DecisionPackage` 的可选 `markers` 数组，每条 `{type, ...params}`：
  - `gm_request` / `leave`（二者互斥）；
  - `contact{tool, targets[], mode?, publicCids?}`（`tool` = 角色树 `tools` 中的工具名，目标须在该工具的 `list` 内；`mode`/`publicCids` 只控制邀请者一侧）；
  - `wake{target}`；
  - `confirm{mode?, publicCids?}`（只控制被邀请者一侧，被唤醒时忽略）；
  - `action{action, targetIds[]}`（每步至多一个且只能与 `gm_request` 共存）。
  - 可选 `ui_markers?: string[]` 写入该步 `workingset` 条目的 `ui_markers` 系统末端，供 `triggers.json` 声明式开启 `immediate` 或 `persistent` 界面事件（不作为封闭标记枚举）。
  - 程序只读结构化字段、不做行内文本解析。标记本身即抛、不直入工作集——解析后只有即时程序作用；**注入镜像 = 程序在消费点生成的系统通知条目**（`gm_request`/`leave`/`contact`；`confirm` 是应答本身、`wake` 是即时调度作用，二者均不生成），随工作集清算消亡（条目结构/挂载见 `DESIGN.md` §6.1，取舍见 [adr/0013](../adr/0013-marker-notice-entries.md)）。
- **离开标记（`leave`）**：
  - 只对**频道持有者**可用（普通同地点组不输出 `leave`，离组只由 GM 结算；非持有者输出 `leave` = 整步拒绝）。
  - 程序先清自身频道（`principal` 清同频道全体 holder 的 `channel`/`role`/`methods`，其他 holder 不动 `group`/`timer`），再按本地/异地处理自己：
    - 本地（含 `group=0` 单人）：组归 `0` 后立即重派生（同地同 `timer` 回原组，`timer`/`appearance`/`acted` 不变）；
    - 异地：组归 `0` + `timer` 置 `null` + 在场位置 `false`（冻结到当前前台组 GM）。
  - 离场不触发 GM，结算推迟到下一次 GM 激活；频道生命周期由 `leave` / 拒绝 / 同地清理 pass 管。
- **唤醒标记（`wake`）**：把**同地点、后台（`timer === null` 或 `timer > clock`）、无频道、不在行动者当前组**的角色叫醒进入接受/拒绝。程序当场把目标 `timer` 置当前时钟（立即到期、进入应答激活），**不改变 `group`、不分配频道、不触发 GM、不生成通知**；目标按邀请应答流程处理（见 [§5](#5-邀请与频道原-45)），接受并入行动者组、拒绝恢复唤醒前 `timer` 与 `group`。
- **软保险**（防无判定轮无止境）：提示词层的退出期望管理。

---

## 5. 邀请与频道（原 §4.5）

**邀请 = 两类（`kind`）共用角色根系统容器 `pending_invitation` 与调度纯函数 `selectPendingInvitation`**：`contact`（远程联系，分配频道）与 `wake`（同地唤醒，不碰频道）。

- **落盘结构**：每个受邀者自身落盘 `characters.{cid}.pending_invitation`：
  `{ kind, contact_seq, inviter, tool, mode, public_cids, pre_wake_timer, armed }`（空态 `kind = null`，全走 `VarChange` 可完全倒序回溯）。
  - `contact` 登记时 `armed = false`、GM 步置 `armed = true`；
  - `wake` 创建即 `armed = true` 并记录 `pre_wake_timer`；
  - 应答提交（接受或拒绝）时置空。
  - 调度器 `selectPendingInvitation` 直接扫描已 `armed` 的角色，按 `contact_seq` 升序、同 `contact_seq` 目标先攻降序选出 `PendingInvitationView`。
- **联系邀请（`contact`）**：
  - 由**联系标记**发起（工具 = 角色树 `tools` 中的 `name`，如电话/视频/远程开门…… + 对象列表）。
  - **目标至少含一个异组角色**（异组 = `location` 不同，或 `location` 相同但 `timer > 0`）；目标只能是**后台角色**（前台组成员结构上不可被联系）。
  - **每个目标须在邀请者该工具的 `list` 内、与邀请者工具 `methods` 至少有一个 A/V 交集**（目标多工具取交集最大者，平手按工具名升序；全局交集 = 频道 `methods`）。
  - **同组目标默认同意**、无需应答激活，单纯赋予频道变量；异组目标按常规顺序应答。
- **延迟生效**（防时钟抢跑）：联系标记**触发 GM 立即结算**（标记本身不进任何注入；其通知条目进工作集、GM 恒见），邀请在**邀请者所在组下一次回到前台时**才激活异组受邀者（`timer` 置当前时钟、立即到期弹出应答）；若其他组 `timer` 更早，他们先行动。
- **唤醒邀请（`wake`）**：由 `wake` 标记发起；目标须同地、后台、无频道、不在行动者当前组。标记生效即 `armed`，不触发 GM；下一次派生直接把目标弹出应答（不要求行动者仍在前台——目标已因 `timer=clock` 进入待答）。投影的 `wake` 过滤用唤醒前 `timer` 判后台（当前 `timer` 已被唤醒改为 `clock`）。
- **应答语义（拒绝 / 接受）**：
  - **拒绝**（输出理由、不立确认标记）→ 不调用 GM。
    - `contact`：`timer` **自动还原**为被邀请前的值，失去频道变量；
    - `wake`：`timer` 还原为唤醒前值（`preWakeTimer`），`group` 不变、不碰频道（目标回后台）。
  - **接受**（确认标记 + 首轮回复）→ `timer` 归当前时钟（立即到期）直到 GM 重设，并入发起者所在组（位置 ≠ 组位置 → 先攻 `-1`），**首轮回复计入本周期已行动**；`contact` 保留频道，`wake` 从不分配频道。
- **频道变量（`channel`）**：
  - 联系标记生效即分配给邀请者与全部对象（同一 id），同时写入 `channel_role = principal` 与 `channel_methods`（邀请者工具与各目标选中工具的全局 A/V 交集，固定顺序去重、空交集 = 拒绝整步）；拒绝者失去（`role`/`methods` 一并清空）；退组自动清除。
  - **职责三合一**：
    1. **防重入**：频道持有者不进任何联系人列表注入，持有者自身也看不到名单——占位符整体置空；
    2. **生命周期**：任意两个持有者 `location` 不同 → 跨场景存在；全同地 → 全清，仍非组位置的持有者离场等结算；
    3. **频道 TAG**：编号 = `channel` 开放类别实例，字段 A 言行条目挂 `频道@2` 只对同频道可见；手段 TAG A/V 由 `has_tag` 的 `union { sys: "channel" }` 从动公式随 `channel` 非空一并派生给**频道持有者**（退频道自动移出），同地非持有者不获得。
- **`public`/`private` 扩员（`contact`/`confirm` 各自独立）**：
  - `contact` 的 `mode`/`publicCids` 只决定**邀请者一侧**，`confirm` 的 `mode`/`publicCids` 只决定**被邀请者一侧**；缺省 `private`，互不要求一致。
  - `private` 只保留 `principal`；`public` 在确认时扩员：
    - **邀请者侧**：取邀请者当前组、同地、同时钟、无频道的成员，只写 `channel`/`role=guest`/`methods`（`group`/`timer`/`appearance`/`acted` 不动）；
    - **被邀请者侧**：先按邀请前 `timer` 取被邀请者原组同地同时钟成员，随被邀请者并入邀请者组（`group`/`timer=clock`/`appearance=true`/`acted=false`/先攻补投），再写频道字段。
  - `publicCids` 缺省该侧全员；显式给出时必须是该侧合格子集，否则整步拒绝。
  - `guest` 不生成额外通知，接受/拒绝/`leave` 与 `principal` 共用同一套规则；`principal` 离开清同频道全体 `channel`/`role`/`methods`。
- **回归原组不需要专门机制**：远程成员 `location` 未变，GM 依其行为（如挂断电话）把 `timer` 对齐回原组到期时刻，同地同时自动成组即回归（组 id 保稳延续原组身份）。

---

## 6. 防时间脱同步（原 §4.6）

1. **交互强制对齐**：A 对 B 说话的那一刻，B 的时钟快进到交互时刻。时间偏斜只允许存在于互不感知的区间——而互不感知时偏斜本不可观测，无害。
2. **事件即同步点**：广域可感知事件落地时，感知半径内所有角色被同时唤醒——同步由事件天然完成，无需任何宣告。
3. **感知过滤**：事件可见性 = 引擎对 `{events[*].content}` 逐末端按读者有效 TAG 集求值（落盘池 ∪ 自身 `cid`，[adr/0002](../adr/0002-perception-known-by-only.md)；投影全量供给）；绝对时间只在真相层，提示词中的时间/地点经占位符注入。

---

## 7. 玩家同构（原 §4.7）

- **主控是时间轴上的一等实体**：与其他角色变量结构完全一致，行动同样由 GM 订立 `timer`；绝大多数玩家行动是瞬时的，世界体验上“等玩家”。
- **玩家输入格式与 NPC 输出统一**：输入框三块（台词/行动/内心（含意图））+ 标记按钮 + `relations` 记录按钮，前端组装为与 NPC 同构的 `DecisionPackage`；流区卡片与 NPC 决策卡片同构渲染；玩家轮与 NPC 轮同样可编辑（编辑对象 = 组装的决策包 JSON）。
- **暂停选项**：自动继续 / 每轮暂停 / GM 前暂停 / GM 后暂停 / 正文后暂停——前两项各自与其他互斥，后三项自由组合；服务端按会话持有，前端 `localStorage` 持久化。

---

## 8. 突发事件（Incident）（原 §4.8）

**目的 = 激活长期休眠的组**——让角色不长期待在与自身 `level` 数量级错位过大的位置。

- **命中评估**：每次常规 GM 步结束后的标准动作（`narrativity ≠ skip` 召唤正文时等正文步结束后），`incident` 步后不评估。对全体 `timer` 在未来的组（单人组同算；本次裁决 `durations` 覆盖的组整组跳过）按组算单次命中概率，多组命中只激活 `p` 最高者。
- **公式**（结构参考如下；**公式结构与参数唯一出处均为世界包 `incident.json`**，逐世界观可调——求值器 = `src/shared/formula.ts`，各公式可用变量面 = `src/scheduler/incident.ts` 文件头契约；`D` 双算法已实现：`log_ratio` 在用、`absolute_diff` 备用留档，配置选择）：

  ```text
  D      = κ·ln((L_loc+c)/(L̄+c))        错位度（log_ratio；L̄ = 组内 level 几何平均；level 无上限）
  f(D)   = (base+amp·tanh²((D−shift)/densityScale)) · (floor+(1−floor)·σ((D−shift)/compressScale))
  g(T)   = σ(a·ln T分钟 − b)             T = timer − clock（剩余休眠分钟）
  p_命中 = f(D)·g(T)                     单次评估概率；实际打断率 = 1−(1−p)^评估次数（复利）
  p_恶性 = clamp(D + malignOffset, 0, 100)
  程度   = f(D)·sevScale + sevOffset + (2d20−2) − (d20−1)
  σ(x)   = 1/(1+e^(−x))
  ```

- **良恶/程度 = 所有 GM 激活前的固定判定**（常规 GM 用被裁决组的 `D`，突发 GM 用命中组的 `D`）：现投现算、经 `fortune` 占位符机械渲染注入、重跑自然重投。
- **突发 GM**：身份 = GM（同一预设、同一全知视野），专用提示词组 = 矩阵 `gm.incident` 功能组（“同一身份 × 不同功能 = 不同提示词组”首个实例）；**slim 契约** = 事件文本 + 可选 `deltas`，独立轻校验，不复用 `durations` 覆盖校验。
- **`incident` 步**（归档 `kind="incident"`，**调度透明步**：不是裁决边界、不触发正文衔接）：`deltas` 落库 + **目标组全员 `timer` 对齐世界时钟立即到期**（可逆 `VarChange`）。`kind` 是管线语义轴、身份是模型预设轴，二者不对齐是设计（[adr/0006](../adr/0006-incident-unadjudicated-material.md)）。
- **突发内容不落 Event**：突发步将文本与目标组写入世界根 `world.incident.{text, target_cids}`（`text` 外壳挂目标全员 `cid@1`，仅目标组角色与系统全知可见，走标准 `VarChange`），通过 `{world.incident.text}` 声明式注入；GM 结算覆盖目标组时转写为真正 Event 并清空 `world.incident`。无突发正文步——`narrativity` 由后续常规结算照常决定。
- **投骰纪律与变量消费重算纪律**：
  - 命中判定归档进 `incident` 步 `result`（`roll` 快照：`D`/`T`/`p`/良恶/程度），重跑不重投；回溯过 `incident` 步 → 沉睡组原样复活（`timer` 经 `VarChange` 反向还原）。
  - `incident` 步同 GM 步语义可编辑（编辑 = 该步的一次新输出：反转旧 `effects` 后按编辑包重放——`deltas` 重落库 + 目标组 `timer` 重新对齐时钟；`target`/`roll` 命中快照是投骰凭据不随编辑改变；被停止的突发步无快照不可编辑，回溯即重评重投）。
  - **变量消费重算纪律**：凡消费变量的运算，变量被步外修改后必须支持按新变量重算——命中评估的自变量是地点 `level`/角色 `level`/`timer`，执行钩子又只随步运行触发，因此**编辑常规 GM 步或正文步、回溯落点为结算轮终点（`skip` GM 步/正文步）、直编变量，三者一律重挂命中评估**，下次续跑/玩家输入前重投（召唤正文的 GM 步不挂——正文步会重跑或已成为 `current`，由正文钩子负责）。
  - **挂起期间派生相位是盲的**（投骰不进派生层，`await_player` 可能是假相位）：`pipelineInfo` 出 `pending_incident` 标志，前端据此屏蔽输入、显示「继续」引导结算。
- **旅途接近相遇（`encounter_tick`）与平和唤醒（`peacefulWake`）**：
  - **`encounter_tick`**：`deriveNext` 在比较 `statusDue` 与 `selectFront` 时一并纳入 `snapshot.nextEncounter`；当 `nextEncounter.time` 最早时优先派发 `encounter_tick`（`phaseOf` 归入 `await_status`）。`stepEncounterTick` 推进时钟、执行旅途插值与到期 `fixed_time` 状态结算，将相遇双方中断于相遇坐标、共享 `locationName` 并对齐 `timer = clock`，随后经 `rederiveGroups` 合并编组与求值触发器。
  - **`peacefulWake`**：当常规突发未命中且 `mapsRegistry.travel.peacefulWake` 开启时，对存在在途成员且 `travel.peacefulWakeCount < maxWakesPerTrip` 的沉睡组按配置概率投骰，命中则执行非恶性旅途唤醒步（归档 `kind="incident"`、`peaceful: true`、无恶性/程度判定，递增 `peacefulWakeCount`）。
- **`immediate` 界面事件独占子阶段（`ui_event`）**：
  - 调度器新增 `PendingImmediateUiEvent` 与纯函数 `selectImmediateUiEvent`（确定性排序：仅存活角色 → 玩家优先 → `initiative` 降序 → `targetCid` 升序 → `id` 升序），产出 `NextCommand.type = "ui_event"`，对应 `DerivedPhase` 新增 `"await_ui_event_player" | "await_ui_event_npc"`。
  - 插入优先级：紧跟 `prose`（Branch 1）之后，先于 `encounter_tick` / `status_tick` / `selectFront`（Branch 2）执行——保证例如“击杀获得经验达标”等触发结果在攻击步提交并完成正文衔接后、下一名角色行动前立即进入独占界面事件。
  - 玩家侧阻塞普通行动输入并由前端自动弹出独占事件窗；NPC 侧由 `executeNpcUiEventFlow` 驱动多轮预览生成与校验落盘，完成后自动返回常规调度。

---

## 9. 角色与主控死亡生命周期（原 §4.9）

- **与休眠解耦的框架生命状态**：
  - 角色根系统必备布尔字段 `alive`（`presence: required`, `write: free`，默认 `true`），与 `timer = null`（后台休眠）严格分离。
  - 框架不写死 HP 字段名：GM `deltas`、动作效果或状态直编均可写入 `alive = false`（致死）或 `alive = true`（复活），全程走标准 `VarChange` 支持倒序回溯。
- **确定性死亡清理（`reconcileDeadCharacters`）**：
  - 任意写路径（GM 裁决、动作执行、突发步、状态直编）将角色置为 `alive = false` 后，同事务幂等清零其 `timer = null`、`group = 0`、`appearance = false`、`acted = false`、`action_used = false`、`pending_invitation = null` 与频道字段（若死者是频道 `principal`，同步解散同频道全部成员），并清理其他角色指向该死者的未应答邀请。
  - 尸体、物品、变量、历史事件与既有 `workingset` 完整保留。
  - GM 裁决同包 `durations` 与突发 `timer` 对齐均跳过已死亡角色。
- **调度与交互硬边界**：
  - `nextDue` / `selectFront` / `reconcileGroups` / `selectPendingInvitation` / `expectedGmDurationCids` 全部排除 `alive === false` 角色（死者恒归 `group = 0`，永不被弹出）。
  - **主控死亡态（`player_dead` 与旁观推进）**：若主控已死但仍有存活 NPC 持有 `timer !== null`，调度器继续推进存活 NPC（`pipeline.playerAlive = false`，旁观模式）；若所有存活角色均无 `timer` 且全部玩家角色均为 `alive === false`，`deriveNext` 返回终态命令 `player_dead`（`phase = "player_dead"`，不落 `deadlock` 强制死人行动），`runPipeline` 停等且 `handlePlayerInput` 拒绝主控决策输入。
  - **禁止唤醒/联系死者与动作目标生死校验**：`actorProjection` 剔除死亡候选（自身死亡时收敛全部交互），`resolveContact` / `resolveWakeTarget` / `planActorDecision` 硬拒绝；动作定义支持可选键 `target_alive?: "alive" | "dead" | "any"`（缺省 `"alive"`），前后端同步按三态校验/过滤目标候选。
- **前端呈现与出口**：
  - 游玩页主控阵亡时展示死亡横幅与 `.play-dead-bar` 出口条（提供「回溯到上一步」「继续旁观（仅存活 NPC 仍可推进时）」「返回会话列表」）。
  - 状态栏名片与详卡对死亡角色渲染 `.is-dead` 弱化态与「已死亡」微标（拟真模式 `alive` 被 `denied` 时不泄露真相）。
