# V 系统盘大目录挪到数据盘：盘点与方案（2026-12-02）

状态：第一批（D 类删除 + 模型缓存、output-alt、workspace/tmp 三项在线迁移）已于 2026-12-02 执行完，见文末「执行记录」。第二批（Codex rollout 9–11 月、work 7 天门槛、7 个冷目录）2026-12-14 手工执行，之后转成 git 里的规则，见「执行记录（2026-12-14 CST）」。其余待 Tianyi 批准。

数据来源：2026-12-02 20:30–21:00 CST 在 V 上只读测得。`df`/`findmnt`/`sar`；对具体目录做 `ionice -c3 nice -n19 du -xsh`，深度一到两层；用 `find -mtime -7` 统计 7 天新增；读一遍 `/proc/*/{fd,cwd,maps}`，看谁打开了哪个目录；参考 `/var/lib/v-storage-flow/history.jsonl`。G 指 GiB。

相关：[v-storage-tiering-plan.md](v-storage-tiering-plan.md)（11-27 分层方案，第 3 节第 3、4 类已提出用 bind 挂载搬 Codex rollout 和遗留会话）、[v-disk-governance.md](v-disk-governance.md)。

---

## 0. 结论

1. **系统盘剩 19G（97%）**，近 5 天可用空间 65→58→62→31→17G，每天净降 5–14G。按这个速度，一到两天就会写满。
2. **能挪的约 253G**：在线挪 212G，停机挪 41G。另有 5.1G 可以直接删，是 V 的 agent 复制到 `/tmp` 的库副本，今天 18:54 又出现了一次。全部做完后，系统盘可用约 **270G**（约 49% 已用），每天的增长从 5–14G 降到约 2–3G，剩下的主要是在线库自身的增长。
3. **一律用 bind 挂载，不用软链**。原因见第 2 节：OpenClaw 读附件的代码默认拒绝软链（`fs-safe` 的 `symlinks: "reject"`），11-18 也实测过。bind 挂载后原路径不变，`realpath` 不变，附件校验、tmpfiles 规则、现有软链和配置都不用改。
4. **在线库不挪**：makaron 会话库 54G，Codex 的 `thread_history`/`state` 17G。数据盘延迟明显更差：sar 显示 vdb 平均 await 1.3–3.9 ms，峰值 37–179 ms；vda 是 0.7–0.9 ms 和 3–22 ms。Gateway 主线程同步读这些库，挪过去会直接拖慢首字。
5. **数据盘已经到自动扩容上限 1200GiB**。挪完后剩约 510G，按 12–15G/天的毛增长算，大约 35–40 天到 85%。到时要么提高上限，要么依靠 v-archive 往 COS 排。需要 Tianyi 定上限。
6. **挪过去的数据就不在每日系统盘镜像里了**。第 5 节给出替代方案（restic → COS），建议和迁移一起上线。

---

## 1. 盘点（系统盘 /dev/vda2，532G，已用 491G）

| # | 目录 | 大小 | 7 天新增 | 谁在写 | 现在谁打开着 | 在用库 |
|---|---|---|---|---|---|---|
| 1 | `workspace/work`（makaron workspace，下同） | **82G**，18 万文件；另有 2600 个软链指向数据盘 `work-archive` | 27.8G | agent 的 exec、cron 脚本（如 `work/tiance-ads-*/watch_approval.sh`） | 1 个 cron bash | 否 |
| 2 | `workspace/tmp` | **30G** | 19.2G | agent 的临时文件（视频、解压、构建） | 无 | 否 |
| 3 | `workspace/media` | 14G | 1.5G | agent 的媒体产出，是附件来源 | 无 | 否 |
| 4 | `/srv/openclaw-data/output-alt`（`workspace/output` 软链到这里） | 29G | 10.6G | 渲染成片；v-archive 会把 30 天以上的移到数据盘 | 无 | 否 |
| 5 | `/srv/openclaw-data/disk/openclaw-storage` | 23G，9.8 万文件 | 约 0 | 5–6 月存量；workspace 的 `artifacts` 等软链指向这里。**里面嵌套一个 bind 挂载**（`cold-migrated-2/openclaw/backups`） | 无 | 否 |
| 6 | `~/.openclaw/media`（入站附件） | 11G | 1.6G | Gateway 收消息时写入；v-archive 把 30 天以上的移到 COS | 无 | 否 |
| 7 | `~/.openclaw/agents/makaron/sessions`（迁 SQLite 前的遗留会话） | 14G，2.5 万文件 | 25 个小文件 | Gateway 会话维护写 `*.deleted.*.zst` 归档 | 无 | 否 |
| 8 | `~/.cache/huggingface` | 8.7G | 约 0 | whisper/rembg 等模型缓存 | 无 | 否 |
| 9 | `codex-home/sessions`（Codex rollout） | **34G**（11 月 25G、12 月 3G） | 每天 0.2–2.3G | Codex app-server（Gateway 的子进程）追加写 | **3 个 codex 进程持有 16 个 rollout 文件**，其中有 11-27 的旧线程 | 否（jsonl，但一直在追加写） |
| 10 | `~/.openclaw/agents/v-codex` | 7.2G | 0（10/22 起无写入） | — | **Gateway 打开着它的会话库和 WAL** | **是**（闲置） |
| — | `~/.openclaw/agents/makaron/agent/openclaw-agent.sqlite` | 54G | 每天 +1.3G | Gateway、worker、memory-indexer、vector-pin | 5 个进程 | **是，热** |
| — | `codex-home/thread_history_1.sqlite` + `state_5.sqlite` | 12G + 4.7G | 每天约 +0.7G | Codex app-server | 3 个进程 | **是，热** |
| — | `/tmp` | 28G | — | agent 的构建和部署目录，以及**两份库副本**（见第 6 节） | — | — |
| — | 其他：`~/.openclaw/browser` 7.7G、`/var/lib/v-voice-candidates` 7.1G、`~/.local` 7G、`~/src` 6.8G、`/opt` 8.5G、`/usr` 8.3G、swap 10G、`/var/log` 5G | — | — | — | — | — |

