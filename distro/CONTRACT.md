# V 发行包接口（v-distro/1）

三条线照这份对接：A 线（`distro/build`、`distro/runtime`、`distro/install`）产包和安装，
B 线（`distro/workspace/`）产工作区，C 线（mirror-v-portal）在沙盒里消费同一个包。
改这份文件要在“变更记录”里写一行，并告诉协调会话。

## 1. 包

```
v-distro-<version>.tgz              解开后是一个目录 v-distro-<version>/
  manifest.json                     见第 2 节；包里其余每个文件都列在 files[] 里
  runtime/core/                     release/captured/<rel>/ 的 manifest.json + dist/**（覆盖层，不是完整 openclaw）
  runtime/core-ai/                  V 改过的 core 依赖 @openclaw/ai 的 4 个文件（见下「发行包自带的覆盖层」）
  runtime/worker/                   <rel>.worker   的 manifest.json + dist/**（vlab-agent-worker-isolation 插件目录）
  runtime/codex/                    <rel>.codex    的 manifest.json + dist/**（完整 @openclaw/codex 包文件）
  runtime/feishu/                   <rel>.feishu   的 manifest.json + dist/**（完整 @openclaw/feishu 包文件）
  runtime/session-relay/            <rel>.session-relay 的 manifest.json + dist/**（v-session-relay 插件目录）
  runtime/locks/<name>/             package.json + package-lock.json：core、codex、feishu 和三个工具的 npm 依赖树
  runtime/components.json           各部分怎么装（覆盖层 / 整包替换 / 插件目录）、插件 id、锁的来源
  runtime/tools.json                Node 与 CLI 工具的钉死版本和校验和
  runtime/gateway.env               V 的行为开关（DB91、Worker 亲和等，无密钥），装进 systemd
  workspace/                        B 线 distro/workspace/payload/** 的内容（只有 payload，B 的工具和测试不进包；没有时为空目录，manifest 里 workspace=null）
  runtime/workspace-render.mjs      B 线的 distro/workspace/render.mjs：首次种工作区时填 @@WORKSPACE@@ 等占位符
  config/openclaw-config.mjs        openclaw.json 生成器，profile=standalone | sandbox
  optional/optional.json            可选组件（desktop、vbrowser、voice）
  optional/desktop/                 apps/v-desktop-handoff（V_DESKTOP=1）
  optional/vbrowser/                V Browser（V_BROWSER=1）：manifest.json（逐文件 sha256 与 v-browser 来源提交）、app/（Broker）、
                                    plugin/（v-browser-device）、extension/（0.3.2 zip）、assets/、gateway/{manifest.json,dist/}（Browser Gateway 在 openclaw@<upstream> 上的覆盖层）
  install/install.sh update.sh rollback.sh v-ctl v.env.example lib/ systemd/
  runtime/ops/                      V 的记忆实时索引器与 Codex 孤儿登记清理（scripts/ 里与 V 同字节的文件）
```

`<rel>.dingtalk`、`.wecom`、`.meeting-bridge` 是 V 自己的渠道和会议桥，不进包（manifest `notIncluded` 里列出）。

### 发行包自带的覆盖层（`distro/runtime/overlays/<rel>/<component>/`）

平台捕获只覆盖 core 的 `dist/`，不含 `node_modules`。V 还改过 core 依赖里的文件：
2026-11-27 把 V 的 `core/node_modules` 全部 24,861 个文件与同一把锁 npm 装出来的逐个比 sha256，**只有 `@openclaw/ai` 的 4 个文件不同**：

| 文件 | V 的 sha256 | 说明 |
| --- | --- | --- |
| `openai-completions-stream-DZjwK8vp.mjs` | a66edfc5… | #568：工具调用写成文本（DSML）时的修复 |
| `openai-completions-D0QZ0AyB.mjs` | 915ac13d… | |
| `openai-chatgpt-responses-BAJ4gq3i.mjs` | c7957572… | |
| `transports.mjs` | 7d7ae7a8… | |

这些字节从 V 只读拷来，放在 `distro/runtime/overlays/<rel>/core-ai/`（字节在 `files/` 下，因为仓库 .gitignore 忽略所有 dist/；manifest 格式和平台捕获一样，
每个文件带 npm 上游的 `baseSha256`），打包进 `runtime/core-ai/`，安装时盖在 `core/node_modules/@openclaw/ai/dist` 上，
上游字节不对就失败。**发新 release 时必须重新核对**：`components.json` 里 `source: "distro"` 的组件在
`overlays/<新 rel>/` 下找不到就构建失败，不会悄悄漏掉。同一次核对里，core 的 `dist/` 8,619 个文件、
包里其余 847 个文件都与 V 相同（`dist/` 只有脱敏那一个文件不同）。

### 可复现

`node distro/build/build.mjs --release <rel> --version <ver> [--source <commit>] [--workspace-ref <ref>]`

