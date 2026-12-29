# V 数据盘每日备份

状态：**方案，待 Tianyi 批准**（2026-12-11）。代码在本分支，还没有装到 V。

数据来源：2026-12-11 21:10–21:40 CST，在 V 上只读查得。腾讯云接口用 Gateway 的凭据调用：`DescribeDisks`、`DescribeDiskBackups`、`DescribeGeneralResourceQuotas`、`DescribeSnapshots`、`InquirePriceModifyDisksBackupQuota`，COS 用 `GET ?versioning/?lifecycle`。另外看了 `sar -d`、`df -i`、`/var/lib/v-storage-flow/history.jsonl`，以及腾讯云官方文档（链接在文末）。

相关文档：[v-daily-image.md](v-daily-image.md)（系统盘每日镜像）、[v-root-to-data-disk-plan.md](v-root-to-data-disk-plan.md)（bind 迁移）、[v-storage-tiering-plan.md](v-storage-tiering-plan.md) 第 7 节。

---

## 0. 结论

1. **work 搬到数据盘以后，没法再放进每日系统盘镜像。**Lighthouse 的自定义镜像和实例快照都只含系统盘。
2. **Lighthouse 给数据盘的唯一原生备份是「云硬盘备份点」，不适合 V：**
   - 贵：配额按盘的大小收费，1200G 每个备份点 **132 元/月**，2 个 264 元/月，7 个 924 元/月。
   - 不能定期自动做：这块盘的 `AutomaticBackupState=NOT_SUPPORTED`。
   - 恢复要停 V：`ApplyDiskBackup` 会**强制关机**，再把整块盘覆盖回旧状态。
   - 不能单独取回文件：备份点不能建成新盘，只能整盘回滚。
3. **推荐：每晚用 restic 把数据盘增量备份到现有的 COS 归档桶**（新前缀 `backup/v-data`）。
   - 费用：约 **80–110 元/月**，按量从余额扣。
   - 能按文件或目录取回，取回时不碰生产。
   - 备份在另一个产品里，盘坏了也能恢复。
   - 走内网，不占公网出口。
   - 每次跑完自动抽 3 个文件读回来，核对 sha256。
4. 权限：Gateway 的子用户已有 `QcloudCOSFullAccess`（11-28）和 `finance:trade`（11-27 的 `V-FinanceTrade`）。11-25 那种「没有支付权限所以下单失败」的情况，这次不会遇到，而且 COS 按量计费本来就不下单。

---

## 1. Lighthouse 原生能力核对

| 问题 | 结论 | 依据 |
|---|---|---|
| 每日镜像能不能带上数据盘 | **不能**。`CreateBlueprint` 只做系统盘镜像，镜像结构里只有 `RequiredSystemDiskSize` | 文档 1207/54385；SDK 的 Blueprint 结构 |
| 能不能给数据盘做快照 | **不能**。`CreateInstanceSnapshot` 只做「系统盘快照」，快照的 `DiskUsage` 只有 `SYSTEM_DISK`。V 现有快照 0 个，配额 6 个 | 文档 1207/54390；`DescribeSnapshots` |
| 有没有定期快照或自动备份 | 只有「系统盘自动备份」（124012）。数据盘没有：本盘 `AutomaticBackupState=NOT_SUPPORTED` | `DescribeDisks` |
| 数据盘备份点 | 支持手动 `CreateDiskBackup`，每块盘最多 500 个。当前配额 0、已用 0 | `DescribeDisks`：`DiskBackupQuota=0` |
| 备份点价格 | 按盘的大小，海外 0.11 元/GB/月/个。1200G 实测询价：2 个 **264 元/月**，7 个 924 元/月。包月盘提额要按剩余天数补差价，到 01-06 到期前 2 个是 221.42 元 | `InquirePriceModifyDisksBackupQuota`；文档 73452、78651 |
| 买配额要不要支付权限 | 要。会直接从余额扣款，接口有 `InsufficientBalance` 错误码。Gateway 子用户 11-27 起有 `finance:trade`，余额接口也能调通 | 文档 104011；`DescribeAccountBalance` |
| 用备份点恢复 | `ApplyDiskBackup` 会**强制关机**并覆盖整块盘，只能回滚到原盘，**不能建成新盘取文件** | 文档 78923；SDK 的 ApplyDiskBackup 说明 |

所以，备份点就算买了，要取回一个误删的目录也得停掉 V，把整块盘（含夜班、成片）都回滚到昨天。9/29 那次事故正需要「只拿回 work，别的不动」，备份点做不到。

---

## 2. 方案：restic → COS

### 2.1 备什么

