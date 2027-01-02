# P2-7C 阶段 2 实施排期规划（Wave 0 – Wave 5）

- **制定日期**：2026-12-10
- **状态**：已获人类批准，进入阶段 2 执行
- **覆盖范围**：`GAP-001`–`GAP-024`（P0 12 项 / P1 9 项 / P2 3 项）

---

## 一、执行纪律与文档规则

1. **文档同步且保留探针溯源（硬纪律）**：
   - 每完成一个 GAP，必须将落地的机制与契约同步更新到 `docs/DESIGN.md` 与 `docs/design/`（6 份专题子文档；按需同步 `docs/CODEINDEX.md`、`docs/codeindex/`、`docs/GLOSSARY.md`、`docs/VARIABLES.md`）；
   - **绝不删除或移除 `docs/p2-7c/` 中原有的任何问题文件与内容**，仅在对应 `GAP-NNN` 文件顶部将状态更新为 `fixed`、补填底部「改动方案与迁移记录」，并在 `docs/p2-7c/README.md` 同步状态。全部 23 份 `fixed` GAP 文件已无损归档至 `docs/p2-7c/archive/`（零删除；含 `GAP-025`），`docs/p2-7c/` 顶层仅保留活跃 `open` 项（`GAP-016`、`GAP-019`）与索引/规划文档。
2. **先汇报后动手 & 新文件先登记**：
   - 每个波次/子任务编码前先完成接口设计与改动范围汇报，确认后再动手；
   - 新增源码文件须先登记 `docs/CODEINDEX.md` 再写码。
3. **Subagent 协作分工（`AGENTS.md` 第 7 条）**：
   - Leader 负责架构设计、接口契约、任务拆分、代码审核、验收与文档迁移；
   - M 及以上编码任务均派发空上下文 `subagent` 执行，显式指定 `AGENTS.md` 第 7 条当前约定的 `provider` 与 `model`（默认 `deepseek-account` / `deepseek-flash`；禁止嵌套派发，禁止静默换模型）。
4. **每项即验、GitHub Flow 独立 PR 合入**：
   - 改动后必须通过 `npm run check`（`typecheck` + `test:arch` + `test:fast`）及全量 `npm test`；涉变量契约同步跑 `npm run gen:variables`；`baitan` 示例包平滑同步维持自动化回归绿灯；
   - 遵循 `AGENTS.md` GitHub Flow：每个 Batch / GAP / 文档收口从最新 `main` 切出独立分支，显式暂存文件（严禁 `git add -A`）提交并开 PR，等待 GitHub Actions `CI` 全绿后 Squash Merge 至受保护的 `main` 并自动删除特性分支。

---

## 二、依赖拓扑与分波排期

```mermaid
flowchart TD
    W0["Wave 0 架构底座: GAP-020 统一角色注入参考面"]

    W1A["Wave 1A: GAP-023 系统末端路径契约"]
    W1B["Wave 1B: GAP-022a 统一rollDice与公式扩展"]
    W1C["Wave 1C: GAP-011 分钟时间真相与多历法"]
    W1D["Wave 1D: GAP-015 与 GAP-013 双侧TAG与detags"]
    W1E["Wave 1E: GAP-021 行动能力池与返回硬校验"]

    W2["Wave 2: GAP-017 工作集收口 + GAP-018 遍历排序 + GAP-002 死亡"]

    W3A["Wave 3A: GAP-009 数值路由 + GAP-022b ref与active_when + GAP-007 持续状态"]
    W3B["Wave 3B: GAP-008 多阶段动作管线 + GAP-005 纯变量DNF Trigger"]

    W4A["Wave 4A: GAP-001 多世界书 + GAP-010 次级单位与创角GM + GAP-014 通用生成器"]
    W4B["Wave 4B 可选增强: GAP-019 语义路由小GM + GAP-016 纯程序战斗舞台"]

    W5A["Wave 5A 建包闭环: GAP-006 世界包UI闭环 + GAP-004 开场白 + GAP-012 坐标地图"]
    W5B["Wave 5B P2体验增强: GAP-003 头像剪裁 + GAP-024 骰子角标与悬浮卡"]

    S3["阶段 3: 真实创建 Starfall 世界包与端到端冒烟验证"]

    W0 --> W1D
    W0 --> W1E
    W1A --> W1C
    W1B --> W1C
    W1A --> W1D
    W1D --> W1E

    W1C --> W2
    W1D --> W2
    W1E --> W2

    W1B --> W3A
    W2 --> W3A
    W3A --> W3B

    W2 --> W4A
    W3B --> W4A
    W4A --> W4B

    W1A --> W5A
    W3B --> W5A
    W4A --> S3
    W5A --> S3
    W0 --> W5B
    W1B --> W5B
```