- 所有输入都从 git 对象读：`--source` 提交（默认 HEAD）里的 `distro/` 与 `release/captured/<rel>*/manifest.json`，
  `captured-store` 分支里的 `dist/` 字节，`--workspace-ref`（默认同 `--source`）里的 `distro/workspace/`。
  工作区里没提交的改动不会进包。
- tar 条目按路径排序，uid/gid 0，mtime 取 `--source` 提交的时间，权限只有 0644/0755；gzip 头 mtime=0、OS=255。
- 同样的输入在同一台机器上给出同样的 `.tgz` sha256。**跨平台的身份是未压缩 tar 的 sha256**（`tarSha256`），
  因为不同 zlib 的 deflate 字节可能不同。构建输出和 `<pkg>.tgz.json` 里两个都有。
- 每个捕获文件在打包时按它的 `manifest.json` 校验 sha256，不对就失败。

## 2. manifest.json

```jsonc
{
  "schema": "v-distro/1",
  "version": "<ver>",
  "release": "<rel>",                       // V 的 release 名，与 release/captured/<rel> 一致
  "upstream": { "openclaw": "2026.9.1", "node": "22.23.1" },
  "openclawSchema": { "state": 15, "agent": 19 },   // 决定回滚能否只换代码（第 5 节）
  "source": {
    "repo": "vegekyd-sys/v-openclaw-platform",
    "commit": "<40 位>", "commitTime": "<ISO>",
    "capturedStore": "<captured-store 提交>",
    "workspace": { "ref": "...", "commit": "<40 位>", "tree": "<distro/workspace/payload 树 sha>", "vCoreCommit": "<V_CORE_COMMIT>" | null } | null
  },
  "components": {
    "core":          { "dir": "runtime/core", "capture": "<rel>", "install": "overlay", "base": "openclaw@2026.9.1", "lock": "core-openclaw", "files": 233, "captureSha256": "..." },
    "worker":        { "dir": "runtime/worker", "capture": "<rel>.worker", "install": "plugin-dir", "pluginId": "vlab-agent-worker-isolation", ... },
    "codex":         { "dir": "runtime/codex", "install": "state-overlay", "package": "@openclaw/codex", ... },
    "feishu":        { "dir": "runtime/feishu", "install": "npm-package", "stateOverlay": true, "package": "@openclaw/feishu", "lock": "feishu-plugin", ... },
    "session-relay": { "dir": "runtime/session-relay", "install": "plugin-dir", "pluginId": "v-session-relay", ... }
  },
  "tools": { ...runtime/tools.json },
  "notIncluded": [ { "capture": "<rel>.dingtalk", "reason": "..." }, ... ],
  "files": [ { "path": "runtime/core/dist/...", "sha256": "...", "bytes": 123, "mode": "0644" }, ... ]
}
```

`captureSha256` = 该捕获 `manifest.json` 文件的 sha256，用来和 V 的哨兵/parity 对照。

## 3. 安装后的布局（standalone）