- 源：`/srv/openclaw-data/disk1` 整块盘，加 `--one-file-system`。所有 bind 挂载的数据都在这下面，比如 `openclaw/t0/output-alt`、`nightshift-instances`、`work-archive`，以及以后要搬的 `openclaw/t0/work`。
- 不备份：`openclaw/t0/workspace-tmp`（草稿，50G）、`openclaw/t0/huggingface`（能重新下载，9G）、`openclaw/cache`、`lost+found`、restic 自己的缓存、`restore-*`（取回时的临时目录）。
- 体积：现在约 510G。work 搬过来后约 610G，约 125 万个文件。

### 2.2 怎么备

- 程序：`scripts/v-storage/backup.py`，单元 `v-data-backup.{service,timer}`。每天 00:40（随机延后 0–10 分钟）跑，安装方式和其他存储任务一样，用 `scripts/install-v-storage.sh`。
- 仓库：现有归档桶的 `backup/v-data` 前缀，走 COS 内网端点（V 上解析到 169.254.0.47），流量免费，也不经过 CAKE 整形（#693）。仓库用 AES-256 加密。
  - 密码在 `/etc/v-storage/backup-restic.key`（root 0600，不进 git）。
  - 密码在系统盘上，所以也在每日镜像里。另外**请 Tianyi 自己存一份**，见第 5 节。
- 保留：7 份日备份 + 4 份周备份。每周日 `forget --prune` 一次，之后 `restic check --read-data-subset 2%`，读回约 12G 做校验。
- 限速：上传、下载都限 40 MB/s。两块盘的 IO 调度器都是 none，ionice 不起作用，所以靠 restic 自己限速，外加时段选择。
- 恢复抽查：每次跑完，从 work、work-archive、夜班、已交付、output-alt 里随机挑 3 个快照之前就没再改过的文件，用 `restic dump` 从刚写好的快照流式读回，和线上文件比 sha256。读不回来就算这次备份失败。
- 失败告警：走哨兵的飞书直连通道，同一天只发一次，和每日镜像一样。另外 `flow.py` 把它列进 `movers`：48 小时没有一次成功运行，每天的流转检查也会告警。
- 回执：每次运行写一行 `/var/lib/v-data-backup/receipts.jsonl`，内容有快照 ID、处理和新增的字节数、耗时、抽查结果。

### 2.3 时间与对线上的影响

| | 估算 | 依据 |
|---|---|---|
| 首轮全量 | 510–610G ÷ 40 MB/s ≈ **3.6–4.4 小时**（00:40 到 05:00 前后） | 11-28 实测 COS 内网上传 358 Mbit/s |
| 每日增量 | 新增 15–25G（夜班约 +9G/天、work +5–10G/天、output-alt +2–4G/天），上传约 6–11 分钟。再加上扫描 125 万个文件的元数据约 5–15 分钟，**合计约 20–30 分钟** | `history.jsonl`；`df -i` |
| 数据盘读 | ≤40 MB/s，不到这块盘吞吐上限的 1/6。00:00–09:00 数据盘利用率约 0.01–0.4% | `sar -d`（12-10） |
| CPU / 内存 | CPU 上限 2 核，Nice 19，CPUWeight 20；内存软上限 2G、硬上限 4G（估计实际 < 1G） | 单元配置 |
| 公网带宽 | 0：内网端点 | `getent hosts` |
| Gateway | 不碰 Gateway、库和 `~/.openclaw`。只读数据盘 | — |

如果首轮在 7 小时内没跑完，程序会自己停下。已经上传的数据块不会丢，第二晚接着传。

### 2.4 费用（元/月）

| 项 | 估算 |
|---|---|
| COS 标准存储：仓库 650–800 GB × 约 0.12（全量，加上 4 周保留期内删掉的内容） | 78–96 |
| prune 之后的旧版本（桶开着版本控制，保留 14 天，见 2.5） | 5–10 |
| 请求和内网流量 | <1 |
| **合计** | **约 80–110** |

对比：备份点 2 个是 264 元/月，以后盘每扩一次还会再涨。另外现在账户余额 531 元，数据盘 2027-01-06 会自动续费 420 元。

### 2.5 COS 桶要加一条生命周期规则（需要批准）

桶开着版本控制。prune 删掉的数据块会变成「旧版本」继续计费，现有规则 `archive-tiering` 只管 `archive/` 前缀。所以要加一条：

- `backup/` 前缀：**旧版本 14 天后删除**，未完成的分片上传 7 天后清理。不做转存储类型，因为备份要随时能读。

这条规则顺带也是保护：Gateway 的凭据有 COS 全权限，万一 V 的 agent 或者能指挥 V 的人删了备份，14 天内还能从旧版本找回来。

做法二选一：

- Tianyi 在控制台加；
- 或者由我用接口加。`PutBucketLifecycle` 是整份替换，所以先把现有规则存档，原样保留 `archive-tiering` 再追加新规则，写完读回来逐条核对。

---

