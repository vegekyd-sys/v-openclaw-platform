# 自有插件一次装好、之后零重启（9.1 统一方案）

日期：2026-12-15（CST）。状态：**设计 + 可行性核对，尚未写实现，未动 V。** 分支 `claude/plugin-zero-restart-all`。

Tianyi 12-15 的目标：在 V（OpenClaw 2026.9.1 fork）上，我们自己的插件（现有的和以后的）加、改、删都不再重启 Gateway，并且「一次做完」：装这套东西只重启一次，之后插件的工作都零重启。

本文把已有的三块合成一个方案，并补上剩下的缺口：

- 热换外壳 `platform/plugin-hotswap/hotswap-shell.mjs`（PR #735 计划、#738 公共库，V Browser 0.7.0 和地图已在用）；
- 节点工具宿主 `apps/v-tool-host` + 固定 Gateway 工具 `v_card`（PR #773，未合，candidate 四个 runtime 通过）；
- 本文新增：通用宿主插件 `v-host`（预注册全部钩子和通用方法）、核心小补丁（钩子激活开关、工具描述缓存失效）、现有插件全部套外壳、飞书/Codex 的接缝。

**按要求先报告、后实现**：第 2 节是可行性核对结论，第 3 节是每个组件装、改、卸是否要重启。第 3.3 节列出「装好之后仍然要重启」的事项，**需要 Tianyi 拍板之后再动手**（第 9 节）。

## 1. 结论

- **可以做到「装一次，之后自有插件的加、改、删零重启」，但有边界。** 一次重启装好之后：
  - 新功能（工具、卡片、钩子、Gateway 方法、HTTP 接口、按钮回调、`/v` 子命令、后台服务）：零重启；
  - 现有自有插件（worker 池以外的 11 个）改代码、改卡片、改文案、改工具描述和参数：零重启；
  - 下线一个插件（工具从模型的工具表里消失、钩子不再执行、服务停止）：零重启。目录和配置项留着不加载任何东西，等某次本来就要发生的重启时顺手清掉。
- **仍要重启的（第 3.3 节，需要 Tianyi 拍板）**：
  1. **OpenClaw 核心 dist 的改动**：不在本方案范围内，照旧重启。10-02 至 12-02 的 117 次发版里 92 次改了核心，这一类重启本方案省不掉；
  2. 外壳本身（`hotswap-shell.mjs`）和 `v-host` 的固定注册面改动：设计成几乎不用改，但改了就要重启；
  3. worker 插件的 Gateway 侧（池管理器）；子进程侧继续用 `vlab.workers.roll`，不重启 Gateway；
  4. 新的渠道插件、新的 provider 类别（第一次接某种新 provider）、新的 CLI harness id：9.1 在启动时锁定，没有不改大核心的办法；
  5. 改 `openclaw.json` 里插件自己的配置块（`plugins.entries.<id>.config`）：会触发插件重载（有关掉 worker 池的前科）。约定以后插件配置放在插件自己的文件里，热读。
  6. 官方飞书、Codex 插件里**还留在 dist 里**的那部分定制（第 6 节）：接缝能把常改的几类挪出来，挪不出来的照旧要重启。
- **9.1 源码核对的关键发现**（第 2 节）：42 个钩子不能简单地全部预注册成空操作。其中 8 个只要有人注册就会改变行为或带来大开销，比如关掉飞书卡片的流式预览、让 `chat.send` 失去重启恢复、每回合深拷贝整段历史、Codex 每次原生工具调用多起一个进程。解决办法是一个约 10 行的核心补丁：注册项可以带一个「当前是否激活」的判断，不激活时对核心来说等于没注册。有这个补丁，42 个钩子都能预注册，没模块订阅时零开销。
- **一次重启里装的东西**（第 7 节）：核心小补丁 2 处、`v-host` 插件、外壳 1.1 升级、9 个现有插件换成外壳、飞书接缝 S1–S5（第一个热模块是完成提醒）。
- 上游 9.5 的整代插件热重载仍然不回移（原因见记忆 `upstream-plugin-reload-backport`：最小子集 1.2–1.6 万行，源码捕获曾写满磁盘、让子会话冻结 42 s）。

## 2. 9.1 源码核对（实现之前要确认的）

核对对象：`~/openclaw-versa` 分支 `versa/main`（= V 跑的 9.1 fork），和 V 上 `/opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/core/dist` 的字节。

### 2.1 注册面在启动时锁定

