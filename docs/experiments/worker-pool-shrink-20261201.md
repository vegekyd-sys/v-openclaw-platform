# V 的多 worker 池还要不要（2026-12-01）

问题（Tianyi 2026-12-01）：V 的默认对话 11/09 起已经走 /vds（Codex harness + DeepSeek Flash），
不走 vlab-worker，但 Gateway 仍常驻 `minWorkers=5` 的 worker 池，每次重启都要预热。能不能关掉？

本文只读调研 V（`ssh v`，sqlite 一律 `mode=ro` + `ionice -c3`），没有改 V 的配置、没有重启。
重启时间的对比用 VLab candidate 实测。

## 结论

**建议现在只做一步：`minWorkers` 5→2、`warmSpareWorkers` 1→0，`maxWorkers` 保持 24 不动；
同一次把心跳模型从 `deepseek-v4-pro` 改成 /vds（Tianyi 12/01 定）。**
这是一次 `v-self-restart --set`，不改代码。全关要先改夜班、定时任务、回退链和插件拆分，
放到下一次 OpenClaw 升级（升级计划本来就是去 worker）里一起做，不在 9.1 上单独做。

理由：

1. **worker 池只剩内部流量。** 飞书消息 7 天 5,701 条，走 worker 的 0 条。72 小时内 worker
   共 173 个回合，全部来自钉在旧模型上的定时任务、心跳、一个评测批次，以及每 12 天约 1 次的
   luna 回退。
2. **5 个里有 3 个从来不干活。** 72 小时 173 个回合只落在 slot 0（158）和 slot 1（15）。
   slot 2–5 每 12 小时被按寿命回收一次，回收时服务过的会话数都是 0。
3. **全关不是改一个数。** 夜班派卡闸门用 `vlab.workers.status` 的 `maxWorkers` 算可派名额，
   /vds 的 luna 回退要跑在 worker 上，压缩 provider 也是这个插件注册的。
   这些都要先改，见第 4 节。
4. **只调 minWorkers 不碰这些依赖。** 夜班读的 `maxWorkers`、`maxActiveSessions` 不变，哨兵
   只在 0 个 worker 时报警，`v-self-restart` 的就绪判断按 `minWorkers` 自适应。

## 1. 现在谁在用 worker 池

数据窗口：2026-11-28 02:10 – 12-01 02:10 CST（72 h），12 天趋势用 journald 11/19 起。

### 飞书消息：0 条走 worker

`firsttext-daily` 每天导出的飞书逐条记录（`~/.cache/v-firsttext/daily/records-*.jsonl.gz`）：

| 日期 | 消息 | codex /vds | claude-cli | codex sol/astra | 无回合 | vlab-worker |
|---|---|---|---|---|---|---|
| 11-24 | 1051 | 761 | 56 | 25 | 209 | 0 |
| 11-25 | 981 | 667 | 59 | 16 | 239 | 0 |
| 11-26 | 1118 | 804 | 67 | 38 | 209 | 0 |
| 11-27 | 1296 | 897 | 88 | 38 | 273 | 0 |
| 11-28 | 102 | 56 | 10 | 26 | 10 | 0 |
| 11-29 | 161 | 74 | 43 | 27 | 17 | 0 |
| 11-30 | 992 | 714 | 70 | 6 | 202 | 0 |

### worker 池的 173 个回合

journald 的 `pool-submit-enter` 按 runId 去重，第一次 `model-call-enter` 的模型：

| 模型 | 72 h 回合 | 来源（`session_windows` 的 session key） |
|---|---|---|
| `xai/grok-4.6` | 72 | 每小时一次的 `companion-01-hourly-heartbeat-lite` 定时任务（24/天） |
| `deepseek/deepseek-flash` | 50 | 36 个是钉在 `deepseek/deepseek-flash` 的定时任务；14 个是 11/29 22:05 的 `v-natural-v1` 评测批次；2 个是群里手动切的会话 |
| `deepseek/deepseek-v4-pro` | 44 | 心跳（`agents.defaults.heartbeat.model`，`agent:makaron:main:heartbeat`） |
| `openai/gpt-6-luna` | 3 | 每晚 02:30 的「公司记忆」定时任务 |

12 天的日分布（11/19 起，按天）：每天 38–70 个，grok 恒定 24，luna 每天 1–2 个。
luna 里除了 02:30 的定时任务，只有 11/27 14:37 一次是 /vds 的回退（11/24 02:36 那次是
定时任务重跑）。

钉在 worker 模型上的启用定时任务：`deepseek/deepseek-flash` 19 个、`xai/grok-4.6` 1 个、
`openai/gpt-6-luna` 1 个；另有 72 个不写模型（跟默认 /vds）、7 个钉在 Codex/claude-cli 别名。