数据盘 `/dev/vdb`：1.2T（ext4 1181G），已用约 395G，可用约 763G。已有的 bind 挂载都写在 `/etc/fstab` 里（`bind,nofail,x-systemd.requires-mounts-for=/srv/openclaw-data/disk1`），`v-storage-governance` 每天按 `mappings` 校验一遍。

两份 OpenClaw 配置（`~/.openclaw/openclaw.json` 和 `experiments/agent-worker-isolation-v1/worker-openclaw.json`）都没有设置 `tools.fs`、`media`、`attachments`、`session.store`。各 agent 的 workspace 和 agentDir 都写的是原路径。bind 挂载不改路径，所以**两份配置都不用改**。

---

## 2. 为什么用 bind 挂载

- `core/dist/fs-safe-Cdu9fYG_.js` 读附件时默认 `symlinks: "reject"`，只有显式设置 `allowSymlinkTargetWithinRoot` 才会跟随，而且只跟随到根目录以内。11-18 迁移已交付成品时实测：软链过去的文件发不出原生附件，改用只读 bind（`.delivered-on-disk1-20261118`）后，9 个代表文件都能通过生产读取器。
- bind 挂载点用 `lstat` 看是普通目录，`realpath` 仍是原路径。Codex 列线程、tmpfiles 按路径匹配的规则、v-archive 的路径白名单、`work` 里现有的绝对软链，都不受影响。
- 风险在于：数据盘挂不上时，原路径会变成系统盘上的空目录，程序会把数据悄悄写到下面。处理办法是：切换后把系统盘上的挂载点留成空目录并设 `chattr +i`，没挂上时写入会直接报错，不会落到系统盘。另外把每个挂载加进 governance 的 `mappings`，每天校验一遍。

---

## 3. 方案（按批分组）

### A. 可以在线挪（不停 Gateway），共约 212G

| 顺序 | 项 | 大小 | 说明 |
|---|---|---|---|
| A1 | `~/.cache/huggingface` | 8.7G | 可以重新下载，用来演练流程 |
| A2 | `/srv/openclaw-data/output-alt` | 29G | 涉及附件，切换后实发一次附件 |
| A3 | `workspace/tmp` | 30G | 草稿区；`cmBM:14d` 规则按路径匹配，挂载后照样生效 |
| A4 | `workspace/media` | 14G | 涉及附件 |
| A5 | `~/.openclaw/media` | 11G | 入站附件，Gateway 会写；切换后发一张图给 V，让它读出来 |
| A6 | `agents/makaron/sessions` | 14G | Gateway 偶尔写归档；按需读 |
| A7 | `workspace/work` | 82G | 最大，也最活跃；放在 A1–A6 都验证通过之后，选低峰做 |
| A8 | `/srv/openclaw-data/disk/openclaw-storage` | 23G | 有嵌套挂载：先卸下 backups 挂载，挂上新目录，再把 backups 挂回去，backups 不可用约 1 秒 |

每一项的做法相同，由脚本 `scripts/v-storage/bind_migrate.py` 执行（进 git，带 `--dry-run`，用 transient unit 跑，防止 ssh 断开）：

