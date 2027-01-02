# V 自己重启：v-self-restart

2026-10-06 定（Tianyi 选了方案 A）。V 需要重启自己的 Gateway 时，只用这一个命令。

2026-10-17 起它是 V **所有**重启的唯一入口：V 自己发起的、监控 session 发起的、激活脚本和发版都走它。空闲检查、停服期间改配置、重启后核对都在这里做，激活脚本和发版不再各写一套排空逻辑。不改 OpenClaw 核心。

## 为什么要有它

2026-10-06 V 上线 PR #231（Mac 接管目标）时，花了半小时还是没能重启自己：

- 它走的是 OpenClaw system agent，每一步都要过审批卡。审批卡绑定在发起的那一轮上，V 说完「请批准」这一轮就结束了，卡片也跟着作废（`operator_approvals` 里记的是 `cancelled / run-aborted`），比 Tianyi 点下去早了 1 秒。
- 前面三次配置审批都批准了，也都没有写进去：运行中的 Gateway 还在用旧插件的配置 schema，不认新键，而这条失败路径不写日志。
- V 其实有 sudo，但它所在的 Claude Code 进程跑在 Gateway 的 cgroup 里。如果在回合里直接执行「stop → 写配置 → start」，执行到 stop 就把自己杀掉了，生产会一直停着，没人去把它启动起来。

## 用法（在 V 上）

```sh
sudo v-self-restart \
  --reason "加载 PR #231 的 v-desktop-handoff 新插件" \
  --requested-by "Tianyi 在「V｜接管Mac办事｜1006」15:43 说现在重启" \
  --chat oc_71bddaaf1f813b2ea9a886a92081e977 \
  --session-key agent:makaron:feishu:group:oc_71bddaaf1f813b2ea9a886a92081e977 \
  --set 'plugins.entries.v-desktop-handoff.config.targets=@/tmp/targets.json' \
  --then "发一张 target=tianyi-mac 的真卡片验收"
```

- `--set PATH=JSON` 或 `PATH=@文件`，可重复。值必须是严格 JSON，字符串要带引号：`--set 'messages.ackReaction="eyes"'`。
- `--check`：只校验，不做任何改动。`--status [ID]`：查看最近一次（或指定那次）的记录。
- 命令本身只做校验，然后立即返回。真正的操作放在一个独立的 systemd 单元（`v-self-restart-<ID>.service`）里执行，不在 Gateway 的 cgroup 中。
- `--idle-timeout 秒`（默认 300）和 `--if-busy wait-then-proceed|abort`（默认 wait-then-proceed）：见下面「空闲闸门」。`--idle-timeout 0` 跳过闸门，只用于 Gateway 已经卡死、必须马上重启的情况。
- `--while-stopped "命令"`：Gateway 停着的时候以 root 跑这条 shell 命令，`--while-stopped-timeout`（默认 900 秒）超时就杀掉整个进程组。见下面「停服期间命令」。
- `--settle-timeout 秒`（默认 180）：就绪之后最多等这么久，等 stream cron 和前台 Worker 池恢复。后台 Worker 单独报告。

发版或激活（不是 V 自己发起的）这样用：

```sh
sudo v-self-restart --reason "激活 DeepSeek web search" --requested-by "release web-search-deepseek" \
  --delay 0 --if-busy abort --idle-timeout 3600 \
  --while-stopped "node /opt/.../activate-production.mjs --apply-config-only"
```

一小时内等不到空闲就放弃（`busy-aborted`），什么都不碰；放弃不算一次重启，10 分钟间隔不受影响。

## 计划重启的在线准备（候选）

同一版本、没有改配置或停服命令的计划重启，可以在旧进程还接单时用低优先级进程做只读检查。原生命令仍为 ``sudo v-self-restart``。下面的参数需要同时安装本候选的控制器和 Core 文件。生产运行版本、安装条件及回滚见[候选说明](../lab/restart-reads/README.md)。当前分支的验收仅使用隔离合成数据。

```sh
sudo v-self-restart --reason "同版计划重启" --requested-by "操作者" \
  --if-busy abort --idle-timeout 180 --prepare-reads checkpoint
```

