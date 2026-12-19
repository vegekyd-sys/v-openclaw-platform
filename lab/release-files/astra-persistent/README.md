# Astra 6.3 Persistent 聊天指令候选

沿用 V 的文本指令授权和已有的 `astra` 别名。只有目标解析为 `openai/gpt-6.3-astra` 且运行时为 Codex 才接受新模式，无需更换 Codex 0.177.3 或改动全局模型配置。

| 发给 V 的消息 | 行为 |
| --- | --- |
| `/astrap` 或 `/persistent` | 当前会话选用 Astra 6.3 Persistent |
| `/persistent 帮我等到测试结束并总结` | 只在本轮使用 Astra 6.3 Persistent，保留原会话设置。`/astrap` 加任务也支持 |
| `/astra` 或 `/persistent off` | 当前会话选用 Astra 6.3 High |
| 普通插话 | 沿用已有的 steer，Codex 可在原生休眠中提前醒来 |
| `/stop` | 中断当前任务。要切回 High，任务结束后再发 `/astra` |

在新任务开始前切换模式。会话选择和单次任务都沿用原有权限、模型策略和锁定检查。Persistent 可能消耗更多订阅额度。它依赖在线 Gateway 与运行中的 Codex 回合，未加入跨重启恢复或定时任务。休眠和唤醒通过 Codex 进度事件进入聊天卡片，时间用北京时间。

## 测试方法

- 本地执行 `node --test tests/astra-persistent.test.mjs scripts/gpt63-astra-alias.test.mjs lab/model-switch-thinking.test.mjs tests/model-command-roles.test.mjs`。最后一项依赖 captured-store 中的历史 V2 文件。
- 在任务 worktree 运行 `node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner "$THREAD_ID" --plan "$PWD/lab/candidate/astra-persistent.plan.json"`。默认使用模拟飞书和本地 Responses 服务，真实 Gateway、Codex 客户端与原生 sleep。测试专用的模型服务和请求日志只注入一次性目录。
- 真实模型验收使用单独授权的临时登录，保留模拟飞书，禁用测试模型。严禁把授权内容放进 plan、日志或版本库。

## 已验证的范围

2026-12-19 隔离候选 `candidate-18895724-be04-4a20-8a45-0e7212c3cb65` 通过。基线 `cron-turn-20261218`，共享服务 PID、配置及版本未变。实际请求为 7 个 Astra 6.3 回合，两个推理字段都依次为 Persistent、High、Persistent、High、Persistent、Persistent、High。签名飞书私聊事件经真实 Gateway 分发，模拟飞书接收了指令回复、等待卡片、插话后同一回合的回复及中断后新任务的回复。没有向外部发送消息。

隔离回归 `candidate-b2e48e5a-52a4-4858-a56f-5dbf779a2e73` 使用模拟模型，确认三次原生休眠、`/stop` 对应的 `turn_aborted`，以及从 `/astra62` 单次调用 6.3 Persistent 后下一轮自动回到 6.2 High。两次验收的六份目标代码在追加测试探针前 SHA-256 完全相同。

尚未合入 dev，未部署到共享 VLab 或生产。共享集成和生产发布按仓库流程单独进行，正式发布前需同步 OpenClaw Versa 源码与测试，并按发布流程登记来源。打包时仅使用 patch.mjs 在副本上生成的六个目标文件，排除测试动态注入。回滚用对应发布的原始文件，已选择 Persistent 的会话先用 `/astra` 恢复 High。
