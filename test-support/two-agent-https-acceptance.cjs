"use strict";

// Same-device synthetic TLS preflight. Only the two Agents' drivers are fake.
// Import and CLI without --run never start a listener, OpenSSL or a model.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { execFile } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { LocalAgent } = require("../src/agent/server.cjs");
const { startBeta } = require("../src/run-beta.cjs");

const MARKERS = Object.freeze(["合成 HTTPS-A：本席连接就绪。", "合成 HTTPS-B：本席连接就绪。"]);
const REPOSITORY = path.resolve(__dirname, "..");
class AcceptanceError extends Error {}
function check(condition, code) { if (!condition) throw new AcceptanceError(code); }
const hash = value => createHash("sha256").update(value).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const forbidden = /"(?:session_token|model_token|grant_id|code_verifier|csrf_token|recovery_credential|seat_credential)"\s*:/;

function noSecrets(value, secrets) {
  const serialized = JSON.stringify(value);
  return !forbidden.test(serialized) && secrets.every(secret => !serialized.includes(secret));
}

function captureModelInput(input) {
  const fields = ["modelContext", "aiProfile", "timeoutMs", "signal"];
  check(input !== null && typeof input === "object" && Object.getPrototypeOf(input) === Object.prototype,
    "model_input_fields_invalid");
  const keys = Reflect.ownKeys(input);
  check(keys.length === fields.length && keys.every(key => fields.includes(key)
    && Object.hasOwn(Object.getOwnPropertyDescriptor(input, key), "value")), "model_input_fields_invalid");
  check(input.signal instanceof AbortSignal, "model_input_signal_invalid");
  return structuredClone({ modelContext: input.modelContext, aiProfile: input.aiProfile, timeoutMs: input.timeoutMs });
}

// Pure predicates deliberately reject empty captures and missing projections.
// Raw inputs/cards/credentials stay in memory and never become evidence files.
function verifySeatEvidence({ views, players, captures, secrets = [] }) {
  check(Array.isArray(views) && views.length === 2 && Array.isArray(players) && players.length === 2
    && Array.isArray(captures) && captures.length === 2, "two_seats_required");
  check(players[0].seat_id !== players[1].seat_id, "distinct_seats_required");
  check(views[0]?.hand?.hand_id && views[0].hand.hand_id === views[1]?.hand?.hand_id, "same_hand_required");
  const ownCards = views.map((view, index) => {
    check(view.viewer_seat_id === players[index].seat_id, "viewer_ownership");
    const own = view.seats?.find(seat => seat.seat_id === players[index].seat_id);
    check(own?.is_viewer === true && own.hole_cards?.length === 2, "own_cards_required");
    return own.hole_cards;
  });
  check(new Set(ownCards.flat()).size === 4, "distinct_hole_cards_required");
  for (let index = 0; index < 2; index++) {
    const view = views[index], opponent = players[1 - index];
    const other = view.seats.find(seat => seat.seat_id === opponent.seat_id);
    check(other && other.hole_cards === null, "opponent_projection_private");
    const messages = view.messages.filter(message => message.speaker_type === "SEAT_AI");
    check(messages.length === 2, "exactly_two_public_messages");
    for (let owner = 0; owner < 2; owner++) {
      check(messages.filter(message => message.text === MARKERS[owner]
        && message.seat_id === players[owner].seat_id && message.player_id === players[owner].player_id
        && message.channel === "TABLE_PUBLIC" && message.late === false).length === 1, "public_message_ownership");
    }
    check(Array.isArray(captures[index]) && captures[index].length > 0, "model_capture_required");
    for (const input of captures[index]) {
      check(input.modelContext?.hand?.hand_id === view.hand.hand_id, "model_same_hand");
      check(input.modelContext.seat_id === players[index].seat_id
        && input.modelContext.player_id === players[index].player_id, "model_seat_ownership");
      const modelSeats = input.modelContext.hand.seats;
      check(Array.isArray(modelSeats) && modelSeats.length === 2, "model_seats_required");
      check(same(modelSeats.find(seat => seat.id === players[index].player_id)?.hole_cards, ownCards[index]), "model_own_cards_required");
      check(modelSeats.find(seat => seat.id === opponent.player_id)?.hole_cards === null, "model_opponent_card_leak");
      const serialized = JSON.stringify(input);
      for (const card of ownCards[index]) check(serialized.includes(JSON.stringify(card)), "model_own_cards_required");
      for (const card of ownCards[1 - index]) check(!serialized.includes(JSON.stringify(card)), "model_opponent_card_leak");
      check(noSecrets(input, secrets), "model_secret_leak");
    }
    for (const card of ownCards[1 - index]) {
      check(!JSON.stringify(view).includes(JSON.stringify(card)), "view_opponent_card_leak");
    }
    check(noSecrets(view, secrets), "projection_secret_leak");
  }
  check(same(views[0].messages, views[1].messages), "public_projections_differ");
  return { same_hand: true, public_messages_per_view: [2, 2], correctly_owned_markers: true,
    own_cards_in_every_input: true, opponent_cards_absent: true, secrets_absent: true,
    captures_per_agent: captures.map(inputs => inputs.length) };
}

