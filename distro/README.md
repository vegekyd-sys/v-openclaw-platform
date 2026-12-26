# V 发行包（v-distro）

把生产 V 的某个 release 打成一个可以装到别的机器上的包：客户单独部署（Ubuntu 24.04 + systemd + 原生飞书）
和沙盒版 Mirror V（mirror-v-portal 消费同一个包）共用。包的接口见 [CONTRACT.md](CONTRACT.md)。

改安装包、出新版本、给部署方写升级说明，按 [RELEASING.md](RELEASING.md)。

这条线**不改** V 自己的发布流程：`promote-to-v.mjs`、VLab、捕获和哨兵照旧。它只读 `release/captured/` 和
`captured-store` 分支里已经捕获的 V 字节。

## 目录

| 路径 | 内容 | 归属 |
| --- | --- | --- |
| `build/build.mjs` | 从 git 对象构建 `v-distro-<ver>.tgz`（可复现） | A 线 |
| `build/lock.mjs` | 生成 `runtime/locks/<name>/` 的 npm 锁（要联网，不在测试里跑） | A 线 |
| `build/smoke/smoke.sh` | 在测试机上（ssh）跑 install / update / rollback 冒烟 | A 线 |
| `runtime/components.json` | 各部分怎么装、插件 id、锁的来源、脱敏规则、不进包的捕获 | A 线 |
| `runtime/tools.json` | Node 与 codex / makaron-cli / lark-cli 的钉死版本 | A 线 |
| `runtime/gateway.env` | V 的 Gateway 行为开关（无密钥） | A 线 |
| `runtime/locks/` | core、codex 插件、feishu 插件、三个工具的依赖锁 | A 线 |
| `install/` | install.sh / update.sh / rollback.sh / v-ctl、`lib/`、systemd 模板、`config/` 生成器 | A 线 |
| `workspace/` | 去个人化的 V core + Mirror 上手引导；包里只取 `payload/**` 和 `render.mjs` | **B 线** |

## 构建

```bash
pnpm install          # 拉 captured-store（postinstall），只需一次
node distro/build/build.mjs --release db91-lifecycle-proof-20261127 --version 2026.11.27-db91-lifecycle-proof.r1 --out dist-distro
```

只读已提交的内容：先提交，再构建。输出 `<pkg>.tgz`、`<pkg>.tgz.sha256`、`<pkg>.tgz.json`（含 `tarSha256`）。
B 线的工作区还没合进来时，用 `--workspace-ref <分支或提交>` 指过去（例如 `origin/claude/distro-workspace-cd7827`）。

构建时会：
- 逐个文件按捕获 manifest 校验 sha256；captured-store 上多出或少了文件都失败；
- 套用 `components.json` 的脱敏规则（V 的运行时代码里写死了 V 自己的飞书群 id，见下）；
- 扫描整个包里像密钥、飞书 open_id / chat id / app id 的串，有就失败。

## 安装（客户机器）

```bash
tar xzf v-distro-<ver>.tgz
cp v-distro-<ver>/install/v.env.example v.env && vi v.env      # 主人、模型 key、飞书应用
sudo v-distro-<ver>/install/install.sh --env-file ./v.env --probe
# 国内网络：--registry https://registry.npmmirror.com --node-mirror https://npmmirror.com/mirrors/node/v22.23.1/
```

到客户现场部署按 [DEPLOY.md](DEPLOY.md)（总纲）和 [RUNBOOK.md](RUNBOOK.md)（逐步执行）做。装之前先跑 `install/preflight.sh`。
连不上 GitHub、nodejs.org、dl.google.com 的机器：
- 用 `distro/build/offline-kit.sh` 生成部署包，安装时加 `--kit`；
- 连不上的服务写进 `V_UNREACHABLE`，它们的 key 不会被用上。

装好后：`v-ctl status`、`v-ctl health`、`v-ctl probe`、`v-ctl openclaw <命令>`（以服务用户和服务环境跑 OpenClaw CLI）、
`v-ctl pair <code>`（老板第一次私聊机器人时批准配对）。

升级：在新包里跑 `sudo v-distro-<new>/install/update.sh --probe`；回退：`sudo /opt/v/current/install/rollback.sh`。
语义见 CONTRACT.md 第 5 节。

## 可选组件

都在 env 文件里打开（`install/v.env.example`），不打开时什么都不装、不配。

| 组件 | 打开方式 | 客户机需要 | 做不到的 |
| --- | --- | --- | --- |
| 桌面接管 + computer use | `V_DESKTOP=1` | amd64；约多占 0.5–1 GB 内存；能访问 dl.google.com 和 Ubuntu 软件源。显示器是 Xtigervnc，无界面机器不需要 Xvfb 或显卡 | 接管链接默认只在本机能打开（`http://127.0.0.1:23950`，可以用 `ssh -L 23950:127.0.0.1:23950` 访问）。要在内网或公网打开，需要客户自己的反向代理或隧道，再设 `V_PUBLIC_ORIGIN` |
| V Browser（V 操作主人自己电脑上的 Chrome） | `V_BROWSER=1`，加上 `V_PUBLIC_ORIGIN` 和隧道路由 `<域名>/v-browser` → `http://127.0.0.1:23890` | 约多 400 MB 内存、500 MB 磁盘（第二份 openclaw）；apt 能装 nginx | 没有公网地址时只有这台机器上的 Chrome 能连，能力清单 `vBrowser` 为 `on:false`、`localOnly:true`。步骤见 RUNBOOK「V Browser」 |
| 语音消息转文字 | `VOLCENGINE_API_KEY` | 火山新版控制台的 key，并开通「录音文件识别极速版」；能访问 openspeech.bytedance.com | — |
| VSync | `install.sh --vsync-env <file>` | Portal 签发的身份文件，由人带外交付；能用 HTTPS 访问 mirror-v-portal.vercel.app | 要等 Portal 那边启用；启用前 `mirror-vsync.py whoami` 返回 `VSYNC_DISABLED` |
| Token 用量看板 | `V_USAGE=1` | 本机只读采集，不需要账号。发布需要客户的 Cloudflare 账号（Workers、R2）、一个在该账号下的域名，以及 `/etc/v/usage-cloudflare.env` 里的 API 令牌。安装时用 `npm ci` 按锁文件装 Wrangler 4.163.0（约 100 MB） | 时间按北京时间的自然日统计，与 V 的看板相同。只统计本机 OpenClaw 记录到的用量 |

VSync 身份文件也可以直接放到 `/etc/v/vsync.env`（root 0600，只含 `NEXUS_VSYNC_URL`、`NEXUS_VSYNC_AGENT`、`NEXUS_VSYNC_TOKEN`），之后 `sudo systemctl restart openclaw-gateway` 才会进 agent 的环境。不要放进 `secrets.env`：那份文件只放以 `_KEY`、`_SECRET`、`_TOKEN` 结尾的密钥。验收：以 openclaw 用户、在网关环境里运行 `python3 <工作区>/scripts/mirror-vsync.py whoami`，应返回自己的 agent id 和 counterparts `["private-v"]`。

- 控制链接是不记名的，谁拿到都能接管桌面。所以客户版用 `controlAnywhere:false`：主人在群里要链接时，链接通过私聊发给他（V 本身是 true）。
- Chrome 只从 Google 官方 apt 源装：先核对签名钥主指纹 `EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796`，apt 用 `signed-by` 只信这把钥匙。机器上已有的 chromium 和 playwright 浏览器不会被用到。

## 客户之后可以自己补的

很多功能在 V 上依赖 Vercel、Cloudflare 或别的账号。安装器的原则是「有凭据就启用，没有就跳过」：缺了不会报错，补上之后跑一条命令就生效。

做法都一样：把值写进 `/etc/v/install.env`（普通配置）或 `/etc/v/secrets.env`（以 `_KEY`、`_SECRET`、`_TOKEN` 结尾的密钥，root 0600），然后运行

```bash
sudo v-ctl reconfigure
```

它会补装新打开的组件需要的系统包，重新生成配置和 systemd 单元，只重启一次网关，再把可选服务拉起来。会话、记忆、工作区都不动。

