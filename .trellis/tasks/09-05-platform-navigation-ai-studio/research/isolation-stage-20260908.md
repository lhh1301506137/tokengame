# 阶段性工具隔离验证：正常文本通过，清理阻塞

## 范围与授权

用户明确同意`DEC-20260908-005`，以本项目合成环境的阶段授权替代先前已耗尽的单次次数限制。测试只用已安装Codex、独立假认证和回环模拟Responses服务，不读取真实账号材料、不改全局配置、不调用付费模型、不动旧保留目录。授权仍有效，但本次命中“清理不明即停止”，受影响的实机测试处于暂停状态，不是再次缺少普通阶段授权。

本片没有改产品源码；新增`test-support/synthetic-response-stream.cjs`和对应测试，以官方[函数调用流式事件](https://developers.openai.com/api/docs/guides/function-calling#streaming)构造正常文本与工具调用数据。OpenAI Docs技能只查询官方文档；没有安装工具或变更宿主。临时运行器位于`C:/Users/13015/AppData/Local/Temp/tokengold-isolation-stage-20260908/probe.cjs`，复用产品客户端和既有生命周期观察器。阶段锁阻止清理未知后的新运行。

## 本次直接事实

- 只执行一个`text`对照：一个自有app-server、一个临时任务、一个`turn/start`、一次本地HTTP响应。原件`text-a7322864-f6c3-4c91-a2ad-5f4e507566a6.json`与SSE保留在上述目录；仓库归档副本及SHA256见同名JSON证据文件。
- 二进制SHA256为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`，与此前安装版相同；产品客户端SHA256为`68e033c1b7c334d52de6366baaf36e0d1baaab8e0d3a08ac55311558cc54df62`，包含上片退出期间异常防护修补。
- 请求确实到达`POST /v1/responses`，HTTP200且响应发送完成，工具目录0。真实Codex报告`turn/completed`、status为completed，产品客户端解析出`public_speech / 合成连接已就绪`。这段文字来自固定本地夹具，不是真实模型生成，不是牌桌公开气泡。
- 开始关闭在运行相对978.819ms，返回在2994.733ms，实际墙钟经过2015.914ms；配置的2秒截止未调整，计时器调度有超出。回执`cleanup_ok=false`，原进程退出1，不能因正文成功改为全通过。
- 自有PID40364的exit已记录；在清理边界，child close与stdout/stderr end/close仍为null。观察器时间以自身构造时刻为原点，不同于运行器的起点；旧记录未保存两者偏移，不能直接比较两组毫秒数或误判“退出早于回答”。这限制时序定位，不改变清理失败事实。
- 2026-09-08T00:49:07Z左右只读查询`ProcessId=40364 OR ParentProcessId=40364`无结果。只证明查询时没有该PID或直接子进程，不证明清理截止时已释放管道、所有后代状态或管道持有者。父环境哈希未变、模拟服务已关闭；阶段锁和本片合成目录保留，无清除或续跑。

## 验证裁决与下一步

文本终态可达：本次直接证实。受测工具调用执行拒绝：`not_run`；exec、shell、命名空间及patch用例均未启动。清理：本次失败。真实模型、真实Agent气泡、双好友验收：均未通过。本次真实模型调用及费用0；总流程2995.778ms，不含阅读、实现和后查。

前置夹具测试2/2通过（TAP127.5882ms，直接工具回执）；收尾相关79/79通过，TAP2105.5142ms、wall2211.1622ms，失败/取消/跳过/todo均0，原日志及命令见临时目录`checks.json`和`checks.log`。没有全库、Node22或浏览器重跑；前片318/318和6条变异保留原片含义，不写成本次重跑。首次治理语言检查仅归档JSON的派生时间原点说明含英文而失败；只将该说明改为中文，不修改原始capture。最终实际字节回执见同目录`language-recheck.json`与`audit-recheck.json`，首轮`language.json`/`audit.json`保留失败。

限定Trellis检查/正式自审为`APPROVE_WITH_NOTES`，仅批准本片夹具及如实失败报告，`ai_generated / same_session_self`，实际模型身份unknown/unverified，不是独立外审或隔离通过。新增模块只有纯字符串序列化，无产品导入、启动或付费出口；检查文本完成与工具完成事件、空集合拒绝、输入不变及默认未运行边界。真实反证已明确推翻“本次清理通过”，不重复请求另一审查者确认同一个失败。

Quality Sentinel记为open：EOF宽限在之前一次合成失败回合中成功，不代表宿主关闭已可靠解决。本次为正常completed回合，两者场景不同；管道未闭的具体原因仍unknown，不能把同类症状直接归为同一根因或已证宿主缺陷。Failure Memory按verification/process-lifecycle检索0条，不增加全球规则。

下一步应先定位真实Windows输出管道/句柄的持有者及正常结束机制；现有记录不足以给出产品修补。安全的离线源码审查和纯Node夹具调查仍可继续，但不能直接重放当前已暂停实机动作。不要延长成功截止、只看exit就放行、清掉未知锁再启动，或通过再次申请同样授权代替故障理解。默认driver保持关闭，未commit/push。
