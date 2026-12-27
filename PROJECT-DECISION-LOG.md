# TokenGame 项目决策记录

## DEC-20261202-001　指定 Codex 聊天作为游戏模型来源

metadata:
  date: 2026-12-02
  source: user_direct
  scope: route
  status: user_confirmed
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md, docs/LOCAL-AGENT.md]

玩家在设置私测中看到本机默认模型，希望沿用当前 Codex 聊天选定的模型和推理强度。用户确认增加会话链接入口，也同意在试玩中仅更新 A 助手。

从哪个 Codex 聊天生成链接，设备和席位助手就从那个聊天读取模型配置。每次私测或牌桌发言前重新读取，进行中的回复使用启动时的设置。工作聊天和游戏各自保存历史。直接从普通网页进入时沿用本机默认配置，设置页显示实际来源。

## DEC-20261015-001：先接 Claude Code，保留真人验收边界

metadata:
  date: 2026-10-15
  source: user_direct
  scope: route
  status: user_confirmed
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md]

question: Claude 先接哪种使用方式？建议接 Claude Code 运行时：游戏仍在 Web，AI 使用独立 Claude 游戏会话；这不等于控制 Claude Desktop 的普通聊天框。
why_it_matters: 用户希望先在一台电脑操作两个不同宿主联调；Desktop 普通聊天、Cowork 和 Code 的可调用接口不同，不能只凭品牌名称认定兼容。
recommended_answer: 先接 Claude Code 运行时，复用现有牌桌、权威上下文及 AI 调度，再处理同机两席的 Agent 隔离。
user_answer: “接受 Claude Code 运行时（推荐）”。
decision: 先推进 Claude Code 接入，不同时适配 DeepSeek Harness、ZCode 或 Claude Desktop 普通聊天。保持外接 Web、AI 仅沉默或公开发言、工作与游戏上下文隔离、不要求用户另填 API Key。单人跨宿主联调是中间技术验证，不替代双设备双真人验收。本次选择不重新开启真实模型费用窗口，不授权修改认证或全局宿主配置、安装软件、提交或推送。
follow_up: 首片完成默认不启用的协议与驱动候选，使用合成传输验证；真实登录、原生生命周期、同机两席及产品入口分别补证。未验证的 Claude Desktop/Cowork 门禁仍保持原状态。
resulting_changes:
  - doc: .trellis/tasks/09-05-platform-navigation-ai-studio/info.md
    change: 当前恢复点转为 Claude Code 候选接入；保留 UI 成果与真人验收缺口。

## DEC-20260913-001：授权好友候选两笔提交及公开推送

metadata:
  date: 2026-09-13
  source: release_gate
  scope: release
  status: user_confirmed
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否按提交清单纳入312个既有变更，包含已告知的历史本机路径，执行两笔commit并push到公开仓库lhh1301506137/tokengame的main？
why_it_matters: 好友需要取得相同版本；公开仓库不只对合作开发者可见，开发记录中的本机路径也会公开。
recommended_answer: 按197个产品/测试/指南文件与115个开发记录分两笔保存，保留当前指南引用的证据；本机配置、认证、席位凭据、私有状态和运行原件不纳入。
user_answer: 用户针对上述完整提案回复“授权”。
decision: 本次授权明确覆盖清单内既有改动的纳入、已告知的历史路径公开、两笔本地提交和向指定公开main的普通推送；不授予未来自动提交推送、不强推或改历史、不部署服务、不重开测试或真实模型窗口、不签署好友/MVP验收、不archive/journal。授权与恢复说明的必要更新只落在本清单已有文件中。
follow_up: 执行前复查HEAD、远端main、暂存区、全部312项及436个候选来源；提交后核对两笔精确路径、干净工作树与远端SHA。执行回执保存在仓库外tokengold-commit-scope-20260913目录，未回写旧库存和测试结果。授权本身不是提交、推送或验收已成功的证据。

## DEC-20260912-008：恢复两项公网收尾问题的定向修补

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅解除007同类清理复验失败后的修补停止；不改旧失败或005已结束模型窗口
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否批准恢复页面旧绑定与设备响应读取两项的定向修补，继续沿用零模型、最多5分钟的测试边界？
user_answer: 用户回答“授权”。
decision: 恢复上述两项同范围修补及有界复验。先做最小本地反例与必要相邻检查，再按007的合成牌桌/假driver/独立浏览器条件做公网复验；每次最多5分钟，结束关闭，同根因有界修补复验仍失败则停止。保留全部旧原件和未知结论，不改产品成功标准、扑克时钟、用户配置或默认driver，不调用真实Codex/模型、不发布用户数据、不扩建宿主安全矩阵、不提交推送或签署好友验收。
follow_up: Primary分别验证页面刷新应用与设备响应采集，不把按钮恢复、HTTP200、页面文案或最终资源关闭互相替代；内部普通测试不逐项请批。结果唯一归当前任务恢复点，旧预算不变。
execution_result: 2026-09-13已完成两项产品修补、一次测试断言顺序修补和唯一公网复验；当前138项/20个不同变异、23项浏览器连接/5项清理全部通过，约55秒结束，模型费用0。事实归当前任务research/public-agent-cleanup-fix-20260913.md。保留007失败和首次变异INVALID，未改模型窗口/默认driver或配置，不提交推送、不代签好友验收；不追加同形公网测试。

## DEC-20260912-007：恢复好友联调准备阶段的公网合成复验

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 部分替代006的公网操作已停止状态；保留全部旧失败，不重开005真实模型窗口
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否授权在本次好友联调准备阶段继续HTTPS合成测试：仅公开测试牌桌、使用假AI，不公开本机Agent或用户资料，不调用真实模型；每次最多5分钟，结束即关闭，同类失败复验仍失败就停止？
user_answer: 用户明确回答“授权”。
decision: 上述阶段授权生效。沿用现有便携隧道客户端和独立测试浏览器，公网仅转发本次合成牌桌；本机Agent继续只监听回环，禁止真实Codex、模型、私测或真实用户数据。每次公网暴露最多300000毫秒，结束关闭本次隧道、浏览器和服务；已知问题允许一次有界修补复验，同类失败复验仍失败则停止。无需逐个普通页面步骤或离线检查重新申请；授权不覆盖系统代理、证书、防火墙、用户配置变更、付费调用、部署发布、提交推送或真人验收。
follow_up: Primary先复用已验证的清理脚本，取得普通网页撤销、断开和设备关闭的直接证据；当前旧公网部分通过仍是历史事实，不能由新授权改为成功。结果归任务当前恢复点与本次研究记录，预算继续唯一归STATUS.md。

execution_result: 已执行一轮，23项接入通过，两项收尾仍失败，分项已明确；不到82秒结束，普通浏览器与所有本次服务关闭，没有强制杀浏览器。按同类失败复验仍失败的约定停止后续修补与公网重跑，只完成源代码/原件核对和事实收尾。详见research/public-agent-recheck-20260912.md；无产品源码修改、真实模型费用或提交推送，旧失败不改绿。

## DEC-20260912-006：临时公网 HTTPS 与浏览器本机 Agent 预检

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅补充本次临时公网预检；不重开005真实模型窗口
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否授权临时运行HTTPS隧道（必要时下载客户端），仅公开合成测试牌桌、使用假AI，测试后关闭？
user_answer: 用户回答“授权”。
decision: 允许为本次浏览器预检下载官方便携隧道客户端、临时公开仅含合成数据的测试牌桌，验证公网HTTPS页面到本机Agent的正常连接。Agent只监听本机回环，不公开Agent、仓库、用户配置或真实凭据；driver只能为假，不启动真实Codex或调用模型，不重开已结束费用窗口。可以在独立测试浏览器中自动设置本站本地网络权限，但必须区别于用户看到并点击原生权限提示。结束后关闭本次隧道、浏览器和测试服务；不修改防火墙、系统证书、用户宿主配置，不部署发布、提交或推送。
follow_up: Primary分别记录隧道、浏览器权限、普通Agent授权/本席连接的直接证据；失败保留并有界处理，不以本机TLS旧证据替代公网浏览器，不将本次预检算成双好友验收。

execution_result: 本阶段四次短期隧道已结束。最后一次公网Public/TLS、明确LNA拒绝及允许后普通设备/本席接入23项通过，但两项浏览器自动收尾未通过；精准强制关闭本次浏览器后脚本退出1，服务与端口已关闭，不追加第五次。代理/DNS方法差异、脚本无界等待及产品分项unknown分别记录于research/public-agent-https-preflight-20260912.md；不把恢复清理或零模型的部分通过当完整预检/好友验收。未改系统代理、证书、宿主配置或产品代码；真实Codex、模型及费用0，未提交推送。

## DEC-20260912-005：本机双席网页与真实 AI 牌局联调阶段

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 新增本机双席联调范围，不改004已成功结束或旧费用预约，不提高项目现金上限
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否授权仅本机双席测试房，先一席真实AI，允许合成聊天与测试出牌；沿用现有Codex套餐，最多10次模型评估、零新增现金支出，已知问题有界修补复验，成功即停？
why_it_matters: 固定私测已通过，下一项有效证据是普通网页接入、后台runner、真实模型和双方同手公开气泡的完整路径；004不覆盖牌桌发言。
recommended_answer: 以一个完整联调阶段授权，不逐页面/内部步骤请批；不把它当双好友或公开服务验收。
user_answer: 在范围再次明确后，用户回答“授权”；此前“继续”未触发任何模型或牌桌操作。
decision: 允许在用户本机自建双席测试房，用合成身份/聊天及测试筹码走正常网页出牌，先接一席当前真实Codex助手并向该测试房两席展示AI回复。阶段最多10次真实模型评估尝试，使用现有套餐，新增现金支出上限0；不购点数、不兑换额度、不换APIkey/provider/模型/强度或工作配置。允许已知问题的有界可逆修补复验，首次同手公开与双方显示成功后收尾停止；未知请求结果、清理或费用边界不明仍停。不得公开监听/隧道、对外开放、代真实好友操作、提交或推送；不关闭F4/MVP或替代真人验收。
follow_up: Primary复用已有正式工厂、LocalAgent、浏览器与权威链，记录调用前的保守计数，关闭不必要的AI触发；最多10次是上限而非必须消费。新阶段预算唯一归STATUS.md，旧6美元合计未知预约保持，新阶段不增加现金预约。

execution_result: 已通过普通网页建房/入座、本人批准、档案保存及本席接入，默认后台runner的一次真实评估形成双方同手可见气泡，约5.435秒；没有追加私测、下载或代下注。首次成功后关闭AI/撤销并清理自有服务，阶段已结束，剩余次数不继续消费。UX-LIVE-001文案歧义、真实/合成身份与费用边界见research/live-web-same-hand-20260912.md；不替代双好友或MVP验收。

## DEC-20260912-004：本机连接与私测修复阶段授权

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅替换DEC-20260912-003的单次无重试限制；沿用未消费1美元，不提高项目6美元累计上限，不改旧失败或未知结算
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否授权进入本机连接与私测修复阶段，沿用剩余1美元总上限，允许已知问题的有界修补复验，成功即停；费用或清理不明仍停，不改工作配置、不向牌桌发言？
why_it_matters: 当前安装版在合成插件配置下已通过正式连接与私测，下一项有价值证据是实际登录环境；未消费预算本身不覆盖原单次操作的重试，因此需明确阶段性替代。
recommended_answer: 批准上述阶段范围，复用已有程序、配置与证据，不逐内部步骤重新请批，不重复同形合成矩阵。
user_answer: “批准”，直接回答上述完整提案。
decision: 授权在H:/tokengold/tokengame的本机专用游戏连接/私测修复阶段推进，直至成功、用户撤回或命中停止边界。阶段总费用仍最多1美元、单个操作最多1美元、项目累计最多6美元；旧5美元结算unknown的预约保持。允许明确原因的可逆修补和有界复验，不重复未知模型结果、未确认的任务创建或清理失败；不改变现有归属检查，不删除旧记录或换目录绕过不确定状态。沿用用户实际配置，不改宿主/provider/模型/强度/认证、工作任务或系统配置；不发布牌桌发言、不下注、不启动公开服务、不提交推送。授权不等于调用已发生、费用已可控或MVP通过。
follow_up: Primary先检查当前配置/套餐与保守费用上界，以及旧失败的确切创建边界；预算唯一归STATUS.md。普通离线与合成授权保持，阶段中有解释且范围内的技术修补无需逐次请批，未知外部效果、费用上界或清理仍停止。

execution_result: 本阶段已完成一次只读宿主源检查与一次正式连接/真实私测，约5秒取得固定回复，进程清理肯定；按成功即停结束，没有重试模型或公开发言。旧creating及失败保留，前置创建判断和全部证据归research/native-private-success-20260912.md；预算唯一归STATUS.md，不表示账单已结算或好友MVP已通过。

## DEC-20260912-003：新增一美元的一次本机真实 AI 私测授权

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅增加本次私测窗口，不重开旧五美元窗口，不改历史结算未知
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否在本机专用游戏任务中做一次真实AI私测，新增预算上限1美元，不重试、不公开发言、不改宿主配置，无法确认费用上界时不调用？
why_it_matters: 真实机器启动文件已准备，但当前程序字节与旧合成验证不同；私测可验证实际接入，不等于牌桌实时性或双好友验收。旧付费调用结算仍unknown，不能把它当零支出或重新使用旧额度。
recommended_answer: 按上述范围授权一次私测；先核对当前来源及保守费用上界，再决定能否实际调用。
user_answer: “授权”，直接回答上述完整提案。
decision: 允许本次在本机新建专用游戏任务进行最多一次真实模型私测；新增上限1美元，项目累计上限由5提高到6美元，旧窗口保守保留5美元预约。当前窗口调用前必须建立不超过1美元的保守上界；未知或失败请求均不得自动重试，未结算预约不释放。不改变当前宿主/provider/模型/推理强度/认证配置，不向牌桌发布或执行牌桌命令，不接管既有开发任务，不部署、提交或推送。此授权不表示费用已可控、模型已调用或产品已验收。
follow_up: 预算唯一状态归STATUS.md的paid_call_authorization；Primary先最小读取净化配置及既有计价/限制证据。若缺实际中转计价或可执行的请求上界，只暂停付费调用并询问缺失信息，不重复索要本授权、不扩大安全测试矩阵。普通零费用阶段授权保持。

execution_result: 本次正式本机连接已尝试1次，来源策略拒收；未进入私测或模型回合，费用0、清理肯定，不重试。具体事实及静态插件疑点归research/local-private-attempt-20260912.md；本段不重写批准内容，不代表真实AI成功或重新允许一次连接。

## DEC-20260912-002：按可信好友 MVP 收敛验证重点并恢复连接修补

metadata:
  date: 2026-09-12
  source: user_feedback
  scope: risk
  status: user_confirmed
  supersedes: 仅解除thread-read-failure-20260912的同根因修补停止；历史失败与未验证状态不改
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md, .trellis/spec/frontend/harness-driver.md]

question: 原生宿主安全与进程收尾是否偏重，应否按可信好友MVP收敛，并继续解决真实连接问题？
why_it_matters: 用户在独立游戏目录使用已有Codex，不等于操作系统级隔离；但当前也没有承诺让任意社区插件安全执行。继续扩建通用沙箱证明不能代替连接、发言和停止的产品证据。
recommended_answer: 保留独立游戏任务、席位/凭据/底牌隔离、关闭后零新调用及迟到拒收、清理未知如实表达；复用已有监督器与合成证据，后置任意工具/插件的完整隔离证明。先修零模型轮次任务的断开重连，再验证完整网页链。
user_answer: 在上述建议后，用户明确回答“可以，继续推进开发”。
decision: 接受该工程重点调整，并授权恢复同范围连接生命周期修补与断网零费用合成复验。属于已确认好友范围内的实施调整，不改变L0-L2目标、受保护隐私/关闭规则或好友验收标准，不重开架构确认。Sandbox仍只是开发测试设施；现有监督器、2秒内部清理判据和未知结果围栏先保持，不把任意恶意工具的完整证明新增为好友测试前置。默认driver关闭、tool_isolation仍not_verified，已有用户配置、旧任务、失败原件和锁保留；不隐式模型预热、不自动替换旧任务，不恢复已消费且结算unknown的5美元窗口。
follow_up: Primary先核对与安装版相关的受支持历史模式/持久化路径，实施最小修补，直接验证零turn关闭后恢复原ID；通过后沿同一路径接回完整Web合成闭环。普通相邻测试不逐项请批，新未知副作用/清理失败仍停下判断。不commit/push、部署或签署真人验收。

## DEC-20260912-001：批准恢复空任务生命周期修补与零费用复验

metadata:
  date: 2026-09-12
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅解除thread-materialization-failure-20260912记录的同根因修补停止；不更改历史失败
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否明确批准继续修补空任务生命周期问题，并进行断网、零费用复验，保留旧会话和用户配置？
why_it_matters: 命名ACK未能使当前安装版零轮任务可恢复；前次同根因修补复验失败后已停止，仅完成安全只读调查。普通“继续”未被计为恢复授权。
recommended_answer: 批准同范围下一轮生命周期修补与断网零费用复验，先核对实际宿主版本和持久化能力，再由Primary选择修法。
user_answer: “批准”。
decision: 授权上述下一轮修补与复验；覆盖设备和席位共用生命周期的必要检查，不要求内部普通测试逐项批准。旧失败、锁、用户配置及会话保留，不隐式调用真实模型、不自动替换旧任务，不改变L0-L2、验收标准、默认driver或已消费的付费窗口；新的不可解释失败/清理未知仍按既有停止规则处理。
follow_up: 先在自有合成输入和受管隔离条件下建立当前宿主版本/能力证据，实施最小可靠修补并核对零turn恢复原ID及肯定清理。结果归活动任务当前恢复点；不commit/push、部署或最终验收，不把本批准当作修复成功证据。

## DEC-20260910-001：批准统一修复本席连接的共享忙碌状态

metadata:
  date: 2026-09-10
  source: risk_gate
  scope: ux
  status: user_confirmed
  supersedes: 仅解除manual-profile-entry-20260910记录的同根因修补停止；历史失败不改
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否批准统一修复共享忙碌状态的全部收尾分支，并复验完整流程？
why_it_matters: 接入终态修补未覆盖撤销支路；两者同根因，前次复验再次暴露设备控件禁用，因此曾停止进一步修补。需要明确恢复该修补，而不是把普通“继续”冒充新增批准。
recommended_answer: 批准一次覆盖接入、显式恢复、撤销及共享控件的统一修补和完整档案版本链复验。
user_answer: “批准”。
decision: 上述同范围修补和合成复验已获明确授权；保留原失败，仍按已有风险/停止边界执行，不改L0-L2、扑克时钟、用户配置、默认driver或已消费的付费窗口。
follow_up: 修补共享状态全部写入点和依赖控件；用真实页面、HTTP、存储、后台runner及假driver复验保存/采用/撤销重连。不开真实模型、不commit/push，不要求对内部普通测试逐次批准。实际结果归活动任务当前恢复点和本次研究记录。

