# 当前执行路径与边界

```text
Web 设置 / 私人牌桌
  ├─ 权威服务：规则、短期席位令牌、可见投影、公开终态
  └─ 本机 Agent：网页批准、当前席位、driver / runner 生命周期
       ├─ table-model-client：本席 take → start → resolve
       └─ Codex driver：独立游戏任务 → 结构化模型回合
            └─ App Server：真实宿主执行边界（仍需能力实证）
```

源码入口：`src/agent/server.cjs`、`src/agent/seat-runner.cjs`、`src/agent/table-model-client.cjs`、`src/host/codex-game-driver.cjs`、`src/host/codex-app-server-client.cjs`。

良好边界：牌桌模型令牌留在本机 Agent；driver 不承担官方下注，不接收牌桌令牌；模型只返回结构化表达；私有诊断使用新临时任务。

当前耦合：driver 只能随当前席位激活，私有测试也检查活动席位；持久任务绑定只有程序与配置目录，没有牌桌参与身份；runner 把所有失败命令统一升级成永久故障。详细影响见交接文档。

推荐仍保持模块化单体，不新增分布式服务。把设备模型就绪与当前席位订阅拆成两个生命周期，不等于引入两套状态真相或重复造连接器。
