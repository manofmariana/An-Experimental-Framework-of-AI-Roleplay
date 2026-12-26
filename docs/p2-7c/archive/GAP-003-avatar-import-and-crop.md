# GAP-003｜不支持角色图片头像的导入、剪裁与展示

- **状态**：`fixed`
- **类型**：GAP（① 数据契约缺失 / ③ 作者工具）
- **严重度**：P2
- **发现阶段**：阶段 1（模拟）
- **涉及文件**：
  - `src/agents/character.ts`（`CharacterManifestSchema`）
  - `src/resources/worldRepository.ts`、`src/resources/runRepository.ts`
  - `src/server/static.ts`、`src/server/http/routes/characters.ts`
  - `web/pages/characters.js`、`web/views/status-panel.js`、`web/views/play-stream.js`、`web/pages/home.js`、`web/style.css`

## 我原本想做什么

在创作角色时直接导入本地图片，在 WebUI 中交互式拖拽、缩放、剪裁出合适的头像并保存到世界包内；游玩过程中在角色列表、状态栏名片与对话卡片上直观展示角色头像，增强叙事代入感与角色辨识度。

## 卡在哪

1. **契约无头像资产通道**：`CharacterManifestSchema` 与档内角色数据结构没有头像引用字段；世界包与服务端没有受控的图片资产目录规范、上传写入接口与静态伺服路由。
2. **缺少前端导入与剪裁工具**：角色页目前只有纯文本档案表单与首字圆标，无法导入本地图片或调整构图剪裁。
3. **游玩视图未消费头像**：流式角色卡片与 CRPG 侧栏名片仅展示纯文字名字或首字，无法渲染角色头像。

## 创作者工具化思路

- **受控世界包图片资产通道**：在世界包下开辟受控头像目录（如 `data/assets/{setId}/avatars/`，新会话可按需引用或随档隔离），由服务端提供带类型/体积校验与路径安全检查的上传、删除与读取端点。
- **零依赖原生 Canvas 剪裁器**：前端用原生 `<canvas>` 实现通用图片导入与 1:1 交互剪裁弹窗（支持拖拽平移、滚轮/滑块缩放、预览圆形/方形效果、导出固定尺寸 WebP/PNG 写回接口），符合无构建、零外部依赖的技术栈约束。
- **全视图平滑降级展示**：角色页卡片、游玩页状态栏名片与流式对话卡片在存在头像时展示图片，未设置或加载失败时平滑回退到现有首字头像。

## 临时绕法

无（目前只能全员使用纯首字头像）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - 抽取零依赖安全图片资产校验模块 `src/shared/imageAsset.ts`（安全文件名校验、扩展名 MIME 映射与 PNG/JPEG/WebP 魔数校验），泛化 `worldRepository.ts` 统一管理世界包 `maps/`（10 MB）、`avatars/`（2 MB）与 `icons/`（512 KB）；新增世界包 CRUD 路由 `/api/worlds/:setId/{avatars,icons}` 及会话侧隔离伺服路由 `GET /api/session/assets/:bucket/:filename`（新会话旁路拷入 `save/{runId}/{avatars,icons}/`，缺失时按 `meta.json.world_set` 回退世界包）。
  - 扩展 `CharacterManifestSchema`、`SYSTEM_CHAR_CHILDREN`、`CHARACTER_FIELD_POLICY` 与 `CharactersStore` 支持可选 `avatar`（可空自由字段，仅安全文件名，不注入 LLM 提示词），存档版本升至 `SAVE_SCHEMA_VERSION = 47`，同步重新生成 `docs/VARIABLES.md`。
  - 新建零依赖原生 `<canvas>` 1:1 交互头像剪裁弹窗与全视图统一渲染器 `web/views/avatar-cropper.js`（拖拽平移、滚轮/滑块缩放、圆/方实时预览、导出 256×256 WebP/PNG Base64，缺失或加载失败平滑回退首字），全面集成至角色页 `characters.js`、状态栏名片与完整详卡 `status-model.js`/`status-panel.js`（拟真模式遵守 `status.denied`）及主舞台玩家/角色/次级单位卡 `play-stream.js`。
  - 补齐单测与集成测试 `test/imageAsset.test.ts`、`test/avatarAssetsApi.test.ts`、`test/avatarCropper.test.ts`。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §5.2 / §10.2 / §10.4、`docs/GLOSSARY.md`、`docs/VARIABLES.md`、`docs/CODEINDEX.md`
- **关联提交**：PR #21 (`c880528`) + PR #22 (`0dad0db`) + Wave 5B 文档收口 PR
