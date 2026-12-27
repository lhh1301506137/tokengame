"use strict";

// 本机双浏览器演练。操作全部走页面，权威的公开复盘只作结算交叉核对。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { spawnSync } = require("node:child_process");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { checkTableReplay, checkFile, checkLibraryReplay } = require("./replay-check.cjs");

const names = ["春山", "晚风"];
const show = ["call", "check", "check", "check", "check", "check", "check", "check"];
const plans = [
  show, ["raise:6", "call", "check", "bet:4", "fold"], ["fold"], show,
  ["call", "check", "bet:4", "fold"], show, ["fold"], ["call", "fold"],
  ["raise:8", "call", ...show.slice(2)], show,
];
const money = value => Number(value.replaceAll(",", ""));
const netText = n => n === 0 ? "你本手持平" : n > 0 ? "你净赢 +" + n : "你净输 " + n;
const text = (page, id) => page.locator("#" + id).textContent();
const eq = (page, id, expected) => page.waitForFunction(([id, expected]) =>
  document.getElementById(id)?.textContent === expected, [id, expected]);
const visible = (page, css) => page.locator(css).waitFor({ state: "visible" });
const self = '.seat[data-viewer="true"]';
const other = '.seat[data-viewer="false"]';

async function snapshot(page) {
  return page.evaluate(() => {
    const get = id => document.getElementById(id);
    const seats = [...document.querySelectorAll("#seats .seat")].map(row => {
      const [stack, paid] = [...row.querySelectorAll(".seat-chips .n")].map(n => Number(n.textContent));
      return {
        name: row.querySelector(".seat-name").textContent,
        self: row.dataset.viewer === "true", actor: row.dataset.actor === "true", stack, paid,
        faces: row.querySelectorAll(".seat-hole .card-face:not(.back)").length,
        backs: row.querySelectorAll(".seat-hole .card-face.back").length,
      };
    });
    return {
      hand: Number(get("hand-index").textContent), street: get("street").textContent,
      complete: !get("hand-result").hidden, net: get("result-net").textContent,
      winner: get("result-winners").textContent, status: get("conn-state").textContent,
      actions: [...get("action-buttons").querySelectorAll("button[data-action]")].map(b => b.dataset.action),
      busy: get("actions").inert, seats,
      error: get("global-error")?.hidden === false ? get("global-error").textContent : "",
    };
  });
}

