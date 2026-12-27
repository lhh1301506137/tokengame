"use strict";

// The stored v1 and v2 profiles stay unchanged until an actual new preference
// is saved. Trial deals are local examples and never become profile fields.
(function publish() {
  const identity = ["name", "avatar", "persona"];
  const scopes = ["global", "holdem", "zhajinhua"];
  const games = { global: "全局默认", holdem: "德州扑克", zhajinhua: "炸金花" };
  const examples = {
    natural: "这一轮突然安静了，先看看谁想把底池做大。",
    witty: "铺垫这么久，我还以为要收门票。",
    coach: "先看跟注要补多少，再想下一轮还愿不愿意继续。",
    analyst: "这轮加多少是一回事，还剩多少筹码是另一回事。",
    quiet: "别急，先算代价。",
  };
  const insightNotes = {
    off: "不附加本地试算。",
    price: "轮到你时，附上跟注需要的筹码。",
    equity: "轮到你时附上跟注成本。有已知手牌时，还会估算对随机对手的摊牌结果。",
  };
  function samplePreset(key, id) {
    const source = key === "style" ? examples : key === "insight" ? insightNotes : null;
    return source && Object.hasOwn(source, id) ? source[id] : "";
  }
  const scenarios = {
    holdem: [
      { label: "翻牌 · 同花听牌", own: ["As", "Js"], board: ["8s", "Ks", "4d"] },
      { label: "翻牌前 · 口袋 A", own: ["Ah", "Ac"], board: [] },
      { label: "转牌 · 两头顺", own: ["8c", "9d"], board: ["7h", "Ts", "2d", "Qh"] },
      { label: "河牌 · 谁能分池", own: ["8c", "7d"], board: ["As", "Ks", "Qs", "Js", "Ts"] },
    ],
    zhajinhua: [
      { label: "看牌 · 一对十", own: ["Ts", "Th", "4c"], board: [] },
      { label: "闷牌 · 尚未查看", own: null, board: [] },
      { label: "看牌 · 最小顺子", own: ["As", "2s", "3c"], board: [] },
      { label: "看牌 · 同花", own: ["8c", "Qc", "Kc"], board: [] },
    ],
  };

  function add(parent, tag, text, className) {
    const item = parent.ownerDocument.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    parent.append(item);
    return item;
  }

  function setupTrials(el) {
    const root = el("ai-trial"), scenario = el("ai-trial-sample"), players = el("ai-trial-players");
    let selection = "", game = "";
    const suit = { s: "♠", d: "♦", h: "♥", c: "♣" };
    function cards(tag, list) {
      const row = add(el("ai-trial-cards"), "div");
      add(row, "span", tag);
      for (const card of list) {
        const symbol = card?.at(-1);
        add(row, "b", card ? (card[0] === "T" ? "10" : card[0]) + suit[symbol] : "?",
          !card ? "blind" : symbol === "h" || symbol === "d" ? "red" : "black");
      }
    }
    function draw() {
      if (!root.open || !game || !globalThis.TokenGoldCardInsight) return;
      const key = [game, scenario.value, players.value].join("/");
      if (key === selection) return;
      const sample = scenarios[game][Number(scenario.value)];
      const opponents = Number(players.value);
      if (!sample || ![1, 2, 3].includes(opponents)) return;
      selection = key;
      const out = el("ai-trial-output"), note = el("ai-trial-note");
      out.replaceChildren();
      el("ai-trial-cards").replaceChildren();
      cards("本席", sample.own ?? [null, null, null]);
      if (sample.board.length) cards("公牌", sample.board);
      const result = globalThis.TokenGoldCardInsight.equity({ game, own: sample.own, board: sample.board,
        looked: !!sample.own, opponents });
      if (!result) {
        add(out, "p", "闷牌不能估算牌力。");
        note.textContent = "同样的底价，闷牌跟注付一份，看过牌后付两份。";
        return;
      }
      const stats = add(out, "dl");
      for (const [label, value] of [["独赢", result.win_pct], ["平局", result.tie_pct], ["均分权益", result.share_pct]]) {
        const stat = add(stats, "div");
        add(stat, "dt", label);
        add(stat, "dd", (result.method === "sample" ? "≈" : "") + value + "%");
      }
      note.textContent = (result.made_hand ? "当前" + result.made_hand + "。 " : "")
        + (result.method === "exact" ? "穷举 " : "抽样 ") + result.samples.toLocaleString("zh-CN")
        + " 种组合，假设对手拿随机牌并摊牌。均分权益包含平分底池的份额，不考虑对手打法、弃牌和边池。"
        + (game === "zhajinhua" ? "主动比牌遇到平局时发起者出局。" : "");
    }
    root.addEventListener("toggle", draw);
    for (const name of ["input", "change"]) root.addEventListener(name, e => { e.stopPropagation(); draw(); });
    return scope => {
      const id = scope === "zhajinhua" ? scope : "holdem";
      if (id === game) return;
      game = id;
      scenario.replaceChildren();
      scenarios[id].forEach(({ label }, i) => {
        add(scenario, "option", (id === "holdem" ? "德扑" : "炸金花") + " · " + label).value = String(i);
      });
      draw();
    };
  }

  // Duplicate only the blank game form before first render. No filled profile
  // or live controls are moved or cloned. Global and each game stay editable.
  function setupSecondGame(el) {
    const prefix = "ai-zhajinhua-";
    for (const [source, target] of [["ai-holdem-panel", "ai-zhajinhua-panel"], ["ai-behavior-panel", "ai-zhajinhua-behavior-panel"]]) {
      const clone = el(source).cloneNode(true);
      for (const item of clone.querySelectorAll("[id], [for], [aria-describedby], [name]")) {
        for (const attr of ["id", "for", "aria-describedby"]) {
          if (item.hasAttribute(attr)) item.setAttribute(attr, item.getAttribute(attr).replace(/^ai-(?:holdem-)?/, prefix));
        }
        if (item.name === "holdem-mode") item.name = "zhajinhua-mode";
      }
      el(target).replaceChildren(...clone.childNodes);
    }
    el("ai-zhajinhua-panel").querySelector("h2").textContent = "炸金花身份";
    el("ai-zhajinhua-tab").hidden = false;
  }

  // 只看选项来源。同一个值可以是“继承全局”，也可以是游戏单独选定。
  function scopeHint(draft, rules) {
    const names = key => rules.games.filter(g => draft.games[g.id]?.companion?.[key] == null)
      .map(g => g.name).join("、");
    if (!draft.companion) {
      const initial = rules.presets.styles.find(p => p.id === rules.defaultCompanion().style);
      return "首次开启计算时，" + names("style") + "默认都会启用「" + initial.label + "」风格。可按游戏单独设置。";
    }
    const styles = names("style"), insights = names("insight");
    const line = (list, label) => list ? list + "沿用全局" + label + "。" : label + "均由各游戏单独设置。";
    return styles === insights ? line(styles, "风格和计算") : line(styles, "风格") + line(insights, "计算");
  }

  function mount({ el, rules, graphemes, setBehavior, readBehavior }) {
    const options = rules.presets, defaults = rules.companionProfileContent();
    const group = el("ai-tool-settings"), controls = {};
    setupSecondGame(el);
    const trial = setupTrials(el);
    for (const scope of scopes) {
      const row = add(group, "div", undefined, "settings-fields");
      const pair = controls[scope] = { row };
      for (const [key, label] of [["style", "说话风格"], ["insight", "计算辅助"]]) {
        const host = add(row, "label", label);
        const input = pair[key] = add(host, "select");
        input.id = "ai-" + scope + "-" + key;
        input.setAttribute("aria-describedby", "ai-tool-scope-hint ai-tool-hint");
        if (scope !== "global") add(input, "option", "继承全局").value = "";
        for (const item of options[key + "s"]) add(input, "option", item.label).value = item.id;
      }
    }
    const z = key => el("ai-zhajinhua-" + key);
    function load(content) {
      for (const scope of scopes) {
        const layer = scope === "global" ? content.companion ?? defaults.companion
          : (content.games[scope] ?? {}).companion ?? defaults.games[scope].companion;
        for (const key of ["style", "insight"]) controls[scope][key].value = layer[key] ?? "";
      }
      const game = content.games.zhajinhua ?? defaults.games.zhajinhua;
      for (const key of identity) {
        z("inherit-" + key).checked = game.identity[key] === null;
        z(key).value = game.identity[key] ?? "";
      }
      setBehavior("ai-zhajinhua-", game.behavior, "max_public_speeches_per_hand");
    }
    function layer(scope) {
      return { style: controls[scope].style.value || null, insight: controls[scope].insight.value || null };
    }
    function content(base, keep) {
      const extra = { identity: Object.fromEntries(identity.map(key =>
        [key, z("inherit-" + key).checked ? null : z(key).value])),
        behavior: readBehavior("ai-zhajinhua-", "max_public_speeches_per_hand"), companion: layer("zhajinhua") };
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const global = layer("global"), holdem = layer("holdem");
      if (!keep && same(extra, defaults.games.zhajinhua) && same(global, defaults.companion)
        && same(holdem, defaults.games.holdem.companion)) return base;
      return { ...base, companion: global,
        games: { holdem: { ...base.games.holdem, companion: holdem }, zhajinhua: extra } };
    }
    function render(scope) {
      el("ai-builtins").hidden = scope === "modules";
      z("behavior-panel").hidden = scope !== "zhajinhua";
      const effective = {};
      for (const key of identity) {
        const inherited = z("inherit-" + key).checked;
        const input = z(key), display = z("effective-" + key);
        const value = effective[key] = inherited ? el("ai-profile-" + key).value : input.value;
        input.hidden = input.disabled = inherited;
        display.hidden = !inherited;
        display.textContent = value || (key === "avatar" ? effective.name : key === "persona" ? "中性语气" : "尚未填写昵称");
        z(key + "-source").textContent = inherited ? "继承全局档案" : key === "avatar"
          ? "留空显示炸金花昵称，也可填写最多 4 个字或表情。" : "仅炸金花使用";
      }
      const length = graphemes(effective.name);
      z("name-count").textContent = length + "/10" + (length > 10 ? " · 请缩短昵称" : "");
      z("name-count").dataset.invalid = String(length > 10);
      z("name").setAttribute("aria-invalid", String(!effective.name.trim() || length > 10));
      z("persona-count").textContent = graphemes(effective.persona) + "/500";
      if (scope === "zhajinhua") {
        el("ai-preview-name").textContent = effective.name || "未填写昵称";
        const avatar = el("ai-preview-avatar");
        avatar.textContent = effective.avatar || effective.name || "…";
        avatar.dataset.wide = String(graphemes(avatar.textContent) > 2);
      }
      if (!scopes.includes(scope)) return;
      for (const key of scopes) controls[key].row.hidden = key !== scope;
      const selected = layer(scope), common = layer("global");
      const style = options.styles.find(item => item.id === (selected.style || common.style));
      const tool = options.insights.find(item => item.id === (selected.insight || common.insight));
      if (!style || !tool) return;
      for (const key of ["style", "insight"]) {
        const inherited = options[key + "s"].find(item => item.id === common[key]);
        for (const id of scopes.slice(1)) controls[id][key].options[0].textContent = "继承全局 · " + inherited.label;
      }
      el("ai-tool-scope").textContent = games[scope];
      el("ai-voice-example").textContent = samplePreset("style", style.id);
      el("ai-tool-hint").textContent = style.description + samplePreset("insight", tool.id)
        + " 这两项也适用于新版 Codex 桌面转发。";
      trial(scope);
    }
    return { load, content, render, samplePreset };
  }
  // 只记录现有控件的位置和选区。标题取固定词表，不读取昵称、模块名称或任何输入值。
  function resumeField(control, scope) {
    if (scope === "modules") {
      const key = control.dataset.field;
      const names = {name:"模块名称", kind:"模块类型", scope:"使用范围", enabled:"启用模块", text:"配置内容"};
      return control.closest("#ai-module-list") && Object.hasOwn(names, key) ? names[key] : null;
    }
    if (!scopes.includes(scope)) return null;
    const common = scope === "global";
    const prefix = scope === "holdem" ? "ai-" : "ai-" + scope + "-";
    const id = control.id;
    const fields = {name:"昵称", avatar:"文字头像", persona:"人格提示词"};
    for (const key of identity) {
      if (id === (common ? "ai-profile-" : "ai-" + scope + "-") + key) return fields[key];
      if (!common && id === prefix + "inherit-" + key) return fields[key] + "继承";
    }
    if (id === "ai-" + scope + "-style") return "说话风格";
    if (id === "ai-" + scope + "-insight") return "计算辅助";
    if (id === prefix + "max-wait") return "单次等待";
    if (id === prefix + "max-speeches") return "发言上限";
    if (id === prefix + "behavior-custom" || id === prefix + "behavior-default") return "发言习惯";
    return null;
  }

  function mountResume({el, snapshot, selectTab, focus}) {
    const form = el("ai-profile-form"), panel = el("studio-resume-panel"), label = el("studio-resume-label");
    let active = false, last = null, pending = false;
    function hide() {
      panel.hidden = true;
      label.textContent = "";
    }
    function clear() {
      last = null;
      pending = false;
      hide();
    }
    function valid() {
      if (!last) return false;
      const now = snapshot();
      return now.dirty && now.seat && now.seat === last.seat && now.epoch === last.epoch &&
        now.edit === last.edit && form.contains(last.control) && !last.control.disabled;
    }
    function rememberCaret() {
      const {selectionStart:start, selectionEnd:end, selectionDirection:direction, scrollTop} = last.control;
      last.caret = Number.isInteger(start) && Number.isInteger(end) ? {start,end,direction,scrollTop} : null;
    }
    function edited({target}) {
      if (!active) return;
      const {scope,seat,epoch,edit,dirty} = snapshot();
      clear();
      if (!seat || !dirty) return;
      const field = resumeField(target, scope);
      if (!field || target.disabled) return;
      last = {scope,seat,epoch,edit,field,control:target};
    }
    form.addEventListener("input", edited);
    form.addEventListener("change", edited);
    function workspace(visible) {
      if (!valid()) clear();
      // 表单隐藏前读取最新选区。点击导航时，焦点可能已离开文本框。
      if (active && !visible && last) {
        rememberCaret();
        pending = true;
      }
      active = visible;
      if (!active || !pending || !last) return hide();
      const scope = last.scope === "modules" ? "能力与成长" : last.scope === "global" ? "全局档案" : games[last.scope];
      label.textContent = scope + " · " + last.field;
      panel.hidden = false;
    }
    el("studio-resume").addEventListener("click", () => {
      if (!active || !pending || panel.hidden) return;
      if (!valid()) return clear();
      const {scope,control,caret} = last;
      pending = false;
      hide();
      selectTab(scope);
      if (!valid() || control.closest("[hidden]")) return clear();
      focus(control);
      if (caret) {
        control.setSelectionRange(caret.start, caret.end, caret.direction);
        control.scrollTop = caret.scrollTop;
      }
    });
    el("studio-resume-dismiss").addEventListener("click", () => {
      if (!active || panel.hidden) return;
      clear();
      focus(el("studio-title"));
    });
    return {workspace, clear};
  }
  globalThis.TokenGoldStudioCompanion = Object.freeze({ mount, scopeHint, mountResume });
})();
