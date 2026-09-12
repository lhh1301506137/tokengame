# LocalAgent 自动牌桌接合与预检停止

日期：2026-09-10。结果是部分进展：正常 HTTP 授权到后台 runner 的本地合成闭环通过；实际 Codex 接合未启动，停在 Sandbox 网络预检。不能报告该自动路径实机通过。

## 已实现与直接验证

新增 `test-support/managed-agent-scenario.cjs`，通过真实 LocalAgent 和真实 beta HTTP 完成配对、未批准拒收、错误 CSRF 拒收、本机页面 cookie/CSRF 批准、grant/challenge、激活及重复激活。没有写批准表，没有注入 runnerFactory、时钟或 fetch，没有手动调用 runner 的 start/tick/stop。测试只读取原 runner 状态，实际启动及关闭由产品 Agent 负责。

两合成玩家正常 Ready，真实权威倒计时进入首手，开启 A，B 公开说话。默认后台 runner 自动领取并启动评估，合成 driver 返回固定文字，经 ai.resolve 形成唯一同手公开事件。双方正常 HTTP 投影一致，扑克状态未变，本席上下文等于权威上下文，己方底牌可见、对手底牌与已知凭据不可见。HTTP 撤销后确认原 runner 已停止、没有在途工作；B 再发消息，观察至少 600ms（超过两个默认轮询间隔）仍无模型接口请求。这个有界观察不证明永久或任意竞态无请求，取消/迟到等反例另由相邻 runner 测试覆盖。

共享牌桌准备、发布核验和隐私检查从 `managed-table-scenario.cjs` 提取，原手动 tick 用例继续复用；没有复制新的游戏规则。新增 `--agent-runner` Sandbox 显式入口，计划用正式 configuredDriverFactory，由 LocalAgent 独占设备状态及 driver 生命周期；旧模式保留。当前并未用实际 Codex 执行到此分支。

本片改动仅在测试支持、测试和治理规范；产品 `src/`、网页、用户配置、认证、模型及推理强度不变。默认 driver 关闭，`tool_isolation: not_verified`。本席激活没有携带 profile_binding，也没有先做设备级 host.connect/私测，因此即使本片全部通过，也不能称完整 Web 连接向导已验收。

## 两类失败分开记录

首轮本地 8 项中 7 通过、1 失败：新增断言误把最后执行阶段 `stage` 当生命周期 `state`。源码 `seat-runner.cjs` 的 interrupt 设置 stopped 并取消空闲计时器，但在空闲时停止不会再进入 runTick.finally 改阶段；因此 `state=stopped / busy=false / stage=idle / cleanup_ok=true` 是合法返回。只修测试支持，接受已停止时阶段为 idle 或 stopped，保留无在途、肯定清理及撤销后零请求要求。一次修补后的相邻检查通过，原 `focused.json` 不改写。

随后唯一实际 Sandbox 尝试在 Node 启动前失败。客体 `bootstrap.json` 明确：input_write_denied=true、network_state_checked=false、node_exit=null、error_type=Microsoft.Management.Infrastructure.CimException。旧脚本没有分项，因此是 Get-NetAdapter 还是 Get-NetRoute、具体原因均为 unknown；不能归因 TokenGame、Codex、模型或某个 Windows 服务。WSB 配置声明断网不是运行时网络检查成功的替代证据。

控制器因缺少客体 result.json 返回 exit1；输出目录只有 bootstrap.json。结合脚本顺序可确认 Node/Codex 尚未启动，没有请求、公开事件或 driver 退出回执。本片实际 Codex 启动数、回环假模型请求数、真实模型调用和费用均为零。Sandbox 已停止，最终实例列表为空，连接管道 EOF 也确认；十三份保留锁不代表十三个活跃进程。

失败后只给 `windows-sandbox-sources.ps1` 增加分项诊断：adapters/routes/complete 以及异常 HRESULT；两次查询仍 ErrorAction Stop，任一失败仍不启动 Node，不重试、不休眠等待、不放宽网络判据。7 项离线检查通过，包括提取实际 PowerShell 函数并用命令替身覆盖正常、两类查询异常、Up 网卡及 IPv4/IPv6 默认路由。测试使用本机 pwsh，未在客体 Windows PowerShell 重跑，不能据此声称已修复 CIM。旧实机输入包保持原字节。

## 原件、身份与成本

QA 根目录：`C:/Users/13015/AppData/Local/Temp/tokengold-managed-agent-table-20260910`。

