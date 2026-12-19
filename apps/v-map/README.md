# V Map · 高德与 Google Maps

文字 V 和 V Voice 共用 OpenClaw 地图工具。
- 模型在回合里直接调用；
- 语音服务用 Gateway 的 `tools.catalog`（`includePlugins: true`）拿到它，再用 `tools.invoke {agentId, sessionKey, name: "v_map", args}` 直接调用，不经过模型。

接口以 places 会话的交接说明为准（v-voice PR #356 的 `map-tool-monitor-handover.md`）。高德查询代码从 v-voice `lab/realtime-direct-tools/amap.mjs`、`amap-relay.mjs` 搬来，补了 locate 和 route。

## 按查询地点切换

- 中国大陆使用高德。飞书有已核实的大众点评页面时优先打开它，否则沿用高德 POI。中国大陆以外（含港澳台）使用 Google Places、Google Maps 和 Routes。境外保留电话与导航，不提供滴滴叫车。
- 手机位置由 Voice 直传。`impl/mainland.mjs` 用本地服务范围多边形判断，边界附近有误差。只在高德路径转成 GCJ-02。文字 V 没有设备定位时需要地标，例如「东京站附近找三家拉面店」。地名按目标城市和解析结果判断，避免人在上海规划日本行程时搜到本地同名商户。地图和导航不会混合两种坐标系。
- `impl/google.mjs` 调用 Places API (New) 查询附近、定位地名并按 ID 刷新详情。门店营业状态、当天营业时段和价格以店铺所在地为准。地图卡使用 Maps Static API，图中只有公开目的地。详情与导航分别带 `query_place_id` 与 `destination_place_id`。明确起点时可以使用 `origin_place_id`，手机当前位置不会进入跳转链接。
- `places.json` 对 Google 地点只存 `{googlePlaceId}`。卡片和后续路线用它重新查询当前数据。Google 没有返回路线时，`linkOnly: true` 只给出相应模式的 Google Maps 入口，不估算时长。自动选择出行方式且缺少公交路线时也可以显示驾车时间，另保留公交链接。
- 服务端专用密钥存放在高德 Web key 同目录的 `google-maps-server-key`，权限 0600，可用 `V_MAP_GOOGLE_KEY_FILE` 指定路径。只放行对应 API 和服务器出口。V Voice 的底图服务读同一个文件。密钥不进入网页、飞书、命令行参数或仓库，原有用于点评检索的配置独立。
- 运行 `node --test apps/v-map/tests/*.test.mjs` 验证离线边界、隐私、卡片和热切换。隔离 candidate 以 `MAP_WORLD=1` 和密钥文件路径运行 `v-map-cards-worker.plan.json`，必须使用模拟飞书。先切卡片再切节点实现，工具说明变化时重连独立地图节点，Gateway 保持运行。实际发布走 `docs/self-rev-components.md` 的两组件流程并保留回滚版本。

## 目录

| 路径 | 内容 |
|---|---|
| `plugin/` | 热换外壳（`docs/plugin-hotswap-plan-20261202.md`）：`index.js`、vendored `hotswap-shell.mjs`（与 `platform/plugin-hotswap/` 逐字节相同，测试会比对）、`surface.json`（注册面）、`openclaw.plugin.json`、`package.json` |
| `impl/` | 实现，打包后放进 `releases/<rev>/`：`impl.mjs`（工具本身）、`providers.mjs` 与 `mainland.mjs`（地区选择）、`google.mjs`（境外）、`amap.mjs`（高德查询）、`relay.mjs`（上海机器两端的协议） |
| `relay/server.mjs` | 上海机器上的转发服务入口 |
| `mcp/server.mjs` | 节点形态：stdio MCP server，由 `openclaw node run` 发布；和插件共用 `impl/`。设了 `V_MAP_ROOT` 就是 releases 模式（见「V 自己更新」） |
| `mcp/release.mjs` | V 自己发布用的命令：`status / stage / check / switch / rollback`，`cards …` 管卡片插件 |
| `cards-plugin/` | Gateway 插件 `v-map-cards`（热换外壳），只注册一个工具 `map_card`；实现是 `impl/card-tool.mjs` + `impl/cards.mjs` + `impl/feishu.mjs`（另带 `google.mjs`、`amap.mjs`、`relay.mjs` 取详情和静态图） |
| `skill/SKILL.md` | 给 V 的 skill `v-map-maintainer`：能改什么、怎么发布、验证、回退 |
| `build.mjs` | 组装安装目录：`node apps/v-map/build.mjs <out>`（插件），`--relay`（上海机器），`--mcp`（节点），`--cards`（卡片插件） |
| `tests/*.test.mjs` | 单测，数据全部编造（`mcp.test.mjs` 是节点形态） |
| `../../lab/candidate/v-map-*.plan.json` | VLab candidate，插件形态：四个 harness 各一份，worker 那份同时跑语音路径的探针 |
| `../../lab/candidate/v-map-node-*.plan.json` | VLab candidate，节点形态（要在合了 #760 和守卫分支的树上跑） |
| `../../lab/candidate/v-map-cards*.{mjs,plan.json}` | VLab candidate：V 自己更新（节点 releases 模式）+ 卡片往返（选、点、再发地图卡） |