- `register()` 必须同步，返回后 api 被关闭：`loader-module-runtime.ts:47–76` 用 Proxy 包住 api，`close()` 之后每个注册方法静默返回 `undefined`。**所以运行中不能新增任何钩子、方法、路由、命令或工具**，宿主插件必须在启动时把将来可能用到的入口都登记好。
- 工具名必须写在清单 `contracts.tools` 里（`registry-registrars-tools-hooks.ts:223–240`），每回合解析时还要再按清单过滤（`tools.ts:822–842`）。
- 工具描述有缓存（`tool-descriptor-cache.ts`，键 = 插件 id + 来源 + 回合上下文），缓存命中后就不再调用工具工厂。所以现在外壳里「换了工具描述、参数或者想让工具消失」都不会生效，这是 #735 要求「surface 有一点不同就拒绝热换」的原因。
- 插件入口模块按路径缓存，`plugins.*` 重载只会重跑 `register()`（`docs/plugin-hot-update-91.md`）。

### 2.2 42 个钩子逐个核对

完整表格见附录 A。结论：

| 类别 | 钩子 | 预注册一个空操作的代价 |
|---|---|---|
| 无代价，可直接预注册（23 个） | `model_call_started/ended`、`llm_output`、`before/after_compaction`、`session_start/end`、4 个 `subagent_*`、`gateway_start/stop`、`cron_reconciled/changed`、`channel_pairing_requested`、`message_received`、`message_sent`、`inbound_claim`、`before_install`、`resolve_exec_env`、`before_model_resolve`、`heartbeat_prompt_contribution`、`tool_result_persist`、`skill_proposal_changed` | 一次 await，或者只在罕见事件上触发 |
| 中等代价（5 个） | `agent_end`（/vcc 每轮多读一次历史尾部，最多 5 MB）、`after_tool_call`（Codex 每次原生工具调用多起一个 relay 进程）、`skill_changed`、`skill_proposal_evaluate`、`before_agent_finalize`（Codex 每轮多起一个 Stop relay 进程） | 每回合或每次工具调用都要付 |
| 会改变行为或代价很大（14 个） | `message_sending`、`reply_payload_sending`（**关掉飞书卡片、Telegram 草稿等流式预览**）；`before_dispatch`、`reply_dispatch`、`before_agent_run`、`before_message_write`（**`chat.send` 失去重启恢复**）；`before_prompt_build`、`agent_turn_prepare`、`llm_input`（**每回合深拷贝整段历史**，V 的大会话 80–180 MB）；`before_agent_reply`（每回合多两次会话库写入）；`before_tool_call`（每次工具调用多一份参数拷贝和审计；Codex 多起 relay 进程）；`before_reset`（`/new` 时读完整旧会话） | 不能常驻 |

另外：
- 9 个「会话类」钩子（`before_model_resolve`、`agent_turn_prepare`、`before_prompt_build`、`before_agent_reply`、`llm_input`、`llm_output`、`before_agent_finalize`、`agent_end`、`before_agent_run`），非内置插件要在配置里写 `plugins.entries.<id>.hooks.allowConversationAccess=true` 才会被接受，否则只打一条警告就丢掉。`v-host` 安装时一次写好。
- `before_agent_run`、`before_install`、`before_tool_call` 是 fail-closed：宿主抛错或超时会挡住操作。外壳已经保证钩子不抛错；`before_agent_run` 返回 `null`（不是 `undefined`）也算阻止，宿主统一返回 `undefined`。
- `tool_result_persist`、`before_message_write` 是同步钩子，不能 await：订阅它们的模块必须事先加载好，热换时在后台加载，加载完成前沿用旧版本。
- 同优先级的钩子按注册顺序执行（`hooks.ts:281`，稳定排序）。宿主每个钩子只有一个注册项、一个优先级和一个超时，模块之间的顺序由宿主自己排；15 s 的修改型钩子超时由所有模块共享。

### 2.3 核心补丁 P1：钩子注册项的激活开关（约 10 行）

- 位置：`src/plugins/hooks.ts` 的 `getHooksForName`（所有 `run*`、`hasHooks(name, ctx)`、按插件定向调用、Codex relay 匹配都经过它）、`hasHooks` 的无上下文快路径、`getHookCount`，以及 `gateway/conversation-route-ownership.ts:43` 直接读 `typedHooks` 的地方。
- 做法：处理函数上可以挂 `handler[Symbol.for("openclaw.v.hookActive")] = () => boolean`；返回 `false` 时这个注册项被跳过，`hasHooks` 也当它不存在。不改注册器，不改类型；没挂这个符号的注册项行为完全不变。
- V 上对应的 dist：`hook-runner-global-DLqoAE5f.js`（`getHooksForName` 第 486 行、`hasHooks` 第 1310 行）和 `conversation-route-ownership-PtLcUfi1.js`。这两个文件我们以前没打过补丁，V 上是 9.1 原样字节。
- 判断函数每次工具调用、每次写会话都会被调，必须同步、极快：宿主用一个按钩子名的计数表（模块订阅时加一），判断就是一次数组下标读取。
- 激活生效有滞后：有些调用方在回合或调度器开始时读一次「有没有钩子」（Codex relay 计划按回合、飞书预览开关按回复调度器、/vcc 按回合），所以模块订阅后**下一回合**生效。这与工具「下一回合可见」一致。

