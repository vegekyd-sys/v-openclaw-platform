# 不重启 Gateway 上新工具：节点 MCP 路线（VLab 验证，2026-12-07）

状态：VLab candidate 已验证，**未合入 dev、未动生产 V**。分支 `claude/node-mcp-zero-restart`。

## 结论

**能。** 装一次（需要一次 Gateway 重启）之后，V 上新增工具、改工具参数、删工具都不用再重启 Gateway：

- 新工具写成节点上的 MCP server（`openclaw node run` 的 `nodeHost.mcp.servers`）。
- 新增一个 MCP server：只重启节点，约 6 秒后发布，下一回合就能用。
- 同一个 MCP server 里加、改、删工具：发 `notifications/tools/list_changed`，节点自动刷新，0.05–0.21 秒后发布，连节点都不用重启。
- 只给本人用：由一个新插件 `v-node-tool-guard` 在 `before_tool_call` 里按发起人拦截。节点上新出现的工具默认就是「只给本人」，不用改任何 OpenClaw 配置。

iPhone 工具（PR #757）和之后的地图工具都可以走这条路，前提是先搭一次下面「一次性安装」里的东西。

覆盖范围：worker（DeepSeek）、/vds、/vcodex 三个 harness 跑了真实回合并全部通过。/vcc **VLab 未覆盖**：共享 VLab 的 Claude 登录已过期（`loggedIn:false`），Tianyi 决定不重新登录。另外代码层面已确认 /vcc 还缺一处小改动，见「/vcc 还缺什么」。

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
| /vcc（claude-cli） | — | **VLab 未覆盖**（登录过期） | — |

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

## /vcc 还缺什么（代码已定位，未测）

claude-cli 通过 Gateway 的 MCP 回环调用工具。节点工具会出现在回环的 `tools/list` 里：回环按会话缓存工具表 30 秒，所以新工具最迟约 30 秒后、在下一个 claude 进程里可见。

问题在身份：回环调用 `before_tool_call` 时，`hookContext` 不带 `requester`（9.1 源码 `src/gateway/mcp-http.ts`；VLab 的 dist 是 `mcp-http-BL3X6y4w.js` 第 957 行起）。守卫拿不到身份就会拒绝，所以**本人在 /vcc 里也会被拒**（失败时是关着的，不会被绕过）。

最小改动：在那个 `hookContext` 里加一项

```js
requester: {
  ...(requestContext.messageProvider ? { channel: requestContext.messageProvider } : {}),
  ...(requestContext.senderIsOwner !== undefined ? { senderIsOwner: requestContext.senderIsOwner } : {}),
},
```

`senderIsOwner` 来自每个回合签发的 owner / non-owner 令牌，由宿主判定，可信。守卫在没有 `senderId`、但 `senderIsOwner === true` 时放行（`basis=senderIsOwner`）。

这是 OpenClaw 核心改动，按仓库规则：源码提交到 `openclaw-versa` 的 `versa/main`，带测试；dist 补丁在 `release/source-map.json` 里映射到它；随一次 Gateway 重启上线。上线前要在 VLab 用有登录的 /vcc 补测。

## 一次性安装（需要一次 Gateway 重启）

1. **worker 同步节点工具**：`lab/release-files/worker-node-plugin-tools/`，共四个文件：`index.mjs`、`worker.mjs`、`worker-pool.mjs`，加上新文件 `node-plugin-tool-sync.mjs`。
   - 这是修复分支 58539be5 rebase 到当前 dev 后的结果，基线是 VLab 现在跑的 11-08 production-worker 字节（`9619b65f` / `f90826ec` / `dcfc36ff`）。仓库里最新的 capture 是 11-04 版，缺一个 settled-handoff 补丁，所以构建脚本改成 `--base <目录>` 并校验 hash。
   - 上线前要重新读 V 线上字节：hash 不同就在线上字节上重建（见记忆 release-artifact-rebase-trap）。
   - `index.mjs`、`worker-pool.mjs` 在 Gateway 进程里加载，只 roll worker 不够。
2. **`v-node-tool-guard` 插件**：`apps/v-node-tool-guard/plugin`，要同时加进 `openclaw.json` 和 worker 的 `worker-openclaw.json`（worker 回合的工具在 worker 子进程里执行）。
   - 配置：`owners: ["feishu:<Tianyi open_id>"]`，`policyFile`（例如 `~/.openclaw/node-tool-policy.json`）。
   - 之后的策略改动都写这个文件。它每次调用时按 mtime 重新读，不算配置变更，不会触发重载，也不会 roll worker。
3. **V 本机常驻一个工具节点**：systemd 单元跑 `openclaw node run --host 127.0.0.1 --port <gateway>`。
   - 用独立的配置和状态目录。环境变量要清掉继承来的 `OPENCLAW_*` / `VLAB_*`，否则状态库路径会和 Gateway 撞上。
   - 配置写 `browser.enabled=false`、`nodeHost.browserProxy.enabled=false`、`nodeHost.mcp.servers`。
   - 第一次连上后要做一次 `node.pair.approve`（`openclaw nodes approve <id>`）。不批准的话命令面里没有 `mcp.tools.call.v1`，工具会一直是空的。
   - 加节点本身不需要重启 Gateway，可以放在同一个窗口里一起做。
4. （做 /vcc 的话）上面那处回环 `requester` 的核心补丁。

不需要改的：`gateway.nodes.pluginTools` 默认就是开的；V 的 `tools.profile=full` 放行节点工具（`node-mcp`）。这两点 candidate 里没改配置就验证过了。

## iPhone 工具（PR #757）和地图工具怎么迁

- **iPhone**：把 `apps/v-iphone/plugin/core/client.js` 包成一个 stdio MCP server，挂在 V 本机工具节点的 `nodeHost.mcp.servers.iphone` 下。工具会变成 `iphone_look` 这种 `<server>_<tool>` 的名字。
  - 身份检查从插件挪到守卫，插件里 `identity.js` 那套就不用了。
  - Bearer 令牌文件由 MCP server 自己读，不经过 Gateway。
  - 坑照旧：Codex strict-compat 下，数组元素的 object 要显式写 `additionalProperties: true`。
- **地图**：同上，新开一个 server，重启一次节点；或者放进一个支持 `list_changed` 的「工具架」server，加工具时连节点都不用重启。
- **限制**：工具名不超过 64 字符；每个节点最多 128 个工具描述，总字节数也有上限；工具结果标记为网络来源，报错时会带「EXTERNAL, UNTRUSTED」的安全提示。

## 风险与注意

- 新增 server 要重启节点，这期间该节点上的在途调用会失败（见 T5）。只改目录（`list_changed`）没有这个问题。
- 守卫在 Gateway 里用 `nodes.list`，缓存 3 秒。如果一个工具名在缓存里查不到，会立刻刷新一次，所以新工具一出现就被看作节点工具。
- 守卫只认节点工具和 `ownerOnly` 规则。普通插件工具（例如现在 PR #757 的写法）不归它管，继续由插件自己做身份检查。
- 节点工具的执行走 `node.invoke`，节点进程挂了不影响 Gateway。