```
/opt/v/node/v<node>/                    Node（tools.json 校验过的官方包）
/opt/v/tools/<name>-<version>/          codex、makaron-cli、lark-cli（各自 npm ci 自己的锁）
/opt/v/bin/                             服务 PATH 第一项：codex、makaron（链接）；lark-cli（小脚本：去掉 OPENCLAW_*、HERMES_*、LARKSUITE_CLI_APP_*，用 ~/.lark-cli/config.json 独立运行）；
                                        openclaw（当前版本的 OpenClaw CLI，agent 的 exec 用它，B 线的 v-schedule.py 靠它建定时任务）
/opt/v/releases/<version>/              解开的包 + 装好的依赖，root 所有，服务只读
    core/                               openclaw@<upstream> 包本身（依赖在 core/node_modules，与 V 同布局），dist 上叠覆盖层
    npm/projects/<V 的项目名>/...        V 的 core 按相对路径引用的插件（符号链接到 plugins/ 下）
    plugins/worker  plugins/session-relay       V 自己的插件，按 plugins.load.paths 加载
    plugins/feishu/node_modules/@openclaw/feishu   只给 V 的 core 按相对路径引用（见上一行）
    .installed.json                     装完写，update/rollback 认它
/opt/v/current -> releases/<version>    systemd 只认 current
/opt/v/previous -> releases/<old>
/etc/v/install.env                      非密钥输入（主人名、时区、profile、可选开关），0644
/etc/v/secrets.env                      密钥（模型 key、飞书 app secret、Gateway token），0600 root
/etc/v/lark.env                         有飞书时由 configure 写：LARKSUITE_CLI_APP_ID/SECRET/CONFIG_DIR（B 线工作区读的接口），0600 root
/etc/v/vsync.env                        install.sh --vsync-env 装的 Portal 身份（NEXUS_VSYNC_URL/AGENT/TOKEN），0600 root
/etc/v/cloudflared.env                  有 CLOUDFLARE_TUNNEL_TOKEN 时由 configure 写：TUNNEL_TOKEN（v-cloudflared.service 读），0600 root
/etc/v/desktop-handoff/                 V_DESKTOP=1：接管链接服务的 config.json 和 admin-token（root:openclaw 0640）
/home/openclaw/.lark-cli/config.json    lark-cli 自己的配置（应用 id + secret，0600 openclaw）；主人授权后的用户 token 也在这里
/home/openclaw/.openclaw/               状态：openclaw.json（生成）、库、会话、记忆索引
/home/openclaw/.openclaw/npm/projects/  OpenClaw 自己从 npm 装的官方插件（feishu、codex、provider）；
                                        安装器把 V 捕获的包文件盖上去（vctl overlay-plugins），升级/回退时换成目标版本的字节
/home/openclaw/.openclaw/workspace/     工作区：首次安装从包里 workspace/ 种下，之后不再覆盖
/var/backups/v/<time>-<version>/        update 前的状态快照
/etc/sudoers.d/v-agent-root             服务用户免密 sudo + log_output（同 V），vctl units 写、visudo -cf 校验，0440
/usr/local/sbin/v-self-restart          V 的 v-self-restart（runtime/ops/）加这台机器的路径；记录在 /var/lib/v-self-restart/（0700 root）
v-gateway.service                       User=openclaw，ExecStart 指 /opt/v/current
V_DUAL_AGENT=1 时多出：
  /home/openclaw/.openclaw/workspace-management/   管理 Agent 的工作区（0700）
  /home/v-staff/                          员工节点用户（无 sudo）；.openclaw-node/ 是节点自己的状态和配对凭证，.lark-cli/ 只有机器人身份
  /etc/v/staff.env                        V_STAFF_ENV_KEYS 列出的键（0600 root，systemd 读给员工节点）
  v-staff-node.service                    员工节点（openclaw node run，User=v-staff，NoNewPrivileges）
  v-staff-acl.service                     root：员工工作区新文件的 ACL（OpenClaw 文件工具建的是 0600，ACL mask 会关掉）
  /var/lib/v-distro/agent-route.log       每次 agent-route 一行（时间、谁、哪个群或私聊、切到哪）
```

服务用户叫 `openclaw`、HOME `/home/openclaw`，与 V 一致，这样 V 的插件、Worker 派生配置里的默认路径不用改。

### 官方插件为什么不按路径加载

按 `plugins.load.paths` 加载的插件 origin 是 "config"，2026.9.1 不给它可信插件的能力：飞书通道会报
`openChannelIngressQueue is only available for trusted plugins` 后反复重启。V 自己也是这样跑的：codex 在
`~/.openclaw/npm/projects/openclaw-codex-…` 里，字节是 V 改过的。所以发行包让 OpenClaw 第一次启动时自己从 npm 装
官方插件（版本跟宿主一致，走 `--registry` 同一个源），再由 `vctl overlay-plugins` 把 V 的捕获字节盖上去（保留它的
node_modules，换完逐文件核对），然后重启一次。版本不是捕获对应的上游版本就拒绝。

## 4. 配置生成器（config/openclaw-config.mjs）

`node config/openclaw-config.mjs --profile standalone|sandbox --release-dir <dir> --env-file /etc/v/install.env`
输出 openclaw.json 到 stdout。**只写环境变量引用（`${NAME}`），从不内联值**；生成器读环境只为判断某个可选 provider 有没有配。

