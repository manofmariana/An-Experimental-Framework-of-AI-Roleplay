# Ofair（Open Framework of AI Roleplay）

AI 角色扮演的开放框架，骨架是三套自研机制——**异步时序调度系统、TAG 过滤与声明式占位符组装、自定义变量与数值规则（WIP）**——真相存于结构化事件日志而非聊天文本。LLM 调用均为无状态 activation（GM/角色/正文），不构成自主 Agent；Agent 版本是基于这些机制的远期产品层（见 ROADMAP P3），不是框架本体。

## 文档体系

文档只有两类：**现在**（当前状态）与**规划**（未来计划）；ADR 记录难逆决策的理由。工程文档集中在 `docs/` 下，本文件与 `README.md`（对外门面）位于根目录。

| 文档 | 类 | 职责 |
|---|---|---|
| `README.md` | 现在 | 对外门面：项目介绍、进度与上手；机制细节以 `DESIGN.md` 为准 |
| `docs/DESIGN.md` | 现在 | 架构基准（总纲）+ `docs/design/`（6 份专题子文档）：现行机制的唯一设计出处；架构性修改必须先读并对齐，修改后同步更新 |
| `docs/ROADMAP.md` | 规划 | 未来计划；规划项落地即移入 DESIGN.md 并从此处删除 |
| `docs/GLOSSARY.md` | 现在 | 领域词汇表：术语定义与冲突消解的唯一口径 |
| `docs/VARIABLES.md` | 现在 | 世界包手册（AI / 机器契约版）：变量树节点、存在性/修改权/从动、路径语法、配方、装配期报错；由 `scripts/gen-variables-doc.ts` 生成，不手改；**字段/契约变动高频同步** |
| `docs/AUTHOR_GUIDE.md` | 现在 | 世界包作者手册（人类版总纲）+ `docs/author/`：纯自然语言、少术语、配鲜活示例；**低频维护**——平时小改只同步 `DESIGN.md` + `VARIABLES.md`，大版本/大规模更新时再统一刷新 |
| `docs/CODEINDEX.md` | 现在 | 改动指向地图（总路由）+ `docs/codeindex/`（6 份分层索引）：逐文件职责/IO/依赖方向；新文件必须先登记再写码 |
| `docs/adr/` | 决策记录 | 难逆且理由不显然的取舍 |
| `docs/devlogs/` | 日志 | 对外开发日志与 Release Notes 归档（`YYYY-MM-DD-devlog.md` + `README.md` 总索引） |
| `docs/BUGS.md` | 现在 | 未解决、难复现 bug 登记 |

治理纪律：

1. **单一出处**：同一内容只在一个文档出现一次，他处只给指针，不重复维护。
2. **只记现状**：已完成的改动只写改后的状态，不写"从 A 改成 B"；已移除的机制视作从未存在。代码注释同此纪律。
3. **注释不引文档**：代码注释只说功能，不引用文档名与章节号。
4. **规划落地即迁移**：规划项完成时把内容从规划移入"现在"文档，规划处不留记录。
5. **写入触发**：改代码 → 同步 CODEINDEX.md；改机制 → 同步 DESIGN.md 与 GLOSSARY.md；难逆取舍 → ADR。文档间发现矛盾 → 以代码现状为准，当场修正文档。

## 技术栈

TypeScript ESM（Node.js，无构建步骤，`tsx` 直接跑 TS）。依赖极少：`openai`（LLM 客户端）、`ws`（WebSocket）、`zod`（契约校验）；前端是无构建的 Vanilla 单页应用。包管理用 npm，无打包/发布流程——本项目是本地运行的私有应用（`private: true`）。

## 常用命令