默认仍会等 30 秒让发起方结束当前回复。只有发起方已经结束且没有自我打断风险时，才适合显式指定 ``--delay 0``。有 ``--set``、``--while-stopped``、跳过空闲闸门或强制带忙重启的情况沿用原流程。``--check`` 只验证请求，不能证明主库可提前检查。

|``--prepare-reads``|行为|
|---|---|
|``off``（默认）|不启动帮助进程，沿用原有数据库检查。旧版记录缺少此参数也按关闭处理。|
|``auto``|仅在显式指定、``--if-busy abort`` 确认空闲、运行包已安装帮助进程时评估。先检查资源，压力超限或预算无法确认就取消，保留旧服务。通过后再看 WAL，非空时走原生流程，空时尝试准备。旧包无助手时走原生流程。|
|``required``|必须成功准备后才可停机。WAL 非空时取消，避免隐含写盘。|
|``checkpoint``|在 ``required`` 之前，允许单独对现有、至多 64 MiB 的非空 WAL 执行一次原生物理检查点。正常事务仍可提交。读者占用、未写完、超时、身份漂移均会取消。操作可能写入数据库文件，不修改业务记录。|
|``scans``|仅交接工作区、转录与规范会话键的检查结果。清理、清单与分配核对保留原生读取。|
|``shadow``|仅限隔离实例。原生业务读取仍执行，记录对照。零长度 WAL 的关闭检查点仍须验证。|

仅在显式 ``checkpoint``、``--if-busy abort`` 且已有非空 WAL 不超过 64 MiB 时，准备前的空闲检查才可能等待被动健康更新。连接 Gateway 时已有的健康摘要会读会话表。先等同一连接的健康版本前进，最多使用空闲检查剩余预算中的 6 秒，避免与后续检查点争用。没有版本、超时、等到事件三种情况都会重新查询当前 Worker、定时任务、传输状态和消息分发记录。不追加健康请求，不记录事件内容。``passiveHealth`` 只记录这一步的结果和时长。能否检查点仍以 SQLite 实际返回为准，遇忙不重试。

仅在准备模式检查系统余量。可用内存不足 1 GiB、最近 1 分钟的系统负载达到主机逻辑 CPU 数的 3 倍，或可用的压力指标中最近 10 秒完全阻塞的内存比例达到 1% 或 I/O 比例达到 10%，都取消准备，保留旧服务。负载阈值用于避开严重争用，不能预测切换耗时。收到交接确认后再查一次余量和文件变动。原生紧急恢复、已停机后的拉起和回滚不加这道检查。

如果旧进程已经开启状态库预读，且符合条件的状态库仅因内存余量不足而跳过预读，显式 `required` 或 `checkpoint` 可以在确认旧服务停止后再试一次。文件须大于 1 GiB 且不超过 2 GiB。只复用相同的低优先级帮助进程。双方须事先协商，旧协议不发送新指令。停止后重查系统余量、压力与负载，要求可用内存至少等于文件大小的两倍加 1 GiB。帮助进程复查路径、所有者、权限、同一文件及进程预算，每 64 MiB 复查，超过 10 秒停止发出下一批读请求。交接确认超过 30 秒不再请求。控制器只发送一次非阻塞指令。`readPreparation.postStopReadRequested` 仅代表已发出请求，不能当成预读完成。进程启动、原生完整性与外键检查、回滚和回执都不等待预读，也不以它作为授权。

每次最多准备一次，最多 600 秒，独立于空闲等待时限。准备期间仍可收发消息。有新写入、内存或 I/O 压力、版本变化或准备失败会中止。完成后沿用同一个分发跟踪器再查空闲。仍忙返回 ``busy-aborted``，其他准备失败返回 ``preparation-aborted``，两者均不进入重启冷却期。停机后如有任何证据失效，继续正常恢复并重新读取所需数据，耗时可能超过目标。每个进程仍独立校验共享状态库，DB91 的检查和撤销条件均不变。

