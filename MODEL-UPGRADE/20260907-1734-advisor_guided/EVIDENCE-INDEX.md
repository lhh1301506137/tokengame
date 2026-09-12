# 证据索引

以下路径均为实际读取过的仓库路径；运行时目录内日志未受版本控制，转交仓库时不能假定对方拥有这些日志。

| 标识 | 来源 | 支持范围 |
| --- | --- | --- |
| E1 | 当前任务 `prd.md:40`、`:80`、`:232`、`:271` | 用户确认的向导、预算、独立任务和平台边界 |
| E2 | `src/agent/seat-runner.cjs:86`、`:129`；`src/agent/server.cjs:290` | 普通命令拒绝变成永久故障并清席 |
| E3 | 本轮内存牌桌反例；权威 `src/authority/seat-ai-store.cjs:734` | 关 AI 导致启动拒绝，重新开 AI 后 runner 不恢复 |
| E4 | `src/host/codex-game-driver.cjs:106`、`:137`、`:268`；本轮假宿主反例 | 当前任务绑定及跨连续席位复用，不等于已观察到泄露 |
| E5 | `src/host/codex-app-server-client.cjs:451`、`:559`；driver `:159` | 只读沙箱、提示约束、隔离仍未验证的声明 |
| E6 | `src/agent/server.cjs:251`、`:373` | 私有测试依赖活动席位 |
| E7 | `src/authority/seat-ai-store.cjs:20`、`web/table/table.js:1850`、Agent `:284` | 默认旧上限 8；档案尚未接入 runner；新路径响应有 25 秒本地上限 |
| E8 | `.trellis/.runtime/agent-integration-20260907/npm-test.log` | 既有 1705 通过，失败/取消/跳过/待办均 0，90041.7988 毫秒 |
| E9 | 同目录 `source-identity.json` | 本轮 14 个重点文件哈希一致，基线与 Node 一致，不是全仓指纹 |
| E10 | `output/playwright/agent-wizard-final-20260907/result.json` | 既有向导 31 项，13104 毫秒，脚本异常/清理异常均 0；含预期 HTTP/连接失败控制台记录 |
| E11 | `.trellis/tasks/09-05-platform-navigation-ai-studio/info.md` | 本轮读取的真实私有诊断与授权窗口记录，不是本轮实测 |

E11 的入口仅为已读取的 `info.md`。真实私有样本只是读取既有记录，未重新验证；预算窗口已结束的限制也取自当前实施说明。

本轮两个成功反例只在内存运行，真实模型调用 0，未写测试脚本、变异源码或牌局文件。首个反例初稿漏等异步 `core.dispatch`，夹具断言失败；补上等待后重跑才得到 E3，前次失败不归因产品。