```bash
npm run dev        # CLI 游玩（tsx src/cli.ts，已冻结：WebUI 是唯一交互界面，CLI 不再是设计对象）
npm run serve      # WebUI 服务（tsx src/server/index.ts，默认 http://127.0.0.1:8787）
npm test           # node --import tsx --test test/**/*.test.ts
npm run typecheck  # tsc --noEmit（改动后必须通过）
npm run test:arch  # 依赖审计（scripts/check-dependencies.ts：禁止边 + 传递依赖 + import 循环）
npm run test:fast  # = test:unit（纯单测套件：严格零 IO，scripts/test-suites.json 的 unit 清单）
npm run test:unit / test:contract / test:application / test:integration
                   # 四层套件（判据见 scripts/run-suite.ts 头部注释：unit 零 IO 纯逻辑；
                   # contract 外部格式/文件 codec + truth Store 文件系统语义；
                   # application GameSession 级 fake ChatPort；integration 真实 HTTP/WS）
npm run check      # 日常门禁 = typecheck + test:arch + test:fast
npm run gen:variables  # 重新生成作者手册 docs/VARIABLES.md（--check 模式防漂移，见 auditContracts 测试）
```

启动器：`Ofair-WebUI.bat`（WebUI + 自动开浏览器）。

## 目录结构

逐文件职责/IO/依赖方向的唯一出处是 `docs/CODEINDEX.md`；新文件必须先登记再写码。顶层布局：

- `src/` — 后端源码：`types.ts`（zod 契约）/ `scheduler/`（纯逻辑调度派生）/ `compile/`（模板渲染）/ `truth/`（真相层与存档）/ `llm/`（ChatPort 与 OpenAI adapter）/ `agents/`（无状态 activation）/ `application/`（会话内核与协调器）/ `server/`（HTTP+WS 后端）/ `contracts/` `resources/` `shared/`
- `web/` — 无构建 Vanilla 单页前端：`pages/*.js` 六页签（游玩/会话/角色/世界/提示词/配置）+ `views/` + store/transport/protocol 三件套
- `test/` — node:test 测试（`builders/` `fakes/` `harness/` 测试基建）
- `scripts/` — 依赖审计与四层套件 runner
- `docs/` — 全部项目文档（见「文档体系」）
- `data/assets/{setId}/` — 世界包：`lores/{bookId}.json`（多世界书目录，兼容旧单文件 `lores.json`；条目 = {id, content, enabled?, order?} 全末端外壳）/ `incident.json`（突发公式配置，参数唯一出处）/ `vars-template.json`（变量模板）/ `vars-tags.json`（TAG 附加文件；二者装配时读取、缺文件拒装，新会话拷入存档 `sys.json`；自由 TAG 名天然可用，无需预登记）/ `effects.json`（数值规则注册表，可选，缺文件 = 空注册表；新会话拷入 `sys.json`）/ `progression.json`（进度配置：经验曲线与加点参数，可选，缺文件 = 无升级机制；新会话拷入 `sys.json`）/ `abilities.json`（行动能力注册表，可选）/ `triggers.json`（通用 DNF 触发器，可选）/ `openings.json`（多开场白，可选）/ `maps.json`（坐标地图与分层区域，可选）/ `maps/` `avatars/` `icons/`（受控图片资产目录，可选）/ `ui/`（可选世界包纯前端事件目录：零配置自动发现 `ui/<event>/index.html` / `ui/<event>.html` 与可选 `ui/events.json`，通过隔离 `iframe` + `ofair:ui:*` `postMessage` 承载保留事件 `creation` 开局创角及游玩期触发器 `ui_event` 受控变量写入）/ `world.json`（初始世界树，可选；新会话 normalize 后作为 world 起点，缺文件 = 仅 time；动作定义 = 树内 `world.actions` 元素）/ `statusbar.json`（状态栏可定制区，可选；缺文件 = 空 zones，存在则新会话机检后拷入存档 run 根）/ `player.json` / `characters/*.json` / `prompts/*.prompt.json`（八份全矩阵：`character.decision` / `character.upgrade` / `secondary.decision` / `skill.generate` / `gm.adjudication` / `gm.incident` / `gm.create_character` / `prose.render`；世界设定/基调卡静态文本内嵌在模板静态文案里）+ `prompts/placeholders.json`（声明式占位符目录，缺文件拒装；示例包 `baitan`，新会话可选）
- `data/users/{username}/` — 用户资源：`secrets.json` / `api-presets/` / `settings.json` / `save/{runId}/` 存档（Generation 布局：`CURRENT` + `generations/{revision}/` 七真相文件；旁路产物留 run 根：`meta.json` / `save-meta.json` / `cache-stats.jsonl` / `statusbar.json` / `llm-recent/`）

## 配置

