# Windows自有原生进程族：归属与清理证据

## 结论与范围

本轮完成一个候选清理机制的本机合成验证，未修复或重启真实Codex。最终场景证明：根进程退出后仍可通过事先建立的Job Object定位剩余成员；整组终止后，所有事先保留的成员进程句柄均已终止、组为空、自有句柄关闭。分配失败的根保持挂起、不执行程序代码，并通过原句柄终止。尚未测试标准I/O传输，因此不能推定真实Codex的管道已解决，更不是工具隔离或MVP验收通过。

实现仅在`test-support/windows-process-family-probe.cs`、同名`.cjs`、纯回执测试及专项变异规格。默认运行打印`not_run`，导入不编译、不启动；显式实验只执行同一个合成可执行程序。编译器是本机既有Framework64的csc.exe，没有安装依赖、外部程序下载、真实账号、网络端点、模型请求、牌桌消息或其他任务操作。

DEC-20260908-005的阶段授权继续有效，本地合成调查在既有范围内；因清理未知暂停的真实Codex活动仍暂停，旧stage.lock不删除，旧失败/保留目录不改。没有新增逐内部步骤的用户许可要求，也不把本轮当作解锁依据。新建证据目录保留用于核验，不尝试绕过此前目录删除限制。

## 设计依据与实测区别

[Microsoft的Job Object说明](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)描述了组成员继承、嵌套及整组清理，也列有可脱离或不自动加入的创建方式。因此它可以是生命周期归属机制，不能写成完整安全沙箱。

本夹具的顺序是：挂起创建根→分配匿名组→恢复根→叶进程用专有共享内存报告PID并发就绪事件→保存成员句柄→让根自然退出→终止仍存活的组成员。先分配后执行的依据见[挂起创建标志](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags)与[分配进程到Job](https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-assignprocesstojobobject)。失败反例传入无效组句柄，实际取得错误6，绝不恢复该根。

