# 空任务生命周期：停止后的只读排查

本片只检查代码、已保存证据和官方文档，没有修改产品/测试源码、启动Codex或Sandbox，也没有模型请求。上一片`EC-20260912-thread-materialization`的`blocked / acceptance.fail`保持；用户本次“继续”只推进允许的调查，不解除同根因修补停止。本文是静态研究附录，不是新的产品验证结果。

## 1. 根因类别与已知边界

主要类别为E（隐含假设）和B（跨层合同）：本机归属记录的`owned`表示我们取得了任务ID，不等于宿主已经保存了可恢复历史。D（测试条件缺口）同时存在：假宿主可以在命名时人为加入durable集合，但当前安装版已经直接否定这一前提。

这不是已查明的宿主内部bug。安装版命名ACK成功、关闭后rollout不存在、原ID恢复拒绝，是直接事实；宿主为何没有持久化仍unknown。实际测试二进制SHA256为`e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75`，Windows文件版本元数据为空，不能由文件大小/路径推断其源码版本。没有为查版本而在普通本机执行该程序。

代码依据：`codex-game-driver.cjs`的新建路径先写creating，合法返回后写owned；`game-task-state.cjs`只有creating/owned/cleanup_unconfirmed三个状态，runtime仅保留ID、模型、提供商和推理强度。它没有“从未发出模型请求”“已持久化”等可恢复性证明。

## 2. 为什么上一候选失败；为什么不能立刻换另一个RPC

命名候选只增加元数据操作和ACK等待，没有取得宿主跨实例恢复保证。当前277项/6条变异仍是上一片的本地证据，没有在本片重跑。

[官方App Server文档](https://learn.chatgpt.com/docs/app-server#threads)将`thread/read`定义为读取已保存任务，`includeTurns`用于包含历史；文档没有承诺该接口可作为空任务保存操作。该页面还把paginated创建及完整历史读取描述为尚不支持。因此不能只因接口名称是read，就承诺“既无副作用又能保存”。本次确实通过官方文档工具搜索并读取了该页，不依赖搜索摘要。

已保存的固定源码提交`c62d191c4c8c0cab7045fca6efc399197334bb6c`则有更细分支：

- `upstream-thread-processor.rs`的`read_thread_view`可从尚未物化的live snapshot返回摘要；所以读取成功也不单独证明持久化。
- `apply_thread_read_store_fields`只在includeTurns且paginated分支明确调用`persist_thread`；其他分支调用`loaded_thread.load_history`，本片未读取该调用的实现，不能补推导为持久化保证。
- 元数据命名的paginated分支只更新数据库/名称索引后返回；其他兼容分支另行处理rollout。命名与读取并非一条跨模式通用的保存合同。

源码与当前文档的支持范围存在差异，且两者均未绑定到测试二进制版本。这说明来源必须分开使用，不足以判断哪种模式就是本机根因。下一步不能把`thread/read(includeTurns:true)`直接升级成修复、强制改变historyMode或连续试多种RPC。

源码副本位于上一片QA目录，SHA保持：thread processor为`5a195ff5b95360d9183f7ec40dc1a5501fa8da0f8a8533c3b83ebfcecabdbd75`，metadata为`cb824dfaf5a2381c352b32289de12a0b932c80cc15153dfadf74cb84948d7f18`。这些是本地读取的固定源码证据，不是安装版执行结果。

## 3. 防止再次误判

| 优先级 | 机制 | 具体措施与当前状态 |
|---|---|---|
| 高 | 验收区分 | 上片已有实际同ID恢复、零模型及清理判据；本片保留失败，不用ACK替代。 |
| 高 | 数据围栏 | 旧owned不能自动推断为“可安全丢弃的空任务”；creating和cleanup_unconfirmed不能被新状态绕开。现有围栏未修改。 |
| 高 | 版本证据 | 后继验证先取得当前宿主版本/历史模式或明确unknown，再判断来源适用性；尚未实测。 |
| 中 | 规范 | 在harness-driver规范补充owned与宿主持久化、live read与跨实例恢复的区别；不新增全局规则。 |

## 4. 影响范围及候选取舍

`src/agent/server.cjs`的`connectHost`使用设备级`readGameTask/saveGameTask`；`activate`使用`seatGameTaskStore`。两者都调用同一driver.connect，并要求ready后才分别报告设备连接或启动席位runner。因此这是设备和席位共用的生命周期边界，不能只修设置页的一次重连。

`device-state.cjs`还拒绝席位归属ID替换、清理未知降级及creating重入。这些保护仍有价值，不应为恢复成功而删除。现有记录缺少模型请求是否曾发出的证据，故“恢复失败就新建”会混淆无历史、历史丢失和未知结果，不可采用。

两个技术方向仍只是待评估候选，不是新路线确认：

1. 找到当前安装版明确支持的零模型持久化边界。若存在，可保留现有连接时创建模型；应以关闭后原ID恢复验证，不以摘要或命名ACK验证。
2. 若不存在，再评估将宿主连通与可恢复游戏历史分开管理。推迟创建可能减少空任务，但会影响ready含义、模型来源展示和设备/席位共用driver，不能把配置值冒充实际运行信息；需要明确新旧状态兼容，不能直接删除旧记录。若改变用户可见连接承诺，须另行对齐，不由本片研究授权。

推荐先做第1方向的版本/能力定点核对，不立刻实施第2方向。架构标签或改动文件数不是决定依据，实际支持能力和已确认连接体验才是。不会因这一局部缺陷重写扑克内核或扩大到Claude适配、长期记忆和公开大厅。

## 5. 知识保存与后继

已更新本任务恢复点和harness-driver规范；没有`src/templates/markdown/spec`目录，不伪称已同步模板。按manual_closeout不commit/push，覆盖Trellis排错技能的通用提交建议。当前默认driver关闭，工具隔离及完整Web/F4/MVP不升级。

旧失败证据及其收尾核验保持原字节；本次来源/规范/研究文档和中文检查结果归`C:/Users/13015/AppData/Local/Temp/tokengold-thread-lifecycle-inspection-20260912/audit.json`。该audit只证明静态来源/文档收尾，不证明任何新RPC可行。

本片实际新增产品测试、浏览器、Codex、Sandbox和真实模型运行均为0，不新增实机锁。耗时不与上一片108.860秒混算；完整调查成本unknown。后续产品修补与断网零费用复验仍等待明确批准，技术方案由Primary负责，不要求用户选择某个RPC。
