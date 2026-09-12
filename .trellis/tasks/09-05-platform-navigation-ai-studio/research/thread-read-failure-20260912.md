# 新任务完整历史读取候选：实机拒收，尚未修复

## 结果与范围

用户“批准”已按DEC-20260912-001恢复执行，不是授权未生效。先核对安装版身份，再替换失败的命名候选并做一次限定实机：新任务创建成功，完整历史读取返回-32601，首次连接失败，恢复原ID阶段未执行。关闭后rollout文件存在，但这不是可恢复或文件完整性的证明。当前修补不能验收，默认driver仍关闭，完整Web/F4/MVP未通过。

本轮两次独立Sandbox：身份观察实际Codex1，候选复验实际Codex1，合计2；两次模型请求及费用均0。不是两个同时在线玩家，不是双宿主，也没有浏览器或真实模型性能验证。23份锁保留，不代表23个进程活跃；两次原生、VM及连接管道均肯定关闭。未改用户配置、认证、模型/强度、旧任务或扑克时钟，未commit/push。

## 授权到实际路径

1. 旧命名候选的失败记录与只读排查保留。批准允许下一轮同范围生命周期修补及零费用复验；不重开已结束的5美元窗口，不逐个测试申请许可。
2. 身份观察复用固定61文件输入和正式工厂/受管传输，仅被动读取已有initialize及thread/start回执；一次新建/命名/关闭，不再次恢复。userAgent明确为0.153.4，historyMode为paginated，命名ACK正常，rollout仍absent。
3. 固定上游源码在paginated完整读取分支中先调用persist_thread，再加载完整turns。这支持一个待验证候选，不等于该源码与安装二进制完全对应，更不是通用持久化合同。
4. 产品候选改为新建任务先确认paginated和ephemeral=false，再发送thread/read(includeTurns:true)，回执必须同ID、非临时、paginated且turns为空。安全检查后才返回driver写owned。旧任务仍仅resume；不隐式执行turn、不自动换任务、不补写旧历史。
5. 本地确定性测试和变异通过后，在新独占Sandbox走正式configuredDriverFactory → createManagedClientFactory → 实际Codex。仅真实spawn被被动观察，客户端、传输、存储及协议不替换为假实现。HTTP回环服务对任何请求返回400，并计数以检测禁止的模型请求；实际请求0。
6. 实机thread/read返回-32601，客户端以app_server_request_rejected失败关闭。观察器记录错误正文31字节及SHA256，不保留原文；不能据错误码声称整个thread/read方法不存在。诊断随后对connected=false的断言失败而结束，未运行第二次连接或自动替代创建。

## 直接证据与边界

身份包：`C:/Users/13015/AppData/Local/Temp/tokengold-empty-host-identity-20260912/`。run_id为`dd8ec66b-04a4-4a79-b18e-dd74d0458fd6`；verification.json SHA256为`086d3fa92c6a98d71e0195ae989b577826105e5d1c4ba666481bc8972c851adf`，82来源、19证据、22锁。其pass仅表示身份观察完整，不表示恢复修复。

修补包：`C:/Users/13015/AppData/Local/Temp/tokengold-thread-read-20260912/`。run_id为`70f3d71c-5d6a-4dda-9017-ee95450925c0`；verification.json SHA256为`28c30494ce2531840aaba2ee161ac214a641eabef9292e2b3d208ece76a9c43b`，87来源、41证据、23锁。artifact_integrity=pass，但产品result=incomplete，execution_closure为blocked/acceptance.fail。结构化验收字段收尾重建；plan.md在候选编辑后、当前验证前落盘，不冒称实施前已有完整验收包。

修补包原件：output/result.json、case-1.json、receipt-1.json、bootstrap.json及host-result.json、host-run.json、cli-commands.json、input/manifest.json。RPC依次为initialize、initialized、config/read、skills/list、config/read、thread/start、thread/read；没有turn/start或thread/resume。read错误正文摘要为`c82d1cc7cb99800445758cc2a93c5fbcc676b14afac6373faaa32040cf2d3493`。原始正文与内部失败分支unknown，不能把源码推测补签成实际跟踪。

