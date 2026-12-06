/**
 * 升级子对话：可折叠的技能选择窗口（游玩页，流外固定区）。
 *
 * 服务端在升级步内发 skill_choice_request（第 k/n 轮 + 候选 + 前几轮摘要），
 * 这里渲染成 `<details>` 面板；玩家点「选择/放弃」经 protocol 发 skill_choice，
 * 成功应答后落定本轮，等下一轮请求。窗口在 busy（LLM 在途）期间必须可点——
 * 它不是输入区的一部分，不随输入闸禁用。
 *
 * 状态所有权：本 view 只持当前在途请求与面板 DOM；会话切换/快照 runId 变化由
 * 编排层 reset。历史卡里的技能子对话由 play-stream.js 用同一渲染函数生成：
 * 已归档步骤只读，当前步可重新生成（连带回退后续轮）、改候选 JSON、改用下拉
 * 改写本轮选择，最后「应用（提交本步）」落定。
 *
 * 纯 ESM：el/sendCommand/appendLine 注入，import 期零副作用。
 */

/**
 * 技能效果展示文本：string 原样；键值映射按「效果名（分组）：效果」以「；」拼接，
 * 分组缺省或空白时省略括号；其余形态（含空映射）为空串。
 */
function formatEffectsText(effects) {
  if (typeof effects === "string") return effects;
  if (effects === null || typeof effects !== "object" || Array.isArray(effects)) return "";
  const parts = [];
  for (const [name, entry] of Object.entries(effects)) {
    if (entry === null || typeof entry !== "object" || typeof entry.effect !== "string") continue;
    const group = typeof entry.group === "string" ? entry.group.trim() : "";
    parts.push(group === "" ? `${name}：${entry.effect}` : `${name}（${group}）：${entry.effect}`);
  }
  return parts.join("；");
}

/** 单轮候选列表（历史只读面板与在途窗口共用）。 */
export function renderSkillOptions(el, options, chosen, onPick) {
  const list = el("div", "skill-options");
  for (const option of options) {
    const card = el("div", "skill-option");
    if (chosen === option.name) card.className = `${card.className} chosen`.trim();
    const head = el("div", "skill-option-head");
    head.appendChild(el("span", "skill-option-name", option.name));
    if (option.action !== undefined) head.appendChild(el("span", "skill-option-action", `动作：${option.action}`));
    card.appendChild(head);
    card.appendChild(el("div", "skill-option-desc", option.describe || "（无描述）"));
    const effectsText = formatEffectsText(option.effects);
    if (effectsText) card.appendChild(el("div", "skill-option-effects", effectsText));
    if (typeof onPick === "function") {
      const btn = el("button", "act skill-pick of-btn of-btn--sm", chosen === option.name ? "已选" : "选择");
      btn.disabled = chosen !== null && chosen !== undefined;
      btn.onclick = () => onPick(option.name);
      card.appendChild(btn);
    }
    list.appendChild(card);
  }
  if (options.length === 0) list.appendChild(el("div", "muted", "本轮没有候选"));
  return list;
}

/** 一轮摘要文本（前几轮/历史面板用）。 */
export function roundOutcome(round, index) {
  if (round.chosen !== null && round.chosen !== undefined) return `第 ${index + 1} 轮：选择 ${round.chosen}`;
  if (typeof round.note === "string" && round.note !== "") return `第 ${index + 1} 轮：未获得（${round.note}）`;
  return `第 ${index + 1} 轮：放弃`;
}

/**
 * 历史卡子对话面板：只读展示 + 当前步可重开编辑（重新生成/改候选/改选择/应用）。
 * upgrade.dialogue 存在时才渲染；非当前步只读并给出回滚提示。
 */
