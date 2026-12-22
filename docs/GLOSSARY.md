# Ofair 领域词汇表

术语定义与冲突消解的唯一口径。机制细节以 `DESIGN.md` 为准；未实现的规划见 `ROADMAP.md`。

## Language

**Event（事件）**:
真相层唯一记录单元，由 GM 裁决写入；`@CID` 占位，渲染时身份替换。**元素 = {id, t, seq, kind, location?, content} 全字段末端外壳**（{value, tags, formula?}，四大内容根同构——时间和地点同样是可挂 tags 的调取对象；实际挂哪些字段归 GM 输出契约）。可见性挂载落在 content 末端——GM 为实际感知者挂 cid 类 TAG（level 1，谁实际感知挂谁），空数组 = 程序补全本轮全部行动者的 cid 类 TAG 一级；感知过滤 = 引擎按读者有效 TAG 集逐末端求值（adr/0002），无地点成分、无其他通道。t 存结构化 clock 值，自然语言时间头在注入/显示时按 world.time 的 periods 时段表机械渲染。**GM 每轮产出的事件数 = 其计划划分的新组数**：普通周期 = 1 个；组分裂/重组时各新组各一个事件。裁决包字段：`events[{text,tags,location?}]` / `narrativity` / `deltas` / `durations`，且**先写事件、后定 durations 与地点 deltas**——叙事推理自然约束变量分配。写作纪律（提示词协议层，不做程序强校验）：**摘要制**——不完整转述台词、对内容与情节做意义性总结；禁人称代词；保言行顺序、只记已发生；条目记录事实而非视角、禁止重合。
_Avoid_: 记忆条目、聊天记录；"摘要"（提示词层框架叫法，非领域术语）

**World Clock（世界时钟）**:
世界时间落盘唯一系统末端 = `world.time.clock`（非负安全整数分钟，`0 <= clock <= Number.MAX_SAFE_INTEGER`，仅程序写；`setClock` 只写 `world.time.clock` 并保留外壳 tags 与 `world.time` 下作者分叉，写后先级联 `world` 根再动态只读投影整棵 `world.time` 给角色根 `time.*`）。内核不再硬编码简化公历或 `periods`；作者通过 `world.calendars[]`（元素 `{name, T:[{name, text}], format?, period?}`，各末端支持实例级从动公式与内容侧 TAG）声明一套或多套历法（支持负年份与多星历），提示词占位符与前端状态栏均直接读取变量路径并复用标准 TAG 过滤（无后端专用 `clock` 组装源），多可见历法时前端提供切换菜单；GM `span` 与剩余时长换算表默认地球 360 天年（`y=518400, m=43200, d=1440, h=60, min=1`），可在 `vars-template.json` 顶层 `timeUnits` 覆盖。
_Avoid_: 回合数、轮次时间、硬编码公历锚

**Timer（到期时刻）**:
**角色变量**——绝对分钟标量（世界纪元起算），调度 = 扫描全体角色取最小到期时刻；`null` = 无计时器（调度永不弹出，等待 GM 结算）。GM 是唯一定立者，但 **GM 不直接写 timer**——GM 只输出时长（Span），程序在 GM 步锚定当前世界时钟一次性折算 `timer = clock + toMinutes(span)`；**系统内部不流通相对值**。注入/显示层把标量机械渲染为自然语言时间，LLM 不见标量。跨轮对齐由注入解决：GM 提示词含派生快照"各角色剩余时间"（占位符注入，投影层计算）。"组计时器统一" = GM 给出的组时长被程序逐成员折算应用，故必然统一；组本身不持有计时器。
_Avoid_: 倒计时、剩余时间（注入层派生渲染，非变量）；"GM 设定 timer"（GM 给的是时长，到期时刻由程序折算）

**Span（时长）**:
相对时间量 `{y?,m?,d?,h?,min?}`，**只存在于 GM 裁决包契约与提示词中**（`durations: [{cid, span}]`）；角色决策包不含 span。钳制 ≥ 0（`{min:0}` = 立即到期）。采用相对时长而非绝对时刻的原因：GM 看到的是渲染后的自然语言时间，写绝对时刻只能瞎猜，相对时长结构性避免负值/算错。
_Avoid_: duration、偏移量、倒计时

**Character（角色）**:
主控角色（isPlayer=true，缺省 C0）与 NPC 的统称；所有角色状态完全同构 = 一棵角色树（`characters.{cid}`），系统末端路径与作者变量同根，末端 = `{value, tags, formula?}` 外壳；无 `vars` 层、无 `systemTags` 键（TAG 只在末端外壳）。系统末端路径契约：`cid`（= manifest.id，仅程序写）、`name/reaction/omniscience`（自由）、`level{current,upgraded}`（自由；upgraded 是机制水位）、`bonus`（自由账本，开局 0）、`location{name}`（自由；沿途容器可由作者自由扩展 `level`/`region`/坐标等）、`initiative{value,group}`（自由，两末端可 null）、`relations{cid,name?,impression?}[]`（自由，元素按 cid 匹配，元素内可自由扩展如 `favor`）、`long_term_memory`（自由）、`tools`（自由；结构化数组，元素 = `{name, methods, list}`——name 工具名全数组唯一、methods = A/V 子集且非空无重复、list = 可达 CID 集合，元素内可自由扩展）、`acted/action_used/group/channel/channel_role/channel_methods/timer/appearance`（仅程序；channel/timer 可 null，channel_role = principal/guest/null，channel_methods = A/V 子集）、`attachtags`/`tags`（作者模板保留名；attachtags = 固有 TAG 纯名集合、tags = union 从动池）；`gender`/`age`/`personality`/`location.level` 均为作者可选扩展字段（由世界包按需在 `vars-template.json` 中声明）。存在性分两层：**系统必备（必须存在，框架静态契约层）** vs **必须启用 / 可选启用（作者实例约束层，`required: true` 仅约束实例是否启用）**。角色决策包：`inner` 必填（内心活动与意图），`action` 与 `dialogue` 至少其一，关系实际变化时追加 `relations`，调度指令追加 `markers`（`contact` = `{tool, targets, mode?, publicCids?}`，tool = 角色树 tools 中的工具名、目标须在该工具 list 内，mode/publicCids 只控制邀请者一侧；`confirm` = `{mode?, publicCids?}`，只控制被邀请者一侧，缺省 private），`visibility` 声明可见域（A = 只对同频道 / B = 只对同地；缺省 = B，A 无频道时按 B；条目级 TAG 挂载由程序按焊死映射派生，见 Working Set 词条）；角色决策不含时长，Span 仅供 GM 裁决包 `durations` 字段。

**isPlayer**:
角色变量，标记该角色当前由玩家操控；`await_player` 一律按 isPlayer 判定，不硬编码 CID——为切换扮演对象、多人操控角色预留。

**Secondary Unit（次级单位）**:
正式角色变量树的严格真子集，用于低成本承载杂兵、野怪、召唤物或复数小队等非主角级实体。仅保留必要调度、位置、生命态及作者显式标记为次级子集的声明字段，可省略等级、关系、记忆与联络工具等重型结构；复数单位共用单一实体与单次决策激活，以单位数量与集群效能倍率表达规模。可经晋升补齐重型字段平滑升级为正式角色，既有子集状态完整保留。
_Avoid_: 简化 NPC、假角色、杂兵文本

**Swarm Scale（群体衰减）**:
用于将复数次级单位的数量映射为集群效能倍率的非负缩放规则（缺省恒 1），支持离散查表（可配置末项封顶或线性外推）与以数量为唯一变量的确定性公式。单位减员或调整数量时同步重算倍率，防止复数线性叠加破坏数值平衡。
_Avoid_: 群体加成、人数倍率硬乘

**Char Creator GM（创角 GM）**:
面向运行期建角与升格的受控 GM 功能角色，负责按结构化指令创建次级单位、创建正式角色，或为次级单位补齐正式角色所需字段并执行晋升。
_Avoid_: 自由捏人、文本口述刷怪

**Character Level（角色等级）**:
角色必备变量容器 `{current, upgraded}`——`current` 是当前等级（number，无上限，取决于世界观设计；事实字段，可经 delta 写）；`upgraded` 是"已处理升级事件的等级"水位（机制唯一写，开局 = current；一次升级事件全部处理完后才推进到 current）。与地点等级（Location Level）的错位（对数比，见 Incident）是突发事件命中评估与良恶/程度判定的自变量。与 TAG 的挂载等级（TAG Level，1-7）无关，是两条独立轴。**升级入口只看等级差**：`current > upgraded` 时 tags 池 union 的 `upgradable` 项把系统 TAG `upgrade` 并入池（门控升级语法段与面板入口），与 bonus 余额无关——余额不为零但等级已处理完不可进入升级。
_Avoid_: 裸"等级"——三义词必须区分：角色等级 / 地点等级 / 挂载等级

**Experience（经验）**:
作者变量（世界包模板声明，路径由进度配置的 `expPath` 指向），非框架字段；GM 经普通 deltas 授予。数值是**当前等级内已积累的经验**（每级从 0 起，不是累计总经验）：写 exp 时（GM delta；新档装配算一次种子）按曲线逐级结算溢出——`exp -= 升下一级所需`、等级 +1、余数结转，可一次升多级并触发事件式发点；直编等级/经验不结算。无进度配置 = 经验不被消费。
_Avoid_: 把经验当系统字段；把经验当等级；把经验当累计总经验（旧口径）

**Bonus（可分配点数）**:
角色系统字段（number，已发未花，开局 0），**唯一点数账本**。只在 `level.current` 被程序写入且增加时发放：`credit = floor(newLevel − max(oldLevel, upgraded)) × pointsPerLevel`，`credit > 0` 才累加；升级标记结算时从 bonus 扣除花费。不在 manifest 中，状态直编不自动发点。1 点的增量由加点目标表的 `mode` 决定（缺 `allocate` = 无目标，见 DESIGN §3.6）。**bonus 不是升级入口条件**（入口只看 `current > upgraded`，加点额度才受 bonus 约束）：`bonus > 0` 时 tags 池 union 的 `has_bonus` 项把系统 TAG `bonus` 并入池，只门控余额播报段。
_Avoid_: 经验（经验是作者变量，见 Experience）；属性点（点数是预算，属性增量由加点目标表换算）；把 bonus 当从动值（它是存储账本）

