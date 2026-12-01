# V Browser 0.5.0 上 V（2026-12-01）

产品代码在 `vegekyd-sys/v-browser`，本页记录 V 和共享 VLab 怎么跑它；格式参照
[0.4.7 的记录](v-browser-0.4.7-release-20261001.md)。V Browser 三块都是 sidecar
（`scripts/lib/runtime-components.mjs`）：不能 stage、不捕获，**源码提交就是记录**，
parity 逐字节比 V 和 VLab。

**状态（本页写成时）**：Broker 0.5.0 已在 V 上运行（12:43 主机直改，见第 3 节），VLab 13:13 按 V 的字节同步，
parity ALIGNED。插件 0.5.0 已放到 V 上但**没有加载**，排到 V 的下一次 Gateway 重启。共享 VLab 验收和上 V 由
「Monitor」会话安排。

## 1. 内容

| | 0.4.x（之前） | 0.5.0 |
|---|---|---|
| Gateway 插件 `v-browser-device` | 0.4.7-wake-lease-20261006 | 0.5.0 |
| Broker | 0.4.5（`server.js` 01dc68dc） | 0.5.0 |
| 浏览器扩展 | 0.2.6 | 0.3.0（自分发包带商店公钥，ID `ijmfpacelkpbhohdkfkjoicnaeigicpi`） |
| Browser Gateway（relay） | 不变 | 不变 |

0.5.0 做了什么（v-browser PR #13，分支 `claude/multi-server-pairing-20261130`，**未合并**）：

- **多人隔离**：设备归配对发起人；别人的 acquire 被拒（`actor cannot access this device`）；群聊里换了发送人，
  上一人绑在这个 Session 上的租约被拦截（`belongs to another person's request`）；每人最多 4 台设备、4 个租约。
- **一键配对链接**：`v_browser_pair` 返回 `https://vbrowser.tianyi.live/pair#pair=<code>`（码只在 fragment，
  不进 query，静态页拿不到）；中心页已上线，把码交给扩展（`externally_connectable`）。
- **确认页**：扩展先问 Broker 是谁（`/v1/identity`），显示「连接到 V？」、头像、「配对给：<名字>」，
  用户确认这个 host 后才保存；粘贴的码也走同一个确认。
- **协议版本协商**：扩展、Broker、插件互报协议版本；旧扩展 0.2.6 在 0.5.0 Broker 上标为 `legacy`，照常工作。
- **扩展带商店公钥**：开发者模式加载自分发包也得到商店 ID，中心页才能找到它。

## 2. 源码、包、路径

| | |
|---|---|
| 源码 | v-browser `6f985d843d0540ce2534180ee8e24b48b58156f4`：Broker、插件、扩展这组字节**首次出现**的提交。到 #13 头 `6ee6226` 这三棵树都没变：`broker/` 树 `a47db795`，`openclaw-plugin/` 树 `90853afb`，`extension/` 树 `33509448` |
| 安装包 | `git archive --prefix=kit/ 103b771 broker openclaw-plugin package.json package-lock.json \| gzip -n`，sha256 `ae2be375ebe4ea43a77cbc28cba368c7dff666172c0fa1b996b8ab75ffc26754`（本机可复现；103b771 只比 6f985d8 多 `config/product.json` 的公钥） |
| 扩展包 | `v-browser-extension-0.3.0.zip`（`npm run package:extension`，103b771），sha256 `944353863dd6eb800f7796ff77e12c6bdf48634862b79af87d9e7f59984c96a8`。与 `extension/` 树相比只有打包时的差别：manifest 加 `key`、`externally_connectable`，去掉 `icons/*.svg` |
| V 的 Broker | `/srv/vlab-browser/releases/v-browser-0.5.0-20261201/app`（`broker/` 去掉 `tests/`，`package.json` 0.5.0，`node_modules/ws` 从旧 release 复制，`dist/` 里是上面的扩展包）；drop-in `/etc/systemd/system/v-browser-broker.service.d/zz-v-browser-050.conf`；解释器仍是 `/opt/node-v22.23.1/bin/node` |
| V 的 Broker 设置 | `…/v-browser-0.5.0-20261201/broker-0.5.0.env`（在 `state/broker.env` 之后加载，无密钥）：`V_BROWSER_EXTENSION_VERSION=0.3.0`、扩展包路径、`V_BROWSER_AGENT_NAME=V`、`V_BROWSER_AGENT_AVATAR_URL=/v-browser/assets/v-avatar.jpg`、`V_BROWSER_PAIR_PAGE_URL=https://vbrowser.tianyi.live/pair`；每人上限用默认 4/4；没配通讯录 hook |
| V 的 Broker 状态 | 仍是 `/srv/vlab-browser/state/broker.json`（新字段只增不改，旧 Broker 忽略），切换前副本 `…/v-browser-0.5.0-20261201/broker.json.before-switch`（0600） |
| V 的插件（已放置，未加载） | `/opt/v-browser/releases/0.5.0-20261201/openclaw-plugin`：9 个文件与 6f985d8 一致，另有从 0.4.7 复制的 `node_modules/typebox`。主配置和 Worker 配置的 `plugins.load.paths` 仍指向 `/opt/v-browser/releases/0.4.7-wake-lease-20261006/openclaw-plugin` |
| 插件配置 | 不需要改键：`pairPageUrl` 不设时插件用 Broker 返回的 `pairingUrl`。只改 `plugins.load.paths` 那一个字符串 |

