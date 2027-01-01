# Ofair 开发者手册

本手册面向**框架开发者**与需要深入理解运行机制的**世界包作者**，用自然语言解释系统为什么这样设计、各个模块与数据结构如何协作，以及日常开发中最容易踩的坑。

## 与其他文档的分工

| 文档 | 定位 | 遇到什么问题去看它 |
| --- | --- | --- |
| **本手册（`docs/DEVELOPER_GUIDE.md` + `docs/developer/`）** | 面向人类的语义解读 | 想真正看懂某个系统变量或机制「是什么、为什么存在、谁写谁读」 |
| [VARIABLES.md](./VARIABLES.md) | 机器生成的速查契约 | 查精确路径、存在性、修改权、可空性、配方语法与装配报错 |
| [DESIGN.md](./DESIGN.md)（含 `docs/design/`） | 架构基准 | 做架构级改动、查模块契约与不变量 |
| [GLOSSARY.md](./GLOSSARY.md) | 领域词汇表 | 确认术语唯一口径与概念边界 |
| [CODEINDEX.md](./CODEINDEX.md)（含 `docs/codeindex/`） | 改动指向地图 | 找某个职责落在哪个源码文件、查依赖红线 |

> 若本手册的叙述与代码或 [VARIABLES.md](./VARIABLES.md) 出现不一致，以代码现状为准，并当场修正文档。

## 章节目录

1. [第一部分：系统变量全节点指南](./developer/01-system-variables.md)
   - 完整覆盖角色根 `characters.<cid>.*`（含 `location_coord`、`relation`、`tool`、`workingset_item`、`status_effect`、`value_route` 全部嵌套子字段）、世界根 `world.*`，以及只读投影 `time.*` 与其余三个根（`events`、`lores`、`sys`）的定位概览。

*后续章节按需补充。*
