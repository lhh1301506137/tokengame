# 单次零任务宿主启停诊断

## 结论与边界

DEC-20260908-003已获用户“批准”，按原5秒握手、2秒关闭预算执行一次。Codex 0.153.4在新合成环境完成initialize/initialized并关闭，原始exit0。没有thread/start、resume、turn/start或其他任务请求，没有真实模型调用；没有修改用户模型、认证或宿主配置。只创建一个自有进程，不重试。

这证明当前d66907客户端在本次合成环境的基础启停正常。它不复现、更不修复DEC002执行回合后的清理超时；两个场景的任务活动及客户端字节不同，旧根因仍unknown。默认driver保持关闭，工具执行隔离、当前Agent真实牌局气泡与双真人验收均未放行。

## 实际过程与时序

脚本先检查冻结哈希，独占创建reservation，然后构造独立HOME/CODEX_HOME等目录与虚构凭据。只将必要OS变量传给子进程，指定strict-config和合成回环provider；父环境哈希前后相同。真实凭据没有传入，但没有做全系统文件/网络审计，不能声称OS级隔离已证。回环陷阱收到请求时只会返回固定400，本次请求数为0。

开始UTC为2026-09-07T18:37:32.730Z（本地9月8日）。脚本内总690.423ms；工具墙钟1.3115315秒含Node启动/输出等开销，不是模型延迟。

| 观测项 | 实际结果 |
| --- | --- |
| initialize/initialized | 依次各1条，越界阻拦0次 |
| 握手完成 | 脚本起点后623.038ms |
| close开始 / 返回 | 623.090 / 689.680ms，差66.590ms |
| SIGTERM请求 | 623.395ms，返回true，没有SIGKILL |
| PID | 36544 |
| stdin close | 625.026ms |
| stdout end / close | 683.188 / 683.639ms |
| stderr end / close | 683.391 / 683.618ms，正文0字节 |
| child exit / close | 689.034 / 689.077ms |
| 原始cleanup_ok | true；不依赖后查或迟到事件翻转 |

事件时间从观测器构造起点算，方法计时从脚本起点算，二者有微小初始化偏移，不把两种计时当同一高精度时钟。进程close不等于任意后代树审计或所有临时文件已清。

## 资源收尾

回环端点正常关闭。随后只读检查未见PID36544；新建目录为`C:/Users/13015/AppData/Local/Temp/tokengold-startup-fixture-NUtI7z`，含虚构配置及宿主自动生成缓存。精确路径删除命令在执行前被工具策略拒绝，因此其中的二次保护检查和删除也未执行。没有改用其他工具或语言绕过。

UTC18:39:06.1899875Z的另一次只读检查确认目录仍在、PID不存在。目录保留不是用户撤回授权，也不是Dual要求再申请；原始fixture_removed=false保持。历史`tokengold-isolation-fixture-gkK2bz`未动。没有删除任何材料，没有结束其他任务或进程。

## 可核对来源与验证范围

同名.json的raw_capture直接来自外部原始结果，附只读收尾；不是重写旧失败报告。外部证据目录为`C:/Users/13015/AppData/Local/Temp/tokengold-tool-isolation-20260907/`。

| 文件/输入 | SHA256 |
| --- | --- |
| startup-only-once.cjs | 02f7aad0c23c86b87929ab5e82bed738a4f7d97caf5fc03dfe3974519f7922e0 |
| startup-only-once.json | 8e5b21f92f5eb4d13a8d3470aac7c3d2010193e7141e9b5b0284d74a421414d2 |
| startup-only-once.reservation.json | 6f602a6e9706e0d4ba9983f856b9c219554f27adfdc49458df1e5e3c9a0ceea7 |
| Codex二进制 | e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75 |
| 产品客户端 | d66907d2ad58c6d1e0feaa9b4bc5119ab3c6f7e0c2df3daada78b0d793d6133d |
| 子进程观测器 | 203b8c738b333faec481da6106e4af28434a748aadcb7c6c7501b646f163cb72 |

脚本语法检查和18条离线边界/结果断言先通过；这些不是18次宿主调用。随后仅执行一次startup-only-once，源代码和原始回执不再改写。外部脚本不随仓库发布，不能把上述指针说成干净克隆即可重放。

本片没有产品代码修改。前片Node24全库2082/2082（wall110391.7711ms）按源哈希复用，不新计测试次数；未重跑浏览器、Node22、CI、变异或真实AI。语义文档收尾的实际字节检查回执为同一外部目录startup-only-language.json及startup-only-language-consumption.json，以真实运行结果为准。

## 限定自审与下一步

主线程same_session_self复核：运行前白名单阻止任务/回合请求；一次reservation禁止重放；冻结产品输入；结果谓词同时要求握手、两条RPC、肯定close与无回环模型请求；目录清理独立记录。没有子代理或独立模型审查，提供商/模型身份不作为结果依据。该单次诊断APPROVE_WITH_NOTES，不是主链完成。

下一项有价值的动态诊断是区分任务建立/回合活动后的退出链路，而不是继续重复只握手样本。DEC003仅覆盖本次两条握手，已经消费；新任务或合成回合需要新的具体范围，不能套用本次批准。普通同路线本地开发/测试仍按DEC002长期授权。真实模型预算不续额，不commit/push、不作最终用户验收。