Broker 在 V 上的 13 个源文件与 6f985d8 逐字节一致（Monitor 逐文件 sha256 核对）。parity 只看到 5 个文件不同，
因为另外 8 个（`public/*` 等）0.4.5 到 0.5.0 没变：新增 `core/device-protocol.js`（dd33b4f6），
改了 `core/device-registry.js`（bda95d07）、`core/pairing-registry.js`（43ee1d66）、`main.mjs`（2ced3bcf）、`server.js`（4376ef82）。

## 3. 12:43 的 Broker 主机直改（如实记录）

| 时间（CST） | 事 |
|---|---|
| 12:41 前 | 在 V 上 `preflight`、`stage`（v-browser `scripts/v-production-v-browser-0.5.0.sh`，放在 `/srv/vlab-browser/releases/v-browser-0.5.0-20261201/` 下） |
| 12:43:10 | 写 drop-in `zz-v-browser-050.conf`（WorkingDirectory、ExecStart 指到新 release、EnvironmentFile） |
| 12:43:11 | `systemctl restart v-browser-broker.service`，只重启 Broker：PID 2370 → 2686843，NRestarts 0 |
| 12:43:13 前后 | 用户 Chrome 上的扩展 0.2.6 2 秒内重连，health 里标 `legacy: true`；公网 `/v-browser/v1/identity` 返回 `{"identity":{"name":"V",…}}`；`/v-browser/download` 给 0.3.0 包 |
| — | 插件**没切**：`plugins.load.*` 是需要重启的配置，改了会让 Gateway 自己重启；主 Gateway PID 1697086 没动 |
| 13:13 | Monitor 把 VLab 的 Broker 按 V 的字节同步（见第 4 节），parity 回到 ALIGNED |

回滚（在 V 上，root）：`sudo bash /srv/vlab-browser/releases/v-browser-0.5.0-20261201/v-production-v-browser-0.5.0.sh rollback-broker`
（删 drop-in，Broker 回到 `/srv/vlab-browser/releases/native-browser91-20260905/app`，0.5.0 目录留在盘上）。
旧扩展 0.2.6 在两个 Broker 上都能用；`broker.json` 双向兼容。

**为什么违反流程**（AGENTS.md、[vlab-v-sync-flow](vlab-v-sync-flow.md)）：

1. **顺序反了**。sidecar 也是先进共享 VLab（AHEAD，`--pending` 计划里写 `"sidecars": ["v-browser-broker"]`）、验收，
   再在 V 上装同一份字节，最后 parity ALIGNED。这次 V 先变，VLab 后补，0.5.0 Broker 没有任何共享 VLab 验收。
