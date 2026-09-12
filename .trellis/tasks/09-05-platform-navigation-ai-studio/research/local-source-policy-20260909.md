# 显式本地来源限制：客户端准备与回合前复查

## 本片结果

已把可信来源选择器、固定限制构造、新建/恢复/临时任务准备以及回合前复查接入实际App Server客户端。只有可信构造选项`sourcePolicy:"disable_local_candidate"`显式开启；未传仍保留原请求，Agent、CLI和Web没有新增开关，默认driver继续关闭。

本片证明的是实际客户端对假JSONL宿主的请求与拒收，不是已安装Codex执行了限制，更不是完整扩展/文件沙箱或真实AI气泡通过。真实driver代码接假客户端的私测路径通过，`tool_isolation`仍为`not_verified`。尚未到好友验收。

当前Node24.13.1定向91/91、相邻14文件364/364通过，8条新候选变异、7条来源检查变异、21条既有工具防护变异均捕获并核验还原。首轮85通过、2失败保留。实际Codex、Sandbox、付费模型及模型费用均0，没有commit/push。

原件目录（下文QA）：`C:/Users/13015/AppData/Local/Temp/tokengold-source-policy-20260909/`。`verification.json`的SHA256为`b717cc78d5731def4806f2eed5bda442d09c89df92c389eee014cc8bf2f1eee1`；当前客户端为`e9ccadc5494cbbb025371d328f046a95626dcfe2e379858784521ffad76bb3e5`。汇总绑定32份限定源码/规范/测试、13份原日志及检查回执、四份保留锁；不是整个脏工作树的可重建归档，亦未提交。

## 实现及源码依据

先在`.trellis/spec/frontend/harness-driver.md`写明七项候选合同，再实现和验证。沿已有`config/read → skills/list(forceReload:true) → config/read`接缝，固定构造时游戏cwd；并未将去路径的公共显示清单反过来当执行选择器。

