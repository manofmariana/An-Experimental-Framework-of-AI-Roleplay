# 真相层、存档与运行时架构

> 返回总纲：[DESIGN.md](../DESIGN.md)（对应原 `§5.1–5.5`、`§9`）｜参考：[GLOSSARY.md](../GLOSSARY.md)
> 专题导航：[Activation 与提示词](./activations-and-prompts.md) · [变量与数值规则](./vars-and-rules.md) · [TAG 与行动能力](./tags-and-abilities.md) · [时间与调度](./scheduler-and-lifecycle.md) · **真相与运行时** · [前端架构](./frontend.md)
>
> 本文档对应原 `DESIGN.md` 的 **§5（§5.1–§5.5）** 与 **§9**，描述事件记录体系、变量库、Generation 存档布局与可选世界包扩展（动作/开场白/坐标地图）、回溯/编辑/直编事务、认知层，以及无状态激活与运行时协调器架构。

---

## 1. 真相层与存档（原 §5）

### 1.1 事件记录体系（原 §5.1）

**单一事件库，`@CID` 占位，渲染时身份替换。**

- **只有 GM 可以添加新事件**；所有角色（包括玩家）的言行不直接入事件库——未裁决的言行进入**当前轮工作集**，按结构组装后直接注入，直到 GM 裁决时才被转写为事件。
- **记录格式用占位符**：`@C1002 对 @C0 做了某事`（**玩家固定为 `C0`**，角色 ID 为 `C+编号`）。渲染给某个读者时代码做身份替换：自己 → “我”；认识的人 → 真名；不认识的人 → 人际关系库中的印象称谓。
- **事件元素 = `{id, t, seq, kind, location?, content}` 全字段末端外壳**（`{value, tags, formula?}`，与变量树末端同构；时间和地点同样是可挂 `tags` 的调取对象——实际往哪些字段挂 `tags` 归 GM 输出契约）。
  - 可见性 TAG 挂载在 `content` 末端：常规 = `cid` 类一级（谁实际感知挂谁），空数组程序补全本轮全部行动者；感知过滤 = 引擎按读者有效 TAG 集逐末端求值，无地点成分。
  - 私密事件 = 只挂自身 `cid`。
- **事件头**：`t` 存结构化 `clock` 值、`location` 存文本（各为独立末端外壳）；自然语言时间头在注入/显示时经 `world.time` 的 `periods` 机械渲染。跨场景对话事件 `location` 置空（感知不靠它）。
- **真相是第三人称的，呈现是第一人称的**：编译给角色的内容经身份替换转写为角色本人的认知。

### 1.2 变量库（原 §5.2）

