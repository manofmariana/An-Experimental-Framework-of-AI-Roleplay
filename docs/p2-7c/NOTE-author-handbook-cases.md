# 作者手册典范案例储备（P2-7C 讨论沉淀）

> 本文件收集阶段 1 模拟与讨论中诞生的经典串讲案例，供后续编写正式「作者手册」或世界包示例文档时直接引用。

---

## 案例 1：防火斗篷与「点燃」——机械规则与认知隔离的解耦示范

**背景问题**：如果「免疫燃烧」依赖角色身上的 TAG（例如穿戴防火斗篷附加了 `immune_burn` TAG，而点燃效果声明持有该 TAG 者免疫），那么由于 TAG 对其他 NPC 的不可见性，会不会导致 NPC 盲目放火球、无法做出合理策略？

**正确解法（恰恰是叙事自由的来源）**：
将「机械生效」与「叙事可见」拆到同一物品/效果的两个维度上：
1. **机械生效维度（`attachtags`）**：防火斗篷给穿戴者附加 `immune_burn` TAG；点燃效果定义中声明“目标持有 `immune_burn` 则无法挂上”。
2. **认知可见维度（内容侧可见性 `tags`）**：
   - 在防火斗篷物品本身挂两条独立 DNF 渠道链：`[["魔法工艺"], ["魔法都市：常识"]]`（外层取**或 `∨`**）。
   - **场景 A（魔法物品稀缺的偏远地区）**：当地 NPC 既没学过高级魔法工艺，也没有魔法都市常识，无法通过 TAG 过滤看到“这是一件防火斗篷”——因此他们会像真实世界里不识货的敌人一样继续释放火焰法术并惊讶于无效。
   - **场景 B（魔法都市或资深附魔师面前）**：在魔法都市长大者天然持有 `魔法都市：常识`，资深法师持有 `魔法工艺`，任意命中其一即可直接识别这是防火斗篷，从而自然转向非火系策略。
3. **持续效果的物理可见性**：
   - 当某角色真的被挂上「点燃」效果时，该效果实例本身挂 `[["vis", 地点]]`。
   - 凡持 `vis` 的同地观察者自动看得到“目标浑身着火”；而如果某观察者同时中了「致盲」（`vis` 被临时压制），则连别人着火也看不到。

**核心启示**：同一套 TAG 代数（`attachtags` + 内容侧 DNF 渠道链 + 临时压制），零硬编码即可同时驱动**战斗免疫、见识差异与感官遮蔽**。

---

## 案例 2：TAG 卫生纪律、有效隔离判据与“反频段划分”教训

**核心准绳（有效隔离判据）**：
- **内容侧**：新 TAG 出现后，如果没有使**原来某个可能知道的人变得不知道**（链内加 `∧`）或开辟新认知途径（外层加 `∨`），就是**无效 TAG**；
- **对象侧**：角色新增 TAG 后，如果没有使其**了解到原来不能了解的信息**（或命中机制门控），就是**无效 TAG**；
- **GM 铁律**：TAG 不是“物品标签/分类贴纸”，只有在判断**需要区分认知边界**时才允许挂 TAG。

**反面教训 1（乱贴无区分度噪音 TAG）**：开放 GM 对实例写 `.tags` 后，若无约束，LLM 容易在一顶普通头盔上堆砌 `军用 / 铁制品 / vis / 防具 / 铁匠张三 / 某商会` 等大量在过滤侧毫无区分度的噪音标签（其中 `vis` 早已被模板附加覆盖，其余皆为无人消费的野 TAG）。

