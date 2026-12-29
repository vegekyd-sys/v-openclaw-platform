# sessions.list 只读用得上的行、合并排队请求、调用方走了就停（sessions-list-listable-v1）

状态：2026-12-07 经 Tianyi 批准，由 #762 合入 dev（merge commit `932eec8f`），随当晚的版本上 V。上线需要重启 Gateway。

源码在 openclaw-versa 的两个分支上：
- `versa/port-sessions-list-listable-20261207` @ `cb71b6ebf79`（基于 `6dd5959fbc2`，V 上 sessions-read、combined-store 和 matching 字节的来源）：涉及 matching、snapshot、sessions-read 和 ws dispatch 四处，附测试。
- `versa/port-sessions-list-page-timeout-20261207` @ `b6b6a3a8348`（基于 `3466c31b26c`，V 上 openclaw-tools 字节的来源）：sessions_list 工具的分页超时，附测试。

## 事故：V 2026-12-06 22:03:42–22:05:58 CST

- Gateway 日志：`sessions.list 72557ms conn=49f01915…`，之后又有 84.7 s、103.6 s、55.3 s 三次。liveness 超时 4.8 s，飞书入口报告事件循环停顿约 18 s。主线程在 22:04:34.7–22:04:49.6 之间没有任何日志，紧接着 22:04:54.8 发出了第一个响应。
- 调用方：4 次 `sessions_list` 工具调用（limit 分别为 3、6、15、15），来自 vlab-worker 的 agent 回合，包括群 oc_adda79fa… 和夜班子 agent。
  - 工具每页发出的参数是 `{limit:200, offset, archived:false, includeGlobal:true, includeUnknown:true, includeDerivedTitles:false, includeLastMessage:false}`，不带 agentId。
  - 这些调用走一次性 ws 客户端，默认超时 10 s。4 次都在 10 s 时报 `sessions_list failed: gateway timeout after 10000ms`，agent 随后重试。
- Gateway 侧的处理（#714 之后）：普通列表请求在一次性 snapshot worker 上读取**所有 agent 库的全部行、全部字段**。
  - makaron 库有 39,663 行，其中 28,754 行（72 %）已归档。不带 `archived` 的列表请求在筛选阶段会把这些归档行全部丢掉，但读取阶段照样把它们读一遍，entry JSON 约 5 GB。
  - 同一组目标库的读取一个接一个排队，每个请求各读一次。
  - 调用方 10 s 后已经离开，Gateway 却继续读，再在主线程做合并和逐行计算，结果发给一条已经关闭的连接。
- 系统指标（sar 22:00–22:10）：vda 读 88 MB/s，此前十分钟是 35 MB/s；kswapd 每秒扫描 2.28 万页。
- 未证实的部分：主线程那 15 s 空白很可能是快照返回后的 structured clone、GC，以及页缓存压力下其他同步读变慢。没有 profile，不能确定。12-01 以来 22 次慢 sessions.list 中，只有 1 次同时出现 liveness 延迟。所以「主线程全量读」只说对了一部分：读取本身已经在 worker 上，主线程的代价是收结果和逐行计算，再加上整机 IO 压力。

V 只读核对（ionice，没有复制库）：
- makaron 已归档 28,754 行：28,639 行没有任何血缘（spawned_by 和 parent_session_key 都为空），115 行有；24 h 内都没有更新；entry_valid=0 的行为 0。
- 其他 agent 库都很小：v-codex 63 行、dealclaw 26、xiaoai 41、short-v 2。

## 修法（五个文件，开关 `OPENCLAW_V_SESSIONS_LIST_LISTABLE=0` 一次全部退回）

1. **只读用得上的行**（v-session-entries-matching）
   - 新增 `match.listable`，等于 `match.unarchived`（archived_at 为空的行，加上尚未校验的行）再加上 spawned_by 或 parent_session_key 不为空的行。
   - 两个血缘条件都走覆盖索引 `idx_agent_session_nodes_spawned_by` / `_parent_session_key`，不读行本身。
   - 等价性论证：已校验行的 `parent_session_key = entry.parentSessionKey ?? entry.spawnedBy`，`spawned_by = entry.spawnedBy`，两者不一致的行会被 canonical key 检查拒绝。所以被跳过的行一定满足两点：
     - 已归档，不带 `archived` 的请求本来就会丢掉；
     - 没有血缘，不可能成为某个被选中行的 stored child（`buildStoreChildSessionCandidateIndex` 只看这两个字段）。
   - 已归档、但带血缘的子会话照样读取。父会话的 childSessions 能列出已归档的子会话，candidate 专门覆盖了这种情况。
