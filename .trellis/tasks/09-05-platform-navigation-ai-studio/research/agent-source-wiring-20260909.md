# Agent 显式驱动来源接线

## 本片结果与范围

Agent的显式工厂已固定使用当前来源候选，经过真实driver和App Server客户端的假JSONL接合测试；不是绕过产品工厂直接给测试客户端塞参数。覆盖新建、恢复、临时私测及连续评估的来源复查，默认Agent仍不启用。只改`src/run-agent.cjs`与`src/host/codex-game-driver.cjs`两个产品文件，没有改上片实机客户端、原生监督器、权威、网页或用户配置。

同时修复任务归属忽略来源策略的问题：相同路径但新旧策略不同必须在启动前拒收，不能默默复用另一策略下的历史；未知策略在构造拒绝。低层无策略路径保留原哈希。没有自动迁移、清空旧记录或删除任务；升级可能遇到`driver_task_binding_mismatch`，迁移体验仍未交付。

原件目录：`C:/Users/13015/AppData/Local/Temp/tokengold-agent-source-wiring-20260909/`（QA）。每个检查的JSON记录命令、Node版本、退出、耗时与前后来源身份，log保留实际输出；收尾`verification.json`绑定结果、旧锁与当前源码，`language.json`和`audit.json`绑定最终文档字节。原件为临时本地文件，未提交，不能以本报告代替原始输出。

## 实际过程与已知失败

1. 读取当前任务/规范与正式工厂、driver、客户端和测试监督器。确认工厂没有传来源策略，driver绑定只含三个路径；监督器的`isolation`是20秒总寿命而非持续进程能力。
2. 先加无真实宿主的红测：3项中1通过2失败，直接证实跨策略历史混用和未知策略未在driver构造拒收。
3. 修改工厂固定候选，增加仅可信本机代码可注入的clientFactory接缝；构造时捕获路径和依赖，网页/环境文本不能选择工厂或降低策略。修改driver校验与绑定，沿用原稳定错误码和未知围栏。
4. 从产品工厂接真实driver/客户端的10项新测试：有源配置、字面MCP名称、Skill路径、三类任务准备、连续回合、私测无牌局上下文、去敏、来源拒收/变化、默认零启动、未知清理及跨实例身份。首轮相邻40项中39通过、1失败：故障夹具虽把kill改成无ACK，仍在stdin EOF自动发close；产品正确返回清理已确认，而夹具预期未知。只关闭该夹具的EOF自动成功，再同集40/40通过。原exit1保留，不声称产品清理逻辑因此修复。
5. 补上工厂依赖冻结的反例后，最终相邻12个文件339/339通过；随后运行五条撤销变异，全部KILLED，前后源码相同。检查JSONL内容和副作用数，而非只看成功标签。

| 检查 | 实际结果 | 进程墙钟 |
| --- | --- | --- |
| 红测 | 1通过、2失败 | 0.276秒 |
| 首轮定向 | 39通过、1夹具失败 | 1.147秒 |
| 夹具修补复验 | 40通过 | 1.142秒 |
| 最终相邻12文件 | 339通过，失败/取消/跳过均0 | 18.692秒 |
| 五条变异 | 全部捕获、存活/未评估0 | 3.142秒 |

以上独立检查进程共24.399秒，包含变异子检查，不能再加一次其内部耗时；测试集合有重叠，不能相加为总覆盖数。阅读/开发/工具交互总时长unknown。真实Codex、Sandbox、付费模型及费用均0，未跑全库、Node22或浏览器，没有lint/typecheck脚本。语法与diff检查通过；无commit/push、archive或journal。

## 正式自审与未闭合边界

