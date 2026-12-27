# Claude Code 游戏驱动

## 1. 范围与触发

`DEC-20261015-001` 选定 Claude Code 运行时。Windows x64 的本机 Agent 可通过显式 v2 配置接入原生 CLI，牌桌网页在两个本机助手间选择。设备准备、私测响应和权威同手公开是三个独立结果。

两宿主共用 `game-ai-contract.cjs` 的上下文复制、提示、JSON Schema 和决定解析，不复制德扑规则。Codex 保留原函数导出、错误码、持久任务与生命周期。

## 2. 签名

```js
createClaudeCodeGameDriver({ executable, cwd }, { transportFactory, now?, setTimeout?, clearTimeout? })
// driver: connect / evaluate / testAiResponse / status / close，调用参数与既有席位驱动对应。
transportFactory() // 同步，只构造本机包装器；不登录、不隐式发模型请求。
transport.run(request, { signal, timeoutMs })
// => { exitCode, stdout, cleanup_ok }
transport.close() // => { cleanup_ok }
```

`configuredDriverFactory` 从本机启动文件选择宿主。v2 明确提供 `host`、`instance.port` 与 `instance.state_directory`。旧 v1 Codex 文件继续选择默认端口和状态目录。Claude 需要独立的 `.exe`、游戏目录和经检查的进程管理程序包。工厂与连接准备可以读文件，模型仅由明确私测或已接入本席的评估触发。

## 3. 请求和响应合同

- 每次评估或私测创建独立 UUID。正式传输逐字段核对驱动请求，再映射为 16 个原生参数，包括 `--print`、流式 JSON 输入和输出、`--verbose` 和共享 schema。发送一条 JSONL 用户消息，只在收到最终 result 后结束输入。中间消息只用于识别流边界。私测使用独立固定提示。
- 固定候选参数包含 `--safe-mode`、`--tools ""`、`--strict-mcp-config`及显式空 MCP 配置、`--disable-slash-commands`、`--no-chrome`、`--permission-mode dontAsk`、`--permission-prompts none`、`--no-session-persistence`和本次`--session-id`。这是安装版帮助支持的候选请求，不是实际执行隔离证明。
- 不传 `--bare`、`--continue`、`--resume`、API Key、模型或推理强度覆盖。默认值由用户现有 Claude Code 运行环境决定，不承诺跟随 Desktop 某个聊天框的选择。官方[程序化调用说明](https://code.claude.com/docs/en/headless)说明 `--bare` 不读取订阅 OAuth，故不采用它实现本产品的免另填 Key 目标。
- 当前每次评估只使用权威快照及已保存的本席档案。原生参数组合已由假 CLI 核对，已安装 Claude Code 对现有账号的实际行为仍待私测。
- 请求数据沿用 48 KiB、24 层、12000 节点的结构限制；凭据形状字段、访问器和循环拒收，布尔 `credential_revoked` 保持原例外。它不是任意秘密检测器，上游仍须提供本席权威投影。
- 传输须在运行已收尾后才完成 Promise，输出最多 64 KiB，并明确 `cleanup_ok:true`。只接受退出码 0 的单个 JSON 终态，要求 `type=result/subtype=success/is_error=false`、同一 `session_id`、空 `permission_denials`、精确 `structured_output.decision`。只返回 `silent/public_speech`；普通 `result` 文本、中间消息、费用与其他元数据不作为输出。
- 发言沿用最多 140 字素、4096 UTF-16 码元。私测回执标识 `host:claude_code/source:cli_result`，模型、提供商和强度为 `unknown`。正式传输准备后状态为 `connection_verification:local_preflight` 和 `candidate_only:false`。仅注入普通替身时保持候选状态。工具隔离标志仍为 `not_verified`。

## 4. 校验与错误

缺传输或非法本机配置为 `driver_configuration_invalid`；非法输入为 `driver_input_invalid`；未连接、并发、取消分别为 `driver_not_connected/driver_busy/driver_cancelled`。坏终态与错会话为 `driver_response_invalid`，非零退出或原始异常去敏为 `driver_host_failed`。复用现有错误注册表，不创造 Claude 专属公开错误正文。

单次响应预算最多 25 秒，涵盖启动、等待、终态解析和校验。到达截止即拒收，退出另有 2 秒上限。正式传输要求现有进程管理器的确认、匹配的 Job 回执和根进程退出码。未知收尾保留失败。两路输出共用 64 KiB 限额，牌桌只接收校验后的决定。

## 5. 正常、基线和反例

正常：同会话合法结构化发言由既有 runner 送入权威并形成一次公开事件；合法 silent 不伪造发言。基线：导入、构造、状态和 connect 不发模型回合，未配传输不能启动。反例：另一会话结果、只返回普通正文、非零退出、迟到输出、私测 silent、清理未知全部失败，不能回退到“成功沉默”。

## 6. 必需测试

`claude-code-game-driver.test.cjs`、`claude-code-transport.test.cjs`、`agent-launch-config.test.cjs` 分别检查驱动决定、原生参数映射和独立配置。`claude-code-table-runner.test.cjs` 对照权威上下文与两席投影。`claude-code-native-probe.cjs` 用本机假 CLI 运行私测、同手发言、错会话、非零退出、超时及超量输出六种场景。`dual-agent-browser-acceptance.cjs` 覆盖 A 先连后入座、B 先入座后选助手、各自批准与设备管理、两席同手气泡、断开 B 后 A 持续运行。

关键变异归 `test-support/mutations/claude-code-game-driver.json` 和 `claude-code-integration.json`。共享代码变化需跑 Codex driver/client、任务归属、runner 和错误注册表相邻回归。分别记录 HTTP 启动、合成公开、真实宿主响应与十手双人验收。

## 7. 错误与正确做法

A 建房，B 入座后选 7811，批准 B 的连接并看到 3/4 和「已连接 Claude Code」。B 私测取得有效回执后显示 4/4。游戏期间再按手数、座位与双方可见的同一发言核对同手公开。[操作指南](../../../docs/CLAUDE-CODE-LOCAL-TEST.md)
