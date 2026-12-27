import * as shared from "./ai-profile-rules.js";

const rules = shared.default ? shared.default() : globalThis.TokenGoldProfileRules;
const perHand = "max_public_speeches_per_hand";
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const gameName = id => rules.games.find(game => game.id === id)?.name;
const moduleLabel = item => [item.kind === "growth_note" ? "成长笔记" : "能力提示", item.name,
  item.scope === "global" ? "全局" : gameName(item.scope)].join(" · ");

// A draft never receives a real revision. The local placeholder only satisfies
// the existing resolver. Neither identity nor revision goes into the preview.
function resolveDraft(content, gameId) {
  return rules.resolveAiProfile({ profile_id: "00000000-0000-4000-8000-000000000001",
    schema: rules.schemaFor(content), revision: 1, content }, gameId);
}

function effective(p, gameId) {
  const game = rules.resolveAiProfile(p, gameId);
  return snapshot(game, p.content);
}
function snapshot(game, content) {
  const fields = {};
  for (const key of ["name", "avatar", "persona", perHand, "max_wait_ms"]) {
    const source = game.sources[key];
    const inherited = source.startsWith("global");
    let label = inherited ? "全局" : content.games[game.game_id] ? gameName(game.game_id) + "专属" : "旧版";
    if (key === "avatar" && (inherited ? content.global : content.games[game.game_id]?.identity)?.avatar === "") {
      label += " · 跟随昵称";
    }
    if (key === perHand || key === "max_wait_ms") {
      label += game.behavior.mode === "default" ? " · 默认" : " · 自定义";
    }
    fields[key] = { value: game.identity[key] ?? game.behavior[key], source: label };
  }
  for (const key of ["style", "insight"]) {
    const setting = game.companion ?? rules.defaultCompanion();
    const label = rules.presets[key + "s"].find(entry => entry.id === setting[key]).label;
    // Legacy profiles and the default seat send no built-in voice at all.
    fields[key] = !game.companion && key === "style" ? { id: null, value: "未附加风格", source: "未设置" }
      : { id: setting[key], value: label, source: game.sources[key]?.startsWith("games.") ? gameName(game.game_id) + "专属" : "全局" };
  }
  return { fields, modules: game.modules ?? [] };
}

const fieldNames = { name: "昵称", avatar: "文字头像", persona: "人格提示词",
  [perHand]: "每手公开发言上限", max_wait_ms: "单次等待上限", style: "说话风格", insight: "计算辅助" };

// 档案变动与在桌换版共用生效模块的顺序、名称、类型和内容。摘要不输出自由文本。
const activeModules = list => list.map(m => [m.kind, m.name, m.config.text]);
const amount = (key, value) => key === "max_wait_ms" ? value / 1000 + " 秒" : key === perHand ? value + " 条" : value;

const compactLabels = {style:"风格", insight:"计算", [perHand]:"发言上限", max_wait_ms:"单次等待"};

function changedSource(key, from, to) {
  if (from.split(" · ")[0] !== to.split(" · ")[0]) {
    return to.startsWith("全局") ? "继承全局" : "改为专属";
  }
  if (key === "avatar") return to.endsWith("跟随昵称") ? "改为跟随昵称" : "改为固定文字";
  return to.replace(" · ", "");
}

// 继承中的字段指向全局。刚从专属切回继承时，用户改的是本游戏的开关。
function editTarget(base, draft, gameId, field) {
  const saved = base.games[gameId], game = draft.games[gameId];
  const localPrefix = gameId === "holdem" ? "ai-" : "ai-" + gameId + "-";
  const local = control => ({scope:gameId, control});
  const global = control => ({scope:"global", control});
  if (field === "style" || field === "insight") {
    return game?.companion?.[field] != null || saved?.companion?.[field] != null
      ? local("ai-" + gameId + "-" + field) : global("ai-global-" + field);
  }
  if (field === perHand || field === "max_wait_ms") {
    const suffix = field === perHand ? "max-speeches" : "max-wait";
    if (game?.behavior.mode === "custom") return local(localPrefix + suffix);
    if (saved?.behavior.mode === "custom") return local(localPrefix + "behavior-default");
    return global("ai-global-" + (draft.global_behavior?.mode === "custom" ? suffix : "behavior-default"));
  }
  if (game?.identity[field] != null) return local("ai-" + gameId + "-" + field);
  if (saved?.identity[field] != null) return local(localPrefix + "inherit-" + field);
  return global("ai-profile-" + field);
}

