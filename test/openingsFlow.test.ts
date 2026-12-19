/**
 * 开场白全链路测试（integration 层：真实 HTTP + SessionHarness + 磁盘落盘校验）。
 * 覆盖：
 * 1. GET/PUT /api/worlds/:setId/openings（200 读写、数组/包装双形状、400 重复 ID/空正文/越界 TAG 等级零落盘、404 不存在世界包）；
 * 2. 新建会话默认选用首套开场白 → ArchiveStore 含 seq=0 kind="opening"、EventsStore 含配套初始事件、history 首项独立 turn=0、正文滑窗可见开场正文；
 * 3. 显式指定 openingId（选第 2 套）、openingId: null（无开场白）、不存在的 openingId（拒绝报错零落盘）；
 * 4. 推进若干步后回滚到早期步，seq=0 开场白与开局事件完好保留、新事件 ID 水位正常接续零冲突。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildHistory,
  lastProse,
  proseWindow,
  proseWindowFor,
  proseWindowForRound,
} from "../src/application/historyProjection.js";
import { scanEventWatermark } from "../src/truth/events.js";
import { writeOpeningsFile } from "../src/resources/worldRepository.js";
import { validateSaveSet } from "../src/truth/validation/saveSet.js";
import type { ArchiveEntry } from "../src/truth/archive.js";
import type { Event } from "../src/types.js";
import { buildEvent, buildSaveSet } from "./builders/index.js";
import { serverHarness } from "./harness/server.js";
import { SessionHarness } from "./harness/session.js";

/** 冻结快照浅拷贝为可变数组（供纯函数入参使用）。 */
const cloneArchive = (items: readonly unknown[]): ArchiveEntry[] =>
  structuredClone(items) as ArchiveEntry[];
const cloneEvents = (items: readonly unknown[]): Event[] =>
  structuredClone(items) as Event[];

interface ApiReply {
  status: number;
  json: { ok: boolean; data?: unknown; error?: { code: string; message: string } };
}

async function callApi(port: number, method: string, urlPath: string, body?: unknown): Promise<ApiReply> {
  const resp = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = (await resp.json()) as ApiReply["json"];
  return { status: resp.status, json };
}

function okData<T>(reply: ApiReply): T {
  assert.equal(reply.status, 200, `HTTP ${reply.status}: ${JSON.stringify(reply.json)}`);
  assert.equal(reply.json.ok, true, `预期 ok=true: ${JSON.stringify(reply.json)}`);
  return reply.json.data as T;
}

const SAMPLE_OPENINGS = [
  {
    id: "harbor-rain",
    title: "雨夜入港",
    summary: "暴雨笼罩白滩镇码头。",
    prose: "暴雨砸在白滩镇的栈桥上，远处的灯塔只剩一团浑浊的昏黄。",
    events: [
      {
        content: "@C0 在暴雨夜踏上白滩镇码头。",
      },
      {
        content: "@C1001 提着油灯在栈桥尽头暗中打量新来的旅人。",
        tags: [{ name: "C1001", level: 4 }],
      },
    ],
  },
  {
    id: "dawn-bell",
    title: "晨钟启程",
    summary: "第一声钟响穿过薄雾。",
    prose: "海面平静如镜，集市摊主正掀开湿润的帆布。",
    events: [
      {
        content: "@C0 在晨钟声中醒来。",
        tags: [{ name: "C0", level: 2 }],
      },
    ],
  },
];

