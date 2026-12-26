# GAP-004｜缺乏开场白（开局叙事与多开场）机制

- **状态**：`fixed`
- **类型**：GAP（① 数据契约缺失 / ③ 作者工具 / ⑥ 机制语义）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟）
- **涉及文件**：
  - `src/application/sessionFactory.ts`、`src/application/activationContexts.ts`
  - `src/truth/archive.ts`、`src/truth/events.ts`、`src/truth/saveSchema.ts`
  - `src/resources/worldRepository.ts`
  - `src/server/http/routes/worlds.ts`、`src/server/ws-controller.ts`
  - `web/pages/world.js`、`web/pages/home.js`、`web/pages/play.js`、`web/views/play-stream.js`

## 我原本想做什么

为世界包编写开场白（最好支持多套可选开场，对应不同开局场景/视角/钩子）：玩家新建会话进入游玩页时，主舞台第一时间呈现作者定调的开局正文与场景氛围，同时让首轮激活的角色、GM 与正文连贯承接开场白所确立的既定事实与文风，而不是面对一片空白。

## 卡在哪

1. **新建会话全空启动**：`src/application/sessionFactory.ts` 创建新会话时，`ArchiveStore` 与 `EventsStore` 均为空数组，世界包没有任何开场白资产文件或配置通道。
2. **叙事展示与真相层衔接未定义**：开场白既需要作为首条叙事渲染在游玩页流区（且进入正文滑窗定调文风），也需要明确如何与事件日志/感知 TAG 衔接（例如哪些角色在开局“在场知晓”开场发生了什么），目前没有统一契约。
3. **缺少创作与选开场工具**：世界页没有开场白编辑/多开场管理界面，新建会话弹窗也没有选择开场白的入口。

## 创作者工具化思路

- **世界包开场白契约**：世界包支持可选的开场白配置（如 `openings.json` 或 `opening.json`，支持 1~N 套开场方案，每套含标题、简介、正文文本，及可选的初始事件/可见 TAG 或覆盖初始场景配置）。
- **新会话确定性落账**：新建会话时支持指定选中的开场白（默认首条），将其落为首条可展示的开局正文步（进入游玩页流区与正文滑窗，防首步被误删/回滚到空，或给出清晰边界语义），并把配套初始事件写入 `EventsStore` 供首轮角色/GM 感知。
- **作者编辑与开局选择工具**：作者页提供开场白增删改与预览；主页/会话页「新建会话」时如该包存在多套开场白，提供选择入口。

## 临时绕法

目前只能把开局背景塞进世界书或角色初始记忆，并在开局空屏下由玩家手动输入第一句话硬推开篇，无法呈现作者手写的开局正文与文风锚点。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. 数据契约与仓储：`src/types.ts` 扩展 `EventKindSchema` 支持 `"opening"`，新增 `OpeningEventSchema`/`OpeningGreetingSchema`/`OpeningsFileSchema` 与 `validateOpeningsPayload`（唯一非空白 `id`、非空标题/正文/事件内容、TAG 等级 1–19）；`src/resources/worldRepository.ts` 新增 `OPENINGS_FILE = "openings.json"`、`readOpeningsFile`、`writeOpeningsFile`。
  2. 会话落账与滑窗衔接：`src/truth/validation/saveSet.ts` 放行合法 `seq: 0, kind: "opening"` 归档与事件；`src/application/sessionFactory.ts` 支持 `openingId?: string | null`（省略选首套、`null` 跳过、指定 ID 不存在则拒装），Generation 1 提交前确定性写入 `ArchiveStore`（`seq: 0, kind: "opening"`）与 `EventsStore`（`evt_1..evt_n`、`seq: 0, kind: "opening"`）；`src/application/historyProjection.ts` 将开场白投射为独立 `turn: 0` 并纳入 `proseWindow`/`proseWindowFor`/`proseWindowForRound`/`lastProse`；`src/contracts/protocol.ts`、`src/application/sessionCoordinator.ts`、`src/server/ws-controller.ts` 与 `web/protocol.js`/`.d.ts` 全链路透传 `openingId`；`src/server/http/routes/worlds.ts` 新增 `GET/PUT /api/worlds/:setId/openings`（400 零落盘，成功 `markStale()`）。
  3. WebUI 全链路：新增 `web/views/openings-model.js`（+`.d.ts`）与 `web/views/openings-editor.js`（零 `innerHTML`），在 `web/pages/world.js` 新增「开场白」子工作区并纳入统一脏态守卫；在 `web/pages/home.js`、`web/pages/sessions.js`、`web/pages/play.js` 新建会话弹窗接入异步拉取开场白下拉（默认首套 + 「不使用开场白」）与预览；在 `web/views/play-stream.js` 对 `turn.opening` 渲染专属不可变 `.opening-card`（无回滚/重 roll/删除菜单）；`web/style.css` 新增全部 `--of-*` 令牌样式。
  4. 测试：扩充 `test/history.test.ts`，新增 `test/openingsModel.test.ts`（unit）与 `test/openingsFlow.test.ts`（integration），并登记 `scripts/test-suites.json`。
- **已迁移至 DESIGN.md**：§5.3（`openings.json`、Generation 1 确定性落账、滑窗衔接、回滚保留与 HTTP 端点）与 §10.4（世界页「开场白」子工作区、新建会话弹窗选开场与游玩页 `.opening-card` 渲染）。
- **关联提交**：特性分支 `feat/opening-greetings`（PR #18）。
