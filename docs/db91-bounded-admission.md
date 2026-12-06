# DB91：makaron 59 GB 不再拖慢重启（2026-12-04）

起因：2026-12-03 23:50 上线时 Gateway 非正常退出，下次启动 8 个 agent 库全量检查后才放行，
V 停摆 106 分钟（`~/.claude/.../memory/restart-memory-snapshot-pulls-gateway.md`）。
本文给出链路、可选方案、VLab 前后对比和需要 Tianyi 拍板的取舍。改动在
`lab/release-files/db91-bounded-admission/`，源码 `versa/port-db91-bounded-admission-20261204` @ `c12b3126ba4`。
未合入 dev、未上 V。

## 1. 现在的链路（V 当前字节，PR #655 之后）

| 环节 | 何时触发 | 读什么 | 线程 | V 上 makaron 的代价 |
|---|---|---|---|---|
| preflight（`db91-integrity-bootstrap.mjs`） | 每次 Gateway 启动、放行前，对没被 carry 的库 | 先顺序预读整个文件（`OPENCLAW_DB91_READ_AHEAD_ENABLE=1`），再 `PRAGMA integrity_check` + `PRAGMA foreign_key_check` | 子进程（nice 10），**阻塞放行** | 非正常退出后 8 库 1,386 s（12-04 01:11） |
| carry（`db91-restart-carry.mjs`） | 同上，在 preflight 之前 | 只读身份（inode、birth time、schema hash/cookie…），不读数据 | 启动阶段 | 78 ms；前提是上次写了 `clean-exit.json` |
| admission（`admission.json`） | preflight 后写一次 | — | — | 收据丢失时补回（PR #655） |
| 后台 verifier（`openclaw-database-verify-a3Yme38Y.js`） | **每次启动后 5 min**，之后每 24 h | state 库 + 全部 agent 库，串行：预读 + integrity + FK | 子进程 | 近 10 次重启，每次 52–66 min |
| native-full-open（gate 的 `verifyCurrentAgentDatabase`） | 打开库时没有可复用收据（撤销、过期、文件被替换），或 gate 关掉 | integrity + FK | **打开它的线程** | 11-26 50 min；9 月 57 次、10 月 5 次、11 月 1 次、12 月 0 次 |
| terminal 复核（`confirmOpenClawAgentDatabaseIntegrity`） | 只在 verifier 报 terminal 失败之后 | 再整库检查一遍 | 主线程 | 只在真损坏时出现，本次未改 |

- 检查内容：`sqlite-integrity-BBPyeEpy.js` 的 `assertSqliteIntegrity`，即完整 `integrity_check`
  （含索引↔表交叉校验、UNIQUE；FTS 影子表按普通表检查）加 `foreign_key_check`。全程不用 quick_check，
  SQLite 页缓存用 node:sqlite 默认的 2 MiB。
- `OPENCLAW_DB91_INTEGRITY_ENABLE=0` 只是跳过 preflight，打开库时仍会在主线程上做全量检查，而且不写收据。
  它不是省时间的开关，以后不要用。
- V 上 `.db91-integrity` 里 makaron 的 284 条收据（12-04 只读统计）：verifier-child 204 条，native-full-open 63 条，
  carried 17 条。另外，每次非正常退出都会全检两遍：12-04 01:11 那次，preflight 用了 23 min，
  01:41–02:20 后台 verifier 又对刚检查完的库跑了 39 min。

## 2. 上游有没有现成机制

有。OpenClaw main 的 `docs/reference/database-schemas/integrity-and-recovery.md`，以及 #188459、#189247：

- 干净关闭时写 seal，跨重启复用，**也不再做启动后的扫描**（"It also avoids a post-ready verification scan"）。
  seal 有效期 7 天，没有每日定时器。
- 没有 seal（崩溃）时：放行前只做 SQLite 原生 WAL 恢复、schema/owner 检查和有界的页头检查（page-count/freelist）。
  integrity 和 FK 的全检放到后台低优先级子进程。证实损坏后立即撤销放行并隔离。
  上游原话：本策略接受在有界放行和后台发现损坏之间的时间窗。
