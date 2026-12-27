"use strict";

// Eight separate browser profiles, two real private rooms. No desktop service,
// persistent wallet, remote connection, injected view, clock or action API calls.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const games = ["holdem", "zhajinhua"];
const profiles = [[1440,900], [390,844], [768,920], [320,700]];
const labels = ["追风的旅行爱好者", "牌友小蓝", "棋逢对手闲来玩两把", "牌友小蓝"];
const sample = p => p.evaluate(() => JSON.parse(window.render_game_to_text()));
const wait = (p,id,value) => p.waitForFunction(([key,v]) => document.getElementById(key).textContent === v,[id,value]);
const all = (set, fn) => Promise.all(set.map(fn));

async function main() {
  const base = path.resolve(__dirname, "../artifacts/group-tables");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "browser-"));
  console.log(dir);
  const out = { result: "fail", wallets: "memory", real_models: 0, checks: [], errors: [], observations: [], pictures: [],
    rooms: {}, phase: "initialize" };
  const started = performance.now();
  const check = (name, condition) => {
    assert.ok(condition, name); out.checks.push(name);
  };
  const browserNotes = new Set();
  const secrets = new Set();
  let beta, browser;
  const tables = {};
  function phase(name) { out.phase = name; }
  async function shot(p, name) {
    const mask = p.locator("#invite-code:visible,#join-code:visible,#player-id:visible");
    await p.screenshot({ path: path.join(dir,name + ".png"), mask:[mask], animations:"disabled" });
    out.pictures.push(name);
  }
  async function profile(idx, order) {
    const [width,height] = profiles[(idx + order) % profiles.length];
    const ctx = await browser.newContext({ viewport:{width,height}, colorScheme: idx % 2 ? "light" : "dark" });
    await denyWorkers(ctx, message => browserNotes.add(message));
    await ctx.route("**/*", route => {
      const req = route.request(), u = new URL(req.url());
      if (u.origin !== beta.publicOrigin || u.pathname.startsWith("/api/model/")) {
        browserNotes.add("unexpected_origin_or_model"); return route.abort();
      }
      return route.continue();
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12_000);
    p.on("pageerror", e => browserNotes.add(e.name + " " + e.message.slice(0,110)));
    p.on("download", () => browserNotes.add("unexpected_download"));
    p.on("dialog", d => d.dismiss());
    await p.goto(beta.publicOrigin + (idx ? "/?room=join" : "/?room=create"));
    return p;
  }
  async function open(game, order) {
    const set = tables[game] = await all(labels, (_, i) => profile(i,order));
    out.rooms[game] = { moves: [], balances: [], finished: false };
    let code;
    for (const [i,p] of set.entries()) {
      const kind = i ? "join" : "create";
      if (!i) { await p.selectOption("#create-game",game); await p.selectOption("#create-max-seats","4"); }
      else await p.fill("#join-code",code);
      await p.fill("#" + kind + "-player",labels[i]);
      await p.click("#" + kind + "-form [type=submit]");
      await p.check("#scope-without-ai"); await p.click("#scope-accept");
      await p.waitForSelector("#scope-gate",{ state:"hidden" });
      await wait(p,"room-occupancy", (i+1) + " / 4");
      if (!i) {
        code = await p.textContent("#invite-code");
        assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(code)); secrets.add(code);
      }
      if (i === 2) await shot(p,game + "-three");
    }
    await all(set,p => wait(p,"room-occupancy","4 / 4"));
    const views = await all(set,sample);
    const seatIds = views.map(v => v.seats.find(s => s.is_viewer).seat_id);
    check(game + " 四个独立原席", new Set(seatIds).size === 4 &&
      views.every((v,i) => v.room.game_id === game && v.room.room_id === views[0].room.room_id &&
        v.seats.every(s => s.seat_id === seatIds[s.seat_index] && s.is_viewer === (s.seat_index === i) && s.ai.mode === "OFF")));
    const loc = await all(set,p => p.locator('.seat[data-viewer="true"]').getAttribute("data-position"));
    check(game + " 四个玩家都面向本人", loc.every(x => x === "bottom"));
    return { seatIds, room: views[0].room.room_id };
  }
  async function refreshSeat(game, idx, before) {
    const p = tables[game][idx]; await p.reload();
    await wait(p,"room-occupancy","4 / 4");
    const own = (await sample(p)).seats.find(s => s.is_viewer);
    check(game + " 刷新恢复原席且无搭档", own.seat_id === before[idx] && own.ai.mode === "OFF" && own.stack === 200);
  }
  async function say(p, text) {
    await p.fill("#say-text", text);
    await p.click("#say-submit");
    await p.waitForFunction(() => !document.getElementById("say-text").value);
  }
  async function readSpeech(p, view, game) {
    const width = p.viewportSize().width;
    const number = width === 320 || width === 768 ? 2 : 4;
    const message = view.messages.find(m => m.seat_index === number - 1);
    const draft = "先留个草稿";
    await p.fill("#say-text", draft);
    const link = p.locator('.seat-speech-link[data-sequence="' + message.sequence + '"]');
    if (width === 768) await link.press("Enter");
    else await link.click();
    const match = await p.evaluate(({ message, number, draft }) => {
      const row = document.activeElement;
      if (!row.matches("#timeline > .bubble")) return false;
      const box = row.getBoundingClientRect(), list = row.parentElement.getBoundingClientRect();
      return row._seq === message.sequence && row.dataset.seatId === message.seat_id &&
        row.querySelector(".bubble-seat").innerText === "第 " + number + " 席" &&
        row.querySelector(".bubble-text").innerText === message.text &&
        document.getElementById("say-text").value === draft &&
        box.bottom > Math.max(0, list.top) && box.top < Math.min(innerHeight, list.bottom);
    }, { message, number, draft });
    check(game + " " + width + " 同名同文按席定位原文并保留草稿", match);
    await p.fill("#say-text", "");
    if (await p.isVisible("#return-to-action")) {
      await p.click("#return-to-action");
      check(game + " " + width + " 可返回操作区", await p.evaluate(() => document.activeElement.id === "actions"));
    }
  }
  async function disconnect(game, seatIds) {
    const [a,b] = tables[game];
    phase("offline-" + game);
    const start = performance.now();
    await b.context().setOffline(true);
    try {
      await wait(b,"conn-state","正在重新同步");
      await a.locator(".seat .retention:visible").first().waitFor();
      await shot(a, game+"-retention");
    } finally { await b.context().setOffline(false); }
    await wait(b,"conn-state","已连接");
    await a.locator(".seat .retention:visible").first().waitFor({state:"hidden"});
    await wait(b,"room-occupancy","4 / 4");
    const current = (await sample(b)).seats.find(s => s.is_viewer);
    check("断线后保留原席和原筹码", current.seat_id === seatIds[1] && current.stack === 200);
    out.rooms[game].reconnect_ms = Math.round(performance.now()-start);
  }
  async function measurements(set, label) {
    for (const p of set) {
      await p.evaluate(async () => {
        window.scrollTo({top:0,left:0,behavior:"instant"});
        // 测量翻牌结束后的可读区域。翻转中间帧的牌宽可接近 0。
        const turns = document.querySelector("#board").getAnimations({subtree:true});
        await Promise.allSettled(turns.filter(t => Number.isFinite(t.effect?.getComputedTiming().endTime)).map(t => t.finished));
      });
      const m = await p.evaluate(() => {
        const get = selector => document.querySelector(selector);
        const rect = selector => get(selector)?.getBoundingClientRect();
        const seatRects = [...document.querySelectorAll(".seat-player")].map(el => el.getBoundingClientRect());
        const board = rect(".board-area"), hand = rect('.seat[data-viewer="true"] .seat-hole');
        const field = rect(".play-field"), controls = rect("#actions");
        const overlap = (a,b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const contenders = [...seatRects,board];
        const clipped = [...document.querySelectorAll(".seat-player,.seat-pair,.seat-ai-row,.seat-bubble,.actions-row,.board-area,.seat-chip,.seat-chips")].filter(node =>
          node.getClientRects().length && node.scrollWidth > node.clientWidth + 3).map(node => node.className);
        const actor = get("#actions").dataset.canAct === "true";
        const scoped = getComputedStyle(get(".play-field")).display !== "contents";
        const clipBottom = Math.min(scoped ? field.bottom : innerHeight, actor ? controls.top : innerHeight, innerHeight);
        const inField = el => el.top >= Math.max(0,scoped ? field.top : 0) - 1 && el.bottom <= clipBottom + 1;
        const targets = [...document.querySelectorAll('#action-buttons button[data-action="compare"]')].map(b=>b.textContent);
        const snapshot = JSON.parse(window.render_game_to_text());
        const displayed = Array.from(document.querySelectorAll("#board .card-face"));
        const area = get("#board");
        const allPublic = displayed.map(n => (n.dataset.rank === "10" ? "T" : n.dataset.rank) + n.dataset.suit);
        const cardOK = displayed.every(n => {
          const r = n.getBoundingClientRect();
          const at = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
          return r.width >= 27 && r.height >= 35 && inField(r) && n.contains(at);
        });
        const cards_ok = cardOK && JSON.stringify(allPublic) === JSON.stringify(snapshot.hand.board);
        return { width:innerWidth, height:innerHeight, actor, clipped, cards_ok,
          ...(!cards_ok && {card_debug:{visible:allPublic.length,expected:snapshot.hand.board?.length,
            hidden:area.hidden,display:getComputedStyle(area).display, size:[area.offsetWidth,area.offsetHeight],
            first:displayed[0]?.getBoundingClientRect().toJSON(),classes:area.className,
            parent:area.parentElement.className, rect:board.toJSON(), actual:allPublic, expectedCards:snapshot.hand.board}}),
          overflow:document.documentElement.scrollWidth - innerWidth,
          overlap:contenders.some((r,i) => contenders.slice(i+1).some(s => overlap(r,s))),
          distinct_targets:new Set(targets).size === targets.length, compare_buttons:targets.length,
          field_scroll: get(".play-field").scrollHeight - get(".play-field").clientHeight,
          board:inField(board), hand:inField(hand), controls:controls.bottom <= innerHeight + 1,
          bubbles:document.querySelectorAll(".seat-bubble").length };
      });
      out.observations.push({label, ...m});
      await shot(p,label+"-"+m.width);
    }
  }
  async function play(game) {
    const set = tables[game], summary = out.rooms[game], holdem = game === "holdem";
    summary.phase = "ready";
    await all(set,p => p.click("#ready-toggle"));
    await all(set,p => p.waitForFunction(() => {
      const v = JSON.parse(window.render_game_to_text());
      return v.hand?.status === "active" && v.seats.every(s => s.in_hand);
    }));
    await all(set,p => p.click("#sitout-toggle"));
    await all(set,p => wait(p,"sitout-toggle","已排定：本手后暂离"));
    const fixture = await all(set,sample);
    check(game + " 开局每页只发本人可见底牌", fixture.every(v => v.seats.every(s =>
      s.is_viewer && holdem ? s.hole_cards?.length === 2 : !s.hole_cards?.length)));
    summary.phase = "public messages";
    await all(set, (p,i) => say(p, (holdem ? "风声" : "雨声") + (i % 2 ? "紧" : i+1) +
      "，我都还没开始想你们就准备加注了？慢一点，给自己留点筹码。"));
    await all(set,p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).messages.length >= 4));
    const messages = await all(set,sample);
    check(game + " 即使昵称相同也只有本房消息", messages.every(view =>
      view.messages.length === 4 && view.messages.every(m => m.text.startsWith(holdem ? "风声" : "雨声")) &&
      new Set(view.messages.map(m => m.seat_id)).size === 4));
    await all(set, (p,i) => readSpeech(p, messages[i], game));
    const initial = fixture.findIndex(v => v.action_panel.is_actor);
    summary.phase = "layout";
    await measurements(set,game+"-open");
    let lastRevision = -1;
    const turns = async () => {
      await all(set,p => p.waitForFunction(old => {
        const view = JSON.parse(window.render_game_to_text());
        return view.hand?.revision > old && !document.getElementById("actions").inert;
      },lastRevision));
      const views = await all(set,sample);
      const [first] = views;
      assert.ok(views.every(v => v.room.game_id === game && v.hand.revision === first.hand.revision
        && v.hand.hand_id === first.hand.hand_id && v.hand.pot_total === first.hand.pot_total));
      lastRevision = first.hand.revision;
      if (first.hand.status === "complete") return null;
      assert.equal(views.filter(v => v.action_panel.is_actor).length, 1);
      const index = views.findIndex(v => v.action_panel.is_actor);
      assert.ok(views.every((v,i) => v.seats.find(s => s.is_actor)?.seat_index === index &&
        v.seats.every(s => s.is_viewer || !s.hole_cards?.length) &&
        v.seats.reduce((sum,s) => sum + s.stack,0) + v.hand.pot_total === 800 &&
        (i === index) === !!v.action_panel.legal_actions.length));
      return {index, p:set[index], view:views[index]};
    };
    for (let move=0; move < 24; move++) {
      summary.phase = "turn-" + move;
      const info = await turns();
      if (!info) break;
      const {index,p,view} = info;
      if (!move) assert.equal(index,initial);
      const actions = view.action_panel.legal_actions;
      const has = type => actions.some(a => a.type === type);
      const action = holdem
        ? !move ? "raise" : has("check") ? "check" : "call"
        : ["look","call","raise_stake"][move] ?? "compare";
      assert.ok(has(action), game + " missing legal action: " + action);
      if (holdem && move === 4) await measurements(set,"holdem-flop");
      if (!holdem && move === 1) await shot(p,"zhajinhua-look");
      const targets = actions.filter(a => a.type === "compare");
      const option = targets.length > 1 ? targets.at(-1) : targets[0];
      const opponent = view.seats.find(s => s.player_id === option?.target_player_id);
      const op = async () => {
        const button = p.locator('#action-buttons button[data-action="' + action + '"]');
        await button.click();
        if (action === "compare" && targets.length > 1) {
          const row = p.locator("#compare-targets button");
          await row.first().waitFor();
          const names = await row.allTextContents();
          check("逐席选择比牌对象 " + move, names.length === targets.length && new Set(names).size === targets.length
            && names.every(s => s.includes("席") && s.includes("比牌 " + option.amount)));
          if (targets.length === 3) {
            await shot(p,"compare-targets");
            await p.keyboard.press("Escape");
            await p.waitForSelector("#action-risk", {state:"hidden"});
            check("取消比牌不改变局面", (await sample(p)).hand.revision === view.hand.revision);
            await button.click();
          }
          await p.click('#compare-targets button[data-target-seat="' + (opponent.seat_index + 1) + '"]');
        }
        if (action === "raise") {
          const picks = await p.locator("#raise-presets button").evaluateAll(rows => rows.map(el=>el.dataset.to));
          check("四人桌按跟注后的底池给出四档目标", picks.join(",") === "4,5,7,200");
          await p.click('#raise-presets button[data-size="pot"]');
          check("点一池只填写金额并预览余额", await p.inputValue("#raise-amount") === "7" &&
            await p.inputValue("#raise-slider") === "7" && (await p.innerText("#raise-cost")).includes("再投入 7，剩 193") &&
            (await sample(p)).hand.revision === view.hand.revision);
          await p.click('#raise-presets button[data-size="all-in"]');
          await p.click("#raise-submit");
          await p.waitForSelector("#action-risk:modal");
          await p.click("#risk-cancel");
          check("快捷全下仍须二次确认，取消后未发牌局请求", (await sample(p)).hand.revision === view.hand.revision);
          await p.fill("#raise-amount","8");
          check("手填不沿用快捷金额，窄屏可见手牌、底池和确认键", await p.evaluate(() => {
            const box = s => document.querySelector(s).getBoundingClientRect();
            const field = box(".play-field"), buttons = box("#actions");
            const visible = r => r.top >= Math.max(0,field.top)-1 && r.bottom <= buttons.top + 1;
            return document.querySelector("#raise-cost").innerText.includes("再投入 8，剩 192")
              && visible(box(".board-area")) && visible(box('.seat[data-viewer="true"] .seat-hole'))
              && box("#raise-submit").bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
          }));
          await shot(p,"holdem-raise");
          await p.click("#raise-submit");
        }
      };
      const [res] = await Promise.all([p.waitForResponse(r => r.url().endsWith("/api/action") &&
        r.request().postDataJSON().command === "hand.act"),op()]);
      assert.ok(res.ok() && (await res.json()).ok);
      const submitted = res.request().postDataJSON().params;
      if (action === "raise") check("实际提交手填加注到 8", submitted.action === "raise" && submitted.amount === 8);
      if (action === "compare") {
        check("请求发送到所选对手 " + move, submitted.target_player_id === option.target_player_id);
      }
      const choice = actions.find(a => a.type === action);
      summary.moves.push({ index, action, ...(action === "compare" && {target:opponent.seat_index+1}),
        ...(choice.amount !== undefined && {amount:choice.amount}) });
    }
    summary.phase = "settle";
    await all(set,p => p.waitForSelector("#hand-result"));
    const final = await all(set,sample);
    const postStacks = final.map(v => v.seats.find(s => s.is_viewer).stack);
    const same = await all(set,p => p.innerText("#result-winners"));
    check(game + " 四方结算相同且筹码守恒", same[0].length > 0 && new Set(same).size === 1 &&
      final.every(v => v.hand?.status === "complete" && v.seats.every(s => s.stack === postStacks[s.seat_index])) &&
      postStacks.reduce((sum,n) => sum + n, 0) === 800);
    const review = beta.surface.rooms.get(final[0].room.room_id).orchestrator.projection().last_review;
    const executed = review.actions.filter(a => a.action);
    check(game + " 逐席核对行动、费用、目标与主动操作", executed.length === summary.moves.length &&
      executed.every((result,i) => {
        const move = summary.moves[i];
        return !result.automatic && result.seat === move.index + 1 &&
          result.action === (move.action === "raise_stake" ? "raise" : move.action) &&
          (move.amount === undefined || result.paid === move.amount) &&
          (move.action !== "compare" || result.target === move.target &&
            [move.target,move.index+1].includes(result.eliminated));
      }));
    if (!holdem) check("比牌决胜没有透露他人底牌", final.every(v => v.seats.every(s => s.is_viewer || !s.hole_cards?.length)));
    await measurements(set, game+"-end");
    summary.phase = "public-replay";
    const copies = await all(set, async (p,i) => {
      if (!await p.isVisible("#open-review")) await p.click("#toggle-room-details");
      await p.click("#open-review");
      await p.click("#review-watch");
      const stage = p.frameLocator("#public-replay iframe");
      await stage.locator("#play").waitFor();
      await stage.locator("#end").click();
      assert.deepEqual((await stage.locator(".stack").allTextContents()).map(Number), review.seats.map(s=>s.end));
      assert.equal(await stage.locator(".dealer").count(),1);
      assert.equal(await stage.locator(".card").count(),review.board.length);
      const collisions = await stage.locator("main").evaluate(root => {
        const boxes = [...root.querySelectorAll(".chair,#board,#status")].map(n=>n.getBoundingClientRect());
        const width = root.ownerDocument.documentElement.clientWidth;
        return root.scrollWidth>width+1 || boxes.some((a,k) => a.left < -1 || a.right>width+1 ||
          boxes.slice(k+1).some(b => a.left < b.right-1 && a.right>b.left+1 && a.top<b.bottom-1 && a.bottom>b.top+1));
      });
      assert.equal(collisions,false);
      const html = await p.locator("#public-replay iframe").getAttribute("srcdoc");
      assert.ok(!html.includes("风声") && !html.includes("雨声") && labels.every(n=>!html.includes(n)));
      await shot(p,game+"-replay-"+p.viewportSize().width);
      await p.click("#replay-close");
      await p.click("#review-close");
      return html;
    });
    check(game+" 四席同一匿名回放，结算与权威一致，牌面无重叠",new Set(copies).size===1);
    summary.returned = postStacks;
    summary.finished = true;
  }
  async function leave(game) {
    await all(tables[game], async (p, idx) => {
      if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm"); await p.waitForSelector("#entry-view");
      await p.click("#nav-profile"); await wait(p,"player-chips","未入座");
      const expected = 800 + out.rooms[game].returned[idx];
      await p.waitForFunction(n => Number(document.getElementById("player-balance").textContent.replace(/,/g,"")) === n,expected);
      out.rooms[game].balances[idx] = expected;
    });
    check(game+" 所有钱包按个人结算退回", out.rooms[game].balances.reduce((a,b)=>a+b,0) === 4000);
  }
  try {
    beta = await startBeta({env:{ TOKENGAME_WEB_PORT:"0", TOKENGAME_MODEL_ADAPTER:"" },walletFile:":memory:"});
    assert.equal(beta.adapter,null);
    browser = await loadPlaywright().chromium.launch({headless:true});
    phase("two-rooms");
    const [a,b] = await all(games,open);
    check("两桌凭据与席位不同",new Set([...a.seatIds,...b.seatIds]).size === 8 && a.room !== b.room && secrets.size === 2);
    await refreshSeat("zhajinhua", 2,b.seatIds);
    await disconnect("holdem", a.seatIds);
    phase("both-playing");
    const outcomes = await Promise.allSettled(games.map(play));
    for (const [i,job] of outcomes.entries()) if (job.status === "rejected") {
      out.errors.push([games[i],out.rooms[games[i]].phase,String(job.reason?.stack || job.reason).slice(0,520)]);
    }
    if (out.errors.length) throw Error("game_error");
    phase("cashout");
    await all(games,leave);
    const live = out.observations.filter(m => !m.label.endsWith("-end"));
    check("多人开局与翻牌四种屏宽下无横向溢出或座位相撞", out.observations.length >= 20 &&
      out.observations.every(m => !m.overlap && !m.overflow && !m.clipped.length));
    check("行动方和等候者都看得到底牌和公共区，行动方看得到按钮", live.length >= 12 &&
      live.every(m => m.hand && m.board && (!m.actor || m.controls)));
    check("发出的每张公共牌与快照相同，无遮挡，结算后也能查看", out.observations.every(m=>m.cards_ok));
    phase("complete");
  } catch(error) {
    out.errors.push([out.phase,String(error.stack || error).slice(0,500)]);
    for (const [game,set] of Object.entries(tables)) await shot(set[0],game + "-stopped").catch(()=>{});
  } finally {
    await browser?.close().catch(e=>browserNotes.add(e.name));
    await beta?.close().catch(e=>browserNotes.add(e.name));
  }
  out.errors.push(...browserNotes);
  out.result = out.phase === "complete" && !out.errors.length ? "pass" : "fail";
  out.wall_ms = Math.round(performance.now()-started);
  let raw = JSON.stringify(out,null,2);
  for (const secret of secrets) raw = raw.replaceAll(secret,"[omitted]");
  raw = raw.replace(/web-session-[0-9a-f-]+/ig,"[session]").replace(/[a-f0-9]{64}/ig,"[key]");
  fs.writeFileSync(path.join(dir,"result.json"),raw,{flag:"wx"});
  console.log(JSON.stringify({ result:out.result, checks:out.checks.length, wall:out.wall_ms, errors:JSON.parse(raw).errors.slice(0,2) }));
  if (out.result !== "pass") process.exitCode = 1;
}
if (require.main === module) main().catch(error => { console.error(error.name); process.exitCode = 1; });
