/**
 * 状态栏可定制区的装配期拷入（application 套件，真实 GameSession + 临时世界包）：
 * - 新会话：世界包 statusbar.json 存在 → 结构 + 语义机检后规范化拷入 run 根；
 * - 缺文件 → 档内不建副本（= 空 zones，前端回退默认树）；
 * - 非法 → 新会话拒装（世界包错误，消息带文件路径）；
 * - 续档只读档内副本，不回读世界包（改包/删档内副本均不影响续档）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { SessionHarness } from "./harness/session.js";

const h = new SessionHarness("airp-statusbar-flow-");
const PID = process.pid;
const CHARS = [
  { id: "C0", name: "玩家", isPlayer: true, timer: 0 },
  { id: "C1", name: "同伴", timer: 0 },
];
// 玩家与同伴同地同刻 → 建会话时先攻重投各一枚骰子
const DICE = [5, 20];

/** 世界包内的 statusbar.json 路径。 */
function packFile(worldId: string): string {
  return path.join(h.assetsDir, worldId, "statusbar.json");
}

/** run 根档内副本路径。 */
function runFile(runId: string): string {
  return path.join(h.saveDir, runId, "statusbar.json");
}

const VALID_A = {
  zones: {
    side: [{ part: "card", bind: "characters.C0.name", label: "姓名" }],
    bottom: [{ part: "progress", bind: "characters.C0.level.current", label: "等级", min: 0, max: 10 }],
  },
};

describe("新会话拷入世界包 statusbar.json", () => {
  it("合法文件：规范化（缺省区补空数组）后写入 run 根", () => {
    const worldId = `w-sb-copy-${PID}`;
    h.setupWorld(worldId, CHARS);
    // 只给 side：规范化后 bottom = []
    fs.writeFileSync(
      packFile(worldId),
      JSON.stringify({ zones: { side: [{ part: "card", bind: "characters.C0.name" }] } }, null, 2) + "\n",
    );
    const runId = `run-sb-copy-${PID}`;
    h.makeSession(runId, worldId, { dice: DICE });
    assert.equal(
      fs.readFileSync(runFile(runId), "utf8"),
      JSON.stringify({ zones: { side: [{ part: "card", bind: "characters.C0.name" }], bottom: [] } }, null, 2) + "\n",
    );
  });

  it("缺文件：不创建档内副本", () => {
    const worldId = `w-sb-missing-${PID}`;
    h.setupWorld(worldId, CHARS);
    const runId = `run-sb-missing-${PID}`;
    h.makeSession(runId, worldId, { dice: DICE });
    assert.equal(fs.existsSync(runFile(runId)), false);
  });

  it("语义非法（card 绑容器）：新会话拒装，消息说明世界包与文件，且不落副本", () => {
    const worldId = `w-sb-invalid-${PID}`;
    h.setupWorld(worldId, CHARS);
    fs.writeFileSync(packFile(worldId), JSON.stringify({ zones: { side: [{ part: "card", bind: "world.region" }] } }));
    const runId = `run-sb-invalid-${PID}`;
    assert.throws(
      () => h.makeSession(runId, worldId, { dice: DICE }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /世界设定集状态栏模板非法/);
        assert.ok(err.message.includes(packFile(worldId)), "错误消息带世界包文件路径");
        assert.match(err.message, /zones\.side\[0\]/);
        return true;
      },
    );
    assert.equal(fs.existsSync(runFile(runId)), false);
  });

  it("JSON 损坏 / schema 非法：新会话同样拒装", () => {
    for (const [tag, content] of [
      ["bad-json", "{not json"],
      ["bad-schema", JSON.stringify({ zones: { top: [] } })],
    ] as const) {
      const worldId = `w-sb-${tag}-${PID}`;
      h.setupWorld(worldId, CHARS);
      fs.writeFileSync(packFile(worldId), content);
      assert.throws(
        () => h.makeSession(`run-sb-${tag}-${PID}`, worldId, { dice: DICE }),
        /世界设定集状态栏文件损坏/,
        tag,
      );
    }
  });
});

describe("续档只读档内副本（不回读世界包）", () => {
  it("建会话后改包文件，续档仍用档内副本", () => {
    const worldId = `w-sb-resume-${PID}`;
    h.setupWorld(worldId, CHARS);
    fs.writeFileSync(packFile(worldId), JSON.stringify(VALID_A, null, 2) + "\n");
    const runId = `run-sb-resume-${PID}`;
    h.makeSession(runId, worldId, { dice: DICE });
    const stored = fs.readFileSync(runFile(runId), "utf8");

    // 包基线改为另一份合法模板：续档不得回拷
    fs.writeFileSync(
      packFile(worldId),
      JSON.stringify({ zones: { side: [{ part: "text", text: "包基线已改" }] } }, null, 2) + "\n",
    );
    h.resumeSession(runId);
    assert.equal(fs.readFileSync(runFile(runId), "utf8"), stored);
  });

  it("删掉档内副本后仍不从包回拷（缺失 = 空 zones）", () => {
    const worldId = `w-sb-resume-missing-${PID}`;
    h.setupWorld(worldId, CHARS);
    fs.writeFileSync(packFile(worldId), JSON.stringify(VALID_A, null, 2) + "\n");
    const runId = `run-sb-resume-missing-${PID}`;
    h.makeSession(runId, worldId, { dice: DICE });
    fs.rmSync(runFile(runId));
    h.resumeSession(runId);
    assert.equal(fs.existsSync(runFile(runId)), false);
  });
});
