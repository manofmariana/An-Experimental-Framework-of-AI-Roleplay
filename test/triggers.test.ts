import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUILTIN_TRIGGER_IDS,
  BUILTIN_TRIGGERS,
  EMPTY_TRIGGERS_RAW,
  evaluateBindingTuples,
  parseTriggersRegistry,
  triggerActiveKeyOf,
  type NormalizedTrigger,
  type TriggerDefinition,
} from "../src/vars/triggers.js";

const sh = (value: unknown) => ({ value, tags: [] as never[] });

function bindingRoots() {
  return {
    world: {
      left: [
        { key: sh("a"), val: sh(1) },
        { key: sh("b"), val: sh(2) },
        { key: sh("c"), val: sh(3) },
      ],
      right: [
        { key: sh("b"), val: sh(20) },
        { key: sh("c"), val: sh(30) },
        { key: sh("d"), val: sh(40) },
      ],
    },
    characters: {
      C0: { cid: sh("C0"), name: sh("甲"), has_tag: sh([]) },
      C1: { cid: sh("C1"), name: sh("乙"), has_tag: sh([]) },
    },
    sys: { gm_trigger: sh(false) },
  };
}

function custom(overrides: Partial<TriggerDefinition> & { id: string }): TriggerDefinition {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    branches: overrides.branches ?? [{ id: "b1", conditions: ["true"] }],
    effects: overrides.effects ?? [],
    ...(overrides.description !== undefined ? { description: overrides.description } : {}),
    ...(overrides.enabled !== undefined ? { enabled: overrides.enabled } : {}),
    ...(overrides.bindings !== undefined ? { bindings: overrides.bindings } : {}),
  };
}

function builtinOf(id: string): NormalizedTrigger {
  const found = BUILTIN_TRIGGERS.find((trigger) => trigger.id === id);
  assert.ok(found, `缺少内置触发器 ${id}`);
  return found;
}

describe("Trigger 注册表：DNF 解析与内置只读核心触发器", () => {
  it("空数组/缺省自动补齐 4 条内置只读触发器（核心分支 readonly）", () => {
    for (const raw of [EMPTY_TRIGGERS_RAW, [], undefined, null]) {
      const registry = parseTriggersRegistry(raw);
      assert.deepEqual(
        registry.triggers.map((trigger) => trigger.id),
        [...BUILTIN_TRIGGER_IDS],
      );
      assert.deepEqual(registry.builtinIds, BUILTIN_TRIGGER_IDS);
      assert.equal(registry.compiled.length, 4);
      for (const trigger of registry.triggers) {
        assert.ok(trigger.branches.some((branch) => branch.readonly === true));
        assert.equal(trigger.enabled, true);
      }
    }
    // 内置规范包含升级提醒的 ui_event 效果
    const upgrade = builtinOf("sys_upgrade_ready");
    assert.ok(upgrade.effects.some((effect) => effect.type === "ui_event"));
    assert.ok(upgrade.branches.every((branch) => branch.readonly));
  });

  it("多析取分支解析：自定义 Trigger 保留分支顺序、条件被编译、效果共享", () => {
    const registry = parseTriggersRegistry([
      custom({
        id: "t_multi",
        name: "多分支",
        branches: [
          { id: "b1", conditions: ["world.left[*]", "true"] },
          { id: "b2", conditions: ["false"] },
        ],
        effects: [{ type: "trigger_gm" }],
      }),
    ]);
    const trigger = registry.triggers.find((item) => item.id === "t_multi");
    assert.ok(trigger);
    assert.equal(trigger.branches.length, 2);
    assert.equal(trigger.branches[0]?.readonly, false);
    assert.deepEqual(trigger.branches[0]?.conditions, ["world.left[*]", "true"]);
    assert.equal(trigger.effects[0]?.type, "trigger_gm");
    const compiled = registry.compiled.find((item) => item.id === "t_multi");
    assert.equal(compiled?.branches.length, 2);
    assert.equal(compiled?.branches[0]?.compiled.length, 2);
    assert.equal(triggerActiveKeyOf("t_multi", "c=C0"), "t_multi::c=C0");
  });

  it("自定义 Trigger 必须满足形状与编译期校验（条件/效果/绑定）", () => {
    assert.throws(() => parseTriggersRegistry({ triggers: [] }), /必须是触发器定义数组/);
    assert.throws(
      () => parseTriggersRegistry([custom({ id: "t", branches: [{ conditions: [] }] })]),
      /触发器配置形状非法|分支|条件/,
    );
    assert.throws(
      () => parseTriggersRegistry([custom({ id: "t", branches: [{ conditions: ["1 +"] }] })]),
      /触发器|表达式/,
    );
    assert.throws(
      () => parseTriggersRegistry([custom({ id: "t", branches: [{ conditions: ["roll(20) > 1"] }] })]),
      /禁止包含骰子/,
    );
    assert.throws(
      () => parseTriggersRegistry([custom({ id: "t" }), custom({ id: "t" })]),
      /id 重复/,
    );
    assert.throws(
      () => parseTriggersRegistry([
        custom({
          id: "t",
          effects: [{ type: "set_var", path: "world.hp" }],
        }),
      ]),
      /set_var 需要 value 或 expr/,
    );
    assert.throws(
      () => parseTriggersRegistry([
        custom({
          id: "t",
          effects: [{ type: "remove_status", target: "c" }],
        }),
      ]),
      /remove_status 至少需要/,
    );
    assert.throws(
      () => parseTriggersRegistry([
        custom({
          id: "t",
          effects: [{ type: "ui_event", event: "${world.flag" } as never],
        }),
      ]),
      /未闭合|Trigger/,
    );
    assert.throws(
      () => parseTriggersRegistry([
        custom({
          id: "t",
          effects: [{ type: "unknown_effect" } as never],
        }),
      ]),
      /触发器配置形状非法|Invalid discriminator/,
    );
    assert.throws(
      () => parseTriggersRegistry([
        custom({
          id: "t",
          bindings: [{ var: "world", source: "world.left[*]" }],
        }),
      ]),
      /占用保留标识符/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          custom({
            id: "t",
            bindings: [
              { var: "a", source: "world.left[*]" },
              { var: "a", source: "world.right[*]" },
            ],
          }),
        ]),
      /绑定变量名重复/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          custom({
            id: "t",
            bindings: [{ var: "a", source: "world.left[?]" }],
          }),
        ]),
      /触发器|表达式/,
    );
  });
});

