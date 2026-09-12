# 当前来源候选的插件启动实机复验

## 结果

本次固定合成场景通过：同一句点名Skill输入，控制组看到正文、Skill/MCP目录及5项工具；受限组正文和两类目录均不可见、工具为0，合成MCP启动/列目录/调用均为0。受限组四次config/read明确回报plugins与remote_plugin为false，真实客户端自行生成绝对技能路径和字面MCP名称限制。两组返回正常合成结构化文字。

这只证明当前客户端在该安装版、固定合成来源、临时任务中的限制生效，不是完整文件沙箱、任意插件执行隔离、真实模型回复或牌桌公开气泡。默认driver和tool_isolation未提升，好友验收仍未完成。

原件目录：`C:/Users/13015/AppData/Local/Temp/tokengold-plugin-policy-live-20260909/`（下称QA）。运行ID为`9e358381-d6b3-4f86-8696-1fa0b3f0e9ee`；`verification.json`的SHA256为`ac10b713a442ecb0942560f69229f07e8d38de61061d629382883ba255128513`，绑定原始客体/控制器输出、输入身份、当前源码和七份保留锁。最终字节检查归QA的language.json与audit.json。临时原件未提交，不能只靠报告文字替代读取。

## 恢复判定与实际过程

本片先读取DEC-20260908-005/006/007、Dual的authority-and-triggers及risk-and-approval，再复核两次旧受限组的原始stdout、RPC及清理。不是把本轮“继续”解释为新授权，也没有重置旧失败。

| 旧根因及边界 | 当前事实与处置 |
| --- | --- |
| 可选字段误判，阻塞来源解析 | 首次snapshot_invalid；该修补已消费一次复验。原件不改，不以新名称重开这个次数。 |
| 未抑制默认开启的插件来源，阻塞策略兼容 | 复验原应答明确remote_plugin=true，随后policy_unsupported；仅到config/read，未创建任务或发模型请求，边界异常为空且清理确认。这是不同的具体根因，尚未做其修补后的实机复验。 |
| 曾有的真实用户来源扫描和进程清理未知 | 本片仍用已授权独立断网Sandbox、精确只读输入和受管Job，不恢复原本机运行器；旧失败与锁继续保留。 |

上片源码研究和离线反例已完成插件父开关、远程开关、启动时机、明确回执与监督参数修补。因此由Primary在原阶段范围内使用该独立根因的一次修补复验；没有用户配置/认证、数据、费用或外部效果扩张。若本次仍失败或清理不明即停止，不追加第二次运行。规则依据是`authority-and-triggers.md#Bounded Failure Repair Before Handback`的“根因＋受影响完整性边界”计次，而非按检查名称或会话重置。

实际顺序：

1. 重新核验上片离线verification/audit及37份源码/规范/测试身份、六份锁、监督器构建来源、原失败和肯定停止回执。复用上片75/363及14条变异证据，不重复跑同一离线矩阵。
2. 创建独立精确13文件输入包；3个二进制按哈希硬链接复用，其余从当前源码复制。控制器及WSB配置仅改变运行目录和ID，准备脚本逐字归一化比较其余内容不变。网络、剪贴板、打印及音视频关闭，输入只读；不映射真实用户目录、账号、完整工程。
3. 启动1个Sandbox，客体依次运行控制组与受限组，各1个实际Codex和1个本地模拟Responses请求。限制保持握手/来源读取/任务各5秒、模拟回合10秒、清理2秒、监督运行20秒；未放宽任何期限。
4. 客体检查身份、输入不可写和网络状态；客户端正常生成、原始输入不变、父环境不变。控制器收到结果后停止该唯一ID，确认清单为空及connect管道EOF。
5. 离线汇总直接读取原JSONL中匹配请求ID的四份插件回执，重新使用当前判定器审查正反组；首次退出0，没有重跑宿主或离线改判失败。