- 普通打开路径没有证明时，也只做有界检查，从不在打开线程上同步全检。

上游的 seal 和 lease 是大重构，不能直接搬到 9.1。本 PR 把上游的**策略**移植到 DB91 生命周期上。

SQLite 本身能用的手段（本次在 VLab 实测过）：

- `quick_check`：冷缓存下和 `integrity_check` 一样慢，都受 IO 限制；只在热缓存时快 2.8 倍。
- `integrity_check(表名)`：按表检查。
- `cache_size`：调大没有收益。
- SQLite 没有增量或可恢复的检查游标。

## 3. 方案对比（按 V 的规模换算）

VLab 实测（第 4 节）：makaron 副本 6.58 GiB，冷缓存全检 188 s，读盘 6.6 GiB。
V 是 55.3 GiB（59.4 GB），每天增长约 0.75 GB。

| | A. 有界崩溃放行 + 不重复检查新鲜库 + 大库不预读（**推荐，已实现**） | B. 全部换成 quick_check | C. 只限速（cgroup io.weight / 低优先级） |
|---|---|---|---|
| 干净重启后的磁盘读 | makaron 等 agent 库 **0**；只剩 state 库约 1.5 GB | 不变（约 60–70 GB），冷缓存用时几乎不变 | 不变，持续时间更长 |
| 每天的全检 | 每个库每 22 h 一次（约 55 min）；因为不再预读，读盘少约 38% | 同 A 的频率需另做 | 不变 |
| 非正常退出后的停机 | 只有 <1 GiB 的库在放行前全检（V 上合计约 1 GB，估计 <1 min）；makaron、v-codex 只做 ms 级有界检查；欠下的全检在启动 5 min 后在后台补 | 几乎不变（VLab 冷缓存 210 s vs 212 s） | 不变（23 min） |
| 12-03 事故重放 | 第一次重启约 2 min 就绪，v-self-restart 不会因 1200 s 超时回滚 | 仍 20+ min | 仍 20+ min |
| 安全保证削弱 | 见下 | 不再检查索引↔表一致性、UNIQUE，永久性削弱 | 无 |

A 的安全代价，逐条列出：

1. **进程崩溃后**（同一次开机，内核没重启），大库在放行前不做全检。崩溃时已存在的损坏，会晚 5 min + 一次全检（V 上约 40–55 min）才被发现，而不是在放行前。
   - 这段时间里，SQLite 读到坏页会照常报 `SQLITE_CORRUPT`。
   - 后台全检证实损坏后，照旧撤销收据并隔离（原有路径）。
   - 与上游的取舍相同。
2. **崩溃循环有兜底**：欠着全检时如果再次非正常退出，下一次启动做完整 preflight，即退回现在的行为。临时证明不能跨第二次崩溃沿用。
3. **以下情况全部保持现状**：主机重启或内核崩溃（boot id 变了）、上个生命周期撤销过、文件身份或 schema 变了、文件被截断（页头页数大于文件且 WAL 为空），以及 <1 GiB 的库。
4. **干净重启后不再立刻复查**：“每个库至少每 22 h 全检一次”的保证不变；去掉的只是重启后 5 min 那次与上次检查重复的扫描。
5. 有界检查只看页头、页数/空闲页和 schema b-tree，**看不到数据页里的静默损坏**（上游同样如此）。

### 治本方向：瘦身 makaron

V 上只读估算，计数走主键索引，平均行大小用小样本，没有全表扫描：

| 表 | 估算 |
|---|---|
| transcript_events | 494 万行 × 约 4.2 KB ≈ **19 GiB** |
| 转录 FTS（`session_transcript_fts_*`）+ trajectory_runtime_events | 合计约 10–15 GiB（上限估算） |
| session_nodes | 4–5 GiB（entry_json 3.9 GB，99% 是 skillsSnapshot/systemPromptReport） |
| memory_index_chunks | 5 万行 × 66 KB ≈ 3.1 GiB（向量以 JSON 文本存） |
| memory_embedding_cache | 5 万行 × 66 KB ≈ 3.1 GiB |

