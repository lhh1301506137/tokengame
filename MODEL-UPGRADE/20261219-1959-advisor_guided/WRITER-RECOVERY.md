# 原游戏会话被占用后的恢复

2026-12-19 · 本地开发者核验。**暂缓邀请用户验收。** [候选包](../../artifacts/friends-alpha/TokenGold-Alpha-047077d1afd3.zip)的程序版本为 `9d1f189dd4e9`，SHA-256 为 `047077d1afd3ace07d304c62e862c5965248c049658dfbeee16be5625d9a7ec4`。[核对记录](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/verification.json)

## 玩家能看到的变化

[上次现场](MILESTONE-REPORT-R4.md)中原聊天显示空闲，接管时仍有写入方。原网页收到确切拒绝后隐藏了刚选的会话。现在本人可以在设置页核对目标，等原客户端释放后点「重试此会话」，或直接断开。成功后显示载体已连接，私测仍需单独点击。没有删除锁、强制释放、自动重试、切换聊天或复用旧回复。

网页重新检查授权、助手与原选择，助手在取得空位前再次核对目标。如果等待期间有另一个网页接入，原网页不得挤掉它。助手和网页应配套更新，旧助手可能拒绝带有限定字段的重试请求，不能删掉约束再发。诊断只在本地分别记录首次状态、直接接管结果与转发情况，不能认定具体哪个客户端持有写入权。

## 证据与局限

- [占用处理](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/browser3/result.json)在两页分别测试重试和放弃，共 21 项通过，无模拟模型请求。[本人设置截图](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/browser3/writer-busy.png)只有合成身份。[常规一手](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/standard/result.json)通过 63 项。
- [恢复后五手](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/series1/result.json)通过 119 项。A 模拟空闲时被拒绝，释放后人工操作恢复相同 ID。B 正常连接。各一次模拟私测、每手各一次提问评估。两页各看到 10 条公开回复，顺序与结算均一致。每手筹码合计 400，最后为 201 和 199。[双页核对](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/series1/checks.png)
- 20 条页面观察记录中，权威公开到进入可见区为 64 至 505 毫秒。这只覆盖本机展示时延。浏览器运行解压包的隔离网页副本，改用随机回环端口。两个助手使用合成 App Server 与内存测试钱包。没有调用真实游戏模型。没有证实原写入方已释放、桌面实时刷新、真实五手、自然主动发言或真实模型时延。
- [关联测试](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/related1.tap)首跑 730 项，728 通过。2 项因沙盒不允许创建临时目录链接而遇到 EPERM。[两份文件复跑](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/links.tap)在允许建链接的环境下 65 项通过，已覆盖这 2 项。[好友包](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/friends1.tap)另 9 项通过。未跑全库。
- [新增测试初跑](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/diagnose1.tap)保留 2 项失败。合成客户端缺少规定的来源配置，且多组场景共用一台助手达到同源五次配对上限。只修测试准备，未放宽限制。[针对性复测](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/diagnose2.tap)两项通过。[反向改动](../../artifacts/gemini-review/20261219-1959/_local/writer-recovery-2306/mut.log)在隔离副本中检出 5 项，已还原。

## 继续条件

[第四轮请求](REVIEW-DELIVERY-R4.md)只对应上次现场与原包，顾问额度用尽，暂未取得意见。已发送一次，不自动重发。下一次另获授权后，先核对原两段游戏会话及指定版本，保持异常即停。若仍被占用，不因出现手动入口而补试。真实的接管回执、连续五手表现和同版本复核仍需单独取得。
