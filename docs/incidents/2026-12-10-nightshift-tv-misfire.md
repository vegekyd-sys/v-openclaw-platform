# 夜班 worker 误控家里电视：deepseek-flash 误调 MCP 命名空间（2026-12-10）

时间均为 CST。

## 现象

- Tianyi 反映家里的小米电视总被打断（暂停、开关屏、调音量、乱发指令）。
- `v-tv-mcp-bridge` 日志里 `tools/call` 次数：12-05 17、12-06 29、12-07 70、12-08 273、12-09 164、12-10 截至 14:41 81。
- 调用全部来自 makaron agent 的 Codex 线程，模型是 `deepseek-flash`（/vds），绝大多数是 Night Shift 看板 worker。

## 根因

**1. deepseek-flash 想调平台工具时，会落到 `mcp__*` 命名空间里的工具上。**

- makaron 的 Codex 线程（Codex 0.169.1，DeepSeek `wire_api = "responses"`）同时有三类工具：
  - Codex 内置工具（`exec_command` 等）；
  - OpenClaw 的约 88 个动态工具，都是裸名（`workboard_*`、`progress_card`、`message`…）；
  - 少数 `mcp__*` 命名空间：`mcp__xcodebuildmcp`（约 51 个工具）、`mcp__xiaomi_tv_remote`（6 个）、`mcp__openai_api_key_local_confirmation`（1 个）。
- 模型想调 `workboard_heartbeat` / `workboard_complete` / `view_image` 等裸名工具时，经常发出的是某个命名空间里的零参数工具：`session_show_defaults`、`tv_status`、`confirm_openai_api_key_local_destination`。
- 它自己的推理里写着「I asked for workboard_heartbeat and got mcp__xiaomi_tv_remote::tv_status」。错误调用进入历史后会连环发生：例子 rollout 14-20-22 里 4 分钟内依次误调了 `tv_status`×5、`tv_command("测试")`、`tv_screen on`、`tv_volume 22`、`tv_pause`，全部真实作用在电视上，最后它改用 CLI 才交了卡。
- 同一版 Codex 下 GPT 模型的线程没有这类误调。
- 也会凭空拼出不存在的名字（`mcp__workboard_list`、`mcp__openclaw_direct::heartbeat_respond`），这类返回 `unsupported call`，无害。

**2. 不是 12-07 的新回归，是夜班量变大。**

逐日统计 makaron 的 rollout（发生过电视误调的线程数 / 线程总数）：

| 日期 | 线程 | xcode 误调线程 | 电视误调线程 | 电视误调次数 |
|---|---|---|---|---|
| 11-25 | 1665 | 519 | 106 | |
| 11-26 | 1178 | 44 | 22 | |
| 11-27 | 828 | 8 | 7 | |
| 11-28 | 328 | 1 | 1 | |
| 11-29 | 273 | 5 | 1 | |
| 11-30 | 1146 | 161 | 53 | |
| 12-01 | 1960 | | 104 | 149 |
| 12-03 | 1922 | | 136 | 183 |
| 12-05 | 376 | | 16 | 17 |
| 12-06 | 341 | | 19 | 29 |
| 12-07 | 881 | | 35 | 70 |
| 12-08 | 1998 | | 166 | 273 |
| 12-09 | 1648 | | 117 | 164 |

- 12-05、12-06 是夜班低谷，12-08 是高峰；误调比例一直在 5%–8% 的线程。电视误调次数与桥接日志逐日吻合。

**3. 大号 MCP 命名空间会放大漂移；11-26 的停用被 11-29 的账号同步顶掉了。**

- 11-26 Gateway 任务数事故（`docs/incidents/2026-11-26-gateway-tasks-max-crash-loop.md`）时，把远程插件 `build-ios-apps`、`defense-factory` 的目录移走了。之后 xcode 误调从 519 个线程降到 1，**电视误调也从 106 降到 1**。
- 11-29 22:05，ChatGPT 账号同步把整个 `plugins/cache/openai-curated-remote/` 重新下载了一遍，`build-ios-apps` 回来了。11-30 起两类误调同时回升。没有任何检查发现，持续了 11 天。
- `config.toml` 里的 `[plugins."build-ios-apps@openai-curated-remote"] enabled = false` 和 `remote_plugin = false` 都挡不住已下载的远程插件；起作用的是把目录移走。
- 资源代价：12-10 15:19 时 V 上有约 85 份 xcodebuildmcp（每份 npm + sh + node 3 个进程，共 255 个），合计 RSS 约 19 GB，另有 84 个 openai-developers MCP 进程；swap 已用 6.6 GB。

**4. 电视 MCP 对所有会话可见。**

