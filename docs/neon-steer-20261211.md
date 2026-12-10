# /neon 插话（steer）现状与修复（2026-12-11）

## 结论

/neon 的插话**部分能用**：

- 消息不会丢，也不会打断当前这一轮。core 判定为 steer（Gateway 日志里有 `steer queued into the live turn`），插件把它写进常驻 agy 进程。
- **模型要等当前这轮全部做完、写完答复之后才看得到插话。** agy 1.5.x 在 stream-json 模式下把运行中收到的输入排成紧接着的下一轮。/vcc 和 /vcodex 会在下一个工具边界读到插话。
- **修复前还有一个会丢工作的缺陷（本 PR 已修）。** 插话那一轮开始干活后，插件只给它 120 s，到点就结束 OpenClaw 回合并重启 agy。12-10 两次真实插话都在做到一半时被杀，用户没有收到任何说明。

## 证据（生产 V，群 oc_def70f3a，agy 会话 2879f253）

12-10 以来只有 3 次 /neon 插话，`[v-antigravity] steer queued`：

| 插话 | 第一轮答完 | agy 吃进插话（transcript USER_INPUT） | 结局 |
|---|---|---|---|
| 19:00:56「首页图可以重做哦 要更震撼」 | 19:12:52（第 148 步「V2 已经重做并发布上线」） | 第 149 步，19:12:52 | 19:14:52 插件计时器到点（正好 120 s），结束回合并重启 agy。重做首页图做到第 159 步被杀。下一条消息时，agy 收到「All your subagents and background tasks have been stopped due to server restart」 |
| 21:40:09「然后暗的时候 要很暗 接近就是一个人影」 | 21:47:09（第 422 步） | 第 423 步，21:47:22 | 21:49:22 同样被杀，部署命令 task-436 还在后台。22:25 Tianyi 又提了一次「灯全部关掉还要更暗」 |
| 01:53:12「做的时候注意把进度说说」 | 01:56:40（第 903 步「V11 第二页……已上线」） | 第 904 步 | 插话那轮只回一句话，18 s 结束，没被杀。模型的回答是「记下了，刚才这轮闷头做到上线确实没在群里中途同步进展」：插话在整轮做完后才被看到 |

## agy 能不能在一轮中途接收用户输入（VLab，agy 1.5.18 实测）

场景都一样：先让模型跑 `sleep 25 && echo PHASE1`，再跑 `echo PHASE2`；第 9–10 s 插话「再跑 `echo STEERED`，回复里带 KIWI」。

| 接法 | 模型什么时候看到插话 | 结果数 |
|---|---|---|
| stream-json stdin（现状） | 第 40.5 s，第一个 result 之后（user_input 第 8 步） | 2 |
| stream-json + `--settings '{"queuedMessages":"send-immediately"}'` | 同上，设置对 stream-json 不生效 | 2 |
| 往会话信箱 `brain/<conv>/.system_generated/messages/` 直接写消息文件（纯文本，或照 ACP 的 stepPayload 编码） | 一直没有被读到。信箱在 agy 进程内，文件只用于持久化 | 1（插话丢失） |
| **`agy acp`，运行中再发一个 `session/prompt`** | **第 26.3 s，命令还在跑时模型就回应「等第一条命令结束后跑 PHASE2 和 STEERED」**。第一个 prompt 立即以 end_turn 结束，后续步骤都归到第二个 prompt | 1 |
| stream-json，后台命令堵住流时插话（第 12 s） | 后台命令 45 s 结束、第一个 result 出来后（48.3 s） | 2 |

所以 agy 1.5.x 只有 ACP 能做到「在当前步骤之后读到插话」。ACP 用的也是这个信箱：插话以 `sender:"user"`、`MESSAGE_PRIORITY_HIGH` 投递，和后台任务完成通知走同一条通道。另外，ACP 的输出不按步骤顺序堵塞：命令还在跑时，文字就已经发出来了。

## 和其他 runtime 对比

