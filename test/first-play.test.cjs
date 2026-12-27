"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../src/shared/game-catalog.js");
const { startBeta } = require("../src/run-beta.cjs");

// 只模拟原生节点和监听器。入口没有网络、表单或会话依赖。
async function mount(storage, games = catalog) {
  const { mountFirstPlay } = await import("../web/table/first-play.mjs");
  const nodes = [];
  const doc = {
    defaultView: { localStorage: storage },
    getElementById(id) { assert.equal(id, "create-game"); return select; },
    createElement(tag) {
      const item = {
        tag, ownerDocument: doc, events: {}, attrs: {}, children: [], textContent: "",
        setAttribute(name, value) { this.attrs[name] = value; },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
        focus() { doc.activeElement = this; },
        addEventListener(name, handler) { this.events[name] = handler; },
      };
      nodes.push(item);
      return item;
    },
  };
  const select = doc.createElement("select");
  select.value = "holdem";
  const root = doc.createElement("div");
  root.hidden = true;
  mountFirstPlay(root, games);
  assert.equal(root.hidden, false);
  for (const node of nodes.filter(node => node.tag === "button")) assert.equal(node.type, "button");
  const find = (name, index = 0) => nodes.filter(node => node.className === "first-play-" + name)[index];
  return { doc, select, find, click: (name, index) => find(name, index).events.click() };
}

test("首次三步指引解释真实操作和隐私，切换预览不改变建房游戏，结束可重看", async () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  const { doc, select, click, find } = await mount(storage);
  assert.equal(find("panel").hidden, false);
  assert.equal(find("step").attrs["aria-current"], "step");
  assert.match(find("description").textContent, /邀请码加入.*公开范围.*买入.*我准备好了/);
  assert.equal(doc.activeElement, undefined);
  click("next");
  assert.match(find("description").textContent, /不接 AI 也能玩.*全桌可见.*底牌.*摊牌/);
  assert.equal(find("preview").hidden, true);
  click("next");
  assert.equal(find("preview").hidden, false);
  assert.match(find("description").textContent, /结算.*钱包.*本手后暂离/);
  assert.match(find("rules").textContent, /跟注.*倒计时.*过牌.*弃牌/);
  click("game", 1);
  assert.match(find("rules").textContent, /闷牌.*跟注翻倍.*倒计时.*超时弃牌/);
  assert.equal(select.value, "holdem");
  assert.equal(find("game", 1).attrs["aria-pressed"], "true");
  click("game", 0);
  select.value = "zhajinhua";
  select.events.change();
  assert.equal(find("game", 1).attrs["aria-pressed"], "true");
  assert.equal(data.size, 0);
  assert.equal(find("next").textContent, "完成");
  click("next");
  assert.equal(find("panel").hidden, true);
  assert.equal(doc.activeElement, find("reopen"));
  assert.deepEqual([...data.values()], ["1"]);
  const second = await mount(storage);
  assert.equal(second.find("panel").hidden, true);
  second.click("reopen");
  assert.equal(second.find("panel").hidden, false);
  assert.equal(second.doc.activeElement, second.find("step"));
});

test("选搭档示例分别展示本人和对手视角，底牌和本机反馈不进入对方视角", async () => {
  const storage = [];
  const { find, click, select } = await mount({ getItem: key => storage.push(key), setItem: () => storage.push("write") });
  const visible = side => find(side).children.map(child => child.textContent).join("");
  const { questions } = require("../src/shared/companion-presets.js");
  assert.equal(find("demo").hidden, true);
  click("step", 1);
  assert.equal(find("demo").hidden, false);
  assert.equal(find("views").attrs.role, "status");
  assert.equal(find("choice").attrs["aria-pressed"], "true");
  assert.equal(visible("self"), "A♠A♥");
  assert.equal(visible("peer"), "◆◆");
  click("choice", 1);
  assert.equal(visible("peer"), questions.find(q => q.id === "read").text);
  assert.equal(visible("self"), visible("peer"));
  assert.match(find("why").textContent, /内置提问.*不接收自由聊天原文/);
  click("choice", 2);
  assert.equal(visible("self"), visible("peer"));
  assert.match(visible("peer"), /对 A/);
  assert.match(find("why").textContent, /泄露底牌.*诈唬/);
  click("choice", 3);
  assert.equal(visible("self"), "想要简短");
  assert.equal(visible("peer"), "没有新消息");
  assert.match(find("why").textContent, /只留在本机/);
  assert.equal(select.value, "holdem");
  click("next");
  assert.equal(find("demo").hidden, true);
  click("step", 1);
  assert.equal(visible("peer"), "◆◆");
  select.value = "zhajinhua";
  select.events.change();
  assert.equal(visible("peer"), "◆◆◆");
  assert.equal(visible("self"), "A♠A♥8♣");
  assert.deepEqual(storage, ["tokengold.first-play.v1.dismissed"]);
});

test("示例支持方向键循环、首尾定位、原生按钮和 Escape，保留浏览器导航快捷键", async () => {
  const { doc, find, click } = await mount({});
  click("next");
  const keys = (i, key, destination, modifiers = {}) => {
    let prevented = false;
    find("choice", i).events.keydown({ key, ...modifiers, preventDefault() { prevented = true; } });
    assert.equal(prevented, destination !== null);
    if (destination === null) return;
    assert.equal(doc.activeElement, find("choice", destination));
    for (let j=0; j<4; j++) {
      assert.equal(find("choice", j).attrs["aria-pressed"], String(j === destination));
      assert.equal(find("choice", j).attrs["aria-controls"], find("views").id);
    }
  };
  keys(0, "ArrowLeft", 3);
  keys(3, "ArrowRight", 0);
  keys(0, "End", 3);
  keys(3, "Home", 0);
  keys(0, "ArrowRight", null, { altKey: true });
  keys(0, "Enter", null);
  keys(0, " ", null);
  assert.equal(find("choice", 0).attrs["aria-pressed"], "true");
  find("panel").events.keydown({ key: "Escape" });
  assert.equal(find("panel").hidden, true);
  assert.equal(doc.activeElement, find("reopen"));
});

test("浏览器拒绝存储仍可跳过、重开、按步跳读和用 Escape 收起，新游戏可回退到桌规", async () => {
  const blocked = () => { throw new Error("storage disabled"); };
  const { find, click } = await mount({ getItem: blocked, setItem: blocked }, [{ id: "new", name: "第三款", rules: "新桌规" }]);
  click("skip");
  assert.equal(find("panel").hidden, true);
  click("reopen");
  click("step", 2);
  assert.equal(find("rules").textContent, "新桌规");
  find("panel").events.keydown({ key: "Escape" });
  assert.equal(find("panel").hidden, true);
});

test("隔离的本机 Web 入口提供新手指引、样式、测试筹码补足与分游戏战绩挂载点", async t => {
  const server = await startBeta({ walletFile: ":memory:", env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" } });
  t.after(() => server.close());
  const html = await (await fetch(server.origin)).text();
  assert.match(html, /id="entry-view"[^>]*>[\s\S]*?id="first-play" hidden>[\s\S]*?id="route-create"/);
  for (const id of ["player-relief", "player-relief-hint", "player-game-stats"]) {
    assert.ok(html.includes('id="' + id + '"'));
  }
  for (const [file, mime] of [["first-play.mjs", "text/javascript"], ["first-play.css", "text/css"]]) {
    assert.ok(html.includes('"/' + file + '"'));
    const response = await fetch(server.origin + "/" + file);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("content-type").startsWith(mime));
    assert.match(await response.text(), /first-play/);
  }
});
