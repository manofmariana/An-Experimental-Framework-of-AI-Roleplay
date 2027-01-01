# TAG 过滤代数改为 DNF 渠道链，取消能级与叙事全知权重

- **状态**：已采纳
- **取代**：[`0007-tag-level-algebra.md`](./0007-tag-level-algebra.md)
- **关联**：[`0016-tags-pool-resident-sys-terms.md`](./0016-tags-pool-resident-sys-terms.md)、[`0028-remove-tag-registry.md`](./0028-remove-tag-registry.md)

**决定**：

1. **内容侧统一为两层数组渠道链 `TagChains = string[][]`（DNF：`∨(∧)`）**
   - 外层取**或（`∨`）**，代表相互独立的获取/知情渠道；内层取**与（`∧`）**，代表单条渠道必须同时满足的完整前提。
   - 规范化：链内去重、外层按集合相等去重；所有 TAG 须为非空字符串。
   - **空值口径**：外层为空 `[]` 或含空链 `[[]]` 均表示无约束广播（恒通过）；某条渠道链不含感知类 TAG 时，代表该渠道不绑定特定感官载体（如常识、传闻、抽象记忆），只校验链内其余条件。
   - 自由开放词表延续 ADR 0028，无需预登记。

2. **废除 `1..20` 能级系统、`perceptionLevels` 与 `omniscience` 权重**
   - 移除 `MountedTag.level`、等级分段常量（`MIN/MAX_TAG_LEVEL`、`MAX_AUTHOR_TAG_LEVEL`、`MAX_OMNISCIENCE_WEIGHT`、`perceptionLevels`、`PROGRESS_GATE_LEVEL`、`progressGateLevel`、`NARRATIVE_OMNISCIENCE_MIN_LEVEL`、`FAPPEAR_LEVEL`）、`全知` 虚拟挂载记号，以及角色系统字段 `omniscience`。
   - **叙事全知**不再使用数值权重或虚拟挂载，直接作为普通渠道链单开 `∨` 分支（配合 `vars-tags.json` 根节点一键分发，少数需打破全知的条目不带或剥离该链即可）。
   - **保留唯一特权记号 `系统全知`**（`强制全知` 保留兼容别名）：对象侧写通道硬禁写；内容侧 `detags` 硬保护恒不可剥离；GM 裁决、正文渲染与状态栏全知视图自动享有全可见。

3. **模板/容器自动分发时启用子集合并**
   - 仅在 `mergeAttachMounts` 自顶向下分发模板/容器 TAG 时启用：合并结果中若非空链 `X` 是另一条链 `Y` 的真子集（`X ⊂ Y`），只保留更严格的超集 `Y`（如容器 `[A, B]` + 子物品 `[A, B, C]` → `[A, B, C]`）；显式空链 `[]` 不被非空链吞并。
   - 运行期显式追加（`.tags +=`）**不做**子集合并，确保后加的泄密捷径（如在 `[A, B, C]` 上显式新增 `[A, B]`）不会被吃掉。
   - `vars-tags.json` 链元素允许 `string | { category: "cid" | "channel" | "location" }`，解析到角色/世界实例后展开为纯 `string[][]`。

4. **条件收紧原语 `extend_tags` / `host_extend_tags`（不新增渠道）**
   - 载体：任意容器/节点（`extend_tags`，向下传递至子树末端）与状态/装备/技能（`host_extend_tags`，作用宿主角色树）。
   - 输入支持极简映射 `Record<string, string[]>`（GM 默认，如 `{ "vis": ["真视"] }`、`{ "辨识": ["xvis"] }`、`{ "ide": ["pide"] }`）与精细规则数组 `Array<{ when: string | string[]; add: string[] }>`。
   - 语义：仅向**已存在**且包含 `when` 全部 TAG 的渠道链单调追加 `add`（链内去重，满足交换律与结合律，顺序无关），绝不凭空新开渠道（不会污染 `dialogue` 的 `aud` 或私物的 `[cid]`）。
   - 规则随载体保存并在投影期动态应用，卸下状态或移出容器立即复原，无需批量改写子树；`when` 禁配 `系统全知`。

5. **统一 `detags: string[]` 唯一语义 = 链内摘除门槛**
   - 从每条既有渠道链内部剔除指定 TAG（如 `[[A, B, C], [E, B, C]]` 移除 `B` → `[[A, C], [E, C]]`）。
   - 若单元素链 `[B]` 被摘空，**保留空链 `[]`（广播放行）**。若需将 `[[cid]]` 改为仅限 `[["安都利亚：常识"]]`，走直接覆写 `tags`。
   - `系统全知` / `强制全知` 恒不可被 `detags` 剥离。
   - 典型分工：遮蔽/隐身/透视/反读心走 `extend_tags` / `host_extend_tags`；解密/翻译/放松限制走 `detags`；跨渠道替换（如心灵交流 `aud` → `psi`）复用 Trigger `content_tag`。

6. **引擎内置门控统一复用 `extendAllChains`**
   - 后台角色 `appearance === false`（非自身读者）：非 `workingset` 末端全部渠道链追加 `fappear`（`[]` → `[[fappear]]`）。
   - 进度门控 `bonus` / `level.upgraded`：对应末端全部渠道链追加 `bonus` / `upgrade`（`[]` → `[[bonus]]` / `[[upgrade]]`）。

7. **过滤结果与占位符双侧 `unmatched` 精确分支**
   - `FilterResult` = `{ status, content, matched, unmatched }`：设 `U` 为内容侧全部渠道链经开放类别（`cid/channel/location`）归一化后的记号并集；`matched` = 读者在 `U` 中实际持有的记号并集（`fail` 侧同样计算）；`unmatched = U \ matched`（`系统全知` 读者恒 `status = "pass"`、`unmatched = []`）。
   - 占位符条目段的 `pass` 与 `fail` 两侧分支均支持 `{ tokens?, unmatched?, template }`（至少提供 `tokens`/`unmatched` 其一，加载期排序去重并拒重复键）。
   - 分支优先级：双约束（`tokens` + `unmatched`） > 单约束（按声明序首条命中） > 该侧缺省 `template`。
   - 多路径条目段聚合：`entryMatched = union(matched)`，`entryUnmatched = union(unmatched) \ entryMatched`。

**为什么**：

- 异构多渠道（如 `王室：秘密 ∨ 王室成员 ∨ (国王寝宫 ∧ 医术>50)`）在 `∧(∨)` 下需要分配律展开、重复挂载且破坏全知权重语义；DNF 与 Trigger 表达式同构，每条渠道链对应一句自然语言。
- 取消等级使 `level` 不再混担布尔分组与保密深度；叙事全知直接退化为普通渠道链，系统全知收口为唯一保留记号。
- `extend_tags` / `host_extend_tags` 让遮蔽、隐身、透视、反读心以“1 行语义规则 + 零全树提示词 + 零批量写盘”落地，同时保持单调无序可叠加。
- 双侧 `unmatched` 精确分支解决了 DNF 下“持 `辨识` 但缺 `xvis`”等部分命中场景难以仅靠 `matched` 精确键区分的问题。

**代价**：

- 内容侧 `tags` / `detags` 形态为破坏性变更，世界包模板/资产、后端契约、前端编辑器与测试需同步迁徙；旧存档按版本门禁拒绝加载。
- 多条渠道若共享相同感知前置（如 `vis` + `中文`），每条链须各自写完整。
- GM 提示词需提供简短核心分类 TAG 摘要表（不注入实例全树），以便 GM 凭泛化理解正确编写 `extend_tags` / `detags`。
