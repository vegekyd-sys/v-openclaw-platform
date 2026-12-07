# 不重启 Gateway 上新工具：节点 MCP 路线（VLab 验证，2026-12-07）

状态：VLab candidate 已验证，**未合入 dev、未动生产 V**。分支 `claude/node-mcp-zero-restart`。

## 结论

**能。** 装一次（需要一次 Gateway 重启）之后，V 上新增工具、改工具参数、删工具都不用再重启 Gateway：

- 新工具写成节点上的 MCP server（`openclaw node run` 的 `nodeHost.mcp.servers`）。
- 新增一个 MCP server：只重启节点，约 6 秒后发布，下一回合就能用。
- 同一个 MCP server 里加、改、删工具：发 `notifications/tools/list_changed`，节点自动刷新，0.05–0.21 秒后发布，连节点都不用重启。
- 只给本人用：由一个新插件 `v-node-tool-guard` 在 `before_tool_call` 里按发起人拦截。节点上新出现的工具默认就是「只给本人」，不用改任何 OpenClaw 配置。例外写在策略文件里，改完不用重启：地图 `v_map` 给所有人用（Tianyi 12/07 定），见下面「守卫策略文件」。

iPhone 工具（PR #757）和之后的地图工具都可以走这条路，前提是先搭一次下面「一次性安装」里的东西。

覆盖范围：worker（DeepSeek）、/vds、/vcodex 三个 harness 跑了真实回合并全部通过。/vcc 缺的身份已在 OpenClaw 核心补上（versa `189489fae06`，带单测）。但 **VLab 端到端未覆盖**：共享 VLab 的 Claude 登录已过期，Tianyi 定了不重新登录；用 fake claude 代替也没能跑通（见「/vcc」）。真实的 /vcc 端到端放在上线后，在 V 上 Tianyi 私聊里做。

## 怎么测的

脚本 `lab/candidate/node-mcp-zero-restart.mjs`，plan 是 `lab/candidate/node-mcp-zero-restart-{worker,vds,vcodex}.plan.json`。

- 私有 Gateway，用共享 VLab 的配置，走 V 对应 harness 的路线。
- 飞书入站走签名 webhook，所以每个回合都带渠道自己的发起人。
- 一个真实的 `openclaw node run`，带两个 stdio MCP server：`shelf` 的工具目录可以热改，`extra` 用来测「新增 server」。
- Gateway 整个过程只启动一次，每个阶段结束都核对 pid 没变。

| 步骤 | 做什么 | 判定 |
|---|---|---|
| A | 节点启动，发布 `shelf_zr_ping` / `shelf_zr_gone` / `shelf_zr_slow` | — |
| T1 | 本人调用 `shelf_zr_ping` | 回复里有工具返回的暗号 |
| B | 节点配置里加一个 server `extra`，**只重启节点** | `node.list` 出现 `extra_echo` |
| T2 | 本人调用 `extra_echo` | 暗号对上，节点侧 MCP 记到调用 |
| C | 热改 `shelf` 的目录：加 `zr_new`，给 `zr_ping` 加一个必填参数 `word`，删掉 `zr_gone` | `node.list` 反映这三处变化 |
| T3 | 本人调用 `zr_new`、带 `word` 调 `zr_ping`、尝试调 `zr_gone` | 两个暗号都对上，MCP 收到的 `word` 正确，`zr_gone` 没被调用 |
| T4 | 本人调用 `zr_slow`（25 秒）；调用进行中热加 `zr_late`，同一回合再尝试调 `zr_late` | 观察项 |
| T5 | 本人调用 `zr_slow`；调用进行中重启节点 | 观察项 |
| T6 | 陌生人在群里要求调用 `shelf_zr_ping` | 被守卫拒绝，MCP 收到 0 次调用 |
| T7 | （/vds、/vcodex）陌生人要求只能在 code mode 的 exec 里调用 | MCP 收到 0 次调用 |

## 结果

每次运行的摘要和 receipt（输入 hash、运行时、耗时）在 `docs/evidence/node-mcp-zero-restart-20261207/`。表里列出的这几次 receipt，被测文件的 hash 和本分支提交的文件逐一一致。

