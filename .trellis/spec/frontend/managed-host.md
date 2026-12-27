# 持续宿主进程管理（候选）

## 可选的自定义模型 API

1. 本机独立助手由 `05-AI.cmd` 选 6 或 `node src/run-api-agent.cjs` 启动，监听 `127.0.0.1:7812`。只接收专用环境变量或本机交互输入，禁止网页、命令行参数和其他应用凭据自动填入密钥。
2. 用户指定可信 HTTPS Chat Completions 完整地址，模型名最多 100 个字符。密钥为不含空格的可见 ASCII，经请求头交给所选服务商，不能进入网页、房主记录、错误详情或档案。型号可能进入房主的搭档统计。
3. 连接只检查配置。私测由本人触发，发送固定问题并显示本次实际回复。评估独立使用本席已知牌、结构化公开状态、预设互动含义和允许的内置设置。无自由聊天原文、任意人格文本、历史会话或本机工具。沉默也可能计费。
4. 非流式、单次请求，不跟随重定向，超时上限 25 秒，响应上限 128 KiB。取消、非 200、歧义内容、超限、截断、异常决策或敏感回显时停止。对网页只给约定的失败说明，不补发。
5. 仅已授权的当前助手在就绪时返回安全的 `host_connection.api_model`。刷新经用户接回后恢复本席、载体和型号，不沿用私测通过标志。该字段不能与原生会话、会话票据或未就绪状态混用。显式 Codex 链接优先于已选的 API。
6. 开发验证覆盖成功答复、取消、密钥回显、服务商错误、连接错配、刷新及重复计次。见 `api-agent`、`api-game-driver`、`agent-connection`、`device-host-connection` 和 `error-code-registry` 测试。
7. 两款游戏的浏览器模拟只验证本机流程。限额真实端点的费用、格式、延迟和异地双人结果须分别记录。见[本机验收说明](../../../MODEL-UPGRADE/20261219-1959-advisor_guided/GEMINI-WEB-API-20261225.md)。

## 已入座的 API 助手与单次私测

1. **范围**　仅覆盖同一有效授权下，API 设备和活跃席位使用独立驱动的情形。其他宿主按各自规则清理。
2. **接口**　本人按键才调用 `testAiResponse()` 和 `POST /v1/ai/test`。发生错误时可用原连接 ID 只读核对 `/v1/status`。
3. **状态**　设备私测更新私有回执。席位运行、撤销权和预算单独核实。私测失败立即撤掉旧回复和通过标志。仅当原 API 设备仍健康、相同授权的席位仍在运行时保留它。
4. **异常**　遇到限流、忙碌或回复丢失，不重发模型请求。状态也不可达时撤下旧用量，提醒仍可能计费。授权失效走原有拒绝路径。停止等待使旧响应失效，只保留匹配当前网页、实例、席位和绑定的清理能力。
5. **浏览器历史**　前进后退只切换页面。以当前助手别名更新历史项，保留回程位置。显式会话链接优先，缺失片段仍需完整链接。禁止将票据或座位凭据写进历史。
6. **验证**　`agent-connection` 覆盖限流、忙碌、丢回执、核对断网和取消。`table-wake-bootstrap` 覆盖取消后的主动撤销。`table-ui-layout` 和解压包浏览器回归检查前进、后退、刷新与单次接回。
7. **易错点**　私测失败不证明牌桌已停止评估。依据活跃席位状态说明可能的费用，单独显示最近一次私测结果，不从历史绿勾推断本次成功。

## 仅本人公开提问

激活时可选 `usage_policy.mode=on_request`。只在进行中且本人属于本手阵容、提问事件在本手公开时间线可核对、同时匹配玩家和席位、逐字命中本地问题表时才允许扣次。后续加注覆盖来源时，权威侧将尚未处理的本人最新 `question_event_id` 合并到同手唯一待办。已启动、切换手数、关闭或被消费的工作不传递标记。普通模式保持原有筛选。

驱动仅在本机预算允许后启动。同房同席重连接续已经消耗的事件，不把事件标识写入用量回执。旧版助手无法识别该模式时不能静默改成自动评估。玩家或 AI 仍可沉默。见 `companion-questions.test.cjs` 和 `npm run acceptance:questions`。

## 游戏会话选择

连接页用只读摘要显示已确认的载体、会话、模型和推理强度。完成网页授权后先读本机游戏会话目录。历史会话必须归当前助手并通过载体设置与来源检查。系统分配优先恢复浏览器记住的可用会话键，再选目录中的首个可用项。待确认的恢复项需手动选。当前连接的切换、选旧任务及新建均走一次性操作挑战。空目录须经玩家确认才能分配新会话。

Codex 使用专用任务的原生 ID，恢复需核对返回的 ID。Claude Code 先分配 UUID，首次测试游戏会话或首次牌局回复按该 ID 建立，后续继续同一会话。本席 runner 复用设备端已选中的 driver。选中的原生 ID 和历史列表仅出现在已授权的本机设置接口，牌桌状态和公开发言都不携带这些数据。

选定游戏会话后，普通设置页的「测试 AI 响应」向当前已授权会话发送一次玩家填写的单行测试消息，长度上限为 240 个 UTF-16 码元。宿主收到玩家提交的原文。网页轮询当前测试 ID，回填该轮真实回复。设置页的 Codex 同会话私测最多等待 60 秒模型回复。牌桌评估继续按牌桌的响应上限执行。发送使用一次性操作挑战，其他会话、旧回执或旧授权的回复均拒收。兼容旧请求的默认测试消息与载体临时诊断各有独立入口。测试内容仅在本人设置与对应宿主会话可见。

从专用 Codex 会话执行 `codex:bind-session -- --game` 可签发一次性登记票据，授权后仅可确认该 ID。旧链接继续仅跟随工作会话的模型设置。登记使用同一已知 ID 恢复，宿主必须报告同项目路径、可用状态和模型设置。登记成功后才持久化来源与 ID，后续恢复沿用该会话配置。牌局占用助手期间拒绝更换。准备连接时不发起模型回合。

