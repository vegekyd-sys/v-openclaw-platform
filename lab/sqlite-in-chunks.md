# 会话读取每条语句最多绑定 500 个 key（sqlite-in-chunks）

状态：代码、测试、candidate 已完成，未合入 dev，未上 V。源码：openclaw-versa `versa/port-sqlite-in-chunks-20261201` @ `994c05ea3c5`（基于 #714 的 `2a8b2869974`）。

## 现场

2026-11-30 16:51 CST 起，V 的 makaron `session_nodes` 超过 32,766 行（12-01 为 33,665 行），即 SQLite 单条语句绑定参数的上限 `SQLITE_MAX_VARIABLE_NUMBER`。从那时起：

- `[gateway] sessions.list lifecycle snapshot worker failed; reading on the main thread: too many SQL variables`，每约 73 s 一次；
- 主线程回退同样失败：`[plugins] workboard lifecycle sync failed: Error: too many SQL variables`。到 12-01 02:23，两者各 459 次，也就是 Workboard 生命周期同步 16:51 以后一次都没成功；
- 普通 `sessions.list` 直接返回 `UNAVAILABLE ... too many SQL variables`（5 次）；
- #714 新加的普通列表 worker 走同一个函数，在 V 上同样会失败。VLab candidate 当时只有 32,700 行，没触发。

## 根因

`session-accessor.sqlite-transcript-state-Cz9g7S9v.js`（源码 `src/config/sessions/session-accessor.sqlite-participant-projection.ts`）：

- `loadSessionEntrySnapshot`（每次整表读：sessions.list、Workboard 生命周期同步、两个快照 worker 都走它）最后调 `projectSqliteSessionParticipantsBatch(database, parsedEntries)`；
- 它把整张表的全部 session key 交给 `participantRecordsBySessionKey`，后者生成一条 `SELECT * FROM session_participants WHERE session_key IN (?, ?, …)`，key 数一过 32,766 就报错；
- 同文件的 `readSessionEntriesByStatus`（源码 `session-accessor.sqlite-status.ts`）也把调用方给的 key 全部放进一条 `IN`，一并修。

## 改法（一个 core dist 文件）

- `participantRecordsBySessionKey`：key 去重后每 500 个一条语句。每个 key 只落在一个分批里，所以它的参与者行仍按原来单条语句的顺序；调用方按 key 取结果。不带 key 时照旧整表读。
- `readSessionEntriesByStatus`：同样每 500 个 key 一条语句；结果本来就按 key 排序，分批不改变结果。
- 补丁脚本 `lab/patch-sqlite-in-chunks.mjs`，构建脚本 `lab/build-sqlite-in-chunks.mjs`（从 `lab/release-files/workboard-full-sweep/` 里 V 的现行字节构建），计划 `lab/sqlite-in-chunks.plan.json`：before `42478a61…`，after `0436dce6…`。需要重启 Gateway 生效。

## 测试

- versa：`session-accessor.sqlite-in-chunks.test.ts` 2 项，用 33,000+ 个 key 调两个函数；去掉修复后 2 项都报 `too many SQL variables`。`src/config/sessions` 目录 1,035 项通过；有 13 个文件在本机借用的 node_modules 下缺依赖（如 `mdast-util-from-markdown`）加载失败，修复前同样是这 13 个。
- 平台：`lab/sqlite-in-chunks.test.mjs` 2 项：发布文件可从 V 字节重现、计划一致、重复打补丁和锚点漂移会被拒；用按 SQLite 规则计参数的假查询器跑补丁前后的函数，补丁前 33,665 个 key 报错，补丁后每条语句 ≤ 500 个参数，结果与补丁前在小库上逐 key 一致。`platform/platform.test.mjs` 17 项通过（offlineFiles 440）。

## VLab candidate（`candidate-b7fc9561`，34,000 个会话，库 2.5 GB）

A = 候选运行时（V 现行字节，含 #714），B = 本补丁。每臂一个新进程。

| | A | B |
|---|---|---|
| Workboard 生命周期快照 worker | 失败 `too many SQL variables` | 成功，11.7 s，主线程最长阻塞 0.31 s |
| #714 普通列表 worker（allFields） | 失败 | 成功，11.7 s，阻塞 0.42 s |
| 主线程整表读 | 失败（阻塞 9.5 s 后报错） | 成功，9.7 s，阻塞 9.7 s |
| sessions.list 7 个请求（worker 路径） | 7/7 失败，各先阻塞约 4.5 s | 7/7 成功，阻塞 0.62–1.16 s，无回退告警 |
| sessions.list 同 7 个请求（关掉 worker，主线程） | 7/7 失败 | 7/7 成功，首次 5.3 s 阻塞（之后命中缓存） |

等价性（B，同一进程、同一冻结时钟）：
- worker（allFields）与主线程合并出的表都是 34,000 条，0 条缺失、0 条字段不同；
- 生命周期 worker 每条保留字段与主线程一致（0 差异）；
- 7 个请求 worker 路径与主线程路径整份响应逐字节相同（0 差异）。

## 上 V

替换 `openclaw/dist/session-accessor.sqlite-transcript-state-Cz9g7S9v.js`（before `42478a61582fa3749538dfd64fb16f3c1888ec95661467559398a37d0b28dbff`，after `0436dce6d665484df4cb98118bcefd69ae1e17b83588f1f6507372aa1c0e7f5a`），重启一次 Gateway。capture 时 source-map 映射为 `versa:994c05ea3c5`。
