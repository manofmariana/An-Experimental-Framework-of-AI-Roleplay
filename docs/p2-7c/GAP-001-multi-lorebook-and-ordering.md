# GAP-001｜不支持多世界书与世界书内部条目排序

- **状态**：`open`
- **类型**：GAP（① 数据契约缺失 / ③ 作者工具 / ④ 提示词与占位符表达力）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟）
- **涉及文件**：
  - `src/types.ts`（`LoreEntrySchema`）
  - `src/truth/loreStore.ts`、`src/truth/lorebook.ts`、`src/truth/generationRepository.ts`
  - `src/resources/worldRepository.ts`、`src/application/sessionFactory.ts`
  - `src/compile/placeholders.ts`、`src/compile/render.ts`
  - `src/server/http/routes/worlds.ts`
  - `web/pages/world.js`、`web/views/placeholder-editor.js`

## 我原本想做什么

按主题/用途拆分多本独立的世界书（例如地理志、阵营设定、魔法规则、隐藏真相、文风规范等），统一放在世界包的一个文件夹下管理；在提示词模板中通过占位符按需调用不同的世界书到不同位置；并在每本世界书内部按深度/顺序精细控制条目的注入先后顺序，直接服务于叙事节奏与提示词结构。

## 卡在哪

1. **单文件单表限制**：世界包目前写死单一文件 `data/assets/{setId}/lores.json`，档内 `LoreStore` 与 `GenerationRepository` 也只维护一份平铺 `entries[]`，无法按书本隔离管理。
2. **占位符无法按书本调用**：`src/compile/placeholders.ts` 中 `LORES_ROOT_DECL` 将 `lores` 根写死为单数组（只能写 `{lores[*].content}`），无法按书本 ID 分别调用并插入到不同提示词模块。
3. **条目无深度/顺序字段与排序工具**：`LoreEntrySchema` 仅含 `{id, content, enabled?}`，缺乏显式的深度/排序语义；世界页只有单本平铺列表，不支持书本管理与内部条目排序。

## 创作者工具化思路

- **统一文件夹存储多世界书**：世界包采用统一目录（如 `data/assets/{setId}/lores/*.json`，每文件一本世界书，文件名即书本 ID；档内 Generation 副本同步保持多书本与可逆 changelog，兼容既有 TAG 逐末端过滤与回溯）。
- **占位符按书本调用**：扩展 `lores` 根路由（如支持按书本 ID 定向遍历或过滤），让作者能在不同提示词模块、不同对象（角色/GM/正文）中灵活编排不同书本的注入位置。
- **书本内条目深度排序**：条目支持显式排序/深度字段（或可控序 + 深度权重），渲染按确定性排序输出；前端世界书工作台提供多书本新建/切换/删除与条目拖拽/深度排序工具。

## 临时绕法

目前只能把所有设定硬塞进同一份 `lores.json` 并用 TAG 勉强区分，再靠手工调整 JSON 数组顺序维持单一注入次序，无法分别插入到提示词的不同段落。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
- **已迁移至 DESIGN.md**：
- **关联提交**：
