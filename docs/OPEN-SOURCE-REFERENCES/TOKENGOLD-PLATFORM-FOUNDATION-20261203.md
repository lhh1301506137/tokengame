# TokenGold 多游戏平台基建评估

12 月 14 日更新见[多游戏平台基建专项审计](TOKENGOLD-PLATFORM-AUDIT-20261214.md)，包括当前版本的多桌、结算、长聊天和双页检查。

本文保留改动前的对标结果。随后完成了首版游戏注册和单进程多房路由，第二款测试游戏为炸金花。[当前实现与验证入口](../../.trellis/spec/frontend/game-routing.md)

2026-12-03。判断基于当前含未提交改动的工作树（Git 基线 `46b13948`）、四份固定版本的上游源码和两个本机实验。

**现有基建足以继续好友德扑内测，也值得作为多游戏平台的起点。** 要让另一位开发者接入第二款游戏，目前还得改建房、开局、AI 档案和网页入口。要让许多陌生玩家同时在线，还缺多房路由、跨设备账号、服务重启后的恢复和实测容量。建议保留现有德扑裁判、本机 AI 助手和网页，逐步补出这些边界。项目原先确定的方向与此一致。[平台基础设计](../../PROJECT-UNDERSTANDING/PLATFORM-FOUNDATION.md)

## 两个能区分设计与现状的实验