- 运行编号：`8f7c6de5-5c29-4e31-9f0b-e704c2ca9319`。
- 当前事实：`verification.json`，SHA256 `4cd069b6be8716dcd82a56da2790b083e1026005fa757515694899379e9799c4`，result=incomplete。
- 真实失败：`output/bootstrap.json`、`host-result.json`、`host-run.json`、`cli-commands.json`；没有 output/result.json，不虚构请求或模型回执。
- 固定输入：`package-source.json`、`input/manifest.json`、`sources.wsb`、`run-sandbox.ps1`、`stage.cjs`、`launch.cjs`。60 项输入，未提高原 64 项上限，不映射真实用户目录或完整仓库。动态 require 仍只有 run-beta 空适配器的精确例外。
- 实际事实核验程序为 `verify-preflight-failure.cjs`；先前准备的 `verify.cjs` 是成功路径核验器，本轮没有运行，不是已取得的成功产物。
- 当前绑定 66 项来源。bootstrap 执行旧版与之后诊断修订分别记录，不能拿新源码解释旧回执中不存在的字段。语言与收尾结果输出固定为 `language.json`、`language-command.json`、`audit.json`，以实际文件结果为准。

收尾首次语言检查因把仓库外 QA plan.md 传给仅接收项目内路径的检查器而 blocked，未进入正文判断，不是正文语言失败。保留首份输出，修正检查输入后仅复检一次，输出为 language-recheck.json / language-recheck-command.json；仓库外计划另用同一 adapter 按实际字节检查并保存 qa-plan-language.json。audit 的 pass 只表示事实、字节与收尾一致，不会把 verification 的 incomplete 或实机失败改成通过。

| 已执行流程 | 结果 | 墙钟耗时 |
| --- | --- | --- |
| focused | 7 通过、1 失败 | 11.368 秒 |
| adjacent | Node 24.13.1，7 文件 147/147 | 20.362 秒 |
| mutations | 新 5 条全检出、还原 | 36.585 秒 |
| adjacent-mutations | 原牌桌 6 条全检出、还原 | 47.108 秒 |
| host-run | 1 次 Sandbox，网络预检失败，已停止 | 31.473 秒 |
| preflight | 7 项本机脚本检查通过 | 4.465 秒 |

六流程合计约 151.362 秒，不是完整开发成本；不含全部阅读、编辑、打包、静态检查及语言审计。147 项与其变异运行不相加计成绩；额外 7 项只验证预检脚本。最终相邻及预检的 fail/cancelled/skipped/todo 全为零。没有跑全库、Node22、浏览器、真实模型、双宿主或好友；项目没有独立 lint/type-check 命令。

## 限定正式自审

结论 `APPROVE_WITH_NOTES` 仅批准测试支持和本地合成结果；实际自动接合保持未完成。`ai_generated / same_session_self`，载体 Codex Desktop，上游 provider/model/configuration 未独立核验为 unknown，不声称独立外部审核或用户验收。当前单一接合切片产品代码未变，有直接反例和来源核验，以 self_review_sufficient 收尾，不调用外部模型。

实施后直接检查当前测试支持、失败回执、相邻/变异输出、冻结输入与核验逻辑。关键反证是去掉产品 runner.start 后，用例确实等待至期限失败；不是只检查“已激活”标签。其余变异覆盖撤销后请求、授权、重复激活、Agent 清理及原权威发布边界。源码未改扑克时限，没有默认启用或权限扩张。

反事实：若取消后台启动仍能通过、撤销后仍有请求却通过、模型输入/双投影断言实际未执行，必须撤回本地结论。现在断言和回归支持这段合成路径，但没有保存两份完整私有投影用于离线重建。实际 Codex 自动能力完全不依赖本报告自述补签：现有原件清楚显示未启动。诊断补充不是根因修复，不能用离线测试覆盖网络检查失败。

唯一执行结果归 `verification.json#execution_closure`：EC-20260910-managed-agent-runner、evidence_slice、acceptance.result=fail、state=evidence_pending；不含能力总声明、advance_allowed 或节点关闭许可。结构化条目收尾重建，首轮验证前的 plan.md 只冻结原范围，后来诊断义务明确属失败后追加。

## 下一责任与边界

先限定诊断 Sandbox 的网络预检异常，取得分项原因后再判断修补或恢复实际 Codex 自动接合；不跳过网络检查、不重放旧包、不盲目重跑。普通同路线开发仍按 DEC-20260908-002/005/006/007 推进，当前不是缺少逐测试用户许可，而是实际环境证据缺口。

上一片实际 Codex 手动 tick 的通过仍保留其原范围，不能提升为本片自动入口。后续仍需设备连接/已保存档案到本席绑定的当前 Web 向导、真实模型、多手及好友验收；任意工具隔离、可信分发、旧任务迁移和未知清理恢复亦未完成。不关闭 L2/F4/MVP，不重开已消费的 5 美元窗口，不 commit/push、不 archive/journal。
