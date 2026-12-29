# /neon 与其他模型互切时的上下文（2026-12-12）

Tianyi 的问题：「用反重力和其他 harness 切换的时候，上下文是保留的吗？VCC 和 VCodex 之间切换都是保留的，反重力这边呢？」

## 结论

**飞书群里能接上，私聊里接不上。** 群里 /neon 和其他模型互切，两个方向都正常，但原因和 /neon 本身无关：飞书群的每条消息都附带会话最近 20 条文字，任何模型都能看到。私聊没有这段附带，/neon 续接 agy 自己的会话时只收到新消息，切走期间别的模型做了什么，它都不知道。

另外，**私聊里 /vcodex → /vcc 也接不上**：vcc 续接 Claude 自己的会话时同样只收到新消息。Tianyi 观察到的「vcc 和 vcodex 互切都保留」，在群里成立；在私聊里只有 vcc → vcodex 这个方向成立。

| 方向 | 飞书群 | 私聊（修复前） | 私聊（本 PR 之后） |
|---|---|---|---|
| 其他 → /neon，本会话用过 /neon（续接 agy 会话，V 上 158 回合中的 127 回合） | ✅ 最近 20 条 | ❌ agy 只收到新消息 | ✅ 补上 /neon 上次回复之后的回合 |
| 其他 → /neon，第一次用 /neon 或绑定失效（新建 agy 会话，V 上 27 回合） | ✅ 最近 20 条 | ❌ 从空白开始，连 /neon 自己以前的回合也没有 | ✅ 带上会话尾部 |
| /neon → /deepseek（worker） | ✅ | ✅ worker 直接读 OpenClaw 会话 | 同左 |
| /neon → /vcodex、/vds（Codex） | ✅ | ✅ Codex 插件会补绑定之后的可见历史（同一机制下 vcc → vcodex 已实测） | 同左 |
| /neon → /vcc | ✅ | ❌ vcc 续接自己的会话时只收到新消息（同一机制下 vcodex → vcc 已实测失败） | 不变，问题在 core，见「没修的」 |

群里超过 20 条的部分（大约 10 轮以上）也会丢：比如 /neon 离开后别的模型聊了十几轮，最早那几轮就看不到了。本 PR 也补上了这一段。

## 证据

### 飞书测试群 oc_260a94509d8464a58c4f66966093356e（V 线上，lark-cli 以 Tianyi 身份发消息）

| 时间 | 发送 | 回复 | 卡片上的 Model / Runtime |
|---|---|---|---|
| 16:57:55 | /vcc：记住暗号甲=MANGO-417 | OK | claude-opus-5-5 / claude-cli |
| 16:58:14 | /neon：暗号甲是什么？再记住乙=TULIP-862 | **MANGO-417** ✅ | gemini-4-neon / antigravity-cli |
| 17:02:53 | /vcc：暗号乙是什么？ | **TULIP-862** ✅ | claude-opus-5-5 / claude-cli |
| 17:03:04 | /vcodex：暗号乙？再记住丙=RAVEN-305 | **TULIP-862** ✅ | gpt-6.2-sol / codex |
| 17:03:27 | /neon：暗号丙？再自己编一个暗号丁 | **丙=RAVEN-305；丁=KZQMXV** ✅ | gemini-4-neon / antigravity-cli |
| 17:03:46 | /vds：上一轮助手编的暗号丁？ | **KZQMXV** ✅ | vds-deepseek-flash / codex |
| 17:04:02 | /deepseek：暗号丁？ | **KZQMXV** ✅ | deepseek-flash / vlab-worker |

16:58:15 这一轮的日志是 `cli exec: provider=antigravity-cli … useResume=true … reuse=reusable historyPrompt=none promptChars=3270`：core 没有重放历史。我的消息只有 60 来个字，但 agy 收到了 3270 字。agy 的 transcript（`~/.gemini/antigravity-cli/brain/<conv>/.system_generated/logs/transcript.jsonl`）里，这条输入前面有一段 `Chat history since last reply`（`history_count:20, history_truncated:true`），暗号甲在这一段里。暗号丁是 /neon 自己编的，/vds 和 /deepseek 都答对了，说明 /neon 的回复写进了 OpenClaw 会话（chat.history 里这条消息的 `provider: antigravity-cli`）。

### 私聊形态：V 上的专用会话 `agent:makaron:explicit:neonctx-1212`（kind=direct，Gateway chat.send）

| 时间 | 发送 | 回复 | exec 日志 |
|---|---|---|---|
| 17:07:02 | /neon：编一个暗号 N1 | `⚠ Individual quota reached … Resets in 17h44m` | `promptChars=116 reuse=none historyPrompt=none`：agy 只收到这一条 |
| 17:08:06 | /vcc：编一个暗号 C1 | QZRMKT | `useResume=false reuse=none historyPrompt=none` |
| 17:08:30 | /vcodex：C1 是什么？再编 X1 | **C1=QZRMKT ✅；X1=VHPLNX** | — |
| 17:08:55 | /vcc：X1 是什么？再编 C2 | **X1=QZRMKT ❌**（正确值是 VHPLNX） | `useResume=true reuse=reusable promptChars=146`：只有这一条 |
| 17:09:20 | /deepseek：C1、X1、C2？ | **C1=QZRMKT；X1=VHPLNX；C2=HVBNWJ ✅** | — |

