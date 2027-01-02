# V Token 用量

在 V Platform worktree 里运行 `python3 apps/v-token-dashboard/server.py`，打开 <http://127.0.0.1:4386>。首次启动采集最近 30 个北京时间自然日。页面的「刷新数据」重新核算当前窗口，完成后原子替换上一次成功快照。调整采集窗口可用 `--days N` 并点击刷新。查询、切换维度和下钻均在本机快照完成。

通过本机已配置的 `ssh v`，以 openclaw 用户只读扫描各 Agent 的 OpenClaw SQLite（含留存归档）、Agent 专属 Codex home 和 V 关联的 Claude CLI 原生日志。采集进程独立于 Gateway。首次读取大窗口可能需要数分钟。采集按固定的响应时间上界截断，各数据源依次读取，稍晚落盘的记录可在下次刷新补入。本机 `~/.local/state/v-token-dashboard/snapshot.json.gz` 含计量数据、渠道身份和会话标识。该文件权限为 0600，不进入仓库。HTTP 服务仅监听回环地址。

## 用户排行

起止日期按北京时间自然日选择，包含首尾两天。「单日」「近一周」「近一月」分别展示 1、7、30 个自然日，以快照最后一天为准，最后一天只统计到采集截止时间。切换日期保留当前用户和会话。占比分母依次为所选范围内可归属用户总量、该用户总量、该用户在该会话的总量。搜索和分页只改变可见行。

每日柱形图可点选查看当天精确值。用量归属按个人、系统任务、未归属展示；分布图可切换渠道、模型、会话、任务类型与 Token 类型，并支持分页。

首页默认显示活跃渠道身份、这些用户涉及的去重会话数及可归属的 Token。点击姓名可看个人会话数、群聊或私聊名称；再点会话可看该用户在其中的模型用量。共享会话可以关联多人，全局计数按 Agent / Session ID 去重。同一人的跨渠道身份分别计数。

刷新时，`people.py` 在 V 上用对应飞书应用的只读权限核对 open_id 与通讯录、相关群成员显示名，仅保留本窗口内用户的匹配结果。群聊只根据消息父链或可识别的运行记录确定发送人。面板「用量归属」显示未归属原因及各项 Token。

品牌图使用 V 身份档案的 B 版头像为参考。运行时把定稿 WebP 放在 `--data` 目录下的 `v-brand.webp`，该目录与看板源代码分开维护。

## 夜班模式

夜班页显示所选日期内有计量的执行卡数、去重会话数、Token、占全平台比例、逐日趋势及模型分布。每日柱形总高表示平台 Token，其中高亮分段表示已识别夜班。点选日期或逐日切换可查看两者精确值及当天占比。派工卡来自夜班的阶段、内容项及审计记录。使用执行证据或 Workboard run ID 匹配子代理会话，并读取各 Agent 的现存和归档会话映射。专用夜班会话键中的卡 ID 也须命中派工账本。冲突及缺少证据的会话不计入。独立的夜班维度可与个人归属重叠，平台总量只累计一次；有夜班证据但无个人归属的用量归为系统任务。界面展示 Token，来源没有可核实的货币账单。

## 统计单位

