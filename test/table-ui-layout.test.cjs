"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "web/table/index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "web/table/table.css"), "utf8");
const js = fs.readFileSync(path.join(root, "web/table/table.js"), "utf8");

test("邀请码呈现可重复恢复，离桌或无邀请码的加入回执会清除旧文字", () => {
  const vm = require("node:vm");
  const source = js.match(/^function renderInvite\(code\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(source, "必须执行实际呈现函数");
  const nodes = Object.fromEntries(["invite-code", "invite-wrap", "copy-invite"].map(id => [id, {}]));
  const context = vm.createContext({ el: id => nodes[id] });
  vm.runInContext(source, context);
  for (const code of ["first-invite", null, "next-invite", undefined, "", "   ", 123, "<b>plain text</b>"]) {
    context.code = code;
    vm.runInContext("renderInvite(code)", context);
    const available = typeof code === "string" && code.trim() !== "";
    assert.equal(nodes["invite-code"].textContent, available ? code : "");
    assert.equal(nodes["invite-wrap"].hidden, !available);
    assert.equal(nodes["copy-invite"].disabled, !available);
    assert.equal(nodes["copy-invite"].textContent, "复制");
    assert.equal(nodes["invite-code"].innerHTML, undefined);
  }
});

test("普通本席入口只在设置非折叠区，高级下载共享表单但明确分离", () => {
  const config = html.indexOf('id="config-main"'), normal = html.indexOf('id="model-seat-connection"');
  const advanced = html.indexOf('id="model-connection-panel"');
  assert.ok(normal > config && advanced > normal);
  const ordinary = html.slice(normal, advanced);
  for (const id of ["model-connect-seat", "model-consent", "model-unbind", "model-connection-state", "model-profile-version"])
    assert.ok(ordinary.includes(`id="${id}"`), `${id}应在普通卡片`);
  assert.match(html, /id="model-bind-download"[^>]*form="model-bind-form"/);
  assert.doesNotMatch(ordinary, /<code>|下载回退文件|connection:activate/);
  assert.doesNotMatch(html.slice(html.lastIndexOf("<details", advanced), html.indexOf(">", advanced)), /\bopen\b/);
});

test("TokenGold 平台壳按游戏、AI、系统分组且私人牌桌拥有建房入口", () => {
  assert.match(html, /id="entry-view"[^>]*data-surface="setup"/);
  assert.match(html, /id="table-main"[^>]*data-surface="game"/);
  assert.match(html, /class="brand" aria-label="TokenGold"/);
  assert.match(html, /class="game-workspace"/);
  assert.match(html, /class="table-stage"/);
  assert.match(html, /class="table-felt"/);
  assert.match(html, /class="side-panel" aria-label="公开时间线"/);
  assert.match(html, /id="nav-games-label">游戏</);
  assert.match(html, /class="nav-parent"[^>]*>[\s\S]*?德州扑克/);
  assert.match(html, /id="nav-game"[\s\S]*?aria-controls="entry-view table-main"/);
  assert.doesNotMatch(html.match(/id="nav-game"[^>]*>/)?.[0] ?? "", /\bdisabled\b/,
    "未入桌时私人牌桌导航也必须可用");
  assert.match(html, /id="nav-ai-label">AI</);
  assert.match(html, /id="nav-studio"[^>]*aria-controls="ai-studio-main"/);
  assert.match(html, /id="nav-system-label">系统</);
  assert.match(html, /id="nav-settings"[^>]*aria-controls="config-main"/);
  assert.match(html, /id="config-main"[^>]*data-surface="settings"/);
  assert.ok(html.indexOf('id="create-form"') < html.indexOf('id="ai-studio-main"'),
    "创建/加入只能留在私人牌桌入口，不得塞进设置或 AI 工作室");
  assert.doesNotMatch(html, /Codex Poker Table|CODEX TABLE PROTOCOL/,
    "产品页不应伪装成 Codex 官方客户端");
});

test("连接与设备提供本机 Agent 向导并诚实区分候选接线与真实验证", () => {
  const settingsAt = html.indexOf('id="model-connection-panel"');
  const configAt = html.indexOf('id="config-main"');
  const tableAt = html.indexOf('id="table-main"');
  const tableEnd = html.indexOf("</main>", tableAt);
  assert.ok(configAt > tableEnd && settingsAt > configAt,
    "本人设置不能继续占用主牌桌");
  assert.ok(settingsAt > html.indexOf('id="connection-title"'), "连接控件必须归入连接与设备章节");
  assert.match(html, /连接我的 Codex/);
  assert.match(html, /测试 AI 响应/);
  assert.match(html, /真实 AI 测试会消耗一次宿主额度/);
  assert.match(html, /未建房也可连接我的 Codex 并测试 AI 响应/);
  assert.match(html, /仅本人设置可见，不等于实战验收/);
  assert.match(html, /id="agent-seat-status"/);
  const steps = html.match(/<ol class="agent-steps">([\s\S]*?)<\/ol>/)[1];
  assert.equal((steps.match(/<li /g) ?? []).length, 4);
  assert.doesNotMatch(steps, /本席/);
  assert.match(html, /停止等待不等于撤销本席授权/);
  assert.match(html, /id="model-connect-seat"[^>]*>接入本席 AI</);
  assert.match(html, /id="model-bind-download"[^>]*>下载手动连接文件</);
  assert.match(js, /activating: "正在接入本席"/);
  assert.match(js, /resuming: "正在恢复本席控制"/);
  assert.match(js, /testing: "正在测试 AI 响应"/);
  assert.match(html, /id="model-recover-seat"[^>]*>恢复本席 AI</);
  assert.match(html, /旧窗口将失去本席控制/);
  assert.doesNotMatch(html, /测试 AI 响应（尚未开放）/);
  assert.match(html, /id="agent-progress"[^>]*max="4"/);
  const detailsTag = html.slice(html.lastIndexOf("<details", settingsAt), html.indexOf(">", settingsAt) + 1);
  assert.doesNotMatch(detailsTag, /\bopen\b/, "本人设置必须默认折叠");
  assert.ok(html.indexOf('id="actions"') < tableEnd, "真人动作区必须留在牌桌主区");
  for (const id of ["model-bind-form", "modelWakeForm", "model-consent", "modelWakeConsent"]) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, "不能克隆连接表单或授权框");
  }
});

