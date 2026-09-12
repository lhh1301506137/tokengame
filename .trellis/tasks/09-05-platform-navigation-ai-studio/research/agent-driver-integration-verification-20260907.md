# Agent 与本席 driver 接线验证（2026-09-07）

## 当前裁定

这是已确认平台连接任务内的实现/修补，不变更 L0/L1/L2 玩法，不关闭阶段 2、好友 MVP 或真实宿主门禁。继续保留 `manual_closeout` 和已有未提交改动；本轮无 commit/push、无配置迁移、无新真实模型调用。使用 Node v24.13.1、Windows、本机临时状态与 fake driver。

Git 基点为 `9cf6eee543f8d958acd6465aea7370adcdb88fe8`，工作树包含既有未提交/未跟踪文件，因此不能将本批证据绑定成该提交本身。关键源码指纹见本地 `.trellis/.runtime/agent-integration-20260907/source-identity.json`；原始日志和截图在 ignored 路径，不会因报告提交就自动进入Git。

实现路径：设置页授权 → LocalAgent 单席 → runner 领取/启动 → driver.evaluate → 权威 resolve。driver 不收到席位 token。真实协调器集成测试已经产生同手一条脚本 AI 公开事件，不能改称真实模型成功。

## 本轮修复

- 默认 launcher 返回 null driverFactory，构造现在认作未配置，不再直接报错。
- 清理 Promise 初值改为 true；runner/driver 肯定回执共同决定结果。清理未知不谎报撤销/退出成功，保留独占锁，禁止再激活。
- 授权到期有后台检查，不依赖用户持续开页面。撤销中的 connect 迟到 ready 不得启动 runner；来源/设备批准在清理 await 前停用，杜绝该窗口内免确认签发新 grant。
- runner 单槽、stop 终态、异步边界授权检查；失败最多清理一个已知 turn。未知 start/resolve 保持不确定，不自动重发，已发送公开 resolve 不可承诺回滚。
- 模型 HTTP 回执对齐合同版本与数字 status；客户端最多64KiB，完整 UTF-8、有界取消，白名单投影。只按实际匹配 resolve 回执计数，不把失败 HTTP 当成功。
- 私测与后台领取互斥；重放绑定当前 activation/grant/test_id。前端严格校验 runtime、过期与取消后的状态；普通5秒，激活70秒，私测92秒，不延长模型25秒或扑克行动时钟。
- 修正高级入口和额度提示，不再声称“不会启动任何模型任务”。正常入房自动接入并未完成，AI 工作室仍是草稿。

## 验证与失败记录

| 范围 | 命令/证据 | 实际结果 |
| --- | --- | --- |
| Agent首轮生命周期 | `node --test --test-concurrency=1 test/local-agent.test.cjs` | 43/43，7980.2531ms |
| 独立finding修复后Agent与UI | local-agent + table-ui-layout | 53/53，7704.5864ms |
| runner/client代理定向 | `node --test --test-reporter=tap test/seat-runner.test.cjs test/table-model-client.test.cjs` | 35/35，代理回执；未代替真实 driver |
| 前端代理相邻检查 | agent-connection + table-ui-layout + table-wake-bootstrap | 76/76，2294.7316ms；另报告9条纯内存变异被捕获，未写共享源码 |
| 主线程协议整合 | coordinator-model-route + seat-runner + table-model-client + agent-connection + error-code-registry | 首次122/123：新增用例错误读取事件 `.text` 而非 `.payload.text`；修正并验type/hand后123/123，1299.9694ms |
| 全库 | `npm test`，原始输出 `.trellis/.runtime/agent-integration-20260907/npm-test.log` | 1705/1705，90041.7988ms，exit0；fail/cancelled/skipped/todo均0 |
| 文档校正后守卫 | `node --test test/adapter-integration-truth.test.cjs` | 8/8，116.3439ms；未重跑全库，产品代码与全库通过时相同 |
| 退出不变量变异 | `node test-support/mutate-suite.cjs test-support/mutations/local-agent-lifecycle.json` | 4/4 KILLED，SURVIVED/未评估均0，exit0；46项绿基线，变异后还原。汇总未含整批耗时，记unknown |
| 真实Chromium向导 | `node test-support/agent-wizard-browser-acceptance.cjs output/playwright/agent-wizard-final-20260907` | 31项，13104ms，exit0；page_errors/cleanup_errors均0 |
| Web游戏技能smoke | 既有 `web_game_playwright_client.js`，点击 `#nav-settings`，空动作2帧、1轮 | exit0，输出在 `output/playwright/agent-skill-20260907`；只改内存import解析全局Playwright |

Chromium 前一次31项为13576ms；后来修正已配对提示顺序后重跑上述最终批。409待批准、403拒绝和连接拒绝是故障场景的预期控制台网络错误，不声称控制台所有error为0；页面脚本异常为0。桌面、320px深色截图与render_game_to_text已检查；尚未以浏览器跑真实驱动或5/5。

前一上下文已执行两次1620项全库，各有三条过时架构/UI守卫失败；一次118项定向因新测试Windows路径分隔符失败，修复后118/118。其结果是前批工具记录，不当成本轮新增测试次数，也不将当时的失败改写为通过。当前1705是首次上述修补后的全库通过。

技能smoke第一次因全局Playwright CJS入口不能用具名ESM导入而失败，未进入浏览器；第二次改为内存默认导入成功。原技能文件、依赖和用户浏览器均未修改。

本轮新增可复跑变异规格覆盖：清理初值退回undefined、未知清理仍解锁、移除connect后取消检查、来源撤销推迟到清理后。失败均落在对应生命周期断言，不以ReferenceError或cancelled冒充捕获。变异在全库与浏览器进程完成后运行；同时仅执行了不调用Agent的8项适配器/文档守卫，未启动第二个Agent测试。`mutations.log` 保留各条命中摘要。

## 独立检查与授权依据

- 用户“继续”延续已确认开发任务；已有长期测试授权覆盖本地fake、HTTP和自有浏览器回归。本轮没有申请或消费新真实模型额度。
- 本轮实际消费 Dual router 的 authority-and-triggers、native-agent-orchestration、acceptance-test-harness、code-context-harness、browser-acceptance；Trellis continue/before-dev/check 与本机harness、质量、类型和事件规范。代码检索使用 `rg_fallback`，未配置/构建语义索引；未因此安装工具。
- 工作以独立文件所有权并行：runner/client实现代理；前端trellis-check直接检查/自修；server主线程修改并交只读explorer聚焦审查。独立审查复现慢清理再配对漏洞，修复后再次阅读确认该finding关闭。这不是阶段2整体独立验收，更不是多轮语义重开。
- 真实验证限制源自当前结束的单次诊断窗口与本次选定范围，不是“所有测试都需要再次批准”。默认disabled、工具隔离与未知清理边界来自产品/驱动合同；本地Shell工具策略没有阻止本批自动化。

## 未验证与下一步

真实 Agent + Codex driver、牌局内真实公开气泡、开发/游戏并行、跨房/换席的持久历史隔离、真实工具权限隔离、公网HTTPS到loopback权限、Node22/跨平台本批矩阵、全量变异和双真人均未验证。09-06那一次私有诊断只证明独立AppServer结构化终态可达。

下一步先处理专用任务的工具/历史隔离以及普通本席接入。模型运行信息的配置binding不是席位身份；裁剪本次上下文不能消除持久任务的历史。未通过这些边界前，不把候选默认开放给不可信玩家，也不为完成测试偷偷放宽扑克时钟。
