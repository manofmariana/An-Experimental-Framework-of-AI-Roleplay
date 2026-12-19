/**
 * 世界页开场白编辑器 DOM 层（el 注入，import 期零副作用，全部经 textContent 构造）。
 *
 * 主从分栏布局：
 * - 左栏：多套开场白列表（新增 / 上移 / 下移 / 删除 / 选中切换）；
 * - 右栏：编辑 id / title / summary / prose（附实时预览）、配套初始事件与内容侧 TAG
 *   （name + level 1–19，支持 tagNames datalist 提示）。
 *
 * 顶栏提供独立「保存开场白」与「还原」按钮及即时校验反馈条。
 * 暴露：{ root, load, isDirty, setTagNames, dispose }。
 */
import { createButton, createEmptyState, createInput, createSelect } from "../ui/index.js";
import {
  addOpeningDraft,
  addOpeningEvent,
  addOpeningEventTag,
  isOpeningsDirty,
  moveOpeningDraft,
  normalizeOpeningsList,
  removeOpeningDraft,
  removeOpeningEvent,
  removeOpeningEventTag,
  serializeOpeningsDraft,
  snapshotOpeningsDraft,
  updateOpeningDraft,
  updateOpeningEventContent,
  updateOpeningEventTag,
  validateOpeningsDraft,
} from "./openings-model.js";

const TAG_LEVEL_OPTIONS = Array.from({ length: 19 }, (_, index) => {
  const level = index + 1;
  return { value: String(level), label: `Lv${level}` };
});

let openingsDatalistSeq = 0;

function confirmFallback(message) {
  const ask = typeof globalThis.confirm === "function" ? globalThis.confirm : null;
  return ask === null ? true : ask(message);
}

/**
 * 创建开场白编辑器。
 * @param {{
 *   el: Function,
 *   onSave: (openings: any[]) => Promise<{ ok: boolean, openings?: any[], note?: string, error?: string }>,
 *   tagNames?: string[],
 *   confirm?: (message: string) => boolean,
 * }} deps
 */
