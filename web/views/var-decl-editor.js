/**
 * 世界页「变量结构」DOM 层：变量模板声明树编辑器 + TAG 附加编辑器。
 *
 * createVarDeclEditor：渲染 var-decl-model 视图模型——根切换（世界 / 角色共享模板）+
 * 声明树区 + 类型区 + 错误行（模型操作报错原样落此）：
 * - 树形缩进（.vte-kids 左侧参考线）+ 容器折叠箭头（默认展开，按 root|path 持有）；
 * - 树区滚动容器自持（重渲复用节点并还原 scrollTop，换声明根回顶）；
 * - 结构操作（+/×/ƒ）收在行尾 .vte-actions，行 hover 才浮现；
 * - 容器「+」开行内设定表单（名称 + 种类：九 valueType 扁平末端/结构体/结构化数组
 *   （引用类型或内联结构）——纯声明，无初始值/实例列）；类型区「+」= 新建类型，
 *   类型/内联数组字段上同一表单逐字段定义；删除（声明/类型/类型字段）一点即删
 *   （模型保护 character 根必需声明）；
 * - ƒ 开 formula 行内表单（expr = 表达式 + binds 每行 `标识符=路径`；union =
 *   attach paths 每行一个 + 可选 ban 扣除路径每行一个 + sys 项三勾选
 *   get_cid/get_location/get_channel（ability_list 不开放 sys 项）；选「无」清空），
 *   从动末端带「从动」徽记 + formula 可读文本；
 * - 系统核心末端（框架树上的末端）带「系统核心」徽记，全部结构操作（+/×/ƒ）不渲染；
 *   系统沿途容器/数组不标锁定徽记，作为普通可扩展节点呈现——自身不可删/改名/改型，
 *   但开放「+ 新增子字段」（作者模板稀疏物化沿途壳；模型层对系统路径写操作同样
 *   抛错兜底）。
 *
 * createVarsTagsEditor：渲染 vars-tags-model 视图模型——声明树每个节点（含根节点
 * 自身）挂附加渠道链 chip（DNF 链内以 ∧ 连接，字符串原名或「类·类别」+ ×），行尾小型添加
 * （下拉选「渠道链」（datalist 给出内置系统 TAG 与已有名称建议，允许自由输入）或开放类别）；
 * 结构化数组节点整型挂载（{tags, array} 形式，扇出到元素结构全部
 * 末端），存在 children 旧形态时只读提示（不在本编辑器管理面）。
 *
 * el/model 注入，import 期零副作用。
 */

import { VALUE_ROUTE_DIRECTIONS, VALUE_ROUTE_MODES } from "./var-decl-model.js";

/** 结构新增种类选项（值 = 内部令牌：vt:* 扁平末端 / struct 结构体 / array 结构化数组（引用类型）/ arrayInline 结构化数组（内联结构））。 */
const KIND_OPTIONS = [
  ["vt:string", "字符串"],
  ["vt:number", "数值"],
  ["vt:boolean", "布尔"],
  ["vt:string_list", "扁平数组"],
  ["vt:tag_list", "TAG 数组"],
  ["vt:tag_content_list", "TAG（内容）数组"],
  ["vt:tag_object_list", "TAG（对象）数组"],
  ["vt:ability_list", "行动能力数组"],
  ["struct", "结构体"],
  ["array", "结构化数组（引用类型）"],
  ["arrayInline", "结构化数组（内联结构）"],
];

/** 含 scan 绑定的公式只读保护提示（表单不开放 scan 编辑，改到 JSON 直编）。 */
const SCAN_READONLY_MSG = "含数值规则扫描绑定的公式请在 JSON 中直接编辑";

/** bind 值是否为 scan 绑定（对象且带 scan 键；仅展示与只读判别，不校验内部形状）。 */
function isScanBind(p) {
  return typeof p === "object" && p !== null && !Array.isArray(p) && Object.hasOwn(p, "scan");
}

/** formula 可读表达式文本。 */
function formulaLabel(f) {  if (f === null) return "";
  if (f.kind === "expr") {
    const binds = Object.entries(f.binds)
      .map(([k, p]) => `${k}=${isScanBind(p) ? `scan(${p.scan.pattern})` : p}`)
      .join("，");
    return `ƒ ${f.expr}${binds ? `（${binds}）` : ""}`;
  }
  if (f.kind === "get_buffs") {
    return `ƒ get_buffs(${f.base}${f.target ? `, ${f.target}` : ""})`;
  }
  if (f.kind === "dice_sum") {
    const paths = Array.isArray(f.paths) ? f.paths.join(", ") : "";
    const filter = f.filterField ? `, ${f.filterField}=${f.filterValue ?? "*"}` : "";
    return `ƒ dice_sum(${paths}${filter})`;
  }
  const parts = [];
  if (f.hasAttach) parts.push(`union_attach(${f.paths.join(", ")})`);
  if (f.sys.cid) parts.push("get_cid()");
  if (f.sys.location) parts.push("get_location()");
  if (f.sys.channel) parts.push("get_channel()");
  const base = parts.join(" + ");
  const bans = Array.isArray(f.bans) ? f.bans : [];
  if (bans.length === 0) return `ƒ ${base}`;
  return `ƒ ${base === "" ? "" : `${base} \\ `}ban(${bans.join(", ")})`;
}

/** 数值路由模式与方向中文标签（值封闭集来自 var-decl-model）。 */
const ROUTE_MODE_LABELS = {
  intercept: "前置拦截 (intercept)",
  overflow: "阈值溢出 (overflow)",
};
const ROUTE_DIRECTION_LABELS = {
  increase: "增量 (increase)",
  decrease: "减量 (decrease)",
  both: "双向 (both)",
};
const NUMBER_LITERAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** 数值路由摘要文本。 */
function routingSummaryLabel(routing) {
  if (!Array.isArray(routing) || routing.length === 0) return "";
  return routing.map((rule) => `${rule.mode === "overflow" ? "溢出" : "拦截"}→${rule.target}`).join("，");
}

/** 阈值文本解析：有限数字字面量转 number，否则按相对路径字符串透传。 */
function parseThresholdInput(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") throw new Error("阈值不能为空");
  if (NUMBER_LITERAL_RE.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) throw new Error("阈值数字无效");
    return n;
  }
  return trimmed;
}

/** 可选数字解析：留空返回 undefined，否则须为有限数字。 */
function parseOptionalNumberInput(text, label) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") return undefined;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) throw new Error(`${label} 须为有限数字`);
  return n;
}

