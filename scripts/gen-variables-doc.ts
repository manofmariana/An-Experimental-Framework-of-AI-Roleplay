/**
 * 作者变量手册生成器：从框架声明树与存在性/修改权策略表生成 docs/VARIABLES.md。
 *
 * 数据源（代码常量）：SYSTEM_CHAR_CHILDREN / SYSTEM_WORLD_CHILDREN（声明树：节点类别、
 * nullable、formula）+ CHARACTER_FIELD_POLICY / WORLD_FIELD_POLICY（逐路径存在性/修改权）。
 * 作者变量的默认规则（可缺 + 自由 + formula→从动）写在手册固定段落里。
 *
 * 用法：
 *   tsx scripts/gen-variables-doc.ts          # 生成/覆盖 docs/VARIABLES.md
 *   tsx scripts/gen-variables-doc.ts --check  # 与磁盘全文比对，不一致 exit 1
 *
 * 防漂移：契约测试调用 renderVariablesDoc() 与落盘全文比对（不新建测试文件）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHARACTER_FIELD_POLICY,
  SYSTEM_CHAR_CHILDREN,
  type FieldPolicy,
} from "../src/vars/systemChar.js";
import { SYSTEM_WORLD_CHILDREN, WORLD_FIELD_POLICY } from "../src/vars/systemWorld.js";
import type { DeclNode } from "../src/vars/template.js";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DOC_PATH = path.join(ROOT, "docs", "VARIABLES.md");

type DeclMap = Readonly<Record<string, DeclNode>>;

interface FrameworkRow {
  readonly path: string;
  readonly presence: string;
  readonly write: string;
  readonly nullable: string;
  readonly derived: string;
}

/** 声明树按根内点分路径取节点；策略路径必须可解析（缺失 = 代码常量漂移，直接报错）。 */
function declAt(children: DeclMap, relPath: string): DeclNode {
  const segments = relPath.split(".");
  let map = children;
  for (const [index, segment] of segments.entries()) {
    const node = map[segment];
    if (node === undefined) {
      throw new Error(`框架策略路径 "${relPath}" 不在声明树内（第 ${index + 1} 段 "${segment}"）`);
    }
    if (index === segments.length - 1) return node;
    if (node.kind !== "container") {
      throw new Error(`框架策略路径 "${relPath}" 穿过非容器节点（第 ${index + 1} 段 "${segment}"）`);
    }
    map = node.children;
  }
  throw new Error(`框架策略路径 "${relPath}" 为空`);
}

/** 单条策略 → 手册表格行（存在性/修改权取策略表，可空/从动取声明树）。 */
function rowOf(prefix: string, relPath: string, policy: FieldPolicy, children: DeclMap): FrameworkRow {
  const decl = declAt(children, relPath);
  const terminal = decl.kind === "terminal";
  return {
    path: `${prefix}${relPath}`,
    presence: policy.presence === "required" ? "必须有" : "可缺",
    write: policy.write === "program" ? "仅程序" : "自由",
    nullable: terminal ? (decl.nullable === true ? "是" : "否") : "—",
    derived: terminal && decl.formula !== undefined ? "是" : "否",
  };
}

function rowsOf(
  prefix: string,
  policies: Readonly<Record<string, FieldPolicy>>,
  children: DeclMap,
): FrameworkRow[] {
  return Object.entries(policies).map(([relPath, policy]) => rowOf(prefix, relPath, policy, children));
}

function markdownTable(rows: readonly FrameworkRow[]): string {
  const lines = [
    "| 路径 | 存在性 | 修改权 | 可空 | 是否从动 |",
    "|---|---|---|---|---|",
    ...rows.map(
      (row) => `| \`${row.path}\` | ${row.presence} | ${row.write} | ${row.nullable} | ${row.derived} |`,
    ),
  ];
  return lines.join("\n");
}