function sourceHashes() {
  const files = [__filename, path.join(REPOSITORY, "test/two-agent-https-acceptance.test.cjs")];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files.push(name);
    }
  }
  visit(path.join(REPOSITORY, "src"));
  return Object.fromEntries(files.sort().map(file => [path.relative(REPOSITORY, file).replaceAll("\\", "/"), hash(fs.readFileSync(file))]));
}

async function request(url, body, headers = {}) {
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", redirect: "error",
    signal: AbortSignal.timeout(4000), headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, headers: response.headers, text: await response.text() };
}
function json(result, code) {
  check(result.status === 200, code);
  let body;
  try { body = JSON.parse(result.text); } catch { throw new AcceptanceError("invalid_json_response"); }
  check(body.ok === true, code);
  return body;
}
async function closedPort(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => { socket.destroy(); resolve(false); });
    socket.once("error", error => resolve(error.code === "ECONNREFUSED"));
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  });
}
async function tlsProbe(origin, trusted) {
  return new Promise(resolve => {
    const req = https.get(origin, { agent: false, ...(trusted ? {} : { ca: [] }) }, response => {
      const result = { accepted: true, encrypted: response.socket.encrypted === true,
        authorized: response.socket.authorized === true, status: response.statusCode };
      response.resume(); response.once("end", () => resolve(result));
    });
    req.once("error", error => resolve({ accepted: false, code: error.code }));
    req.setTimeout(4000, () => req.destroy(new Error("tls_probe_timeout")));
  });
}

