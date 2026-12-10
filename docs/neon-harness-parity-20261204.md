# /neon 与其他 harness 的功能对照（2026-12-04）

起因：12/04 13:44 Tianyi 在私聊里让 /neon 发凭证卡，Neon 回答「Gemini 4 Neon harness 下没有挂载飞书的掩码凭据卡（`secrets`）」，然后自己调用 `session_status` 把会话切回了默认模型。Tianyi 要求 /neon 支持「我们所有的工具」。

## 凭证卡发不出的根因

**不是飞书、不是 loopback 身份，是 agy 把工具藏起来了。**

- OpenClaw 的 loopback MCP 给 /neon 的工具是全的：V 上 `listed=106 eagerTools=106`，`secrets` 在里面（V 的 agy 运行目录 `mcp_config.json` 里能看到）。
- agy 对 MCP 工具声明有总预算。超出时从最大的工具开始降级成 lazy；lazy 工具只能经 agy 的 `call_mcp_tool` 调用，而我们给 agent 配了工具白名单，agy 的 `agy_tool_safety` 会拦 `call_mcp_tool`（11/28 已实测）。结果是模型根本看不到这些工具。agy 不写任何日志；二进制里有 `IsMCPToolTruncated`、`SplitEnabledToolsByEagerLazy`、`force_all_tools_eager`。
- VLab 实测（真实 agy 1.5.18，Tianyi 的账号，candidate，同一份 122 个工具）：
  - 全部声明时，模型说 `Tool 'secrets' (mcp_openclaw_secrets) is not available in this session's tool declarations`；让它逐行列出 `mcp_` 工具，声明大小（名字+描述+schema）≤1781 字符的都在，≥1862 的 19 个全部不在：automations、browser、skill_workshop、sessions_spawn、computer、nodes、sessions、image_generate、message、ask_user、secrets、desktop_handoff_request、sessions_send、browser_fill_secret、dashboard、mobile_ui、qqbot_remind 等。可见的 103 个合计 58.3K，加下一个就是 60.2K。
  - 只声明 8 个工具（含 secrets、computer、automations、message、ask_user、sessions_spawn）时，8 个全部可见，`secrets action=list` 返回 ok。
- V 上 106 个工具合计约 133K，远超预算，所以 V 上也是这批最大的工具不可见。被藏的恰好都是最重要的：凭证卡、发消息、定时任务、子 agent、电脑、浏览器、问用户。

飞书侧本身没问题：`secrets` 经 loopback 调用 `question.request` 后，飞书插件按会话订阅所有问题（`vSecretEntrySubscribeRequested`），与 harness 无关；其他四个 harness 10/11 已在生产验收过凭证卡。

## 修复（分支 claude/neon-tool-parity）

1. **本地 MCP 代理 + 声明预算**（`apps/v-antigravity/plugin/mcp-proxy.js`）：agy 的 MCP 配置改为指向插件起的 127.0.0.1 代理（每会话一个，代理自己的随机令牌），代理原样转发并流式透传所有请求（`tools/call` 可以等一小时等人填卡），只改写 `tools/list`：总声明超过 50K 字符时，从最大的开始缩短描述、去掉嵌套参数说明，必要时换成参数骨架（保留顶层参数名、类型和 required），直到装得下。被缩短的工具描述末尾带 `[manual: 文件名]`，完整描述和 JSON Schema 写到运行目录 `.agents/tool-manuals/`，agent 提示里有一句告诉模型第一次调用前用 `view_file` 读。OpenClaw 仍按完整 schema 校验每次调用。顺带：OpenClaw 的 loopback bearer 不再写进 agy 的配置文件。用 V 的真实 122 个工具模拟：全部装进 50K，一个都不丢。
2. **命令的 HOME**：agy 自身要用 `HOME=/home/openclaw/.agy-home`（登录在那），但它跑的命令也继承了这个 HOME。13:38 那轮 `claude auth status` 就是在 agy home 里查的（`configDirectory: /home/openclaw/.agy-home/.claude`）。现在给 agy 设 `BASH_ENV`（命令里 `export HOME=/home/openclaw`，原有 BASH_ENV 仍会读）和 `SHLVL≥1`（bash 在 stdin 是 socket 且 SHLVL<2 时会忽略 BASH_ENV）；系统提示里的 `~/...` 路径（技能位置等）也改写成 `/home/openclaw/...`，agy 的文件工具不会再去 agy home 找。
3. **长工具调用不再被看门狗停掉**：core 对续接回合的 CLI 只给 60–180 s 静默（`CLI_RESUME_WATCHDOG_DEFAULTS`）。agy 在一个工具步骤结束前什么都不输出，原来只有「模型还在收数据」时才保活，所以一条超过 3 分钟没输出的命令、或者等 Tianyi 填凭证卡的 `secrets request` 都会被停掉。现在工具步骤进行中每 30 s 发一条 `agy_tool_running` 状态记录，最长 60 min。

## VLab 验收（2026-12-04 14:2x–14:4x CST）