| harness | receipt | 结果 | Gateway pid |
|---|---|---|---|
| worker（deepseek-flash，vlab-worker） | candidate-59ceb95f | 全部通过 | 不变 |
| /vds（vds-deepseek-flash，codex） | candidate-688d27a1 | 全部通过，含 T7 | 不变 |
| /vcodex（gpt-6.2-sol，codex） | candidate-63f0175d（含 T7）；candidate-6f7ac31a（第一次，T1–T6） | 全部通过 | 不变 |
| /vcc（claude-cli） | candidate-0d03f7f5（探针） | **端到端未覆盖**：只有单测和 dist 重建；fake claude 没被调起，见「/vcc」 | 不变 |

### 多久能看到新工具

| 变化 | 发布到 Gateway（`node.list`） | harness 什么时候能用 |
|---|---|---|
| 新增 MCP server（重启节点） | 6.1–8.0 秒，其中停节点约 2.8–3.1 秒 | 发布后的下一个回合，三个 harness 都能用 |
| 热改目录（加、删、改参数） | 0.05–0.21 秒 | 下一个回合 |
| worker 拿到快照 | 下一次派活时随请求附带，写入 0.04–0.07 ms | 同上 |

/vds、/vcodex 在工具变化后的下一回合没有看到额外耗时：T2 4–6 秒、T3 7–12 秒，和 T1 同一量级，日志里也没有线程重建。

### 在途回合会怎样

- **回合开始时工具表就定了。** 回合进行中新加的工具，本回合看不到。三个 harness 的 T4 都回复 `NO_SUCH_TOOL`，下一回合才能用。
- **热改目录不影响正在进行的调用。** T4 里 `zr_slow` 正常返回，三个 harness 都一样。
- **节点重启会让正在进行的调用失败。** T5 里调用直接返回 `MCP_SERVER_UNAVAILABLE: node host disconnected during MCP tool call`，模型如实报错，不会自动重试。所以新增 server 要挑没有在途调用的时候；只改目录（`list_changed`）没有这个问题。
- 热删一个工具后，如果在途回合的工具表里还有它、又去调用，节点会拒绝（`MCP_TOOL_UNAVAILABLE`，节点只放行当前已发布的工具）。这一条是读代码得出的，没有单独测。

### 只给本人用

守卫拿到的身份来自宿主的 `requester` 上下文：`channel`、`senderId`、`senderIsOwner`，不读工具参数。

- **worker**：陌生人被拒（`role=worker … nodes=worker-snapshot`），MCP 0 次调用；本人 T1–T3 正常调用。
- **/vds、/vcodex**：本人放行（`basis=sender actor=feishu:ou_775…`），陌生人被拒（`senderIsOwner=false`），MCP 0 次调用。/vds 每次调用守卫会记两条日志：Codex 的 PreToolUse 中继一次、OpenClaw 工具包装一次，T6 的回复是 `Tool call blocked by PreToolUse hook: …`。/vcodex 每次调用只记一条。
- **T7（code mode）**：
  - /vds 群里没有 code mode，回复 `NO_CODE_MODE`。
  - /vcodex 被拒，MCP 0 次调用。但 transcript 里记的是一次直接调用 `shelf_zr_ping`，无法证明模型真的在 exec 里调用了。所以「code mode 绕不过守卫」这一点**没有被实测证实**。
  - 理由是：守卫挂在 OpenClaw 自己的工具包装上，Codex 的工具调用（包括 code mode 里嵌套的调用）最终都要回到这层执行。要证实，需要一个确定走 exec 的回合，或者直接驱动 code-mode host。
- 中途发现并修掉一个洞：worker 子进程里 `api.runtime.nodes` 不可用（报错 `Plugin node runtime is only available inside the Gateway`），守卫一开始认不出节点工具，陌生人调用被**放行**了（worker-2 那次）。修法是 worker 补丁写入快照时，同时把节点工具名挂到全局 `Symbol.for("openclaw.v.nodePluginToolNames")`，守卫在 worker 里读它。修好后 worker-3、worker-4 两次都拒绝了陌生人。

## /vcc（claude-cli）

### 原来缺什么

claude-cli 通过 Gateway 的 MCP 回环（`/mcp`）调用工具，节点工具会出现在回环的 `tools/list` 里。问题在身份：9.1 的回环在跑 `before_tool_call` 时，`hookContext` 不带 `requester`（`src/gateway/mcp-http.ts`；dist 是 `mcp-http-BL3X6y4w.js`）。守卫拿不到身份就拒绝，所以**本人在 /vcc 里也会被拒**。失败时是关着的，陌生人绕不过去。

