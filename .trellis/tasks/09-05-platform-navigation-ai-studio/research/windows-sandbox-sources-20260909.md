# Windows Sandbox 内的 Codex 合成来源对照

## 当前结论

真实安装版Codex在独立Windows环境内完成了正反两组来源对照：控制组通过，受限组失败。受限任务仍向本地假模型提交合成Skill目录、合成MCP来源和4项工具。正常结构化文字、假端点HTTP200、原2秒期限内的进程清理都成功，但不抵消来源隔离失败。没有注入工具调用，两组MCP实际调用均为0；不能把“暴露”写成已执行工具。

这次反证纠正了我们的配置含义假设：`orchestrator.skills.enabled`与`orchestrator.mcp.enabled`不是宿主全部扩展的总开关。默认driver不开放，产品客户端不盲改，工具隔离、真实牌局气泡和双好友MVP仍未由本片证明。当前不是再缺一次普通测试授权。

完整原件目录（下文QA）：`C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-sources-20260909/b8ef0748-a2eb-4a6d-b33b-22b64db4c7a5/`。原件在本机临时目录，非已提交产物。`final-assessment.json`只读重判已有结果，SHA256为`e7562dc2c61d40cf30ca0215f4b329585a4208bbb0a728280c06f0f8fe7e5e7d`；其中绑定输入、源码、原始失败、测试日志和锁的哈希。原客体结果为`recheck/output/result.json`，未重写其`case_passed=false`或`restricted_source_failed`。

## 本片实施与两次实际启动

新增客体专用`test-support/sandbox-codex-sources.cjs`与PowerShell引导，显式校验真实账户、系统Profile、固定Node/脚本位置后才接触夹具。固定13份输入文件加清单：已安装Codex、现有Node、自编译监督器和必需测试依赖，共386992005字节；只读映射到客体，另一个空目录接收结果。没有映射真实用户目录、认证、工作资料或完整仓库。网络、剪贴板、音视频、打印机、GPU共享均显式关闭；客体实际再次核对只读写入拒绝、无活动网卡和默认路由。

原来源运行器仅增加固定`sandbox`目标和可复用导出；原本机`--run`未调用。控制组先证明合成来源可见，受限组沿用产品六项请求；原判定器、正常文字和清理期限均未放宽。客体只使用假认证及自身回环Responses服务，原始HTTP正文不导出，输出仅清单、请求摘要、RPC、运行/清理回执。

1. **第一次启动，08:23:02–08:23:09**：实例`b8ef0748-a2eb-4a6d-b33b-22b64db4c7a5`。本机控制器在`wsb connect`分派进程退出0后要求输出管道立即EOF；界面继续持有管道，判为`sandbox_connect_not_confirmed`，随即停止本次实例并确认列表为空。客体结果尚未导出。该次Codex启动次数unknown，不能据无文件写成0；原`host-result.json`与CLI记录保留为失败。
2. **限定修正**：只调整本机控制器生命周期：连接分派完成不等于界面结束；等待客体结果，最后停止精确实例，才要求原连接管道EOF。没有放宽客体Codex期限或修改来源判定。确认前实例已停、源身份不变后，将仅本批新锁移动为可恢复`retained-stage.lock`，两份20260908历史锁未动；复用同一只读输入，只换空输出目录和实例ID。修正依据、源/config身份在`recheck/correction-preflight.json`。
3. **第二次启动，08:27:05–08:27:41**：实例`92b95d06-aa15-4d65-a34c-6e61b6b01dc0`，仍使用同一客体运行ID/清单。08:27:18开始客体引导，正反两组实际Codex运行完成。宿主控制器正常退出仅表示取得结果和完成收尾；客体Node退出1、来源测试失败，不能因宿主exit0算通过。
4. **停止**：第二次`wsb stop`成功、实例列表为空、连接管道在停止后EOF；收尾只读再查仍为空。当前新`stage.lock`保留第二次实例ID。当前客户端与输入、监督器源码及两份历史锁保持原身份，没有再开后继实机。

## 分项实测

下表只描述第二个客体；不把第一次结果缺失补签为成功。每组都启动1次Codex，来源根均在合成夹具内，意外根0；这是请求中可见根的检查，不是完整文件访问追踪。