**反面教训 2（用 DNF 渠道链直接表达自然语言，而非硬划品类频段）**：
- 设想一条信息**「国王病了」**，设定为“持有 `王室：秘密` **或** 身为 `王室成员` **或** （身处 `国王寝宫` **且** `医术>50`）可以了解”。
- 在 DNF 渠道链下直接写为 `[["王室：秘密"], ["王室成员"], ["国王寝宫", "医术>50"]]`，每条渠道链对应一句自然语言，不再有跨品类误拼成 `∧` 的逻辑 bug。
- **叙事全知与系统全知分工**：
  1. 世界观内的“随身系统”“天道化身”等超凡知情角色直接用普通 `∨` 渠道链单开分支（配合 `vars-tags.json` 根节点一键分发，少数需打破全知的条目不带或剥离该链即可）；
  2. **`系统全知`**（兼容别名 `强制全知`）是框架唯一特权记号，仅 GM 裁决、正文渲染与状态栏全知视图持有，禁写对象侧、`detags` 恒不可剥离、`extend_tags.when` 禁配。

**推荐范式（可随示范世界包直接移植复用）**：
1. **常规基础可见性全归模板附加（`vars-tags.json`）**：按通道组织 DNF 渠道链并借助子集合并自顶向下分发，GM 永远无需重复写常规感知 TAG；
2. **实例级独特 TAG 只用于“打破常规可见性、制造真实认知区分”的叙事差异**（遮蔽/隐身/透视走 `extend_tags` / `host_extend_tags`，解密/翻译走 `detags`）；
3. **程序侧兜底清洗**：GM 写入通道自动检测并清洗未知 CID 形态野 TAG、禁止向对象侧写 `系统全知`、拦截 `extend_tags.when` 引用 `系统全知` 及清理与继承集合重复的冗余链。

---

## 案例 3：动作/技能/物品生成的基准参考与小模型分工

面对多阶段动作管线与复合技能/物品结构，不建议让作者每次从零硬编、也不建议让昂贵主 GM 直接手搓长段 JSON：
1. 在世界包中维护独立的**「基准示例 + 动作型表 + 强度参照表」参考世界书**（借多世界书机制仅定向注入给生成模块）；
2. 主 GM 只负责叙事裁决与下达规格（生成什么技能/物品、是否带主动动作、期望强度档位），交给 `skill.generate` / `item.generate` 照表结构化填充；
3. 推荐为这类强参照、低发散的结构化任务配置**本地部署的现代量化小模型（如 Qwen4 35B 级）**，大幅节约主模型费用并加快响应速度。

---

## 案例 4：隐身、心灵交流与思维探知/防护（同一套 DNF 渠道链与 `extend_tags` 零特供实现）

将角色的「言（`dialogue`）/ 行（`action`）/ 心（`inner`）」统一纳入角色根系统变量，且角色根在模板附加（`vars-tags.json`）中默认携带 `[[{ "category": "cid" }]]`（因此角色整棵树的所有末端天然带 `[cid]` 渠道），默认内容侧挂载：
- `dialogue`（发言）：`[[cid], ["aud", 域...], ["vis", 域...]]`
- `action`（行为）：`[[cid], ["vis", 域...]]`
- `inner`（内心）：默认 `[[cid]]`（世界包可附加 `[["ide"]]` 开放读心渠道）

基于同一套 DNF 渠道链、`extend_tags` / `host_extend_tags` 与 Trigger，零特供代码即可表达：

1. **隐身**：
   - 持续状态声明 `host_extend_tags: { "vis": ["真视"] }`。
   - 角色外在属性与 `action` 中含 `vis` 的链被自动收紧为 `["vis", "真视", ...]`：角色自己持 `cid` 恒可见，旁人无 `真视` 判 `fail` 看不见；若隐身人开口说话，`dialogue` 的 `["aud", 域...]` 链不含 `vis`、不受任何影响，同地听觉正常者仍能听见声音但看不见动作与身形。
2. **心灵交流**：
   - Trigger 触发心灵交流时，将参与角色的 `dialogue` 内容侧渠道改写为 `[["psi", 参与方...]]`，同时向参与双方对象侧 `has_tag` 临时添加 `psi`。
   - 参与双方均持 `psi` 可互相听见心声；旁人即使同地持 `aud` 也因缺少 `psi` 无法偷听。