2. **combined-store**：snapshot worker 收到 `listableOnly` 后按 `match.listable` 读取。
3. **sessions-read**
   - 不带 `archived`（或 `archived:false`）的普通请求按 listableOnly 读；`archived:true` 和 `"all"` 照旧读全部行，并使用单独的队列。
   - **合并排队**：一次读取进行期间到达的请求，全部加入同一个批次，等当前读取结束后一起读一次。每个请求拿到的仍然是在它到达之后才开始的读取，N 个并发或重试的请求最多读两次。
   - **调用方走了就停**：sessions.list 接收请求的 signal。
     - 一个批次开始前，如果所有等待者都已离开，就不读。
     - 读取完成后，如果所有调用方都已离开，就跳过主线程的合并和逐行计算。
     - 通过 `respondWithCachedSessionList` 共享同一份进行中结果的调用方合并计算，只有全部离开才停。
     - 停下时回 `UNAVAILABLE`，并写一行 warn 日志。
4. **message-handler**（ws dispatch）：sessions.list 和 `sessions.companion.ask` 一样，连接关闭时会 abort 请求的 signal。发往已关闭 socket 的响应本来就没人收；客户端重连后会发新请求。
5. **openclaw-tools**：sessions_list 工具的每一页等待 60 s，不再用一次性客户端默认的 10 s。读取慢时把结果交回 agent，避免工具失败后 agent 重试、再读一遍。

上限与分页：工具本来就按 limit 200 分页，Gateway 端按页返回。这次的修复不改响应形状，只缩小读取量（V 上约少 72 %），并给并发读取设上限（同一组目标库最多同时一个读取、一个排队批次）。

## 离线测试

`lab/sessions-list-listable.test.mjs`（11 项，已登记到 platform/catalog.json）：
- 构建可复现，字节漂移或已打过补丁时拒绝应用；
- listable 候选集的 SQL 与覆盖索引；
- 批次合并与放弃逻辑（抽出补丁后的函数，用桩运行）；
- 进行中请求共享时的放弃语义；
- handler、dispatch 条件和工具超时。

versa 测试：
- `sessions-read.list-listable.test.ts`：listable 读取的行集合；6 种请求开关开/关结果一致，覆盖已归档子会话出现在 childSessions 里的情况；调用方已离开时回 UNAVAILABLE，不读库。
- `sessions-read.list-listable-batch.test.ts`：同一轮的请求共享一次读取；读取进行中到达的请求共享下一次读取；全部离开的批次不读。
- `authenticated-request-dispatch.abort.test.ts`：sessions.list 在连接关闭时取消，开关关闭时不取消。
- `sessions-read.list-snapshot.test.ts`：原来「每个调用方一次新读取」的断言改为新语义。开关关闭时仍是每个调用方各读一次。
- `sessions-list-tool.test.ts`：分页超时为 60 s；开关关闭时不传 timeoutMs。

## VLab candidate（V 规模）

脚本：`lab/candidate/sessions-list-listable-ab.mjs`，基线 release-20261206-db91-bounded。每个臂各起一个子进程，在进程内直接调用真实的 sessions.list handler。

**夹具**（私有数据，不含任何 V 数据），按 2026-12-06 V 上 makaron 的形状构造：
- 39,663 行，entry JSON 共 3.7 GB，平均每行 96 KB；
- 已归档 29,574 行（75 %），其中带血缘的 175 行（V 上是 115 行）；克隆行从模板带来的 spawnedBy 已按 V 的分布清掉；
- 30 个最近更新的未归档父会话，各挂 4 个已归档的运行中子会话，每 3 个父会话再挂 1 个未归档子会话，这些子会话都没有 subagent run，属于 stored child；
- 2 行尚未校验；subagent_runs 22,033 行。

**计时**：receipt `candidate-07d21513-0703-4de7-8f95-6d73cc27a7a3`。阻塞指 5 ms 定时器测到的最长事件循环间隔。