async function run() {
  const start = Date.now();
  const base = path.resolve(__dirname, "../artifacts/alpha-20261212");
  fs.mkdirSync(base, { recursive: true });
  const out = fs.mkdtempSync(path.join(base, "ten-hands-" + start + "-"));
  const record = {
    status: "running", started: new Date(start).toISOString(), scope: "同机自动化，非异地真人验收",
    model_calls: 0, wallet: ":memory:", external_requests_blocked: 0, page_errors: [], http_errors: [],
    steps: [], hands: [], risk_confirmations: 0, wallets: [], actions: 0, replays: {},
  };
  const browsers = [], pages = [], contexts = [];
  let beta, game, host, invite, phase = "startup", stacks, heldSeats;
  const cash = [1000, 1000];
  const checkpoint = (label, data = {}) => {
    phase = label;
    const event = { ms: Date.now() - start, label, ...data };
    fs.appendFileSync(path.join(out, "progress.ndjson"), JSON.stringify(event) + "\n");
    console.log(event.ms + "ms", label);
  };
  const capture = async (page, name) => page.screenshot({
    path: path.join(out, name + ".png"), animations: "disabled", timeout: 5000,
    mask: [page.locator("#invite-code, #join-code, .seat-hole, #player-id")],
  });
  async function checkRehearsal(page, name) {
    checkpoint(name + " rehearsal");
    const writes = [];
    const observer = req => {
      if (req.method() !== "GET" && !req.url().endsWith("/api/player/read")) writes.push(req.method());
    };
    page.on("request", observer);
    const readSaved = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) =>
      k.startsWith("tokengold.hand-library.v1.")));
    const saved = await readSaved();
    assert.equal(saved.length,1);
    const width = page.viewportSize();
    const price = "#ai-" + name + "-insight";
    const lab = page.locator("#profile-lab .lab-simulation");
    const panel = page.locator("#profile-lab .lab-hand");
    const current = page.locator("#profile-lab .lab-situation");
    await page.click("#library-rehearse");
    await visible(page,"#lab-hand-title");
    assert.equal(await page.evaluate(() => document.activeElement.id), "lab-hand-title");
    assert.equal(await page.inputValue("#lab-game"), name);
    assert.match(await text(page,"lab-hand-title"),name === "holdem" ? /德州扑克 · 第 10 手 · 决定前/ : /炸金花 · 第 1 手 · 决定前/);
    assert.match(await lab.innerText(),/不附加跟注成本/);
    await page.click("#lab-adjust");
    assert.ok(await page.evaluate(id=>document.activeElement.id===id,price.slice(1)));
    assert.equal(await page.getAttribute("#ai-" + name + "-tab","aria-selected"),"true");
    assert.equal(await page.inputValue(price), "");
    assert.match(await page.innerText("#lab-trial-note"), /自然.*其他继承/);
    await page.selectOption(price, "equity");
    await page.click("#lab-return");
    assert.equal(await page.evaluate(() => document.activeElement.id), "lab-hand-title");
    assert.match(await lab.innerText(),/不能还原胜率/);
    assert.match(await lab.innerText(),/无需补筹码|跟注需补/);
    assert.doesNotMatch(await lab.innerText(),/春山|晚风|指令|TG-|房间号|净额|底牌是/);
    let count=1;
    while (await page.isEnabled("#lab-previous")) {
      assert.ok(++count <= 8);
      await page.click("#lab-previous");
    }
    const first=await current.innerText();
    assert.doesNotMatch(first,/公共牌/);
    assert.equal(await panel.locator(".lab-board span").count(),0);
    let n=1;
    while (await page.isEnabled("#lab-next")) {
      assert.ok(++n <= 8);
      await page.click("#lab-next");
      if (name === "holdem") {
        assert.equal(await panel.locator(".lab-board span").count(),n+1);
      }
    }
    if(name==="holdem") {
      assert.equal(n,4);
      assert.match(await current.innerText(),/河牌/);
    } else assert.match(first,/第 1 轮/);
    await page.setViewportSize({width:name==="holdem"?320:1280,height:850});
    await page.evaluate(() => document.querySelector("#lab-hand-title").scrollIntoView({block:"start"}));
    assert.ok(await panel.isVisible());
    assert.ok(await page.evaluate(() =>
      [document.documentElement,...document.querySelectorAll("#profile-lab .lab-hand,#profile-lab .lab-situation,#profile-lab .lab-cell")]
        .every(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1)));
    await capture(page, name+"-rehearsal");
    const pair = lab.locator(".lab-cell");
    assert.equal(await pair.count(),2);
    const entered = pair.first(), updated = pair.last();
    assert.equal(await entered.locator("strong").innerText(),"进入预演时的草稿");
    assert.equal(await updated.locator("strong").innerText(),"编辑区草稿");
    assert.ok(await entered.locator(".lab-price").isVisible());
    assert.equal(await entered.locator(".lab-price").innerText(),"不附加跟注成本");
    assert.ok(await updated.locator(".lab-price").isVisible());
    assert.match(await updated.locator(".lab-price").innerText(),/^(无需补筹码|跟注需补 \d+)/);
    assert.match(await updated.innerText(),/不能还原胜率/);
    assert.equal(await entered.locator("details").count(),0);
    assert.equal(await updated.locator("details").evaluate(n=>n.open),false);
    // 跨多个决定后，只撤回试调，不得回到开局或覆盖牌谱。
    const position = await current.innerText();
    assert.match(await page.innerText("#lab-trial-summary"),/继承全局.*自然/s);
    await page.click("#lab-undo-trial");
    assert.equal(await page.inputValue(price),"");
    assert.equal(await current.innerText(),position);
    assert.equal(await page.evaluate(()=>document.activeElement.id),"lab-hand-title");
    assert.equal(await pair.count(),1);
    assert.equal(await pair.locator(".lab-price").innerText(),"不附加跟注成本");
    assert.ok(await page.locator("#lab-undo-trial").isHidden());
    assert.match(await page.innerText("#lab-trial-summary"),/已撤回本次试调/);
    await page.setViewportSize(width);
    await page.click("#nav-profile");
    await visible(page,"#library-rehearse");
    assert.deepEqual(writes, []);
    assert.ok(JSON.stringify(await readSaved()) === JSON.stringify(saved), "预演不改变牌谱");
    page.off("request",observer);
    (record.rehearsal ??= {})[name]={points:n, unchanged:true, writes:writes.length, trial_undone:true};
  }
  async function assertRehearsalGone(page) {
    await page.waitForFunction(() => !document.getElementById("lab-hand-title").textContent);
    assert.equal(await page.locator("#profile-lab .lab-situation").textContent(),"");
    assert.equal(await page.locator("#profile-lab .lab-board span").count(),0);
    assert.equal(await page.locator("#lab-return").evaluate(n=>n.hidden),true);
    assert.doesNotMatch(await page.locator("#profile-lab .lab-simulation").textContent(),/决定前|已投入合计|这一街|跟注需补|牌谱不含底牌/);
  }

  const both = fn => Promise.all(pages.map(fn));
  const pair = () => both(page => snapshot(page));
  const seatIds = () => both(page => page.locator(self).getAttribute("data-seat-id"));
  async function synchronized(n, predicate) {
    const deadline = Date.now() + 13000;
    while (Date.now() < deadline) {
      const views = await pair();
      for (const v of views) {
        assert.equal(v.error, "");
        assert.ok(v.hand <= n, "错过手号 " + n);
      }
      if (views.every(v => v.hand === n && v.seats.length === 2 && !v.busy) && predicate(views)) return views;
      await pause(70);
    }
    throw new Error("双页未在预期步骤收敛 " + phase);
  }
  async function openRoom(id, owner) {
    game = id;
    host = owner;
    const a = pages[host], b = pages[1 - host];
    checkpoint(game + " enter");
    await a.click("#route-create");
    await b.click("#route-join");
    await a.selectOption("#create-game", game);
    await a.fill("#create-player", names[host]);
    await a.click("#create-form [type=submit]");
    await a.click("#scope-accept");
    await visible(a, "#invite-code");
    const code = await text(a, "invite-code");
    assert.ok(code.length > 0 && code !== invite);
    invite = code;
    await b.fill("#join-player", names[1 - host]);
    // Exercise both entry paths without touching the OS clipboard or recording an invitation.
    const complete = game === "holdem";
    let input = code;
    if (complete) {
      await a.evaluate(() => {
        let message;
        Object.defineProperty(navigator, "clipboard", {configurable: true, value: {
          async writeText(value) { message = value; },
          take() { const text = message; message = null; return text; },
        }});
      });
      await a.click("#copy-invitation");
      await eq(a, "copy-invitation", "已复制");
      input = await a.evaluate(() => navigator.clipboard.take());
      assert.ok(input?.endsWith("邀请码：" + code) && input.split("\n")[1] === beta.origin + "/?room=join"
        && input.split("\n")[0].endsWith("服务编号 " + beta.host.invitationSite));
    }
    await b.fill("#join-code", input);
    await b.click("#join-form [type=submit]");
    const [join] = await Promise.all([b.waitForRequest(r => r.url() === beta.origin + "/api/room/join"),
      b.click("#scope-accept")]);
    assert.ok(join.headers()["x-tokengold-invitation-site"] === (complete ? beta.host.invitationSite : undefined));
    await both(p => eq(p, "room-occupancy", "2 / 4"));
    assert.equal(await b.locator("#invite-wrap").isHidden(), true);
    const roomIds = await both(p => text(p, "room-id"));
    assert.ok(roomIds[0] && roomIds[0] === roomIds[1]);
    heldSeats = await seatIds();
    assert.ok(heldSeats.every(Boolean) && heldSeats[0] !== heldSeats[1]);
    await both(async (p, i) => {
      assert.equal(await p.locator(self + " .seat-name").innerText(), names[i]);
      assert.equal(await p.locator(other).getAttribute("data-seat-id"), heldSeats[1 - i]);
      await p.click("#nav-profile");
      await eq(p, "player-chips", "200");
      assert.equal(money(await text(p, "player-balance")), cash[i] - 200);
      await p.click("#nav-game");
    });
    stacks = [200, 200];
    record.steps.push({ game, host: names[host], invite_private: true, invite_format: complete ? "full" : "code",
      buy_in: 200, independent_seats: true });
    if (game === "holdem") {
      checkpoint("reactions: cancel, send, sync");
      const [wide, narrow] = pages;
      await narrow.fill("#say-text", "我的草稿保留");
      await narrow.click(".reaction-toggle");
      await narrow.click('.reaction-option[aria-label="笑了 😂"]');
      await capture(narrow, "reaction-menu");
      await narrow.click(".reaction-cancel");
      assert.equal(await narrow.inputValue("#say-text"), "我的草稿保留");
      await wide.fill("#say-text", "未发送的文字");
      await wide.click(".reaction-toggle");
      await wide.click('.reaction-option[aria-label="漂亮 👏"]');
      assert.doesNotMatch(await text(wide, "timeline"), /👏|😂/);
      await wide.click(".reaction-send");
      await both(async p => {
        await visible(p, '.seat-bubble[data-reaction="true"]');
        assert.equal((await text(p, "timeline")).split("👏").length, 2);
        assert.doesNotMatch(await text(p, "timeline"), /😂|我的草稿保留|未发送的文字/);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      });
      assert.equal(await wide.inputValue("#say-text"), "未发送的文字");
      const sent = [];
      const interfere = async route => {
        const body = route.request().postDataJSON();
        if (body.command !== "chat.say") return route.continue();
        sent.push(body.params.idempotency_key);
        const response = await route.fetch();
        if (sent.length === 1) return route.fulfill({ status: 200, body: "incomplete" });
        await route.fulfill({ response });
      };
      await narrow.route("**/api/action", interfere);
      await narrow.click("#say-submit");
      await visible(narrow, "#say-error");
      assert.match(await text(narrow, "say-error"), /不会自动重发/);
      assert.equal(sent.length, 1);
      await narrow.click("#say-submit");
      await narrow.waitForFunction(() => !document.querySelector("#say-text").value);
      await narrow.unroute("**/api/action", interfere);
      assert.ok(sent[0] && sent.length === 2 && sent[0] === sent[1]);
      await both(async p => {
        await p.waitForFunction(() => document.querySelector("#timeline").textContent.includes("我的草稿保留"));
        assert.equal((await text(p, "timeline")).split("我的草稿保留").length, 2);
      });
      await both(p => p.fill("#say-text", ""));
      record.reactions = { published: 1, both_visible: true, draft_preserved: true, retry_deduplicated: true };
    }
    await both(p => p.click("#ready-toggle"));
  }
  async function disconnect() {
    checkpoint("hand 5: offline");
    const [a, b] = pages;
    const started = Date.now();
    await contexts[1].setOffline(true);
    try {
      await eq(b, "conn-state", "正在重新同步");
      await visible(a, other + " .retention");
      assert.equal(await text(a, "conn-state"), "已连接");
      await capture(a, "offline-peer");
    } finally { await contexts[1].setOffline(false); }
    await eq(b, "conn-state", "已连接");
    await a.locator(other + " .retention").waitFor({ state: "hidden" });
    assert.deepEqual(await seatIds(), heldSeats);
    const reconnected = await pair();
    for (const view of reconnected) {
      assert.equal(view.hand, 5);
      assert.deepEqual(names.map(name => view.seats.find(s => s.name === name).stack), stacks);
    }
    record.steps.push({ offline: names[1], offline_and_recovery_ms: Date.now() - started, peer_retention: true,
      same_seats: true, hand: 5, balances: stacks });
    checkpoint("hand 5: resumed");
    await both(p => p.click("#ready-toggle"));
  }
  async function play(n, plan, sitOut) {
    const began = Date.now();
    const row = { game, hand: n, start: stacks, actions: [] };
    checkpoint(game + " hand " + n + " start");
    let previous;
    for (const move of plan) {
      const [action, amount] = move.split(":");
      const views = await synchronized(n, pair => {
        const [a, b] = pair;
        const actors = pair.map(v => v.seats.find(s => s.actor)?.name);
        if (!actors[0] || actors[0] !== actors[1] || a.street !== b.street || a.complete || b.complete) return false;
        if (previous && previous.actor === actors[0] && previous.street === a.street && previous.action !== "look") return false;
        const owner = names.indexOf(actors[0]);
        return pair[owner].actions.includes(action) && !pair[1 - owner].actions.length;
      });
      const actor = views[0].seats.find(s => s.actor).name;
      const index = names.indexOf(actor), page = pages[index];
      if (game === "holdem" && n === 4 && !previous) {
        const otherPage = pages[1-index];
        await otherPage.click("#open-review");
        await otherPage.click("#review-watch");
        await otherPage.frameLocator("#public-replay iframe").locator("#play").click();
      }
      if (game === "holdem" && n === 4 && row.actions.length === 1) {
        await page.locator("#public-replay").waitFor({state:"hidden"});
        assert.equal(await page.locator("#public-replay iframe").count(),0);
        assert.ok(await page.isHidden("#hand-review"));
        record.returned_to_turn = true;
      }
      if (!previous) {
        for (const [i, v] of views.entries()) {
          const own = v.seats.find(s => s.self), peer = v.seats.find(s => !s.self);
          assert.equal(own.name, names[i]);
          assert.equal(own.faces, game === "holdem" ? 2 : 0);
          assert.equal(peer.backs, game === "holdem" ? 2 : 3);
          assert.equal(peer.faces, 0);
          assert.deepEqual(names.map(name => {
            const seat = v.seats.find(s => s.name === name);
            return seat.stack + seat.paid;
          }), stacks);
        }
        row.private_views = views.map(v => v.seats.map(s => ({ self: s.self, faces: s.faces, backs: s.backs })));
        if (sitOut) {
          await pages[0].click("#sitout-toggle");
          await eq(pages[0], "sitout-toggle", "已排定：本手后暂离");
        }
      }
      previous = { actor, street: views[0].street, action, ...(amount ? { amount: Number(amount) } : {}) };
      checkpoint(game + " " + n + " " + actor + " " + move);
      const confirmFold = action === "fold" && views[index].actions.includes("check");
      const click = async () => {
        await page.click('button[data-action="' + action + '"]');
        if (amount) {
          await page.fill("#raise-amount", amount);
          await page.click("#raise-submit");
        }
        if (confirmFold) {
          await visible(page, "#risk-confirm");
          assert.match(await text(page, "risk-title"), /过牌/);
          await page.click("#risk-confirm");
          record.risk_confirmations++;
        }
      };
      const [response] = await Promise.all([page.waitForResponse(r => r.url() === beta.origin + "/api/action"
        && r.request().postDataJSON().command === "hand.act"), click()]);
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).ok, true);
      if (action === "look") {
        await page.waitForFunction(() => document.querySelectorAll('.seat[data-viewer="true"] .seat-hole .card-face:not(.back)').length === 3);
        assert.equal(await pages[1 - index].locator(other + " .seat-hole .back").count(), 3);
        row.private_look = true;
      }
      row.actions.push(previous);
      record.actions++;
    }
    const done = await synchronized(n, views => views.every(v => v.complete && v.net && v.winner && !v.actions.length));
    const review = beta.surface.orchestrator.projection().last_review;
    assert.equal(review.hand_index, n);
    assert.deepEqual(review.actions.filter(a => a.action).map(a => a.action), row.actions.map(a => a.action));
    assert.ok(review.actions.every(a => !a.automatic));
    const end = names.map(name => review.seats.find(s => s.nickname === name).end);
    const net = end.map((value, i) => value - stacks[i]);
    assert.equal(end[0] + end[1], 400);
    assert.equal(net[0] + net[1], 0);
    assert.equal(done[0].winner, done[1].winner);
    row.pages = done.map((v, i) => {
      const rendered = names.map(name => v.seats.find(s => s.name === name).stack);
      assert.deepEqual(rendered, end);
      assert.equal(v.net, netText(net[i]));
      const authority = review.seats.find(s => s.nickname === names[i]);
      assert.equal(authority.start, stacks[i]);
      assert.equal(authority.net, net[i]);
      return { player: names[i], hand: v.hand, rendered, net: v.net, winner: v.winner };
    });
    Object.assign(row, { end, net, total: end[0] + end[1], elapsed_ms: Date.now() - began });
    record.hands.push(row);
    stacks = end;
    checkpoint(game + " " + n + " settled", row);
    if (sitOut) {
      await eq(pages[0], "sitout-toggle", "已暂离");
      await both((p, i) => capture(p, game + "-" + n + "-seat-" + i));
    }
  }
  async function finish(count) {
    checkpoint(game + " review");
    const review = beta.surface.orchestrator.projection().last_review;
    const hashes = [], receipts = [];
    await both(async (p, i) => {
      await p.click("#open-review");
      await visible(p, "#hand-review");
      assert.equal(await p.locator("#review-choice option").count(), count);
      assert.equal(await text(p, "review-net"), record.hands.at(-1).pages[i].net);
      await p.click("#review-summary");
      const summary = await p.locator("#review-receipt").inputValue();
      const total = record.hands.slice(-count).reduce((sum, hand) => sum + hand.net[i], 0);
      assert.ok(summary.includes("最近记录 " + count + " 手 · 本席合计 " + (total > 0 ? "+" : "") + total + "\n"));
      assert.ok(names.every(name => !summary.includes(name)));
      await p.click("#review-summary");
      await p.click("#review-check > summary");
      receipts[i] = await p.inputValue("#check-local");
      assert.equal(receipts[i].split("\n").length,count+1);
      assert.ok(receipts[i].split("\n").slice(1).every(line=>line.endsWith(" | AI 无")));
    });
    assert.equal(receipts[0], receipts[1], "两席筹码及可见发言顺序一致");
    await both(async (p, i) => {
      await p.fill("#check-peer", receipts[1-i]);
      await p.click("#check-compare");
      assert.equal(await p.locator('#check-rows tr[data-state="partial"]').count(), count);
      assert.equal(await p.locator("#check-rows tr").count(), count);
      assert.ok((await p.locator("#check-rows tr").allTextContents()).every(row=>row.includes("结算相同双方均未见")));
      await p.click("#check-clear");
      assert.equal(await p.inputValue("#check-peer"),"");
      await p.click("#review-check > summary");
      hashes[i] = await checkTableReplay(p, out, game, review, i);
      await p.click("#review-close");
    });
    assert.equal(hashes[0], hashes[1], "两端的匿名回放须逐字节相同");
    await checkFile(browsers[0], out, game);
    record.replays[game] = { sha256: hashes[0], identical: true, offline: true, steps:review.actions.length,
      peer_checks: {hands:count, pages:2, settlements_match:true, visible_ai:0} };
    checkpoint(game + " leave");
    for (const [i, p] of pages.entries()) {
      if (!(await p.locator("#leave-btn").isVisible())) await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm");
      await visible(p, "#entry-view");
      await p.click("#nav-profile");
      await eq(p, "player-chips", "未入座");
      const balance = cash[i] - 200 + stacks[i];
      assert.equal(money(await text(p, "player-balance")), balance);
      assert.equal(money(await text(p, "player-total")), balance);
      assert.equal(await text(p, "player-hands"), "10");
      const stats = await text(p, "player-game-stats");
      if (game === "zhajinhua") assert.match(stats, /炸金花赢过 [01] \/ 1 手/);
      assert.equal(await p.locator(".library-row").count(), i ? 0 : game === "holdem" ? 10 : 11);
      record.wallets.push({ game, player: names[i], before: cash[i], returned: stacks[i], balance, holdem: 10, other: stats });
      cash[i] = balance;
      await p.click("#nav-game");
    }
    assert.equal(cash[0] + cash[1], 2000);
  }
  try {
    checkpoint("startup");
    if (process.argv[2] === "--packed") {
      const pack = require("../scripts/package-friends.cjs");
      const zip = pack.build();
      const unpacked = path.join(out, "unpacked");
      fs.mkdirSync(unpacked);
      const extract = process.platform === "win32"
        ? spawnSync(path.join(process.env.SystemRoot, "System32/tar.exe"), ["-xf", zip.file, "-C", unpacked], { windowsHide: true })
        : spawnSync("unzip", ["-q", zip.file, "-d", unpacked]);
      assert.equal(extract.status, 0, extract.error?.message ?? extract.stderr?.toString());
      const bundle = path.join(unpacked, "TokenGold-Alpha");
      const files = pack.collect();
      for (const [name, bytes] of files) assert.ok(fs.readFileSync(path.join(bundle, name)).equals(bytes), name);
      const entry = require(path.join(bundle, "scripts/friend-start.cjs"));
      assert.equal(entry.verifyPackage(bundle), files.size - 1);
      assert.match(entry.packageVersion, /^[a-f0-9]{12}$/);
      record.package = { sha256: zip.sha256, files: files.size, version: entry.packageVersion, version_checks: 0 };
      beta = await entry.startTable({ port: 0, walletFile: ":memory:" });
    } else {
      const { startBeta } = require("../src/run-beta.cjs");
      beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    }
    assert.equal(beta.adapter, null);
    assert.equal(new URL(beta.origin).hostname, "127.0.0.1");
    const pw = loadPlaywright();
    assert.ok(pw, "需要已安装的 Playwright");
    for (const [i, viewport] of [{ width: 1440, height: 900 }, { width: 390, height: 844 }].entries()) {
      const browser = await pw.chromium.launch({ headless: true, args: ["--disable-background-networking"] });
      browsers.push(browser);
      const context = await browser.newContext({ viewport });
      await denyWorkers(context, message => record.page_errors.push(message));
      contexts.push(context);
      await context.route("**/*", route => {
        if (new URL(route.request().url()).origin === beta.origin) return route.continue();
        record.external_requests_blocked++;
        return route.abort();
      });
      const page = await context.newPage();
      pages.push(page);
      page.setDefaultTimeout(16000);
      page.on("pageerror", error => record.page_errors.push(error.message));
      page.on("response", r => {
        if (r.status() >= 400) record.http_errors.push({ status: r.status(), path: new URL(r.url()).pathname });
      });
      page.on("dialog", dlg => { record.page_errors.push("unexpected native dialog"); return dlg.dismiss(); });
      await page.goto(beta.origin + "/?room=" + (i ? "join" : "create"));
      await eq(page, "player-balance", "1,000");
      await visible(page, ".first-play-panel");
      if (record.package) {
        await page.click(".topbar .guide-link");
        await eq(page, "guide-version", "网页版本 " + record.package.version);
        assert.ok((await page.inputValue("#guide-preview")).startsWith("TokenGold · 网页版本 " + record.package.version + "\n"));
        await page.keyboard.press("Escape");
        await page.waitForSelector("#connection-guide", { state: "hidden" });
        record.package.version_checks++;
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await capture(page, "intro-" + i);
      checkpoint("visibility demo " + i);
      const selectedGame = await page.inputValue("#create-game");
      const writes = [];
      const observe = req => { if (req.method() === "POST") writes.push(new URL(req.url()).pathname); };
      page.on("request", observe);
      await page.locator(".first-play-step").nth(1).click();
      const options = page.locator(".first-play-choice");
      const selfView = page.locator(".first-play-self"), peerView = page.locator(".first-play-peer");
      assert.equal(await options.count(), 4);
      assert.match(await selfView.textContent(), /A♠A♥/);
      assert.match(await peerView.textContent(), /^◆{2,3}$/);
      await options.first().press("ArrowRight");
      assert.equal(await selfView.textContent(), "搭档，这手怎么看？");
      assert.equal(await peerView.textContent(), await selfView.textContent());
      await options.nth(2).click();
      assert.match(await selfView.textContent(), /这对 A/);
      assert.equal(await peerView.textContent(), await selfView.textContent());
      await options.nth(2).press("End");
      assert.equal(await selfView.textContent(), "想要简短");
      assert.equal(await peerView.textContent(), "没有新消息");
      assert.equal(await page.locator('.first-play-choice[aria-pressed="true"]').innerText(), "本机反馈");
      await page.locator(".first-play-panel").screenshot({ path: path.join(out, "teach-" + i + ".png"), animations: "disabled" });
      if (i) await page.setViewportSize({ ...viewport, width: 320 });
      await options.last().press("Home");
      assert.equal(await options.first().getAttribute("aria-pressed"), "true");
      assert.equal(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll(".first-play-panel, .first-play-choices, #first-play-views")]
        .every(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)), true);
      if (i) await page.setViewportSize(viewport);
      assert.equal(await page.inputValue("#create-game"), selectedGame);
      await eq(page, "player-balance", "1,000");
      page.off("request", observe);
      assert.deepEqual(writes, []);
      record.visibility_demos = (record.visibility_demos || 0) + 1;
      await page.click(".first-play-skip");
      await page.click("#nav-profile");
      assert.equal(await page.isChecked("#hand-library-save"), false);
      if (!i) await page.check("#hand-library-save");
      await page.click("#nav-game");
    }
    await openRoom("holdem", 0);
    for (const [i, plan] of plans.entries()) {
      await play(i + 1, plan, i === 4 || i === 9);
      if (i === 4) await disconnect();
    }
    await finish(10);
    await openRoom("zhajinhua", 1);
    await play(1, ["look", "call", "compare"], true);
    await finish(1);
    checkpoint("library: reload, filter, replay, delete");
    const player = pages[0];
    await player.reload();
    await player.click("#nav-profile");
    await player.locator(".library-row").first().waitFor({ state: "visible" });
    const library = player.locator("#hand-library");
    const clickLibrary = name => library.getByRole("button", { name, exact: true }).click();
    assert.equal(await library.locator(".library-row").count(), 11);
    await library.locator("select").selectOption("holdem");
    assert.equal(await library.locator(".library-row").count(), 10);
    await library.locator(".hand-insights summary").click();
    assert.equal(await library.locator(".insight-bar").count(), 10);
    await library.locator(".insight-bar").first().click();
    assert.match(await library.locator(".insight-readout").innerText(), /第 1 手/);
    await library.locator(".insight-actions button").first().click();
    assert.match(await library.locator(".library-current").innerText(), /我 · /);
    const priorViewport = player.viewportSize();
    await player.setViewportSize({ width: 375, height: 880 });
    assert.equal(await player.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await library.locator(".hand-insights").scrollIntoViewIfNeeded();
    await capture(player, "insights-compact");
    await player.setViewportSize(priorViewport);
    await library.locator(".hand-insights").scrollIntoViewIfNeeded();
    await capture(player, "insights-desktop");
    await library.locator(".hand-insights summary").click();
    await library.locator(".library-row").first().click();
    await checkLibraryReplay(player,record.replays.holdem.sha256);
    await clickLibrary("开局");
    assert.match(await library.locator(".library-current").innerText(), /^0 \/ /);
    await clickLibrary("下一步");
    assert.match(await library.locator(".library-current").innerText(), /^1 \/ /);
    await clickLibrary("结算");
    await library.scrollIntoViewIfNeeded();
    await capture(player, "library");
    if (process.argv.includes("--rehearse")) await checkRehearsal(player, "holdem");
    await clickLibrary("删除本手");
    await player.click("#local-cancel");
    assert.equal(await library.locator(".library-row").count(), 10);
    if (record.rehearsal) assert.match(await text(player,"lab-hand-title"), /决定前/);
    await clickLibrary("删除本手");
    await player.click("#local-accept");
    await player.waitForFunction(() => document.querySelectorAll(".library-row").length === 9);
    assert.equal(await library.locator(".library-row").count(), 9);
    if (record.rehearsal) await assertRehearsalGone(player);
    await library.locator("select").selectOption("zhajinhua");
    assert.equal(await library.locator(".library-row").count(), 1);
    await checkLibraryReplay(player,record.replays.zhajinhua.sha256);
    if (record.rehearsal) await checkRehearsal(player, "zhajinhua");
    await clickLibrary("清空牌谱");
    assert.match(await player.innerText("#local-message"),/所有游戏.*共 10 手/);
    await player.click("#local-accept");
    await player.waitForFunction(() => !document.querySelector("#hand-library-save").checked);
    assert.equal(await library.locator(".library-row").count(), 0);
    assert.equal(await library.locator(".insight-bar").count(), 0);
    assert.equal(await library.locator(".hand-insights").isHidden(), true);
    assert.equal(await player.isChecked("#hand-library-save"), false);
    if (record.rehearsal) await assertRehearsalGone(player);
    assert.equal(money(await text(player, "player-balance")), cash[0]);
    record.library = { reloaded: 11, opt_out: 0, replay: true, confirmed_delete: true, wallet_preserved: true };
    assert.equal(record.risk_confirmations, 1);
    assert.equal(record.returned_to_turn, true);
    assert.equal(record.external_requests_blocked, 0);
    assert.deepEqual(record.page_errors, []);
    assert.deepEqual(record.http_errors, []);
    record.status = "passed";
    checkpoint("complete");
  } catch (error) {
    record.status = "failed";
    record.failure = { phase, stack: error.stack };
    record.views = await Promise.all(pages.map(p => snapshot(p).catch(() => null)));
    await Promise.allSettled(pages.map((p, i) => capture(p, "failure-" + i)));
    throw error;
  } finally {
    await Promise.allSettled(browsers.map(b => b.close()));
    await beta?.close();
    record.elapsed_ms = Date.now() - start;
    fs.writeFileSync(path.join(out, "result.json"), JSON.stringify(record, null, 2) + "\n");
    console.log(JSON.stringify({ out, status: record.status, hands: record.hands.length, actions: record.actions, ms: record.elapsed_ms }));
  }
  return record;
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { run };
