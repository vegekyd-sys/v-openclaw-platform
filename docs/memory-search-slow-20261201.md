# memory_search 变慢：现状、原因与提速（2026-12-01）

Tianyi 的反馈：以前 1–2 秒，现在感觉变慢了。本文全部数据来自 V 的被动记录（只读）和 VLab candidate；没有在 V 上压测或抓 profile。

## 1. 现状（V，2026-11-17 至 12-01）

数据源：每次 memory_search 的结果里自带 `details.debug.{searchMs, toolMs, searchWindow, degraded}`，存在 agent 库的转录中。用 `lab/memory-search-transcript-scan.py` 只读扫描了非夜班子会话（3,202 个，1.33 GB，限速 15 MB/s）：570 次调用，其中 492 次带计时。

按天（searchMs）：

| 日期 | 次数 | p50 | p90 | max | 降级 |
|---|---|---|---|---|---|
| 11-17 | 33 | 1.40 s | 2.34 s | 22.1 s | 1 |
| 11-18 | 43 | 1.43 | 3.95 | 9.0 | 1 |
| 11-19 | 30 | 1.85 | 3.36 | 9.5 | 1 |
| 11-20 | 20 | 1.66 | 3.50 | 12.6 | 1 |
| 11-21 | 6 | 1.88 | 16.6 | 16.6 | 1 |
| 11-22 | 73 | 1.05 | 1.77 | 11.2 | 1 |
| 11-23 | 39 | 1.68 | 6.23 | 21.0 | 2 |
| 11-24 | 23 | 2.41 | 5.48 | 18.0 | 1 |
| 11-25 | 21 | 1.69 | 2.75 | 15.2 | 1 |
| 11-26 | 52 | 1.74 | 5.84 | 12.2 | 2 |
| 11-27 | 52 | 1.78 | 8.61 | 12.5 | 4 |
| 11-28 | 13 | 1.79 | 15.3 | 15.7 | 2 |
| 11-29 | 64 | 1.13 | 1.51 | 13.1 | 1 |
| 11-30 | 22 | 1.76 | 2.93 | 18.0 | 1 |

- 中位数一直在 1.0–2.4 s，这两周里没有某一天突然变慢。问题在长尾：p90 每天 1.5–16.7 s，≥4 s 的有 54 次（11%）。
- 和 10/02 上线时相比（端到端 p50 1.07 s），现在单独一次搜索 p50 1.40 s，/vds 1.74 s。
- 语音 / CLI 走 `tools.invoke`（journald 里 `database-open:search` 和 `res ✓ tools.invoke` 对齐）：每天 p50 1.1–1.9 s。

按调用方式：

| 分组 | 次数 | p50 | p90 |
|---|---|---|---|
| searchWindow ≤ 5 | 205 | 1.19 s | 2.06 s |
| searchWindow 6–8 | 160 | 1.51 s | 3.64 s |
| searchWindow 9–12 | 83 | 2.09 s | 5.10 s |
| searchWindow > 12 | 24 | 2.47 s | 5.71 s |
| 单独一次 | 434 | 1.40 s | 3.09 s |
| 与另一次 memory_search 重叠 | 58 | 2.83 s | 7.00 s |
| /vds（vds-deepseek-flash） | 284 | 1.74 s | 4.72 s |
| gpt-6.2-sol | 124 | 1.10 s | 1.72 s |
| /vcc（claude-opus-5-5） | 68 | 1.47 s | 4.45 s |

/vds 慢，是因为它一次要 8–20 条结果，而且常常同时发好几个 memory_search（例如 11-27 20:36:34–37 连发 4 个，耗时 4.1/4.9/6.3/7.0 s）。

## 2. 原因

### 2.1 KNN 把所有候选都回表读了一遍（本 PR 修）

