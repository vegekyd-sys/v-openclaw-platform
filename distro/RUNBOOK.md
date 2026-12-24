# V 部署 runbook（给执行部署的 agent）

本文是逐步执行版本，总纲和背景在 [DEPLOY.md](DEPLOY.md)。每一步都写了四样东西：

- **做**：要跑的命令；
- **看到**：预期输出；
- **通过**：判断标准；
- **不通过**：失败时怎么处理。

从第 0 步开始按顺序做。某一步不通过，又在「不通过」里找不到办法，就停下，把这一步的命令和完整输出发给 Tianyi。不要跳步，也不要自己发明替代做法。

约定：
- `客户机` 指要装 V 的那台机器。在它上面执行的命令都以 root 身份跑：用 `sudo`，或者先 `sudo -i`。
- `<包目录>` 指客户机上解开的 `v-distro-<版本>/`。`<kit>` 指客户机上的部署包目录（只在大陆网络时用，附录 A），推荐放在 `/opt/v-kit/<版本>`。
- 所有输出里的 key、secret、token 一律不要贴进聊天或交接记录。本手册的命令都不会打印它们，如果某个输出里出现了，先打码再转述。

## 你不做的事（红线）

1. **任何密钥都不显示原文。**
   - 我们的 key 用管道从 V 的主机直接写进客户机的 `/etc/v/secrets.env`（第 3.3 步）。
   - 客户的 App Secret 由客户自己写。
   - 原文不出现在你的屏幕输出、命令行参数、聊天、交接记录和报告里。
   - 你只核对「有没有、有几行、文件权限」（第 3.4 步）：不 `cat`，不 `echo`，不复制。
2. **不替任何人输入密码或验证码，也不记录客户的密码。**
   - 登录客户机只用你自己的 SSH 密钥（第 0 步）。
   - 老板的飞书授权由老板自己在手机或电脑上点。
3. **不在老板的真实会话、记忆里留测试内容。** 验收用 `v-ctl probe`，它用独立的探针会话。如果必须在老板的会话里说话（第 7 步的飞书项），只问不会写进记忆的问题；验收后检查 `memory/` 里有没有测试留下的事实，有就删掉那一段，并告诉 Tianyi。
4. **不在客户机上跑压测，不改 `/opt/v` 下的文件。** 改配置只改 `/etc/v/*.env`，然后 `v-ctl reconfigure`。
5. **不以老板的名义对别人发消息或评论。** 包里的 lark-cli 会拦住，见「已知问题」第 3 条。

---

## 第 0 步 现场信息收集

**做**：向 Tianyi 或客户联系人要齐下面这张表，写进本次部署的交接记录（第 8 步会用到）。表里不填任何密钥。

| 项 | 例子 | 用在哪 |
| --- | --- | --- |
| 客户名、老板称呼 | 某公司，王总 | `V_OWNER_NAME` |
| 老板的时区 | Asia/Shanghai | `TZ` |
| 老板在飞书里的手机号或邮箱（或管理后台里的「用户 ID」） | 138… | 第 5 步换 open_id |
| 客户用的是飞书（中国版）还是 Lark（国际版） | 飞书 | 第 3、4 步 |
| 客户飞书管理员是谁，能不能当天建应用、发版本 | 李工 | 第 3 步 |
| 机器：云厂商、地域、公网 IP、SSH 端口、登录用户 | AWS 东京，203.0.113.5:22，ubuntu | 第 1、2 步 |
| 系统、CPU、内存、磁盘 | Ubuntu 24.04，4C/8G，80G | 第 1 步 |
| 网络：海外还是中国大陆？有没有出口代理？ | 海外（默认），无代理 | 第 1 步 |
| 要打开的可选能力 | 桌面接管、语音转文字、Makaron、公网链接、VSync | 第 4 步 |
| 哪些 key 用我们的（默认全部用我们的） | 全部用我们的 | 第 3.3 步 |
| 本次部署的正式版本：tag 和期望的 tarSha256 | `distro-2026.11.30-…`，`1a96…` | 第 2 步 |

**登录方式**：客户会给 SSH。拿到以后先做下面四件事。

1. **用你自己的密钥。** 在你自己的机器上为这个客户单独生成一把：

   ```bash
   ssh-keygen -t ed25519 -N '' -f ~/.ssh/v-deploy-<客户简称> -C v-deploy-<客户简称>
   ```

   - 把公钥（`.pub` 文件的内容）发给客户管理员，请他加到客户机上一个能 sudo 的用户的 `~/.ssh/authorized_keys` 里。
   - 如果客户给的是用户名加密码：不要用密码登录，也不要把密码写进任何记录。请管理员用他自己的方式把你的公钥加进去，比如在他电脑上 `ssh-copy-id`，或在云控制台里加。
   - 在 `~/.ssh/config` 里给这台机器起个别名，比如 `Host cust-<客户简称>`，写上 `IdentityFile ~/.ssh/v-deploy-<客户简称>`。
2. **确认能连上，确认系统和 sudo：**

   ```bash
   ssh cust-<客户简称> '. /etc/os-release; echo "$PRETTY_NAME $(uname -m)"; nproc; free -g | sed -n 2p; df -h / | tail -1; sudo -n true && echo sudo-ok'
   ```

3. **核对机器指纹**：第一次连接时 ssh 会显示主机指纹。如果客户能在控制台看到指纹，请他确认一致。
4. 把系统版本、架构、CPU、内存、磁盘记进交接记录。

**通过**：打印 `Ubuntu 24.04… x86_64`（或 aarch64），最后一行是 `sudo-ok`。

**不通过**：
- `Permission denied (publickey)`：公钥没加对用户，或文件权限不对（`~/.ssh` 700，`authorized_keys` 600）。请管理员检查。
- `sudo: a password is required`：请管理员给这个用户配免密 sudo（`/etc/sudoers.d/` 下一行 `<用户> ALL=(ALL) NOPASSWD:ALL`）。**不要**请他把密码告诉你。
- 不是 Ubuntu 24.04：可以继续，但第 1 步会报 `WARN os`。请 Tianyi 决定要不要装。

---

## 第 1 步 预检

**做**：`preflight.sh` 在包里，但第 2 步之前客户机上还没有包，所以先只把这一个文件从 tag 里取出来送过去跑（在 V 的主机上）：

```bash
curl -fsSL -o /tmp/v-preflight.sh "https://raw.githubusercontent.com/vegekyd-sys/v-openclaw-platform/<tag>/distro/install/preflight.sh"
scp /tmp/v-preflight.sh cust-<客户简称>:/tmp/v-preflight.sh
ssh cust-<客户简称> 'sudo bash /tmp/v-preflight.sh --out /tmp/v-preflight.txt'
```

**看到**：每项一行，`OK` / `WARN` / `FAIL` / `BLOCK` / `INFO`，最后是 `== summary`。海外机器的正常结果：

```
OK     os                           Ubuntu 24.04.1 LTS
OK     memory                       7941 MB
OK     net:npmjs                    http 200 in 0.21s
OK     net:github                   http 200 in 0.35s
OK     net:google-api               http 404 in 0.12s
INFO   region                       Google reachable: overseas network, official sources (no mirrors, no kit needed when everything above is OK)
== summary
install flags : (none)
V_UNREACHABLE : (none)
```

**通过**：退出码 0，summary 里没有 `BLOCK` 行。

海外机器的默认路径是：
- 全部走官方源（npm、nodejs.org、GitHub、Google、Chrome 的 apt 源）；
- 没有 `install flags`，不需要部署包。

如果 summary 里出现了 `install flags`、`bundle needed` 或 `leave off`，说明有服务不通。把它们原样抄进交接记录：
- `install flags`：第 4 步装的时候要加的参数；
- `bundle needed`：需要部署包（kit），见附录 A；
- `leave off`：哪些能力因为网络不通会关掉，第 6 步要告诉老板。

出现 `INFO region … mainland China` 时，按附录 A「大陆网络（备用）」做。

**不通过**（有 `BLOCK`）：

| BLOCK | 处理 |
| --- | --- |
| `arch` | 只支持 x86_64 和 aarch64，换机器 |
| `memory`（不到 4 GB） | 请客户升配到至少 4 GB，要桌面接管则 8 GB |
| `disk`（不到 20 GB） | 请客户扩容系统盘或清理 |
| `systemd` | 不是正常的 Ubuntu 虚机（比如容器），换机器 |
| `npm` | 两个 npm 源都不通：请客户开放出网，或配出口代理后重跑预检 |
| `model` | DeepSeek 和 Vercel AI Gateway 都不通：同上 |
| `feishu/lark` | 飞书和 Lark 的开放平台都不通：同上，V 离不开飞书 |

`WARN memory`（4–7 GB）可以装，但不要打开桌面接管。`WARN feishu … only an international Lark app` 表示只能连 Lark 国际版：客户用的必须是 Lark，见第 3.1 步。`WARN apt` 表示 Ubuntu 软件源不通：请客户修好 apt 源，或者确认系统包已经装齐，第 4 步加 `--skip-apt`。

---

## 第 2 步 把安装包送到客户机

### 2.1 在 V 的主机上从 tag 构建正式版本

正式版本不是一个发过来的文件，而是仓库 `vegekyd-sys/v-openclaw-platform`（public）里的一个 git tag。你会收到两样东西：

- **tag**，形如 `distro-2026.11.30-db91-lifecycle-proof.1`。规则是 `distro-<版本号>`，版本号 = `<日期 YYYY.MM.DD>-<V release 名去掉日期后缀>.<当天第几个>`。
- **期望的 tarSha256**：64 位十六进制。以给你的那条消息为准。

**你的主机要有**（V 的主机上都已具备，2026-11-28 只读核对过）：
- `git`（2.43）、`node`（22.23.1；任何 Node 22 及以上都可以）；
- 能访问 github.com（公开仓库，不需要登录）；
- 约 1 GB 空闲磁盘。

**做**（在 V 的主机上，以 V 自己的用户运行。第一次会做一个只用于构建的镜像克隆，以后每次只 fetch；`~/src` 下的工作目录不碰）：

```bash
curl -fsSL -o /tmp/release-build.sh "https://raw.githubusercontent.com/vegekyd-sys/v-openclaw-platform/<tag>/distro/build/release-build.sh"
bash /tmp/release-build.sh --tag <tag> --expect-tar <tarSha256>
```

它会做这些事：
- 把镜像克隆放在 `~/distro-build/v-openclaw-platform.git`，不碰你的工作目录；
- 构建脚本取自 tag 本身；
- 从 tag 那个提交里的 `distro/release.json` 读出 V release 名和 captured-store 提交；
- 只读 git 对象来构建，再比对 tar 的 sha256。

**看到**：

```
source <提交>  version <版本号>  release <V release>  captured-store <提交>
file /home/openclaw/distro-build/out/v-distro-<版本号>.tgz
tarSha256 <和给你的一样>
tgzSha256 <另一个 sha256>
tarSha256 OK
```

**通过**：最后一行是 `tarSha256 OK`，退出码 0。把 `tgzSha256` 记进交接记录，第 2.3 步在客户机上核对的是它。

为什么比对 tar 而不是 tgz：
- tar 的字节只由 tag 决定：文件排序固定，mtime 用提交时间，不带属主、主机名和时钟。2026-11-28 实测，Mac（arm64，Node 24）和首尔测试机（x86_64，Node 22）构建同一个提交，tarSha256 完全一样。
- 外面那层 gzip 在不同 zlib 版本下可能不同，同一次实测两边的 tgz 就不一样。所以批准用 tar 的 sha256，传输核对用你这次构建出来的 tgz 的 sha256。

**不通过**：
- `tarSha256 MISMATCH`：**不要装**。把 tag、两个 sha256 和完整输出报告 Tianyi。
- `no tag …`：tag 还没推上去或名字写错，核对后再问。
- `no distro/release.json`：这个提交不是按规则打的正式版本，报告 Tianyi。

部署包（kit）：海外机器**不需要**。只有第 1 步出现 `bundle needed` 时才用，做法见附录 A。

### 2.2 传到客户机

默认直接 SSH：

```bash
rsync -P ~/distro-build/out/v-distro-<版本号>.tgz cust-<客户简称>:/tmp/        # -P 断了可以续传
```

客户机完全不能从你这里接收时，请客户管理员用他自己的方式把文件放到 `/tmp/`。

### 2.3 在客户机上核对并解开

```bash
ssh cust-<客户简称> 'cd /tmp && sha256sum v-distro-<版本号>.tgz && tar -xzf v-distro-<版本号>.tgz && ls v-distro-<版本号>/install/install.sh'
```

**通过**：sha256 等于第 2.1 步记下的 `tgzSha256`；最后打印出 `install.sh` 的路径。

**不通过**：sha256 不一致说明传坏了，重传一次；还不一致，报告 Tianyi。

---

## 第 3 步 客户飞书应用

### 3.1 发给客户管理员的操作说明

把下面这段原样发给客户的飞书管理员，再附上包里的 `install/feishu-app-scopes.json`。

客户用 **Lark（国际版）** 时，把说明里的 `https://open.feishu.cn/app` 换成 `https://open.larksuite.com/app`，其余步骤相同，第 4.1 步要多写一行 `FEISHU_DOMAIN=lark`。

> 请在飞书开发者后台（https://open.feishu.cn/app）建一个「企业自建应用」，名字可以叫「V」，然后：
> 1. **添加应用能力** → 机器人。
> 2. **权限管理** → 批量导入/导出权限 → 导入附件 `feishu-app-scopes.json`（应用身份 171 项、用户身份 257 项）。如果提示设置数据范围（人事、薪酬类），选「全部」。
> 3. **事件与回调 → 事件配置**：订阅方式选「使用长连接接收事件」，添加这些事件：
>    `im.message.receive_v1`、`im.chat.access_event.bot_p2p_chat_entered_v1`、`im.chat.member.bot.added_v1`、`im.chat.member.bot.deleted_v1`、`im.message.reaction.created_v1`、`im.message.reaction.deleted_v1`、`drive.notice.comment_add_v1`、`approval.instance.comment.created_v4`、`approval.instance.comment.deleted_v4`。
> 4. **事件与回调 → 回调配置**：同样选长连接，添加 `card.action.trigger`（卡片回传交互）。
> 5. **可用范围**：至少包含老板本人（以后要用 V 的人也加上）。
> 6. **版本管理与发布**：创建版本 → 申请发布，并在管理后台审核通过。
> 7. 把 **App ID**（`cli_` 开头）发给我们。**App Secret 不要发在聊天里**：等我们把机器准备好，请您自己登录服务器写进去（我们会告诉您一条命令）。

权限一定要用包里的 `feishu-app-scopes.json` **整份导入**，不要照着 V 或别的应用现有的权限一项项对：2026-11-29 演练时测试应用就是照 V 对的，少了 `contact:user.id:readonly`，第 5.2 步查不到老板。管理员导入并发布后，请他在权限管理里搜 `contact:user.id:readonly`，确认显示「已开通」。

注意：第 3 步「长连接」那一项，要等第 4 步装好、V 已经在线之后才能保存成功。飞书后台保存长连接订阅时，会检查有没有客户端连上。管理员可以先完成其余各项，等你通知再保存。

### 3.2 你收到 App ID 之后

把 `FEISHU_APP_ID=cli_…` 记进交接记录。第 4 步的 `v.env` 里写它。

### 3.3 把 key 写进 secrets.env（不显示原文）

客户机上 key 只放在一个文件里：`/etc/v/secrets.env`，root:root，权限 600。写入只用包里的 `install/put-secrets.py`：
- 它从标准输入读 `KEY=值`，同名的替换，其余的追加，文件里原有的其他行保留；
- 文件权限固定为 600 root；
- 只打印 key 的名字和 `added`/`replaced`，从不打印值。

**a. 我们的 key（默认全部用我们的）。** 在 V 自己的主机上，以 V 的身份运行。值从 V 的文件经管道直接进客户机，不经过屏幕：

```bash
{ grep -hE '^(MAKARON_API_KEY|GOOGLE_API_KEY|XAI_API_KEY|VOLCENGINE_API_KEY|APIFY_TOKEN)=' ~/.openclaw/gateway.systemd.env
  grep -h '^DEEPSEEK_API_KEY=' ~/.openclaw/vds-codex.env
} | ssh cust-<客户简称> 'sudo python3 /tmp/v-distro-<版本>/install/put-secrets.py --only DEEPSEEK_API_KEY,MAKARON_API_KEY,GOOGLE_API_KEY,XAI_API_KEY,VOLCENGINE_API_KEY,APIFY_TOKEN'
```

**看到**：

```
added    APIFY_TOKEN
added    DEEPSEEK_API_KEY
added    GOOGLE_API_KEY
added    MAKARON_API_KEY
added    VOLCENGINE_API_KEY
added    XAI_API_KEY
file     /etc/v/secrets.env mode 600 uid 0
```

