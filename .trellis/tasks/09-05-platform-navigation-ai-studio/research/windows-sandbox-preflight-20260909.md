# Windows Sandbox 重启后自检

## 结论与范围

2026-09-09用户报告“已重启”，只读查询确认本次启动时间为06:48:24。Windows Sandbox组件已启用，启动器存在；随后实际启动一份受限配置，完成只读输入、独立输出与本地回环通信自检，沙盒已关闭。不是仅凭安装状态判定可用。

这是DEC-20260908-007授权的测试环境准备，不改变玩家的部署要求、平台方案或默认driver。实际启动Sandbox一次、Codex零次、模型调用和费用均零；没有重放旧本机运行器、读取真实账号或工作资料、删除旧锁、修改Codex配置、自动重启宿主或commit/push。

原始证据目录：`C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-preflight-20260909/ba01ee81-d956-4b0c-9f96-52f6ee6fcb87/`。下文文件名相对该目录，最终汇总为`final-observation.json`，SHA256为`58a58aadf9b696ca61d1f67a444c13bd87bccb25dcd3adcd437d602e65eeb774`。原件位于本机临时目录，不冒称已提交。

## 实际过程

1. 重启后组件InstallState=1，`WindowsSandbox.exe`存在；CBS和Windows Update仍有待重启标记。当天CBS另有系统更新活动，但待重启标记的精确原因unknown。没有因此要求用户盲目重复重启或运行系统修复。
2. 最初当前用户没有Sandbox应用包或`wsb.exe`。`hcsdiag list`退出1且无输出，不据此声称没有虚拟机，也未提升系统权限。
3. 新增`test-support/windows-sandbox-preflight.ps1`，默认调用只报告disabled；显式调用先校验实际Windows身份、Known Folder、固定脚本目录和本次UUID。身份门之前不读夹具、不写结果、不打开端口或执行关机。在当前工作系统实际调用验证被拒收，退出2。
4. 用自建`.wsb`只映射两份自制输入文件到`C:\TokenGoldInput`，只读；空结果目录映射到`C:\TokenGoldOutput`，可写。网络、剪贴板、GPU、音频、视频和打印机共享均显式关闭。输入没有Node、Codex、认证、真实技能或完整仓库。配置及脚本哈希在`package-checks.json`，不把静态配置检查等同运行隔离。
5. 07:59:28以该配置启动。首次启动期间系统安装并注册`MicrosoftWindows.WindowsSandbox_0.8.107.0_x64__cw5n1h2txyewy`；08:00:13的应用部署事件400/478/613证明注册完成。旧启动器在约46186毫秒时退出0，那个观察时刻结果尚未出现，原`launch-result.json`保留，不修改成当时已成功。
6. 同一次启动的沙盒稍后于08:00:31开始执行，约8534.86毫秒完成自检。结果随后导出，不是第二次启动或重跑。此前“未见结果”的中间观察不能作为整个Sandbox运行的终态；以后优先使用新版CLI的明确实例与运行结果，不将旧启动器的exit当沙盒完成。
7. 自检先验证自身和输入哈希，实际尝试写只读映射并收到拒绝；活动网卡和默认路由均为0。只连接自身127.0.0.1临时TCP监听器，双向核对本次随机挑战，随后关闭双方连接和监听器。没有向外网发送测试请求。
8. 仅在已通过真实沙盒身份门后，对沙盒自身安排5秒后关机。结果导出后，新增可用的`wsb list --raw`实际返回空实例集合，同时未见Sandbox相关进程；不是仅凭shutdown命令返回0判断清理成功。最终复核输入目录仍只有原两文件、源文件与实测字节相同。

## 验证、成本和边界

- 实际Windows Sandbox自检一次通过；当前字节的PowerShell解析错误0，默认入口退出0、误在宿主显式调用退出2。配置映射和源身份静态检查通过，最终观察逐字段核对，不仅接受passed标签。
- 约46.186秒是首次启动器生命周期；约8.535秒是客体脚本耗时。两者不等于完整端到端时长，不能简单相加作总成本；应用注册、客体启动、观察间隔及阅读开发耗时另在原件时间戳中，未汇总为性能指标。
- 未跑全量npm测试、Node22/24矩阵、变异或浏览器：本次只加隔离环境的PowerShell自检，不修改产品JS、牌局或Web。没有把之前的2202项等历史结果重标为本次验证。
- 本次证明这份具体配置和本机环境可承载后继合成验证；不证明任意恶意代码沙箱、任意文件读取前保护、真实Codex工具隔离、真实AI气泡或双真人验收。没有做额外剪贴板/设备内容探测；这些禁用项的证据仅为实际启动配置。
- 之前本机来源越界失败、两份旧阶段锁和原产品driver关闭保持。新的环境准备成功不改写这些历史，也不放行旧本机路径。

