# 宿主扩展来源检查：客户端准备接缝

## 本片结果

新增可信本机客户端的显式`inspectExtensionSources()`，按固定游戏目录读取配置与技能元数据；不接受调用者目录或任意RPC，不创建任务、不发模型回合、不写配置。元数据结构异常、技能发现出错、查询期间来源变化、关闭和超时均拒收，不返回半份清单。

这是产品客户端中的读取接缝，不是来源限制生成器或完整隔离方案。当前没有driver、Agent或UI消费者自动调用它，正常启动/恢复的工具约束和默认driver关闭不变。输出固定`complete:false / isolation_verified:false`，即使清单为空也不能提升能力状态。

Node24.13.1最终定向54/54、相邻13文件327/327通过，7条新变异全部捕获并核验源码还原。客户端确有修改，不能把上片沙盒结果改记为本修订实测。本轮实际Codex、Sandbox、模型调用和模型费用均0，无commit/push。

原件目录（下文QA）：`C:/Users/13015/AppData/Local/Temp/tokengold-source-inspection-20260909/`。汇总`verification.json`的SHA256为`8089cfc5c90b194db28e3d9a75963dbf6e072396fede77c8b6dbc0836c398c7a`，绑定各次原日志、源码、测试和四份保留锁；它是本机未提交证据。当前客户端SHA256为`d12c155028fe408024bbcb9caa8584038f2c8fdff14c5509e1a927be456ec81b`。

## 接口依据与边界

先核对官方接口和固定源码，再写`.trellis/spec/frontend/harness-driver.md`的七项检查合同。没有读取用户真实配置/技能来猜字段，也没有试运行真实宿主。