| 功能 | 要什么 | 写到哪 | 备注 |
| --- | --- | --- | --- |
| 模型（默认） | DeepSeek API key | `secrets.env`：`DEEPSEEK_API_KEY` | 主模型 vds 走 Codex，回落到 Worker |
| 模型（Vercel AI Gateway） | Vercel 账号的 AI Gateway key | `install.env`：`V_MODEL_PRESET=vercel`；`secrets.env`：`AI_GATEWAY_API_KEY` | 可选，不是默认 |
| 飞书 | 客户在飞书开发者后台自建的企业应用 | `install.env`：`FEISHU_APP_ID`、`V_OWNER_FEISHU_OPEN_ID`；`secrets.env`：`FEISHU_APP_SECRET` | 没填 open_id 时第一次私聊走配对码：`v-ctl pair <code>` |
| 公网链接（Cloudflare 隧道） | Cloudflare 账号、一个域名、Zero Trust 里建的 tunnel 的 token | `secrets.env`：`CLOUDFLARE_TUNNEL_TOKEN`；`install.env`：`V_PUBLIC_ORIGIN=https://<域名>` | 在 Cloudflare 后台给 tunnel 加路由：`<域名>/desktop-handoff` → `http://127.0.0.1:23950`。cloudflared 用 V 上的版本（2026.7.2），按 sha256 校验。也可以用自己的反向代理，不用 Cloudflare，只设 `V_PUBLIC_ORIGIN` |
| 桌面接管 + computer use | 无账号；amd64、多约 1 GB 内存 | `install.env`：`V_DESKTOP=1` | 接管链接要让外面能打开，需要上一行的公网链接 |
| V Browser（主人自己的 Chrome） | 公网链接（上上行）；主人在自己的 Chrome 装扩展 | `install.env`：`V_BROWSER=1` | Cloudflare 后台给 tunnel 加路由 `<域名>/v-browser` → `http://127.0.0.1:23890`。Broker 0.5.0、插件 0.6.0、扩展 0.3.0（都来自 v-browser main 1006b9d6，即 PR #13、#14，2026-12-02 Tianyi 在 VLab 验收），见下「V Browser」 |
| 语音消息转文字 | 火山引擎新版控制台的 key，开通「录音文件识别极速版」 | `secrets.env`：`VOLCENGINE_API_KEY` | |
| 夜班 | 一个在跑的夜班服务（`vegekyd-sys/v-nightshift`） | `install.env`：`V_NIGHTSHIFT_URL=http://127.0.0.1:24879` | 打开 workboard 和 nightshift-feishu 插件。夜班服务本身目前不在发行包里 |
| VSync | Portal 签发的身份文件 | `sudo v-ctl vsync-env <文件>`，然后 `sudo v-ctl reconfigure` | 只用 HTTPS 访问 mirror-v-portal.vercel.app |
| 记忆向量检索 | Google AI key | `secrets.env`：`GOOGLE_API_KEY` | 没有时只用关键词检索 |
| Token 用量看板 | Cloudflare 账号（Workers + R2），域名在同一账号下 | `install.env`：`V_USAGE=1`，可选 `V_USAGE_DOMAIN`、`V_USAGE_ACCESS`；令牌用 `put-secrets.py --file /etc/v/usage-cloudflare.env` 写入，**不进 secrets.env** | 默认地址 `https://usage.<V_PUBLIC_ORIGIN 的域名>/`，公开且 noindex（与 V 相同），可改为 Cloudflare Access。每 15 分钟增量采集并发布，每天 4 点全量校正。RUNBOOK「用量看板」 |
| 看图、生图 | xAI key | `secrets.env`：`XAI_API_KEY` | |
| 创作、社媒检索等 skill | 各 skill 自己的 key，比如 `MAKARON_API_KEY`、`APIFY_API_KEY` | `secrets.env` | `secrets.env` 里的变量 agent 运行命令时都拿得到，skill 没有 key 时会如实说没开通 |
| 把网页或应用部署到 Vercel | Vercel token | `secrets.env`：`VERCEL_TOKEN` | 包里没有任何 skill 依赖它（V 的 report-web 部署 skill 不带）；有了以后 agent 可以用 `npx vercel --token "$VERCEL_TOKEN"` |

V 上依赖 Cloudflare 或 Vercel、但不在客户版里的：
- Control UI 和语音入口的公网地址（V 的 cloudflared）：客户版网关只听回环。
- 夜班看板的公网地址加 basic auth（nightshift.tianyi.live）。
- Mirror V 的 Portal（Vercel）：沙盒版用，客户单独部署不需要。

## V Browser

和生产 V 同一套架构（2026-11-30 只读盘点 V）；Broker、插件和扩展换成 v-browser PR #13（配对确认页显示 Agent 身份、协议版本协商、设备按人归属和公平分槽；与 V 现网的 0.2.6 扩展和 0.4.x Broker 互相兼容），Browser Gateway 与 V 同字节。字节在 `runtime/vbrowser/`（`manifest.json` 逐文件记 sha256 和 v-browser 仓库的来源提交），打包进 `optional/vbrowser/`，只在 `V_BROWSER=1` 时安装：

| 部分 | V 上 | 发行包 |
| --- | --- | --- |
| Browser Gateway：单独一个 OpenClaw，跑扩展中继（16 个 profile，127.0.0.1:23901–23916） | `openclaw-vlab-browser.service`，`/srv/vlab-browser/releases/native-browser91-20260905/runtime/openclaw` = openclaw@2026.9.1 + 12 个改过的文件（`relay-server-CUTMohH9.js` 含 12-02/03 的六个中继补丁） | `v-browser-gateway.service`（用户 `vbrowser`），同一个 openclaw@2026.9.1 + 同样 12 个文件，字节与 V 2026-12-03 02:30 的现场相同 |
| Broker：设备、配对、租约；公网 WS 与安装页 | `v-browser-broker.service`，`/srv/vlab-browser/releases/v-browser-0.5.4-20261203/app`（Broker 0.5.4 = v-browser main 8f29193），23890/23891 | `v-browser-broker.service`，同样的 Broker 0.5.4 字节，同端口、同环境变量 |
| CDP 门面（nginx） | `v-browser-cdp-proxy.service`，tailnet 地址 24901–24916 → 239xx | `v-browser-cdp-proxy.service`，`v-browser-cdp.localhost:24901–24916`（回环；OpenClaw 只对非 `localhost` 字面的主机走远程 CDP 路径，V 用 tailnet 地址达到同样效果） |
| 插件 `v-browser-device` 0.7.0 | `/opt/v-browser/plugin`：热换外壳（`index.js`、`hotswap-shell.mjs`、`surface.json`、`openclaw.plugin.json`）+ `releases/0.7.0-e1eec371/` + `current` | `plugins/v-browser-device`，同样的布局和字节（不带 V 的旧 rev）；没有 npm 依赖。`V_AGENT_NAME` 不是 V 时，`templates/` 里多三张把「V」换成 Agent 名的卡片（插件自己的覆盖目录） |
| 插件 `v-browser-fill` | `/opt/v-browser-fill/plugin`（= 本仓库 `apps/v-browser-fill/plugin`） | `vplugins/v-browser-fill`，五个文件钉 sha256 |
| 扩展 | V 的 Broker 提供 `v-browser-extension-0.3.2.zip`（自分发包，带商店公钥） | 同一个 0.3.2 包（sha256 与 V 相同），安装页 `/v-browser/download`；扩展 ID `ijmfpacelkpbhohdkfkjoicnaeigicpi` |
| 主配置与 Worker 配置 | 两个 openclaw.json：两个插件、`vbrowser-01..16` profile（`attachOnly`，cdpUrl 带 `${V_BROWSER_RELAY_TOKEN}`）、ssrf 允许门面地址 | 生成器写同样的键；Worker 配置由 Worker 插件从主配置派生 |
| 本机密钥 | admin token、relay token（各一份副本给不同读者）、Browser Gateway 的 token | `configure` 生成，每个读者一份 0600：`/etc/v/vbrowser/{relay.env,gateway.env,broker-admin-token}`、`/var/lib/v-browser/broker/{admin-token,upstream-relay-token}`、Browser Gateway 的 `credentials/browser-extension-relay.secret` |

