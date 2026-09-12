# 正式受管 Codex 接合：持久任务目标工具修补

## 结果与范围

当前固定安装版的正式工厂合成接合通过：经过真实driver、App Server客户端和产品受管监督器，新建持久游戏任务、独立私测、关闭后恢复原任务，得到三次结构化合成终态；三个实际请求均无工具。私测没有游戏历史，恢复请求仍有上一轮历史。不是替代客户端，也没有实际模型推理或牌桌写入。

唯一产品变更为`src/host/codex-app-server-client.cjs`的专用线程限制增加`features.goals=false`，覆盖新建、临时私测及恢复。没有更改用户配置、原模型/强度、strict-config、来源策略绑定或原2秒清理期限。默认driver仍关闭，旧queue兼容入口不变。

这关闭的是当前版本、固定合成条件的正式接合缺口，不是完整工具执行隔离、真实AI同手公开气泡、Claude适配或双好友MVP验收。driver返回的public_speech没有发布到牌桌。不能凭本片请求约109–168ms推断真实模型时延。

## 原始过程与失败保留

1. 首次正式接合创建任务成功，随后实际请求携带3项工具，被本地服务400拒绝；未返回合成模型响应，未执行工具。Skill正文/目录及MCP目录不可见，MCP未启动。
2. 原脚本还有三个独立观测问题：报告variant标签不一致；异常路径没有导出原生退出回执；close_ms记录成重复读取缓存的约0.005ms。它们不能解释产品为什么带工具，也不能据此补签第一次肯定清理耗时。宿主控制器仍确认Sandbox已停止、管道EOF。
3. 修好观测后独立执行一次仅取证入口，明确工具为get_goal/create_goal/update_goal。第一请求始终400，无合成回复或工具调用；diagnostic_observed=true而case_passed=false。正式managed回执与约897ms关闭均可核对。这个运行只回答工具是什么，未消费一次伪装成诊断的成功闭环重试。
4. 官方配置文档说明features.goals控制持久目标与自动继续、默认开启。先修改独立测试期望，取得32通过、2失败的红测；加入专用线程限制后，相邻183/183及五条变异通过。变异全部还原后才制作新的精确输入包，避免与实机读取源码重叠。
5. 对已定位的持久目标工具根因执行一次正式修补复验：三请求均200、零工具；新建/私测/恢复通过。两次实际Codex均取得完整退出回执；Sandbox停止及连接管道EOF确认。原失败、取证拒收、旧输入包和锁不覆盖。