KNN 子进程 `runVectorKnnQuery` 向 sqlite-vec 要 k = 8 × limit 个邻居，然后把每一个都 JOIN 到 `memory_index_chunks` 读 text/model，排序后只留 limit 条。limit = 4 × maxResults（有活跃项目时再 × 4），上限 200，所以 k 最多到 1,600。

- `memory_index_chunks` 每行都带着自己的 3072 维向量的 JSON（66 KB），48,631 行约 3.2 GB。
- agent 库从 10/21 compact 后的 22.7 GB 长到了 55.7 GB，页缓存只驻留 25%（14.1 GB，mincore）。`v-memory-vector-pin` 只锁向量表，chunk 行大多是冷的。
- V 上所有 chunk 都是同一个模型、同一个来源，过采样读到的 8 行里有 7 行直接扔掉。

这和上面「searchWindow 越大越慢」对得上。

### 2.2 向量表空槽又长回来了（运维项，要停机窗口）

- 现在 87,232 个槽，存活 48,631 个（56%）。10/21 重建后是 42,880 槽 / 99.9%。sqlite-vec 不复用删掉的槽，indexer 每改一次文件就漏一些。
- 锁页从 516 MB（10/22）涨到 1,029 MB，约每天 +15 MB。`MAX_PIN_MB` 是 1,536，按这个速度大约 5 周后会超限。超限后锁页服务会跳过锁定（`vector-pin-skipped`），搜索会回到 10/20 那种 20 s 以上的冷读。
- VLab 实测：同一查询在 55% 存活的表上 0.54 s，重建后 0.39 s。

### 2.3 每晚 22:00 的 10–22 s（关键词检索在主线程上冷读，见 #723）

最慢的那些调用几乎都来自每晚 22:00 的「Memory 整理 质检」cron，日志显示 vector-timeout 或 embedding-timeout，同一时刻 Gateway 有 `event loop stalled 16s`。本文初稿把这解读成「主线程被别的工作卡住」，因果反了。PR #723（`docs/gateway-2200-stall-20261201.md`）查明：停顿就是这次 memory_search 自己造成的。关键词检索是同步 SQLite，跑在 Gateway 主线程上；cron 的查询含 "memory" 一词，而 V 上 2,413 个记忆文件里 2,412 个路径含 "memory"，路径检索在截取前 N 条之前给每个命中路径都读第一个 chunk（66 KB 大行），等于把 chunk 表冷读一遍。主线程被占住，8 s 向量预算计时器无法按时触发，所以 "vector-timeout" 正好落在停顿结束时。这类调用占 ≥4 s 慢调用的 19%（9/48），由 #723 修（同样是「先排序、只回表留下的」）；其余慢调用与停顿无关，由本 PR 处理。

### 2.4 其他

- KNN 子进程最多同时跑 2 个（`MAX_CONCURRENT_VECTOR_KNN_CHILDREN = 2`），所以 /vds 的并发搜索要排队。
- 14 天里 Gemini embedding 超过 8 s 的有约 12 次（`embedding-timeout`），这些都已经自动退回关键词结果。
- 锁页本身没问题：一直是 cachedPct 100、failedMB 0（11/18–11/22 只锁住 800 MB 的问题已由 #634 修复）。
- 关闭连接时那 5 s 的问题已由 #633 修复，这两周的数据里没有再出现。

## 3. 修复：KNN 延迟回表（本 PR）

先在 vec0 里按距离排好序（`vec_distance_cosine` 的值和原来一样），然后按距离顺序逐条按主键回表，凑满 limit 条通过模型/来源过滤的行就停。结果、顺序（等距的行保持 sqlite-vec 给出的顺序）、扩大 k 和全表回退的逻辑都不变。

- 源码：openclaw-versa `versa/memory-knn-late-join-20261201` @ `b7d0624182e`，基于 V 的 memory-core 源码 `3951d3e691b`。新增 2 个单测，其中「只回表到 limit 为止」在旧代码上失败。manager-search 38/38、knn-subprocess/orchestration/stage-budget 40/40 通过。
- dist：`manager-search-knn-NiSMMJUM.js`（V 上的 a9bd4092 → 5ccf89f1），由 `lab/build-memory-knn-late-join.mjs` 按 V 字节重建。

