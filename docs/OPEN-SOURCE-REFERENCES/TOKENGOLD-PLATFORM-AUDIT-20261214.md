# TokenGold 多游戏平台基建专项审计

2026 年 12 月 14 日 · 桌面私人房 · 德州扑克和炸金花

**建议保留现在的游戏注册表、房间目录和裁判。** 已经能让两款游戏并行开桌，玩家和助手按席位获取各自的信息。现在最值得投入的是长局稳定性、多人对账和真实网络下的恢复。这轮已修复席位反复进出、聊天增长、跨状态读取和钱包写入中的具体问题。公开大厅还需要独立的身份、排队和故障恢复方案。

[查看本次验证](../../artifacts/platform-comparison/20261214/verification.json) · [源码版本与文件校验清单](../../artifacts/platform-comparison/20261214/refs.json) · [本机参考源码](../../artifacts/platform-comparison/20261214/sources/) · [接入与测试约定](../../.trellis/spec/frontend/game-routing.md)

## 一、这次对照了什么

从朋友给的清单选了七项，补充已有对标中的 Nakama 和 Colyseus。九份均为独立的 Git 浅克隆，固定在下表提交。除小型麻将服务端外只展开相关目录。校验清单记录了实际取到的 1,166 个普通文件及其 SHA-256，Colyseus 的一个子模块未初始化。只读源文件，未执行上游代码、安装其依赖或把实现和素材放进产品。许可证一栏指向相应提交的原文，后续直接引入依赖或素材时还要按实际使用范围复核。

