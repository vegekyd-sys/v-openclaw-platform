# V 自己能换 rev 的组件（selfRev）

2026-12-08。第一批：地图卡片插件 `v-map-cards`、地图节点的发布根目录 `v-map`（`V_MAP_ROOT`）。

## 为什么要有

`v-map-cards`（PR #766）和地图节点都是「热换」形态：一个不变的外壳，加上 `releases/<rev>/` 和一行字的 `current`。V 用 `apps/v-map/mcp/release.mjs` 自己 stage、check、switch，不重启 Gateway。

发布工具链原来接不住这种目录：

- `promote-to-v` 只认组件表里的目录，装出的新文件属主跟最近的已有上级目录走（#767），已有文件保留原属主。没有「这个目录必须归 openclaw」的规则，V 换 rev 要写 `releases/` 和 `current`，靠运气。
- 仓库里没有 `current`，`vlab.mjs package` 只能打 git 里已提交的文件，VLab 的 stage 也不认没有扩展名的目标。
- parity 和漂移哨兵逐字节比。V 每自己切一次 rev 就是一次「漂移」：哨兵发飞书告警，parity 变 DIVERGED，挡住后面所有发版。

所以 2026-12-08 上线 #766 时只能按 `apps/v-map/README.md`「上线」一节手工装：没有发版记录，没有 capture，parity 也不覆盖。

## 目录约定

组件表 `scripts/lib/runtime-components.mjs` 里，一个组件带 `selfRev`，就按这个约定处理：

| 角色 | 路径 | 谁写 | 发布 / 捕获 / 比对 |
|---|---|---|---|
| 外壳 shell | 其余文件（`index.js`、`hotswap-shell.mjs`、`surface.json`…） | 只有发版 | 逐字节，和别的组件一样 |
| rev | `releases/<rev>/…` | 发版或 V 自己 stage；写完不再改 | 两边都有的 rev 逐字节（不可变）；只有一边有的见下 |
| 指针 | `current`（`<rev>\n`） | 发版或 V 自己 switch | 见下 |
| 状态 | `selfRev.state` 里的模式：`history.log`、`last-good`（只有地图根）、临时文件、`releases/*.staging-*` | V 自己 | 从不发布、不捕获、不比对 |

| 组件 | V 上 | VLab 上 | stage 目标前缀 | 捕获后缀 | 构建 |
|---|---|---|---|---|---|
| `v-map-cards` | `~/.openclaw/v-map-cards` | `runtime/extensions/v-map-cards`（只通过 load path 加载） | `extensions/v-map-cards/` | `.v-map-cards` | `apps/v-map/build.mjs --cards`（rev 里 `card-tool.mjs` 改名为 `impl.mjs`） |
| `v-map` | `~/.openclaw/v-map`（`V_MAP_ROOT`） | `runtime/v-map`（共享 VLab 没有地图节点，只是字节记录；功能在 candidate 里测） | `v-map/` | `.v-map` | `apps/v-map/build.mjs --map-root`（逐字节等于 `release.mjs stage` 的结果） |

两项都是 `absentOk`（V 上还没有时不捕获，两边都没有算相等）、`blocking: true`、属主 `openclaw`。

## 各个工具怎么处理

**构建（`scripts/self-rev-release.mjs`）**：在干净的提交上跑组件的 `selfRev.build`，产出写进 `lab/release-files/<id>/<组件>/`（`current` 也在里面，提交进 git），再写一份 `lab/<id>.plan.json`。`before` 默认用 `vlab.mjs read-code` 取 VLab 的字节；VLab 已经逐字节有的文件不进发版，已有的 rev 记进 `plan.selfRev.present`。`--before none` 用于第一次发版，`--keep-current` 只发新 rev、不切换。

**`vlab.mjs package`**：多一条检查（`assertSelfRevPlan`）：`current` 必须是一行 `<rev>\n`，并且这个 rev 要么在本次发版里，要么在 `plan.selfRev.present` 里；状态文件不能进发版。

**VLab server（`lab/shared/files.mjs`）**：目标前缀加 `v-map/`；没有扩展名的文件只放行 `SELF_REV_ROOTS` 下的 `current`。这份文件在 VLab 上是手工拷贝的副本（`labs/shared-workflow/tool/`），**第一次 stage 这两个组件之前要手工更新**（见下面的迁移步骤）。测试保证 `SELF_REV_ROOTS` 和组件表一致。VLab 上新文件的属主仍按最近已有上级目录（`lab-db91-parity`，它就是 VLab 的 Gateway 用户）。

**`promote-to-v`**：plan 里这类组件的文件带 `selfRev: {role, owner, root}`，V 上的安装器：