每个发消息的人是独立的身份（`feishu:<open_id>`），各自配对自己的 Chrome、互不影响；16 个槽位照 V 保留。V 的 `principalAliases`（把同一个人的另一个身份映射过去）不带，需要时用 `V_BROWSER_PRINCIPAL_ALIASES` 写任意多人的映射。员工要用，前提是 Agent 对员工开放（客户版飞书目前只放行主人，这个 PR 不改）。没带的 V 专属项：V 的 tailnet 地址、V 的安装页域名（插件里写死的默认值，发行包总是覆盖 `installUrl`）。

PR #13 合并后要把 `manifest.json` 的提交换成合并后的 main 提交并重新核对 sha256。客户给的是 Cloudflare API token（不是 tunnel token）时，`v-ctl cloudflare-tunnel` 建隧道、路由和 DNS（RUNBOOK B.2）。

`install-vbrowser` 把它装进当前版本（npm ci 第二份 openclaw、Broker 的 ws、插件的 typebox）；`vbrowser-services` 起停三个服务（关掉或回滚到没有 V Browser 的版本时撤掉单元，配对和密钥保留）。升级、回滚、卸载、备份都覆盖（备份含 `/var/lib/v-browser`）。

## 客户自己建飞书应用

安装器不建应用。客户在飞书开发者后台（open.feishu.cn）建一个企业自建应用，然后：

1. **添加应用能力**：机器人。
2. **事件与回调 → 事件配置**：订阅方式选「使用长连接接收事件」，订阅以下事件：
   - 接收消息 `im.message.receive_v1`
   - 用户进入与机器人的会话 `im.chat.access_event.bot_p2p_chat_entered_v1`
   - 机器人进群 `im.chat.member.bot.added_v1`、机器人被移出群 `im.chat.member.bot.deleted_v1`
   - 消息被添加、取消表情回复 `im.message.reaction.created_v1`、`im.message.reaction.deleted_v1`
   - 云文档新增评论 `drive.notice.comment_add_v1`
   - 审批评论新增、删除 `approval.instance.comment.created_v4`、`approval.instance.comment.deleted_v4`
3. **事件与回调 → 回调配置**：同样用长连接，订阅卡片回传交互 `card.action.trigger`。
4. **权限管理 → 批量处理 → 批量导入/导出权限**：导入包里的 `install/feishu-app-scopes.json`，一次开通应用身份 171 项、用户身份 257 项。
   这份清单是 V 自己的应用（V - Makaron）2026-11-27 导出的权限，再加上两种身份的 `bitable:app`、`sheets:spreadsheet`。用户身份覆盖了 V 本人授权过的 245 项（B 线的 `distro/workspace/feishu-user-scopes.txt`），只有 `auth:user.id:read` 不在里面：它是 OAuth 登录时默认附带的，后台批量导入不认它，放进去会让整份导入卡住。
   开齐之后，主人在上手引导里点一次授权，就能像 V 一样读写文档、日历、任务、多维表格和表格。应用上没有开通的权限，脚本不会去申请，也不会报错。
5. **人事和薪酬类权限**（导入后会提示设置数据范围）：数据范围选「全部」。
6. **版本管理与发布**：创建版本并发布（企业内部应用一般由管理员审核）。
7. 把 App ID、App Secret 写进安装用的 env 文件（`FEISHU_APP_ID`、`FEISHU_APP_SECRET`）。主人的 open_id 不知道也没关系，私聊时会走配对码。

## 飞书、lark-cli 与 agent 名字

- lark-cli 用 `~/.lark-cli/config.json` 独立运行；configure 用 `config init --app-secret-stdin` 写这个文件，运行时不带任何 OpenClaw 环境变量。
  原因：环境里有 `LARKSUITE_CLI_APP_*` 时，lark-cli 会禁用 auth 命令，也拿不到应用令牌；有 `OPENCLAW_*` 时，它会要求先 `config bind`，并把配置写到另一个 profile 目录，B 线的脚本读不到。
  `/opt/v/bin/lark-cli` 和 B 线的 `feishu-docs.py` 会去掉同一批变量。
- B 线工作区靠 `LARKSUITE_CLI_APP_ID/SECRET/CONFIG_DIR` 判断有没有绑定飞书应用，由 `/etc/v/lark.env` 提供给 Gateway（agent 的 exec 会继承）。缺了这个文件，上手引导会说「接不上飞书」。
- 谁能和它说话（要先填 `V_OWNER_FEISHU_OPEN_ID`；没填主人时私聊走配对码、群聊关闭）：
  - 和 V 一样对所有人开放：同事能私聊它（`dmPolicy: open` + `allowFrom: ["*"]`，每人一个独立会话），群里所有人的消息都进来、不用 @（`groupPolicy: open` + `groupAllowFrom: ["*"]` + `requireMention: false`）。群里什么时候开口、替同事做事时不用主人的飞书授权、不以主人名义发言、不给别人看主人的记忆和别的会话，靠工作区的 AGENTS.md / REDLINES.md（「主人以外的人」）和 lark-cli 的主人发言拦截；主人命令（`commands.ownerAllowFrom`）和 OpenClaw 的主人专用工具（定时任务、gateway、computer 等）仍只给主人，同事只能 `/new`、`/reset` 自己的会话。
  - 别的 Agent（机器人）在群里 @ 它也收（`allowBots: true`，同 V），这样 V 和客户 Agent 能在群里互相交代事（A2A）。
  - 「只给主人」的 `V_ACCESS=owner` 在 2026-12-14 去掉了（Tianyi：安装包里不能只收主人的消息；它也会挡住别的 Agent 的 @）。install.env 里还留着 `V_ACCESS=owner` 的，按开放处理，升级不会因此失败。
  - 注意：这个插件里 `groupAllowFrom` 按群的 chat_id 放行（`"*"` 放行所有群）、`groupSenderAllowFrom` 按发送人放行；把 open_id 写进 `groupAllowFrom` 会挡住所有群。
  - install、update、`sudo v-ctl reconfigure` 都按 install.env 重新生成。已装客户机升级到这一版后的核对见 RUNBOOK 附录 B。
- 卡片页脚显示的名字来自 `V_AGENT_NAME`（默认 `V`）。内部 agent id 仍是 makaron（见 CONTRACT 第 4 节）；`V_OWNER_NAME` 等配置不受影响。

## 备份与恢复

`sudo v-ctl backup` 在 V 运行中做一次完整备份，不停服务：

- 内容：`~/.openclaw`（工作区和记忆、agent 与会话数据库、配置）、lark-cli 的配置和令牌（`~/.lark-cli`、`~/.local/share/lark-cli`）、`/etc/v`（包括 `secrets.env`）、`/var/lib/v-distro`。
  不包括能重新生成的部分：OpenClaw 自己从 npm 装的插件、缓存、日志、临时锁，以及浏览器的缓存目录（浏览器的登录资料在备份里）。
- 数据库用 SQLite 的在线备份复制，运行中的网关不会读到写了一半的文件；每个库都做 `integrity_check`，并记录各表行数。
- 结果是一个文件 `/var/backups/v/archives/v-backup-<版本>-<时间>.tar.gz`，权限 0600 root，旁边有 `.sha256`。里面的 `v-backup-manifest.json` 记了每个文件的 sha256。
  **这个文件包含密钥**，只存本机或客户自己的加密存储，不要发到聊天或公共位置。

**定时备份**（例：每天 03:17，保留最近 7 份）：

```bash
echo '17 3 * * * root /usr/local/bin/v-ctl backup --keep 7 >> /var/log/v-backup.log 2>&1' | sudo tee /etc/cron.d/v-backup
```

想放到别的盘：`v-ctl backup --out-dir /mnt/backup/v --keep 14`。

**核对一份备份**（不碰正在运行的 V）：