describe("开场白 HTTP API（GET/PUT /api/worlds/:setId/openings）", () => {
  it("200 读写与数组兼容、400 非法载荷零落盘、404 不存在世界包", async (t) => {
    const h = await serverHarness(t);

    // 不存在世界包 → 404
    const missing = await callApi(h.port, "GET", "/api/worlds/no_such_pack/openings");
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error?.code, "WORLD_SET_NOT_FOUND");

    // 创建空白世界包
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "openings_pack" }));
    const openingsFile = path.join(h.dirs.assetsDir, "openings_pack", "openings.json");

    // 缺文件返回 []
    const empty = okData<{ openings: unknown[] }>(await callApi(h.port, "GET", "/api/worlds/openings_pack/openings"));
    assert.deepEqual(empty.openings, []);

    // 非法载荷 400 零落盘：重复 ID / 空正文 / 越界 TAG 等级
    const badDup = await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", {
      openings: [
        { id: "dup", title: "一", prose: "正文一" },
        { id: "dup", title: "二", prose: "正文二" },
      ],
    });
    assert.equal(badDup.status, 400);
    assert.equal(fs.existsSync(openingsFile), false);

    const badProse = await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", {
      openings: [{ id: "empty_prose", title: "空正文", prose: "   " }],
    });
    assert.equal(badProse.status, 400);
    assert.equal(fs.existsSync(openingsFile), false);

    const badTag = await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", {
      openings: [
        {
          id: "bad_tag",
          title: "越界",
          prose: "正文",
          events: [{ content: "事件", tags: [{ name: "C0", level: 20 }] }],
        },
      ],
    });
    assert.equal(badTag.status, 400);
    assert.equal(fs.existsSync(openingsFile), false);

    // 合法写入（{ openings } 包装）
    const saved = okData<{ ok: boolean; openings: typeof SAMPLE_OPENINGS; note: string }>(
      await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", { openings: SAMPLE_OPENINGS }),
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.openings.length, 2);
    assert.equal(fs.existsSync(openingsFile), true);
    const loaded = okData<{ openings: typeof SAMPLE_OPENINGS }>(
      await callApi(h.port, "GET", "/api/worlds/openings_pack/openings"),
    );
    assert.deepEqual(loaded.openings, SAMPLE_OPENINGS);

    // 合法写入（直接传数组形态）
    const single = [{ id: "solo", title: "单开场", prose: "独自踏入雾中。" }];
    okData(await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", single));
    const afterSolo = okData<{ openings: typeof single }>(
      await callApi(h.port, "GET", "/api/worlds/openings_pack/openings"),
    );
    assert.deepEqual(afterSolo.openings, single);

    // 非法载荷不覆盖已有文件
    const badOverwrite = await callApi(h.port, "PUT", "/api/worlds/openings_pack/openings", [
      { id: "bad", title: "", prose: "正文" },
    ]);
    assert.equal(badOverwrite.status, 400);
    const stillSolo = okData<{ openings: typeof single }>(
      await callApi(h.port, "GET", "/api/worlds/openings_pack/openings"),
    );
    assert.deepEqual(stillSolo.openings, single);
  });
});

