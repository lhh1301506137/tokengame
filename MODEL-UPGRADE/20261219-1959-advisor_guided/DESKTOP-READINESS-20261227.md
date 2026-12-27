# TokenGold 桌面私人牌桌试玩记录

2026 年 12 月 27 日　·　程序 `aa590a550b21`　·　本人本机体验

**建议从桌面私人房开始验收。** 本机双页已验证建房、入座、下注、聊天、结算、回看、断线恢复及离桌退款。回放空白问题在本轮实测中发现并修复。真人对话质量、真实模型时延、真实 API 费用和异地好友网络仍需分别验证。

[切换两席视角看截图](../../artifacts/gemini-review/20261227-desktop/preview.html) · [打开体验卡](../../artifacts/friends-alpha/TokenGold-Playtest-288aefaef9cb.html) · [下载新版 ZIP](../../artifacts/friends-alpha/TokenGold-Alpha-c4f5aa61a753.zip) · [单文件离线练习](../../artifacts/friends-alpha/TokenGold-Practice-61c6d025c849.html)

## 最短试玩路线

1. 时间少时直接打开离线练习，体验出牌和结算。练习不会连接你的模型。
2. 要看私人桌同步，解压到新目录，从 `00-Open.html` 进入。运行 `01-Check.cmd`、`02-Local.cmd`，保持服务窗口开启。用两个独立浏览器或两份独立的浏览器个人资料打开相同地址。普通标签页可能共享钱包。
3. 第一手可两边都选「这桌先不带 AI」。A 建两人桌，B 用邀请码加入。各自准备后排定本手后暂离。小盲跟注，大盲过牌，再轮流过牌到摊牌。两页应当看到同一赢家，默认买入时各席余额之和为 400，个人净变化相加为零。
4. 在复盘里核对最后一步和匿名回放。离桌后先确认各自钱包实际到账，再关闭服务。需要真人 AI 时可参考体验卡的「同机双 AI」。请自行选择会话并核对调用预算，私测另计。自定义模型 API 使用独立的本机助手。

## 这轮改变了什么

| 体验 | 当前行为 | 直接核对 |
| --- | --- | --- |
| 确认离桌时恰好换手 | 旧确认失效，保留座位、出牌权和筹码，提示本机 AI 是否已断开。不会代为重发 | [德扑](../../artifacts/gemini-review/20261227-desktop/holdem/result.json) · [炸金花](../../artifacts/gemini-review/20261227-desktop/zhajinhua/result.json) |
| 在座时设备私测失败或取消 | 清除旧的通过标记，重新核对独立的 API 搭档。仍在运行时显示后续计费提示并保留关闭入口 | [模拟限流](../../artifacts/gemini-review/20261227-desktop/holdem/private-rate.png) |
| 返回上一页再刷新 | 保留本页选择的主助手、副助手或 API。显式连接链接优先，不将一次性票据写入历史 | [双页验收脚本](../../test-support/desktop-continuity-browser.cjs) |
| 牌桌信息与亮牌 | 显示游戏名、搭档类型和「准备下一手」。活跃牌局收起长邀请码。两款游戏主动亮牌后都不再显示重复入口 | [结算画面](../../artifacts/gemini-review/20261227-desktop/holdem/settled-0.png) |
| 本手还可发几条 | 取本手评估余额、整场评估余额、公开名额的最小值，仅在本人本手信息已核实时显示。沉默也消耗一次评估 | [额度测试](../../test/seat-budget.test.cjs) |
| 桌内匿名回放原来空白 | 每手数据独立保存，主桌只允许固定播放器代码和样式。沙箱保持隔离，离线回放和预览使用相同内容 | [修复前](../../artifacts/gemini-review/20261227-desktop/history/old-player.png) · [修复后](../../artifacts/gemini-review/20261227-desktop/tests/repaired-player.png) |

## 新版实际验证

**正式压缩包。** 120 项清单验证通过，连同清单共 121 个文件逐字节与打包输入一致。ZIP 的 SHA-256 为 `c4f5aa61a75393ea9ae385384cfe90c14d282e814d34a1736ae462afb17f870d`。同日早期 `4be7e334564c` 仍有桌内回放故障，当前入口已换成修复后的包。