1. 预检：数据盘可用空间至少是该项大小的 2 倍；记录属主、权限、ACL、xattr 和 `lsattr` 保护位（`work` 里有 1154 个 `+i` 文件）；有 `..` 相对软链的列出来（bind 不改路径，所以不受影响，只做记录）。
2. 在线复制，分两轮：`ionice -c3 nice -n19 rsync -aHAX --numeric-ids` 到 `/srv/openclaw-data/disk1/openclaw/t0/<名字>`，第二轮加 `--delete`。完成后把 `+i`/`+a` 保护位补到副本上。
3. 冻结检查：读一遍 `/proc/*/{fd,cwd,maps}`。有长期持有者的不切换，等它退出，最多重试 N 次后放弃；短命的 cron/shell 等它结束。
4. 切换，在一条脚本里连续完成，耗时几秒：
   - 最后一轮 `rsync --delete`；
   - `mv 原路径 /var/lib/v-t0-trash/<日期>/<名字>`，同盘改名，原子操作；
   - `mkdir 原路径` 并恢复属主和权限；
   - `mount --bind 新目录 原路径`；
   - 往 `/etc/fstab` 追加一行（先备份）。
5. 切换后对账：把旧目录（trash）和新目录再比一次 `rsync -n --itemize-changes`。切换那几秒里写进旧目录的文件补拷过去。如果还有进程的 cwd 或 fd 落在旧目录，列出来，等它退出后再对账一次。
6. 核对：文件数、字节数、软链数、抽样 sha256 都要一致，`stat` 显示原路径的设备号是 vdb。
7. 功能验证（第 4 节）。不通过就自动回滚。
8. 回滚（`--rollback <名字>`）：先把切换后在新目录里写的内容 `rsync` 回 trash，然后 `umount`，删掉 fstab 那一行，`rmdir` 原路径，把 trash 改名回原路径。
9. 删除旧副本，分两步：trash 放在 `/var/lib/v-t0-trash/`（root 700，agent 看不到），保留时间按项定（见第 7 节），**删除前问 Tianyi**。trash 在删除前仍在系统盘上，也就仍在每日镜像里。

### B. 要停 Gateway 挪：一次窗口，共约 41G

| 项 | 大小 | 为什么要停 |
|---|---|---|
| B1 `codex-home/sessions` | 34G | Codex app-server 一直开着 rollout 文件追加写，旧线程恢复时也会写回旧文件。在线切换的话，切换后的追加会写到旧 inode 上丢掉 |
| B2 `agents/v-codex` | 7.2G | Gateway 打开着它的会话库，含 WAL（虽然 10/22 起没有写入） |

做法：

- 窗口之前在线把数据复制好，两轮 rsync。
- 窗口内只做最后一轮增量和切换，预计 30–60 秒：`sudo v-self-restart --while-stopped "/opt/v-storage/bind_migrate.py --cutover codex-sessions,v-codex" --idle-timeout 600 --if-busy abort`。
- 脚本里任一步失败，就自动 umount 并改名还原，然后让 Gateway 照常启动。
- **重启主 Gateway 前要先问 Tianyi**，时间也由 Tianyi 定。

### C. 不建议挪

| 项 | 原因 |
|---|---|
| makaron 会话库 54G、Codex `thread_history`/`state` 17G、`~/.openclaw/state`、记忆库 | 热库，Gateway 主线程同步读；数据盘延迟峰值是系统盘的 8–10 倍。源头减量另开一条线 |
| `~/.openclaw/browser` 7.7G | 带登录态，Chrome 有 singleton 锁；收益小 |
| workspace 根目录（AGENTS.md、SOUL.md、memory、skills、`.git`） | 每轮都同步读，体积小 |
| `/opt`、`/usr`、swap | 运行时 |

### D. 直接删除（另批，不算迁移）

| 项 | 大小 | 依据 |
|---|---|---|
| `/tmp/makaron-agent-copy.sqlite` | 3.7G | 今天 18:54 V 的 agent 发起整库复制留下的半截副本。现在不再增长，没有进程打开它。这是**第 5 次** |
| `/tmp/oc-state.db` | 1.4G | 11-30 23:34 留下的库副本，没有进程打开它 |

---

## 4. 功能验证（每项都做，不能只看服务状态）

- 通用：`systemctl is-active openclaw-gateway`，Gateway RPC `health`，原路径的 `stat` 设备号是 vdb，`findmnt` 能看到挂载，以 openclaw 用户能读写。
- 附件类（A2、A3、A4、A7）：
  - 在新挂载的路径下，挑代表文件（图片、视频、pdf、html），用生产 dist 的 `loadWebMediaRaw`（`web-media-BGCgwB8q.js` 导出为 `r`）以 openclaw 用户实际读一遍。切换前后结果必须一致。
  - 再在 Tianyi 指定的私聊里让 V 发一个该目录下的文件。这一步要发消息，请 Tianyi 同意。
- A5 入站媒体：Tianyi 发一张图，让 V 描述图里的内容，确认新文件写进了 vdb。
- A6、B2 会话：用 `sessions.get` 读一个旧会话。
- B1 Codex：`/vcodex` 新开一轮；再恢复一个旧线程（比如 11 月的），确认 rollout 追加写在 vdb 上。
- 记忆：`memory_search` 跑一次。库不挪，这一步只是回归检查。
- **事前验证**：在 VLab 上用 `unshare --user --map-root-user --mount`，不用 root，做一个 bind 挂载的目录和一个软链目录，各调一次 dist 的 `loadWebMediaRaw`。预期软链被拒、bind 通过。这一步先于 A2 做。