`rev = <package 版本>-<实现文件 sha256 前 8 位>`。实现模块不 import `openclaw/*`。以后只改 `impl/` 就是一个新 rev，热发布、不重启；改 `surface.json`（工具说明、参数）、`openclaw.plugin.json` 或外壳才要重启。

## 参数与返回

```json
{"action": "find | locate | route", "query": "", "near": "", "name": "", "from": "", "to": "", "mode": "walking | bicycling | driving | transit", "region": ""}
```

- 工具说明 140 字、参数 schema 约 600 字符（测试卡 160 字 / 800 字符）。`additionalProperties: false`。
- `to` 可以是 `find` 结果里的地点 id（12 位十六进制，同一来源的同一 ID 每次一样）。各 worker 是不同进程，id 也写进一个小文件（`<状态目录>/plugin-hotswap/v-map/places.json`，高德的公开 POI 信息或 Google 地点 ID）。
- `region` 不填时用这个会话上一次查到的城市（只在内存）。
- `mode` 不填：1.5 km 内步行，40 km 内公交地铁，再远开车。没有公交路线时改开车，`route.asked` 记下原来要的方式。

返回 `{content, details}`。`content` 是给模型的几行字（每家一行：名字、距离、评分、人均、今天营业时间、id；路线：多远多久、前 6 步、对应的导航链接），不含坐标。`details` 与交接说明一致：`ok, source:"amap"|"google", datum:"gcj02"|"wgs84", from:"here|named|none|unknown", anchor, city, center, missing, places[], route{id, mode, metres, seconds, from, to, steps[], line, open}`，另加 `via`（`relay` | `direct`）和 `ms`（工具内耗时）。`line` 是 Google encoded polyline（精度 5，先纬度后经度，坐标系见 datum），抽稀到 300 点以内。失败时 `{ok:false, error:<短代码>}`，工具从不抛错。

## 位置 `at`

- 调用方在 `args.at = {lat, lng}`（WGS84）里传用户位置，仅高德路径换算成 GCJ-02。
- **只有 Gateway 直调才认 `at`**：`tools.invoke` 的 toolCallId 是 `rpc-…`（HTTP 是 `http-…`），这是 Gateway 自己生成的；模型回合里的 toolCallId 来自模型服务商（`call_…`、`toolu_…`）或 MCP（`mcp-<uuid>`），模型改不了。`tools.invoke` 要有 operator 权限的 Gateway 连接，语音服务就是这种调用方。
- 模型看到的参数里没有 `at`，而且 schema 是封闭的；模型硬传也会被忽略（单测覆盖）。
- 文字 V 拿不到位置：「我附近」回 `missing:"location"`，`content` 让模型请用户说个地名。以后飞书的位置消息可以接上。
- 位置只用于这一次查询：不缓存、不写日志、不进错误文字、不进导航链接（从「我的位置」出发时链接只带终点，地图 App 自己从手机位置出发）。
- 谁都能用（Tianyi 2026-12-07 定）：群里其他人、Public 语音访客（会话键里带 `ou_voicepublic`）都可以，不看发起人。唯一的规则是上面那条：位置只能由 `tools.invoke` 直调传入。插件形态要关掉 Public 访客可以配 `allowPublic: false`。语音那边 Public 访客能用哪些工具由 `lib/public-voice-gateway.mjs` 的 `PUBLIC_SEARCH_TOOLS` 决定，要给访客用得在那里加上 `v_map`（语音侧的改动，不在本 PR）。

## 隐私核对：来电者的位置不会落盘

9.1 的 `src/gateway/tools-invoke-shared.ts` 直接执行工具，不写会话记录。两个出口逐个核对（VLab 共享实例 2026-12-07 实际加载的插件和 dist）：

