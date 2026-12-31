# 改动指向地图：脚本与测试套件（scripts/ · test/）

> 所属：[总路由](../CODEINDEX.md) ｜ 分层：[core](./core.md) · [truth-and-resources](./truth-and-resources.md) · [application](./application.md) · [server](./server.md) · [web](./web.md) · **tests-and-scripts**

## scripts/

| 路径 | 职责 | IO | 依赖方向 |
|---|---|---|---|
| `check-dependencies.ts` | 依赖审计：禁边/传递依赖/import 循环（TS Compiler API） | 读 src | 独立脚本 |
| `run-suite.ts` | 测试套件 runner（读 test-suites.json，spawn node --test） | 进程 | 独立脚本 |
| `gen-variables-doc.ts` | 生成式变量手册：从系统声明与字段策略表生成 `docs/VARIABLES.md`（四类节点/末端三属性/框架字段表/路径语法/配方/报错/GM 注入口径）；`--check` 比对磁盘防漂移（`npm run gen:variables`）。 | 读代码常量/写 docs | → vars(systemChar/systemWorld)/node:fs |
| `test-suites.json` | 四层套件清单：unit/contract/application/integration | 无 | — |

## test/

仅登记测试基建与关键回归测试；其余 `*.test.ts` 按被测模块或行为命名，随对应源码定位，不逐一登记。

