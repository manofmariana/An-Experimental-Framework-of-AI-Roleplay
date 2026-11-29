# 状态栏模板 = run 根旁路产物（不进 Generation）

**决定**：可定制区模板 `statusbar.json` 放存档 run 根（`save/{runId}/statusbar.json`），与 `meta.json` / `save-meta.json` / `cache-stats.jsonl` 同属旁路产物，不进入 Generation 七真相文件集，不参与 `SAVE_SCHEMA_VERSION` 版本闸与 `validateSaveSet` 跨文件不变量。世界包基线 `data/assets/{setId}/statusbar.json` 可选；新会话结构 + 语义机检后把规范化副本写入 run 根，续档只读档内副本、不回读包（缺文件 = 空 zones，前端回退兜底树）。`GET/PUT /api/statusbar` 双模式：有活跃会话读写档内副本（PUT 只做 schema + 变量声明语义机检后 `.tmp → rename` 原子写文件，不进入直编队列、不推 revision）；无会话读写包基线（PUT 写包文件 + markStale，新会话生效）。

**为什么**：状态栏模板是视图配置，不是真相；它不影响任何 activation 的上下文、存档一致性或回溯语义。放进 Generation 会把它变成第八个真相文件——要么升 `SAVE_SCHEMA_VERSION` 并改 31→32 迁移链（旧档全拒载），要么破坏「每个 Generation 固定文件集」的口径做可选文件；且模板编辑必须走 CommitExecutor/协调器串行队列、推 revision、广播 transition，为一次纯 UI 编辑付出真相提交成本。放在 run 根沿用既有旁路产物的先例：跨回滚与跨代保留（模板不是某一步的产物，不应随步回滚）、不占 Generation、没有版本耦合；「新会话拷入副本、运行期只动副本」的口径仍然成立（每个存档一份，不污染世界包）。

**代价**：该文件没有 Generation 的原子提交屏障与 `validateSaveSet` 兜底，需自带同目录临时文件 + rename 的原子写，并在写入前与读取时各做一次严格解析（损坏的 GET 按 500，PUT 校验失败 400 零落盘）；模板保存不会自动广播给其他标签页（持有方保存后本地重渲，其他页需重新取数）；ROADMAP 原文「档内副本第九文件」的编号口径作废，文档统一按 run 根旁路产物描述。Agent 写路径白名单仍属 P3，本层只有人类 PUT。

**备选（未采纳）**：① Generation 第八文件——见上，版本链或固定文件集两者都要破；② 并入 `sys.json`——sys 是全档唯一版本盖章点且 codec 严格，UI 配置进入会扩大真相面并耦合存档版本；③ 全局用户设置——模板按世界包/存档分化，全局共享会丢失「每档副本」语义。
