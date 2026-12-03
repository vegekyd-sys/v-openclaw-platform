# 插件发起的子 agent 记录不再永久保留（夜班卡片、会议桥）

状态：代码和 candidate 测试已完成，未合入 dev，未上 V。源码在 `vegekyd-sys/openclaw-versa` 的
`versa/port-plugin-run-retention-20261129` 分支，提交 `59c363e4a1a`，基于 #702 的 `9dc9d2c5592`。

Tianyi 2026-11-29 拍板：「夜班卡片和会议桥记录其实没有很强的保留下来的诉求，特别是不应该因为这些影响运行速度。」

## 为什么一直在涨

插件通过 `api.runtime.subagent.run` 起的 run，都由 `registerPluginSubagentRunFromGateway` 登记。它把参数写死成
`cleanup: "keep"`、`spawnMode: "run"`，而且不设 `archiveAtMs`。sweeper 遇到「keep + run + 没有 archiveAtMs」
的行会直接 `continue`，所以这些行永远不会被删。上游 main 的写法完全一样。

后果：
- 每次 Gateway 启动、每个新 worker 跑第一轮，都要把它们全部恢复进内存。
- 2026-11-28，V 的 `subagent_runs` 有 3.37 万行，其中 33,478 行是已结束的插件 run。
- 重启时间随之线性增长，见 `lab/subagent-activate-settled.md`。

这些行结束之后，没有人再读：
- Workboard 只调用 `subagent.run`。
- 会议桥只在 run 进行期间调用 `waitForRun`。
- 关联的 7,829 条 `task_runs` 全部已结束，并且都有自己的 `cleanup_after`。

## 改法（core，一个 dist 文件）

sweeper 在原来跳过 keep run 的分支里新增一条规则。同时满足以下条件的行，只从注册表删掉 run 记录，并持久化为删除：
- `label` 为 `plugin:*`；
- execution 已结束；
- `cleanupCompletedAt` 早于 `OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS`（默认 24；设为 0 表示关闭）；
- 没有任何待处理的事项：requester wake、kill intent/reconciliation、restart recovery、interrupted-recovery 所有权、pending 或 in_progress 的投递。

子会话、转录、附件都不碰：不调 `sessions.delete`，不调 context-engine 的 swept，不删附件。每次 sweep 最多删 500 行，
存量会分几轮清完，不会在一次写里全部删掉。

`spawnMode=session` 的行原本就有 5 分钟 TTL（`SESSION_RUN_TTL_MS`）。这次是把同一种「只忘记记录」的处理，
推广到插件 keep run，保留窗口 24 h。

文件 `subagent-registry-C24yr_PF.js`：
- 由 `lab/patch-plugin-run-retention.mjs` 在 #702 的发布字节上生成。
- before `4b2d1abc…`，after `0f684d51…`。
- 只删掉原来那一行 `continue`，其余全是新增。

## 一次性清理（`scripts/v-prune-settled-plugin-runs.py`）

sweeper 每轮只删 500 行。存量约 3.3 万行，再加上 Codex 绑定，用这个脚本在停机窗口里一次清掉。

选择规则：
- run 的条件和上面 sweeper 的规则一致，另外用 `--labels` 限定范围，默认只选 `plugin:workboard` 和
  `plugin:v-meeting-bridge`（Tianyi 点名的这两类）。
- Codex `app-server-thread-bindings` 只删同时满足以下两条的：child 是独立的子会话（`agent:*:subagent:*`），并且
  该子会话的所有 run 都被选中（key 为 `session-key:<agent>:base64url(sha256(sessionKey))`）。会议桥 run 的 child 是
  用户自己的飞书聊天会话，它的绑定就是这个活跃聊天的 Codex 线程，所以保留；会议桥那 2,405 行只删 run 记录。

