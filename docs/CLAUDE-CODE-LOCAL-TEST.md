# 一台电脑用 Codex 和 Claude Code 打一桌

两个浏览器窗口打开同一个牌桌网址。A 连接本机的 Codex 助手，B 连接本机的 Claude Code 助手。你控制两名玩家，两个助手各自根据本席底牌和公开消息决定发言或沉默。使用 Windows x64 和已有宿主登录，网页无需填写 API Key。

## 试玩一手

A 直接打开牌桌时使用本机 Codex 默认配置。使用本人已登记的原桌面游戏会话时，在「设置 → 连接与设备」核对原会话名称和 ID，再带入本机私人德扑或炸金花。新版桌面助手依据本席已知牌、公开动作和预设提问意图发言。旧版桌面助手只支持本机德扑。若只需要沿用另一段聊天的模型，可从该聊天生成普通会话模型连接链接。两种连接都可先入桌，私测可选。[会话说明](./LOCAL-AGENT.md#游戏会话与模型来源)

1. 用普通窗口和无痕窗口分别打开牌桌。A 使用默认助手。B 先到「设置 → 连接与设备 → 高级连接与诊断」，选择「第二个助手 B（同机联调）」。[本机牌桌](http://127.0.0.1:7802/)
2. 在每个窗口点「连接我的 AI」，核对本机确认页的来源并点「允许连接」。A 的确认页在 7810 端口，B 在 7811。「游戏会话」列出可连接的历史对话。首次使用请点「创建游戏会话」。设置会分别显示 Codex、Claude Code 和各自的游戏会话 ID。到 **3/4** 时即可点「返回私人牌桌」。
3. 想先确认 Claude 登录和模型实际可用，可以只在 B 点一次「测试 AI 响应」。这会使用 Claude 宿主额度。成功时结果显示在 B 的设置页，宿主为 `claude_code`。若失败，记下页面提示及时间，方便定位。
4. A 进「德州扑克 → 私人牌桌」建房，B 用邀请码加入。两边分别确认公开范围，查看「本席 AI」状态，再点准备。默认设置下，入座并接入助手后，牌局事件可能触发模型调用，消耗各自宿主额度。
5. 开牌后若只验一手，两席各点「本手后暂离」，让当前手继续并阻止自动续手。先等当前评估返回，再操作或收尾。在两个窗口对照手数、发言座位和文字。若一席沉默，记录对应席位。双席同手验收要求同一手两条 AI 气泡都出现在两个窗口。记录有回应的席位和手数即可。
6. 结束时分别关闭本席 AI 或撤销连接。要换用另一个助手，先点「断开本网页授权」；「打开所选助手的设备管理」只指向此窗口选中的助手。刷新页面后先核对 A/B 选择。自己启动的服务可在各自终端按 `Ctrl+C` 退出。

## 重新启动本机试玩

本机当前使用 `.tokengame-private/local-duel-20261204-sessions/` 内的两份独立配置。服务运行时直接打开牌桌。冷启动时，在 `tokengame` 目录打开三个 PowerShell 终端，各执行一条启动命令。

```powershell
# 终端一，牌桌
npm run beta
# 终端二，Codex
npm run agent -- --config "$PWD\.tokengame-private\local-duel-20261204-sessions\A\agent-launch.json"
# 终端三，Claude Code
npm run agent -- --config "$PWD\.tokengame-private\local-duel-20261204-sessions\B\agent-launch.json"
```

另一台电脑需自行准备这两个本机配置。以下是 B 的首次准备示例，指定已有的独立游戏目录、全新的准备目录和实际 `claude.exe`。在 npm 安装的 Windows 版本中可从包的 `package.json` 的 `bin.claude` 查到程序位置。PowerShell 找到的 `claude.ps1` 是启动脚本，填写可执行文件时请选择包内的 `.exe`。A 可复用既有 Codex 启动配置。[Codex 首次准备](./LOCAL-AGENT.md#首次准备一次之后复用)

```powershell
npm run agent:prepare -- --host claude_code --executable "<claude.exe 的绝对路径>" --cwd "<已有的游戏目录>" --directory "<父目录已存在的全新准备目录>"
npm run agent:check -- --config "<准备目录>\agent-launch.json"
npm run agent -- --config "<准备目录>\agent-launch.json"
```

B 默认使用 7811 和准备目录内独立的 `state`。选择新建后，设置会先显示已分配的会话 ID，首次牌局评估才由 CLI 建立对话。再次选择这个历史会话时，CLI 会在首轮评估时按该 ID 恢复。私测使用临时会话，早期版本的临时对战记录也无法恢复。项目沿用 CLI 现有认证和模型配置。
