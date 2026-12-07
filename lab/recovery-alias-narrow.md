# 重启恢复不再整库读会话（recovery-alias-narrow-v1）

状态：代码、离线测试和 VLab candidate 都已完成，没有合入 dev，也没有上 V；共享 VLab 未验证（见文末）。上线需要重启 Gateway，并且要先经过 Tianyi 批准。

源码：openclaw-versa `versa/port-recovery-alias-narrow-20261207` @ `546611196b9`（基于 `44ec2d67c78`，即 V 上 session-accessor 字节的来源 lifecycle-stall）。改了四个源文件，附测试 `main-session-recovery-alias-narrow.test.ts`。上游没有可以 cherry-pick 的修复：上游 main（2026-12-07 `855ccefbe38`）已经把恢复模块整个重写了，`src/agents/main-session-recovery/` 目录不存在，恢复改成按目标 key 读写（`src/config/sessions/session-restart-recovery.ts`），整库别名扫描这套设计已经没有了，无法回移到 9.1。9.1 线上唯一相关的上游提交是 #167643（`15010bba935`），它把 release_foreground 收窄到 claim 的 sessionId，本修复沿用了这个语义。

## 事故：V 2026-12-07 19:07、19:14 CST

- 连续两次重启后，Gateway 在重启恢复中 JS 堆耗尽（当时上限 12 GB），进入崩溃循环。
- 带局部变量的 inspector 栈：`commitMainSessionRecovery`（main-session-recovery-store）在别名扫描时不传 sessionKeys，于是 `applySqliteSessionEntryReplacementProjection` 在写入通道的 prepare 阶段同步地：
  1. `readSessionEntryStore(database)` 读出 makaron 全部 40,044 行；
  2. 对每一行再做一次 `readExactSessionEntryRow`（带 participants 投影）并 clone。
- 每行都带着保存下来的 skills 目录（41,566 份，约 5 GB 文本），一次扫描约 30 GB JS 堆、约 4 分钟占着 Gateway 线程。
- 会触发别名扫描的命令：admit_recovery、validate_recovery、validate_foreground、release_foreground、cancel/abandon_reservation，以及 inspect、claim 的 scanAliases 重试。也就是说，每个正在恢复的会话，每回合的 validate/release_foreground 都要整库读一次。
- `markRestartAbortedMainSessions`（关机时，以及 server start 的 markMainSessionsAbortedForRestart）调用 markRecoveryStore 时不带 statuses，也是整库读。

## 修法（三个文件，开关 `OPENCLAW_V_RECOVERY_ALIAS_NARROW=0` 一次全部退回整库读）

1. **session-accessor**：`applySessionEntryReplacements` 新增 `aliasCandidates()` 选项，只对「整库选择」（不带 sessionKeys、不带 statuses）生效。
   - 在写入通道内读取候选键：给定的键，加上 `current_session_id` 是给定 id 之一的所有行（走索引 `idx_agent_session_nodes_current_session_id`，每 500 个 id 一批）。
   - 候选键喂给**同一个** `readSessionEntryStore` 调用：解析器、session_key 顺序、canonical-key 检查都不变。之后的一切（缺行报错、不设 key 集合权威、CAS 行、提交）都还是整库路径的代码。
   - 等价性：可读行的 `entry.sessionId` 一定等于 `current_session_id`（`parseSqliteSessionEntryRecord` 拒绝不一致的行）。所以凡是只按 key 或 `entry.sessionId` 选行的调用方，看到的候选行和顺序都与整库读相同。
2. **main-session-recovery-store**：别名扫描传 `aliasCandidates` = 目标 key，加上命令里的 session id（reservation、recovery admission、exact owner claim、new owner claim、expectedSessionId）。update 回调只会选中目标 key，或 `entry.sessionId` 等于这些 id 之一的行。
   - 唯一不比对 sessionId 的谓词是 release_foreground 的 claim 查找（按 cycleId + claim token）。收窄后它只在 claim 的 sessionId 所在行里找，和上游 #167643 一样：一个既换了 key、又换了 session id 的 claim 行不再被找到，release 回落到目标 key。`mainRestartRecovery` 是私有字段，会话换 id（rotate）时会被清掉，所以这种行上本来就不会留着这个 claim。