安全措施：
- Gateway unit 处于 active 时拒绝执行，用 root 跑也拒绝。
- 先导出被删行的全部列（jsonl.gz、sha256、manifest），回读核对后，在同一个事务里删除，删完再核对总数。
- `--restore DIR` 可以原样插回。

V 上只读干跑（2026-11-29 11:44 CST）：

| | 总数 | 选中 | 大小 |
|---|---|---|---|
| subagent_runs | 33,769 | 33,264（workboard 30,859，meeting-bridge 2,405） | 382 MB |
| Codex app-server-thread-bindings | 15,208 | 13,907（12:07 再次干跑；只保留子会话的绑定） | 427 MB |

不在范围内、保留不动的：`plugin:v-desktop-handoff` 47 行、非插件 run、子会话本身
（makaron `session_nodes` 约 3.2 万行、3.4 GB；删除它们等于删转录，需要另行拍板）。

## Codex 绑定的长期保留

一次性清理之后，绑定新增约每天 170 条，大约 80 天会涨回去。长期方案：core 在 plugin run 过了保留期、
删掉记录的同时，通知 Codex 插件回收这个子会话的绑定（新增一个 session lifecycle reason）。需要改 Codex 插件，
另提 PR。

## 测试

- versa：`subagent-registry-sweeper-plugin-retention.test.ts` 4 项。去掉改动后有 2 项失败。
  registry 目录 673 项、`subagent-registry.test.ts` 152 项全部通过。
- 平台：`lab/plugin-run-retention.test.mjs` 3 项，覆盖三点：
  - 能从 #702 字节复现构建；
  - 改动范围只有那一处分支，且分支里不删会话；
  - 规则真值表正确。
- 一次性脚本：在合成库上跑过干跑、apply、restore，选中和保留的行都符合预期，包括「重试卡片仍有 pending run，
  绑定保留」这一情况。
- VLab candidate（`lab/candidate/restart-time-retention.plan.json`，`RETENTION_CHECK=1`，candidate-28561140，运行时已带 #702）：
  - 每 60 s 删除 500 行，480 s 内从 30,113 行降到 25,613 行；
  - 停机后再启动一次，行数仍为 25,613，没有被写回；
  - 没有新增 ≥3 s 的停顿，唯一一次 3.2 s 是原有的 placement 清理。
  - 结果见 `lab/restart-time-results-20261129b.json`。

## 删除后谁会受影响（2026-11-29 只读调查：core、Workboard、飞书、夜班、会议桥、看板）

没有任何读取点会因此报错。

- 夜班引擎：`getRunOutcome` 走 `tasks.list`，读的是 task_runs；`getSession` 走 `sessions.get`，读转录。重试复用固定的卡片会话 key，并分配新的 runId，不查旧 run。
- Workboard 生命周期 sweep：没有 run 行时，用会话 entry 自己的 status。V 上被选中的 30,863 个子会话 entry 全都有 status，所以卡片执行状态不会被改成 idle。
- token 看板（`apps/v-token-dashboard/people.py`）按 `run_id LIKE 'workboard:%'` 做归属。删掉后有兜底：task_runs、审计事件，以及 `workboard-nightshift-<cardId>` 前缀。只有卡片 id 含非 `[A-Za-z0-9_-]` 字符时才会丢掉归属。
- usage/cost、task registry 维护、飞书后台卡片、sessions.delete：都不依赖这些行。
- 行为有变化的边缘情况：
  - 以后往旧卡片会话发消息，会按普通会话处理，不再「复活」成 subagent run 并通知主会话。
  - 卡片会话发起的审批，不再沿 controller 推给主会话。
  - 孙级迟到的 announce 会注入卡片会话，原来是被丢弃。
  - Control UI 侧栏里，旧卡片会话可能显示到顶层。
- 删掉 Codex 绑定后回到旧子会话：读不到绑定 → reclaim 放行 → 新开 Codex 线程，用 OpenClaw 转录重建上下文，不报错（读代码确认，未实测）。