1. **before_tool_call 钩子**：VLab 加载的 35 个插件路径和 dist 内置插件里，注册这个钩子的只有三个，都不落盘：
   - V Browser（`v-browser-device` 0.7.0）：只管 `browser` 工具，其他工具直接返回。
   - 桌面接管（`v-desktop-handoff`）：只管 `browser`、`computer`。
   - `v-session-relay` 的轮询守卫：只看 exec 类和会话历史类工具；去重键在有 toolCallId 时只用 id，`tools.invoke` 总有 toolCallId；表在内存里。
   - `onepassword` 也注册了，但不在 `plugins.allow` 里，不加载。
   - 核心的循环检测只存参数的哈希（内存），日志只写工具名。
2. **RPC 日志**：Gateway 每次 `tools.invoke` 只记一行 `⇄ res ✓ tools.invoke <耗时> conn=… id=…`，没有参数（candidate 的 `gatewayRpcLines`）。
3. **工具自己**：不写日志；失败只返回固定的短代码（`timeout`、`network`、`amap-INVALID_USER_KEY` 这类），不转述底层错误文字；从不抛错，所以 Gateway 的 `logWarn("tool execution failed: …")` 走不到。上海机器的转发服务只在启动时打一行，不记任何请求（单测截获 console 验证）。
4. **抽查**：candidate 里用编造的坐标做 `tools.invoke`，然后在 Gateway 输出、文件日志、所有 SQLite（含 WAL）、candidate 的整个状态目录里找这串数字（WGS84 和 GCJ-02 两种写法，5 位和 6 位小数）。

结论和数字见「VLab 结果」。没有发现落盘的地方，所以不需要另设「不进记录的参数」，也不需要把位置截到 100 m。

## 节点形态（推荐上线这个）：开、关都不重启 Gateway

Tianyi 要求地图的开启和卸载都不重启 Gateway。插件形态做不到（9.1 的插件工具清单启动时锁死）；节点形态可以（PR #760，`docs/node-mcp-zero-restart-20261207.md`）。

- 同一份实现，挂在 V 本机工具节点的 `nodeHost.mcp.servers.v` 下；工具在 Gateway 里叫 **`v_map`**（节点的规则是 `<server>_<tool>`，做不到正好叫 `map`）。参数、`content`、`details` 和插件形态一样。
- 开：节点配置加这个 server，重启节点（约 7–13 秒）。关：删掉它，重启节点（不到 1 秒工具消失）。改代码：`build.mjs --mcp` 出新目录，改节点配置里的路径，重启节点。Gateway 都不动。
- 谁都能用（Tianyi 2026-12-07 定）：群里其他人、Public 语音访客都可以，不看发起人。只保留一条隐私规则：位置只能由 `tools.invoke` 直调传入。节点只把参数传给 MCP server，不传 toolCallId 和会话，所以这条规则放在 Gateway 的守卫 `v-node-tool-guard` 里（分支 `claude/node-guard-direct-invoke`，基于 #760；最终策略由 #760 那边定）：
  1. `tools.invoke` 的直调（toolCallId `rpc-…`/`http-…`）是持 Gateway operator 凭据的调用方（语音服务），放行；
  2. `directOnlyArgs: {"v_map": ["at", "details"]}`：模型调用带了这两个参数就拒绝，所以位置只能来自语音服务。这条对所有人都生效，包括放开给所有人的工具；
  3. 放开给所有人：`public: ["v_map"]`（不按发起人限制）和 `publicVisitors: ["v_map"]`（Public 语音访客也可以）。
  这些都在守卫的策略文件里，改了即时生效。
- 模型只读 `content`。`details` 要调用方传 `details: true` 才以 MCP `structuredContent` 返回（OpenClaw 会把 structuredContent 整份 JSON 放到模型面前，所以模型调用不给）。语音拿 `output.details.structuredContent`。
- `tools.catalog`（`includePlugins: true`）**列不出**节点工具：它只走插件注册表，节点工具是在另一层（`createNodePluginTools`）加进去的。`tools.invoke` 走的是完整的工具解析，能调到。语音不靠 catalog：工具名固定是 `v_map`，要核对是否在线用 `node.list`（`nodePluginTools`）。
- 地点 id 的缓存：MCP server 是常驻进程，内存里有；也写 `V_MAP_STATE_DIR/places.json`。没有「这个会话上次的城市」（拿不到会话），模型要自己带 `region` 或地名带城市。

节点配置片段（V 本机工具节点的 `openclaw.json`；路径是例子）：