// 生效顺序是先全局后游戏。仅保留表单序号和字段，不把模块标识或正文交给导航。
function moduleTarget(before, after, base, draft) {
  const old = before.modules, active = after.modules;
  const items = draft.modules ?? [];
  const at = (item, part) => ({scope:"modules", control:"ai-module-list",
    index:items.findIndex(m => m.id === item.id), part});
  const section = {scope:"modules",control:"ai-modules-title"};
  for (let i = 0; i < Math.max(old.length, active.length); i++) {
    const from = old[i], to = active[i];
    if (from && to && same(activeModules([from]), activeModules([to]))) continue;
    if (from && !active.some(m => m.id === from.id)) {
      const existing = items.find(m => m.id === from.id);
      if (existing) return at(existing, existing.enabled ? "scope" : "enabled");
      if (!to || old.some(m => m.id === to.id)) return section;
    }
    if (!to) return section;
    const prior = base.modules?.find(m => m.id === to.id);
    const part = !prior ? "name" : !prior.enabled ? "enabled" : prior.scope !== to.scope ? "scope"
      : prior.name !== to.name ? "name" : prior.kind !== to.kind ? "kind" : prior.config.text !== to.config.text ? "text" : "name";
    return at(to, part);
  }
  return section;
}

// 比较本页读过的档案与当前编辑区。空档案以初始草稿为参照，不能用预演选中的历史版。
export function draftImpact(profile, draft) {
  const base = profile?.content ?? rules.defaultProfileContent();
  const edited = rules.validateProfileContent(draft);
  if (same(rules.validateProfileContent(base, { stored:true }), edited)) return null;
  const rows = rules.games.map(({id, name}) => {
    const before = profile ? effective(profile, id) : snapshot(resolveDraft(base, id), base);
    const after = snapshot(resolveDraft(edited, id), edited);
    const values = [], identity = [], sources = [];
    for (const [key, label] of Object.entries(fieldNames)) {
      const from = before.fields[key], to = after.fields[key];
      const short = compactLabels[key];
      const change = text => ({field:key, text, target:editTarget(base, edited, id, key)});
      if (from.value !== to.value) {
        if (short) values.push(change(short + "　" + amount(key,from.value) + " → " + amount(key,to.value)));
        else identity.push(change(label));
      } else if (from.source !== to.source) {
        const source = changedSource(key, from.source, to.source);
        sources.push(change((short || label) + " " + source + "，当前值不变"));
      }
    }
    if (!same(activeModules(before.modules), activeModules(after.modules))) identity.push({
      field:"modules", text:"文本模块", target:moduleTarget(before, after, base, edited),
    });
    const changes = values.concat(identity, sources);
    return {id, name, changes, lines:changes.map(change => change.text)};
  });
  const title = profile ? "与本页已读第 " + profile.revision + " 版对比" : "与初始草稿对比";
  return {title, rows, note:rows.some(r => r.lines.length)
    ? "保存不会更换在桌搭档。下次接入时按会话能力采用。"
    : "仅档案内容变化。全局选项可能已被游戏专属设置覆盖，停用的模块也不参与对局。"};
}

// Only summarized, non-player-authored labels leave this comparison. In
// particular the active profile's text is never cached just to show a badge.
export function createSeatImpact() {
  const seen = new WeakMap();
  return function compare({ binding, revision, profile, gameId, route, cards, basis }) {
    const api = route === "api";
    const desktop = route === "desktop_game" || api;
    if (!binding || !profile || !gameName(gameId) || binding.profileRevision !== revision
      || !(desktop || ["connected", "awaiting_first_turn", "resume_on_play"].includes(route))
      || (desktop && gameId !== "holdem" && !(cards && gameId === "zhajinhua"))
      || (revision !== null && (!Number.isSafeInteger(revision) || revision < 1
        || binding.profileId !== profile.profile_id || revision >= profile.revision))) return null;
    const cached = seen.get(binding)?.get(profile);
    if (cached && cached.profileId === profile.profile_id && cached.head === profile.revision && cached.gameId === gameId && cached.route === route
        && cached.cards === cards && cached.revision === revision) return cached.result;
    try {
      const after = effective(profile, gameId);
      let before;
      if (revision === null) {
        const defaults = rules.defaultProfileContent();
        before = snapshot(resolveDraft(defaults, gameId), defaults);
      } else {
        if (basis?.profile_id !== profile.profile_id || basis?.revision !== revision) return { read: true };
        before = effective(basis, gameId);
      }
      const applied = [], ignored = [];
      for (const [key, name] of Object.entries(fieldNames)) {
        const a = before.fields[key], b = after.fields[key];
        if (a.value === b.value) continue;
        if (desktop && (key === "persona" || (!cards && ["style", "insight"].includes(key)))) {
          ignored.push(name);
        } else if (["name", "avatar", "persona"].includes(key)) {
          applied.push(name);
        } else {
          applied.push(name + " " + amount(key,a.value) + " → " + amount(key,b.value));
        }
      }
      // The resolver already discarded disabled/unrelated modules and applied
      // the actual scope ordering. Scope and local UUID are not voice settings.
      if (!same(activeModules(before.modules), activeModules(after.modules))) {
        (desktop ? ignored : applied).push("文本模块");
      }
      const result = { title: gameName(gameId) + " · " + (api ? "模型 API" : desktop ? "桌面转发" : "独立游戏会话"), applied, ignored };
      if (!seen.has(binding)) seen.set(binding, new WeakMap());
      seen.get(binding).set(profile, { profileId: profile.profile_id, head: profile.revision, gameId, route, cards, revision, result });
      return result;
    } catch { return null; }
  };
}

