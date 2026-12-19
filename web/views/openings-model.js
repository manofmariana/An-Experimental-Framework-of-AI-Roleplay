/**
 * 世界包开场白编辑纯逻辑模型（零 DOM 零网络）。
 *
 * 管理多套开场白草稿的增删改、上下调序、唯一 ID 生成与校验、配套初始事件
 * （content + 内容侧 TAG {name, level 1..19}）编辑、脏态比对、序列化与开局预览摘要。
 */

const MIN_TAG_LEVEL = 1;
const MAX_TAG_LEVEL = 19;

/**
 * 归一化单条 TAG 挂载（缺省/非法等级回落到 1，不越界 1..19）。
 * @param {any} raw
 * @returns {{ name: string, level: number }}
 */
export function normalizeOpeningTag(raw) {
  const name = typeof raw?.name === "string" ? raw.name : "";
  const num = typeof raw?.level === "number" ? Math.trunc(raw.level) : Number.parseInt(String(raw?.level ?? "1"), 10);
  const level = Number.isInteger(num) && num >= MIN_TAG_LEVEL && num <= MAX_TAG_LEVEL ? num : MIN_TAG_LEVEL;
  return { name, level };
}

/**
 * 归一化单条开场白初始事件草稿。
 * @param {any} raw
 * @returns {{ content: string, tags: { name: string, level: number }[] }}
 */
export function normalizeOpeningEvent(raw) {
  const content = typeof raw?.content === "string" ? raw.content : "";
  const tags = Array.isArray(raw?.tags) ? raw.tags.map((item) => normalizeOpeningTag(item)) : [];
  return { content, tags };
}

/**
 * 归一化单套开场白草稿。
 * @param {any} raw
 * @param {number} [index]
 * @returns {{ id: string, title: string, summary: string, prose: string, events: { content: string, tags: { name: string, level: number }[] }[] }}
 */
export function normalizeOpeningDraft(raw, index = 0) {
  const fallbackId = `opening-${index + 1}`;
  const id = typeof raw?.id === "string" ? raw.id : fallbackId;
  const title = typeof raw?.title === "string" ? raw.title : "";
  const summary = typeof raw?.summary === "string" ? raw.summary : "";
  const prose = typeof raw?.prose === "string" ? raw.prose : "";
  const events = Array.isArray(raw?.events) ? raw.events.map((ev) => normalizeOpeningEvent(ev)) : [];
  return { id, title, summary, prose, events };
}

/**
 * 归一化开场白草稿数组（深拷贝与传入解耦）。
 * @param {any} raw
 */
export function normalizeOpeningsList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, index) => normalizeOpeningDraft(item, index));
}

/**
 * 基于既有草稿列表生成一个不冲突的开场白 ID。
 * @param {readonly { id: string }[]} list
 * @returns {string}
 */
export function generateOpeningId(list) {
  const used = new Set((list ?? []).map((item) => String(item?.id ?? "").trim()));
  let seq = 1;
  while (used.has(`opening-${seq}`)) {
    seq += 1;
  }
  return `opening-${seq}`;
}

/**
 * 创建一套新的空白开场白草稿。
 * @param {readonly { id: string }[]} existing
 */
export function createEmptyOpeningDraft(existing = []) {
  return {
    id: generateOpeningId(existing),
    title: "新开场白",
    summary: "",
    prose: "",
    events: [],
  };
}

/**
 * 新增一套开场白草稿（纯函数，返回新数组与新项索引）。
 * @param {readonly any[]} list
 */
export function addOpeningDraft(list) {
  const next = normalizeOpeningsList(list);
  const added = createEmptyOpeningDraft(next);
  next.push(added);
  return { list: next, index: next.length - 1, added };
}

/**
 * 删除指定索引的开场白草稿。
 * @param {readonly any[]} list
 * @param {number} index
 */
export function removeOpeningDraft(list, index) {
  const next = normalizeOpeningsList(list);
  if (index < 0 || index >= next.length) return next;
  next.splice(index, 1);
  return next;
}