/neon 在私聊里没有拿真实 Neon 测：V 的 Google 额度在 17:07 用完了（见「额度」）。私聊下 /neon 的行为由下面三项确定：代码路径；V 上 8 天 158 个 /neon 回合的 exec 日志，`historyPrompt` 全部是 none；agy 实际收到的 prompt，17:07 那一轮只有 116 字。修复前后的 prompt 对比见「验证」里的 candidate。

### V 上 /neon 的 158 个回合（2026-12-04 至 12-12，`cli exec: provider=antigravity-cli`）

| 回合数 | 状态 | agy 拿到的上下文 |
|---|---|---|
| 121 + 6 | `useResume=true reuse=reusable`（含 6 回合 drift） | 自己的会话 + 新消息；别的模型的回合没有 |
| 12 + 4（cron） | `reuse=none`（本会话第一次 /neon） | 只有新消息 |
| 13 + 2 | `reuse=invalidated:message-policy / mcp` | 只有新消息，连 /neon 自己以前的回合也没有 |

对照 /vcc 同期：210 个回合 `reusable historyPrompt=present`（续接时不用，只在续接失败时兜底），11 个回合失效后带历史新建，52 个回合 `reuse=none historyPrompt=none`。

## 机制

1. **core 的 CLI 会话绑定按 provider 各存一份**（`cliSessionBindings["claude-cli"]`、`["antigravity-cli"]`），切换模型不会清掉（`cli-session-Cjwu0-eF.js`）。
2. **续接时只发新消息。** `execute.runtime-DRmvah87.js:2892`：`basePrompt = cliSessionIdToUse ? params.prompt : context.openClawHistoryPrompt ?? params.prompt`。
3. **新建时才可能带历史，而且条件很窄。** `prepare.runtime-D3AbdIWf.js:1390` 和 `session-history-D4bxbPGi.js` 的 `loadCliSessionReseedMessages`：会话被压缩过时，带摘要加最后 99 条；没压缩过时，要求后端声明 `reseedFromRawTranscriptWhenUncompacted`，并且失效原因在 missing-transcript、orphaned-tool-use、message-policy、system-prompt、cwd、mcp、session-expired 之内。claude-cli 声明了，antigravity-cli 没声明，所以 /neon 新建时什么都不带。第一次使用（`reuse=none`）没有失效原因，两者都不带。预算是 12 KB 到 256 KB（按上下文窗口的 8% 算）。
4. **飞书群的 20 条窗口与模型无关。** 飞书插件给群消息设 `sessionTranscript: { historyLimit }`（V 配置 `messages.groupChat.historyLimit=50`），私聊设为 0。core 的 `mergeSessionTranscriptContext` 读最近的用户和助手文字，放进 `InboundHistory`，`inbound-meta` 只取最后 20 条渲染成 `Chat history since last reply`，每个模型都收到这一段。
5. **Codex（/vcodex、/vds）自己补历史**：插件续接线程时，把绑定之后 OpenClaw 会话里的可见消息补进去（`selectNewerVisibleHistoryAfterBinding`，排除 Codex 自己写的；见 `codex-harness-firsttext-20261007` 记忆）。所以私聊里 vcc → vcodex 能接上。
6. **worker（/deepseek）** 直接拿 OpenClaw 会话当上下文，什么都看得到。

## 修复（本 PR，只改 `apps/v-antigravity`）

做法和 Codex 一样：由插件自己补上 agy 没见过的部分（`plugin/history.js`）。

- **读什么**：每回合把 prompt 发给 agy 之前，插件通过 agy 本来就在用的 OpenClaw loopback MCP，调用 OpenClaw 自带的 `sessions_history`（`sessionKey: "current"`）。这个工具去掉工具消息、脱敏，单条上限 4000 字，总量上限 80 KB，权限和模型自己调用时一样。
- **续接的会话**：只补 /neon 上一条回复（`provider: antigravity-cli`）之后的用户和助手文字。先读 12 条；/neon 的上一条回复不在这 12 条里时，再读 60 条。
- **新建的 agy 会话**（第一次 /neon、绑定失效、agy 续接失败）：带上会话尾部。core 已经用压缩摘要重放过历史时（prompt 里有 `<conversation_history>`）就跳过。
- **过滤**：切换命令（`/neon`）和它们的回执（`gateway-injected`）、thinking、工具消息都去掉；已经出现在 prompt 里的消息（群里的 20 条窗口、当前这条消息）跳过，所以群里不会重复。
- **预算**：续接时最多 24,000 字，新建时最多 32,000 字，保留最新的部分，并标注 `[older turns omitted]`。中文约 1 字 1 token：一次切换最多多出约 2.4 万 token；之后这段留在 agy 的会话里，按缓存计费。
- **失败不挡回合**：读取 4 s 超时，出错就照旧只发新消息，日志里记 `history catch-up: … error=`。
- **日志**：每回合一行 `[v-antigravity] history catch-up: mode=resumed|fresh window=12|60 found=yes|no messages=N chars=M ms=T`。
- **开关**：插件配置 `historyCatchUp: false` 关闭；传对象可以覆盖 `probeLimit / limit / maxChars / freshMaxChars / timeoutMs`（已写进 `openclaw.plugin.json` 的 schema）。

