# 搭档反馈与两手之间的调整

更新日期为 2026-12-12。项目以可信好友私人桌为范围，继续用户已授权的本地开发。本轮交付 [Windows 好友包](../../../../artifacts/friends-alpha/TokenGold-Alpha-d77746a65545.zip) 和 [核对清单](../../../../artifacts/companion-growth-20261212/verification.json)。沿用[上一轮](dual-companions-20261212.md)的联网恢复，原试玩环境未切换。

## 玩家能做什么

新手指引的「选搭档」增加四个可交互示例。本人和对手可见的信息并排展示。已知底牌只在自己的示例出现，公开问题和 AI 发言双方可见，反馈留在本机。[小屏示例](../../../../artifacts/alpha-20261212/ten-hands-1797073357003-vSSEpL/teach-1.png)

复盘中看到自己搭档的发言后，可以选择刚刚好、想要简短、多讲原因、先算代价或多点幽默。本人保存过的牌谱可以重看、改选和撤回，按游戏和标签定位。没有保存该手牌谱时，反馈仅用于临时预览，切手或关闭后清除。[牌谱示例](../../../../artifacts/companion/run-SDPRqe/rating-mobile.png)

工作室显示[语气差异](../../../../artifacts/companion/run-SDPRqe/voice-compare.png)和[计算范围](../../../../artifacts/companion/run-SDPRqe/pattern-draft.png)。示例来自本地预设。应用一次只改变当前游戏的单项草稿，可立即撤回，包括恢复继承。手动编辑或保存后旧快捷撤销失效。前往保存区只移动焦点。已接入助手沿用原设置，工作室提供[新旧版本提示](../../../../artifacts/companion/run-SDPRqe/versions.png)。玩家可在两手之间重新接入。

没有统计档案对胜率的贡献。牌局事件无法保证每条发言属于同一个档案版本，公开发言、评估次数和输赢也不足以判定用户是否喜欢某种风格。评价为手动枚举，不保存额外对话，不自动训练、转发、保存档案或替换当前席位的助手。

## 验证与一次脚本修正

- [初次反馈检查](../../../../artifacts/companion/run-uXnlr0/result.json)通过 48 项。扩展到第二手时，[第一次脚本](../../../../artifacts/companion/run-Ra48QY/result.json)完成 52 项后失败。B 已自动续局，按钮禁用，脚本重复尝试点击。保留当次失败和截图。修正为核对 B 自动续局、仅 A 重新准备。未改续局规则和等待时限。[修正后](../../../../artifacts/companion/run-RnfbMy/result.json)通过 57 项，[同期标准模式](../../../../artifacts/companion/run-4BA7S6/result.json)通过 43 项。
- 补齐对照和撤销后，运行 `node test-support/companion-browser.cjs --on-request --growth`。[最终双页结果](../../../../artifacts/companion/run-SDPRqe/result.json)通过 64 项，用时 31.909 秒。两手炸金花，A 接入本机测试助手，B 纯手动。首手询问触发第 3 版 coach 和 equity，次手本人重接后询问触发第 4 版 quiet 和 price。桌面会话与独立会话构造的本地提示相同，均无反馈标签。两个页面都收到各手的模拟回复，结算一致。未触发真实 Codex 或 Claude。固定回答不能证明真实模型愿意开口或采用特定语气。
- 同一脚本无参数的[最终标准模式](../../../../artifacts/companion/run-4dqZ6Q/result.json)通过 48 项，用时 17.697 秒，包含主动评估沉默、公开提问、上限、后续手工编辑使撤销失效。浏览器测试只把本机助手默认地址切到临时端口，使用本机 HTTP 服务、内存钱包、隔离资料和模拟决策。
- `node test-support/friends-ten-hand.cjs --packed` 在[中间版本](../../../../artifacts/alpha-20261212/ten-hands-1797072997428-FZYoXM/result.json)和[最终版本](../../../../artifacts/alpha-20261212/ten-hands-1797073357003-vSSEpL/result.json)分别通过。最终包 SHA256 为 `d77746a65545615d3d571cea727dff6219f44f1f5d67f0c6fe38c82d999f72d9`，解压 106 项逐字节核对。最终轮 86.820 秒，10 手德扑加 1 手炸金花，56 次行动。两页验证新手示例、键盘和窄屏，切换示例未提交写请求。第五手后断网及恢复共 11.108 秒，两人保留原席。离桌后钱包合计 2,000 枚。两款匿名回放各自双席字节相同，断网播放通过。无页面或 HTTP 错误。
- [隔离变异](../../../../artifacts/companion-growth-20261212/m01/run.log)检出 8 项，包含服务端夹带标签、回放外泄、并发覆盖、误改相邻牌谱、风格映射、行动中跳转和两项引导隐私反例。注入和恢复仅在副本中进行。Node 24.13.1 [最终全量](../../../../artifacts/companion-growth-20261212/full-02.log) 2,883 项全部通过，188.242 秒，无取消、跳过或待办。此前全量和子集不叠加计数。

本轮为同一开发会话内自审（same_session_self，AI 生成）。真实模型调用、测试产生的模型费用、真实钱包写入均为零。未修改 A、B 真实会话或宿主配置，未发布、提交或推送。异地真人、两席真实搭档连续十手和用户主观体验仍待验证。
