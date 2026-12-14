# 飞书群长回合挡住新消息（feishu-lane-release-v1）：2026-12-14 CST

V 在飞书群里跑一个长回合时，同一个群的新消息会在入口卡 3–6 分钟。排队超过 5 分钟的消息会被判
handler-timeout 并重投，而重投又被当成「处理中」丢掉，消息就这样丢了。本文记录根因、影响面、修复和
VLab candidate 的前后对比。所有数据来自 V 的 journald 和只读打开的库，没有在 V 上做实验。

## 1. 根因

链路：飞书 WS → durable ingress（spool + 认领）→ 按 `chat:<oc_id>` 串行的 lane → handler（去抖 1000 ms、
顺序队列）→ 回复队列（`messages.queue.mode = steer`）→ agent 回合 → 回复。

1. **排队的消息一直占着 lane。** core `ingress-drain-DnD8A5M1.js:762` 的 `deferredLaneOccupancy`
   默认是 `"hold"`：一条消息被回复队列排成 followup（deferred）以后，继续占着它所在群的 lane，直到它被
   adopt，也就是**它自己的 followup 回合开始**。Telegram 和 Slack 都显式传了 `"release"`，飞书插件
   （V 的 `monitor.account-WFdlCDhR.js`，`createFeishuDurableIngress` 的 `drain` 选项）没有传。
   于是长回合期间，这个群后面的每条消息都卡在 ingress 门口，连 handler 都进不去。上游已经修了：
   openclaw `2f504abebdd fix(feishu): acknowledge followups during active work (#188100)`。
2. **每次只放进一条，间隔 10–20 秒。** lane 恰好在上一条排队消息的 followup 回合开始时放行。下一条
   消息被认领时，正好赶上这个新回合的启动窗口（V 上 5–26 秒）。这时还没有可注入的回合，steer 退回
   followup（`agent-runner.runtime-CAdsMsQt.js:7919` runActiveReplySteer，`queue-CsUB-_ct.js:240`
   parkSteerCandidate），于是它又占住 lane 一整轮。steer 候选有前驱链：一条退回以后，同一轮后面的也都
   退回，这是为了保证顺序。每个 followup 回合只回一句话，10–20 秒就结束，所以消息之间间隔 10–20 秒。
3. **replies=0 不是没回。** handler 把消息交给回复队列后就结束了，`[firsttext-e2e.1]` 里
   `finalCount=0`，因为回复是 followup runner 发的。会话记录（agent 库 `transcript_events`）里每条排队
   消息都有自己的一轮和回复。用户看到的是说一句、等一轮。
4. **丢消息。** 排队的认领只有在 followup admission 发现正在跑的回合时才发一次 `onDeferredHeartbeat`。
   之后 5 分钟没有心跳，看门狗（`DEFAULT_INGRESS_ADOPTION_STALL_MS = 3e5`，`ingress-drain:860`）就会
   中止它，spool 释放并重投。但飞书 dedupe 的处理中认领只在 `onAbandoned` 时释放，看门狗这条路径不走
   `onAbandoned`。所以重投时日志是 `dropping inflight event for message om_…`，spool 行随后标记为
   completed，这条消息再也进不了 agent。

### 2026-12-14 客户群 oc_4b0cdddd（/vds：codex + deepseek-flash）

| 发送 | handler 收到 | 等待 |
|---|---|---|
| 15:14:44 | 15:15:01 | 17 s |
| 15:14:50 | 15:15:22 | 32 s |
| 15:14:57 | 15:18:56 | 4 min |
| 15:15:00 | 15:19:10 | 4 min 10 s |
| 15:15:52 | 15:19:19 | 3 min 27 s |
| 15:16:01 | 15:19:38 | 3 min 37 s |
| 15:16:06 | 15:19:59 | 3 min 53 s |
| 15:16:16 | 15:22:36 | 6 min 20 s |
| 15:16:24 | 15:27:38 | 11 min 14 s |

15:27:37 和 15:32:39 各有一次 handler-timeout，接着是「keeping for retry」，再接着是
`dropping inflight event`，两条对应的 spool 行都标成了 completed。这两条消息（一条 15:22 收到，一条
15:27 收到）在会话记录里都不存在：丢了。