### 2.4 核心补丁 P2：按插件让工具描述缓存失效（约 10 行）

- 位置：`src/plugins/tool-descriptor-cache.ts`，V 上在 `tools-D1uCZ7Tn.js`（同样没打过补丁）。
- 做法：把 `invalidate(pluginId)` 挂到 `globalThis[Symbol.for("openclaw.v.pluginToolDescriptorCache")]`，删掉这个插件的所有缓存键。外壳在换代后调用它。
- 效果：外壳的新版本可以改**已在清单里的工具**的描述和参数，也可以让工厂返回 `null` 把工具从工具表里拿掉（下线）。新工具名仍然不行（清单锁定），新工具名走工具宿主（第 4.3 节）。
- worker 子进程各有一份缓存，外壳在每个进程里各自换代、各自调用，不需要跨进程通知。

### 2.5 其他注册面

| 注册面 | 9.1 的匹配方式 | 宿主怎么预留 |
|---|---|---|
| Gateway 方法 | 按名字精确匹配，未知方法返回 `unknown method` | 固定三个：`v.call`（operator.write）、`v.read`（operator.read）、`v.admin`（operator.admin），参数 `{method, params}`，按模块登记的子方法名分发 |
| HTTP 路由 | 支持 `match: "prefix"`（`http-registry.ts:112`） | 两个前缀：`/v/`（`auth: "gateway"`）、`/v-pub/`（`auth: "plugin"`，模块自己鉴权） |
| 斜杠命令 | 按名字精确匹配 | 固定一个 `/v <子命令> …`，子命令由模块登记。想要不带 `/v` 的新命令，只能订阅 `before_dispatch`（会让 `chat.send` 在订阅期间失去重启恢复，不推荐） |
| 按钮回调（interactive） | 按渠道 + 命名空间（`interactive-registry.ts:72`）；9.1 只有 Telegram、Discord、Slack 走这里 | 在这三个渠道各登记命名空间 `v`。飞书卡片按钮不走这里，用 OpenClaw 原生 quick 回调（`v_card` 已验证）或飞书接缝（第 6 节） |
| 后台服务 | 按 id | 一个服务 `v-host`，模块的 `service.start/stop` 由宿主调度 |
| 工具 | 清单锁名字 | 固定一个 `v_card`（来自 #773 的 v-render，并入 v-host）；新工具名走节点工具宿主 |
| provider（网页搜索、抓取、生图、实时语音、语音合成…） | 按 id，启动时登记 | 每个**已在用**的类别由现有插件的外壳代理（第 5 节）；第一次接入一个新类别要重启（第 3.3 节） |
| CLI harness（`registerCliBackend`） | 按 id | 现有的 `v-antigravity` 外壳代理 `prepareExecution`、`resolveExecutionArgs`；静态字段（命令、参数格式）锁定；新的 harness id 要重启 |
| 渠道 | 按 id | 不预留（渠道是官方插件，新渠道要重启） |

## 3. 每个组件：装、改、卸要不要重启

### 3.1 一次性安装（一次 Gateway 重启）

| 组件 | 内容 | 为什么必须这次装 |
|---|---|---|
| 核心补丁 P1、P2 | 3 个 dist 文件，源码进 openclaw-versa `versa/main` 并配测试，`release/source-map.json` 映射 | dist 只在启动时加载 |
| `v-host` 插件 | 外壳 1.1 + 固定注册面（42 个钩子、3 个方法、2 个路由前缀、`/v` 命令、3 个 interactive 命名空间、1 个服务、`v_card`）；两份配置（主配置、worker 配置）都写，`allowConversationAccess=true` | 新插件只在启动时加载 |
| 外壳 1.1 | 公共库升级：命令、路由、provider、CLI backend、interactive 代理；软注册面（描述、参数）可热换；下线版本；旧插件适配器（第 5.2 节） | 外壳文件本身只在启动时加载 |
| 9 个现有插件换外壳 | 见第 5 节 | 同上 |
| 节点工具宿主 | `v-map-node.service` 的 server `v` 换成工具宿主（#773） | 只重启节点，**不动 Gateway**，可以在这次重启之前或之后做 |
| 飞书接缝第一段 | 第 6 节 | 飞书插件 dist 只在启动时加载 |