**Allocation Target（加点目标）**:
`progression.json` 的 `allocate.targets` 条目 `{id, path, label?, mode, gate?}`：`id` 是升级标记与面板的寻址键，`path` = `characters.{cid}.<路径>` 绝对路径（可落在任意 number 末端，从动变量不可作目标；`id` 与 `path` 均表内唯一）。缺 `allocate` = 无目标（升级只发点不加点）。结算与面板见 `DESIGN.md` §3.6。
_Avoid_: 把 target 当路径（target 是 id）；把可加点范围硬编码为 stats/origin

**Allocation Mode（加点模式）**:
每个目标按点的换算：`fixed` = 1 点固定加 `value`；`dice` = 1 点掷一次 `expr`，增量 = 各次总和。同一个升级步内骰子只掷一次（预览副本算出、live 复用）。见 `DESIGN.md` §3.6。

**Allocation Gate（加点门控）**:
`gate = {tags?, minLevel?}`（AND）：`tags` 所列每个名称都出现在角色 `tags` 池里（池 = 模板 union 的从动结果，来源由 union 项决定：自身 attachtags / 指定子树 / 系统项；技能、物品、装备的 attachtags 只有被 union 纳入才算）；`minLevel` 要求当前等级达到门槛。锁定目标面板置灰，带该目标的升级标记整步拒绝。见 `DESIGN.md` §3.6。

**Numeric Shape（数值形态：资源型/成长型）**:
作者按用途声明的数值形态——资源型 = `origin`（加点落位）/`max`（从动）/`current`（运行值）；不可加成长型 = `origin`（开局值）/`current`（从动）；可加成长型 = `origin`（原始值）/`theory`（从动）/`real`（加点落位与生效值）。框架不校验形状，加点只落 `origin` 或 `real`，GM 直调只应写 `current`。见 `DESIGN.md` §3.6。

**Location（地点）**:
结构化变量 `{name, level}`——name 是 GM 裁决时经 deltas 写入的自由文本（`characters.{cid}.location` 整体 `=` 替换，name 非空、level 非负；以世界包为参考、提示词管理），level 是地点等级（Location Level）。同步组的"同地"判定按 name；写入后 tags 池随 location 重算。
_Avoid_: 纯自由文本地点

**Initiative（先攻）**:
周期内行动排序的确定性投掷：d20 + reaction，总值同值即"同时"（同时行动者互不注入）；代码侧执行，不经 LLM。**结果写入角色变量，结构为 {先攻值， 组编号}**——组编号变化时重置（**变为 0 除外**：离场归单人组保留旧值，重新入组时组编号对上即复用，不重投）；入组时已存值的组编号与当前组一致 → 复用，不一致/为空 → 该成员单独补投插入既有顺序（补投不波及全组）。
_Avoid_: 速度、敏捷判定

**Reaction（反应属性）**:
角色变量，先攻修正值（d20 + reaction）；**可成长**（随角色经历变化），开场全员取同一值。

**Sync Group（同步组）**:
**派生状态，不是变量拥有者**——角色的 **Group 变量 = {组编号， 组位置}**（`组编号=0` = 单人组，恒有值）。**成组 = timer 一致 + location 一致（自动）**；邀请可跨地点并入（见 Invitation）。**组位置总绑定先攻最高者的 CID**（= 其 location；领头者变更则重绑）；**角色入组时自身位置 ≠ 组位置 → 先攻 -1**（远程参与的劣后）。临时概念，随变量变化生灭。**单活跃组不变量**：任意时刻只有一个组在前台行动（DES 串行弹出）；前台组成员结构上不可被联系（联系标记目标只能是后台角色，**后台判定纯按 timer**）。**同一到期时刻弹出多组 → 逐组串行**：按组内最高先攻值降序，同值比该成员 CID 升序；每组跑至 GM 结算为止（**GM 契约：时长必非 0**，成员推入未来后本组自然让位，下一组同刻开跑，不存在"跑多久换组"问题）。后台角色远程入组后，GM 依其行为（如挂断电话）把到期时刻对齐回原组，同地同时自动成组即自然回归原组（组 id 保稳延续原组身份）——回归不需要专门机制。**注入标注**：位置 ≠ 组位置的成员在注入中显式标注（远程参与），对齐计时器靠提示词约束 + 近期事件注入。组 id **指派并保稳**：成员集精确匹配 → 保留原 id；**纯减员 → 剩余成员继承原 id**（分裂则最大子集继承，并列取最小 CID）；**纯增员 → 也继承原 id**（已有成员先攻不变；新成员单独补投插入既有顺序，重新入组者复用已存先攻值）；**合组 = 人少并入人多**。全新组合 → 未用过的新 id。不能由 hash 派生——连续轮每圈重设 timer 都会换 id，连续场景判定即垮。
_Avoid_: 队伍、场景组；"组持有 location/计时器"（组位置绑定成员 CID，组不持有变量）；"在场组"、"对话组"、"在场/不在场同步组"（旧名）

**Invitation（邀请）**:
拉人入组的唯一通道，**两类（kind）共用一个应答投影与接受/拒绝分支**：`contact`（联系邀请，分配频道）与 `wake`（唤醒邀请，不碰频道）。`PendingInvitationView` 携带 kind；`InvitationProjection` 对 contact 在 GM 步 armed、对 wake 创建即 armed。下面为 `contact` 规则，`wake` 见 Wake 词条。由**联系标记**发起（工具 = 角色树 `tools` 中的 name——电话/视频/远程开门……——与对象列表）。contact 可带 mode/publicCids（只控制邀请者一侧的扩员），被邀请者的 confirm 可带 mode/publicCids（只控制自己一侧），两者独立、缺省 private；public 扩员见 Public/Private 与 Guest 词条。**目标规则：至少含一个异组角色**（异组 = location 不同，或 location 相同但 timer>0 的角色）；每个目标须在邀请者该工具的 list 内，且与邀请者工具 methods 至少有一个 A/V 交集（目标多工具取交集最大者、平手按工具名升序；全局交集 = 频道 methods，空交集拒绝整步）；**同组目标默认同意**——无组变动、无应答激活，单纯赋予频道变量；目标只能是**后台角色**（前台活跃组成员结构上不可被联系，后台判定纯按 timer）。**生效条件**：邀请标记生效时邀请者必在前台（其组 timer 到期）。**延迟生效**（防止时钟抢跑——立刻归零受邀者 timer 会抢在其旧组行动之前）：联系标记**触发 GM 立即结算**（GM 与受邀者都看不到邀请标记），邀请**与邀请者的 timer 同步生效**（邀请者组下一次弹出时落实），并算作**原周期的补完进程**：异组角色按**原有先攻按序**应答 →（若前台组未变）其他未完行动者补完 → **接受者进组并补投先攻** → 新组获得完整周期；若邀请者组曾进后台：回前台时行动顺序表重置（全员未行动），受邀者应答后直接进组、插入对应先攻位置并标**已行动**（无视先攻次序的优先行动）。**拒绝**（附理由）→ timer **自动还原**为被邀请前的值，不调用 GM，失去频道变量（全体持有者因此同地 → 频道自动清除），**拒绝回复不计入已行动**（随后台重置自动恢复行动权）。**接受**（确认标记 + 首轮回复）→ timer 归当前时钟（立即到期）直到 GM 重设，位置 ≠ 组位置 → 先攻 -1，**首轮回复计入被补完的旧周期已行动**。**感知过滤不在组层做**：组内注入全透传（被拒邀请者的拒绝理由同样组内可见）；跨地点私密性归 TAG 过滤系统（在场性见 Appearance 词条）。
_Avoid_: 对话组、远程组（旧名）；AV 标签位

**Wake（唤醒）**:
邀请的第二类（`wake` 标记 `{target}`）：把**同地点、后台（timer === null 或 timer > clock）、无频道、不在行动者当前组**的角色叫醒进入接受/拒绝。程序当场把目标 `timer` 置当前时钟（立即到期、进入应答激活），**不改变 group、不分配频道、不触发 GM、不生成通知**；目标由邀请投影直接弹出应答（不要求行动者仍在前台）。**接受**（确认标记 + 首轮回复）复用邀请确认分支：并入行动者组、timer=clock、appearance=true、acted=true，频道保持 null。**拒绝**：恢复 `preWakeTimer`（唤醒前 timer，由投影记录）、group 不变、不调用频道清理、不碰 channel；目标回后台。wake 标记与邀请 kind 均为可选，schema_version = 34。

**Public/Private（扩员模式）**:
contact/confirm 各自的可选字段：private（缺省）只保留 principal；public 在确认时扩员，把该侧同组、同地、同时钟、无频道的成员设为 **Guest**。`publicCids` 可选，缺省该侧全员；显式给出时必须是该侧合格子集，否则整步拒绝。邀请者侧 guest 只写频道字段、不动 group/timer；被邀请者侧 guest 随被邀请者并入邀请者组（timer=clock、appearance=true、acted=false、先攻补投）。两侧独立，不要求 mode 一致。

**Guest（频道 guest）**:
`channel_role = guest` 的频道持有者——由 public 扩员产生，与 principal 共用同一 channel/methods；不生成额外交互通知，接受/拒绝/leave 与 principal 共用频道规则（guest 挂断只清自己；principal 离开清同频道全体）。

**Channel（频道）**:
角色变量（number|null），跨地点联系的"通话中"标识；配套程序字段 `channel_role`（principal/guest/null）与 `channel_methods`（本次频道可用的 A/V 子集）。principal = 联系发起者/被邀请者，guest = public 扩员加入的同组本地成员。**联系标记生效即分配**给邀请者与全部对象（同一频道 id；role = principal、methods = 全局交集）；**拒绝者失去**（role/methods 一并清空）；**退组自动清除**。承担三个职责：①**防重入**——频道持有者不出现在任何联系人列表注入中（通话中/邀请建立中不可再被邀请，pending 与已建立统一处理），且**频道持有者/待答邀请者本身也看不到联系人列表**（占位符整体置空——角色必须从剧情与 relations 中对号 CID）；②**生命周期**——只要有任意两个持有者 location 不同，跨场景视为存在；**全部持有者 location 相同 → 频道变量全部清除**，仍非组位置的持有者直接离场（组归 0）等待下一次 GM 结算；③**频道 TAG**——频道编号同时是 channel 开放类别的 TAG 实例（持有者有效 TAG 集含其编号；字段 A 言行条目挂 `频道@2` = 只对同频道可见），通讯手段 TAG（A/V 纯名）由程序按 `channel_methods` 临时挂载给**频道持有者**（同地非持有者不获得；组装时并入读者有效 TAG 集、不常驻变量，防 TAG 池膨胀）。
_Avoid_: 通话状态、房间号