| 输入（环境变量名） | 必需 | 用途 |
| --- | --- | --- |
| `V_OWNER_NAME` | 是 | 主人称呼，写进 `install.json` 给工作区用 |
| `V_MODEL_PRESET` | 否，默认 `deepseek` | `deepseek`（DeepSeek 直连，同 V：`/vds` Codex + Worker）或 `vercel`（Vercel AI Gateway 上的 DeepSeek，仅 Worker） |
| `DEEPSEEK_API_KEY` / `AI_GATEWAY_API_KEY` | 按 preset 二选一 | 模型 key（secrets.env） |
| `OPENCLAW_GATEWAY_TOKEN` | 安装器生成 | Gateway 鉴权（secrets.env） |
| `FEISHU_APP_ID` + `FEISHU_APP_SECRET` | 否 | 有就开原生飞书通道（websocket 长连接）；没有就不开 |
| `V_OWNER_FEISHU_OPEN_ID` | 否 | 有：`commands.ownerAllowFrom` = 主人，私聊和群对所有人打开（同 V）；没有：私聊走 pairing（老板第一次发消息后 `v-ctl pair <code>`），群关闭 |
| `V_ACCESS` | 否，只有 `open` | 谁能和机器人说话（要先有主人 open_id）。`open`：同 V，私聊 `dmPolicy: open` + `allowFrom: ["*"]`，群 `groupPolicy: open` + `groupAllowFrom: ["*"]`、不用 @，群里何时开口和不给别人用主人授权靠工作区规则。`owner`（只有主人）2026-12-14 去掉，留着的 `owner` 按 `open` 处理。主人命令和 OpenClaw 的主人专用工具（cron、gateway、computer 等）都只给主人；别的值 configure 报错（2026-12-01 加，之前的版本只有 `owner` 的行为；2026-12-14 去掉 `owner`） |
| `GOOGLE_API_KEY` | 否 | 记忆向量检索（gemini-embedding）；没有就只用关键词（trigram FTS） |
| `XAI_API_KEY` | 否 | 看图/生图模型 |
| `V_WORKERS_MAX` | 否，默认 4 | Worker 池上限（V 是 24，一人用的机器 4 够） |
| `V_GATEWAY_MEMORY_MAX` / `V_GATEWAY_MEMORY_HIGH` | 否，默认内存的 85% / `infinity` | 网关单元的 `MemoryMax` / `MemoryHigh`。Max 同 V（61G 机器上 52G），至少给系统留 2G（小机器上不低于内存的 75%）。High 默认不设，和 V（48G）不同：网关 cgroup `MemorySwapMax=0`，超过 High 内核只能节流，测试机上整个网关被拖住 5 分钟、什么都没杀。可写 systemd 大小（`27G`、`27648M`）、百分比（`85%`）或 `infinity`；写错时 `vctl units` 报错，update 随之回滚。`vctl units` 的输出里有 `gatewayMemory` |
| `TZ` | 否，默认 `Asia/Shanghai` | |
| `V_AGENT_NAME` | 否，默认 `V` | 飞书卡片页脚等处显示的名字（`agents.entries.makaron.identity.name`）。内部 agent id 固定为 makaron：V 的 Worker 插件按它兜底，Heartbeat 的流式守卫也认 `agent:makaron:cron:*` |
| `VOLCENGINE_API_KEY` | 否 | 语音消息转文字，和 V 一样用火山「录音文件识别极速版」；没有就不转写 |
| `V_DESKTOP` | 否 | `1`：桌面接管与 computer use（TigerVNC + XFCE 的 :99、Google 官方源的 Chrome、接管链接、cua node、`computer` 工具），只支持 amd64 |
| `CLOUDFLARE_TUNNEL_TOKEN` | 否 | Cloudflare Zero Trust tunnel 的 token：装 cloudflared（V 的版本，按 sha256 校验）并起 `v-cloudflared.service`；路由在 Cloudflare 后台配 |
| `V_NIGHTSHIFT_URL` | 否 | 在跑的夜班服务地址：打开 core 自带的 workboard 和 V 的 nightshift-feishu 插件（`vplugins/nightshift-feishu`，0.1.4，与 V 同字节） |
| `V_BROWSER` | 否 | `1`：V Browser（主人自己的 Chrome）：插件 `v-browser-device`、`v-browser-fill`，profile `vbrowser-01..16`（`http://vbrowser:${V_BROWSER_RELAY_TOKEN}@v-browser-cdp.localhost:249NN`，attachOnly），`installUrl` 取 `V_PUBLIC_ORIGIN`；只在 standalone |
| `V_PUBLIC_ORIGIN` | 否 | 节点接入地址也由它派生（`device-pair` 的 `publicUrl` = `wss://<主机>/v-node`）。接管链接的对外地址。不设时为 `http://127.0.0.1:23950`，只能在本机打开；需要反向代理或隧道把 `/desktop-handoff` 转到 127.0.0.1:23950 |
| `V_USAGE` | 否 | `1`：Token 用量看板（V 的 `apps/v-token-dashboard` 本机模式，包里 `optional/usage`）。采集单元以 openclaw 用户运行，主目录挂载为只读，只写 `/var/lib/v-usage/stage`，不改 openclaw 状态，不重启网关。发布单元以独立的 `v-usage` 用户运行。不配 Cloudflare 时只采集（能力清单 `usageDashboard.localOnly`）。配置生成器不读这些键，由 `vctl usage-services` 使用 |
| `V_USAGE_DOMAIN` | 否 | 看板域名；不设时取 `usage.<V_PUBLIC_ORIGIN 的域名>`（`v.example.com` → `usage.example.com`） |
| `V_USAGE_ACCESS` / `V_USAGE_ACCESS_EMAILS` | 否，默认 `public` | `public`：与 V 相同，公开且 noindex。`access`：经 Cloudflare Access，只放行列出的邮箱或 `@域名`，Worker 另行校验 Access 令牌 |
| `V_USAGE_INTERVAL` / `V_USAGE_WORKER` / `V_USAGE_BUCKET` / `V_USAGE_BRAND_NAME` / `V_USAGE_BRAND_IMAGE` | 否 | 依次为：间隔分钟数，默认 15；Worker 名，默认 `agent-usage`；R2 桶名，默认 `agent-usage-private`；页面名字，默认依次取 `V_AGENT_NAME`、工作区 IDENTITY.md 的名字、`Agent`；头像，默认取工作区 `avatars/` 或 `assets/avatar.*` 中的真实 PNG、JPEG 或 WebP，不跟随符号链接 |

