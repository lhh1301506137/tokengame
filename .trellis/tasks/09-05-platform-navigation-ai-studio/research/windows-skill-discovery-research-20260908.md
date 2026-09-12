# Windows 技能来源：读取前限制研究与后续测试环境

## 结论与范围

本轮只读核对官方文档、固定版本源码和两项本机环境事实，未启动 Codex、运行探针或调用模型。随后仅写入本研究与恢复指针；没有修改产品、测试代码、用户技能、系统组件或 Codex 配置，没有 commit/push。

已找到上一片真实用户技能目录进入合成请求的明确源码解释：Windows 的系统主目录查询不依赖临时 HOME/USERPROFILE；宿主技能发现先扫描，再应用逐项禁用。审阅到的配置不能作为“读取前仅允许合成来源”的依据。尤其 `skip_host_skill_discovery` 不是无条件总开关，在所查 App Server 注册路径中不能跳过发现。

这不是新的产品实测失败，也不证明扑克机制有问题。上一片控制组来源失败、受限组未运行、新旧锁保留的事实继续有效，见 [原始报告](windows-sources-isolation-20260908.md)。本片不改变平台目标、独立游戏任务路线或六项请求约束，不放行默认 driver、真实模型或好友验收。

## 可复核的源码链

Codex 源码统一固定为 `3d2ee51ca2d5db578f328aa75e20aa22c0197c9a`。它对应已研究安装版本，但未证明已安装二进制逐字节由此源码构建；源码结论不是完整文件访问追踪。

| 位置 | 本轮确认的含义 |
| --- | --- |
| [host_roots.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/host_roots.rs) | 用户技能来源包含 CODEX_HOME/skills 和 `dirs::home_dir()` 下的 `.agents/skills`；额外根是追加，不替换默认用户根。 |
| [dirs 6.0.0 / win.rs](https://docs.rs/crate/dirs/6.0.0/source/src/win.rs)、[dirs-sys 0.5.0](https://docs.rs/dirs-sys/0.5.0/src/dirs_sys/lib.rs.html#150-174) | Windows home 查询转到 Known Folder 的用户 Profile。仅改环境变量不足以重定向该来源。 |
| [loader/host.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/loader/host.rs) | 技能元数据解析读取文件文本，其调用未附游戏回合沙箱；不调用技能工具也可能已经读过文件。 |
| [host_service.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/host_service.rs) | 先装载/合并技能，再解析 disabled_paths；关闭 bundled 仅去掉 System 范围。 |
| [skills_config.rs](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/config/src/skills_config.rs)、[配置 schema](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/config.schema.json) | 所查 SkillsConfig 提供逐项名称/路径启停、上下文指令、bundled 和上下文上限；未找到替换用户根的配置。逐项名称匹配不是任意通配禁止。 |
| [app-server/extensions.rs:114](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/app-server/src/extensions.rs#L114) | 构造技能提供器时直接注册 HostSkillProvider；随后才映射 include_instructions、orchestrator 等配置。 |
| [extension.rs:329](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/skills/src/extension.rs#L329)、[registry.rs:197](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/ext/extension-api/src/registry.rs#L197) | 发现需求由是否注册宿主提供器决定；注册表汇总该需求，而非按模型可见开关直接清零。 |
| [session.rs:575](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/core/src/session/session.rs#L575)、[features/lib.rs:1334](https://github.com/openai/codex/blob/3d2ee51ca2d5db578f328aa75e20aa22c0197c9a/codex-rs/features/src/lib.rs#L1334) | 跳过发现要求实验开关为真且没有扩展需要宿主技能快照。上述 App Server 路径不满足后一个条件，随后调用 snapshot_for_config。 |

[官方 App Server 技能文档](https://learn.chatgpt.com/docs/app-server#skills)描述 skills/list、额外根和逐项启停，没有提供本任务所需的读取前来源隔离保证。只隐藏模型目录、关闭自动指令或在请求到达后拒收，均不能据此声称宿主没有扫描真实文件。

限定结论：已排除上述已审配置作为本机来源隔离的充分条件；未穷举所有构建、企业管理配置或未来版本。受限组实际会读哪些文件仍 unknown，不能把源码推断改写为该组已运行。

## 专业建议：将合成实机移入独立 Windows 测试环境

建议使用 Windows Sandbox 或现有专用 Windows 虚拟机。它是开发验收工具，不新增玩家安装虚拟机的产品要求，也不因此把产品部署架构改成虚拟机。

候选环境只映射预先审阅的合成输入包，输入只读；不映射用户目录、完整仓库、认证、真实技能或旧原始请求。仅单独的空结果目录允许回写，结果作为不可信数据读取，绝不自动执行。关闭外网/宿主网络、剪贴板、音视频、打印机和 GPU 共享；假模型服务与 Codex 均运行在来宾内部。来宾回环端点可用性、安装二进制依赖、结果导出和原清理合同都需要实际验证，当前为 not_run。

[微软配置文档](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file)支持显式关闭网络与剪贴板、指定只读映射；默认值不能当隔离配置。只读映射仍会暴露被映射内容，可写映射的修改会保留在宿主。因此输入必须是精确合成包，不能直接映射 Downloads 或整个工程。

本机只读检查返回 Windows EditionID 为 Professional，标准位置 `C:/Windows/System32/WindowsSandbox.exe` 不存在。未检查或更改可选组件状态；固件虚拟化、硬件条件、是否需重启仍 unknown。不能仅凭版本名断言可立即运行。

[微软安装说明](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-install)要求满足虚拟化等条件，并可能需要启用系统组件、管理员权限及重启。由于这是现有授权排除的系统变更，需要用户单独同意。提案为：允许检查并启用本机 Windows Sandbox 及其必需依赖，用于本项目零费用合成验证；需要重启时交由用户手动执行，不自动重启，不更改 BIOS，不更改 Codex 配置、不接真实账号。提案尚未获批，也未执行。

不推荐为了让本轮通过而删除/临时隐藏真实技能、授权读取整个用户资料、修改已安装 Codex 二进制，或另写一层未经验证的本机文件拦截器。若不允许系统组件变更，可以使用用户提供的干净 Windows 虚拟机；继续本机同配置重试不构成替代方案。

## 恢复、验证与成本

- 当前分类：安全研究已完成；来源实机仍暂停。没有新增普通测试次数门，也没有用“继续”解除失败锁。下一用户决定仅涉及新增隔离测试环境的系统影响。
- 用户授权来源为 DEC-20260908-005/006；Dual 要求观察到范围失守后停止受影响实机，但不禁止安全研究。选择固定源码追踪和推荐现成 Windows 隔离环境属于 Primary 专业判断，不是 Dual 指定技术。
- 本轮未跑单测、变异、全库、浏览器或 Codex。上一片 76/76 和 8 条变异仅保留原修订证据，不累计成本轮成绩。真实模型调用、费用和宿主启动均为 0。
- 读取远端 `core/src/codex.rs` 曾返回 404，随后按固定提交目录查到 `core/src/session/session.rs`；未把错误路径作为证据。外部文档会更新，核心结论以固定源码链接与上一片本机观察区分记录。
- 研究总耗时和工具消费 unknown，不用各命令 wall 相加估算完整开发成本。本轮实际字节语言检查、文档检查与精确本机只读结果存于 `C:/Users/13015/AppData/Local/Temp/tokengold-skill-research-qa-20260908/`；这是本机生成证据，不是已提交产物。

当前能力判定仍沿用原始报告的失败结果。本研究没有新的运行成功判定，不关闭工具隔离、真实牌局 AI 或 MVP 节点。