## 2. 影响面（V journald，2026-12-01 至 12-14 约 16:00）

lane 机制在 ingress 层，跟 harness 无关。群聊和私聊都受影响。

| 日期 | 消息数 | 等待 > 60 s | > 180 s | > 300 s | 最长等待 s | 看门狗中止 |
|---|---|---|---|---|---|---|
| 12-04 | 909 | 15 | 7 | 3 | 25516 | 6 |
| 12-05 | 97 | 0 | 0 | 0 | – | 0 |
| 12-06 | 132 | 0 | 0 | 0 | – | 0 |
| 12-07 | 1024 | 34 | 25 | 24 | 5633 | 1 |
| 12-08 | 1045 | 23 | 12 | 12 | 25524 | 3 |
| 12-09 | 1218 | 19 | 6 | 6 | 761 | 2 |
| 12-10 | 1400 | 67 | 54 | 43 | 2103 | 11 |
| 12-11 | 1298 | 71 | 54 | 49 | 1651 | 4 |
| 12-12 | 103 | 0 | 0 | 0 | – | 0 |
| 12-13 | 38 | 0 | 0 | 0 | – | 0 |
| 12-14 | 468 | 19 | 12 | 3 | 674 | 5 |

（统计从 12-04 开始，12-01 至 12-03 没有可比的记录。最长等待约 2.5 万秒的两天，原因没有单独核对。）

- 等待 > 60 s 的消息按会话类型和 harness 分：群聊 codex/vds 214 条，私聊 codex/vds 25 条，群聊
  claude-cli 7 条，私聊 claude-cli 2 条。这段时间日志里没有走 worker harness 的长回合，但机制与 harness
  无关，worker 回合一样会触发。
- 最严重的会话：oc_102afdb8，12-10 和 12-11 每天各有 51 条等待超过 180 秒。
- 12-04 以来，看门狗中止之后紧接着出现 inflight 丢弃的共有 **32 对**，分布在 12-04（6）、12-07（1）、
  12-08（3）、12-09（2）、12-10（11）、12-11（4）、12-14（5）。其中 **29 条消息在会话记录里找不到，
  判为丢失**。剩下 3 条找到了，可能是去抖合并后被别的 id 带进去的。所以 29 是上限估计，因为按 id
  核对时，合并进别的消息的也会被算成丢失。

## 3. 修复

只改飞书插件 `dist/monitor.account-WFdlCDhR.js`（V 字节 `1058bb83…` = versa:9d4e383b30c），
源码在 vegekyd-sys/openclaw-versa `versa/port-feishu-lane-release-20261214` @ `54feffbf05e`。

1. `drain` 传 `deferredLaneOccupancy: "release"`（Telegram、Slack 和上游都是这样）：排队的消息只
   释放 lane，认领本身和它在回复队列里的位置保持不变。`deliver` 要等回复管线给出结论（已排队、已
   adopt 或已放弃）才返回，所以去抖缓冲期间不算交接。
2. 排队期间每 `adoptionStall/3`（100 秒）发一次 `onDeferredHeartbeat`，直到它被 adopt、放弃、失败、
   取消或中止为止，最长 2 小时。长回合后面排队的消息不会再被看门狗判超时、重投、丢掉。
3. 交接前被中止的认领会走 `onAbandoned`。handler 在中止时交还 dedupe 认领，所以重投会被正常处理，
   而不是被当成 inflight 丢掉。
4. 排队的消息加一个 `OnIt` 表情作为回执，用户马上能看到 V 收到了。环境变量
   `OPENCLAW_FEISHU_QUEUED_ACK_EMOJI` 可以换表情，设成 `off` 就关掉。

测试：`lab/feishu-lane-release.test.mjs`（9 项，跑在构建出的字节上），versa
`extensions/feishu/src/feishu-ingress.lane-release.test.ts`（6 项）加上原有的 ingress 和 handler 测试，
共 36 项。两边的测试都覆盖了「排队后被中止不会被当成未交接而放弃」。

## 4. VLab candidate 前后对比