- 每条可用计量记录携带北京时间日期、渠道、渠道账号下的用户标识、Agent 和实际 session ID、供应商、模型及用量。OpenClaw 优先采用 responseModel，Codex 使用 turn_context 中的模型。一个会话可以包含多位用户和多个模型。
- 用户根据结构化发送人和消息父子关系归属，单聊可回退到原生 direct user ID。显示名只作标签。群 ID、会话所有者和最后一个已知发言人都不能替代缺失的发送人。单次执行的子代理可通过结构化 sessions_spawn 成功回执追溯父请求，冲突的启动记录留在未归属。任务类型单列普通会话、子代理、定时任务及原生会话。渠道身份分别计算，同一人的跨渠道账号尚未关联。
- Codex 原生单次响应以供应商和 response ID 去重，原生日志与 OpenClaw 镜像通过 turn ID 对齐。有原生记录就用原生用量；同一 turn 只有旧式计数时使用累计增量。缺少原生记录时保留镜像。只有不冲突的映射可将原生记录归属到用户。
- `/vcc` 按 Claude 原生消息 ID 统计每次模型响应，包含工具循环和可关联的原生子代理。已核实对应的 CLI 会话摘要由原生响应用量替换，缺少对应原生记录时保留摘要。群聊用量随发起回合归属，缺少依据时列入未归属。
- 常规会话以供应商响应 ID 去重，老格式回退到事件身份。纯投递和自动化伪消息不计作模型调用。无请求标识的历史记录无法作供应商级去重。用量记录数包含旧式计数增量和镜像回退，与精确请求数有区别。
- 默认总量采用来源报告的 totalTokens / total_tokens，缺失时使用分项之和。普通输入、缓存读取、缓存写入互斥，推理属于输出。若上报分项与总量有差异，页面披露记录数。未归属和系统任务都进入总量。
- 看板覆盖指定范围内当前仍可读取的 V 会话和 Agent 原生 Codex 用量。主机独立 CLI、隔离 relay、已清理记录和未被来源记录的调用不在分母中。页面显示未归属 Token、缺失文件和零值/缺用量消息数。

## 验证

```sh
python3 -m unittest discover -s apps/v-token-dashboard -v
node --check apps/v-token-dashboard/ui.js
node --test apps/v-token-dashboard/edge/test.mjs
```

## 正式版更新与故障恢复

V 生产看板由独立的 systemd 单元在 V 本机运行。发布完成后约 15 分钟再采集。安装参数沿用文末第 5 步，复用已安装的 Wrangler 时用 `--wrangler <路径>`，在增量候选验收时加 `--guarded-incremental --full-window 3 --check-host v-usage.tianyi.live`。使用 `--no-start` 时需单独执行 `systemctl enable --now v-usage.timer v-usage-freshness.timer`。停机维护时先停检查定时器，否则检查会重新启动主定时器。

- 每五分钟独立读取公开首页的截止时间和带版本的明细文件头，成功后写入 `/run/v-usage-freshness/ok.json`。数据超过 45 分钟、版本错误或读取失败时，检查失败并保留上次成功回执，等主定时器下一轮重试。检查服务仍会拉起未运行的主定时器，不能单独停主定时器做维护。检查进程无发布凭据。查看 `journalctl -u v-usage-freshness -u v-usage-collect -u v-usage-publish`，单独的发布进程正常退出也可能只是没有新快照。
- Codex 日志中无法解析且已换行的记录计入 `stats.malformedRolloutLines` 和采集摘要，原始日志不改动。未写完的尾行仍从原位置续读。损坏记录的用量可能缺失。核对 `stage/collect.json`、`state/published-public.json` 和公网截止时间，避免把旧快照当成新结果。
- 旧版 pickle 模式中断超过一小时优先用已有缓存补采。全量失败后自动退回增量，三小时内不重复定时全量。V 的定时全量只在本地时间 04 至 07 点启动。手动要求全量或缓存不可读仍直接全量。检查长期未成功的全量时注意磁盘、采集超时与源库错误。

### 有负载保护的增量采集

`systemd/install.py install` 或 `local_snapshot.py` 使用 `--guarded-incremental` 进入新模式。仅设置旧的 `V_USAGE_GUARDED_SCAN` 不会切换缓存。发布方继续读取相同格式的 `snapshot.gz`。启用前，以服务账户核对沙箱能读取主机 I/O、内存 PSI，确认数据盘能同时容纳旧缓存、新缓存和事务日志。首次在低峰建新库，先对比全量快照、归属、合计、末次截止时间及前台回复延迟，勿与重启、数据库校验并排。此说明不代表已部署。