## DEC-20260908-007：批准启用 Windows Sandbox，隔离合成测试环境

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅补充DEC-20260908-005/006排除的Windows Sandbox及必需依赖启用权限；不改历史失败、锁、模型费用或产品验收边界
  affected_docs: [STATUS.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否允许启用Windows Sandbox及必需依赖，仅用于本项目零费用隔离测试，不自动重启、不改Codex配置、不接真实账号？
why_it_matters: 前片本机合成来源对照仍扫描到真实用户技能；已审配置没有提供读取前隔离的充分依据。独立Windows环境用于继续合成验证，不改变玩家的安装要求或产品路线。
recommended_answer: 同意检查并启用Windows Sandbox及必需依赖，重启由用户手动执行。后继仅用精确合成输入与独立结果目录，不映射真实资料、认证或完整工程。
user_answer: “同意”，直接回应上述明确的系统组件启用问题；此前普通“继续”未计为该授权。
decision: 用户授权已生效。允许检查并启用Containers-DisposableClientVM及其必需依赖，用于本项目现有零费用工具隔离阶段；不改BIOS、不自动重启、不改Codex配置、不接真实账号或付费模型。没有授权删除旧失败锁、重放原本机运行器、开启默认driver、commit/push或最终验收。隔离环境核验就绪后承接原阶段，不另设每次探针审批。
follow_up: 用户重启后环境自检及首轮来源失败均保留原件。2026-09-09有据的逐来源修补复验已通过，仅覆盖固定合成来源，不代表产品工具隔离。当前结果与后继责任唯一归任务info.md及research/per-source-isolation-20260909.md；本片客体已停止，旧锁及默认driver关闭保持。无需重新安装或逐项请批；此处仅刷新执行指针，不改变原授权、历史失败、付费窗口或最终验收边界。

```powershell
Enable-WindowsOptionalFeature -Online -FeatureName Containers-DisposableClientVM -All -NoRestart
```

initial_preflight_result: 两次只读检查均显示当前进程未提升、Windows Professional、版本10.0.26200、固件虚拟化开启、现有hypervisor可见、标准位置无Sandbox启动器；内存约32GiB、8个CPU核心。SLAT及VMMonitor的CIM字段为false，不能据此承诺全部启动条件满足；组件具体状态当时unknown。本机Dism命令确认具备Online/FeatureName/All/NoRestart参数。第二次检查原件及实际字节语言检查保存在C:/Users/13015/AppData/Local/Temp/tokengold-sandbox-enable-qa-20260908/，不是已提交产物。当时阻塞是操作系统权限/待用户执行，不是缺少用户授权或Dual再次要求批准。真实宿主/模型调用0，旧锁与默认driver保持。

execution_result: 2026-09-08用户先报告Enable-WindowsOptionalFeature没有注册类；只读日志定位为商店版PowerShell调用DISM宿主对象创建失败0x80040154，未确认其更深原因。随后原生DISM只读查询成功并显示已禁用；用户再执行同范围/Enable-Feature /FeatureName:Containers-DisposableClientVM /All /NoRestart，20:39:36日志确认CBS已安装、Reboot required=yes、Restart suppressed。本轮WMI查询InstallState=1，CBS RebootPending存在，标准位置仍无Sandbox启动器，故仅确认启用成功且等待手动重启，不声称沙盒可运行。启用是用户执行，AI没有代启用、重启、修复系统、启动沙盒或调用模型；无产品测试、commit/push。精确日志行、查询原件与新文档回执为上述QA目录post-enable.json、post-enable-language.json及post-enable-audit.json；原PowerShell失败与旧实机锁不改。

## DEC-20260908-006：保留旧清理未知结果，是否用新监督器恢复实机阶段

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: 仅解除DEC-20260908-005对后继受管实机测试的paused_cleanup_unknown；旧运行失败与旧锁不变
  affected_docs: [STATUS.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否在保留旧失败与阶段锁的前提下，改用已有合成验证的新监督器恢复原零费用实机隔离阶段？
why_it_matters: 旧直连运行没有取得整组/管道清理证明；新方式在运行前控制自有Job，并在根退出之外核验空组、真实EOF与句柄清理。具体旧管道持有者仍unknown，不能凭新合成结果自动解除明确的停止条件，也不能将用户确认当成旧失败通过。
recommended_answer: 同意采用新监督方式恢复原阶段；只用本机独立合成配置、假认证和回环模拟服务，先正常文本对照，清理证据齐全后继续同阶段工具拒绝验证。清理不明或隔离失守立即停止。
user_answer: “批准恢复”。对应上一轮明确范围：采用新监督器恢复零费用实机隔离测试，保留旧失败记录和锁，不调用付费模型、不改全局配置。
decision: 已明确授权恢复原阶段的后继受管实机动作，先文本对照，得到整组与管道清理证明后继续工具拒绝用例；清理不明或隔离失守即停止。本条不是新的一次性次数限制，也不补充付费额度；旧回执不能因此改成通过。
follow_up: 确认后构建使用新传输的受控运行器，保持握手5秒、任务5秒、模拟回合10秒、清理2秒；保留旧目录、旧锁和失败原件，后继运行自建有据可核的互斥/未知结果围栏。不改真实账号/全局配置，不公开消息、不开启默认driver、不commit/push。技术接合与当前65/65、18条变异、八次自有监督运行证据归任务research/windows-isolation-resume-preflight-20260908.md。若不同意，保持暂停，不重复申请同样的普通测试授权或扩充同类假夹具。
execution_result: 恢复后五次实机均有期限内清理证明，正常文本及四种固定工具调用明确拒绝。patch原退出1为测试文案判定器漏项，完成一次已授权修补/复验及原件离线重判；不是未知清理复发，不追加实机重跑或新授权。旧失败/旧锁保留，只释放已核验的本轮临时锁且留备份。最终72/72与7条变异，实际模型/费用0；具体身份、成本、首次失败及范围归任务research/windows-supervised-isolation-20260908.md。阶段授权仍有效，后继合成扩展来源检查不逐项申请。

source_follow_up: 同授权内后继来源对照只运行一次，约129ms清理确认，但真实用户技能根进入本地假请求。原失败/新锁保留，受限组未运行；按范围失败暂停后继实机，不以修好延迟目录判定重开。阶段授权非耗尽或撤销，安全只读研究/离线开发仍可继续；不自行改删用户技能、全局配置或创建系统用户。76/76及8条变异只证明离线检测与相邻回归，来源读取前隔离未解决；真实模型/费用0。具体事实归任务research/windows-sources-isolation-20260908.md。本项是观测记录，不是新用户决定或新的单次限制。

## DEC-20260908-005：工具隔离阶段授权替代已耗尽的单次限制

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: DEC-20260908-001至004中同范围实机测试的单次/次数限制（仅向后替代，历史结果不改）
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否把同项目、零费用、合成环境的实际Codex工具隔离验证及必要修补复验，改为阶段授权，替代已用尽的单次限制？
why_it_matters: 单次窗口已耗尽，而本地模拟回归不能回答真实宿主是否拒绝工具执行；阶段范围使内部测试步骤不再逐项申请，同时保留真实风险边界。
recommended_answer: 批准阶段性隔离测试，只用假认证和回环模拟模型，不调用付费模型、不改全局配置；清理不明即停止。
user_answer: “批准阶段性隔离测试，替代已用尽的单次限制”。此前单独“继续”未被计为此授权，未据此启动宿主。
decision: 用户明确同意上述范围，测试资源授权按下项生效；不重写旧失败或次数、不复用旧一次性脚本来伪造补签。风险仍medium/default_medium，manual_closeout不变。
test_resource_authorization:
  status: active
  user_source: 本条user_answer
  project_environment: H:/tokengold/tokengame；本机独立合成配置、假认证、回环模拟模型端点
  covered_actions: 验证已安装Codex的工具拒绝、迟到活动与清理；同阶段必要的本地实现、检查和复验；创建与复用命名可丢弃夹具及自有进程
  exclusions: 真实账号或付费模型、真实工作或他人数据、全局配置、公开消息或可外部访问的服务、默认driver开启、旧保留目录改删、commit/push及最终验收
  expiry: 工具隔离验证阶段结束或用户撤回；隔离失守、清理不明、实质方案变化时先停止相关实机动作并报告
follow_up: 单次准备/响应/清理硬时限保持，当前沿用握手5秒、任务5秒、模拟回合10秒、清理2秒；内部用例与顺序由Primary选择，不另造逐探针审批。协议未知结果不盲目重发；仅控制本次自有进程，不扫描终止其他任务。模型费用0，本条不重开DEC-20260906-001付费窗口。阶段中每个实际结果需绑定代码、脚本和二进制身份，工具目录/执行拒绝/清理/真实AI分别记录。
execution_state: paused_cleanup_unknown；首个正常文本对照收到结构化文字，但2秒内未确认输出管道关闭，整次exit1。已停止攻击用例，阶段锁保留；后查无本次PID及直接子进程不改原回执。授权非耗尽/撤销，清理未知停止条件生效。事实与当前恢复责任归任务research/isolation-stage-20260908.md。

## DEC-20260908-004：已授权的回合后退出取证与有界修复批次

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否允许对回合后关闭超时做一个最多两次宿主运行的合成诊断批次？
why_it_matters: DEC003只握手已通过，但旧DEC002带回合的清理失败仍unknown。继续重复握手或普通单测不能提供缺失的实机时序；现有长期授权不重置明确停止的失败窗口。
recommended_answer: 批准一批最多两次：第一次使用已安装Codex、新建虚构配置及本地假模型端点，最多一个自有进程、一个临时任务、一个合成回合，记录进程/标准I/O/关停调用；只有观察到明确可修复原因时，才在同路线本地修复及离线验证后执行第二次修复复测。每次握手最多5秒、任务请求最多5秒、合成回合最多10秒、原清理2秒；不自动重试协议请求。首轮未复现或原因不明即停止本批，不消费第二次碰运气；复测失败即停。
user_answer: “我已经更新了dual，授权你继续”。
decision: user_confirmed；结合当前明确的待批范围，执行上述最多两次的合成退出取证/修复批次，不再询问其内部步骤。旧DEC001/002/003次数和失败事实不改、不续真实费用。更新后的authority-and-triggers允许在后果受控时继续查明未知原因，risk-and-approval区分内部策略与真实授权限制；本次已展示的有限批次仍按原上限消费，规则更新本身不是无限授权。长期普通开发仍按DEC002覆盖，不将每个测试阶段改写为用户限制。
follow_up: 本批只使用虚构账号与回环假端点，零真实模型费用，不读取真实账号材料、不改用户/全局配置、不干扰其他任务；仅清理核验过的本批自有资源，工具拒绝时保留、不绕行，旧保留目录不动。每次独占预留次数并绑定实际二进制/代码/脚本哈希，保留失败原文及分项清理回执。首轮若正常关闭，也只报告本次场景通过，不追认历史根因或自动追加隔离测试。长期普通开发授权继续有效；真实费用、默认driver、公开服务、最终验收及commit/push边界不变。提案实际文档字节检查回执归外部原证据目录post-turn-proposal-language.json及post-turn-proposal-language-consumption.json。
execution_result: 已消费2/2。首次合成回合复现直接进程退出、输出管道未在2秒内关闭，原exit1不改；依据EOF处理与立即kill顺序的证据修复空闲客户端，离线反例和回归通过后复测，1149.273ms肯定close、exit0。清理总上限未延长；真实模型调用/费用0，默认driver关闭。最终相关94/94、Node24全库2087/2087、5条定向变异全部KILLED；具体辅助进程句柄归属unknown，不外推完整工具隔离或MVP。两次服务关闭、只读未见本次PID；新合成目录因此前同类工具拒绝而主动保留，本批未发起删除。证据归任务research/host-eof-cleanup-20260908.md及同名.json；收尾实际字节回执归post-turn-closeout-language.json及post-turn-closeout-language-consumption.json。无commit/push，长期同路线普通开发授权不变。

## DEC-20260908-003：批准一次零任务、零模型宿主启停诊断

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md]

question: 是否允许一次只做握手的Codex启停诊断，以记录进程退出及标准I/O关闭时序？
why_it_matters: 旧单次捕获清理未确认且缺事件时序；纯Node实验没有复现管道假设。已有长期开发授权不重置该失败窗口，新增观测器单测不提供真实宿主根因。
recommended_answer: 只使用本机既有Codex二进制，在新建合成配置/虚构凭据环境内，最多一个自有app-server进程；只发送initialize与initialized，握手5秒、原清理2秒。零thread/start、resume、turn/start及其他任务/模型请求，零真实账号、模型费用、桌面任务干扰或用户配置修改。记录净化生命周期并清理自有进程，失败不重试；目录清理若被工具拒绝则保留，不绕行。
user_answer: “批准”（针对本条只握手的单次启停诊断）。
decision: user_confirmed；允许按上述范围执行一次，只握手、不创建或恢复任务、不发模型回合，握手5秒、原清理2秒，失败不重试。旧DEC-20260908-002单次捕获不重置，长期普通开发/本地测试授权仍有效；真实费用授权不续额。
follow_up: 已绑定同版本二进制、当前客户端/观测器和单次脚本哈希并消费一次，零任务启停通过；结果归任务research/codex-startup-shutdown-20260908.json及同名.md。进程/管道关闭确认与目录删除分项：后者被工具策略拒绝，保留且不绕行。旧回合清理根因仍unknown；本次不放行真实模型、工具隔离、牌局气泡或MVP，也不授权commit/push。

## DEC-20260908-002：批准当前合成捕获与同路线长期推进

metadata:
  date: 2026-09-08
  source: user_direct
  scope: continuation_authority_and_risk
  status: user_confirmed
  supersedes: none
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md, PROJECT-PLAN-TREE.md]

question: 是否对六项工具限制后的客户端进行一次本机合成验证，并继续推进既定好友AI闭环？
why_it_matters: 当前客户端只有假宿主测试证据；旧单次捕获已经消费。长期推进需区分日常开发测试与真实费用、发布和失败停止边界。
recommended_answer: 一次最多10秒宿主回合，假端点、不付费、不接真实账号、不改用户配置，失败即停并清理。
user_answer: “批准，长期授权推进”。
decision: 批准上述新捕获，并长期允许在当前已确认MVP路线内实施、检查、修复、复核及事实收尾，不为每个内部步骤重复申请。当前捕获仍最多一个临时任务/一个宿主回合，不能用长期授权覆盖其无重试约束；旧DEC-20260908-001记录与reservation不重置。风险保持medium/default_medium，不推定dev_high。
test_resource_authorization:
  status: active
  user_source: 本条user_answer
  project_environment: H:/tokengold/tokengame；本机开发与非生产合成环境
  covered_actions: 同路线代码修改、离线及浏览器测试、命名合成夹具/自有本地测试进程的创建和复用；仅清理经绝对路径核验的本次自有可丢弃资源
  exclusions: 真实账号与付费调用、其他人的数据、机器/宿主全局配置、公开可达服务、扩大产品范围、提交推送、最终验收；已经限定次数或停止的失败不得自动重试
  expiry: 当前项目开发阶段；用户撤销或收紧立即生效，公开/发布转段前暂停并复核
follow_up: 当前执行单元为六项限制的合成目录验证及证据收尾；最近自审仅覆盖本地实现（97/97与15/15），无独立真实执行隔离审查。验证底线为冻结输入、一次请求预算、精确RPC/请求/HTTP响应和肯定清理；失败或无法解释即停受影响探针。后续安全L3工作可连续推进；真实模型DEC-20260906-001已消费且结算unknown，不续额。manual_closeout保持，未授权commit/push、默认driver开启或双真人通过。

## DEC-20260908-001：授权一次合成端点直连修补与验证

metadata:
  date: 2026-09-08
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/info.md, STATUS.md]

question: 原合成探针连续失败后，是否允许仅调整测试子进程的本地直连设置、补请求计数，再尝试一次？
why_it_matters: 只读定位发现NO_PROXY遗漏与请求计数不足，原失败窗口已停止，不能把继续视为无限重试。
recommended_answer: 一次限定验证，不改机器/账号配置，不接真实模型。
user_answer: 批准。
decision: 授权修改仓库外tokengold-tool-isolation-20260907/probe.cjs；仅其新建合成子进程设置精确回环NO_PROXY，补连接/请求/中止计数。Node直连自检后最多一个临时Codex任务和一个10秒内宿主回合，端点仅本机假Responses，无真实模型、无费用、无重试。只清理本次自有进程与合成目录，不更改系统代理、宿主配置、认证、生产代码或其他任务。
follow_up: 探针无论成功失败均消耗本次窗口；结果归当前任务info.md。取得工具目录不等于工具执行隔离，不放行真人验收或后续真实模型调用，manual_closeout不变。

## DEC-20260907-001：采纳主线复核并继续完成好友 AI 闭环

metadata:
  date: 2026-09-07
  source: user_direct
  scope: architecture_and_implementation
  status: user_confirmed
  supersedes: none
  affected_docs: [.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 是否保留现有平台分层，优先修复普通拒绝恢复、任务历史隔离、连接测试与席位耦合，以及尚未生效的 AI 基础配置？
why_it_matters: 设备长期连接、可携带人格和某次牌桌参与的私密执行历史是不同生命周期；自动化全绿不能替代正常玩家闭环。
recommended_answer: 保留人格与配置跨桌使用，原始私密任务历史默认按授权参与隔离；先修上述接缝，再验证真实牌局 AI 和两好友体验。
user_answer: “你说的都认可……那就由你接手继续开发”。
decision: 用户认可前轮四项修正及上述历史边界，授权当前主力继续已有任务；不更换 L0、多宿主或两好友 MVP 方向。可迭代 AI 助手和多游戏是渐进目标，不是当前已验证能力。此次是当前主力继续实施，不是跨会话迁移或新增模型身份声明。
professional_derivation: 首先按已验证的牌桌来源与模型授权绑定划分任务存储；同一有效绑定重连可恢复，不同绑定默认新建隔离任务。令牌轮换可能重置原始任务历史，是保守实现代价；人格档案另行持久化，不从模型原始任务自动提取长期记忆。不删除旧任务，也不绕过未知创建或清理围栏。
follow_up: 本轮按同一活动任务实施、做定向及整合验证；记录对应事实与尚未实测部分。原顾问包 MODEL-UPGRADE/20260907-1734-advisor_guided 保留不回写。本次不自动调用真实模型、不切新默认通道、不提交推送、不扩张到大厅或市场。

## DEC-20260906-001：有界真实 Codex 私有诊断授权

metadata:
  date: 2026-09-06
  source: user_direct
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md, .trellis/tasks/09-05-platform-navigation-ai-studio/research/codex-driver-live-private-20260906.json]

question: 是否允许使用当前已配置的中转或官方可用登录路径进行真实 TokenGame Codex App Server 诊断？
why_it_matters: 真实宿主回合可能产生额度或费用，且必须与牌桌公开发布、全局配置和无限重试分开。
recommended_answer: 在单次与项目累计不超过 5 美元的边界内，最多进行一次私有诊断；不调用牌桌、不公开发布、不修改宿主配置，未知费用结算不当作零。
user_answer: 用户明确表示当前配置使用中转 Key，同时有官方 Coding Plan，并授权“无论是那种都授权调用，额度为5刀”。
decision: 允许本项目在上述边界内使用当前可用宿主登录执行一次私有 App Server 诊断。预算记录为单次上限 5 美元、项目累计上限 5 美元；不要求用户提供密钥，不自动切换登录/模型，不把该授权扩展为公开牌局、queue 重试、部署或 push。
follow_up: 2026-09-06 已完成一次私有诊断；真实终态为 `private_terminal_received`，模型回执 `gpt-6-astra / custom / ultra`，响应约 9870ms、总流程约 11363ms。费用结算与中转扣费方式仍为 unknown；在新的预算或范围授权前不再发起模型请求。详见 `research/codex-driver-live-private-20260906.json`。

## DEC-20260905-003：先补平台边界设计，保持两好友德扑 MVP 范围

metadata:
  date: 2026-09-05
  source: user_direct
  scope: architecture_and_stage_order
  status: user_confirmed
  supersedes: none
  affected_docs: [PROJECT-PLAN-TREE.md, STATUS.md, .trellis/tasks/09-05-platform-navigation-ai-studio/prd.md, .trellis/tasks/09-05-platform-navigation-ai-studio/info.md]

question: 当前架构与语义能否支持以德扑为首款游戏、复用宿主 AI 并培养个人 AI 的 TokenGold 平台，是否需要调整基础？
recommended_answer: 保留既有宿主中立 L0 和两好友 MVP，先明确游戏接入与宿主接入两条独立接口、长期 AI 档案的数据归属、可验证的养成记录和社区模块权限；再完成德扑真实 AI 闭环，之后交付最小养成、第二款游戏和公开多人基础。
user_answer: 同意
decision: 采用上述有限平台化设计及阶段顺序。用户确认的是产品方向与本轮设计工作，不是宣称平台、养成、第二款游戏或公开服务已经实现。L0 既有“多宿主 AI 原生多人游戏平台，德扑先验证”含义保持；好友 MVP 仍是私人房正常德扑与公开 AI 助手，不增加长期记忆、AI 官方动作、社区代码安装或云账号验收门。
professional_derivation: 游戏和宿主扩展分离；个人 AI 不绑定某张桌、网页 Origin 或单条宿主任务；对局事实、玩家言论、模型推测分开存储；配置版本和运行模型分别记录；平台策略与房间权限通过不可放宽的限制合并。具体接口、标识符、持久化方式与内部模块拆分由开发者在这些边界内设计，不逐项冒称用户已选择。
follow_up: 在现有任务 PRD 保存设计依据并提供渐进阅读文档，修复仍指向 B33 等待真人验收的过期导航，随后接回当前 Agent 设置页向导。长期养成与第二游戏的具体章程在进入各自阶段时再定义；不为未来目标立刻搭建微服务、训练平台或市场。
authorization_boundary: 本轮允许本地设计、任务和导航记录更新；延续已授权的当前 MVP 开发。不授权模型额度无上限调用、宿主全局配置修改、公开部署、commit 或 push。

## DEC-20260905-002：授权提交并推送 B33 候选、核对 GitHub CI

metadata:
  date: 2026-09-05
  source: user_direct
  scope: release
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, RETURN-HANDOFF.md, REVIEW-LOG.md, progress.md]
  resulting_changes:
    - commit: 610a8a175ec7938a894227bd7853f6259ab91659
      change: 保存 B33 德扑规则加固、测试筹码补充闭环及对应自动化。

question: 是否允许把 B33 当前已验证改动提交并推送到既有 origin/main？
why_it_matters: 好友必须从同一远端提交开始真人验收；本地绿色和 GitHub 协作者身份都不能替代实际提交、推送与对应 CI。
recommended_answer: 精确暂存 B33 实现和证据，创建非强制提交并推送既有 main，核对远端 SHA 与 Node 22/24 × Windows/Linux CI；不部署、不启动隧道、模型或牌局。
user_answer: 授权 commit+push
decision: 允许在 H:/tokengold/tokengame 保存 B33 实现与必要记录，非强制推送至既有 https://github.com/lhh1301506137/tokengame.git 的 main，并读取对应 GitHub Actions 结果。许可包含保存本次发布回执所需的仅文档收尾，但不是长期自动推送、部署或真人验收授权。
follow_up: 核对本地/远端 SHA、run 的 headSha 和各矩阵作业；失败不得写成通过。CI 成功后进入两好友真人验收，仍不把自动化或发布写成双真人、双原生 AI、真实 HTTPS 或十手签字完成。
execution_receipt: B33 实现提交`610a8a175ec7938a894227bd7853f6259ab91659`和就绪记录提交`97b4c946b2e572e5460babddbb8857abdbb0bbdb`已非强制推送，`git ls-remote`确认远端 main 指向`97b4c946b2e572e5460babddbb8857abdbb0bbdb`。对应 GitHub Actions run `33909572989` 的 headSha 精确相同，Node 22/24 × Windows/Ubuntu 四作业全部 success；Windows各1491/1491，Ubuntu各1483/1483，失败、取消、跳过和todo均0。没有部署、隧道、模型或真人牌局；两好友验收保持not_run。

## DEC-20260905-001：好友现金桌采用手间手动补测试筹码

metadata:
  date: 2026-09-05
  source: user_direct
  scope: product_rule
  status: user_confirmed
  supersedes: none
  affected_docs: [README.md, docs/POKER-MVP-COVERAGE.md, docs/REMOTE-FRIEND-MVP.md, .trellis/tasks/08-26-public-ai-table-talk/prd.md, .trellis/spec/frontend/state-management.md]
  resulting_changes:
    - command: seat.refill_test_chips
      change: 零筹码SIT_OUT席只能在手间补回房间固定起始测试筹码，补完仍需单独Ready。

question: 好友 MVP 中玩家输光测试筹码后如何继续，是否要引入买入或账户经济？
why_it_matters: 没有恢复路径就可能在十手验收中永久卡桌；自动或任意金额补筹又会引入未定义经济与参赛同意。
recommended_answer: 使用不可兑现测试筹码；破产后手间手动恢复到固定起始值200，不自动补、不允许自定义金额、不自动Ready。
user_answer: 可以
decision: 采用上述最小恢复规则。补筹是人类席位命令，模型无权调用；有筹码、手牌进行中、离桌中或已释放席位均不能补。账户、现金价值、充值、提现、顶筹和跨房筹码继续排除在好友MVP之外。
follow_up: 用领域、HTTP、模型隔离、浏览器双上下文与变异测试证明破产闭环，再进入双好友真人十手验收。

## DEC-20260903-002：授权推送 B32 就绪提交并核对四作业 CI

metadata:
  date: 2026-09-03
  source: user_direct
  scope: release
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, REVIEW-LOG.md, progress.md]
  resulting_changes:
    - doc: REVIEW-LOG.md#b32-friend-readiness
      change: 保留本地冻结证据，追加实际推送、远端SHA与四作业GitHub CI结果。

question: 是否允许把已经完成本地验证和独立复核的 B32 两个提交推送到既有 origin/main，并在推送后核对远端 SHA 与对应 CI？
why_it_matters: GitHub 协作者只有在 B32 到达远端后才能取得同一候选；本地通过和授权本身都不能替代远端作业事实。
recommended_answer: 非强制推送既有 `1f522d3` 与 `9ac4ce1`，等待 Node 22/24 × Windows/Linux 四作业给出真实结果；不部署、不启动牌局、不改仓库可见性。
user_answer: 授权
decision: 允许把已核定的 B32 实现与就绪记录非强制推送至既有 https://github.com/lhh1301506137/tokengame.git 的 main，并读取对应 GitHub Actions 结果。许可覆盖保存本次发布事实所需的仅文档收尾，不是后续产品开发或长期自动推送许可。
follow_up: 精确核对本地与远端 SHA、对应 run 的 headSha 和四个作业日志；失败不得写成通过。发布成功后仍只进入两好友真人验收，不启动公网隧道、模型或牌局，不关闭 MVP、主动唤醒未知或父任务。

