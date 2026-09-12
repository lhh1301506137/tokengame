# 持续受管传输：实现与限定验证

## 实际交付

产品目录新增`src/host/windows-managed-host.cs`和`windows-managed-transport.cjs`，不再把整场牌局限制为旧探针的20秒。JS每2秒续约，原生10秒未收到续约就清理本次自有进程组；宿主输入封装为有界数据帧，不能冒充控制。根挂起创建、入匿名Job并核验后才恢复，根退出不代表后代退出。输出流式交付，状态和回执不保存模型正文、配置或凭据。

这只是持续传输候选，**Agent工厂尚未使用它、没有安装产品二进制**。没有改`run-agent.cjs`、driver、App Server客户端、权威规则、网页、登录或模型设置。低层客户端的既有来源限制与25秒响应/2秒清理期限保持。当前连接累计4MiB输出安全上限也保留，超限关闭，不承诺无限吞吐。

工程合同在`.trellis/spec/frontend/managed-host.md`实现前建立，收尾补充实际签名和竞态规则；Trellis检查兼正式自审。本片属于既有平台连接单元的L3/L4，不改变已确认L0–L2。runtime_profile为adaptive，项目采纳级别standard，continuous-risk为medium；既有同范围开发/离线测试授权继续，本片无新增许可申请。

## 过程与修补

1. 核对旧监督器和真实客户端，确认总寿命20秒不匹配持续空闲，也小于准备60秒。旧探针代码、期限及实机记录保持，不把旧通过转签给新协议。
2. 建立独立二进制控制通道：续约、宿主数据、输入结束、停止。控制头固定5字节，数据最多1MiB；JS待写最多2MiB。EOF允许250ms宽限，控制管道延后至多300ms关闭，让其间取消仍可覆盖宽限。停止无需另外启动named-event发送器。
3. 首次9项单元测试通过；首次6个本机进程场景均符合预期，但编译有两条volatile-by-ref警告。输出EOF只在Thread.Join后消费，将这两个字段改为普通bool，未抑制警告或降低断言。
4. 增加启动即取消和非法控制场景，第二轮8项通过、编译零输出。相邻7文件153项与7条变异通过。
5. 主体自审发现停止后的尚未发出RPC可能继续排空，导致STOP后又写入数据并被误判I/O故障。停止现在主动销毁输入队列，仅丢弃未发送请求，不承诺撤回已写出数据。新增回归10/10；撤销该行的变异实际触发断言失败，证明检查跑到了这一行为。
6. 最终同集154项通过、8条变异全部捕获且还原，重编译后的8个进程场景再次通过。没有将前两轮旧字节当作最终字节证据。

## 证据及成本

记录目录`C:/Users/13015/AppData/Local/Temp/tokengold-managed-checks-20260909/`简称QA。JSON保留真实命令、退出、stdout/stderr和墙钟；`verification.json`绑定本片7个源文件、检查结果、旧16个未变源文件及7份原锁。原件在本机临时目录，未提交，不能靠本报告替代原件。

| 记录 | 结果 | 墙钟 |
| --- | --- | --- |
| QA/adjacent.json | 修补前153通过，失败/取消/跳过0 | 10.058秒 |
| QA/mutations.json | 修补前7条捕获，存活/未评估0 | 3.673秒 |
| QA/queue-recheck.json | 新队列回归10通过 | 0.331秒 |
| QA/mutations-final.json | 最终8条捕获，存活/未评估0 | 4.872秒 |
| QA/adjacent-final.json | 最终154通过，失败/取消/跳过0 | 3.408秒 |

真实本机进程原件：

- 首轮`C:/Users/13015/AppData/Local/Temp/tokengold-managed-host-QNDFQw/result.json`：6场景、40.539秒，编译警告保留。
- 第二轮`C:/Users/13015/AppData/Local/Temp/tokengold-managed-host-7mdwBA/result.json`：8场景、42.899秒，零编译警告。
- 最终`C:/Users/13015/AppData/Local/Temp/tokengold-managed-host-g44NES/result.json`：8场景、44.398秒，零编译警告；SHA256为`5883501d24c7d8ac1996fecc16b6ab16a78dd3ec3d83af5fa4bf407d5d5d5964`。

最终正常空闲场景实际等待21.5秒后完成第2、3个合成回合，整个场景22.589秒，11次续约。正常EOF清理414ms，在途取消124ms，孤儿清理446ms，启动即取消368ms。它们均在客户端原2秒预算内取得肯定清理。

非法控制、租约失效和输出超限这三项是**故障拒收按预期通过**，不是宿主正常成功：原生回执passed=false，JS不发肯定close；租约/超限还保留泵未汇合或句柄未确认的事实。组完整清空、根退出和监督器实际close已观察，但不能据此补签正常清理。非法控制/租约用例的client.close实际约2.016/2.014秒后返回false；调度超预算不写成2秒内成功。

