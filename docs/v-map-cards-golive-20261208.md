# 地图卡片上线记录（已在 V 上线，2026-12-08 CST）

本文只是记录，记的是已经在生产 V 上线的变更，不含任何未上线的代码。

- 变更内容：PR #766（`apps/v-map`：卡片插件 `v-map-cards`、v_map 节点改成 releases 模式、skill `v-map-maintainer`）。合入 dev 的提交是 `96d3c5417f68aef0d6d4555f8b25c56d658ce2c7`。
- 授权：Tianyi 在地图会话里说「地图这个版本我们先上一版，让线上的地图卡片可以用，按照gateway重启一次的方式做，通知monitor合入」。决定手工安装之后，又在 Monitor 会话里说「可以，按手工装继续」。
- 上线后又做了三次不重启的更新，见「上线后的更新（都没有重启 Gateway）」一节。截至 2026-12-08 15:23 CST，V 上在用的版本如下：
  - v_map `0.1.0-0714592e`
  - 卡片 `0.1.0-f5ccf275`（PR #776：打电话 / 打车过去 / 导航）
  - 上海转发 `v-map-0.1.0-c7d0946d`

## 为什么手工装，不走 promote-to-v

卡片插件的目录里要有 `current` 文件和 `releases/<rev>/`，而且要 openclaw 能写，这样 V 才能用 `release.mjs cards stage/switch` 自己换版本。promote-to-v 做不到这几点：

- 它只认已经登记的组件，v-map-cards 没登记；
- 打包时只能取仓库里已有的文件，`current` 不在仓库里；
- 装出来的文件属主是 root、权限 0644。

所以照 `apps/v-map/README.md`「上线」一节的做法：在主机上用 `build.mjs` 从同一个 dev 提交构建，和昨晚地图节点 `/opt/v-map` 的装法一样。

后果：
- 这次没有 release，也没有 capture。
- parity 不覆盖下面这几个目录。
- PR #767（promote-to-v 新文件属主修复）这次没机会验证，因为没有新文件经过 promote-to-v。

promote-to-v 支持这类插件，另开会话在做。

## 版本与文件

源码是 `git archive 96d3c541 apps/v-map`，tar 的 sha256 是 `9be680c23b2f52cea407233b0367ecda5eb7720285c2378630bc97acea0f9b86`。本机先构建一次，再在 VLab 和 V 上各构建一次，三处每个文件的 sha256 都一致。

### 卡片插件 v-map-cards，rev `0.1.0-bc21822d`

| 文件 | sha256 |
|---|---|
| `current` | `aed4884ed33ee4c8e2e4e0fd0fe2a18858d020a831f5ddf209e6c2f6bdb04cab` |
| `hotswap-shell.mjs` | `2886beb727690c8ec3d6930bac2763bfda160add9434df44aad05a8cf3158075` |
| `index.js` | `2ae6b571cdeae69b2b56c9242aaa6ee18ee74ae048cc565538bf27865ee416ce` |
| `openclaw.plugin.json` | `73970dcf49ccfb983f03ed301ad4082ff3260d5e956d33163f090c931667f98a` |
| `package.json` | `c6490532d4ba50b7bb3e629617498456696f23ee984ac50e9aa7f3c827117f00` |
| `surface.json` | `bd3e67a6a9e18b924bc1f34e4dcb534ce5b4635658cc8c80e679656410758cc0` |
| `releases/0.1.0-bc21822d/amap.mjs` | `7bd381af0df57293ef7236817cbf0b0f017bc2c531f1e26af700731faeff398d` |
| `releases/0.1.0-bc21822d/cards.mjs` | `ca2072fc86b2808e16aab7cf48dcb94e1a7a662dbe0bfb2ae4f39bce7d97412c` |
| `releases/0.1.0-bc21822d/feishu.mjs` | `20671c3b714f8fc063de3202a8f090acff349c61ed2f915084d63e2319c785d3` |
| `releases/0.1.0-bc21822d/impl.mjs` | `440dc8ff7b7cee6fbd58c26bfeff33f6dc6dde7411d983c488101176de1b7348` |
| `releases/0.1.0-bc21822d/relay.mjs` | `cbe99e80c45490e10f3ecb8410441e6d27a505b8814faa4dadf62cda7dc4685a` |
| `releases/0.1.0-bc21822d/surface.json` | `bd3e67a6a9e18b924bc1f34e4dcb534ce5b4635658cc8c80e679656410758cc0` |