describe("内置只读 Trigger 防篡改", () => {
  it("删除只读核心分支 → 拒收", () => {
    const builtin = builtinOf("sys_gm_interval");
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            branches: [{ id: "custom", conditions: ["true"] }],
            effects: builtin.effects,
          },
        ]),
      /缺少只读核心分支/,
    );
  });

  it("改写只读核心分支 conditions / 取消 readonly → 拒收", () => {
    const builtin = builtinOf("sys_gm_interval");
    const core = builtin.branches[0]!;
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            branches: [{ ...core, conditions: ["sys.gm_trigger == false"] }],
            effects: builtin.effects,
          },
        ]),
      /只读核心分支条件不可修改/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            branches: [{ ...core, readonly: false }],
            effects: builtin.effects,
          },
        ]),
      /不可改为非只读/,
    );
  });

  it("篡改内置名称/绑定轴/内置效果前缀/禁用 → 拒收", () => {
    const builtin = builtinOf("sys_upgrade_ready");
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: "改名",
            branches: builtin.branches,
            effects: builtin.effects,
          },
        ]),
      /不可改名/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            bindings: [],
            branches: builtin.branches,
            effects: builtin.effects,
          },
        ]),
      /不可修改绑定轴/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            bindings: builtin.bindings,
            branches: builtin.branches,
            effects: [],
          },
        ]),
      /不可删除内置效果/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            enabled: false,
            branches: builtin.branches,
            effects: builtin.effects,
          },
        ]),
      /不可禁用/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            bindings: builtin.bindings,
            branches: builtin.branches,
            effects: [{ type: "ui_event", event: "替换" }],
          },
        ]),
      /内置效果不可修改/,
    );
  });

  it("追加自定义非只读并行分支 / 额外效果 → 放行并合并", () => {
    const builtin = builtinOf("sys_gm_interval");
    const registry = parseTriggersRegistry([
      {
        id: builtin.id,
        name: builtin.name,
        description: "自定义说明",
        branches: [
          ...builtin.branches,
          { id: "custom", conditions: ["sys.cycles_since_gm >= 3 && sys.gm_trigger == false"] },
        ],
        effects: [...builtin.effects, { type: "ui_event", event: "gm_interval_custom" }],
      },
    ]);
    const merged = registry.triggers.find((trigger) => trigger.id === builtin.id)!;
    assert.equal(merged.description, "自定义说明");
    assert.equal(merged.branches.length, 2);
    assert.equal(merged.branches[0]?.readonly, true);
    assert.deepEqual(merged.branches[0]?.conditions, ["sys.gm_trigger == true"]);
    assert.equal(merged.branches[1]?.readonly, false);
    assert.equal(merged.effects.length, 2);
    assert.equal(merged.effects[1]?.type, "ui_event");
    // 其余内置触发器仍自动补齐
    assert.equal(registry.triggers.length, 4);
  });

  it("自定义 Trigger 不得抢占保留 id/前缀，也不得把分支标为 readonly", () => {
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: "sys_gm_interval",
            name: "伪造",
            branches: [{ id: "core", conditions: ["true"] }],
            effects: [],
          },
        ]),
      /内置只读触发器/,
    );
    assert.throws(
      () =>
        parseTriggersRegistry([
          custom({
            id: "sys_custom",
          }),
        ]),
      /系统保留前缀/,
    );
    const builtin = builtinOf("sys_gm_interval");
    assert.throws(
      () =>
        parseTriggersRegistry([
          {
            id: builtin.id,
            name: builtin.name,
            branches: [...builtin.branches, { id: "x", readonly: true, conditions: ["true"] }],
            effects: builtin.effects,
          },
        ]),
      /不得将分支标记为 readonly/,
    );
  });
});

