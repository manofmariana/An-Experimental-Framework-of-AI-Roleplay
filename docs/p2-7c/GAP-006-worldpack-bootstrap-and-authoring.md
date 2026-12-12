# GAP-006｜新建世界包与包内核心设定编辑闭环缺失

- **状态**：`open`
- **类型**：GAP（③ 作者工具）
- **严重度**：P1
- **发现阶段**：阶段 1（模拟）
- **涉及文件**：
  - `src/resources/worldRepository.ts`
  - `src/server/http/routes/worlds.ts`、`src/server/http/routes/characters.ts`、`src/server/http/routes/actions.ts`
  - `web/pages/home.js`、`web/pages/world.js`、`web/pages/characters.js`、`web/pages/prompts.js`

## 我原本想做什么

在 WebUI 中能够从零新建一个空白（或基于模板克隆的）世界包（如 `Starfall`），并在作者工作台内完成全套核心玩法设定的搭建与修改，而无需频繁离开界面去文件系统手工复制、拼接十余个 JSON 文件。

## 卡在哪

目前 WebUI 作者页仅覆盖了部分世界包文件，存在明显断层：
1. **无新建/复制/删除世界包入口**：必须手工在 `data/assets/` 下建目录并复制全部必选文件（缺任一文件新会话即拒装）。
2. **无新建/删除角色入口，且角色页编辑不完整**：`web/pages/characters.js` 只能编辑已有角色的基础档案/位置/固有标签/初始记忆，无法新建或删除角色，也无法编辑角色的自定义 `vars` 初值（如属性、背包、初始技能）、联络 `tools` 与私有 `actions`。
3. **世界包多类核心玩法文件无基线 UI 入口**：`tags.json`（TAG 注册表）、`world.json`（初始世界树、初始时钟与公共 `world.actions`）、`effects.json`（数值规则注册表）、`progression.json`（进度/升级配置）、`incident.json`（突发配置）目前全部没有包基线编辑入口（部分仅能在进入活跃会话后经状态直编改档内副本）。

## 创作者工具化思路

- 提供世界包脚手架工具（新建空包 / 从现有包克隆 / 删包），自动生成合法最小骨架；
- 补齐角色新建/删除，以及角色自定义 `vars` 初值、联络 `tools`、私有动作编辑；
- 按阶段 1 模拟暴露的实际频次，为 `tags.json` / `world.json`（含 `world.actions`）/ `effects.json` / `progression.json` / `incident.json` 补齐对应包基线编辑工具与即时校验反馈。

## 临时绕法

手工在磁盘 `data/assets/{setId}/` 拷贝 `baitan` 文件后逐个手改 JSON，再重启或刷新 WebUI 检验。

## 改动方案与迁移记录（状态变为 fixed 时填写）
- **改动摘要**：
- **已迁移至 DESIGN.md**：
- **关联提交**：
