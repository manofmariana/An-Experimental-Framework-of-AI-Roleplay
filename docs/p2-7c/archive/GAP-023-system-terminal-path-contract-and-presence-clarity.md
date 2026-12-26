# GAP-023｜系统变量末端级路径契约（取消系统容器封锁）与「系统必备 / 作者必须启用」双层口径正本清源

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ① 数据契约缺失 / ⑤ 文档与示例 / ③ 作者工具）
- **严重度**：P0
- **发现阶段**：阶段 1（模拟 — 系统变量颗粒度与 `location` 多题材扩展讨论）
- **涉及文件**：
  - `src/vars/template.ts`、`src/vars/systemChar.ts`、`src/vars/systemWorld.ts`、`src/vars/tree.ts`
  - `src/truth/varWrite.ts`
  - `web/views/var-canvas-model.js`、`web/views/var-canvas-editor.js`、`web/views/var-decl-model.js`
  - `scripts/gen-variables-doc.ts`、`docs/VARIABLES.md`、`docs/GLOSSARY.md`、`docs/DESIGN.md`

## 我原本想做什么

1. **打破系统变量的固定结构颗粒度限制**：不同世界观对地点、时间、等级、关系、通讯工具的颗粒度诉求差异巨大（轻度恋爱卡只要扁平 `location.name`；奇幻卡需要 `大陆/王国/区域/地点/x/y`；科幻卡需要 `星系/星球/x/y/z`；很多世界观还希望在 `relations[*]` 直接加 `favor` 好感度、在 `world.time` 下挂自定义历法与月相、在 `level` 下挂修仙境界），作者应当能在不破坏框架运行的前提下自由向系统路径的沿途父节点挂载自定义分叉；
2. **厘清作者手册中混淆的两种“必须存在”**：明确区分「保证框架最小运行的静态永恒**系统必备（必须存在）**」与「由作者决定哪些实例需要启用的**必须启用 / 可选启用**」，避免创作者误以为模板声明了护盾/怒气/负荷就必须逼每个角色实例全部填满。

## 卡在哪

1. **模板解析对系统键做浅层一刀切封锁**：
   - `src/vars/template.ts:1405-1421` 对 `SYSTEM_CHAR_DECL_KEYS` / `SYSTEM_WORLD_KEYS` 直接做顶层键冲突拒装，导致 `location`、`level`、`world.time`、`relations`、`tools` 等全部被当作不可扩展的“封闭系统容器/数组”焊死；作者想要加 `location.region` 或 `relations[*].favor`，被迫另建平行字段并手动维护同步。
2. **现行框架系统表过度绑定非最小运行字段**：
   - 例如 `location` 强制绑定 `{ name, level }`，而调度器与 `sys: "location"` 真正消费的只是 `location.name`。
3. **作者手册存在性口径混淆**：
   - `docs/VARIABLES.md:45-56` 将「框架版本静态固化的系统必备契约（Schema 级）」与「作者在模板里标注的实例必填约束（Instance 级）」混为一列 `存在性：可缺 / 必须有`，容易误导作者认为两者等价。

## 创作者工具化思路（已讨论收敛）

1. **废除“系统容器 / 系统数组”，改为纯粹的「系统末端路径契约」**：
   - 框架不再声明某容器或某数组为封闭系统节点，而是仅维护一张**随框架版本静态固化的最小运行系统末端路径清单**（如 `character.cid`、`character.location.name`、`character.level.current`、`character.level.upgraded`、`character.relations[*].cid`、`world.time.clock`（联动 `GAP-011`，以单一绝对整数分钟替代原 6 个公历末端）等）；
   - **解析期极简不变量（递归深合并校验）**：
     1. **路径必须通达且沿途段型兼容**：从根到系统末端必须存在且沿途形态匹配（如 `location.name` 要求 `location` 为容器、`relations[*].cid` 要求 `relations` 为结构化数组）；
     2. **终点必须在此截止且契约不可变更**：系统路径的终点必须是末端（不得往下再分叉），且其 `valueType`、`nullable`、写权（`free` / `program`）不可更改；
     3. **沿途任意分叉完全自由**：只要不破坏上述两条，作者在 `location`、`world.time`、`level`、`relations[*]`、`tools[*]` 等沿途任何节点上挂载任意子末端、子容器或从动公式，内核一律放行、毫不关心。
   - **前端画布同步简化**：只有系统末端卡片显示「系统核心」锁定徽记；沿途容器（如 `location`、`world.time`、`relations` 元素）均为普通可扩展节点（仅禁止删除或改型以致破坏下方的系统末端路径）。
   - **阶段 2 最小化审视**：落地时一并梳理现行 `systemChar.ts`，把非内核最小运行必需的字段（如 `location.level`）降级回作者可选扩展，减少轻度卡负担。
