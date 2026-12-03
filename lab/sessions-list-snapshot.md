# 普通 sessions.list 的整表读挪到 worker 线程（sessions-list-snapshot-worker）

状态：代码、测试、candidate 已完成，未合入 dev，未上 V。源码：openclaw-versa `versa/port-sessions-list-snapshot-worker-20261130` @ `2a8b2869974`（基于 V 现行字节对应的 `1d013cb6c39`）。

## 现场

2026-11-30 16:06:41 CST，V 上一个 /vcc 会话调用 `sessions_list` 工具，参数是 `{"search":"康浩源","limit":8,"activeMinutes":20000}`。工具实际发出的是 `sessions.list`，limit 为 200。

- Gateway 记录 `res ✓ sessions.list 108087ms`，同时 `liveness heartbeat delayed: overdue=78926ms`。
- 这 108 秒里，V 上所有飞书会话都停着不动。

## 根因

普通 `sessions.list` 走 list 投影：既不是 Workboard 的 lifecycleOnly 全量巡检，也不是只读提升列的 visibility 列表。

- 它在主线程把 makaron 全部会话的 `entry_json` 读一遍：SQLite 先 `json_remove` 掉 skillsSnapshot 和 systemPromptReport，再 `JSON.parse`。
- V 当前的规模是 32,706 行，`entry_json` 共 3.3 GB。
- `search` 本身只是对已加载条目做一遍便宜的过滤。
- VLab 在同等规模上实测这次调用：7.0 s，其中 6.4 s 是整表读（`loadSessionEntrySnapshot` → SQLite `next`），过滤只占 0.4 s。这是热页缓存下的数字。V 上这张表很少留在页缓存里，所以 V 付出的是冷读的代价。
- list 投影有一个进程内缓存，但别的进程（worker、夜班、索引器）一写库它就整体失效。VLab 上没有其他写者时，第二次调用照样整读全表。

## 改法

两个 core dist 文件，补丁脚本是 `lab/patch-sessions-list-snapshot.mjs`，构建脚本是 `lab/build-sessions-list-snapshot.mjs`。

- **`combined-store-gateway`**：复用 workboard-full-sweep 已经上线的一次性快照 worker。
  - 新增 `allFields`：保留合并后条目的全部 list 投影字段。
  - 不传状态库路径。worker 不读持久化的子 agent 运行记录，行组装照旧读进程内注册表。
  - 超时可配。
  - worker 文件本身不用改。
- **`sessions-read`**：没读巡检快照的普通列表（不是 lifecycleRows、不是 visibilityColumns、没有 excludedKeys），先在 worker 里读快照。
  - 同一组（agentId、configuredAgentsOnly）同一时间只跑一个 worker，后到的排队。
  - 超时 5 分钟。
  - 任何失败只记一条 warn，然后照原样在主线程读。
  - `loadCombinedSessionStoreForGatewayCore` 接收快照的方式和巡检快照一样，有同一套 durable targets 校验。
  - incognito、configured-agent 过滤、筛选、排序、组行都没动。
- 开关：`OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0`，恢复为主线程读。

主线程剩下要做的：用 structured clone 接收条目（list 投影去掉 skills 和 systemPromptReport 后，每行约几 KB），然后照旧筛选和组行。

## VLab candidate（V 规模：32,700 行；计时轮每行约 90 KB、entry 共 2.9 GB）

脚本是 `lab/candidate/sessions-list-search-ab.mjs`。每次测量都新起一个子进程，在进程内直接调用 `sessions.read` 的 handler，和 Gateway 进程内工具的调用方式一样。

**计时**：receipt `candidate-c396f067`，基线 plugin-retention-20261129。每格是两次测量的范围，单位为秒。A = V 字节，B = 补丁，B0 = 补丁 + 开关关闭，A2 = V 字节重跑一遍。

| 请求 | A 耗时 | A 最长阻塞 | B 耗时 | **B 最长阻塞** | B0 最长阻塞 |
|---|---|---|---|---|---|
| 事故请求（search 康浩源、activeMinutes 20000、limit 200） | 6.7–6.9 | 6.7–6.9 | 8.7–8.8 | **0.65–0.69** | 6.7–6.8 |
| 同上，冷页缓存（dd nocache） | 31.3–31.8 | 31.3–31.8 | 35.4–39.4 | **0.84–1.19** | 31.9–32.6 |
| search deepseek（命中 200 行） | 6.8 | 6.7 | 9.4–9.8 | **0.66–0.68** | 6.6 |
| 不带 search | 6.7 | 6.6 | 9.6–10.7 | **0.75–0.80** | 6.6–6.7 |
| 三个同时到达 | 6.7 | 6.7 | 8.9 | **0.75** | 6.7 |

- 主线程最长阻塞从 6.7 s 降到 0.7 s；冷读时从 31.8 s 降到不到 1.2 s。
- 调用方等待的总时间多了约 2 s（热）和 3–7 s（冷），这是 worker 启动和 structured clone 回传的开销。
- 这段等待期间，Gateway 主线程照常处理其他请求。
- 剩下约 0.7 s 的阻塞，是主线程接收结构化克隆（3.2 万个条目）再做筛选、组行的时间。

**等价性**：

- **storediff**（receipt `candidate-991ae789`，同一进程同一时刻）：主线程合并出的表和 worker 合并出的表，都是 32,700 条，每条每个字段、连键的顺序都相同。
- **pair**（`candidate-78a9e975`，基线 state-cron-20261130）：在同一进程里，每个请求先走 worker，紧接着关开关走主线程（即 V 的原路径），然后整份响应（去掉 ts）逐字节比对。
  - 74 个请求：11 种 search，activeMinutes 取 无 / 20000 / 60，limit 取 8 / 200，另有 archived、offset、agentId、label、不带 search、带派生标题等组合。
  - 结果 **0 差异**，worker 0 次回退（没有 warn），比对 3,292 行，其中 58 个请求结果非空。
  - 这一轮把主线程的 `Date.now` 固定住：没固定时，有 3 个请求差 1 行，原因是有行在两次读之间滑出了 activeMinutes 窗口（实测那一行的 updatedAt 恰好等于 now − 60 分钟）。order 实验在同一时刻比对，每一组都相同，可以佐证这一点。
- 前两轮 A/B（A、B、B0 各自独立进程，前后相差约 10 分钟）有 20 个请求的 count/sessions 不同。这些差异全部是时间窗噪声：A 和 A2（同一份字节跑两遍）也有完全相同的差异路径，B 没有任何一处超出 A2 的范围。

## 测试

- versa：
  - `sessions-read.list-snapshot.test.ts` 4 项、`sessions-read.lifecycle-snapshot.test.ts` 6 项全部通过；把 handler 改动去掉后，有 2 项失败。
  - `sessions-read*` 共 76 项中，不开真 worker 的 71 项全部通过。
  - 在同一个 vitest 进程里连续开很多 tsx worker，会报 `spawn EBADF`。原有的 lifecycle 测试也一样，这是测试环境的问题，与本改动无关。
- 平台：
  - `lab/sessions-list-snapshot.test.mjs` 6 项：从 V 字节可复现地构建、补丁拒绝漂移或重复打、allFields 和超时两个行为在隔离环境下（用 stub）验证、gate 的顺序。
  - `platform/platform.test.mjs` 17 项。

## 上 V

- 替换两个 core dist 文件，需要重启 Gateway。
- capture 时 source-map 映射为 `versa:2a8b2869974`。
- 回滚：换回 before 字节，或者设置 `OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0` 后重启。
