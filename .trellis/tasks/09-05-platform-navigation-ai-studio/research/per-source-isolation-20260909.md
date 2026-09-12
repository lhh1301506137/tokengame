# 逐来源限制：合成沙盒定向复验

## 结论与范围

本片取得了明确的正反结果：同一句点名技能的输入，启用组将合成Skill正文及MCP目录送入本地假模型；逐项禁用后，正文、两类目录和工具均不再出现，合成MCP初始化/列目录/调用均为0。两组正常结构化文字及原2秒内清理通过，独立Windows Sandbox已关闭。

这是固定合成来源的通过，不是任意用户插件、完整文件访问隔离、产品工具沙箱或真实AI牌局通过。没有修改产品客户端、默认driver、真实账号或全局配置，没有付费模型调用、commit/push。玩家无需配置API key、游戏与工作会话隔离的既有产品路线不变；未来显式采用的游戏扩展没有被永久禁止。

原件目录（下文QA）：`C:/Users/13015/AppData/Local/Temp/tokengold-per-source-20260909/`。原件为本机临时材料，未提交；汇总`final-assessment.json`的SHA256是`c25f3130da981863be2de1edfa9726b1decbe4fe1100f37fd5bf905b16b84d70`，绑定程序、源码、输入、运行结果、旧失败与锁。旧`windows-sandbox-sources-20260909.md`及其受限组失败保持原样。

## 为什么改这四项

先查官方文档与固定OpenAI源码，再写测试候选，没有直接猜参数。源码提交为`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`；尚未证明安装程序逐字节来自该提交，源码解释和安装版实测分开。