本片Trellis检查兼正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`。载体Codex Desktop，provider/model仍unknown/unverified，没有独立外部审查。审查直接看本片产品前后diff、调用方、协议实际请求、原始TAP与变异结果；不是只采纳作者的通过自述。明确红测和接缝反例已经提供当前小切片的反证，不另购同题模型审查。

- **成立的事实**：来源策略实际从Agent工厂传到客户端；实际发送插件启动覆盖，所有任务准备和每轮生成前查询/限制来源。拒收不撤限制重试，私测正文不含本席上下文，清理未知进入原持久围栏。
- **保守代价**：来源检查发生在driver写入creating之后。当前接口不能向driver提供可靠的“创建请求尚未发送”回执，因此即便测试中可见零thread/start，产品仍不自动清掉预留。避免重复任务优先，普通用户恢复路径需后续实现。
- **未交付**：长期原生进程管理。已验证监督器为合成测试设计，20秒寿命小于产品60秒准备加25秒响应的组合且不能承载持续空闲；不把它复制进产品或悄悄放宽原测试期限。下一步应为持续连接明确生命周期与部署接合，分别验证空闲、多轮、取消、EOF和未知清理，仍只控制自有进程。
- **旧证据**：客户端SHA256仍为`2bf659732156c08cd35d34c40c99a404250c234e528c8270d78e7e12d4d78559`。上片固定合成安装版证据只证明该客户端的来源场景；没有把它补签为本片Agent实机或持久恢复通过。七份旧锁、失败原件继续保留。
- **仍不成立**：完整工具/文件/网络隔离、默认产品就绪、真实AI牌局气泡与好友验收；tool_isolation保持not_verified。本片没有玩家必须安装Sandbox、第二游戏、社区执行模块或大厅的新要求。

反事实：撤掉工厂候选、绑定策略、策略校验、绑定比较或冻结依赖，现有断言均失败；若实际宿主不按来源覆盖运行或长期清理不肯定，也会否定后续产品就绪，但本片没有把那些未知项写成已通过。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-AGENT-SOURCE-WIRING-20260909
  detail_level: evidence_slice
  scope:
    scope_id: Agent显式工厂的来源策略接线与任务身份
    exact_outcome: 工厂固定传策略，真实客户端执行来源准备和复查，策略不匹配不启动宿主。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity: {kind: exact_evidence_refs, scope: 本片两产品文件和接合测试, identity: 本文QA的verification.json, status: current}
    verification_identities:
      - {evidence_pointer: '本文QA的adjacent.json', identity: 'sha256:efc902d6786d083c01c0ed6325aadffebd05039ab151e617cfb93fad43dd3135', status: current}
      - {evidence_pointer: '本文QA的mutations.json', identity: 'sha256:98b3f749d2e6f381c76a3965c4e341e23818d25a3e908afb383ac4288521133d', status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: wiring, claim_or_predicate: 显式工厂实际固定传策略并贯穿三种准备和逐轮检查, required: yes, real_condition: 产品工厂到真实driver和客户端的假JSONL接合}
      - {obligation_id: identity, claim_or_predicate: 策略不同启动前拒收且不改原记录，相同策略恢复原任务, required: yes, real_condition: 独立driver实例与同步复制存储，真实绑定计算}
      - {obligation_id: failure, claim_or_predicate: 来源变化不发模型，清理未知阻止新实例启动, required: yes, real_condition: 假JSONL来源反转与无close事件的故障传输}
    selected_surfaces: [integration, static]
    observations:
      - {obligation_id: wiring, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的adjacent.log中Agent工厂接合用例', result: pass}
      - {obligation_id: identity, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的adjacent.log中策略升级和跨实例恢复用例', result: pass}
      - {obligation_id: failure, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的adjacent.log中来源拒收及未知清理用例', result: pass, caveat: 首轮故障夹具仍自动关闭，修补其注入后复验，不改变产品判据}
    skipped:
      - {check: 长期监督与真实Agent模型路径, reason: 20秒测试监督器未接产品，本片仅来源接线}
      - {check: 全库、Node22与浏览器, reason: 本片未改变UI或底层客户端，定向及相邻集验证修改边界}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits: [不关闭完整工具隔离或MVP，不证明真实AI和好友验收。]
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