/** 生成手册全文（末尾带一个换行；防漂移测试与 --check 都以此为准）。 */
export function renderVariablesDoc(): string {
  const characterRows = rowsOf("characters.<cid>.", CHARACTER_FIELD_POLICY, SYSTEM_CHAR_CHILDREN);
  const worldRows = rowsOf("world.", WORLD_FIELD_POLICY, SYSTEM_WORLD_CHILDREN);

  return [
    "# 变量手册（作者视角）",
    "",
    "本文件由代码常量生成，不要手工编辑；改声明或策略后重新生成（见 §9）。",
    "",
    "## 1. 变量树总览",
    "",
    "变量空间 = 四个内容根 + 一个程序根：",
    "",
    "| 根 | 形态 | 说明 |",
    "|---|---|---|",
    "| `characters` | 目录 | 键 = CID，值 = 该角色的完整实例树；角色之间互不共享节点 |",
    "| `world` | 单树 | 世界变量；`world.time` 是时钟分支 |",
    "| `events` / `lores` | 内容数组 | 结构由代码固定，与变量共用节点模型与路径语法；不开放从动公式与通用写入口 |",
    "| `sys` | 程序空间 | `sys.<key>` 是存档元数据，不进变量树，只由程序读写 |",
    "",
    "节点只有五类，目录与数组不能互相降级：",
    "",
    "| 节点 | 寻址 | 例子 |",
    "|---|---|---|",
    "| 容器 | 子键 | `level`、`location`、`stats` |",
    "| 目录 | 键 | `characters`（键 = CID） |",
    "| 数组 | 下标 `[n]` | `relations[0]`、`skills[1]`、`world.actions[0]` |",
    "| 键值映射 | 键名 `.键名` | `resources.HP`、`resources.MP`（动态键，见 §4「键值映射容器（map）」） |",
    "| 末端 | 字段本身 | `name`、`level.current`、`world.time.h` |",
    "",
    "目录段用键，数组段用 `[n]`，键值映射段用 `.键名`；`[*]` 在目录上遍历每个键、在数组上遍历每个下标、在映射上遍历每个动态键。",
    "",
    "末端值类型（`valueType`）封闭集：",
    "",
    "| 值类型 | 实例值 | 说明 |",
    "|---|---|---|",
    "| `number` | 有限数 | 唯一可挂 `expr` 公式的类型；`+=` / `-=` 只对它有效 |",
    "| `string` | 字符串 | |",
    "| `boolean` | 布尔 | |",
    "| `number_list` | 有限数数组 | 整数组读写；渲染为顿号连接（`1、2、3`） |",
    "| `string_list` | 字符串数组 | 唯一可挂 `union` 公式的类型；`attachtags`/`tags` 用它是纯名集合 |",
    "| `tag_list` | `{name, level}` 数组 | 内容侧 TAG 挂载表（level 1-7 整数） |",
    "",
    "## 2. 末端的三个属性",
    "",
    "末端 = 树里真正存值/算值的位置（**逻辑末端**），不等于程序数据结构里的叶子节点：运行时每个末端都是外壳 `{value, tags, formula?}`——外壳自身是对象，`value` 才是标量或扁平数组，`tags` 挂在同一外壳上；程序侧真正的叶子在外壳内部，框架语义把整个外壳当作一个末端。只有末端才能挂 TAG、声明 formula、被路径读写/加点。",
    "",
    "末端由三个相互正交的属性描述：",
    "",
    "| 属性 | 取值 | 回答的问题 |",
    "|---|---|---|",
    "| 存在性 | 可缺 / 必须有 | 节点能不能缺 |",
    "| 修改权 | 自由 / 仅程序 | 谁能写 |",
    "| 从动 | 否 / 是（带公式） | 值从哪来 |",
    "",
    "### 存在性：可缺 / 必须有",
    "",
    "- 可缺（`optional`）：实例可以没有这个末端；缺 = 无值，不报错。作者变量默认。",
    "- 必须有（`required`）：装配（新档）、续档（迁移后）与直编后必须存在；缺失 = 拒绝并报路径。",
    "- 存在性只约束「节点是否存在」，不约束值与修改权；容器/目录/数组的「必须有」只要求节点存在，空容器/空数组合法。",
    "- 声明另可标 `nullable`：值可为 null（null = 无值，不是节点缺失）。框架字段里 `channel`、`timer`、`initiative.value`、`initiative.group` 可空。",
    "",
    "### 修改权：自由 / 仅程序",
    "",
    "- 自由：GM deltas（若注入面告知）、动作 effects、加点、直编都可写；是否让 GM 写，由作者在注入面决定。",
    "- 仅程序：通用写入与直编都拒绝，只有程序专用通道（调度、升级账本、技能线、建角、迁移）可写。",
    "- 从动末端必然是「仅程序」，但「仅程序」不必然从动：`timer`、`cid` 是程序手写的机制值。",
    "",
    "### 从动：值由公式算",
    "",
    "- 末端声明 formula（`expr` / `union` / `scan`）后即从动：由整根级联维护，任何写入通道都不接收手写值。",
    "- 从动的修改权恒为「仅程序」；它可以是「可缺」或「必须有」——存在性只要求节点在，值仍由级联写。",
    "- 公式与 TAG condition 共用「所属根投影后的整棵树」：框架字段与作者变量同作用域，角色根另可读只读 `time` 投影。",
    "",
    "## 3. 框架变量表",
    "",
    `下表由代码常量生成（声明树与存在性/修改权策略表），共 ${characterRows.length + worldRows.length} 行：\`characters\` ${characterRows.length} 行、\`world\` ${worldRows.length} 行。`,
    "",
    "说明：",
    "",
    "- 「可空」列只对末端有意义：`—` = 容器/数组（节点整体不接收 null，容器内末端各自判定）。",
    "- 「是否从动」列只对末端有意义：框架字段当前全部是普通末端；作者变量声明 formula 后为从动。",
    "- 修改权按行给出：容器/目录/数组行也带修改权，实际使用上容器多整体 `=` 写入、末端逐字段写；`world.time` 例外，整棵子树仅程序。",
    "- 角色根另有只读求值投影 `time.{y,m,d,h,min}`（来自 `world.time`，不落盘、不可写），不占本表行；`characters` 不列 `time.*`。",
    "- `world` 根、`characters` 目录与 `events` / `lores` 数组本身为必须有（空容器/空数组合法），不占上表行。",
    "",
    `### 3.1 characters（${characterRows.length} 行）`,
    "",
    markdownTable(characterRows),
    "",
    `### 3.2 world（${worldRows.length} 行）`,
    "",
    markdownTable(worldRows),
    "",
    "## 4. 作者变量",
    "",
    "作者变量在 `vars-template.json` 的 `world.children` / `character.children` 下声明，默认规则：",
    "",
    "| 维度 | 默认 |",
    "|---|---|",
    "| 存在性 | 可缺 |",
    "| 修改权 | 自由 |",
    "| 从动 | 否 |",
    "",
    "声明 `required` 后改为「必须有」：",
    "",
    "```json",
    "{",
    '  "world": { "children": {} },',
    '  "character": {',
    '    "children": {',
    '      "hp": { "valueType": "number", "required": true },',
    '      "stamina": "number"',
    "    }",
    "  }",
    "}",
    "```",
    "",
    "`hp` 必须有（缺失 = 装配/续档/直编拒绝并报路径）；`stamina` 可缺。`required` 只要求存在，字段仍可自由写。",
    "",
    "声明 formula 后改为「从动 + 仅程序」：",
    "",
    "```json",
    "{",
    '  "valueType": "number",',
    '  "formula": {',
    '    "expr": "origin + bonus",',
    '    "binds": { "origin": "stats.STR.origin", "bonus": "stats.STR.bonus" }',
    "  }",
    "}",
    "```",
    "",
    "binds 的值是根内相对路径（角色根从该角色树顶起算，世界根从 `world` 起算），也可以写 scan 绑定；`union` 只用于 `string_list` 末端（`tags` 池）。",
    "",
    "角色根有两个由作者模板声明的保留名，不占框架表行：`attachtags` = 普通 string_list 末端（自由写、GM 挂 TAG 的写入点）；`tags` = union 从动池（仅程序，升级门控与 TAG 过滤都读它）。",
    "",
    "### 数值规则 scan 与效果分类",
    "",
    "`effects.json`（世界包可选）是词条规则书；新会话拷入 `sys.effectsRegistry`。`patterns` 的每条规则必须含 `stat`/`op`/`value` 命名捕获组，可选 `percent`（`%` 记号）与 `cond`：",
    "",
    "```json",
    "{",
    '  "patterns": {',
    '    "mod": { "regex": "(?<stat>攻击)\\\\s*(?<op>[+\\\\-])\\\\s*(?<value>\\\\d+)(?<percent>%)?" }',
    "  },",
    '  "groups": { "skill:holy": { "stackable": false } }',
    "}",
    "```",
    "",
    "- 词条只分 flat（`+X`/`-X`）与 percent（`+Y%`/`-Y%`）；旧 `*f`/`/d` 在求值层自动换算为 percent（`*1.5 = +50%`、`*0.8 = -20%`、`/2 = -50%`），非正系数拒绝。需要 `+Y%` 的 pattern 必须捕获 `percent`，否则 `+20%` 会按 flat 20 解析。",
    "- 不写 `groups` = 全部分类归 `other`、全部可叠加、只有一个普通乘区。`groups` 只列例外：`stackable` 缺省 true、`independentMultiplier` 缺省 false；`other` 保留，禁止改写。",
    "- scan 的 `source` 项可为同根 string 路径，或 `{path, group?, groupBy?, groupPrefix?}`：`group` 是常量分类；`groupBy` 相对源宿主对象读取 string 分类字段（无通配，分类字段须在模板声明）；两者互斥；`groupPrefix` 只配 `groupBy`。",
    "- 可叠加组 flat/percent 各自求和；不可叠加组每个桶取绝对值最大（平手取先出现）；普通组合并成一个普通乘区，独立组各自成区；每区 `max(0, 1 + Σpercent/100)`，四个 -50% 清零；flat 先加到 base，不参与钳制。",
    "- 技能元素可选 `category`；需在变量模板的 `skill` 元素类型中声明为 string 末端。物品/特性分类由世界包自定义。",
    "",
    "内置数值算子 `get_buffs`（与 `expr` / `union` 并列）只挂在 `number` 末端，按同一套规则聚合词条：",
    "",
    "```json",
    "{",
    '  "valueType": "number",',
    '  "formula": {',
    '    "op": "get_buffs",',
    '    "base": "origin",',
    '    "sources": ["equipments.head[*].effects", "skills[*].effects"]',
    "  }",
    "}",
    "```",
    "",
    "- 字段：`base`（聚合起点，相对声明作用域——根上声明按根、数组/映射元素与 `types` 内声明按元素结构根）、`sources`（词条来源，路径字符串或 `{path, group?, groupBy?, groupPrefix?}`）、`pattern?`（规则 id，缺省 `buff`）、`target?`（目标名，缺省 = 当前 `map` 键名）。",
    "- `sources` 始终按属主根（`world` / 单个 `character`）解析，不随声明位置加元素前缀；`group` / `groupBy` / `groupPrefix` 与 scan 同口径。",
    "- 声明在 `map` 元素结构内且省略 `target` 时，每个动态键各自成为目标（`stats.ATKP.max` 取 `target = \"ATKP\"`），互不串扰；省略 `target` 的非 `map` 位置拒装。",
    "- 聚合公式与 scan 一致：`(base + Σflat) * max(0, 1 + Σ普通百分比/100) * Π独立乘区`；`base` 有声明无实例时跳过重算。",
    "",
    "### 分类数组与容量",
    "",
    "结构化数组可把**数组名注册为分类**（`category: true`），并为它声明容量：",
    "",
    "```json",
    "{",
    '  "world": { "children": {} },',
    '  "character": {',
    '    "children": {',
    '      "equipments": {',
    '        "children": {',
    '          "head": { "array": { "type": "item" }, "category": true, "maxItems": 1, "overflow": "reject" },',
    '          "hands": { "array": { "type": "item" }, "category": true, "maxItems": 2, "overflow": "evict-oldest" }',
    "        }",
    "      }",
    "    }",
    "  },",
    '  "types": {',
    '    "item": { "children": { "name": "string", "describe": "string", "category": "string" } }',
    "  }",
    "}",
    "```",
    "",
    "- 数组名就是分类名；元素结构的根必须直接声明 string 末端 `category`，成员值必须严格等于数组名（整数组、元素级、末端级写入都强制，后两者经祖先数组预校验）。",
    "- 同一根（world 整体 / 单个 character 模板整体）内同名分类数组 = 歧义拒装；world 与 character 可同名，按根各自解析。分类数组不得嵌套在数组元素结构内。",
    "- `maxItems`（正整数）与 `overflow`（`evict-oldest` / `reject` / `confirm-evict-oldest` / `choose-victim` / `choose-replace`）必须同时给出，缺省 = 无上限。容量与分类成员在装配、续档、直编与写入时都强制（整数组、元素级、末端级写入统一经祖先数组预校验），超容量即拒绝。",
    "- 按分类插入的元素必须补齐元素结构声明的全部 required 字段（插入 API 是元素创建主入口）。",
    "- `overflow` 只在按分类插入时消费：按 `item.category` 找到同名分类数组，校验成员资格，满容量时按策略处理：`evict-oldest` 淘汰下标 0（数组顺序即时间序）后追加；`reject` 拒绝；`confirm-evict-oldest` 请玩家确认后淘汰下标 0 并追加；`choose-victim` 请玩家指定被淘汰下标，新元素追加到末尾；`choose-replace` 请玩家指定下标，新元素原地替换该位。落账仍经单一写入口整数组 `=`。",
    "- 交互策略先经 `inspectCategoryOverflow` 预检（未满 / 无上限 / 确定性策略 = `null`；满容量返回策略、分类、路径、容量、现有元素与待插入元素），再把玩家决策回填 `insertByCategory` 的 `resolution`（`confirm` / `evict` / `replace` / `skip`）。决策与策略不匹配或下标越界 = 拒绝且零落账。",
    "- 无 UI（headless/CLI，未提供 `resolution`）时三种交互策略确定性兜底为淘汰下标 0 并追加（等价 `evict-oldest`），不阻塞流程。",
    "- 找不到分类数组时 API 拒绝并列出既有分类名；是否落普通库存由调用方决定。分类数组的 `category` 与数值规则的效果分类不是同一概念：同一 item 若还要参与效果扫描，效果分类不要复用成员 `category` 字段，用 `group` 常量或另设字段。",
    "- 当前只提供后端 API（`inspectCategoryOverflow` 预检 / `insertByCategory` 落账），动作与前端面板接线在后续阶段。",
    "",
    "### 结构不省略",
    "",
    "容器、目录、数组都不是末端——它们不参与写值、加点与公式，必须继续展开到末端。手册与编辑器都按完整层级呈现，不省略中间层：",
    "",
    "```",
    "stats                    容器（不是末端）",
    "└─ HP                    容器（不是末端）",
    "   ├─ origin             末端 number   ← 加点目标写到这里",
    "   ├─ max                末端 number（从动）",
    "   └─ current            末端 number",
    "relations                数组（不是末端）",
    "└─ [0]                   元素对象（不是末端）",
    "   ├─ cid                末端 string",
    "   ├─ name               末端 string",
    "   └─ impression         末端 string",
    "equipments               容器（不是末端）",
    "└─ head                  数组（不是末端）",
    "   └─ [0]                元素对象（item 结构：count / name / describe / effects / attachtags）",
    "```",
    "",
    "规则：路径必须解析到末端才可读写 / 加点 / 挂公式。`stats.HP`、`relations[0]`、`equipments.head` 都只是中间层，不能当目标；`{value, tags, formula?}` 外壳只出现在末端。",
    "",
    "### 键值映射容器（map）",
    "",
    "键值映射 = 同质字典：所有动态键共享同一个元素结构。与结构化数组严格对偶——数组按下标 `键[i]` 逐个访问，映射按键名 `键.键名` 访问。",
    "",
    "```json",
    "{",
    '  "character": {',
    '    "children": {',
    '      "resources": { "map": { "type": "resource" } },',
    '      "traits": { "map": { "type": "resource", "keys": ["HP", "MP"] } },',
    '      "flags": { "map": { "children": { "on": "boolean", "note": "string" } } }',
    "    }",
    "  },",
    '  "types": {',
    '    "resource": {',
    '      "children": {',
    '        "origin": "number",',
    '        "max": { "valueType": "number", "formula": { "expr": "origin", "binds": { "origin": "origin" } } },',
    '        "current": "number"',
    "      }",
    "    }",
    "  }",
    "}",
    "```",
    "",
    "- 元素声明两种形态：`{type}` 引用 `types` 结构别名（解析期内联），或 `{children}` 内联对象结构；元素结构的根必须是对象结构（不得又是数组或映射）。",
    "- `map` 节点不得与 `children` / `array` / `valueType` / `formula` / `category` / `maxItems` / `overflow` 混用（分类与容量是数组特性）。",
    "- 可选 `keys` = 封闭定键表（非空、不得重复、键名须合法）；省略 = 开放动态键，运行期写入未存在的键自动物化。封闭表只约束键集合，不强迫每个键都初始化（缺键按「可缺」）。",
    "- 实例 = 普通对象：动态键 → 元素对象。动态键名须非空、不是保留名 `value`/`tags`/`formula`、不含 `.`/`[`/`]`、不是纯数字、不是 `*`。",
    "- 路径：精确键 `resources.HP.current`；只读遍历 `resources[*].current`（写路径不接受通配）；映射层用数字下标（`resources[0]`）= 拒绝。封闭表之外的键在路径解析、实例 normalize 与写入时都拒绝。",
    "- 元素结构内的 `formula` 以元素结构根为基准声明（与数组元素同口径）：上例 `max = origin` 对每个动态键各自成立，`resources.HP.max` 只依赖 `resources.HP.origin`，互不串扰；写入 `resources.SP.origin` 会自动物化 `SP` 容器并级联算出 `SP.max`。",
    "- TAG 附加：映射节点整型挂载 `{ \"tags\": [...], \"map\": \"resource\" }`（内联元素用 `\"*\"`），条目扇出到该映射下所有动态键的元素末端（路径以 `[*]` 占位）。",
    "",
    "### 加点目标",
    "",
    "`progression.json` 的 `allocate.targets` 是加点目标的唯一来源（缺 `allocate` = 无目标）：",
    "",
    "```json",
    "{",
    '  "allocate": {',
    '    "targets": [',
    "      {",
    '        "id": "hp",',
    '        "path": "characters.{cid}.stats.HP.origin",',
    '        "label": "生命",',
    '        "mode": { "kind": "fixed", "value": 1 },',
    '        "gate": { "tags": ["战士"], "minLevel": 3 }',
    "      }",
    "    ]",
    "  }",
    "}",
    "```",
    "",
    "- `path` 必须是 `characters.{cid}.` 开头的绝对路径，解析到 number 末端；从动末端、容器、数组都不能作为目标。",
    "- `mode`：`fixed`（固定增量）或 `dice`（掷骰公式，如 `1d8`）。",
    "- `gate`：`tags` 要求角色 `tags` 池含全部项，`minLevel` 要求 `level.current` 达标，二者同时给出 = AND；任一目标锁定 = 整个升级步拒绝。",
    "- `expPath` 同形（如 `characters.{cid}.exp`），同样拒绝从动末端。",
    "",
    "## 5. 路径语法",
    "",
    "只有两种形态：",
    "",
    "| 形态 | 用在哪 | 例 |",
    "|---|---|---|",
    "| 绝对路径 | 动作定义、deltas、占位符、直编、`expPath` / `allocate.path` | `characters.C1001.stats.HP.current`、`characters[*].level.current`、`world.time.h` |",
    "| 根内相对 | 模板 binds、公式 | 角色根：`level.current`、`stats.HP.origin`、`time.h`；世界根：`time.h` |",
    "",
    "规则：",
    "",
    "- 绝对路径首段 = 根：`characters` / `world` / `events` / `lores`；`sys` 是程序路径空间（`sys.<key>`），不参与变量树。",
    "- 目录段用键（`characters.C1001`），数组段用 `[n]`（`relations[0].name`、`skills[1].name`）。",
    "- `[*]` 是遍历：目录上遍历每个键、数组上遍历每个下标；只用于读取/从动/附加解析，写路径不接受通配。",
    "- `{cid}` / `{actor}` / `{target}` 是模板键名占位，不是路径语法：装配/执行前替换为具体键，替换完成后才进入路径解析；不产生遍历。",
    "- 没有 `vars.` 层级：写 `characters.C1001.name`，不写 `characters.C1001.vars.name`。",
    "- 末端选择子 `.value` / `.tags` 沿用既有口径（外壳的取值/挂载面），不改变上面两种形态。",
    "",
    "## 6. 三个配方",
    "",
    "### 6.1 资源型（HP / MP）",
    "",
    "```text",
    "stats.HP",
    "├─ origin    number   可缺 自由   普通   // 加点落位；默认不暴露给 GM",
    "├─ max       number   可缺 仅程序 从动   // max = origin + buff",
    "└─ current   number   可缺 自由   普通   // 运行值；GM 直接调整",
    "```",
    "",
    "- `max` 带 formula：任何手写通道拒写，由级联重算。",
    "- `current` / `origin` 是普通末端，可自由写；是否让 GM 看见由注入面决定。",
    "- 加点目标指向 `characters.{cid}.stats.HP.origin`。",
    "",
    "### 6.2 可加成长型",
    "",
    "```text",
    "stats.STR",
    "├─ origin    number   可缺 自由   普通   // 原始值 / 开局值",
    "├─ theory    number   可缺 仅程序 从动   // theory = origin + (当前时间 - 开局时间)",
    "└─ real      number   可缺 自由   普通   // 游戏内生效值；加点落位",
    "```",
    "",
    "```json",
    "{",
    '  "valueType": "number",',
    '  "formula": {',
    '    "expr": "origin + now_h - start_h",',
    '    "binds": { "origin": "stats.STR.origin", "now_h": "time.h", "start_h": "stats.STR.start_h" }',
    "  }",
    "}",
    "```",
    "",
    "- `time.h` 是角色根的只读时间投影，根内相对路径，不写成跨根绝对路径；跨日累计同样可绑 `time.d` / `time.y`。",
    "- `start_h` 是作者另行声明的开局锚字段；没有锚时可省略该差项。",
    "- `real` 是普通末端，加点写它；`theory` 只读，用于展示与对照。",
    "- 加点目标指向 `characters.{cid}.stats.STR.real`。",
    "",
    "### 6.3 门控型（加点目标 + gate）",
    "",
    "```json",
    "{",
    '  "allocate": {',
    '    "targets": [',
    "      {",
    '        "id": "mag",',
    '        "path": "characters.{cid}.stats.MAG.real",',
    '        "label": "魔力",',
    '        "mode": { "kind": "fixed", "value": 1 },',
    '        "gate": { "tags": ["法师"], "minLevel": 3 }',
    "      }",
    "    ]",
    "  }",
    "}",
    "```",
    "",
    "- `gate.tags` 的每个名字都必须出现在角色的 `tags` 池（`tags` 池本身是 union 从动，见 §4）。",
    "- `gate.minLevel` 要求 `level.current` 达到门槛；任一目标锁定 = 整个升级步拒绝。",
    "- 目标字段必须是普通 number 末端；从动末端不能作为加点目标。",
    "",
    "### 只读 time 在公式里的用法",
    "",
    "- 角色根公式可以绑 `time.y` / `time.m` / `time.d` / `time.h` / `time.min`（根内相对路径）；世界根公式可以绑 `time.h` 等。",
    "- `time` 的值来自 `world.time`，不落盘、不可写，也不进占位符/动作/直编的绝对路径空间。",
    "- 写时钟只走 `world.time` 的程序通道（调度推进）；直编不能改时钟。",
    "",
    "## 7. 常见装配期报错",
    "",
    "路径在解析期一次校验；下面十三类是最常见的结果（错误消息都带完整路径）：",
    "",
    "| # | 类别 | 例 | 典型消息 |",
    "|---|---|---|---|",
    "| 1 | 路径不存在 | `characters.C1001.stats.MP.maxx` | `路径 \"...\" 不存在（不可解析：第 N 段 \"maxx\" 不在容器内）` |",
    "| 2 | 类型不符 | 给 `level.current` 写 `\"3\"` | `实例值类型错配（路径 \"...\"，期望 number）` |",
    "| 3 | 从动不可写 | 给 `stats.HP.max` 写值 | `从动末端拒写（... 由程序按 formula 维护）` |",
    "| 4 | 写仅程序字段 | 直编写 `characters.C1001.timer` / `world.time.h` | `仅程序字段（...）当前通道 admin 拒绝写入` |",
    "| 5 | 目录与数组混用 | `characters[0]`、`relations.C1001`、写路径含 `[*]` | `目录段必须用键` / `数组层需要 [数字] 或 [*] 下标` / `写路径不接受通配` |",
    "| 6 | 容量字段不成对 | 只写 `maxItems` 或只写 `overflow` | `数组容量 maxItems 与 overflow 必须同时提供（...）` |",
    "| 7 | 超容量 | 数组长度超过 `maxItems` | `数组长度 N 超出容量 M（路径 \"...\"）` |",
    "| 8 | 分类成员不符 | 分类数组元素的 `category` 与数组名不同 | `分类数组成员 category 必须等于 \"...\"（路径 \"...[0]\"）` |",
    "| 9 | 同根重名 | 同一根内两个同名分类数组 | `分类数组同名歧义：\"...\" 同时声明于 ... 与 ...` |",
    "| 10 | 分类数组嵌套 | 分类数组声明在数组元素结构内 | `分类数组不得嵌套在数组元素结构内（...）` |",
    "| 11 | 数组空洞 | 写 `数组[i]` 跳过了前面的下标 | `结构化数组不得含空洞（路径 \"...[i]\"）` |",
    "| 12 | 映射用数字下标 | `characters.C1001.resources[0].origin` | `映射层不能用数字下标（...；映射按键名访问：键.键名）` |",
    "| 13 | 封闭映射未声明键 | `characters.C1001.traits.LUCK.origin` | `map 节点未声明键 \"LUCK\"（...；允许键：HP、MP）` |",
    "",
    "补充：",
    "",
    "- **「必须有」缺失**：直编删除 `characters.C1001.name` 或 `world.time.periods`（或装配/续档时缺失）→ `必须有字段缺失（路径 \"...\"）`。",
    "- 类型不符还包括容器/数组形状：容器必须是对象、结构化数组必须是数组、数组元素缺必需字段等。",
    "- 容器路径只支持整体 `=` 写入（`location` / `initiative` 等容器都如此），其末端仍可逐字段写；`location` 整体写入校验名称非空、等级非负。这两条是写入口的额外语义闸，不是路径解析错误。",
    "- 元素级/末端级写入会先按祖先数组定向校验（容量、成员 `category`、索引连续），失败消息前缀为 `数组写入违反声明约束（写入路径）：...`；整数组 `=` 写入直接按数组声明 normalize。",
    "",
    "## 8. 给 GM 的注入口径",
    "",
    "权限 = 注入：框架不对 GM 做叙述层审查，只挡「仅程序」字段与「必须有」的存在性。作者在提示词/占位符里列出哪些路径可写，就等于允许 GM 写哪些路径。",
    "",
    "样例：",
    "",
    "```text",
    "本回合你可以用 deltas 修改以下变量（只列可写项；未列出的路径不要写）：",
    "",
    "- 角色 HP：characters.C1001.stats.HP.current（number，= / += / -=）",
    "- 角色经验：characters.C1001.exp（number，+=）",
    "- 角色标签：characters.C1001.attachtags（string_list，全量替换）",
    "- 地点：characters.C1001.location（容器，整体 =；name 非空、level ≥ 0）",
    "- 世界天气：world.weather（string，=）",
    "",
    "不要写：characters.<cid>.cid / isPlayer（身份）、timer / group / channel /",
    "acted / action_used / appearance（调度/在场）、world.time（时钟）。",
    "",
    '输出格式：{"deltas":[{"path":"characters.C1001.stats.HP.current","op":"-=","value":12}]}',
    "```",
    "",
    "- 这是提示词契约，不是安全边界：没写进注入的路径，GM 仍可能猜中；框架只在「仅程序」字段上兜底。",
    "- 想让某字段「只读但可见」，不要放进可写示例；想让某字段「通用与直编都不可写」，把作者变量声明为从动（formula），或使用框架机制字段。",
    "",
    "## 9. 生成方式与漂移检查",
    "",
    "- 本文件由 `scripts/gen-variables-doc.ts` 从代码常量（框架声明树与存在性/修改权策略表）生成；框架表行数与内容随代码自动更新。",
    "- 重新生成：`npm run gen:variables`（等价于 `tsx scripts/gen-variables-doc.ts`）。",
    "- 漂移检查：`tsx scripts/gen-variables-doc.ts --check` 与磁盘全文比对，不一致时 exit 1；契约测试也用 `renderVariablesDoc()` 做同样比对。",
    "- 不要手工编辑本文件：改声明/策略后重新生成。",
  ].join("\n") + "\n";
}

/** 仅直接执行时写作/比对；被测试 import 时无副作用。 */
function isMainModule(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && path.resolve(entry) === path.resolve(SCRIPT_PATH);
}

function main(): void {
  const doc = renderVariablesDoc();
  if (process.argv.includes("--check")) {
    let current: string;
    try {
      current = fs.readFileSync(DOC_PATH, "utf8");
    } catch {
      console.error(`[gen-variables] 缺少 ${path.relative(ROOT, DOC_PATH)}；请运行 npm run gen:variables`);
      process.exitCode = 1;
      return;
    }
    if (current !== doc) {
      console.error(`[gen-variables] ${path.relative(ROOT, DOC_PATH)} 与生成结果不一致；请运行 npm run gen:variables`);
      process.exitCode = 1;
      return;
    }
    console.log(`[gen-variables] 手册与生成结果一致：${path.relative(ROOT, DOC_PATH)}`);
    return;
  }
  fs.mkdirSync(path.dirname(DOC_PATH), { recursive: true });
  fs.writeFileSync(DOC_PATH, doc, "utf8");
  console.log(`[gen-variables] 已生成 ${path.relative(ROOT, DOC_PATH)}（${doc.split("\n").length - 1} 行）`);
}

if (isMainModule()) main();
