# workboard-sweep-worker-timeout：快照 worker 失败后不再回到主线程读整库

状态：代码、测试、candidate 已完成，未合入 dev，未上 V。
源码：openclaw-versa `versa/port-workboard-sweep-worker-timeout-20261203` @ `6dd5959fbc2`，基于 V 现行字节对应的 `2a8b2869974`。

## 现场：2026-12-03 14:39:33–14:40:54 CST，Gateway 冻结约 80 s

文件日志 `/tmp/openclaw/openclaw-2026-12-03.log`、journald、sar 均为只读取证。

| 时间 | 事件 |
|---|---|
| 14:37:06–14:37:45 | 一个 `sessions_search` 工具调用（经 ws，每次新建连接）：2 次 `sessions.list`（2.4 s、1.6 s，走 visibility 提升列）+ 139 次 `sessions.search`（每次约 80 ms）。全部正常返回 |
| ≤14:37:38 | Workboard 每 10 分钟一次的全量巡检（`sessions.list lifecycleOnly`，进程内调用，没有 ws 日志）启动 lifecycle 快照 worker |
| 14:30–14:40 | sar：16 核空闲只剩 7.1 %，iowait 17.4 %，nice 48.9 %；vda 读 53.6 MB/s，aqu-sz 4.2；kswapd 回收 4,672 页/s，页缓存在 10 分钟里上涨 7 GB |
| 14:39:33.46 → 14:39:59.37 | `workboard.cards.dispatchWithOptions` 用时 25,911 ms；这段时间日志完全空白（钉钉心跳也停了），末尾是一笔 4,399 ms 的同步 workboard 事务（`claimIfOwnerAvailable`） |
| 14:39:59.701 | `sessions.list lifecycle snapshot worker failed; reading on the main thread: lifecycle snapshot worker timed out after 120000 ms` |
| 14:40:54.191 | `liveness heartbeat delayed: overdue=76004ms`；`host timing gap ... frozen ~76019ms`；随后钉钉重连、飞书 health-monitor 重启 |

### 三段各自的证据

1. **触发**：是 Workboard 全量巡检，不是 `sessions_search`。
   - 日志原文是 `lifecycle snapshot worker`，只有 `lifecycleRows` 且不带 activeMinutes 的列表才会走这条路径，也就是 Workboard 的 `readSessions`。
   - `sessions_search` 的可见性列表在 V 上已经走提升列（`sessions-visibility-columns-v1`），不读 entry_json，也不起 worker。它的两次 `sessions.list` 在 14:37:08 和 14:37:10 就已经正常返回了。
   - 按定时器顺序推算，worker 不晚于 14:37:38 启动。
     - 120 s 超时回调排在 14:39:38 到期的 liveness 心跳之前执行。
     - Node 的定时器按到期时刻先后执行，所以超时的到期时刻不晚于 14:39:38，也就是 worker 在 14:37:38 之前就已经起了。
2. **超时**：worker 在 120 s 内没读完，是因为机器跑满了，加上要读的数据太多。
   - V 上 makaron 有 36,690 行，entry_json 共 3.9 GB，其中 27,106 行（74 %）已归档。巡检的选择会把已归档行丢掉，但读取阶段照样把每一行的 JSON 读出来再解析。
   - 那 10 分钟里 CPU 和磁盘都打满，页缓存在被回收。
   - 12-02、12-03 两天的日志里只出现过这一次超时。平时 worker 能在 120 s 内读完。
3. **回退**：超时后在主线程上把同一份数据重读一遍。
   - 从 14:39:59.70 读到 14:40:54.19，主线程卡了 54.5 s。
   - liveness 报的 76 s 是从 14:39:38 心跳本该触发的时刻算起的，所以包含了 dispatch 那段卡顿的后 21 s。

### 没有证实的部分：dispatch 那 26 s

`workboard.cards.dispatchWithOptions` 今天一共 1,348 次：p50 510 ms，p99 993 ms，只有 14:39:33 这一次到了 25.9 s。

- worker 运行期间（14:37:3x–14:39:33），其他 RPC 最慢也就 1–2 s。
- 这 26 s 里，有 4.4 s 是 workboard.sqlite（956 MB、37,450 张卡）上的同步事务，剩下约 21 s 不在任何慢事务日志里，也没有 Agent DB 写入准入等待的告警。
- 我的推测是：机器跑满，加上 worker 的 GB 级冷读把页缓存挤掉，导致 dispatch 的同步读落到了冷页上。
- 但没有 profile，这一点**没有证实**，本 PR 也没有改 dispatch。

## 改法

改了三个 core dist 文件。补丁脚本是 `lab/patch-workboard-sweep-worker-timeout.mjs`，构建脚本是 `lab/build-workboard-sweep-worker-timeout.mjs`，before 字节就是 V 当前的线上字节。