---

## 5. 备份：数据盘不在每日镜像里

- 现状：`v-daily-image.timer` 只给系统盘做镜像，保留 3 份。数据盘没有任何备份：没有备份点，也没有快照。挪过去以后，work（进行中的客户项目）、Codex rollout、入站媒体都会失去镜像保护。
- trash 保留期间，旧副本还在系统盘上，因此还在镜像里。真正失去保护是从删除 trash 开始。
- **建议**：用 restic（Ubuntu 官方包 0.16.4）每晚把挪过去的目录增量备份到现有 COS 桶的 `backup/` 前缀，走 COS 内网的 800 Mbit 通道。
  - 保留 7 份日备份加 4 份周备份。
  - 首轮约 210G，之后每晚约 5G。存储费约 20–30 元/月。
  - 仓库密码放在 `/etc/v-storage/`（root 600，不进 git）。
  - 不备份 `workspace/tmp` 和 HF 缓存。
  - **第一轮完整备份成功以后，才删除对应的 trash。**
- 另一个选项：Lighthouse 云硬盘备份点，可以整盘回滚，但 1.2T 的价格要先询价，400G 两个点是 88 元/月。

---

## 6. 防复发：/tmp

- 整库复制已经第 5 次了：10/14、10/17、10/27、12/02 下午、12/02 18:54。11-30 还有人把整份 `work` 拷到 `/tmp/work`（24G）。
- **规则**：`/etc/tmpfiles.d/tmp.conf` 里的 `D /tmp 1777 root root 3d` 改为 `D /tmp 1777 root root cmBM:3d`，与 workspace/tmp 现有规则同写法，文件只看 mtime/ctime，目录看创建/修改时间。之前 11-30 有一次递归读刷新了 atime，3–7 天前的 11.6G 因此没被删。规则放进 `ops/v-storage-governance/tmpfiles/`，用安装脚本部署。
- **主动拦截** `v-tmp-guard`（systemd timer，每分钟一次，进 git）：
  - 发现 `/tmp` 或 `workspace/tmp` 下单个文件超过 4G，并且是 SQLite（文件头为 `SQLite format 3`，或扩展名为 `.sqlite`/`.db`），而写它的进程在 `/system.slice/v-agent-shell-cgroup.service` 里：
    - 按 PID 给写入进程发 SIGTERM（不用 `pkill -f`，不碰 agent-shell cgroup 以外的进程）；
    - 把半截文件移到数据盘的 `quarantine/`，3 天后自动删除；
    - 通过哨兵直连飞书告警。
  - 任何单个文件超过 20G，或者系统盘可用少于 30G 时，只告警。
- **源头**（可选）：在 V 的 workspace `AGENTS.md` 加一条：分析库一律用 `sqlite3 'file:<路径>?mode=ro'` 只读打开原库，不要复制。这会改 V 的 prompt，需要 Tianyi 同意。
- 迁移之后 `workspace/tmp` 在数据盘上，agent 往 `workspace/tmp` 写的大文件就不再占系统盘了。

---

## 7. 顺序、时间与空间

| 批次 | 内容 | 何时 | 系统盘可用（约） |
|---|---|---|---|
| 0 | 删 D 类（5.1G）；装 fio 和 restic（apt）；低峰（03:30）跑 fio 对比 vda/vdb：4k 随机读 qd1/qd16、4k 随机写 + fsync，每项 60 秒，`ionice -c3`，测试文件 4G，用完删掉；VLab 做 bind 与软链对照 | 批准后立即做；fio 在当晚 03:30 跑 | 19 → 24G |
| 1 | A1–A6（107G）切换，加 restic 首轮备份 | 次日低峰 | trash 保留 24 小时，问过 Tianyi 后删除 → 约 130G |
| 2 | A7 work（82G）、A8（23G） | 批次 1 验证通过后 | trash 保留 48 小时，问过 Tianyi 后删除 → 约 235G |
| 3 | B1、B2（41G）停机窗口 | Tianyi 定时间 | trash 保留 24 小时，删除后 → 约 270G |

fio 的结果如果显示 vdb 的 4k 随机读延迟在业务时段明显劣化（比如 p99 > 20 ms），A5、A6 退回不挪。这两项是 Gateway 主线程可能同步读的。

---

## 8. 进 git 的长期改动（一个 PR）