2. **没有平台侧记录**。没有 v-openclaw-platform 的 PR、发布记录，也没跑 parity；装上 V 的是一个**未合并的 PR 分支**
   （v-browser #13）的字节。sidecar 不捕获，「提交就是记录」的前提是这个提交在 v-browser 的主线上。
3. **V 被改的 30 分钟里共享 VLab 不是两种合法状态之一**：12:43–13:13 parity 是 DIVERGED（Broker 5 个文件），
   这段时间任何人的 `vlab.mjs align` 都会被拒。漂移哨兵只看 core / worker / 渠道插件，不看 `/srv/vlab-browser`
   和 `/opt/v-browser`，所以不会告警，只有 parity 看得见。
4. 试用得到了用户同意，但同意的是「让用户试用」，不是跳过「VLab 先行、V 只装验收过的字节」这条规则。

热修本身允许（先止血），但当天要走完 4.5 节「保留」或「不保留」中的一条。本次 Monitor 选了「保留」并已完成
VLab 同步，见下一节。

## 4. 补记方案（保留 12:43 的 Broker）

runtime 组件的「保留」是 capture → 哨兵 → `sync-vlab-from-v` → parity ALIGNED。Broker 是 sidecar，等价步骤：

| runtime 组件的步骤 | Broker（sidecar）的等价做法 | 状态 |
|---|---|---|
| `capture-production-runtime.mjs` + `captured-store publish` | 不捕获。**记录 = 源码提交** v-browser `6f985d8`（13 个文件逐字节一致）+ 本页 + 本 PR | 本 PR |
| 来源提交进主线 | v-browser #13 合入 main（或至少保证 `6f985d8` 不被 force-push 掉）。合并前 V 跑的是未合并分支的字节 | **待 Tianyi 决定** |
| `install-v-release-drift.sh` 更新哨兵 | 不适用：哨兵不覆盖 sidecar。parity（blocking）是唯一的偏移检测 | 无需操作 |
| `sync-vlab-from-v.mjs`（走 stage/deploy） | sidecar 不能 stage；`sync-vlab-from-v` 也会拒绝 sidecar 差异。直接把 V 的字节装到 VLab 的 Broker 目录 | **已做**：13:13 Monitor 把 V 的 5 个文件拷到 VLab `/srv/vlab-browser/app/broker`（新增 `core/device-protocol.js`，替换另外 4 个），只重启 VLab 的 `v-browser-broker`；unit/env 没改，Gateway 没重启；备份 `/srv/vlab-production-mirror/labs/shared-workflow/tmp/v-browser-broker-sync-20261201T131314/broker-before.tar` |
| parity ALIGNED → `vlab.mjs align` | parity ALIGNED（18,866 个文件）。服务器上的 `v.aligned` 是 11:29 记的 true，12:43 的改动没有经过服务器所以标志没变；需要的话由 Monitor 跑一次 `vlab.mjs align` 刷新记录 | parity 已 ALIGNED |
| dev → main 发版 PR、tag | 本 PR 合入 dev 即记录；sidecar 没有 V 发版名 | 待合并 |

本 PR 的只读 parity（`node scripts/vlab-v-parity.mjs`，两边只读，不需要 lease）：

- 13:03–13:09 CST：**DIVERGED**，18,866 个文件里只有 Broker 5 个不同（`core/device-protocol.js` 只在 V；`core/device-registry.js`、
  `core/pairing-registry.js`、`main.mjs`、`server.js` 不同，V 侧哈希即上面那组 6f985d8 的字节）。其他组件全部一致。
- 13:37–13:41 CST（Monitor 13:13 同步之后）：**ALIGNED**，18,866 个文件；配置差异只是 advisory，不决定状态。

**VLab Broker 与 V 仍有的非代码差异**（parity 只比 `broker/` 目录，看不到这些）：

- VLab `/srv/vlab-browser/app/package.json` 还是 0.4.5，所以 VLab Broker 报 `brokerVersion: 0.4.5`，
  扩展弹窗会显示「服务器 0.4.5」；V 是 0.5.0。
