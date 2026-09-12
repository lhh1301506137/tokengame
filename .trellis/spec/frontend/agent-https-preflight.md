# 双 Agent HTTPS 接线预检

## 1. 范围

`test-support/two-agent-https-acceptance.cjs`用于好友联调前的本机集成检查。只替换模型driver；权威、普通HTTP接口、真实TLS和两套Agent后台runner必须实际运行。不得据此关闭双设备、浏览器权限或真实AI验收。

## 2. 入口

```text
node test-support/two-agent-https-acceptance.cjs --run --openssl <可信OpenSSL绝对路径> --output <新的外部证据目录>
```

默认执行或导入不生成证书、不监听、不启动子进程。普通`node:test`只测试入口及判据，不把OpenSSL变成项目运行时或全库测试依赖。

## 3. 接线合同

显式运行在独占临时目录生成合成证书；只给子Node通过`NODE_EXTRA_CA_CERTS`增加信任，不修改系统证书或禁用校验。HTTPS入口仅监听回环，beta的公开Origin必须与实际TLS入口一致。两Agent使用不同临时状态目录和动态端口，各自经来源批准、Cookie/CSRF、grant和挑战绑定不同本席；不注入假fetch、runner、权威或时钟。

## 4. 失败与清理

证书不受信任必须真实拒绝；另一Agent的grant不能通用。协议、归属、数量、同手或关闭证据不满足均保留失败，不将空集合、等待超时或断言异常算作通过。无条件关闭本次Agent、beta、TLS入口及自有子进程；端口关闭用新的连接检查，超时或连接重置不能冒充连接被拒绝。仅删除本次创建的合成私钥和状态目录，保留失败摘要。

## 5. 正常、基线与反例

正常：两合成玩家依规则入房、确认、Ready；两后台runner各发布一条不同固定文字，两位玩家的投影都有正确归属的同手消息。基线：默认入口零启动。反例：跨Agent授权、无可信证书、缺一席消息、重复或跨手消息不能通过。

## 6. 验证点

先验消息和模型输入的数量，再验归属、本人底牌与对手底牌缺席、已知凭据不进入模型输入或公开输出。`captureModelInput(input)`在实际fake evaluate入口先要求普通对象恰有modelContext/aiProfile/timeoutMs/signal四个自有数据字段，signal须为原生AbortSignal；未知字段、访问器和伪signal拒收，再排除控制signal生成深拷贝。反例必须经过这个入口，不能先丢掉敏感字段再宣布没泄漏。观察真实TLS模型检查和take/start/resolve，不用HTTP200代替语义断言；常规扑克状态不得由假driver改变。敏感上下文仅在内存断言，结果仅保存去敏计数、固定合成文字、判断及耗时。

## 7. 常见误判

错误：Node加Origin头成功、CORS预检成功或本机TLS通过，就宣布公网网页可连接玩家Agent。

正确：本脚本只证实低层接线。页面默认访问各自电脑的7810；同机动态双端口并非双设备UI路径。浏览器本地网络权限、真实公网入口、各自机器安装与真实AI需分别取得直接证据；不使用浏览器安全绕过参数补签。

## 公网浏览器补充：权限与自动清理

当前复验记录：008修补慢网轮询和本机页消费/校验回执后，23项接入及5项普通UI清理全部通过；原清理判据未放宽，约55秒且零模型。实际范围和旧失败/INVALID保留归活动任务research/public-agent-cleanup-fix-20260913.md；不是双好友、原生权限真人点击或真实AI验收。007的两项失败及下列原公网失败属于历史，不回写通过。

1. **范围**：公网HTTPS页面到本机7810必须由真实浏览器检查。2026-09-12的外部QA只用假driver，23项接入通过、两个清理项失败；不是完整通过或真人验收，事实见活动任务research/public-agent-https-preflight-20260912.md。
2. **入口**：本片`runBrowserPreflight({origin, outputDirectory})`是仓库外测试入口，不是玩家命令。权限使用限定context和Origin的`Browser.setPermission`，不修改产品API或系统设置。
3. **合同**：TLS正常、实际请求发起方地址空间为Public；拒绝路径要求`LocalNetworkAccessPermissionDenied`及失败UI；允许路径须正常本机批准、设备连接、档案保存、本席激活。代理可能使域名页面被浏览器判成Loopback，HTTPS域名本身不足以证明Public条件。
4. **失败**：通用requestfailed不等于权限拒绝；HTTP200不等于页面终态或清理完成。清理超时、观察集合溢出、未确认状态或强制关闭都使整体验证失败，保留原件，不以恢复清理改绿。
5. **正反例**：正常是连接及普通UI收尾全部有界结束；基线是未请求本机访问时不探测Agent；反例是denied仍成功、来源实际Loopback或任一清理等待无界。
6. **清理验证**：新清理函数及离线接线合同见下节；已补累计截止和分项记录，不对一整段多操作异步函数做超时竞争。离线通过不能回填本次真实公网失败，真实普通UI收尾仍需复验。
7. **错误与正确**：错误是主page设置timeout就当全部页面有界，或把强制退出后的close=pass叫优雅清理。正确是分别记录自动清理失败和恢复后资源关闭；不因QA卡住擅改产品超时/成功标准。

