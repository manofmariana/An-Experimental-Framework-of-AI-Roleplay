/**
 * world-core-model.js 纯逻辑单测（unit 层：零 IO 零网络）。
 * 覆盖：world.json 时钟/公共动作/外壳/routes/time 兄弟字段保留、
 * effects.json 正则与命名捕获组校验、progression.json 启用/禁用/默认模板/曲线校验、
 * incident.json 7 段公式与注释字段保留及恢复默认标定。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_INCIDENT_CONFIG,
  createDefaultIncidentDraft,
  createDefaultProgressionDraft,
  createEffectsDraft,
  createEmptyEffectPatternDraft,
  createEmptyWorldActionDraft,
  createIncidentDraft,
  createProgressionDraft,
  createWorldInstanceDraft,
  serializeEffectsDraft,
  serializeIncidentDraft,
  serializeProgressionDraft,
  serializeWorldInstanceDraft,
  snapshotEffectsDraft,
  snapshotIncidentDraft,
  snapshotProgressionDraft,
  snapshotWorldInstanceDraft,
  syncWorldDraftRoutes,
} from "../web/views/world-core-model.js";

describe("world-core-model: world.json", () => {
  it("保留 routes、time 兄弟字段、calendars 扩展与动作外壳 tags", () => {
    const raw = {
      time: { clock: { value: 120, tags: ["sys"] }, season: "春" },
      routes: { shield: { source: "a", mode: "intercept", direction: "decrease", target: "b", threshold: "0" } },
      calendars: [{ name: "标准历", T: [] }],
      actions: [
        {
          id: { value: "attack", tags: ["combat"] },
          name: { value: "攻击", tags: [] },
          description: { value: "物理攻击", tags: [] },
          group: { value: false, tags: [] },
          inputs: [],
          stages: [{ ops: [{ kind: "notice", text: "命中" }] }],
          notice: "{actor} 攻击",
        },
      ],
    };
    const draft = createWorldInstanceDraft(raw);
    assert.equal(draft.clockText, "120");
    assert.deepEqual(draft.timeExtras, { season: "春" });
    assert.equal(draft.hasRoutesKey, true);
    assert.equal(draft.actions.length, 1);
    assert.equal(draft.actions[0]?.id, "attack");

    const snap0 = snapshotWorldInstanceDraft(draft);
    draft.clockText = "240";
    assert.notEqual(snapshotWorldInstanceDraft(draft), snap0);

    const out = serializeWorldInstanceDraft(draft);
    assert.equal(out.ok, true);
    if (!out.ok) return;
    assert.deepEqual(out.world["time"], { clock: { value: 240, tags: ["sys"] }, season: "春" });
    assert.deepEqual(out.world["routes"], raw.routes);
    assert.deepEqual(out.world["calendars"], raw.calendars);
    const savedAction = (out.world["actions"] as Record<string, unknown>[])[0]!;
    assert.deepEqual(savedAction["id"], { value: "attack", tags: ["combat"] });
  });

  it("支持新增公共动作、拒绝非法时钟与扩展 JSON 夹带受管键，并支持 syncRoutesFromWorld", () => {
    const draft = createWorldInstanceDraft({ time: { clock: 0 } });
    draft.actions.push(createEmptyWorldActionDraft(draft.actions));
    const synced = syncWorldDraftRoutes(draft, { r1: { source: "x", mode: "overflow", direction: "increase", target: "y", threshold: "10" } });
    const okRes = serializeWorldInstanceDraft(synced);
    assert.equal(okRes.ok, true);
    if (!okRes.ok) return;
    assert.ok(Array.isArray(okRes.world["actions"]) && okRes.world["actions"].length === 1);
    assert.ok(okRes.world["routes"] !== undefined);

    const badClock = serializeWorldInstanceDraft({ ...draft, clockText: "-5" });
    assert.equal(badClock.ok, false);

    const badExtras = serializeWorldInstanceDraft({ ...draft, extrasText: '{"routes":{}}' });
    assert.equal(badExtras.ok, false);

    const dupAction = createWorldInstanceDraft({ time: { clock: 0 } });
    const a1 = createEmptyWorldActionDraft([]);
    dupAction.actions.push(a1, { ...a1, name: "另一个名字" });
    const dupRes = serializeWorldInstanceDraft(dupAction);
    assert.equal(dupRes.ok, false);
  });
});

describe("world-core-model: effects.json", () => {
  it("支持 patterns 增删改、保留 groups 并拦截缺命名捕获组或坏正则", () => {
    const draft = createEffectsDraft({
      patterns: { buff: { regex: "(?<stat>\\w+)(?<op>[+\\-])(?<value>\\d+)", flags: "i" } },
      groups: { aura: { stackable: false, independentMultiplier: true } },
    });
    const snap0 = snapshotEffectsDraft(draft);
    draft.patterns.push(createEmptyEffectPatternDraft(draft.patterns));
    assert.notEqual(snapshotEffectsDraft(draft), snap0);

    const ok = serializeEffectsDraft(draft);
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.deepEqual(ok.effects["groups"], { aura: { stackable: false, independentMultiplier: true } });
    assert.equal(Object.keys(ok.effects["patterns"] as Record<string, unknown>).length, 2);

    const missingGroup = serializeEffectsDraft({
      patterns: [{ key: "bad", regex: "(?<stat>\\w+)(?<value>\\d+)", flags: "" }],
      groups: {},
    });
    assert.equal(missingGroup.ok, false);

    const badRegex = serializeEffectsDraft({
      patterns: [{ key: "bad", regex: "(?<stat>[)(?<op>+)(?<value>\\d+)", flags: "" }],
      groups: {},
    });
    assert.equal(badRegex.ok, false);
  });
});

describe("world-core-model: progression.json", () => {
  it("支持禁用返回 null、填充默认模板、脏态检测与校验", () => {
    const disabled = createProgressionDraft(null);
    assert.equal(disabled.enabled, false);
    const disRes = serializeProgressionDraft(disabled);
    assert.deepEqual(disRes, { ok: true, progression: null });

    const defDraft = createDefaultProgressionDraft();
    assert.equal(defDraft.enabled, true);
    const snap0 = snapshotProgressionDraft(defDraft);
    defDraft.pointsPerLevelText = "5";
    assert.notEqual(snapshotProgressionDraft(defDraft), snap0);
    defDraft.targets.push({
      id: "ATKP",
      label: "物攻",
      path: "characters.{cid}.stats.ATKP.origin",
      modeKind: "dice",
      modeValueText: "1d4",
    });
    const ok = serializeProgressionDraft(defDraft);
    assert.equal(ok.ok, true);
    if (!ok.ok || ok.progression === null) return;
    assert.equal(ok.progression["downgrade"], "keep");
    assert.equal(ok.progression["pointsPerLevel"], 5);

    const badCurve = createDefaultProgressionDraft();
    badCurve.curve = [
      { untilLevelText: "", perLevelText: "10" },
      { untilLevelText: "", perLevelText: "20" },
    ];
    assert.equal(serializeProgressionDraft(badCurve).ok, false);

    const badExp = createDefaultProgressionDraft();
    badExp.expPath = "stats.exp";
    assert.equal(serializeProgressionDraft(badExp).ok, false);
  });
});

describe("world-core-model: incident.json", () => {
  it("保留 _说明 与各段 _ 注释，支持恢复默认标定与 consts 校验", () => {
    const raw = {
      ...DEFAULT_INCIDENT_CONFIG,
      _说明: "自定义说明",
      d: {
        ...(DEFAULT_INCIDENT_CONFIG["d"] as Record<string, unknown>),
        method: "absolute_diff",
        log_ratio: {
          ...((DEFAULT_INCIDENT_CONFIG["d"] as Record<string, Record<string, unknown>>)["log_ratio"]),
          _: "对数注记",
        },
      },
    };
    const draft = createIncidentDraft(raw);
    assert.equal(draft.method, "absolute_diff");
    assert.equal(draft.rootNote, "自定义说明");
    assert.equal(draft.formulas["d.log_ratio"]?.note, "对数注记");

    const snap0 = snapshotIncidentDraft(draft);
    const restored = createDefaultIncidentDraft(draft);
    assert.notEqual(snapshotIncidentDraft(restored), snap0);
    assert.equal(restored.method, "log_ratio");
    assert.equal(restored.rootNote, "自定义说明");
    assert.equal(restored.formulas["d.log_ratio"]?.note, "对数注记");

    const ok = serializeIncidentDraft(restored);
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.equal(ok.incident["_说明"], "自定义说明");
    const dOut = ok.incident["d"] as Record<string, Record<string, unknown>>;
    assert.equal(dOut["log_ratio"]?.["_"], "对数注记");

    const badConsts = createDefaultIncidentDraft(draft);
    badConsts.formulas["f"]!.constsText = '{"base": "not-number"}';
    assert.equal(serializeIncidentDraft(badConsts).ok, false);
  });
});