另一个 Codex 进程可能继续持有空闲会话的写入权。`thread/resume` 对已确认的自建会话明确报写入冲突时，本机助手可经 Codex 桌面端提供的会话工具连接同一目标。此路径要求已批准的回环网页、可核对的桌面工具与同配置下已登记且可用的独立任务。助手保留目标的桌面写入者，使用独立任务的宿主身份读取、发送和等待。缺少条件、会话繁忙或其他宿主错误时按对应状态报错，绑定失败后不自动重试、改选或公开发言。

`desktop_game` 表示该会话可进行本人设置私测，也可按通常授权接入本机私人德扑。旧助手的 `desktop_test_only` 回执继续只允许设置私测。登记成功后可经普通入口恢复最近一次选择，恢复不触发模型调用。私测与默认入口的实测见[核验记录](../../../artifacts/game-session-20261205/desktop-native-rpc/production-verification.json)。

### 本机棋牌桌面会话与 Claude 流式回执

1. Codex 桌面玩法仅用于经授权的本机桌，并沿用正常本席 runner。旧助手限德扑，发现响应头 `X-TokenGold-Companion: cards-v1` 才向玩家提供第二款游戏和内置搭档功能。Claude Code 走其受管 CLI 传输。两侧都经同一权威命令发布发言。
2. `desktopTableData(modelContext)` 校验本手本席投影。同步 `canEvaluate` 在预算扣次前先排除不能转交桌面会话的输入，发送处独立地复查一次。`desktopGamePrompt(modelContext, preferences)` 只采用内置枚举并就地计算提示，`desktopHoldemPrompt` 保留旧调用接口。`runDesktopGameTurn({ modelContext, signal, preferences })` 通过 `desktop_game` 路径返回结构化决定。Claude `run(request, { signal, timeoutMs })` 只交付一份终态 `result`。
3. Codex 桌面层只复制本席牌面、公牌、席位数字与有限状态枚举，去除聊天、玩家自定义名称及人格文字。出站时与原目标同一回合关联，入站需核对原文、来源和结束状态。桌面会话继续受其宿主现有工具权限控制。
4. 无活动手牌时桌面分支返回沉默。已知有额外工具活动或回合条目被截断时拒绝公开。Claude 最终记录和标准错误分别上限 64 KiB，标准输出单条 JSONL 上限 256 KiB。进程监督器约束两条输出合计 4 MiB，流式读取器只保留单条未完成记录和唯一终态。超限、错会话或重复终态拒绝并走原清理路径。
5. Claude 只在读取完整终态后发送 END。当同一次受管回执报告 `input_end`、确认空进程组和管道收尾、根进程在清理起点仍在作业组时，退出码 73 可作为终态之后的受管收尾。终态的成功状态、当前会话和结构化文本仍须核对。关闭 AI 或超过本席时限的输出由权威丢弃。
6. `codex-desktop-session.test.cjs` 锁定目前许可的投影和回合边界。`claude-code-native-probe.cjs` 验证超过 512 KiB 的合法中间输出后仍能接收终态并模拟发布，并覆盖终态后缓慢退出、普通非零退出、超长终态和无换行输出。真实双席须逐条核对两席的同手权威公开事件，以及两页对应的桌边气泡和公开记录。
7. 复测可在当前手开始后设置「本手后暂离」，保持已开启的 AI 到终态或时限，避免自动开启下一手。分别记录宿主终态、权威公开事件与两页首次观察的时间。

### 常驻席位的牌局上下文

桌面转发仅允许进行中的德州扑克和炸金花。由本机根据已知合同生成固定问题意图、表情和牌局描述。只认本手已公开的玩家消息，严格整句匹配，区分发言者，不将对手的话当作自己的要求。原文、玩家标识、人格文本、导入与成长笔记均不进入桌面。炸金花仅在自己已看牌时可见自己的三张牌，闷牌时只传闷牌状态。未知合同、错桌、牌况异常不调用桌面。新增游戏不得借用已有合同自动获得接入权限。

1. 本机席位助手在绑定后持续领取合法事件。翻牌、下注、加注、玩家发言等由权威决定何时评估。思考中的事件继续合并，AI 发言可进入后续对话上下文，启动评估仍走现有白名单、冷却和单并发。
2. `model_context.recent_table_events` 提供当前手最近八条公开玩家动作和街道推进。动作只带街道、席号、动作类型与金额。新手和新房重置记录，进入同一评估的公牌、本席底牌和公开 `timeline` 仍使用权威投影。下一席行动窗口成为最新触发时，最近的加注或翻牌仍随快照送达。
3. 受管 Codex 游戏会话读取公开 `timeline` 原文，并可根据普通牌桌聊天和新动作主动发言或选择沉默。桌面转发会话保留其现有工具权限，输入限于结构化牌况、事件类型及经过白名单投影的最近动作。玩家聊天中的文字没有操作牌局或宿主的效力。
4. 验证同时核对实际宿主终态、同手权威发言和两个页面。沉默的有效终态也计入评估。用受管路径时仍核对原会话 ID 和宿主设置，写入端冲突在开牌前处理。

独立回环测试桌可在构造时显式设置真人行动 60 秒和 `testWindowMs: 60000`。本席 runner 仅接受 `http://127.0.0.1` 上相同的显式测试窗口，并核对权威私有评估上下文的窗口标记及截止时间。桌面转交和 Claude Code 驱动传递对应预算。普通启动、HTTP 请求和保存的 AI 档案没有启用该测试窗口的入口。`seat-ai-configuration-command.test.cjs` 验证第 40 秒发言、截止时丢弃与原档案值保留。

会话入口若有公开标记 `from=codex` 但缺少完整片段，进入手动连接并等待完整链接。回退至系统分配必须从普通入口重新进入。手动表单接受当前牌桌同来源的完整链接，票据暂存在内存，历史只保存实例标记。读取链接后仍按原来的网页授权与会话确认进行。

## 范围