成员列表必须完整；[成员列表结构](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_process_id_list)分别报告应有/已返回数量。夹具容量4，超额或查询失败保持失败；不把截断列表当清空。保存句柄前通过[IsProcessInJob](https://learn.microsoft.com/en-us/windows/win32/api/jobapi/nf-jobapi-isprocessinjob)核验同一组，避免只凭旧PID判断归属；退出时等待原句柄，[进程对象在终止后变为有信号状态](https://learn.microsoft.com/en-us/windows/win32/procthread/terminating-a-process)。这些API语义是文档依据，下述具体PID和时长才是本机观察。

## 失败链与修补

首个回滚场景通过。随后正常场景的叶已经就绪，但“总成员必须恰好2”的断言超时，原运行exit1。接下来只添加组内成员姓名取证，仍保持原断言且再次exit1；记录中明确出现两个`family-probe`和两个`conhost`。这解释了夹具的数量前提错误，但没有证明先前Codex由conhost持有输出管道，后者仍unknown。

修补改成已知根/叶身份加完整成员集合，不是把控制台成员排除以变绿。一次修补复验观察4→3→0，通过当时的成员归属/空组判据。后续审查主动增加更强的逐成员句柄退出确认，再将句柄关闭时间纳入同一个2秒清理总预算；各修订的原件分别保留，不能用最终源码冒充早期运行身份。

下列目录均位于`C:/Users/13015/AppData/Local/Temp/`，原件为各目录下`result.json`。8次均为自有原生合成程序，不是8次Codex或模型调用。

| 目录后缀（完整前缀为tokengold-process-family-） | 场景与修订 | 实际整体结果 |
| --- | --- | --- |
| RwioOI | 初版分配失败回滚 | 通过，仅对应初版 |
| 7e5JMn | 初版正常场景 | 失败，job_count_timeout |
| tRrWyp | 只增加成员诊断 | 仍失败，查到两个额外控制台辅助进程 |
| xBHwCw | 已知身份与整组清空修补 | 通过，尚无逐成员退出句柄回执 |
| vEJKR9 | 增加逐成员退出确认 | 通过，清理计时尚未包含句柄关闭耗时 |
| aulDBb | 同修订回滚反例 | 通过，保留该修订边界 |
| SQznk7 | 最终正常场景 | 通过，包括退出与句柄关闭总预算 |
| XmVmzc | 最终分配失败回滚 | 通过，包括退出与句柄关闭总预算 |

最终正常场景：根27880、叶24428、控制台辅助17764/29340；初始四成员，根以0退出后剩三成员。清理后`exited_member_pids`精确包含四个原成员，`final_pids=[]`，`handles_closed=true`，清理3.3944ms。最终回滚：根27284，分配失败错误6、`resumed=false`，根以指定回滚码72退出，清理3.0251ms。时长只代表两个本机样本，不是产品性能保证，也不将不同进程的相对时钟直接拼接。

## 最终身份、检查与已有成本

最终检查归`C:/Users/13015/AppData/Local/Temp/tokengold-process-family-qa-ab29dfc370ae4462985cf2ab2e45def3/checks.json`，包含完整TAP、命令、进程输出、退出码、源码与最终原件哈希。专项变异原文归同目录`mutations.json`；最终治理字节检查归同目录`language.json`和`audit.json`，按实际文件结果核验。

关键SHA256：

- C#夹具：`258e238abd6941217112368ae37cf0fc92f107d167e945ade7d3901d262c9f8c`。
- JS运行/回执校验器：`93fe88bc7a7e6e141c843f7c3d38512ab331764cf53fd29ec02ff4354556056b`。
- 回执测试：`550d358f52f89d50071dff821661e40708a4f5f11dd3029ec745457dbfb5091d`。
- 最终正常运行result.json：`e7b80c251d36d27a43d45321d55224e257221c993dc6abb14156a211616fe325`。
- 最终回滚result.json：`a572a91736f134f1ffcc43f8143da4ceaa57451bc99d2a4bf783952693a9c60c`。
- 产品客户端仍为`68e033c1b7c334d52de6366baaf36e0d1baaab8e0d3a08ac55311558cc54df62`，旧阶段捕获仍为`9cf4b0a3208d1b74f0ba9b098999dc5d80bc1d317a15ba88338f7de36ff5006a`，阶段锁存在。

最终Node24.13.1回执单测2/2，失败/取消/跳过/todo均0，TAP86.1732ms、进程wall164.9506ms；默认入口未执行原生场景；JS语法检查与git diff检查退出0。C#最终两个场景均真实编译执行且退出0。专项变异4条全部KILLED，存活/未评估0，耗时1265.2211ms，变异前后JS哈希一致；只证明伪造成员退出、未清空、过期和拒绝后恢复执行等回执不能被接受，不是原生API变异实测。

8次编译合计1813.2831ms，8次合成可执行程序运行合计4328.9803ms；这些已有记录共约6.142秒，不含Node包装、阅读开发或工具往返。最终检查和变异包含自己的上述子运行，不再相加来重复计费。早期便携单测另有会话工具回执，不把它们计成新的宿主证据；真实模型调用和费用均0。

本轮不重跑全库、Node22、浏览器和旧变异套件：产品与传输源码未改变，新模块仅被自身回执测试引用。现有全库/浏览器证据保留原修订范围，不改成本轮通过。没有ESLint或TypeScript脚本，没有模板需同步。原生夹具的看门狗只限制合成子进程寿命，不用固定睡眠来证明游戏状态机到期。

## 限定自审与下一步

按Trellis实施后检查进行同会话正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`，实际模型身份unknown/unverified，非独立外审。已核对默认零启动、固定可执行来源、组句柄不继承、先分配后运行、分配失败回滚、PID与句柄归属、成员截断失败、异常finally清理、计时总预算及原件不被后续结果覆盖。本判定仅认可本合成探针及其事实边界，不放行产品驱动、F4或MVP。

下一有用切片是对同一自有原生组接入真实stdin/stdout/stderr传输，分别验证正文确实到达、EOF、取消与组清理，不能只测空组或改成没有管道的架构来绕过问题。若要把原生监督器采用为产品依赖，应再评估可分发二进制、可信构建与宿主兼容成本；本轮没有这个采用决定。真实Codex具体持管道原因、嵌套组与其标准I/O兼容性仍unknown，不复跑旧失败夹具碰运气，不放宽2秒、不删除锁、不追加真实模型调用。未commit/push。
