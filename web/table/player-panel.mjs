// A browser profile owns a random private key. The public ID and all chips come
// from the table authority. IndexedDB serializes first use across same-site tabs.
function localRecord(name, update) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("tokengold-player", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("identity");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("identity", update ? "readwrite" : "readonly");
      const store = tx.objectStore("identity");
      const read = store.get(name);
      let value;
      read.onsuccess = () => {
        value = update ? update(read.result) : read.result;
        if (update && value !== read.result) store.put(value, name);
      };
      tx.oncomplete = () => { db.close(); resolve(value); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

function deviceKey() {
  return localRecord("key", existing => existing ?? Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join(""));
}

const el = id => document.getElementById(id);
const format = n => n.toLocaleString("zh-CN");
const segmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });
export function avatarText(player) {
  return player?.avatar || (player?.nickname && segmenter.segment(player.nickname)[Symbol.iterator]().next().value?.segment) || "◎";
}
function list(id, entries) {
  const target = el(id);
  target.replaceChildren(...entries.map(value => {
    const li = document.createElement("li");
    li.textContent = value;
    return li;
  }));
}

export function otherGameStats(stats, games = globalThis.TokenGoldGames ?? []) {
  const names = new Map(games.map(game => [game.id, game.name]));
  return Object.entries(stats ?? {}).filter(([id]) => id !== "holdem")
    .map(([id, { played, won }]) => `${names.get(id) ?? id}赢过 ${format(won)} / ${format(played)} 手`);
}

function displayEntryWallet(target, player) {
  const template = el("entry-wallet-template");
  if (!template) {
    // 已打开的旧页面仍可能首次加载这个模块。
    target.textContent = `买入 ${format(player.buy_in)} · 钱包余额 ${format(player.balance)} 测试筹码`;
    return;
  }
  const funds = template.content.cloneNode(true);
  funds.querySelector("[data-balance]").textContent = format(player.balance);
  funds.querySelector("[data-buy-in]").textContent = format(player.buy_in);
  target.replaceChildren(funds);
  if (player.relief) target.append(" 余额不足，可在个人面板补足测试筹码。");
}