### 3.2 装好之后：零重启的操作

| 操作 | 怎么做 | Gateway | worker | 生效时间 |
|---|---|---|---|---|
| 新工具（无需会话上下文） | `vtool add <模块>`（节点工具宿主） | 不动 | 不动 | 下一回合（实测 0.3–0.6 s 上架） |
| 新工具（要发卡片/图/按钮） | 同上 + `v_card(ref)` | 不动 | 不动 | 下一回合 |
| 新工具（要知道是谁、在哪个会话） | 同上 + 调用上下文旁路（第 4.3 节） | 不动 | 不动 | 下一回合 |
| 新钩子逻辑 | `v-host` 模块订阅钩子名，发新 rev | 不动 | 每个进程自己跟 `current` | 下一次调用；部分钩子下一回合（2.3） |
| 新 Gateway 方法 / HTTP 接口 / `/v` 子命令 / 后台服务 | `v-host` 模块 | 不动 | — | 秒级 |
| 现有插件改代码、卡片、文案 | 外壳发新 rev（已有机制） | 不动 | 每个进程自己切 | 下一次调用 |
| 现有插件改工具描述或参数 | 外壳 1.1 + P2 | 不动 | 同上 | 下一回合 |
| 现有插件下线 | 发「下线」rev：工具工厂返回 `null`（P2 让它真的从工具表消失）、钩子不激活（P1）、服务停止 | 不动 | 同上 | 下一回合 |
| 坏版本 | 外壳拒绝或自动退回上一版（已有机制，#735 / #773 验证过） | 不动 | 同上 | — |

### 3.3 装好之后仍然要重启的（**需要 Tianyi 拍板**）

| 事项 | 频率估计 | 为什么省不掉 | 建议 |
|---|---|---|---|
| OpenClaw 核心 dist 改动 | 高（两个月 92 次） | 不在插件范围内 | 照旧，搭车合并重启 |
| 外壳文件、`v-host` 固定注册面、各插件 `openclaw.plugin.json` | 低（设计成几乎不变） | 启动时加载 | 外壳保持极小；改了就排进下一次重启 |
| worker 插件 Gateway 侧（池管理器） | 中（两个月 19 次，几乎都和核心一起） | 它持有子进程和在途回合，换代等于换池子，正是 9-20 停摆那类风险 | 子进程侧照旧 `vlab.workers.roll`；Gateway 侧不套外壳 |
| 新渠道插件、第一次接入新的 provider 类别、新的 CLI harness id | 低（例：/neon 首装） | 9.1 按 id 在启动时登记，没有小补丁能绕开 | 照旧；可以在 `v-host` 里给最可能出现的类别预留一个「代理 provider」，等真有需求再定 |
| 改 `openclaw.json` 里插件的配置块 | 低 | 触发插件重载，有关掉 worker 池的前科 | 约定：插件配置放插件自己的文件里热读，`openclaw.json` 只留路径 |
| 飞书、Codex 插件里仍留在 dist 的定制 | 中（见第 6 节） | 接缝只能挪出常改的几类 | 接缝分段做，按改动频率排 |

## 4. v-host：通用宿主插件

### 4.1 目录

```
<pluginRoot>/                        /opt/v-host/plugin（路径永远不变）
  openclaw.plugin.json               contracts.tools = ["v_card"]；configSchema 只有路径
  index.js  hotswap-shell.mjs  surface.json
  current                            一行：生效的 host rev
  releases/<rev>/impl.mjs            宿主的分发逻辑（本身也热换）
<modulesRoot>/                       /opt/v-host/modules（openclaw 可写，V 自己能发）
  <name>/current
  <name>/releases/<rev>/module.mjs, module.json, templates/…
```

### 4.2 模块约定

```js
// module.json：{ "name": "...", "hooks": {"message_received": {"priority": 0}}, "methods": ["x.y"],
//                "routes": ["/v/x"], "commands": ["x"], "interactive": ["telegram"], "service": true }
export async function createModule({ sdk, config, logger, store, paths, role, rev, host }) {
  return {
    hooks:   { message_received: async (event, ctx) => {} },
    methods: { "x.y": async ({ params, client }) => result },     // 经 v.call / v.read / v.admin
    routes:  { "/v/x": async (req, res) => {} },
    commands:{ x: async (ctx, args) => reply },                     // /v x …
    interactive: { telegram: async (ctx, payload) => {} },
    service: { start, stop },
    selfTest, dispose,
  };
}
```