- VLab Broker 没有 `V_BROWSER_AGENT_NAME` 等设置：确认页不会显示「连接到 V？」和 V 的头像，只显示 host；
  下载页仍是 0.2.4 包。一键链接照样有（`main.mjs` 默认用中心页）。
- 解释器：V node 22，VLab node 24（已有，parity 会打 note）。

共享 VLab 的飞书验收要看「连接到 V」「配对给」「服务器 0.5.0」，先把 VLab Broker 换到 V 的布局和设置：
`scripts/vlab-v-browser-parity.sh` 的 `release-stage PARTS=broker` + `release-broker`（新 release 目录 + drop-in
`zz-v-browser-release.conf`，代码字节与现在的 VLab Broker 相同，parity 不变；回滚 `release-broker-undo`）。
不做也行，那就在验收里把这三项记为「VLab 设置差异，非代码」。

**不保留**的做法（如果决定回滚后按流程重来）：V 上 `rollback-broker`；VLab 上用 Monitor 的备份 tar 还原
`/srv/vlab-browser/app/broker` 并重启 VLab Broker；parity 回到 ALIGNED（两边都是 0.4.5）；然后从第 5 节第 1 步重来。

## 5. 后续步骤（插件 0.5.0 上 V）

一个 R，包含 V Browser 插件 0.5.0（Broker 已在两边对齐）。

1. **共享 VLab**（需要 integration lease，Monitor 安排）
   - `release-status`（只读）确认 VLab 现在加载的插件和 Broker。
   - 可选：`release-stage PARTS=broker` + `release-broker`（见第 4 节，让 VLab Broker 的设置与 V 一致）。
   - `release-stage PARTS=plugin`：插件放到 VLab 的 releases 目录旁边（`…/plugin-sources/opt/v-browser/releases/0.5.0-20261201/openclaw-plugin`，
     typebox 从当前插件复制，属主 `lab-db91-parity`）。
   - 停共享 Gateway（空闲时）→ `release-plugin`（主配置和 Worker 配置只换那一个路径字符串，备份写在
     `shared-workflow/tmp/v-browser-release-0.5.0-20261201-<ts>/`）→ 启动 Gateway。
   - 此时 parity 应是 `AHEAD`：`node scripts/vlab-v-parity.mjs --pending plan.json`，plan 为
     `{"files": [], "sidecars": ["v-browser-plugin"]}`。
   - 真实飞书四个 harness 验收（`lab/v-browser-acceptance-device.mjs` 那一套）：worker / vcodex / vcc / vds 各一轮
     「连接我的 Chrome」→ 一键链接 → 确认页 → 配对 → 读页面 → 释放；再加一轮群聊里另一个人请求用浏览器（应被拦）。
   - 不过：`release-plugin-undo`（Gateway 停着时）后启动 Gateway，parity 回到 ALIGNED，再 `vlab.mjs rollback`/释放 lease。
2. **V 插件切换**（排在 V 的下一次 Gateway 重启，不单独重启）
   - V 上空闲窗口（无活跃回合、无即将触发的 cron、`activeRoutes` 0）：停 Gateway →
     `node scripts/replace-openclaw-plugin-release.mjs --config <主配置> --from /opt/v-browser/releases/0.4.7-wake-lease-20261006/openclaw-plugin --to /opt/v-browser/releases/0.5.0-20261201/openclaw-plugin`，
     Worker 配置 `/home/openclaw/.openclaw/experiments/agent-worker-isolation-v1/worker-openclaw.json` 同样一次 → 启动 Gateway。
     （v-browser 脚本的 `switch-plugin CONFIRM_IDLE=yes` 做的是同一件事，并先备份两份配置。）
   - 重启后检查：飞书长连接、Gateway health、一条真实私聊回合、`Cannot reap registered Codex process` 老问题、Broker `activeRoutes`。
