# 空任务生命周期兼容性：只读顾问输入

状态：package_ready_external_review_pending。此文件未发送给外部模型，不是审查结论。mode=package_only，external_runtime_invocation_authorized=false；实际调用的carrier/model/configuration/scope尚无本次完整用户授权。本包不授予修改、运行模型、替换主力或继续实机权限。

## 只读范围与合同

项目H:/tokengold/tokengame。游戏driver需要新建独立专用任务，零模型turn连接后关闭，再由新实例恢复原ID。已有任务可能包含私密历史，不得自动替换、删除或假定未使用；未知创建/清理记录必须保留围栏。设备与席位分别存储，但共用driver.connect。不得将网页参数传入宿主路径/模型选择，不隐式warmup，不修改用户认证/配置或扑克时钟。

输入只包括下列实现、合同和执行原件；不要读取作者的自审裁决、聊天推理、历史评分或无关项目文件。当前尚无真实模型预算，不应为诊断调用任何模型。

## 绑定输入

- 当前源码：src/host/codex-app-server-client.cjs、codex-game-driver.cjs、managed-codex-client.cjs、src/agent/server.cjs、device-state.cjs、src/shared/game-task-state.cjs。
- 当前测试：test/codex-thread-materialization.test.cjs、game-task-state.test.cjs、seat-game-task-isolation.test.cjs、test-support/empty-thread-diagnostic.cjs。
- 验收合同：QA目录的plan.md；禁止从当前实现倒推“只要文件出现就算可恢复”。
- 当前精确来源摘要在`C:/Users/13015/AppData/Local/Temp/tokengold-thread-read-20260912/package-source.json`的source_files中。该文件SHA256为`fe2df9cad2f55f110e5fea049136bb89feb647d73b7fdac767fdfae3f6fbf9e2`；先按摘要校验所读文件，不将其余文件自动加入范围。
- 身份原件：`C:/Users/13015/AppData/Local/Temp/tokengold-empty-host-identity-20260912/output/result.json`，initialize userAgent含0.153.4，thread/start historyMode为paginated。其input包含执行时旧版源码，不用当前源码冒充该历史版本。
- 当前实机原件：修补QA目录的output/result.json、output/receipt-1.json、host-result.json、input/manifest.json。一次thread/start后thread/read返回-32601，模型请求0；第二次连接未执行，关闭后rollout普通文件存在。已知数据只有错误正文31字节及SHA摘要，不猜补原文。
- 当前本地原件：修补QA目录的adjacent.json（281/281）及mutations.json（10/10），假宿主支持空历史读取，不能替代实机。
- 固定上游源码：`C:/Users/13015/AppData/Local/Temp/tokengold-thread-materialize-20260912/upstream-thread-processor.rs`，SHA256为`5a195ff5b95360d9183f7ec40dc1a5501fa8da0f8a8533c3b83ebfcecabdbd75`；upstream-metadata.rs SHA256为`cb824dfaf5a2381c352b32289de12a0b932c80cc15153dfadf74cb84948d7f18`。固定提交c62d191c4c8c0cab7045fca6efc399197334bb6c，与安装二进制对应关系unknown。

## 可直接转交的提示词

请只读上述精确范围并逐项验证输入摘要，独立检查空任务创建/关闭/恢复的兼容性缺口。区分实际RPC行为、文件存在、上游源码推测和本地假宿主前提；不要接受作者的结论作为事实。重点检查是否把某一版本的完整历史读取能力误当成通用持久化保证、read失败但rollout出现能证明什么、设备与席位及旧任务保护是否会受到候选影响。

返回有证据链接的finding，按合同误读、可执行问题、取舍、噪声分类；如没有finding明确写没有。可以提出最小缺失证据与兼容方向，但不能代替用户改变价值/风险/路线，不能给出最终验收放行，不运行测试、宿主或模型，不修改任何文件，不删除旧记录。若现有原件不足以确认内部根因，写unknown，不轮换RPC试错。
