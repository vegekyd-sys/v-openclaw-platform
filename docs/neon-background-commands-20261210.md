# /neon 长任务被判「stopped making progress」（2026-12-10）

## 现象

12/10 18:16，飞书群 `oc_def70f3a…`（makaron，/neon）里，Tianyi 让 V 把 deck 精简成两三页的官网，用 Nano Banana 3 生图，加一个连到 v-voice public 链接的「Talk to me」按钮。18:43:04 群里只收到：

> ⚠️ This turn was interrupted because it stopped making progress. Please try again.

但网站其实已经做完并上线了。agy 自己的 transcript 显示：18:31:34 Vercel 部署成功，18:31:54 模型写完了最终答复（「第一版已经做完上线了……」）。用户没有收到这条答复。

## 根因（证据都在 V 上，只读取得）

1. **一条被转到后台的 QC 命令一直不退出。** 18:26:56 模型运行 `npm run build && node qc_render.mjs`（`WaitMsBeforeAsync=10000`），agy 把它转成后台任务 task-82（transcript 第 82 步 `RUNNING`，「Tool is running as a background task」）。这个脚本拍完 5 张截图后就不退出了（task-82.log 停在 18:27，之后没有「task-82 finished」的系统消息）。模型没有等它，改完代码后重新跑了 4 次同样的命令（task-91/96/114/128 都正常结束），然后部署、作答。
2. **agy 要等本轮所有后台任务结束才发 `result`。** agy 自带的提示让模型在启动后台命令后，要么继续做别的事，要么「告诉用户我会等它完成，然后结束这一轮」；agy 会一直等任务结束，再叫醒模型继续。task-82 永远不结束，这一轮也就永远不结束。agy 日志里，conversation stream 直到 18:43:02 收到 SIGTERM 才退出。
3. **agy 的 stream-json 按步骤顺序输出，正在跑的后台步骤会堵住后面的所有输出。** VLab 直接跑 agy 实测：后台的 `sleep 25` 把后面的 `echo Y` 和最终答复 `DONE` 扣了 21 秒，命令结束后才一次性吐出来；期间没有任何「后台任务」事件。所以 V 上从 18:27:07 起，插件和 Gateway 再也没收到任何事件：后面几十个工具调用、文字和最终答复全被扣在 agy 里。
4. **Gateway 的卡死检测按规则中止了这一轮。** Gateway 看到的是一个从 18:27:07 起一直打开的 `run_command`，没有任何进度：`[diagnostic] stalled session … reason=blocked_tool_call lastProgress=tool:run_command:started`，每 30 秒一条，954 s 时 `stuck session recovery … action=abort_embedded_run`，用户收到上面那句英文。插件的保活（`agy quiet … while a tool step runs: keepalive`）只续了插件执行器自己的 180 s 无输出看门狗，续不了这套卡死检测。

Tianyi 提到「Neon 不太写过程，也是被判关掉的重要原因」：这次即使 Neon 写了过程，也到不了 Gateway，因为它们和工具调用一起被 agy 扣在了流里。

## 卡死检测的规则（core，`src/logging/diagnostic*.ts`）

- 每 30 s 检查一次。超过 120 s 没进度就记一条 `stalled session` 警告。
- 有打开的工具调用（`blocked_tool_call`）时，工具运行时间和距上次进度都 ≥ 15 min（`BLOCKED_TOOL_CALL_ABORT_FLOOR_MS`）才中止；工具如果声明了 deadline，就按 deadline。
- 没有打开的工具、只有 run 本身（`stalled_agent_run`）时，6 min 没进度就中止（`max(5 min, 120 s × 3)`）。
- 「进度」是工具开始/结束、模型调用这类事件；插件自己发的 `system/status` 保活记录不算。
- 这些阈值都是常量。`diagnostics.stuckSessionWarnMs/AbortMs` 在 9.1 已经被 doctor 当作旧配置删掉了，没有 per-runtime 的设置。**所以没有现成配置可用，只能改插件。**

## 其他 runtime 会不会也这样

- 15 min 和 6 min 两条线对所有 runtime 都一样。一条工具调用超过 15 min 都没有进度，任何 runtime 都会被中止。
- V 上最近 14 天一共 3 次 `stuck session recovery … aborted=true`：11/30 一次是 /vcc 的 `Bash`（908 s，`blocked_tool_call lastProgress=tool:Bash:started`），12/08 一次 388 s（6 min 那条线，未细查），12/10 就是这次 /neon。/vcc 前台子 agent 的同类问题已在 11/25 由 #649 修过（子 agent 的记录续进度）。
- /neon 比其他 runtime 严重得多：别的 runtime 的事件是实时到的，只有真正卡住的那一条命令会触发；/neon 只要有一个后台命令没结束，后面的一切 Gateway 都看不到，模型还在干活也会被当成卡死。

## 修复（只改插件 `apps/v-antigravity`，不改 core、不改配置）

