# Research: Phase 2 本地 TokenGold Agent 实现地图

- Query: 为 Phase 2 给出可直接编码的最小 loopback Agent 协议、浏览器首次配对与设备信任模型、安全边界、牌桌本席短期连接材料接收方式、既有连接/唤醒代码的复用方案、Phase 3 Codex App Server 边界，以及生命周期、文件和测试清单。
- Scope: internal（只读现有仓库代码、任务文档与已有研究；没有补跑测试、没有访问凭据、没有联网核验外部资料）
- Date: 2026-09-05

## 结论摘要

Phase 2 应只交付一个固定 loopback 地址上的本地控制面：完成浏览器来源授权、设备级 Codex 宿主信任记录、短期席位连接材料接收与验证、状态/撤销、进程生命周期和安全防线。它不应在本阶段启动 Codex、运行模型、领取 AI 意图，或把“已收到席位材料”显示成“AI 已连接”。

最小落地形状是：

1. Agent 固定监听 `127.0.0.1:7810`，浏览器通过显式本机确认页批准“精确 Origin”；不扫描端口、不回退到随机端口、不绑定 `localhost`、局域网地址或 `0.0.0.0`。
2. “永久信任”只指设备对本机 Codex 宿主的测试期信任；浏览器 Origin 授权和当前牌桌席位材料必须分层。动态 HTTPS 隧道每次 Origin 变化都需重新本机批准。
3. 牌桌网页继续通过同源 `/api/model/bind` 从权威服务获取本席三字段连接对象，随后只在内存中立即 POST 给 Agent；不得写 DOM、URL、浏览器日志或持久存储。
4. Agent 用现有 `parseModelConnection()` 严格解析并要求 `connection.table_origin === request Origin`，再通过一条窄化的牌桌鉴权检查确认 token 仍有效，最后才把它作为单一活动席位保存在 Agent 内存中。
5. Phase 2 的成功态应叫 `material_accepted_waiting_driver`；到 Phase 3 接入宿主驱动和实际工作循环后，才允许出现 `driver_ready` / `ai_test_ready`。
6. 现有 project-model-connection、remote-wake-connector、Codex queue/MCP 路径保留为手动回退。主路径不要为内存凭据制造临时文件；若确需兼容 MCP，只能由 Agent 根据本机固定配置写现有固定槽位，浏览器不得提交路径。

以下所有条目均标注为 **事实**、**推断/建议** 或 **unknown**。

## 已发现文件

- `.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md`：当前平台、Agent、Phase 2–6 的产品边界和阶段顺序。
- `.trellis/tasks/09-05-platform-navigation-ai-studio/info.md`：任务恢复点与 Phase 0 风险边界。
- `.trellis/tasks/09-05-platform-navigation-ai-studio/research/harness-mcp-web-architecture.md`：Harness + MCP + Web 的分层结论。
- `.trellis/tasks/09-05-platform-navigation-ai-studio/research/local-agent-web-pairing.md`：此前 loopback / Origin / 配对方向研究。
- `.trellis/tasks/09-05-platform-navigation-ai-studio/research/codex-app-server-probe-20260905.md`：Codex App Server 已验证与未验证能力清单。
- `src/shared/model-connection-file.cjs`：三字段牌桌连接文件 schema、大小和 Origin 校验。
- `src/host/table-web-host.cjs`：浏览器会话、席位绑定、model token 鉴权和 Web/模型命令路由。
- `src/host/project-model-connection.cjs`：固定项目私有槽位的原子激活、清除和 MCP 环境配置。
- `src/run-model-connection.cjs`：现有连接材料手动 activate/clear CLI。
- `src/host/remote-wake-connector.cjs`：远端 wake poll/ack、连接身份冻结、重试和去重。
- `src/host/remote-wake-broker.cjs`：单个活动 connector、通知租约和 ACK 语义。
- `src/host/model-wake-session.cjs`：旧的人类开启 wake 窗口、队列投递和 authority 结算链。
- `src/host/codex-app-server-client.cjs`：Codex App Server stdio 生命周期、任务、结构化回合与 runtime metadata。
- `src/authority/host-surface.cjs`：模型命令 allowlist。
- `src/host/model-command-surface.cjs`：可信席位作用域、禁止身份字段、`take/start/resolve` 编排边界。
- `src/authority/command-surface.cjs`：权威 `ai.start` / `ai.resolve` 语义。
- `plugins/tokengame/codex/project-config.cjs`：Codex 项目的受管 MCP 配置块。
- `plugins/tokengame/README.md`：当前一项目一活动槽、解绑与本地清除的用户边界。
- `web/table/index.html`、`web/table/table.js`：当前连接 UI 和下载连接 JSON 的实现。
- `test/model-context.test.cjs`：模型上下文隐私边界。
- `test/error-code-registry.test.cjs`：跨 `src/*.cjs` 的错误码注册约束。
- `.trellis/spec/frontend/state-management.md`、`.trellis/spec/frontend/type-safety.md`、`.trellis/spec/frontend/quality-guidelines.md`：前端持久化、运行时边界和验证要求。

## 现有实现事实与约束

### 牌桌连接材料