| `V_DUAL_AGENT` | 否 | `1`：同一个飞书应用后面两个 Agent（RUNBOOK 8.8）。原来的 Agent（id `makaron`，工作区、会话、定时任务都不变）成为**员工 Agent**，是默认 Agent；新增**管理 Agent**（id `management`，工作区 `~/.openclaw/workspace-management`，第一次 reconfigure 时从员工工作区完整拷贝）。员工 Agent：exec 固定走本机节点 `V staff exec`（`v-staff` 用户运行，无 sudo、无 key），`tools.fs.workspaceOnly`，只用 DeepSeek（/vds、Worker；Codex 自己的 shell 被 OpenClaw 隐藏，只剩 node_exec），工具 deny 见 `STAFF_DENY`（会话、跨会话、主机控制、secrets、桌面、全局 skill 等）。管理 Agent：其余不变（sudo、/vcc、/vcodex），`memory.search.extraPaths` 指向员工记忆，能看两边会话（`tools.agentToAgent.allow` 两个都列，OpenClaw 对请求方和目标都核对）。需要飞书应用和 `V_OWNER_FEISHU_OPEN_ID`，只在 standalone |
| `V_MANAGEMENT_AGENT_NAME` | 否 | 管理 Agent 的显示名（卡片页脚），默认 `<V_AGENT_NAME> 管理版` |
| `V_MANAGEMENT_ALLOW_FROM` | 否 | 逗号分隔的 open_id：这些人的私聊路由到管理 Agent（主人总在内），也是 `v-ctl agent-route --by` 认的名单 |
| `V_MANAGEMENT_GROUPS` | 否 | 逗号分隔的 chat_id：这些群路由到管理 Agent；其余群归员工 Agent。`v-ctl agent-route` 改它并热加载 bindings，不重启网关 |
| `V_STAFF_ENV_KEYS` | 否 | 逗号分隔的 secrets.env 键名：只有这些写进 `/etc/v/staff.env` 给员工节点（默认一个都不给；`OPENCLAW_*`、`FEISHU_APP_SECRET`、`CLOUDFLARE_API_TOKEN` 拒绝） |
| `V_STAFF_BROWSER` | 否 | `1`：员工 Agent 也能用 `browser`。默认不给：本机 Chrome 以网关用户运行，带着主人的登录，2026.9.1 没有按 Agent 限制浏览器 profile 的设置 |

看板的 Cloudflare 令牌（`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`）只放在 `/etc/v/usage-cloudflare.env`（root，0600），由 systemd 读给发布用户，**不进 secrets.env**，因此网关和 Agent 的环境里都没有。env 文件里出现 `CLOUDFLARE_API_TOKEN` 时 split-env 报错。

默认模型和 V 相同：`deepseek` 预设，主模型 `deepseek/vds-deepseek-flash`（Codex harness），回落到 Worker 的 `deepseek/deepseek-flash`，直连 DeepSeek 官方 API；
压缩用 Worker 插件带质量检查的 `versa-fast-quality-v1`，最多重试 1 次。缺 `DEEPSEEK_API_KEY` 时 configure 报错，不会静默换成别的模型。`V_MODEL_PRESET=vercel` 是可选项。

`sandbox` profile 给 C 线：不开渠道（`OPENCLAW_SKIP_CHANNELS`）、不开原生 cron（沙盒睡着时不跑定时器）、
禁用 `message` 工具（没有渠道时它发到 internal-ui，图和文字都会丢）、`gateway.reload.mode: off`（沙盒里不热重载）、
Gateway 只绑回环，其余（模型、Worker、记忆、harness）与 standalone 相同。C 线可以再在输出上合并自己的插件。

## 5. update / rollback 语义

- `update.sh <new.tgz>`：校验包 → 解到 `releases/<new>` 并装依赖（不停服务）→ 停服务 → 状态快照到
  `/var/backups/v/` → 换 `current`、重新生成 openclaw.json → 起服务 → 健康检查 + 历史仍在的检查。
  任何一步失败自动回到旧版本（代码 + 快照）。工作区、会话、记忆、密钥不动。
- `rollback.sh`：`current` 换回 `previous`。两版 `openclawSchema` 相同时只换代码（保留升级后的新会话）；
  不同时必须带 `--restore-state <快照>`，否则拒绝（新版本迁移过的库旧代码不一定能读）。
