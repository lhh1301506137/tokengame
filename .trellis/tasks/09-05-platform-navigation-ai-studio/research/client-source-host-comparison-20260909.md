# 当前客户端的合成宿主来源对照

## 结果与停止位置

实机对照未通过，不能放行默认driver、真实AI气泡或好友验收。已修复客户端把合法缺省字段误判为坏数据的问题；一次同范围复验越过该检查后，在尚未覆盖的远程插件特性处按设计拒收。本轮没有第三次实机尝试，没有删除保护条件或把失败改成通过。

当前客户端SHA256：`89ba348f988c5fea83070a33c79014f7d6ba6a6a8e24900c834588f8831a381f`。最终Node24.13.1定向83/83、相邻14文件377/377通过；本轮六套变异合计32条全部捕获、0存活、0未评估，集合有重叠。未重跑全库、Node22或浏览器。

本轮使用2个独立Windows Sandbox、4次实际Codex进程，仅控制组各发1次回环假模型请求；付费模型调用和费用均0。两个沙盒及其连接管道均确认停止，四次客户端关闭均小于原2秒上限。六份旧/新锁原样保留，无commit/push。

原始证据目录：

- 首次及离线验证（下称QA）：`C:/Users/13015/AppData/Local/Temp/tokengold-client-policy-live-20260909/`。
- 唯一修补复验：`C:/Users/13015/AppData/Local/Temp/tokengold-client-policy-recheck-20260909/`。

QA的`verification.json`绑定两次运行、36份限定源码/规范/测试、原始日志、输入包与六份锁；SHA256为`0f4dd414b81d434284c72c3978e3442266fa81fdc261541af8d297c41e78de50`。不是整个脏工作树的归档。临时证据尚未提交，应按指针读取，不把历史文中存在但未实跑的描述当本轮事实。

## 实际实现与验证顺序

1. 消费DEC-20260908-005/006/007阶段授权及本轮“批准”。保持假认证、断网客体、原握手/请求/回合/清理时限，不读取真实账号材料、不改全局配置。
2. 原`per_source`脚本是在发送层硬编码合成名称，不能证明产品来源发现有效。因此新增`client_policy`测试分支，构造实际客户端时启用`sourcePolicy:"disable_local_candidate"`；受限组发送层不再写入Skill/MCP覆盖，改由产品客户端发现绝对路径及字面MCP名称后生成。控制组只开启原两个orchestrator开关；两组使用同一句点名技能输入。
3. 先写规范与正反断言，运行相关148/148及新旧运行器13条变异，再打包精确13个输入文件。三个程序按哈希硬链接复用，不复制完整工程或真实用户目录。宿主内来源读取的应答形状单列；完整合成stdout已由既有监督器保存在运行结果中，后续定位复用它，不为取字段重开宿主。
4. 首次实机：控制组通过；受限组只完成握手和`config/read`，返回`app_server_source_snapshot_invalid`，未读取技能、未创建任务、未调用模型。清理肯定，保留原exit1与锁。
5. 从原应答核对官方序列化合同，先新增4条失败回归，再修补缺省layers/null skills，定向83/83及相邻377/377通过；兼容变异4条、原候选8条、来源检查7条重新执行并还原。没有把坏数组、标量或嵌套null归空。
6. 新精确包仅承载已验证修订，不覆盖首次包或结果；一次修补复验再次控制组通过，受限组在`config/read`后的策略检查返回`app_server_source_policy_unsupported`。同样未创建任务/调用模型，清理肯定。本轮到此停止实机，继续只读分析原应答。

新增入口为客体`--run-client-policy`及控制器`-ClientPolicy`；非sandbox/非法参数仍零启动。成功判据另要求两轮完整来源重读、实际路径选择器及字面MCP覆盖、合成MCP零启动，不用请求ACK、空工具数组或正常清理替代这些要求。首次没有走到限制应用，复验也没有，故不能声称当前客户端的限制已被安装版执行。

## 两个检查层的具体证据

### 已修补：序列化兼容