脚本：`lab/candidate/feishu-lane-release-e2e.mjs`，计划文件：`lab/candidate/feishu-lane-release-{baseline,patched}.plan.json`
（vlab-worker）和 `lab/candidate/feishu-lane-release-vds-{baseline,patched}.plan.json`（/vds，codex runtime）。
压缩后的证据：`docs/evidence/feishu-lane-release-20261214.json`。

- **真实的部分**：
  - 私有 Gateway，跑在 candidate 配置副本上（runtime `gpt63-billing-20261212`）。
  - V 线上的飞书插件字节：baseline 是 `1058bb83`，patched 是 `7bcef043`。两者都在运行时断言了 hash。
  - 飞书 SDK、durable ingress、dedupe、handler，和 V 一样的回复队列（cap 20，飞书去抖 1000 ms）
    以及 `VLAB_FEISHU_STEER_*` 环境变量。
  - 两种 runtime 的真实回合：
    - vlab-worker 里的 deepseek-flash；
    - /vds：`deepseek/vds-deepseek-flash` + `agentRuntime=codex`，即 Codex app-server + DeepSeek Flash，
      也就是 12-14 客户群用的那条路径（见下文「/vds」一节）。
- **假的部分**：飞书服务端，跑在 127.0.0.1 上（REST 加 pbbp2 WebSocket）。没有用任何真实飞书凭据，
  也没有发出任何真实消息。
- **场景**：在一个群里，L0 让 V 用 exec 前台执行 `sleep N`。1.5 秒后发 L1，它正好落在回合启动窗口里，
  和 V 上的情况一样。之后每隔 20 秒发一条 L2、L3、L4，这时 L0 还在跑。
- **队列模式**：用 `followup`，因为 V 12-14 的会话记录里一条 steer 都没有，每条排队消息都是自己单独
  一轮。用 V 配置的 `steer` 模式时，worker 回合会把消息 steer 进正在跑的那一轮，L0 的长回合就被提前
  结束了，场景复现不出来。所以 steer 模式只单独跑了一次，作为参照。

「收到」= handler 收到消息的时间，取 V 自己的 `[firsttext-e2e.1] receivedAtMs` 减去发送时间。

### 330 秒长回合（看门狗 300 秒）

| 消息 | baseline 收到 | baseline 回执 | baseline 结果 | patched 收到 | patched 回执 | patched 结果 |
|---|---|---|---|---|---|---|
| L1（启动窗口） | 0 s，排队 | 无 | **丢失**：300 s 看门狗中止 → keeping for retry → `dropping inflight event for message om_lane_l1`，从未回复 | 0 s，排队 | OnIt 0.2 s | 回复 1 次（L0 结束后） |
| L2 | **281 s** | 无 | 回复 1 次 | 0 s | OnIt 0.1 s | 回复 1 次 |
| L3 | **293 s** | 无 | 回复 1 次 | 0 s | OnIt 0.1 s | 回复 1 次 |
| L4 | **275 s** | 无 | 回复 1 次 | 0 s | OnIt 0.2 s | 回复 1 次 |

- **baseline**（candidate-7fd2abce）：复现了 V 上看到的三个现象。L2–L4 在入口卡了 4.5–5 分钟，
  期间没有任何反应；L1 超过 5 分钟被看门狗中止，随后被当成 inflight 丢掉。
- **patched**（candidate-c10e95d7）：每条消息都马上被收下，并且立即得到 OnIt 回执。日志依次出现
  `message om_lane_lN queued behind active work; lane released, receipt OnIt`。排队超过 5 分钟的 L1
  靠心跳续命，没有被看门狗中止；inflight 丢弃 0 次；每条回复恰好 1 次，没有重复。
- 回复时间两边差不多（都在 L0 结束后 1–4 秒内依次回复）。followup 模式下，回复本来就要等当前回合
  结束。补丁改的是：消息马上被收下，用户马上看到回执，排队的消息不再丢失。

### /vds（codex runtime）330 秒长回合

和上面同一个场景，只是回合走 /vds：Codex app-server（共享 VLab 安装的 `@openclaw/codex`，带 /vds 补丁）
加 DeepSeek Flash。candidate 里给 makaron 新建了一个 codex-home，里面只有共享 VLab config.toml 里的
`[model_providers.deepseek]` 一段（`env_key = "DEEPSEEK_API_KEY"`）。没有复制 auth.json，也没有复制任何
`auth_profile_*` 表，整个过程不碰 ChatGPT 登录。