### 节点 MCP server（固定位置），`0.1.0-mcp-2a919a86`

| 文件 | sha256 |
|---|---|
| `impl/amap.mjs` | `7bd381af0df57293ef7236817cbf0b0f017bc2c531f1e26af700731faeff398d` |
| `impl/cards.mjs` | `ca2072fc86b2808e16aab7cf48dcb94e1a7a662dbe0bfb2ae4f39bce7d97412c` |
| `impl/impl.mjs` | `b11924e93d47ec7bd5ab8a29c65f825d89111471f9250708ed457c08e8fdafb2` |
| `impl/relay.mjs` | `cbe99e80c45490e10f3ecb8410441e6d27a505b8814faa4dadf62cda7dc4685a` |
| `mcp/release.mjs` | `d0d2e4745535b53bc03efe581635468b36070cf89b028da46034fc04c0049786` |
| `mcp/server.mjs` | `8632fd0d385d4f9ad9b2e6148d2d87d4b8be5c374944d8f570c8246d1a0c3420` |
| `mcp/surface.json` | `dffdc13ccd57923c6e78926634efd1d11e2e1718df705b02c8ef6622d8d3a224` |

### v_map 的发布目录（`V_MAP_ROOT`），rev `0.1.0-36294977`

由 `release.mjs stage` 和 `switch` 生成。实现文件的 sha 和上面相同，`card-tool.mjs` 就是卡片插件里的 `impl.mjs`。`manifest.json` 和 `history.log` 里带时间，VLab 和 V 上不一样，这是预期的。switch 时实测了一次：V 经上海转发 164 ms，VLab 直连 1434 ms。

### skill `v-map-maintainer`

`SKILL.md` 的 sha256 是 `a73f33d12c9467dea20db568bb300c5cedc1dbfcdecc14477e687f48abb596d2`。

### 停机写配置的脚本

在 V 上是 `/opt/v-map/configure-v-map-cards.mjs`，属主 root，权限 755，sha256 `7b5629e5e0ad445ce2e58a095a593cde5188a27afe2121cf2995e3cfdc3e8d84`。全文见文末附录。

## 安装位置（VLab 与 V 一一对应）

| | V | 共享 VLab（db91-parity） | 属主与权限 |
|---|---|---|---|
| 卡片插件 | `/home/openclaw/.openclaw/v-map-cards` | `$D/state/v-map-cards` | 运行用户；目录 755，文件 644；组和其他人都不能写 |
| 节点 server | `/opt/v-map/mcp-0.1.0-mcp-2a919a86` | `$D/v-map-node/mcp-0.1.0-mcp-2a919a86` | V 上是 root，VLab 上是 lab 用户 |
| `V_MAP_ROOT` | `/home/openclaw/.openclaw/v-map` | `$D/state/v-map` | 运行用户，755/644 |
| placesFile | `/home/openclaw/.openclaw/node-map/v-map-state/places.json` | `$D/v-map-node/map-state/places.json` | 节点写入，Gateway 读取 |
| keyFile | `/home/openclaw/.openclaw/secrets/amap-web-key` | `$D/state/secrets/amap-web-key` | 600；不打印，只核对指纹 |
| relayUrls | `http://127.0.0.1:26496`、`http://127.0.0.1:26498` | 不写：VLab 没有上海转发 | — |
| skill | `~/makaron-openclaw/.openclaw-local/workspace/skills/v-map-maintainer/` | `$D/workspace/w1/skills/v-map-maintainer/` | 运行用户 |

`$D` = `/srv/vlab-production-mirror/labs/instances/db91-parity`。旧的节点 server `/opt/v-map/mcp-0.1.0-mcp-2664f9f8` 留着，回退时用。

## 两份配置的改动

V 的主配置 `/home/openclaw/.openclaw/openclaw.json` 和 worker 配置 `experiments/agent-worker-isolation-v1/worker-openclaw.json` 改动完全一样，在 `v-self-restart --while-stopped` 停机期间写入：

```diff
 plugins.load.paths:
+  /home/openclaw/.openclaw/v-map-cards
 plugins.allow:
+  v-map-cards
 plugins.entries:
+  "v-map-cards": {"enabled": true, "config": {
+    "placesFile": "/home/openclaw/.openclaw/node-map/v-map-state/places.json",
+    "keyFile": "/home/openclaw/.openclaw/secrets/amap-web-key",
+    "relayUrls": ["http://127.0.0.1:26496", "http://127.0.0.1:26498"]}}
```

