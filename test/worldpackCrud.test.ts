/**
 * 世界包 CRUD 与角色 CRUD/完整编辑 集成测试（integration 层：真实 HTTP + sessionFactory）。
 * 覆盖：
 * - POST /api/worlds 新建空包（不含 tags.json）并真实通过 createGameSession 启动新会话；
 * - POST /api/worlds 从现有包克隆；
 * - DELETE /api/worlds/:setId 无保护删光全部世界包 → GET /api/worlds 返回 { sets: [] }；
 * - POST /api/characters、PUT /api/characters/:id（tools + 自定义 vars + 私有 vars.actions）、
 *   坏私有动作 400 零落盘、DELETE /api/characters/:id。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createGameSession } from "../src/application/sessionFactory.js";
import { textResult } from "./fakes/deferredChatPort.js";
import { serverHarness } from "./harness/server.js";
import { tempDir } from "./harness/tempDir.js";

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

describe("世界包 CRUD 与空包可起跑会话", () => {
  it("POST 新建空包（无 tags.json）→ 真实起跑新会话 → 克隆 → 删空全部世界包剩 []", async (t) => {
    const h = await serverHarness(t);

    // 1. 新建空包
    const created = okData<{ id: string; sets: string[] }>(
      await callApi(h.port, "POST", "/api/worlds", { id: "blank_e2e" }),
    );
    assert.equal(created.id, "blank_e2e");
    assert.ok(created.sets.includes("blank_e2e"));

    const packDir = path.join(h.dirs.assetsDir, "blank_e2e");
    assert.equal(fs.existsSync(path.join(packDir, "tags.json")), false, "空包绝不应生成 tags.json");
    assert.ok(fs.existsSync(path.join(packDir, "player.json")));
    assert.ok(fs.existsSync(path.join(packDir, "incident.json")));
    assert.ok(fs.existsSync(path.join(packDir, "vars-template.json")));
    assert.ok(fs.existsSync(path.join(packDir, "vars-tags.json")));
    assert.ok(fs.existsSync(path.join(packDir, "lores", "default.json")));
    assert.ok(fs.existsSync(path.join(packDir, "prompts", "placeholders.json")));

    // 2. 真实用 sessionFactory 装配起跑新会话（验证空包骨架 100% 可用）
    const fakePort = { chat: async () => textResult("{}") };
    const dummyCfg = { apiKey: "k", baseURL: "http://127.0.0.1:9", model: "m", jsonMode: false };
    const runBaseDir = tempDir("ofair-blank-run-");
    const session = createGameSession(
      { character: dummyCfg, gm: dummyCfg, prose: dummyCfg, skill: dummyCfg },
      "blank-run",
      undefined,
      "blank_e2e",
      {
        assetsDir: h.dirs.assetsDir,
        baseDir: runBaseDir,
        chatPorts: { character: fakePort, secondary: fakePort, gm: fakePort, prose: fakePort, skill: fakePort },
      },
    );
    assert.ok(Object.hasOwn(session.snapshot().characters, "C0"));

    // 3. 重名创建 → 409 WORLD_SET_CONFLICT
    const conflict = await callApi(h.port, "POST", "/api/worlds", { id: "blank_e2e" });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error?.code, "WORLD_SET_CONFLICT");

    // 4. 从 blank_e2e 克隆
    const cloned = okData<{ id: string; sets: string[] }>(
      await callApi(h.port, "POST", "/api/worlds", { id: "cloned_e2e", cloneFrom: "blank_e2e" }),
    );
    assert.equal(cloned.id, "cloned_e2e");
    assert.ok(fs.existsSync(path.join(h.dirs.assetsDir, "cloned_e2e", "player.json")));

    // 5. 删光全部世界包（不做任何包保护）→ GET /api/worlds 返回 { sets: [] }
    const allSets = okData<{ sets: string[] }>(await callApi(h.port, "GET", "/api/worlds")).sets;
    assert.ok(allSets.length >= 2);
    for (const setId of allSets) {
      okData(await callApi(h.port, "DELETE", `/api/worlds/${encodeURIComponent(setId)}`));
    }
    const empty = okData<{ sets: string[] }>(await callApi(h.port, "GET", "/api/worlds"));
    assert.deepEqual(empty, { sets: [] });
  });
});

describe("角色 CRUD 与 tools / 自定义 vars / 私有 actions 完整闭环", () => {
  it("POST 自动分配 → PUT 保存 tools/vars/actions → 坏动作 400 零落盘 → DELETE", async (t) => {
    const h = await serverHarness(t);
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "char_pack" }));

    // 1. 新建角色（自动分配 CID）
    const created = okData<{ id: string; manifest: { id: string; name: string } }>(
      await callApi(h.port, "POST", "/api/characters?set=char_pack", {
        name: "守灯人",
        isPlayer: false,
        location: { name: "灯塔" },
        timer: 0,
        reaction: 1,
        level: { current: 2, upgraded: 2 },
        relations: [],
        initial_memories: ["守护灯塔"],
        vars: { attachtags: ["aud"] },
      }),
    );
    assert.equal(created.id, "C1001");
    assert.equal(created.manifest.name, "守灯人");

    // 2. 禁止创建 C0 / 禁删 C0
    const badCreate = await callApi(h.port, "POST", "/api/characters?set=char_pack", {
      id: "C0",
      name: "非法",
      isPlayer: true,
      location: { name: "x" },
      timer: 0,
      reaction: 0,
      level: { current: 1, upgraded: 1 },
      relations: [],
      initial_memories: [],
    });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.json.error?.code, "INVALID_CHARACTER_ID");

    const delC0 = await callApi(h.port, "DELETE", "/api/characters/C0?set=char_pack");
    assert.equal(delC0.status, 400);
    assert.equal(delC0.json.error?.code, "INVALID_CHARACTER_ID");

    // 3. PUT 完整保存 tools + 自定义 vars + 私有 vars.actions
    const validAction = {
      id: "signal_light",
      name: "信号点灯",
      description: "点燃灯塔发出信号",
      group: false,
      requires_target: false,
      inputs: [],
      stages: [{ ops: [{ kind: "notice", text: "灯火亮起。" }] }],
      notice: "{actor} 点亮了信号灯。",
    };
    const fullManifest = {
      id: "C1001",
      name: "守灯人",
      isPlayer: false,
      location: { name: "灯塔" },
      timer: 0,
      reaction: 1,
      level: { current: 2, upgraded: 2 },
      relations: [],
      initial_memories: ["守护灯塔"],
      tools: [{ name: "信号灯", methods: ["V"], list: ["@C0"] }],
      vars: {
        attachtags: ["aud", "vis"],
        oil: 10,
        actions: [validAction],
      },
    };
    okData(await callApi(h.port, "PUT", "/api/characters/C1001?set=char_pack", fullManifest));
    const fetched = okData<{ tools: unknown[]; vars: { oil: number; actions: { id: string }[] } }>(
      await callApi(h.port, "GET", "/api/characters/C1001?set=char_pack"),
    );
    assert.deepEqual(fetched.tools, [{ name: "信号灯", methods: ["V"], list: ["@C0"] }]);
    assert.equal(fetched.vars.oil, 10);
    assert.equal(fetched.vars.actions[0]?.id, "signal_light");

    // 4. 坏动作（重复 id / 缺必填键）→ 400 零落盘
    const badPut = await callApi(h.port, "PUT", "/api/characters/C1001?set=char_pack", {
      ...fullManifest,
      vars: {
        attachtags: ["aud"],
        oil: 999,
        actions: [validAction, { ...validAction, name: "重ID动作" }],
      },
    });
    assert.equal(badPut.status, 400);
    assert.equal(badPut.json.error?.code, "VALIDATION_ERROR");

    const afterBad = okData<{ vars: { oil: number; actions: { id: string }[] } }>(
      await callApi(h.port, "GET", "/api/characters/C1001?set=char_pack"),
    );
    assert.equal(afterBad.vars.oil, 10, "400 校验失败绝不得部分落盘");
    assert.equal(afterBad.vars.actions.length, 1);

    // 5. 删除角色
    const deleted = okData<{ deleted: string }>(
      await callApi(h.port, "DELETE", "/api/characters/C1001?set=char_pack"),
    );
    assert.equal(deleted.deleted, "C1001");
    const listAfter = okData<{ id: string }[]>(await callApi(h.port, "GET", "/api/characters?set=char_pack"));
    assert.deepEqual(listAfter.map((c) => c.id), ["C0"]);
  });
});
