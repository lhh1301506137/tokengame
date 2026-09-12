# 公网 HTTPS 到本机 Agent：连接证据与未完成收尾

## 结论及产品作用

真实公网HTTPS牌桌在独立浏览器中被判为Public地址空间；自动拒绝本地网络权限时请求被明确阻止，允许后通过普通网页、本机批准页、设备连接、档案保存和本席激活。最后一次的23项连接检查均通过，补上了此前本机TLS与Node人工Origin不能证明的浏览器接入环节。

**整套预检未通过。** 本席撤销的页面状态检查失败，设备关闭的浏览器等待未结束；Root精准强制关闭本次测试浏览器后脚本才返回exit1。恢复后的服务、隧道、浏览器和四端口均已确认关闭，不能把这种恢复处理写成自动顺利收尾。

本轮没有修改产品src、网页、插件或扑克玩法。新增的是仓库外QA脚本与可复核事实，仓库内仅更新决策、恢复点、规范和好友说明。只有一个合成玩家、两个fake driver实例（设备和本席）；没有Ready、开手、私测、真实Codex或模型调用，更不是双好友验收。

## 授权与实际过程

用户“授权”对应DEC-20260912-006的短期公网合成测试，允许必要的官方便携客户端下载。采用Cloudflare Quick Tunnel，只转发自建合成牌桌，Agent始终只监听本机7810，不公开Agent、仓库或用户资料。官方客户端2026.9.1的下载摘要与本地文件一致：`2837888cc0f5d58f15b6dc478376de90b4d3ba5241c7947455d1e0a0df429712`，未安装服务或登录账号。[官方发布](https://github.com/cloudflare/cloudflared/releases/tag/2026.9.1)及[测试隧道说明](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)是选型依据，不是本次执行成功的替代证据。

Trellis实施子包负责浏览器流程，检查子包提出唯一F1：通用requestfailed不足以证明LNA拒绝。Root在输入摘要匹配时接受，增加明确的浏览器拒绝原因检查。初审只对应其冻结版本，不是后续修改或最终失败结果的独立批准；没有另调付费模型。

| 尝试 | 实际结果与处理 | 外层墙钟ms |
|---|---|---:|
| attempt1 | 隧道注册成功；Root额外使用Node代理开关后公网请求ECONNRESET，浏览器未启动。只读对照后恢复默认Node网络方式 | 36319.150 |
| attempt2 | 公网页面能加载；权限虽被自动设置为denied，请求仍到Agent。后续对照发现浏览器经既有回环代理，来源分类为Loopback，不是所需Public→Loopback条件 | 35067.787 |
| attempt3 | 隧道已注册，系统DNS在30秒窗口内40次ENOTFOUND；浏览器未启动，不归因为产品接口失败 | 35471.912 |
| attempt4 | 仅独立测试浏览器直连；Public/TLS及23项接入检查通过，两个普通UI收尾检查未通过，最后强制恢复，整次exit1 | 393935.407 |

只读网络诊断2390.747ms、两个浏览器地址空间对照4136.281ms；四次执行加这两项诊断合计约507.321秒。内部浏览器耗时已经包含在外层，不重复累加。最后一次包含长时间收尾等待，不是产品连接或模型响应耗时。下载、全部编写/推理/工具检查成本unknown，不能当作完整开发成本。

attempt3后只调整外部QA的公网就绪窗口为75秒并降低轮询频率；没有调整产品超时、系统DNS/代理、证书、防火墙或浏览器安全检查。系统DNS与公共DNS的只读对比当时仅有工具输出，没有另存完整原件；不拿它补签通过。明确最后一次失败后停止，没有attempt5。

## 最后一次直接证据

- Chromium 145.0.7632.6、Playwright 1.58.2；证书正常校验、TLS1.3、secure context；服务器地址为104.16.230.132:443，三条实际请求发起方地址空间均为Public。仅自有浏览器使用`--no-proxy-server`，不修改用户代理、不关闭LNA。
- 三种浏览器可查询权限从prompt到denied，再到granted；使用限定Origin和独立context的CDP自动设置。拒绝时`/v1/discovery`得到`LocalNetworkAccessPermissionDenied`，页面诚实显示不可达；不是用户亲自看到原生弹窗并点击许可。
- 允许后打开真实本机批准页，打开页面本身不批准；点击允许后设备就绪。本机档案首次保存为第1版，本席接入采用该版。HTTP包含真实公网`/api/model/bind`和`/api/model/check`、Agent来源批准及`/v1/seats/activate`。
- 两个fake driver的created/connect/close各2，evaluate/private_test各0。普通Root脚本在浏览器总结果断言处停止，后面的几条Root断言没有执行；本片使用保留下来的实际HTTP和计数分别归纳，绝不将未执行的断言写成通过。
- 截图有拒绝态、本机批准前、设备就绪、本席就绪四份。界面的“Codex”属于通用产品文案，实际连接对象仍是fake，不支持真实模型声明。

## 收尾失败与归因边界

1. `ordinary_ui_seat_unbind`返回`seat_cleanup_ui_not_confirmed`。本机revoke与远端unbind都收到200，测试也检查了本机cleanup_ok；但失败时未保存model_state、agent.seat、driver_ready三个判据的具体值。因此哪一项不符、是否暂态或产品缺陷均为unknown，不能直接认定“解绑坏了”或“只是测试错误”。
2. `ordinary_ui_device_disable`发出请求并收到200，但整个浏览器步骤直到强制关闭才结束。源码中新增devicePage没有继承主page的默认超时，`recordCleanup`也未统一限时；部分locator等待和响应体读取缺少总截止。**无界等待保护缺失是可确定的QA缺陷；精确卡住的await与根因unknown**，原回执没有子步骤或设备页终态快照。
3. 隧道在180秒硬上限停止后，页面继续轮询产生大量cleanup期错误，最终还有request_capture_limit。这些是本次整体失败的一部分，不删除、不白名单抹平，也不把它们各自当成新的产品bug。
4. Root先重新比对PID、父PID、创建时间和独立Playwright profile，只强制关闭本次Chrome主进程26576；Node32452随后走finally并exit1。新的只读进程检查确认本次自有进程不存在，四端口无监听。两份自有临时状态目录删除，用户数据与旧锁保留；保留的便携客户端、失败原件和截图不删除。

下一轮先给QA清理步骤设置完整有界等待、保留失败分项及当前位置；用静态/离线反例验证，不先改产品或放宽成功标准。当前不继续隧道/浏览器重跑；后续恢复须结合已知修补和当时授权边界判断，不能换目录抹去本轮失败。此处不是要求扩建原生宿主安全层或购买服务器。

## 原件、身份与范围

QA目录：`C:/Users/13015/AppData/Local/Temp/tokengold-public-agent-https-20260912`。

- 唯一规范结果`verification.json`：SHA256 `c3813836ce8ef804cf3a4224b2e5da8b7debfb426d545d884447ede2223c6b95`；EC-20260912-public-agent-https，evidence_slice、acceptance=fail、state=blocked。仅当前证据切片未完成，不据此关闭F4/MVP或建立全项目停止。
- `attempt1..4/result.json`、各自before.json/tunnel.log与attempt2/4的browser-result.json保留原结果。当前attempt4绑定87项产品来源和两份QA脚本，收尾重新验证字节；旧尝试只有当时脚本摘要，没有独立完整源码副本，不宣称可精确重放旧版本。
- `network-diagnostic.json`与`browser-network-diagnostic.json`记录旧已停止域名上的只读对照；后者两款浏览器均经127.0.0.1:7890、发起方Loopback。它们只解释测试环境分类，不证明最终Public路径成功；成功分项来自attempt4自身。
- `forced-cleanup.json`在操作后重建已执行处理，并保存新的进程/端口检查；它修正浏览器原件最后两条close=pass可能带来的歧义，不改写原件为优雅退出。
- 32份旧锁不动。全局Codex配置相较上一片在本轮开始前已变化，来源unknown；本轮只哈希保护当时版本，不读配置内容或恢复旧版本。三份宿主配置本轮前后不变，不写成跨两轮都不变。
- 最终实际字节语言检查及文档、Git、预算身份核对归同目录`language.json`和`audit.json`；与执行结果分开，收尾核验通过不代表浏览器预检通过。

## Primary限定自审

`REQUEST_CHANGES`，`ai_generated`、`same_session_self`。只读复核了最终23项连接检查、原始清理失败、真实HTTP、脚本等待保护和精准恢复证据；没有把初审或实施者自述当最终批准。独立异模型复审未进行，provider/model身份未核验，不冒称真人验收。反事实：没有Public地址空间或明确LNA拒绝原因就不承认权限通过；任何未完成/强制收尾都不承认整体通过。

Dual/Trellis在本片约束的是授权、证据和失败边界，没有新增玩家部署要求或逐测试请批。产品源未改，未重跑全库、Node22、旧TLS/宿主矩阵、真实模型或双好友；DEC005成功即停、预算和默认driver/隔离声明保持。不commit/push，不归档或写journal。下一有效工作是修测试清理与诊断，再收敛好友同版本分发和双设备真实AI验收，不继续重复已通过的宿主矩阵。