3. **思维探知与思维防护（两种写法对比）**：
   - 基础思维探知者对象侧持 `ide`，可匹配他人 `inner` 上的 `[[cid], ["ide"]]` 读心；
   - **防护写法 1（条件收紧：`host_extend_tags: { "ide": ["pide"] }`）**：将 `["ide"]` 收紧为 `["ide", "pide"]`（不碰 `[cid]`）。基础思维探测只持 `ide` 被挡下；高阶破防读心必须**同时**具备基础读心 `ide` 与高阶破防 `pide` 才能看穿。
   - **防护写法 2（覆写通道：`tags: [[cid], ["pide"]]`）**：高阶破防读心只需持有 `pide` 即可独立穿透。

---

## 案例 5：信仰切换与多槽改造栏位——Trigger 2×2 组合矩阵、滑动数组与同源 TAG 选单

**背景问题**：角色需要从世界预置目录（如 `world.beliefs[]` 诸神信条、`world.augments[]` 身体改造蓝图）中，**仅按自身认知范围（如持有「西部信仰」或「东部信仰」知识 TAG）**挑选目标并应用到自己身上。如何让玩家与 NPC 走完全同构的选择链路，同时用通用工具自由搭配触发与写入形态？

### 1. 数据建模与 TAG 认知筛选（玩家/NPC 严格同构）
- 在世界根维护权威目录 `world.beliefs[]`（条目字段如 `{ god, blessing }`——**不要**把 `tags` 写成业务子字段，直接利用实例自带的隐藏内容侧 `tags` 槽给各神明条目挂 `[["西部信仰"]]` / `[["东部信仰"]]`，必要时再对 `blessing` 末端单独叠加条件如 `[["西部信仰", "神学知识"], ["西部信仰", "月神：隐秘"]]`）。
- 切换动作的 `selectors` 指向 `world.beliefs[*]`，在统一角色注入参考面（`GAP-020`）中**默认先经行动者 `has_tag` 过滤**：
  - 仅持「西部信仰」者只见西部诸神，两方皆无者无可选对象；
  - 玩家下拉框与 NPC 提示词消费同一份过滤候选，返回侧 `planActorDecision` 同步复核可见性（与攻击选在场目标、联络选通讯录对象 100% 同源）。

### 2. Trigger「触发侧 × 激活侧」2×2 通用组合矩阵

作者可按需自由组合触发来源与写入手段，不限于固定套路：

| 组合 | 触发侧 | 激活侧 | 适用场景与特点 |
|---|---|---|---|
| **1 + 1** | **测具体业务值**（如 `c.belief.god == b.god`） | **单独改目标字段**（`c.belief.blessing = b.blessing`） | 角色侧为**非同构结构体**（字段很少、路径简洁无 `[0]`） |
| **2 + 2** | **测工作集条目**（如 `c.workingset[*]` 出现切换记录） | **整体插入元素**（将 `b` 插入角色同构数组 `c.belief[]`） | 角色侧为**容量 1 滑动数组**（`maxItems: 1, overflow: "evict-oldest"`），新信条自动顶掉旧信条 |
| **2 + 1** | **测工作集条目** | **单独改目标字段** | 监听工作集信号后仅同步某几个标量字段 |
| **1 + 2（实践推荐）** | **测具体业务值**（如 `c.pending_augment_id == a.id` 或 `c.belief.god == b.god`） | **整体插入元素**（拷贝 `a` 插入角色同构容量数组） | **适应性最强**：既支持单槽信仰（`maxItems: 1, overflow: "evict-oldest"` 自动覆盖），也天然扩展到**多槽改造栏位**（`maxItems: N`，如义体/符文/刻印栏位，蓝图统一预置在世界根） |