写入之前的原字节：`/var/backups/v-config/v-map-cards-apply-20261207T180111-{0-openclaw,1-worker-openclaw}.json`，对应的 undo 记录是 `v-map-cards-apply-20261207T180111.json`。写入前两份配置的 sha 前缀分别是 `17bee2e517527e62` 和 `cd181d414fd78582`。v-self-restart 自己也备份了一份。

VLab 的两份配置是 `state/shared-vlab-20260909-v3/{openclaw,worker-openclaw}.json`，改法相同，只是没有 relayUrls。undo 在 vlab91 的 `/var/backups/v-config/v-map-cards-apply-20261207T175034.json`。

节点配置 `/home/openclaw/.openclaw/node-map/openclaw.json`，只重启节点，不重启 Gateway：

```diff
 nodeHost.mcp.servers.v.args:
-  ["/opt/v-map/mcp-0.1.0-mcp-2664f9f8/mcp/server.mjs"]
+  ["/opt/v-map/mcp-0.1.0-mcp-2a919a86/mcp/server.mjs"]
 nodeHost.mcp.servers.v.env:
+  "V_MAP_ROOT": "/home/openclaw/.openclaw/v-map"
```

改之前的备份：`/var/backups/v-config/v-map-node-openclaw.json.before-releases-20261208T0158`。

## 时间线（CST）

| 时间 | 事件 |
|---|---|
| 12/08 01:46 | 取得共享 VLab 的 lease `map-cards-766`。取之前 lease 和 pending 都是空的。 |
| 01:47–01:50 | VLab：构建、核对 sha、装 skill，v_map stage 并 switch。 |
| 01:50:33–01:51:23 | VLab 停机写配置并重启，pid 1765605 → 2503197。日志有 `v-map-cards: running rev 0.1.0-bc21822d`，守卫 registered，没有 suspicious ownership。 |
| 01:52 | VLab 节点改成 releases 模式，只重启节点，Gateway pid 不变，`v_map` 在线。 |
| 01:53–01:54 | VLab 私聊（vds）：目的地卡 5 家带图；接着用文字发「我选 1. …」，出地图卡（带图、导航、店铺详情）。注意这里的「选这家」不是真点按钮，而是手动发了按钮会发出的那句话。按钮回调只在 candidate 里用假飞书验证过。 |
| 01:55–02:00 | V：构建并核对 sha；v_map stage 和 switch（经转发 164 ms）；装配置脚本，plan 通过；备份节点配置；核对 #765 的三个文件仍在线（1e8c641d / 717854be / 28d99bb3），key 文件指纹正常。 |
| 01:56 | 通知语音线程。 |
| 02:01:08 | 停 nightshift-workboard，开始 `v-self-restart`（id `20261208-020108-235f`）。 |
| 02:03:12 | Gateway ready（readySeconds 121），pid 3283312 → 3517016，40g 堆参数还在。postChecks 全 0，worker 池 2 个，streams 4/4。 |
| 02:03 | 拉起 nightshift-workboard。 |
| 02:04:04 | V 节点改成 releases 模式，只重启 v-map-node，Gateway pid 不变，`node.list` 有 `v_map`。 |
| 02:04:30 | 私聊第一次验收：/vds 只回了「我先查…」就结束了回合，没有调用工具。查下来是新线程（02:05:04 建），109 个动态工具里有 `v_map` 和 `map_card`，是模型只输出了一句前导语就收尾。 |
| 02:10:31 | 私聊第二次验收，写明「用 v_map 查，再用 map_card 发目的地卡」：守卫放行 v_map（why=public），目的地卡 5 家带图。 |
| 02:16 | 共享 VLab `vlab.mjs align`：parity ALIGNED，比对了 18,932 个文件；lease 已释放。parity 不覆盖 v-map-cards、v_map 的 releases 目录、`/opt/v-map` 和 skill，这几处是在 VLab 和 V 上各自用同一个 tar、同一条命令装的，sha 见上表。 |

## 重启后核对（V）

