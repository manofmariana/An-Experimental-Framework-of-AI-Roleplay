/**
 * 配置页动作编辑器纯逻辑（零 DOM 零网络，node:test 可直接 import）。
 *
 * 职责：编辑器行状态 ↔ actions.json 定义的互转 + 整份保存载荷构造。
 * - normalizeActionFields：服务端定义 → 表单行状态（formulas 每行一条）；
 * - buildActionDefinition：表单行状态 → 定义（公式按行拆分去空；inputs/effects 过滤全空行；
 *   半填行报错；expr 留空 = 省略，服务端缺省 result）；
 * - buildActionsPayload：动作列表 → PUT 请求体 {actions: {actionId: 定义}}（id 非空/不重复预检）。
 * 具体语义（公式闭包/路径口径）仍以服务端 parseActionsFile 为最终闸，本模块只做结构性预检。
 */

/** 目标形态下拉候选（与 actionsStore 的 ACTION_TARGETS 同集）。 */
export const ACTION_TARGET_OPTIONS = [
  { value: "none", label: "无目标（none）" },
  { value: "character", label: "单个角色（character）" },
  { value: "characters", label: "多个角色（characters）" },
];

/** 效果算子下拉候选（与 actionsStore 的 ACTION_EFFECT_OPS 同集）。 */
export const ACTION_EFFECT_OPS = ["=", "+=", "-="];

const TARGET_SET = new Set(ACTION_TARGET_OPTIONS.map((option) => option.value));
const OP_SET = new Set(ACTION_EFFECT_OPS);

/** 文本裁边（非字符串 = 空串）。 */
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** 服务端定义 → 编辑器行状态（formulas 以换行连接；inputs/effects 逐行）。 */
export function normalizeActionFields(definition) {
  const def = definition !== null && typeof definition === "object" ? definition : {};
  return {
    name: typeof def.name === "string" ? def.name : "",
    description: typeof def.description === "string" ? def.description : "",
    target: TARGET_SET.has(def.target) ? def.target : "none",
    notice: typeof def.notice === "string" ? def.notice : "",
    formulasText: Array.isArray(def.formulas) ? def.formulas.join("\n") : "",
    inputs: Array.isArray(def.inputs)
      ? def.inputs.map((input) => ({
          name: typeof input?.name === "string" ? input.name : "",
          path: typeof input?.path === "string" ? input.path : "",
        }))
      : [],
    effects: Array.isArray(def.effects)
      ? def.effects.map((effect) => ({
          path: typeof effect?.path === "string" ? effect.path : "",
          op: OP_SET.has(effect?.op) ? effect.op : "=",
          expr: typeof effect?.expr === "string" ? effect.expr : "",
        }))
      : [],
  };
}

/** 表单行状态 → 动作定义（结构性预检；语义以服务端为准）。 */
export function buildActionDefinition(fields) {
  const name = text(fields?.name);
  const description = text(fields?.description);
  const notice = text(fields?.notice);
  const target = fields?.target;
  if (name === "") throw new Error("动作 name 不能为空");
  if (description === "") throw new Error(`动作「${name}」的 description 不能为空`);
  if (notice === "") throw new Error(`动作「${name}」的 notice 不能为空`);
  if (!TARGET_SET.has(target)) throw new Error(`动作「${name}」的 target 非法: ${String(target)}`);

  const formulas = String(fields?.formulasText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (formulas.length === 0) throw new Error(`动作「${name}」至少需要一条公式`);

  const inputs = [];
  for (const [index, row] of (Array.isArray(fields?.inputs) ? fields.inputs : []).entries()) {
    const inputName = text(row?.name);
    const inputPath = text(row?.path);
    if (inputName === "" && inputPath === "") continue; // 全空行 = 未使用
    if (inputName === "" || inputPath === "") {
      throw new Error(`动作「${name}」的 inputs[${index}] 必须同时填写 name 与 path`);
    }
    inputs.push({ name: inputName, path: inputPath });
  }

  const effects = [];
  for (const [index, row] of (Array.isArray(fields?.effects) ? fields.effects : []).entries()) {
    const effectPath = text(row?.path);
    const expr = text(row?.expr);
    if (effectPath === "" && expr === "") continue; // 全空行 = 未使用
    if (effectPath === "") throw new Error(`动作「${name}」的 effects[${index}] 缺少 path`);
    const op = row?.op;
    if (!OP_SET.has(op)) throw new Error(`动作「${name}」的 effects[${index}] op 非法: ${String(op)}`);
    effects.push(expr === "" ? { path: effectPath, op } : { path: effectPath, op, expr });
  }

  return { name, description, target, inputs, formulas, effects, notice };
}

/**
 * 保存载荷构造：entries = [{id, ...表单行状态}] → {actions: {id: 定义}}。
 * id 非空、不重复；逐条定义过 buildActionDefinition（失败即抛，调用方不提交）。
 */
export function buildActionsPayload(entries) {
  const actions = {};
  for (const [index, entry] of (Array.isArray(entries) ? entries : []).entries()) {
    const id = text(entry?.id);
    if (id === "") throw new Error(`第 ${index + 1} 个动作的 actionId 不能为空`);
    if (Object.hasOwn(actions, id)) throw new Error(`动作 ID 重复: ${id}`);
    actions[id] = buildActionDefinition(entry);
  }
  return { actions };
}