- 采集端只写 stage。新库 `usage-v2.sqlite` 为 0600，含归属信息，不上传、不共享。旧 `cache.pickle` 保留供回滚。新模式不定时全量重建，`--full` 或 `full-requested` 才强制重建。无缓存首次建立基线。源库、标签、活跃 Claude 绑定仍按只读路径核对。
- 日志和会话逐源标记。支持原生 `transcript_rewrite_watermarks` 的会话按 generation 和末尾序号续读，替换历史时读取新一代，读取中换代则本轮失败。归档使用现有摘要。旧库缺标记时用末尾、计数和时间检测变化。旧库有变化但未增长时重算该来源，增长时验证先前完整事件序列。文件依赖 inode、大小、mtime 和 ctime，增长时分块核对已提交的全部前缀。仅核对变化的来源，较长的活跃文件会增加读取成本。每轮最多额外复核 128 个超过一天的弱标记来源，无法保证未按协议写入的原地修改即时可见。
- `delta.py` 用会话、响应、回合、子任务发起关系和 Claude 归属连接需要共同去重的来源。只重算成员、顺序、归属或时间窗口有效性变化的组。删除来源会撤销贡献，跨日过期和将来时间戳进入窗口也会重算。仍要枚举元数据、合并分组结果、补标签、输出完整快照。已有姓名沿用上次有效结果，需要刷新全部外部姓名时使用显式全量。活跃 Claude 仍检查宽表，`studies/claude-index.sql` 仅用于合成评测，不由安装器或采集端执行。
- 普通增量每完成 128 个变更来源或累计约 8 MiB 来源数据，提交已完成的输入。来源替换会生成新 ID，旧小计不会命中。中止后再检查所有标记，可继续用已提交的来源。当前未提交批次、单个未完成来源及强制全量不保证续跑。遇到损坏缓存停止，不自动连续重建。保留旧结果，在低峰核实缓存后另行重建。
- 启动前 3 秒采样 4 次。主机 PSI avg10 达到 I/O full 10%、内存 full 2%、可用的 CPU some 50% 时退让。I/O 或内存信号缺失时也跳过。运行中在读取、合并及发布前按约一秒检查。仅 WAL 绑定查询在 I/O 为 10% 至不足 15% 且无其他压力时，允许整轮最多两次一秒等待。系统调用、压缩或外部请求不能被瞬间打断。入口退让不记失败，进入重活后异常或中断按 15、30、60 分钟最小启动间隔退避，成功重置。持续高压可导致看板超时，保留告警与上次成功快照。
- `--guarded-incremental` 和 `V_USAGE_GUARDED_SCAN=1` 都会额外避让正式重启。采集器只读观察 systemd 默认 `system.slice/v-self-restart-YYYYMMDD-HHMMSS-xxxx.service/cgroup.events`，其中 xxxx 为四位小写十六进制。只要任一匹配单元显示 `populated 1`，即使压力不高也返回 75。无需新增锁、root 或 systemctl 权限。启动时每次准入采样都核对，运行中的检查点按 250 毫秒间隔核对，快照临时文件写完且即将替换时强制复查。维护结束后自动解除，已经进入重活的尝试仍受原冷却限制。控制器目录已消失或没有 system.slice 时不阻断本地采集，仍按所选模式执行原压力检查。遇到权限错误或匹配单元的 populated 格式异常，保留旧快照并报告。该机制不覆盖其他命名或切片的手工重启。它不提供互斥保证，内核阻塞、长操作及最后一次检查到替换之间的竞态仍存在。
- 验收看 `collect.json` 的 `last.cacheVersion=2`、`last.sources` 下的 `groupsComputed`、`groupsReused`、`sourcesWritten`、`inputCheckpoints`、`payloadBytesRead/Written`。字节数仅计序列化来源块，不代表进程实际磁盘读写。另查服务 cgroup 的 io.stat、内存峰值、前台收件到可见回复及发布截止时间。回退时恢复配套旧程序与单元参数，保留新库及现有快照，勿在拥塞时强制全量。

### 可选的 Linux 分段读取

