# 更新安装包（v-distro）

给维护安装包的人看：从客户报问题、改代码，到给部署方一条能照着做的升级说明。
到客户机上怎么装、怎么升级、怎么验收，看 [RUNBOOK.md](RUNBOOK.md)。包的接口看 [CONTRACT.md](CONTRACT.md)，测试机上做过的每一版看 [README.md](README.md) 的「验收记录」。

## 原则

1. **对齐 V，不出新功能。** 包里装的都是 V 已经有的东西：来自 `captured-store` 的字节，或者和 V 同字节的脚本。客户要的新能力，先在 V 上做出来（VLab → promote-to-v），再进包。安装器自己的修复（安装、升级、回滚、权限）不受这条限制。
2. **不能丢客户的东西。** 工作区、数据库、技能、`/etc/v/install.env` 里的设置（尤其是 Gemini 中转 `V_GEMINI_BASE_URL`）、`secrets.env` 都不能丢。升级任何一步失败，都必须自动回到旧版本和停机前的快照。
3. **密钥不出现在任何地方。** git、日志、群消息、URL、文档里都不能有。要核对密钥时，只看有没有、几行、文件权限。
4. **不在客户机上试。** 复现和验证都在测试机上做。客户机上不手改配置，下次 reconfigure 会把手改的覆盖掉。
5. **修复包只修报上来的那几处。** 顺手的改动另开一版。
6. **不在工作站上起 Gateway、跑 Docker。** 2026-11-27 这样做拖死过一台 Mac。

## 1. 先在测试机上复现

客户报的问题，先在测试机上用客户当前的版本、模拟客户当时的状态，复现出同样的输出，再动手改。复现不了的，在 PR 里写清楚，并写明这处靠什么验证（比如只有单元测试）。

**测试机**：首尔，SSH 别名 `v-distro-test`，用户 root，单独一台，可以随便装、随便回滚。

- 用之前先加锁：`ssh v-distro-test 'mkdir /root/distro-test.lock'`。失败说明别人在用，等对方用完。
- 用完：`ssh v-distro-test 'rmdir /root/distro-test.lock'`。
- `sudo v-ctl status` 的 `current` 是测试机当前装的版本，要先放到客户当前的版本上：用 `rollback.sh`，或者用 `update.sh` 升到那一版。
- 测试数据自己建、自己删：临时写进 `install.env` 的设置、后台写文件的进程、测试节点、临时隧道都算。最后测试机停在哪个版本，写进记录。

**模拟客户状态的例子**（都出过事）：

| 客户状态 | 怎么在测试机上造出来 |
| --- | --- |
| Agent 有后台任务，一直在写工作区 | 起一个只在网关运行时每秒往 `workspace/state/<名字>.log` 追加一行的进程 |
| 用了 Gemini 中转 | `install.env` 写 `V_UNREACHABLE=google` 和 `V_GEMINI_BASE_URL=<任一可用的 v1beta 地址>` |
| 预装了 nginx，但从没启动过 | 把 `/var/lib/nginx` 换成空目录 |
| `secrets.env` 里有 Agent 自己的令牌 | 写一个假的同名 key，测完删掉 |

## 2. 改代码

从 `origin/dev` 开分支，例如 `<前缀>/distro-<主题>`。各部分在哪：

| 改什么 | 文件 |
| --- | --- |
| 升级的步骤和顺序 | `install/update.sh` |
| 回滚 | `install/rollback.sh` |
| 指纹比对、各种 `v-ctl` 子命令 | `install/lib/vctl.mjs` |
| sudo、`v-self-restart` 包装 | `install/lib/agent-admin.mjs` |
| `openclaw.json` 生成器 | `install/config/openclaw-config.mjs` |
| 打包 | `build/build.mjs`、`runtime/components.json` |
| 工作区（B 线） | `workspace/payload/**` |

每个修复都要配一个测试，场景就是出事的那个。跑：

