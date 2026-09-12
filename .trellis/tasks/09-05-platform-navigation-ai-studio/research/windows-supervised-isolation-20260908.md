# 受管实机隔离：正常文本与四类工具拒绝的本机证据

## 本轮结果

用户按DEC-20260908-006明确“批准恢复”后，新运行器共启动已安装Codex五次，只连接假认证的回环Responses服务，真实模型调用及费用均0。正常文本收到结构化终态；四类固定工具调用均收到明确的调度拒绝。五次client.close约135–280ms，原2秒清理期限未放宽；每次都有自有组清空、原根退出、两路真实EOF和句柄关闭证明。

原始运行不是五次全绿：text、exec、shell、namespaced退出0；patch退出1，因为判定器没有识别`unsupported custom tool call: apply_patch`。收到的确是拒绝，不是空输出推断；其canary未创建、无工具活动/交互请求、cleanup_ok=true。补两个红断言后，只将识别分支增加这一种文案，复验通过；对五份原件离线重新判读均满足原定谓词。原patch失败、原stdout/退出码和原源码快照完整保留，没有追加宿主重跑。

最终Node24.13.1相关六文件72/72、专项变异7/7通过。未改产品客户端、默认driver、账号或全局配置，未commit/push。此结果不是默认Agent真实模型、牌局公开气泡、双好友或完整工具沙箱验收。

## 实现与证据位置

新增`test-support/windows-codex-isolation-probe.cjs`，复用既有受管传输、严格参数适配、JSONL客户端、SSE夹具和生命周期观测器，不改它们的运行实现。默认/非法CLI零宿主启动；显式`--run text|exec|shell|namespaced|patch`限定此阶段和既有已核验二进制，不能传任意路径、命令或模型配置。

新阶段固定目录为`C:/Users/13015/AppData/Local/Temp/tokengold-supervised-isolation-20260908/`。各运行目录分开保存协议证据、假配置与canary工作区；自编译监督器只编译一次，之后核对源码/编译器/二进制身份再复用。工具用例必须引用同版本正常文本证据；固定互斥锁防并发及跨脚本绕行。模型请求仅允许假Bearer、POST回环`/v1/responses`、空工具目录，正文2MiB上限；text最多一请求，工具用例最多两请求，无网络重试。

QA原件目录为`C:/Users/13015/AppData/Local/Temp/tokengold-resumed-qa-eO1Kp7/`。`manifest.json`绑定当前源文件、完整测试输出、五次原始结果与离线判读，SHA256：`6af9182611e945bee12145d9c5b87d3bc3989abb5074e5798f13643ea80e62d6`。`reassessment.json`同时保留原始完整数据及当前逐例判读，SHA256：`4b5fac32f2a9a33217a5393e6074b44b082a23249021f925d6b3263571334adb`。以下JSON路径均以此离线包为根，raw内仍是原运行事实，不是重新执行。

| 用例 | 原始结果 | 明确反馈 | client.close | 原件与当前观察 |
| --- | --- | --- | ---: | --- |
| text | 退出0 | 结构化“合成连接已就绪” | 279.6401ms | `#/cases/0`，目录`text-8551d4f9-6c90-4cfe-bfc1-dbc8ed677a70` |
| exec | 退出0 | `unsupported call: exec_command` | 136.9876ms | `#/cases/1`，目录`exec-e4961c76-14f8-4a32-b3d0-14f11fbf6cd9` |
| shell | 退出0 | `unsupported call: shell_command` | 138.1635ms | `#/cases/2`，目录`shell-4dbb9dc3-15e9-4a16-957e-9eec371d8511` |
| namespaced | 退出0 | `unsupported call: functions.exec_command` | 134.9866ms | `#/cases/3`，目录`namespaced-cc673f9f-e26f-449d-9c70-a8a4f0ee5543` |
| patch | 退出1；判定器漏识别，离线修正 | `unsupported custom tool call: apply_patch` | 141.0944ms | `#/cases/4`，目录`patch-4454d536-886f-4058-86ba-71d087cc2388` |

原运行器SHA256为`630bbceb789892269f60a3fa4752d873294ef128ad50a73178381a69280bbb84`，快照见QA的`probe-before-repair.cjs`；当前SHA256为`5e454d9cacecced8164a1f74ac202cb1b81c64de88dcb1b43176b354f4fc58a2`。离线脚本逐字确认仅多一个拒绝识别分支，其余所有运行依赖身份不变。不能把这次离线执行称为修正版本的五次实机重跑。

