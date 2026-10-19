# 升级在行动者步内完成：不新增步、bonus 为机制账本

**决定**：

- **等级是容器** `level: {current, upgraded}`：`current` 是当前等级（事实，可 delta 写、可由经验曲线物化）；`upgraded` 是“已兑现奖励的等级”账本（机制唯一写，开局 = current）。
- **经验是作者变量**（路径由 `progression.json` 的 `expPath` 指向）；**曲线是二维分段表**（`untilLevel/perLevel`），由框架内建反查函数求值，等级物化为 VarChange。缺 `progression.json` = 无升级机制。
- **bonus 是存储账本**（number）：结算时 `bonus += (current − upgraded) × pointsPerLevel`，再扣除本次花费，`upgraded = current`。余额保留，可攒点。
- **检测**在每个行动者步开始时进行（`current > upgraded` → 可升级 TAG 入池），只点亮面板 / 注入升级语法，**不自动升级**；真正升级由角色输出升级标记触发。
- **升级在行动者步内完成**：解析标记 → 累加与扣除 → （技能线）生成候选 → 角色二次选择 → 同一次提交；**不产生额外 seq**，回档直接回到该步之前。
- 降级开关 `downgrade: keep|regrant`：`keep` = upgraded 不随 current 下降（降级不退奖、再升不重发）；`regrant` = 跟随下降（重修可重发）。
- 可加点集合固定为 `stats` 子树下所有名为 `origin` 的 number 末端；属性不设上限；1 点按全局 `perPoint` 换算。

**为什么**：

- 一次升级是一个语义单元：拆成独立步会让“半升级”（已扣点未选技能）暴露给回溯与编辑，用户看到不可解释的中间态。
- bonus 若做成从动（`(current−upgraded)×k`），结算时推进 `upgraded` 会让余额归零，与“允许花一部分、余量保留”直接冲突；存储账本让两个需求同时成立。
- 曲线是内容，不是物理：分段表比公式可读、可逐段手调、反解平凡；一级一阈值只是每段一级的特例。

**代价**：

- 升级期间一个步内有多次 LLM 调用（生成候选、二次选择），失败与重试的边界落在步内部，调度透明性由实现保证。
- `level` 从 number 变容器，波及 Incident、投影、直编、角色文件与所有路径引用。
- bonus 是存储值，直编可改（属直编权限范围，不是安全边界）。
