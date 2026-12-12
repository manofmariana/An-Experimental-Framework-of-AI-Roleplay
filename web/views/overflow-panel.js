/**
 * 分类数组溢出选择面板（游玩页固定区，与技能升级子对话同构）。
 *
 * 服务端在分类数组满容量且策略要求玩家决策时下发 overflow_choice_request（三种交互
 * 策略），本面板把 existing / incoming 渲染成可读候选，并把玩家决策经 protocol 的
 * overflow_choice 命令回带 choiceId 与 resolution：
 * - ask-oldest   → 确认最旧面板（允许跳过）：{ kind: "confirm" }（淘汰下标 0 并追加）
 *                  或 { kind: "skip" }
 * - force-choose → 候选剔除面板（不提供跳过）：{ kind: "evict", index }（剔除所选，
 *                  新元素追加）
 * - ask-choose   → 候选剔除面板（允许跳过）：{ kind: "evict", index } 或 { kind: "skip" }
 *
 * 与 skill-dialogue 一致：面板不随游玩页输入闸禁用（busy 期间仍可点）；提交中靠
 * pending 标志防连点，失败原地显示原因。overflow_choice_settled 携带同一 choiceId
 * 到达时清空隐藏；会话切换/卸载由编排层 reset。
 *
 * 纯 ESM：el / sendCommand / appendLine 注入，import 期零副作用。
 */
import { createButton } from "../ui/index.js";

/** 三种交互策略（与服务端契约同值域）。 */
export const OVERFLOW_POLICIES = Object.freeze(["ask-oldest", "force-choose", "ask-choose"]);

/** 把未知值压成一行可读摘要（优先 name.value / name，其次 JSON 简览）。 */
export function overflowItemLabel(item) {
  if (item === null || item === undefined) return "（空值）";
  if (typeof item === "string") return item;
  if (typeof item === "number" || typeof item === "boolean") return String(item);
  const name = item?.name;
  if (name !== null && typeof name === "object" && name.value !== undefined) return String(name.value);
  if (typeof name === "string" && name !== "") return name;
  try {
    const text = JSON.stringify(item);
    if (typeof text !== "string") return String(item);
    return text.length > 80 ? `${text.slice(0, 77)}…` : text;
  } catch {
    return String(item);
  }
}

/** 候选的次要信息（id / type / describe 以 · 连接）。 */
export function overflowItemDetail(item) {
  if (item === null || typeof item !== "object") return "";
  const parts = [];
  for (const key of ["id", "type", "describe"]) {
    const raw = item[key];
    const value = raw !== null && typeof raw === "object" ? raw.value : raw;
    if (typeof value === "string" && value !== "") parts.push(value);
  }
  return parts.join(" · ");
}

/** 决策摘要文案（提交成功后的状态行）。 */
export function describeOverflowResolution(resolution) {
  if (resolution === null || typeof resolution !== "object") return "已提交";
  if (resolution.kind === "confirm") return "确认淘汰最旧并插入";
  if (resolution.kind === "evict") return `剔除下标 ${resolution.index} 并插入`;
  if (resolution.kind === "skip") return "跳过本次插入";
  return "已提交";
}

/**
 * 创建溢出选择面板。
 * @param {{el: Function, sendCommand: (type: string, fields?: object) => Promise<any>,
 *          appendLine?: (className: string, text: string) => void}} deps
 * @returns {{root: any, handleEvent: (msg: object) => void, reset: () => void,
 *            isOpen: () => boolean}}
 */