- 文件和从组件根往下的目录都改成 `owner`（在 V 上用 `id` 解析，openclaw 是 1002:1003），只有属主可写：新文件 0644、新目录 0755，已有文件去掉 group/other 写位。原属主和权限记进 `undo.json`，`--undo` 还原。其他组件不变：新文件跟最近已有上级目录，已有文件保留原属主（#767），上传用 `tar --no-same-owner`。
- `releases/<rev>/` 下 V 已经有同样字节的文件（V 自己 stage 过同一个 rev）：不动，输出 `left alone`。
- `current` 被 V 自己切过（既不是 before 也不是 after）：默认拒绝，并说明 V 现在在哪个 rev、发版要切到哪个。`--v-current keep` 保留 V 的选择、照装其余文件；`--v-current take` 切到发版的 rev，V 原来的指针进备份，`--undo` 能还原。
- 之后照常捕获、装哨兵清单、align。

**捕获**：`captureRuns` 给这类组件加上状态文件的 `--exclude` 和 `--self-rev <id>`；清单里多一个 `selfRev` 字段，记录目录约定和捕获那一刻 `current` 指向的 rev。新增 `scripts/capture-v.mjs --name <名字>`：只读地按组件表捕获 V 的全部组件，就是 promote-to-v 第 5 步的捕获部分，给「V 自己改了」时用。

**parity（`scripts/lib/parity.mjs`）**：状态文件根本不进哈希（`find -prune`）。其余按角色判断：

| 情况 | 判定 |
|---|---|
| 外壳文件不同 | 漂移（blocking） |
| 两边都有的 rev 里文件不同 | 漂移（rev 不可变） |
| rev 只在 V 上（V 自己 stage 的） | advisory，`selfRev: 'v-staged'` |
| `current` 不同，两边指向的 rev 都在 | advisory，`selfRev: 'switched'` |
| rev 只在 VLab 上、VLab 没在用 | advisory，`selfRev: 'vlab-staged'`（stage 删不掉文件，无害） |
| `current` 指向一个不存在的 rev；VLab 在跑 V 没有的 rev | 漂移 |
| 有 pending 发版覆盖的文件 | 和以前一样按 pending 判 |

报告里多一个 `selfRev` 数组：两边各跑哪个 rev、哪些 rev 只在一边有、问题和补救命令（`capture-v.mjs` → PR → `sync-vlab-from-v.mjs`）。`sync-vlab-from-v` 会把这类 advisory 差异一起同步过去（这正是它的用途），parity 是 ALIGNED 但 V 在这里领先时也会照做。

为什么 V 自己 stage、switch 只算 advisory：这两个组件的设计就是让 V 不经发版自己改。如果算漂移，V 每改一次地图，后面所有不相关的发版都会卡在 align 上，直到有人跑一次会重启共享 VLab Gateway 的 sync。代价是 VLab 上这一块可能落后于 V；parity 每次都会把差异和补救命令列出来。改动的来源由 V 的 skill（`v-map-maintainer`）要求当天提 PR 进 git。

**漂移哨兵（`scripts/v-release-drift.py`）**：清单带 `selfRev` 时，

- 告警：外壳文件被改、删、加；捕获里已有的 rev 里有文件被改、删、加；`current` 指向的 rev 不存在（`self-rev-current-missing`）。
- 不告警，只在 `--check` 里列出：`self-rev-staged`（新 rev）、`self-rev-switched`（`current` 从捕获时的 rev 换到另一个存在的 rev）、`self-rev-pruned`（整个旧 rev 删掉，且不是当前 rev）。

**源码映射（`release/source-map.json`）**：两个新层 `v-map-cards`、`v-map` 是 exempt（我们自己的代码，来源就是 `apps/v-map`）。

**地图发布根的 `manifest.json`**：`release.mjs stage` 原来写 `stagedAt` 和源目录的绝对路径，同一个 rev 每次 stage 出来字节都不同，rev 就没法当作不可变来比。现在只写 `{rev, files}`，时间和来源记进 `history.log`。在 V 上，`/opt/v-map/mcp-<rev>/mcp/release.mjs` 换成新版之前，V 自己 stage 出来的仍是旧格式。这不算错：捕获和 sync 用的都是 V 的原字节，只是它和构建器产出的同名 rev 会差一个 `manifest.json`。

## 一个改动怎么走（以后的常规路径）

1. 在分支上改 `apps/v-map`，单测，合入 dev（要 Tianyi 授权）。
2. `node scripts/self-rev-release.mjs --component v-map-cards --id <id>`，提交 `lab/release-files/<id>/` 和 plan，合入 dev。
3. `vlab.mjs package` → `stage` → `deploy` → 验收 → `accept`（第 4 节的流程不变）。
4. `node scripts/promote-to-v.mjs --release <id> --name <V 发版名> --owner <o> --apply`：装到 V（属主 openclaw），捕获，装哨兵清单，align。不重启 Gateway：外壳每次调用都会读 `current`。

V 自己改的路径：V 用 skill 改了、换了 rev → 哨兵只记录不告警 → parity 列出差异和补救命令 → 当天：`capture-v.mjs` → PR（同时带上 V 那次改动的源码）→ `install-v-release-drift.sh` → `sync-vlab-from-v.mjs --apply`。

