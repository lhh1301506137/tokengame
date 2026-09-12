# 受管程序包与Agent工厂接合

## 结论与范围

本片完成已确认独立游戏任务路线内的L3/L4接合：显式本地构建监督程序、验证当前源码和程序内容、为每连接分配私有回执目录，并让正式Agent工厂使用受管传输。不是新产品路线，不开启默认AI、不迁移旧任务、不改宿主配置。实际自编译假宿主经过无测试工厂注入的正式路径，设备、本席及磁盘记录重开后的同任务恢复三组通过。

这只证明程序构建与进程/任务接合，不是完整Agent HTTP/网页链、真实Codex或真实模型牌局。包摘要不是签名，Windows Job不是工具权限沙箱。当前仍不能请求双好友正式验收。

## 实现与实际过程

1. 先消费当前恢复点、受管传输规范及既有来源策略。按Dual同范围自主执行和Trellis Adaptive内联检查推进；普通本地/零费用合成测试继承阶段授权，不再次申请。真实模型窗口已消费，故本片不调用；manual_closeout继续禁止自动commit/push。
2. `managed-host-package.cjs`使用固定仓库源码、系统.NET编译器、独占新目录与最后发布的清单。禁止覆盖部分构建、链接祖先、非普通/超大文件、坏清单、源码或程序摘要不符。编译有警告即失败，保留部分目录。构造/status不编译或启动程序。
3. `managed-codex-client.cjs`在driver准备和实际spawn前分别核验包；第二次不能只信首次回执。新运行目录位于Agent私有状态目录下，与包互不包含。移除传往宿主环境中的`TOKENGAME_*`，固定来源启动向量，无普通spawn回退。
4. `run-agent.cjs`保留默认关闭，正式显式路径增加`TOKENGAME_CODEX_MANAGED_PACKAGE`；只有可信代码测试依赖可替换工厂，HTTP/网页不可选。检查发现Windows的`process.env`不是普通Object，因此先复制可枚举字符串，再交严格工厂校验；新增原型不同的合成环境回归，不改真实环境变量。
5. 最初21项定向检查为18通过、3失败，原因均是新假JSONL遗漏客户端要求的`origins:{}`。只补夹具，不放宽产品来源合同；一次修补后21/21通过。两次原输出保留在本次会话工具记录，未另存文件，不能冒充下表持久QA记录。
6. 自编译假宿主补齐config/skills/resume/unsubscribe应答；新任务ID使用随机值，避免进程重开后私测任务与原游戏任务同名。正式接合用真实`DeviceState`磁盘记录，三组各执行一次合成评估及私测；最后一组重开状态后恢复原任务，并继续私测。每组都检查新的独占回执和实际关闭结果。
7. 相邻回归和新旧变异检查通过后，逐字节核对实际运行来源、变异还原及七份旧锁。只同步当前恢复点、开发说明和规范，不翻改历史失败。当前错误说明区分包预检配置失败、spawn启动失败和Agent配置失败，不把它们写成同一码。

## 证据与成本

本片QA：`C:/Users/13015/AppData/Local/Temp/tokengold-managed-agent-wiring-20260909/`。原件为本机临时文件，未提交；本报告不代替原件。

| QA记录 | 直接观察 | 流程墙钟 |
| --- | --- | --- |
| adjacent.json | Node24.13.1，9文件186/186；失败/取消/跳过0 | 17.237秒 |
| mutations.json | 新7条全部捕获，存活/未评估0 | 9.947秒 |
| adjacent-mutations.json | 原来源接线5条重新捕获，存活/未评估0 | 2.609秒 |
| native.json | 正式工厂自编译假宿主三组通过 | 3.502秒 |

原生直接结果：`C:/Users/13015/AppData/Local/Temp/tokengold-managed-agent-bgSG2B/result.json`，SHA256为`ef9b52654d6c2a6f246d294f02085cafe68d4ce196ed3336a5498aca5eead753`。内部流程3.344秒；三次client.close约398.029、401.459、407.619ms，都在原2秒预算内，回执证明Job空组和双输出EOF。共3次自有监督器及3次假宿主根启动、6个合成终态，不是Codex启动或付费模型调用。

四个QA流程墙钟合计33.294秒，包含变异子流程，不与原生内部时间重复相加。最初两次直接定向、语法/只读核对、开发和交互未计入，总工作成本unknown；集合重叠，不累计测试数量作完成度。JS语法及两个新增入口无参数零执行检查通过。未跑全库、Node22、浏览器或实际Codex，项目没有lint/typecheck脚本。Sandbox、真实模型请求及费用均0。