- 日志里 `v-map-cards: running rev 0.1.0-bc21822d` 有 3 行（Gateway 1 行，两个 worker 各 1 行），`v-node-tool-guard: registered` 也是 3 行。
- 当天文件日志里 suspicious ownership 为 0 条。
- `v-map-cards.hotswap.status`：rev 和 current 都是 `0.1.0-bc21822d`，lastError 和 currentError 都是 null。
- 重启恢复路径里没有长时间扫描：只有 v-session-relay 的 recovery done，计数全为 0。
- liveness：02:04:40 有一条预热期的警告（ELU=1，p99 351 ms），之后没有长停顿。

## 上线后的更新（都没有重启 Gateway）

| 部分 | 原来 | 现在 | 来源 |
|---|---|---|---|
| 上海转发（上海机器 `/opt/v-voice-amap-relay/current`） | `v-map-0.1.0-fdbf9e18`（12-07 14:36 装，不带 `/staticmap` 和 `poi`） | `v-map-0.1.0-c7d0946d` | dev `96d3c541`，`build.mjs --relay` |
| v_map（`/home/openclaw/.openclaw/v-map/current`） | `0.1.0-36294977` | `0.1.0-0714592e` | PR #774，dev `a201cf3e` |
| 卡片（`/home/openclaw/.openclaw/v-map-cards/current`） | `0.1.0-bc21822d` | `0.1.0-ef9f37ea` | PR #774，dev `a201cf3e` |

**PR #774 改了什么**
- v_map 回给模型的文字，结尾加了一行回复方式：
  - 两家及以上：用 map_card 发目的地卡（kind=pick）；
  - 一家：发地图卡（kind=place）；
  - route 和距离：不加。
- 语音直调（`details:true`）不加这一行，由单元测试锁定。
- map_card 发完目的地卡后，回执里提醒模型：用户点选后，先发那一家的地图卡。
- 参数、返回结构、守卫、两个 surface 都没有改，所以节点和 Gateway 都不用重启。
- 授权：Tianyi 说「可以，让地图会话改成默认发卡片」「好了直接上，上完验收，做到完成为止」。
- 合入前的验证：VLab candidate，/vds，5 条多店问法，问题里都不带「卡片」二字，目的地卡 5/5（门槛是 4）。

| 时间（CST） | 事件 |
|---|---|
| 02:16–02:17 | **上海转发换到 c7d0946d**。<br>换之前备份了 `/var/backups/v-voice-amap-relay/opt-before-c7d0946d-202612080216.tgz` 和 unit 副本，并在备用端口试跑：`/health` ok，`/staticmap` 无 key 返回 401。<br>旧接口 `/search` 经 V 的两条隧道比对，换前换后去掉 `ms` 后逐字相同，语音不受影响。<br>`/find` 带 POI id，`/staticmap` 返回 200 image/png。 |
| 03:04 | 核对版本：V 当时的两个 rev 和 dev `a201cf3e` 合入前的构建一致。从 `a201cf3e` 构建出 `0714592e` / `ef9f37ea`，上传到 V。 |
| 03:04 | **在 V 上 stage**：v_map `check` ok（7 calls），卡片 `check` ok。staged 文件的 sha256 和本机构建逐个一致（见下）。 |
| 03:05:17 | **v_map 切到 `0714592e`**：live 探测经转发 360 ms，`needsNodeRestart: false`；03:05:29 loaded，03:05:30 proven。 |
| 03:05:21 | **卡片切到 `ef9f37ea`**：Gateway 日志 `v-map-cards: running rev 0.1.0-ef9f37ea (was 0.1.0-bc21822d)`。 |
| 03:05 | **语音直调比对**：`tools.invoke` v_map find（日料 @ 上海新天地，`details:true`），换前换后的输出去掉 `ms` 后逐字相同（9,255 字），结尾没有提示行。 |
| 03:05:54 | **私聊验收**：Tianyi 的私聊里发「新天地附近有什么好吃的日料」，不带「卡片」二字。<br>03:06 V（/vds）调用 v_map，自动发出目的地卡，卡上有地图图片、每家的「选这家」和导航按钮。另附一句说明「卡片已经发给你了……点一家，我再把路线给你」。 |
| 03:07 | **复核**：Gateway pid 3517016、v-map-node pid 3519895，都和换前相同。`v-map-cards.hotswap.status` 的 rev/current 都是 `0.1.0-ef9f37ea`，lastError/currentError 都是 null。 |

staged 文件的 sha256（V 和本机一致）：