- [连续操作](../../artifacts/gemini-review/20261227-desktop/tests/series.json)用两个独立浏览器打完 10 手德扑和 1 手炸金花，共 56 次行动。每手均核对总筹码 400。两局游戏依次退回钱包，最终分别为 997 和 1,003。重新打开牌谱库能看到 11 手，两款游戏的抽查回放均能离线播放。删除临时牌谱未影响钱包。
- [无点名的双搭档演练](../../artifacts/gemini-review/20261227-desktop/natural/result.json)用两份独立的模拟 Codex 会话，各一次私测，每席三次牌局评估。每席分别公开一次、沉默两次。加注和翻牌后，两页按相同的席位顺序看到发言。内容由脚本按事件决定，无法由此判断真实模型的发言水平。
- [评估途中刷新](../../artifacts/gemini-review/20261227-desktop/tests/inflight.json)单独测了一手。B 页有一次未完评估，刷新后约 914 毫秒恢复页面连接，接回原宿主和原执行器，接管动作未新增请求。两席各两次模拟评估，A 公开两次，B 一次取消未采用、一次沉默。这是本次页面耗时，不能当作真实模型响应速度。
- 自定义 API 采用本机替身。德扑与炸金花各跑三手弃牌结算，分别覆盖成功私测、取消、限流、恢复后同手提问、亮牌、双页回放、换手拒绝离桌和最终退款。每桌三次模拟私测、一次模拟评估，真实 API 请求为零。
- 体验卡 21 项检查，入口页 15 种页面和尺寸组合。[离线练习](../../artifacts/gemini-review/20261227-desktop/tests/practice.json)共 123 项检查。使用与本次随包文件相同的独立练习文件。

**开发环境补查。** [德扑完整摊牌](../../artifacts/gemini-review/20261227-desktop/tests/turn.json)十次主动操作、八次延迟，双方底池 148，余额 274 和 126。[四人全下](../../artifacts/gemini-review/20261227-desktop/tests/split.json)主池 792、边池 3 和 2、退回 3。四页逐池核对一致。另查了[三席掉线后回看与出牌优先](../../artifacts/gemini-review/20261227-desktop/tests/catchup.json)、[离桌与退款](../../artifacts/gemini-review/20261227-desktop/tests/exit.json)及[炸金花快速连击](../../artifacts/gemini-review/20261227-desktop/tests/seen.json)。

**自动化检查。** Node 24.13.1 的[最终全库](../../artifacts/gemini-review/20261227-desktop/tests/full.log)通过 3,652 项，失败、取消、跳过、待办均为零。测试进程约 452.7 秒。隔离副本中实际注入并检出 30 个故障，核对源码已还原。2,384 个变异位置只做有效性预检，未全量执行。前一版 3,651 项和早期 15 项变异没有重复累加。未另跑 Node 22。

## 失败记录和判断

- 保留[执行记录](../../artifacts/gemini-review/20261227-desktop/runs.json)。先写反例时已复现跨手离桌、助手私测、浏览器历史、重复亮牌和额度问题。Windows 沙箱内硬链接检查失败，原检查在正常权限下通过。缺确认版本的旧测试数据已修正。第一次连续操作脚本漏了刷新后重新准备，超时保留，后续按界面要求点击后再继续。
- 第一轮四人结算正确，匿名回放点击后仍空白。[旧包浏览器记录](../../artifacts/gemini-review/20261227-desktop/history/old-policy.json)确认响应头同时拦住了样式和脚本。修复后还遇到诊断脚本创建第二个窗口造成下载选择冲突、测试工具试读沙箱后台服务。诊断改为只操作当前弹窗，沿用项目已有的后台注册拦截。保留页面报错检查，未给沙箱同源权限。[新包两款回放](../../artifacts/gemini-review/20261227-desktop/tests/frame.json)及实际牌局入口均通过。
- [上一轮 Gemini 意见](GEMINI-WEB-API-20261225.md)对应旧程序。此次 Gemini Web 在连接核对时返回无法执行，任务没有发出，[工作台记录](../../artifacts/gemini-review/20261227-desktop/tests/collaboration.json)显示操作为零且已关闭。此版由 Codex 实施并在同一会话复查，尚无新版独立顾问签字。未新增真实牌局模型调用，未启用旧费用窗口，未操作真实账户、会话或钱包。

本次判断只覆盖桌面私人房候选。优先让本人看首局易用性、牌桌节奏和 AI 对话体验。公网大厅、陌生人匹配及正式发布不在本次结论内。未提交或推送。

[证据索引与校验值](../../artifacts/gemini-review/20261227-desktop/verification.json) · [逐文件清单](../../artifacts/gemini-review/20261227-desktop/contents.json)