用户资源三件（`data/users/{username}/` 下）：`secrets.json`（密钥，同 kind 至多一条 active，公共视图只出末 4 位掩码）、`api-presets/{id}.json`（base_url/model/json_mode/reasoning_effort，引用 secret 不复制 key）、`settings.json`（proseWindowTurns 滑窗默认 5 / gmIntervalCycles / agentPresets 三 activation→preset 绑定 / configRevision 配置版本）。根目录旧版 `config.json` 存在且 secrets.json 不存在时，首次读取自动迁移为三资源并改名 `config.json.migrated.bak`（幂等闸）。环境变量 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL`（及 OPENAI_*）为部署级覆盖。全部修改走**配置事务**（`src/application/configService.ts`：baseConfigRevision 乐观并发闸（409）→ 草稿 → 解析三 activation（失败 400 零落盘）→ 原子保存（configRevision+1，与游戏 revision 分离）→ 同一份 resolved 热应用运行中会话（原地更新三个 adapter 与滑窗/GM 间隔；失败回滚资源文件报 500））；world/character 域新会话生效。

服务端部署配置为 `server.json`（项目根，已 gitignore，模板 `server.json.example`）：listen/hostWhitelist/ipWhitelist/allowKeysExposure；`OFAIR_HOST` / `OFAIR_PORT` 优先于 listen 块；缺文件 = 全默认 loopback 放开；basicAuth/ssl/proxy/broadcast 四块接受配置但加载时 warn「已配置但未实现，忽略」（不做半成品假安全）。HTTP 与 WS upgrade 入口统一过 `src/server/accessControl.ts` 纯判定（Host 白名单——loopback 默认放行 localhost/127.*/[::1]；WS Origin 须匹配 Host；ipWhitelist 非空必命中），拒绝 → 403 FORBIDDEN。

## 工程纪律

1. **高内聚**：功能模块化，深模块优于浅模块，反对上帝模块。一个模块一个明确职责，接口窄、实现深；新功能优先落进已有模块的职责边界，装不下才开新文件，开新文件必须先登记 `docs/CODEINDEX.md` 再写码。
2. **低耦合**：多复用已有，少建立专线；重复逻辑公共化。新能力优先走既有的唯一通道——注入经占位符注册表、写盘经 CommitExecutor、mutation 经 SessionCoordinator 队列；层间依赖方向由 `npm run test:arch` 机械守护，禁边不得新增。
3. **重审核**：所有改动动手前先汇报——改动对象、影响范围、能否利用已有内容实现；确认后才动手；范围超出汇报即停下来重新汇报；改完必跑门禁并汇报实测结果。
4. **改 bug 先报根因与方案**：复现/定位后先汇报根因、改动方案、影响面与替代方案，确认后才动手；不得先改后报；修完必须补回归测试并说明覆盖场景。若根因牵出机制语义问题，按新机制变更处理（先对齐设计再改代码）。
5. **M 及以上必须派 Subagent 执行**：单阶段或单次改动的工程量达到 M（含）以上时，必须拆出可独立交付的任务，**新开一个空上下文的 Subagent** 执行（不得复用旧 Subagent、不得用 fork/继承上下文代替），派发提示必须完整写明任务、接口、边界与验收标准；主代理只做接口设计、任务拆分、审核、验收与跨模块整合，不亲自承担主体实现。**例外**：同一任务的后续补充/返工可在原 Subagent 上继续，不必另开；一旦任务目标或范围变成另一件事，必须新开空上下文 Subagent。S 级可直接执行。工程量按 `docs/ROADMAP.md` 的成本量级判定；拆分后的子任务仍按本纪律执行。
6. **Antigravity 协作分工（仅对 Antigravity 生效）**：在 Antigravity 开发环境中，主代理作为 Leader，主要负责架构设计、阶段规划、文档维护（确保项目整体设计一致性）、任务拆解、代码审核与验收；具体的编码与执行工作均通过 `dsh-baton` 派发给 DeepSeek Harness（DSH）中的 DeepSeek 模型作为 Subagent 执行，且**禁止被派发的 DSH 再新开任何 Subagent 或 Agent Team**（派发时设 `team: false` 并在指令中显式禁止嵌套派发；独立任务以 `new_session: true` 开启空会话，同一任务的返工/补充在原会话继续）。**例外**：仅很简单的 bug 修补等极小改动可由 Antigravity 顺手直接完成。本条仅约束 Antigravity 环境，且 DSH 作为被派发执行侧不得再触发第 5、7 条递归派发。
7. **DSH 协作分工（仅对在 DSH 中直接运行的 Leader 会话生效）**：在 DSH 中直接运行的 Leader 会话（使用 Gemini 4 模型）主要负责架构设计、阶段规划、文档维护（确保项目整体设计一致性）、任务拆解、代码审核与验收；具体的编码与执行工作均通过 `subagent` 派发给空上下文 Subagent 执行（不得用 `subagent_fork` 代替独立任务；同一任务的返工/补充在原 Subagent 上继续）。子代理**默认使用** `provider: "antigravity-acp"` 与 `model: "gemini-helium"`（Gemini Helium）。每次派发**必须显式指定**当前约定的 `provider` 与 `model`（若该模型不可用或被会话拒绝，立即停止派发并向用户汇报，不得静默改用其他模型），并禁止 Subagent 嵌套派发。**例外**：仅很简单的 bug 修补等极小改动可由 Leader 顺手直接完成。若 DSH 是被 Antigravity 通过 `dsh-baton` 派发的执行侧，仍受第 6 条约束，不适用本条。
8. **改完自动推送合并**：每个功能或修复在特性分支完成实现、文档同步且本地门禁全绿后，无需再等待用户额外确认，直接按下方「Git 工作流（GitHub Flow）」自动完成：显式暂存提交（严禁混入无关本地改动）→ 推送特性分支 → 创建 PR（`gh pr create`）→ 等待 GitHub Actions `CI` 全绿 → Squash and merge 合入 `main` 并删除特性分支 → 拉取最新 `main` 对齐本地。若遇 CI 失败、合并冲突或外部权限阻塞则立刻停下汇报。

## 开发约定

- TypeScript ESM strict（`noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`）；target/module ES2022，`moduleResolution: bundler`，`noEmit`（运行靠 tsx，无编译产物）。
- 测试用 Node 内置 `node:test`，不加测试框架；测试文件在 `test/*.test.ts`，与源码模块大致一一对应（含 config/compiler/各 truth store/server API/回溯等）。
- Display 接口（`src/display.ts`）是 UI 协议层：CLI 与 WebUI 各是一个实现，GameSession 不感知前端。
- **提示词模板档内化，但代码不热重载**——模板编辑（有活跃会话时写档内副本）下一轮激活生效；改代码后必须重启服务再新建会话验证（存档版本不符会拒绝加载，这是防"旧代码+新模板"混合态的设计，不是故障）。
- 改动后必须 `npm run typecheck` 干净 + `npm test` 全绿。

## Git 工作流（GitHub Flow）

- **`main` 分支受保护**：始终保持可运行且 CI 全绿，禁止直接向 `main` 提交或推送。
- **特性分支**：所有变更从最新 `main` 切出短生命周期分支，命名约定 `<type>/<short-topic>`（`feat/`、`fix/`、`docs/`、`chore/`、`refactor/`）。
- **PR 粒度**：每个独立任务 / Batch / 功能项单独开一个 PR（`gh pr create`），不把多个独立批次混进同一 PR。
- **合并策略**：等待 GitHub Actions `CI` 检查全绿并通过审核后，统一使用 **Squash and merge** 合入 `main`，合并后自动删除特性分支。
- **显式暂存**：始终按路径显式 `git add <files>`，禁止 `git add -A`；绝不提交 `config.json`、`server.json` 或本地临时/私有资产。

## 安全注意

- `config.json` 与 `server.json` 已 gitignore，**绝不提交**（含 LLM API key / 部署配置）；对外配置模板只有 `server.json.example`（用户三资源经 WebUI 配置页维护）。
- WebUI 默认绑 loopback（`127.0.0.1:8787`）；`OFAIR_HOST` 绑非 loopback 地址时服务端会打印公网暴露警告——这是有意设计，不要绕过。
- 读档内副本原则：新会话把世界包 lores.json 拷入存档 `save/{runId}/` Generation 内的 lores.json，运行期增删改只动副本，不污染 `data/assets/` 原始世界包。
