# 双 Agent HTTPS 合成接线预检

## 结果及产品作用

新增可重复使用的本机HTTPS预检：两套独立LocalAgent通过真实TLS连接同一真实beta牌桌，各自用默认后台runner产生一次合成AI公开，两位玩家的正常投影均有正确归属的同手消息。最终20项新增入口/判据、128项相邻测试和27项集成检查通过。没有修改产品src、网页、插件、扑克玩法或宿主配置；新增的是测试支持、规范与好友指引。

它补上了新Agent路线此前只有单席HTTP或假fetch所不能证明的“两份本席连接同时经TLS工作”证据。仍是同机动态双端口、Node人工Origin头和假driver，不是浏览器LNA、两个远端设备、真实AI、十手或好友签字。当前不能宣布MVP验收完成。

沿已确认路线和长期合成验证授权推进，Dual/Trellis帮助保持上述证据边界和审查收尾，没有新增逐测试审批。真实模型窗口DEC-20260912-005仍成功即停，本轮实际Codex、真实模型和费用均0；预算、manual_closeout唯一归STATUS.md。

## 实际实现与审查

1. 只读探索确认无需改产品协议：LocalAgent支持不同临时状态目录和动态回环端口；beta的publicOrigin只签发外部连接地址，自身仍是HTTP。仓库没有现成TLS夹具，使用机器已有OpenSSL创建一次性测试证书，不安装依赖。
2. 实施子包仅新增two-agent-https-acceptance.cjs及同名测试。父脚本明确--run后创建临时证书，只在自有Node子进程通过NODE_EXTRA_CA_CERTS增加信任，不关闭校验或导入系统证书。TLS代理和beta都只监听回环；同一Origin各自正常来源批准、Cookie/CSRF、grant、设备连接、档案保存和本席激活。
3. 两席先OFF，在真实Ready倒计时进入第一手后开启。OFF→ON会清旧待办，因此使用一条正常chat.say同时触发两席；不注入时钟、fetch、runner或权威，不手工tick或代下注。每手限一条公开，假driver各返回不同固定标记。
4. 首版真实TLS运行通过；Root要求补上按A/B区分的check/take/start/resolve统计，而不只保留模型路由总数。随后Root实跑16项判据及完整TLS组合，初版原件保留，不回填新计数。
5. 新上下文只读审查在冻结输入匹配时提出HTTPS-R1-F1/P2：采集层先选三字段后查秘密，会漏掉driver输入顶层意外增加的字段。Root检查当前seat-runner确实只传四字段，没有本次实际泄漏；将其判为actionable的验证器缺口，而非产品漏洞或路线失败。
6. 一轮修补先提取原采集表达式，再让两条顶层秘密/底牌反例经过实际采集入口，红测3项中2项失败。随后要求完整四个自有数据字段及合法AbortSignal，再复制模型数据；完整20项转绿。Root直接复核源码、红绿和最终TLS，未为同一个已确定反例再启动一轮宽审查，也未重跑不变的128项相邻集合。

初审仅对应原冻结修订，不是最终源码的外部批准。原失败测试、初版通过与其漏检限制全部保留；没有将新检查补签到旧运行。最终增加的四项包括正常完整采集、伪signal拒收和两个未知顶层字段反例，不建设通用秘密检测或宿主安全框架。

## 最终直接观察

- A/B各创建、连接、关闭两个假driver（设备准备与本席分别一个），本席evaluate各1、public各1、private_test各0。
- 每席经TLS完成check/start/resolve各1次；take分别14/13次，包含空闲轮询，不是27次模型调用。计数在收到上游HTTP应答时累加，不能当作所有失败请求尝试的完整审计。
- 两位玩家各有2条AI公开，正确归属且同手；每份模型输入有本人底牌、没有对手底牌或已知凭据。原输入和私有投影只在内存断言，不落盘，因此第三方不能仅从摘要独立重算原始私有值。
- 不受信证书真实拒绝，跨Agentgrant在两方向均拒绝，原grant仍有效。牌局修订、底池和行动截止不变，检查结束时还剩29553ms；这是固定假回复的接线观察，不是模型性能。
- 两Agent清理回执通过，四个自有端口以新TCP连接确认拒绝，子Node/OpenSSL退出0。三次TLS运行各自的一次性私钥和状态均删除，去敏原件保留。没有删除用户状态、32份旧锁或改变3份宿主配置；保留锁数量不等于活跃进程数量。

## 验证与成本