1. **流被堵住时改读 transcript。** 一个工具步骤在流里超过 5 s 没结束，插件就开始增量读 agy 自己的 `brain/<conversation>/.system_generated/logs/transcript.jsonl`（agy 边做边写），把流还没给出的步骤（模型文字、工具调用和结果、后台任务启动和结束、steer）按流的格式补给 OpenClaw。工具 id 和流里的一致；之后流里迟到的同一步骤会被丢掉，不会重复。这样 Gateway 能实时看到真实进度，卡片也能看到过程。
2. **后台命令在 OpenClaw 里保持为打开的工具调用，直到它结束**，并发出 Claude Code 自己的 `background_tasks_changed` 记录（core 用它延长无输出看门狗）。保持打开是为了用上 15 min 那条线：如果没有打开的工具，6 min 就会被中止。
3. **作答后只剩后台命令时，由插件收尾**：把模型的答复加一句说明交给用户，然后重启 agy，停掉这些命令（下一轮用 `--resume` 续接同一个对话）：
   - 模型启动后台命令后**又做了别的事**才作答（这次就是这样，命令已被遗忘）：作答后 30 s 收尾。
   - 模型启动后台命令后**直接作答说会等它**：等到距上一个工具事件 12 min（在 core 的 15 min 之前）。命令在这期间结束，就按 agy 原来的流程继续，不受影响。
   - 说明例：`（这一轮结束时，后台命令 \`npm run build && node qc_render.mjs\`（已运行 5 分 28 秒）还没有结束，已把它停止。需要它的结果可以再让我跑一次并等它结束。）`
4. **前台 `run_command` 超过 14 min** 也由插件收尾，说明是哪条命令、跑了多久（在 core 的 15 min 之前，不再是那句英文）。OpenClaw 的 MCP 工具（例如等人填的凭证卡）不受这条限制。
5. **关 agy 时连它的子进程一起停**（`/proc` 遍历后代进程），后台命令不会变成孤儿进程。用 `nohup … &` 脱离的进程不在后代里，不受影响。
6. agent 提示末尾加了一段「Long commands on this harness」，告诉模型需要结果就用 `command_status` 等，作答后还在跑的后台命令会被停止，长任务用 `nohup` 脱离运行。

可调参数在插件配置 `background`（`settleMs`、`waitMs`、`foregroundToolLimitMs`、`peekAfterMs`），默认值见 `runtime.js` 的 `BACKGROUND`。

## 验证

- 单元测试 `tests/v-antigravity.test.mjs`：模拟 agy 的流阻塞和 transcript，覆盖后台命令按时结束（答复不变、不重复）、遗忘的后台命令（30 s 收尾，后续工具可见）、模型说会等（waitMs 收尾）、前台超时、从 transcript 映射 V 这次的步骤形状。
- VLab candidate（真实 agy 1.5.18、Tianyi 的账号），结果见下。

| 轮次 | 代码 | 场景 | 结果 |
|---|---|---|---|
| E1 | 修复前 | 后台 `sleep 1200`，模型说会等 | 模型 19:00:59 已答 `BG_STARTED`，Gateway 什么都没收到；944 s 后用户看到 `⚠️ This turn was interrupted because it stopped making progress`（`stale takeover … reason=stuck_recovery`）。复现了线上故障。 |
| E1b | 修复前 | 后台 sleep 之后再跑 3 条前台命令再作答 | trace 停在 step 2 `tool ACTIVE`，之后什么都没有；agy 的 transcript 里 FG1–FG3 和答复 19:06:15 就已完成，stalled 日志一直是 `lastProgress=tool:run_command:started`。证明后面的过程全被流堵住。 |
| E2-1 | 修复后 | 遗忘的后台命令：`sleep 1200` 转后台 → `echo STEP_A` → `sleep 20 && echo STEP_B` → 作答 | 步骤通过 transcript 实时补出（`trace (transcript) step=3…10`），两条前台工具都送到了 Gateway；回复 `ORPHAN_REPLY` + 说明「后台命令 \`sleep 1200; echo ORPHAN_DONE\`（已运行 1 分 45 秒）还没有结束，已把它停止」，总 117 s。 |
| E2-2 | 修复后 | 下一轮查 `sleep 1200` 进程 | `NONE`，命令已随 agy 重启停掉；下一轮 `--resume` 续接正常。 |
| E2-3 | 修复后 | 模型启动后台命令后直接作答说会等 | 第 729 s（12 分 9 秒）插件收尾，回复 `BG_STARTED` + 说明；core 只有 stalled 警告、没有中止，用户看不到那句英文。 |
| E2-4 | 修复后 | 再查进程 | `NONE`。（E2 是 candidate `1e7985cf`，跑的是加固前的版本，所以 E2-1 的收尾比 30 s 晚。） |
| E3 | 最终代码 | E2-1、E2-2 + 普通追问 | 遗忘的后台命令在答复后约 30 s 收尾（命令已运行 1 分 15 秒），总 87 s；下一轮 `NONE`；再下一轮问「上一轮回复了什么」答 `NONE`，`--resume` 续接正确。candidate `c08ec77a`。 |

## 遗留

- core 那句英文提示（`dispatch-from-config.prepare-context.ts`）对所有 runtime 仍是通用文字，不带工具名和时长。/neon 现在由插件在中止线之前收尾，不会再走到这句；其他 runtime 要改需要 versa 源码和 dist 补丁，单独评估。
- 后台命令跨回合唤醒仍和其他 harness 一样不支持（见 `neon-harness-parity-20261204.md`），长任务要靠 `nohup` 或 automations / on-exit。
