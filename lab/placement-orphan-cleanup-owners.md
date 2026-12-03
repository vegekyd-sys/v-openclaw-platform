# ready 后 115 s 主线程忙：placement 孤儿清理逐条读 3.2 万个会话

状态：candidate A/B 已完成，未合入 dev，未上 V。
源码：`vegekyd-sys/openclaw-versa` 分支 `versa/port-placement-orphan-cleanup-owners-20261129` @ `438dc285b59`，基于 #702 的 `9dc9d2c5592`。

## V 上看到的（#702 上线那次重启，2026-11-29 11:44 CST，boot profile）

profile 由 `scripts/v-boot-profile.mjs` 抓取，存放在 V 的 `/srv/openclaw-data/disk1/restart-profiles/20261129-114416/`。

`[gateway] ready` 出现在 preflight 后 +100.0 s。从 +99.8 s 起，主线程几乎不间断地忙了 115 s（busy5），时间分布：

| 来源 | 主线程 |
|---|---|
| `recoverPendingWorkspaceResults` 的 cleanupOrphans 循环：`resolveWorkspacePath` → `resolveWorkerPlacementSessionTarget` → 精确读取会话 entry | 41.8 s |
| 夜班引擎重连后的 `workboard.cards.list`：同一连接 153 次，每次 200 张卡 | 34.8 s（Gateway 侧 RPC 计时） |
| `readOrphanTranscriptMarkerSessionIds`（生命周期预扫描） | 9 s |
| GC | 15.9 s |

这段时间内，Tianyi 在群里 11:45:50 收到的消息，直到 11:47:52 才进入模型。

## 原因

1. 启动对账的 orphan workspace-result cleanup 会遍历 `placements.list()`，对每一行调用一次 `resolveWorkspacePath`。
2. `resolveWorkspacePath` 先读出完整的会话 entry（约 100 KB），然后才检查这个会话有没有 session-owned managed worktree；没有就抛错，错误被吞掉。
3. V 上有 32,281 行 `state=local` 的 placement，几乎每个夜班子会话一行，而存活的 session worktree 只有 1 个。
4. 循环里每个 `await` 等的都是已经 settled 的 promise，整个循环在微任务里一口气跑完，事件循环始终拿不回控制权。

## 改法

cleanup 开始时只读一次 worktree 注册表，取出存活 session worktree 的 owner 集合，同时匹配 placement 持久化的 key 和它的 `resolveSessionStoreKey`；只对能匹配上的 placement 调用 `resolveWorkspacePath`，并且每解析 200 个就用 `setImmediate` 让出一次事件循环。

几点保证：
- filter 构建失败时，退回到逐个解析的原行为。
- 派发、移动、恢复等只解析单个会话的路径，仍然直接调用 `resolveWorkspacePath`，行为不变。

dist 补丁只改 `server-worker-placement-startup-BvPREvpr.js` 一个文件，只增不删：
- 由 `lab/patch-placement-orphan-cleanup-owners.mjs` 从 V 的现行字节生成；
- before `8e73e9eb…`，after `72d90b4a…`。

## 测试

- versa：`placement-orphan-cleanup-owners.test.ts` 4 项，去掉改动后有 2 项失败；`placement-dispatch-recovery.test.ts` 50 项通过。
  - worker-environments 目录里另有 6 项失败（bootstrap、workspace-sync-inventory），在不改代码的情况下同样失败，是本机环境问题。
- 平台：`lab/placement-orphan-cleanup-owners.test.mjs` 5 项。用 vm 直接跑 V 补丁后的 `recoverPendingWorkspaceResults`，覆盖：
  - 无 filter 时全部解析；
  - 有 filter 时 3.2 万行只解析 1 行，且 owner 的 refs 照样清理；
  - filter 抛错时退回全部解析，期间事件循环能运行。
- VLab candidate：结果见 `lab/restart-time-results-20261129b.json`。
  - 运行时已带 #702；
  - fixture 为 V 规模，再加 30,658 行 local placement，总计 33,985 行。

| | #702（基线） | + 本修复 |
|---|---|---|
| ready 后 90 s 内主线程忙 | 49.3 s | 5.0 s |
| ready 后最长停顿 | 46.9 s（探测 RPC 30 s 超时） | 无 ≥3 s 停顿，最长 RPC 0.9 s |
| 停顿里 `resolveWorkspacePath` 占用 | 43.4 s | — |

## 没有覆盖的

夜班重连后的 153 次全量读取（34.8 s）不在本仓库范围，已另提任务到 v-nightshift。9 s 的预扫描和 GC 暂未处理。
