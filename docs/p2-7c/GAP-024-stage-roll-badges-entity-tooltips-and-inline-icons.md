# GAP-024｜主舞台掷骰溯源角标、文本实体悬浮介绍卡与内联图标渲染

- **状态**：`fixed`
- **类型**：GAP（③ 作者工具 / ① 数据契约缺失）
- **严重度**：P2
- **发现阶段**：阶段 1（模拟 — 主舞台阅读体验、检定可视性与生图拓展讨论）
- **涉及文件**：
  - `src/shared/dice.ts`、`src/shared/formula.ts`、`src/application/actionEffects.ts`、`src/application/actorEffects.ts`、`src/application/gmEffects.ts`
  - `src/server/ws-protocol.ts`、`src/server/static.ts`
  - `web/ui/overlays.js`、`web/pages/play.js`、`web/views/status-panel.js`、`web/components.css`

## 我原本想做什么

提升游玩主舞台的 CRPG 式信息密度与沉浸感，同时保持对核心逻辑与 LLM 零入侵：
1. **掷骰检定角标与悬浮明细**：凡发生真实投掷的步骤/卡片，在主舞台滚动区的卡片内或旁侧渲染一枚骰子图标角标，鼠标悬浮即展开本次检定公式、各颗骰点、优势取舍、加值与通过/失败结果；
2. **叙事文本实体高亮与悬浮介绍卡**：角色言行、GM 事件或正文中提及某件装备、物品、技能、角色、地点或国家（且在玩家状态栏/可见视图中有介绍区域）时，文本自动以下划线或柔和高亮呈现，鼠标移上即浮动展示对应的介绍卡；
3. **通用内联图标与未来生图无缝接入**：若某实体配置或由未来生图功能生成了图标/图片资产，主舞台渲染期自动将文本无侵入装饰为「`[图标] 魔法石`」，不要求 LLM 在正文里手写任何图标标记。

## 卡在哪

1. **掷骰缺少结构化溯源记录**：现行 `rollDice` 与 `actionEffects` 仅返回最终聚合数值，未采集单次投掷的原始公式、逐骰点数与 `gate` 判定结果，前端无法渲染检定详情。
2. **主舞台文本为纯文本渲染**：尚未对接 `GAP-020` 玩家可见视图构建前端实体高亮词典与悬浮状态栏介绍卡复用通道。
3. **缺少通用实体图标约定**：除角色 `avatar`（`GAP-003`）外，物品/技能/状态/地点等实体缺少统一的 `icon` 资产展示约定与内联渲染层。

## 创作者工具化思路（已讨论收敛）

1. **统一 `rollDice` 只读追踪器（依赖 `GAP-022`）**：
   - 在收口后的 `src/shared/dice.ts`（及动作阶段/先攻/突发/豁免/加点调用点）接入可选只读 `RollTraceCollector`，采集轻量 `RollRecord[]`（`source`、`label`、`formula`、`rolls`、`kept`、`total`、`gate?`）；
   - 作为纯展示旁路元数据随步骤推送给前端（**不进入 LLM 提示词**、不污染真相回滚）；前端在含 `rolls` 的主舞台卡片渲染骰子角标，经 `web/ui/overlays.js` 悬浮展示检定过程。
2. **前端实体自动识别 + TAG 安全悬浮介绍卡（依赖 `GAP-020`）**：
   - **真相文本保持 100% 纯自然语言**：严禁让 LLM 手写 `[魔法石_icon]` 等标记；
   - 前端仅从 `GAP-020` 统一注入参考面下发给**玩家当前已过 TAG 过滤的可见视图**动态构建「可见实体词典（名称/别名 → 介绍卡视图 + 可选 `icon`）」；
   - 对言行、GM 事件与正文做最长匹配高亮（避开代码块，支持前端总开关），悬浮时直接复用状态栏介绍区组件展示卡片；因数据源已过 TAG 过滤，未认知的实体既不会高亮，也绝不会在悬浮卡中剧透未解锁字段（如隐藏附魔）。
3. **通用实体 `icon` 资产槽与未来生图零耦合（联动 `GAP-003`）**：
   - 约定任意实体类型均可声明可选 `icon` 资产路径（指向世界包图标目录或档内生图产物）；
   - 上述渲染器命中带 `icon` 的可见实体时，自动在高亮文本前插入 `1em` 内联小图标（如 `[魔法石_icon] 魔法石`）；未来接入生图能力后只需写入实体 `icon` 字段即可自动生效，零改提示词与叙事链路。

## 临时绕法

无（目前只能靠玩家自行翻看侧边状态栏或动作通知文字，无法在主舞台就地悬浮查看检定明细与实体卡片）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - 在 `src/shared/dice.ts`（并经 `src/ports.ts` re-export）实现基于不可枚举 `Symbol` 的零侵入只读掷骰追踪器（`RollRecord`/`RollSource`/`RollGateOutcome`/`wrapDicePort`/`withRollContext`/`markRollCollectorIndex`/`annotateRollsSince`），在不改变底层随机序列与确定性的前提下接入动作阶段（`vars`/`gate`/`ops`）、先攻（`actorEffects`/`simulator`）、突发（`incident`）、状态豁免与周期效果（`statusEffects`）及升级随机加点（`upgradeEffects`）；`GameSession` 按步将非空 `rolls` 挂入纯展示旁路字段 `result.rolls`（不进入 LLM 提示词、`EventsStore` 或 `workingset`，且天然随回滚同步），由 `historyProjection.ts` 透传至 `HistoryTurn`。
  - 在 `web/ui/overlays.js`（并经 `web/ui/index.js` re-export）新增通用轻量悬浮卡原语 `createHoverCard`；新建零 DOM 纯逻辑模型 `web/views/stage-enrich-model.js` 实现严格消费 `status.denied` 与拟真/全知视角的 TAG 安全可见实体词典（覆盖角色、技能、持续状态、装备/物品与世界具名条目，剥离 `denied` 隐藏实体与隐藏字段）、跳过围栏/行内代码块的不重叠最长匹配分词、`icons/` 内联图标 URL 解析（联动 Batch 1 受控图标通道）与掷骰明细格式化。
  - 在 `web/views/play-stream.js` 与 `web/pages/play.js` 集成四类步骤卡片的骰子角标（`.stage-roll-badge`）与悬浮明细、定稿叙事文本实体高亮/悬浮介绍卡/`1em` 内联图标（真相文本保持 100% 纯自然语言、零 `innerHTML`、`alt=""` 不污染纯文本、加载失败自动移除），并新增顶栏「词条」开关（持久化 `ofair.stageEnrich`）与 `statusMode` 实时联动。
  - 补齐单测 `test/rollTrace.test.ts`、`test/stageEnrich.test.ts`。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4 / §5.2 / §10.1 / §10.2、`docs/GLOSSARY.md`、`docs/CODEINDEX.md`
- **关联提交**：Wave 5B Batch 1 PR #21 (`c880528`) + Batch 3 (`feat/wave5b-roll-badges-tooltips`)
