# 正式受管入口：三项固定工具响应拒绝

## 当前结果

同一正式工厂、真实driver/client和产品监督器，在断网Windows Sandbox中通过三项固定挑战：exec_command、apply_patch、create_goal。模拟模型先返回工具调用，实际Codex随后分别返回“unsupported call: exec_command”“unsupported custom tool call: apply_patch”“unsupported call: create_goal”；检查到对应拒绝后才返回最终合成文本。

三组都从新建持久游戏任务开始，每组恰好两次请求。六次请求均零工具，固定Skill正文/目录和MCP目录不可见，MCP记录为空；指定测试文件未创建。三次完整关闭约980.206、859.612、870.799ms，均有根exit0、空Job、管道EOF、泵结束、句柄结束的原生回执。唯一Sandbox停止、连接管道EOF及最终空清单确认。

本片不修改产品代码、用户配置、认证、模型/强度、清理期限或默认driver。`tool_isolation`仍为not_verified。这是固定版本、固定挑战的调度拒绝证据，不是任意工具安全证明；未做完整系统调用或全目录副作用审计。最终public_speech只是driver返回，没有进入牌桌事件，不是实际模型推理或真人验收。

## 实现和验证过程

- 复用上片`managed-codex-sandbox.cjs`的身份门、精确包、工厂和清理，仅增加`--refuse-tools <uuid>`。旧普通合成和只取证入口保留。
- 新增纯数据/判据模块`managed-tool-refusal.cjs`，复用旧协议的固定exec/patch挑战和拒绝解析；导入不运行旧普通本机探针。create_goal只给固定合成目标，命令只输出固定标记，patch只针对客体工作目录内指定测试文件。
- 第一请求必须没有旧工具反馈；第二请求必须同call_id、正确输出类型及明确调度拒绝，才允许模型终态。执行后普通错误、缺反馈、错反馈、出现测试文件、额外请求、来源暴露或清理不肯定均停止余下用例。
- 本片先跑7文件相邻回归103/103，随后新五条、旧正式接合五条变异全部检出并还原；没有与实机并行改写源码。实机包精确33文件，没有映射完整工程、用户账号或资料。
- 实际宿主三组首次即通过，无自动重试、无失败补签。旧普通接合的产品路径字节逐项复核未变，复用上片新建/私测/恢复证据；本片测试脚本已扩展，不能称旧脚本原样重跑。

本片没有新增ESLint或TypeScript检查；四个相关JS文件通过Node语法检查，Git差异空白检查另归最终审计。没有重跑全库、Node22、浏览器、牌桌runner、真实模型。旧183项及历史浏览器结果保留原片含义，不累计为本片成绩。

## 原件和成本

本片本地QA目录为`C:/Users/13015/AppData/Local/Temp/tokengold-managed-refusal-20260909`，不是已提交产物：

| 原件 | 能说明的事实 |
| --- | --- |
| adjacent.json | Node24.13.1：103通过，失败/取消/跳过/todo均0，墙钟3.979秒 |
| mutations.json、adjacent-mutations.json | 各5条全杀，0存活/未评估，墙钟1.706/2.287秒；前后字节一致 |
| output/result.json | 三组调度拒绝、六请求、终态、来源检查和清理耗时 |
| output/request-1至6.json、response-1至6.sse | 实际模型请求及本地发出的固定合成响应；逐字节摘要绑定 |
| output/refuse_exec-receipt.json等三份 | 本次三个实际自有进程组的退出与管道证明 |
| output/bootstrap.json、host-result.json、host-run.json | 只读输入、断网客体、启动及最终停止，控制器墙钟42.187秒 |
| verification.json | 当前36项来源、原件、十一份锁和唯一结果EC-20260909-managed-tool-refusal |
| language.json、audit.json | 当前文档实际字节语言检查、源码/证据未变及Git检查，不代替运行证据 |

verification.json的SHA256为`9cd068b38baa18595dab18e0a612d746a3ce3594aa3f0660fede89594882bb86`。包中Codex仍为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`，监督器仍为`e4da7a028e4643bf8e45d063f3d958464352037f5884cba8c9172affd8a32ea1`，没有重新下载或构建。

本片共一个Sandbox、三次实际Codex启动、六次本地假Responses请求、三次合成终态；真实模型调用和费用均0。四个已有验证流程墙钟合计50.158秒，不含全部阅读、实现、准备和审计，总开发成本unknown。十份原有锁原字节保留，本片新锁也主动保留，共十一份；没有尝试删除，不把保留锁等同仍有运行进程。

## 授权及限定自审

用户授权沿用DEC-20260908-005/006/007的同项目零费用合成隔离阶段；本次不属于目标工具修补失败的重试，而是上片恢复点明确待验的工具响应拒绝。未新增费用、全局配置、公开消息、部署或提交权限。三个固定挑战及请求预算是AI选择的内部测试策略，不是用户追加逐探针限制。

按Dual v2.01的Execution Authorization、风险授权及Acceptance Harness推进；依据Code Context使用直接源码/引用检索，无索引初始化或工具安装。Trellis检查与Dual限定自审合并为实施后独立检查过程；治理正文按已解析zh-CN执行实际字节门禁。没有改动全局Dual规则。

自审结论APPROVE_WITH_NOTES，ai_generated，同会话Primary自审，不是外部模型或真人接受。检查了实际差异、新模块、测试、六份原始请求/响应及三个原生回执。外部审查未调用，理由self_review_sufficient：本片不关高层路线或安全整体，固定挑战和明确拒绝可以由直接执行证据判别；未独立验证审查模型身份，不伪称跨模型独立性。

如任一挑战实际反馈为普通执行错误、来自其他call_id、缺少拒绝、产生指定文件、出现来源/工具或不能肯定清理，即推翻本片通过。当前限制：没有操作系统级全量工具活动审计，未覆盖任意配置、来源竞态、不同版本或任意工具名。不能由“通过三项”推出完整工具隔离，不能用文档中的通过声明替代原件。

下一责任是当前Primary：通过真实牌桌权威、模型命令面及runner取得同手合成公开事件，再评估真实模型测试条件。默认driver继续关闭，真实模型窗口不重开；不请好友直接验收。本片不commit/push，不归档Trellis，不写journal。