1. **失败不再回到主线程读**（`sessions-read`、`combined-store-gateway`）
   - 只要 lifecycle 快照 worker 失败（超时、崩溃、读取出错），就记一条 `...; not reading on the main thread: ...`，然后让这次列表请求失败。
   - Workboard 收到失败后记 `workboard lifecycle sync failed`。由于 `lastFullSweepAt` 没有推进，一分钟后会再做一次全量巡检。
   - 普通 `sessions.list` 的快照 worker（`readListSnapshotInWorker`，#714）同样改成失败即报错，不再返回 undefined、转到主线程读。
   - `loadCombinedSessionStoreForGatewayCore` 拿到为别的 durable targets 读出的快照时，直接报错，不再在主线程把整库重读一遍。
   - 两个开关保持原义：`OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0`、`OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0` 仍然是有意在主线程读。
2. **超时 120 s → 300 s**：和普通列表一样。worker 等多久都不占主线程。
3. **全量巡检只读能被选中的行**（`v-session-entries-matching` 新增 `match.unarchived`）
   - 只在不带 `archived` 的全量生命周期列表上生效，worker 路径和主线程路径都用。
   - 候选 key 分三部分，全部来自索引：
     - 部分索引 `idx_agent_session_nodes_archived_at(archived_at, session_key) WHERE archived_at IS NOT NULL` 给出已归档的 key；
     - 主键自动索引给出全部 key，两者相减就是未归档的 key；
     - 再加上 `entry_valid = 0` 的行（部分索引 `idx_agent_session_nodes_entry_valid_pending`）。
   - V 上的 `EXPLAIN QUERY PLAN` 三条查询都是 COVERING INDEX，一行表数据都不读。之后按 key 读取行的方式和 #487 增量巡检完全一样。
   - 开关：`OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED=0` 恢复读全部行。

### 为什么只读未归档行是等价的

- **列和 JSON 一致。** 已校验行（`entry_valid = 1`）的 `archived_at` 等于 `finiteSqliteNumber(entry.archivedAt)`，由 `bindSessionNode` 在写 entry_json 的同一条语句里写入。只要对 entry_json、current_session_id 或 updated_at 做 raw 写，触发器就会把 `entry_valid` 清成 0。所以被跳过的行一定满足：已校验，并且 `entry.archivedAt` 有值。
- **选择会丢掉这些行。** 不带 `archived` 时，`filterSessionEntries` 会丢掉 `archivedAt !== undefined` 的行。被丢掉的行不参与排序、计数和 `hasMore`。生命周期行只读本行的字段。
- **子 agent 索引不受影响。** 选中行数 ≤64 时会用单行子 agent 索引，它把子会话当作根，但只影响这些根自己的 display run，本行的结果不变；超出预算时会退回整表索引，结果相同。V 上全量巡检每次选中的行远超 64，走的是持久化 run 索引。
- **已归档行不再参与规范 key 校验。** 和 #487 的增量巡检一样，整库规范性由 `assertCanonicalSqliteSessionKeysCurrent` 单独保证。
- **只有带 `archived` 的生命周期列表才读全部行**，而 Workboard 不带。

## 测试

- **versa**：`6dd5959fbc2`
  - 新增和修改的测试：entry-lookup 中的 unarchived；lifecycle-snapshot 中的失败即报错、真实超时、只读未归档且结果相同；list-snapshot 中的失败即报错；lifecycle-rows 中的 match。新增的 4 项在旧代码上会失败。
  - `sessions-read*`、`combined-store*`、`session-accessor.sqlite-entry*` 共 66 项通过；list-snapshot 单独跑 4/4 通过（多文件一起跑时会出现 tsx worker `spawn EBADF`，这是原有的环境问题）。
  - 有 6 个测试文件原先靠"worker 起不来（EBADF）就回退到主线程"才能通过。这次它们显式关掉了 worker，测的仍是列表本身的语义。
  - tsgo 的 2 个错误都在未改动的文件里，oxlint 无问题。
- **平台**：`node --test lab/workboard-sweep-worker-timeout.test.mjs` 8/8 通过，内容包括：
  - release 文件能从 V 字节逐字节复现，补丁遇到漂移或重复打会拒绝；
  - 隔离执行补丁后的函数（快照的 match、列表 worker 失败即报错）；
  - 在带 V 同款部分索引和触发器的表上，证明候选 key 等于"未归档行加未校验行"，而且三条查询都只走覆盖索引。

## VLab candidate（V 规模）

- receipt：`candidate-69b21a8a-d3c4-4cc6-92b4-096b87b8cec4`
- 基线：`neon-delete-stall-20261203b`，与 V 现行字节相同
- 脚本：`lab/candidate/workboard-sweep-worker-timeout-ab.mjs`
- 数字：只有计数和耗时，见 `workboard-sweep-worker-timeout-results-20261203.json`

**数据**：私有夹具，不含 V 的任何数据。