```json
"nodeHost": {"mcp": {"servers": {"v": {
  "enabled": true, "transport": "stdio",
  "command": "/usr/bin/node", "args": ["/opt/v-map/mcp-<rev>/mcp/server.mjs"],
  "env": {
    "V_MAP_KEY_FILE": "/home/openclaw/.openclaw/secrets/amap-web-key",
    "V_MAP_RELAY_URLS": "http://127.0.0.1:26496,http://127.0.0.1:26498",
    "V_MAP_RELAY_TIMEOUT_MS": "4000",
    "V_MAP_STATE_DIR": "<节点状态目录>/v-map"},
  "connectionTimeoutMs": 10000, "requestTimeoutMs": 60000}}}}
```

守卫策略文件加：`"public": ["v_map"], "publicVisitors": ["v_map"], "directOnlyArgs": {"v_map": ["at", "details"]}`（以 #760 定的策略格式为准）。语音调用：`tools.invoke {agentId, sessionKey, name: "v_map", args: {action, …, at: {lat, lng}, details: true}}`，结果在 `output.details.structuredContent`。

## V 自己更新、结构化数据和卡片（2026-12-07 晚，Tianyi 21:30 的需求）

### 结构化数据

v_map 每次都带 MCP `structuredContent`，模型直接拿数据（`impl.mjs` 的 `dataFor`）：
- `places[]`：`id, name, lat, lng`（GCJ-02）、`address, metres, rating, price, hours, phone, kinds, picture, city, navigate`（高德导航链接，起点留给手机自己定位）。
- `route`：`mode, asked, metres, seconds, from, to, steps`（文字，最多 12 步）、`navigate`。
- 地点带高德自己的 POI id（`poi`，公开信息）和店铺页链接 `detail`；`places.json` 也记 `poi`。旧接口 `/search` 不带它，逐字节不变。上海转发换新版之前，经转发查到的地点没有 `poi`，卡片退成标记页。
- 不做大众点评（Tianyi 2026-12-08 定）：手机店铺页 `m.dianping.com/shop/<id>` 在飞书里能打开，但拿不到可靠的店铺 id——高德不给，点评没有公开查店接口，网页搜索三家只对上一家、还会搜到同品牌隔壁门店；手机网页搜索要先短信登录，App 搜索页又不是详情页。
- 来电者的位置不进去：从「我这里」查时没有 `center`，路线没有 `line`，起点是 `{name, here: true}`、不带坐标。
- 调用方传 `details: true` 时（只有 `tools.invoke` 直调能传，守卫拦模型），`structuredContent` 换成完整的 `details`（语音用）。
- `places.json` 记下高德的公开信息（地址、评分、人均、营业时间、电话、图片、类别）给卡片用，**不记距离**（多个距离能反推来电者位置）。

### 卡片：`map_card`

节点上的 MCP server 拿不到会话和飞书凭据，所以卡片由 Gateway 上一个很小的插件 `v-map-cards` 发，工具名 `map_card`：
- 每个地点都一样（2026-12-08 Tianyi 定）：电话和地址最重要。
  - **地址**单独一行灰字，不和别的内容放在一起、也不在可点区域里，手机上长按能只复制出地址，贴到别的软件里。飞书卡片没有复制动作；代码块能复制，但在手机上太重，没用。
  - 三个按钮：**打电话**（实心，`tel://` 链接，拨高德列的第一个号码；只在手机上能拨）、**打车过去**（带框，用 OpenClaw 飞书的 quick 回调，以**点的人**的身份在同一个会话里发「帮我打车去 名字（城市地址），先报价，我确认了再叫」，V 用滴滴官方 skill 办，24 小时后点无效）、**导航**（带框，高德导航，从手机自己的位置出发）。没有电话时「打车过去」变成实心。
  - 原来的「选这家」去掉了：选了再出一张卡没有用。
- `{kind: "place", ids: [id], metres?: [m]}`：地图卡。高德静态图（只画这个地点）、距离、评分、人均、今天的营业时间、「店铺详情 ›」（高德的店铺页：照片、评价，手机上装了高德就直接开 App；点图也进店铺页，没有高德 POI id 时点图进高德的标点页）、一行可点的电话、地址、三个按钮。
- `{kind: "pick", ids: [2–6 个 id], metres?: [...]}`：目的地卡。一张静态图，标号 1–N；每家：店名和概况（点了进高德店铺页）、地址、三个按钮。
- 静态图：高德 `restapi /v3/staticmap`（同一把 Web key，scale 1，约 75 KB），先经上海转发取（新增 `POST /staticmap`，回原始图片字节；旧版转发回 404 就从 V 直接取），再以机器人身份上传到飞书（`im/v1/images`，卡片不能引用外部图片）。卡片最多等图 2.5 s（`imageWaitMs`）：没到就先发不带图的，图到了再把**同一张卡片**改成带图的（`details.image` 为 `"later"`）。取不到图卡片照样能用，`details.imageWhy` 写原因（不含 key 和 URL）。
  - 为什么这么做：从 VLab（新加坡）直连高德，scale 2 的图（282 KB）要 58 s，scale 1（74 KB）6–9 s，一次查询 2.4 s（2026-12-07 22:00 CST 前后实测）。Node 的 `fetch` 每个地址只等 250 ms，从新加坡连高德全部超时（`UND_ERR_CONNECT_TIMEOUT`），所以图和查询一样走 `amap.mjs` 自己的连接（每个地址 3 s、长连接）。
