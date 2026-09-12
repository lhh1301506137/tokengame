# 正式受管 Codex 到牌桌 runner 的合成闭环

日期：2026-09-09。范围是当前平台连接任务中的一段接合验证，不关闭 L2、F4 或两好友 MVP。

## 结果与边界

实际 Codex 经正式工厂和本席 runner，把一次固定合成回复发布为牌桌权威的同手公开事件；两席经普通 HTTP 取得的投影均包含同一文字和座位气泡数据。已经越过“driver 只返回文字”的旧边界，但没有验证浏览器渲染、真实模型质量或双好友。

本片没有修改产品 `src/`、网页、用户配置、认证、模型或推理强度。默认 driver 仍关闭，`tool_isolation: not_verified`。这次是直接使用正式工厂及手动 `runner.tick()`，不是 LocalAgent 的完整 HTTP 批准、激活与后台 `runner.start()` 路径。

唯一执行结果为仓库外 `verification.json#execution_closure`，编号 `EC-20260909-managed-table-runner`、粒度 `evidence_slice`、状态 `closed`；只关闭本片证据义务，不含能力总完成声明或重要节点推进许可。结构化义务在收尾时重建，明确记录 `legacy_or_existing_state_reconstructed`，不伪称实施前已存在这个数据包。

## 实际路径与改动

1. 新增 `test-support/managed-table-scenario.cjs`：调用真实 `startBeta`，不注入替代权威、时钟或 fetch。两个合成玩家正常建房、加入、分别确认公开范围；先关闭两席 AI，配置 A 并经正常接口取得 A 的模型绑定。
2. 扩展 `test-support/managed-codex-sandbox.cjs` 的显式 `--table-runner <uuid>`。保留 Sandbox 身份和精确输入门，使用 `configuredDriverFactory`，不注入替代 client/spawn；先建立实际持久游戏任务，再让玩家 Ready。
3. 真实权威倒计时进入第一手后开启 A；B 经 `chat.say` 发出“合成牌桌消息：A的助手，轮到你吐槽了。”。真实 `createSeatRunner().tick()` 领取来源，执行权威 `ai.start`，把本席上下文交给正式 driver。
4. 实际 Codex 只向客体回环假 Responses 发出一次请求。接收端比较请求中的上下文与权威已启动的 `modelContext`，确认己方两张底牌存在、对手底牌为空、已知凭据未进入请求；再返回固定文字“合成回复：筹码还没动，气势已经拉满。”。
5. runner 经 `ai.resolve` 形成唯一公开事件；核对来源、评估和公开的因果顺序、同手和原行动截止，两席正常投影相同且扑克状态未改变。随后一次空闲 tick 没有再次领取或评估。
6. `test/managed-table-scenario.test.cjs` 新增五项测试；`test/managed-codex-sandbox.test.cjs` 补新入口身份检查；`test-support/mutations/managed-table-scenario.json` 新增六条变异。

模型输入含本席合成底牌，原请求只保留在本片独占 QA 目录，不作为真实用户数据。双方完整私有投影只在运行时断言，不落盘；公开摘要不能冒称是两份完整原始投影文件。

## 失败、诊断与一次修补

首轮九项检查为七通过、两失败，两个失败都是 `beta_closed` 被判为 false；牌桌发布断言此前已经通过。原 `focused.json` 保留。

专用 `closure-diagnostic.json` 确认：服务关闭后，fetch 复用旧池化 HTTP 连接得到 `ECONNRESET`。另有一次只启动 beta 的小型诊断得到 `ECONNREFUSED`，没有独立耗时记录。前者不是产品仍在监听的证明，后者也不替代最终关闭检查。

只修测试支持：要求 `server.listening === false`，并用全新 TCP 连接取得 `ECONNREFUSED`。RESET、超时或实际连通均不算通过。没有改产品关闭实现、扑克时钟、原清理时限或成功标准；之后相邻整合和变异通过，不覆盖原失败。

## 直接证据

QA 根目录：`C:/Users/13015/AppData/Local/Temp/tokengold-managed-table-20260909`。

- 运行编号：`506a41c2-877e-4ce1-8fc3-de3330696a9e`。
- `verification.json` SHA256：`cfcc3aa739339c3656ea62c13029dceb9b21aaf854bcb969d508a7697c143744`。
- 实际运行原件：`output/result.json`、`output/request-1.json`、`output/response-1.sse`、`output/table_seat-receipt.json`、`output/bootstrap.json`、`host-result.json`、`host-run.json`、`cli-commands.json`。
- 来源、脚本与固定输入：`package-source.json`、`stage.cjs`、`launch.cjs`、`run-sandbox.ps1`、`sources.wsb`、`input/manifest.json`；检查及聚合程序为 `check.cjs`、`verify.cjs`。
- 收尾语言及字节核验的固定输出位置为同目录 `language.json`、`language-command.json`、`audit.json`；以实际输出为准，文件名本身不证明通过。

`output/result.json` 中的本片事实：