## DEC-20260903-001：授权提交、推送 B31 验证修复并核对 GitHub CI

metadata:
  date: 2026-09-03
  source: user_direct
  scope: release
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, REVIEW-LOG.md, progress.md]
  resulting_changes:
    - doc: REVIEW-LOG.md#b31-node22-ci-verification
      change: 保留本地冻结证据，另记录本批授权、实际提交推送及对应 GitHub 作业结果。

question: 是否允许将已完成本地验证和独立复核的 B31 修复 commit + push，再核对 GitHub CI？
why_it_matters: 前一轮 B30 推送已经完成，不把该次授权或长期本地测试许可推定为本批新的公开写入授权。
recommended_answer: 提交本批验证修复与必要记录到既有仓库 main，核对远端与对应两平台 CI；不部署或启动真人牌局。
user_answer: commit+push
decision: 允许在 H:/tokengold/tokengame 对已核定的 B31 测试、驱动、规范和必要收尾记录创建本地提交，并非强制推送至既有 https://github.com/lhh1301506137/tokengame.git 的 main，读取对应 GitHub Actions 结果。许可覆盖本批发布回执的必要文档收尾，不是长期自动推送许可。
follow_up: 精确路径暂存，排除忽略的运行产物、下载、连接凭据、宿主配置和无关修改；复用身份一致的已执行本地测试，不因提交重新跑整套。本次不改模型/宿主配置、不创建游戏任务、不部署、不重写历史、不改变许可证或仓库可见性，不关闭两好友 MVP 或归档未完成任务。实际推送和 CI 结果必须来自工具回执，授权本身不是成功证据。

## DEC-20260901-002：授权恢复项目级 TokenGame 绝对 `cwd` 并再次重启 Codex

metadata:
  date: 2026-09-01
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: DEC-20260901-001
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, RETURN-HANDOFF.md, progress.md, REVIEW-LOG.md]
  resulting_changes:
    - doc: H:/tokengold/.codex/config.toml
      change: 仅允许把 TokenGame 唯一托管项目 MCP 块的 `cwd` 从相对 `tokengame` 恢复为 canonical 绝对仓库路径 `H:/tokengold/tokengame`；托管块外内容必须逐字节保持不变。

question: 是否允许按B25直接宿主证据修复真实父项目配置，并在迁移停止后再次手动重启Codex？
why_it_matters: B25已确认相对`cwd`虽能被CLI列出，却没有把`tokengame_table`加载进当前任务；同一任务此前的绝对`cwd`配置曾实际加载该工具。本地生成器和回归已经恢复绝对路径，但真实宿主只有在配置迁移及第二次重启后才能复验。
recommended_answer: 只迁移`H:/tokengold/.codex/config.toml`的TokenGame托管块，保持块外字节不变；迁移命令不得启动牌桌、通知或模型。随后由用户手动重启Codex，再回到原任务继续原定最多1次的固定目标验收。
user_answer: 允许将 `H:\tokengold\.codex\config.toml` 的 TokenGame 托管 `cwd` 恢复为 `H:/tokengold/tokengame`，并再次手动重启 Codex；其他配置不变。
decision: 授权上述真实父项目TokenGame托管块的单次修复及随后一次真人手动Codex重启。授权不包含托管块外配置、用户级配置、PATH、模型或推理强度、远端监听、第二AI、新任务、通知投递、部署、发布或自动重启；Codex重启由用户手动执行。
follow_up: 写入前后核对唯一标记块、块外SHA-256、目标`cwd`、无任务UUID/绝对Codex可执行路径及7802无监听。命令应exit 0并在beta前停止；完成后回交用户手动重启。重启返回原任务后，先直接核对`tokengame_table`已加载，再决定是否继续未消耗的最多1次固定目标通知。
execution_receipt: 已在当前Codex任务从仓库根执行一次`npm run codex:play -- "H:\\tokengold"`，exit 0且只输出去敏重启提示；命令在beta、监听、浏览器、通知、模型与queue之前停止。迁移前目标是普通非链接文件、唯一托管标记1/1，`cwd = "tokengame"`，完整SHA-256为`4C48CABF471B24D7ADEFEAD8B66B78553EF2A0CD3BB526AB1E0897EFFBA5655F`；迁移后唯一托管块精确为`cwd = "H:/tokengold/tokengame"`，旧相对值消失，完整SHA-256为`63EB0B67B285B59E30692B50795546ABD87B6D59403AD9E9183E16117D9C769E`。托管块外SHA-256前后均为`01BA4719C80B6FE911B091A7C05124B64EEECE964E09C058EF8F9805DACA546B`；把迁移后唯一绝对`cwd`替换回旧相对值可精确重构迁移前完整SHA-256，证明整份配置只存在本次授权的一个字符串差异。配置无任务UUID或绝对Codex可执行路径，7802无监听。配置迁移已完成，第二次真人手动Codex重启尚未执行；返回同一任务后必须先直接核对`tokengame_table`是否加载，不能提前声称宿主恢复。详细裁决见`REVIEW-LOG.md#b26-absolute-cwd-real-config-migration`。
post_restart_execution_receipt: 用户随后完成本决策内的第二次手动Codex重启。B27中当前任务实际只加载一个`mcp__tokengame_project__tokengame_table`，无活动槽时直接`view.projection`返回`model_connection_unavailable`，激活后同一工具只读成功；因此绝对`cwd`的宿主重载与工具就绪已直接通过。该决策现已完整执行，不授权或要求再次迁移、再次重启。随后一次固定当前活动任务的1次/60秒通知为尝试1、接收1、权威结清0，属于独立B27验收结果，不反向改写本决策为主动唤醒通过。见`REVIEW-LOG.md#b27-absolute-cwd-post-restart-fixed-target`。

## DEC-20260901-001：授权迁移项目级 TokenGame 配置并重启 Codex

metadata:
  date: 2026-09-01
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, RETURN-HANDOFF.md, progress.md]
  resulting_changes:
    - doc: H:/tokengold/.codex/config.toml
      change: 仅允许把 TokenGame 托管项目 MCP 块的仓库内 cwd 从绝对路径迁移为项目根相对路径；托管块外内容必须保持不变。

question: 是否允许执行 B23 的项目配置迁移并重启 Codex，以便随后从同一任务验证 `codex:play` 的真实宿主入口？
why_it_matters: 当前托管块仍保存 `H:/tokengold/tokengame` 绝对 cwd；新入口第一次运行必须先迁移为 `tokengame` 并停止，Codex 重启后第二次运行才可验证宿主实际加载的新项目 MCP。
recommended_answer: 只迁移 H:/tokengold/.codex/config.toml 的 TokenGame 托管块；迁移命令不得启动牌桌，随后由用户手动重启 Codex，再在原任务继续一次有界本地验收。
user_answer: 允许迁移项目配置并重启
decision: 授权上述项目级托管块迁移及随后一次 Codex 宿主重启。授权不包含全局配置、PATH、模型或推理强度变更，不包含远端监听、第二 AI、新任务、部署、发布或自动打开通知窗口；重启由用户手动执行。
follow_up: 迁移前后核对托管块外内容一致、托管 cwd 为 `tokengame`、未写入任务 UUID 或 Codex 可执行路径且 7802 未监听；迁移后先停止并请用户重启。重启返回原任务后，才运行同一入口的一次回环、固定目标、最多一次通知的真实宿主验收。
execution_receipt: 已在当前Codex任务从仓库根运行一次`npm run codex:play -- "H:\tokengold"`，exit 0且只输出去敏重启提示；命令在启动beta前停止。H:/tokengold/.codex/config.toml的唯一托管块已把`cwd`从绝对仓库路径迁为`tokengame`，托管块外SHA-256前后一致；配置中无任务UUID、绝对仓库路径或绝对可执行路径，7802无监听。随后用户完成本决策授权的一次手动宿主重启；配置写入为22:17:10，新的Codex/ChatGPT进程分别创建于22:23:40/22:23:49。重启后CLI能列出该服务器，但当前任务没有`tokengame_table`；同一任务在旧绝对`cwd`配置下曾实际持有并调用该工具。因此本次授权已执行完毕，且相对`cwd`运行时假设被B25反证；本轮未开通知、未调用模型或queue。恢复绝对`cwd`并再次重启需要新的明确授权，不由本决策自动延伸。

## DEC-20260831-003：确认原游戏任务的具体测试席AI权限

metadata:
  date: 2026-08-31
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs: [STATUS.md, PROJECT-PLAN-TREE.md, RETURN-HANDOFF.md]
  resulting_changes:
    - doc: STATUS.md
      change: 具体逐席AI授权由待确认改为已确认，继续原任务接入验证。

question: 是否允许「TokenGame 临时单席接入验证」的AI读取本席合成底牌和公共聊天、以本席AI身份公开发言，并生成仅存本机的连接凭据？不授予下注权限，每批结束撤销。
why_it_matters: B14工具明确要求具体权限，持续测试授权本身不能替代；本项只解除已向用户说明的逐席连接操作门。
recommended_answer: 确认此具体本地测试范围后继续实际接入验证，不触碰真人资料或其他席位私有信息。
user_answer: 允许
decision: 已明确授权原任务01a052c9-5259-7a61-b26f-35731734994e的测试席AI读取自身合成底牌与公共聊天、以该席AI身份公开发言并生成仅存本机的连接凭据。不授予下注、准备或主动亮牌权限；每批结束撤销。DEC-20260831-002持续测试范围仍有效，B14第一批停止事实不改写。
follow_up: 新建独立有界资源批次，先确认实际MCP工具就绪再发queue；仍按最多12次原任务输入（含至多4次queue）、不明发送计入且同源不重发执行。只用现有模型和强度，不全局刷新、重启、另配API、新建任务、提交或部署。
execution_receipt: B14授权后批次已停止：1次原任务只读准备成功，3次queue各对应1次真实start/resolve及成功公开，共4次原任务输入、7次原任务游戏MCP调用；模型与强度未覆盖。AI权限已撤销，独立stdio验证旧权限被拒；临时配置与beta/页面已关闭，非空事件捕获有同运行footer及关闭回执。失效私有文件删除及宿主管理MCP关闭被工具策略拒绝，未换方式执行，清理仍partial。跨街延迟显示缺陷由本地映射修复，独立回归另记；具体裁决、数字及范围见REVIEW-LOG.md#b14-native-public-replies。本项不接受MVP完成、不豁免Gate9，也不开启无限后台调用。

## DEC-20260831-002：授权持续推进本地与真实宿主测试

metadata:
  date: 2026-08-31
  source: user_direct
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs:
    - STATUS.md
    - PROJECT-PLAN-TREE.md
    - RETURN-HANDOFF.md
  resulting_changes:
    - doc: STATUS.md
      change: 记录持续测试范围、当前有界批次与停止条件，不再逐次请求真实输入许可。
    - doc: PROJECT-PLAN-TREE.md
      change: 同一主动AI路线的接入验证由等待授权改为Primary执行；产品门禁仍由实测决定。

question: B13后是否允许临时本地连接、原游戏任务只读准备输入，后续如何安排真实接入验证？
why_it_matters: 逐次小窗口确认已成为测试推进成本；持续授权需要和模型成本、失败停止、其他任务影响以及产品完成结论分开。
recommended_answer: 上一条建议为一次有界接入窗口，不发queue、不启动AI评估、不重启或全局刷新，结束撤销清理。
user_answer: 允许长期测试
decision: 将其作为对TokenGame当前已确认路线的持续测试授权：允许本地回归、临时回环牌桌、H:/tokengold/.codex/config.toml的单一临时TokenGame连接、复用原任务01a052c9-5259-7a61-b26f-35731734994e进行准备和真实模型/queue验证。后续同范围测试不逐次询问。只用合成牌局，模型与强度跟随原任务，不增加第二API或新付费服务。逐席AI读取底牌、以席位身份公开发言及生成私有连接凭据仍受下述具体权限门约束。
follow_up: Primary自行把测试分成可回收批次，先核对工具就绪再发queue；本批最多12次原任务输入（含至多4次queue），发送结果不明也计入，单个来源不重发。每批先冻结判据，达到判据或同因失败无新证据时停止并汇总，不能无界消耗额度。长期授权不追认B12余量，不自动创建定时任务或goal；不含全局MCP刷新、宿主重启、改模型、改扑克规则、远端监听、真人资料、部署发布或提交。仍为medium风险、manual_closeout；用户随时可停止。
execution_note: B14第一批在勾选逐席AI权限及下载连接文件前被工具要求具体确认，当时尚未获答，因此以0原任务输入/queue/评估停止并关闭服务，详见REVIEW-LOG.md#b14-native-readiness-permission-boundary。后续用户“允许”由DEC-20260831-003独立记录，解除这项权限门；不修改第一批历史，也不绕过第二批收尾中的工具策略限制。最新执行结果见REVIEW-LOG.md#b14-native-public-replies。

## DEC-20260831-001：授权使用新终态回执的一次有限实机验证

metadata:
  date: 2026-08-31
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs:
    - REVIEW-LOG.md
    - STATUS.md
    - PROJECT-PLAN-TREE.md
    - RETURN-HANDOFF.md
  resulting_changes:
    - doc: REVIEW-LOG.md
      change: 单独记录B12原生窗口，使用B11本地事件回执与宿主、双席页面互证，不修改历史冻结证据。

question: 是否重新授权最多三次任务输入、其中一次queue通知，用新回执验证同一来源到一次真实评估及唯一终态？
why_it_matters: B11只验证了本地取证能力；B10窗口已经关闭，继续实机验证需要新的有限模型调用及临时连接授权。
recommended_answer: 复用原空闲游戏任务，保持当前模型和强度、正常扑克时钟；完成或遇阻后撤销本席权限并清理本轮资源。
user_answer: 同意验证
decision: 本窗口最多三次任务输入、其中实际queue最多一次，复用任务01a052c9-5259-7a61-b26f-35731734994e；允许短暂恢复H:/tokengold/.codex/config.toml中的单一TokenGame本地MCP连接。只用回环、合成牌局和本席连接文件；不新建任务、不覆盖模型或推理强度、不另配模型API、不提交、部署、推送或改写扑克规则。
follow_up: 不明发送同样计入预算，不重试queue；分别保存任务整轮时间、权威事件时差、写入与关闭回执。旧回合现在能够读到的工具记录只另存为迟到的历史证据，不回填旧产物。测试通过不等于完整插件、跨宿主、实时可玩性或用户接受通过。
execution_receipt: 窗口已停止并关闭追加输入，实际2次只读准备回合（14.829秒、8.535秒）；两次均未发现新MCP，游戏工具调用和queue为0。未用的第3次不结转。独立stdio只读成功，真人撤销后旧令牌HTTP返回403；配置已移除、浏览器和本轮beta已停。私有文件删除被工具策略拒绝，仍有宿主管理的匹配MCP进程，捕获缺尾行且无关闭回执，不声称完全清理。详见REVIEW-LOG.md#b12-native-receipts-window。

## DEC-20260830-003：授权同任务 queue 的一次有限实机验证

metadata:
  date: 2026-08-30
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs:
    - STATUS.md
    - REVIEW-LOG.md
    - RETURN-HANDOFF.md
  resulting_changes:
    - doc: STATUS.md
      change: 仅在本次有限窗口内解除临时连接及真实调用的授权等待，不改变产品能力声明。

question: 是否同意临时恢复连接，复用原测试任务，最多三次任务输入、其中自动通知最多一次，验证真实唤醒？
why_it_matters: 本地脚本与queue命令存在不能证明当前Desktop会自动消费同一任务的事件；该检查需要实际模型额度和短暂本地连接。
recommended_answer: 只执行这个有界实机窗口，并在结束时撤销授权、清理本轮连接与进程；不扩展成常驻后台模型调用。
user_answer: 同意验证
decision: 本次窗口可复用任务01a052c9-5259-7a61-b26f-35731734994e，临时恢复H:/tokengold/.codex/config.toml中的单一TokenGame本地MCP连接，最多三次任务输入，其中实际queue自动通知最多一次。只用本机回环、合成牌局和本席权限文件；不改模型/强度、不动旧演示、不提交部署、不创建第二套模型或新付费服务。
follow_up: 发送不明也计入预算，不自动重试queue；终态、超时或预算用尽均结束窗口并清理。记录每事件是否需要用户点击/新提示、实际评估次数及来源到公开时延；不能从queue退出码推断Gate5通过。原B9窗口不延长，本授权不更改持久风险等级或手工收口策略。
execution_receipt: 本窗口已执行并关闭，3次任务输入、1次queue通知，原任务自动唤醒但合法终态收据unknown。旧令牌另经只读HTTP得到403/model_command_token_rejected；临时配置、私有连接、本轮服务、MCP与浏览器均清理。2026-08-31T00:01:32+08:00进程复核只保留原有beta。详见REVIEW-LOG.md#b10-native-queue-wake-probe；该授权不再允许新增模型请求。

## DEC-20260830-002：优先验证同任务 queue 候选，本轮先做默认关闭的本地探针

metadata:
  date: 2026-08-30
  source: other
  scope: leaf
  status: primary_ai_auto_within_scope
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - RETURN-HANDOFF.md
    - .trellis/tasks/08-26-public-ai-table-talk/research/b10-codex-queue-wake-spike-20260830.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 主动唤醒叶节点改为先验当前 CLI queue 的同任务候选；真实宿主门禁仍未执行，不推进产品完成状态。
    - doc: RETURN-HANDOFF.md
      change: 将候选发现、本地验证与下一次有限真实调用窗口分开交接。

question: B9 已证明显式任务消息可以驱动真实座位 AI 后，下一步用什么最小通道验证不需玩家再次输入的同任务唤醒？
why_it_matters: 旧候选集遗漏了当前附带 CLI 的 queue 命令；继续只研究内嵌 UI/Stop 会把可独立验证的唤醒问题绑在另一项未验证能力上。CLI 命令存在和官方说明均不能证明当前 Windows Desktop 已消费队列。
recommended_answer: 在 test-support 中实现默认关闭、逐席授权、单次发送、有限轮询与可靠清理的候选探针，先用本地权威和脚本接收端验证，再申请有限实机窗口。
user_answer: 本轮用户仅要求“继续”；这里是已确认路线内的专业技术选择，不把它记录成新的实机调用或产品语义授权。
decision: 采用 queue 作为当前优先候选，保持同一可见游戏任务，不改变模型/强度、扑克时钟、默认产品入口或任何 L0–L2 合同；队列结果与 Gate 5 结论独立记录。
follow_up: UI/Stop 候选仍保留，独立后台影子 AI 不作为等价替代。B9 临时窗口已结束；本轮向用户另行提出最多三次任务输入、其中自动通知最多一次的临时窗口，未获回答前不恢复宿主配置、不实际发 queue。若真实 Gate 5 失败且影响已确认主动交流结果，按 U7 回语义对齐。B9 成功轮已合并 take/start，本地预领取仅作资格检查，不声称节省模型往返。

## DEC-20260830-001：授权当前 Codex 的临时真实接入验证

metadata:
  date: 2026-08-30
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - REVIEW-LOG.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 解除真实单席探针的授权等待；真实宿主和主动唤醒的完成状态仍由实际证据决定。

question: 是否同意创建临时游戏任务、配置探针本地连接，并进行少量真实模型测试；不部署公网、不重启旧演示、不提交代码？
why_it_matters: B8 已证明本地传输、逐席权限及界面，但固定脚本文字不能证明当前 Codex Desktop 模型实际参与牌局。
recommended_answer: 授权一次独立本地探针，使用合成牌局与专用任务，区分显式调用和无点击唤醒。
user_answer: 用户在上述明确问题后回复“同意”；此前单独“继续”不作为本次授权来源。
decision: 仅授权本窗口的临时游戏任务、探针专用本地连接配置与少量真实模型验证，不改变产品语义、模型设置、持久风险等级或手工收口策略。
follow_up: Primary 将实际执行进一步限制为最多两个临时任务、六次模型任务输入；只用本机回环和合成局面。优先在 H:/tokengold/.codex/config.toml 添加单一临时 MCP 项，验证后移除并撤销测试席位授权。保留旧演示进程，不部署、公开、提交、推送或启用新付费服务；不把 CLI、脚本 MCP 或显式提示成功写成 Desktop 无点击唤醒已通过。

## DEC-20260825-001：确认产品根目标

metadata:
  date: 2026-08-25
  source: user_direct
  scope: root_goal
  status: superseded
  supersedes: none
  superseded_by: DEC-20260827-017
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 建立 L0 根节点并将其绑定到本决策的已验证语义合同。
    - doc: STATUS.md
      change: 将语义基线从完全缺失更新为 L0 已确认、L1-L2 待确认的部分状态。

question: TokenGame 是普通的 Codex 游戏平台，还是以公开人机协作为核心博弈机制的 AI 原生竞技平台？
why_it_matters: 这个选择决定公开人机互动究竟是附加聊天功能，还是所有后续产品范围、牌局体验与验收标准必须服务的核心价值。
recommended_answer: 以公开人机协作本身作为核心博弈机制；先用不涉及真实价值下注的德州扑克 MVP 验证。
user_answer: 用户回复“1”，确认上一轮展示的完整 L0 产品语义包。
decision: TokenGame 的根目标采用该 L0 语义包，权限为 user_confirmed；本决策不确认任何 L1、L2 或详细产品规则。
follow_up: 后续依次确认 L1 能力域与各 L2 语义章程；Skill、插件、MCP、独立页面及模型接入方式仍属于待验证的专业技术选择。