- 不是飞书的会话（Telegram、语音、CLI）：返回 `{sent: false, text}`，模型把文字发出去（序号列表，「回复序号选择」）。
- 地点只认 `places.json` 里的 id；不认识的 id 拒绝。

### V 自己更新

两半都能热换，都不重启 Gateway：

| | 发布根目录 | 切换 | 自动回退 |
|---|---|---|---|
| `v_map`（节点 MCP server） | `V_MAP_ROOT`（`releases/<rev>/`、`current`、`last-good`、`history.log`） | server 每次调用读 `current`，下一次调用就是新 rev，节点不重启 | 新 rev 加载失败，或连续 3 次内部错误（代码错，不算高德/网络错）→ 切回 `last-good` |
| `map_card`（Gateway 插件） | 插件目录（热换外壳的 `releases/<rev>/`、`current`） | 外壳每次调用跟随 `current` | 新 rev 导入或自检失败时外壳不换，旧的继续用 |

`mcp/release.mjs`：
- `stage <apps/v-map>`：复制实现进 `releases/<rev>/`，在子进程里用假高德离线检查。拒绝：改工具名、参数里出现 `at`、schema 不封闭、说明超过 160 字、来电者坐标（WGS84/GCJ、5–6 位小数）出现在内容/结构化数据/写的文件里、往 stdout/stderr 打印、`find` 没地点或没导航链接。卡片（`cards stage`）用假高德和假飞书检查：目的地卡每家有「打车过去」（quick 回调说「帮我打车去 名字（…」）、有导航、有电话的有「打电话」、有图、地图卡有导航、Telegram 退文字、不认识的 id 拒绝、注册面和已装的外壳一致。
- `switch <rev>`：先经真实转发查一次「上海外滩」（`--node-config` 给出节点的环境），通过才改 `current`。注册面（工具说明、参数）变了会报 `needsNodeRestart`——只重启节点，不重启 Gateway。
- `rollback [<rev>]`：回到 `last-good` 或指定 rev。
- `history.log` 只记 rev、动作和原因，不记请求内容。

V 的 skill `skill/SKILL.md`（`v-map-maintainer`）写明能改什么、步骤、只在 Tianyi 私聊验证、出问题怎么回退、当天回 git 提 PR。

## 上海机器的转发

- 一份服务，文字 V 和语音 V 共用：`relay/server.mjs`，监听本机 26497，`POST /find`、`/locate`、`/route`，以及语音 `recommend_places` 用的旧 `/search`（返回形状不变，语音切过来之前继续能用）。
- 只转发查询：key 随每个请求经隧道带过去，不落盘；请求和回答都不记日志。
- V 端（`relay.mjs` 的 `createRelayLookup`）同时问两条隧道，先到先用；4 s 没回（或转发服务还是旧版、不认识新路径）就从 V 直连高德。高德自己拒绝（key 无效、额度用完）时不再直连重问。
- 带宽：一次 `find` 回答压缩后约 3 KB，两条隧道各一份；路线带线路坐标时多约 1.7 KB 一份。不压测、不传大文件。
- 旧 `/search` 的回答和 v-voice 那一版逐字节相同（同样的 JSON 键顺序；`tests/fixtures/legacy-search.json` 是从旧版录下的 14 个例子）。

### 上海机器现状（2026-12-07 14:45 CST 已换新版）

