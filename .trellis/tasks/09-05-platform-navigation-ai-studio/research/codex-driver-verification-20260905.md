# Codex 游戏驱动候选验证

测试日期：2026-09-05；文档收尾跨至 2026-09-06，已核对本机时间。范围是当前任务的本机驱动切片，不是阶段 3–4 整体完成或真人验收。

## 本批实现

- 新驱动由本机持有专用游戏任务，不接受网页指定原生线程、模型、命令或路径。任务创建与同实例恢复继续使用只读权限，模型和强度来自任务回执。
- 评估只接收经权威裁剪的本席上下文；本批实际把进程内权威的正常双席牌局上下文送过该接口。本人底牌存在，对手未公开底牌为空，恢复凭据和领取令牌未进入提示文本。
- 私有诊断使用新的临时任务和一次性测试编号，不使用游戏任务历史、不调用牌桌发布接口。模型/强度不一致、沉默、格式错误或超时均不能返回成功。
- 准备、响应、临时任务退订分段有界；单次响应最多 25 秒。撤销、迟到结果、清理未知和同实例重连之间有围栏。游戏规则、扑克时钟、默认 queue 路径、Agent HTTP 与浏览器产品代码均未修改。
- 新增默认关闭的探针入口 `npm run probe:codex-ai`，已实际运行默认入口，返回 `disabled / real_host_evidence=not_run`，没有真实宿主调用。

## 已执行验证与成本

当前环境为 Windows、Node 24.13.1。报告数字来自命令退出码与日志，不来自模型自述。

| 批次 | 实际结果 | 日志与耗时 |
| --- | --- | --- |
| 首轮聚焦验证 | 67/68，失败 1 | `.trellis/.runtime/codex-driver-focused.log`，764.3416ms |
| 聚焦修复复验，加默认关闭探针测试 | 72/72 | `.trellis/.runtime/codex-driver-focused-final.log`，657.548ms |
| 扩展权威接缝与相邻回归 | 198/200，失败 2 | `.trellis/.runtime/codex-driver-adjacent.log`，8969.6262ms |
| 相邻修复复验 | 200/200 | `.trellis/.runtime/codex-driver-adjacent-final.log`，9047.1081ms |
| 针对性变异 | 6/6 捕获，存活/未评估均 0 | `.trellis/.runtime/codex-driver-mutations.log`，命令墙钟 2879.8085ms |
| 探针兜底错误纳入注册表后的定向复验 | 65/65 | `.trellis/.runtime/codex-driver-registry-final.log`，318.164ms |

上述测试的取消、跳过和待办计数均为 0。变异另实跑三个测试文件的绿色基线；所有目标均由既有工具恢复，未与其他验证并行修改源码。变异失败原因是具体行为断言，不是语法或未定义变量。整个开发会话的 token、阅读、编写和检索总成本为 unknown；表中耗时不是纯模型耗时或用户体验承诺。

最终回归命令：

```powershell
node --test --test-concurrency=1 --test-reporter=tap test/codex-app-server-client.test.cjs test/codex-game-driver.test.cjs test/codex-game-driver-probe.test.cjs test/error-code-registry.test.cjs test/adapter-contract.test.cjs test/local-agent.test.cjs test/model-context.test.cjs test/agent-connection.test.cjs test/coordinator-model-route.test.cjs test/table-wake-bootstrap.test.cjs
node test-support/mutate-suite.cjs test-support/mutations/codex-game-driver.json
```

## 失败、修复与检查

1. 终态刚到达后协议损坏：客户端原先又安装一个已经无人能完成的等待器，错误被拖延成超时。增加异步回执后的连接有效性复查，立即失败；回归与跨任务文本污染反例通过。
2. 真实上下文中的公开布尔字段 `credential_revoked` 被泛化凭据字段规则误拒收。只为该精确字段的布尔值放行，字符串和其他凭据字段仍拒绝。实际权威接缝用例通过；没有为适配驱动修改权威投影。
3. 原架构静态检查只登记 queue 的两条专有引用。增加新驱动到客户端的一条精确引用，仍不豁免整个模块，仍拒绝权威侧按宿主分支。
4. 实现后检查另明确了清理耗时不能改写已观察到的协议错误；增加对应确定性测试。原始宿主错误正文不输出，只保留客户端已定义的稳定错误码。

本批按 Trellis 做主线程实施后检查，结论 `APPROVE_WITH_NOTES`；来源 `ai_generated`、独立性 `same_session_self`，不是外部审查或用户验收。已回读任务约束、变更源码、请求/响应边界、失败回归与相邻证据。当前只是默认未接线的候选，不关闭重要节点，因此没有因之前 429 再重复启动独立检查代理。

## 证据边界与后续

