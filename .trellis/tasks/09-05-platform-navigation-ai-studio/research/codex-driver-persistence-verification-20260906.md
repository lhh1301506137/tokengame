# 驱动归属持久化与结构化输出验证

日期：2026-09-06，已读取本机时钟。本记录接续 `codex-driver-verification-20260905.md`，只覆盖未接默认产品路径的驱动候选，不关闭阶段 2–4、L2 或好友 MVP。本文记录的是后续有界真实私测之前的代码验证窗口；真实私测另见 `codex-driver-live-private-20260906.json`，不回写本记录的当时“未调用”事实。

## 实现与当前产品边界

- `src/shared/game-task-state.cjs` 定义严格的本机任务归属记录；`DeviceState` 复用独占锁、固定文件和受限原子写入。设备配对数据不变，线程 ID 不进入网页、模型或探针报告。
- driver 增加同步 `taskStore`：首次连接先加载；创建前保存 `creating`，收到合法回执后保存 `owned`。新实例恢复同 ID；未知创建、清理失败、绑定改变和存储异常不能靠新建任务变绿。文件接缝已有真实临时文件测试，宿主仍是假实现。
- App Server 客户端改为模型线协议根对象 `decision` 封装，联合类型放在字段内；客户端拆封装后仍返回原有 `silent/public_speech`。严格校验额外字段、140 字素与传输上限，未修改扑克规则或权威接口。
- 默认关闭的私有探针新增必填 `--state-directory`，最多一次私有响应、25 秒生成上限、无重试、不发布到牌桌；未知进程清理保留本机锁。报告区分方法尝试与成功私有终态，不再把连接阶段失败一律记为未尝试；方法尝试不是实际上游请求数。
- Agent 服务尚未接 driver，设置页仍为 2/5；自动本席 runner、私有测试 UI、AI 档案实际生效与权威 6/25 调度未交付。旧 queue/MCP 路径保留，默认路线未切换。

## 已有验证与成本

Windows、Node 24.13.1；日志均在 Git 忽略的 `.trellis/.runtime/`，不随 commit 自动分享。下表记录整个本切片的已有执行，本次收尾只回读日志并补语法/差异检查，没有重复运行测试。

| 验证 | 结果 | 耗时与来源 |
| --- | --- | --- |
| 首次聚焦四文件 | 65/65 | 834.1275ms；前段会话工具输出，未落本地日志，不作为唯一核心证据 |
| 相邻十一文件首跑 | 209/210，失败1 | 9339.3378ms；`codex-driver-persistence-adjacent-20260906.log` |
| 相邻修复复验 | 210/210 | 9688.8697ms；`codex-driver-persistence-adjacent-final-20260906.log` |
| 九条针对性变异 | 捕获9，存活0，未评估0 | 工具墙钟4605.9592ms；`codex-driver-persistence-mutations-20260906.log` |
| 探针夹具隔离修正复验 | 6/6 | 101.645ms；`codex-driver-probe-state-isolation-20260906.log` |
| 对应默认关闭变异复验 | 捕获1，存活0，未评估0 | 工具墙钟566.2363ms；`codex-driver-probe-state-mutation-20260906.log` |
| 收尾语法检查 | 七文件通过 | `codex-driver-persistence-syntax-20260906.json`，不是运行时测试 |
| 收尾差异检查 | `git diff --check` 通过 | 工具输出；Git提示既有父任务文件的CRLF将转LF，不是功能失败，未因此重写文件 |

自动测试取消、跳过、待办均为0。最后210项之后只修改探针测试夹具，产品代码未再变；当前组合是对应旧证据加定向复验，不能说最后又跑了一轮210项。变异失败原因是具体断言，不是语法错误或加载失败。记录中的墙钟、测试耗时不是用户实际模型时延；本切片总 token、阅读/编写时间与上游价格为 unknown。

可复核命令：

```powershell
node --test --test-concurrency=1 --test-reporter=tap test/codex-app-server-client.test.cjs test/codex-game-driver.test.cjs test/codex-game-driver-probe.test.cjs test/game-task-state.test.cjs test/error-code-registry.test.cjs test/adapter-contract.test.cjs test/local-agent.test.cjs test/model-context.test.cjs test/agent-connection.test.cjs test/coordinator-model-route.test.cjs test/table-wake-bootstrap.test.cjs
node test-support/mutate-suite.cjs test-support/mutations/codex-game-driver.json
node --test --test-reporter=tap test/codex-game-driver-probe.test.cjs
node test-support/mutate-suite.cjs test-support/mutations/codex-game-driver.json probe-runs-without-explicit-opt-in
```

