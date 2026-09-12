# 新游戏任务命名持久化候选：实机未通过

## 结论与停止点

本轮未修复空游戏任务的恢复。实际安装版中，`thread/start`及固定`thread/name/set`均成功，零模型turn关闭后，回执指向的rollout仍不存在；第二实例恢复原ID被`thread/resume`以`-32600 / rollout_not_found`拒收。不能将277项本地测试或命名ACK写成持久化成功。

这是前片确证的同一空任务生命周期问题的一次修补复验失败，不是新的路径拼写故障。按Dual有界修补合同，当前停止相关产品修补、后继实机及依赖它的完整Web推进；仅完成证据收尾。下一轮同范围生命周期修补与零费用复验须用户明确批准，技术方案仍由Primary选择。既有长期阶段授权未整体失效，停止不是模型费用或工具权限拒绝。

候选代码保留为未验收实现，没有回滚或开启默认driver。旧任务及创建/清理未知记录不得删除、自动换号或补写历史；不得通过隐式模型预热凑出可恢复结果。F4、完整Web与MVP均未通过。

## 实现、检查及失败过程

实施前范围与判据在QA目录`plan.md`固定：新任务零轮关闭后恢复同ID，零模型、零替代创建、旧记录不变且清理肯定。未改变用户配置、认证、模型、推理强度或存储schema。

1. 低层客户端增加仅专用新任务可选的`materialize:true`；driver新建固定采用。合法创建回执后先登记安全监控，再给本次新ID发送固定名称`TokenGold 游戏助手`，精确空对象ACK及健康检查后才返回；driver随后写入owned。旧任务只resume，临时私测和任意命名参数不接受该选项。
2. 故障围栏覆盖命名拒绝、坏ACK、取消、同批工具事件及跨实例未知创建；都不能报告ready或自动另建。新假宿主测试主动模拟“命名使记录持久”的条件，这只是接线测试前提，不是安装版事实。
3. 首次回归5项中1通过、4失败；实施后77项、扩展后14项通过。两次变异命令规格分别误写`test_files`和数组`test`，均exit2、未执行变异；修正为字符串`test`后实际6/6检出还原。这是Primary编写调用规格的错误，不是产品失败，原件均保留。
4. 首次相邻277项有3项失败：一个旧配置期望漏掉早已存在的`features.goals:false`；另一个独立假RPC未回复新增命名请求，导致两项各等25秒失败。只修夹具和旧期望，不改产品时限或goals策略，复验277/277，fail/cancelled/skipped/todo均0。
5. 新入口`empty-thread-diagnostic.cjs --materialized-resume <run_id>`复用正式工厂、driver、客户端、受管传输和原生监督器。被动`cp.spawn`旁观器原样转交，只记录RPC方法/关联错误摘要；不替换宿主回复。严格成功判据要求两次连接成功、对应rollout存在、精确零turn RPC、原记录不变及清理肯定。
6. 独占禁网Sandbox实机exit1：第一次连接及命名成功，关闭后rollout absent；第二次恢复失败。`case_passed=false`，未借用旧诊断的通过标签。没有第三次尝试、完整Web或模型调用。

## 证据身份与清理

QA根：`C:/Users/13015/AppData/Local/Temp/tokengold-thread-materialize-20260912`。

总回执`verification.json`的SHA256为`5cf5a8660d7bb2a36c057e566e533c8c98d12a254f56ca32c448649f178dce3d`，绑定79项当前来源、35项证据、21份保留锁、一个61文件输入清单。结果为`incomplete`，证据完整性为`pass`；唯一执行结果`EC-20260912-thread-materialization`为`blocked / acceptance.fail`，不是通过的产品闭合。文档、语言和Git核验另归同目录`audit.json`，不改变此裁决。

实机run为`99b9ddaa-6ec2-46dc-9099-d6ce74475976`。原件包括`output/result.json`、两份case和receipt、bootstrap、`host-result.json`、`host-run.json`、命令记录及输入清单。创建组最后两项RPC为`thread/start`、`thread/name/set`，错误为空；恢复组只有`thread/resume`，错误67字节，正文不导出，摘要`6accb700f47ea3f84a85357a2f283f6094601a6904f7519aec554e0ea5bad27f`。两组均无`turn/start`、fork或替代创建。

原生回执run分别为`2573ff3f-ed26-4e6f-87fb-ed0a76686a76`、`e2e9f742-e44e-4f6c-85e1-7f1b8ccb0a68`，均经产品回执验证器核验；根退出0、Job空组、两输出EOF/泵/句柄全部肯定。原生cleanup约305.494/291.073ms。首次wrapper close约1087.600ms，第二次0.0073ms为内部失败清理后的缓存返回，不能当真实关闭延迟。