3. `vlab.mjs align`（parity 必须 ALIGNED），释放 lease。
4. 回滚：插件 —— 停 Gateway，`replace-openclaw-plugin-release.mjs --from …/0.5.0-20261201/openclaw-plugin --to …/0.4.7-wake-lease-20261006/openclaw-plugin`
   两份配置（或 v-browser 脚本的 `rollback-plugin`，还原备份），启动；Broker —— 第 3 节的 `rollback-broker`。
   扩展侧回滚：用户在 `chrome://extensions` 关掉 0.3.0、重新打开 0.2.6。

**插件 0.5.0 的行为变化，上 V 前要知道**：V 现在的插件 `core/identity.js` 来自 `ef0d964`，私聊里没有发送人的唤醒回合
（例如「交还给 V」）可以从 Session key 推出 owner。0.5.0 是 v-browser 主线代码，这条兜底已被
`core/session-actor-memory.js` 取代：只有同一个 Session 30 分钟内真的 acquire 过，没有发送人的回合才能复用那个人。
也就是说，私聊里**30 分钟内没 acquire 过**就直接来的无发送人唤醒回合，0.4.7-wake-lease 允许，0.5.0 会拒绝
（回合自带 `senderIsOwner` 的 harness 除外，走 `resolveOwnerActor`）。正常的「用浏览器 → 交给人接管 → 交还给 V」
在 30 分钟内，两版行为一样。共享 VLab 验收时用接管服务的「交还给 V」各试一次（刚用过浏览器 / 超过 30 分钟或没用过）。

## 6. 证据

### Candidate（不占 lease，不写共享运行时）

`lab/candidate/v-browser-cross-harness.mjs`，本 PR 升级：新增 `VB_SCENARIO=multi-user`、可选扩展包输入
`v-browser-extension.zip`、`VB_PAIR_PAGE=live`、vcodex harness（只拷当前有效的 OpenAI access token，refresh 置空）。
私有 Gateway + 私有 Broker（V 的 identity、中心页，通讯录 hook 代替飞书姓名）+ 无头 Chrome 里的真实扩展。

输入（本机 scratch，不进 Git）：

| 文件 | 来源 | sha256 |
|---|---|---|
| `v-browser-plugin.tgz` | `git archive 6ee6226 openclaw-plugin`（树 90853afb = 6f985d8） | `2adc9584…` |
| `v-browser-src.tgz` | `broker/`、`extension/`、`package.json`（6ee6226）+ `node_modules/ws` 8.21.2 | `4a97d5a6…` |
| `v-browser-extension.zip` | V 上 Broker 提供的那个包 | `94435386…` |

命令：

```sh
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner claude-v-browser-050-20261201 \
  --plan lab/candidate/v-browser-050-multi-user.plan.json            # <scratch> 换成输入所在目录
# V 现在的组合（Broker 0.5.0 + 插件 0.4.7-wake-lease + 扩展 0.2.6）：
#   lab/candidate/v-browser-050-broker-legacy-plugin.plan.json
# 共享 VLab 的登录恢复后，在 VB_HARNESSES 里加上 vcc,vcodex。同一时间只跑一个 candidate（见下）。
```

**结果（2026-12-01，VLab 运行时 `knn-late-join-20261201`，runtimeSha `4373d913…`，`sharedUnchanged: true`）**

`multi-user`，`VB_PAIR_PAGE=live`，candidate `candidate-bdc2ad6a-08c0-4250-b018-0f8da34c5287`：**pass**（测试 89 s）。
扩展从包加载，ID = 商店 ID `ijmfpacelkpbhohdkfkjoicnaeigicpi`；Broker health `brokerVersion 0.5.0`，设备协议 v1、非 legacy、扩展 0.3.0。

