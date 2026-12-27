"use strict";

// The creator's receipt and the public catalogue are independent. A late catalogue
// response must never change the destination of an already issued invitation.
(function () {
  const tools = globalThis.TokenGoldRoomTools;
  if (!tools) return;
  const el = id => document.getElementById(id);
  const input = el("join-code"), hint = el("join-hint"), dialog = el("invite-share");
  const manual = el("share-text"), reveal = el("share-reveal"), confirm = el("share-copy");
  const fullButton = el("copy-invitation"), codeButton = el("copy-invite");
  const link = el("share-link");
  const local = tools.localAddress(location.hostname);
  let site = null, target = null, code = null, errorShown = "";
  let sequence = 0, timer, active = null;

  function parse() {
    return tools.parseInvitation(input.value, location.origin, site);
  }
  function updateHint() {
    if (errorShown && el("entry-error").textContent === errorShown) {
      el("entry-error").hidden = true;
      el("entry-error").textContent = "";
    }
    errorShown = "";
    const value = input.value.trim();
    const check = value && parse();
    input.setAttribute("aria-invalid", String(!!check?.error));
    hint.hidden = false;
    hint.textContent = !value ? "" : check.error || (check.site
      ? "地址和服务编号一致。点「核对牌桌」查看游戏、桌规和空位。"
      : "缺少服务编号。请先核对房主网址，再点「核对牌桌」。");
  }
  function catalog(data) {
    site = tools.validSite(data?.invitation_site) ? data.invitation_site : null;
    el("create-invite-hint").textContent = local
      ? data?.invite_https_configured === true
        ? "当前是本机页。异地开桌建议先打开房主窗口显示的 HTTPS 网址。已在这里开桌也可核对地址后复制邀请。"
        : "本机网址只适合这台电脑。异地开桌请先用 03-Host.cmd 配置可信的 HTTPS 网址。"
      : "建桌后，点「复制邀请」把网址和邀请码一起私发给好友。";
    el("join-site").textContent = (local ? "本机页只适合同一台电脑。异地请先打开房主的 HTTPS 网址。" : "请在房主给的网址粘贴整段邀请。")
      + (site ? " 本站服务编号 " + site : "");
    updateHint();
  }
  // A long-lived tab may still show a previous process's catalogue. A public
  // read before each tagged submission catches a restart or a changed proxy.
  async function matches(expected, signal) {
    const response = await fetch("/api/games", { cache: "no-store", signal, redirect: "error" });
    if (!response.ok) throw new Error("games_unavailable");
    const current = (await response.json()).invitation_site;
    return tools.validSite(expected) && current === expected;
  }

  function hideText() {
    clearTimeout(timer);
    manual.value = "";
    manual.hidden = true;
  }
  function reset() {
    sequence++;
    hideText();
    active = null;
    fullButton.disabled = !target;
    codeButton.disabled = !code;
    link.disabled = false;
    link.hidden = true;
    confirm.disabled = false;
    reveal.hidden = true;
    el("share-origin").textContent = "";
    el("share-site").textContent = "";
    el("share-status").textContent = "";
    if (dialog.open) dialog.close();
  }
  function receipt(result) {
    code = result?.invite_code || null;
    target = code && tools.invitationTarget(location.origin, result.invite_origin, result.invitation_site);
  }
  function redraw(available) {
    if (!available) receipt(null);
    reset();
    el("invite-target").textContent = !code ? "" : !target ? "地址待核实"
      : target.confirm ? "需核对网址" : target.local ? "仅限本机" : "好友邀请";
    fullButton.title = !target ? "暂时无法核对地址，请刷新恢复后再复制邀请。"
      : target.confirm ? "先核对房主配置的 HTTPS 网址" : "复制加入地址与邀请码，请私下发送给可信好友";
    codeButton.textContent = "仅复制码";
  }
  function show(full, denied) {
    if (!dialog.open) {
      active = { full };
      el("share-title").textContent = !full ? "手动复制邀请码" : target.confirm ? "核对邀请地址" : "复制邀请";
      el("share-origin").textContent = full ? target.origin + "/?room=join" : "仅邀请码，不含网址";
      link.hidden = !full || !target.confirm;
      el("share-site").textContent = target ? "服务编号 " + target.site : "";
      el("share-guide").textContent = !full ? "请先让好友核对开桌网址。单独的邀请码无法识别服务。"
        : target.confirm ? "邀请网址与本页不同。请先核对开桌时填写的地址。可先把网址发给好友，双方编号一致后再发完整邀请。"
        : target.local ? "这个网址只能在房主电脑上使用。" : "请核对好友打开的网址和服务编号。";
      confirm.textContent = full ? "复制完整邀请" : "复制邀请码";
      dialog.showModal();
    }
    reveal.hidden = !denied;
    el("share-status").textContent = denied ? "浏览器未允许复制。可在周围无人观看时临时显示，再手动复制。" : "";
  }
  const content = full => full ? tools.invitation(target.origin, code, target.site) : code;
  link.addEventListener("click", async () => {
    if (!dialog.open || !active?.full || !target?.confirm || link.disabled) return;
    const attempt = ++sequence;
    hideText();
    link.disabled = confirm.disabled = true;
    reveal.hidden = true;
    let status;
    try {
      await navigator.clipboard.writeText(target.origin + "/?room=join");
      status = "已复制加入网址，不含邀请码。";
    } catch {
      status = "未能复制，请手动选取上方网址。";
    }
    if (attempt !== sequence || !dialog.open) return;
    link.disabled = confirm.disabled = false;
    el("share-status").textContent = status;
  });
  async function copy(full, approved = false) {
    if (!code || el("invite-wrap").hidden || (full && !target)) return;
    fullButton.textContent = "复制邀请";
    codeButton.textContent = "仅复制码";
    sequence++;
    if (full && target.confirm && !approved) return show(true, false);
    const attempt = sequence;
    const current = () => sequence === attempt && (!approved || dialog.open);
    const button = full ? fullButton : codeButton;
    hideText();
    fullButton.disabled = codeButton.disabled = true;
    link.disabled = confirm.disabled = true;
    reveal.hidden = true;
    try {
      await navigator.clipboard.writeText(content(full));
    } catch {
      if (current()) show(full, true);
      return;
    } finally {
      if (current()) {
        link.disabled = confirm.disabled = false;
        fullButton.disabled = !target;
        codeButton.disabled = !code;
      }
    }
    if (!current()) return;
    reset();
    const saved = sequence;
    button.textContent = "已复制";
    setTimeout(() => {
      if (saved === sequence) button.textContent = full ? "复制邀请" : "仅复制码";
    }, 2500);
  }
  fullButton.addEventListener("click", () => copy(true));
  codeButton.addEventListener("click", () => copy(false));
  confirm.addEventListener("click", () => { if (active) void copy(active.full, true); });
  reveal.addEventListener("click", () => {
    if (!dialog.open || !active || reveal.hidden || document.hidden) return;
    hideText();
    manual.value = content(active.full);
    manual.hidden = false;
    manual.focus();
    manual.select();
    timer = setTimeout(hideText, 15_000);
  });
  dialog.addEventListener("close", () => { if (!dialog.open && active) reset(); });
  dialog.addEventListener("cancel", hideText);
  window.addEventListener("blur", hideText);
  window.addEventListener("pagehide", reset);
  document.addEventListener("visibilitychange", () => { if (document.hidden) hideText(); });
  input.addEventListener("input", updateHint);
  catalog(null);
  globalThis.TokenGoldInvitations = Object.freeze({ catalog, parse, matches, receipt, redraw,
    rejected(message) { errorShown = message; hint.hidden = true; },
    issue() { return input.value.trim() ? parse().issue : undefined; },
    clearInput() { input.value = ""; updateHint(); },
  });
})();
