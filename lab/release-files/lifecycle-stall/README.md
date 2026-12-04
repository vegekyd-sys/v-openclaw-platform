# lifecycle-stall（2026-12-04）

session-delete-stall-v1（#744）上线后，生命周期写仍会把 V 的 Gateway 主线程卡住几十秒。本目录是修复用的五个 dist 块。

## 现象（V，2026-12-04 CST，release-20261203-night，#744 已生效）

| 时间 | 操作 | `agent.write` 持锁 | 说明 |
|---|---|---|---|
| 12:04:04 | cron-reaper 删 1 个过期运行会话 | 40.8 s，临界区 42.6 s，liveness 超时 34.4 s，飞书入站卡 44 s | 同一 trace 里 12:04:09 有 `cron-reaper: pruned 1`。上午两轮全库完整检查把页缓存冲冷了 |
| 11:17:48 | 飞书群里 `/new` | 1.0 s | 非删除的生命周期写，`runSqliteSessionDeletionTransaction` 直接分支 |
| 13:37:30 | 飞书私聊 `/new` | 3.6 s | 同上 |
| 12/03 11:03:18 | Control UI `sessions.create` | 7.9 s | 同上 |

12:04 那次日志里 12:03:16–12:04:04 没有任何输出，看起来像“不删条目的写”。但它和 `pruned 1` 在同一个 trace 里，是删除。

## 根因

事务里还剩两种整表读取：

1. **FTS 按 session_id 删除。** `deleteSessionTranscriptIndexInTransaction` 执行 `DELETE FROM session_transcript_fts WHERE session_id = ?`。`session_id` 是 UNINDEXED 列，所以这条语句要把整张 FTS 表读一遍。
   - 在 V 上对这条删除和相关的子表检查做了 `EXPLAIN QUERY PLAN`，只有它是 `SCAN ... VIRTUAL TABLE INDEX 0`，其余全部走索引。
   - V 的 FTS 有 515,811 行、784 MB 文本。热缓存下只读扫一遍 0.45 s。VLab 磁盘上，430 MB 的 FTS 冷扫要 3.5–7.5 s。
   - #744 的 fixture 没有暴露它：那个 fixture 只带了 cron 窗口的转录，Gateway 启动后转录孤儿清理把其余会话的 FTS 行全删了，这条删除只测出 1–5 ms。这次的 fixture 由 FTS5 重新建索引，并给其余会话各补一条占位转录。同一条扫描在 fixture 上热 445 ms（V 上 451 ms）、冷 10.3 s。
2. **生命周期写每次都给整个 store 计数。** `commitProjectedLifecycleMutation` 在事务里调用 `readSessionEntryCount`，要读排在 `entry_json` 后面的 `entry_valid`，等于把每一行的溢出链走一遍。`/new` 重置、会话创建、heartbeat、isolated cron 准备、内部会话效果都会计数，但只有 sessions cleanup 和 registry maintenance 会用到这个数。

## 修法（`lifecycle-stall-v1`）

- **FTS 行在写锁外找出来。** 删除计划物化之后（`beforeCommit`，不在写通道里），对这次所有要删的会话做一遍扫描：
  - 先读每个会话的 `session_transcript_index_state` 行；
  - 再按 rowid 顺序分页读 FTS 的 content 表（`session_transcript_fts_content`，`c1` 是 session_id），每个事件循环轮次 512 行，只取这两列，走只读快照。
- **事务里按 rowid 删除。** 事务里删掉扫到的那些 rowid，再补删扫描范围之上、新追加的行（同样从 content 表按 rowid 定位）。
  - 每次对某个会话写 FTS 都会改写它的 index state 行。如果这一行在扫描之后变了，就退回原来的按 session_id 删除。
- **计数改为显式要求。** 新增参数 `includeEntryCounts`。sessions cleanup（`cleanup-service`）和 registry maintenance（`sessions` 块）传这个参数，其余调用方都返回 0，不再读 store。`skipEntryCounts` 仍然接受，但已经不起作用。

源码在 openclaw-versa 的 `versa/port-lifecycle-stall-20261204` 分支，基于 `3f606c907f3`（#744 的源码）：

- `db6b8d02498`：计数改为显式要求；
- `155b2555af1`：FTS 按写锁外找到的 rowid 删除。新测试 `session-accessor.sqlite-deletion-fts.test.ts`，去掉修改后会失败；
- `44ec2d67c78`：预扫和补删改为读 FTS content 表（按 rowid 定位）。FTS5 虚表上的 `rowid > ?` 每次都从头走，测试断言事务里不再出现这种查询。

## 不改的部分

- schema 不变。上游的做法是 schema 22 的 `session_transcript_fts_rows(session_id, fts_rowid)` 映射表（`00caa84ce72`），V 还在 schema 19，不回移。
- 写锁外这遍扫描仍然要读完整张 FTS（冷缓存几秒到十几秒的 I/O），只是分散到很多轮里，不持锁，也不在单个轮次里卡主线程。