Sandbox明确停止、连接管道EOF、最终VM清单空；状态锁和监听关闭，输入/合成来源/父环境不变，MCP日志空。21份历史锁不表示21个进程活跃。仅精确61项独立输入，未映射完整仓库、node_modules或用户资料；复用已核验二进制/监督器，不重编译、不安装。旧失败、锁、用户文件均未删除。

## 成本与证据边界

本轮1个Sandbox、实际Codex2次、模型请求0、真实模型调用及费用0。使用Node24.13.1；未重跑全库、Node22、浏览器、真实模型或双好友，也未复跑旧工具拒绝矩阵。

| 已记录流程 | 墙钟毫秒 |
|---|---:|
| 初始红测 | 505.4314 |
| 77项聚焦检查 | 2614.3333 |
| 14项扩展检查 | 802.0271 |
| 两次无效变异规格调用 | 161.6831 |
| 实际6条变异 | 4845.1419 |
| 相邻检查首次3项失败 | 56236.1328 |
| 修夹具后277项通过 | 6320.2653 |
| 输入打包 | 3105.0664 |
| Sandbox流程 | 34269.6376 |
| 合计（10个流程） | 108859.7189 |

约108.860秒只对应这些记录流程，不含全部研究、实现、审计和用户等待；完整成本unknown。77/14/277和早期失败集合不可相加宣传通过总数；当前相邻成绩是277项，实际变异是6条。

## 官方源码限定与判断纠正

固定提交`c62d191c4c8c0cab7045fca6efc399197334bb6c`的[命名处理](https://github.com/openai/codex/blob/c62d191c4c8c0cab7045fca6efc399197334bb6c/codex-rs/app-server/src/request_processors/thread_processor.rs)调用元数据更新；[存储实现](https://github.com/openai/codex/blob/c62d191c4c8c0cab7045fca6efc399197334bb6c/codex-rs/thread-store/src/local/update_thread_metadata.rs)按历史模式分支。paginated分支更新SQLite和名称索引后返回，非paginated兼容分支才可能执行`persist_thread`。本地源码副本及URL/哈希见`upstream.json`。

因此先前“命名流程会请求持久化”的简略描述不充分：它不是所有模式的保证。本次未保留`historyMode`，安装二进制与该源码提交对应也unknown，不能直接断言本机失败是paginated导致，更不能据此认定宿主bug。曾猜测的旧源码路径404只说明路径错误，不证明能力不存在。没有执行远程代码，也没有据源码另试其他RPC。

## 限定正式自审与后继

裁决为`REQUEST_CHANGES`，对象是“空任务零轮恢复修复”。这是实现后独立检查步骤，但仍为`ai_generated / same_session_self`：当前Primary直接检查产品新建/恢复接线、假宿主测试、严格实机判据和已落盘结果，不是独立外审或用户验收。运行载体为Codex Desktop；本步骤没有重新验证provider/model身份，不声称不同模型独立性。

正确性：正常候选在实机失败，阻止其成为已交付结论。回归/缺测：夹具绿只覆盖条件化协议和失败围栏，安装版恢复由直接反证裁决。范围/风险：无新UI、持久数据迁移、付费调用或默认启用；新增命名依赖仍是不应推广的未验收候选。战略：解决重连前置是当前Web闭环的必要工作，但不证明整个平台架构失败，也不应继续堆同形命名尝试。

反事实：只有当前实现、相同隔离条件下新任务零turn关闭后恢复原ID的直接通过证据，连同零模型、零替代创建和肯定清理，才足以改变本次裁决。ACK、源码推测或新增假测试不够。未核验当前宿主历史模式、旧丢失记录的恢复策略、完整Web和真实模型；上述277/6、失败和清理结论来自原件，不只依赖Primary口述。直接实机反证已足以否决候选，故本次`self_review_sufficient`用于失败收尾，不调用外部模型重复否定或伪称独立认可。

下一步建议先明确宿主历史模式与无模型持久化边界，再选择生命周期方案；不要求用户挑技术RPC。恢复修补需要一次明确的同范围批准，不借普通“继续”重置同根因失败预算。Dual/Trellis在此促使保留失败、来源限定和停止状态；具体候选及不完整推断由Primary负责。保持`manual_closeout`，不commit/push、不archive/journal；默认driver关闭、`tool_isolation:not_verified`，已消费付费窗口不重开。