- **事实**：`tokengame.model-connection.v1` 当前精确包含 `schema`、`table_origin`、`model_token` 三个字段；输入上限为 16 KiB。解析器拒绝多余/缺失键，并可用显式 Origin 检查冲突（`src/shared/model-connection-file.cjs:7-8`, `src/shared/model-connection-file.cjs:37-63`）。
- **事实**：`table_origin` 只允许无 path/query/userinfo 的 HTTPS 根 Origin，或 loopback HTTP；控制字符和不合格 URL 被拒绝（`src/shared/model-connection-file.cjs:18-31`）。
- **事实**：`/api/model/bind` 只能由有效浏览器会话调用，需要显式 `acknowledged: true` 和幂等键；这是唯一会把 model token 返回给浏览器的路径（`src/host/table-web-host.cjs:372-415`）。
- **事实**：绑定在服务端内存中关联随机 model token、浏览器 session token、本席 handle 和 generation；`/api/model/unbind` 也需要同一浏览器会话（`src/host/table-web-host.cjs:437-454`）。
- **事实**：模型请求会以 model token 找到绑定，再验证会话和 generation；失败只返回泛化 403。合同版本门禁发生在模型认证之后（`src/host/table-web-host.cjs:1139-1195`）。
- **事实**：当前连接 schema 没有 `expires_at`、`jti` 或时间 TTL。它的有效期由浏览器会话、席位 generation 和显式解绑控制。
- **推断/建议**：UI 不应声称这个 v1 token “N 分钟后过期”。本任务语境下的“短期”应准确表述为“当前会话/席位 generation 生命周期”；真正的时间过期凭据需要后续 v2 schema。

### 当前项目槽位和手动接入

- **事实**：活动连接固定保存在 `<repository>/.tokengame-private/active-model-connection.json`，并被固定 MCP 路径消费（`src/host/project-model-connection.cjs:8-10`）。
- **事实**：激活逻辑校验仓库根、package 和 MCP 文件，拒绝符号链接，创建 0700 私有目录，通过临时文件加 rename 原子写入 0600 文件；清除只作用于固定目标（`src/host/project-model-connection.cjs:23-37`, `src/host/project-model-connection.cjs:52-129`）。
- **事实**：现有 CLI 只提供 activate/clear，并以净化后的结果反馈；Codex 配置更新也只改 TokenGame 自己的受管 MCP block（`src/run-model-connection.cjs:14-33`, `plugins/tokengame/codex/project-config.cjs:39-130`）。
- **事实**：现有文档明确“一项目一个活动槽位”；服务端 unbind 和本地 clear 是两个不同动作。同一 OS 账户仍可读取这些本地文件（`plugins/tokengame/README.md:20-21`, `plugins/tokengame/README.md:39-44`）。
- **推断/建议**：Phase 2 主路径应绕开磁盘槽位并把席位 token 只保存在 Agent 内存里；固定槽位继续作为手动回退或明确启用的 MCP 兼容桥，而不是浏览器配对协议的一部分。

### 当前 wake 路径

- **事实**：`RemoteWakeConnector` 有 1 小时总运行、128 通知、25 秒 poll、16 KiB 响应等硬边界；构造函数语义仍以绝对连接文件为中心，虽然测试注入点可替代实际读取（`src/host/remote-wake-connector.cjs:13-20`, `src/host/remote-wake-connector.cjs:101-126`）。
- **事实**：它每次请求重读连接，但冻结首次见到的 Origin/token；身份变化会停止。它只做 poll/ack，禁止重定向，网络错误有限重试，通知在本地队列真正接收后才 ACK，并对通知去重（`src/host/remote-wake-connector.cjs:144-205`, `src/host/remote-wake-connector.cjs:208-283`）。
- **事实**：Broker 只负责 wake 交接，不运行模型；每席单一活动 connector、有 lease、单个 pending notification 和重放安全 ACK（`src/host/remote-wake-broker.cjs:3-6`, `src/host/remote-wake-broker.cjs:151-279`）。
- **事实**：旧 `ModelWakeSession` 限制窗口最多 4 次/600 秒，队列投递等待 10 秒、结果等待 120 秒。排队成功不等于权威回合完成，只有 `ai.resolve` 真正结算（`src/host/model-wake-session.cjs:11-20`, `src/host/model-wake-session.cjs:388-499`）。
- **推断/建议**：Agent 可复用 connector 的 bounded poll/ACK、身份冻结、拒绝 redirect 和通知去重，但队列 callback 必须在 10 秒内只完成“接收入本地单槽队列”，不能阻塞等待最多 25 秒的模型回合。
- **推断/建议**：这些旧硬限制不能兑现“常驻 Agent + 每手 6 次/25 秒”；Phase 5 必须改触发/窗口策略。Phase 2 不能用“connector 已运行”冒充完整 AI 能力。

### Codex App Server 边界

- **事实**：`CodexAppServerClient` 已实现固定 `codex app-server --stdio` 启动、独立 `cwd` / `configCwd`、环境中剥离 `TOKENGAME_*`、initialize、专用/临时 task、resume、结构化 turn、deadline/cancel/interrupt 和 owned process close（`src/host/codex-app-server-client.cjs:57-75`, `src/host/codex-app-server-client.cjs:371-439`, `src/host/codex-app-server-client.cjs:506-607`）。
- **事实**：结构化模型输出只允许 `silent` 或最长 140 字的 `public_speech`；runtime metadata 以实际 task 响应中的 model/provider/reasoning 为准，缺失时是 unknown（`src/host/codex-app-server-client.cjs:18-36`, `src/host/codex-app-server-client.cjs:78-88`）。
- **事实**：已有 Phase 0 记录只确认 stdio、模型/任务 metadata 和 MCP inventory；持久专用真实 task、真实模型 turn、25 秒终态、并发和真实 MCP 调用仍是 `not_run`。MCP inventory 一次可约 31 秒，因此只能在 setup 阶段缓存，不能每回合调用（`.trellis/tasks/09-05-platform-navigation-ai-studio/research/codex-app-server-probe-20260905.md`）。
- **推断/建议**：Phase 2 Agent 只依赖一个注入的 null/fake host driver 接口，不 import、不实例化 `CodexAppServerClient`。具体 Codex driver 和真实工作循环属于 Phase 3，且必须受上述未验证项门禁。

### 权威命令和模型隐私边界

