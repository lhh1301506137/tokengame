'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createApiGameDriver, MAX_RESPONSE_BYTES } = require('../src/host/api-game-driver.cjs');
const { desktopGamePrompt } = require('../src/host/desktop-table-prompt.cjs');
const { createSeatBudget } = require('../src/agent/seat-budget.cjs');
const { standardDeck } = require('../src/game/playing-cards.cjs');
const { ZhajinhuaHand } = require('../src/game/zhajinhua.cjs');

const ENDPOINT = 'https://api.example.test/v1/chat/completions';
const MODEL = 'test-model-1';
const API_KEY = 'tok-synth-key-99';
const DECK = standardDeck();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(payload, { status = 200, headers = { 'content-type': 'application/json' }, redirected = false } = {}) {
  const response = new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status, headers });
  if (redirected) Object.defineProperty(response, 'redirected', { value: true });
  return response;
}

function completion(content, { finishReason = 'stop', role = 'assistant', extraMessage = {} } = {}) {
  return {
    id: 'cmpl-test',
    choices: [
      {
        index: 0,
        finish_reason: finishReason,
        message: { role, content, ...extraMessage },
      },
    ],
  };
}

function speech(id, text, { handIndex = 1, seatId = 'seat-peer', playerId = 'player-peer' } = {}) {
  return {
    type: 'PLAYER_PUBLIC_SPEECH',
    event_id: id,
    payload: {
      text,
      hand_index: handIndex,
      scope: 'TABLE_PUBLIC',
      speaker_type: 'PLAYER',
      seat_id: seatId,
      player_id: playerId,
    },
  };
}

function holdemContext({
  handIndex = 1,
  handId = 'hand-api-1',
  revision = 2,
  street = 'preflop',
  board = [],
  potTotal = 30,
  currentBet = 20,
  peerBet = 20,
  sourceType = 'SEAT_ACTION_WINDOW_OPENED',
  sourceEventId = 'ev-1',
  questionEventId = undefined,
  configRevision = 1,
  timeline = [],
  status = 'active',
} = {}) {
  return {
    schema: 'tokengame.seat-ai-context.v1',
    seat_id: 'seat-owner',
    player_id: 'player-owner',
    source_event: {
      hand_index: handIndex,
      source_event_type: sourceType,
      source_event_id: sourceEventId,
      ...(questionEventId !== undefined && { question_event_id: questionEventId }),
      ai_configuration: { revision: configRevision },
    },
    room: {
      hand_index: handIndex,
      hand_active: status === 'active',
      room: { game_id: 'holdem', room_id: 'secret-room-id', room_binding_id: 'secret-room-binding' },
      seats: [
        { seat_id: 'seat-owner', seat_index: 0, player_id: 'player-owner', connected: true, state: 'ACTIVE' },
        { seat_id: 'seat-peer', seat_index: 1, player_id: 'player-peer', connected: true, state: 'ACTIVE' },
      ],
    },
    hand: {
      contract: 'tokengame.holdem-hand.v1',
      game_id: 'holdem',
      hand_id: handId,
      revision,
      status,
      street,
      pot_total: potTotal,
      current_bet: currentBet,
      board: [...board],
      dealer_player_id: 'player-owner',
      actor_player_id: 'player-owner',
      seats: [
        {
          id: 'player-owner',
          seat_id: 'seat-owner',
          seat_index: 0,
          table_seat: 1,
          stack: 190,
          round_commitment: 10,
          status: 'active',
          hole_cards: [DECK[0], DECK[1]],
        },
        {
          id: 'player-peer',
          seat_id: 'seat-peer',
          seat_index: 1,
          table_seat: 2,
          stack: 180,
          round_commitment: peerBet,
          status: 'active',
          hole_cards: null,
        },
      ],
    },
    recent_table_events: [{ type: 'player_action', street: 'preflop', seat: 2, action: 'bet', paid: 20, to: 20 }],
    timeline,
  };
}

