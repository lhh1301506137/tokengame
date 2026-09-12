# 宿主退出分项取证与独立时限修复

本报告保留上一开发切片的时点事实。后续DEC-20260908-003已获批准并执行零任务启停，结果另见codex-startup-shutdown-20260908.md及同名.json；下文“尚未执行”指本报告原收尾时点，不再作为当前待批状态。

## 当前结论

沿DEC-20260908-002的长期同路线开发授权，新增仅诊断的子进程事件记录，修复通用请求错误采用模型回合上限的问题。没有修改清理成功条件、2秒清理上限、默认driver、用户配置或费用授权；没有再次启动Codex，也没有模型调用。旧合成捕获仍为failed_cleanup_unconfirmed，根因unknown。

## 实际诊断与反证

- Node官方[child_process文档](https://nodejs.org/api/child_process.html#event-close)区分exit与close：进程退出时标准I/O可能仍开着。它只支持区分观察指标，不证明上次Codex失败由继承管道导致。
- 仓库外`C:/Users/13015/AppData/Local/Temp/tokengold-tool-isolation-20260907/node-lifecycle-once.cjs`仅启动自写Node夹具、回环控制通道和真实产品客户端，不运行Codex。首轮36.4382ms，exit1/app_server_invalid_request，未完成任何场景；初版失败输出没有逐场景清理字段，不补写肯定回执。
- 当时将夹具requestTimeoutMs从2000改为1000，与turnTimeoutMs对齐，保留原脚本和结果，唯一修订为`node-lifecycle-once-r1.cjs`。执行254.1851ms、exit1：normal及inherited场景实际cleanup_ok均true，后者与“应复现清理超时”的假设相反，停止后续实验。signal_not_delivered场景未运行。两个实际完成场景都记录fixture_containment_ok=true；它只覆盖自有直接进程和控制通道，非全机/任意后代进程审计。后查未见该脚本的Node命令行进程，没有杀其他任务。
- 修订版正常场景exit/close在观测起点后107.339/107.425ms，尝试继承管道场景143.685/143.705ms。不能据此断言Windows永不出现继承管道问题，也不能认为旧Codex已恢复。原始两份回执SHA256分别为9b64bd95e05588d7d00698a30faa5a8af0a789b2fdc6b16f814574977126b0c3与330b429b802dad5077c390c953d04e65925482adde35ae4e40bed9bf22304c27，均不改标pass。

## 已交付的有限修复

1. `child-lifecycle-observer.cjs`只收集至多4个自有child的PID和8种固定事件的相对时间，超额标truncated。没有正文/参数监听、错误吞噬、计时器、进程控制或外部I/O；回执拷贝且可移除自有监听。null表示没有可靠观察，不表示仍活着或已结束。
2. 既有显式私测CLI通过内部clientFactory使用观测器，返回时冻结process_lifecycle再脱离监听；不是新增启动入口或重新授权旧测试。默认CLI实际仍返回disabled。测试用spawnHost仅是可信代码依赖，不可从CLI、网页或模型输入。
3. 首次Node夹具失败进一步暴露真实请求校验缺陷：配置分别接受两个时限，但request却按turnTimeoutMs拒绝默认握手预算。新增假JSONL用例先RED（1项0过1败，app_server_invalid_request），将request校验改为requestTimeoutMs后通过；runStructuredTurn继续独立使用turnTimeoutMs，turn/start仍取请求预算与回合剩余的较小值。此修复不是上次Codex退出问题的根因修复。

## 验证及成本

最终客户端SHA256为d66907d2ad58c6d1e0feaa9b4bc5119ab3c6f7e0c2df3daada78b0d793d6133d；观测器为203b8c738b333faec481da6106e4af28434a748aadcb7c6c7501b646f163cb72；私测诊断入口为fa48416514f961fc893722241934aa1953fd75e14e624ac9a47577d773a615ab。它们分别对应最终全库输入，不以旧8cf029的合成捕获替代当前实机证据。

- 初始观测器/探针10/10，wall235.7788ms。接线和旧相邻回归105/105，TAP925.1134ms、wall1041.537ms。最小最终支持文件哈希检查12/12，TAP218.5775ms、wall354.484ms。
- 超时回归RED为1/1失败，TAP101.5461ms、wall221.9398ms；修复后相关106/106，TAP934.6389ms、wall1054.8062ms。失败/取消/跳过/todo均0。
- 四条观测器/接线变异全部KILLED，wall1554.7736ms；后加时限回归变异1/1 KILLED，wall950.9499ms。两批存活和未评估均0、源还原；不是五条在最终版本上合并重跑。
- 最终全库`node --test --test-reporter=tap --test-concurrency=1 test/*.test.cjs`，Node24.13.1：2082/2082，fail/cancelled/skipped/todo均0，TAP110248.1349ms、wall110391.7711ms。实际命令、日志、输入哈希在相邻QA目录`lifecycle-full.json/.log`；本轮QA收集器把test-support全目录纳入哈希，最终全库前后源码一致。较早收集器只绑定src/web/test/mutations，不能冒称当时覆盖全部测试支持字节。
- 未重跑浏览器、Node22、CI、全套变异或真人验收。原Codex捕获是旧8cf029客户端字节；新的请求时限修复不能继承其动态实测为本版通过。最终全库是脚本模型证据，不证明真实AI。

## 自审与恢复

主线程same_session_self按Trellis复核：观测器只影响诊断回执，不改变业务判定；端到端假JSONL失败用例和删除接线的变异证明收集不是孤立空壳。超时修复有直接RED与反向变异，模型回合越界仍零turn请求。carrier=codex_desktop，模型/提供商身份unknown/unverified；不是独立模型审计。此L3切片APPROVE_WITH_NOTES，宿主退出根因与MVP主链仍未通过。

下一项有价值的实机证据是仅做Codex initialize/initialized的启停诊断：合成环境、一个自有进程、5秒握手、2秒清理，零thread/start、零turn/start、零真实账号/模型，保留分项事件。该动作尚未执行；原单次失败窗口已停止，继续不自动恢复。旧合成临时目录因工具策略拒绝仍保留，不绕行删除。没有commit/push。
