/**
 * openings-model.js 纯逻辑单测（unit 层：零 IO 零网络）。
 * 覆盖：增删改、上下调序、唯一 ID 生成、校验（ID 重复/空白、空标题/正文、
 * 空初始事件内容、越界 TAG 等级）、脏态比对、序列化与预览摘要。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addOpeningDraft,
  addOpeningEvent,
  addOpeningEventTag,
  generateOpeningId,
  isOpeningsDirty,
  moveOpeningDraft,
  normalizeOpeningsList,
  openingPreviewText,
  removeOpeningDraft,
  removeOpeningEvent,
  removeOpeningEventTag,
  serializeOpeningsDraft,
  snapshotOpeningsDraft,
  updateOpeningDraft,
  updateOpeningEventContent,
  updateOpeningEventTag,
  validateOpeningsDraft,
} from "../web/views/openings-model.js";

describe("openings-model: 增删改与排序", () => {
  it("支持新增、修改、上下移动、删除与唯一 ID 生成", () => {
    const first = addOpeningDraft([]);
    assert.equal(first.added.id, "opening-1");
    assert.equal(first.list.length, 1);

    const second = addOpeningDraft(first.list);
    assert.equal(second.added.id, "opening-2");
    assert.equal(second.list.length, 2);

    let list = updateOpeningDraft(second.list, 0, {
      title: "雨夜入港",
      summary: "码头雾重。",
      prose: "海浪拍打着石阶。",
    });
    list = updateOpeningDraft(list, 1, {
      id: "opening-alt",
      title: "晨钟启程",
      prose: "港口响起第一声钟。",
    });
    assert.equal(generateOpeningId(list), "opening-2");

    list = moveOpeningDraft(list, 1, -1);
    assert.equal(list[0]!.id, "opening-alt");
    assert.equal(list[1]!.id, "opening-1");

    // 越界移动保持原序
    assert.deepEqual(moveOpeningDraft(list, 0, -1), list);
    assert.deepEqual(moveOpeningDraft(list, 1, 1), list);

    list = removeOpeningDraft(list, 0);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, "opening-1");
  });

  it("支持初始事件与内容侧 TAG 编辑", () => {
    let list = addOpeningDraft([]).list;
    list = updateOpeningDraft(list, 0, { title: "开局", prose: "正文内容" });
    list = addOpeningEvent(list, 0);
    list = updateOpeningEventContent(list, 0, 0, "@C0 来到码头。");
    list = addOpeningEventTag(list, 0, 0, { name: "C0", level: 3 });
    list = addOpeningEventTag(list, 0, 0, { name: "C1001", level: 5 });
    list = updateOpeningEventTag(list, 0, 0, 1, { level: 12 });
    assert.equal(list[0]!.events[0]!.tags[1]!.level, 12);

    const payload = serializeOpeningsDraft(list);
    assert.deepEqual(payload, [
      {
        id: "opening-1",
        title: "开局",
        prose: "正文内容",
        events: [
          {
            content: "@C0 来到码头。",
            tags: [
              { name: "C0", level: 3 },
              { name: "C1001", level: 12 },
            ],
          },
        ],
      },
    ]);

    list = removeOpeningEventTag(list, 0, 0, 0);
    assert.equal(list[0]!.events[0]!.tags.length, 1);
    list = removeOpeningEvent(list, 0, 0);
    assert.equal(list[0]!.events.length, 0);
  });
});

describe("openings-model: 校验、脏态与序列化", () => {
  it("拒绝空白/重复 ID、空标题、空正文、空事件内容与越界 TAG 等级", () => {
    const dup = [
      { id: "a", title: "一", summary: "", prose: "正文一", events: [] },
      { id: " a ", title: "二", summary: "", prose: "正文二", events: [] },
    ];
    const dupCheck = validateOpeningsDraft(dup);
    assert.equal(dupCheck.ok, false);
    assert.match(dupCheck.errors[0]!, /ID 重复/);

    const bad = [
      {
        id: "   ",
        title: "   ",
        summary: "",
        prose: "",
        events: [{ content: "  ", tags: [{ name: "", level: 20 }] }],
      },
    ];
    const badCheck = validateOpeningsDraft(bad);
    assert.equal(badCheck.ok, false);
    assert.ok(badCheck.errors.some((e) => e.includes("ID 不能为空白")));
    assert.ok(badCheck.errors.some((e) => e.includes("标题不能为空白")));
    assert.ok(badCheck.errors.some((e) => e.includes("正文不能为空白")));
    assert.ok(badCheck.errors.some((e) => e.includes("事件内容不能为空白")));
    assert.ok(badCheck.errors.some((e) => e.includes("名称不能为空白")));
    assert.ok(badCheck.errors.some((e) => e.includes("1–19")));
    assert.throws(() => serializeOpeningsDraft(bad));
  });

  it("脏态比对与省略空可选字段的序列化", () => {
    const initial = normalizeOpeningsList([
      { id: "intro", title: "序幕", prose: "第一段。\n第二段。", events: [{ content: "广播事件" }] },
    ]);
    const snap = snapshotOpeningsDraft(initial);
    assert.equal(isOpeningsDirty(initial, snap), false);

    const changed = updateOpeningDraft(initial, 0, { summary: "简介" });
    assert.equal(isOpeningsDirty(changed, snap), true);

    assert.deepEqual(serializeOpeningsDraft(initial), [
      {
        id: "intro",
        title: "序幕",
        prose: "第一段。\n第二段。",
        events: [{ content: "广播事件" }],
      },
    ]);
  });

  it("openingPreviewText：优先使用 summary，否则截取首段并加省略号", () => {
    assert.equal(openingPreviewText({ summary: "简短说明", prose: "长正文" }), "简短说明");
    assert.equal(openingPreviewText({ prose: "\n\n第一行正文\n第二行正文" }), "第一行正文");
    assert.equal(openingPreviewText({ prose: "甲乙丙丁戊己庚" }, 4), "甲乙丙丁…");
    assert.equal(openingPreviewText(null), "");
  });
});