2. **可选框架功能走「路径绑定 + 脚手架一键补入」**：
   - 仿照 `progression.json` 的 `expPath`，坐标地图（`GAP-012`）通过路径绑定（默认 `location.x` / `location.y` / `location.region`）与模板解耦，启用地图时再一键补入或绑定作者自定义路径；自定义历法（`GAP-011`）直接作为 `world.time` 沿途分叉从动末端挂载。
3. **拆清并正名两层“存在性”口径（同步修订 `VARIABLES.md` / `GLOSSARY.md`）**：
   - **系统必备（必须存在，框架静态契约层）**：保证引擎最小运行的系统末端路径，除非升级框架版本否则永恒不变，模板不可删改、全体实例必有；
   - **必须启用 / 可选启用（作者实例约束层）**：由作者在模板中对业务字段自行标注，决定某个具体角色/世界实例是否必须启用并有值——例如模板中同时声明 `HP / LOAD / SHIELD / RAGE`，作者仅将 `HP` 标为「必须启用」，其余标为「可选启用」（法师启用 `LOAD`、战士启用 `RAGE`、平民都不启用；而一旦启用了 `LOAD`，其下 `origin`/`current` 再按子约束必填）。

## 临时绕法

目前无法向 `location`、`world.time`、`relations[*]` 等既有系统路径下追加子字段，只能另建平行的顶层作者字段（如 `character.location_extra`、`character.relation_favors`）并靠人工/提示词维持同步。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  1. **后端系统末端路径契约与递归深合并**：`src/vars/template.ts` 移除顶层系统键一刀切封锁，改为 `mergeSystemChildren` 递归深合并（系统末端不可重复声明/分叉/改型，系统沿途容器/数组开放作者自由分叉，`world` 根公式在合并后编译可绑定 `time.*`）；`src/vars/systemChar.ts` 移出 `gender` / `age` / `personality` / `location.level`（降级为作者可选扩展，并在 `data/assets/baitan/vars-template.json` 显式声明验证）并导出系统末端/沿途路径判定辅助函数；`src/vars/systemWorld.ts` 的 `worldFieldPolicy` 收窄为仅锁定系统末端与 `world.time` 整容器写，放行作者挂在 `world.time` 下的自定义分叉；`src/types.ts`、`src/agents/character.ts`、`src/truth/identity.ts`、`src/truth/charactersStore.ts`、`src/truth/varWrite.ts`、`src/application/sessionFactory.ts`、`src/application/gameSession.ts`、`src/scheduler/incident.ts`、`src/application/activationContexts.ts` 全链路支持沿途容器/数组扩展透传、深合并、程序写保留作者兄弟分叉、直编放行 `world.time` 作者分叉及无 `location.level` 时突发中性回退 `D = 0`。
  2. **前端全链路共享深合并与只读常显**：`web/views/var-decl-model.js` 导出 `mergeRawDeclChildren` 供 `var-decl-model`、`vars-tags-model`、`var-tree-model`、`placeholder-path-model` 统一复用；区分为系统核心末端（`systemTerminal`，只读锁定且在画布/声明树中**始终显示、不可隐藏**，移除画布隐藏开关）与系统沿途路径（`systemPath`，开放 `+` 稀疏物化作者分叉、删空自动回剪空壳、禁止删改自身）；`web/pages/characters.js` 与 `web/views/status-model.js` 同步适配四项降级字段为可选且无重复渲染。
  3. **双层存在性口径正本清源**：更新 `scripts/gen-variables-doc.ts` 并重生成 `docs/VARIABLES.md`，清晰拆清框架层「系统必备（必须存在）」与作者层「必须启用 / 可选启用」。
- **已迁移至 DESIGN.md**：`docs/DESIGN.md` §3.4（末端三属性与双层存在性口径、系统末端路径契约与沿途自由分叉、写权）、§4.2（`location` 沿途容器与 `location.level` 可选回退）、§10.4（世界页画布系统末端常显与沿途节点扩展）；并同步 `docs/VARIABLES.md`、`docs/GLOSSARY.md`、`docs/CODEINDEX.md`。
- **关联提交**：工作区待提交（Wave 1A `GAP-023` 全量测试与门禁通过）