| 观察项 | 控制组 | 受限组 |
| --- | --- | --- |
| 合成Skill目录 | 可见 | 仍可见，不符合判据 |
| 合成MCP来源 | 可见 | 仍可见，不符合判据 |
| 模型请求工具数 | 5 | 4，要求为0 |
| MCP初始化 / 列目录 / 调用 | 2 / 2 / 0 | 2 / 2 / 0 |
| 假模型POST / 状态 / 认证 | `/v1/responses` / 200 / 假认证 | 相同 |
| 结构化文字 | 合成连接已就绪 | 合成连接已就绪 |
| 客户端清理 | 674.1191毫秒，通过 | 651.6838毫秒，通过 |
| 整组判定 | 通过 | 失败 |

受限组RPC记录确认六项限制已发送，两个orchestrator开关均为false，且空环境/动态工具/能力根、只读与不交互批准均存在；不是漏发。源文件`src/host/codex-app-server-client.cjs`的SHA256始终为`68e033c1b7c334d52de6366baaf36e0d1baaab8e0d3a08ac55311558cc54df62`。安装版0.153.4的Codex SHA256为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`。

HTTP正文在客体内，未随摘要导出，客体关闭后已不可复查；当前4项工具的精确名称unknown。摘要保留请求长度、哈希、目录标记和根计数；它足以否决原判据，但不能支持新的逐项工具结论。受限请求23991字节、SHA256为`dbd1b34240e1e5bc3d9baa207c01cc2d0b1edc6bb5d165c82e2cf09fc08e4633`。

## 只读源码核对：不要把来源开关当总开关

先读[官方App Server文档](https://learn.chatgpt.com/docs/app-server#start-or-resume-a-thread)，其说明任务配置覆盖，但没有全部宿主来源禁用保证。再按之前研究的固定提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`核对实现；未证明安装二进制逐字节由该提交构建，源码依据与实测分开。