#181/#182 修的是另一层：工具构造（`createOpenClawTools` 的 `requesterSenderId`），不是 hook 的上下文，所以对节点工具没用。

### 修法（OpenClaw 核心，最小改动）

源码：`openclaw-versa` 分支 `versa/port-loopback-hook-requester-20261207`，提交 `189489fae06`，可 fast-forward 到 `versa/main` 52d03a420dd，未合入。

- 新函数 `resolveMcpLoopbackHookRequester(context, auth)`（`mcp-http.request.ts`），回环每个 HTTP 请求算一次，放进 hook 的 `requester`。
- **channel、accountId、senderId 只取自 Gateway 签发的 CLI grant**（`boundClientGrant`，子进程改不了，宿主每回合签发）。
- 只凭 bearer 令牌认证的调用（请求头可伪造），只给令牌本身证明的 `senderIsOwner`，不给 sender。
- claude 进程和模型输入都影响不到这几项。
- 单测：`src/gateway/mcp-http.test.ts` 新增两条。owner grant 放行、陌生人 grant 拒绝、伪造请求头不生效；只有令牌时只给 owner 位。gateway 套件 110/110；去掉修复后新增的两条失败。

dist 补丁：`lab/build-loopback-hook-requester.mjs`。它在 V 的字节（`c10aece4…`，即 #573 那版）上做三处锚定替换，产物是 `lab/release-files/loopback-hook-requester/mcp-http-BL3X6y4w.js`（`715f6d64…`）。`release/source-map.json` 把它映射到 `versa:189489fae06`。`lab/loopback-hook-requester.test.mjs` 从 captured 的 V 字节重建，要求逐字节一致。

### 怎么测的（不登录 Claude）

VLab 的 Claude 登录已过期，Tianyi 定了不重新登录。所以用 `lab/candidate/fake-claude.mjs` 代替 `claude` 可执行文件，其余都是真的：OpenClaw 建回合、签 grant、写 MCP 配置、复用 live 进程，Claude Agent SDK 0.3.241 拉起子进程。fake 用标准 MCP 客户端连回环，对 prompt 里每条 `FAKECC call <tool> <json>` 调用一次工具，并按 pid 记日志。

- fake 按 npm 的方式装成 `@anthropic-ai/claude-code` 的包目录（`bin/claude` → `node_modules/@anthropic-ai/claude-code/cli.js`），放在 Gateway PATH 的最前面。
- plan：`lab/candidate/node-mcp-zero-restart-vcc.plan.json`（守卫 + 回环补丁）、`…-vcc-control.plan.json`（只有守卫，对照）。

### 结果：fake 没被调起，端到端未覆盖

三轮 candidate（`candidate-ff35f376` 对照、以及之前两轮）里，/vcc 回合都报 `Not logged in · Please run /login`，fake 的日志是空的。探针 `candidate-0d03f7f5`（`ZR_VCC_PROBE=1`，plan `lab/candidate/node-mcp-zero-restart-vcc-probe.plan.json`）查到：

- Gateway 进程的 PATH 第一项是 fake 所在目录；在这个 PATH 下，`command -v claude` 解析到 fake。
- 在服务器上直接调用 9.1 dist 自己的 `resolveExecutablePath('claude')`，带同样的 PATH，返回的也是 fake。
- 但 Gateway 实际拉起的子进程是 **`/usr/bin/claude`（绝对路径）**，参数就是 SDK 的那一套。
- 已排除的来源：dist 里没有写死 `/usr/bin/claude`；配置和状态库里没有存这个路径；anthropic 插件的 `normalizeConfig` 不改 command；`loadShellEnvFallback` 只补缺失的变量，不改 PATH。

所以 9.1 在 PATH 之外还有一处决定 claude 可执行文件的地方，时间内没定位到。结论：**/vcc 的修复只有单测和字节级证据**。

- versa 单测：owner grant 放行，陌生人 grant 拒绝，伪造请求头不生效。
- `lab/loopback-hook-requester.test.mjs`：从 V 字节重建并逐字节一致；从 dist 里抽出新增函数，按 grant / 只有令牌两种情况断言。
- **没有**在一个真实 Gateway 里看到 /vcc 回合经过守卫被放行或拒绝。上线后第一件事就是下面的 V 私聊验收。补丁万一不生效，失败也是关着的：本人在 /vcc 里调节点工具被拒，陌生人同样被拒，不会放行。