若 systemd 停机后仍有主进程或同组进程，控制器保留原来的停止未完成状态，不重复启动。若所有进程已退出但单元进入 `failed`，回执保留 `failedStopObserved` 和异常退出告警。新进程仍按原生路径恢复。此时 `outcome=ok` 仅表示已恢复，不能当作一次正常重启。已经确认过的本轮准备结果会在启动新进程前撤销，`readPreparation.discarded=unit-failed` 优先于历史字段 `armed`。核对上一次退出原因与新进程的实际校验记录后再判断可用性。

只有指定 ``--session-key``、准备成功、已收到本轮启动确认且后台池仍在预热时，才短暂延后脚本自己的自动唤醒。首份回执和默认的新消息路径不等。帮助进程最多发出两个单字节提示，表示已经向不同的 Worker 提供会话键校验结果。提示只用于安排唤醒。没有收到提示也会继续，至多额外等 8 秒，且到发出停机请求后第 30 秒或交接失效时就停止等待。服务本身超过 30 秒才恢复时不再加等。主库变化、进程丢失或管道错误会提前结束等待。查看 ``wakeReadWaitMs`` 与 ``workerReadOffers`` 了解这一步，二者都不能证明校验被消费或 Worker 已就绪。

可选参数 ``--sequence-worker-turn`` 默认关闭，只用于显式 ``required`` 或 ``checkpoint``。要求旧服务两次空闲检查都显示后台池就绪、最小容量为两槽并有两个不同槽位号及进程号的在岗 Worker。若不满足，停服前取消。只有本轮 Gateway 实际采用同版会话键的校验结果，才可能在第一条消息进入正式会话查询之前短暂等待。消息必须是直接私聊，按现有模型选择逻辑明确使用 ``vlab-worker``。不明确、群聊、原生命令、停止请求、内部传递、已有运行和其他路由都不等。路由预判仅供调度。对使用原生入站记录、回写同一会话最近路由的普通渠道消息，在记录会话元数据和最近路由前做一次判断。直接进入回复分发的消息在取得原有排队凭证后判断。两处共用同一次机会。等待期间不持有数据库事务。仍由原函数记录，实际分发时重新读取、判权和路由。第二条抵达时解除等待。同时到达的原生记录按调用次序从同一个已解除的等待继续，不再开启计时器。原请求中止、帮助进程退出、管道出错、两份读取提示均已给出时也结束等待。最多等待 6 秒，交接确认后第 30 秒截止。两次提示后给接收端约 150 毫秒复核，仍受上述等待上限约束。计时器会受事件循环阻塞影响。提示不能作为通过校验、Worker 就绪或发出回复的凭据。关闭该参数无需持久化配置。

用 ``sudo v-self-restart --status ID`` 查看该次记录。``readPreparation.ms`` 包含可选的 ``readCheckpoint.ms``，不含等待空闲和最后的复验。``stopMs`` 为停机本身，``gatewayAfterStopMs`` 已包含停机，不能重复相加。``workerObservedAfterStopMs`` 是同一启动编号下首次观测到容量达标的上界。``workerPrewarm`` 对在岗槽位和进程号逐个核对，会话存储、会话键与技能快照都通过才记为 ``verified``。``deferred`` 表示推迟到实际回合，缺失或矛盾证据记为 ``unknown``。后台池可能在第一份回执之后才有这些字段。飞书可回复还需核实真实接收、分发和对方看见回复。

``outcome=ok`` 表示 Gateway 已就绪。脚本不发送探测消息，``visibleReply=not-verified`` 表示需要另查对方收到的答案。第一份回执保留在 ``workerPool``。在线助手仍在且后台池第一次为 warming 时，在发回执和发起原有唤醒后最多再观察 30 秒，同时受交接 90 秒时限约束。只更新本地状态记录。复查到同一代容量或异常状态时，另存 ``workerObserved`` 和 ``workerCheckedAfterStopMs``。早期预热数字移至 ``workerPrewarmAtReady``，当前预热只认新一次观测。容量达标仍可能有预热警告。

