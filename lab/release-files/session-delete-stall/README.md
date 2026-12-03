# session-delete-stall（2026-12-03）

cron-reaper 删除一个过期的 cron 运行会话，会把 V 的 Gateway 主线程卡住 33–48 秒。本目录是修复用的两个 dist 块。

## 现象（V，2026-12-03 CST）

| 时间 | 操作 | `agent.write` 持锁 | 调用点 |
|---|---|---|---|
| 08:36:13 | cron-reaper 删 1 个过期运行会话（归档 272 KB） | 33.4 s | `runSqliteSessionDeletionTransaction`（带 harness 准备）← `commitProjectedLifecycleMutation` |
| 12:04:40 | 同上（归档 83 KB） | 48.6 s，主线程停 ~51 s，钉钉重连 | 同上 |
| 02:50 / 03:03 | 生命周期写，没有被删条目 | 8–9 s | `runSqliteSessionDeletionTransaction` 直接分支 ← `commitProjectedLifecycleMutation` |

PR #611 的引用索引已经在 V 上生效。当天第二次删除反而最慢，所以“只有重启后第一次删除要冷建索引”这个假设不成立。

## 根因

`session_nodes` 里的列顺序是 `session_key, current_session_id, entry_json, entry_valid, updated_at, …`。V 的 makaron 库有 36k 行，`entry_json` 共 3.9 GB，平均每行 107 KB。

读排在 `entry_json` 之后的任何列，都要把这一行的溢出页链走完。对整张表来说，就相当于把这一列再读一遍。页面还热的时候只要几十毫秒。页面被挤出缓存，或者有别的连接在改写条目，就会变成 9–14 秒。V 的库有 58 GB，页缓存只有 32 GB，worker 又在持续改写，后一种情况是常态。

删除路径上有三处整表遍历会碰到这种列：

1. 引用索引的指纹扫描要读 `updated_at`。在删除事务里执行，每次删除 1–2 次。
2. `commitProjectedLifecycleMutation` 在事务里调用 `readSessionEntryCount`，要读 `entry_valid`。cron-reaper 根本不用这个计数。02:50/03:03 那两次持锁就只有这一次遍历。
3. 索引冷的时候，准备阶段要同步重载所有行的元数据（全表 `json_remove` 加解析），在一个事务循环轮次里做完。原来的 prewarm 排在它后面，帮不上。

V 上每次持锁的时长，大致等于事务里遍历的次数乘以 9–14 秒。

FTS 删除（`session_transcript_fts WHERE session_id = ?` 做全扫）在 V 上只读实测是 0.5–0.9 s，`readSessionEntryCount` 的 SQL 在热缓存下是 38 ms，都不是主因。

## 修法（`session-delete-stall-v1`）

- **指纹扫描不再走溢出链。** 表扫描只读 `rowid / session_key / current_session_id / octet_length(entry_json)`，`octet_length` 只读记录头。`updated_at` 改从覆盖索引 `idx_agent_session_nodes_updated_at` 取。库里没有这个索引时，退回原来的语句。
- **prewarm 前移。** `runPreparedSqliteSessionWrite` 在进入准备通道之前先 prewarm，每个事件循环轮次只处理一页。提交通道内、开事务之前再 prewarm 一次，中间没有其他 await，所以事务里只需要补读中间变过的行。prewarm 遇到连接上的事务时会等待，不再直接放弃。
- **cron-reaper 收窄。** 两处生命周期调用都传 `skipEntryCounts`。每次清扫最多删 8 个，从最旧的开始，剩下的留给下一轮（5 分钟后）。

源码在 openclaw-versa `versa/port-session-delete-stall-20261203`，基于 `ffd654e6b17`：

- `5928b4e1762` 指纹 + prewarm 等待
- `0be813eb96a` 删除前 prewarm
- `0e6c09a37c2` cron-reaper

每个提交都带测试，去掉对应修改后测试会失败。

## 不改的部分

- schema 不变，不加列、不加触发器。DB91 的身份哈希因此不变，重启不会触发全量检查。
- 上游 main 用新列 `has_optional_references` 收窄引用查询，属于 v21+ 的 schema 升级，不回移。而且这个列加在行尾，读它同样要走溢出链。

## 未覆盖（后续）

- 02:50 / 03:03:18 那两次 8–9 s 的持锁，不是 cron-reaper 发起的。它们是不删条目的生命周期写，比如会话轮换、heartbeat、isolated cron，调用方尚未确认。这类写在事务里仍然会执行 `readSessionEntryCount`。计数只有 sessions cleanup 的汇总在用，根治办法是改成调用方显式要求才计数：要改 `session-accessor-K0XuW6ln.js` 和 2–3 个使用计数的调用方。
- 03:03:10 那次 8.5 s 来自 `session-accessor-K0XuW6ln.js:2169`，是另一种写，这次没有查。
- 副本上的 `quick_check` 报告 V 的 FTS5 倒排索引 malformed。V 本身是否损坏需要另行确认。V 上的预检复用了旧的完整检查结果，所以 V 能正常启动。

## 复现与验证

- 夹具：`lab/candidate/session-delete-stall-fixture.mjs`。用 V 的数据，在一个只读事务里导出，直传 vlab91。包含全部 `session_nodes` 和 `session_windows`，FTS 内容照搬（索引在副本上重建，因为副本的 FTS 倒排索引过不了 `quick_check`），cron 运行窗口的转录，`schema_meta`，以及 `sqlite_stat1`。
- 追踪：`lab/candidate/session-delete-stall-trace.mjs`。起一个私有 Gateway，用 V 的 dist 和共享 VLab 的插件，codex harness 已注册。在进程内按 cron-reaper 的原参数删除，记录每条 SQL 的耗时、`BEGIN…COMMIT` 持锁、CPU profile 和事件循环最大停顿。场景有四种：首次、冷页缓存、并发改写、冷缓存加并发改写。
- 两个 plan：`…-trace.plan.json`（A，V 原字节）和 `…-trace-patched.plan.json`（B，本目录文件）。
- 离线检查：`lab/session-delete-stall.test.mjs`。

## 上线

需要重启一次 Gateway，用 `scripts/promote-to-v.mjs` 上线。上线后在 `/tmp/openclaw/openclaw-*.log` 里看两项：

- `slow SQLite transaction hold` 中，调用点为 `runSqliteSessionDeletionTransaction` 的记录应该消失，或者降到 1 s 以内；
- `cron-reaper: pruned` 前后不应再出现 `liveness heartbeat delayed`。