- **`world.json`**：`{world: 纯变量树}`——含 `world.time` 沿途容器（唯一系统末端 `world.time.clock` 非负安全整数分钟；作者可在 `world.time` 下自由扩展分叉）、可选 `world.calendars[]` 声明式多历法、作者世界变量树与公共动作定义子树 `world.actions`（元素 = 完整动作定义，见 [§1.3](#13-存档generation-布局统一-schema_version原-53)）。
  - `TerminalInstance.formula` 存纯净 `RawFormula` 保证落盘/直编/回溯 100% 无损。
  - GM `deltas` 与直编拒写 `world.time.clock`（调度经 `setClock` 专用通道），放行 `world.time` 下作者分叉与 `world.calendars`。
- **`sys.json`（第五根）**：
  - 结构：`{schema_version, varsTemplate, varsTags, effectsRegistry, abilitiesRegistry, triggers, mapsRegistry, uiEventsRegistry, pending_ui_events, trigger_active, cycles_since_gm, gm_trigger, gm_trigger_batch, pipeline:{seq, current}}`。
  - 包含：档内结构两件套 + 数值规则注册表 + 行动能力注册表 + 通用触发器注册表 + 坐标地图注册表（`mapsRegistry`）+ 界面事件注册表（`uiEventsRegistry`）+ 待处理界面事件数组（`pending_ui_events`）+ 触发器激活表（`trigger_active`，记录当前激活绑定与 `while_true` 撤回快照）+ 程序计数键（均经 `sys.*` `VarChange` 通道落账、回溯可逆）+ 步边界 `pipeline`。
  - `schema_version` 是全档唯一盖章点（当前 **49**）。**版本闸只认当前值**：`schema_version` 不符（含旧档与平铺档）一律 `version` 类拒载、不部分加载、无旧格式回退与迁移；首次提交只写 v49。`pipeline` 永不进入 activation 的 `world` 快照。
- **`characters.json`**：`{characters:{cid: tree}}` 单文件，`C0` 与 NPC 同构——角色树 = 框架字段 + 作者变量，节点 = 容器/数组/末端，末端 = `{value, tags, formula?}` 外壳；无 `vars` 层、无 `systemTags` 键（TAG 只在末端外壳）。
  - **框架字段**：
    - `cid`（= `manifest.id`，建角时物化，仅程序写）；
    - `name` / `reaction`（自由）；
    - 可选 `avatar`（自由可空，仅接受安全图片文件名 `.png`/`.jpg`/`.jpeg`/`.webp`，不进入 LLM 提示词）；
    - `level{current, upgraded}`（自由）、`bonus`（自由账本，开局 `0`）；
    - `location{name}`（自由，沿途开放坐标等作者分叉）；
    - `initiative{value, group}`（自由，两末端可 `null`）；
    - `relations{cid, name?, impression?}[]`（自由）、`long_term_memory`（自由）；
    - `tools`（自由；结构化数组，元素 = `{name, methods, list}`——`name` 工具名全数组唯一、`methods` = A/V 子集且非空无重复、`list` = 可达 CID 集合）；
    - `acted` / `action_used` / `group` / `channel` / `channel_role` / `channel_methods` / `timer` / `appearance` / `travel` / `unit_tier` / `unit_count` / `swarm_multiplier`（仅程序；`channel`/`timer`/`travel` 可 `null`，`travel` 为在途旅途 JSON 字符串，`channel_role` = `principal`/`guest`/`null`，`channel_methods` = A/V 子集）；
    - `attachtags` / `tags`（作者模板保留名；`tags` = `union` 从动池）。
  - **受控图片资产**：世界包 `maps/`（10 MB）、`avatars/`（2 MB）、`icons/`（512 KB），统一经 `src/shared/imageAsset.ts` 文件名与 PNG/JPEG/WebP 魔数双校验；其中 `avatars/` 与 `icons/` 在新会话启动时旁路拷入存档 run 根 `save/{runId}/{avatars,icons}/`，由 `GET /api/session/assets/:bucket/:filename` 优先读存档副本、缺失时按 `meta.json.world_set` 回退世界包。
  - **作者变量子树与可见性**：作者变量子树（`stats`/`exp`/`skills`/`actions`/`items`/…）与框架字段同根；私有动作 `actions` 与技能 `skills`（元素 = `{name, describe, effects, attachtags, category?}`，`category` 为世界包预置分类、可选，需在变量模板的 skill 元素类型中声明为 `string` 末端；角色内 `name` 唯一）随角色树落账与回溯。角色只注入自己的面板（含基础/上限/当前），GM 注入全体面板（只含上限/当前，不写基础值）。

### 1.3 存档（Generation 布局，统一 `schema_version`）（原 §5.3）

#### 目录布局与提交事务

- **Generation 布局**：路径 `data/users/{username}/save/{runId}/`：
  - `CURRENT`（文本 = 6 位零填充 `revision`）；
  - `generations/{revision}/` 七真相文件 = `world` / `characters` / `events` / `lores` / `archive` / `sys` / `prompts`（四大内容根 + `sys` 第五根 + 独立的 `archive`/`prompts`）。
  - **`schema_version` 单点化**：只在 `sys.json` 盖章，版本闸只读 `sys` 一处（缺 `sys.json` 或字面量不符 = 拒绝加载且不迁移），其余文件 codec 不携版本字面量。
- **`prompts.json`**：档内提示词模板副本。新会话把世界包 `prompts/` 矩阵全量 7 份模板（`{object}.{function}.prompt.json` = `character.decision` / `secondary.decision` / `skill.generate` / `gm.adjudication` / `gm.incident` / `gm.create_character` / `prose.render`）校验后拷入存档（缺文件/校验失败即拒装），运行期编辑只动副本。
- **步边界整代提交**：各 Store 是纯内存容器，唯一写盘出口 = `generationRepository.ts`，唯一提交入口 = `commitExecutor.ts`（`CommitPlan` = `transactionId`/`baseRevision`/`reason`/`changes`，`plan` 不落盘）。原子提交：临时目录 → 重读校验 → `rename` → `CURRENT` 切换；保留 `current`+`previous`，加载遇损坏回退上一代（灾备）。
- **步变化分段**：`changes = {setup, effects}`（轮首 `setup` 段 + 本步 `effects` 段）。
- **恒冻结**：`loadGeneration` 返回前 + 每次 commit/adopt 后递归 `deepFreeze`，查询出口只读，越界写入测试期立刻爆炸。
- **旁路产物**（留 run 根不进 Generation）：
  - `meta.json`（世界包选择）；
  - `save-meta.json`（别名）；
  - `cache-stats.jsonl`；
  - `statusbar.json`（状态栏可定制区档内副本；世界包基线同名文件可选，新会话机检后拷入；取舍见 [adr/0024](../adr/0024-statusbar-run-root.md)）；
  - `llm-recent/{agent}.json`（每对象亲身参与的最近 5 轮 `{seq, messages, reasoning}` 滚动窗）。

#### 动作定义（变量树约定子树，多阶段独立检定管线）

- **来源与唯一性**：公共 `world.actions`、私有 `characters.{cid}.actions`（结构化数组）。
  - 元素含 7 必填键：`id` / `name` / `description` / `group` / `inputs` / `stages` / `notice`；
  - 5 可选键：`required_abilities` / `target_alive` / `consumes_action_slot` / `requires_target` / `selectors`。
  - `group` 声明单体/群体目标；`requires_target: false` 免选角色目标；`consumes_action_slot: false` 不受 `action_used` 行动槽限制；`inputs` 支持 `number`/`string`/`boolean`；`id` 与 `name` 在各自来源内唯一，私有名不得与公共名冲突。
- **可见性与候选筛选**：
  - 公共元素 `id` 末端 TAG 与 `active_when` 是可见性闸（按角色读者求值）；私有元素对属主恒可见。
  - `selectors` 按 `isNodeActive`、`ref` 展开、行动者 `readerScope` TAG 过滤与 `filter` 表达式同源筛选数据条目候选（`ActorActionsView.selectorCandidates` 与 `action_options` 组装源共享 `resolveActionSelectorCandidates`，执行期同源硬复核）。
- **阶段执行语义**：每个阶段支持独立 `vars`、可选通过检定 `gate`、通过操作 `ops`（`set` / `copy` / `remove` / `apply_status` / `remove_status` / `trigger_gm` / `notice`，结构化搬运/移除复用 `src/truth/varOps.ts`，`copy` 默认 `preserve_tags: false` 剥离源实例 TAG，`notice` 经 `workingset_item.action_notice_keys` 实现跨执行幂等）与失败分支 `on_fail`（`ops`/`notice`/`stop`，默认中止后续阶段）。表达式作用域除 `actor.*`/`target.*`/`world.*`/`selected.<name>.*` 外，另支持 **`matched.<relPath>`**（编译期校验指向角色模板上的 `dice_sum` `string` 末端，不计作 `{target}` 引用；运行期按当前动作 `required_abilities` 实时求值 `evalDiceSum`，同时支持 `roll_expr(matched.<relPath>, mult)` 动态掷骰与 `{matched.<relPath>}`/`${matched.<relPath>}` 通知插值）。
- **调用入口与回溯**：角色经 `DecisionPackage.markers` 的 `action` 标记（`{action, targetIds?, selections?}`）执行，GM 亦可在裁决包 `AdjudicationPackage.actions` 中直接调用确定性动作（归一化 `@CID`、跳过 `action_used` 并抑制递归 `trigger_gm`）。全部变更经标准 `VarChange` 与该步一次提交并支持倒序回溯；编辑含动作的步 = 重投。`/api/actions` 只读返回 `{actions, mode}`；游玩页面板按动作名附加 marker 到本次发送，不发送独立命令。

#### 开场白（可选世界包文件 `openings.json`）

- **结构与校验**：数组结构 `[{id, title, summary?, prose, events?: [{content, tags?: string[][]}]}]`，严格校验（`id` trim 后非空且互不重复、标题/正文/事件内容非空、DNF 渠道链元素为非空字符串；缺文件返回 `[]`）。
- **会话创建语义**：WS `new_session` 与 `SessionOptions` 接受 `openingId?: string | null`（省略 = 自动选首套，无开场白则空开局；`null` = 显式跳过；`string` = 按 `id` 精确匹配，找不到在落盘前抛错拒装）。
- **初始化落账（`seq: 0`）**：
  - 选中后在 Generation 1 初始化提交前确定性写入：`ArchiveStore` 追加唯一 `seq: 0, kind: "opening"` 条目，`EventsStore` 逐条写入 `evt_1..evt_n`（`seq: 0, kind: "opening"`，`t = world.time.clock`，省略 `tags` 默认空数组广播全员可见）。
  - `validateSaveSet` 放行合法 `seq: 0` opening 归档与事件（非 opening 仍须 `seq >= 1`）。
  - `buildHistory` 将开场白投射为独立 `turn: 0`（含 `opening` 字段、不并入第 1 轮玩家/NPC 步）；`proseWindow` / `proseWindowFor` / `proseWindowForRound` / `lastProse` 均纳入开场正文作为全员可见的开局场景与文风锚点。
  - 因 `seq: 0`，任意回滚均保留开场白与初始事件，后续事件 ID 由 `scanEventWatermark` 从 `evt_{n+1}` 接续零冲突。
- **HTTP 端点**：`GET/PUT /api/worlds/:setId/openings`（校验失败 400 零落盘，成功 `markStale()` 新会话生效）。

#### 开局主角覆写与世界包纯前端界面目录（`playerOverrides` + 可选目录 `ui/`）

- **设计定位**：框架只提供「变量写入口子」「隔离前端宿主」「受控干跑 AI 预览生成」与「对称 NPC 占位符注入/多轮执行通道」，不替世界包固化创角、升级、商店或任务板等业务界面规则；任意世界包可按需在 `data/assets/{setId}/ui/` 下放置前端页面（零配置自动发现 `ui/<event>/index.html` 或 `ui/<event>.html`，及可选 `ui/events.json` 映射与可选 `mode` / `scope` / `generators` / `npc` 块），其中保留事件 `creation` 承载开局创角并汇入 `new_session.playerOverrides`，其余事件名由游玩期触发器 `ui_event` 激活（支持 `on_turn` 常规活动轮 / `immediate` 阻塞独占子阶段 / `persistent` 非阻塞持续挂载面板三种模式，见 [vars-and-rules.md](./vars-and-rules.md) §2）。
- **覆写与事件注册表契约（`src/vars/playerOverrides.ts` + `src/vars/uiEvents.ts`）**：
  - `PlayerOverridesSchema`：`{ vars?: Record<string, unknown>, avatar?: string | null, avatarUpload?: { filename: string, dataBase64: string } }`（`.strict()`）。
  - `UiEventNpcConfig`（`ui/events.json` 可选 `npc` 块，装配期随事件表拷入 `sys.uiEventsRegistry` 档内副本）：`{ prompt, contextPaths?, allowedPaths?, returnSyntax? }`——`contextPaths` 按该 NPC 读者视野经 TAG 过滤脱壳切片（`buildCharacterVisibleContext` + `sliceVisibleContext`，绝不泄露他人树与 `sys`），`allowedPaths` 支持 `self.*`/`world.*` 段级 `*` 通配白名单，`returnSyntax` 为纯字符串或 `{ description?, example? }` 提示文案（玩家侧约束由前端页面负责，NPC 侧业务约束由提示词注入负责，后端不建 JSON Schema 引擎，仅守模板/策略/`allowedPaths` 安全底线）。
  - `validatePlayerOverridePath` / `validateWorldOverridePath` / `validateUiEventVarPatch` 按合并后的 `character` / `world` 声明根解析路径并复用 `CHARACTER_FIELD_POLICY` / `WORLD_FIELD_POLICY`：支持 `player.*`（玩家）/ `self.*`（NPC 及玩家）/ `world.*` 前缀与可选 `allowedPaths` 白名单；禁止程序维护字段（`program`，如 `cid`/`isPlayer`/`group`/`channel`/`timer`/`travel`/`workingset`/`world.time.clock` 等）、经 `vars` 写 `avatar`、从动公式末端（`formula !== undefined`）、未声明路径、非法根前缀（含跨角色 `characters.*`）、通配段 `[*]` 与越界/封闭 `map` 键。数组与无受限子字段的容器/映射可整体覆写并由 `normalizeInstance` 校验元素结构与容量。
  - `applyControlledUiEventVarPatch`（`src/application/actorEffects.ts`）：玩家 `submitUiEventVars` 与 NPC `planActorDecision` 共用的受控变量落账内核，保留已有末端 `tags` 外壳、执行 `normalize` / `required` / `program` 复核 / 整根级联重算并 diff 出可回溯 `VarChange[]`；NPC 在 `validateDecision` 阶段于只读草稿上预检，校验失败整包拒绝并把精确原因喂回 LLM 重试，零脏写。
  - `applyPlayerOverridesToManifest` 在 `player.json` 深拷贝上合并覆写：框架顶层键（`name`/`reaction`/`alive`/`unit_count`/`location.name`/`level.*`/`initiative.*`/`long_term_memory`/`relations`/`tools`/`statuses`/`routes`）映射到 manifest 对应字段，作者路径（含 `location.map_id`/`location.x`/`location.y` 等地图绑定变量、嵌套属性与对象侧 `attachtags`/`attachabilities`）深度写入 `manifest.vars` 且保留同级未覆盖字段；`bonus` 记为延迟写字段。
- **会话装配落盘（`src/application/sessionFactory.ts`）**：
  - WS `new_session`、控制器与 `SessionOptions` 透传可选 `playerOverrides`；`sys.json`（`SAVE_SCHEMA_VERSION = 49`）纳入 `uiEventsRegistry` 档内副本与 `pending_ui_events` 可回溯待处理事件表（支持可选 `mode` / `scope` / `locationName` / `generateCalls`，非 `actor` 的 `persistent` 事件可省略 `targetCid`）。
  - `avatarUpload` 在装配期解码 Base64、校验体积（≤ `MAX_AVATAR_ASSET_BYTES`）与 PNG/JPEG/WebP 魔数和扩展名后，经 `saveImageAssetInDir` **隔离落盘到 `save/{runId}/avatars/`**（绝不污染世界包目录）；`avatar` 为字符串时校验该预设文件存在于世界包 `avatars/`；`avatar: null` 清除默认头像。任意校验失败在落盘 Generation 1 前拒装。
  - 装配顺序：`applyPlayerOverridesToManifest` → `characters.ensurePlayer(...)` → 如有延迟写 `bonus` 则 `characters.setVars(PLAYER_CID, { bonus })` → `cascadeAllRoots`（所有从动上限/衍生数值按覆写结果自动重算）→ `validateFrameworkTree` → 落盘 Generation 1。
- **HTTP 路由（`src/server/http/routes/worlds.ts` + `src/server/http/routes/activeSession.ts` + `src/resources/worldRepository.ts`）**：
  - `GET /api/worlds/:setId/ui-events`：返回该世界包 `ui/` 下已发现/声明的全部事件入口映射（含 `creation`、`mode`、`scope`、`generators` 及可选 `npc` 配置）。
  - `GET /api/worlds/:setId/ui/*assetPath`：依托 `router.ts` 末尾通配参数 `*name` 托管 `ui/` 下多级静态资源（HTML/JS/CSS/JSON/图片/字体），严格限制在 `ui/` 实路径内并防目录穿越与符号链接逃逸。
  - `GET /api/worlds/:setId/creation-info`：返回 `{ worldSetId, hasCustomCreator, entryUrl, title, playerDefaults, characterTemplate, avatars, maps }`（`entryUrl` 指向 `/api/worlds/:setId/ui/...`，`maps` 含各图 `backgroundUrl`）。
  - `GET /api/session/ui-event/context`：返回玩家读者视野经 TAG 过滤脱壳的 `{ runId, revision, worldSetId, playerCid, world, player, pendingEvents, activeImmediate, mountedEvents, uiBusy, ... }`（绝不暴露其他角色私有树或 `sys`）。
  - `POST /api/session/ui-event/generate`（`UiEventGenerateBodySchema`）：按 `ui/events.json` 中 `generators` 白名单调用 `SkillActivation.generateInstances` + `validateGeneratedInstances` + `previewGeneratedItems` 执行**零副作用干跑预览生成**（不改 live 真相与 `revision`，支持克隆副本 `previewVars`、校验 `maxCalls`/`npcMaxCalls` 配额、可经 `AbortSignal`/`stop()` 中止）。
  - `POST /api/session/ui-event/submit`：`{ baseRevision, event, vars | dismiss: true, pendingId?, done?, summary? }` 受控提交或显式放弃（走 `SessionCoordinator` 串行队列 + `baseRevision` 乐观并发闸 + `compileCharacterActions`/`compileWorldActions` 与 `assertActionScopeNameUnique` 严格校验 + 跨根从动级联 + `CommitExecutor` 落盘；`done: false` 独立提交新 revision 并保留该事件活跃；可选 `summary` 追加简洁 `"world"` 事件到 `EventsStore` 供后续 GM 与正文衔接叙事，支持回溯）。

#### 坐标地图系统（可选世界包文件 `maps.json` + 底图资产目录 `maps/`）

- **契约与模型**（`src/vars/maps.ts`）：
  - `MapsRegistrySchema`：`bindings` 默认 `{ mapIdPath: "location.map_id", xPath: "location.x", yPath: "location.y", regionPath: "location.region", levelPath: "location.level" }`，依托角色 `location` 容器沿途分叉扩展，不启用地图的卡零字段负担；顶层可选 `travel` 全局旅途配置（`speedExpr` / `baseSpeed` / `groupSpeedMode: "min"|"avg"|"max"` / 可选 `distanceUnit: "m"|"km"` / `roadSnapMaxDistance` / `peacefulWake: { enabled, probability, maxWakesPerTrip }`）。`speedExpr` 与 `baseSpeed` 的单位为「距离单位/分钟」，`roadSnapMaxDistance` 按 `distanceUnit` 解释；未配置 `distanceUnit` 但地图有 `scale` 时沿用该地图的 `scale.unit`。
  - `maps[]` 支持多图与父子层级：每张含唯一 `id`/`name`/`width`/`height`/可选 `background`/可选 `kind: "world"|"submap"|"scene"`/成对可选 `parentMapId` 与 `parentLocationId`（禁止悬空、成环与同一父地点被多张子图认领）/ `routingMode: "straight"|"road"`（缺省 `"straight"`）/ 可选 `encounterDistance`/可选现实比例尺 `scale: { unitsPerPixel, unit: "m"|"km" }`/分级 `regions[]`/折线 `roads[]`/显式连接点 `junctions[]`（缺省空数组）/具体 `locations[]`。地点与连接点坐标须位于 `[0, width] × [0, height]`。
  - **区域（`regions[]`）**：多边形顶点 `polygon`（≥ 3 点，矩形以 4 顶点表达）、可选 `parentId`（同图存在且防成环）、`level`、动态 `levelRules`、`passable`、`passableWhen`、`requiredAbilities`、`speedFactor`、`speedFactorRules`、可选标签微调 `labelOffset: { x, y }`（有限数、允许负值）与 `labelHidden: boolean`、`description` 与内容侧 DNF 渠道链 `tags: string[][]`。
  - **道路（`roads[]`）**：折线顶点 `points`（≥ 2 点）、可选显式绑定 `pointRefs`（与 `points` 等长的 `{ kind: "location"|"junction", id } | null` 数组；非空引用须指向同图存在的地点或连接点）、`bidirectional`（缺省 `true`）、可选 `level`、`levelRules`、`speedFactor`、分段移速系数 `segmentFactors`（长度须等于 `points.length - 1`）、`speedFactorRules`、`passable`、`passableWhen`、`requiredAbilities`、可选标签微调 `labelOffset` 与 `labelHidden`、`description` 与内容侧 `tags`（用于密道隔离）。`resolveMapRoadPoints(map, road)` 按 `pointRefs` 取地点/连接点当前坐标，有效绑定覆盖裸坐标，空或失效引用回退 `points[i]`；旧 `maps.json` 缺少 `junctions`/`pointRefs` 时按空数组/裸坐标完全兼容。
  - **地点（`locations[]`）**：坐标 `(x, y)`、可选显式 `regionId`、可选 `level`、`levelRules`、`speedFactor`、`speedFactorRules`、`passable`、`passableWhen`、`requiredAbilities`、可选标签微调 `labelOffset` 与 `labelHidden`、`description` 与内容侧 `tags`。
  - 全部 `passableWhen`/`levelRules[].when`/`speedFactorRules[].when`/`travel.speedExpr` 均做无骰子表达式语法校验；传入非空能力注册表时校验所有 `requiredAbilities` 已登记。
- **几何、通行、属性优先级与寻路**（`src/vars/maps.ts` + `src/vars/mapTravel.ts`）：
  - **比例尺与距离换算**：`MapScaleSchema` 定义每画布像素对应的现实距离与单位（`m`/`km`）；`distanceUnitToMeters`、`resolveMapTravelScale`、`encounterDistanceToPixels`、`formatScaledDistance` 与 `formatDistanceInUnit` 提供零 IO 纯换算/格式化。缺省无 `scale` 时完全沿用无量纲像素：换算系数为 1、`distanceUnit = null`、格式化为纯数字。有 `scale` 时像素长度乘以 `unitsPerPixel` 并按 `distanceUnit` 换算，`encounterDistance` 按地图 `scale.unit` 解释后除以 `unitsPerPixel` 转为画布像素半径供相遇检测；`formatScaledDistance` / `formatDistanceInUnit` 在米数 ≥ 1000 时显示为 km。
  - 射线法 + 边界段判定点包含（`isPointInPolygon`），命中多个区域按 `(depth 降序, 面积升序, id 升序)` 取最内层权威区域。
  - **群体通行判定**：区域检查 `passable`/`passableWhen`（全员须满足）与 `requiredAbilities`（群体全员须持有全部能力）；道路与地点在此基础上额外执行 `tags` 双重检查（密道/隐藏地点：群体至少一人通过 TAG 过滤即可通行）。
  - **属性优先级**：`level` 与 `speedFactor` 均遵循 `location / road > small region > large region`；动态 `levelRules` / `speedFactorRules` 按序取首条命中（作用域含 `world.*` 与 `actor.*`）。
  - **双模式寻路（`planMapTravel`）**：`straight` 按多边形边界精确切分路段；`road` 先经 `resolveMapRoadPoints` 解析坐标，再建图跑 Dijkstra 最短路并校验起终点连接段吸附距离（`roadSnapMaxDistance` 换算到旅途距离单位后比较，越界报错带可读单位，无 `scale` 时保持旧纯数字文案）。带 `pointRefs` 的道路顶点按确定性拓扑键 `location:<id>` / `junction:<id>` 强制合并为同一图节点，不受浮点误差与 `VERTEX_EPS` 影响；未绑定裸坐标点继续走精确相交切分与 `VERTEX_EPS` 合并；线段相交与投影吸附均基于解析后坐标。移速由 `speedExpr`（回退 `baseSpeed`）按 `groupSpeedMode` 汇总。`TravelPlanResult` 成功分支返回 `totalDistance`（旅途距离单位）、`distanceUnit`、`rawPixelDistance` 与 `segments`；有 `scale` 时 `segments[].length` 存换算后的真实距离，`travelMinutes`、分段起止分钟与途中插值均按真实距离/速度计算；无 `scale` 时 `distanceUnit = null`、`unitsPerPixelInTravelUnit = 1`，数值与旧行为逐项一致。
  - **拓扑诊断（`analyzeMapRoadTopology(map, config?, options?)`）**：同源建图后输出 `nodes`（显式 `location`/`junction`、几何 `intersection`/`endpoint`/`vertex`，含 `degree`、`refId?` 与 `roadIds`）、道路连通分量 `components`/`componentCount`、孤立地点 `isolatedLocations`（未绑定且无道路或距最近道路超过 `roadSnapMaxDistance`；未配置阈值时仅无道路/距离无穷大标记，并按地图 `scale` 与 `travel.distanceUnit` 给出缩放距离）以及悬空接近端点 `danglingEndpoints`（未绑定且未合并、距最近地点/连接点/其他道路顶点或线段在 `(VERTEX_EPS, danglingThresholdPx]` 内，默认 20px，标注最近目标类型、ID、名称与像素距离）。
- **在途旅途、相遇与平和唤醒**（`src/application/mapTravelEffects.ts` + `src/application/gameSession.ts`）：
  - 角色根系统字段 `travel`（`src/vars/systemChar.ts`，可空 JSON 字符串末端，仅程序写）记录 `mapId`/`startedAt`/`arriveAt`/`speed`/`segments`/`destination`/`companionCids`/`peacefulWakeCount`，全部变更走 `VarChange` 支持原子回溯。
  - **GM 裁决 `AdjudicationPackage.travels`**：激活期经 `validateGmTravels` 校验（失败触发结构化纠错重试），落账时按确定性寻路结果覆盖对应角色的 `durations` 到达 `timer` 并产出 `effectiveDurations`（分钟）。
  - **连续时钟插值**：时钟推进时经 `advanceTravelsToClock`（注册至 `scheduleEffects`）调用 `sampleTravelAtClock` 实时更新途中坐标/区域/`level`，抵达后恢复地点名并重派生分组。
  - **精确接近相遇（`encounter_tick`）**：`detectNextTravelEncounter` 先将各图 `encounterDistance` 经 `encounterDistanceToPixels` 换算为画布像素半径，再由 `findEarliestEncounter` 在时间窗内解析求根探测同图移动/静止实体的最早接近相遇点（跳过同坐标异室内名静止实体），触发 `encounter_tick` 中断双方旅途并合组唤醒（见 [scheduler-and-lifecycle.md](./scheduler-and-lifecycle.md#8-突发事件incident原-48)）。
  - **平和唤醒（`peacefulWake`）**：常规突发未命中且满足 `travel.peacefulWake` 配置与 `maxWakesPerTrip` 上限时，触发非恶性途中唤醒（`peaceful: true`）。
- **存档与投影**：
  - 新会话将 `maps.json` 拷入存档 `sys.json` 副本（`schema_version = 49`）。
  - `src/application/mapProjection.ts` 提供 `projectMapView`（按拟真/全知 scope 过 TAG 迷雾过滤可见区域、秘密道路、地点与角色位置，隐藏父区域与不可见角色绝不泄露，输出实时插值后的在途位置与折线轨迹 `travel.segments`、地点 `childMapId`、区域/道路/地点的 `labelOffset` 拷贝与 `labelHidden`（仅 `true` 保留）、透传 `junctions` 与道路 `pointRefs` 并对道路顶点使用 `resolveMapRoadPoints` 对齐坐标、`travelConfig`、每图 `scale` 与 `travelDistanceUnit`）与占位符组装源 `entries("map_context")`（未启用地图返回 `[]`；向 GM 注入全图概览、层级/寻路模式、比例尺、道路、角色坐标/区域层级链/`level` 参考基准、带单位邻近地点距离、在途进度与 `travels` 指令提示；向角色仅注入经 TAG 过滤后的自身在途信息、比例尺与可见区域/道路/地点及带单位距离）。
- **底图资产**：存于 `data/assets/{setId}/maps/`，文件名禁止路径分隔符/`..`/控制字符，仅限 `.png`/`.jpg`/`.jpeg`/`.webp`、大小上限 10MB 且经文件头魔数校验与扩展名一致。
- **HTTP 端点**：
  - `GET/PUT /api/worlds/:setId/maps`（返回 `{ exists, maps, assets }` / 校验落盘，存在 `abilities.json` 时同步校验 `requiredAbilities`）；
  - `POST /api/worlds/:setId/maps/scaffold-template`（一键将路径绑定字段补入 `vars-template.json`，不覆盖已有声明）；
  - `POST /api/worlds/:setId/maps/preview-route`（编辑端试算寻路：请求体 `{ mapId, from:{x,y}, to:{x,y}, registry? }`；提供 `registry` 时校验解析草稿且不落盘，否则读取已落盘 `maps.json`；以确定性单旅行者与默认速度调用 `planMapTravel`，角色变量型 `speedExpr` 安全回退 `baseSpeed`，返回 `{ ok, mapId, routingMode, points, totalDistance, rawPixelDistance, distanceUnit, speed, travelMinutes, segments, usedRoadIds }` 或 `{ ok:false, reason, blockedBy? }`）。
  - `POST /api/worlds/:setId/map-assets`（兼容 JSON Base64 与二进制上传）；
  - `GET/DELETE /api/worlds/:setId/map-assets/:filename`；
  - 游玩投影：`GET /api/session/map?mode=realistic|omniscient`（返回 `{ enabled, bindings, maps, mode, clock, travelConfig, baseRevision }`，含 `backgroundUrl`）；
  - 路线预览：`POST /api/session/map/preview-route`（只读；拟真模式严格遵守出发组能力与 TAG 迷雾，全知模式使用系统全知作用域，返回总距离/速度/预计分钟/分段、`distanceUnit`/`rawPixelDistance` 或阻断原因）。

### 1.4 回溯、编辑与直编（原 §5.4）

- **`draft` 机制**：编辑/回滚/直编 = `cloneTruth` → `draft` 变异 → `commitTruth` 一次提交 → `adoptTruth`（Store 身份不变），失败零副作用。
- **回溯**：`rollbackTo(targetSeq)` = 回到第 `targetSeq` 步刚完成的位置——倒序反向执行变量变更（`before` 写回）；`archive` 截断、`events` 按 `seq` 截断、`lore` 按 `changelog` 反向回滚；回滚后变量与目标步结束时逐字节一致。回溯丢弃不留底。
- **编辑** = 该步的一次新输出：`setup` 段保留、`changes.effects` 整段反向后经**同一效果规划器**（`src/application/`）重放（`relations`/邀请应答/标记/GM 效应无手工复制）；GM 步编辑 = 旧效应整体反向 + 事件按 `seq` 截断后按编辑包重新提交；正文步只改记录（`participants`/`scenes` 原样保留）。`interrupted` 步（停止后）拒绝继续，必须回溯或编辑。
- **重 roll** = Coordinator 的 `rollback_and_continue` 复合命令（同一队列任务内 rollback → continue，不可插队），只有最新一轮可用。

#### 状态直编（Web 状态栏）

- **服务端事务与校验语义**：
  - `world`/`characters`/`events` 三域校验后整体替换（`characters` 载荷 = 单树，逐树 `normalize` + 必须有 + 框架语义校验；任一失败整体还原），LLM 在途拒绝。
  - 变量域经 `varDiff` 净额并入当前步 `changes.effects`（`archive` 记跨步净变更，手动编辑不是独立变更记录），事件域按 `seq` 截断口径。
  - 提交前整根级联（`world` + 全角色；`tags` 池随 `union` 从动重算，级联变更并入本次 `changes`）再跑一次组派生（`rederiveGroups`，幂等保稳，组未变则零变更）——直编对齐 `timer`/`location` 立即反映到编组。
  - 直编 `level`/`bonus` 不发点（事件式发点只走机制写通道），也**不触发经验结算**（经验是等级内相对值；直编只改被编辑的字段）；派生现算无缓存，编辑即时生效。
  - **拒绝修改身份与仅程序字段**：`cid`/`isPlayer`、`acted`/`action_used`/`group`/`channel`/`channel_role`/`channel_methods`/`timer`/`appearance`、`world.time`（服务端校验层拒绝，不只靠前端不渲染输入）。
- **直编 Modal**：`「变量 / 事件」` 两标签页（一次只显示一个）：
  - **变量页** = 树状**状态编辑器**（世界/角色切换；`world.time` 恒只读；无高级模式开关）：
    - **仅程序字段**恒只读并带「仅程序」徽记；
    - 自由字段按声明可编：`level`/`bonus`/`location`/`relations`/`long_term_memory`/`name`/`age`/`reaction`/`initiative` 等——`level` 容器 `current`/`upgraded` 子字段行编辑、`initiative` 为 `null` 时两值齐全整体写回、`relations` 条目增删（按 `cid` 追加/按下标摘除）、`long_term_memory` 行编辑；
    - 状态操作 = 末端写值 / 外壳 `tags` 与 `tag_list` chip 编辑（条目名称下拉给框架内置系统 TAG 建议，自由输入不受限）/ 结构化数组元素增删（按元素结构物化空白、只动实例不动模板）；
    - 从动末端值只读、`formula` 只读标注（`tags` 池与带 `formula` 的变量恒只读）；
    - 保存载荷 = 纯变量树工作副本（`sys` 结构编辑不经本通道）；直编后两域全量级联，从动值回归计算值。
  - **事件页** = raw JSON。
  - **Modal UX**：整树重渲保持滚动容器 `scrollTop` 不跳顶；保存成功不关窗（行内「已保存」短提示 + `baseRevision` 用保存后新 `revision` 推进，失败 400/409 行为不变）；取消/点遮罩在有未保存修改时先 `confirm` 确认。

#### 变量结构编辑（世界页，双模式）

打开时探 `GET /api/session/state/sys`，模式指示行常显，编辑器本体两模式复用：

- **档内模式**（有活跃会话）：
  - 数据源 = 会话 `sys` 根的 `varsTemplate`/`varsTags` + `baseRevision`；
  - 保存 = `PUT /api/session/state` 带 `sys: {varsTemplate, varsTags}` + `baseRevision` 乐观闸；`sys` 原样并入直编载荷走同一通道——`parseSys` 严格解析 + `normalize` + 从动级联沿用，结构不合法 400 零落盘，409 提示重取；保存后立即生效；
  - TAG 名称补全建议来自 `/api/framework` 的 `systemTags` 与当前 `varsTags` 已用名。
- **包基线模式**（无活跃会话，404 `NO_ACTIVE_SESSION`）：
  - 数据源 = `vars-template.json` / `vars-tags.json`；
  - PUT 经 `parseVarsTemplate` / `parseVarsTags` 对拍校验、失败 400 零落盘、`markStale` 新会话生效；缺文件 GET 回缺省空结构、PUT 创建。
- **编辑器本体两子区**：
  1. **变量模板子区** = 声明树结构编辑：扁平末端五 `valueType`/结构体/结构化数组（引用类型或内联元素结构）新增、声明删除、类型新建/逐字段定义/删除（被数组元素 `{type}` 引用类型拒删）、末端 `formula` 声明编辑/清空（`expr` + `binds` / `union` `terms` = `attach` 子树路径项 + `sys` 系统字段项三勾选）；`character` 域 = 全体角色共享模板、根保留名 `attachtags`/`tags` 保护；**`character`/`world` 根显示并入框架声明分支**（来自 `GET /api/framework`：系统节点带徽记、全部结构操作禁用——只是显示注入，绝不写回保存载荷；与系统键同名的新增拒绝；`formula` 校验按并入后根解析，可绑系统 `number` 末端与只读 `time`）。
  2. **TAG 附加子区** = 声明树节点挂附加条目（`{name/category, level}`，名称下拉给内置系统 TAG 与已有名称建议、自由输入不受限；`character` 根投影同样并入框架声明分支，系统节点可挂附加条目——与服务端 `parseVarsTags` 按并入后根校验口径一致；结构化数组整型 `{tags, array}` 挂载，扇出到元素结构全部末端）。

### 1.5 认知层（原 §5.5）

- **记忆 = 可见事件记录的视角化渲染** + `relations` 人际关系自维护。
- **长期记忆**：各角色 `long_term_memory`（开局 = 世界包角色文件的记忆种子）。
- 记忆压缩与检索：未实现，见 [ROADMAP.md](../ROADMAP.md)。

---

## 2. 运行时架构（原 §9）

- **无状态 activation**：构造只持 `ChatPort` + 档内 `PromptsStore`（每轮激活读档内模板副本）；全量上下文逐调用传入，实例零跨调用缓存。
- **统一角色注入参考面与双黑箱隔离**（`src/application/actorProjection.ts`）：
  - 玩家与 NPC 共享同一套注入与返回参考面：参考面之前（真相、调度、TAG 过滤、可用标记/动作/候选投影）与参考面之后（玩家黑箱 = 前端展示与输入翻译；NPC 黑箱 = 提示词渲染与 LLM 输出）完全零耦合。
  - `buildActorInjectionProjection(truth, parsed, cid, invitation)` 为任意角色产出单源结构化 `ActorInjectionProjection`（`channel` / `contact` / `confirm` / `wake` / `actions` / `abilities`）：
    - NPC 侧由 `activationContexts.ts` 角色组装源（含 `available_outputs`）直接消费；
    - 玩家侧随 `snapshot` / `transition` 下行 `actorView`（`web/session-store.js` 持有，`play-input.js` / `actions-panel*` / `play.js` 纯消费，前端不重算可见性、时钟、能力门控或候选集）；
    - HTTP `/api/actions` 复用同一单源出口。
- **统一效果规划器**（`src/application/`）：正常输出与编辑重放同一入口——`planActorDecision`（玩家/NPC/编辑统一：工作集/`relations`/`acted`/邀请应答/全部标记）/ `planGmAdjudication`（`deltas`/`durations`/`location`/复位/组派生/事件 commit/工作集清算）/ `applyScheduleSetup`（轮首 `setup` 段落账）。只变异 `draft` 并返回 `changes`，永不直接持久化。
- **`SessionCoordinator` = 单一命令协调器**：唯一串行 mutation 入口（含 new/load）——`SessionCommand` 分发 + 串行队列 + `busy` 闸 + `baseRevision` 乐观并发校验（409）+ `rollback_and_continue` 复合命令 + `stop` 队列外中止 + 配置热应用转发；会话切换 = `dispose` 旧会话 + `epoch` 递增，旧会话晚到结果丢弃。
- **状态同步**：`onCommit` → `transition` 单条增量广播（引用比较求差）；`snapshot` 用于重连单播/会话切换广播。WS 入站协议唯一权威 = `src/contracts/protocol.ts`，前端唯一适配器 = `web/protocol.js`（契约测试对拍）。
- **配置事务**（`src/application/configService.ts`）：用户三资源（`secrets`/`api-presets`/`settings`）的全部修改走 `baseConfigRevision` 乐观并发闸 → 草稿 → 解析三 activation（失败零落盘）→ 原子保存 → 同一份 `resolved` 热应用运行中会话（原地更新 adapter 与滑窗/GM 间隔；失败回滚资源文件）。`world`/`character` 域新会话生效。
- **接入边界**：HTTP 与 WS upgrade 统一过 `src/server/accessControl.ts` 纯判定（Host 白名单——loopback 默认放行；WS Origin 须匹配 Host；`ipWhitelist` 非空必命中），拒绝 → 403。
- **双前端**：CLI 与 WebUI 各是 Display 接口的一个实现，同经 Coordinator 发命令，`GameSession` 不感知前端。