- `scripts/v-storage/bind_migrate.py` 和测试：迁移、对账、回滚，带 `--dry-run`。
- `ops/v-storage-governance/policy.json`：每个新挂载都加进 `mappings`，每天校验。
- `ops/v-storage-governance/tmpfiles/tmp.conf`：`cmBM:3d`。
- `v-tmp-guard`：脚本、unit 和测试。
- restic 备份：`v-t1-backup.service/.timer`，密码不进 git。
- `scripts/v-storage/policy.json`：`work` 和 `output-alt` 两个 `to-t1` 类别关掉（它们自己已经在 T1 上，再搬只会在数据盘内部挪一次并留下软链）；`flow.py` 按设备号而不是路径归层。
- fstab：安装脚本只追加、不重写；回滚脚本删除对应行。

---

## 9. 需要 Tianyi 拍板

1. 批准整个方案，或者只批其中几批（A / B / D）。
2. 删除 D 类两份 `/tmp` 库副本（5.1G）。
3. 在 V 上 `apt install fio restic`（Ubuntu 官方源）。
4. 数据盘备份：restic → COS（推荐，约 20–30 元/月），还是云硬盘备份点（先询价），还是暂不备份。
5. B 批的停机窗口时间（一次 Gateway 重启）。
6. 数据盘自动扩容上限是否从 1200GiB 提高（建议 2000GiB；每 100G 约 35 元/月）。
7. `v-tmp-guard` 主动终止 agent-shell cgroup 里的整库复制进程：同意，还是只告警。
8. 是否在 V 的 `AGENTS.md` 加「不要复制库」这条规则。
9. 附件实测时，用哪个私聊让 V 发文件。

---

## 执行记录（2026-12-02 CST）

Tianyi 批准的第一批：删除 D 类两份库副本，在线挪模型缓存、output-alt、workspace/tmp 三项，并同步更新 v-archive 和 v-storage-flow。工具是 `scripts/v-storage/bind_move.py`，代码在 PR #733，合并提交 c35d9407，用 `install-v-storage.sh` 从 dev 安装。V 上的字节与 dev 一致。

| 时间 | 步骤 | 结果 |
|---|---|---|
| 20:54 | 删除 `/tmp/makaron-agent-copy.sqlite`、`/tmp/oc-state.db` | 删除前再次确认：没有进程打开，10 秒内大小不变。系统盘可用 18→23G。回执在 `storage-maintenance/tmp-dbcopy-prune-20261202T205408.tsv` |
| 21:07–21:17 | 用 transient unit 在线预复制，两轮 rsync | huggingface 9.28 GB / 123 个文件；workspace-tmp 31.44 GB / 17130 个文件；output-alt 30.76 GB / 5145 个文件和 4517 个软链 |
| 21:32 | 从 dev 安装 | 三个 timer 正常，v-archive 下一轮在 02:1x |
| 21:32:40 | 切换 huggingface | 通过。44 个 snapshot 软链全部能解析；3.09 GB 的 `faster-whisper-large-v3/model.bin` 以 openclaw 身份读出，sha256 是 `69f74147…`，与 blob 名一致 |
| 21:33 | 第一次切换 workspace-tmp | V 自己起的两个 `fcloud-republish.py`（`--wait-min 12`）一直开着 `tmp/republish/*.log`，重试 30 次后**中止，没有任何改动** |
| 21:38:44 | 切换 output-alt | 通过。原目录和副本都是 5145 个文件、30.76 GB、4517 个软链，抽样 40 个 sha256 一致 |
| 21:43:45 | 等两个任务退出后再次切换 workspace-tmp | 通过。17139 个文件、31.47 GB，抽样一致；`verify` 对账没有遗漏，trash 里没有残留的写入者 |

附件验证没有发消息。做法是以 openclaw 身份调用生产 dist 的 `loadWebMediaRaw`（`web-media-BGCgwB8q.js` 里的 `r`），读同一批 17 个文件，每个文件分别用两种根目录设置：
- 切换前后的 34 行结果逐行一致，包括 kind、type、字节数和 sha256，也包括原本就有的 `path-not-allowed`；
- 切换后文件的设备号是 vdb。
- 顺带确认了一个现有行为：`workspace/output/…` 本身是指向 output-alt 的软链，现在就会被拒（`path-not-allowed`）。迁移没有改变它。

其他检查：
- `findmnt --verify` 只报原有的 swapfile 警告；三个 `.mount` unit 都是 active。
- tmpfiles 的 `cmBM:14d` 规则在挂载后的路径上仍然有效。
- Gateway 的 PID 从 01:32 起没变过；21:32 之后的 journal 里没有涉及这几个路径的 EACCES、ENOENT、EPERM 报错。

**v-archive dry-run**（部署后的代码，真实 state，不写任何东西）：
- `output-alt: root is on the data disk already (bind mount), nothing to move`
- `output-alt-bound` 没有要上传的；work 计划迁移 122 项，与 output-alt 无关。
- 计划上传 22 项、删除 26 项，都是 `output-alt-cold`（数据盘上 `disk1/openclaw/output-alt` 里的）和 `media-inbound:2026-10`，属于正常的冷静期流程。
- 和切换前那次私有 state 的 dry-run 相比，少了 50 项上传，这 50 项都已在 state 里等冷静期。
- 错误 0 项。

