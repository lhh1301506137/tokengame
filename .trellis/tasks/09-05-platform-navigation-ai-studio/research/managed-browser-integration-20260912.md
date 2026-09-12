# 正式 Web 接合尝试与超时诊断准备

## 当前结论

正式 Codex 与完整 Web 两版档案流程**尚未接通验收**。一次隔离运行在宿主等待 75 秒后超时，只有原装网页客户端的设置页采样结果，没有客体最终结果、模型请求或原生退出回执。Sandbox 停止与连接管道 EOF 已确认；不能把它们替代为各 Codex 进程的清理证据。

当前诊断支持的 Node24 测试 11/11、六条变异和真实双浏览器 29 项通过。最后浏览器运行使用假 driver，另取得 28 个固定阶段记录；不代表实际 Codex 的后继复验。本片未改产品 src、网页或用户配置，不启用默认 driver，不提交推送。

本片唯一结构化事实包为 `C:/Users/13015/AppData/Local/Temp/tokengold-browser-managed-recheck-20260912/verification.json`，SHA256：`6b932157181141108a834e2b3618b2acd9c18872cb90aa51217956adaae8a45b`。结果 `incomplete`，Execution Closure 为失败且受阻的证据切片，不关闭 L2/F4/MVP。它绑定当前 68 项项目来源、70 项证据和 16 份保留锁；915 个运行输入与项目源码数分开统计。

## 授权、方法与实际过程

沿 DEC-20260908-002/005/006/007 的同路线零费用合成验证授权，未新增逐测试审批。原真实付费窗口已经消费、结算 unknown，本片不重开。Adaptive 主会话实施并检查，Trellis 规范与 Dual 证据规则共同约束；编排方式不改变验收含义。

本片复用已通过的 Web 场景、正常 LocalAgent 配对/批准/激活、真实磁盘、后台 runner 与正式 configuredDriverFactory，不注入替代 client/spawn、不手动 tick。浏览器支持调用者传入 driver，但必须原样转交输出；仅传入工厂不能宣称实际 Codex 已运行，内层身份指标保持 null，须由外层实际请求与退出原件证明。

原计划为两版配置各一次固定回环 Responses、四次设备/本席宿主连接，每次关闭仍须原 2 秒完整回执。独立 guest 入口 `--web-profile <uuid>` 校验固定身份及只读输入；浏览器清单独立于旧 64 文件合同，最多 4096 文件、总量 1GiB。实际输入 915 文件、671845033 字节，含已有 Playwright 1.58.2 及 headless Chromium 1208，不映射完整仓库、用户认证或浏览器资料。WSB 网络、剪贴板、音视频和打印关闭，仅 input 只读、output 可写。

过程按发生顺序保留：

1. 9 月 10 日最初打包因误认 playwright-core 为并列目录而 ENOENT，发生在 input 创建前。改为解析 Playwright 自己的嵌套依赖后打包成功；`stage-initial.json` 与 `stage-recheck.json` 均保留，不补造首败耗时。
2. 9 月 12 日恢复时，旧包四个零字节 `DEPENDENCIES_VALIDATED / INSTALLATION_COMPLETE` 标记缺失；其余输入、全部来源和旧锁摘要相符。删除者和原因 unknown。启动器在哈希检查处拒绝，未创建 stage.lock、未启动 Sandbox。
3. 保留旧包，从摘要相符的原安装来源复制缺失标记，所有文件改用独立副本，建立新 UUID 和新包。没有降低清单/字节标准，没有修改安装目录或恢复旧锁。独立复制避免共享字节，不宣称它已解释标记丢失原因。
4. 新包唯一实际运行 `86a3e914-2e8c-47fb-83e0-5f5c3bf89391`，宿主流程约 90.574 秒，结果 `sandbox_bootstrap_timeout`。原装网页客户端 exit0，设置页采样约 21.111 秒；其后的阶段没有直接证据。未记录实际 Codex 启动数或回环假请求数，均写 unknown，而不是由零文件推成零调用。
5. 宿主已停止该 UUID 的 VM，最终清单为空，连接管道关闭。没有重跑旧包或延长 75 秒；新加固定阶段落盘诊断，先本机回归。新诊断尚未在 Sandbox 运行。