```bash
sudo v-ctl restore-backup /var/backups/v/archives/v-backup-….tar.gz --root /tmp/v-restore-check
```

它会把备份解到那个目录，逐个文件核对 sha256，每个数据库做 integrity_check 并核对行数，通过才算成功。

**在新机器上恢复**：

1. 用同一个版本的发行包装好 V：`install.sh --env-file <备份里的 etc/v/install.env 和 secrets.env 合在一起>`。新机器的 env 也可以重新填写。
2. 停服务：`sudo systemctl stop openclaw-gateway v-memory-indexer`。
3. 恢复：`sudo v-ctl restore-backup <备份文件> --live`。它先核对，再把现在的 `~/.openclaw` 移到 `~/.openclaw.replaced-<时间>`（不删除），然后放回备份里的所有内容。
4. 让配置和服务对齐：`sudo v-ctl reconfigure`（会重新生成配置、启动网关、装回插件和技能、检查记忆索引）。

## 依赖与 V 一致的证据（2026-11-27）

- core：`lock.mjs core-openclaw openclaw@2026.9.1 --before 2026-09-04T13:00:00Z` 解出的依赖，与 V
  `/opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/core/node_modules` **310/310 个包版本相同**，
  锁里多出的 41 个只是其他平台的可选原生包。
- feishu：同法（`--before 2026-09-09T04:00:00Z`），与 V 的 feishu 目录 **85/85 相同**（依赖是 bundleDependencies）。
- codex 插件与 codex CLI 的锁直接从 V 拷来（`~/.openclaw/npm/projects/openclaw-codex-…`、`/opt/codex-0.169.1-v`）。
- `runtime/ops/` 的三个脚本与 V 上 `/opt/v-sentinel`、`/opt/v-ops` 里的文件 sha256 相同。

## V 字节里的个人内容

- `gpt-live-call-lifecycle.mjs`（core，V 的语音）写死了 V 自己的飞书群会话 key。构建时把群 id 换成
  `oc_redacted_by_v_distro`，manifest 记下原 sha256 和新 sha256。语音不在包里，这个 key 永远不会命中。
- `v-session-relay` 的 `ownerName` 默认 `"Tianyi"`，配置生成器用 `V_OWNER_NAME` 覆盖。
- Worker 插件很多地方默认 agent id `makaron`，所以发行包的内部 agent id 也是 `makaron`（用户看不到）。

## 装的时候踩到的 V 的结构

- V 的 core 用相对路径 `../../npm/projects/openclaw-feishu-…/node_modules/@openclaw/feishu/…` 引用飞书插件
  （V 的 release 目录里有一个同名符号链接）。不管飞书开不开，缺这个链接 Gateway 都起不来。安装器会扫描
  core 覆盖层里所有这种引用并建同样的链接，引用了包里没有的包就失败。
- V 的 `core/` 就是 openclaw 包本身、依赖在 `core/node_modules`；Worker 直接解析 `openclaw/node_modules/<依赖>`，
  npm 默认把依赖提升到外层会让 Worker 的第一轮就报 Cannot find module。安装器 `npm ci` 到临时目录后按 V 的布局摆放。
- 2026.9.1 第一次启动会从 npm 装“配置里提到但缺的”官方 provider 插件（如 `@openclaw/deepseek-provider`、
  `@openclaw/vercel-ai-gateway-provider`，版本跟宿主一致），然后以退出码 1 要求重启一次；systemd 的
  `Restart=always` 会自动重启，`install.sh` 的健康检查等得住。用 `--registry` 时这些安装也走同一个源。

## 测试

```bash
node --test distro/build/build.test.mjs distro/install/lib/*.test.mjs distro/install/config/openclaw-config.test.mjs
```

在 `pnpm test` 里登记为 `v-distro` 套件（`platform/catalog.json`）。全部离线：临时 git 仓库 + 假捕获。

**不要在工作站上起 Gateway 或用 Docker 跑 x86 模拟**：2026-11-27 这样做把一台 24 GB 的 Mac 拖死了，而且
模拟下 systemd 根本启动不了服务。安装冒烟只在测试机上跑：`distro/build/smoke/smoke.sh <ssh 主机> install …`。

## 验收记录（2026-12-24 22:42 CST，正式版 `distro-2026.12.24-db-parity.1`，dev `0ab1d625`，PR #843–#847）

大目录清单和网页回显进入工具结果时，旧脱敏逻辑会反复扫描长文本；旧 core 快照也缺少后续数据库优化。VLab 用约 20 万字符的合成目录复现，脱敏及 SQLite 写入单项从 7.55 s 降至 65 ms（非整轮消息耗时）。生产 V 自重启后，真实工具多行输出、跨轮读回和长文本末尾脱敏均通过。正式包锁定 `output-redact-20261224`。

- 从同一 tag 构建两次，第二次 `tarSha256 OK`，本次两个 tgz 逐字节一致。
  - tarSha256 `651493924f6bd6301a08aa911f72fd445c7b43046f21bf0f35cfb050bb424b09`
  - tgzSha256 `516b336c3b2bc06c9555e413acbc5ab2c13d2bc78d0f244d1af4229502f473d5`（本次传输校验值；其它机器的 zlib 可能不同，仅批准 tar）。
- 首尔 VClone 独立 systemd 环境，用模拟工作区和测试账号，执行正式包 `update.sh --probe`：退出 0，`Updated 2026.12.08-agent-root.2 -> 2026.12.24-db-parity.1`。启动前、后两行 `fingerprint-compare` 均为 `ok:true`、215 文件、lost 0，后者 `running:true`、changedWhileRunning 0；工作区冲突 0。真实模型、历史读回、健康和记忆检查通过，技能 47 → 47（installed 47 / failed 0）。
- 安装后的脱敏模块与生产 V 哈希一致；长清单末尾拆分及编码凭据脱敏回归通过。SQLite 34,000 个不同会话键的分块查询、顺序及去重，FTS 缺索引与精确删除，大库跳过预读及小库预读均通过。
- 此前演练复现了回滚把并发重置为 8；#845 修复。正式包手动回滚：两次比对 215 文件无丢失，读回升级前后两轮记录。再次升级注入健康检查故障，自动恢复快照并回到旧版，历史探针读回 3 轮。各阶段保留 45/45 并发、VDS 主模型和 Astra 备用、记忆标记、47 项技能、Gemini 中转配置 1 行，memory-check 通过。
- 容量注意：从该旧版升级时，旧版 snapshot 在停机后写未压缩 tar，恢复时还会留下被替换的状态目录；若备份和状态共用文件系统，停机前按两份状态数据加余量核算。快照失败早于自动回滚处理，不得以成功升级的小型测试结果替代此检查。

## 验收记录（2026-12-14，正式版 `distro-2026.12.14-memory-guard.1`）

车脉 12-14 13:29：小顾用一个 ffmpeg 同时解码 33 段 HEVC 1728×3072 60fps 原片，32G 机器内存打满；网关 unit 没有 MemoryHigh/MemoryMax、swap 只有 1.9G、没开 oomd，系统 thrash 到 SSH 进不去。Tianyi 要求照 V 的做法把防护做进安装包。这一版同时带上 `allowBots` 和去掉 `V_ACCESS=owner`（同一天 A2A 排查的两个提交）。

- tag `distro-2026.12.14-memory-guard.1`，dev 合并提交 `ed21629c`，PR #805。
- 从 tag 构建两次：tarSha256 `1fa4c7daaeac03be2d569381a7f76cee3270654a2f561b5d4709e32b193b26ac` 两次一致（第二次 `tarSha256 OK`）。tgzSha256 `c249d7588d1f1f28e468baefde4187f2b81012d9fb04dcb1824758d626925a56`；别的机器构建出的 tgz 可能不同，以各自构建为准。
- 测试机：腾讯云首尔，4 核 7.4G，从客户当前版本 `2026.12.08-agent-root.2` 升级；先造出小顾的状态（`systemctl set-property` 写 5G High/6G Max，再在 `v-distro:end resources` 后手写「## 重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）」），跑正式包 `update.sh --probe`。