## 失败与检查结论

1. 相邻首跑的唯一失败来自宿主中立静态检查：绑定摘要的域盐含宿主品牌。修成协议命名 `tokengold-app-server-game-v1` 后210项通过；未增加豁免、放宽检查或修改扑克语义。尚无真实持久归属数据，不需要迁移。
2. 首轮默认关闭变异测试只注入假 driver，遗漏假 DeviceState。按执行路径可能短暂在真实默认Agent目录创建再删除锁，不能宣称当时已完全隔离；逐操作文件审计为 unknown。前段已只读检查默认目录为空，无 device/game/lock 残留，未读/删用户材料、未启动真实模型。随后反例统一使用假存储，默认关闭用例断言存储调用为0；6项与对应变异复验通过。固定这一夹具是为了让故障注入也不触碰用户状态，不是放宽产品防线。
3. 主线程实施后检查已回读归属/驱动/协议/探针边界、新增测试、错误注册表和相邻失败日志；构造零I/O、创建前预留、清理失败锁、线协议拆封装与原权威返回值一致。未发现需再修改产品代码的本切片缺陷。

检查结论为 `APPROVE_WITH_NOTES`，来源 `ai_generated`，独立性 `same_session_self`；实际审查模型/提供商未独立验证，记为 unknown，不能把历史角色配置当当前运行证据。这是原确认路线中的未接线候选收尾，不关闭重要节点；本轮未派生代理，未重新尝试此前429的独立审查。独立审查债仍保留，不能用本次主线程检查替代。代码上下文采用已有 `rg_fallback`，没有初始化索引或改框架配置。

本次没有浏览器、Node22、全库、全量变异或真人验收。前批1573/1573、31项浏览器，以及更早0.145.0探针都只保留其原证据范围。

## 当前宿主与调用边界

前段已通过PATH找到并运行本机 `codex.exe` 的非模型命令，`--version` 为 **0.153.1**，`login status` 为 **API Key登录**。证据来自本切片会话工具输出；未保存含掩码Key的原始登录输出，不在本记录复制它。未读取完整密钥；不要求用户提供Key，不修改现有宿主登录、模型、强度或全局配置。

该二进制的 `app-server generate-json-schema --experimental` 已exit0，本机产物为 `.trellis/.runtime/appserver-schema-01531-20260906/`。收尾确认 `InitializeResponse` 实际在 `v1/InitializeResponse.json`，含当前客户端校验的四个字段；最初只在根/v2检索的缺失不是协议能力缺失。ThreadStart/Resume、TurnStart的outputSchema和退订回执结构也仅为接口形状证据，不等于当前客户端真实连通。

本切片 `turn/start`、真实模型、queue、牌桌公开发布均为 **0**；没有真实专用游戏任务归属记录。真实25秒终态、跨宿主进程恢复、开发/游戏并发和工具隔离仍为 `not_run`；`tool_isolation=not_verified`，只读/提示词不是完整沙箱。本轮没有实现工具隔离配置预设。

费用模式、价格、当前额度、单次/累计预算为 **unknown**。已有持续测试许可针对旧原任务，不能自动扩展成当前CLI的无限按量付费许可。只暂停相关真实请求；文档/代码收尾不需要新增支付授权。下一步请用户确认现有Key属于固定套餐/额度还是按量计费及可用测试预算；若有按量费用，需可核实的单次和累计上限。随后仍先做最多一次私有诊断，再按各自实机门禁决定接入，不以一句欢迎语代替全部验收。

官方依据已取正文：`https://developers.openai.com/api/docs/guides/structured-outputs#root-objects-must-not-be-anyof-and-must-be-an-object`。它要求根对象而非根联合；本地把联合移到`decision`字段。真实模型或中转是否支持此格式仍须实测，不能从文档推导兼容成功。

本批未commit/push、未部署、未重启宿主。语言门禁回执位置为 `.trellis/.runtime/codex-driver-persistence-language-20260906.json`；该回执只检查治理正文的当前字节，不证明产品通过。

## 当前证据切片

实现身份算法与上一版相同：下列路径排序后，逐项拼接路径UTF-8、NUL、原始字节、NUL计算SHA-256；不包含本文和恢复文档。上一版结果只作历史，不再作为本版归属能力依据。

