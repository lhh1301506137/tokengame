# 网络预检修补与 LocalAgent 自动接合复验

## 结果与范围

本片已取得正常LocalAgent本席配对、批准、激活、默认后台runner、实际Codex固定合成回复、同手权威公开与撤销的完整接合证据。此前的CIM查询故障没有被忽略：先独立诊断，再一次修补网络观测方法并复验。仅改测试支持、测试和文档，没有修改产品src、网页、用户配置、认证、模型或默认driver。

唯一精确结果：`C:/Users/13015/AppData/Local/Temp/tokengold-network-repair-20260910/verification.json`，SHA256为`08e057e7330db0a426d99aadef177b48df2e7a13c927f69e097f15f35584465d`。绑定67项来源、15份保留锁；锁数不是活跃进程数。执行结果`EC-20260910-managed-agent-network-repair`只关闭此证据切片，不关闭L2/F4/MVP，也不启用默认AI。

## 故障诊断与专业选择

旧失败原件仍归`managed-agent-runner-20260910.md`及其QA目录；该次只知道CimException，没有分项错误，不能事后补签其具体根因。

本次只读环境诊断目录为`C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-network-20260910`，run ID为`d8dc1f43-89e1-4444-94d6-7f18d5727f32`。只映射两份PowerShell文本，不含Node/Codex二进制或用户数据；网络、剪贴板、音视频和打印关闭，输入只读、输出独占。客体Windows PowerShell为5.1.26100.9444。

直接事实：

- `current_preflight`在adapters阶段失败，Get-NetAdapter为CimJob_BrokenCimSession，消息“拒绝访问”；Get-NetRoute同样失败。
- 直接Get-CimInstance查询MSFT_NetAdapter及MSFT_NetRoute也失败，均为PermissionDenied、HRESULT 0x80070005。因此“只是空对象集合”假设被本次证据排除。
- `.NET GetAllNetworkInterfaces()`成功，返回一个Loopback、Up接口。更深的CIM权限/提供器成因仍unknown；不推断需要系统修复。
- 诊断完成及Sandbox关闭均通过，但原网络检查仍为false。诊断完成不是游戏或网络门禁通过；没有启动模型程序。

AI选择在已有阶段授权内替换观测方法，而不修改客体权限、CIM服务或注册表。新`Get-GuestNetworkInterfaces()`仅调用系统枚举API；`Assert-GuestNetworkIsolated($Receipt)`要求非空、每一个接口均为Loopback。任何外部接口即使Down也拒收；空集合、null、未知类型和查询异常均不通过。先清除旧通过标记，再观测，最后才允许Node启动。