async function fixture({ work, output }) {
  const started = performance.now(), secrets = [], captures = [[], []], agents = [], players = [];
  const tokenOwners = new Map(); // In-memory lookup only; evidence stores A/B indexes.
  const counts = [0, 1].map(() => ({ created: 0, connect: 0, evaluate: 0, public: 0, private_test: 0, close: 0 }));
  const summary = { schema: "tokengold.two-agent-https-preflight.v1", status: "running", checks: [],
    scope: { same_device: true, synthetic_tls: true, node_origin_header: "artificial",
      browser_lna: "not_tested", dual_device: "not_tested", real_model: "not_tested", friend_acceptance: "not_tested",
      fake_boundary: "driver_only", default_background_runner: true, real_clock: true, real_model_calls: 0 },
    counts, cleanup: { agents: [], ports: [], errors: [] }, source_hashes_before: sourceHashes() };
  const accept = (condition, code) => { check(condition, code); summary.checks.push(code); };
  const remember = value => {
    if (typeof value === "string" && value.length > 7) secrets.push(value);
    return value;
  };
  let beta, proxy, upstream, views, baseline;
  const ports = [];
  async function table(route, body) { return json(await request(upstream + route, body, { Origin: upstream }), "table_http_" + route); }
  const action = (player, command, params) => table("/api/action", { session_token: player.session_token, command, params });
  async function readViews() {
    const results = [];
    for (const player of players) results.push((await table("/api/view", { session_token: player.session_token })).view);
    return results;
  }
  async function until(predicate, code) {
    const deadline = performance.now() + 12000;
    do {
      views = await readViews();
      if (predicate(views)) return;
      // Bounded polling of independent public state also renews both real sessions.
      await new Promise(resolve => setTimeout(resolve, 60));
    } while (performance.now() < deadline);
    throw new AcceptanceError(code);
  }
  const driverFactory = index => () => {
    counts[index].created++;
    let ready = false, published = false;
    return {
      async connect() { counts[index].connect++; ready = true; },
      status() { return { state: ready ? "ready" : "idle" }; },
      async testAiResponse() { counts[index].private_test++; throw new AcceptanceError("unexpected_private_test"); },
      async evaluate(input) {
        counts[index].evaluate++;
        captures[index].push(captureModelInput(input));
        if (published) return { output: { kind: "silent" } };
        published = true; counts[index].public++;
        return { output: { kind: "public_speech", text: MARKERS[index] } };
      },
      async close() { counts[index].close++; ready = false; return { cleanup_ok: true }; },
    };
  };
  try {
    check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "insecure_tls_environment");
    check(process.env.NODE_EXTRA_CA_CERTS === path.join(work, "certificate.pem"), "child_trust_required");
    const tls = { encrypted_requests: 0, model_requests: 0, by_agent: [0, 1].map(() =>
      Object.fromEntries(["check", "take", "start", "resolve"].map(command => [command, { requests: 0, accepted: 0 }]))) };
    proxy = https.createServer({ key: fs.readFileSync(path.join(work, "key.pem")),
      cert: fs.readFileSync(path.join(work, "certificate.pem")) }, (req, res) => {
      if (req.socket.encrypted) tls.encrypted_requests++;
      if (req.url === "/api/model/command") tls.model_requests++;
      if (!beta) { res.writeHead(503); res.end(); return; }
      const owner = tokenOwners.get(req.headers["x-tokengame-model-token"]);
      let command = req.url === "/api/model/check" ? "check" : null;
      if (owner !== undefined && req.url === "/api/model/command") {
        let body = "", bytes = 0;
        req.on("data", chunk => { bytes += chunk.length; if (bytes <= 4096) body += chunk; });
        req.once("end", () => {
          try { if (bytes <= 4096) command = { "ai.take_intents": "take", "ai.start": "start", "ai.resolve": "resolve" }[JSON.parse(body).command] ?? null; }
          catch { /* Observation cannot alter the relayed product request. */ }
          body = "";
        });
      }
      const relay = http.request(beta.origin + req.url, { method: req.method,
        headers: { ...req.headers, host: new URL(beta.origin).host, connection: "close" } }, response => {
        if (owner !== undefined && command !== null) {
          tls.by_agent[owner][command].requests++;
          if (response.statusCode === 200) tls.by_agent[owner][command].accepted++;
        }
        res.writeHead(response.statusCode, response.headers); response.pipe(res);
      });
      relay.once("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      relay.setTimeout(4000, () => relay.destroy());
      req.once("aborted", () => relay.destroy()); req.pipe(relay);
    });
    proxy.on("tlsClientError", () => {}); // The explicit untrusted certificate probe is expected.
    await new Promise((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve); });
    ports.push({ owner: "https_proxy", port: proxy.address().port });
    upstream = `https://127.0.0.1:${proxy.address().port}`;
    beta = await startBeta({ env: { TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0",
      TOKENGAME_PUBLIC_ORIGIN: upstream, TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_REMOTE_WAKE: "0" } });
    ports.push({ owner: "beta", port: Number(new URL(beta.origin).port) });
    accept(beta.publicOrigin === upstream, "exact_https_public_origin");
    summary.tls_positive = await tlsProbe(upstream, true);
    accept(summary.tls_positive.accepted && summary.tls_positive.encrypted && summary.tls_positive.authorized
      && summary.tls_positive.status === 200, "trusted_tls_request");
    const rejected = await tlsProbe(upstream, false);
    accept(!rejected.accepted && ["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(rejected.code), "untrusted_certificate_rejected");
    summary.tls_negative = rejected;
    const clients = [];
    for (let index = 0; index < 2; index++) {
      const agent = new LocalAgent({ stateDirectory: path.join(work, "agent-" + index), port: 0 }, { driverFactory: driverFactory(index) });
      agents.push(agent); await agent.start(); ports.push({ owner: "agent_" + index, port: agent.port });
      const send = (route, body, auth, origin = upstream, extra = {}) => request(agent.origin + route, body,
        { Origin: origin, "x-tokengold-agent-protocol": "1", ...(auth ? { Authorization: auth } : {}), ...extra });
      const verifier = remember(randomBytes(32).toString("base64url"));
      const pair = json(await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1", request_id: randomUUID(),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), challenge_method: "S256" }), "pair_begin");
      const page = await request(agent.origin + "/pair/" + pair.pairing_id);
      check(page.status === 200 && page.text.includes(upstream), "local_approval_exact_origin");
      const csrfMatch = page.text.match(/const csrf=("(?:[^"\\]|\\.)*")/);
      check(csrfMatch, "local_approval_csrf_present");
      const csrf = remember(JSON.parse(csrfMatch[1]));
      const cookie = remember(page.headers.get("set-cookie")?.split(";")[0]);
      check(cookie, "local_approval_cookie_present");
      json(await send(`/v1/local/pairings/${pair.pairing_id}/decision`, { csrf_token: csrf, decision: "approve" }, null,
        agent.origin, { cookie }), "local_approval_accepted");
      const grant = json(await send(`/v1/pairings/${pair.pairing_id}/complete`, {
        schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier }), "pair_complete");
      remember(grant.grant_id);
      const auth = remember(`TokenGold ${grant.grant_id}.${verifier}`);
      async function operation(op, route, extra = {}) {
        const challenge = json(await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1",
          request_id: randomUUID(), operation: op }, auth), "operation_challenge");
        remember(challenge.nonce);
        return json(await send(route, { schema: `tokengold.agent.${op}.v1`, operation_id: randomUUID(),
          challenge_id: challenge.challenge_id, nonce: challenge.nonce, ...extra }, auth), "agent_operation_" + op);
      }
      await operation("host.connect", "/v1/host/connect");
      const name = "合成 HTTPS-" + (index === 0 ? "A" : "B");
      const profile = (await operation("profile.save", "/v1/profile/save", { expected_revision: 0,
        content: { global: { name, avatar: "AI", persona: "仅用于合成 HTTPS 连线检查。" }, games: { holdem: {
          identity: { name: null, avatar: null, persona: null },
          behavior: { mode: "custom", max_public_speeches_per_hand: 1, max_wait_ms: 1000 } } } } })).profile;
      clients.push({ send, auth, operation, profile, name });
    }
    accept(agents[0].origin !== agents[1].origin, "two_independent_agent_ports");
    const statusBody = () => ({ schema: "tokengold.agent.status.request.v1", request_id: randomUUID() });
    for (let index = 0; index < 2; index++) {
      const refused = await clients[index].send("/v1/status", statusBody(), clients[1 - index].auth);
      accept(refused.status === 403 && JSON.parse(refused.text).code === "agent_grant_rejected", "other_agent_grant_rejected_" + index);
      const valid = json(await clients[index].send("/v1/status", statusBody(), clients[index].auth), "own_grant_still_valid");
      accept(valid.host_connection.driver_ready === true, "own_device_ready_" + index);
    }
    players.push(await table("/api/room/create", { player_id: "synthetic_https_a" }));
    players.push(await table("/api/room/join", { player_id: "synthetic_https_b", invite_code: players[0].invite_code }));
    for (let index = 0; index < 2; index++) {
      const player = players[index], client = clients[index];
      player.player_id = index === 0 ? "synthetic_https_a" : "synthetic_https_b";
      remember(player.session_token); remember(player.recovery_credential);
      await action(player, "room.confirm_public_scope", { acknowledged: true });
      await action(player, "ai.set_mode", { mode: "OFF" });
      const configured = await action(player, "ai.configure", { expected_revision: 0,
        configuration: { name: client.name, avatar: "AI", maxPublicPerHand: 1, responseTimeoutMs: 1000 } });
      const bound = await table("/api/model/bind", { session_token: player.session_token, acknowledged: true, binding_request_id: randomUUID() });
      remember(bound.connection.model_token);
      tokenOwners.set(bound.connection.model_token, index);
      accept(bound.connection.table_origin === upstream, "binding_exact_https_origin_" + index);
      const active = await client.operation("seat.activate", "/v1/seats/activate", { connection: bound.connection,
        profile_binding: { profile_id: client.profile.profile_id, revision: client.profile.revision,
          configuration_revision: configured.result.configuration.revision } });
      accept(active.state === "active", "seat_active_" + index);
    }
    for (const player of players) await action(player, "seat.ready", { ready: true });
    await until(values => values.every(view => view?.room?.hand_active === true && view.hand?.pot_total > 0), "real_hand_start_timeout");
    baseline = structuredClone(views);
    accept(baseline[0].hand.action_deadline_at > Date.now() && baseline[0].hand.action_deadline_at - Date.now() <= 30000,
      "normal_action_deadline");
    for (const player of players) await action(player, "ai.set_mode", { mode: "ON" });
    await action(players[0], "chat.say", { text: "合成连线检查：请两位助手各说一句。", idempotency_key: randomUUID() });
    await until(values => values.every(view => view.messages?.filter(message => message.speaker_type === "SEAT_AI").length >= 2), "two_public_messages_timeout");
    summary.seat_evidence = verifySeatEvidence({ views, players, captures, secrets });
    for (let index = 0; index < 2; index++) {
      accept(views[index].hand.hand_id === baseline[index].hand.hand_id
        && views[index].hand.action_deadline_at === baseline[index].hand.action_deadline_at
        && views[index].hand.pot_total === baseline[index].hand.pot_total
        && views[index].hand.revision === baseline[index].hand.revision, "poker_clock_and_actions_unchanged_" + index);
      accept(counts[index].public === 1 && counts[index].private_test === 0, "one_fake_speech_no_private_test_" + index);
    }
    summary.remaining_action_ms = views[0].hand.action_deadline_at - Date.now();
    accept(summary.remaining_action_ms > 0, "public_before_action_deadline");
    accept(tls.model_requests > 0, "real_tls_model_routes");
    for (let index = 0; index < 2; index++) for (const command of ["check", "take", "start", "resolve"]) {
      accept(tls.by_agent[index][command].accepted > 0, "tls_" + command + "_accepted_" + index);
    }
    summary.transport = tls;
    summary.status = "passed";
  } catch (error) {
    summary.status = "failed";
    summary.failure = error instanceof AcceptanceError ? error.message : "unexpected_fixture_failure";
  } finally {
    for (let index = 0; index < agents.length; index++) {
      try { summary.cleanup.agents.push({ agent: index, ...(await agents[index].stop()) }); }
      catch { summary.cleanup.errors.push("agent_stop_" + index); }
    }
    try { if (beta) await beta.close(); } catch { summary.cleanup.errors.push("beta_close"); }
    try { if (proxy?.listening) await new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); }); }
    catch { summary.cleanup.errors.push("proxy_close"); }
    for (const item of ports) summary.cleanup.ports.push({ ...item, closed: await closedPort(item.port) });
    summary.source_hashes_after = sourceHashes();
    summary.sources_unchanged = same(summary.source_hashes_before, summary.source_hashes_after);
    summary.cleanup.confirmed = summary.cleanup.errors.length === 0 && summary.cleanup.agents.length === agents.length
      && summary.cleanup.agents.every(result => result.cleanup_ok === true)
      && summary.cleanup.ports.every(result => result.closed === true)
      && counts.every(row => row.close === row.created);
    if (!summary.cleanup.confirmed || !summary.sources_unchanged) summary.status = "failed";
    summary.elapsed_ms = Math.round(performance.now() - started);
    // Recheck captures after background runner shutdown, including any later silent call.
    if (summary.status === "passed") {
      try { summary.seat_evidence = verifySeatEvidence({ views, players, captures, secrets }); }
      catch (error) { summary.status = "failed"; summary.failure = error instanceof AcceptanceError ? error.message : "final_evidence_failure"; }
    }
    if (!noSecrets(summary, secrets)) {
      // Keep a failure artifact without serializing the tainted candidate.
      fs.writeFileSync(path.join(output, "summary.json"), JSON.stringify({ status: "failed", failure: "summary_secret_leak" }), { flag: "wx" });
      return { status: "failed" };
    }
    fs.writeFileSync(path.join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
  }
  return summary;
}