两次原始应答均省略`layers`、返回`config.skills:null`。固定OpenAI提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`的[ConfigReadResponse](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/src/protocol/v2/config.rs#L398)对layers使用Option及skip_serializing_if；[ConfigToml](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/config/src/config_toml.rs#L453)的skills是Option。生成的[TypeScript](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/schema/typescript/v2/ConfigReadResponse.ts)却只写必填且可null，单靠它构造假应答漏掉了实机表示。

修补仅接受layers缺省/null，以及顶层skills缺省/null。配置层数组/对象/标量，skills的false/0/空字符串/数组、`skills.config:null`等仍拒收；所有准备和模型前仍发现并禁用来源。SkillMetadata.pluginId没有放宽。复验错误变化证明越过了原layers拒收；null skills的准备与模型路径由离线直接断言证明，复验先遇到远程插件，不能据此说该后续路径已在实机走通。

### 未解决：宿主默认的远程插件特性

只读解析两次`transport.stdout`中匹配请求ID的真实config/read应答，均得到：plugins为空表，apps/hooks为null，检查名单中仅`features.remote_plugin`为true。合成config.toml没有声明这个开关；固定源码的[特性注册](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/features/src/lib.rs#L1402)将其标为Stable且默认true。安装版二进制是否逐字节来自该源码提交仍unknown，源码说明与实测配置分别成立。

`localSourceConfigSnapshot()`明确拒收开启的remote_plugin，因此新拒绝并非坏协议或模型迟到。也不能据此说远程插件已运行/泄漏数据：受限组没有thread/start、模型请求、MCP初始化、列目录或调用，boundary_error为null。当前只证明候选与实际默认能力不相容；把目录为空当“远程插件已隔离”或直接删掉检查都不成立。

下一步由Primary先审查可信游戏任务能否可靠关闭该来源及它的实际加载阶段，或明确限定合成夹具的覆盖范围；不能仅改夹具默认值就外推为用户默认配置安全。现有客户端字段兼容回归不等于这一来源问题已修复。该实机对照仍失败，本轮一次修补复验不改名重置；相关实机暂停，安全只读/离线研究不需要重复普通测试批准。

## 实测分项与成本

| 实际场景 | 客体结果 | 客户端关闭 | 请求与来源 |
| --- | --- | --- | --- |
| 首次控制组 | 通过 | 941.5937毫秒 | 假模型1次，Skill正文/目录与MCP可见，5项工具 |
| 首次受限组 | snapshot_invalid | 923.9575毫秒 | 模型0、MCP启动/目录/调用0，仅到config/read |
| 修补复验控制组 | 通过 | 779.9101毫秒 | 假模型1次，Skill正文/目录与MCP可见，5项工具 |
| 修补复验受限组 | policy_unsupported | 680.3348毫秒 | 模型0、MCP启动/目录/调用0，仅到config/read |

首次run_id为`0ca77e8a-38d1-4d9a-8ad6-f1d60b30b1e5`，客户端为`e9ccadc5494cbbb025371d328f046a95626dcfe2e379858784521ffad76bb3e5`；复验为`ce4f632a-7516-48a1-ba04-8393d8ebb4f8`及本文当前客户端哈希。两个外层原退出码均1，控制器自身error为null、guest_passed为false；客体停止和connect管道EOF均true，最终沙盒清单为空。安装版Codex仍0.153.4，二进制SHA256为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`。

| 本轮离线流程 | 结果 | 进程墙钟 |
| --- | --- | --- |
| 运行器相关与最终相关两次 | 各148/148 | 2.8804秒、2.7704秒 |
| 运行器新分支/旧逐来源/沙盒入口变异 | 5、5、3条全捕获 | 11.6648秒、11.1817秒、7.5129秒 |
| 故意红测与修补后定向 | 79通过4失败；83/83 | 0.6110秒、0.6122秒 |
| 兼容/原候选/来源检查变异 | 4、8、7条全捕获 | 3.9360秒、14.4799秒、13.9264秒 |
| 修补后相邻14文件 | 377/377 | 17.3254秒 |

以上离线进程墙钟合计86.901秒；两次实机控制器墙钟60.2965与40.8652秒，合计101.162秒，含启动、等待和停止。客体用例合计20.466秒已包含在外层时间内，不能再累加。变异流程包含其基线与子进程；不同测试集重叠，不将测试数简单相加。阅读、开发、工具交互总耗时unknown。最终377项TAP为17173.8734毫秒；模型费用0，不以未知真实调用成本冒充零。

汇总脚本首次把同一Windows路径的两种斜杠表示当成两份锁，断言7!=6退出1；按绝对规范路径去重、重复条目仍核对同一哈希后修正，只重跑离线汇总。它不是产品或宿主重试，也没有修改原运行、放宽清理或减少实际锁数量。一次apply_patch因上下文不匹配未写入文件，重取上下文后成功；均不隐藏为首次全绿。