``workerObservationEnd`` 与 ``workerObservationEndedAfterStopMs`` 分别记录后续观察结束的原因及时间。若报告 retrying、degraded、closed、容量不足、换代、超时、助手退出或查询异常，需要单独复查。只有 capacity-observed 才代表后续观测到容量达标。观察结束后才出现的状态变化不在这份回执内。

## 它做什么（按顺序）

1. 请求阶段：每个 `--set` 先跑 `openclaw config set --dry-run`，有一个不通过就退出码 3，什么都不改。`--while-stopped` 的可执行文件找不到就退出码 2。同一时间只允许一次重启；距离上次结束不到 10 分钟的，必须加 `--force`。
2. 等 `--delay` 秒（默认 30 秒），让 V 把这一轮的回复发完。
3. **空闲闸门**：等 V 空闲（下一节），再跑一遍 dry-run；dry-run 花了几秒，所以再看一眼是否仍空闲，不空闲就继续等。
4. `systemctl stop`。
5. 有 `--set` 或 `--while-stopped` 时，先备份两份配置：`openclaw.json` 和 worker 自己那份 `experiments/agent-worker-isolation-v1/worker-openclaw.json`（各自旁边的 `.bak-self-restart-<ID>`，属主不变）。然后在 Gateway 停止期间用 CLI 写入 `--set`，再跑 `--while-stopped`。写在运行中的 Gateway 上会触发热重载，甚至触发需要重启的键自动重启，所以一定等它停了再写。
6. 清理 Codex app-server 的旧登记：只删 parent 和 child 两个进程都已经不在的行。没有这一步，重启后第一次 Codex 回合会报 `Cannot reap registered Codex process`。
7. `systemctl start`，等这次启动的日志里出现 `[gateway] ready`（最多 20 分钟）。systemd 自动重启过（崩溃循环）就立刻判为失败。
8. **重启后核对**（下一节）：stream cron、worker 池、启动后日志里的已知错误。
9. 失败时：恢复两份配置备份，再启动一次。结果记为 `rolled-back`，或者 `down`（需要人工处理）。
10. 结果绕开 Gateway，直接发到 `--chat` 群（复用 sentinel 的飞书通道）；没给 `--chat` 时，只有失败或有告警才发到 sentinel 的告警群。再用 `openclaw agent --session-key ... --deliver` 唤醒发起的那个会话，把结果和 `--then` 交给它。

## 空闲闸门

`--delay` 之后、停服之前检查，五条都满足才算空闲，每 15 秒查一次：

| 条件 | 怎么查 |
|---|---|
| worker 池没有在跑或排队的回合 | RPC `vlab.workers.status`：各 worker 的 `active`（不含发起方自己的会话）、`queued`，加上池子的 `pending` |
| 没有在跑的 cron 回合 | RPC `cron.list`（分页拿全）：`state.runningAtMs` 有值的任务。stream 型任务的常驻 watcher 只有 `streamStatus: running`，不算忙；它随重启自动拉起，重启后单独核对 |
| 没有在跑的会话协作回合 | RPC `vrelay.list({active: true})`（v-session-relay 插件，见 `docs/inter-session/design.md` §2.b、§6.6）：`counts.running`，即目标回合正在开跑或在跑的请求；目标就是发起方自己会话的那一项不计入，但扣掉它之后不会少于列表里其他会话处于 `starting`/`running` 的项数。排队中、等子请求或后台收尾的不算忙，重启后插件会重新排队。忙时原因写「会话协作有 N 个回合在跑」 |
| 已观察到的飞书分发均已完成 | 首次按当前 Gateway 的 systemd InvocationID 过滤保留的分发、回执与入站日志，后续读取至少最近 4 分钟的重叠窗口，用 `[firsttext-e2e.1]` 的 `sessionKey` 和 `dispatcherAtMs` 配对。只认同会话且日志在分发时间后 1 秒内的唯一匹配。无会话标识的 `dispatch complete` 不抵消其他回合 |
| 最后一条入站消息已超过 90 秒 | journal 里最后一条 `received message` / `dispatching to agent` |