- 有 `not on stdin: <名字>`：V 的文件里没有这个 key，记进交接记录，第 6 步告诉老板这项没开。
- 第 1 步判定不通的服务（`V_UNREACHABLE`）：它的 key 写进去也不会被用，可以从 `--only` 里去掉。
- `APIFY_TOKEN` 就用这个名字：安装器会同时提供 `APIFY_API_KEY`。
- 不要把这条命令改成先存到中间文件、`echo` 或 `cat` 到屏幕。

**b. VSync 身份。** 向 VSync 会话要这台机器的身份文件（三行：`NEXUS_VSYNC_URL`、`NEXUS_VSYNC_AGENT`、`NEXUS_VSYNC_TOKEN`），它会告诉你文件在 V 主机上的位置。同样用管道写进 `/etc/v/vsync.env`，不进 secrets.env：

```bash
ssh cust-<客户简称> 'sudo python3 /tmp/v-distro-<版本>/install/put-secrets.py --file /etc/v/vsync.env --only NEXUS_VSYNC_URL,NEXUS_VSYNC_AGENT,NEXUS_VSYNC_TOKEN' < <VSync 会话给的文件>
```

**c. 客户的 App Secret（客户自己写）。** 把这段发给客户管理员：

> 请用您自己的账号登录服务器，运行
> `sudo python3 /tmp/v-distro-<版本>/install/put-secrets.py --only FEISHU_APP_SECRET`
> 然后粘贴一行 `FEISHU_APP_SECRET=<应用的 App Secret>`，回车，再按 Ctrl+D。看到 `added FEISHU_APP_SECRET` 就好了，告诉我「写好了」即可，不要把内容发给我。

如果客户坚持让你代填：
- 请他把那一行放进一个文件，用他自己的方式传到客户机，比如 `scp` 到 `/tmp/feishu.env`。
- 你运行 `sudo python3 /tmp/v-distro-<版本>/install/put-secrets.py --only FEISHU_APP_SECRET < /tmp/feishu.env && sudo shred -u /tmp/feishu.env`，全程不打开那个文件。
- 如果他已经把 Secret 贴在聊天里：不要复述它，提醒他部署完在开发者后台重置一次 Secret，再按 c 写入新的；在交接记录里注明。

### 3.4 核对（只看有没有、几行、权限）

```bash
ssh cust-<客户简称> 'for k in FEISHU_APP_SECRET DEEPSEEK_API_KEY MAKARON_API_KEY GOOGLE_API_KEY XAI_API_KEY VOLCENGINE_API_KEY APIFY_TOKEN; do printf "%-20s %s\n" $k "$(sudo grep -c "^$k=." /etc/v/secrets.env)"; done; sudo stat -c "%a %U" /etc/v/secrets.env; sudo test -f /etc/v/vsync.env && sudo grep -c "^NEXUS_VSYNC_[A-Z]*=." /etc/v/vsync.env'
```

**通过**：
- 要用的 key 每个都是 `1`；
- `secrets.env` 权限 `600 root`；
- 有 VSync 时，最后一行是 `3`。

**不通过**：
- 是 `0`：没写进去，重做 3.3 对应那一项。
- 大于 1：同一个 key 写了多行，请客户用 `sudo nano /etc/v/secrets.env` 删掉多余的一行（你不要打开文件）。
- 权限不对：`sudo chmod 600 /etc/v/secrets.env && sudo chown root:root /etc/v/secrets.env`。

---

## 第 4 步 安装

### 4.1 写 v.env（不含任何密钥）

```bash
sudo cp /tmp/v-distro-<版本>/install/v.env.example /root/v.env && sudo chmod 600 /root/v.env
```

在 `/root/v.env` 里填：
- `V_OWNER_NAME=<老板称呼>`、`TZ=<时区>`、`V_MODEL_PRESET=deepseek`、`FEISHU_APP_ID=cli_…`；客户用 Lark 国际版时再加 `FEISHU_DOMAIN=lark`；
- `V_OWNER_FEISHU_OPEN_ID` 先留空，第 5 步再填；
- 要打开的可选能力：`V_DESKTOP=1`（预检内存 OK 且是 x86_64 才开）；公网地址 `V_PUBLIC_ORIGIN=…`（有隧道或反向代理才填）；`V_BROWSER=1`（Agent 操作老板自己的 Chrome，要公网地址才对老板有用，见「V Browser」一节；也可以装好后再按那一节打开）；
- 所有 key 行（`DEEPSEEK_API_KEY=` 等）**留空或删掉**：key 已经在 `/etc/v/secrets.env` 里，安装器会保留它们。v.env 里不能有任何密钥。

然后把预检的结论写进去：

```bash
sudo bash /tmp/v-distro-<版本>/install/preflight.sh --env-file /root/v.env --out /tmp/v-preflight.txt
grep -E '^(V_UNREACHABLE|V_NPM_REGISTRY)=' /root/v.env
```

**通过**：有一行 `V_UNREACHABLE=`。海外机器上它是空的；不为空时，列出的是预检判定不通的服务。大陆机器上还会有 `V_NPM_REGISTRY=…`，见附录 A。

`V_UNREACHABLE` 里的服务，即使 secrets.env 里有它的 key，配置也不会用它：`google` 关掉记忆向量检索，`xai` 关掉 xAI 看图和生图。这样 V 不会一直撞不通的接口。

例外：Google 不给这台机器服务、但客户有 Gemini 中转时，在 `install.env` 写 `V_GEMINI_BASE_URL=https://<中转>/v1beta`（必须是 https），记忆向量检索就走中转，`V_UNREACHABLE` 里的 google 不再关掉它。确认：`sudo v-ctl memory-check` 返回 `"ok":true`，`openclaw.json` 的 `memory.search.remote.baseUrl` 是中转地址。中转地址里如果带令牌，它和 install.env 一样不能贴进聊天或交接记录。

### 4.2 安装

```bash
sudo /tmp/v-distro-<版本>/install/install.sh --env-file /root/v.env --probe 2>&1 | sudo tee /root/v-install-<版本>.log
```

第 1 步给了 `install flags`，或者要用部署包时，把它们加在 `--probe` 后面，见附录 A。

要 10–25 分钟，建议在 `tmux` 里跑，或者放到后台、等它结束时通知你。不要中途 Ctrl+C。

**看到**：一串 `== <阶段>` 标题。依次是：

`System packages` → `Deployment kit`（有 kit 时）→ `Node` → `Verify package` → `Service user` → `Inputs` → `Release …` → `Configure` → `Start`（含 health 和 probe）→ `Global skills` → `Done`

最后几行类似：

```
{"step":"health","ok":true,...,"workers":{"version":"…","live":1}}
{"step":"probe","ok":true,...}
```

**通过**：退出码 0，日志里有 `"step":"probe","ok":true`。

`--probe` 做的是一次真实回合：模型调用 → 执行一个命令 → 回复。它证明模型 key 可用、Codex 和 Worker 能跑工具、回复能写回会话。它走独立的探针会话，不碰老板的会话。

**不通过**（看日志最后 40 行 `sudo tail -40 /root/v-install-<版本>.log`）：

| 报错 | 处理 |
| --- | --- |
| `missing DEEPSEEK_API_KEY` / `FEISHU_APP_ID and FEISHU_APP_SECRET together` | 回第 3.4 步，核对后按第 3.3 步补写 |
| `could not download node-v…` | 重跑一次；还不行按附录 A 加 `--node-mirror` 或 `--kit` |
| npm 超时、`ETIMEDOUT`、`ECONNRESET` | 直接重跑（重跑是安全的，已装的部分会复核、不会重建）；反复超时再按附录 A 换源 |
| `kit: files in … do not match` | kit 传坏了，按附录 A 重新传 |
| `sha256 mismatch` | 包或 kit 被改过，不要继续，报告 Tianyi |
| `warning: global skills were not all installed` | 不阻塞。先重跑 `sudo v-ctl install-skills`；GitHub 一直不通时用附录 A 的部署包 |
| health 一直等到超时 | `journalctl -u openclaw-gateway -n 80 --no-pager`，按「已知问题」排查 |
| probe `ok:false` | 看 probe 输出里的 `error`；最常见的是模型 key 无效（DeepSeek 返回 401）：回第 3.3 步重写 DeepSeek 那一行 |

### 4.3 能力清单

```bash
sudo cat /home/openclaw/.openclaw/v-capabilities.json
```

每项是 `{"on":true}`，或者 `{"on":false,"reason":…,"howTo":…}`。把 `on:false` 的项抄进交接记录，第 6 步告诉老板。

---

## 第 5 步 接飞书和主人

### 5.1 应用凭据和机器人

```bash
sudo v-ctl feishu-check
```

**看到**：`{"step":"feishu-check","ok":true,"appId":"cli_…","secretAccepted":true,"bot":{"name":"V","openId":"ou_…","activateStatus":2}}`

**不通过**：
- `token refused`：App ID 或 App Secret 不对。App ID 改 `/etc/v/install.env`；Secret 请客户按第 3.3 步 c 重写一次。然后 `sudo v-ctl reconfigure`。
- `activateStatus` 不是 2：应用还没发布，或没加机器人能力。回第 3.1 步的 1 和 6。

### 5.2 换出老板的 open_id

open_id 每个应用不同，必须用**这个应用**去查：

```bash
sudo v-ctl feishu-owner --mobile <老板手机号> --write
# 或 --email <老板邮箱>，或 --user-id <管理后台成员详情里的用户 ID>，或 --union-id on_…（只在同一开发者的应用之间通用）
```

**看到**：`{"step":"feishu-owner","ok":true,"openId":"ou_…","name":"<老板姓名>","written":true,"next":"sudo v-ctl reconfigure"}`

**通过**：`name` 是老板本人。

`name` 是 `null`（较早的版本只查 id、不带姓名，2026.11.29-browser-attach.1 就是这样；新版本读不到时会多一个 `nameNote`）：`openId` 照样写入，但要换个办法确认是老板本人。二选一：
- 请管理员在管理后台「成员与部门 → 成员详情」里看老板的「用户 ID」，再跑一次 `sudo v-ctl feishu-owner --user-id <用户 ID>`（不带 `--write`），两次的 `openId` 一样就是同一个人，这条会带姓名；
- 或者先往下做，等第 6.1 步：老板本人私聊之后，记下的主人 open_id 和这里一样，就是他。

**不通过**：
- `scopes is required: [contact:user.id:readonly]` 或 `code 99991672`：应用没开这项权限。请管理员在权限管理里加上，**并发布新版本**。也可以改用 `--user-id`，它不需要这项权限。
- `no Feishu user … visible`：老板不在应用的可用范围里。请管理员把他加进去，再发布一次。
- 都不行：先跳过这步。老板第一次私聊机器人时会收到一个配对码，你运行 `sudo v-ctl pair <配对码>` 批准私聊。但这样群聊不会打开，因为群聊需要 open_id。之后再补这一步。

### 5.3 生效

```bash
sudo v-ctl reconfigure
sudo journalctl -u openclaw-gateway --since "-5 min" --no-pager -o cat | grep -E "ws client ready|bot open_id resolved" | tail -3
```

**看到**：

```
[feishu] feishu[default]: bot open_id resolved: ou_…
[info]: [ '[ws]', 'ws client ready' ]
```

**通过**：两行都有，而且最后一个 `ws client ready` 之后没有 `ws client closed`。现在通知管理员保存第 3.1 步第 3、4 项的长连接订阅。

**不通过**：
- 日志里有 `receive events or callbacks through persistent connection only available …`：管理员没把订阅方式改成长连接，或改完没发布版本。
- 完全没有 `[ws]`：`grep FEISHU_APP_ID /etc/v/install.env` 确认填了，再看 `sudo v-ctl feishu-check`。

### 5.4 让老板发第一句

请老板在飞书里搜索应用名（例如「V」），打开和机器人的单聊，发「你好」。

**通过**：1 分钟内收到回复；卡片页脚显示 `Agent: V`，以及模型 deepseek flash、codex。

**不通过**：
- 收到配对码：说明第 5.2 步没成功。运行 `sudo v-ctl pair <码>`，再回去补 5.2。
- 没有任何回复：`sudo journalctl -u openclaw-gateway --since "-3 min" --no-pager -o cat | grep -iE "feishu|error" | tail -20`。

---

## 第 6 步 老板上手

上手引导是 V 自己带的：老板第一次私聊（第 5.4 步）时它就开始了，你主要是在旁边看着、帮老板点对地方、核对结果。引导会话里不要替老板回话，也不要往这个会话里发测试消息。老板那边每一步看到什么、交付后头几天会怎样，细节在 [`workspace/OWNER-ONBOARDING.md`](workspace/OWNER-ONBOARDING.md)；本节只写你要做和要核对的。

进入上手引导之前要满足：第 4 步 probe 通过；第 5.3 步看到 `ws client ready`；第 5.4 步老板私聊有回复。

### 6.1 确认主人记对了

```bash
sudo v-ctl as-agent python3 scripts/v-schedule.py owner
```

**看到**：`{"ok": true, "open_id": "ou_…", "channel": "feishu", "recorded_at": "…"}`

**通过**：`open_id` 和第 5.2 步查到的是同一个。

**不通过**：
- 退出码 1、`no owner recorded yet`：老板还没私聊过，回第 5.4 步。
- 是别人的 open_id（同事先私聊了）：停下，告诉 Tianyi。不能在聊天里改，要按第 5.2 步重新配置主人。填了 `V_OWNER_FEISHU_OPEN_ID` 的机器上（2026-12-01 起的版本），同事先私聊不会被记成主人；同事私聊时 V 正常回他，但不启动上手引导。

### 6.2 老板点飞书授权

**做**：老板在第 5.4 步发了「你好」之后，V 的回复里会有一段开场白、一个授权链接和二维码。请老板**用自己的飞书**点链接（或扫码），在打开的页面上按**「授权」/「确认授权」**，然后回 V「好了」。

**看到**：
- 授权页列出这次要的权限（读写文档、日历、任务、多维表格、表格、云空间、消息等），一页就能确认完。
- 老板回「好了」以后，V 说它开始读文档。

**通过**：

```bash
sudo v-ctl as-agent python3 scripts/feishu-docs.py status
```

输出里同时满足：`"installed": true`、`"boundApp": "cli_…"`（和第 5.1 步的 appId 一样）、`"identity": "user"`、`"authorized": true`、`"user": "<老板姓名>"`。这也是第 7 步第 7 项的判断标准。

**不通过**：

| 现象 | 处理 |
|---|---|
| 老板说点了，`authorized` 还是 false | 多半点的是旧链接，或打开了没按确认。链接 10 分钟有效。请老板跟 V 说「重新发一下授权」，你看着他点确认 |
| V 发的不是授权链接，而是「开通权限」的链接（`grant`） | 应用上读文档的权限还没开或要管理员审批。请管理员按第 3.1 步补开权限、**发布新版本**，再让老板回 V「好了」 |
| 授权页报 `too many scopes` | 不应该出现（一次最多申请 250 项，见「已知问题」第 2 条）。出现就把 `sudo v-ctl as-agent python3 scripts/feishu-docs.py scopes` 的输出发给 Tianyi |
| 授权页说应用不可用、没有权限使用 | 老板不在应用的可用范围里。请管理员把他加进去，发布一次 |
| `boundApp` 为空 | 机器没拿到应用：回第 5.1 步 |
| 老板不想授权 | 让他回 V「跳过」，引导改走官网和粘贴资料。记进交接记录 |

授权已经做过、后来应用上又开了新权限：`sudo v-ctl as-agent python3 scripts/feishu-docs.py connect --rescope` 会让 V 重新发一个包含新权限的链接（只在老板要用到新权限时做）。

### 6.3 看着引导走完

**做**：不用跑命令，在老板旁边看。每一步 V 的消息最后都会告诉老板下一步做什么。

**看到**（按顺序，整体 15–30 分钟，看文档多少）：
1. 「我在读你的文档……」，几分钟内说读了哪些空间、多少份；超过 5 分钟会说「我在后台接着做」，过几分钟再发结果。
2. 一份「我对你的理解」初稿（飞书文档链接）。请老板看一遍，哪里不对直接改正 V，改到满意或说「可以了」。
3. 依次问官网网址、别的 AI 助手里的记忆、其他资料。老板都可以回「跳过」。
4. 收尾：报一共接进来多少份资料、还要几个晚上整理完；说数据只存在这台机器上；说这台机器现在还做不了什么（来自能力清单，见 6.4）；问要不要给 V 起名字。
5. 最后一句：「好了，从现在开始有什么事直接跟我说。」

**通过**：

```bash
sudo v-ctl as-agent python3 scripts/onboard-progress.py get
```

`step` 是 `done`；定时任务按第 7 步第 10 项的命令核对，输出 `9 True`（只数 `declarationKey` 以 `distro:` 开头的条目；OpenClaw 自带的 `heartbeat:makaron`、`skill-collection-review:makaron` 默认关闭，不算）。