| 实验 | 实际观测 | 对开发的意义 |
| --- | --- | --- |
| 通过当前建房命令，用两个独立测试玩家建房 | 第一间仍有人时，另一人得到 `room_already_exists`。第一人离桌后，第二人才取得新房号。在新房请求里额外写入井字棋标识，进局后返回的仍是 `tokengame.holdem-hand.v1`，并开始翻牌前下注。同一份 AI 档案能解析德扑，解析井字棋返回 `agent_profile_invalid`。 | 现有入口能顺序换桌。游戏标识、注册表和并行房间路由尚未贯通。[当前建房入口](../../src/authority/command-surface.cjs#L129) · [房间生命周期](../../src/authority/room-store.cjs#L136) · [档案解析](../../web/table/ai-profile-rules.js#L110) |
| 在独立进程中把两个现有房间控制器接到同一份内存钱包，由实验代码分别派发命令 | 四个玩家各买入 200，两桌同时开手。A 桌弃牌结算并离桌，两人钱包为 999 和 1,001。B 桌仍在行动，两人钱包均为 800，该桌的整份公开视图与操作前一致。 | 支持在现有房间外增加一层路由的做法。本例通过代码组合房间，覆盖同一进程、同一款游戏、四个合成玩家。网页仍只连接一间活动房。 |

## 哪些能力可沿用

| 能力 | 现有基础 | 下一处需要解开的绑定 |
| --- | --- | --- |
| 玩家与 AI 搭档 | 平台已有玩家 ID、资料和测试钱包。AI 档案支持版本、全局人格、德扑覆盖，以及带配置的能力提示与成长笔记。 | 游戏配置、模块作用域和本机接入目前只认德扑。让同一档案能带进第二款游戏。战绩按游戏统计，买入只由需要筹码的游戏启用。[钱包与统计](../../src/authority/player-wallet.cjs#L39) · [模块作用域](../../web/table/ai-profile-rules.js#L53) · [本机接入](../../src/agent/server.cjs#L415) |
| 自带模型的宿主 | Codex 和 Claude Code 已有驱动，共用席位运行器。助手从裁判取得本席可见信息，可公开发言或沉默。已有一席真实 Codex 同手发言记录。 | 输入还固定带 `hand`，档案校验使用每手发言额度。由每款游戏定义玩家能看见什么、何时唤醒、按什么回合计算额度。另一款游戏应能沿用两个宿主驱动。两席真实模型同手、双好友十手另待验收。[宿主选择](../../src/run-agent.cjs#L15) · [本席上下文](../../src/authority/table-orchestrator.cjs#L648) · [席位运行器](../../src/agent/seat-runner.cjs#L170) · [单席真实记录](../../.trellis/tasks/09-05-platform-navigation-ai-studio/research/live-web-same-hand-20260912.md) |
| 游戏规则与界面 | 德扑由服务端判定行动和胜负，网页显示按玩家裁剪的牌局。 | 权威开局直接创建 `HoldemHand`，导航也直接指向私人牌桌。平台应按已注册的游戏找到规则和页面，沿用当前德扑引擎及旧入口。[开手实现](../../src/authority/table-orchestrator.cjs#L249) · [网页导航](../../web/table/index.html#L36) |
| 公开运营 | 可信好友可用邀请码加入，掉线后有原席保留窗口。钱包支持事务和逐手幂等结算。 | 牌局随权威进程退出而中断。钱包默认由一个权威独占 SQLite 文件，打开时退回尚留在桌上的上次入账余额。公开前需明确谁负责每间房、故障时继续对局还是终止退款，以及怎样审计和恢复。当前资料不足以估算可承载多少在线玩家。[钱包打开与回收](../../src/authority/player-wallet.cjs#L32) · [私人房运行边界](../REMOTE-FRIEND-MVP.md#L33) |

AI 养成还要区分两种内容。人格、能力提示和成长笔记是已有的可携带文本。社区可执行 Skill、MCP 或插件需要另有模块版本、游戏适用范围、逐项授权和撤销记录。玩家自己工作环境中的工具权限应由本机掌管，公开游戏只接收得到授权的结果。[当前模块格式](../../web/table/ai-profile-rules.js#L53) · [AI 驱动输出约束](../../src/host/game-ai-contract.cjs#L10)

## 开源项目给出的取舍

| 项目与源码版本 | 查到的实现 | 对 TokenGold 的建议 |
| --- | --- | --- |
| boardgame.io v0.50.2，MIT | 同一服务接收一组游戏定义。游戏可以提供初始化、动作、回合、结束条件和按玩家生成的视图。建房按注册名选择游戏。 | 借鉴这个小接口，把德扑登记为第一款。整个搬入还需迁移已有计时、重连、结算与兼容协议。当前证据支持保留德扑裁判。该标签的提交日期为 2022-11-10，正式选依赖时需另核维护状况。[游戏接口](https://github.com/boardgameio/boardgame.io/blob/2945c30e536517cf819e000f33d9d08bacaac297/src/types.ts#L317-L352) · [建房选择](https://github.com/boardgameio/boardgame.io/blob/2945c30e536517cf819e000f33d9d08bacaac297/src/server/api.ts#L91-L132) |
| Colyseus 0.18，MIT | 已注册的房间类型可以创建多个独立实例，各有房间 ID。创建逻辑允许选择承载进程。 | 最贴近眼前的多房缺口。先在一个进程按房号和邀请码派发到正确实例。出现多进程分配、下线转移或连接同步需求时，再实测采用 Colyseus 能省多少维护工作。[房间类型](https://github.com/colyseus/colyseus/blob/ba5d90f33368faa8558af65fa2ad4d20b03e197a/packages/core/src/MatchMaker.ts#L444-L463) · [进程选择与建房](https://github.com/colyseus/colyseus/blob/ba5d90f33368faa8558af65fa2ad4d20b03e197a/packages/core/src/MatchMaker.ts#L501-L590) |
| Nakama v3.42.0，Apache-2.0 | 账号认证、匹配、比赛实例和钱包分开。钱包能在数据库事务内更新多名玩家，并按需记流水。 | 到陌生人匹配阶段，优先试用其账号、匹配或钱包中的一项。整套接入会增加独立后端和数据库，并要明确哪个服务对同一笔资产有最终记账权。[认证](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/api_authenticate.go#L219-L230) · [匹配接口](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/matchmaker.go#L176-L205) · [钱包事务](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/core_wallet.go#L88-L132) |
| OpenSpiel v2.0.2，Apache-2.0 | 同一个“给指定玩家生成观察”的接口，在井字棋中返回公开棋盘，在 Kuhn 扑克中按观察者生成可见手牌与公开行动。 | 借鉴逐玩家视图的约定。每款游戏决定玩家能知道什么，平台把同等可见范围交给该玩家的 AI，仍由玩家自己的 Codex 或 Claude Code 运行。[棋盘观察](https://github.com/google-deepmind/open_spiel/blob/d7c4fc2dac825cb34b50131042a151b43c12edc5/open_spiel/games/tic_tac_toe/tic_tac_toe.cc#L229-L244) · [扑克观察](https://github.com/google-deepmind/open_spiel/blob/d7c4fc2dac825cb34b50131042a151b43c12edc5/open_spiel/games/kuhn_poker/kuhn_poker.cc#L109-L142) |

## 推荐的开发顺序

1. **继续完成好友德扑验收。** 用两台设备、两位真实玩家、各自的助手打十手。分别记录同手公开发言、助手离线后继续打牌、离桌退款。这个结果决定核心玩法是否值得扩展。
2. **做一次最小的跨游戏验收。** 先把可信游戏定义、房间 ID 路由、每席可见信息、游戏结束结果接入现有服务和网页。用井字棋这样无需筹码、信息公开的游戏作内部样例即可。验收时让一桌打德扑、另一桌下棋。两桌能按邀请码加入，断线各回原房，同时聊天和结束也不会串桌。同一玩家随后换游戏，昵称、全局人格随行，德扑技能及战绩只归德扑，下棋不扣买入。开发者只登记新游戏的规则和页面即可沿用已有宿主驱动。示例游戏由开发团队选择。
3. **在公开匹配前决定服务规模。** 先给出目标在线人数、同时房数和可接受的行动延迟，再测高峰建房、重连、进程退出、结算重试和钱包对账。游戏命令延迟与 AI 回复耗时应分开记录，慢模型不得拖住对局。当前 Web 客户端约每 700 毫秒检查是否需要获取视图。是否改推送、何时拆多进程，应由流量和延迟测量决定。未来若收录高频动作游戏，可为这类游戏另选实时同步方案。[网页轮询](../../web/table/table.js#L673)

本次的实际运行限于本地产品代码。两项实验关闭 AI，另运行六份相关测试文件，148 项通过。开源项目做了固定版本的源码对照，未参与 TokenGold 对局或性能测试。本机可复核两项实验、测试日志和四份源码检出。[入口实验](../../artifacts/platform-comparison/20261203/probe.json) · [双桌组合实验](../../artifacts/platform-comparison/20261203/two-room-composition.json) · [测试日志](../../artifacts/platform-comparison/20261203/foundation-tests.tap) · [上游版本清单](../../artifacts/platform-comparison/20261203/UPSTREAM-SOURCES.md)