`lab/candidate/fake-claude.mjs` 和 vcc 的几个 plan 留在仓库里，找到那处之后可以直接重跑。

### 覆盖不到的地方

- **真 Claude Code 怎么缓存工具表。** fake 每条消息都重新 `tools/list`；真 Claude Code 在进程启动时列一次，之后只在收到 `notifications/tools/list_changed` 时刷新，而 9.1 回环从不发这个通知。
- **进程复用。** live 进程空闲 10 分钟才回收。是否换新进程，看指纹里的 `promptToolNamesHash`，它只对排序后的工具名求哈希。
  - 新增或删除工具会改变工具名，OpenClaw 会关掉旧进程、用 `--resume` 开新进程，真 Claude Code 重新列表，能看到新工具。
  - **只改参数**（工具名不变）时，进程被复用，真 Claude Code 很可能继续用旧参数表。这一点是推断，没有实测。
  - 补救办法有两个：改参数时同时换工具名（例如加 `_v2`）；或者核心补丁把参数结构也算进指纹。前者不用改代码，建议先这样约定。
- 每回合的身份不受进程复用影响：每回合的 grant 都会转到 live 进程的 bearer 上（`adoptProcessToken`）。

### 上线后在 V 上的真实 /vcc 验收（Tianyi 私聊，不在业务群）

1. 私聊发 `/vcc`，再问「上海新天地附近的川菜」。预期：调用 `v_map`，回复里有高德数据；守卫日志 `allowed v_map … basis=sender actor=feishu:<Tianyi>`。
2. 让另一个人在测试群 @V 问同样的问题。预期：守卫 `refused … senderIsOwner=false`，节点 MCP 0 次调用。
3. 工具变化：节点上新增一个 server（只重启节点），下一条 /vcc 消息能用；看 `cli live session` 日志，确认换了新进程（工具名变了）。
4. 全程 `systemctl show -p MainPID` 不变，`workers>0`。

## 一次性安装（需要一次 Gateway 重启）

Gateway 运行中写 `plugins.*` 会触发热重载，有把 worker 池关掉的风险（记忆 config-hot-reload-kills-worker-pool）。所以配置一律在 Gateway 停着的时候写，和代码在同一次启动里一起生效。

### V 上：一次重启

1. **合入 dev，在共享 VLab 验收通过**（下一节）。
2. **放代码，不重启**：`node scripts/promote-to-v.mjs --release <VLab release> --name <name> --owner <o> --apply`。
   - 它只换文件：core dist 的 `mcp-http-BL3X6y4w.js`、production-worker 的四个文件、新目录 `~/.openclaw/extensions/v-node-tool-guard`（`scripts/lib/runtime-components.mjs` 的 `node-tool-guard` 组件）。
   - V 上的 `plugins.allow` 没列这个插件，所以新目录在重启前不会被加载。dist 和 worker 文件也要等下一次启动才生效。
   - 同一个 release 若还带 #755（看板 `runtime-api-1CCazqtv.js`），一起放进去，同一次重启生效。两者不改同一个 dist 文件。
3. **把 `configure-v-node-tool-guard.mjs` 拷到 `/opt/v-sentinel/`**（root，0755），先在 V 上跑 `plan` 看两份配置会改什么。plan 只读，Gateway 在跑也可以。
4. **唯一一次重启**：
   ```sh
   sudo v-self-restart --reason "node tool guard + loopback requester: activate" --requested-by "<Tianyi 原话、时间>" \
     --if-busy abort --idle-timeout 3600 --delay 0 \
     --while-stopped "/opt/node-v22.23.1/bin/node /opt/v-sentinel/configure-v-node-tool-guard.mjs apply"
   ```
   - 停服后，v-self-restart 先备份 `openclaw.json` 和 `worker-openclaw.json`，再跑 apply 写两份配置。apply 还会建策略文件 `~/.openclaw/node-tool-policy.json`（内容见下面第 5 项）；文件已存在就不碰。
   - 写完两份配置都要过 `openclaw config validate`，再启动。任何一步失败，两份配置按字节恢复，用原配置启动。
   - `owners` 取自 V 配置自己的 `commands.ownerAllowFrom`，脚本和仓库里都不写 open_id。
5. **起来以后、不再重启**：
   - 日志里有 `v-node-tool-guard: registered role=gateway owners=N policyFile=set`；`vlab.workers.status` 的 workers 大于 0。
   - 装本机工具节点（systemd 单元，见下面第 3 条），`openclaw nodes approve <id>`。节点上挂地图 server `v`（PR #761）。这一步只启动节点，不碰 Gateway。
   - 按「上线后在 V 上的真实 /vcc 验收」走一遍；worker 默认模型、/vcodex、/vds 各问一次地图。
