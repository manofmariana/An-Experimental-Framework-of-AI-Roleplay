/**
 * 通用数据与状态展示工厂：卡片、表格、空态、错误态、加载态。
 *
 * 全部经注入的 el 构造，import 期零副作用；文本只经 textContent 写入。
 * 表格空行自动回退空态，重渲由 update 统一驱动。
 */

/** 把字符串 / 节点 / 节点数组追加到容器；字符串包装为普通块。 */
function appendContent(parent, el, content, textTag = "div") {
  if (content === undefined || content === null) return;
  if (Array.isArray(content)) {
    for (const item of content) appendContent(parent, el, item, textTag);
    return;
  }
  if (typeof content === "string" || typeof content === "number") {
    parent.appendChild(el(textTag, null, String(content)));
    return;
  }
  parent.appendChild(content);
}

/**
 * 空态：标题 + 可选描述 + 可选操作节点。
 *
 * @param {{el: Function, title?: string, description?: string, action?: any}} options
 * @returns {any} 空态根节点
 */
export function createEmptyState({ el, title = "暂无内容", description, action }) {
  const root = el("div", "of-empty");
  root.appendChild(el("div", "of-empty__title", title));
  if (description !== undefined && description !== null) {
    root.appendChild(el("div", "of-empty__description", description));
  }
  if (action !== undefined && action !== null) {
    const actionEl = el("div", "of-empty__action");
    appendContent(actionEl, el, action);
    root.appendChild(actionEl);
  }
  return root;
}

/**
 * 错误态：错误码 + 主消息 + 明细列表（字符串或字符串数组）+ 可选重试。
 *
 * @param {{el: Function, title?: string, message?: string, code?: string,
 *          details?: string|string[], onRetry?: Function}} options
 * @returns {any} 错误态根节点
 */
export function createErrorState({
  el,
  title = "发生错误",
  message = "",
  code,
  details,
  onRetry,
}) {
  const root = el("div", "of-error");
  root.setAttribute("role", "alert");

  const head = el("div", "of-error__head");
  head.appendChild(el("span", "of-error__title", title));
  if (code !== undefined && code !== null && code !== "") {
    head.appendChild(el("span", "of-error__code", String(code)));
  }
  root.appendChild(head);

  if (message !== undefined && message !== null && message !== "") {
    root.appendChild(el("div", "of-error__message", message));
  }

  const lines = Array.isArray(details)
    ? details
    : details === undefined || details === null || details === ""
      ? []
      : [details];
  if (lines.length > 0) {
    const list = el("ul", "of-error__details");
    for (const line of lines) list.appendChild(el("li", "of-error__detail", String(line)));
    root.appendChild(list);
  }

  if (typeof onRetry === "function") {
    const retry = el("button", "of-btn of-btn--secondary of-btn--sm of-error__retry", "重试");
    retry.type = "button";
    retry.onclick = () => onRetry();
    root.appendChild(retry);
  }

  return root;
}

/**
 * 加载态：role=status + aria-live=polite，inline 用于行内占位。
 *
 * @param {{el: Function, text?: string, inline?: boolean}} options
 * @returns {any} 加载态根节点
 */
export function createLoadingState({ el, text = "加载中…", inline = false }) {
  const root = el("div", inline === true ? "of-loading is-inline" : "of-loading");
  root.setAttribute("role", "status");
  root.setAttribute("aria-live", "polite");
  root.appendChild(el("span", "of-loading__spinner"));
  root.appendChild(el("span", "of-loading__text", text));
  return root;
}

/**
 * 卡片：可选头部（标题/副标题/操作区）与正文；tone 落 of-card--${tone}。
 *
 * @param {{el: Function, title?: string, subtitle?: string, actions?: any[],
 *          body?: any, tone?: string}} options
 * @returns {{root: any, body: any}}
 */
export function createCard({ el, title, subtitle, actions, body, tone }) {
  const className = tone ? `of-card of-card--${tone}` : "of-card";
  const root = el("div", className);

  const hasHeader =
    (title !== undefined && title !== null && title !== "") ||
    (subtitle !== undefined && subtitle !== null && subtitle !== "") ||
    (Array.isArray(actions) && actions.length > 0);

  if (hasHeader) {
    const header = el("div", "of-card-header");
    const heading = el("div", "of-card-heading");
    if (title !== undefined && title !== null && title !== "") {
      heading.appendChild(el("div", "of-card-title", title));
    }
    if (subtitle !== undefined && subtitle !== null && subtitle !== "") {
      heading.appendChild(el("div", "of-card-subtitle", subtitle));
    }
    header.appendChild(heading);

    if (Array.isArray(actions) && actions.length > 0) {
      const actionEl = el("div", "of-card-actions");
      for (const action of actions) {
        if (action !== undefined && action !== null) actionEl.appendChild(action);
      }
      header.appendChild(actionEl);
    }
    root.appendChild(header);
  }

  const bodyEl = el("div", "of-card-body");
  if (typeof body === "string" || typeof body === "number") bodyEl.textContent = String(body);
  else appendContent(bodyEl, el, body);
  root.appendChild(bodyEl);

  return { root, body: bodyEl };
}

/**
 * 表格：列定义 + 行数据；无行时渲染空态，update 重渲并沿用空态回退。
 *
 * @param {{el: Function, columns?: Array<object>, rows?: any[], emptyText?: string}} options
 * @returns {{root: any, update: Function}}
 */
export function createTable({ el, columns = [], rows = [], emptyText = "（暂无数据）" }) {
  const root = el("div", "of-table-wrap");
  let currentRows = Array.isArray(rows) ? rows : [];

  function render() {
    root.textContent = "";
    if (currentRows.length === 0) {
      root.appendChild(createEmptyState({ el, title: emptyText }));
      return;
    }

    const table = el("table", "of-table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const column of columns) headRow.appendChild(el("th", null, column.label));
    thead.appendChild(headRow);

    const tbody = el("tbody");
    currentRows.forEach((row, rowIndex) => {
      const tableRow = el("tr");
      for (const column of columns) {
        const cell = el("td");
        if (typeof column.render === "function") {
          const rendered = column.render(row, rowIndex);
          if (typeof rendered === "string" || typeof rendered === "number") {
            cell.textContent = String(rendered);
          } else if (rendered !== undefined && rendered !== null) {
            cell.appendChild(rendered);
          }
        } else {
          const value = row === undefined || row === null ? undefined : row[column.key];
          cell.textContent = value === undefined || value === null ? "" : String(value);
        }
        tableRow.appendChild(cell);
      }
      tbody.appendChild(tableRow);
    });

    table.appendChild(thead);
    table.appendChild(tbody);
    root.appendChild(table);
  }

  render();

  return {
    root,
    update(nextRows) {
      currentRows = Array.isArray(nextRows) ? nextRows : [];
      render();
    },
  };
}
