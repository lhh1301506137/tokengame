# 开发方读到的实现关系

以下路径相对于第一包。先按 candidate 中的实际字节判断玩家会走到哪里，再按 source 看开发方式。请分别核对能走通的路径和只在源码里出现的路径。

| 从哪里进入 | 可追踪的文件 | 可见结果 |
|---|---|---|
| 收到包与首次启动 | 00-Open.html、各启动命令、scripts/friend-start.cjs、src/run-beta.cjs | 打开入口、加入方式和失败提示 |
| 身份与开桌 | web/table/player-panel.mjs、table.js、src/host/table-web-host.cjs、src/authority/room-directory.cjs、room-store.cjs | 自己的身份、买入与他人进出 |
| 真人决定与结算 | src/authority/command-surface.cjs、table-orchestrator.cjs、src/game/registry.cjs、holdem.cjs、player-wallet.cjs | 动作只生效一次，结算与离桌能核对 |
| 搭档来源与接入 | scripts/friend-ai.cjs、friend-codex.cjs、plugins/tokengame/codex/bind-session.cjs、web/table/agent-connection.mjs、src/agent/server.cjs | 玩家能识别会话、私测原文和这次的回复 |
| 桌上搭档 | src/authority/seat-ai-store.cjs、src/agent/seat-runner.cjs、src/host/codex-desktop-session.cjs、claude-code-game-driver.cjs、table-view-model.cjs | 发言或沉默、出现时机和观看者 |
| 复盘和下一局 | web/table/replay-theater.mjs、hand-library.mjs、ai-studio.mjs、src/shared/ai-profile.cjs | 谁能看到哪些历史，哪些设置下次生效 |

source/scripts/package-friends.cjs 定义分发清单。共同路径中三个文件存在打包差异，涉及启动器与连接说明中的版本标记，以及开发命令服务的默认值。可在证据清单核对。源码里的开发探针、测试和插件入口不能直接算进交付承诺。