```bash
node --test distro/build/build.test.mjs distro/install/lib/*.test.mjs distro/install/config/openclaw-config.test.mjs
node --test distro/workspace/tests/*.test.mjs        # 改了工作区时
```

文档跟着改：

- 包的接口或语义变了：在 `CONTRACT.md` 的「变更记录」里加一行。
- 客户升级的步骤或验收变了：在 `RUNBOOK.md` 第 8 步加一节，例如 8.5b、8.7。
- `README.md` 的验收记录，等正式版做完再写（第 5 步）。

## 3. 候选包（rc）

提交并推上 GitHub。`release-build.sh` 只从 GitHub 拉。然后用这个提交构建候选包，版本号用 `.rcN`：

```bash
bash distro/build/release-build.sh --commit <sha> --version <YYYY.MM.DD>-<主题>.rc1 \
  --expect-tar 0000000000000000000000000000000000000000000000000000000000000000
```

候选包还没有批准的 sha，所以 `--expect-tar` 填 64 个 0。脚本会打出 `file …`、`tarSha256 …`、`tgzSha256 …`，最后报 `MISMATCH` 并以退出码 1 结束，这是正常的，包已经生成在 `--out` 目录里（默认 `~/distro-build/out`）。

如果镜像克隆（默认 `~/distro-build/v-openclaw-platform.git`）报 fetch 失败，多半是丢了 `origin`。换一个新目录，传给 `--repo`，让它重新 `clone --mirror`。

## 4. 在测试机上验证候选包

```bash
distro/build/smoke/smoke.sh v-distro-test update <候选.tgz>      # 从客户当前版本升级
distro/build/smoke/smoke.sh v-distro-test rollback               # 回滚
```

**升级要看到**：

- 退出码 0，最后一行是 `Updated <旧> -> <新>`。
- 两行 `fingerprint-compare` 都是 `"ok":true`。第一行在网关启动前，是完整比对。第二行带 `"running":true`，只查数据库，Agent 自己改的文件列在 `changedWhileRunning` 里。
- 这一版要修的那处，用客户的说法验证一遍。比如在飞书私聊测试 Agent，让它照客户那样做一次。
- Gemini 中转：`grep -c '^V_GEMINI_BASE_URL=' /etc/v/install.env` 是 1，`sudo v-ctl memory-check` 是 `"ok":true`。
- 技能数和升级前一样：`sudo -u openclaw ls ~openclaw/.openclaw/skills | wc -l`。

**回滚要看到**：最后一行是 `rolled back to <旧>`。

修复包还要多一步：**用客户上次失败的那个包，在同样的状态下复现失败**，证明测试场景是对的。再用新包通过。

## 5. PR、正式版、记录

1. **PR 到 `dev`**。写清楚：客户报了什么、原因、测试机上怎么复现的、候选包的结果。CI 过了以后，由 Tianyi（或他指定的会话）审核并合并。
2. **打 tag**：在合并后的 `dev` 提交上打 `distro-<YYYY.MM.DD>-<主题>.<n>`，然后推送。同一天同一主题，第二版就是 `.2`。这个提交里的 `distro/release.json` 写的是 V release 名和 `capturedStore`。V 的 release 变了，要先在 PR 里改这个文件。
3. **从 tag 构建正式包**：先用 64 个 0 构建一次，拿到 tarSha256；再用这个值构建一次，看到 `tarSha256 OK`。两次一致，才说明可以复现。
4. **测试机上再走一遍**：用正式包，从客户当前版本 `update.sh --probe`，第 4 步要看到的那几项都要通过。
5. **写记录**：在 `README.md` 的「验收记录」最上面加一节，标题写正式版的 tag、日期和时间（CST）、dev 提交和 PR 号。内容写原因、复现、验证结果、tarSha256，以及你这次构建出来的 tgzSha256，并注明别的机器构建出的 tgz 可能不同。这一节可以单独提一个文档 PR。

