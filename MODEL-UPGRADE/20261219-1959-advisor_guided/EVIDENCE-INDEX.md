# 能复核的依据

本页仅供第二阶段。两包清单中的路径和 SHA-256 用来绑定读到的字节。evidence/origins.json 保存原始来源、提取范围与原件摘要。程序包完整哈希另见第一包清单。以下记录均在本次咨询之前产生。

| 第二包路径 | 可回答的问题 | 观察的上限 |
|---|---|---|
| evidence/https-natural.json、https-series.json | 同机双页、私测、每席开始和终态、跨页可见与筹码 | 模型为模拟，两页面均在本机，公开到可见的时间不含推理 |
| evidence/packed-play.json | 完整包的真人动作模拟、断线恢复、练习和离桌 | 自动化流程，测试钱包，不能证明异地体验 |
| evidence/chat.json、start.json、card.json | 旧消息隐藏与恢复、启动入口、体验指引 | 仅覆盖记录中实际操作的情形 |
| evidence/mixed.json、http.jsonl | 进程内及回环多房、重复请求和退款 | 不能换算公网用户数或负载 |
| evidence/test-counts.json、mutations.json | 多次执行的原始结尾计数与变异检查 | 不相加，早期失败不得用最后成功抹掉 |
| evidence/previous-sample.json | 旧版同机两席实际开始、结束和发言数量 | 仅提供去标识计数，不能核定当前会话是否可用 |
| evidence/delivery.json、checks | 当前文件与基点、分发版本差异、用于检验的测试代码 | 未在本轮运行，测试夹具已经脱敏，不能当作可执行仓库 |

核对原始分支时，可从 checks/test 下 friends-alpha、friend-codex、codex-desktop-session、seat-runner、platform-seat-lifecycle、wallet-settlement-recovery 的测试开始，或按自己的路线另选。只看到测试名称不算核对。context 保留的资料是节选，缺口可以指名索取。不要假设未随包出现的历史记录意味着没有做过。