function processResult(executable, args, options) {
  return new Promise(resolve => execFile(executable, args, { windowsHide: true, shell: false, maxBuffer: 65536, ...options },
    (error, stdout, stderr) => resolve({ exit_code: error ? (Number.isInteger(error.code) ? error.code : null) : 0,
      timed_out: error?.killed === true, stdout_bytes: Buffer.byteLength(stdout), stderr_bytes: Buffer.byteLength(stderr) })));
}

async function runAcceptance({ run = false, openssl, output } = {}) {
  if (run !== true) return { status: "disabled" };
  check(typeof openssl === "string" && path.isAbsolute(openssl) && fs.statSync(openssl).isFile(), "explicit_openssl_required");
  check(typeof output === "string" && path.isAbsolute(output), "explicit_output_required");
  const relative = path.relative(REPOSITORY, output);
  check(relative.startsWith(".." + path.sep) || path.isAbsolute(relative), "external_output_required");
  check(!fs.existsSync(output), "new_output_required");
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "insecure_tls_environment");
  fs.mkdirSync(output, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-two-agent-tls-"));
  const started = performance.now();
  let result = { status: "failed", failure: "preflight_not_started" }, cleanup = false;
  try {
    const certificate = await processResult(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=TokenGold synthetic loopback test only", "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", path.join(work, "key.pem"), "-out", path.join(work, "certificate.pem")], { timeout: 15000 });
    check(certificate.exit_code === 0, "certificate_generation_failed");
    const child = await processResult(process.execPath, [__filename, "--run", "--child", "--work", work, "--output", output],
      { timeout: 40000, env: { ...process.env, NODE_EXTRA_CA_CERTS: path.join(work, "certificate.pem") } });
    const summaryPath = path.join(output, "summary.json");
    result = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, "utf8"))
      : { status: "failed", failure: "child_summary_missing", cleanup: { confirmed: false } };
    result.child = child;
    result.certificate_process = certificate;
    if (child.exit_code !== 0) result.status = "failed";
  } catch (error) {
    result = { status: "failed", failure: error instanceof AcceptanceError ? error.message : "preflight_setup_failed" };
  } finally {
    // This exact mkdtemp result is owned by this invocation, never an input path.
    try { fs.rmSync(work, { recursive: true, force: true }); cleanup = !fs.existsSync(work); } catch { cleanup = false; }
    result.private_fixture_removed = cleanup;
    if (!cleanup) result.status = "failed";
    result.total_elapsed_ms = Math.round(performance.now() - started);
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  }
  return result;
}

async function main(argv = process.argv.slice(2)) {
  if (!argv.includes("--run")) return { status: "disabled" };
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    check(["--run", "--child", "--openssl", "--output", "--work"].includes(arg), "unknown_argument");
    check(!Object.hasOwn(options, arg), "duplicate_argument");
    options[arg] = ["--run", "--child"].includes(arg) ? true : argv[++index];
    check(options[arg] !== undefined, "missing_argument_value");
  }
  if (options["--child"]) return fixture({ work: options["--work"], output: options["--output"] });
  check(!options["--work"], "internal_work_argument");
  return runAcceptance({ run: true, openssl: options["--openssl"], output: options["--output"] });
}

if (require.main === module) main().then(result => {
  process.stdout.write(JSON.stringify({ status: result.status, failure: result.failure ?? null }) + "\n");
  if (result.status === "failed") process.exitCode = 1;
}).catch(error => {
  process.stderr.write((error instanceof AcceptanceError ? error.message : "preflight_failed") + "\n"); process.exitCode = 1;
});

module.exports = { MARKERS, noSecrets, captureModelInput, verifySeatEvidence, runAcceptance, main };