describe("开场白会话落账、选择语义、滑窗衔接与回滚保留", () => {
  it("默认选首套、指定第 2 套、显式 null 与不存在 ID 拒装", () => {
    const h = new SessionHarness("ofair-openings-");
    h.setupWorld("w-openings", [
      { id: "C0", name: "主角", isPlayer: true, location: "码头" },
      { id: "C1001", name: "守灯人", location: "码头" },
    ]);
    writeOpeningsFile(path.join(h.assetsDir, "w-openings"), SAMPLE_OPENINGS);

    // 1. 省略 openingId：自动选用首套
    const s1 = h.makeSession("run-default", "w-openings", { dice: [12, 8] });
    const archive1 = s1.getArchive();
    assert.equal(archive1.length, 1);
    assert.equal(archive1[0]!.seq, 0);
    assert.equal(archive1[0]!.kind, "opening");
    assert.deepEqual(archive1[0]!.result, {
      id: "harbor-rain",
      title: "雨夜入港",
      summary: "暴雨笼罩白滩镇码头。",
      prose: "暴雨砸在白滩镇的栈桥上，远处的灯塔只剩一团浑浊的昏黄。",
    });
    const events1 = s1.getEvents();
    assert.equal(events1.length, 2);
    assert.equal(events1[0]!.id.value, "evt_1");
    assert.equal(events1[0]!.seq.value, 0);
    assert.equal(events1[0]!.kind.value, "opening");
    assert.deepEqual(events1[0]!.content.tags, []);
    assert.equal(events1[1]!.id.value, "evt_2");
    assert.deepEqual(events1[1]!.content.tags, [{ name: "C1001", level: 4 }]);

    const hist1 = buildHistory(events1, archive1, s1.getPipelineCurrent());
    assert.equal(hist1.mode, "full");
    if (hist1.mode === "full") {
      assert.equal(hist1.turns.length, 1);
      assert.equal(hist1.turns[0]!.turn, 0);
      assert.equal(hist1.turns[0]!.opening?.id, "harbor-rain");
    }
    const arch1Mutable = cloneArchive(archive1);
    assert.deepEqual(proseWindow(arch1Mutable, 5), [SAMPLE_OPENINGS[0]!.prose]);
    assert.deepEqual(proseWindowFor(arch1Mutable, "C0", 1, 5), [SAMPLE_OPENINGS[0]!.prose]);
    assert.deepEqual(proseWindowForRound(arch1Mutable, { C0: 1 }, 5), [SAMPLE_OPENINGS[0]!.prose]);
    assert.equal(lastProse(arch1Mutable), SAMPLE_OPENINGS[0]!.prose);

    // 2. 指定第 2 套 openingId
    const s2 = h.makeSession("run-second", "w-openings", { dice: [12, 8], options: { openingId: "dawn-bell" } });
    assert.equal(s2.getArchive().length, 1);
    assert.equal((s2.getArchive()[0]!.result as { id: string }).id, "dawn-bell");
    assert.equal(s2.getEvents().length, 1);
    assert.equal(s2.getEvents()[0]!.id.value, "evt_1");

    // 3. 显式 openingId: null（跳过开场白）
    const sNull = h.makeSession("run-none", "w-openings", { dice: [12, 8], options: { openingId: null } });
    assert.equal(sNull.getArchive().length, 0);
    assert.equal(sNull.getEvents().length, 0);

    // 4. 不存在的 openingId → 明确抛错拒装且零 Generation 落盘
    assert.throws(
      () => h.makeSession("run-missing", "w-openings", { dice: [12, 8], options: { openingId: "not-exists" } }),
      /开场白不存在: not-exists/,
    );
    assert.equal(fs.existsSync(path.join(h.saveDir, "run-missing", "CURRENT")), false);
  });

  it("推进后回滚：seq=0 开场白与初始事件完好保留，新事件 ID 水位正常接续", async () => {
    const h = new SessionHarness("ofair-openings-rb-");
    h.setupWorld("w-rollback", [{ id: "C0", name: "主角", isPlayer: true, location: "码头" }]);
    writeOpeningsFile(path.join(h.assetsDir, "w-rollback"), SAMPLE_OPENINGS);

    const session = h.makeSession("run-rb", "w-rollback", {
      dice: [12, 10, 10, 10, 10, 10],
      gm: [
        {
          events: [{ text: "@C0 在码头环顾四周", tags: [{ name: "C0", level: 1 }], location: "码头" }],
          narrativity: "skip",
          deltas: [],
          durations: [{ cid: "C0", span: { min: 5 } }],
          location: [],
        },
      ],
    });
    session.setPauseOptions({ everyStep: false, beforeGm: false, afterGm: true, afterProse: false });

    // 初始水位 = 2（evt_1, evt_2）
    assert.equal(scanEventWatermark(cloneEvents(session.getEvents())), 2);

    // 推进第 1 轮玩家输入 → GM（会产生新事件 evt_3，绝不能覆盖 evt_1/evt_2）
    await session.handlePlayerInput("我朝灯塔方向挥手示意。");
    const afterRound1Events = session.getEvents();
    const ids1 = afterRound1Events.map((e) => e.id.value);
    assert.ok(ids1.includes("evt_1"));
    assert.ok(ids1.includes("evt_2"));
    assert.ok(ids1.includes("evt_0003"), `新事件应从 evt_0003 接续，实得: ${ids1.join(", ")}`);
    assert.equal(new Set(ids1).size, ids1.length, "事件 ID 必须全局唯一");

    // 回滚到 seq=1（玩家刚输入、GM 尚未发生）
    session.rollbackTo(1);
    const afterRbArchive = session.getArchive();
    assert.equal(afterRbArchive.length, 1);
    assert.equal(afterRbArchive[0]!.seq, 0);
    assert.equal(afterRbArchive[0]!.kind, "opening");

    const afterRbEvents = session.getEvents();
    assert.deepEqual(
      afterRbEvents.map((e) => e.id.value),
      ["evt_1", "evt_2"],
    );

    const histAfterRb = buildHistory(afterRbEvents, afterRbArchive, session.getPipelineCurrent());
    assert.equal(histAfterRb.mode, "full");
    if (histAfterRb.mode === "full") {
      assert.equal(histAfterRb.turns[0]!.turn, 0);
      assert.equal(histAfterRb.turns[0]!.opening?.id, "harbor-rain");
      assert.equal(histAfterRb.turns[1]!.turn, 1);
      assert.equal(histAfterRb.turns[1]!.playerInput, "我朝灯塔方向挥手示意。");
    }

    // 再次验证 resume 续档后仍完整保留开场白与事件水位
    const resumed = h.resumeSession("run-rb");
    assert.equal(resumed.getArchive()[0]!.kind, "opening");
    assert.equal(scanEventWatermark(cloneEvents(resumed.getEvents())), 2);
  });

  it("validateSaveSet：放行合法 seq=0 opening，拒绝 seq=0 的非 opening 条目", () => {
    const openingEvt = buildEvent({ id: "evt_1", seq: 0 });
    openingEvt.kind = { value: "opening", tags: [] };
    const valid = buildSaveSet({
      archive: [{ seq: 0, kind: "opening", result: { id: "o1", title: "序幕", prose: "正文" } }],
      events: [openingEvt],
    });
    assert.doesNotThrow(() => validateSaveSet(valid));

    const badArchive = buildSaveSet({
      sys: {
        ...buildSaveSet().sys,
        pipeline: { seq: 1, current: { seq: 1, kind: "gm", result: null } },
      },
      archive: [{ seq: 0, kind: "gm", result: null }],
    });
    assert.throws(() => validateSaveSet(badArchive), /seq 必须为 ≥1 整数/);

    const badEvt = buildEvent({ id: "evt_1", seq: 0 });
    badEvt.kind = { value: "world", tags: [] };
    const badEvent = buildSaveSet({
      events: [badEvt],
    });
    assert.throws(() => validateSaveSet(badEvent), /seq 必须为 ≥1 整数/);
  });
});