**RPC candidate**（真实 agy 1.5.18、Tianyi 的账号、VLab 的 123 个工具，`lab/candidate/neon-tool-probe.plan.json`）：
- 日志 `tool declarations: 122 tools, 49876 chars after fitting (budget 50000), 109 shortened`；agy 拿到的 MCP 地址是本地代理，manual 109 个，提示里有 manual 说明。
- 让模型列工具：secrets、computer、automations、message、image_generate、skill_workshop、ask_user、sessions_spawn、browser、browser_fill_secret、nodes、desktop_handoff_request 全部可见（修复前这些都不可见）。
- `secrets action=list` → `ok 0`；模型先 `read_file` 读 manual，再调用。
- `secrets action=request`（timeoutSeconds 30）→ 问题登记到 Gateway，等待 35 s 期间每 30 s 一条 `agy quiet … while a tool step runs: keepalive`，到时返回 `no_answer`。
- `automations action=list` → `ok 0`。
- `echo $HOME` → Gateway 用户的 HOME（修复前是 agy 的目录）。
- `sleep 200 && echo SLEPT_OK` → 228 s 完成，看门狗没有停掉回合。

**飞书真卡**（live candidate，拿 integration lease、停共享 Gateway，「VLab 压测 21」群，lark-cli 每 1.5 s 读卡片）：`@V - Lab /neon` 后让它发 NEON_FEISHU_PROBE 的凭证卡。21 s 卡片出现「🧩 Read File」（读 manual），32 s「🧩 Mcp Openclaw Secrets」，57 s 群里出现掩码录入卡：标题「V 需要一个凭据」、NEON_FEISHU_PROBE、用途、「只会发往：example.com」、密钥输入框和「安全保存」按钮。没有填写。收尾：停 candidate、启动共享 Gateway、`vlab.mjs align` → aligned（18890 个文件）、释放 lease。

**踩到的坑**：共享 VLab 现在带着从 V 同步来的 v-antigravity（`capability-alignment-20260911/plugin-sources/home/openclaw/.openclaw/extensions/v-antigravity`），排在 `plugins.load.paths` 前面；同 id 的插件第一个生效，candidate 一直在跑 V 的代码，复制进去的候选插件根本没加载。现在 candidate 脚本会先去掉其他 v-antigravity 路径，插件注册时也会打印 `[v-antigravity] registered from <路径>`。12/04 之前用 candidate 验 /neon 的结论不受影响（那时 VLab 还没有这份副本），但之后谁再用 candidate 验 /neon，要看这一行。

## 功能对照

图例：✅ 可用　◐ 部分　❌ 不可用　（证据：代码位置、实测或记忆条目）

