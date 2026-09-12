"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");
const { cleanupAgentBrowser } = require("../test-support/agent-browser-cleanup.cjs");

const ORIGIN = "https://synthetic-cleanup.trycloudflare.com";
const LOCAL = "http://127.0.0.1:7810";
const STAGES = ["ordinary_ui_seat_unbind", "ordinary_ui_origin_disconnect", "ordinary_ui_device_disable", "isolated_context_and_popups_closed", "owned_browser_closed"];
const TEST_OPTIONS = { timeout: 2_000 };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

// 只模拟被调用的 Playwright 接口；没有网络、浏览器、产品或模型替身启动。
function fixture(options = {}, cleanupFunction = cleanupAgentBrowser) {
  const calls = [], allPages = [];
  const context = new EventEmitter(), browser = new EventEmitter();
  let connected = options.alreadyDisconnected !== true;
  let settingsClicks = 0;
  const seat = options.seat || { model_state: "unbound", agent: { seat: "inactive", driver_ready: false } };
  function timed(operation, settings) {
    assert.ok(settings?.timeout > 0 && settings.timeout <= 40, `${operation} has a finite remaining timeout`);
    calls.push(operation);
    options.onTimed?.(operation, settings.timeout);
  }
  function makePage(kind) {
    let closed = false;
    const waits = [];
    const page = {
      defaultTimeout: null, navigationTimeout: null,
      setDefaultTimeout(value) { this.defaultTimeout = value; },
      setDefaultNavigationTimeout(value) { this.navigationTimeout = value; },
      isClosed: () => closed,
      finishClose() { closed = true; },
      async close() { calls.push(`${kind}:close`); closed = true; },
      async goto(url, settings) {
        assert.equal(url, LOCAL);
        assert.equal(this.defaultTimeout, 40);
        assert.equal(this.navigationTimeout, 40);
        timed(`${kind}:goto`, settings);
      },
      waitForResponse(predicate, settings) {
        timed(`${kind}:response_wait`, settings);
        return new Promise((resolve) => waits.push({ predicate, resolve }));
      },
      async waitForFunction(_fn, _arg, settings) { timed(`${kind}:idle`, settings); },
      locator(selector) {
        return {
          async isEnabled(settings) { timed(`${kind}:${selector}:enabled`, settings); return true; },
          async textContent(settings) {
            assert.equal(selector, "#result");
            timed(`${kind}:result_text`, settings);
            return options.resultText ?? "已处理，可以关闭此页。";
          },
          async click(settings) {
            timed(`${kind}:${selector}:click`, settings);
            if (selector === "#nav-settings") {
              settingsClicks += 1;
              if (settingsClicks === 1 && options.settingsError) throw new Error("secret token must not escape");
              if (settingsClicks === 1 && options.lateSettings) return options.lateSettings.promise;
              if (settingsClicks === 1 && options.popup) context.emit("page", makePage("popup"));
            }
            if (selector === "#model-unbind") {
              reply(LOCAL, "/v1/seats/revoke", { cleanup_ok: options.cleanupOk !== false });
              reply(ORIGIN, "/api/model/unbind", {}, options.remoteStatus ?? 200);
            }
            if (selector === "#agent-disconnect") reply(LOCAL, "/v1/origin/disconnect", { cleanup_ok: true });
            if (selector === "device-button") reply(LOCAL, "/v1/local/device/disable", { ok: true });
          },
        };
      },
      getByRole(role, settings) {
        if (role === "button") {
          assert.equal(settings.name, "关闭设备连接");
          assert.equal(settings.exact, true);
          return this.locator("device-button");
        }
        assert.equal(role, "status");
        return { filter(filter) {
          assert.equal(filter.hasText, "已处理");
          return { async waitFor(settings) {
            timed(`${kind}:status_wait`, settings);
            return options.statusNever ? new Promise(() => {}) : undefined;
          } };
        } };
      },
    };
    function reply(origin, route, body, status = 200) {
      const response = {
        url: () => origin + route,
        request: () => ({ method: () => "POST" }),
        status: () => status,
        async json() {
          calls.push(`${kind}:response_json`);
          if (kind === "device" && options.bodyNever) return new Promise(() => {});
          if (kind === "device" && options.lateBody) return options.lateBody.promise;
          return body;
        },
      };
      for (const waiter of waits.splice(0)) {
        if (waiter.predicate(response)) waiter.resolve(response);
        else waits.push(waiter);
      }
    }
    allPages.push(page);
    return page;
  }
  const page = makePage("main");
  context.pages = () => allPages.filter((ownedPage) => !ownedPage.isClosed());
  context.newPage = async () => {
    calls.push("context:newPage");
    const created = makePage("device");
    context.emit("page", created);
    return created;
  };
  context.close = async () => {
    calls.push("context:close");
    if (options.contextNever) return new Promise(() => {});
    if (!options.contextLeavesPageOpen) for (const ownedPage of allPages) ownedPage.finishClose();
    context.emit("close");
  };
  browser.isConnected = () => connected;
  browser.close = async () => {
    calls.push("browser:close");
    if (options.browserNever) return new Promise(() => {});
    connected = false;
    for (const ownedPage of allPages) ownedPage.finishClose();
    browser.emit("disconnected");
  };
  return {
    calls, allPages, context, browser,
    run: () => cleanupFunction({ page, context, browser, origin: ORIGIN, localOrigin: LOCAL,
      seatAttempted: true, approved: true, timeoutMs: 40,
      readState: async ({ timeoutMs }) => {
        assert.ok(timeoutMs > 0 && timeoutMs <= 40);
        calls.push("readState");
        return calls.includes("main:#agent-disconnect:click") ? { agent: { approved: false } } : seat;
      },
    }),
  };
}