同一次等待中，已看到的未完成分发即使滑出 4 分钟窗口也继续算忙，包括配置复验期间。记录只存在重启工具内存里。同会话的多条分发在一秒容差内重叠时，保留每条回执当时已看到的候选起点。后续独立回执唯一匹配后，逐次复核剩余候选，始终只消去唯一匹配。每个会话与 dispatcherAtMs 的组合只使用一次，重复入日志也不增加完成次数。缺少完成记录、时间差过大或仍然匹配不唯一时可能多等，超时沿用下方策略。首次检查能识别早于 4 分钟的分发。更早的进程不会影响本次判断。日志轮转前已被清除的记录仍无法追溯，失败或跳过的分发若缺少配对回执也可能阻止发布。读取失败或检查期间进程更换会放弃此次操作。发版请用 `--if-busy abort`。

查询用 `scripts/v-self-restart-gateway.mjs`（装在 `/opt/v-sentinel/self-restart-gateway.mjs`）：只读，用正在运行的 Gateway 自己的 `dist/plugin-sdk/gateway-runtime.js` 里的 GatewayClient，以 `operator.read` 连接；node、core 目录、端口都从 Gateway 主进程的命令行取，token 是配置里的 `gateway.auth.token`，其中的 `${VAR}` 用 Gateway 进程环境展开。这和 2026-10-17 V 上手写的 busy-probe 是同一套做法。

**发起方自己不算忙**：`--delay` 本来就是留给发起方说完话的，闸门只在 delay 之后检查；发起方会话（`--session-key`）在 worker 里的回合不计入；它所在的群/私聊在**请求之前**的入站和分发日志也不计入（请求之后这个群里再来的新消息照样算忙）。没有 `--session-key` 的重启（监控、发版）不做任何排除。

查询失败（Gateway 不回 RPC）算忙。Gateway 没有 worker 池插件（`unknown method`）时这一条视为没有 worker 回合。没装 v-session-relay 插件时 `vrelay.list` 未注册；Gateway 先查权限再找方法，只读连接收到的是 `missing scope: operator.admin`（或 `unknown method`），这两种都视为没有协作回合；旧版查询脚本没有 `relay` 这一项时也一样。Gateway 根本没在运行就直接算空闲。

等不到空闲时：`wait-then-proceed`（默认）照常重启，并在通知里告警「等了 N 秒仍在忙（原因），照常重启」；`abort` 什么都不改，结果 `busy-aborted`。V 自己发起的重启默认最多多等 5 分钟。

为什么要做进来：2026-10-17 04:13 一次重启只看了整体负载，打断了 Tianyi 刚发的一轮（转录停在工具结果上，没有续跑，只能重发）。之前每次重启前都是监控 session 手写等待脚本检查，口径各不相同。另外 `lab/shared/lifecycle.mjs` 的 `acquireIdleFence` 用的是 Gateway 的 `gateway.suspend.prepare` 排空，而 Gateway 把常驻的 stream watcher（GrokBot 双向桥）算成在跑的 cron，排空永远到不了，45 秒后放弃，期间不接新任务。这个工具不走那个排空，自己按上面四条判断。

## 停服期间命令（`--while-stopped`）

给必须在 Gateway 停着时改配置的操作用，例如激活脚本。

- 以 root 通过 `/bin/sh -c` 执行，环境里有 `V_SELF_RESTART_RUN_ID`、`V_SELF_RESTART_CONFIG`、`V_SELF_RESTART_WORKER_CONFIG`。
- 执行前两份配置都已备份。执行后，root 写文件时换了 inode 导致属主或权限变了的，按备份时的属主和权限改回去（Gateway 以 openclaw 用户运行，读不了 root 的 0600 文件）。
- 然后两份配置都要过 JSON 解析和 `openclaw config validate`（以服务用户、分别指定 `OPENCLAW_CONFIG_PATH`）。校验器自己超时不算失败，交给启动就绪判断。
- 命令退出码非 0、超时、配置校验不过、或者 Gateway 起不来：两份配置按字节恢复，再按原配置启动，结果 `rolled-back`。命令失败时 Gateway 不会先在改了一半的配置上启动。
- 记录里有 `whileStoppedResult`：命令原文、退出码、是否超时、耗时、stdout/stderr 末尾 1500 字节。通知里写命令和退出码。
- **只回滚这两份配置**。命令改的其他文件（插件代码、dist 补丁）不会回滚，命令自己要保证这些改动可以重复执行、或者在旧配置下无害。