export function renderSkillDialoguePanel(el, upgrade, opts = {}) {
  const dialogue = upgrade?.dialogue;
  if (dialogue === null || typeof dialogue !== "object" || !Array.isArray(dialogue.rounds)) return null;
  const box = el("details", "upgrade-dialogue");
  const summary = el("summary", null, `技能升级子对话（${dialogue.rounds.length} 轮）`);
  box.appendChild(summary);
  const body = el("div", "upgrade-dialogue-body");
  box.appendChild(body);

  const state = {
    rounds: JSON.parse(JSON.stringify(dialogue.rounds)),
    cid: dialogue.cid,
    busy: false,
    status: "",
    error: "",
  };
  const seq = opts.seq;
  const sendCommand = opts.sendCommand;
  const getState = opts.getState;
  const isCurrent = () => {
    if (seq === undefined || typeof getState !== "function") return false;
    const state = getState();
    return state?.pipeline?.seq === seq && state.streaming === null;
  };
  const canEdit = () => isCurrent() && typeof sendCommand === "function";

  function setStatus(text) {
    state.status = text;
    render();
  }
  function setError(err) {
    state.error = err instanceof Error ? err.message : String(err);
    state.status = "";
    state.busy = false;
    render();
  }

  function run(type, fields, onDone) {
    if (state.busy || !canEdit()) return;
    state.busy = true;
    state.error = "";
    state.status = "处理中…";
    render();
    sendCommand(type, fields).then(
      (msg) => {
        state.busy = false;
        state.status = "";
        onDone(msg?.data ?? {});
      },
      (err) => setError(err),
    );
  }

  function currentRoundChoice(index, choice) {
    const round = state.rounds[index];
    round.chosen = choice;
  }

  function renderRound(round, index) {
    const section = el("div", "upgrade-round");
    section.appendChild(el("div", "upgrade-round-title", roundOutcome(round, index)));
    if (Array.isArray(round.options) && round.options.length > 0) {
      const options = round.options.map((item) =>
        item.skill !== undefined
          ? {
              name: item.skill.name,
              describe: item.skill.describe,
              effects: item.skill.effects,
              action: item.action?.name,
            }
          : item,
      );
      section.appendChild(renderSkillOptions(el, options, round.chosen));
    } else {
      section.appendChild(el("div", "muted", "本轮无候选"));
    }
    if (round.note !== undefined && round.note !== "") section.appendChild(el("div", "line-error", round.note));

    if (!canEdit()) return section;

    const tools = el("div", "upgrade-round-tools");
    const regen = el("button", "act of-btn of-btn--sm", "重新生成");
    regen.disabled = state.busy;
    regen.onclick = () => {
      run(
        "upgrade_generate",
        { seq, round: index + 1, rounds: state.rounds.slice(0, index) },
        (data) => {
          const target = state.rounds[index];
          target.options = Array.isArray(data.options) ? data.options : [];
          target.generationRaw = typeof data.raw === "string" ? data.raw : undefined;
          target.chosen = null;
          target.choiceRaw = undefined;
          target.note = undefined;
          for (let i = index + 1; i < state.rounds.length; i += 1) {
            state.rounds[i] = { options: [], chosen: null };
          }
          // NPC：重生成后自动重新输出选择契约；玩家：界面直接选
          if (state.rounds[index].options.length > 0 && opts.npc === true) {
            chooseFor(index);
          } else {
            render();
          }
        },
      );
    };
    tools.appendChild(regen);

    if (opts.npc === true) {
      const reselect = el("button", "act of-btn of-btn--sm", "让角色重新选择");
      reselect.disabled = state.busy || round.options.length === 0;
      reselect.onclick = () => chooseFor(index);
      tools.appendChild(reselect);
    }
    section.appendChild(tools);

    const editor = el("details", "upgrade-round-editor");
    editor.appendChild(el("summary", null, "编辑候选 JSON"));
    const textarea = el("textarea", "upgrade-json");
    textarea.rows = 10;
    textarea.value = JSON.stringify(round.options, null, 2);
    const save = el("button", "act of-btn of-btn--sm", "保存候选");
    save.disabled = state.busy;
    save.onclick = () => {
      try {
        const parsed = JSON.parse(textarea.value);
        if (!Array.isArray(parsed)) throw new Error("候选必须是 JSON 数组");
        round.options = parsed;
        if (round.chosen !== null && !parsed.some((item) => item?.skill?.name === round.chosen)) {
          round.chosen = null;
        }
        state.error = "";
        render();
      } catch (err) {
        setError(err);
      }
    };
    editor.append(textarea, save);
    section.appendChild(editor);

    const selector = el("select", "upgrade-choice-select");
    const skipOpt = el("option", null, "放弃（不选）");
    skipOpt.value = "";
    selector.appendChild(skipOpt);
    for (const item of round.options) {
      const name = item?.skill?.name ?? item?.name;
      if (typeof name === "string") {
        const opt = el("option", null, name);
        opt.value = name;
        selector.appendChild(opt);
      }
    }
    selector.value = round.chosen ?? "";
    selector.disabled = state.busy;
    selector.onchange = () => {
      currentRoundChoice(index, selector.value === "" ? null : selector.value);
      render();
    };
    const choiceLine = el("div", "upgrade-choice-line");
    choiceLine.append(el("span", "muted", `第 ${index + 1} 轮选择：`), selector);
    section.appendChild(choiceLine);
    return section;
  }

  function chooseFor(index) {
    run(
      "upgrade_choose",
      { seq, round: index + 1, rounds: state.rounds.slice(0, index + 1) },
      (data) => {
        state.rounds[index].chosen = data.choice ?? null;
        state.rounds[index].choiceRaw = typeof data.raw === "string" ? data.raw : undefined;
        for (let i = index + 1; i < state.rounds.length; i += 1) {
          state.rounds[i] = { options: [], chosen: null };
        }
        render();
      },
    );
  }

  function render() {
    body.textContent = "";
    if (!isCurrent()) {
      body.appendChild(el("div", "muted", "该步已归档：回滚到这一步后才能重开编辑。"));
    }
    for (const [index, round] of state.rounds.entries()) body.appendChild(renderRound(round, index));
    if (state.status !== "") body.appendChild(el("div", "muted", state.status));
    if (state.error !== "") body.appendChild(el("div", "line-error", state.error));
    if (canEdit()) {
      const pendingRounds = state.rounds.some(
        (round) => round.options.length === 0 && round.chosen === null && round.note === undefined,
      );
      const apply = el("button", "act of-btn of-btn--sm", "应用（提交本步）");
      apply.disabled = state.busy || pendingRounds;
      if (pendingRounds) body.appendChild(el("div", "muted", "有轮次被回退：请先重新生成这些轮再应用。"));
      apply.onclick = () =>
        run("upgrade_apply", { seq, dialogue: { cid: state.cid, rounds: state.rounds } }, (data) => {
          state.status =
            `已应用：${data.summary?.rounds?.length ?? state.rounds.length} 轮；本步 effects 已替换（revision+1，不新增 seq）`;
          render();
        });
      body.appendChild(apply);
    }
  }

  render();
  return box;
}

