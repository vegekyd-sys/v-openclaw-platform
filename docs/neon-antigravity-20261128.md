# /neon：Gemini 4 Neon 跑在 Antigravity CLI 上（2026-11-28 CST）

状态：**VLab candidate 全部通过（`candidate-b9cec412`），未合入，未上 V。** 合入 dev 和上线都要 Tianyi 明确批准。

## 要求（Tianyi）

- 11/19：V 接 Google 模型，用他自己的 Gemini 订阅账号。他接受 Antigravity 条款第 6 条带来的封号风险。
- 11/28：`/neon` 就是「Antigravity CLI + Gemini 4 Neon」，做法参照 `/vcc`（Claude Code CLI），各方面保持一致，要支持 steer，思考档位用 high，首字要快。同时去掉系统提示里的 OpenClaw（去 OpenClaw 化，#629 的 S1 项）。

## 账号与模型

- Tianyi 的账号是 Google AI Pro。`agy models` 列出 `gemini-4-neon-{low,medium,high,xhigh}`，没有 Carbon，Carbon 目前只对 Ultra 开放。
- 登录：VLab 上 Tianyi 为 `lab-db91-parity` 单独登录了一次 agy，HOME 是 `/var/lib/agy-lab/home`，agy 版本 1.5.18。没有复制 relay 的令牌：新版 agy 刷新令牌时如果 Google 轮换了 refresh token，relay 那份会失效，Scene 跟着断。V 上需要再为 `openclaw` 用户登录一次。

## 被拦截的那一句

Google 的账号接口（relay 用的同一个）会精确匹配 OpenClaw 默认系统提示的第一句「You are a personal assistant running inside OpenClaw.」（不区分大小写），然后返回伪装成额度耗尽的 `429 RESOURCE_EXHAUSTED`。11/19 在 V 上逐项对照验证过，11/28 在 agy 路线上也复现了：agent 正文以这句开头时 agy 重试 7 次后报 429，换成 V 的身份句就成功。

修法是 `v-identity-line-v1`：系统提示第一句改为「You are V, Tianyi's personal agent.」，作用于 PI 和 CLI 的 full、minimal、none 三种模式。

- 源码：`vegekyd-sys/openclaw-versa` 分支 `versa/port-v-identity-line-20261128`，commit `52d03a420dd`。
- dist：`lab/patch-v-identity-line.mjs`、`lab/build-v-identity-line.mjs`，生成 `lab/release-files/v-identity-line/`，plan 为 `lab/v-identity-line.plan.json`。以 V 线上的 `system-prompt-params-B645JcX8.js` 为基线（sha `24d19663…`，VLab 字节相同）。
- 为什么不用插件的 `registerTextTransforms`：vlab-worker 进程不安装进程级的活动插件注册表，文本替换在 worker 里不生效，只在 Gateway 里生效。这会影响 #629 后续所有打算用文本替换做的项。
- 这句会改变 V **所有回合**的开场身份，不只是 `/neon`。

## Harness：`apps/v-antigravity`（对照 Claude Code）

