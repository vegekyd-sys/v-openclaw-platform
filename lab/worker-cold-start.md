# VDS 主路径与 Worker 后台启动

## 证据与适用范围

上海时间 2027-01-01。基线为 `workboard-sweep-20270101.worker`。只读取既有脱敏日志和发布捕获。未调用生产 RPC 或改动服务。

| 时段 | 已观测 |
|---|---|
| 11:01 至 11:07 | 2 号曾重复拉起。1 号在 11:06:54 就绪，预热两次，169029 ms，结束状态为中止后推迟到首轮。 |
| 11:07 至 11:22 | 旧 Gateway 在 11:07:05、11:10:06、11:13:06、11:16:06、11:19:06、11:22:06 启动 0 号，未见对应就绪。最后一次与重启相邻，不能算作完整超时。 |
| 11:34:22 | 新 Gateway 启动 0 和 1，相隔约 12 ms。两者均留下插件初始化输出。 |
| 11:36:42 | 1 号发出 ready。预热 135736 ms，两次尝试，最后为 deferred-to-normal-turn / abort。 |
| 11:37:22 | 距 0 号 fork 约 180.057 秒，启动报错。整池关闭，0/2。 |

旧池已有运行代。启动期限到后子进程退出，onExit 经 restoreCapacity 和 ensureMinimumWorkers 立即补足下限，findAvailableSlot 总选最低空槽。重复出现 0 号不代表存在 0 号专用初始化逻辑。新池由 startWorkers 等待全部初始启动，单个超时导致 start 关闭整池，服务生命周期清掉 owner。配置监听在服务启动成功后才开始。roll 要求活跃代，workers.start 只提交操作。此时没有已验证、保留原生归属的在线单池恢复入口。

worker.mjs 中只有遇到协调竞争才会进入第二次预热。1 号的记录证明它曾走这条分支。子进程准备预算通过 AbortSignal 交给 prepared runtime，后面的 command 预热没有接收此信号。同步操作也可能阻塞本进程定时器。agent-command-DPfawBbr.js 的 prewarmCanonicalSessionKeys 在进程内缓存未命中时，经 session-accessor.sqlite-transcript-state-Cz9g7S9v.js 遍历 session_nodes，读取 entry_json 并校验。12 月 29 日四次成功预热中会话键阶段合计 505.812/542.216 秒。今日 0 号没有预热结束记录，无法确定卡在具体导入、协调、会话扫描还是其他步骤。不能把同池 1 号或历史成功样本的耗时套到 0 号，也没有证据显示它在做 DB91 全库物理校验。问题早于 #880。

从 phone-worker-db91-20261229 到 roster-flush-20270101 再到 workboard-sweep-20270101，三份捕获的 102 个 Worker 文件逐个同哈希。核心的命令预热和规范会话键校验文件也相同。新发布没有直接改写这些路径，日志不能排除同期负载影响。

## VDS 的启动顺序

捕获版 `startGatewaySidecars` 沿用原生主模型和渠道启动逻辑，串行启动插件服务时等待了 Worker 的最低容量。补丁在默认模型为 `deepseek/vds-deepseek-flash`、对应运行时为 `codex`、主代理没有冲突覆盖且 Codex 未被配置禁用时启用后台启动。其他配置沿用原来的前台等待。保留原生主模型启动失败的处理，不增加探测请求，不凭插件状态宣称真实 VDS 首轮验收通过。

服务同步取得归属，在下一轮事件循环开始 Worker 预热。启动期间不接受私有换代。若整池启动失败，后台服务保留归属，按 30、60、120 秒封顶退避，再创建新一代。已知退避期间，显式依赖 Worker 的请求会收到不可用错误。停止服务取消重试，已接单的进程依原有排空流程结束，旧归属无法重新发布。后台子进程仍会消耗 CPU 和磁盘带宽。

`vlab.workers.status` 额外报告 `startupMode=background-vds`、`startupPhase` 和 `startupRetryDelayMs`。配套 [自重启脚本](../docs/v-self-restart.md) 在该模式下单列备用容量，不再为补足 Worker 等待。重启前仍保护在途和排队的回合。

## 单槽故障与边界

仅在已发布且服务归属有效、配置仍一致、至少一个未退役子进程已就绪且 IPC 在连时，容忍另一槽的启动期限错误。已有任务不重发，未下发任务沿用原队列和期限。私有换代仍需完整最低容量。状态接口增加 belowMinimum 和 floorRetryDelayMs，后者为当前定时器的计划延迟，非剩余时间。degraded startup 不能当作双槽验收通过。

对照测试还复现了旧版空闲回收把未就绪的第三个子进程计入容量，可能导致两名常驻者只剩一个可用。没有日志证明这是本次首次退出原因。候选对已发布代的空闲回收和周期性替换按真实可用数量保护下限。

超时后的自动补位仅由退出事件安排。尚有可用槽时，自动补位超时后按 30、60、120 秒退避，之后封顶 120 秒。新需求仍可按原限制扩容。补齐时重置，丢失最后一个可用槽立即恢复原有补位逻辑，停止或换代取消定时器。未改 180 秒预算、配置、模型、数据库读写与校验。已经关闭的进程内实例不能靠本补丁在线激活。若所有冷启动都失败，前台模式仍拒绝启动，后台模式按上述规则重试。

## 本地复核

在已有 captured-store 的独立工作树执行。生成器只接受三个固定输入 SHA256，输出至尚不存在的本地目录。旧发布清单及捕获无需编辑。

```sh
node scripts/captured-store.mjs link --no-fetch
scratch=$(mktemp -d)
node lab/patch-worker-cold-start.mjs "$scratch/new"
cp -R release/captured/workboard-sweep-20270101.worker/dist "$scratch/production-worker"
cp "$scratch"/new/*.mjs "$scratch/production-worker/"
mkdir "$scratch/home" "$scratch/tmp"
env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch/tmp" \
  VLAB_CANDIDATE_RUNTIME="$scratch" \
  VLAB_JOINT_POOL_SHA=2c794a9ebd9739c38371471fd486428fec4c507894d15c1d17aa321dbc33e2b7 \
  node --test tests/v-self-restart-gateway.test.mjs tests/worker-{vds-startup,cold-start,pending-timeout,roll-readiness,config-roll,generations}.test.mjs lab/worker-late-ack.test.mjs
env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch/tmp" python3 -B tests/v-self-restart.test.py
```

本地验证使用捕获版启动与选择函数、真实 Worker 子进程和 IPC。SDK、模型策略、Codex 回包与插件宿主循环由本地替身提供。双槽停在预热时，后续服务已可通过捕获的选择函数调用本地 Codex 替身，Worker 排队为零。旧版对照仍在等待。

后续如获授权，先在隔离 Candidate 对照正常冷启动、单槽慢、双槽失败、真实首轮与换代。仅生成式补丁及离线验证，尚未进行集成或生产验收。上线前核对基线、产物和捕获映射。若出现丢任务、重复执行、跨代误派或补位异常，按正式流程一起还原三项 Worker 产物（index、worker-pool、worker-runtime-lifecycle）和两项自重启脚本（v-self-restart.py、v-self-restart-gateway.mjs），复核旧哈希。无需数据库回滚。