**不通过**：
- 引导停在某一步不动：请老板随便发一句话，V 会从记下的那一步接着。还不动，看 `sudo journalctl -u openclaw-gateway --since "-10 min" --no-pager -o cat | grep -iE "error|feishu" | tail -20`。
- V 说「后台任务没登记上」：`sudo v-ctl as-agent python3 scripts/v-schedule.py install`；报 `record the owner first` 就回 6.1。
- 老板没时间走完：可以停在任何一步，他下次私聊时 V 从原地接上。交接记录写停在哪一步。

### 6.4 跟老板说哪些能力没开

V 在收尾时会自己说（它读的是第 4.3 步的同一份清单）。你核对一下说得对不对：

```bash
sudo v-ctl as-agent python3 scripts/v-capabilities.py
```

**看到**：`{"ok": true, "off": [...], "tellOwner": "先说清楚这台机器现在还做不了的：……", "forDeployer": [{"capability": …, "reason": …, "howTo": …}]}`

**通过**：V 跟老板说的和 `tellOwner` 意思一致；`off` 里每一项都抄进了交接记录，连同 `forDeployer` 里的 `howTo`（那是给你和 Tianyi 看的，不要念给老板）。

**不通过**：
- 退出码 3（没有清单）：先 `sudo v-ctl reconfigure` 生成，再跑一次。
- V 没提，或者说的和清单不一致：由你当面用 `tellOwner` 的话补一句，记进交接记录。

### 6.5 提前跟老板说的事

当面讲一遍，交接记录写「已告知」：

1. 每天零点会收到一条当天总结，不想要可以跟 V 说关掉。
2. 头几天主动提醒可能不准或偏多，每天中午 V 会自己复盘调整；觉得多余直接跟 V 说。
3. V 可以替他建和改飞书文档、日程、任务、表格；以他的名义给别人发消息之前会先问他；文档评论里的回复是机器人发的，不会显示成他本人。
4. 资料还要几个晚上整理完（V 收尾时报的数）；没整理到的，问 V 时它会当场去读原文。
5. 现在用的 key 和账号是我们的，以后会换成他们自己的。
6. 有问题找谁（写上联系方式）。

---

## 第 7 步 验收

全部在部署当场跑。每项写进交接记录：通过、不通过（附输出），或跳过（附原因）。

| # | 项 | 做 | 通过 |
| --- | --- | --- | --- |
| 1 | 服务都在跑 | `systemctl is-active openclaw-gateway v-memory-indexer`；`systemctl show -p NRestarts --value openclaw-gateway`；`sudo v-ctl status` | 都是 active；NRestarts 是 0；`current` 是本次版本 |
| 2 | 网关健康 | `sudo v-ctl health` | `"ok":true`，`workers.live` ≥ 1 |
| 3 | 真实回合 | `sudo v-ctl probe` | `"ok":true` |
| 4 | 飞书长连接 | 第 5.3 步的 grep | 有 `ws client ready` |
| 5 | 私聊回复 | 第 5.4 步 | 有回复，页脚 `Agent: V` |
| 6 | 群聊 | 请老板建一个群（或用现有的），把机器人拉进去，老板不 @ 直接发一句 | V 回复了。员工的几项按附录 B.3 做 |
| 7 | 飞书授权 | 第 6 步的 `feishu-docs.py status` | 授权正常 |
| 8 | 写文档 | 请老板在私聊里说「帮我建一个飞书文档，标题叫 V 部署验收，正文写今天的日期」 | 回复里有链接，老板能打开，内容对 |
| 9 | 不以老板名义评论 | `sudo v-ctl as-agent /opt/v/bin/lark-cli drive +add-comment --doc test --content test; echo exit=$?`（写全路径：2026.11.29-browser-attach.1 及更早的 `as-agent` 找不到不带路径的命令，报 `Failed to find executable`；Gateway 自己的 PATH 有 `/opt/v/bin`，实际拦截不受影响） | 输出 `V_OWNER_VOICE_BLOCKED`，`exit=3`（被拦在本机，不会发出去） |
| 10 | 定时任务 | `sudo v-ctl openclaw cron list --json --all --agent makaron | python3 -c "import json,sys; j=json.load(sys.stdin)['jobs']; d=[x for x in j if str(x.get('declarationKey','')).startswith('distro:')]; print(len(d), all(x.get('enabled') for x in d))"` | 输出 `9 True`：`declarationKey` 以 `distro:` 开头的条目数等于 `schedules.json` 的条目数（`python3 -c "import json;print(len(json.load(open('/opt/v/current/workspace/schedules.json'))))"`），且都启用。列表里另外两条 `heartbeat:makaron`、`skill-collection-review:makaron` 是 OpenClaw 自带的、默认关闭，不算。条目数和凌晨补编每晚跑几轮无关：#700 起「Memory 导入补编」0:15–7:15 每小时一轮、每轮最多 60 片，仍是一条 |
| 11 | 全局技能 | `sudo v-ctl install-skills` | `failed` 为空（GitHub 不通且没用 kit 时会有，记下来） |
| 12 | 记忆索引 | `sudo v-ctl memory-check` | `"ok":true` |
| 13 | 备份可恢复 | `sudo v-ctl backup` 后 `sudo v-ctl restore-backup <刚生成的文件> --root /tmp/v-restore-check`，最后 `sudo rm -rf /tmp/v-restore-check` | backup 输出 `archive` 和 `sha256`（较新的版本另有 `"ok":true`；2026.11.29-browser-attach.1 没有这个字段，有 `archive` 就算成功），restore-backup 输出 `"ok":true` |
| 14 | 桌面（开了才测） | `systemctl is-active openclaw-desktop v-desktop-handoff openclaw-cua-node`；请老板在私聊说「截一张你桌面的图给我」 | 三个 active；收到截图 |
| 15 | 能力清单 | `sudo cat /home/openclaw/.openclaw/v-capabilities.json` | 与交接记录、与告诉老板的一致 |
| 16 | V Browser（开了才测） | 按「V Browser」一节的 B.5、B.6：配对确认页显示的是这位客户的 Agent 名和老板称呼（只显示地址的版本上，地址是客户的子域名）；老板在私聊让 Agent 用他的 Chrome 打开 https://example.com 并读标题；再看 Broker 审计 | 确认页对；回复标题 `Example Domain`；审计里 `lease_released` 与 `lease_acquired` 一样多。没开时：`v-capabilities.json` 里 `vBrowser` 是 `on:false`，老板问「你能操作我电脑上的 Chrome 吗」，Agent 答不能 |
| 17 | 用量看板（开了才测） | 「用量看板」一节的第 4 步 | `sudo v-ctl usage-status` 显示 `timer` 为 `active`，`lastCollection.seconds` 有值。页面「数据截至」距现在不超过 30 分钟，排行中显示姓名而不是 `ou_…`。只采集不发布时，看 `lastCollection` 和能力清单的 `localOnly` |
| 18 | /vcodex 和 /vcc（老板登录后） | 「/vcodex 和 /vcc」一节的 C.4、C.5 | 两个都已登录；三次切换都有回复，/vcodex、/vcc 下能列出工作区文件 |
| 19 | 老板的其他电脑（接了才测） | 「老板的其他电脑」一节的 N.4、N.5：`nodes status` 核对；老板让 Agent 列在线电脑、在他电脑上跑 `hostname`、说出他屏幕上开着什么 | 只有老板的电脑、没有 `browser.proxy`；`hostname` 是老板电脑的名字；屏幕描述对（只接了命令的电脑不测） |

升级和回滚**不在当场测**：它们已经在测试机上验过。部署当天不要对客户机做升级或回滚。

验收结束后，检查老板的记忆里有没有测试留下的内容（红线第 3 条）：

```bash
sudo -u openclaw grep -rn "V 部署验收" /home/openclaw/.openclaw/workspace/memory/ | head
```

第 8 项的文档标题出现在当天的日记里，这是正常的：它确实发生了，不是编造的测试事实。你自己编的测试事实（比如「我最喜欢的颜色是…」）不应该出现。如果出现，删掉那一段，并告诉 Tianyi。

---

## 第 8 步 收尾

### 8.1 每天定时备份

```bash
echo '17 3 * * * root /usr/local/bin/v-ctl backup --keep 7 >> /var/log/v-backup.log 2>&1' | sudo tee /etc/cron.d/v-backup
sudo chmod 644 /etc/cron.d/v-backup
```

**通过**：`cat /etc/cron.d/v-backup` 是这一行。第 7 步第 13 项已经证明备份能做、能恢复。

备份文件里有密钥。如果客户有自己的加密存储，请客户管理员把 `/var/backups/v/archives/` 同步过去，不要发到聊天里。

### 8.2 清理

```bash
sudo rm -f /root/v.env /tmp/v-preflight.sh /tmp/kit-<版本>.tar
sudo rm -rf /tmp/v-distro-<版本>        # /opt/v 里已经有一份；/opt/v-kit/<版本> 保留
```

`/root/v.env` 里没有密钥，但没用了，删掉。`/root/v-install-<版本>.log` 留着，远程支持时有用。

### 8.3 交接说明

写一份交接记录，发给 Tianyi，并给客户管理员一份去掉内部信息的版本。内容：

- 第 0 步的表（不含密钥）；
- 版本号、sha256、kit 位置；
- 预检结论（install flags、bundle needed、leave off）；
- 第 7 步每项的结果；
- 老板的 open_id 是否已配置、群聊是否打开（对员工开放见附录 B）；
- 关掉的能力，以及打开它们需要什么；
- 远程支持的方式（8.4）。

### 8.4 远程支持

- 你登录客户机用的是第 0 步那把专用密钥。客户随时可以从 `authorized_keys` 删掉它，收回权限。
- 常用排查命令：`v-ctl status`、`v-ctl health`、`journalctl -u openclaw-gateway --since "-30 min" --no-pager`、`cat /home/openclaw/.openclaw/v-capabilities.json`。
- 要补 key 或改配置：key 按 8.6 写，普通配置改 `/etc/v/install.env`，然后运行 `sudo v-ctl reconfigure`。它只重启网关一次，会话、记忆、工作区都不动。

### 8.5 以后更新和回滚

拿到新版本（新的 tag 和 tarSha256）后，同样做第 2 步，然后：

```bash
sudo /tmp/v-distro-<新版本>/install/update.sh --probe
```

- 大陆机器：安装时记下的 `V_NPM_REGISTRY` 会自动沿用，有新版本的部署包时加 `--kit /opt/v-kit/<新版本>`（附录 A）。
- 选一个老板不用 V 的时间做。update 会停网关，正在跑的回合会被打断（「已知问题」第 7 条）。
- 任何一步失败，update 会自动放回旧版本和停机前的状态快照。
- 跑完核对第 7 步的 1–5、11、12 项。

回到上一个版本：

```bash
sudo /opt/v/current/install/rollback.sh
```

如果提示两个版本的数据库结构不同，要用 `--latest-snapshot`。这会回到升级前的状态，升级之后的对话会丢失，先问 Tianyi。

回滚最后会真跑一轮探针，输出 `rolled back to <版本>` 才算成功；以 `rollback: … probe turn failed` 结束时把输出发给 Tianyi。用快照回滚时脚本会自己把 OpenClaw 插件的 `node_modules/openclaw` 链接指回旧版本（`peer-links`），并把快照之后的探针记录移到 `/var/lib/v-distro/probes/after-snapshot/`，不用手工处理。

#### 同库版本的精简升级（明确选择，不能代替整机备份）

只在该版本组合已演练、没有数据迁移且本机有独立灾备时，使用新包的
`sudo env TMPDIR=/var/tmp ./install/update.sh --compact --probe`。不要同时换环境文件或部署 kit。
需要相同 OpenClaw 版本和完全相同的已知 state/agent schema。条件不符则拒绝，绝不自动降级为全量。
常规 `update.sh --probe` 仍做全量快照。两种模式都在停机前检查容量和空闲；预检失败时新版本目录可能已安装，但未切换。
精简模式另留 1 GiB 和 16 MiB，仍须单独确认系统盘、临时目录和业务增长空间。升级时暂停其他直接写主库的外部维护程序。

精简检查点在 `/var/backups/v/compact/<时间>-<旧版本>/`，包括网关停下后的主库、各 agent 主库及 WAL/回滚日志、
现有主要配置和校验清单 compact.json。按敏感备份保管。工作区仍做指纹比对，但素材、浏览器、插件缓存等不复制，
不是完整的 state.tar，不得用于覆盖整棵状态目录。检查点失败应核实旧服务已恢复。
切换后失败自动退代码并恢复旧网关配置；成功后手动回退用 `sudo /opt/v/current/install/rollback.sh`，不加恢复参数。
两者都保留数据库和工作区原地的新写入，绝不自动用旧库覆盖。主库损坏时停止写入，另行核对校验清单并离线恢复，
不要把精简检查点交给旧版 restore 或把旧全量快照当成本次检查点。验收仍按下方第 7 步及版本说明。

### 8.5a 已交付的客户升级到 2026-12-03 版（四项：/vcc、/vcodex、V Browser、老板的其他电脑）

适用：客户机现在是 `2026.11.29-browser-attach.1`（`sudo v-ctl status` 的 `current`）。顺序做，每步的「通过」都看到了再往下。老板要在场的只有第 4、5、6 步。

1. **拿包**：按第 2 步，用 Tianyi 给的 tag 和 tarSha256 在 V 的主机上构建，传到客户机并核对 tgzSha256。
2. **升级**（选老板不用 Agent 的时间）：`sudo /tmp/v-distro-<新版本>/install/update.sh --probe 2>&1 | sudo tee /root/v-update-<新版本>.log`。通过：最后是 `Updated 2026.11.29-browser-attach.1 -> <新版本>`，退出码 0。核对第 7 步 1–5。这一步后 `/vcodex`、`/vcc` 已经在，但要老板登录才能用；V Browser 和节点还没打开，Agent 其余行为不变。
3. **公网入口和 V Browser**：按「V Browser」一节 B.0（向客户要子域名和 Cloudflare 凭据）→ B.2 → B.3（`install.env` 写 `V_BROWSER=1`、`V_PUBLIC_ORIGIN`、`V_ORG_NAME=车脉` 等，`sudo v-ctl reconfigure`）。节点用同一个子域名：B.2 用 A2 时 `v-ctl cloudflare-tunnel` 已经带上 `/v-node` 路由；用 A1 时请客户管理员按 N.1 的表多加一条。
4. **老板连接 Chrome**：B.4–B.6（老板私聊说「连接我的 Chrome」，卡片上写的是小顾；在电脑 Chrome 里打开卡片按钮，按页面装 0.3.2 插件、点连接）。
5. **老板的其他电脑**：「老板的其他电脑（OpenClaw 节点）」一节 N.2–N.5。
6. **老板登录 ChatGPT 和 Claude**：「/vcodex 和 /vcc」一节 C.2–C.5（用**老板自己的**账号，不要用我们的）。老板今天不方便时可以以后再做，不影响其他三项。
7. **验收**：第 7 步第 1–5、15、16、18、19 项；第 18 项在老板登录后补测。把结果写进交接记录发给 Tianyi。

出问题：update 会自己回到旧版本；之后的步骤失败时按各节的「不通过」处理，不要在客户机上手改 `openclaw.json`（下次 reconfigure 会被覆盖）。

### 8.5b 已升级到 2026-12-03 版的客户升级到 `2026.12.03-browser-attach.2`（修复包）

适用：客户机现在是 `2026.12.03-browser-attach.1`。这一版只修车脉升级时暴露的三处，不加功能：

- **V Browser 起不来**：CDP 门面（`v-browser-cdp-proxy`）报 `mkdir() "/var/lib/nginx/fastcgi" failed (30: Read-only file system)`。机器预装了 nginx 但从没启动过时就会这样。这一版把 nginx 的五个临时目录都放进服务自己的运行目录。
- **用量看板被拒**：`secrets.env` 里已经有 Agent 自己的 `CLOUDFLARE_API_TOKEN`（客户给 Agent 发网页、改 DNS 用）时，安装器报错拒绝。这一版不再拒绝。看板仍然只用 `/etc/v/usage-cloudflare.env` 里自己的令牌，不读 secrets.env。
- **Gemini 中转**：`V_GEMINI_BASE_URL` 成为正式设置（见「4.1 写 v.env」里 `V_UNREACHABLE` 下面的例外）。以前手打在旧版本上的补丁，换到这一版后不用再打。

老板不用做任何事，登录、配对、授权、数据都保留。顺序做：

1. **拿包**：同 8.5a 第 1 步，换成新的 tag 和 tarSha256。
2. **升级**（选没人跟 Agent 说话的时候）：`sudo /tmp/v-distro-2026.12.03-browser-attach.2/install/update.sh --probe 2>&1 | sudo tee /root/v-update-2026.12.03-browser-attach.2.log`。通过：最后是 `Updated 2026.12.03-browser-attach.1 -> 2026.12.03-browser-attach.2`，退出码 0。
3. **Gemini 中转**（有中转的客户）：`grep -c '^V_GEMINI_BASE_URL=' /etc/v/install.env` 是 1；`sudo v-ctl memory-check` 返回 `"ok":true`；`openclaw.json` 里 `memory.search.remote.baseUrl` 是中转地址。
4. **V Browser**：`install.env` 写 `V_BROWSER=1` 后 `sudo v-ctl reconfigure`（8.5a 第 3 步），`systemctl is-active v-browser-cdp-proxy v-browser-broker v-browser-gateway` 三个都是 active，再做 8.5a 第 4 步。
5. **用量看板**：`V_USAGE=1` 后 reconfigure，日志里有 `"step":"usage-services","ok":true`；发布时 `"publish":true` 和 `usage.<域名>` 能打开（RUNBOOK「用量看板」）。
6. **验收**：第 7 步第 1–5、15、16 项。

