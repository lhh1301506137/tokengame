# 迟到工具事件防护：2026-09-08

## 结果与范围

修复客户端只在模型回合进行中检查工具活动的缺口。现在合法创建/恢复及实际使用过的任务，在本客户端关闭前一直受观察；回合已返回或临时任务退订后收到已知/未知工具item，都会终止自有连接并拒绝后继请求。正常纯文本和未使用任务的事件不误伤。

这只是结果拒收与后继调用阻断，不是执行前沙箱。已经返回或公开的内容不能撤回，工具副作用可能早于通知；创建/恢复回执验证之前的活动、未报告的活动与真实宿主内部执行边界仍未证明。driver下一次操作会收到稳定错误，本片没有新增异步UI故障推送。

本轮按DEC-20260908-002长期同路线开发/非付费本地测试授权执行，Adaptive主线程实现与复核，medium/default_medium、manual_closeout不变。DEC004两次实机窗口没有重开，真实Codex进程/模型调用/费用均0；不改用户认证、模型、权限配置、默认driver、扑克时钟或既有公开输出协议，不commit/push。CodeGraph未建索引，沿用rg_fallback；没有安装或修改框架。

## 实现与反证

- 产品只修改`src/host/codex-app-server-client.cjs`：受保护任务登记独立于在途回合计数。前者防止迟到事件漏检，后者继续决定关闭时能否给予空闲EOF宽限；沿用既有稳定错误与清理围栏。
- 新增10项用例，覆盖await回合返回后的三种通知、首次生成前的创建/恢复/临时任务、退订后残余事件、正常下一轮、未知任务、driver传播和同任务并发关闭。
- TDD先在旧客户端上单跑迟到item/started反例：0/1，实际因未触发终止而失败；不是夹具异常或用注释推断漏洞。原RED日志保留。
- 发现上批EOF重构留下旧清理变异锚点`let cleanupOk = ended;`已不存在。本次把该变异迁到最终清理回执，实际检出未确认清理被报为true的错误；不将上批未运行的整套变异追认为通过。
- 原并发计数变异保留，判据更新为“仍有另一回合时必须立即终止”；新生命周期登记不再依赖计数，不能让旧测试目标被无意架空。

## 验证与成本

原始命令、输入哈希和TAP/变异日志均在`C:/Users/13015/AppData/Local/Temp/tokengold-seat-entry-qa-20260907/`，前缀如下。计时为这次实跑，不包括规则阅读、开发与文档耗时。

| 前缀 | 实际结果 | wall耗时 |
| --- | --- | --- |
| late-tool-red | 预期反例0/1，失败1、取消0 | 412.0384ms |
| late-tool-focused | 104/104，失败/取消/跳过/待办均0 | 2537.9809ms |
| late-tool-mutations | 21/21 KILLED，存活/未评估0，源还原 | 20458.0108ms |
| late-tool-full | Node24.13.1全库2097/2097，失败/取消/跳过/待办均0 | 124426.4176ms |

全库UTC21:01:37.717→21:03:42.143，TAP124266.7942ms；相对前片wall112525.6428ms，本次约多11.90秒，单次差值不能归因为本修复的性能成本。相关与全库均绑定src、web/table、test、test-support全部实际文件，前后字节一致。

两个JS语法检查和git diff --check通过，仅保留既有旧任务JSON的CRLF提示。另只读检查所有变异规格中指向当前客户端的29个锚点，均唯一命中；这不是29条变异全跑。本批未重跑浏览器、Node22、CI、全套变异或任何真实宿主/真人测试；前片实机退出对照仅作为其旧版本场景证据。

## 本片验证记录

