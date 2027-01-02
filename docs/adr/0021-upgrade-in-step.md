# 升级在行动者步内完成：事件式发点、bonus 单账本、多轮技能子对话

> **状态：已废弃 / 被取代（Superseded by GAP-025）**
> 本决策所定义的 `progression.json`、步内 `upgrade` 标记、`display.skill_choice` 挂起、`character.upgrade` 提示词与专用升级管线已在 `SAVE_SCHEMA_VERSION = 49`（`GAP-025`）中整体移除，迁移为通用 `triggers.json` + 双生命周期 `ui/` 前端事件（含受控干跑预览生成 `ofair:ui:generate` 与同构多轮 NPC 执行 `uiEventNpcFlow`）。以下内容仅作为历史决策记录保留。

**决定**：

- **等级是容器** `level: {current, upgraded}`：`current` 是当前等级（事实，可 delta 写、可由经验曲线物化）；`upgraded` 是「已处理升级事件的等级」水位（机制唯一写，开局 = current）。`upgraded` 只在一个升级事件全部处理完后推进到 `current`，处理期间保持旧值（技能轮数 = `current − upgraded` 的依据）。
- **经验是作者变量**（路径由 `progression.json` 的 `expPath` 指向），表示**当前等级内的相对经验**（每级从 0 起）；**曲线是二维分段表**（`untilLevel/perLevel`），`perLevel` = 升下一级所需。只有写 exp 时结算溢出（等级 +1、余数结转、可一次多级；新档装配对种子 exp 结算一次），不再每步按总经验反查等级；直编等级/经验不触发结算。缺 `progression.json` = 无升级机制。
- **发点 = 等级增加事件**：只在程序写入等级且增加时发放，`credit = floor(newLevel − max(oldLevel, upgraded)) × pointsPerLevel`；`credit > 0` 时 `bonus += credit`，不增加绝不发。两条写路径都接：exp 溢出的等级推进（`varWrite` / 新档装配）与 GM deltas 写 `level.current`（`varWrite`）。状态直编（整体替换）视为人工调试，不自动发点。
- **bonus 是唯一点数账本**（number，已发未花，开局 0）：升级标记结算的可用点数 = bonus，花费后 `bonus -= spent`；余额保留、可攒点。删除从动中间量。
- **入口与余额播报**由两个系统 TAG 实时决定：`upgradable` 系统项在 `current > upgraded` 时把 `upgrade` 并入池（只门控升级入口/升级语法段），`has_bonus` 系统项在 `bonus > 0` 时把 `bonus` 并入池（只门控余额播报）；**bonus 不参与升级入口条件**。投影层在这两个 TAG 的末端（`level.upgraded` / `bonus`）常挂独立等级组的门控挂载（条件只决定池内是否持有该 TAG；持有即放行）。只点亮入口 / 注入语法，**不自动升级**；真正升级由角色输出升级标记触发，且标记要求存在未处理等级（`current > upgraded`，否则整步拒绝）。
- **升级在行动者步内完成（选择与写入同一步一次提交）**：解析标记 → 加点（不推进 upgraded）→ 计算 `rounds = max(0, current − upgraded)` → **同一子对话内连续 n 轮**「生成候选（skillOptions 个）→ 框架校验 → 玩家界面选择 / NPC 契约选择」→ 后续轮次的生成与选择显式携带前几轮候选与最终选择摘要 → 完整子对话写入 `result.upgrade.dialogue`；选中的技能/同名动作在本步内整组追加、`upgraded = current`，与加点及该步其它 changes **同一次提交**。**不产生额外 seq**；回档/重 roll 重跑整步（重新生成全部轮次）。回滚到该升级步后，折叠面板可逐轮回退、重新生成、让 NPC 重新选择、直接编辑候选/选择；「应用」= step-edit：反向该步原技能段 → 按新对话重放 → `commitTruth` 一次提交（revision+1、不新增 seq）。
- **不引入跨步的升级写入**：一个步的 `StepChanges` 是该步的完整落账单位；把技能写入挪到下一步会让同一升级事件横跨两个步的 changes，破坏「回滚到该步 = 该步效果整体可逆」的口径。
- **玩家与 NPC 同构**：候选生成都走 `skill.generate`；选择 = 玩家看界面选（Display.skill_choice 请求/应答），NPC 输出 `{choice}` 契约（`character.upgrade`）。CLI/headless 无交互端口时玩家回落 AI（保持既有行为）。
- **失败语义**：单轮生成（含校验）重试一次仍失败 = 该轮记 note、无技能，继续下一轮；选择失败 = 该轮 `chosen: null` + note；放弃 = `chosen: null` 无 note；`skillOptions=0`/无 progression/`rounds = 0` 时只加点并直接 `upgraded = current`；中止走 interrupted。
- 降级开关 `downgrade: keep|regrant`：`keep` = upgraded 不随 current 下降；`regrant` = 跟随下降（`newLevel < upgraded` 时下调 upgraded，不产生负额度）。
- 可加点集合固定为 `stats` 子树下所有名为 `origin` 的 number 末端；属性不设上限；1 点按全局 `perPoint` 换算。

**为什么**：

- 一次升级是一个语义单元：拆成独立步会让「半升级」（已扣点未选技能）暴露给回溯与编辑，用户看到不可解释的中间态；跨步延迟写同样会把语义单元拆进两个 StepChanges，回滚/重开编辑的边界变得不可解释。
- 重开编辑走 step-edit（反向该步技能段后按新对话重放，一次提交）而不是把写入推迟：落盘单位始终是「步」；面板里的重生成/改选只是 draft，应用才产生新 Generation（revision+1，不新增 seq）。
- 玩家与 NPC 同构：候选生成是同一 activation，选择只是「谁来答」——玩家界面、NPC 契约；这样面板的重开/回放对两者是同一套数据与校验，NPC 的契约也可被玩家编辑。
- 升级入口与余额播报拆成两个 TAG / 两段提示词：入口条件是等级差，余额是账本事实；混在一条路径上会让「有余额但无待处理等级」点亮入口，也会让两条不同语义的可见性互相拖累。
- 发点做成「等级增加事件」而非「结算时按差值补发」：免去额外水位字段，等级不增加自然不发，不会每轮重复；回档时等级与 bonus 的 VarChange 同批反向，无需专门钩子。
- 一次升级可能跨越多级（经验一次给足）。逐级各开一次技能子对话会让同一升级事件被拆碎；在步内连续 n 轮、写入只发生一次，既保留「一次升级一个语义单元」，又让每级都有独立的选择。
- bonus 必须是存储账本：若做成从动值，结算时推进 upgraded 会让余额归零，与「允许花一部分、余量保留」直接冲突。
- 曲线是内容，不是物理：分段表比公式可读、可逐段手调、反解平凡；一级一阈值只是每段一级的特例。

**代价**：

- 升级期间一个步内可能有多次 LLM 调用（每轮生成 + 选择），失败与重试的边界落在步内部，调度透明性由实现保证；后续轮次的上下文随轮数线性增长。
- `level` 从 number 变容器，波及 Incident、投影、直编、角色文件与所有路径引用。
- `bonus` 是存储值，直编可改（属直编权限范围，不是安全边界）。
- GM deltas 写 `level.current` 现在需要进度配置参与结算：`VarWriteDeps` 携带 `CompiledProgression | null`，无配置时只写等级、不发点。