6. **回滚**：`configure-v-node-tool-guard.mjs revert` 也只能在停服时跑，用 `v-self-restart --while-stopped "… revert"`。代码用 `promote-to-v --undo <备份目录>`。

### 共享 VLab 上：两次重启

`vlab.mjs` 的 deploy 会在启动后核对配置 hash 和 stage 时一致（`Configuration changed since staging; restage`），所以代码和配置不能在 deploy 那一次重启里一起换。只能分两次：
1. `vlab.mjs stage` / deploy 代码。新目录不在 `plugins.load.paths` 里，不会被加载。
2. stop，跑 `configure-v-node-tool-guard.mjs apply`（脚本带共享 VLab 的路径），再 start。

V 上把这两步合成一次的做法（上面第 2–4 步），在 candidate 里按同样的顺序演练过，见「一次重启的演练」。

### 一次重启的演练（candidate-d702a9f5，@4f9419e2，全部通过）

plan `lab/candidate/node-mcp-zero-restart-activate.plan.json`（`ZR_ACTIVATE=while-stopped`，worker harness），文件和 V 要上的一样：守卫目录、production-worker 四个文件、回环补丁 `mcp-http`。顺序照 V 来：

1. Gateway 带着新文件起来，配置里还没有守卫（相当于 V 上 `promote-to-v --apply` 之后、重启之前的状态）：守卫没有加载。
2. 停掉 Gateway，跑 `configure-v-node-tool-guard.mjs apply`，耗时 79 ms。两份配置各改三处（`plugins.load.paths`、`plugins.allow`、`plugins.entries.v-node-tool-guard`），策略文件新建。
3. 再启动这一次，32.8 秒就绪：`v-node-tool-guard: registered role=gateway owners=1 policyFile=set`。
4. 之后所有场景都在这一个 pid 上跑：新增 server、热改目录、陌生人在 worker 路径被拒、本人放行，T1–T7 全过，Gateway 没有再重启。

证据：`docs/evidence/node-mcp-zero-restart-20261207/activate.json`。没覆盖的是 v-self-restart 本身（空闲闸门、备份、`config validate`、失败回滚）。这部分由它自己的演练 `lab/candidate/self-restart.plan.json` 覆盖（场景 E/F：停服期间改两份配置的成功和失败回滚）。

### 要装的东西

1. **worker 同步节点工具**：`lab/release-files/worker-node-plugin-tools/`，共四个文件：`index.mjs`、`worker.mjs`、`worker-pool.mjs`，加上新文件 `node-plugin-tool-sync.mjs`。
   - 这是修复分支 58539be5 rebase 到当前 dev 后的结果，基线是 V 现在跑的 production-worker 字节（`9619b65f` / `f90826ec` / `dcfc36ff`，capture `release-20261206-db91-bounded.worker`）。构建脚本用 `--base <目录>` 并校验 hash；测试直接从这份 capture 重建并逐字节比对。
   - 上线前要重新读 V 线上字节：hash 不同就在线上字节上重建（见记忆 release-artifact-rebase-trap）。
   - `index.mjs`、`worker-pool.mjs` 在 Gateway 进程里加载，只 roll worker 不够。
2. **`v-node-tool-guard` 插件**：`apps/v-node-tool-guard/plugin`，要同时加进 `openclaw.json` 和 worker 的 `worker-openclaw.json`（worker 回合的工具在 worker 子进程里执行）。
   - 两份配置都由 `scripts/configure-v-node-tool-guard.mjs apply` 在停服时写入：`owners` 取自 `commands.ownerAllowFrom`，`policyFile` 是 `~/.openclaw/node-tool-policy.json`，`allNodeTools: true`。
   - 之后的策略改动都写这个文件。它每次调用时按 mtime 重新读，不算配置变更，不会触发重载，也不会 roll worker。
