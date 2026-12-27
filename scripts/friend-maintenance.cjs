"use strict";

// Local, manual maintenance only. No Agent startup, host execution or network.
const path = require("node:path");
const { createInterface } = require("node:readline/promises");
const { verifyPackage } = require("./friend-start.cjs");

async function wizard({ ask, say, interactive = false, base }) {
  const { defaultFolder } = require("./friend-codex.cjs");
  const { maintenanceTarget, previewManagedRuns } = require("../src/agent/managed-maintenance.cjs");
  const cancel = () => { say("已取消，未归档。"); return 0; };
  say("助手回执维护 · 只检查你选的助手。请先在该助手窗口按 Ctrl+C，等它正常退出。");
  if (!interactive) { say("请在本机双击 07-Maintenance.cmd 操作。"); return cancel(); }
  try {
    const input = (await ask("输入 A 或 B 选择默认助手目录，也可拖入本人使用的 agent-launch.json。回车退出。\n> ")).trim();
    if (!input || input === "0") return cancel();
    const instance = input.toUpperCase(), standard = ["A", "B"].includes(instance);
    const file = standard ? path.join(defaultFolder(instance, base), "assistant", "agent-launch.json")
      : input.replace(/^"([^"]+)"$/, "$1");
    if (path.basename(file).toLowerCase() !== "agent-launch.json" || /[\x00-\x1f\x7f<>:"|*?]/.test(file.slice(2))) throw Error();
    const target = maintenanceTarget(file);
    if (standard && target.port !== (instance === "A" ? 7810 : 7811)) throw Error();
    const label = target.port === 7810 ? "助手 A" : target.port === 7811 ? "助手 B" : "自定义助手";
    const host = target.host === "claude_code" ? "Claude Code" : "Codex";
    const { report, archive } = previewManagedRuns(target);
    say(label + " · " + host + " · " + target.port + " · 只读检查");
    say("占用 " + report.used + " / " + report.limit + "，可归档 " + report.confirmed + "，未确认 " + report.unconfirmed + "。");
    if (report.agent_lock_present) {
      say("发现锁，未归档。请正常停止助手再检查。若仍有锁，请保留现场并反馈，切勿删除锁。");
      return 1;
    }
    say("未发现助手锁。没有确认退出的记录会保留在原位。");
    if (report.unconfirmed >= report.limit) say("未确认记录已占满容量，归档后仍无法继续使用助手。请保留记录并反馈。");
    if (!report.confirmed) { say("没有可以归档的回执。"); return 0; }
    const reply = await ask("仅移动上述已确认退出的回执，保留批次和原件，不改游戏会话。\n确认助手已停止并归档，请输入大写 ARCHIVE。回车取消。\n> ");
    if (reply.trim() !== "ARCHIVE") return cancel();
    const current = maintenanceTarget(file);
    if (current.host !== target.host || current.port !== target.port || current.stateDirectory !== target.stateDirectory) throw Error();
    const result = archive();
    if (result.status !== "completed") {
      say("归档未完整确认。请保留批次和剩余记录并反馈，不要直接重试。");
      return 1;
    }
    say("已归档 " + result.archived_confirmed + " 项，保留 " + result.unconfirmed + " 项。批次 " + result.archive_relative);
    if (result.unconfirmed < report.limit) say("可重新打开 05-AI.cmd，选择原启动文件。连接情况以实际检查为准。");
    return 0;
  } catch {
    say("维护未完成。请核对原启动文件与助手状态。配置或记录有变化、任务未确认或锁未释放时请保留现场，不要删锁或直接重试。");
    return 1;
  }
}

async function main() {
  verifyPackage(path.resolve(__dirname, ".."));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.exitCode = await wizard({
      ask: text => prompt.question(text), say: text => console.log(text),
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    });
  } finally { prompt.close(); }
}
if (require.main === module) main().catch(() => {
  console.error("请检查压缩包完整性，将原始 ZIP 重新解压到新的本机目录。");
  process.exitCode = 1;
});
module.exports = { wizard };