| Claude Code（9.1 `extensions/anthropic`） | Antigravity（`runtime.js` / `backend.js`） |
|---|---|
| 插件自己执行（`prepareExecution().execute`），常驻 stdio live session | 同样。每个 OpenClaw 会话常驻一个 `agy --input-format stream-json --output-format stream-json` |
| 系统提示每轮都带（`--append-system-prompt-file`） | 系统提示写进自定义 agent `.agents/agents/v.md` 的正文，用 `--agent v` 选中。实测 21.6 万字节的正文生效，内容叠加在 agy 自带的工具定义之上 |
| OpenClaw 的工具走 loopback MCP（claude-config-file 格式） | 同一份主机配置，转换为 `.agents/mcp_config.json`（`serverUrl` + `headers`）。先激活 live session（激活后 MCP 令牌才生效），再通过 `tools/list` 取到全部工具（VLab 上 122 个）并设为 eager，模型直接看到 `mcp_openclaw_*` |
| 原生工具：Bash、文件、Web；后台类工具关掉 | agent 的 `tools` 白名单：`run_command`、`command_status`、`send_command_input`、`view_file`、`list_dir`、`grep_search`、`find_by_name`、`write_to_file`、`replace_file_content`、`multi_replace_file_content`、`read_url_content`、`search_web`，加上 `commandExecutionPolicy: auto`（V 这类 Linux 主机不支持 agy 沙箱）。调度、子 agent 和 agy 自带浏览器不开，这些由 OpenClaw 的工具提供 |
| `--disallowedTools mcp__openclaw__x` | 写进该 MCP 服务的 `disabledTools` |
| steer：写进运行中的进程；有未消化的插话时，结果出来后回合仍不结束 | 同样。agy 会把插话排成紧接着的下一轮，消化时会出现一个 `user_input` 步骤；回合一直保持打开，直到插话那一轮的结果也出来，两段并进同一条回复 |
| 续接：`--resume {sessionId}`，`session_id` | live 进程不在时用 `--conversation <id>` 续接，事件里取 `conversation_id`。backend 声明 `--resume`，core 算指纹时会忽略这个值，所以第二轮不会重启进程 |
| 图片：工作区路径 | 主机传来的 `--image` 路径转成 `@路径` 提及，agy 用 `read_file` 读图 |
| 思考档位转成环境变量 | 转成账号模型档位，默认 high，即 `gemini-4-neon-high` |
| 同一会话串行；原生压缩归 CLI | 同样 |
| 输出是 Claude stream-json，core 用 Claude 解析器处理：工具调用前写的话算 commentary（飞书卡片上的过程），回复只取最后一次工具调用之后的文字 | agy 的事件在 runtime 里转成同样的 Claude stream-json 记录（`createClaudeStreamTranslator`），backend 声明 `jsonlDialect: claude-stream-json`，由 core 的同一套代码解析。agy 自己的 `result.response` 会把 commentary 也拼进去，不用它 |
| 飞书卡片显示过程：`channels.feishu.visibleProgressRuntimes` 里有 `claude-cli`（插件默认值） | 加入 `antigravity-cli` |

**长时间不输出（看门狗）：** core 对插件执行的回合有「180 s 没有任何记录就停掉」的看门狗。Claude Code 生成工具参数时也会逐字流式输出，所以不会触发。agy 不会：模型在生成一个很长的步骤时（例如一次 `write_to_file` 写完整份 HTML deck），stdout 一个事件都没有。11/28 16:56–16:59 Tianyi 的「查 makaron.app 做 3D HTML deck」就是这样被停掉的：搜索和抓取都已完成，16:56:48 开始生成最后一步，179 s 后被看门狗杀掉。VLab 上单独复现，一次写大文件 stdout 静默 176 s。这段时间 agy 进程的读取字节数（`/proc/<pid>/io` 的 rchar，含 socket）每 5 s 增加 2–3 KB，空闲时只有约 90 B。runtime 据此判断模型仍在输出：静默超过 30 s 且最近 15 s 仍在收数据时，每 30 s 交给 core 一条 `system/status`（`agy_generating`）记录，回合不会被停掉。agy 没在收数据，或静默超过 15 min，就不再发这条记录，看门狗照常生效。这条记录不改变回复内容（已用 VLab 的 core 解析器核对）。飞书卡片在这段时间里保留之前的过程和工具行；agy 不报告思考和工具参数的进度，我们也不编造进度文字。

运行日志（Gateway 日志，带 `[v-antigravity]` 前缀）记录：进程启动和原因、MCP 工具数、每次工具调用、steer 入队，以及静默生成期间的保活（每分钟最多一行）。设置 `V_ANTIGRAVITY_TRACE=1` 会逐步记录。

**没有对齐的地方：**
- `nativeToolMode` 是 `always-on`。如果某个回合要求精确的工具集合（例如带 `toolsAllow` 的 cron、子 agent），core 会拒绝，这和 `/vcc` 的 selectable 不同。
- 带图片的插话走后续回合，与 `/vcc` 一致。
- 节点托管（node placement）未覆盖。

