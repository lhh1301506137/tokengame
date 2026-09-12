# 设置页 Agent 向导验证

验证日期：2026-09-05（本地 Node 24.13.1、临时 Agent、真实 Chromium）。

## 当前事实

- `web/table/agent-connection.mjs` 负责本机 Agent 的发现、配对、授权状态、断开、超时和失败净化；凭据只在模块内存中。
- `web/table/table.js` 只在用户点击检查/连接时动态加载该模块。设置打开、工作面切换和页面初始化不自动访问 Agent。
- 向导的 5 步中当前最多完成前两步：本机可达、网页已授权；本席接入、Codex driver、真实 AI 测试仍为未开放。
- `render_game_to_text()` 只返回净化后的 Agent 状态，不返回 approval URL、grant、verifier、thread 或 activation ID。

## 验证结果

| 范围 | 结果 | 边界 |
| --- | --- | --- |
| UI/Agent 相邻 Node 回归（包含新增 Agent 模块 21 项） | 144/144，6242.116ms | `.trellis/.runtime/agent-wizard-adjacent-final.log`；Node 24.13.1 |
| 全库 Node 回归 | 1573/1573，86479.7781ms | `.trellis/.runtime/agent-wizard-full-final.log`；`npm test`，失败/取消/跳过/todo 均 0 |
| 真实 Chromium 设置页向导 | 31 项，12909ms | `output/playwright/agent-wizard-final/result.json`；临时本地 HTTP Agent、实际产品页面 |
| 截图与页面错误 | 通过 | `output/playwright/agent-wizard-final/`；pageerror 0 |

浏览器输出中的 409/403/连接拒绝分别对应“等待本机批准”“拒绝授权”和“Agent 已停止”的预期失败路径，不是脚本异常。

确定性单元测试覆盖两分钟配对、八小时grant到期、30秒状态过期、5秒HTTP截止、取消、Agent启动标识变化、错误响应与超大/无效UTF8、审批URL注入、断开回执丢失后的同键重试。浏览器补充模块下载取消/5秒超时和`pagehide`事件；最后一项是合成生命周期事件，不是完整BFCache资格实测。另用既有 web-game Skill 客户端检查设置页初始机器视图与截图，证据在 `output/playwright/agent-wizard-skill/`。

治理与理解产物收尾门禁也已执行：当前导航见证 `platform-generation-context-r3.json` 在当前
`PROJECT-PLAN-TREE.md` 字节上通过理解产物校验，结果见
`.trellis/.runtime/platform-artifact-validation-agent-wizard-r3.json`；本轮变更治理文本的
中文门禁通过，完整结果见 `.trellis/.runtime/agent-wizard-language-validation.json`。这两项是
字节/治理一致性证据，不是产品功能或独立审查证据。

## 失败与自查

- Node 正常链可通过但浏览器首次点击失败：未绑定的浏览器定时器以类实例为接收者触发 `Illegal invocation`。实际浏览器最小诊断定位后，改为绑定全局对象；后续同一产品流程成功。该限制补入前端事件规范，不把 Node 通过当成浏览器通过。
- 开发期夹具也有错误：旧 UI 文案断言、同时设置多处无效字段却期望版本错误、对`progress`调用输入框API、错选步骤，以及把协议待批准409当成未知错误。分别校正对应夹具；不放宽产品授权或协议校验。最初几次浏览器失败没有落盘JSON，只能依靠当前工具输出；后续脚本改为`finally`总是输出失败和清理结果，`agent-wizard-r2/result.json`保留最后一次失败。
- 主线程完成实现后回读了改动、API连接路径、快照净化、取消/清理、旧手动通道与上述测试。结论为 `APPROVE_WITH_NOTES`，`ai_generated`、`same_session_self`，不是独立审查或用户验收。阶段2独立审查缺失沿用原记录，不能据本切片关闭父任务。
- 若实际公网来源被浏览器本地网络策略阻止、宿主driver越权或测试响应误进公开时间线，必须重新判对应能力；本轮本地通过不能反驳这些反例。实测耗时均是单次脚本耗时，不是用户体验SLA或纯模型耗时；总开发token与完整重试成本为unknown。

## 未证明

- Codex driver、独立 TokenGold 游戏任务、席位自动激活、真实 AI 测试和牌桌内公开气泡。
- 公网 HTTPS 到 loopback、本地网络权限提示、双设备和真人验收。
- Node 22、本轮全量变异、独立阶段 2 复核。