function describeField(key, field) {
  let value = field.value;
  if (key === "max_wait_ms") value = value / 1000 + " 秒";
  if (key === perHand) value += " 条";
  if (key === "persona" && !value.trim()) value = "（中性语气）";
  return field.source + "\n" + value;
}

function changes(before, after) {
  const rows = [];
  for (const [key, label] of Object.entries(fieldNames)) {
    const old = before.fields[key], next = after.fields[key];
    if (!same(old, next)) rows.push({
      label: old.value === next.value ? label + " · 仅来源变化" : label,
      from: describeField(key, old), to: describeField(key, next),
    });
  }
  const index = source => new Map(source.modules.map(item => [item.id, item]));
  const old = index(before), next = index(after);
  const note = item => item ? moduleLabel(item) + "\n" + item.config.text : "本游戏未采用";
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(id), b = next.get(id);
    if (same(a, b)) continue;
    rows.push({ label: !a ? "新增模块" : !b ? "移除模块" : "修改模块", from: note(a), to: note(b) });
  }
  // Compare relative order only among the modules active on both sides.
  const kept = [...old.keys()].filter(key => next.has(key));
  if (!same(kept, [...next.keys()].filter(key => old.has(key)))) {
    const order = list => list.map((item, i) => (i + 1) + ". " + moduleLabel(item)).join("\n");
    rows.push({ label: "模块顺序", from: order(before.modules), to: order(after.modules) });
  }
  return rows;
}

const scenes = [
  ["玩家发言", "对手刚说「这把我可不让你了」，还没有新的行动。", "能接住玩笑，又不把对方的话当成牌力证据吗？"],
  ["局势变化", "轮到你行动前，对手刚刚加注。", "建议能抓住变化、及时说清理由，并把决定留给你吗？"],
  ["重复话题", "搭档刚刚提醒过你，对手重复上句话，牌局没有新变化。", "有没有要求搭档少重复，没必要开口时保持沉默？"],
];

function scenarioText(index, gameId) {
  if (index !== 1) return scenes[index][1];
  if (gameId === "holdem") return "翻牌是 A♠、8♦、3♣。对手把下注从 4 加到 12，轮到你。";
  if (gameId === "zhajinhua") return "你还没看牌。对手把底价从 1 加到 2，轮到你。";
  return scenes[index][1];
}

function settingsText(snapshot) {
  const f = snapshot.fields;
  return ["人格\n" + (f.persona.value.trim() ? f.persona.value : "中性语气"),
    ...snapshot.modules.map(item => moduleLabel(item) + "\n" + item.config.text),
    ...(snapshot.modules.length ? [] : ["没有启用适用于本游戏的模块。"])].join("\n\n");
}