使用 `--guarded-incremental` 的定时采集可额外设置 `V_USAGE_PACED_READ=1`。默认关闭，只影响非强制的增量和首次冷建。用于已有每盘 24 MiB/s 读取上限的环境。保持主机压力阈值和 systemd 上限，按进程 `/proc/self/io` 中的 read_bytes 以 20 MiB/s 为目标分段等待。这个值按进程累计，不代表全机负荷，不能用它从主机 PSI 中扣减等待。计数不可读或回退时终止该轮。撤销此变量可恢复默认模式，无需更改缓存、定时器或压力策略。

- 启用后，采集在 SQL 取完一页、处理完一个输入或读完一块文件后计算等待，等待前先提交私有缓存中的完整记录。每次最多睡 50 毫秒，再检查压力和重启信号。不会在 SQL 进度回调中等待，原有 WAL 短暂容忍在此模式下关闭。压力、重启、异常和不完整的来源仍可中断采集。
- 会话事件分页只用于有可信 generation 的历史，固定末端序号并在完成时复核代次。绑定宽表和支持的会话窗口按 rowid 分页，所有结果暂存到同连接 data_version 验证完毕。并发提交时丢弃分页结果并执行原单次查询一次。无 rowid、窗口顺序不确定或版本不兼容时直接用原查询。不会把 data_version 或 updated_at 当跨轮水位。
- 查看 `collect.json` 的 `last.sources` 下的 `pacedReadBytes`、`pacedWaitMs`、`pacedCommits`。分别是采集阶段抽样的物理读取增量、计划等待毫秒和额外缓存提交次数，缺省计数为零。完整评估另看 cgroup I/O、主机压力、WAL 检查点、前台延迟和公开截止。分段会增加 SQL 次数、缓存提交和耗时。单条大记录、旧会话、归档、回退的整条 SQL、标签扩展均可能触发内核等待；不能保证每轮都完成。频繁并发修改可能增加重读，继续保留上一份完整快照。

隔离 Linux 合成对照（单次样本，含 3 秒准入）。只读 ext4，平台 schema，4096 个会话、每个事件约 16 KiB 填充、每个节点约 32 KiB 填充，1 份活跃 Claude 日志。相同 CPU 单核、idle I/O 和 24 MiB/s 上限。默认模式在 6.28 秒时因主机 I/O full avg10 达到 20.52% 退出 75。启用分段后 13.19 秒完成，结束时 0.32%，最大 RSS 34 MiB。另一轮在重启控制器启动后让行；模拟退避期满后复用 1906 个会话并继续。完整冷建和恢复均与各自同截止时间的全量快照逐字段相同。这组使用只读合成盘，输出在虚拟机内存盘上。另将来源与缓存放在同一虚拟 ext4 盘，硬限下原模式 6.27 秒退让，开启分段后 13.58 秒完成，结束时主机 I/O full avg10 为 7.16%。重启退让后复用 1636 个会话，恢复与冷建也都逐字段等于全算。真实主机延迟、前台负载和盘速不同，仍需另测。


### 可选的大来源断点和短时停读

在上述分段模式下增加 `V_USAGE_RESUME_COLD=1`，撤销变量即可恢复原行为。继续使用原有锁、读取上限、准入和发布检查。只影响本机守护增量模式。没有新计时器、主动重跑、主库写入或自动建索引。