3. **V 本机常驻一个工具节点**：systemd 单元跑 `openclaw node run --host 127.0.0.1 --port <gateway>`。
   - 用独立的配置和状态目录。环境变量要清掉继承来的 `OPENCLAW_*` / `VLAB_*`，否则状态库路径会和 Gateway 撞上。
   - 配置写 `browser.enabled=false`、`nodeHost.browserProxy.enabled=false`、`nodeHost.mcp.servers`。
   - 第一次连上后要做一次 `node.pair.approve`（`openclaw nodes approve <id>`）。不批准的话命令面里没有 `mcp.tools.call.v1`，工具会一直是空的。
   - 加节点本身不需要重启 Gateway，可以放在同一个窗口里一起做。
4. **/vcc 的回环补丁**：`lab/release-files/loopback-hook-requester/mcp-http-BL3X6y4w.js` → `openclaw/dist/`，基线 `c10aece4…`。上线前重读 V 的字节：hash 不同就用 `lab/build-loopback-hook-requester.mjs --base` 在线上字节上重建。
5. **守卫策略文件**（apply 第一次建好，Tianyi 12/07 定）：
   ```json
   {"public":["v_map"],"publicVisitors":["v_map"],"directOnlyArgs":{"v_map":["at","details"]}}
   ```
   - `v_map` 给所有人用：群里其他人、公开语音访客都能调用。
   - 位置 `at` 和 `details` 只允许直接调用 `tools.invoke` 时带，模型调用时带上一律被拒，本人也一样。这条管的是隐私，不是权限。
   - 其他节点工具（以后的 iPhone 这类个人设备）默认仍只给本人用，公开语音访客也拿不到（6c4fc5df）。
   - 放开的工具守卫不拦，但每次调用记一行 `v-node-tool-guard: allowed v_map … why=public actor=feishu:<发起人> owner=<是否本人>`，事后能查到谁用过。
   - 改这个文件不用重启，守卫按修改时间重读。测试：`tests/configure-v-node-tool-guard.test.mjs` 的 initial policy 一项。

不需要改的：`gateway.nodes.pluginTools` 默认就是开的；V 的 `tools.profile=full` 放行节点工具（`node-mcp`）。这两点 candidate 里没改配置就验证过了。

## iPhone 工具（PR #757）和地图工具怎么迁

- **iPhone**：把 `apps/v-iphone/plugin/core/client.js` 包成一个 stdio MCP server，挂在 V 本机工具节点的 `nodeHost.mcp.servers.iphone` 下。工具会变成 `iphone_look` 这种 `<server>_<tool>` 的名字。
  - 身份检查从插件挪到守卫，插件里 `identity.js` 那套就不用了。
  - Bearer 令牌文件由 MCP server 自己读，不经过 Gateway。
  - 坑照旧：Codex strict-compat 下，数组元素的 object 要显式写 `additionalProperties: true`。
- **地图**（PR #761，`apps/v-map`，`node apps/v-map/build.mjs <dir> --mcp` 打包）：节点配置 `nodeHost.mcp.servers.v` 跑 `mcp/server.mjs`，工具名 `v_map`。环境变量 `V_MAP_KEY_FILE`（openclaw 属主、600，不打印）、`V_MAP_RELAY_URLS`、`V_MAP_RELAY_TIMEOUT_MS`、`V_MAP_STATE_DIR`。
  - VLab candidate（集成分支 `claude/zr-map-integration-20261207` @da7c39ec，即本分支 + #761）：真实 worker 回合调用 `v_map` 3 次，拿到高德的川菜和步行路线；20 次查询 p50 2.4 s，工具开销 p50 40 ms。卸载用时 0.8 s，卸载后调用被拒；装回 13.3 s 后能用。两次 Gateway PID 都没变。公开访客被守卫拒绝（`why=public-visitor`）：这是当时的策略，12/07 起 `v_map` 改为也给公开访客用（上面第 5 项）。receipt `candidate-7da4e945`。
- **限制**：工具名不超过 64 字符；每个节点最多 128 个工具描述，总字节数也有上限；工具结果标记为网络来源，报错时会带「EXTERNAL, UNTRUSTED」的安全提示。

## 风险与注意

- 新增 server 要重启节点，这期间该节点上的在途调用会失败（见 T5）。只改目录（`list_changed`）没有这个问题。
- 守卫在 Gateway 里用 `nodes.list`，缓存 3 秒。如果一个工具名在缓存里查不到，会立刻刷新一次，所以新工具一出现就被看作节点工具。
- 守卫只认节点工具和 `ownerOnly` 规则。普通插件工具（例如现在 PR #757 的写法）不归它管，继续由插件自己做身份检查。
- 节点工具的执行走 `node.invoke`，节点进程挂了不影响 Gateway。