> **实践要点**：
> 1. 常规主动切换优先由动作 `ops` 直接落账（不污染封闭的 7 个系统标记）；Trigger 既可承接 `1+2` 的值驱动同步（例如 GM 只写了 `god` 或改造 ID 时自动装配整条权威对象），也可按上述 2×2 灵活编排；
> 2. 拷贝元素时默认 `preserve_tags: false`（`GAP-008`），不把世界目录上的筛选用 TAG（如 `[["西部信仰"]]`）错误带进角色已持有槽位；
> 3. 若希望多角色共享同一权威定义且源头修改全员热同步，角色侧还可进一步采用 `GAP-022` 的 `ref` 超链接（如 `{ ref: "world.beliefs.moon" }`）替代拷贝；
> 4. 对 `evict-oldest` 数组插入等非幂等写入，Trigger 须配守卫条件（如 `c.belief[0].god != b.god`）防止无关变更每回合重复刷入。

---

## 案例 6：DNF 感知渠道、`extend_tags` 容器遮蔽与「发光魔晶 / 公开经历」

### 1. 用渠道链自然隔离基础感官与知识门槛
- **盲人与三国报纸**：一份用三国语言写的秘密新闻，即便某人精通全部三国语言，如果失明（缺 `vis`），报纸对他仍毫无意义——写成三条渠道链 `[["vis", "A国语"], ["vis", "B国语"], ["vis", "C国语"]]`，每条链内把 `vis` 与对应语言绑定为 `∧`，盲人三条链全不通过。
- **不绑定感官载体的常识/传闻**：普通世界书条目（如 `[["安都利亚：传闻"]]`）链内不写 `vis`/`aud`，代表默认角色只需持有该常识即可，无需逐条硬贴感官 TAG。

### 2. 内容侧（`tags` / `extend_tags` / `detags`）与对象侧（`attachtags` / `removetags`）的分工
- **内容侧**：`tags`（DNF 渠道链）、`extend_tags` / `host_extend_tags`（条件收紧，仅向已有命中链追加门槛，不新开渠道）、`detags`（平铺字符串数组，链内摘除门槛；单元素链摘空保留 `[]` 广播，`系统全知` 恒不可剥离）；
- **对象侧**：`attachtags`（正向附加）与 **`removetags`**（负向移除），汇总为角色根 `has_tag = (⋃ attachtags ∪ sys) \ (⋃ removetags)`。

### 3. 两个零特供典范应用
1. **不透明背包 + 超级亮的魔晶石**：
   - 将视觉拆分为两个感知 TAG：`感光` 与 `辨识`。
   - 发光魔晶在手时内容侧为 `[[cid], [location, "感光"], [location, "辨识"]]`；普通匕首为 `[[cid], [location, "辨识"]]`。
   - 角色 `inventory` 背包节点在 `vars-tags.json` 声明 **`extend_tags: { "辨识": ["xvis"] }`**：
     - 普通匕首入包后变为 `[[cid], [location, "辨识", "xvis"]]`（无透视 `xvis` 的旁人完全不可见，仅主人可见）；
     - 发光魔晶入包后变为 `[[cid], [location, "感光"], [location, "辨识", "xvis"]]` → 普通同地旁人凭 `[location, "感光"]` 放行，且 `unmatched` 为 `["cid", "xvis"]` → 占位符放行侧 `unmatched` 分支直接渲染出 **“你看见对方包里透出强烈的光芒，但看不清里面有什么”**！
2. **角色 `background[]` 中混排私密往事与公开事迹**：
   - `character.background` 为数组，默认继承角色根 `[[cid]]`（私密经历仅本人可见）；
   - 其中某条全大陆皆知的公开事迹，在该元素实例上直接覆写 **`tags: [["安都利亚：常识"]]`**；
   - 结果：不带感知 TAG，全大陆持有 `安都利亚：常识` 的 NPC 无需同地见面即可自然知晓这条公开经历，而同数组里的其他私密往事依然严密隔离。

---

## 案例 7：单一分钟真相（`world.time.clock`）+ `world.calendars[]` 声明式多历法与 TAG 隔离

**背景问题**：不同世界观（奇幻多国纪年、星落前/公元前负年份、科幻地球日/火星日/月球轨道周期）的时间制式千差万别，引擎不能锁死地球太阳历。

