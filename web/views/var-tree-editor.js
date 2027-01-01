/**
 * 树状变量编辑器 DOM 层（直编 modal 变量区，只做实例状态编辑）。
 *
 * 渲染 var-tree-model 的视图模型，把控件事件翻译为模型操作；数据读写全部经 model
 * （本层不碰工作副本）。每次操作后整树重渲；折叠状态按 `${scope}|${path}` 持有，
 * 区块折叠按 `${scope}|${section}` 持有。
 *
 * 形态：作用域切换下拉（「世界」+ 各 CID）+ 单树区 + 错误行（模型操作报错原样落此）。
 * - 世界作用域 =「世界变量」区块；角色作用域 =「角色变量」单区块——框架字段与作者
 *   变量同一棵实例树，不再分区；
 * - 树形缩进：子级包 .vte-kids（左侧参考线），容器行首折叠箭头（默认展开）；
 * - 状态操作按钮（数组元素 +/×、tags）收在行尾 .vte-actions，行 hover 才浮现；
 *   结构化数组行尾「+」追加空白元素（只动实例不动模板；relations 开行内 CID
 *   表单追加条目）；
 * - 内容侧 TAG 槽 = 节点自身 tags（DNF 渠道链，链内 ∧ 连接）/ detags（纯名剥离）两组 chip 胶囊，
 *   行尾小型添加（名称 datalist 来自框架内置系统 TAG 建议，允许自由输入）；
 *   角色根 / 世界根、容器、数组元素、字典条目与末端全部可编（数组本体不挂载）；
 *   附加来源 tags（模型 attachTags）以「附加」徽记只读 chip 并入正向 chips 区
 *   （无 ×、不出添加控件），tags 钮计数 `n−m`；
 * - attachtags / removetags 池 = 对象侧纯名集合：名称 chips（无等级列）；
 * - 仅程序字段值恒只读：身份/调度字段（cid/isPlayer/acted/action_used/group/channel/
 *   timer/appearance）与 world.time.clock 世界时钟一律不可编，显示「仅程序」徽记与
 *   只读提示；作者在 world.time 下新增的分叉与 world.calendars 照常可编；自由字段
 *   照常可编；tags 仍可编；
 * - 从动末端只读值 + formula 只读标注 +「从动」徽记（formula 结构编辑在世界页变量结构区，
 *   此处不开放）；
 * - 容器的声明子末端全无实例时（异常树）出整容器写入表单，子字段齐全才整体写回对象。
 *
 * 树区自身是滚动容器：复用同一个 .vte-tree 节点、整树重渲前后还原 scrollTop
 * （折叠切换 / 增删 chip 等不跳顶）；换作用域回顶。
 *
 * 可选注入：onEdit = 模型操作成功后的回调（外层脏标记，取消确认用）。
 *
 * el/model 注入，import 期零副作用。
 */

import { WORLD_SCOPE } from "./var-tree-model.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el DOM 构造器
 * @param {object} deps.model createVarTreeModel 产物
 * @param {() => void} [deps.onEdit] 模型操作成功回调（脏标记）
 * @returns {{root: any}} 挂载 root（保存载荷经 model.getPayload() 取）
 */
