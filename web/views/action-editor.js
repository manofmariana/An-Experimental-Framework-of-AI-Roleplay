/**
 * 配置页「动作」区 DOM 层（el/api 注入，import 期零副作用）。
 *
 * 列表 + 单表单编辑：列表显示 actionId/name/description（编辑/删除），表单编辑
 * actionId（键）/name/description/target（single/group）/notice/formulas（每行一条）/
 * inputs（name + path + 路径选择钮）/effects（path + 路径选择钮 + op 下拉 + expr）。
 * 动作目录（id/name/description 与可见性 TAG）在世界变量 world.actions 维护，本编辑器
 * 只编辑机械定义（actions.json）。
 * 保存 = 整份 PUT /api/actions（请求体由 action-editor-model.buildActionsPayload 构造，
 * 空行过滤/半填行报错等结构性预检在前端；公式闭包与路径口径以服务端 400 原文为准）；
 * 成功后重取列表并显示服务端 note（有会话「已保存」/ 无会话「新会话生效」）。
 *
 * 路径树：有活跃会话取 GET /api/session/state/sys 的 varsTemplate；无会话取
 * GET /api/world/vars-template?set=（世界包选择器由配置页持有，getWorldSetId 注入）。
 * 取不到则路径选择钮禁用并提示手输。路径选择器 = action-path-picker（级联 dropdown）。
 */
import {
  ACTION_EFFECT_OPS,
  ACTION_TARGET_OPTIONS,
  buildActionsPayload,
  normalizeActionFields,
} from "./action-editor-model.js";
import { actionPathSegments, buildActionPathMenu } from "./action-path-menu.js";
import { createActionPathPicker } from "./action-path-picker.js";

/**
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(path: string, method?: string, body?: unknown) => Promise<any>} deps.api
 * @param {() => string} deps.getWorldSetId 世界包选择器当前值（包基线模式用）
 */