/**
 * 上下移动指定开场白草稿（delta = -1 上移 / +1 下移）。
 * @param {readonly any[]} list
 * @param {number} index
 * @param {number} delta
 */
export function moveOpeningDraft(list, index, delta) {
  const next = normalizeOpeningsList(list);
  const target = index + delta;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length || target === index) {
    return next;
  }
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return next;
}

/**
 * 更新指定开场白草稿的标量字段。
 * @param {readonly any[]} list
 * @param {number} index
 * @param {Partial<{ id: string, title: string, summary: string, prose: string }>} patch
 */
export function updateOpeningDraft(list, index, patch) {
  const next = normalizeOpeningsList(list);
  const target = next[index];
  if (!target || !patch || typeof patch !== "object") return next;
  if (typeof patch.id === "string") target.id = patch.id;
  if (typeof patch.title === "string") target.title = patch.title;
  if (typeof patch.summary === "string") target.summary = patch.summary;
  if (typeof patch.prose === "string") target.prose = patch.prose;
  return next;
}

/**
 * 在指定开场白下追加一条初始事件。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 */
export function addOpeningEvent(list, openingIndex) {
  const next = normalizeOpeningsList(list);
  const target = next[openingIndex];
  if (!target) return next;
  target.events.push({ content: "", tags: [] });
  return next;
}

/**
 * 删除指定开场白的某条初始事件。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 * @param {number} eventIndex
 */
export function removeOpeningEvent(list, openingIndex, eventIndex) {
  const next = normalizeOpeningsList(list);
  const target = next[openingIndex];
  if (!target || eventIndex < 0 || eventIndex >= target.events.length) return next;
  target.events.splice(eventIndex, 1);
  return next;
}

/**
 * 更新指定初始事件的正文内容。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 * @param {number} eventIndex
 * @param {string} content
 */
export function updateOpeningEventContent(list, openingIndex, eventIndex, content) {
  const next = normalizeOpeningsList(list);
  const ev = next[openingIndex]?.events?.[eventIndex];
  if (!ev) return next;
  ev.content = typeof content === "string" ? content : "";
  return next;
}

/**
 * 为指定初始事件新增一条内容侧 TAG。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 * @param {number} eventIndex
 * @param {{ name?: string, level?: number }} [tag]
 */
export function addOpeningEventTag(list, openingIndex, eventIndex, tag = { name: "", level: 1 }) {
  const next = normalizeOpeningsList(list);
  const ev = next[openingIndex]?.events?.[eventIndex];
  if (!ev) return next;
  ev.tags.push(normalizeOpeningTag(tag));
  return next;
}

/**
 * 删除指定初始事件的某条 TAG。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 * @param {number} eventIndex
 * @param {number} tagIndex
 */
export function removeOpeningEventTag(list, openingIndex, eventIndex, tagIndex) {
  const next = normalizeOpeningsList(list);
  const ev = next[openingIndex]?.events?.[eventIndex];
  if (!ev || tagIndex < 0 || tagIndex >= ev.tags.length) return next;
  ev.tags.splice(tagIndex, 1);
  return next;
}

/**
 * 更新指定初始事件的某条 TAG。
 * @param {readonly any[]} list
 * @param {number} openingIndex
 * @param {number} eventIndex
 * @param {number} tagIndex
 * @param {Partial<{ name: string, level: number }>} patch
 */
export function updateOpeningEventTag(list, openingIndex, eventIndex, tagIndex, patch) {
  const next = normalizeOpeningsList(list);
  const tag = next[openingIndex]?.events?.[eventIndex]?.tags?.[tagIndex];
  if (!tag || !patch || typeof patch !== "object") return next;
  if (typeof patch.name === "string") tag.name = patch.name;
  if (patch.level !== undefined) {
    const rawLevel = typeof patch.level === "number" ? patch.level : Number(patch.level);
    tag.level = rawLevel;
  }
  return next;
}

