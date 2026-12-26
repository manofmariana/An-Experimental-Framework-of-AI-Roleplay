# 改动指向地图（总路由）

> 新文件必须先在对应分层索引中登记（路径 / 职责 / IO / 依赖方向），再写码；职责变化时同步更新。
> 顶层目录布局见 [AGENTS.md](../AGENTS.md)；层间依赖禁止边与循环依赖由 `scripts/check-dependencies.ts` 机械守护（`npm run test:arch`）。

---

## 分层索引导航

| 分层索引 | 覆盖目录 | 层级定位 |
|---|---|---|
| [codeindex/core.md](./codeindex/core.md) | `src/shared/`、`src/vars/`、`src/tags/`、`src/scheduler/`、`src/compile/` | **纯逻辑核心层**：零 IO、零 LLM/server 依赖的确定性基础算法、变量树、TAG 求值、DES 调度与提示词编译器 |
| [codeindex/truth-and-resources.md](./codeindex/truth-and-resources.md) | `src/contracts/`、`src/resources/`、`src/truth/` | **契约、资源与真相层**：共享传输契约、世界包/用户资源仓储、七真相 Store 与 Generation 原子存档 |
| [codeindex/application.md](./codeindex/application.md) | `src/` 根、`src/llm/`、`src/agents/`、`src/application/` | **应用与激活层**：CLI/配置入口、多协议 LLM 适配、四类无状态 Activation、效果规划器与会话内核/协调器 |
| [codeindex/server.md](./codeindex/server.md) | `src/server/` | **服务端传输层**：HTTP REST 路由、WebSocket 推送控制、访问控制与安全校验 |
| [codeindex/web.md](./codeindex/web.md) | `web/` | **无构建前端**：单页应用壳、样式令牌、无 `innerHTML` 通用组件、六页签工作台与纯逻辑视图模型 |
| [codeindex/tests-and-scripts.md](./codeindex/tests-and-scripts.md) | `scripts/`、`test/` | **工程脚本与测试套件**：依赖审计、四层套件 runner、变量手册生成器与全量测试基建/用例 |

---

## 层间依赖红线（`npm run test:arch` 机械守护）

| 来源目录 | 禁止依赖（含传递依赖） | 原因 |
|---|---|---|
| `src/shared/` | `src/` 其余全部目录（仅允许同层互引） | 零依赖跨层基础工具（路径安全 / 骰子 / 公式 / 图片校验） |
| `src/contracts/` | `truth` / `agents` / `server` / `llm` / `application` | 共享契约层不依赖业务实现 |
| `src/resources/` | `truth` / `agents` / `server` / `llm` / `compile` / `scheduler` / `config.ts` | 只允许依赖 `shared` / `contracts` / `types`（`config → resources`，禁反向） |
| `src/vars/` | `node:` / `openai` / `ws` / `llm` / `server` / `truth` / `application` / `agents` / `scheduler` | 变量树纯逻辑，值与注册名集合一律由调用方注入 |
| `src/tags/` | `node:` / `openai` / `ws` / `llm` / `server` / `truth` / `application` | TAG 求值纯逻辑，变量值由调用方 scope 注入 |
| `src/scheduler/` | `node:` / `openai` / `ws` / `llm` / `server` / `truth` / `application` | DES 调度纯逻辑，无 IO 与真相层依赖 |
| `src/compile/` | `server` / `truth` / `llm` / `application` | 纯提示词渲染器 |
| `src/truth/` | `agents` / `server` / `llm` / `application` | 真相层不反向依赖上层编排与传输 |
| `src/llm/` | `server` / `application` / `agents` | LLM 客户端层不反向依赖上层 |
| `src/agents/` | `openaiChatAdapter.ts` / `callLog.ts` / `openai` | 只依赖 `ChatPort` 抽象端口，不直连具体 SDK/adapter |
| `src/application/` | `server` | 传输层反向依赖应用层，禁止环路 |