夜班卡、子 agent、语音、记忆整理都已经不走 worker：夜班卡和不写模型的定时任务跟默认 /vds；
语音 `talk.provider=openai`、brain 用默认模型；72 小时内 worker 没有 `voice-` 开头的 runId。

### 配置里仍指向 vlab-worker 的入口

`/home/openclaw/.openclaw/openclaw.json` 里 `agentRuntime.id: "vlab-worker"` 共 30 处：
5 个 provider 级（deepseek、makaron-image、azure-openai、moonshot、vercel-ai-gateway）、
`agents.defaults.models` 下 23 个模型（含 `deepseek/deepseek-flash`、`deepseek-v4-pro`、
`xai/grok-4.6`、`openai/gpt-6-luna`、`openai/*`），`agents.entries.makaron.models` 下 2 个
（`deepseek/deepseek-flash`、`openai/gpt-6-luna`）。默认模型 `deepseek/vds-deepseek-flash` 是
codex，回退 `openai/gpt-6-luna` 是 vlab-worker。

## 2. 关掉的影响

### 依赖 worker 池或这个插件的东西

| 依赖 | 现状 | 只把 min 降到 2 | 全关（去掉池子或插件） |
|---|---|---|---|
| /vds 回退到 luna | luna 跑在 worker（PI runtime）；Codex 线程不能 DS→GPT 续写，所以回退不能放到 codex | 不变 | 回退会落到 Gateway 主进程内嵌 runtime，或要换回退方案；DeepSeek 故障时一小时几十次回退，正是主线程最紧的时候 |
| 21 个定时任务 + 心跳钉在 worker 模型 | 每天 40–70 个回合 | 不变 | 要么改成 /vds（Tianyi 定，影响任务的模型选择），要么在 Gateway 主进程跑 |
| 夜班派卡闸门 | `probeGatewayCapacity` 调 `vlab.workers.status`，`workerHeadroom = maxWorkers − 3 − workersBusy`，`sessionCapacity = maxWorkers×3 − 9 − running` | 不变（`maxWorkers` 仍 24） | **夜班停止派卡**：RPC 不存在时探针报错按红灯处理；`maxWorkers` ≤3 时 headroom 恒为 0。9/28 的 9.6 无 worker 演练已经撞过一次 |
| 压缩 provider `versa-fast-quality-v1` | worker 插件在 Gateway 里注册，`agents.defaults.compaction.provider` 用它 | 不变 | 拆成独立小插件，否则压缩配置指向不存在的 provider |
| 语音 provider `volcengine-rtc-agent`、`vlab.workers.voice.cancelProcesses` | 插件注册；当前语音走 `openai`，没用到 | 不变 | 一起拆出去或删掉 |
| `resolve_exec_env` hook | 插件注册，只对 worker 子进程有意义 | 不变 | 随池子一起去掉 |
| 哨兵 `sentinel.py` | `pool == 0` 报「Worker 池空了」 | 不触发 | 要改规则 |
| `v-self-restart` 就绪判断 | `pool-ready` 数 ≥ `minWorkers` | 自动按 2 判断 | 要改 |
| 二十多个部署脚本 | 调 `vlab.workers.status` 判空闲 | 不变 | 要逐个改 |
| worker 第二份配置 `worker-openclaw.json` | 现在由 overlay 自动派生 | 不变 | 随池子退役 |
| computer use、节点工具 | 四个 runtime 都通；节点 MCP 工具 worker 看不到 | 不变 | 不受影响，回到 Gateway 反而能看到节点工具 |
| 媒体完成回传（B10） | Gateway 侧消化 worker 写的队列 | 不变 | worker 不再写，Gateway 侧代码闲置 |

### 主线程会不会更卡

- **降到 2：不会。** 现在的流量 72 小时只用到 2 个 slot，降到 2 之后路由不变，没有回合回到主线程。
  不开备用 worker 是为了避免空转：`warmSpareWorkers=1` 时每个回合一开始都会再 fork 一个备用
  worker（约 15 s CPU + 读会话库），闲置 180 s 后又被回收，按每天 40–70 个回合算就是 40–70 次
  空转。`warmSpareWorkers=0` 时第 3–6 个并发会话打包进这 2 个进程（每进程 3 个会话），第 7 个才
  按需起新 worker（冷启动约 15 s，一次只起一个）。
