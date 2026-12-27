"use strict";

// 独立回环桌。公开地址仅作为邀请中的文字，不访问该站点或本机其他进程。
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const publicSite = "https://friends.invalid";
const viewport = { width: 390, height: 844 };

async function run() {
  const parent = path.resolve(__dirname, "../artifacts/invitation-20261213");
  const dir = path.join(parent, "browser-" + Date.now());
  fs.mkdirSync(parent, { recursive: true });
  fs.mkdirSync(dir);
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const report = {
    result: "fail", phase: "start", viewport, pages: 0, wallets: ":memory:", clipboard: "stub", model_calls: 0,
    requests: { create: 0, resume: 0, preview: 0, join: 0, blocked: 0 },
    checks: [], pictures: [], errors: [], cleanup: {},
  };
  let beta, browser, code, allowPreview = false;
  let switchSite = false, wrongRules = false;
  const check = (name, passed) => {
    if (!passed) { report.failed_check = name; throw new Error("check"); }
    report.checks.push({ name, ms: elapsed() });
  };
  const fail = kind => report.errors.push({ phase: report.phase, kind, ms: elapsed() });
  const visible = (page, selector) => page.locator(selector).waitFor({ state: "visible" });
  const hidden = (page, selector) => page.locator(selector).waitFor({ state: "hidden" });
  const noCode = page => page.evaluate(secret => ![
    document.body.innerText, document.title, location.href, JSON.stringify(history.state),
    JSON.stringify(localStorage), JSON.stringify(sessionStorage),
  ].some(value => value?.includes(secret)), code);
  const shielded = async page => await page.getAttribute("#table-shield", "aria-pressed") === "true"
    && (await page.textContent("#invite-code")) === "已隐藏";
  const cleared = page => page.evaluate(() => !document.querySelector("#share-text")?.value);
  async function picture(page, name) {
    // 不在手动显示邀请码时截图。即使输入框处于密码模式，仍额外遮挡。
    check(name + " 截图前核对脱敏", await noCode(page) && await cleared(page));
    await page.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled",
      mask: [page.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#player-id:visible,#room-id:visible")],
      maskColor: "#394452" });
    report.pictures.push(name + ".png");
  }

  async function newPage(role) {
    const context = await browser.newContext({ viewport, acceptDownloads: false, colorScheme: "light" });
    await denyWorkers(context, () => fail("worker"));
    context.on("page", () => { if (++report.pages > 2) fail("extra_page"); });
    await context.routeWebSocket("**/*", ws => { fail("websocket"); return ws.close(); });
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url()), pathname = url.pathname;
      const deny = () => { report.requests.blocked++; return route.abort(); };
      if (url.origin !== beta.origin || pathname.startsWith("/api/model/")) return deny();
      if (code && [request.url(), request.headers().referer ?? ""].some(value => value.includes(code))) {
        fail("code_in_url"); return deny();
      }
      if (role === "guest" && switchSite && pathname === "/api/games" && request.method() === "GET") {
        return route.fulfill({ json: { ok: true, invitation_site: "other-service" } });
      }
      if (request.method() === "GET") return route.continue();
      if (request.method() !== "POST") return deny();
      if (pathname === "/api/room/join") { report.requests.join++; return deny(); }
      if (pathname === "/api/room/preview") {
        report.requests.preview++;
        const body = request.postDataJSON();
        if (role !== "guest" || !allowPreview || Object.keys(body).length !== 1 || body.invite_code !== code
          || request.headers()["x-tokengold-invitation-site"] !== beta.host.invitationSite) return deny();
        if (wrongRules) {
          const response = await route.fetch({ maxRedirects: 0 });
          const data = await response.json();
          data.preview.rules_version = "other-version";
          return route.fulfill({ response, json: data });
        }
        return route.continue();
      }
      if (pathname === "/api/player/read") return route.continue();
      if (role === "host") {
        if (pathname === "/api/room/create") {
          report.requests.create++;
          return request.postDataJSON().without_ai === true && report.requests.create === 1 ? route.continue() : deny();
        }
        if (pathname === "/api/session/resume") { report.requests.resume++; return route.continue(); }
        if (["/api/player/save", "/api/session/disconnect", "/api/view"].includes(pathname)) return route.continue();
        if (pathname === "/api/action" && request.postDataJSON().command === "room.confirm_public_scope") return route.continue();
      }
      return deny();
    });
    await context.addInitScript(() => {
      const state = window.testClipboard = { writes: 0, rejected: false, value: "" };
      Object.defineProperty(navigator, "clipboard", { value: {
        async writeText(value) {
          state.writes++;
          if (state.rejected) throw new DOMException("refused", "NotAllowedError");
          state.value = value;
        },
      } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", () => fail("page_error"));
    page.on("download", () => fail("download"));
    page.on("dialog", dialog => { fail("unexpected_dialog"); void dialog.dismiss().catch(() => {}); });
    return page;
  }

  async function review(host) {
    await visible(host, "#table-main");
    if (!await host.isVisible("#copy-invitation") && await host.isVisible("#toggle-room-details")
      && await host.getAttribute("#toggle-room-details", "aria-expanded") === "false") {
      await host.click("#toggle-room-details");
    }
    await host.locator("#invite-target").filter({ hasText: "核对" }).waitFor();
    const before = await host.evaluate(() => window.testClipboard.writes);
    await host.click("#copy-invitation");
    await visible(host, "#invite-share");
    check(report.phase + " 先核对分享地址，不写剪贴板、不显示邀请码", await shielded(host) && await noCode(host)
      && await cleared(host) && await host.evaluate(() => window.testClipboard.writes) === before
      && (await host.innerText("#share-origin")).includes(publicSite));
    check(report.phase + " 窄屏弹窗不横向溢出", await host.locator("#invite-share").evaluate(node =>
      document.documentElement.scrollWidth <= innerWidth && node.scrollWidth <= node.clientWidth + 1));
  }

  try {
    const playwright = loadPlaywright();
    check("本机 Playwright 可用", !!playwright?.chromium);
    beta = await startBeta({ walletFile: ":memory:", env: {
      TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_PUBLIC_ORIGIN: publicSite,
      TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_REMOTE_WAKE: "0",
    } });
    check("仅临时回环、内存权威和模拟剪贴板", /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin)
      && beta.publicOrigin === publicSite && beta.adapter === null && beta.banner.core_origin === "in_process"
      && beta.banner.managed_wake === "disabled" && beta.banner.remote_wake_connector === "disabled");
    report.phase = "browser";
    browser = await playwright.chromium.launch({ headless: true, args: [
      "--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ] });
    const host = await newPage("host");
    report.phase = "create";
    await host.goto(beta.origin + "/?page=settings");
    await host.click("#settings-appearance-tab");
    await host.check("#appearance-shield");
    await host.click("#nav-game");
    if (await host.isVisible(".first-play-skip")) await host.click(".first-play-skip");
    await host.click("#route-create");
    await host.selectOption("#create-game", "holdem");
    await host.selectOption("#create-max-seats", "2");
    await host.fill("#create-player", "青竹");
    await host.click("#create-seat");
    await host.check("#scope-without-ai");
    await host.click("#scope-accept");
    await hidden(host, "#scope-gate");
    await visible(host, "#table-main");
    const site = beta.host.invitationSite;
    code = [...beta.host.sessions.values()][0]?.invite_code;
    check("房主只建一桌，获得服务编号和独立邀请码", beta.host.sessions.size === 1 && report.requests.create === 1
      && /^[a-f0-9]{12}$/.test(site) && /^[A-Za-z0-9_-]{43}$/.test(code));

    report.phase = "review";
    await review(host);
    await picture(host, "host-review");
    report.phase = "copy";
    await host.click("#share-link");
    check("可以先单发公开网址，不含邀请码", await host.evaluate(() => window.testClipboard.value) === publicSite + "/?room=join"
      && await cleared(host) && await noCode(host));
    await host.click("#share-copy");
    await hidden(host, "#invite-share");
    const message = await host.evaluate(() => window.testClipboard.value);
    check("确认后仅复制完整三行 HTTPS 邀请并关闭", message === [
      "TokenGold 私人桌 · 服务编号 " + site, publicSite + "/?room=join", "邀请码：" + code,
    ].join("\n") && await host.evaluate(() => window.testClipboard.writes === 2) && await cleared(host));

    report.phase = "denied";
    await host.evaluate(() => { window.testClipboard.value = ""; window.testClipboard.rejected = true; });
    await review(host);
    await host.click("#share-copy");
    await visible(host, "#share-reveal");
    check("拒绝剪贴板后只提示手动复制，防窥继续有效", await cleared(host) && await noCode(host) && await shielded(host)
      && await host.evaluate(() => window.testClipboard.writes === 3 && !window.testClipboard.value));
    await host.click("#share-reveal");
    await visible(host, "#share-text");
    await host.waitForFunction(() => {
      const field = document.getElementById("share-text");
      return field.value.length && field.selectionStart === 0 && field.selectionEnd === field.value.length;
    });
    check("主动显示后已全选整段邀请，未关闭防窥", await host.inputValue("#share-text") === message && await shielded(host));
    await host.keyboard.press("Escape");
    await hidden(host, "#invite-share");
    check("Escape 清空手动复制内容", await cleared(host) && await noCode(host) && await shielded(host));

    report.phase = "resume";
    await host.reload();
    await review(host);
    check("刷新找回原席，仍需核对，未再次建房", report.requests.resume > 0 && report.requests.create === 1
      && beta.host.sessions.size === 1 && await host.evaluate(() => window.testClipboard.writes === 0));
    await host.keyboard.press("Escape");
    await hidden(host, "#invite-share");

    report.phase = "guest";
    const guest = await newPage("guest");
    const joinUrl = beta.origin + "/?room=join";
    const localMessage = id => ["TokenGold 私人桌（仅限本机） · 服务编号 " + id, joinUrl, "邀请码：" + code].join("\n");
    const otherSite = (site[0] === "0" ? "1" : "0") + site.slice(1);
    await guest.goto(joinUrl);
    if (await guest.isVisible(".first-play-skip")) await guest.click(".first-play-skip");
    await guest.locator("#join-site").filter({ hasText: site }).waitFor();
    await guest.fill("#join-player", "青禾");
    for (const [kind, value, reason] of [
      ["other-origin", message, "另一个地址"], ["other-service", localMessage(otherSite), "服务编号不同"],
      ["url-only", joinUrl, "还缺邀请码"],
    ]) {
      report.phase = kind;
      await guest.fill("#join-code", value);
      await guest.locator("#join-hint").filter({ hasText: reason }).waitFor();
      check(kind + " 粘贴时解释原因", await guest.getAttribute("#join-code", "aria-invalid") === "true");
      if (kind === "other-service") {
        await guest.locator("#join-hint").scrollIntoViewIfNeeded();
        await picture(guest, "guest-wrong-service");
      }
      if (await guest.isEnabled("#join-seat")) await guest.click("#join-seat");
      else await guest.locator("#join-form").evaluate(form => form.requestSubmit());
      check(kind + " 提交后未预览或加入", await guest.isHidden("#scope-gate")
        && report.requests.preview === 0 && report.requests.join === 0);
    }
    report.phase = "before-preview";
    await guest.fill("#join-code", localMessage(site));
    switchSite = true;
    await guest.click("#join-seat");
    await visible(guest, "#scope-retry");
    check("目录读取后转发切换，提交前发现，不发送邀请码", await guest.isDisabled("#scope-accept")
      && (await guest.innerText("#scope-game")).includes("服务已变化") && report.requests.preview === 0);
    report.phase = "wrong-rules";
    switchSite = false;
    allowPreview = true;
    wrongRules = true;
    await guest.click("#scope-retry");
    await guest.locator("#scope-game").filter({ hasText: "桌规版本不匹配" }).waitFor();
    check("版本不同时不落座，允许重新核对", await guest.isDisabled("#scope-accept")
      && await guest.isVisible("#scope-retry") && !report.requests.join && report.requests.preview === 1);
    report.phase = "preview";
    wrongRules = false;
    await guest.click("#scope-retry");
    await visible(guest, "#scope-gate");
    await visible(guest, "#scope-accept:enabled");
    check("恢复正确桌规后只新增一次预览，未落座", report.requests.preview === 2 && !report.requests.join
      && beta.host.sessions.size === 1 && (await guest.innerText("#scope-occupancy")).includes("1 / 2")
      && await noCode(guest));
    report.phase = "before-join";
    switchSite = true;
    await guest.click("#scope-accept");
    await visible(guest, "#scope-retry");
    check("预览后服务发生变化，确认时拒绝、无再次预览或入座", report.requests.join === 0 && report.requests.preview === 2
      && (await guest.innerText("#scope-game")).includes("服务已变化") && await guest.isDisabled("#scope-accept")
      && beta.host.sessions.size === 1);
    await guest.click("#scope-decline");
    check("可返回加入页更换邀请，昵称保留", await guest.isVisible("#join-code") && await guest.inputValue("#join-player") === "青禾");
    check("两页无额外请求或模型绑定", report.pages === 2 && report.requests.blocked === 0 && beta.host.modelBindings.size === 0);
    report.phase = "complete";
  } catch (error) {
    // Playwright 的原始异常、调用日志和 URL 都可能含表单原文，不写入任何产物。
    fail(error?.name === "TimeoutError" ? "timeout" : report.failed_check ? "assertion" : "runtime");
  } finally {
    for (const [name, instance] of [["browser", browser], ["table", beta]]) {
      if (!instance) continue;
      try { await instance.close(); report.cleanup[name] = true; }
      catch { fail(name + "_cleanup"); report.cleanup[name] = false; }
    }
    report.duration_ms = elapsed();
    if (report.phase === "complete" && !report.errors.length && !report.requests.blocked) report.result = "pass";
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ dir, result: report.result, checks: report.checks.length, phase: report.phase,
      failed_check: report.failed_check, errors: report.errors, duration_ms: report.duration_ms }));
    if (report.result !== "pass") process.exitCode = 1;
  }
}

if (require.main === module) run().catch(() => { console.error("邀请验证未能生成报告。"); process.exitCode = 1; });