- **事实**：model 命令面只允许 `ai.take_intents`、`ai.start`、`ai.resolve` 和公开读取；不能直接看任意手牌（`src/authority/host-surface.cjs:130-146`）。
- **事实**：模型命令拒绝 seat、binding、token、session、player、credential、claim 等身份字段；本地受信命令面负责补入真实 claim/credential，并只把 `model_context` 给模型（`src/host/model-command-surface.cjs:31-45`, `src/host/model-command-surface.cjs:369-465`）。
- **事实**：当前 in-process adapter 路径采用 `take → start → evaluate(model_context) → resolve`，模型失败时归一成 silent 以维持牌局活性（`src/host/table-web-host.cjs:637-741`）。
- **推断/建议**：Phase 3 中也应由 Agent seat runner 持有 table token 并执行 `take/start/resolve`；host driver 只能看到已经净化的 `model_context` 和有效 AI profile，绝不能收到 table token、浏览器 grant、session token 或 activation ID。

## 最小 loopback Agent API

### 传输与通用规则

- **推断/建议**：协议前缀固定为 `/v1`，JSON schema 名称也固定版本；未知字段一律拒绝，避免客户端误以为新字段已生效。
- **推断/建议**：产品端固定监听 `http://127.0.0.1:7810`。`7810` 当前未在仓库中被占用，但这不等于系统全局保留；端口冲突必须明确失败，不得自动扫描或随机回退。
- **推断/建议**：除只读 `GET /v1/discovery` 外，所有 API 都要求：
  - 精确 `Host: 127.0.0.1:7810`；
  - 合格且单值的 `Origin`；
  - `Content-Type: application/json`；
  - `X-TokenGold-Agent-Protocol: 1`；
  - 32 KiB 通用 body 上限和 2 秒 body deadline；
  - `Cache-Control: no-store`。
- **推断/建议**：返回 CORS 时只能原样回显已批准/允许启动配对的精确 Origin，并带 `Vary: Origin`；不允许 `*`，不启用 credentialed CORS。OPTIONS 必须逐路由核对 method/header，未知路由、方法或 header 均拒绝。

### 1. 发现

`GET /v1/discovery`

成功响应：

```json
{
  "ok": true,
  "schema": "tokengold.agent.discovery.v1",
  "protocol": { "min": 1, "max": 1 },
  "agent_version": "0.1.0",
  "boot_id": "<uuid>",
  "origin_state": "approval_required",
  "capabilities": {
    "seat_activation": true,
    "codex_driver": false,
    "ai_test": false
  }
}
```

- **推断/建议**：`origin_state` 仅可为 `approval_required | approved | reauthorization_required`。
- **推断/建议**：响应绝不能包含本地目录、进程命令、task/thread ID、table origin、token、model 或 reasoning 信息。
- **推断/建议**：此端点只证明 loopback Agent 可达，不证明 Codex 或 AI 可用。

### 2. 发起浏览器来源配对

`POST /v1/pairings/begin`

请求：

```json
{
  "schema": "tokengold.agent.pair.begin.v1",
  "request_id": "<uuid>",
  "code_challenge": "<43-char-base64url>",
  "challenge_method": "S256"
}
```

Agent 必须只从 HTTP `Origin` header 读取待授权来源，不能接受 body 中的 origin。浏览器生成 32 个随机字节的 verifier，并发送 `BASE64URL(SHA256(verifier))`。

202 响应：

```json
{
  "ok": true,
  "schema": "tokengold.agent.pair.pending.v1",
  "pairing_id": "<uuid>",
  "state": "pending_local_approval",
  "expires_at": "<RFC3339>",
  "approval_url": "http://127.0.0.1:7810/pair/<pairing_id>"
}
```

- **推断/建议**：pending pairing TTL 120 秒；全局最多 16 个，单 Origin 例如每分钟最多 5 次。
- **推断/建议**：若 exact Origin 已批准，`state` 可为 `approved_origin`，但浏览器仍需用 verifier 完成一次 grant 派生。

### 3. 本机确认页

`GET /pair/:pairing_id`

`POST /v1/local/pairings/:pairing_id/decision`

本机确认 POST body：

```json
{
  "csrf_token": "<synchronizer-token>",
  "decision": "approve"
}
```

