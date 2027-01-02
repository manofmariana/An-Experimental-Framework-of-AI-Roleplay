/**
 * 提示词页「占位符目录」主从分栏编辑器 DOM 层（el 注入，import 期零副作用）。
 *
 * 左栏 = 搜索框 + 「新增占位符」按钮 + 占位符列表（名 + description 摘要 + 段数，
 * 选中项高亮），上下滚动并在重渲前后保留滚动位；右栏 = 当前选中占位符的完整编辑区
 * （占位符名 / description / 只读 source 徽标 / 遍历模式 / 顶层排序 / 段列 / 删除占位符）。
 * 切换选中项先 flushEditor 把当前编辑内容写回工作副本，改动永不丢失。
 *
 * source 不设手选控件：保存时由全部路径调用推导（deriveEntrySource——组装类路径
 * 全同一 source 且不混落盘根，违反 = 本地报错不提交；服务端机检同口径）。徽标本体
 * 也按同一推导实时刷新（仅组装源或来源冲突时显示，默认落盘根隐藏）。
 *
 * 段列 = 静态文本（文本域）| 条目（pass/fail 模板 + 分支动态行（记号集 datalist 候选）+
 * 「关闭身份过滤」勾选 +「空值跳过本段」勾选 + separator/merge + 条目级 sortBy）。
 *
 * 模板文本域 = contenteditable + 引用 chip：「引用」钮 → 级联 dropdown（贴钮弹出、逐列
 * 展开、数组列带 [*]/下标/cid 手输行；列外点击 / Esc 关闭）→ 末端选定在光标处插入原子
 * chip（contenteditable=false，文本 = `{路径}` 原文——复制/剪切/粘贴天然携带路径文本，
 * 整体删除、内部不可编辑）。菜单顶层两大类：路径（落盘四根逐级树）/ 程序（组装源 →
 * content/owner 两末端）。加载经 splitPathCalls 把路径调用解析为 chip，保存序列化回
 * `{路径}` 文本。Enter/粘贴/拖放拦截保持 DOM 扁平（文本节点 + chip），粘贴文本中的
 * 路径调用形态自动还原为 chip。
 *
 * 保存 = 整份工作副本 → catalog（空名/重名/零段前端预检）经注入 save 回调（PUT 由调用方
 * 负责），机检 400 原文回显；成功后以服务端规范化目录替换工作副本。工具条按钮与页面
 * 顶栏主保存按钮共用同一入口（返回的 saveNow）。
 */
import { createBadge, createButton, createInput, createSplitter } from "../ui/index.js";
import {
  TRAVERSAL_MODES,
  buildPlaceholderCatalog,
  buildRefMenu,
  buildSortPathMenu,
  deriveEntrySource,
  expandArray,
  expandMap,
  normalizeSortSpec,
  serializeSortSpec,
  splitPathCalls,
} from "./placeholder-path-model.js";

const TRAVERSAL_OPTIONS = [
  [TRAVERSAL_MODES[0], "按条目遍历（默认）"],
  [TRAVERSAL_MODES[1], "按占位符融合遍历"],
];

/** 列表栏宽度偏好（localStorage 键与钳制区间）。 */
const LIST_WIDTH_KEY = "ofair.phListWidth";
const LIST_MIN_WIDTH = 200;
const LIST_MAX_WIDTH = 460;
const LIST_DEFAULT_WIDTH = 260;

