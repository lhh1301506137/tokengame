# 零轮任务重连修复与完整网页首条公开的剩余缺口

## 裁决与范围

2026-09-12，用户明确“可以，继续推进开发”，依据为 `DEC-20260912-002`。按可信好友 MVP 收敛工程重点：保留 Web、权威服务、本机 Agent 与独立游戏任务，复用已有受管设施；本片不扩建任意工具/插件沙箱，不改变 L0–L2。Sandbox 是开发验证设施，不是玩家安装要求。

**已修复**：新游戏任务只连接、零模型轮次关闭后，可以由新 driver 实例恢复原 ID。**仍未通过**：完整网页两版档案到双方公开的合成闭环；已通过重连和档案采用，首条气泡前请求被合成端点拒收。两项不能合并成“AI 已能正常公开”或“MVP 已完成”。

## 实现与依据

本片唯一产品代码修改为 `src/host/codex-app-server-client.cjs`：仅 `materialize:true` 的新专用任务显式请求 `historyMode:"legacy"`、非临时；核对实际模式后等待 `thread/name/set` 的空对象 ACK，再由已有 driver 写入 owned 并报告就绪。不执行 `thread/read` 或隐藏模型预热。旧任务只恢复，不迁移、不改名、不替换或删除；临时私测与缺省低层探针不变。

安装版直接观察为 Codex 0.153.4、缺省 paginated；官方当前网页的缺省说明不能覆盖该事实。核对官方 `rust-v0.153.4` 标签对应提交 `3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`：显式历史模式优先，legacy 命名路径等待持久化，paginated 元数据分支不等价。因此这次不是无前提重复旧命名方案，而是修正模式前提。源码解释候选；实际跨进程恢复才是通过依据。

固定来源：[任务处理器](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/request_processors/thread_processor.rs)、[元数据更新](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/thread-store/src/local/update_thread_metadata.rs)。下载原件、标签解析与哈希保存在下述第一片的 `upstream.json`、`thread-processor.rs`、`metadata.rs`。旧命名失败及完整读取拒收记录不改写。

## 本地验证与真实恢复

第一片目录：`C:/Users/13015/AppData/Local/Temp/tokengold-legacy-thread-20260912`。run_id 为 `48b6393c-a077-49d8-8090-3e6effedb2bd`。

- TDD 红测确实捕获未显式发送 legacy：1 项失败，330.9186ms。首个聚焦集合 19 项中 18 过、1 败，1645.3053ms；原因是新测试与公共假宿主重复发送命名 ACK，仅删除重复测试回复，没有放松产品判据。
- 最终 Node 24.13.1 的 14 文件相邻集合 477/477，13902.4744ms，失败/取消/跳过/待办均 0。11/11 变异检出且源码还原，17667.263ms。不把早先重复集合再相加。
- 一次断网 Sandbox、两个实际 Codex，零模型请求：新建 legacy → 命名 ACK → 关闭 → 新 driver 恢复原 ID。关闭后 rollout 存在，原存储记录未改；恢复没有另建任务。
- 设备锚点取得实机证据；席位存储只有真实临时文件与假 JSONL 的本地回归，不冒称席位独立实机。两个包装关闭为 1275.2751/1029.6069ms，原生清理为 305.6322/285.4944ms；原生、监听端点、VM 停止及连接管道 EOF 均确认。

第一片 `verification.json` 为 pass，101 项来源、69 项证据、24 份保留锁；SHA256：`5f3f2f2ecee96047fea765e451623f863571d32f300af2fda3d5b94730feba3b`。`EC-20260912-legacy-thread` 仅闭合该证据片，不关闭 F4 或 MVP。

## 完整网页推进到了哪里

第二片目录：`C:/Users/13015/AppData/Local/Temp/tokengold-web-reconnect-20260912`。run_id 为 `0f2bde3d-d478-4b98-8ada-0669c67cb4d5`。实机前 `plan.md` 固定目标：沿普通页面/HTTP、真实 Agent 和后台 runner，以实际 Codex 接固定假 Responses，完成两版档案、两条双方可见公开。复用 915 项输入，只刷新四个已核验的宿主接线文件；没有改网页脚本或产品时限。

已过 7 项：设置页采样、首次设备连接、零轮断开、新页未读档案、再次设备连接、普通接入采用磁盘第 1 版且无下载/私测、保存第 2 版不热替换采用中的第 1 版。原先重连 502 的卡点已越过。随后首条公开等待 10000ms 超时，余下流程未完成；不是把另外 22 项全部标为已执行失败。

