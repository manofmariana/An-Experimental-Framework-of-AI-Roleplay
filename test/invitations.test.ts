import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  selectPendingInvitation,
  type SchedulerCharacter,
  type StoredPendingInvitation,
} from "../src/scheduler/derive.js";

// ---------------------------------------------------------------------------
// selectPendingInvitation 单测（unit：零 Store 零 IO）
// 从各角色落盘 pendingInvitation 直接派生当前应答对象：
// contact 要求 armed=true 且邀请者在前台且目标异组；
// wake 创建即 armed，不要求邀请者在前台，检查同地/无频道/异组/pre_wake_timer > clock。
// ---------------------------------------------------------------------------

function ch(overrides?: Partial<SchedulerCharacter>): SchedulerCharacter {
  return {
    timer: 100,
    group: 0,
    location: { name: "loc" },
    isPlayer: false,
    initiative: null,
    channel: null,
    acted: false,
    pendingInvitation: null,
    ...overrides,
  };
}

function contactPending(
  contact_seq: number,
  inviter: string,
  overrides?: Partial<StoredPendingInvitation>,
): StoredPendingInvitation {
  return {
    kind: "contact",
    contact_seq,
    inviter,
    tool: "电话",
    mode: "private",
    public_cids: [],
    pre_wake_timer: null,
    armed: true,
    ...overrides,
  };
}

function wakePending(
  contact_seq: number,
  inviter: string,
  pre_wake_timer: number | null = 200,
  overrides?: Partial<StoredPendingInvitation>,
): StoredPendingInvitation {
  return {
    kind: "wake",
    contact_seq,
    inviter,
    tool: "",
    mode: null,
    public_cids: [],
    pre_wake_timer,
    armed: true,
    ...overrides,
  };
}

/** 标准在场表：邀请者 C2001（组 9）+ 受邀者若干（异组单人）。 */
function charsOf(targets: Record<string, Partial<SchedulerCharacter>>): Record<string, SchedulerCharacter> {
  return {
    C2001: ch({ group: 9 }),
    ...Object.fromEntries(Object.entries(targets).map(([cid, o]) => [cid, ch(o)])),
  };
}

describe("selectPendingInvitation：生效与过滤", () => {
  it("contact 未经 GM 不生效（armed=false）；armed=true 后待激活", () => {
    const unarmed = charsOf({ C1001: { pendingInvitation: contactPending(1, "C2001", { armed: false }) } });
    assert.equal(selectPendingInvitation(["C2001"], unarmed), null, "未 armed 不应答");
    const armed = charsOf({ C1001: { pendingInvitation: contactPending(1, "C2001", { armed: true }) } });
    assert.deepEqual(selectPendingInvitation(["C2001"], armed), {
      kind: "contact",
      contactSeq: 1,
      inviter: "C2001",
      tool: "电话",
      target: "C1001",
      mode: "private",
    });
  });

  it("邀请者不在前台 / 已删除 / 自邀 → 无 pending", () => {
    const chars = charsOf({ C1001: { pendingInvitation: contactPending(1, "C2001") } });
    assert.equal(selectPendingInvitation(["C1001"], chars), null, "邀请者不在前台");
    assert.equal(selectPendingInvitation(["C2001"], chars)?.target, "C1001");
    const noInviter = { ...chars };
    delete noInviter["C2001"];
    assert.equal(selectPendingInvitation(["C2001"], noInviter), null, "邀请者已删除");
    const selfInvite = charsOf({});
    selfInvite["C2001"] = ch({ group: 9, pendingInvitation: contactPending(1, "C2001") });
    assert.equal(selectPendingInvitation(["C2001"], selfInvite), null, "目标等于邀请者自身忽略");
  });

  it("已与邀请者同组的目标跳过；邀请者单人组（group=0）不按同组过滤", () => {
    assert.equal(
      selectPendingInvitation(["C2001"], charsOf({ C1001: { group: 9, pendingInvitation: contactPending(1, "C2001") } })),
      null,
      "目标已并入邀请者组（group=9）→ 不再是 pending",
    );
    const chars = charsOf({ C1001: { group: 5, pendingInvitation: contactPending(1, "C2001") } });
    chars["C2001"] = ch({ group: 0 });
    assert.equal(selectPendingInvitation(["C2001"], chars)?.target, "C1001");
  });
});

describe("selectPendingInvitation：contact 扩员模式透传", () => {
  it("缺省 mode=private 且不带 publicCids", () => {
    const view = selectPendingInvitation(
      ["C2001"],
      charsOf({ C1001: { pendingInvitation: contactPending(1, "C2001") } }),
    );
    assert.equal(view?.mode, "private");
    assert.equal(view !== null && "publicCids" in view, false);
  });

  it("mode=public + public_cids 随 pending 视图透传", () => {
    const pending = contactPending(1, "C2001", { mode: "public", public_cids: ["C1002"] });
    const chars = charsOf({
      C1001: { initiative: { value: 10, group: 2 }, pendingInvitation: pending },
      C1002: { initiative: { value: 20, group: 3 }, pendingInvitation: pending },
    });
    assert.deepEqual(selectPendingInvitation(["C2001"], chars), {
      kind: "contact",
      contactSeq: 1,
      inviter: "C2001",
      tool: "电话",
      target: "C1002",
      mode: "public",
      publicCids: ["C1002"],
    });
  });
});