这是更保守的外部接口拓扑限制，不是“CIM已修好”，也不声称路由表已经检查。它与固定WSB Networking=Disable共同使用；只是启动时观测，不能独立证明持续隔离或抵抗任意恶意工具。微软文档说明该[枚举API返回本机网络接口且可能抛出系统查询异常](https://learn.microsoft.com/en-us/dotnet/api/system.net.networkinformation.networkinterface.getallnetworkinterfaces?view=net-10.0)，[Loopback类型不向线路发送流量](https://learn.microsoft.com/en-us/dotnet/api/system.net.networkinformation.networkinterfacetype?view=net-10.0)。权限拒绝的判断来自本次原件，不从文档猜测。

## 一次修补后的实际接合

复验目录为上述network-repair目录，run ID为`9b8ed11a-066c-4c07-9298-f7820af2f260`。固定输入60文件，64上限未变；按哈希复用原实际Codex和受管监督器。原控制器、原时限、退出标准及产品/场景字节保持，只替换客体网络预检；不重放旧目录、不删除锁。

`bootstrap.json`记录：input_write_denied=true、network_probe_method=dotnet_loopback_only_v1、network_interface_count=1、stage=complete、network_state_checked=true，随后node_exit=0。实际链路为：

1. 普通HTTP配对；未批准时complete拒收，错误CSRF批准请求拒收；读取本机页取得cookie/CSRF后正常批准。
2. 正常grant/challenge和席位激活；同一激活重放仍为原seat与runner，没有人工调用tick/start/stop或注入runner/时钟/fetch。
3. 两席经普通建房/加入/确认/Ready及真实倒计时进入首手；B公开消息触发默认后台循环。实际Codex只收到一个回环假Responses请求，返回固定合成文本。
4. 权威顺序为玩家来源9→评估开始10→AI公开11，唯一start和public；双方普通投影与座位气泡数据一致，扑克状态不变。公开距原行动截止仍有29620ms。
5. 普通HTTP撤销完成后原runner为stopped、busy=false、cleanup_ok=true；stage合法保留idle。后续聊天观察606.647ms，超过两个默认轮询间隔，没有模型接口请求。
6. 原生Job空组、输出EOF/泵/句柄回执有效；Agent和beta分别拒绝全新TCP连接，Sandbox停止、连接管道EOF及最终空清单均确认。

实际请求检查：tools=[]，固定Skill正文及Skill/MCP目录不可见，本席上下文与权威值相等、己方底牌存在、对手底牌为空、已知凭据不在请求中。双方完整私有投影和凭据排除只在运行时断言，不保存完整私有投影。原件包括`output/request-1.json`、`response-1.sse`、`agent_seat-receipt.json`、`result.json`、`bootstrap.json`以及宿主侧记录。

激活约3312.487ms，Ready约3182.263ms，来源到公开344ms，撤销约1079.107ms。**344ms只是固定假响应的接线时间，不是真实模型延迟或胜率分析性能。**

## 验证复用与成本

本片新跑Node24下双PowerShell的23/23项预检测试，四条变异全部检出且源码还原。覆盖正常回环、空结果、异常、未知接口、Ethernet的Up/Down、无线、隧道、混合接口、null及缺字段；另锁定正式预检在唯一Node启动之前执行。首次运行即通过；一次apply_patch因同文件重复操作被工具拒绝，改为合法更新后执行，不是测试失败或产品修补轮次。

原147项相邻测试及Agent五条、牌桌六条变异的产品和场景来源哈希不变，直接复用，不称重跑。未跑全库、Node22、浏览器、旧工具拒绝矩阵或付费模型。

| 本片已记录流程 | 墙钟耗时 |
|---|---:|
| 仅环境诊断Sandbox | 23.171秒 |
| 新预检测试 | 10.032秒 |
| 四条变异（含其基线） | 48.916秒 |
| 修补后自动接合Sandbox | 32.188秒 |
| 合计 | 114.308秒 |

此合计不包含全部研究、编写、打包、原件核验和文档检查，不是完整开发成本。共两个Sandbox，其中一个只诊断；实际Codex一次、回环假请求一次、权威AI公开一次、真实模型调用和费用均0。之前5美元窗口没有重新开启，结算仍unknown。15份旧/新锁全部保留，不代表仍有运行环境。

## 实施后限定自审与后继

正式自审结论：APPROVE_WITH_NOTES，ai_generated，same_session_self；检查者是当前Primary，载体Codex Desktop，实际提供商/模型身份未独立核验，不是外部独立审计或用户验收。实施后检查了当前预检、双版本反例、变异、冻结输入与来源、实际请求/终态/退出回执和HTTP事件；`verify.cjs`实跑通过，不仅采用场景自述的case_passed。

方向判断：本片解决测试环境查询故障，并把旧手动tick证据推进到正常授权后的后台自动接合；没有重复验证相同握手来冒充产品进度。反事实：任何外部接口被放行、事件跨手/重复、对手牌泄漏、撤销后有请求或任一层清理不肯定，均会撤销本片通过结论。未验证的真实模型时效、浏览器完整体验和恶意执行隔离不由此背书。限定同路线测试支持修补已有直接反证与一次成功复验，self_review_sufficient；没有调用外部审查模型或开新任务。

下一步回到用户连接向导：连接设备、采用已保存AI档案、正常本席绑定的完整Web流程，复用当前自动路径证据，不继续堆同形假握手。设备级连接/私测、档案完整向导、真实模型、多手和双好友仍未在此实机证据中闭合；默认driver关闭，tool_isolation仍not_verified。本轮按Dual/Trellis保留授权、测试环境、合成模型与真人验收的不同边界，不commit/push、不归档任务。