## 当前恢复动作

下一步在已验证的独立Windows环境中准备精确的合成Codex/Skill/MCP输入，承接DEC005/006/007既有阶段授权。需要重新绑定客体路径、固定二进制与源文件身份，并通过新版`wsb`实例ID控制生命周期；不能直接调用写死真实用户路径的旧`windows-codex-sources-probe.cjs --run`，也不能复制完整仓库、真实HOME或认证目录。后继来源对照本轮未执行，必须先有正向合成来源证据，再判断受限任务；不把空白环境当隔离通过。

没有新增用户权限问题。Windows Update的待重启标记仍另存为系统事实，但本次Sandbox已实际完成，不能把它单独当作当前测试环境不可用的证据。后继若出现清理不明、来源越界或实际权限扩展，按原停止边界处理。

## 限定检查

Trellis检查兼实施后的正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`；实际模型身份unknown/unverified，不是独立外审或用户验收。检查范围为新脚本、精确配置、真实导出结果及当前恢复文字：实际身份门先于任何副作用，只共享自有合成文件，监听器和客体已收尾，不含产品或账户修改。关键限制是旧启动器会转交新版应用，原初期终态判断不可靠；通过保留中间记录及最终CLI/客体事实纠正，不增加一次启动来掩盖问题。静态检查、客体运行与历史本机失败保持不同证据层级。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-SANDBOX-PREFLIGHT-20260909
  detail_level: evidence_slice
  scope:
    scope_id: Windows隔离测试环境基础自检
    exact_outcome: 精确合成输入只读、结果独立导出、无活动外网接口且本地回环可用，验证结束后客体已关闭。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 自检脚本与本次WSB配置，不含产品实现
      identity: C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-preflight-20260909/ba01ee81-d956-4b0c-9f96-52f6ee6fcb87/package-checks.json
      status: current
    verification_identities:
      - evidence_pointer: C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-preflight-20260909/ba01ee81-d956-4b0c-9f96-52f6ee6fcb87/final-observation.json
        identity: sha256:58a58aadf9b696ca61d1f67a444c13bd87bccb25dcd3adcd437d602e65eeb774
        status: current
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: input, claim_or_predicate: 本次输入身份一致且映射拒绝写入, required: yes, real_condition: 实际客体校验并尝试创建合成文件}
      - {obligation_id: network, claim_or_predicate: 客体没有活动网卡或默认路由且自身回环可通信, required: yes, real_condition: 客体查询和双向TCP挑战}
      - {obligation_id: export, claim_or_predicate: 客体运行结果导出到独立空目录, required: yes, real_condition: 宿主读取并核对本次UUID结果}
      - {obligation_id: cleanup, claim_or_predicate: 结束后无存续Sandbox实例, required: yes, real_condition: 新版CLI列举加相关进程观察}
    selected_surfaces: [inspection, static, focused_probe]
    observations:
      - {obligation_id: input, evidence_type: executed, correspondence: direct, evidence_pointer: 'final-observation.json#/guest_receipt/input_write_denied', result: pass, caveat: 文件完整路径见本记录证据目录；输入身份另由同一客体回执input_manifest_matches及source_matches_tested_input确认}
      - {obligation_id: network, evidence_type: executed, correspondence: direct, evidence_pointer: 'final-observation.json#/guest_receipt', result: pass, caveat: 仅检查该对象内网卡计数、默认路由计数与loopback_roundtrip；不声称完整网络攻击隔离}
      - {obligation_id: export, evidence_type: executed, correspondence: direct, evidence_pointer: 'final-observation.json#/guest_receipt/run_id', result: pass}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 'final-observation.json#/cli_environments', result: pass, caveat: cli_list_exit为0且processes_after也为空；原启动器退出不足以单独证明}
    skipped:
      - {check: 实际Codex合成来源对照、付费模型和牌局, reason: 本片仅准备独立测试环境，未把这些程序或数据放入客体}
      - {check: npm全库、变异、Node矩阵和浏览器, reason: 产品源码未变；直接验证当前PowerShell入口和Sandbox接缝}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits:
    - 环境自检不关闭工具隔离或任何MVP验收节点。
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