### 1. 内核与作者分工
- **内核唯一系统末端**：`world.time.clock`（非负整数绝对分钟，与 `character.timer` 同坐标系）；GM 输出的相对偏移 `span` 经可配置单位换算表转为分钟。
- **参考级作者变量 `world.calendars[]`**（元素类型 `calendar = { name, T[] }`，`T[]` 元素 `{ name, value }`，利用实例级独立从动公式）：
  ```jsonc
  "world.calendars": [
    {
      "name": "sol_earth", // 实例隐藏 tags 槽挂 [["地球历法：常识"]] 或留空
      "T": [
        { "name": "y",   "value": "<formula: floor((time.clock - epoch_offset) / year_mins)>" }, // 允许 < 0 表示纪元前
        { "name": "m",   "value": "<formula: mod(floor(time.clock / month_mins), 12) + 1>" },
        { "name": "d",   "value": "<formula: mod(floor(time.clock / day_mins), 30) + 1>" },
        { "name": "h",   "value": "<formula: mod(floor(time.clock / 60), 24)>" },
        { "name": "min", "value": "<formula: mod(time.clock, 60)>" }
      ]
    }
  ]
  ```

### 2. 三大工具化优势
1. **周期参数自由组合**：科幻作者可在世界根定义 `earth_day = 1440`、`mars_sol = 1480`、`lunar_orbit = 42524` 等周期参数，不同历法的 `T[].value` 直接引用这些参数变量即可自由派生多星历与潮汐/月相周期；
2. **历法天然走 TAG 认知隔离**：给 `world.calendars[i]` 分别挂载地区/文化内容侧 `tags`（如 `[["安都利亚：常识"]]`、`[["帕兰提尔：常识"]]`），NPC 与玩家自动只看到自己认知范围内的历法，多历法知情者在前端时间条一键切换；
3. **复杂不规则历法边界清晰**：常规等周期历法直接用 `floor`/`mod` 表达；若需真实公历闰年/闰月/大小月，作者在对应 `T[].value` 从动公式内自行编写 `match` 分段映射表并保证有界循环，避免引擎背负特供历法代码。

---


## 案例 8：咒言负荷三态 + 护盾 `intercept` + `auto` 草稿时间轴——耦合循环状态的零失真结算

### 0. 前置设定与变量结构

**世界观与玩法设定（Starfall 示例）**：
- **咒言负荷（`magic.load`）**：类似“法术过热槽”，不是蓝条。平时为 `0`，施法会**升高**负荷，休息/经过时间会自然**降温归零**。
- **三态博弈**：把负荷占比（当前负荷 / 负荷上限）切为互斥三档，每档各有收益与代价，鼓励玩家控条而不是死守 `0`：
  - **低负载**（`< 50%`）：安全稳定，但未预热，**回复率降低 `25%`**；
  - **高负载**（`50% – 100%`）：高效甜点区，**回复率 `+20%`、法术伤害 `+25%`**；
  - **超负荷**（`> 100%`）：危险过载区，**回复率 `+20%`、法术伤害 `+25%`、法术暴击率 `+30%`**，但**每 1 分钟反噬扣减 `5%` 最大生命**。
- **护盾缓冲（`shield.current`）**：护盾法术会抬高负荷进入高/超负荷吃增益，同时护盾本身作为血池**优先拦截扣血**（包括超负荷反噬）。

**涉及的最小变量结构（`vars-template.json`，均在角色根 `character` 下）**：