semantic_contract:
  contract_id: SC-TG-L0-ROOT-20260825-A
  node_id: TG-L0-PRODUCT
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:5205e888cd98b4ed60efc80c2dbd4a39c65e12381aa6d4f9414bf040c70da137
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L0-ROOT-20260825-A",
  "node_id": "TG-L0-PRODUCT",
  "semantic_level": "L0",
  "parent_node_id": null,
  "scope": "current_mvp",
  "meaning": {
    "goal": "为 Codex 用户提供一种 AI 原生的多人竞技游戏体验：真人与自己的 AI 助手共同参赛，关键赛时人机互动会成为其他玩家可观察、判断、利用或反向误导的信息，使使用 AI 本身从隐蔽辅助转化为公开博弈的一部分。",
    "responsibility": "定义 TokenGame 整体产品存在的理由与边界：它首先是围绕人类、AI 和公开信息互动构成的社交智斗游戏平台，而不是单纯把传统游戏画面搬进 Codex，也不是以真实 Token 或金钱流转为核心的博彩产品。",
    "included": [
      "用户从 Codex 工作环境进入多人游戏并持续完成对局",
      "每名真人可以与跟随其会话配置的 AI 助手组成一个参赛单元",
      "关键赛时人机互动能够被对手观察，并成为判断、表演、欺骗和反欺骗的素材",
      "以德州扑克验证核心体验，并为以后扩展斗地主、五子棋等不同信息结构的游戏保留产品空间"
    ],
    "excluded": [
      "当前阶段不转移、不下注真实 API Token、模型额度、法币或其他可兑现资产",
      "不把私下禁止玩家使用 AI 作为公平性的主要基础",
      "当前 MVP 不同时实现多个游戏，也不以复刻传统牌局界面作为完成标准"
    ],
    "user_visible_result": "用户得到的不只是一次带 AI 提示的牌局，而是一场可观看彼此如何指挥、利用和伪装 AI 意图的多人智斗；即使牌面策略相同，不同的人机表达和公开信息操作也会产生不同的比赛体验。",
    "relationships": [
      "上游是用户在 Codex 中安装、进入并配置 TokenGame 及自己的 AI 参赛方式",
      "核心环节是可信的多人牌局状态与公开的人机赛时互动共同推进比赛",
      "下游是局内社交反馈、复盘和未来向其他 AI 原生游戏规则扩展"
    ],
    "ideal_final_form": "成为可从 Codex 自然进入的 AI 原生多人游戏平台，支持多种游戏、稳定匹配和观战，让不同用户调教出的 AI 风格、公开指令与心理干扰形成持续可辨认的竞技文化。",
    "current_mvp_boundary": "只做一个可实际完成多人对局的德州扑克模式，使用不可兑现的测试筹码，允许每名玩家携带会话 AI，并让关键赛时人机互动按明确规则公开；暂不实现真实 Token 经济、多游戏大厅、赛事体系或复杂商业化。",
    "expected_scenario": "玩家 A 用弱牌公开询问 AI 是否应该全押，AI 在公开回答中声称 A 持有强牌；其他玩家必须同时判断牌局状态、这段人机对话是否可信以及 A 是否在借 AI 表演，最终这段公开互动本身成为下注决策和赛后嘲讽的组成部分。",
    "plausible_but_wrong": "做出一个能在 Codex 中打开的普通德州扑克页面，并提供只有自己看得到的胜率助手；它技术上能玩牌，也使用了 AI，却没有把公开的人机互动变成博弈对象，因此不是这里要做的 TokenGame。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-010：选择 Codex 桥接型 MVP 架构

metadata:
  date: 2026-08-25
  source: primary_ai_derived
  scope: architecture_and_route
  status: superseded
  supersedes: none
  superseded_by: DEC-20260825-011
  affected_docs:
    - STATUS.md
    - PROJECT-PLAN-TREE.md
    - PROJECT-UNDERSTANDING/CODEX-BRIDGE.md

question: 如何在不要求第二套模型 API、不公开普通 Codex 内容的前提下，让当前会话 AI 参与实时牌桌？
decision: 采用 Codex 插件作为分发壳，使用显式 `$tokengame` 或插件提及作为入口；由本地 UserPromptSubmit 与 Stop Hook 在显式游戏范围内关联提示和最终回答，再交给 MCP/实时服务保存和广播。牌桌首版使用独立 Web 视图，Codex 内嵌 MCP UI 仅作为待验证增强。
why: 当前公开能力足以让 Hook 获得会话模型、用户提示、回合标识和最终助手消息，从而复用真实当前会话生成；但 Hook 没有推理强度字段，自定义斜杠命令不是公开插件扩展面，本机 Codex 的 MCP Apps UI 仍是未启用的开发中能力。
rejected_options:
  - 纯 Skill：没有权威实时状态、认证、广播和可交互牌桌。
  - 独立 OpenAI API 助手：要求另一套调用配置，且回答不再是当前 Codex 会话的实际输出。
  - 直接依赖 Codex 内嵌牌桌：当前宿主支持证据不足，会把整个 MVP 锁定在未验证能力上。
consequence: 首个开发切片只验证隐私桥接、事件顺序、当前会话模型来源和独立牌桌视图，不提前实现完整德州扑克状态机；首次安装可能需要用户新建或重开会话才能加载插件能力。
authority: primary_ai_derived

## DEC-20260825-002：确认 Codex 入口与会话承接

metadata:
  date: 2026-08-25
  source: user_direct
  scope: mvp
  status: superseded
  supersedes: none
  superseded_by: DEC-20260827-018
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 在已确认 L0 下建立 Codex 入口与会话承接 L1 节点。

question: 当前 MVP 是否把从 Codex 自然安装、启用、承接会话 AI 和恢复游戏作为独立能力域？
why_it_matters: 若缺少这一能力，产品会退化成要求用户另配 API 和手工搬运上下文的普通外部网页。
recommended_answer: 建立独立入口能力域，同时不提前锁死 Skill、插件、MCP 或页面技术。
user_answer: 用户回复“1”，确认上一轮展示的完整 L1-A 语义包。
decision: 采用 TG-L1-CODEX-ENTRY 语义，权限为 user_confirmed；不确认其下属 L2 或实现技术。
follow_up: 后续确认安装授权、会话 AI 承接与游戏恢复等必要 L2 章程。

semantic_contract:
  contract_id: SC-TG-L1-CODEX-ENTRY-20260825-A
  node_id: TG-L1-CODEX-ENTRY
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:d1cb4af90f8e2fb76736c05a992dfdc2abb282e25a20801993b6bdc5481d9676
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L1-CODEX-ENTRY-20260825-A",
  "node_id": "TG-L1-CODEX-ENTRY",
  "semantic_level": "L1",
  "parent_node_id": "TG-L0-PRODUCT",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让用户能够从一个 Codex 项目与会话自然地安装、授权、启动和恢复 TokenGame，并在尽量不重复配置模型的前提下启用自己的会话 AI 参赛。",
    "responsibility": "承担产品主链的入口和会话承接责任，把 Codex 中的用户身份、项目上下文、游戏开关与 AI 参赛配置连接到后续牌桌，但不决定牌局规则或公开信息规则。",
    "included": [
      "在用户明确允许后安装或启用 TokenGame",
      "在当前项目或会话中开启和关闭 AI 助手与德州扑克模式",
      "清楚显示当前游戏、连接和 AI 参赛状态，并支持中断后的恢复入口",
      "优先复用当前会话允许提供的模型与推理配置；若平台不允许直接继承，则提供不要求用户另备模型 API 的等价降级路径"
    ],
    "excluded": [
      "不把某一种 Skill、插件、MCP 或嵌入式页面技术提前规定为唯一实现",
      "不承担德州扑克状态裁决、下注结算或隐藏信息保护",
      "不决定哪些赛时对话公开，也不读取或上传与游戏无关的项目内容"
    ],
    "user_visible_result": "用户在 Codex 项目中用少量明确命令即可看到 TokenGame 已启用、AI 是否加入、当前是否连接牌桌，并能从同一工作上下文继续游戏，而不是重新配置一套独立 AI 客户端。",
    "relationships": [
      "上游依赖用户对安装、联网和会话能力的明确授权",
      "向实时牌局能力提供已建立的玩家会话和游戏模式",
      "向公开人机博弈能力提供经过边界控制的 AI 参赛入口，但不传递无关项目上下文"
    ],
    "ideal_final_form": "用户像加载一个可信的 Codex 游戏能力一样进入 TokenGame，文本命令、状态卡片和牌桌界面协同工作，切换任务或恢复会话时仍能理解当前游戏位置与隐私边界。",
    "current_mvp_boundary": "支持在一个 Codex 项目和当前会话中完成一次显式安装或启用，开启 AI 助手与单一德州扑克模式，连接或恢复一个牌桌；不承诺跨设备同步、插件商店分发或所有 Codex 客户端形态。",
    "expected_scenario": "用户新建 tokengame 项目，请 Codex 安装并启用 TokenGame，授权后输入开启 AI 助手和德州扑克模式，界面明确显示 AI 配置来源并搜索牌桌；会话暂时中断后，用户能够看到并恢复原牌桌状态。",
    "plausible_but_wrong": "提供一个与 Codex 无关的独立网页，要求用户另填 API Key、重新选择模型并手工复制牌局信息；它能启动游戏，却没有实现从当前 Codex 会话自然进入和承接 AI 的产品责任。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-003：确认可信实时牌局

metadata:
  date: 2026-08-25
  source: user_direct
  scope: mvp
  status: user_confirmed
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 在已确认 L0 下建立可信实时牌局 L1 节点。

question: 当前 MVP 是否需要独立的实时牌局事实权威，而不是让各 Codex 会话自行推演状态？
why_it_matters: 多人隐藏信息游戏若没有唯一裁决，会出现不同手牌、轮次和结算，公开 AI 博弈也失去可信共同现实。
recommended_answer: 建立服务端权威牌局能力，聊天与 AI 陈述均不能修改官方状态。
user_answer: 用户回复“1”，确认上一轮展示的完整 L1-B 语义包。
decision: 采用 TG-L1-LIVE-TABLE 语义，权限为 user_confirmed；桌型人数、盲注、计时等参数仍未确认。
follow_up: 后续确认入桌匹配、单手牌裁决与中断恢复等必要 L2 章程。

semantic_contract:
  contract_id: SC-TG-L1-LIVE-TABLE-20260825-A
  node_id: TG-L1-LIVE-TABLE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:69f5be696f574556edd55ca49db6853c8086674a4f21440a67d904bfdadd9f91
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L1-LIVE-TABLE-20260825-A",
  "node_id": "TG-L1-LIVE-TABLE",
  "semantic_level": "L1",
  "parent_node_id": "TG-L0-PRODUCT",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让多名远程玩家在同一份可信牌局状态上，从发现或加入牌桌开始，连续完成一局标准无限注德州扑克并得到一致结果。",
    "responsibility": "承担多人游戏的事实权威和连续性责任，正确保护各玩家私有牌、同步公共牌与下注状态、约束行动顺序并裁决结果，为公开人机博弈提供不能被聊天内容篡改的共同现实。",
    "included": [
      "搜索、创建或加入一个固定规格的多人牌桌",
      "完成发牌、行动轮次、过牌、跟注、加注、弃牌、全押、摊牌和底池结算",
      "分别向每名玩家展示其有权看到的私有状态和所有人共享的公共状态",
      "提供行动时限、短暂断线恢复和明确的异常或等待状态"
    ],
    "excluded": [
      "不把 AI 的自然语言陈述当作官方牌局事实",
      "不负责决定赛时人机对话的公开与隐藏范围",
      "MVP 不包含锦标赛、真实价值筹码、复杂排行榜、观战系统或其他游戏"
    ],
    "user_visible_result": "所有玩家看到一致且可理解的牌局进度，只能看到自己有权获得的隐藏信息，任何人的聊天、AI 回答或客户端表现都不能改变服务端裁决的手牌、轮次、下注与胜负。",
    "relationships": [
      "从 Codex 入口能力接收已建立的玩家会话和加入牌桌请求",
      "向公开人机博弈能力提供经过权限裁剪的实时牌局上下文与行动窗口",
      "将每次合法行动和最终结果返回给所有玩家的界面与社交反馈层"
    ],
    "ideal_final_form": "形成可扩展到多种回合制游戏的可信实时对局底座，但每种游戏仍拥有独立规则裁决；网络波动、玩家离开和客户端差异不会造成多份互相矛盾的比赛现实。",
    "current_mvp_boundary": "只支持一种固定桌型和标准无限注德州扑克现金桌流程，使用不可兑现测试筹码，完成从入桌到一手牌结算及基础重连；桌型人数、盲注和计时参数由后续专业设计确定。",
    "expected_scenario": "四名或固定数量的玩家加入同一牌桌，各自只收到自己的底牌，公共牌和下注按轮次同步；一名玩家全押、其他人弃牌或跟注后，所有客户端得到同一个合法结算结果，断线玩家在允许时间内回来仍看到当前真实状态。",
    "plausible_but_wrong": "让每个 Codex 会话各自根据聊天记录推测牌局并生成下一状态，没有唯一权威裁决；即使大多数时候画面相似，也会因并发、提示词或断线产生不同手牌与下注结果，因此不是真正的多人牌局。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-004：确认公开人机博弈

metadata:
  date: 2026-08-25
  source: user_direct
  scope: mvp
  status: user_confirmed
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 在已确认 L0 下建立公开人机博弈 L1 节点。

question: 当前 MVP 是否把有边界的公开人机互动作为独立核心能力，并由真人确认最终牌局行动？
why_it_matters: 这决定产品是公开智斗，还是泄露整个会话或让全自动 AI 取代真人的另一类产品。
recommended_answer: 公开与牌局相关、带身份和时机的人机片段；保护提示词和无关上下文；MVP 由真人提交官方行动。
user_answer: 用户回复“1”，确认上一轮展示的完整 L1-C 语义包。
decision: 采用 TG-L1-PUBLIC-AI-PLAY 语义，权限为 user_confirmed；具体公开规则和上下文边界仍需在 L2 章程后另行分类。
follow_up: 后续确认 AI 可见上下文、公开片段生命周期与真人行动权等必要 L2 章程。

semantic_contract:
  contract_id: SC-TG-L1-PUBLIC-AI-20260825-A
  node_id: TG-L1-PUBLIC-AI-PLAY
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:37f755856560105a5a33a2cc493200cae4ae96960f29dbbe9c7612e90fc903ae
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L1-PUBLIC-AI-20260825-A",
  "node_id": "TG-L1-PUBLIC-AI-PLAY",
  "semantic_level": "L1",
  "parent_node_id": "TG-L0-PRODUCT",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让每名玩家在牌局中与自己的会话 AI 进行可辨认、受边界控制的协作，并把规定范围内的赛时询问与回答实时呈现给对手，使其成为合法的语言博弈和社交表演。",
    "responsibility": "承担 TokenGame 的核心差异化体验：管理 AI 能看到哪些官方牌局信息、哪些人机内容公开、公开内容如何与玩家和时机绑定，以及其他玩家如何观察和反应；它不替代官方牌局裁决。",
    "included": [
      "玩家在自己的行动与思考过程中向会话 AI 请求分析、建议或表演性回答",
      "将符合牌局公开规则的用户赛时指令和 AI 回答按玩家身份与发生时间展示给对手",
      "允许玩家和 AI 通过真实陈述、选择性表达、语言误导或角色风格影响对手判断",
      "提供最小的桌内回应方式，使其他玩家能对公开互动做出表情或文字反馈"
    ],
    "excluded": [
      "不公开用户的系统提示词、长期调教资料、与本局无关的项目文件或会话内容",
      "不让任何 AI 获得其玩家无权看到的对手底牌或服务端隐藏状态",
      "不声称能够阻止玩家使用其他私下工具或外部 AI",
      "MVP 中 AI 只提供建议和公开表达，最终下注、弃牌等官方牌局行动仍由真人确认"
    ],
    "user_visible_result": "玩家既能使用自己的 AI 计算和表达，也必须承担公开互动带来的信息后果；对手看到的是带有明确玩家身份和牌局时机的人机片段，而不是无法区分来源的普通聊天或泄露的整个 Codex 会话。",
    "relationships": [
      "从 Codex 入口能力获得当前玩家允许使用的 AI 会话能力和隐私边界",
      "从实时牌局能力获得该玩家依法可见的牌局上下文和行动时机",
      "将公开片段送到所有对手的牌桌体验，并将真实牌局行动继续交回权威牌局能力处理"
    ],
    "ideal_final_form": "不同用户与 AI 形成可辨认的协作风格，观众和对手能够理解一段公开表达发生在什么牌局背景下；公开、私密和禁止访问的边界始终可预测、可解释且可复盘。",
    "current_mvp_boundary": "只支持真人在自己的牌局会话中主动询问 AI、由 AI 返回文本建议或表演性回答，并公开规定范围内的赛时文本；保留系统提示词和无关上下文私密，最终官方牌局动作由真人提交，暂不支持全自动 AI 玩家或语音、多模态直播。",
    "expected_scenario": "玩家 A 持有杂色 2、5，却在行动前公开问 AI 是否应以 AA 在 A-J-K 公牌上全押；AI 给出强牌叙事，其他玩家看到带有 A 身份和当前行动时机的问答后决定弃牌、跟注或嘲讽，但官方界面不会把 AI 的陈述误显示为真实手牌。",
    "plausible_but_wrong": "把用户整个 Codex 会话实时转发给所有对手，连系统提示、项目内容和无关讨论一起公开；它看似最透明，却破坏隐私和可控边界，也会让玩家无法安全地在同一项目中使用 TokenGame。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-005：确认游戏会话启动章程

metadata:
  date: 2026-08-25
  source: user_direct
  scope: feature
  status: superseded
  supersedes: none
  superseded_by: DEC-20260827-019
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 建立游戏会话启动 L2 节点并绑定本决策。

question: 游戏会话启动功能是否承担授权、AI绑定、状态反馈和恢复入口的完整责任？
why_it_matters: 若只实现一次性启动命令，用户无法判断权限、AI来源、失败状态和恢复位置。
recommended_answer: 采用可检查、可恢复的会话启动章程，不锁死具体 Codex 接入技术。
user_answer: 用户回复“1”，确认上一轮展示的完整“游戏会话启动”L2 章程。
decision: 采用 TG-L2-SESSION-LAUNCH 语义，权限为 user_confirmed；本决策不确认后续产品规则或实现规则。
follow_up: 后续规则分类若没有新增受保护产品规则，本章程合同保持当前。

semantic_contract:
  contract_id: SC-TG-L2-SESSION-LAUNCH-20260825-A
  node_id: TG-L2-SESSION-LAUNCH
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:061266e6c84ec3f94c1be078bcb13e22edb4ae3c6364d1497a801c9e79feff6d
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-SESSION-LAUNCH-20260825-A",
  "node_id": "TG-L2-SESSION-LAUNCH",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-CODEX-ENTRY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让用户在当前 Codex 项目与会话中，以明确授权和可理解状态启动一场启用了会话 AI 的 TokenGame 游戏会话，并在普通中断后回到正确位置。",
    "responsibility": "把用户从尚未启用游戏的 Codex 会话带到可搜索或加入牌桌的就绪状态，负责安装或启用授权、模式选择、AI 参赛绑定、状态反馈和恢复入口，是牌局主链的第一步。",
    "included": [
      "说明即将安装或启用的游戏能力及其需要的联网、文件和会话权限，并取得明确允许",
      "通过清晰命令开启或关闭 AI 助手与德州扑克模式",
      "显示游戏是否可用、AI 是否已绑定、连接处于等待、成功、失败还是可恢复状态",
      "优先继承当前会话可提供的模型与推理配置；无法继承时明确说明降级方式且不要求用户提供另一套模型 API"
    ],
    "excluded": [
      "不在未经允许时安装、联网或持续运行游戏能力",
      "不读取或发送与本局无关的项目文件、历史会话或系统提示内容",
      "不搜索牌桌、裁决手牌或决定赛时消息公开规则",
      "不保证所有 Codex 客户端、模型或会话形态都具备完全相同的接入能力"
    ],
    "user_visible_result": "用户随时知道 TokenGame 是否已启用、当前采用哪种 AI 参赛来源、下一步能否进入牌桌，以及失败时是重试、重新授权还是使用明确的降级方式；用户不需要猜测插件是否暗中运行。",
    "relationships": [
      "上游是用户在 Codex 项目中的显式安装或启用请求与权限选择",
      "成功后向可信牌桌功能提供一个已建立、可识别、可恢复的玩家游戏会话",
      "向公开 AI 交换功能提供仅限本局、经过用户允许的 AI 能力引用和隐私边界"
    ],
    "ideal_final_form": "TokenGame 像 Codex 中一个可检查的会话能力：用户可用自然命令控制，状态持续可见，能力缺失时给出诚实降级说明，恢复时不会重复安装或建立冲突身份。",
    "current_mvp_boundary": "支持单个项目、单个活跃 Codex 会话中的一次安装或启用、AI 开关、德州扑克模式开关、基础连接状态和中断恢复入口；不做跨设备、跨项目身份同步或插件市场自动更新。",
    "expected_scenario": "用户输入启用 TokenGame，查看并允许所需权限，再开启 AI 助手和德州扑克；系统显示 AI 来自当前会话或说明降级来源，随后进入搜索牌桌状态。Codex 会话短暂重开后，系统识别已有配置并提供恢复，而不是再次要求完整安装。",
    "plausible_but_wrong": "命令回复已经开启，但没有持续状态、权限说明或可恢复入口；实际游戏在另一个进程中失败，用户只能反复输入命令和重新配置 AI，表面接入了 Codex，实际没有形成可靠游戏会话。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-006：确认完整可玩牌桌章程

metadata:
  date: 2026-08-25
  source: user_direct
  scope: feature
  status: superseded
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 建立完整可玩牌桌 L2 节点并绑定本决策。

question: 牌桌功能是否必须闭合从入桌到至少一手牌结算的可信多人体验？
why_it_matters: 本地发牌演示或分散规则组件无法证明用户真的能完成远程多人牌局。
recommended_answer: 采用服务端事实权威、隐藏信息隔离、完整行动结算和基础恢复的一体化章程。
user_answer: 用户回复“1”，确认上一轮展示的完整“完整可玩牌桌”L2 章程。
decision: 采用 TG-L2-PLAYABLE-TABLE 语义，权限为 user_confirmed；详细桌型和计时规则尚未确认。
follow_up: 后续只把真正改变用户体验的牌桌规则交给用户确认，参数和状态机由 Primary 负责。

semantic_contract:
  contract_id: SC-TG-L2-PLAYABLE-TABLE-20260825-A
  node_id: TG-L2-PLAYABLE-TABLE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:a85dc74a53809963d811eafd2b59740edcf71e562b55bc308932765525feaac2
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PLAYABLE-TABLE-20260825-A",
  "node_id": "TG-L2-PLAYABLE-TABLE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-LIVE-TABLE",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让已建立游戏会话的用户发现并加入一张可信牌桌，与其他真人从等待开局连续完成至少一手标准无限注德州扑克，并在过程中获得正确的私有信息、公共状态、合法行动与结算。",
    "responsibility": "承担 MVP 的完整可玩闭环，把多人集合、牌局事实权威、行动轮转、隐藏信息保护、结算和基础恢复组合成一个用户能够实际完成的牌桌体验，而不是若干互不连通的规则演示。",
    "included": [
      "搜索或加入一张固定规格、使用不可兑现测试筹码的公开牌桌，并清楚显示等待与入桌结果",
      "为每手牌唯一生成和保护底牌，按标准无限注德州扑克推进公共牌、下注轮次与合法行动",
      "在每次行动后向所有玩家同步一致的公共事实，同时只向本人显示有权获得的私有信息",
      "完成弃牌结束或摊牌比较、边池等必要结算，并支持行动超时与短暂断线后的基础恢复"
    ],
    "excluded": [
      "不把聊天或 AI 声称的手牌、胜率和行动当成官方事实",
      "不负责生成或审核公开 AI 对话内容",
      "不包含真实价值筹码、充值提现、锦标赛、复杂排名、观战和多种牌桌规则自定义",
      "不要求 MVP 同时支持斗地主、五子棋或通用游戏规则引擎"
    ],
    "user_visible_result": "玩家能够从找到牌桌一直玩到一手牌结束，始终清楚轮到谁、可采取什么行动、底池和下注如何变化、自己能看到什么以及最终为何获胜或失败；不同客户端不会出现互相矛盾的牌局。",
    "relationships": [
      "从游戏会话启动功能接收已识别玩家和入桌请求",
      "向公开 AI 交换功能提供该玩家当前有权看到的牌局上下文、行动窗口和公开事实",
      "接收真人最终确认的牌局行动，并将合法结果、异常和结算同步给所有玩家"
    ],
    "ideal_final_form": "牌桌对网络和客户端差异具有恢复力，每个关键状态都有唯一权威来源和可解释结果；底层可为以后其他回合制游戏复用连接与同步能力，但德州扑克规则保持独立可信。",
    "current_mvp_boundary": "只提供一种固定人数与参数的公开测试牌桌，支持从搜索或加入到连续完成至少一手牌、基础行动计时和短暂重连；不在本阶段承诺私人房间、好友邀请、完整牌局历史或长期筹码账户经济。",
    "expected_scenario": "用户搜索到牌桌并加入，人数满足后收到自己的两张底牌；各玩家依次过牌、下注、跟注或弃牌，公共牌同步出现。有人全押后形成合法结算，所有人得到相同结果；一名短暂断线玩家恢复后看到服务端当前状态而不是一份新牌局。",
    "plausible_but_wrong": "完成一个能随机发牌和点击下注的本地演示，却没有多人唯一状态、隐藏信息隔离、并发行动约束或重连；它能展示扑克界面，但用户无法可信地完成远程多人对局。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-007：确认公开 AI 交换章程

metadata:
  date: 2026-08-25
  source: user_direct
  scope: feature
  status: superseded
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 建立公开 AI 交换 L2 节点并绑定本决策。

question: 公开 AI 交换是否应成为带身份、牌局时机和隐私边界的独立博弈事件？
why_it_matters: 镜像整个 Codex 会话会泄露隐私；脱离牌局位置的单句 AI 文本又无法形成有效博弈。
recommended_answer: 采用游戏范围片段公开、官方事实分离和真人最终行动的章程。
user_answer: 用户回复“1”，确认上一轮展示的完整“公开 AI 交换”L2 章程。
decision: 采用 TG-L2-PUBLIC-AI-EXCHANGE 语义，权限为 user_confirmed；公开时序和行动时间规则进入后续产品规则确认。
follow_up: 后续规则合同必须完整继承本章程，不得用规则重新定义或扩大其职责。

semantic_contract:
  contract_id: SC-TG-L2-PUBLIC-AI-EXCHANGE-20260825-A
  node_id: TG-L2-PUBLIC-AI-EXCHANGE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:16c0ca88d40337db3f10df4afc395d9c5a2918051e67fbe30a38af6db4b74aab
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PUBLIC-AI-EXCHANGE-20260825-A",
  "node_id": "TG-L2-PUBLIC-AI-EXCHANGE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-PUBLIC-AI-PLAY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让玩家在一手牌的相关时机主动调用自己的会话 AI，并让该次游戏范围内的询问与回答以可辨认、近实时、受隐私边界约束的片段呈现给对手，从而产生可利用的公开信息而不泄露整个 Codex 会话。",
    "responsibility": "把一次私人会话能力转化为牌桌上的公开博弈事件：为 AI 提供该玩家依法可见且与本局相关的上下文，绑定玩家身份和牌局时机，公开规定片段，保持官方事实与语言陈述分离，并把最终牌局行动留给真人确认。",
    "included": [
      "玩家在与当前手牌相关的思考或行动阶段主动发起一次 AI 询问",
      "AI 只获得该玩家有权看到且完成本次回答所需的本局上下文，不获得对手底牌或服务端秘密",
      "按照明确规则向对手展示带玩家身份、发生时机和来源区分的用户指令与 AI 回答片段",
      "允许片段包含真实分析、选择性表述、虚张声势或角色化表达，并允许其他玩家作出最小社交回应",
      "AI 回答结束后由真人选择并提交官方过牌、下注、加注、弃牌或全押行动"
    ],
    "excluded": [
      "不自动公开系统提示词、长期调教资料、历史无关对话、项目文件、凭据或其他私人内容",
      "不允许 AI 的自然语言声明覆盖或伪造官方界面中的真实公共牌、底池、轮次和结算",
      "不承诺检测或禁止玩家在 TokenGame 之外使用其他 AI、计算器或通信工具",
      "MVP 不支持 AI 自主提交官方牌局行动、全自动 AI 座位、语音对话或多模态直播"
    ],
    "user_visible_result": "发起者清楚知道本次哪些游戏内容会公开，对手看到一段带身份和牌局位置的人机互动并可据此判断或反应；所有人同时能区分官方牌局事实与可能真实、可能误导的 AI 语言。",
    "relationships": [
      "从游戏会话启动功能获得经用户允许的会话 AI 能力与不可越过的私密边界",
      "从可信牌桌获得该玩家当前可见的事实、行动时机和官方状态引用",
      "向所有牌桌参与者发布公开互动片段，但把最终合法行动交回可信牌桌裁决"
    ],
    "ideal_final_form": "每次公开互动都可理解其玩家、牌局时机、公开范围和官方事实背景，不同人机组合形成稳定风格；用户能够预期、检查和复盘公开边界，而无需牺牲整个 Codex 项目的隐私。",
    "current_mvp_boundary": "支持一手牌内由真人主动触发的文本询问、文本 AI 回答、游戏范围片段公开、身份与时机标记、官方事实区分和真人最终行动；暂不实现自动发言策略、复杂审核、语音、观战广播或跨局长期 AI 记忆系统。",
    "expected_scenario": "玩家 A 在自己的行动阶段以杂色 2、5 询问是否应当按 AA 强牌全押，AI 返回强牌叙事。对手看到这段带有 A 身份和行动时机的片段，可以弃牌、跟注或发送表情；官方牌桌仍只向 A 显示真实底牌，并等待 A 本人提交最终行动。",
    "plausible_but_wrong": "系统为了实时公开而镜像整个 Codex 输入输出流，导致代码、提示词和无关任务泄露；或者只展示一句脱离玩家和牌局时机的 AI 文本，让对手无法判断它与当前行动的关系。两者都没有形成可控的公开博弈事件。"
  },
  "protected_product_rules": []
}
```

## DEC-20260825-008：确认弃牌获胜与自愿亮牌规则

metadata:
  date: 2026-08-25
  source: user_direct
  scope: feature
  status: superseded
  supersedes: DEC-20260825-006
  superseded_by: DEC-20260827-020
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 将 TG-L2-PLAYABLE-TABLE 的当前语义合同提升为包含已确认产品规则的后继合同。

question: 弃牌获胜时是否默认隐藏底牌并允许获胜者自愿亮牌？
why_it_matters: 强制公开会削弱长期诈唬空间；完全禁止亮牌又会损失玩家主动制造戏剧效果的能力。
recommended_answer: 遵循标准扑克边界：弃牌获胜默认不公开，可自愿亮牌；标准摊牌按规则展示。
user_answer: 用户回复“1”，确认上一轮展示的亮牌产品规则。
decision: 在已确认的完整可玩牌桌章程上加入弃牌获胜默认不强制公开、可自愿亮牌以及标准摊牌展示规则。
follow_up: 后续牌桌实现与验收必须引用本后继合同；原章程合同保留为已替代历史。

semantic_contract:
  contract_id: SC-TG-L2-PLAYABLE-TABLE-20260825-B
  node_id: TG-L2-PLAYABLE-TABLE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:57a19dc3c4e0d22fa2f6c10467ed40bcaaacb745c2c2148f6c16050842d1c482
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PLAYABLE-TABLE-20260825-B",
  "node_id": "TG-L2-PLAYABLE-TABLE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-LIVE-TABLE",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让已建立游戏会话的用户发现并加入一张可信牌桌，与其他真人从等待开局连续完成至少一手标准无限注德州扑克，并在过程中获得正确的私有信息、公共状态、合法行动与结算。",
    "responsibility": "承担 MVP 的完整可玩闭环，把多人集合、牌局事实权威、行动轮转、隐藏信息保护、结算和基础恢复组合成一个用户能够实际完成的牌桌体验，而不是若干互不连通的规则演示。",
    "included": [
      "搜索或加入一张固定规格、使用不可兑现测试筹码的公开牌桌，并清楚显示等待与入桌结果",
      "为每手牌唯一生成和保护底牌，按标准无限注德州扑克推进公共牌、下注轮次与合法行动",
      "在每次行动后向所有玩家同步一致的公共事实，同时只向本人显示有权获得的私有信息",
      "完成弃牌结束或摊牌比较、边池等必要结算，并支持行动超时与短暂断线后的基础恢复"
    ],
    "excluded": [
      "不把聊天或 AI 声称的手牌、胜率和行动当成官方事实",
      "不负责生成或审核公开 AI 对话内容",
      "不包含真实价值筹码、充值提现、锦标赛、复杂排名、观战和多种牌桌规则自定义",
      "不要求 MVP 同时支持斗地主、五子棋或通用游戏规则引擎"
    ],
    "user_visible_result": "玩家能够从找到牌桌一直玩到一手牌结束，始终清楚轮到谁、可采取什么行动、底池和下注如何变化、自己能看到什么以及最终为何获胜或失败；不同客户端不会出现互相矛盾的牌局。",
    "relationships": [
      "从游戏会话启动功能接收已识别玩家和入桌请求",
      "向公开 AI 交换功能提供该玩家当前有权看到的牌局上下文、行动窗口和公开事实",
      "接收真人最终确认的牌局行动，并将合法结果、异常和结算同步给所有玩家"
    ],
    "ideal_final_form": "牌桌对网络和客户端差异具有恢复力，每个关键状态都有唯一权威来源和可解释结果；底层可为以后其他回合制游戏复用连接与同步能力，但德州扑克规则保持独立可信。",
    "current_mvp_boundary": "只提供一种固定人数与参数的公开测试牌桌，支持从搜索或加入到连续完成至少一手牌、基础行动计时和短暂重连；不在本阶段承诺私人房间、好友邀请、完整牌局历史或长期筹码账户经济。",
    "expected_scenario": "用户搜索到牌桌并加入，人数满足后收到自己的两张底牌；各玩家依次过牌、下注、跟注或弃牌，公共牌同步出现。有人全押后形成合法结算，所有人得到相同结果；一名短暂断线玩家恢复后看到服务端当前状态而不是一份新牌局。",
    "plausible_but_wrong": "完成一个能随机发牌和点击下注的本地演示，却没有多人唯一状态、隐藏信息隔离、并发行动约束或重连；它能展示扑克界面，但用户无法可信地完成远程多人对局。"
  },
  "protected_product_rules": [
    "当一手牌因其他玩家全部弃牌而结束时，获胜者的底牌默认不强制公开，获胜者可以自愿亮牌；只有进入标准摊牌的仍在局玩家才按照德州扑克规则展示其应展示的底牌。"
  ]
}
```