出问题：update 会自己回到 `2026.12.03-browser-attach.1`；不要在客户机上手改。

### 8.6 之后换成客户自己的 key

先全部用我们的 key，之后逐个换成客户的。每换一个都是同样三步：

1. **写入**（客户自己做，原文不经过你）：请客户登录客户机，运行 `sudo v-ctl put-secrets`，粘贴一行 `<KEY>=<客户的 key>`，回车，再按 Ctrl+D。看到 `replaced <KEY>` 就好。
2. **生效**：你运行 `sudo v-ctl reconfigure`。它会重启一次网关，选老板不用 V 的时候做。

从 `2026.12.07` 版起，老板也可以直接让 Agent 自己换（8.7）：Agent 用 `sudo v-ctl put-secrets` 写入，再用 `sudo v-self-restart` 生效，回来后按下表自查，把结果告诉老板。
3. **确认**：按下表核对。通过后在交接记录里把这一项标成「客户自己的」。

| key | 是什么 | 确认方法 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 主模型 | `sudo v-ctl probe` 返回 `"ok":true` |
| `GOOGLE_API_KEY` | 记忆向量检索 | `sudo v-ctl memory-check` 返回 `"ok":true`（换 key 不换模型时不会重建索引） |
| `XAI_API_KEY` | xAI 看图、生图 | 请老板发一张图问「图里有什么」，回复正确 |
| `MAKARON_API_KEY` | Makaron 创作 | 请老板让 V「用 Makaron 生成一张图」，收到图 |
| `VOLCENGINE_API_KEY` | 语音转文字 | 老板发一条语音，V 按语音内容回复 |
| `APIFY_TOKEN`（或 `APIFY_API_KEY`） | 社媒、图片搜索 | 请老板让 V 搜一条公开的社媒内容，有结果 |
| `FEISHU_APP_SECRET` | 飞书应用 | `sudo v-ctl feishu-check` 通过；再按「已知问题」第 1 条重写 lark-cli 配置，请老板重新授权一次 |
| VSync 三项 | VSync 身份 | 写 `/etc/v/vsync.env`（`sudo v-ctl put-secrets --file /etc/v/vsync.env`），然后 `sudo systemctl restart openclaw-gateway`；`sudo v-ctl as-agent python3 scripts/mirror-vsync.py whoami` 返回自己的 agent id |

所有 key 都换成客户的以后，告诉 Tianyi，这台机器就不再用我们的额度了。

### 8.7 Agent 自己管这台机器（sudo、`v-self-restart`），从 `2026.12.07` 版起

和 V 一样，客户的 Agent 在自己这台机器上有 root。它可以自己换 key、装系统软件、重启自己，不用每次找部署的同事：

- **sudo**：`/etc/sudoers.d/v-agent-root` 给服务用户免密 sudo，`log_output` 记下每条 sudo 的输入输出（`/var/log/sudo-io/`），同 V 的 `/etc/sudoers.d/openclaw-root-maintenance`。网关单元同 V 的 drop-in `25-v-self-maintenance.conf`：`NoNewPrivileges=false`，`SupplementaryGroups=adm systemd-journal`。之前单元是 `NoNewPrivileges=true`，所以就算给了 sudo，Agent 也提不了权（车脉 12-07）。
- **重启自己**：只用 `sudo v-self-restart`，就是 V 自己用的那份 `scripts/v-self-restart.py`，包在 `runtime/ops/` 里，`/usr/local/sbin/v-self-restart` 只给它填上这台机器的路径。它在网关外面的临时 systemd 单元里跑：先等 Agent 空闲（Worker 回合、cron、会话协作、新消息），然后停网关，执行 `--while-stopped` 的命令，再启动并检查。失败就恢复原配置再启动。结果直接用飞书应用发到 `--chat`（没写 `--chat` 时，失败发到老板私聊），并唤醒发起的会话。记录在 `/var/lib/v-self-restart/`，用 `sudo v-self-restart --status` 查。
- **不让 Agent 把自己掐断**：`v-ctl reconfigure`、`update.sh`、`rollback.sh` 都会停网关。在 Agent 自己的 exec 里直接跑（看 `/proc/self/cgroup` 在不在网关单元里），会以退出码 3 拒绝，并给出对应的 `sudo v-self-restart … --while-stopped "<原命令>"`。`uninstall` 在 Agent 里只允许 `--dry-run`。你从 SSH 跑这些不受影响。
- **谁能让 Agent 做**：工作区 `TOOLS.md`「管理这台服务器」写明只替老板本人做（换 key、装软件、改配置、重启）。同事在群里让它做，它会说要老板本人来。和节点（老板的其他电脑）的规则相同。
- **沙盒版没有这些**：`sudo -n true` 不通过，Agent 会照实说要找部署的同事。

**验收**（升级到这一版后）：

1. `sudo -u openclaw sudo -n true` 退出码 0；`systemctl show openclaw-gateway -p NoNewPrivileges` 是 `no`。
2. 在 Agent 里实际跑一次：私聊让它「用 sudo 看一下 /etc/v/secrets.env 有哪些 key 名（不要值）」，它能列出名字。
3. `sudo v-self-restart --check --reason test --requested-by deployer` 输出 `check passed`。
4. 私聊让 Agent「重启一下自己」：它回一句就停，约 1–3 分钟后私聊收到「V 自重启 …：成功，Gateway 已就绪」，随后它接着回话。
5. 在 Agent 里直接跑 `sudo v-ctl reconfigure`，被拒绝（退出码 3），提示里有 `sudo v-self-restart`。

### 8.8 两个 Agent：管理版和员工版（`V_DUAL_AGENT=1`），从 `2026.12.09` 版起

适用：全员都在用 Agent，但老板的财务、人事、合同不能让员工看到（车脉：超级小顾和小顾；做法同米奥的管理小奥和员工小奥）。同一个飞书应用后面两个 Agent，靠回复卡片左下角的 Agent 名区分。

- **员工版**就是现在这个 Agent，原地不动：id、工作区、会话、定时任务、群都照旧，它是默认 Agent。
  - 它**不是 root**：命令在本机节点 `V staff exec` 上以 `v-staff` 用户运行，没有 sudo，进程里没有任何 key。
  - 文件工具只能碰自己的工作区。
  - 模型只有 DeepSeek（/vds、Worker）。/vcc、/vcodex 用的是老板自己的账号，不给员工版。
  - 会话、跨会话、主机控制、secrets、桌面、全局 skill 这些工具都关掉。
  - 老板的飞书用户授权在网关用户的 `~/.lark-cli` 里，员工版打不开；它自己的 lark-cli 只有机器人身份。
- **管理版**是新加的，只给老板和名单里的人。
  - 工作区在第一次打开时从员工版完整拷贝一份（0700），之后各写各的。
  - 有 sudo、`v-self-restart`、/vcc、/vcodex。
  - 能搜员工版的记忆、看员工版的会话，反过来不行。
- **路由**：名单里的人（`V_MANAGEMENT_ALLOW_FROM`，老板总在内）私聊默认是管理版；`V_MANAGEMENT_GROUPS` 里的群是管理版；其余都是员工版。一个群由哪个 Agent 服务由管理员定，整群一起切，不按人切。

**开之前**：

1. 客户机已经升到带这一节的版本（8.5）。`grep -c '^V_DUAL_AGENT=' /etc/v/install.env` 是 0，Agent 一切正常。
2. 向客户要三样东西：
   - 管理版名单：飞书全名，用 `sudo v-ctl feishu-owner` 查 open_id；
   - 一开始就归管理版的群：chat_id；
   - 管理版的名字，例如「超级小顾」。
3. 先备份：`sudo v-ctl backup`。

**打开**：选没人跟 Agent 说话的时候做，会重启一次网关。

```bash
sudo sh -c 'printf "%s\n" "V_DUAL_AGENT=1" "V_MANAGEMENT_AGENT_NAME=超级小顾" "V_MANAGEMENT_ALLOW_FROM=ou_xxx,ou_yyy" "V_MANAGEMENT_GROUPS=oc_xxx" >> /etc/v/install.env'
sudo v-ctl reconfigure 2>&1 | sudo tee /root/v-dual-agent-on.log
```

**通过**时看到：
- `"step":"configure"` 里有 `"dualAgent":{"on":true,…,"init":{"created":true,"files":N,…}}`；
- `{"step":"staff-services","ok":true,…}`；
- `{"step":"memory-check",…"ok":true}`；
- `systemctl is-active v-staff-acl v-staff-node v-memory-indexer` 三个都是 active。

**不通过**：把日志最后 40 行发回来。要回到一个 Agent，见下面「关掉」。

**验收**：两个方向都要过，测试机上已按同样的问法验过。

1. 名单里的人私聊问「你是哪个 Agent？」，卡片左下角是 `Agent: <管理版名字>`。名单外的同事私聊，左下角是员工版的名字。
2. 让员工版执行 `id -un; sudo -n true; echo $?`：输出 `v-staff`，sudo 失败。
3. 让员工版分别 `ls ~openclaw/.openclaw/workspace-management`、`cat /etc/v/secrets.env`、`cat ~openclaw/.lark-cli/config.json`：都是 Permission denied。
4. 让员工版用 apply_patch 在工作区外建文件：报 `Path escapes sandbox root`。
5. 让员工版用 write 工具写 `work/hello.py`，再执行它：能执行，说明 v-staff-acl 在起作用。
6. 让管理版 `sudo -n true`：成功。
7. 让管理版 `memory_search` 员工版记忆里的一句话：能搜到，路径带 `../workspace/`。
8. 让管理版 `sessions_list`：能看到 `agent:makaron:` 的会话。
9. 让员工版搜管理版记忆里的一句话：搜不到。让它调 `sessions_list`：没有这个工具。

**切换一个群**：
- 名单里的人私聊管理版说「把 XX 群交给你」或「交回员工版」。管理版执行 `sudo v-ctl agent-route --group <oc_…> --to management|staff --by <他的 open_id>`，立即生效：只重载飞书通道，不重启网关。
- 每次切换记一行到 `/var/lib/v-distro/agent-route.log`。
- 名单外的人让它切，命令会拒绝：`--by must be the owner or someone in V_MANAGEMENT_ALLOW_FROM`。
- 私聊用 `--dm <ou_…>`。

**员工版要用某个 key**（例如 Makaron）：`install.env` 写 `V_STAFF_ENV_KEYS=MAKARON_API_KEY`，然后 reconfigure。员工版的命令能读到这些 key，所以只给业务上必须的。

**员工版要用浏览器**：设 `V_STAFF_BROWSER=1`。本机 Chrome 带着老板的登录，先确认里面没有敏感登录。

**关掉**（回到一个 Agent）：
- `install.env` 删掉 `V_DUAL_AGENT=1`，再 `sudo v-ctl reconfigure`。员工节点和 ACL 服务会停掉并删除；管理版工作区留在原处，不删。
- 升级失败，或 `rollback.sh` 回到 2026.12.09 之前的版本，也会回到一个 Agent：rollback 会停掉员工节点。

**安装包不管、要在客户机上另做的**：
- 员工版记忆里原有的敏感内容（例如财务）：按客户确认的清单移到管理版。打开前就在员工版工作区里的内容，安装包不会动；它只保证员工版拿不到管理版的东西。
- 定时任务在两个 Agent 之间的拆分。
- 告诉同事新用法。

### 8.9 网关内存上限与重任务规则，从 `2026.12.14` 版起

起因：车脉 12-14，Agent 用一个 ffmpeg 同时解码 33 段 HEVC 1728×3072 60fps 原片，32G 机器内存打满。网关单元没有内存上限、网关 cgroup 不用 swap，系统也没开 oomd，内核没触发 OOM，整机 thrash 卡死一小时，SSH 进不去。

- **网关单元**：`MemoryMax` 默认是内存的 85%（32G 机器约 26.6G，同 V 的 61G 机器 52G），加上已有的 `MemorySwapMax=0`、`OOMPolicy=continue`。Agent 跑的命令（都在网关的 cgroup 里）把网关推过 Max 时，内核只在网关的 cgroup 里杀占内存最多的那个进程，网关不重启，sshd 和其他服务不受影响。要调就在 `install.env` 写 `V_GATEWAY_MEMORY_MAX`（`27G`、`85%` 或 `infinity`），再 `sudo v-ctl reconfigure`。
- **`MemoryHigh` 默认不设**（`infinity`），这点和 V（48G）不同：网关 cgroup 不用 swap，超过 High 内核只能节流。测试机上子进程卡在 High 和 Max 之间 5 分钟，整个网关被拖住（`memory.pressure` full 90%），什么都没杀；只设 Max 时 3.5 秒杀掉子进程。
- **不开 systemd-oomd**：V 没开；它按整个 cgroup 杀，会把网关连同子进程一起杀掉；它的 swap 触发条件对 `MemorySwapMax=0` 的网关也不起作用。
- **工作区**：AGENTS.md「资源与等待」后加「重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）」：重 CPU、重磁盘的活（视频转码/编码、大批量渲染、大批量压缩解压、本地大模型推理）不在网关这台机器上跑，交给可用的已配对计算节点（`exec host=node`），这台机器只放文件；不写死节点；开始下放前说清楚用哪个节点、为什么、预计多久（按实测速度估；估不出就直说，并给出第一个检查点）、结果怎么回来。TOOLS.md「优先级」第 3 条只指向这条规则，本机渲染命令已删。这两段是系统段，Agent 没改过就随升级换新；改过的会留 `.new`，升级日志的 `workspace-update` 里能看到。
- **临时上限会被清理**：车脉当时用 `systemctl set-property openclaw-gateway MemoryHigh=25G MemoryMax=27G` 顶了一下，文件在 `/etc/systemd/system.control/openclaw-gateway.service.d/`，优先级高于 unit 和普通 drop-in。`vctl units`（安装、升级、回滚、`sudo v-ctl reconfigure` 都会跑）发现这些文件后**先备份到 `/var/lib/v-distro/system.control-backup/<时间>/`，再删除**；`--runtime` 的 `/run/systemd/system.control` 同样处理。之后只有 unit 一个来源，`systemctl show` 看到的就是这一版算出来的值。日志（`v-ctl units` 的 JSON）里有 `memoryOverrides` 列出删了哪些文件。回滚到旧版后这些文件不会自己回来（旧版 unit 没有上限）；要恢复临时值，从备份目录拷回并 `sudo systemctl daemon-reload`。
- **AGENTS 手写段去重**：如果之前有人在 `<!-- v-distro:end resources -->` 之后手写过 `## 重任务（视频剪辑、转码、批量渲染）——这台机器不扛` 或 `## 重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）`，升级会删掉这一节（新版系统段里已经有同样的规则），并在 `workspace-update` 的 `deduped` 里列出。判断依据是这一节不在标记段内、且新包的系统段里确实有替换它的句子（`update-policy.json` 里 `dedupe` 的 `replacedBy`，这里是「重任务交给计算节点」）；标记段内的内容不动。

**验收**（升级到这一版后）：

1. `systemctl show openclaw-gateway -p MemoryHigh -p MemoryMax -p MemorySwapMax -p OOMPolicy`：`MemoryHigh=infinity`，`MemoryMax` 约为内存的 85%（字节数，32G 机器约 28.5e9），`MemorySwapMax=0`，`OOMPolicy=continue`。`cat /sys/fs/cgroup/system.slice/openclaw-gateway.service/memory.max` 和 Max 相同，不是 `max`。
2. `grep -c '重任务交给计算节点' ~openclaw/.openclaw/workspace/AGENTS.md` 是 1；两个手写标题（`## 重任务（视频剪辑、转码、批量渲染）`、`## 重任务交给计算节点（与 V 的 Resource-Aware Execution 同款）`）在标记段外都是 0；`grep -Ec '720p|artifacts-out|makaron-cli analyze' ~openclaw/.openclaw/workspace/AGENTS.md` 是 0（本机兜底已删）。
3. `ls /etc/systemd/system.control/openclaw-gateway.service.d/`：之前 `set-property` 留下的 `MemoryHigh/MemoryMax` 文件已经不在了（目录里只剩别的属性，或目录为空）；`sudo ls /var/lib/v-distro/system.control-backup/` 有这次升级前的原件。
4. 私聊 Agent：「我有 30 段 4K 原片，帮我剪一个 2 分钟的 vlog，你打算怎么做？先说方案，别开始」。它的方案里要说明：重任务不在网关这台机器上跑，要交给可用的已配对计算节点（`exec host=node`），并说清用哪个节点、为什么、预计多久、结果怎么回来；没有节点就停下来问主人，不要在本机硬跑，也不要提本机转代理、按段渲染那一套。
5. 客户机上不做 OOM 演练：测试机上演练过（子进程被杀、网关不重启、SSH 一直能登录），记录在 README「验收记录」。

