"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const TABLE_ORIGIN = 'http://127.0.0.1:7802';

const cases = {
  recovery_success: "刷新后明确恢复本席，不重建配置、不下载、不私测",
  recovery_from_table: "牌桌在会话链接刷新后允许显式转交本席，无需重新绑定聊天",
  recovery_material: "无driver的恢复只确认材料控制，不显示AI就绪",
  recovery_cancel: "拒绝恢复确认零授权零远端请求",
  recovery_prompt_seat: "转交确认中切换席位，旧确认不能转交本席控制",
  recovery_prompt_resync: "转交确认中发生断线恢复，不沿用旧确认",
  recovery_click_resync: "点击转交后到异步继续前重连，不暂停原控制或打开本机批准",
  recovery_prompt_binding: "转交确认中绑定变化，旧确认失效",
  recovery_prompt_busy: "转交确认中本机槽位被占用，不能覆盖",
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
  recovery_late_resync: "掉线前的恢复读取在重连后才返回，不转交控制",
  recovery_leave_read: "恢复材料读取在途不阻止真人离桌",
  recovery_leave_resume: "恢复转交在途离桌仅领取回执清理，再释放真人席位",
  recovery_double: "恢复双击只发一次转交",
  leave_owned: "离桌先收尾本页AI，再释放服务器席位，双击只离一次",
  leave_stale: "过期就绪显示仍能按本页归属先本机后离桌",
  leave_cleanup_failure: "本机清理失败仍离桌并保留占用告警，不自动断来源",
  leave_unowned: "离桌不能撤销没有本页回执的其他AI槽位",
  leave_remote_failure: "本机已收尾但远端离桌失败保留席位并恢复轮询，不重启AI",
  leave_new_hand: "本机 AI 清理期间换手，离桌按原确认拒绝，保留座位并明确提示，不重试",
  leave_pending_read: "自动读取悬挂不能阻止真人离桌，迟到读取不能绑定",
  leave_pending_bind: "表端签发悬挂不能阻止真人离桌，迟到材料不能交付本机",
  leave_during_revoke: "显式撤销在途时离桌等待同一次清理，不重复撤销或提前废令牌",
  leave_pending_activation: "激活在途离桌只消费迟到回执收尾，不留下旧AI槽位",
  leave_pending_cancelled: "激活途中取消再离桌不能认领迟到结果或其他席位",
  leave_scope_decline: "已落座拒绝公开确认与普通离桌复用收尾流程",
  auto_success: "已批准新设备自动接入一次并使用默认配置，不需每桌勾选",
  auto_profile: "自动接入读取当前磁盘档案，不采用旧缓存或未保存编辑",
  auto_old_capability: "旧Agent没有自动授权能力时零自动副作用",
  auto_no_reserve: "助手不支持预留次数时，自动与手动都不签发，保存预算也不得偷偷重启",
  auto_no_approval: "自动接入未批准设备时不读取或签发",
  auto_no_scope: "自动接入未确认房间公开范围时不签发",
  auto_reconfirm: "公开规则待重确认不得自动接入",
  auto_wrong_seat: "旧投影不能给新席自动接入",
  auto_off: "关闭AI时不自动接入且不改为ON",
  auto_occupied: "本机占用或清理未知时不得自动签发",
  auto_failure: "自动读取失败不重复尝试、不退到无档案接入",
  auto_cancel: "取消自动读取后迟到结果不能接入",
  auto_late_seat: "自动读取途中换席迟到不交付",
  auto_late_resync: "自动读取期间掉线并重新同步，旧读取不能继续签发",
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
  device_connection_render: "四步进度只用当前设备回执完成，私测正文限本人设置，取消后清除",
  studio_async_edits: "本机保存使用点击时内容，迟到成功与冲突不覆盖等待期间新编辑",
  studio_revoke_order: "先等待本机收尾再撤服务器，本机失败仍撤服务器权限",
  binding_revoke_cancel: "撤销在途停止等待不能提前解锁，完成后设备控件恢复",
  binding_revoke_remote_failure: "远端撤销失败后忙碌结束但保留撤销能力，不假装成功",
  binding_revoke_changed: "本机收尾期间绑定已更换，仍只撤销点击时的版本，刷新但不重发",
  binding_device_auto_busy: "设备操作完成时自动接入仍忙碌，不提前解锁设备按钮",
  studio_bind_profile: "页面先取得本席配置肯定回执再bind与activate，编辑区人格不参与",
  studio_bind_conflict: "页面配置冲突不绑定连接或采用档案",
  agent_seat_without_receipt: "没有本页激活回执，Agent状态不能创建当前桌面的就绪或采用关联",
  agent_seat_changed: "同页同grant离A进B后不显示A的采用版，B本席撤销不能清理A槽位",
  agent_seat_instance_changed: "Agent实例变化后旧本页本席关联失效",
  agent_seat_cancel_test: "停止等待私测不丢失本席撤销权，不恢复旧绿勾也不再发私测",
  agent_seat_late_changed: "激活期间换席，迟到成功不能关联新席位",
  agent_seat_late_cancelled: "激活期间取消，迟到成功不能重建本席关联",
  agent_seat_legacy_bound: "无档案旧路径经本页肯定激活后仍可私测和撤销",
  studio_stale_check_revoke: "真实stale快照隐藏采用版但保留关联，check原版后仍先本机撤销",
  studio_stale_direct_revoke: "真实stale期间可直接撤销已知本席，仍先本机收尾再撤token",
  studio_stale_stop_check: "停止只读检查保留原席归属，核验前撤下就绪，随后只检查原助手",
  binding_outage_regrant: "助手更换实例后网页只补授权，不能重接模型、清理或假装接管旧席",
  ordinary_no_device: "普通接入无设备就绪时零远端绑定零下载",
  ordinary_no_approval: "普通接入未批准来源时零远端绑定零下载",
  ordinary_no_scope: "普通接入未确认公开范围时零远端绑定零下载",
  ordinary_no_consent: "普通接入未勾选本人同意时零远端绑定零下载",
  ordinary_success: "普通接入成功零下载且不把设备私测设为前置",
  ordinary_help_connected: "UX-LIVE-001：正常手动接入优先显示当前连接，撤销后仍禁止自动重试",
  ordinary_help_disconnect_click: "掉线立即撤下接入帮助，恢复座位后等待牌桌确认绑定",
  ordinary_help_host_only: "UX-LIVE-001：只有host_seen和本机活动槽位，没有本页回执不显示接入成功",
  ordinary_help_unapproved: "UX-LIVE-001：来源未批准不沿用接入成功帮助",
  ordinary_help_stale: "UX-LIVE-001：已过期检查不沿用接入成功帮助",
  ordinary_help_disconnected: "UX-LIVE-001：牌桌断线不沿用接入成功帮助",
  ordinary_help_agent_disconnected: "UX-LIVE-001：本机连接已断开不沿用接入成功帮助",
  ordinary_help_unknown: "UX-LIVE-001：本机接入未知不显示接入成功帮助",
  ordinary_help_cleanup: "UX-LIVE-001：本机清理未确认不显示接入成功帮助",
  ordinary_help_stopped: "助手异常停用后，仅原席显示明确原因，不能用失败通知取得控制权或自动重试",
  ordinary_help_unbound: "UX-LIVE-001：远端绑定已撤销而本机残留不显示接入成功帮助",
  ordinary_help_replaced: "同席换发绑定后不沿用本机就绪、用量或快捷提问，仍可清理原任务",
  ordinary_help_resync: "牌桌失联清空用量和快捷提问，只有新视图证明同一绑定才恢复",
  table_stale_controls: "失联期间不允许接入、恢复、开 AI 或启用通知，仍允许关 AI 和停止通知",
  ordinary_help_material: "UX-LIVE-001：只有本席材料通过不显示接入成功帮助",
  ordinary_help_busy: "UX-LIVE-001：检查仍在进行不沿用接入成功帮助",
  ordinary_disk_profile: "普通接入读取磁盘档案，无需先打开工作室",
  ordinary_stale_profile: "普通接入读取最新磁盘版，不采用旧页面缓存或未保存编辑",
  ordinary_review_same: "工作室核对的版本仍为最新版时，按本机已存档案接入",
  ordinary_review_version: "核对后另一页保存了内容相同的新版本，不配置不绑定",
  ordinary_review_other: "核对后同版号的另一档案不得接入",
  ordinary_review_content: "核对后同版同档案内容不一致也停止",
  ordinary_review_missing: "核对后档案消失不能静默降到默认搭档",
  ordinary_review_release: "取消版本限制清除本席同意，重新确认后可以采用新保存版",
  ordinary_profile_unavailable: "普通接入遇档案读取失败，零配置零绑定不降级",
  ordinary_cancel_read: "普通接入取消档案读取，迟到结果不配置或绑定",
  ordinary_changed_read: "普通接入读取期间换席，迟到结果不交付新席",
  ordinary_failure: "普通激活失败零下载且保留可撤销的表端绑定",
  ordinary_manual: "明确高级下载不调用Agent也不配置工作室档案",
  ordinary_manual_occupied: "高级下载遇本机占用或清理未知也不得重新签发",
  ordinary_unknown: "绑定回执未知且投影仍未绑定时可撤销但不可重复签发",
  ordinary_missing_id: "绑定回执缺少绑定 ID，不交给本机，保留撤销入口",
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
  let blobs = 0, downloads = 0, modelBinding = null;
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
  node("seat-exit").showModal = function () { this.open = true; };
  node("seat-exit").close = function () { this.open = false; };
  function confirmDeparture() {
    assert.equal(node("seat-exit").open, true);
    assert.equal(node("exit-confirm").disabled, false);
    node("exit-confirm").listeners.click[0]();
  }
  // Real fetch JSON is created in the page realm; do not inject Node prototypes
  // into the browser's strict plain-data boundary.
  const response = (body) => ({ ok: true, status: 200,
    json: async () => vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(body))})`, context) });
  const context = vm.createContext({
    TokenGoldPlay: require("../web/table/table-experience.js"),
    document: { getElementById: node, documentElement: { dataset: {} },
      addEventListener(event, listener, capture) {
        assert.ok(event === "click" || event === "focusin");
        assert.equal(typeof listener, "function");
        assert.equal(Boolean(capture), event === "click");
      },
      createElement: (tag) => { assert.equal(tag, "a"); return { click() { downloads++; } }; } },
    window: { addEventListener(event, handler) { if (event === "offline") this.offline = handler; } },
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
      if (route === "/api/model/unbind") {
        modelBinding = null;
        return response({ ok: true });
      }
      if (route === "/api/model/bind") {
        modelBinding = { state: "awaiting_host", seat_id: "seat-old", binding_id: "fixture-binding" };
        return response({ ok: true, binding: scenario === "ordinary_missing_id" ? {seat_id:"seat-old"} : modelBinding, connection: {
          schema: "tokengame.model-connection.v1", model_token: "m".repeat(43), table_origin: "http://127.0.0.1:7802",
        } });
      }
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
    TextEncoder, AbortController, AbortSignal, crypto: webcrypto, Intl, console, setTimeout, clearTimeout,
    setInterval() { intervals += 1; return intervals; }, clearInterval() {},
  });
  const sourcePath = path.join(root, "web/table/table.js");
  const rulesSource = fs.readFileSync(path.join(root, "web/table/ai-profile-rules.js"), "utf8");
  vm.runInContext(fs.readFileSync(path.join(root, "src/shared/game-catalog.js"), "utf8"), context);
  vm.runInContext(rulesSource, context);
  const script = new vm.Script(fs.readFileSync(sourcePath, "utf8"), {
    filename: sourcePath,
    importModuleDynamically: async (specifier) => {
      if (specifier === "/ai-studio.mjs") {
        const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, "web/table/ai-studio.mjs"), "utf8"), { context });
        await module.link((dependency) => {
          assert.equal(dependency, "./ai-profile-rules.js");
          return new vm.SourceTextModule(rulesSource, { context });
        });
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
  // 正常轮询的本席投影与签发回执分别交付。未知回执用例保留旧的未绑定画面。
  context.confirmFixtureView = () => {
    if (scenario === "ordinary_unknown" || !run("state.view")) return;
    context.fixtureConnection = modelBinding ? { ...modelBinding } : { state: "unbound", binding_id: null, seat_id: "seat-old" };
    run("state.view.viewer_seat_id = state.seatId; state.view.model_connection = fixtureConnection");
  };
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
    // 下文的接入用例用受控投影替代悬挂的 /api/view。
    if (scenario.startsWith("ordinary_") || scenario.startsWith("leave_") || scenario.startsWith("auto_") ||
      scenario.startsWith("studio_") || scenario.startsWith("agent_seat_") || scenario.startsWith("recovery_") ||
      scenario.startsWith("binding_")) run('setConnState("connected", "已连接", 1)');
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
    if (scenario === "table_stale_controls") {
      context.bootstrapView = readyView(run("state.seatId"), true);
      run(`state.view = bootstrapView;
        refresh = async () => {};
        let localReads = 0;
        agentConnection = { snapshot: () => ({ state:"authorized", approved:true, seat:"inactive",
          deviceDriverReady:true, autoSeatBinding:true }), readProfile:async()=>{localReads++;return null;} };
        setConnState("connected","已连接",1);
        wakeControls.acceptView(wakeControls.viewTicket(), state.view);
        wakeControls.setConsent(true);`);
      assert.equal(node("modelWakeStart").disabled, false, "有效投影可开启");
      assert.equal(node("model-recover-seat").disabled, false);
      const before = requests.length;
      run('state.view.seats[0].ai.mode = "OFF"; window.offline()');
      assert.equal(node("ai-toggle").inert, true);
      assert.equal(node("model-recover-seat").disabled, true);
      assert.equal(node("model-unbind").disabled, false, "仍可撤销");
      assert.equal(node("modelWakeStart").disabled, true);
      assert.equal(node("modelWakeConsent").disabled, true);
      assert.equal(run("state.disconnected"), false, "未用模拟断开标记替代真实断网");
      assert.throws(() => run('postWake("/api/model/wake/start", {})'), /table_view_stale/);
      await run("recoverModelSeat()");
      const toggle = node("ai-toggle").listeners.click[0];
      const blocked = toggle();
      assert.equal(actionGates.length, 0);
      await blocked;
      assert.equal(node("ai-toggle").inert, true);
      run(`let started = 0, retried = 0, stopped = 0;
        wakeControls.start = () => started++;
        wakeControls.retry = () => retried++;
        wakeControls.stop = () => stopped++;
        const originalSnapshot = wakeControls.snapshot.bind(wakeControls);
        let wakeState = "start_unknown";
        wakeControls.snapshot = () => ({ ...originalSnapshot(), ui_state:wakeState, can_retry:true, can_stop:true });
        renderModelWake();`);
      node("modelWakeForm").listeners.submit[0]({preventDefault(){}});
      assert.equal(node("modelWakeRetry").disabled, true);
      node("modelWakeRetry").listeners.click[0]();
      assert.equal(run("started + retried"), 0);
      run('wakeState = "stop_unknown"; renderModelWake()');
      assert.equal(node("modelWakeRetry").disabled, false);
      assert.equal(node("modelWakeStop").disabled, false);
      node("modelWakeStop").listeners.click[0]();
      node("modelWakeRetry").listeners.click[0]();
      assert.equal(run("stopped === 1 && retried === 1"), true);
      run(`state.view.model_connection = {state:"unbound", binding_id:null, seat_id:state.seatId};
        state.view.seats[0].ai.mode = "ON";
        el("model-consent").checked = true;
        renderModelConnection(state.view)`);
      assert.equal(node("model-connect-seat").disabled, true);
      assert.equal(node("model-bind-download").disabled, true);
      await run("maybeAutoConnectSeat()");
      await run("bindModelSeat()");
      await run("bindModelSeat({manualDownload:true})");
      assert.equal(run("localReads"), 0);
      assert.equal(requests.length, before);
      run('setConnState("connected","已连接",1)');
      assert.equal(node("model-connect-seat").disabled, false);
      assert.equal(run("autoSeatEligible()"), true);
      run('setConnState("syncing","正在重新同步")');
      assert.equal(node("ai-toggle").inert, false, "掉线仍可关 AI");
      const off = toggle();
      assert.equal(requests.at(-1).body.params.mode, "OFF");
      run('setConnState("connected","已连接",1)');
      assert.equal(node("ai-toggle").disabled, true, "同步成功不能解开在途请求");
      actionGates[0].resolve(response({ ok:true }));
      await off;
      assert.equal(node("ai-toggle").disabled, false);
      // The last connected frame is still painted when the poller stops.
      // Test the handler's check separately from the inert offline button.
      run('state.view.seats[0].ai.mode = "OFF"; stopPolling()');
      assert.equal(run("modelViewCurrent()"), false);
      assert.equal(node("ai-toggle").inert, false);
      assert.equal(node("conn-state").dataset.state, "connected");
      const staleStart = toggle();
      assert.equal(actionGates.length, 1, "旧画面上的开关不得在停轮询后重新开启 AI");
      await staleStart;
      assert.equal(requests.length, before + 1);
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
        companion: { host: "codex", sourceSessionLabel: "仅本人可见的联调会话",
          settings: { source: "bound_session", model: "连接时模型", reasoning_effort: "high" } },
        connection_id: "PRIVATE_CONTROL_ID", test_id: "PRIVATE_TEST_ID" };
      run("agentConnection = { snapshot: () => agentView }; renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 4);
      assert.equal(node("agent-progress-label").textContent, "4 / 4");
      assert.equal(node("agent-step-ai").dataset.state, "pass");
      assert.equal(node("agent-detail-host").textContent, "Codex");
      assert.equal(node("agent-detail-source").textContent, "仅本人可见的联调会话");
      assert.equal(node("agent-detail-model-label").textContent, "本次响应模型");
      assert.equal(node("agent-detail-model").textContent, "fake");
      assert.equal(node("agent-detail-effort").textContent, "载体未报告");
      assert.equal(node("agent-detail-latency").textContent, "12 毫秒");
      assert.equal(node("agent-test-ai").disabled, false);
      assert.match(node("agent-seat-status").textContent, /不计入设备进度.*尚未接入本席/);
      assert.equal(node("agent-test-reply").textContent, context.agentView.privateTest.text);
      assert.equal(node("agent-test-sent").textContent, "");
      assert.match(node("agent-test-meta").textContent, /12 毫秒.*不等于实战验收/);
      assert.equal(node("agent-private-result").hidden, false);
      assert.doesNotMatch(node("agent-feedback").textContent, /我准备好了/);
      const machine = JSON.parse(run("window.render_game_to_text()")).agent_connection;
      assert.equal(machine.device_ai_ready, true);
      assert.equal(machine.ai_ready, false);
      assert.doesNotMatch(JSON.stringify(machine), /PRIVATE_|connection_id|test_id|我准备好了|仅本人可见的联调会话/);
      assert.equal(node("timeline").textContent, "");
      context.agentView = { ...context.agentView, privateTest: { ...context.agentView.privateTest, scope: "seat" } };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 3, "席位测试不能代替设备的本次响应回执");
      assert.equal(node("agent-detail-model").textContent, "连接时模型");
      assert.equal(node("agent-detail-effort").textContent, "high");
      assert.equal(node("agent-detail-provider-row").hidden, true);
      assert.doesNotMatch(node("agent-detail-latency").textContent, /毫秒/);
      assert.equal(node("agent-step-ai").dataset.state, "pending");
      context.agentView = { ...context.agentView, deviceAiReady: false, privateTest: null };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 3, "未做可选私测也已完成必要连接");
      assert.equal(node("agent-step-ai").dataset.state, "pending", "三步连接完成不能伪造私测通过");
      assert.equal(node("agent-test-ai").disabled, false);
      assert.equal(node("agent-private-result").hidden, true);
      assert.equal(node("agent-test-reply").textContent, "");
      assert.equal(node("agent-test-meta").textContent, "");
      assert.equal(node("agent-copy-reply").disabled, true);
      const beforeFailure = context.agentView;
      context.agentView = { ...beforeFailure, state: "error", approved: false, deviceDriverReady: false,
        setup: { step: 4, passed: 2 }, error: "未收到有效的 AI 私测回执。" };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 2);
      assert.equal(node("agent-status-chip").textContent, "AI 测试未完成");
      assert.equal(node("agent-detail-source").textContent, "等待连接");
      assert.equal(node("agent-detail-model").textContent, "等待连接");
      assert.equal(node("agent-detail-latency").textContent, "未收到有效回复");
      assert.equal(node("agent-step-driver").dataset.state, "pending");
      assert.match(node("agent-step-driver:small").textContent, /上次已接通/);
      assert.equal(node("agent-step-ai").dataset.state, "error");
      assert.equal(node("agent-connect").textContent, "重新连接载体");
      assert.equal(node("agent-connect").disabled, false);
      assert.equal(node("agent-test-ai").disabled, true);
      context.agentView = { ...beforeFailure, state: "error", deviceDriverReady: false, setup: { step: 4, passed: 0 } };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 0);
      assert.doesNotMatch(node("agent-feedback").textContent, /授权仍有效/);
      assert.equal(node("agent-connect").textContent, "连接我的 AI");
      context.agentView = beforeFailure;
      context.agentView = { ...context.agentView, state: "idle", approved: false,
        reachable: false, deviceDriverReady: false, deviceAiReady: false, privateTest: null };
      run("renderAgentConnection(agentView)");
      assert.equal(node("agent-progress").value, 0);
      assert.equal(node("agent-test-ai").disabled, true);
      assert.doesNotMatch(node("agent-test-reply").textContent, /我准备好了/);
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
      const readHeld = ['recovery_late_cancel', 'recovery_late_seat', 'recovery_late_resync', 'recovery_leave_read'].includes(scenario);
      const resumeHeld = ['recovery_leave_resume', 'recovery_double'].includes(scenario);
      const view = readyView('seat-old');
      view.room = { hand_index: 1 };
      if (scenario === 'recovery_wrong_seat') view.seats[0].seat_id = 'different-seat';
      if (scenario === 'recovery_no_scope') view.seats[0].public_scope_confirmed = false;
      context.recoveryView = view;
      context.window.location = { origin: TABLE_ORIGIN };
      node('local-choice').showModal = function () { this.open = true; sequence.push("confirm"); };
      node('local-choice').close = function () { this.open = false; };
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
          return response({ ok: true, binding: { seat_id: 'seat-old', binding_id: scenario === 'recovery_wrong_binding' ? 'wrong' : 'fixture-binding' },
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
      if (scenario === "recovery_from_table") {
        run(`initialSeatBindingId=state.view.model_connection.binding_id;
          sessionEntry={instance:"secondary",ticket:"",fromHistory:true};
          Object.assign(recoveryStatus,{state:"idle",approved:false,canDisconnect:false,seat:"unknown"});
          agentConnection.authorize=async options=>{
            if (!options.recoverSeat) throw new Error("missing_recovery");
            recoveryAuthorize();
            Object.assign(recoveryStatus,{state:"authorized",approved:true,canDisconnect:true,seat:"in_use"});
          };`);
      }
      run('renderModelConnection(state.view)');
      if (['recovery_wrong_seat', 'recovery_no_scope'].includes(scenario)) {
        assert.equal(node('companion-recheck').hidden, true);
        assert.equal(node('model-recover-seat').hidden, true);
      }
      else assert.equal(node('model-recover-seat').hidden, false);
      if (scenario === 'recovery_from_table') {
        assert.equal(node("companion-recheck").hidden, false);
        assert.equal(node("companion-recheck-button").textContent, "恢复本席 AI");
        assert.match(node("companion-recheck-note").textContent, /仍可能发言并消耗额度/);
        run("state.view.model_connection.binding_id='replacement';renderModelConnection(state.view)");
        assert.equal(node("companion-recheck").hidden, true);
        node("companion-recheck-button").listeners.click[0]();
        assert.deepEqual(sequence, []);
        run("state.view.model_connection.binding_id=initialSeatBindingId;renderModelConnection(state.view)");
      }
      const recovering = scenario === 'recovery_from_table' ? node("companion-recheck-button").listeners.click[0]() : run('recoverModelSeat()');
      const beforeHandoff = run("state.viewGeneration");
      if (!["recovery_wrong_seat","recovery_no_scope","recovery_occupied"].includes(scenario)) {
        assert.equal(node("local-choice").open,true);
        assert.match(node("local-message").textContent,/旧窗口.*宿主额度/);
        assert.deepEqual(sequence,["confirm"]);
        if (scenario === "recovery_prompt_seat") run("state.seatId='other-seat'");
        if (scenario === "recovery_prompt_resync") run("window.offline(); setConnState('connected','已连接',1)");
        if (scenario === "recovery_prompt_binding") run("state.view.model_connection.binding_id='other'");
        if (scenario === "recovery_prompt_busy") run("recoveryStatus.seatSlotOccupied=true");
        node(scenario==="recovery_cancel"?"local-cancel":"local-accept").listeners.click[0]();
        // Already closed. A synchronous reconnect can precede the promise continuation.
        if (scenario === "recovery_click_resync") {
          assert.equal(node("local-choice").open,false);
          run("window.offline(); setConnState('connected','已连接',1)");
          assert.equal(run("state.viewGeneration"),beforeHandoff);
        }
        if (scenario.startsWith("recovery_prompt_")) {
          assert.equal(node("local-accept").disabled,true);
          assert.equal(node("local-change").hidden,false);
          node("local-cancel").listeners.click[0]();
        }
        assert.equal(node("local-choice").open,false);
      }
      if (readHeld || resumeHeld) {
        await entered.promise;
        assert.equal(node('agent-connect').disabled, true);
        assert.equal(node('agent-cancel').hidden, false);
      }
      if (scenario === 'recovery_double') await run('recoverModelSeat()');
      if (scenario === 'recovery_late_cancel') node('agent-cancel').listeners.click[0]();
      if (scenario === 'recovery_late_seat') run("state.seatId='new-seat'");
      if (scenario === 'recovery_late_resync') run("window.offline(); setConnState('connected','已连接',1)");
      let leaving;
      if (scenario.startsWith('recovery_leave_')) {
        leaving = node('leave-btn').listeners.click[0]();
        confirmDeparture();
        if (scenario === 'recovery_leave_read') {
          await leaving;
          assert.equal(run('state.sessionToken'), null);
        } else {
          await tick();
          assert.equal(sequence.includes('leave'), false, 'local transfer must settle before invalidating table token');
        }
      }
      gate.resolve(); await recovering; await leaving;
      if (['recovery_success', 'recovery_from_table', 'recovery_double', 'recovery_material'].includes(scenario)) {
        assert.equal(node("companion-recheck").hidden, true);
        assert.deepEqual(sequence, ['confirm', 'authorize', 'recover', 'resume']);
        assert.equal(run('agentUiView().driverReady'), scenario !== 'recovery_material');
        assert.equal(run('agentSeatBinding.profileRevision'), 2);
        assert.match(node('model-connection-feedback').textContent, scenario === 'recovery_material' ? /材料控制已恢复.*不能视为 AI 已就绪/ : /控制已恢复.*没有重新测试/);
        assert.equal(node('model-recover-seat').hidden, true);
        assert.equal(node('companion-title').textContent, scenario === 'recovery_material' ? '我的搭档' : '搭档已接回');
        if (scenario === 'recovery_from_table') {
          run("state.view.room.hand_index++; renderModelConnection(state.view)");
          assert.equal(node('companion-title').textContent, '我的搭档');
          run("state.view.room.hand_index--; state.view.model_connection.binding_id='other'; renderModelConnection(state.view)");
          assert.equal(node('companion-title').textContent, '我的搭档');
          assert.deepEqual(sequence, ['confirm', 'authorize', 'recover', 'resume']);
        }
      } else {
        assert.notEqual(node('companion-title').textContent, '搭档已接回');
        assert.equal(run('agentSeatBinding'), null);
        assert.equal(run('agentUiView().driverReady'), false);
      }
      if (scenario === 'recovery_cancel' || scenario.startsWith('recovery_prompt_')) assert.deepEqual(sequence, ['confirm']);
      if (scenario === "recovery_click_resync") {
        assert.deepEqual(sequence, ['confirm']);
        assert.equal(run("state.viewGeneration"),beforeHandoff,"过期同意不得暂停原控制");
      }
      if (['recovery_wrong_seat', 'recovery_no_scope', 'recovery_occupied'].includes(scenario)) assert.deepEqual(sequence, []);
      if (['recovery_approval', 'recovery_old_agent'].includes(scenario)) assert.deepEqual(sequence, ['confirm', 'authorize']);
      if (['recovery_wrong_binding', 'recovery_wrong_origin', 'recovery_late_cancel', 'recovery_late_seat', 'recovery_late_resync'].includes(scenario)) {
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
      context.window.confirm = () => { throw Error('unexpected blocking prompt'); };
      const fetchBefore = context.fetch;
      context.fetch = async (route, options) => {
        const body = JSON.parse(options.body);
        if (route === "/api/model/bind" && scenario === "leave_pending_bind") { entered.resolve(); await gate.promise; }
        if (body.command === "seat.leave") {
          sequence.push("leave");
          assert.deepEqual(body.params, { expected_participation: "1.0.2" });
          if (scenario === "leave_new_hand") return response({ ok: false, code: "seat_participation_changed" });
          if (scenario === "leave_remote_failure") return response({ ok: false, code: "authority_unavailable" });
        }
        return fetchBefore(route, options);
      };
      run(`refresh=async()=>confirmFixtureView();
        state.view={seats:[{seat_id:state.seatId,is_viewer:true,participation_version:'1.0.2',public_scope_confirmed:true,ai:{mode:'ON',configuration:null}}],
          action_panel:{can_reveal:false},model_connection:{state:'unbound'}};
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
      if (scenario === "leave_new_hand") {
        run("delete state.view.seats[0].participation_version");
        const unchecked = handler();
        confirmDeparture();
        await unchecked;
        assert.match(node("global-error").textContent, /尚未取得最新座位信息/);
        assert.deepEqual(sequence, ["activate"]);
        run("state.view.seats[0].participation_version='1.0.2'");
      }
      const leaving = handler();
      if (scenario !== "leave_scope_decline") confirmDeparture();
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
      if (scenario === "leave_new_hand") run("state.view.seats[0].participation_version='2.1.2'");
      cleanupGate.resolve(); await leaving;
      await revoking;
      assert.deepEqual(sequence.filter(s => s !== "activate"), cleans ? ["revoke", "leave"] : ["leave"]);
      assert.equal(run("seatDeparture"), null);
      assert.equal(downloads, 0);
      if (scenario === "leave_remote_failure" || scenario === "leave_new_hand") {
        assert.equal(run("state.sessionToken"), "fixture-resumed-session");
        assert.notEqual(run("state.polling"), null);
        assert.equal(node("entry-view").hidden, true);
        if (scenario === "leave_new_hand") {
          assert.match(node("global-error").textContent, /离桌未生效.*本席 AI 已断开/);
          run("renderSeatControls(state.view);renderSeatControls(state.view)");
          assert.match(node("seat-change-error").textContent, /离桌未生效/);
          assert.equal(node("seat-change-error").hidden, false);
          run("state.view.seats[0].participation_version='2.0.2';renderSeatControls(state.view)");
          assert.equal(node("seat-change-error").hidden, true);
        } else assert.match(node("global-error").textContent, /authority_unavailable/);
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
        if (["auto_cancel", "auto_late_seat", "auto_late_resync"].includes(scenario)) { readEntered.resolve(); await readGate.promise; }
        if (scenario === "auto_failure") throw new Error("agent_profile_conflict");
      };
      context.activateAutomatic = () => { activations++; };
      run(`state.view={seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{mode:'ON',configuration:null}}],model_connection:{state:'unbound'}};
        refresh=async()=>confirmFixtureView();
        let autoAgent={state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,deviceDriverReady:true,autoSeatBinding:true,deviceConnection:true,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        agentConnection={snapshot:()=>autoAgent,cancel:()=>{},readProfile:async()=>{await readAutomatic();return null;},
          activateSeat:async(connection,options)=>{activateAutomatic();autoAgent={...autoAgent,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:options?.profileBinding?.revision??null};},
          revokeSeat:async()=>{autoAgent={...autoAgent,seat:'inactive',driverReady:false,canRevokeSeat:false};return true;}};`);
      const changes = {
        auto_no_reserve: "agentConnection.budgetIssue=()=> '当前助手不支持给提问留次数'",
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
      if (["auto_cancel", "auto_late_seat", "auto_late_resync"].includes(scenario)) {
        await readEntered.promise;
        if (scenario === "auto_cancel") await node("agent-cancel").listeners.click[0]();
        else if (scenario === "auto_late_resync") run("window.offline(); setConnState('connected','已连接',1)");
        else run("returnToEntry(''); enterTable({session_token:'session-b',seat_id:'seat-b',connection_id:'connection-b'})");
        readGate.resolve();
      }
      await pending;
      if (scenario === "auto_no_reserve") {
        assert.match(node("model-connection-help").textContent,/不支持给提问留次数/);
        run("el('model-consent').checked=true; renderModelConnection(state.view)");
        assert.equal(node("model-connect-seat").disabled,true);
        await run("bindModelSeat()");
        run("agentConnection.budgetIssue=()=>'';renderModelConnection(state.view)");
        assert.equal(node("model-connect-seat").disabled,false);
        assert.equal(run("automaticSeatPhase()"),"stopped");
        run("el('model-consent').checked=false");
        await run("maybeAutoConnectSeat()");
      }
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
          avatar: scenario === "auto_profile" ? "AI" : "我的 AI", maxPublicPerHand: 6, responseTimeoutMs: 25000 });
        assert.equal(run("agentUiView().driverReady"), true);
      }
      if (scenario === "auto_profile") {
        assert.equal(node("ai-profile-persona").value, "UNSAVED_PRIVATE");
        assert.equal(run("agentUiView().seatProfileRevision"), 2);
      }
      if (scenario === "auto_unbind") await node("model-unbind").listeners.click[0]();
      if (["auto_failure", "auto_cancel", "auto_unbind", "auto_late_resync"].includes(scenario)) {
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
      const reviewed = scenario.startsWith("ordinary_review_");
      const profileCase = reviewed || ["ordinary_disk_profile", "ordinary_stale_profile"].includes(scenario);
      const stoppedRead = ["ordinary_profile_unavailable", "ordinary_cancel_read", "ordinary_changed_read"].includes(scenario);
      context.readOrdinaryProfile = async () => {
        reads++; readEntered.resolve();
        if (scenario === "ordinary_profile_unavailable") throw Object.assign(new Error("profile read failed"), {code:"agent_state_unavailable"});
        if (["ordinary_cancel_read", "ordinary_changed_read"].includes(scenario)) await readGate.promise;
      };
      context.activate = () => { activations++; };
      context.refreshFixture = () => { refreshes++; };
      run(`state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:null}}],model_connection:{state:'unbound'}};
        refresh = async () => {refreshFixture(); confirmFixtureView();};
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
        if (scenario === "ordinary_stale_profile") run("state.profileLoaded=true; state.savedProfile=JSON.parse(JSON.stringify(diskProfile)); state.savedProfile.revision=1; state.savedProfile.content.global.name='OLD_NAME';");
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
      if (reviewed) {
        run("state.profileLoaded=true; state.savedProfile=JSON.parse(JSON.stringify(diskProfile)); renderStudioVersions()");
        assert.equal(node("model-reviewed-option").hidden,false);
        assert.match(node("model-reviewed-label").textContent,/第 2 版/);
        node("model-consent").checked=true;
        node("model-reviewed").checked=true;
        node("model-reviewed").listeners.change[0]();
        assert.equal(node("model-consent").checked,false);
        if (scenario === "ordinary_review_version") run("diskProfile.revision=3");
        if (scenario === "ordinary_review_other") run("diskProfile.profile_id='00000000-0000-4000-8000-000000000091'");
        if (scenario === "ordinary_review_content") run("diskProfile.content.global.persona='CHANGE_PRIVATE'");
        if (scenario === "ordinary_review_missing") run("diskProfile=null");
        if (scenario === "ordinary_review_release") {
          node("model-consent").checked=true;
          node("model-reviewed").checked=false;
          node("model-reviewed").listeners.change[0]();
          assert.equal(node("model-consent").checked,false);
          assert.equal(node("model-connect-seat").disabled,true);
          run("state.savedProfile.revision=1");
        }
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
      if (reviewed && !["ordinary_review_same","ordinary_review_release"].includes(scenario)) {
        assert.equal(reads,1);
        assert.equal(bindingCalls.length,0);
        assert.equal(activations,0);
        assert.equal(sent.some(r=>r.body.command==="ai.configure"),false);
        assert.equal(run("modelBindingResidual"),null);
        assert.equal(run("state.savedProfile.revision"),2);
        assert.equal(run("state.studioConflict"),true);
        assert.equal(node("ai-profile-persona").value,"UNSAVED_PRIVATE");
        assert.equal(node("model-consent").checked,false);
        assert.equal(node("model-reviewed").checked,true);
        assert.equal(node("model-connect-seat").disabled,true);
        assert.match(node("model-connection-error").textContent,/已停止接入/);
        assert.doesNotMatch(JSON.stringify(sent),/PRIVATE|profile_id/);
      } else if (stoppedRead) {
        assert.equal(reads, 1); assert.equal(bindingCalls.length, 0); assert.equal(activations, 0);
        assert.equal(sent.some(r => r.body.command === "ai.configure"), false);
        assert.equal(run("modelBindingResidual"), null);
        assert.equal(run("state.savedProfile"), null, "迟到或失败读取不得更新当前页缓存");
        assert.equal(node("ai-profile-persona").value, "UNSAVED_PRIVATE");
      } else if (scenario.startsWith("ordinary_no_") || scenario === "ordinary_manual_occupied") {
        assert.equal(bindingCalls.length, 0); assert.equal(activations, 0);
        assert.equal(reads, 0);
      } else if (scenario === "ordinary_missing_id") {
        assert.equal(bindingCalls.length, 1);
        assert.equal(activations, 0);
        assert.equal(run("agentSeatBinding"), null);
        assert.equal(node("model-unbind").disabled, false);
        assert.match(node("model-connection-error").textContent, /无效/);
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
          const cached = scenario === "ordinary_review_same" ? 2 :
            reviewed || scenario === "ordinary_stale_profile" ? 1 : null;
          assert.equal(run("state.savedProfile?.revision ?? null"), cached,
            "座位读取档案不能推进工作室草稿的版本基线");
          assert.equal(run("state.profileLoaded"), reviewed || scenario === "ordinary_stale_profile", "自动上桌不能解锁覆盖式保存");
          if (reviewed) assert.equal(node("model-reviewed").checked,false);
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
            await run("refresh()"); // 远端解绑后的第一帧仍不得解除本机清理围栏。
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
        run("state.view.model_connection.state='host_seen'");
        if (scenario === "ordinary_help_stopped") {
          const count = requests.length;
          run(`ordinaryAgent={...ordinaryAgent,seat:"inactive",seatSlotOccupied:false,driverReady:false,
            canRevokeSeat:false,seatFailure:"AI 回复超时。请检查会话。"};
            renderAgentConnection(ordinaryAgent);renderAgentConnection(ordinaryAgent)`);
          assert.equal(node("companion-recheck").hidden, false);
          assert.match(node("companion-recheck-note").textContent, /回复超时/);
          assert.match(node("model-connection-state").textContent, /已停用/);
          assert.equal(run("agentSeatBinding"), null);
          assert.equal(run("agentUiView().canRevokeSeat"), false);
          run("state.view.model_connection.binding_id='another';renderModelConnection(state.view)");
          assert.equal(node("companion-recheck").hidden, true);
          assert.equal(node("companion-recheck-note").textContent, "");
          assert.equal(requests.length, count);
        }
        const checkUsage = ["ordinary_help_replaced", "ordinary_help_unbound", "ordinary_help_resync"].includes(scenario);
        if (checkUsage) {
          context.allowance = (await import("../web/table/ai-usage.mjs")).tableAllowance;
          run(`let meter, questionHand;
            state.view.room = {hand_index:2};
            state.view.hand = {hand_id:"hand-2",status:"active"};
            Object.assign(state.view.seats[0], {connected:true,in_hand:true,
              ai:{mode:"ON",hand_quota_remaining:5}});
            ordinaryAgent.seatUsage = {calls:2,hand_calls:1,hand_index:2,published:1,silent:1,
              discarded:0,unknown:0,skipped_mode:0,skipped_budget:0,
              policy:{mode:"standard",per_hand:3,per_session:30}};
            usagePanel = { tableAllowance:allowance, renderTable:cap=>meter=cap, render:()=>{} };
            reactions = { setDisabled:(_,hand)=>questionHand=hand };
            renderAgentConnection(ordinaryAgent)`);
          assert.equal(run("agentSeatBinding.bindingId"), "fixture-binding");
          assert.equal(run("questionHand"), "hand-2");
          assert.match(node("chat-guide").textContent, /问 AI/);
          assert.match(run("meter.label"), /本手余 2 次/);
          assert.equal(node("seat-usage-link").hidden, false);
        }
        const changes = {
          ordinary_help_host_only: "agentSeatBinding = null",
          ordinary_help_unapproved: "ordinaryAgent.approved = false",
          ordinary_help_stale: "ordinaryAgent = {...ordinaryAgent,state:'stale',approved:false}",
          ordinary_help_disconnected: "state.disconnected = true",
          ordinary_help_agent_disconnected: "ordinaryAgent = {...ordinaryAgent,state:'disconnected',approved:false,seat:'unknown',driverReady:false,canDisconnect:false}",
          ordinary_help_unknown: "ordinaryAgent = {...ordinaryAgent,seat:'unknown',driverReady:false,seatSlotOccupied:true}",
          ordinary_help_cleanup: "ordinaryAgent = {...ordinaryAgent,seat:'cleanup_pending',driverReady:false,seatSlotOccupied:true}",
          ordinary_help_unbound: "state.view.model_connection.state = 'unbound'",
          ordinary_help_replaced: "state.view.model_connection.binding_id = 'replacement'",
          ordinary_help_resync: "setConnState('syncing', '正在重新同步')",
          ordinary_help_material: "ordinaryAgent = {...ordinaryAgent,seat:'material_accepted_waiting_driver',driverReady:false}",
          ordinary_help_busy: "ordinaryAgent = {...ordinaryAgent,state:'checking',busy:true}",
        };
        if (changes[scenario]) run(changes[scenario]);
        if (checkUsage) {
          if (scenario !== "ordinary_help_resync") run("renderAgentConnection(ordinaryAgent)");
          assert.equal(run("agentUiView().seatUsage"), null);
          assert.equal(run("agentUiView().driverReady"), false);
          assert.equal(run("agentUiView().canRevokeSeat"), true);
          assert.equal(run("questionHand"), null);
          if (scenario === "ordinary_help_replaced") assert.match(node("chat-guide").textContent, /待核对/);
          else assert.equal(node("chat-guide").textContent, "");
          assert.equal(run("meter"), null);
          assert.equal(node("seat-usage-link").hidden, true);
          assert.equal(node("seat-usage-link").textContent, "");
          assert.equal(node("model-unbind").disabled, false);
        }
        const requestCount = requests.length;
        const attemptBefore = run("JSON.stringify(automaticSeatAttempt)");
        const connectedHelp = "本席 AI 已接入。游戏回复消耗宿主额度。";
        run("renderModelConnection(state.view)");
        if (["ordinary_help_connected", "ordinary_help_disconnect_click"].includes(scenario)) {
          assert.equal(node("model-connection-help").textContent, connectedHelp);
          assert.doesNotMatch(node("model-connection-help").textContent, /先撤销残留|明确手动接入/);
          run("selectWorkspace('game'); selectWorkspace('settings'); renderModelConnection(state.view)");
          assert.equal(node("model-connection-help").textContent, connectedHelp);
        } else {
          assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/);
          const expected = ["ordinary_help_disconnected","ordinary_help_resync"].includes(scenario) ? /等待|同步/
            : ["ordinary_help_replaced", "ordinary_help_unbound"].includes(scenario) ? /绑定不一致.*不会自动重试/
            : /本次自动接入已停止.*不会自动重试/;
          assert.match(node("model-connection-help").textContent, expected);
        }
        assert.equal(run("JSON.stringify(automaticSeatAttempt)"), attemptBefore, "显示不能改写取消状态");
        assert.equal(requests.length, requestCount, "显示和切页不触发接入请求");
        if (scenario === "ordinary_help_resync") {
          run('setConnState("connected","已连接",1)');
          assert.equal(run("questionHand"), "hand-2");
          assert.equal(node("chat-guide").hidden, false);
          assert.match(run("meter.label"), /本手余 2 次/);
          assert.equal(node("seat-usage-link").hidden, false);
          assert.equal(reads, 1);
          assert.equal(activations, 1);
          assert.equal(requests.length, requestCount);
        }
        if (scenario === "ordinary_help_disconnect_click") {
          const refreshesBefore = refreshes, intervalsBefore = intervals;
          assert.notEqual(run("state.polling"), null);
          await node("simulate-disconnect").listeners.click[0]();
          assert.equal(run("state.disconnected"), true);
          assert.equal(run("state.polling"), null);
          assert.doesNotMatch(node("model-connection-help").textContent, /本席 AI 已接入/,
            "掉线成功后立即撤下成功帮助，不能依靠已停止的轮询");
          assert.match(node("model-connection-help").textContent, /同步/);
          assert.equal(refreshes, refreshesBefore);
          await node("simulate-reconnect").listeners.click[0]();
          assert.equal(run("state.disconnected"), false);
          assert.notEqual(run("state.polling"), null);
          assert.match(node("model-connection-help").textContent, /同步/, "恢复座位回执不能证明 AI 绑定仍有效");
          run("setConnState('connected','已连接',1)");
          assert.equal(node("model-connection-help").textContent, connectedHelp, "核对新视图后恢复原绑定");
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
        refresh = async () => confirmFixtureView();
        state.savedProfile = {schema:'tokengold.ai.profile.v1',profile_id:'00000000-0000-4000-8000-000000000099',revision:1,
          content:{global:{name:'SAVED_NAME',avatar:'AI',persona:'PRIVATE'},games:{holdem:{identity:{name:null,avatar:null,persona:null},behavior:{mode:'default',max_public_speeches_per_hand:6,max_wait_ms:25000}}}}};
        let rawStaleView = {state:'authorized',approved:true,busy:false,reachable:true,seat:'inactive',canRevokeSeat:false,
          driverReady:false,aiReady:false,seatProfileRevision:null,profileRevision:1,deviceDriverReady:true,deviceAiReady:false,
          deviceConnection:true,hostState:'inactive',privateTest:null,checkedAt:1000,error:'',approvalUrl:null,canDisconnect:true};
        agentConnection = {snapshot: () => rawStaleView, readProfile:async()=>state.savedProfile,
          activateSeat:async () => {recordActivation(); rawStaleView = {...rawStaleView,seat:'active',driverReady:true,canRevokeSeat:true,seatProfileRevision:1};},
          check:async () => {recordCheck();
            rawStaleView = {...rawStaleView,state:'checking',busy:true,approved:false,seatProfileRevision:null}; renderAgentConnection(rawStaleView);
            rawStaleView = {...rawStaleView,state:'authorized',seat:'active',busy:false,approved:true,reachable:true,driverReady:true,seatProfileRevision:1,checkedAt:31001}; renderAgentConnection(rawStaleView);},
          revokeSeat:async () => {await localCleanup(); rawStaleView = {...rawStaleView,seat:'inactive',canRevokeSeat:false,seatSlotOccupied:false,seatProfileRevision:null}; return true;}};`);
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
      if (scenario === "studio_stale_stop_check") {
        const beforeCheck = requests.length;
        run(`rawStaleView = {...rawStaleView, state:'error', seat:'unknown', seatSlotOccupied:true, statusRetryPending:true};
          agentConnection.cancel = () => {
            rawStaleView = {...rawStaleView, state:'idle', busy:false, statusRetryPending:false};
            renderAgentConnection(rawStaleView);
          };
          renderAgentConnection(rawStaleView);`);
        assert.equal(node("companion-recheck").hidden, false);
        assert.match(node("companion-recheck-note").textContent, /自动核对.*仍可能发言/);
        assert.equal(node("agent-connect").textContent, "检查助手");
        run("rawStaleView = {...rawStaleView, state:'checking', busy:true}; renderAgentConnection(rawStaleView)");
        node("agent-cancel").listeners.click[0]();
        assert.equal(run("agentUiView().driverReady"), false);
        assert.equal(node("companion-recheck-button").textContent, "检查助手");
        await node("companion-recheck-button").listeners.click[0]();
        assert.equal(checks, 1);
        assert.equal(run("agentUiView().driverReady"), true);
        assert.equal(node("companion-recheck").hidden, true);
        assert.equal(requests.length, beforeCheck);
        assert.equal(run("automaticSeatPhase()"), "cancelled");
      }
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
        refresh = async () => confirmFixtureView();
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
          assert.doesNotMatch(node("agent-seat-status").textContent, /本席私测通过|本席 AI 已接入/,
            "换席立即撤下旧显示，不等待下一次Agent检查");
        } else if (scenario === "agent_seat_instance_changed") {
          run("agentConnection = {...agentConnection}");
        }
        run("renderAgentConnection(rawSeatView)");
      }
      if (scenario === "agent_seat_cancel_test") {
        run(`rawSeatView = {...rawSeatView,state:'testing',busy:true,approved:false,driverReady:false,aiReady:false};
          agentConnection.cancel = message => {
            rawSeatView = {...rawSeatView,state:'idle',seat:'unknown',busy:false,error:message};
            renderAgentConnection(agentUiView());
          };`);
        assert.equal(run("agentUiView().canRevokeSeat"),true);
        node("agent-cancel").listeners.click[0]();
        assert.equal(run("agentUiView().canRevokeSeat"),true);
        assert.equal(run("agentUiView().driverReady"),false);
        assert.match(node("agent-error").textContent,/可能.*计费|可能.*额度/);
        assert.equal(tested, 0);
        await node("model-unbind").listeners.click[0]();
        assert.equal(revoked, 1);
      } else if (scenario === "agent_seat_legacy_bound") {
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
        assert.doesNotMatch(node("agent-seat-status").textContent, /本席私测通过|本席 AI 已接入|本席材料已通过/);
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
      run("state.view = {seats:[{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true,ai:{configuration:{revision:3}}}],model_connection:{state:'unbound'}}; refresh = async () => confirmFixtureView();");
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
      context.replyText = JSON.stringify({ schema: "tokengold.ai.profile.v2",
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
      assert.equal(node("ai-studio-status").textContent, "");
      assert.equal(node("ai-profile-save").disabled, true);
      assert.equal(node("ai-profile-restore").disabled, true);
      assert.match(node("studio-draft-stale").textContent,/版本已变化.*重新读取.*编辑会保留/);
      run("let extraWrites=0; agentConnection.saveProfile = async()=>{ extraWrites++; }; agentConnection.readProfile = async()=>JSON.parse(replyText);");
      await run("runStudioAction('save')");
      assert.equal(run("extraWrites"),0);
      await run("runStudioAction('read')");
      assert.equal(node("studio-draft-stale").textContent,"");
      assert.equal(node("ai-profile-save").disabled,false);
      assert.equal(node("ai-profile-persona").value,"NEW_PRIVATE_PERSONA");

      // 写入已发出但等待被取消。即使旧请求稍后成功也不能认定当前草稿已落盘。
      const late = deferred(), dispatched = deferred();
      context.slowSave = () => { dispatched.resolve(); return late.promise; };
      run("agentConnection.saveProfile=slowSave; agentConnection.cancel=()=>{}");
      const cancelled = run("runStudioAction('save')");
      await dispatched.promise;
      for (const h of node("agent-cancel").listeners.click) h();
      late.resolve(run("({...JSON.parse(replyText),revision:2})"));
      await cancelled;
      assert.equal(run("state.savedProfile.revision"),1);
      assert.equal(node("ai-profile-save").disabled,true);
      assert.match(node("studio-draft-stale").textContent,/结果未确认/);
      run("agentConnection.saveProfile = async()=>{ extraWrites++; }; agentConnection.readProfile = async()=>({...JSON.parse(replyText),revision:2});");
      await run("runStudioAction('save')");
      assert.equal(run("extraWrites"),0);
      await run("runStudioAction('read')");
      assert.equal(run("state.savedProfile.revision"),2);
      assert.equal(node("ai-profile-save").disabled,false);
      assert.equal(node("ai-profile-persona").value,"NEW_PRIVATE_PERSONA");
      assert.equal(node("studio-draft-stale").hidden,true);
      assert.equal(localPreferences.size, 0);
    }
    if (["studio_revoke_order", "binding_revoke_cancel", "binding_revoke_remote_failure", "binding_revoke_changed"].includes(scenario)) {
      const gate = deferred(), entered = deferred();
      context.revokeSeat = () => { entered.resolve(); return gate.promise; };
      run(`let fixtureActivated = false;
        agentConnection = {readProfile:async()=>null, snapshot: () => ({approved:true,canRevokeSeat:fixtureActivated,busy:false,
          seat:fixtureActivated?'active':'inactive',driverReady:fixtureActivated,deviceDriverReady:true}), revokeSeat,cancel:()=>{},
          activateSeat:async () => {fixtureActivated = true;}};
        state.view = {seats: [{seat_id:state.seatId,is_viewer:true,public_scope_confirmed:true}], model_connection: {state:'unbound'}}; refresh = async () => {}`);
      node("model-consent").checked = true;
      await node("model-bind-form").listeners.submit[0]({ preventDefault() {} });
      if (scenario === "binding_revoke_changed") {
        run("state.view.model_connection = {state:'host_seen', binding_id:'binding-before'}");
      }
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
      const sent = [];
      let refreshes = 0;
      if (scenario === "binding_revoke_changed") {
        run("state.view.model_connection.binding_id = 'binding-after'");
        const original = context.fetch;
        context.fetch = async (route, options) => {
          if (route !== "/api/model/unbind") return original(route, options);
          sent.push(JSON.parse(options.body).expected_binding_id);
          return response({ ok:false, code:"model_binding_changed" });
        };
        context.refreshCheck = () => { refreshes++; };
        run("refresh = refreshCheck");
        node("model-consent").checked = true;
      }
      gate.resolve(true); await pending;
      assert.equal(run("modelBindingBusy"), false);
      assert.equal(node("agent-check").disabled, false);
      assert.equal(node("agent-connect").disabled, false);
      if (scenario === "binding_revoke_changed") {
        assert.deepEqual(sent, ["binding-before"]);
        assert.equal(refreshes, 1);
        assert.equal(node("model-consent").checked, false);
        assert.equal(run("state.view.model_connection.binding_id"), "binding-after");
        assert.match(node("model-connection-error").textContent, /权限已变化/);
      } else if (scenario === "binding_revoke_remote_failure") {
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
    if (scenario === "binding_outage_regrant") {
      const before = requests.length;
      context.lostView = readyView("seat-old");
      run(`state.view=lostView;
        let oldSlot={state:"available",busy:false,seat:"unknown",canDisconnect:false,seatSlotOccupied:true,
          approved:false,canRevokeSeat:false,reachable:true,driverReady:false,error:"",approvalUrl:null};
        const attempted=[];
        agentConnection={snapshot:()=>oldSlot,connect:async()=>attempted.push("connect"),
          authorize:async()=>attempted.push("authorize"), check:async()=>attempted.push("check")};
        renderAgentConnection(oldSlot);`);
      assert.equal(node("companion-recheck-button").textContent, "管理连接");
      assert.equal(node("agent-connect").textContent, "重新授权网页");
      assert.match(node("model-connection-help").textContent, /清理尚未确认.*重新授权网页.*断开本网页授权/);
      assert.equal(node("model-recover-seat").disabled, true);
      assert.equal(node("model-recovery-help").hidden, true);
      await node("agent-connect").listeners.click[0]();
      await run("connectDevice(true)");
      run(`oldSlot={...oldSlot, state:'error', canDisconnect:true, canRevokeSeat:true, reachable:false};
        renderAgentConnection(oldSlot);`);
      await node("agent-connect").listeners.click[0]();
      assert.equal(run("attempted.join(',')"), "authorize,check");
      assert.equal(requests.length, before);
      assert.equal(run("automaticSeatPhase()"), "cancelled");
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
    seats: [{ seat_id: seatId, is_viewer: true, participation_version: "1.0.2", public_scope_confirmed: true, leave_requested: false, ai: { mode: "ON" } }],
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