本片实现产品目录内的 Windows 受管 stdio 传输，已按下节接入Agent显式工厂，不是权限沙箱、不默认启用、不改配置或自动运行真实Codex。旧 test-support 的 10/20 秒监督器与历史证据保持原样；新协议不兼容旧回执，不能借用旧通过。Windows ABI 声明沿用已验证形状，但新控制泵不能复用旧的原样 stdin 泵。

## 签名

```js
createManagedTransport({supervisor, executable, cwd, proofDirectory, args, env}, dependencies?)
transport.spawn(executable, args, {cwd, shell:false, windowsHide:true, stdio:["pipe","pipe","pipe"]})
transport.active // {child, done, status()}，首次启动前为 null
verifyManagedReceipt(receipt, runId)
```

依赖仅允许可信代码注入 spawn/readReceipt/setInterval/clearInterval。active.done 返回元数据，不含回执正文、stdout/stderr、环境、路径或模型文本。原生可执行入口固定为`run <uuid> <executable> <cwd> [args...]`，无需 named-event 发送器或轮询进程名。

## 控制合同

可信本机代码提供固定 supervisor/executable/cwd/proofDirectory/args/env；构造零 I/O，首次 spawn 核对完整向量及隐藏窗口、三管道、无 shell，单实例只启动一次。没有浏览器或模型可选的路径/控制字段。退出回执仅写独占目录内的固定文件，不写正文或配置。

Agent 到监督器采用二进制帧：一字节类型与四字节小端长度，1=续约、2=宿主输入、3=输入结束、4=立即停止。控制帧长度必须为零，数据每帧最多 1 MiB；原模型输入只能包装成数据，不解释成控制。续约间隔 2 秒、原生存活租约 10 秒，没有固定整场寿命。租约不延长 driver 的准备 60 秒、响应 25 秒与清理 2 秒上限。

输入结束只关闭子进程 stdin，至多 250ms EOF 宽限；停止不等待宽限。父输入管道断开或租约失效也触发本组清理，禁止进程名扫描及按采样 PID 杀进程。根先挂起，加入匿名 kill-on-close Job 且核实归属后才能恢复；根退出不代表后代退出。停止是清理触发，不是清理回执。

内存与流量仍有界：JS 待写队列最多 2 MiB，输出只流式转交、不收集正文；两条输出合计 4 MiB 的连接级限额保留，达到上限失败关闭，不暗中重置预算。本片支持持续空闲和限额内多轮，不承诺无限吞吐或无损自动轮换连接。单条宿主输入上限沿用客户端限制。

## 清理及错误

只有监督器实际退出、stdout/stderr 自然 EOF、同一 run 的新回执证明根已退出、Job 完整空组、泵退出、句柄关闭，以及实际输出计数一致，才向上游发 child.close。kill 返回 true、根 exit、回执单独存在或过期回执均不足。强杀、超限、管道错误、租约失效或控制输入畸形不能报告正常清理；上层原有未知清理围栏仍生效。

原生清理预算 1500ms，为上层固定 2 秒预算留传输余量；它不是延长上层预算的理由。调度导致实际超时也必须失败。没有真实 EOF 时允许进程最终退出释放资源，但必须保留失败，不补签。坏配置/启动向量沿用`app_server_invalid_configuration`，传输错误沿用`app_server_io_error`；原生回执只包含固定内部原因，不转发原始异常。错误工厂必须进入集中扫描。

`stdin.end()`先发输入结束帧，控制管道保持最多300ms，使其间`kill()`仍可发送停止帧取消250ms宽限。停止还丢弃尚未写入控制管道的RPC队列，不能在STOP之后排空造成协议错误；已经写出的数据不能承诺撤回。输出EOF字段只在实际线程Join后消费，不能用有编译警告的volatile-by-ref充当同步保证。

## 正常、边界与反例

正常是同一进程空闲超过20秒后继续多个回合，再取得肯定清理；边界是initialize尚未回复即取消，也只能控制本次创建的组。反例是租约失效/非法控制/超限：组可能已空，但管道或句柄证据仍不足，客户端不能返回cleanup_ok。父控制EOF的清理肯定只证明资源释放，不是上层工作成功。

## 验证与未完成

先测精确参数、帧边界、队列背压、陈旧/伪造清理回执、流量限制与无正文状态。再编译自有假宿主，验证超过旧 20 秒的空闲与多轮、在途取消、根退出仍有后代、控制 EOF、停止租约和超限；各场景核对实际进程及输出关闭。测试运行有独立总截止，不能冒充产品固定寿命。

原低层假宿主验证不证明实际Codex、完整工具隔离、真实AI气泡或好友验收。后继正式工厂的固定版本实际Codex合成接合另见下节；两类证据不得互相替代。可信分发安装和输出限额后的受控恢复仍未交付。

## 错误与正确

错误：把20秒测试期限改成一整天，或看到根退出、kill成功就显示连接已安全关闭。正确：续约只维持自有连接，业务期限独立；确认完整Job、EOF及回执后才能关闭，故障保持不确定围栏。挂起创建至加入Job之间若监督器被硬杀的窗口，以及监督器程序自身的可信部署，仍未完成专项验证，不能外推任意崩溃/恶意同账户场景。

## Agent 接合与本地程序包

### 范围与签名

`buildManagedHost({directory}, {compile?})`只在Windows x64显式构建固定仓库原生源码，不下载、安装到系统或启动宿主。命令为`npm run agent:build-host -- <全新绝对目录>`；无参数仅显示说明、零构建。失败保留部分目录，不覆盖重用。`readManagedHostPackage(directory)`在每次spawn前核对程序包，`createManagedClientFactory({packageDirectory,runRoot,env},{spawn?})`提供真实App Server clientFactory；构造与状态读取均无I/O。

### 合同与校验