确认真的走了 Codex：两次运行的 codex-home 里都有 rollout，`session_meta.model_provider=deepseek`，
`turn_context.model=deepseek-flash`；L0 用的是 Codex 的 `exec_command` 加 `write_stdin` 等待 sleep 结束。

| 消息 | baseline 收到 | baseline 回执 | baseline 结果 | patched 收到 | patched 回执 | patched 结果 |
|---|---|---|---|---|---|---|
| L1（启动窗口） | 0 s，排队 | 无 | **丢失**：299 998 ms 看门狗中止（handler-timeout）→ keeping for retry → `dropping inflight event for message om_lane_l1`，从未回复 | 0 s，排队 | OnIt 0.1 s | 回复 1 次（L0 结束后） |
| L2 | **281.3 s** | 无 | 回复 1 次 | 0 s | OnIt 0.1 s | 回复 1 次 |
| L3 | **292.2 s** | 无 | 回复 1 次 | 0 s | OnIt 0.1 s | 回复 1 次 |
| L4 | **274.4 s** | 无 | 回复 1 次 | 0 s | OnIt 0.2 s | 回复 1 次 |

- **baseline**（candidate-8e380c78）：和 vlab-worker 的 baseline 几乎一样。L2–L4 在入口卡了 4.5–5 分钟，
  L1 被看门狗中止后当成 inflight 丢掉，日志顺序和 V 12-14 15:27:37、15:32:39 两次一致。
- **patched**（candidate-8de9e9bd）：L1–L4 都在 0 秒被收下、0.1–0.2 秒内得到 OnIt，日志依次出现
  `queued behind active work; lane released, receipt OnIt`；inflight 丢弃 0 次；L1–L4 各回复 1 次，
  没有重复。
- 两边的回复都在 L0 的「完成 L0」写进卡片后 2–6 秒内依次发出（baseline 只有 L2–L4，L1 丢了）。
- 45 秒的 /vds patched 冒烟（candidate-255e3086）结果相同：L1–L4 0 秒收下，全部回复，无丢失无重复。

### 45 秒短回合

| 消息 | baseline 收到 | patched 收到 / 回执 |
|---|---|---|
| L1 | 0 s | 0 s / OnIt |
| L2 | **27.1 s** | 0 s / OnIt |
| L3 | **8.9 s** | 0 s / OnIt |
| L4 | 0 s（L0 已结束） | 0 s（无需回执） |

### steer 模式参照（patched，45 s）

L1 落在启动窗口，被排进队列并得到 OnIt 回执，随后被 steer 进 L0 的回合。L0 卡片的最终内容是
「收到 L1」。L2–L4 到达时 L0 已经结束，各自正常回复。没有丢失，也没有重复。

### 没有覆盖的部分

- /vcodex（ChatGPT 登录的 Codex）没有单独跑。它和 /vds 是同一个 codex runtime、同一个 Codex app-server，
  区别只在模型 provider 和登录。补丁改的是 ingress 层，消息进 handler 之前就已经起作用，这时还没
  选 harness，也没碰到模型。要跑它，得把补丁 stage 到共享 VLab（重启共享 Gateway，占用唯一的 stage
  位，最后 rollback），我判断为了这一点不值得，所以没做。如果要求覆盖，可以按 `vlab.mjs test
  --message "/vcodex"` 的做法补。
- 真实飞书客户端上 OnIt 表情的显示效果没有验证。表情类型 `OnIt` 在飞书允许的列表里，机器人自己加的
  表情不会被当成入站消息。

## 5. 已知限制和后续

- 打了补丁以后，回合启动窗口里到达的第一条消息仍然会退回 followup，前驱链也会让同一轮后面的消息
  跟着退回。区别是它们会立刻被收下、立刻得到回执，而不是卡在入口。
- steer 模式下，排队的 followup 每轮只处理一条（只有 `collect` 模式会合并），所以几条排队消息会一轮
  一轮地回。可以考虑的后续：在启动窗口里短暂等待注入目标，或者把排队的几条 steer 进刚取出的那一轮。
