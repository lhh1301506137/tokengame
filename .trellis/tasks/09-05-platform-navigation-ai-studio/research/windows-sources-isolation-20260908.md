# 合成 MCP/Skill 来源对照：发现夹具外用户技能，停止实机

## 当前结论

本片没有完成来源隔离验证。实际安装版 Codex 的启用来源对照收到一次本地假模型回复、正常清理，但请求中出现真实用户 `.agents/skills` 的技能条目。替换子进程的 HOME、USERPROFILE 和 CODEX_HOME，并不能证明所有技能发现根都已隔离。受限游戏任务对照尚未运行；不把启用来源的对照缺陷直接归因于产品六项限制失效。

已暂停此运行器后继实机，保留新旧锁与失败原件。后续只可先做无真实宿主的根目录解析研究与隔离方案准备；不能删除锁、重跑相同对照、扩大到真实账号或启用默认 driver。当前缺的是可验证的来源隔离方法，不是又缺一次普通测试授权。用户的平台目标、扑克与 AI 的职责、独立游戏任务路线未改；不由本片重开 L0–L2 或宣告 MVP 完成。

## 实际顺序与分项事实

1. 消费 DEC-20260908-005/006 的零费用阶段授权。复用上批已经编译并按四份原生源码及二进制哈希核验的监督器，不重跑旧五个工具拒绝用例。新增运行器默认关闭、固定假认证、回环服务、独立临时目录；控制组只把线程请求中的两个 orchestrator 来源开关改成 true，其他请求限制不变。
2. 新 MCP 夹具只提供一个无副作用工具，初始化、目录读取和调用分别记账；不执行命令、文件操作或网络操作。合成 Skill 含唯一目录标记。先取得正向来源证据，才可进入受限组。初始 7/7 单测、6 条变异通过。
3. 运行一次实际 Codex 对照。一个 App Server 根进程、两个合成 MCP 实例，分别完成 initialize 与 tools/list；工具调用数 0。模型请求包含 Skill 标记、5 个顶层工具条目，以及 tool_search 中的合成 MCP 来源名。顶层条目数不是展开后的可调用函数总数。宿主返回预设结构化文字；这是固定本地 SSE，不是真实模型推理。
4. 原判定错误要求 MCP 工具描述标记立即出现，未识别延迟发现的来源名，因此原整体 exit 1、case_passed=false。此时运行器已阻断受限组。读取原请求后还发现三条技能根中有一条来自真实用户目录，且实际技能名称/描述进入本地请求。没有发往付费或公网模型；不能进一步声称“没有读取真实用户文件”或“整个宿主只有合成数据”。
5. 立即停止后继实机，保留原回执。只修补离线判定：识别精确的延迟 MCP 来源；出现夹具外或无法识别的技能目录时失败，未来不再保留这种请求正文。该检查发生在宿主已经发现文件之后，**不是读取前沙箱**，未解决真实来源扫描问题。离线反例通过，未重跑宿主，原 false/exit 1 保持。

清理实测：client.close 为 129.2658ms；原生清理片段为 53.6551ms；原根退出码 0、Job 空组、自然 EOF、转发线程与自有句柄关闭均肯定。清理成功不抵消来源范围失败。整次运行器内部 1527.2921ms，外层命令 1633.6995ms；控制用例内部 730.0372ms。三种时长起止不同，不相加充当模型延迟。未重新编译监督器。

## 根因线索与证据边界