/** formula 模式候选：按末端类型限定（number 可 expr/get_buffs、string 可 expr/dice_sum、boolean 可 expr、string_list / tag_object_list / ability_list 可 union、其余仅无）。 */
function formulaModeOptions(valueType) {
  if (valueType === "number") {
    return [
      ["none", "无（普通末端）"],
      ["expr", "expr 公式"],
      ["get_buffs", "buff 汇总 (get_buffs)"],
    ];
  }
  if (valueType === "string") {
    return [
      ["none", "无（普通末端）"],
      ["expr", "expr 公式"],
      ["dice_sum", "骰子汇总 (dice_sum)"],
    ];
  }
  if (valueType === "boolean") {
    return [
      ["none", "无（普通末端）"],
      ["expr", "expr 公式"],
    ];
  }
  if (valueType === "string_list" || valueType === "tag_object_list" || valueType === "ability_list") {
    return [
      ["none", "无（普通末端）"],
      ["union", "union 并集"],
    ];
  }
  return [["none", "无（普通末端）"]];
}

/**
 * 变量模板声明树编辑器。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {object} deps.model createVarDeclModel 产物
 * @returns {{root: any}} 挂载 root；保存载荷经 model.getTemplate() 取
 */
export function createVarDeclEditor({ el, model }) {
  let root = "world"; // 当前声明根（world / character）
  const folded = new Set(); // 折叠的容器 `${root}|${path}`
  const secFolded = new Set(); // 折叠的区块 `${root}|${section}`
  let addForm = null; // {target, root, path, typeName, name, kind, typeRef}
  let formulaForm = null; // {target, path, valueType, mode, exprText, bindsText, pathsText, bansText, sysCid, sysLocation, sysChannel}
  let routingForm = null; // {target, typeName, path, rules: [{mode, direction, target, thresholdText, ratioText, priorityText}]}
  let activeWhenForm = null; // {target, typeName, path, exprText}

  const rootEl = el("div", "vte");
  rootEl.setAttribute("role", "group");
  rootEl.setAttribute("aria-label", "变量模板声明树编辑器");
  const tree = el("div", "vte-tree"); // 树区滚动容器：跨整树重渲复用同一节点，滚动位才保得住
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "变量声明树");
  const errEl = el("div", "vte-error");
  errEl.setAttribute("role", "status");
  errEl.setAttribute("aria-live", "polite");

  // 头行（声明根切换）与树区同样跨重渲复用：折叠/重渲不重建控件，键盘焦点不丢
  const head = el("div", "vte-head");
  head.appendChild(el("span", "muted", "声明根"));
  const scopeSelect = el("select", "vte-scope");
  for (const r of model.listRoots()) {
    const opt = el("option", null, r.label);
    opt.value = r.id;
    scopeSelect.appendChild(opt);
  }
  scopeSelect.value = root;
  scopeSelect.setAttribute("aria-label", "选择声明根（世界 / 角色共享模板）");
  scopeSelect.onchange = () => {
    root = scopeSelect.value;
    addForm = null;
    formulaForm = null;
    routingForm = null;
    activeWhenForm = null;
    tree.scrollTop = 0; // 换声明根 = 换一棵树，回顶
    render();
  };
  head.appendChild(scopeSelect);

  /** 模型操作统一出口：报错落错误行，随后整树重渲。 */
  function runOp(fn) {
    errEl.textContent = "";
    try {
      fn();
    } catch (err) {
      errEl.textContent = err.message ?? String(err);
    }
    render();
  }

  const foldKey = (path) => `${root}|${path}`;

  function iconBtn(text, title, onclick) {
    const b = el("button", "vte-icon", text);
    b.title = title;
    b.setAttribute("aria-label", title);
    b.onclick = onclick;
    return b;
  }

  function actionsOf(...btns) {
    const box = el("span", "vte-actions");
    box.append(...btns);
    return box;
  }

  // ---- 行内表单 ---------------------------------------------------------------

  /** 空白结构新增表单状态。 */
  function openAddForm(target, info) {
    activeWhenForm = null;
    addForm = {
      target,
      path: info.path ?? "",
      typeName: info.typeName ?? "",
      name: "",
      kind: "vt:number",
      typeRef: model.listTypeNames()[0] ?? "",
    };
  }

  /** 结构新增/新建类型行内表单（纯声明，无初始值）。 */
  function renderAddForm() {
    const form = el("div", "vte-form");
    const name = el("input");
    name.type = "text";
    name.placeholder = addForm.target === "newType" ? "类型名" : "名称";
    name.value = addForm.name;
    name.setAttribute("aria-label", addForm.target === "newType" ? "类型名" : "新增声明名称");
    name.onchange = () => {
      addForm.name = name.value;
    };
    form.appendChild(name);

    if (addForm.target !== "newType") {
      const kind = el("select");
      kind.setAttribute("aria-label", "新增声明种类");
      for (const [value, label] of KIND_OPTIONS) {
        const opt = el("option", null, label);
        opt.value = value;
        kind.appendChild(opt);
      }
      kind.value = addForm.kind;
      kind.onchange = () => {
        addForm.kind = kind.value;
        render(); // 换种类 = 换类型选择控件
      };
      form.appendChild(kind);

      if (addForm.kind === "array") {
        const typeNames = model.listTypeNames();
        if (typeNames.length === 0) {
          form.appendChild(el("span", "muted", "尚无类型：请先在「类型」区新建"));
        } else {
          const sel = el("select");
          sel.setAttribute("aria-label", "数组元素引用的类型");
          for (const tn of typeNames) {
            const opt = el("option", null, tn);
            opt.value = tn;
            sel.appendChild(opt);
          }
          if (!typeNames.includes(addForm.typeRef)) addForm.typeRef = typeNames[0];
          sel.value = addForm.typeRef;
          sel.onchange = () => {
            addForm.typeRef = sel.value;
          };
          form.appendChild(sel);
        }
      }
    }

    const ok = el("button", "vte-btn", "确定");
    ok.onclick = () =>
      runOp(() => {
        if (addForm.target === "newType") {
          model.addType(addForm.name);
          addForm = null;
          return;
        }
        const spec = { name: addForm.name };
        if (addForm.kind.startsWith("vt:")) {
          spec.kind = "terminal";
          spec.valueType = addForm.kind.slice(3);
        } else if (addForm.kind === "struct") {
          spec.kind = "struct";
        } else if (addForm.kind === "array") {
          spec.kind = "array";
          spec.typeName = addForm.typeRef;
        } else {
          spec.kind = "arrayInline";
        }
        if (addForm.target === "typeField") model.addTypeField(addForm.typeName, addForm.path, spec);
        else model.addDecl(root, addForm.path, spec);
        addForm = null;
      });
    const cancel = el("button", "vte-btn", "取消");
    cancel.onclick = () => {
      addForm = null;
      render();
    };
    form.append(ok, cancel);
    return form;
  }

  /** formula 行内表单：模式按末端类型限定（number = 无 / expr / get_buffs；string = 无 / expr / dice_sum；boolean = 无 / expr；string_list = 无 / union）；expr 表单 = 表达式 + binds 每行 标识符=路径；get_buffs / dice_sum 只读提示（到画布编辑）。 */
  function renderFormulaForm() {
    const form = el("div", "vte-form-col");
    const head = el("div", "vte-form");
    head.appendChild(el("span", "muted", "formula"));
    const mode = el("select");
    mode.setAttribute("aria-label", "formula 种类");
    for (const [value, label] of formulaModeOptions(formulaForm.valueType)) {
      const opt = el("option", null, label);
      opt.value = value;
      mode.appendChild(opt);
    }
    mode.value = formulaForm.mode;
    mode.onchange = () => {
      formulaForm.mode = mode.value;
      render();
    };
    head.appendChild(mode);
    form.appendChild(head);
    if (formulaForm.target === "type") {
      const hint = el("div", "vte-form");
      hint.appendChild(el("span", "muted", "类型内公式路径以类型为根（sys 项不可用）"));
      form.appendChild(hint);
    }
    if (formulaForm.mode === "get_buffs") {
      const hint = el("div", "vte-form");
      hint.appendChild(el("span", "muted", "buff 汇总公式（base / sources / pattern / target）在变量结构画布的从动公式面板中编辑，此处只读展示。"));
      form.appendChild(hint);
    }
    if (formulaForm.mode === "dice_sum") {
      const hint = el("div", "vte-form");
      hint.appendChild(el("span", "muted", "骰子汇总公式（paths / dice_field / ability_field / filter_field）在变量结构画布的从动公式面板中编辑，此处只读展示。"));
      form.appendChild(hint);
    }

    if (formulaForm.mode === "expr") {
      const expr = el("input");
      expr.type = "text";
      expr.placeholder = "表达式，如 str * 2";
      expr.setAttribute("aria-label", "formula 表达式");
      expr.value = formulaForm.exprText;
      expr.onchange = () => {
        formulaForm.exprText = expr.value;
      };
      const binds = el("textarea", "vte-list");
      binds.rows = 2;
      binds.placeholder = "binds（每行 标识符=模板路径）";
      binds.setAttribute("aria-label", "binds（每行 标识符=模板路径）");
      binds.value = formulaForm.bindsText;
      binds.onchange = () => {
        formulaForm.bindsText = binds.value;
      };
      form.append(expr, binds);
    } else if (formulaForm.mode === "union") {
      const paths = el("textarea", "vte-list");
      paths.rows = 2;
      paths.placeholder = "attach paths（每行一个同根模板路径；空 = 仅自身 attachtags）";
      paths.setAttribute("aria-label", "attach paths（每行一个同根模板路径）");
      paths.value = formulaForm.pathsText;
      paths.onchange = () => {
        formulaForm.pathsText = paths.value;
      };
      const bans = el("textarea", "vte-list");
      bans.rows = 2;
      bans.placeholder = "ban 扣除路径（每行一个；可空）";
      bans.setAttribute("aria-label", "ban 扣除路径（每行一个）");
      bans.value = formulaForm.bansText;
      bans.onchange = () => {
        formulaForm.bansText = bans.value;
      };
      form.append(paths, bans);
      if (formulaForm.valueType !== "ability_list") {
        const sysRow = el("div", "vte-form");
        for (const [field, name] of [["sysCid", "get_cid"], ["sysLocation", "get_location"], ["sysChannel", "get_channel"]]) {
          const box = el("input");
          box.type = "checkbox";
          box.checked = formulaForm[field];
          box.onchange = () => {
            formulaForm[field] = box.checked;
          };
          const label = el("label", "muted", ` ${name}()`);
          label.prepend(box);
          sysRow.appendChild(label);
        }
        form.appendChild(sysRow);
      }
    }

    const foot = el("div", "vte-form");
    const ok = el("button", "vte-btn", "确定");
    const readonlyMode = formulaForm.mode === "get_buffs" || formulaForm.mode === "dice_sum";
    ok.disabled = readonlyMode;
    ok.onclick = () => {
      if (readonlyMode) return;
      runOp(() => {
        let formula = null;
        if (formulaForm.mode === "expr") {
          const binds = {};
          for (const line of formulaForm.bindsText.split("\n")) {
            const t = line.trim();
            if (t === "") continue;
            const eq = t.indexOf("=");
            if (eq <= 0) throw new Error(`binds 行须为 标识符=模板路径：「${t}」`);
            binds[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
          }
          formula = { expr: formulaForm.exprText.trim(), binds };
        } else if (formulaForm.mode === "union") {
          const terms = [
            { attach: formulaForm.pathsText.split("\n").map((s) => s.trim()).filter((s) => s !== "") },
          ];
          const bans = formulaForm.bansText
            .split("\n")
            .map((s) => s.trim())
            .filter((s) => s !== "");
          if (bans.length > 0) terms.push({ ban: bans });
          if (formulaForm.valueType !== "ability_list") {
            if (formulaForm.sysCid) terms.push({ sys: "cid" });
            if (formulaForm.sysLocation) terms.push({ sys: "location" });
            if (formulaForm.sysChannel) terms.push({ sys: "channel" });
          }
          formula = { op: "union", terms };
        }
        if (formulaForm.target === "type") model.setTypeDeclFormula(formulaForm.typeName, formulaForm.path, formula);
        else model.setDeclFormula(root, formulaForm.path, formula);
        formulaForm = null;
      });
    };
    const cancel = el("button", "vte-btn", "取消");
    cancel.onclick = () => {
      formulaForm = null;
      render();
    };
    foot.append(ok, cancel);
    form.appendChild(foot);
    return form;
  }

  /** 打开数值路由编辑表单（已有规则转草稿；空则预置一条空白规则便于填写）。 */
  function openRoutingForm(target, node) {
    addForm = null;
    formulaForm = null;
    activeWhenForm = null;
    const existing = Array.isArray(node.routing) ? node.routing : [];
    const rules =
      existing.length > 0
        ? existing.map((rule) => ({
            mode: VALUE_ROUTE_MODES.includes(rule.mode) ? rule.mode : "intercept",
            direction: VALUE_ROUTE_DIRECTIONS.includes(rule.direction) ? rule.direction : "both",
            target: typeof rule.target === "string" ? rule.target : "",
            thresholdText: rule.threshold === undefined || rule.threshold === null ? "0" : String(rule.threshold),
            ratioText: rule.ratio === undefined || rule.ratio === null ? "" : String(rule.ratio),
            priorityText: rule.priority === undefined || rule.priority === null ? "" : String(rule.priority),
          }))
        : [{ mode: "intercept", direction: "both", target: "", thresholdText: "0", ratioText: "", priorityText: "" }];
    routingForm = {
      target,
      typeName: node.typeName ?? "",
      path: node.path,
      rules,
    };
    render();
  }

  /** 数值路由行内增删改表单（mode / direction / target / threshold / ratio / priority）。 */
  function renderRoutingForm() {
    const form = el("div", "vte-form-col vte-routing-form");
    const headRow = el("div", "vte-form");
    headRow.appendChild(el("span", "muted", "数值路由（routing）"));
    const addBtn = el("button", "vte-btn vte-routing-add", "+ 添加规则");
    addBtn.onclick = () => {
      routingForm.rules.push({
        mode: "intercept",
        direction: "both",
        target: "",
        thresholdText: "0",
        ratioText: "",
        priorityText: "",
      });
      render();
    };
    headRow.appendChild(addBtn);
    form.appendChild(headRow);

    if (routingForm.rules.length === 0) {
      form.appendChild(el("span", "muted", "暂无路由规则（确定将清空 routing）"));
    }

    const rowControls = [];
    routingForm.rules.forEach((draft, idx) => {
      const row = el("div", "vte-form vte-routing-row");

      const modeSel = el("select", "vte-routing-mode");
      modeSel.setAttribute("aria-label", "路由模式");
      for (const mode of VALUE_ROUTE_MODES) {
        const opt = el("option", null, ROUTE_MODE_LABELS[mode] ?? mode);
        opt.value = mode;
        modeSel.appendChild(opt);
      }
      modeSel.value = draft.mode;
      modeSel.onchange = () => {
        draft.mode = modeSel.value;
      };

      const dirSel = el("select", "vte-routing-direction");
      dirSel.setAttribute("aria-label", "路由方向");
      for (const dir of VALUE_ROUTE_DIRECTIONS) {
        const opt = el("option", null, ROUTE_DIRECTION_LABELS[dir] ?? dir);
        opt.value = dir;
        dirSel.appendChild(opt);
      }
      dirSel.value = draft.direction;
      dirSel.onchange = () => {
        draft.direction = dirSel.value;
      };

      const targetInput = el("input", "vte-routing-target");
      targetInput.type = "text";
      targetInput.placeholder = "目标路径（同作用域相对路径）";
      targetInput.setAttribute("aria-label", "路由目标路径");
      targetInput.value = draft.target;
      targetInput.onchange = () => {
        draft.target = targetInput.value;
      };

      const thresholdInput = el("input", "vte-routing-threshold");
      thresholdInput.type = "text";
      thresholdInput.placeholder = "阈值（数字或相对路径）";
      thresholdInput.setAttribute("aria-label", "路由阈值");
      thresholdInput.value = draft.thresholdText;
      thresholdInput.onchange = () => {
        draft.thresholdText = thresholdInput.value;
      };

      const ratioInput = el("input", "vte-routing-ratio");
      ratioInput.type = "number";
      ratioInput.step = "any";
      ratioInput.placeholder = "换算比（可选，默认 1）";
      ratioInput.setAttribute("aria-label", "换算比");
      ratioInput.value = draft.ratioText;
      ratioInput.onchange = () => {
        draft.ratioText = ratioInput.value;
      };

      const priorityInput = el("input", "vte-routing-priority");
      priorityInput.type = "number";
      priorityInput.step = "any";
      priorityInput.placeholder = "优先级（可选，默认 0）";
      priorityInput.setAttribute("aria-label", "优先级");
      priorityInput.value = draft.priorityText;
      priorityInput.onchange = () => {
        draft.priorityText = priorityInput.value;
      };

      const rmBtn = el("button", "vte-icon vte-routing-remove", "×");
      rmBtn.title = "删除该条规则";
      rmBtn.setAttribute("aria-label", "删除该条规则");
      rmBtn.onclick = () => {
        routingForm.rules.splice(idx, 1);
        render();
      };

      rowControls.push({ draft, modeSel, dirSel, targetInput, thresholdInput, ratioInput, priorityInput });
      row.append(modeSel, dirSel, targetInput, thresholdInput, ratioInput, priorityInput, rmBtn);
      form.appendChild(row);
    });

    const commitRules = (rules) => {
      if (routingForm.target === "type") model.setTypeFieldRouting(routingForm.typeName, routingForm.path, rules);
      else model.setDeclRouting(root, routingForm.path, rules);
      routingForm = null;
    };

    const foot = el("div", "vte-form");
    const ok = el("button", "vte-btn vte-routing-save", "确定");
    ok.onclick = () => {
      runOp(() => {
        const rules = rowControls.map(({ draft, modeSel, dirSel, targetInput, thresholdInput, ratioInput, priorityInput }) => {
          draft.mode = modeSel.value;
          draft.direction = dirSel.value;
          draft.target = targetInput.value;
          draft.thresholdText = thresholdInput.value;
          draft.ratioText = ratioInput.value;
          draft.priorityText = priorityInput.value;
          const rule = {
            mode: draft.mode,
            direction: draft.direction,
            target: draft.target.trim(),
            threshold: parseThresholdInput(draft.thresholdText),
          };
          const ratio = parseOptionalNumberInput(draft.ratioText, "换算比");
          if (ratio !== undefined) rule.ratio = ratio;
          const priority = parseOptionalNumberInput(draft.priorityText, "优先级");
          if (priority !== undefined) rule.priority = priority;
          return rule;
        });
        commitRules(rules);
      });
    };
    const clearBtn = el("button", "vte-btn vte-routing-clear", "清空");
    clearBtn.onclick = () => runOp(() => commitRules([]));
    const cancel = el("button", "vte-btn vte-routing-cancel", "取消");
    cancel.onclick = () => {
      routingForm = null;
      render();
    };
    foot.append(ok, clearBtn, cancel);
    form.appendChild(foot);
    return form;
  }

  /** 打开条件激活表达式（active_when）行内编辑表单。 */
  function openActiveWhenForm(target, node) {
    addForm = null;
    formulaForm = null;
    routingForm = null;
    activeWhenForm = {
      target,
      typeName: node.typeName ?? "",
      path: node.path,
      exprText: typeof node.activeWhen === "string" ? node.activeWhen : "",
    };
    render();
  }

  /** 条件激活表达式行内编辑表单（留空或点清空均删除 active_when 键）。 */
  function renderActiveWhenForm() {
    const form = el("div", "vte-form vte-active-when-form");
    const input = el("input", "vte-active-when-input");
    input.type = "text";
    input.placeholder = "active_when 条件激活表达式（留空删除）";
    input.setAttribute("aria-label", "条件激活表达式");
    input.value = activeWhenForm.exprText;
    input.onchange = () => {
      activeWhenForm.exprText = input.value;
    };
    const commit = (expr) => {
      if (activeWhenForm.target === "type") {
        model.setTypeFieldActiveWhen(activeWhenForm.typeName, activeWhenForm.path, expr);
      } else {
        model.setDeclActiveWhen(root, activeWhenForm.path, expr);
      }
      activeWhenForm = null;
    };
    const ok = el("button", "vte-btn vte-active-when-save", "确定");
    ok.onclick = () => runOp(() => commit(input.value));
    const clear = el("button", "vte-btn vte-active-when-clear", "清空");
    clear.onclick = () => runOp(() => commit(null));
    const cancel = el("button", "vte-btn vte-active-when-cancel", "取消");
    cancel.onclick = () => {
      activeWhenForm = null;
      render();
    };
    form.append(input, ok, clear, cancel);
    return form;
  }

  // ---- 树渲染 ---------------------------------------------------------------

  /** 折叠箭头：可折叠时是键盘可达的按钮（Enter/Space 切换，aria-expanded 同步）。 */
  function foldControl(isFolded, foldable, label, toggle) {
    const span = el("span", "vte-fold", foldable ? (isFolded ? "▸" : "▾") : "");
    if (!foldable) return span;
    span.setAttribute("role", "button");
    span.setAttribute("tabindex", "0");
    span.setAttribute("aria-expanded", isFolded ? "false" : "true");
    span.setAttribute("aria-label", `${label}${isFolded ? "：已折叠，展开" : "：已展开，折叠"}`);
    span.onclick = toggle;
    span.onkeydown = (event) => {
      if (event?.key !== "Enter" && event?.key !== " ") return;
      event?.preventDefault?.();
      toggle();
    };
    return span;
  }

  function chevron(fk, foldable, label = "子项") {
    return foldControl(folded.has(fk), foldable, label, () => {
      if (folded.has(fk)) folded.delete(fk);
      else folded.add(fk);
      render();
    });
  }

  /** 只读行（不可判别声明）。 */
  function renderReadonlyRow(node, out) {
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key", node.key));
    row.appendChild(el("span", "vte-badge", "未识别"));
    row.appendChild(el("span", "muted", node.display));
    out.appendChild(row);
  }

  /** 声明末端行：名称 + valueType 徽记（+ 从动徽记与 formula 文本 / 数值路由摘要）+ hover ƒ/⇄/×；系统核心末端只读。 */
  function renderDeclTerminal(node, out) {
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key", node.key));
    row.appendChild(el("span", "vte-badge", node.valueType));
    if (node.systemTerminal) row.appendChild(el("span", "vte-badge", "系统核心"));
    if (node.derived) {
      row.appendChild(el("span", "vte-badge vte-derived", "从动"));
      row.appendChild(el("span", "vte-formula", formulaLabel(node.formula)));
    }
    const routingList = Array.isArray(node.routing) ? node.routing : [];
    if (!node.systemTerminal && !node.derived && node.valueType === "number" && routingList.length > 0) {
      row.appendChild(el("span", "vte-badge vte-routing-badge", `路由 ${routingList.length}`));
      row.appendChild(el("span", "vte-routing-summary", routingSummaryLabel(routingList)));
    }
    const btns = [];
    if (!node.systemTerminal) {
      btns.push(
        iconBtn("ƒ", "编辑 formula 声明（选「无」清空）", () => {
          if (node.formula !== null && node.formula.hasScan) {
            errEl.textContent = SCAN_READONLY_MSG;
            return;
          }
          routingForm = null;
          activeWhenForm = null;
          formulaForm = {
            target: "decl",
            path: node.path,
            valueType: node.valueType,
            mode: node.formula === null ? "none" : node.formula.kind,
            exprText: node.formula !== null && node.formula.kind === "expr" ? node.formula.expr : "",
            bindsText:
              node.formula !== null && node.formula.kind === "expr"
                ? Object.entries(node.formula.binds).map(([k, p]) => `${k}=${p}`).join("\n")
                : "",
            pathsText: node.formula !== null && node.formula.kind === "union" ? node.formula.paths.join("\n") : "",
            bansText: node.formula !== null && node.formula.kind === "union" ? (node.formula.bans ?? []).join("\n") : "",
            sysCid: node.formula !== null && node.formula.kind === "union" ? node.formula.sys.cid : false,
            sysLocation: node.formula !== null && node.formula.kind === "union" ? node.formula.sys.location : false,
            sysChannel: node.formula !== null && node.formula.kind === "union" ? node.formula.sys.channel : false,
          };
          render();
        }),
      );
      if (!node.derived && node.valueType === "number") {
        btns.push(iconBtn("⇄", "编辑数值路由（routing）", () => openRoutingForm("decl", node)));
      }
    }
    if (node.canDelete) {
      btns.push(iconBtn("×", "删除声明", () => runOp(() => model.deleteDecl(root, node.path))));
    }
    if (btns.length > 0) row.appendChild(actionsOf(...btns));
    out.appendChild(row);

    if (formulaForm !== null && formulaForm.target === "decl" && formulaForm.path === node.path) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderFormulaForm());
      out.appendChild(kids);
    }
    if (routingForm !== null && routingForm.target === "decl" && routingForm.path === node.path) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderRoutingForm());
      out.appendChild(kids);
    }
  }

  /** 声明容器/结构化数组/映射行：折叠箭头 + 加粗名称 + 计数 + hover 操作；系统核心末端只读，
   *  系统沿途容器/数组/映射开放新增子字段（无 ×）。
   *  引用类型数组/映射不展开（元素字段到类型区编辑）；内联元素结构可折叠展开并经 `[*]` 路径新增字段。 */
  function renderDeclContainerLike(node, out) {
    const isArray = node.kind === "declArray";
    const isMap = node.kind === "declMap";
    const expandable = node.kind === "declContainer" || ((isArray || isMap) && node.elementType === null);
    const fk = foldKey(node.path);
    const row = el("div", "vte-row");
    row.appendChild(chevron(fk, expandable, node.key));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    if (isArray) row.appendChild(el("span", "vte-badge vte-type", node.elementType ?? "内联数组"));
    if (isMap) {
      row.appendChild(el("span", "vte-badge vte-type", node.elementType ? `字典<${node.elementType}>` : "内联字典"));
    }
    if (node.systemTerminal) row.appendChild(el("span", "vte-badge", "系统核心"));
    if (typeof node.activeWhen === "string" && node.activeWhen !== "") {
      row.appendChild(el("span", "vte-badge vte-active-when", `激活: ${node.activeWhen}`));
    }
    if (expandable) row.appendChild(el("span", "vte-count", `${node.children.length}`));

    const btns = [];
    if (expandable && node.canAddChild) {
      btns.push(
        iconBtn("+", "新增声明（扁平末端/结构体/结构化数组）", () => {
          openAddForm("decl", { path: isArray || isMap ? `${node.path}[*]` : node.path });
          folded.delete(fk); // 展开以露出表单
          render();
        }),
      );
    }
    if (!node.systemTerminal && !node.systemPath) {
      btns.push(
        iconBtn("⚡", "编辑条件激活表达式（active_when；留空清空）", () => openActiveWhenForm("decl", node)),
      );
    }
    if (node.canDelete) {
      btns.push(iconBtn("×", "删除声明", () => runOp(() => model.deleteDecl(root, node.path))));
    }
    if (btns.length > 0) row.appendChild(actionsOf(...btns));
    out.appendChild(row);

    const showActiveWhenForm =
      activeWhenForm !== null && activeWhenForm.target === "decl" && activeWhenForm.path === node.path;
    if (showActiveWhenForm && (!expandable || folded.has(fk))) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderActiveWhenForm());
      out.appendChild(kids);
    }

    if (!expandable || folded.has(fk)) return;
    const kids = el("div", "vte-kids");
    if (showActiveWhenForm) kids.appendChild(renderActiveWhenForm());
    if (addForm !== null && addForm.target === "decl" && addForm.path === (isArray || isMap ? `${node.path}[*]` : node.path)) {
      kids.appendChild(renderAddForm());
    }
    for (const child of node.children) renderNode(child, kids);
    out.appendChild(kids);
  }

  /** 类型根行：+ 加字段 / × 删类型。 */
  function renderTypeRoot(node, out) {
    const fk = foldKey(`types|${node.path}`);
    const row = el("div", "vte-row");
    row.appendChild(chevron(fk, true, node.key));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    row.appendChild(el("span", "vte-badge vte-type", "类型"));
    row.appendChild(el("span", "vte-count", `${node.children.length}`));
    row.appendChild(
      actionsOf(
        iconBtn("+", "新增字段", () => {
          openAddForm("typeField", { typeName: node.key, path: "" });
          folded.delete(fk);
          render();
        }),
        iconBtn("×", "删除类型（被 {type} 容器引用时拒绝）", () => runOp(() => model.deleteType(node.key))),
      ),
    );
    out.appendChild(row);
    if (folded.has(fk)) return;
    const kids = el("div", "vte-kids");
    if (addForm !== null && addForm.target === "typeField" && addForm.typeName === node.key && addForm.path === "") {
      kids.appendChild(renderAddForm());
    }
    for (const child of node.children) renderNode(child, kids);
    out.appendChild(kids);
  }

  /** 类型声明容器/内联数组/内联字典字段行：+ 递归加子字段 / ⚡ 条件激活 / × 删字段。 */
  function renderTypeDeclContainer(node, out) {
    const isArray = node.kind === "typeDeclArray";
    const isMap = node.kind === "typeDeclMap";
    const kidsPath = isArray || isMap ? `${node.path}[*]` : node.path;
    const fk = foldKey(`types|${node.typeName}|${node.path}`);
    const row = el("div", "vte-row");
    row.appendChild(chevron(fk, true, node.key));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    if (isArray) row.appendChild(el("span", "vte-badge vte-type", "内联数组"));
    if (isMap) row.appendChild(el("span", "vte-badge vte-type", "内联字典"));
    if (typeof node.activeWhen === "string" && node.activeWhen !== "") {
      row.appendChild(el("span", "vte-badge vte-active-when", `激活: ${node.activeWhen}`));
    }
    row.appendChild(el("span", "vte-count", `${node.children.length}`));
    row.appendChild(
      actionsOf(
        iconBtn("+", "新增子字段", () => {
          openAddForm("typeField", { typeName: node.typeName, path: kidsPath });
          folded.delete(fk);
          render();
        }),
        iconBtn("⚡", "编辑条件激活表达式（active_when；留空清空）", () => openActiveWhenForm("type", node)),
        iconBtn("×", "删除字段", () => runOp(() => model.removeTypeField(node.typeName, node.path))),
      ),
    );
    out.appendChild(row);
    const showActiveWhenForm =
      activeWhenForm !== null &&
      activeWhenForm.target === "type" &&
      activeWhenForm.typeName === node.typeName &&
      activeWhenForm.path === node.path;
    if (folded.has(fk)) {
      if (showActiveWhenForm) {
        const kids = el("div", "vte-kids");
        kids.appendChild(renderActiveWhenForm());
        out.appendChild(kids);
      }
      return;
    }
    const kids = el("div", "vte-kids");
    if (showActiveWhenForm) kids.appendChild(renderActiveWhenForm());
    if (
      addForm !== null &&
      addForm.target === "typeField" &&
      addForm.typeName === node.typeName &&
      addForm.path === kidsPath
    ) {
      kids.appendChild(renderAddForm());
    }
    for (const child of node.children) renderNode(child, kids);
    out.appendChild(kids);
  }

  /** 类型声明叶子字段行（末端 / 引用类型数组）：末端带 ƒ formula 与 ⇄ 数值路由表单；× 删字段。 */
  function renderTypeDeclLeaf(node, out) {
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key", node.key));
    const btns = [];
    if (node.kind === "typeDeclTerminal") {
      row.appendChild(el("span", "vte-badge", node.valueType));
      if (node.derived) {
        row.appendChild(el("span", "vte-badge vte-derived", "从动"));
        row.appendChild(el("span", "vte-formula", formulaLabel(node.formula)));
      }
      const routingList = Array.isArray(node.routing) ? node.routing : [];
      if (!node.derived && node.valueType === "number" && routingList.length > 0) {
        row.appendChild(el("span", "vte-badge vte-routing-badge", `路由 ${routingList.length}`));
        row.appendChild(el("span", "vte-routing-summary", routingSummaryLabel(routingList)));
      }
      btns.push(
        iconBtn("ƒ", "编辑 formula 声明（路径以类型为根；选「无」清空）", () => {
          if (node.formula != null && node.formula.hasScan) {
            errEl.textContent = SCAN_READONLY_MSG;
            return;
          }
          routingForm = null;
          activeWhenForm = null;
          formulaForm = {
            target: "type",
            typeName: node.typeName,
            path: node.path,
            valueType: node.valueType,
            mode: node.formula === null || node.formula === undefined ? "none" : node.formula.kind,
            exprText: node.formula != null && node.formula.kind === "expr" ? node.formula.expr : "",
            bindsText:
              node.formula != null && node.formula.kind === "expr"
                ? Object.entries(node.formula.binds).map(([k, p]) => `${k}=${p}`).join("\n")
                : "",
            pathsText: node.formula != null && node.formula.kind === "union" ? node.formula.paths.join("\n") : "",
            bansText: node.formula != null && node.formula.kind === "union" ? (node.formula.bans ?? []).join("\n") : "",
            sysCid: node.formula != null && node.formula.kind === "union" ? node.formula.sys.cid : false,
            sysLocation: node.formula != null && node.formula.kind === "union" ? node.formula.sys.location : false,
            sysChannel: node.formula != null && node.formula.kind === "union" ? node.formula.sys.channel : false,
          };
          render();
        }),
      );
      if (!node.derived && node.valueType === "number") {
        btns.push(iconBtn("⇄", "编辑数值路由（routing）", () => openRoutingForm("type", node)));
      }
    } else {
      row.appendChild(
        el("span", "vte-badge vte-type", node.kind === "typeDeclMap" ? `字典<${node.elementType}>` : `${node.elementType}[]`),
      );
      if (typeof node.activeWhen === "string" && node.activeWhen !== "") {
        row.appendChild(el("span", "vte-badge vte-active-when", `激活: ${node.activeWhen}`));
      }
      btns.push(iconBtn("⚡", "编辑条件激活表达式（active_when；留空清空）", () => openActiveWhenForm("type", node)));
    }
    btns.push(iconBtn("×", "删除字段", () => runOp(() => model.removeTypeField(node.typeName, node.path))));
    row.appendChild(actionsOf(...btns));
    out.appendChild(row);

    if (
      activeWhenForm !== null &&
      activeWhenForm.target === "type" &&
      activeWhenForm.typeName === node.typeName &&
      activeWhenForm.path === node.path
    ) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderActiveWhenForm());
      out.appendChild(kids);
    }

    if (
      formulaForm !== null &&
      formulaForm.target === "type" &&
      formulaForm.typeName === node.typeName &&
      formulaForm.path === node.path
    ) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderFormulaForm());
      out.appendChild(kids);
    }
    if (
      routingForm !== null &&
      routingForm.target === "type" &&
      routingForm.typeName === node.typeName &&
      routingForm.path === node.path
    ) {
      const kids = el("div", "vte-kids");
      kids.appendChild(renderRoutingForm());
      out.appendChild(kids);
    }
  }

  function renderNode(node, out) {
    switch (node.kind) {
      case "unknown":
        renderReadonlyRow(node, out);
        return;
      case "declTerminal":
        renderDeclTerminal(node, out);
        return;
      case "declContainer":
      case "declArray":
      case "declMap":
        renderDeclContainerLike(node, out);
        return;
      case "typeRoot":
        renderTypeRoot(node, out);
        return;
      case "typeDeclContainer":
        renderTypeDeclContainer(node, out);
        return;
      case "typeDeclArray":
      case "typeDeclMap":
        if (node.elementType === null) renderTypeDeclContainer(node, out);
        else renderTypeDeclLeaf(node, out);
        return;
      case "typeDeclTerminal":
        renderTypeDeclLeaf(node, out);
        return;
      default:
        renderReadonlyRow({ key: node.key ?? "?", display: "未知节点" }, out);
    }
  }

  /** 可折叠区块：箭头 + 标题 + 头部操作 + 子级参考线容器。 */
  function renderSection(title, secId, out, headerActions, renderKids) {
    const sk = `${root}|${secId}`;
    const sectionHead = el("div", "vte-sec-head");
    sectionHead.appendChild(
      foldControl(secFolded.has(sk), true, `${title}区块`, () => {
        if (secFolded.has(sk)) secFolded.delete(sk);
        else secFolded.add(sk);
        render();
      }),
    );
    sectionHead.appendChild(el("span", null, title));
    if (headerActions !== null) sectionHead.appendChild(headerActions);
    out.appendChild(sectionHead);
    if (secFolded.has(sk)) return;
    const kids = el("div", "vte-kids");
    renderKids(kids);
    out.appendChild(kids);
  }

  function render() {
    const treeTop = tree.scrollTop; // 重渲前暂存树区滚动位
    rootEl.textContent = "";
    rootEl.appendChild(head); // 头行复用同一节点：重渲不重建声明根控件

    tree.textContent = "";
    renderSection(
      "声明树",
      "sec-decl",
      tree,
      actionsOf(
        iconBtn("+", "新增根级声明", () => {
          openAddForm("decl", { path: "" });
          secFolded.delete(`${root}|sec-decl`);
          render();
        }),
      ),
      (kids) => {
        if (addForm !== null && addForm.target === "decl" && addForm.path === "") {
          kids.appendChild(renderAddForm());
        }
        for (const node of model.buildRootView(root).children) renderNode(node, kids);
      },
    );
    renderSection(
      "类型",
      "sec-types",
      tree,
      actionsOf(
        iconBtn("+", "新建类型（命名 + 空结构体）", () => {
          openAddForm("newType", {});
          secFolded.delete(`${root}|sec-types`);
          render();
        }),
      ),
      (kids) => {
        if (addForm !== null && addForm.target === "newType") kids.appendChild(renderAddForm());
        for (const node of model.buildTypesView().children) renderNode(node, kids);
      },
    );
    rootEl.appendChild(tree);
    rootEl.appendChild(errEl);
    tree.scrollTop = treeTop; // 重渲后还原树区滚动位
  }

  render();
  return { root: rootEl };
}