- [官方临时配置覆盖](https://learn.chatgpt.com/docs/config-file/config-advanced#one-off-overrides-from-the-cli)给出按服务器设置`mcp_servers.<name>.enabled=false`的方式；它不声称关闭所有其他来源。
- [配置schema](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/config.schema.json)分别定义自动Skill说明、bundled来源、具体技能选择器及本地MCP的enabled；两个orchestrator开关不是总开关。
- [Skill扩展实现](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/extension.rs#L385)区分自动目录和明确提及的技能收集，后者不能仅靠隐藏目录排除。因此两组都点名同一技能，控制组必须读到正文，禁用组必须读不到；正文标记位于元数据之后，不能只凭描述匹配通过。
- [配置合并](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/config/src/merge.rs#L95)递归合并表；`mcp_servers={}`不是可靠的清空操作。现有点号键受支持，不改成嵌套对象碰运气。

受限组保留产品原六项覆盖、只读/不交互批准和空环境等约束，测试接缝只增加：

```javascript
"skills.include_instructions": false,
"skills.bundled.enabled": false,
"skills.config": [{ name: "tokengold-synthetic-source", enabled: false }],
"mcp_servers.tokengold_synthetic_source.enabled": false
```

这些是本片合成常量，不是产品允许网页传入的配置。控制组仍只开启原两个orchestrator开关；两组各用独立固定工作目录，避免状态串扰。没有把受限要求从“工具为空”降为某个白名单。

## 实施和实际验证

测试支持新增`per_source`明确分支及客体入口、正文检测和有界工具清单；保留原`legacy`含义，禁止新候选在真实用户宿主上直接运行，也拒绝把旧观察重标为新候选。沿用既有客户端、监督器、合成Responses和MCP夹具，不添加产品依赖。MCP假工具即使被误调也不做文件/命令/网络操作，但观察到调用仍判失败。

只打包固定13个文件，清单逐字节校验；3个程序以同盘硬链接复用旧输入中的原文件，不复制账号/真实技能或整个仓库。沙盒仅映射只读输入和专用空输出，禁用网络、剪贴板、音视频及打印；客体实际检查网络状态和输入写入拒绝。当前输入总大小记录在`package-source.json`，不把硬链接重复计作物理占用。

本片只启动1个实例`c5d36a6c-be75-4515-998e-44a71a08d3b9`，其中2次实际Codex。安装版为0.153.4，SHA256 `e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`；Node24.13.1和已构建监督器身份一并绑定。宿主控制器要求客体语义通过、精确实例停止与停止后管道EOF同时成立；不再以连接分派或文件存在当通过。

| 实际观察 | 启用组 | 受限组 |
| --- | --- | --- |
| 点名Skill后正文 | 可见 | 不可见 |
| Skill目录 / MCP目录 | 均可见 | 均不可见 |
| 顶层工具数 | 5 | 0 |
| MCP初始化 / 列目录 / 调用 | 2 / 2 / 0 | 0 / 0 / 0 |
| 假模型请求 | POST、HTTP200、假认证 | 相同 |
| 返回文字 | 合成连接已就绪 | 合成连接已就绪 |
| 客户端清理 | 755.7513毫秒 | 629.4253毫秒 |
| 组内总耗时 | 6346.241毫秒 | 3543.3483毫秒 |
| 组判定 | 通过 | 通过 |

启用组5项顶层工具是三项MCP资源函数、含list/read的skills命名空间、tool_search。顶层数不是展开后的函数数；不能反推旧失败中的4项名称。摘要只导出类型/名称、正文可见标记与请求哈希，不导出工具描述、参数或完整模型请求；完整请求在已销毁客体中，不能事后另验任意文本属性。该次只有正常文字返回，没有故意注入恶意工具调用。

## 失败保留、成本和授权

- Node24相关六文件84/84，失败/取消/跳过/todo均0；TAP3538.5418毫秒、进程墙钟3624.9575毫秒。新增五条变异全部捕获，存活/未评估0，墙钟8120.5941毫秒。前置单文件16项属于同一实现过程，不重复计为另一批总成绩。
- 本片不重跑旧来源8条/客体3条变异、全库、Node22或浏览器；相关单测覆盖原判据与宿主接缝。旧全库2202、浏览器12项、固定工具调用拒绝仅保留原修订和条件，不用本片新配置给它们补签。
- Sandbox控制器09:07:30.836至09:08:12.430，约41.593秒；客体测试9894.8591毫秒已包含其中，不能重复相加。两次实际Codex、付费模型0、费用0。开发、查文档、等待工具的总成本unknown，不将上述测试墙钟当开发总时长。
- 汇总脚本首次离线检查因把两组独立cwd视为不允许的差异而抛`unexpected_configuration_delta`。先保留脚本原件，再核对两条完整thread/start，仅将各组固定cwd纳入精确比较；一次离线修补/复核通过，没有重跑宿主或改客体结果。首轮Node退出1；外层PowerShell随后打印日志，聚合exit0不能改写这一失败。原件及工具来源绑定在`final-assessment.json`。
- 汇总另外在已捕获受限结果副本上分别模拟正文泄露、非空工具、清理未知，三者均被拒收；这是离线判据反例，不是三次宿主攻击测试。清单、源码、产品客户端及3份旧锁均核对未变；新锁也保留，不自动删除任何历史失败。
- 权限来自用户DEC005/006/007的同阶段零费用合成测试及必要修补复验。Dual有界修复规则允许已知误分类、物理包含范围未变的一次修补复验；本次消费该预算而不是重置旧失败或靠裸“继续”扩权。选择逐来源候选、断网精确包与反例属于Primary判断，并非Dual指定技术。没有新增工具权限拒绝，也没有安装、系统修改或重启。付费窗口不重开。

## 尚缺与下一步

下一步在产品客户端/宿主准备路径审查完整来源清单如何建立、绑定到本次独立游戏任务，以及未知来源/配置变化怎样拒收；先做离线契约和反例。不应把合成名称直接抄入产品，也不应为了通过改成玩家手填API key或要求每位玩家使用VM。

仍未证明：任意用户Skill/MCP/插件、全局钩子或启动时其他来源活动；同名/别名/新增来源、目录读取前隔离；恢复和长期会话的完整配置变化防护；新候选与恶意工具调度拒绝的组合；真实Agent/driver模型、同手公开气泡及双真人验收。模型能否在30秒内发言不是这次假模型约3秒/6秒运行能回答的。默认driver继续关闭。

## 限定检查

本片Trellis检查及正式自审：`APPROVE_WITH_NOTES / ai_generated / same_session_self`，实际模型身份unknown/unverified，不是独立外审。直接阅读测试支持、受影响测试及实际客体/宿主结果，确认常量来源、输入不可变、正文控制、候选身份、MCP日志和清理证据。通用用户来源策略尚未实现，因此测试支持可保留但不放行产品能力。外审未调用：`self_review_sufficient`，本片为固定且有直接反例的测试修补，不作基础架构采纳。

反事实复核：只要本次源码身份不符、启用组正文缺席、受限正文/工具残留或任一清理回执缺失，即撤销本片通过；上述三种离线篡改已拒收。未验证项见上一节。授权对话和固定源码构建关系不是本片独立实测，分别按用户授权与unknown记录，不依赖前任“已完成”描述。实际中文文档字节与最终身份回执归QA的`language.json`、`audit.json`。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-PER-SOURCE-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 固定合成Skill和MCP的逐来源限制
    exact_outcome: 同一句点名输入下控制组可见正文和目录，受限组不可见且工具为空，原期限内清理。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 本片固定输入、测试支持、安装程序及本机实例控制器
      identity: 本文QA的package-source.json与final-assessment.json
      status: current
    verification_identities:
      - evidence_pointer: 本文QA的final-assessment.json
        identity: sha256:c25f3130da981863be2de1edfa9726b1decbe4fe1100f37fd5bf905b16b84d70
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - {obligation_id: positive, claim_or_predicate: 同一句明确提及技能的输入确实加载合成正文和目录, required: yes, real_condition: 断网客体内启用来源的实际Codex}
      - {obligation_id: restricted, claim_or_predicate: 新候选下正文和目录不可见且工具为空, required: yes, real_condition: 同包同安装程序的受限任务}
      - {obligation_id: cleanup, claim_or_predicate: 两组原2秒内清理且本次实例停止, required: yes, real_condition: 自有监督回执、管道EOF与实例清单}
    selected_surfaces: [static, integration, focused_probe, inspection]
    observations:
      - {obligation_id: positive, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-per-source-20260909/output/result.json#/cases/0', result: pass, caveat: 本片加强正文对照，在实际运行前已写入判据；不改旧结果}
      - {obligation_id: restricted, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-per-source-20260909/output/result.json#/cases/1', result: pass, caveat: 固定合成来源，不是所有用户扩展}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 'C:/Users/13015/AppData/Local/Temp/tokengold-per-source-20260909/final-assessment.json', result: pass, caveat: 同时绑定两组清理和host-result；汇总首次cwd误判已留原件}
    skipped:
      - {check: 真实模型及牌局, reason: 仅同阶段合成测试授权且产品尚无完整来源策略}
      - {check: 全库、Node22与浏览器, reason: 产品字节未改，聚焦相关测试支持与实际宿主接缝}
    result: pass_with_notes
  semantic_delta: l3_l4_within_scope
  state: closed
  claim_limits: [仅固定合成来源, 不证明读取前文件隔离或任意扩展执行隔离, 不开放默认driver或好友验收]
  next_owner: 当前Primary审查产品侧完整来源清单及限制接线，先离线验证
```