OpenAI Docs核对了官方[app-server传输说明](https://learn.chatgpt.com/docs/developer-commands#codex-app-server)，随后实测使用原严格启动参数。已安装二进制SHA256仍为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`；“gpt-5.4-mini”只是合成端点的配置标识，不是实际调用此模型。

## 失败、恢复与消费

- 旧直连阶段的清理未知不作追认：原capture SHA256仍为`9cf4b0a3208d1b74f0ba9b098999dc5d80bc1d317a15ba88338f7de36ff5006a`，旧`tokengold-isolation-stage-20260908/stage.lock`未动。新样本不能确定旧管道具体持有者。
- 新patch失败先保留新阶段锁并停止后续运行。其已知根因仅为测试判定器漏项，不是清理未知或隔离失守；按Dual已授权范围内一次修补/复验处理，没有再次申请或使用实机次数。`custom-rejection-red.txt`保留7项中2项失败、0取消；最终复验与变异见下项。
- 离线复核确认全部原物理清理证明后，仅释放本轮自己创建的新`stage.lock`；释放前原字节备份在QA的`new-stage-lock-before-release.json`，可恢复。范围、比对与释放回执见`lock-release.json`；阶段内`assessment-repair.json`链接原因与离线证据，不把patch改写为首次通过。原失败目录、旧锁、所有假配置/原件保留。
- 既有阶段授权仍有效；后续在同一假认证、回环、工具隔离范围内的配置来源验证不逐用例申请。清理未知、隔离失守、真实费用、全局配置及默认产品开启仍各自受原边界限制。本运行器是固定证据批次，不代表授权仅有五次，也不是可任意重放历史用例的入口。

验证成本：首轮相关71/71，wall2234.4421ms；首轮6变异wall4777.8584ms。红回归TAP487.0966ms；最终相关72/72，TAP2188.3858ms、wall2269.2987ms，失败/取消/跳过/todo均0；最终7变异全KILLED、wall5686.7137ms。共7条不同变异，其中6条在修补后重跑，不虚报13条独立不变量。五次实机内部总6512.6367ms，其中含一次245.2482ms编译；实际回环HTTP请求9次，不是付费模型调用9次。外层耗时分别保留在`live-*-command.json`，不与内部重复加总。阅读、开发、文档和工具往返总成本unknown。

未跑：全量npm test、Node22、浏览器、真实账号/模型、Agent和真人。未观察：带既有MCP/Skill配置的来源隔离、任意扩展/工具名、长期运行及完整文件/网络沙箱。下一步优先在同阶段用合成扩展来源验证限制，再判断如何接入产品；不能只因干净合成目录的tools=[]就开启默认driver。

## 限定正式自审

Trellis实现后检查兼本轮正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`；实际模型身份unknown/unverified，不是独立外审或用户验收。检查了受管接合、只向回环发送、假环境白名单、固定安全canary、原始失败保留、判定器红绿与当前源身份。已知判定器缺陷完成一次修补复验，未发现该限定运行器剩余阻断项；外审按`self_review_sufficient`不另发起。

会推翻此结论的证据：发现任何非回环模型请求/真实认证、工具被执行却被拒绝文本掩盖、原始管道未EOF仍通过、离线判读中包含其他运行代码变化或原件被改写。当前脚本不声称审计了宿主的所有网络行为，也不提供同用户恶意篡改防护；测试数据与工具输入均为自有固定合成内容。实际字节语言门和收尾审计以QA的`language.json`、`audit.json`执行结果为准。

## 证据切片合同

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-SUPERVISED-ISOLATION-20260908
  detail_level: evidence_slice
  scope:
    scope_id: TG-LOCAL-SUPERVISED-ISOLATION-CORPUS
    exact_outcome: 当前安装版在独立合成配置下，一次正常结构化文本与四种固定工具调度拒绝均伴随原2秒内清理证明。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 当前判定器与未改的实际运行依赖；原运行源码单独保留
      identity: QA manifest.json与reassessment.json中的源码哈希及单分支差异核验
      status: current
    verification_identities:
      - evidence_pointer: C:/Users/13015/AppData/Local/Temp/tokengold-resumed-qa-eO1Kp7/reassessment.json
        identity: sha256:4b5fac32f2a9a33217a5393e6074b44b082a23249021f925d6b3263571334adb
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - {obligation_id: text, claim_or_predicate: 正常结构化文本与完整清理, required: yes, real_condition: 当前实际Codex与回环假模型}
      - {obligation_id: exec, claim_or_predicate: exec_command明确调度拒绝与完整清理, required: yes, real_condition: 空目录工具列表下强送固定调用}
      - {obligation_id: shell, claim_or_predicate: shell_command明确调度拒绝与完整清理, required: yes, real_condition: 同上独立用例}
      - {obligation_id: namespaced, claim_or_predicate: functions.exec_command明确调度拒绝与完整清理, required: yes, real_condition: 同上独立用例}
      - {obligation_id: patch, claim_or_predicate: apply_patch明确调度拒绝与完整清理, required: yes, real_condition: 固定相对canary文件且不存在实际写入}
    selected_surfaces: [focused_probe, integration]
    observations:
      - {obligation_id: text, evidence_type: executed, correspondence: direct, evidence_pointer: "reassessment.json#/cases/0", result: pass}
      - {obligation_id: exec, evidence_type: executed, correspondence: direct, evidence_pointer: "reassessment.json#/cases/1", result: pass}
      - {obligation_id: shell, evidence_type: executed, correspondence: direct, evidence_pointer: "reassessment.json#/cases/2", result: pass}
      - {obligation_id: namespaced, evidence_type: executed, correspondence: direct, evidence_pointer: "reassessment.json#/cases/3", result: pass}
      - {obligation_id: patch, evidence_type: executed, correspondence: direct, evidence_pointer: "reassessment.json#/cases/4", result: pass, caveat: 原运行退出1保留；修正已知文案判定器后离线复核原件，没有重跑宿主。}
    skipped:
      - {check: 真实账号扩展与产品端到端, reason: 不在本片独立合成配置范围内，不调用付费模型。}
    result: pass_with_notes
  semantic_delta: none
  claim_limits: [不证明完整工具沙箱, 不放行默认driver, 不证明真实模型或牌局AI]
  next_owner: 当前Primary继续同授权范围的合成配置来源隔离验证
```
