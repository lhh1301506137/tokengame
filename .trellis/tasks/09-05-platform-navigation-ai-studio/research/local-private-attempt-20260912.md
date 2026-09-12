# 本机真实私测尝试：连接阶段拒收，未调用模型

## 结果与实际路径

用户明确“授权”对应DEC-20260912-003：新增1美元、一次本机专用游戏任务私测，不重试、不公开发言、不改宿主配置。已完成一次实际尝试，而非继续停留在准备文件；结果是连接失败，真实AI私测仍未执行。

复用上一片的真实agent-launch.json及受管程序包，经readLaunchEnvironment、configuredDriverFactory、正式driver.connect和受管传输启动当前Codex；没有替换client或spawn。私测归属采用现有DeviceState和本次独立目录，未接管旧任务。实际尚未返回游戏任务运行信息，来源检查即返回driver_host_failed / app_server_source_policy_unsupported。脚本没有调用testAiResponse，没有Agent HTTP、牌桌命令、公开事件或模型请求，也没有再次启动。归属文件保留creating、runtime为空，不把它当作可自动重建的空槽。

原件根：C:/Users/13015/AppData/Local/Temp/tokengold-live-private-20260912。run.cjs是本次一次性执行脚本，phase-1至3.json和result.json为实际回执，operation.lock保留。result.json的SHA256为`4d27cec58033143f10fe7a6ee12443374d9ac545f023f55afc89c91caea13ae2`。当前二进制SHA256仍为`081e4de4be8e38fac6ed4d95e3b1a0b9f6d31c090ddc36e1696b349fe406f575`；没有执行版本命令，不猜测版本号。后续verification.json记录本片文档、源码和旧锁核验，不是重跑。

## 配置与预算事实

本片仅以白名单读取非秘密字段以及认证模式/是否存在Key的布尔值，没有输出或复制凭据正文。当前本机配置是openai / gpt-6-astra / medium；auth_mode为chatgpt，没有API Key或自定义提供商地址，两个项目配置中未见这些覆盖。它已不同于历史中转叙述；这些静态默认不证明新游戏任务实际运行时模型，更不能冒称自动继承开发任务的最高强度。

本宿主额度工具当时返回Pro、周已用67%、额外点数余额0。依据[官方套餐计费说明](https://learn.chatgpt.com/docs/pricing#what-happens-when-you-hit-usage-limits)，结合上述本机认证，按套餐内单次诊断判定新增现金上界0，不购买、切换认证或调用重置。仍在执行前保守预约新增1美元。最终调用尚未到模型阶段，新增实际费用0，已释放本片预约；旧5美元结算unknown及预约不变。套餐额度不是无限，当前1美元预算未花掉也不是允许重试；预算唯一状态仍在STATUS.md。

## 清理与耗时

一次实际Codex进程；本次流程969.253毫秒，其中connect_started到失败约728.447毫秒。原生managed-receipt.json确认原根退出、Job为空、两个输出EOF、转发线程结束及句柄关闭；原生清理296.966毫秒。失败处理已经关闭driver，finally的close仅复用结果，0.077毫秒不能当作真实进程关闭耗时。临时DeviceState自有agent.lock按正常肯定清理释放；测试操作锁、归属文件、原生回执和27份历史锁保留。

三份实际宿主配置在执行前后逐份SHA256一致；产品代码未改。没有全库、变异、浏览器、Sandbox或好友测试，没有重跑上一片182项/10条；仅复用其绑定源码未变的证据。上述毫秒不是完整开发成本，不包括前期查证、官方资料查询和文档收尾。语言检查及精确核验的实际耗时以本QA verification.json为准。

## 静态疑点与证据边界

源码localSourceConfigSnapshot对configuredPlugins非空直接拒收，早于其他扩展检查；它不区分“存在配置”和“实际启用”。本机全局配置的限定静态扫描找到12个plugins节，两项目配置均为0。这构成与普通插件用户环境不匹配的具体疑点，而非“用户装错了插件”。但本次原件没有保存运行时配置或具体拒收分项，该错误码还覆盖apps/hooks、features和skills等分支，因此实际命中项仍unknown，不能把静态疑点当唯一运行时根因。

下一步是最小范围查明普通已安装插件在关闭开关下的有效状态与协议形状，并建立离线正反例；不能直接删掉检查、让用户卸载工作插件、把不支持伪装为ready，或借此扩建通用插件隔离矩阵。没有新增产品能力通过声明。此次本机操作按不重试约束停止；零费用离线开发仍可继续，新的真实重试不由剩余预算自动授权。