| 文件 | sha256 |
|---|---|
| `impl.mjs`（v_map） | `683410b6a47e438be8cbda9a005fa93b21214e7fc576daf2b21e7e8e4ba97ebb` |
| `card-tool.mjs`（卡片里叫 `impl.mjs`） | `507d452ec4499f43a0e357c2b2448327c6f0ed4305be19e634355154634340c1` |
| `cards.mjs` | `ca2072fc86b2808e16aab7cf48dcb94e1a7a662dbe0bfb2ae4f39bce7d97412c` |
| `amap.mjs` | `7bd381af0df57293ef7236817cbf0b0f017bc2c531f1e26af700731faeff398d` |
| `feishu.mjs` | `20671c3b714f8fc063de3202a8f090acff349c61ed2f915084d63e2319c785d3` |
| `relay.mjs` | `cbe99e80c45490e10f3ecb8410441e6d27a505b8814faa4dadf62cda7dc4685a` |
| `plugin/surface.json`（v_map，未变） | `dffdc13ccd57923c6e78926634efd1d11e2e1718df705b02c8ef6622d8d3a224` |
| `cards-plugin/surface.json`（未变） | `bd3e67a6a9e18b924bc1f34e4dcb534ce5b4635658cc8c80e679656410758cc0` |

### 卡片按钮改成 打电话 / 打车过去 / 导航（PR #776，12-08 15:15）

| 部分 | 原来 | 现在 | 来源 |
|---|---|---|---|
| 卡片（`/home/openclaw/.openclaw/v-map-cards/current`） | `0.1.0-ef9f37ea` | `0.1.0-f5ccf275` | PR #776，dev `39bc4492` |
| 发布脚本（新目录，和旧的并排） | `/opt/v-map/mcp-0.1.0-mcp-2a919a86/mcp/release.mjs`（还在，节点仍从这里跑 `server.mjs`） | `/opt/v-map/mcp-0.1.0-mcp-3e0265a5/mcp/release.mjs` | 同上，`build.mjs --mcp` |

**改了什么**
- 每个地点都有三个按钮：
  - 打电话（`tel://`）；
  - 打车过去：quick 回调，以点的人的身份发「帮我打车去 名字（城市地址），先报价，我确认了再叫」；
  - 导航。
- 地址单独一行灰字，长按可复制。
- 去掉「选这家」。
- 旧的 `release.mjs` 会检查「我选 N.」，新卡片过不了，所以新的发布脚本装进了新目录。`server.mjs` 字节不变（`8632fd0d…`），节点没有换。
- v_map 不用换：它的 rev 会变，只是因为 `cards.mjs` 被打包进了它的 releases，运行时用不到。
- `cards-plugin/surface.json` 没改，工具说明里还写着「我选 N.」，留到下一次计划内的重启再改。

**授权**：Tianyi「批准 不要重启gateway」（经 Monitor 转达）。

**合入前**：
- CI 在 head `ace5e295` 上全绿，用 `--match-head-commit` 合入。
- VLab candidate /vds 通过（`lab/candidate/v-map-cards.mjs` 改为点第 2 行的「打车过去」）：
  - 目的地卡 3 行，每行有打车过去和导航，有电话的 2 行带打电话，没有「选这家」；
  - 点击后「帮我打车去 …，先报价，我确认了再叫」以用户身份进了同一个会话；
  - V 发了那一家的地图卡（打电话 / 打车过去 / 导航），两张卡都有图；
  - 共享 VLab 没动。