**空间**

| | 迁移前 | 现在 | 删除 trash 后（预计） |
|---|---|---|---|
| 系统盘可用 | 18G（删副本前）/ 25.19 GB | 25.19 GB | 约 93.6 GB（+68.4 GB） |
| 数据盘可用 | 约 817 GB（预复制前） | 745.2 GB | — |

- huggingface 的 trash 里有 3.09 GB 与 `~/.cache/whisper` 是硬链接，删掉 trash 也释放不了这部分。
- 旧目录在 `/var/lib/v-t0-trash/20261202/{huggingface,output-alt,workspace-tmp}`（root 700，仍在系统盘上，也就仍在每日镜像里）。**删除前要问 Tianyi。**

**回滚**：在 V 上执行 `sudo /opt/v-storage/bind_move.py rollback <名字>`。它会把切换后写进副本的内容同步回 trash，然后 umount、删掉对应的 fstab 两行，再把 trash 改名回原路径。数据盘上的副本保留不删。

**follow-up**：`ops/v-storage-governance/policy.json` 已把三个挂载加进 `mappings`。governance 每天 04:00 会校验挂载来源和 inode，挂载丢了就告警。已在 V 上用部署中的 `assertMappings` 对候选 policy 跑过，通过。

---

## 执行记录（2026-12-14 CST）

Tianyi 当晚批准：「同意你的所有建议，删除的东西风险低就删掉」，并同意把这批做法定成长期规则。20:23–20:39 由 Monitor 会话手工执行，系统盘可用 **8.3G → 94G**。

### 挪了什么

| 项 | 原路径 | 现在的位置（数据盘） | 大小 | 方式 |
|---|---|---|---|---|
| Codex rollout 9、10、11 月 | `~/.openclaw/agents/makaron/agent/codex-home/sessions/2026/{09,10,11}` | `t0/codex-sessions-2026-{09,10,11}` | 1.6 + 4.8 + 25 GB | 按月目录 bind 挂回原路径。当时没有进程持有其中的文件，不用停机 |
| work 里 7 天没动的项目 | `workspace/work/*` | `/srv/openclaw-data/disk1/work-archive` | 616 项，约 40 GB | 用临时 policy 副本（`V_STORAGE_POLICY=`，只含 work 类，`min_age_days` 7）跑了一次 v-archive，原位置留软链 |
| 7–10 月以后没动过的 7 个目录 | `/srv/openclaw-data/disk/openclaw-storage/media`、`/srv/openclaw-data/disk/openclaw-storage/cold-migrated`、`/home/openclaw/.makaron-ad-creator`、`/home/openclaw/ppt-master`、`/srv/vlab-gpt-live`、`/home/openclaw/.openclaw/memory`、`/home/openclaw/.openclaw/worktrees` | `t0/rootmove/<原路径去掉开头的 /，其余 / 换成 _>` | 共约 16 GB | bind 挂回原路径 |

`t0` 指 `/srv/openclaw-data/disk1/openclaw/t0`。手工脚本的步骤是：rsync → 清单比对 → lsof → 把原件挪开 → bind → 再同步一次、再比对一次 → 删除原件。**没有用 `bind_move.py`**，所以留下三处与 git 不一致：

- fstab 新增的 10 行没有 `# v-bind-move:<名字>` 标记行（备份 `/etc/fstab.bak-20261214*`）；
- 这 10 项不在 `scripts/v-storage/policy.json` 的 `binds.items` 里，也不在 `/var/lib/v-bind-move/state.json` 里，`bind_move.py status/verify` 看不到它们；
- 不在 v-storage-governance 的 `mappings` 里，每天 04:00 的挂载校验不覆盖它们。

另外，20:5x 只读查看（在私有 mount namespace 里卸下挂载再看）发现：这 10 个挂载点下面的空目录都是空的，但**没有设不可变标志**。`bind_move.py` 切换时会设这个标志：一旦开机时数据盘没挂上，往这些路径写会直接失败，而不是悄悄写满系统盘。

### 没挪什么，为什么

| 项 | 大小 | 原因 |
|---|---|---|
| `agents/v-codex` | 7.2G | 一个在跑的 Codex 进程开着它的库 |
| `agents/makaron/sessions` | 14G | Gateway 会往里写删除归档。跨盘的 rename 会报 EXDEV，所以要等一次 Gateway 停机窗口（即第 3 节 B 批） |
| `/var/lib/v-voice-candidates` | 14G | 语音线正在跑的候选服务就在这里 |

### workspace/tmp 的 14 天清理为什么还没开始删

`workspace/tmp` 的 tmpfiles 规则是 `cmBM:14d`：文件的 mtime 和 ctime 都超过 14 天才删。12-02 用 `bind_move.py` 把它挪到数据盘时，rsync 写出的每个新文件 ctime 都是那一刻，所以规则要到 **12-16** 才会开始删东西。这是预期行为，不是规则失效。以后每挪一次，都会重新开始计这 14 天。