- 订阅表由宿主按所有激活模块的 `module.json` 计算；P1 的激活判断读这张表。没有模块订阅的钩子，对核心来说不存在。
- `module.json` 的变化（新订阅一个钩子）本身就是热的：只是宿主重新算订阅表。
- 模块之间：同一钩子按模块声明的优先级排序；修改型钩子的结果按 9.1 原生合并规则合并；任一模块抛错只记日志，不影响其他模块，也不让 fail-closed 钩子挡住调用。
- 同步钩子（`tool_result_persist`、`before_message_write`）只调用已经加载完的模块。

### 4.3 工具与会话上下文

- 新工具名一律走节点工具宿主（#773 已验证 worker、/vds、/vcodex、/vcc 四个 runtime 下一回合可见、Gateway 和节点 pid 不变）。
- 节点工具拿不到会话。三种需求分别这样解决：
  - 发卡片、图、按钮：`v_card(ref)`（#773）。
  - 知道发起人和会话：**调用上下文旁路**（新增）。`v-host` 的 `before_tool_call` 只对节点工具（`v_*`）激活，把 `{toolName, 参数摘要, sessionKey, requester, deliveryContext, toolCallId}` 写进本机 spool（同 #773 的 spool 目录，60 s 过期），键是工具名 + 参数的规范化哈希。工具宿主收到调用后按同一个键取上下文。同一个键同时有两条以上未取的记录时不给身份（宁可拒绝，不认错人）。不改参数，所以绕开了 Codex 拒绝钩子改写参数的问题（记忆 `codex-refuses-hook-param-rewrite`）。
  - 在会话里做 Gateway 侧的事：模块通过 `v.call` 调 `v-host` 里的 Gateway 侧模块，带上旁路拿到的上下文令牌。
- 是否需要旁路，取决于以后的功能；第一版先实现并测试，代价只在有节点工具调用时发生。

### 4.4 v_card

- 并入 `v-host`（少一个插件），名字、参数和行为与 #773 一致，实现放在宿主 rev 里。

## 5. 现有自有插件

### 5.1 清单与处理

| 插件 | 注册了什么 | 两个月改动 | 处理 |
|---|---|---|---|
| v-browser-device | 工具 | 已是外壳 0.7.0 | 升级到外壳 1.1 |
| v-map-cards | 工具 `map_card` | 已是外壳 | 升级到外壳 1.1；以后地图卡走工具宿主 + `v_card`，它可以下线 |
| v-desktop-handoff | 3 工具、服务、3 命令、`before_tool_call` | 5 次 | 外壳 1.1（含命令代理） |
| v-meeting-bridge | 4 工具、6 方法、服务；自带 `core-loader.js` | 2 次 | 外壳 1.1，`vmeeting.reload` 保留为别名 |
| v-browser-fill | 1 工具 | 2 次 | 外壳 1.1 |
| v-deepseek-web | 网页搜索、抓取 provider | 1 次 | 外壳 1.1（provider 代理） |
| v-antigravity（/neon） | CLI backend | **12-01 至 12-11 改了 6 次，最频繁** | 外壳 1.1（`prepareExecution`、`resolveExecutionArgs` 代理）；静态字段改动仍要重启 |
| v-node-tool-guard | `before_tool_call` | 1 次 | 外壳 1.1 |
| makaron-image | 生图 provider | 1 次 | 外壳 1.1（provider 代理） |
| v-voice-gpt-live（v-voice 仓库） | 8 方法、实时语音 provider | 每次语音发版都换目录（改 `plugins.load.paths` 就要重启） | 外壳装在固定路径 `/opt/v-voice-gpt-live/plugin`，`current` 指向语音发布目录里的实现；要和 V-voice 线程一起做，通话中换代单独验证 |
| v-session-relay | 方法、`before_tool_call`、账本引擎服务；和核心补丁经 5 个全局符号互调 | 4 次（最近 12-10） | **改为也套外壳**（#735 原计划不套）：引擎已经能扛 Gateway 重启，热换就是一次服务停止再启动；新 rev 在 `service.start` 里重新挂 5 个全局符号。要单独验证账本在换代前后一致 |
| worker（vlab-agent-worker-isolation） | 池、harness、方法、服务 | 19 次，几乎都和核心一起 | **不套外壳**（第 3.3 节） |
| respeaker-agent-bridge、xiaoai、openclaw-deck | — | 已停用 | 这次重启时从 `plugins.allow` 摘掉 |

夜班的 `workboard`、`nightshift-feishu` 属于 v-nightshift 仓库，按 AGENTS.md 不在这里改；外壳 1.1 是公共库，夜班线可以自己套。

### 5.2 旧插件适配器

