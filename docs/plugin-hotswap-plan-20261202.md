# 自有插件热换计划（9.1）

日期：2026-12-02（CST）。状态：**计划，待 Tianyi 批准**。批准前不改 V，也不改各插件代码。

起因：Tianyi 在 12-02 指出，改 V Browser 配对卡片的样式也要重启主 Gateway，「这个不合理」，并要求其他插件一起改成热换。V Browser 插件（`v-browser-device`）由 V Browser 线程（session vb-pairing-card）改造，本计划覆盖其余插件、通用外壳库和发布脚本。官方飞书插件的补丁单独列在第 6 节。

前置结论见 `docs/plugin-hot-update-91.md`（分支 `claude/plugin-hot-update`，2026-10-10 在 VLab candidate-06aa65ca 实测），要点如下：

- 9.1 用 `createRequire` 加载插件入口，并按路径缓存，Gateway 运行期间不会清空，所以原地改文件不生效。
- 改 `plugins.*` 会触发插件重载，但只重跑 `register()`，代码还是旧的。代价是约 15 s、所有插件服务重启、MCP 全部关闭，还有把 worker 池关掉的前科（[[config-hot-reload-kills-worker-pool]]）。
- 外壳写法可行：`register()` 只登记代理，实现放在 `releases/<rev>/`，用 `import()` 加载，换一个版本 18 ms。

## 1. 结论先说

- 9 个插件（不含 V Browser）中，推荐改造 5 个（handoff、会议、fill、deepseek-web、语音）。respeaker 卸载，makaron-image 保留不改；worker 插件和 session-relay 这次不套外壳。理由见第 2 节。
- 外壳首次装载必须重启一次。推荐分 **3 批，共 3 次重启**，每次都搭已经排进 `next-v-restart-queue` 的重启，不为此单独重启：
  - 第 1 批：v-desktop-handoff 试点，和 V Browser 外壳同一次重启；
  - 第 2 批：其余 5 个插件；
  - 第 3 批：飞书「接缝」第一段。
- 如果愿意少一次重启，可以把第 1、2 批合并，共 2 次。代价是试点没有经过线上真实热发布的检验，其余插件就跟着装上了。
- 改造之后，插件的逻辑、卡片、文案改动都可以热发布：不重启 Gateway，不等 V 空闲，也不 roll worker。只有以下改动仍要重启：新增工具或方法名、改工具描述或参数、新增钩子或命令、改插件清单（`openclaw.plugin.json`）、改外壳本身。
- 过去两个月（10-02 至 12-02）的重启账：
  - V 上共发版 117 次，其中 92 次改了 core dist（Gateway 本体），这类改动外壳帮不上；
  - 有 12 次只改了官方飞书插件、没改 core。这是插件类重启的最大来源，但其中 10 次改在飞书主文件内部，要靠接缝第二段才能省下来（第 6 节）；
  - 本计划范围内的自有插件，单独发版的次数不多，大多数是搭着 core 发版一起重启的。
- 所以本计划主要省的不是重启次数，而是**以后改卡片、改文案、修小逻辑时不用再排队等重启**，也就是 Tianyi 提出的那类问题。

## 2. 逐个插件盘点

数据来源：
- V 上 `plugins.load.paths`（12-02 22:5x）；worker 配置 `worker-openclaw.json` 加载的列表与主配置完全相同，所以 10 个插件都会在 worker 子进程里加载；
- 各插件目录的 `openclaw.plugin.json` 和注册调用（grep）；
- 重启次数：按 `release/captured/*/manifest.json` 相邻版本逐文件比对，加上 platform `git log --first-parent dev -- apps/<x>/plugin` 和 CHANGELOG。V 的 journald 只保留到 11-19，所以 11-19 之前按发版记录计数，口径是「带上这个插件改动的发版次数 / 只为它重启的次数」。