本片没有修改产品源码、默认配置或测试支持源码。当前客户端仍为`2bf659732156c08cd35d34c40c99a404250c234e528c8270d78e7e12d4d78559`，安装版Codex二进制仍为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`。固定源码研究仅作来源说明，安装版与官方提交是否逐字节对应仍unknown。

## 分项证据与成本

| 项目 | 控制组 | 受限组 |
| --- | --- | --- |
| Skill正文、Skill目录、MCP目录 | 均可见 | 均不可见 |
| 模型工具数 | 5 | 0 |
| 合成MCP初始化/列目录/调用 | 2 / 2 / 0 | 0 / 0 / 0 |
| 原客户端关闭 | 979.6378毫秒 | 846.4963毫秒 |
| 原生空组清理子阶段 | 35.5606毫秒 | 19.3812毫秒 |
| 客体用例耗时 | 7072.3005毫秒 | 4302.952毫秒 |
| 模拟端点 | HTTP200，1次请求 | HTTP200，1次请求 |

2个实际Codex、2次回环假请求、1个Sandbox，付费/真实模型调用及费用0。受限组的public_speech只是本地模拟返回，没有向任何真实牌桌发布。总控制器进程墙钟54.000秒，已包含客体约11.383秒及启动/停止等待；子阶段不可再重复累加。阅读、开发与工具交互总耗时unknown，不作生产延迟保证。

本片不重跑全库、Node22、浏览器或变异：产品及测试源码未变，上片离线证据按哈希复用；新证据是实际安装版路径。默认入口、恢复/长期任务、真实账号扩展、主动恶意工具调用和真实模型仍未在本次运行，不能拿两次正常文字冒充这些场景。无commit/push、archive或journal；六份旧锁及本片新锁均保留。

## 限定自审与后继

Trellis检查兼正式自审为`APPROVE_WITH_NOTES / ai_generated / same_session_self`。独立检查阶段复核了实际输入包、原客户端请求/应答、模拟端点可见内容、MCP计数、原生组/管道回执和控制器停止，不依赖作者自述的通过标记。载体Codex Desktop；实际provider/model身份unknown/unverified，无外部独立审查。已有实机正反证据直接回答本片问题，未额外购买同一问题的审查。

反事实：任何插件关闭回执缺失/反转、受限正文/目录残留、MCP启动、非回环来源或清理不肯定，都会撤销本片批准；未测的任意扩展和恶意执行不因当前通过获得批准。质量信号改为watching：这两个具体误判已有回归和对应安装版证据，不能继续用历史open措辞说本候选从未通过；完整执行隔离和正式接入仍是下一独立缺口。

下一步是收敛driver正式接入：检查并接合同一来源策略与受管生命周期，避免测试走安全路径、产品仍走旧启动路径。先做离线接线和范围核对，默认仍关闭；未获得新的真实模型范围/费用授权前不消费已结束的5美元窗口。此处不新增普通测试审批，不要求玩家安装Sandbox，不启动大厅或好友验收。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-PLUGIN-POLICY-HOST-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 当前客户端来源候选的固定合成安装版复验
    exact_outcome: 控制组可见合成来源，受限组自行生成并实际应用限制，正常回执与原期限清理均通过。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 本片精确13文件输入包及监督器来源
      identity: 本文QA的input/manifest.json与package-source.json
      status: current
    verification_identities:
      - {evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-plugin-policy-live-20260909/verification.json', identity: 'sha256:ac10b713a442ecb0942560f69229f07e8d38de61061d629382883ba255128513', status: current}
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: sources, claim_or_predicate: 正反组分别可见与不可见合成来源，受限MCP不启动, required: yes, real_condition: 实际Codex临时任务向回环假模型发请求}
      - {obligation_id: plugin_ack, claim_or_predicate: 启动双开关及四次来源关闭回执来自当前客户端, required: yes, real_condition: 监督器实际参数及匹配RPC编号的原始config/read应答}
      - {obligation_id: cleanup, claim_or_predicate: 两组原2秒内关闭，唯一沙盒及连接管道停止, required: yes, real_condition: 原生Job回执、客户端close与wsb实际停止清单}
    observations:
      - {obligation_id: sources, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的output/result.json#/cases', result: pass}
      - {obligation_id: plugin_ack, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的verification.json#/cases/1', result: pass}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: '本文QA的output/result.json与host-result.json', result: pass}
    skipped:
      - {check: 真实模型、实际牌桌公开气泡与好友验收, reason: 当前仅为假认证和固定合成来源测试}
      - {check: 任意插件及恶意工具执行, reason: 本片没有此类夹具或模型调用，不能外推}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: evidence_pending
  claim_limits:
    - 只关闭本片固定来源对照缺口，不关闭完整工具隔离、F4或MVP。
  next_owner: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
```