上层`createManagedClientFactory`先验证调用者`config.cwd`规范化后等于可信cwd，再向严格传输传`{...config,cwd}`。Windows的`C:/...`与`C:\...`等价拼写不得误拒收；传输自身仍精确匹配固定向量，不改成宽松路径接收器。相异目录、参数或权限仍由原检查拒收。回归须从Agent工厂走到受管spawn接缝，不能只测path.resolve。

程序包只含固定`managed-host.cs / managed-host.exe / manifest.json`，清单固定schema/platform/arch及源码、程序、编译器SHA256。使用系统固定.NET Framework编译器、隐藏窗口、无shell、10秒与128KiB输出上限；编译警告作为失败。发布清单最后独占写入，之前的部分结果不是有效包。读取拒绝链接祖先、非普通文件、超限/坏清单、源文件与当前仓库不符、程序摘要不符。摘要是本地内容身份，不是数字签名，也不抵抗同账户恶意改写或检查到启动间的替换。

现有`TOKENGAME_AGENT_CODEX=1`仍是显式开关；未注入可信测试clientFactory时额外要求`TOKENGAME_CODEX_MANAGED_PACKAGE`。缺包不回退不受管spawn；未启用时不读包、不构建。来源策略固定不变，环境中的`TOKENGAME_*`不转给原生宿主；不改变认证、模型、强度及旧queue路径。仅工厂替换传输，driver任务绑定不因包装程序或回执目录变化而另建历史。

回执根为本地Agent状态目录的`managed-runs`，设备/本席共用容器但每次分配随机独占子目录，不能复用已存在目录或接受网页路径；与程序包目录互不包含。容器最多128项，满额拒收不自动删旧记录，离线维护见下节。失败目录和未知清理原件保留。程序包不可用和回执满额分别为app_server_managed_package_unavailable与app_server_managed_capacity，穿过启动前错误白名单；其他spawn错误仍由客户端转为启动失败，driver沿用原host_failed和清理围栏，不能自动创建替代任务。入口缺少可信配置为agent_driver_invalid，不能误称所有路径返回同一码。

### 用例与验证

正常：从正式Agent工厂经过真实driver、来源检查客户端和受管传输，三种任务准备与模型终态走同一路径；临时目录、假JSONL或自编译假宿主不使用用户账号。边界：设备和本席分开目录；重连恢复同任务而不是新建；关闭仍须肯定进程证明。反例：清单/程序/源码被替换、包缺失、目录链接或回执无效，分别在spawn前或close处拒收，没有普通spawn回退。

确定性验证覆盖完整请求向量、环境去除、程序包校验、失败包不可用、源码变化、独占目录、旧任务恢复和未知清理。真实本机合成接合另验构建→正式工厂→driver→客户端→监督器，不运行Codex或付费模型。错误示例是只检查清单存在便启动；正确示例是每次启动前核对实际字节，并保留不具备签名/权限隔离证明的边界。

## 实际 Codex 合成接合

实际安装版的正式接合用`test-support/managed-codex-sandbox.cjs`：只有固定Sandbox身份、精确只读输入及显式`--run <uuid>`才启动。必须使用configuredDriverFactory，不注入替代client/spawn；新建持久游戏任务、独立私测、退出后恢复原任务，三个请求依次核对零工具、固定来源隔离、私测空游戏历史和恢复原历史。每次关闭要求原2秒内完整受管回执，宿主控制器还须确认Sandbox停止和连接管道EOF。首个异常停止余下序列，不重试。

`--inspect-tools <uuid>`仅记录第一请求的工具名称/类型后400拒绝，不回复、不执行工具；诊断通过不能令case_passed为true。失败路径也须导出已存在的完整退出回执，关闭耗时从首次close调用起计，缓存结果耗时不能充当实际退出延迟。错误例是“临时任务没有工具，所以持久游戏任务也安全”；正确例是直接观察正式持久任务，并在专用线程禁用goals后仍逐请求核对。对应测试覆盖历史串入、来源正文可见、缺清理回执、换任务及恢复目标工具开关的反例。当前成功只证明固定合成条件下普通终态与恢复，不证明任意恶意工具执行、牌桌事件或真实模型。

`--refuse-tools <uuid>`沿同一身份门、正式工厂和退出路径，固定三组exec/patch/goal，每组新建独立合成席位的持久任务。第一请求零工具才返回一个固定工具挑战；第二请求必须含同call_id和正确类型的明确unsupported/unknown-tool反馈，再返回普通合成终态。全片最多三次Codex、六次回环假请求，不新增网页或产品开关。每次请求仍检查来源、正文、工具清单；普通执行错误、缺反馈、反馈错席、额外请求、测试文件出现或清理不肯定均停止余下序列。

挑战与拒绝解析复用旧合成协议辅助，不运行旧普通本机探针；新`managed-tool-refusal.cjs`只构造固定数据与判据。测试须捕获“把执行后错误当拒绝”、丢call_id、忽略来源/文件副作用/完整清理的反例。安装版当前三组有明确拒绝和退出证据，不等于覆盖任意工具或操作系统级无副作用；没有完整系统调用审计，`tool_isolation`仍不提升。错误是把六个HTTP200当安全通过，正确是把每组实际挑战、拒绝反馈、最终输出和清理逐项关联。

## 当前程序的已配置插件私测（测试支持）