旧根为 `C:/Users/13015/AppData/Local/Temp/tokengold-browser-managed-20260910`，新根为上述 `...browser-managed-recheck-20260912`。原件包括新根 `host-result.json / host-run.json / cli-commands.json / output/browser/client-run.json`，旧根 `prelaunch-failure.json / package-repair.json`。未产出的 bootstrap/result/receipt 不得补签。16 份锁是保留证据，不代表 16 个活进程。

## 已实现的诊断与验证

`managed-browser-sandbox.cjs` 在固定身份门后、输入哈希之前写 `guest_entered`，之后写 `input_checked`；浏览器关键阶段独占写小型 `phase-NNN.json`。每条只有 sequence、固定 phase、相对 elapsed_ms，最多 128 条；不含路径、异常正文、令牌、底牌或人格。观察器失败不能阻断已创建资源的收尾，也不能让整个运行标绿。

本机当前真实 UI 路径：设置页配对→保存第 1 版→断开刷新→建房和第二玩家加入→未打开工作室也从磁盘采用第 1 版→保存第 2 版但不热替换→首版公开→撤销重接第 2 版→次版公开→隐私/窄屏→撤销断开。两席独立浏览器上下文；页面状态、真实 HTTP 和后台 runner 均执行，driver 为假。没有下载和付费私测。

最后证据在旧根 `final-focused.json / final-mutations.json / final-browser.json` 和 `browser-final/`。11 项测试 fail/cancelled/skipped/todo 全为 0；6 条变异全部检出并还原。29 项浏览器检查通过，28 条阶段记录按序落盘。已查看当前对手牌桌与 390px 设置截图，公开时间线存在两版文字、对手底牌保持遮盖，窄屏无横向溢出。控制台两条 409 对应正常配对等待，没有页面未捕获错误；不能简称“控制台完全零错误”。浏览器、Agent、beta 均正常关闭。

前序 10 项、较早两次假浏览器结果按其当时字节保留；不与最后集合相加为“通过测试总数”。前片 273 项及 11 条变异没有本轮重跑。新阶段支持改变了两个测试脚本，所以原 Sandbox 输入与当前诊断源码分别绑定，不能以旧实机结果证明新诊断已跑。

## 成本与边界

十个有耗时的本机命令加一次宿主流程合计约 **189.302 秒**，明细在 verification 的 cost。最初打包失败和旧包启动前拒绝耗时 unknown；合计不含全部阅读、编辑、打包研究、语言检查和审计，不能称开发总成本。本片三次本机假浏览器命令分别为 browser-fake、diagnostic-browser、final-browser，约 20.136、20.363、20.039 秒；各自修订和过程保留，不累加为独立场景覆盖。

本片实际 Sandbox 一次；实际 Codex 数 unknown；真实付费模型调用及费用 0。固定假响应的时效不是实际模型推理性能，设置页的 21.111 秒也不是 AI 延迟。未验证实际完整 Web 接合、真实模型、双宿主、多手或双好友；默认 driver 关闭，`tool_isolation: not_verified`。

## 限定正式自审与下一步

结论 **REQUEST_CHANGES（集成证据不足）**：保留已通过的测试支持与诊断实现，不能宣布正式 Web 链路完成。这是 `ai_generated / same_session_self`，不是独立外审或用户验收；未调用外部顾问。检查覆盖实际输入包、调用转交、错误与清理、模型隔离判据、当前反例、实机失败原件及截图。未发现需要改变产品目标或架构的直接证据；目前无法把超时归因于产品、Codex 或沙盒性能中的某一项。

反证条件：新诊断显示进入产品等待后长期不进展、进程清理超过 2 秒、额外模型请求或来源泄漏，都会改变后继判断。未验证项是实际卡点与原生逐进程退出；它们不靠前片成功或主 AI 口述补齐。诊断回调异常可能丢失资源归属的问题已在本片检查中修正：吞掉诊断回调异常仅保护清理，最终运行仍失败，并有当前单元反例。

下一步由当前 Primary 建立带阶段记录的新隔离包，先定位 75 秒等待耗在何处。不能重放旧锁包；后继新调用不是本片已通过事实。相同阶段授权仍有效，无新增人类审批问题；保持两请求上限、9 秒 AI 等待、2 秒原生退出、合成数据和零费用边界。若需要调整测试总等待，须先用阶段证据说明它与产品行动/模型/清理时钟的区别，不以调大数字掩盖失败。