Tianyi 同意把上海机器当 VLab 用之后，开发阶段就换上了新版，没等 V 上线：
- 安装在 `/opt/v-voice-amap-relay/v-map-<rev>/`（root 属主），`current` 软链接指过去；`v-voice-amap-relay.service` 没改（新包里有一个 v-voice 原路径的入口，只 import 新服务）。
- 换之前：旧版目录 `9a2bb31e/` 原样保留，另有 `/var/backups/v-voice-amap-relay/opt-before-v-map-*.tgz` 和 unit 文件副本。
- 换之后马上经 V 现有的两条隧道各跑一次旧 `/search`（地名 + 「我附近」），和换之前的回答比：字段、值、JSON 文本都相同；`/locate`、`/find` 也通。
- 回退：`sudo ln -sfn /opt/v-voice-amap-relay/9a2bb31e /opt/v-voice-amap-relay/current.new && sudo mv -T /opt/v-voice-amap-relay/current.new /opt/v-voice-amap-relay/current && sudo systemctl restart v-voice-amap-relay`。
- VLab 专用 key：`vamaprelay` 的 `authorized_keys` 第 2 行（注释 `vlab-v-map-relay`），选项和 V 那把一样只许转发到 `127.0.0.1:26497`；私钥在 vlab91 的 `/root/vlab-vmap-relay/`（root，700）。留不留由 Tianyi 定；删掉就是删这一行和那个目录。
- 高德 Web 服务 key：个人 key 每秒只能几次，文字 V 和语音共用。地名结果缓存 300 条、24 小时（转发服务和 V 直连各一份）；每秒超限时 0.4 s 后重试一次。

## 插件形态的配置（主配置和 `worker-openclaw.json` 两处都要写）

```json
"plugins": {
  "load": {"paths": ["…", "/opt/v-map/plugin"]},
  "allow": ["…", "v-map"],
  "entries": {"v-map": {"enabled": true, "config": {
    "keyFile": "/home/openclaw/.openclaw/secrets/amap-web-key",
    "relayUrls": ["http://127.0.0.1:26496", "http://127.0.0.1:26498"],
    "relayTimeoutMs": 4000}}}
}
```

`keyFile` 是 600 的文件，只有 key 一行，不进仓库、日志、记忆。运行中的 Gateway 上不写 `plugins.*`，用 `v-self-restart --while-stopped`。

## 上线（需要 Tianyi 同意）

**节点形态**：V 本身只需要 #760 的一次性安装（守卫要带 `claude/node-guard-direct-invoke` 的规则、worker 同步补丁、本机工具节点），这一次要重启 Gateway。之后地图的开关都在节点上：
1. `node apps/v-map/build.mjs <dir> --mcp` 从 dev 提交打包，装到 `/opt/v-map/mcp-<rev>/`（root 属主）。
2. key 文件同下。
3. 守卫策略文件加 `directOnlyArgs`（见上），节点配置加 `servers.v`（见上），重启节点。
4. 核对：`node.list` 里有 `v_map`；一次带 `at` 的 `tools.invoke`；各 harness 一次回合；Gateway pid 不变。
5. 在 V 上重量一次端到端 p90。语音切到 `v_map`。

> 2026-12-08 起，`v-map-cards` 和 `V_MAP_ROOT` 是发布工具链里的组件（selfRev，`docs/self-rev-components.md`）：
> 文件由 `scripts/self-rev-release.mjs` 生成，走 `vlab.mjs package` → `promote-to-v`，之后有 capture、parity 和漂移哨兵。
> 下面的手工步骤是 2026-12-08 第一次上线时的做法；已经手工装好的目录怎么接管，见那份文档的「迁移」一节。

**V 自己更新和卡片**（在节点形态上线之后）：
1. 节点配置的 `servers.v.env` 加 `V_MAP_ROOT`（openclaw 可写，比如 `~/.openclaw/v-map`），`args` 指向一个固定位置的 `server.mjs`；第一次用 `release.mjs stage` + `switch` 放进首个 rev。重启节点，Gateway 不动。
2. 上海转发换成带 `/staticmap` 的版本（`build.mjs --relay`，做法同下面「插件形态」第 6 步；旧的查询接口逐字节不变）。不换也能用，只是图从 V 直取，经常要「先发卡片、后补图」。一张图约 75 KB；上海机器上行约 3 Mbit、还承载语音设备，一张图约占 0.2 s。
3. 卡片插件 `v-map-cards`：`node apps/v-map/build.mjs <dir> --cards` 装到 `/opt/v-map/cards`（或 openclaw 可写的目录，V 才能自己换 rev），主配置和 `worker-openclaw.json` 两份都加：`plugins.load.paths` 加插件目录，`plugins.allow` 加 `v-map-cards`，`plugins.entries.v-map-cards = {enabled: true, config: {placesFile: <V_MAP_STATE_DIR>/places.json, keyFile, relayUrls: [<同 V_MAP_RELAY_URLS>]}}`（与 VLab candidate 一致）。**这一步要重启一次 Gateway**（9.1 插件工具清单启动时锁死），之后卡片代码热换。用 `--while-stopped` 停机时写配置。
4. skill：`skill/SKILL.md` 装进 V 的 skills。
5. 核对：`v-map-cards.hotswap.status`；Tianyi 私聊里一次「附近咖啡发卡片让我选」→ 目的地卡；四个 harness 各一次（/vcc 在 VLab 测不了，见下）。