`output/result.json` 中 `boundary_error:"model_request_boundary"`，`requests:[]`；浏览器计数为 connect 3、evaluate 1、public 0、private_test 0、close 3、downloads 0。请求处理在收到正文后的校验阶段拒收，未发送固定假回复。`requests` 只收录校验通过并保存的请求，所以空数组不等于请求从未到达；实际尝试次数及具体失败断言均为 **unknown**。失败请求正文未落盘，不能从没有 request 文件推断模型未运行，也不能将此直接归因于真实模型速度或产品请求错误。

实际查看 `output/browser/failure.png`：两席牌桌在第一手、设备已连接，但公开时间线无气泡。页面错误 0、清理错误为空。三个实际 Codex 均有肯定退出：包装关闭 1325.6184/1143.7396/1332.6429ms，原生清理 44.9895/292.8918/298.6669ms；监听、VM 停止和连接管道 EOF 确认。没有第二版公开证据。

第二片 `verification.json` 为 incomplete / acceptance.fail，103 项来源、126 项证据、25 份保留锁；SHA256：`98339bf5c28e316738f2fd8e479ff6ae2f6d38a5ab794c550453cfb3deab4f00`。`EC-20260912-web-reconnect` 的 blocked 仅指该证据片未通过，不新增全局授权门。

## 证据修正与成本

第二片离线核验最初错误地将 guest 原回执字节哈希与 JSON 重排版导出文件哈希等同，已保存 `verification-initial-failure.json`。只修离线核验：重新校验导出内容/run_id/原退出合同，导出文件按自身字节纳入证据；guest 原 SHA 只是现场观察，原字节未导出，不能事后声称重新验证了原字节。没有因此重跑实际宿主或改变通过标准。

收尾自查另发现第二片回执生成器沿用了“两个版本各有公开可见验证”的成功范围措辞，并在失败观察中列出未生成的 `request-1/2.json` 预期路径。**更正**：本次两版公开均未验证，实际请求失败证据只有 `result.json` 的拒收及零条已保存请求；不存在的路径不是原件。原回执不覆盖，当前更正同时写入收尾 `audit.json`，不能按该旧措辞补签成功。

第一片六个已记录流程合计 78892.523ms（含 stage 4079.375ms、host-run 41267.1867ms）；第二片 stage 38257.29ms、host-run 181834.2477ms，合计 220091.5377ms。两片上述记录合计约 298.984 秒，不含全部研究、编辑和最终 audit，不是完整开发成本；浏览器内层耗时不与外层重复相加。

两片合计 2 个 Sandbox、5 个实际 Codex，真实模型调用和费用均 0。第二片合成请求尝试数 unknown，不把零已保存请求写成零消耗推理。保留 25 份锁不代表仍有 25 个进程活跃。未跑全库、Node 22、重复原生工具矩阵、付费模型或双好友异地十手。

## 限定正式自审与后继

检查类型为 `same_session_self`、`ai_generated`，不是独立或外部评审；审查使用的精确模型身份 unknown。本片零轮兼容修复裁决为 `APPROVE_WITH_NOTES`，完整网页公开仍为 `REQUEST_CHANGES`。按 `self_review_sufficient` 处理这个窄修复：此前实机反证、固定版本源码、精确红测与本次原 ID 直接恢复已覆盖关键假设；旧顾问包保留但未外调，不冒称已被第二模型审过。

反例检查：显式 legacy 被忽略、临时任务、坏 ACK、取消与同批工具事件仍拒绝；旧 ID 不自动替换、旧记录不迁移，零轮没有隐式模型调用。设备/席位两个真实调用者均有本地覆盖。底牌/凭据/来源隔离、OFF 迟到拒收及现有 2 秒清理合同未放松；默认 driver 关闭、`tool_isolation:not_verified`、真实费用窗口不重开。

后继由 Primary 先给合成端点的请求校验补固定分项错误码和不含正文/秘密的最小结构摘要，离线正反验证诊断，再选择最小聚焦复验；不猜根因、不延长产品时钟、不盲跑完整网页或重复安全矩阵。旧失败、用户配置/认证/模型、旧任务和锁均保留；无 commit/push/archive/journal。收尾 `audit.json` 仅核对源码、原件、锁、文档语言及 Git 状态，不能把产品未通过改成通过。