配置依据：[OpenAI配置参考](https://learn.chatgpt.com/docs/config-file/config-reference#configtoml)。文档只是候选依据；真正证明当前安装版有效的是第5步，而不是检索摘要。旧临时探针额外使用strict-config，故其零工具结果不能直接外推到正式持久任务；本片不改该参数，排除了把多个变化混在一起解释的做法。

## 证据位置及身份

以下A/B/C均在`C:/Users/13015/AppData/Local/Temp/`，是已存在本地QA原件，不是已提交产物。

| 代号 | 目录 | 主要原件与结果 |
| --- | --- | --- |
| A | tokengold-managed-codex-live-20260909 | output/result.json、host-result.json、host-run.json：首次接合失败；goals-red.json、goals-adjacent.json、goals-mutations.json保存红绿和变异 |
| B | tokengold-managed-tool-inventory-20260909 | output/result.json、output/seat-receipt.json、host-result.json：仅取证并拒绝请求，接合仍为false |
| C | tokengold-managed-goals-recheck-20260909 | output/result.json、三份request及response、两份seat回执、bootstrap/host-result/host-run：修补后的正式接合通过 |

C的`verification.json`为本片证据汇总与`EC-20260909-managed-goals-synthetic`唯一结果，SHA256：`e20b7897da8b094b678a615aa609b93714fef1e5411d99d0adbbf6b44fb8415f`。其中绑定35项来源、精确32文件输入、A/B失败、十份保留锁及原件摘要。当前文档语言与最终字节审计单独归C的`language.json`、`audit.json`；它们不替代上述实际运行。汇总期间只纠正证据指针及回归测试运行环境描述，未改原始运行结果，也未追加宿主调用。

固定Codex程序SHA256：`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`。产品监督器SHA256：`e4da7a028e4643bf8e45d063f3d958464352037f5884cba8c9172affd8a32ea1`，复用已有本地构建包，未重新编译或下载。

复验时新建/恢复连接约2966/2758ms，合成响应约168/109ms；独立私测准备97ms、响应54ms。两次完整关闭约1031/968ms；原生回执分别证明根exit0、Job为空、管道EOF、泵与句柄结束。准备上限5秒、响应10秒、清理2秒均未放宽。私测请求不含ALPHA或BETA，恢复请求同时含两者；本席假令牌和假服务认证没有进入模型input。

## 已有成本与未跑项

本片最新8文件回归183/183，0失败/取消/跳过；流程墙钟6.283秒。五条变异全杀、0存活/未评估，2.375秒，源码前后摘要一致。较早52项回归、四条旧版变异及两轮观测器测试只保留对应修订，不累计成当前测试总数。

首次正式接合、仅取证、修补复验三个控制器流程墙钟分别37.335、33.179、37.702秒。全片3个Sandbox、4次实际Codex、5个回环假请求、3次合成终态，真实模型调用0、费用0。七个已记录本地检查流程加三个控制器流程共120.870秒，不是总开发时长，也不是用户等待时长；最早直接输出的三项检查、准备/阅读/审计成本没有完整计入，总成本unknown。

未跑全库、Node22、浏览器、当前正式入口的强制工具响应反例、真实模型和双好友验收。没有UI改变，因此复用旧UI证据作为历史，不称本轮浏览器通过。没有commit/push、归档Trellis或写journal。

## 授权、规则与选择

用户授权来源为DEC-20260908-005/006/007的同项目、零费用、合成隔离阶段；无需每次再请批。普通“继续”不重开已消费的付费窗口，也不授权默认driver或公开部署。

实际消费Dual v2.01的authority-and-triggers（Execution Authorization及Bounded Failure Repair）、risk-and-approval、acceptance-test-harness、review-and-self-review及governance-language-acceptance；执行证据使用semantic-contract-templates的execution_closure命名节。Trellis质量检查由当前Adaptive Primary同会话承担，不冒称独立审查。

选择仅取证、固定三步顺序、五条反例、冻结包、先完成变异再启Sandbox，均为AI在已授权范围内的测试策略，不是用户新增限制。一次已知根因修补复验计数来自Dual；断网、只读输入和退出证明属于该阶段既定测试安全边界。实际只映射指定输入和合成输出，无用户认证/资料，无全工程映射。十份锁主动保留，本片没有尝试删除，也不能说全部锁都代表仍有进程。

## 限定自审与下一责任

结论：APPROVE_WITH_NOTES，仅批准此修补及固定合成接合证据；ai_generated，同会话Primary自审，不是外部模型或真人验收。实际提供者/精确模型身份未在本片独立验证，不以载体名称假称审查独立性。外部审查未调用：self_review_sufficient，本片可由实际请求、精确单点差异、TDD和变异直接判别，不关闭安全整体或高层路线。

已对照最终源码、测试、原始请求及退出回执核查：只减少专用任务工具、不改工作会话；私测/恢复没有串历史；不把400取证当模型完成；没有清理未知被覆盖为成功；实际关闭时限与程序身份保留。若当前请求出现任一工具、私测携带游戏历史、恢复新建任务、缺任一退出证明，均推翻此限定结论。尚未验证工具响应强制执行、任意用户扩展、挂起创建到Job之间硬杀、长期流量故障或真实模型表现。

下一步继续当前正式入口的受限工具响应拒绝，并接牌桌runner做零费用同手合成闭环；优先补缺失的直接产品路径，不扩充重复握手矩阵。后续真实模型测试仍需另行明确授权。默认driver、旧锁和付费停止边界保持，好友验收不放行。