export function createOverflowPanel({ el, sendCommand, appendLine }) {
  /** 当前在途请求（settled / reset 清空）。 */
  let current = null;
  /** 自选淘汰策略下选中的下标（null = 未选）。 */
  let selected = null;
  let pending = false;
  let error = "";
  let status = "";

  const root = el("details", "overflow-panel");
  root.hidden = true;
  root.open = true;

  const title = el("summary", "overflow-panel-summary", "数组容量溢出");
  const body = el("div", "overflow-panel-body");
  root.append(title, body);

  function clear() {
    current = null;
    selected = null;
    pending = false;
    error = "";
    status = "";
    root.hidden = true;
    body.textContent = "";
  }

  function reset() {
    clear();
  }

  function render() {
    if (current === null) return;
    root.hidden = false;
    root.setAttribute("data-policy", current.policy);
    title.textContent = `容量溢出 · ${current.category} · 上限 ${current.maxItems}`;
    body.textContent = "";

    const head = el("div", "overflow-head");
    head.append(
      el("span", "overflow-title", `${current.category} 已满（${current.existing.length}/${current.maxItems}）`),
      el("span", "overflow-capacity", current.arrayPath),
    );
    body.appendChild(head);

    const incoming = el("div", "overflow-incoming");
    incoming.append(
      el("span", "overflow-label", "待插入："),
      el("span", "overflow-incoming-name", overflowItemLabel(current.incoming)),
    );
    const incomingDetail = overflowItemDetail(current.incoming);
    if (incomingDetail !== "") {
      incoming.appendChild(el("span", "overflow-incoming-meta", incomingDetail));
    }
    body.appendChild(incoming);

    if (current.policy === "ask-oldest") renderConfirmOldest();
    else renderCandidateList(current.policy === "ask-choose");

    if (status !== "") body.appendChild(el("div", "overflow-status muted", status));
    if (error !== "") body.appendChild(el("div", "overflow-error line-error", error));
  }

  function renderConfirmOldest() {
    const doomed = current.existing[0];
    const doomedRow = el("div", "overflow-doomed");
    doomedRow.append(
      el("span", "overflow-label", "将淘汰最旧："),
      el("span", "overflow-doomed-index", "[0]"),
      el("span", "overflow-doomed-name", overflowItemLabel(doomed)),
    );
    const detail = overflowItemDetail(doomed);
    if (detail !== "") doomedRow.appendChild(el("span", "overflow-doomed-meta", detail));
    body.appendChild(doomedRow);

    const actions = el("div", "overflow-actions");
    actions.append(
      createButton({
        el,
        label: "确认淘汰并插入",
        variant: "primary",
        size: "sm",
        onClick: () => resolve({ kind: "confirm" }),
      }),
      createButton({
        el,
        label: "跳过",
        variant: "ghost",
        size: "sm",
        onClick: () => resolve({ kind: "skip" }),
      }),
    );
    body.appendChild(actions);
  }

  /**
   * 候选剔除面板。allowSkip = false（强制纳入）时在列表上方给出必选提示且不渲染跳过钮；
   * allowSkip = true（可选纳入）时额外提供跳过钮。两种情况确认钮都提交 evict(index)。
   */
  function renderCandidateList(allowSkip) {
    if (!allowSkip) {
      body.appendChild(el("div", "overflow-hint muted", "必须插入新元素，请选择一项淘汰"));
    }
    const list = el("div", "overflow-candidates");
    list.setAttribute("role", "radiogroup");
    list.setAttribute("aria-label", "选择要剔除的项");

    for (const [index, item] of current.existing.entries()) {
      const classes = ["overflow-candidate"];
      if (selected === index) classes.push("is-selected");
      const option = el("button", classes.join(" "));
      option.type = "button";
      option.setAttribute("role", "radio");
      option.setAttribute("aria-checked", selected === index ? "true" : "false");
      option.setAttribute("data-index", String(index));
      option.append(
        el("span", "overflow-candidate-index", `[${index}]`),
        el("span", "overflow-candidate-name", overflowItemLabel(item)),
      );
      const detail = overflowItemDetail(item);
      if (detail !== "") option.appendChild(el("span", "overflow-candidate-meta", detail));
      option.onclick = () => {
        selected = index;
        error = "";
        render();
      };
      list.appendChild(option);
    }
    if (current.existing.length === 0) list.appendChild(el("div", "muted", "当前数组为空"));
    body.appendChild(list);

    const actions = el("div", "overflow-actions");
    const buttons = [
      createButton({
        el,
        label: "剔除所选并插入",
        variant: "primary",
        size: "sm",
        disabled: selected === null,
        onClick: () => {
          if (selected === null) return;
          resolve({ kind: "evict", index: selected });
        },
      }),
    ];
    if (allowSkip) {
      buttons.push(
        createButton({
          el,
          label: "跳过",
          variant: "ghost",
          size: "sm",
          onClick: () => resolve({ kind: "skip" }),
        }),
      );
    }
    actions.append(...buttons);
    body.appendChild(actions);
  }

  function resolve(resolution) {
    if (current === null || pending) return;
    const choiceId = current.choiceId;
    pending = true;
    error = "";
    status = "提交中…";
    render();
    Promise.resolve()
      .then(() => sendCommand("overflow_choice", { choiceId, resolution }))
      .then(
        () => {
          if (current === null) return;
          pending = false;
          status = `已提交：${describeOverflowResolution(resolution)}，等待下一步…`;
          render();
        },
        (err) => {
          if (current === null) return;
          pending = false;
          status = "";
          error = `提交失败：${err?.message ?? String(err)}`;
          appendLine?.("line-error", `[溢出选择] ${error}`);
          render();
        },
      );
  }

  /** 下行消息：overflow_choice_request / overflow_choice_settled。 */
  function handleEvent(msg) {
    if (msg === null || typeof msg !== "object") return;
    if (msg.type === "overflow_choice_request") {
      current = {
        choiceId: typeof msg.choiceId === "string" ? msg.choiceId : String(msg.choiceId ?? ""),
        policy: OVERFLOW_POLICIES.includes(msg.policy) ? msg.policy : "ask-oldest",
        category: typeof msg.category === "string" && msg.category !== "" ? msg.category : "分类数组",
        arrayPath: typeof msg.arrayPath === "string" ? msg.arrayPath : "",
        maxItems: Number.isFinite(Number(msg.maxItems)) ? Number(msg.maxItems) : 0,
        existing: Array.isArray(msg.existing) ? [...msg.existing] : [],
        incoming: msg.incoming,
      };
      selected = null;
      pending = false;
      error = "";
      status = "";
      render();
      return;
    }
    if (msg.type === "overflow_choice_settled") {
      if (current !== null && msg.choiceId === current.choiceId) clear();
    }
  }

  return {
    root,
    handleEvent,
    reset,
    isOpen: () => current !== null && root.hidden === false,
  };
}