test('connect 仅做本地校验不联网，返回精确 runtime 与 hostKind，拒绝非法配置且不泄露凭据', async () => {
  let fetchCalls = 0;
  const driver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    { fetchImpl: async () => { fetchCalls += 1; return jsonResponse(completion('你好')); } },
  );
  assert.equal(driver.hostKind, 'api');
  assert.equal(driver.gameSession, undefined);
  assert.equal(driver.testGameSession, undefined);
  assert.equal(driver.status().state, 'idle');

  await driver.connect();
  assert.equal(fetchCalls, 0);
  assert.deepEqual(driver.status(), {
    state: 'ready',
    runtime: {
      host: 'api',
      model: MODEL,
      model_provider: 'chat_completions',
      reasoning_effort: 'unknown',
      source: 'local_api',
    },
  });
  assert.deepEqual(await driver.close(), { cleanup_ok: true });

  const encodedKeyPath = '%74' + API_KEY.slice(1);
  const invalidConfigs = [
    { endpoint: 'http://api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'HTTPS://api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https:api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https:/api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https:///api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://api.example.test\\v1\\chat', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://user:pass@api.example.test/v1/chat/completions', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://api.example.test/v1/chat/completions?foo=1', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://api.example.test/v1/chat/completions?', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://api.example.test/v1/chat/completions#frag', model: MODEL, apiKey: API_KEY },
    { endpoint: 'https://api.example.test', model: MODEL, apiKey: API_KEY },
    { endpoint: `https://api.example.test/${API_KEY}/chat`, model: MODEL, apiKey: API_KEY },
    { endpoint: `https://api.example.test/${encodedKeyPath}/chat`, model: MODEL, apiKey: API_KEY },
    { endpoint: ENDPOINT, model: API_KEY, apiKey: API_KEY },
    { endpoint: ENDPOINT, model: 'sk-leaked-model', apiKey: API_KEY },
    { endpoint: ENDPOINT, model: 'bad model', apiKey: API_KEY },
    { endpoint: ENDPOINT, model: MODEL, apiKey: '' },
    { endpoint: ENDPOINT, model: MODEL, apiKey: 'Bearer tok-key' },
    { endpoint: ENDPOINT, model: MODEL, apiKey: 'tok\nkey' },
  ];
  for (const bad of invalidConfigs) {
    const d = createApiGameDriver(bad, { fetchImpl: async () => { fetchCalls += 1; return jsonResponse({}); } });
    await assert.rejects(() => d.connect(), err => {
      assert.equal(err.code, 'driver_configuration_invalid');
      assert.equal(err.message.includes(API_KEY), false);
      assert.equal(err.message.includes('api.example.test'), false);
      return true;
    });
  }
  assert.equal(fetchCalls, 0);
});

test('testAiResponse 仅主动私测并原样返回自然中文，校验请求头与拒绝异常/密钥回显', async () => {
  const seen = [];
  let reply = '  已连通，这桌我随时帮你盯牌。  ';
  const driver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: async (url, init) => {
        seen.push({ url, init });
        return jsonResponse(completion(reply));
      },
    },
  );
  await driver.connect();

  const res = await driver.testAiResponse();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, ENDPOINT);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.redirect, 'error');
  assert.equal(seen[0].init.headers.authorization, `Bearer ${API_KEY}`);
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, MODEL);
  assert.equal(body.stream, false);
  assert.equal(body.tools, undefined);
  assert.equal(res.status, 'completed');
  assert.equal(res.visibility, 'private');
  assert.equal(res.text, reply);
  assert.match(res.test_id, UUID_RE);
  assert.equal(Number.isSafeInteger(res.response_elapsed_ms) && res.response_elapsed_ms >= 0, true);
  assert.deepEqual(Object.keys(res.runtime).sort(), ['host', 'model', 'model_provider', 'reasoning_effort', 'source']);

  for (const leaked of [`你好，你的密钥是 ${API_KEY}`, `已连到 ${ENDPOINT}`, '已连到 https://api.example.test']) {
    reply = leaked;
    await assert.rejects(() => driver.testAiResponse(), err => {
      assert.equal(err.code, 'driver_invalid_output');
      assert.equal(err.message.includes(API_KEY), false);
      assert.equal(err.message.includes(ENDPOINT), false);
      return true;
    });
  }
  await driver.close();
});

