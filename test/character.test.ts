import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadPackPlaceholders, loadPackPrompts } from "../src/application/sessionFactory.js";
import { renderPrompt, type RenderHost } from "../src/compile/render.js";
import { resolveWorldDir } from "../src/config.js";
import type { CharacterState } from "../src/truth/charactersStore.js";
import { buildProjectionHost, buildTruthStores } from "./builders/index.js";

/** 出厂世界包目录（data/assets/baitan/）。 */
const FACTORY_WORLD_DIR = resolveWorldDir();

function state(name: string, cid = "C0"): CharacterState { return { cid, name, gender: "女", age: "26", personality: `${name}性格`, reaction: 5, location: { name: "灯塔", level: 1 }, timer: 10, group: 1, initiative: null, channel: null, channel_role: null, channel_methods: [], acted: false, action_used: false, level: { current: 1, upgraded: 1 }, bonus: 0, omniscience: 0, isPlayer: false, relations: [], appearance: false, long_term_memory: [`${name}记忆`], tools: [], systemTags: {}, vars: { hp: 10 } }; }
const states = { C1001: state("林雾", "C1001"), C1002: state("周砚", "C1002") };
const charHost = (selfCid: string, s: Record<string, CharacterState> = states): RenderHost =>
  buildProjectionHost({ kind: "character", cid: selfCid }, buildTruthStores({ characters: s }));

describe("角色快照隔离", () => {
  const renderCharacterPrompt = (host: RenderHost): string => {
    const catalog = loadPackPlaceholders(FACTORY_WORLD_DIR);
    const template = loadPackPrompts(FACTORY_WORLD_DIR, catalog).find((tpl) => tpl.id === "character.decision")!;
    return renderPrompt(template, catalog, host).map((message) => message.content).join("\n");
  };

  it("角色面板只渲染自身（cid 类 TAG 作用域），不再注入完整状态 JSON", () => {
    const text = renderCharacterPrompt(charHost("C1001"));
    assert.ok(text.includes("林雾"), "自身面板可见");
    assert.ok(!text.includes("周砚"), "其他角色面板被过滤");
  });

  it("GM 面板渲染全体角色", () => {
    const host = buildProjectionHost({ kind: "gm" }, buildTruthStores({ characters: states }));
    const text = renderCharacterPrompt(host);
    assert.ok(text.includes("林雾") && text.includes("周砚"), "GM 看到全体");
  });
  it("固定示例含 action/inner 键", () => {
    const catalog = loadPackPlaceholders(FACTORY_WORLD_DIR);
    const template = loadPackPrompts(FACTORY_WORLD_DIR, catalog).find((tpl) => tpl.id === "character.decision")!;
    const text = renderPrompt(template, catalog, charHost("C1001")).map((message) => message.content).join("\n");
    assert.ok(text.includes('"action"') && text.includes('"inner"'));
  });
  it("角色决策注入自身联系方式工具（contact 示例的 tool 有来源）", () => {
    const withTools: Record<string, CharacterState> = {
      ...states,
      C1001: { ...states.C1001!, tools: [{ name: "电话", methods: ["A", "V"], list: ["@C0"] }] },
    };
    const text = renderCharacterPrompt(charHost("C1001", withTools));
    assert.ok(text.includes("电话：A/V（可联系 @C0）"), "工具名/methods/list 注入角色决策提示词");
    assert.ok(text.includes('"tool":"电话"'), "contact 示例的工具名有来源");
  });
  it("channel_actions 模块：持频道角色含挂断说明；无频道整段丢弃", () => {
    const holder: Record<string, CharacterState> = {
      ...states,
      C1001: { ...states.C1001!, channel: 1, channel_role: "guest", channel_methods: ["A"] },
    };
    const text = renderCharacterPrompt(charHost("C1001", holder));
    assert.ok(text.includes('{"type":"leave"}') && text.includes("挂断"), "持频道 → 挂断说明可见");
    assert.ok(!renderCharacterPrompt(charHost("C1001")).includes("通话中可输出"), "无频道 → 模块整段丢弃");
  });
  it("通用离场说明改走 gm_request（普通同地点组不再用 leave）", () => {
    const text = renderCharacterPrompt(charHost("C1001"));
    assert.ok(text.includes("离开场景用 gm_request 描述离场，由 GM 结算并设定 location/timer"));
    assert.ok(!text.includes('{"type":"leave"}：如果你准备离开此地'), "通用 leave 说明已移除");
  });
  it("未知 cid 抛错", () => assert.throws(() => charHost("C9999"), /未知角色/));
});

