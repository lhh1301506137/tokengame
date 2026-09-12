# 插件启动边界与本地来源候选修补

## 当前结果

已完成显式候选的离线修补，不是实机隔离通过。客户端现在于独立进程启动时同时关闭插件父开关和远程插件开关；来源读取必须明确回报两项false，缺省不再当关闭。默认driver、Agent/CLI/Web入口、认证、模型和工作任务均未改变。

本片Node24.13.1定向75/75、相邻12文件363/363通过；新增6条及原来源8条变异全部捕获、源码还原。没有运行实际Codex、Sandbox、浏览器或真实模型，费用0；未commit/push。上片两次实机失败和六份锁保留，不补签、不解除停止。

当前客户端SHA256为`2bf659732156c08cd35d34c40c99a404250c234e528c8270d78e7e12d4d78559`。QA目录为`C:/Users/13015/AppData/Local/Temp/tokengold-plugin-startup-20260909/`；原始日志及每次执行前后身份见`red/targeted/adjacent/mutations/source-mutations`各自的json与log，最终字节核验见`verification.json`、`language.json`与`audit.json`。这些是临时证据，不声称已经进入Git。

## 源码依据与边界

仅使用OpenAI官方文档和固定源码提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`，没有执行下载的代码。文档检索未直接解释插件隔离，因此沿实际源码查调用关系。安装版二进制是否逐字节来自该提交仍unknown。

1. `plugins`和`remote_plugin`均为默认开启的独立特性；不能从原始配置未列出某字段推断有效值为false。[特性定义](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/features/src/lib.rs)
2. 只关远程开关不是全部插件关闭：插件仍开启时，非远程全局目录路径可能启动本地curated市场同步；远程Workspace路径也不能只凭该开关视为关闭。插件父开关关闭时，已查`plugins_for_config`、技能快照、Hook加载及启动任务有早退或外层防护。[插件管理器](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core-plugins/src/manager.rs)、[插件请求处理](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/request_processors/plugins.rs)
3. CLI的全局`-c`按TOML解析，传入App Server配置管理器；处理器构造阶段就触发插件后台准备，而非等到客户端的游戏任务请求。由此推导：需要进程级覆盖，不能只在thread/start补限制。[CLI覆盖](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/utils/cli/src/config_override.rs)、[启动配置](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/lib.rs#L483)、[插件后台启动](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/message_processor.rs#L539)

这条源码链支持当前候选，不证明实际安装版已经遵守，也不证明全部文件、网络、应用或其他来源在读取前隔离。上片原应答只证明remote_plugin=true及客户端拒收，不能说远程插件已经泄漏。社区模块后续仍可按独立权限交付，本片不是永久取消该产品方向。

## 实施与直接验证

先补规范和3项新回归，红测46项中43通过、3失败，保留退出1。修补后：

- 可信构造选项仍只有`sourcePolicy:"disable_local_candidate"`；启动向量固定为`app-server --stdio -c features.plugins=false -c features.remote_plugin=false`。没有开放任意命令或模型设置入口。
- 三种任务准备同时携带两项false；每次来源前后读以及模型前重读均要求明确关闭回执。已配置插件、插件所属技能、apps/hooks和未知来源继续拒收；来源读取共用原时限，没有新宽限或撤限制重试。
- 测试监督适配只接受两种完整向量，再追加固定strict-config；下层继续校验可信冻结配置。受限运行器记录实际送入监督器的参数，判据拒绝缺启动证据的旧结果。没有改变合成配置去预置关闭，也没有重放旧包。
- 定向、变异、相邻回归串行执行，变异结束并还原后才启动后继检查。新6条证明启动覆盖、两项明确回执、任务覆盖、监督参数白名单及实际启动证据不可删除；旧8条确认原技能/MCP/准备记录/时限检查未被新前置拒收遮蔽。

| 流程 | 实际结果 | 进程墙钟 |
| --- | --- | --- |
| 故意红测 | 43通过、3失败 | 0.382秒 |
| 修补后定向 | 75/75 | 2.010秒 |
| 新启动边界变异 | 6/6捕获 | 5.867秒 |
| 相邻12文件 | 363/363 | 15.491秒 |
| 原来源变异 | 8/8捕获 | 4.819秒 |

上述进程墙钟合计约28.569秒，测试集有重叠，变异含自身基线和子进程，不能重复累加测试数量。阅读、源码检索、开发和工具交互总耗时unknown。未跑全库、Node22、浏览器及旧工具防护变异；相邻集实际覆盖客户端、driver、来源检查、工具拒收、监督器、Agent、runner和错误合同。不虚报不存在的lint/type-check。

## 限定自审与下一步

按Trellis完成实现后的独立检查阶段，兼作本片正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`；载体Codex Desktop，实际provider/model身份unknown/unverified，不是外部独立审查。检查范围为上述离线候选及其消费者；实际源码、请求断言、失败反例和变异日志已检查，不能把这份批准用于真实宿主或整个MVP。

反事实：如安装版不承认进程覆盖、仍有插件副作用，或监督器/来源回执不一致，就不能放行当前候选；如false回执缺失被放过、默认启动改变，也应撤销离线批准。没有把作者自述的源码推理代替运行证据。现有直接红测足以反证本片缺口，未额外购买或模拟独立审查。

Dual的有界修补与已有停止约束仍有效；本片只做安全只读/离线工作，不将“继续”当成实机失败次数重置。按已有DEC002及005/006/007继续普通本地工作不需重复申请。本片选择进程覆盖、保留不支持来源拒收及先不实机，属于Primary工程判断；没有工具策略拒绝测试，也不修改系统、账号配置、旧失败或六份锁。

下一项有价值的工作是为当前候选收敛实机恢复判据与精确输入包，随后验证实际启动覆盖和同组来源/清理；不是再堆同类假成功。恢复前必须核对既有停止边界，不能把本片离线通过当自动放行或用换名称重置上片复验。当前安装版来源对照仍失败，真实AI气泡、好友验收及默认driver均未放行。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-PLUGIN-STARTUP-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 本地来源候选的进程级插件抑制与明确回执
    exact_outcome: 可信显式启动覆盖，缺少关闭回执或参数被篡改时拒收，默认路径不变。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 本片客户端与限定消费者、规范、测试
      identity: 本文QA的verification.json及各运行source_before/source_after
      status: current
    verification_identities:
      - {evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-plugin-startup-20260909/verification.json', identity: 逐文件SHA256, status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: startup, claim_or_predicate: 候选固定启动且默认不变, required: yes, real_condition: 实际客户端连接假JSONL并检查spawn与三种准备请求}
      - {obligation_id: acknowledgement, claim_or_predicate: 两项关闭回执不可缺省或反转, required: yes, real_condition: 在准备和模型前两次读取分别注入缺失及反转}
      - {obligation_id: supervisor, claim_or_predicate: 监督参数不能被扩展或省略，证据缺项拒收, required: yes, real_condition: 实际监督适配器接假进程及缺项判据反例}
    observations:
      - {obligation_id: startup, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的targeted.log与mutations.log', result: pass}
      - {obligation_id: acknowledgement, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的red.log、targeted.log与mutations.log', result: pass}
      - {obligation_id: supervisor, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的targeted.log与mutations.log', result: pass}
    skipped:
      - {check: 安装版来源对照, reason: 上片实机停止保留，本片只实现离线候选}
      - {check: 全库、Node22、浏览器, reason: 无Web或扑克变更，本片用相邻12文件覆盖受影响路径}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits:
    - 不证明实机插件、文件或执行隔离，不关闭F4/MVP。
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