`verification.json`绑定13个当前源/测试/命令文件、四个流程原件、原生结果及七份旧锁；SHA256为`2f6155e1cd84c7af05e256a954657af921569fef52c4b16ef8bed0686ff9be6c`。未变的产品原生源码、受管传输、传输单测和其8条变异按旧SHA核对；本次186项包含传输单测，但没有重新执行那8条变异或旧8个原生场景。夹具已变，旧原生8场景仍属于旧夹具修订，不能重标为本片全部实跑。上片原件、失败及七份未知锁全部保留。

本片实际文档语言及最终Git检查由同QA的`language.json / audit.json`记录；不把本文中文自述作为检查替代。

## 实施后限定自审

裁决：`APPROVE_WITH_NOTES / ai_generated / same_session_self`。实际Primary在实施后检查当前代码、回归输出、变异失败原因、原生退出原件及文档；载体为Codex Desktop，未另测provider/model身份，不声称独立外部复核。`self_review_sufficient`仅适用于当前已有合同的接合，不批准生产部署或放宽隔离边界。

正确性重点：正式工厂不旁路来源策略、无包零启动、启动前再次验证、每连接独占目录、私测临时任务不与恢复任务同名、未知清理继续阻止后继宿主。去掉这些校验的七条新变异及原来源策略五条都出现对应业务断言失败，非语法错误或未执行。无新增第三方依赖、服务器暴露或模型参数改写。

反事实：若实际程序变更仍能启动、恢复另建游戏任务、清理未确认却返回就绪，或者正式路径绕过受管传输，本批准应撤回。目前检验到了字节替换、磁盘恢复、回执缺失拒收和真实进程关闭；没有验证同账户恶意篡改、检查到执行竞态、完整Agent界面链或真实模型时效。初轮21项的细节仅保留会话工具记录，未拿它们替代当前186项与原生原件。

仍未交付：4MiB连接输出上限后的普通用户处置、128项回执容量维护、旧来源策略任务迁移、挂起创建至入Job之间的硬杀窗口、可信二进制分发、完整工具隔离、真实AI同手公开气泡和双好友验收。当前容量满额/超限均保守拒收，不自动删除记录、清空未知围栏、重置流量计数或另建任务。下一责任归当前任务恢复点，继续同范围工程，不另开普通测试授权门。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-MANAGED-AGENT-WIRING-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 受管程序包与Agent显式工厂接合
    exact_outcome: 本地显式构建和内容核验、独占回执目录、正式工厂合成进程与原任务恢复。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity: {kind: exact_evidence_refs, scope: 本片源码及合成接合, identity: 'QA/verification.json，sha256:2f6155e1cd84c7af05e256a954657af921569fef52c4b16ef8bed0686ff9be6c', status: current}
    verification_identities:
      - {evidence_pointer: QA/verification.json所列四个流程及原生原件, identity: 逐文件SHA256见该索引, status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: package, claim_or_predicate: 当前源码程序包核验及启动前复查，缺包换源拒收, required: yes, real_condition: 固定源码构建和文件替换反例}
      - {obligation_id: integration, claim_or_predicate: 正式工厂走受管传输，设备本席及原任务恢复沿同一路径, required: yes, real_condition: 本机自编译假宿主及真实磁盘状态}
      - {obligation_id: cleanup, claim_or_predicate: 每连接独占回执，实际关闭肯定及未知清理保持围栏, required: yes, real_condition: 原生正常退出及假管道缺回执}
    selected_surfaces: [integration, static]
    observations:
      - {obligation_id: package, evidence_type: executed, correspondence: direct, evidence_pointer: QA/adjacent.json、mutations.json和原生构建, result: pass}
      - {obligation_id: integration, evidence_type: executed, correspondence: direct, evidence_pointer: 原生result.json三组及QA/adjacent-mutations.json, result: pass, caveat: 只证明合成进程和任务接合，不是HTTP或真实模型}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 原生三份退出回执及managed-codex-client缺回执回归, result: pass}
    skipped:
      - {check: 真实Codex、模型、Agent HTTP及网页整链, reason: 本片检验受管接合，没有执行这些路径}
      - {check: 全库、Node22和旧8场景重跑, reason: 只重查变更相关路径，未变源码证据按原范围保留}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits: [不关闭MVP，不证明完整工具隔离、真实AI气泡或任意崩溃零残留。]
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