export function createOpeningsEditor({ el, onSave, tagNames = [], confirm = confirmFallback }) {
  const root = el("div", "openings-editor");
  const datalistId = `openings-tag-list-${++openingsDatalistSeq}`;
  const datalist = el("datalist");
  datalist.id = datalistId;

  let draft = [];
  let savedOpenings = [];
  let baselineSnapshot = snapshotOpeningsDraft([]);
  let selectedIndex = -1;
  let saving = false;
  let disposed = false;
  let tagCandidates = Array.isArray(tagNames) ? [...tagNames] : [];

  function syncDatalist() {
    datalist.textContent = "";
    for (const name of tagCandidates) {
      if (typeof name !== "string" || name.trim() === "") continue;
      const option = el("option");
      option.value = name;
      datalist.appendChild(option);
    }
  }
  syncDatalist();

  // ---- 顶栏 ----
  const head = el("div", "openings-head");
  const headText = el("div", "openings-head-text");
  headText.append(
    el("h3", "openings-title", "开场白"),
    el(
      "p",
      "openings-subtitle",
      "支持为世界包配置多套开局叙事；新建会话默认选用第一套，并在游玩页与正文滑窗中作为开局定调。配套初始事件可挂载内容侧 TAG（1–19 级，空 = 全员可见）。",
    ),
  );
  const headActions = el("div", "openings-head-actions");
  const dirtyBadge = el("span", "openings-dirty-badge", "未保存");
  dirtyBadge.hidden = true;
  const resetBtn = createButton({
    el,
    label: "还原",
    variant: "ghost",
    size: "sm",
    disabled: true,
    onClick: () => {
      if (saving) return;
      draft = normalizeOpeningsList(savedOpenings);
      selectedIndex = draft.length > 0 ? Math.min(Math.max(selectedIndex, 0), draft.length - 1) : -1;
      clearFeedback();
      renderAll();
    },
  });
  const saveBtn = createButton({
    el,
    label: "保存开场白",
    variant: "primary",
    size: "sm",
    disabled: true,
    onClick: () => void handleSave(),
  });
  headActions.append(dirtyBadge, resetBtn, saveBtn);
  head.append(headText, headActions);

  const feedback = el("div", "openings-feedback");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");

  function setFeedback(kind, message) {
    feedback.textContent = message;
    feedback.hidden = message === "";
    feedback.className = `openings-feedback${kind ? ` is-${kind}` : ""}`;
  }

  function clearFeedback() {
    setFeedback("", "");
  }

  function refreshStatusBar() {
    const dirty = isOpeningsDirty(draft, baselineSnapshot);
    dirtyBadge.hidden = !dirty;
    resetBtn.disabled = saving || !dirty;
    saveBtn.disabled = saving || !dirty;
    saveBtn.textContent = saving ? "保存中…" : "保存开场白";
  }

  function refreshValidationHint() {
    const check = validateOpeningsDraft(draft);
    if (!check.ok) {
      setFeedback("error", `校验未通过：${check.errors[0]}`);
      return false;
    }
    if (feedback.classList.contains("is-error")) {
      clearFeedback();
    }
    return true;
  }

  // ---- 主体双栏 ----
  const body = el("div", "openings-layout");
  const listPane = el("div", "openings-list-pane");
  const listHead = el("div", "openings-list-head");
  const listCount = el("span", "openings-list-count", "共 0 套");
  const addBtn = createButton({
    el,
    label: "新增开场白",
    variant: "secondary",
    size: "sm",
    onClick: () => {
      const res = addOpeningDraft(draft);
      draft = res.list;
      selectedIndex = res.index;
      clearFeedback();
      renderAll();
    },
  });
  listHead.append(listCount, addBtn);
  const listBox = el("div", "openings-list");
  listPane.append(listHead, listBox);

  const detailPane = el("div", "openings-detail-pane");
  body.append(listPane, detailPane);
  root.append(head, feedback, body, datalist);

  function renderList() {
    listBox.textContent = "";
    listCount.textContent = `共 ${draft.length} 套`;
    if (draft.length === 0) {
      listBox.appendChild(
        el("div", "openings-list-empty", "暂无开场白，新会话将以空白开局启动。点击上方「新增开场白」开始创作。"),
      );
      return;
    }
    draft.forEach((item, index) => {
      const row = el("div", `openings-list-item${index === selectedIndex ? " is-selected" : ""}`);
      const mainBtn = el("button", "openings-list-select");
      mainBtn.type = "button";
      const headRow = el("div", "openings-list-item-head");
      const titleSpan = el("span", "openings-list-item-title", item.title.trim() || "（未命名）");
      headRow.appendChild(titleSpan);
      if (index === 0) {
        headRow.appendChild(el("span", "openings-default-badge", "默认"));
      }
      const metaSpan = el(
        "div",
        "openings-list-item-meta",
        `${item.id.trim() || "（无 ID）"} · ${item.events.length} 条初始事件`,
      );
      mainBtn.append(headRow, metaSpan);
      mainBtn.onclick = () => {
        selectedIndex = index;
        renderAll();
      };

      const actions = el("div", "openings-list-item-actions");
      const upBtn = createButton({
        el,
        label: "↑",
        variant: "ghost",
        size: "sm",
        title: "上移",
        disabled: index === 0,
        onClick: () => {
          draft = moveOpeningDraft(draft, index, -1);
          if (selectedIndex === index) selectedIndex = index - 1;
          else if (selectedIndex === index - 1) selectedIndex = index;
          renderAll();
        },
      });
      const downBtn = createButton({
        el,
        label: "↓",
        variant: "ghost",
        size: "sm",
        title: "下移",
        disabled: index === draft.length - 1,
        onClick: () => {
          draft = moveOpeningDraft(draft, index, 1);
          if (selectedIndex === index) selectedIndex = index + 1;
          else if (selectedIndex === index + 1) selectedIndex = index;
          renderAll();
        },
      });
      const delBtn = createButton({
        el,
        label: "删除",
        variant: "ghost",
        size: "sm",
        title: "删除这套开场白",
        onClick: () => {
          if (!confirm(`确定删除开场白「${item.title.trim() || item.id.trim() || `#${index + 1}`}」吗？`)) {
            return;
          }
          draft = removeOpeningDraft(draft, index);
          if (draft.length === 0) selectedIndex = -1;
          else if (selectedIndex >= draft.length) selectedIndex = draft.length - 1;
          else if (selectedIndex > index) selectedIndex -= 1;
          refreshValidationHint();
          renderAll();
        },
      });
      actions.append(upBtn, downBtn, delBtn);
      row.append(mainBtn, actions);
      listBox.appendChild(row);
    });
  }

  function renderDetail() {
    detailPane.textContent = "";
    if (selectedIndex < 0 || selectedIndex >= draft.length) {
      detailPane.appendChild(
        createEmptyState({
          el,
          title: draft.length === 0 ? "尚未配置开场白" : "请选择一套开场白",
          description:
            draft.length === 0
              ? "新建会话时将从空白画面开始；添加开场白后可为不同开局路线撰写首段正文与初始事件。"
              : "在左侧列表中选择一套开场白以编辑内容、初始事件与预览。",
        }),
      );
      return;
    }

    const index = selectedIndex;
    const item = draft[index];

    // 基本字段
    const fieldsGrid = el("div", "openings-fields-grid");
    const idInput = createInput({
      el,
      value: item.id,
      placeholder: "例如：opening-1 或 harbor_rain",
      ariaLabel: "开场白 ID",
    });
    idInput.oninput = () => {
      draft = updateOpeningDraft(draft, index, { id: idInput.value });
      refreshStatusBar();
      refreshValidationHint();
      renderList();
    };
    const idField = el("label", "openings-field");
    idField.append(el("span", "openings-field-label", "开场白 ID（唯一）"), idInput);

    const titleInput = createInput({
      el,
      value: item.title,
      placeholder: "例如：雨夜入港",
      ariaLabel: "开场白标题",
    });
    titleInput.oninput = () => {
      draft = updateOpeningDraft(draft, index, { title: titleInput.value });
      previewTitle.textContent = titleInput.value.trim() || "（未命名开场白）";
      refreshStatusBar();
      refreshValidationHint();
      renderList();
    };
    const titleField = el("label", "openings-field");
    titleField.append(el("span", "openings-field-label", "标题"), titleInput);

    fieldsGrid.append(idField, titleField);

    const summaryInput = createInput({
      el,
      value: item.summary,
      placeholder: "可选：在新建会话弹窗中展示的一句话简介",
      ariaLabel: "开场白简介",
    });
    summaryInput.oninput = () => {
      draft = updateOpeningDraft(draft, index, { summary: summaryInput.value });
      previewSummary.textContent = summaryInput.value.trim();
      previewSummary.hidden = summaryInput.value.trim() === "";
      refreshStatusBar();
    };
    const summaryField = el("label", "openings-field");
    summaryField.append(el("span", "openings-field-label", "简介（可选）"), summaryInput);

    // 正文编辑 + 实时预览
    const proseInput = el("textarea", "of-input openings-prose-input");
    proseInput.rows = 10;
    proseInput.placeholder = "输入开局正文（将作为首条叙事呈现在游玩页并进入正文滑窗定调文风）…";
    proseInput.value = item.prose;
    proseInput.oninput = () => {
      draft = updateOpeningDraft(draft, index, { prose: proseInput.value });
      previewProse.textContent = proseInput.value.trim() === "" ? "（正文预览将显示在这里）" : proseInput.value;
      refreshStatusBar();
      refreshValidationHint();
    };
    const proseField = el("label", "openings-field");
    proseField.append(el("span", "openings-field-label", "开场正文"), proseInput);

    const previewCard = el("div", "opening-card openings-preview-card");
    const previewHead = el("div", "opening-card-head");
    const previewBadge = el("span", "opening-card-badge", "开场白");
    const previewTitle = el("span", "opening-card-title", item.title.trim() || "（未命名开场白）");
    previewHead.append(previewBadge, previewTitle);
    const previewSummary = el("div", "opening-card-summary", item.summary.trim());
    previewSummary.hidden = item.summary.trim() === "";
    const previewProse = el(
      "div",
      "opening-card-prose",
      item.prose.trim() === "" ? "（正文预览将显示在这里）" : item.prose,
    );
    previewCard.append(previewHead, previewSummary, previewProse);

    const previewWrap = el("div", "openings-preview-wrap");
    previewWrap.append(el("div", "openings-field-label", "游玩页实时预览"), previewCard);

    // 配套初始事件
    const eventsSection = el("div", "openings-events-section");
    const eventsHead = el("div", "openings-events-head");
    eventsHead.append(
      el("span", "openings-field-label", `配套初始事件（${item.events.length}）`),
      createButton({
        el,
        label: "新增初始事件",
        variant: "secondary",
        size: "sm",
        onClick: () => {
          draft = addOpeningEvent(draft, index);
          refreshStatusBar();
          renderAll();
        },
      }),
    );
    eventsSection.appendChild(eventsHead);

    if (item.events.length === 0) {
      eventsSection.appendChild(
        el("div", "openings-events-empty", "无初始事件（仅展示开场正文）。添加后将在新会话以 seq=0 写入事件日志。"),
      );
    } else {
      const eventsList = el("div", "openings-events-list");
      item.events.forEach((ev, evIndex) => {
        const evCard = el("div", "openings-event-card");
        const evTop = el("div", "openings-event-top");
        evTop.append(
          el("span", "openings-event-index", `evt_${evIndex + 1}`),
          createButton({
            el,
            label: "移除事件",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              draft = removeOpeningEvent(draft, index, evIndex);
              refreshStatusBar();
              refreshValidationHint();
              renderAll();
            },
          }),
        );

        const evContent = el("textarea", "of-input openings-event-content");
        evContent.rows = 3;
        evContent.placeholder = "例如：@C0 在暴雨夜抵达白滩镇码头，看见 @C1001 提着油灯站在栈桥尽头。";
        evContent.value = ev.content;
        evContent.oninput = () => {
          draft = updateOpeningEventContent(draft, index, evIndex, evContent.value);
          refreshStatusBar();
          refreshValidationHint();
        };

        const tagsBox = el("div", "openings-event-tags");
        const tagsHead = el("div", "openings-event-tags-head");
        tagsHead.append(
          el("span", "openings-tag-hint", ev.tags.length === 0 ? "可见 TAG（留空 = 广播全员可见）" : "可见 TAG（等级 1–19）"),
          createButton({
            el,
            label: "添加 TAG",
            variant: "ghost",
            size: "sm",
            onClick: () => {
              draft = addOpeningEventTag(draft, index, evIndex, { name: "", level: 1 });
              refreshStatusBar();
              renderAll();
            },
          }),
        );
        tagsBox.appendChild(tagsHead);

        ev.tags.forEach((tag, tagIndex) => {
          const tagRow = el("div", "openings-tag-row");
          const nameInput = createInput({
            el,
            value: tag.name,
            placeholder: "TAG 名（如 C0 / C1001 / 在场）",
            ariaLabel: "TAG 名称",
          });
          nameInput.setAttribute("list", datalistId);
          nameInput.oninput = () => {
            draft = updateOpeningEventTag(draft, index, evIndex, tagIndex, { name: nameInput.value });
            refreshStatusBar();
            refreshValidationHint();
          };
          const levelSelect = createSelect({
            el,
            options: TAG_LEVEL_OPTIONS,
            value: String(tag.level),
            ariaLabel: "TAG 等级",
            onChange: () => {
              const lvl = Number.parseInt(levelSelect.value, 10);
              draft = updateOpeningEventTag(draft, index, evIndex, tagIndex, { level: lvl });
              refreshStatusBar();
              refreshValidationHint();
            },
          });
          const removeTagBtn = createButton({
            el,
            label: "×",
            variant: "ghost",
            size: "sm",
            title: "移除 TAG",
            onClick: () => {
              draft = removeOpeningEventTag(draft, index, evIndex, tagIndex);
              refreshStatusBar();
              refreshValidationHint();
              renderAll();
            },
          });
          tagRow.append(nameInput, levelSelect, removeTagBtn);
          tagsBox.appendChild(tagRow);
        });

        evCard.append(evTop, evContent, tagsBox);
        eventsList.appendChild(evCard);
      });
      eventsSection.appendChild(eventsList);
    }

    detailPane.append(fieldsGrid, summaryField, proseField, previewWrap, eventsSection);
  }

  function renderAll() {
    renderList();
    renderDetail();
    refreshStatusBar();
  }

  async function handleSave() {
    if (saving || disposed) return;
    let payload;
    try {
      payload = serializeOpeningsDraft(draft);
    } catch (err) {
      setFeedback("error", `校验未通过：${err?.message ?? String(err)}`);
      return;
    }
    saving = true;
    refreshStatusBar();
    setFeedback("info", "正在保存开场白…");
    try {
      const resp = await onSave(payload);
      if (disposed) return;
      if (resp?.ok) {
        const nextSaved = normalizeOpeningsList(resp.openings ?? payload);
        savedOpenings = nextSaved;
        draft = normalizeOpeningsList(nextSaved);
        baselineSnapshot = snapshotOpeningsDraft(savedOpenings);
        if (draft.length === 0) selectedIndex = -1;
        else if (selectedIndex < 0 || selectedIndex >= draft.length) selectedIndex = 0;
        setFeedback("success", resp.note ?? "已保存，修改在新会话生效");
        renderAll();
      } else {
        setFeedback("error", resp?.error ?? "保存失败");
      }
    } catch (err) {
      if (!disposed) {
        setFeedback("error", `保存失败：${err?.message ?? String(err)}`);
      }
    } finally {
      saving = false;
      if (!disposed) refreshStatusBar();
    }
  }

  return {
    root,
    load(openings, opts = {}) {
      if (Array.isArray(opts?.tagNames)) {
        tagCandidates = [...opts.tagNames];
        syncDatalist();
      }
      savedOpenings = normalizeOpeningsList(openings);
      draft = normalizeOpeningsList(savedOpenings);
      baselineSnapshot = snapshotOpeningsDraft(savedOpenings);
      selectedIndex = draft.length > 0 ? 0 : -1;
      clearFeedback();
      renderAll();
    },
    setTagNames(names) {
      tagCandidates = Array.isArray(names) ? [...names] : [];
      syncDatalist();
    },
    isDirty() {
      return isOpeningsDirty(draft, baselineSnapshot);
    },
    dispose() {
      disposed = true;
    },
  };
}