agy 看到的形如：

```
<openclaw_conversation_catchup>
These turns of this conversation happened on other models since your last reply (oldest first). You did not see them; treat them as part of the conversation and continue from them.
[2026-12-12 17:08] User: 上一轮助手编的暗号C1是什么？再自己随机编一个6位大写字母暗号X1……
[2026-12-12 17:08] Assistant (gpt-6.2-sol): C1=QZRMKT；X1=VHPLNX
</openclaw_conversation_catchup>

<core 给的原 prompt：Conversation info … 当前消息>
```

/neon → 其他模型这个方向不用改：/neon 的回复已经以 `provider: antigravity-cli` 写进 OpenClaw 会话，worker 和 Codex 都能读到。

## 验证

- 单元测试 `tests/v-antigravity.test.mjs` 共 35 个用例（新增 6 个），全部通过。新增的覆盖：续接时只补 /neon 之后的回合、过滤命令和 thinking 和工具、群窗口去重、新会话带尾部、预算截断、先读 12 条再读 60 条、读取失败不挡回合、`historyCatchUp:false`、经假 agy 的端到端 prompt 形状。`a steer the model never got to …` 偶发失败，基线上 3 次也挂 1 次（固定 400 ms 的时序），与本改动无关。
- VLab candidate `lab/candidate/neon-context-switch.plan.json`：`CONTEXT_SWITCH_PROBE`，私有 Gateway，真实的 loopback MCP 和 `sessions_history`，真实的 /deepseek；agy 换成只记录 prompt 的假 ACP 程序，不花额度。`candidate-7b695e54`，源 commit 4d1acaa8，**PASS**，共享 VLab 未受影响（`sharedUnchanged`）。
  - 续接：/neon → /deepseek 记住 `CTX-A…` → 回到 /neon。core 给的 prompt 只有 127 字（`useResume=true reuse=reusable historyPrompt=none`）。插件补上 /deepseek 那一轮（用户消息和 `Assistant (deepseek-flash): OK`），没有重复 /neon 自己的回合，日志 `mode=resumed window=12 found=yes messages=2 chars=353 ms=68`。
  - 新建：/deepseek 记住 `CTX-B…`，再第一次用 /neon。prompt 带上会话尾部，日志 `mode=fresh window=60 found=yes messages=2 chars=370 ms=71`。
  - 读取历史每回合 68–87 ms（MCP 加 chat.history）。V 上大会话读 60 条时，Gateway 端约 0.5 s（chat.history CLI 计时 1.7 s，减去 CLI 自身约 1.1 s），只在新建会话，或续接时短窗口里找不到 /neon 上次回复的情况下才会读。
- 真实 Neon 的验证要等额度恢复（V 约 12/13 10:52，VLab 约 12/13 上午）：跑同一个计划，去掉 `FAKE_AGY`。

## 额度

V 上 17:07 的 /neon 返回 `Individual quota reached … Resets in 17h44m48s`，约 12/13 10:52 恢复。今天 06:00 之后 V 上只有本次调研的 3 个 /neon 回合。16:58 那一回合新起进程、缓存为 0，吃了 136k 输入 token；17:03 那一回合 2.6k 新输入、136k 命中缓存。额度很可能在 12/11 晚上 #791 上线测试后就所剩不多，但本次第一回合的消耗不小。在额度恢复之前，Tianyi 的 /neon 不能用。

## 没修的

- **/vcc 在私聊里看不到别的模型的回合**（vcodex → vcc 已实测失败；/neon → vcc 同理）。原因在 core：续接 Claude 会话时只发新消息（上面第 2 点）。修法有两种：给 core 加「续接时补上本 provider 上次回复之后的回合」（相当于把 history.js 的逻辑放进 `prepare.runtime`，所有 CLI 后端通用）；或者在 claude-cli 的 live session 上做同样的事。要走 versa 源码和 dist 补丁，另开任务。
- 补上的是文字。别的模型调用工具的结果（toolResult）不带过去，只能看到它们的文字结论；这和群里 20 条窗口、core 的重放一致。
- V 上为这次调研建的专用会话 `agent:makaron:explicit:neonctx-1212` 还在（十几条消息），没有删除：删会话曾经卡住 Gateway。
