"use strict";

// 仅供隔离浏览器 QA 调用；导入不连接、不写文件、不启动浏览器。
// 每次 run 只包围一个异步原语，不能把多次点击藏进其回调。
const FAILURE_CODE = Symbol("cleanup_failure_code");
function failure(code) {
  return Object.assign(new Error(code), { [FAILURE_CODE]: code });
}

function stageBudget(timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  let ended = false;
  let step = "start";
  function remaining() {
    if (ended || performance.now() >= deadline) throw failure("stage_timeout");
    return Math.max(1, Math.ceil(deadline - performance.now()));
  }
  async function perform(label, operation, foreground) {
    if (foreground) step = label;
    let timer;
    try {
      const timeout = remaining();
      const value = await Promise.race([
        Promise.resolve().then(() => operation(remaining())),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(failure("stage_timeout")), timeout);
        }),
      ]);
      remaining();
      return value;
    } catch (error) {
      if (error?.name === "TimeoutError") throw failure("stage_timeout");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    run: (label, operation) => perform(label, operation, true),
    watch(label, operation) {
      const pending = perform(label, operation, false);
      // 响应等待先于点击登记；即使点击失败也不留下未处理拒绝。
      void pending.catch(() => {});
      return pending;
    },
    finish() { ended = true; },
    get step() { return step; },
  };
}

function safeState(value, allowed) {
  if (value === undefined) return "missing";
  if (value === null) return null;
  return allowed.includes(value) ? value : "unrecognized";
}

function seatState(state) {
  return {
    model_state: safeState(state?.model_state, ["unbound", "awaiting_host", "host_seen"]),
    agent: {
      seat: safeState(state?.agent?.seat, ["unknown", "inactive", "validating", "in_use", "active", "material_accepted_waiting_driver"]),
      driver_ready: safeState(state?.agent?.driver_ready, [true, false]),
    },
  };
}

function safeResultText(text) {
  // 只保存服务端的固定结果文案，绝不复制任意 DOM/错误正文。
  const allowed = ["", "已处理，可以关闭此页。", "操作失败，请重新打开本机确认页。"];
  return allowed.includes(text) ? text : "[非标准文案已隐藏]";
}

function isResponse(response, origin, route) {
  try {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === route && response.request().method() === "POST";
  } catch { return false; }
}

/**
 * 对调用者独占的浏览器做普通 UI 清理；timeoutMs 是每个 stage 的总预算。
 * readState 是单次只读快照函数，可接收 { timeoutMs }，返回原 QA 的 machine 形状。
 * 返回的 snapshots 仅含白名单状态，不落盘。已超时的单个 Playwright 原语
 * 无通用取消 API；它的迟到结果不会继续本 stage，剩余 context/browser 清理照常执行。
 */