## 验收（VLab candidate `candidate-b9cec412`，2026-11-28 02:2x CST）

运行时是 V 的 dist 加上 `v-identity-line`；配置按 `scripts/gemini-neon-alias.mjs` 改，插件从 candidate 自己的目录加载。agy 1.5.18，用 Tianyi 的账号，模型 `gemini-4-neon-high`。

| 回合 | `/neon` | `/deepseek`（vlab-worker 对照） |
|---|---|---|
| 普通回复 ×3 | 3/3 正确；首字 8.0 s（首轮，含 agy 启动），之后 4.3 / 4.2 s | 1.4–2.4 s |
| 同一进程上的后续普通回复 | 3.9 s；其他 probe 测到 3.35–3.5 s | — |
| OpenClaw 工具 `memory_search`（MCP） | 调用到了 OpenClaw（`mcp_openclaw_memory_search`）。candidate 没有记忆索引，工具返回「index metadata is missing」，模型如实回复 0 | — |
| shell `hostname` | `HOST=VM-0-4-ubuntu`，6.1 s | — |
| 附件图片（纯蓝 PNG） | 「蓝色」，11.5 s | — |
| steer：`sleep 25` 进行到第 10 s 时插话「加上 KIWI」 | `steer queued into the live turn`，同一条回复：`MAIN-DONE\nMAIN-DONE KIWI` | — |

**飞书过程流式（11/28 17:1x CST，VLab 飞书上的 live candidate）：** Tianyi 第一次试 `/neon` 时卡片只有结果，没有过程：一是 `antigravity-cli` 不在飞书的过程白名单里，二是 agy 的中间文字被当成回复，最后的回复把「我先执行…」也拼了进去。改成 Claude stream-json 并加进白名单之后，发了一条「先说要做什么，执行 `sleep 10 && hostname`、`uptime`，再汇总」，每 2 秒读一次卡片：
- 17:14:47–17:14:57：卡片上逐条出现三句过程说明（「我将先执行…」「下面先执行 `sleep 10 && hostname`…」「主机名已拿到，接下来执行 `uptime`…」），下面一行显示当前工具（🧩 Run Command / Manage Task）；
- 17:15:00：最终答案到达，过程说明被收起，卡片只留一行汇总，和 `/vcc` 一样。
- 第一条带工具的测试（17:12:52 发出）：卡片在 18 s 时出现，最终答案的首字在 35 s，比答案早 16 s 就能看到过程。修之前卡片要等到答案出来才出现（Tianyi 那两次分别是 60 s 和 237 s）。

**长任务复测（11/28 17:33–17:46 CST，同一个 live candidate）：** 原样重发 Tianyi 的「你网上查下makaron.app 然后做个汇报deck给我 html形式 要有3D内容」。
- 第 16 s 出卡片。之后一直有过程：agent 自己的计划清单（调研 → 梳理大纲 → 开发 3D Deck → 验证）逐项打勾，下面一行显示当前工具（Web Search / Web Fetch / Read File / Run Command / Write File / Edit File）。
- 写 deck 那一步 agy 静默了 4 分 43 秒（17:36:45–17:41:28）。保活一直在发（日志最长「quiet 250s」），没有被看门狗停掉。
- 787 s 跑完，产出 `makaron-deck.html`（709 KB 单文件，内联 Three.js，10 页，每页一个 3D 场景，agent 自己用无头 Chrome 渲染核对过）。卡片最终显示完整的总结。
- **附件没发出去：** 卡片最后一行是「⚠️ makaron-deck.html: Delivery failed」。原因是 core 的本地读取策略（`hostReadCapability permits only … trusted generated HTML reports`）：回复里的 `MEDIA:` 只放行 OpenClaw 临时目录里的 HTML，或者带来源记录的 outbound 暂存文件，workspace 里的 HTML 一律拒绝。这和 runtime 无关：不经过任何 harness、直接调用 core 的 `createReplyMediaPathNormalizer`，用同一个文件也是同样的失败，`/vcc`、`/deepseek` 也会遇到。本 PR 不改这条策略，作为后续单独处理。