3. **main-session-restart-recovery-marking**：`markRestartAbortedMainSessions` 传 `aliasCandidates` = 每个 active run 的 session key，加上本 scope 里每个活动 admission 的 identity（既当 key 也当 session id）。admissions 在写入通道内、与 plan 同步读取，中间不可能插入新的 admission。plan 只标记两种行：key 完全等于某个 active run 的行，或 key / entry.sessionId 被本 scope 的活动 admission 持有的行。
   - `markStartupOrphanedMainSessionsForRecovery` 本来就用 `statuses: ["running"]`（走 status 索引），不改。

## 离线测试

`lab/recovery-alias-narrow.test.mjs`（6 项，已登记到 platform/catalog.json）：
- 构建可复现（V 字节 → release 文件），字节漂移或已打过补丁时拒绝应用，三个文件都带标记且 `node --check` 通过，release 字节都映射到 versa commit；
- 候选键读取：给定 key + 同 session id 的所有行（含换过 key 的旧行），查询走 current_session_id 索引，每 500 个 id 一批；
- 只有整库选择会被收窄，开关为 0 时退回整库读；
- 每种别名扫描命令传出的候选 id 正确，按 key 的命令仍只传自己的 key；
- 重启标记的候选：active run 的 key + 本 scope 的 admission，其他 scope 的不算。

versa 测试 `main-session-recovery-alias-narrow.test.ts`（8 项）：
- 200 行、2000 行的库上，release_foreground 只读目标那一行（候选读 1 行，CAS 读同一行至多 2 次），与库大小无关；
- validate_foreground 在 claim 换了 key 时，收窄结果与开关为 0 的整库结果完全相同（都找到新 key）；开关为 0 时读超过 500 行；
- validate_recovery 遇到两个同 session id 的别名行时，选中的行与整库读相同，读的顺序也按 session_key；
- 重启标记：200 行、2000 行的库上只读 active run 那一行；只有 id 的 admission 标记它持有的两行，与整库读相同；开关为 0 时读全部行、标记相同。
- 修复前的基线上 7/8 失败（开关为 0 的那项本来就过）。

回归：`src/agents/main-session-recovery/` 全部 241 项中 236 项通过；另外 5 项在 120 s 超时，在未修改的基线（同一 commit 的干净 worktree）上同样超时，与本修复无关。`src/config/sessions/session-accessor*` 39 个文件 515 项全部通过。

## VLab candidate（V 规模）

脚本：`lab/candidate/recovery-alias-narrow-ab.mjs`，计划 `lab/candidate/recovery-alias-narrow-ab.plan.json`，基线 release-20261207-node-mcp-tonight（三个文件的字节与 V 相同，脚本开始时核对）。每个臂一个子进程，在进程内直接调用 dist 导出的真实恢复入口；子进程带 `--trace-gc` 取堆峰值（不抓 heap snapshot），父进程从 /proc 轮询 RSS 峰值；每一步记录耗时、5 ms 定时器测到的最长事件循环阻塞，以及读到的会话行数（凡是带 entry_json 列返回的行都算，按 SQL 分别统计）。

**夹具**（私有数据，不含任何 V 数据）：用 v-scale-session-fixture.mjs 从共享 VLab 的 makaron 库克隆，膨胀到 V 12/07 的规模。
- **v-scale**：40,044 行，entry JSON 共 4.27 GB，平均每行 109 KB，库文件 4.6 GB，构建耗时 131 s。另外加了 4 个重启时正在运行的主会话，同样大小：S1–S3 各有一个 active run；S4 只被一个只带 id 的 work admission 持有，模拟回合已准入、run 还没开始。
- **small**：同样的 40,048 行，去掉 skills 目录和 prompt report（平均每行 2 KB），用来让旧代码跑完，逐项比较结果。

**流程**：
1. mark（关机标记）；
2. S1：claim → validate_foreground → release_foreground；
3. S2：inspect → prepare_attempt → validate_recovery → admit_recovery；
4. S3，即 V 12/07 20:10–20:14 实际走过的故障链：prepare_attempt → 给已被取代的 run 做 admit_recovery，被拒（stale_reservation）→ abandon_reservation → 第二次 prepare_attempt → admit_recovery 成功恢复；
5. S4：用它已经不再使用的 key 做 inspect（先按 key 找不到，再由 scanAliases 重试按 session id 找到）→ prepare_attempt → 用旧 key 发 cancel_reservation（按 reservation 的 session id 找到）。

A、B 两臂的堆上限都是 4 GB（V 当时是 40 GB）。

**V 规模（v-scale）**：