外壳 1.1 自带一个适配器：实现目录里放的是**原样的旧插件代码**，适配器在加载时用一个「记录型 api」跑一遍旧插件的 `register()`，把它登记的工具、钩子、方法、命令、路由、provider、服务收集起来，作为这一版的实现。这样现有插件不用改写成 `createImpl` 也能热换。

- 旧插件 `import "openclaw/plugin-sdk/…"`：打包时把这些说明符改写成目标机 dist 里 `plugin-sdk/<x>.js` 的绝对路径（V 上 `dist/plugin-sdk` 有 473 个文件）。和核心用的是同一个文件 URL，所以是同一个模块实例。
- 打包时用同一个记录型 api 生成 `surface.json`，保证外壳登记的和实现提供的一致。

## 6. 飞书与 Codex 插件的接缝

清单依据：V 上最新的捕获 `release/captured/lane-yield-20261214.feishu`（12-14 22:09 起在线）、`…codex`，对照上游 9.1 基线和 `release/source-map.json`。

**前置问题**：V 现在跑的飞书线（openclaw-versa 上的 f73ee27 → 54feffb）**不在 `versa/main` 里**（`git merge-base --is-ancestor` 两个都不是祖先）。接缝的源码要进 `versa/main`，所以第一步是把这条线并回去。

### 6.1 飞书：改了什么、改得多频繁

monitor.account（445 KB）在 10-01 以后有 19 次捕获变过字节。定制分 15 类，其中改得最多的：

| 类别 | 10-01 以后 | 在 dist 里的位置 |
|---|---|---|
| 任务卡、续接、交还进度（I） | 4 次发版，脚本 17 次提交 | 卡片适配器 + 回复调度器里 17 处分支 + `v-feishu-task-presentation.mjs` |
| 手机标签、私聊上下文（K） | 5 次，其中 3 次只改模块 | 事件处理 3 处 + `v-feishu-phone-tabs.mjs` |
| 回复卡生命周期、首字埋点（F、G） | 5 次（10-05 至 10-10），之后没动 | streaming-card `start()`、调度器 |
| 模型自写卡片和图片（H） | 2 次（11-04） | streaming session、`reply-delivery-result` |
| 入站补拉、lane-release、block-media（N、O） | 3 次 | 入站队列、lane 占用 |
| 按钮回调、提问卡、凭据卡、状态行、语音确认、审批（A–E、L、M） | 各 1 次，集中在 10 月上旬 | card.action 链、账户启动、调度器 |

### 6.2 接缝：dist 里只留一行调用

dist 里加一个代理 `v-feishu-hot.mjs`（和外壳同一套 `current` + `releases/<rev>/` 机制），上游代码在下面 6 个点各调一次。热模块**不直接 import 带哈希的 chunk**，上游内部函数由代理通过 `deps` 传进去，这样上游的 chunk 名变了热模块不用改。

| 接缝 | 上游调用点 | 热模块拿到什么 | 覆盖 |
|---|---|---|---|
| S1 按钮回调 | `registerEventHandlers` 的 card.action 链 | 回调数据、cfg、账户、client | A、B 提交、C、L、M |
| S2 事件 | 3 处事件分发 | 事件类型和内容、账户、client 工厂 | K |
| S3 账户生命周期 | `monitorSingleAccount` 里 5 处注册 | 账户、client、`handleMessage` 等，返回 dispose | C 订阅、E、J、M；补拉的策略 |
| S4 每轮回复的 presenter | `createFeishuReplyDispatcher` 开头建一个，回复开始、出卡、进度、定稿前后调用 | 会话、聊天、发起人、卡片 id、发卡和定稿时间 | D、E、G，F 的页脚和空卡判定；**完成提醒**（6.4） |
| S5 卡片 JSON 构建 | streaming session 的整卡、部分卡、模型卡、图片改链 | 纯函数，输入卡片状态，输出 JSON；序号和 HTTP 留在 dist | H、B 的渲染 |
| S6 任务卡编排 | `registerTaskPresentation` 和卡片适配器 | 代理注册一次，`open()` 的编排在热模块 | I 的编排部分 |

留在 dist、做不成热模块的：预建卡片（改了发送顺序和序号）、任务卡在调度器里的语义分支、最终文本去重、block-media、lane-release、改写 Session 原型的提问流、语音策略依赖导出。这些以后再改仍要重启。

**收益**：过去 10 次 monitor.account 的改动里约 7 次落在 S4、S5、S6；S1–S3 改得少，但风险低，是地基。

### 6.3 Codex