function entry(result, name) {
  assert.deepEqual(result.cleanup.map((item) => item.name), STAGES);
  return result.cleanup.find((item) => item.name === name);
}

test("正常清理保持端点回执、UI终态及非空关闭集合，并给新页/弹窗设置有限默认值", TEST_OPTIONS, async () => {
  const f = fixture({ popup: true });
  const result = await f.run();
  entry(result, STAGES[0]);
  assert.equal(result.cleanup.length, 5);
  assert.ok(result.cleanup.every((item) => item.outcome === "pass"));
  assert.equal(result.snapshots.length, 3);
  assert.equal(result.cleanup[0].details.seat_cleanup_ok, true);
  assert.equal(result.cleanup[1].details.origin_cleanup_ok, true);
  assert.equal(result.cleanup[2].details.device_ok, true);
  assert.equal(result.cleanup[3].details.closed_pages, 3);
  assert.equal(result.cleanup[4].details.connected_after, false);
  assert.equal(result.cleanup[4].details.process_graceful_exit, "unknown");
  assert.equal(f.allPages.length, 3);
  assert.ok(f.allPages.every((page) => page.defaultTimeout === 40 && page.navigationTimeout === 40 && page.isClosed()));
  assert.equal(f.context.listenerCount("page"), 0);
  assert.equal(f.context.listenerCount("close"), 0);
  assert.equal(f.browser.listenerCount("disconnected"), 0);
});

for (const [name, seat] of [
  ["model_state", { model_state: "host_seen", agent: { seat: "inactive", driver_ready: false } }],
  ["agent.seat", { model_state: "unbound", agent: { seat: "unknown", driver_ready: false } }],
  ["driver_ready", { model_state: "unbound", agent: { seat: "inactive", driver_ready: true } }],
]) test(`seat 判据 ${name} 单独失败，保留全部三个具体值且继续其余清理`, TEST_OPTIONS, async () => {
  const result = await fixture({ seat }).run();
  const failed = entry(result, STAGES[0]);
  assert.equal(failed.outcome, "fail");
  assert.equal(failed.code, "seat_cleanup_ui_not_confirmed");
  assert.equal(failed.details.model_state, seat.model_state);
  assert.deepEqual(failed.details.agent, seat.agent);
  assert.deepEqual(result.snapshots[0], { name: "seat_after_unbind", ...seat });
  assert.ok(result.cleanup.slice(1).every((item) => item.outcome === "pass"));
});

for (const [name, options, step] of [
  ["response.json", { bodyNever: true }, "device_response_json"],
  ["页面状态等待", { statusNever: true }, "device_status_wait"],
]) test(`设备 ${name} 永不返回，截止保留子步骤和去敏文案并继续关闭`, TEST_OPTIONS, async () => {
  const f = fixture({ ...options, resultText: "private token must never appear" });
  const result = await f.run();
  const failed = entry(result, STAGES[2]);
  assert.equal(failed.outcome, "fail");
  assert.equal(failed.code, "stage_timeout");
  assert.equal(failed.step, step);
  assert.equal(failed.details.device_status, 200);
  assert.equal(failed.details.result_text, "[非标准文案已隐藏]");
  assert.ok(!JSON.stringify(result).includes("private token"));
  assert.equal(f.calls.includes("device:close"), false);
  assert.ok(result.cleanup.slice(3).every((item) => item.outcome === "pass"));
});

test("context.close 永不返回也尝试 browser.close，不能反写 context 为通过", TEST_OPTIONS, async () => {
  const f = fixture({ contextNever: true });
  const result = await f.run();
  assert.equal(entry(result, STAGES[3]).code, "context_close_timeout");
  assert.equal(result.cleanup[3].outcome, "fail");
  assert.equal(result.cleanup[4].outcome, "pass");
  assert.equal(f.calls.filter((call) => call === "browser:close").length, 1);
  assert.ok(f.calls.indexOf("context:close") < f.calls.indexOf("browser:close"));
});