## 未覆盖（后续）

- 12/03 11:03:10 那次 8.5 s（`session-accessor-K0XuW6ln.js:2169`，`appendTranscriptEvent`）：
  - 是 Control UI `sessions.create` 写第一条 transcript 的事务。
  - 事务里唯一的整表读是 canonical key 校验（`scanCanonicalSqliteSessionEntries`）：对全部行的 entry_json 做 `json_valid` 和 `json_remove`，每个新的写连接要做一次。
  - V 的连接换代（LRU 驱逐）只记 debug 日志，没法确认那一刻连接是不是重开过。
  - 这次没有改。
- `session-history-eviction.admission.test.ts` 里的 “deletes a run session without transcript cleanup without scanning every entry” 在基线上单独跑也会失败：enforce 模式的后台维护 kick 落进了测量窗口。V 跑的是 warn 模式，不受影响。

## 复现与验证

- 夹具：`lab/candidate/lifecycle-stall-fixture.mjs`。用 V 的数据，在一个只读事务里导出，直传 vlab91，内容是：
  - 38,024 个 session_nodes、46,314 个 window；
  - 全部 516,077 行 FTS 内容，由 FTS5 重新建索引，`integrity-check` 通过；
  - cron 运行窗口的转录。其余拥有 FTS 行的会话各补一条占位转录（seq 取 index state 的 `indexed_seq`），否则 Gateway 启动时的孤儿清理会删掉它们的 FTS 行。
- 追踪：`lab/candidate/lifecycle-stall-trace.mjs`。场景有：
  - `reset`：`/new` 形状的 upsert；
  - 删除：首次、冷缓存、并发改写、冷缓存加并发改写。
- 两个 plan：`…-trace.plan.json`（A，V 现在的字节）和 `…-trace-patched.plan.json`（B，再叠加本目录的文件）。
- 离线检查：`lab/lifecycle-stall.test.mjs`。

## A/B（vlab91，2026-12-04）

- A：`candidate-d6b83ac3`，V 现在的字节；B：`candidate-4f220dfd`，加上本目录的文件。
- 同一个 fixture，两组都通过了结尾断言：删除后 node、window、转录、FTS 都清干净；被别的条目引用的 window 被正确保留并改挂。
- “冷”指先用 `posix_fadvise(DONTNEED)` 把库文件逐出页缓存。

| 场景 | A 持锁 / 主线程最长停顿 | B 持锁 / 主线程最长停顿 |
|---|---|---|
| reset（热） | 145 ms，其中事务内计数 193 ms / 280 ms | <50 ms / 17 ms |
| reset（冷） | 172 ms / 857 ms | <50 ms / 13 ms |
| 删除，首次 | 493 ms，其中 FTS 删除 458 ms / 540 ms | 828 ms / 837 ms |
| 删除，冷 | **15,974 ms**，其中 FTS 删除 15,931 ms / **16,041 ms** | <50 ms / 917 ms |
| 删除，并发改写 | 1,693 ms / 1,745 ms | 449 ms / 650 ms |
| 删除，冷加并发改写（window 被引用，不删 FTS） | 453 ms / 873 ms | 483 ms / 1,684 ms |

几点说明：

- A 组冷缓存那一行复现了 V 12:04 的形态：一条 FTS 删除占满整个事务。V 的 FTS 比 fixture 冷，磁盘还在承受负载，所以实测是 40.8 s。
- B 组的事务里不再有按 session_id 的 FTS 删除，也没有计数。删除的整体耗时变长了：页缓存热时 1.3–4 s，冷缓存或重启后第一次 23–37 s。这是写锁外那遍预扫的 I/O，分散在约 1,000 个事件循环轮次里，cron-reaper 是后台任务，不受影响。
- 预扫第一版直接对 FTS 虚表按 rowid 分页，单次删除要 208–243 s（`candidate-2a1643d1`）：FTS5 对 `rowid > ?` 不做定位，每页都从头走。改为读 content 表之后，`candidate-7a62b8c3` 是热 1.3 s / 冷 22.7 s，主线程最长停顿 53 / 90 ms。
- fixture 上的计数只要 0.2 s，因为 #744 的 prewarm 在进写通道前已经把叶子页读热了。V 上 `/new` 是 1.0–3.6 s，是因为负载和页缓存压力。两组的差别是：B 的事务里没有这次读。
- 两组都有 0.6–1.7 s 的停顿，出现在并发改写的场景里，和本补丁无关。

## 上线

需要重启一次 Gateway，用 `scripts/promote-to-v.mjs` 上线。上线后在 `/tmp/openclaw/openclaw-*.log` 里看三项：

- `slow SQLite transaction hold` 中，调用点为 `runSqliteSessionDeletionTransaction` 的记录应该消失，或者降到 1 s 以内；
- `/new` 前后不再出现 1 s 以上的持锁；
- `cron-reaper: pruned` 前后不应再出现 `liveness heartbeat delayed`。
