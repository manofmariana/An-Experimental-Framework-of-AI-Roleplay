# 动作作为决策包标记：目录进世界变量、随角色步结算

**决定**：

- 动作是 **DecisionPackage 的 `action` 标记**：`{type:"action", actionId, targetIds[]}`；每步至多一个，**只能与 `gm_request` 共存**（与 leave/contact/recall/confirm 同现 = 决策包非法）。玩家与 NPC 同一套。
- 动作在该角色的步内结算（`planActorDecision`）：目标形态/可见性/计次校验 → 输入按 `{actor}`/`{target}` 读绝对真值路径 → `formulas` 求值（骰）→ effects 经 `applyVarDeltas` → `action_used` 置位 → 工作集通知（`notice:action:{cid}`）→ 与该步其它 changes 一次提交。**没有独立动作步、没有 `perform_action` 命令**。
- `actions.json` 仍是机械定义（第八真相文件）：`target = single|group`、复数 `formulas`、effects、notice；存档版本 22。
- **动作目录 = 世界变量树的 `world.actions`**（结构化数组，元素 id/name/description）：`id` 末端的 tags（含 condition）是可见性闸，按角色读者有效 TAG 集求值；不可见 = 看不到、不能选、不能执行（执行期二次校验）。消耗/门槛用 TAG condition 表达，不设专门机制。
- 目录与定义按 id 关联，装配/提交时交叉校验（id 集合多/少都拒）；世界包新增可选 `world.json` 作为初始世界树（缺省 = 仅 time）。
- 角色 activation 的 `world_snapshot` 按角色 TAG/condition 过滤 actions 目录；玩家动作面板的 `visible` 同口径。
- 编辑含动作的步 = 重投（该步的一次新输出）。`action_used` 与 acted 同点复位；历史玩家/角色卡带动作摘要，无独立动作卡。

**为什么**：

- 「每轮一次行动机会」包含台词/内心/行为与动作；动作必须和这些内容同一批 changes、同一次提交，否则会出现「先点动作落盘、再输入」的两步行动，且 NPC 没有对应通道。
- 可见性/消耗门槛本质是内容问题：世界变量 + TAG condition + 占位符分支已经能表达「瞎子看不见激光眼」「MP 不足看不见」，不需要动作专用字段。
- 机械定义（公式/骰/effects）不进入任何 activation；目录只暴露 id/name/description，职责分离。
- 执行期二次校验可见性，防止伪造 actionId 绕过提示词层。

**代价**：

- 动作只能与 `gm_request` 共存，其他标记组合一律拒绝。
- 编辑含动作的步会重投，结果不再与旧输出逐字节一致。
- 目录与定义是两份数据，必须同步维护；只改 actions.json 会被 400/存档不变量拒绝。
- 动作目录的可见性求值复制了投影层的读者上下文口径，投影层口径变化需同步。
- 存档 22 拒旧档与旧动作表（不迁移）。
