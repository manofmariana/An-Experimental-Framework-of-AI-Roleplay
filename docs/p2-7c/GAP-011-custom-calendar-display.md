# GAP-011｜统一绝对分钟时间真相（`world.time.clock`）与声明式多历法体系（`world.calendars[]`）

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ③ 作者工具）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — StarFall 历法与系统时间格式调研）
- **涉及文件**：
  - `src/vars/systemWorld.ts`、`src/vars/systemChar.ts`、`src/truth/worldStore.ts`、`src/truth/varWrite.ts`
  - `src/types.ts`（`spanToMinutes` 单位换算表可配 + `minutesToText` 复用）
  - `src/shared/formula.ts`（补齐 `mod(a, b)` / `%` 取模运算）
  - `web/views/status-model.js`、`web/views/status-panel.js`、`src/compile/statusBarTemplate.ts`

## 我原本想做什么

1. **解除程序侧对地球时间与简化太阳历的硬编码锁死**：内核不再把 `11×30 + 35` 天公历、`y >= 0`（禁止公元前）与固定 `periods` 焊死在 `world.time` 里，而是以**绝对整数分钟**作为唯一时间真相（与 `character.timer` 同坐标系），同时天然兼容奇幻异世界历法（如 Starfall 的「安历」与「公约历」并存）、星落前/公元前负年份，以及科幻多行星历（地球日 / 火星日 / 月球轨道周期等）；
2. **用统一 TAG 机制驱动不同角色/地区的多历法感知与前端切换**：不同历法挂载各自内容侧 TAG，NPC 与玩家自然只看到自己认知范畴内的历法；持有多种历法认知的玩家可在状态栏世界时间条一键切换展示视图。

## 卡在哪

1. **真相倒挂且锁死简化公历**：现行 `world.time` 把 `{y, m, d, h, min, periods}` 六个系统字段焊死存盘，调度读 `world.clock` 时现场折算分钟，推进时钟又倒算回 `12 月 35 天` 写回；既无法支持负年份与非地球日历，又与 `GAP-023`「最小系统末端路径契约」相悖。
2. **前端时间条写死固定公历格式化**：`web/views/status-model.js` 与 `web/views/status-panel.js` 直接拼装 `y/m/d/h/min`，无法读取作者声明的多套派生历法并提供切换。
3. **公式缺取模且 `spanToMinutes` 换算写死**：`src/shared/formula.ts` 尚未提供 `mod(a, b)` / `%`；`src/types.ts` 中 `spanToMinutes` 的单位换算系数（`y=365d, m=30d`）硬编码，与异世界历法脱节。

## 创作者工具化思路（已讨论收敛）

1. **内核唯一系统时间末端：`world.time.clock`（联动 `GAP-023`）**：
   - 将 `world` 根的系统必备时间末端精简为唯一 1 个——`world.time.clock`（`number`，非负整数分钟，`write: program`，精确无损上限 `Number.MAX_SAFE_INTEGER` 分钟 ≈ 171 亿年）；
   - 移除内核硬编码的 `world.time.{y,m,d,h,min,periods}` 系统分支与 `30×11+35` 换算函数（新建世界包脚手架可提供一套标准公历默认预设，轻度作者零负担）；
   - `world.time.clock` 推进后先执行 `world` 根级联重算，再将 `world.time`（含作者扩展分叉）只读投影为角色求值作用域的 `time.*`，角色公式可零重复计算直接读取时间字段。
2. **GM 相对偏移 `span` 换算表可配置**：
   - GM 裁决包继续输出人类/LLM 友好的相对偏移 `durations[].span`（如 `{ y?, m?, d?, h?, min? }`），由程序经 `spanToMinutes(span, unitMinutes)` 换算为整数分钟写入 `timer = world.time.clock + ...`；
   - 默认单位换算表为地球参考值，世界包可按自身历法覆盖各单位对应的分钟数（`minutesToText` 剩余时长展示复用同一单位表）。