**No-Adjudication Round（无判定轮）**:
周期的**默认形态**——一个行动周期内无人立 GM 请求标记，整个周期即无判定：角色照常输出台词与行为，工作集累积，GM 不激活。行为与台词有其一即可。**GM 激活两种触发**：①**标记触发**——周期内有人立 GM 请求**或联系**标记 → **立即激活**（不等周期末——开门类判定不能等，否则其他角色会基于未裁决状态继续行动；联系标记触发 GM 是为延迟生效的邀请结算到期时刻，见 Invitation；**同先攻批次必须全员行动完才激活**，批内同时性不被裁决撕裂）；②**硬保险**——距上次 GM 激活满 N 个行动周期（可编辑数值）→ 周期末激活；**前台仅 1 人时阈值恒为 1**（单人连续行动不成立，每动必结算）。**立即激活（中途 GM）的时长覆盖契约 = 精确覆盖全体同步组成员 + 刚从同步组离开的成员**（程序强校验：缺少/越界/重复即拒绝重试）。覆盖未行动成员恰恰是周期补完的前提——**周期序列与 timer 无关，是组自身的状态**，acted 变化有且仅有四种：①行动后 → 已行动；②全组已行动 → 全员重置未行动、X+1；③组结算后进后台 → 全员重置未行动、X 归 0；④组减员至单人 → 幸存者重置未行动、X 归 0（减员至单人 = 新独奏节奏起点，避免双人期累积的 X 被单人阈值溯及既往）。未行动成员保持未行动，时长一致则组状态不变、周期不乱；恰恰是 GM 漏给时长才会让他们的到期时刻与已行动者错开、被编入别组、打乱周期。组存续规则：timer 同步 → 组编号存续，行动顺序由 {先攻值，组编号} 派生（同值批内按 CID 升序）。软保险 = 提示词层的退出期望管理。
_Avoid_: 对话轮（旧名）；普通轮

**Marker（标记）**:
角色/玩家输出中的结构化指令位，**DecisionPackage 的可选 `markers` 数组**（每条 `{type, ...params}`：`gm_request` / `leave`（二者互斥）/ `contact{tool, targets[], mode?, publicCids?}`（tool = 角色树 tools 中的工具名，目标须在该工具 list 内；mode/publicCids 只控制邀请者一侧） / `wake{target}`（同地、后台、无频道、不在自身当前组，至多一个）/ `confirm{mode?, publicCids?}`（只控制被邀请者一侧，被唤醒时忽略）/ `action{action: 动作名, targetIds[]}`；action 每步至多一个且只能与 gm_request 共存），程序只读结构化字段、不做行内文本解析；提示词按结构化格式教学。标记本身即抛、不直入工作集——解析后只有即时程序作用（调度/组别/timer 变更、动作结算）；**注入镜像 = 程序在消费点为 gm_request/leave/contact 生成的系统通知条目**（confirm 是应答本身、wake 是即时调度作用，二者均不生成；action 由动作结算层另生成，见 Action 词条；条目结构/挂载/生命周期见 Working Set 词条，取舍见 adr/0013）。标记种类：
- **GM 请求标记**：请求 GM 裁决；**与离开标记二选一**。同先攻批全员行动完后 GM 立即激活（见 No-Adjudication Round）。
- **离开标记**：只对**频道持有者**可用（普通同地点组不输出 leave，非持有者输出 = 整步拒绝）。程序先清自身频道（principal 清同频道全体 holder 的 channel/role/methods，其他 holder 不动 group/timer），再按本地/异地处理自己：本地（含 group=0 单人）组归 0 后立即重派生（回原组，timer/appearance/acted 不变）；异地组归 0 + timer=null + appearance=false（冻结到当前前台组 GM）。**不触发 GM**，结算推迟到下一次 GM 激活；离场者的过去言行继续注入原组直到 GM 清算。
- **唤醒标记**：把同地、后台、无频道、不在自身当前组的角色叫醒进入接受/拒绝；目标 timer 置当前时钟，**不改变 group、不分配频道、不触发 GM、不生成通知**，接受/拒绝复用邀请应答分支（见 Wake 词条）。
- **联系标记**：发起跨地点邀请（工具 + 对象列表；工具取自角色树 tools），机制见 Invitation。
- **确认标记**：被邀请/被唤醒者接受（+ 首轮回复）；拒绝则输出理由、不立此标记（contact 的 timer 与频道还原、wake 的 timer 还原且 group 不变）。
- **动作标记**：使用一个机械动作（`{action: 动作名, targetIds[]}`；作用域 = 公共可见 ∪ 自己的私有，私有优先）；每步至多一个，只能与 GM 请求共存；目标形态由定义的 `group` 布尔决定（false 恰好 1 / true ≥1）；在该角色/玩家同一步内结算，不单独成步（见 Action / Action Catalog）。
_Avoid_: 指令、命令、工具调用

**GM**:
全知裁决者 activation 身份：重裁决、次要 NPC 代演、世界反应、为行动者订立时长（Span）与 location、逐事件挂可见性 TAG（cid 类挂载）、narrativity 包级权重；**克制红线**——不替主要角色行动/感受/思考，引导靠环境旁白与 NPC。同一身份可携带**多提示词组**（常规裁决 / 突发变体——"同一身份 × 不同功能 = 不同提示词组"）。每次激活前固定投良恶/程度判定（机械投骰、占位符注入，重跑自然重投）。
_Avoid_: 主持人、旁白、DM

**Action Cycle（行动周期）**:
连续场景内**所有成员各行动一次**的计数单位；硬保险"GM 强制间隔"以行动周期计（N 个行动周期后强制激活 GM）。与"轮"（单次激活 seq）区分。**周期补完**：前台组不变 ⇒ 已行动/未行动状态不变，未行动者继续行动，直到原周期成员全部行动完，再进入下一周期或被并入新组——保证一个组只要不进入后台就一定能进行完整的周期活动（人少并入人多的组变动发生在补完之后；中途 GM 后未并组、组仍前台 → 未行动者继续，同属补完）。进度管理见 Action Order Table。
_Avoid_: 圈、回合

**Action Order Table（行动顺序表）**:
顺序 = **派生**（只有前台组用得到）← 角色 initiative 变量（{先攻值，组编号}）现排；**已行动位 = 角色 acted 变量**（快照落盘，随 changes 落账、回溯可逆——程序在角色行动后置位，周期完成/后台重置时清零；不做 archive 回扫——恢复时无需判断步骤在不在本周期内）。成员增减兼容：接受者应答即程序置其已行动位（后台回归时 = 无视先攻次序的优先行动，插入对应先攻位置）；离开者从当前成员集移除，完成判定只看当前成员。**周期计数 X = sys 根程序计数键**（`sys.cycles_since_gm`，经 `sys.*` VarChange 通道落账）：周期完成 +1，任何 GM 激活后清零；X 达阈值 N → 周期末 GM。中途 GM 的补完自动成立（不动已行动位，无特例）。GM/正文步不参与调度语义。
_Avoid_: 轮游标、pipeline 快照、组级先攻排序存储、archive 回扫定行动状态

**Continuous Scene（连续场景）**:
同一个同步组（同一组编号存续期间）的全部轮次。正文归档记录该轮的 `participants` 与行动时的 `scenes[CID]`；角色正文滑窗只取包含自身且归档场景 id 与当前相同的最近 N 段，GM 只取与本轮行动者连续的正文，正文 activation 保持全量近期正文。
_Avoid_: 按全局最近正文注入

**Working Set（工作集）**:
当前轮未裁决的角色言行与通知暂存区，直接落盘于各角色根的系统结构化数组 `characters.{cid}.workingset[]`（`write: program`，全走 `VarChange`，回溯自动可逆）；GM 裁决转写为 Event 后清空（`narrativity = skip` 在 GM 步清空，`narrativity ≠ skip` 留至正文步渲染 `current_speech` 后在正文步清空）。元素结构 `workingset_item = { seq, dialogue?, action?, inner?, leave?, contact?, gm_request?, action_notice? }`，仅写入非空末端外壳：`seq` 剥离角色根 `cid@1` 供跨角色 `sortBy: characters[*].workingset[*].seq` 升序融合；`dialogue` / `action` 直接在末端外壳写入感知与域级 TAG（字段 A 挂频道@2 + `channel_methods@3`，字段 B/缺省挂地点@2）；`inner` 无额外基础 TAG 天然继承角色根 `cid@1`（属主与系统全知可见，世界包可按需附加读心 TAG）；四类通知末端写入机械文案与对应 TAG。角色读视图由 `activationContexts.ts` 对 `workingset` 跳过后台 `fappear@19` 并对同非零组同先攻他人执行言行批隔离（保留通知）。
_Avoid_: 暂存消息、上下文、独立 `pipeline.working_set` 旁路

**Directive（指令 / 上帝指令 / 写作指令）**:
玩家的元层直接指令（输入模式的上帝/写作两通道），落盘于世界根系统容器 `world.directives.{god, writing}`（`write: program`，外壳常挂 `{系统全知, 20 级}` 形成绝对第四面墙，全走 `VarChange`）；WS `directive` 命令写入（受理窗口 = 有活跃会话且 LLM 不在途）。模板经落盘路径 `{world.directives.god}`（仅 GM 模板）与 `{world.directives.writing}`（仅正文模板，`identity: false`、`skipIfEmpty: true`）声明式读取。生命周期 = **当轮一次性**：GM 步清空 `god`（`narrativity = skip` 连清 `writing`），正文步提交清空 `writing`。取舍见 adr/0015。
_Avoid_: 命令、工具调用、系统提示