| 插件 | 源码 · V 上位置 | 规模 | 注册了什么 | 两个月内发版（只为它重启） | 建议 |
|---|---|---|---|---|---|
| **v-desktop-handoff** | platform `apps/v-desktop-handoff/plugin` → `/opt/v-desktop-handoff/plugin`（openclaw 属主），手工同步 | 1.9k 行 | 3 个工具（`desktop_handoff_request/status/end`）、1 个服务（卡片轮询）、3 个命令（`v-takeover` 等）、钩子 `before_tool_call`；飞书、企微、Telegram 卡片（`core/card.js`、`native-card.js`、`channel-cards.js`） | 约 5（1）：10-03 两次（13:26 那次专门为 #166 重启）、10-05 #211、10-10 #323、10-29 交还进度 | **第 1 批试点**。改得最多的就是卡片和文案，正是这次要解决的问题；卡片状态存在接管服务里，不在内存里 |
| **v-meeting-bridge** | platform `apps/v-meeting-bridge/plugin` → `~/.openclaw/extensions/v-meeting-bridge` | 1.1k 行 | 4 个工具（`meeting_join/say/screenshot/leave`）、6 个方法（`vmeeting.*`，含 `vmeeting.reload`）、1 个服务（会议管理器）；worker 里的工具通过 RPC 调 Gateway | 11-18 首装（`meeting-bridge-20261118-e`，捕获未进 dev）、11-25（随 core 发版） | 第 2 批。**它已经自带热换**：`core-loader.js` 按内容哈希把 `core/` 复制到状态目录后 import，11-25 起在 V 上可用。只是写法和外壳库不同，而且 `index.js` 改了仍要重启。改造是把它迁到公共外壳，`vmeeting.reload` 保留为别名 |
| **v-browser-fill** | platform `apps/v-browser-fill/plugin` → `/opt/v-browser-fill/plugin`（root） | 273 行 | 1 个工具 `browser_fill_secret` | 2（0）：10-10、10-11 | 第 2 批。最简单，无状态 |
| **v-deepseek-web** | platform `apps/v-deepseek-web/plugin` → `/opt/v-deepseek-web/plugin`（root） | 245 行 | web_search、web_fetch 两个 provider（`registerWebSearchProvider/WebFetchProvider`） | 1（0）：10-17 | 第 2 批。provider 对象做成代理即可 |
| **v-voice-gpt-live** | **v-voice 仓库** `plugins/v-voice-gpt-live` → `/opt/openclaw-voice-h5/releases/<sha>/plugins/v-voice-gpt-live` | 291 行 | 8 个方法（`voice.product.*`）、1 个实时语音 provider | 至少 2：10-05 首装、12-02 01:14 换路径（随 #723 一起）。语音每次发版都换目录，所以插件一改就要改 `plugins.load.paths` 并重启 | 第 2 批，**要和 V-voice 线程一起做**。外壳装在一个固定路径，`current` 指向语音发布目录。通话进行中换代的处理要单独验证 |
| **respeaker-agent-bridge** | 无仓库，V 工作区 `work/v-ha-xiaoai/…`，已被搬到 `/srv/openclaw-data/disk1/work-archive/`，靠软链加载 | 201 行 | 1 个 HTTP 路由 | 0（最后修改 10-09） | **下次重启时停用**（Tianyi 12-02 已同意，随 PR #736 的切换脚本一起做）。这是早期 v-ha-xiaoai 项目的 HTTP 桥（`/api/respeaker-agent`）；现在的 ReSpeaker 音箱走 `v-speaker.service`，用原生 V Talk，不调用这个接口。11-19 以来的日志只出现在启动时的插件清单里，没有一次真实请求。卸载要在 Gateway 停机期间改两份配置（去掉路径，或设 `enabled:false`），不能直接删目录 |
| **makaron-image** | 无仓库，V 工作区 `plugins/makaron-image` | 185 行 | 1 个图片生成 provider | 0（最后修改 07-19） | **不能卸，这次不套外壳**。Tianyi 12-02 要求升级：PR #736 把默认模型改成 GPT Image 2.6 Flare，CLI 改为跟随 `/opt/makaron-cli-current`，源码已收进 `apps/makaron-image`，下次重启生效。它是 V 的默认图片模型（`agents.defaults.mediaModels.image.primary = makaron-image/gpt-image-2`），12-02 当天还在改图。隐患：它从旧目录 `/opt/openclaw-2026.7.1` 引用 SDK。建议把源码收进仓库，并去掉这个旧路径的引用 |
| **v-session-relay** | platform `apps/v-session-relay/plugin` → `~/.openclaw/extensions/v-session-relay`（root） | 4.8k 行 | 方法 `vrelay.*`、钩子 `before_tool_call`、1 个服务（账本引擎，14 处定时器）；和 core 补丁通过 5 个 `globalThis[Symbol.for("openclaw.v.*")]` 接口互相调用 | 2（0）：10-26、10-27，均随飞书发版 | **暂不改造**。引擎里有队列、账本和重启恢复，换代时这些状态怎么交接，风险高；而且 10-27 之后就没再改过。真要改时单独立项 |
| **worker（vlab-agent-worker-isolation）** | platform `experiments/agent-worker-isolation-v1` → `/opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/worker` | 11.7k 行 | 12 个方法、`registerAgentHarness`、实时语音 provider、1 个服务（worker 池）、钩子 | 19（1）：只有 10-10 的 secret-egress-revert 是单独发版，其余都和 core 一起 | **不套外壳**。Gateway 侧的池管理器和 harness 正在持有子进程和在途回合，换代就等于换掉池子，正是 9-20 停摆的那类风险。子进程侧（`worker.mjs` 及其依赖）本来就能靠 `vlab.workers.roll` 不重启生效。改进是让 `promote-to-v` 自动判断：只改了子进程侧文件就 roll，不重启 |