/**
 * 校验整份开场白草稿数组。
 * @param {readonly any[]} list
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateOpeningsDraft(list) {
  const errors = [];
  if (!Array.isArray(list)) {
    return { ok: false, errors: ["开场白列表必须是数组"] };
  }
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const label = `开场白 #${i + 1}`;
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (id === "") {
      errors.push(`${label}：ID 不能为空白`);
    } else if (seen.has(id)) {
      errors.push(`${label}：ID 重复（${id}）`);
    } else {
      seen.add(id);
    }
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    if (title === "") {
      errors.push(`${label}：标题不能为空白`);
    }
    const prose = typeof item?.prose === "string" ? item.prose.trim() : "";
    if (prose === "") {
      errors.push(`${label}：正文不能为空白`);
    }
    const events = Array.isArray(item?.events) ? item.events : [];
    for (let j = 0; j < events.length; j += 1) {
      const ev = events[j];
      const evLabel = `${label} · 初始事件 #${j + 1}`;
      const content = typeof ev?.content === "string" ? ev.content.trim() : "";
      if (content === "") {
        errors.push(`${evLabel}：事件内容不能为空白`);
      }
      const tags = Array.isArray(ev?.tags) ? ev.tags : [];
      for (let k = 0; k < tags.length; k += 1) {
        const tag = tags[k];
        const name = typeof tag?.name === "string" ? tag.name.trim() : "";
        if (name === "") {
          errors.push(`${evLabel} · TAG #${k + 1}：名称不能为空白`);
        }
        const level = tag?.level;
        if (typeof level !== "number" || !Number.isInteger(level) || level < MIN_TAG_LEVEL || level > MAX_TAG_LEVEL) {
          errors.push(`${evLabel} · TAG #${k + 1}：等级必须为 ${MIN_TAG_LEVEL}–${MAX_TAG_LEVEL} 的整数`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 序列化开场白草稿为可提交后端的严格载荷（校验不通过抛 Error）。
 * @param {readonly any[]} list
 */
export function serializeOpeningsDraft(list) {
  const check = validateOpeningsDraft(list);
  if (!check.ok) {
    throw new Error(check.errors.join("；"));
  }
  return list.map((item) => {
    const out = {
      id: item.id.trim(),
      title: item.title.trim(),
      prose: item.prose,
    };
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    if (summary !== "") {
      out.summary = summary;
    }
    const events = Array.isArray(item.events) ? item.events : [];
    if (events.length > 0) {
      out.events = events.map((ev) => {
        const evOut = { content: ev.content };
        const tags = Array.isArray(ev.tags) ? ev.tags : [];
        if (tags.length > 0) {
          evOut.tags = tags.map((tag) => ({ name: tag.name.trim(), level: tag.level }));
        }
        return evOut;
      });
    }
    return out;
  });
}

/**
 * 生成用于脏态比对的规范化快照字符串。
 * @param {readonly any[]} list
 * @returns {string}
 */
export function snapshotOpeningsDraft(list) {
  return JSON.stringify(normalizeOpeningsList(list));
}

/**
 * 比对当前草稿与基准快照是否产生未保存改动。
 * @param {readonly any[]} list
 * @param {string} baselineSnapshot
 * @returns {boolean}
 */
export function isOpeningsDirty(list, baselineSnapshot) {
  return snapshotOpeningsDraft(list) !== baselineSnapshot;
}

/**
 * 供新建会话弹窗复用的开场白预览文案（优先 summary，否则截取 prose 首段非空行）。
 * @param {any} opening
 * @param {number} [limit]
 * @returns {string}
 */
export function openingPreviewText(opening, limit = 140) {
  if (!opening || typeof opening !== "object") return "";
  const summary = typeof opening.summary === "string" ? opening.summary.trim() : "";
  if (summary !== "") {
    return summary.length > limit ? `${summary.slice(0, limit)}…` : summary;
  }
  const prose = typeof opening.prose === "string" ? opening.prose : "";
  const firstParagraph =
    prose
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? "";
  return firstParagraph.length > limit ? `${firstParagraph.slice(0, limit)}…` : firstParagraph;
}
