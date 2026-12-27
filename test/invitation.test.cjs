"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const tools = require("../web/table/room-tools.js");
const { describe } = require("../web/table/connection-guide.js");
const source = file => fs.readFileSync(require.resolve("../web/table/" + file), "utf8");
const code = "Ab_7-".repeat(8) + "ABC", site = "01abcdef2345", other = "f".repeat(12);
const local = "http://127.0.0.1:7802", https = "https://friends.invalid";
const note = tools.invitation(https, code, site);

test("整段邀请带公开编号，去除换行仍可核对，旧版和单码不会伪造站点", () => {
  assert.equal(note, ["TokenGold 私人桌 · 服务编号 " + site, https + "/?room=join", "邀请码：" + code].join("\n"));
  for (const sep of ["", "\r\n", " "]) {
    assert.deepEqual(tools.parseInvitation(note.replaceAll("\n", sep), https, site), { code, site });
  }
  for (const address of [local, "http://[::1]", "http://localhost", "http://127.1.2.3"]) {
    const value = tools.invitation(address, code, site);
    assert.match(value, /仅限本机/);
    assert.deepEqual(tools.parseInvitation(value, address, site), { code, site });
    assert.match(tools.parseInvitation(value, address, other).error, /异地.*HTTPS/);
  }
  for (const value of [code, "邀请码: " + code, "邀请码：" + code, tools.invitation(https, code)]) {
    assert.deepEqual(tools.parseInvitation(value, https, other), { code });
  }
});

test("地址、编号和完整性分别校验，错误和排查摘要都不回显粘贴内容", () => {
  const reject = (value, origin, id, issue) => {
    const result = tools.parseInvitation(value, origin, id);
    assert.equal(result.issue, issue);
    assert.ok(result.error && !result.code);
    const diagnostic = describe({previewIssue:result.issue, raw:value, origin, id});
    assert.match(diagnostic.rows[0].value, /服务编号|地址不一致|邀请不完整/);
    for (const secret of [code, site, other, https]) assert.ok(!JSON.stringify([diagnostic,result]).includes(secret));
  };
  reject(note, local, site, "address");
  reject(note, https, undefined, "catalog");
  reject(note, https, other, "site");
  reject(https + "/?room=join", https, site, "link");
  for (const bad of [note + "\n再来一条", note.replace(site,""), note.replace(site, site.toUpperCase()),
    note.replace(site, site + "f"), note.replace(https, "https://guest@friends.invalid"),
    note.replace("join", "join#secret"), note.replace("join", "join&k=v"), "https://else.invalid/" + code]) {
    reject(bad, https, site, "format");
  }
  assert.throws(() => tools.invitation(https, code, "bad"));
  assert.throws(() => tools.invitation("https://user@friends.invalid", code, site));
});

test("只允许规范 HTTPS 覆盖当前网址，换地址需核对，异常配置不静默退回本机", () => {
  assert.deepEqual(tools.invitationTarget(local, https, site), { origin:https, site, local:false, confirm:true });
  assert.equal(tools.invitationTarget(https, https, site).confirm, false);
  assert.deepEqual(tools.invitationTarget(local, undefined, site), { origin:local, site, local:true, confirm:false });
  for (const target of [null, "", "http://other.invalid", https + "/game", https + "?room=join", https + "#tg-session=x",
    "https://a@friends.invalid", "file:///x", "https://x.invalid:443", [https]]) {
    assert.equal(tools.invitationTarget(local, target, site), null);
  }
  assert.equal(tools.invitationTarget(local, https, null), null);
});