describe("selectPendingInvitation：多目标应答顺序与多邀请排队", () => {
  it("先攻降序、同值 CID 升序；目标提交清空后轮到下一目标", () => {
    const p1 = contactPending(1, "C2001");
    const chars = charsOf({
      C1001: { initiative: { value: 10, group: 2 }, pendingInvitation: p1 },
      C1002: { initiative: { value: 20, group: 3 }, pendingInvitation: p1 },
      C1003: { initiative: { value: 20, group: 4 }, pendingInvitation: p1 },
    });
    const front = ["C2001"];
    assert.equal(selectPendingInvitation(front, chars)?.target, "C1002");
    chars["C1002"] = { ...chars["C1002"]!, pendingInvitation: null };
    assert.equal(selectPendingInvitation(front, chars)?.target, "C1003");
    chars["C1003"] = { ...chars["C1003"]!, pendingInvitation: null };
    assert.equal(selectPendingInvitation(front, chars)?.target, "C1001");
    chars["C1001"] = { ...chars["C1001"]!, pendingInvitation: null };
    assert.equal(selectPendingInvitation(front, chars), null);
  });

  it("目标含玩家：视图如实返回玩家 CID（命令分支映射归 deriveNext）", () => {
    const chars = charsOf({ C0: { isPlayer: true, pendingInvitation: contactPending(1, "C2001") } });
    assert.equal(selectPendingInvitation(["C2001"], chars)?.target, "C0");
  });

  it("多个并存 contact 确定性：按 contact_seq 升序取首条", () => {
    const chars = {
      C2001: ch({ group: 9 }),
      C2002: ch({ group: 8 }),
      C1001: ch({ pendingInvitation: contactPending(1, "C2001") }),
      C1002: ch({ pendingInvitation: contactPending(2, "C2002") }),
    };
    const front = ["C2001", "C2002"];
    assert.equal(selectPendingInvitation(front, chars)?.contactSeq, 1);
    chars["C1001"] = { ...chars["C1001"]!, pendingInvitation: null };
    assert.equal(selectPendingInvitation(front, chars)?.contactSeq, 2);
  });
});

describe("selectPendingInvitation：wake（创建即 armed、同地/后台/无频道/非当前组过滤）", () => {
  const wakeChars = (overrides: Partial<SchedulerCharacter> = {}) =>
    charsOf({
      C1001: {
        timer: 200,
        location: { name: "loc" },
        pendingInvitation: wakePending(1, "C2001", 200),
        ...overrides,
      },
    });

  it("wake 创建即 armed（无需 GM），不要求邀请者在前台", () => {
    assert.deepEqual(selectPendingInvitation([], wakeChars(), 100), {
      kind: "wake",
      contactSeq: 1,
      inviter: "C2001",
      tool: "",
      target: "C1001",
      preWakeTimer: 200,
    });
  });

  it("过滤：不同地 / 唤醒前非后台 / 当前组 / 持频道 / 无唤醒", () => {
    assert.equal(selectPendingInvitation([], wakeChars({ location: { name: "elsewhere" } }), 100), null, "不同地");
    assert.equal(
      selectPendingInvitation([], wakeChars({ pendingInvitation: wakePending(1, "C2001", 50) }), 100),
      null,
      "唤醒前 timer 已到期",
    );
    assert.equal(selectPendingInvitation([], wakeChars({ group: 9 }), 100), null, "已在邀请者当前组");
    assert.equal(selectPendingInvitation([], wakeChars({ channel: 3 }), 100), null, "目标持频道");
    assert.equal(selectPendingInvitation([], wakeChars({ pendingInvitation: null }), 100), null, "已应答清空");
  });

  it("wake 与 contact 并存：contact_seq 小者先应答；contact 仍要求邀请者在前台", () => {
    const chars = {
      C2001: ch({ group: 9 }),
      C1001: ch({ timer: 200, pendingInvitation: wakePending(1, "C2001", 200) }),
      C1002: ch({ timer: 200, pendingInvitation: contactPending(2, "C2001") }),
    };
    assert.equal(selectPendingInvitation([], chars, 100)?.kind, "wake");
    chars["C1001"] = { ...chars["C1001"]!, pendingInvitation: null };
    assert.equal(selectPendingInvitation([], chars, 100), null, "邀请者不在前台：contact 不返回");
    assert.equal(selectPendingInvitation(["C2001"], chars, 100)?.kind, "contact");
  });
});