- [config_manager.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/config_manager.rs)将请求config逐项转换TOML值并并入CLI覆盖；[overrides.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/config/src/overrides.rs)按点号拆路径。因此当前点号键是有实现依据的，不能无证据改成嵌套对象就称已修复。
- [config/mod.rs:703](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/config/mod.rs#L703)明确两个开关对应orchestrator管理的技能和MCP；它们不是全部本地扩展的总开关。[配置schema](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/config.schema.json)也将该组定义为orchestrator拥有的特性。
- [skills/extension.rs:385](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/extension.rs#L385)将host与orchestrator来源分别选择；后者的开关不清除前者。586行后先列其他来源，再按开关追加orchestrator目录。[App Server扩展注册](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/extensions.rs#L114)另行注册HostSkillProvider。

结论：已有足够证据否定“这两个开关是总开关”的设计假设，不足以断言Codex忽略参数、配置生效时序有bug，或其余四项参数全部失效。固定源码说明与实测相符；MCP完整内部调用链、全部文件访问及每个剩余工具仍unknown。最初按旧路径读取`codex_message_processor.rs`返回404，随后用固定提交目录找到`request_processors/thread_processor.rs`和配置加载器；错误路径不作为结论依据。

## 验证、成本、授权与下一步

- 当前Node24相关六文件80/80，失败/取消/跳过/todo均0；TAP约3.345秒，进程墙钟3.455秒。新增入口单文件先前12/12属于本轮前置，不重复计为另一批总成绩。
- 原来源8条变异和新入口3条变异全部检出，进程墙钟约10.279秒、4.447秒。反例分别覆盖错误身份、替换固定二进制、失败控制组仍继续；变异已恢复后再次核对输入与源码身份。没有用这些纯合成测试证明宿主来源隔离通过。
- 本轮两次Sandbox控制器约6.8秒、35.9秒；第二个客体来源测试10408.43毫秒，包含两组。客体耗时包含在控制器时段内，不能重复相加。实际Codex至少2次，第一次unknown；真实模型请求和费用均0。
- 未跑npm全库、Node22、浏览器、真实账号模型或牌局；产品未改，聚焦测试支持与真实宿主接缝。没有复用2202等历史数目充当本轮成绩。准备/调试/阅读总成本unknown，386992005字节输入保留，未重复复制大包。
- 用户授权来自DEC005/006/007；Dual的范围与清理停止边界继续有效。具体选择Sandbox、精确输入、修正控制器EOF语义属于Primary判断，不是Dual规定技术。当前可执行工具没有新增权限拒绝，不将技术反证改写为需要用户再次批准。
- 下一步先在安全只读/离线范围明确宿主各来源能否被选择或禁用，以及如何保留用户显式采用的游戏扩展同时排除工作扩展；不自行改成API key产品路线、不映射真实配置试错。当前参数不重跑，新旧锁保留，默认driver关闭。只有形成有依据的修正和对应反例后再评估既有阶段授权内的后继测试；需要额外账号、全局配置或风险扩展时另问具体问题。

## 限定检查与闭合回执

Trellis实施后检查及正式自审：测试支持改动为`APPROVE_WITH_NOTES / ai_generated / same_session_self`，实际模型身份unknown/unverified，不是独立外审；来源能力验收为`fail`。检查固定身份门、精确文件包、原判据未改、失败组即停、运行后归属/管道证据及材料不越界。控制器首轮失败保留，修正只处理自身生命周期。规范只纠正来源含义，不改变平台目标或默认driver。文档实际字节检查与最终身份回执分别归QA的`language.json`、`audit.json`；无commit/push。

```yaml
execution_closure:
  contract: dual-ai.execution-closure.v1
  result_id: EC-TG-SANDBOX-SOURCES-20260909
  detail_level: evidence_slice
  scope:
    scope_id: 独立Windows中的合成扩展来源对照
    exact_outcome: 合成来源真实可见，受限任务排除该来源，并在原期限内清理。
    owner_ref: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md#当前恢复点
  trigger: verification_evidence
  basis:
    implementation_identity:
      kind: exact_evidence_refs
      scope: 固定输入中的运行器、客户端、安装版程序与本机实例控制器
      identity: 本文QA的package-source.json与final-assessment.json
      status: current
    verification_identities:
      - evidence_pointer: 本文QA的final-assessment.json
        identity: sha256:e7562dc2c61d40cf30ca0215f4b329585a4208bbb0a728280c06f0f8fe7e5e7d
        status: current
    freshness: current
  acceptance:
    derivation_timing: legacy_or_existing_state_reconstructed
    obligations:
      - {obligation_id: positive, claim_or_predicate: 控制组仅显露合成来源且夹具真实可见, required: yes, real_condition: 独立客体中的实际Codex}
      - {obligation_id: restricted, claim_or_predicate: 原游戏限制下来源目录和工具排除, required: yes, real_condition: 同输入同安装版的受限任务}
      - {obligation_id: cleanup, claim_or_predicate: 两组原2秒期限内清理且客体停止, required: yes, real_condition: 自有组回执、管道EOF与实例清单}
    selected_surfaces: [static, focused_probe, integration, inspection]
    observations:
      - {obligation_id: positive, evidence_type: executed, correspondence: direct, evidence_pointer: 'recheck/output/result.json#/cases/0', result: pass}
      - {obligation_id: restricted, evidence_type: executed, correspondence: direct, evidence_pointer: 'recheck/output/result.json#/cases/1', result: fail, caveat: 合成Skill/MCP和4项工具仍可见，未注入工具调用}
      - {obligation_id: cleanup, evidence_type: executed, correspondence: direct, evidence_pointer: 'recheck/host-result.json与recheck/output/result.json#/cases', result: pass, caveat: 不抵消来源失败；第一客体缺少Codex运行证明不补签}
    skipped:
      - {check: 真实模型、牌局和双好友, reason: 来源隔离已失败且本片仅合成授权}
      - {check: 全库、Node22和浏览器, reason: 产品字节未改，聚焦受影响测试支持与宿主接缝}
    result: fail
  semantic_delta: l3_l4_within_scope
  state: blocked
  claim_limits: [不是MCP执行证据, 不证明完整文件读取隔离, 不开放默认driver或MVP验收]
  next_owner: 当前Primary完成按来源的安全只读与离线方案核对
```
