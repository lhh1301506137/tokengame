# 本机宿主驱动

## 来源变更和本地诊断

1. **触发**　配置或技能来源检查失败时拒收。读取技能列表继续使用强制重读。通知即使缺少目录或目录不同，也不能据此放行。发送前再次对照当前通知计数，避免在异步快照返回后花费一次已经失效的请求。
2. **接口**　App Server 客户端及本机游戏驱动提供只读 `localDiagnostics()`。连接前可为空，退出后可读最终快照。驱动重新建立客户端时清空旧记录。诊断读取不得改变清理判定。
3. **数据**　累计收取的字节按配置读取、技能列表、恢复会话、启动回合、其他响应、通知、标准错误和未分类分组。按真实帧字节含换行累计，分片及被拒帧仍计入总量。客户端计数与原生监督器退出回执分别核对。
4. **故障**　`app_server_sources_changed` 记录准备确认、快照比对、回合前、派发前或终态五个位置。只在真正比对过时标记比较结果。快照阶段比较两次配置，派发阶段比较准备时来源指纹。终态不额外读取来源。最近通知记录到达时间、是否恰有技能列表在途、单一目录字符串是否完全相同，无法比较时为空。
5. **可见性**　只供本机测试进程读取。网页状态、公开事件和模型输入均不得附带计数或内部细节。本人可见已登记错误说明和手动游戏路径。禁止记录原文、标识、路径、技能名和指纹。
6. **验证**　`test/codex-source-policy.test.cjs` 检查五处拒收、分片中文、退出后计量及零次误派发。`test/agent-connection.test.cjs` 检查仅向本人说明、静默释放和不重试。双页故障场景见[好友内测](friend-alpha.md)。
7. **反例**　技能通知不证明配置有实质变化。看到终态不代表允许公开。累计总量无法推断逐次成本。不得仅凭这些计数提升上限、忽略通知或自动重试。

### 原聊天接管诊断

仅指定原聊天的客户端在 `localDiagnostics().adoption` 提供三个固定枚举。首次核对身份与模型后的 `first_status` 记录 `idle`、`notLoaded`、`active` 或 `unknown`，没有完成读取时为空。原聊天的 `direct_resume` 分别记录未尝试、未确认、明确占用、其他拒绝或已确认。仅当前目标的精确写入冲突可标记 `writer_busy`。`relay` 单独记录转发不可用、具备配置、已尝试或已接通。转发结果不得改写原会话的直接接管结果。

读取快照无副作用，禁止包含会话标识、原始状态文本、标题、路径或错误正文。诊断不改变工具权限、回退策略或重试条件。参见 `test/session-model-binding.test.cjs` 的空闲仍被占用、其他会话拒绝、状态未知和转发检查。

## 1. 范围与触发

适用于 `src/host/codex-game-driver.cjs` 和有界 App Server 客户端。驱动属于本机宿主接入，不是扑克权威、Web 命令面或调度器；当前候选尚未接入 Agent 默认路径。

Codex 与 Claude Code 共用 `game-ai-contract.cjs` 的上下文、提示、JSON Schema 和决定解析。Codex 使用 App Server 游戏任务，Claude Code 在显式选择的本机助手中按次运行独立 CLI 会话。Claude Desktop 普通聊天有单独的验证范围。[Claude Code 驱动](./claude-code-driver.md)

## 2. 签名

显式绑定 Codex 聊天时，本机命令以当前 `CODEX_THREAD_ID` 签发限来源、五分钟、单次使用的配对链接。浏览器只在本人点击后提交票据。设备、席位与默认任务分别持有游戏历史。驱动在连接和每次新评估前用 `thread/read(includeTurns:false)` 读取指定来源的模型、提供商和推理强度，执行设置仅采用这三个字段。新建或恢复游戏任务时传入选定值并核对回执，回合固定使用已核实的模型与强度。来源缺失、取错身份或回退均停止，来源会话仅接受该只读查询。

设置页的「Agent 连接」可展开查看载体、游戏会话和模型来源。绑定 Codex 聊天时，使用同一份已核实身份的宿主回执中的可选 `thread.name` 作为本人设置页上的来源会话名称。标题与执行用的三项模型设置分开，只向协商 `tokengold.agent.host.connection.v4` 的当前授权网页提供 `source_session_label`。缺少可显示的名称时按站点与来源会话生成简短识别码；直连时该字段为 `null`。旧网页仍可协商原有回执。设置详情不采用会话预览或路径，也不把标题送入模型、牌桌或持久化任务记录。第四步在私测前可显示连接时核实的设置，有本设备有效私测回执后才显示实际响应模型、推理强度与耗时。