| | A（V 现在的字节） | B（本修复） |
|---|---|---|
| 结果 | 第一步 mark 就耗尽 JS 堆：`Ineffective mark-compacts near heap limit`，SIGABRT，子进程起来约 85 s 后 | 18 步全部完成，结果都符合预期，包括故障链 |
| 堆峰值（--trace-gc） | 4,050 MB（触顶） | 156 MB |
| RSS 峰值 | 4,227 MB | 299 MB |
| mark | 没有完成 | 9.7 s 墙钟，最长阻塞 102 ms，读 16 个完整行 |
| 每次别名扫描 | 没有走到 | 4–17 ms，最长阻塞 ≤ 12 ms，读 2–4 个完整行 |

**等价性与耗时（small，40,048 行）**：

| 步骤 | A：耗时 / 最长阻塞 / 读行数 | B | B0（B 关闭开关） |
|---|---|---|---|
| mark | 11.4 s / 9.0 s / 80,104 | 2.4 s / 97 ms / 16 | 11.3 s / 8.9 s / 80,104 |
| validate_foreground | 8.5 s / 8.5 s / 80,096 | 2 ms / 0 / 2 | 8.4 s / 8.4 s / 80,096 |
| release_foreground | 8.6 s / 8.6 s / 80,098 | 4 ms / 0 / 4 | 8.7 s / 8.7 s / 80,098 |
| validate_recovery | 8.9 s / 8.9 s / 80,098 | 4 ms / 0 / 4 | 8.9 s / 8.9 s / 80,098 |
| admit_recovery | 8.9 s / 8.8 s / 80,098 | 4 ms / 0 / 4 | 8.2 s / 8.2 s / 80,098 |
| cancel_reservation | 8.4 s / 8.4 s / 80,098 | 3 ms / 0 / 4 | 8.4 s / 8.4 s / 80,098 |
| inspect_moved（scanAliases 重试） | 8.6 s / 8.6 s / 80,096 | 2 ms / 0 / 2 | 8.7 s / 8.7 s / 80,096 |
| S3 admit 被拒（stale_reservation） | 8.4 s / 8.4 s / 80,096 | 1 ms / 0 / 2 | 8.4 s / 8.4 s / 80,096 |
| S3 abandon_reservation | 8.7 s / 8.6 s / 80,098 | 3 ms / 0 / 4 | 8.4 s / 8.4 s / 80,098 |
| S3 重试后 admit_recovery | 8.4 s / 8.4 s / 80,098 | 4 ms / 0 / 4 | 8.7 s / 8.7 s / 80,098 |
| S4 用旧 key 发 cancel_reservation | 8.5 s / 8.5 s / 80,098 | 3 ms / 1 ms / 4 | 8.6 s / 8.6 s / 80,098 |
| 堆峰值 / RSS 峰值 | 1,753 / 1,902 MB | 179 / 292 MB | 1,740 / 1,889 MB |

- A、B、B0 三臂的 18 步结果逐项相同：mark 标记 4、跳过 0；每一步都命中预期的 key；S3 的过期 admission 被拒（stale_reservation）后 abandon，重试成功恢复（admitted_recovery）；S4 判为 required，用旧 key 发的 cancel 落在新 key 上。
- 四个会话最终的行完全相同（uuid 和时间戳做了归一化）。
- 其余 40,044 行的 entry_json 摘要在三臂中都与运行前相同，没有误改别的行。
- 旧代码每次别名扫描读两遍全表：一遍 `select * … order by session_key`，一遍逐行 `select * … where session_key = ?`。B 只读候选行：每行一次候选读，加一到两次 CAS 精确读。
- mark 在三臂都有一次 40,048 行的**元数据**读：canonical-key 扫描，SQL 里已去掉 skills 目录，每个数据库句柄一次。这次读与本修复无关，B 的 mark 墙钟 2.4–9.7 s 主要花在这里，但它分批进行，最长阻塞约 100 ms。

回执：
- `candidate-ff2a8ab7-8382-40cc-87b3-894f766fbf3a`：**PASS**，0 条失败，含故障链，上表即这次的数据。v-scale：A 在 mark 时 OOM，堆峰值 4,047 MB；B 堆峰值 158 MB、RSS 305 MB。small 的 B 有两步（release_foreground 208 ms、admit_recovery 146 ms）阻塞在 140–200 ms，读的仍只有 4 行，是 GC 停顿。
- 之前两次：`candidate-ab6d286a`（不含故障链；只有两条检查失败，是 mark 读 16 行超过了最初设的「≤ 8」上限，其实 4 个会话 × 每会话 4 行，是常数）和 `candidate-40ac24bc`（修正上限后 PASS）。

## 会话维护为什么没把行数压住，以及清理方案（只出方案，未在 V 上执行）