- 有可信改写代次的会话在每页末按约 32 Mi 个 JSON 字符保存断点，原生 rollout 按约 32 MiB 的完整行保存。断点只进私有缓存，不参与合计。恢复须核对代次、窗口和序号，或文件身份、尺寸及纳秒级修改和状态时间。文件断点恢复后没有完整的前缀哈希，后续增长会重读该文件。没有可信代次的旧会话、归档和 Claude 日志仍以完整来源为单位。断点会增加私有缓存写量和序列化开销。
- 已经取完一页或一块时，I/O full avg10 在 10% 至不足 25% 之间就暂停读取，先提交私有进度，连续三次低于 10% 才继续。每次最多等 45 秒，整轮合计 180 秒。重启控制器、内存或 CPU 超线、严重 I/O 压力直接退出。SQL 执行期间和发布前不等待。只有已持久化新增来源或断点、且因上述中度 I/O 压力退出时，下一次恢复到普通 15 分钟最小间隔。其余保留原来退避策略。
- 在 journal 中用 `usage phases` 查看分阶段的进程物理读取增量、等待和持久化计数。只覆盖增量采集主体，从打开缓存后到合计结束或抛出异常为止。不含发布、姓名补齐、缓存打开之前的读量。预读、跨阶段共享页与缓存活动会影响记账，不能直接等同于某条 SQL 的独占读量。强行终止时可能没有最终记录。
- 活跃 Claude 日志需要覆盖全部候选绑定。若 SQLite 对原谓词已有索引扫描计划，直接使用原查询。否则保留分页和版本复核。不能单凭会话修改时间排除旧绑定。修改源库 schema 需另行评估建索引读写成本、写入延迟及回滚。

### 可选的持续停读

在上述大来源断点模式下可叠加 `V_USAGE_PARK_IO=1`，默认关闭。撤掉这个变量即回到短时停读。原定时器、旧冷却记录、限速和外部发布均不变化。

- 安静准入后，主机 I/O full avg10 达 10% 就停读。压力继续升高时，如果已经结束来源查询并提交私有缓存，就保持等待，不因超过 25% 单独放弃整轮。每秒核对压力，连续 3 次低于 10% 才续算。单次最多等 180 秒，每轮最多等 900 秒。在此期间保留当前进程、内存和原防重锁，在守护模式下每 250 毫秒检查一次重启控制器。
- 重启、内存或 CPU 超线仍退出，查询回调和发布前仍不等待。增量主体保留 37 分钟预算，给 systemd 的 40 分钟超时留出余量。只有保存了新输入或断点后遇到 I/O 退让或耗尽此预算，才在下一常规轮恢复尝试。无进度、持续压力、大记录及晚到的写入仍会影响更新。没有手动补跑或跳过来源校验。
- 读量中 `generationBuild` 和 `generationTail` 仅单列可信代次会话首次读取和续读事件的部分，窗口与缓存核对、无代次旧会话等仍归到 `sessions`。比较不同版本时须把这三项相加。

## 备用方式（采集 Mac 经 SSH）

正式入口为 https://v-usage.tianyi.live/ ，公众可直接查看姓名和用量统计。Cloudflare Worker 从私有 R2 桶读取专门生成的公开快照。公开链接与普通看板使用相同的用户显示名、群聊和私聊标题、模型、渠道及用量。用于关联的原始渠道身份和内部会话 ID 在发布时转换为稳定代号。页面保留 noindex。

采集机的 launchd 每 30 分钟检查一次，数据截止时间超过约 6 小时即通过 SSH 对 V 只读核算最近 30 个北京时间自然日。关机或网络中断期间，线上继续提供上一次成功版本，采集机恢复后补采。先上传带版本的全量数据，最后替换公开首页数据；两次上传均成功后写本机发布回执。采集和姓名解析在 V 上完成。SSH 中断或 SHA-256 校验失败时，同一轮间隔 30、90、180 秒最多重试三次，复用 V 上已完成的快照；仍连不上时，V 上的采集目录保留，路径记在本机 `remote-stage.json`，5 小时内的下一轮直接下载这份结果，不再重新扫描。V 上单次采集最长 40 分钟，并由全局锁 `/tmp/v-dashboard-global.lock` 保证同时只有一轮扫描；锁被占用时本轮直接失败，不打断正在进行的采集。每轮开始时清理 V 上 `/tmp` 第一层超过 6 小时的 `v-dashboard.*` 遗留目录。失败信息附带 V 端 stderr 的最后几行。发布失败时保留上一版公开数据，下一次检查重试。打开、切回页面或点「检查更新」会检查已发布版本，前台停留时每 5 分钟检查。用户排行和会话先载入，全平台与夜班明细在后台补齐。