export function createPlaceholderEditor({ el, entries, sources, tagNames, varsTemplate, framework, loreBooks, save }) {
  /** 工作副本（列表与编辑区共用；保存成功后被规范化目录整份替换）。 */
  let workEntries = Array.isArray(entries) ? entries : [];
  /** 当前编辑下标（-1 = 未选中 / 目录为空）。 */
  let activeIndex = workEntries.length > 0 ? 0 : -1;
  /** 段读出器（编辑区打开期间有效；删段/删分支从各自闭包剔除）。 */
  let segReaders = [];
  /** 编辑区字段引用（flushEditor 用）。 */
  let editRefs = null;
  /** 引用 chip 落点后刷新 source 徽标（编辑区重渲时重挂，空态置空）。 */
  let refreshSourceBadge = null;

  const root = el("div", "ph-workbench");

  const toolbar = el("div", "ph-toolbar");
  const saveBtn = createButton({
    el,
    label: "保存占位符目录",
    variant: "primary",
    size: "sm",
    onClick: () => {
      void saveNow();
    },
  });
  const status = el("span", "ph-status muted");
  status.setAttribute("role", "status");
  toolbar.append(saveBtn, status);

  const body = el("div", "ph-workbench-body");

  const listPane = el("div", "ph-list-pane");
  const listHead = el("div", "ph-list-head");
  const search = createInput({
    el,
    type: "search",
    placeholder: "搜索占位符…",
    ariaLabel: "搜索占位符",
    onInput: () => renderList(),
  });
  search.classList.add("ph-search");
  const addBtn = createButton({
    el,
    label: "+ 新增占位符",
    variant: "secondary",
    size: "sm",
    onClick: () => addEntry(),
  });
  addBtn.classList.add("ph-add");
  listHead.append(search, addBtn);
  const listScroll = el("div", "ph-list-scroll");
  listPane.append(listHead, listScroll);

  // 左栏宽度经拖动柄调整（偏好持久化；样式侧读 --ph-list-width）
  let listWidth = LIST_DEFAULT_WIDTH;
  root.style.setProperty("--ph-list-width", `${listWidth}px`);
  const splitter = createSplitter({
    el,
    axis: "horizontal",
    direction: 1,
    min: LIST_MIN_WIDTH,
    max: LIST_MAX_WIDTH,
    defaultSize: LIST_DEFAULT_WIDTH,
    storageKey: LIST_WIDTH_KEY,
    ariaLabel: "调整占位符列表宽度",
    getSize: () => listWidth,
    setSize: (size) => {
      listWidth = size ?? LIST_DEFAULT_WIDTH;
      root.style.setProperty("--ph-list-width", `${listWidth}px`);
    },
  });
  splitter.root.classList.add("ph-list-splitter");

  const detailPane = el("div", "ph-detail-pane");
  body.append(listPane, splitter.root, detailPane);
  root.append(toolbar, body);

  if (tagNames.length > 0) {
    const datalist = document.createElement("datalist");
    datalist.id = "ph-tag-candidates";
    for (const name of tagNames) {
      const opt = document.createElement("option");
      opt.value = name;
      datalist.appendChild(opt);
    }
    root.appendChild(datalist);
  }

  // -------------------------------------------------------------------------
  // 引用 chip（模板文本域 = contenteditable；DOM 恒扁平：文本节点 + chip span）
  // -------------------------------------------------------------------------

  const makeChip = (path) => {
    const chip = el("span", "ph-chip", `{${path}}`);
    chip.contentEditable = "false";
    chip.dataset.phPath = path;
    return chip;
  };

  const fillTpl = (tpl, text) => {
    tpl.textContent = "";
    for (const token of splitPathCalls(text)) {
      tpl.appendChild(token.type === "path" ? makeChip(token.value) : document.createTextNode(token.value));
    }
  };

  /** DOM → 模板文本（chip → `{路径}`；防御性处理 BR/嵌套块为换行）。 */
  const serializeTpl = (node) => {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out += child.data;
      } else if (child.nodeType === 1) {
        if (child.dataset && child.dataset.phPath !== undefined) out += `{${child.dataset.phPath}}`;
        else if (child.tagName === "BR") out += "\n";
        else out += serializeTpl(child);
      }
    }
    return out;
  };

  const placeCaretAfter = (node) => {
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  /** 在光标处插入 token 序列（粘贴/Enter 共用；路径 token 成 chip）。 */
  const insertTokens = (tpl, text) => {
    const tokens = splitPathCalls(text);
    if (tokens.length === 0) return;
    const sel = window.getSelection();
    let range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (range === null || !tpl.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(tpl);
      range.collapse(false);
    }
    range.deleteContents();
    for (const token of tokens) {
      const node = token.type === "path" ? makeChip(token.value) : document.createTextNode(token.value);
      range.insertNode(node);
      range.setStartAfter(node);
    }
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    if (refreshSourceBadge !== null) refreshSourceBadge();
  };

  /** 在记忆的光标处插入引用 chip（chip 后保证有文本节点收容光标）。 */
  const insertPathAt = (tpl, savedRange, path) => {
    const chip = makeChip(path);
    tpl.focus();
    if (savedRange !== null && tpl.contains(savedRange.commonAncestorContainer)) {
      savedRange.deleteContents();
      savedRange.insertNode(chip);
    } else {
      tpl.appendChild(chip);
    }
    if (chip.nextSibling === null) tpl.appendChild(document.createTextNode(""));
    placeCaretAfter(chip);
    if (refreshSourceBadge !== null) refreshSourceBadge();
  };

  /** 模板字段：「引用」钮 + contenteditable 文本域；get() 出序列化模板文本。 */
  const tplField = (value) => {
    const wrap = el("div", "ph-tpl-wrap");
    const bar = el("div", "ph-tpl-bar");
    const refBtn = el("button", "act ph-ref", "引用");
    refBtn.type = "button";
    const tpl = el("div", "ph-tpl");
    tpl.contentEditable = "true";
    tpl.spellcheck = false;
    fillTpl(tpl, value);

    let savedRange = null;
    const capture = () => {
      const sel = window.getSelection();
      if (sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        if (tpl.contains(range.commonAncestorContainer)) savedRange = range.cloneRange();
      }
    };
    tpl.addEventListener("keyup", capture);
    tpl.addEventListener("mouseup", capture);
    tpl.addEventListener("keydown", (e) => {
      if (e?.isComposing || e?.keyCode === 229) return;
      if (e?.key === "Enter") {
        e.preventDefault();
        insertTokens(tpl, "\n");
      }
    });
    tpl.addEventListener("paste", (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (text !== "") insertTokens(tpl, text);
    });
    tpl.addEventListener("drop", (e) => {
      e.preventDefault();
      const text = e.dataTransfer?.getData("text/plain") ?? "";
      if (text !== "") insertTokens(tpl, text);
    });
    // mousedown 抢先 preventDefault：保住文本域内的光标选区供 chip 落点
    refBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      capture();
    });
    refBtn.addEventListener("click", () => {
      openRefMenu(refBtn, (path) => insertPathAt(tpl, savedRange, path));
    });
    bar.appendChild(refBtn);
    wrap.append(bar, tpl);
    return { element: wrap, get: () => serializeTpl(tpl) };
  };

  // -------------------------------------------------------------------------
  // 级联 dropdown（单例；贴「引用」钮弹出，逐列展开，列外点击 / Esc 关闭）
  // -------------------------------------------------------------------------

  let closeCurrent = null;
  const closeRefMenu = () => {
    if (closeCurrent !== null) {
      closeCurrent();
      closeCurrent = null;
    }
  };

  const openRefMenu = (anchor, onPick, rootItems) => {
    closeRefMenu();
    const menu = el("div", "ph-menu");
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${Math.max(0, Math.min(rect.left, window.innerWidth - 760))}px`;

    const trimTo = (depth) => {
      while (menu.children.length > depth) menu.lastElementChild.remove();
    };
    const markActive = (btn) => {
      for (const b of btn.parentElement.querySelectorAll(".ph-menu-item.active")) b.classList.remove("active");
      btn.classList.add("active");
    };
    const itemButton = (item, depth) => {
      if (item.kind === "endpoint") {
        const b = el("button", "ph-menu-item ph-menu-leaf", item.label);
        b.type = "button";
        b.title = rootItems !== undefined ? item.path : `{${item.path}}`;
        b.onclick = () => {
          onPick(item.path);
          closeRefMenu();
        };
        return b;
      }
      const b = el("button", "ph-menu-item", `${item.label} ▸`);
      b.type = "button";
      b.onclick = () => {
        markActive(b);
        if (item.kind === "branch") renderColumn(item.children, depth + 1);
        else if (item.kind === "map") {
          // 封闭键表：预设键与 `[*]` 已由 buildRefMenu 填在 children，按常规下级列展开；
          // 开放动态键：列顶给手输键名轴（同数组轴风格），`[*]` 遍历项照常可点
          if (Array.isArray(item.keys)) renderColumn(item.children, depth + 1);
          else renderMapColumn(item, depth + 1, "*");
        } else renderArrayColumn(item, depth + 1, "*");
      };
      return b;
    };
    const renderColumn = (items, depth) => {
      trimTo(depth);
      const col = el("div", "ph-menu-col");
      if (items.length === 0) col.appendChild(el("div", "ph-menu-hint", "（无子级）"));
      for (const item of items) col.appendChild(itemButton(item, depth));
      menu.appendChild(col);
    };
    const renderArrayColumn = (node, depth, seg) => {
      trimTo(depth);
      const col = el("div", "ph-menu-col");
      const form = el("div", "ph-menu-axis");
      const input = document.createElement("input");
      input.type = "text";
      input.value = seg;
      input.placeholder = node.axis === "cid" ? "* 或 cid（如 C1001）" : "* 或下标（如 0）";
      const ok = el("button", "act", "确定");
      ok.type = "button";
      const apply = () => {
        const v = input.value.trim();
        const valid = v === "*" || (node.axis === "cid" ? /^C\d+$/.test(v) : /^\d+$/.test(v));
        if (!valid) {
          input.classList.add("ph-axis-bad");
          return;
        }
        renderArrayColumn(node, depth, v);
      };
      ok.onclick = apply;
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault();
          apply();
        }
      };
      form.append(input, ok);
      col.appendChild(form);
      const children = expandArray(node, seg);
      if (children.length === 0) col.appendChild(el("div", "ph-menu-hint", "（无子级）"));
      for (const child of children) col.appendChild(itemButton(child, depth));
      menu.appendChild(col);
    };
    // 键值映射列：手输动态键名轴（同数组轴风格），`[*]` 遍历项照常可点
    const renderMapColumn = (node, depth, seg) => {
      trimTo(depth);
      const col = el("div", "ph-menu-col");
      const form = el("div", "ph-menu-axis");
      const input = document.createElement("input");
      input.type = "text";
      input.value = seg;
      input.placeholder = node.elementKind === "array" ? "* 或书本 ID（如 default）" : "* 或键名（如 HP）";
      const ok = el("button", "act", "确定");
      ok.type = "button";
      const apply = () => {
        const v = input.value.trim();
        const valid =
          v === "*" ||
          (node.elementKind === "array"
            ? /^[A-Za-z0-9_-]+$/.test(v)
            : v !== "" && !v.includes(".") && !v.includes("[") && !v.includes("]") && !/\s/.test(v));
        if (!valid) {
          input.classList.add("ph-axis-bad");
          return;
        }
        renderMapColumn(node, depth, v);
      };
      ok.onclick = apply;
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e?.isComposing || e?.keyCode === 229) return;
        if (e?.key === "Enter") {
          e.preventDefault();
          apply();
        }
      };
      form.append(input, ok);
      col.appendChild(form);
      const children = expandMap(node, seg);
      if (children.length === 0) col.appendChild(el("div", "ph-menu-hint", "（无子级）"));
      for (const child of children) col.appendChild(itemButton(child, depth));
      // 开放字典的 `[*]` / 已知键分支照常可点（`*` 轴已展开时跳过重复的 `[*]` 分支）
      for (const child of node.children ?? []) {
        if (seg === "*" && child.kind === "branch" && child.label === "[*]") continue;
        col.appendChild(itemButton(child, depth));
      }
      menu.appendChild(col);
    };

    renderColumn(rootItems ?? buildRefMenu(varsTemplate, sources, framework, loreBooks), 0);

    const onDocDown = (e) => {
      if (!menu.contains(e.target)) closeRefMenu();
    };
    const onKey = (e) => {
      if (e.key === "Escape") closeRefMenu();
    };
    document.addEventListener("mousedown", onDocDown, true);
    document.addEventListener("keydown", onKey, true);
    closeCurrent = () => {
      document.removeEventListener("mousedown", onDocDown, true);
      document.removeEventListener("keydown", onKey, true);
      menu.remove();
    };
  };

  // -------------------------------------------------------------------------
  // 编辑区（段/分支/条目读出器闭包登记；删块即摘读出器）
  // -------------------------------------------------------------------------

  /** 分支行动态行：tokens / unmatched 记号集输入（各自带空集勾选，datalist 候选）+ 模板字段 + 删除钮。 */
  const branchRow = (branch, register) => {
    const row = el("div", "ph-branch");
    const conds = el("div", "ph-branch-conds");
    const tokensGroup = el("div", "ph-branch-cond");
    tokensGroup.appendChild(el("span", "ph-branch-label", "已匹配"));
    const tokens = document.createElement("input");
    tokens.className = "br-tokens";
    tokens.type = "text";
    tokens.placeholder = "tokens（空格/逗号分隔）";
    tokens.value = (branch?.tokens ?? []).join(" ");
    if (tagNames.length > 0) tokens.setAttribute("list", "ph-tag-candidates");
    const tokensEmptyWrap = el("label", "ph-branch-empty");
    const tokensEmpty = document.createElement("input");
    tokensEmpty.className = "br-tokens-empty";
    tokensEmpty.type = "checkbox";
    tokensEmpty.checked = Array.isArray(branch?.tokens) && branch.tokens.length === 0;
    tokensEmptyWrap.title = "匹配精确空集 tokens: []";
    tokensEmptyWrap.append(tokensEmpty, el("span", null, "空集 []"));
    tokens.addEventListener("input", () => {
      if (tokens.value.trim() !== "") tokensEmpty.checked = false;
    });
    tokensEmpty.addEventListener("change", () => {
      if (tokensEmpty.checked) tokens.value = "";
    });
    tokensGroup.append(tokens, tokensEmptyWrap);

    const unmatchedGroup = el("div", "ph-branch-cond");
    unmatchedGroup.appendChild(el("span", "ph-branch-label", "未匹配"));
    const unmatched = document.createElement("input");
    unmatched.className = "br-unmatched";
    unmatched.type = "text";
    unmatched.placeholder = "unmatched（空格/逗号分隔）";
    unmatched.value = (branch?.unmatched ?? []).join(" ");
    if (tagNames.length > 0) unmatched.setAttribute("list", "ph-tag-candidates");
    const unmatchedEmptyWrap = el("label", "ph-branch-empty");
    const unmatchedEmpty = document.createElement("input");
    unmatchedEmpty.className = "br-unmatched-empty";
    unmatchedEmpty.type = "checkbox";
    unmatchedEmpty.checked = Array.isArray(branch?.unmatched) && branch.unmatched.length === 0;
    unmatchedEmptyWrap.title = "匹配精确空集 unmatched: []";
    unmatchedEmptyWrap.append(unmatchedEmpty, el("span", null, "空集 []"));
    unmatched.addEventListener("input", () => {
      if (unmatched.value.trim() !== "") unmatchedEmpty.checked = false;
    });
    unmatchedEmpty.addEventListener("change", () => {
      if (unmatchedEmpty.checked) unmatched.value = "";
    });
    unmatchedGroup.append(unmatched, unmatchedEmptyWrap);

    const btpl = tplField(branch?.template ?? "");
    const del = el("button", "act danger ph-branch-del", "×");
    del.title = "删除分支";
    del.type = "button";
    const reader = {
      read: () => {
        const tokenList = tokens.value.split(/[\s,，、]+/).filter(Boolean);
        const unmatchedList = unmatched.value.split(/[\s,，、]+/).filter(Boolean);
        const out = { template: btpl.get() };
        if (tokenList.length > 0) out.tokens = tokenList;
        else if (tokensEmpty.checked) out.tokens = [];
        if (unmatchedList.length > 0) out.unmatched = unmatchedList;
        else if (unmatchedEmpty.checked) out.unmatched = [];
        return out;
      },
    };
    del.onclick = () => {
      register(null, reader);
      row.remove();
    };
    register(reader, null);
    conds.append(tokensGroup, unmatchedGroup, del);
    row.append(conds, btpl.element);
    return row;
  };

  /** 条目一侧（pass/fail）：模板字段 + 分支行动态区。 */
  const sideBlock = (label, side) => {
    const wrap = el("div", "ph-side");
    wrap.appendChild(el("div", "muted", label));
    const tpl = tplField(side?.template ?? "");
    wrap.appendChild(tpl.element);
    const rows = el("div", "ph-branches");
    let branchReaders = [];
    const register = (reader, remove) => {
      if (remove !== null) branchReaders = branchReaders.filter((r) => r !== remove);
      if (reader !== null) branchReaders.push(reader);
    };
    for (const branch of side?.branches ?? []) rows.appendChild(branchRow(branch, register));
    const add = el("button", "act", "+ 分支");
    add.type = "button";
    add.onclick = () => rows.appendChild(branchRow(null, register));
    wrap.append(rows, add);
    return {
      element: wrap,
      read: () => ({
        template: tpl.get(),
        // 全空行（无 tokens/unmatched 约束且无模板）= 未使用
        branches: branchReaders
          .map((r) => r.read())
          .filter((b) => b.tokens !== undefined || b.unmatched !== undefined || b.template !== ""),
      }),
    };
  };

  /** 排序键区块（顶层融合模式与条目段共用）：多行构成同轴次级排序。 */
  const sortByBlock = (initialSpec) => {
    const wrap = el("div", "ph-sort-block");
    const head = el("div", "module-head ph-sort-head");
    head.appendChild(el("span", "muted", "排序（sortBy，可选；多行 = 同轴次级排序）"));
    const addBtn = el("button", "act", "+ 添加排序键");
    addBtn.type = "button";
    head.appendChild(addBtn);

    const hint = el("div", "ph-sort-hint muted");
    hint.hidden = true;

    const rows = el("div", "ph-sort-rows");
    let rowReaders = [];

    const addRow = (rowSpec) => {
      const row = el("div", "ph-sort-row");
      const pathIn = document.createElement("input");
      pathIn.className = "ph-sort-path";
      pathIn.type = "text";
      pathIn.placeholder = "如 characters[*].items[*].count 或 lores[*][*].order";
      pathIn.value = rowSpec?.path ?? "";

      const pickBtn = el("button", "act ph-sort-pick", "选路");
      pickBtn.type = "button";
      pickBtn.onclick = () => {
        openRefMenu(
          pickBtn,
          (path) => {
            pathIn.value = path;
          },
          buildSortPathMenu(varsTemplate, framework, loreBooks),
        );
      };

      const typeSel = document.createElement("select");
      typeSel.className = "ph-sort-type";
      for (const [value, label] of [
        ["", "自动"],
        ["number", "数值"],
        ["string", "字符串"],
      ]) {
        const opt = el("option", null, label);
        opt.value = value;
        if ((rowSpec?.type ?? "") === value) opt.selected = true;
        typeSel.appendChild(opt);
      }

      const dirSel = document.createElement("select");
      dirSel.className = "ph-sort-dir";
      for (const [value, label] of [
        ["asc", "升序"],
        ["desc", "降序"],
      ]) {
        const opt = el("option", null, label);
        opt.value = value;
        if ((rowSpec?.dir ?? "asc") === value) opt.selected = true;
        dirSel.appendChild(opt);
      }

      const delBtn = el("button", "act danger", "×");
      delBtn.type = "button";
      delBtn.title = "删除排序键";

      const reader = {
        read: () => ({
          path: pathIn.value,
          type: typeSel.value,
          dir: dirSel.value,
        }),
        setDisabled: (disabled) => {
          pathIn.disabled = disabled;
          pickBtn.disabled = disabled;
          typeSel.disabled = disabled;
          dirSel.disabled = disabled;
        },
      };
      delBtn.onclick = () => {
        rowReaders = rowReaders.filter((r) => r !== reader);
        row.remove();
      };
      rowReaders.push(reader);
      row.append(pathIn, pickBtn, typeSel, dirSel, delBtn);
      rows.appendChild(row);
    };

    for (const rowSpec of normalizeSortSpec(initialSpec)) addRow(rowSpec);
    addBtn.onclick = () => addRow(null);
    wrap.append(head, hint, rows);

    return {
      element: wrap,
      read: () => serializeSortSpec(rowReaders.map((r) => r.read())),
      setAssembledSource: (source) => {
        const disabled = source !== undefined;
        addBtn.disabled = disabled;
        hint.hidden = !disabled;
        hint.textContent = disabled
          ? `程序组装源（${source}）不支持 sortBy，保存时将自动忽略。`
          : "";
        for (const r of rowReaders) r.setDisabled(disabled);
      },
    };
  };

  /** 段编辑块（静态文本 = 文本域；条目 = pass/fail 两侧 + 身份过滤 + 空值跳过 + separator/merge + sortBy）。 */
  const segmentBlock = (seg) => {
    const isStatic = seg.kind === "static";
    const block = el("div", isStatic ? "ph-seg ph-seg-static" : "ph-seg ph-seg-entry");
    const head = el("div", "module-head ph-seg-head");
    head.appendChild(el("span", "muted", isStatic ? "静态文本" : "条目"));
    const del = el("button", "act danger", "删除");
    del.type = "button";
    head.appendChild(del);
    block.appendChild(head);

    if (isStatic) {
      const ta = el("textarea", "seg-text");
      ta.rows = 3;
      ta.value = seg.text ?? "";
      block.appendChild(ta);
      const reader = { read: () => ({ kind: "static", text: ta.value }) };
      del.onclick = () => {
        segReaders = segReaders.filter((r) => r !== reader);
        block.remove();
        if (refreshSourceBadge !== null) refreshSourceBadge();
      };
      segReaders.push(reader);
      return block;
    }

    const passSide = sideBlock("放行模板（pass）", seg.pass);
    const failSide = sideBlock("不放行模板（fail，缺省 = 空）", seg.fail);
    block.append(passSide.element, failSide.element);
    const identityWrap = el("label", "ph-identity");
    const identityBox = document.createElement("input");
    identityBox.type = "checkbox";
    identityBox.checked = seg.identity === false;
    identityWrap.append(identityBox, document.createTextNode("关闭身份过滤（直接输出 @CID/cid 原文）"));
    block.appendChild(identityWrap);
    const skipEmptyWrap = el("label", "ph-identity ph-skip-empty");
    const skipEmptyBox = document.createElement("input");
    skipEmptyBox.type = "checkbox";
    skipEmptyBox.checked = seg.skipIfEmpty === true;
    skipEmptyWrap.append(skipEmptyBox, document.createTextNode("空值跳过本段（有路径放行值为空时不输出）"));
    block.appendChild(skipEmptyWrap);

    const diskOptsWrap = el("div", "ph-disk-opts");
    const makeDiskOpt = (cls, checked, text) => {
      const wrap = el("label", `ph-identity ph-disk-opt ${cls}-wrap`);
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = cls;
      box.checked = checked;
      wrap.append(box, document.createTextNode(text));
      diskOptsWrap.appendChild(wrap);
      return box;
    };
    const activeOnlyBox = makeDiskOpt(
      "ph-active-only",
      seg.activeOnly !== false,
      "仅激活条目（activeOnly：隐藏 active_when 为假的休眠条目）",
    );
    const expandRefBox = makeDiskOpt(
      "ph-expand-ref",
      seg.expandRef !== false,
      "展开引用（expandRef：展开 ref 超链接覆盖字段）",
    );
    const dedupeRefBox = makeDiskOpt(
      "ph-dedupe-ref",
      seg.dedupeRef === true,
      "引用去重（dedupeRef：同占位符多实例引用同一 ref 源时去重折叠定义体）",
    );
    block.appendChild(diskOptsWrap);

    const sep = document.createElement("input");
    sep.className = "seg-sep";
    sep.type = "text";
    sep.placeholder = "separator（缺省 \\n）";
    sep.value = seg.separator ?? "";
    const merge = document.createElement("input");
    merge.className = "seg-merge";
    merge.type = "text";
    merge.placeholder = "merge（缺省 = separator）";
    merge.value = seg.merge ?? "";
    const tail = el("div", "module-head ph-seg-tail");
    tail.append(sep, merge);
    block.appendChild(tail);

    const sortBlock = sortByBlock(seg.sortBy);
    block.appendChild(sortBlock.element);

    let isAssembled = false;
    const reader = {
      read: () => {
        const pass = passSide.read();
        const fail = failSide.read();
        const out = { kind: "entry", pass: { template: pass.template } };
        if (pass.branches.length > 0) out.pass.branches = pass.branches;
        if (fail.template !== "" || fail.branches.length > 0) {
          out.fail = { template: fail.template };
          if (fail.branches.length > 0) out.fail.branches = fail.branches;
        }
        if (identityBox.checked) out.identity = false;
        if (skipEmptyBox.checked) out.skipIfEmpty = true;
        if (!isAssembled) {
          if (!activeOnlyBox.checked) out.activeOnly = false;
          if (!expandRefBox.checked) out.expandRef = false;
          if (dedupeRefBox.checked) out.dedupeRef = true;
        }
        if (sep.value !== "") out.separator = sep.value;
        if (merge.value !== "") out.merge = merge.value;
        const sortBy = sortBlock.read();
        if (sortBy !== undefined) out.sortBy = sortBy;
        return out;
      },
      setTraversalMode: (mode) => {
        sortBlock.element.hidden = mode === "per-placeholder";
      },
      setAssembledSource: (source) => {
        isAssembled = source !== undefined;
        diskOptsWrap.hidden = isAssembled;
        activeOnlyBox.disabled = isAssembled;
        expandRefBox.disabled = isAssembled;
        dedupeRefBox.disabled = isAssembled;
        sortBlock.setAssembledSource(source);
      },
    };
    del.onclick = () => {
      segReaders = segReaders.filter((r) => r !== reader);
      block.remove();
      if (refreshSourceBadge !== null) refreshSourceBadge();
    };
    segReaders.push(reader);
    return block;
  };

  /** 编辑区 DOM → 工作副本当前条目。 */
  const flushEditor = () => {
    if (activeIndex < 0 || editRefs === null) return;
    const entry = workEntries[activeIndex];
    if (entry === undefined || entry === null) return;
    entry.key = editRefs.keyIn.value.trim();
    entry.description = editRefs.desc.value;
    if (editRefs.traversalSel.value === "per-placeholder") entry.traversal = "per-placeholder";
    else delete entry.traversal;
    const topSortBy = editRefs.topSort.read();
    if (topSortBy !== undefined) entry.sortBy = topSortBy;
    else delete entry.sortBy;
    entry.segments = segReaders.map((r) => r.read());
  };

  // -------------------------------------------------------------------------
  // 左栏列表（搜索 + 新增 + 选中；滚动位保留）
  // -------------------------------------------------------------------------

  const summaryOf = (text) => {
    const first = (text ?? "").split("\n")[0].trim();
    if (first === "") return "（无 description）";
    return first.length > 60 ? `${first.slice(0, 60)}…` : first;
  };

  const uniqueName = () => {
    const taken = new Set(workEntries.map((e) => e.key));
    if (!taken.has("new_placeholder")) return "new_placeholder";
    let i = 2;
    while (taken.has(`new_placeholder_${i}`)) i++;
    return `new_placeholder_${i}`;
  };

  const matchesQuery = (entry, query) =>
    String(entry.key ?? "").toLowerCase().includes(query) ||
    String(entry.description ?? "").toLowerCase().includes(query);

  const renderList = () => {
    const scrollTop = listScroll.scrollTop;
    const query = search.value.trim().toLowerCase();
    listScroll.textContent = "";
    const visible = [];
    workEntries.forEach((entry, index) => {
      if (query !== "" && !matchesQuery(entry, query)) return;
      visible.push(index);
    });
    if (visible.length === 0) {
      const hint = workEntries.length === 0 ? "（目录为空，点上方新增）" : "（没有匹配的占位符）";
      listScroll.appendChild(el("div", "ph-list-empty muted", hint));
    }
    for (const index of visible) {
      const entry = workEntries[index];
      const item = el("button", index === activeIndex ? "ph-list-item is-active" : "ph-list-item");
      item.type = "button";
      item.title = entry.description ?? "";
      item.dataset.index = String(index);
      const top = el("div", "ph-list-row");
      top.append(el("code", "ph-list-key", `{{${entry.key}}}`));
      top.appendChild(el("span", "ph-list-meta", `${(entry.segments ?? []).length} 段`));
      item.append(top, el("div", "ph-list-desc", summaryOf(entry.description)));
      item.onclick = () => selectEntry(index);
      listScroll.appendChild(item);
    }
    listScroll.scrollTop = scrollTop;
  };

  /** 切换选中项：先把当前编辑内容写回工作副本，再重渲列表与右栏（永不丢改动）。 */
  const selectEntry = (index) => {
    if (index === activeIndex && editRefs !== null) return;
    flushEditor();
    activeIndex = index;
    renderList();
    renderDetail();
  };

  const addEntry = () => {
    flushEditor();
    workEntries.push({ key: uniqueName(), description: "", segments: [{ kind: "static", text: "" }] });
    activeIndex = workEntries.length - 1;
    renderList();
    renderDetail();
    listScroll.scrollTop = listScroll.scrollHeight;
  };

  const deleteEntry = () => {
    if (activeIndex < 0) return;
    workEntries.splice(activeIndex, 1);
    editRefs = null;
    segReaders = [];
    refreshSourceBadge = null;
    if (activeIndex >= workEntries.length) activeIndex = workEntries.length - 1;
    renderList();
    renderDetail();
  };

  // -------------------------------------------------------------------------
  // 右栏编辑区（占位符名 / description / source 徽标 / 段列 / 删除）
  // -------------------------------------------------------------------------

  const renderDetail = () => {
    closeRefMenu();
    detailPane.textContent = "";
    refreshSourceBadge = null;
    segReaders = [];
    editRefs = null;
    if (activeIndex < 0 || activeIndex >= workEntries.length) {
      detailPane.appendChild(el("div", "ph-empty muted", "选择左侧占位符，或点「+ 新增占位符」创建一条。"));
      return;
    }
    const entry = workEntries[activeIndex];
    const detail = el("div", "ph-detail");

    const head = el("div", "module-head ph-detail-head");
    const keyIn = document.createElement("input");
    keyIn.className = "ph-key";
    keyIn.type = "text";
    keyIn.placeholder = "占位符名（\\w+）";
    keyIn.value = entry.key;
    keyIn.oninput = () => {
      const label = listScroll.querySelector(".ph-list-item.is-active .ph-list-key");
      if (label !== null) label.textContent = `{{${keyIn.value.trim()}}}`;
    };
    const sourceBadge = createBadge({ el, text: "", tone: "neutral" });
    sourceBadge.root.classList.add("ph-source-badge");
    sourceBadge.root.hidden = true;
    const del = createButton({
      el,
      label: "删除占位符",
      variant: "danger",
      size: "sm",
      onClick: () => deleteEntry(),
    });
    del.classList.add("ph-delete");
    head.append(keyIn, sourceBadge.root, del);

    const desc = el("textarea", "ph-desc");
    desc.rows = 2;
    desc.placeholder = "description（占位符说明）";
    desc.value = entry.description ?? "";

    const traversalBar = el("div", "module-head ph-traversal-bar");
    traversalBar.appendChild(el("span", "muted", "遍历模式"));
    const traversalSel = document.createElement("select");
    traversalSel.className = "ph-traversal";
    const initialMode = entry.traversal === "per-placeholder" ? "per-placeholder" : "per-entry";
    for (const [value, label] of TRAVERSAL_OPTIONS) {
      const opt = el("option", null, label);
      opt.value = value;
      if (initialMode === value) opt.selected = true;
      traversalSel.appendChild(opt);
    }
    traversalBar.appendChild(traversalSel);

    const topSort = sortByBlock(entry.sortBy);

    editRefs = { keyIn, desc, traversalSel, topSort };

    const segs = el("div", "ph-segs");
    for (const seg of entry.segments ?? []) segs.appendChild(segmentBlock(seg));

    const syncTraversalUI = () => {
      const mode = traversalSel.value;
      topSort.element.hidden = mode !== "per-placeholder";
      for (const r of segReaders) r.setTraversalMode?.(mode);
    };

    // source 只读徽标 = 当前段列全部路径调用的推导结果（组装源 = 强调；混用 = 冲突色）
    const refreshSource = () => {
      let derived;
      try {
        derived = deriveEntrySource(segReaders.map((r) => r.read()), sources);
        if (derived !== undefined) {
          sourceBadge.set({ text: `[${derived}]`, tone: "accent" });
          sourceBadge.root.hidden = false;
        } else {
          sourceBadge.set({ text: "", tone: "neutral" });
          sourceBadge.root.hidden = true;
        }
      } catch {
        sourceBadge.set({ text: "[来源冲突]", tone: "danger" });
        sourceBadge.root.hidden = false;
      }
      topSort.setAssembledSource(derived);
      for (const r of segReaders) r.setAssembledSource?.(derived);
    };
    refreshSourceBadge = refreshSource;

    traversalSel.onchange = () => {
      syncTraversalUI();
    };

    const addEntryBtn = el("button", "act", "+ 条目");
    addEntryBtn.type = "button";
    addEntryBtn.onclick = () => {
      segs.appendChild(segmentBlock({ kind: "entry", pass: { template: "" } }));
      syncTraversalUI();
      refreshSource();
    };
    const addStaticBtn = el("button", "act", "+ 静态文本");
    addStaticBtn.type = "button";
    addStaticBtn.onclick = () => segs.appendChild(segmentBlock({ kind: "static", text: "" }));
    const addRow = el("div", "module-actions ph-seg-actions");
    addRow.append(addEntryBtn, addStaticBtn);

    detail.addEventListener("input", refreshSource);
    detail.addEventListener("focusout", refreshSource);

    detail.append(head, desc, traversalBar, topSort.element, segs, addRow);
    detailPane.appendChild(detail);
    syncTraversalUI();
    refreshSource();
  };

  // -------------------------------------------------------------------------
  // 保存（整份工作副本 → catalog；前端预检空名/重名/零段，机检 400 原文回显）
  // -------------------------------------------------------------------------

  const buildCatalog = () => buildPlaceholderCatalog(workEntries, sources);

  /** 保存入口（工具条按钮与页面顶栏主保存按钮共用）。 */
  const saveNow = async () => {
    status.textContent = "";
    status.className = "ph-status muted";
    flushEditor();
    let catalog;
    try {
      catalog = buildCatalog();
    } catch (err) {
      status.className = "ph-status line-error";
      status.textContent = err.message;
      return;
    }
    saveBtn.disabled = true;
    try {
      const result = await save(catalog);
      if (Array.isArray(result?.entries)) workEntries = result.entries;
      if (activeIndex >= workEntries.length) activeIndex = workEntries.length - 1;
      // 只重渲左栏（服务端规范化结果可见），右栏保持原样以不丢焦点与滚动位
      renderList();
      status.className = "ph-status muted";
      status.textContent = result?.note ?? "已保存";
    } catch (err) {
      status.className = "ph-status line-error";
      status.textContent = `保存失败：${err.message}`;
    } finally {
      saveBtn.disabled = false;
    }
  };

  return {
    mount(parent) {
      parent.appendChild(root);
      renderList();
      renderDetail();
    },
    saveNow,
  };
}