- 固定OpenAI源码提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`的[配置schema](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/config.schema.json)给出Skill配置和插件/Hook字段；[技能来源枚举](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/schema/typescript/v2/SkillScope.ts)为user/repo/system/admin。本候选保守只接受这些来源；name/path选择器恰有一个是客户端的保守约束，不冒称schema规定互斥。
- [覆盖器源码](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/config/src/overrides.rs)按点号拆分顶层键，因此不能把MCP名称拼入点路径、再指望引号处理转义。实现使用固定`mcp_servers`键和嵌套字面名称；点号、引号、中文、`__proto__`与`constructor`都有实际请求断言。
- 保留原六项工具限制；另关闭自动Skill说明和bundled来源，将发现的每个绝对技能路径分别禁用；已有合法name/path规则保留为禁用，不因覆盖数组丢失未发现的规则。MCP只向宿主发送名称及`enabled:false`，不复制原命令、参数、环境或凭据。
- 新建、临时、恢复、回合及退订在候选模式互斥。只有成功准备且来源通知代次仍一致才登记任务内存回执；每轮先重读来源，比对内部摘要和通知代次。未准备、来源变化或未知/未覆盖来源不发模型请求；在途收到技能变化不交付成功输出。
- 有效恢复或退订开始即撤销旧准备回执，失败不复活它。来源读取包含在原模型总时限内，整体已到期返回turn_timeout；查询自身较短预算耗尽仍是request_timeout。取消/关闭采用原围栏，不为了通过而增大25秒上限，不对未发送模型的情况伪发interrupt。

原始配置、来源路径和版本只经过客户端私有内存；用于限制的技能路径发回同一宿主，不进入driver/模型提示或公开结果。任务准备后只保留内部摘要和代次，不持久化原来源。对外`inspectExtensionSources()`仍只返回原v1最小元数据、`complete:false / isolation_verified:false`。名称本身仍可能是用户自定义文字，这不是通用秘密扫描器。

已配置插件（即使显式关闭）、插件所属技能、非空apps/hooks、相关开启特性以及未知Skill来源/配置均拒收。不存在/空值只能表达已检查字段的状态，不能证明所有扩展不存在。这是当前本地来源候选的限制，不是永久禁止未来用户显式授权的Skill/MCP生态。

两次读取、摘要和通知不是原子冻结：未通知的变化最多在下次复查发现；客户端启动/技能发现可能发生在任务级覆盖前。它不防止宿主读取文件，不清空恢复任务的既有历史，也没有证明所有应用/插件被枚举。宿主ACK不能替代加载、调度拒绝、无副作用或整组清理证据。

## 首轮问题、修补与实际成本

首轮两项失败均保留在`targeted-first.log`，不是坏工具输出：

1. 来源检查耗尽整体模型预算时，捕获逻辑仍返回request_timeout。修补为识别整体单调截止，并增加较短查询超时不误归类、墙钟未推进但终态超过整体截止的反例。
2. driver私测默认传入25秒，而假客户端夹具上限只有200毫秒，参数被拒绝后包装为driver_host_failed。只把该联测夹具上限与实际driver合同对齐，没有放宽产品限制或重试真实模型。

实施复核还发现恢复/退订失败会留下旧准备记录，已同步撤销并增加两条失败后零模型请求回归；变异删除恢复失效处理时被直接断言捕获。首轮失败前未另存源码哈希，故其精确文件身份未捕获；不把原红结果重标为当前绿修订。

| 实际运行 | 结果 | 进程墙钟 |
| --- | --- | --- |
| 首轮定向 | 85通过、2失败 | 685.8319毫秒 |
| 修补及补充反例后的定向 | 91/91 | 735.449毫秒 |
| 新候选变异 | 8捕获、0存活、0未评估 | 3329.0438毫秒 |
| 原来源检查变异 | 7捕获、0存活、0未评估 | 2833.9917毫秒 |
| 原工具防护变异 | 21捕获、0存活、0未评估 | 18401.0301毫秒 |
| 相邻14文件回归 | 364/364 | 14923.807毫秒 |

六个测试流程合计约40.909秒，变异流程已含其基线和子进程，不重复累加；测试集合重叠，不把91与364相加当不同测试数。最终定向与相邻集的fail/cancelled/skipped/todo均0，TAP分别613.9244、14817.4843毫秒；阅读、开发和工具交互的总耗时unknown。

旧工具变异的三个字符串锚点随准备函数迁移，旧来源变异的最终截止锚点改为共享交付检查；两套均实际重跑，不只验证替换命中。日志中的失败对应预期行为断言，不靠ReferenceError、语法错或取消测试冒充捕获。三套前后客户端哈希一致。

五个JS文件语法检查、三份变异JSON解析及`git diff --check`通过。Git仍报告另一旧任务文件的CRLF提示，未修改它或压制警告。仓库没有独立lint/type-check脚本，不虚报。未跑全库、Node22、浏览器、实际Codex、Sandbox或付费模型：本片是显式客户端候选，无UI、扑克规则或默认接入变化；相邻集覆盖客户端、driver、诊断、Agent设备连接、错误合同及合成监督/来源支持。

## 限定自审、授权与恢复位置

实施后的Trellis检查兼独立于实施叙述的正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`。实际检查当前源码/规范、调用者搜索、37项候选用例、最终定向/相邻日志、三套变异的失败原因及还原哈希，确认没有默认启用或公开消费者。载体Codex Desktop，provider/model身份unknown/unverified；不是独立外审、用户验收或完整安全认证。外审未调用，理由`self_review_sufficient`：可逆显式L3接线、已有直接失败反例、不改变重要架构/授权或关闭主链节点。

反事实：若安装版不同意这些字段、恢复时合并行为不符，或实际来源覆盖后仍加载/调用被禁用扩展，本片只能证明请求发出，不能支持启用。若后续接线把该候选当完整来源清单、文件沙箱或用户真实配置安全证明，应拒绝该升级。当前批准只依赖本片直接检查的代码及实际日志；历史沙盒通过、授权和旧测试分别保留原含义。

