# GAP-018｜占位符遍历序重构（按条目 / 按占位符）与自下而上排序（`sortBy`）

- **状态**：`fixed`
- **类型**：GAP（④ 提示词与占位符表达力 / ⑥ 机制语义 / ③ 作者工具）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — 工作集并入角色根与跨角色排序推演）
- **涉及文件**：
  - `src/compile/placeholders.ts`、`src/compile/render.ts`
  - `web/views/placeholder-editor.js`、`web/views/placeholder-path-model.js`

## 我原本想做什么

1. 用更清晰直观的遍历模式取代现行晦涩的「前置（`pre`）/ 后置（`post`）」：
   - **按条目遍历**：每个条目段独立执行遍历，且每个条目段可以各自设置独立的 `sortBy`；
   - **按占位符遍历**：整个占位符共享统一外层遍历与唯一的 `sortBy`，逐实例依次融合输出其内各条目段（如 `workingset[*].dialogue`、`workingset[*].action`、`workingset[*].leave` 按 `characters[*].workingset[*].seq` 交错对齐输出）。
2. 支持跨层级、跨对象的通用排序（如按 `characters[*].workingset[*].seq` 升序排列全部角色的当轮言行通知，或按 `characters[*].items[*].count` 降序排列全部角色的物品并附带输出所属 `characters[*].cid` 与下级子数组）。

## 卡在哪

1. **现行 `order: "post"` 仅融合首位轴**：`src/compile/render.ts` 的 `renderPostGroup` 只预绑定 `axes[0]`（如 `characters[*]`），无法对更深层轴（如 `characters[*].workingset[*]`）做跨角色逐条融合。
2. **缺少通用排序能力与排序元定义**：现行遍历严格按 `Object.keys` / 数组下标顺序输出，既不能按数值/字符串键排序，若采用传统自上而下遍历，在同时引用父级（`characters[*].cid`）与子级排序键（`characters[*].items[*].count`）时会产生“父轴与子轴顺序冲突”。
3. **术语不直观**：`pre`/`post` 难以向作者传达“按条目独立遍历”与“按占位符融合遍历”的真实差异。

## 创作者工具化思路（自下而上排序遍历模型）

1. **双遍历模式取代 `pre`/`post`**：
   - **按条目遍历（`per-entry`）**：各条目段各自维护遍历循环，可为单个条目段单独配置 `sortBy`；
   - **按占位符遍历（`per-placeholder`）**：整个占位符拥有唯一 `sortBy`，按排序后的实例序列逐条融合输出全部条目段。
2. **自下而上（Bottom-Up）切片排序遍历模型**：
   - 给定 `sortBy` 路径（如 `characters[*].items[*].count` 或 `characters[*].workingset[*].seq`，指定比较类型如 `number` / `string` 与升降序），其包含的全部 `[*]` 轴构成预绑定轴集 `sortAxes`；
   - **第一步（沿排序轴切片并全局排序）**：枚举 `sortAxes` 的全部实际存在实例元组（如 `(cid, itemIdx)`），读取各自排序键值并做全局排序；
   - **第二步（切片填充：向上抽取 + 兄弟/下级内层展开）**：将每个已排好序的元组视为一次“切片”（仿佛父节点当下只有这一条实例），把 `sortAxes` 全部预绑定进 `binding`：
     - 引用同级或上级字段（如 `characters[*].cid`、`characters[*].items[*].name`）直接从已绑定 `binding` 抽取，零顺序歧义；
     - 引用更深下级数组/字典（如 `characters[*].items[*].attachtags`）**或已绑定父节点下的兄弟轴**（如 `sortBy` 在 `characters[*].items[*].count`、同条目另引 `characters[*].skills[*].name`）均完全合法无冲突——在当前已锁定 `cid` 的切片内，未绑定轴自动留在内层递归遍历完整输出后，再步入下一切片。
3. **边界与复杂度取舍**：
   - **`cid` 暴露采用方案 1**：`cid` 保持在角色根下，通过模板附加或动态挂感知 TAG（如 `vis`）控制可见性，不引入 `notcid` 容器包装；
   - **`sortBy` 键自身的 TAG 过滤**：防止读者看不见某字段值却通过排序结果反推大小（不可见排序键按缺失处理或排末尾）；
   - **按占位符遍历下的静态段语义**：首尾静态段作为整体前缀/后缀只输出一次，不随每个切片重复输出；
   - **复合排序取舍**：同排序元上的多键 tie-breaker（例如 `items[*]` 先按 `rarity`、同值再按 `count`，仅 comparator 逐键比对）成本极低可一并支持；跨层级的“大轴切片 + 小轴黑箱嵌套排序”（需约束大轴/小轴对象不交叉且小轴限定于直接父节点以下）复杂度较高，暂列为非必要项，待后续实操确有强需求再扩展。

## 临时绕法

目前无法实现跨角色按 `seq` 交错或跨角色按物品 `count` 全局排序，只能依赖硬编码程序组装源（如 `working_set`）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - `src/compile/placeholders.ts`：移除条目段旧 `order` 字段，新增顶层 `traversal`（`per-entry` / `per-placeholder`）与单键/同轴多键 `sortBy`（`{ path, type?, dir? }`），补齐 `normalizeSortSpec`、`resolveChainValueType`、`inferSortKeyType` 及完整编辑期机检（模式归属、组装源禁排、禁 `.tags`、含 `[*]` 轴、多键共轴、`checkChainCompat` 与无 `sortBy` 首位轴一致）。
  - `src/compile/render.ts`：实现双遍历模式与自下而上切片排序引擎（枚举 `sortAxes` → 排序键过当前读者 `evaluateTagFilter` 且不可见/缺失恒排末尾 → 稳定多键排序 → 多轴预绑定切片填充，兄弟/下级未绑定轴内层展开；`per-placeholder` 首尾静态只输出一次，全空切片丢弃）。
  - `src/server/http/routes/prompts.ts` 与 `data/assets/baitan/prompts/placeholders.json`：HTTP 透传 `traversal` / `sortBy`，`baitan` `character_items` 迁为 `traversal: "per-placeholder"`。
  - `web/views/placeholder-path-model.js`（+ `.d.ts`）、`web/views/placeholder-editor.js`、`web/style.css`：新增遍历模式切换、顶层/段级随模式自动切换的 `sortBy` 多键编辑器与剔除 `.tags` 的级联选路器。
  - 测试：`test/placeholderEngine.test.ts`、`test/placeholderPathModel.test.ts`、`test/httpEnvelope.test.ts`、`test/baitanWorld.test.ts` 同步更新并扩充覆盖（全量 2293/2293 通过）。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §7.1（模块化模板与声明式占位符组装）及 `docs/CODEINDEX.md`（`placeholders.ts` / `render.ts` / `placeholder-path-model.js` / `placeholder-editor.js`）。
- **关联提交**：工作区未提交（Wave 2A 完成）