另外两类不在本计划里，但会影响「少重启」，在此记录：
- 夜班的 `workboard`、`nightshift-feishu` 归 v-nightshift 仓库；
- 官方 codex、钉钉、企微插件的 dist 补丁两个月里各有 4 次和 2 次单独发版，可以等飞书接缝的做法验证后再套用。

## 3. 通用外壳库

### 3.1 目录结构

```
<pluginRoot>/                       # plugins.load.paths 指向这里，路径永远不变
  openclaw.plugin.json              # 清单：configSchema 与 contracts.tools 不变
  package.json                      # openclaw.extensions = ["./index.js"]
  index.js                          # 外壳：几十行，只调用 hotswap-shell
  hotswap-shell.mjs                 # 公共库（vendored，文件头带版本和 sha256）
  surface.json                      # 固定的注册面（见 3.2）
  node_modules/                     # 只放 typebox 这类软链，和现在一样
  current                           # 一行：生效的 rev 名；发布时写临时文件再 rename
  releases/<rev>/impl.mjs           # 实现入口
  releases/<rev>/templates/…        # 卡片、文案模板（JSON/文本），发送时现读
  releases/<rev>/surface.json       # 这一版声明的注册面，发布脚本拿它和外壳的比对
```

状态目录放在 openclaw 用户可写的 `~openclaw/.openclaw/plugin-hotswap/<pluginId>/`，里面有：
- `procs/<pid>.json`：每个进程当前生效的 rev、切换时间、上次错误；
- `history.jsonl`：切换记录。

`/opt/*` 下的插件目录仍归 root 所有。发布时用 sudo 写 `releases/` 和 `current`，Gateway 和 worker 只读。

### 3.2 注册面（surface.json）是唯一需要重启的部分

surface.json 里固定写下这些东西：
- 每个工具的 `name`、`label`、`description`、`parameters`；
- Gateway 方法名和 scope；
- 钩子名、优先级、超时；
- 命令；
- HTTP 路由；
- 服务 id；
- provider 的 id 和能力声明。

外壳在同步执行的 `register()` 里按 surface.json 逐项登记代理，另外自动加两个方法：`<pluginId>.hotswap`（立即检查并切换）和 `<pluginId>.hotswap.status`。

注册面固定下来的原因：
- 9.1 的工具名受清单 `contracts.tools` 约束；
- 工具描述有缓存，运行中不会清；
- `register()` 返回后 api 就关闭了。

