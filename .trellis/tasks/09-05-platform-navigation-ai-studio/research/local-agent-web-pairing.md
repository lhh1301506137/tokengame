# Web 一键连接与本地 TokenGold Agent

## 当前事实

- 现有 `plugins/tokengame/codex/connect.cjs` 必须先读取已激活的 `active-model-connection.json`，之后才能启动出站 Connector；它不能承担首次无文件配对。
- 当前连接文件包含牌桌 origin 和短期 model token，并由 `project-model-connection.cjs` 校验后写入项目私有目录。
- 远程好友访问的是房主/隧道提供的页面，远端牌桌服务器无法安全地写入好友电脑上的 Codex 项目。

## 浏览器约束

- 浏览器把从网站访问 `127.0.0.1`/localhost 的请求视为本地网络访问。支持该机制的浏览器会要求安全上下文并可能显示 loopback/local network 权限提示：<https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Local_network_access>
- Chrome 已把这类访问迁移为 Local Network Access 权限模型，用来防止恶意网站对路由器或本地服务实施 CSRF：<https://developer.chrome.com/blog/local-network-access>
- loopback 地址通常被视为可信本地来源，但跨来源请求、权限和混合内容行为仍存在浏览器差异：<https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts.>

## 可行方案

### A. 常驻本地 TokenGold Agent（推荐长期方案）

- 首次由宿主插件安装/启动；只监听 loopback。
- Web 设置页经用户点击请求浏览器的本地网络权限，使用一次性 challenge 与 Agent 配对。
- Agent 负责校验牌桌 origin、换取当前席位短期凭据、写本机私有槽位并启动出站 Connector。
- Agent 端必须使用严格 origin allowlist、一次性 nonce、短时效、防重放、固定命令白名单和最小响应；不得暴露任意文件写入或进程执行 API。
- 优点：之后可以实现真正接近一键的 Codex/Claude/模块管理；缺点：需要安装、生命周期、升级和浏览器权限处理。

### B. 从宿主命令发起连接

- 用户在 Codex/Claude 中运行一次 TokenGame connect 指令，宿主直接取得并激活席位凭据；Web 只显示状态。
- 优点：安全边界较小、近期实现快；缺点：不是用户要求的纯 Web 一键体验。

### C. 保留下载文件并包装成向导

- 隐藏 JSON 与命令细节，但本质仍需要下载/导入。
- 优点：改动小；缺点：没有解决本轮真实体验暴露的问题。

## 建议

- 长期采用 A；测试期仍保留 C 作为高级回退。
- 不承诺“零提示”：浏览器可能要求用户允许当前 TokenGold 页面访问本机 Agent，这个权限提示属于正确的安全边界。
- 在 Agent 尚未实现并通过双设备验证前，UI 不得显示“一键连接已交付”。