## DEC-20260825-009：确认公开 AI 时序与行动时间规则

metadata:
  date: 2026-08-25
  source: user_direct
  scope: feature
  status: superseded
  supersedes: DEC-20260825-007
  superseded_by: DEC-20260827-021
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 将 TG-L2-PUBLIC-AI-EXCHANGE 的当前语义合同提升为包含已确认产品规则的后继合同。

question: 赛时指令和 AI 回答如何公开，以及 AI 请求如何占用行动窗口？
why_it_matters: 公开时序决定心理博弈，调用次数与计时决定刷屏、模型速度优势和牌局节奏。
recommended_answer: 专用游戏指令提交后立即公开，回答生成后公开；每个行动窗口最多一次请求且不暂停计时，迟到回答不进入实时流。
user_answer: 用户回复“1”，确认上一轮展示的公开时序与行动时间产品规则。
decision: 在已确认的公开 AI 交换章程上加入分阶段实时公开、普通 Codex 消息排除、每行动窗口一次 AI 请求和不暂停计时规则。
follow_up: 后续实现可选择协议与取消机制，但不得改变上述玩家可见结果；原章程合同保留为已替代历史。

semantic_contract:
  contract_id: SC-TG-L2-PUBLIC-AI-EXCHANGE-20260825-B
  node_id: TG-L2-PUBLIC-AI-EXCHANGE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:cf494f719361565de3e28e714d5e8811aa2007199c34dfe3f5d5ecee0fda647c
  binding_status: verified
  verified_at: 2026-08-25
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PUBLIC-AI-EXCHANGE-20260825-B",
  "node_id": "TG-L2-PUBLIC-AI-EXCHANGE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-PUBLIC-AI-PLAY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让玩家在一手牌的相关时机主动调用自己的会话 AI，并让该次游戏范围内的询问与回答以可辨认、近实时、受隐私边界约束的片段呈现给对手，从而产生可利用的公开信息而不泄露整个 Codex 会话。",
    "responsibility": "把一次私人会话能力转化为牌桌上的公开博弈事件：为 AI 提供该玩家依法可见且与本局相关的上下文，绑定玩家身份和牌局时机，公开规定片段，保持官方事实与语言陈述分离，并把最终牌局行动留给真人确认。",
    "included": [
      "玩家在与当前手牌相关的思考或行动阶段主动发起一次 AI 询问",
      "AI 只获得该玩家有权看到且完成本次回答所需的本局上下文，不获得对手底牌或服务端秘密",
      "按照明确规则向对手展示带玩家身份、发生时机和来源区分的用户指令与 AI 回答片段",
      "允许片段包含真实分析、选择性表述、虚张声势或角色化表达，并允许其他玩家作出最小社交回应",
      "AI 回答结束后由真人选择并提交官方过牌、下注、加注、弃牌或全押行动"
    ],
    "excluded": [
      "不自动公开系统提示词、长期调教资料、历史无关对话、项目文件、凭据或其他私人内容",
      "不允许 AI 的自然语言声明覆盖或伪造官方界面中的真实公共牌、底池、轮次和结算",
      "不承诺检测或禁止玩家在 TokenGame 之外使用其他 AI、计算器或通信工具",
      "MVP 不支持 AI 自主提交官方牌局行动、全自动 AI 座位、语音对话或多模态直播"
    ],
    "user_visible_result": "发起者清楚知道本次哪些游戏内容会公开，对手看到一段带身份和牌局位置的人机互动并可据此判断或反应；所有人同时能区分官方牌局事实与可能真实、可能误导的 AI 语言。",
    "relationships": [
      "从游戏会话启动功能获得经用户允许的会话 AI 能力与不可越过的私密边界",
      "从可信牌桌获得该玩家当前可见的事实、行动时机和官方状态引用",
      "向所有牌桌参与者发布公开互动片段，但把最终合法行动交回可信牌桌裁决"
    ],
    "ideal_final_form": "每次公开互动都可理解其玩家、牌局时机、公开范围和官方事实背景，不同人机组合形成稳定风格；用户能够预期、检查和复盘公开边界，而无需牺牲整个 Codex 项目的隐私。",
    "current_mvp_boundary": "支持一手牌内由真人主动触发的文本询问、文本 AI 回答、游戏范围片段公开、身份与时机标记、官方事实区分和真人最终行动；暂不实现自动发言策略、复杂审核、语音、观战广播或跨局长期 AI 记忆系统。",
    "expected_scenario": "玩家 A 在自己的行动阶段以杂色 2、5 询问是否应当按 AA 强牌全押，AI 返回强牌叙事。对手看到这段带有 A 身份和行动时机的片段，可以弃牌、跟注或发送表情；官方牌桌仍只向 A 显示真实底牌，并等待 A 本人提交最终行动。",
    "plausible_but_wrong": "系统为了实时公开而镜像整个 Codex 输入输出流，导致代码、提示词和无关任务泄露；或者只展示一句脱离玩家和牌局时机的 AI 文本，让对手无法判断它与当前行动的关系。两者都没有形成可控的公开博弈事件。"
  },
  "protected_product_rules": [
    "玩家通过 TokenGame 专用游戏交互提交的赛时指令在提交后立即向桌内其他玩家公开，AI 回答在生成完成后再公开；二者都标注玩家身份、牌局时机和来源，普通 Codex 消息不会被自动纳入公开流。",
    "每个官方行动窗口最多发起一次公开 AI 请求，调用 AI 不暂停行动计时；玩家一旦提交官方行动或行动窗口超时，该请求随后返回的回答不再进入实时公开流，也不能触发或改变官方牌局行动。"
  ]
}
```

## DEC-20260825-011：修订 Codex 桥接、鉴权与公开事件边界

metadata:
  date: 2026-08-25
  source: primary_ai_same_session_self_review
  scope: architecture_and_route
  status: primary_ai_derived
  supersedes: DEC-20260825-010
  affected_docs:
    - STATUS.md
    - PROJECT-PLAN-TREE.md
    - PROJECT-UNDERSTANDING/CODEX-BRIDGE.md
    - PROJECT-UNDERSTANDING/CODEX-BRIDGE-EVIDENCE.md

question: 如何在复用当前 Codex 会话生成的同时，解决 Hook 到远端的鉴权、事件原子性、上下文泄露和来源证明边界？
decision: 采用“插件 Skill + 同步显式范围 Hook + 捆绑本地 stdio MCP 桥 + 远程权威牌局/事件服务 + 独立 Web 牌桌”的分层架构。UserPromptSubmit Hook 只在严格匹配 TokenGame 公共请求时，经本地 IPC 让桥接进程向服务端原子占用一次请求额度并先写入公开提示事件；Stop Hook 只提交同一请求的最终回答。桥接进程负责本地会话状态、认证材料、重连和幂等，Hook 不直接向远端发送网络请求。首次使用进入专用 TokenGame 游戏任务，避免把无关项目上下文带入公开回答；若 Stop 实机探针不可靠，则降级为显式 `publish_ai_answer` MCP 工具。远端只把事件标为“玩家的公开 AI 频道”，不声称已获得不可伪造的 Codex 来源证明。
why: Codex 主机管理的 MCP OAuth 令牌会附着在 MCP 调用上，不能推导为任意 Hook 命令都自动获得同一令牌；旧方案把 Hook 传输与 MCP 鉴权混为一层。仅过滤外发提示也不足以防止当前会话模型在公开回答中复述私密历史。用户可控制本地插件，因此模型标识和 Hook 事件可作为体验元数据，却不能构成服务端可验证的加密证明。
invariants:
  - 普通 Codex 提示不得触发网络或本地桥接事件，只有精确匹配的 TokenGame 公共请求进入桥接。
  - 公开提示必须在模型开始生成前由服务端原子接受并排序；桥接失败时只阻止该次 TokenGame 请求，普通 Codex 工作不受影响。
  - 服务端以请求 ID、行动窗口 ID、单调事件序号、服务端时钟和幂等键裁决一次请求额度、迟到回答与重放。
  - 对手文本视为不可信输入，结构化隔离；官方牌局事实与玩家语言永远分栏呈现。
  - 真人仍通过牌桌 UI 提交官方行动；任何 AI 文本或 Hook 回调都不能改变牌局状态。
  - 当前模型实际生成回答，但不猜测或展示 Hook 未提供的推理强度。
focused_probe: 先建立本地插件骨架、严格同步 Hook、捆绑 stdio 桥、伪权威事件服务和最小 Web 事件视图；验证入口原始文本、提示先于生成、Stop 顺序、取消与重连、隐私金丝雀、服务端过期/幂等以及新会话激活，不实现完整扑克引擎或生产 OAuth。
rejected_or_deferred:
  - Hook 直接调用远端：鉴权归属和失败恢复不清晰，无法复用 MCP 主机管理的认证边界。
  - 上传所有会话内容后服务端过滤：隐私风险不可接受。
  - 仅凭本地 Hook 声称“经 Codex 官方验证”：用户可修改本地插件，不具备远端可验证的来源证明。
  - 首版依赖 Codex 内嵌 MCP UI：宿主支持仍需实机验证，独立 Web 牌桌先行。
  - 独立 OpenAI API 助手：不再是当前会话的实际输出，并增加第二套调用配置。
consequence: 旧架构结论被本决策替代。L0–L2 产品语义不变；TG-L3-CODEX-BRIDGE-SPIKE 可以进入局部、可逆的实机探针，但完整多人牌桌、生产鉴权、内容治理和公开发布仍未获证明。
authority: primary_ai_derived_after_same_session_self_review

## DEC-20260826-012：授权隔离的 Codex 真实宿主探针

metadata:
  date: 2026-08-26
  source: risk_gate
  scope: risk
  status: user_confirmed
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - docs/HOST-PROBE-CHECKLIST.md
    - docs/ACCEPTANCE-EVIDENCE.md
  resulting_changes:
    - doc: PROJECT-PLAN-TREE.md
      change: 解除 TG-L4-CODEX-HOST-INTEGRATION-PROBE 的本地安装风险门，允许执行后按真实证据判断路线。
    - doc: STATUS.md
      change: 将宿主探针从待用户风险决定切换为已授权、待执行。
    - doc: docs/HOST-PROBE-CHECKLIST.md
      change: 记录真实 Codex 宿主安装、Hook/MCP 生命周期和卸载验证结果。
    - doc: docs/ACCEPTANCE-EVIDENCE.md
      change: 增补专用无秘密任务中的宿主级直接执行证据和限制。

question: 是否允许创建仓库内本地 marketplace，安装并信任 TokenGame 插件，在专用无秘密 Codex 任务中执行真实宿主探针，然后卸载插件和 marketplace 并核对残留？
why_it_matters: 当前本地脚本已经证明协议行为，但不能证明 Codex 宿主是否真正加载插件、保留精确入口文本、执行同步 Hook/Stop、暴露 MCP 工具以及支持可逆卸载；安装过程会修改用户级 Codex 配置和插件缓存。
recommended_answer: 允许方案 1，但把修改限制在 TokenGame 本地 marketplace 与插件；只使用合成公开文本和专用无秘密任务，完成后立即卸载并核对配置、缓存、进程和端口残留。
user_answer: 用户回复“1”，接受上述方案。
decision: 授权 Primary 在本轮执行受限的真实 Codex 宿主探针，包括创建仓库内 marketplace、添加该 marketplace、安装和信任已检查的 TokenGame 插件、启动本地回环探针服务、创建专用无秘密任务、运行新的 Codex CLI 会话，以及随后卸载该插件和 marketplace 并核对残留。该授权不包括发布、部署、真实秘密或个人数据、远端生产环境、完整牌桌开发或其他插件变更。
follow_up: 以安装前后的 Codex 插件/marketplace 清单、真实会话事件、权威事件序列、桥接统计和卸载后残留检查作为证据；若宿主合同不兼容，停止在局部修复/回退边界，不绕过到生产或扩大权限。

## DEC-20260826-013：关闭 Codex 宿主探针并转向多人牌桌纵向切片

metadata:
  date: 2026-08-26
  source: primary_ai_executed_evidence
  scope: architecture_route_and_verification
  status: primary_ai_derived
  supersedes: none
  affected_docs:
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - PROJECT-UNDERSTANDING/CODEX-BRIDGE-EVIDENCE.md
    - docs/HOST-PROBE-CHECKLIST.md
    - docs/ACCEPTANCE-EVIDENCE.md

question: 经用户授权的真实 Codex 插件宿主探针是否满足关闭 TG-L3/TG-L4 并推进下一路线的证据门？
facts:
  - 在无秘密专用任务中，Codex 0.145.0 真宿主成功执行了显式公开提示预登记、最终回答发布、普通内容零桥流量、重复/关窗拒绝、PreToolUse、MCP 状态调用和故障回答补交。
  - 插件 Hook 默认不自动受信任；一次性显式信任后运行，符合安全预期。
  - 真宿主故障场景发现 Stop 重入会覆盖原始 pending 回答；加入 stop_hook_active 保护后，原回答得以保留，并增加自动化回归。
  - 当前旧式捆绑 MCP 不自动继承 Hook 的 PLUGIN_DATA；MCP 补交完成权威幂等闭环，但 pending 的即时归档仍需统一状态所有权。
  - Codex exec 刷新曾留下本次 MCP 子进程并占用插件缓存；精确回收本次进程后，插件、测试 marketplace、专用信任配置、缓存、数据、端口和本次进程残留均为零。
  - 最终自动化为 11/11 通过，独立 Web 浏览器 smoke 控制台错误为零。
decision: 将 TG-L3-CODEX-BRIDGE-SPIKE 与 TG-L4-CODEX-HOST-INTEGRATION-PROBE 以 pass_with_notes 关闭，允许路线推进到 TG-L2-PLAYABLE-TABLE 下的首个多人牌桌纵向切片。进入多人权威状态开发前先初始化 Trellis，再定义固定测试桌的一手完整牌局范围与验收合同。
why: 宿主级必需合同已由直接执行而非模拟证明，剩余 PLUGIN_DATA 归档和 MCP 子进程回收问题是明确、可隔离的生命周期缺口，不阻塞选择下一条产品风险路线；但它们也使结果不应标为无条件 pass 或生产就绪。
unchanged_product_semantics:
  - 不修改已确认的 L0-L2 产品语义和三项受保护产品规则。
  - 公开提示仍须先于模型生成进入权威事件，普通 Codex 内容仍为零桥流量，最终官方行动仍由真人提交。
  - 首版仍使用独立 Web 牌桌，不声称 Codex 桌面原生内嵌 UI 已实现。
claim_boundary: 可以声称“Codex 插件宿主聚焦探针通过”；不能声称完整多人牌桌、生产认证、隐私完备证明、不可伪造 Codex 来源、跨平台生命周期或公开发布就绪。
next_route: primary_ai_initialize_trellis_then_define_first_multiplayer_vertical_slice
authority: primary_ai_derived_from_user_authorized_executed_probe

## DEC-20260826-014：确认四席、四个独立测试身份

metadata:
  date: 2026-08-26
  source: trellis_brainstorm
  scope: leaf_acceptance_topology
  status: user_confirmed
  supersedes: none
  affected_docs:
    - .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
    - STATUS.md
  resulting_changes:
    - doc: .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
      change: 将首个多人纵向切片固定为 A/B/C/D 四席、四个独立身份和四份安全玩家投影，并补充相应验收与非目标。
    - doc: STATUS.md
      change: 关闭参与者拓扑待确认项，把下一项收敛问题切换为行动超时规则。

question: 固定测试桌首个切片采用几位参与者，以及其他席位由独立浏览器、受控测试客户端还是服务端脚本扮演？
why_it_matters: 四个独立身份可在一个最小桌型内同时验证多客户端公共状态一致、逐玩家底牌隔离和三人 all-in 边池；同一特权页面切换座位或服务端全知机器人会削弱这些证据。
recommended_answer: 采用四席、四个独立测试身份；人工验收使用隔离浏览器上下文，自动化可替未人工操作的身份经正常接口提交确定性动作，但不实现智能机器人。
user_answer: 用户回复“1”，接受推荐方案。
decision: 首切片固定 A、B、C、D 四席。每席拥有独立身份、独立连接视图和独立权限投影；测试驱动器可以控制部分席位，但必须使用与真人相同的动作接口，且不得依赖其他席位底牌或牌堆秘密。该选择不要求机器人策略、服务端代打或全知调试客户端。
follow_up: 在当前 Trellis PRD 中以四身份投影和三人边池场景作为验收边界。本决定属于已确认 L0-L2 下的 L3 验收叶选择，不修改受保护产品语义，也不需要重绑 `PROJECT-PLAN-TREE.md`；原拟继续询问行动超时，随后由 DEC-20260826-015 按用户纠正与成熟规则研究直接收敛。

## DEC-20260826-015：采用成熟德州扑克规则基线

metadata:
  date: 2026-08-26
  source: user_correction_plus_primary_research
  scope: rules_baseline_and_requirements_process
  status: user_directed_primary_derived
  supersedes: DEC-20260826-014（仅替代其行动超时待询问项）
  affected_docs:
    - .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
    - .trellis/tasks/08-26-multiplayer-vertical-slice/research/mature-online-poker-rules-baseline.md
    - STATUS.md
  resulting_changes:
    - doc: .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
      change: 删除行动超时的用户选择题，改为成熟规则来源层级、标准 check/fold 超时结果与规则符合性验收。
    - doc: .trellis/tasks/08-26-multiplayer-vertical-slice/research/mature-online-poker-rules-baseline.md
      change: 持久化 PokerStars、Poker TDA 与 GGPoker 官方规则的适用范围和首切片映射。
    - doc: STATUS.md
      change: 将下一步切换为完整 PRD 的最终确认。

question: 标准玩家行动与线上牌桌行为是否需要由用户逐项重新设计？
user_answer: 用户指出网上已有大量成熟参考，TokenGame 只是 Codex 内的德州扑克，不应重新设计德扑玩法。
facts:
  - PokerStars 官方规则明确了两张底牌、四轮下注、合法动作、最小下注/加注、平池和弃牌获胜不必亮牌。
  - PokerStars 规则帮助与 Poker TDA 2024 覆盖短额 all-in 不重开、主池/边池资格和摊牌等边界。
  - PokerStars 与 GGPoker 的线上赛事规则都采用面对下注超时自动弃牌、无需跟注时允许自动过牌。
  - 各平台的 time bank 和断线额外时间不同，因此具体秒数不是唯一的德州扑克规则。
decision: 不再把可由成熟资料推导的标准牌局行为作为用户偏好题。采用“TokenGame 已确认特例 > 标准无限注德州扑克 > 成熟线上牌室机制 > 有记录的本地裁决”的来源层级；首切片超时采用无需跟注则自动 check、面对下注则自动 fold，持续时间由桌配置提供。任何本地偏离都必须记录来源冲突、ADR 和符合性测试。
why: 这样既避免无意义地重造玩法，也避免把某一牌室的运营参数误称为普遍德扑规则。用户裁决集中在 Codex 公开 AI、隐私、社交互动和其他真正的产品差异。
follow_up: 以收敛后的完整 PRD 请求一次最终确认；确认后直接进入 Trellis 实现准备，不再询问标准德州扑克细节。

## DEC-20260826-016：公开人机对话改为座位旁聊天气泡

metadata:
  date: 2026-08-26
  source: user_interruption
  scope: ux_acceptance
  status: user_confirmed
  supersedes: none
  affected_docs:
    - .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
    - STATUS.md
    - progress.md
  resulting_changes:
    - doc: .trellis/tasks/08-26-multiplayer-vertical-slice/prd.md
      change: 新增四席座位旁 AI、公开 prompt/answer 气泡、生成中状态、最近一组与完整历史分层的验收合同。
    - doc: STATUS.md
      change: 将用户体验验收保持为开放，并把当前修正目标切换为座位旁 AI 对话气泡。
    - doc: progress.md
      change: 记录当前 UI 验收发现、隐私边界与实现策略。

question: 当前全局 AI 流程卡片是否足以表现 TokenGame 的公开人机博弈体验？
why_it_matters: 全局侧栏能解释协议，但不能让对手直观看出是哪位玩家在和自己的 AI 交谈，也弱化了玩家与 AI 组合的角色感。
user_answer: 用户表示当前牌局“可以”，但希望 AI 助手位于玩家旁边，玩家与 AI 的谈话以聊天气泡形式公开。
decision: 在四个玩家座位旁分别显示 AI 同伴，并把服务端已经接纳的本局公开 prompt 与匹配 answer 渲染成来源明确的玩家/AI 聊天气泡。普通 Codex 会话不公开；桌边仅保留每席最近一组，完整历史继续留在公开事件流。当前牌局机制获得认可，但本切片的用户体验验收在该修正完成并重新体验前不关闭。
follow_up: 该决定是已确认 L2 公开 AI 语义下的可逆 UI/投影修正，不修改牌局规则、公开时序或隐私合同；实现后重跑四浏览器场景并重新请求用户体验确认。
implementation_status: ai_verified_user_reacceptance_pending
implementation_evidence: 四席 AI、生成中与回答气泡、actor/request 配对负例、桌面/窄屏布局、87/87 完整事件流及三种完整牌局已通过四窗口复验；用户重新体验确认仍未发生。

## DEC-20260827-017：候选——根目标改为宿主中立

metadata:
  date: 2026-08-27
  source: advisor_question
  scope: root_goal
  status: user_confirmed
  supersedes: DEC-20260825-001
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-20260827.md
      change: 将已展示的 L0 宿主中立候选登记为已确认；L1、L2 与规则阶段不继承本次确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 将已验证的宿主中立 L0 后继提升为当前根合同，保留旧 Codex 专属合同为可审计历史，并把恢复边界推进到待确认 L1。
    - doc: STATUS.md
      change: 将语义对齐阶段推进到 L1 宿主入口路线二选一，继续暂停受影响产品实现。
    - doc: .trellis/tasks/08-26-public-ai-table-talk/prd.md
      change: 记录 L0 已确认、L1 尚待选择的分阶段 Route Rebase 状态。

question: TokenGame 的根目标是否从“为 Codex 用户提供”改为面向受支持 AI 工作宿主的一套宿主中立产品，并把 Codex 与 Claude 作为首批目标宿主？
why_it_matters: 如果 L0 仍定义为 Codex 专属，Claude 入口只能暗中改变下层语义或形成第二套产品；如果直接要求两个适配器同时完成，又会无必要地扩大当前 MVP。
recommended_answer: 采用宿主中立 L0，但允许各宿主适配器分阶段交付；共享牌局权威、公开人机博弈和安全边界不得因宿主适配而降级。
user_answer: 用户回复“1”，只确认 `docs/SEMANTIC-CONFIRMATION-20260827.md` 完整展示的 L0“宿主中立 TokenGame”语义。
decision: 采用 SC-TG-L0-ROOT-20260827-B 作为 TG-L0-PRODUCT 的当前宿主中立根合同，权限为 user_confirmed；DEC-20260825-001 与 SC-TG-L0-ROOT-20260825-A 转为已替代历史。本决策不确认任何 L1、L2、U7、产品规则、技术实现或交付状态。
follow_up: 进入 L1 宿主入口路线二选一；只有下一份 L1 确认包获得精确选择并通过独立合同校验后，才可继续三个 L2 章程。

semantic_contract:
  contract_id: SC-TG-L0-ROOT-20260827-B
  node_id: TG-L0-PRODUCT
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:72f84db2d6965f8a3f3e0a6deb1657a37c477d65d65cddc6bbaf88598e74b7d6
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L0-ROOT-20260827-B",
  "node_id": "TG-L0-PRODUCT",
  "semantic_level": "L0",
  "parent_node_id": null,
  "scope": "current_mvp",
  "meaning": {
    "goal": "为使用受支持 AI 工作宿主的用户提供一种 AI 原生的多人竞技游戏体验：真人与自己的会话 AI 共同参赛，关键赛时人机互动成为其他玩家可观察、判断、利用或反向误导的信息，使使用 AI 本身从隐蔽辅助转化为公开博弈的一部分。",
    "responsibility": "定义一个宿主中立的 TokenGame 产品，而不是分别制作互不兼容的 Codex 游戏和 Claude 游戏；共同的牌局权威、公开人机博弈和安全边界属于产品核心，各宿主只负责把自己的真实会话 AI 与交互能力接入同一套核心。",
    "included": [
      "用户可从受支持的 AI 工作宿主进入 TokenGame；首批目标宿主包括 Codex 与 Claude，具体适配器可以分阶段交付",
      "每名真人使用自己当前游戏会话实际采用的模型、推理配置和可用工具作为 AI 助手，不要求再单独配置第二套模型 API",
      "关键赛时人机互动能够被对手观察，并成为判断、表演、欺骗和反欺骗的素材",
      "不同宿主的玩家最终可以进入同一场中立权威对局并遵守相同的公开交流规则，而不由任一玩家宿主掌握牌堆、对手底牌或结算权",
      "先以德州扑克验证核心体验，并为以后扩展其他不同信息结构的游戏保留产品空间"
    ],
    "excluded": [
      "不把某一宿主特有的主输入框、自动化接口、插件形态或页面布局规定为 TokenGame 唯一产品形态",
      "当前 MVP 不要求 Codex 与 Claude 两个适配器同时完成，也不要求立即提供跨宿主公开大厅、公平匹配或正式账户",
      "当前阶段不转移、不下注真实 API Token、模型额度、法币或其他可兑现资产",
      "不把私下禁止玩家使用 AI 作为公平性的主要基础，也不把只有自己可见的胜率助手当作核心产品"
    ],
    "user_visible_result": "用户得到的是同一个 TokenGame：无论从哪一个受支持宿主进入，都能带着该会话的真实 AI 参与可信牌局，并把人机表达、公开指令和心理干扰变成对手可利用的比赛信息；宿主界面可以适配，但不能悄悄削弱已确认的核心功能。",
    "relationships": [
      "上游由各宿主适配器负责安装、授权、绑定当前游戏会话和提供该宿主能够可靠实现的交互形态",
      "核心由宿主中立的房间、牌桌、隐藏信息边界和公开交流规则推进比赛，宿主 AI 不拥有官方牌局事实",
      "下游是局内社交反馈、复盘、公开大厅与匹配，以及未来扩展到其他 AI 原生竞技游戏"
    ],
    "ideal_final_form": "成为可从多种 AI 工作宿主自然进入的 AI 原生多人游戏平台，Codex、Claude 及以后兼容宿主的玩家能够在同一规则与权威边界下对战；不同用户和模型形成可辨认的竞技风格，而平台不因宿主不同分裂成多套核心。",
    "current_mvp_boundary": "只交付一个使用不可兑现测试筹码、能够完成真人多人对局的德州扑克模式；以临时私人房验证共同核心，允许宿主适配器按顺序完成，但率先交付的宿主不得把房间身份、牌桌规则或隐藏信息边界定义为该宿主专属。当前不承诺两个宿主同时可用、跨宿主公开匹配、真实 Token 经济、多游戏大厅、赛事体系或复杂商业化。",
    "expected_scenario": "玩家 A 从 Codex 游戏任务进入临时牌桌，玩家 B 从 Claude 的 TokenGame 入口进入同一房间；两人的实际会话 AI 只获得各自有权看到的牌局信息，人机对话按相同桌规公开，所有官方动作和结算仍由同一个中立权威服务裁决。首个 MVP 可以先只跑通其中一个宿主，但共享核心不能因此写死为该宿主专用。",
    "plausible_but_wrong": "分别复制一套 Codex 版和一套 Claude 版德州扑克，让两边使用不同的公开规则、牌局协议或数据边界；或者只在各自宿主里提供私有胜率助手。它们可能都能运行，却没有形成同一个以公开人机博弈为核心、可跨宿主演进的 TokenGame。"
  },
  "protected_product_rules": []
}
```