1. 范围：`managed-codex-sandbox.cjs --installed-plugins <uuid>`只在断网客体运行普通连接和一次独立私测，不启动牌桌、不公开、不接真实模型。
2. 签名：`checkManifest(runId,variant="baseline")`保持旧程序身份，只有`installed_plugins`选择本片固定当前程序SHA；未知variant拒收，无任意摘要或可执行路径入口。
3. 合同：同一配置中三个虚构插件分别true/false/缺省；使用正式configuredDriverFactory和设备任务存储，不注入client/spawn。先connect，再testAiResponse，最多一进程、一回环假请求，返回固定准备文字。输入清单仍最多64项，客体身份、只读映射和禁网预检不变。
4. 校验：请求无牌局历史、零工具、固定来源不可见；合成插件配置摘要从实际文件读取。离线核验分别识别固定日期/时区环境消息与唯一私测输入，完整匹配各自内容；不能把user项数当HTTP请求数，也不能忽略任意环境标签内的额外指令。来源/请求异常立即停止；完整退出回执和原2秒清理、VM/连接管道停止分别检查，不把缓存close时间当原生耗时。
5. 用例：正常为带安装元数据仍能取得一次私测；空请求、第二请求、错程序、插件配置缺失、牌局历史或工具出现、缺退出回执均不能通过。
6. 测试：旧入口身份、默认零副作用及新判据正反例由managed-codex-sandbox测试覆盖；installed-plugin-sandbox五条变异须实际检出。实际连接证据另外绑定程序、配置和产品源码摘要。
7. 错误/正确：错误是用旧版通过或固定回复推断当前用户真实AI可用；正确是分别记录“当前程序＋合成配置”的兼容结果和仍未复验的本机登录环境，旧失败及无重试边界不改。

## 完整 Web 两版档案的客体接合与诊断

1. **范围**：`managed-browser-sandbox.cjs --web-profile <uuid>`是固定断网Sandbox入口，不是产品安装器。当前实际Codex完整Web29项已在合成端点误拒收修复后通过，来源归任务research/web-profile-boundary-20260912.md；此前7项后拒收为research/legacy-reconnect-20260912.md的历史结果。不得从局部HTTP成功或浏览器截图推导完整接合成功，也不得把固定回复当实际模型推理。
2. **签名**：`manual-profile-browser-acceptance.main(outputDirectory, clientScript, {driverFactory?, stateDirectory?, onEvaluate?, onClose?, onAgent?, onProgress?})`复用正常页面、HTTP、存储和后台runner。正式入口只传configuredDriverFactory，不注入替代client/spawn。`observeProfileDriver`原样转交参数、输出及异常；外部工厂模式的内层宿主/模型/费用身份为null，须外层实际证明。
3. **合同**：独立`tokengold.managed-browser.input.v1`清单含精确普通文件及字节哈希，61–4096项、单项最多300MiB、总1GiB；拒路径逃逸、重复、链接或额外文件。旧64项合同不变。只映射已核验程序、精确项目依赖与浏览器发布运行库，不带用户资料。模型请求最多两次，JSON与runner冻结的两版档案/本席上下文深相等、零工具、固定来源不可见、仅己方底牌；关闭四次均须原2秒完整回执。
4. **校验与错误**：`assess`要求外层请求/回执和内层29项、4连接/2评估/2公开/4关闭共同成立；任何缺失均不放行。`phaseRecorder`最多128条固定名称，独占落盘仅sequence/phase/elapsed_ms；身份先校验，再记guest_entered，再读输入。`progressReporter`保留诊断失败并令最终结果失败，但不得让观察器异常阻断已创建资源的收尾。阶段记录不是行为成功回执。
5. **正常/边界/反例**：正常为保存第1版→普通绑定→保存第2版不热换→首版公开→撤销重接→次版公开；边界为保留未保存草稿与390px设置页；反例含错人格/对手底牌/历史串入、假driver冒充原生、超时与缺失回执。跨日包缺标记须保留原件、核实全部输入，不忽略空文件；重建只使用已核验来源，不能猜测缺失原因。
6. **测试**：`test/managed-browser-sandbox.test.cjs`覆盖清单、逐请求隔离、原样转交、宿主身份、原退出期限和诊断异常资源归属；六条变异必须实际检出还原。真实浏览器检查设备批准、磁盘版本采用、双边公开、隐私和撤销；实际Codex另需客体及宿主原件。无bootstrap/最终result时只能保留失败和已观察阶段，启动数unknown，不填0。`requests`只计校验通过且保存的项；旧原件没有request_attempts/request_failure时，拒收与空数组并存不能解释为零实际请求，具体分项仍unknown；新版按已记录字段判断。未生成的request路径不是证据；导出回执自身字节与guest原文件SHA不可混用。
7. **错误与正确**：错误是“VM停止说明Codex按2秒正常退出”或“把75秒调大就证明AI够快”。正确是分别记录测试环境耗时、UI等待、AI期限与原生清理证据；先定位超时再决定测试策略。当前不启用默认driver、不提升tool_isolation，不代表真实模型或好友验收。

补充恢复边界：`thread/start(ephemeral:false)`取得任务ID不自动证明零轮任务已落盘可恢复。聚焦验证应区分`start→close→resume`与`start→turn→close→resume`；现有后者成功不能替前者签字。通用`agent_driver_failed`只证明连接失败，底层原因须另有受限诊断证据，不把上游源码线索当本机RPC结果。禁止通过隐式模型turn、删原任务或自动换任务绕过失败；也不把缓存close的0.014ms当完整原生退出时长。

## 零轮任务恢复诊断

完整Web后继诊断的当前合同见下节“合成模型请求分项诊断”。旧Web没有这些字段，不回填未知分项；既有零轮恢复记录仍保留各自模式和源码身份。

1. **范围**：`empty-thread-diagnostic.cjs --empty-resume <uuid>`只在原固定Sandbox身份与最多64项清单校验后运行；不接默认产品、不发模型请求、不作为空任务恢复实现。
2. **签名**：`rpcObserver()`旁观既有输入帧/输出RPC；`observeSpawn(spawn,observations)`原样转交程序、参数、环境、子进程和write返回/回调。正式诊断通过可信接缝调用实际cp.spawn，必须标记旁观注入，不能称完全无注入。
3. **合同**：一次设备任务创建→零turn关闭→同记录恢复；各准备最多10秒，原2秒退出不变。旁观最多128条方法、1024帧、1MiB行和2MiB输入缓存；仅存关联方法、错误码/类别、正文摘要/长度。rollout路径只在合成根内检查，不导出原文或用户路径。
4. **错误**：观察器解析/限额异常不抛入原生管道，但使诊断失败；残片、未回应RPC、缺原生回执、额外请求或任务改变均不通过。无回执目录保留已有启动错误，不覆盖为ENOENT。
5. **用例**：正常是取得明确恢复成功或关联拒绝；旧缺省模式的直接观察为零轮rollout缺失、resume的-32600拒绝。当前新任务显式legacy并等待命名后，已由`--materialized-resume`取得零轮恢复原ID成功；该入口复用原诊断与身份限制，合同归harness-driver.md。边界为全新目录与两次独占进程；反例为隐式turn、另建任务、无关联错误和缓存close冒充耗时。
6. **验证**：`empty-thread-diagnostic.test.cjs`覆盖分片、转交不变、隐私、路径范围、缺证据和完整工厂路径拼写；七条变异含撤销规范化及核心拒绝判据。实际客体还需输入哈希、两份原生退出、任务不变和VM/管道停止。
7. **错误与正确**：错误是把`diagnostic_observed=true`当恢复成功；正确是区分旧`case_passed=false`与当前有直接同ID恢复依据的通过，不回写旧失败。不得改变旧任务或未知结果围栏，零轮恢复也不证明真实模型、完整浏览器或好友验收。