**Prose（正文）**:
小说视图渲染器的产出；GM 事件经字段提取、提示词组装后注入（"何时何地，哪些人做了什么"），一次 GM 包（N 事件）渲染一次（narrativity 包级控制，skip 则无正文）。注入中 GM 事件**之前**还有：本轮各角色的台词+内心（inner 含意图，随内心一并作为正文情绪参考）。渲染范围 = 全量事件（不按玩家视角过滤）。存储原文带**指称占位符**（见下条）。
_Avoid_: 输出、回复

**Reference Placeholder（指称占位符）**:
正文存储原文中指称演员表角色的占位语法 `[[称呼|@CID]]`——称呼 = 当时为人所知的名字/外号/特征称谓，@CID 绑身份；被引号包裹的直接引语豁免，照写原文。渲染看读者：玩家显示 → 称呼；角色注入 → 按读者 relations（name → impression → 保留 @CID）；GM 注入 → 称呼（@CID）；正文 activation 的上一轮正文注入保持原文（格式学习通道）。与 Event 的 @CID + 身份替换同一"存储用 CID、渲染看读者"体系（adr/0003）。
_Avoid_: 正文裸名直存、正文裸 @CID 直存

**Incident（突发事件）**:
概率触发的休眠组激活机制（机制与公式见 `DESIGN.md` §4.8，参数唯一出处 = 世界包 `incident.json`，取舍见 adr/0006）：每次常规 GM 步（及其正文步）结束后评估——按组以**剩余休眠时长**（Timer − World Clock）与**错位度 D**（location 与组几何平均 level 的对数比）算命中概率，多组命中只激活概率最高者；命中即触发 Incident GM 生成突发内容，目标组全员 **Timer** 对齐 **World Clock** 立即到期。**不是 Event**——内容经 GM 结算转写后才进事件库。
_Avoid_: 随机事件、遭遇

**Incident GM（突发 GM）**:
**GM** 身份的功能变体：同一 preset、同一全知视野，专用提示词组 = 矩阵 `gm.incident` 功能组，slim 契约（突发内容文本 + 可选 deltas；不复用 durations 覆盖校验）；产出归档为 `incident` 步 kind（调度透明步）——kind 是管线语义轴、身份是模型预设轴，二者不对齐是设计（adr/0006）。
_Avoid_: 把突发当独立 activation（`gm.incident` 是 GM 的功能组）、独立突发身份

**Incident Content（突发内容）**:
Incident GM 的产出：**非 Event 的描述文本 + 可选变量变更（deltas）**——未裁决素材（地位同 **Working Set**），存于 incident 步 result；经派生注入目标组角色的 #当前场景 开头与常规 GM 的 ##当前场景 开头；GM 结算覆盖该组时由 GM 转写为 **Event**，注入自动消解。
_Avoid_: 突发事件记录、突发 Event

**TAG（逻辑标签）**:
一切可注入内容可见性的唯一判定通货，采用双侧解耦与四象限正负对称模型。**内容侧**（`tag_content_list` / `tag_list`）挂载 `{name, level}`（等级范围 `1–20`：同级 = `∨`、跨级 = `∧`，空组无约束、无 TAG = 恒通过；`1..P` 为可配置感知层，默认 `P=1`；`P+1..15` 为普通认知层；`16–19` 为叙事全知与世界级秘密储备；`20` 为系统全知强制独占层，严禁任何双侧 TAG 写入且恒不可被 `detags` 剥离）：正向为 `tags`，负向移除为 `detags`；角色根、世界根、容器、数组元素、字典条目、末端及 `vars-tags.json`（含 `array`/`map` 的 `element.children`）均支持隐藏内容侧 `tags`/`detags`，读取期自顶向下合并并剥离。**对象侧**（`tag_object_list`，兼容 `string_list`，纯名称集合，无等级）：正向为 `attachtags`，负向为 `removetags`，角色有效持有池统一正名为 **`has_tag`**（`= (⋃ attachtags ∪ sys) \ (⋃ removetags)`，不再占用 `tags`）；GM 经 `<任意路径>.tags` / `.detags` 与 `attachtags` / `removetags` 写入，程序侧拒绝 20 级写入并在 `generic` 通道静默清洗无效/冗余条目。双全知分层 = **叙事全知**（`omniscience` 权重 `0..19`）+ **系统全知**（`系统全知` 独占 20 级，兼容别名 `强制全知`）。过滤返回 `{status, content, matched}`；进度双门控系统 TAG `upgrade` / `bonus` 挂于 `P+1` 级。判定代数见 adr/0007。
_Avoid_: 扁平文本标签各自解释（已废止）；对象侧占用 `tags` 键名；把 1–7 级旧上限或按知识品类拆频段当现行规则

**角色感知（TAG 挂载范式）**:
让世界角色互见「谁在场」的声明式范式（baitan 为首个用例），代码侧零焊死挂载：任意自由 TAG 名免登记使用（例如「角色感知」）；角色持有 = 各角色 manifest `attachtags` 纯名（人类挂载，程序不分发）；内容侧 = vars-tags 附加文件瞄准 characters 根 `cid` 系统末端（如 `{角色感知@1, cid 类@2}`——cid 类按属主分发；根级 `{cid 类@1}` 兜底条目级联在先，同名去重后 cid 末端实际挂载 = {自身 cid@1, 角色感知@1}，同级取或）。效果：持「角色感知」的读者全量遍历 `{characters.*.cid}` 时在场者皆放行，matched 区分自己（[cid, 角色感知]，开放类别命中归一化）/他人（[角色感知]），占位符分支据此给自我标注；name/location 末端附加 `{cid 类@1}` 保持只见自身（cast 保护）；后台角色由 `fappear@19` 虚拟挂载自然剔除。

**全知权重（Omniscience Weight / 叙事全知与系统全知）**:
角色恒定系统字段 `omniscience`（**叙事全知权重**，值域 `0–19`，默认 `0`；不进白名单写通道，改动走 WebUI 直编），`0` = 常规角色；权重 `N` 虚拟覆盖每一级 `≤ N` 的非空 TAG 组（`matched` 记号 `全知`），永不触及 `20` 级。**系统全知（`系统全知`，兼容别名 `强制全知`）**强制独占 `20` 级、仅 GM / 正文渲染 / 状态栏全知视图持有（权重 `19` + 持 `系统全知` = 全 `1–20` 级可见，且 20 级不可被 `detags` 剥离）。**全知打破** = 对权重 `N`（`0..18`）的角色隐瞒只需内容挂 `N+1` 级 TAG；系统全知永不可被打破（不存在 21 级）。世界包角色定义给初值，GM 创建热角色时可设，之后恒定（改动走 WebUI 直编）。
_Avoid_: 权重 20（不存在，20 级由系统全知独占）；把"全知"当普通 TAG 挂给角色

**Appearance（在场位）**:
角色系统布尔变量 `appearance`（默认 false；结构编辑只展示不可改），程序维护、全部走 writeRaw 白名单通道随 changes 落账（回溯可逆）：**组弹出前台 → 成员置 true**（轮首 setup 段）；**结算进后台 → 置 false**（GM 裁决 durations 覆盖者）；**入组置 true**（远程 confirm / wake 接受按组籍）；**离组置 false**（leave 标记、频道清理 pass 的离场处理）；新会话初始前台组在 init 提交时置位。消费 = characters 根在场性过滤：对 `appearance=false` 角色的全部末端虚拟挂载 `{fappear, 6 级}`（不落盘、不污染 TAG 池、等级代码焊死；fappear = system 注册条目）——权重 6 全知（GM/正文）虚拟全知覆盖六级组恒见，权重 1-5 全知 NPC 不见后台，权重 0 常规角色不见后台，**对象侧持 fappear 纯名 = 感知后台 escape hatch**；**自豁免**：属主 = 读者的子树不挂载（自己的变量自己恒见——邀请应答时受邀者仍在后台，是后台读者的唯一场景）。characters 根不做任何专门抓取（一切读者全量遍历），cast/group_members/contacts 等组装源有自己的归属判断、不受影响。
_Avoid_: 把在场性当抓取层归属判断（已翻案）；fappear 落盘挂载

**末端（Terminal）**:
可注入内容的统一模型：四大内容根（events/lores/characters/world）同构——事件元素（{id, t, seq, kind, location?, content}）与 lore 条目（{id, content, order?, enabled?}）的**每个字段都是末端外壳**，变量树末端 = **末端类型的实例**——末端类型 = 复合结构类型（对象/记录）且所有直接属性均为原始类型（number/string/boolean/number_list/string_list/tag_list，不再拥有子属性）的类型；判定静态（只看模板声明，与实例形态无关——"叶子对象"是派生事实，不是定义）。`{value, tags, formula?}` 外壳是唯一末端类型（**逻辑末端，不是数据结构的叶子**：外壳自身是对象，`value` 与 `tags` 并列，运行时附加 TAG 就是写这个外壳的 `tags`；框架语义以整个外壳为一个末端）：模板不存在裸原始属性（`name: string` 是 `name: 外壳(string)` 的简写），故 types 结构别名与内联元素结构的直接属性必为复合（外壳或结构化数组）、其实例 = 容器对象或数组元素对象。tags = tag_list 原子值，其 {name, level} 值元素不是树节点（递归在定义上不存在）。结构化数组（`{array: 元素声明}`）不是末端：实例 = 元素对象数组，元素身份 = 数字下标（实例键不存在），tags 只落在元素内末端上——数组节点与元素对象自身没有挂载位，指向它们的附加条目扇出到其下全部末端。键值映射（`{map: {type|children, keys?}}`）同样不是末端：实例 = 动态键 → 元素对象的普通对象，键名是实例侧事实（`keys` 给出时封闭），路径按键名 `.键名` 访问、只读遍历层 `[*]` 与数组下标严格对偶；动态键下的元素共享同一元素结构，元素内从动公式按每个动态键各自求值。**只有末端携带 TAG、只有末端可被路径调用**：路径必须解析到末端实例（裸路径默认取 value，`.tags` 字段选择子原子返回 TAG 列表，路径不得穿越末端）；过滤逐末端求值，求值对象 = 末端实例的 tags 属性。
_Avoid_: 按实际数据形态判定可否挂 TAG（含"叶子对象"式实例判定）；把 tag_list 值元素当树节点

