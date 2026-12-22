/**
 * 主舞台富化与掷骰角标单元测试（unit 层：严格零 IO、零网络、无 jsdom）。
 *
 * 覆盖：
 * 1. sessionIconUrl 与 buildVisibleEntityIndex 的 TAG 安全防剧透；
 * 2. tokenizeEnrichedText 最长匹配、不重叠、代码块保护与拼接恒等；
 * 3. formatRollDetail / summarizeRollBadge 单骰、优劣势取优、门槛与多条聚合；
 * 4. createHoverCard 悬停/移入面板/聚焦/点击/Esc 关闭与 dispose() 清理；
 * 5. createPlayStream 集成：四类卡片掷骰角标、实体高亮与内联图标（alt="" 不污染文本、
 *    onerror 移除破图）、拟真模式 denied 不高亮、关闭词条开关回归纯文本。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHoverCard } from "../web/ui/index.js";
import { createPlayStream } from "../web/views/play-stream.js";
import {
  buildVisibleEntityIndex,
  formatRollDetail,
  sessionIconUrl,
  summarizeRollBadge,
  tokenizeEnrichedText,
} from "../web/views/stage-enrich-model.js";

// ---------------------------------------------------------------------------
// 极简 fake DOM
// ---------------------------------------------------------------------------

type Listener = (event?: any) => void;

class FakeClassList {
  constructor(private readonly node: FakeEl) {}
  private read(): Set<string> {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  private write(tokens: Set<string>): void {
    this.node.className = [...tokens].join(" ");
  }
  add(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.add(token);
    this.write(set);
  }
  remove(...tokens: string[]): void {
    const set = this.read();
    for (const token of tokens) set.delete(token);
    this.write(set);
  }
  contains(token: string): boolean {
    return this.read().has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.contains(token);
    if (on) this.add(token);
    else this.remove(token);
    return on;
  }
}

class FakeEl {
  readonly tag: string;
  className = "";
  id = "";
  hidden = false;
  disabled = false;
  type = "";
  title = "";
  src = "";
  alt = "";
  loading = "";
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: FakeEl[] = [];
  readonly classList: FakeClassList;
  parent: FakeEl | null = null;
  onclick: Listener | null = null;
  onerror: Listener | null = null;
  private text = "";
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tag: string) {
    this.tag = tag;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.children.length = 0;
    this.text = value;
  }

  appendChild(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeEl[]): void {
    for (const node of nodes) this.appendChild(node);
  }
  remove(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }
  replaceWith(next: FakeEl): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) {
      next.parent = this.parent;
      this.parent.children[index] = next;
      this.parent = null;
    }
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }
  dispatchEvent(event: any): void {
    const list = [...(this.listeners.get(event.type) ?? [])];
    for (const fn of list) fn(event);
  }
  listenerCount(type?: string): number {
    if (type !== undefined) return this.listeners.get(type)?.length ?? 0;
    let total = 0;
    for (const list of this.listeners.values()) total += list.length;
    return total;
  }
  focus(): void {}
  querySelectorAll(selector: string): FakeEl[] {
    const results: FakeEl[] = [];
    for (const node of walk(this)) {
      if (node !== this && matchesSimple(node, selector)) results.push(node);
    }
    return results;
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function fakeEl(tag: string, className?: string | null, text?: string): FakeEl {
  const node = new FakeEl(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function walk(root: FakeEl): FakeEl[] {
  const out: FakeEl[] = [root];
  for (const child of root.children) out.push(...walk(child));
  return out;
}

function matchesSimple(node: FakeEl, selector: string): boolean {
  const trimmed = selector.trim();
  if (trimmed.startsWith(".")) return node.classList.contains(trimmed.slice(1));
  const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
  let match: RegExpExecArray | null;
  let foundAttr = false;
  while ((match = attrRe.exec(trimmed)) !== null) {
    foundAttr = true;
    const key = match[1]!;
    const expected = match[2];
    const actual = key.startsWith("data-") ? node.dataset[key.slice(5)] : node.getAttribute(key);
    if (expected === undefined) {
      if (actual === undefined || actual === null) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return foundAttr;
}

class FakeDocument {
  readonly body = new FakeEl("body");
  private readonly listeners = new Map<string, Listener[]>();

  createTextNode(text: string): FakeEl {
    const node = new FakeEl("#text");
    node.textContent = text;
    return node;
  }
  querySelectorAll(): FakeEl[] {
    return [];
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }
  dispatchEvent(event: any): void {
    const list = [...(this.listeners.get(event.type) ?? [])];
    for (const fn of list) fn(event);
  }
  listenerCount(): number {
    let total = 0;
    for (const list of this.listeners.values()) total += list.length;
    return total;
  }
}

function makeTestState() {
  return {
    runId: "run_test_1",
    streaming: null,
    pipeline: { seq: 1, kind: null },
    status: {
      playerCid: "C0",
      denied: [
        "characters.C2.name",
        "characters.C0.inventory[0].enchant",
        "world.regions[1].name",
      ],
    },
    characters: {
      C0: {
        name: { value: "林风", tags: [] },
        isPlayer: { value: true, tags: [] },
        level: { value: 3, tags: [] },
        avatar: { value: "linfeng.webp", tags: [] },
        gender: { value: "男", tags: [] },
        personality: { value: "沉稳", tags: [] },
        skills: [
          {
            name: { value: "破晓斩", tags: [] },
            describe: { value: "挥出金色剑光", tags: [] },
            icon: { value: "slash.png", tags: [] },
            cost: { value: 10, tags: [] },
          },
        ],
        statuses: [
          {
            name: { value: "灼烧", tags: [] },
            effects: { value: "每回合损失生命", tags: [] },
            icon: { value: "../evil.png", tags: [] },
          },
        ],
        inventory: [
          {
            name: { value: "暗影长剑", tags: [] },
            describe: { value: "古旧的漆黑长剑", tags: [] },
            enchant: { value: "弑神诅咒", tags: ["secret"] },
            atk: { value: 12, tags: [] },
            icon: { value: "shadow_sword.png", tags: [] },
          },
          {
            name: { value: "长剑", tags: [] },
            describe: { value: "普通铁制长剑", tags: [] },
          },
          {
            name: { value: "刀", tags: [] },
          },
        ],
        workingset: {
          hiddenPlan: { name: { value: "内部调度对象", tags: [] } },
        },
      },
      C2: {
        name: { value: "暗幕刺客", tags: ["secret"] },
        personality: { value: "潜伏在阴影中", tags: ["secret"] },
        skills: [{ name: { value: "绝影步", tags: ["secret"] } }],
      },
    },
    world: {
      time: { name: { value: "系统时间分支", tags: [] } },
      regions: [
        {
          name: { value: "北境酒馆", tags: [] },
          description: { value: "暖灯与松木气息", tags: [] },
          icon: { value: "tavern.jpg", tags: [] },
        },
        {
          name: { value: "禁忌祭坛", tags: ["secret"] },
          description: { value: "未公开的仪式地", tags: ["secret"] },
        },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// 1. sessionIconUrl & buildVisibleEntityIndex
// ---------------------------------------------------------------------------

describe("stage-enrich-model：sessionIconUrl 与 TAG 安全词典", () => {
  it("sessionIconUrl 仅接受安全图片文件名并附加可选 runId", () => {
    assert.equal(sessionIconUrl("sword.png"), "/api/session/assets/icons/sword.png");
    assert.equal(sessionIconUrl("tavern.webp", "run_42"), "/api/session/assets/icons/tavern.webp?run=run_42");
    assert.equal(sessionIconUrl("a.JPEG"), "/api/session/assets/icons/a.JPEG");
    assert.equal(sessionIconUrl("../secret.png"), null);
    assert.equal(sessionIconUrl("sub/icon.png"), null);
    assert.equal(sessionIconUrl("sub\\icon.png"), null);
    assert.equal(sessionIconUrl("bad\x00name.png"), null);
    assert.equal(sessionIconUrl("icon.svg"), null);
    assert.equal(sessionIconUrl(""), null);
    assert.equal(sessionIconUrl(null), null);
  });

  it("拟真模式：隐藏角色整条不入词典，可见物品剔除 denied 字段，过滤系统分支与单字名", () => {
    const index = buildVisibleEntityIndex({ state: makeTestState(), mode: "realistic", runId: "run_test_1" });

    assert.equal(index.byKey.has("暗幕刺客"), false, "denied 角色不入词典");
    assert.equal(index.byKey.has("绝影步"), false, "denied 角色的子技能不入词典");
    assert.equal(index.byKey.has("禁忌祭坛"), false, "denied 世界实体不入词典");
    assert.equal(index.byKey.has("内部调度对象"), false, "workingset 系统容器跳过");
    assert.equal(index.byKey.has("系统时间分支"), false, "world.time 系统分支跳过");
    assert.equal(index.byKey.has("刀"), false, "长度 < 2 的实体过滤");

    const lin = index.byKey.get("林风");
    assert.ok(lin);
    assert.equal(lin.kind, "character");
    assert.equal(lin.avatarUrl, "/api/session/assets/avatars/linfeng.webp?run=run_test_1");

    const sword = index.byKey.get("暗影长剑");
    assert.ok(sword);
    assert.equal(sword.kind, "item");
    assert.equal(sword.iconUrl, "/api/session/assets/icons/shadow_sword.png?run=run_test_1");
    assert.equal(sword.fields.some((f) => f.key === "enchant"), false, "denied 附魔字段被剥离");
    assert.ok(sword.fields.some((f) => f.key === "atk" && f.value === "12"), "未 denied 字段保留");

    const burn = index.byKey.get("灼烧");
    assert.ok(burn);
    assert.equal(burn.kind, "status");
    assert.equal(burn.iconUrl, null, "非法路径图标被安全忽略");
  });

  it("全知模式：全部实体与隐藏字段可见", () => {
    const index = buildVisibleEntityIndex({ state: makeTestState(), mode: "omniscient", runId: "run_test_1" });

    assert.equal(index.byKey.has("暗幕刺客"), true);
    assert.equal(index.byKey.has("禁忌祭坛"), true);
    const sword = index.byKey.get("暗影长剑");
    assert.ok(sword);
    assert.ok(sword.fields.some((f) => f.key === "enchant" && f.value === "弑神诅咒"));
  });
});

// ---------------------------------------------------------------------------
// 2. tokenizeEnrichedText
// ---------------------------------------------------------------------------

describe("stage-enrich-model：tokenizeEnrichedText 最长匹配与代码块保护", () => {
  it("最长匹配优先、跳过行内代码与围栏代码块、全文拼接严格恒等", () => {
    const index = buildVisibleEntityIndex({ state: makeTestState(), mode: "realistic", runId: "run_test_1" });
    const input =
      "林风拔出暗影长剑，旁人只拿着长剑。`暗影长剑`不应高亮。\n```\n暗影长剑 林风\n```\n最后回到北境酒馆。";
    const tokens = tokenizeEnrichedText(input, index);

    assert.equal(tokens.map((t) => t.text).join(""), input, "所有段拼接必须严格等于原输入");

    const entityHits = tokens.filter((t) => t.type === "entity").map((t) => t.text);
    assert.deepEqual(entityHits, ["林风", "暗影长剑", "长剑", "北境酒馆"]);

    const codeHits = tokens.filter((t) => t.type === "code").map((t) => t.text);
    assert.equal(codeHits.length, 2);
    assert.equal(codeHits[0], "`暗影长剑`");
    assert.equal(codeHits[1], "```\n暗影长剑 林风\n```");
  });
});

// ---------------------------------------------------------------------------
// 3. formatRollDetail & summarizeRollBadge
// ---------------------------------------------------------------------------

describe("stage-enrich-model：掷骰明细与角标摘要", () => {
  it("单骰、2d6、优势取高、劣势取低与 gate 通过/失败格式化", () => {
    const single = formatRollDetail({
      source: "action",
      label: "破门",
      face: 20,
      dice: 1,
      times: 1,
      keep: "high",
      rolls: [[14]],
      kept: 14,
      total: 17,
      gate: { passed: true, dc: 15 },
    });
    assert.equal(single.sourceLabel, "动作");
    assert.equal(single.diceGroupsText, "[14]");
    assert.equal(single.totalText, "17");
    assert.deepEqual(single.gateBadge, { text: "通过 (DC 15)", tone: "success" });

    const multiDice = formatRollDetail({
      source: "incident",
      label: "伤害",
      face: 6,
      dice: 2,
      times: 1,
      keep: "high",
      rolls: [[4, 5]],
      kept: 9,
      total: 9,
    });
    assert.equal(multiDice.sourceLabel, "突发");
    assert.equal(multiDice.diceGroupsText, "2d6 → [4, 5] = 9");
    assert.equal(multiDice.gateBadge, null);

    const adv = formatRollDetail({
      source: "status_save",
      label: "毒素豁免",
      face: 20,
      dice: 1,
      times: 2,
      keep: "high",
      rolls: [[14], [7]],
      kept: 14,
      total: 14,
    });
    assert.equal(adv.diceGroupsText, "[14], [7] → 取高 14");

    const dis = formatRollDetail({
      source: "initiative",
      label: "先攻",
      face: 20,
      dice: 1,
      times: 2,
      keep: "low",
      rolls: [[14], [7]],
      kept: 7,
      total: 7,
      gate: { passed: false },
    });
    assert.equal(dis.diceGroupsText, "[14], [7] → 取低 7");
    assert.deepEqual(dis.gateBadge, { text: "失败", tone: "danger" });
  });

  it("summarizeRollBadge 单条/多条聚合与色调规则", () => {
    assert.deepEqual(summarizeRollBadge([]), { count: 0, badgeText: "", tone: "neutral" });
    assert.deepEqual(
      summarizeRollBadge([
        { source: "action", label: "a", face: 20, dice: 1, times: 1, keep: "high", rolls: [[15]], kept: 15, total: 17, gate: { passed: true } },
      ]),
      { count: 1, badgeText: "🎲 17", tone: "success" },
    );
    assert.deepEqual(
      summarizeRollBadge([
        { source: "action", label: "a", face: 20, dice: 1, times: 1, keep: "high", rolls: [[15]], kept: 15, gate: { passed: true } },
        { source: "other", label: "b", face: 20, dice: 1, times: 1, keep: "high", rolls: [[3]], kept: 3, gate: { passed: false } },
      ]),
      { count: 2, badgeText: "🎲 ×2", tone: "danger" },
    );
    assert.deepEqual(
      summarizeRollBadge([
        { source: "action", label: "a", face: 20, dice: 1, times: 1, keep: "high", rolls: [[15]], kept: 15, gate: { passed: true } },
        { source: "other", label: "b", face: 20, dice: 1, times: 1, keep: "high", rolls: [[3]], kept: 3 },
      ]),
      { count: 2, badgeText: "🎲 ×2", tone: "neutral" },
    );
  });
});

// ---------------------------------------------------------------------------
// 4. createHoverCard
// ---------------------------------------------------------------------------

describe("ui/overlays：createHoverCard 交互与清理", () => {
  it("支持悬停/移入面板防关/聚焦/点击切换/Esc 关闭与 dispose 清理监听", async () => {
    const doc = new FakeDocument();
    const trigger = fakeEl("button", "trigger", "触发");
    doc.body.appendChild(trigger);
    let renderCount = 0;

    const hc = createHoverCard({
      el: fakeEl,
      trigger,
      doc,
      openDelay: 5,
      closeDelay: 10,
      renderContent: () => {
        renderCount += 1;
        return fakeEl("div", "tip-body", "详情内容");
      },
    });

    // 鼠标悬停触发延迟打开
    trigger.dispatchEvent({ type: "mouseenter" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hc.isOpen(), true);
    assert.equal(renderCount, 1);
    assert.equal(hc.panel.hidden, false);
    assert.equal(hc.panel.textContent, "详情内容");

    // 离开触发器后立即移入面板：应保持打开
    trigger.dispatchEvent({ type: "mouseleave" });
    hc.panel.dispatchEvent({ type: "mouseenter" });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hc.isOpen(), true);

    // Escape 关闭
    doc.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
    assert.equal(hc.isOpen(), false);
    assert.equal(hc.panel.hidden, true);
    assert.equal(doc.listenerCount(), 0);

    // 点击切换打开与关闭
    trigger.dispatchEvent({ type: "click", stopPropagation() {} });
    assert.equal(hc.isOpen(), true);
    assert.equal(renderCount, 1, "内容只懒渲染一次");
    trigger.dispatchEvent({ type: "click", stopPropagation() {} });
    assert.equal(hc.isOpen(), false);

    // 聚焦延迟打开
    trigger.dispatchEvent({ type: "focus" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hc.isOpen(), true);

    // dispose 彻底清理面板与全部监听
    hc.dispose();
    assert.equal(hc.isOpen(), false);
    assert.equal(hc.panel.parent, null);
    assert.equal(trigger.listenerCount(), 0);
    assert.equal(hc.panel.listenerCount(), 0);
    assert.equal(doc.listenerCount(), 0);
  });
});

// ---------------------------------------------------------------------------
// 5. play-stream 集成测试
// ---------------------------------------------------------------------------

describe("play-stream 集成：掷骰角标、实体高亮与内联图标", () => {
  it("历史四类卡片展示 .stage-roll-badge，悬浮明细包含逐骰点数与通过/失败", () => {
    const doc = new FakeDocument();
    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = doc;
    try {
      const state = makeTestState();
      const view = createPlayStream({
        el: fakeEl,
        api: async () => ({}),
        getState: () => state,
        getStatusMode: () => "realistic",
        sendCmd: () => {},
        sendCommand: async () => ({}),
        trackModal: () => () => {},
        confirm: () => true,
      });
      const stream = view.mount() as FakeEl;
      const rollPass = {
        source: "action",
        label: "破门检定",
        face: 20,
        dice: 1,
        times: 1,
        keep: "high",
        rolls: [[16]],
        kept: 16,
        total: 19,
        gate: { passed: true, dc: 15 },
      };
      const rollFail = {
        source: "incident",
        label: "突发检定",
        face: 20,
        dice: 1,
        times: 1,
        keep: "high",
        rolls: [[4]],
        kept: 4,
        total: 4,
        gate: { passed: false, dc: 12 },
      };

      view.renderHistory({
        mode: "full",
        turns: [
          {
            turn: 1,
            seqs: { player: 1, gm: 3, prose: 4 },
            playerInput: "破门而入",
            playerRolls: [rollPass],
            characters: [
              {
                cid: "C0",
                seq: 2,
                decision: { dialogue: "冲！" },
                rolls: [rollPass],
              },
            ],
            adjudication: { narrativity: 0.5, events: [{ text: "门被撞开。" }] },
            gmRolls: [rollFail],
            prose: "林风冲进北境酒馆。",
            incidents: [{ seq: 5, text: "火星溅落。", location: "北境酒馆", malignant: true, severity: 2, rolls: [rollFail] }],
          },
        ],
      });

      const badges = stream.querySelectorAll(".stage-roll-badge");
      assert.equal(badges.length, 4, "玩家/角色/GM/突发四卡均应渲染骰子角标");

      // 点击玩家卡角标展开悬浮明细
      badges[0]!.dispatchEvent({ type: "click", stopPropagation() {} });
      const card = doc.body.querySelector(".stage-roll-card");
      assert.ok(card);
      assert.ok(card!.textContent.includes("[16]"));
      assert.ok(card!.textContent.includes("通过 (DC 15)"));

      // 点击 GM 卡角标展开失败明细
      badges[2]!.dispatchEvent({ type: "click", stopPropagation() {} });
      const gmPop = doc.body.querySelectorAll(".stage-roll-card").find((n) => n.textContent.includes("失败 (DC 12)"));
      assert.ok(gmPop);
      assert.ok(gmPop!.textContent.includes("[4]"));
    } finally {
      (globalThis as any).document = prevDoc;
    }
  });

  it("正文命中带图标可见实体渲染 .stage-entity-ref 与 alt='' 图标，onerror 移除破图，拟真屏蔽 denied，关闭开关回归纯文本", () => {
    const doc = new FakeDocument();
    const prevDoc = (globalThis as any).document;
    (globalThis as any).document = doc;
    try {
      let mode = "realistic";
      const state = makeTestState();
      const history = {
        mode: "full",
        turns: [
          {
            turn: 1,
            seqs: { prose: 1 },
            characters: [],
            prose: "林风挥动暗影长剑，暗幕刺客隐没在北境酒馆门外。",
          },
        ],
      };

      const view = createPlayStream({
        el: fakeEl,
        api: async () => ({}),
        getState: () => state,
        getStatusMode: () => mode,
        sendCmd: () => {},
        sendCommand: async () => ({}),
        trackModal: () => () => {},
        confirm: () => true,
      });
      const stream = view.mount() as FakeEl;
      view.renderHistory(history);

      const proseBlock = stream.querySelector(".prose-block")!;
      assert.equal(
        proseBlock.textContent,
        "林风挥动暗影长剑，暗幕刺客隐没在北境酒馆门外。",
        "高亮与内联图标不得污染 .textContent",
      );

      const refs = proseBlock.querySelectorAll(".stage-entity-ref");
      assert.deepEqual(refs.map((n) => n.textContent), ["林风", "暗影长剑", "北境酒馆"], "拟真模式下 denied 角色不高亮");

      const swordRef = refs.find((n) => n.textContent === "暗影长剑")!;
      const iconImg = swordRef.querySelector(".stage-inline-icon")!;
      assert.ok(iconImg);
      assert.equal(iconImg.alt, "");
      assert.equal(iconImg.src, "/api/session/assets/icons/shadow_sword.png?run=run_test_1");

      // 图片加载失败：安全移除自身
      iconImg.onerror!();
      assert.equal(swordRef.querySelector(".stage-inline-icon"), null);

      // 切换全知模式并刷新：denied 角色现已高亮
      mode = "omniscient";
      view.clearStream();
      view.renderHistory(history);
      const omniRefs = stream.querySelector(".prose-block")!.querySelectorAll(".stage-entity-ref");
      assert.ok(omniRefs.some((n) => n.textContent === "暗幕刺客"));

      // 关闭词条总开关：回归纯文本，零高亮与内联图标
      view.setEnrichEnabled(false);
      view.clearStream();
      view.renderHistory(history);
      const plainBlock = stream.querySelector(".prose-block")!;
      assert.equal(plainBlock.textContent, "林风挥动暗影长剑，暗幕刺客隐没在北境酒馆门外。");
      assert.equal(plainBlock.querySelectorAll(".stage-entity-ref").length, 0);
      assert.equal(plainBlock.querySelectorAll(".stage-inline-icon").length, 0);
    } finally {
      (globalThis as any).document = prevDoc;
    }
  });
});