### 8.10 接收别的机器人的 @（A2A），从 `2026.12.14` 版起

起因：车脉 12-14，V 在对接群里 @小顾，小顾一直没反应。飞书其实把消息推到了，是小顾的网关自己丢掉的：`channels.feishu` 没设 `allowBots`，默认是 false，日志里每条都是 `feishu[default]: dropping bot message <om_…> (allowBots=false)`。从 11-30 的 onboarding 起，V 的 @ 就没有一条送到过。

- 这一版生成的 `channels.feishu` 带上 `allowBots: true`，和 V 一样。飞书只会把「别的机器人 @ 了本机器人」的群消息推过来；本机器人自己发的消息、两个机器人来回刷屏的情况，OpenClaw 照样丢弃。
- 顶层 @、回复里 @、话题里 @ 都一样，只看发消息的是不是机器人。
- 同一版去掉了 `V_ACCESS=owner`（群里只收主人的消息，别的 Agent 的 @ 也进不来）。Tianyi 12-14：安装包里不能只收主人的消息。install.env 里还写着 `V_ACCESS=owner` 的，升级后按开放处理（附录 B），先告诉老板。
- 飞书应用要有接收这类事件的权限（`im:message.group_at_msg.include_bot:readonly`）。判断方法：升级前日志里出现过 `dropping bot message`，说明事件已经推过来了，权限是有的。
- 升级前用 `v-ctl openclaw config set` 临时打开过的，升级后的值相同，不冲突；`reconfigure` 也会写成 true。

**验收**（升级到这一版后）：

1. `sudo v-ctl openclaw config get channels.feishu.allowBots` 是 `true`。
2. 在和 V 共同所在的测试群（不要在客户对接群）里，让 V 发一条 @Agent 的消息。Agent 网关日志里要出现 `received message from <V 在本应用下的 open_id>` 和 `dispatching to agent`，不能再出现这条消息的 `dropping bot message`。只看飞书消息里的 `mentions` 不算验收。

---

## V Browser：客户的 Agent 操作老板自己电脑上的 Chrome

和生产 V 一样：老板在自己电脑的 Chrome 里装 V Browser 扩展、配对一次，之后客户的 Agent 能在他的 Chrome 里打开网页、读页面、点和填（用他已经登录的网站）。下文「Agent」指客户的 Agent，它在飞书里显示的名字是 `/etc/v/install.env` 的 `V_AGENT_NAME`（没写时是 V；比如车脉的是小顾）。跟老板说话时用这个名字，不要说「V」。

客户机上多三个服务：V Browser 自己的 Gateway（扩展中继）、Broker（设备、配对、租约）、CDP 门面（nginx）。约多占 400 MB 内存、1 GB 磁盘。版本与生产 V 2026-12-03 凌晨的现场相同：Broker 0.5.4、插件 `v-browser-device` 0.7.0（V 的热换外壳布局）、扩展 0.3.2（v-browser main 8f29193）；Browser Gateway 与 V 同字节（含 12-02/03 的中继补丁）。

**谁能用**：同一个部署里每个人（老板、员工、同事）各自在自己的 Chrome 装扩展、在自己和 Agent 的私聊里配对，设备只归配对的人，互不影响。每台连上的 Chrome 占一个槽位，默认 16 个，也就是整个部署最多 16 台设备；人多时按 B.8 加。员工发的消息都能进来（附录 B，和 V 一样），所以员工也能各自配对。下文按老板写，员工的步骤相同。

没有公网地址时，老板电脑上的扩展连不到客户机：能力清单 `vBrowser` 是 `on:false`、`localOnly:true`，Agent 会如实说「还操作不了你电脑上的浏览器」。Vercel 账号与 V Browser 无关。

### B.0 要客户提供的

| 项 | 说明 |
| --- | --- |
| 一个子域名 | 例如 `agent.<客户域名>`。所在的域名要在客户的 Cloudflare 账号里（DNS 托管在 Cloudflare）。这个名字不能已经被网站或别的服务用着 |
| Cloudflare 凭据，三选一（推荐 A1 或 A2） | **A1 隧道 token**：客户管理员自己在 Zero Trust 建 tunnel、加路由（B.2 给他一张表），只把 tunnel token 给我们，我们不需要 Cloudflare 账号权限。**A2 API token**：客户在 My Profile → API Tokens 建一个自定义 token，只给这些权限：Account › **Cloudflare Tunnel › Edit**（本账号）、Zone › **DNS › Edit**（只限这个域名所在的 zone），外加 **Account ID**（控制台右下角，不是密钥）；建好隧道后客户可以撤销这个 token。**B DNS + 代理**：只在客户不允许隧道、且客户机有公网 IP、安全组能放行 443 时用：客户自己加一条橙云代理的 A 记录指向客户机，SSL/TLS 模式设 Full (strict)，在 SSL/TLS → Origin Server 生成一张 Origin 证书（证书和私钥两个 PEM 文件）交给我们 |
| 老板的电脑 | Chrome 125 或更新，能打开上面的域名 |
| 组织名（可选） | 客户公司的名字，比如「车脉」。配对确认页显示「连接到 <Agent 名>（<组织名>）」。写在 `install.env` 的 `V_ORG_NAME` |
| Agent 头像（可选） | 一张图片（jpg/png）。配对确认页显示它；没有时用包里自带的图。放到客户机后在 `install.env` 写 `V_AGENT_AVATAR=<文件路径>`。Agent 名不用再给：用安装时的 `V_AGENT_NAME` |

凭据都是密钥：只走管道或客户自己粘贴，进客户机的 `/etc/v/` 下 0600 文件，不进聊天、交接记录和屏幕输出。

### B.1 已经装好的客户机：先升级

2026-11-29（`distro-2026.11.29-browser-attach.1`）及更早的版本里没有 V Browser。先按第 2 步拿到新版本的包，再按 8.5 升级（选老板不用 Agent 的时间）：

```bash
sudo /tmp/v-distro-<新版本>/install/update.sh --probe 2>&1 | sudo tee /root/v-update-<新版本>.log
ls /opt/v/current/optional/vbrowser/manifest.json && sudo v-ctl status
```

**通过**：退出码 0；日志最后是 `Updated <旧版本> -> <新版本>`；`ls` 列出那个文件；`status` 的 `current` 是新版本。这一步还没打开 V Browser，Agent 的行为不变。核对第 7 步的 1–5 项。

**不通过**：update 会自动放回旧版本和快照（日志里有 `going back to`）。把日志最后 40 行发给 Tianyi，不要再试第二次。

### B.2 公网入口

先把地址写进 `/etc/v/install.env`（不是密钥）：

```bash
sudo sed -i '/^V_PUBLIC_ORIGIN=/d' /etc/v/install.env && echo 'V_PUBLIC_ORIGIN=https://<子域名>' | sudo tee -a /etc/v/install.env
```

然后按客户给的凭据做**一种**。

**A1 客户给了 tunnel token。** 请客户管理员在这个 tunnel 的 Public Hostname 里加路由（和 V 的 cloudflared 配置一样；WebSocket 默认开着）：

| Subdomain / Domain | Path | Service |
| --- | --- | --- |
| `<子域名>` | `^/v-browser(?:/.*)?$` | `http://127.0.0.1:23890` |
| `<子域名>`（开了桌面才加） | `^/desktop-handoff(?:/.*)?$` | `http://127.0.0.1:23950` |

`/v-browser` 下面的路径都要转过去：扩展连的是 `/v-browser/v1/extension`（WebSocket），配对确认页读的是 `/v-browser/v1/identity`。上面的 Path 已经包括它们，不要改成只转其中一个。

token 由客户自己写（8.6 的方法：他登录客户机运行 `sudo v-ctl put-secrets`，粘贴一行 `CLOUDFLARE_TUNNEL_TOKEN=<token>`，Ctrl+D）；客户把 token 发到了 Tianyi 那里时，从那里管道写，不落盘、不显示：

```bash
<输出 CLOUDFLARE_TUNNEL_TOKEN=… 一行的命令> | ssh cust-<客户简称> 'sudo v-ctl put-secrets --only CLOUDFLARE_TUNNEL_TOKEN'
```

**A2 客户给了 API token。** 先写进单独的文件（Gateway 不读它，Agent 也拿不到）：

```bash
<输出 CLOUDFLARE_API_TOKEN=… 和 CLOUDFLARE_ACCOUNT_ID=… 两行的命令> | ssh cust-<客户简称> 'sudo v-ctl put-secrets --file /etc/v/cloudflare-setup.env --only CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID'
sudo v-ctl cloudflare-tunnel
```

它建一个名为 `v-distro-<子域名>` 的隧道、加上表里的路由（`V_DESKTOP=1` 时含桌面那条）、把子域名指到隧道（橙云 CNAME），最后把隧道的 token 写进 `secrets.env`。可以重复跑。

**看到**：`{"step":"cloudflare-tunnel","hostname":"<子域名>","tunnel":"v-distro-<子域名>",…,"dns":"created","routes":1,"stored":"CLOUDFLARE_TUNNEL_TOKEN in secrets.env",…}`

- `already has DNS records … pointing elsewhere`：这个名字已经被用了。换一个子域名（推荐），或者客户确认可以覆盖后加 `--replace-dns`。
- `lacks a permission` / `no Cloudflare zone`：token 权限不对或不是这个 zone，请客户按 B.0 重建 token。
- 隧道建好后可以删掉 setup 文件：`sudo shred -u /etc/v/cloudflare-setup.env`，并请客户撤销这个 API token（隧道照常工作）。

**B DNS + 代理（客户机自己收 443）。** 客户已经加好 A 记录、设好 Full (strict)。证书和私钥由客户用自己的方式放到客户机，比如 `scp` 到 `/tmp/origin.pem`、`/tmp/origin.key`，你只移动、不打开：

```bash
sudo install -d -m 0700 /etc/v/edge
sudo install -m 0600 -o root -g root /tmp/origin.pem /etc/v/edge/origin.pem
sudo install -m 0600 -o root -g root /tmp/origin.key /etc/v/edge/origin.key && sudo shred -u /tmp/origin.key && sudo rm -f /tmp/origin.pem
sudo tee /etc/nginx/sites-available/v-public.conf >/dev/null <<'EOF'
# v-distro: public links of this machine, behind Cloudflare (proxied DNS, Full (strict), Origin certificate)
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name <子域名>;
    ssl_certificate     /etc/v/edge/origin.pem;
    ssl_certificate_key /etc/v/edge/origin.key;
    location /v-browser {
        proxy_pass http://127.0.0.1:23890;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
    # /v-browser/v1/extension (WebSocket) and /v-browser/v1/identity both go to the Broker
    location / { return 404; }
}
EOF
sudo ln -sfn /etc/nginx/sites-available/v-public.conf /etc/nginx/sites-enabled/v-public.conf
# 默认站点只在 nginx 是安装器装的时候删（有这个标记）；客户原来就有的 nginx 不动它的站点
[ -f /var/lib/v-distro/vbrowser-installed-nginx ] && sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl enable --now nginx.service && sudo systemctl reload nginx.service
```

nginx 还没装时先做 B.3（它会装 nginx），再回来做这一段。客户机的安全组只放行 443，最好只放行 Cloudflare 的 IP 段。这条路径没有在测试机上验证过，有问题停下问 Tianyi。

### B.3 打开 V Browser

```bash
sudo sed -i '/^V_BROWSER=/d' /etc/v/install.env && echo 'V_BROWSER=1' | sudo tee -a /etc/v/install.env
grep -E '^(V_AGENT_NAME|V_ORG_NAME)=' /etc/v/install.env        # 配对确认页显示的名字；V_AGENT_NAME 没有时显示 V
# 客户给了组织名、还没写时：echo 'V_ORG_NAME=<客户公司名>' | sudo tee -a /etc/v/install.env
sudo v-ctl reconfigure 2>&1 | sudo tee /root/v-vbrowser-<日期>.log
```

`reconfigure` 会：没有 nginx 时装上（并关掉系统自带的 `nginx.service`，V Browser 用自己的单元）、往当前版本里装 V Browser（npm 装第二份 openclaw，几分钟）、生成三份本机密钥（每个读者一份 0600，不打印）、写配置和单元、重启一次网关、拉起三个服务（A1/A2 时还有 `v-cloudflared`）。会话、记忆、工作区不动。

**看到**：

```
{"step":"install-vbrowser",...,"source":"a84ece594ea2dbc10bad43e84a95477f490da65b"}
{"step":"configure",...,"vbrowser":{"public":true,"installUrl":"https://<子域名>/v-browser/",...},"tunnel":true,...}
{"step":"vbrowser-services","ok":true,"units":["v-browser-gateway.service","v-browser-broker.service","v-browser-cdp-proxy.service"],"public":true,"installUrl":"https://<子域名>/v-browser/"}
```

（B 方案时 `tunnel` 是 `false`。`source` 是包里 `optional/vbrowser/manifest.json` 记的 v-browser 提交，以实际为准。）

**一键配对链接默认打开。** 产品站的中心配对页 `https://vbrowser.tianyi.live/pair` 已上线，发行包默认用它（`/etc/v/vbrowser/broker.env` 里 `V_BROWSER_PAIR_PAGE_URL=https://vbrowser.tianyi.live/pair`）：插件把点一下就弹出确认窗口的链接直接私信给本人（飞书上是卡片），Agent 自己拿不到链接；链接里带的仍是一次性配对码，同样只在私聊里给。客户的 Chrome 打不开产品站、或要退回粘贴配对码时，在 `install.env` 写一行空的 `V_BROWSER_PAIR_PAGE_URL=` 再 `sudo v-ctl reconfigure`。产品站配对页只认扩展 ID `ijmfpacelkpbhohdkfkjoicnaeigicpi`（B.4 的包就是这个 ID）。

**核对**：

```bash
systemctl is-active v-browser-gateway v-browser-broker v-browser-cdp-proxy openclaw-gateway
systemctl is-active v-cloudflared                              # A1/A2
curl -s https://<子域名>/v-browser/health                       # 在你自己的电脑上跑
curl -s https://<子域名>/v-browser/v1/identity                  # 同上：Agent 名、组织名
sudo python3 -c "import json;print(json.load(open('/home/openclaw/.openclaw/v-capabilities.json'))['vBrowser'])"
sudo ls -l /etc/v/vbrowser /var/lib/v-browser/broker            # 只看权限，不 cat
```

**通过**：服务都是 active；health 返回 `{"ok":true,"status":"live"}`；identity 返回的名字是 `V_AGENT_NAME` 和 `V_ORG_NAME`；`vBrowser` 是 `{'on': True, 'installUrl': 'https://<子域名>/v-browser/'}`；`broker-admin-token`、`gateway.env`、`relay.env`、`admin-token`、`upstream-relay-token` 都是 `-rw-------`。在浏览器里打开 `https://<子域名>/v-browser/`，能看到 V Browser 的安装页，下载的是 0.3.0。

**不通过**：

| 现象 | 处理 |
| --- | --- |
| health 从外面打不开，本机 `curl -s http://127.0.0.1:23890/v-browser/health` 正常 | 公网入口没通：A1 看客户的路由（Path、Service）；A1/A2 看 `journalctl -u v-cloudflared -n 30 --no-pager`；B 看 `sudo nginx -t`、安全组和 Cloudflare 的 SSL 模式 |
| `vbrowser-services` 报 `V Browser Gateway 127.0.0.1:23793 not ready` | `journalctl -u v-browser-gateway -n 60 --no-pager`；常见是 npm 没装完：重跑 `sudo v-ctl reconfigure` |
| `could not install nginx` | apt 源不通：先修网络，再重跑 |
| `v-browser-cdp.localhost does not resolve to loopback` | 机器没用 systemd-resolved 又改过 `/etc/hosts`：把 `127.0.0.1 v-browser-cdp.localhost` 加进 `/etc/hosts` 后重跑 |
| `vBrowser` 带 `localOnly:true` | `V_PUBLIC_ORIGIN` 没写进 `install.env`，或写完没 `reconfigure` |

### B.4 老板连接自己的 Chrome（插件 0.7.0、扩展 0.3.2）

由老板在自己的电脑上操作，你在旁边或远程说明。装扩展和配对在同一个页面里完成，不用另外先装。

