# sessions.list 只读用得上的行、合并排队请求、调用方走了就停（sessions-list-listable-v1）

状态：代码、离线测试和 VLab candidate 都已完成，没有合入 dev，也没有上 V。上线需要重启 Gateway，并且要先经过 Tianyi 批准。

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

CANDIDATE_RESULTS

## 上线

- 需要 promote 五个 dist 文件，并重启 Gateway。message-handler 是 npm 2026.9.1 原始字节，source-map 里还没有条目，capture PR 要一并映射。
- 回退：设置 `OPENCLAW_V_SESSIONS_LIST_LISTABLE=0` 后重启；或者回滚 release。
- 上线后核对：
  - journald 里 sessions.list 的耗时分布，以及有没有 `sessions.list abandoned`；
  - sessions_list 工具不再出现 10 s 超时；
  - liveness 指标。