export function createActionEditor({ el, api, getWorldSetId }) {
  /** 动作编辑工作副本：actionId → 表单行状态。 */
  let work = {};
  /** 当前编辑的 actionId（null = 列表态）。 */
  let currentId = null;
  /** 路径选择树（模板取数失败 = null → 选择钮禁用）。 */
  let menu = null;
  /** 模板/模式提示。 */
  let mode = "pack";
  /** 当前表单编辑值的读出器（列表态 = null；保存时先 flush 再构造整份载荷）。 */
  let formSnapshot = null;

  const root = el("div", "action-editor");
  const toolbar = el("div", "module-actions");
  const reloadBtn = el("button", "act", "重载");
  reloadBtn.type = "button";
  const addBtn = el("button", "act", "+ 新建动作");
  addBtn.type = "button";
  const saveBtn = el("button", "act", "保存动作表");
  saveBtn.type = "button";
  const status = el("span", "muted");
  toolbar.append(reloadBtn, addBtn, saveBtn, status);
  const modeLine = el("div", "muted");
  const listEl = el("div", "action-list");
  const formEl = el("div", "action-form");
  root.append(toolbar, modeLine, listEl, formEl);

  const picker = createActionPathPicker({ el, getMenu: () => menu });

  // -------------------------------------------------------------------------
  // 取数（模式判定 + 路径树 + 动作表）
  // -------------------------------------------------------------------------

  const packQuery = () => {
    const setId = typeof getWorldSetId === "function" ? getWorldSetId() : "";
    return setId ? `?set=${encodeURIComponent(setId)}` : "";
  };

  /** 路径树：档内 sys 模板优先；404 NO_ACTIVE_SESSION 回落世界包基线。失败返回 null（手输降级）。 */
  const loadTemplate = async () => {
    try {
      const sys = await api("/api/session/state/sys");
      return { template: sys.varsTemplate, error: "" };
    } catch (err) {
      if (err.code !== "NO_ACTIVE_SESSION") return { template: null, error: err.message };
      try {
        return { template: await api(`/api/world/vars-template${packQuery()}`), error: "" };
      } catch (packErr) {
        return { template: null, error: packErr.message };
      }
    }
  };

  const reload = async (note = "") => {
    status.textContent = "";
    status.className = "muted";
    listEl.textContent = "";
    formEl.textContent = "";
    formSnapshot = null;
    modeLine.textContent = "（载入中…）";
    // 路径树失败不阻断编辑：选择钮降级为手输，模式仍以 GET /api/actions 的应答为准
    const loaded = await loadTemplate();
    menu =
      loaded.template !== null
        ? buildActionPathMenu({
            world: loaded.template?.world,
            character: loaded.template?.character,
            types: loaded.template?.types,
          })
        : null;
    try {
      const data = await api(`/api/actions${packQuery()}`);
      mode = data?.mode === "session" ? "session" : "pack";
      work = {};
      for (const [id, definition] of Object.entries(data?.actions ?? {})) {
        work[id] = normalizeActionFields(definition);
      }
      const hint =
        mode === "session"
          ? "正在编辑当前会话的档内动作表（保存后立即生效）"
          : "正在编辑世界包基线动作表（保存后新会话生效）";
      modeLine.textContent =
        loaded.error === ""
          ? `${hint}；动作目录（id/name/description 与可见性 TAG）在世界变量 world.actions 维护`
          : `${hint}；动作目录在世界变量 world.actions 维护；路径树加载失败（${loaded.error}），路径请手输`;
      if (currentId !== null && !(currentId in work)) currentId = null;
      renderList();
      if (currentId !== null) renderForm(currentId);
      if (note !== "") status.textContent = ` ${note}`;
    } catch (err) {
      modeLine.textContent = "";
      status.className = "line-error";
      status.textContent = ` 载入失败：${err.message}`;
      work = {};
      currentId = null;
      renderList();
    }
  };

  // -------------------------------------------------------------------------
  // 列表态
  // -------------------------------------------------------------------------

  const uniqueId = () => {
    if (!Object.hasOwn(work, "new_action")) return "new_action";
    let i = 2;
    while (Object.hasOwn(work, `new_action_${i}`)) i++;
    return `new_action_${i}`;
  };

  const renderList = () => {
    listEl.textContent = "";
    const ids = Object.keys(work);
    if (ids.length === 0) {
      listEl.appendChild(el("div", "muted", "（还没有动作，点击「+ 新建动作」开始）"));
      return;
    }
    for (const id of ids) {
      const row = el("div", "config-row action-row");
      const fields = work[id];
      row.appendChild(el("code", null, id));
      row.appendChild(el("span", null, fields.name || "（未命名）"));
      row.appendChild(el("span", "muted", fields.description || "（无描述）"));
      const edit = el("button", "act", "编辑");
      edit.onclick = () => renderForm(id);
      const del = el("button", "act danger", "删除");
      del.onclick = () => {
        if (!confirm(`确定删除动作「${id}」？保存后生效。`)) return;
        delete work[id];
        if (currentId === id) {
          currentId = null;
          formSnapshot = null;
          formEl.textContent = "";
        }
        renderList();
      };
      row.append(edit, del);
      listEl.appendChild(row);
    }
  };

  // -------------------------------------------------------------------------
  // 编辑表单
  // -------------------------------------------------------------------------

  /** 路径输入 + 选择钮 + 手输语法提示（一行）。 */
  const pathField = (value, placeholder) => {
    const wrap = el("span", "action-path-field");
    const input = document.createElement("input");
    input.type = "text";
    input.value = value ?? "";
    input.placeholder = placeholder;
    const pick = el("button", "act", "选择路径");
    pick.type = "button";
    const hint = el("span", "muted action-path-hint");
    input.onchange = () => {
      hint.textContent = "";
      if (input.value.trim() === "") return;
      try {
        if (actionPathSegments(input.value).includes("*")) {
          hint.textContent = "（不支持 [*]，请用具体数字下标）";
        }
      } catch (err) {
        hint.textContent = `（${err.message}）`;
      }
    };
    pick.onclick = () => {
      picker.open(pick, (path) => {
        input.value = path;
        hint.textContent = "";
      });
    };
    if (menu === null) {
      pick.disabled = true;
      pick.title = "路径树不可用：请手输完整路径";
    }
    wrap.append(input, pick, hint);
    return { element: wrap, input };
  };

  /** inputs 行读出器：name + path（+ 路径选择）。 */
  const inputRow = (row) => {
    const element = el("div", "action-row action-subrow");
    const name = document.createElement("input");
    name.type = "text";
    name.placeholder = "name（公式标识符）";
    name.value = row?.name ?? "";
    const path = pathField(row?.path ?? "", "path（如 characters.{actor}.vars.stats.HP.current）");
    const del = el("button", "act danger", "×");
    del.type = "button";
    const reader = {
      element,
      read: () => ({ name: name.value, path: path.input.value }),
      remove: () => element.remove(),
    };
    del.onclick = () => {
      reader.remove();
      registerInput(reader, null);
    };
    element.append(name, path.element, del);
    return reader;
  };

  /** effects 行读出器：path + op + expr。 */
  const effectRow = (row) => {
    const element = el("div", "action-row action-subrow");
    const path = pathField(row?.path ?? "", "path（如 characters.{target}.vars.stats.HP.current）");
    const op = document.createElement("select");
    for (const candidate of ACTION_EFFECT_OPS) {
      const option = el("option", null, candidate);
      option.value = candidate;
      if ((row?.op ?? "=") === candidate) option.selected = true;
      op.appendChild(option);
    }
    const expr = document.createElement("input");
    expr.type = "text";
    expr.placeholder = "expr（留空 = result）";
    expr.value = row?.expr ?? "";
    const del = el("button", "act danger", "×");
    del.type = "button";
    const reader = {
      element,
      read: () => ({ path: path.input.value, op: op.value, expr: expr.value }),
      remove: () => element.remove(),
    };
    del.onclick = () => {
      reader.remove();
      registerEffect(reader, null);
    };
    element.append(path.element, op, expr, del);
    return reader;
  };

  let inputReaders = [];
  let effectReaders = [];
  const registerInput = (reader, remove) => {
    if (remove !== null) inputReaders = inputReaders.filter((item) => item !== reader);
    if (reader !== null) inputReaders.push(reader);
  };
  const registerEffect = (reader, remove) => {
    if (remove !== null) effectReaders = effectReaders.filter((item) => item !== reader);
    if (reader !== null) effectReaders.push(reader);
  };

  const renderForm = (id) => {
    currentId = id;
    formSnapshot = null;
    const fields = work[id];
    if (fields === undefined) {
      formEl.textContent = "";
      return;
    }
    formEl.textContent = "";
    const head = el("div", "module-head");
    head.appendChild(el("span", "muted", `编辑动作：${id}`));
    const back = el("button", "act", "← 返回列表");
    back.type = "button";
    back.onclick = () => {
      currentId = null;
      formSnapshot = null;
      formEl.textContent = "";
    };
    head.appendChild(back);
    formEl.appendChild(head);

    const idInput = document.createElement("input");
    idInput.type = "text";
    idInput.placeholder = "actionId（保存为键）";
    idInput.value = id;
    const idWrap = el("label", "field");
    idWrap.append(el("span", null, "actionId"), idInput);
    formEl.appendChild(idWrap);

    const name = document.createElement("input");
    name.type = "text";
    name.value = fields.name;
    const nameWrap = el("label", "field");
    nameWrap.append(el("span", null, "name"), name);
    const description = document.createElement("input");
    description.type = "text";
    description.value = fields.description;
    const descWrap = el("label", "field");
    descWrap.append(el("span", null, "description"), description);
    formEl.append(nameWrap, descWrap);

    const target = document.createElement("select");
    for (const option of ACTION_TARGET_OPTIONS) {
      const node = el("option", null, option.label);
      node.value = option.value;
      if (fields.target === option.value) node.selected = true;
      target.appendChild(node);
    }
    const targetWrap = el("label", "field");
    targetWrap.append(el("span", null, "target"), target);
    const notice = document.createElement("input");
    notice.type = "text";
    notice.value = fields.notice;
    notice.placeholder = "notice（{actor}/{target} 会替换成名字）";
    const noticeWrap = el("label", "field");
    noticeWrap.append(el("span", null, "notice"), notice);
    formEl.append(targetWrap, noticeWrap);

    const formulas = el("textarea", "action-formulas");
    formulas.rows = 3;
    formulas.placeholder = "formulas（每行一条，如 max(1, 1d6 + atk - def)）";
    formulas.value = fields.formulasText;
    const formulaWrap = el("label", "field");
    formulaWrap.append(el("span", null, "formulas"), formulas);
    formEl.appendChild(formulaWrap);

    // inputs
    const inputsTitle = el("div", "muted", "inputs（name + 路径；数值末端）");
    const inputsBox = el("div", "action-rows");
    inputReaders = [];
    for (const row of fields.inputs) {
      const reader = inputRow(row);
      registerInput(reader, null);
      inputsBox.appendChild(reader.element);
    }
    const addInput = el("button", "act", "+ 输入");
    addInput.type = "button";
    addInput.onclick = () => {
      const reader = inputRow(null);
      registerInput(reader, null);
      inputsBox.appendChild(reader.element);
    };
    formEl.append(inputsTitle, inputsBox, addInput);

    // effects
    const effectsTitle = el("div", "muted", "effects（path + op + expr；expr 留空 = result）");
    const effectsBox = el("div", "action-rows");
    effectReaders = [];
    for (const row of fields.effects) {
      const reader = effectRow(row);
      registerEffect(reader, null);
      effectsBox.appendChild(reader.element);
    }
    const addEffect = el("button", "act", "+ 效果");
    addEffect.type = "button";
    addEffect.onclick = () => {
      const reader = effectRow(null);
      registerEffect(reader, null);
      effectsBox.appendChild(reader.element);
    };
    formEl.append(effectsTitle, effectsBox, addEffect);

    const save = el("button", "act", "保存动作表");
    save.type = "button";
    const formStatus = el("span", "muted");
    save.onclick = () => {
      void saveWork(formStatus);
    };
    const actions = el("div", "module-actions");
    actions.append(save, formStatus);
    formEl.appendChild(actions);
    formSnapshot = () => ({
      id: idInput.value.trim(),
      fields: {
        name: name.value,
        description: description.value,
        target: target.value,
        notice: notice.value,
        formulasText: formulas.value,
        inputs: inputReaders.map((reader) => reader.read()),
        effects: effectReaders.map((reader) => reader.read()),
      },
    });
  };

  // -------------------------------------------------------------------------
  // 保存（整份 PUT；服务端 400 原文回显）：表单保存与工具栏保存共用
  // -------------------------------------------------------------------------

  const saveWork = async (statusEl) => {
    statusEl.textContent = "";
    statusEl.className = "muted";
    const nextWork = { ...work };
    let targetId = currentId;
    // 表单态先 flush：编辑器字段（含 actionId 改名）覆盖工作副本对应项
    if (formSnapshot !== null) {
      const snapshot = formSnapshot();
      targetId = snapshot.id;
      if (snapshot.id !== currentId) delete nextWork[currentId];
      nextWork[snapshot.id] = snapshot.fields;
    }
    let payload;
    try {
      payload = buildActionsPayload(
        Object.entries(nextWork).map(([id, fields]) => ({ id, ...fields })),
      );
    } catch (err) {
      statusEl.className = "line-error";
      statusEl.textContent = ` ${err.message}`;
      return;
    }
    try {
      const data = await api("/api/actions", "PUT", payload);
      work = nextWork;
      currentId = targetId;
      formSnapshot = null;
      await reload(data?.note ?? "已保存");
    } catch (err) {
      statusEl.className = "line-error";
      statusEl.textContent = ` 保存失败：${err.message}`;
    }
  };

  // -------------------------------------------------------------------------
  // 工具栏
  // -------------------------------------------------------------------------

  addBtn.onclick = () => {
    const id = uniqueId();
    work[id] = normalizeActionFields({});
    currentId = id;
    renderList();
    renderForm(id);
  };
  saveBtn.onclick = () => {
    void saveWork(status);
  };
  reloadBtn.onclick = () => {
    void reload();
  };

  return {
    /** 挂载到配置页容器。 */
    mount(parent) {
      parent.appendChild(root);
      void reload();
    },
    /** 世界包选择器变化后重载（包基线模式）。 */
    reload() {
      void reload();
    },
  };
}