- Codex 插件在 V 上的路径随 npm generation 变，改动大头在 `run-attempt` 的状态机里（两个月约 10 次）。
- 能做成热模块的只有约三分之一：工具策略（安全拒绝名单、网页搜索计划）、线程配置叠加、developer 上下文文本（发送者上下文、压缩交接、bootstrap 记忆）、线程轮换阈值、计时埋点、DeepSeek 模型目录和指令文件。
- 必须留在 dist：首字屏障和回合激活、失败线程恢复、模型等待看门狗、回合结束清理、跟进准入、stdio 进程检查、历史尾读、settled 收尾。
- 建议：**这次不做 Codex 接缝**，收益明显低于飞书；如果 Tianyi 要求覆盖面最大，可以把上面 6 个策略点各留一行调用，一起放进这次重启（多约 2–3 天）。

### 6.4 第一个飞书热模块：完成提醒

- 来源：「流式回复结束时没有手机通知」那条线的方案（分支 `claude/inspiring-driscoll-c7be05`，只有文档 `docs/feishu-completion-notify-proposal-20261210.md`，没有代码，未推送；那个 session 现在没在跑）。
- 规则：卡片正常定稿、从发卡到定稿超过 60 s、发起人是真人时，用 `im.message.reply` 回复原卡片发「✅ 完成（用时…）：首句」，群里 @发起人；出错发「⚠️ 没完成」；等 ask_user 时发「❓ V 在等你回答」。发起人中途又发了消息就不补发。
- 挂在 S4 的 `afterClose` 上。dist 位置在 `performStreamingClose` 里 `closeWithResult` 返回之后；需要的数据（发起人、群聊/私聊、发卡和定稿时间、卡片和消息 id）都在那里。
- 以后改阈值、文案、规则都是热发布。

## 7. 上线计划（一次重启）

1. **开发和 candidate**（不动 V，不合 dev）：
   - P1、P2 源码进 openclaw-versa（先把飞书线 54feffb 并回 `versa/main`），配测试；dist 补丁脚本按 V 线上字节构建（`hook-runner-global-DLqoAE5f.js`、`conversation-route-ownership-PtLcUfi1.js`、`tools-D1uCZ7Tn.js`），`release/source-map.json` 映射；
   - 外壳 1.1 + 单测；`v-host` + 单测；9 个插件换外壳；飞书接缝 S1–S5 + 完成提醒模块；
   - VLab candidate 跑第 8 节的验收。
2. **Tianyi 批准后**：合 dev，共享 VLab 集成验收（一次重启）。
3. **V 上一次重启**：
   - `promote-to-v --apply` 放好 dist 补丁和插件文件（新插件目录先核对属主，见记忆 `promote-new-plugin-owner-uid501`）；
   - `v-self-restart --while-stopped "configure-v-host.mjs apply"`：停机时写两份配置（`v-host` 的路径、`plugins.allow`、`allowConversationAccess`；语音插件改固定路径；摘掉已停用的 respeaker、xiaoai、deck），写之前留 undo；
   - 起来后：`vlab.workers.status` 的 workers>0、没有 `pool is closing`、真实回复；四个 runtime 各一轮；
   - 当场演练零重启：每类各发一次热版本（加一个工具宿主模块、加一个钩子模块、改一张现有插件的卡片、下线一个测试工具、发一个坏版本看它被拒），全程 Gateway 和 worker pid 不变；
   - 记录 PR：capture + CHANGELOG（同一个 PR）、parity 加「各插件 `current` 和 rev 目录哈希」。
4. **回滚**：热版本用各自的 `rollback`（秒级）；整体用 `configure-v-host.mjs revert` + promote 回滚，要一次重启。

工作量估计：P1/P2 1 天；外壳 1.1 + 适配器 2 天；v-host 2 天；9 个插件换外壳 2–3 天；飞书接缝 S1–S5 + 完成提醒 4–6 天；candidate 2 天。合计约 2–3 周。

## 8. 验收

每个组件在 VLab candidate 上证明：

1. 新增、修改、删除一个模块或插件版本，Gateway pid 和 worker pid 不变，日志里没有插件重载；
2. 坏版本被拒绝或自动退回；
3. 四个 runtime（worker、/vds、/vcodex、/vcc）下一回合看到变化；
4. P1：没有模块订阅时，飞书卡片仍有流式预览，`chat.send` 仍有重启恢复，Codex 不多起 relay 进程（对照组：不打 P1 预注册同样的钩子，应当复现这三个问题）；
5. P2：改工具描述、下线工具，下一回合工具表跟着变。

## 9. 需要 Tianyi 拍板