所以注册面只能在启动时定下来。

发布脚本比对新 rev 的 surface.json 和外壳当前加载的版本（由 status 上报 sha256），**只要有一点不同，就拒绝热换**，并报告「这一版需要重启」，列出具体差异。这样就不会出现「以为热换了，其实工具描述还是旧的」。

### 3.3 实现模块的约定

```js
// releases/<rev>/impl.mjs
export const rev = "0.2.0-abc12345";
// role: "gateway" | "worker"；host: 最近一次注册时的 { runtime, config, registrationMode }
export async function createImpl({ sdk, config, logger, store, paths, role, rev, host }) {
  return {
    tools:   { desktop_handoff_request: async (ctx, toolCallId, params) => …, … },
    methods: { "vhandoff.foo": async ({ params, respond, … }) => … },
    hooks:   { before_tool_call: async (event, ctx) => … },
    commands:{ "v-takeover": async (ctx) => … },
    routes:  { "/respeaker/turn": async (req, res) => … },
    providers: { "deepseek-web-search": { …provider methods } },
    service: { start: async (svcCtx) => …, stop: async ({ reason }) => … },
    selfTest: async () => {},         // 只做加载和纯函数检查，不碰外部服务
  };
}
```

- **不能直接 import `openclaw/*`**。插件入口里的 `openclaw/plugin-sdk/*` 是 OpenClaw 加载器解析的，实现模块走原生 `import()`，裸写这个路径解析不到。外壳把用到的 SDK 函数通过 `sdk` 传进来（比如 `callGatewayFromCli`、`onAgentEvent`）。typebox 这类普通依赖可以照常 import，Node 会往上找到插件根目录的 `node_modules`。
- **`store` 跨换代保留**：它挂在 `globalThis[Symbol.for("openclaw.v.hotswap.<pluginId>")]` 上，用来放内存状态，比如定时器句柄、缓存、在途会议。数据格式变了要由新版本自己兼容。
- **模板现读**：卡片 JSON 和文案放 `templates/`，发卡时读文件（有缓存，按 mtime 失效）。只改模板也是发一个新 rev，流程一样，好处是有记录、可回滚。
- 实现里不能有模块顶层的副作用（顶层不起定时器、不连网），所有副作用都放在 `createImpl` 或 `service.start` 里。

### 3.4 换代机制：每个进程自己跟着 `current` 走

- 外壳在**每次代理调用前**检查一次 `current` 的 mtime 和 ino（一次 `statSync`，微秒级）。另有一个 2 s 的 `unref` 定时器兜底，没有调用时也能切换。`<pluginId>.hotswap` 方法会让 Gateway 立即检查。
- 发现变化后的步骤：
  1. `import()` 新的 `releases/<rev>/impl.mjs`；
  2. 调用 `createImpl`；
  3. 跑 `selfTest`；
  4. 三步都通过才切换引用，否则保留旧版，把错误写进 `procs/<pid>.json`，同一个 rev 不会反复重试。
- **在途调用继续跑旧模块**：代理在调用开始时取一次 impl 引用，所以已经开始的工具调用和钩子会用旧代码跑完，之后的新调用才用新代码。这就是「热换期间进行中的回合不报错」的依据，第二步要实测。
- 服务的切换顺序：先 `await old.service.stop({ reason: "hotswap" })`（有超时），再 `new.service.start()`。stop 超时就按失败处理，回到旧版。服务只在 Gateway 进程里跑，worker 子进程里外壳不启动服务。
- **worker 不需要 roll**：子进程加载的是同一个外壳，自己看 `current`，下一次调用就会换。新起的 worker 启动时直接读 `current`。这比 `vlab.workers.roll` 好：不会替换掉进程，也不打断在途回合。
- 旧模块会留在内存里，每次换代多占一份。一天换几次没问题。磁盘上保留最近 5 个 rev，任何进程还在用的 rev 不删（看 `procs/*.json`）。

### 3.5 和现有做法的关系

