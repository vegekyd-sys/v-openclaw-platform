# V Map：`map` 工具（高德）

2026-12-07 CST。文字 V 和语音 V 共用的一个 OpenClaw 工具，像 `memory_search` 一样：
- 模型在回合里直接调用；
- 语音服务用 Gateway 的 `tools.catalog`（`includePlugins: true`）拿到它，再用 `tools.invoke {agentId, sessionKey, name: "map", args}` 直接调用，不经过模型。

接口以 places 会话的交接说明为准（v-voice PR #356 的 `map-tool-monitor-handover.md`）。高德查询代码从 v-voice `lab/realtime-direct-tools/amap.mjs`、`amap-relay.mjs` 搬来，补了 locate 和 route。

## 目录

| 路径 | 内容 |
|---|---|
| `plugin/` | 热换外壳（`docs/plugin-hotswap-plan-20261202.md`）：`index.js`、vendored `hotswap-shell.mjs`（与 `platform/plugin-hotswap/` 逐字节相同，测试会比对）、`surface.json`（注册面）、`openclaw.plugin.json`、`package.json` |
| `impl/` | 实现，打包后放进 `releases/<rev>/`：`impl.mjs`（工具本身）、`amap.mjs`（高德查询，不依赖 OpenClaw）、`relay.mjs`（上海机器两端的协议） |
| `relay/server.mjs` | 上海机器上的转发服务入口 |
| `build.mjs` | 组装安装目录：`node apps/v-map/build.mjs <out>`（插件），`--relay`（上海机器） |
| `tests/map.test.mjs` | 单测，数据全部编造 |
| `../../lab/candidate/v-map-*.plan.json` | VLab candidate：四个 harness 各一份，worker 那份同时跑语音路径的探针 |

`rev = <package 版本>-<实现文件 sha256 前 8 位>`。实现模块不 import `openclaw/*`。以后只改 `impl/` 就是一个新 rev，热发布、不重启；改 `surface.json`（工具说明、参数）、`openclaw.plugin.json` 或外壳才要重启。

## 参数与返回

```json
{"action": "find | locate | route", "query": "", "near": "", "name": "", "from": "", "to": "", "mode": "walking | bicycling | driving | transit", "region": ""}
```

- 工具说明 140 字、参数 schema 约 600 字符（测试卡 160 字 / 800 字符）。`additionalProperties: false`。
- `to` 可以是 `find` 结果里的地点 id（12 位十六进制，同一个高德 POI 每次一样）。各 worker 是不同进程，id 也写进一个小文件（`<状态目录>/plugin-hotswap/v-map/places.json`，只有高德的公开地点：名字和坐标）。
- `region` 不填时用这个会话上一次查到的城市（只在内存）。
- `mode` 不填：1.5 km 内步行，40 km 内公交地铁，再远开车。没有公交路线时改开车，`route.asked` 记下原来要的方式。

返回 `{content, details}`。`content` 是给模型的几行字（每家一行：名字、距离、评分、人均、今天营业时间、id；路线：多远多久、前 6 步、高德导航链接），不含坐标。`details` 与交接说明一致：`ok, source:"amap", datum:"gcj02", from:"here|named|none|unknown", anchor, city, center, missing, places[], route{id, mode, metres, seconds, from, to, steps[], line, open}`，另加 `via`（`relay` | `direct`）和 `ms`（工具内耗时）。`line` 是 Google encoded polyline（精度 5，先纬度后经度，GCJ-02），抽稀到 300 点以内。失败时 `{ok:false, error:<短代码>}`，工具从不抛错。

## 位置 `at`

- 调用方在 `args.at = {lat, lng}`（WGS84）里传用户位置，工具换算成 GCJ-02。
- **只有 Gateway 直调才认 `at`**：`tools.invoke` 的 toolCallId 是 `rpc-…`（HTTP 是 `http-…`），这是 Gateway 自己生成的；模型回合里的 toolCallId 来自模型服务商（`call_…`、`toolu_…`）或 MCP（`mcp-<uuid>`），模型改不了。`tools.invoke` 要有 operator 权限的 Gateway 连接，语音服务就是这种调用方。
- 模型看到的参数里没有 `at`，而且 schema 是封闭的；模型硬传也会被忽略（单测覆盖）。
- 文字 V 拿不到位置：「我附近」回 `missing:"location"`，`content` 让模型请用户说个地名。以后飞书的位置消息可以接上。
- 位置只用于这一次查询：不缓存、不写日志、不进错误文字、不进导航链接（从「我的位置」出发时链接只带终点，高德 App 自己从手机位置出发）。
- Public 语音访客（会话键里带 `ou_voicepublic`）默认拿不到，配置 `allowPublic: true` 才开，等 Tianyi 定。语音那边的 Public 白名单（`lib/public-voice-gateway.mjs` 的 `PUBLIC_SEARCH_TOOLS`）本来也没有 `map`。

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

## 配置（主配置和 `worker-openclaw.json` 两处都要写）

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

第一次装要重启一次 Gateway（9.1 的工具清单在启动时锁死）。那一次要装的：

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
