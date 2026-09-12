# AI Harness、MCP、插件与 Web 的职责边界

日期：2026-09-05

## 问题

TokenGold 希望直接复用玩家已经登录并选择好模型的 Codex、Claude Code 等 AI 开发宿主，不要求玩家再次填写模型 URL 或 API Key。需要判断产品应采用“宿主插件 + Web”还是“MCP + Web”，以及实时牌局事件怎样启动模型回合。

## 已确认事实

### OpenAI 当前产品合同

- Codex 插件是**打包与分发层**，不是与 MCP 互斥的运行协议。官方插件包可以同时包含 Skill、MCP server 和 lifecycle Hook。
- MCP 把工具与外部上下文暴露给已经运行中的模型回合。Codex 本地客户端支持 stdio 与 Streamable HTTP MCP。
- Codex Hook 只在已定义的会话生命周期点运行，例如 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`Stop`；没有“任意牌桌事件到达就自动创建模型回合”这一通用 Hook 事件。
- Codex App Server 是给富客户端使用的本地控制接口，公开了 `thread/start`、`thread/resume`、`turn/start`、流式 item/turn 事件、模型列表和推理强度。它可以由本地客户端创建或继续专用任务，并启动一次模型回合。
- App Server 的 WebSocket 监听仍带版本与安全限制；本地集成首选 stdio 或经能力令牌保护的 loopback，不能把未鉴权监听暴露到公网。

官方来源：

- https://developers.openai.com/plugins/build/plugins
- https://developers.openai.com/plugins/build/plugins#bundled-mcp-servers-and-lifecycle-hooks
- https://learn.chatgpt.com/docs/plugins
- https://learn.chatgpt.com/docs/extend/mcp
- https://learn.chatgpt.com/docs/hooks
- https://learn.chatgpt.com/docs/app-server

### Claude 侧可迁移边界

- Claude Code 同样支持 MCP，并提供非交互 CLI/SDK 运行和指定 session 恢复能力；因此长期可以实现另一个 harness driver。
- Claude Code 的具体登录、订阅、SDK 与 Desktop/Cowork surface 能力不应从 Codex 实现推断，仍需独立宿主探针。

官方来源：

- https://docs.anthropic.com/en/docs/claude-code/cli-usage
- https://docs.anthropic.com/en/docs/claude-code/getting-started
- https://docs.anthropic.com/en/docs/mcp

### 当前仓库事实

- `plugins/tokengame/.codex-plugin/plugin.json` 已同时声明 Skill、Hook 与 MCP；所以当前产品不能准确概括为“插件而不是 MCP”。
- `plugins/tokengame/mcp/server.cjs` 已暴露模型席位命令 `ai.take_intents / ai.start / ai.resolve`，且刻意不暴露真人下注命令。
- Web 牌桌与权威内核负责房间、扑克动作、时钟、隐私投影和公开气泡。
- 当前主动路径另用 `src/host/codex-queue-sender.cjs` 向既有 Codex 任务 queue 一条输入。它不是 MCP 的能力，实测仍有任务忙碌、工具激活和 25/30 秒内完成的不确定性。
- 项目自己的 README 已记录：一个 Codex 任务不能并发执行两个模型回合。把游戏回合塞进正在工作的同一任务会排队，并与开发上下文互相污染。

## 关键判断

“插件 + Web”和“MCP + Web”是错误二选一：

- **Web** 是玩家视觉与真人操作面。
- **权威游戏服务** 是扑克真相源与多人同步面。
- **MCP** 是模型在回合内读取牌局、调用概率工具或提交受限结果的工具面。
- **插件** 是把 TokenGold Skill、MCP 配置、必要 Hook 和未来社区模块交给宿主安装的分发面。
- **本地 Agent + harness driver** 是把实时牌桌事件可靠地变成模型回合的控制面；纯 MCP 不会主动创造模型回合。

## 可行方案

### A. 保留现有“插件 + MCP + queue + Web”

- 优点：离当前实现最近，适合继续完成一次好友 MVP 验收。
- 缺点：依赖同一任务空闲、MCP 已加载、模型按步骤调用工具；实时性与宿主生命周期已经暴露不稳定。
- 结论：可作为短期兼容/回退，不宜成为长期平台主干。

