"use strict";

const http = require("node:http");
const { connectionOrigin } = require("../../../src/shared/model-connection-file.cjs");
const { UUID, DEFAULT_AGENT_PORT } = require("../../../src/shared/agent-protocol.cjs");

function requestTicket(port, payload) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/v1/local/session-links", method: "POST",
      headers: { "content-type": "application/json", "x-tokengold-local-client": "session-launch-v1" } }, response => {
      const chunks = [];
      let size = 0;
      response.on("data", chunk => {
        size += chunk.length;
        if (size > 2048) req.destroy(new Error("invalid_receipt"));
        else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        try {
          if (response.statusCode !== 200) throw Error("binding_unavailable");
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("binding_timeout")), 5000);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
}

async function bindSession(args, environment = process.env, issue = requestTicket) {
  const thread = environment.CODEX_THREAD_ID;
  if (typeof thread !== "string" || !UUID.test(thread)) throw Error("current_session_required");
  let tableOrigin = "http://127.0.0.1:7802", selectedTable = false, secondary = false, game = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--table" && !selectedTable && typeof args[i + 1] === "string") {
      tableOrigin = connectionOrigin(args[++i]);
      selectedTable = true;
    } else if (args[i] === "--secondary" && !secondary) secondary = true;
    else if (args[i] === "--game" && !game) game = true;
    else throw Error("invalid_arguments");
  }
  const schema = game ? "tokengold.agent.session-link.request.v2" : "tokengold.agent.session-link.request.v1";
  const receipt = await issue(DEFAULT_AGENT_PORT + Number(secondary), { schema,
    thread_id: thread.toLowerCase(), table_origin: tableOrigin });
  if (receipt?.ok !== true || receipt.schema !== "tokengold.agent.session-link.v1"
    || typeof receipt.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(receipt.token)) throw Error("invalid_receipt");
  // A fresh document must process the fragment even when the player pastes
  // the link into an already open table. Only the public marker reaches HTTP.
  return `${tableOrigin}/?from=codex#tg-session=${secondary ? "secondary" : "primary"}.${receipt.token}`;
}

if (require.main === module) bindSession(process.argv.slice(2)).then(link => {
  process.stdout.write(`复制下面整行链接，在 TokenGold「设置 → 连接与设备 → 手动连接」中粘贴。保留 #tg-session= 开头的授权部分。五分钟内可配对一次。\n${link}\n`);
}).catch(error => {
  process.stderr.write(error.message === "current_session_required" ? "请在准备使用的 Codex 会话中让助手执行连接。\n"
    : "未能生成会话链接。请确认新版 Codex 本机助手已启动，并检查参数（可选 --game、--table <牌桌地址>、--secondary）。\n");
  process.exitCode = 1;
});
module.exports = { bindSession, requestTicket };