| 时间（CST） | 事件 |
|---|---|
| 15:15 | 新发布脚本装进 `/opt/v-map/mcp-0.1.0-mcp-3e0265a5`（root 属主，0755/0644），和本机构建逐字节一致；旧目录没动。 |
| 15:15:37 | **切换前**：Gateway pid 3517016，hotswap `rev`/`current` 都是 `0.1.0-ef9f37ea`，lastError 为 null。<br>`cards stage`（新脚本）：`0.1.0-f5ccf275`，check ok。 |
| 15:15:43 | **`cards switch 0.1.0-f5ccf275`**：ok，from `0.1.0-ef9f37ea`。 |
| 15:16 | **直调**：`tools.invoke` 不走飞书地调一次 `map_card`（pick，3 个 id），没发任何消息。<br>返回的文字版带上了电话。hotswap `rev`/`current` 都是 `0.1.0-f5ccf275`，`active` 只有这一个，lastError 为 null。 |
| 15:16 | **私聊**：以 Tianyi 身份在私聊发「新天地附近有什么咖啡馆？（测试新版地图卡片）」。<br>V（/vds）发出新版目的地卡，带地图、每家地址和「打车过去」「导航」按钮。 |
| 15:20:49 | **打车（只到报价）**：Tianyi 不在电脑前，没有在客户端上点按钮。改为以他的身份发出按钮会发的原话：「帮我打车去 Manner Coffee(上海新天地南北里店)（上海市马当路119号103室(新天地)），先报价，我确认了再叫」。<br>V 读了滴滴 skill，15:22 回复「滴滴 MCP Key 失效了，请用滴滴出行 App 扫码重新获取」，并附重新授权二维码。没有报价，也没有下单。 |
| 15:23 | **复核**：Gateway pid 3517016、v-map-node pid 3519895，都和切换前相同。hotswap `rev`/`current` `0.1.0-f5ccf275`，lastError null。 |

staged 文件的 sha256（V 和本机构建一致）：

| 文件 | sha256 |
|---|---|
| `impl.mjs`（即 `card-tool.mjs`） | `a4e98228b705e37ccb92cf3a008eaa244b68258a5615ee0a3f51ce6f312f3af5` |
| `cards.mjs` | `b35ec0f263c51d8910746816e81cfb640efba6d2902001db70a45e8193c03f90` |
| `amap.mjs` / `feishu.mjs` / `relay.mjs` / `surface.json` | 未变（同上表） |
| `/opt/v-map/mcp-0.1.0-mcp-3e0265a5/mcp/release.mjs` | `0a1112c18492ef00d4dd2c871f03e69f621212f2e495d7d565ae6dda9c1456b0` |

## 已知差异与待办

- **滴滴 MCP Key 已失效**（12-08 15:22 V 报告）：「打车过去」要等 Tianyi 用滴滴出行 App 扫 V 发来的码重新授权后才能报价。卡片这一侧已经通了。
- **「打车过去」「打电话」还没有在手机上真人点过。** 按钮回调已在 VLab 验证过（签名的 card.action.trigger）；V 上这次是直接发原话代替的。
- `cards-plugin/surface.json` 的工具说明还是「pick=…点了会发来「我选 N. …」」，下一次计划内重启时改掉。
- ~~「选这家」还没有真人点过~~：PR #776 已经去掉了「选这家」。
- ~~V 上的店名行暂时不能进高德店铺页~~：12-08 02:17 换了上海转发（c7d0946d）后已带 POI id，静态图也改走转发。
- /vcc、worker、/vcodex 这次都没有在 V 上逐个验收；VLab candidate 跑过 worker、vds、vcodex。
- PR #767 这次没有机会验证。

## 回退

- **卡片代码（不重启）**：`node /opt/v-map/mcp-0.1.0-mcp-3e0265a5/mcp/release.mjs cards rollback <rev> --cards-root /home/openclaw/.openclaw/v-map-cards`（以 openclaw 身份、`/opt/node-v22.23.1/bin/node` 运行）。
  - 要撤回 #776（回到「选这家」那一版），`<rev>` 填 `0.1.0-ef9f37ea`；
  - 要撤回 #774，`<rev>` 填 `0.1.0-bc21822d`。
  - 回退只是把 `current` 改回已 staged 的旧 rev，不重新检查，新旧脚本都能用。
- **v_map 代码（不重启）**：`node …/mcp/release.mjs rollback [<rev>] --root /home/openclaw/.openclaw/v-map`。要撤回 #774，`<rev>` 填 `0.1.0-36294977`。
- **上海转发（只重启转发）**：`ssh voice-devices-via-v 'cd /opt/v-voice-amap-relay && sudo -n ln -sfn /opt/v-voice-amap-relay/v-map-0.1.0-fdbf9e18 current.new && sudo -n mv -T current.new current && sudo -n systemctl restart v-voice-amap-relay'`。
- **节点退回固定目录形态（只重启节点）**：
  ```bash
  sudo install -m 600 -o openclaw -g openclaw /var/backups/v-config/v-map-node-openclaw.json.before-releases-20261208T0158 /home/openclaw/.openclaw/node-map/openclaw.json
  sudo systemctl restart v-map-node
  ```