async function cleanupAgentBrowser({ page, context, browser, origin,
  localOrigin = "http://127.0.0.1:7810", seatAttempted = false, approved = false,
  readState, timeoutMs = 15_000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new RangeError("timeoutMs must be an integer from 1 to 60000");
  }
  const cleanup = [], snapshots = [], pages = new Set();
  let setupFailed = false;
  let unexpectedDisconnect = false;
  let browserCloseRequested = false;
  let contextCloseRequested = false;
  let unexpectedContextClose = false;
  const observePage = (ownedPage) => {
    try {
      pages.add(ownedPage);
      ownedPage.setDefaultTimeout(timeoutMs);
      ownedPage.setDefaultNavigationTimeout(timeoutMs);
    } catch { setupFailed = true; }
  };
  const onDisconnect = () => { if (!browserCloseRequested) unexpectedDisconnect = true; };
  const onContextClose = () => { if (!contextCloseRequested) unexpectedContextClose = true; };
  try {
    if (context) {
      context.on("page", observePage);
      context.on("close", onContextClose);
      for (const ownedPage of context.pages()) observePage(ownedPage);
    }
    if (page) observePage(page);
    if (browser) {
      browser.on("disconnected", onDisconnect);
      unexpectedDisconnect = !browser.isConnected();
    }
  } catch { setupFailed = true; }

  async function record(name, action) {
    const budget = stageBudget(timeoutMs);
    const details = {};
    try {
      await action(budget, details);
      cleanup.push({ name, outcome: "pass", step: budget.step, details });
    } catch (error) {
      let code = error?.[FAILURE_CODE] || "browser_operation_failed";
      if (code === "stage_timeout" && ["context_close", "browser_close"].includes(budget.step)) code = `${budget.step}_timeout`;
      cleanup.push({ name, outcome: "fail", code, step: budget.step, details });
    } finally { budget.finish(); }
  }
  const idle = (budget, label) => budget.run(label, (timeout) => page.waitForFunction(() => {
    const button = document.querySelector("#agent-check");
    return Boolean(button && !button.disabled);
  }, null, { timeout }));
  const responseFor = (budget, targetPage, target, route) => budget.watch("response_wait", (timeout) =>
    targetPage.waitForResponse((response) => isResponse(response, target, route), { timeout }));
  async function receipt(budget, pending, details, field, prefix, code) {
    const response = await budget.run(`${prefix}_response`, () => pending);
    details[`${prefix}_status`] = response.status();
    if (response.status() !== 200) throw failure(code);
    const body = await budget.run(`${prefix}_response_json`, () => response.json());
    details[`${prefix}_${field}`] = body?.[field] === true;
    if (body?.[field] !== true) throw failure(code);
  }
  async function requireMainPage(budget) {
    if (!page || await budget.run("main_page_state", () => page.isClosed())) throw failure("main_page_unavailable");
  }

  if (seatAttempted) await record("ordinary_ui_seat_unbind", async (budget, details) => {
    // 若更早失败，仍有三个明确的未观测值；不以旧状态冒充解绑后的状态。
    Object.assign(details, seatState(null));
    await requireMainPage(budget);
    await budget.run("settings_click", (timeout) => page.locator("#nav-settings").click({ timeout }));
    await idle(budget, "settings_idle");
    if (!await budget.run("unbind_enabled", (timeout) => page.locator("#model-unbind").isEnabled({ timeout }))) throw failure("seat_unbind_not_available");
    const local = responseFor(budget, page, localOrigin, "/v1/seats/revoke");
    const remote = responseFor(budget, page, origin, "/api/model/unbind");
    await budget.run("unbind_click", (timeout) => page.locator("#model-unbind").click({ timeout }));
    await receipt(budget, local, details, "cleanup_ok", "seat", "cleanup_receipt_not_confirmed");
    const remoteResponse = await budget.run("remote_unbind_response", () => remote);
    details.remote_status = remoteResponse.status();
    if (details.remote_status !== 200) throw failure("remote_unbind_not_confirmed");
    await idle(budget, "unbind_idle");
    const state = await budget.run("seat_state_read", (timeout) => readState({ timeoutMs: timeout }));
    Object.assign(details, seatState(state));
    snapshots.push({ name: "seat_after_unbind", ...seatState(state) });
    if (state?.model_state !== "unbound" || state?.agent?.seat !== "inactive" || state?.agent?.driver_ready !== false) {
      throw failure("seat_cleanup_ui_not_confirmed");
    }
  });
  if (approved) await record("ordinary_ui_origin_disconnect", async (budget, details) => {
    await requireMainPage(budget);
    await budget.run("settings_click", (timeout) => page.locator("#nav-settings").click({ timeout }));
    await idle(budget, "settings_idle");
    if (!await budget.run("disconnect_enabled", (timeout) => page.locator("#agent-disconnect").isEnabled({ timeout }))) throw failure("origin_disconnect_not_available");
    const pending = responseFor(budget, page, localOrigin, "/v1/origin/disconnect");
    await budget.run("disconnect_click", (timeout) => page.locator("#agent-disconnect").click({ timeout }));
    await receipt(budget, pending, details, "cleanup_ok", "origin", "cleanup_receipt_not_confirmed");
    await idle(budget, "disconnect_idle");
    const state = await budget.run("origin_state_read", (timeout) => readState({ timeoutMs: timeout }));
    details.approved = safeState(state?.agent?.approved, [true, false]);
    snapshots.push({ name: "origin_after_disconnect", approved: details.approved });
    if (state?.agent?.approved !== false) throw failure("origin_disconnect_ui_not_confirmed");
  });
  if (approved) await record("ordinary_ui_device_disable", async (budget, details) => {
    details.result_text = "[未观测]";
    const devicePage = await budget.run("device_new_page", () => context.newPage());
    observePage(devicePage);
    if (setupFailed) throw failure("finite_page_timeout_setup_failed");
    await budget.run("device_goto", (timeout) => devicePage.goto(localOrigin, { waitUntil: "domcontentloaded", timeout }));
    const pending = responseFor(budget, devicePage, localOrigin, "/v1/local/device/disable");
    await budget.run("device_disable_click", (timeout) => devicePage.getByRole("button", { name: "关闭设备连接", exact: true }).click({ timeout }));
    // 在响应体可能挂起之前留下一个严格去敏的结果文案观察点。
    details.result_text = safeResultText(await budget.run("device_result_before_receipt", (timeout) => devicePage.locator("#result").textContent({ timeout })));
    details.result_text_observed_at = "before_receipt";
    await receipt(budget, pending, details, "ok", "device", "device_disable_receipt_not_confirmed");
    details.result_text = safeResultText(await budget.run("device_result_before_wait", (timeout) => devicePage.locator("#result").textContent({ timeout })));
    details.result_text_observed_at = "before_status_wait";
    await budget.run("device_status_wait", (timeout) => devicePage.getByRole("status").filter({ hasText: "已处理" }).waitFor({ state: "visible", timeout }));
    details.result_text = safeResultText(await budget.run("device_result_after_wait", (timeout) => devicePage.locator("#result").textContent({ timeout })));
    details.result_text_observed_at = "after_status_wait";
    snapshots.push({ name: "device_after_disable", result_text: details.result_text });
    await budget.run("device_page_close", () => devicePage.close());
    details.page_closed = await budget.run("device_page_closed_state", () => devicePage.isClosed());
    if (!details.page_closed) throw failure("page_close_not_confirmed");
  });

  if (context) await record("isolated_context_and_popups_closed", async (budget, details) => {
    for (const ownedPage of await budget.run("context_pages_before_close", () => context.pages())) observePage(ownedPage);
    details.pages = pages.size;
    details.open_pages_before = await budget.run("context_open_pages", () => [...pages].filter((ownedPage) => !ownedPage.isClosed()).length);
    contextCloseRequested = true;
    await budget.run("context_close", () => context.close());
    details.closed_pages = await budget.run("context_closed_pages", () => [...pages].filter((ownedPage) => ownedPage.isClosed()).length);
    details.unexpected_disconnect = unexpectedDisconnect;
    details.unexpected_context_close = unexpectedContextClose;
    details.close_acknowledged = true;
    if (setupFailed) throw failure("finite_page_timeout_setup_failed");
    if (unexpectedDisconnect || unexpectedContextClose || details.open_pages_before === 0) throw failure("context_prior_close_unconfirmed");
    if (pages.size === 0 || details.closed_pages !== pages.size) throw failure("page_close_not_confirmed");
  });
  if (browser) await record("owned_browser_closed", async (budget, details) => {
    details.connected_before = await budget.run("browser_connected_before", () => browser.isConnected());
    browserCloseRequested = true;
    await budget.run("browser_close", () => browser.close());
    details.connected_after = await budget.run("browser_connected_after", () => browser.isConnected());
    details.close_acknowledged = true;
    if (unexpectedDisconnect || !details.connected_before) throw failure("browser_prior_disconnect_unconfirmed");
    if (details.connected_after) throw failure("browser_close_not_confirmed");
    // Playwright 回执与连接状态不等于 OS 进程的优雅退出证明。
    details.process_graceful_exit = "unknown";
  });
  try {
    context?.off("page", observePage);
    context?.off("close", onContextClose);
    browser?.off("disconnected", onDisconnect);
  } catch { cleanup.push({ name: "cleanup_observers_removed", outcome: "fail", code: "observer_remove_failed" }); }
  return { cleanup, snapshots };
}

module.exports = { cleanupAgentBrowser };