1. 第 3.3 节这些「装好之后仍要重启」的事项是否接受。尤其是：核心 dist、worker 池、新渠道/新 provider 类别/新 harness id。
2. 核心补丁 P1、P2 是否同意进 `versa/main`。
3. session-relay 改为也套外壳（#735 原计划不套）。
4. 飞书接缝这次做 S1–S5（含完成提醒），S6 和 Codex 接缝是否也放进这次重启（第 6 节）。
5. 约 2–3 周的工作量和「一次重启」的上线方式（第 7 节）。

## 附录 A：42 个钩子

核对于 `versa/main`。V = 并行 void，M = 顺序修改型，C = 认领型，S = 同步。「只因有人注册才发生的事」是预注册空操作的代价。

| 钩子 | 类型 | 触发频率 | 只因有人注册才发生的事 | 结论 |
|---|---|---|---|---|
| before_model_resolve | M | 每次 run | 无 | 可常驻 |
| agent_turn_prepare | M | 每次 attempt | 深拷贝整段历史（`hooks.ts:843`） | 必须带开关 |
| before_prompt_build | M | 每次 attempt；Codex 也走 | 深拷贝整段历史；Codex 失去快速返回 | 必须带开关 |
| before_agent_reply | C | 每次 run | 每回合多两次会话库写入（重启恢复标记） | 必须带开关 |
| model_call_started / ended | V | 每次模型调用 | 小事件 | 可常驻 |
| llm_input | V | 每次 attempt | 内嵌 runtime 拷贝全部历史；/vcc 每轮读一次历史尾部 | 必须带开关 |
| llm_output | V | 每次 attempt | 无 | 可常驻 |
| before_agent_finalize | M | 每回合 | Codex 每轮多起一个 Stop relay 进程 | 带开关 |
| agent_end | V | 每回合 | /vcc 多读一次历史尾部 | 带开关 |
| before/after_compaction | V | 压缩时 | 无 | 可常驻 |
| before_reset | V | `/new` | 读完整旧会话 | 必须带开关 |
| inbound_claim | C | 只对宿主拥有的绑定 | 无 | 可常驻 |
| channel_pairing_requested | V | 罕见 | 无 | 可常驻 |
| message_received | V | 每条入站 | 小事件 | 可常驻 |
| message_sending | M | 每个出站 payload | **关掉飞书、Telegram 等的流式预览** | 必须带开关 |
| reply_payload_sending | M | 同上 | 同上 + 每个处理函数拷贝一次 payload | 必须带开关 |
| message_sent | V | 每次发送 | 小事件 | 可常驻 |
| before_tool_call | M，fail-closed | 每次工具调用 | 参数拷贝和审计；Codex 每次原生工具调用起 relay 进程 | 必须带开关（V 上已有守卫、接管、relay 在用，代价已经在付） |
| after_tool_call | V | 每次工具调用 | Codex 每次原生工具调用起 relay 进程 | 带开关 |
| tool_result_persist | S | 每个工具结果 | 无（会话守卫安装时决定） | 可常驻 |
| before_message_write | S | 每次写会话 | 每次写都算「改过」；**`chat.send` 失去重启恢复** | 必须带开关 |
| session_start / end | V | 会话开始、结束 | 无 | 可常驻 |
| subagent_delivery_target / spawned / progress / ended | M/V | 子 agent | 小事件 | 可常驻 |
| gateway_start / stop | V | 启动、停止各一次 | stop 计入 5 s 关机预算 | 可常驻 |
| heartbeat_prompt_contribution | M | 心跳回合 | 无 | 可常驻 |
| cron_reconciled / changed | V | 定时任务变化 | 无 | 可常驻 |
| skill_proposal_evaluate | 特殊 | Workshop 评估 | 多一次冲突检查，评估器记为 skipped | 带开关 |
| skill_proposal_changed | V | Workshop | 拷贝并冻结事件 | 可常驻 |
| skill_changed | V | 技能安装、变更 | 每次应用前后对技能目录做快照 | 带开关 |
| before_dispatch | C | 每条入站 | **`chat.send` 失去重启恢复** | 必须带开关 |
| reply_dispatch | C | 每条入站 | 构建大事件；**`chat.send` 失去重启恢复** | 必须带开关 |
| before_install | M，fail-closed | 罕见 | 无 | 可常驻 |
| before_agent_run | M，fail-closed | 每次 run | 拷贝全部历史；**`chat.send` 失去重启恢复**；返回 `null` 即阻止 | 必须带开关 |
| resolve_exec_env | M | 每次 exec | 解析执行主机 | 可常驻 |

有 P1 之后，`v-host` 对 42 个钩子一律挂开关，没有模块订阅就对核心不存在；上表的「可常驻」只说明不打 P1 时哪些可以先用。