**TAG 协议常量与开放类别**:
TAG 为自由开放词表（任何非空字符串天然可用，无需预登记）。代码常量唯一出处 `src/tags/registry.ts`：封闭开放类别 `TAG_CATEGORIES = ["cid", "channel", "location"]`（命中归一化为类别名记号；写值校验仅在提供 `cidInstances` 时校验 CID 形态名 `/^C\d+$/` 是否命中现存角色集合，`generic` 静默清洗、`admin`/`program` 严格报错）与内置程序化 TAG 常量 `SYSTEM_TAG_NAMES`（经 `GET /api/framework` 下发供前端 datalist 建议，不限制自由输入）。

**Variable Tree（变量树）**:
全部变量的统一模型（存储已落地为单树）：容器 / 目录 / 数组 / 末端四类节点，末端 = `{value, tags, formula?}` 外壳。四个内容根：`characters` = **目录**（键 = CID → 角色树）、`world` = 单实例树、`events` = 内容数组、`lores` = 多世界书映射（键 = bookId → 条目数组；与变量共用节点模型与路径，不做写入口与公式）；`sys` 是独立的存档元数据根，不进变量树。末端身份由 **Variable Template** 静态声明；只有末端携带 TAG、可被路径调用。末端三属性（正交）：**存在性**（可缺 / 必须有）、**修改权**（自由 / 仅程序）、**从动**（有 formula）。目录段用键、数组段用 `[n]`、遍历用 `[*]`（目录 = 每个键、数组 = 每个下标）；写路径拒 `[*]`。框架字段声明由代码持有（`SYSTEM_CHAR_CHILDREN`/`SYSTEM_WORLD_CHILDREN`）并并入声明树，作者模板同名 = 拒装；完整字段表见生成式 `docs/VARIABLES.md`。所有变量写入经单一入口（见 Write Access）；从动由整根级联维护（见 Derived Variable）。
_Avoid_: `vars` 子树（已废除）；把系统字段当第二份存储

**Variable Template（变量模板）**:
末端身份的唯一出处：世界包 `vars-template.json`（装配时读取，缺文件拒装；档内副本 = sys.json 的 varsTemplate），{world, character, types} 三棵声明树（types = 纯结构别名注册表：每类型只能 `{children}`，引用必须可解析且无环，只作数组元素结构复用），character 声明树全体角色共享、个体差异在实例侧。配套的 TAG 附加文件（`vars-tags.json` / sys.json 的 varsTags）与其同构（数组节点 = `{tags, array}` 整型挂载）：节点级条目向下级联到每个末端（根节点自身也可挂条目 = 级联到该根全部末端），按模板末端位置解析再映射到实例，cid 类 TAG 按实例属主分发（每角色仅自身 CID 一个；「每角色全部末端挂自身 CID」= character 根挂一条 {category:"cid"} 条目）。结构编辑与实例写值解耦：无声明的实例路径 = 校验拒绝，有声明无实例 = 取不到数的定义空行为。
_Avoid_: 按实例实际形态推断结构

**分类数组（Category Array）**:
`category: true` 的结构化数组，数组名即分类名；元素结构的根必须直接声明 string 末端 `category`，成员值须严格等于数组名（整数组、元素级、末端级写入都强制，后两者经祖先数组预校验）。同一根（world 整体、单个 character 模板整体）内同名分类数组 = 歧义拒装，不同根允许同名并按根各自解析；分类数组不得嵌套在数组元素结构内（无法按分类定位唯一数组）。注册表由变量模板装配期收集，供按分类插入定位。
_Avoid_: 槽位（框架不认任何槽位名）；把分类数组的 category 与效果分类（Effect Category）混为一谈；同一 item 既作分类数组成员又参与效果扫描时复用成员 category 作效果分类（应改用 group 常量或另设字段）

**数组容量（Array Capacity）**:
数组声明的 `maxItems`（正整数，缺省 = 无上限）：装配/续档/直编/写入都强制实例长度不超容量（整数组、元素级、末端级写入统一经祖先数组预校验），超 = 拒绝并报路径与长度。容量只限制长度，不改变数组的存储语义。
_Avoid_: 把容量当槽位类型；只在前端校验容量

**Ability（行动能力）**:
与入向感知 TAG 严格对称的**出向行动能力体系**（`src/vars/abilities.ts`）：世界包可选 `abilities.json`（档内 `sys.abilitiesRegistry`，缺文件 = 空注册表，零影响旧包）登记能力集合与各输出通道（`dialogue` / `action` / `inner` / `contact` / `wake` / `leave` / `confirm` / `gm_request` / `upgrade`）的 `required_abilities`。变量模板支持一等值类型 `ability_list` 与角色根对称双池（`attachabilities` 正向赋予、`removeabilities` 负向剥夺、`has_abilities = (⋃ attachabilities) \ (⋃ removeabilities \ ⋃ ban)` 从动池，永不手改从动结果）；动作定义支持可选 `required_abilities`。注入侧在统一角色参考面（`actorProjection.abilities`）执行「公共动作先 TAG 过滤再能力纯与过滤、私有动作走能力纯与过滤、输出通道逐项门控」，驱动玩家前端输入区置灰与 NPC 组装源 `available_outputs`；返回侧在 `validateDecisionAbilities` 与 `executeActionMarker` 执行同源硬校验（NPC 违规触发结构化纠错重试；沉默+定身允许仅提交 `inner`，三通道全禁允许空决策 `{}`）。
_Avoid_: 用冲突的禁用 Trigger 或手改从动池模拟沉默/禁魔/定身；仅在提示词/前端隐藏而不做返回侧硬校验

**溢出策略（Overflow Policy）**:
`maxItems` 必配的 `overflow`，按「是否强制纳入或拒绝新元素 × 淘汰对象是否可手动选择」双轴定义 5 种策略：`force-oldest`（强制插入·淘汰最旧）、`reject`（禁止插入）、`ask-oldest`（可选插入·淘汰最旧）、`force-choose`（强制插入·自选淘汰，前后端均硬禁 `skip`）、`ask-choose`（可选插入·自选淘汰，可 `skip`）。只在按分类插入时消费，所有插入分支统一淘汰目标后追加队列末尾；规范化只拒绝超容量，不做淘汰。
_Avoid_: 把溢出策略当通用插入行为；在 normalize 里淘汰元素

**按分类插入（Insert by Category）**:
`insertByCategory`（truth 层）：按 `item.category` 找该根注册的同名分类数组，校验 `item` 成员资格与容量后组装整数组，经 `writeVars` 的 `=` 落账。未知分类 = 本 API 拒绝并列出既有分类，落普通库存由调用方决定；分类数组缺失 = 从空数组起插。动作/UI 接线在后续阶段。
_Avoid_: 绕过单一写入口直接改数组；为普通数组另开通用插入 API

**Presence（存在性）**:
末端/容器/数组/键值映射/目录的独立属性：`可缺`（实例可以没有，缺 = 无）或 `必须有`（装配、续档、直编后必须存在，缺失拒绝并报路径）。作者变量默认 `可缺`，模板可声明 `required: true`；框架字段按策略表（可缺/必须有）。存在性只约束存在，不约束值与写权；`initiative` 容器必须有、两末端可 null。

**Write Access（修改权）**:
末端的独立属性：`自由`（generic = GM deltas/动作/加点、program、admin = 直编都可写）或 `仅程序`（只有 program 通道可写；generic 与直编拒绝）。**权限 = 注入 + 仅程序**：GM 能写什么由作者在提示词/占位符里暴露的路径决定，框架不做内容审查；唯一机制闸是「仅程序」字段（`cid`、`isPlayer`、`acted`、`action_used`、`group`、`channel`、`timer`、`appearance`、`world.time`）与从动末端。三类通道：`generic` / `program` / `admin`，统一经 `writeVars` 落账。

**Variable Manual（变量手册）**:
`docs/VARIABLES.md`，由 `scripts/gen-variables-doc.ts` 从框架声明与策略表生成（`npm run gen:variables`；`--check` 防漂移）。内容 = 四类节点、末端三属性、框架字段表（路径/存在性/修改权/可空/从动）、作者变量与 `allocate`、路径语法、三个配方、装配期报错、给 GM 的注入口径。

**Save Migration（存档迁移）**:
当前无迁移：`schema_version` 只认 34，更老/更新版本与旧平铺档一律 `version` 类拒载（提示新建会话/重启服务），不部分加载、无旧格式回退；新档首次提交即写 34。

**Content Roots（内容根 / 五根）**:
存档数据的根分类：**四大内容根** events / lores / characters / world 全部同构——末端一律 {value, tags, formula?} 外壳、容器级联、路径路由（首段即根）、逐末端 TAG 过滤共用引擎同一套实现，四大根视为广义变量；**sys = 独立第五根**（sys.json：档内结构两件套 varsTemplate/varsTags + 各注册表/配置 + 程序计数键 + pipeline + 全档唯一的 schema_version 盖章），不开放 GM deltas、不做内容过滤。archive.json 与 prompts.json 是独立文件，不在五根分类内。事件元素与 lore 条目的结构 = 系统固定结构（代码内登记供机检）；world/characters 的结构 = 变量模板声明。
_Avoid_: 把 sys 当内容根参与 TAG 过滤；把 archive/prompts 算作内容根