```
character
├── life                         # 生命
│   ├── current          (number)  ← 配路由：decrease 时优先由 shield.current 拦截至 0
│   ├── base_max         (number)  # 基础最大生命
│   ├── regen_per_sec    (number)  # 生命每秒基础恢复量
│   └── max              (number, f: get_buffs(base_max, life_max))
├── shield                       # 护盾
│   └── current          (number)  # 当前护盾值（吸收伤害，不自动恢复）
├── magic                        # 咒言负荷与施法参数
│   ├── load             (number)  # 当前负荷（施法增加，随时间降温归零）
│   ├── decay_per_sec    (number)  # 负荷每秒基础消退量
│   ├── max_load         (number, f: max(20, 40 + will*5 + intellect*3 + spellcraft*5))
│   ├── load_ratio       (number, f: clamp(load / max(1, max_load), 0, 9.99))
│   ├── regen_base       (number)  # 回复率基准（通常为 1）
│   ├── regen_rate       (number, f: get_buffs(regen_base, regen_rate))      # 同时缩放回血与负荷降温
│   ├── spell_dmg_base   (number)
│   ├── spell_dmg_mult   (number, f: get_buffs(spell_dmg_base, spell_dmg_mult))
│   ├── spell_crit_base  (number)
│   └── spell_crit_rate  (number, f: get_buffs(spell_crit_base, spell_crit_rate))
├── stats.{will, intellect}.max  # 影响 max_load
├── skills.spellcraft.level      # 影响 max_load
└── statuses[]                   # 框架原生持续状态数组（承载低/高/超负荷与自然恢复/降温）
```

### 1. 机制组合（Starfall 真实配置）
无需为特定玩法写死代码，全部由 4 项通用原语拼装而成：
1. **从动公式（`vars-template.json`）**：
   - `magic.max_load = max(20, 40 + will * 5 + intellect * 3 + spellcraft * 5)`
   - `magic.load_ratio = clamp(load / max(1, max_load), 0, 9.99)`
   - `magic.regen_rate`、`spell_dmg_mult`、`spell_crit_rate` 均走 `get_buffs`，从 `statuses[*].modifiers` 与 `items[*].effects` 动态汇总，状态移除即无损还原。
2. **数值流路由（护盾缓冲池）**：
   - 在 `life.current` 上声明前置拦截：`{ mode: "intercept", direction: "decrease", target: "shield.current", threshold: 0, ratio: 1 }`。
   - 任何常规通道或持续状态扣血（`-=`) 都会优先削减 `shield.current` 直至 `0`，剩余伤害才落到 `life.current`；回血（增加）不触发该拦截。
3. **互斥三态 + 自然恢复启停（`triggers.json`）**：
   - `load_ratio < 0.5` → 低负载（`regen_rate-25%`）
   - `0.5 <= load_ratio <= 1.0` → 高负载甜点区（`regen_rate+20%`、`spell_dmg_mult+25%`）
   - `load_ratio > 1.0` → 超负荷（额外 `spell_crit_rate+30%`，每 `1` 分钟 `life.current -= max(1, round(life.max * 0.05)) * ticks`）
   - `alive && load > 0` → `starfall_load_decay`（每 `1` 分钟 `magic.load = max(0, magic.load - magic.decay_per_sec * 60 * ticks * magic.regen_rate)`），归零或死亡即移除。
   - `alive && life.current < life.max` → `starfall_life_regen`（每 `1` 分钟回血），回满或死亡即移除。
4. **全自动草稿时间轴（`tick_mode: "auto"` + `wake_scheduler: false`）**：
   - 作者无需手工分辨该用 `step` 还是 `batch`。框架在 `settleTimeStatuses` 前自动扫描耦合依赖边（触发器条件读取、触发器管理的 `apply_status`/`remove_status`、从动公式下游、数值路由下游与状态自身读取路径）：
     - 无耦合纯确定性状态 → 自动走 `O(1)` 的 `batch` 快进；
     - 存在耦合（如本例）→ 自动切入**内存草稿层**按共同时间轴推演，同时 `wake_scheduler: false` 保证不因每分钟 `next_tick_at` 打断长睡眠/长赶路调度。

### 2. 实际运作过程（数值推演）
设初始（`T = 0`）：`life.current = 100 / 100`、`shield.current = 20`、`magic.load = 106 / 100`（`load_ratio = 1.06`，处于超负荷）、`magic.regen_base = 1`、`magic.decay_per_sec = 0.05`。此时时钟一次性推进 **`T = 0 → T = 480`**（睡 8 小时）：