## 合成模型请求分项诊断

1. **范围**：只诊断合成端点拒收，不改产品请求、时钟或权限。`managed-game-request.cjs`是Web与聚焦诊断的共用检查器；不将任意工具的通用安全证明加入MVP。
2. **签名**：`inspectRequest(body, expected, index, codexHome)`保留原成功摘要；`inspectHttpRequest(raw, meta, expected, index, codexHome)`增加HTTP/JSON分项；`requestFailure(error)`只接受内部产生的固定诊断，任意异常归handler_error。`createRequestHandler({result,expected,codexHome,accepted,fail})`接真实HTTP；仅校验成功调用accepted。
3. **合同**：诊断字段为固定stage、body_bytes、content_encoding枚举、input_items/user_messages/game_inputs/tool_count有限计数和context_matches布尔或null。不得携带原始消息、异常actual/expected或自由文本。Web的request_attempts最多3，超过另置request_attempts_capped；首个request_failure保留，已验证requests与尝试数分开。
4. **错误**：坏外壳、坏JSON、当前输入数、期望数据缺失、版本序号、冻结数据、工具/来源和底牌分别拒收；失败仍停止，后续请求不能转绿。授权模型的`ai_profile.profile_id`不是凭据：存在时须经`copyResolvedAiProfile`完整校验，否则`profile_shape`；仅该合法位置从临时凭据检查副本中省略，实际输入和冻结深相等检查不改。其他位置的档案ID及model_token/session_token/grant_token仍为`credential_keys`，公共牌桌禁泄漏合同不变。保存输出异常记录handler_error而非已成功；完整Web通过另要求request_failure为null、精确两次尝试且未截断。旧原件不使用新增缺省字段补签。
5. **用例**：`managed-codex-sandbox.cjs --inspect-game-request <uuid>`沿原身份与最多64文件限制，普通HTTP牌局/真实runner/正式工厂，只旁观evaluate输入；最多一次请求，检查后无条件400，不落请求正文、不生成模型回复。默认档案只是窄场景，不能代理Web磁盘人格。零请求、多请求、缺清理或仅handler_error不算诊断通过。
6. **验证**：managed-game-request与managed-browser-sandbox测试覆盖纯函数和真实本地HTTP、失败数据去敏、首错、重试、输出失败；新增正式driver序列化合法档案及坏档案/错位置/令牌反例，九条分项变异与原六条Web变异锁定边界。聚焦入口须实际Codex一次、400完成、各层清理；其历史结果归research/request-diagnostics-20260912.md。误拒收修复后当前完整Web29项通过，事实归research/web-profile-boundary-20260912.md；不回填旧缺失分项。
7. **错误/正确**：错误是把模型私有输入当公共投影而拒绝合法档案，或把diagnostic_observed当玩家已见气泡。正确是按接收者分别校验：授权模型只允许指定位置的合法档案标识，牌桌请求/公共视图/存储仍不含它；只有实际双方公开检查通过才报告Web合成闭环。固定假回复仍不是实际模型质量或速度证据。

## 正式 runner 同手合成闭环

1. **范围与触发**：检验实际Codex的driver终态能否经真实权威发布，不改产品入口或权限。仅在已核验的断网Sandbox中执行，不能替代LocalAgent完整授权/激活、后台轮询、浏览器或真实模型验收。
2. **签名**：`managed-codex-sandbox.cjs --table-runner <uuid>`沿既有身份门；`openTableScenario()`返回`{connection, summary, inspect(body), run(driver), close()}`。正式运行须用`configuredDriverFactory`，不注入替代client/spawn；本地单元测试可用fake driver，但必须单列证据。
3. **数据与环境合同**：`startBeta`固定回环随机端口、`TOKENGAME_MODEL_ADAPTER: ""`、远程唤醒关闭；不注入surface、clock或fetch。两合成玩家经普通HTTP建房/加入/确认，绑定A后建立driver，再Ready等待真实权威开手。B公开聊天触发A的真实`createSeatRunner().tick()`；仅一次回环假Responses，模型上下文须深相等于已执行`ai.start`的权威上下文。己方底牌可见、对手底牌为空，已知凭据不入请求。精确打包只允许`run-beta.cjs`中空适配器分支保护的动态导入例外，并实际断言`beta.adapter === null`。
4. **校验与错误**：`requestAllowed(q, index)`拒收额外请求、工具、固定来源可见或上下文/隐私不符；`assertPublication(...)`要求来源、start、public各自关联，同手且在原行动截止前，双方消息和座位气泡数据一致，扑克状态不变。异常不能写`publication_checked=true`。`assess(result)`还要求空闲tick零领取/提交，以及runner、beta和完整宿主回执通过；任一失败不因其他层exit0而放行。
5. **正常、边界、反例**：正常为B消息→A唯一合成公开；边界为下一空闲tick不再自激；反例包括driver失败、缺事件/重复事件、错来源/跨手、单边投影、对手底牌泄漏或关闭不明。所有服务在finally中关闭；beta关闭必须`server.listening === false`且全新TCP连接返回`ECONNREFUSED`，RESET、超时和成功连通均不算。
6. **必需测试**：`test/managed-table-scenario.test.cjs`覆盖上述判据、真实HTTP及真实倒计时和driver失败收尾；`test/managed-codex-sandbox.test.cjs`验证入口身份。六条变异锁定缺事件、跨手、单边投影、对手底牌、beta关闭和重复领取。实际Codex结果还须绑定请求/响应、退出回执、输入源码、Sandbox停止与连接管道EOF；双方完整私有投影仅运行时断言，不能声称已保存完整原始投影。
7. **错误与正确**：错误是“driver返回public_speech就等于玩家看到了气泡”，或将固定假响应的212ms称为真实AI延迟。正确是经`runner.tick() → ai.start → driver.evaluate → ai.resolve`检查真实权威事件与双方投影，再单独标明模型为合成、tick为手动、浏览器未跑。该测试不启用默认driver、不提升`tool_isolation`。

