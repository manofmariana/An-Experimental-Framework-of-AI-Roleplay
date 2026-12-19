/**
 * HTTP envelope 集成测试：真实 HTTP（serverHarness + fetch）逐端点验证统一 envelope
 * {ok:true,data} / {ok:false,error:{code,message,details?}} 与状态码矩阵
 * （400 BAD_JSON/VALIDATION_ERROR、404 UNKNOWN_ENDPOINT/RUN_NOT_FOUND/CHARACTER_NOT_FOUND/
 * WORLD_SET_NOT_FOUND/LEGACY_RUN_UNSUPPORTED、405 METHOD_NOT_ALLOWED+Allow、
 * 409 SESSION_ACTIVE、500 INTERNAL_ERROR/RUN_CORRUPT）。
 * 另证：HTTP mutation 成功 → WS 客户端恰收一条 transition；失败 → 无广播。
 * 全部资源目录经 harness 注入临时根，不触碰真实用户数据。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { SAVE_SCHEMA_VERSION } from "../src/truth/saveSchema.js";
import { ACTION_TYPE_CHILDREN, SKILL_TYPE_CHILDREN, TEST_VARS_TEMPLATE_RAW } from "./builders/index.js";
import { textResult } from "./fakes/deferredChatPort.js";
import { serverHarness, type ServerHarness } from "./harness/server.js";

interface ApiReply {
  status: number;
  allow: string | null;
  json: { ok: boolean; data?: never; error?: { code: string; message: string; details?: unknown } };
}

async function callApi(
  port: number,
  method: string,
  path_: string,
  body?: unknown,
  rawBody?: string,
): Promise<ApiReply> {
  const hasBody = body !== undefined || rawBody !== undefined;
  const resp = await fetch(`http://127.0.0.1:${port}${path_}`, {
    method,
    ...(hasBody ? { headers: { "Content-Type": "application/json" } } : {}),
    ...(hasBody ? { body: rawBody ?? JSON.stringify(body) } : {}),
  });
  const json = (await resp.json()) as ApiReply["json"];
  return { status: resp.status, allow: resp.headers.get("allow"), json };
}

function okData<T>(reply: ApiReply): T {
  assert.equal(reply.json.ok, true, `应成功: ${JSON.stringify(reply.json)}`);
  return reply.json.data as T;
}

function failCode(reply: ApiReply, status: number, code: string): void {
  assert.equal(reply.status, status, `状态码: ${JSON.stringify(reply.json)}`);
  assert.equal(reply.json.ok, false);
  assert.equal(reply.json.error?.code, code);
  assert.ok(typeof reply.json.error?.message === "string" && reply.json.error.message.length > 0);
}

/** 造一个可读取产物的最小 Generation（七文件名齐备；本组用例只读 events 内容）。 */
function mkRun(runsDir: string, id: string): void {
  const gen = path.join(runsDir, id, "generations", "000001");
  fs.mkdirSync(gen, { recursive: true });
  fs.writeFileSync(path.join(runsDir, id, "CURRENT"), "000001");
  const shell = (value: unknown) => ({ value, tags: [] });
  fs.writeFileSync(
    path.join(gen, "events.json"),
    JSON.stringify({ events: [{ id: shell("evt_1"), t: shell(0), seq: shell(1), kind: shell("world"), content: shell("测试事件") }] }),
  );
  fs.writeFileSync(path.join(gen, "world.json"), JSON.stringify({ world: {} }));
  fs.writeFileSync(path.join(gen, "characters.json"), JSON.stringify({ characters: {} }));
  fs.writeFileSync(path.join(gen, "archive.json"), JSON.stringify({ entries: [] }));
  fs.writeFileSync(path.join(gen, "lores.json"), JSON.stringify({ entries: [] }));
  fs.writeFileSync(path.join(gen, "prompts.json"), JSON.stringify({}));
  fs.writeFileSync(
    path.join(gen, "sys.json"),
    JSON.stringify({ schema_version: SAVE_SCHEMA_VERSION, pipeline: { seq: 1, current: null } }),
  );
}

describe("HTTP envelope：未知端点 / 405 / 静态回落", () => {
  it("未知路径 → 404 UNKNOWN_ENDPOINT；已知路径未知方法 → 405 + Allow", async (t) => {
    const h = await serverHarness(t);
    failCode(await callApi(h.port, "GET", "/api/nope"), 404, "UNKNOWN_ENDPOINT");
    failCode(await callApi(h.port, "POST", "/api/config", {}), 405, "METHOD_NOT_ALLOWED");
    const reply = await callApi(h.port, "DELETE", "/api/sessions");
    failCode(reply, 405, "METHOD_NOT_ALLOWED");
    assert.equal(reply.allow, "GET");
    const cfg = await callApi(h.port, "POST", "/api/config", {});
    assert.ok(cfg.allow!.includes("GET") && cfg.allow!.includes("PUT"));
    // 非 /api 路径不走 envelope（静态服务）
    const resp = await fetch(`http://127.0.0.1:${h.port}/no-such-page`);
    assert.equal(resp.status, 404);
  });
});