- **推断/建议**：确认页只接受 Agent 自己的 same-origin 请求，使用 `HttpOnly; SameSite=Strict` cookie 加 hidden synchronizer CSRF token；GET 不得改变状态，批准/拒绝只能 POST。
- **推断/建议**：响应带 `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。
- **推断/建议**：页面必须展示精确 scheme、host、port，并要求用户真实点击；不得依赖发起网页弹窗即自动批准。
- **推断/建议**：批准只落盘 exact Origin 和 policy version，不返回 grant secret。

### 4. 完成配对并获得 Origin grant

`POST /v1/pairings/:pairing_id/complete`

请求：

```json
{
  "schema": "tokengold.agent.pair.complete.v1",
  "request_id": "<uuid>",
  "code_verifier": "<43..128-char-base64url>"
}
```

响应：

```json
{
  "ok": true,
  "schema": "tokengold.agent.grant.v1",
  "grant_id": "<uuid>",
  "expires_at": "<RFC3339>",
  "scopes": [
    "status",
    "challenge",
    "seat.activate",
    "seat.revoke",
    "diagnostics.check"
  ]
}
```

- **推断/建议**：后续 Authorization 使用 `TokenGold <grant_id>.<verifier>`；Agent 只持久化 verifier hash，不持久化明文。
- **推断/建议**：complete 对同一 verifier 可幂等地返回同一 grant 元数据，因为 verifier 本身已是客户端秘密；不得再生成一个服务端明文 bearer 复制给客户端。
- **推断/建议**：跨 Origin grant TTL 可先取 8 小时；只要 exact Origin 仍获持久批准，可以无额外点击续期。设备→Codex 信任不随它到期。
- **事实/边界**：浏览器若将 verifier 放在 IndexedDB/localStorage，同 Origin 脚本可读。这是“批准这个网页 Origin”的固有信任，不等价于设备级宿主信任。非导出 WebCrypto 密钥可作为后续加固，不应阻塞 Phase 2。

### 5. 获取一次性操作 challenge

`POST /v1/challenges`

请求：

```json
{
  "schema": "tokengold.agent.challenge.request.v1",
  "request_id": "<uuid>",
  "operation": "seat.activate"
}
```

响应：

```json
{
  "ok": true,
  "schema": "tokengold.agent.challenge.v1",
  "challenge_id": "<uuid>",
  "nonce": "<base64url>",
  "operation": "seat.activate",
  "expires_at": "<RFC3339>"
}
```

- **推断/建议**：operation allowlist 仅 `seat.activate | seat.revoke | origin.disconnect`；nonce TTL 30 秒、单次使用，绑定 grant、exact Origin、operation。每 grant 最多 16 个未过期 challenge。

### 6. Agent 状态

`POST /v1/status`

请求：

```json
{
  "schema": "tokengold.agent.status.request.v1",
  "request_id": "<uuid>"
}
```

响应示例（Phase 2）：

```json
{
  "ok": true,
  "schema": "tokengold.agent.status.v1",
  "boot_id": "<uuid>",
  "agent": "ready",
  "device": {
    "enabled": true,
    "host": "codex",
    "trust": "approved_driver_not_verified"
  },
  "seat": {
    "state": "material_accepted_waiting_driver"
  },
  "connector": {
    "state": "waiting_for_driver"
  },
  "gates": {
    "loopback": true,
    "origin_grant": true,
    "seat_credential": true,
    "driver": false,
    "ai_test": false
  },
  "manual_fallback": true
}
```

- **推断/建议**：`status` 是只读请求，不需要 nonce，但仍需 exact Origin + grant。
- **推断/建议**：Phase 2 绝不能返回 driver/ai_test 绿色。`agent: ready` 只表示本地控制面已锁定状态目录并监听成功。

### 7. 激活当前席位材料

`POST /v1/seats/activate`

请求：

```json
{
  "schema": "tokengold.agent.seat.activate.v1",
  "operation_id": "<uuid>",
  "challenge_id": "<uuid>",
  "nonce": "<base64url>",
  "connection": {
    "schema": "tokengame.model-connection.v1",
    "table_origin": "https://example.invalid",
    "model_token": "<opaque>"
  }
}
```

响应（Phase 2）：

```json
{
  "ok": true,
  "schema": "tokengold.agent.seat.activation.v1",
  "activation_id": "<uuid>",
  "state": "material_accepted_waiting_driver"
}
```

- **推断/建议**：要求 `connection.table_origin` 与 HTTP `Origin` 精确一致。MVP 的牌桌网页必须从它自己的同源 bind 接口获取连接，再发给本机 Agent；不能由一个控制站网页代传另一个 Origin 的牌桌 token。
- **推断/建议**：实现应调用现有 `parseModelConnection(JSON.stringify(connection), { explicitOrigin: requestOrigin })`，从而复用 schema/大小/origin/token 校验。
- **推断/建议**：拒绝任何额外身份或执行字段，包括 `session_token`、文件路径、command、executable、cwd/configCwd、thread/task ID、model、provider、reasoning/effort。
- **推断/建议**：Agent 应先对牌桌服务器进行窄化鉴权检查，再原子提交内存 activation。最小新增服务端端点建议为 `POST /api/model/check`：复用 `authenticateModelRequest` 和 contract-version gate，只返回 `{ "ok": true, "binding": "active" }`，不返回投影、手牌或身份信息。
- **备选/推断**：若不新增 check route，可用已存在的受保护公开投影请求确认 token，但会扩大返回数据和耦合，不是首选。
- **推断/建议**：一个 Agent 同时只允许一个活动席位。不同 token 或 Origin 的第二次 activate 返回 `agent_seat_in_use`，必须先显式 clean revoke。相同 `operation_id` + 相同 body 只返回缓存结果，不重复验证/启动。
- **推断/建议**：连接材料只驻留进程内存。响应、日志、错误、metrics 和 crash summary 均不得出现连接对象、token、Origin path、thread ID。

### 8. 撤销当前席位

`POST /v1/seats/revoke`

请求：

```json
{
  "schema": "tokengold.agent.seat.revoke.v1",
  "operation_id": "<uuid>",
  "challenge_id": "<uuid>",
  "nonce": "<base64url>",
  "activation_id": "<uuid>"
}
```

成功响应：

```json
{
  "ok": true,
  "schema": "tokengold.agent.seat.revoked.v1",
  "state": "inactive",
  "cleanup_ok": true
}
```

- **推断/建议**：只停止该 activation 拥有的 connector/driver work，清空内存 token，并清理可选固定 MCP 槽位；不得结束整个 OS Agent 进程。
- **推断/建议**：清理不确定时进入 `cleanup_unknown` 并阻止新 activate，直到本机显式修复/重启；不能先显示已断开再留下可能继续说话的旧 worker。
- **事实/边界**：权威 `/api/model/unbind` 需要浏览器 session token，Agent 没有也不应拥有它。因此网页断开应先尝试服务器 unbind 以阻止迟到 publish，同时无论前者是否确定，都调用 Agent revoke；UI 分别呈现 server 和 local cleanup 的结果。

### 9. 诊断

`POST /v1/diagnostics/check`

- **推断/建议**：响应只分别报告 `agent/origin/seat/table_auth/driver/ai_test` gates，不能执行模型回合。
- **推断/建议**：Phase 2 中 driver 必须返回 `not_wired`，AI test endpoint 应不存在或明确 `not_available`；不要用固定文本“我准备好了”伪造真实模型连接。

### 10. 设备级断开

- **推断/建议**：永久撤销设备→Codex 信任是本机确认页/本机设置动作，不提供给远端网页 bearer endpoint。远端网页只可撤销自己的 Origin grant 和当前 activation。

## 配对与设备级信任数据模型

### 必须分开的三层状态

1. **设备→宿主信任（持久）**
   - **推断/建议**：记录本机 TokenGold Agent 是否获准使用本机 Codex，以及 policy version、host config reference。
   - **事实/产品决定边界**：PRD 的测试期“永久信任”可落在这一层，而不是让任意未来网页永久控制本机宿主（`.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md:49-56`）。
2. **网页 exact Origin grant（可撤销、有 TTL）**
   - **推断/建议**：记录 exact scheme/host/port、grant hash/scopes/expiry/policy version。
   - **推断/建议**：新增/变化的 HTTPS 隧道 Origin 必须再次出现本机确认页；这不会要求重新批准 Codex 设备信任。
3. **当前席位 activation（仅内存）**
   - **推断/建议**：关联 activation_id、table origin、token、token fingerprint（只供等同性比较）、连接 generation 可验证状态、owned connector/worker handles，不持久化原始 token。

### 状态机

- Origin：`unapproved → pending_local_approval → approved`；policy version 不匹配时 `reauthorization_required`；可 `revoked`。
- Host binding：`unconfigured → approved_driver_not_verified`（Phase 2）`→ ready`（Phase 3）；也可 `disabled/revoked`。
- Seat：`inactive → validating → material_accepted_waiting_driver`（Phase 2）`→ connecting → active`（Phase 3）`→ revoking → inactive`；异常清理为 `cleanup_unknown`。

### 为什么不能把 Origin 与设备信任合并

- **推断**：浏览器页面是网络来源，Codex 是本机高权限能力。若“信任 Codex”自动信任所有后续网页 Origin，则任意临时隧道、DNS/托管变更或被接管页面都可继承本机控制权。
- **unknown**：项目目前没有稳定、签名且可验证的 TokenGold 生产网页身份，因此无法安全地把一类未来 HTTPS Origin 自动视作同一产品。

## Origin / Host / CSRF / nonce / 重放 / 过期规则

### Host 与转发头

- **推断/建议**：只接受单一精确 `Host: 127.0.0.1:<configured-port>`；拒绝 missing、多值/逗号、`localhost`、IPv6、userinfo 风格、尾点和端口不匹配。
- **推断/建议**：任何 `Forwarded`、`X-Forwarded-Host`、`X-Forwarded-For`、`X-Forwarded-Proto` 都拒绝。Agent 不是反向代理应用，不能让代理头重定义请求边界。

### Origin

- **推断/建议**：允许发起配对的 Origin 形状应与现有 connection Origin 至少同等严格：HTTPS 根 Origin，或 loopback HTTP 根 Origin。拒绝非 loopback HTTP、`null`、missing、多值/逗号、userinfo、path/query/fragment、控制字符。
- **推断/建议**：特权端点必须匹配持久批准的 exact scheme + hostname + port；同域不同端口、HTTP/HTTPS 切换、子域都不是同一个 grant。
- **推断/建议**：`discovery` 与 `pairings/begin/complete` 是唯一未配对例外，并且 begin 只能建立 pending record，不能触发 Codex、读取文件或接受席位材料。

### CSRF

- **推断/建议**：跨 Origin Agent API 不依赖 cookie，使用 Origin-bound grant + challenge；本机确认 UI 才使用 Strict cookie + synchronizer token。
- **推断/建议**：本机批准页不能通过 GET、图片、iframe 或 simple form 完成批准；CSP/frame denial 和 POST JSON/form token 同时存在。

### nonce 与幂等

所有有副作用操作采用以下顺序：

1. 校验 Host、Origin、grant、scope、protocol/schema；
2. 以 `(grant_id, origin, operation_id)` 查找完成记录；
3. 同 key 且 body digest 相同，返回缓存的净化响应，不再次执行；
4. 同 key 但 digest 不同，返回冲突；
5. 新 key 才原子校验并消费 nonce（绑定 grant/origin/operation、未过期、未使用）；
6. 执行一次，记录不含秘密的结果。

- **推断/建议**：同 nonce 并发双请求必须只有一个获得消费权；另一个要么命中完成记录，要么被拒绝，不能双执行。
- **推断/建议**：nonce 防止抓包后的机械重放和客户端误重试导致重复副作用，但不能防止攻击者已经窃得长期 grant 后主动申请新 challenge；不要把 nonce 描述成 bearer 被盗防护。
- **推断/建议**：幂等缓存最多 128 条/10 分钟；只能清除已过期记录。容量耗尽时 fail closed，不应驱逐仍存活记录后让旧 operation 再次变成“新操作”。

### 过期

- Pairing pending：建议 120 秒。
- Challenge nonce：建议 30 秒。
- Origin grant：测试期建议 8 小时，可在 exact Origin 仍批准时静默续期。
- Device→Codex trust：测试期无时间 TTL，但 policy version 提升必须重新本机批准。
- Seat v1 token：**事实**上没有时间 TTL；由 server session/generation/unbind 终止。
- **unknown**：生产期 token rotation、稳定站点 identity、device enrollment 和撤销传播协议尚未设计。

## 安全接收当前牌桌本席连接材料

### 推荐主流程

1. 用户在当前牌桌网页点击“连接我的 Codex”。
2. 网页以当前 browser session 同源调用 `/api/model/bind`，带既有明确 consent 和 idempotency key。
3. 返回的三字段 connection 只放在函数局部变量；立即向 Agent 申请 challenge，再 POST `/v1/seats/activate`。
4. 网页不得把 connection 写入 DOM attribute、URL、query/hash、console、analytics、错误监控、local/session storage 或下载文件；`finally` 中释放引用。
5. Agent 先校验 Host/Origin/grant/nonce/schema，再用现有 parser 严格解析，并要求 table_origin 精确等于请求 Origin。
6. Agent 用窄化 `/api/model/check` 验证 token 仍属于活动 binding；禁止 redirect，限制响应和 deadline。
7. 只有验证成功后，才原子写入单席内存 activation；Phase 2 标记 `material_accepted_waiting_driver`。
8. 断开时网页先 server unbind，再 local revoke；无论一边失败与否都尝试另一边，并呈现部分成功。

### 与现有固定文件槽的关系

- **推断/建议**：不要为了复用 `RemoteWakeConnector` 而先把浏览器 token 写进临时任意路径，再把路径传来传去；这会扩大凭据副本和 path injection 面。
- **推断/建议**：如 Phase 3 确需 MCP/queue 兼容，可从 `project-model-connection.cjs` 提取内部 `publishProjectConnection(repositoryRoot, parsedConnection)`，但 repository root 必须来自 Agent 本机配置，不能来自网页。现有 CLI 仍只是这个内部能力的手动 wrapper。
- **推断/建议**：Agent 退出/席位撤销时清理自己写入的固定槽；若无法确认清理，进入 `cleanup_unknown`。

## 复用或替代现有连接与 wake 组件

### project-model-connection

- **保留**：现有 schema/parser、固定槽路径、symlink 防护、原子写和明确 clear 行为。
- **替代主路径**：浏览器→Agent 使用内存 connection provider，不再要求用户下载 JSON 和执行 activate CLI。
- **兼容路径**：手动下载/CLI/MCP 保持可用，作为 rollback；UI 应把它降为“高级/手动连接”。
- **不要做**：从 Web 接收绝对路径、仓库路径、MCP 路径或任意文件内容；也不要把 Agent 私有状态目录放进项目仓库。

### remote-wake-connector

- **保留**：远端 poll/ack、redirect 拒绝、响应边界、有限网络重试、notification dedup、连接身份变化 fail-close。
- **建议的小型重构（Phase 3）**：构造函数接受互斥的 `connectionProvider()` 或 `connectionFile`；旧 CLI 继续走 `connectionFile`，Agent 走 memory provider。不要用虚假的文件路径触发注入分支。
- **Agent 队列语义**：`queueNotification` 只将通知放进单槽本地工作队列并快速确认接收；真实模型回合异步运行，最终仍通过 authority `ai.resolve` 结算。
- **生命周期**：Connector 仍有 1 小时/128 条硬上限。Agent 若续跑必须显式续建并遵守 Broker 的 connector lease/in-use 语义，不能通过多实例扫描或抢占。
- **非目标**：Phase 2 不启动 connector；Phase 3 可以接回兼容 wake；Phase 5 才重做常驻/每手额度策略。

## 与 CodexAppServerClient 的 Phase 3 边界

### Phase 2 可预留的宿主中立接口

```js
class HostDriver {
  async probe({ signal }) {}
  async ensureGameTask({ developerInstructions, signal }) {}
  async evaluate({ taskId, modelContext, aiProfile, timeoutMs, signal }) {}
  async close() {}
}
```

- **推断/建议**：Phase 2 只提供 contract + `NullHostDriver`，其状态固定 `not_wired`；单元测试可注入 fake，但产品 build 不得通过 fake 变绿。
- **推断/建议**：驱动输入只包含净化后的 `modelContext`、Agent 本地选出的 AI profile 和 timeout；不能含 table/model token、Origin grant、session、activation ID、浏览器传入 prompt、cwd、thread ID 或 model override。
- **推断/建议**：Agent/seat runner 而非 driver 持有 table credential，执行 `take_intents → ai.start → driver.evaluate → ai.resolve`。`ai.start` 成功后即使 driver 超时/取消，也应 best-effort 用 `silent` resolve 释放权威 turn；禁止迟到文本发布。

### Phase 3 concrete Codex driver

- 使用当前客户端实际导出的 `startDedicatedThread` / `resumeThread` / `runStructuredTurn`，专用 game task ID 只落本机私有状态。
- 不从 Web 接受模型和推理强度覆盖；以 task runtime metadata 作为实际模型事实。
- `configCwd`（宿主配置/信任根）与 game `cwd` 分开，由本机配置决定，不传给网页。
- MCP inventory 只在 setup/显式诊断缓存；不能每回合跑。
- 每个专用 task 串行一个 turn；超时由 client interrupt，再由 seat runner 处理 silent resolve。
- `CodexAppServerClient` 已剥离 `TOKENGAME_*` 环境变量，这一约束应保持，确保 table token 不进入模型子进程。
- **门禁/unknown**：专用持久真实 task、真实 structured turn、25 秒内终态、并发和实际 TokenGame MCP 调用尚未跑过，因此 Phase 3 上线必须保留现有 queue/MCP fallback，不能默认切换。

## 启动、停止、端口发现和私有状态目录

### 启动与发现

- **推断/建议**：入口 `node src/run-agent.cjs` 或 package script `npm run agent`；构造函数无 I/O，显式 `start()` 才加载状态、获取单实例锁、绑定 127.0.0.1 和发布 runtime metadata。
- **推断/建议**：只有状态目录和 lock 成功、监听成功后才报告 `agent: ready`。
- **推断/建议**：浏览器固定请求 `127.0.0.1:7810/v1/discovery`；如果不可达，UI 给“启动/安装本地 Agent”和“手动连接”选项。浏览器本身不能在通用 Web 页面中启动 OS 进程。
- **推断/建议**：产品中不做端口扫描。测试可通过依赖注入使用 ephemeral port，但协议和默认端口常量必须仍唯一。

### 停止

- **推断/建议**：只响应 SIGINT/SIGTERM、服务管理器或 owned test shutdown；浏览器“断开”只 revoke activation/Origin grant，不停止 Agent 进程。
- **推断/建议**：stop 顺序：停止接新请求 → 中止 owned seat work/connector → best-effort 清连接槽 → 清内存秘密 → 关闭 HTTP listener → 释放 lock。任何清理不确定都不能留下绿色 ready marker。
- **unknown**：系统开机自启、安装器、签名、自动更新、崩溃恢复和 stale lock 取舍未设计；不应由 Phase 2 顺便实现。

### 私有状态目录

- Windows：`%LOCALAPPDATA%\TokenGold\Agent\v1`
- macOS：`~/Library/Application Support/TokenGold/Agent/v1`
- Linux：`${XDG_STATE_HOME:-~/.local/state}/tokengold/agent/v1`

建议内容：

- `device.json`：schema、device_id、enabled、policy_version、host bindings、本机 game/config reference、approved origins；无 table token。
- `grants.json`：grant_id、exact origin、verifier hash、scopes、expiry/revocation、policy version。
- `game-task.json`（Phase 3）：host、task/thread ID、runtime metadata、last validation；从不返回浏览器。
- `runtime.json`：boot_id、port、pid、started_at；无 token/grant/thread。
- `agent.lock`：单实例锁。

安全要求：

- **推断/建议**：POSIX 目录 0700、文件 0600；拒绝 symlink/reparse point，临时文件 + fsync + rename 原子替换。
- **推断/建议**：当前 seat token、nonce、pending model work、connector handle 只在内存中。
- **推断/建议**：若写项目 MCP 固定槽，只保留一份既有兼容文件，并在 revoke/exit 清除；Agent 自己的 state 不重复持久化 token。
- **unknown**：Windows 上 `chmod` 不能等价证明 ACL 隔离；同一 OS 账户下其他进程仍可能读取状态，因此不能把“本地文件私有”描述成恶意同账户进程隔离。

## 边界测试矩阵

### Listener / Host

- 只绑定 `127.0.0.1`；产品配置尝试 LAN、`0.0.0.0`、`::`、`localhost` 均拒绝。
- 7810 被占用时启动失败且不扫描/回退；不能附着到未知进程。
- Host missing、多值、错端口、`localhost`、尾点、userinfo/歧义编码、Forwarded/X-Forwarded-* 均拒绝。

### Origin / CORS / preflight

- 未配对合格 HTTPS/loopback HTTP Origin 只能 discovery/begin/complete；不能 status/activate/revoke。
- exact Origin 通过；scheme、host、port、子域任一变化均拒绝。
- `Origin: null`、missing、多值/逗号、非 loopback HTTP、带 path/query/userinfo/control char 均拒绝。
- `Access-Control-Allow-Origin` 只回显 exact Origin，带 `Vary: Origin`，无 wildcard、无 credentials、全程 no-store。
- OPTIONS 对未知路由、方法、header 拒绝；合法预检只开放实际所需 method/header。

### Pairing / 本机批准

- 批准前 complete、错误 verifier、过期、deny 后 complete、已完成重放全部覆盖。
- 相同 request/operation + 相同 body 幂等；相同 ID + 变化 body 冲突。
- pending cap、单 Origin rate limit、并发 approve/deny 只有一个终态。
- 本机批准 GET 不变更状态；无/错 CSRF 拒绝；frame/CSP/referrer headers 存在。
- policy version bump 后旧 approved origin/grant 变 `reauthorization_required`。

### Grant / nonce / idempotency

- 错 grant、错 Origin、缺 scope、expired、revoked 均拒绝且不泄露哪个字段错误。
- nonce 绑定错误 operation/grant/Origin、过期、重复、新 operation 复用全部拒绝。
- 同 nonce 并发双请求恰好一次副作用。
- 完成的相同 operation_id/body 返回净化缓存，不重启 connector/不再验证；body 改变冲突。
- 幂等缓存容量/过期可用可控 fake clock 测试，不使用真实 sleep。

### 席位连接材料

- exact 三字段成功；extra field、session token、path、command、executable、cwd/configCwd、thread/model/reasoning 字段均 fail closed。
- bad schema/token、非根 Origin、远端 HTTP、request Origin 冲突、oversize/bad JSON/slow body 全覆盖。
- model check 遇到 redirect、超时、oversize、bad JSON、token revoked/generation changed 均不提交 activation。
- 日志/响应/错误/快照 canary 断言中不含 model token、connection JSON、路径、thread ID。
- 第二个不同席位返回 `agent_seat_in_use`；相同幂等操作不重复。
- revoke 后内存 token 清除；cleanup unknown 阻止新 activate；Agent 重启不能复活旧 seat。
- server unbind 后迟到 resolve 被权威拒绝；本地 revoke 与 server unbind 的部分失败可独立呈现。

### 生命周期

- constructor 无文件/端口 I/O；start 成功后才 ready。
- 第二实例/lock 冲突明确失败；stop 只清 owned resources。
- SIGINT/SIGTERM 中止 pending work、清内存、关 listener、释放 lock。
- close/slot cleanup 失败时不显示绿色；stale lock 行为需显式测试而非盲删。
- 浏览器没有“停止 Agent 进程”权限。

### Phase 边界

- Phase 2 产品测试断言 Codex process spawn 次数为 0、模型 turn 次数为 0、driver gate 为 false。
- fake/null driver 只能用于边界单测，不能令产品 status 变 ready。
- 旧手动 JSON/CLI/MCP 路径仍工作；新 Agent 失败时回退可见。
- driver prompt/env 中不存在 table token、Origin grant、session token、activation ID。
- 测试先断言场景/fixture 数量非零，再断言结果，避免“检查没跑到也绿”；HTTP integration 必须真实发请求并在 finally 关闭 server。

## 建议代码文件与职责

### Phase 2

- `src/shared/agent-protocol.cjs`：默认端口、protocol/schema 常量、route/method/字段 allowlist、公共 size/TTL limits。
- `src/agent/origin-policy.cjs`：Host、Origin、CORS/preflight 判定；纯函数为主。
- `src/agent/pairing-store.cjs`：pending pairing、verifier hash grant、nonce、幂等缓存；注入 clock/random。
- `src/agent/device-state.cjs`：跨平台私有目录、schema、policy version、原子持久化和 revoke。
- `src/agent/seat-activation.cjs`：单席状态机、connection parser、table-auth probe、内存 secret 清理；注入 null driver。
- `src/agent/server.cjs`：loopback HTTP server、route dispatch、body/response limits、local approval page。
- `src/run-agent.cjs`：显式 start/stop、signal handling、净化后的启动错误。
- `package.json`：增加 `agent` script。
- `src/host/table-web-host.cjs`：若采用首选方案，增加极窄 `/api/model/check`，复用现有 model auth/version gate。
- `web/table/table.js`、`web/table/index.html`：在 Agent 端先可独立验证后接入一键配对/连接，保留手动 fallback。
- `src/contract/adapter-contract.cjs`：若当前项目仍由此文件分类所有错误码，新 Agent error codes 必须加入分类；全局测试会扫描 `src/*.cjs`（`test/error-code-registry.test.cjs:29-140`）。

### Phase 3

- `src/agent/host-driver.cjs`：宿主中立接口和 Null driver。
- `src/agent/codex-driver.cjs`：封装 `CodexAppServerClient`，不接触 table credential。
- `src/agent/seat-runner.cjs`：串行 take/start/evaluate/resolve、timeout/silent fallback、迟到结果丢弃。
- `src/host/remote-wake-connector.cjs`：可选扩展互斥 `connectionProvider`，保留原文件路径构造方式。
- `src/host/project-model-connection.cjs`：可选抽取只接收已解析对象和固定本机 repository root 的内部 publisher。

## 建议测试文件

- `test/local-agent-protocol.test.cjs`：schema、字段、size、版本、response redaction。
- `test/local-agent-origin-security.test.cjs`：Host/Origin/CORS/preflight/Forwarded 矩阵。
- `test/local-agent-pairing.test.cjs`：PKCE-like verifier、local click/CSRF、grant/revoke/expiry/policy version。
- `test/local-agent-seat-activation.test.cjs`：bind 对象、exact Origin、auth check、单席、撤销、secret canary。
- `test/local-agent-lifecycle.test.cjs`：explicit start/stop、port collision、lock、signals、cleanup unknown。
- `test/local-agent-driver-boundary.test.cjs`：Phase 2 只用 null/fake，断言 zero spawn/turn 和 secret 不进入 driver。
- 扩展 `test/error-code-registry.test.cjs`：新 Agent error code 全部分类且没有零命中检查。
- 扩展 `test/model-connection-origin.test.cjs`：HTTP Origin header 与 connection Origin 精确一致。
- 仅在抽取 publisher/provider 时扩展 `test/project-model-connection.test.cjs`、`test/remote-wake-connector.test.cjs`，证明旧 CLI 构造方式未回归。
- Phase 2 单元/HTTP integration 稳定后，再加 Playwright “两个不同 Origin + 本机批准模拟”浏览器测试；不应先用 UI smoke 掩盖服务端协议缺口。

## 与相关规格的对应

- `.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md:49-65`：loopback Agent、来源/nonce、设备信任、每席凭据、driver 只在本机调用和 queue fallback。
- `.trellis/tasks/09-05-platform-navigation-ai-studio/prd.md:237-255`：Phase 2 只负责安全与生命周期；Phase 3 才是 driver；Phase 5 才是 AI 设置和每手频率/等待时间。
- `.trellis/spec/frontend/state-management.md`：当前 browser session token 的 sessionStorage 约束不能被误用来描述 Agent grant；二者是不同 credential/trust layer。
- `.trellis/spec/frontend/type-safety.md`：所有 HTTP/文件输入必须在 runtime 边界验证，不允许仅靠前端类型。
- `.trellis/spec/frontend/quality-guidelines.md`：Agent/UI readiness 必须来自真实状态，不能用固定成功文本或 mock 伪造。

## External references

已有仓库研究引用了以下浏览器资料，本轮代码级研究没有联网重新抓取或核验：

- MDN Local network access：`https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Local_network_access`
- Chrome Local Network Access：`https://developer.chrome.com/blog/local-network-access`
- MDN Secure Contexts：`https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts`

因此浏览器对公网 HTTPS 页面访问 loopback 的具体提示、预检和版本差异，仍应在目标 Chrome/Edge/Safari 实机门禁中确认。

## Caveats / Not Found

- **unknown**：`7810` 没在仓库中使用，但未证明不会与用户机器上的其他软件冲突；产品仍应以 bind 失败为最终冲突检测。
- **unknown**：不同浏览器版本的 Local Network Access 行为没有在本轮实机验证；不能只靠 CORS 单元测试宣称浏览器可达。
- **unknown**：动态 HTTPS 隧道没有稳定站点身份，每次 Origin 变化需要本机批准。自动继承信任需要后续签名站点/服务身份设计。
- **unknown**：生产身份认证、设备 enrollment、token rotation、撤销传播、安装器签名和更新供应链尚未设计。
- **事实**：当前 model-connection v1 没有时间 TTL；不能假装已经满足时间过期要求。
- **事实/边界**：POSIX mode 或 Windows 本地目录不能抵御同一 OS 账户下的恶意进程；Host/Origin/CORS 也不能替代本机进程安全。
- **unknown**：Windows ACL、reparse point、stale lock 和崩溃恢复的最终实现需要平台专项验证。
- **unknown**：persistent Codex game task、真实模型结构化 turn、25 秒终态、并发和实际 MCP 调用未跑；这是 Phase 3 的发布门禁，不应回填为 Phase 2 事实。
- **unknown**：Codex 专用 task 能否在选定 cwd/configCwd 下稳定加载所需 TokenGame plugin/MCP，仍需真实 probe。
- **事实**：现有旧 wake session 的 4/600 秒和 connector 1 小时/128 通知限制不满足长期常驻与每手 6 次产品目标；需要 Phase 5，而非 Phase 2 暗中扩容。
- **unknown**：Agent 访问公网 HTTPS 牌桌目前依赖系统证书链/隧道信任，未设计 TokenGold 自有服务身份 pinning。
- 本轮没有运行测试，没有触碰或输出任何 model token、browser session、grant、thread/task credential，也没有修改产品代码。