盘点时注意：对挂载点本身 `du -sx` 统计的是数据盘上的内容。当晚曾因此把 `workspace/tmp` 的 50G 算进了系统盘。先用 `findmnt` 看清哪些是 bind 挂载，再盘点。

### 变成长期规则（PR，见下方 apply 步骤）

1. **登记这 10 个挂载**：`policy.json` 的 `binds.items` 加 10 项，名字是 `codex-sessions-2026-{09,10,11}`、`storage-media`、`storage-cold-migrated`、`makaron-ad-creator`、`ppt-master`、`vlab-gpt-live`、`openclaw-memory`、`openclaw-worktrees`。item 新增可选的 `dest` 字段（相对 `dest_root`），用来对上 `rootmove/...` 这样的目录名；`vlab-gpt-live` 的属主是同名用户，所以写了 `"user"`。测试逐字节比对：policy 生成的 fstab 行与 V 上当晚那 10 行完全一致。
2. **`bind_move.py adopt <名字>`**：接管手工建的 bind 挂载。它要求挂载来源正确、可读写，fstab 里已有与 cutover 完全相同的那一行，挂载点下面的目录是空的；满足后只做三件事：在那一行上方插入标记行（先备份 fstab），给挂载点下的空目录设不可变标志（在私有 mount namespace 里做，不影响主机的挂载），在 state 里记为 live。它不写 fstab 挂载行，也不碰数据；可以重复执行。adopt 的项没有 trash，所以 `rollback` 不可用；`verify` 只检查挂载本身和 fstab 标记。
3. **governance**：`mappings` 加这 10 项。另外读 `/var/lib/v-bind-move/state.json`，凡是 live 状态、又不在 `mappings` 里的项（也就是下面 v-archive 自动挪的月份），一并校验。2026-12-14 21:0x 在 V 上照 unit 的沙箱（`ProtectSystem=strict`、`ProtectHome=read-only`、`PrivateTmp=true`，`ReadWritePaths` 原样照抄）对新 policy 跑 `--audit`：`mountsHealthy=true`，共校验 15 个挂载。
4. **work 门槛 14 → 7 天**。
5. **Codex rollout 按月自动挪**（v-archive 的 `codex-sessions` 类别，`action: bind-t1`）：
   - 对象是 `codex-home/sessions/YYYY/MM` 月目录；整个月结束后再过 `min_age_days`（3）天才算到期，例如 12 月要等 2027-01-04 那一次 02:10 的运行；小于 `min_bytes`（1 GB）的月份不挪（目前的 06、08 月各几十 MB）。
   - 只有在没有任何进程持有其中文件时才挪：先读 `/proc` 的 fd、cwd、mmap（`bind_move.holders`），再跑一次 `lsof +D`。任何一项有结果就跳过，第二天再试。这就解决了第 3 节 B1 担心的问题：切换时如果有进程开着旧文件，追加的内容会写到旧 inode 上丢掉；现在有人开着就根本不切。旧线程以后被恢复时按路径打开文件，走的就是新挂载。
   - 挪法与 `bind_move.py copy` + `cutover` 完全一样，名字是 `codex-sessions-YYYY-MM`，fstab 带标记行，任一步失败会自动回滚。v-archive 本身已持有归档锁，所以 cutover 不再单独加锁。
   - 原件先放进 `/var/lib/v-t0-trash/<日期>/`。至少 `cool_hours`（24 小时）之后的某次运行里，先把切换后误写进原件的内容补到数据盘，再完整对账一次（文件数、软链数、itemize、抽样 sha256、属主读写），对账干净而且没人持有原件，才删除原件。原件里如果有不可变或只追加的文件，就不删，留给人处理。
   - 这样挪走的项只记在 state 里，`bind_move.py status/verify/rollback <名字>` 同样能处理（rollback 要在原件删除之前做）。
   - 条件解读：任务里说的「至少满一个月」，这里理解成「整个月已经过完」。12 月一个月约 45G，比 12-14 手工挪 11 月时的做法只多等 3 天。要更保守，把 `min_age_days` 改成 31 即可。

### 在 V 上应用（只能在 PR 合入 dev 之后、由有权限的人执行）

```bash
# 1. 先看：暂存新代码跑 --check / --report / archive --dry-run，不改任何东西
scripts/install-v-storage.sh v --dry-run
# 2. 安装 v-storage（bind_move.py、archive.py、policy.json；timer 不变）
scripts/install-v-storage.sh v
# 3. 一次性：接管 12-14 手工建的 10 个挂载（只加 fstab 标记行、设不可变标志、写 state）
ssh v 'for n in codex-sessions-2026-09 codex-sessions-2026-10 codex-sessions-2026-11 storage-media storage-cold-migrated makaron-ad-creator ppt-master vlab-gpt-live openclaw-memory openclaw-worktrees; do sudo /opt/v-storage/bind_move.py adopt "$n" || break; done; sudo /opt/v-storage/bind_move.py status; sudo findmnt --verify 2>&1 | tail -3'
# 4. governance：先 plan（diff + 只读 audit），再 --apply
scripts/install-v-storage-governance.sh v
scripts/install-v-storage-governance.sh v --apply
```