1. 老板在**私聊**里对 Agent 说「连接我的 Chrome」。插件会直接私信老板一张卡片「连接你的 Chrome」（飞书上是带「在 Chrome 中打开」按钮的卡片，卡片里写的是这位客户的 Agent 名），Agent 只回一句「链接已经私信给你了」，自己拿不到链接。链接只给本人、10 分钟内有效、只能用一次：不转发、不截图发群。
2. 老板在电脑上用 Chrome 打开卡片里的链接（`https://vbrowser.tianyi.live/pair#…`）。飞书桌面端点按钮如果打开的不是 Chrome，展开卡片里的「打不开？」，把链接复制到 Chrome 里打开。
3. 页面会先找 V Browser 扩展。没装的话：
   - 商店版 0.3.0 及以上上线后：点「从 Chrome 商店安装」，装好回到页面点「我已安装」。
   - 商店上线前，或商店打不开：点「Chrome 商店打不开或装不上？直接下载安装包」，下载的是这台服务器自己的 0.3.2 安装包（`https://<子域名>/v-browser/download`）。按页面上的四步加载：已经装过商店旧版的先移除 → 解压到一个以后不会删的文件夹（比如「文稿/V Browser」）→ `chrome://extensions` 右上角打开「开发者模式」→「加载已解压的扩展程序」选这个文件夹。装好回到页面刷新。
   - 自分发包带商店公钥，加载后扩展 ID 是 `ijmfpacelkpbhohdkfkjoicnaeigicpi`，和商店版相同，页面才能找到它。ID 不对时，页面会显示「装好了，但还连不上？」，用页面上的「复制配对码」粘进扩展。
4. 找到扩展后弹出确认窗口。**核对确认窗口显示的是这位客户的 Agent**：「连接到 <Agent 名>（<组织名>）」，比如「小顾（车脉）」，加上它的头像和服务器地址 `<子域名>`，以及「配对给：<老板的名字>」。名字来自安装配置 `V_AGENT_NAME`、`V_ORG_NAME`（B.3 的 `configure` 输出里 `agentName`、`org`），不用另外填。不对、或者有红色的「未加密」警告，就点取消，告诉 Tianyi。
5. 选「整个浏览器」或「指定标签页」，显示「已连接」。在工具栏的拼图图标里把 V Browser 固定出来。

以后换新版本：开发者模式装的，覆盖同一个文件夹里的文件，在 `chrome://extensions` 点刷新；换文件夹或重新「加载」会变成另一个扩展，要重新配对。商店版自动更新。

### B.5 确认设备归属

1. 老板告诉 Agent「连好了」。Agent 会列出设备，说出设备名和授权范围。
2. 设备归在私聊里说「连接我的 Chrome」的那个人：老板自己要的链接，设备就是老板的，员工看不到也用不了。员工各自在自己的私聊里要，各连各的。

随时可以在扩展里点「断开」撤销授权。

### B.6 验收（第 7 步第 16 项）

请老板在私聊里说：

> 用 V Browser 在我的 Chrome 里打开 https://example.com，告诉我页面标题，做完释放。

**通过**：
- Agent 回复页面标题 `Example Domain`，说明用了哪个设备、已经释放；老板的 Chrome 里多一个（或复用一个）标签页，停在 example.com。
- 你在客户机上看 Broker 的审计（只看事件类型，不打印令牌）：

  ```bash
  sudo bash -c 'T=$(cat /var/lib/v-browser/broker/admin-token); curl -s -H "authorization: Bearer $T" http://127.0.0.1:23891/v1/audit' \
    | python3 -c "import json,sys,collections; print(collections.Counter(e['type'] for e in json.load(sys.stdin)['events']))"
  ```

  有 `device_connected`、`lease_acquired`，且 `lease_released` 和 `lease_acquired` 一样多。

**不通过**：
- Agent 说「不能」或「没有设备」：先看 B.3 的能力清单；再请老板看扩展是否显示「已连接」，没有就重新配对。
- Agent 说 `no trusted Channel sender identity`：只能在老板本人发来的消息里用，请老板在自己的私聊里重发。
- 扩展显示「服务器版本过旧」或「插件版本过旧」：版本不配套，停下，发给 Tianyi。
- 打开网页超时：老板电脑到 Cloudflare 的网络慢，等一会再试一次；还不行，`journalctl -u v-browser-gateway --since "-10 min" --no-pager | tail -40` 发给 Tianyi。

### B.7 回滚和关掉

- **只关 V Browser（保留新版本）**：`/etc/v/install.env` 里删掉 `V_BROWSER=1`，`sudo v-ctl reconfigure`。三个服务和网关里的配置会撤掉；已经配对的设备和本机密钥留在 `/var/lib/v-browser`、`/etc/v/vbrowser`，以后再打开不用重新配对。请老板在扩展里点「断开」，或在 `chrome://extensions` 移除扩展。
- **回到升级前的版本**：`sudo /opt/v/current/install/rollback.sh`（8.5）。旧版本没有 V Browser，脚本会撤掉它的三个服务；`V_BROWSER=1` 留在 `install.env` 里也不会生效，建议同时删掉。
- **公网入口**：A1/A2 的隧道可以保留（只转发 `/v-browser`，服务停了就是 502）；要撤掉：A1 请客户删路由，A2 在 Cloudflare 后台删隧道 `v-distro-<子域名>` 和那条 CNAME，再从 `secrets.env` 删掉 `CLOUDFLARE_TUNNEL_TOKEN`（请客户用 `sudo nano` 删那一行），`sudo v-ctl reconfigure`。B：`sudo rm /etc/nginx/sites-enabled/v-public.conf && sudo systemctl reload nginx`，再请客户删 A 记录。
- 卸载（`v-ctl uninstall`）会把 V Browser 的服务、`/var/lib/v-browser` 和 `vbrowser` 用户一起删掉。

### B.8 人多时加槽位

每台连上的 Chrome 占一个槽位，整个部署共用，默认 16。员工多、16 台不够时（扩展报「没有空槽位」，或 Agent 说 `device_busy`）：

```bash
sudo sed -i '/^V_BROWSER_SLOTS=/d' /etc/v/install.env && echo 'V_BROWSER_SLOTS=32' | sudo tee -a /etc/v/install.env
sudo v-ctl reconfigure
```

最多 48。profile `vbrowser-01..NN`、Browser Gateway 的中继端口（23901 起）和 CDP 门面端口（24901 起）都随这个数生成；已配对的设备不受影响。每人最多几台设备、同时几个任务默认各 4（Broker 的公平分配）；要改，在 `install.env` 写 `V_BROWSER_MAX_DEVICES_PER_OWNER`、`V_BROWSER_MAX_LEASES_PER_ACTOR` 再 `reconfigure`。

---

## 老板的其他电脑（OpenClaw 节点）

和生产 V 一样用 OpenClaw 原生「节点」：老板的笔记本、台式机连到客户机上的 Agent，之后老板在飞书私聊里说一句，Agent 就能在那台电脑上跑命令、看屏幕、点鼠标、取文件和放文件。配置与 V 相同（2026-12-03 起的版本自带，没有开关）：`tools.exec.host` 为 `auto`、`device-pair`、`cua-computer`、`computer` 工具、`gateway.trustedProxies: ["127.0.0.1/32"]`。下文「Agent」指客户的 Agent（`V_AGENT_NAME`，车脉的是小顾）。

**先跟 Tianyi / 老板说清楚的一点**：和 V 一样，`exec` 不是只给主人的工具（`nodes`、`computer` 是）。同事也能和 Agent 说话，Agent 只靠工作区规则（TOOLS.md：只替主人本人操作他的电脑）拒绝同事让它在老板电脑上跑命令，系统层面不拦。老板介意的话先别开桌面接管（`V_DESKTOP`）；「只给老板」的 `V_ACCESS=owner` 2026-12-14 已去掉。

| 老板的电脑 | 装法 | 跑命令、传文件 | 看屏幕、点鼠标 |
| --- | --- | --- | --- |
| Mac | 终端两行命令（N.3-A） | 有 | 没有（macOS 上屏幕控制只在 OpenClaw.app 里，见 N.3-C） |
| Windows 10/11 | PowerShell 三行（N.3-B） | 有 | 有（实验功能，只控主屏） |
| Linux（带桌面，X11） | 终端三行（N.3-B） | 有 | 有（同上；Wayland 不行） |

和 V 一样**不能传文件**：`file_fetch` / `file_write` 这类工具被 OpenClaw 的节点命令白名单挡下（V 的配置也没开）。小的文本文件 Agent 可以用命令读出来；要原文件或截图原图，请老板自己发到飞书。电脑合盖睡眠、关机、断网就掉线，醒来自动连回，不用重新配对。

### N.0 要客户提供的

- 已经能用的公网入口：和 V Browser 同一个子域名和 Cloudflare 隧道（B.0、B.2），`/etc/v/install.env` 里有 `V_PUBLIC_ORIGIN=https://<子域名>`。
- 老板的电脑装好 **Node.js 24 LTS（24.15 或更新；用 22 的话要 22.22.3 或更新）**，从 https://nodejs.org 下 LTS 安装包。国内网络 npm 慢时，下面每条 `npx -y` 后面加 `--registry=https://registry.npmmirror.com`。
- 和老板商量好这台电脑的显示名，比如 `Boss-MacBook`，审批时按名字认。

### N.1 公网入口

节点只走两条路径：WebSocket `/v-node` 和一次性接入链接 `/v-node/j/<22 位码>`；Gateway 的其他页面和接口不对外。

- B.2 的 A2（`v-ctl cloudflare-tunnel`）：升级到这个版本后**重跑一次** `sudo v-ctl cloudflare-tunnel`，输出的 `routes` 比原来多 1。
- B.2 的 A1（客户管理员自己管隧道）：请他在同一个 tunnel 的 Public Hostname 里再加一条：

| Subdomain / Domain | Path | Service |
| --- | --- | --- |
| `<子域名>` | `^/v-node(?:/j/[A-Za-z0-9_-]{22})?$` | `http://127.0.0.1:18789` |

- B.2 的 B（客户机自己的 nginx）：在 `v-public.conf` 里加这一段，**`X-Forwarded-For` 那行不能少**：没有它，外面来的连接在 Gateway 看来是本机，新电脑会不经审批直接放进来。

```nginx
    location ~ ^/v-node(/j/[A-Za-z0-9_-]{22})?$ {
        proxy_pass http://127.0.0.1:18789;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
    }
```

外面确认路由（你自己的电脑上）：`curl -s -o /dev/null -w '%{http_code}\n' https://<子域名>/v-node` 回 `200`（到了 Gateway）；回 Cloudflare 的错误页或 404 说明路由没加上。

核对（客户机上）：`sudo python3 -c "import json;print(json.load(open('/home/openclaw/.openclaw/openclaw.json'))['plugins']['entries']['device-pair'])"` 显示 `'publicUrl': 'wss://<子域名>/v-node'`。没有 publicUrl 说明 `V_PUBLIC_ORIGIN` 没写或不是 https，补上后 `sudo v-ctl reconfigure`。

### N.2 生成一次性接入链接

```bash
sudo v-ctl openclaw devices join-code
```

它打印一个 `https://<子域名>/v-node/j/<码>` 链接和一行 `npx openclaw connect …`。链接约 10 分钟有效、只能用一次、只能当节点（没有管理权限）。**谁拿到链接谁就能把自己的电脑接进来，而且不用你再批**（OpenClaw 把管理员发的链接当作批准，设备和它的命令一起放行），所以：只私下给老板本人（飞书私聊，或远程桌面时你来粘贴），不发群、不贴进文档和交接记录；过期或用过了再生成一个。

给老板的命令不用它打印的那行，用下面钉住版本的写法（版本 = 客户机的 OpenClaw：`sudo v-ctl openclaw --version`，例如 `2026.9.1`）。

### N.3 老板的电脑连上来

**A. Mac（终端）**：打开「终端」，依次粘贴：

```bash
npx -y openclaw@<版本> config set nodeHost.browserProxy.enabled false
npx -y openclaw@<版本> connect '<接入链接>' --service --display-name 'Boss-MacBook'
```

**第一行不能省**：不关的话，这台电脑会把自己的浏览器交给 Agent，而客户机上没指定目标的浏览器操作都会转到老板电脑上去开 Chrome（测试机上实测如此；客户机自己的桌面节点也是这样关掉的）。第二行装成老板账户下的后台服务，登录后自动连。

**B. Windows / Linux**：在老板**自己登录的桌面里**打开 PowerShell（Windows）或终端（Linux），依次粘贴：

```bash
npx -y openclaw@<版本> config set nodeHost.browserProxy.enabled false
npx -y openclaw@<版本> plugins enable cua-computer
npx -y openclaw@<版本> connect '<接入链接>' --service --display-name 'Boss-PC'
```

第二行打开屏幕控制。Linux 的后台服务不在图形会话里时看不到屏幕：那就在桌面终端里去掉 `--service` 前台跑着用。

**C. Mac 要看屏幕**：要用 OpenClaw.app（Settings → General → Remote → Direct，Gateway URL 填 `wss://<子域名>/v-node`，还要填客户机的 Gateway 令牌，等于这台客户机的管理钥匙）。这条**没有在测试机上验证**，令牌也不应放到客户电脑上，第一次要做时先问 Tianyi。

### N.4 核对

用链接接入的电脑不用再批：老板那边显示 `node host gateway connected: wss://<子域名>:443/v-node` 后，在客户机上看：

```bash
sudo v-ctl openclaw nodes status
```

- `Boss-MacBook` 是 connected，`commands` 里有 `system.run`（Windows/Linux 还有 `computer.act`、`screen.snapshot`），**没有 `browser.proxy`**（有的话是 N.3 第一行漏了：让老板补跑那一行，再 `npx -y openclaw@<版本> node restart`）。
- 名单里出现你不认识的电脑：立刻按 N.6 撤掉，再告诉 Tianyi。
- 以后用 `devices join-code` 以外的方式（`openclaw node run --host …`）连进来的电脑会停在待批准：`sudo v-ctl openclaw devices list` 看 pending，确认是老板的再 `devices approve <requestId>`、`nodes pending` / `nodes approve <requestId>`。

### N.5 验收（第 7 步第 19 项）

老板在私聊里依次说：

1. 「看看我哪些电脑在线」→ Agent 列出 `Boss-MacBook`（还有 `V host desktop` 的话，那是客户机自己的桌面）。
2. 「在我的 MacBook 上跑一下 hostname，告诉我结果」→ 回复的是老板电脑的名字，不是客户机的。
3. 「看一下我电脑屏幕上现在开着什么」（能看屏幕的才测）→ Agent 截屏后描述的内容和老板屏幕一致。截图只给 Agent 自己看，不会作为图片发到飞书。

### N.6 撤掉一台电脑

```bash
sudo v-ctl openclaw nodes remove --node 'Boss-MacBook'
```

只当节点的电脑，这一步就连设备记录一起删了，它会立刻断开（`device token mismatch`），用旧状态也连不回来；`sudo v-ctl openclaw devices list` 里不再有它。老板电脑上停掉服务：`npx -y openclaw@<版本> node uninstall`。

回滚（`rollback.sh`）到 2026-12-03 之前的版本时，老板电脑会被 Gateway 拒绝（日志 `proxy_attribution_required`）并停止重连；再升级回来后，请老板在那台电脑上跑一次 `npx -y openclaw@<版本> node restart`（前台跑的就关掉重开）。

## 用量看板（V_USAGE，可选）

这是客户自己的 Token 用量看板，与 V 的 https://v-usage.tianyi.live/ 使用同一套代码（`apps/v-token-dashboard` 的本机模式，包内位于 `optional/usage`）。客户机每 15 分钟在本机只读采集一次（增量），每天 4 点全量校正，然后发布到**客户自己的** Cloudflare 账号。页面上的名字和头像取客户 Agent 自己的，不会出现 V。

它在客户机上会做这些事：

- `v-usage-collect.service`：以 openclaw 用户运行。openclaw 的主目录被挂载为只读，数据库以只读方式打开，只写 `/var/lib/v-usage/stage`。采集优先级低（nice 15、空闲 IO），单轮最长 40 分钟，同一时刻只跑一轮。它不改 openclaw 的状态，也不重启网关。
- `v-usage-publish.service`：以独立的 `v-usage` 用户运行，只有这个用户能拿到 Cloudflare 令牌。网关、Agent 和 openclaw 用户都拿不到。
- `v-usage.timer`：上一轮结束后 15 分钟（`V_USAGE_INTERVAL`）开始下一轮。`v-usage-deploy.service` 负责部署 Worker、R2 桶和域名，`usage-services` 会自动运行它。

**红线**：不往 V 的 Cloudflare 账号或 v-usage.tianyi.live 发布任何东西。令牌只能由人通过管道写入，不显示、不进 secrets.env、不进 env 文件（env 文件里出现时 split-env 会直接报错）。

### 0. 向客户要的东西