function page(writeText) {
  const nodes = new Map(), timers = new Map(), window = {};
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { textContent:"", value:"", hidden:false,
      addEventListener(type, cb) { this[type] = cb; }, setAttribute(k,v){this[k]=v;},
      showModal() { this.open = true; }, focus() {}, select() { this.selected = this.value.length; },
    });
    return nodes.get(id);
  }
  // Native close and the close event are separate operations.
  const dialog = el("invite-share");
  const listen = dialog.addEventListener;
  dialog.addEventListener = function(type, cb) { listen.call(this, type === "close" ? "closed" : type, cb); };
  dialog.close = function() { this.open = false; this.closed(); };
  const context = vm.createContext({TokenGoldRoomTools:tools, location:new URL(local), navigator:{clipboard:{writeText}},
    document:{getElementById:el,addEventListener(type,cb){this[type]=cb;}}, window,
    setTimeout(cb, ms){timers.set(cb,ms);return cb;},clearTimeout(cb){timers.delete(cb);} });
  window.addEventListener = (type, cb) => {window[type]=cb;};
  vm.runInContext(source("invitation-ui.js"), context);
  const ui = context.TokenGoldInvitations;
  ui.receipt({invite_origin:https, invitation_site:site, invite_code:code});
  ui.redraw(true);
  return {el, ui, context, timers, dialog};
}

test("复制中锁住两个入口，旧回执迟到不会打开新提示或带回前一桌", async () => {
  let reject, writes = 0;
  const {el,ui,dialog} = page(() => new Promise((_,fail) => {writes++;reject=fail;}));
  const copy = el("copy-invite").click();
  assert.ok(el("copy-invite").disabled && el("copy-invitation").disabled);
  ui.redraw(false);
  reject(new Error("late"));
  await copy;
  assert.equal(writes, 1);
  assert.ok(!dialog.open);
  assert.equal(el("invite-target").textContent, "");
  assert.ok(el("copy-invite").disabled && el("copy-invitation").disabled);
  await el("copy-invite").click();
  assert.equal(writes, 1);
});

test("跨址只在核对后复制，剪贴板失败不自动回显，失焦、后台、超时和离桌清空临时显示", async () => {
  const attempted = [];
  const {el,ui,context,timers,dialog} = page(async value => {attempted.push(value);throw new Error("no");});
  ui.catalog({invitation_site:other});
  await el("copy-invitation").click();
  assert.deepEqual(attempted, []);
  assert.ok(dialog.open);
  assert.equal(el("share-origin").textContent, https + "/?room=join");
  await el("share-link").click();
  assert.ok(el("share-reveal").hidden);
  el("share-copy").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(el("share-reveal").hidden, false);
  assert.deepEqual(attempted, [https + "/?room=join", note]);
  const manual = el("share-text");
  assert.equal(manual.value, "");
  for (const close of [context.window.blur, () => {context.document.hidden=true;context.document.visibilitychange();},
    () => [...timers.keys()][0](), () => ui.redraw(false)]) {
    context.document.hidden=false;
    el("share-reveal").click();
    assert.equal(manual.value,note);
    assert.equal(manual.selected, note.length);
    assert.deepEqual([...timers.values()], [15000]);
    close();
    assert.equal(manual.value, "");
    assert.ok(manual.hidden);
  }
  assert.ok(!dialog.open);
});

test("加入表单缺少解析组件时无法透传原文，预览 POST 禁止跟随重定向", async () => {
  const table = source("table.js");
  const nodes = new Map(), el = id => {
    if (!nodes.has(id)) nodes.set(id,{ addEventListener(name,cb){this[name]=cb;},focus(){},value:note });
    return nodes.get(id);
  };
  const requests = [];
  const sandbox = vm.createContext({el,stageEntry(){assert.fail("组件缺失时不应发起核对");},
    fetch:async(path,opts)=>{requests.push({path,...opts});return {ok:true,json:async()=>({ok:true})};} });
  vm.runInContext(table.match(/^el\("join-form"\)\.addEventListener[\s\S]*?^}\);/m)[0],sandbox);
  el("join-form").submit({preventDefault(){}});
  assert.match(el("entry-error").textContent,/组件未加载/);
  assert.doesNotMatch(source("index.html").match(/<input id="join-code"[^>]+>/)[0], /\bname=/);
  vm.runInContext(table.match(/^async function post\([\s\S]*?^}/m)[0],sandbox);
  await sandbox.post("/api/room/preview", {invite_code:code}, {inviteSite:site});
  assert.equal(requests[0].redirect,"error");
  assert.equal(requests[0].headers["x-tokengold-invitation-site"],site);
  assert.deepEqual(JSON.parse(requests[0].body),{invite_code:code});
});