```text
package.json
src/agent/device-state.cjs
src/contract/adapter-contract.cjs
src/host/codex-app-server-client.cjs
src/host/codex-game-driver.cjs
src/shared/game-task-state.cjs
test-support/codex-game-driver-probe.cjs
test-support/fake-codex-app-server.cjs
test-support/mutations/codex-game-driver.json
test/adapter-contract.test.cjs
test/codex-app-server-client.test.cjs
test/codex-game-driver-probe.test.cjs
test/codex-game-driver.test.cjs
test/error-code-registry.test.cjs
test/game-task-state.test.cjs
```

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-CODEX-DRIVER-20260906
  detail_level: evidence_slice
  scope:
    scope_id: TG-CODEX-GAME-DRIVER-CANDIDATE
    exact_outcome: 未接线驱动候选的本机归属存储、模型线协议与私有探针失败边界有可复核证据
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: file_set_digest
      scope: 上述驱动存储、协议、注册表与测试文件
      identity: sha256:8cddf9a3394c1285e3621411b9265111d1afc080927eb89a2592963f9b909a86
      status: current
    verification_identities:
      - evidence_pointer: .trellis/.runtime/codex-driver-persistence-adjacent-final-20260906.log
        identity: sha256:2f719cdc094bc3e5e8288df2ff950f86a2ff580902b56d58fc01037e596d1180
        status: current
      - evidence_pointer: .trellis/.runtime/codex-driver-persistence-mutations-20260906.log
        identity: sha256:a02aa59e04fcbf13f05a10d1d0852270481289feb1bbaca54e56aac6c85d9451
        status: current
      - evidence_pointer: .trellis/.runtime/codex-driver-probe-state-isolation-20260906.log
        identity: sha256:f2852369bf445a6cf7784808848ec75b207d5a327c7120cc9e280497d117ca97
        status: current
      - evidence_pointer: .trellis/.runtime/codex-driver-probe-state-mutation-20260906.log
        identity: sha256:0cbf48251b05fd8b2c4bb689e437142c7f8dff18aa823ba6ab72f06a1057f0f8
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - obligation_id: durable_ownership
        claim_or_predicate: 独占临时文件与假宿主下，新实例恢复已存任务，未知结果和坏记录不创建替代任务
        required: yes
        real_condition: 两个driver/storage实例及真实临时文件，宿主可控注入
      - obligation_id: strict_wire_output
        claim_or_predicate: 假JSONL终态严格拆decision封装，维持原决定协议和长度边界
        required: yes
        real_condition: 客户端请求与通知接缝、额外字段和错误形状反例
      - obligation_id: bounded_probe
        claim_or_predicate: 私有探针默认不调用宿主和存储，失败不重试，清理未知不释放锁
        required: yes
        real_condition: 假驱动与假存储的探针控制路径及变异
      - obligation_id: live_host
        claim_or_predicate: 当前真实宿主可恢复游戏任务并在25秒内安全返回私有终态
        required: no
        real_condition: 有界且获得费用覆盖的真实宿主调用
    selected_surfaces: [static, integration, focused_probe, inspection]
    observations:
      - obligation_id: durable_ownership
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-persistence-adjacent-final-20260906.log
        result: pass
        caveat: 对应game-task-state子测试；不是实际Agent或宿主进程重启验收
      - obligation_id: strict_wire_output
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-persistence-adjacent-final-20260906.log
        result: pass
        caveat: 对应根对象、非法封装、跨线程与长度子测试；不证明真实提供商支持
      - obligation_id: bounded_probe
        evidence_type: executed
        correspondence: direct
        evidence_pointer: .trellis/.runtime/codex-driver-probe-state-isolation-20260906.log
        result: pass
        caveat: 六个探针子测试；同一断言另有默认关闭变异复验，210项之后仅夹具改变
      - obligation_id: live_host
        evidence_type: not_run
        correspondence: direct
        evidence_pointer: 本文“当前宿主与调用边界”
        result: not_run
    skipped:
      - check: 真实模型、工具隔离与跨宿主进程恢复
        reason: 当前CLI费用覆盖unknown，默认路径仍关闭；非模型命令不证明这些能力
      - check: 浏览器、Node22、整库、全量变异与真人验收
        reason: 本次仅驱动存储接缝与协议候选，复用对应局部证据，不做更宽完成声明
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits:
    - 本切片只证明受控驱动和存储接缝，不证明真实AI、自动入座或页面已就绪。
    - 当前宿主计费、模型时延与工具隔离仍未知；保持旧回退和向导2/5。
  next_owner: 用户确认现有登录费用边界后，由当前任务继续有界实机探针
```