test("AI 工作室显式读写本机档案与继承覆盖，能力和记忆不伪装为已交付", () => {
  const studioAt = html.indexOf('id="ai-studio-main"');
  const settingsAt = html.indexOf('id="config-main"');
  const studio = html.slice(studioAt, settingsAt);
  assert.ok(studioAt > 0 && settingsAt > studioAt);
  for (const id of ["ai-profile-name", "ai-profile-avatar", "ai-profile-persona",
    "ai-behavior-default", "ai-behavior-custom", "ai-max-speeches", "ai-max-wait"]) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} 必须恰好一份`);
  }
  assert.match(studio, /id="ai-max-speeches"[^>]*value="6"/);
  assert.match(studio, /id="ai-max-wait"[^>]*value="25"/);
  assert.equal((studio.match(/>未开放</g) ?? []).length, 3,
    "能力总览、Skills 和记忆都要明确标未开放");
  assert.doesNotMatch(studio, /<button[^>]*>\s*(?:安装|训练|打开市场|启用 Skill)/,
    "未开放模块不能提供假操作");
  for (const action of ["read", "save", "restore", "import"]) assert.match(studio, new RegExp(`id="ai-profile-${action}"`));
  for (const key of ["name", "avatar", "persona"]) assert.match(studio, new RegExp(`id="ai-inherit-${key}"`));
  assert.match(js, /wired_to_table_ai:\s*agentUiView\(\)\.approved/);
  assert.doesNotMatch(js, /writeLocalPreference\(AI_STUDIO_STORAGE_KEY/);
  assert.match(js, /AI_STUDIO_STORAGE_KEY\s*=\s*"tokengold\.ai-studio\.v1"/);
});

test("主题和字号是有界本机偏好，不与席位会话共用持久存储", () => {
  assert.match(html, /data-theme="system" data-font-size="medium"/);
  assert.match(html, /id="appearance-theme"[\s\S]*?value="system"[\s\S]*?value="light"[\s\S]*?value="dark"/);
  assert.match(html, /id="appearance-font-size"[\s\S]*?value="small"[\s\S]*?value="medium"[\s\S]*?value="large"/);
  assert.match(css, /:root\[data-resolved-theme="dark"\]/);
  assert.match(css, /:root\[data-font-size="small"\]/);
  assert.match(css, /:root\[data-font-size="large"\]/);
  assert.match(js, /APPEARANCE_STORAGE_KEY\s*=\s*"tokengold\.appearance\.v1"/);
  assert.match(js, /sessionStorage\.setItem\(SESSION_STORAGE_KEY, token\)/,
    "会话令牌继续只使用标签页级 sessionStorage");
  assert.doesNotMatch(js, /localStorage\?*\.setItem\(SESSION_STORAGE_KEY|localStorage\.setItem\(SESSION_STORAGE_KEY/,
    "席位会话令牌不得进入外观偏好的 localStorage");
});

test("席位由当前查看者和实际 1–4 席生成视觉位置，单挑不是固定身份布局", () => {
  assert.match(js, /1:\s*\["bottom"\]/);
  assert.match(js, /2:\s*\["bottom",\s*"top"\]/);
  assert.match(js, /3:\s*\["bottom",\s*"left",\s*"right"\]/);
  assert.match(js, /4:\s*\["bottom",\s*"left",\s*"top",\s*"right"\]/);
  assert.match(js, /findIndex\(\(seat\) => seat\.is_viewer\)/);
  assert.match(js, /li\.dataset\.position = position/);
  assert.doesNotMatch(css, /data-seat(?:-id)?=["']?[abcd]["']?/i,
    "CSS 不得按固定 a/b/c/d 身份摆座位");
});

test("浅色椭圆牌桌、窄屏流式座位和底部动作坞都有可执行样式", () => {
  assert.match(css, /color-scheme:\s*light/);
  assert.match(css, /\.table-felt\s*\{[\s\S]*?border-radius:\s*50%/);
  for (const position of ["top", "bottom", "left", "right"]) {
    assert.match(css, new RegExp(`\\.seat\\[data-position="${position}"\\]`));
  }
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.seats\s*\{[\s\S]*?position:\s*static/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.actions\s*\{[\s\S]*?position:\s*relative/);
  assert.match(css, /\.seat-bubble\[data-speaker="SEAT_AI"\]/);
  assert.match(css, /\.bubble\[data-speaker="SEAT_AI"\]/);
});

test("机器视图说明当前工作面、席数与设置开合且不恢复旧牌桌接口", () => {
  assert.match(js, /surface:\s*state\.workspace === "game" && state\.sessionToken === null \? "setup" : state\.workspace/);
  assert.match(js, /seat_count:\s*state\.view\?\.seats\?\.length \?\? 0/);
  assert.match(js, /settings_open:\s*state\.workspace === "settings",/);
  assert.match(js, /advanced_connection_open:\s*state\.workspace === "settings"[\s\S]*?model-connection-panel/);
  assert.match(js, /studio_open:\s*state\.workspace === "studio"/);
  assert.match(js, /scope_confirmation_open:\s*el\("scope-gate"\)\.hidden === false/);
  assert.doesNotMatch(js, /\/api\/table\//, "不能恢复旧固定席位 API");
  assert.doesNotMatch(js, /URLSearchParams|location\.search/, "不能恢复 URL 凭据入口");
});
