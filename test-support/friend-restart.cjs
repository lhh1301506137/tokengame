"use strict";

// node test-support/friend-restart.cjs <new-output-directory> <unpacked-TokenGold-Alpha>
// Only the caller's fresh QA directory receives temporary files. No installed service is contacted.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const CRASH = 75;
const local = origin => assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

function childMain() {
  if (!process.send) process.exit(2);
  let code = 2;
  // Drain IPC callbacks on Windows before exit. The crash branch never closes the
  // beta host, ends a hand, leaves a seat, or touches the wallet explicitly.
  process.once("disconnect", () => setTimeout(() => process.exit(code), 250));
  setTimeout(() => process.exit(2), 30_000).unref();
  process.once("message", async ({ entry, walletFile }) => {
    try {
      assert.equal(path.dirname(walletFile), process.cwd());
      const { startBeta } = require(entry);
      const beta = await startBeta({ walletFile, env: {
        TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0",
        TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_REMOTE_WAKE: "0",
      } });
      local(beta.origin);
      assert.equal(beta.surface.wallet.file, walletFile);
      assert.equal(beta.banner.due_work_owned_here, true);
      assert.equal(beta.banner.managed_wake, "disabled");
      assert.equal(beta.adapter, null);
      process.once("message", async action => {
        if (action === "crash") code = CRASH;
        if (action === "stop") {
          try {
            await beta.close();
            assert.equal(beta.host.server.listening, false);
            code = 0;
          } catch { code = 2; }
        }
        if (process.connected) process.disconnect();
      });
      process.send(beta.origin);
    } catch { process.exit(2); }
  });
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("fixture_timeout")), 6000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function withBeta(entry, walletFile, action, exercise) {
  const child = fork(__filename, ["--friend-child"], {
    cwd: path.dirname(walletFile), execArgv: [], windowsHide: true,
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const done = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  try {
    const origin = await bounded(new Promise((resolve, reject) => {
      child.on("error", reject);
      child.once("message", resolve);
      child.once("close", () => reject(new Error("early_exit")));
      child.send({ entry, walletFile });
    }));
    local(origin);
    await exercise(origin);
    child.send(action);
    const exit = await bounded(done);
    assert.deepEqual(exit, { code: action === "crash" ? CRASH : 0, signal: null });
    return exit.code;
  } finally {
    if (child.connected) child.send("abort");
    await bounded(done);
  }
}

async function post(origin, route, body, status = 200, code) {
  const reply = await fetch(origin + "/api/" + route, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(4000),
  });
  const data = await reply.json();
  assert.equal(reply.status, status);
  assert.equal(data.ok, status === 200);
  if (code) assert.equal(data.code, code);
  return data;
}

async function profile(origin, p) {
  return (await post(origin, "player/read", { profile_key: p.fields.profile_key })).player;
}

function verifyPackage(root) {
  const manifest = fs.readFileSync(path.join(root, "SHA256SUMS.txt"), "utf8");
  const hashes = new Map(manifest.trim().split(/\r?\n/).map(line => {
    const [hash, name] = line.split("  ");
    return [name, hash];
  }));
  for (const [name, hash] of hashes) {
    if (!name?.startsWith("src/")) continue;
    assert.ok(!name.split("/").includes("..") && !name.includes("\\"));
    const content = fs.readFileSync(path.join(root, name));
    assert.equal(createHash("sha256").update(content).digest("hex"), hash);
  }
  assert.ok(hashes.has("src/run-beta.cjs"));
  return path.join(root, "src", "run-beta.cjs");
}

async function play(origin, players, report) {
  const act = (p, command, params = {}) => post(origin, "action", { ...p.auth, command, params });
  const views = () => Promise.all(players.map(async p => (await post(origin, "view", p.auth)).view));
  let invite;
  for (const p of players) {
    const initial = await profile(origin, p);
    assert.equal(initial.balance, 1000);
    assert.equal(initial.table_chips, null);
    p.id = initial.id;
    p.route = invite ? "room/join" : "room/create";
    p.entry = { ...p.fields, ...(invite ? { invite_code: invite } : { game_id: "holdem", max_seats: 2 }) };
    const row = await post(origin, p.route, p.entry);
    invite ??= row.invite_code;
    p.seat = row.seat_id;
    p.auth = { session_token: row.session_token, connection_id: row.connection_id };
    await act(p, "room.confirm_public_scope", { acknowledged: true });
    const bought = await profile(origin, p);
    assert.deepEqual([bought.balance, bought.table_chips], [800, 200]);
  }
  for (const p of players) await act(p, "seat.ready", { ready: true });
  async function move(index, action) {
    const deadline = performance.now() + 9000;
    for (;;) {
      const pair = await views();
      if (pair.every(v => v.hand?.status === "active" && v.room.hand_index === index)) {
        assert.equal(pair[0].hand.hand_id, pair[1].hand.hand_id);
        assert.equal(pair.filter(v => v.action_panel.is_actor).length, 1);
        const i = pair.findIndex(v => v.action_panel.is_actor);
        const h = pair[i].hand;
        await act(players[i], "hand.act", {
          hand_id: h.hand_id, expected_revision: h.revision, idempotency_key: randomUUID(), action,
        });
        return i;
      }
      assert.ok(performance.now() < deadline);
      await delay(120);
    }
  }
  report.phase = "first_fold";
  const folded = await move(1, "fold");
  const complete = await views();
  assert.deepEqual(complete[0].last_review, complete[1].last_review);
  const review = complete[0].last_review;
  assert.deepEqual(review.actions.map(a => a.action), ["fold"]);
  assert.notEqual(review.actions[0].automatic, true);
  for (const [i, p] of players.entries()) {
    const { net } = review.seats.find(s => s.seat_id === p.seat);
    assert.ok(i === folded ? net < 0 : net > 0);
    p.expected = 1000 + net;
    p.won = Number(net > 0);
    const paid = await profile(origin, p);
    assert.deepEqual([paid.balance, paid.table_chips, paid.played, paid.won], [800, 200 + net, 1, p.won]);
  }
  report.expected = players.map(p => p.expected);
  assert.equal(report.expected[0] + report.expected[1], 2000);
  report.phase = "second_unsettled";
  const allIn = await move(2, "all_in");
  const pending = await views();
  for (const v of pending) {
    assert.equal(v.room.hand_index, 2);
    assert.equal(v.hand.status, "active");
    assert.equal(v.hand.settlement, null);
    assert.equal(v.seats.find(s => s.seat_id === players[allIn].seat).stack, 0);
    assert.equal(v.hand.pot_total, v.seats.reduce((sum, s) => sum + s.committed_this_hand, 0));
    assert.equal(v.seats.reduce((sum, s) => sum + s.stack, 0) + v.hand.pot_total, 400);
  }
  report.unsettled_pot = pending[0].hand.pot_total;
  assert.ok(report.unsettled_pot > 100);
  for (const p of players) {
    const active = await profile(origin, p);
    assert.deepEqual([active.balance, active.table_chips, active.played], [800, p.expected - 800, 1]);
  }
}

async function recovered(origin, players) {
  async function balances() {
    const totals = [];
    for (const p of players) {
      const current = await profile(origin, p);
      assert.equal(current.id, p.id);
      assert.deepEqual([current.balance, current.table_chips, current.played, current.won],
        [p.expected, null, 1, p.won]);
      totals.push(current.balance);
    }
    return totals;
  }
  const before = await balances();
  await post(origin, "room/preview", { invite_code: players[1].entry.invite_code }, 403, "invite_rejected");
  for (const p of players) {
    await post(origin, "view", p.auth, 403, "web_session_unknown");
    await post(origin, "session/resume", p.auth, 403, "web_session_unknown");
    if (p.route === "room/join") {
      await post(origin, p.route, p.entry, 403, "invite_rejected");
      // The dead invite alone cannot prove the guest's buy-in key remained consumed.
      await post(origin, "room/create", { ...p.fields, game_id: "holdem", max_seats: 2 }, 409, "entry_key_expired");
    } else {
      await post(origin, p.route, p.entry, 409, "entry_key_expired");
    }
  }
  assert.deepEqual(await balances(), before);
  return before;
}

async function run(folder, root, report) {
  const entry = verifyPackage(root);
  const players = Array.from({ length: 2 }, () => ({ fields: {
    profile_key: randomBytes(32).toString("hex"), entry_key: randomUUID(), without_ai: true,
  } }));
  const temp = fs.mkdtempSync(path.join(folder, "synthetic-"));
  const wallet = path.join(temp, "wallet.sqlite");
  try {
    report.phase = "entry";
    report.crash_exit = await withBeta(entry, wallet, "crash", origin => play(origin, players, report));
    assert.ok(fs.statSync(wallet).size > 0);
    report.restarts = [];
    for (const iteration of [1, 2]) {
      report.phase = "restart_" + iteration;
      const code = await withBeta(entry, wallet, "stop", async origin => {
        const balances = await recovered(origin, players);
        report.restarts.push({ balances, rejected_tokens: 2, rejected_buy_ins: 2, invalid_room: true });
      });
      assert.equal(code, 0);
    }
    report.phase = "cleanup";
  } finally {
    // Remove only temporary SQLite files from the private directory this run created.
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      if (fs.existsSync(wallet + suffix)) fs.unlinkSync(wallet + suffix);
    }
    fs.rmdirSync(temp);
    report.temp_removed = true;
  }
}

async function main() {
  const started = performance.now();
  const report = { result: "fail", phase: "preflight", real_model_calls: 0 };
  let output;
  try {
    assert.equal(process.argv.length, 4);
    const folder = path.resolve(process.argv[2]);
    const root = path.resolve(process.argv[3]);
    fs.mkdirSync(folder);
    output = path.join(folder, "result.json");
    await run(folder, root, report);
    report.result = "pass";
    report.phase = "done";
  } catch (error) {
    report.line = Number(error.stack?.match(/friend-restart\.cjs:(\d+)/)?.[1]) || null;
    process.exitCode = 1;
  }
  report.wall_ms = Math.round(performance.now() - started);
  const text = JSON.stringify(report);
  if (output) fs.writeFileSync(output, text + "\n", { flag: "wx" });
  console.log(text);
}

if (require.main === module) {
  if (process.argv[2] === "--friend-child") childMain();
  else main().catch(() => { process.exitCode = 1; });
}
