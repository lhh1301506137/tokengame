"use strict";

(function () {
  const packageVersion = "源码版";
  // Only closed choices may reach the preview or the clipboard. Never interpolate a
  // host response, an account field, a DOM label or the contents of an input.
  function describe(s) {
    const a = s.agent ?? {};
    const rows = [];
    let tip = "";
    function row(label, value, tone = "", next = "") {
      rows.push({ label, value, tone });
      if (!tip && next) tip = next;
    }
    const live = s.seated && s.synced;
    const originalSeat = !s.seated && (s.occupied || s.settling);
    const waitingForPlayer = !s.seated && (s.walletPending || s.walletError);
    if (s.seated && !live) row("牌桌", "等待同步", "warn", "先在原页面恢复牌桌连接。保留这个窗口，暂时不要重新加入。");
    else if (s.confirm) row("牌桌", "已入座 · 待确认", "warn", "在原座位确认公开范围，无需再次买入。");
    else if (live) row("牌桌", "已同步", "ok");
    else if (s.entering) row("牌桌", "正在入座", "", "请等本次入座返回结果。");
    else if (s.receipt) row("牌桌", "入座结果待核对", "warn", s.retryOnly
      ? "保留此页，点「重试本次入座」。本页没有可供查找的回执，不要换窗口重新买入。"
      : s.scopeOpen ? "点「返回查找原座位」，再点「找回原座位」。请勿另开窗口买入。"
        : "先在私人牌桌点「找回原座位」。请勿另开窗口买入。");
    else if (originalSeat) row("牌桌", "原座位待核对", "warn", s.walletError
      ? "请先在原浏览器的个人面板核对钱包，保留本站数据，暂时不要买入。"
      : "请在原浏览器等待原座位释放和结算，余额核对前不要再次买入。");
    else if (s.previewIssue === "invalid") row("牌桌", "邀请不可用", "warn", "请核对房主发来的网址和邀请码。无需分享邀请码或链接。");
    else if (s.previewIssue === "site") row("牌桌", "服务编号不同", "warn", "请房主核对开桌服务并重新复制邀请。异地请使用房主的 HTTPS 网址。");
    else if (s.previewIssue === "catalog") row("牌桌", "服务编号未取得", "warn", "请稍后刷新，取得服务编号后重新粘贴整段邀请。");
    else if (s.previewIssue === "address") row("牌桌", "邀请地址不一致", "warn", "请先核对房主网址，再在对应页面粘贴邀请。");
    else if (s.previewIssue === "link" || s.previewIssue === "format") row("牌桌", "邀请不完整", "warn", "请向房主要整段邀请。只有网址无法入座。");
    else if (s.previewIssue === "version") row("牌桌", "桌规版本不匹配", "warn", "刷新后重新核对桌规。如仍不匹配，请与房主核对版本。");
    else if (s.previewIssue === "full") row("牌桌", "牌桌已满", "warn", "等有空位后再核对牌桌。");
    else if (s.previewError) row("牌桌", "桌规未确认", "warn", "先核对邀请和房主网址，按入座页的提示重新核对桌规。");
    else if (s.previewWaiting) row("牌桌", "正在核对桌规", "", "请等待牌桌返回本次的桌规和空位。");
    else if (waitingForPlayer || s.insufficient) row("牌桌", "等待核对买入");
    else if (s.scopeOpen) row("牌桌", "等待入座确认");
    else if (s.catalog === "unavailable") row("牌桌", "游戏库读取失败", "warn", "核对房主发来的网址和网络，再回游戏库重试。");
    else row("牌桌", s.catalog === "ready" ? "游戏库可用 · 未入座" : "尚未入座");
    if (s.walletError) row("玩家资料", "读取失败", "warn", "请在原浏览器的个人面板重试。保留本站数据，避免丢失原玩家身份。");
    else if (s.walletPending) row("玩家资料", "正在核对", "", "请等待钱包和座位状态更新，暂时不要买入。");
    else if (originalSeat) row("玩家资料", "原座位结算待核对");
    else if (!s.seated && s.insufficient && !s.receipt) row("玩家资料", "买入条件未满足", "warn", "测试筹码不足。先回到个人面板查看余额和补充条件。");
    else row("玩家资料", s.player ? "已载入" : "尚未载入", s.player ? "ok" : "");

    const checking = a.busy && !a.sessionTestWaiting && a.state !== "testing";
    const failed = a.state === "error";
    const testFailed = a.setup?.step === 4 && (failed || !!a.error);
    const fresh = !a.busy && a.reachable && !failed && a.state !== "stale";
    const approved = fresh && a.approved;
    const device = approved && a.deviceDriverReady;
    const ready = live && approved && a.driverReady;
    const cleanup = s.cleanup && !a.busy;
    if (!tip && cleanup) tip = s.seated ? "旧席还需清理。先核对原席授权，按设置中的清理提示处理。断开前确认同一网址的其他页面已停用助手。"
      : !a.canDisconnect ? "旧席还需清理。先在设置中重新授权网页，再核对原任务。"
      : "旧席还需清理。确认同一网址的其他页面已停用助手，再到设置点「断开本网页授权」。";
    if (!tip && s.missingLink) tip = "请从指定的 Codex 会话重新打开完整链接，配对链接仅供本人使用。";
    if (!tip && testFailed) tip = "本次测试没有收到有效回执。若有原游戏会话，先查看是否已有回复，避免重复消耗额度。";
    if (a.statusRetryPending) row("本机助手", "暂时失联 · 将自动核对", "warn", "保留原页面，助手会自动核对状态。你可以继续手动打牌，原 AI 仍可能发言。");
    else if (checking) row("本机助手", "正在核对");
    else if (a.reachable && a.state !== "stale") row("本机助手", "本机可达", "ok");
    else if (a.state === "stale" || a.canDisconnect) row("本机助手", "状态待核对", "warn", "在设置的高级连接与诊断里点「检查连接」，先核对原助手。");
    else if (failed) row("本机助手", "未确认可用", "warn", "好友包请先运行 01-Check.cmd，使用 AI 时再打开 05-AI.cmd。回到设置检查连接。");
    else row("本机助手", "未检查");

    if (s.missingLink) row("网页授权", "链接不完整", "warn");
    else if (a.approvalUrl) row("网页授权", "等待本机确认", "warn", "回到设置打开本机确认页，核对网址后决定是否允许。");
    else if (approved) row("网页授权", "已授权", "ok");
    else if (a.canDisconnect || a.busy || a.state === "stale") row("网页授权", "待核对");
    else if (failed && a.setup?.step === 2) row("网页授权", "未完成", "warn", "回到设置检查网页授权，核对本机确认页上的来源。");
    else row("网页授权", "未授权");

    if (device && s.incompatible) row("游戏会话", "不支持本桌", "warn", "请在设置中选择支持本桌的游戏会话。仅私测的会话不能加入对局。");
    else if (device && a.gameSession?.state === "desktop_test_only") row("游戏会话", "仅支持私测", "warn", "这段会话只能测试回复。入桌前请改用可参与对局的游戏会话。");
    else if (device && a.gameSession?.state === "awaiting_first_turn") row("游戏会话", "首次发言时建立");
    else if (device && a.gameSession?.state === "resume_on_play") row("游戏会话", "首次发言时恢复");
    else if (device && !a.gameSession && a.companion?.host === "api") row("游戏会话", "API 独立请求 · 无游戏会话", "ok");
    else if (device) row("游戏会话", a.gameSession ? "已连接" : "载体已连接 · 会话未报告", a.gameSession ? "ok" : "");
    else if (approved && a.hostState === "in_use") row("游戏会话", "载体正被占用", "warn", "请先核对其他页面是否正在使用这台助手。保留原连接，避免中断正在进行的牌局。");
    else if (approved && (a.seatSlotOccupied || s.binding)) row("游戏会话", "本机任务待核对", "", "请先在设置中核对本机任务，暂时不要切换会话。");
    else if (approved && a.gameCatalog?.adoptableId) row("游戏会话", "等待本人确认", "", "核对指定的游戏会话后，在设置中点「确认使用此游戏会话」。");
    else if (approved && a.gameCatalog) row("游戏会话", "等待选择", "", a.gameCatalog.sessions?.length
      ? "在设置中选择以前的游戏会话，或创建专用会话。" : "在设置中确认创建游戏会话。");
    else if ((failed && a.setup?.step === 3) || approved) row("游戏会话", "载体待连接", "warn", "请核对本机助手选择的载体和登录状态，再从设置连接。");
    else row("游戏会话", "待核对");

    if (a.sessionTestWaiting) row("AI 私测", "等待本次回复", "", "本次测试还在等待回复，先不要重发。");
    else if (a.state === "testing") row("AI 私测", "正在核对测试状态", "", "正在处理测试请求，先不要重发。");
    else if (testFailed) row("AI 私测", "回执未确认", "warn");
    else if (device && a.deviceAiReady && a.privateTest?.scope === "device") row("AI 私测", "已收到设备回复", "ok");
    else if (ready && a.aiReady && a.privateTest?.scope === "seat") row("AI 私测", "已收到本席回复", "ok");
    else row("AI 私测", "可选 · 暂无验证");

    if (cleanup) row("本席 AI", "旧任务待清理", "warn");
    else if (!s.seated && (s.receipt || s.entering)) row("本席 AI", "等待入座结果");
    else if (originalSeat || waitingForPlayer) row("本席 AI", "待核对");
    else if (!s.seated) row("本席 AI", "未入座");
    else if (!live || s.confirm) row("本席 AI", "待核对");
    else if (s.off) row("本席 AI", "座位已关闭 AI", "", "本席选择了手动打牌。想让助手参与时，在牌桌打开座位 AI。");
    else if (ready && s.exhausted) row("本席 AI", "整场预算已用完", "", "本场不再评估。重新接入不会清零，仍可手动打牌。");
    else if (ready && s.capped) row("本席 AI", "本手额度已用完", "", "等待下一手再提问。");
    else if (ready && !s.playing) row("本席 AI", "已接入 · 当前未参局", "ok", "本席已接入。入局后助手会根据牌局自行决定是否发言。");
    else if (ready && s.reserved) row("本席 AI", (s.reserved === "session" ? "整场" : "本手") + "最后 1 次留给提问", "ok",
      "点「问 AI」公开提问。普通聊天和牌桌动作不消耗预留次数。搭档仍可沉默。");
    else if (ready && s.byRequest) row("本席 AI", "已接入 · 仅提问时评估", "ok", "在牌桌公开提问后助手才会评估，回复会消耗宿主额度。");
    else if (ready) row("本席 AI", "本席已接入", "ok", "助手可以自行选择沉默。想听建议时，可在牌桌公开提问。");
    else if (s.mismatch) row("本席 AI", "原任务待核对", "warn", "本机任务与当前座位不一致。请先到设置核对原任务，避免误撤销他人的连接。");
    else if (s.bound && !a.seatSlotOccupied) row("本席 AI", "原授权待核对", "warn", "原席有授权记录。确认同一台助手仍保留原任务，再到设置查看恢复选项。");
    else if (s.binding || a.busy) row("本席 AI", "正在核对");
    else if (a.seatSlotOccupied) row("本席 AI", "任务待核对", "warn", "请在设置检查当前任务与席位是否一致，暂时不要重复接入。");
    else row("本席 AI", "尚未接入", "", "可以手动打牌。需要搭档时，在设置连接设备并查看本席 AI。");
    tip ||= live ? "正在核对本席任务，牌局仍在继续。"
      : device ? "入桌无需先做 AI 私测。入座后请核对本席接入状态。"
      : "AI 可选。想带搭档时，可在设置中连接本机助手。";
    const summary = ["TokenGold · 网页版本 " + packageVersion, ...rows.map(r => r.label + " · " + r.value)].join("\n");
    return { rows, tip, summary };
  }

  function attach({ el, read, settings }) {
    const panel = el("connection-guide"), details = el("guide-sharing");
    const preview = el("guide-preview"), copy = el("guide-copy"), result = el("guide-result");
    let revision = 0, summary = "";
    function render(data = read()) {
      ++revision;
      const info = describe(data);
      summary = preview.value = info.summary;
      result.textContent = "";
      copy.disabled = false;
      el("guide-action").textContent = info.tip;
      el("guide-version").textContent = "网页版本 " + packageVersion;
      el("guide-clock").hidden = !data.seated;
      el("guide-settings").hidden = data.scopeOpen;
      el("guide-list").replaceChildren(...info.rows.map(({ label, value, tone }) => {
        const row = document.createElement("div");
        const term = document.createElement("dt"), state = document.createElement("dd");
        term.textContent = label;
        state.textContent = value;
        state.dataset.tone = tone;
        row.append(term, state);
        return row;
      }));
    }
    for (const trigger of document.querySelectorAll("[aria-controls='connection-guide']")) {
      trigger.hidden = false;
      trigger.addEventListener("click", () => {
        render();
        details.open = false;
        panel.showModal();
        panel.scrollTop = 0;
      });
    }
    el("guide-refresh").addEventListener("click", () => render());
    el("guide-settings").addEventListener("click", () => { panel.close(); settings(); });
    panel.addEventListener("close", () => {
      if (panel.open) return;
      ++revision;
      summary = preview.value = result.textContent = "";
      details.open = false;
    });
    copy.addEventListener("click", async () => {
      if (!panel.open || !details.open || copy.disabled) return;
      const data = read();
      if (summary !== describe(data).summary || preview.value !== summary) {
        render(data);
        result.textContent = "状态已更新，请核对后再复制。";
        return;
      }
      const token = revision;
      copy.disabled = true;
      try {
        await navigator.clipboard.writeText(summary);
        if (token === revision) result.textContent = "已复制，可自行分享给房主。";
      } catch {
        if (token !== revision || !panel.open || !details.open) return;
        preview.focus();
        preview.select();
        result.textContent = "浏览器未允许复制，请手动复制选中的摘要。";
      } finally {
        if (token === revision) copy.disabled = false;
      }
    });
  }

  if (typeof module === "object" && module.exports) module.exports = { describe, attach };
  else globalThis.TokenGoldConnectionGuide = Object.freeze({ describe, attach });
})();
