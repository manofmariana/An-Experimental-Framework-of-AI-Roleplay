/**
 * 世界包 4 类核心基线文件 HTTP 集成测试（integration 层：真实 HTTP + 磁盘落盘校验）。
 * 覆盖：
 * - GET/PUT /api/worlds/:setId/world-instance（含 200、baitan 外壳动作兼容、400 零落盘、与 routes 互通不覆盖）
 * - GET/PUT /api/worlds/:setId/effects（200、非法正则/缺命名捕获组 400 零落盘）
 * - GET/PUT /api/worlds/:setId/progression（200、坏路径 400 零落盘、null 删除文件禁用升级）
 * - GET/PUT /api/worlds/:setId/incident（200、保留注释、非法公式 400 零落盘）
 * - 不存在世界包 → 404 WORLD_SET_NOT_FOUND
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { serverHarness } from "./harness/server.js";

const BAITAN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "assets", "baitan");

/** 只读拷贝仓库 baitan 世界包至临时 assetsDir（不触碰真实资产）。 */
function seedBaitan(assetsDir: string): void {
  fs.cpSync(BAITAN_DIR, path.join(assetsDir, "baitan"), { recursive: true });
}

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

describe("世界包 4 类核心基线文件 HTTP API", () => {
  it("world-instance：读写 200、兼容 baitan 外壳动作、非法输入 400 零落盘、与 routes 互通不覆盖", async (t) => {
    const h = await serverHarness(t);

    // 不存在世界包 → 404
    const missing = await callApi(h.port, "GET", "/api/worlds/no_such_pack/world-instance");
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error?.code, "WORLD_SET_NOT_FOUND");

    // 克隆 baitan 验证真实 world.json（含 {value,tags} 外壳）能无损读回与原样保存
    seedBaitan(h.dirs.assetsDir);
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "core_baitan", cloneFrom: "baitan" }));
    const initial = okData<{ exists: boolean; world: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/core_baitan/world-instance"),
    );
    assert.equal(initial.exists, true);
    assert.ok(Array.isArray(initial.world["actions"]) && initial.world["actions"].length > 0);

    // 先保存通用路由，再保存 world-instance（携带 routes），再改 routes，确认两边互不覆盖
    const routeEntry = {
      shield: {
        source: "characters.{cid}.resources.HP.current",
        mode: "intercept",
        direction: "decrease",
        target: "characters.{cid}.resources.MP.current",
        threshold: "0",
      },
    };
    okData(await callApi(h.port, "PUT", "/api/worlds/core_baitan/routes", routeEntry));
    const afterRoute = okData<{ world: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/core_baitan/world-instance"),
    );
    assert.ok(afterRoute.world["routes"] !== undefined);

    const updatedWorld = {
      ...afterRoute.world,
      time: { clock: 480 },
    };
    const saved = okData<{ ok: boolean; world: Record<string, unknown> }>(
      await callApi(h.port, "PUT", "/api/worlds/core_baitan/world-instance", { world: updatedWorld }),
    );
    assert.equal(saved.ok, true);
    const routesCheck = okData<{ routes: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/core_baitan/routes"),
    );
    assert.ok(Object.hasOwn(routesCheck.routes, "shield"), "保存 world-instance 必须保留 routes");

    // 反向：再次更新 routes 必须保留 time.clock 与 actions
    okData(await callApi(h.port, "PUT", "/api/worlds/core_baitan/routes", {}));
    const afterClearRoutes = okData<{ world: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/core_baitan/world-instance"),
    );
    assert.deepEqual(afterClearRoutes.world["time"], { clock: 480 });
    assert.ok(Array.isArray(afterClearRoutes.world["actions"]) && afterClearRoutes.world["actions"].length > 0);

    // 非法时钟 → 400 零落盘
    const badClock = await callApi(h.port, "PUT", "/api/worlds/core_baitan/world-instance", {
      world: { ...updatedWorld, time: { clock: -1 } },
    });
    assert.equal(badClock.status, 400);
    assert.equal(badClock.json.error?.code, "VALIDATION_ERROR");

    // 重复动作 id → 400 零落盘
    const act = {
      id: "dup_id",
      name: "动作一",
      description: "desc",
      group: false,
      inputs: [],
      stages: [{ ops: [{ kind: "notice", text: "ok" }] }],
      notice: "notice",
    };
    const dupAction = await callApi(h.port, "PUT", "/api/worlds/core_baitan/world-instance", {
      world: { ...updatedWorld, time: { clock: 999 }, actions: [act, { ...act, name: "动作二" }] },
    });
    assert.equal(dupAction.status, 400);

    const unchanged = okData<{ world: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/core_baitan/world-instance"),
    );
    assert.deepEqual(unchanged.world["time"], { clock: 480 }, "400 校验失败绝不得落盘");
  });

  it("effects：200 落盘、非法正则/缺命名捕获组 400 零落盘", async (t) => {
    const h = await serverHarness(t);
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "fx_pack" }));

    const init = okData<{ exists: boolean; effects: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/fx_pack/effects"),
    );
    assert.equal(init.exists, false);
    assert.deepEqual(init.effects, { patterns: {} });

    const valid = {
      patterns: {
        buff: { regex: "(?<stat>[A-Za-z_]+)\\s*(?<op>[+\\-*/])\\s*(?<value>\\d+)" },
      },
    };
    okData(await callApi(h.port, "PUT", "/api/worlds/fx_pack/effects", { effects: valid }));
    const fetched = okData<{ exists: boolean; effects: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/fx_pack/effects"),
    );
    assert.equal(fetched.exists, true);
    assert.deepEqual(fetched.effects, valid);

    // 非法正则 → 400 零落盘
    const badRegex = await callApi(h.port, "PUT", "/api/worlds/fx_pack/effects", {
      patterns: { broken: { regex: "(?<stat>[)(?<op>+)(?<value>\\d+)" } },
    });
    assert.equal(badRegex.status, 400);

    // 缺少命名捕获组 → 400 零落盘
    const missingGroup = await callApi(h.port, "PUT", "/api/worlds/fx_pack/effects", {
      patterns: { bad: { regex: "(?<stat>\\w+)(?<value>\\d+)" } },
    });
    assert.equal(missingGroup.status, 400);

    const afterBad = okData<{ effects: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/fx_pack/effects"),
    );
    assert.deepEqual(afterBad.effects, valid);
  });

  it("progression：200 落盘、坏路径 400 零落盘、null 删除文件禁用升级", async (t) => {
    const h = await serverHarness(t);
    seedBaitan(h.dirs.assetsDir);
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "prog_pack", cloneFrom: "baitan" }));

    // 坏 expPath → 400 零落盘
    const bad = await callApi(h.port, "PUT", "/api/worlds/prog_pack/progression", {
      progression: {
        expPath: "characters.{cid}.not_declared_exp",
        curve: [{ untilLevel: null, perLevel: 10 }],
        pointsPerLevel: 3,
      },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error?.code, "VALIDATION_ERROR");

    // 合法更新 → 200
    const initial = okData<{ exists: boolean; progression: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/prog_pack/progression"),
    );
    assert.equal(initial.exists, true);
    const nextProg = { ...initial.progression, pointsPerLevel: 5 };
    okData(await callApi(h.port, "PUT", "/api/worlds/prog_pack/progression", { progression: nextProg }));
    const fetched = okData<{ progression: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/prog_pack/progression"),
    );
    assert.equal(fetched.progression["pointsPerLevel"], 5);

    // 传入 null → 删除 progression.json
    okData(await callApi(h.port, "PUT", "/api/worlds/prog_pack/progression", { progression: null }));
    assert.equal(fs.existsSync(path.join(h.dirs.assetsDir, "prog_pack", "progression.json")), false);
    const afterDel = okData<{ exists: boolean; progression: unknown }>(
      await callApi(h.port, "GET", "/api/worlds/prog_pack/progression"),
    );
    assert.equal(afterDel.exists, false);
    assert.equal(afterDel.progression, null);
  });

  it("incident：200 落盘、保留注释、非法公式 400 零落盘，404 包不存在", async (t) => {
    const h = await serverHarness(t);
    assert.equal((await callApi(h.port, "GET", "/api/worlds/missing/incident")).status, 404);
    assert.equal((await callApi(h.port, "GET", "/api/worlds/missing/effects")).status, 404);
    assert.equal((await callApi(h.port, "GET", "/api/worlds/missing/progression")).status, 404);

    seedBaitan(h.dirs.assetsDir);
    okData(await callApi(h.port, "POST", "/api/worlds", { id: "inc_pack", cloneFrom: "baitan" }));
    const init = okData<{ exists: boolean; incident: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/inc_pack/incident"),
    );
    assert.equal(init.exists, true);
    assert.ok(typeof init.incident["_说明"] === "string");

    // 引用未声明变量 → 400 零落盘
    const bad = await callApi(h.port, "PUT", "/api/worlds/inc_pack/incident", {
      incident: { ...init.incident, p_hit: { expr: "f * unknown_var" } },
    });
    assert.equal(bad.status, 400);

    // 合法修改（保留 _说明）
    const nextInc = {
      ...init.incident,
      d: { ...(init.incident["d"] as Record<string, unknown>), method: "absolute_diff" },
    };
    okData(await callApi(h.port, "PUT", "/api/worlds/inc_pack/incident", { incident: nextInc }));
    const fetched = okData<{ incident: Record<string, unknown> }>(
      await callApi(h.port, "GET", "/api/worlds/inc_pack/incident"),
    );
    assert.equal((fetched.incident["d"] as Record<string, unknown>)["method"], "absolute_diff");
    assert.equal(fetched.incident["_说明"], init.incident["_说明"]);
  });
});