| 能力 | /vds（codex + DeepSeek） | /vcodex（codex） | 默认 Worker（vlab-worker） | /vcc（claude-cli） | /neon 修复前 | /neon 修复后 |
|---|---|---|---|---|---|---|
| OpenClaw 工具面 | ✅ 动态工具（direct-only 在 `openclaw_direct`） | ✅ 同 | ✅ 全量，含 read/write/edit/exec/process | ◐ loopback：排除 read/write/edit/apply_patch/process 和 Gateway exec（`mcp-http` `NATIVE_TOOL_EXCLUDE`），由 Claude 原生工具代替 | ❌ loopback 同 /vcc，但 agy 只让模型看见最小的约 58K（V 上 106 个里最大的一批不可见） | ✅ 同 /vcc：全部 loopback 工具可见，大工具描述缩短、完整说明在 manual |
| 凭证卡（`secrets` → 飞书掩码卡） | ✅ 10/11 生产验收 | ✅ 同 | ✅ 同 | ✅ 同 | ❌ 工具不可见（VLab 实测） | ✅ VLab 飞书真卡验收通过（见下） |
| 凭证卡代填登录（`browser_fill_secret`） | ✅ | ✅ | ✅ | ✅ | ❌ 不可见 | ✅ 可见 |
| 审批卡（exec 审批到飞书私聊） | ✅ Codex native hook relay | ✅ 同 | ✅ 内置工具 | ✅ 原生 Bash 经 PreToolUse → `requestToolPermission`（`agent-sdk.runtime.js`） | ❌ agy 原生 `run_command` 以 `--dangerously-skip-permissions` 运行，不过 OpenClaw 审批、before_tool_call 钩子 | ❌ 未改，见「未解决」 |
| computer / 桌面接管卡 | ✅ 9/28 V 验收 | ✅ | ✅ | ✅（loopback 的 idle 释放、owner 兜底已修） | ❌ `computer`、`desktop_handoff_request` 不可见（`_status`、`_end` 可见） | ✅ 可见，复用 /vcc 的 loopback 修复 |
| V Browser（`v_browser_*`） | ✅ 10/01 四 harness 验收 | ✅ | ✅ | ✅ | ✅ 小工具都可见 | ✅ |
| OpenClaw `browser` 工具 | ✅ | ✅ | ✅ | ✅ | ❌ 不可见 | ✅ |
| 定时任务（automations） | ✅ | ◐ 要显式 toolsAllow | ✅ | ✅ 10/04 回移 requesterSenderId | ❌ 不可见 | ✅ 可见，走同一 loopback 身份 |
| sessions_spawn / sessions_yield | ✅ | ✅ | ✅ | ✅（10/01 矩阵） | ◐ yield 可见、spawn 不可见 | ✅ |
| 后台命令唤醒（exec 后台） | ❌ 心跳吃掉 | ❌ | ❌ | ❌ loopback 无 exec/process | ◐ agy 自带异步命令（`command_status`），只在回合内 | ◐ 同左；跨回合唤醒与其他 harness 一样靠 automations / on-exit |
| on-exit（Gateway 托管后台命令） | ✅ 10/02 实测 | ✅ | ✅ | ✅ | ◐ agent 工具不能建（上游 `assertNoCronShellExecution`，所有 harness 一样） | ◐ 同 |
| 长时间没输出的命令 | ✅ | ✅ | ✅ | ✅ | ❌ 续接回合 60–180 s 被看门狗停 | ✅ 工具进行中保活；后台命令作答后由插件收尾（`neon-background-commands-20261210.md`）；12/11 起走 `agy acp`，ACP 事件不被后台命令堵住，不再读 transcript（`neon-acp-20261211.md`） |
| 图片输入 | ✅（view_image） | ✅ | ✅ | ✅ | ✅ `--image` → `@路径`（11/28 实测） | ✅ |
| 生成图片 / 视频 | ✅ | ✅ | ✅ | ✅ | ❌ `image_generate` 不可见（`video_generate` 可见） | ✅ |
| 附件发送（`message` / `MEDIA:`） | ◐ workspace HTML 被信任门拒（#697，所有 harness） | ◐ | ◐ | ◐ | ❌ `message` 不可见；`MEDIA:` 同左 | ◐ 与其他 harness 相同 |
| 问用户（`ask_user`） | ✅ | ✅ | ✅ | ✅ Claude 的 AskUserQuestion 也接了 | ❌ 不可见 | ✅ |
| 飞书卡片过程 | ✅ 逐字 | ✅ 逐字 | ✅ | ✅ 每段写完才出现 | ◐ 12/04 前过程被收起 | ✅ 同 /vcc（#748） |
| steer 插话 | ✅ | ✅ | ✅ | ✅ #561 | ✅ 11/28 实测 | ✅ 12/11 改走 `agy acp`：插话作为第二个 session/prompt 发进正在跑的回合，模型在当前一步之后就看到（VLab 实测：主命令还在跑时已执行插话里的命令，见 `neon-acp-20261211.md`）；回合等最后一个 prompt 结束才收 |
| 记忆工具 | ✅ | ✅ | ✅ | ✅ | ✅ memory_search/get 可见 | ✅ |
| 重启恢复 | ✅ 线程续用 | ✅ | ✅ | ✅ `--resume` | ✅ `--conversation` 续接、同目录保缓存 | ✅ |
| 命令的 HOME / `~` | ✅ | ✅ | ✅ | ✅ | ❌ 指向 agy home | ✅ |

## 未解决、原因和上游限制

- **原生命令不过 OpenClaw 审批和钩子**：/vcc 靠 Claude Agent SDK 的 `canUseTool` / PreToolUse 把每个原生工具调用交给 `requestToolPermission`；agy 没有对外的钩子，我们用 `--dangerously-skip-permissions` 跑它（agy 自己的 PolicyGuardian 监控仍在，不能关）。12/11 起 /neon 走 `agy acp`，ACP 协议本身有 `session/request_permission`（agent 问客户端），插件目前一律回「允许」；去掉 `--dangerously-skip-permissions` 后把它接到 `requestToolPermission` 是可行的下一步，未实测。在那之前，审批卡、Jev 风险门、递归扫描防护这类 before_tool_call 钩子对 /neon 的 shell 不生效。V 上 `tools.exec` 是默认值，Tianyi 的私聊里平时不触发审批，所以实际影响小，但这是安全面上与 /vcc 不同的地方。
- **agy 预算的确切单位未知**：按字符数估，VLab 的阈值在 58.3K–60.2K 之间；代码目标 50K（可在插件配置 `toolBudget.totalChars` 调）。agy 升级可能改预算，所以上线后要在日志里看 `tool declarations fitted to … chars` 这一行，再用「列出你能调用的 mcp_ 工具」核一次。
- **缩短的工具靠模型先读 manual**：大工具（automations、message、browser…）的完整用法在 manual 文件里，模型如果不读就调用，OpenClaw 会按完整 schema 拒绝错误参数，模型再读 manual 重试。
- **agy 原生工具里 5 个是空的**：agy 1.5.18 日志 `Tool "list_dir"/"grep_search"/"find_by_name"/"multi_replace_file_content"/"read_url_content" is deprecated and has no effect`，白名单里写了也无效，无害。
- **其他 harness 共有的**：exec 后台唤醒、agent 不能建 on-exit、workspace HTML 附件被拒（#697），/neon 与它们一致，不在本次范围。
- **13:37 那轮 `gateway` 报错**：`config.get response is too large; use path`，是模型没带 path，所有 harness 一样。
- **额度**：Neon 用 Tianyi 的 Google AI Pro 额度（11/28 一个半小时测试就用完过），这不是 harness 问题，但会影响日常可用性。