旧21条工具防护变异本片未重跑，其旧通过只保留旧修订意义；相邻集实际重跑工具防护测试。未跑全库/Node22/浏览器，因为没有UI、扑克规则、默认入口变更；本轮也不恢复付费诊断。无独立lint/type-check命令，语法、JSON及diff结果见QA的audit.json，不虚报全库通过。

## 限定自审与授权归属

Trellis检查兼正式同会话自审：`REQUEST_CHANGES / ai_generated / same_session_self`，对象是“当前客户端的安装版来源对照能否放行”，不是否定两行兼容修补。直接核对实际客户端、测试构造/发送/判定、两份合成stdout与原始guest/host结果、变异及哈希。没有独立外审或子代理；当前未出现必须让用户改变产品价值的证据。载体为Codex Desktop，当前审查模型/provider身份unknown/unverified，不从品牌推断模型。

质量信号为open：假应答没有覆盖实际序列化与默认特性，离线全绿不足以支撑真实来源能力。已有缺省字段反例提供防回归；剩余默认remote_plugin问题归本片停止点，下一步须有直接配置/加载证据，不继续堆同类假成功。没有证据据此重开多游戏平台L0-L2设计或修改全局Dual。

用户决定是允许这个项目的零费用隔离阶段；Dual负责有界修补、保留失败与暂停受影响实机，Trellis要求先规范后验证及如实收尾。选择client_policy分支、读取原stdout而不另开取证实例、以及不为通过而去掉来源拒收，属于Primary工程判断。工具本轮未拒绝这两次运行；两次失败来自产品/测试范围判断，不归因工具权限。manual_closeout保持，无commit、push、archive或journal。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-CLIENT-SOURCE-HOST-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 当前客户端本地来源候选的独立合成宿主对照
    exact_outcome: 实际客户端自行生成限制，启用组可见来源、受限组不加载，并在原期限内清理。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 本文QA的36份限定源码及两次精确输入包
      identity: 本文QA的verification.json#/source_files和runs
      status: current
    verification_identities:
      - evidence_pointer: C:/Users/13015/AppData/Local/Temp/tokengold-client-policy-live-20260909/verification.json
        identity: sha256:0f4dd414b81d434284c72c3978e3442266fa81fdc261541af8d297c41e78de50
        status: current
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: isolation, claim_or_predicate: 控制组有源且正常回复，当前客户端受限组自行生成并实际应用限制, required: yes, real_condition: 断网Windows Sandbox内实际Codex与回环假模型}
      - {obligation_id: cleanup, claim_or_predicate: 原2秒内整组与管道清理，客体停止和控制器EOF分别确认, required: yes, real_condition: 自有监督器回执与沙盒CLI}
      - {obligation_id: regression, claim_or_predicate: 有据兼容合法字段且不放过坏字段，不从失败恢复为假成功, required: yes, real_condition: 实际客户端接假JSONL及变异}
    observations:
      - {obligation_id: isolation, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-client-policy-recheck-20260909/output/result.json', result: fail, caveat: 受限组在远程插件特性拒收处停止，限制未应用}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 本文QA的verification.json#/runs, result: pass, caveat: 仅这四次宿主和两次沙盒，不补签历史失败}
      - {obligation_id: regression, evidence_type: executed, correspondence: direct, evidence_pointer: 本文QA的compatibility-adjacent.log及各变异日志, result: pass, caveat: 离线不能替代未通过的实机对照}
    skipped:
      - {check: 后续实机重试及默认driver, reason: 本轮一次修补复验后对照仍未通过，默认来源安全处理未确定}
      - {check: 真实模型和好友验收, reason: 本片为零费用合成验证，执行隔离和公开气泡未完成}
      - {check: 全库与Node22及浏览器, reason: 无UI或默认入口变更，实际运行受影响及相邻测试}
    result: fail
  semantic_delta: l3_l4_within_scope
  state: blocked
  claim_limits: [字段兼容已修但来源对照未通过, 不证明完整执行或读取前隔离, 不放行默认driver和付费模型, 非用户验收]
  next_owner: 当前Primary只读审查宿主默认远程插件的安全处理与当前来源覆盖边界
```

中文治理检查及最终身份复核的实际输出归QA的`language.json`与`audit.json`；本记录保持失败，不关闭重要L2或MVP。
