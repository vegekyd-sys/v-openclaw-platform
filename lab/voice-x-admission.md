# X 的 Workspace 调用

个人网页电话选择 X 时，受信任的 Voice 服务另建一个已认证的 Gateway 连接，声明 `voice-direct-tools` 和 `voice-workspace-exec-v1`。生产启用开关为 Voice 网页服务的 `VOICE_X_OWNER=1`。Gateway 仍核验 operator、owner、已有会话和 agent，继续应用原生工具策略、会话权限、审批与凭据保护。其他客户端继续使用原路径。

## 隔离验证

以 workboard-sweep-io-0101-v1 为基线，用 lab/candidate/voice-x-admission.baseline.plan.json 和对应的 fixed.plan.json 在隔离运行器执行。使用临时配置、空状态、独立端口和临时目录，启用凭据代理。基线在 exec 入口复现内部错误。候选 c79104a4-abe5-4500-9a68-9c76baeebd82 在相同设置下完成前台写入、后台执行、原进程轮询和文件回读。后台进程运行时凭据代理仍认可它的身份，退出时不触发后台模型轮次。缺少能力声明、管理员权限或已绑定会话时，均未放行该执行。该验收只覆盖真实 Gateway 的执行链路。电话和共享环境需另验。

## 产物与回退

- 在独立检出目录运行 `node lab/build-voice-x-admission.mjs <DB91基线> <openclaw-versa源码>`。三个入口的基线哈希必须完全匹配。
- 用 `node --test lab/voice-x-admission.test.mjs` 核对待发布字节、候选计划和语法。把 lab/voice-x-admission.plan.json 复制到本地临时目录，在副本填写当时的 baseRelease。
- 按 lab/README.md 取得集成租约并走受控发布。VLab 验收失败时对本次发布执行 rollback。生产使用 promote-to-v 的备份和 undo 记录，恢复后按原流程重新捕获和对齐。切换运行版本需要 Gateway 空闲重启。
- Voice 可单独关闭网页服务的 X 开关并恢复先前的电话版本。该步骤无需重启 Gateway。