- [App Server官方说明](https://learn.chatgpt.com/docs/app-server#api-overview)提供`config/read`和按cwd刷新技能的`skills/list`；`plugin/list/read`仍注明开发中、不供生产客户端使用。本片没有采用这些插件实验接口，也不把已运行MCP的工具目录当全部来源。
- 固定源码提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`的[配置读取应答](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/schema/typescript/v2/ConfigReadResponse.ts)规定config、origins和可为空的layers；[来源元数据](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/schema/typescript/v2/ConfigLayerMetadata.ts)含来源与版本；[技能元数据](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server-protocol/schema/typescript/v2/SkillMetadata.ts)含路径、启用状态和pluginId。源码合同不等于已安装二进制的实测；版本不兼容时拒收，不猜缺失字段默认值。

握手后固定执行：`config/read → skills/list(forceReload:true) → config/read`，三次读取均使用构造时可信的游戏cwd，不把进程的configCwd误当游戏目录。握手保留原预算；三次读取、投影和比较另共用一次requestTimeoutMs预算，异步返回和最终交付前复查单调时钟。

输出只保留MCP/已配置插件名称与明确启用状态（未给出为null），以及技能名称、scope、enabled和是否归插件所有。原config、origins、命令、参数、环境、认证、路径、描述、依赖、插件ID及模型设置不进入结果或错误；这是字段最小化，不是对名称中任意秘密的检测。完整配置应答会经过本机进程内存，来源路径/版本只供同次比较，不落日志、不持久化、不发送模型。

技能结果须恰有一个匹配cwd；发现错误整体失败，同名不同路径保留，重复路径拒收。配置来源版本及已投影元数据先后不一致，或期间收到`skills/changed`，均拒收。排序变化不误报；同一在途检查共用Promise，完成或拒收后的显式调用重新查询，没有自动重试。关闭采用既有client.close，未新增单次检查的AbortSignal接口。

两个读取不是原子快照：只检查已投影元数据、宿主返回的来源版本和已收到的技能变化通知，未证明全部配置被冻结。列表不是完整插件/Hook/应用清单，也不含可直接生成限制的全部来源选择器。客户端不直接读取技能文件或请求正文，不代表宿主启动/发现不会读文件或初始化扩展。

## 自审修补与验证成本

初版定向51/51通过后，自审发现最后RPC的及时返回不能保证后续投影仍在预算内。先加一条反例，观察`Missing expected rejection`、1项失败；再补最终时钟检查。另补在途RPC超时不再读下一配置、拒收后显式重查的回归。初版绿测、故意红测和修补后的结果分别保留，没有覆盖为首次全绿。

| 实际运行 | 结果 | 进程墙钟 |
| --- | --- | --- |
| 初版来源/错误注册定向 | 51/51 | 1123.2747毫秒 |
| 最终投影截止反例，修补前 | 1失败、0通过，预期红测 | 233.3016毫秒 |
| 修补后定向 | 54/54 | 491.3791毫秒 |
| 新来源变异套件 | 7捕获、0存活、0未评估 | 2954.2002毫秒 |
| 相邻13文件回归 | 327/327 | 14764.8749毫秒 |

最终定向和相邻集均fail/cancelled/skipped/todo=0，TAP时长分别379.1071与14662.8274毫秒。五个记录流程合计约19.567秒；变异时长已包含其基线与七次注入，不能另加。各集有覆盖重叠，不能把51、54和327相加当不同测试总数。阅读、开发、工具交互的总时长unknown。

七个变异分别放出私有字段、接收错误cwd、忽略发现错误、忽略配置变化、忽略技能变化、复用技能缓存、删掉最终截止检查；均由对应行为断言捕获，不靠语法错误或取消测试假通过。变异前后客户端哈希相同。相邻集覆盖真实客户端、driver、诊断、Agent设备连接、错误注册及合成监督/来源支持；没有启动实际Codex或浏览器。

四个本片JS文件语法检查和`git diff --check`通过；项目没有独立lint/type-check脚本，不虚报它们。未重跑全库、Node22、浏览器、旧变异或沙盒：本片新增显式内部方法及来源通知计数，不改变UI/权威或默认调用路径；对直接消费者和相邻测试作当前修订回归。历史全库2202及上片沙盒1次/实际Codex2次只属于各自旧修订，不是本片成绩。

## 授权、限定复核与下一步

沿用户DEC002的同路线普通开发/本地测试及DEC005/006/007的阶段边界推进，没有新增授权门。Dual/Trellis要求保持来源、截止、证据归属与中文记录，但没有指定必须实现本方法；选择这个准备接缝是Primary工程判断。采用Adaptive当前主线程内联执行，不改运行配置、不创建代理任务。风险仍medium/default_medium、manual_closeout；真实账号/配置、已消费付费窗口、全部旧失败及四份锁不动。

实施后的Trellis检查兼正式自审为`APPROVE_WITH_NOTES / ai_generated / same_session_self`。直接审阅当前代码、调用者检索、规范、定向与相邻日志、变异原因和还原哈希，确认没有公开/持久化消费者或默认启用路径。实际审查载体为Codex Desktop，provider/model身份unknown/unverified，非独立外审、非真人验收；未调用外审，原因`self_review_sufficient`：这是可逆、显式、具有直接反例的单个L3准备单元，不采纳新基础架构或关闭重要节点。

反事实：若真实宿主的元数据接口形状不符、发现会隐含启用来源，或后续调用者把这份部分清单直接用于放行，则本片不能支持该接线；需要对应修补或另验。未验证安装版读取行为、完整来源覆盖、限制应用、恢复/长期变化、真实AI气泡与好友验收。通过结论仅依赖本片实际执行/读取的证据；旧实机和授权分别保留历史实测、用户决定含义，不采信口头“已完成”。

下一步把来源选择器与逐项限制的构造、应用、未知来源拒收绑定为同一可信宿主准备操作，先离线验证新建/恢复/临时任务的一致性；不能从这份去路径的显示元数据直接拼接任意配置键，也不能硬编码合成来源。若宿主无法完整约束某来源，保持该能力未验证，不静默启用。默认driver关闭，真实模型与好友验收仍待后续直接证据，不更改“无需玩家配置API key、工作与游戏任务隔离”的已确认路线。

实际文档字节的语言检查及最终文件身份记录归QA的`language.json`与`audit.json`，不另建语言台账。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-EXTENSION-SOURCE-INSPECTION-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 可信客户端的显式扩展来源元数据检查
    exact_outcome: 固定游戏目录的有界只读检查返回最小元数据，异常、变化、关闭和截止拒收；不放行模型或完整来源能力。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 客户端、错误注册、相关测试、变异和规范
      identity: 本文QA的verification.json#/source_files
      status: current
    verification_identities:
      - evidence_pointer: 本文QA的verification.json
        identity: sha256:8089cfc5c90b194db28e3d9a75963dbf6e072396fede77c8b6dbc0836c398c7a
        status: current
    freshness: current
  acceptance:
    derivation_timing: before_current_implementation
    obligations:
      - {obligation_id: scoped_read, claim_or_predicate: 固定目录和RPC顺序且只输出最小元数据，不创建任务或写配置, required: yes, real_condition: 实际客户端接假JSONL宿主}
      - {obligation_id: rejection, claim_or_predicate: 畸形、超限、错误目录、发现不完整及来源变化均拒收, required: yes, real_condition: 合成来源反例与真实校验分支}
      - {obligation_id: lifecycle, claim_or_predicate: 并发检查复用而显式重查刷新，关闭或总时限到达不返回成功, required: yes, real_condition: 假JSONL、确定性时钟和客户端关闭}
    selected_surfaces: [static, integration, inspection]
    observations:
      - {obligation_id: scoped_read, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-inspection-20260909/targeted-final.log', result: pass, caveat: 首项及参数反例核对实际线协议，不证明安装版读接口}
      - {obligation_id: rejection, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-inspection-20260909/targeted-final.log', result: pass, caveat: 对应逐项拒收与变化测试；本片mutations.log另锁关键不变量}
      - {obligation_id: lifecycle, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-source-inspection-20260909/targeted-final.log', result: pass, caveat: 初版遗漏最终投影截止，新增红测后修补；总时限要求未降级}
    skipped:
      - {check: 安装版宿主、模型及好友验收, reason: 本片仅实现和验证客户端读取接缝，完整限制尚未接入}
      - {check: 全库、Node22、浏览器及旧变异, reason: 不改这些入口；相邻13文件为本修订直接回归，旧证据不重标}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: closed
  claim_limits: [仅元数据读取接缝, 不保证宿主读取前隔离或完整来源清单, 不应用限制或启用默认driver, 不关闭MVP或好友验收]
  next_owner: 当前Primary继续可信宿主准备中的来源选择器、限制生成及离线接线
```