- **全关：每天 40–70 个回合回到主线程，量不大，但回退集中在最坏的时候。** 若把定时任务改成 /vds，
  按 11/18 的测量，Codex 回合开始约占主线程 1 s、每次工具调用 0.33 s（worker 是 0.12 s）；每天
  几十个回合不到主线程的 1%。真正的风险是 luna 回退：11/03 DeepSeek 故障一小时几十个回退，含
  40–50 万 token 的大会话压缩，放进 9.1 Gateway 主进程会把本来就因整表读而卡的主线程再压一层。

## 3. 收益

| 项目 | 现在（5 个） | 降到 2 | 全关 |
|---|---|---|---|
| 常驻 RSS | 11/30 23:56 五个 worker 合计 2.93 GB（0.92/0.51/0.50/0.50/0.50） | 约 1.4 GB，省约 1.5 GB | 省约 3 GB |
| 重启 sidecars→ready | V 12/01、11/30、11/29 三次：+36.9 s、+31.1 s、+35.4 s（首个 pool-ready +21.6–27.5 s，之后每个间隔 1.4–2.2 s，最后一个之后约 3 s 就 ready；11/28 那次另有子会话恢复，不计） | candidate 见下 | candidate 见下 |
| 每 12 h 的寿命回收 | 每天 10 次 fork + 预热，其中 6–8 次是从没干过活的 worker | 每天 4 次 | 0 |
| 维护 | 两份配置、worker 专属补丁、roll/drain 代际逻辑、夜班/哨兵/脚本依赖 | 不变 | 大部分可以删，但前置改动本身就是一批工作 |

内存这一项要放在 V 的规模里看：整机 61 GB、cgroup `memory.high` 48 GiB、11/30 峰值 35.9 GB，
内存不是 V 现在的瓶颈。降到 2 的主要收益是重启少几秒、少 6–8 次无用预热，内存是附带的。

### 重启时间（VLab candidate 实测）

`lab/candidate/restart-time.mjs`，V 的字节（基线 `sessions-list-20261201`），私有 Gateway，
`warmSpareWorkers=0`，只改 worker 数。VLab 实例盘只剩约 5 GB，造不出 V 规模的 3.5 GB 会话库，
用了 1/4 规模（8,200 个会话、831 MB），所以只看相对差值：

| | listening | 首个 pool-ready | ready | listening→ready | 外部 RPC 最大延迟（ready 后 90 s 内） |
|---|---|---|---|---|---|
| 5 个 worker | 11.5 s | 29.3 s | 30.9 s | 19.4 s | 272 ms |
| 1 个 worker | 10.8 s | 20.4 s | 20.6 s | 9.8 s | 19 ms |

两组的 ready 都紧跟在 pool-ready 后面：Gateway 的 `ready` 要等 worker 插件 service `start()`
里 await 全部 `minWorkers` 预热完。VLab 是 4 核，5 个 worker 同时预热的争用比 V（8 核）重；
V 上每多一个 worker，pool-ready 大约晚 1.4–2.2 s。按此估计 V 上降到 2 个能让 sidecars→ready
从约 31–37 s 缩短 5–10 s，全关再缩约 15–20 s（没有实测，0 个 worker 的配置插件不接受）。

## 4. 建议与步骤

### 现在：降到 2 + 心跳改 /vds（不改代码）

Tianyi 12/01 定：不做 candidate 功能验证（目的只是去掉不用的常驻内存）；心跳模型同时改成 /vds。

1. 生产（由生产监控会话按流程执行，Tianyi 批准后）：

   ```bash
   sudo v-self-restart --check \
     --reason "worker 池 5→2、心跳改 /vds：/vds 成为默认后 worker 只剩内部流量" \
     --requested-by "<Tianyi 批准的原话和时间>" \
     --set 'plugins.entries.vlab-agent-worker-isolation.config.minWorkers=2' \
     --set 'plugins.entries.vlab-agent-worker-isolation.config.warmSpareWorkers=0' \
     --set 'agents.defaults.heartbeat.model="deepseek/vds-deepseek-flash"'
   # --check 通过后去掉 --check 再跑一次
   ```

   必须走 v-self-restart（停机期间写配置）：`plugins.*` 写在运行中的 Gateway 上会触发热重载，
   9/20 就是热重载把 worker 池关掉、停摆 161 分钟。
2. 验收：`vlab.workers.status` 显示 `minWorkers=2`、`maxWorkers=24`、2 个 ready；夜班探针
   `workerHeadroom` 仍是 21；下一个整点 `companion-01-hourly-heartbeat-lite`（grok）和 00:00
   的 deepseek-flash 定时任务正常完成；`journalctl` 里没有 `worker pool is closing`；下一次
   `agent:makaron:main:heartbeat` 的 `session_windows.agent_harness_id=codex`、回复 `NO_REPLY`、
   没有报错。
