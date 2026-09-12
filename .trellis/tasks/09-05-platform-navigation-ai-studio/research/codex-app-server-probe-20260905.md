# Codex App Server 阶段 0 事实记录（2026-09-05）

## 边界

- 本记录只覆盖本机 `codex-cli 0.145.0` 的 stdio App Server 握手、目录读取、临时任务元数据和 MCP 状态。
- 所有宿主任务均使用 `ephemeral: true`，未创建持久 TokenGold 游戏任务。
- 没有调用 `turn/start`，没有真实模型生成、牌桌 `ai.start/ai.resolve`、公开发言或额度时延样本。
- 确定性 `turn/start` / `turn/completed` 结果来自测试假服务，不能替代真实模型证据。

## 已执行事实

1. `codex --version` 返回 `codex-cli 0.145.0`；`codex app-server --help` 表明默认支持 `stdio://`。
2. 本机生成的 experimental JSON Schema 证明当前版本包含 `initialize`、`model/list`、`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`、`mcpServerStatus/list` 与 `turn/completed`；生成物保留在被 Git 忽略的 `.trellis/.runtime/appserver-schema-probe/`。
3. 新客户端经独立检查修复后，确定性聚焦测试最终为 26/26 通过；连同既有错误码注册表共 40/40 通过，约 0.39 秒。覆盖握手、运行时元数据、持久/临时任务分离、模型/MCP 清单清洗、乱序响应、结构化终态、硬超时、取消、错误脱敏、畸形/超限输出、重复 ID 和清理；还证明 `turn/start` 在取得 turn ID 前结果不确定时会关闭其自有子进程，失败/取消后的模型文本不会残留。
4. 真实 App Server 握手与 `model/list` 通过，返回 8 个可见模型；目录默认项为 `gpt-6-astra / medium`。这只是目录默认值，不等于实际任务配置。
5. 真实临时任务的 `thread/start` 回执返回实际运行配置 `gpt-5.6-sol / openai / max`，与用户级 Codex 配置一致；这证明任务回执应作为运行时来源，不能从模型目录默认项猜测。
6. 在 `H:/tokengold` 作为任务项目根时，真实 `mcpServerStatus/list` 找到 `tokengame_project`，其模型可见工具名为 `tokengame_table`；没有调用该工具。
7. 真实 MCP 状态读取连同宿主 MCP 初始化约需 31 秒（工具观测墙钟，协议内部各阶段耗时 unknown）。它不适合作为 25 秒牌局响应链中的同步步骤，应放在连接/诊断阶段并缓存结果。

## 发现的边界

- 当任务 cwd 为 `H:/tokengold/tokengame`、但用户级信任只登记 `H:/tokengold` 时，临时任务能启动且返回真实模型元数据，但 MCP 清单不含 `tokengame_project`。
- 同一宿主改用已信任且含项目 MCP 配置的 `H:/tokengold` 作为任务项目根后，`tokengame_project` 可见。因此“App Server 可用”与“TokenGame MCP 已加载”必须分成两个门，不得合并为一个绿色状态。
- 原始 MCP 清单在本机可能产生超过 256 KiB 的单条 JSONL 响应；客户端首次按 256 KiB 上限正确失败为 `app_server_line_limit`。实现随后改成每页最多 10 个服务并保持 1 MiB 单行、4 MiB 进程累计上限，真实分页读取通过。
- `configCwd` 和游戏任务 `cwd` 已在客户端建模为不同概念，但这不是信任绕过。最终 Agent 必须选择真实已授权项目根，或在用户明确授权的安装流程中建立项目信任；不能从网页静默扩大信任范围。

## 当前裁决

- `stdio handshake`：pass。
- `model catalog`：pass。
- `ephemeral thread runtime metadata`：pass。
- `TokenGame MCP inventory on trusted configured root`：pass。
- `persistent dedicated game task`：deterministic only；real host not_run。
- `real turn structured output`：not_run。
- `25 秒内真实模型终态`：not_run。
- `开发任务与游戏任务并发隔离`：not_run。
- `真实 MCP 工具调用`：not_run。

因此阶段 0 已消除“本机是否存在可编程 App Server”和“能否获得真实模型/推理强度、MCP 清单”的首层未知，但还不能切换产品默认路径。