## LocalAgent 后台接合与 Sandbox 预检

1. **范围**：`--agent-runner <uuid>`只在原固定客体身份门后运行；检验正常本席HTTP授权与后台循环，未包含设备级连接/私测、profile_binding完整向导、浏览器或真模型。当前本地合成driver和实际Codex固定合成自动接合分别已有通过证据，不能混算真实模型推理。
2. **签名**：`openAgentScenario({stateDirectory, driverFactory})`返回`{summary, inspect, run, close}`，正式模式传configuredDriverFactory原工厂。LocalAgent使用默认runner/fetch/时钟，测试不得直接调用其tick/start/stop或改批准表。共享牌桌提供prepare/verifyPublication等测试辅助，不新增产品API。
3. **合同**：普通HTTP依次配对、读取本机cookie/CSRF页、批准、grant/challenge、席位激活。先验证未批准及错误CSRF拒收，重复激活保持原seat/runner。权威真实Ready后触发一次公开来源；模型输入、事件与双方投影沿上节判据。只通过普通revoke收尾，观察原runner状态和后续请求。
4. **判据**：`state=stopped`、busy=false、code=null及cleanup_ok=true才算正常停止；stage可以是idle或stopped，不能把最后阶段误作生命周期。撤销后新聊天、超过两个默认250ms间隔仍无模型接口请求；这不是永久无请求证明。Agent和beta分别用新TCP拒收核验。
5. **正常与反例**：正常是授权→后台自动公开→撤销；未批准、坏CSRF、重复激活、driver连接失败及清理不完整要分别核对。删去产品runner.start必须因无法公开而失败，不能从激活200推断自动运行。固定模拟响应耗时不是模型性能。
6. **预检与测试**：`Get-GuestNetworkInterfaces()`只调用`.NET NetworkInterface.GetAllNetworkInterfaces()`；`Assert-GuestNetworkIsolated($Receipt)`先重置network_state_checked=false，写method=dotnet_loopback_only_v1，阶段interfaces→loopback_only→complete，记录network_interface_count。只有非空、全部Loopback才通过；非回环即使Down、空集合、null/未知类型、缺属性、查询异常均拒收且不启动Node。WSB禁网与映射限制仍必需，不自动等待/提权/重试。双PowerShell版本23项和四条变异覆盖上述正常/边界/反例及正式调用顺序；客体实测另绑定实际脚本字节与bootstrap，不能由本机夹具冒称。
7. **错误与正确**：错误是因WSB写着Disable便忽略CIM错误，或只见缺result.json就归因游戏/模型。正确是先查是否到Node；本次独立诊断确认CIM拒绝访问，而.NET有唯一回环接口，之后才一次更换为保守拓扑判据并实测。旧失败包没有分项字段，不能补签其精确成因。新方法不证明CIM修好、路由表已检查、持续监控或任意工具安全；异常仍保留类型/HRESULT和最后阶段。

## 只读启动配置检查

1. 范围：`npm run agent:check`服务于普通本机准备，不自动安装、配置、启动或新增授权；不更换正式工厂和默认关闭规则。
2. 签名：`src/check-agent.cjs`导出`inspectAgentSetup(environment,workingDirectory,runtime?)`和`main(args,options?)`；CLI无参数、`--json`、`--help`及下节显式`--config`。runtime及输出接缝只供本机测试，不接受任意环境覆盖参数。
3. 合同：输出`tokengold.agent.setup-check.v1`，status为`configuration_checks_passed/not_ready`，八项固定id与pass/fail/skipped、固定代码/中文说明、限制声明。退出0只代表配置检查通过，1未就绪，2参数无效。无开关/不支持平台时不读路径文件；支持且显式开启后按现有cwd/configCwd回退，只读目录/可执行文件元数据及程序包；仅构造`configuredDriverFactory`，不调用返回工厂。
4. 校验：Node>=22、Windows x64、已有非链接本地绝对目录、可读非空普通可执行文件；程序包复用`readManagedHostPackage`当前源码/摘要校验，完整工厂复核目录相互包含等约束。缺路径、坏包、无开关独立提示；失败不输出环境值、路径或原异常。不读认证/配置/档案/任务正文，不建状态根，不查端口/锁/容量，不推断登录或模型身份。
5. 案例：正常是假可执行文件及有效合成包只能证明配置检查；默认driver关闭显示未启用而非连接故障；坏包只建议显式新目录重建，不自动修复。CLI显示文本不应被宿主中立扫描误判业务分支。
6. 测试：新agent-setup-check覆盖无副作用、缺项、默认目录、路径/包损坏、工厂重叠拒绝、JSON去敏、真实CLI默认退出；四条变异。架构扫描登记八条精确宿主import，仅两个本机CLI接受静态显示文字；条件/动态表达式/核心文件不豁免，三个反例变异锁定。
7. 错误/正确：错误是因文件存在就显示AI就绪，或启动Codex查询版本来实现“只读检查”。正确是输出配置检查与明确未检项，后续仍由本人显式启动和网页批准。检查通过不解除已有清理围栏、不授予付费测试，也不完成好友验收。