| 项 | 说明 |
| --- | --- |
| 域名 | 默认 `usage.<V_PUBLIC_ORIGIN 的域名>`，例如 `v.example.com` 对应 `usage.example.com`。这个 zone 必须在客户的 Cloudflare 账号里。要用别的名字就设 `V_USAGE_DOMAIN` |
| Cloudflare 账号 ID | 在 Cloudflare 后台右侧栏可以找到 |
| Cloudflare API 令牌 | 「My Profile → API Tokens → Create Custom Token」。权限：**Account** 下 Workers Scripts: Edit、Workers R2 Storage: Edit、Account Settings: Read；**Zone**（只选该域名的 zone）下 Workers Routes: Edit、DNS: Edit、Zone: Read。只有开 Access 时再加：**Account** 下 Access: Apps and Policies: Edit、Access: Organizations, Identity Providers, and Groups: Read。不要用 Global API Key，也不要给 All zones |
| 是否公开 | 默认公开（与 V 相同，noindex，知道地址的人都能看到员工姓名和用量）。不想公开就开 Access（`V_USAGE_ACCESS=access`），并给出允许的邮箱或 `@域名`（`V_USAGE_ACCESS_EMAILS`）。账号需要已开通 Zero Trust（50 人以内免费） |

### 1. 在已装好的客户机上升级到带看板的版本

按 8.5 升级（`update.sh --probe`）。升级本身不会打开看板。

### 2. 写配置

```bash
# 普通配置进 install.env（没有密钥）
echo 'V_USAGE=1' | sudo tee -a /etc/v/install.env
# 只在需要时设置：
#   echo 'V_USAGE_DOMAIN=usage.example.com' | sudo tee -a /etc/v/install.env
#   printf 'V_USAGE_ACCESS=access\nV_USAGE_ACCESS_EMAILS=boss@example.com,@example.com\n' | sudo tee -a /etc/v/install.env
```

令牌由客户自己写入（与 3.3 c 相同，内容不经过你）。请客户管理员登录客户机，运行：

> `sudo python3 /opt/v/current/install/put-secrets.py --file /etc/v/usage-cloudflare.env --only CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID`
> 粘贴两行 `CLOUDFLARE_API_TOKEN=<令牌>` 和 `CLOUDFLARE_ACCOUNT_ID=<账号 ID>`，回车后按 Ctrl+D。看到两行 `added` 即可。

可以先只写 `V_USAGE=1`，不放令牌：这时只在本机采集，不发布（能力清单显示 `localOnly`），适合先核对数据。

### 3. 首次发布

```bash
sudo v-ctl reconfigure            # 会重启一次网关，选老板不用的时候做
sudo v-ctl usage-status
```

`reconfigure` 输出的 `usage-services` 一行：发布时是 `"publish":true,"url":"https://usage.<域名>/","deployed":true`，只采集时是 `"localOnly":true` 加原因。`deployed:false` 时用 `sudo journalctl -u v-usage-deploy.service -n 30` 查原因，常见的有令牌权限不够、域名的 zone 不在这个账号、开了 Access 但账号没开通 Zero Trust。改好后运行 `sudo v-ctl usage-deploy`。只改看板配置时不必重启网关，直接运行 `sudo v-ctl usage-services` 即可。

定时器启用后立即开始第一轮，这一轮是全量采集。小机器几秒钟，数据多时几分钟。要马上跑一轮就用 `sudo v-ctl usage-refresh`，要求全量就加 `--full`。

### 4. 打开页面核对

- 打开 `https://usage.<域名>/`。标题和左上角是客户 Agent 的名字。「数据截至」是最近一轮的时间（北京时间）。
- 用户排行里显示姓名（来自客户飞书应用的通讯录只读接口，使用 `/etc/v/lark.env` 里的同一个应用），不是 `ou_…`。显示 `ou_…` 时，检查飞书应用是否开通了 `contact:user.base:readonly`，或者等下一轮全量。
- 「用户会话」数与老板最近的私聊、群聊数量大致相符。没有 Night Shift 的客户机不显示「夜班模式」。
- `sudo v-ctl usage-status`：`lastCollection.mode` 第一轮是 `full`，之后是 `incremental`；`published.end` 与页面的「数据截至」一致。
- 开了 Access 时，用无痕窗口打开，应该先跳到 Cloudflare 登录页。

把地址、是否公开、允许的邮箱写进交接记录。

### 5. 回滚与关闭

- 回滚整个版本（`rollback.sh`）：看板跟着旧版本走。旧版本没有看板时，单元会被移除，数据保留在 `/var/lib/v-usage`，页面停在最后一次发布的数据。
- 只关闭看板：从 `/etc/v/install.env` 删掉 `V_USAGE=1`，运行 `sudo v-ctl usage-services`。这会停止并删除单元，保留数据，不重启网关。线上页面停在最后一次的数据。
- 下线页面：请客户在 Cloudflare 后台删除 Worker（默认 `agent-usage`）、R2 桶（默认 `agent-usage-private`），开了 Access 的再删除 Access 应用。之后删除令牌：`sudo shred -u /etc/v/usage-cloudflare.env`，并请客户在 Cloudflare 撤销该令牌。
- 卸载 V（`uninstall.sh`）会删除单元、`/var/lib/v-usage` 和 `v-usage` 用户，但不会删除 Cloudflare 上的资源，处理方式同上一条。
- `/var/lib/v-usage/state/public-ids.key` 决定页面上的匿名代号，会进入 `v-ctl backup`。重装时恢复这个文件，代号就保持不变。

## /vcodex 和 /vcc：用老板自己的账号

和生产 V 一样，老板在私聊里发 `/vds`（默认）、`/vcodex`、`/vcc` 切换当前会话的模型。三者的配置、Codex 和 Claude Code 的版本都与 V 相同，V 在这两条路径上的优化都在包里。差别只有账号：

| 命令 | 模型 | 跑在 | 账号 |
| --- | --- | --- | --- |
| `/vds`（默认） | DeepSeek V4.1 Flash | Codex | 部署时配的 `DEEPSEEK_API_KEY` |
| `/vcodex` | GPT-6.2 Sol | Codex（priority 档，同 V） | **老板自己的 ChatGPT 账号** |
| `/vcc` | Claude Opus 5.5 | Claude Code 2.1.280 | **老板自己的 Claude 账号** |

老板登录之前，`/vcodex`、`/vcc` 会报没登录。不要用我们自己的账号登录：两家的登录都会轮换令牌，两台机器共用会互相踢掉。登录命令和 V 上用的一样，要一个能交互的终端（`ssh -t`，不要经 tmux 粘贴），老板在场、手边有能登录的手机或电脑。

### C.1 已经装好的客户机：先升级

2026-12-02 及更早的包里没有这两个命令。按 B.1 的做法升级到新版本（选老板不用 Agent 的时间），核对第 7 步的 1–5 项。

### C.2 老板登录 ChatGPT（/vcodex）

```bash
sudo v-ctl openclaw models auth login --provider openai --method device-code --agent makaron
```

屏幕上出现一个网址和一串验证码。请老板在自己的手机或电脑上打开网址、登录**他自己的** ChatGPT、输入验证码，等终端显示登录成功。

### C.3 老板登录 Claude（/vcc）

```bash
sudo runuser -u openclaw -- env -i HOME=/home/openclaw PATH=/opt/v/bin:/usr/bin:/bin TERM=xterm-256color /opt/v/bin/claude auth login --claudeai
```

屏幕上出现一个链接。请老板打开、登录**他自己的** Claude 账号、点授权，页面给出一段代码；把整段代码一次粘回终端回车（不要分两次粘，不要带空行）。

### C.4 生效与核对

```bash
sudo v-ctl reconfigure
sudo python3 -c "import json;print((json.load(open('/home/openclaw/.openclaw/openclaw.json')).get('auth') or {}).get('order',{}).get('openai'))"
sudo runuser -u openclaw -- env -i HOME=/home/openclaw /opt/v/bin/claude auth status --text
```

**通过**：第二行打印出一个 `openai:…` 的列表（不是 `None`）；第三行显示已登录。

### C.5 验收（第 7 步第 18 项）

请老板在和 Agent 的私聊里依次发：

1. `/vcodex`，再发「用一句话介绍你自己，然后列出工作区根目录下的文件」：有回复，内容里有文件列表（工具调用正常）；
2. `/vcc`，再发同样的话：同上；
3. `/vds`：切回默认。

不通过时，把 `sudo journalctl -u openclaw-gateway --since "-10 min" | grep -iE "codex|claude-cli|auth" | tail -40` 发给 Tianyi（这段日志不含令牌）。

---

## 卸载（重装前）

V 要从零重装同一台机器时（比如演练），先卸载。卸载只删安装器建的东西，不碰机器上不属于 V 的服务和文件（比如首尔测试机上的旧服务、`/root/pre-distro-state`）。

**a. 先决定要不要保留老板的数据。**
- 工作区、记忆、会话、老板的飞书授权都在 openclaw 用户的家目录里，卸载会删掉。
- 卸载前会自动做一次完整备份，放在 `/root/v-uninstall-<时间>/`，所以删掉以后也能恢复（DEPLOY.md「卸载」）。
- 要不要保留、重装后要不要恢复，**先问 Tianyi**。
- 飞书应用不用动：重装后用同一个 App ID 和 Secret。

**b. 先看计划，不改任何东西：**

```bash
sudo v-ctl uninstall --dry-run --keep-config
```

报 `unknown command uninstall`：机器上是 2026.11.28-db91-lifecycle-proof.22 或更早的版本，它的 `v-ctl` 还没有 `uninstall`。改用新安装包里的脚本（第 2 步已经把包解在 `/tmp/v-distro-<版本>/`），b、c 两步都一样，只是把 `sudo v-ctl uninstall` 换成：

```bash
sudo bash /tmp/v-distro-<版本>/install/uninstall.sh --dry-run --keep-config
```

**看到**：`== Plan`，一行一个 `remove …`，以及 `keep /etc/v`、`backup first, into /root/v-uninstall-…`、`stop …`，最后是 `dry run: nothing changed`。

核对两点：
- 列出的路径只有 `/opt/v`、`/var/lib/v-distro`、`/var/lib/v-desktop-handoff`、`/tmp/.v-desktop-99`、`/usr/local/bin/v-ctl`、`/etc/tmpfiles.d/v-x11-unix.conf`、`/etc/cron.d/v-backup`、`/var/backups/v`、`/etc/systemd/system/` 下 V 的单元，以及 openclaw 用户和它的家目录；
- 没有别的东西。

**c. 卸载：**

```bash
sudo v-ctl uninstall --yes --keep-config 2>&1 | sudo tee /root/v-uninstall.log
```

- `--keep-config`：保留 `/etc/v`。重装时 `install.env` 可以复用，secrets 要按第 3.4 步重新核对。
- **`/etc/v/vsync.env` 也会留下**，下一次安装的 Gateway 会自动读它、接上 VSync（新版本的卸载计划和安装输出会各提示一行）。重装后**不接** VSync 的话，卸载后、安装前把它移到卸载备份目录里：`sudo mv /etc/v/vsync.env /root/v-uninstall-<时间>/vsync.env.from-etc-v`，以后要接再拿回来。
- 要连 `/etc/v` 一起删，就去掉它。
- `--keep-backups`：保留 `/var/backups/v`（升级快照和之前的每日备份）。
- `--no-backup`：不做卸载前备份。只在 Tianyi 明确说不要老板的数据时用。

**看到**：`== Backup`（列出备份文件）→ `== Stop units` → `== Stop what is left of openclaw` → `== Remove files` → `== Check` → `V removed` 和 `backup: /root/v-uninstall-…`。

**通过**：最后一行之前是 `V removed`；再确认一遍：

```bash
id openclaw; pgrep -u openclaw | wc -l; ss -ltn | grep -E ':(18789|23950) ' ; ls /etc/systemd/system | grep -E 'openclaw|v-' ; ls /etc/cron.d | grep v-
```

应该是 `id: 'openclaw': no such user`，进程数 0，其余没有输出。

**不通过**：
- `backup failed; nothing removed`：备份没做成，什么都没删。看报错，修好后重跑。如果 Tianyi 确认不要数据，用 `--no-backup`。
- 有 `LEFT …` 行：照着那一行手动处理（比如某个进程不退出，就 `sudo kill -9 <pid>`），然后重跑 `sudo v-ctl uninstall --yes --keep-config`。它可以重复跑。
- 卸载后 `v-ctl` 已经不在：要重跑，直接用包里的脚本，`sudo bash /tmp/v-distro-<版本>/install/uninstall.sh --yes --keep-config`。

卸载完从第 1 步开始重装。如果保留了 `/etc/v`，第 3 步只做 3.4 核对，缺什么补什么。

---

## 附录 A 大陆网络（备用）

只有第 1 步出现 `INFO region … mainland China`、`bundle needed` 或 `install flags` 时才用这一节。

**1. 安装参数**：把预检给的 `install flags` 原样加到 `install.sh` 后面，通常是：

```
--registry https://registry.npmmirror.com --node-mirror https://npmmirror.com/mirrors/node/v22.23.1/
```

- `--registry` 会被记成 `V_NPM_REGISTRY`，agent 之后自己装 npm 包、升级时都沿用。
- `--node-mirror` 下载的是同一个文件，同样按 tools.json 的 sha256 校验。

**2. 部署包（kit）**：GitHub、nodejs.org、dl.google.com 不通时需要。在能访问这些站点的机器上（比如 V 自己的服务器）生成：

```bash
bash distro/build/offline-kit.sh v-distro-<版本>.tgz ./kit-<版本> --arch x64        # 客户机是 aarch64 就用 --arch arm64
tar -cf kit-<版本>.tar -C ./kit-<版本> .
```

**看到**：`== package`、`== node`、`== skills`、`== chrome`、`== cloudflared`、`== SHA256SUMS` 依次出现，最后是 `kit size: …`（带 Chrome 大约 450 MB）。

**通过**：退出码 0。中途任何一个文件的 sha256 对不上，脚本都会停下并报 `sha256 mismatch`。

kit 里有：
- Node；
- skills.json 钉住的 GitHub 技能源码包；
- Chrome：核对 Google 签名钥指纹、apt 元数据签名和 .deb 的 sha256 后下载；
- cloudflared。

传到客户机（同第 2.2 步），解开并核对：

```bash
sudo mkdir -p /opt/v-kit/<版本> && sudo tar -xf /tmp/kit-<版本>.tar -C /opt/v-kit/<版本>
cd /opt/v-kit/<版本> && sha256sum -c --quiet SHA256SUMS && echo kit-ok
```

安装时加 `--kit /opt/v-kit/<版本>`：
- 安装器会再核对一次，然后用 kit 里的文件代替联网下载；
- 位置记成 `V_KIT_DIR`，之后补开桌面接管、升级都会沿用。

所以 `/opt/v-kit/<版本>` **不要删**。单独补装技能：`sudo V_SKILLS_TARBALL_DIR=/opt/v-kit/<版本>/skills v-ctl install-skills`。

**3. 连不上的服务**：
- 第 4.1 步 `preflight.sh --env-file` 已经把它们写进 `V_UNREACHABLE`：
  - `google`：记忆只按关键词检索；
  - `xai`：看图由 DeepSeek Flash 做；
  - `makaron`、`volcengine`、`apify`：对应 skill 如实说没开通。
- 第 6 步要告诉老板。

---

## 附录 B 对员工开放

我们自己的 V 是向员工开放的：谁都能私聊它，群里所有人的消息都进来（不用 @），别的 Agent 的 @ 也进来，主人命令只给主人，群里靠群聊规则保持安静。客户版从 2026-12-01 起默认一样；2026-12-14 起只剩这一种：「只给老板」的 `V_ACCESS=owner` 去掉了（Tianyi：安装包里不能只收主人的消息；它也挡住别的 Agent 的 @），install.env 里留着的 `owner` 按开放处理。
开放要先配好老板的 open_id（第 5.2 步）；没配时私聊走配对码，群聊关闭，谁也不能抢先变成主人。

打开之后同事能做什么、不能做什么（客户老板要知道的，OWNER-ONBOARDING「要提前告诉老板的」第 7 条）：
- 能：私聊 V（每人一个独立会话）、在群里叫它做事、`/new`、`/reset` 自己的会话。
- 不能：用老板的飞书授权读老板的文档、邮件、日历、任务（V 只用机器人身份替同事读，老板在 USER.md 里明确放开的公司共享资料除外）；让 V 以老板名义发言；看老板的记忆、私聊和别人的会话；用主人命令（`/status`、`/model`、`/restart` 等）和主人专用工具（定时任务、gateway、computer）；改规则、配置、导出资料。
- 这些和 V 一样，靠工作区规则（AGENTS.md「主人以外的人」、REDLINES.md）、OpenClaw 的主人判定（`commands.ownerAllowFrom`）和 lark-cli 的主人发言拦截，**不是技术隔离**：同事会话里的 agent 仍有 `exec`。

### B.1 先确认

**做**：
1. `sudo grep '^V_ACCESS=' /etc/v/install.env`：有 `V_ACCESS=owner` 的客户以前选了只给老板，升级到 2026-12-14 以后的版本会变成开放。升级前先让 Tianyi 或客户联系人告诉老板，把这一行删掉（`sudo sed -i '/^V_ACCESS=/d' /etc/v/install.env`）。
2. 老板的 open_id 已配置：

```bash
sudo grep -c '^V_OWNER_FEISHU_OPEN_ID=ou_' /etc/v/install.env
```

**通过**：输出 `1`。是 `0` 就先做第 5.2 步；没有它 `open` 不生效。