### B. 纯“MCP + Web”，去掉插件和本地控制面

- 优点：表面组件较少，协议跨宿主。
- 缺点：MCP 只能在模型回合里被调用，牌桌事件本身不能可靠唤醒模型；也失去 Skill、Hook 和社区模块的统一安装包。
- 结论：不满足实时 AI 助手核心玩法，不推荐。

### C. Web + 权威服务 + 本地 Agent + harness driver；插件内含 MCP/Skill（推荐）

1. Web 只处理真人 UI，通过权威服务订阅牌局。
2. 玩家设备的 TokenGold Agent 持有本席短期能力，订阅本席事件并做节流、截止与撤销。
3. Codex driver 通过官方 App Server 创建/恢复一个**专用 TokenGold 游戏任务**，启动结构化模型回合；不抢占玩家正在执行开发的工作任务。
4. Agent 在模型回合前领取并净化本席上下文，回合完成后提交 `silent/public_speech`；模型不接触席位凭据，也不必自己完成 `start → resolve` 编排。
5. 插件继续提供 TokenGold Skill、MCP 工具、人格/策略模块和必要 Hook。MCP 可供游戏任务内的交互查询、概率工具与社区扩展使用，但不单独承担主动唤醒。
6. Claude Code、未来其他 harness 只替换 driver；扑克内核、Web、Agent 协议与 MCP 业务合同保持宿主中立。

## 为什么应使用专用游戏任务

- 同一工作任务一次只能执行一个模型回合；游戏事件会与编程请求排队，无法保证牌桌截止时间。
- 牌局垃圾话和公开对手消息进入开发任务会污染长期上下文、压缩记录，并可能把不可信牌桌文本带入有写代码权限的任务。
- 专用任务仍然使用同一个 Codex/Claude 宿主、用户登录、模型来源和宿主配置；它只是隔离会话，不是要求第二份 API Key。
- 用户仍能一边让开发任务运行，一边由独立 TokenGold 任务处理牌局。UI 可把游戏任务的状态和输出映射到 Web，不要求用户一直盯着任务窗口。

## 对产品叙事的修正

可以承诺：

- 无需在 TokenGold 再配置模型 URL/API Key；使用用户明确授权的本地 AI harness。
- 默认跟随该 TokenGold 游戏任务所选择/继承的宿主模型、推理强度与提供商。
- 用户能用熟悉的 Skill、MCP、插件和代码工作流扩展自己的 AI 助手。

不应承诺：

- “Token 消耗无感”或把游戏消耗伪装成工作消耗。模型调用仍消耗用户的订阅额度、速率窗口或企业配额，并可能挤占工作能力。
- 任意第三方中转模型必然兼容。是否可用取决于 harness 是否提供同等的结构化回合、工具、超时和身份边界。
- 插件或 MCP 能绕过宿主权限、审批、配额与服务条款。

更稳妥的价值表述是：“不再配置和管理第二套模型凭据；TokenGold 复用你已经选择并授权的 AI 工作环境，同时把游戏会话与工作会话隔离。”

## MVP 与后续边界

### MVP 可以保留

- 已有权威内核、Web 私人牌桌、逐席凭据和模型命令面。
- 现有 queue/MCP 路径作为好友验收兼容路径，不因架构升级立即推倒重来。

### 下一项架构探针

- 用 TokenGold Agent 通过 Codex App Server 创建/恢复专用游戏任务。
- 在不传模型覆盖和显式选择模型两种情况下，记录实际模型/推理强度来源，不能靠推测标“跟随”。
- 一次牌桌事件直接形成一次结构化 `silent/public_speech` 回执，并测量端到端 25 秒截止。
- 同时运行一个开发任务，确认两者不会互相占用同一 thread 的活动 turn。
- 验证专用任务能加载 TokenGold 插件与玩家允许的 Skill/MCP；验证模型看不到席位凭据。

探针通过后，再把 App Server driver 提升为 Codex 主路径，把 `codex queue` 降为旧版回退。Claude driver 另开独立任务，不在本轮假定等价。