**Placeholder（占位符）**:
提示词动态注入的唯一通道，全声明式、**定义读者无关**：定义 = {内容源二分类, 段列}（静态文本/条目）——**程序组装类**（source 在场，封闭枚举；每个组装源暴露 content/owner 两个固定可调用末端，命名路径 `{<source>.content}` / `{<source>.owner}`）｜ **本地落盘四根**（source 缺省，路径首段即根 events/lores/characters/world，模板直接写全路由链路径如 `{events[*].content}`）。取数范围由投影层按读者供给（四根全量供给、引擎逐末端过滤；仅 prose 读者两处取数截取 = 事件滑窗与 lores 参与者触发集），同一占位符跨对象复用；存于档内副本 `prompts.json` 的 `placeholders` 键（出厂基线 = 世界包 `prompts/placeholders.json`，缺文件/校验失败拒装；Web「提示词」页编辑 = nameplate 陈列 ↔ 编辑子页面 + 模板字段「引用」级联寻路插入原子 chip（菜单顶层两大类 = 路径 / 程序；存储仍为 `{路径}` 纯文本；**source 无手选控件——保存时由全部路径调用推导**，组装类全同一 source 且不混落盘根，本地预检 + 服务端机检同口径），双模式——档内副本保存后下一轮激活生效、包基线新会话生效，整份提交过编辑期机检，失败零落盘）。落盘根遍历 = 引擎沿路由链找差异点自动归并；条目 = 放行/不放行两侧缺省注入（放行框的路径调用 = 该条目允许的调用集）+ 各侧"匹配记号集 → 模板"精确匹配分支与缺省兜底；遍历序前置/置后两选项（置后条目首位轴须一致，编辑期机检）；**条目段可携 identity:false = 关闭本段身份替换后处理**（缺省 = 做；需要直接输出 @CID/cid 原文的条目使用）。代码只保留两层非占位符逻辑：内容源投影（取数语义与派生逻辑）与身份替换后处理（events 根 string 末端经引擎过 cid 模式）；输出保留 @CID。
_Avoid_: 代码式 provider 注册表（已废除）；占位符内做身份替换；通配/有序子集分支匹配（归一化记号 + 精确匹配取代）；{_content}/{_owner} 伪路径（已弃用，命名路径取代）

**Content Source Projection（内容源投影）**:
占位符管线的第一道闸（抓取先于过滤）：RenderHost 实现，按读者限定同一内容源的取数范围（落盘四根全量供给——仅 prose 读者的事件滑窗与 lores 参与者触发集两处截取；同值批隔离后逐条目过滤的工作集；过滤统一走引擎第二道闸），附 TAG 过滤上下文（读者有效 TAG 集 = 落盘池 ∪ 程序派生（自身 cid/当前地点名/当前频道编号/持频道者的 `channel_methods` A/V 临时挂载）+ 全知权重）与身份替换后处理统一出口。characters 根每角色 = 系统分支投影（cid/name/location 等类型化字段呈标准末端）+ vars 树；world/characters 两根供给前做 vars-tags 附加的读取期合并（cid 类按属主分发、不物化进实例值）。全部取数逐调用从最新真相现算（cast 现建、lore 逐调用读档内副本），无跨调用缓存。占位符定义读者无关——读者差异全部收敛在本层。其中 `character_tools` 源仅角色读者：读该读者自身的角色树 `tools`，逐工具输出 name/methods/list（list 空 = 无可联系对象）。
_Avoid_: 按对象分注册表/取数逻辑散落在 activation

**Function Matrix（对象×功能矩阵）**:
提示词模板的组织轴：对象（activation 种类，代码枚举 = AGENT_KINDS，唯一定义在 contracts/config.ts；含第四个对象 skill）× 功能组（每对象封闭枚举 character·decision·upgrade / skill·generate / gm·adjudication·incident / prose·render，一组 = 一套提示词模板；模板键 = `{object}.{function}`，文件名 = `{object}.{function}.prompt.json`）。功能选择权在程序：模板选择点经映射表 = 单一代码常量（`truth/promptsStore.ts` 的 PROMPT_MATRIX），模型无权自选。"同一身份 × 不同功能 = 不同提示词组"（GM 常规裁决/突发、角色决策/升级为先例）。输入模式（主控/上帝/写作指令）不开功能组——指令 = 工作集内容单元（指令条目，见 Directive 词条），注入给谁 = 模板把占位符放在哪。
_Avoid_: 模型自选模板；按对象分占位符注册表

**Action（自定义动作）**:
数值规则的纯机械执行单元，经 DecisionPackage 的 `action` 标记随该角色这一步结算（不单独成步、不消耗回合、不动 acted/timer）：目标形态/可见性/计次校验 → 输入按 `{actor}`/`{target}` 读绝对真值路径 → `formulas` 求值（骰按目标逐个消费）→ effects 经 applyVarDeltas → `action_used` 置位 → 工作集通知（`notice:action:{cid}`）。定义 = 变量树的约定子树：公共 = `world.actions`、私有 = `characters.{cid}.actions`（两处同元素形状）；契约 = 严格八键 {id, name, description, group, inputs[{name, path}], formulas[], effects[{path, op: =|+=|-=, expr?}], notice}；**`group` 是唯一目标形态声明**：false 单体（目标集恰好 1）/ true 群体（目标集 ≥1）。注意：动作的 `group`（目标形态）与角色系统字段 `group`（同步组编号）同名不同义，二者无任何关系。`id` 与 `name` 在各自来源内唯一，私有名不得与公共名相同（执行者可见作用域内名字唯一；跨角色私有可同名）。装配/续档/整代提交按档内变量模板现算编译（公式闭包 + 绝对真值路径口径 + 逐角色私有与公共名冲突检查）；第 i 个公式结果 = `result{i}`，`result` 是 result1 别名；一次性公式 = 无骰且不引用 `{target}` 输入，逐目标效果可用全部输入/结果，一次性效果只能用一次性输入与一次性结果。定义随 `world.json` / `characters.json` 落账与回溯。编辑含动作的步 = 重投。标记按**动作名**指向定义，解析作用域 = 公共可见 ∪ 自己的私有（私有优先；见 **Action Catalog**）。`action_used` 与 acted 同点复位，每轮至多一个动作。WebUI：游玩页折叠动作面板把标记附加到本次发送（不单独发送命令）；定义经状态编辑器维护。
_Avoid_: 把动作当独立命令/独立步；动作与 leave/contact 等标记同现；把动作定义当独立真相文件；用 id 作标记定位键

**Action Catalog（动作目录）**:
变量树的约定子树 `world.actions`（公共）与 `characters.{cid}.actions`（私有），两处都是结构化数组：每个元素就是一份完整定义（id/name/description/group/inputs/formulas/effects/notice），目录条目与机械定义同源，不做 id 集合对拍；`group` 布尔 = 唯一目标形态声明（false 单体 / true 群体），`id`/`name` 在各自来源内唯一，私有名不得与公共名重名。执行者可见作用域 = 公共条目（元素 `id` 末端的 tags 按角色读者有效 TAG 集求值——不可见 = 看不到也不能选/不能用）∪ 自己的私有条目（恒可见、不做 TAG 求值）；不同角色的私有集合互不可见（认知隔离）。角色 activation 的公共动作目录经占位符路径 `{world.actions[*]…}` 按读者 TAG 过滤（不可见条目整条丢弃），私有目录经 `{characters[*].actions[*]…}`（cid 类 TAG 作用域 = 只见自己的）；执行期按动作名在同一作用域解析，玩家动作面板的 `GET /api/actions` 同用玩家作用域。
_Avoid_: 把目录当机械定义（公式/效果就在元素内）；在提示词里原样 dump 未过滤目录；让私有条目跨角色可见

**Skill（技能）**:
角色的技能数据，住在角色变量树 `characters.{cid}.skills`（结构化数组，元素 = `{name, describe, effects, attachtags, category?}`：describe/effects 为 string，attachtags 为 string_list 纯名集合，category 为世界包预置分类、可选，需在模板 skill 元素类型中声明为 string 末端；name 在角色内唯一）。随角色树落账与回溯；装配/续档/整代提交按档内变量模板解码并校验（有实例无声明 = 拒装）。**主动技能对应一条私有 Action 定义，按名字一一对应**（动作名 = 技能名；被动技能无动作）。生成 = 第四 activation 对象 `skill` 的 `skill.generate` 功能组（输入面板/等级/属性/可分配点数 + 全部动作参考 + 候选数 + 前几轮已选摘要），框架校验后**玩家由界面选择、NPC 由 `character.upgrade` 功能组输出选择契约**（每轮单选、可放弃）。**一次升级事件内连续 n 轮**（n = 升级处理前的 `current − upgraded`，≥0）：后续轮次的生成与选择显式携带前几轮候选与最终选择；所有轮结束后完整子对话写入该步 result（`upgrade.dialogue`），选中的技能/同名动作与加点、`upgraded = current` 在该步内**一次提交**。回滚到该步后可重开子对话、重新生成/选择或直接编辑；「应用」走 step-edit（反向该步旧技能段 → 按新对话重放 → 一次提交，不新增 seq）。见 Skill Dialogue 词条。
_Avoid_: 把技能当公共数据（技能随人 = 认知隔离）；把技能生成当确定性代码；让技能与动作名不一致；逐轮落盘

**Skill Dialogue（技能子对话）**:
一次升级事件内跨若干轮的「生成候选 → 选择」对话，**不占 seq**。数据形状 = `result.upgrade.dialogue = {cid, rounds: [{options（完整 skill/action 定义）, chosen, note?, generationRaw?, choiceRaw?}]}`：每轮候选与选择/放弃/失败原因都留档，`skills.rounds` 只是其展示摘要。**选择与写入同属升级步**：选中技能/同名动作在该步内追加，与加点、`upgraded` 及该步其它 changes 一次提交；回滚该步即整体撤销。升级步成为当前步后（回滚到该步），面板可逐轮重新生成、编辑候选、用下拉直接改写本轮选择（含放弃）、让 NPC 重新输出契约；「应用」= step-edit：反向该步原有技能/动作段 → 按新对话校验并重放 → `commitTruth` 一次提交（revision+1、不新增 seq），加点/upgraded/动作等其它 changes 原样保留。生成/选择的 LLM 调用复用 `skill.generate` / `character.upgrade`，重开时记在升级步的 seq 下（不影响流水线）。
_Avoid_: 把子对话当独立步（会占 seq、暴露半升级）；把技能写入推迟到下一步（同一升级事件横跨两个 StepChanges，回滚口径断裂）；把重生成结果直接写 live

**Skill Choice（技能选择请求/应答）**:
玩家升级时的一次界面交互：服务端在升级步内发 `skill_choice_request`（第 k/n 轮 + 候选摘要 + 前几轮摘要），前端以 `skill_choice` 命令回 `{round, choice}`（`null` = 放弃）；玩家角色的选择**不再调用 `character.upgrade`**（NPC 仍调用并输出 `{choice}` 契约）。无交互端口（CLI/headless）时回落 AI 选择。

