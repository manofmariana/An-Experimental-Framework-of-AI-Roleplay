# GAP-013｜全类型实例级独特 TAG（含角色/容器/数组/字典）与双侧无效 TAG 防护

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ③ 作者工具 / ⑤ 文档与示例）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — baitan 实操与 TAG 机制审视）
- **涉及文件**：
  - `src/vars/tree.ts`、`src/vars/template.ts`
  - `src/truth/varWrite.ts`、`src/truth/varChanges.ts`
  - `src/tags/evaluate.ts`、`src/tags/registry.ts`
  - `src/application/gmEffects.ts`、`src/application/activationContexts.ts`
  - `web/views/var-tree-editor.js`、`web/views/var-tree-model.js`、`web/views/var-canvas-editor.js`

## 我原本想做什么

1. 允许**所有类型的实例节点**——包括**角色根实例本身**（如隐身中的角色作为被观察对象）、世界根、任意容器、结构化数组元素（如 `inventory[i]`、`skills[i]`、`effects[i]`）、键值字典条目（`map[k]`）以及末端——都可以拥有不同于模板默认值的独特内容侧 `tags`（例如背包里普通布袍仅带模板默认 `vis`，而特定一件防火斗篷额外挂载 `{魔法工艺, 魔法都市:常识}`；释放隐身术的角色自身挂上隐身频段 TAG）；
2. 人工（直编/角色页）与 GM（裁决包 `deltas`）都能便捷地给任意层级的实例节点附加/修改独特内容侧 `tags`，无需在类型模板里声明被保留的 `tags` 字段或逐个子字段重复填写；
3. 防止 GM 滥用写 TAG 权限无限堆砌无意义或重复的“垃圾 TAG”（如在头盔上乱加 `军用 / 铁制品 / vis / 防具 / 某铁匠名 / 某商家`）。

## 卡在哪

1. **`tags` 为内容侧外壳保留名，模板侧无法声明且无心智引导**：在画布给 `item` 添加 `tags` 子节点直接报错 `变量名 "tags" 为保留名`，且与角色对象侧 `tags` 池重名（见 `GAP-015`）。
2. **非末端实例（角色根/容器/数组元素/字典条目）无实例级 `tags` 挂载位**：`src/vars/tree.ts` 仅允许最末级字段各自独立存 `tags`；既无法给隐身角色整体挂内容侧 TAG，也无法对单件物品/字典条目一键挂载独特 TAG。
3. **GM 与 `varWrite` 缺乏 `.tags` 写通道**：`src/truth/varWrite.ts` 写末端只改 `value` 且拒绝外壳对象，也未开放 `<path>.tags` 写入路径；GM 无法事后对实例增删 TAG。
4. **无程序侧无效/冗余 TAG 清洗防护**：若直接向 GM 开放写 TAG 权限，LLM 极易反复写入与模板附加（`vars-tags.json`）重复的 TAG 或在过滤侧毫无区分度的野 TAG。

## 创作者工具化思路（已按方案 A 收敛，与 `GAP-015` 联动）

1. **方案 A：全类型实例节点统一携带隐藏内容侧 `tags` 与 `detags` 槽 + 读取期自顶向下合并/剥离**：
   - 所有实例节点（角色根、世界根、容器、结构化数组元素、字典条目、末端）以及 `vars-tags.json` 的每个节点，均成对支持不占业务键名的内容侧 **`tags`**（正向附加）与 **`detags`**（负向移除），元素均为 `{name, level}` / `{category, level}`；
   - 读取/过滤投影期沿树自顶向下自动合并下发 `tags` 并扣除 `detags`（同层级保留子末端更细粒度的独立 `tags`/`detags`，框架保护 `20` 级系统全知不可被 `detags` 剥离）；
     - 典范应用 1（不透明容器与发光体）：`inventory` 节点在 `vars-tags.json` 声明 `detags: [辨识@1]`，装进背包的普通物品被剥离 `辨识@1` 后仅剩 `cid@1` 对旁人不可见，而自带 `{感光@1, 辨识@1}` 的发光魔晶仍保留 `感光@1` 并经占位符 `matched` 分支渲染出“你看见包里在发光，但看不清是什么”；
     - 典范应用 2（角色公开经历）：`background[]` 数组默认继承角色根 `cid@1`，其中对外公开的事迹条目自带 `detags: [cid@1]` + `tags: [安都利亚：常识@2]`，留空 `LV1` 感知层后让全大陆知情者直接可读；
     - 典范应用 3（隐身）：持续状态直接向宿主角色根注入 `detags: [vis@1]`（统一底层，不再另造 `hide_tags`）。
   - `varWrite` 统一开放 `<任意路径>.tags` 与 `<任意路径>.detags` 写通道（支持覆盖 / 追加 / 移除，人工与 GM 同源、经 `VarChange` 完整可回溯）；前端直编与角色实例编辑在任意容器、数组元素、字典条目及末端行尾均提供 `tags`/`detags` 入口；
   - **同步放开 `vars-tags.json` 数组/映射元素内按子字段附加/移除 TAG**：现行 `VarsTagsNode` 对 `array` / `map` 仅支持整层统一扇出，须扩展支持 `element.children` 细粒度挂载 `tags` 与 `detags`（如 `workingset[*].dialogue` 挂 `aud@1`、`action` 挂 `vis@1`、`inner` 挂 `ide@1`；`equipments.*[*].name` 挂 `vis@1` 而 `lore_note`/`modifiers` 挂 `魔法工艺@3`）。