describe("config 域（ConfigStateView + settings patch 事务）", () => {
  it("GET 返回脱敏 ConfigStateView；PUT patch 带并发闸；BAD_JSON / VALIDATION_ERROR / CONFIG_REVISION_CONFLICT", async (t) => {
    const h = await serverHarness(t);
    // GET：无 legacy config.json → 空三资源视图（不触发迁移）
    const empty = okData<{ secrets: unknown; presets: unknown[]; settings: { configRevision: number } }>(
      await callApi(h.port, "GET", "/api/config"),
    );
    assert.deepEqual(empty.secrets, {});
    assert.deepEqual(empty.presets, []);
    assert.equal(empty.settings.configRevision, 0);
    assert.ok(!fs.existsSync(h.configFile), "无 config.json 时不产生迁移");

    // PUT：非法 JSON → 400 BAD_JSON
    failCode(await callApi(h.port, "PUT", "/api/config", undefined, "{bad"), 400, "BAD_JSON");
    // PUT：缺 baseConfigRevision / 旧整文件形状 / 非法值 → 400 VALIDATION_ERROR
    failCode(await callApi(h.port, "PUT", "/api/config", { proseWindowTurns: 9 }), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "PUT", "/api/config", { model: "m-test", baseConfigRevision: 0 }), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "PUT", "/api/config", { gmIntervalCycles: 0, baseConfigRevision: 0 }), 400, "VALIDATION_ERROR");
    // PUT：解析不出（未绑定 preset）→ 400 VALIDATION_ERROR（CONFIG_INVALID 映射），零落盘
    failCode(
      await callApi(h.port, "PUT", "/api/config", { proseWindowTurns: 9, baseConfigRevision: 0 }),
      400,
      "VALIDATION_ERROR",
    );
    assert.ok(!fs.existsSync(h.dirs.settingsFile), "解析失败不得落盘");
  });

  it("legacy config.json 经 GET 触发迁移：视图脱敏 + .bak + 后续 patch/冲突矩阵", async (t) => {
    const h = await serverHarness(t);
    const legacy = {
      _说明: "注释",
      api_key: "sk-integ-abcdef123456",
      model: "m-top",
      memory: { prose_window_turns: 7 },
      gm_interval_cycles: 4,
    };
    fs.writeFileSync(h.configFile, JSON.stringify(legacy), "utf8");

    const view = okData<{
      secrets: { deepseek: { id: string; maskedValue: string; active: boolean }[] };
      presets: { id: string }[];
      settings: { configRevision: number; proseWindowTurns?: number; agentPresets?: Record<string, string> };
    }>(await callApi(h.port, "GET", "/api/config"));
    // 迁移落盘：原文件消失 + .bak 保留
    assert.ok(!fs.existsSync(h.configFile));
    assert.ok(fs.existsSync(`${h.configFile}.migrated.bak`));
    assert.equal(view.settings.configRevision, 0);
    assert.equal(view.settings.proseWindowTurns, 7);
    assert.deepEqual(view.presets.map((p) => p.id), ["migrated-default"]);
    assert.deepEqual(view.settings.agentPresets, {
      character: "migrated-default",
      gm: "migrated-default",
      prose: "migrated-default",
      skill: "migrated-default",
    });
    assert.equal(view.secrets.deepseek[0]!.maskedValue, "****3456");

    // PUT patch 成功 → 200 + 新 revision + 脱敏视图
    const saved = okData<{ configRevision: number; view: { settings: { gmIntervalCycles?: number } } }>(
      await callApi(h.port, "PUT", "/api/config", { gmIntervalCycles: 5, baseConfigRevision: 0 }),
    );
    assert.equal(saved.configRevision, 1);
    assert.equal(saved.view.settings.gmIntervalCycles, 5);
    // 版本冲突 → 409 CONFIG_REVISION_CONFLICT（details 附双值）
    const conflict = await callApi(h.port, "PUT", "/api/config", { gmIntervalCycles: 6, baseConfigRevision: 0 });
    failCode(conflict, 409, "CONFIG_REVISION_CONFLICT");
    assert.deepEqual(conflict.json.error?.details, { baseConfigRevision: 0, currentConfigRevision: 1 });

    // 无明文泄漏：全部公共响应不含原始 key
    for (const path_ of ["/api/config", "/api/secrets", "/api/presets"]) {
      const resp = await fetch(`http://127.0.0.1:${h.port}${path_}`);
      assert.ok(!(await resp.text()).includes("sk-integ-abcdef123456"), `${path_} 不得含明文 key`);
    }

    // WS snapshot 同样不含明文 key（配置不进入会话下行载荷）
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-cfg" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    assert.ok(!JSON.stringify(snapshot).includes("sk-integ-abcdef123456"), "WS snapshot 不得含明文 key");
    ws.close();
  });

  it("secrets.json 损坏（故障注入）→ 500 INTERNAL_ERROR", async (t) => {
    const h = await serverHarness(t);
    fs.mkdirSync(path.dirname(h.dirs.secretsFile), { recursive: true });
    fs.writeFileSync(h.dirs.secretsFile, "{bad json", "utf8");
    failCode(await callApi(h.port, "GET", "/api/config"), 500, "INTERNAL_ERROR");
  });
});

