# 独立游戏任务工具限制：源码核对与候选实现

## 后继实测：2026-09-08

本研究完成后，用户以DEC-20260908-002批准一次合成捕获及同路线长期推进。当前客户端的实际合成请求工具目录为0，六项config确实发送；但进程清理未在期限内确认，整次exit1保持，执行隔离仍未验证。后查未见该探针进程，合成目录删除被工具策略拒绝而保留。实际RPC、HTTP400来源、失败/后查边界和成本见同目录`codex-tool-capture-20260908.json`及任务info当前恢复点。下面是实施前的研究与当时建议，不再作为“仍未尝试新客户端”的现行状态；旧DEC001记录不变，DEC002的本次单次窗口也已用尽。

## 结论与范围

2026-09-08，沿已确认的独立游戏任务路线补充线程级工具限制，不改扑克规则、模型、认证、磁盘配置或默认driver。当前实现只通过假宿主验证；真实安装版是否采用覆盖、剩余工具集合和执行隔离仍未验证。不能据此打开真实牌局输入。

上一轮合成请求出现五个展开工具名称，并不证明五种工具都能执行或读取用户数据。本次没有新增Codex进程、宿主回合或付费模型调用。`DEC-20260908-001`仍已消费，不因修好解析器或修改代码获得重试资格。

## 来源与版本边界

- 本机既有实验schema位于`C:/Users/13015/AppData/Local/Temp/tokengold-isolation-schema-66a57cb3c60d44cba0457d7676f64d73/v2/`。`thread/start`及`thread/resume`接受config对象，`turn/start`没有该字段；ConfigReadResponse包含web_search及disabled枚举，但不是完整配置schema。
- 先查询官方文档，再因文档未充分覆盖skills/tool_search关闭语义，读取官方仓库。GitHub树接口将`rust-v0.153.4`解析到`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`，树未截断。下列源码链接固定到该提交。版本标签相符不等于已经证明本机二进制逐字节由这些源码构建，更不等于动态执行结果。
- 官方[配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)明确web_search disabled移除搜索；[App Server文档](https://learn.chatgpt.com/docs/app-server)说明skills/config/write按路径禁用具体技能。后者不是全局禁用skills工具。

## 开关与实际含义

| 已实现的线程级覆盖 | 源码依据与限制 |
| --- | --- |
| `web_search="disabled"` | [hosted_spec.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/tools/hosted_spec.rs#L14)在Disabled分支不构造搜索工具；网络沙箱开关本身不替代此项。 |
| `tools.experimental_request_user_input.enabled=false` | [配置解析](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/config/mod.rs#L2640)与[工具注册](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/tools/spec_plan.rs#L1152)对应；不是只改Plan/Default提示词。其他型号特有的异步提问工具另有注册条件，不能外推为全部交互工具已禁。 |
| `orchestrator.skills.enabled=false` | [配置解析](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/config/mod.rs#L3173)控制宿主提供的技能；[skills扩展](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/extension.rs#L289)按执行器根构造查询，[工具注册](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/tools/mod.rs#L58)在宿主技能不可用且无执行器查询时返回空。与既有空环境/空能力根配合，仍待实机确认。 |
| `orchestrator.mcp.enabled=false` | [同版本配置结构](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/config.schema.json)及配置解析支持宿主MCP暴露开关；不等于阻止所有用户MCP进程、Hook或其他扩展初始化。 |
| `agents.enabled=false`与`features.multi_agent_v2=false` | 同版本AgentsToml说明已启用V2优先于agents.enabled，因此两者同时关闭。不得为游戏任务另派模型。 |

反例：[features源码](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/features/src/lib.rs#L212)已将tool_search保留为无效果兼容项。[注册条件](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/tools/spec_plan.rs#L371)取决于模型/提供商及可延迟发现工具，不能写一个false就称为禁用；移除相应来源后它是否消失必须观察。`multiAgentMode`在本机turn schema中也标为ignored，不用它替代实际工具开关。

## 实现与验证

- `codex-app-server-client.cjs`集中保存六个固定覆盖，新建/私测/恢复都复制发送；不向外开放config参数、不调用config写入接口、不改变启动命令。宿主拒绝沿用`app_server_request_rejected`及driver清理，无去限制回退。
- 当前客户端SHA256：`8cf0291714132ae220cbb2e3d9783c54beffc66d4c0f796afc3504c95d8ef36a`。旧2072全库只覆盖旧bebbfa客户端，不宣称本次重跑全库；本次无UI改动，不重跑浏览器、Node22、CI或真人验收。
- TDD首次20项18过2败，wall241.4204ms。其中主请求用例直接证明旧代码没发config；另一用例误写错误码`app_server_request_failed`，修正为既有码`app_server_request_rejected`，不把该测试编写错误当作产品缺陷。
- 实际相关回归97/97，fail/cancelled/skipped/todo均0，Node24.13.1，TAP256.9218ms、wall366.6971ms。覆盖客户端、driver、默认关闭私测探针及错误注册。15条工具专项变异全部KILLED，存活/未评估0，wall5673.8802ms，源文件还原且哈希前后匹配。两文件语法与git diff --check通过；仅原有旧任务JSON的CRLF提示。
- 原始命令、日志及源工件哈希：`C:/Users/13015/AppData/Local/Temp/tokengold-seat-entry-qa-20260907/tool-policy-red.*`、`tool-policy-targeted.*`、`tool-policy-mutations.*`。这些外部临时日志不是Git受控产物，本文件保存可复核的摘要。

## 解析器与后继边界

既有失败回执的离线解析修复单独进行，原运行exit1及两个false保持。离线评估依据精确合成JSON正文、唯一POST路径、完整计数及清理，不从错误文字捏造HTTP状态。最新是同一仓库外探针目录中的`approved-direct-once.offline-assessment-r2.json`，前一assessment保留为修订历史；原回执SHA256仍为15c0aaf1ced0c658ba279c335f2eb62bb5269f49556969625238f2e69bc5f6fe。新probe派生字段不作为成功证据，最终输出可再次离线解析。主线程最终80/80，TAP152.1572ms、wall282.001ms，证据归相邻QA目录tool-policy-offline-final.*。它不是新宿主运行，也不证明当前新客户端工具限制有效。

主线程按Trellis检查候选请求、输入控制、异常/恢复与测试反证，结论仅为这组六个固定覆盖的本地实现通过；属于same_session_self，非独立模型审计或真人接受。子任务仅负责不相交的仓库外离线解析，主线程重新检查其输出；没有交付新的L0–L2语义。

下一项需要真实宿主证据：若另获一次明确授权，在独立合成目录、虚构凭据、回环假Responses端点捕获当前受限请求，先作无模型本地自检，再最多一个临时任务/一个10秒宿主回合，不生成工具调用、不接真实账号，失败停止并肯定清理。必须绑定新的客户端/探针哈希并记录这六个config覆盖；旧已消费reservation不可删除、改名复用或覆盖。拿到工具目录仍只能推进目录判断，不能跳过执行隔离与真实牌局公开气泡。