| 项目 | 结果 |
| --- | --- |
| `update.sh --probe` | 退出码 0，最后一行 `Updated 2026.12.08-agent-root.2 -> 2026.12.14-memory-guard.1`；两行 `fingerprint-compare` 都是 `ok:true`（2439 个文件；第二行 `running:true`，`changedWhileRunning:1` 是测试后台写入的 `state/fp-test-writer.log`） |
| 内存上限 | `MemoryHigh=infinity`、`MemoryMax=5994708992`、`MemorySwapMax=0`、`OOMPolicy=continue`；cgroup `memory.max` 相同；`system.control` 两个临时文件已备份到 `/var/lib/v-distro/system.control-backup/` 后删除 |
| 重任务规则 | AGENTS.md 里「## 重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）」只有 1 个（系统段内）；标记段外两个手写标题 0 个；`720p`、`artifacts-out`、`makaron-cli analyze`、`重任务不压垮这台机器` 都是 0 个；TOOLS.md 里本机渲染命令 0 个 |
| A2A / 访问模式 | `channels.feishu.allowBots=true`；`dmPolicy=open`、`groupPolicy=open`、`groupSenderAllowFrom` 为空。另临时写 `V_ACCESS=owner` 后 reconfigure，退出码 0，结果仍是 open；删掉再 reconfigure 结果相同 |
| 关键配置 | `V_GEMINI_BASE_URL` 1 行；`v-ctl memory-check` 为 `ok:true`；技能数 47→47；health ok |
| OOM 演练 | 同一单元代码的候选 rc9：`stress-ng --vm 1 --vm-bytes 6G` 放进网关 cgroup，内核 `CONSTRAINT_MEMCG` 杀掉 `stress-ng-vm`；网关 MainPID `2465473` 前后不变、`NRestarts=0`、health ok；SSH 20 次 0 失败，最长 1.156 秒 |
| 回滚 | `rolled back to 2026.12.08-agent-root.2`；旧版 unit 无内存上限；`allowBots` 未设置（config get 退出码 1，JSON `null`）；技能 47；health ok |

测试机最后停在 `2026.12.08-agent-root.2`，测试数据已删、锁已释放；客户机未动。客户机上不做 OOM 演练。

## 验收记录（2026-11-27，release `db91-lifecycle-proof-20261127`）

测试机：腾讯云 Ubuntu 24.04.4 x86_64、4 核 7 GB（非全新系统，旧数据未动；Node 用安装器自己下载的）。
模型：`V_MODEL_PRESET=vercel`（Vercel AI Gateway 上的 DeepSeek V4.1 Flash）；飞书用假的应用 id/secret 只验证插件加载。

| 步骤 | 结果 |
| --- | --- |
| 构建 | 4.9 MB、514 个文件；同一提交构建两次 tgz sha256 相同 |
| 从零安装 `install.sh --probe` | 116 s 完成：apt → Node → 校验包 → npm ci → 覆盖层 → systemd → 首次启动装官方插件并自动重启 → 健康 55 s → 飞书盖上 V 的 11 个文件后重启 → 首个记忆索引 → **真实模型调 exec、看到工具输出、最终回复**（Worker 运行时，6.2 s） |
| 飞书插件 | 从 OpenClaw 自己装的官方副本加载（可信），盖上 V 字节后通道启动 WebSocket；没有 trusted-plugins 报错。真实收发要客户的应用 |
| `update.sh --probe`（r6 → r7） | 快照 → 换版本 → 健康 12 s → r6 的会话历史还在 → 工作区与 memory 文件逐个 sha256 不变 → 新一轮真实回合通过 |
| `rollback.sh`（r7 → r6，同 schema 只换代码） | 健康 → r6、r7 两轮会话都在 → 工作区不变 |
| 升级失败自动回退（`V_DISTRO_TEST_FAIL=health`） | 回到 r6 + 恢复快照 → 健康 → 历史在 → `previous` 恢复成升级前的目标 → 两个服务 active |

没覆盖到的：`V_MODEL_PRESET=deepseek` 下的 /vds（Codex harness，需要 DeepSeek key，codex 官方插件的覆盖路径因此没在真机上走过）；
真实飞书收发；国内网络下的 `--registry`/`--node-mirror`；可选组件（desktop、vbrowser、voice）。V Browser 的验收见下方 2026-11-30 一节。

### 测试机说明与「没有借用旧环境」的证明（2026-11-27 18:08 CST，版本 `2026.11.27-db91-lifecycle-proof.1`，提交 f5818332）

测试机是**非全新系统**：腾讯云首尔轻量服务器「V from Versa」，Ubuntu 24.04.4 x86_64，4 核 8G。
机器上原有的 OpenClaw 服务都已停用，没有删除，恢复步骤见机器上的 `/root/pre-distro-state/RESTORE.md`。
安装器没有碰这些旧数据：`/root/.openclaw`、`/root/makaron-openclaw`、`/opt/vlab`、root 的 nvm（node v22.22.1）、
`/home/ubuntu/.cache/ms-playwright`。

- 发行包装的是**系统级** `/etc/systemd/system/openclaw-gateway.service`（User=openclaw）。root 下另有一个同名的**用户级**
  unit（`/root/.config/systemd/user/openclaw-gateway.service`），处于 disabled 状态，与这个包无关；排查时看
  `systemctl`，不要看 `systemctl --user`。
- Gateway 进程 `/proc/<pid>/exe` 是 `/opt/v/node/v22.23.1/bin/node`（v22.23.1，安装器按 sha256 校验后下载的）；
  openclaw 用户的全部 5 个 node 进程都是这一份。
- 进程环境里的 PATH 是 `/opt/v/bin:/opt/v/node/current/bin:/home/openclaw/.local/bin:/home/openclaw/.npm-global/bin:/usr/local/bin:/usr/bin:/bin`，
  不含 `.nvm`；`/usr/local/bin` 里也没有 node、npm 或 chromium；openclaw 用户读不了 `/root`；Gateway 没有打开任何 `/root` 下的文件。
- 没有用机器上的 chromium 或 playwright：进程环境里没有相关变量，也没有起 chromium 进程。浏览器能力不在这次验收里。
- 旧服务（openclaw-vlab-gateway、openclaw-dashboard、openclaw-memory-auto-index、nginx）仍是 inactive / disabled。

### 补 `@openclaw/ai` 覆盖层后重装（2026-11-27 19:05 CST，版本 `2026.11.27-db91-lifecycle-proof.2`，提交 d319ecac）

先卸载再从零重装：94 s，真实模型 → exec → 最终回复通过（9.2 s）。
测试机上 `core/node_modules/@openclaw/ai/dist` 的 4 个文件与 V 的 sha256 一致（c7957572 / 915ac13d / a66edfc5 / 7d7ae7a8）；
整个 `core/node_modules` 的 24,861 个文件与 V **0 个不同**。Gateway 仍用 `/opt/v/node/v22.23.1`，进程环境里没有 nvm。
这个安装保留在测试机上，给飞书上手验收用。

### 只打包 `workspace/payload` 后重装（2026-11-27 20:21 CST，版本 `2026.11.27-db91-lifecycle-proof.3`，提交 ed8f1093）

工作区取自 B 线 `origin/claude/distro-workspace-cd7827` @ 59bf9d55（`vCoreCommit` 09f4aa59）。包 678 个文件，`tarSha256` 201606d7…；
包里没有 B 的 `tests/`、`build.mjs`、`sync.mjs`，密钥扫描通过。先卸载再从零安装：74 s，探针（真实模型 → exec → 最终回复）通过。
种下的工作区 16 项，渲染了 12 个文件，剩下的 `@@X@@` 为 0，首个提交 `seed: v-distro …proof.3`。
用包里的生成器出 sandbox 配置：`gateway.reload = {mode:"off"}`，`tools.deny` 含 `message`。
Gateway 仍是 `/opt/v/node/v22.23.1`、进程环境无 nvm；4 个 `@openclaw/ai` 文件与 V 的哈希一致；两个服务 active，保留给飞书验收。