## 3. 出事时怎么恢复

| 情况 | 做法 | 时间 |
|---|---|---|
| 误删或改坏几个文件、一个目录（9/29 那种） | `sudo systemd-run --pipe --wait -p EnvironmentFile=/home/openclaw/.openclaw/gateway.systemd.env /usr/bin/python3 /opt/v-storage/backup.py --restore <线上路径> [--at <快照ID>]`。bind 挂载的路径会自动换算到数据盘上的真实位置。文件恢复到 `disk1/restore-<时间>/…`，**从不原地覆盖**，核对后再由人搬回去。用 `--snapshots` 列出可选的快照 | 40 MB/s：100G 约 45 分钟。可以临时调高下载限速 |
| 想先确认备份能读 | `backup.py --probe`，用最新快照再做一遍抽查 | 几秒 |
| 整块数据盘坏了或丢了 | Tianyi 在控制台买一块新数据盘挂上，`mkfs` 后挂到 `/srv/openclaw-data/disk1`，然后 `restic restore latest --target /`。fstab 里的 bind 挂载会在重新挂载后自动恢复 | 约 600G，在 100 MB/s 时约 2 小时 |
| V 整机没了 | 系统盘镜像开新机，密码在镜像里（或者用 Tianyi 保存的那份），桶名在 `/etc/v-storage/archive-bucket`，然后同上 | — |

恢复点：最多丢最近 24 小时的数据，和系统盘镜像一样。

---

## 4. 第二步：work 搬到数据盘

前提：第一步的首轮备份成功并抽查通过，然后 Tianyi 确认。

- 工具和 12-02 一样，用 `scripts/v-storage/bind_move.py`：先预复制，再在低峰切换。切换前检查有没有进程占用，有就中止，什么都不改。
- 在 `policy.json` 的 `binds.items` 里加 `{"name": "work", "path": ".../workspace/work"}`，`ops/v-storage-governance/policy.json` 的 `mappings` 也加一项，每天校验。
- `archive.py` 的 `work` 类别（14 天后从系统盘挪到 `work-archive`）会自动判断出「root 已在数据盘」而跳过，和 output-alt 一样。
- **补充一点**：bind_move 切换后，旧的 work 会被改名放进 `/var/lib/v-t0-trash/`，还在系统盘上，所以**还在每日镜像里**，系统盘空间要等删掉 trash 才回来。删 trash 要 Tianyi 单独批准，并且要等数据盘备份已经包含新位置的 work。
- 切换时间要和 V monitor 会话约好，避开今晚的 Gateway 重启。

---

## 5. 需要 Tianyi 批准

1. **方案**：数据盘用 restic 备份到 COS，约 80–110 元/月，按量扣余额。不买备份点。
2. 在 V 上 `apt install restic`（Ubuntu 官方源 0.16.4）。先在一个空的测试前缀上做小规模往返试跑：备份几个文件、读回、删除测试前缀。
3. COS 桶加 `backup/` 前缀的生命周期规则（2.5 节），由我用接口加还是 Tianyi 在控制台加。
4. **密码副本**：初始化后，请 Tianyi 自己在 V 上执行 `sudo cat /etc/v-storage/backup-restic.key`，存进密码管理器。我不读、不打印这个文件。
5. 首轮全量的时间：默认当晚 00:40 跟着定时器跑；也可以批准后立刻手动开始。
6. 第二步 work 切换的时间（和 V monitor 对齐）。

---

## 6. 进 git 的改动（本 PR）

- `scripts/v-storage/backup.py`：备份、保留、抽查、取回，加 `--check`。
- `systemd/v-data-backup.{service,timer}`
- `scripts/v-storage/policy.json`：新增 `backup` 段；`flow.movers` 加 `v-data-backup`。
- `scripts/v-storage/flow.py`：`movers` 可以自定义告警里「后果」那句话。
- `scripts/install-v-storage.sh`：一起安装；只有装了 restic 并且仓库已经初始化，才会启用定时器。
- `tests/v-data-backup.test.py`（13 项）。

---

附：文档链接

- 自定义镜像 CreateBlueprint <https://cloud.tencent.com/document/api/1207/54385>
- 系统盘快照 CreateInstanceSnapshot <https://cloud.tencent.com/document/api/1207/54390>
- 系统盘自动备份 <https://cloud.tencent.com/document/product/1207/124012>
- 云硬盘备份点概述与计费 <https://cloud.tencent.com/document/product/1207/76269>、价格 <https://cloud.tencent.com/document/product/1207/73452>、升降配 <https://cloud.tencent.com/document/product/1207/78651>
- 调整备份点配额 ModifyDisksBackupQuota <https://cloud.tencent.com/document/api/1207/104011>
- 回滚备份点 <https://cloud.tencent.com/document/product/1207/78923>