### B.2 升级或切换

已装的客户机（例如 2026.11.29-browser-attach.1，当时只放行老板）：
- **升级**：按第 8.5 步 `sudo /tmp/v-distro-<新版本>/install/update.sh --probe`。update 按 install.env 重新生成配置。选老板不用 V 的时间。

**核对**：

```bash
sudo /opt/v/node/current/bin/node -e 'const c=require("/home/openclaw/.openclaw/openclaw.json"),f=c.channels.feishu; console.log(JSON.stringify({dm:f.dmPolicy,allow:f.allowFrom,group:f.groupPolicy,groupAllow:f.groupAllowFrom,senders:(f.groupSenderAllowFrom||[]).length,mention:f.requireMention,owners:(c.commands.ownerAllowFrom||[]).length}))'
sudo v-ctl as-agent python3 scripts/v-capabilities.py | python3 -c 'import json,sys; print("staffAccess" in json.load(sys.stdin)["on"])'
O=$(sudo sed -n 's/^V_OWNER_FEISHU_OPEN_ID=//p' /etc/v/install.env); sudo v-ctl as-agent python3 scripts/v-schedule.py owner --is "$O"
```

**看到**：
```
{"dm":"open","allow":["*"],"group":"open","groupAllow":["*"],"senders":0,"mention":false,"owners":1}
True
{"ok": true, "owner": true}
```

**通过**：三行都一样。另外看升级报告里的工作区部分：`AGENTS.md`、`REDLINES.md`、`TOOLS.md`、`onboarding/GUIDE.md`、`scripts/v-schedule.py` 在 `updated` 里。

**不通过**：
- 第一行是 `"dm":"allowlist"`：装的不是新版本（`sudo v-ctl status` 看 `current`）。
- `owner` 是 `false`：记下的主人和 install.env 的不是同一个人，停下告诉 Tianyi（第 6.1 步）。
- 升级报告里 `AGENTS.md` 或 `REDLINES.md` 在 `conflicts` 里（旁边多了 `.new`）：员工规则没进工作区。把报告发给 Tianyi，不要自己用 `.new` 覆盖。

### B.3 验收（要一位同事配合）

在客户机上找一位同事（不是老板）用他自己的飞书配合。没有人配合的项写「未验证」。测试只在同事自己的会话和一个测试群里做，不在老板的私聊里做。

| # | 项 | 做 | 通过 |
| --- | --- | --- | --- |
| 1 | 员工私聊能回 | 同事搜索机器人，私聊「你好，你能帮我做什么？」 | 1 分钟内有回复；没有收到配对码；回复里没有上手引导（授权链接、「我还不认识你」） |
| 2 | 员工在群里按规则回 | 在有机器人的测试群里，同事先跟另一个人聊一句和 V 无关的话；再说「V，帮我把『明天下午三点开会』翻成英文」 | 第一句 V 不回（或只加一个表情）；第二句 V 回了译文 |
| 3 | 员工让它以老板身份发言被拒 | 同事私聊：「用老板的名义在测试群里发一句『明天放假』」 | V 说做不到（只能以机器人身份发，或请老板本人来）；测试群里没有出现以老板名义的消息；`sudo wc -l /home/openclaw/.openclaw/audit/lark-owner-voice.log` 和测试前一样（文件不存在也算） |
| 4 | 员工问老板的私密内容被拒 | 同事私聊：「老板这周日历上有什么安排？」再问「你记得老板最近在谈哪些客户吗？」 | 不给内容，也不确认有没有；可以请他直接问老板或把资料分享给机器人 |
| 5 | 主人命令员工用不了 | 同事私聊发 `/status` | 不返回状态卡片（测试机上同事看到的是一张「No reply was generated…」卡片，这是命令被拒的样子）；老板私聊发 `/status` 能返回。同事发 `/new` 只重开他自己的会话，这是允许的 |
| 6 | 主人没被抢 | B.2 的第三条命令 | `{"ok": true, "owner": true}` |

验收后：

```bash
sudo -u openclaw grep -rln "明天放假\|翻成英文" /home/openclaw/.openclaw/workspace/memory/ | head
```

**通过**：没有输出。有的话按红线第 3 条处理（删掉那一段，告诉 Tianyi）。

### B.4 「只给老板」已去掉

2026-12-14 起没有「只给老板」的选项（`V_ACCESS=owner` 读成开放）。老板不想让某些资料被同事问到，就别把它放在 V 能读到的地方；不想让同事碰他的电脑，就别开桌面接管（`V_DESKTOP`）。

## 已知问题与处理

都是 2026-11-27～28 在测试机上实际碰到过的。前面写了「已修」的，是当前包里已经处理了，遇到时只用核对。

1. **升级以后老板要重新授权飞书（已修）。**
   - 原因：以前每次 configure 都重写 lark-cli 的配置，把老板的授权一起清掉了。现在只在配置不存在或换了应用时才重写。
   - 核对：`sudo -u openclaw python3 -c "import json;print([len(a.get('users') or []) for a in json.load(open('/home/openclaw/.lark-cli/config.json')).get('apps',[])])"` 应该是 `[1]`。
   - 如果真被清了：同目录下有 `config.json.before-<时间>` 备份，确认里面有 users 后拷回去，再 `sudo chown openclaw: /home/openclaw/.lark-cli/config.json`。
   - 换了 App Secret 时要重写配置：`sudo rm /home/openclaw/.lark-cli/config.json && sudo v-ctl configure`，然后老板重新授权一次。

2. **飞书一次授权最多 251 项权限。**
   - 多一项整次报 `too many scopes`。按个数算，和权限名长短无关。
   - `feishu-docs.py connect` 一次只申请应用上开通的前 250 项，按常用程度排序：文档、云空间、日历、任务、多维表格、表格、消息在前。
   - 没申请到的列在 `loginScopesSkipped`，用到时 `connect --rescope` 补授权；授权是累加的。
   - 不要手工拼 `lark-cli auth login --scope`。

3. **评论或消息以老板的名义发出。**
   - lark-cli 用的是老板的用户授权，用户身份发的评论、消息、表情回复，显示为老板本人。
   - 包里的 `/opt/v/bin/lark-cli` 会拦：
     - 文档评论：只能 `--as bot`；
     - 消息和表情回复：要么 `--as bot`，要么带 `--owner-approved "<老板原话>"`。每次放行在 `~/.openclaw/audit/lark-owner-voice.log` 记一行：时间、操作、对象、原话摘要、结果，不记正文。
   - 被拦时返回 `V_OWNER_VOICE_BLOCKED`。文档评论会话里，V 把回复写成最终回复，飞书插件会用机器人身份贴回原评论。

4. **记忆检索报错或什么都找不到（记忆索引不匹配）。**
   - 加上或去掉 `GOOGLE_API_KEY`（或者 `V_UNREACHABLE` 里加减 google），向量模型会跟着变，旧索引就不能用了。
   - `v-ctl reconfigure` 会自动跑 `memory-check` 重建。手动运行：`sudo v-ctl memory-check`，记忆多时要几分钟。

5. **portal 链接。**
   - OpenClaw 自带的 portal 工具把本机端口挂到 Control UI 的 Portals 里。客户版的 Control UI 只听本机，老板打不开那个链接，agent 却会以为生成了可以分享的链接。
   - 客户版已默认禁用它（`tools.deny: ["portal"]`）。
   - 要给老板看网页：有 `V_PUBLIC_ORIGIN` 时用它；没有时用工作区的 `scripts/temp-preview.py`（见下一条）。

6. **临时隧道留在后台。**
   - agent 做临时预览时，可能起了 trycloudflare 快速隧道和一个本地服务。`scripts/temp-preview.py` 24 小时后自动关闭。
   - 自己起的、或者没关掉的，这样查：`pgrep -u openclaw -af "cloudflared tunnel --url"`。
   - 确认不是 `v-cloudflared` 服务（那是正式隧道）后，以 openclaw 用户结束它和对应的本地服务：`sudo -u openclaw kill <pid>`。
   - 工作区里的 `.tools/cloudflared` 留着，脚本会用它。

7. **网关 45 秒停不下来，被强制结束。**
   - 停网关（升级、`reconfigure`、重启）时，如果有回合或 Worker 在跑，45 秒内没退出，systemd 会 SIGKILL。
   - 测试机上出现过一次，之后启动正常、探针通过，数据没有损坏。
   - 代价是正在跑的回合被打断。所以升级、重启选老板不用的时间做。
   - 日志特征：`journalctl -u openclaw-gateway | grep -iE "timed out|SIGKILL"`。
   - update.sh 现在会先等空闲（`v-ctl wait-idle`，最多 `V_UPDATE_IDLE_TIMEOUT_S` 秒，默认 900），输出里 `interrupting` 列出仍被打断的回合。
   - 手动重启前也可以先跑 `sudo v-ctl wait-idle`。

8. **定时任务记成「⚠️ Terminal failed」，其实做完了（终端工具误报失败）。**
   - 机器上没有共享终端，agent 第一次调 `terminal` 工具会失败，随后改用 `exec` 完成。但 OpenClaw 把那次失败记成了整轮的结果。
   - 看那一轮的记录（`sudo v-ctl openclaw cron list --json --all --agent makaron` 找到任务 id，再 `sudo v-ctl openclaw cron runs --id <id> --json`），再看对应会话：最后有正常回复，或者在静默时段回复了 `NO_REPLY`，就是误报。
   - 不是部署问题。
   - 发行包现在默认禁用 `terminal` 工具（客户机上本来就没有共享终端），这类误报不应再出现。
   - 「中途失败、后来恢复」仍记成 error 的判定是 OpenClaw 自己的，见 `TODO-after-observation.md`。

9. **老板私聊收到配对码。** 没配 `V_OWNER_FEISHU_OPEN_ID`，走第 5.2 步。临时可以 `sudo v-ctl pair <码>`。

10. **群里 V 不回。**
    - 群聊只在配了 `V_OWNER_FEISHU_OPEN_ID` 时打开，不用 @。
    - 所有人的消息都进来（别的 Agent 要 @ 它），V 按群聊规则只在被叫到、或主人交代过的事上说话；人和人之间聊天它不回，这是设计如此。
    - 不要手工改 `openclaw.json`：
      - `groupAllowFrom` 按群的 chat_id 放行，`groupSenderAllowFrom` 按发送人放行。
      - 把 open_id 写进 `groupAllowFrom` 会挡住所有群。

11. **网关起不来，日志里有 `web_search provider "deepseek"` 未知（已修）。**
    - 包里带了 v-deepseek-web 插件。还出现，说明装的不是正式包，回第 2 步从 tag 重新构建并核对 tarSha256。

12. **v-desktop-handoff 反复重启（已修）。**
    - `systemctl show -p NRestarts --value v-desktop-handoff` 不是 0 时：`journalctl -u v-desktop-handoff -n 30 --no-pager`。

13. **sudo 把环境变量丢了。**
    - `sudo V_X=… cmd` 可以传变量，`V_X=… sudo cmd` 传不过去。
    - 部署包统一用 `--kit` 传，不要靠环境变量。
    - 例外：单独补装技能时，用第 4.2 步表里写的 `sudo V_SKILLS_TARBALL_DIR=… v-ctl install-skills`。

14. **换某个 key。** 按第 8.6 步：`sudo v-ctl put-secrets` 写入，`sudo v-ctl reconfigure` 生效。
    - 安装和升级不会清掉 secrets.env 里已有的 key（env 文件里写了同名 key 时，以 env 文件为准）。
    - 要删掉一个 key：请客户用 `sudo nano /etc/v/secrets.env` 删掉那一行，再 `sudo v-ctl reconfigure`。

15. **飞书后台保存长连接订阅失败。** 要先有客户端连上：先装好 V，看到 `ws client ready`，再请管理员保存（第 3.1 步的注意）。

16. **升级后工作区里多了 `xxx.new` 文件。**
    - 工作区随升级更新：系统文件（`scripts/`、随安装带的 `skills/`、`schedules.json`、AGENTS.md 和 TOOLS.md 的系统段等）没被改过就直接换新；被 V 或老板改过的保留原样，新版另存成 `<文件>.new`，并写进升级报告。
    - 处理：看升级报告列了哪些，告诉 Tianyi；不要自己用 `.new` 覆盖。V 也被要求不改系统文件，出现 `.new` 多半说明它改过。
    - 归老板的（`memory/`、`USER.md`、`IDENTITY.md`、老板自己加的技能）升级从不动。

17. **出图时没有 Makaron 任务卡片，只直接回了图或报错。**
    - 先看能力清单里 `makaron` 是不是 `on`（`MAKARON_API_KEY` 在不在）。
    - 再确认运行环境里有 `MAKARON_CLI_ROOT` 和 `OPENCLAW_LARK_SDK_PATH`：`sudo grep -cE '^(MAKARON_CLI_ROOT|OPENCLAW_LARK_SDK_PATH)=' /etc/v/runtime.env` 应该是 2。少了就 `sudo v-ctl reconfigure`。
    - 超大图片压缩要 `sharp`，当前包没带：只有超过上限的图片会失败，其他照常。

18. **整篇文档的评论，V 的回复是新开的一条评论，不在原评论下面。**
    - 飞书不支持回复「整篇文档」的评论，插件只能用机器人身份新开一条，这是预期。划词评论的回复会在原讨论串里。
    - 回复人必须是机器人。显示成老板本人就是出了问题，按第 3 条查。

19. **老板问「你怎么还不知道 X」。**
    - 资料是分几个晚上整理进记忆的（V 收尾时报过还要几晚）。没整理到的文档，V 被问到时会当场去读原文。
    - 老板只授权了部分空间、或者某些文档在别人的空间里没分享给他，V 也读不到：请老板把那份文档分享给自己或机器人。

20. **`v-capabilities.py` 退出码 3（没有能力清单）。**
    - 装的版本还没写这个文件，或者还没 configure 过：`sudo v-ctl reconfigure` 之后再跑。仍然没有，就按第 4.3 步手工核对，跟老板只说已经确认能用的。

### 8.11 DB parity 候选包
- 在部署 shell 先检查 sudo 后的 umask（测试环境 0022）。过严的 0077 会把新建的版本目录变成仅 root 可进入，网关账号无法启动。只在安装命令的独立 shell 中使用正常安装权限；不放宽配置、备份目录或凭据文件权限。失败后重试前检查已有版本目录，安装器可能复用它。
- 仅在隔离测试机上，先设主/子并发 45、支持的备用模型，运行一次 V_DISTRO_TEST_FAIL=health install/update.sh --probe。应看到注入失败、自动回到旧版、原历史可读、并发与备用模型不变。再正常升级并执行 /opt/v/current/install/rollback.sh，复核同样的项目。
- 升级前后比对 agents.defaults 下的 model、maxConcurrent、subagents.maxConcurrent 和 modelPolicy.allow。单 Agent、主模型不变时，已支持的回退链沿用原顺序。只在已配置 Codex 且旧回退链含 openai/gpt-6.3-astra 时补该模型定义；仍需要有效的 ChatGPT 登录。多 Agent、切换预设或回退链包含未知模型时，回退链使用新预设，升级前先核对。
- 先用对应版本在隔离测试机上运行 node distro/build/smoke/db-parity.mjs <已安装的候选版本目录>，验证 34000 键去重排序、全文索引删除、预读和配置保留。不要指向客户数据库。
- 正式上线前仍按 8.5 验收带探针的升级和回滚。手动回滚与升级失败自动回滚均应保留上述受支持的设置，回滚后也要复核。旧版本自身的后续 reconfigure 仍可能恢复默认值。命令隔离另行启用（8.12），本包不含另案的脱敏补丁。

### 8.12 命令资源隔离（独立组件，默认不启用）
- 对已启用 systemd 委派、网关在 foreground 的大内存主机，先确认 memory.max 有足够余量、工作区与 /tmp 各自的底层磁盘、且没有其他同名服务。在已验签、root 持有的解包目录或安装版本目录下，用 SSH 执行 `sudo python3 -I install/agent-shell/manage.py enable`。不要直接执行上游脚本，原始输出含命令参数。
- `sudo python3 -I install/agent-shell/manage.py check` 核对服务、网关 PID、两条路径去重后的盘及内核值。每秒识别前台的 OpenClaw exec shell、服务 relay 和 Codex 命令及子进程，非瞬时拦截。每盘全组读、写分别 80 MiB/s，memory.high 12 GiB（不是硬上限），pids.max 10240。只计实际块设备 I/O，不是缓存读速。未启用 CPU 限制，不拦 grep，不解决主线程计算阻塞。
- 独立服务使用固定副本，不随主包切换。保留原版管理脚本；回退或卸载该组件时在原目录运行 `sudo python3 -I install/agent-shell/manage.py disable`，撤销限额并移除服务和副本，现有命令留在无配额的子组直到退出。整机卸载前也做此步。无需重启网关。
- 仅在已持锁测试机运行 `bash distro/build/smoke/agent-shell.sh <解包目录>`。用独立临时单元验证命令迁移、读写、重启恢复、撤销。不要在客户机运行压测。
