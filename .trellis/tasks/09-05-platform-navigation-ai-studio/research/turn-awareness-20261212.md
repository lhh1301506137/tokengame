# 聊天时的行动提醒和断线后的局势变化

2026-12-12，承接[入桌与换版](entry-continuity-20261212.md)。交付 [Windows 好友包](../../../../artifacts/friends-alpha/TokenGold-Alpha-f0c3b4af532c.zip) 和[核对清单](../../../../artifacts/turn-awareness-20261212/verification.json)。本轮只推进可信好友内测，未切换原试玩服务。

## 实际体验

- 在聊天框上方随时能看到[正常行动提醒](../../../../artifacts/turn-visibility/browser-M4fX6G/chat.png)和[最后 5 秒提醒](../../../../artifacts/turn-visibility/browser-M4fX6G/urgent.png)。点击返回可以继续[编辑加注](../../../../artifacts/turn-visibility/browser-M4fX6G/sizing.png)。聊天输入不失焦、不自动发出。提醒和行动区使用同一个权威截止时间，不为聊天延长计时。
- [窄屏展开搭档用量](../../../../artifacts/companion/run-Zne39j/meter-mobile.png)仍可提问、发言和返回行动。原本贴底的对话随版面调整显示最新一句，向上翻看历史时不强制贴底。聊天按原始手号标注所属手，开局前为 0。新一手不继续显示上一手的座位气泡，手号缺失的历史记录仍按原时间窗处理。
- [掉线](../../../../artifacts/turn-visibility/browser-M4fX6G/offline.png)收起旧气泡和倒计时，恢复首帧重建动效基准。同一页重新收到有效牌桌视图后，按同房同席最后一张已知画面核对变化。[断线期间对手加注](../../../../artifacts/turn-visibility/browser-M4fX6G/resumed.png)后显示「已恢复 · 底池 4 → 10 · 轮到你」。再次掉线，等待服务器自然结算，[恢复后](../../../../artifacts/turn-visibility/browser-M4fX6G/missed.png)显示「已恢复 · 第 1 手自动弃牌，净输 2」。下一手不再保留旧提示。
- 只有最近复盘与先前手号、手牌标识和本席身份相符才报告净值。完整动作序列能区分已看过和新发生的自动动作时才显示「自动」。不把自动弃牌等同于超时，不能补全离线期间漏掉的多手过程。刷新网页重建席位时没有前后两张已知画面，不推测过程。

## 证据与修正

1. [初测](../../../../artifacts/turn-visibility/browser-5B2X1W/result.json)没有聊天行动提示，恢复后也没有局势摘要。修正后分步核对，再用[最终脚本](../../../../artifacts/turn-visibility/browser-M4fX6G/result.json)完成 20 项检查，44.624 秒。两个隔离页面使用真实回环牌桌和内存测试钱包，覆盖 320×568、360×640、390×640 和 844×390 的部分场景。操作均来自网页，实际网络中断由浏览器离线开关模拟。两席均未启动模型。
2. [按需发言及换版](../../../../artifacts/companion/run-Zne39j/result.json)通过 74 项，包含 320×568、844×390 与 1180×488 展开用量的控件命中、双方 AI 发言手号、两手结算和版本变化。使用本机回环的临时助手和两次模拟决策。另有[房间流程](../../../../artifacts/room-tools/browser-wisWVV/result.json) 72 项。另用 8 个临时身份[同时运行两张四人桌](../../../../artifacts/group-tables/browser-U8N2Zf/result.json)，通过 34 项，覆盖 320、390、768、1440 像素宽度、原座恢复、公共回放和退筹。四组最终浏览器检查合计 200 项，各次中间运行不叠加。
3. [解压包独立试玩](../../../../artifacts/alpha-20261212/ten-hands-1797076066472-z3lpAD/result.json)用时 86.178 秒，两页完成 10 手德扑、1 手炸金花和 56 次行动。第 5 手后的断线与恢复共 9.406 秒，双方原座保留。每款游戏离桌后两人合计 2,000 枚测试筹码。两款游戏各自两席导出的匿名回放字节一致并能离线播放。包内 106 项逐字节比对，ZIP 的 SHA256 为 `f0c3b4af532cbb20a79e757ae541862103ef057c9676e44f833fe1e22bcced8e`。
4. [加入轮询竞争用例后](../../../../artifacts/turn-awareness-20261212/near02.log)有 9 项失败。首次把恢复摘要放在请求处理内，导致只加载轮询代码的测试环境依赖界面。调整为请求只传递新旧视图，摘要从渲染阶段生成，不改轮询测试和请求先后约束。[复测](../../../../artifacts/turn-awareness-20261212/near03.log) 186 项通过。[隔离副本](../../../../artifacts/turn-awareness-20261212/m02/run.log)检出 11 项故障，涵盖跨手残留、旧自动行为、错误席位、断线倒计时和摘要时机，已比对恢复后的源码。
5. Node 24.13.1 [全库首次](../../../../artifacts/turn-awareness-20261212/full-01.log)通过 2,897 项，1 项在连接器子进程发出首次请求前触发了测试专用的 700 毫秒启动上限。仅调整测试夹具使用原本的产品默认启动时限 10 秒，仍要求确实收到 HTTP 轮询、超时错误和子进程正常退出。短时限的独立测试仍在。[完整重跑](../../../../artifacts/turn-awareness-20261212/full-02.log) 2,898 项通过，用时 191.836 秒，无失败、取消、跳过或待办。

本轮自审由同一开发会话完成（same_session_self，AI 生成）。真实模型调用、测试模型费用、真实钱包变动均为零。未连接用户 A、B 的游戏会话，未提交、推送或部署。浏览器使用调整过视窗尺寸的桌面 Chromium，未在实体手机软键盘环境、双设备异地或双真实模型中连续验收。