采集端需要 Python 3、Node、可用的 `ssh v` 和有该桶写权限的 Wrangler 4。状态目录以 0700 保存，包含 `snapshot.json.gz`、`v-brand.webp` 以及首次发布时自动生成的 `public-ids.key`（稳定代号使用的本地随机密钥）。在应用目录执行以下命令；`STATE` 指向该目录。

```sh
node edge/publish.mjs assets "$STATE"
wrangler deploy --config edge/wrangler.toml
python3 sync.py --data "$STATE"
```

发布目标是独立 Worker 和采集机定时任务。页面发版及数据刷新都不需要重启 V Gateway。线上可从页面「数据截至」核对最新版本；本机 `published-public.json` 另记上传完成时间。手工立即刷新使用 `python3 sync.py --force --data "$STATE"`。

将已合并的应用放在独立发布目录后，用 `python3 edge/install-agent.py --app /absolute/app --data "$STATE" --wrangler /absolute/wrangler` 安装采集任务，日志位于 `$STATE/sync.log`。首次安装前通过 Wrangler 为正式域创建独立的私有 R2 桶 `v-token-usage-private`。网页静态资源的部署与快照发布可独立进行。

## 本机采集（V 与安装版共用）

采集与发布可以直接在运行 OpenClaw 的机器上进行，不经过 SSH。V 与安装版 Mirror V（`distro/`）使用同一套代码和 systemd 单元，由 `systemd/install.py` 安装：

- `<name>-collect.service`：以 OpenClaw 服务用户运行 `local_snapshot.py`。单元以只读方式挂载该用户主目录（`ProtectHome=read-only`、`ReadOnlyPaths`、`ProtectSystem=strict`），SQLite 以 `mode=ro` 打开，只有输出目录 `/var/lib/<name>/stage` 可写。采集不写 OpenClaw 状态，也不重启网关。进程以 `nice 15`、空闲 IO 优先级、低 CPU 权重运行，单次最长 40 分钟，同一时刻只运行一轮；锁被占用时本轮跳过。
- `<name>-publish.service`：以独立系统用户运行 `sync.py --stage`，采用比现有快照更新的采集结果，合并上次的飞书姓名后发布到 R2。Cloudflare 令牌由 systemd 从 root 专属文件读入，只有该用户可见，OpenClaw 用户和 Agent 读不到。发布失败时保留上一版，下一轮重试。`--no-publish` 只采集，不需要 Cloudflare。
- `--wrangler-login`（V 使用此方式）：发布单元以 `--publisher` 指定的已有用户运行，直接使用该用户 home 里现成的 `wrangler login`（OAuth），不需要令牌文件。登录配置原地使用，不复制，因为 refresh token 会轮换，副本会失效，还可能弄坏原登录。单元只放开 `~/.config/.wrangler` 和 state 目录为可写。**这种方式不隔离令牌**：以该用户运行的程序（包括 Agent）本来就能使用这个登录。V 上 openclaw 用户早已登录了 wrangler，所以没有新增暴露。
- `<name>.timer`：上一轮结束后间隔固定分钟数（默认 15）再运行发布单元，发布单元会先拉起采集。
- `<name>-deploy.service`：需要手动启动。`edge/deploy.mjs` 在运营方自己的 Cloudflare 账号中创建或更新 Worker、私有 R2 桶和自定义域名。访问方式默认 `public`，与 V 相同（noindex）；可选 `access`，此时由 Cloudflare Access 应用按邮箱或 `@域名` 放行，Worker 再校验一次 Access 令牌。Access 未配置好时页面保持关闭。页面标题、字标和头图使用 `--brand-name`、`--brand-image`，安装版不出现 V 的名字和头像。
- Wrangler 版本钉在 `edge/package.json` / `package-lock.json`（4.163.0，即采集 Mac 当前使用的版本）。`--install-wrangler` 用 `npm ci` 按锁文件安装，安装时核对版本号，不使用临时 `npx`。
- 姓名解析只调用飞书只读接口（通讯录批量查询和群成员）。凭据优先读环境变量 `V_USAGE_FEISHU_APP_ID/SECRET`，其次读 lark-cli 的 `LARKSUITE_CLI_APP_ID/SECRET`（安装版传入 `/etc/v/lark.env`），最后读 `openclaw.json` 中的明文配置（V 的方式）。`lark` 域名使用 open.larksuite.com。

