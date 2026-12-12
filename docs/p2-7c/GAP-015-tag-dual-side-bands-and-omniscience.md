# GAP-015｜TAG 体系正本清源：内容侧 `tags` / 对象侧 `has_tag` 解耦、1–20 级全知硬范围与双全知重构

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ③ 作者工具 / ⑤ 文档与示例）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — 角色双重身份、隐身与 TAG 等级/全知模型审视）
- **涉及文件**：
  - `src/tags/evaluate.ts`、`src/tags/registry.ts`
  - `src/vars/template.ts`、`src/vars/tree.ts`、`src/vars/derived.ts`、`src/vars/systemChar.ts`、`src/vars/progression.ts`
  - `src/truth/charactersStore.ts`、`src/truth/varWrite.ts`、`src/truth/actionCatalog.ts`
  - `src/application/activationContexts.ts`、`src/application/statusbarProjection.ts`
  - `src/compile/placeholders.ts`、`src/compile/render.ts`
  - `web/views/var-decl-model.js`、`web/views/var-canvas-model.js`、`web/views/var-canvas-editor.js`、`web/views/var-tree-editor.js`、`web/views/status-model.js`
  - `docs/DESIGN.md`、`docs/GLOSSARY.md`、`docs/VARIABLES.md`、`docs/adr/`

## 我原本想做什么

1. **解决角色“既是观察主体、又是被观察对象”的双重身份表达**：当角色需要作为被观察对象调整自身可见性时（例如隐身时临时屏蔽角色根下所有内容侧 `vis`、借助角色根模板附加的 `cid@1` 保持自己可见而他人不可见，或挂载额外内容侧识别门槛），不会与角色作为观察主体持有的对象侧 TAG 池重名打架；
2. **明确 TAG 等级的逻辑本质，避免误按语义分类划频段**：让作者清晰理解「同级取或（`∨`）、异级取与（`∧`）」，常规挂载默认落 `1` 级（实践中 `1–5` 级即绰绰有余），不再把不同类别但本应取 `∨` 的认知途径错误拆到不同等级；
3. **理顺并增强双全知体系**：清晰区分世界观内的多档「叙事全知」与框架层的「系统全知」，为叙事全知划定硬范围，避免压缩常规合取槽位。

## 卡在哪

1. **角色双侧 `tags` 命名碰撞与类型不规范**：
   - 角色根目前只有 `attachtags` 和 `tags` 两个**对象侧**字段（均为纯名称数组，底层类型只是普通 `string_list`），缺少作为**内容侧**挂载带等级 TAG 的位置，且角色对象侧池占用 `tags` 导致与内容侧外壳 `tags` 严重重名；
   - 前端画布与类型系统中，内容侧叫 `TAG（带等级）`（`tag_list`），而对象侧仍混用普通「字符串数组（`string_list`）」，创作者极易混淆两侧语义。
2. **引入多级叙事全知后，原 1–7 级区间被过度压缩**：
   - 现行 `MIN_TAG_LEVEL = 1`、`MAX_TAG_LEVEL = 7`，6 级为 `fappear`、7 级为强制全知，仅剩 1–5 级；一旦需要支持多档世界观内叙事全知（如贤者 / 半神 / 特殊系统级存在），原 5 级空间会被严重挤压。
3. **两类全知命名晦涩且层级写死**：
   - 现行普通全知权重硬编码在 `0–6`，与强制全知混在固定 7 级模型里，既语义不清，也无法由作者在世界包中按需定义多档世界观内的全知/洞察层级。

## 创作者工具化思路（已讨论收敛）

1. **彻底统一变量命名与双侧正负 TAG 类型**：
   - **命名解耦与四象限正负对称**：
     - **内容侧**（`TAG（内容）` / `tag_content_list`，带 `{name, level}`，挂载于 `vars-tags.json` 模板附加与任意实例/元素隐藏槽，与 `GAP-013` 一致）：正向为 **`tags`**，负向移除为 **`detags`**（仿照 `tags` 存在于全部相同位置：模板附加、实例节点、数组元素、字典条目，以及持续状态对宿主内容侧的屏蔽）；
     - **对象侧**（`TAG（对象）` / `tag_object_list`，纯名称集合，带注册表校验与专用芯片 UI）：正向为 **`attachtags`**（角色根/装备/技能/状态），负向移除为 **`removetags`**（替代此前草案的 `ban_tags`），最终有效持有池统一改名为 **`has_tag`**（`= (⋃ attachtags ∪ sys) \ (⋃ removetags)`，不再占用 `tags`）；
     - **行动能力侧（`GAP-021` 完全对称同构）**：`attachabilities` / `removeabilities` → `has_abilities`。
   - **`vars-tags.json` 细粒度子字段附加与移除**：联动 `GAP-013`/`GAP-017`，允许在 `vars-tags.json` 的 `array`/`map` 节点下声明 `element.children`，且每个节点均支持成对的 `tags` 与 `detags`。