| 操作 | A（V 字节） | B（补丁） |
|---|---|---|
| 工具单页，冷（先清页缓存） | 64.0 s，阻塞 9.4 s，heap +157 MB | 31.4 s，阻塞 8.9 s，heap +90 MB |
| 工具单页，热 | 11.6 s，阻塞 1.7 s | 5.2 s，阻塞 1.15 s |
| 4 个缓存无法合并的并发请求 | 46.4 s（11.8 / 23.3 / 34.8 / 46.4 s 依次返回），worker 4 个 | 6.0 s（4 个都在 5.8–6.0 s 返回），worker 1 个 |
| 1 个留下 + 3 个 50 ms 后离开 | 47.3 s，worker 4 个，4 个都拿到结果 | 5.2 s，worker 1 个，3 个回 UNAVAILABLE |
| 唯一调用方在读取中途离开 | 11.6 s，阻塞 1.6 s，heap +160 MB | 4.1 s，阻塞 0.1 s，heap +29 MB，回 UNAVAILABLE |

**等价性**：
- 13 种请求变体：工具页、limit 8、offset 200、全部未归档（limit 10000）、不带 archived、search、agentId、configuredAgentsOnly、archived true、archived "all"、spawnedBy 父会话、activeMinutes、带标题字段。
- B 开关开和开关关（整库读）在同一进程内紧接着比较，13 种全部逐字节一致。
- A 与 B 跨进程比较，去掉 `ts` 和各臂自己的状态目录后，11 种一致。另外两种不一致：「全部未归档」和 activeMinutes。这两种的行依赖列表时刻：activeMinutes 有时间窗；已结束子会话的 stored child 链接在结束 30 分钟后过期。两个臂相隔约 7 分钟运行。
  - A2 对照，receipt `candidate-c8629afb-5cf9-4e6e-b391-982ab62423ea`，结果 PASS：三个臂依次运行，A2 是 A 的字节在 B 之后再跑一遍。
    - 「全部未归档」：这一轮 A 和 B 一致。
    - activeMinutes：只有 `totalCount` 不同，依次是 A 4595、B 4593、A2 4591，跑得越晚越少。A 与 B 之间的差异全部包含在 A 与 A2 之间的差异里。
    - 所以跨进程的差异只来自运行时刻。
  - 同一轮的计时：
    - B：冷 36.2 s，热 6.7 s；4 个并发请求 8.2 s，读 1 次；调用方中途离开时主线程阻塞 0.17 s。
    - A2：冷 63.4 s，热 11.6 s；4 个并发请求 46.4 s，读 4 次。
    - 这两个臂都和 07d21513 一致。
    - 这一轮的 A 臂慢了很多（热 88 s，4 个并发请求 350 s），因为当时 VLab 上同时在跑别的 candidate，不作为基准。
- 有 30 行父会话的 childSessions 列出了已归档的子会话，A 和 B 完全一样。这说明 listable 读取的血缘行确实生效：只读未归档行会把这些子会话漏掉。

**结论与限制**：
- 读取量减少约 74 %，热读快一倍，并发请求从 N 次读取降到 1 次，调用方离开后不再读库也不再逐行计算。
- 冷读时第一次调用的主线程阻塞约 9 s，两个臂一样，说明它与读取量无关。推测是进程内第一次调用的一次性开销，比如加载 subagent run 索引，没有证实。V 上的 Gateway 是长驻进程，这部分不会每次都出现。
- 4 核 VLab 上的计时只能说明相对改善，不等于 V 上的绝对数字。

## 上线

- 需要 promote 五个 dist 文件，并重启 Gateway。五个新字节都已在本 PR 的 `release/source-map.json` 里映射：四个文件映射到 `versa:cb71b6ebf79`，openclaw-tools 映射到 `versa:b6b6a3a8348`。补丁的 before 字节在 2026-12-07 18:4x CST 与 V 线上 `db91-release-v2026.9.1-db91.6/core/dist` 逐个核对过，sha256 一致。
- 回退：设置 `OPENCLAW_V_SESSIONS_LIST_LISTABLE=0` 后重启；或者回滚 release。
- 上线后核对：
  - journald 里 sessions.list 的耗时分布，以及有没有 `sessions.list abandoned`；
  - sessions_list 工具不再出现 10 s 超时；
  - liveness 指标。