rollout_after_close=present只表示精确合成路径下存在非链接普通文件；未验证其内容、可恢复性或出现原因。首次连接没有ready；原记录跨实例保持判据task_unchanged缺失，不能当true。测试覆盖“失败保留creating”，本次原生记录不含独立存储快照，因此不把该测试结论说成实机逐字验证。

原生receipt有效：Job最终空组、root退出、句柄关闭、两输出EOF和泵结束。原生cleanup_ms=303.4584；诊断finally中的wrapper_close_ms约0.0518只是复用已完成close的缓存回执，不能当实际清理耗时。宿主stop_ok与connect_pipes_closed_after_stop均true，最终Sandbox清单为空。输入、合成来源、父进程环境不变，MCP日志为空。上片失败包与当前身份包的输入和锁未覆盖或删除。

## 已有验证与成本

| 流程 | 结果 | 已记录wall耗时 |
| --- | --- | --- |
| 身份观察的四文件本地检查 | 30/30 | 970.0404ms |
| 身份包生成 | 61文件 | 2994.0643ms |
| 身份Sandbox | 仅身份观察通过 | 29743.8676ms |
| 完整读取早段聚焦检查 | 135/135；之后新增双存储测试 | 4492.8851ms |
| 最终14文件相邻回归 | 281/281，fail/cancelled/skipped/todo均0 | 7391.2581ms |
| 当前定向变异 | 10/10检出，源码还原 | 17509.3602ms |
| 当前候选包生成 | 61文件 | 3097.2469ms |
| 候选Sandbox | 完整读取拒收，恢复未跑 | 30116.8907ms |

八个有落盘耗时的流程合计约96.316秒，其中修补包五流程62.608秒。不是总开发成本，不含阅读、编辑、全部工具开销、最终语言/字节审计；重叠测试不相加算覆盖数。另有身份阶段直接终端16/16检查，TAP约698.0132ms，工具wall约1052.1156ms，仅会话输出来源，不混入落盘流程合计。

本片未跑全库、Node22、完整Web、真实模型或好友验收。旧277/6及旧Web结果仅保留对应修订，不宣称当前重跑。两个apply_patch构造/匹配错误与两次rg的PowerShell路径通配错误均发生在验证流程外，修正后执行；不作为产品失败或测试通过。当前实机失败保留，不降低判据、不重放旧包。

## 限定正式自审与后继

裁决：REQUEST_CHANGES，ai_generated、same_session_self；carrier=codex_desktop，实际provider/model身份unknown/unverified，不宣称独立审核。Trellis实施后检查与本次正式自审为同一限定审查，不重复计轮次。范围是新任务零轮生命周期；不是L2关闭、架构重选或验收放行。

代码的本地围栏有正常/边界/反例及变异证据，设备和席位两种真实文件存储都覆盖了等待完整回执、跨实例原ID恢复。它们依赖假宿主支持完整读取；实际安装版已否决这一前提。硬问题是当前连接路径必须等待一个被实际宿主拒收的调用，不得用281项绿测或rollout文件存在抵销。候选留在未提交工作树、默认driver关闭，不标为交付。

反事实：只有同一受支持的正式路径在零模型条件下成功准备、关闭后恢复原ID，并保持失败/旧记录围栏，才可能改变本裁决。尚未证明实际席位、完整Web、不同Codex版本或真实模型；本次没有证据允许删除旧记录、接受read错误后继续或偷偷调用warmup。

质量信号：身份与模式已取得，仍不足以推断完整RPC可用；不应继续按上游源码片段轮换命名/读取变体。最小防复发约束写入harness-driver规范：先区分宿主支持的操作与持久化副作用，失败ACK不能被当成功，即使文件出现。Failure Memory按verification/runtime选择0张卡，未修改全局框架。重复实机失败使只读外部顾问包有价值，包见相邻thread-lifecycle-advisor-20260912.md；仅package_ready_external_review_pending，没有调用外部模型或模拟独立性。

按Dual同根因有界修补，当前停止相关产品修改和实机复验；安全只读核对已有协议/源码仍可进行。用户明确恢复后才开启下一轮修补；不把长期授权说成整体失效，也不是工具政策拒绝。下一专业判断应先确认0.153.4当前运行模式的可用生命周期操作，必要时提出有证据的兼容方案，而不是继续延长时钟或重复Web。没有新增语义确认、释放或费用授权。