**Schema-Driven Instance Generator（通用实例生成器 / `skill.generate`）**:
保持既有内部对象键 `skill`（`agentPresets.skill`，前端展示「通用生成」）与提示词功能键 `skill.generate` 不变、向外泛化的模板类型驱动结构化实例生成 Activation。除服务升级技能候选生成（`{"options":[...]}`）外，还可按 `GenerateOpRequest` 接收**三源注入**（目标类型及嵌套类型 Schema 摘要 `summarizeTypeSchema` + 按读者 TAG 与多世界书定向注入的当前情境/基准参考书 + 主 GM 或受控接口 `POST /api/session/generate-ops` 传入的 `spec`/`allowed_nested_types`/`with_action`/`needs_gm_on_complete`）产出结构化实例 `{"items":[{"instance","action"?,"key"?}]}`；框架在重试环内执行零副作用全量校验（嵌套类型递归 `normalizeInstance` + `validateRequiredNodes`、白名单与动作编译/重名校验）后经 `writeVars` `"program"` 通道原子落盘，与同根级联及 `rollbackToSeq` 天然对齐。
_Avoid_: 为每种自定义资产类型（物品/任务/功法等）硬编码独立 Activation 对象与专用落盘通道；跳过 `normalizeInstance` 或动作作用域校验直接写变量树

**Status Bar（状态栏）**:
人类用户视角的变量渲染层（不是提示词注入，不是真相）。服务端随 snapshot/transition 下发 `status = {playerCid, denied[]}`：**拟真模式**以 isPlayer 角色的有效 TAG 集（tags 池 ∪ 持频道者按 `channel_methods` 临时挂载的 A/V ∪ `omniscience` 权重 + 开放类别实例，与注入侧同口径）逐末端求值，失败末端的绝对路径进 `denied`；**全知模式**恒空（权重 6 + 强制全知已覆盖全部非空组）。`appearance=false` 且非玩家自身的子树挂 `{fappear,6}` 虚拟挂载；vars-tags 读取期合并；不套用 upgrade/bonus 进度门控。denied 数据照发——前端遍历实时变量树（容器 = 多级菜单、末端 = 卡片），denied 渲染为模糊条 + 点击揭示；**模糊是体验机制，不是安全边界**，服务端不做硬遮蔽。变量增删自动反映。
_Avoid_: 把模糊条当安全边界；把状态栏当提示词注入通道

**Customizable Zone（可定制区）**:
侧边状态栏 + 底部状态栏两个**逻辑区域**的可编辑半区（非坐标限制——栏内部件可覆盖全页面）：内容 = 声明式模板 `statusbar.json`（档内副本在 run 根，世界包基线可选，取舍见 adr/0024；`{zones:{side?,bottom?}}`，部件 = `{part: menu|card|progress|text, bind, condition?, repeat?, label?, text?, min?, max?}`，纯 JSON 无脚本/HTML）。`bind`/`condition` 用变量树绝对路径，`repeat` 指向数组且 `bind` 相对元素；非空模板替换该区兜底。隔离双保险 = 模板引擎无脚本能力（结构事实）+ Agent 写路径白名单（机制约束，P3 落地）。表达力扩展 = 框架内置部件库（全体世界观共享；新部件 = 框架开发）。整页美化与新交互范式 = 框架区功能开发（人类或外部 Agent）。
_Avoid_: 模板内嵌脚本/HTML；按画面坐标划区；把模板当真相写入通道

**Derived Variable（从动变量）**:
带 formula 的末端：任何通道都不接收手写值，由整根级联维护。求值作用域 = 该根投影后的整棵树——角色根 = 角色树 + 只读 `time` 注入（`{y,m,d,h,min}`，来自 `world.time`，不落盘、不可写、不在占位符路径空间）；世界根 = world 树自身。公式 binds 按合并后的声明根解析，可绑 `level.current`、`location.name`、`time.h`；`union` 的 `cid/location/channel/upgradable/has_bonus` 项从投影实例直读。**任何写入**（含程序写与 `setClock`）后按依赖图拓扑序整根重算（值变才写回并追加 VarChange），不设「程序写不触发级联」的第二语义；`setClock` 另对声明 `time.*` 依赖的角色根级联。计划 = 模板声明 formula ∪ 实例携带 formula；数组按 `*` 展开、按元素下标枚举；依赖须同根、可解析、无环；从动末端无实例时跳过重算（保持现值）。直编写入的从动值不落账，级联重算覆盖。
_Avoid_: 把从动当"只读存储"（它是计算值）；程序写绕开级联

**Scan Bind（扫描绑定）**:
公式 bind 的第二种形态 `{scan: {source[], pattern, target, base, op?}}`（第一种 = 同根模板路径）。`source` 项 = 同根 string 末端路径（支持 `键[*]` 通配）或 `{path, group?, groupBy?, groupPrefix?}`：`group` 为常量分类，`groupBy` 相对源宿主对象读取 string 分类字段（缺省/空值/`other` = **Effect Category** 的兜底 `other`），`groupPrefix` 给分类加命名空间；`pattern` = 档内 **Effects Registry** 的规则 id；`target` = 碎片里的目标名（碎片 stat 捕获组须等于它）；`base` = 同根 number 末端（运算起点）；`op` = sum（按分类合并 flat/percent 后作用到 base）/ count（合并后的有效词条数）。求值在从动级联内、随变量写入重算；`groupBy` 字段进入依赖图，分类变化触发重算。
_Avoid_: 把 scan 当独立管线或定时任务；把 target 当模板路径（它只做字符串匹配）；让 AI 生成分类策略表

**Effect Fragment（效果碎片）**:
`effects` 文本中被规则正则匹配的一段，命名捕获组 stat/op/value，可选 percent/cond。只有 stat = target、op 合法、value 为有限数的碎片计入；`+/-` = flat，`+/-` 且 percent 捕获为 `%` = percent；旧 `*f`/`/d` 自动换算为 percent（`*1.5 = +50%`、`*0.8 = -20%`、`/2 = -50%`），非正系数拒绝。cond（可选）按本公式 path 绑定求值，真则采纳、假则跳过。认不出或不匹配的文本 = 自然语言忽略；条件求值失败、除零/非正系数 = 抛错拒写（整次写入回滚）。
_Avoid_: 把整段物品描述都当效果；对未匹配文本报错；在正式语法里使用 `*`/`/`

**Effects Registry（数值规则注册表）**:
世界包 `effects.json` → 新会话拷入 `sys.json` 的 effectsRegistry（规则书随存档盖章）。`patterns` 条目 = `{regex, flags?}`，须含 stat/op/value 命名捕获组；`groups` 可选，只列例外：`{stackable?: boolean, independentMultiplier?: boolean}`（缺省 true/false），`other` 为保留兜底、禁止改写。规则唯一出处是世界包，运行期只读档内副本；含 scan 绑定的模板缺注册表即拒装。
_Avoid_: 运行期读世界包实时规则；把效果语法硬编码进代码；要求 AI 输出组注册表

**Effect Category（效果分类）**:
世界包预置的**对象标签**，不是预设的强度平衡：技能/物品/特性用对象上的 `category` 字符串，装备可用扫描源常量（`group`）或对象字段；扫描用 `groupBy` 读取宿主对象的分类字段。框架只按分类做机械叠加，不判断分类是否“平衡”；AI 只回答对象属于哪个现有分类，不新建分类、不看策略表。无分类/未知分类 = `other`，永远可叠加。**与分类数组（Category Array）的 `category` 不是同一概念**：后者是数组名注册的分类、成员由数组名强制；前者是扫描分组用的对象标签/常量，两者互不参与对方语义。
_Avoid_: 让 AI 创建/修改分类；把分类当全局强度计算；把 `other` 配置成不可叠加；把技能/物品的 category 当分类数组的成员标记

**Stacking Policy / Independent Multiplier（叠加策略 / 独立乘区）**:
分类的两个正交开关：`stackable`（true = 同组 flat/percent 求和；false = 每个桶取绝对值最大）与 `independentMultiplier`（true = 该组 percent 形成独立乘区，false = 并入普通乘区）。每个乘区求和后钳 `max(0, 1 + Σpercent/100)`；四个 -50% 清零而非 ×(-1)；flat 永远先加到 base，不参与乘区钳制。
_Avoid_: 把负百分比自动拆独立乘区；允许负乘数翻转符号；把两个开关绑成一条规则

**Describe / Effects（描述与效果文本）**:
物品类型的两段文本末端：`describe` = 给人/GM 看的描述（注入只读它，省 token）；`effects` = 给 **Scan Bind** 扫的文本（程序只读它）。两者都是普通 string 末端，扫描只依赖模板声明的路径、不依赖字段名之外的结构。示例包 baitan 的 item 按此形态。
_Avoid_: 把效果写成结构化数值字典；在 effects 里放需要注入给读者的正文

**Action Pipeline（动作多阶段管线）**:
定义在 `world.actions` 或 `characters.{cid}.actions` 中的主动确定性操作，由 1..N 个 `stages` 顺序编排。每个阶段可独立声明 `vars`、通过检定 `gate`、通过操作 `ops`（`set`/`copy`/`remove`/`apply_status`/`remove_status`/`trigger_gm`/`notice`）与失败分支 `on_fail`（默认 `stop: true` 中止后续阶段）；支持 `selectors`（过行动者 TAG 过滤的数据条目选择器）、`requires_target: false` 与 `consumes_action_slot: false`，可由角色决策标记或 GM 裁决包 `actions` 确定性调用，全部变更走标准 `VarChange`。
_Avoid_: 把动作阶段操作叫作 `effects`（与持续状态 `status_effect` 及物品扫描词条文本混名）

**Trigger（通用触发器）**:
由纯变量条件驱动的 DNF 析取范式（多分支 `∨` × 分支内条件合取 `∧`）自动联动原语，用于承接不经 GM 的确定性副作用（对象/内容侧 TAG 增删、变量赋值、条目搬运/移除、持续状态施加/移除、死亡态、唤醒 GM、推送前端 `ui_event`）。支持 0..N 个外层绑定轴与嵌套集合量词（`all`/`any`/`count_where`/`sum_where`），通过 `sys.trigger_active` 追踪上升沿触发与 `while_true` 下降沿自动撤回（全走 `VarChange` 可回溯），并内置 4 条含只读 `R` 分支的核心触发器。
_Avoid_: 独立的“禁用 Trigger”（能力剥夺统一走行动能力池与持续状态 `ban`）