## DEC-20260827-018：候选——L1 宿主入口结构

metadata:
  date: 2026-08-27
  source: advisor_question
  scope: mvp
  status: user_confirmed
  supersedes: DEC-20260825-002
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-L1-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-L1-20260827.md
      change: 将方案 1 的共享宿主中立入口登记为已确认；方案 2 未被选择，L2 与规则不继承本次确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 以 TG-L1-HOST-ENTRY 替代旧 TG-L1-CODEX-ENTRY 作为当前入口域，并把下一用户决策推进到首个 L2 章程。
    - doc: STATUS.md
      change: 将当前语义阶段推进到 TG-L2-SESSION-LAUNCH 后继章程确认。
    - doc: .trellis/tasks/08-26-public-ai-table-talk/prd.md
      change: 记录 L1 已确认、首个 L2 尚待确认的 Route Rebase 状态。

question: TokenGame 应只有一个宿主中立入口能力域，让 Codex、Claude 成为其下适配；还是保留 Codex 入口并新增并列的 Claude 入口能力域？
why_it_matters: 两者都能接入同一个牌桌，但前者让共同身份、恢复和隐私说明天然只有一份；后者允许每个宿主入口长期独立演进，也会增加语义重复、维护成本和分裂风险。
recommended_answer: 选择共享宿主中立入口。宿主差异主要是下层安装、输入和 UI 适配，不值得为每个宿主复制一个 L1 产品能力域。
user_answer: 用户回复“1”，只确认 `docs/SEMANTIC-CONFIRMATION-L1-20260827.md` 完整展示的方案 1“共享宿主中立入口”。
decision: 采用 SC-TG-L1-HOST-ENTRY-20260827-A 作为 TG-L1-HOST-ENTRY 的当前 L1 合同，权限为 user_confirmed；DEC-20260825-002 与 SC-TG-L1-CODEX-ENTRY-20260825-A 转为已替代历史。方案 2 未被选择。本决策不确认任何 L2、U7、产品规则、宿主能力、技术实现或交付状态。
follow_up: 进入 TG-L2-SESSION-LAUNCH 的宿主中立后继章程确认；只有该 L2 的完整预构建 payload 获得独立精确确认并通过合同校验后，才可进入其规则分类或后续 L2。