- **meeting-bridge 的 `core-loader.js`**：按内容哈希把文件复制到状态目录，每个进程启动时自己算一遍哈希。公共库改成发布时就固定 rev 目录，原因有三：
  - 回滚只要把 `current` 写回旧 rev，不用重新复制；
  - 进程启动时不用再算哈希；
  - V 上能直接看出当前跑的是哪一版。
- **10-10 探针的 `config.release` 写法**：不采用。它要改 `plugins.*`，会触发插件重载。
- **V Browser 线程**：负责 V Browser 外壳的线程已改为 vb-pairing-card，12-02 23:2x 已把上面的接口提议发给它。它还没有推送外壳分支，以它的回复为准：如果它先写好了，公共库按它的实现收进 platform，差异在这里改；如果没有，它直接用这个库。两边必须用同一份 `hotswap-shell.mjs`。

**进展（12-02 23:5x）**：公共库已经由 vb-pairing-card 写出 v1.0.0（分支 `claude/vb-pairing-card-d18fd6`，提交 b770f98d，14 个单测），包括工具、钩子、方法、服务和两个内置方法，接口在上面的基础上多了 `host`（最近一次注册的 `api.runtime`、`config`、`registrationMode`）。12-03 00:2x 更新：v1.0.3（提交 17b39f7f，21/21 单测；worker 判断已收紧为 `=== "1"`；1.1.0 基于此提交）已修完下面 4 处，并补了 heapUsed、方法只 respond 一次、首次加载失败每 30 s 重试；controller 改为按插件 id 加插件目录区分；V Browser vendored 的副本与它逐字节一致。review 原来提的 4 处：
- 钩子路径上不能同步加载新版，否则可能超过 before_tool_call 的超时；
- 新服务启动失败时，要把旧服务拉回来；
- 等在途调用跑完再 dispose 旧版；
- worker 进程里不启动服务。

commands、routes、providers 由本线程在 1.1.0 补上。

公共库的位置：platform 仓库 `platform/plugin-hotswap/hotswap-shell.mjs`，单文件、不依赖其他包，附单测。各插件 vendored 一份：v-browser 在另一个仓库，v-voice 也是。CI 校验 vendored 副本的文件头 sha256 和库版本一致，防止各改各的。

## 4. 发布脚本

`scripts/plugin-hotswap-publish.mjs`，目标可以是 `--target candidate:<id> | vlab | v`。上 V 时作为 `promote-to-v` 的一种发布类型走，保留 AGENTS.md 规定的顺序：先合入 dev，再 VLab 验收，再上 V，再 parity 和记录。步骤：

1. **打包**：从 dev 的某个提交构建 `releases/<rev>/`（rev = `<版本>-<提交前 8 位>`），带上 surface.json，打包后检查没有 `node_modules` 混进去。
2. **预检**：读目标机外壳的 `<pluginId>.hotswap.status`（经 Gateway RPC，用 openclaw 用户跑 CLI，不用 root），确认外壳版本和 surface sha 都与新 rev 一致；不一致就停下，报告「需要重启」。
3. **上传**：传到 `releases/<rev>.tmp`，校验 sha256，再 rename 成正式目录。备份记录写到 `/opt/v-release-backups/hotswap/<pluginId>/<ts>.json`，里面记旧 rev 和新 rev。
4. **切换**：原子写 `current`，调用 `<pluginId>.hotswap` 让 Gateway 立即切换。
5. **校验**：
   - 10 s 内，所有存活进程（Gateway pid 加上 `vlab.workers.status` 列出的 worker pid）的 `procs/<pid>.json` 都报告新 rev，且没有错误；
   - 跑插件自带的 smoke：
     - 接管插件：离线渲染一张卡片；
     - fill：参数校验；
     - deepseek：provider 描述。
   - 检查 Gateway 在这段时间里没有新的 `pool is closing`、`liveness` 告警，NRestarts 不变。
6. **失败就回滚**：把 `current` 写回旧 rev，再走一遍第 5 步，确认全部回到旧版。退出码非零，并打印原因。
7. **记录**：
   - parity 加一项「各插件 `current` 和 rev 目录哈希」，否则 `vlab-v-parity` 看不到热发布的漂移；
   - CHANGELOG 记一条「热发布（无重启）」；
   - `release/source-map.json` 不涉及，因为这些插件是我们自己的源码，直接对应 platform 提交。