V 只读核对（2026-12-07 21:1x CST，ionice + 只读打开，只走索引，没有复制库）：

| | 行数 |
|---|---|
| makaron 全部 | 40,091 |
| 已归档 | 28,754（其中子 agent 28,631） |
| 已归档，按归档月份 | 2026-09：108，10：15，11：24,125，12：4,506 |
| 已归档超过 14 天 | 18,317 |
| 子 agent 会话（含未归档） | 36,819 |
| cron 会话 | 505 |
| status=running | 9 |
| updated_at 早于 14 天 | 21,433 |

V 的配置：`session.maintenance = { mode: "warn", pruneAfter: "14d", maxEntries: 6000, resetArchiveRetention: "14d", maxDiskBytes: "48gb" }`。

原因有两层：
1. **`mode: "warn"` 只报告不删除。** Gateway 的自动维护在 warn 模式下只计算会删什么、打日志，不改库。
2. **即使改成 enforce，已归档的行也永远不会被自动删掉。** `shouldPreserveMaintenanceEntry` 对 `archivedAt` 或 `pinnedAt` 不为空的行直接返回 true，stale 修剪（pruneAfter）和数量上限（maxEntries）都跳过它们。另外受保护的还有 modelSelectionLocked、最近活动的行和 preserve keys。所以 enforce 最多能删掉未归档的 11,337 行里过期、超限的部分，已归档的 28,754 行留着，总数仍远超 6000。`resetArchiveRetention` 管的是 reset 后转录归档文件的保留期，不删会话行。

还有一个风险：`openclaw sessions cleanup`（包括 `--dry-run`）的 `previewStoreCleanup` 先 `listSessionEntriesCore` 读出**全部行的完整 entry**（带 skills 目录），再 `structuredClone` 一份。在 V 现在的数据上，这和这次事故是同一个量级的内存（几十 GB）。`--enforce` 不带 `--store` 时走 Gateway，等于让 Gateway 自己去做这件事。所以在行数降下来之前，**不能在 V 上直接跑 sessions cleanup，dry-run 也不行**。

清理方案（按顺序，每一步都要先在 VLab 用 V 规模夹具量过）：
1. 先上本修复。修好之前，任何会触发恢复别名扫描的重启都有 OOM 风险，清理本身也不能指望重启。
2. **删已归档的子 agent 会话**：官方删除路径是 Gateway RPC `sessions.delete`（Control UI 删除会话也走它）。按 key 删除，在写入通道内只动这一行和它的转录（#751 之后不再整表读 FTS）。
   - 对象：`archived_at` 早于 14 天的已归档行（现在 18,317 行，几乎全是子 agent 会话）。key 列表用只读查询从 archived_at 索引取，不读 entry。
   - 节奏：低峰期分批（例如每批 100 个、批间停顿），每批后看 liveness 和写锁日志。VLab 上单次删除约 3 s（12/06 lifecycle-neon 验收），1.8 万行串行约 15 小时写入通道占用，要在 V 规模夹具上实测后再定批量和速度。
   - 删前确认：已归档会话的转录是否需要保留（`deleteTranscript`），由 Tianyi 决定。
3. 行数降到几千以后，再在 VLab 上对 V 规模副本跑 `openclaw sessions cleanup --agent makaron --dry-run --json` 量内存，确认安全后在 V 上跑 dry-run，看 prune-stale / cap-overflow 的清单。
4. 最后再决定是否把 `session.maintenance.mode` 改为 `enforce`（让未归档的过期会话自动修剪），或者保持 warn、定期手动 cleanup。改 mode 是配置变更，按 V 的配置热重载规则执行。

根本上行这么大，是因为每一行都保存了一份 skills 目录（约 120 KB/行）。这是另一个问题，不在本修复范围内。

## 上线与回退

- 上线：三个 dist 文件经 promote-to-v 装入，需要重启 Gateway。本修复只改恢复路径的读取范围，不改恢复状态机，可以和今晚已 accept 的 release 合在同一次重启里。
- 回退：设 `OPENCLAW_V_RECOVERY_ALIAS_NARROW=0` 并重启，恢复整库读；或用 promote-to-v 回滚到原字节。

## 共享 VLab

未验证。共享 VLab 当前由 lease `node-mcp-760` 持有，处于今晚已 accept 的 release 状态，按要求不抢 lease、不 rollback、不 align。共享 Gateway 上的集成验证，要等那个 release 上了 V 并 align 之后再做，或者把本修复并进同一个 release 一起 stage。