**插件形态**（不推荐，开关都要重启 Gateway）。第一次装要重启一次 Gateway（9.1 的工具清单在启动时锁死）。那一次要装的：

1. `node apps/v-map/build.mjs <dir>` 从 dev 提交打包，装到 V 的 `/opt/v-map/plugin`（root 属主，`current` 指向首个 rev）。
2. key 文件 `/home/openclaw/.openclaw/secrets/amap-web-key`（openclaw，600）。
3. 停机期间改两份配置（上面那段）：`--while-stopped`。
4. 重启后核对：`v-map.hotswap.status` 报告 rev、`tools.catalog` 有 `map`、一次 `tools.invoke`、四个 harness 各一次真实回合、`vlab.workers.status` workers>0。
5. 上线后在 V 上重量一次真实端到端 `find` 的 p90（少量请求，不压测）。
6. 上海机器已经是新版（见上）。以后再换：选没有通话的时候，先备份，`node apps/v-map/build.mjs <dir> --relay` 装到新目录，改 `current`，重启服务，马上经 V 的隧道跑一次 `/search` 和一次 `/locate`，不一致就改回旧目录。和 V 重启互不依赖：转发服务是旧版、不认识 `/locate`、`/route` 时，V 会退回直连。
7. 语音那边再切到 `map`（退掉 `recommend_places`），删掉自己那份高德代码。

之后改实现：新 rev 放进 `releases/`，原子改 `current`，Gateway 和 worker 下一次调用就用新代码，不重启。

## VLab 结果（2026-12-07 CST）

共享 VLab 的 db91 数据快照、candidate 一次性目录；高德用真 key（文件在 candidate 状态目录，不进仓库）。

**语音路径（`tools.invoke` 带 `at`）**，`candidate-8d97619d`，经上海机器的转发（两条临时隧道，和 V 一样的走法）：

| 项目 | 结果 |
|---|---|
| `find` 端到端（调用方看到的，20 次，每家 12 个结果） | p50 310 ms，**p90 745 ms**，max 1694 ms；全部 `via: relay`，`from: here` |
| `tools.invoke` 本身的开销（端到端减工具内耗时） | p50 15 ms，p90 31 ms；不查高德的调用整体 p50 13 ms |
| 从用户位置到某个 id 的步行路线 | 1106 ms；导航链接里没有用户坐标 |
| `locate 外滩` | 356 ms |
| 未知 id | `{ok:false, error:"unknown-id"}`，不抛错 |
| 热换 c1→c2 | 同一个 Gateway 进程，`v-map.hotswap.status` 报 c2，回答带新版本标记 |
| 隐私抽查（8 种写法的测试坐标） | Gateway 输出 0 行、文件日志 0、状态/数据/临时目录 0 个文件、12 个 SQLite（含 WAL）0；没有 `tool execution failed` 行 |

对照：同样的探针让转发服务跑在 VLab 本机（等于从新加坡直连高德），`find` p50 1637 ms、p90 2843 ms（`candidate-eb1b4840`）。这就是 V 在上海机器不通时退回直连的代价。

**文字 V，各 harness 一次真实回合**（一条私聊消息里三步：新天地附近的川菜 → 第二家从人民广场怎么走 → 「我附近的咖啡」；第三步没有位置，应当回 `missing`）：

| harness | 模型 | candidate | 结果 |
|---|---|---|---|
| worker（vlab-worker） | deepseek-flash | `candidate-2e454759`（上海转发） | 通过：3 次 `map`，回答里有第二家、步行 1.3 km 约 17 分钟、请用户说地名 |
| /vcodex（codex） | gpt-6.2-sol | `candidate-af8b4614`（上海转发） | 通过，同上 |
| /vds（codex） | vds-deepseek-flash | `candidate-03b21084`（VLab 本机转发） | 通过，同上 |
| /vcc（claude-cli） | — | — | **VLab 未覆盖**：VLab 的 Claude 登录已过期，按 Tianyi 的决定没有重新登录 |

前一轮失败的两次都不是工具的问题：worker 那次模型把第二、三步换了顺序，是判定脚本按位置取结果，已改成按内容取；/vcodex 那次转发跑在 VLab 本机、从新加坡直连高德超时（工具照规矩回了 `timeout`，模型回 MAP_FAIL、没有编造）。

### 节点形态（2026-12-07 15:30–15:50 CST）

