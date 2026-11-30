# 启动时 state 库不再整库复制，完整性检查只做一次

状态：代码和 VLab candidate 测试已完成，未合入 dev，未上 V。

源码在 `vegekyd-sys/openclaw-versa` 的 `versa/port-state-ownership-live-read-20261130` 分支，基于 #707 的 `438dc285b59`：

- `db6ac25e74e`：ownership 检查直接读线上库。
- `2d337e75514`：完整性检查同一进程只做一次。

两处改动都在 `openclaw-state-db-Bh3Bq87y.js` 这一个 dist 文件里。

## 问题（V 2026-11-29 11:44 重启的 boot profile）

启动到 `loading configuration` 之前，主线程有两段约 11 s 的空闲，分别在 +1.3 s 和 +32.4 s。另外，完整性检查（`runSqliteCheck`）累计忙了 18.2 s。

1. **两次整库复制。** 两次空闲都是 `assertOpenClawStateWriteAllowedAtPath` 在等子进程。
   - 两个调用方：一个是 `runDoctorConfigPreflight`，另一个是 `prepareGatewayServerBootstrap` 的 trace 阶段 `state.ownership`。
   - 子进程用 SQLite online backup 把整个 state 库复制到临时目录，父进程只读其中一行 `config_machine_state`，然后删掉副本。
   - V 的 `openclaw.sqlite` 有 1.5 GB。11-30 清理之后，其中 74% 是空闲页，但 backup 会照样复制所有页。
   - 下一步 `withOpenClawStateStartupCheckpointConnection` 在 coordinator 下打开线上库时，会把同一行再查一遍。
2. **同一个库检查了六遍。** state 库的完整 `PRAGMA integrity_check` 在几秒内跑了六次，都在同一进程、同一个文件上：
   - Doctor preflight 和 startup migration lease 各读两次 checkpoint，lease 写一次，共五次连接打开；
   - 运行时 handle 的 `isOpenClawStateSchemaFastPathEligible` 再查一次。

## 改法

### 1. `state-ownership-live-read-v1`

满足以下两个条件时，检查改走 `runWithOpenClawStateWriteAccess`：

- 调用方允许 sidecar 恢复（Gateway 启动的两个调用方都允许）；
- 库处于正常的线上状态：没有 `-journal`；同时要么没有 `-wal`，要么 `-wal` 和 `-shm` 都在。

`OPENCLAW_SUPERVISOR_MODE=external` 原本就走这条路径。它会拿 coordinator，在线上库读 ownership，被外部接管的库照样拒绝。

以下情况保留私有副本：

- 有 rollback journal；
- 有 WAL 但缺 SHM。

这两种是崩溃残留，打开时会先做恢复（写入），之后才读得到 ownership。

upstream #190918（`e68dfaf78a5`）的策略相同：私有副本只用于 hot rollback journal，正常启动读线上 SQLite。

开关：`OPENCLAW_V_STATE_OWNERSHIP_LIVE_READ=0` 恢复原来的复制。

### 2. `state-integrity-once-v1`

startup checkpoint 连接和 fast path 两处，改为调用 `assertStateDatabaseIntegrityOncePerProcess`：

- 检查通过后记下 path → `dev:ino:birthtime`，同一进程里同一个文件不再重复检查；
- 文件被替换（inode 或 birth time 变了）会重新检查；
- 检查失败不记录。

第一次打开仍然做完整检查。Doctor、schema 迁移、native bootstrap 这三处仍然每次都检查，不走缓存。upstream 的 `assertStateDatabaseIntegrityOnce` 是同样的做法。

开关：`OPENCLAW_V_STATE_INTEGRITY_ONCE=0` 恢复每次打开都检查。

## 测试

**versa：**

- `openclaw-state-ownership-live-read.test.ts` 6 项。去掉改动后，3 项失败。
- `openclaw-state-db-integrity-once.test.ts` 4 项。
- 回归：src/state + sqlite-readonly-location 共 739 项，doctor-config-preflight 104 项，update-cli 769 项。和 base `438dc285b59` 逐项对比，失败项都是 base 原有的，没有新增。
  - 唯一一项只在 head 上出现的失败（`openclaw-database-preflight`「explicit preflight path with sidecars」），单独整文件跑，head 和 base 各两遍都是 26/26 通过，属于满载时的偶发。

**平台：** `lab/state-startup-admission.test.mjs` 4 项，覆盖：

- 两个发布文件能从 V 的字节按顺序复现；
- 改动范围：live-read 只改了一个条件，integrity-once 只替换了两个调用点，Doctor 和迁移的调用点不变；
- live family 判定的真值表；
- 完整性证明的缓存、替换后失效、失败不记录、开关关闭后每次都检查。

**VLab candidate**（`lab/candidate/restart-time-ownership-{base,fixed,both}.plan.json`，结果在 `lab/restart-time-results-20261130.json`）：

数据和 11-30 清理后的 V 同形态：

- 33,900 个会话，条目 3.1 GB；
- 469 条 subagent run；
- 33,985 个 placement；
- state 库文件 1,268 MB，其中 307,601 / 324,648 页空闲（`STATE_PAD_MB=1200`）。

| | config | listening | ready | ready 后 90 s 最长 ping |
|---|---|---|---|---|
| 修复前 candidate-e4be507d | 21.8 s | 41.4 s | 66.3 s | 963 ms |
| 只读线上库 candidate-2a1c2bb2 | 10.9 s | 21.7 s | 47.7 s | 712 ms |
| 两项都上 candidate-fa160a63 | 7.7 s | 18.5 s | 42.8 s | 565 ms |

- 启动到 listening：41.4 s → 18.5 s，减少 22.9 s。
- 主线程忙碌时间：21.4 s → 18.1 s。空等的两段复制没有了，忙碌时间少的这 3.2 s 是去掉的五次完整性检查。
- 在 V 上，完整性检查的单次耗时取决于实际数据页（约 380 MB，比 candidate 多），省下的时间应不少于 3 s。

## 还剩什么（同一份 profile 和 candidate）

1. **session 条目膨胀（最大头）。**
   - V 上 `session_nodes` 有 32,514 行，其中 29,632 行是 subagent，平均每行约 100 KB。V 只读抽样显示，其中 `skillsSnapshot` 约 67 KB、`systemPromptReport` 约 35 KB，真正的身份数据只有 1–2 KB。
   - 启动时每一次全表读都在读这 3.3 GB：
     - `listLegacyWorktreeSessionEntries`，5.1 s；
     - placement 证据里的 canonical 校验 `scanCanonicalSqliteSessionEntries`，6.4 s；
     - 每个 worker 的 `sessionKeysMs`，约 5.5 s。
   - 给已结束的夜班子会话去掉这两个字段，可以让这几处一起缩短。9.1 原生代码在 prompt blob 失效时，本身就会丢弃 `skillsSnapshot`。
   - 这是改 V 上的数据，需要 Tianyi 拍板，另提 PR。
2. **夜班重连全量快照（v-nightshift 仓库）。**
   - `nightshift.gateway.reconnected` 会触发 `needsFullSnapshot`，按「未归档项目的全部卡片」每 200 张一批调 `workboard.cards.list`。
   - V 上大约 3 万张卡，大部分已经完成。Gateway 端每张卡都要查 plugin-state（`childRows` 自身耗时 11 s）。
   - 按 v-nightshift 的 `docs/change-flow.md` 另行处理。