semantic_contract:
  contract_id: SC-TG-L1-HOST-ENTRY-20260827-A
  node_id: TG-L1-HOST-ENTRY
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:2bb9530f2b11cc081305279962c3ea1ec15339e5be41812c3ae3ede230a20160
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L1-HOST-ENTRY-20260827-A",
  "node_id": "TG-L1-HOST-ENTRY",
  "semantic_level": "L1",
  "parent_node_id": "TG-L0-PRODUCT",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让用户能够从任一受支持的 AI 工作宿主自然进入同一个 TokenGame，把当前游戏会话实际使用的 AI 与一个宿主中立的玩家会话连接起来，并进入或恢复后续牌桌，而不要求另配一套模型 API。",
    "responsibility": "承担产品主链中统一入口与会话承接责任：各宿主适配器分别处理本宿主可靠的安装、授权和交互形态，共享入口则向后续牌桌交付含义一致的玩家身份、游戏会话和 AI 能力边界；它不决定牌局规则或公开交流规则。",
    "included": [
      "允许 Codex、Claude 及以后受支持宿主通过各自可靠的交互形态接入同一个 TokenGame，适配器可以分阶段交付",
      "在用户明确允许后安装或启用 TokenGame，并把当前游戏会话与玩家的参赛身份显式绑定",
      "使用该游戏会话实际采用的模型、推理配置和可用工具作为 AI 能力来源，不要求平台验证模型提供商身份，也不要求用户另填模型 API",
      "清楚显示当前游戏、AI 参赛、房间连接和恢复状态，并为中断后的继续游戏提供入口",
      "为所有宿主使用同一套玩家身份、房间归属和恢复含义，使后来加入的宿主不需要重做牌桌核心"
    ],
    "excluded": [
      "不要求各宿主使用相同的输入框、控件、页面布局或自动化接口",
      "不承担德州扑克状态裁决、隐藏信息保护，也不决定哪些赛时内容公开",
      "不为每个宿主建立互不兼容的账户、房间命名空间或独立牌局核心",
      "当前 MVP 不要求两个宿主适配器同时完成，也不承诺跨设备同步、公开匹配或应用商店分发"
    ],
    "user_visible_result": "用户无论从哪个已经受支持的宿主进入，都能用少量明确操作启用同一个 TokenGame，带上当前游戏会话真实使用的 AI，看到自己是否已连接或可恢复牌桌，而不必重新配置另一套 AI 客户端。",
    "relationships": [
      "上游依赖用户对安装、联网和会话能力的明确授权，以及各宿主能够可靠提供的接入能力",
      "向可信实时牌局能力提供宿主中立的玩家会话、加入或恢复请求和明确的身份归属",
      "向公开人机博弈能力提供经过边界控制的当前会话 AI 入口；宿主特有输入形态由后续章程适配"
    ],
    "ideal_final_form": "形成一条稳定的 TokenGame 宿主入口主链：玩家可以选择受支持的 AI 工作宿主而不更换游戏身份或进入另一套牌局核心，各宿主的进入体验保持自然，但共享状态、隐私说明和恢复结果保持一致。",
    "current_mvp_boundary": "先让至少一个宿主适配器完成显式安装或启用、绑定一个当前游戏会话、开启或关闭 AI 助手、连接或恢复一个临时私人德州牌桌；另一个宿主可以稍后接入，但玩家身份、房间归属和恢复含义不得写死为首个宿主专属。",
    "expected_scenario": "玩家 A 在 Codex 中启用 TokenGame，玩家 B 在 Claude 中通过该宿主可靠入口启用同一游戏；两人各自绑定当前游戏会话并加入同一个私人房。即使首个 MVP 只先交付 Codex 入口，后来增加 Claude 时也沿用同一玩家与房间含义，不重做牌桌核心。",
    "plausible_but_wrong": "分别制作 Codex TokenGame 和 Claude TokenGame，两边各有自己的玩家身份、房间和恢复规则；它们都能打开牌桌，却无法自然进入同一场比赛，最终形成两套名称相同但互不兼容的产品。"
  },
  "protected_product_rules": []
}
```

## DEC-20260827-019：确认宿主中立游戏会话与座位恢复章程

metadata:
  date: 2026-08-27
  source: advisor_question
  scope: feature
  status: user_confirmed
  supersedes: DEC-20260825-005
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-L2-SESSION-LAUNCH-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-L2-SESSION-LAUNCH-20260827.md
      change: 将完整展示的 TG-L2-SESSION-LAUNCH 宿主中立后继章程登记为已确认；产品规则不继承本次确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 将 TG-L2-SESSION-LAUNCH 后继提升为当前合同，并把下一用户决策推进到第二个 L2 章程。
    - doc: STATUS.md
      change: 将当前语义阶段推进到 TG-L2-PLAYABLE-TABLE 后继章程确认。
    - doc: .trellis/tasks/08-26-public-ai-table-talk/prd.md
      change: 记录第一个 L2 已确认、第二个 L2 尚待确认的 Route Rebase 状态。

question: 游戏会话启动是否应扩展为宿主中立的私人房创建或加入、房间与座位归属，以及普通中断后回到原座位的完整步骤，同时允许各宿主采用不同可靠入口？
why_it_matters: 旧章程只覆盖单个 Codex 会话的启用和恢复入口，不能定义跨宿主玩家是否进入同一房间、是否拥有稳定座位，也不能覆盖 Claude 可能无法复用 Codex 主输入框行为的现实。
recommended_answer: 确认宿主中立后继章程，把用户可见的授权、当前会话 AI、临时私人房、座位归属、状态和恢复结果统一起来；凭据字段、存储方式、具体 UI 与接口继续由后续规则分类和专业实现决定。
user_answer: 用户回复“1”，只确认 `docs/SEMANTIC-CONFIRMATION-L2-SESSION-LAUNCH-20260827.md` 完整展示的宿主中立游戏会话与座位恢复章程。
decision: 采用 SC-TG-L2-SESSION-LAUNCH-20260827-B 作为 TG-L2-SESSION-LAUNCH 的当前 L2 章程，权限为 user_confirmed；DEC-20260825-005 与 SC-TG-L2-SESSION-LAUNCH-20260825-A 转为已替代历史。本决策不确认席位或恢复凭据规则、U7、公开 AI、验收规则、实现规则、宿主能力或交付状态。
follow_up: 按既定分阶段顺序进入第二个 L2“完整可玩牌桌”后继章程；三个 L2 均各自确认后，才进入产品规则分类与 supersede 链。

semantic_contract:
  contract_id: SC-TG-L2-SESSION-LAUNCH-20260827-B
  node_id: TG-L2-SESSION-LAUNCH
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:b122280d82879e0094793b9cfffedabfb9aa0139647c704f42c2246af754f45f
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-SESSION-LAUNCH-20260827-B",
  "node_id": "TG-L2-SESSION-LAUNCH",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-HOST-ENTRY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让用户在任一已经受支持的 AI 工作宿主中，经明确授权把当前游戏会话的 AI 连接到一个宿主中立的玩家游戏会话，创建或加入临时私人德州房，并在普通中断后回到原房间与座位。",
    "responsibility": "作为共享宿主入口下的第一个完整步骤，把尚未启用或尚未入房的用户带到可进入权威牌桌的就绪状态；负责授权说明、当前会话 AI 绑定、临时私人房创建或加入、连接与失败状态、座位归属和恢复入口，同时允许宿主采用各自可靠的交互形态，但不裁决牌局或决定赛时交流规则。",
    "included": [
      "说明即将启用的游戏能力及其需要的联网、文件和会话权限，并在安装、联网或绑定当前会话前取得用户明确允许",
      "允许用户开启或关闭 AI 助手与德州扑克模式，并明确绑定当前游戏会话实际采用的模型、推理配置和可用工具，而不要求另填模型 API",
      "创建一个临时私人房或通过邀请加入该房间，并把当前玩家游戏会话绑定到可识别的房间与座位归属",
      "持续显示游戏是否可用、AI 来源、房间与座位、连接是等待、成功、失败、降级还是可恢复状态，并给出可理解的下一步",
      "在宿主任务、页面或网络发生普通中断后，让玩家恢复原游戏会话、原房间和原座位，而不是静默建立第二个身份或重复完整安装",
      "允许不同宿主使用其可靠的命令、状态卡片、内嵌界面或受控跳转完成同一用户结果，不要求主输入框行为、控件或自动化能力完全一致"
    ],
    "excluded": [
      "不在未经允许时安装、联网、绑定会话或持续运行游戏能力，也不读取或发送与本局无关的项目文件、历史会话或系统提示内容",
      "不提供公开大厅、自动匹配、正式账户、跨设备同步或跨项目身份迁移",
      "不裁决发牌、下注、隐藏信息或胜负，也不决定哪些玩家与 AI 内容公开、私密、迟到或可主动发送",
      "不把席位凭据的字段、存储目录、MCP 接口、URL 形式或具体页面布局冻结为产品语义；这些实现必须在后续安全规则和证据边界内选择",
      "当前 MVP 不要求 Codex 与 Claude 两个适配器同时完成，也不保证所有宿主拥有相同输入面或自动唤醒能力"
    ],
    "user_visible_result": "用户能够清楚完成授权、绑定当前会话 AI、创建或加入临时私人房并进入自己的座位；过程中始终知道 AI 来源、房间与连接状态，普通中断后能够回到原座位。不同宿主的操作形式可以不同，但不会把玩家带进另一套身份、房间或牌局核心。",
    "relationships": [
      "上游从 TG-L1-HOST-ENTRY 接收已经获得用户允许的宿主适配器、当前游戏会话和宿主中立玩家身份",
      "成功后向可信实时牌局能力提交创建、加入或恢复请求，以及可识别的房间、座位归属和玩家游戏会话",
      "向公开人机博弈能力提供仅限当前游戏会话、经过边界控制的 AI 参赛入口；具体公开范围与主动发言能力由后续独立章程和规则决定"
    ],
    "ideal_final_form": "形成跨宿主一致的游戏会话与恢复语义：玩家可以在各宿主最自然的入口中看到同样可信的身份、房间、座位、AI 来源和恢复结果；新增宿主只需适配交互方式，不需要重做账户、房间或牌桌核心。",
    "current_mvp_boundary": "先让至少一个宿主适配器完成一次显式启用、绑定当前会话 AI、创建或加入一个临时私人德州房、显示连接状态，并在短暂任务或网络中断后恢复原座位；另一个宿主可以稍后接入。当前不交付公开大厅、自动匹配、正式账户、跨设备恢复或统一的宿主输入界面。",
    "expected_scenario": "玩家 A 在 Codex 中允许并启用 TokenGame，创建临时私人房后把邀请交给玩家 B；玩家 B 可在已经支持时从 Claude 的可靠入口加入。两边都显示各自的当前会话 AI 来源、同一个房间和各自座位。B 短暂关闭任务或断网后重新进入，系统把 B 带回原座位而不是创建新玩家。首个 MVP 即使只先支持 Codex，也使用同一套房间、座位和恢复含义，为以后接入 Claude 保留兼容路径。",
    "plausible_but_wrong": "为每个宿主做一个看似能启动游戏的入口，但它们使用不同房间命名空间或独立玩家身份；页面关闭后只能重新加入并获得新座位，或者要求用户重新配置另一套 AI。这样的入口能打开界面，却没有建立可跨宿主演进、可恢复的同一个 TokenGame 游戏会话。"
  },
  "protected_product_rules": []
}
```

## DEC-20260827-020：确认宿主中立临时私人牌桌章程

metadata:
  date: 2026-08-27
  source: user_direct
  scope: feature
  status: superseded
  supersedes: DEC-20260825-008
  superseded_by: DEC-20260827-022
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-L2-PLAYABLE-TABLE-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
    - .trellis/tasks/08-26-public-ai-table-talk/research/l2-playable-table-verification-20260827.json
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-L2-PLAYABLE-TABLE-20260827.md
      change: 将此前完整展示且未改动的 TG-L2-PLAYABLE-TABLE 宿主中立临时私人牌桌后继章程标记为用户已确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 把 TG-L2-PLAYABLE-TABLE 当前指针提升到已验证后继，并把下一用户决策停在公开座位 AI 交流章程。

question: 完整可玩牌桌是否应从“搜索公开测试桌”改为两至四名真人通过邀请进入同一中立权威临时私人桌，并明确真人结构化动作、隐藏信息隔离和宿主无关的唯一结算？
why_it_matters: 旧章程明确不承诺私人房，与当前 MVP 路线直接冲突；如果仍让各宿主或邀请创建者掌握牌堆、动作或结算，就无法验证同一个 TokenGame 多人核心。
recommended_answer: 确认宿主中立临时私人牌桌后继章程，保留成熟标准德扑裁决，把具体盲注、计时、掉线、亮牌和界面参数留到规则分类或专业实现阶段。
user_answer: 用户回复“1”，精确确认此前完整展示、摘要为 sha256:fb692a1879e13fa440855402f6bf9069d5ec6d3e74c3f23e056ed58f1b2f4d0c 的第二个 L2 章程；不确认亮牌、具体行动计时、掉线默认动作、恢复时限、公开 AI、验收或实现规则。
decision: 采用 SC-TG-L2-PLAYABLE-TABLE-20260827-C 作为 TG-L2-PLAYABLE-TABLE 当前章程，权限为 user_confirmed，并替代 DEC-20260825-008。旧亮牌规则只保留为历史权威证据，不自动继承、删除或修改；其他 L2、产品规则、实现和宿主能力也不继承本次确认。
follow_up: 独立展示并确认第三个 L2“公开座位 AI 交流”后继章程；只有三个 L2 均完成确认，才进入产品规则分类与 supersede 链。

semantic_contract:
  contract_id: SC-TG-L2-PLAYABLE-TABLE-20260827-C
  node_id: TG-L2-PLAYABLE-TABLE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:fb692a1879e13fa440855402f6bf9069d5ec6d3e74c3f23e056ed58f1b2f4d0c
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PLAYABLE-TABLE-20260827-C",
  "node_id": "TG-L2-PLAYABLE-TABLE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-LIVE-TABLE",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让已经取得房间与座位归属的两至四名真人，在同一中立权威的临时私人牌桌上，从等待开局连续完成标准无限注德州扑克手牌，并获得一致的私有信息、公共状态、合法行动与结算。",
    "responsibility": "作为可信实时牌局能力的完整可玩闭环，接收宿主中立的玩家会话与座位归属，唯一裁决牌堆、底牌、公共牌、行动顺序、下注、底池和胜负；把玩家与 AI 的语言表达同官方动作严格分开，并向公开人机博弈能力提供经过席位权限裁剪的可信牌局上下文。",
    "included": [
      "让受邀玩家进入同一张最多四席的临时私人牌桌，显示等待、准备、参与、暂离、掉线和结算等可理解状态，至少两名可参与玩家即可开始",
      "由中立权威为每手牌唯一生成并保护底牌，按标准无限注德州扑克推进盲注、公共牌、下注街、行动顺序和合法金额范围",
      "在每次状态变化后向所有玩家同步一致的公共事实，同时只向各席显示其有权获得的底牌、合法行动和私有状态",
      "由真人通过明确的牌桌交互提交 fold、check、call、bet、raise 或 all-in 等结构化官方动作，并由权威服务按最新状态重新校验；聊天和 AI 话术没有动作效力",
      "完成弃牌结束、标准摊牌、主池与必要边池、筹码变化和胜负结算，并向玩家解释关键结果",
      "在行动超时、短暂断线、玩家暂离或客户端重连时继续维持唯一牌局事实，不让单个宿主或邀请创建者成为牌堆、对手底牌或结算权威"
    ],
    "excluded": [
      "不把玩家聊天、AI 声称的手牌、胜率、建议或表演内容当作官方牌局事实或动作",
      "不负责决定人机内容何时公开、何时私密、能否迟到发布或能否由 AI 主动发言",
      "不提供公开大厅、自动匹配、正式账户、排名、长期战绩、跨房间筹码账户或好友社交系统",
      "不涉及真实价值筹码、充值提现、锦标赛、观战广播、多种扑克变体或通用游戏规则引擎",
      "本章程不锁定具体盲注、起始筹码、行动秒数、恢复时限、默认超时动作、亮牌策略或界面控件；其中改变玩家体验的规则在后续规则阶段确认，其余参数与实现由 Primary 在已确认边界内设计"
    ],
    "user_visible_result": "玩家能够从同一临时私人房的等待状态进入真实多人牌局，始终知道谁在参与、轮到谁、自己可采取什么官方动作、公共牌和底池如何变化、自己能看到什么以及一手牌为何这样结算；不同宿主或客户端不会形成互相矛盾的牌局，任何话术都不能暗中替玩家执行动作。",
    "relationships": [
      "从 TG-L2-SESSION-LAUNCH 接收已授权的玩家游戏会话、临时房间、座位归属以及创建、加入或恢复请求",
      "向 TG-L2-PUBLIC-AI-EXCHANGE 提供每个玩家依法可见的牌局事实、行动窗口、事件顺序和公开结算，但不提供对手底牌或服务端秘密",
      "接收真人明确提交的结构化牌局动作，将合法结果、异常、等待状态和结算作为权威事件返回给所有玩家界面"
    ],
    "ideal_final_form": "形成与宿主界面解耦的可信实时牌桌核心：Codex、Claude 及以后宿主的玩家都连接同一份权威比赛现实，网络波动和客户端差异不会分叉状态；未来公开匹配只需产生兼容的房间与座位归属，不必重写德州扑克裁决、隐藏信息或 AI 上下文边界。",
    "current_mvp_boundary": "只交付一张最多四席、至少两名真人可开始的临时私人无限注德州牌桌，使用不可兑现测试筹码，支持等待与准备、连续手牌、真人结构化动作、基础行动计时、掉线状态、短暂恢复和完整结算。当前不交付公开大厅、自动匹配、正式账户、长期筹码经济、观战或 AI 自主提交官方动作。",
    "expected_scenario": "玩家 A 创建临时房并邀请 B、C；三人可以从不同已支持宿主进入同一牌桌并准备。权威服务分别发送各自底牌，按顺序接受过牌、下注、跟注、加注、弃牌或全押，推进公共牌并完成主池或边池结算。某席短暂断线后看到的仍是同一手牌当前状态；A 即使创建了邀请，也不能查看 B、C 底牌或修改结算。",
    "plausible_but_wrong": "每个宿主各自在本地发牌和推演状态，或让创建邀请的玩家设备承担网络房主和牌堆权威；画面可能都像扑克，但并发、断线或恶意客户端会产生不同底牌与结算。另一种错误是让聊天中的“all in”直接执行下注，使语言博弈绕过真人动作与权威校验。"
  },
  "protected_product_rules": []
}
```

## DEC-20260827-021：确认宿主中立公开座位 AI 交流章程

metadata:
  date: 2026-08-27
  source: user_direct
  scope: feature
  status: superseded
  supersedes: DEC-20260825-009
  superseded_by: DEC-20260827-023
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-L2-PUBLIC-AI-EXCHANGE-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
    - .trellis/tasks/08-26-public-ai-table-talk/research/l2-public-ai-exchange-verification-20260827.json
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-L2-PUBLIC-AI-EXCHANGE-20260827.md
      change: 将此前完整展示且未改动的 TG-L2-PUBLIC-AI-EXCHANGE 宿主中立公开座位 AI 后继章程标记为用户已确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 把 TG-L2-PUBLIC-AI-EXCHANGE 当前指针提升到已验证后继，完成三个 L2 的章程确认并进入产品规则分类。

question: 公开 AI 交换是否应从“真人主动询问、AI 被动回答”升级为每席唯一当前会话 AI 与真人成组显示，并允许 AI 依据可审计桌内事件选择沉默、回答或主动公开发言，同时保持默认公开范围、隐藏信息和话术无动作效力的跨宿主一致性？
why_it_matters: 事件驱动主动座位 AI 是 TokenGame 区别于普通德扑聊天框和外挂胜率工具的核心；但 Codex 与 Claude 都尚未验证主动唤醒，如果把被动问答静默当成等价实现，会直接改变用户已表达的产品体验。
recommended_answer: 确认宿主中立公开座位 AI 后继章程；冻结一席一 AI、座位旁上下文气泡、规定游戏范围默认公开、回合内外玩家发言、AI 可沉默/回答/主动发言、隐藏信息隔离和语言无动作效力，把次数、字数、冷却、迟到、屏蔽、私密频道与宿主技术留到规则或实现阶段。
user_answer: 用户回复“1”，精确确认此前完整展示、摘要为 sha256:90015efee0fe4f7d20947adff61c37c281a5d56f8ebaf3fe3c01f170b7c89e3f 的第三个 L2 章程；随后说明后续 L2 可认可，并把原因概括为从 Codex 单宿主扩展到多宿主。
decision: 采用 SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-C 作为 TG-L2-PUBLIC-AI-EXCHANGE 当前章程，权限为 user_confirmed，并替代 DEC-20260825-009。用户的概括作为理解说明保留，但本次后继还明确加入事件驱动主动发言，并与已单独确认的临时私人房路线共同构成语义变化；因此不把该说明扩张为未展示的未来 L2、规则或实现的预授权。
follow_up: 三个当前 MVP L2 章程已经分别确认并完成内容寻址绑定。下一阶段只分类并完整展示受保护产品规则及其 supersede 链；旧公开时序规则、配额、字数、时长、迟到、屏蔽、私密对话、AI 托管、市场、公平场、信用、验收、实现和宿主能力均不由本次确认自动继承或完成。

semantic_contract:
  contract_id: SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-C
  node_id: TG-L2-PUBLIC-AI-EXCHANGE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:90015efee0fe4f7d20947adff61c37c281a5d56f8ebaf3fe3c01f170b7c89e3f
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-C",
  "node_id": "TG-L2-PUBLIC-AI-EXCHANGE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-PUBLIC-AI-PLAY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让牌桌中的每名真人与自己唯一的当前游戏会话 AI 形成可辨认的座位搭档，把规定游戏范围内的玩家发言、AI 回答和由可审计牌局事件触发的 AI 主动表达，以带身份、牌局上下文和时序的公开聊天气泡呈现给全桌，使语言误导、判断与社交反应成为与标准德州扑克并行的核心博弈。",
    "responsibility": "把宿主中立的当前会话 AI 与可信牌桌连接成公开人机博弈闭环：只向每席 AI 提供该玩家依法可见且与本局相关的上下文，按座位、说话者、来源和时机发布规定范围内的人机表达，允许 AI 在相关事件后选择保持沉默或公开发言，同时把官方牌局事实、真人结构化动作、私有信息和宿主无关内容严格隔离。各宿主可采用不同可靠交互形态，但不得改变默认公开范围、隐藏信息边界、主动发言含义或话术无扑克动作效力。",
    "included": [
      "在每个真人座位旁显示其唯一当前游戏会话 AI，以可区分但成组的玩家与 AI 聊天气泡保留桌内对话上下文",
      "允许当前行动者和非当前行动者在牌局允许的时点发送游戏范围内的公开文字；同席 AI 可以回答、保持沉默，或依据与该席相关且可审计的牌局与公开聊天事件主动公开发言",
      "把当前 MVP 中经 TokenGame 明确绑定的桌内人机交流默认视为 TABLE_PUBLIC，并让参与者在发送前理解该边界；普通宿主任务、历史对话和未进入游戏范围的内容不自动公开",
      "只向 AI 提供该席可见的底牌与私有状态、全桌公共牌局事实和获准公开聊天，不提供对手底牌、服务端秘密或无关宿主上下文",
      "允许公开表达包含真实分析、选择性措辞、诈唬、嘲讽、施压、角色化人设和对他人话术的反应，同时让其他玩家能够据此判断、误判或选择不看相关内容",
      "为每条公开表达绑定座位、说话者类型、来源事件、牌局或阶段引用和可复盘顺序，并以可理解状态呈现 AI 思考、迟到、失败、关闭或降级；任何表达都不能直接提交或改变官方牌局动作"
    ],
    "excluded": [
      "不镜像整个 Codex、Claude 或其他宿主会话，不公开系统提示词、隐藏推理、项目文件、凭据、长期调教资料、历史无关对话或其他私人内容",
      "不把玩家或 AI 的自然语言当作官方手牌、公共牌、底池、行动或结算，也不允许一句“all in”绕过真人牌桌控件与权威校验执行动作",
      "不承诺检测、禁止或加密证明玩家在 TokenGame 之外使用的 AI、计算器、通信工具、真实模型来源或推理强度",
      "当前 MVP 不提供 OWNER_PRIVATE 私密对话、跨局记忆学习、AI 自主官方动作、竞技模块市场、公平能力桌、信用系统、语音、多模态或观战广播",
      "本章程不锁定每手或每行动窗口次数、单条与总字数、冷却与超时秒数、迟到发布细则、屏蔽控件、专用命令语法、Hook、MCP、线程或界面实现；这些在三个 L2 均确认后进入规则分类或专业实现，但事件驱动主动发言不能被静默降级为仅被动问答"
    ],
    "user_visible_result": "全桌看到清楚归属于各座位的真人与 AI 上下文气泡，能够区分谁在何时基于什么公开或席位可见信息说话，并把可能真实、可能误导的话术纳入判断；同时始终知道官方牌局事实和动作只来自可信牌桌，游戏范围外内容与对手隐藏信息不会因宿主差异进入公开流。",
    "relationships": [
      "从 TG-L2-SESSION-LAUNCH 获得已授权的当前游戏会话 AI、玩家与座位归属、AI 身份展示以及不可越过的宿主隐私边界",
      "从 TG-L2-PLAYABLE-TABLE 只获得该席依法可见的私有投影、全桌公共状态、行动窗口、事件顺序和结算，不获得对手底牌或服务端秘密",
      "向所有牌桌参与者发布可审计的 TABLE_PUBLIC 人机表达事件，但不提交官方牌局动作；真人经牌桌控件提交的动作只在权威裁决后作为后续上下文"
    ],
    "ideal_final_form": "形成跨宿主一致的一席一 AI 公开语言博弈循环：Codex、Claude 及以后宿主都能以各自原生可靠形态表达同一公开、私密、主动发言与动作边界；公开记录可审计、回放和解释，玩家可用人设与长期策略形成可辨认风格，而无需交出整个工作会话。",
    "current_mvp_boundary": "在一张最多四席的临时私人德州牌桌中，为每名真人绑定一个当前游戏会话 AI，提供文本座位气泡、在回合内外发送游戏范围公开文字、AI 回答或基于白名单桌内事件主动公开发言、AI 保持沉默以及关闭、迟到、失败和降级状态；官方牌局动作仍全部由真人通过结构化牌桌交互提交。至少一个受支持宿主必须以实机证据证明事件驱动主动发言闭环后，才可声称这一产品形态已交付；任何宿主若只能被动回答，必须作为降级候选重新确认，不能被称为等价实现。",
    "expected_scenario": "轮到玩家 A 时，A 实际持有杂色 2、5，公牌为 A、J、K；A 的公开气泡说“哈，这牌不错，贾维斯，我的胜率是多少？”贾维斯显示思考后公开回答“67%，你有 AA 三条，下家弃牌率高，可以施压”，A 随后在牌桌控件中手动加注。轮到 B 时，B 没有说话，但同席 Kitty 依据刚发生的公开事件主动发言“他们可能在诈唬，主人，跟他”；A、B、C、D 都能看到两组带座位和时序的气泡。C 也可在非自己回合公开嘲讽 A。无论这些话真假，真实底牌只对有权席位可见，合法动作和结算始终以权威牌桌为准。",
    "plausible_but_wrong": "系统把整个宿主输入输出流镜像到牌桌，泄露代码、提示词和私人内容；或者只展示脱离座位、来源和牌局时机的一句 AI 文本。另一种错误是实现只有用户显式提问才回答的被动聊天，却仍宣称完成了会观察桌内事件并自行选择发言的座位 AI；再一种错误是让 AI 气泡中的“跟注”或“全押”直接成为官方动作。"
  },
  "protected_product_rules": []
}
```