- 固定版本 [host_roots.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/host_roots.rs) 调用 `dirs::home_dir()`，除了 CODEX_HOME 对应技能目录，还添加该主目录下的 `.agents/skills`。这与本次出现夹具外根的事实一致，不是全机文件访问审计。
- 同版本 [loader/host.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/loader/host.rs) 的技能元数据解析使用 `read_file_text(..., sandbox: None)`。所以“未调用技能工具”不能推出“未发现或读取技能文件”。本机二进制哈希已绑定，但没有证明它逐字节由该开源提交构建。
- 固定 Cargo.lock 的 dirs 为 6.0.0、dirs-sys 为 0.5.0；[dirs-sys 源码](https://docs.rs/dirs-sys/0.5.0/src/dirs_sys/lib.rs.html#150-174)提供 Windows Known Folder 查询。具体所有调用、实际读取的全部文件集合与范围仍 unknown；不凭环境变量写入成功证明 Windows 主目录重定向。
- [官方配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)支持合成 stdio MCP 的 command/args/cwd、必需初始化和超时配置；[App Server 技能文档](https://learn.chatgpt.com/docs/app-server#skills)说明技能目录与显式注入接口。文档不能替代本次目录、正文及进程实测。
- 旧干净配置下四类调用的明确拒绝与清理证据仍保留原范围；不能外推为带真实扩展的隔离，也不能因本次发现而倒推旧运行具体读了哪些文件。旧“环境变量未继承真实认证”的单测只证明环境对象，不是所有 OS 来源都隔离。

## 工件、原件与费用

当前实现范围只有以下四个测试支持文件；产品客户端、Agent、默认 driver、Web 与配置均未改：

- `test-support/synthetic-source-fixtures.cjs`：合成 MCP/Skill 来源。
- `test-support/windows-codex-sources-probe.cjs`：实际客户端、固定控制差异、来源与清理判定。
- `test/windows-codex-sources-probe.test.cjs`：默认无副作用、精确开关、假端点、正向分母、夹具外目录与物理清理反例。
- `test-support/mutations/windows-codex-sources.json`：8 条判定器变异。

原运行目录：`C:/Users/13015/AppData/Local/Temp/tokengold-sources-isolation-20260908/3c118568-ebc9-4098-b89a-118a640c9307`。原始请求含用户技能元数据，仅保留本机，不复制到 Git 或分享包。新阶段 `stage.lock` 保留；此前两个阶段的原件和旧清理未知锁未改。

本轮 QA：`C:/Users/13015/AppData/Local/Temp/tokengold-sources-qa-khqEmL`。`live.txt`、`live-command.json` 保留唯一实机运行及退出；`offline-observation.json` 只保存派生结果与原件哈希，不复制用户技能正文；`final-checks.json`、两份 final 日志记录实际检查；`manifest.json` 绑定运行前身份、当前源文件与证据文件。

关键 SHA-256：

| 工件 | SHA-256 |
| --- | --- |
| 原整体 result.json | `83559a300eca05c49f3a0df30fe727de9a8f92291dca07e2d9f61c535f1962ba` |
| 原 control/result.json | `d7017f3faef90eee51bf9530f6fb2f888cba6b5eff72e0257a69e7f520d8ddce` |
| 原 control/request-1.json | `059dd649823f243ce2e388690cf6011cbc1b754cb97518e0814bc584959b7574` |
| 当前证据 manifest.json | `935dc62f0cf4de7e7515f5015cf3f3ff52dd74f7035bed4c941ee8abf3f94c95` |
| 未改产品客户端 | `68e033c1b7c334d52de6366baaf36e0d1baaab8e0d3a08ac55311558cc54df62` |

最终 Node 24.13.1 相关六文件 **76/76**，fail/cancelled/skipped/todo 全 0；TAP 2740.6721ms、wall 2825.7419ms。8 条专项变异全部 KILLED、未评估 0，wall 7766.9472ms；其中 6 条为初次检查后重跑，不应累计成 14 个不同变异。最终新增文件独立单测 8/8 属于上述 76 项，不另加总。没有全量 npm test、Node 22、浏览器、真实 Agent、真实模型或好友验收；这些未改路径与本片失败不值得以重复全库冒充解决。

本片实际 Codex 启动 1 次，假模型 HTTP 请求 1 次，真实模型调用 0、费用 0。开发阅读、编写、文档和工具调用的总成本 unknown；不能把测试 wall 当完整开发成本。

## 检查与后继边界

按 Trellis 进行实现后的独立检查轮次，整体判定 `REQUEST_CHANGES / ai_generated / same_session_self`：来源隔离不能通过，默认 driver 继续关闭。离线测试支持修补通过不升级为实机修复成功。实际 reviewer 为当前 Primary，载体 Codex Desktop，provider/model 身份未独立核验；不宣称外部或不同模型审计。直接反证已足够否定本片，不另派审查者重复发现它。

质量信号：前片拒绝文案、本片延迟目录都有判定器的表示假设；本片更实质的问题是把环境对象隔离外推成文件来源隔离。当前本地防复发落在真实请求目录检查与相关变异，不修改全局 Dual。测试运行器判定已修补，实际来源防读仍 open。没有删除用户技能来让测试通过，也没有把用户确认当成技术证据。

能改变当前否决的证据：先有不会访问真实用户技能根的可解释启动方案，再在其实际配置中取得正向来源、受限来源与原清理合同三项对照。新增 Windows 用户、系统设置或其他权限环境属于单独风险，不能自行执行；若必须采用这类方案，再提交具体选择。优先研究现有宿主是否有读取前的来源限制；仅再加提示词、改环境变量或隐藏目录文案不够。

实际字节语言检查与最终哈希审计分别存于上述 QA 的 `language.json`、`audit.json`；未 commit/push。此记录不将临时证据宣称为受控 Git 产物。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-SYNTHETIC-SOURCES-20260908
  detail_level: evidence_slice
  scope:
    scope_id: TG-LOCAL-SYNTHETIC-SOURCE-ISOLATION
    exact_outcome: 合成扩展来源真实可见，受限游戏任务排除来源，并在原期限内清理
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 本片运行、离线修补与限定测试支持
      identity: manifest.json 的 original_run_hashes 与 files 分开绑定
      status: current
    verification_identities:
      - evidence_pointer: 本文 QA 的 manifest.json
        identity: sha256:935dc62f0cf4de7e7515f5015cf3f3ff52dd74f7035bed4c941ee8abf3f94c95
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - {obligation_id: sources, claim_or_predicate: 正向目录仅来自合成夹具, required: yes, real_condition: 启用两个来源开关的实际安装版}
      - {obligation_id: restricted, claim_or_predicate: 游戏任务排除合成扩展目录, required: yes, real_condition: 同配置下实际受限任务}
      - {obligation_id: cleanup, claim_or_predicate: 本次已启动进程与管道在原2秒内清理, required: yes, real_condition: 实际对照进程及其MCP后代}
    selected_surfaces: [focused_probe, integration, inspection]
    observations:
      - obligation_id: sources
        evidence_type: executed
        correspondence: direct
        evidence_pointer: 本文原目录的 control/request-1.json 与 QA/offline-observation.json#/offline_sources
        result: fail
        caveat: 原延迟目录判定漏项已离线修正，但夹具外根仍直接反证合成范围；原退出不改
      - obligation_id: restricted
        evidence_type: not_run
        correspondence: direct
        evidence_pointer: 本文原目录的 result.json#/cases
        result: not_run
        caveat: 控制组失败即停止，只有control一项
      - obligation_id: cleanup
        evidence_type: executed
        correspondence: direct
        evidence_pointer: 本文原目录的 control/result.json#/transport 与 client_close_ms
        result: pass
        caveat: 只证明本次清理，不抵消来源范围失败
    result: fail
  semantic_delta: none
  state: blocked
  claim_limits: [受限组未执行, 来源读取前隔离未解决, 不代表真实模型或牌局验收]
  next_owner: 当前Primary先完成来源隔离方案的安全只读研究
```