**首字对标 /vds、/vcodex（11/28 18:30–19:12 CST，同一台 VLab，同一个飞书 bot）：**

口径：飞书 create_time → 卡片首次推出正文（`[firsttext-e2e.1]`）；每条都按会话库核对过回复成功才计入。每组 5 条，问题固定。/vds、/vcodex 在共享 VLab（V 的配置，有效登录，「VLab 压测 23/22」），/neon 在 live candidate（「VLab 压测 21/20」）。candidate 关了 codex 插件，也不能复制 ChatGPT 登录，所以 /vds、/vcodex 只能在共享 VLab 测。冷的定义按各自真实的冷路径：/vds、/vcodex 是 `/new` 后的第一条（新会话、新线程）；/neon 是 agy 进程被回收（空闲 10 min 或重启）之后续接的第一条。candidate 里不能用 `/new`：之后会报 legacy transcript，这是已知的 VLab 问题，V 上不出现。

| | 冷 首字 P50（范围） | 热·短回复 首字 P50 | 热·带工具 首字 P50 / 首次可见 P50 | 热·短回复 agent 段 P50 |
|---|---|---|---|---|
| /vds（codex + DeepSeek Flash） | 4.7 s（3.7–15.2，15.2 是 Gateway 重启后第一条） | 3.5 s（3.2–5.5） | 5.8 / 4.9 s | 1.4 s |
| /vcodex（codex + gpt-6.2-sol high） | 4.9 s（3.6–9.6） | 3.2 s（2.9–3.6） | 3.1 / 3.1 s | 1.6 s |
| /neon 改前 | 11.4 s（9.2–27.9） | 7.0 s（6.4–10.3） | 10.6 / 6.2 s | 5.8 s |
| /neon 改后（固定工作目录） | 12.0 s（10.0–22.9） | 7.7 s（7.0–11.4） | 11.2 / 6.3 s（4/5，第 5 条撞上额度） | 6.4 s |

入站（飞书 → Gateway）三者都是 0.5 s；首字之后建卡片和推送约 1.2 s，三者相同。差距全在 agent 段。

**/neon 的 agent 段拆开（runtime 每轮一行 `turn timing`）：**
- 热回合：Gateway 交给插件 → 写入 agy < 5 ms；agy 收下输入 0.10–0.16 s；之后到第一段文字 4.3–7.6 s，全部是模型；文字出来到这一步结束 0.1–2.0 s（卡片要等这一步结束才知道这段是答案还是过程说明，和 /vcc 一样）。
- 每轮不会重发未缓存的 5 万 token：热回合第一轮调用的输入是 2.7–4.5k 未缓存 + 55–90k 缓存命中。未缓存部分是上一轮的回答、工具输出和这轮的消息。其中约 1–1.5k 是 OpenClaw 给 CLI 的提示上下文里重复的最近几轮（`#session:… User/Assistant…`），agy 自己已经有这些历史。这一项属于 OpenClaw 的 CLI 提示上下文，对首字的影响约 0.1–0.3 s，本 PR 不动。
- 冷回合 = 热回合 + agy 启动约 2.3 s（spawn → init 1.9–2.5 s，工具清单 tools/list 0.1–0.2 s）。
- **缓存在新进程上失效（已修）：** agy 把工作目录写进提示前缀，而每个新进程都用一个新的随机目录，续接时 5 万 token 全部未命中（改前 5 次冷回合缓存都是 0）。单独实测：同一会话、5.3 万 token 的提示，同目录续接命中 51k，换目录 0。改成每个 agy 会话固定一个目录（`runRoot/index/<conversation id>` 记录），进程结束时只删我们写的两个文件（提示和带 bearer 的 MCP 配置），目录保留，14 天未用才清掉。改后第 3–5 次冷回合命中 48–53k。但首字基本没变：Neon 在这个量级上，命中缓存主要省额度，不怎么省时间。
- **思考档位不是原因：** 同样 5.3 万 token 已缓存，high / medium / low 的热回合首字中位 3.8 / 3.5 / 4.2 s，思考都只有 35–100 token。保持 high。
- **工具调用多一次 Flash-Lite 审核：** agy 自带的安全监控（`agy_tool_safety` → `sir_flash_lite`）遇到不认识的命令（如 `nproc`）和每一次 MCP 工具都会额外调一次 LLM，约 1–1.5 s。这是 Google 管的安全控制，我们不关它，也不绕开它。
- **剩下的差距是模型：** 单独测 agy + Neon（5.3 万 token、无 MCP 工具）热回合首字 3.3–4.5 s；candidate 里真实会话是 4.3–7.6 s，多了 123 个 OpenClaw 工具和更长的历史。工具清单裁剪的效果还没测：测到一半 Tianyi 的 Google AI Pro 额度用完了（19:11 CST，「Individual quota reached … Resets in 2h36m」）。
- 对比：/vds、/vcodex 热回合的 agent 段是 1.4–1.6 s。