### VLab candidate A/B（receipt candidate-b6b8db51）

方法：从共享 VLab 的 makaron 索引只读拷出 32,174 个 chunk。向量表按 V 的形状重建（64 个一块，55% 存活）。查询向量用 16 个真实 chunk 的 embedding。原版子进程和补丁子进程交替执行，每次都是新进程，和 Gateway 的做法一样。

- 热：所有页都在缓存里。
- 冷：模拟 V 的状态，用 fadvise 把除向量表和 id 索引以外的页都踢出缓存（mincore 核对，向量页 100% 留在缓存）。

| k（= 8 × limit） | 模式 | 原版 p50 / p90 | 补丁 p50 / p90 | 结果一致 |
|---|---|---|---|---|
| 96 | 热 | 545 / 563 ms | 533 / 599 ms | 16/16 |
| 384 | 热 | 571 / 655 ms | 566 / 617 ms | 16/16 |
| 1536 | 热 | 694 / 723 ms | 713 / 755 ms | 16/16 |
| 96 | 冷 | 582 / 617 ms | 563 / 739 ms | 16/16 |
| 384 | 冷 | 750 / 802 ms | **592 / 624 ms** | 16/16 |
| 1536 | 冷 | 1324 / 1473 ms | **791 / 852 ms** | 16/16 |

热态两边持平，补丁不会让热路径变慢。冷态下候选越多省得越多：k=1536 时 −0.53 s（−40%）。V 磁盘随机读平均 0.34 ms（/proc/diskstats），和 VLab 同一量级。

## 4. 上 V 要做的事

1. 本 PR：只换 `core/dist/manager-search-knn-NiSMMJUM.js` 一个文件。不需要重启 Gateway：Gateway 主进程从这个模块只取了 `vectorToBlob` 和 `isVectorKnnRow`，这两个没改；`runVectorKnnQuery` 跑在 KNN 子进程里，每次搜索都是新进程。唯一的例外是那个预先起好的备用子进程，它还拿着旧代码，会再服务一次搜索。走 merge → VLab → promote-to-v。验收：上线后用 `lab/memory-search-transcript-scan.py` 再统计一次，对比 searchWindow ≥ 9 的 p50/p90。
2. 停机窗口（建议在锁页超过 1.5 GB 之前，也就是 2027-01 上旬之前）：向量表去空槽重建。用 V 上 `/opt/v-maintenance/20261021/v-memory-vec-rebuild-order.mjs`，10/21 实跑过（#449 合入前要换成这一版）。重建期间要停 Gateway（它要持写锁写约 1 GB）。只备份向量表（约 1 GB）：根盘只剩 30 GB，55.7 GB 的整库没地方备份，doctor compact 也做不了，因为 VACUUM 峰值要约 2 倍库大小。预期：锁页 1,029 → 约 570 MB，每次 KNN 约 −0.15 s。
   - 如果窗口排不上，临时办法是把 `v-memory-vector-pin` 的 `MAX_PIN_MB` 提到 2048，同时把 `LimitMEMLOCK` 提到 4200M。只需要重启这个 unit，不动 Gateway。
3. 22:00 的主线程停顿：由 PR #723 处理（关键词路径检索延迟回表，需重启 Gateway）。两个 PR 改的是不同文件，可分别上线。

## 5. 后续（未做）

- debug 里只有 searchMs 总数，没有 embedding / 关键词 / KNN / 合并各阶段的耗时，所以只能靠关联推断。可以在 debug 里加上分阶段计时，以后就能被动归因。
- KNN 子进程并发上限从 2 提到 4（V 有 16 核），能减轻 /vds 并发搜索的排队。要重启 Gateway，还没有做 A/B。
