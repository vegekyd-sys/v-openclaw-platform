# 多 Agent 的 Codex 目录标记回收

对应 [openclaw-versa #20](https://github.com/vegekyd-sys/openclaw-versa/pull/20)，源码提交 `1d16f383dfaba359863dca504f9ca0e3c627d02a`。基线为 `phone-worker-db91-1229-v1`。只替换 Codex 插件 `dist/index.js` 末尾的后台服务。

显式多 Agent 的后台任务没有会话所有者。原实现请求默认 Agent，SDK 抛出 `AGENT_SELECTION_REQUIRED`，跳过了当批目录标记。新实现用已配置的 Agent 枚举本地目录，stdio 复用已有的全名册发现，保留原目录数量上限。目录标识、路径、线程身份、来源、年龄和写锁内原值校验保持不变。无法证明归属的标记保留。普通聊天、绑定退役、进程预留和 5 万行额度均不变。

## 复验

从平台仓根目录用 Node 24.1.0 运行下列命令，参数指向上述源码提交的工作树。

```sh
node lab/patch-codex-retention-roster.mjs "$VERSA"
node --test lab/patch-codex-retention-roster.test.mjs lab/patch-codex-capacity.test.mjs
```

源码侧 Node 22.23.1 跑过 state-retention、managed-thread-store、session-binding 三套测试，共 64 项。用两个独立 Candidate 的真实 Gateway 做对照，均未改共享实例。使用独立 HOME、配置、临时目录和测试库，关闭渠道、cron、浏览器及心跳。三名 Agent 显式归属，未设置默认 Agent。向第二个 Agent 的独立目录写入 16 条可验证的合成记录，并混入 1 条外部来源、1 条线程不符和 19,000 条受保护的填充记录。每批最多处理 8 个标记，待完整批次结束后按键检查保留对象。

| 版本 | Candidate | 目录标记变化 |
| --- | --- | --- |
| 已发布基线 | `candidate-e127e4a0-d11c-4b73-a831-662f226109df` | 19,018 → 19,018，首批 errors=1 |
| 本补丁 | `candidate-d007705d-a1f6-498f-8a4e-efa692b293b1` | 19,018 → 19,002，身份不符和外部来源都保留 |

## 发布和回退边界

本变更尚未集成。经授权后按共享 VLab 租约和同产物流程验收，核对插件两份副本。若共享基线已变化，先比对前像并重新验证。生产捕获时为 `codex/dist/index.js` 登记 `versa:1d16f383dfaba359863dca504f9ca0e3c627d02a`。回退使用该次安装的原文件备份，校验前像 `980fa9b82a617f6a0b92342264d78206836283f17656b00a1e322a5464f935a4`。标记可从本地会话元数据核验，禁止整库覆盖。所有对象都受保护或持续写入超出安全回收速度时仍可能触顶。
