# /vcc、/neon 也提示模型维护工作清单（cli-progress-card-prompt-v1）

状态：代码、离线测试、VLab candidate（模拟，两组都通过）已完成；没有合入 dev，也没有上 V。上线需要重启 Gateway，要先经过 Tianyi 批准。
真实效果（模型会不会真的去维护清单）VLab 测不了，要上 V 后复验，见文末。

源码：openclaw-versa `versa/port-cli-progress-card-prompt-20261210` @ `8f7d76ff7c9`（基于 versa/main `52d03a420dd`），
改 `src/agents/cli-runner/prepare.ts`，测试在 `src/agents/cli-runner/prepare.test.ts`（"progress card adoption sentence"，5 项）。

## 问题（V，2026-12-10 只读调查）

- 飞书回复卡底部的「工作清单」来自会话进度卡（`progress_card` 工具 → `progressCard.put` → `session_progress_cards` → 飞书补丁 `v-feishu-progress-stream-v1`），对所有 runtime 都一样。
- Codex（/vds、/vcodex）、内置 runtime 和 V worker 都走 embedded attempt，它的 `appendProgressCardSystemPrompt` 往系统提示里加一句：
  "During multi-step work, keep your progress card current with the progress_card tool; the user follows it instead of reading the transcript."。
  Codex 还有原生 `update_plan` → progress card 的桥。V 上今天 40 个 Codex 线程里有 38 个带这句。
- CLI runner（claude-cli = /vcc，antigravity-cli = /neon）不加这句。两边都能通过 loopback MCP 看到并调用 progress_card，但模型几乎不用：
  - /vcc：30 天里，工具调用 ≥15 次的 183 个 Claude Code 会话只有 4 个有清单。Claude Code 2.1.280 对 claude-opus-5-5 关掉了原生 TodoWrite/Task 工具，所以也没有原生清单可转。
  - /neon：23 个 agy 会话只有 1 个调过；agy 没有原生清单工具（`task_boundary` 只是任务状态）。

## 修法（一个文件 `prepare.runtime-D3AbdIWf.js`，开关 `OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT=0` 退回原样）

- 构建 CLI 系统提示（`buildCliAgentSystemPrompt`）之前判断：本轮给模型的工具面（`promptTools`）里有 `progress_card`，才把调用方的 extraSystemPrompt 交给同一个 `appendProgressCardSystemPrompt`，门控也相同：
  - progress_card 被策略允许（kill switch、deny、profile、runtime allowlist：`shouldIncludeProgressCardToolForOpenClawTools`）；
  - 不是该 agent 的主会话；
  - 有已配对的卡片渲染端（`hasPairedCardRenderer`）；
  - 不是 utility 模型。
- dist 里把 embedded-agent 的这两个函数原样复制过来（离线测试逐字比对，只改了一个函数名），import 用 embedded-agent 已经在用的同一批导出名。
- 绑定 hash 不变：`extraSystemPromptHash` 在前面就按调用方原来的 extraSystemPrompt 算好了，这句话不进 hash，所以现有 /vcc、/neon 绑定不会因为这次改动被判成 drift、不会丢 resume。
  claude-cli 和 antigravity-cli 都是每轮发系统提示（`systemPromptWhen: "always"`），新句子立即生效。
  live 进程的指纹里有 systemPromptHash，所以上线后每个已有的 /vcc live 进程会在下一轮重开一次（resume 同一个 Claude 会话），之后不再变。
- side question、control operation（压缩等）不受影响。

## 离线测试

`lab/cli-progress-card-prompt.test.mjs`（7 项，已登记到 platform/catalog.json）：
- 可以从 V 的字节复现 release 文件；字节漂移、重复打补丁时拒绝；`node --check` 通过；release 字节映射到 versa commit；
- 新增 import 的导出名和 V 的 embedded-agent 完全一致，每个名字只 import 一次；
- 注入的门控函数和 embedded-agent 的逐字相同；
- 用桩函数跑注入的代码：有 progress_card 时加在调用方 extra 之后；没有该工具、side question、任一门控拒绝、主会话、utility 模型、开关为 0 时都不加；
- 绑定 hash 在加句子之前算，`systemPromptExtra` 只给 `buildCliAgentSystemPrompt` 用。

