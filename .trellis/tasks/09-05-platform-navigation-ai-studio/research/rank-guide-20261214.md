# 在开桌前看牌型和练习判断输赢

2026-12-14。延续[本席搭档换版](seat-impact-20261214.md)。[Windows 好友包](../../../../artifacts/friends-alpha/TokenGold-Alpha-b0be92bc093c.zip) · [独立练习](../../../../artifacts/friends-alpha/TokenGold-Practice-060beacb9b31.html) · [核对清单](../../../../artifacts/rank-guide-20261214/verification.json)

## 入口和结果

游戏库中两款游戏分别提供「牌型速查」。点开后查看[从强到弱的德扑牌型](../../../../artifacts/practice/browser-dzL3xz/holdem-rank-list.png)，再选「看牌猜输赢」。每款游戏有 8 道固定例题，回答后查看[双方最佳五张](../../../../artifacts/practice/browser-dzL3xz/holdem-rank-answer.png)或[炸金花平手时的比牌结果](../../../../artifacts/practice/browser-dzL3xz/zhajinhua-rank-tie.png)。可在答题中途回看速查，最后只练错题。

答题进度只在当前页面内保留，不读取玩家牌局。独立练习桌打开速查时暂停电脑。退出后保留加注金额、未看牌的状态与原来的自动或暂停选择。私人房照常进行。题目按当前桌规制作，测试从指定发牌顺序出发，让正式引擎逐手完成行动与结算，对照获胜方、平分、最佳组合和总筹码。

## 初测发现与修补

- 第一次定向检查 22/23。Windows 拒绝临时副本创建硬链接。保持测试原样，在允许这项临时操作的环境重跑 23/23。Node 22.23.2 另跑牌型、练习和预检等 26 项通过。
- 初版练习浏览器 112 项通过，但[截图](../../../../artifacts/practice/browser-O4lhOG/holdem-rank-list.png)显示表格套入了行动记录的滚动区，每排首张牌被拉宽和改色。添加布局判据后[复现失败](../../../../artifacts/practice/browser-JRHi6X/result.json)。把列表样式限定到行动记录，缩窄屏幕时在标题旁保留两个入口。[修后小屏](../../../../artifacts/practice/browser-dzL3xz/holdem-rank-320.png)只滚动内容区。
- [游戏库](../../../../artifacts/library/browser-Pd6Rmm/result.json) 36 项、[本机服务练习](../../../../artifacts/practice/browser-dzL3xz/result.json) 118 项、[单文件断网练习](../../../../artifacts/practice/browser-SBVnXf/result.json) 119 项通过。断网版无外部依赖或请求，独立文件和包内字节一致。牌型速查 19 项及既有手牌解释 8 项变异全部检出。
- [从 ZIP 解压的两页](../../../../artifacts/alpha-20261212/ten-hands-1797187589481-T6mtRJ/result.json)完成 10 手德扑与 1 手炸金花，56 次行动，约 87 秒。第 5 手断开和恢复约 11.1 秒，同座返回，筹码守恒。程序版本 7b2eb0384800，解压 110 项核对原件，启动脚本另检 109 项。Node 24.13.1 全库 3301 项全部通过，约 203 秒，跳过、取消和待办均为零。各定向组不与全库相加。

## 范围

同会话自审（same_session_self，AI 生成）。使用现有工具、本地隔离浏览器、合成身份及内存钱包。没有调用真实宿主或模型、读取原桌或写用户钱包，无额外费用和发布操作。新手是否容易理解、双设备异地好友、双宿主真实长局均待验。下一步优先消除离桌确认期间网页停止刷新的风险。