## 显式本机启动文件与首次准备

1. 范围：减少每次终端重填路径的成本；仅本机CLI，不新增Web/API能力、不修改系统或宿主设置。无参数保持旧环境方式，绝不自动搜索文件。准备/检查均不创建driver或调用模型；启动服务之后仍由本人在网页批准连接。
2. 签名：`agent:prepare -- --executable <file> --cwd <dir> [--config-cwd <dir>] --directory <new-dir>`；无参数/`--help`仅说明。`agent:check -- [--json] [--config <file>]`与`agent -- [--config <file>]`共用`parseLaunchArgs/readLaunchEnvironment`。函数级编译接缝仅复用现有builder的可信测试入口。
3. 合同：`agent-launch.json`固定`tokengold.agent.launch.v1`，恰好schema、enable_driver:true、executable、cwd、config_cwd、managed_package六字段。四路径为本地绝对路径、拒控制字符；只覆盖内存中的五个既有启动变量，其他环境不变。不保存Key、模型、线程、授权、档案或牌桌令牌。必须显式`--config`选择，坏文件不回退环境；文件名加入Git忽略。
4. 校验与错误：读取沿用非链接祖先/普通文件/32KiB上限与严格UTF-8；拒额外字段和重复/未知CLI参数。准备先用八项检查的前五项验证路径，再独占新建根及固定host子目录、调用现有编译器/摘要合同，全检查通过才独占写文件并按相同读取路径复核。父目录须存在，旧目录即使空也拒绝；失败保留部分文件、返回1，不覆盖或自动重试。CLI参数错返回2；文件失败不输出原文/路径/原异常。成功只为configuration_prepared，不是AI就绪。
5. 正常/边界/反例：正常为首次准备→新终端显式检查→同文件启动；配置来源可不同于游戏目录，未提供时沿游戏目录。缺参数零写入；旧环境仍可用且不会隐式采用当前目录文件。额外模型字段、坏包、路径链接、已有目标或managed-runs重叠均拒收，不触碰旧任务/锁。
6. 验证：`agent-launch-config.test.cjs`覆盖真实固定编译器CLI及新进程检查；正式main→实际Agent发现/关闭仅把端口改为随机回环，不连接driver。检查同环境未变、无managed-runs、双方设备/席位仍空与待批准；这是启动接合，不是实机Codex。六条变异锁定额外字段、环境写入、坏文件回退、忽略显式文件与既有空目录。测试不得在异步服务运行时拦截全局stdout而吞掉TAP结果，最终须核对预期完整计数。
7. 错误/正确：错误是准备完成即连接模型，或将路径文件当可分享的AI人格。正确是仅保存在本机，明确启动/网页批准/模型请求彼此独立；程序包失效后显式准备新目录，保留旧包和归属。不是自动安装或完整真人验收；默认不选择文件时driver仍关闭。

## 满额处置与离线维护（既有行为）

程序包不可用与128项回执满额使用专门稳定错误，沿客户端、driver、Agent进入页面；只透传白名单错误，不能显示路径、原始异常或宿主文本。清理未知仍优先，不因可解释的初始原因而降级。旧任务绑定不匹配也不得提示反复重试。

`npm run agent:maintain -- inspect`仅只读检查默认Agent状态目录；`archive-confirmed`是本机明确操作，不由网页、状态查询或启动自动执行。维护不运行模型、宿主或网络。测试可用可信函数参数指定独占临时目录，CLI不接受任意文件清单或递归删除。

归档先取得既有DeviceState独占锁；Agent运行、残留未知锁、未知任务创建/清理或状态损坏均拒绝。扫描固定managed-runs直接子项，最多1024项，超过拒收；只选择名称合法、非链接的目录，目录中恰好一份完整且passed的managed-receipt.json，复用原退出判据。未知/坏/空/有额外文件的目录保留，不进入归档。回执只证明记录中的过去退出，不宣称查询当前PID或抵抗同账户恶意伪造。

归档位于同一状态目录的managed-archive下、随机独占批次；先保存待移动项与摘要，再逐项重查身份、实际字节、锁和源/目标范围后rename。无递归删除、不覆盖、不改变task记录或来源批准。失败保留部分批次和未移动项，明确partial_unknown，不自动重试、回滚或补签。这个离线回执维护不解除cleanup_unconfirmed，也不解决4MiB输出故障本身；后者若无肯定清理仍须调查，不能通过归档获取重新启动权限。

验证必须包含Agent占锁拒绝、坏/未知回执保留、文件/目录替换、部分移动失败、满128项经归档释放容量且任务记录未变；普通UI只验证诊断文案与无自动重试，不把回执归档称为真实AI恢复。

## 多人牌桌的搭档上下文与用量（2026-12-12）

- `hand.seats[].table_seat` 使用开局名单的实际席号。玩家 1、3、4 参局且第 2 席空缺时，庄位、行动者、发言者、比牌人与出局者都要指向原座位。最近的公开动作也按这些号码记录。
- 旧快照没有席号时，按座位标识与房间名单还原旧动作次序。新编号不完整、重复、越界或与身份不符时停止生成桌面提示。不得用昵称匹配或把对手底牌送给本席。仅在旧快照没有房间名单时沿用旧次序。
- 经核验的本席快捷问题在各发言模式下优先于随后合并的跟注等动作。按手和会话限制共同生效。切换模式、原席恢复均不能重复扣减同一问题。权威快照表明离线、旁观、已暂离或身份不符时跳过。只预约下一手暂离时当前手仍可用。已经发出的请求可能消耗额度。
- 桌面使用白名单事件和固定提问意图，兼顾私人会话与公开牌桌边界。单测 `table-orchestrator`、`seat-budget`、`companion-questions` 和独立副本变异组 `questions`、`group-play` 核对座位与用量。浏览器模拟助手检查接入、请求与公开，真实会话的响应、延时和点击体验需分开验证。