三轮共22次监督器启动与22次自编译假宿主根启动，不是Codex启动。三轮原生流程合计127.835秒；表内五个检查流程合计22.343秒。八个已记录流程墙钟合计150.178秒，部分并行，**不是用户等待时长**，变异子进程已包含不再重复累加。最早一次直接单测、语法/只读审计、开发和工具交互不在此合计，总工作成本unknown。集合重叠，不把测试数相加。

真实Codex、Sandbox、模型请求和费用均为0；原付费窗口未重开。未跑全库、Node22或浏览器；项目没有lint/typecheck脚本。JS语法检查和无参数合成入口的零执行检查通过。没有commit/push、归档或journal操作。

## 自审与下一步

限定裁决`APPROVE_WITH_NOTES / ai_generated / same_session_self`，审查者是本轮实际Primary，没有独立外部审查；载体Codex Desktop，provider/model未另测。审查范围包含新JS/C#、实际客户端调用方式、二进制封装和清理传播、回执负例、真实原始结果，以及最后的变异还原。反事实撤销运行身份、Job空组、字节比对、STOP回执、强杀拒收、单次spawn、精确限额或队列丢弃，断言均失败。

仍未闭合：

- 可信二进制构建/身份绑定、独占回执目录和Agent工厂接合。不能让产品import测试探针、在构造时自动编译或靠网页选择程序。
- 长连接4MiB累计输出后的明确处置、旧任务恢复/升级体验。没有重置额度或另建历史的自动重试。
- 根挂起创建至入Job之间若监督器被硬杀的窗口，尚未专项验证；既有kill-on-close不能覆盖尚未入组的进程。不能宣称任意崩溃零残留。
- Job是进程生命周期管理，不是文件/网络/工具权限沙箱，也不防同一系统账号的恶意进程。完整隔离、真实AI公开气泡和好友验收均未完成；默认driver继续关闭。

下一责任仍归当前任务恢复点，继续同范围工程接合，不需重新做本片相同测试来证明同一事实；代码变更影响的验证需按新字节重查。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-MANAGED-HOST-LIFECYCLE-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 产品持续受管传输候选
    exact_outcome: 限额内持续空闲多轮、控制分帧和自有组退出验证，不接默认入口。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity: {kind: exact_evidence_refs, scope: 本片源码和合成接合, identity: 'QA/verification.json，sha256:5157738b4669b233a414a023f1acb5f0649d43c8db756aff8c642ead8ab93bde', status: current}
    verification_identities:
      - {evidence_pointer: QA/adjacent-final.json, identity: 'sha256:cc8d5eac71923c3ae1507c3e29fe5a40223941d03f1634edb99193fd1ab5ade4', status: current}
      - {evidence_pointer: QA/mutations-final.json, identity: 'sha256:d333fb175c5fa1d65e27b4f6c0b8bf0eec798da6c2aae87b6dd1cdf1a670ff65', status: current}
      - {evidence_pointer: 本文最终原生result.json, identity: 'sha256:5883501d24c7d8ac1996fecc16b6ab16a78dd3ec3d83af5fa4bf407d5d5d5964', status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: lifetime, claim_or_predicate: 超过20秒空闲后同进程多轮，续约不改业务期限, required: yes, real_condition: 自编译假宿主与实际App Server客户端}
      - {obligation_id: ownership, claim_or_predicate: 根退出不当组退出，EOF和取消取得完整清理证据, required: yes, real_condition: 实际Windows Job和继承管道}
      - {obligation_id: rejection, claim_or_predicate: 失约超限非法帧及伪造回执不能给正常close, required: yes, real_condition: 实际原生故障和假管道反例}
    selected_surfaces: [integration, static]
    observations:
      - {obligation_id: lifetime, evidence_type: executed, correspondence: direct, evidence_pointer: 最终原生continuous, result: pass}
      - {obligation_id: ownership, evidence_type: executed, correspondence: direct, evidence_pointer: 最终原生stubborn/orphan/owner_eof/early, result: pass}
      - {obligation_id: rejection, evidence_type: executed, correspondence: direct, evidence_pointer: 最终原生invalid_control/lease/flood及QA/adjacent-final.json, result: pass, caveat: 故障关闭保持false，不当正常清理成功}
    skipped:
      - {check: Agent工厂与实际Codex路径, reason: 本片只交付可信传输候选，部署和接合尚未完成}
      - {check: 全库、Node22及浏览器, reason: 本片未改UI或业务路径，相关和原生接合已验证}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits: [不关闭MVP，不证明完整隔离、真实AI或任意崩溃零残留。]
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