- 新建游戏任务约 2951.476ms；正常 Ready 等待约 3113.199ms。
- B 玩家事件序号 9 → A 评估开始 10 → A AI 公开 11；领取、提交各一次，下一空闲 tick 各零次。
- runner tick 约 212.241ms，来源到公开 212ms；公开时距原行动截止尚余 29734ms。**212ms 是固定假响应的接线耗时，不是模型响应速度。** `cases[0].turn_ms` 约 3344.887ms 还包含 Ready 和检查，也不是纯模型时间。
- 一次请求的 `tools=[]`，固定 Skill 正文及 Skill/MCP 目录不可见；本席上下文深相等、己方底牌、对手底牌和已知凭据检查均通过。
- driver 首次关闭约 977.309ms；实际原生回执确认根退出、Job 空组、输出 EOF、泵和句柄关闭。runner 停止、beta 端口拒收、Sandbox 停止及连接管道 EOF 分别有证据，不由单个 exit0 代替。

精确输入为 59 文件，未提高原 64 文件上限，也没有映射完整仓库、node_modules 或真实用户目录。`src/run-beta.cjs` 唯一动态 `require(resolved)` 仅在精确位置获打包豁免：场景固定 `TOKENGAME_MODEL_ADAPTER: ""`，实际断言 `beta.adapter === null`；其他动态导入继续拒收。该豁免不是通用允许任意适配器。

实际 Codex 与监督器复用已核验字节；产品来源与上一片相同。网络、剪贴板、音视频和打印关闭，输入只读、输出独占可写。来源核验绑定 62 项；十一份前存锁及本片新锁共十二份保留，锁数不是活跃进程数。

## 验证与成本

| 已记录流程 | 结果 | 墙钟耗时 |
| --- | --- | --- |
| 首轮 `focused.json` | 7 通过、2 失败，保留原件 | 约 6.586 秒 |
| `closure-diagnostic.json` | 确认旧池化连接 RESET | 约 3.264 秒 |
| `adjacent.json` | Node 24.13.1，7 文件 120/120 | 约 9.177 秒 |
| `mutations.json` | 新六条全部检出，源码还原 | 约 46.644 秒 |
| `adjacent-mutations.json` | 原正式接合五条全部检出，源码还原 | 约 2.291 秒 |
| `host-run.json` | 一个 Sandbox、一次实际 Codex、一个回环假请求，exit0 | 约 42.388 秒 |

六个流程墙钟合计约 110.350 秒，不是完整开发成本；不含全部研究、打包、小型 beta 诊断及语言/audit，也不把重叠测试集合相加计成绩。相邻测试的 fail/cancelled/skipped/todo 均为零。四个新增或修改的 JS 文件已通过 `--check`；项目没有独立 ESLint/TypeScript 命令，不声称跑过这些检查。

真实模型调用为零、模型费用为零。没有重跑全库、Node 22、浏览器、双宿主、真实模型或双好友；上片三项实际工具拒绝和新建/私测/恢复证据按未变的产品字节复用，不称本片重跑。

## 限定正式自审

结论：`APPROVE_WITH_NOTES`，仅对应本片合成接合。审查是实现完成后的同会话检查，`ai_generated`、`same_session_self`，不是独立外部审核或用户验收。载体为 Codex Desktop；实际上游 provider/model/configuration 未独立核验，记为 unknown，不用界面标签推断模型独立性。未调用外部审查模型；同范围测试接合有直接反例及字节绑定，当前以 `self_review_sufficient` 收尾，不据此关闭高风险产品能力。

已直接检查五个测试支持/测试改动、相邻测试及变异输出、运行结果、请求与回执的离线核验逻辑、已绑定来源和当前恢复边界。确认没有新增产品入口或权限、没有通过测试注入绕过权威、没有把 driver 终态冒充公开事件；HTTP 数据路径和正式工厂实际接合符合当前方向。对缺事件、重复、跨手、单边投影、对手底牌泄漏、清理不足及再领取均有可达反例。

反事实：若当前源码摘要不符、第二席投影/唯一事件的断言未实际执行、请求携带对手底牌或凭据、关闭回执不肯定，必须撤回本片通过；仅有报告标签不能补救。当前原件支持固定合成条件下的结果。双方完整私有投影未保存，离线不能再独立重建全部字段，只能结合运行时断言及源身份解释该证据；这个限制明确保留。

没有验证 LocalAgent 完整 HTTP 授权/激活、后台轮询、浏览器呈现、真实模型延迟、任意工具执行隔离、可信分发、旧任务迁移、4MiB 故障清理未知后的恢复或双好友。不以本片替代这些义务，也不为补齐文档重复启动已完成的实机。

## 下一责任与授权

下一步由当前任务 Primary 将同一受管路径接到 LocalAgent 正常授权/激活和后台 runner，仍先做零费用合成验证；下一目标是完整产品自动路径，不再堆相同握手或工具名称矩阵。

DEC-20260908-002/005/006/007 继续覆盖同路线普通开发和阶段合成隔离验证；这里的“公开事件”仅存在于断网客体内自有合成牌桌，不是向真人、外部牌桌或公网发布。无需逐测试新增批准。已消费的真实模型 5 美元窗口不重开，结算仍 unknown；不改默认 driver、用户配置或现有权限。`manual_closeout` 保持，不 commit/push、不 archive/journal，历史失败和旧锁不动。