versa 单测（Node 22.23.1）：prepare.test.ts + progress-card-system-prompt.test.ts + helpers.system-prompt.test.ts 共 157 项全过；新加的 5 项在去掉源码改动后有 3 项失败（不加句子的 2 项本来就过）。

## VLab candidate（模拟）

VLab 上 Claude Code 和 Google 账号都登录不了，所以 `claude` 换成 `lab/candidate/fake-claude.mjs`：它按 Agent SDK 的 stream-json 协议说话，
把收到的系统提示（启动参数和 SDK initialize 请求里的）存成文件，按消息里的 `FAKECC call progress_card {...}` 通过 loopback 调工具。
除了模型，其余都是真的：私有 Gateway、claude-cli harness 经 Agent SDK 插件、CLI prepare（工具面、门控、绑定 hash、live 进程复用）、loopback MCP、progressCard.put。

```sh
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner cli-progress-card-prompt --plan "$PWD/lab/candidate/cli-progress-card-prompt-baseline.plan.json"
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner cli-progress-card-prompt --plan "$PWD/lab/candidate/cli-progress-card-prompt-fixed.plan.json"
```

每组三轮：飞书私聊会话两轮（各调一次 progress_card），然后 makaron 主会话一轮。
共享 VLab 没有已配对的卡片渲染端（V 有：Control UI 和 App），门控会拒绝。所以两组都在本次私有状态里写一条 platform=web 的配对记录（不带 token，任何人都不能用它连上），
用 dist 自己的配对存储写入，在 Gateway 建好状态库之后、第一轮之前。

结果（2026-12-10 12:1x CST，claude-cli 经 Agent SDK，系统提示通过 initialize 的 appendSystemPrompt 传入）：

| 组 | 私聊第 1 轮 | 私聊第 2 轮 | 主会话 | progress_card 调用 |
|---|---|---|---|---|
| baseline（V 字节 58b970b3） | 31,683 字符，句子 0 次 | 复用同一进程，未重新启动 | 31,600 字符，0 次 | 两轮都成功（rev 1、rev 2） |
| fixed（76aaac7c） | 31,841 字符，句子 1 次 | 复用同一进程，未重新启动 | 31,600 字符，0 次 | 两轮都成功（rev 1、rev 2） |

receipt：baseline `candidate-54e9d608-95d7-4bfb-bb7f-e968a0d1580d`，fixed `candidate-496f14f4-681a-4aaf-ba0a-ab7288182b0d`；两次共享 Gateway PID 都没变。
两组的 loopback 工具面都有 progress_card（123–124 个工具），也就是工具一直都能用，差别只在提示。

这只证明 Gateway 一侧：句子按门控进了系统提示，工具能调通，绑定和 live 进程不受影响。模型看到这句后会不会真的维护清单，假 claude 证明不了。
/neon 走同一段 prepare 代码，这里没有假 agy。

## 上 V 后的复验（真实情况）

1. 按 promote-to-v 上线（需要重启 Gateway），记下重启时间 T。
2. Tianyi 在私聊里各发一个多步骤任务（例如「查三个文件再总结」），分别用 /vcc 和 /neon。
3. 看飞书回复卡底部有没有出现工作清单，并且随进度更新。
4. 服务器侧核对（只读）：
   - Gateway 日志里该会话有 `progress-stream ... steps=<k>`（k>0），rev 递增；
   - Claude Code 转录里有 `mcp__openclaw__progress_card` 调用；agy 会话里有 `mcp_openclaw_progress_card`；
   - 一周后重算：工具调用 ≥15 次的 /vcc 会话里有清单的比例（基线 4/183），/neon 会话的比例（基线 1/23）。
5. 退回：在 Gateway 环境里设 `OPENCLAW_V_CLI_PROGRESS_CARD_PROMPT=0` 并重启，或者 promote 回原字节（58b970b3…）。