3. 回滚：同一条 v-self-restart 把三个值改回 `5`、`1`、`"deepseek/deepseek-v4-pro"`；或用它留下的
   `openclaw.json.bak-self-restart-<ID>`。

### 心跳在做什么

`agents.defaults.heartbeat` 的定时间隔是 `every: "0m"`，每次启动都打 `[heartbeat] disabled`，
不会按时跑。72 小时里的 44 次全是 **exec-event 唤醒**：一个后台命令（本机 `exec` 后台进程或
节点上的 exec）结束且有输出时，core 往发起它的会话（这里路由到 `agent:makaron:main`）塞一条
「Exec completed … :: 输出」系统事件，再用 `source: "exec-event"` 叫醒心跳
（`bash-tools.exec-runtime` / `server-node-events`）。心跳配置是 `isolatedSession: true`、
`target: "none"`，所以 core 给模型的提示是「异步命令完成，但这次不投递给用户，内部处理并只回
NO_REPLY，不要复述输出」（`heartbeat-events-filter` 的 `buildExecEventPrompt`）。

抽查 11/28–11/30 最近 40 次：37 次零工具调用、直接回 `NO_REPLY`，3 次在 worker 里因
`Session transcript projection is rebuilding` 失败。也就是说每次都是用 v4-pro（thinking high）
做一次只回 `NO_REPLY` 的模型调用，命令输出被消化掉、不会回到原对话。改成 /vds 后同样只回
`NO_REPLY`，每次多一个新 Codex 线程（主线程约 1 s，每天十几到二十几次），模型换成更便宜的 flash。

### 以后：全关（跟下一次 OpenClaw 升级一起）

前置（按依赖顺序）：

1. **v-nightshift 派卡闸门不再读 worker 池。** 夜班卡 11/16 起跑在 /vds，`workersBusy` 早就
   不反映夜班占用；改成 `vlab.workers.status` 不存在时 `workerPool=null`（容量不设上限），只靠
   延迟、主机压力和 agent 库写锁三个信号。按 v-nightshift 的 `docs/change-flow.md` 发。
2. **定时任务和心跳换模型。** 19 个 `deepseek/deepseek-flash` → `deepseek/vds-deepseek-flash`；
   每小时的 grok、02:30 的 luna 各自定去向（心跳已在第一步改成 /vds）（Codex 能不能跑 xAI 没验证过）。
   这是改任务行为，要 Tianyi 拍板。
3. **luna 回退换落点。** 要么回退目标仍是非 Codex runtime（那就在 Gateway 主进程跑，先在
   candidate 用 V 规模大会话量主线程停顿），要么换成 Codex 新线程 + 摘要接续。
4. **拆插件。** `versa-fast-quality-v1` 压缩 provider、`volcengine-rtc-agent` 语音 provider 拆成
   独立小插件（9.6 演练时已经列过这一步）。
5. 30 处 `agentRuntime.id: "vlab-worker"` 改 `openclaw` 或删掉；哨兵、`v-self-restart`、部署脚本
   去掉对 worker 的要求；`worker-openclaw.json` 退役。

升级计划（`openclaw98-gate-findings.md`、9.6 演练）本来就以「新版本不带 worker」为目标，
第 1–5 步在 9.1 上做一次、升级时还要再做一次，所以放到升级里。

### 不建议的选项

- **按需起（minWorkers=0）**：插件 schema 要求 `minWorkers ≥ 1`，`startWorkers()` 也按 min 启动，
  要改代码；比 min=2 多省约 1 GB、几秒重启，代价是每次定时任务、每次回退都冷启动约 15 s。
- **维持现状**：3 个 worker 72 小时没接过一个回合，却每 12 小时各被重启一次。

## 附：复现

- worker 回合：`journalctl -u openclaw-gateway --since -72h`，取 `"stage":"pool-submit-enter"`、
  `pool-ipc-send` 的 `slot`、`[vlab-worker:N] [firsttext-metrics]` 的 `model-call-enter`，按 runId 去重。
- 会话分类：各 agent 库 `session_windows`（`updated_at` 72 h 内）的 `session_key`、
  `agent_harness_id`、`model`。
- 定时任务：state 库 `cron_jobs` 的 `job_json.payload.model`。
- 夜班闸门：V 上 `nightshift-workboard` 发布目录的
  `apps/nightshift-dashboard/server/dispatch-pressure-guard.mjs` 和
  `packages/nightshift-core/src/workboard-gateway-adapter.mjs`。
- 重启对比：`lab/candidate/restart-time-workers{1,5}.plan.json`（`RUNS=8000`；VLab 盘够时去掉 `RUNS` 用 V 规模）。candidate id：`candidate-71899eb4…`（5 个）、`candidate-c7cede50…`（1 个）。
