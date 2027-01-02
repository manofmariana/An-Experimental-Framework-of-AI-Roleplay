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
    if (node.kind === "array" || node.kind === "map") {
      if (node.element.kind !== "container") {
        throw new Error(`框架策略路径 "${relPath}" 穿过非容器数组元素（第 ${index + 1} 段 "${segment}"）`);
      }
      map = node.element.children;
      continue;
    }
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
    presence: policy.presence === "required" ? "系统必备" : "可选启用",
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
    "| `events` | 内容数组 | 结构由代码固定，与变量共用节点模型与路径语法；不开放从动公式与通用写入口 |",
    "| `lores` | 多世界书映射 | 键 = `bookId` → 条目数组（`{id, content, order?, enabled?}`）；结构由代码固定，支持 `lores.<bookId>[*]` 与 `lores[*][*]` |",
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
    "| 末端 | 字段本身 | `name`、`level.current`、`world.time.clock` |",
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
    "| `string_list` | 字符串数组 | 普通字符串列表（亦可挂 `union` 公式） |",
    "| `tag_object_list` | 字符串数组 | 对象侧 TAG 纯名集合（`attachtags`/`removetags`/`has_tag` 推荐类型，可挂 `union`） |",
    "| `ability_list` | 字符串数组 | 出向行动能力纯名集合（`attachabilities`/`removeabilities`/`has_abilities` 推荐类型，可挂 `union`） |",
    "| `tag_content_list` / `tag_list` | `string[][]` | 内容侧 DNF 渠道链数组（外层 `∨`、内层 `∧`；`[]` / `[[]]` = 无约束广播；`系统全知` / `强制全知` 不可被 `detags` 剥离） |",
    "",
    "## 2. 末端的三个属性",
    "",
    "末端 = 树里真正存值/算值的位置（**逻辑末端**），不等于程序数据结构里的叶子节点：运行时每个末端都是外壳 `{value, tags, formula?}`——外壳自身是对象，`value` 才是标量或扁平数组，`tags` 挂在同一外壳上；程序侧真正的叶子在外壳内部，框架语义把整个外壳当作一个末端。只有末端才能挂 TAG、声明 formula、被路径读写/加点。",
    "",
    "末端由三个相互正交的属性描述：",
    "",
    "| 属性 | 取值 | 回答的问题 |",
    "|---|---|---|",
    "| 存在性 | 框架层：**系统必备**（必须存在）<br>作者层：**可选启用** / **必须启用** | 框架契约要求存在，还是由作者决定实例是否启用 |",
    "| 修改权 | 自由 / 仅程序 | 谁能写 |",
    "| 从动 | 否 / 是（带公式） | 值从哪来 |",
    "",
    "### 存在性：系统必备 vs 必须启用 / 可选启用",
    "",
    "存在性分为彼此独立的两层，不可混为一谈：",
    "",
    "- **系统必备（必须存在，框架静态契约层）**：引擎最小运行所需的系统末端路径及其沿途通达容器/数组骨架（见 §3），随框架版本静态固化，作者模板不可删改契约、全体实例必有。",
    "- **可选启用（`optional`，作者实例约束层默认）**：作者声明但未标 `required: true` 的业务节点，具体实例可以不启用该字段（缺 = 无值，不报错）。若一个可选容器（如 `LOAD` / `SHIELD`）在某实例中未启用，其下子约束不会触发；一旦该实例启用了此容器，其下声明为 `required: true` 的子节点（如 `origin` / `current`）随即生效必填。",
    "- **必须启用（`required: true`，作者实例约束层）**：作者在模板中显式标注 `required: true`，要求该作用域内每个实例必须启用此节点；装配（新档）、续档与直编后缺失 = 拒绝并报路径。",
    "- 存在性只约束「节点是否存在」，不约束值与修改权；容器/目录/数组的必填只要求节点存在，空容器/空数组合法。",
    "- 声明另可标 `nullable`：值可为 null（null = 无值，不是节点缺失）。框架字段里 `channel`、`channel_role`、`timer`、`initiative.value`、`initiative.group` 可空。",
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
    "- 公式共用「所属根投影后的整棵树」：框架字段与作者变量同作用域，角色根另可读只读 `time` 投影。",
    "",
    "## 3. 系统末端路径契约（框架变量表）",
    "",
    `下表由代码常量生成（声明树与存在性/修改权策略表），共 ${characterRows.length + worldRows.length} 行：\`characters\` ${characterRows.length} 行、\`world\` ${worldRows.length} 行。`,
    "",
    "说明：",
    "",
    "- **系统末端路径契约与沿途自由分叉**：框架不再封锁系统容器或系统数组，只锁定通往各**系统末端**的最小运行路径契约——沿途容器/数组（`location` / `level` / `initiative` / `relations` / `tools` / `world.time`）须保持同形态且不可删除，作者可在其中自由挂载任意自定义子字段、子容器或从动公式（例如 `location.level` / `relations[*].favor` / `world.time.season`）；系统末端本身不可重复声明、不可向下分叉、不可改型或改写权。",
    "- **多级位置模型（`location.coords` + `location.name`）**：`location.coords` 为系统可选、仅程序维护的有序数组（根地图 → … → 当前地图），每项为 `{ map_id, x, y, regions }`——其中 `regions` **仅存该层 `(x, y)` 所属的区域名称链（大 → 小）**，不含父地图连接兴趣点名、地图名或末级地点名；`location.name` 独立存末级地点名（可为预设兴趣点或 GM 赋予的未预设「临时地点」）。角色移动仅写 `(map_id, x, y, name)`，`location.coords[*].regions` 与旧扁平兼容字段 `location.region`（若模板启用）均按 `(map_id, x, y)` 几何包含纯从动派生。同地点/在场组匹配遵循「双方有末级 `(map_id, x, y)` 时先比量化坐标再比 `name`；仅一方有坐标判异地；双无坐标退化比 `name`」。",
    "- 「可空」列只对末端有意义：`—` = 沿途容器/数组（节点整体不接收 null，容器内末端各自判定）。",
    "- 「是否从动」列只对末端有意义：框架字段当前全部是普通末端；作者变量声明 formula 后为从动。",
    "- 修改权按行给出：容器/数组行只约束系统末端与整容器写；`world.time` 仅其唯一系统末端 `world.time.clock`（非负安全整数分钟）与整容器写为仅程序，作者挂载在 `world.time` 下的自定义分叉与 `world.calendars[]` 声明式多历法均走普通作者写权（自由或从动）。",
    "- `gender`、`age`、`personality` 与 `location.level` 已归属作者可选扩展，不占本表行；需要它们的世界观在 `vars-template.json` 中显式声明即可。",
    "- 角色根另有只读求值投影 `time.*`（动态投影自整棵 `world.time`，含 `time.clock` 及作者挂载在 `world.time` 下的全部扩展分叉；不落盘、不可写），不占本表行；`characters` 不列 `time.*`。",
    "- `vars-template.json` 另支持可选顶层 `timeUnits: { y?, m?, d?, h?, min? }`（正整数分钟，默认地球参考 `y=518400（360 天）/ m=43200 / d=1440 / h=60 / min=1`），统一驱动 GM `span` 折算与剩余时长文案。",
    "- `world` 根、`characters` 目录、`events` 数组与 `lores` 映射本身为系统必备（空容器/空数组/空映射合法），不占上表行。",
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
    "作者变量在 `vars-template.json` 的 `world.children` / `character.children` 下声明（亦可在系统沿途容器/数组下直接追加分叉），默认规则：",
    "",
    "| 维度 | 默认 |",
    "|---|---|",
    "| 存在性 | 可选启用（`optional`） |",
    "| 修改权 | 自由 |",
    "| 从动 | 否 |",
    "",
    "声明 `required: true` 后改为「必须启用」：",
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
    "`hp` 必须启用（实例缺失 = 装配/续档/直编拒绝并报路径）；`stamina` 可选启用。`required` 只约束实例存在性，字段仍可自由写。",
    "",
    "声明 formula 后改为「从动 + 仅程序」：`expr` 支持 `number`、`string`、`boolean` 三类标量末端（`binds` 可绑同根 `number`/`string`/`boolean` 末端或 `scan`；`expr` 从动不得含骰子表达式，骰子仅用于动作/突发/加点等执行期公式）；`get_buffs` 仅用于 `number` 末端；`dice_sum` 仅用于 `string` 末端（汇总装备/状态等来源的受限骰子加值表达式）；`union` 用于 `tag_object_list` / `string_list`（`has_tag` 池）与 `ability_list`（`has_abilities` 池，支持 `{attach}` 与 `{ban}` 负向差集，不支持 `sys` 项）：",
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
    "`expr` 表达式支持数值/字符串/布尔字面量、四则与幂（`+ - * / ^`）、欧几里得取模（`%` / `mod(a, b)`，负数恒落 `[0, b)`）、字符串 `+` 拼接、比较与短路逻辑（`== != < <= > >= && || !`）、常用数学函数（`ln/exp/sqrt/abs/tanh/sigmoid/clamp/min/max/floor/ceil/round`），以及惰性短路条件分支 `if(cond, a, b)`、`match(c1, v1, ..., default)`（顺序条件表）与 `switch(x, k1, v1, ..., default)`（等值查表）；带骰子端口的执行期公式（动作/突发/加点）另支持动态掷骰函数 `roll(face, dice?, times?, keep?)`、`NdM` 语法糖与受限骰子串投掷函数 `roll_expr(expr, diceMult?)`（`diceMult` 缺省 `1`，仅倍增骰数不倍增常数项；空串或 `0` 倍率零掷骰）。",
    "",
    "binds 的值是根内相对路径（角色根从该角色树顶起算，世界根从 `world` 起算），也可以写 scan 绑定；`union` 支持 `tag_object_list` / `string_list` / `ability_list` 末端。",
    "",
    "角色根由作者模板声明对象侧保留字段（不占框架表行）：`attachtags`（必需，无 formula 的 `tag_object_list`/`string_list`，自由写正向持有）；`removetags`（可选，无 formula 的 `tag_object_list`/`string_list`，负向移除）；`has_tag`（必需，`union` 从动池，仅程序，`= (⋃ attachtags ∪ sys) \\ (⋃ removetags)`，升级门控与 TAG 过滤统一读它；其中 `{ sys: \"location\" }` 汇总 `location.coords[*].regions`（大 → 小去重保序）∪ `location.name`，无 `coords` 时退化为 `[location.name]`；`{ sys: \"channel\" }` 在 `channel !== null` 时一并派生频道编号与 `channel_methods`（`A`/`V`），退频道自动清空）。对称地，需要行动能力门控的世界包可声明出向能力池：`attachabilities`（可选，`ability_list` 正向赋予）、`removeabilities`（可选，`ability_list` 负向剥夺）与 `has_abilities`（可选，`ability_list` `union` 从动池，`= (⋃ attachabilities) \\ (⋃ removeabilities \\ ⋃ ban)`），配合世界包可选 `abilities.json`（定义能力注册表与 `dialogue`/`action`/`inner`/`contact`/`wake`/`leave`/`confirm`/`gm_request`/`upgrade` 通道所需能力）及动作可选 `required_abilities` 实现双端一致的能力过滤与返回侧硬校验。`tags`、`detags` 与 `extend_tags` 为全层级内容侧隐藏保留键（角色根、世界根、容器、数组元素、字典条目与末端外壳均可携带，不占业务键名，经 `<路径>.tags` / `<路径>.detags` / `<路径>.extend_tags` 写入：`tags` 为 `string[][]` DNF 渠道链，`detags` 为 `string[]` 链内摘除门槛，`extend_tags` 为条件扩链规则，支持 `{\"\": [\"...\"]}` / `{when: [], add: [...]}` 对路径下全渠道上锁并收紧空广播 `[]`；`系统全知` / 兼容别名 `强制全知` 禁止由对象侧写入、不可被 `detags` 剥离、禁配为 `extend_tags` 的 `when` 且豁免全渠道锁定）；持续状态另支持按路径定向作用的 `host_extend_tags`（每条必填 `path`，`\"\"` 为宿主全树，作用于该路径及其子树）。",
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
    "内置附加骰聚合算子 `dice_sum`（与 `expr` / `get_buffs` / `union` 并列）只挂在 `string` 末端，独立于属性数值 `get_buffs` 体系，用于将装备/状态等来源的受限骰子加值表达式归一化汇总为标准骰子串（如 `2d4+1d6` 或空串 `\"\"`）：",
    "",
    "```json",
    "{",
    '  "valueType": "string",',
    '  "formula": {',
    '    "op": "dice_sum",',
    '    "paths": ["equipment[*]", "statuses[*]"],',
    '    "dice_field": "bonus_dice",',
    '    "ability_field": "applies_to",',
    '    "filter_field": "element"',
    "  }",
    "}",
    "```",
    "",
    "- 字段：`paths`（非空同根相对路径数组，支持 `[*]` 展开数组与映射，始终按属主根解析）、`dice_field?`（省略时直接从 `string`/`string_list` 末端收集；声明时按结构化条目读取其 `string`/`string_list` 骰子字段）、`ability_field?`（条目上可选 `ability_list`/`string_list` 适用能力字段）、`abilities?`（可选固定能力白名单；存在非空 `abilities.json` 时校验已注册）、`filter_field?`（可选标量过滤字段）、`filter_value?`（须配 `filter_field`；在 `map` 元素内省略时自动取最近外层 `map` 键名，非 `map` 位置省略拒装）、`include_unscoped?`（缺省 `true`，决定无能力限定的通用条目是否命中能力过滤）。",
    "- 求值沿途展开 `ref` 叠加并跳过 `enabled === false` 与休眠 `active_when` 节点；命中条目按交集判定、每条至多计一次，输出按面数升序合并后的受限骰子串（仅允许 `NdM`/`dM`/整数常数及 `+`/`-`）。",
    "- 动作阶段表达式与通知支持 `matched.<relPath>`（静态校验指向角色模板上的 `dice_sum` 末端），执行期自动按当前动作 `required_abilities` 动态过滤，配合 `roll_expr(matched.<relPath>, crit_mult)` 实现按动作能力分流与暴击翻倍（仅倍增骰数、不倍增常数项）。",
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
    '          "hands": { "array": { "type": "item" }, "category": true, "maxItems": 2, "overflow": "ask-oldest" }',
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
    "- `maxItems`（正整数）与 `overflow`（5 种：`force-oldest` / `reject` / `ask-oldest` / `force-choose` / `ask-choose`）必须同时给出，缺省 = 无上限。容量与分类成员在装配、续档、直编与写入时都强制（整数组、元素级、末端级写入统一经祖先数组预校验），超容量即拒绝。",
    "- 按分类插入的元素必须补齐元素结构声明的全部 required 字段（插入 API 是元素创建主入口）。",
    "- `overflow` 只在按分类插入时消费：按 `item.category` 找到同名分类数组，校验成员资格，满容量时按策略处理。两个正交决策轴派生全部策略——是否强制纳入或拒绝新元素（强制 / 拒绝 / 交由玩家选择）× 淘汰对象是否可手动选择（固定淘汰下标 0 / 玩家选定下标）。所有策略的落账语义统一为「淘汰后把新元素追加到末尾」，不做原地替换，数组顺序即时间序。`force-oldest` = 强制纳入并淘汰下标 0（确定性，不交互）；`reject` = 拒绝新元素、数组不变（确定性，不交互）；`ask-oldest` = 可选纳入，确认则淘汰下标 0 并追加，可跳过放弃（交互）；`force-choose` = 强制纳入，玩家必须选定淘汰下标并追加，不可跳过（交互）；`ask-choose` = 可选纳入，玩家选定淘汰下标并追加，可跳过放弃（交互）。落账仍经单一写入口整数组 `=`。",
    "- 交互策略（`ask-oldest` / `force-choose` / `ask-choose`）先经 `inspectCategoryOverflow` 预检（未满 / 无上限 / 确定性策略 = `null`；满容量返回策略、分类、路径、容量、现有元素与待插入元素），再把玩家决策回填 `insertByCategory` 的 `resolution`：`confirm`（淘汰下标 0 并追加，仅 `ask-oldest` / `force-oldest` 接受）、`evict`（淘汰选定下标并追加，仅 `force-choose` / `ask-choose` 接受）、`skip`（放弃插入、零落账，仅 `ask-oldest` / `ask-choose` 接受；`force-choose` 与确定性策略硬拒绝）。决策与策略不匹配或下标越界 = 拒绝且零落账。",
    "- 无 UI（headless/CLI，未提供 `resolution`）时 `force-oldest` 与三种交互策略确定性兜底为淘汰下标 0 并追加，不阻塞流程；`reject` 仍拒绝。",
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
    "- 实例 = 普通对象：动态键 → 元素对象。动态键名须非空、不是保留名 `value`/`tags`/`detags`/`extend_tags`/`formula`/`ref`/`active_when`、不含 `.`/`[`/`]`、不是纯数字、不是 `*`。",
    "- 路径：精确键 `resources.HP.current`；只读遍历 `resources[*].current`（写路径不接受通配）；映射层用数字下标（`resources[0]`）= 拒绝。封闭表之外的键在路径解析、实例 normalize 与写入时都拒绝。",
    "- 元素结构内的 `formula` 以元素结构根为基准声明（与数组元素同口径）：上例 `max = origin` 对每个动态键各自成立，`resources.HP.max` 只依赖 `resources.HP.origin`，互不串扰；写入 `resources.SP.origin` 会自动物化 `SP` 容器并级联算出 `SP.max`。",
    "- TAG 附加：映射节点整型挂载 `{ \"tags\": [[...]], \"detags\"?: [...], \"extend_tags\"?: ..., \"map\": \"resource\" }`（内联元素用 `\"*\"`），条目扇出到该映射下所有动态键的元素末端（路径以 `[*]` 占位）。",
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
    "| 绝对路径 | 动作定义、deltas、占位符、直编、`expPath` / `allocate.path` | `characters.C1001.stats.HP.current`、`characters[*].level.current`、`world.time.clock` |",
    "| 根内相对 | 模板 binds、公式 | 角色根：`level.current`、`stats.HP.origin`、`time.clock`；世界根：`time.clock` |",
    "",
    "规则：",
    "",
    "- 绝对路径首段 = 根：`characters` / `world` / `events` / `lores`；`sys` 是程序路径空间（`sys.<key>`），不参与变量树。",
    "- 目录段用键（`characters.C1001`），数组段用 `[n]`（`relations[0].name`、`skills[1].name`）。",
    "- `[*]` 是遍历：目录上遍历每个键、数组上遍历每个下标；只用于读取/从动/附加解析，写路径不接受通配。",
    "- `{cid}` / `{actor}` / `{target}` 是模板键名占位，不是路径语法：装配/执行前替换为具体键，替换完成后才进入路径解析；不产生遍历。",
    "- 没有 `vars.` 层级：写 `characters.C1001.name`，不写 `characters.C1001.vars.name`。",
    "- 末端选择子 `.value` / `.tags` / `.detags` / `.extend_tags` 沿用既有口径（外壳的取值/内容侧挂载面），不改变上面两种形态。",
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
    '    "expr": "origin + floor((now_min - start_min) / 60)",',
    '    "binds": { "origin": "stats.STR.origin", "now_min": "time.clock", "start_min": "stats.STR.start_min" }',
    "  }",
    "}",
    "```",
    "",
    "- `time.clock` 是角色根的只读时间投影（根内相对路径，不写成跨根绝对路径）；作者挂在 `world.time` 下的任意扩展分叉（如 `world.time.season`）同样自动以 `time.<key>` 暴露给角色根公式。",
    "- `start_min` 是作者另行声明的开局锚字段；没有锚时可省略该差项。",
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
    "- `gate.tags` 的每个名字都必须出现在角色的 `has_tag` 池（`has_tag` 池本身是 union 从动，已含 `location.coords[*].regions ∪ location.name` 与 `channel_methods`，见 §4）。",
    "- `gate.minLevel` 要求 `level.current` 达到门槛；任一目标锁定 = 整个升级步拒绝。",
    "- 目标字段必须是普通 number 末端；从动末端不能作为加点目标。",
    "",
    "### 只读 time 在公式里的用法",
    "",
    "- 角色根公式可以绑 `time.clock` 以及作者挂载在 `world.time` 下的任意自定义分叉（根内相对路径）；世界根公式同样可绑 `time.clock` 与 `time.*`。",
    "- `time` 的值投影自 `world.time`（每次 `setClock` 推进后先级联 world 根再级联角色根），不落盘、不可写，也不进占位符/动作/直编的角色绝对路径空间。",
    "- 写时钟只走 `world.time.clock` 的程序通道（调度推进）；直编不能改 `world.time.clock`，但可自由编辑 `world.time` 下的作者分叉与 `world.calendars[]`。",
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
    "| 4 | 写仅程序字段 | 直编写 `characters.C1001.timer` / `world.time.clock` | `仅程序字段（...）当前通道 admin 拒绝写入` |",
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
    "- **系统必备 / 必须启用字段缺失**：直编删除 `characters.C1001.name`、`world.time.clock` 或作者标注 `required: true` 的节点（或装配/续档时缺失）→ `必须有字段缺失（路径 \"...\"）`。",
    "- 类型不符还包括容器/数组形状：容器必须是对象、结构化数组必须是数组、数组元素缺必需字段等。",
    "- 容器路径只支持整体 `=` 写入（`location` / `initiative` 等容器都如此），其末端与作者扩展子键仍可逐字段写；`location` 整体写入校验 `location.name` 非空，未提供 `coords` 时保留既有 `location.coords`（避免改地点名清掉坐标），其余作者扩展字段（如 `location.level`）按模板声明校验。",
    "- 元素级/末端级写入会先按祖先数组定向校验（容量、成员 `category`、索引连续），失败消息前缀为 `数组写入违反声明约束（写入路径）：...`；整数组 `=` 写入直接按数组声明 normalize。",
    "",
    "## 8. 给 GM 的注入口径",
    "",
    "权限 = 注入：框架不对 GM 做叙述层审查，只挡「仅程序」字段与「系统必备 / 必须启用」的存在性。作者在提示词/占位符里列出哪些路径可写，就等于允许 GM 写哪些路径。",
    "",
    "样例：",
    "",
    "```text",
    "本回合你可以用 deltas 修改以下变量（只列可写项；未列出的路径不要写）：",
    "",
    "- 角色 HP：characters.C1001.stats.HP.current（number，= / += / -=）",
    "- 角色经验：characters.C1001.exp（number，+=）",
    "- 角色对象标签：characters.C1001.attachtags / removetags（tag_object_list，全量替换）",
    "- 实例内容侧 TAG：characters.C1001.tags（string[][]，支持 = / += / -=；+= 为精确并集追加）/ characters.C1001.detags（string[]，链内摘除门槛）/ characters.C1001.extend_tags（Record<string, string[]> 或 {when, add}[]，条件扩链）",
    "- 地点：characters.C1001.location（容器，整体 =；name 非空，未传 coords 时保留既有坐标，区域名纯从动，其余子字段按世界包模板）",
    "- 世界天气：world.weather（string，=）",
    "",
    "不要写：characters.<cid>.cid / isPlayer（身份）、location.coords（程序维护坐标与区域链）、",
    "timer / group / channel / channel_methods / acted / action_used / appearance（调度/在场）、world.time.clock（系统时钟）。",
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