沿DEC002及005/006/007的同路线本地开发和合成阶段授权推进，普通测试无需重请。Dual/Trellis约束范围、事实归属、验证与中文记录；选择内存准备回执、字面键和保守拒收是Primary工程判断，不是框架强制方案。Adaptive内联，manual_closeout，无新代理/外审/线程或配置改动；四份锁及全部旧失败保留，已消费的5美元窗口不重开。

下一步在已有独立合成环境中，准备绑定**当前客户端候选**的宿主对照，检验动态来源选择器是否真正影响加载和调度，并复用既有整组清理证据链。应先更新固定输入与身份、离线验证运行器，不能重放旧哈希固定包或硬编码上次合成名称冒充产品发现。当前无需重复普通测试批准；真实配置、付费模型、默认driver和好友验收仍不放行。暂不继续扩充同类假宿主矩阵，也不把这次完成当整个MVP完成。

语言检查与最终身份复验归QA的`language.json`与`audit.json`；下列关闭只指本片客户端候选接线，不推进重要L2或真实宿主能力声明。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-LOCAL-SOURCE-POLICY-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 显式本地来源候选的准备与回合前复查
    exact_outcome: 可信客户端构造并发送逐来源限制，绑定准备任务，在变化、取消、截止或准备失效时拒收；默认不启用。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 客户端、关联入口、测试、规范与变异的限定选择
      identity: 本文QA的verification.json#/source_files
      status: current
    verification_identities:
      - evidence_pointer: 本文QA的verification.json
        identity: sha256:b717cc78d5731def4806f2eed5bda442d09c89df92c389eee014cc8bf2f1eee1
        status: current
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: preparation, claim_or_predicate: 三种准备发送一致固定限制，原选择器保留且MCP名称为字面键，公开报告不增加私有字段, required: yes, real_condition: 实际客户端接假JSONL}
      - {obligation_id: fail_closed, claim_or_predicate: 未准备、来源变化和未覆盖来源不发模型，失败不减限制重试或复用旧准备回执, required: yes, real_condition: 合成来源反例及实际请求计数}
      - {obligation_id: lifecycle, claim_or_predicate: 候选操作互斥，取消关闭停止后继，来源与模型共用原总时限, required: yes, real_condition: 假JSONL及确定性单调时钟}
      - {obligation_id: compatibility, claim_or_predicate: 原模式和来源检查保持合同，driver显式私测不提升隔离状态, required: yes, real_condition: 相邻回归及实际driver接假客户端}
    observations:
      - {obligation_id: preparation, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-policy-20260909/targeted-fixed.log', result: pass, caveat: 精确检查线协议，不证明宿主实际应用}
      - {obligation_id: fail_closed, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-policy-20260909/policy-mutations.log', result: pass, caveat: 直接回归及变异锁定对应拒收，非完整来源安全证明}
      - {obligation_id: lifecycle, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-policy-20260909/targeted-fixed.log', result: pass, caveat: 首轮整体截止错误已修补，原失败保留}
      - {obligation_id: compatibility, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-policy-20260909/related.log', result: pass, caveat: 相邻14文件含新候选，模型终态由脚本生成}
    skipped:
      - {check: 安装版宿主、Sandbox、真实模型及好友验收, reason: 本片限离线候选接线，实机须绑定当前源码另验}
      - {check: 全库、Node22与浏览器, reason: 无UI或默认接入变更；采用受影响及相邻回归，历史结果不重标}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: closed
  claim_limits: [仅显式客户端候选, 不证明安装版执行限制或文件沙箱, 不放行默认driver及付费模型, 不关闭重要L2或MVP]
  next_owner: 当前Primary准备绑定新客户端候选的合成宿主对照
```