增量采集：`collect.py` 的每个数据源（会话转录、归档、Codex rollout、Claude 日志）把对账本的修改记录成可重放的操作，以 pickle 字节保存在 `stage/cache.pickle`（0600）。下一轮重放没有变化的数据源。只追加了内容的转录和 rollout 从上次位置续读，续读前核对已读部分末尾的指纹。其余变化整源重读。时间窗口在重放时生效。增量结果与全量扫描完全一致，`test_incremental.py` 会做比对。每天本地时间 `--full-hour`（默认 4 点）后的第一轮或距上次全量满 24 小时时重新全量扫描。也可以在 stage 目录执行 `touch full-requested` 要求下一轮全量。增量轮次只向飞书查询上一轮之后新出现的身份，已有姓名沿用；全量轮次重新核对所有人（在 V 上，全量查询约 460 次接口调用、约 2.5 分钟）。

```sh
# 只采集（无 Cloudflare），先看结果
sudo python3 systemd/install.py install --app /opt/v-usage/app --no-publish
sudo systemctl start v-usage-collect.service && sudo python3 systemd/install.py status
# 发布：令牌由人用管道写入（只输出键名），然后安装并部署
sudo python3 systemd/install.py put-token --file /etc/v-usage/cloudflare.env < token.env
sudo python3 systemd/install.py install --app /opt/v-usage/app --node "$(command -v node)" \
  --install-wrangler /opt/v-usage/tools --cloudflare-env /etc/v-usage/cloudflare.env \
  --domain usage.example.com --worker agent-usage --bucket agent-usage-private --brand-name 名字
sudo systemctl start v-usage-deploy.service
```

`--app` 必须是 root 所有且其他用户不可写的发布目录，因为持有令牌的发布用户会运行其中的代码。`remove` 停止并删除单元，默认保留数据；`--purge` 同时删除数据目录（含 `public-ids.key`）和发布用户。

### 频率与负载（2026-12-01 首尔测试机实测）

测试机为 4 核、7.6 GB 内存。其 OpenClaw 数据为 48 个会话、49 个 rollout：全量 1.3 秒，无变化的增量 0.0 秒。为估算规模，复制并放大 100 倍到独立目录（4,800 个会话、26 万条转录事件、4,800 个 rollout，响应 ID 不重复）：

| 方式 | 耗时 | 峰值内存 | 说明 |
| --- | --- | --- | --- |
| 原 `collect.py` 全量 | 37 秒 | 188 MB | dev 上的现有代码 |
| 全量（并写缓存） | 45 秒 | 271 MB | 含飞书姓名与写出，缓存 50 MB |
| 增量，无变化 | 2.5 秒 | 265 MB | |
| 增量，30–50 个会话和 rollout 有追加 | 1.5 秒 | 268 MB | 与同窗口全量逐字节一致 |

V 的规模约为放大样本的 8–10 倍（约 2 万个 rollout、90 万条原生响应）。按线性估算，全量约 6–8 分钟，增量约 15–30 秒，峰值内存约 2–2.5 GB，与原代码同量级。默认间隔定为 15 分钟，单轮耗时远小于间隔，V 也可以改为 10 分钟。V 上的实际数值在切换前并行运行时测量（`install.py status` 的 `seconds` 字段）。

### V 实测（2026-12-01，16 核 / 62 GB，只采集不发布）

V 共有 8 个 Agent 库、约 24,400 个会话和 20,200 个 rollout。

