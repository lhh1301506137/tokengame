# 空闲宿主EOF清理修复及实机对照

## 结论

当前关闭顺序缺陷已修复，并有同一Codex版本的合成回合前后对照：修复前直接进程已退出但输出管道到两秒仍未关闭，修复后约1.15秒取得肯定close。两次原始结果分别exit1和exit0，失败不改判。具体持有输出句柄的辅助进程没有捕获到，不能把所有宿主退出问题都归因或宣布彻底消失。

不改变默认driver、账号、模型、权限、任务/牌桌合同或两秒清理上限；没有真实模型、公开气泡、工具执行或双真人验收。本片只关闭该客户端清理缺陷的验证项，不关闭父能力。

## 授权与更新规则的实际影响

用户“我已经更新了dual，授权你继续”确认当前DEC-20260908-004的有限批次。实际消费两次：取证一次，修复后复测一次。不是重新运行DEC001/002/003，不抹除旧上限或次数。取证后直接进行同路线修复、离线测试和复测，没有逐步骤询问。

实际消费的Dual仍标v2.01，但两个规则正文已更新：authority-and-triggers区分未知原因与未知后果，受控合成取证可在已有授权内继续；risk-and-approval把内部顺序/假设/夹具视为专业策略，并要求避免反复提出碎小窗口。已明确获批的有限范围仍保留。两文件SHA256分别为f4a25dd5229f37cba610f8f73864e84edbf9cdc8335b4ce33ddc3524edd281c7、7084af0348d8f78f15f87d02d69281bebef8c3e817eb606758dfb119ee3f8b6e。没有安装/修改全局框架或升高风险等级，仍Adaptive、medium/default_medium、manual_closeout。

## 实际证据及修复依据

两次都只使用新建合成HOME/CODEX_HOME和虚构凭据、回环假端点、一个自有进程、一个临时任务及一个合成回合。RPC依次仅initialize、initialized、thread/start、turn/start；本地端点各收到一次完整POST并返回固定400，宿主均返回匹配的合成错误和failed终态。工具目录均0，不等于真实工具执行隔离已证。

| 项目 | 取证：旧顺序 | 复测：修复后 |
| --- | --- | --- |
| 开始UTC（本地均9月8日） | 20:12:24.342 | 20:20:10.037 |
| 客户端SHA256前缀 | d66907d2 | e9c81272 |
| 脚本总时长 | 2404.018ms | 1560.956ms |
| close方法耗时 | 2006.944ms | 1149.273ms |
| child exit，相对观测器起点 | 439.586ms | 466.808ms |
| stdout/stderr end | 均未观察到 | 1558.411/1558.728ms |
| child close | 未观察到 | 1558.986ms |
| SIGTERM | 396.220ms，true | 1421.765ms，false |
| SIGKILL | 2402.796ms，false | 未调用 |
| cleanup_ok / 实际退出码 | false / 1 | true / 0 |

方法与事件的起点有微小初始化偏移，不用于微秒级因果证明。旧进程在kill后约43ms已exit，所缺是管道/close确认。复测中直接进程先自行退出；约1秒的宽限到点仍尝试SIGTERM但返回false，随后管道关闭。因此不能把复测写成“没有任何kill调用”，也不能把kill=false当失败或成功的唯一依据。

只读进程查询未捕获仍存活的本次后代。修复依据是实际exit/管道分离，加上本地代码紧邻的stdin.end/kill顺序：该顺序没有给宿主处理EOF的机会。对应版本[Codex源码](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/lib.rs#L986)在stdio关闭后退出处理循环，再清理连接、后台工作和线程；[Node文档](https://nodejs.org/api/child_process.html#subprocesskillsignal)说明Windows kill并不提供Unix式温和SIGTERM语义。修复前后对照支持这一诱因，但未证明具体哪一个辅助进程持有句柄；没有将GitHub issue报告当本机事实。

实现只给健康且空闲的客户端半个原清理预算处理EOF。请求或回合在途、fatal、stdin结束失败仍立即终止。宽限与信号阶段共享一个总定时器；仍只认child close，超时false、SIGKILL及流释放兜底、迟到不回写和上层围栏不变。

## 验证与成本

- 新EOF回归在旧产品代码上实跑RED：1项失败，明确检出提前SIGTERM；wall311.8907ms、TAP128.1714ms。
- 首次相关93/93，wall2389.6631ms；最终相关94/94，wall2358.7986ms、TAP2241.0189ms，fail/cancelled/skipped/todo均0。新用例共5项：EOF、输入故障、请求在途、回合在途及统一截止。
- host-eof-cleanup五条变异全部KILLED，存活/未评估0，wall9668.791ms；源还原。统一截止的反例先检查Promise是否已完成，再await，避免把挂起取消误记为KILLED。
- 最终Node24.13.1全库2087/2087，fail/cancelled/skipped/todo均0；UTC20:20:51.203→20:22:43.729，wall112525.6428ms、TAP112378.8139ms。前后源字节一致；相对前片wall110391.7711ms约多2.13秒，只是单次对照，不是性能结论。
- 两个外部脚本各有27条离线协议白名单/结果谓词断言和语法检查；不是54次宿主调用。实际实机只有两次，脚本计时合计3964.974ms，真实模型调用/费用为0。
- 没有ESLint/TypeScript脚本，不声称其通过；没有重跑浏览器、Node22、CI、全套变异或真人测试。前片2082不再作为修改后全量成绩。

## 来源与资源

同名.json保存两次原始回执对象及各自原文件SHA，不改写原失败。外部脚本/原回执/独占reservation在`C:/Users/13015/AppData/Local/Temp/tokengold-tool-isolation-20260907/`的post-turn-once和post-turn-recheck文件；第二脚本绑定第一原回执及修复后源码哈希。最终客户端完整SHA为e9c8127202d6d5d500666d10575b631ddd44bf220ce202ef49b3135b0d625d2e。

离线验证原日志及输入哈希在相邻QA目录的post-turn-eof-red、post-turn-eof-final-focused、post-turn-eof-mutations、post-turn-eof-full记录。全库日志SHA为f1cc429750d62c48317c09ef15d59b3b91dfa442a6f10a91caa01d0649f7e324。文档实际字节验收回执在原证据目录post-turn-closeout-language.json及post-turn-closeout-language-consumption.json，以实跑结果为准。

两次回环服务均关闭。UTC20:21:38.4074519Z只读确认PID37736、4308都不存在；这不回写第一次cleanup_ok。两个新合成目录tokengold-post-turn-fixture-kvdjMN和tokengold-post-turn-fixture-UVt6Am主动保留。由于此前同类目录删除被工具策略拒绝，本批未再次尝试删除；这里是AI选择保留，不是本批又遭工具拒绝。旧保留目录和其他任务没有改动。

## 自审与恢复

主线程same_session_self、ai_generated，按Trellis做实现后检查：没有扩展RPC/模型/权限；EOF宽限只用于空闲、立即挡住新工作，fatal路径未变；五项新增回归与五条变异覆盖关键反例；实机失败/通过和目录保留分项，测试与当前源码对应。provider/model身份unknown/unverified，不宣称独立或不同模型审计。当前切片APPROVE_WITH_NOTES。

本批实机窗口已消费完，旧失败仍保留。下一高价值方向为真实工具执行隔离及Agent牌局闭环，不重复握手、重跑相同失败或以单测数量冒充推进。长期普通开发继续有效，真实模型费用需独立现有预算证据；本次不续额、不commit/push、不关闭MVP或请好友最终验收。