/**
 * TAG 附加编辑器。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {object} deps.model createVarsTagsModel 产物
 * @param {string[]} deps.tagNames TAG 名称 datalist 建议（内置系统 TAG 与已有名称；自由输入不受限）
 * @returns {{root: any}} 挂载 root；保存载荷经 model.getPayload() 取
 */
export function createVarsTagsEditor({ el, model, tagNames }) {
  let root = "world";
  const folded = new Set();

  const rootEl = el("div", "vte");
  rootEl.setAttribute("role", "group");
  rootEl.setAttribute("aria-label", "TAG 附加编辑器");
  const tree = el("div", "vte-tree"); // 树区滚动容器：跨整树重渲复用同一节点，滚动位才保得住
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "按变量声明树挂附加 TAG");
  const errEl = el("div", "vte-error");
  errEl.setAttribute("role", "status");
  errEl.setAttribute("aria-live", "polite");
  const datalistId = "vde-tag-names";

  // 头行（声明根切换 + TAG 名候选 datalist）跨重渲复用：折叠/重渲不重建控件，焦点不丢
  const head = el("div", "vte-head");
  head.appendChild(el("span", "muted", "声明根"));
  const scopeSelect = el("select", "vte-scope");
  for (const r of model.listRoots()) {
    const opt = el("option", null, r.label);
    opt.value = r.id;
    scopeSelect.appendChild(opt);
  }
  scopeSelect.value = root;
  scopeSelect.setAttribute("aria-label", "选择声明根（世界 / 角色共享模板）");
  scopeSelect.onchange = () => {
    root = scopeSelect.value;
    tree.scrollTop = 0; // 换声明根 = 换一棵树，回顶
    render();
  };
  head.appendChild(scopeSelect);
  const datalist = el("datalist");
  datalist.id = datalistId;
  for (const name of tagNames) {
    const opt = el("option");
    opt.value = name;
    datalist.appendChild(opt);
  }
  head.appendChild(datalist);

  function runOp(fn) {
    errEl.textContent = "";
    try {
      fn();
    } catch (err) {
      errEl.textContent = err.message ?? String(err);
    }
    render();
  }

  const foldKey = (path) => `${root}|${path}`;

  function iconBtn(text, title, onclick) {
    const b = el("button", "vte-icon", text);
    b.title = title;
    b.setAttribute("aria-label", title);
    b.onclick = onclick;
    return b;
  }

  /** 附加渠道链 chips：字符串原名、{category} 显示「类·名」，链内以 ∧ 连接；行尾小型添加。 */
  function formatAttachChain(chain) {
    if (!Array.isArray(chain) || chain.length === 0) return "[]";
    return chain.map((e) => (typeof e === "string" ? e : `类·${e.category}`)).join(" ∧ ");
  }
  function renderChips(node) {
    const box = el("span", "vte-chips");
    node.entries.forEach((chain, i) => {
      const label = formatAttachChain(chain);
      const chip = el("span", "vte-chip");
      chip.appendChild(el("span", null, label));
      const x = el("button", "vte-chip-x", "×");
      x.title = "移除";
      x.setAttribute("aria-label", `移除 ${label}`);
      x.onclick = () => runOp(() => model.setNodeTags(root, node.path, node.entries.filter((_, j) => j !== i)));
      chip.appendChild(x);
      box.appendChild(chip);
    });
    const kind = el("select");
    kind.setAttribute("aria-label", "附加条目类别");
    for (const [value, label] of [
      ["name", "渠道链"],
      ["cid", "cid 类别（按属主分发）"],
      ["channel", "channel 类别"],
      ["location", "location 类别"],
    ]) {
      const opt = el("option", null, label);
      opt.value = value;
      kind.appendChild(opt);
    }
    const name = el("input");
    name.type = "text";
    name.setAttribute("list", datalistId);
    name.placeholder = "TAG 名（链内用 ∧ / , 分隔）";
    name.setAttribute("aria-label", "渠道链 TAG 名");
    kind.onchange = () => {
      name.disabled = kind.value !== "name";
    };
    const add = iconBtn("+", "添加附加渠道链", () =>
      runOp(() => {
        if (kind.value !== "name") {
          model.setNodeTags(root, node.path, [...node.entries, [{ category: kind.value }]]);
          return;
        }
        const raw = name.value.trim();
        if (raw === "") throw new Error("TAG 名不能为空");
        const chain = raw
          .split(/[∧&,，、]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (chain.length === 0) throw new Error("TAG 名不能为空");
        model.setNodeTags(root, node.path, [...node.entries, chain]);
      }),
    );
    box.append(kind, name, add);
    return box;
  }

  /** 折叠箭头：可折叠时是键盘可达的按钮（Enter/Space 切换，aria-expanded 同步）。 */
  function foldControl(isFolded, foldable, label, toggle) {
    const span = el("span", "vte-fold", foldable ? (isFolded ? "▸" : "▾") : "");
    if (!foldable) return span;
    span.setAttribute("role", "button");
    span.setAttribute("tabindex", "0");
    span.setAttribute("aria-expanded", isFolded ? "false" : "true");
    span.setAttribute("aria-label", `${label}${isFolded ? "：已折叠，展开" : "：已展开，折叠"}`);
    span.onclick = toggle;
    span.onkeydown = (event) => {
      if (event?.key !== "Enter" && event?.key !== " ") return;
      event?.preventDefault?.();
      toggle();
    };
    return span;
  }

  function chevron(fk, foldable, label = "子项") {
    return foldControl(folded.has(fk), foldable, label, () => {
      if (folded.has(fk)) folded.delete(fk);
      else folded.add(fk);
      render();
    });
  }

  function renderNode(node, out) {
    if (node.kind === "unknown") {
      const row = el("div", "vte-row");
      row.appendChild(chevron("", false));
      row.appendChild(el("span", "vte-key", node.key));
      row.appendChild(el("span", "vte-badge", "未识别"));
      row.appendChild(el("span", "muted", node.display));
      out.appendChild(row);
      return;
    }
    if (node.kind === "tagsTerminal" || node.kind === "tagsArray") {
      const row = el("div", "vte-row");
      row.appendChild(chevron("", false));
      row.appendChild(el("span", "vte-key", node.key));
      if (node.kind === "tagsArray") {
        row.appendChild(el("span", "vte-badge vte-type", node.elementType !== null ? `${node.elementType}[]` : "内联数组"));
      } else {
        row.appendChild(el("span", "vte-badge", node.valueType));
      }
      if (node.kind === "tagsArray" && node.hasLegacyChildren) {
        row.appendChild(el("span", "muted", "（存在 children 旧形态附加，本编辑器不管理）"));
      } else {
        row.appendChild(renderChips(node));
      }
      out.appendChild(row);
      return;
    }
    // tagsContainer：折叠箭头 + 自身条目 chips + 子级
    const fk = foldKey(node.path);
    const row = el("div", "vte-row");
    row.appendChild(chevron(fk, true, node.key));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    row.appendChild(renderChips(node));
    out.appendChild(row);
    if (folded.has(fk)) return;
    const kids = el("div", "vte-kids");
    for (const child of node.children) renderNode(child, kids);
    out.appendChild(kids);
  }

  function render() {
    const treeTop = tree.scrollTop; // 重渲前暂存树区滚动位
    rootEl.textContent = "";
    rootEl.appendChild(head); // 头行复用同一节点：重渲不重建声明根控件与候选表

    tree.textContent = "";
    const view = model.buildRootView(root);
    // 根节点自身条目（根挂 = 级联到该根全部末端）
    const rootRow = el("div", "vte-row");
    rootRow.appendChild(el("span", "vte-fold"));
    rootRow.appendChild(el("span", "vte-key vte-key-dir", "（根）"));
    rootRow.appendChild(renderChips({ path: "", entries: view.rootEntries }));
    tree.appendChild(rootRow);
    const kids = el("div", "vte-kids");
    for (const node of view.children) renderNode(node, kids);
    tree.appendChild(kids);
    rootEl.appendChild(tree);
    rootEl.appendChild(errEl);
    tree.scrollTop = treeTop; // 重渲后还原树区滚动位
  }

  render();
  return { root: rootEl };
}