/**
 * 游玩页在途选择面板（固定区）：request 到达时展开，应答后落定。
 * @param {object} deps
 * @param {(tag: string, className?: string|null, text?: string) => any} deps.el
 * @param {(type: string, fields?: object) => Promise<any>} deps.sendCommand
 */
export function createSkillDialogue({ el, sendCommand, onChange }) {
  let root = null;
  let body = null;
  let title = null;
  let current = null;
  let pending = false;

  function notify() {
    if (typeof onChange === "function") onChange();
  }

  function mount() {
    root = el("details", "skill-dialogue");
    root.hidden = true;
    root.open = true;
    title = el("summary", null, "技能升级");
    body = el("div", "skill-dialogue-body");
    root.append(title, body);
    if (current !== null) render();
    return root;
  }

  function close() {
    current = null;
    pending = false;
    if (root === null) return;
    root.hidden = true;
    root.open = true;
    body.textContent = "";
    notify();
  }

  function reset() {
    close();
  }

  function render() {
    if (root === null || current === null) return;
    root.hidden = false;
    title.textContent = `技能升级 · ${current.name} · 第 ${current.round}/${current.totalRounds} 轮`;
    body.textContent = "";
    if (Array.isArray(current.previous) && current.previous.length > 0) {
      const prev = el("div", "skill-previous");
      for (const round of current.previous) {
        const outcome =
          round.chosen !== null ? `选择 ${round.chosen}` : round.note ? `未获得（${round.note}）` : "放弃";
        prev.appendChild(el("div", "muted", `第 ${round.round} 轮：候选 [${round.candidates.join("、")}] → ${outcome}`));
      }
      body.appendChild(prev);
    }
    const options = renderSkillOptions(el, current.options, current.settled, (name) => answer(name));
    body.appendChild(options);
    const actions = el("div", "skill-dialogue-actions");
    const skip = el("button", "act of-btn of-btn--sm", "放弃本轮");
    skip.disabled = pending || current.settled !== undefined;
    skip.onclick = () => answer(null);
    actions.appendChild(skip);
    if (pending) actions.appendChild(el("span", "muted", "提交中…"));
    body.appendChild(actions);
    if (current.settled !== undefined) {
      body.appendChild(
        el("div", "muted", `已${current.settled === null ? "放弃" : `选择 ${current.settled}`}，等待下一步…`),
      );
    }
  }

  function answer(choice) {
    if (current === null || pending || current.settled !== undefined) return;
    pending = true;
    render();
    sendCommand("skill_choice", { round: current.round, choice }).then(
      () => {
        if (current === null) return;
        pending = false;
        current.settled = choice;
        render();
      },
      (err) => {
        pending = false;
        if (current === null) return;
        body.appendChild(el("div", "line-error", `提交失败：${err.message}`));
        render();
      },
    );
  }

  /** 下行消息：skill_choice_request / skill_choice_settled。 */
  function onMessage(msg) {
    if (msg.type === "skill_choice_request") {
      current = {
        round: msg.round,
        totalRounds: msg.totalRounds,
        name: msg.name,
        options: msg.options ?? [],
        previous: msg.previous ?? [],
        settled: undefined,
      };
      pending = false;
      render();
      notify();
      return;
    }
    if (msg.type === "skill_choice_settled" && current !== null && msg.round === current.round) {
      current.settled = msg.choice;
      pending = false;
      render();
      notify();
    }
  }

  return { mount, reset, onMessage, isOpen: () => root !== null && root.hidden === false };
}