describe("跨轴等值键剪枝的绑定元组枚举", () => {
  function joinTrigger(branches: Array<{ id?: string; conditions: string[] }>) {
    const registry = parseTriggersRegistry([
      custom({
        id: "t_join",
        bindings: [
          { var: "a", source: "world.left[*]" },
          { var: "b", source: "world.right[*]" },
        ],
        branches,
      }),
    ]);
    const compiled = registry.compiled.find((item) => item.id === "t_join")!;
    return compiled;
  }

  it("a.key == b.key 连接键按哈希索引剪枝（3×3 → 2 条匹配元组）", () => {
    const compiled = joinTrigger([{ id: "b1", conditions: ["a.key == b.key", "a.val > 0"] }]);
    assert.deepEqual(compiled.equalityJoins, [
      { leftVar: "a", leftPath: ["key"], rightVar: "b", rightPath: ["key"] },
    ]);
    const tuples = evaluateBindingTuples(compiled, bindingRoots());
    assert.equal(tuples.length, 2);
    const pairs = tuples.map((tuple) => [
      (tuple.bindings["a"] as { key: { value: string } }).key.value,
      (tuple.bindings["b"] as { key: { value: string } }).key.value,
    ]);
    assert.deepEqual(pairs.sort(), [
      ["b", "b"],
      ["c", "c"],
    ]);
    assert.ok(tuples.every((tuple) => tuple.bindingKey.includes("a=") && tuple.bindingKey.includes("&b=")));
  });

  it("连接键必须被全部分支共同需要才剪枝（普通 || 分支不误剪）", () => {
    const twoBranches = joinTrigger([
      { id: "b1", conditions: ["a.key == b.key"] },
      { id: "b2", conditions: ["a.val > 1"] },
    ]);
    assert.deepEqual(twoBranches.equalityJoins, []);
    assert.equal(evaluateBindingTuples(twoBranches, bindingRoots()).length, 9);
    const orInside = joinTrigger([
      { id: "b1", conditions: ["a.key == b.key || a.val > 0"] },
    ]);
    assert.deepEqual(orInside.equalityJoins, []);
    assert.equal(evaluateBindingTuples(orInside, bindingRoots()).length, 9);
  });

  it("无绑定触发器恒返回单个空绑定元组；角色绑定以 cid 为稳定身份", () => {
    const noBindings = parseTriggersRegistry([custom({ id: "t_none" })]).compiled.find(
      (item) => item.id === "t_none",
    )!;
    assert.deepEqual(evaluateBindingTuples(noBindings, bindingRoots()), [
      { bindingKey: "", bindings: {}, bindingOwners: {} },
    ]);
    const roles = parseTriggersRegistry([
      custom({
        id: "t_chars",
        bindings: [{ var: "c", source: "characters[*]" }],
      }),
    ]).compiled.find((item) => item.id === "t_chars")!;
    const tuples = evaluateBindingTuples(roles, bindingRoots());
    assert.deepEqual(
      tuples.map((tuple) => tuple.bindingKey),
      ["c=C0", "c=C1"],
    );
    assert.ok(tuples.every((tuple) => tuple.bindingOwners["c"] === tuple.bindings["c"]));
  });

  it("ui_event 效果保留 mode / scope / lifecycle 字段", () => {
    const registry = parseTriggersRegistry([
      custom({
        id: "t_ui_mode",
        bindings: [{ var: "c", source: "characters[*]" }],
        effects: [
          {
            type: "ui_event",
            event: "shop",
            target: "c",
            mode: "persistent",
            scope: "location",
            lifecycle: "while_true",
            payload: { actor: "${c.cid}" },
          },
        ],
      }),
    ]);
    const trigger = registry.triggers.find((item) => item.id === "t_ui_mode")!;
    assert.deepEqual(trigger.effects[0], {
      type: "ui_event",
      event: "shop",
      target: "c",
      mode: "persistent",
      scope: "location",
      lifecycle: "while_true",
      payload: { actor: "${c.cid}" },
    });
    assert.throws(() =>
      parseTriggersRegistry([
        custom({
          id: "t_ui_bad_mode",
          effects: [{ type: "ui_event", event: "shop", mode: "bad" } as never],
        }),
      ]),
    );
  });
});