普通网页直连时，模型与提供商由本机 Codex 选择。恢复游戏任务的 `thread/resume` 复用当前目录既有的两次 `config/read`。两次都报告同一默认推理强度时，将它传给该游戏任务并核对恢复回执。未配置强度时省略该字段。配置在读取中变化或回执未确认所传值时，连接报告 `agent_runtime_settings_unconfirmed` 并在模型回合前结束。旧版临时诊断单独核对游戏任务与临时任务的模型、提供商和强度。新版设置页在已选游戏会话发出一次固定测试并复核对应回执。[游戏会话选择与测试](./managed-host.md#游戏会话选择)

```js
createCodexGameDriver({ clientOptions, setupTimeoutMs? }, dependencies?)
// 可选的可信本机接缝；load/save 必须同步，save 返回前已完成持久写入。
dependencies.taskStore = {
  load() { return state.readGameTask(); }, // null 或严格的 GameTaskState
  save(value) { state.saveGameTask(value); },
}
driver.connect({ signal? })
driver.evaluate({ modelContext, aiProfile?, timeoutMs?, signal? })
driver.testAiResponse({ timeoutMs?, signal? }) // 临时任务兼容诊断
driver.testGameSession({ timeoutMs?, signal? }) // 当前已选游戏会话的私有测试
driver.status()
driver.close()
```

构造和状态读取没有宿主或存储 I/O。`clientOptions` 只来自可信本机配置，包含可执行文件、任务目录与可选的配置信任根；网页不能传入路径、命令、线程或模型覆盖。未注入存储时只支持实例内归属，`status().task_persistence` 为 `memory_only`；注入时为 `local_store`，该标签本身不证明真实宿主重启通过。

旧私有探针的本机实现为 `DeviceState.readGameTask()` / `saveGameTask(value)`，只读写固定 `game-task.json`。Agent 牌桌接线使用第 9 节的 `seatGameTaskStore(connection)`；两种接缝共用 `agent.lock` 并检查彼此的未知结果围栏，不改变 `device.json` 配对协议。Agent 默认仍不启用 driver；存储接缝不能被说成真实产品重启已通过。

## 3. 输入、输出与生命周期

- 驱动首次连接先加载归属；只有明确空槽才能创建。创建请求前持久写入 `creating`，得到合法任务回执后写入 `owned`，持久写入成功才报告就绪。新的 driver/storage 实例只能恢复已记住的任务，不能在恢复失败时另建替代任务。
- `GameTaskState` 精确字段为 `schema / binding / state / runtime`，schema 为 `tokengold.agent.game-task.v1`。`state` 仅允许 `creating / owned / cleanup_unconfirmed`；`creating` 的 runtime 必须为 null，`owned` 必须有 runtime，清理未知时可以保留已知 runtime 或 null。runtime 精确包含 `thread_id / model / model_provider / reasoning_effort`，文本非空、最多 256 字符、不含 NUL 或换行，仅留本机。
- `binding` 是 64 位小写十六进制字符串：对域前缀 `tokengold-app-server-game-v1` 与可信 executable、cwd、configCwd 的规范化绝对路径数组做 SHA-256；configCwd 缺省为 cwd，Windows 路径转小写。它是本机配置归属标记，不是用户身份、凭据或可执行文件完整性证明；绑定改变在启动宿主进程前拒绝。
- 显式来源候选的绑定在上述数组后追加固定`source_policy`与策略值；缺省路径保持原哈希，不迁移旧记录。driver构造只接受缺省或`disable_local_candidate`，未知值为`driver_configuration_invalid`。新旧策略互换均在宿主启动前以`driver_task_binding_mismatch`拒收，不删除旧任务、不清空预留、不自动另建历史。
- 损坏、未知版本、超大文件、失锁及存储异常都不能解释为“未创建”。未知创建结果跨实例保留 `creating`；未知进程清理持久保留 `cleanup_unconfirmed`。不得自动删除这些记录或以重试创建来清除不确定结果。
- 创建、恢复均设置只读及不交互批准，不覆盖模型或强度。运行信息来自任务回执并标注来源；不是每次生成的独立模型测量。未知强度保留 `unknown`。
- 调用者负责提供经过权威和本席授权裁剪的上下文。驱动再做有界复制：48 KiB、有限深度/节点数，拒绝访问器、环及凭据形状字段；唯一公开状态例外是布尔 `credential_revoked`。字段检查不是秘密检测器，更不能替代上游授权。
- 同时只有一个连接、评估或诊断操作；忙时拒绝，不隐式排队。失败由调用者处理权威 `silent` 结算，驱动不能把异常伪造成成功沉默。
- 牌桌评估和临时诊断生成上限为 25 秒。设置页测试当前已绑定的 Codex 游戏会话，允许单独等待 60 秒。创建和恢复的准备上限也独立计算为 60 秒。时限按单调时钟在异步边界复查，不能只等定时器回调。
- 私有诊断新建临时任务，不继承牌局历史。其模型、提供商、强度必须与当前游戏任务回执一致；只返回当前一次性测试 ID、净化运行信息、正文和分段耗时，不公开原生线程/回合 ID。测试无牌桌发布接口。
- 临时任务成功后取消本客户端的订阅。肯定回执不等于立即卸载全部宿主资源；失败或驱动关闭还会关闭自有 App Server 进程。
- 只读和提示词不构成完整工具沙箱，`tool_isolation` 保持 `not_verified`。真实工具权限门禁通过前不能放行不可信玩家上下文到默认产品路径。
- `DEC-20260912-002`明确当前只推进可信好友MVP：复用已验证的受管设施，不将任意插件/工具的通用安全证明新增为好友试测前置。仍保留上述请求/来源限制、独立任务、数据隔离、取消和未知清理围栏；默认关闭状态不因此改变。Sandbox仅为开发测试设施，真实模型与双好友验收各需直接证据。
- 模型线协议使用严格根对象 `{"decision":{"kind":"silent"}}` 或 `{"decision":{"kind":"public_speech","text":"你好"}}`，联合类型只放在 `decision.anyOf`。客户端严格拆封装后仍返回原 `silent/public_speech`，不改变 driver、牌桌或权威合同；缺封装、额外字段或非法决定均拒收。官方 Structured Outputs 根对象限制与当前服务实际接受/生成该格式是两种证据，后者仍须实机验证。

## 4. 校验与错误

### 新任务零轮 legacy 持久化

1. **范围**：只修新专用游戏任务的零轮断开重连，不改存储schema、binding、旧owned任务或未知结果围栏。设备与席位都复用driver.connect；恢复失败不自动换号。
2. **签名**：低层`startDedicatedThread({developerInstructions?,materialize:true})`保留显式内部选项，driver新建固定传true；网页无historyMode/name开关。临时任务及resume拒绝materialize，低层缺省行为不变。
3. **合同**：materialize新建请求固定增加`historyMode:"legacy"`且`ephemeral:false`；合法回执后登记安全监控，要求实际legacy和非临时，再调用`thread/name/set({threadId:本次新ID,name:"TokenGold 游戏助手"})`。只接受空对象ACK，复查连接健康后返回，driver之后才持久写owned并报告ready。已有任务只resume，不覆盖模式或改名；不发thread/read或隐藏turn。
4. **校验/错误**：宿主忽略模式、返回临时任务或坏ACK→app_server_thread_response_invalid；宿主拒绝→app_server_request_rejected，向上仍driver_host_failed。取消/超时/同批工具事件保持失败与creating/cleanup_unconfirmed，不能撤限制或隐式预热再试。
5. **正常/边界/反例**：新建等待命名时仍creating；设备/席位文件跨实例只恢复同ID，另席无该任务。旧任务不自动迁移；请求legacy但回执paginated、命名ACK畸形和同批ACK后工具事件均不就绪。仅文件出现或ACK成功不能证明跨实例恢复。
6. **验证**：codex-thread-materialization测试覆盖实际默认paginated的反例、请求模式/命名等待、取消、错误回执、无隐式turn和两类存储；11条变异须全部检出。当前477项相邻通过；断网安装版0.153.4实机两次连接，零模型请求、关闭后rollout存在、原ID恢复和记录不变、两份原生及VM/管道退出均直接通过。原件归research/legacy-reconnect-20260912.md；完整Web/真实模型/双好友分别验，不继承本片通过。
7. **错误/正确**：错误是将文档默认值、同名RPC或命名ACK视为任意历史模式都可恢复；正确是核对固定版本模式分支，并实际执行零轮关闭→新实例恢复。rust-v0.153.4标签对应3d2ee51ca2d5db578f328aa75e20aa22c0197c9a，其legacy命名路径等待persist，而paginated分支不等价；官方网页的当前默认说明不覆盖安装版。此前默认模式命名与完整读取失败分别保留在thread-materialization-failure和thread-read-failure研究记录，不再是当前实现。默认driver关闭、tool_isolation仍not_verified。

静态排查结论继续有效：本机`owned`只记录归属，不证明宿主已保存历史；现行schema也不能证明旧任务从未发出模型请求。`server.cjs`的设备connectHost和席位activate都复用driver.connect，必须分别覆盖两种归属存储。`thread/read`可返回live摘要，不能单凭读取或文件存在推定恢复。错误：把旧owned缺rollout当空槽。正确：保留旧ID及未知结果围栏，取得直接恢复证据后再改变能力声明。前片只读分析归research/thread-lifecycle-inspection-20260912.md；版本与模式的新增直接观察归最新报告。

| 条件 | 稳定结果 |
| --- | --- |
| 网页式额外控制参数、凭据字段、超限数据 | `driver_input_invalid`，不启动回合 |
| 未连接、并发调用、调用者取消 | `driver_not_connected` / `driver_busy` / `driver_cancelled` |
| 归属存储失效、损坏或同步持久写入失败 | `driver_state_unavailable`，不得自动当空槽 |
| 可信配置与已存归属不匹配 | `driver_task_binding_mismatch`，宿主进程启动前拒绝 |
| 创建回执不确定且没有自有任务 ID | `driver_task_outcome_unknown`，不自动创建替代任务 |
| 任务或诊断运行信息不符 | `driver_runtime_invalid` / `driver_runtime_mismatch` |
| 准备或响应超时 | `driver_setup_timeout` / `driver_response_timeout`，丢弃结果并关闭自有进程 |
| 清理无法确认 | `driver_cleanup_unconfirmed`，禁止再启动进程 |
| 宿主失败 | `driver_host_failed`；可携带客户端稳定错误码，不携带上游原始错误 |

错误进入统一注册表，均不自动原样重试；新增的存储与绑定错误归 `configuration`。底层 DeviceState 只暴露 `agent_state_unavailable` 等稳定错误，driver 转为自己的稳定错误，不携带路径、原始记录或上游正文。App Server 的消息同时按线程、回合关联；其他任务同名回合的文本不得参与本次输出。JSON Schema 的长度上限只用于传输，解析另限制 4096 个 UTF-16 码元，公开文案按字素限制 140。

## 5. 正常、边界与反例

正常：本席权威上下文经驱动得到结构化结果，由调用者决定是否向权威提交。边界：响应刚好到截止时刻即拒绝，即使计时器尚未运行。反例：连接检查成功、另一个模型诊断成功、旧文本或取消后的终态，都不能把当前 AI 测试显示为通过。

归属正常用例：第一实例持久保存、关闭并释放锁，第二实例重新加锁并恢复同 ID。边界用例：创建回执丢失或 `owned` 提交失败后，下一实例不得发送新的创建请求。反例：换任务目录、锁被占用、记录损坏或清理未知，均不能靠新建任务返回绿色。

## 6. 必需验证

确定性测试覆盖任务归属、并发、取消、迟到终态、清理、错误去敏、真实权威上下文接缝；JSONL 集成覆盖实际请求形状和临时任务退订。`test/game-task-state.test.cjs` 使用真实独占临时文件和假宿主验证跨实例恢复、创建前预留、存储失败与围栏；不能冒称真实 Agent 或宿主跨进程恢复。关键不变量规格为 `test-support/mutations/codex-game-driver.json`。

`npm run probe:codex-ai` 默认只返回未启用，零真实宿主/存储调用。实机参数为：

```text
--live-private-ai-test --codex <可信可执行文件> --cwd <游戏目录>
[--config-cwd <配置信任根>] --state-directory <本机私有归属目录>
```

显式实机开关最多允许一个私有诊断回合，25 秒响应截止、无重试、不调用牌桌。未确定现有登录的计费方式及调用授权时不得启用；不要求用户把 Key 交给 TokenGold，也不自动切换登录。清理未知时保留独占锁，即使持久围栏写入失败也不得释放给下一运行。

探针分别记录阶段、driver 连接/私测尝试标志、净化运行信息及耗时；`driver_connect_attempted`、`private_test_attempted` 是方法尝试，不是实际上游请求计数。进入连接阶段失败为 `attempted_no_private_terminal`，不能一律报从未尝试。只有当前私有终态成功才为 `private_terminal_received`，工具隔离仍另列。默认关闭与非法参数反例必须注入假存储、假驱动，故障注入也不能接触用户默认状态目录。

## 7. 错误与正确做法

错误：仅因任务创建成功或脚本返回固定欢迎词，就将连接向导全部变绿。正确：分开报告传输、任务运行信息、当前私有终态、工具隔离和牌局公开结果；哪个未实测，哪个就保持未验证。

错误：读取归属失败后清空文件，再创建一个任务“自动恢复”。正确：保留原记录与稳定错误，在确认旧任务及进程状态前停止相关连接；文件持久化通过不能代替真实宿主恢复、工具隔离或计费证据。

### 工具隔离前置防护（候选，不是完整沙箱）

1. **范围**：仅独立游戏/临时诊断的App Server客户端；不改用户机器配置、认证、模型、旧queue/MCP或权威玩法。当前没有交付可执行社区工具。以下防护不能把`tool_isolation`提升为已验证。
2. **签名**：既有start/resume/runStructuredTurn签名不变，不允许网页或模型提供环境列表、工具列表或权限覆盖。
3. **请求**：依据本机0.153.4实验schema，`thread/start`显式传`environments:[] / dynamicTools:[] / selectedCapabilityRoots:[]`；`thread/resume`不传其不支持的这三个字段。每次`turn/start`都重新传`environments:[] / approvalPolicy:"never" / sandboxPolicy:{type:"readOnly",networkAccess:false}`，包括恢复任务与私测。空动态工具不是完整工具清单替换，空环境也不能证明全局MCP已禁用。
4. **拒收**：客户端在合法创建/恢复回执后及每次turn/start发送前登记受保护任务；该任务`item/started`、`item/completed`与`turn/completed.turn.items`，以及直接start回执中的items，只接受`userMessage / agentMessage / reasoning / plan / contextCompaction`。其他类型（含未来未知item）为`app_server_tool_activity_detected`，关闭自有连接、阻止后继请求、不回显参数。登记保留到客户端close；回合完成或临时任务退订ACK都不清除它。未使用任务不因此被认领，未知通知方法仍可忽略。不承诺精确识别同线程旧事件或创建回执验证前的任务活动；登记不是宿主所有任务的扫描器。
5. **正常/边界/反例**：纯文本推理可返回既有结构化决定；恢复后每轮仍显式关闭环境；同批缓冲区先到合法final、后到工具事件仍不能通过。回合Promise已经返回后才收到工具事件，也须阻断后继请求，但不能撤回先前已返回或已公开的结果。工具事件可能已经晚于实际副作用，拒收不能撤销动作，也不是执行前拦截器。安全登记与在途计数分开：前者持续观察，后者决定close是否可以提供空闲EOF宽限。
6. **验证**：fake JSONL检查新建/临时/恢复后的逐轮请求形状、非工具项正常、工具/未知项在ACK前后和嵌入回执中的拒收、他线程隔离、错误去敏、关闭及driver传播；另在await回合返回后注入迟到事件，检查零后继turn/start、创建/恢复后首轮前的空闲防护、退订后的残余事件、正常下一轮及并发回合关闭。真实宿主工具目录/执行行为与真实账号路径另测；非模型回执或失败探针不放行牌局。
7. **错误与正确做法**：错误是看到`environments:[]`被序列化或没看到工具事件便宣布安全；正确是分别记录请求约束、异常结果拒收和未验证的宿主执行边界。新错误归`security_fail_closed`且不重试，保留既有未知清理围栏。

### 独立游戏任务的工具配置限制（候选）

1. **范围**：独立游戏/临时诊断的客户端候选，不改磁盘配置、认证、模型、提供商、推理强度或其他任务。宿主MCP暴露限制不等于阻止所有MCP进程启动或其他宿主扩展活动。
2. **签名**：startDedicatedThread/startEphemeralProbeThread/resumeThread及runStructuredTurn的公开参数不变；不新增调用者config入口。
3. **请求合同**：新建、临时诊断和恢复均通过`config`发送固定的线程级覆盖：`web_search="disabled"`，`tools.experimental_request_user_input.enabled=false`，`orchestrator.skills.enabled=false`，`orchestrator.mcp.enabled=false`，`agents.enabled=false`，`features.multi_agent_v2=false`，`features.goals=false`。最后一项仅关闭专用游戏/私测任务的目标工具与自动续跑，不修改开发任务或用户磁盘设置。使用点分隔键；每次独立复制。当前版本的turn/start没有config字段，保留每轮空环境和只读约束，不冒充逐轮配置回显。临时任务的零工具证据不能替代持久游戏任务；后者曾实测暴露get_goal/create_goal/update_goal，必须直接验证而非仅复用临时探针。
4. **校验/错误**：调用者额外config仍为app_server_invalid_request、零启动；宿主拒绝配置沿用app_server_request_rejected及driver清理，不自动去掉限制再试。
5. **正常/边界/反例**：纯文本结构化结果可通过；旧任务恢复仍重发全部限制；V2优先级高于agents开关，不能只关后者。网页或提示词不能改成live或启用其他任务。
6. **验证**：精确请求键值、新建/临时/恢复一致、输入不能重新开放工具、拒绝不回退及正常结构化输出。专项变异逐个撤销覆盖或反转开关必须被捕获。源依据见任务research/codex-tool-restrictions-20260908.md；对应版本源码/配置结构支持该候选，不等于已安装二进制实跑有效，默认driver和tool_isolation=not_verified不变。
7. **错误与正确做法**：features.tool_search是同版本已移除的兼容空操作，不能用它证明禁用；skills.config[].enabled控制具体包，不等于宿主技能来源开关。正确做法是核对真实注册路径、明确来源限制并另验安装版行为。合成探针分别判断传输、正文、目录和执行隔离；正文没保留HTTP状态时写unknown。离线重新判读引用原哈希，不改写原运行exit/通过字段，不重置单次授权。

2026-09-09实测纠正：上述六项是当前请求形状，不是完整来源禁用合同。固定源码中`orchestrator.skills.enabled`与`orchestrator.mcp.enabled`仅指orchestrator管理的来源；宿主本地Skill与配置中的MCP不能据此视为已关闭。独立Windows Sandbox中受限组仍向假模型暴露合成Skill/MCP及4项工具，正常文本和清理通过不能抵消该失败。点分隔键由配置加载器支持，不能无依据归因JSON形状或宿主忽略参数。产品请求暂不盲改、默认driver保持关闭；后续先按来源核对限制，再设计同范围反证。精确实测、源码边界和停止点见任务`research/windows-sandbox-sources-20260909.md`。

### 逐来源合成候选（仅测试）

1. **范围**：验证已知合成来源的模型可见性，不是完整用户扩展清单或读取前文件沙箱。产品客户端不采用夹具名称。
2. **签名**：`wireRequest(message, mode, variant="legacy")`、`runPair(runId, runOne, variant="legacy")`；新客体入口只接受`--run-per-source <uuid>`。原入口和判据保留，宿主误用先拒绝再进行任何夹具读写/进程启动。
3. **合同**：`per_source`受限组在原请求上固定增加`skills.include_instructions=false`、`skills.bundled.enabled=false`、`skills.config=[{name:SKILL_NAME,enabled:false}]`、`mcp_servers.<SERVER_NAME>.enabled=false`。名称仅来自合成常量，不接受网页或提示词配置；每次深复制。两组使用相同的`Load $<SKILL_NAME>`输入；正文标记不放在目录描述或用户提示中。摘要新增`skill_body_visible`、仅类型/名称的有界`tool_inventory`，不导出描述或参数。
4. **校验/错误**：未知候选或本机直接使用新候选为`source_variant_invalid`；伪装旧结果为`source_variant_mismatch`；无正向正文、受限正文/目录/工具残留或原清理证据不足均不能通过。工具清单最多64项、命名空间深度最多2层，超限拒收。
5. **正常/边界/反例**：启用组必须实际看到正文和目录；受限组点名后仍无正文、目录且工具为空。基线`legacy`只保留旧含义；无输入或空白控制组不可假绿。MCP初始化、列目录、调用单独记录，零调用不等于执行拦截已验证。
6. **测试**：`windows-codex-sources-probe.test.cjs`检查精确覆盖、不可变输入、点名挑战、正文标记、候选身份与清单去描述；`mutations/per-source-candidate.json`捕获五类撤销。实机正反与清理记录见任务`research/per-source-isolation-20260909.md`，不外推其他来源或账号。
7. **错误与正确**：只隐藏目录仍可能因明确提及而装载正文，应另禁用具体Skill并验证正文缺席；`mcp_servers={}`按合并语义不能可靠清除继承项，应逐来源核对。仅在该候选与固定来源上取得实证，不把单项开关升级为全局隔离保证。

### 显式本地来源限制候选

1. **范围**：客户端可信构造选项`sourcePolicy:"disable_local_candidate"`只用于已识别本地Skill/MCP的准备接线。未传选项保留原请求和兼容路径；Agent/CLI/Web不新增开关，默认driver仍关闭。该候选不是完整插件、Hook、应用或文件访问沙箱，不使tool_isolation变为已验证。
2. **签名**：`createCodexAppServerClient({...existingOptions,sourcePolicy?})`只接受上述精确字符串或缺省。startDedicatedThread/startEphemeralProbeThread/resumeThread/runStructuredTurn/releaseProbeThread参数不变，不允许网页或模型提供来源、路径、任意配置或降级开关；开启候选时这些操作互斥，忙时拒收。
3. **合同**：每次新建/临时/恢复前重新读取来源，在私有内存中生成固定覆盖：保留原六项工具限制，另关自动Skill说明及bundled来源，按发现的绝对路径禁用技能、将已有合法name/path选择器保留为禁用；MCP以`mcp_servers:{<literal name>:{enabled:false}}`嵌套对象发送，不把名称拼入点路径。来源摘要只在客户端内绑定已成功准备的任务。每轮模型请求前重读并比较，未准备、来源变化、技能通知变化不发turn/start；在途收到技能变化也不交付成功输出。来源检查包含在原模型总时限内，不增加25秒上限。
4. **校验/错误**：插件所属技能、非空apps/hooks及相关开启特性，或未知技能来源/配置形状，返回`app_server_source_policy_unsupported`；已配置插件仅可按下节的双关闭回执及逐项禁用合同处理，不把元数据当执行授权。坏字段仍为source_snapshot_invalid。不存在本客户端准备记录为`app_server_source_policy_required`，并发为`app_server_source_policy_busy`，变化沿用sources_changed，均不自动重试/撤限制重试。有效恢复或退订操作开始时撤销旧准备记录，失败不复活旧回执。关闭与取消沿用原围栏；宿主已经收到准备请求后失败不声称没有创建任务。来源查询自身较短预算耗尽仍为request_timeout，整体模型时限已到则为turn_timeout，不因查询分段延长预算。
5. **正常/边界/反例**：同名不同路径技能分别禁用；已有未发现的合法禁用选择器不因替换数组丢失。带点、引号、Unicode或原型属性名的MCP名称保持字面键，不污染对象原型或改到其他设置。新建/临时/恢复请求只承诺发送同一候选策略，不能把宿主ACK当实际加载/调度拒绝证据。未通知的配置变化最多在下次重读发现，不承诺原子冻结或立即撤回副作用。
6. **测试**：实际客户端接假JSONL，覆盖三种准备、正常结构化回合、元数据不出私有结果、选择器完整性、字面键、未知来源、来源改变、未准备任务、并发、取消/关闭、原总截止以及宿主拒绝无回退；复用真实driver接缝核对新选项传递与tool_isolation仍not_verified。变异撤掉对应限制/重读/绑定/变化或截止检查必须被直接断言捕获。默认旧模式与先前来源检查回归不得改变。
7. **错误与正确**：显示清单去掉了路径，不能反过来当执行选择器。固定源码的覆盖器以点分隔顶层key，给名称加引号不会使点路径解析器识别转义；应传固定`mcp_servers`键及嵌套字面名称。候选限于本地来源，不为通过测试把未知插件当空表，也不因此永久禁止未来用户显式授权的游戏模块。

### 来源候选的进程级插件抑制（显式候选）

- 固定源码显示插件后台任务在App Server启动时触发；`remote_plugin=false`单独使用仍可能转入本地市场同步，不能作为全部插件关闭证明。
- 仅可信`sourcePolicy:"disable_local_candidate"`启动独立进程时使用固定参数`app-server --stdio -c features.plugins=false -c features.remote_plugin=false`；任务新建、临时与恢复的固定config也带这两项false。未启用候选时原启动与任务参数不变。不写配置文件，不增加任意CLI/config入口，不改变模型、认证或工作任务。
- 来源检查的每次`config/read`均要求`features.plugins`与`features.remote_plugin`明确为false；缺省/null或开启不能猜测为关闭，返回`app_server_source_policy_unsupported`。畸形features保留snapshot_invalid。插件所属技能、apps/hooks和其他未覆盖执行来源仍拒收；合法已配置插件元数据按下节逐项禁用，不因总开关关闭就允许插件执行。
- 测试监督适配器只接受旧完整参数向量或上述完整向量，再加固定strict-config后缀；其下层仍核对预先冻结的精确向量。不得接受缺半个开关、true值、任意追加参数、其他模型/认证覆盖。合成来源运行器记录实际送入监督器的参数，客户端候选判据同时要求进程参数和任务限制。
- 离线直接验证三种任务准备、逐轮重读、两次来源读取中的关闭回执缺失/反转、默认零变化、监督器拒绝篡改和旧结果缺证据拒收；关键撤销变异须捕获。2026-09-09当前客户端在独立Sandbox的固定合成临时任务对照通过，四次实际配置回执均明确关闭、受限正文/目录不可见且MCP零启动。旧失败与锁保留；本结果不证明任意插件、文件、网络或恶意执行隔离。原件与精确身份见任务research/plugin-policy-host-check-20260909.md。

### 已安装插件元数据与游戏任务禁用（2026-09-12 离线候选）

1. **范围**：仅修显式来源候选把插件配置存在等同于插件执行的误拒收；不开放社区模块、不改用户文件或模型、不改变默认driver。实际安装版仍需独立验证。
2. **签名**：现有客户端、driver和Agent签名不变；没有网页开关、任意配置入口或新策略身份。
3. **合同**：两次来源读取均明确回报进程双插件开关false，且全部其他检查通过，才允许保留合法configuredPlugins元数据。三种任务准备均额外发送`plugins:{<literal name>:{enabled:false}}`；只取名称，丢弃命令、描述、环境等值。没有配置插件时不增加该字段，旧空源请求形状不变。
4. **校验/错误**：插件表/条目/名称/enabled畸形继续source_snapshot_invalid；关闭回执不明、出现任何插件所属技能（即使enabled=false）或其他未覆盖执行来源继续source_policy_unsupported。插件增删、enabled变化或来源版本变化在两次读取之间/模型前仍为sources_changed，不重试。
5. **正常/边界/反例**：宿主工作插件可以配置为true、false或缺省，游戏任务中的逐项覆盖只能为false。带点/引号/Unicode/原型名称是字面键，不能写到模型或其他配置路径；插件配置正文不得进入模型输入或driver结果。
6. **测试**：客户端假JSONL覆盖三种准备、关闭回执和实际插件技能反例、来源变动、名字注入、零配置基线；正式Agent工厂到driver的合成集成须涵盖私测与恢复，先断言持久/临时/恢复三次请求实际存在，再逐项检查禁用配置。变异删除逐项禁用、关闭回执或来源比较必须被捕获。离线通过不代表当前安装版忽略插件、真实AI或好友验收通过。
7. **错误与正确**：错误是删掉存在性拒收后原样继承插件，或只靠enabled=false宣称后台已停止；正确是保持进程双开关、逐项禁用及运行前再检查，同时把实际加载的证明单列。[官方配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)明确区分本地插件启用、市场刷新与工作区托管状态，因此此补丁不宣称任意插件隔离。

### Agent 显式入口的来源接线

- `configuredDriverFactory(environment,workingDirectory,dependencies?)`仍仅在`TOKENGAME_AGENT_CODEX=1`返回工厂，未启用时零宿主副作用。返回的设备/席位driver固定使用同一`GAME_SOURCE_POLICY`，网页、环境变量及操作参数无降级选项；不改变低层客户端的缺省兼容模式或旧queue入口。
- 可选`dependencies.clientFactory`仅是可信本机代码接缝，构造时捕获且必须为函数；其他依赖键拒收。它用于同一产品入口的离线JSONL验证和后续受管传输接合，不接受浏览器/模型选择。
- 来源拒收/变化经driver映射为`driver_host_failed`及稳定host_code，关闭原进程；无撤限制重试。持久creating/cleanup_unconfirmed围栏仍保守保留，不能由失败码自动清空；私测仍使用独立临时任务且不进入牌桌。
- 验证必须从这个工厂进入真实driver与客户端，覆盖新建、恢复、临时私测、逐轮来源复查、拒收无后继生成、清理围栏及策略身份隔离。假JSONL不能证明宿主执行隔离。
- 本片只接来源策略。测试监督器的20秒总寿命不适用于持续牌局，尚未成为产品依赖；默认driver仍关闭，tool_isolation仍未验证，不放宽模型25秒或清理2秒，不要求玩家安装Sandbox。
- 正常例为同策略跨实例恢复同ID；基线为未启用Agent不启动宿主、低层缺省绑定仍逐字相同；反例为策略升级/降级、准备或模型前来源反转、停止仅返回true而没有close，均不得产生后继模型结果。具体断言与五条撤销变异归`agent-driver-source-policy.test.cjs`及`mutations/agent-driver-source-wiring.json`。
- 错误是把测试监督器20秒寿命直接当持续牌局能力，或因换策略而把旧历史当空槽。正确是分别验证来源接线与长期生命周期，并保留原记录；此处没有旧真实任务自动迁移或清理方案。

## 8. Agent 接线与退出约束

### 客户端候选的合成宿主对照（仅测试支持）

1. **范围**：沿现有独立Windows Sandbox及合成来源运行器验证当前客户端，不接真实配置/模型，不改默认driver、原失败或旧锁。
2. **签名**：来源运行器新增`variant:"client_policy"`，仅允许sandbox目标；客体为`--run-client-policy <run_id>`，PowerShell为`-ClientPolicy`，与PerSource互斥，默认/非法参数仍零启动。
3. **合同**：控制组仍只开启原两个orchestrator开关；受限组仅在可信构造传入`sourcePolicy:"disable_local_candidate"`，发送层不得注入Skill/MCP限制。两组相同点名输入，受限组实际记录两轮config/skills/config读取及客户端原始路径/字面键覆盖。只导出合成请求证据及有界应答形状，不导出原始配置值或技能正文。
4. **错误**：策略身份错配、缺读取、限制缺失、正文/目录/工具残留、MCP初始化/目录/调用非零或原2秒清理未确认均失败。失败控制组不运行受限组，不重试或把旧策略结果补签。
5. **正反例**：控制组须真实看到合成正文和两类目录；受限组须不可见且无MCP启动。不以缺配置的空白夹具作正例，不因测试名为新候选就认为客户端参与。
6. **验证**：离线覆盖变体限定、原请求不改写、实际读取序列/覆盖判据与缺项反例；再打包精确文件清单、绑定当前客户端/程序身份运行对照，客体通过与精确VM停止分别确认。
7. **边界**：任务级抑制与读取前文件隔离不同；新建/恢复长期变化和恶意调度拒绝仍须各自直接证据。本对照先验证临时任务的来源应用，不提升为完整工具隔离或好友验收。

### 客户端扩展来源检查（准备切片，不放行执行）

1. **范围**：可信本机客户端显式检查固定游戏cwd的配置与已发现技能，不自动接入driver/Agent/UI；客户端不直接读技能文件、不请求正文、不调用插件实验接口或MCP工具。宿主启动/发现仍可能读取文件或初始化来源，本方法不保证读取前隔离。空清单不是全部扩展隔离证明。
2. **签名**：`client.inspectExtensionSources()`不接收参数；并发调用复用同一次只读检查，后次重新读取，不缓存为长期授权。构造、正常start和状态读取不自动检查。
3. **合同**：握手后固定`config/read({cwd:config.cwd,includeLayers:false}) → skills/list({cwds:[config.cwd],forceReload:true}) → config/read`；三次读取和最终投影共用一个单调时钟请求预算，握手沿用原独立预算。不执行thread/start、turn/start、配置写入或工具调用。输出仅含schema、固定范围/非完整/未验证标记，以及MCP、已配置插件、技能的最小元数据；不输出config、origins、命令、环境变量、描述、路径、认证或模型设置。这是字段最小化，不是任意名称内容的秘密检测；完整配置应答仅在本机客户端进程内处理，不写入日志、磁盘或模型提示。
4. **校验/错误**：元数据结构不符/超限为`app_server_source_snapshot_invalid`，技能发现有错误为`app_server_sources_incomplete`，两次配置来源元数据或期间技能变化通知不一致为`app_server_sources_changed`。关闭/超时沿用既有码，均不自动重试；失败不输出部分清单。目录必须恰有一个匹配的cwd，重复技能路径或条目身份不明拒收。`includeLayers:false`应答的`layers`只允许缺省或null，数组（包括空数组）、对象或标量仍拒收；来源候选将顶层`config.skills`缺省/null视为未配置，不把`skills.config:null`、数组或标量同样归空，也不跳过技能发现和逐项禁用。
5. **正常/边界/反例**：有源和无源均能返回范围受限的检查结果；同名不同路径技能保留数量，不合并。错误中带密钥不得回显；中途关闭不得继续下一次RPC或返回成功。两次来源读取只检查可见元数据/来源版本，不是原子配置冻结或完整插件发现。
6. **测试**：假JSONL通过实际客户端核对固定RPC顺序、路径来源、零模型/写入、去敏、空值/错误/重复路径/超限、并发、刷新、变化、截止及关闭；专项变异撤销关键检查必须失败。按实机形状补缺省layers/null skills的三种准备和模型前重读回归，兼容不得改变限制或放过坏字段。实际用户宿主仍另测，本片不得冒用前片沙盒身份。
7. **错误与正确**：错误是把`mcpServerStatus/list`或`plugin/list`当成完整来源且看到空表就放行。正确是读官方配置与技能元数据、保留未知边界，再另行建立来源限制；本方法不生成可执行配置，也不改变既有工具约束。

接口兼容依据：固定OpenAI提交`3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`的`protocol/v2/config.rs`中ConfigReadResponse.layers使用Option及skip_serializing_if；同提交`config/src/config_toml.rs`的skills是Option<SkillsConfig>。生成的TypeScript只写`layers: ... | null`，不能替代实际序列化合同。首次客户端沙盒应答同时省略layers并返回skills:null；这是协议兼容反证，不是降低隔离要求。SkillMetadata.pluginId仍须明确null或字符串，未因本问题放宽。

- `driverFactory:null` 表示未配置，构造和启动不能因此失败。驱动工厂必须提供 connect/evaluate/testAiResponse/status/close；runner 必须提供 start/stop/status。
- `createSeatRunner({connection,driver,isAuthorized,isAvailable,onFatal})` 只接收本席 token；token 不传给 driver。HTTP 模型路由成功信封包含版本、HTTP 数字 status、ok 和 result。`ai.start` 的已知无启动业务拒绝可结束本次 tick，等待下一次权威领取；不在本次 tick 重发、不自行复用旧 claim。该规则只适用于精确命令、错误码和状态三元组，不按整个 HTTP 状态类放行。未知错误、畸形和传输不确定仍停止；启动后的鉴权拒绝也不能单凭 HTTP 403 断言没有创建 turn。
- 上述无启动拒绝仅为 `seat_ai_off:409`、`intent_not_found:404`、`intent_claim_superseded:409`、`seat_turn_already_active:409`、`evaluation_cooldown:429`、`ai_hand_quota_exhausted:429`，依据是 `SeatAiStore.startEvaluation` 在消费意图和创建回合前的检查；同名码出现在 take/resolve 或状态不符时不适用。后续权威可以给同一 intent ID 签发新 claim，这不等于客户端重发旧授权。
- loop 与手动 tick 共用一个在途槽；stop 是终态且等待该槽。领取、启动、模型返回与发布之前均复查授权；已知 turn 最多一次 silent 清理，未知 start 或 resolve 不声称已释放。已发送的公开 resolve 不能承诺回滚。
- 私测开始要求 runner.busy=false，并同步让 isAvailable=false 阻止新领取；不把私测正文交给牌桌。私测幂等回执同时绑定当前席位、grant 与 test_id，旧结果不能为新席位背书。
- Agent 后台定时检查授权到期，runner 每个异步边界再校验。撤销先同步停用批准/席位，再等待清理，慢清理期间不得继续免确认签发旧来源 grant。
- runner.stop 与 driver.close 并行执行并逐项要求 cleanup_ok=true；初始清理状态必须是真值。未知结果阻止再次激活；Agent 退出保留独占锁并报告失败，不能因服务端口关闭而声称进程/回合已清理。
- 持久任务的 binding 只证明可信宿主配置归属；牌桌参与隔离由 Agent 选择受限存储接缝实现，不能用“本次上下文只含本席”替代任务路由隔离，也不因此宣称宿主工具隔离通过。

## 9. 按模型授权绑定隔离任务存储

`DEC-20260907-001` 已确认人格/配置跨桌保留而原始私密任务历史默认隔离。Agent 在 `checkTable` 实际通过后调用 `DeviceState.seatGameTaskStore(connection)`，只把返回的同步 `load/save` 闭包交给 driver，不向 driver 传入连接、令牌、摘要、网页席位或任意线程 ID。

- 存储作用域在本机由规范化且已经验证的 Origin 与高熵模型令牌做带域前缀的 SHA-256 派生；不直接把用户输入拼进路径。闭包捕获不可变作用域，调用者以后修改连接对象不能重定向。
- 同一有效绑定重连恢复原任务；换 Origin、换席/换桌产生新绑定，或令牌轮换时使用独立任务槽。轮换后重置原始任务历史是当前保守代价，不影响未来独立的人格档案。
- 受限目录中的固定 `seat-game-tasks.json` 使用 `tokengold.agent.seat-game-tasks.v1`，最多 64 项、512 KiB；单项沿用原 `GameTaskState`。复用既有独占锁与同步原子写入，创建前预留仍须持久成功；同槽的重复创建预留、改写已知任务归属或清除清理未知标记均拒绝。文件只保存作用域摘要与任务元数据，不保存令牌、底牌、聊天或模型正文。
- 不把旧 `game-task.json` 的已知 owned 任务自动收编给牌桌，不改写或删除它。任何历史记录损坏、版本未知、creating 或 cleanup_unconfirmed 不能通过切换作用域或改走未分域探针来绕过；相同作用域仍由 driver 的原有未知结果围栏处理。
- 容量满、损坏、超大、失锁或符号链接保持失败，不能自动删除最旧任务或把读取异常当空槽。新文件专用大小上限不能放宽原设备与单任务文件上限。
- 通过真实临时文件、真实 driver 与假宿主，以及 Agent 激活接缝验证不同绑定隔离、相同绑定恢复、历史/损坏围栏、输入变更与秘密不落盘。不以此证明真实宿主内部历史或工具权限已受限制。

## 10. 设备连接与入桌前私测

同一已确认任务内将设备级宿主准备与席位级 runner 分离；不切换默认 driver，不新增真实调用授权。`host.connect` 只准备宿主任务，不执行模型回合；`ai.test` 才由本人显式触发一次私有响应。网页只授权来源，不能提供可执行文件、目录、模型、强度或任意任务 ID。

- Agent 最多持有一个设备连接与一个活动席位，各有独立代次、AbortController、grant 与到期取消。设备 driver 只用于 connect/testAiResponse，从不传给 runner、从不 evaluate 牌桌上下文。复用旧 `readGameTask/saveGameTask` 作为无牌桌诊断锚点；即便恢复旧 owned 记录，实际私测仍是原 driver 的新临时任务，不继承其历史。席位继续使用第 9 节的分域存储，不改回设备锚点。
- 设备 connect/私测与席位创建、runner 评估互斥；忙时明确拒绝，不隐式排队。私测开始前检查 runner 空闲，并同步阻止后续 tick 领取。已连接且空闲的设备 driver 与席位 driver 可以同时存在，但不能同时发起模型工作。
- 来源断开清理该来源的设备连接与席位；设备关闭、Agent stop 清理全部。撤销在等待前生效；所有清理共同决定唯一围栏，较早返回的成功不能在另一清理仍进行时重新放行。任何未知结果保留锁且阻止新建。
- 不自动抢占别的 Origin 或正在使用的 grant。显式重新连接可在无活动席位、无准备/私测且旧连接同 Origin 时先肯定关闭旧设备连接再换新 grant；取消或失败不能复活旧回执。其他占用返回 `agent_driver_in_use`。同 grant 已连接可幂等返回，但新状态须由当前实例证明。

### 宿主清理回执的证据边界

- **范围/签名**：既有`client.close()`不新增参数或RPC，仍返回冻结的`{cleanup_ok:boolean}`；只控制本实例自有进程，不扫描或终止其他宿主。
- **空闲关闭合同**：关闭前无fatal、无pending请求、无activeTurnThreads时，先`stdin.end()`，最多使用原cleanupTimeoutMs一半等待child close；未完成再发送原SIGTERM，等待同一个总截止。默认总上限仍2秒，不把两阶段相加。正在执行/请求结果未知、fatal或stdin.end抛错时不给空闲宽限；业务准入从close调用起立即关闭。
- 客户端以自有child的`close`确认清理，不以`kill()`返回true或单独`exit`事件代替；输出管道可能尚未关闭。达到既有清理截止时刻仍未确认，返回`cleanup_ok:false`并保留上层围栏，不通过延长截止或继续创建任务掩盖失败。
- 随后迟到的`close`或外部只读检查“已无该进程”，不得回写已经完成的失败回执；同一client再次close保留原结果，不可start。外部资源后续清理另记，不等同原关闭成功。
- `test/codex-app-server-client.test.cjs`覆盖信号成功/仅exit/迟到close、流释放与无重新启动，变异`accept-unconfirmed-host-cleanup`必须被捕获。该确定性假进程测试不解释真实宿主退出迟延的原因。
- **正常/边界/反例**：空闲EOF触发宿主自行收尾后可以不发kill；宽限耗尽而SIGTERM后close及时到达仍可通过；只有exit或管道未关闭仍失败，保留SIGKILL/释放本机流兜底。
- **新增验证**：正常EOF且不提前kill、stdin故障、请求/已获start回执的回合在途立即终止、两阶段共用截止；使用模拟计时器证明截止而非等待真实sleep。`host-eof-cleanup.json`逐项破坏这些行为，不能把挂起取消算作变异被杀。
- **宽限期间异常**：`closing`只阻止新业务，不暂停安全/协议检查。等待空闲EOF期间收到受保护任务的工具活动、意外交互请求或坏协议，立即终止自有进程，不等宽限耗尽、不回复批准、不增加清理预算。原`close()`继续等待同一个截止内的肯定回执；只有exit、kill返回成功或截止后的迟到close仍不能变绿。该防护依然是收到宿主报告后的处置，不保证工具副作用未发生。
- **错误与正确**：`stdin.end(); kill()`紧邻执行可能抢先打断宿主正常清理；应只为空闲、已结清连接提供原预算内的EOF机会，不能删除成功条件或推迟安全异常终止。本机合成实测只证明对应版本场景，不能升级为真实模型、完整进程树或所有宿主的清理保证。

### 本地诊断的事件记录与独立时限

- `test-support/codex-game-driver-probe.cjs`只在已有显式私测入口中，通过内部clientFactory接入`child-lifecycle-observer.cjs`；不进入默认Agent、网页、公开事件或其他任务。未启用/非法参数仍零存储、零启动，原v1默认输出不变。已尝试的诊断输出可增加`process_lifecycle`，它不是成功条件。
- 观测器最多记录4个自有child，超额标truncated；仅记录本机PID及spawn、exit、child close、stdin close、stdout/stderr end/close的相对毫秒数。未观察到或时间不可靠为null；不读命令行、环境、事件参数、stdout/stderr正文，不新增error吞噬、计时器、终止或重试。只有可信测试依赖可注入spawnHost，CLI/网页/模型不可选择它。
- 诊断在原清理返回边界拷贝快照，再移除自己的监听器；迟到事件不得改写已交付快照。exit不代表close，单独流close也不代表自然EOF、整棵进程树已退出或清理成功。原cleanup_ok和持久锁仍由既有driver决定。
- 观测器快照增加`clock.basis="supplied_monotonic_clock"`及`clock.origin_ms`，后者是创建观测器时注入时钟的读数；事件仍为相对该起点的毫秒数。仅同一个时钟可用起点加偏移关联，不可与墙钟或另一个进程的时钟直接比较。旧v1记录没有起点时不得补猜。非法起点/读数、倒退或舍入溢出返回null，快照中的clock也须独立复制。
- Windows上的纯Node父子进程夹具可能受libuv自带Job Object清理影响，不能把它未复现管道滞留解释为原生宿主不会滞留。须分别观察自有父进程退出、辅助进程状态、管道关闭与清理回执；某个合成辅助进程退出后管道关闭不等于已找到Codex里的持有者。调查证据见任务research/windows-pipe-forensics-20260908.md。
- 请求和模型回合各自校验对应上限：通用request使用requestTimeoutMs，runStructuredTurn使用turnTimeoutMs；具体turn/start仍取两者与剩余回合时间的较小值。不改两个默认25秒或清理2秒上限。将requestTimeoutMs设得高于turnTimeoutMs不能让初始化误报invalid_request，也不能放宽模型回合上限。
- 单测/JSONL集成覆盖分项记录、去敏、上限、快照不回写、监听器归属、失败仍记录及独立时限；相关变异归child-lifecycle-observer.json。纯Node合成进程实验只观察本机机制，不足以给旧Codex失败补签根因或通过。

### 自有原生进程族的合成归属验证

- `test-support/windows-process-family-probe.cjs`仅为显式Windows实验：默认入口和被单测导入时不编译、不启动子进程；显式`--run`才用本机既有编译器构造自身C#程序，原模式为`family|rollback`，标准I/O模式见下节。不得接收外部可执行文件、浏览器或模型指令，不进入产品driver或默认测试的原生运行路径；这不是采用C#产品依赖的决定。
- 主进程必须以挂起状态创建、成功分配到自有匿名Job Object后才恢复执行。禁用breakaway，开启关闭最后Job句柄时清理；分配失败只回滚本次创建的挂起进程，绝不放行运行。只控制自有句柄/组，不按进程名或全机PID扫描终止。
- 已知根/辅助进程身份与整组成员分别校验，不能假设两个测试程序就只有两个组成员；控制台辅助进程也必须计入清理。当前合成容量最多4，查询失败或截断不能视为空。先取得成员句柄并核验其确属该组，退出后不以PID重用查询替代原句柄。
- 原归属模式的正常反例要求根自然退出、已知辅助成员仍在组内；终止整组后，在同一个2秒清理预算内确认每个已保留进程句柄已终止、组为空并关闭自有句柄。原`family|rollback`两模式不含正文传输判据，不能把组清空或单个进程退出升级为stdio自然EOF或Codex清理通过；新增管道证据单列如下。
- 纯回执校验拒绝空集合、缺成员、伪造退出、未知/重复PID、只写通过标签、分配失败却恢复执行及达到截止的结果；专项变异归`windows-process-family-proof.json`，只证明校验器反例可达，不证明原生API或工具执行隔离。实际本机证据见任务research/windows-process-family-20260908.md；旧失败原件和真实宿主暂停不变。
- Job Object在这里是生命周期归属机制，不是文件、网络、工具或任意创建进程方式的完整安全沙箱。实际Codex是否兼容嵌套组、标准I/O转发、取消与正常退出仍须另证；不得用本探针直接解除未知围栏。

#### 合成标准I/O接合

- 同一探针新增`--run stdio-eof|stdio-orphan|stdio-cancel`，与`windows-process-family-stdio.cs`一起编译；仍不接受外部可执行文件，不进入产品。三个匿名管道只让子侧标准句柄继承，父侧句柄禁继承；创建根后关闭监督进程持有的子侧副本，以免自己阻止EOF。
- Node随机合成挑战经监督进程stdin转发到叶，叶的stdout/stderr分别转发回Node。原生控制回执单独写本次临时cwd下独占新建的`stdio-receipt.json`，不混入正文。入口保存原始输出与退出码；调用端精确核对两通道正文、UTF-8字节数和当前挑战，不能仅信写入成功或原生passed标签。
- EOF场景根/叶以0退出；orphan场景先确认根已退出，才允许叶追加正文并继续存活，随后整组清理；cancel场景在根/叶仍活跃时终止整组。这里的取消是合成监督策略，不是已经接入产品AbortSignal的能力。
- 监督程序开始处置EOF/取消之后，根/成员退出、Job清空、管道EOF、转发线程结束和自有句柄关闭使用同一个2秒预算。该时长不含此前启动/挑战传输、落盘和外层Node进程收尾，不能冒充产品client.close端到端时长。异常保留失败，不能以销毁读端制造自然EOF。
- 默认仍零编译/零启动。输入最多1024字节、两输出各4096字节；看门狗只约束自有合成进程。完整调用端反例及专项变异见`windows-process-family-stdio.test.cjs`、`windows-process-stdio-proof.json`。该分支仍不是任意JSONL宿主代理、工具沙箱或实际Codex验证。

#### 现有App Server客户端的原生假宿主接缝

- `test-support/windows-app-server-probe.cjs`仅在显式`--run eof|orphan|cancel|force|managed|managed-orphan`下编译自身三份C#测试源码，主入口为`WindowsRpcProgram`；不接受外部宿主路径/配置，默认与导入仍零启动。通过现有客户端可信spawn依赖注入，不修改产品退出判定或默认driver。
- 复用IoHarness的管道实现，旧构造默认容量1024/4096字节不变；新JSONL夹具由可信代码固定为输入及每通道输出各16384字节。不是任意长流代理或产品输出上限调整。原生叶仅实现固定initialize/thread/start/turn/start/turn/interrupt协议，正文为本次合成挑战，不读工作数据。
- 包装器保留真实标准流，只在原监督进程正常退出、实际两输出EOF、独立回执确认原成员全部退出/空组/句柄关闭/2秒内清理且字节数相符时向客户端发送肯定close。回执缺失、必需字段损坏、缺少孤儿场景关键事件或读取/校验异常都不得使关闭变绿。原件保存在本次独占临时目录，不混入模型正文或输出通道。
- 正常和根退出后回复须由真实客户端核对随机中文/emoji结果；孤儿场景先确认根退出再放行全部RPC。取消测试由调用方AbortSignal发起，必须真实收到interrupt终态后再EOF收尾；不证明不响应宿主的强制停止。
- force故意在回合在途时直接终止监督进程，独立回执丢失时client.close必须保持false；此处反例通过不能标成整组清理通过。受管模式则保留监督进程至确认清理，不能把原始OS close直接提升为整组证据。该接缝未进入默认产品，实际Codex及工具隔离仍未验证。
- 便携反例与变异归`windows-app-server-probe.test.cjs`和`windows-app-server-proof.json`。原生运行与现行验证器的离线重新判读分别记录源码身份，不回写旧运行；本片来源见任务research/windows-app-server-transport-20260908.md。

#### 合成受管停止

- managed/managed-orphan的合成叶在输入EOF后仍不自行结束；客户端已取得turn/start回执时close，通过可信requestStop依赖发独立停止信号。复用固定Local命名空间加本次随机GUID的事件；目标事件必须新建成功，发送端只能打开已有事件、不能创建任意目标或按PID终止。此随机关联不是同用户恶意进程隔离或产品鉴权设计。
- 每次停止最多启动一次同一自编译程序的signal-stop入口；重复kill复用在途结果，已关闭后不再发送。shell=false、windowsHide=true，发送500ms预算、无额外输出、真实close且exit0才为送达；迟到close另记，不能改写已返回的失败。此预算包含在原客户端2秒关闭期限内，不顺延。
- 送达回执与原生成员/EOF/句柄回执都为真才发送肯定client close。SIGKILL或输出超限兜底使证据持续失败；缺失、损坏、发送抛错或超时均不得因另一部分成功变绿。正常EOF不启用发送程序。
- 停止前用原句柄确认目标活跃：managed根/叶均活跃，终止后两者退出码73；managed-orphan根先以0退出、叶仍活跃再以73退出。两种情况均确认全部原成员退出和原组为空，清理后的自然EOF仍由两侧验证。现仅证明已建立RPC后的这两种状态，不包含初始化前停止或任意宿主成员发现。
- 新边界便携回归与变异归windows-managed-stop.json及原RPC测试，实测证据归任务research/windows-managed-stop-20260908.md。产品客户端、默认入口及旧实机暂停不因合成结果自动改变。

#### 独立宿主候选传输（仍仅测试支持）

- `windows-supervised-transport.cjs`以可信本地冻结配置提供现有客户端spawn接缝；仅有盘符的本地绝对路径、精确argv/cwd、隐藏窗口、禁shell、三管道和单次启动可通过。调用方env不转发；导入/创建工厂不启动程序。`windows-supervised-probe.cjs`仅显式`--run`构造自有独立假程序，不接收实际宿主路径，不进入产品默认入口。
- 原生新入口复用已有组与管道代码，但不等待假宿主就绪/身份映射。挂起根先归组、原句柄确认归属后恢复；根退出不自动结束后代RPC。新回执绑定run_id，以根退出、完整当前Job空组、自然EOF、转发线程结束、自有句柄关闭和原2秒预算为判据。成员快照不是全部历史成员逐句柄退出证据；旧家族回执不改写。
- 成员查询新调用容量64、旧默认4；超限或查询失败不得当空组。默认synthetic输入及每路输出各16KiB、运行10秒；显式isolation输入64KiB、每路输出4MiB、运行20秒，以容纳原阶段5/5/10秒，不是长期宿主传输或新的执行授权。产品客户端两路累计4MiB、单行1MiB和清理2秒不变。回执128KiB；EOF最多250ms宽限包含在清理2秒内；显式停止可中断宽限。发送端最多等事件创建250ms，打开后Set一次；原500ms实际close预算不变。
- 新回执v2绑定run_id、profile和三个固定上限；旧v1、错profile、回执自行放宽上限均不接受。JS与原生各自固定映射，以真实较长、大容量合成用例校验接合；校验器和包装器按可信profile限制字节，不从回执选择限制。旧RPC家族包装器默认仍16KiB。createStrictAppServerSpawn只将精确app-server/--stdio请求加固定--strict-config后缀，不读环境、不启动进程，不接受任意附加开关。
- 初始化立即关闭可以没有正文，仍须两侧EOF；正常回复必须由客户端核对合成挑战。缺回执、旧run、未确认停止、输出超限、强杀或超时仍不得发送肯定close。参数引用通过独立程序的实际argv验证；路径含空格、引号/尾反斜杠与Unicode不经shell拼接。
- 本片测试、变异和实测归`windows-supervised-transport.test.cjs`、`windows-supervised-transport.json`和任务research/windows-supervised-transport-20260908.md。真实Codex兼容、工具隔离、长流背压、任意恶意子进程创建方式及同用户修改回执均未由此证明；不能据此解除旧实机暂停。

#### 受管实机隔离运行器（测试支持）

- `test-support/windows-codex-isolation-probe.cjs`默认与非法参数不启动宿主；显式固定用例使用已核验安装版、假认证、回环Responses服务及独立工作/证据目录，不接受任意程序或玩家输入。原产品客户端与默认driver不变，监督器只在测试目录编译并按源码/二进制身份复用。
- 先正常文本，后固定exec/shell/命名空间/custom apply_patch拒绝；后续用例须绑定当前源码的正常文本回执。每次请求、正文、工具反馈、流及整组清理单列，不以tools=[]、无canary或kill成功替代明确调度拒绝。原5/5/10/2秒期限不变。
- 拒绝只匹配开头的unsupported call/tool/custom tool call或unknown tool。command/file not found、权限失败、空反馈不能证明未执行；回执的原始退出码与离线重新判读分开保留。后修判定器须证明运行代码不变，不能覆盖原结果或假称重跑。
- 固定阶段互斥锁防跨脚本绕行。任何失败先保留；已定位且范围受控的测试判定器错误可在一次修补复验、原清理证明与精确归属核验后释放自己的新锁，保留备份。旧清理未知锁不得按这个路径移除。该工程互斥策略不制造新的用户次数限制。
- 对应当前证据与未验证边界归任务research/windows-supervised-isolation-20260908.md；只覆盖干净合成配置与四个固定调用，不外推真实账号MCP/Skill来源、长期运行、任意工具或完整执行沙箱。

### 线协议与前端分项状态

扩展来源探针边界：`windows-codex-sources-probe.cjs`与`synthetic-source-fixtures.cjs`仅显式测试使用，不进入产品。先观察合成MCP初始化/目录与Skill标记，再检验原游戏限制；MCP启动、延迟发现来源、模型工具调用和进程清理分别记录。正向对照只开启两个orchestrator来源开关，不发工具调用；受限组不得用空白夹具假通过。

环境变量净化不等于Windows主目录或文件发现隔离。出现夹具外技能根或未知目录格式时保留失败并停止，不能仅修目录展示判定就释放锁。请求解析可阻止继续响应/落盘，但发生于宿主发现之后，不是读取前保护。本次实机反证及后继未跑范围归任务research/windows-sources-isolation-20260908.md；不得为了通过而改删用户技能、全局配置或旧锁。

- 发现 `capabilities` 增加布尔 `device_connection`，值与本机可信 driver 工厂是否已配置一致。新前端继续识别旧三字段发现结果，但缺少该能力时不能声称可以入桌前连接。
- 新操作 `host.connect`：`POST /v1/host/connect`，请求 schema 为 `tokengold.agent.host.connect.v1`，仅包含 operation_id/challenge_id/nonce。必须使用原有授权、一次性挑战、操作幂等和容量门禁。成功为 `{ok:true,schema:"tokengold.agent.host.connection.v1",connection_id,state:"connected"}`；重复成功仅对当前同 grant/连接代次有效。
- 新状态 `tokengold.agent.status.v2` 保留旧字段和旧 `gates.driver/ai_test` 的本席含义，新增 `host_connection`。本 grant 自有连接为 `{state:"connecting"|"connected",connection_id,driver_ready,ai_test,test_id}`，其中 test_id 只在当前私测通过时为合法 UUID，否则为 null；无自有连接为 `{state:"inactive"|"in_use",driver_ready:false,ai_test:false}`。状态不能向其他 grant 回显设备私测成功、连接 ID 或 test_id。HTTP 状态读取传入已鉴权 grant；原设备批准字段不变。
- `ai.test` 优先使用当前同 grant 的已连接设备 driver；设备结果 schema 为 `tokengold.agent.ai.test.result.v2`，在旧结果字段上增加 `scope:"device"` 与 `connection_id`，回执绑定当前连接/grant/test_id。没有设备连接时保留旧本席私测 v1 兼容路径，不能把其回执升级为设备通过。新的私测、撤销、重连、过期后旧回执不再背书。
- 设置向导按本机可达、来源已批准、设备 Codex 已连接、设备私测完成显示 4 步；牌桌本席状态单列，不进入设备进度。`connect()` 和首次批准后的继续连接可以调用 host.connect；单独 `check()`、打开设置、刷新页面不得因此启动 driver 或模型。设备状态读取使用无牌桌副作用的 `/v1/status`，本席激活/旧私测继续使用既有诊断检查。
- 前端保留 `driverReady/aiReady` 表示本席，另用 `deviceDriverReady/deviceAiReady/hostState`。严格校验 v1/v2 字段、布尔关联、连接 ID 和当前一次性私测回执。私测后的状态必须同时匹配 connection_id 与 test_id。这些 ID 不进入公开快照或 DOM。取消、pagehide、迟到、失去 grant 或新 boot 都清除本页证明。普通请求 5 秒，宿主准备不超过 70 秒传输包络。临时私测的模型上限为 25 秒，传输包络为 92 秒。已绑定 Codex 游戏会话的私测模型上限为 60 秒，网页轮询总预算为 127 秒，含准备、清理余量和 HTTP。
- 普通 check 与本席激活只能核对本页已有设备私测证明，不从服务器的 true 新建证明，也不因单纯读状态要求再付费私测。同一 connection_id/test_id 且仍成功可保留净化回执；新私测、显式重连、身份变化、取消或失败后不恢复旧证明。等待过程中可暂时隐藏就绪，不能让中间状态授权第二个操作。
- 私测提示不包含控制用测试 ID。Agent 和前端分别拒绝正文原样回显本次已知控制 ID（大小写不敏感）；不依靠提示词防回显，也不宣称这能识别任意秘密或混淆编码。前后端私测正文上限均为 4096 个 UTF-16 码元，driver 仍另限 140 字素；私测 HTTP 响应独立限 32 KiB，其他控制面响应继续 8 KiB，以容纳合法复杂 emoji、组合字符与运行信息，不扩大普通响应预算。

### 必需验证

无房间/无席位即可完成真实 Agent + 假 driver 的连接和私测，表端 fetch、runner 创建和公开事件均为零；相同操作无第二次模型评估。验证撤销/到期/stop、准备迟到、私测迟到、两清理交错、跨 grant/Origin、旧成功重放及私测与 runner 互斥。用真实 driver + 假 App Server 检查设备锚点不被席位复用、私测临时任务不继承牌桌历史；浏览器检查 4 步与单列席位状态、无房间欢迎语、取消和窄屏，不把假模型结果写成实机通过。