大头是**转录**，不是记忆。可选方向：

- 已结束、已归档会话的转录移到冷库（只读、写完封存后检查一次）。热库可降到约 15–20 GiB，全检降到约 15 min。
- 向量改成二进制存储（约减 75%）；embedding cache 本身可以重建。

两者都改 OpenClaw 核心存储，需要迁移，建议单独开任务。A 解决的是“每次重启都读一遍”，瘦身解决的是“每天那一遍有多大”。

## 4. VLab 证据

### 4.1 集成 A/B

- candidate `candidate-f0d2259e-f5a0-4517-8135-08454ae0a2e6`。
- 共享 VLab makaron 的一致性完整副本 7.07 GB。
- 私有 Gateway，启动方式同 V 的 unit（`--experimental-async-context-frame --max-old-space-size=12288` + V 的 DB91 环境变量）。
- 同一份副本，两套字节轮流装入 dist：baseline = V 当前字节，fixed = 本 PR。
- “冷”= 启动前用 `POSIX_FADV_DONTNEED` 只清掉该库的页缓存；“热”= 先整文件读一遍。

| 场景 | 版本 | 就绪 | 放行前检查 | 启动后 verifier（makaron） | verifier 读盘 | 首次 memory_search 主线程 integrity |
|---|---|---|---|---|---|---|
| 干净重启·热 | baseline | 31.0 s | carry 7 ms | 全检 75 s | 4.75 GiB | — |
| | fixed | 26.0 s | carry 6 ms | **推迟（新鲜）** | **0** | — |
| 干净重启·冷 | baseline | 28.3 s | carry 17 ms | 全检 473 s | 13.96 GiB | — |
| | fixed | 27.3 s | carry 12 ms | **推迟**（state 库 0.5 s） | **0** | — |
| 崩溃重启·热 | baseline | 70.1 s | **全检 31.0 s** | 又全检 78 s | 3.80 GiB | 24.4 ms |
| | fixed | **25.3 s** | **有界 8 ms** | 补全检 90 s（欠的） | 4.44 GiB | 24.9 ms |
| 崩溃重启·冷 | baseline | 76.6 s | **全检 49.9 s** | 又全检 50 s | 3.30 GiB | 23.9 ms |
| | fixed | **23.8 s** | **有界 13 ms** | 补全检 243 s（欠的） | 13.91 GiB | 23.9 ms |

- fixed 的收据：干净重启后是 `carried-clean-restart`，日志 `database integrity verification deferred: its full check is still current`。
- 崩溃后：先是 `bounded-crash-admission`（provisional），后台全检完成后变回 `native-verifier-child`。
- 下一次崩溃又能有界放行，因为上一次欠的全检已经补完。
- 两版首次记忆检索都复用证明，没有出现主线程全检。

### 4.2 检查成本拆分

candidate `candidate-5fff1f25-4661-4813-b3aa-acf37f54ca8a`，6.58 GiB 副本，每项一个子进程（`systemd-run --scope`），冷缓存：

| 测量 | 用时 | 读盘 |
|---|---|---|
| integrity + FK，预读，页缓存受限到文件/1.6（V 的比例） | 176 s | 10.86 GiB |
| integrity + FK，不预读，受限 | 178 s | **6.78 GiB** |
| integrity + FK，预读，不受限（文件放得进缓存） | **109 s** | 8.08 GiB |
| integrity + FK，不预读，不受限 | 188 s | 6.63 GiB |
| integrity_check 单独 | 212 s | 6.60 GiB |
| foreign_key_check 单独 | 5 s | 0.53 GiB |
| quick_check（不受限 / 受限） | 210 / 216 s | 6.60 / 6.65 GiB |
| integrity + FK，SQLite 缓存 64 MiB（受限 / 不受限） | 230 / 213 s | 6.79 / 6.60 GiB |
| 热缓存：integrity + FK / quick_check | 47 / 17 s | 1.91 / 0.49 GiB |