| | /neon（agy stream-json） | /vcc（Claude Code，Agent SDK 常驻） | /vcodex（Codex app-server） |
|---|---|---|---|
| core 走 steer 还是排队 | steer（`messageInjection` → `queueMessage`） | steer（同一条 core 路径，#561） | steer（`turn/steer`） |
| 模型什么时候看到插话 | 当前这一轮答完以后，作为紧接着的下一轮 | 下一个工具边界，同一轮吸收（11/06 V 实测，一个结果）；只有在写最终答复时插话，才会变成下一轮 | 立刻进入进行中的 turn（app-server 原生 `turn/steer`，500 ms 去抖批量） |
| 回复 | 同一条回复里有两段答复（两个 result 由 core 拼接） | 一条 | 一条 |
| 插话那一轮做得久 | 修复前 120 s 被杀并重启；修复后跑到它自己的 result | 60 s 计时器同样只在插话没被吃进时才有意义；吃进后的那一轮也会被这个计时器截断（实现同源，但 Claude 多在工具边界吸收，很少触发） | 不适用 |
| 后台命令堵住时插话 | agy 要等后台任务结束才处理队列；#787 插件收尾重启时插话会丢，修复后在回复里点名请用户重发 | 后台任务不挡 | 不挡 |

## 本 PR 的修改（只改插件）

- 插件按 agy 实际开了几轮来结束 OpenClaw 回合：提示 1 轮，每吃进一条插话加 1 轮。等到最后一轮的 result 才结束，不再用计时器截断已经开始的插话轮。
- 120 s 计时器只管「result 之后 agy 一直没吃进插话」这种情况。到点后，在回复里列出没处理的插话，请用户重发，再重启 agy。
- 插话轮进行中可以继续插话，会排在后面，仍然在同一个 OpenClaw 回合里。
- #787 的后台命令收尾（重启 agy）时，如果还有没吃进的插话，在收尾说明后面点名这些插话，请用户重发。
- 日志新增 `steer taken up by agy`、`steer not taken up … restarting agy`；入队日志标出是不是在 result 之后才到。

单元测试：`tests/v-antigravity.test.mjs` 新增 4 个（长插话轮、插话轮中再插话、agy 没吃进的插话、后台命令收尾时的插话）。这 4 个在修复前的代码上全部失败，修复后 25/25 通过。

VLab candidate：`lab/candidate/neon-steer.plan.json`（`STEER_PROBE=1`）。真实 OpenClaw + agy 1.5.18：主任务 `sleep 20` 后答 MAIN-DONE；第 8 s 插话，让模型再跑 `sleep 150` 并等它结束，然后回 STEER_DONE。

| | 修复前（dev e0647c2e，candidate 80c52939） | 修复后（candidate 43f874f3） |
|---|---|---|
| 最终回复 | 只有 `MAIN-DONE` | `MAIN-DONE\nSTEER_DONE STEER_WORK_DONE` |
| OpenClaw 回合 | 167 s 结束：第一个 result 在 46.8 s，再过 120 s 被计时器结束 | 240 s 结束：插话轮跑到 `sleep 150` 完成、作答为止 |
| agy 进程 | 被重启（下一轮 process start 共 2 次） | 同一个进程接着服务下一轮（共 1 次） |
| 日志 | 只有 `steer queued` | `steer queued` → `steer taken up by agy` |

复现了 12-10 V 上的情况：修复前，插话要做的事做到一半就被丢掉，用户只收到第一段答复。

## 没做的：真正的中途插话

要让 /neon 像 /vcc、/vcodex 那样在当前步骤后读到插话，需要把插件从 `agy --input-format stream-json` 换成 `agy acp`（JSON-RPC）。好处还有一个：ACP 的输出不会被后台命令堵住，#787 的 transcript 补读可以去掉。代价是 runtime.js 的进程管理、事件翻译、续接（`session/load`/`session/resume`）和 MCP 配置都要重写并重新验收，属于单独的一项工作。