3. **参考级声明式多历法结构 `world.calendars[]` + TAG 认知隔离**：
   - 依托现行内核已支持的**实例级独立 `formula`** 与 `GAP-022`（`mod`/`%`、`string` 从动与 `match`），作者在世界根声明 `world.calendars[]`（元素类型 `calendar = { name: string, T: { name: string, value: number|string(从动) }[] }`）；
   - 每个 `T[]` 条目的 `value` 挂载各自从动公式（如基于 `time.clock` 与历法元年偏移计算 `y`——**允许 `y < 0` 表示纪元前**、`m`、`d`、`h`、`min`、`period` 等；科幻多星历可另建地球日/火星日/月球轨道等周期参数变量供 `T[].value` 调用组合）；
   - 复杂不规则历法（闰年/闰月/大小月）不入内核引擎，由作者在对应 `T[].value` 从动位置自行以 `match` / 分段映射表编写并保证有界循环；
   - **天然复用 TAG 过滤（零前端条件切换硬编码）**：每个 `world.calendars[i]` 元素自带内容侧 `tags`（如 `{安都利亚：常识@2}` / `{帕兰提尔：常识@2}`），不同地区/认知的角色经标准 TAG 过滤自动只见所属历法；持有多种历法认知的玩家在状态栏时间条点击即可切换。

## 临时绕法

目前只能把安历/公约历作为普通作者变量塞在世界详情弹窗里，顶部常驻世界时间条仍然只显示写死的 12 月 35 天数字公历。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. **内核唯一系统时间末端 `world.time.clock`**：`src/vars/systemWorld.ts` 移出硬编码公历锚与时段表，仅保留 `world.time.clock`（非负安全整数分钟，`program`）与 `readWorldClock` / 递归 `projectReadonlyTime`；`src/vars/template.ts` 将 `character.time` 改为从合并后的 `world.time` 动态派生 `projectionOnly` 只读投影；`src/truth/worldStore.ts` / `src/truth/varWrite.ts` 改为直读/单点写入 `world.time.clock`（先级联 `world` 根再级联角色根）；`SAVE_SCHEMA_VERSION` 升至 `35`。
  2. **根治实例级 `formula` 持久化往返**：`src/vars/tree.ts` 校验后仅存 JSON 纯净 `RawFormula`，`src/vars/derived.ts` 的 `collectInstanceFormulas` 构图期现场编译，确保 `world.calendars[i].T[j].text` 等实例级从动公式在落盘/克隆/直编/回溯全链路无损。
  3. **可配置 `timeUnits`（地球年 360 天 = 518400 分钟）**：`src/types.ts` 新增 `TimeUnitsConfig` / `DEFAULT_TIME_UNITS = { y: 518400, m: 43200, d: 1440, h: 60, min: 1 }`，支持 `vars-template.json` 可选顶层 `timeUnits` 覆盖并透传给 `spanToMinutes` / `minutesToText` / GM `durations`。
  4. **彻底废除后端 `clock` 组装源、统一走变量路径**：从 `src/compile/placeholders.ts`（`ASSEMBLED_SOURCES`）与 `src/application/activationContexts.ts` 移除 `"clock"` 组装源；`data/assets/baitan/` 迁移为声明式 `world.calendars[]`（分量结构 `{ name, text }` 避开外壳保留名 `value`），`placeholders.json` 的 `time` 直读 `{world.calendars[*].format}` 走标准变量 TAG 过滤。
  5. **前端纯变量读取与多历法切换菜单**：`web/views/status-model.js`、`web/views/status-panel.js`、`web/pages/sessions.js` 直接读取 `world.calendars[]`（优先 `text` 兼容 `value`）与 `world.time.clock`，按 `status.denied` 隔离可见历法，并在多可见历法时提供时间条与世界详卡切换交互（零裸色值）。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §4.1（连续时间与绝对分钟真相、可配置 `span` 单位换算与声明式多历法 `world.calendars[]`）、§5.2（`world.json` 与 `schema_version` 35）；并同步 `docs/VARIABLES.md`、`docs/GLOSSARY.md`、`docs/CODEINDEX.md`。
- **关联提交**：工作区待提交（Wave 1C `GAP-011` 全量测试与门禁通过）