在合了 #760 和 `claude/node-guard-direct-invoke` 的本地树上跑（`lab/candidate/v-map-node-*.plan.json`），真实 `openclaw node run` + 本 MCP server，经上海转发。

| 项目 | 结果 |
|---|---|
| 工具在 Gateway 里的名字 | `v_map`（`node.list`）；参数和插件形态一样，说明 140 字 |
| `tools.catalog`（includePlugins） | **不列**节点工具（55 个工具里没有）；`tools.invoke` 能调 |
| 带 `at` + `details` 的 `tools.invoke` find，20 次 | p50 310 ms，**p90 693 ms**，max 747 ms；`from: here`，`via: relay`（`candidate-7258568c`） |
| `tools.invoke` + 节点这一跳的开销 | p50 41 ms，p90 47 ms（插件形态 15 / 31 ms） |
| 守卫 | 直调放行（`basis=direct-invoke`）；不带 `details` 时没有 structuredContent。15:30 这一轮按当时的策略测了 Public 访客被拒；Tianyi 改为谁都能用之后，candidate 改成 `public`/`publicVisitors` 放开、断言访客直调能拿到结果（见下一行） |
| 放开后的复测（`candidate-95d47abb`，策略 `public`+`publicVisitors`+`directOnlyArgs`，VLab 本机转发、只跑探针） | Public 访客会话直调带 `at`：拿到 12 家、`from: here`；守卫不再按身份拦（无 refused 行）；隐私抽查仍全是 0；卸载 0.8 s / 装回 13.7 s，Gateway pid 不变。延迟这一轮从新加坡直连高德，不代表上海转发的数字 |
| 隐私 | 测试坐标 8 种写法：Gateway 输出 0、文件日志 0、节点进程输出 0（探针期间节点一行没打）、状态/数据/临时目录 0、32 个 SQLite 0。RPC 日志只有 `tools.invoke` / `node.invoke` 的方法名和耗时 |
| 卸载 / 装回 | 节点配置删掉 server 再重启节点：0.8 s 后工具消失，`tools.invoke` 被拒；加回：13 s 后可用；Gateway pid 不变 |
| worker 回合 | 通过（`candidate-7258568c`） |
| /vds 回合 | 通过，守卫按发起人放行（`candidate-86b79bdb`） |
| /vcodex 回合 | 通过（`candidate-b484c391`） |
| /vcc | VLab 未覆盖（按 #760 文档，/vcc 走 MCP 回环时钩子拿不到身份；`v_map` 放开给所有人后不再按身份拦，模型调用带 `at` 照样被拒） |

### V 自己更新和卡片（2026-12-07 21:50–22:14 CST）

`lab/candidate/v-map-cards-{worker,vds,vcodex}.plan.json`，源码 617e7826 / dc8dcd21（后者只多了文档），每个 harness 跑一遍，结论都是 pass。转发是 VLab 本机的（VLab 连不到上海机器），所以图和查询都是从新加坡直连高德。

| | worker | /vds | /vcodex | /vcc |
|---|---|---|---|---|
| 运行时 / 模型 | vlab-worker / DeepSeek Flash | codex / DeepSeek Flash | codex / gpt-6.2-sol | VLab 未覆盖（Claude 登录已过期，按 Tianyi 的决定没有重新登录） |
| 节点在线时 stage → switch（经转发实查一次） | ✓ | ✓ | ✓ | |
| 下一次调用就是新版本；回退立即生效 | ✓ | ✓ | ✓ | |
| 坏版本：检查拒绝；手工硬切过去后自动回到 last-good（`load-failed`） | ✓ | ✓ | ✓ | |
| 节点、Gateway pid 都没变 | ✓ | ✓ | ✓ | |
| 真实回合：v_map → map_card pick，3 行可点、3 个导航、有距离、有图 | ✓ | ✓ | ✓ | |
| 模拟点第 2 行 → 「我选 2. …」以用户身份进同一个会话 → map_card place（有图、有导航）→ `PICKED <名字>` | ✓ | ✓ | ✓ | |
| `places.json` 没有距离 | ✓ | ✓ | ✓ | |

- 图：每张约 74–77 KB，候选从 VLab 直取约 2.3–4.0 s。
- /vds 那一轮有 1 次高德查询超时（新加坡直连，重试后通过），与发布无关。
- 前一轮三个 harness 并行跑时，卡片往返都通过，但没有图（`fetch` 连不上高德），/vds、/vcodex 的自更新检查也撞上了高德超时。改为走 `amap.mjs` 的连接、scale 1、经转发取图、先发后补之后，就是上面这一轮。