还需要配一个首次装载外壳的脚本 `plugin-hotswap-install-shell.mjs`：只在 Gateway 停着的时候运行，由 `v-self-restart --while-stopped` 调用。它只替换插件目录里的外壳文件，写入第一个 rev 和 `current`。**插件路径不变，所以不写 `plugins.*`**。语音插件是唯一的例外：它要从按发布换的目录改为固定路径，两份配置都要在停机期间改。

## 5. 顺序与重启次数

| 批次 | 内容 | 重启 | 前置 |
|---|---|---|---|
| 0 | 公共库 + 单测；发布脚本；探针插件在 VLab candidate 上跑通：Gateway 和 worker 两边换代、失败回滚、长工具调用中途换代；`promote-to-v` 识别「只改 worker 子进程文件 → roll」 | 0 | Tianyi 批准本计划；和 V Browser 线程对齐接口 |
| 1 | **v-desktop-handoff 试点**：外壳 + 第一个 rev。和 V Browser 外壳（V Browser 线程）搭**同一次**重启 | 1（和 V Browser 共用） | candidate 上满足第 7 节的三项证明；重启前问 Tianyi，由监控 V 的协调 session 执行；事项写进 `next-v-restart-queue` |
| 1.5 | 线上真实热发布一次：改一处接管卡片文案，走完整发布脚本，并演练一次回滚 | 0 | 第 1 批上线 |
| 2 | v-meeting-bridge（迁移，`vmeeting.reload` 保留为别名）、v-browser-fill、v-deepseek-web、v-voice-gpt-live（和 V-voice 线程一起）；同一次停机卸载 respeaker（等 Tianyi 确认后，也可以搭更早的一次重启） | 1 | 1.5 通过；搭下一次已排的重启 |
| 3 | 飞书接缝第一段（第 6 节） | 1 | 同上；源码先进 openclaw-versa `versa/main` |
| 暂缓 | v-session-relay；飞书接缝第二段；codex、钉钉、企微 | — | 单独立项 |

合计 3 次重启。如果第 1 批和第 2 批合并就是 2 次，但不推荐：第 1 批的意义在于先在线上证明一次「真的不用重启」，再推广。

## 6. 官方飞书插件的「接缝」（单独一项）

现状：
- 飞书插件在 `/opt/openclaw-experiments/worker-visible-progress-v2026.9.1-20260909/feishu/dist`，我们的改动是直接改 dist。
- 两个月里 19 次发版带了它，其中 12 次只改了它（没改 core），这些都是纯粹为飞书重启的。
- 改动集中在两处：
  - `monitor.account-WFdlCDhR.js`（430 KB），由约 20 个 `lab/patch-feishu-*` 和 `lab/build-feishu-*` 脚本就地插入代码；
  - 已经拆出去的 5 个自有模块：`v-feishu-approvals.js`、`v-feishu-phone-tabs.mjs`、`v-feishu-task-presentation.mjs`、`v-feishu-voice-confirm.mjs`、`feishu-private-conversations.mjs`。它们由 monitor.account 等文件静态 import。

分两段做：
- **第一段：把 5 个自有模块变成可热换**。
  - 做法：把 dist 里对这 5 个模块的静态 import 改成调用一个代理模块 `v-feishu-hot.mjs`。这个代理按第 3 节同样的机制读 `current`，模块搬进 `releases/<rev>/`。
  - 规模：dist 改 5–8 处 import，加约 150 行代理；源码要进 openclaw-versa，并配测试。
  - 估计工作量：2 天开发，加 VLab 验收。
  - 收益比看上去小：12 次飞书单独发版中，**只改了这些模块的只有 2 次**（手机标签 10-25、12-01）。另有 5 次是模块和 monitor.account 一起改的（10-03 审批、10-23 手机标签、10-25 语音确认、10-29 交还进度、11-04 卡片图片），第一段对这 5 次不起作用。
  - 价值在于给第二段打好地基，同时让以后新写的飞书定制默认放进热模块。
