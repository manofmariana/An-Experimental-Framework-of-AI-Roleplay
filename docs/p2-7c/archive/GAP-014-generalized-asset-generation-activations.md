# GAP-014｜模板类型驱动的通用结构化实例生成 Activation（技能 / 物品 / 任务等）与基准参考范式

- **状态**：`fixed`
- **类型**：GAP（⑥ 机制语义 / ④ 提示词与占位符表达力 / ⑤ 文档与示例）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟 — 动作复杂度、任务奖励物化与资产生成分工讨论）
- **涉及文件**：
  - `src/agents/skill.ts`、`src/truth/promptsStore.ts`、`src/contracts/config.ts`
  - `src/application/upgradeFlow.ts`、`src/application/gmEffects.ts`、`src/application/gameSession.ts`
  - `src/server/http/routes/config.ts`、`web/pages/config.js`、`web/pages/prompts.js`

## 我原本想做什么

把原本绑死在升级流程里的 `skill.generate` 泛化并升维为**按变量模板自定义类型驱动的通用结构化实例生成工具（Schema-Driven Instance Generator）**，统一承接技能、动作、物品、公会委托单（内嵌完整 `item`/`skill` 奖励，发布即物化而非空壳名字）、商店货单、宝箱掉落等一切复杂结构化对象的生成：
1. **三源注入复用同一通道**：保留原有两源（① 生成数量；② 角色/世界当前情境），新增第 3 源（③ 主 GM 或路由触发下达的定向规格，如生成何种类型、允许包含的奖励/子元素类型白名单、是否附带主动 `action`、是否含叙事性内容需完成时唤 GM）；
2. **发布即物化真实类型实例**：例如生成任务时直接按模板 `quest` Schema 填出完整的 `reward_items: item[]`、`reward_gold`、`reward_skills: skill[]` 与 `needs_gm_on_complete`，避免领奖时才现编或属性残缺；
3. **降本提速**：通过多世界书（`GAP-001`）仅定向注入基准示例、动作/物品型表与强度参照表，并支持分配**本地部署的现代量化小模型（如 Qwen4 35B 级）**承担这类对照规范的结构化填充任务。

## 卡在哪

1. **现有 `skill.generate` 绑死在升级流程与单一 `skill` 结构上**：无第 3 源定向规格注入，也无法泛化生成 `item`、`quest` 等变量模板中的其他自定义类型实例。
2. **无统一的类型驱动实例生成通道**：主 GM 若直接手写包含被动 `effects`、多阶段 `action`、嵌套奖励物品与实例 `tags` 的长段 JSON，既浪费昂贵主模型上下文又极易出错。
3. **缺少基准参考范式**：缺少可直接复用的动作/物品基准示例、型表与强度对照表。

## 创作者工具化思路（已讨论收敛）

1. **模板类型驱动的通用生成通道（Schema-Driven Instance Generator）**：
   - 指定目标自定义类型（来自 `vars-template.json` 的 `types` 定义，如 `skill` / `item` / `quest`）与写入路径；
   - 统一采用三源注入（① 数量；② 当前情境；③ 主 GM/调用方定向规格，含允许嵌套的实例类型范围、是否带动作/叙事标志）；
   - 产出严格过模板类型校验（`normalizeInstance` + 动作编译校验）后确定性落盘；升级候选生成、局内自创咒语入库、发放新物品、生成公告栏委托均复用同一套机制。
2. **基准参考书本 + 本地小模型模型分配**：
   - 结合多世界书（`GAP-001`），将「基准示例」「动作/物品型表」「强度参照表」作为独立参考世界书仅定向注入给生成 Activation（不污染常规角色/正文上下文）；
   - 在配置工作台为其保留独立模型分配槽位，推荐本地部署现代量化小模型（如 Qwen4 35B 级）执行此类强参照填充任务。

## 临时绕法

目前只能把所有物品/自定义动作的复杂 JSON 塞给主 GM 自己硬写，或局外人工手改文件。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
  - 契约层（`src/types.ts`）：新增 `.strict()` 的 `GenerateOpRequestSchema` 并在 `AdjudicationPackageSchema` 挂接可选 `generate_ops`，主 GM 裁决包可在建角 `char_ops` 之后顺序声明批量实例生成请求。
  - Activation 层（`src/agents/skill.ts`）：完整保留 `SkillActivation.generate` 既有升级技能候选接口，并新增 `GeneratedInstanceEntrySchema` / `InstanceGenerationPackageSchema` / `InstanceGenerationRequest` 与 `SkillActivation.generateInstances`（支持 `character` 与 `gm` 双读者投影、三源结构化注入及框架校验重试环）。
  - 规划/校验/落盘纯逻辑层（`src/application/instanceGenerateEffects.ts`）：实现 `summarizeTypeSchema`（递归摘要含嵌套类型、标注 `required`/`derived`/`active_when` 与防环）、`resolveGenerateTarget`（双根路径校验、`array`/`map`/`container` 兼容检验与防重名收集）、`validateGeneratedInstances`（零副作用预检：数量、嵌套自定义类型全量 `normalizeInstance` + `validateRequiredNodes`、`allowed_nested_types` 非空嵌套白名单拦截、`with_action` 门控及 `compileActions`/作用域重名校验）与 `applyGeneratedInstances`（走 `writeVars` `"program"` 通道产出标准可逆 `VarChange[]` 并同步落盘私有/公共动作）。
  - 会话、协调器与 HTTP 入口（`src/application/gameSession.ts` / `src/application/sessionCoordinator.ts` / `src/server/http/routes/activeSession.ts`）：`stepGm` 在同一草稿 `char_ops` 之后原子执行 `generate_ops` 并统一跑级联/触发器/提交，中止零泄漏；新增受控单次入口 `executeGenerateOp` 与 `POST /api/session/generate-ops`（200 / 400 / 404 / 409）。
  - 示例包提示词与前端展示（`data/assets/baitan/prompts/skill.generate.prompt.json`、`web/pages/{config,prompts,home}.js`）：保持内部 ID `skill` / `skill.generate` 不变，扩展双模式协议并升级前端标签为「通用生成」。
  - 测试覆盖（`test/instanceGenerator.test.ts`、`test/instanceGenerateFlow.test.ts`、`test/httpEnvelope.test.ts`、`test/webSessionsHome.test.ts`）：单元、应用流（含 `char_ops` 联动、校验重试、中止零泄漏、精确回滚、升级流兼容）与 HTTP 集成全通过。
- **已迁移至 DESIGN.md**：`§3.2`（GM `generate_ops` 职责）、`§3.3a`（通用生成 activation `skill` / `skill.generate` 三源注入与校验落盘契约）、`§7.2`（缓存画像表）与 `§10.5`（主页模型概览标签）；同步增补 `docs/GLOSSARY.md`（`Schema-Driven Instance Generator` 词条）与 `docs/CODEINDEX.md`。
- **关联提交**：`feat/generic-instance-generator`（工作区待审核提交）
