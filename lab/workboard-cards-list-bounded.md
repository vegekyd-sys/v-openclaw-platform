# workboard-cards-list-bounded：workboard.cards.list 不再在主线程拼整块看板

状态：代码、测试、candidate 都已完成，未合入 dev，未上 V。
源码：openclaw-versa `versa/port-workboard-cards-list-bounded-20261206` @ `9c4920ab867`（修复在 `a939d786377`），基于 V 现在 runtime-api 字节对应的 `30fd8f17e5d`。
dist：只改 `runtime-api-1CCazqtv.js`。before 是 V 现在的 `5a7bec4f…`，after 是 `ec8d7bdc…`。生效需要重启 Gateway，不改配置。

## 现场：2026-12-06 17:59:39–18:00:28 CST，Gateway 主线程停了 49 s

取证全部只读，来源是文件日志 `/tmp/openclaw/openclaw-2026-12-06.log`、journald（agent-shell-cgroup）和 Codex rollout。

| 时间 | 事件 |
|---|---|
| 17:57:02 | makaron 的 /vds 夜班 worker 回合开始（Codex rollout `01a24ac9-…`），卡片「FCloud 定时发布投递｜2026-12-05｜WRD-ID-62-25」 |
| 17:58:46 | `nightshiftctl operations reserve c523a076-2ea7-4ea8-…` 返回 `card not found`。prompt 里的卡号是 `…-4ea6-…`，模型抄错了一位。之后它开始翻看板 |
| 17:59:47 | 一条 exec 里连续两次 `openclaw gateway call workboard.cards.list`：先只带 `cardIds`（正常，返回 `cards: []`），再带 `{"boardId":"nightshift","status":"running"}` |
| ≈17:59:50 | 第二次请求到达 Gateway（conn 55880ea0，id=2:…）。cards.list 不认 `status`，于是 `store.entries()` 同步读出整板 39,858 张卡和 11 张子表 |
| 17:59:58 | CLI 10 s 超时退出。Gateway 继续算 |
| 18:00:27.041 | `response serialization failed method=workboard.cards.list: RangeError: Invalid string length`；`res ✗ 37242ms` |
| 18:00:28 | `liveness heartbeat delayed: overdue=19173ms elapsed=49173ms`；`memory pressure critical rss=3.72 GiB heap=3.08 GiB`；钉钉 43 s 没确认 socket 后重连。18:00:58 heap 涨到 3.95 GiB |

### 为什么会超出字符串上限

V 的 `plugins/workboard/workboard.sqlite`：1.02 GB，2026-12-06 只读统计。

| | 行数 | 文本 |
|---|---:|---:|
| nightshift 卡片 | 39,858（已归档 5,930，cards.list 不过滤） | 3.09 亿字符，其中 notes 2.42 亿 |
| events | 590,098 | 73 MB |
| comments | 109,462 | 48 MB |
| labels / links / artifacts | 273,717 / 89,188 / 76,103 | 16 / 11 / 16 MB |
| notifications / proof / attempts / worker_logs | 44,218 / 39,164 / 41,903 / 41,093 | 21 / 16 / 13 / 13 MB |

再加上 JSON 字段名，整体超过了 V8 的字符串上限（约 5.37 亿字符）。11/24 的镜像（29,113 张卡）拼出来是 4.24 亿字符，当时还没超限。

### 不是第一次

journald 从 2026-11-22 起，耗时 ≥3 s 的 `workboard.cards.list` 共 57 次：

- 主线程合计被占 790 s，其中 41 次 ≥10 s；
- 5 次序列化失败（12/03 四次，12/06 一次）；
- 39 次来自一次性 CLI 客户端（`id=2:…`，即 agent 的 `openclaw gateway call`），18 次来自长连接。

Control UI 的看板页、widget 和 card-chip 都发 `workboard.cards.list {}`，在 V 上同样是整板读。夜班引擎只按 `cardIds` 分批读（每批 200 张），journald 自 11/20 起没有出现过 `scope:"board"` 的读取。

## 修复：workboard-cards-list-bounded-v1

- 新增 `status`、`agentId`、`includeArchived` 三个过滤条件。`status` 不在合法值里时直接报错。
- 不带 `cardIds` 时，先用 `listCardSortKeys`（只读四列）计数：
  - **≤500 张**：与原来返回的完全一致；
  - **>500 张**：直接报错，错误信息说明如何缩小范围，一张卡也不读。不悄悄截断，因为调用方会拿这份列表去重。
- 带 `limit`（≤500，默认 200）和 `cursor` 时，按 list() 的顺序分页，响应里带 `page {offset, limit, total, nextCursor}`。
- `cardIds` 每次最多 500 个。`limit`/`cursor` 不能和 `cardIds` 一起用。
- `OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED=0` 恢复旧的不设上限的读取，每次调用时读取该变量。

## 验证

- versa：`extensions/workboard` 30 个文件、390 个测试全部通过；新增 `gateway.cards-list-bounded.test.ts`，6 项。
- platform：`lab/workboard-cards-list-bounded.test.mjs` 7 项、`platform/platform.test.mjs` 17 项全部通过。
- VLab candidate `candidate-b52abbe2`：
  - 运行时核对两份文件都是 V 的字节（`runtime.isV` 为 true）；
  - 数据是 V 看板 11/24 的只读 `.dump`：29,113 张卡，44 万条事件；
  - A 用 V 的字节，B 用本补丁；每个子进程调用真实的 `registerWorkboardGatewayMethods` handler，然后像 ws 层一样做 `JSON.stringify`。

| 请求（A,B,A,B） | A：V 现字节 | B：本补丁 |
|---|---|---|
| 事故请求 `{boardId:nightshift,status:running}` | 9,965 / 10,120 ms，heap +2.2 GB，29,012 张卡，4.24 亿字符 | 25 / 25 ms，22 张（只有 running），27 万字符 |
| Control UI `{}` | 11,048 / 10,920 ms，heap +1.5 GB，4.25 亿字符 | 160 / 152 ms，报错并给出指引 |
| 夜班 200 个 cardIds 一批 | 145 / 141 ms | 144 / 150 ms |

- 两臂共同回答的 35 个请求，结果 hash 一致（`6d32202c…`）。这些请求包括全部 ≤500 张的看板、不存在的看板、200 个 id 的分批读、50 个 id、20 个单卡、不存在的卡和空 id 列表。
- B 臂与同进程里不设上限的读取对照，23 项检查 0 差异：每种 status 在含/不含已归档两种情况下的结果（超过 500 张的那几种改为报错）、agentId 过滤，以及按 500 张一页分 59 页读完 29,012 张卡（顺序与原来一致）。全部看板的第一页 200 张也一致。
- 已知代价：显式要一页 500 张时，主线程最长占 1.27 s（59 页里最慢的一页）。默认一页 200 张。

## 没有覆盖到的

- Control UI 在 V 上的看板页，会从「卡 11–37 s 后失败」变成「立刻报错」。要真正能用，Control UI 需要按看板和状态分页读取，这是后续工作。
- 夜班 worker 抄错卡号以后，`operations reserve` 只回一句 `card not found`。这属于 v-nightshift 仓库的后续改进：可以把本卡的 id 一并回显出来。
- 本次没有做共享 VLab 的集成验收，等合入后按流程做。