结论：

- 文件放得进页缓存时，预读提速 1.7 倍；放不进时没有收益，反而多读约 60%。所以只在文件超过内存一半时跳过预读（V：59 GB > 30.5 GB）。
- quick_check 和更大的 SQLite 缓存在冷缓存下都没有收益。

### 4.3 单元测试

- 平台：`lab/db91-bounded-admission.test.mjs` 18/18 通过（`candidate-5ee6e573-404a-46cd-b09d-7c68de986cb9`）。
  其中 1 项用 V 当前字节复现了崩溃后的完整 preflight。
- versa：`agent-db-restart-carry` / `database-read-ahead` / `agent-db-lifecycle-proof` / `agent-db-integrity-gate` /
  `agent-db-integrity-bootstrap` / `openclaw-database-verify` 共 82 项，81 项通过。
  - 唯一失败是 `preserves live WAL ownership…`，本机 node 22.23 打印了 ExperimentalWarning，父提交上同样失败。
  - 7 个新用例在父提交上全部失败。
  - tsgo 无新增错误；oxlint 的 max-lines 是父提交已有的问题（729 → 733 行，新逻辑另放在 `agent-db-verification-due.ts`）。

## 5. 改动与开关

| 文件 | 改动 |
|---|---|
| `db91-restart-carry.mjs` | 同一次开机的非正常退出后，满足条件的 ≥1 GiB 的库做有界检查，发 provisional 证明；provisional 不跨第二次崩溃 |
| `db91-integrity-gate.mjs` | `PROVISIONAL_SOURCE`、`verificationDue()`（收据是 22 h 内的完整检查即不到期） |
| `db91-integrity-bootstrap.mjs` | 日志 `bounded crash admission: … admitted on bounded checks` |
| `openclaw-database-verify-a3Yme38Y.js` | agent 库按收据到期才查；下一次运行排在最早到期时，最长 24 h；state 库照旧 |
| `db91-read-ahead.mjs` | 文件大于内存 × 0.5 时跳过预读 |

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `OPENCLAW_DB91_CRASH_ADMISSION` | 开 | `=0` 恢复“非正常退出后全部完整 preflight” |
| `OPENCLAW_DB91_CRASH_ADMISSION_MIN_BYTES` | 1 GiB | 小于它的库照旧放行前全检 |
| `OPENCLAW_DB91_VERIFY_SKIP_FRESH` | 开 | `=0` 恢复“每次启动后 5 min 全检” |
| `OPENCLAW_DB91_VERIFY_DUE_MS` | 22 h | 收据多老算到期（上限是 carry 的 26 h） |
| `OPENCLAW_DB91_READ_AHEAD_MAX_MEMORY_FRACTION` | 0.5 | 预读的文件大小上限（占内存比例） |

## 6. 上线（等 Tianyi 批）

1. 合入 dev 后，用 `promote-to-v.mjs` 替换 5 个 dist 文件。before/after 哈希见 `files.json`。
2. 需要重启一次 Gateway，因为 bootstrap、carry、verifier 只在启动时加载。用 v-self-restart 干净停机，新字节会 carry 8/8。
3. 上线后核对两件事：
   - 5 min 后日志出现 `deferred: its full check is still current`，并且没有 makaron 的整库读；
   - 约 22 h 后出现一次每日全检。
4. 第一次非正常退出时，核对 `bounded crash admission: makaron, v-codex`、就绪时间，以及随后 `database integrity verification passed`。
5. 回滚：换回 before 字节并重启。也可以不换字节，只设 `OPENCLAW_DB91_CRASH_ADMISSION=0` / `OPENCLAW_DB91_VERIFY_SKIP_FRESH=0` 后重启。

## 7. 没做的（后续）

- 后台 verifier 的优先级：它没设 nice（只有 preflight 是 nice 10），也不限 IO；cgroup `io.weight` 需要 resource group 开 io 控制器。
- terminal 复核仍在主线程同步整库检查，只在真损坏时出现。
- makaron 瘦身（第 3 节治本方向）。