| 路径 | 职责 |
|---|---|
| `builders/index.ts` | 最小合法内存对象 + overrides（不写盘；buildEvent/buildLoreEntry = 全末端外壳夹具；buildWorldTree/buildSysFile = world 树与 sys.json 夹具；buildActionElement/buildWorldActionsTree = 公共/私有动作完整定义元素夹具（含 id 末端 TAG）、buildSkillElement = 技能元素夹具；测试变量模板声明 character.actions/skills 与 action/skill 类型）；buildTruthStores/buildProjectionHost（投影层/activation 直构造测试的全内存七 Store 与 RenderHost） |
| `fakes/chatPort.ts` | ScriptedChatPort / FakeChatScript（可脚本化 ChatPort 替身）：gmQueue / characterQueues / skillQueues（按 `skill:<cid>`）/ upgradeQueue（`character:<cid>:upgrade`，缺省 choice=null）/ abortAt |
| `fakes/deferredChatPort.ts` | DeferredChatPort（集成测试）：chat() 挂起由测试手动 resolve/reject，abort → LLMAbortedError；auto 非空走脚本化快速应答 |
| `harness/tempDir.ts` | 统一临时目录 + 自动清理（Windows rm 重试） |
| `harness/session.ts` | SessionHarness：临时 save/assets（世界包含包内 prompts/ 矩阵全量模板 + placeholders.json 拷贝 + `lores/default.json` + incident.json 突发公式默认配置 + 变量体系文件：vars-template 测试模板（setupWorld 可覆盖）/vars-tags 空结构（可经 opts.varsTags 覆盖 cid 类作用域）/effects 注册表（setupWorld 可传，缺省空）；opts.actions 定义表按 id 并入 world.json 的 actions 元素；CharSpec.vars 注入 manifest 初始变量树（可写私有 actions/skills，缺省 attachtags [aud, vis] 感知基线）、CharSpec.level/upgraded 控制未兑现等级（缺省 upgraded=level））+ fake LLM（四 kind 同端口 + skill/upgrade 队列）+ 队列骰子装配 |
| `harness/server.ts` | serverHarness：tempDir + fake SessionFactory（真实 GameSession + DeferredChatPort）+ startServer 注入（port 0 + 临时 UserDirectories/configFile，不触碰真实用户数据）+ 真实 ws 客户端 helper（消息全录 + waitFor 谓词等待） |
| `harness/legacyConfigResolver.ts` | 旧版 config.json 分层解析（resolveAgentConfigs）对拍基准（纯函数零 IO，仅迁移等价性测试消费） |
| `incident.test.ts` | 突发公式单测：D 双算法/f(D)/g(T) 锚点、p恶性 clamp、程度区间、evaluateIncident 逐组投骰与多组取高 |
| `formula.test.ts` | 公式求值器单测：优先级/^右结合/一元负号/函数库/骰子项顺序消费/语法与未知变量报错 |
| `categoryArrays.test.ts` | 数组分类与有界数组单测：模板分类注册（world/character 双根、元素 category 形状、嵌套与同根重名拒装、maxItems/overflow 成对、未声明分类的模板行为不变）、normalize 容量与分类成员不变量、按分类插入（reject/evict-oldest/容量 1/无上限/未知分类与未知 cid/空注册表/required/脏数据超容量/跨根独立/非法元素不落账）、元素/末端级写入的祖先数组预校验（末端改分类、元素换对象、越界/稀疏写入） |
| `varTreeModel.test.ts` | web 树状变量编辑器数据核心单测：视图模型（time 系统分支过滤、系统分支投影（relations = 结构化数组按下标投影）、系统调度字段只读、从动判定）、系统末端写值（clamp/initiative 整体写回/relations 元素字段/long_term_memory）、末端写值/tags 编辑（含 `键[下标]` 路径与侧车重映射）、结构化数组元素增删、附加来源 tags 合并显示（`[*]` 通配）与零泄漏红线、保存载荷 |
| `placeholderPathModel.test.ts` | web 占位符引用寻路/source 推导与 chip 序列化单测：splitPathCalls/joinPathTokens 往返（文本/路径/brace 边界）、buildRefMenu 顶层两大类（路径 = 落盘四根容器逐级/数组/tag_list 值与 .tags 双末端/characters 根 cid 轴、world/character 系统声明分支并入、类型引用内联与成环护断；程序 = 组装源 → content/owner 两末端）、expandArray `[*]`/下标/cid 段展开、deriveEntrySource（纯落盘根/无路径 = undefined、单一组装源推得、混源与混落盘根抛错） |
| `characterPerception.test.ts` | 「角色感知」全链契约（内存真相零 IO）：vars-tags 附加（根级 {cid 类@1} 兜底 + cid 末端 {角色感知@1, cid 类@2} + name/location {cid 类@1}，cid 类按属主分发）→ 投影读取期合并 → characters 根全量遍历 → 引擎逐末端过滤 → matched 分支精确匹配（自 = [cid, 角色感知] 标注「←这是你自己」/ 他 = [角色感知] 平列 / 后台角色 fappear 不可见 / GM 权重 6 全量无标注）；name/location 只见自身（cast 保护）；cid 系统末端建角物化（fromManifests/ensurePlayer）与 deltas/varWrite 拒写 |
| `privateActions.test.ts` | 私有动作与按名称解析回归：角色 vars.actions 编译（严格八键/未声明拒绝/同来源重名拒绝/多出 target 拒）、作用域名字唯一（私有×公共重名拒装、跨角色私有同名允许）、readActionScope 目录组成（公共按 TAG 过滤 ∪ 私有恒可见、按名称私有优先）、玩家 panel 作用域、marker.action 名称结算、私有定义随直编/回溯落账 |
| `skillFlow.test.ts` | 技能线（5b-4b）集成：玩家升级步 → 技能生成 → 校验 → 二次选择 → 选中技能/同名动作与加点、upgraded 同一步一次提交（result 留 skills 摘要 + dialogue）；多轮子对话（按 current−upgraded 连续 n 轮，后续轮生成/选择显式携带前几轮候选与最终选择）、放弃、校验失败重试一次、两次失败 = 该轮不做技能（加点照常、note 记原因）、skillOptions=0 跳过；私有动作经 private_action_catalog 注入角色提示词且按 cid 类 TAG 作用域只自身可见 |
| `skillDialogue.test.ts` | 升级子对话（应用层）：玩家选择走 Display.skillChoice（不调 character.upgrade），技能与加点同步落账；回滚到升级步改选择并 applyUpgradeDialogue（step-edit：反向旧技能段 → 重放 → 一次提交，不新增 seq，续跑不重复追加）；重新生成走预览副本不写 live；轮数不符/选择不在候选内/玩家调 NPC 契约的拒绝路径 |
| `webDisplay.test.ts` | WebDisplay 技能选择交互：skill_choice_request 广播 + resolveSkillChoice 收口 + settled 广播；abort 拒绝 LLMAbortedError；轮次不符/无在途拒绝；重连 resend 同一条请求 |
| `webPlayInput.test.ts` | 游玩页输入区（fake element 桩，无 jsdom）：relations 条目组装与发送后清空；联系表单工具下拉只列玩家 tools（status.playerCid 优先、否则 isPlayer）、目标候选 = 工具 list ∩ knownChars（排除自己、@ 归一）、payload `{type:"contact", tool, targets}` 与 chip 文案、无工具/空 list 空态不产出 marker |
| `incidentFlow.test.ts` | 突发管线集成（SessionHarness）：命中 → incident 步归档 → 目标组 timer 对齐 → 角色/GM 两侧当前场景注入 → GM 转写后注入消解 → 回溯复活重评 |
| `presence.test.ts` | 在场性 TAG 化契约（全内存）：appearance 程序维护四时点（弹出/结算/入组含远程按组籍/异地频道 leave + 回溯还原）+ vars 源全量遍历与 fappear 虚拟挂载四档可见性（权重 0 不见后台/权重 6 恒见/持 fappear 纯名可见/权重 5 全知不见、不落盘不污染前台） |
| `perceptionDegrade.test.ts` | 失聪降级集成（P2-3 出口，测试夹具占位符）：内容挂 aud 1 级 + vis 2 级，读者全持/只持 vis/皆无 → 三档文案，matched 并集精确匹配分支 |
| `workingSetVisibility.test.ts` | 频道/地点可见域集成（测试夹具占位符）：字段 A/B/缺省 × 频道内（持频道 + channel_methods）/同地不在频道（不获得 A/V，字段 A 不放行侧保底）/失聪读者（发言 OR 放行、matched=[location,vis] 降级分支、内容不泄露） |
| `markerNotices.test.ts` | 标记通知注入集成（P2-3 出口）：leave/contact 消费点生成通知条目（载荷纯参数无文本、contact 携 tool/methods、tags 焊死映射、confirm/wake 不生成）、同 type 固定 ID 复用、投影重建逐字节一致（contact 经解析器重建）、按 tags 过滤注入（持 vis 者见/目标归属命中）、GM 清算即消亡、GM 恒见 |
| `wakeFlow.test.ts` | wake 唤醒集成（SessionHarness）：同地后台角色被唤醒 → 投影立即激活应答（无 GM 步、无通知条目）→ 接受并入邀请者组（timer=clock/appearance/acted、无频道）/ 拒绝恢复 preWakeTimer（group 不变、回后台、不碰频道）；唤醒步 result.wake 留存 preWakeTimer、应答步注入 incoming_wake |
| `directive.test.ts` | 指令条目（上帝/写作指令，P2-4 出口）：条目 schema 与同 mode 固定 ID 复用（后来者居上）、场景/台词渲染跳过、投影读者轴供给（god_directive 仅 GM / writing_directive 仅正文 / 角色恒空）、GM 清算豁免与 narrativity=skip 全清两分支、正文步提交清除残留；SessionHarness 全链——一轮内 GM messages 含玩家言行与上帝指令不含写作指令、prose messages 含玩家言行与写作指令不含上帝指令、角色 activation 两者皆无、正文步提交后工作集指令条目已清除 |
| `derivedCascade.test.ts` | 从动级联集成（SessionHarness）：装备穿脱 tags 池同步 + 数组内从动末端元素枚举、GM delta `键[数字]` 下标写元素末端、expr 公式同 commit 重算（VarChange 齐）、直编回归计算值、回溯随 changes 反转还原、模板依赖成环拒装 |
| `httpEnvelope.test.ts` | HTTP envelope 集成测试：真实 HTTP 逐端点 envelope 形状 + 状态码矩阵（400/404/405+Allow/409/500 故障注入）+ HTTP mutation 成功恰一条 transition/失败无广播 |
| `webUiComponents.test.ts` | 通用组件库单元测试（unit 层，fake DOM 零 IO）：覆盖 13 类组件关键状态、事件、禁用态、Tabs 键盘切换、Modal 焦点陷阱与 Esc 关闭、Tree 展开折叠、Table 空态回退、ErrorState 校验详情 |
| `webShell.test.ts` | 应用壳单元测试（unit 层，fake DOM + fake storage 零 IO）：`deriveShellStatus` 全状态派生、`createAppShell` 两级导航（主菜单全屏 `.is-home` + 6 页签工作区 + `.shell-back-home`）、顶栏与侧栏主题钮同步、折叠持久化、窄屏抽屉与 Esc 关闭、游玩页 `.content-play` 切换 |
| `webCssTokensContract.test.ts` | CSS 令牌与契约守护测试（contract 层）：`web/tokens.css` 亮/暗双模式核心令牌完整、其余 `web/**/*.css` 零裸色值、`web/index.html` 三层样式引入序、23 个冻结状态栏类名存在性 |
| `webPlayLayout.test.ts` | 游玩页布局与状态单元测试（unit 层，fake DOM 零 IO）：`derivePlayBanner` / `isPlayEmpty` 全状态派生、流区空态自动显隐与松钉回底回调、侧栏页签高亮与 `initialView`、动作面板嵌入与已选摘要、升级弹窗 `createModal` 行为 |
| `webResizer.test.ts` | 分区拖动柄单元测试（unit 层，fake DOM + fake storage 零 IO）：横/纵拖动增量与 direction、min/max 钳制、双击恢复默认、localStorage 读写容错、键盘方向键微调与 dispose 清理 |
| `webVarCanvas.test.ts` | 变量结构思维导图画布单元测试（unit 层，fake DOM 零 IO）：三视图投影、7 类节点类型边框色分类（统一数组 5 元素与键值字典）、自动树排版无重叠、折叠与系统字段过滤、拖动位置偏移（连带子树/单节点）与自动整理、重命名与改型清空二次确认、字典 `keys` 编辑、`{tags,map}` 整型挂载与节点旁浮层菜单交互 |
| `webSessionsHome.test.ts` | 主页与会话页单元测试（unit 层，fake DOM 零 IO）：主菜单 5 格 `.home-menu-card` 导航与配置警告态、Hero 续玩卡、世界包陈列架、会话页按包折叠分组与 `packDiff` 徽记、删除活跃会话二次确认 |
| `webOverflowPanel.test.ts` | 游玩页溢出策略面板单元测试（unit 层，fake DOM 零 IO）：`ask-oldest`/`force-choose`（无跳过钮）/`ask-choose` 三种交互面板渲染、状态流转与 `overflow_choice` 命令提交 |
| `llmProtocols.test.ts` | 多原生协议 LLM 适配单元测试（unit 层，fake fetch 零网络）：OpenAI 兼容 / Anthropic Claude / Google Gemini & Vertex AI 请求组装、SSE 解析、思维链与缓存统计、四态认证、反向代理与 `isLlmModelId` 过滤 |
| `abilities.test.ts` | 行动能力体系单元测试（unit 层，零 IO）：`abilities.json` 注册表解析、`ability_list`/`has_abilities`（`attachabilities`/`removeabilities`/`ban`）级联、`varWrite` 双通道校验与清洗、动作 `required_abilities` TAG 后二次纯与过滤及执行期硬拒、`actorProjection.abilities` 全通道联动、`validateDecisionAbilities` 返回侧矩阵（含沉默/定身/仅 `inner`/空决策/`action` 标记独立门控）与 `CharacterActivation` 结构化纠错重试 |
| `instanceGenerator.test.ts` | 通用结构化实例生成单元测试（unit 层，零 IO）：`GenerateOpRequestSchema`/`AdjudicationPackageSchema` 契约校验、`summarizeTypeSchema`（嵌套类型/防环/`derived`/`active_when`/白名单）、`resolveGenerateTarget`（array/map/container 兼容与错配拒绝）、`validateGeneratedInstances`/`applyGeneratedInstances`（嵌套类型全量归一化与必填校验、白名单拦截、`with_action` 动作编译与作用域重名拦截）与 `SkillActivation.generateInstances`（双读者投影与重试） |
| `instanceGenerateFlow.test.ts` | 通用结构化实例生成应用流测试（application 层，`SessionHarness`）：GM 裁决包先 `char_ops` 建角再 `generate_ops` 向新角色发物带动作与世界悬赏、多世界书基准参考注入、校验失败自动重试、`rollbackToSeq` 精确回滚、中途 Abort 零状态泄漏、`executeGenerateOp` 独立入口与既有升级技能流 100% 回归兼容 |
| `openingsModel.test.ts` | 开场白纯逻辑模型单元测试（unit 层，零 IO）：`web/views/openings-model.js` 的增删改排序、ID 去重/非空白校验、初始事件与 TAG 等级校验、脏态比对、序列化与预览摘要 |
| `openingsFlow.test.ts` | 开场白全链路测试（integration 层）：`GET/PUT /api/worlds/:setId/openings`（200/400 零落盘/404）、新建会话默认选首套/指定 ID/`openingId: null`/不存在 ID 拒装、`seq: 0` 开场归档与初始事件落盘、历史首轮独立与正文滑窗可见、回滚保留开场白与事件 ID 水位正常接续 |
| `maps.test.ts` | 坐标地图契约与空间几何引擎单元测试（unit 层，零 IO）：覆盖 `parseMapsRegistry`（多级嵌套/成环/悬空引用/非法底图路径）、`isPointInPolygon`（内部/外部/边上/顶点/凹多边形）、`findContainingRegions`（深度优先与面积最小）、`resolveLocationEffectiveLevel`（显式 vs 继承）、`distanceBetween`、`resolveCharacterMapPosition`（坐标/地点名回退）、`scaffoldMapBindingsIntoTemplate`（不覆盖已有声明）与可选标签微调契约（`labelOffset` 负偏移/有限数校验、`labelHidden` 布尔校验、旧数据向后兼容） |
| `mapsApi.test.ts` | 坐标地图全链路集成测试（integration 层）：覆盖 `GET/PUT /api/worlds/:setId/maps`（200/400 零落盘）、底图资产上传（PNG/JPEG/WebP 魔数校验/伪装拒绝/超 10MB 拒绝/原始流读取/删除清理）、`POST .../scaffold-template`、新会话存档 v46 入档、`map_context` 占位符向 GM 与角色注入与迷雾隔离、`GET /api/session/map`（`realistic` vs `omniscient`） |
| `mapsModel.test.ts` | 坐标地图前端纯逻辑与查看器单元测试（unit 层，零 IO）：覆盖 `web/views/maps-model.js` 地图/区域/道路/地点 CRUD、`makeRectPolygon`/`polylineToSvgPoints`/`polylineMidpoint`、删除父区域联动清理、`parentId` 成环拦截、道路顶点数/`segmentFactors`/动态规则/所需能力校验、地图层级 `getDescendantMapIds` 防环与父子联动清理、全局 `travel` 配置更新与往返序列化、`computeClientRegionLevelPreview` 继承计算、区域/道路/地点 `labelOffset`（`null` 清除）与 `labelHidden` 归一化/更新/校验/序列化往返、区域多边形顶点原子操作 `moveRegionVertex`/`insertRegionVertex`（下标与坐标钳制）/`deleteRegionVertex`（3 顶点下限拒删）/`translateRegionPolygon`（含贴边整体包围盒钳制不变形），以及 `subscribe` 通知、`pushHistorySnapshot`/`undo`/`redo`/`canUndo`/`canRedo`/`clearHistory` 历史栈（数据/绑定/旅途配置/选中状态恢复、基线脏态对比、分支清空重做、50 步容量上限、`load`/`reset` 清空）；另含 `web/views/map-viewer.js` 空态/有图展示/模式切换/道路渲染（单向箭头与禁行虚线）/在途轨迹/父子图跳转与路线预览成功·失败；图层菜单开关（道路名称、区域边界）、标签分级渲染与道路名悬停浮现、缩放条/滚轮锚点缩放/重置、比例尺随视口刷新与 ≥4px 拖拽阈值极简 DOM 桩测试 |
| `mapGeometry.test.ts` | 地图纯几何、多边形校验与通用吸附单元测试（unit 层，零 IO）：覆盖 `web/views/map-geometry.js` 的 `polygonSignedArea`/`polygonArea`（凸/凹、反向绕向、退化点列）、`segmentsProperlyIntersect`（真正交叉、共线重叠、分离、共享端点/纯端点接触）、`isPolygonSelfIntersecting`（凸/凹通过、蝴蝶结自交、相邻边折返折叠、非相邻边接触）、`validateRegionPolygonGeometry`（正常凸/凹通过、自交/零面积/面积过小/顶点不足中文告警与 `minArea` 选项）、`projectPointOntoSegment`（内部垂足、端点钳制、斜线与退化线段）、`snapPointToMapTargets`（顶点吸附、边线投影吸附、顶点优先于边线、阈值外不吸附、自定义阈值与空目标） |
| `mapLabelLayout.test.ts` | 地图标签防重叠、图层显隐与画布视口纯逻辑单元测试（unit 层，零 IO）：覆盖默认图层配置与合并、文字估算/截断/包围盒钳制、视口钳制、锚点缩放不变性、`xMidYMid meet` 留白与缩放平移下的客户端坐标换算、显示比例；高密度 1920×1080（15 区域 + 9 道路 + 22 地点，含父子层级与贴边点 `(20,145)`/`(1890,1050)`）下可见地点与叶区域标签不裁切、不压右下坐标预留区、互不重叠；视觉层级（父区域水印、选中/悬停提升）、道路名默认隐藏与悬停/图层开启出现、归一化切线角、`labelOffset` 显式偏移与 `labelHidden` 显隐及图层开关 |
| `mapTravel.test.ts` | 地图扩展契约、动态规则、双模式寻路、插值与相遇单元测试（unit 层，零 IO）：覆盖 `maps.ts` 扩展契约与跨字段校验（道路/层级/旅途配置/能力登记）、动态规则与属性优先级解析（`location/road > small region > large region`）、群体通行判定（区域全员能力、道路/地点全员能力 + TAG 至少一人）、移速计算、`straight` 与 `road`（Dijkstra）双模式寻路、`sampleTravelAtClock` 时钟插值与 `findEarliestEncounter` 精确接近相遇检测 |
| `mapTravelRuntime.test.ts` | 地图旅途全链路运行时测试（application 层，`SessionHarness`）：覆盖 `Character.travel` 状态持久化与原子 `VarChange` 回溯、GM `travels` 校验与执行（能力阻断/密道 TAG 放行与绕路/`timer` 覆盖与父子地图切换）、时钟推进与途中插值（抵达恢复地点名并合组）、`encounter_tick` 精确接近相遇与异室/跨图防误报、旅途平和唤醒（`peaceful: true` 无恶性判定）以及 `projectMapView`/`renderMapContextEntries`/`previewMapRoute` 密道迷雾与实时插值、区域/道路/地点 `labelOffset` 拷贝与 `labelHidden` 投影透传 |
| `diceBonus.test.ts` | 受限骰子表达式、`roll_expr` 公式函数与 `dice_sum` 从动算子单元测试（unit 层，零 IO）：覆盖 `parseDiceExpr`/`formatDiceExpr`/`normalizeDiceExpr`/`rollDiceExpr`（合并升序、负项抵消、倍率仅乘骰数不乘常数、零掷骰与 `RollRecord` 追踪）、`roll_expr` 静态 `hasDice` 与短路免掷骰、`dice_sum` 直接末端/结构化条目/`map` 键自动匹配/能力交集过滤/`ref`·`enabled`·`active_when` 级联与模板校验闸 |
| `actionDiceBonus.test.ts` | 动作 `matched.<relPath>` 能力分流与 `roll_expr` 端到端测试（unit 层，全内存零 IO）：覆盖多装备/状态附加骰（近战/武器/施法/通用混合）按动作 `required_abilities` 实时分流无重复叠加、暴击倍率仅翻倍骰数而平直修正不变、`RollRecord` 精确追踪、`matched.*` 静态非 `dice_sum` 拦截与 `{matched.*}`/`${matched.*}` 通知插值 |
| `playerOverrides.test.ts` | 开局主角覆写契约与安全合并单元测试（unit 层，零 IO）：覆盖 `PlayerOverridesSchema`、`validatePlayerOverridePath` 与 `applyPlayerOverridesToManifest`（合法框架/作者路径写入、`bonus` 延迟写、`avatar` 设值/清空，以及 `program`/`omniscience`/`avatar` 走 `vars`/从动公式/未声明路径/非法类型拦截） |
| `creationHost.test.ts` | 开局创角宿主纯逻辑与桩 DOM 桥接单元测试（unit 层，零 IO）：覆盖 `creation-host-model.js` 状态规范化/高度钳制/`init` 与 `playerOverrides` 构造，以及 `creation-host.js` 隔离 iframe 挂载、`ofair:creation:*` 双向 `postMessage`（异源忽略/`ready`/`state`/`resize`/`pick-avatar` 剪裁器确认与取消）与切世界包竞态隔离 |
| `playerCreation.integration.test.ts` | 开局主角覆写与世界包创角路由端到端测试（integration 层）：覆盖 `createGameSession` 带 `playerOverrides`（变量/地图坐标覆写、从动级联、预设头像校验、自定义 `avatarUpload` 隔离落盘 `save/{runId}/avatars/` 不污染世界包、非法载荷拒装）、`GET /api/worlds/:setId/creation-info` 与 `GET /api/worlds/:setId/creation/*assetPath`（嵌套资源、404、防目录穿越与符号链接逃逸）及 WS `new_session` 透传 |