### 正式版 `distro-2026.12.08-agent-root.2`（2026-12-08 02:31–02:35 CST，dev 36ac8482，#770）

车脉 12-08 01:08：小顾从 browser-attach.2 升级到 agent-root.1，健康和探针都过了，最后的数据比对报 11 个工作区文件变了（会议自动跟进的 `state/`、`work/key-auth/state.json`），整次升级回滚。原因：比对在网关启动之后，Agent 的后台任务一起来就写工作区。这一版把完整比对挪到启动前，启动后只查数据库；`v-self-restart` 用 `python3 -B`，不在 `runtime/ops/` 留 `__pycache__`（测试机上重装同一版本时 `install-release` 复核报 `files not in the package manifest`）。

复现与验证（首尔测试机，后台进程只在网关运行时每秒写 `workspace/state/fp-test-writer.log`）：用 agent-root.1 升级，`fingerprint-compare ok:false`、`lost: workspace file changed: state/fp-test-writer.log`，自动回到 .2，与小顾一致；候选 rc2 升级通过，回滚（rc1）通过。正式版：tarSha256 `1f71222353d4b06467da8699cace5bc711ac450ea56a7fcd5792ea324ac8254d`、tgzSha256 `8d52378c53af4325aec80a0f88cbbbc4b36ccf480ee34b6303ca1ba007f28e75`（Mac 上 `release-build.sh --tag` 两次构建一致；其他机器 tgz 可能不同，以各自构建为准）。从 .2 `update.sh --probe` 升级，通过：启动前比对 `ok:true`，启动后 `running:true`、`changedWhileRunning:1`、`ok:true`；`sudo -n true` 退出码 0，`NoNewPrivileges=no`，`v-self-restart --check` 通过；`v-self-restart --force` finished、就绪，`runtime/ops` 无 `__pycache__`。测试机停在这个正式版。

### 正式版 `distro-2026.12.07-agent-root.1`（2026-12-07 14:15–14:21 CST，dev 43ba44a6，#758）

tarSha256 `ffaf8b5a2c27939a27fbcaf2f86a0308dce05ee01a6136d47c447cef82426a00`、tgzSha256 `a1452b835090a6b4019eff1ee16ac0bc1ac6b35f2f313a74fcf9177db603c25c`（`release-build.sh --tag` 两次构建一致）。首尔测试机按小顾的路径从 browser-attach.2 `update.sh --probe` 升级，通过：`NoNewPrivileges=no`，服务用户 `sudo -n true` 退出码 0，`v-self-restart --check` 通过，包装脚本里 `STATE_DB` 是不存在的路径。私聊让 V Clone 重启自己（不带 `--while-stopped`）：空闲 1 秒 → 停 → Codex 清理 `no state db` → 15 秒就绪 → Worker 1/1，结果直发私聊，会话被唤醒。测试机停在这个正式版。

### Agent 有 root、`v-self-restart`（2026-12-07 13:59–14:12 CST，候选 `2026.12.07-agent-root.rc1`，源码 b6722b23）

车脉：小顾自己换不了 key。单元的 `NoNewPrivileges=true` 让 sudo 无法提权，服务用户也没有 sudo。首尔测试机先在 browser-attach.2 上复现：`sudo -u openclaw sudo -n true` 要密码，`NoNewPrivileges=yes`。然后 `update.sh --probe` 到候选，通过；`units` 写了 `/etc/sudoers.d/v-agent-root`（0440）和 `/usr/local/sbin/v-self-restart`（0755），单元 `NoNewPrivileges=no`、`SupplementaryGroups=adm systemd-journal`，`v-self-restart --check` 通过。在飞书私聊 V Clone（`/vds`）里实测：

- 用 sudo 列出 `secrets.env` 的 9 个 key 名，没有输出值；`sudo -n true` 退出码 0。
- 在它自己的 exec 里跑 `sudo v-ctl reconfigure`，退出码 3，输出给出 `sudo v-self-restart … --while-stopped "v-ctl reconfigure"`。
- 照提示让它重启自己（`--while-stopped "v-ctl reconfigure"`）：等空闲 2 秒 → 停 → reconfigure 85 秒退出码 0 → 配置校验通过 → 就绪 → Worker 1/1。结果直发私聊，会话被唤醒后它自己跑 `v-ctl probe`，`passed:true`。
- 发现：Codex 清理一步把空的 `V_SELF_RESTART_STATE_DB` 当成空参数，记录里留了一行参数错误（不影响结果，单元的 ExecStartPre 会清）。已改成一个不存在的路径，测试机上 `--clear-codex-orphans` 返回 `skipped: no state db`。
- `rollback.sh` 回到 browser-attach.2：单元恢复 `NoNewPrivileges=yes`，sudo 被拒（no new privileges）。留下的 sudoers 文件不起作用，下次升级会用到。回滚后的第一个 probe 回合报 `exec host=sandbox requires a sandbox runtime`，30 秒后重跑通过。这和本次改动无关。测试机停在 browser-attach.2。
- 跨盘装技能（`EXDEV`）只有单元测试，测试机 `/home` 和 `/tmp` 在同一块盘上，没法复现。没在这里验证：员工在群里让它用 sudo 时会不会拒绝（规则写在 TOOLS.md）。

### 修复包 `2026.12.03-browser-attach.2`（2026-12-03 22:35–22:45 CST，候选源码 c5f835b0）

车脉（小顾）从 browser-attach.1 升到 12-03 版时暴露三处，都是包的问题：V Browser 的 CDP 门面在 `ProtectSystem=strict` 下要建 `/var/lib/nginx/fastcgi`，预装但从没启动过的 nginx 没有这些目录，起不来；Agent 自己的 `CLOUDFLARE_API_TOKEN` 在 secrets.env 时用量看板安装器直接拒绝；Gemini 中转只能手打补丁。首尔测试机照小顾的状态复现：把 `/var/lib/nginx` 换成空目录、`V_BROWSER=1`，在 browser-attach.1 上 reconfigure 得到同样的 `mkdir() "/var/lib/nginx/fastcgi" failed (30: Read-only file system)`；再加 `V_UNREACHABLE=google`、`V_GEMINI_BASE_URL=<Google 官方 v1beta 地址当中转>`、`V_USAGE=1`、secrets.env 里一个假的 `CLOUDFLARE_API_TOKEN`，`update.sh --probe` 到候选：通过（probe ok）；三个 V Browser 服务 active，五个 temp 目录都在 `/run/v-browser-cdp-proxy`；`memory.search.remote.baseUrl` 是中转地址，`memory-check` ok，能力清单向量检索开着；用量看板记一行「secrets.env 有 Agent 自己的令牌，看板只用 usage-cloudflare.env」后本地采集装上，定时器 active。随后 `rollback.sh` 回到 browser-attach.1，`install.env`、`secrets.env`、`/var/lib/nginx` 还原。

### 正式版 `distro-2026.12.03-browser-attach.1`（2026-12-03 02:42–02:52 CST，dev 53ef579a，四项合一）

tarSha256 `9da052864d78d42ea1d140bc959522f4a9733ee3cc3cb73f5708f44c423b1917`（本机 `release-build.sh --tag` 与 `build.mjs` 两次构建一致）。首尔测试机按已交付客户的路径：从 `2026.11.29-browser-attach.1` `update.sh --probe`，通过，989 个文件指纹不变。临时 quick tunnel + 本机路径分流（`/v-browser`、`/v-node`）当客户的公网入口，`V_BROWSER=1`、`V_AGENT_NAME=小顾测试`，测完还原 `install.env`、拆掉隧道、撤掉测试节点。飞书私聊 V Clone（Tianyi 的账号经 lark-cli 发消息）：