第 3 步之后，`grep -c '^# v-bind-move:' /etc/fstab` 应为 13；`/var/lib/v-bind-move/fstab.<名字>.<时间>` 是每次改动前的 fstab 备份。


## 12/22 补充：整库复制保护候选（未启用）

第 6 节的单独 timer 方案可缩小到现有 `v-agent-shell-cgroup` 每秒一次的检查。
实际写入进程在 Gateway 的 `agent-shell` 子组，命令可能在迁组后才派生。沿用现有组成员，
从进程打开的文件核对来源与目标，避免扫描整个临时目录。直接分析库优先使用小范围只读查询。
系统临时目录的三天过期策略不能防住几分钟内的写满。

- 原 unit 保持默认 `--tmp-db-copy off`。部署前检查服务用户能读取同用户的 proc fd、fdinfo 和 cgroup，Python 支持 pidfd。经授权更新脚本后，给现有 ExecStart 末尾追加 `--tmp-db-copy report`，保留其他参数，重载 systemd 后只重启这个辅助服务。核对 journal 的 `agent-shell-cgroup.tmp-db-copy` 事件和原有资源限制。report 只写本地日志。
- 经单独授权才把 report 改为 stop。仅针对该组的 /usr/bin/cp，同时只读打开 agent 主库、只写打开根盘 /tmp 普通文件，源库实际占用至少 4 GiB 且估计剩余写入超过可用空间。只通过 pidfd 向这一进程发送 SIGTERM，不删除、搬移或自动重试。中止可能留下半截文件，需重新核实占用并获准后处理。
- 按秒检查有时间窗口，文件稀疏度、共享块、并发写入和命名空间可影响判断。其他复制程序、无权检查的进程、数据盘、非临时路径不覆盖。回退先移除新参数并恢复原 unit 和脚本，只重启辅助服务，已中断的命令不会自动恢复。
- 在独立 Candidate 运行 `lab/candidate/agent-db-tmp-copy.plan.json`，使用合成数据、真实子进程及 pidfd，模拟路径及容量。上线前还需按实际 unit 验证 PrivateTmp 和用户权限。

## 12/30 补充：在月目录迁移前检查两块盘的余量（候选）

现有 flow 报告按上海日期汇总每日采集的前一日 Codex 目录大小，同日重跑只取最后一个有效值。
取最近 62 天中最早一个达到大小门槛、未见整月挂载的月份。历史值可能缺天，旧线程后续追加、
稀疏文件及跨月调整都会产生误差。报告不新扫目录，不代表运行中的进程已退出，也不授予迁移权限。

- 复用 archive 的月末计算和实际策略。12 月结束后等三天，最早 1 月 4 日的夜间批次才可切换。
  原件仍在系统盘，至少从实际切换时间再等 24 小时。若次日批次来得早，可能到 1 月 6 日或更晚才复验。
  系统盘缺口按最近一天的净增量外推到理论最早冷却结束，未含等待次日批次、复制耗时和突发写入。
- 数据盘按最近七天的净增量和当前可用空间推算，到可迁移时要有至少两倍月目录大小的余量。
  不把未来扩容算进迁移预算。原有 t1-cap 告警在盘已到上限时使用实际可用量，尚未到上限时
  只在状态新鲜、动作正常且没有失败记录时估算扩到上限后的乐观余量。
- 不给日期子目录单独做 bind。bind_move 的 preflight 会拒绝带子挂载的月目录。
  先检查真实挂载、原目录与目的盘、持有者（fd、cwd、映射和 lsof）、可用量及备份覆盖。
  不得将 dry-run 的预计迁移或已切换字节当作系统盘释放量。用前后可用空间及原件清理记录复核。
- 需要回退时，在原件仍保留、已核对双边增量和空间、确认无持有且获得授权后，
  复用 bind_move 的 rollback。清掉原件后失去这条快速回退路径。不要以缩短冷却期换取空间。
- 此变更仅涉及 flow 报告和既有告警。部署时保留现场 policy、定时器和 bind 状态，仅替换
  flow.py，保留原脚本可回退。不要用全量安装覆盖现场增加的挂载项。归档程序本身不变。

隔离回归计划为 `lab/candidate/v-bind-horizon.plan.json`，覆盖跨年、延迟清理、持有跳过、
挂载冲突、容量不足、历史缺失、状态过期和复验失败。使用模拟文件与进程状态，不执行真实挂载。