describe("secrets 域（端点矩阵）", () => {
  /** 迁移出可操作基线（绑定 migrated-default + 一条 active key），返回当前 revision。 */
  async function seedViaLegacy(h: ServerHarness, key = "sk-seed-aaaa9999"): Promise<number> {
    fs.writeFileSync(h.configFile, JSON.stringify({ api_key: key, model: "m" }), "utf8");
    const view = okData<{ settings: { configRevision: number } }>(await callApi(h.port, "GET", "/api/config"));
    return view.settings.configRevision;
  }

  it("write/activate/rotate/rename/delete + 状态码矩阵 + view 403", async (t) => {
    const h = await serverHarness(t);
    let rev = await seedViaLegacy(h);

    // write：新 key（inactive）
    const written = okData<{ configRevision: number; view: { secrets: { deepseek: { id: string; active: boolean; maskedValue: string }[] } } }>(
      await callApi(h.port, "POST", "/api/secrets", { kind: "deepseek", value: "sk-second-bbbb8888", label: "备", baseConfigRevision: rev }),
    );
    rev = written.configRevision;
    const records = written.view.secrets.deepseek;
    assert.equal(records.length, 2);
    const second = records.find((r) => r.maskedValue === "****8888")!;
    assert.equal(second.active, false);

    // activate 第二把 → active 切换
    const act = okData<{ configRevision: number; view: { secrets: { deepseek: { id: string; active: boolean }[] } } }>(
      await callApi(h.port, "POST", `/api/secrets/deepseek/${second.id}/activate`, { baseConfigRevision: rev }),
    );
    rev = act.configRevision;
    assert.equal(act.view.secrets.deepseek.find((r) => r.id === second.id)!.active, true);

    // rotate：激活当前 active 的下一条（循环回第一把）
    const rot = okData<{ configRevision: number; view: { secrets: { deepseek: { id: string; active: boolean }[] } } }>(
      await callApi(h.port, "POST", `/api/secrets/deepseek/${second.id}/rotate`, { baseConfigRevision: rev }),
    );
    rev = rot.configRevision;
    assert.equal(rot.view.secrets.deepseek.find((r) => r.id === second.id)!.active, false);

    // rename
    const ren = okData<{ configRevision: number; view: { secrets: { deepseek: { id: string; label: string }[] } } }>(
      await callApi(h.port, "POST", `/api/secrets/deepseek/${second.id}/rename`, { label: "备用钥匙", baseConfigRevision: rev }),
    );
    rev = ren.configRevision;
    assert.equal(ren.view.secrets.deepseek.find((r) => r.id === second.id)!.label, "备用钥匙");

    // GET state：掩码，无明文
    const state = await fetch(`http://127.0.0.1:${h.port}/api/secrets`);
    const stateText = await state.text();
    assert.ok(!stateText.includes("sk-second-bbbb8888"));
    assert.ok(stateText.includes("****8888"));

    // view：allowKeysExposure 未开启 → 403 FORBIDDEN
    failCode(await callApi(h.port, "GET", `/api/secrets/deepseek/${second.id}/view`), 403, "FORBIDDEN");

    // 404：不存在的 id
    failCode(await callApi(h.port, "POST", `/api/secrets/deepseek/nope/activate`, { baseConfigRevision: rev }), 404, "SECRET_NOT_FOUND");
    // 409：旧 revision
    failCode(await callApi(h.port, "POST", `/api/secrets/deepseek/${second.id}/activate`, { baseConfigRevision: 0 }), 409, "CONFIG_REVISION_CONFLICT");
    // 400：非法 kind / 缺字段
    failCode(await callApi(h.port, "POST", "/api/secrets", { kind: "bad kind", value: "sk-x", label: "l", baseConfigRevision: rev }), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "POST", "/api/secrets", { kind: "deepseek", label: "l", baseConfigRevision: rev }), 400, "VALIDATION_ERROR");

    // delete：删 inactive 的第二把
    const del = okData<{ configRevision: number; view: { secrets: { deepseek: { id: string }[] } } }>(
      await callApi(h.port, "DELETE", `/api/secrets/deepseek/${second.id}`, { baseConfigRevision: rev }),
    );
    assert.equal(del.view.secrets.deepseek.length, 1);
  });

  it("删除最后一把 key → 400（CONFIG_INVALID 映射），secrets.json 原样", async (t) => {
    const h = await serverHarness(t);
    const rev = await seedViaLegacy(h);
    const before = fs.readFileSync(h.dirs.secretsFile, "utf8");
    failCode(
      await callApi(h.port, "DELETE", "/api/secrets/deepseek/migrated-1", { baseConfigRevision: rev }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(fs.readFileSync(h.dirs.secretsFile, "utf8"), before);
  });
});

describe("presets 域（端点矩阵）", () => {
  it("save（id 缺省 = 新建）/duplicate/delete；绑定中拒删 409 PRESET_IN_USE；404/409/400", async (t) => {
    const h = await serverHarness(t);
    fs.writeFileSync(h.configFile, JSON.stringify({ api_key: "sk-preset-cccc7777", model: "m" }), "utf8");
    let rev = okData<{ settings: { configRevision: number } }>(await callApi(h.port, "GET", "/api/config")).settings.configRevision;

    // GET 列表：迁移产物
    const list = okData<{ id: string }[]>(await callApi(h.port, "GET", "/api/presets"));
    assert.deepEqual(list.map((p) => p.id), ["migrated-default"]);

    // save：新建（id 缺省由服务端生成）
    const saved = okData<{ configRevision: number; view: { presets: { id: string; name: string }[] } }>(
      await callApi(h.port, "POST", "/api/presets", {
        preset: { name: "第二预设", provider: "deepseek", baseUrl: "https://api2.example.com", model: "m2", secretKind: "deepseek" },
        baseConfigRevision: rev,
      }),
    );
    rev = saved.configRevision;
    assert.equal(saved.view.presets.length, 2);
    const created = saved.view.presets.find((p) => p.name === "第二预设")!;
    assert.ok(created.id.length > 0);

    // duplicate migrated-default
    const dup = okData<{ configRevision: number; view: { presets: { id: string; name: string }[] } }>(
      await callApi(h.port, "POST", "/api/presets/migrated-default/duplicate", { baseConfigRevision: rev }),
    );
    rev = dup.configRevision;
    const copy = dup.view.presets.find((p) => p.name === "migrated-default (副本)")!;
    assert.ok(copy);

    // delete 绑定中的 migrated-default → 409 PRESET_IN_USE
    failCode(await callApi(h.port, "DELETE", "/api/presets/migrated-default", { baseConfigRevision: rev }), 409, "PRESET_IN_USE");
    // delete 未绑定的副本 → 200
    const del = okData<{ configRevision: number; view: { presets: { id: string }[] } }>(
      await callApi(h.port, "DELETE", `/api/presets/${copy.id}`, { baseConfigRevision: rev }),
    );
    rev = del.configRevision;
    assert.ok(!del.view.presets.some((p) => p.id === copy.id));
    assert.ok(!fs.existsSync(path.join(h.dirs.presetsDir, `${copy.id}.json`)));

    // 404：duplicate/delete 不存在的 id
    failCode(await callApi(h.port, "POST", "/api/presets/nope/duplicate", { baseConfigRevision: rev }), 404, "PRESET_NOT_FOUND");
    failCode(await callApi(h.port, "DELETE", "/api/presets/nope", { baseConfigRevision: rev }), 404, "PRESET_NOT_FOUND");
    // 409：旧 revision
    failCode(await callApi(h.port, "DELETE", `/api/presets/${created.id}`, { baseConfigRevision: 0 }), 409, "CONFIG_REVISION_CONFLICT");
    // 400：preset 载荷非法
    failCode(await callApi(h.port, "POST", "/api/presets", { preset: { name: "x" }, baseConfigRevision: rev }), 400, "VALIDATION_ERROR");
  });
});

describe("world / characters 域", () => {
  it("worlds 列表 / world 读取 / WORLD_SET_NOT_FOUND / PUT note / 未知文件名 404", async (t) => {
    const h = await serverHarness(t);
    const worlds = okData<{ sets: string[] }>(await callApi(h.port, "GET", "/api/worlds"));
    assert.deepEqual(worlds.sets, ["w"]);
    const world = okData<{ lorebook: unknown; books: string[]; lorebooks: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/world?set=w"),
    );
    assert.ok(Array.isArray(world.lorebook));
    assert.deepEqual(world.books, ["default"]);
    assert.ok(Array.isArray(world.lorebooks["default"]));
    failCode(await callApi(h.port, "GET", "/api/world?set=nope"), 404, "WORLD_SET_NOT_FOUND");
    // setting/tone-card 已删除（静态文本内嵌进提示词模板）：文件名不再合法
    failCode(await callApi(h.port, "PUT", "/api/world/setting?set=w", { content: "改写后的设定\n" }), 404, "UNKNOWN_ENDPOINT");
    const saved = okData<{ note: string }>(
      await callApi(h.port, "PUT", "/api/world/lorebook?set=w", []),
    );
    assert.equal(saved.note, "已保存，修改在新会话生效");
    failCode(await callApi(h.port, "PUT", "/api/world/bogus?set=w", { content: "x" }), 404, "UNKNOWN_ENDPOINT");
  });

  it("多世界书 CRUD 端点与活跃会话 GET /api/session/state/lore", async (t) => {
    const h = await serverHarness(t);
    // 无活跃会话：GET /api/session/state/lore → 404 NO_ACTIVE_SESSION
    failCode(await callApi(h.port, "GET", "/api/session/state/lore"), 404, "NO_ACTIVE_SESSION");

    // 初始列表含 default
    const initial = okData<{ books: string[]; lorebooks: Record<string, unknown[]> }>(
      await callApi(h.port, "GET", "/api/world/lorebooks?set=w"),
    );
    assert.deepEqual(initial.books, ["default"]);

    // PUT 创建并按 order + id 确定性排序
    const created = okData<{ bookId: string; entries: { id: { value: string } }[] }>(
      await callApi(h.port, "PUT", "/api/world/lorebooks/geo?set=w", [
        { id: { value: "g2", tags: [] }, content: { value: "二", tags: [] }, order: { value: 20, tags: [] } },
        { id: { value: "g1", tags: [] }, content: { value: "一", tags: [] }, order: { value: 10, tags: [] } },
      ]),
    );
    assert.equal(created.bookId, "geo");
    assert.deepEqual(created.entries.map((e) => e.id.value), ["g1", "g2"]);

    const single = okData<{ bookId: string; entries: { id: { value: string } }[] }>(
      await callApi(h.port, "GET", "/api/world/lorebooks/geo?set=w"),
    );
    assert.deepEqual(single.entries.map((e) => e.id.value), ["g1", "g2"]);

    // 非法书本 ID → 400；重复条目 ID → 400；不存在 → 404
    failCode(await callApi(h.port, "GET", "/api/world/lorebooks/bad%20id?set=w"), 400, "VALIDATION_ERROR");
    failCode(
      await callApi(h.port, "PUT", "/api/world/lorebooks/geo?set=w", [
        { id: { value: "dup", tags: [] }, content: { value: "1", tags: [] } },
        { id: { value: "dup", tags: [] }, content: { value: "2", tags: [] } },
      ]),
      400,
      "VALIDATION_ERROR",
    );
    failCode(await callApi(h.port, "GET", "/api/world/lorebooks/nope?set=w"), 404, "LOREBOOK_NOT_FOUND");

    // 重命名：冲突 → 409 LOREBOOK_CONFLICT，成功 → 200
    failCode(
      await callApi(h.port, "POST", "/api/world/lorebooks/geo/rename?set=w", { toId: "default" }),
      409,
      "LOREBOOK_CONFLICT",
    );
    const renamed = okData<{ fromId: string; toId: string }>(
      await callApi(h.port, "POST", "/api/world/lorebooks/geo/rename?set=w", { toId: "geography" }),
    );
    assert.equal(renamed.toId, "geography");

    // 启动会话后 GET /api/session/state/lore 返回档内多世界书
    await h.coordinator.execute({ type: "new_session", worldSetId: "w" });
    const sessionLore = okData<{ books: string[]; lorebooks: Record<string, { id: { value: string } }[]>; baseRevision: number }>(
      await callApi(h.port, "GET", "/api/session/state/lore"),
    );
    assert.deepEqual(sessionLore.books, ["default", "geography"]);
    assert.deepEqual(sessionLore.lorebooks["geography"]!.map((e) => e.id.value), ["g1", "g2"]);

    // 删除世界书
    const deleted = okData<{ bookId: string }>(
      await callApi(h.port, "DELETE", "/api/world/lorebooks/geography?set=w"),
    );
    assert.equal(deleted.bookId, "geography");
    failCode(await callApi(h.port, "DELETE", "/api/world/lorebooks/geography?set=w"), 404, "LOREBOOK_NOT_FOUND");
  });

  it("变量体系端点：GET 缺省空结构 / PUT 校验失败 400 零落盘 / 成功写盘 note / tags 只读", async (t) => {
    const h = await serverHarness(t);
    const packDir = path.join(h.dirs.assetsDir, "w");

    // 包内三文件齐备：GET 原样返回（harness 模板含 character 根保留名）
    const tpl = okData<{ character: { children: Record<string, unknown> } }>(
      await callApi(h.port, "GET", "/api/world/vars-template?set=w"),
    );
    assert.ok("attachtags" in tpl.character.children);
    failCode(await callApi(h.port, "GET", "/api/world/tags?set=w"), 404, "UNKNOWN_ENDPOINT");
    assert.deepEqual(await callApi(h.port, "GET", "/api/world/vars-tags?set=w").then(okData), {
      world: {},
      character: {},
    });

    // 缺文件：GET 回缺省空结构（模板 = 最小保留名 / 附加 = 空双根）
    fs.rmSync(path.join(packDir, "vars-template.json"));
    fs.rmSync(path.join(packDir, "vars-tags.json"));
    const emptyTpl = okData<{ world: unknown; character: { children: Record<string, unknown> }; types: unknown }>(
      await callApi(h.port, "GET", "/api/world/vars-template?set=w"),
    );
    assert.deepEqual(emptyTpl.world, { children: {} });
    assert.ok("attachtags" in emptyTpl.character.children && "has_tag" in emptyTpl.character.children);
    assert.deepEqual(emptyTpl.types, {});
    assert.deepEqual(await callApi(h.port, "GET", "/api/world/vars-tags?set=w").then(okData), {
      world: {},
      character: {},
    });
    failCode(await callApi(h.port, "GET", "/api/world/tags?set=w"), 404, "UNKNOWN_ENDPOINT");

    // PUT vars-template：character 根缺保留名 → 400 VALIDATION_ERROR 零落盘
    failCode(
      await callApi(h.port, "PUT", "/api/world/vars-template?set=w", { world: { children: {} }, character: { children: {} } }),
      400,
      "VALIDATION_ERROR",
    );
    assert.ok(!fs.existsSync(path.join(packDir, "vars-template.json")), "校验失败不得落盘");

    // PUT vars-template：合法（缺省空结构原样回写）→ note + 创建文件 + GET 可读
    const savedTpl = okData<{ note: string }>(
      await callApi(h.port, "PUT", "/api/world/vars-template?set=w", emptyTpl),
    );
    assert.equal(savedTpl.note, "已保存，修改在新会话生效");
    assert.ok(fs.existsSync(path.join(packDir, "vars-template.json")), "PUT 创建缺文件");

    // PUT vars-tags：路径不在模板中 → 400 零落盘
    failCode(
      await callApi(h.port, "PUT", "/api/world/vars-tags?set=w", {
        world: { children: { nosuch: { tags: [{ name: "x", level: 1 }] } } },
        character: {},
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.ok(!fs.existsSync(path.join(packDir, "vars-tags.json")), "校验失败不得落盘");

    // PUT vars-tags：合法（character 根 attachtags 整型条目）→ note + 写盘
    const savedTags = okData<{ note: string }>(
      await callApi(h.port, "PUT", "/api/world/vars-tags?set=w", {
        world: {},
        character: { children: { attachtags: { tags: [{ name: "aud", level: 2 }] } } },
      }),
    );
    assert.equal(savedTags.note, "已保存，修改在新会话生效");
    const roundTrip = okData<{ character: { children: Record<string, unknown> } }>(
      await callApi(h.port, "GET", "/api/world/vars-tags?set=w"),
    );
    assert.deepEqual(roundTrip.character.children.attachtags, { tags: [{ name: "aud", level: 2 }] });

    // /api/world/tags 已不存在（GET/PUT 均 404）；旧三文件名不走新 GET
    failCode(await callApi(h.port, "PUT", "/api/world/tags?set=w", {}), 404, "UNKNOWN_ENDPOINT");
    failCode(await callApi(h.port, "GET", "/api/world/setting?set=w"), 404, "UNKNOWN_ENDPOINT");
  });

  it("characters 列表/单读/CHARACTER_NOT_FOUND/PUT 校验", async (t) => {
    const h = await serverHarness(t);
    const list = okData<{ id: string; manifest: unknown }[]>(await callApi(h.port, "GET", "/api/characters?set=w"));
    assert.deepEqual(list.map((c) => c.id), ["C0", "C1"]);
    const one = okData<{ id: string; name: string }>(await callApi(h.port, "GET", "/api/characters/C1?set=w"));
    assert.equal(one.name, "同伴");
    failCode(await callApi(h.port, "GET", "/api/characters/C999?set=w"), 404, "CHARACTER_NOT_FOUND");
    // PUT：manifest.id 与路径不一致 → 400 VALIDATION_ERROR
    failCode(
      await callApi(h.port, "PUT", "/api/characters/C1?set=w", { id: "C2" }),
      400,
      "VALIDATION_ERROR",
    );
  });
});

describe("sessions 域：产物读取错误矩阵", () => {
  it("列表 / 正常产物 / 未知产物 / RUN_NOT_FOUND / LEGACY / CORRUPT / 产物缺失", async (t) => {
    const h = await serverHarness(t);
    const runsDir = h.dirs.saveDir;
    mkRun(runsDir, "run-ok");
    // 旧平铺档（无 CURRENT）
    fs.mkdirSync(path.join(runsDir, "run-legacy"), { recursive: true });
    fs.writeFileSync(path.join(runsDir, "run-legacy", "events.json"), `{"schema_version":1,"events":[]}`);
    // CURRENT 指向的 Generation 缺 events.json
    fs.mkdirSync(path.join(runsDir, "run-no-gen", "generations", "000001"), { recursive: true });
    fs.writeFileSync(path.join(runsDir, "run-no-gen", "CURRENT"), "000001");
    // events.json 损坏
    const corruptGen = path.join(runsDir, "run-corrupt", "generations", "000001");
    fs.mkdirSync(corruptGen, { recursive: true });
    fs.writeFileSync(path.join(runsDir, "run-corrupt", "CURRENT"), "000001");
    fs.writeFileSync(path.join(corruptGen, "events.json"), "{bad json");

    const list = okData<{ active: string | null; runs: { id: string }[] }>(
      await callApi(h.port, "GET", "/api/sessions"),
    );
    assert.equal(list.active, null);
    assert.ok(list.runs.some((r) => r.id === "run-ok"));

    const events = okData<{ events: { id: { value: string } }[] }>(
      await callApi(h.port, "GET", "/api/sessions/run-ok/events"),
    );
    assert.equal(events.events[0]!.id.value, "evt_1");
    // stats 旁路产物：缺文件 = 空数组
    assert.deepEqual(okData<unknown[]>(await callApi(h.port, "GET", "/api/sessions/run-ok/stats")), []);

    failCode(await callApi(h.port, "GET", "/api/sessions/run-ok/bogus"), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "GET", "/api/sessions/nope/events"), 404, "RUN_NOT_FOUND");
    failCode(await callApi(h.port, "GET", "/api/sessions/run-legacy/events"), 404, "LEGACY_RUN_UNSUPPORTED");
    failCode(await callApi(h.port, "GET", "/api/sessions/run-no-gen/events"), 404, "RUN_NOT_FOUND");
    failCode(await callApi(h.port, "GET", "/api/sessions/run-corrupt/events"), 500, "RUN_CORRUPT");
  });

  it("rename / delete：别名写入回环、非法别名 400、不存在 404", async (t) => {
    const h = await serverHarness(t);
    mkRun(h.dirs.saveDir, "run-a");
    const renamed = await callApi(h.port, "POST", "/api/sessions/run-a/rename", { alias: "灯塔之夜" });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.json, { ok: true, data: {} });
    const list = okData<{ runs: { id: string; alias?: string }[] }>(await callApi(h.port, "GET", "/api/sessions"));
    assert.equal(list.runs.find((r) => r.id === "run-a")?.alias, "灯塔之夜");

    failCode(await callApi(h.port, "POST", "/api/sessions/nope/rename", { alias: "x" }), 404, "RUN_NOT_FOUND");
    failCode(await callApi(h.port, "POST", "/api/sessions/run-a/rename", { alias: "a/b" }), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "POST", "/api/sessions/run-a/rename", {}), 400, "VALIDATION_ERROR");
    failCode(await callApi(h.port, "DELETE", "/api/sessions/nope"), 404, "RUN_NOT_FOUND");
    const del = await callApi(h.port, "DELETE", "/api/sessions/run-a");
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(path.join(h.dirs.saveDir, "run-a")));
  });
});