- makaron 36,690 行，entry JSON 共 3.4 GB（每行约 95 KB），库文件 3.8 GB。
- 27,820 行已归档（76 %；V 为 74 %），另有 aborted、killed、failed、pinned、running 行，以及 2 行未校验行（1 行已归档、1 行未归档）。
- subagent_runs 22,033 条。
- 16 个会话带 needle 转写（一半已归档），已由 OpenClaw 自己的 reconcile 建好索引。
- 每个臂各用一份副本、各起一个子进程，进程内直接调用真实的 `sessions.list` handler（参数与 Workboard 全量巡检一致），并用真实的 `sessions_search` 工具搜索。
- 用 5 ms 定时器量事件循环的最长间隔。cold 指先用 `dd oflag=nocache` 把本臂库文件逐出页缓存。

**四个臂**：

- **A**：V 现行字节。
- **B**：本 PR 的 release 文件。
- **At / Bt**：分别在 A、B 的基础上把 lifecycle worker 的超时改成 1 ms，强制走超时路径。

**全量巡检**（毫秒；耗时 / 主线程最长阻塞）：

| | 冷 | 热 #1 | 热 #2 | 超时回退 |
|---|---|---|---|---|
| A（V 字节） | 257,790 / **137,767** | 129,467 / **9,459** | 129,747 / **9,748** | 三次都是 worker 跑满 120 s 后在主线程读 |
| B（本 PR） | 32,284 / **666** | 5,417 / **476** | 5,411 / **515** | 无 |
| At（V 字节，超时强制 1 ms） | 159,325 / **159,304** | 2,051 / 2,052 | 2,172 / 2,173 | 每次都在主线程读 |
| Bt（本 PR，超时强制 1 ms） | 23 / **22**，请求报错 | 6 / 6，报错 | 3 / 7，报错 | 主线程读取 0 次 |

- **A 完整复现了 V 上的事故链。**
  - 这个规模下，V 字节的 worker 冷、热都在 120 s 内读不完全部 36,690 行，于是超时，然后在主线程把全部行重读一遍。
  - 冷态主线程阻塞 137.8 s。
  - 热态只有 9.5 s，因为主线程上的 list 投影缓存还在。V 上有其他进程持续写库，这个缓存几乎总是失效的，所以 V 上的情况更接近冷态。
- **B 的 worker 只读 8,870 行未归档行加未校验行**，冷态 32 s、热态 5.4 s 就能读完，离 300 s 超时很远。主线程最长阻塞在 0.48–0.67 s。
- **主线程上的同一份读**（关闭 worker，只在 B 臂里对照）：
  - 读全部行，也就是 V 的语义：93,908 ms；
  - 只读未归档行：3,435 ms。
  - 所以即使有人设了 `OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0`，这次的改动也能把阻塞降低约 27 倍。
- **Bt**：worker 超时后请求直接报错，主线程没有读任何行，最长阻塞 22 ms，warn 内容是 `not reading on the main thread`。
- **增量巡检**（activeMinutes 2）两臂都在 70–80 ms，结果相同。

**等价性**：

- 下面三份全量巡检的 payload（去掉 ts 后）sha256 完全相同，都是 `2f46e6d7…`：
  - A 的结果；
  - B 走 worker、只读未归档行的结果；
  - B 在主线程读全部行（V 语义）和只在主线程读未归档行的结果。
- 共 8,870 行，hasMore 为 false。状态分布：done 8,561、failed 105、killed+aborted 87、无状态 101、timeout 5、killed 7、running 3、failed+aborted 1。
- 增量巡检的 payload 两臂相同。
- B 没有任何 warn。

**正向功能：`sessions_search`**

- A 和 B 都返回 16/16 个 needle 会话，其中包括已归档的会话。
- 命中列表的 sha256 相同，都是 `4019bc7e…`。
- 每一条命中都确实来自带 needle 的会话。

**顺带观察到的问题（本 PR 没有改）**：在这个规模下，进程内调用一次 `sessions_search`，A、B 两臂主线程最长分别阻塞 19.1 s 和 10.9 s，是同一条既有路径（#608 遗留）。V 上 14:37 那次搜索是 worker 经 ws 调用的，不在 Gateway 进程内。

**和以往数字的差异**：这次 VLab 在主线程整表读 3.4 GB（热）用了 94 s，11/30 测的是 2.9 GB 约 7 s。

- 差异的原因没有查明。可能的因素是页缓存竞争：15 GB 内存里同时放着夹具和本臂副本，共 7.6 GB。
- 这个差异对上面的结论没有影响：A、B 是在同一台机器、同一份数据、相近时间测的，对比成立。

## 上 V

- 替换 3 个 core dist 文件，需要重启 Gateway。
- 上线后核对：
  - 不再出现 `reading on the main thread`；
  - 全量巡检照常推进卡片状态；
  - 如果出现 `not reading on the main thread`，紧接着应有 `workboard lifecycle sync failed`，并在下一分钟重试。
- 回滚：换回 before 字节；或者设 `OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED=0` 恢复读全部行（重启生效）。worker 失败即报错这一条没有开关，回滚只能换字节。