**sha256 只批准 tar 的。** 外面那层 gzip 在不同 zlib 下字节不同：同一个 tag，Mac 和 V 的主机构建出来的 tgz 就不一样。部署方在自己的主机上构建，核对 tarSha256。传到客户机以后，核对的是自己这次构建打出来的 tgzSha256。

## 6. 给部署方的升级说明

正式版做完，给部署方（通常是 V）写一条升级说明。参照这个结构，每一段都要有：

1. **为什么**：客户遇到了什么、原因是什么、这一版改了什么。上一版出过事的，说明测试机上复现了，而且新包通过了。
2. **包**：tag 和 tarSha256。不写 tgz 的 sha256，写明以部署方自己构建出来的为准。说明这一版和上一版比多了什么。
3. **升级前**：
   - 客户机的 `current` 应该是哪一版，不是就先停下。
   - 先记下技能数。
   - 选 Agent 空闲的时候做。
4. **步骤**：
   - 构建：`curl` 拿 tag 里的 `release-build.sh`，`--tag … --expect-tar …`。
   - 传包，在客户机上核对 tgz 的 sha256。
   - 升级：`update.sh --probe 2>&1 | sudo tee /root/v-update-<版本>.log`。
   - 写清楚通过时看到什么、不通过时怎么办：update 会自己回滚；把日志最后 40 行发回来，不要试第二次。
5. **不能丢的**：Gemini 中转的两项核对，以及这一版有关的客户设置。
6. **验收**：逐项写命令和要看到的结果。需要在飞书里跟 Agent 说话的项，写明在哪里、对谁、说哪句话。
7. **做完以后**：把结果和 `sudo v-ctl status` 发到群里，不贴任何 key 的值。出问题用 `sudo /opt/v/current/install/rollback.sh` 回滚，不在客户机上手改。

部署方是你自己时，也按这个顺序来：第 5 步正式包在测试机上通过以后，才动客户机。

## 踩过的坑

| 日期 | 现象 | 原因和现在的做法 |
| --- | --- | --- |
| 2026-12-08 | 升级时健康和探针都过了，最后的数据比对报 11 个文件变了，整次回滚（车脉） | 比对放在网关启动之后，Agent 的后台任务一起来就写工作区。现在完整比对在启动前做，启动后只查数据库 |
| 2026-12-08 | 测试机上重装同一版本，报 `files not in the package manifest` | 包里的 Python 在 `runtime/ops/` 留下了 `__pycache__`。现在包里的 Python 一律用 `python3 -B` 跑 |
| 2026-12-08 | 部署方构建出的 tgz 和说明里的对不上 | gzip 因 zlib 而不同。只批准 tarSha256 |
| 2026-12-07 | 47 个技能都装失败并消失，报 `EXDEV … rename '/tmp/…'` | 客户的 home 挂在数据盘上，和 `/tmp` 不在同一块盘；旧做法先删旧目录再 rename，跨盘一失败技能就没了。现在新的先拷到目标旁边，放好以后才删旧的（`install/lib/skills.mjs`）。测试机两者在同一块盘，复现不了，只有单元测试 |
| 2026-12-07 | Agent 有了 sudo 也提不了权 | 网关单元是 `NoNewPrivileges=true`。现在和 V 的 drop-in 一样，改成 `false` |
| 2026-12-07 | Agent 在自己的对话里跑 reconfigure，把自己掐断了 | 现在会以退出码 3 拒绝，提示用 `sudo v-self-restart --while-stopped "<命令>"` |
| 2026-12-03 | V Browser 的 CDP 门面起不来，报 `/var/lib/nginx/fastcgi` 只读 | 机器预装了 nginx 但从没启动过，加上 `ProtectSystem=strict`。现在 nginx 的临时目录放在服务自己的运行目录里 |
| 2026-12-03 | Gemini 中转靠手打补丁，升级就丢 | 改成正式设置 `V_GEMINI_BASE_URL`。每份升级说明都要核对它 |