| 已记录流程 | 结果 | 墙钟ms |
|---|---|---:|
| 相邻三个模块 | 128/128 | 11036.446 |
| 实施者首版TLS | 通过，未含按席命令统计 | 4793 |
| Root初版定向/TLS | 16/16；27项 | 380.320 / 4742.430 |
| 采集入口红/绿 | 1通过2失败；20/20 | 1033.985 / 376.830 |
| Root最终定向/TLS | 20/20；27项 | 377.977 / 5105.705 |

上述八个已记录流程合计约27.847秒；不含全部研究、代理推理、编写、其他检查及语言收尾，不是完整开发耗时或token费用。最终TLS内部4395ms、含证书及子进程4844ms，已包含在外层5105.705ms内，不重复相加。最终148是20+128，不累加旧16或红绿子集；通过的TAP均无fail/cancelled/skipped/todo。未跑全库、Node22、CI、干净检出、变异或浏览器，不用旧宿主矩阵补成当前通过。

## 证据归属

主目录：C:/Users/13015/AppData/Local/Temp/tokengold-two-agent-https-20260912。

- verification.json唯一规范结果为EC-20260912-two-agent-https-preflight，detail_level=evidence_slice，只关闭本次证据切片。SHA256：`12c3e9bf4830a96496665a3bade6b6682a8bc75fcd36fc338e3121b683ad3ef1`。结构化包在收尾重建，不倒签为实施前已经存在。
- final-integrated/result.json及summary.json是当前版本原件，前者SHA256为`5ca31a5d41170738b6f03fa3fbf46e2626a29f0a36d2a893a8c8448cdf4f27ef`；65项来源包含63项产品src与2个新文件，运行前后及收尾均核对。当前支持文件SHA256为a79788024c88853f7a5ec353dc68065e679d1cd71bfa1a2b592e3c7de8a09307，测试为c9ff394107908597df78b3f3c7d757b8d2facf3d5039d21c0b53ad197a6b73a1。
- final-focused.json、adjacent.json、final-integrated.json保留实际命令、完整标准输出、退出码、墙钟和120项受保护对象的运行前后核对；初版focused.json、integrated/及integrated.json不改写。
- review-input.md与review.md保存原冻结输入及唯一finding，输入SHA256为2ee85bb98b99bf5c9a4e4c3247af7fdc588f5502fc121b1597f907bb595dc6d2，审查记录SHA256为d3b30d201c9427b9653320c9841425c1da51d815c5f0c5667a674bb404b3d4b8。
- 红绿及三阶段源码副本位于C:/Users/13015/AppData/Local/Temp/tokengold-two-agent-impl-r1-20260912；实施首版TLS原件位于tokengold-two-agent-impl-20260912-run1。都由verification绑定；没有伪造不存在的初版TAP原件。
- 最终语言、Git、文档字节与未改变预算的检查归audit.json；不重启服务或模型。

## Primary正式自审与下一步

结论APPROVE_WITH_NOTES，ai_generated、same_session_self。Root在修补完成后检查实际最终代码、采集入口反例、源摘要、真实TLS结果及清理，不以实施者自述或初审作为最终通过。审查者provider/model未核验，新上下文不宣称外部异模型或用户验收。HTTPS-R1-F1在原输入仍匹配时接受，一次有直接红绿的最小修补后由Root整合复验；无未解决finding。本片不关闭重要L2或改变架构，不追加外部模型调用。

反事实：若未知顶层字段仍被静默丢弃、任一席没有真实TLS命令/正确公开、对手底牌进入输入、时钟被延长或关闭证据缺失，应撤回本片通过。当前正常产品未变，128项相邻证据仍与其源码匹配；实机输出的去敏断言依赖执行代码，未持久化原始私有值的限制保留。

下一步是临时公网HTTPS网页到本机Agent的浏览器权限预检，而非再扩建本机或宿主矩阵。Chrome官方明确LNA权限替代旧PNA试验路线，不能仅据预检响应头推定浏览器允许：[官方说明](https://developer.chrome.com/blog/local-network-access)。只读取得该说明；其链接的adoption guide未取得正文，不用它支持额外结论。

公网入口需用户明确授权后再执行，仅用合成数据/假driver可先检查浏览器；不会自动重开已结束的真实模型窗口。好友双设备双AI十手仍需同版本分发和各自本人操作，当前大量改动尚未提交推送，朋友仅git pull拿不到。默认driver关闭、tool_isolation仍not_verified，不关闭F4/MVP、不提交推送、不归档或写journal。