1. **自动判定与建草稿**：框架检测到 `starfall_load_decay` 写入 `magic.load` → 影响从动 `load_ratio` → 影响负荷三态触发器并管理 `starfall_load_overload`；同时 `starfall_load_overload` 写入 `life.current` 命中 `shield.current` 的 `intercept` 路由。判定为强耦合，自动克隆 `world / sys / characters` 建立轻量内存草稿（不产生中间 `VarChange`）。
2. **`T = 1` 模拟时刻**：
   - `load_decay` 与 `overload` 在同一时刻 `T = 1` 到期结算（此时 `regen_rate = 1.2`，降温速率 `0.05 × 60 × 1.2 = 3.6/min`）：
     - `magic.load`：`106 → 102.4`（`load_ratio = 1.024`，仍 `> 1.0`）；
     - `overload` 扣血 `5` → 经 `intercept` 路由由护盾吸收：`shield.current: 20 → 15`，`life.current` 保持 `100`。
   - 时刻收尾执行死亡收口与触发器评估：仍处超负荷，状态不变。
3. **`T = 2` 模拟时刻**：
   - 两者在 `T = 2` 到期结算：
     - `magic.load`：`102.4 → 98.8`（`load_ratio = 0.988 <= 1.0`）；
     - `overload` 扣血 `5` → 经护盾吸收：`shield.current: 15 → 10`，`life.current` 保持 `100`。
   - 时刻收尾重判触发器：检测到 `load_ratio <= 1.0`，**立刻移除 `starfall_load_overload`，切入 `starfall_load_high`**（`regen_rate` 维持 `1.2`）！
4. **`T = 3 .. 16` 模拟时刻（高负载自然降温）**：
   - 不再有超负荷扣血；`load` 按 `3.6/min` 持续下降；
   - 到 **`T = 16`** 时 `load = 48.4`（`load_ratio = 0.484 < 0.5`），收尾触发器**切入 `starfall_load_low`**（`regen_rate` 自动经 `get_buffs` 回落为 `0.75`，降温速率随之放慢至 `2.25/min`）。
5. **`T = 17 .. 38` 模拟时刻（低负载降温至归零）**：
   - 到 **`T = 38`** 时 `magic.load` 钳制归 `0`（`load_ratio = 0`）；
   - 收尾触发器 `magic_load_decay_stop` **移除 `starfall_load_decay`**。
6. **稳态提前退出与单次净落账**：
   - `T = 39 .. 480` 期间已无任何待 tick 的 `fixed_time` 状态，模拟直接提前结束（不空转剩余 442 分钟）；
   - 途中去重 `ui_event`（避免连弹提示）；
   - 对比初始快照与最终草稿，**每个发生变化的路径仅输出 1 条净 `VarChange`**（如 `shield.current: 20 → 10`、`magic.load: 106 → 0`、`statuses` 与 `sys.trigger_active` 各 1 条终态变更），**无 64 次上限欠账，且 `revertChange` 逆序可完整还原**。

> *注*：若测试中同一时刻采用「逐状态立即触发器切换」或不同 `decay_per_sec` 参数（如 PR #42 单测用例），降温跨越阈值当刻是否再吃该分钟的 `overload` 扣血取决于具体参数与“同一时刻先全量 tick 再收尾判触发器”的时序约定（上例严格按 PR #42 **每个模拟时刻收尾判触发器** 的语义计算）。

### 3. 核心启示
作者端只需声明**「每条规则本身是什么」**（恢复速率、路由规则、阈值触发器），**不再需要在“耦合正确性”和“长跳性能/日志整洁”之间手动二选一**；同时战斗中自然形成“起手开盾抬负荷进甜点区 → 靠盾扛住短时超载反噬 → 脱战或休整后安全降温回落”的完整策略闭环。