2. **等级拓宽至 `1–20`：可配置「感知层（`1..P`）」+「普通层（`P+1..15`）」+「叙事全知储备（`16–19`）」+「系统全知独占（`20`）」**：
   - **硬范围划分（严禁按知识品类划频段）**：
     - **`1 .. P` 级（感知层，世界包可配 `perceptionLevels = P`，默认 `P = 1`）**：
       - **`LV1` 恒为本能感知层**：存放不可被其他知识/身份替代的基础信息获取通道——`vis`/`aud`/`ide`/`感光`/`辨识` 区分外在感知，**`cid` 区分主体与他者的自我觉知**；
       - **`LV2 .. P`（可选）为全局必备进阶感知层**：仅当作者启用“缺少该能力就无法解读一切对应载体”的全局系统（如语言/文字系统）时划定 `LV2`（`P = 2`），使普通层从 `LV3` 起步；若某进阶感知仅影响局部事物（如后天习得的「魔法感知」），不占感知层，直接作为普通 TAG 放入 `P+1` 级，依赖它的深层内容再垒 `P+2` 级；
       - **感知层允许取 `∨`（内部多渠道并列）、允许留空（留空 = 默认主体有基本途径接触载体，不必为每条世界书/背包条目逐一标 `vis`/`aud`）**；
       - **强隔离硬约束**：感知层绝不可与普通知识 TAG 取 `∨`，**程序与 GM 均严禁把普通知识/业务 TAG 写入 `1..P` 级**。
     - **`(P+1) .. 15` 级（普通认知层，实践中主要集中在 `P+1 .. 5` 级）**：
       - **必须从普通层最低级 `P+1` 起步连续往上垒筑**（如 `P = 1` 时从 `LV2` 起步；`P = 2` 时从 `LV3` 起步）；
       - 同一信息的不同认知途径（即便分属不同品类，如「国王病了」= `医术>50@(P+1)` ∨ `王室：秘密@(P+1)`）**必须挂在同一级**取 `∨`，严禁按知识品类拆频段；只有确实需要叠加独立 `∧` 隔离时才递加层级（同级靠不同 `tagname` 即可隔离，多一级相当于 `tagname²`）；
       - **单 TAG 条目等级无隔离意义**：凡不需要对抗 `16–19` 级叙事全知的秘密（哪怕是凡间最绝密的秘密），只需独特 `tagname` 挂在 `P+1` 级即可，不存在“用中间等级存特殊条目”的用法。
     - **`16–19` 级（叙事全知与世界级秘密储备空间）**：承载世界包自定义的多档叙事全知穿透阶梯，允许挂载其他名称的世界级秘密条目，用于对抗低一档叙事全知或特殊世界观全知存在（如“转生奖励系统”之类）；
     - **`20` 级（系统全知强制独占）**：仅面向 GM、正文渲染与玩家全知调试视图；**强制不允许有任何其他双侧 TAG 挂载于 20 级**。
3. **重构两类全知：「叙事全知」与「系统全知」**：
   - **叙事全知（Narrative Omniscience）**：面向世界观内的角色/能力，可在 `16–19` 级（及以下按需权重）自定义多档穿透上限，永不触及 `20` 级；
   - **系统全知（System Omniscience）**：独占 `20` 级，面向 GM、正文渲染与状态栏全知模式，穿透全部 `1–20` 级（替代原“强制全知”）。

## 临时绕法

无干净绕法（现行 1–7 级、角色 `tags` 命名占用与无角色根内容侧 `tags` 均写死在 `src/tags/evaluate.ts` 与 `src/vars/` 内核中）。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. **1–20 级 TAG、可配置感知层 `1..P` 与双全知重构**：`src/tags/registry.ts`、`src/tags/evaluate.ts`、`src/types.ts`、`src/vars/systemChar.ts`、`src/agents/character.ts`、`src/truth/workingSet.ts` 拓宽等级至 `1–20`（作者/写通道上限 `19`，`20` 级由 `SYSTEM_OMNISCIENT_TAG="系统全知"` 强制独占并兼容 `"强制全知"`），叙事全知权重拓宽至 `0..19`、`FAPPEAR_LEVEL=19`、`vars-template.json` 支持 `perceptionLevels`（1–5，默认 1）、进度门控取 `P+1`；新增纯函数 `applyTagDelta` 并硬保护 20 级不可被 `detags` 剥离。
  2. **双侧解耦与四象限正负对称**：`src/vars/template.ts`、`src/vars/derived.ts`、`src/vars/progression.ts`、`src/truth/charactersStore.ts`、`src/truth/actionCatalog.ts`、`src/truth/validation/saveSet.ts` 将角色对象侧有效持有池统一正名为 `has_tag`（`= (⋃ attachtags ∪ sys) \ (⋃ removetags)`），释放 `tags` 命名碰撞；新增显式 `tag_object_list` / `tag_content_list` 列表类型；`RESERVED_CHILD_KEYS` 扩为 `value/tags/detags/formula` 全容器统一生效；`SAVE_SCHEMA_VERSION` 升至 `36`；`data/assets/baitan/` 同步升级。
  3. **前端同步**：`web/views/{var-decl-model,var-canvas-model,var-canvas-editor,var-decl-editor,vars-tags-model,var-tree-model,var-tree-editor,status-model,placeholder-path-model}.js` 与 `web/pages/world.js` 同步升级 `has_tag`/`removetags`、`tag_object_list`/`tag_content_list` 与 `1–19` 级编辑。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.5（TAG 系统：1–20 级硬范围、双侧解耦与四象限正负对称、双全知求值契约）与 §5.2（`schema_version` 36）；同步更新 `docs/GLOSSARY.md`、`docs/VARIABLES.md`、`docs/CODEINDEX.md`。
- **关联提交**：工作区待提交（Wave 1D `GAP-015` + `GAP-013` 全量测试与门禁通过）