## 迁移：V 上手工装的两个目录

2026-12-08 01:4x CST 只读看过：V 上还没有 `~/.openclaw/v-map-cards` 和 `~/.openclaw/v-map`；`/opt/v-map/mcp-0.1.0-mcp-2664f9f8`（root）已经在了。上线会话正在按 README 手工装。下面两种情况都写了。不论哪种，**先做第 0 步**。

**0. 本 PR 经 Tianyi 授权合入 dev 后，更新 VLab 上的 server 副本**（不然 stage 会拒绝 `current` 和 `v-map/`）：

```bash
ssh vlab91 'sudo cp -a /srv/vlab-production-mirror/labs/shared-workflow/tool/files.mjs /srv/vlab-production-mirror/labs/shared-workflow/tool/files.mjs.before-self-rev-20261208'
```

然后把 dev 的 `lab/shared/files.mjs` 拷过去（root 0644），用 `node lab/vlab.mjs read-code --target v-map/current` 确认能用（文件不存在时返回 `sha256: null`，不报 "Not a runtime code target"）。

**02:1x CST 用本分支跑了一次只读 parity，V 上两个目录都已经装好**：`v-map-cards` 在跑 `0.1.0-bc21822d`，`v-map` 在跑 `0.1.0-36294977`。和本分支 `build.mjs --cards` / `--map-root` 的产出对比，字节全部相同，只有一处例外：`v-map/releases/0.1.0-36294977/manifest.json` 是旧版 `release.mjs` 写的，带 `stagedAt`。parity 是 DIVERGED，原因只有一个：`v-map-cards` 的 5 个外壳文件 VLab 上没有。两个 rev 和 `current` 都按设计报成 advisory，并给出补救命令。所以按 A 走。

**A. 已经手工装好（预计是这种）**：V 已经领先，按「V 自己改了」接管。

1. 核对属主和权限，有不对的就改：
   ```bash
   ssh v 'sudo find /home/openclaw/.openclaw/v-map-cards /home/openclaw/.openclaw/v-map \( ! -user openclaw -o -perm /022 \) -ls'
   ```
   有输出时执行 `sudo chown -R openclaw:openclaw <目录>` 和 `sudo chmod -R go-w <目录>`。
2. 捕获：`node scripts/capture-v.mjs --name <V 当前发版名>-map-adopt-20261208`。会生成 `.v-map-cards` 和 `.v-map` 两份捕获，`selfRev.current` 记下当前 rev。用 PR 提交 manifest 合入 dev（要授权）。
3. 哨兵：按 `capture-v.mjs` 打印的命令跑 `install-v-release-drift.sh`，它会同时装上新版 `release-drift.py`。`--check` 应该是 0 findings。
4. VLab 跟上：`node scripts/sync-vlab-from-v.mjs --name <同上> --owner <o> --apply`。前提是 VLab 没有 pending 发版。这一步会重启共享 VLab Gateway。共享 Gateway 的配置不加载这两个目录，所以只是字节跟上；要在共享 VLab 里用卡片，另外加 load path。
5. `node scripts/vlab-v-parity.mjs` 应该是 ALIGNED，`self-rev` 两行的 V 和 VLab 一致；然后 `vlab.mjs align`。
6. 建议一起做：把 `/opt/v-map/mcp-<rev>` 换成本 PR 之后 `build.mjs --mcp` 的产物，V 自己 stage 出来的 `manifest.json` 就是新格式。这一项不是组件，仍然手工装，属主 root。

**B. 还没手工装**：不要手工装，直接走第一次发版。

1. `node scripts/self-rev-release.mjs --component v-map-cards --id map-cards-first-20261208 --before none`，`v-map` 同理（`--id map-root-first-20261208`）。提交，合入 dev（要授权）。
2. 两个 plan 合成一个，或者分两次发版：`vlab.mjs package`（`baseRelease` 填 `status` 返回的值）→ `stage` → `deploy` → 验收 → `accept`。
3. `promote-to-v.mjs --apply`：建 `~/.openclaw/v-map-cards`、`~/.openclaw/v-map`，属主 openclaw，捕获，装哨兵清单，align。
4. 配置改动和 README「上线」一节一样：`plugins.load.paths`、`allow`、`entries`，节点的 `V_MAP_ROOT` 指向 `~/.openclaw/v-map`。这一步在 `v-self-restart --while-stopped` 里做，Gateway 只重启这一次。promote-to-v 不写配置。

## 没做的

- `/opt/v-map/mcp-<rev>`（节点 MCP server 的固定外壳）和上海转发仍然手工装。它们是 root 属主、按 rev 分目录，V 不需要自己改。以后可以做成 sidecar 组件。
- 共享 VLab 没有地图节点，`runtime/v-map` 只是字节记录。
- 哨兵不校验 V 自己 stage 的新 rev 的内容。rev 名带内容哈希，但校验它要在 Python 里重算各组件的 rev 规则，先不做；只要有了捕获，这个 rev 就和其他 rev 一样受保护。
