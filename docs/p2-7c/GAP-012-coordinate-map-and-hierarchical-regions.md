# GAP-012｜基于坐标的地图系统、背景图层与分级区域/地点 level

- **状态**：`fixed`
- **类型**：GAP（① 数据契约缺失 / ③ 作者工具 / ⑥ 机制语义）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟 — StarFall 地理与探索讨论）
- **涉及文件**：
  - `src/vars/systemWorld.ts`、`src/vars/systemChar.ts`、`src/types.ts`
  - `src/resources/worldRepository.ts`、`src/application/sessionFactory.ts`、`src/application/activationContexts.ts`
  - `src/server/static.ts`、`src/server/http/routes/worlds.ts`
  - `web/pages/world.js`、`web/pages/play.js`（及新增地图编辑/查看视图）

## 我原本想做什么

为 StarFall 这类具有广袤地理尺度与多层空间结构的世界（大陆 → 国家/月野草原 → 门区/城市 → 哨站/遗迹/具体建筑）提供一套真正的**空间地图工具**：
1. 预置并可视化编辑**基于坐标的地图**，支持导入/填充自定义**背景图层**（底图）；
2. 在地图上建立**分级大小区域与具体地点**（大区域包含子区域与具体坐标点）；
3. 支持在地图上直接为区域和具体地点设置 **`level`**（层级/探索或可见门槛），且大区域的 `level` 可直接作为 **GM 生成或裁决区域内具体地点时的参考基准**。

## 卡在哪

1. **地点只有扁平字符串**：现行 `location = {name, level}` 是单层纯字符串，没有坐标、没有大区域→子区域→具体地点的包含层级，也无法表达两点之间的相对位置与距离。
2. **无地图数据契约与底图资产通道**：世界包没有地图定义文件、坐标/多边形/节点结构与底图图片通道。
3. **无地图编辑与参考注入**：作者页没有基于坐标的地图编辑器；GM 在玩家探索新地点时缺乏“所在大区域的坐标/地形/默认 `level`”结构化参考，容易随口编出前后矛盾的地理与难度/可见级别。

## 创作者工具化思路（已讨论收敛）

- **世界包坐标地图资产与路径绑定（联动 `GAP-023`）**：支持预置一张或多张带坐标系与可选背景图层的地图数据（支持多级区域范围 + 具体地点坐标点），随世界包保存并入档；角色侧坐标与分层区域字段不写死为全局系统字段，而是仿照 `progression.json` 的 `expPath` 走**路径绑定**（默认指向 `location.x` / `location.y` / `location.region`，依托 `GAP-023` 直接作为 `location` 沿途分叉扩展，并在启用地图时提供一键补入脚手架），不启用地图的轻度卡保持零字段负担。
- **分级区域与 `level` 继承/参考**：
  - 区域与具体地点均带 `level`（及可选描述/附加 TAG）；
  - 当角色处于某大区域内或 GM 需要临时派生新具体地点时，大区域的 `level` 与元数据可经占位符注入给 GM 作为权威参考基准。
- **WebUI 地图编辑器（作者侧）与查看器（游玩侧）**：
  - 作者侧支持上传/填充背景底图、在坐标系上圈定/编辑大区域、放置具体地点节点并设置各自 `level`；
  - 游玩侧可在侧栏/弹窗查看当前所处区域与已探索地点（复用 TAG 可见性实现迷雾/未知区域隔离）。

## 临时绕法

目前只能把地理格局全写在世界书文本里，靠扁平的 `location.name` 字符串手动对齐，GM 与玩家都无法直观感知空间位置与大区域层级。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：分两批落地完整的坐标地图系统、底图资产管理、分级区域与 `level` 继承以及 WebUI 编辑/查看闭环：
  - Batch 1（后端契约、空间引擎与 API，`sys.json` v46）：新增 `src/vars/maps.ts`（`MapsRegistrySchema`、安全底图校验、多边形包含/面积/层级链/有效 `level` 继承、距离计算、角色位置解析与模板脚手架）与 `src/application/mapProjection.ts`（`projectMapView` 拟真迷雾/全知视图与 `map_context` 占位符注入）；`worldRepository.ts` 支持 `maps.json` 与 `maps/` 10MB 魔数校验底图 CRUD；`routes/worlds.ts` 新增 `GET/PUT /api/worlds/:setId/maps`、`POST .../scaffold-template`、`POST/GET/DELETE .../map-assets`；`routes/activeSession.ts` 新增 `GET /api/session/map?mode=realistic|omniscient`；附 `test/maps.test.ts` 与 `test/mapsApi.test.ts`。
  - Batch 2（WebUI 作者侧编辑器、游玩侧查看器与单测文档收口）：新增纯逻辑模型 `web/views/maps-model.js`（+ `.d.ts`）、世界页画布编辑器 `web/views/maps-editor.js`（接入 `web/pages/world.js` 第 7 个子工作区「地图」，含矩形/多边形绘制、地点拖拽、底图上传/管理、防成环父区域下拉、顶点表、继承 `level` 预览、路径绑定与一键模板脚手架刷新变量结构面板、纳入脏态守卫）、游玩侧只读地图查看器 `web/views/map-viewer.js`（接入 `web/pages/play.js` 顶栏「地图」入口，跟随状态栏拟真/全知模式并支持切换与空态）、`web/style.css` 全 `--of-*` 令牌样式及移动端响应式规则，附零 IO 单测 `test/mapsModel.test.ts`。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §5.3（坐标地图数据契约、底图资产校验、v46、`map_context` 与 API）、§10.4（世界页「地图」子工作区与游玩页只读地图查看器）；同步更新 `docs/GLOSSARY.md`（`Coordinate Map` / `Hierarchical Regions`）与 `docs/CODEINDEX.md`。
- **关联提交**：Batch 1 PR #19 `068e8da`；Batch 2 PR #20（分支 `feat/coordinate-map-ui`）。