test('evaluate 只发送白名单提示词、严格解析 JSON、拒密钥回显，并与纯闲聊去重及预算协同', async () => {
  const sentBodies = [];
  let nextOutput = JSON.stringify({ kind: 'silent' });
  const driver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init.body));
        return jsonResponse(completion(nextOutput));
      },
    },
  );
  await driver.connect();
  const budget = createSeatBudget({ origin: 'http://127.0.0.1:7802', requireBinding: true });
  const aiProfile = { companion: { style: 'calm', insight: 'off' } };

  const firstChat = holdemContext({
    sourceType: 'PLAYER_PUBLIC_SPEECH',
    sourceEventId: 'ev-chat-1',
    timeline: [speech('ev-chat-1', '绝不发送的原始闲聊XYZ')],
  });
  assert.equal(driver.canEvaluate(firstChat), true);
  assert.equal(driver.canEvaluate(firstChat), true);
  assert.equal(budget.reserve(firstChat, true), true);

  const firstRes = await driver.evaluate({ modelContext: firstChat, aiProfile, gameSnapshot: { forbidden: 'SNAPSHOT' } });
  assert.deepEqual(firstRes.output, { kind: 'silent' });
  budget.confirm('silent');
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].messages[0].content, desktopGamePrompt(firstChat, aiProfile.companion));
  for (const forbidden of ['SNAPSHOT', '绝不发送的原始闲聊XYZ', 'secret-room-id', 'secret-room-binding', 'seat-owner', 'player-owner', API_KEY]) {
    assert.equal(sentBodies[0].messages[0].content.includes(forbidden), false);
  }

  const repeatChat = holdemContext({
    sourceType: 'PLAYER_PUBLIC_SPEECH',
    sourceEventId: 'ev-chat-2',
    timeline: [speech('ev-chat-1', '绝不发送的原始闲聊XYZ'), speech('ev-chat-2', '再来一句闲聊')],
  });
  assert.equal(driver.canEvaluate(repeatChat), false);
  assert.equal(budget.reserve(repeatChat, false), false);
  assert.equal(budget.snapshot().calls, 1);
  assert.equal(budget.snapshot().skipped_mode, 1);

  const raised = holdemContext({
    revision: 3,
    potTotal: 70,
    currentBet: 60,
    peerBet: 60,
    sourceType: 'PLAYER_PUBLIC_SPEECH',
    sourceEventId: 'ev-chat-3',
    timeline: [speech('ev-chat-3', '我加注了')],
  });
  nextOutput = JSON.stringify({ kind: 'public_speech', text: '这手加注很凶。' });
  assert.equal(driver.canEvaluate(raised), true);
  assert.equal(budget.reserve(raised, true), true);
  const secondRes = await driver.evaluate({ modelContext: raised });
  assert.deepEqual(secondRes.output, { kind: 'public_speech', text: '这手加注很凶。' });
  budget.confirm('published');
  assert.equal(sentBodies.length, 2);

  const escapedKeyJson = JSON.stringify({ kind: 'public_speech', text: '看：' + API_KEY }).replace('tok', '\\u0074ok');
  const escapedEndpointJson = JSON.stringify({ kind: 'public_speech', text: '地址：' + ENDPOINT }).replaceAll('/', '\\/');
  const invalidOutputs = [
    '```json\n' + JSON.stringify({ kind: 'silent' }) + '\n```',
    JSON.stringify({ kind: 'public_speech', text: '稳', extra: 1 }),
    JSON.stringify({ kind: 'public_speech', text: '看：' + API_KEY }),
    escapedKeyJson,
    JSON.stringify({ kind: 'public_speech', text: '地址：' + ENDPOINT }),
    escapedEndpointJson,
  ];
  for (const badText of invalidOutputs) {
    nextOutput = badText;
    await assert.rejects(() => driver.evaluate({ modelContext: holdemContext({ revision: 4, potTotal: 90 }) }), { code: 'driver_invalid_output' });
  }

  const finished = holdemContext({ status: 'complete' });
  assert.equal(driver.canEvaluate(finished), false);
  const beforeCalls = sentBodies.length;
  const silentRes = await driver.evaluate({ modelContext: finished });
  assert.deepEqual(silentRes.output, { kind: 'silent' });
  assert.equal(sentBodies.length, beforeCalls);

  const engine = new ZhajinhuaHand({
    id: 'zjh-1',
    tableId: 'zjh-room',
    seats: [{ id: 'player-peer', stack: 80 }, { id: 'player-owner', stack: 80 }],
  });
  const wrapZjh = (sourceType, sourceEventId, timeline = []) => {
    const hand = engine.publicProjection('player-owner');
    hand.seats[0].seat_id = 'seat-peer';
    hand.seats[0].table_seat = 1;
    hand.seats[1].seat_id = 'seat-owner';
    hand.seats[1].table_seat = 2;
    return {
      schema: 'tokengame.seat-ai-context.v1',
      seat_id: 'seat-owner',
      player_id: 'player-owner',
      source_event: { hand_index: 1, source_event_type: sourceType, source_event_id: sourceEventId },
      room: {
        hand_index: 1,
        hand_active: true,
        room: { game_id: 'zhajinhua', room_id: 'zjh-room', room_binding_id: 'zjh-bind' },
        seats: [
          { seat_id: 'seat-peer', seat_index: 0, player_id: 'player-peer', connected: true, state: 'ACTIVE' },
          { seat_id: 'seat-owner', seat_index: 1, player_id: 'player-owner', connected: true, state: 'ACTIVE' },
        ],
      },
      hand,
      recent_table_events: [],
      timeline,
    };
  };
  nextOutput = JSON.stringify({ kind: 'silent' });
  await driver.evaluate({ modelContext: wrapZjh('SEAT_ACTION_WINDOW_OPENED', 'zjh-1') });
  assert.equal(driver.canEvaluate(wrapZjh('PLAYER_PUBLIC_SPEECH', 'zjh-c1', [speech('zjh-c1', '先闷')])), false);
  if (engine.publicProjection('player-owner').actor_player_id !== 'player-owner') {
    engine.act({ playerId: 'player-peer', type: 'call' });
  }
  engine.act({ playerId: 'player-owner', type: 'look' });
  assert.equal(driver.canEvaluate(wrapZjh('PLAYER_PUBLIC_SPEECH', 'zjh-c2', [speech('zjh-c2', '看了吗')])), true);
  await driver.close();
});