| 方式 | 耗时 | 峰值内存 | 网关 /readyz 延迟（采集前 → 采集中） |
| --- | --- | --- | --- |
| 全量 | 961 秒 | 1.9 GB | p50 2 ms → 4 ms，p95 0.28 → 1.04 秒；413 个 2 秒采样中有 23 个超过 1 秒（最长 5 秒），采集结束后也出现过 2.6 秒 |
| 增量（改进前） | 182–200 秒 | 1.9 GB | 其中 157 秒是 462 次飞书接口调用 |
| 增量（只查询新出现的身份） | 21–30 秒 | 1.9 GB | p50 1.6 → 1.6 ms，p95 0.17 → 0.24 秒，没有超过 1 秒的采样 |

缓存文件约 385 MB。V 的网关本身就有 0.3–5 秒的延迟尖峰，全量采集期间尖峰更多，所以全量只在每天 4 点运行一次；原来 Mac 每 6 小时就做一次全量。增量每 15 分钟一轮，只占约 3% 的时间，对网关没有可测出的影响。默认 15 分钟间隔合适。

## V 本机采集安装与回退参考

首次迁移的参考步骤如下。升级已有安装时沿用现有密钥、快照和登录，不再从 Mac 初始化。

1. 在 V 上以 root 放置已合并的应用，例如 `/opt/v-usage/app-<commit>`，并建立软链接 `/opt/v-usage/app`。目录须为 root 所有，其他用户不可写。
2. 先只采集：`install.py install --app /opt/v-usage/app --no-publish --no-start --global-lock /tmp/v-dashboard-global.lock`（与 Mac 的 SSH 采集共用全局锁，两边不会同时扫描），然后执行 `systemctl start v-usage-collect.service`，用 `install.py status` 查看耗时和内存。V 的 `openclaw.json` 含明文飞书应用配置，不需要 `--feishu-env`。
3. 并行核对：Mac 继续按原方式发布。把 V 的 `stage/snapshot.gz` 和 Mac 的 `snapshot.json.gz` 拷到同一处，运行 `python3 compare.py <Mac 快照> <V 快照>`。脚本只输出各天的 Token 总量、用户数和会话数，不输出姓名。除最后一天外，各完整日应一致。
4. 凭据与稳定代号密钥：
   - V 上 openclaw 用户已经用 wrangler 登录过，可写 `v-token-usage-private`，因此使用 `--wrangler-login --publisher openclaw`，不需要新建令牌。在其他机器上，可以由用户用管道写入令牌：`install.py put-token --file /etc/v-usage/cloudflare.env`，只需该账号的 Workers R2 Storage: Edit 权限。页面仍按原方式从 Mac 部署。
   - `public-ids.key` 必须沿用 Mac 上的那份，否则公开代号全部改变。用管道放到 `/var/lib/v-usage/state/public-ids.key`（0600，属主为发布用户），不打印内容，再核对两边 sha256 一致。同时把 Mac 的 `snapshot.json.gz` 放进同一目录作为初始快照，这样只能从旧快照沿用的飞书群成员姓名不会丢失。
5. 开启发布：`install.py install --app /opt/v-usage/app --publisher openclaw --wrangler-login --account-id <账号> --node /usr/local/bin/node --install-wrangler /opt/v-usage/tools --bucket v-token-usage-private --global-lock /tmp/v-dashboard-global.lock --no-deploy --no-start`（`--no-deploy`：V 的页面仍从 Mac 部署，V 上不生成会替换页面的部署单元），然后 `systemctl start v-usage-publish.service`。确认 https://v-usage.tianyi.live/ 的「数据截至」已更新，再执行 `systemctl enable --now v-usage.timer`。
6. 停止 Mac：`launchctl bootout gui/$(id -u)/com.versa.v-token-usage.sync`，保留 plist 以便回退。
7. 回退：V 上执行 `install.py remove`（数据保留），Mac 上执行 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.versa.v-token-usage.sync.plist`。两边使用同一个 R2 桶和同一份 `public-ids.key`，回退后线上数据连续。