| 项目及版本 | 直接查看的实现 | 对 TokenGold 的取舍 |
|---|---|---|
| [boardgame.io](https://github.com/boardgameio/boardgame.io/tree/47adef2b46e375999931209ba7b41e9654c506e1) <br>`47adef2b46e3` · [MIT](https://github.com/boardgameio/boardgame.io/blob/47adef2b46e375999931209ba7b41e9654c506e1/LICENSE) | [分席视图](https://github.com/boardgameio/boardgame.io/blob/47adef2b46e375999931209ba7b41e9654c506e1/src/master/filter-player-view.ts#L40-L62)先区分查看者并处理日志。[每局队列](https://github.com/boardgameio/boardgame.io/blob/47adef2b46e375999931209ba7b41e9654c506e1/src/server/transport/socketio.ts#L276-L289)按对局串行执行。[列房与入房](https://github.com/boardgameio/boardgame.io/blob/47adef2b46e375999931209ba7b41e9654c506e1/src/server/api.ts#L325-L363)分开处理。 | 对照本项目的席位视图和版本检查。当前裁判同步执行，同一操作另有手号、版本和幂等键。若将来写操作中途等待数据库，需在单桌内维持执行顺序。私房不出现在列表也仍需验证加入权。 |
| [majiang-server](https://github.com/kobalab/majiang-server/tree/8cec608115f9f2c5950ad11f0a63d0dda32e5e6d) <br>`8cec608115f9` · [MIT](https://github.com/kobalab/majiang-server/blob/8cec608115f9f2c5950ad11f0a63d0dda32e5e6d/LICENSE) | [重连记录](https://github.com/kobalab/majiang-server/blob/8cec608115f9f2c5950ad11f0a63d0dda32e5e6d/lib/game.js#L19-L70)按座位遮挡，[消息序号](https://github.com/kobalab/majiang-server/blob/8cec608115f9f2c5950ad11f0a63d0dda32e5e6d/lib/game.js#L135-L143)拒收不合时序的回话，[断线](https://github.com/kobalab/majiang-server/blob/8cec608115f9f2c5950ad11f0a63d0dda32e5e6d/lib/lobby.js#L136-L156)时处理玩家与房间关系。 | 重点核对掉线、同名返桌和复盘能否串席。TokenGold 还要分别验证本人的 AI、对手和隐藏设置，不能直接把裁判事件当聊天发送。 |
| [Nakama](https://github.com/heroiclabs/nakama/tree/cce5d5d164f3f80d6db24b4735539bc07e4f5431) <br>`cce5d5d164f3` · [Apache-2.0](https://github.com/heroiclabs/nakama/blob/cce5d5d164f3f80d6db24b4735539bc07e4f5431/LICENSE) | [钱包事务](https://github.com/heroiclabs/nakama/blob/cce5d5d164f3f80d6db24b4735539bc07e4f5431/server/core_wallet.go#L89-L117)和[记账](https://github.com/heroiclabs/nakama/blob/cce5d5d164f3f80d6db24b4735539bc07e4f5431/server/core_wallet.go#L219-L262)使用同一数据库操作边界。匹配还处理[会话退出](https://github.com/heroiclabs/nakama/blob/cce5d5d164f3f80d6db24b4735539bc07e4f5431/server/matchmaker.go#L976-L989)。 | 借鉴事务内独立校验。现有私人桌继续使用 SQLite。匹配票据、断线清退和重复入队留给公共房路线。 |
| [Colyseus](https://github.com/colyseus/colyseus/tree/f165c5ef59504f3cf2e6deed57ea61b3510d3cea) <br>`f165c5ef5950` · [MIT](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/LICENSE) | [选择进程](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/MatchMaker.ts#L497-L517)、[房间销毁](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/MatchMaker.ts#L1367-L1382)、[保留期与清理](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/Room.ts#L2292-L2318)及[迟到的断开通知](https://github.com/colyseus/colyseus/blob/f165c5ef59504f3cf2e6deed57ea61b3510d3cea/packages/core/src/Room.ts#L2532-L2551)有各自的处理流程。 | 先让空房回收、席位保留和迟到请求处理可验证。将来多个房间进程需保证同一房间只有一个有效裁判。 |
| [Lichess / lila](https://github.com/lichess-org/lila/tree/4f6400fdb0fb67ab2373ac84a9d6b7760afce815) <br>`4f6400fdb0fb` · [AGPL-3.0](https://github.com/lichess-org/lila/blob/4f6400fdb0fb67ab2373ac84a9d6b7760afce815/LICENSE) | [直接邀请](https://github.com/lichess-org/lila/blob/4f6400fdb0fb67ab2373ac84a9d6b7760afce815/modules/challenge/src/main/ChallengeApi.scala#L30-L46)和[配对队列](https://github.com/lichess-org/lila/blob/4f6400fdb0fb67ab2373ac84a9d6b7760afce815/modules/pool/src/main/PoolActor.scala#L42-L103)分开，[等待策略](https://github.com/lichess-org/lila/blob/4f6400fdb0fb67ab2373ac84a9d6b7760afce815/modules/pool/src/main/MatchMaking.scala#L78-L85)考虑等级差和未配到的轮数。 | 好友邀请继续直接进指定桌。以后公开匹配独立处理取消、等待和发桌。两人棋类的配对权重不能直接套到四人扑克，也无法证明 AI 的真实水平。 |
| [niuma-wj / server](https://github.com/niuma-wj/server/tree/98a27f03a34d9300e38da9cc0b13fb2b4632b2c4) <br>`98a27f03a34d` · [MIT](https://github.com/niuma-wj/server/blob/98a27f03a34d9300e38da9cc0b13fb2b4632b2c4/LICENSE) | [分配场次](https://github.com/niuma-wj/server/blob/98a27f03a34d9300e38da9cc0b13fb2b4632b2c4/Framework/Venue/VenueManager.cpp#L81-L119)及[回收](https://github.com/niuma-wj/server/blob/98a27f03a34d9300e38da9cc0b13fb2b4632b2c4/Framework/Venue/VenueManager.cpp#L262-L270)集中管理场地与处理器。 | 对照按房号路由和释放，现阶段没有引入另一套 C++ 服务和消息中间件的收益。把承载某局的进程选好，与把合适的玩家配成一桌，是两项不同的工作。 |
| [OpenSpiel](https://github.com/google-deepmind/open_spiel/tree/4956843d7375e29a4c986425c66f897d7ac15340) <br>`4956843d7375` · [Apache-2.0](https://github.com/google-deepmind/open_spiel/blob/4956843d7375e29a4c986425c66f897d7ac15340/LICENSE) | [合法动作](https://github.com/google-deepmind/open_spiel/blob/4956843d7375e29a4c986425c66f897d7ac15340/open_spiel/spiel.h#L352-L370)与[玩家可见信息](https://github.com/google-deepmind/open_spiel/blob/4956843d7375e29a4c986425c66f897d7ac15340/open_spiel/games/kuhn_poker/kuhn_poker.cc#L117-L140)各有接口。 | 助手输入也要按查看者构造。德扑只见自己底牌及合法公开牌，炸金花看牌前自己也看不到。Kuhn 扑克仅用于对照信息边界。 |
| [PokerKit](https://github.com/uoftcprg/pokerkit/tree/5242bb90d39c9a5180df3ce01047f5a7ef25d590) <br>`5242bb90d39c` · [MIT](https://github.com/uoftcprg/pokerkit/blob/5242bb90d39c9a5180df3ce01047f5a7ef25d590/LICENSE) | [分池](https://github.com/uoftcprg/pokerkit/blob/5242bb90d39c9a5180df3ce01047f5a7ef25d590/pokerkit/state.py#L2847-L2886)、[派奖](https://github.com/uoftcprg/pokerkit/blob/5242bb90d39c9a5180df3ce01047f5a7ef25d590/pokerkit/state.py#L6424-L6449)和[牌谱迭代](https://github.com/uoftcprg/pokerkit/blob/5242bb90d39c9a5180df3ce01047f5a7ef25d590/pokerkit/notation.py#L985-L1002)分开。 | 作为德扑规则和牌谱的独立参照。本轮验证的是结算写入、重复请求和多房隔离。此前的[德扑规则比对](../POKER-MVP-COVERAGE.md)保留原时间和范围。 |
| [RLCard](https://github.com/datamllab/rlcard/tree/d7d0a957baf4cc7225a50522adb0164bf130a9d0) <br>`d7d0a957baf4` · [MIT](https://github.com/datamllab/rlcard/blob/d7d0a957baf4cc7225a50522adb0164bf130a9d0/LICENSE.md) | 无限注环境的[下注档位](https://github.com/datamllab/rlcard/blob/d7d0a957baf4cc7225a50522adb0164bf130a9d0/rlcard/games/nolimitholdem/round.py#L8-L16)为有限枚举，另有[动作验证](https://github.com/datamllab/rlcard/blob/d7d0a957baf4cc7225a50522adb0164bf130a9d0/rlcard/games/nolimitholdem/game.py#L107-L132)。 | 可用于离线策略实验。若替换现有裁判会缩减玩家可选的加注金额，也不提供玩家自带 AI 会话的接入功能。 |

未拉取完整斗地主、麻将客户端、专项规则库、单游戏机器人及三维桌游沙盒。这一轮评估的是跨游戏共享能力，棋牌美术、其他玩法和离线训练可以等相应游戏立项时单独比较。

## 二、从代码看，目前哪一层能复用

| 层次 | 现有实现 | 对下一款游戏的影响 |
|---|---|---|
| 游戏接入 | [公共目录](../../src/shared/game-catalog.js)与[受信任的引擎注册表](../../src/game/registry.cjs)分离。建房时固化游戏和规则版本。 | 12 月 3 日[早期对标](TOKENGOLD-PLATFORM-FOUNDATION-20261203.md)里的单桌限制已经解决。新游戏仍要完成私有视图、合法动作、结算和轮庄接口。 |
| 运行和恢复 | [房间目录](../../src/authority/room-directory.cjs)按房间、邀请码、席位和玩家查找。每桌独立处理发牌、行动、到期和聊天。 | 可以运行多个房间。当前局面只在内存中，重启后只能退回上次完成结算的桌上筹码。 |
| 玩家与账本 | [本机钱包](../../src/authority/player-wallet.cjs)在一个进程中独占数据库，另一个写者会被拒绝。 | 可以跨桌保留测试筹码和游戏战绩。不能让两个进程各自接管同一桌或并写同一份钱包。 |
| AI 和复盘 | [席位 AI](../../src/authority/seat-ai-store.cjs)、[本席上下文](../../src/authority/table-orchestrator.cjs)与[桌面提示生成](../../src/host/desktop-table-prompt.cjs)分工。 | 复用玩家已有会话是平台的差异点。提示、牌桌和回放仍有两款牌类游戏的分支。加入非牌类游戏前，先拿第三种游戏验证这些接口是否足够。 |

## 三、已修复的问题

| 玩家可能遇到的现象 | 定位与处理 | 验证入口 |
|---|---|---|
| 一桌开得越久，旧席越积越多。同名重入会让旧席看起来仍已绑定。 | [席位释放](../../src/authority/room-store.cjs)删除活动绑定，每桌只留最近 32 个已释放席位用于诊断，联动移除旧 AI 索引和路由。仍有恢复权或待结算的席位不参与淘汰，历史发言保留。已过保留期或已申请离桌的席位不能补签公开确认。 | [席位生命周期](../../test/platform-seat-lifecycle.test.cjs) |
| 玩家刚行动，页面同时出现旧按钮和新聊天。四人桌每轮读取还逐席查 AI。 | [命令面](../../src/authority/command-surface.cjs)在本人验证后的时间线一起返回展示用席位摘要。[网页协调器](../../src/host/table-web-host.cjs)检查房间、座位顺序、手号和版本。冲突时普通读取最多重取一次，只重读，不重发动作。旧版核心仍可逐席读取。 | [同一时刻的桌面数据](../../test/table-view-frame.test.cjs)与[私有手牌单独过期](../../test/host-review-window.test.cjs) |
| 长局里助手只需要最近的发言，却反复复制全桌历史。玩家的原问题还可能被新聊天挤走。 | 只维护最近 50 条公开发言的引用和总数。必要时以本人尚未处理的原问题替换最早一条，再遵守原有字节上限。玩家的聊天回看仍保留全部记录。 | [助手上下文](../../test/model-context.test.cjs) |
| 聊天没有变化，网页收到的数据很少，服务端仍在重复构建所有历史消息。 | 长聊天先核对上一份完整视图的游标、桌面版本和来源内容。命中时只重建可见气泡与问答进度。协调器仅保留摘要。变更正文、隐藏偏好、玩家名单和复盘定位都要重新核对。 | [双页面长聊天](../../test-support/platform-chat-browser.cjs)与[空轮询测量](../../test-support/platform-chat-poll.cjs) |
| 内部调用把跨桌、重复、余额不平的记录送进结算，或者把旧结算混入新批次。 | 裁判原本已检查开局名单，本轮在钱包事务内再核对归属、原筹码、同桌、唯一席位和总额。整批失败回滚。离桌退款也独立检查归属。此项由内部接口反例发现，没有据此认定网页玩家能改余额。 | [钱包反例](../../test/player-wallet.test.cjs)与[结算恢复](../../test/wallet-settlement-recovery.test.cjs) |
| 同进程调用方修改了先前拿到的对象，后续同键重试结果或诊断记录可能跟着变。 | [动作账本](../../src/authority/action-ledger.cjs)分别隔离首个返回值、保存值和重试值。事件返回独立副本。命令查找只接收注册的自有名称。 | [重试与事件隔离](../../test/model-context.test.cjs) |

## 四、新旧包交替测量

用保留的 `911ea91e15bb` 和新包 `ff66d500fb7c` 分别解压。两包各 63 个 `src` 文件，仅上节涉及的九个运行文件不同。先验证包内清单，再与本轮开始时的文件哈希、当前源码逐项比对。命令服务的一个开发用默认值按既有打包器规则核实，两个包使用相同转换。

同一台电脑、Node 24.13.1、相同探针和合成数据，按旧、新、新、旧、旧、新顺序运行，各进程预热后取七批的中位数，再对每版三轮取中位数。[逐轮数据](../../artifacts/platform-comparison/20261214/paired-02/comparison.json) · [源码和探针指纹](../../artifacts/platform-comparison/20261214/paired-02/manifest.json)

| 工作量 | 旧包 | 新包 | 解释 |
|---|---:|---:|---|
| 一名房主留桌，累计 1,024 人次进出后，席位、AI 和席位路由各自保留数量 | 1,025 | 33 | 1 个在座加 32 个已释放席位 |
| 同一场景中房内玩家绑定数 | 1,025 | 1 | 只留有效绑定 |
| 同一场景中一次到期检查 | 0.0855 ms | 0.0174 ms | 中位数下降 79.6% |
| 两人、三人、四人桌稳定读取一帧的核心查询数 | 5 / 6 / 7 | 3 / 3 / 3 | 统计协调器调用，不含续租与冲突重读 |
| AI 构建上下文，前面有 50 条发言 | 0.2392 ms | 0.2656 ms | 短历史略慢 |
| 同上，500 条 | 1.4864 ms | 0.2226 ms | 保留总条数与省略标记 |
| 同上，2,000 条 | 5.9852 ms | 0.2314 ms | 中位数下降 96.1%，两版输出均为 50 条 |
| 网页聊天未变化，50 条，每秒一条 | 0.9414 ms | 1.0701 ms | 仍走完整路径，中位数多 0.13 ms |
| 同上，500 条 | 4.7093 ms | 1.7500 ms | 正常增量场景以旧游标读取 |
| 同上，2,000 条 | 18.0832 ms | 4.8437 ms | 中位数下降 73.2%，两版未变化响应均为 3,953 字节 |
| 同时刻写入 2,000 条后的未变化轮询 | 19.4515 ms | 4.6002 ms | 极端合成负载，绕过正常发言频率限制 |

长历史下三次测量均更快。短历史两版样本范围有重叠，不能据此断言每桌都会变快或变慢。上下文耗时不含模型推理。网页一项在本机调用实际的 `postView`，不含网络和浏览器绘制时间。2,000 条逐秒发言的首个完整响应仍有 542,661 字节。权威仍保留事件，重复轮询仍遍历公开发言以检查更正。**历史总量和首次回看成本仍会增长。**

## 五、多人验证和可复查结果

| 范围 | 观察到的结果 | 能说明什么 |
|---|---|---|
| [进程内多房](../../test-support/platform-mixed-rooms.cjs) | 分别开 8、32、128 桌。最大一组两种游戏各 64 桌，256 个合成玩家完成 384 手、768 次动作和 768 次同键重试，还有 128 次超时及 128 次模拟 AI 判断。合计退回 256,000 测试筹码，四类路由都清空。 | 固定牌序和时钟，逐轮交错执行。最大组一次集中超时处理约 49 毫秒。这组结果只衡量单进程内存场景，不能换算成公网承载人数。 |
| [并发 HTTP](../../test-support/platform-http-rooms.cjs) | Web 直连进程内裁判和 Web 经过本机 HTTP 调用裁判两种路径，各 16 桌 32 个玩家。每桌访客恢复一次、聊天一次，同键动作同时到达两份，只有一份执行。每种路径退回 32,000 测试筹码。 | 核对房间号、手号、底牌可见性、聊天范围、胜场记录、双方结算和回收。两个监听地址都只在本机。 |
| [两页长聊天](../../test-support/platform-chat-browser.cjs) | 完整解压的新版，两个独立浏览器环境。预置 96 条合成历史，双方复用。A 隐藏 B 后，B 在网页新发一条。A 收到带隐藏标记的消息，页面保持隐藏，B 可见。A 恢复后新旧消息均可见。 | 连续验证真实页面操作。预置历史跳过发言限额，最后一条经过正常发送界面。 |
| [本机 HTTPS 双席](../../test-support/friend-https-browser.cjs) | 自然局 66 项通过，每席评估 3 次、静默 2 次、发言 1 次。连续十手 175 项通过，49 次玩家操作，20 条模拟回复均在两页可见，40 次观察从公开到可见为 40 至 673 毫秒。 | 使用两个脚本模型和独立本机助手。仅在临时网页副本改写助手端口，解压原件保持不变。耗时从公开算起，不计模型思考，不代表异地延迟。临时证书已清理。 |
| [完整包桌面演练](../../test-support/friends-ten-hand.cjs) | 两页十手德扑、一手炸金花，共 56 次动作。第五手断线恢复后仍在原席。离桌后余额分别为 995 和 1,005，合计 2,000。另测回放、练习和本机牌谱。 | 独立于上行脚本模型演练，不将两组手数合并为真人验收。 |

### 可重复检查

在仓库目录运行下列命令。最后两项会在本机临时端口开启测试服务。最后一项还需要项目可用的 Playwright 和桌面浏览器。时长随机器变化，断言检查业务结果。

```powershell
node --test test/platform-seat-lifecycle.test.cjs test/table-view-frame.test.cjs test/host-review-window.test.cjs test/player-wallet.test.cjs test/model-context.test.cjs test/platform-mixed-rooms.test.cjs
node test-support/platform-foundation-probe.cjs
node test-support/platform-chat-poll.cjs
node test-support/platform-mixed-rooms.cjs
node test-support/platform-http-rooms.cjs
node test-support/platform-chat-browser.cjs
```

### 回归与发现过的失败

- Node 24 最终全库 3,573 项通过，没有跳过、取消或待办。变更相关的 60 个测试文件在 Node 22 和 24 上各通过 871 项。这些集合有重叠。
- 对九个修改过的运行文件，隔离副本执行 60 组共 526 条变异，全部被对应测试检出。包含本轮新增的 39 条。核对了副本恢复和工作目录原件。结论只覆盖这些文件已有的变异集合。
- 最初 3,561 项中有 17 项失败。受限 Windows 环境无法完成 13 个链接夹具，另有 3 个单桌旧会话兼容回归和 1 个过期的变异定位。修复后 3,563 项通过。首次 514 条变异中有两条未检出，原因是新旧两层保护触发了相同拒绝。补了只替换中间私有手牌的用例，重测相关 23 条均检出。加入多桌回归后全库 3,566 项通过。
- 增加长局复用后修正了一个依赖缩进的变异定位。扩展到 3,573 项时出现一项计时清单失败，新增三处气泡和提问筛选未登记。逐项补上由读请求计算的理由，保留原检查，随后完整复测通过。
- 核验工具的初次失败也保留在本机目录。包括子模块目录被当作普通文件、隔离目录名不合检查脚本格式、旧包中开发回退值经正式打包转换造成源码字节差异，以及测量脚本读错清单路径。修正后重新核验，没有把这些中断算成产品通过次数。

## 六、交付和下一步

**当前 Windows 好友包版本为 `172701ca5444`。** [桌面体验卡](../../artifacts/friends-alpha/TokenGold-Playtest-6b91510ce9c4.html) · [Windows 好友包](../../artifacts/friends-alpha/TokenGold-Alpha-ff66d500fb7c.zip) · [直接打开本机已解压指南](../../artifacts/alpha-20261212/ten-hands-1797256613043-wasgQh/unpacked/TokenGold-Alpha/00-Open.html)

安装包 SHA-256 为 `ff66d500fb7c77f9f5a8ddadc50d88fcd8f640a710c5936a6961205ff2bb0994`。共有 116 个文件，含清单本身。旧包 `911ea91e15bb` 和中间包 `ebcfeedbcfb3` 留作对照。本文相对路径下的 `artifacts/` 为本机验证材料，随仓库分发的复测脚本放在 `test-support/`。

1. **现在可做私人桌体验验收。** 有空先用旧有两个独立游戏会话各打一席，核对指定会话、发言关联、是否赶上决定及两页结算。再由两台设备、两名玩家完成异地十手，观察断网、重连和离桌余额。
2. **公开大厅前优先解决身份和恢复。** 把私人邀请、公开列桌、匹配票据分开。测试取消排队、重复入队、断开连接、匹配后无人到场。给一桌指定唯一写入者，验证进程失效后接管和重复结算。未完成公网身份鉴别及本机桥接授权前，只限可信好友。
3. **扩容以实际用量为依据。** 真实机器上先量聊天长度、同时活跃桌数、最慢一批请求和到期延迟。若历史持续增长，优先设计可检查的历史分页和恢复点。若多个房间互相拖慢，再评估按房间分配进程。
4. **保持 AI 的产品边界。** 真实模型是否及时、会不会频繁插话、玩家是否愿意继续使用，要看实际对局。训练环境不能替代玩家正在使用的 Codex 或 Claude Code。公开插件市场、跨用户技能执行与公平分桌不在这次交付中。

本次由同一会话完成开发和自审，记录为 `same_session_self`、`ai_generated`，结论 `APPROVE_WITH_NOTES` 仅适用于本地改动和桌面好友候选包。没有调用真实游戏模型、访问玩家钱包、修改用户宿主配置、部署公网服务、提交或推送。手机端保持原状。