test('拒绝非200、重定向、截断、工具调用、流式与过大响应，且只发单次不重试', async () => {
  const cases = [
    { name: 'non-200', make: () => jsonResponse({ error: { message: `bad ${API_KEY} at ${ENDPOINT}` } }, { status: 401 }), code: 'driver_host_failed' },
    { name: 'redirected', make: () => jsonResponse(completion('你好'), { status: 200, redirected: true }), code: 'driver_host_failed' },
    { name: 'sse', make: () => jsonResponse('data: {}', { status: 200, headers: { 'content-type': 'text/event-stream' } }), code: 'driver_invalid_output' },
    { name: 'truncated', make: () => jsonResponse(completion('截断', { finishReason: 'length' })), code: 'driver_invalid_output' },
    { name: 'tool_calls', make: () => jsonResponse(completion('工具', { finishReason: 'tool_calls', extraMessage: { tool_calls: [{ id: '1' }] } })), code: 'driver_invalid_output' },
    { name: 'assistant_tool_array', make: () => jsonResponse(completion('工具', { extraMessage: { tool_calls: [{ id: '1' }] } })), code: 'driver_invalid_output' },
    { name: 'empty_content', make: () => jsonResponse(completion('   ')), code: 'driver_invalid_output' },
    { name: 'multiple_choices', make: () => jsonResponse({ id: 'cmpl-2', choices: [completion('一').choices[0], completion('二').choices[0]] }), code: 'driver_invalid_output' },
    { name: 'malformed_json', make: () => jsonResponse('{broken'), code: 'driver_invalid_output' },
    { name: 'content_length_too_large', make: () => jsonResponse('{}', { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }), code: 'driver_response_too_large' },
  ];

  for (const item of cases) {
    let calls = 0;
    const driver = createApiGameDriver(
      { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
      { fetchImpl: async () => { calls += 1; return item.make(); } },
    );
    await driver.connect();
    await assert.rejects(() => driver.testAiResponse(), err => {
      assert.equal(err.code, item.code, item.name);
      assert.equal(err.message.includes(API_KEY), false);
      assert.equal(err.message.includes(ENDPOINT), false);
      return true;
    });
    assert.equal(calls, 1, `${item.name} must not retry`);
    await driver.close();
  }

  let cancelled = false;
  let chunksSent = 0;
  const streamDriver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: async () => new Response(new ReadableStream({
        pull(controller) {
          chunksSent += 1;
          controller.enqueue(new Uint8Array(32 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      }, { highWaterMark: 0 }), { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  );
  await streamDriver.connect();
  await assert.rejects(() => streamDriver.testAiResponse(), { code: 'driver_response_too_large' });
  assert.equal(cancelled, true);
  assert.equal(chunksSent <= 5, true);
  await streamDriver.close();
});

test('读取半截响应时仅在到达截止时间后取消流', async t => {
  // 纯内存响应没有网络句柄，不能依靠其他测试为 unref 的超时器维持事件循环。
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reading;
  const awaitingRest = new Promise(resolve => { reading = resolve; });
  let streamCancelled = false;
  const timeoutDriver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'));
        },
        pull() {
          reading();
        },
        cancel() {
          streamCancelled = true;
        },
      }, { highWaterMark: 0 }), { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  );
  await timeoutDriver.connect();
  try {
    const pending = timeoutDriver.testAiResponse({ timeoutMs: 30 });
    await awaitingRest;
    t.mock.timers.tick(29);
    assert.equal(streamCancelled, false);
    t.mock.timers.tick(1);
    await assert.rejects(pending, { code: 'driver_response_timeout' });
    assert.equal(streamCancelled, true);
  } finally {
    await timeoutDriver.close();
  }
});

test('外部取消与 close 均能中止在途请求', async () => {
  let seenSignal = null;
  let abortEntered;
  const abortFetchEntered = new Promise(resolve => { abortEntered = resolve; });
  const abortDriver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        seenSignal = init.signal;
        abortEntered();
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    },
  );
  await abortDriver.connect();
  const ac = new AbortController();
  const pendingAbort = abortDriver.testAiResponse({ signal: ac.signal });
  await abortFetchEntered;
  ac.abort();
  await assert.rejects(() => pendingAbort, { code: 'driver_cancelled' });
  assert.equal(seenSignal.aborted, true);
  await abortDriver.close();

  let closeSignal = null;
  let closeEntered;
  const closeFetchEntered = new Promise(resolve => { closeEntered = resolve; });
  const closeDriver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: (_url, init) => new Promise(() => {
        closeSignal = init.signal;
        closeEntered();
      }),
    },
  );
  await closeDriver.connect();
  const inflight = closeDriver.evaluate({ modelContext: holdemContext() });
  await closeFetchEntered;
  const closed = await closeDriver.close();
  assert.deepEqual(closed, { cleanup_ok: true });
  assert.equal(closeSignal.aborted, true);
  await assert.rejects(() => inflight, { code: 'driver_cancelled' });
  await assert.rejects(() => closeDriver.testAiResponse(), { code: 'driver_not_connected' });

  let undispatchedCalls = 0;
  const noDispatchDriver = createApiGameDriver(
    { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY },
    {
      fetchImpl: async () => {
        undispatchedCalls += 1;
        return jsonResponse(completion('不应派发'));
      },
    },
  );
  await noDispatchDriver.connect();
  const sameTurnAc = new AbortController();
  const sameTurnPending = noDispatchDriver.testAiResponse({ signal: sameTurnAc.signal });
  sameTurnAc.abort();
  await assert.rejects(() => sameTurnPending, { code: 'driver_cancelled' });
  const sameTurnEval = noDispatchDriver.evaluate({ modelContext: holdemContext() });
  const sameTurnClosed = await noDispatchDriver.close();
  assert.deepEqual(sameTurnClosed, { cleanup_ok: true });
  await assert.rejects(() => sameTurnEval, { code: 'driver_cancelled' });
  assert.equal(undispatchedCalls, 0);
});
