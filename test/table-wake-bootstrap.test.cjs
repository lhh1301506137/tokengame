"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const TABLE_ORIGIN = 'http://127.0.0.1:7802';

const cases = {
  recovery_success: "刷新后明确恢复本席，不重建配置、不下载、不私测",
  recovery_material: "无driver的恢复只确认材料控制，不显示AI就绪",
  recovery_cancel: "拒绝恢复确认零授权零远端请求",
  recovery_approval: "恢复先等待本机批准，批准不等于自动转交",
  recovery_old_agent: "旧Agent无恢复能力，不走新建回退",
  recovery_wrong_binding: "恢复返回不同绑定不交付本机",
  recovery_wrong_origin: "恢复返回其他来源不交付本机",
  recovery_wrong_seat: "旧投影席位不属于当前会话时零恢复请求",
  recovery_no_scope: "未确认公开范围零恢复请求",
  recovery_occupied: "清理未知不允许恢复覆盖槽位",
  recovery_lost: "恢复丢失本机回执不建立本页关联",
  recovery_late_cancel: "取消远端恢复读取后迟到材料不交付",
  recovery_late_seat: "换席后迟到恢复材料不交付",
  recovery_leave_read: "恢复材料读取在途不阻止真人离桌",
  recovery_leave_resume: "恢复转交在途离桌仅领取回执清理，再释放真人席位",
  recovery_double: "恢复双击只发一次转交",
  leave_owned: "离桌先收尾本页AI，再释放服务器席位，双击只离一次",
  leave_stale: "过期就绪显示仍能按本页归属先本机后离桌",
  leave_cleanup_failure: "本机清理失败仍离桌并保留占用告警，不自动断来源",
  leave_unowned: "离桌不能撤销没有本页回执的其他AI槽位",
  leave_remote_failure: "本机已收尾但远端离桌失败保留席位并恢复轮询，不重启AI",
  leave_pending_read: "自动读取悬挂不能阻止真人离桌，迟到读取不能绑定",
  leave_pending_bind: "表端签发悬挂不能阻止真人离桌，迟到材料不能交付本机",
  leave_during_revoke: "显式撤销在途时离桌等待同一次清理，不重复撤销或提前废令牌",
  leave_pending_activation: "激活在途离桌只消费迟到回执收尾，不留下旧AI槽位",
  leave_pending_cancelled: "激活途中取消再离桌不能认领迟到结果或其他席位",
  leave_scope_decline: "已落座拒绝公开确认与普通离桌复用收尾流程",
  auto_success: "已批准新设备自动接入一次并使用默认配置，不需每桌勾选",
  auto_profile: "自动接入读取当前磁盘档案，不采用旧缓存或未保存编辑",
  auto_old_capability: "旧Agent没有自动授权能力时零自动副作用",
  auto_no_approval: "自动接入未批准设备时不读取或签发",
  auto_no_scope: "自动接入未确认房间公开范围时不签发",
  auto_reconfirm: "公开规则待重确认不得自动接入",
  auto_wrong_seat: "旧投影不能给新席自动接入",
  auto_off: "关闭AI时不自动接入且不改为ON",
  auto_occupied: "本机占用或清理未知时不得自动签发",
  auto_failure: "自动读取失败不重复尝试、不退到无档案接入",
  auto_cancel: "取消自动读取后迟到结果不能接入",
  auto_late_seat: "自动读取途中换席迟到不交付",
  auto_unbind: "自动接入后撤销不被普通刷新重新绑定",
  rejected: "实验模块悬挂或失败不阻断已有席位恢复和真人命令",
  late_success: "实验模块迟到成功只接入已恢复的当前会话，不重复恢复或自动开启",
  left_before_load: "恢复后离桌再收到模块成功不能恢复旧通知会话",
  entered_before_load: "无旧会话时先正常入桌，迟到模块绑定当前会话",
  off_pending: "模块迟到初始化必须继承尚未完成的AI OFF屏障",
  overlap_first_finishes: "交叠授权操作中先发操作先完成也不能提前解除屏障",
  overlap_last_finishes: "交叠授权操作中后发操作先完成也不能提前解除屏障",
  old_session_ticket: "旧会话授权回调不能解除迟到模块的新会话屏障",
  fixed_target_render: "固定发送器目标隐藏并禁用UUID输入，只显示无秘密说明",
  remote_connector_render: "远程连接器未接入也隐藏UUID输入，并明确等待状态",
  workspace_navigation: "切换配置工作面不离席重绑、不改通知授权且继续原轮询",
  device_connection_render: "设备四步与本席独立渲染，私测正文只在设置且取消清除",
  studio_async_edits: "本机保存使用点击时内容，迟到成功与冲突不覆盖等待期间新编辑",
  studio_revoke_order: "先等待本机收尾再撤服务器，本机失败仍撤服务器权限",
  binding_revoke_cancel: "撤销在途停止等待不能提前解锁，完成后设备控件恢复",
  binding_revoke_remote_failure: "远端撤销失败后忙碌结束但保留撤销能力，不假装成功",
  binding_device_auto_busy: "设备操作完成时自动接入仍忙碌，不提前解锁设备按钮",
  studio_bind_profile: "页面先取得本席配置肯定回执再bind与activate，编辑区人格不参与",
  studio_bind_conflict: "页面配置冲突不绑定连接或采用档案",
  agent_seat_without_receipt: "没有本页激活回执，Agent状态不能创建当前桌面的就绪或采用关联",
  agent_seat_changed: "同页同grant离A进B后不显示A的采用版，B本席撤销不能清理A槽位",
  agent_seat_instance_changed: "Agent实例变化后旧本页本席关联失效",
  agent_seat_late_changed: "激活期间换席，迟到成功不能关联新席位",
  agent_seat_late_cancelled: "激活期间取消，迟到成功不能重建本席关联",
  agent_seat_legacy_bound: "无档案旧路径经本页肯定激活后仍可私测和撤销",
  studio_stale_check_revoke: "真实stale快照隐藏采用版但保留关联，check原版后仍先本机撤销",
  studio_stale_direct_revoke: "真实stale期间可直接撤销已知本席，仍先本机收尾再撤token",
  ordinary_no_device: "普通接入无设备就绪时零远端绑定零下载",
  ordinary_no_approval: "普通接入未批准来源时零远端绑定零下载",
  ordinary_no_scope: "普通接入未确认公开范围时零远端绑定零下载",
  ordinary_no_consent: "普通接入未勾选本人同意时零远端绑定零下载",
  ordinary_success: "普通接入成功零下载且不把设备私测设为前置",
  ordinary_help_connected: "UX-LIVE-001：正常手动接入优先显示当前连接，撤销后仍禁止自动重试",
  ordinary_help_disconnect_click: "UX-LIVE-001：真实掉线与恢复点击立即更新接入帮助，不等待轮询渲染",
  ordinary_help_host_only: "UX-LIVE-001：只有host_seen和本机活动槽位，没有本页回执不显示接入成功",
  ordinary_help_unapproved: "UX-LIVE-001：来源未批准不沿用接入成功帮助",
  ordinary_help_stale: "UX-LIVE-001：已过期检查不沿用接入成功帮助",
  ordinary_help_disconnected: "UX-LIVE-001：牌桌断线不沿用接入成功帮助",
  ordinary_help_agent_disconnected: "UX-LIVE-001：本机连接已断开不沿用接入成功帮助",
  ordinary_help_unknown: "UX-LIVE-001：本机接入未知不显示接入成功帮助",
  ordinary_help_cleanup: "UX-LIVE-001：本机清理未确认不显示接入成功帮助",
  ordinary_help_unbound: "UX-LIVE-001：远端绑定已撤销而本机残留不显示接入成功帮助",
  ordinary_help_material: "UX-LIVE-001：只有本席材料通过不显示接入成功帮助",
  ordinary_help_busy: "UX-LIVE-001：检查仍在进行不沿用接入成功帮助",
  ordinary_disk_profile: "普通接入读取磁盘档案，无需先打开工作室",
  ordinary_stale_profile: "普通接入读取最新磁盘版，不采用旧页面缓存或未保存编辑",
  ordinary_profile_unavailable: "普通接入遇档案读取失败，零配置零绑定不降级",
  ordinary_cancel_read: "普通接入取消档案读取，迟到结果不配置或绑定",
  ordinary_changed_read: "普通接入读取期间换席，迟到结果不交付新席",
  ordinary_failure: "普通激活失败零下载且保留可撤销的表端绑定",
  ordinary_manual: "明确高级下载不调用Agent也不配置工作室档案",
  ordinary_manual_occupied: "高级下载遇本机占用或清理未知也不得重新签发",
  ordinary_unknown: "绑定回执未知且投影仍未绑定时可撤销但不可重复签发",
  ordinary_local_cleanup_unknown: "激活回执丢失后仅远端撤权不开放下载，肯定本机断开才解除围栏",
  ordinary_double: "普通接入双击只签发一次绑定",
  ordinary_late_seat: "普通接入换席迟到不交付Agent不下载",
};

if (process.argv[2] === "--wake-bootstrap-worker") {
  let deadline;
  Promise.race([probe(process.argv[3]), new Promise((_, reject) => {
    deadline = setTimeout(() => reject(new Error(`bootstrap_scenario_did_not_complete: ${process.argv[3]}`)), 2_000);
  })]).then((result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }).catch((error) => {
    process.stderr.write(`${error.stack}\n`);
    process.exitCode = 1;
  }).finally(() => clearTimeout(deadline));
} else {
  const test = require("node:test");
  for (const [scenario, name] of Object.entries(cases)) {
    test(name, { timeout: 5_000 }, () => {
      // 自定义动态 import 的 VM 钩子需要显式开启。独立子进程不改变全套测试启动参数。
      const result = spawnSync(process.execPath,
        ["--experimental-vm-modules", __filename, "--wake-bootstrap-worker", scenario],
        { encoding: "utf8", timeout: 3_000, windowsHide: true });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.signal, null);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.scenario, scenario);
      assert.equal(report.passed, true);
      assert.equal(report.wake_requests, 0);
    });
  }
}