export function createVarTreeEditor({ el, model, onEdit }) {
  const scopes = model.listScopes();
  let scope = scopes.length > 0 ? scopes[0].id : WORLD_SCOPE;
  const folded = new Set(); // 折叠的容器 `${scope}|${path}`
  const secFolded = new Set(); // 折叠的区块 `${scope}|${section}`
  const tagsOpen = new Set(); // 展开外壳 tags 编辑器的末端 `${scope}|${path}`
  let cidForm = null; // {path, cid}（relations 新增条目行内 CID 表单）
  let mapKeyForm = null; // {path, key}（开放式映射新增动态键行内表单）
  const structPending = new Map(); // `${scope}|${path}` → {texts}（null 结构体两值暂存）

  const root = el("div", "vte");
  const tree = el("div", "vte-tree"); // 树区滚动容器：跨整树重渲复用同一节点，滚动位才保得住
  const errEl = el("div", "vte-error");
  const datalistId = "vte-tag-names";

  /** 模型操作统一出口：报错落错误行，成功后通知外层脏标记，随后整树重渲。 */
  function runOp(fn) {
    errEl.textContent = "";
    try {
      fn();
    } catch (err) {
      errEl.textContent = err.message ?? String(err);
      render();
      return;
    }
    onEdit?.();
    render();
  }

  const foldKey = (path) => `${scope}|${path}`;

  /** 行尾小型图标按钮（hover 浮现）。 */
  function iconBtn(text, title, onclick) {
    const b = el("button", "vte-icon", text);
    b.title = title;
    b.onclick = onclick;
    return b;
  }

  function actionsOf(...btns) {
    const box = el("span", "vte-actions");
    box.append(...btns);
    return box;
  }

  // ---- 控件 -----------------------------------------------------------------

  /** string_list 文本域 ↔ 数组：每行一个，尾部空行丢弃。 */
  const linesToList = (text) => (text.trim() === "" ? [] : text.replace(/\n+$/, "").split("\n"));

  function formatChain(chain) {
    if (!Array.isArray(chain) || chain.length === 0) return "[]";
    return chain.join(" ∧ ");
  }
  /** 内容侧挂载 chips（外壳 / 节点隐藏 tags 渠道链与 detags 剥离名）；
   *  attachItems = 附加来源只读 chips（「附加」徽记、无 × 不参与编辑），只作显示；
   *  opts.detag = 负向移除名列表（string[]，chip 带 − 前缀与负向样式）。 */
  function renderChips(items, apply, readonly, attachItems, opts = {}) {
    const detag = opts.detag === true;
    const box = el("span", "vte-chips");
    items.forEach((item, i) => {
      const chip = el("span", detag ? "vte-chip vte-chip-detag" : "vte-chip");
      chip.appendChild(el("span", null, detag ? `−${item}` : formatChain(item)));
      if (!readonly) {
        const x = el("button", "vte-chip-x", "×");
        x.title = detag ? "移除该负向条目" : "移除";
        x.onclick = () => runOp(() => apply(items.filter((_, j) => j !== i)));
        chip.appendChild(x);
      }
      box.appendChild(chip);
    });
    for (const item of attachItems ?? []) {
      const chip = el("span", "vte-chip vte-chip-attach");
      chip.title = "附加来源（vars-tags 读取期合并），只读不落实例值";
      chip.appendChild(el("span", null, formatChain(item)));
      chip.appendChild(el("span", "vte-badge", "附加"));
      box.appendChild(chip);
    }
    if (!readonly) {
      const name = el("input");
      name.type = "text";
      name.setAttribute("list", datalistId);
      name.placeholder = detag ? "要移除的 TAG 名" : "渠道链 TAG（链内用 ∧ / , 分隔）";
      const add = iconBtn("+", detag ? "添加负向移除条目" : "添加渠道链", () =>
        runOp(() => {
          const raw = name.value.trim();
          if (detag) {
            if (raw === "") throw new Error("TAG 名不能为空");
            apply([...items, raw]);
            return;
          }
          if (raw === "[]") {
            apply([...items, []]);
            return;
          }
          const chain = raw
            .split(/[∧&,，、]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (chain.length === 0) throw new Error("TAG 名不能为空");
          apply([...items, chain]);
        }),
      );
      box.append(name, add);
    }
    return box;
  }

  /** 对象侧纯名集合 chips（attachtags 池 string_list / tag_object_list）：chip = 名称 + ×（无等级列）。 */
  function renderNameChips(items, apply, readonly) {
    const box = el("span", "vte-chips");
    items.forEach((item, i) => {
      const chip = el("span", "vte-chip");
      chip.appendChild(el("span", null, item));
      if (!readonly) {
        const x = el("button", "vte-chip-x", "×");
        x.title = "移除";
        x.onclick = () => runOp(() => apply(items.filter((_, j) => j !== i)));
        chip.appendChild(x);
      }
      box.appendChild(chip);
    });
    if (!readonly) {
      const name = el("input");
      name.type = "text";
      name.setAttribute("list", datalistId);
      name.placeholder = "TAG 名";
      const add = iconBtn("+", "添加 TAG", () =>
        runOp(() => {
          const nm = name.value.trim();
          if (nm === "") throw new Error("TAG 名不能为空");
          apply([...items, nm]);
        }),
      );
      box.append(name, add);
    }
    return box;
  }

  /** 变量末端值控件（非从动）；onchange 整体回写模型。 */
  function renderValueControl(node) {
    const path = node.path;
    switch (node.valueType) {
      case "number": {
        const input = el("input");
        input.type = "number";
        input.value = node.hasInstance ? String(node.value) : "";
        input.onchange = () => runOp(() => model.writeTerminalValue(scope, path, Number(input.value)));
        return input;
      }
      case "string": {
        const input = el("input");
        input.type = "text";
        input.value = node.hasInstance ? String(node.value) : "";
        input.onchange = () => runOp(() => model.writeTerminalValue(scope, path, input.value));
        return input;
      }
      case "boolean": {
        const input = el("input");
        input.type = "checkbox";
        input.checked = node.value === true;
        input.onchange = () => runOp(() => model.writeTerminalValue(scope, path, input.checked));
        return input;
      }
      case "string_list": {
        const items = Array.isArray(node.value) ? node.value : [];
        // 对象侧 TAG 池（attachtags / removetags）：名称 chips（无等级列）
        if (node.key === "attachtags" || node.key === "removetags") {
          return renderNameChips(items, (list) => model.writeTerminalValue(scope, path, list), false);
        }
        const ta = el("textarea", "vte-list");
        ta.value = items.join("\n");
        ta.rows = 3;
        ta.onchange = () => runOp(() => model.writeTerminalValue(scope, path, linesToList(ta.value)));
        return ta;
      }
      case "tag_list":
      case "tag_content_list": {
        const items = Array.isArray(node.value) ? node.value : [];
        return renderChips(items, (list) => model.writeTerminalValue(scope, path, list), false);
      }
      case "tag_object_list": {
        // 对象侧纯名集合（string[]）：名称 chips（无等级列）
        const items = Array.isArray(node.value) ? node.value.filter((v) => typeof v === "string") : [];
        return renderNameChips(items, (list) => model.writeTerminalValue(scope, path, list), false);
      }
      default:
        return el("span", "muted", `未知类型 ${node.valueType}`);
    }
  }

  /** 从动末端的只读值呈现：数值/字符串原样、纯名列表只读 chips、内容侧 TAG 只读 chips。 */
  function renderDerivedValue(node) {
    if (!node.hasInstance) return el("span", "muted", "（无实例）");
    if (node.valueType === "tag_list" || node.valueType === "tag_content_list") {
      return renderChips(Array.isArray(node.value) ? node.value : [], null, true);
    }
    if (node.valueType === "string_list" || node.valueType === "tag_object_list") {
      const items = Array.isArray(node.value) ? node.value.filter((v) => typeof v === "string") : [];
      return renderNameChips(items, null, true);
    }
    return el("span", "vte-readonly", String(node.value));
  }

  /** bind 值是否为 scan 绑定（对象且带 scan 键；只读标注用，不校验内部形状）。 */
  function isScanBind(p) {
    return typeof p === "object" && p !== null && !Array.isArray(p) && Object.hasOwn(p, "scan");
  }

  /** formula 只读标注文本。 */
  function formulaLabel(f) {
    if (f === null) return "";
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
    return `ƒ ${parts.join(" + ")}`;
  }

  // ---- 行内表单 ---------------------------------------------------------------

  /** relations 新增条目行内表单（CID 必填；普通数组元素直接追加，无表单）。 */
  function renderCidForm() {
    const form = el("div", "vte-form");
    const name = el("input");
    name.type = "text";
    name.placeholder = "对方 CID（如 C1002）";
    name.value = cidForm.cid;
    name.onchange = () => {
      cidForm.cid = name.value;
    };
    form.appendChild(name);
    const ok = el("button", "vte-btn", "确定");
    ok.onclick = () =>
      runOp(() => {
        model.addRelationEntry(scope, cidForm.cid);
        cidForm = null;
      });
    const cancel = el("button", "vte-btn", "取消");
    cancel.onclick = () => {
      cidForm = null;
      render();
    };
    form.append(ok, cancel);
    return form;
  }

  /** 开放式键值映射新增条目行内表单（动态键名必填）。 */
  function renderMapKeyForm() {
    const form = el("div", "vte-form");
    const name = el("input");
    name.type = "text";
    name.placeholder = "新条目键名（如 route_1）";
    name.value = mapKeyForm.key;
    name.onchange = () => {
      mapKeyForm.key = name.value;
    };
    form.appendChild(name);
    const ok = el("button", "vte-btn", "确定");
    ok.onclick = () =>
      runOp(() => {
        model.addMapEntry(scope, mapKeyForm.path, String(name.value ?? "").trim());
        mapKeyForm = null;
      });
    const cancel = el("button", "vte-btn", "取消");
    cancel.onclick = () => {
      mapKeyForm = null;
      render();
    };
    form.append(ok, cancel);
    return form;
  }

  // ---- 树渲染 ---------------------------------------------------------------

  /** 折叠箭头（foldable = false 时出占位保持对齐）。 */
  function chevron(fk, foldable) {
    if (!foldable) return el("span", "vte-fold");
    const isFolded = folded.has(fk);
    const span = el("span", "vte-fold", isFolded ? "▸" : "▾");
    span.onclick = () => {
      if (folded.has(fk)) folded.delete(fk);
      else folded.add(fk);
      render();
    };
    return span;
  }

  /** 只读行（未声明键）。 */
  function renderReadonlyRow(node, out) {
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key", node.key));
    row.appendChild(el("span", "vte-badge", "未声明"));
    row.appendChild(el("span", "muted", node.display));
    out.appendChild(row);
  }

  /** 节点隐藏 TAG 槽行内编辑展开区（正向 tags + 负向 detags；末端写外壳，其余写实例对象隐藏键）。 */
  function renderTagsEditor(node, out) {
    if (node.tagsMountable === false) return;
    const tk = foldKey(node.path);
    if (!tagsOpen.has(tk)) return;
    const kids = el("div", "vte-kids");
    const box = el("div", "vte-form");
    box.appendChild(el("span", "muted", "内容侧 tags（正向附加）"));
    box.appendChild(renderChips(node.tags, (list) => model.setNodeTags(scope, node.path, list), false, node.attachTags));
    kids.appendChild(box);
    const negBox = el("div", "vte-form");
    negBox.appendChild(el("span", "muted", "内容侧 detags（负向移除）"));
    negBox.appendChild(
      renderChips(node.detags, (list) => model.setNodeDetags(scope, node.path, list), false, null, { detag: true }),
    );
    kids.appendChild(negBox);
    out.appendChild(kids);
  }

  /** tags 操作钮（容器 / 数组元素 / 字典条目 / 末端含系统字段可编；附加来源计数 +n 只读展示）。 */
  function tagsButton(node) {
    const attach = Array.isArray(node.attachTags) ? node.attachTags.length : 0;
    const suffix = attach > 0 ? `+${attach}` : "";
    return iconBtn(
      `tags·${node.tags.length}−${node.detags.length}${suffix}`,
      "内容侧 tags / detags（正向附加与负向移除；+n = 附加来源只读）",
      () => {
        const tk = foldKey(node.path);
        if (tagsOpen.has(tk)) tagsOpen.delete(tk);
        else tagsOpen.add(tk);
        render();
      },
    );
  }

  /** 变量末端行：名称 + 控件（仅程序字段恒只读「仅程序」徽记；从动只读）+ hover tags。 */
  function renderTerminal(node, out) {
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key", node.key));
    if (node.valueType === "tag_list" || node.valueType === "tag_content_list" || node.valueType === "tag_object_list") {
      row.appendChild(el("span", "vte-badge", node.valueType));
    }
    if (node.system) {
      const badge = el("span", "vte-badge", "仅程序");
      if (node.systemHint !== null) {
        badge.title = node.systemHint;
        row.title = node.systemHint;
      }
      row.appendChild(badge);
      row.appendChild(el("span", "vte-readonly", JSON.stringify(node.value) ?? "undefined"));
    } else if (node.derived) {
      row.appendChild(el("span", "vte-badge vte-derived", "从动"));
      row.appendChild(renderDerivedValue(node));
      row.appendChild(el("span", "vte-formula", formulaLabel(node.formula)));
    } else {
      row.appendChild(renderValueControl(node));
    }
    row.appendChild(actionsOf(tagsButton(node)));
    out.appendChild(row);
    renderTagsEditor(node, out);
  }

  /** 容器整体写入通道（声明子末端全无实例时）：空输入暂存，齐全即整体写入对象。 */
  function renderInitiativeNullForm(node, out) {
    const pk = `${scope}|${node.path}`;
    const pending = structPending.get(pk) ?? { texts: {} };
    for (const child of node.children) {
      const crow = el("div", "vte-row");
      crow.appendChild(chevron("", false));
      crow.appendChild(el("span", "vte-key", child.key));
      const input = el("input");
      input.type = child.valueType === "number" ? "number" : "text";
      input.value = pending.texts[child.key] ?? "";
      input.onchange = () => {
        pending.texts[child.key] = input.value;
        structPending.set(pk, pending);
        const ready = node.children.every((c) => (pending.texts[c.key] ?? "").trim() !== "");
        if (ready) {
          runOp(() => {
            const obj = {};
            for (const c of node.children) {
              obj[c.key] = c.valueType === "number" ? Number(pending.texts[c.key]) : pending.texts[c.key];
            }
            model.writeTerminalValue(scope, node.path, obj);
            structPending.delete(pk);
          });
        }
      };
      crow.appendChild(input);
      out.appendChild(crow);
    }
  }

  /** 容器类行（普通容器 / 结构化数组 / 数组元素）：折叠箭头 + 加粗名称 + 计数 + hover 操作。 */
  function renderContainerLike(node, out) {
    const fk = foldKey(node.path);
    const row = el("div", "vte-row");
    row.appendChild(chevron(fk, true));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    if (node.kind === "array") {
      row.appendChild(el("span", "vte-badge vte-type", node.elementType !== null ? `${node.elementType}[]` : "内联数组"));
    }
    if (node.kind === "arrayElement") row.appendChild(el("span", "vte-badge", "元素"));
    // 只有 nullable 容器 initiative 在子末端全无实例时才需要整容器写入表单；
    // 其余容器/数组一律展开子级——容器与数组不是末端，不能当成一个值输入框。
    const isNullInitiative =
      node.kind === "container" &&
      node.path === "initiative" &&
      node.children.length > 0 &&
      node.children.every((c) => c.kind === "terminal" && !c.hasInstance);
    if (isNullInitiative) row.appendChild(el("span", "vte-badge", "null"));
    row.appendChild(el("span", "vte-count", `${node.children.length}`));

    const btns = [];
    // 全类型实例节点（容器 / 数组元素 / 字典条目）均可挂内容侧 tags / detags；数组本体不可挂载
    if (node.tagsMountable !== false) btns.push(tagsButton(node));
    if (node.kind === "array") {
      if (node.path === "relations" && scope !== WORLD_SCOPE) {
        // relations 条目 = 系统数组元素：CID 必填（行内表单）
        btns.push(
          iconBtn("+", "新增关系条目（CID 必填）", () => {
            cidForm = { path: node.path, cid: "" };
            folded.delete(fk); // 展开以露出表单
            render();
          }),
        );
      } else if (node.canAddElement !== false) {
        btns.push(
          iconBtn("+", "新增元素（按元素结构物化空白，只动实例不动模板）", () =>
            runOp(() => {
              model.addArrayElement(scope, node.path);
              folded.delete(fk);
            }),
          ),
        );
      }
    }
    if (node.kind === "arrayElement" && node.canRemoveElement) {
      const parentPath = node.path.replace(/\[\d+\]$/, "");
      btns.push(
        iconBtn("×", "删除元素（不动模板）", () => runOp(() => model.removeArrayElement(scope, parentPath, Number(node.key)))),
      );
    }
    if (node.canAddMapEntry === true) {
      btns.push(
        iconBtn("+", "新增映射条目（动态键名必填）", () => {
          mapKeyForm = { path: node.path, key: "" };
          folded.delete(fk);
          render();
        }),
      );
    }
    if (node.canRemoveMapEntry === true) {
      const lastDot = node.path.lastIndexOf(".");
      const parentPath = lastDot >= 0 ? node.path.slice(0, lastDot) : "";
      btns.push(
        iconBtn("×", "删除映射条目", () => runOp(() => model.removeMapEntry(scope, parentPath, node.key))),
      );
    }
    if (btns.length > 0) row.appendChild(actionsOf(...btns));
    out.appendChild(row);

    if (folded.has(fk)) return;
    renderTagsEditor(node, out);
    const kids = el("div", "vte-kids");
    if (cidForm !== null && cidForm.path === node.path) kids.appendChild(renderCidForm());
    if (mapKeyForm !== null && mapKeyForm.path === node.path) kids.appendChild(renderMapKeyForm());
    if (isNullInitiative) {
      renderInitiativeNullForm(node, kids);
    } else {
      for (const child of node.children) renderNode(child, kids);
    }
    out.appendChild(kids);
  }

  function renderNode(node, out) {
    switch (node.kind) {
      case "unknown":
        renderReadonlyRow(node, out);
        return;
      case "terminal":
        renderTerminal(node, out);
        return;
      case "container":
      case "array":
      case "arrayElement":
        renderContainerLike(node, out);
        return;
      default:
        renderReadonlyRow({ key: node.key ?? "?", kind: "unknown", display: "未知节点" }, out);
    }
  }

  /** 根节点行：根级隐藏 tags / detags 编辑入口（角色根 / 世界根）。 */
  function renderRootRow(view, out) {
    const node = {
      key: scope === WORLD_SCOPE ? "世界根" : "角色根",
      path: "",
      tags: Array.isArray(view.tags) ? view.tags : [],
      detags: Array.isArray(view.detags) ? view.detags : [],
      tagsMountable: true,
      attachTags: [],
    };
    const row = el("div", "vte-row");
    row.appendChild(chevron("", false));
    row.appendChild(el("span", "vte-key vte-key-dir", node.key));
    row.appendChild(el("span", "vte-badge", "根"));
    row.appendChild(actionsOf(tagsButton(node)));
    out.appendChild(row);
    renderTagsEditor(node, out);
  }

  /** 可折叠区块：箭头 + 标题 + 子级参考线容器。 */
  function renderSection(title, secId, out, renderKids) {
    const sk = `${scope}|${secId}`;
    const head = el("div", "vte-sec-head");
    const ch = el("span", "vte-fold", secFolded.has(sk) ? "▸" : "▾");
    ch.onclick = () => {
      if (secFolded.has(sk)) secFolded.delete(sk);
      else secFolded.add(sk);
      render();
    };
    head.appendChild(ch);
    head.appendChild(el("span", null, title));
    out.appendChild(head);
    if (secFolded.has(sk)) return;
    const kids = el("div", "vte-kids");
    renderKids(kids);
    out.appendChild(kids);
  }

  function render() {
    const treeTop = tree.scrollTop; // 重渲前暂存树区滚动位（节点重建会归零）
    root.textContent = "";
    // 头行：作用域切换 + TAG 名 datalist
    const head = el("div", "vte-head");
    head.appendChild(el("span", "muted", "作用域"));
    const select = el("select", "vte-scope");
    for (const s of model.listScopes()) {
      const opt = el("option", null, s.label);
      opt.value = s.id;
      select.appendChild(opt);
    }
    select.value = scope;
    select.onchange = () => {
      scope = select.value;
      cidForm = null;
      mapKeyForm = null;
      tree.scrollTop = 0; // 换作用域 = 换一棵树，回顶
      render();
    };
    head.appendChild(select);
    const datalist = el("datalist");
    datalist.id = datalistId;
    for (const name of model.getTagNames()) {
      const opt = el("option");
      opt.value = name;
      datalist.appendChild(opt);
    }
    head.appendChild(datalist);
    root.appendChild(head);

    tree.textContent = "";
    const view = model.buildTree(scope);
    renderSection(scope === WORLD_SCOPE ? "世界变量" : "角色变量", "sec-vars", tree, (kids) => {
      renderRootRow(view, kids);
      for (const node of view.children) renderNode(node, kids);
    });
    root.appendChild(tree);
    root.appendChild(errEl);
    tree.scrollTop = treeTop; // 重渲后还原树区滚动位
  }

  render();
  return { root };
}
