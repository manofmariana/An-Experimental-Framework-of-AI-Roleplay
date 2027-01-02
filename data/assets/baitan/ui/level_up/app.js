(function () {
  "use strict";

  var MSG = {
    READY: "ofair:ui:ready",
    INIT: "ofair:ui:init",
    CONTEXT: "ofair:ui:context",
    SUBMIT: "ofair:ui:submit",
    RESULT: "ofair:ui:result",
    GENERATE: "ofair:ui:generate",
    GENERATE_RESULT: "ofair:ui:generate-result",
    RESIZE: "ofair:ui:resize",
    CLOSE: "ofair:ui:close",
  };

  var TARGETS = [
    { id: "HP", label: "生命", bucket: "resources", kind: "dice", sides: 8, rateLabel: "+1d8 / 点" },
    { id: "MP", label: "法力", bucket: "resources", kind: "fixed", value: 5, rateLabel: "+5 / 点" },
    { id: "ATKP", label: "物攻", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
    { id: "ATKM", label: "魔攻", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
    { id: "DEFP", label: "物防", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
    { id: "DEFM", label: "魔防", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
    { id: "PENP", label: "物穿", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
    { id: "PENM", label: "法穿", bucket: "stats", kind: "fixed", value: 1, rateLabel: "+1 / 点" },
  ];

  var state = {
    initialized: false,
    playerName: "角色",
    levelCurrent: 1,
    levelUpgraded: 1,
    bonus: 0,
    origins: {},
    existingSkills: [],
    existingActions: [],
    allocations: {},
    hpRolls: [],
    hpRollStash: [],
    candidates: [],
    selectedCandidateIndex: -1,
    remainingCalls: null,
    generating: false,
    submitting: false,
    autoGenDoneForLevel: null,
    pendingGenRequestId: null,
    pendingSubmitRequestId: null,
    requestSeq: 0,
    lastNotice: "",
  };

  var el = {
    app: document.getElementById("app"),
    charName: document.getElementById("charName"),
    levelHeadline: document.getElementById("levelHeadline"),
    levelSubtitle: document.getElementById("levelSubtitle"),
    pendingLevelsValue: document.getElementById("pendingLevelsValue"),
    remainingBonusValue: document.getElementById("remainingBonusValue"),
    errorBanner: document.getElementById("errorBanner"),
    errorText: document.getElementById("errorText"),
    errorDismissBtn: document.getElementById("errorDismissBtn"),
    noticeBanner: document.getElementById("noticeBanner"),
    noticeText: document.getElementById("noticeText"),
    noPendingPanel: document.getElementById("noPendingPanel"),
    allocSection: document.getElementById("allocSection"),
    allocGrid: document.getElementById("allocGrid"),
    resetAllocBtn: document.getElementById("resetAllocBtn"),
    skillSection: document.getElementById("skillSection"),
    remainingCallsBadge: document.getElementById("remainingCallsBadge"),
    specInput: document.getElementById("specInput"),
    generateBtn: document.getElementById("generateBtn"),
    skillStatus: document.getElementById("skillStatus"),
    skillFieldset: document.getElementById("skillFieldset"),
    skillGrid: document.getElementById("skillGrid"),
    skipCard: document.getElementById("skipCard"),
    skipRadio: document.getElementById("skipRadio"),
    summaryPreview: document.getElementById("summaryPreview"),
    closeBtn: document.getElementById("closeBtn"),
    submitBtn: document.getElementById("submitBtn"),
  };

  function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function unwrapShell(node) {
    var current = node;
    var guard = 0;
    while (
      isObject(current) &&
      Object.prototype.hasOwnProperty.call(current, "value") &&
      guard < 5
    ) {
      var keys = Object.keys(current);
      var onlyMeta = keys.every(function (k) {
        return k === "value" || k === "tags" || k === "detags" || k === "extend_tags" || k === "ref" || k === "active_when";
      });
      if (!onlyMeta) break;
      current = current.value;
      guard += 1;
    }
    return current;
  }

  function deepUnwrap(value) {
    var unwrapped = unwrapShell(value);
    if (Array.isArray(unwrapped)) {
      return unwrapped.map(deepUnwrap);
    }
    if (isObject(unwrapped)) {
      var out = {};
      var keys = Object.keys(unwrapped);
      for (var i = 0; i < keys.length; i += 1) {
        var key = keys[i];
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        out[key] = deepUnwrap(unwrapped[key]);
      }
      return out;
    }
    return unwrapped;
  }

  function readNumber(raw, fallback) {
    var val = unwrapShell(raw);
    return typeof val === "number" && Number.isFinite(val) ? val : fallback;
  }

  function readString(raw, fallback) {
    var val = unwrapShell(raw);
    return typeof val === "string" && val.trim() !== "" ? val.trim() : fallback;
  }

  function getNested(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i += 1) {
      cur = unwrapShell(cur);
      if (!isObject(cur)) return undefined;
      cur = cur[path[i]];
    }
    return cur;
  }

  function nextRequestId(prefix) {
    state.requestSeq += 1;
    return prefix + "-" + Date.now() + "-" + state.requestSeq;
  }

  function post(message) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, "*");
    }
  }

  function postResize() {
    var height = Math.ceil(document.documentElement.scrollHeight || document.body.scrollHeight || 420);
    post({ type: MSG.RESIZE, height: Math.max(220, Math.min(1200, height)) });
  }

  function rollD8() {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      var arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return (arr[0] % 8) + 1;
    }
    return Math.floor(Math.random() * 8) + 1;
  }

  function sumArray(nums) {
    var total = 0;
    for (var i = 0; i < nums.length; i += 1) {
      total += nums[i];
    }
    return total;
  }

  function totalAllocatedPoints() {
    var total = 0;
    for (var i = 0; i < TARGETS.length; i += 1) {
      total += state.allocations[TARGETS[i].id] || 0;
    }
    return total;
  }

  function getRemainingBonus() {
    return Math.max(0, state.bonus - totalAllocatedPoints());
  }

  function getPendingLevels() {
    return Math.max(0, state.levelCurrent - state.levelUpgraded);
  }

  function getTargetDelta(target) {
    var pts = state.allocations[target.id] || 0;
    if (pts <= 0) return 0;
    if (target.kind === "dice") {
      return sumArray(state.hpRolls);
    }
    return pts * target.value;
  }

  function getExistingSkillNames() {
    var seen = {};
    var names = [];
    for (var i = 0; i < state.existingSkills.length; i += 1) {
      var skill = state.existingSkills[i];
      if (!isObject(skill)) continue;
      var name = readString(skill.name, "");
      if (name && !seen[name]) {
        seen[name] = true;
        names.push(name);
      }
    }
    return names;
  }

  function showError(message) {
    el.errorText.textContent = message;
    el.errorBanner.hidden = false;
    postResize();
  }

  function clearError() {
    el.errorText.textContent = "";
    el.errorBanner.hidden = true;
  }

  function showNotice(message) {
    state.lastNotice = message;
    if (message) {
      el.noticeText.textContent = message;
      el.noticeBanner.hidden = false;
    } else {
      el.noticeText.textContent = "";
      el.noticeBanner.hidden = true;
    }
  }

  function resetPerLevelAllocations() {
    var map = {};
    for (var i = 0; i < TARGETS.length; i += 1) {
      map[TARGETS[i].id] = 0;
    }
    state.allocations = map;
    state.hpRolls = [];
    state.hpRollStash = [];
  }

  function applyPlayerSnapshot(player, payload, keepAllocations) {
    var p = isObject(player) ? player : {};
    var vars = isObject(unwrapShell(p.vars)) ? unwrapShell(p.vars) : {};

    var fallbackName = isObject(payload) ? readString(payload.name, "角色") : "角色";
    state.playerName = readString(p.name, fallbackName);

    var levelCurrent = readNumber(getNested(p, ["level", "current"]), readNumber(getNested(vars, ["level", "current"]), 1));
    var levelUpgraded = readNumber(getNested(p, ["level", "upgraded"]), readNumber(getNested(vars, ["level", "upgraded"]), 1));
    state.levelCurrent = Math.max(1, Math.floor(levelCurrent));
    state.levelUpgraded = Math.max(0, Math.floor(levelUpgraded));

    var rawBonus = p.bonus !== undefined ? p.bonus : vars.bonus;
    state.bonus = Math.max(0, Math.floor(readNumber(rawBonus, 0)));

    var origins = {};
    for (var i = 0; i < TARGETS.length; i += 1) {
      var t = TARGETS[i];
      var rawOrigin = getNested(p, [t.bucket, t.id, "origin"]);
      if (rawOrigin === undefined) {
        rawOrigin = getNested(vars, [t.bucket, t.id, "origin"]);
      }
      if (rawOrigin === undefined) {
        rawOrigin = getNested(p, [t.bucket, t.id, "max"]);
      }
      origins[t.id] = readNumber(rawOrigin, 0);
    }
    state.origins = origins;

    var rawSkills = p.skills !== undefined ? p.skills : vars.skills;
    var unwrappedSkills = deepUnwrap(rawSkills);
    state.existingSkills = Array.isArray(unwrappedSkills) ? unwrappedSkills : [];

    var rawActions = p.actions !== undefined ? p.actions : vars.actions;
    var unwrappedActions = deepUnwrap(rawActions);
    state.existingActions = Array.isArray(unwrappedActions) ? unwrappedActions : [];

    if (!keepAllocations) {
      resetPerLevelAllocations();
      state.candidates = [];
      state.selectedCandidateIndex = -1;
    }

    state.initialized = true;
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function renderHeader() {
    var pending = getPendingLevels();
    el.charName.textContent = state.playerName;
    el.pendingLevelsValue.textContent = String(pending);
    el.remainingBonusValue.textContent = String(getRemainingBonus());

    if (!state.initialized) {
      el.levelHeadline.textContent = "等待升级数据…";
      el.levelSubtitle.textContent = "正在与游戏会话建立连接";
      return;
    }

    if (pending > 0) {
      var nextUpgraded = Math.min(state.levelCurrent, state.levelUpgraded + 1);
      el.levelHeadline.textContent = "Lv." + state.levelUpgraded + " → Lv." + nextUpgraded + "（目标 Lv." + state.levelCurrent + "）";
      el.levelSubtitle.textContent =
        "本级结算后" + (pending > 1 ? "还剩 " + (pending - 1) + " 级待处理" : "将完成全部升级") +
        " · 总属性点 " + state.bonus + "（已分配 " + totalAllocatedPoints() + "）";
    } else {
      el.levelHeadline.textContent = "Lv." + state.levelCurrent + "（已完成全部升级）";
      el.levelSubtitle.textContent = "可用属性点余额：" + state.bonus;
    }
  }

  function createAllocRow(target) {
    var pts = state.allocations[target.id] || 0;
    var origin = state.origins[target.id] || 0;
    var delta = getTargetDelta(target);
    var nextOrigin = origin + delta;
    var remaining = getRemainingBonus();

    var row = document.createElement("div");
    row.className = "alloc-row" + (pts > 0 ? " has-delta" : "");

    var top = document.createElement("div");
    top.className = "alloc-row-top";

    var ident = document.createElement("div");
    ident.className = "alloc-ident";

    var labelEl = document.createElement("span");
    labelEl.className = "alloc-label";
    labelEl.textContent = target.label;

    var idEl = document.createElement("span");
    idEl.className = "alloc-id";
    idEl.textContent = target.id;

    ident.appendChild(labelEl);
    ident.appendChild(idEl);

    var rateEl = document.createElement("span");
    rateEl.className = "alloc-rate";
    rateEl.textContent = target.rateLabel;

    top.appendChild(ident);
    top.appendChild(rateEl);

    var bottom = document.createElement("div");
    bottom.className = "alloc-row-bottom";

    var preview = document.createElement("div");
    preview.className = "alloc-preview";

    var originSpan = document.createElement("span");
    originSpan.textContent = String(origin);
    preview.appendChild(originSpan);

    if (delta > 0) {
      var arrow = document.createTextNode(" → ");
      preview.appendChild(arrow);

      var nextSpan = document.createElement("span");
      nextSpan.className = "alloc-preview-next";
      nextSpan.textContent = String(nextOrigin);
      preview.appendChild(nextSpan);

      var deltaSpan = document.createElement("span");
      deltaSpan.className = "alloc-delta";
      deltaSpan.textContent = "(+" + delta + ")";
      preview.appendChild(deltaSpan);
    }

    var stepper = document.createElement("div");
    stepper.className = "stepper";

    var minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "stepper-btn";
    minusBtn.textContent = "−";
    minusBtn.disabled = state.submitting || pts <= 0;
    minusBtn.setAttribute("aria-label", "减少" + target.label + "加点");
    minusBtn.addEventListener("click", function () {
      decrementTarget(target);
    });

    var countSpan = document.createElement("span");
    countSpan.className = "stepper-count";
    countSpan.textContent = String(pts);

    var plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "stepper-btn";
    plusBtn.textContent = "+";
    plusBtn.disabled = state.submitting || remaining <= 0;
    plusBtn.setAttribute("aria-label", "增加" + target.label + "加点");
    plusBtn.addEventListener("click", function () {
      incrementTarget(target);
    });

    stepper.appendChild(minusBtn);
    stepper.appendChild(countSpan);
    stepper.appendChild(plusBtn);

    bottom.appendChild(preview);
    bottom.appendChild(stepper);

    row.appendChild(top);
    row.appendChild(bottom);

    if (target.kind === "dice" && (state.hpRolls.length > 0 || state.hpRollStash.length > 0)) {
      var strip = document.createElement("div");
      strip.className = "dice-strip";

      var prefix = document.createElement("span");
      prefix.textContent = "1d8 掷骰：";
      strip.appendChild(prefix);

      for (var i = 0; i < state.hpRolls.length; i += 1) {
        var chip = document.createElement("span");
        chip.className = "die-chip";
        chip.textContent = String(state.hpRolls[i]);
        strip.appendChild(chip);
      }

      if (state.hpRollStash.length > 0) {
        var lockNote = document.createElement("span");
        lockNote.textContent = "已锁定待用：";
        strip.appendChild(lockNote);
        for (var j = state.hpRollStash.length - 1; j >= 0; j -= 1) {
          var stashChip = document.createElement("span");
          stashChip.className = "die-chip die-chip-stash";
          stashChip.textContent = String(state.hpRollStash[j]);
          strip.appendChild(stashChip);
        }
      }

      row.appendChild(strip);
    }

    return row;
  }

  function renderAllocations() {
    clearChildren(el.allocGrid);
    for (var i = 0; i < TARGETS.length; i += 1) {
      el.allocGrid.appendChild(createAllocRow(TARGETS[i]));
    }
    el.resetAllocBtn.disabled = state.submitting || totalAllocatedPoints() === 0;
  }

  function formatEffects(effects) {
    var list = [];
    var unwrapped = deepUnwrap(effects);
    if (!isObject(unwrapped)) return list;
    var keys = Object.keys(unwrapped);
    for (var i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      var entry = unwrapped[key];
      if (isObject(entry)) {
        var expr = readString(entry.effect, "");
        if (expr) {
          list.push(key + "：" + expr);
        } else {
          list.push(key);
        }
      } else if (typeof entry === "string" && entry.trim() !== "") {
        list.push(key + "：" + entry.trim());
      }
    }
    return list;
  }

  function createSkillCard(item, index) {
    var instance = isObject(item.instance) ? deepUnwrap(item.instance) : deepUnwrap(item);
    var action = isObject(item.action) ? deepUnwrap(item.action) : null;
    var name = readString(instance.name, "未命名技能 " + (index + 1));
    var describe = readString(instance.describe, "暂无描述");
    var effects = formatEffects(instance.effects);
    var tags = Array.isArray(instance.attachtags)
      ? instance.attachtags.filter(function (t) { return typeof t === "string" && t.trim() !== ""; })
      : [];
    var isSelected = state.selectedCandidateIndex === index;

    var card = document.createElement("label");
    card.className = "skill-card" + (isSelected ? " selected" : "");

    var radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "skillChoice";
    radio.value = String(index);
    radio.className = "sr-only";
    radio.checked = isSelected;
    radio.disabled = state.submitting;
    radio.addEventListener("change", function () {
      if (radio.checked) {
        state.selectedCandidateIndex = index;
        renderSkills();
        renderFooter();
      }
    });
    card.appendChild(radio);

    var head = document.createElement("div");
    head.className = "skill-card-head";

    var nameWrap = document.createElement("div");
    nameWrap.className = "skill-name-wrap";

    var dot = document.createElement("span");
    dot.className = "radio-dot";
    dot.setAttribute("aria-hidden", "true");

    var nameEl = document.createElement("span");
    nameEl.className = "skill-name";
    nameEl.textContent = name;

    nameWrap.appendChild(dot);
    nameWrap.appendChild(nameEl);

    var badge = document.createElement("span");
    badge.className = "type-badge " + (action ? "type-badge-active" : "type-badge-passive");
    badge.textContent = action ? "主动技能" : "被动技能";

    head.appendChild(nameWrap);
    head.appendChild(badge);
    card.appendChild(head);

    var descEl = document.createElement("p");
    descEl.className = "skill-desc";
    descEl.textContent = describe;
    card.appendChild(descEl);

    if (effects.length > 0 || tags.length > 0) {
      var chipList = document.createElement("div");
      chipList.className = "chip-list";
      for (var i = 0; i < effects.length; i += 1) {
        var effChip = document.createElement("span");
        effChip.className = "chip";
        effChip.textContent = effects[i];
        chipList.appendChild(effChip);
      }
      for (var j = 0; j < tags.length; j += 1) {
        var tagChip = document.createElement("span");
        tagChip.className = "chip chip-tag";
        tagChip.textContent = "#" + tags[j];
        chipList.appendChild(tagChip);
      }
      card.appendChild(chipList);
    }

    if (action) {
      var actionMeta = document.createElement("div");
      actionMeta.className = "action-meta";
      var targetLabel = action.group === true ? "群体" : "单体";
      var actionDesc = readString(action.description, readString(action.notice, ""));
      actionMeta.textContent = "附带动作（" + targetLabel + "）" + (actionDesc ? "：" + actionDesc : "");
      card.appendChild(actionMeta);
    }

    return card;
  }

  function renderSkills() {
    if (state.remainingCalls !== null) {
      el.remainingCallsBadge.hidden = false;
      el.remainingCallsBadge.textContent = "剩余生成次数：" + state.remainingCalls;
    } else {
      el.remainingCallsBadge.hidden = true;
    }

    var noCallsLeft = state.remainingCalls !== null && state.remainingCalls <= 0;
    el.generateBtn.disabled = state.generating || state.submitting || noCallsLeft || getPendingLevels() === 0;
    if (state.generating) {
      el.generateBtn.textContent = "生成中…";
    } else if (state.candidates.length > 0) {
      el.generateBtn.textContent = "重新生成候选";
    } else {
      el.generateBtn.textContent = "生成技能候选";
    }
    el.specInput.disabled = state.generating || state.submitting || noCallsLeft;

    clearChildren(el.skillGrid);
    if (state.generating) {
      el.skillStatus.hidden = false;
      el.skillStatus.textContent = "正在根据你的当前属性与加点预览构思新技能候选，请稍候…";
    } else if (state.candidates.length === 0) {
      el.skillStatus.hidden = false;
      el.skillStatus.textContent = noCallsLeft
        ? "技能生成次数已用尽，你可以选择跳过技能学习直接提交加点。"
        : "尚未生成技能候选。点击「生成技能候选」获取 2 个定制技能。";
    } else {
      el.skillStatus.hidden = true;
      for (var i = 0; i < state.candidates.length; i += 1) {
        el.skillGrid.appendChild(createSkillCard(state.candidates[i], i));
      }
    }

    var skipSelected = state.selectedCandidateIndex < 0;
    el.skipRadio.checked = skipSelected;
    el.skipRadio.disabled = state.submitting;
    el.skipCard.className = "skip-card" + (skipSelected ? " selected" : "");
  }

  function buildSummaryParts() {
    var parts = [];
    for (var i = 0; i < TARGETS.length; i += 1) {
      var t = TARGETS[i];
      var pts = state.allocations[t.id] || 0;
      if (pts <= 0) continue;
      var delta = getTargetDelta(t);
      if (t.kind === "dice") {
        parts.push(t.label + " +" + delta + "（1d8=[" + state.hpRolls.join(",") + "]）");
      } else {
        parts.push(t.label + " +" + delta);
      }
    }
    if (state.selectedCandidateIndex >= 0 && state.candidates[state.selectedCandidateIndex]) {
      var item = state.candidates[state.selectedCandidateIndex];
      var inst = isObject(item.instance) ? deepUnwrap(item.instance) : deepUnwrap(item);
      var skillName = readString(inst.name, "新技能");
      parts.push("习得技能「" + skillName + "」");
    }
    return parts;
  }

  function renderFooter() {
    var pending = getPendingLevels();
    var parts = buildSummaryParts();

    if (pending <= 0) {
      el.summaryPreview.textContent = "无待处理升级";
      el.submitBtn.textContent = "确认完成升级";
      el.submitBtn.disabled = true;
      el.closeBtn.disabled = false;
      return;
    }

    var nextUpgraded = Math.min(state.levelCurrent, state.levelUpgraded + 1);
    var isFinal = nextUpgraded >= state.levelCurrent;
    var leftAfter = state.levelCurrent - nextUpgraded;

    if (parts.length > 0) {
      el.summaryPreview.textContent = "本级变更：" + parts.join("，");
    } else {
      el.summaryPreview.textContent = "本级暂未加点或选技能（可直接确认推进等级，点数将保留）";
    }

    if (state.submitting) {
      el.submitBtn.textContent = "提交中…";
    } else if (isFinal) {
      el.submitBtn.textContent = "确认完成升级";
    } else {
      el.submitBtn.textContent = "确认本级并继续下一级 (剩余 " + leftAfter + " 级)";
    }

    el.submitBtn.disabled = state.submitting || state.generating;
    el.closeBtn.disabled = state.submitting;
  }

  function renderAll() {
    var pending = getPendingLevels();
    el.noPendingPanel.hidden = pending > 0 || !state.initialized;
    el.allocSection.hidden = pending <= 0;
    el.skillSection.hidden = pending <= 0;
    renderHeader();
    if (pending > 0) {
      renderAllocations();
      renderSkills();
    }
    renderFooter();
    postResize();
  }

  function incrementTarget(target) {
    if (state.submitting || getRemainingBonus() <= 0) return;
    state.allocations[target.id] = (state.allocations[target.id] || 0) + 1;
    if (target.kind === "dice") {
      var rolled = state.hpRollStash.length > 0 ? state.hpRollStash.pop() : rollD8();
      state.hpRolls.push(rolled);
    }
    renderAll();
  }

  function decrementTarget(target) {
    var current = state.allocations[target.id] || 0;
    if (state.submitting || current <= 0) return;
    state.allocations[target.id] = current - 1;
    if (target.kind === "dice" && state.hpRolls.length > 0) {
      var popped = state.hpRolls.pop();
      state.hpRollStash.push(popped);
    }
    renderAll();
  }

  function buildPreviewVars() {
    var previewVars = {
      "player.bonus": getRemainingBonus(),
      "player.level.current": state.levelCurrent,
      "player.level.upgraded": state.levelUpgraded,
    };
    for (var i = 0; i < TARGETS.length; i += 1) {
      var t = TARGETS[i];
      var delta = getTargetDelta(t);
      if (delta > 0) {
        previewVars["player." + t.bucket + "." + t.id + ".origin"] = (state.origins[t.id] || 0) + delta;
      }
    }
    return previewVars;
  }

  function requestSkillChoices() {
    if (state.generating || state.submitting || getPendingLevels() === 0) return;
    if (state.remainingCalls !== null && state.remainingCalls <= 0) return;

    clearError();
    state.generating = true;
    var requestId = nextRequestId("gen");
    state.pendingGenRequestId = requestId;

    var spec = el.specInput.value.trim();
    var message = {
      type: MSG.GENERATE,
      requestId: requestId,
      generator: "skill_choices",
      count: 2,
      excludeNames: getExistingSkillNames(),
      previewVars: buildPreviewVars(),
    };
    if (spec !== "") {
      message.spec = spec;
    }

    renderSkills();
    renderFooter();
    postResize();
    post(message);
  }

  function submitCurrentLevel() {
    if (state.submitting || state.generating || getPendingLevels() <= 0) return;

    clearError();
    showNotice("");

    var nextUpgraded = Math.min(state.levelCurrent, state.levelUpgraded + 1);
    var isFinal = nextUpgraded >= state.levelCurrent;
    var remainingBonus = getRemainingBonus();

    var vars = {
      "player.level.upgraded": nextUpgraded,
      "player.bonus": remainingBonus,
    };

    for (var i = 0; i < TARGETS.length; i += 1) {
      var t = TARGETS[i];
      var delta = getTargetDelta(t);
      if (delta > 0) {
        vars["player." + t.bucket + "." + t.id + ".origin"] = (state.origins[t.id] || 0) + delta;
      }
    }

    if (state.selectedCandidateIndex >= 0 && state.candidates[state.selectedCandidateIndex]) {
      var chosen = state.candidates[state.selectedCandidateIndex];
      var skillInstance = isObject(chosen.instance) ? deepUnwrap(chosen.instance) : deepUnwrap(chosen);
      vars["player.skills"] = state.existingSkills.concat([skillInstance]);
      if (isObject(chosen.action)) {
        var actionDef = deepUnwrap(chosen.action);
        vars["player.actions"] = state.existingActions.concat([actionDef]);
      }
    }

    var parts = buildSummaryParts();
    var summary =
      "完成 Lv." + nextUpgraded + " 升级" +
      (parts.length > 0 ? "：" + parts.join("，") : "（保留属性点，未学习新技能）");

    var requestId = nextRequestId("sub");
    state.pendingSubmitRequestId = requestId;
    state.submitting = true;
    renderAll();

    post({
      type: MSG.SUBMIT,
      requestId: requestId,
      done: isFinal,
      summary: summary,
      vars: vars,
    });
  }

  function maybeAutoGenerateForCurrentLevel() {
    var pending = getPendingLevels();
    if (pending <= 0) return;
    if (state.candidates.length > 0 || state.generating) return;
    if (state.remainingCalls !== null && state.remainingCalls <= 0) return;
    if (state.autoGenDoneForLevel === state.levelUpgraded) return;
    state.autoGenDoneForLevel = state.levelUpgraded;
    requestSkillChoices();
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  }

  function handleMessage(event) {
    var data = event.data;
    if (!isObject(data) || typeof data.type !== "string") return;

    if (data.type === MSG.INIT) {
      applyTheme(data.theme);
      clearError();
      showNotice("");
      applyPlayerSnapshot(data.player, data.payload, false);
      renderAll();
      maybeAutoGenerateForCurrentLevel();
      return;
    }

    if (data.type === MSG.CONTEXT) {
      applyPlayerSnapshot(data.player, data.payload, false);
      el.specInput.value = "";
      renderAll();
      maybeAutoGenerateForCurrentLevel();
      return;
    }

    if (data.type === MSG.GENERATE_RESULT) {
      if (state.pendingGenRequestId && data.requestId && data.requestId !== state.pendingGenRequestId) {
        return;
      }
      state.generating = false;
      state.pendingGenRequestId = null;

      if (typeof data.remainingCalls === "number" && Number.isFinite(data.remainingCalls)) {
        state.remainingCalls = data.remainingCalls;
      }

      if (data.ok === true) {
        clearError();
        state.candidates = Array.isArray(data.items) ? data.items : [];
        state.selectedCandidateIndex = state.candidates.length > 0 ? 0 : -1;
      } else {
        showError(typeof data.error === "string" && data.error ? data.error : "生成技能候选失败，请重试。");
      }

      renderSkills();
      renderFooter();
      postResize();
      return;
    }

    if (data.type === MSG.RESULT) {
      if (state.pendingSubmitRequestId && data.requestId && data.requestId !== state.pendingSubmitRequestId) {
        return;
      }
      state.submitting = false;
      state.pendingSubmitRequestId = null;

      if (data.ok === true) {
        clearError();
        if (data.done === false) {
          resetPerLevelAllocations();
          state.candidates = [];
          state.selectedCandidateIndex = -1;
          showNotice("本级升级已保存，正在载入下一级…");
        } else {
          showNotice("全部升级已完成！");
        }
      } else {
        showError(typeof data.error === "string" && data.error ? data.error : "提交升级失败，请检查后重试。");
      }

      renderAll();
    }
  }

  el.resetAllocBtn.addEventListener("click", function () {
    if (state.submitting) return;
    for (var i = 0; i < TARGETS.length; i += 1) {
      state.allocations[TARGETS[i].id] = 0;
    }
    while (state.hpRolls.length > 0) {
      state.hpRollStash.push(state.hpRolls.pop());
    }
    renderAll();
  });

  el.generateBtn.addEventListener("click", requestSkillChoices);
  el.submitBtn.addEventListener("click", submitCurrentLevel);
  el.closeBtn.addEventListener("click", function () {
    post({ type: MSG.CLOSE });
  });
  el.errorDismissBtn.addEventListener("click", function () {
    clearError();
    postResize();
  });
  el.skipRadio.addEventListener("change", function () {
    if (el.skipRadio.checked) {
      state.selectedCandidateIndex = -1;
      renderSkills();
      renderFooter();
    }
  });

  window.addEventListener("message", handleMessage);

  if (typeof ResizeObserver === "function") {
    var ro = new ResizeObserver(function () {
      postResize();
    });
    ro.observe(el.app);
  }

  resetPerLevelAllocations();
  renderAll();
  post({ type: MSG.READY });
})();