**Value Route（数值流路由）**:
声明式数值写入分流原语（`value_route` 系统类型），提供 `intercept`（前置拦截）与 `overflow`（阈值溢出）两种模式，在 `generic` 写通道经 `planRoutedNumericWrites` 拆解为标准 `VarChange[]`（支持链式、防环路与 `active_when` 条件存续；遵循「存在即生效，移除即失效」，无 `enabled` 开关）。按作用域与来源分为三类：① **通用路由**（`world.routes` 字典，世界包 `world.json` 维护：不含根前缀的相对路径按当前被写角色根解析，对所有启用对应键的角色生效）；② **私有路由**（`characters.<cid>.routes` 或角色根内 `value_route` 槽位及 `statuses[].routes`，随角色或状态持有并按宿主解析相对路径）；③ **跨角色路由**（规则中显式写明 `characters.<cid>.*`、`world.*` 或持续状态 `source.*` 绝对路径，实现跨角色/跨根数值分流如伤害转移、共担或溢出充能）。
_Avoid_: 为数值路由添加 `enabled` 布尔开关或独立的全局启停表；把数值流路由当作 `admin` 直编路径的拦截器

**Coordinate Map（坐标地图）**:
世界包可选空间资产（`maps.json` + `maps/` 底图目录，新会话入档 `sys.json` v46）：以二维坐标系表达一张或多张地图（含可选 PNG/JPEG/WebP 背景底图、分级区域多边形与具体地点节点），角色侧坐标与区域字段不写死为全局系统字段，而是经 `bindings` 路径绑定（默认 `location.{map_id,x,y,region,level}`）挂载于 `location` 沿途分叉，并提供一键模板脚手架。渲染与提示词注入（`map_context`）均复用 TAG 可见性体系实现拟真迷雾与全知视图分离。
_Avoid_: 把坐标强制塞进所有轻度角色卡的系统核心字段；绕过 TAG 过滤在拟真模式泄露隐藏地点/区域/角色坐标

**Hierarchical Regions（分级区域与 `level` 继承）**:
坐标地图中以多边形（矩形统一存 4 顶点）与 `parentId` 构成的树状嵌套空间层级（禁悬空与成环），支持大区域包含子区域与具体地点。每个区域携带有限数 `level` 作为探索/裁决参考基准；坐标点命中多个区域时按 `(depth 降序, 面积升序, id 升序)` 取最内层权威区域。具体地点若未显式声明独立 `level`，则自动继承所属最内层区域的 `level`；作者侧画布与 GM `map_context` 注入均消费同一继承语义。
_Avoid_: 仅靠扁平字符串 `location.name` 手动对齐大区域层级；把父区域 `parentId` 成环或为未配置独立 `level` 的地点伪造硬编码默认等级

**Managed Image Assets（受控图片资产通道）**:
世界包与存档统一受控的图片资产体系（`src/shared/imageAsset.ts` + `worldRepository.ts`），覆盖三类受控目录：`maps/`（地图底图，上限 10 MB）、`avatars/`（角色头像，上限 2 MB）与 `icons/`（通用实体内联图标，上限 512 KB）。所有写入均执行安全文件名校验（禁止路径分隔符、`..` 与控制字符，仅限 `.png`/`.jpg`/`.jpeg`/`.webp`）及文件头魔数与扩展名双一致校验；新会话将世界包的 `avatars/` 与 `icons/` 旁路拷入存档 run 根，游玩期经 `GET /api/session/assets/:bucket/:filename` 优先读取存档副本、缺失时回退世界包。
_Avoid_: 在角色 manifest 或实体对象中存放任意文件系统路径或未校验外部 URL；将二进制图片混入 `generations/` 真相 JSON

**Roll Trace（掷骰溯源）**:
附着于统一骰子入口 `rollDice`（`src/shared/dice.ts`）的零侵入只读追踪旁路（`wrapDicePort` / `withRollContext` / `annotateRollsSince`）。在步骤执行期间采集轻量 `RollRecord[]`（来源、标签、原始公式、逐颗骰点 `rolls[][]`、取优值 `kept`、含加值总值 `total` 与可选 `gate` 通过/失败结果），不改变底层 `DicePort` 随机序列与确定性，不进入 LLM 提示词、`EventsStore` 或 `workingset`，仅随步骤归档在 `result.rolls` 经 `historyProjection` 透传至主舞台渲染骰子角标与悬浮明细。
_Avoid_: 让 LLM 复述或手写骰点过程；修改 `rollDice` 消费次数或将追踪元数据混入真相事件流

**Stage Entity Enrichment（主舞台实体悬浮与内联图标）**:
对主舞台定稿叙事文本的纯前端无侵入展示增强（`web/views/stage-enrich-model.js` + `web/views/play-stream.js`）：真相文本保持 100% 纯自然语言，前端严格消费与侧边状态栏同口径的 `status.denied` 与拟真/全知视角构建 TAG 安全可见实体词典（覆盖可见角色、技能、持续状态、装备/物品与世界具名条目），跳过代码块执行最长匹配高亮与悬浮介绍卡展示；命中携带可选 `icon`（或角色 `avatar`）的可见实体时自动在文本前插入 `1em` 内联图标（`alt=""` 不污染纯文本）。拟真模式下被 `denied` 遮蔽的实体不入词典、可见实体的 `denied` 子字段一律剥离，绝不剧透。
_Avoid_: 要求 LLM 在正文中输出 `[图标]` 占位标记；在拟真模式对前端未过 TAG 过滤的隐藏实体或隐藏属性做高亮与卡片剧透

## Relationships

- **Sync Group** 是派生状态：程序按 **Character** 变量机械划分（timer+location 一致自动成组；**Invitation** 可跨地点并入）并指派保稳 id；**Group = {组编号， 组位置}**，组位置绑定先攻最高者 CID，组不持有任何变量
- **Timer** 与 **location**（{name, level}）是角色变量；GM 给出的组时长（Span）由程序逐成员折算为到期时刻应用（故组内统一）；独立改某角色的 location/timer 即离组
- **World Clock** 只在调度器弹出最近 Timer 时跳转；全体角色的 Timer 先后顺序 = 轮次顺序（"下一步该谁"）
- 一个 **Action Cycle** 属于一个 **Sync Group**；言行暂存 **Working Set**，GM 激活后转写为 **Event**
- **Event** 的可见性 = 内容侧 TAG 挂载按读者有效 TAG 集求值（常规 = cid 类挂载，GM 推理后挂载，空数组程序补全本轮行动者）；location 字段只作叙事记录，不参与感知过滤
- **Prose** 与 **Event** 同一"存储用 CID、渲染看读者"体系：事件身份替换走 relations（renderForReader），正文指称占位符按读者分视图（玩家=称呼 / 角色=relations 过滤 / GM=称呼（@CID））
- **时间轴与轮状态全部派生，无独立存储**：调度 = 扫描角色 Timer 取最小；组 ← timer+location/邀请；行动顺序 ← Initiative 变量（{先攻值， 组编号}）；游标与 phase ← archive 的 seq 序列推断（archive 不存 pipeline 快照）
- **Incident** 以剩余休眠时长（**Timer** − **World Clock**）与错位度 **D**（location level 与组内 level 几何平均的对数比）按组评估命中，命中组全员 **Timer** 对齐时钟立即到期；评估只在常规 GM 步（及正文步）结束后发生，incident 步后不评估
- **Incident GM** 是 **GM** 身份的功能变体：同 preset 同视野、不同提示词组、slim 契约，产出 **Incident Content** 归档为 incident 步
- **Incident Content** 是未裁决素材（同 **Working Set** 地位），派生注入目标组与常规 GM，常规 GM 结算覆盖该组时转写为 **Event** 并消解
- **TAG** 可见性 = 对象有效 TAG 集（落盘 ∪ 程序派生，纯名称集合）× 内容侧末端挂载（{name, level}）按等级表达式求值（adr/0007）；过滤返回 matched 记号集供 **Placeholder** 分支渲染；归属问题先于过滤由抓取层解决（adr/0011）
- **Variable Tree** 末端身份 ← **Variable Template** 静态声明（存储与装配已落地）；**Derived Variable** 同步级联随 changes 落账；attachtags 末端与 cid/location/channel 系统字段经 union terms 汇入角色 `tags` 池（**TAG** 求值的对象侧输入）
- **Scan Bind** 在从动级联内求值：source 文本 → **Effect Fragment**（flat/percent）→ 按 **Effect Category** 归组 → 按 **Stacking Policy** 合并 → 普通/独立乘区逐区钳 0；条件只读同公式 path 绑定；规则来自档内 **Effects Registry**（世界包 effects.json 的副本），认不出 = 自然语言忽略，求值失败 = 拒写
- **Action Pipeline** 承接角色与 GM 主动发起的确定性多阶段操作；**Trigger** 承接伴随变量变化自动发生的边沿联动与 `while_true` 门控，两者共享 `varOps` 结构化操作与 `statusEffects` 持续状态入口，全部持久化变更统一走 `VarChange` 支持回溯

## Flagged ambiguities

- "轮"易混用：总轮次 seq（一次激活）与行动周期（连续场景内全员各行动一次）——后者一律用 **Action Cycle** 指称。
- "摘要"是 gm.prompt.json 对事件的提示词层叫法，目的是约束 GM 输出（摘要制写作）；领域术语与讨论基础仍是"事件"。
- "突发事件" 不是 **Event**：Event 专指真相层已裁决记录单元；**Incident Content** 在 GM 转写前只是注入素材，名字相近但层级不同（adr/0006）。
- "tag" 的旧义（扁平字符串标签：lore 激活触发、事件 `known_by`、角色 manifest 固定标签）已随 P2-3 迁移废止——**TAG**（逻辑标签）是唯一口径：lore/事件 = 内容侧 {name, level} 挂载，角色 manifest 固定标签 = attachtags 纯名集合。