## QA 清理函数：有界等待与失败分项

1. **范围**：`test-support/agent-browser-cleanup.cjs`仅供调用者独占的浏览器QA使用；不改产品行为，不自启浏览器或落盘。原公网脚本保留，新外部QA副本在`finally`调用它。
2. **签名**：`cleanupAgentBrowser({page, context, browser, origin, localOrigin="http://127.0.0.1:7810", seatAttempted=false, approved=false, readState, timeoutMs=15000}) → Promise<{cleanup, snapshots}>`。`readState({timeoutMs})`为单次只读页面快照；`timeoutMs`须为1至60000的整数。
3. **合同**：每阶段共用一个单调时钟截止，异步原语只获剩余预算；先登记响应监听，再点击，失败仍继续其他清理。新page/popup设置有限默认等待。保留本席撤销、来源断开、设备关闭、context关闭、browser关闭五个原名称。快照仅保存三项席位状态、来源批准状态及固定结果文案，不保存令牌或任意页面正文。
4. **失败矩阵**：本席`model_state != unbound`、`agent.seat != inactive`或`driver_ready != false`任一命中→`seat_cleanup_ui_not_confirmed`，同时保留三个去敏值；响应体/页面状态超时→`stage_timeout`并记录`step`、HTTP状态和已有白名单文案；关闭超时→`context_close_timeout`/`browser_close_timeout`；已有断线或零打开页面不能算正常关闭。Playwright状态不证明OS优雅退出，`process_graceful_exit`保持`unknown`。
5. **正反例**：正常五项清理通过；响应体永不返回、context关闭挂起、错误回执均保留失败并尝试剩余关闭。单个已发原语无通用取消API，可能迟到完成，但不能进入原阶段下一操作。JS计时器不提供同步阻塞时的硬实时保证。
6. **验证**：`test/agent-browser-cleanup.test.cjs`直接调用实际函数，覆盖正常、三个席位分项、累计截止、迟到续体、脱敏、非空关闭与导入零副作用；`test-support/mutations/agent-browser-cleanup.json`检查跳过终态、失败改绿和原文泄漏三种破坏。外部VM用假Playwright执行真实新QA入口，覆盖页面创建早期失败，以及已创建页面后失败快照的求值永不返回；不是完整浏览器成功流程。失败快照自身的单次求值也须`await bounded(machine(), "snapshot_state_timeout")`，否则会在`finally`前卡住。精确运行证据归活动任务`research/agent-browser-cleanup-repair-20260912.md`。
7. **错误与正确**：错误是`Promise.race([多次点击组成的整个阶段(), timeout])`超时后仍让后台阶段继续点击，或最后关闭成功就覆盖前面失败；正确是逐原语消费同阶段剩余预算，失败记录不变，独立执行后续清理。旧公网23项接入通过与两项清理失败均保留，不因这组离线检查改成完整通过。

007历史排查边界：当时`await refresh()`返回未必应用视图，页面按`r.ok`报成功也未必取得正文；两项均未完成因果验证，不能据此推定服务关闭失败。008已补直接产品片段反例、当前Chromium诊断及无注入/公网普通流程复验，具体可执行合同见状态管理规范及下节；仍不声称旧007只有一个可能原因或所有浏览器行为都已证明。

## 本机确认页的成功回执（2026-09-13）

1. **范围**：`LocalAgent.localPage()`生成的允许/拒绝来源和关闭设备页面；只调整显示成功的条件，不修改`localDecision()`的鉴权、授权持久化或资源关闭顺序。
2. **请求**：按钮仍发送原路由POST，固定`x-tokengold-agent-protocol: 1`，JSON恰含`csrf_token`和`decision`；不新增或改变Cookie/CSRF策略。
3. **响应**：实际`await r.json()`消费完整正文后，只有`r.ok && receipt?.ok === true`显示“已处理，可以关闭此页。”。HTTP200、按钮禁用或服务端写完均不能独立作为成功回执。
4. **错误**：非成功HTTP、缺失/非布尔ok、无效JSON或读体失败显示固定操作失败文案；fetch失败保留本机服务不可达提示。异常和响应原文不写入DOM。等待正文期间不能提前显示成功。
5. **正反例**：正常允许、拒绝及关闭均消费一次正文；200搭配`{ok:false}`或字符串true不能成功，错误HTTP搭配`{ok:true}`也不行。基线为仍使用原批准协议，不因测试新增调用。
6. **验证**：`test/agent-local-page.test.cjs`执行实际生成的内联脚本，验证延迟正文、错误和单次POST；对应四条变异检查消费/HTTP/业务/严格布尔条件。当前Chromium本机诊断观察到不消费正文时QA读体仍等待、页面消费后完成；无注入普通页复验另证，不泛化为所有浏览器机制。
7. **错误与正确**：错误是仅`r.ok ? success : failure`；正确是先读并校验真实JSON。QA仍要求自己的响应正文、页面终态和后端状态证据，不修改清理助手的通过条件来迁就页面。