describe("prompts 域", () => {
  it("placeholders 目录 200（entries 平铺 + sources 封闭枚举）；?set= 定位包内 prompts/（缺包 404；模板缺失 500）", async (t) => {
    const h = await serverHarness(t);
    // 声明式目录（全对象共享、读者无关，包基线取自包内 placeholders.json）：
    // entries = 条目名 + description + source + 段列全文；sources = source 封闭枚举清单（前端下拉候选）
    const ph = okData<{
      entries: { key: string; description: string; source?: string; segments: unknown[] }[];
      sources: string[];
    }>(await callApi(h.port, "GET", "/api/prompts/placeholders?set=w"));
    const catalog = ph.entries;
    assert.ok(catalog.length > 0);
    for (const p of catalog) {
      assert.ok(p.key.length > 0 && p.description.length > 0);
      assert.ok(Array.isArray(p.segments) && p.segments.length > 0);
      // source 二分类：键缺省 = 落盘四根；在场 = 组装源封闭枚举成员
      if (p.source !== undefined) assert.ok(ph.sources.includes(p.source), `${p.key} 的 source 应在封闭枚举内`);
    }
    assert.ok(!ph.sources.includes("vars") && !ph.sources.includes("events"), "落盘四根不占 source 枚举");
    assert.ok(catalog.some((p) => p.key === "events" && p.source === undefined), "events 条目 = 落盘根路由（无 source）");
    // 缺省包（baitan）不在 harness 资产根 → 404 WORLD_SET_NOT_FOUND
    failCode(await callApi(h.port, "GET", "/api/prompts/placeholders"), 404, "WORLD_SET_NOT_FOUND");
    // ?set=w 命中 harness 包（setupWorld 已拷入矩阵全量模板）→ 200 {templates, matrix}
    const listed = okData<{ templates: { id: string }[]; matrix: Record<string, string[]> }>(
      await callApi(h.port, "GET", "/api/prompts?set=w"),
    );
    assert.deepEqual(listed.templates.map((tpl) => tpl.id), [
      "character.decision",
      "character.upgrade",
      "secondary.decision",
      "skill.generate",
      "gm.adjudication",
      "gm.incident",
      "gm.create_character",
      "prose.render",
    ]);
    assert.deepEqual(listed.matrix, {
      character: ["decision", "upgrade"],
      secondary: ["decision"],
      skill: ["generate"],
      gm: ["adjudication", "incident", "create_character"],
      prose: ["render"],
    });
    // 不存在的包 → 404 WORLD_SET_NOT_FOUND
    failCode(await callApi(h.port, "GET", "/api/prompts?set=nope"), 404, "WORLD_SET_NOT_FOUND");
    // 包存在但无 prompts/ 模板文件 → 未预期 fs 错误映射 500（不再一律 400）
    fs.mkdirSync(path.join(h.dirs.assetsDir, "bare"), { recursive: true });
    failCode(await callApi(h.port, "GET", "/api/prompts?set=bare"), 500, "INTERNAL_ERROR");
    failCode(await callApi(h.port, "PUT", "/api/prompts/npc?set=w", { id: "npc", modules: [] }), 400, "VALIDATION_ERROR");
  });

  it("有活跃会话：GET 读档内副本、PUT 经直编通道写档内（revision 前移 + transition 广播）；gm.incident 可读写", async (t) => {
    const h = await serverHarness(t);
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    await ws.waitFor((m) => m.type === "snapshot");

    // GET 档内副本（矩阵全量齐备，与包基线同源拷入）
    const before = okData<{ templates: { id: string; modules: { key: string }[] }[]; matrix: Record<string, string[]> }>(
      await callApi(h.port, "GET", "/api/prompts"),
    ).templates;
    assert.deepEqual(before.map((tpl) => tpl.id), [
      "character.decision",
      "character.upgrade",
      "secondary.decision",
      "skill.generate",
      "gm.adjudication",
      "gm.incident",
      "gm.create_character",
      "prose.render",
    ]);
    const revisionBefore = h.coordinator.currentRevision;

    // PUT gm.incident（路径参数带点号，router 段匹配直收）：走 mutation 通道落档内副本（包基线文件不变）
    const incident = before.find((tpl) => tpl.id === "gm.incident")!;
    const edited = { ...incident, modules: [...incident.modules, { key: "added", role: "system", content: "追加模块" }] };
    const put = await callApi(h.port, "PUT", "/api/prompts/gm.incident", edited);
    assert.equal(put.status, 200);
    assert.ok((h.coordinator.currentRevision ?? 0) > (revisionBefore ?? 0), "档内写入应推进 revision");
    await ws.waitFor((m) => m.type === "transition" && m.reason === "admin_edit");

    const after = okData<{ templates: { id: string; modules: { key: string }[] }[] }>(await callApi(h.port, "GET", "/api/prompts")).templates;
    const afterIncident = after.find((tpl) => tpl.id === "gm.incident")!;
    assert.ok(afterIncident.modules.some((m) => m.key === "added"), "档内副本已更新");
    // 包基线文件未被污染
    const packRaw = JSON.parse(
      fs.readFileSync(path.join(h.dirs.assetsDir, "w", "prompts", "gm.incident.prompt.json"), "utf8"),
    ) as { modules: { key: string }[] };
    assert.ok(!packRaw.modules.some((m) => m.key === "added"), "包基线不被档内编辑污染");

    // PUT 未知占位符 → 400（档内模式同样过注册表校验）
    failCode(
      await callApi(h.port, "PUT", "/api/prompts/gm.adjudication", { id: "gm.adjudication", modules: [{ key: "m", role: "system", content: "{{nope}}" }] }),
      400,
      "VALIDATION_ERROR",
    );
    ws.close();
  });

  it("PUT placeholders 档内模式：整份替换档内目录（往返一致 + revision 前移 + 广播），机检 400 零落盘，包基线不变", async (t) => {
    const h = await serverHarness(t);
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    await ws.waitFor((m) => m.type === "snapshot");

    const got = okData<{
      entries: {
        key: string;
        description: string;
        source?: string;
        traversal?: string;
        sortBy?: unknown;
        segments: unknown[];
      }[];
    }>(await callApi(h.port, "GET", "/api/prompts/placeholders"));
    const baseCatalog = () =>
      Object.fromEntries(
        got.entries.map((e) => [
          e.key,
          {
            description: e.description,
            ...(e.source !== undefined ? { source: e.source } : {}),
            ...(e.traversal !== undefined ? { traversal: e.traversal } : {}),
            ...(e.sortBy !== undefined ? { sortBy: e.sortBy } : {}),
            segments: e.segments,
          },
        ]),
      );

    // 档内模式机检 400（空分支记号）→ 零落盘（revision 不前移）
    const emptyToken = baseCatalog();
    emptyToken["empty_token"] = {
      description: "d",
      segments: [
        { kind: "entry", pass: { template: "{events[*].content}", branches: [{ tokens: [""], template: "x" }] } },
      ],
    };
    const revisionBefore = h.coordinator.currentRevision;
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders", emptyToken), 400, "VALIDATION_ERROR");
    assert.equal(h.coordinator.currentRevision, revisionBefore, "机检失败不得推进 revision");

    // 合法整份提交（新增静态段条目 + 带 traversal/sortBy 条目）→ 200 附 revision，下一轮可见 = Store 已更新
    const catalog = baseCatalog();
    catalog["test_ph"] = { description: "测试新增", source: "timers", segments: [{ kind: "static", text: "测试文本" }] };
    catalog["test_sorted"] = {
      description: "按事件时间倒序",
      traversal: "per-placeholder",
      sortBy: { path: "events[*].t", dir: "desc" },
      segments: [{ kind: "entry", pass: { template: "{events[*].content}" } }],
    };
    const put = await callApi(h.port, "PUT", "/api/prompts/placeholders", catalog);
    assert.equal(put.status, 200);
    const data = okData<{ note: string; revision: number }>(put);
    assert.ok(data.revision > (revisionBefore ?? 0), "档内写入应推进 revision");
    await ws.waitFor((m) => m.type === "transition" && m.reason === "admin_edit");

    const after = okData<{
      entries: { key: string; description: string; traversal?: string; sortBy?: unknown }[];
    }>(await callApi(h.port, "GET", "/api/prompts/placeholders"));
    assert.ok(after.entries.some((e) => e.key === "test_ph" && e.description === "测试新增"), "档内副本往返一致");
    const sortedRow = after.entries.find((e) => e.key === "test_sorted");
    assert.equal(sortedRow?.traversal, "per-placeholder");
    assert.deepEqual(sortedRow?.sortBy, { path: "events[*].t", dir: "desc" });
    // 包基线文件未被污染
    const packRaw = JSON.parse(
      fs.readFileSync(path.join(h.dirs.assetsDir, "w", "prompts", "placeholders.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.ok(!("test_ph" in packRaw), "包基线不被档内编辑污染");
    ws.close();
  });

  it("PUT placeholders 包基线模式：写包文件新会话生效；机检 400 三连 + 未知 source 全部零落盘；未知包 404", async (t) => {
    const h = await serverHarness(t); // 不开会话 = 包基线模式
    const packFile = path.join(h.dirs.assetsDir, "w", "prompts", "placeholders.json");
    const got = okData<{
      entries: {
        key: string;
        description: string;
        source?: string;
        traversal?: string;
        sortBy?: unknown;
        segments: unknown[];
      }[];
    }>(await callApi(h.port, "GET", "/api/prompts/placeholders?set=w"));
    const baseCatalog = () =>
      Object.fromEntries(
        got.entries.map((e) => [
          e.key,
          {
            description: e.description,
            ...(e.source !== undefined ? { source: e.source } : {}),
            ...(e.traversal !== undefined ? { traversal: e.traversal } : {}),
            ...(e.sortBy !== undefined ? { sortBy: e.sortBy } : {}),
            segments: e.segments,
          },
        ]),
      );
    const fileBefore = fs.readFileSync(packFile, "utf8");

    // 机检 400 ① per-placeholder 无 sortBy 不同轴（characters[*] 轴 vs 无轴）
    const badAxis = baseCatalog();
    badAxis["bad_axis"] = {
      description: "d",
      traversal: "per-placeholder",
      segments: [
        { kind: "entry", pass: { template: "{characters[*].attachtags}" } },
        { kind: "entry", pass: { template: "{world.omen}" } },
      ],
    };
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders?set=w", badAxis), 400, "VALIDATION_ERROR");

    // 机检 400 ② 路径不到末端（world.region = 容器）
    const badPath = baseCatalog();
    badPath["bad_path"] = {
      description: "d",
      segments: [{ kind: "entry", pass: { template: "{world.region}" } }],
    };
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders?set=w", badPath), 400, "VALIDATION_ERROR");

    // 自由分支记号无需预登记 → 200 放行；先验证机检仍然拒绝空记号
    const emptyToken = baseCatalog();
    emptyToken["empty_token"] = {
      description: "d",
      segments: [
        { kind: "entry", pass: { template: "{events[*].content}", branches: [{ tokens: [""], template: "x" }] } },
      ],
    };
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders?set=w", emptyToken), 400, "VALIDATION_ERROR");

    // 未知 source（封闭枚举，zod 拦截）
    const badSource = baseCatalog();
    badSource["bad_source"] = { description: "d", source: "nope", segments: [{ kind: "static", text: "x" }] };
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders?set=w", badSource), 400, "VALIDATION_ERROR");

    // 全部失败零落盘
    assert.equal(fs.readFileSync(packFile, "utf8"), fileBefore, "机检失败不得写包文件");

    // 合法整份提交 → 200 写包文件（新会话生效）
    const catalog = baseCatalog();
    catalog["pack_added"] = { description: "包基线新增", source: "timers", segments: [{ kind: "static", text: "T" }] };
    const put = await callApi(h.port, "PUT", "/api/prompts/placeholders?set=w", catalog);
    assert.equal(put.status, 200);
    assert.match(okData<{ note: string }>(put).note, /新会话生效/);
    const packRaw = JSON.parse(fs.readFileSync(packFile, "utf8")) as Record<string, { description: string }>;
    assert.equal(packRaw["pack_added"]?.description, "包基线新增", "包基线文件已写入");

    // 未知包 → 404 WORLD_SET_NOT_FOUND
    failCode(await callApi(h.port, "PUT", "/api/prompts/placeholders?set=nope", catalog), 404, "WORLD_SET_NOT_FOUND");
  });
});

describe("HTTP mutation 与 WS transition 广播（边界联证）", () => {
  it("直编成功 → WS 恰收一条 transition（admin_edit）；直编失败 → 无广播", async (t) => {
    const h = await serverHarness(t);
    const ws = await h.connect();
    // 建会话（worldSetId=w；init 提交会先发一条 transition + snapshot 广播）
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const runId = snapshot.runId as string;
    const transitionsBefore = ws.messages.filter((m) => m.type === "transition").length;

    // 成功直编：world 加变量（snapshot.state.world 含 time 锚）
    const world = { ...(snapshot.state as { world: Record<string, unknown> }).world, hp: 42 };
    const ok = await callApi(h.port, "PUT", "/api/session/state", { world });
    assert.equal(ok.status, 200);
    assert.equal(okData<{ note: string }>(ok).note, "已保存，立即生效");
    const transition = await ws.waitFor((m) => m.type === "transition" && m.reason === "admin_edit");
    // 直编世界变量经模板 normalize 落为末端外壳 {value, tags}
    assert.deepEqual((transition.changed as { world: { hp: unknown } }).world.hp, { value: 42, tags: [] });
    const transitionsAfter = ws.messages.filter((m) => m.type === "transition").length;
    assert.equal(transitionsAfter - transitionsBefore, 1, "成功直编应恰广播一条 transition");

    // 失败直编：角色集合不一致 → 400 VALIDATION_ERROR，且无新 transition
    const bad = await callApi(h.port, "PUT", "/api/session/state", { characters: {} });
    failCode(bad, 400, "VALIDATION_ERROR");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(
      ws.messages.filter((m) => m.type === "transition").length,
      transitionsAfter,
      "失败直编不得广播",
    );

    ws.close();
  });

  it("删除进行中的会话：LLM 在途 → 409 SESSION_BUSY；空闲 → 200 {unloaded:true} 并卸载会话", async (t) => {
    // 先攻投掷 [20, 1]：玩家先手（初始派生命令 = player），便于玩家输入进入角色步挂起
    const h = await serverHarness(t, { dice: [20, 1] });
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const runId = snapshot.runId as string;

    // LLM 在途（玩家输入挂起在 fake ChatPort）：删进行中的会话 → 409 SESSION_BUSY，会话与存档都保留
    const pendingInput = h.coordinator.execute({ type: "player_input", text: "我推开门。" });
    pendingInput.catch(() => undefined);
    await ws.waitFor((m) => m.type === "agent_start");
    assert.equal(h.deferred.pendingCount, 1);
    failCode(await callApi(h.port, "DELETE", `/api/sessions/${runId}`), 409, "SESSION_BUSY");
    assert.equal(h.coordinator.currentRunId, runId);
    assert.ok(fs.existsSync(path.join(h.dirs.saveDir, runId)), "忙碌拒删不得动存档目录");

    // 停止在途 → 空闲后删进行中的会话 → 200 {unloaded:true}：会话已卸载、目录已删
    h.coordinator.stop();
    await pendingInput.catch(() => undefined);
    const unloaded: string[] = [];
    h.coordinator.hooks.onSessionUnloaded = (id) => unloaded.push(id);
    const del = await callApi(h.port, "DELETE", `/api/sessions/${runId}`);
    assert.equal(del.status, 200);
    assert.deepEqual(okData<{ unloaded: boolean }>(del), { unloaded: true });
    assert.equal(h.coordinator.currentRunId, null, "删除进行中的会话须先卸载当前会话");
    assert.deepEqual(unloaded, [runId], "卸载钩子拿到被卸载的 runId");
    assert.ok(!fs.existsSync(path.join(h.dirs.saveDir, runId)), "存档目录已删");
    const list = okData<{ active: string | null; runs: { id: string }[] }>(
      await callApi(h.port, "GET", "/api/sessions"),
    );
    assert.equal(list.active, null);
    assert.ok(!list.runs.some((r) => r.id === runId), "已删存档不再出现在列表");
    ws.close();
  });
});

describe("GET /api/sessions 世界包分组契约", () => {
  it("新会话原生（worldSetId + native）；直改档内 sys/prompts 后 modified 且域名命中", async (t) => {
    const h = await serverHarness(t);
    const ws = await h.connect();
    // 在世界包目录放置损坏的 tags.json：系统完全无视它（正常建档且判定为 native）
    fs.writeFileSync(path.join(h.dirs.assetsDir, "w", "tags.json"), "{not-valid-json!!!");
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-new" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const runId = snapshot.runId as string;

    interface RunRow {
      id: string;
      worldSetId: string;
      packStatus: string;
      modifiedDomains: string[];
    }
    const first = okData<{ active: string | null; runs: RunRow[] }>(
      await callApi(h.port, "GET", "/api/sessions"),
    );
    assert.equal(first.active, runId);
    const nativeRow = first.runs.find((r) => r.id === runId)!;
    assert.equal(nativeRow.worldSetId, "w", "补全所属世界设定集");
    assert.equal(nativeRow.packStatus, "native", "新会话档内副本与世界包一致");
    assert.deepEqual(nativeRow.modifiedDomains, []);

    // 直改档内 sys 结构件（磁盘副本）→ sys 域命中
    const runDir = path.join(h.dirs.saveDir, runId);
    const genDir = path.join(runDir, "generations", fs.readFileSync(path.join(runDir, "CURRENT"), "utf8").trim());
    const sysFile = path.join(genDir, "sys.json");
    const sys = JSON.parse(fs.readFileSync(sysFile, "utf8")) as { varsTags: { world: Record<string, unknown> } };
    sys.varsTags.world = { tags: [{ name: "额外记号", level: 1 }] };
    fs.writeFileSync(sysFile, JSON.stringify(sys));
    const afterSys = okData<{ runs: RunRow[] }>(await callApi(h.port, "GET", "/api/sessions"));
    const sysRow = afterSys.runs.find((r) => r.id === runId)!;
    assert.equal(sysRow.packStatus, "modified");
    assert.ok(sysRow.modifiedDomains.includes("sys"), `应含 sys：${JSON.stringify(sysRow.modifiedDomains)}`);

    // 直改档内 prompts 模板 → prompts 域命中
    const promptsFile = path.join(genDir, "prompts.json");
    const prompts = JSON.parse(fs.readFileSync(promptsFile, "utf8")) as {
      templates: Record<string, { modules: { content: string }[] }>;
    };
    prompts.templates["prose.render"]!.modules[0]!.content += "（测试直改）";
    fs.writeFileSync(promptsFile, JSON.stringify(prompts));
    const afterPrompts = okData<{ runs: RunRow[] }>(await callApi(h.port, "GET", "/api/sessions"));
    const promptsRow = afterPrompts.runs.find((r) => r.id === runId)!;
    assert.equal(promptsRow.packStatus, "modified");
    assert.ok(
      promptsRow.modifiedDomains.includes("prompts"),
      `应含 prompts：${JSON.stringify(promptsRow.modifiedDomains)}`,
    );

    // 新增世界包世界书 → lores 域命中
    await callApi(h.port, "PUT", "/api/world/lorebooks/extra?set=w", [
      { id: { value: "e1", tags: [] }, content: { value: "追加", tags: [] } },
    ]);
    const afterLores = okData<{ runs: RunRow[] }>(await callApi(h.port, "GET", "/api/sessions"));
    const loresRow = afterLores.runs.find((r) => r.id === runId)!;
    assert.equal(loresRow.packStatus, "modified");
    assert.ok(
      loresRow.modifiedDomains.includes("lores"),
      `应含 lores：${JSON.stringify(loresRow.modifiedDomains)}`,
    );
    ws.close();
  });
});

describe("POST /api/session/char-ops 与目标候选次级元数据", () => {
  it("无会话 404 / 非法入参 400 / create_secondary 200 并透传目标候选 / revision 冲突 409 / promote 200", async (t) => {
    const h = await serverHarness(t);

    // 1. 无活跃会话 → 404 NO_ACTIVE_SESSION
    failCode(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: 0,
        op: { op: "create_secondary", name: "野狼群", location: "loc_A", unit_count: 3 },
      }),
      404,
      "NO_ACTIVE_SESSION",
    );

    // 2. 启动会话
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w", requestId: "r-char-op" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const initRevision = snapshot.revision as number;

    // 3. 非法入参 → 400 VALIDATION_ERROR（零落盘）
    failCode(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: -1,
        op: { op: "create_secondary", name: "野狼群", location: "loc_A" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    failCode(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: initRevision,
        op: { op: "unknown_op" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(h.coordinator.currentRevision, initRevision);

    // 4. create_secondary → 200，落盘并更新 targetCandidates
    h.deferred.auto = () =>
      textResult(JSON.stringify({ name: "野狼群", unit_count: 3, reaction: 4 }));
    const created = okData<{
      cid: string;
      revision: number;
      snapshot: {
        actorView: {
          actions: {
            targetCandidates: Array<{
              cid: string;
              name: string;
              unitTier?: string;
              unitCount?: number;
              swarmMultiplier?: number;
            }>;
          };
        };
      };
    }>(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: initRevision,
        op: { op: "create_secondary", name: "野狼群", location: "loc_A", unit_count: 3, timer: 0 },
      }),
    );
    assert.match(created.cid, /^C\d+$/);
    assert.ok(created.revision > initRevision);
    const swarmCandidate = created.snapshot.actorView.actions.targetCandidates.find(
      (c) => c.cid === created.cid,
    );
    assert.ok(swarmCandidate);
    assert.equal(swarmCandidate!.unitTier, "secondary");
    assert.equal(swarmCandidate!.unitCount, 3);
    assert.equal(typeof swarmCandidate!.swarmMultiplier, "number");

    // 5. baseRevision 过期 → 409 REVISION_CONFLICT
    failCode(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: initRevision,
        op: { op: "promote", cid: created.cid },
      }),
      409,
      "REVISION_CONFLICT",
    );

    // 6. promote → 200，升级为正式角色后不再带 secondary 标记
    h.deferred.auto = () =>
      textResult(
        JSON.stringify({
          name: "银狼伙伴",
          reaction: 5,
          level: { current: 2, upgraded: 2 },
          relations: [],
          initial_memories: ["被主角驯服"],
          tools: [],
        }),
      );
    const promoted = okData<{
      cid: string;
      revision: number;
      snapshot: {
        actorView: {
          actions: {
            targetCandidates: Array<{ cid: string; name: string; unitTier?: string }>;
          };
        };
      };
    }>(
      await callApi(h.port, "POST", "/api/session/char-ops", {
        baseRevision: created.revision,
        op: { op: "promote", cid: created.cid, name: "银狼伙伴" },
      }),
    );
    assert.equal(promoted.cid, created.cid);
    assert.ok(promoted.revision > created.revision);
    const promotedCandidate = promoted.snapshot.actorView.actions.targetCandidates.find(
      (c) => c.cid === created.cid,
    );
    assert.equal(promotedCandidate?.name, "银狼伙伴");
    assert.equal(promotedCandidate?.unitTier, undefined);

    ws.close();
  });

  it("POST /api/session/generate-ops：无会话 404 / 非法入参 400 / 200 落盘与动作注入 / 409 冲突与忙碌", async (t) => {
    const h = await serverHarness(t, { dice: [20, 1] });

    // 1. 无活跃会话 → 404 NO_ACTIVE_SESSION
    failCode(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: 0,
        op: { type_name: "skill", target_path: "characters.C0.skills", spec: "火球术" },
      }),
      404,
      "NO_ACTIVE_SESSION",
    );

    // 准备带 items 与 actions 的世界包 w-gen
    h.sessions.setupWorld(
      "w-gen",
      [
        { id: "C0", name: "玩家", isPlayer: true, timer: 0, location: "loc_A" },
        { id: "C1", name: "同伴", timer: 0, location: "loc_A" },
      ],
      {
        varsTemplate: {
          ...TEST_VARS_TEMPLATE_RAW,
          world: {
            children: {
              ...TEST_VARS_TEMPLATE_RAW.world.children,
              actions: { array: { type: "action" } },
            },
          },
          character: {
            ...TEST_VARS_TEMPLATE_RAW.character,
            children: {
              ...TEST_VARS_TEMPLATE_RAW.character.children,
              items: { array: { type: "item" } },
            },
          },
          types: {
            action: { children: ACTION_TYPE_CHILDREN },
            skill: { children: SKILL_TYPE_CHILDREN },
            item: {
              children: {
                name: { valueType: "string", required: true },
                count: { valueType: "number", required: true },
                describe: "string",
              },
            },
          },
        },
      },
    );

    // 2. 启动会话
    const ws = await h.connect();
    ws.send({ type: "new_session", worldSetId: "w-gen", requestId: "r-gen-op" });
    const snapshot = await ws.waitFor((m) => m.type === "snapshot");
    const initRevision = snapshot.revision as number;

    // 3. 非法入参 → 400 VALIDATION_ERROR（零落盘）
    failCode(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: -1,
        op: { type_name: "item", target_path: "characters.C0.items", spec: "铁剑" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    failCode(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: initRevision,
        op: { type_name: "unknown_type", target_path: "characters.C0.items", spec: "铁剑" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    assert.equal(h.coordinator.currentRevision, initRevision);

    // 4. 成功生成物品并附带私有动作 → 200，revision 前进且 actorView.actions.available 包含新动作
    h.deferred.auto = () =>
      textResult(
        JSON.stringify({
          items: [
            {
              instance: { name: "信号枪", count: 1, describe: "发射照明弹" },
              action: {
                id: "flare_shot",
                name: "发射信号弹",
                description: "朝目标区域发射信号弹",
                group: false,
                inputs: [],
                stages: [{ id: "fire", scope: "once", vars: [], ops: [], notice: "{actor} 发射信号弹" }],
                notice: "{actor} 对 {target} 发射信号弹",
              },
            },
          ],
        }),
      );

    const created = okData<{
      targetPath: string;
      items: Array<{ path: string; actionId?: string }>;
      revision: number;
      snapshot: {
        actorView: {
          actions: { available: Array<{ id: string; name: string }> };
        };
      };
    }>(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: initRevision,
        op: {
          type_name: "item",
          target_path: "characters.C0.items",
          spec: "生成信号枪及发射动作",
          with_action: true,
        },
      }),
    );
    assert.equal(created.targetPath, "characters.C0.items");
    assert.equal(created.items.length, 1);
    assert.equal(created.items[0]?.path, "characters.C0.items[0]");
    assert.equal(created.items[0]?.actionId, "flare_shot");
    assert.ok(created.revision > initRevision);
    assert.ok(
      created.snapshot.actorView.actions.available.some((a) => a.id === "flare_shot"),
      "新生成的私有动作应立即进入 snapshot.actorView.actions.available",
    );

    // 5. baseRevision 过期 → 409 REVISION_CONFLICT
    failCode(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: initRevision,
        op: { type_name: "item", target_path: "characters.C0.items", spec: "短刀" },
      }),
      409,
      "REVISION_CONFLICT",
    );

    // 6. LLM 在途忙碌 → 409 SESSION_BUSY
    h.deferred.auto = null;
    const pendingInput = h.coordinator.execute({ type: "player_input", text: "观察四周。" });
    pendingInput.catch(() => undefined);
    await ws.waitFor((m) => m.type === "agent_start");
    failCode(
      await callApi(h.port, "POST", "/api/session/generate-ops", {
        baseRevision: created.revision,
        op: { type_name: "item", target_path: "characters.C0.items", spec: "短刀" },
      }),
      409,
      "SESSION_BUSY",
    );
    h.coordinator.stop();
    await pendingInput.catch(() => undefined);
    ws.close();
  });
});
