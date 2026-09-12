# 公网普通接入复验：连接通过，两个收尾仍失败

## 结论与证据

DEC-20260912-007授权后实际执行一轮，23项浏览器接入检查全部通过，五项清理中三项通过、两项失败。本轮没有卡死或强制关闭浏览器：脚本正常产出失败回执，所有本次服务与端口关闭。整套预检仍为incomplete，不能关闭F4/MVP或代替好友验收。

总回执：`C:/Users/13015/AppData/Local/Temp/tokengold-public-agent-recheck-20260912/verification.json`，SHA256：

```text
3c594180a0ad554ca69adee864b259b3928153ef073a100b1334986a3fd042d8
```

本片只新增外部QA启动器、原件和治理记录；没有修改产品源码、网页或上片清理函数。原失败及离线修补证据均保留，不能由本次授权或部分通过改绿。

## 实际操作与结果

路径为随机公网HTTPS牌桌 → 独立Chromium → 拒绝本机网络访问 → 自动允许该Origin的权限 → 正常本机确认页批准 → 设备连接 → 保存合成档案 → 接入本席 → 撤销/断开/关闭。牌桌与Agent均真实运行，仅driver为假；AI保持OFF，没有Ready、发牌、私测或模型调用。

| 检查 | 本次事实 |
| --- | --- |
| 真实公网、TLS、页面及权限 | 23项全通过；来源确为Public，拒绝路径有明确LNA拒收及错误UI，允许后正常接入 |
| 撤销本席 | 本机回执200、cleanup_ok=true，远端解绑200；但页面model_state仍host_seen，本机seat=inactive、driver_ready=false，判失败 |
| 断开网页来源 | 200、cleanup_ok=true、页面approved=false，通过 |
| 关闭设备 | HTTP200、页面已显示“已处理，可以关闭此页。”；测试停在device_response_json，累计截止触发，正文ok值unknown，判失败 |
| 关闭浏览器 | context与browser均普通关闭通过，无意外先断线；OS级优雅退出仍unknown |
| 外层资源 | 两个假driver均关闭；Agent cleanup_ok=true、隧道收到停止并确认管道结束，四端口新连接均被拒绝；没有强制杀浏览器 |

页面身份、非空、无框架错误遮罩和交互均有直接证据；控制台只含预期的LNA拒绝与批准前409，没有未解释错误。浏览器为Chromium145.0.7632.6、Playwright1.58.2，1440×1000窗口，全页截图已由Root目检。使用已有独立Playwright流程：专名Browser技能未列出，但统一/内置浏览器能力存在；本片选择可复验的隔离权限场景，不表示整体浏览器能力缺失或调用失败。不使用用户Chrome资料、改系统代理或跳过TLS。

原件位于同QA目录：`attempt1/before.json`、`attempt1/result.json`、`attempt1/browser/browser-result.json`、四张截图、`attempt1/tunnel.log`及`command.json`。主launcher在browser整体失败后中断，后四项通过断言没有执行；Root只读核对原计数和HTTP记录，另记retrospective，不回填原运行checks。

## 原因边界与下一修补方向

已确认的是两个验收失败分项，不是“两处产品根因已证明”。

1. `web/table/table.js`的700毫秒轮询会替换当前pollAbort；`refresh()`返回时若controller不是最新启动者，就丢弃结果。解绑处理虽然等待refresh，等待结束却不保证新视图已应用。源码允许这种状态滞后，是本次host_seen的候选解释；本次未保存view响应正文和完整请求时序，具体因果仍unknown。不能简单延长QA等待掩盖潜在刷新问题。
2. `src/agent/server.cjs`的关闭路径返回正常对象并由send写出JSON；本机页面仅按fetch响应的r.ok显示成功，不读取正文。服务端完成事件、页面成功文案与Playwright读取正文是不同观察点。本次只能定位到后者超时，不能断言设备未关闭，也不能跳过正文检查把整项改绿。

同类收尾失败在修补后复验仍出现，按007与Dual有界失败规则停止进一步同范围修补和公网重跑。本片只做了源代码/原件核对；需要用户明确恢复后，由Primary先用最小离线反例处理页面刷新接线和响应采集，再决定是否需要公网。不要换域名盲跑、重复宿主安全矩阵或改变成功标准。

## 身份、复用与成本

- 一次真实隧道、一次真实浏览器；产品Codex、真实模型、私测及费用均0。005仍成功即停，旧费用预约不释放。
- 87项产品来源、32份旧锁、三份当前宿主配置和固定输入摘要均保持；仅说明本片前后不变，更早全局配置变化来源unknown的历史不撤销。
- 复用原二进制、修好的browser-flow与清理helper；14项离线单测、三条变异和旧本机HTTPS矩阵均未重跑。新launcher只做语法、默认和导入检查，各exit0；VM两入口副作用尝试0。
- 外层命令81414.4796毫秒，其中内部运行81078.6843毫秒、浏览器43979.439毫秒。内外嵌套不相加；三条静态命令合计228.7111毫秒另列。这不是完整开发成本或真实AI延迟。
- 每次最多5分钟的上限未触发；本轮不到82秒结束。仅删除本次生成的合成Agent状态和隧道空配置目录，旧锁、失败原件和截图保留。没有用户文件删除或提交推送。

## 限定审查与收尾

Trellis实现代理只准备新外部launcher，Root逐项阅读实际差异并亲自执行。既有检查代理独立复算本轮原件与身份，报告归QA的`review.md`；这是延续的检查上下文，不宣称不同模型、全新上下文或真人验收。

Root正式自审：`reviewer_scope: same_session_self`，`evidence_origin: ai_generated`，结论`REQUEST_CHANGES`，仅针对完整公网预检。直接反证是两条cleanup失败，不能被23条绿勾、资源最后关闭或上片离线通过抵消。允许陈述连接链及有界退出已观察；不允许陈述完整清理、双设备、真实双AI或MVP已通过。默认driver关闭、tool_isolation仍not_verified，不扩建通用安全层。

本片execution_closure为evidence_slice、state=blocked、acceptance=fail，只固定本次事实，不控制重要节点完成。授权/当前恢复点、STATUS、路线树与规范指针同步；最终实际字节语言检查和Git/身份核对归同QA的`audit.json`。