describe("远程通话动作与被联系通知占位符（投影层取数）", () => {
  const member = (name: string, overrides: Partial<CharacterState>): CharacterState => ({
    ...state(name), ...overrides,
  });
  const noticeStates: Record<string, CharacterState> = {
    C1001: member("林雾", { group: 0, timer: null, initiative: { value: 25, group: 1 } }),
    C1002: member("周砚", { group: 1, timer: 0, initiative: { value: 20, group: 1 } }), // 自己
    C1003: member("丙", { group: 0, timer: null, initiative: { value: 9, group: 2 } }),
    C1004: member("丁", { group: 1, timer: 0, initiative: { value: 10, group: 1 } }),
  };
  const noticeHost = (
    s: Record<string, CharacterState> = noticeStates,
    input?: { invitation: { inviter: string; tool: string; mode?: "private" | "public" } },
  ): RenderHost =>
    buildProjectionHost({ kind: "character", cid: "C1002" }, buildTruthStores({ characters: s }), input);

  it("channel_actions：仅持频道角色返回挂断说明（principal 提示解散）；无频道/GM 返回空集", () => {
    const guestStates: Record<string, CharacterState> = {
      ...noticeStates,
      C1002: member("周砚", {
        group: 1,
        timer: 0,
        channel: 1,
        channel_role: "guest",
        channel_methods: ["A"],
      }),
    };
    const guestText = noticeHost(guestStates)
      .entries("channel_actions")
      .map((entry) => entry.content)
      .join("");
    assert.ok(guestText.includes(String.raw`{"type":"leave"}`) && guestText.includes("挂断"), `挂断说明：${guestText}`);
    assert.ok(guestText.includes("principal 挂断会解散整个频道"));

    // 无频道 → 空集（模板模块被渲染器丢弃）
    assert.deepEqual(noticeHost().entries("channel_actions"), []);

    const principalText = noticeHost({
      ...guestStates,
      C1002: { ...guestStates.C1002!, channel_role: "principal" },
    })
      .entries("channel_actions")
      .map((entry) => entry.content)
      .join("");
    assert.ok(principalText.includes("principal（发起者）"), principalText);

    // GM 读者不取该源（仅角色读者）
    const gm = buildProjectionHost({ kind: "gm" }, buildTruthStores({ characters: guestStates }));
    assert.deepEqual(gm.entries("channel_actions"), []);
  });

  it("incoming_contact：待答邀请时给出邀请者、工具、对方发起 mode 与接受/拒绝方式；无待答邀请返回空集", () => {
    const entries = noticeHost(noticeStates, { invitation: { inviter: "C1001", tool: "电话" } }).entries("incoming_contact");
    assert.equal(
      entries[0]!.content,
      '@C1001 正在通过「电话」联系你（对方以 private 模式发起，只邀请你一人）。接受：输出 {"type":"confirm"} 标记（本轮输出即你的首轮回复；可选 "mode":"private"|"public" 决定你这一侧是否带本方同组成员——缺省 private，public 时可用 "publicCids" 指定、省略 = 全员）；拒绝：不立标记，在 dialogue 或 action 中说明理由',
    );

    // 邀请者以 public 发起：文案说明对方一侧同组成员也可能加入
    const publicEntry = noticeHost(noticeStates, {
      invitation: { inviter: "C1001", tool: "电话", mode: "public" },
    }).entries("incoming_contact")[0]!.content;
    assert.ok(publicEntry.includes("对方以 public 模式发起，邀请者一侧同组同地同时钟的成员也可能一并加入通话"), publicEntry);

    assert.deepEqual(noticeHost().entries("incoming_contact"), []);
  });
});