- 两种回滚均由目标版本生成配置，然后由当前安装器保留受支持的主/子并发和同预设备用模型。只换代码时以切换前的配置为准，恢复快照时以快照为准。
- 工作区只在首次安装时种下：复制包里的 `workspace/`，用 `runtime/workspace-render.mjs` 填占位符（WORKSPACE、AGENT_ID、STATE_DIR、TIMEZONE，
  有剩下的就失败），再 `git init` 提交。之后的更新不碰工作区：新包里工作区的变化不自动合进来（对比命令还没做）。

## 6. 不进包、不进 git 的东西

密钥、`.env`、会话、记忆库、浏览器 profile、V 的个人内容（主人、群、open_id、V 自己的工作区）。
`config/` 生成器的输出只有 `${NAME}` 引用；包构建时扫描所有文本文件，发现像密钥的串就失败。

## 变更记录

- 2026-11-27 v-distro/1 初版（A 线）。与协调会话给的 v0 草案的差别：
  `runtime/locks/`、`runtime/components.json`、`runtime/gateway.env`、`runtime/ops/` 是新增的；
  codex/feishu 不按路径加载，盖在 OpenClaw 自己装的官方插件上（见第 3 节）；core 按 V 的布局摆放；
  `optional/` v0 只登记不带字节；tgz sha256 只在同平台可复现，跨平台以 `tarSha256` 为准。
- 2026-11-27 18:40 加 `runtime/core-ai/`（V 改过的 4 个 `@openclaw/ai` 文件，来源 `distro/runtime/overlays/`）；sandbox profile 禁用 `message`。
- 2026-11-27 20:20 `workspace/` 只取 `distro/workspace/payload/**`（B 线接口），`render.mjs` 作为 `runtime/workspace-render.mjs` 一起打包、种工作区时渲染占位符；
  manifest 记 `vCoreCommit`；sandbox profile 加 `gateway.reload.mode: off`；去掉了没实现的 `v-ctl workspace-diff`。
- 2026-11-27 23:10 `/opt/v/bin` 加 `openclaw` CLI 和 lark-cli 的环境变量映射（B 线工作区要求）。
- 2026-11-27 23:50 加可选组件（`V_DESKTOP`、`VOLCENGINE_API_KEY`、`--vsync-env`）；lark-cli 改为用自己的配置文件独立运行，B 线读的 `LARKSUITE_CLI_*` 由 `/etc/v/lark.env` 提供；V 的压缩设置；显示名 `V_AGENT_NAME`（内部 id 仍是 makaron）。
- 2026-11-28 01:20 去掉 Scene（Tianyi 定）；加可选的夜班插件（`V_NIGHTSHIFT_URL`）和 Cloudflare 隧道（`CLOUDFLARE_TUNNEL_TOKEN`）；`vplugins` 列表移到 components.json，可以钉到本仓库的旧提交并带逐文件 sha256；`v-ctl reconfigure` 用来应用安装后补上的配置。
- 2026-11-30 加 V Browser（`V_BROWSER=1`）：`optional/vbrowser/`（与 V 同字节，来源 `distro/runtime/vbrowser/`），安装后 `<release>/vbrowser/`（Browser Gateway、Broker）和 `plugins/v-browser-device`；
  `vplugins/v-browser-fill`；新命令 `vctl install-vbrowser`、`vctl vbrowser-services`；能力清单加 `vBrowser`（有 `localOnly`）；`/etc/v/vbrowser/`、`/var/lib/v-browser/`。