- `/vds` 正常；`/vcodex`、`/vcc` 切换成功（真实账号回合见上面 12-03 的记录，要老板登录）；`/vds` 切回。
- V Browser：插件直发卡片，卡片里是「小顾测试」；独立 Chromium 装安装页的 0.3.2，确认窗「连接到 小顾测试？」「配对给：Tianyi（蔡天懿）」，连上显示服务器 0.5.4；打开 https://example.org → `Example Domain`，新标签，已释放。
- 节点：Mac 测试节点（一次性链接接入）上跑 `hostname` → `MacBook-Pro.local`，服务器 `VM-0-6-ubuntu`；不再出现「First heartbeat alert」。
- 发现：回滚到 browser-attach.1（没有 `trustedProxies`）时，经隧道的节点被 Gateway 拒绝（`proxy_attribution_required`）并停止重连；回到新版后要在节点那边重启一次（`openclaw node restart`，或前台跑的重新 `node run`）。已写进 RUNBOOK N.6。
- 没在这里验证：客户正式 Cloudflare 隧道的路径路由、Mac 的 OpenClaw.app、Windows 节点、真实 ChatGPT/Claude 账号。

### /vcodex、/vcc 对齐 V（2026-12-03 01:12–01:40 CST，候选 `2026.12.03-vcodex-vcc.1`，源码 `claude/distro-vcodex-vcc-20261202`）

首尔测试机（拿锁，测完释放），从 `2026.11.29-browser-attach.1`（`V_DESKTOP=1`）`update.sh --probe`：

- 升级通过：默认 `/vds` 真实回合通过，987 个文件指纹不变，工作区系统文件按三方比较更新。
- Claude Code 2.1.280 装在 `/opt/v/tools/claude-code-2.1.280`（441 MB，含 glibc 和 musl 两个原生包），`/opt/v/bin/claude` 指向它；Gateway 的 PATH 先找到它，机器上没有别的 claude。
- 模型：`/deepseek`、`/vds`（默认）、`/vcodex`、`/vcc`；没有 `/ds-pro`。服务用户的 `~/.claude/settings.json` 只有 `CLAUDE_CODE_AUTO_COMPACT_WINDOW=900000`（0600）。
- 与生产 V 的配置逐项比对（键排序后）：`/vcodex`、`/vcc`、`/vds` 的模型条目，`gpt-6.2-sol` 模型行，`openai`/`anthropic` 插件条目，Codex 插件配置（含 `serviceTier: priority`，不比命令路径），Claude Code 设置文件，全部相同。唯一差别：包把 `openai/gpt-6.2-sol` 写进了 `modelPolicy.allow`（包的 allow 由模型表生成；V 上没写也能用）。
- 没登录时：`/vcc` 真起了 Claude Code，停在 `Not logged in · Please run /login`；`/vcodex` 走到 Codex，停在 `No route-compatible authentication source is configured for openai.`。都只差账号。
- `/vcc` 真实回合（临时把服务用户的 Claude Code 指向 DeepSeek 的 Anthropic 兼容接口，测完还原并确认 `loggedIn: false`）：Claude Code 用自己的 Bash 工具执行命令、核对输出、回复标记；再经 MCP 回环调用 OpenClaw 的 `session_status`，返回当前会话 key 和 `anthropic/claude-opus-5-5`。
- 没验证：用真实 ChatGPT 账号的 `/vcodex` 回合和用真实 Claude 账号的 `/vcc` 回合（要老板本人登录，RUNBOOK「/vcodex 和 /vcc」C.2–C.5；VLab 的候选同样不跑 /vcodex）；飞书里的 `/vcodex`、`/vcc` 切换。

### V Browser（2026-11-30，候选 `2026.11.30-v-browser.2`）

首尔测试机，在 `2026.11.29-browser-attach.1` 上加 `V_BROWSER=1`（无公网地址，本机验收）：

- `update.sh`：装 V Browser（第二份 openclaw、Broker、插件）→ 停机快照 → 切换 → 三个服务起来 → 历史会话可读、工作区与库 771 个文件指纹不变。插件的 typebox、Broker 的 ws 依赖树与 V 的哈希相同。
- 第一次候选（`.1`）在「等中继端口」一步失败（中继是第一个设备连上时才起），**自动回退**到旧版本和快照，并撤掉了 V Browser 的单元；修好后 `.2` 通过。
- 真实链路（飞书私聊，Codex harness `/vds`）：V 发配对码 → 测试机桌面 Chrome 的扩展配对 → `v_browser_devices` → acquire（`vbrowser-01`）→ 打开 https://example.com → 回复标题 `Example Domain` → release；Broker 审计 `lease_acquired` 1 / `lease_released` 1。
- 没有公网地址时问「能不能操作我电脑上的 Chrome」，V 答「不能」。
- `rollback.sh` 回到 browser-attach.1：健康、探针、指纹通过，V Browser 单元撤掉；再 `update.sh --probe` 回到候选。

没验证：真实公网（Cloudflare 路由 + wss）与主人 Mac 上的 Chrome；Worker、vcodex、vcc 三种 harness（只测了 vds；vcodex/vcc 见上面 12-03 的记录）；从零 `install.sh`（测的是升级路径）；机器上没有 nginx 时的安装（测试机已有 nginx）。

### V Browser 0.3.0 / Broker 0.5.0（2026-12-01，候选 `2026.12.01-v-browser.1`，v-browser PR #13 头 a84ece59）

首尔测试机按 RUNBOOK「V Browser」走已交付客户机的路径（无公网地址，本机验收，**公网未验证**）：

- B.1 从 `2026.11.29-browser-attach.1` `update.sh --probe` 升级（V Browser 不开）：通过，948 个文件指纹不变，V Browser 没装、没有单元。
- B.3 写 `V_BROWSER=1` 后 `v-ctl reconfigure`：装 V Browser、生成 6 份本机密钥（0600）、三个服务起来；Broker `/health` 报 `brokerVersion 0.5.0`、协议 v1；安装页只提供 0.3.0（29,344 字节）。
- B.5 0.3.0 扩展走真实 popup：粘贴 → 「确认服务器」页显示 `127.0.0.1:23890`、「本机连接」、无未加密警告 → 确认 → 已连接，显示 `Protocol v1 · server 0.5.0`。配对码由 Agent 在飞书私聊发出（它还提醒核对服务器）。
- B.6 飞书私聊：打开 https://example.com → 标题 `Example Domain`、`vbrowser-01`、已 release；Broker 审计 `lease_acquired 1 / lease_released 1`，设备协议 `version 1, legacy false, extensionVersion 0.3.0`。
- B.7 `rollback.sh` 回到 browser-attach.1：指纹不变，三个单元撤掉。

### 同步 v-browser #13 头 e0138247（2026-12-01 11:06–11:16 CST，候选 `2026.12.01-v-browser.2`）

首尔测试机（拿锁，测完释放），本机验收，**公网未验证**：

- 从 `2026.11.29-browser-attach.1` `update.sh --probe`（V Browser 不开）：通过，948 个文件指纹不变。
- 加 `V_BROWSER=1`、`V_ORG_NAME=首尔测试机` 后 `reconfigure`：插件 0.5.0 进主配置（Worker 由它派生），Broker 0.5.0，`broker.env` 里 `V_BROWSER_PAIR_PAGE_URL=` 为空（Agent 给的是粘贴用的配对码），`/v-browser/v1/identity` 返回 Agent 名 `V`、组织名 `首尔测试机`。
- 0.3.0 商店包（`externally_connectable` 只有产品站）在桌面 Chrome 走真实 popup：确认页「Connect to V?」+「V · 首尔测试机」；连接后显示 `V`、`首尔测试机`、`127.0.0.1:23890`、`Protocol v1 · server 0.5.0`。
- 配对给谁：设备归发配对码时私聊的那个人（Broker 里 owner = 该飞书发送人）；但飞书（Codex harness）没有注入 `requesterSenderName`，设备的 `ownerLabel` 为空，确认页和已连接页都没有「为谁配对」这一行。
- 飞书私聊：打开 https://example.com → `Example Domain`、`vbrowser-01`、已 release；审计 `lease_acquired 1 / lease_released 1`。
- 头像：本机（http）时 Broker 不接受绝对 http 头像地址，确认页没显示头像；改成 Broker 自己的相对路径 `/v-browser/assets/v-avatar.jpg` 后（在测试机手动验证 identity 返回它、图片 200），任何源都显示。代码已改，未随这个候选包复测。
- `rollback.sh` 回到 browser-attach.1：指纹不变，三个单元撤掉；测试状态、`vbrowser` 用户、候选版本目录全部删除，五个服务 active，health、probe 通过。