function explain(snapshot, desktop, gameId, index, point) {
  const api = desktop === "api";
  const preset = api || desktop === "cards-v1";
  if (desktop && gameId !== "holdem" && !(preset && gameId === "zhajinhua")) {
    return { text:"该游戏不支持桌面转发。" };
  }
  const f = snapshot.fields;
  const limits = "每手最多 " + f[perHand].value + " 条公开发言，单次最多等待 " + f.max_wait_ms.value / 1000 + " 秒。";
  const features = "风格 · " + f.style.value + "　计算 · " + f.insight.value;
  if (point && desktop && !preset) return { text:limits + "\n该桌面版本不接收内置风格和计算提示。" };
  if (point) {
    const style = rules.presets.styles.find(item => item.id === f.style.id)?.description;
    return {
      quote: f.insight.id === "off" ? "不附加跟注成本" : point.price,
      text: [f.insight.id === "equity" ? "牌谱不含底牌，不能还原胜率估算。" : "",
        style ? f.style.value + " · " + style : f.style.value, limits].filter(Boolean).join("\n"),
      config: !desktop && f.persona ? settingsText(snapshot) : "",
    };
  }
  if (desktop) return { text:[limits, ...(preset ? [features] : []),
    index === 1 ? scenarioText(index, gameId) : "能感知聊天事件，不读取原文。",
    api ? "模型 API 不接收工作室人格或文本模块。" : "桌面转发不读取工作室人格或模块。"].join("\n") };
  return { text:[limits, features, scenarioText(index, gameId), settingsText(snapshot)].join("\n\n") };
}