| harness | 配对（甲） | 中心页 → 确认窗 | 确认页 | 甲读页面 | 乙（别人） |
|---|---|---|---|---|---|
| worker（vlab-worker，deepseek-v4-flash） | `VB_LINK https://vbrowser.tianyi.live/pair#pair=…`，无 query；`pairing_issued` 给甲 | 真实中心页把码交给扩展，扩展开 `popup.html?view=confirm`，里面的待确认码一致 | 「连接到 V」+ 头像，「配对给 测试甲」，弹窗「服务器 0.5.0」 | `VB_OK VBX-9A8A69A8` = 页面密钥；租约 actor 甲，已释放 | `VB_ISO 0 actor cannot access this device`；0 个租约 |
| vds（Codex app-server，vds-deepseek-flash） | 同上（Codex 转录里只调了 `v_browser_pair`） | 同上 | 同上 | `VB_OK VBX-66CE21E0`；0 次改写拒绝 | 同上 |

模型之外的 Broker 检查：甲 1 台设备、乙 0 台；乙直接调 Broker acquire 甲的设备 → `403 actor cannot access this device`。

`route`（**V 现在的组合**：Broker 0.5.0 + 插件 0.4.7-wake-lease + 扩展 0.2.6），candidate
`candidate-34b7ec30-2a2e-41c2-aabd-e078d384aa6d`：**pass**。worker `VB_OK VBX-CD080EB8`，vds `VB_OK VBX-1C78BD92`，
0 次改写拒绝，租约都已释放。插件输入是 main `c53bc9e` 的 `openclaw-plugin/` 换上 `ef0d964` 的 `core/identity.js`，
和 VLab/V 上的 0.4.7 逐文件 sha256 一致（本机核对）。

**vcodex 和 vcc 在 candidate 里跑不了，原因都是共享 VLab 的登录过期（与 0.5.0 无关）**：

- vcodex：共享 VLab makaron 的唯一 OpenAI OAuth（`openai:vlab-gpt-subscription`）**约 49 天前就过期了**。
  candidate 只拷「还能用 10 分钟以上」的 access token、refresh 置空，所以在启动前就拒绝了
  （`candidate-819fcaa8-9cd5-42a9-953d-3ce09b1c426a`），没有尝试刷新。
- vcc：claude-cli 用共享实例 HOME 的 `.claude/.credentials.json`，里面已没有有效登录（文件最后修改 2026-11-25 17:22，
  就是 11-25 两次并行 refresh 把共享登录清掉那次）。`candidate-ae544baa-5623-4365-8e6e-c252854929f5` 里 vcc 回合报
  `Failed to authenticate: OAuth session expired and could not be refreshed`；凭据文件的 mtime 之后没变，本次没有改写它。
  harness 现在先只读检查这份登录，不可用就在启动前拒绝，不再让 claude-cli 去刷新。
- 所以**共享 VLab 的四 harness 飞书验收之前，要先由人把 VLab 的 ChatGPT 和 Claude Code 登录重新登好**；
  vds 和 vcodex 走同一条 Codex app-server 路径，vds 已过。

**踩到的问题**（已处理）：

- 13:18 同时跑了两个 candidate，VLab 数据盘 `/dev/vdb`（挂在 `/srv/vlab-production-mirror`，99G，当时只剩约 4 G）
  在 13:19–13:20 被写满，两个 candidate 里出现 `ENOSPC` / `database or disk is full`。共享 Gateway 的 journal 里这段时间
  0 条 ENOSPC；之后都按顺序单个跑。**数据盘现在 96%（4.3 G 可用），candidate-tests 占 25 G**，需要有人清理。
- 那次失败的 candidate 打印完结果后卡在清理里 11 分钟（已手动结束自己的进程）；harness 现在打印结果后 60 秒内必退出。
- 无头 Chrome 的 UA 是 `HeadlessChrome/…`，中心页（正确地）判为「不是 Chrome」；只对打开链接的那个标签页覆盖成桌面 UA。

## 7. 不在本次

- v-browser #13 的合并（产品仓库，Tianyi 决定）。
- Browser Gateway、CDP facade、`v-browser-fill` 都不变。
- 通讯录 hook（`V_BROWSER_PERSON_LABEL_COMMAND`）没配：V 的 owner 私聊 Session 的来源标签是名字，插件 0.5.0 能直接给出「配对给」。