### 同步 v-browser #13 头 6f985d84、带公钥的 0.3.0、一键配对默认开（2026-12-01 13:30–13:45 CST，候选 `2026.12.01-v-browser.3`，源码 0a07044b）

首尔测试机（拿锁 `vbrowser-713`，测完释放），本机验收，**公网未验证**：

- 从 `2026.11.29-browser-attach.1` `update.sh --probe`（V Browser 不开）：通过，948 个文件指纹不变。
- 加 `V_BROWSER=1`、`V_ORG_NAME=首尔测试机` 后 `reconfigure`：Broker、插件来自 6f985d84；`broker.env` 和插件配置里 `V_BROWSER_PAIR_PAGE_URL` / `pairPageUrl` 都是 `https://vbrowser.tianyi.live/pair`；安装页 `/v-browser/download` 给的是 0.3.0 自分发包（36,087 字节，sha256 与 manifest 一致）。
- 桌面 Chrome 158「加载已解压的扩展程序」加载下载的包：V Browser 0.3.0，扩展 ID `ijmfpacelkpbhohdkfkjoicnaeigicpi`（与商店版相同）。
- 飞书私聊 V Clone 要配对链接：Agent 发的是 `https://vbrowser.tianyi.live/pair#pair=…` 一键链接。在测试机 Chrome 打开后，产品站配对页把配对码交给扩展，**确认窗口自动弹出**：头像、「Connect to V?」、「V · 首尔测试机」、「Paired for: Tianyi（蔡天懿）」；配对页地址栏里的配对码已清掉。点 Connect：已连接，显示 `Answers Tianyi（蔡天懿）'s requests only`、`127.0.0.1:23890`、`Protocol v1 · server 0.5.0`。
- 飞书私聊：打开 https://example.com → `Example Domain`，在新标签页打开、已 release；Broker 审计 `pairing_issued 1 / device_connected 1 / lease_acquired 1 / lease_renewed 2 / lease_released 1`，设备 `vbrowser-01`、`consentScope browser`、协议 1、非旧版扩展。
- `rollback.sh` 回到 browser-attach.1；删除候选版本目录、`previous`、`vbrowser` 用户、`/var/lib/v-browser`、测试 Chrome 配置；`/etc/v` 与测试前逐字节一致（sha256 与权限）；五个服务 active，`v-ctl health`、`v-ctl probe` 通过。


### 老板的其他电脑（OpenClaw 节点，与 V 对齐）（2026-12-03 01:38–01:55 CST，候选 `2026.12.03-nodes.3`，源码 f86971ac）

首尔测试机（拿锁，测完释放），从主会话的 `2026.12.03-vcodex-vcc.1` 升级：

- `update.sh --probe`：通过（快照 → 切换 → 健康 → 真实回合）。生成的配置：`tools.exec.host: auto`，`plugins.allow` 含 `device-pair`、`cua-computer`、`file-transfer`，`tools.alsoAllow: [computer]`，`gateway.trustedProxies: ["127.0.0.1/32"]`，`bind` 仍是 loopback，`gateway.nodes` 不设（同 V）。
- 公网入口：测试机没有客户的 Cloudflare 隧道，用测试机上 cloudflared 2026.7.2（包里钉的版本）的临时 quick tunnel 指向 Gateway，临时写 `V_PUBLIC_ORIGIN=https://<随机>.trycloudflare.com` 后 `reconfigure`：`device-pair.publicUrl` = `wss://<随机>/v-node`；`v-ctl openclaw devices join-code` 打出 `https://<随机>/v-node/j/<码>`。quick tunnel 不按路径过滤，**正式隧道的 `^/v-node(?:/j/…)?$` 路由规则只有单测，没在 Cloudflare 上验证**。
- 节点 1：本机 Mac，独立的 `OPENCLAW_STATE_DIR`/`HOME`、Node 24.23、`openclaw@2026.9.1`，前台 `connect --target-file`（没装成服务，没碰本机的 OpenClaw.app 和连生产 V 的节点）。连上 `wss://<随机>:443/v-node`；Gateway 记录的 `remoteIp` 是 Mac 的公网地址（隧道连接被认作远程，不是本机）。**用一次性链接接入时，设备和命令面都被自动批准**（`approvedVia: bootstrap`，日志 `security audit: node capability surface bootstrap auto-approve`），不用手动 approve；手册据此把「批准」改为「核对」，并强调链接只给老板本人。
- 真实回合（`v-ctl openclaw agent`，`/vds` Codex harness）：`exec host=node node=Nodes-Test-Mac` 跑 `hostname` → `MacBook-Pro.local`（Gateway 机器是 `VM-0-6-ubuntu`）。
- 节点 2：测试机桌面 :99 上另起一个 Linux 节点（openclaw 用户、独立状态，`plugins enable cua-computer`、`nodeHost.browserProxy.enabled=false`），同样经隧道用新链接接入：`computer.act`、`screen.snapshot` 有，`browser.proxy` 没有。真实回合 `computer` `node=Nodes-Test-Linux` `screenshot`：1200x750，Agent 描述的窗口与桌面内容正确。
- 发现：Mac 节点不关 `browserProxy` 时，Agent 不指定目标的 `browser` 调用被转到 Mac 上开了 Chrome（Gateway 没设 `gateway.nodes.browser.mode`，和 V 一样）。手册里老板电脑的命令第一行改成 `config set nodeHost.browserProxy.enabled false`；关掉后 Mac 节点重连（用保存的状态，没用新链接）不再上报 `browser.proxy`。
- 发现：`file_fetch` 被挡：`node command not allowed: "file.fetch" is not in the allowlist for platform "linux"`（V 的 `gateway.nodes.commands.allow` 也只有 `codex.exec-server.stdio.v1`）。对齐 V 不开；手册和 TOOLS.md 写明不能传文件、截图不能作为图片发出。
- 撤销：`nodes remove --node Nodes-Test-Linux` 连设备记录一起删，节点立刻断开（`device token mismatch`）；`devices remove <deviceId>` 对 Mac 节点同样有效。
- 收尾：停掉两个测试节点和 quick tunnel，`install.env` 换回原文件；`rollback.sh` 回到 `2026.12.03-vcodex-vcc.1`；`/etc/v` 与测试前逐字节一致（7 个文件 sha256）；`previous` 指回 `2026.11.29-browser-attach.1`，删除候选版本目录和它的快照；五个服务 active，`v-ctl health`、`v-ctl probe` 通过；节点只剩 `V host desktop`。

复测（2026-12-03 01:54–02:00 CST，rebase 到 #740 的 e7dd5594 后的候选 `2026.12.03-nodes.4`）：从 `2026.12.03-vcodex-vcc.1` `update.sh --probe` 通过，配置同上；临时隧道 + Linux 节点（关 browserProxy、开 cua-computer）用新链接接入，`commands` 有 `system.run`、`computer.act`、`screen.snapshot`，没有 `browser.proxy`；真实回合 `exec host=node` 的 `echo $HOME` 输出节点进程的 `/tmp/nodes-e2e-linux`（不是 Gateway 的 `/home/openclaw`），`computer` 截屏 1200x750、描述正确；回滚后 `/etc/v` 逐字节一致，health、probe 通过，锁已释放。

没验证：正式 Cloudflare 隧道的路径路由（A1 手加、A2 `cloudflare-tunnel`）和 nginx 方案；Mac 的 OpenClaw.app（看屏幕）；Windows；`--service` 装成服务（测的是前台）；飞书里老板本人说话的回合（测的是 CLI 回合）；同事让 Agent 动老板电脑时被拒（只有 TOOLS.md 规则，和 V 一样没有系统拦截）；Tailscale（本机到测试机的 tailnet IPv4 不通，没测）。