2. **GM 与程序双侧「无效/冗余 TAG 防护」与「有效隔离判据」**：
   - **双侧有效隔离第一判据（最高准绳）**：
     - **内容侧**：一个新 TAG 出现后，若没有使**原来某个可能知道的人变得不知道**（新增异级 `∧` 收窄）或开辟新的合法认知途径（同级 `∨` 扩权），即没有产生真实认知边界变化，则该 TAG 为**无效 TAG**；
     - **对象侧**：角色新增一个 TAG 后，若没有使其**了解到原来不能了解的信息**（或命中已注册机制门控），则该 TAG 为**无效 TAG**；
     - **GM 严守纪律**：TAG 绝不是描述性的“分类贴纸”，**只有在明确判断需要区分不同角色的认知边界时，才允许挂 TAG**。
   - **程序侧自动清洗（写入时判定无效即直接吞掉）**：
     - 拒绝/吞掉未在 `tags.json` 注册且不属于合法开放类别实例的野 TAG（防 LLM 随口造“铁制品”“张三铁匠”）；
     - 拒绝向 `20` 级（系统全知独占级，`GAP-015`）写入任何双侧 TAG；
     - 自动对比该路径的模板附加（`vars-tags.json`）与上级容器已下发 TAG，凡已等价覆盖的重复 TAG（如模板已有 `vis@1`）静默吞掉不污染实例；
     - 结合标签注册表策略/作用域检查，过滤掉在认知过滤侧无实际区分度的无效 TAG。
   - **提示词与范例侧**：
     - 为 GM 编写精细的写 TAG 规则（内嵌有效隔离判据）与反例清单，并精细设计模板级 `vars-tags.json` 附加；
     - 在示范世界包（`Starfall`）中沉淀一套通用 RPG 常规场景下的 TAG 注册表 + 模板附加 + GM 写 TAG 指导范例，便于其他作者直接移植复用。

## 临时绕法

目前无法在运行时由 GM 事后补写实例 TAG，人工只能在直编里对每个子末端逐一重复点开 `tags` 手工填写。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. **方案 A 全类型实例隐藏 `tags`/`detags` 槽与自顶向下合并/剥离**：`src/vars/tree.ts` 放行角色根、世界根、容器、数组元素、字典条目与末端携带隐藏内容侧 `tags` 与 `detags`（不占业务键名）；`src/vars/template.ts` 升级 `vars-tags.json` 支持每节点 `tags`/`detags` 及 `array`/`map` 的 `element.children` 细粒度挂载并新增分层解析 `resolveAttachLayers`；`mergeAttachMounts` 升级为逐层自顶向下叠加 `tags` 与扣除 `detags`（20 级系统全知不可剥离），已覆盖不透明背包+发光体、角色公开经历与隐身角色三大典范用例测试。
  2. **`.tags`/`.detags` 统一写通道与程序侧清洗**：`src/truth/varWrite.ts` 与 `src/truth/varDiff.ts` 开放 `<任意合法路径>.tags` 与 `.detags`（含根自身，支持 `=`/`+=`/`-=`，可完整回溯）；全通道硬拒 20 级写入；`generic`（GM）通道自动静默清洗未注册野 TAG（不含已声明开放类别候选）与被模板/上级等价覆盖的冗余条目，对象侧禁写系统全知；`admin` 直编严格报错校验。
  3. **前端全层级编辑与零泄漏**：`web/views/{vars-tags-model,var-canvas-model,var-canvas-editor,var-tree-model,var-tree-editor,status-model}.js` 全面支持根/容器/数组元素/字典条目/末端编辑 `tags` 与 `detags` 及 `element.children` 细粒度附加，状态栏与树渲染跳过隐藏元数据键不泄漏为业务变量。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.5（全类型实例隐藏 `tags`/`detags` 槽、`vars-tags.json` 分层附加、`.tags`/`.detags` 写通道与无效 TAG 清洗）；同步更新 `docs/GLOSSARY.md`、`docs/VARIABLES.md`、`docs/CODEINDEX.md`。
- **关联提交**：工作区待提交（Wave 1D `GAP-015` + `GAP-013` 全量测试与门禁通过）