- **整个卡片插件下线（要重启一次 Gateway）**：
  ```bash
  sudo v-self-restart --reason "v-map-cards: off" --requested-by <who> --ready-timeout 3600 \
    --while-stopped "/opt/node-v22.23.1/bin/node /opt/v-map/configure-v-map-cards.mjs undo /var/backups/v-config/v-map-cards-apply-20261207T180111.json"
  ```
  undo 会逐字节恢复写入前的两份配置；如果配置在这之后又被改过，undo 会拒绝执行。确认恢复以后，再删 `/home/openclaw/.openclaw/v-map-cards`。

## 附录：configure-v-map-cards.mjs

```js
#!/usr/bin/env node
// Turn the v-map-cards plugin (apps/v-map/cards-plugin, tool map_card) on in BOTH configs the
// Gateway runs with (main openclaw.json and the Worker's worker-openclaw.json), or put back the
// exact bytes an apply replaced. Modelled on scripts/configure-v-node-tool-guard.mjs.
//
//   node configure-v-map-cards.mjs plan|apply --config F --worker-config F --plugin-dir D \
//        --places-file F --key-file F [--relay URL,URL] [--unit NAME|none] [--undo-dir D]
//   node configure-v-map-cards.mjs undo <undo.json> [--unit NAME|none]
//
// apply/undo refuse while --unit is active (a plugins.* write under a running Gateway reloads
// plugins and can close the Worker pool). Inside `v-self-restart --while-stopped` the config paths
// default to V_SELF_RESTART_CONFIG / V_SELF_RESTART_WORKER_CONFIG. Prints only plugins.load.paths,
// plugins.allow and this plugin's entry; never the rest of a config.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const ID = "v-map-cards";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const norm = (p) => String(p).replace(/\/+$/u, "");
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const argv = process.argv.slice(2);
const cmd = argv.shift();
const opt = { unit: "openclaw-gateway.service", undoDir: "/var/backups/v-config", config: process.env.V_SELF_RESTART_CONFIG, workerConfig: process.env.V_SELF_RESTART_WORKER_CONFIG };
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const m = /^--([a-z-]+)$/u.exec(argv[i]);
  if (!m) { rest.push(argv[i]); continue; }
  opt[m[1].replace(/-([a-z])/gu, (_, c) => c.toUpperCase())] = argv[++i];
}

function refuseIfRunning() {
  if (!opt.unit || opt.unit === "none") return;
  let state = "";
  try { state = execFileSync("systemctl", ["is-active", opt.unit], { encoding: "utf8" }).trim(); } catch (e) { state = String(e.stdout ?? "").trim(); }
  assert(!["active", "activating", "reloading", "deactivating"].includes(state), `${opt.unit} is ${state}: write plugins.* only while the Gateway is stopped`);
}

function writeLike(file, bytes) {
  const st = fs.statSync(file);
  const tmp = `${file}.v-map-cards-tmp-${process.pid}`;
  fs.writeFileSync(tmp, bytes, { mode: st.mode & 0o7777 });
  fs.chownSync(tmp, st.uid, st.gid);
  fs.chmodSync(tmp, st.mode & 0o7777);
  fs.renameSync(tmp, file);
}

function edit(config) {
  const c = clone(config);
  const p = (c.plugins ??= {});
  assert(p.enabled !== false, "plugins.enabled is false");
  assert(!(Array.isArray(p.deny) && p.deny.includes(ID)), `plugins.deny lists ${ID}`);
  const changes = [];
  const paths = ((p.load ??= {}).paths ??= []);
  if (!paths.some((x) => norm(x) === norm(opt.pluginDir))) { paths.push(opt.pluginDir); changes.push(`plugins.load.paths: + ${opt.pluginDir}`); }
  if (Array.isArray(p.allow) && p.allow.length > 0 && !p.allow.includes(ID)) { p.allow.push(ID); changes.push(`plugins.allow: + ${ID}`); }
  const entry = { enabled: true, config: { placesFile: opt.placesFile, keyFile: opt.keyFile, ...(opt.relay ? { relayUrls: opt.relay.split(",").map((s) => s.trim()).filter(Boolean) } : {}) } };
  const before = (p.entries ??= {})[ID];
  if (JSON.stringify(before) !== JSON.stringify(entry)) { p.entries[ID] = entry; changes.push(`plugins.entries.${ID}: ${before === undefined ? "" : `- ${JSON.stringify(before)} `}+ ${JSON.stringify(entry)}`); }
  return { config: c, changes };
}

function checkDir(dir) {
  const problems = [];
  const st = fs.statSync(dir);
  if (st.mode & 0o022) problems.push(`${dir} is group/other writable`);
  for (const f of ["index.js", "hotswap-shell.mjs", "surface.json", "openclaw.plugin.json", "package.json", "current"]) if (!fs.existsSync(path.join(dir, f))) problems.push(`${f} missing`);
  const rev = fs.readFileSync(path.join(dir, "current"), "utf8").trim();
  if (!fs.existsSync(path.join(dir, "releases", rev, "impl.mjs"))) problems.push(`releases/${rev}/impl.mjs missing`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "openclaw.plugin.json"), "utf8")).id, ID);
  return { rev, owner: `${st.uid}:${st.gid}`, mode: (st.mode & 0o777).toString(8), problems };
}

if (cmd === "plan" || cmd === "apply") {
  for (const k of ["config", "workerConfig", "pluginDir", "placesFile", "keyFile"]) assert(opt[k] && path.isAbsolute(opt[k]), `--${k} must be an absolute path`);
  const dir = checkDir(opt.pluginDir);
  assert.deepEqual(dir.problems, [], dir.problems.join("; "));
  assert(fs.existsSync(opt.keyFile), "key file missing");
  const files = [opt.config, opt.workerConfig].map((file) => {
    const bytes = fs.readFileSync(file);
    const { config, changes } = edit(JSON.parse(bytes));
    return { file, bytes, next: Buffer.from(`${JSON.stringify(config, null, 2)}\n`), changes };
  });
  const report = { plugin: { dir: opt.pluginDir, ...dir }, configs: files.map((f) => ({ file: f.file, sha: sha(f.bytes).slice(0, 16), sameFormat: Buffer.from(`${JSON.stringify(JSON.parse(f.bytes), null, 2)}\n`).equals(f.bytes), changes: f.changes })) };
  if (cmd === "plan") { console.log(JSON.stringify(report, null, 2)); process.exit(0); }
  refuseIfRunning();
  const stamp = new Date().toISOString().replace(/[-:]/gu, "").replace(/\.\d+Z$/u, "");
  fs.mkdirSync(opt.undoDir, { recursive: true, mode: 0o700 });
  const undo = { tool: "configure-v-map-cards", at: new Date().toISOString(), files: [] };
  files.forEach((f, i) => {
    const st = fs.statSync(f.file);
    const backup = path.join(opt.undoDir, `v-map-cards-apply-${stamp}-${i}-${path.basename(f.file)}`);
    fs.writeFileSync(backup, f.bytes, { mode: 0o600 });
    undo.files.push({ file: f.file, backup, sha: sha(f.bytes), after: f.changes.length ? sha(f.next) : sha(f.bytes), uid: st.uid, gid: st.gid, mode: st.mode & 0o7777 });
  });
  const undoFile = path.join(opt.undoDir, `v-map-cards-apply-${stamp}.json`);
  fs.writeFileSync(undoFile, `${JSON.stringify(undo, null, 2)}\n`, { mode: 0o600 });
  for (const f of files) if (f.changes.length) writeLike(f.file, f.next);
  for (const f of files) JSON.parse(fs.readFileSync(f.file, "utf8"));
  console.log(JSON.stringify({ ...report, undo: undoFile }, null, 2));
} else if (cmd === "undo") {
  const undo = JSON.parse(fs.readFileSync(rest[0], "utf8"));
  refuseIfRunning();
  for (const u of undo.files) {
    const now = sha(fs.readFileSync(u.file));
    assert(now === u.after || now === u.sha, `${u.file} changed since apply (${now.slice(0, 16)}); not overwriting`);
    const bytes = fs.readFileSync(u.backup);
    assert.equal(sha(bytes), u.sha);
    const tmp = `${u.file}.v-map-cards-undo-${process.pid}`;
    fs.writeFileSync(tmp, bytes, { mode: u.mode });
    fs.chownSync(tmp, u.uid, u.gid);
    fs.chmodSync(tmp, u.mode);
    fs.renameSync(tmp, u.file);
  }
  console.log(JSON.stringify({ restored: undo.files.map((u) => u.file) }));
} else {
  console.error("usage: configure-v-map-cards.mjs plan|apply [options] | undo <undo.json>");
  process.exit(2);
}
```