async function probe(scenario) {
  assert.ok(Object.hasOwn(cases, scenario));
  const vm = require("node:vm");
  const { webcrypto } = require("node:crypto");
  const root = path.resolve(__dirname, "..");
  const moduleGate = deferred();
  const moduleEntered = deferred();
  const resumeGate = deferred();
  const pendingView = deferred();
  const actionGates = [];
  const nodes = new Map();
  const requests = [];
  const localPreferences = new Map();
  let blobs = 0, downloads = 0;
  let intervals = 0;
  let stored = scenario === "entered_before_load" ? null : "fixture-resumed-session";
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      value: "", textContent: "", checked: false,
      disabled: id === "modelWakeControls", hidden: id === "table-main", dataset: {},
      listeners: {},
      addEventListener(event, callback) { (this.listeners[event] ??= []).push(callback); }, setAttribute() {}, removeAttribute() {},
      querySelector(selector) { return node(`${id}:${selector}`); },
      classList: { add() {}, remove() {}, toggle() {} },
    });
    return nodes.get(id);
  };
  // Real fetch JSON is created in the page realm; do not inject Node prototypes
  // into the browser's strict plain-data boundary.
  const response = (body) => ({ ok: true, status: 200,
    json: async () => vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(body))})`, context) });
  const context = vm.createContext({
    document: { getElementById: node, documentElement: { dataset: {} },
      createElement: (tag) => { assert.equal(tag, "a"); return { click() { downloads++; } }; } },
    window: { addEventListener() {} },
    sessionStorage: {
      getItem(key) { assert.equal(key, "tokengame.table.session_token"); return stored; },
      setItem(key, value) { assert.equal(key, "tokengame.table.session_token"); stored = value; },
      removeItem(key) { assert.equal(key, "tokengame.table.session_token"); stored = null; },
    },
    localStorage: {
      getItem(key) { return localPreferences.get(key) ?? null; },
      setItem(key, value) { localPreferences.set(key, value); },
      removeItem(key) { localPreferences.delete(key); },
    },
    matchMedia() { return { matches: false, addEventListener() {} }; },
    fetch: async (route, options) => {
      const body = JSON.parse(options.body);
      requests.push({ route, body });
      if (route === "/api/session/resume") return resumeGate.promise;
      if (route === "/api/session/disconnect") return response({ ok: true });
      // 只测原始启动/请求时序，不模拟 DOM 渲染或在浏览器里玩牌。
      if (route === "/api/view") return pendingView.promise;
      if (route === "/api/model/unbind") return response({ ok: true });
      if (route === "/api/model/bind") return response({ ok: true, connection: {
        schema: "tokengame.model-connection.v1", model_token: "m".repeat(43), table_origin: "http://127.0.0.1:7802",
      } });
      if (route === "/api/action") {
        if (body.command === "ai.configure") {
          if (scenario === "studio_bind_conflict") return response({ ok: false, code: "seat_ai_configuration_conflict" });
          return response({ ok: true, result: { seat_id: "seat-old", configuration: {
            revision: body.params.expected_revision + 1, name: body.params.configuration.name,
            avatar: body.params.configuration.avatar, max_public_per_hand: 2,
            response_timeout_ms: body.params.configuration.responseTimeoutMs,
          } } });
        }
        if (body.command === "ai.set_mode") {
          const gate = deferred(); actionGates.push(gate); return gate.promise;
        }
        return response({ ok: true });
      }
      throw new Error(`unexpected_bootstrap_request: ${route}`);
    },
    Blob: class { constructor() { blobs++; } }, URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
    AbortController, AbortSignal, crypto: webcrypto, Intl, console, setTimeout, clearTimeout,
    setInterval() { intervals += 1; return intervals; }, clearInterval() {},
  });
  const sourcePath = path.join(root, "web/table/table.js");
  const script = new vm.Script(fs.readFileSync(sourcePath, "utf8"), {
    filename: sourcePath,
    importModuleDynamically: async (specifier) => {
      if (specifier === "/ai-studio.mjs") {
        const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, "web/table/ai-studio.mjs"), "utf8"), { context });
        await module.link(() => { throw new Error("unexpected_nested_import"); });
        await module.evaluate();
        return module;
      }
      assert.equal(specifier, "/wake-controls.mjs");
      moduleEntered.resolve();
      await moduleGate.promise;
      const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, "web/table/wake-controls.mjs"), "utf8"), { context });
      await module.link(() => { throw new Error("unexpected_nested_import"); });
      await module.evaluate();
      return module;
    },
  });
  const done = script.runInContext(context);
  const run = (code) => vm.runInContext(code, context);
  const resumeCount = () => requests.filter((request) => request.route === "/api/session/resume").length;
  try {
    await moduleEntered.promise;
    await tick();
    assert.equal(node("modelWakeControls").disabled, true);
    if (scenario === "entered_before_load") {
      assert.equal(resumeCount(), 0);
      run("enterTable({ session_token: 'fixture-new-session', connection_id: 'new-connection', seat_id: 'seat-new' })");
    } else {
      assert.equal(resumeCount(), 1, "可选模块还未返回时就必须发出已有会话恢复请求");
      resumeGate.resolve(response({ ok: true, connection_id: "fixture-connection", seat_id: "seat-old" }));
      await tick();
    }
    assert.equal(node("entry-view").hidden, true);
    assert.equal(node("table-main").hidden, false);
    assert.equal(requests.filter((request) => request.route === "/api/view").length, 1);
    assert.equal(intervals, 1);
    await run("act('chat.say', { text: '普通真人命令', idempotency_key: 'fixture-chat' })");
    assert.equal(requests.filter((request) => request.route === "/api/action").length, 1);
    assert.equal(requests.at(-1).body.session_token, stored);
    const guarded = [];
    const overlap = scenario.startsWith("overlap_");
    const guardedCase = scenario === "off_pending" || overlap || scenario === "old_session_ticket";
    if (guardedCase) guarded.push(run("act('ai.set_mode', { mode: 'OFF' })"));
    if (scenario === "old_session_ticket") {
      run("returnToEntry(''); enterTable({ session_token: 'fixture-new-session', connection_id: 'new-connection', seat_id: 'seat-new' })");
    }
    // act 的同一个屏障也包裹真人离桌，绑定/解绑按钮共用 pause/resume。
    // 两条独立授权请求重叠时，先后完成顺序不能改变禁用语义。
    if (overlap || scenario === "old_session_ticket") guarded.push(run("act('ai.set_mode', { mode: 'ON' })"));
    if (scenario === "left_before_load") run("returnToEntry('')");
    if (scenario === "rejected") moduleGate.reject(new Error("planned optional module failure"));
    else moduleGate.resolve();
    await tick();
    await done;
    await tick();
    assert.equal(resumeCount(), scenario === "entered_before_load" ? 0 : 1);
    assert.equal(intervals, scenario === "old_session_ticket" ? 2 : 1, "迟到的实验模块不能新增牌桌轮询器");
    if (scenario === "rejected") {
      assert.equal(node("modelWakeControls").dataset.state, "unavailable");
      assert.equal(node("modelWakeControls").disabled, true);
      assert.equal(run("wakeControls"), null);
      await run("act('seat.ready', { ready: true })");
      assert.equal(requests.filter((request) => request.route === "/api/action").length, 2);
    } else {
      assert.ok(run("wakeControls") !== null, "迟到的模块仍应正常初始化");
      assert.equal(run("wakeControls.viewTicket().session"), stored);
      assert.equal(node("modelWakeStart").disabled, true, "未有新权威投影/同意绝不自动开启");
    }
    if (guardedCase) {
      context.bootstrapView = readyView(run("state.seatId"));
      const assertBlocked = () => {
        assert.equal(run("wakeControls.acceptView(wakeControls.viewTicket(), bootstrapView)"), false,
          "尚有授权操作未完成时不能采纳旧ON投影");
        run("wakeControls.setField('threadId', '16b00000-0000-4000-8000-000000000001'); wakeControls.setField('durationSeconds', '1'); wakeControls.setConsent(true)");
        assert.equal(run("wakeControls.snapshot().can_start"), false);
        assert.equal(run("wakeControls.snapshot().ui_state"), "blocked");
      };
      assert.equal(actionGates.length, guarded.length);
      assertBlocked();
      const first = scenario === "overlap_last_finishes" ? 1 : 0;
      actionGates[first].resolve(response({ ok: true }));
      await guarded[first];
      if (guarded.length === 2) {
        assertBlocked();
        const last = first === 0 ? 1 : 0;
        actionGates[last].resolve(response({ ok: true }));
        await guarded[last];
      }
      assert.equal(run("wakeControls.viewTicket().session"), stored);
      assert.equal(run("wakeControls.snapshot().can_start"), false, "操作结束仍先等新投影和新的明确同意");
      assert.equal(run("wakeControls.acceptView(wakeControls.viewTicket(), bootstrapView)"), true,
        "全部操作结束之后不能永远封锁通知表单");
      run("wakeControls.setField('threadId', '16b00000-0000-4000-8000-000000000001'); wakeControls.setField('durationSeconds', '1'); wakeControls.setConsent(true)");
      assert.equal(run("wakeControls.snapshot().can_start"), true);
    }
    if (scenario === "fixed_target_render") {
      context.bootstrapView = readyView(run("state.seatId"), true);
      assert.equal(run("wakeControls.acceptView(wakeControls.viewTicket(), bootstrapView)"), true);
      run("renderModelWake()");
      assert.equal(node("modelWakeTaskField").hidden, true);
      assert.equal(node("modelWakeTaskId").disabled, true);
      assert.equal(node("modelWakeFixedTarget").hidden, false);
      assert.match(node("modelWakeFixedTarget").textContent, /UUID不向页面公开/);
      assert.equal(run("wakeControls.snapshot().target_configured"), true);
    }
    if (scenario === "remote_connector_render") {
      context.bootstrapView = readyView(run("state.seatId"), false, "remote_connector");
      assert.equal(run("wakeControls.acceptView(wakeControls.viewTicket(), bootstrapView)"), true);
      run("renderModelWake()");
      assert.equal(node("modelWakeTaskField").hidden, true);
      assert.equal(node("modelWakeTaskId").disabled, true);
      assert.equal(node("modelWakeTaskId").value, "");
      assert.equal(node("modelWakeFixedTarget").hidden, false);
      assert.match(node("modelWakeFixedTarget").textContent, /等待本机连接器接入/);
      assert.equal(node("modelWakeStart").disabled, true);
      assert.equal(node("modelWakeControls").dataset.state, "awaiting_connector");
    }
    if (scenario === "device_connection_render") {
      const before = requests.length;
      context.agentView = { state: "authorized", busy: false, reachable: true, approved: true,
        seat: "inactive", driverReady: false, aiReady: false, hostState: "connected",
        deviceConnection: true, deviceDriverReady: true, deviceAiReady: true,
        checkedAt: 1000, error: "", approvalUrl: null, canDisconnect: true,
        privateTest: { scope: "device", text: "<img src=x onerror=alert(1)>我准备好了",
          response_elapsed_ms: 12, runtime: { host: "fake", model: "fake", model_provider: "fixture",
            reasoning_effort: "unknown", source: "fixture" } },
        connection_id: "PRIVATE_CONTROL_ID", test_id: "PRIVATE_TEST_ID" };
      run("agentConnection = { snapshot: () => agentView }; renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 4);
      assert.equal(node("agent-progress-label").textContent, "4 / 4");
      assert.equal(node("agent-test-ai").disabled, false);
      assert.match(node("agent-seat-status").textContent, /不计入设备进度.*尚未接入本席/);
      assert.match(node("agent-feedback").textContent, /<img src=x onerror=alert\(1\)>我准备好了/);
      assert.match(node("agent-feedback").textContent, /12 毫秒.*不等于实战验收/);
      const machine = JSON.parse(run("window.render_game_to_text()")).agent_connection;
      assert.equal(machine.device_ai_ready, true);
      assert.equal(machine.ai_ready, false);
      assert.doesNotMatch(JSON.stringify(machine), /PRIVATE_|connection_id|test_id|我准备好了/);
      assert.equal(node("timeline").textContent, "");
      context.agentView = { ...context.agentView, state: "idle", approved: false,
        reachable: false, deviceDriverReady: false, deviceAiReady: false, privateTest: null };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 0);
      assert.equal(node("agent-test-ai").disabled, true);
      assert.doesNotMatch(node("agent-feedback").textContent, /我准备好了/);
      context.agentView = { ...context.agentView, state: "authorized", approved: true, reachable: true,
        seat: "active", driverReady: true, aiReady: true, deviceConnection: false, hostState: "unsupported" };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 2, "旧本席就绪不能计入设备向导");
      assert.equal(node("agent-test-ai").disabled, true, "仅状态不能代替本页激活；旧路径另以肯定激活测试覆盖");
      assert.doesNotMatch(node("agent-seat-status").textContent, /本席私测通过/);
      assert.equal(requests.length, before, "渲染不能触发网络或模型");
    }
    if (scenario.startsWith("recovery_")) {
      const sequence = [], gate = deferred(), entered = deferred();
      const readHeld = ['recovery_late_cancel', 'recovery_late_seat', 'recovery_leave_read'].includes(scenario);
      const resumeHeld = ['recovery_leave_resume', 'recovery_double'].includes(scenario);
      const view = readyView('seat-old');
      if (scenario === 'recovery_wrong_seat') view.seats[0].seat_id = 'different-seat';
      if (scenario === 'recovery_no_scope') view.seats[0].public_scope_confirmed = false;
      context.recoveryView = view;
      context.window.location = { origin: TABLE_ORIGIN };
      context.window.confirm = () => { sequence.push('confirm'); return scenario !== 'recovery_cancel'; };
      context.recoveryAuthorize = () => { sequence.push('authorize'); };
      context.recoveryResume = async () => {
        sequence.push('resume');
        if (resumeHeld) { entered.resolve(); await gate.promise; }
        if (scenario === 'recovery_lost') throw new Error('agent_unavailable');
      };
      context.recoveryRevoke = () => { sequence.push('revoke'); };
      const fetchBefore = context.fetch;
      context.fetch = async (route, options) => {
        if (route === '/api/model/recover') {
          sequence.push('recover');
          const body = JSON.parse(options.body);
          assert.deepEqual(body, { session_token: 'fixture-resumed-session', expected_binding_id: 'fixture-binding', acknowledged: true });
          assert.ok(options.signal instanceof AbortSignal);
          if (readHeld) { entered.resolve(); await gate.promise; }
          return response({ ok: true, binding: { binding_id: scenario === 'recovery_wrong_binding' ? 'wrong' : 'fixture-binding' },
            connection: { schema: 'tokengame.model-connection.v1', model_token: 'm'.repeat(43),
              table_origin: scenario === 'recovery_wrong_origin' ? 'http://127.0.0.1:7999' : TABLE_ORIGIN } });
        }
        if (JSON.parse(options.body).command === 'seat.leave') sequence.push('leave');
        return fetchBefore(route, options);
      };
      run(`refresh=async()=>{}; state.view=recoveryView;
        let recoveryStatus={state:'authorized',approved:true,busy:false,canDisconnect:true,seat:'in_use',canRevokeSeat:false,
          deviceDriverReady:false,driverReady:false,autoSeatBinding:true,seatRecovery:true,seatSlotOccupied:false};
        agentConnection={snapshot:()=>recoveryStatus,cancel:()=>{recoveryStatus.approved=false;},
          authorize:async()=>{recoveryAuthorize();},
          resumeSeat:async(connection)=>{recoveryStatus.seatSlotOccupied=true;await recoveryResume();
            recoveryStatus={...recoveryStatus,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:2};return true;},
          revokeSeat:async()=>{recoveryRevoke();recoveryStatus={...recoveryStatus,seat:'inactive',driverReady:false,canRevokeSeat:false,seatSlotOccupied:false};return true;},
          connect:()=>{throw new Error('unexpected_host_prepare');},
          testAiResponse:()=>{throw new Error('unexpected_model_test');}};`);
      if (scenario === 'recovery_approval') run("agentConnection.authorize=async()=>{recoveryAuthorize();recoveryStatus.approved=false;recoveryStatus.state='approval_required';}");
      if (scenario === 'recovery_old_agent') run('recoveryStatus.seatRecovery=false');
      if (scenario === 'recovery_occupied') run('recoveryStatus.seatSlotOccupied=true');
      if (scenario === 'recovery_material') run("agentConnection.resumeSeat=async()=>{await recoveryResume();recoveryStatus={...recoveryStatus,seat:'material_accepted_waiting_driver',canRevokeSeat:true,seatSlotOccupied:true,seatProfileRevision:2};return true;}");
      run('renderModelConnection(state.view)');
      if (['recovery_wrong_seat', 'recovery_no_scope'].includes(scenario)) assert.equal(node('model-recover-seat').hidden, true);
      else assert.equal(node('model-recover-seat').hidden, false);
      const recovering = run('recoverModelSeat()');
      if (readHeld || resumeHeld) {
        await entered.promise;
        assert.equal(node('agent-connect').disabled, true);
        assert.equal(node('agent-cancel').hidden, false);
      }
      if (scenario === 'recovery_double') await run('recoverModelSeat()');
      if (scenario === 'recovery_late_cancel') node('agent-cancel').listeners.click[0]();
      if (scenario === 'recovery_late_seat') run("state.seatId='new-seat'");
      let leaving;
      if (scenario.startsWith('recovery_leave_')) {
        leaving = node('leave-btn').listeners.click[0]();
        if (scenario === 'recovery_leave_read') {
          await leaving;
          assert.equal(run('state.sessionToken'), null);
        } else {
          await tick();
          assert.equal(sequence.includes('leave'), false, 'local transfer must settle before invalidating table token');
        }
      }
      gate.resolve(); await recovering; await leaving;
      if (['recovery_success', 'recovery_double', 'recovery_material'].includes(scenario)) {
        assert.deepEqual(sequence, ['confirm', 'authorize', 'recover', 'resume']);
        assert.equal(run('agentUiView().driverReady'), scenario !== 'recovery_material');
        assert.equal(run('agentSeatBinding.profileRevision'), 2);
        assert.match(node('model-connection-feedback').textContent, scenario === 'recovery_material' ? /材料控制已恢复.*不能视为 AI 已就绪/ : /控制已恢复.*没有重新测试/);
        assert.equal(node('model-recover-seat').hidden, true);
      } else {
        assert.equal(run('agentSeatBinding'), null);
        assert.equal(run('agentUiView().driverReady'), false);
      }
      if (scenario === 'recovery_cancel') assert.deepEqual(sequence, ['confirm']);
      if (['recovery_wrong_seat', 'recovery_no_scope', 'recovery_occupied'].includes(scenario)) assert.deepEqual(sequence, []);
      if (['recovery_approval', 'recovery_old_agent'].includes(scenario)) assert.deepEqual(sequence, ['confirm', 'authorize']);
      if (['recovery_wrong_binding', 'recovery_wrong_origin', 'recovery_late_cancel', 'recovery_late_seat'].includes(scenario)) {
        assert.deepEqual(sequence, ['confirm', 'authorize', 'recover']);
      }
      if (scenario === 'recovery_lost') {
        assert.equal(node('model-recover-seat').disabled, true);
        assert.match(node('model-connection-feedback').textContent, /没有确认成功.*未重建/);
      }
      if (scenario === 'recovery_leave_resume') assert.deepEqual(sequence.filter(s => s !== 'confirm'), ['authorize','recover','resume','revoke','leave']);
      if (scenario === 'recovery_leave_read') assert.deepEqual(sequence.filter(s => s !== 'confirm'), ['authorize','recover','leave']);
      assert.equal(run('modelBindingBusy'), false);
      assert.equal(node('agent-connect').disabled, false, '恢复各终态立即恢复设备连接按钮');
      assert.equal(node('agent-check').disabled, false, '恢复各终态不等后台刷新才可检查');
      assert.equal(run('modelActivationPending'), false);
      assert.equal(run('modelBindingCompletion'), null);
      assert.equal(downloads, 0);
      assert.equal(blobs, 0);
      assert.equal(requests.filter(r => r.route === '/api/model/bind' || r.body?.command === 'ai.configure').length, 0);
    }
    if (scenario.startsWith("leave_")) {
      const gate = deferred(), entered = deferred(), cleanupGate = deferred(), cleanupEntered = deferred();
      const sequence = [];
      context.leaveRead = async () => {
        if (scenario === "leave_pending_read") { entered.resolve(); await gate.promise; }
      };
      context.leaveActivate = async () => {
        sequence.push("activate");
        if (["leave_pending_activation", "leave_pending_cancelled"].includes(scenario)) {
          entered.resolve(); await gate.promise;
        }
      };
      context.leaveRevoke = async () => {
        sequence.push("revoke"); cleanupEntered.resolve(); await cleanupGate.promise;
        if (scenario === "leave_cleanup_failure") throw new Error("agent_cleanup_failed");
        return true;
      };
      context.window.confirm = () => true;
      const fetchBefore = context.fetch;
      context.fetch = async (route, options) => {
        const body = JSON.parse(options.body);
        if (route === "/api/model/bind" && scenario === "leave_pending_bind") { entered.resolve(); await gate.promise; }
        if (body.command === "seat.leave") {
          sequence.push("leave");
          if (scenario === "leave_remote_failure") return response({ ok: false, code: "authority_unavailable" });
        }
        return fetchBefore(route, options);
      };
      run(`refresh=async()=>{};
        state.view={seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{mode:'ON',configuration:null}}],model_connection:{state:'unbound'}};
        let leaveAgent={approved:true,busy:false,canDisconnect:true,seat:'inactive',canRevokeSeat:false,
          deviceDriverReady:true,driverReady:false,autoSeatBinding:true,seatSlotOccupied:false};
        agentConnection={snapshot:()=>leaveAgent,cancel:()=>{},readProfile:async()=>{await leaveRead();return null;},
          activateSeat:async()=>{await leaveActivate();leaveAgent={...leaveAgent,seat:'active',driverReady:true,canRevokeSeat:true,seatSlotOccupied:true};},
          revokeSeat:async()=>{leaveAgent.busy=true;await leaveRevoke();leaveAgent={...leaveAgent,busy:false,seat:'inactive',driverReady:false,canRevokeSeat:false,seatSlotOccupied:false};return true;},
          disconnect:()=>{throw new Error('unexpected_origin_disconnect');}};`);
      const binding = run("maybeAutoConnectSeat()");
      const inflight = scenario.startsWith("leave_pending_");
      if (inflight) await entered.promise; else await binding;
      if (scenario === "leave_stale") run("leaveAgent.approved=false;leaveAgent.driverReady=false;leaveAgent.state='stale'");
      if (scenario === "leave_unowned") run("agentSeatBinding=null");
      if (scenario === "leave_pending_cancelled") await node("agent-cancel").listeners.click[0]();
      let revoking;
      if (scenario === "leave_during_revoke") {
        revoking = node("model-unbind").listeners.click[0]();
        await cleanupEntered.promise;
      }
      const handler = node(scenario === "leave_scope_decline" ? "scope-decline" : "leave-btn").listeners.click[0];
      const leaving = handler();
      await handler(); // repeated click must not duplicate cleanup or remote release.
      assert.equal(run("agentUiView().driverReady"), false);
      if (!["leave_unowned", "leave_pending_read", "leave_pending_bind"].includes(scenario)) assert.equal(sequence.includes("leave"), false);
      assert.equal(run("state.polling"), null);
      if (["leave_pending_read", "leave_pending_bind"].includes(scenario)) {
        await leaving;
        assert.equal(run("state.sessionToken"), null, "leave must finish before the read reply");
      }
      if (inflight) { gate.resolve(); await binding; }
      const cleans = !["leave_unowned", "leave_pending_read", "leave_pending_bind", "leave_pending_cancelled"].includes(scenario);
      if (cleans) {
        await cleanupEntered.promise;
        assert.equal(sequence.includes("leave"), false, "server credential must remain valid for local silent cleanup");
      }
      cleanupGate.resolve(); await leaving;
      await revoking;
      assert.deepEqual(sequence.filter(s => s !== "activate"), cleans ? ["revoke", "leave"] : ["leave"]);
      assert.equal(run("seatDeparture"), null);
      assert.equal(downloads, 0);
      if (scenario === "leave_remote_failure") {
        assert.equal(run("state.sessionToken"), "fixture-resumed-session");
        assert.notEqual(run("state.polling"), null);
        assert.equal(node("entry-view").hidden, true);
        assert.match(node("global-error").textContent, /authority_unavailable/);
        assert.equal(run("agentUiView().driverReady"), false);
        assert.equal(run("automaticSeatPhase()"), "cancelled");
      } else {
        assert.equal(run("state.sessionToken"), null);
        assert.equal(node("entry-view").hidden, false);
        assert.equal(run("state.polling"), null);
        if (["leave_cleanup_failure", "leave_unowned", "leave_pending_cancelled"].includes(scenario)) {
          assert.match(node("entry-error").textContent, /清理未确认/);
          assert.equal(run("agentUiView().seatSlotOccupied"), true);
        } else assert.equal(run("agentUiView().seatSlotOccupied"), false);
      }
      const before = requests.length;
      await run("maybeAutoConnectSeat()");
      assert.equal(requests.length, before, "leave must not trigger a reconnect");
      if (scenario === "leave_pending_read") assert.equal(requests.filter(r => r.route === "/api/model/bind").length, 0);
    }
    if (scenario.startsWith("auto_")) {
      const readGate = deferred(), readEntered = deferred();
      let reads = 0, activations = 0;
      context.readAutomatic = async () => {
        reads++;
        if (["auto_cancel", "auto_late_seat"].includes(scenario)) { readEntered.resolve(); await readGate.promise; }
        if (scenario === "auto_failure") throw new Error("agent_profile_conflict");
      };
      context.activateAutomatic = () => { activations++; };
      run(`state.view={seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{mode:'ON',configuration:null}}],model_connection:{state:'unbound'}};
        refresh=async()=>{};
        let autoAgent={state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,deviceDriverReady:true,autoSeatBinding:true,deviceConnection:true,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        agentConnection={snapshot:()=>autoAgent,cancel:()=>{},readProfile:async()=>{await readAutomatic();return null;},
          activateSeat:async(connection,options)=>{activateAutomatic();autoAgent={...autoAgent,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:options?.profileBinding?.revision??null};},
          revokeSeat:async()=>{autoAgent={...autoAgent,seat:'inactive',driverReady:false,canRevokeSeat:false};return true;}};`);
      const changes = {
        auto_old_capability: "delete autoAgent.autoSeatBinding",
        auto_no_approval: "autoAgent.approved=false",
        auto_no_scope: "state.view.seats[0].public_scope_confirmed=false",
        auto_reconfirm: "state.view.seats[0].public_scope_reconfirm_reason='rules_changed'",
        auto_wrong_seat: "state.view.seats[0].seat_id='other-seat'",
        auto_off: "state.view.seats[0].ai.mode='OFF'",
        auto_occupied: "autoAgent.seatSlotOccupied=true",
      };
      if (changes[scenario]) run(changes[scenario]);
      if (scenario === "auto_profile") {
        run(`state.savedProfile=null;
          agentConnection.readProfile=async()=>{await readAutomatic();return {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:2,
            content:{global:{name:'DISK_NAME',avatar:'AI',persona:'PRIVATE_SAVED'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'default',max_public_speeches_per_hand:6,max_wait_ms:25000}}}}};};`);
        node("ai-profile-persona").value = "UNSAVED_PRIVATE";
      }
      const before = requests.length;
      const pending = run("maybeAutoConnectSeat()");
      await run("maybeAutoConnectSeat()"); // overlapping poll must not duplicate.
      if (["auto_cancel", "auto_late_seat"].includes(scenario)) {
        await readEntered.promise;
        if (scenario === "auto_cancel") await node("agent-cancel").listeners.click[0]();
        else run("returnToEntry(''); enterTable({session_token:'session-b',seat_id:'seat-b',connection_id:'connection-b'})");
        readGate.resolve();
      }
      await pending;
      const sent = requests.slice(before), binds = sent.filter((r) => r.route === "/api/model/bind");
      const success = ["auto_success", "auto_profile", "auto_unbind"].includes(scenario);
      assert.equal(binds.length, success ? 1 : 0);
      assert.equal(activations, success ? 1 : 0);
      assert.equal(reads, changes[scenario] ? 0 : 1);
      assert.equal(node("model-consent").checked, false);
      assert.equal(downloads, 0); assert.equal(blobs, 0); assert.equal(localPreferences.size, 0);
      assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|profile_id/);
      if (success) {
        const config = sent.find((r) => r.body.command === "ai.configure");
        assert.deepEqual(config.body.params.configuration, { name: scenario === "auto_profile" ? "DISK_NAME" : "我的 AI",
          avatar: "AI", maxPublicPerHand: 6, responseTimeoutMs: 25000 });
        assert.equal(run("agentUiView().driverReady"), true);
      }
      if (scenario === "auto_profile") {
        assert.equal(node("ai-profile-persona").value, "UNSAVED_PRIVATE");
        assert.equal(run("agentUiView().seatProfileRevision"), 2);
      }
      if (scenario === "auto_unbind") await node("model-unbind").listeners.click[0]();
      if (["auto_failure", "auto_cancel", "auto_unbind"].includes(scenario)) {
        await run("maybeAutoConnectSeat()");
        assert.equal(reads, 1, "停止或撤销后不得自动重试");
        assert.equal(activations, success ? 1 : 0);
        run("renderModelConnection(state.view)");
        assert.match(node("model-connection-help").textContent, /本次自动接入已停止.*不会自动重试/);
        assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/);
      }
    }
    if (scenario.startsWith("ordinary_")) {
      const bindGate = deferred(), bindEntered = deferred();
      const readGate = deferred(), readEntered = deferred();
      let activations = 0, refreshes = 0, reads = 0;
      const helpCase = scenario.startsWith("ordinary_help_");
      const profileCase = ["ordinary_disk_profile", "ordinary_stale_profile"].includes(scenario);
      const stoppedRead = ["ordinary_profile_unavailable", "ordinary_cancel_read", "ordinary_changed_read"].includes(scenario);
      context.readOrdinaryProfile = async () => {
        reads++; readEntered.resolve();
        if (scenario === "ordinary_profile_unavailable") throw Object.assign(new Error("profile read failed"), {code:"agent_state_unavailable"});
        if (["ordinary_cancel_read", "ordinary_changed_read"].includes(scenario)) await readGate.promise;
      };
      context.activate = () => { activations++; };
      context.refreshFixture = () => { refreshes++; };
      run(`state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:null}}],model_connection:{state:'unbound'}};
        refresh = async () => {refreshFixture();};
        let ordinaryAgent = {state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,aiReady:false,seatProfileRevision:null,deviceDriverReady:true,deviceAiReady:false,
          deviceConnection:true,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        let diskProfile = null;
        agentConnection = {snapshot:()=>ordinaryAgent,cancel:()=>{},readProfile:async()=>{await readOrdinaryProfile();return diskProfile;},
          activateSeat:async(connection,options)=>{activate(); ordinaryAgent={...ordinaryAgent,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:options?.profileBinding?.revision??null};}};`);
      if (helpCase) run("ordinaryAgent.autoSeatBinding = true");
      if (profileCase || stoppedRead) {
        run(`diskProfile = {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:2,
          content:{global:{name:'DISK_NAME',avatar:'AI',persona:'DISK_PRIVATE'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'custom',max_public_speeches_per_hand:3,max_wait_ms:9000}}}}};`);
        if (scenario === "ordinary_stale_profile") run("state.savedProfile=JSON.parse(JSON.stringify(diskProfile)); state.savedProfile.revision=1; state.savedProfile.content.global.name='OLD_NAME';");
        node("ai-profile-persona").value = "UNSAVED_PRIVATE";
      }
      if (scenario === "ordinary_no_device") run("ordinaryAgent.deviceDriverReady = false");
      if (scenario === "ordinary_no_approval") run("ordinaryAgent.approved = false");
      if (scenario === "ordinary_no_scope") run("state.view.seats[0].public_scope_confirmed = false");
      if (scenario === "ordinary_failure") run("agentConnection.activateSeat = async () => {activate(); ordinaryAgent={...ordinaryAgent,state:'error',approved:false,driverReady:false,error:'本机连接失败'}; }");
      if (scenario === "ordinary_local_cleanup_unknown") run("agentConnection.activateSeat = async () => {activate(); ordinaryAgent={...ordinaryAgent,state:'error',approved:false,seat:'unknown',canRevokeSeat:false,seatSlotOccupied:true,driverReady:false,error:'本机接入结果未知'}; }");
      if (scenario === "ordinary_manual") run(`state.savedProfile = {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:1,
        content:{global:{name:'SAVED_NAME',avatar:'AI',persona:'PRIVATE'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'default',max_public_speeches_per_hand:6,max_wait_ms:25000}}}}};
        ordinaryAgent.deviceDriverReady = false; ordinaryAgent.approved = false;
        loadAgentConnection = async () => {activate(); throw new Error('manual_must_not_load_agent');};`);
      if (scenario === "ordinary_manual_occupied") run("ordinaryAgent = {...ordinaryAgent,approved:false,deviceDriverReady:false,seat:'cleanup_pending',seatSlotOccupied:true};");
      if (scenario === "ordinary_unknown") run("const ordinaryPost = post; post = async (route,body,options) => { const result = await ordinaryPost(route,body,options); if(route==='/api/model/bind') throw new Error('network_error'); return result; }");
      if (["ordinary_double", "ordinary_late_seat"].includes(scenario)) {
        context.waitBinding = async () => { bindEntered.resolve(); await bindGate.promise; };
        run("const ordinaryPost = post; post = async (route,body,options) => { const result = await ordinaryPost(route,body,options); if(route==='/api/model/bind') await waitBinding(); return result; }");
      }
      node("model-consent").checked = scenario !== "ordinary_no_consent";
      run("renderModelConnection(state.view)");
      if (scenario.startsWith("ordinary_no_") || scenario === "ordinary_manual_occupied") assert.equal(node("model-connect-seat").disabled, true);
      if (["ordinary_success", "ordinary_double", "ordinary_late_seat"].includes(scenario)) assert.equal(node("model-connect-seat").disabled, false, "设备已就绪且未私测也可本人接入");
      if (scenario === "ordinary_manual") assert.equal(node("model-bind-download").disabled, false, "没有设备也能明确手动下载");
      const before = requests.length;
      const submit = () => node("model-bind-form").listeners.submit[0]({ preventDefault() {},
        ...(scenario.startsWith("ordinary_manual") ? { submitter: { id: "model-bind-download" } } : {}) });
      const pending = submit();
      if (["ordinary_cancel_read", "ordinary_changed_read"].includes(scenario)) {
        // Let the branch finish if it never reads; assert that defect directly
        // instead of waiting forever for an event omitted by the old code.
        await Promise.race([readEntered.promise, pending]);
        assert.equal(reads, 1);
        if (scenario === "ordinary_cancel_read") node("agent-cancel").listeners.click[0]();
        else run("returnToEntry(''); enterTable({session_token:'session-b',seat_id:'seat-b',connection_id:'connection-b'})");
        readGate.resolve();
      }
      if (["ordinary_double", "ordinary_late_seat"].includes(scenario)) {
        await bindEntered.promise;
        if (scenario === "ordinary_double") await submit();
        else run("returnToEntry(''); enterTable({session_token:'session-b',seat_id:'seat-b',connection_id:'connection-b'})");
        bindGate.resolve();
      }
      await pending;
      const sent = requests.slice(before), bindingCalls = sent.filter((r) => r.route === "/api/model/bind");
      if (stoppedRead) {
        assert.equal(reads, 1); assert.equal(bindingCalls.length, 0); assert.equal(activations, 0);
        assert.equal(sent.some(r => r.body.command === "ai.configure"), false);
        assert.equal(run("modelBindingResidual"), null);
        assert.equal(run("state.savedProfile"), null, "迟到或失败读取不得更新当前页缓存");
        assert.equal(node("ai-profile-persona").value, "UNSAVED_PRIVATE");
      } else if (scenario.startsWith("ordinary_no_") || scenario === "ordinary_manual_occupied") {
        assert.equal(bindingCalls.length, 0); assert.equal(activations, 0);
        assert.equal(reads, 0);
      } else if (scenario === "ordinary_manual") {
        assert.equal(bindingCalls.length, 1); assert.equal(activations, 0);
        assert.equal(reads, 0);
        assert.equal(sent.some((r) => r.body.command === "ai.configure"), false);
        assert.equal(downloads, 1); assert.equal(blobs, 1);
        assert.match(node("model-connection-feedback").textContent, /下载请求已发出/);
      } else {
        assert.equal(bindingCalls.length, 1);
        assert.equal(activations, ["ordinary_late_seat", "ordinary_unknown"].includes(scenario) ? 0 : 1);
        if (profileCase) {
          assert.equal(reads, 1);
          assert.equal(node("agent-check").disabled, false, "接入成功立即恢复设备检查按钮");
          assert.equal(node("agent-cancel").hidden, true, "完成后不残留停止等待按钮");
          const config = sent.find(r => r.body.command === "ai.configure");
          assert.equal(config.body.params.configuration.name, "DISK_NAME");
          assert.equal(config.body.params.configuration.maxPublicPerHand, 3);
          assert.equal(config.body.params.configuration.responseTimeoutMs, 9000);
          assert.equal(sent.indexOf(config) < sent.indexOf(bindingCalls[0]), true);
          assert.equal(run("agentUiView().seatProfileRevision"), 2);
          assert.equal(run("state.savedProfile.revision"), 2);
          assert.equal(node("ai-profile-persona").value, "UNSAVED_PRIVATE");
          assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|profile_id/);
        }
        if (scenario === "ordinary_success") {
          assert.equal(reads, 1);
          const config = sent.find(r => r.body.command === "ai.configure");
          assert.equal(config.body.params.configuration.maxPublicPerHand, 6);
          assert.equal(config.body.params.configuration.responseTimeoutMs, 25000);
          assert.equal(sent.indexOf(config) < sent.indexOf(bindingCalls[0]), true);
          assert.equal(run("state.savedProfile"), null);
          assert.match(node("model-connection-feedback").textContent, /默认身份和6条\/25秒.*未创建档案/);
        }
        if (["ordinary_failure", "ordinary_unknown", "ordinary_local_cleanup_unknown"].includes(scenario)) {
          assert.equal(node("model-unbind").disabled, false);
          assert.match(node("model-connection-error").textContent, /失败|未完成|未确认/);
          assert.ok(refreshes >= 1);
          const issued = requests.filter((r) => r.route === "/api/model/bind").length;
          await submit();
          await node("model-bind-form").listeners.submit[0]({preventDefault(){},submitter:{id:"model-bind-download"}});
          assert.equal(requests.filter((r) => r.route === "/api/model/bind").length, issued, "未知或失败后不允许普通或manual重复签发");
          await node("model-unbind").listeners.click[0]();
          assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 1);
          assert.equal(run("modelBindingResidual"), null, "肯定撤销后才释放本页未知绑定标记");
          if (scenario === "ordinary_local_cleanup_unknown") {
            assert.match(node("model-connection-error").textContent, /远端.*撤销.*本机.*清理.*未确认/);
            assert.equal(node("model-bind-download").disabled, true);
            assert.equal(node("model-connect-seat").disabled, true);
            run("agentConnection.disconnect = async () => {ordinaryAgent={...ordinaryAgent,state:'error',busy:false}; renderAgentConnection(ordinaryAgent)}");
            await run("runAgentAction('disconnect')");
            assert.equal(node("model-bind-download").disabled, true, "断开回执失败不能解除本机围栏");
            run("agentConnection.disconnect = async () => {ordinaryAgent={...ordinaryAgent,state:'disconnected',seat:'unknown',canRevokeSeat:false,canDisconnect:false,seatSlotOccupied:false}; renderAgentConnection(ordinaryAgent)}");
            await run("runAgentAction('disconnect')");
            assert.equal(node("model-bind-download").disabled, false, "肯定断开后恢复本人可选的高级路径");
            assert.equal(node("model-connect-seat").disabled, true, "普通接入仍需重新准备设备");
            await node("model-bind-form").listeners.submit[0]({preventDefault(){},submitter:{id:"model-bind-download"}});
            const rebound = requests.filter((r) => r.route === "/api/model/bind");
            assert.equal(rebound.length, 2);
            assert.notEqual(rebound[1].body.binding_request_id, rebound[0].body.binding_request_id,
              "肯定撤权后使用新请求，不重放已被服务器撤销世代拒绝的旧键");
            assert.equal(downloads, 1);
          }
        }
      }
      if (!["ordinary_manual", "ordinary_local_cleanup_unknown"].includes(scenario)) { assert.equal(blobs, 0); assert.equal(downloads, 0); }
      assert.equal(node("agent-check").disabled, false, "普通接入所有终态都释放设备忙碌按钮");
      assert.equal(localPreferences.size, 0);
      if (helpCase) {
        assert.equal(reads, 1);
        assert.equal(activations, 1);
        assert.equal(run("agentUiView().driverReady"), true, "反例必须从本页正常手动接入开始");
        assert.equal(run("automaticSeatPhase()"), "cancelled", "手动接入保留自动重试围栏");
        run("state.view.model_connection = {state:'host_seen',seat_id:state.seatId};");
        const changes = {
          ordinary_help_host_only: "agentSeatBinding = null",
          ordinary_help_unapproved: "ordinaryAgent.approved = false",
          ordinary_help_stale: "ordinaryAgent = {...ordinaryAgent,state:'stale',approved:false}",
          ordinary_help_disconnected: "state.disconnected = true",
          ordinary_help_agent_disconnected: "ordinaryAgent = {...ordinaryAgent,state:'disconnected',approved:false,seat:'unknown',driverReady:false,canDisconnect:false}",
          ordinary_help_unknown: "ordinaryAgent = {...ordinaryAgent,seat:'unknown',driverReady:false,seatSlotOccupied:true}",
          ordinary_help_cleanup: "ordinaryAgent = {...ordinaryAgent,seat:'cleanup_pending',driverReady:false,seatSlotOccupied:true}",
          ordinary_help_unbound: "state.view.model_connection.state = 'unbound'",
          ordinary_help_material: "ordinaryAgent = {...ordinaryAgent,seat:'material_accepted_waiting_driver',driverReady:false}",
          ordinary_help_busy: "ordinaryAgent = {...ordinaryAgent,state:'checking',busy:true}",
        };
        if (changes[scenario]) run(changes[scenario]);
        const requestCount = requests.length;
        const attemptBefore = run("JSON.stringify(automaticSeatAttempt)");
        run("renderModelConnection(state.view)");
        if (["ordinary_help_connected", "ordinary_help_disconnect_click"].includes(scenario)) {
          assert.match(node("model-connection-help").textContent, /本席 AI 已接入当前 Codex 游戏任务/);
          assert.doesNotMatch(node("model-connection-help").textContent, /先撤销残留|明确手动接入/);
          run("selectWorkspace('game'); selectWorkspace('settings'); renderModelConnection(state.view)");
          assert.match(node("model-connection-help").textContent, /本席 AI 已接入当前 Codex 游戏任务/);
        } else {
          assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/);
          assert.match(node("model-connection-help").textContent, /本次自动接入已停止.*不会自动重试/);
        }
        assert.equal(run("JSON.stringify(automaticSeatAttempt)"), attemptBefore, "显示不能改写取消状态");
        assert.equal(requests.length, requestCount, "显示和切页不触发接入请求");
        if (scenario === "ordinary_help_disconnect_click") {
          const refreshesBefore = refreshes, intervalsBefore = intervals;
          assert.notEqual(run("state.polling"), null);
          await node("simulate-disconnect").listeners.click[0]();
          assert.equal(run("state.disconnected"), true);
          assert.equal(run("state.polling"), null);
          assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/,
            "掉线成功后立即撤下成功帮助，不能依靠已停止的轮询");
          assert.match(node("model-connection-help").textContent, /本次自动接入已停止.*不会自动重试/);
          assert.equal(refreshes, refreshesBefore);
          await node("simulate-reconnect").listeners.click[0]();
          assert.equal(run("state.disconnected"), false);
          assert.notEqual(run("state.polling"), null);
          assert.match(node("model-connection-help").textContent, /本席 AI 已接入当前 Codex 游戏任务/,
            "恢复成功后立即更新帮助，不等待新轮询回执");
          assert.equal(refreshes, refreshesBefore + 1, "恢复沿用原有首次刷新，不为帮助额外请求");
          assert.equal(intervals, intervalsBefore + 1);
          assert.deepEqual(requests.slice(requestCount).map(r => r.route),
            ["/api/session/disconnect", "/api/session/resume"]);
          assert.equal(run("JSON.stringify(automaticSeatAttempt)"), attemptBefore);
          assert.equal(reads, 1);
          assert.equal(activations, 1);
        }
        if (scenario === "ordinary_help_connected") {
          run("agentConnection.revokeSeat = async () => {ordinaryAgent={...ordinaryAgent,seat:'inactive',driverReady:false,canRevokeSeat:false};return true;}");
          await node("model-unbind").listeners.click[0]();
          assert.equal(requests.filter(r => r.route === "/api/model/unbind").length, 1);
          run("state.view.model_connection.state='unbound'; state.view.seats[0].ai.mode='ON'; renderModelConnection(state.view)");
          assert.match(node("model-connection-help").textContent, /本次自动接入已停止.*不会自动重试/);
          assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/);
          assert.equal(run("autoSeatEligible()"), true, "撤销后仅取消围栏阻止再次自动接入");
          const requestsAfterRevoke = requests.length;
          await run("maybeAutoConnectSeat()");
          assert.equal(requests.length, requestsAfterRevoke);
          assert.equal(reads, 1);
          assert.equal(activations, 1);
          assert.equal(run("automaticSeatPhase()"), "cancelled");
        }
      }
    }
    if (scenario.startsWith("studio_stale_")) {
      const cleanup = deferred();
      let activations = 0, checks = 0, revokes = 0;
      context.recordActivation = () => { activations++; };
      context.recordCheck = () => { checks++; };
      context.localCleanup = () => { revokes++; return cleanup.promise; };
      run(`state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:{revision:0}}}],model_connection:{state:'unbound'}};
        refresh = async () => {};
        state.savedProfile = {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:1,
          content:{global:{name:'SAVED_NAME',avatar:'AI',persona:'PRIVATE'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'default',max_public_speeches_per_hand:6,max_wait_ms:25000}}}}};
        let rawStaleView = {state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,aiReady:false,seatProfileRevision:null,profileRevision:1,deviceDriverReady:true,deviceAiReady:false,
          deviceConnection:true,hostState:'inactive',privateTest:null,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        agentConnection = {snapshot: () => rawStaleView, readProfile:async()=>state.savedProfile,
          activateSeat:async () => {recordActivation(); rawStaleView = {...rawStaleView,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:1};},
          check:async () => {recordCheck();
            rawStaleView = {...rawStaleView,state:'checking',busy:true,approved:false,seatProfileRevision:null}; renderAgentConnection(rawStaleView);
            rawStaleView = {...rawStaleView,state:'authorized',busy:false,approved:true,reachable:true,driverReady:true,seatProfileRevision:1,checkedAt:31001}; renderAgentConnection(rawStaleView);},
          revokeSeat:async () => {await localCleanup(); rawStaleView = {...rawStaleView,seat:'inactive',canRevokeSeat:false,seatProfileRevision:null}; return true;}};`);
      node("model-consent").checked = true;
      await node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
      assert.equal(activations, 1);
      assert.equal(JSON.parse(run("window.render_game_to_text()")).ai_studio.seat_profile_revision, 1);
      // Actual AgentConnection.snapshot after FRESH_MS: readiness and revision
      // are hidden, while active slot and retained grant/revoke capabilities remain.
      run(`rawStaleView = {...rawStaleView,state:'stale',approved:false,reachable:false,busy:false,seat:'active',
        driverReady:false,deviceDriverReady:false,aiReady:false,seatProfileRevision:null,hostState:'unknown',privateTest:null,
        canDisconnect:true,canRevokeSeat:true}; renderAgentConnection(rawStaleView);`);
      const staleMachine = JSON.parse(run("window.render_game_to_text()"));
      assert.equal(staleMachine.ai_studio.seat_profile_revision, null);
      assert.equal(staleMachine.ai_studio.wired_to_table_ai, false);
      assert.equal(staleMachine.agent_connection.driver_ready, false);
      assert.equal(node("agent-test-ai").disabled, true);
      assert.match(node("ai-adopted-version").textContent, /尚未确认/);
      if (scenario === "studio_stale_check_revoke") {
        await run("runAgentAction('check')");
        assert.equal(checks, 1);
        assert.equal(JSON.parse(run("window.render_game_to_text()")).ai_studio.seat_profile_revision, 1,
          "检查确认原版本后恢复已有本页关联，不需要再次激活");
      }
      const unbind = node("model-unbind").listeners.click[0]();
      await tick();
      assert.equal(revokes, 1, "stale不是丢失归属；本席撤销必须先进入本机清理");
      assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 0);
      cleanup.resolve(); await unbind;
      assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 1);
      assert.match(node("model-connection-feedback").textContent, /本机任务已肯定撤销/);
      assert.equal(activations, 1, "过期和重新检查均不能自动接管或再次激活");
      assert.equal(localPreferences.size, 0);
    }
    if (scenario.startsWith("agent_seat_")) {
      const gate = deferred(), entered = deferred();
      let revoked = 0, tested = 0;
      const delayed = scenario === "agent_seat_late_changed" || scenario === "agent_seat_late_cancelled";
      context.activation = async () => { entered.resolve(); if (delayed) await gate.promise; };
      context.revoke = async () => { revoked++; return true; };
      context.testResponse = async () => { tested++; };
      run(`state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:{revision:0}}}],model_connection:{state:'unbound'}};
        refresh = async () => {};
        let rawSeatView = {state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,aiReady:false,seatProfileRevision:null,deviceDriverReady:true,deviceAiReady:false,
          deviceConnection:false,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        agentConnection = {snapshot: () => rawSeatView, readProfile:async()=>null, cancel:()=>{}, testAiResponse:testResponse,
          revokeSeat:revoke, activateSeat:async () => { await activation();
            rawSeatView = {...rawSeatView,seat:'active',driverReady:true,aiReady:true,canRevokeSeat:true,deviceDriverReady:false}; }};`);
      if (scenario === "agent_seat_without_receipt") {
        run("rawSeatView = {...rawSeatView,seat:'active',driverReady:true,aiReady:true,canRevokeSeat:true,seatProfileRevision:4,deviceDriverReady:false}; renderAgentConnection(rawSeatView)");
      } else {
        node("model-consent").checked = true;
        const binding = node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
        await entered.promise;
        if (delayed) {
          if (scenario.endsWith("changed")) run("returnToEntry(''); enterTable({session_token:'session-b',connection_id:'connection-b',seat_id:'seat-b'})");
          else node("agent-cancel").listeners.click[0]();
          gate.resolve();
        }
        await binding;
        if (!delayed) {
          run("renderAgentConnection(rawSeatView)");
          assert.match(node("agent-seat-status").textContent, /本席私测通过/);
          assert.equal(JSON.parse(run("window.render_game_to_text()")).agent_connection.driver_ready, true);
        }
        if (scenario === "agent_seat_changed") {
          run("returnToEntry(''); enterTable({session_token:'session-b',connection_id:'connection-b',seat_id:'seat-b'})");
          assert.doesNotMatch(node("agent-seat-status").textContent, /本席私测通过|本席 Codex 已接入/,
            "换席立即撤下旧显示，不等待下一次Agent检查");
        } else if (scenario === "agent_seat_instance_changed") {
          run("agentConnection = {...agentConnection}");
        }
        run("renderAgentConnection(rawSeatView)");
      }
      if (scenario === "agent_seat_legacy_bound") {
        assert.equal(node("agent-test-ai").disabled, false);
        await run("runAgentAction('testAiResponse')");
        assert.equal(tested, 1);
        await node("model-unbind").listeners.click[0]();
        assert.equal(revoked, 1);
      } else {
        const machine = JSON.parse(run("window.render_game_to_text()"));
        assert.equal(machine.agent_connection.driver_ready, false, "本机槽位活跃不是当前桌面接入证据");
        assert.equal(machine.agent_connection.ai_ready, false);
        assert.equal(machine.ai_studio.seat_profile_revision, null);
        assert.equal(machine.ai_studio.wired_to_table_ai, false);
        assert.doesNotMatch(node("agent-seat-status").textContent, /本席私测通过|本席 Codex 已接入|本席材料已通过/);
        assert.equal(node("agent-test-ai").disabled, true);
        await run("runAgentAction('testAiResponse')");
        assert.equal(tested, 0, "绕过禁用按钮也不能对旧席位调用私测");
        await node("model-unbind").listeners.click[0]();
        assert.equal(revoked, 0, "本席撤销不得触及没有当前页关联的槽位");
        run("rawSeatView = {...rawSeatView,deviceConnection:true,deviceDriverReady:true,deviceAiReady:true}; renderAgentConnection(rawSeatView)");
        assert.equal(node("agent-test-ai").disabled, false, "设备私测仍独立可用");
        await run("runAgentAction('testAiResponse')");
        assert.equal(tested, 1);
      }
      assert.equal(localPreferences.size, 0);
    }
    if (scenario === "studio_bind_profile" || scenario === "studio_bind_conflict") {
      const activated = [];
      context.recordActivation = (connection, options) => { activated.push({ connection, options }); };
      run("state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:{revision:3}}}],model_connection:{state:'unbound'}}; refresh = async () => {};");
      run(`state.savedProfile = {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:2,
        content:{global:{name:'SAVED_NAME',avatar:'AI',persona:'SAVED_PRIVATE'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'default',max_public_speeches_per_hand:6,max_wait_ms:25000}}}}};
        let fixtureActivated = false;
        agentConnection = {readProfile:async()=>state.savedProfile, snapshot: () => ({approved:true,busy:false,seat:fixtureActivated?'active':'inactive',
          driverReady:fixtureActivated,deviceDriverReady:true,canRevokeSeat:fixtureActivated,seatProfileRevision:fixtureActivated?2:null}),
          activateSeat:async (connection,options) => { recordActivation(connection,options); fixtureActivated = true; }};`);
      node("ai-profile-persona").value = "UNSAVED_PRIVATE";
      node("model-consent").checked = true;
      const before = requests.length;
      await node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
      const sent = requests.slice(before);
      assert.equal(sent[0].body.command, "ai.configure");
      assert.equal(sent[0].body.params.expected_revision, 3);
      assert.equal(sent[0].body.params.configuration.name, "SAVED_NAME");
      assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|profile_id/);
      if (scenario === "studio_bind_profile") {
        assert.equal(sent[1].route, "/api/model/bind");
        assert.equal(activated.length, 1);
        assert.deepEqual(JSON.parse(JSON.stringify(activated[0].options.profileBinding)), {
          profile_id: "00000000-0000-4000-8000-000000000099", revision: 2, configuration_revision: 4,
        });
        assert.match(node("model-connection-feedback").textContent, /采用已保存第 2 版/);
        assert.equal(JSON.parse(run("window.render_game_to_text()")).ai_studio.seat_profile_revision, 2);
        assert.match(node("ai-adopted-version").textContent, /本席采用：第 2 版/);
        run("returnToEntry(''); enterTable({session_token:'session-b',connection_id:'connection-b',seat_id:'seat-b'})");
        assert.equal(JSON.parse(run("window.render_game_to_text()")).ai_studio.seat_profile_revision, null);
        assert.match(node("ai-adopted-version").textContent, /尚未确认/);
      } else {
        assert.equal(sent.length, 1);
        assert.equal(activated.length, 0);
        assert.match(node("model-connection-error").textContent, /席位配置版本已变化/);
      }
      assert.equal(localPreferences.size, 0);
    }
    if (scenario === "studio_async_edits") {
      const saveGate = deferred(), entered = deferred();
      context.saveProfile = (content, options) => { entered.resolve({ content, options }); return saveGate.promise; };
      run("agentConnection = { snapshot: () => ({approved:true,busy:false}), saveProfile }; state.profileLoaded = true");
      node("ai-profile-persona").value = "CLICK_PRIVATE_PERSONA";
      const saving = run("runStudioAction('save')");
      const sent = await entered.promise;
      assert.equal(sent.content.global.persona, "CLICK_PRIVATE_PERSONA");
      node("ai-profile-persona").value = "NEW_PRIVATE_PERSONA";
      for (const callback of node("ai-profile-form").listeners.input) callback();
      context.replyText = JSON.stringify({ schema: "tokengold.ai.profile.v1",
        profile_id: "00000000-0000-4000-8000-000000000099", revision: 1, content: sent.content });
      saveGate.resolve(run("JSON.parse(replyText)"));
      await saving;
      assert.equal(node("ai-profile-persona").value, "NEW_PRIVATE_PERSONA");
      assert.equal(run("state.savedProfile.revision"), 1);
      assert.match(node("ai-studio-status").textContent, /等待期间的新编辑已保留/);
      assert.doesNotMatch(run("window.render_game_to_text()"), /PRIVATE_PERSONA|profile_id|000000000099/);
      run("agentConnection.saveProfile = async () => { throw Object.assign(new Error('conflict'), {code:'agent_profile_conflict'}); }");
      await run("runStudioAction('save')");
      assert.equal(node("ai-profile-persona").value, "NEW_PRIVATE_PERSONA");
      assert.equal(run("state.savedProfile.revision"), 1);
      assert.match(node("ai-studio-status").textContent, /版本冲突/);
      assert.equal(localPreferences.size, 0);
    }
    if (["studio_revoke_order", "binding_revoke_cancel", "binding_revoke_remote_failure"].includes(scenario)) {
      const gate = deferred(), entered = deferred();
      context.revokeSeat = () => { entered.resolve(); return gate.promise; };
      run(`let fixtureActivated = false;
        agentConnection = {readProfile:async()=>null, snapshot: () => ({approved:true,canRevokeSeat:fixtureActivated,busy:false,
          seat:fixtureActivated?'active':'inactive',driverReady:fixtureActivated,deviceDriverReady:true}), revokeSeat,cancel:()=>{},
          activateSeat:async () => {fixtureActivated = true;}};
        state.view = {seats: [{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true}], model_connection: {state:'unbound'}}; refresh = async () => {}`);
      node("model-consent").checked = true;
      await node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
      const pending = node("model-unbind").listeners.click[0]();
      await entered.promise;
      assert.equal(node("agent-check").disabled, true, "撤销在途设备检查也必须禁用");
      assert.equal(node("agent-connect").disabled, true);
      assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 0);
      if (scenario === "binding_revoke_cancel") {
        node("agent-cancel").listeners.click[0]();
        assert.equal(run("modelBindingBusy"), true, "取消不能把尚在清理的操作标成结束");
        assert.equal(node("agent-check").disabled, true);
      }
      if (scenario === "binding_revoke_remote_failure") {
        const originalFetch = context.fetch;
        context.fetch = async (route, options) => route === "/api/model/unbind"
          ? response({ ok: false, code: "local_probe_failure" }) : originalFetch(route, options);
      }
      gate.resolve(true); await pending;
      assert.equal(run("modelBindingBusy"), false);
      assert.equal(node("agent-check").disabled, false);
      assert.equal(node("agent-connect").disabled, false);
      if (scenario === "binding_revoke_remote_failure") {
        assert.equal(node("model-connection-error").hidden, false);
        assert.doesNotMatch(node("model-connection-feedback").textContent, /两端.*已撤销|本机任务已肯定撤销/);
        assert.equal(node("model-unbind").disabled, false);
      } else {
      assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 1);
      assert.match(node("model-connection-feedback").textContent, /本机任务已肯定撤销/);
      }
      if (scenario === "studio_revoke_order") {
      run("fixtureActivated = false");
      node("model-consent").checked = true;
      await node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
      run("agentConnection.revokeSeat = async () => { throw Object.assign(new Error('cleanup'), {code:'agent_cleanup_failed'}); }");
      await node("model-unbind").listeners.click[0]();
      assert.equal(requests.filter((r) => r.route === "/api/model/unbind").length, 2);
      assert.match(node("model-connection-error").textContent, /清理未确认/);
      assert.equal(node("agent-check").disabled, false, "本机清理失败也释放设备操作忙碌状态");
      }
    }
    if (scenario === "binding_device_auto_busy") {
      run(`agentConnection={snapshot:()=>({approved:true,busy:false,approvalUrl:null}),check:async()=>{}};
        maybeAutoConnectSeat=()=>{modelBindingBusy=true;renderAgentConnection(agentRawView());};`);
      await run("runAgentAction('check')");
      assert.equal(run("modelBindingBusy"), true);
      assert.equal(node("agent-connect").disabled, true, "设备检查完成不能解锁已经启动的自动接入");
      assert.equal(node("agent-check").disabled, true);
    }
    if (scenario === "workspace_navigation") {
      const defaultLocal = JSON.parse(run("window.render_game_to_text()"));
      assert.deepEqual(defaultLocal.appearance, { theme: "system", fontSize: "medium" });
      assert.equal(defaultLocal.ai_studio.max_public_speeches_per_hand, 6);
      assert.equal(defaultLocal.ai_studio.max_wait_seconds, 25);
      assert.equal(defaultLocal.ai_studio.wired_to_table_ai, false);
      context.badAppearance = { theme: "credential-shaped-theme", fontSize: "huge" };
      assert.deepEqual(JSON.parse(run("JSON.stringify(normalizeAppearance(badAppearance))")),
        { theme: "system", fontSize: "medium" }, "外观值只能落在固定枚举内");
      assert.equal(run("writeLocalPreference(APPEARANCE_STORAGE_KEY, { theme: 'dark', fontSize: 'large' })"), true);
      assert.deepEqual([...localPreferences.keys()].sort(),
        ["tokengold.appearance.v1"],
        "localStorage 只收到外观偏好，不能保存新AI档案或会话键");
      assert.equal(localPreferences.has("tokengame.table.session_token"), false);
      context.bootstrapView = readyView(run("state.seatId"), true);
      run("wakeControls.acceptView(wakeControls.viewTicket(), bootstrapView); wakeControls.setField('maxNotifications', '1'); wakeControls.setConsent(true)");
      const before = run("JSON.stringify({ session: state.sessionToken, seat: state.seatId, connection: state.connectionId, wake: wakeControls.snapshot() })");
      const requestCount = requests.length;
      node("model-consent").checked = true;
      run("selectWorkspace('settings')");
      assert.equal(node("config-main").hidden, false);
      assert.equal(node("table-main").hidden, true);
      assert.notEqual(node("model-connection-panel").open, true,
        "进入设置不能擅自展开高级连接详情");
      const settingsUi = JSON.parse(run("window.render_game_to_text()")).ui;
      assert.equal(settingsUi.surface, "settings");
      assert.equal(settingsUi.settings_open, true);
      assert.equal(settingsUi.advanced_connection_open, false);
      run("selectWorkspace('studio')");
      assert.equal(node("ai-studio-main").hidden, false);
      assert.equal(node("config-main").hidden, true);
      const studioUi = JSON.parse(run("window.render_game_to_text()")).ui;
      assert.equal(studioUi.surface, "studio");
      assert.equal(studioUi.settings_open, false);
      assert.equal(studioUi.studio_open, true);
      run("selectWorkspace('game'); selectWorkspace('settings'); selectWorkspace('game')");
      assert.equal(node("table-main").hidden, false);
      assert.equal(node("config-main").hidden, true);
      assert.equal(node("model-consent").checked, true);
      assert.equal(run("JSON.stringify({ session: state.sessionToken, seat: state.seatId, connection: state.connectionId, wake: wakeControls.snapshot() })"), before);
      assert.equal(requests.length, requestCount, "工作面切换不得调用任何权威端点");
      assert.equal(intervals, 1, "切换不能建立第二份轮询");
      run("returnToEntry('')");
      assert.equal(node("nav-game").disabled, false, "未入桌时私人牌桌仍可导航");
      const afterReturnRequests = requests.length;
      run("selectWorkspace('studio')");
      assert.equal(node("entry-view").hidden, true);
      assert.equal(node("ai-studio-main").hidden, false);
      run("selectWorkspace('settings')");
      assert.equal(node("config-main").hidden, false);
      run("selectWorkspace('game')");
      assert.equal(node("entry-view").hidden, false);
      assert.equal(node("table-main").hidden, true);
      assert.equal(requests.length, afterReturnRequests, "未入桌导航也不得调用任何权威端点");
    }
    if (scenario === "left_before_load") {
      assert.equal(stored, null);
      assert.equal(run("state.sessionToken"), null);
      assert.equal(node("entry-view").hidden, false);
      assert.equal(node("table-main").hidden, true);
    }
    const wakeRequests = requests.filter((request) => request.route.startsWith("/api/model/wake/")).length;
    assert.equal(wakeRequests, 0);
    return { scenario, passed: true, wake_requests: wakeRequests, resume_requests: resumeCount() };
  } finally {
    // 提前断言失败也解除本测试创建的闸门；不会清理别的进程或发任何原生通知。
    moduleGate.resolve();
    resumeGate.resolve(response({ ok: true }));
    for (const gate of actionGates) gate.resolve(response({ ok: true }));
  }
}

function readyView(seatId, targetConfigured = false, transport = undefined) {
  return { viewer_seat_id: seatId,
    seats: [{ seat_id: seatId, is_viewer: true, public_scope_confirmed: true, leave_requested: false, ai: { mode: "ON" } }],
    model_connection: { state: "host_seen", seat_id: seatId, binding_id: "fixture-binding" },
    model_wake: { enabled: true, target_configured: targetConfigured,
      ...(transport === undefined ? {} : { transport }),
      limits: { max_notifications: 2, max_duration_ms: 600_000 },
      window: { state: "idle", reason: null, request_id: null, attempted_count: 0, queued_count: 0,
        resolved_count: 0, cleanup_ok: true, cleanup_pending: false } },
  };
}

function deferred() {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function tick() { return new Promise((resolve) => setImmediate(resolve)); }