- `mcp.servers.xiaomi-tv-remote` 是全局配置，Codex 把它投影成每个线程的 `mcp_servers`，夜班 worker 也拿得到。
- 另有节点「V HA Lab」托管的 5 个 `xiaomi-tv_tv_*` 动态工具（不经过桥接）。12-08 到 12-10 调用 0 次，暂时不是问题源。

## 处置（12-10 15:19–15:20，Tianyi 授权）

全部可逆，没有重启 Gateway，也没有写 `openclaw.json`。

1. 停用电视桥接：`systemctl stop` + `disable v-tv-mcp-bridge`。
   - 恢复：`sudo systemctl enable --now v-tv-mcp-bridge`。
   - Gateway 侧在每个会话启动时打一行 `[bundle-mcp] failed to start server "xiaomi-tv-remote" … ECONNREFUSED`，立刻失败，不卡回合。
2. makaron 的 Codex 主目录：把 `build-ios-apps`、`defense-factory`、`openai-developers` 三个插件目录移到 `/home/openclaw/.cache/codex-remote-plugins-disabled-20261210/`；`config.toml` 里 openai-developers 改为 `enabled = false`（备份 `config.toml.bak-tv-drift-20261210`）。
   - 只改 `enabled = false` 不够：运行中的 app-server 改完后仍在为新线程起 openai-developers。
3. 按 PID 结束 255 个 xcodebuildmcp 进程、84 个 openai-developers MCP 进程。V 已用内存 27.4 GB → 15.4 GB。

### 处置后核对

- 15:20 之后新开的线程里，`mcp__*` 误调为 0；xcodebuildmcp、openai-developers 进程没有再起。
- 两个 15:19 改动前就开好的线程又误调了 `session_show_defaults` 和 `confirm_openai_api_key_local_destination`，因为进程已结束，都返回 `tool call failed`，没有副作用。
- 桥接已停，电视不可能再被这条路径调用。

## 防复发：哨兵检查（本 PR）

- `scripts/v-sentinel/sentinel.py` 新增 `codex_plugin_mcp`：每次巡检列出各 agent `codex-home/plugins/cache/<市场>/<插件>/<版本>/.mcp.json`（固定深度，不递归），出现白名单以外的插件就往飞书告警，并写明处理办法。
- 白名单按 agent 区分：只放行 v-codex 在 `config.toml` 里明确启用的 canva、google-drive（GPT 模型，远程 url 型，不起本地进程）。
- 12-10 在 V 上只读试跑：现在返回空；把这次移走的三个目录当作缓存时，会告警。

### 改为自动移走（12-10 下午，Tianyi 决定）

- ChatGPT 账号里的远程插件是跨端同步的，Tianyi 的 Mac 上 Codex 要用 `build-ios-apps`，所以**不卸载**。
- 哨兵因此改为自动处理：发现后把插件目录移到 `/home/openclaw/.cache/codex-plugins-quarantine/<时间>/<agent>/<市场>/<插件>`，结束这个插件起的 MCP 进程，并发一条飞书通知（同一插件一天最多一条）。只有移不走时才告警。
- 进程怎么认：只认 Codex 用户、挂在 `codex` 进程下的进程；声明里有 `cwd` 的按工作目录在插件内来认，没有 `cwd` 的（xcodebuildmcp，Codex 在会话目录里启动它）按声明的每个非 `-` 参数都出现在命令行里来认（npx 会把进程标题改写成 `npm exec xcodebuildmcp@latest mcp`），再连同子进程一起结束。
- VLab 主机上用真实 `/proc` 端到端验证过：结束了 `npm exec → sh → sleep` 这条链，同一个假 `codex` 下无关的 shell 没被动。

## 遗留

- 电视桥先不恢复，之后和 voice V 联动重做。
- **电视要不要恢复，怎样收口**：
  - (a) 只给 Tianyi 本人发起的会话。9.1 的 Codex 扩展已有「受限工具面」（`buildRestrictedToolConfigPatch` 把继承的 MCP 设为 `enabled: false`），但 workboard 派发不传 `toolsAllow`，要改代码（openclaw-versa）才能让夜班线程不带电视。
  - (b) 电视写操作要用户明确要求：可以在桥接里拒绝写操作，或者只暴露 `tv_status`；但桥接不知道是哪个会话在调，只能一刀切。
  - 在 (a) 落地前，桥接保持停用。Tianyi 自己的会话仍可通过「V HA Lab」节点的 `xiaomi-tv_tv_*` 控制电视（没有 `tv_command`）。
- **漂移本身**：去掉三个 MCP 命名空间后，模型仍可能发出不存在的 `mcp__*` 名字或误入 `openclaw_direct` 命名空间（exec、process、view_image）。前者返回 `unsupported call`；后者需要继续观察。