export function createProfileLab({ root, onDraft, onLoad, adjust, returnButton, ask, backToReview,
  trialNote, trialStamp, undoTrial, draftPanel, locateDraft }) {
  const doc = root.ownerDocument;
  function node(parent, tag, text = "", className = "") {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function showDraftImpact(data) {
    if (!draftPanel) return;
    draftPanel.hidden = !data;
    draftPanel.replaceChildren();
    if (!data) return;
    node(draftPanel, "h3", "保存前 · " + data.title);
    const grid = node(draftPanel, "div", "", "draft-games");
    for (const row of data.rows) {
      const card = node(grid, "div", "", "draft-game");
      card.id = "studio-draft-" + row.id;
      node(card, "strong", row.name);
      if (!row.lines.length) node(card, "span", "配置不变", "hint");
      for (const {field, text, target} of row.changes) {
        if (!locateDraft) { node(card, "span", text); continue; }
        const label = target.scope === "global" ? "全局" : target.scope === "modules" ? "能力与成长" : row.name;
        const link = node(card, "button", "", "draft-change");
        link.type = "button";
        link.setAttribute("data-draft-game", row.id);
        link.setAttribute("data-draft-field", field);
        link.setAttribute("aria-label", row.name + " · " + text + "，前往" + label + "设置");
        node(link, "span", text);
        node(link, "small", label === row.name ? "本游戏" : label);
        link.addEventListener("click", () => {
          if (link.isConnected && !draftPanel.hidden) locateDraft(row.id, field, target, label);
        });
      }
    }
    node(draftPanel, "p", data.note, "hint");
  }
  const panel = node(root, "details");
  node(panel, "summary", "版本对比与预演");
  const body = node(panel, "div", "", "lab-body");
  const controls = node(body, "div", "", "lab-controls");
  function select(parent, title, id, choices) {
    const label = node(parent, "label", title);
    const element = node(label, "select");
    element.id = id;
    element.setAttribute("aria-label", title);
    for (const [value, text] of choices) node(element, "option", text).value = value;
    return element;
  }
  const version = select(controls, "参照版本", "lab-version", []);
  const target = select(controls, "对比对象", "lab-target", [["draft", "编辑区草稿"], ["saved", "当前保存版"]]);
  const game = select(controls, "对比游戏", "lab-game", rules.games.map(item => [item.id, item.name]));
  const actions = node(body, "div", "", "lab-actions");
  function button(title, id) {
    const el = node(actions, "button", title, "ghost");
    el.type = "button";
    el.id = id;
    return el;
  }
  const load = button("读取此版", "lab-load"), apply = button("载入编辑区", "lab-apply");
  const status = node(actions, "span", "", "local-status");
  status.setAttribute("role", "status");
  const summary = node(body, "p", "", "lab-count");
  summary.id = "lab-diff-count";
  const diff = node(body, "div", "", "lab-diff");
  const simulation = node(body, "section", "", "lab-simulation");
  const scene = select(simulation, "预演场景", "lab-scene", scenes.map(([name], i) => [String(i), name]));
  const handPanel = node(simulation, "div", "", "lab-hand");
  const handTitle = node(handPanel, "h3");
  handTitle.id = "lab-hand-title";
  handTitle.tabIndex = -1;
  const situation = node(handPanel, "p", "", "lab-situation");
  situation.setAttribute("aria-live", "polite");
  const board = node(handPanel, "div", "", "lab-board");
  board.setAttribute("aria-label", "决定前的公共牌");
  const navigation = node(handPanel, "div", "", "lab-actions");
  function navButton(id, label, handler) {
    const btn = node(navigation, "button", label, "ghost");
    btn.type = "button";
    btn.id = id;
    btn.addEventListener("click", handler);
    return btn;
  }
  const previous = navButton("lab-previous", "上个决定", () => move(-1));
  const nextPoint = navButton("lab-next", "下个决定", () => move(1));
  const edit = navButton("lab-adjust", "调整搭档", () => {
    if (!rehearsal || !current.draft || current.busy || pending || handPanel.hidden) return;
    if (trialStamp && undoTrial) {
      target.value = "draft";
      const t = rehearsal.trial ??= { guard:trialStamp(), changes:{}, legacy:!current.draft.companion };
      t.editing = true;
      // 记录下拉框本身。空值表示继承，不能把它替换为当时解析得到的全局选项。
      const layer = current.draft.games[game.value]?.companion;
      t.start = Object.fromEntries(trialKeys.map(key => [key, t.changes[key]?.before ?? layer?.[key] ?? ""]));
      draw();
    }
    adjust?.(game.value);
  });
  edit.hidden = !adjust;
  const back = navButton("lab-back-review", "返回这条发言", () => {
    if (rehearsal?.origin !== "table" || current.busy || pending) return;
    const restored = backToReview?.();
    forgetHand("table");
    if (!restored) status.textContent = "这条发言已不可用。回到牌桌查看最新进度。";
  });
  navButton("lab-examples", "换回示例", () => { forgetHand(); scene.focus?.(); });
  const trialPanel = node(handPanel, "div", "", "lab-trial");
  const trialSummary = node(trialPanel, "p");
  trialSummary.id = "lab-trial-summary";
  trialSummary.setAttribute("role","status");
  const undo = node(trialPanel, "button", "撤回本次试调", "ghost");
  undo.id = "lab-undo-trial";
  undo.type = "button";
  const lead = node(simulation, "p", "", "lab-prompt");
  const note = node(simulation, "p", "", "hint");
  const match = node(simulation, "div", "", "lab-pair");
  const footer = node(body, "p", "", "hint");
  footer.textContent = "预演不调用模型，不生成回复，也不会改动档案。可在个人面板的本机牌谱中选择「用这手预演」。实际发言还受房间规则、调用预算和会话能力限制。";
  // These controls live inside the studio form. Browsing revisions is not an edit.
  for (const type of ["input", "change"]) root.addEventListener(type, event => event.stopPropagation());

  let current = null, pending = null, rehearsal = null;
  const trialKeys = ["style", "insight"];
  const preset = (key, value) => value ? rules.presets[key + "s"].find(x => x.id === value)?.label : "继承全局";
  function finishTrial(nextScope) {
    if (nextScope && nextScope === rehearsal?.gameId) return;
    if (rehearsal?.trial) rehearsal.trial.editing = false;
    if (trialNote) { trialNote.textContent = ""; trialNote.hidden = true; }
  }
  function hideTrial() {
    trialPanel.hidden = undo.hidden = true;
    trialSummary.textContent = "";
    if (trialNote) { trialNote.textContent = ""; trialNote.hidden = true; }
  }
  function endTrial() {
    if (rehearsal) delete rehearsal.trial;
    hideTrial();
  }
  // 表单在派发 input/change 时同步调用。只接收本游戏两个固定标识的预设值。
  function trialEdit(id, value) {
    const t = rehearsal?.trial;
    if (!t) return;
    const key = trialKeys.find(k => id === "ai-" + rehearsal.gameId + "-" + k);
    if (!key) return;
    if (!t.editing || !preset(key, value)) {
      // 从预演返回后手动改同一项时，旧撤回不能再碰该项。
      delete t.changes[key];
      return;
    }
    t.guard.edit++;
    const before = t.changes[key]?.before ?? t.start[key];
    if (value === before) delete t.changes[key];
    else t.changes[key] = {key, before, after:value};
  }
  function changedFields(t) {
    return trialKeys.map(key => t.changes[key]).filter(Boolean);
  }
  function showTrial(waiting) {
    const t = rehearsal.trial;
    if (!t || !current.draft || target.value !== "draft") return;
    const draft = current.draft, scope = rehearsal.gameId;
    const layer = draft.games[scope]?.companion;
    for (const key of trialKeys) {
      if (t.changes[key] && t.changes[key].after !== (layer?.[key] ?? "")) delete t.changes[key];
    }
    const fields = changedFields(t);
    const natural = preset("style","natural");
    if (trialNote && t.editing) {
      trialNote.hidden = false;
      trialNote.textContent = !draft.companion
        ? "首次开启计算也会启用全局「" + natural + "」风格，其他继承全局的游戏同样受影响。"
        : "正在试调" + gameName(scope) + "。返回预演后可撤回本次风格和计算选择。";
    }
    if (!fields.length) return;
    const describe = c => (c.key === "style" ? "风格" : "计算") + " · " +
      preset(c.key,c.before) + " → " + preset(c.key,c.after);
    const lines = [gameName(scope) + " · 本次试调", ...fields.map(describe)];
    if (t.legacy && draft.companion) {
      const style = preset("style",draft.companion.style);
      lines.push("全局风格已启用「" + style + "」，其他继承全局的游戏也会使用。");
    }
    trialSummary.textContent = lines.join("\n");
    trialPanel.hidden = undo.hidden = false;
    undo.disabled = waiting;
  }
  undo.addEventListener("click", () => {
    const t = rehearsal?.trial;
    if (!t || undo.hidden || undo.disabled || current.busy || pending || !current.draft) return;
    const changes = changedFields(t);
    if (!changes.length) return;
    endTrial();
    const ok = undoTrial(rehearsal.gameId, changes, t.guard);
    draw();
    if (!rehearsal || handPanel.hidden) return;
    trialPanel.hidden = false;
    trialSummary.textContent = ok ? "已撤回本次试调。其他编辑已保留，继承项跟随当前全局设置。"
      : "设置已变化，未撤回。请核对当前草稿。";
    focusDecision();
  });
  function focusDecision() {
    finishTrial();
    if (!rehearsal || handPanel.hidden) return;
    panel.open = true;
    handTitle.focus({preventScroll:true});
    handTitle.scrollIntoView({block:"start"});
  }
  returnButton?.addEventListener("click", focusDecision);
  function move(delta) {
    if (!rehearsal || pending || current?.busy) return;
    const next = rehearsal.index + delta;
    if (!rehearsal.points[next]) return;
    rehearsal.index = next;
    draw();
  }
  function forgetHand(origin) {
    if (!rehearsal || (origin && origin !== rehearsal.origin)) return;
    rehearsal = null;
    draw();
  }
  function rehearse({ gameId, number, points, step, origin = "library" }, timing) {
    if (!current?.draft || current.busy || pending || current.testOnly || !gameName(gameId) || !points.length) return false;
    const exact = points.findIndex(point => point.step === step);
    // 从一条发言过来只能看这一步。普通牌谱仍然可以自由切换决定。
    if (origin === "table" && (points.length !== 1 || exact !== 0 || !backToReview)) return false;
    const index = exact >= 0 ? exact : 0;
    rehearsal = { number, points, index, gameId, origin, waiting:origin === "table" && timing === "before-reply" };
    if (!current.profile) {
      // 第一次试用没有存档可比。只留下四个预设字段，不保留人格、昵称或模块正文。
      const { fields } = snapshot(resolveDraft(current.draft, gameId), current.draft);
      rehearsal.initial = { fields: { style: fields.style, insight: fields.insight,
        [perHand]: fields[perHand], max_wait_ms: fields.max_wait_ms } };
    }
    game.value = gameId;
    target.value = "draft";
    if (current.profile && !selected()) version.value = String(current.profile.revision);
    panel.open = true;
    status.textContent = "";
    draw();
    return true;
  }
  function selected() {
    if (!current?.profile) return null;
    const revision = Number(version.value), { profile, versions } = current;
    if (revision === profile.revision) return profile;
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= profile.revision) return null;
    const found = versions.find(p => p?.profile_id === profile.profile_id && p?.revision === revision);
    try { return found && rules.validateProfile(found); }
    catch { return null; }
  }
  function cell(parent, heading, text, quote, config) {
    const item = node(parent, "div", "", "lab-cell");
    node(item, "strong", heading);
    if (quote) node(item, "b", quote, "lab-price");
    const value = node(item, "p", text);
    value.dir = "auto";
    if (config) {
      const detail = node(item, "details");
      node(detail, "summary", "人格与模块");
      node(detail, "p", config).dir = "auto";
    }
  }
  function emptyHand() {
    if (returnButton) returnButton.hidden = true;
    handPanel.hidden = true;
    hideTrial();
    back.hidden = true;
    handTitle.textContent = situation.textContent = "";
    board.replaceChildren();
  }
  function draw() {
    diff.replaceChildren();
    match.replaceChildren();
    simulation.hidden = true;
    emptyHand();
    lead.textContent = note.textContent = "";
    if (!current) return;
    const { profile, draft, busy, desktop, testOnly } = current;
    if (testOnly || rehearsal?.gameId !== game.value) rehearsal = null;
    scene.parentElement.hidden = testOnly || !!rehearsal;
    const source = selected();
    const left = source && "第 " + source.revision + " 版";
    const right = target.value === "saved" ? "当前保存版" : "编辑区草稿";
    const waiting = busy || !!pending;
    version.disabled = target.disabled = waiting || !profile;
    scene.disabled = game.disabled = waiting;
    load.hidden = !profile || !!source;
    load.disabled = waiting || load.hidden;
    apply.hidden = !source;
    apply.disabled = waiting || !source || same(source.content, draft);
    if (profile && !source) {
      summary.textContent = "点击「读取此版」从本机加载第 " + version.value + " 版。编辑区会保持原样。";
      return;
    }
    const gameId = game.value;
    const before = source ? effective(source, gameId) : null;
    const after = target.value === "saved" && profile ? effective(profile, gameId)
      : draft && snapshot(resolveDraft(draft, gameId), draft);
    if (!after) {
      summary.textContent = "请先修正编辑区中的无效内容。" + (profile ? "也可改用当前保存版对比。" : "");
      return;
    }
    if (before) {
      const rows = changes(before, after);
      summary.textContent = gameName(gameId) + " · " + (rows.length ? rows.length + " 处配置变化" : "两边的适用配置相同") +
        "。只对比当前游戏采用的字段和启用模块。";
      for (const row of rows) {
        const block = node(diff, "div", "", "lab-row");
        node(block, "h3", row.label);
        const pair = node(block, "div", "", "lab-pair");
        cell(pair, left, row.from);
        cell(pair, right, row.to);
      }
    } else summary.textContent = "保存首版并读取档案后，可以选择参照版本。现在可以预演编辑区草稿。";
    simulation.hidden = false;
    if (testOnly) {
      lead.textContent = "桌面测试会话仅供私测，无法参与牌局。";
      note.textContent = "这里仍可核对工作室配置。";
      return;
    }
    const index = Number(scene.value), point = rehearsal?.points[rehearsal.index];
    if (point) {
      handPanel.hidden = false;
      if (returnButton) returnButton.hidden = false;
      const table = rehearsal.origin === "table";
      handTitle.textContent = gameName(gameId) + " · 第 " + rehearsal.number + " 手 · " +
        (table ? "第 " + point.step + " 步前" : "决定前");
      const where = rehearsal.waiting ? "我出牌时，搭档还没回复" : table ? "发言后我的首次主动决定" :
        "我的第 " + (rehearsal.index + 1) + " / " + rehearsal.points.length + " 次决定";
      situation.textContent = where + " · " + point.stage + "\n" + point.caption;
      previous.hidden = nextPoint.hidden = table;
      back.hidden = !table;
      back.textContent = rehearsal.waiting ? "返回这条提问" : "返回这条发言";
      back.disabled = waiting;
      for (const face of point.cards) node(board,"span",face,/[♦♥]$/.test(face) ? "red" : "");
      previous.disabled = waiting || !rehearsal.index;
      nextPoint.disabled = waiting || rehearsal.index + 1 === rehearsal.points.length;
      edit.disabled = waiting || !draft;
      showTrial(waiting);
      lead.textContent = table ? "仅预览配置效果，不发送聊天或调用模型。" : "本机预演 · 不会把牌谱发给搭档";
    } else lead.textContent = scenes[index][2];
    note.textContent = desktop === "api" ? "模型 API · 支持德扑和炸金花，可识别快捷提问和表情。仅在本机预览，不会调用接口。"
      : desktop === "cards-v1" ? "桌面转发 · 本机德扑和炸金花。可以识别快捷提问和表情，聊天原文、自定义人格和文本模块不会发送到此会话。"
      : desktop ? "当前为桌面转发，仅支持本机德扑。聊天原文、人格和成长模块不会发送到这段会话。"
      : "独立游戏会话 · 同一场景下的输入预览。保存档案后，重新接入才能采用新版。";
    const show = (heading, {text, quote, config}) => cell(match, heading, text, quote, config);
    const preview = explain(after, desktop, gameId, index, point);
    if (before) show(left, explain(before, desktop, gameId, index, point));
    else if (point && rehearsal.initial) {
      const initial = explain(rehearsal.initial, desktop, gameId, index, point);
      if (initial.quote !== preview.quote || initial.text !== preview.text) {
        lead.textContent = "对照风格、计算和发言限制 · 不调用模型";
        show("进入预演时的草稿", initial);
      }
    }
    show(right, preview);
  }

  for (const choice of [version, target, game, scene]) choice.addEventListener("change", () => {
    status.textContent = "";
    draw();
  });
  load.addEventListener("click", async () => {
    if (!current?.profile || current.busy || pending || selected()) return;
    const revision = Number(version.value);
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= current.profile.revision) return;
    const ticket = pending = {};
    status.textContent = "正在读取第 " + revision + " 版…";
    draw();
    try { await onLoad(revision); }
    catch { /* The parent reports the precise agent error. */ }
    if (pending !== ticket) return;
    pending = null;
    status.textContent = selected() ? "已读取，编辑区未改变。" : "未读到此版，请查看本机档案提示。";
    draw();
  });
  apply.addEventListener("click", async () => {
    const source = selected(), atClick = current;
    if (!source || pending || current.busy || same(source.content, current.draft)) return;
    const unchanged = () => atClick === current && !pending && same(source, selected());
    if (!same(current.profile.content, current.draft) && !await ask?.({
      heading:"载入第 " + source.revision + " 版？", action:"替换草稿",
      detail:"将替换未保存的编辑内容。已保存的档案和本席搭档保持不变。", danger:true,
    }, unchanged)) return;
    if (!unchanged()) return;
    const loaded = onDraft(rules.validateProfile(source));
    if (loaded === false || source.profile_id !== current?.profile?.profile_id) return;
    status.textContent = "已载入第 " + source.revision + " 版。确认后请另行保存档案。";
  });

  function clear() {
    current = pending = null;
    showDraftImpact(null);
    rehearsal = null;
    emptyHand();
    panel.open = false;
    version.replaceChildren();
    version.disabled = target.disabled = true;
    target.value = "draft";
    game.value = rules.games[0].id;
    scene.value = "0";
    load.hidden = apply.hidden = simulation.hidden = true;
    diff.replaceChildren();
    match.replaceChildren();
    status.textContent = summary.textContent = lead.textContent = note.textContent = "";
    root.hidden = true;
  }

  function render({ profile, versions = [], draft, busy = false, desktop = false, testOnly = false, compareDraft = false }) {
    let saved, validated = null;
    try { saved = profile ? rules.validateProfile(profile) : null; }
    catch { clear(); return; }
    try { if (draft) validated = rules.validateProfileContent(draft); }
    catch { /* A partially edited field can be invalid until the next input. */ }
    if (rehearsal?.trial && (rehearsal.trial.guard.epoch !== trialStamp().epoch ||
        current?.profile?.revision !== saved?.revision)) endTrial();
    const changedProfile = current?.profile?.profile_id !== saved?.profile_id;
    if (changedProfile) clear();
    const prev = current?.profile?.revision;
    if (!current || prev !== saved?.revision) {
      const last = Number(version.value);
      version.replaceChildren();
      if (saved) {
        for (let n = saved.revision; n >= 1; n--) {
          node(version, "option", "第 " + n + " 版" + (n === saved.revision ? "（当前）" : "")).value = String(n);
        }
        version.value = String(last > 0 && last < prev && last < saved.revision ? last : saved.revision);
      } else node(version, "option", "暂无保存版").value = "";
      status.textContent = "";
    }
    // Validate only the selected historical record, never inspect the contents
    // of unrelated versions. References are dropped on disconnect via clear().
    const next = { profile: saved, versions: Array.isArray(versions) ? versions : [], draft: validated, busy, compareDraft,
      desktop: desktop === "api" || desktop === "cards-v1" ? desktop : desktop === true || desktop === "desktop_game",
      testOnly: testOnly || desktop === "desktop_test_only" };
    // The table may refresh while the player is reading a long module.
    // Preserve scroll and text selection on unrelated seat/status updates.
    if (current && current.busy === busy && current.desktop === next.desktop && current.testOnly === next.testOnly
      && current.compareDraft === compareDraft
      && next.versions.length === current.versions.length && next.versions.every((v, i) => v === current.versions[i])
      && same(current.profile, saved) && same(current.draft, validated)) return;
    current = next;
    showDraftImpact(compareDraft && !busy && validated ? draftImpact(saved, validated) : null);
    root.hidden = false;
    draw();
  }
  clear();
  return { render, clear, rehearse, forgetHand, focusDecision, trialEdit, finishTrial, endTrial,
    reviewing: () => rehearsal?.origin === "table",
    compareSeat: createSeatImpact() };
}