- 2026-12-01 Broker 0.5.0 与扩展 0.3.0 换成 v-browser PR #13；Broker 设置加配对确认页的身份（`V_AGENT_NAME`、`V_ORG_NAME` 派生，可选 `V_AGENT_AVATAR`）；`vctl cloudflare-tunnel`（客户给 API token 时建隧道、路由、DNS）。
- 2026-12-01 下午 同步 v-browser PR #13 头 e0138247：插件 `v-browser-device` 0.5.0、扩展 0.3.0 商店包；`V_BROWSER_PAIR_PAGE_URL` 默认置空（中心配对页未上线）；`V_BROWSER_SLOTS`（默认 16，最多 48）、`V_BROWSER_MAX_DEVICES_PER_OWNER`、`V_BROWSER_MAX_LEASES_PER_ACTOR`、`V_BROWSER_PRINCIPAL_ALIASES`、`V_ORG_NAME`。
- 2026-12-01 晚 同步 v-browser PR #13 头 6f985d84（Broker、插件字节到 6ee6226 不变）：「配对给谁」的名字回落（上下文名字 → 私聊会话标签 → Broker 可选身份解析钩子）；扩展换成 103b771 的 0.3.0 自分发包（带商店公钥，扩展 ID `ijmfpacelkpbhohdkfkjoicnaeigicpi`）；`V_BROWSER_PAIR_PAGE_URL` 默认 `https://vbrowser.tianyi.live/pair`（站点已上线），写成空值退回粘贴配对码。
- 2026-12-02 V Browser 换成 Tianyi 在 VLab 真机验收通过的版本 v-browser main 1006b9d6（PR #13、#14）：插件 0.6.0，`v_browser_pair` 由插件把连接链接直接私信给本人（飞书用机器人应用发卡片，其他渠道 `openclaw message send`），模型只知道「已发送」，拿不到链接；没有直发路径时退回由模型转发。Broker 0.5.0 字节不变；扩展 0.3.0 自分发包不变（内容与 1006b9d6 打出的包一致）。中心配对页「没装插件」状态多了「直接下载安装包」，下载地址按配对码推成本机 `https://<子域名>/v-browser/download`。payload 的 `skills/v-browser-device/SKILL.md` 和 RUNBOOK B.4/B.5 按新流程改写。
- 2026-12-03 节点与 V 对齐（standalone）：`tools.exec.host` 由 `gateway` 改为 `auto`；`plugins.allow` 加 `device-pair`、`cua-computer`（不再只随 `V_DESKTOP`）；`tools.alsoAllow: [computer]`；`gateway.trustedProxies: ["127.0.0.1/32"]`；有 https 的 `V_PUBLIC_ORIGIN` 时 `device-pair.publicUrl` = `wss://<主机>/v-node`；`vctl cloudflare-tunnel` 的路由加 `^/v-node(?:/j/<22 位>)?$` → Gateway 端口。没有新开关和新命令。
- 2026-12-01 加可选的 Token 用量看板（`V_USAGE`，包里 `optional/usage`，与 V 的 `apps/v-token-dashboard` 本机模式共用）；它的 Cloudflare 令牌单独放在 `/etc/v/usage-cloudflare.env`。
- 2026-12-03 加 `/vcodex`、`/vcc`，与 V 相同：`openai` 插件和 `models.providers.openai`（只有模型行，ChatGPT 登录是 OpenClaw 的 auth profile）、Codex `serviceTier: priority`；`anthropic` 插件和 `anthropic/claude-opus-5-5`（claude-cli，不写 provider 行）；`runtime/tools.json` 加 Claude Code 2.1.280（锁 `runtime/locks/claude-code`）；configure 保留 `openclaw.json` 的 `auth`（否则每次 reconfigure 都会把 ChatGPT 登录冲掉），并像 V 一样合并写服务用户的 `~/.claude/settings.json`（`CLAUDE_CODE_AUTO_COMPACT_WINDOW=900000`）。去掉 `/ds-pro` 和 vercel 预设的 `/v` 别名。
- 2026-12-03 V Browser 与生产 V 当晚的现场同字节：Broker 0.5.4、插件 0.7.0（rev `0.7.0-e1eec371`，V 的热换外壳布局：外壳 + `releases/<rev>/` + `current`，没有 npm 依赖，去掉 `runtime/locks/v-browser-device`）、扩展 0.3.2，均等于 v-browser main 8f29193；Browser Gateway 的 `relay-server-CUTMohH9.js` 换成带 12-02/03 中继补丁的 V 现场字节；技能 `v-browser-device` 跟上 main（`v_browser_acquire` 的 `task`、卡片说法）。`V_AGENT_NAME` 不是 V 时，configure 在插件的模板覆盖目录 `plugins/v-browser-device/templates/` 写一份把「V」换成 Agent 名的配对卡片（V 自己的覆盖机制）。
- 2026-12-07 Agent 在自己机器上有 root，同 V（车脉：Agent 自己换不了 key）。网关单元 `NoNewPrivileges=false`、`SupplementaryGroups=adm systemd-journal`（V 的 drop-in `25-v-self-maintenance.conf`）；`vctl units` 写 `/etc/sudoers.d/v-agent-root` 和 `/usr/local/sbin/v-self-restart`。`runtime/ops/` 多四个文件：V 的 `v-self-restart.py`、`v-self-restart-gateway.mjs`，以及 v-distro 的 `sentinel.py`（结果直发飞书，应用取自 `/etc/v`）、`v-openclaw-cli`（以网关环境、服务用户跑 CLI）。`reconfigure`、`update`、`rollback` 在网关 cgroup 里拒绝运行（退出码 3），`uninstall` 只允许 `--dry-run`。全局 skill 安装跨文件系统（`EXDEV`）时不再先删旧目录。工作区 `TOOLS.md` 加「管理这台服务器」一节（会追加到已有工作区的末尾）。
- 2026-12-09 双 Agent（`V_DUAL_AGENT=1`，车脉：超级小顾 / 小顾）：同一个飞书应用，原 Agent 原地成为员工 Agent，新增管理 Agent；员工 Agent 不是 root（本机节点 `v-staff`、`fs.workspaceOnly`、deny 列表、只用 DeepSeek），管理 Agent 单向看员工的记忆和会话；`bindings` 由 `V_MANAGEMENT_ALLOW_FROM`、`V_MANAGEMENT_GROUPS` 生成。新命令 `vctl staff-services`（启动员工节点，首次配对：只在那一个短进程的环境里放网关 token，节点命令批准前先停掉它；之后节点只用自己的设备凭证）、`vctl agent-route`。`fingerprint` 加管理工作区（前缀 `@management/`）；记忆实时索引器跟随两个 Agent。不开时生成的 openclaw.json 与之前逐字节相同。
- 2026-12-08 升级、回滚的数据比对（`fingerprint --compare`）挪到网关启动之前：之前在启动后比，Agent 自己的后台任务（车脉：会议自动跟进）一起来就写工作区，被当成数据丢失，整次升级回滚。启动后再比一次 `--running`：数据库缺了仍算失败，工作区的变化只列在 `changedWhileRunning`。`rollback.sh` 比对不通过时网关照样起来，最后报错。
- 2026-12-14 网关单元加 `MemoryMax`（默认内存的 85%，同 V 的 drop-in）和 `MemoryHigh`（默认 `infinity`）（车脉：一个 ffmpeg 同时解码 33 段 HEVC 原片，32G 机器内存打满后 thrash 一小时，没有触发 OOM）。`install.env` 的 `V_GATEWAY_MEMORY_MAX` / `V_GATEWAY_MEMORY_HIGH` 可覆盖。与已有的 `MemorySwapMax=0`、`OOMPolicy=continue`、`Delegate=memory` 一起，网关下的子进程超限时在网关的 cgroup 里被 OOM 杀掉，网关不重启。High 不照搬 V 的 48G：不用 swap 的 cgroup 超过 High 只会被节流，测试机上子进程卡在 High 和 Max 之间 5 分钟，整个网关 cgroup 90% 时间停顿、没有进程被杀；只设 Max 时 3.5 秒杀掉。不开 systemd-oomd（V 没开；它按整个 cgroup 杀，会连网关一起杀）。工作区 AGENTS.md「资源与等待」后加「重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）」：重 CPU、重磁盘的活（视频转码/编码、大批量渲染、大批量压缩解压、本地大模型推理）不在网关这台机器上跑，交给可用的已配对计算节点（`exec host=node`），这台机器只放文件；不写死节点；开始下放前说清楚用哪个节点、为什么、预计多久（按实测速度估；估不出就直说，并给出第一个检查点）、结果怎么回来。TOOLS.md「优先级」第 3 条只指向这条规则，本机渲染命令已删。
- 2026-12-14 网关内存上限：`MemoryMax` 默认内存的 85%，`MemoryHigh` 默认 `infinity`（无 swap 时 High 只节流）；`install.env` 的 `V_GATEWAY_MEMORY_MAX/_HIGH` 可覆盖。`systemctl set-property` 留在 `/etc/systemd/system.control` 的 `MemoryHigh/MemoryMax` 文件由 `vctl units` 备份后删除（原件在 `/var/lib/v-distro/system.control-backup/`），否则它们优先级更高、安装包的值不生效。工作区 AGENTS/TOOLS 加重任务规则；升级时把标记段外手写的同名「## 重任务…」一节去掉（`workspace/update-policy.json` 的 `dedupe`），避免两段重复。
- 2026-12-14 `channels.feishu.allowBots: true`（同 V）：别的机器人在群里 @ 本 Agent 时收下（A2A）。之前没设，默认 false，网关记 `dropping bot message … (allowBots=false)` 后丢掉——车脉群里 V 的 @小顾 从 11-30 起一条都没送到。自己发的消息、机器人来回刷屏仍由 OpenClaw 丢弃。同一版去掉 `V_ACCESS=owner`（Tianyi 12-14：安装包里不能只收主人的消息；owner 模式按发送人只放主人，别的 Agent 的 @ 也进不来）：只剩开放一种，install.env 里留着的 `owner` 读成 `open`，升级不报错；`v-ctl capabilities` 的 `staffAccess` 不再因它关掉。

- 2026-12-24 DB parity：核心快照更新到 feishu-footer-20261224。重配与升级保留已有正整数主/子并发；单 Agent 主模型不变且整条回退链受支持时，保留回退顺序（含显式空链）。已有 Astra 回退只从包内模板生成，不继承自定义 provider/URL。不改变新装默认，不启用额外系统配额。

- 2026-12-24 随包提供 V 同字节 v-agent-shell-cgroup.py 及可选的独立服务管理器（RUNBOOK 8.12），不更改网关 unit，不随升级自动开启。

- 2026-12-24：同步 V 已上线的 output-redact-20261224（#843），仅更新脱敏实现；沿用 #844 数据库补丁及 #845 回滚保护，安装接口不变。