- **第二段：把 monitor.account 里的卡片构建和进度卡片逻辑搬出来**，比如 card-open、card-images、首字、交还进度。
  - 这些逻辑现在嵌在上游代码中间，要逐个改成「上游调用钩子 → 钩子在热模块里」。约 20 类补丁。
  - 估计工作量：5–8 天。
  - 风险：每次升级 OpenClaw 都要重新对一遍接缝。不过这和现在的 dist 补丁问题是同一个，源码 fork（[[openclaw-upgrade-strategy-source-fork]]）之后会好一些。
  - 12 次飞书单独发版里有 10 次改了 monitor.account，所以真正减少飞书重启靠的是第二段。建议第一段上线后，按「最近改得最多的那几类补丁」逐类往外搬（先搬卡片构建：card-open、card-images、进度卡片），不要一次全搬。

## 7. 第二步的验收标准（每个插件都要过）

在 VLab candidate（真实的 9.1 runtime 加私有 Gateway，worker 池开启，Gateway 和 worker 都加载这个插件）上证明三件事：

1. **新代码真的生效**：发一个 rev 改变可观察的行为（工具返回值、卡片文案、方法回包）。Gateway 内的调用和 worker 子进程里的工具调用都要看到新行为。Gateway 的 pid 和 worker 的 pid 都不变，日志里没有插件重载（没有 `before plugin reload`）。
2. **失败能回滚**：分别构造三种坏版本：
   - `import` 抛错；
   - `selfTest` 失败；
   - 服务 stop 超时。

   三种情况下都要满足：进程继续用旧版，发布脚本把 `current` 写回旧 rev，所有进程都报告旧 rev。还要演练一次人工回滚。
3. **在途回合不出错**：在一次耗时 20–30 s 的工具调用（或者长回合）进行中执行热发布，这个回合正常结束（用的是旧代码），紧接着的下一次调用用新代码，日志里没有错误。

插件各自还有额外的检查：
- 接管插件：服务换代期间，卡片轮询不重复发卡、不漏更新；
- 会议插件：会议进行中换代，不掉线；
- 语音插件：通话进行中换代，不断线（在 VLab 合成通话里验证）。

上 V 之后：重启的标准动作照旧（`vlab.workers.status` 的 workers>0、没有 `pool is closing`、真实回复）；另外再做一次 1.5 那样的线上热发布，作为最终验收。

## 8. 约束和风险

- 全程不在运行中的 Gateway 上写 `plugins.*`。外壳装载和语音插件改路径都放在 `v-self-restart --while-stopped` 里做。
- 公共库出 bug 会影响所有套了外壳的插件。应对：
  - 外壳本身尽量小，并有单测；
  - 外壳在任何情况下都不往调用方抛「没有实现」：工具返回错误文本，钩子返回 undefined，`before_tool_call` 钩子绝不阻塞调用；
  - 第 1 批只装一个插件。
- 热发布太容易了，可能有人跳过 VLab。应对：发布脚本对 `--target v` 要求同一 rev 在 VLab 上有验收记录，和 `promote-to-v` 一样。
- worker 子进程里如果有某个模块已经在顶层缓存了旧实现的函数引用，就会绕过代理。应对：约定 3.3 里禁止顶层副作用，代码审查时专门查。
- 旧模块常驻内存。V 的 Gateway 堆已经很大（[[gateway-memory-findings]]），每次换代后在 status 里记录 `heapUsed` 的变化，作为观察项。

## 9. 需要 Tianyi 决定的

1. 批准本计划，以及「3 批 3 次重启、试点用 v-desktop-handoff」这个推荐（另一个选项是合并成 2 次）。
2. ~~是否卸载 respeaker~~：Tianyi 已同意下次重启时停用；makaron-image 改为升级（PR #736）。
3. 飞书接缝是否只先做第一段。
4. session-relay 和 worker 插件不套外壳，是否同意。