export function createPlayerPanel({ post, errorText, changed, loadLibrary, librarySource, manageLibrary }) {
  let key, player, queue = Promise.resolve(), initial, readVersion = 0, readingLibrary = false;
  let lastSeatModel = "", libraryVersion = 0;
  const pendingSeatModels = new Set(), retryModelAfter = new Map();
  const form = el("player-form");
  const feedback = el("player-feedback");
  const relief = el("player-relief"), reliefHint = el("player-relief-hint");

  function drawRelief() {
    if (!relief || !reliefHint) return;
    const offer = player.relief;
    relief.hidden = !offer;
    reliefHint.hidden = !offer && !(player.table_chips !== null && player.balance < player.buy_in);
    if (offer) {
      relief.textContent = `补足 ${format(offer.amount)} 枚测试筹码`;
      reliefHint.textContent = `领取后钱包余额为 ${format(player.buy_in)}，刚好够一次买入。测试筹码无现金价值，不能兑换。`;
    } else if (!reliefHint.hidden) {
      reliefHint.textContent = "桌上筹码仍在结算范围内。离桌返还后若余额不足，可手动补至一次买入额。";
    }
  }

  function drawPartners() {
    list("player-partners", player.partners.length ? player.partners.map(({ host, model, seats }) =>
      `${host === "codex" ? "Codex" : host === "claude_code" ? "Claude Code" : host === "api" ? "自定义 API" : host} · ${model} · ${seats} 席`) : ["尚无已确认型号的上桌记录"]);
  }

  function draw(next) {
    const previous = player;
    player = next;
    if (previous?.id !== next.id) void refreshLibrary();
    el("player-badge").textContent = avatarText(player);
    el("player-name").textContent = player.nickname;
    el("player-id").textContent = "ID " + player.id;
    el("player-total").textContent = format(player.balance + (player.table_chips ?? 0));
    el("player-balance").textContent = format(player.balance);
    el("player-chips").textContent = player.table_chips === null ? "未入座" : format(player.table_chips);
    drawRelief();
    el("player-hands").textContent = format(player.played);
    if (el("player-game-stats")) list("player-game-stats", otherGameStats(player.game_stats));
    el("player-winrate").textContent = player.played ? format(Math.round(1000 * player.won / player.played) / 10) + "%" : "—";
    el("player-win-detail").textContent = player.played
      ? `赢过 ${player.won} / ${player.played} 手。赢得任一底池计一次，平分也计入。`
      : "第一手结算后显示胜率。";
    drawPartners();
    for (const route of ["create", "join"]) {
      const field = el(route + "-player");
      if (!field.value || field.value === previous?.nickname) field.value = player.nickname;
      displayEntryWallet(el(route + "-wallet"), player);
    }
    changed();
    return player;
  }

  function request(action, fields = {}) {
    // A slower background read cannot overwrite a newer identity save or buy-in.
    const version = action === "read" ? ++readVersion : null;
    const call = queue.then(async () => {
      key ??= await deviceKey();
      const next = (await post("/api/player/" + action, { ...fields, profile_key: key },
        { signal: AbortSignal.timeout(10_000) })).player;
      // 离桌后仍接收已提交的型号统计，但不把旧席响应里的余额和资料画回新桌。
      if (action === "partner") {
        if (player && next.id === player.id) {
          player = { ...player, partners: next.partners };
          drawPartners();
        }
        return next;
      }
      // 交易后已安排新读取时，不能让旧余额在新回执到达前闪回界面。
      return version !== null && version !== readVersion && player ? next : draw(next);
    });
    queue = call.catch(() => {});
    return call;
  }
  function read({ fresh = false } = {}) {
    // A read started before a wallet transaction cannot confirm its result.
    if (initial && !fresh) return initial;
    const next = request("read").finally(() => { if (initial === next) initial = null; });
    initial = next;
    return initial;
  }
  relief?.addEventListener("click", async () => {
    const offer = player?.relief;
    if (relief.disabled || !offer) return;
    relief.disabled = true;
    try {
      const updated = await request("relief", { offer_id: offer.offer_id });
      feedback.textContent = `已补足 ${format(offer.amount)} 枚测试筹码，当前余额 ${format(updated.balance)}。`;
    } catch (error) {
      // 回复丢失时只核对余额，绝不重新提交领取。
      feedback.textContent = errorText(error);
      try { await request("read"); } catch { /* 保留首次失败原因。 */ }
    } finally { relief.disabled = false; }
  });
  function report(error, message = errorText(error)) {
    feedback.textContent = message;
    for (const route of ["create", "join"]) el(route + "-wallet").textContent = message;
  }
  function edit(open) {
    if (!player) return;
    el("edit-player").setAttribute("aria-expanded", String(open));
    form.hidden = !open;
    if (open) {
      el("player-nickname").value = player.nickname;
      el("player-avatar").value = player.avatar;
      el("player-nickname").focus();
    }
  }
  el("edit-player").addEventListener("click", () => edit(form.hidden));
  el("cancel-player-edit").addEventListener("click", () => edit(false));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const save = form.querySelector("[type=submit]");
    if (save.disabled) return;
    const nickname = el("player-nickname").value, avatar = el("player-avatar").value;
    save.disabled = true;
    try {
      await request("save", { nickname, avatar });
      edit(false);
      feedback.textContent = player.table_chips === null ? "玩家资料已保存。" : "已保存。下次入座使用新的公开资料。";
    } catch (error) { feedback.textContent = errorText(error); }
    finally { save.disabled = false; }
  });

  function showLibrary(catalog = {}) {
    const lines = Object.values(catalog).flatMap(({ label, items }) => items.map(item =>
      `${item.name} · ${item.kind === "growth_note" ? "成长记录" : "技能"} · ${item.scope === "global" ? "全平台" : (globalThis.TokenGoldGames?.find(game => game.id === item.scope)?.name ?? item.scope)} · ${label} · ${item.enabled ? "已启用" : "已停用"}`));
    list("player-skills", lines);
    el("player-library-status").textContent = lines.length ? "此浏览器已同步的搭档模块" : "还没有已同步的模块。";
  }
  async function refreshLibrary() {
    if (!player) return;
    const version = ++libraryVersion;
    try {
      const saved = await localRecord("modules:" + player.id);
      if (version === libraryVersion) showLibrary(saved);
    } catch (error) { el("player-library-status").textContent = errorText(error); }
  }
  async function setLibrary(modules, source = librarySource()) {
    if (!player) await read();
    const { slot, label } = source;
    const version = ++libraryVersion;
    // Keep only inventory metadata. Prompt text and module configuration stay in the owning Agent.
    const items = modules.map(({ name, kind, scope, enabled }) => ({ name, kind, scope, enabled }));
    const saved = await localRecord("modules:" + player.id, catalog => ({ ...catalog, [slot]: { label, items } }));
    if (version === libraryVersion) showLibrary(saved);
  }
  el("manage-player-skills").addEventListener("click", manageLibrary);
  el("read-player-skills").addEventListener("click", async () => {
    if (readingLibrary) return;
    readingLibrary = true;
    el("read-player-skills").disabled = true;
    try {
      const modules = await loadLibrary();
      await setLibrary(modules);
    } catch (error) {
      el("player-library-status").textContent = errorText(error);
    } finally { readingLibrary = false; el("read-player-skills").disabled = false; }
  });

  return {
    get player() { return player; },
    read, report, refreshLibrary,
    async lookupEntry(receiptRef) {
      const profileKey = key ?? await localRecord("key");
      if (!profileKey) return null;
      const result = await post("/api/room/receipt", { profile_key: profileKey, receipt_ref: receiptRef },
        { signal: AbortSignal.timeout(10_000) });
      if (result.session_token === null) return null;
      if (typeof result.session_token !== "string" || !result.session_token) throw new Error("missing_receipt");
      return result.session_token;
    },
    savedModules(modules) { void setLibrary(modules).catch(error => { el("player-library-status").textContent = errorText(error); }); },
    async entry(nickname) {
      if (!player) await read();
      if (nickname && player.nickname !== nickname) await request("save", { nickname, avatar: player.avatar });
      return { profile_key: key };
    },
    async recordPartner(seat, host, model, current = () => true) {
      if (!seat || !model || model === "unknown" || !["codex", "claude_code", "api"].includes(host)) return;
      const id = JSON.stringify([seat, host, model]);
      const now = Date.now();
      for (const [key, until] of retryModelAfter) if (until <= now) retryModelAfter.delete(key);
      if (id === lastSeatModel || pendingSeatModels.has(id) || retryModelAfter.has(id)) return;
      pendingSeatModels.add(id);
      const before = feedback.textContent;
      try { await request("partner", { seat_id: seat, host, model }); lastSeatModel = id; }
      catch (error) {
        if (current() && feedback.textContent === before) feedback.textContent = errorText(error);
        retryModelAfter.set(id, Date.now() + 30000);
      }
      finally { pendingSeatModels.delete(id); }
    },
  };
}