以下只记录确定性客户端行为，不关闭任何重要能力或改变主线验收状态。日志引用的L数字为实际行号。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-LATE-TOOL-GUARD-20260908
  detail_level: evidence_slice
  scope:
    scope_id: 本客户端使用过任务的迟到工具事件拒收
    exact_outcome: 假JSONL发送迟到工具事件后，真实客户端及driver拒绝后继调用，正常路径与在途清理保持。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 当前客户端及测试；完整输入身份见late-tool-full.json的inputs_before
      identity: src/host/codex-app-server-client.cjs@sha256:f12f5fb0108cf3cf207f34ab50666a56e6839c9f20e95c6db4963d8ea1d2f695
      status: current
    verification_identities:
      - {evidence_pointer: late-tool-focused.log, identity: 'sha256:5a2a080f6cd8ba65ec1fdcdecde5c7f2d50b7c8f7da9b144401f76d00c7f3d7b', status: current}
      - {evidence_pointer: late-tool-mutations.log, identity: 'sha256:829bf00d2487fb30b8eb7b5f5876bb4067295c9045fc2d3bab71e49e4ded635b', status: current}
      - {evidence_pointer: late-tool-full.log, identity: 'sha256:8431d16c8549362c23fded719279026862e1cd0f552a7be1aef34c4ea7654c16', status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: late_guard, claim_or_predicate: 已用任务的迟到工具事件阻断后继调用, required: yes, real_condition: 实际客户端处理假JSONL，在await终态后发送通知}
      - {obligation_id: no_false_positive, claim_or_predicate: 纯文本和未使用任务不阻断正常下一轮, required: yes, real_condition: 同一客户端连续处理正常与无关通知}
      - {obligation_id: driver_cleanup, claim_or_predicate: driver传播失败且并发回合仍立即清理, required: yes, real_condition: 实际driver与客户端加假宿主，不调用真实模型}
    selected_surfaces: [integration]
    observations:
      - {obligation_id: late_guard, evidence_type: executed, correspondence: direct, evidence_pointer: 'late-tool-focused.log:L572-L608', result: pass}
      - {obligation_id: no_false_positive, evidence_type: executed, correspondence: direct, evidence_pointer: 'late-tool-focused.log:L614', result: pass}
      - {obligation_id: driver_cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 'late-tool-focused.log:L620-L626', result: pass}
    skipped:
      - {check: 真实宿主和工具执行隔离, reason: 本片只验客户端拒收；既有有限实机与付费窗口未扩展}
      - {check: 浏览器与Node22及CI, reason: 未改UI；当前Node24本地回归不冒充这些环境}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: closed
  claim_limits: [不证明工具副作用被阻止, 不证明真实AI公开气泡, 不关闭双好友MVP]
```

## 主线程复核与恢复

same_session_self、ai_generated，provider/model身份unknown/unverified；这是实现后独立检查，不是外部或不同模型审计。实际检查了客户端三处登记、工具事件过滤、退订/关闭、driver错误接线、变异故障原因与实际日志。判定`APPROVE_WITH_NOTES`仅适用于本片。最直接的反证已由TDD取得，不另请子任务重复发现；没有高层路线或权限变动。

若迟到事件仍能发送下一次turn/start、正常任务被误伤、并发关闭获得空闲宽限，或任一有效变异存活，应撤回本片通过结论。真实宿主可能不报告活动、实际动作可能先于事件，这是本轮未验证点，不能靠本记录补签。旧返回不回写，旧失败不删除。

本片中文治理字节检查及哈希消费回执归外部原证据目录`tokengold-tool-isolation-20260907/late-tool-language.json`与`late-tool-language-consumption.json`，以实跑结果为准。历史保留合成目录未读写或尝试删除；全库自行创建的测试资源沿用各测试既有清理逻辑，没有全机清理。

当前仍需工具执行隔离与Agent真实牌局闭环，默认driver继续关闭；另有入房自动接入未交付。下一步应直接补这些产品缺口或取得相应实机证据，不再以反复握手、关闭或相同单测增加完成度。长期普通开发授权继续有效，真实费用、有限实机、最终验收及commit/push边界不变。