| 波次 | 包含项 | 优先级 | 体量 | 状态 | 核心出口里程碑 |
|---|---|---|---|---|---|
| **Wave 0** | `GAP-020` | **P0 最高** | M-L | `done` | 统一角色注入投影接口（Player / NPC 单源）；彻底移除 `web/views/play-input.js` 重复判定（已迁入 `DESIGN.md` §9） |
| **Wave 1** | `GAP-023`（`done`） → `GAP-022a`（`done`） → `GAP-011`（`done`） → `GAP-015` + `GAP-013`（`done`） → `GAP-021`（`done`） | P0 | XL（5 子包） | `done` | 系统末端路径契约、统一 `rollDice`/公式扩展、`world.time.clock` + `world.calendars[]`、1–20 级 TAG 与 `detags`/`removetags`、行动能力池与返回硬校验全部收口 |
| **Wave 2** | `GAP-018`（`done`） → `GAP-017`（`done`） → `GAP-002`（`done`） | P0 | L | `done` | 工作集与邀请全归变量根 + 占位符按条目/按占位符遍历与 `sortBy` + 角色与主控死亡生命周期 |
| **Wave 3A** | `GAP-009`（`done`） → `GAP-022b`（`done`） → `GAP-007`（`done`） | P0/P1 | L | `done` | 数值流 `intercept`/`overflow` + `ref` 超链接与 `active_when` + 抽象持续状态（v40） |
| **Wave 3B** | `GAP-008`（`done`） → `GAP-005`（`done`） | P0 | XL（2 子包） | `done` | 多阶段动作管线与 TAG 过滤 `selectors` + 纯变量 DNF Trigger（只读 `R` 分支 + 多轴嵌套量词 + `sys.json` v41 + WebUI 全链路，PR #2/#3/#4） |
| **Wave 4A** | `GAP-001`（`done`） → `GAP-010`（`done`） → `GAP-014`（`done`） | P0/P1 | XL | `done` | 多世界书与排序（已落地 v43）+ 次级单位真子集/群体衰减/创角 GM（已落地 v44）+ 模板类型驱动通用生成器（已落地） |
| **Wave 5A** | `GAP-006`（`done`） → `GAP-004`（`done`） → `GAP-012`（`done`） | P1 | XL | `done` | 建包与编辑闭环 + 开场白 + 坐标地图与路径绑定（PR #19 `068e8da` + Batch 2 UI 收口）全部落地；**已达标，具备切入阶段 3 真实搭建 `Starfall` 的全部前置工具**（可选增强 Wave 4B/5B 可并行或后置） |
| **Wave 5B** | `GAP-003`（`done`） + `GAP-024`（`done`） | P2 | M+M | `done` | 受控图片资产通道（`avatars/`+`icons/`+存档隔离，v47）+ 原生 Canvas 头像剪裁与全视图展示（PR #21/#22）+ 统一 `rollDice` 只读追踪旁路 + 主舞台骰子角标与 TAG 安全实体悬浮卡/内联图标 |
| **Wave 4B** | `GAP-019`、`GAP-016`（开工前定标 4 项粒度） | P1 | L | `pending` | 可选语义路由小 GM、纯程序机制化战斗舞台（可与阶段 3 并行或后置） |