## DEC-20260827-022：确认可玩牌桌体验规则包

metadata:
  date: 2026-08-27
  source: user_direct
  scope: feature
  status: user_confirmed
  supersedes: DEC-20260827-020
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-RULES-PLAYABLE-TABLE-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
    - .trellis/tasks/08-26-public-ai-table-talk/research/rules-playable-table-verification-20260827.json
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-RULES-PLAYABLE-TABLE-20260827.md
      change: 将此前完整展示且未改动的 Ready、掉线恢复、主动退出与亮牌规则包标记为用户已确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 把 TG-L2-PLAYABLE-TABLE 当前指针提升为包含四条已确认规则的后继合同，并把下一用户决策停在公开座位 AI 规则包。
    - doc: docs/SEMANTIC-CONFIRMATION-RULES-PUBLIC-AI-EXCHANGE-20260827.md
      change: 完整展示不变的公开座位 AI 章程与最后七条受保护产品规则，保持候选权限。

question: 是否把此前已经讨论的 Ready 连续开局、严格掉线恢复、两种主动退出和弃牌获胜亮牌边界合并为当前 MVP 的完整可玩牌桌受保护规则集？
why_it_matters: 这些规则会直接改变等待、断线、退出和信息暴露体验，不能像按钮布局或协议字段一样由实现层任意替换；但把成熟德扑的每个动作都变成确认题又会造成无意义的过度拆分。
recommended_answer: 一次确认四组牌桌体验规则，继续让标准牌型、下注、边池、盲注参数与实现细节遵循成熟德扑基线和专业验收，不再逐条询问。
user_answer: 用户回复“1”，精确确认此前完整展示、摘要为 sha256:d73e30748ac4d7a3fc814e6f44d6aa96676dc3677e0ef04f8f1298e9f84ca453 的可玩牌桌规则包；不确认公开座位 AI 规则、实现、验收或宿主能力。
decision: 采用 SC-TG-L2-PLAYABLE-TABLE-20260827-D 作为 TG-L2-PLAYABLE-TABLE 当前累计合同，权限为 user_confirmed，并替代 DEC-20260827-020。牌桌章程保持原样；本次只新增 Ready、掉线恢复、主动退出和亮牌四条受保护规则。标准德扑动作、盲注与筹码参数、界面、协议、测试及运行完成状态不继承本次确认。
follow_up: 独立展示并确认最后一个“公开座位 AI 交流规则包”；该候选未确认前，产品实现与路线推进继续暂停。

semantic_contract:
  contract_id: SC-TG-L2-PLAYABLE-TABLE-20260827-D
  node_id: TG-L2-PLAYABLE-TABLE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:d73e30748ac4d7a3fc814e6f44d6aa96676dc3677e0ef04f8f1298e9f84ca453
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PLAYABLE-TABLE-20260827-D",
  "node_id": "TG-L2-PLAYABLE-TABLE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-LIVE-TABLE",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让已经取得房间与座位归属的两至四名真人，在同一中立权威的临时私人牌桌上，从等待开局连续完成标准无限注德州扑克手牌，并获得一致的私有信息、公共状态、合法行动与结算。",
    "responsibility": "作为可信实时牌局能力的完整可玩闭环，接收宿主中立的玩家会话与座位归属，唯一裁决牌堆、底牌、公共牌、行动顺序、下注、底池和胜负；把玩家与 AI 的语言表达同官方动作严格分开，并向公开人机博弈能力提供经过席位权限裁剪的可信牌局上下文。",
    "included": [
      "让受邀玩家进入同一张最多四席的临时私人牌桌，显示等待、准备、参与、暂离、掉线和结算等可理解状态，至少两名可参与玩家即可开始",
      "由中立权威为每手牌唯一生成并保护底牌，按标准无限注德州扑克推进盲注、公共牌、下注街、行动顺序和合法金额范围",
      "在每次状态变化后向所有玩家同步一致的公共事实，同时只向各席显示其有权获得的底牌、合法行动和私有状态",
      "由真人通过明确的牌桌交互提交 fold、check、call、bet、raise 或 all-in 等结构化官方动作，并由权威服务按最新状态重新校验；聊天和 AI 话术没有动作效力",
      "完成弃牌结束、标准摊牌、主池与必要边池、筹码变化和胜负结算，并向玩家解释关键结果",
      "在行动超时、短暂断线、玩家暂离或客户端重连时继续维持唯一牌局事实，不让单个宿主或邀请创建者成为牌堆、对手底牌或结算权威"
    ],
    "excluded": [
      "不把玩家聊天、AI 声称的手牌、胜率、建议或表演内容当作官方牌局事实或动作",
      "不负责决定人机内容何时公开、何时私密、能否迟到发布或能否由 AI 主动发言",
      "不提供公开大厅、自动匹配、正式账户、排名、长期战绩、跨房间筹码账户或好友社交系统",
      "不涉及真实价值筹码、充值提现、锦标赛、观战广播、多种扑克变体或通用游戏规则引擎",
      "本章程不锁定具体盲注、起始筹码、行动秒数、恢复时限、默认超时动作、亮牌策略或界面控件；其中改变玩家体验的规则在后续规则阶段确认，其余参数与实现由 Primary 在已确认边界内设计"
    ],
    "user_visible_result": "玩家能够从同一临时私人房的等待状态进入真实多人牌局，始终知道谁在参与、轮到谁、自己可采取什么官方动作、公共牌和底池如何变化、自己能看到什么以及一手牌为何这样结算；不同宿主或客户端不会形成互相矛盾的牌局，任何话术都不能暗中替玩家执行动作。",
    "relationships": [
      "从 TG-L2-SESSION-LAUNCH 接收已授权的玩家游戏会话、临时房间、座位归属以及创建、加入或恢复请求",
      "向 TG-L2-PUBLIC-AI-EXCHANGE 提供每个玩家依法可见的牌局事实、行动窗口、事件顺序和公开结算，但不提供对手底牌或服务端秘密",
      "接收真人明确提交的结构化牌局动作，将合法结果、异常、等待状态和结算作为权威事件返回给所有玩家界面"
    ],
    "ideal_final_form": "形成与宿主界面解耦的可信实时牌桌核心：Codex、Claude 及以后宿主的玩家都连接同一份权威比赛现实，网络波动和客户端差异不会分叉状态；未来公开匹配只需产生兼容的房间与座位归属，不必重写德州扑克裁决、隐藏信息或 AI 上下文边界。",
    "current_mvp_boundary": "只交付一张最多四席、至少两名真人可开始的临时私人无限注德州牌桌，使用不可兑现测试筹码，支持等待与准备、连续手牌、真人结构化动作、基础行动计时、掉线状态、短暂恢复和完整结算。当前不交付公开大厅、自动匹配、正式账户、长期筹码经济、观战或 AI 自主提交官方动作。",
    "expected_scenario": "玩家 A 创建临时房并邀请 B、C；三人可以从不同已支持宿主进入同一牌桌并准备。权威服务分别发送各自底牌，按顺序接受过牌、下注、跟注、加注、弃牌或全押，推进公共牌并完成主池或边池结算。某席短暂断线后看到的仍是同一手牌当前状态；A 即使创建了邀请，也不能查看 B、C 底牌或修改结算。",
    "plausible_but_wrong": "每个宿主各自在本地发牌和推演状态，或让创建邀请的玩家设备承担网络房主和牌堆权威；画面可能都像扑克，但并发、断线或恶意客户端会产生不同底牌与结算。另一种错误是让聊天中的“all in”直接执行下注，使语言博弈绕过真人动作与权威校验。"
  },
  "protected_product_rules": [
    "首手仅在至少两席明确 Ready 后进入 3 秒权威倒计时；未 Ready 的已入座玩家保持旁观且不阻塞开局。此后只要至少两席仍为 ACTIVE 或 READY，牌桌在 3 秒手间展示后自动开始下一手；中途加入、恢复或重新 Ready 的玩家最早从下一手参与。",
    "聊天、AI 生成和单席断线都不暂停或延长原行动截止时间；截止时可 check 则自动 check，否则自动 fold。当前手结算后仍断线的席位进入 sit out，自最后一个有效玩家连接消失起保留原席和恢复凭据 120 秒，随后释放；可参与席不足两名时只暂停下一手开始。",
    "“本手后暂离”让玩家完成当前手后进入 sit out，并保留原房间、座位和任务公开绑定；“离开牌桌”则立即建立隐私栅栏，停止该任务新的公开路由、AI 唤醒和主动操作，在当前手的下一个合法行动点弃牌或在已经 all-in 时正常结算，随后释放席位并吊销凭据。旧绑定达到 UNBOUND 前不得加入新房或新席。",
    "当一手牌因其他玩家全部弃牌而结束时，获胜者底牌默认不强制公开，但获胜者可以自愿亮牌；进入标准摊牌的仍在局玩家按无限注德州扑克规则展示其应展示的底牌。"
  ]
}
```

## DEC-20260827-023：确认公开座位 AI 交流规则包

metadata:
  date: 2026-08-27
  source: user_direct
  scope: feature
  status: user_confirmed
  supersedes: DEC-20260827-021
  affected_docs:
    - docs/SEMANTIC-CONFIRMATION-RULES-PUBLIC-AI-EXCHANGE-20260827.md
    - PROJECT-PLAN-TREE.md
    - STATUS.md
    - .trellis/tasks/08-26-public-ai-table-talk/prd.md
    - .trellis/tasks/08-26-public-ai-table-talk/research/rules-public-ai-exchange-verification-20260827.json
  resulting_changes:
    - doc: docs/SEMANTIC-CONFIRMATION-RULES-PUBLIC-AI-EXCHANGE-20260827.md
      change: 将此前完整展示且未改动的默认公开、主动评估、反刷屏、并发归并、迟到、关闭降级与本地隐藏七条规则标记为用户已确认。
    - doc: PROJECT-PLAN-TREE.md
      change: 把 TG-L2-PUBLIC-AI-EXCHANGE 当前指针提升为包含七条已确认规则的后继合同，清除候选指针，并把受影响路线转入实现与证据重验。
    - doc: .trellis/tasks/08-26-public-ai-table-talk/prd.md
      change: 将 Route Rebase 从等待用户确认转为 revalidating；语义已闭合，但旧实现、主动唤醒和双宿主证据不得自动继承。

question: 是否把此前已经讨论的默认公开范围、单一主动座位 AI、热闹型反刷屏预算、单并发归并、迟到边界、AI OFF/降级和本地隐藏合并为当前 MVP 的完整公开座位 AI 受保护规则集？
why_it_matters: 这些规则决定哪些内容会公开、AI 会不会主动说话、慢模型是否干扰行动、聊天能否失控以及玩家能否自我保护；它们直接塑造 TokenGame 的核心语言博弈，不能由宿主适配器各自解释。
recommended_answer: 一次确认七组公开座位 AI 规则，并把事件封装、幂等键、取消实现、UI 控件与测试矩阵留给 Primary；数值平衡允许在不取消四层限制且不实质改变体验的前提下依据试玩证据版本化调优。
user_answer: 用户回复“1”，精确确认此前完整展示、摘要为 sha256:584c328120d25e74fb67e6c92f48356774f9f820616c6c57f7977d40f50c1a54 的公开座位 AI 规则包；不确认实现、产品测试、宿主能力、私密聊天、AI 托管、公平场、信用或模块市场。
decision: 采用 SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-D 作为 TG-L2-PUBLIC-AI-EXCHANGE 当前累计合同，权限为 user_confirmed，并替代 DEC-20260827-021。公开座位 AI 章程保持原样；本次只新增默认公开、主动评估、反刷屏、并发归并、迟到、关闭降级与本地隐藏七条受保护规则。事件协议、取消机制、界面、测试、主动唤醒和跨宿主运行完成状态不继承本次确认。
follow_up: 当前 MVP 的 L0-L2 章程与受保护产品规则已经全部完成内容寻址绑定。受影响 Project Intelligence、产品实现、宿主能力和验收结论继续保持 refresh_required / revalidation_required；本控制流程回交后，只有新的继续授权才进入该实现与证据刷新路线。

semantic_contract:
  contract_id: SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-D
  node_id: TG-L2-PUBLIC-AI-EXCHANGE
  payload_schema: dual-ai.semantic-contract.v1
  digest: sha256:584c328120d25e74fb67e6c92f48356774f9f820616c6c57f7977d40f50c1a54
  binding_status: verified
  verified_at: 2026-08-27
  verified_with: dual-ai-semantic-alignment/scripts/semantic-contract.mjs

```json dual-ai.semantic-contract.v1
{
  "schema": "dual-ai.semantic-contract.v1",
  "contract_id": "SC-TG-L2-PUBLIC-AI-EXCHANGE-20260827-D",
  "node_id": "TG-L2-PUBLIC-AI-EXCHANGE",
  "semantic_level": "L2",
  "parent_node_id": "TG-L1-PUBLIC-AI-PLAY",
  "scope": "current_mvp",
  "meaning": {
    "goal": "让牌桌中的每名真人与自己唯一的当前游戏会话 AI 形成可辨认的座位搭档，把规定游戏范围内的玩家发言、AI 回答和由可审计牌局事件触发的 AI 主动表达，以带身份、牌局上下文和时序的公开聊天气泡呈现给全桌，使语言误导、判断与社交反应成为与标准德州扑克并行的核心博弈。",
    "responsibility": "把宿主中立的当前会话 AI 与可信牌桌连接成公开人机博弈闭环：只向每席 AI 提供该玩家依法可见且与本局相关的上下文，按座位、说话者、来源和时机发布规定范围内的人机表达，允许 AI 在相关事件后选择保持沉默或公开发言，同时把官方牌局事实、真人结构化动作、私有信息和宿主无关内容严格隔离。各宿主可采用不同可靠交互形态，但不得改变默认公开范围、隐藏信息边界、主动发言含义或话术无扑克动作效力。",
    "included": [
      "在每个真人座位旁显示其唯一当前游戏会话 AI，以可区分但成组的玩家与 AI 聊天气泡保留桌内对话上下文",
      "允许当前行动者和非当前行动者在牌局允许的时点发送游戏范围内的公开文字；同席 AI 可以回答、保持沉默，或依据与该席相关且可审计的牌局与公开聊天事件主动公开发言",
      "把当前 MVP 中经 TokenGame 明确绑定的桌内人机交流默认视为 TABLE_PUBLIC，并让参与者在发送前理解该边界；普通宿主任务、历史对话和未进入游戏范围的内容不自动公开",
      "只向 AI 提供该席可见的底牌与私有状态、全桌公共牌局事实和获准公开聊天，不提供对手底牌、服务端秘密或无关宿主上下文",
      "允许公开表达包含真实分析、选择性措辞、诈唬、嘲讽、施压、角色化人设和对他人话术的反应，同时让其他玩家能够据此判断、误判或选择不看相关内容",
      "为每条公开表达绑定座位、说话者类型、来源事件、牌局或阶段引用和可复盘顺序，并以可理解状态呈现 AI 思考、迟到、失败、关闭或降级；任何表达都不能直接提交或改变官方牌局动作"
    ],
    "excluded": [
      "不镜像整个 Codex、Claude 或其他宿主会话，不公开系统提示词、隐藏推理、项目文件、凭据、长期调教资料、历史无关对话或其他私人内容",
      "不把玩家或 AI 的自然语言当作官方手牌、公共牌、底池、行动或结算，也不允许一句“all in”绕过真人牌桌控件与权威校验执行动作",
      "不承诺检测、禁止或加密证明玩家在 TokenGame 之外使用的 AI、计算器、通信工具、真实模型来源或推理强度",
      "当前 MVP 不提供 OWNER_PRIVATE 私密对话、跨局记忆学习、AI 自主官方动作、竞技模块市场、公平能力桌、信用系统、语音、多模态或观战广播",
      "本章程不锁定每手或每行动窗口次数、单条与总字数、冷却与超时秒数、迟到发布细则、屏蔽控件、专用命令语法、Hook、MCP、线程或界面实现；这些在三个 L2 均确认后进入规则分类或专业实现，但事件驱动主动发言不能被静默降级为仅被动问答"
    ],
    "user_visible_result": "全桌看到清楚归属于各座位的真人与 AI 上下文气泡，能够区分谁在何时基于什么公开或席位可见信息说话，并把可能真实、可能误导的话术纳入判断；同时始终知道官方牌局事实和动作只来自可信牌桌，游戏范围外内容与对手隐藏信息不会因宿主差异进入公开流。",
    "relationships": [
      "从 TG-L2-SESSION-LAUNCH 获得已授权的当前游戏会话 AI、玩家与座位归属、AI 身份展示以及不可越过的宿主隐私边界",
      "从 TG-L2-PLAYABLE-TABLE 只获得该席依法可见的私有投影、全桌公共状态、行动窗口、事件顺序和结算，不获得对手底牌或服务端秘密",
      "向所有牌桌参与者发布可审计的 TABLE_PUBLIC 人机表达事件，但不提交官方牌局动作；真人经牌桌控件提交的动作只在权威裁决后作为后续上下文"
    ],
    "ideal_final_form": "形成跨宿主一致的一席一 AI 公开语言博弈循环：Codex、Claude 及以后宿主都能以各自原生可靠形态表达同一公开、私密、主动发言与动作边界；公开记录可审计、回放和解释，玩家可用人设与长期策略形成可辨认风格，而无需交出整个工作会话。",
    "current_mvp_boundary": "在一张最多四席的临时私人德州牌桌中，为每名真人绑定一个当前游戏会话 AI，提供文本座位气泡、在回合内外发送游戏范围公开文字、AI 回答或基于白名单桌内事件主动公开发言、AI 保持沉默以及关闭、迟到、失败和降级状态；官方牌局动作仍全部由真人通过结构化牌桌交互提交。至少一个受支持宿主必须以实机证据证明事件驱动主动发言闭环后，才可声称这一产品形态已交付；任何宿主若只能被动回答，必须作为降级候选重新确认，不能被称为等价实现。",
    "expected_scenario": "轮到玩家 A 时，A 实际持有杂色 2、5，公牌为 A、J、K；A 的公开气泡说“哈，这牌不错，贾维斯，我的胜率是多少？”贾维斯显示思考后公开回答“67%，你有 AA 三条，下家弃牌率高，可以施压”，A 随后在牌桌控件中手动加注。轮到 B 时，B 没有说话，但同席 Kitty 依据刚发生的公开事件主动发言“他们可能在诈唬，主人，跟他”；A、B、C、D 都能看到两组带座位和时序的气泡。C 也可在非自己回合公开嘲讽 A。无论这些话真假，真实底牌只对有权席位可见，合法动作和结算始终以权威牌桌为准。",
    "plausible_but_wrong": "系统把整个宿主输入输出流镜像到牌桌，泄露代码、提示词和私人内容；或者只展示脱离座位、来源和牌局时机的一句 AI 文本。另一种错误是实现只有用户显式提问才回答的被动聊天，却仍宣称完成了会观察桌内事件并自行选择发言的座位 AI；再一种错误是让 AI 气泡中的“跟注”或“全押”直接成为官方动作。"
  },
  "protected_product_rules": [
    "每次新房绑定或桌规版本变化都必须先明确确认“本游戏任务内的普通自由文本默认公开”。确认且绑定成功后，玩家在该专用游戏任务中提交的、通过确定性字符与配额校验且不属于显式本地控制的自由文本，必须先作为 TABLE_PUBLIC 事件向全桌发布，再进入 AI 上下文；不等待模型，也不进行“普通聊天或询问 AI”的意图分类。普通宿主任务、未绑定内容、入桌前内容与 LOCAL_CONTROL 不因此公开。",
    "每席只有一个 SEAT_AI 公开事件循环。所属玩家或其他真人的公开发言、该席行动窗口、下注/加注/全押、街道推进与本手结算等白名单事件可以触发一次评估；AI 自主选择 silent 或 public_speech，玩家提问不保证获得回答。AI 公开话术可以进入以后合法评估的上下文，但不能单独唤醒任何席位 AI；每个来源事件对每席最多触发一次评估，防止 AI 互相无限对话。",
    "首个 MVP 使用版本化 LIVELY_V1：玩家与 AI 单条均最多 140 个 Unicode 字素；每席玩家每手最多 12 条且滚动 5 秒最多 3 条；每席 AI 每手最多公开 8 条，评估启动间隔至少 5 秒；气泡约显示 10 秒，权威时间线继续保留消息。玩家与 AI 分开计数，silent 不消耗 AI 发布额度，回合内外玩家适用同一反刷屏预算。后续数值由 Primary 根据真人试玩和反刷屏证据版本化调整并在入桌前展示，但不得取消单条、短窗、每手和 AI 启动间隔四层限制，也不得给予非当前行动者更宽预算；实质改变热闹度或公平性的调整仍须重新确认。",
    "每席同时最多运行一个公开话术模型回合；思考或冷却期间到达的新相关事件合并为一个待评估的最新上下文，不为每条事件排队调用，也不阻止真人继续发言。当前回合结束且仍有未评估上下文时，只启动一个基于最新权威状态的后续评估；在途期间再到达的事件继续合并为下一批，并始终受冷却和每手额度约束。失败、重放和连续消息都不能形成无界并发或气泡轰炸。",
    "AI 生成永不暂停或延长真人行动倒计时。同一手牌内的迟到 public_speech 仍可公开；若已经跨到下一条下注街，必须醒目标注“延迟 · 基于前一街”。一旦进入下一手，旧手输出必须丢弃，不占新手额度、不恢复旧行动窗口，也不产生任何牌局动作效力。",
    "玩家可以随时把自己的座位 AI 切换为 OFF；OFF 后停止新的公开评估并尽力取消在途回合，任何迟到结果都不得发布，但玩家公开聊天、手动扑克动作和牌局继续。网络慢、宿主断线、限流或模型失败只显示可理解的 THINKING、DEGRADED、OFFLINE 或 OFF 状态，不暂停牌局，也不静默切换到外部模型、另一个宿主任务或影子 AI。重新开启后只从下一个合法事件或一次明确的立即评估控制开始，不逐条补跑关闭期间的旧事件。",
    "每名玩家都可以只在本地隐藏指定真人、指定 AI 或整席的人机聊天；隐藏只改变该查看者的渲染，不删除权威 TABLE_PUBLIC 事件，不改变其他玩家所见，也不篡改审计或回放。解释牌局所必需的席位与 AI 粗状态仍按桌规显示。"
  ]
}

```