## 重启后核对

就绪之后，在 `--settle-timeout`（默认 180 秒）内每 5 秒查一次，直到全部满足：

- 所有 enabled 的 stream cron 都回到 `streamStatus: running`；重启前在跑、重启后不见了或被停用的也算没恢复。
- 前台 Worker 池至少有 `minWorkers` 个就绪且未退役的进程，池处于开放状态。仅在运行中的插件通过 `vlab.workers.status` 明确返回 `startupMode=background-vds` 和已知阶段时，停止等待 Worker 容量。未知阶段、旧插件或查询失败沿用原判断。

`workerPool` 保留实际计数和自身的 `ok`。后台模式下 `warming` 显示为启动中，`retrying`、`degraded` 和 `closed` 会告警。它们不延长主流程，仍然检查 stream cron。这个快照只说明当时的备用容量，不证明 VDS 真正回包或后续补位成功。重启前的在途和排队保护保持原样。

然后统计这次启动（同一个 InvocationID）以来日志里的已知错误：`Cannot reap registered Codex process`、`InvalidConfigError`、`restart recovery claim changed`、`Worker stream acknowledgement timed out`（stream-ack）、`Cannot inspect Codex processes`、`is rebuilding`，以及 `"stage":"pool-ready"` 的 worker 数。

这些都写进记录和飞书通知。有任何一项不对，结果仍是 `ok`（Gateway 已就绪），但 `outcomeText` 写「有 N 项告警」，通知里逐条以 ⚠️ 列出，例如「⚠️ stream cron 没有恢复：GrokBot｜群内双向桥 v2（stopped）」。

## 给 V 的规则（写进工作区 TOOLS.md）

- 需要重启 Gateway 时（插件代码更新、`plugins.*` / `gateway.*` 改动、环境变量、核心补丁），只用 `sudo v-self-restart`。不要走 openclaw 工具 / system agent 的审批，也不要自己 `systemctl`。
- 授权：Tianyi 在对话里明确说「重启」「上线」，就算授权；`--requested-by` 里写清楚是谁、在哪个群、什么时间说的。
- 调用完立刻用一句话收尾（例如「30 秒后重启，回来接着做」），不要再开新的工具调用；Gateway 停的时候这一轮会被中断。
- 新插件加新配置键：放在同一次 `--set` 里一起提交，它会在停机期间写入，不要先单独改配置。

## 安装与验收

- 安装：`scripts/install-v-self-restart.sh v`（装到 `/opt/v-sentinel/self-restart.py` 和 `/opt/v-sentinel/self-restart-gateway.mjs`，链接到 `/usr/local/sbin/v-self-restart`，最后跑一次 `--check`）。
- 安装器先核对两个上传文件的 SHA-256。在受控目录内准备整对程序，保留上一对，先验证新版本，再切换 `.self-restart-current`。已有的两个入口和 CLI 均指向同一个版本目录。控制器向 systemd 提交任务时使用已经解析出的程序路径。新版本验证失败会回到上一对，首次安装失败时移除本次创建的入口。不要逐件覆盖文件。若旧文件缺一个、权限异常、别名不匹配、正在安装或 `--check` 未通过，先检查原因。
- 安装完查看控制器与查询助手两个文件的摘要，与本次获准发行记录核对。安装器的 `--check` 无法证明 Gateway RPC 与运行包兼容。仍需在隔离实例用正式流程核对同一次启动的槽位、进程、预热、模型、工具及可见回复。不要在生产通过试重启验证。需主动回退时，在上一份已验收的控制器及助手目录里使用同一成对安装流程，并按发行流程处理运行包。保留业务库。
- 运行 `python3 tests/v-self-restart.test.py` 和 `python3 tests/v-self-restart-install.test.py` 检查控制器及安装回滚。
- VLab 演练：`lab/candidate/self-restart.plan.json`。私有 Gateway 以 systemd 单元运行，带一个常驻 stream cron，覆盖七个场景：A 改配置、清理 Codex 旧登记、唤醒会话；B 改动通过 dry-run 但启动失败，自动回滚；C dry-run 不通过，直接拒绝；D 有一个 cron 回合在跑，闸门等它结束再停；E `--while-stopped` 改两份配置成功；F `--while-stopped` 改了两份配置后失败，按字节恢复；G `--if-busy abort` 碰到忙碌直接放弃。每次重启后都核对 stream 回到 running。