test("browser.close 永不返回不算关闭成功", TEST_OPTIONS, async () => {
  const result = await fixture({ browserNever: true }).run();
  assert.equal(entry(result, STAGES[4]).code, "browser_close_timeout");
  assert.equal(result.cleanup[4].outcome, "fail");
});

test("迟到的点击完成不会继续同 stage 的下一点击（不用固定 sleep）", TEST_OPTIONS, async () => {
  const late = deferred();
  const f = fixture({ lateSettings: late });
  const result = await f.run();
  assert.equal(entry(result, STAGES[0]).step, "settings_click");
  assert.equal(result.cleanup[0].code, "stage_timeout");
  const before = [...f.calls];
  late.resolve();
  await late.promise;
  await new Promise(setImmediate); // 排空迟到 Promise 的续体，不等待固定时长。
  assert.deepEqual(f.calls, before);
  assert.ok(!f.calls.includes("main:#model-unbind:click"));
});

test("迟到的设备响应体不会进入状态等待或追加清理快照", TEST_OPTIONS, async () => {
  const late = deferred();
  const f = fixture({ lateBody: late });
  const result = await f.run();
  assert.equal(entry(result, STAGES[2]).step, "device_response_json");
  const before = [...f.calls], snapshots = JSON.stringify(result.snapshots);
  late.resolve({ ok: true, secret: "do not save" });
  await late.promise;
  await new Promise(setImmediate);
  assert.deepEqual(f.calls, before);
  assert.equal(JSON.stringify(result.snapshots), snapshots);
  assert.ok(!f.calls.includes("device:status_wait"));
});

test("同 stage 的子操作共用累计截止，不会每步重新获得完整预算", TEST_OPTIONS, async () => {
  let now = 0;
  const source = fs.readFileSync(require.resolve("../test-support/agent-browser-cleanup.cjs"), "utf8");
  const sandbox = { module: { exports: {} }, performance: { now: () => now }, URL, setTimeout, clearTimeout };
  vm.runInNewContext(source, sandbox, { timeout: 200 });
  const remaining = [];
  const f = fixture({ onTimed(operation, timeout) {
    if (operation === "main:#nav-settings:click" && now === 0) { remaining.push(timeout); now += 25; }
    else if (operation === "main:idle" && now === 25) { remaining.push(timeout); now += 16; }
  } }, sandbox.module.exports.cleanupAgentBrowser);
  const result = await f.run();
  // VM 结果对象是另一 realm，先只比较原始值。
  assert.equal(result.cleanup.length, 5);
  assert.equal(result.cleanup[0].code, "stage_timeout");
  assert.equal(result.cleanup[0].step, "settings_idle");
  assert.deepEqual(remaining, [40, 15]);
  assert.ok(!f.calls.includes("main:#model-unbind:click"));
  assert.ok(result.cleanup.slice(1).every((item) => item.outcome === "pass"));
  assert.ok(f.calls.includes("context:close") && f.calls.includes("browser:close"));
});

test("回执失败和运行时异常如实返回，关闭阶段仍执行且不输出原始异常", TEST_OPTIONS, async () => {
  for (const [options, code] of [
    [{ cleanupOk: false }, "cleanup_receipt_not_confirmed"],
    [{ remoteStatus: 500 }, "remote_unbind_not_confirmed"],
    [{ settingsError: true }, "browser_operation_failed"],
  ]) {
    const f = fixture(options);
    const result = await f.run();
    assert.equal(entry(result, STAGES[0]).code, code);
    assert.ok(f.calls.includes("context:close") && f.calls.includes("browser:close"));
    assert.ok(!JSON.stringify(result).includes("secret token"));
  }
});

test("已断开的浏览器或仍未关闭的 page 不算普通清理成功", TEST_OPTIONS, async () => {
  const prior = await fixture({ alreadyDisconnected: true }).run();
  assert.equal(entry(prior, STAGES[3]).code, "context_prior_close_unconfirmed");
  assert.equal(prior.cleanup[4].code, "browser_prior_disconnect_unconfirmed");
  const open = await fixture({ contextLeavesPageOpen: true }).run();
  assert.equal(entry(open, STAGES[3]).code, "page_close_not_confirmed");
});

test("导入零副作用：不加载依赖、不设定时器、不创建浏览器或文件", TEST_OPTIONS, () => {
  const source = fs.readFileSync(require.resolve("../test-support/agent-browser-cleanup.cjs"), "utf8");
  const forbidden = [];
  const sandbox = { module: { exports: {} },
    require(name) { forbidden.push(`require:${name}`); throw new Error("unexpected dependency"); },
    setTimeout() { forbidden.push("timer"); throw new Error("unexpected timer"); },
    console: { log() { forbidden.push("console"); } },
  };
  vm.runInNewContext(source, sandbox, { timeout: 200 });
  assert.deepEqual(Object.keys(sandbox.module.exports), ["cleanupAgentBrowser"]);
  assert.equal(typeof sandbox.module.exports.cleanupAgentBrowser, "function");
  assert.deepEqual(forbidden, []);
});
