# 去除 `tags.json` 与 TAG 注册表，改用自由 TAG 名与内置常量

**背景**：原设计要求每个世界包维护只读 `tags.json` 并在装配期拷入 `sys.json` 的 `tagRegistry`，同时承担四项职责：预登记自由 TAG 名、镜像程序化内置 TAG 名、声明开放类别（`cid`/`channel`/`location`）、以及挂载变量条件表达式 `condition`。随着变量体系与动作/触发器/公式能力演进，作者端每发明一个新的叙事 TAG 都要回头补注册表，注册表与代码常量、世界包、存档副本之间形成多处同步负担；而 `condition` 表达式与触发器/从动公式重复，且在全知跳过语义下难以维护。

**决定**：

- **彻底移除 `tags.json` 与 `tagRegistry`**：系统完全无视世界包目录中可能存在的 `tags.json`（不读取、不校验、不拷入 `sys.json`、不提供 `/api/world/tags` 与 `sys.tagRegistry` 端点/字段）；移除 `parseTagRegistry`、`TagCondition`、`evalCondition`、`registeredNames` 及相关 schema 与 `ReaderScope.varReader`。存档结构版本升至 `45`。
- **自由 TAG 名免登记**：任何非空字符串均天然可作为 TAG 名用于变量挂载（`tags`/`detags`/`tag_list`）、对象侧池（`attachtags`/`removetags`）、占位符 `branches.tokens` 与过滤求值。
- **保留内置协议常量与单一防手误校验**：`src/tags/registry.ts` 保留纯常量 `TAG_CATEGORIES`（固定 `["cid", "channel", "location"]`）、`SYSTEM_TAG_NAMES`、等级分段与全知/后台/门控记号；`GET /api/framework` 下发 `systemTags` 与 `tagCategories` 供前端 datalist 补全建议（纯 UI 提示，不限制自由输入）。写值校验仅在提供 `cidInstances` 时校验 CID 形态名（`/^C\d+$/`）是否命中现存角色集合（`generic` 静默清洗、`admin`/`program` 严格报错），同时保留 20 级禁写、对象侧禁系统全知、模板/上级等价覆盖冗余清洗。

**为什么**：

- **消除无价值的预登记摩擦**：叙事 TAG 本质是开放词表，在 `tags.json` 逐条登记不会带来比运行时按名匹配更多的语义保障，却让作者、测试与世界包迭代承受额外样板与同步错误。
- **单一真相源**：程序化 TAG 名与开放类别集合由代码常量唯一持有，不再要求世界包反向抄写一份并做双向一致性校验；前端建议候选直接从 `/api/framework` 派生。
- **收敛条件求值面**：过滤层回到纯等级组代数 + 虚拟全知挂载 + 类别归一化，不再携带 `varReader` 与第二套条件表达式求值器；动态条件由 `active_when`、触发器与从动公式承担。

**代价**：

- **普通 TAG 拼写错误不再被写值期拦截**：除未知 CID 形态名（如 `C999`）仍受防手误校验保护外，自由 TAG 名的拼错（例如把「灯塔：秘密」写成「灯塔：秘闻」）需要作者或测试靠命名规范与编辑器补全建议发现。
- **不再有 TAG 级 `condition` 绑定**：无法在 TAG 注册条目上声明变量条件来自动视为读者持有该 TAG；需要变量驱动可见性的场景改用 `active_when`、触发器或从动 `union` 池派生。
- **存档不兼容旧版本**：`sys.json` 移除 `tagRegistry` 字段并升级 `SAVE_SCHEMA_VERSION` 至 `45`，旧存档按既定口径拒绝加载。