## 演练结果（2026-10-06 16:36–16:38 CST，VLab candidate `candidate-5aae9249`）

私有 Gateway 以 runtime unit 文件运行（Restart=always，与 V 相同）：

| 场景 | 结果 |
|---|---|
| A 改 `messages.ackReaction` + 预埋一行 Codex 旧登记 + 唤醒会话 | 成功。从 stop 到 ready 30 秒，PID 换新，配置已写入，旧登记被删，唤醒那一轮跑完并回复（candidate 没有渠道，`--deliver` 被拒后改为不投递唤醒） |
| B 打开 TLS 但证书不存在（dry-run 能过，启动起不来） | 20 秒内发现 systemd 自动重启过，判为失败，配置按字节恢复，再启动 30 秒就绪，结果为 `rolled-back` |
| C 写一个不存在的键 | 请求阶段 dry-run 不通过，退出码 3，Gateway 的 PID 没变 |

演练前几轮发现并已修复的问题：日志带颜色码时匹配不到 `[gateway] ready`；请求的 stdout 里混进了日志行；Gateway 不能投递时整次唤醒都被拒。

## 演练结果（2026-10-17 23:03–23:10 CST，VLab candidate `candidate-f65c5797`）

空闲闸门、停服期间命令、重启后核对上线前的演练。私有 Gateway（runtime `disk-budget-stall-20261017`）带一个常驻 stream cron（`sh -c 'while true; do sleep 20; done'`，match 模式），和 V 的 GrokBot 双向桥同形。忙碌用一个 `sleep 75` 的 command 型 cron 回合模拟。

| 场景 | 结果 |
|---|---|
| A 改配置 + Codex 旧登记 + 唤醒 | `ok`，闸门 2 秒判空闲（stream 没被算忙），35 秒就绪，stream 1/1 回到 running |
| B dry-run 能过、启动起不来 | `rolled-back`，配置按字节恢复，stream 1/1 |
| C dry-run 不通过 | 退出码 3，PID 不变 |
| D cron 回合在跑 | 闸门记下「cron 回合在跑」，等了 84 秒（查 6 次），那个回合 75.0 秒正常跑完（`ok`）后才停服；`ok`，stream 1/1 |
| E `--while-stopped` 改两份配置 | 退出码 0，两份配置都生效并通过 `config validate`；命令用 rename 写文件把权限变成 0644，工具按备份改回 0600；`ok`，stream 1/1 |
| F `--while-stopped` 改了两份配置后退出 7 | `rolled-back`，两份配置按字节恢复，没有在改了一半的配置上启动，stream 1/1 |
| G `--if-busy abort --idle-timeout 20`，cron 回合在跑 | `busy-aborted`，21 秒后放弃，PID 和配置都没变 |

当天 VLab 数据盘只剩 1.8 GB，放不下一份 1.7 GB 的 candidate 副本，所以这次用的是把 runner 的工作目录改到系统盘的副本（其余逻辑与 `lab/candidate/runner.mjs` 相同），跑完已删除。

**还没验证的**：V 上的真实空闲判断（飞书日志行、多 worker、发起方会话排除）只在单元测试里覆盖，候选里没有渠道。V 上真实飞书群的 `--deliver` 投递，以及 sentinel 直发群消息。这两项留到上 V 时第一次真实使用时验收。