**12/03 跟进（Google 条款更新后，03:3x–03:46 CST）：**

条款（官方原文）：
- [FAQ](https://antigravity.google/docs/faq/)：明确允许「headless mode (`agy -p`)——including calling it as a tool or subagent from another harness」。[Terms §6](https://antigravity.google/terms) 也允许 custom agents、MCP、hooks 等扩展。`/neon` 现在走的就是这条被明确允许的路。
- 仍然禁止：在官方 runtime 之外的第三方软件里直接用 Antigravity 的 OAuth 令牌（所以 relay 直连 `v1internal` 仍不行）、把 harness 当作 raw model proxy、共享或转售额度。要直连，官方推荐 AI Studio / Gemini Enterprise 的 API key，按 token 计费。
- 违反条款只停 Antigravity 的访问，可以申诉，不影响 Google 账号。
- 额度（[Plans](https://antigravity.google/docs/plans)）：Pro「every five hours until the weekly limit is reached」，用量「correlate with the amount of work done by the agent」，没有公布具体数字。
- 三个页面都没有标日期。

首句拦截还在：同一个 agent，正文以「You are a personal assistant running inside OpenClaw.」开头时，agy 重试 7 次后报 `429 RESOURCE_EXHAUSTED`；换成 V 的身份句一次成功。`v-identity-line-v1` 仍然需要。

工具清单裁剪 A/B（candidate，RPC 口径，`AB_FIRSTTEXT`，三组各 1 冷 + 6 热）：

| 组 | 工具 schema | 热回合首个模型调用 | 热回合首段文字中位（范围） |
|---|---|---|---|
| 全部工具 | 122 个 / 129 KB（最大：automations 13 KB、browser 8 KB、skill_workshop 7 KB） | ~2.5k 未缓存 + 45–47k 缓存 | 7.7 s（5.4–12.3） |
| 不给 OpenClaw 工具 | 0 | ~2.5k 未缓存 + 22–24k 缓存 | 9.4 s（6.8–11.5） |
| 全部工具（复测） | 同第一组 | 同第一组 | 9.6 s（5.6–12.4） |

- 上下文减半没有让首字变快。首字是 Neon 自己的响应时间，和工具数量、上下文长度无关，波动很大，凌晨比 11/28 傍晚更慢。
- 冷回合之后的第一个热回合仍然 cache=0：Google 的隐式缓存要到第二次请求才生效。
- 飞书里答案要等这一步结束才推送：本轮从出第一段文字到这一步结束 0.3–3.5 s，中位约 1.6 s。这是区分「过程说明」和「答案」的代价，和 /vcc 一样。改成先流出答案，工具前的说明又会混进最终回复，这是产品取舍，未改。
- 新增插件配置 `mcpTools`：只把列出的 OpenClaw 工具声明给模型，默认全部，行为不变。日志里记每次 tools/list 的 schema 大小。

直连的估计：11/19 在 V 上直接重放同一条真实请求（5 万 token、129 个工具）到同一个模型端点，首字 medium 3.8–4.2 s、high 5.8 s，与 agy 热回合同一量级。agy 本身的开销很小（0.1 s 收下输入；冷启动约 2.3 s）。直连省不掉模型这一段，而且按条款要用付费 API key，没有再测。agy 最新版本是 1.5.22（我们固定在 1.5.18），没有升级测试。

**首字为什么之前慢、现在为什么是这个数：**
- 11/19 量到的 12–33 s，大部分来自测试隧道（VLab → 上海 → V）上传 188 KB 请求体的时间，不是 Google 慢。同一条真实请求（5 万 token、129 个工具）在 V 上直接重放，首字 medium 3.8–4.2 s，high 5.8 s。
- agy 路线下，同一进程上的热回合首字 3.4–4.3 s，基本就是 Neon high 处理 5 万 token 上下文的时间。首轮多出约 2 s 的 agy 启动和冷缓存。
- `/deepseek` 仍然更快（1.3–2.4 s）。

单元测试：`tests/v-antigravity.test.mjs` 10 个，用一个模拟 agy 常驻模式的假 agy，覆盖 live 进程、跨轮复用、steer 并进同一条回复、续接、进程中途退出、指纹变化重启；另用 agy 1.5.18 在 VLab 上的真实工具回合检查转换结果：commentary、工具、回复各归其位，工具 `ERROR` 和失败的结果也覆盖到。同一份真实记录也直接喂给 VLab 的 core 解析器（`createCliJsonlStreamingParser`）核对过：设了 `onCommentaryText` 时两句说明成为 commentary，回复只有最后一行；没设时（非飞书渠道）整段拼在一起，和 `/vcc` 一致。`scripts/gemini-neon-alias.test.mjs` 5 个；`lab/v-identity-line.test.mjs` 4 个。

**12/03 卡片对齐 /vcodex（09:3x–10:07 CST）：** Tianyi 要求和 /vcc、/vcodex 一样：文字一出来就流式显示；结果出来后整张卡片刷新成最终答案，过程不留在最终回复里。

先查了两者实际的样子：
- **/vcodex**（VLab，每 1.5 秒读一次卡片）：过程文字逐字流出（带工具的回合 10.5 s 出第一句），答案接在后面流出，最后整张卡片刷新成只有答案。短回复 4.9 s 出第一个字。
- **/vcc**：VLab 的 claude-cli 登录已过期，没法跑。V 上真实回合的 `[firsttext-e2e.1]`（只读）显示：过程文字每段写完才出现（首次推送中位约 6 s），答案在最后一次性出现。

core 对 Claude stream-json 的规则是：文字先攒着，下一个块开始时才放出去。/neon 原来每段文字要等 agy 把这一步做完才上卡片：中位 1.9 s，最多 4 s。

改法：translator 每收到一段 agy 文字，就立刻开一个新的文字块，core 当场把这段放出去。中间文字和答案都流式出现；结束时卡片照常刷新成最终答案（result 仍是最后一个工具之后的文字）。已用 9.1 core 的真实解析器（`createCliJsonlStreamingParser`）验证：每段文字在 agy 发出后当即成为 answer delta，最终输出不变。

live candidate 上读到的卡片（VLab 飞书，VLab 压测 20）：
- 短回复：冷启动 19.0 s 出「番茄工作」，21 s 出整段，最后是答案本身。
- 要求先说再做的工具回合：12.8 s 出第一句过程，每步之后追加一句，33.4 s 开始流答案，35.2 s 刷新成只有「汇总：…」。
- 普通工具任务（没要求讲过程）：10.6 s 出工具行「🧩 Run Command」，27.6 s 开始流答案，最后只剩答案。

和 /vcodex 的差别：飞书插件对非 codex 的 runtime，第一段答案文字一出来就收起过程区，之后的工具行不再更新。所以 Neon 如果在工具之间写了文字，后面的工具行就不显示了；Neon 平时调用工具前很少写文字，影响不大。答案流式期间，工具行有约 2 s 贴在答案末尾（「79🧩 Run Command」），最终卡片没有。要完全一样得改飞书插件，没做。

同口径首字（飞书 create_time→卡片首段正文，按会话库核对，15/15 成功）：

| | 冷 | 热·短 | 热·工具 首段答案 / 首次可见 |
|---|---|---|---|
| 11/28 改前 | 11.4 s | 7.0 s | 10.6 / 6.2 s |
| 12/03 本次 | 11.8 s | 8.9 s | 13.0 / 6.7 s |

中位数没有变好，原因有两个：
- 今天飞书投递有 4 次慢了 3.7–18.7 s（发送→Gateway 收到），与 /neon 无关。
- Neon 本身在 4–12 s 之间波动。

单看 agent 段，每一轮卡片首字都在 agy 出第一段文字后约 0.1 s；改前要等这一步做完，这批短回复会再晚 0.2–2.0 s（中位约 0.6 s）。RPC 口径（答案更长）省 1.6–1.9 s。

**12/04 撤回逐字流（生产 V 私聊）：** 上线后 Tianyi 在私聊里跑了一个 5 分钟的任务（「做个 report web 看下星擎 release 以及 cli 这一路的变化」）：Neon 先写一句，再连续调了约 15 个工具，中间不写字，最后给答案。卡片从 02:45:40 到 02:50:24 一直只有开头那一句，看不到任何工具行，`partial-update-queue` 一次都没进。原因就是上面那条「和 /vcodex 的差别」：逐字流把开头那句当成答案放出去，飞书插件（`vlab91CommentaryRetiresOnFinal`，codex、vlab-worker 以外的 runtime）随即收起过程区，`updateStreamingStatusLine` 之后全部返回，工具行不再画。12/03 判断「影响不大」是错的：问题不在工具之间写字，而在**任何**工具之前写了字，后面整轮的工具都看不到；VLab 的几次验收要么很短，要么每步之间都写了字，所以没暴露。和私聊/群、首轮/续接都无关。

改回按段判定（和 /vcc 一样）：一段文字后面跟工具就是过程说明，留在过程区，工具行照常更新；最后一段是答案，在回合结束时出现。用 V 同字节的 core 解析器（`cli-live-session-registry-Bux1JHPe.js` 83fe2b9f…，在 VLab 上直接调用，不碰 Gateway）喂同样形状的回合：改前开头那句是 answer delta、排在 15 个工具之前；改后它是 commentary，第一个 answer delta 在最后一个工具之后，最终输出不变。代价是每段文字要等 agy 把这一步做完才出现（中位约 0.6 s，最多约 2 s），答案不再逐字流出。要两者兼得，得改飞书插件，让 antigravity-cli 像 codex 一样在答案开始后仍保留过程区，这是 dist 改动，没做。

同一回合跑的是 `gemini-4-neon-low`：这个私聊会话的 `thinkingLevel` 存的是 `low`（会话级设置，优先于模型配置的 `thinking: high`，/vcc 等也一样）。在那个私聊里发 `/think high` 即可。

**agy 1.5.22（12/03 09:47–09:54 CST，RPC candidate，1.5.18/1.5.22 交替两轮，各 1 冷 + 4 热）：**

| agy | 冷 首段文字 | 热 首段文字中位（n=8） |
|---|---|---|
| 1.5.18 | 21.9 s | 6.8 s |
| 1.5.22 | 23.3 s | 8.3 s |

1.5.22 没有变快，差别在模型波动范围内；进程启动 2.1–2.4 s，1.5.18 是 2.6 s。20/20 成功，同一个登录目录两版来回切换没有问题。上线仍用 1.5.18；要换版本就把 `AGY_BIN` 指向新目录，重跑 `lab/candidate/neon-agy-version-ab.plan.json`。VLab 上的 1.5.22 在 `/opt/agy-lab/1.5.22/agy`，sha512 与官方 manifest 一致。

## 配置改动（`scripts/gemini-neon-alias.mjs`）

改的是 Gateway 的 `openclaw.json`；Worker 配置由它派生，保持 `antigravity-cli` 不变，这个 runtime 只在 Gateway 里跑。

| 位置 | 改动 |
|---|---|
| `plugins.load.paths`、`plugins.allow` | 加入 `/home/openclaw/.openclaw/extensions/v-antigravity`、`v-antigravity` |
| `plugins.entries.v-antigravity` | `config: { agyBin: /opt/agy/current/agy, agyHome: /home/openclaw/.agy-home, runRoot: …/openclaw-runs, defaultEffort: high, modelProvider: antigravity }` |
| `models.providers.antigravity` | `gemini-4-neon` 的目录条目（1M 上下文，`input: [text, image]`，cost 0）。没有 key，也不会被直接调用 |
| `agents.defaults.modelPolicy.allow` | 追加 `antigravity/*` |
| `agents.defaults.models`、`agents.entries.makaron.models` | `antigravity/gemini-4-neon` = `{alias: neon, agentRuntime: antigravity-cli, thinking: high}` |
| `channels.feishu.visibleProgressRuntimes` | V 和 VLab 都没设，插件默认是 `codex, vlab-worker, claude-cli`；改为默认值加 `antigravity-cli`。已经设了就在原列表后追加。回退时去掉它；剩下的等于默认值就直接 unset |

不改默认模型，也不改其他别名。`plugins.*` 的改动需要重启；飞书的列表在渠道启动时读取，也要重启才生效。

## 上线步骤（等 Tianyi 批准后由监控 session 执行）

1. 在 V 上用 Google 官方安装脚本装 agy：`bash install.sh --dir /opt/agy/1.5.18`，然后 `ln -sfn /opt/agy/1.5.18 /opt/agy/current`。目录属 root，agy 无法自更新，版本固定。
2. `sudo bash apps/v-antigravity/install.sh`：把插件装到 extensions 目录（root 属主，755/644），建好 `/home/openclaw/.agy-home`。
3. **Tianyi 登录一次**：`sudo -u openclaw -H sh -c 'cd /home/openclaw/.agy-home/work && HOME=/home/openclaw/.agy-home /opt/agy/current/agy --mode plan'`，选 Google OAuth，打开链接，把授权码粘回来。
4. 一次 `v-self-restart`，在 `--while-stopped` 阶段做两件事：
   - 用 promote 流程放上 dist 补丁 `lab/v-identity-line.plan.json`；
   - 跑 `node scripts/gemini-neon-alias.mjs apply /home/openclaw/.openclaw/openclaw.json --cli <openclaw.mjs>`。
5. 在测试群验收：`/neon`，然后普通回复、一条要跑命令的、一张图片、一次 steer。核对回复卡片显示的是 `antigravity-cli / gemini-4-neon`，Gateway 日志里有 `[v-antigravity] process start` 和 `mcp server openclaw: http eagerTools=…`。

## 回退

- 配置：`node scripts/gemini-neon-alias.mjs revert <config>`，按输出跑 `config unset` 和 `config set`；它会关掉插件并移除加载路径。或者直接恢复 v-self-restart 留下的备份。需要重启。
- dist：用 promote 流程的 undo 恢复 `system-prompt-params-B645JcX8.js`。
- agy 和它的登录可以留着，不影响别的东西。

## 风险

- 条款：用 Tianyi 个人账号的订阅驱动第三方 harness，可能被封号，Tianyi 已接受。用量计入他的 Pro 额度（五小时和周额度）。11/19 的测试中有十几条被 Google 识别出来的请求。
- 系统提示第一句会改变 V 所有回合的身份。上线后的第一轮，提示的稳定前缀会重新进缓存一次。
- agy 是外部二进制，没有公开的 stream-json 版本承诺。这次在 1.5.18 上验证；升级 agy 前要重跑 candidate。
- 每个活跃的 `/neon` 会话常驻一个 agy 进程，空闲 10 分钟回收；core 对 live session 的上限是 16 个。

## 历史：11/19 的账号桥路线

11/19 先做过一条路线：一个很薄的账号桥对外提供 Gemini API 格式，转发到 `v1internal`，跑在 vlab-worker 上。那次 VLab 验收也通过了（`candidate-744e291e`）。11/28 Tianyi 定下 `/neon` 走 Antigravity CLI，这条路线就从本 PR 移除了，代码留在本分支的 git 历史里（commit `c1ea4262` 及之前）。