- 真实模型调用、本批持久游戏任务实机创建/恢复、25 秒真实终态、实际工具隔离：`not_run`。旧阶段 0 只证明过临时任务和目录，不继承为这些新能力通过。
- 驱动的任务 ID 当前仅在实例内保留；App Server 自身持久化任务不等于 Agent 已能在重启后证明归属并恢复。接产品前仍须完成本机归属存储与单席生命周期。
- `tool_isolation=not_verified`：只读和提示词不是完整 MCP/文件/其他任务执行沙箱。若实机发现越权工具可用，不得仅改提示词后宣称已隔离。
- Agent 自动席位 runner、Web 后三步、AI 档案真实生效、6 条/手权威调度、双好友真人验收仍未完成。当前设置页仍只到 2/5，旧手动路径不变。
- 未重跑浏览器、Node 22、全库或全量变异；没有相关 UI 改动。旧 1573/1573 是前批全库证据，本批不能冒称当前全库已通过。
- 未修改宿主配置、未运行真实模型、未部署、未 commit/push。后续实机探针只使用已确认的专用任务与固定私有挑战，按授权单独冻结次数及停止条件，不能把默认关闭测试当作一次实机消耗记录。

本批官方依据为实际取得的 `https://learn.chatgpt.com/docs/app-server` 正文及“Start or resume a thread”章节，另核对既有本机版本生成的 `ThreadResumeParams` 和 `ThreadUnsubscribeResponse`。官方描述和本机 schema 只证明接口形状，不证明本批候选已在真实宿主成功。

正文语言检查结果保存于 `.trellis/.runtime/codex-driver-language-validation.json`；该检查只验证当前文档字节，不验证产品功能。

## 当前证据切片

实现摘要按下列路径字典序排列，逐项拼接“路径 UTF-8、NUL、文件原始字节、NUL”后计算 SHA-256。它不包含正文，因此正文收尾不改变已执行代码的身份。

```text
package.json
src/contract/adapter-contract.cjs
src/host/codex-app-server-client.cjs
src/host/codex-game-driver.cjs
test-support/codex-game-driver-probe.cjs
test-support/fake-codex-app-server.cjs
test-support/mutations/codex-game-driver.json
test/adapter-contract.test.cjs
test/codex-app-server-client.test.cjs
test/codex-game-driver-probe.test.cjs
test/codex-game-driver.test.cjs
test/error-code-registry.test.cjs
```

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-CODEX-DRIVER-20260905
  detail_level: evidence_slice
  scope:
    scope_id: TG-CODEX-GAME-DRIVER-CANDIDATE
    exact_outcome: 本机驱动能够在不接入默认产品路径的前提下，安全表达专用游戏任务、私有诊断和结构化响应边界
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#实施说明
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: file_set_digest
      scope: 变更驱动、App Server客户端、统一错误注册表、测试与探针入口
      identity: sha256:5aa53bae65fb930fdcedfeb7bdf74c7eb60948509e0349295336c08eb60420e8
      status: current
    verification_identities:
      - evidence_pointer: .trellis/.runtime/codex-driver-adjacent-final.log
        identity: sha256:e542fa01040344c2c3008f1156e40d592fe0811d928fd6c4315407caf6abed29
        status: current
      - evidence_pointer: .trellis/.runtime/codex-driver-mutations.log
        identity: sha256:985d4b14bd0345552876228d0f479b965d089c689c9b3b6530edeade79f208fd
        status: current
      - evidence_pointer: .trellis/.runtime/codex-driver-registry-final.log
        identity: sha256:41bea13b70ed4c2ebb91b34a5f2d646584c2990cbd749fa3eab4cc21f66d08fa
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - obligation_id: owned_task
        claim_or_predicate: 驱动不接受网页指定任务/模型/路径，并只恢复自己的任务
        required: yes
        real_condition: 连接、重连和恶意额外参数测试
      - obligation_id: private_response
        claim_or_predicate: 私有诊断使用新临时任务，结构化终态不发布到牌桌
        required: yes
        real_condition: 私有测试调用和真实权威上下文接缝
      - obligation_id: bounded_failure
        claim_or_predicate: 取消、截止、跨线程文本、运行时不一致和清理未知均失败关闭
        required: yes
        real_condition: 确定性故障路径和变异测试
      - obligation_id: real_host
        claim_or_predicate: 真实 Codex 模型能在 25 秒内返回
        required: no
        real_condition: 明确有界的真实宿主私有挑战
    selected_surfaces:
      - static
      - integration
      - focused_probe
    observations:
      - obligation_id: owned_task
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-adjacent-final.log
        result: pass
        caveat: 专用任务创建、恶意额外参数及只恢复同一任务的确定性子测试；不是实机结果
      - obligation_id: private_response
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-adjacent-final.log
        result: pass
        caveat: 真实权威上下文接缝与驱动加 JSONL 客户端子测试；宿主输出为受控假服务
      - obligation_id: bounded_failure
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-mutations.log
        result: pass
      - obligation_id: real_host
        evidence_type: not_run
        correspondence: proxy
        evidence_pointer: .trellis/.runtime/codex-driver-probe-disabled.log
        proxy_limit: 仅证明默认入口关闭，不能证明真实模型能力
        result: not_run
    skipped:
      - check: 真实 Codex turn/start、工具隔离、跨宿主重启恢复
        reason: 本批候选仍未接入默认 Agent，实机能力门禁保持未运行
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits:
    - 驱动候选已通过确定性与假 App Server 接缝验证，但不是生产接入。
    - 真实宿主、额度、工具权限和模型延迟仍 unknown/not_run。
  remaining_non_blocking:
    - 用一轮固定私有挑战做真实 Codex 实机诊断，之后才决定是否接 Agent runner。
    - 为跨进程恢复建立本机任务归属存储。
  next_owner: 当前任务的驱动实机探针与 Agent 接入
```
