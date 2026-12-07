# 插件零重启（9.1）：节点工具宿主 + 通用卡片工具 `v_card`

日期：2026-12-08（CST）。状态：**设计 + VLab candidate 原型，未合入 dev，未动生产 V。** 分支 `claude/plugin-zero-restart`。

起因：Tianyi 要求「插件更新可以不重启 Gateway」，地图是第一个实验。#766 把查询做成了节点 MCP（零重启），但卡片做成了新的 Gateway 插件 `v-map-cards`，首装要重启一次，所以 Tianyi 判定工程目标没达成。本文借鉴上游 9.5 的插件热重载，给 9.1 设计一套我们自己的零重启机制。

## 1. 结论

- **推荐路线：节点上的「工具宿主」+ Gateway 上一个名字固定的通用卡片工具 `v_card`**（第 4 节）。
  - 工具宿主（`apps/v-tool-host`）是节点上的一个 MCP server，里面按模块挂工具。模块的新增、更新、删除都只改文件，宿主发 `notifications/tools/list_changed`，节点不足 1 秒重新发布，**节点和 Gateway 都不重启**。
  - 需要会话或飞书凭据的事（发卡片、发图、按钮回到同一个会话），交给 Gateway 上的 `v_card`：节点工具把卡片放进本机 spool，返回一个 ref，模型再用这个 ref 调 `v_card`。`v_card` 是普通插件工具，四种 runtime 里都带着本回合的渠道和目标。它的名字和参数永远不变，代码在热换外壳里，所以**装好之后它本身也不再需要重启**。
  - 谁能用哪个节点工具，仍由已上线的 `v-node-tool-guard` 管，策略文件热读。
- **VLab candidate 四种 runtime 全部通过**（worker、/vds、/vcodex 用真模型；/vcc 用假 claude 走真回环）：Gateway 和节点 pid 全程不变，新工具名上架 0.3–0.6 s、下架 0.06–0.4 s，下一回合就能用或就没有；坏版本被拒或自动退回；卡片带图带按钮、点击回到同一会话；`v-render` 自己也热换成功。地图验收在三个真模型 runtime 上通过（第 6 节）。
- **首装：1 次 Gateway 重启**（装 `v-render` 插件，两份配置都要写），可以搭下一次排队的重启，不单独为它重启。之后新增、修改、删除工具，包括带卡片的工具，都是 0 次。
- **地图卡片：按本方案可以不重启上线**（三个真模型 runtime 已验证）。`map_card` 改成工具宿主里地图模块的第二个工具 `v_map_card`，卡片经 `v_card` 发出，地图的开、改、关不再碰 Gateway。
  - 现状：#766 的 `v-map-cards` 已在 12-08 凌晨按「重启一次」装上 V（`docs/v-map-cards-golive-20261208.md`），所以地图这一次的重启已经花掉了。本方案的价值在之后：装 `v-render` 的那一次重启之后，**下一个**带卡片的功能（以及地图卡片的新工具名）都不用再重启。
  - `v-map-cards` 本身也在热换外壳里，改它的代码不用重启；它做不到的是加新工具名。
- **做不到零重启的**：新的钩子（hook）、新的 Gateway 方法、新的渠道。9.1 在启动时锁定插件的注册面，没有公开机制绕开；要么在 `v-render` 的固定注册面里预留通用入口（每加一种仍要一次重启），要么等升级到 9.5+ 用上游的热重载（第 3 节）。
- 上游 9.5 的 `server-plugin-reload` **不建议移植**：它依赖 9.5 整套「代」模型，移植等于把 9.5 插件运行时搬回 9.1，还会和我们现有的几十个 dist 补丁重叠（第 3 节 c）。

## 2. 9.1 为什么装插件、加工具要重启

核对的源码：`~/openclaw-versa` 分支 `origin/2026.9.1`。

1. **工具名必须先写进 manifest。** `src/plugins/registry-registrars-tools-hooks.ts:223-272`：`registerTool` 要求 `contracts.tools` 声明了全部工具名，否则报错不注册。
2. **每回合解析时还会再按声明过滤一次。** `src/plugins/tools.ts` 的 `resolvePluginTools`：每回合确实会调用工具工厂（所以已有工具的代码可以热换，热换外壳就是这样做的），但工厂返回的工具要过 `findUndeclaredPluginToolNames`、`filterManifestToolNamesForAvailability`、`isManifestToolNameAvailable`，名字不在 manifest 里就丢掉。另外还有工具描述缓存（`tool-descriptor-cache`），按插件来源和配置做键。
3. **插件入口模块按路径缓存**，Gateway 运行期间不清（`docs/plugin-hot-update-91.md`）；改 `plugins.*` 只会重跑 `register()`，代码还是旧的，而且有把 worker 池关掉的前科（记忆 config-hot-reload-kills-worker-pool）。`config-reload-plan.ts` 里 `plugins.load`、`plugins.installs` 本身就是 restart 类。
4. **唯一的动态工具名通道是节点工具。** `src/agents/node-plugin-tools.ts` 的 `createNodePluginTools` 每回合按当时连着的节点的 `nodePluginTools` 生成工具，名字是 `<server>_<tool>`，不经过 manifest。#760 已经验证过：节点上加、改、删工具，三个 harness 的下一回合都能用上（`docs/node-mcp-zero-restart-20261207.md`）。

缺的只有一样：节点工具拿不到会话，也没有飞书凭据，不能自己发卡片。这正是 #766 把卡片做成 Gateway 插件的原因。

| 节点工具缺什么 | 9.1 里哪里有 | 能不能借用 |
|---|---|---|
| 当前会话（渠道、目标、账号） | 插件工具的工厂上下文 `messageChannel`、`deliveryContext`；钩子上下文的 `sessionKey`、`requester` | 插件工具：四种 runtime 都有（worker、Codex 动态工具、claude-cli 回环都要构造插件工具）。钩子：见下 |
| 改写给模型看的结果 | `registerAgentToolResultMiddleware` | 只覆盖 `openclaw`、`codex` 两种 runtime，claude-cli 的 MCP 回环不走（`agent-tool-result-middleware.ts`、`mcp-http.handlers.ts` 只调 `runBeforeToolCallHook`） |
| 工具完成后的通知 | `after_tool_call` | 回环（/vcc）**不触发**；embedded 和 Codex 中继会触发 |
| 把调用和节点那边对上 | `node.invoke` 带 `idempotencyKey=toolCallId`、`sessionKey` | 节点只把 `name` 和 `arguments` 传给 MCP server（`src/node-host/mcp.ts:581`），对不上 |

所以「事后按结果代发」在 /vcc 走不通，节点那边也拿不到 toolCallId 去关联。最简单、四种 runtime 都成立的做法，是让模型把 ref 交给一个普通插件工具，也就是 `v_card`。

## 3. 三条候选路线

| | a) Gateway 内插件宿主 + 放宽工具名 | b) 节点工具 + 通用卡片工具（**推荐**） | c) 移植上游 9.5 `server-plugin-reload` |
|---|---|---|---|
| 做法 | 一个固定插件在 Gateway 进程里 `import()` 子插件，每回合由工厂返回当前子工具；dist 补丁放宽「工具名必须在 manifest」 | 工具全在节点的工具宿主里；Gateway 只装一次通用 `v_card`（和已有守卫） | 把 9.5 的整代替换、排空在途调用、失败恢复旧代搬到 9.1 |
| 首装重启 | 1 次（dist 补丁 + 宿主插件） | 1 次（`v-render`） | 1 次（dist），但移植本身数周 |
| 之后加 / 改 / 删 | 不重启：宿主换模块，下一回合工具表变化 | 不重启：`vtool add/remove`，节点 0.05–0.2 s 重新发布（#760 数据；本次实测见第 6 节），下一回合生效 | 不重启：`plugins.reload` |
| 能热换的范围 | 工具；钩子和方法只能预注册固定名字再转发 | 工具、卡片、图片、按钮回调；钩子、方法、渠道不行 | 工具、钩子、方法、服务、渠道都行 |
| 在途回合 | 已在跑的调用用旧模块完成；新工具下一回合 | 同左（宿主保证在跑的调用在旧实例上完成）；回合开始时工具表就定了 | 排空在途调用最多 60 s，超时失败并恢复旧代 |
| 失败回滚 | 宿主自己做（同热换外壳） | `vtool stage` 在子进程里检查，不合格拒绝；加载失败或新版本连续 3 次内部错误，自动退回 last-good | 上游自动恢复旧代 |
| 内存 / 磁盘 | 每个版本一份新 ESM 实例，**在 Gateway 进程里**累积，不卸载 | 同样不卸载，但**在节点进程里**；节点可随时重启，不影响 Gateway。每版本一个目录（KB 级），spool 每张卡几十 KB，1 天清理 | 9.5/9.8 演练里源码捕获写满磁盘、子会话首次完成冻结 30–43 s（记忆 openclaw95-plugin-source-capture-fills-disk、openclaw98-gate-findings） |
| worker 子进程 | worker 自己再加载一份宿主（两份配置），两边各自跟随 | 节点工具快照随派活下发（#760 的 worker 补丁，已上 V）；`v_card` 两份配置都要装 | 9.5 设计里没有我们的 worker 池，要另外适配 |
| 隔离 | 子插件代码跑在 Gateway 主线程：一个慢模块就是一次全体冻结（V 的冻结史大多是主线程同步工作） | 模块跑在节点进程，挂了、慢了只影响它自己的工具调用 | 同 a |
| 改 OpenClaw 核心 | 要：`registry-registrars-tools-hooks`、`tools.ts` 两处过滤、描述缓存键；源码进 versa/main + source-map | 不要：只用 9.1 现有机制（节点 MCP、普通插件工具、热换外壳） | 要：`server-plugin-reload.ts` 721 行 + lifecycle / cleanup / recovery / channels / services / quarantine，加上 `plugins/lifecycle`、`plugin-cache`、`registry-lifecycle`、`gateway-work-admission`，9.1 一个都没有 |
| 升级到 9.5+ | 补丁每次升级重做；升级后应换成上游机制 | 原样可用（节点 MCP 和插件工具是稳定接口）；升级后钩子、渠道类需求再交给上游热重载 | 升级后作废 |

**为什么选 b**：它覆盖了实际需求的绝大部分（新功能基本都是「工具 + 结果展示」），不改核心，模块崩了不会拖垮 Gateway，而且升级到 9.5+ 也不用拆。a 的收益只是「钩子能预注册转发」，代价是把任意新代码放进 Gateway 主线程，还要维护核心补丁。c 是正确的长期答案，但它属于升级本身，不该回移。

## 4. 推荐方案

### 4.1 组件

```
 模型 ──调用── v_map_card(kind, ids)          （节点工具，经 node.invoke）
                 │ 工具宿主（节点上的 MCP server "v"）
                 │   modules/map/releases/<rev>/module.mjs
                 │   写 spool/<ref>.json（卡片 + 文字版）；图稍后写 spool/<ref>.map.png
                 └─ 返回「卡片已准备好：调用 v_card，ref=…」
 模型 ──调用── v_card(ref)                     （Gateway 插件工具，热换外壳）
                 │ 读 spool，按本回合的渠道和目标发飞书卡片；图到了就上传，晚到的补进同一张卡片
                 └─ 返回「卡片已发出」；不是飞书就返回文字版，由模型发出
 用户点「选这家」── 飞书 quick 回调（OpenClaw 自带）── 以点的人的身份在同一会话发「我选 N. …」
```

1. **工具宿主 `apps/v-tool-host`**（节点 MCP server，V 上叫 `v`）
   - `server.mjs`：stdio MCP，声明 `tools.listChanged: true`。工具表是所有已启用模块的工具之和。
   - 目录 `<root>/modules/<name>/releases/<rev>/`、`current`、`last-good`；`<root>/generation` 每次变更后递增；`history.log` 只记模块、事件、版本，不记调用内容。宿主每 0.5 s 看一次 `generation`，每次请求前也看一次。
   - 模块约定见 `lib/host.mjs` 文件头：`createModule({stateDir, env, render, log})` 返回 `{tools, call, selfTest?, dispose?}`。工具名 `[a-z][a-z0-9_]{0,39}`，参数必须是封闭的 object schema（`additionalProperties: false`，Codex strict 模式要这样）。
   - `vtool.mjs`：`add`（= stage + switch）、`stage`、`switch`、`remove`、`rollback`、`status`。stage 在子进程里用临时目录导入模块、校验工具、跑 selfTest，不合格的版本标记 `.refused`，`switch` 拒绝它。
   - 模块拿到的环境变量只有 `V_TOOL_ENV_<X>`（key 文件路径、转发地址这类），不继承节点的其他环境。
2. **通用卡片工具 `apps/v-render`**（Gateway 插件，热换外壳 `platform/plugin-hotswap`）
   - 只注册一个工具 `v_card({ref})`，注册面固定。实现 `impl/render-tool.mjs` 在 `releases/<rev>/`，改它是热发布。
   - 会话目标优先取工具上下文的 `deliveryContext.to`，没有就从 `sessionKey`（`…:feishu:group:oc_…` / `…:feishu:direct:ou_…`）解析；飞书凭据取本会话账号的 `channels.feishu`。
   - 规则：ref 单次有效（跨进程用 `<ref>.sent` 独占创建）、15 分钟过期；产出这张卡的节点工具如果不在守卫策略的 `public` 里，只发给本人；不是飞书的渠道返回文字版。
   - 按钮回调：卡片里每个 OpenClaw 原生回调值（`{oc:"ocf1", k:"quick", q:"我选 N. …"}`）发出前都会被 `v_card` 盖上本会话的类型 `c.t`（p2p / group），群里再加 `c.h`（群 id）。这样点击一定回到发卡的那个会话，不用再去问飞书这是什么聊天；卡片被转发到别处时点了无效（`wrong_conversation`）。模块不用管这件事。
   - 图片：卡片里用 `@v-image:<name>` 占位；最多等 `imageWaitMs`（默认 2.5 s），没到就先发不带图的，到了再 PATCH 同一张卡片（最多等 45 s）。节点报失败（`<ref>.<name>.fail`）就不等。
3. **守卫 `v-node-tool-guard`**（#760，已上 V）：节点工具默认只给本人，策略文件热读。`v_card` 读同一份策略文件。

### 4.2 一个新功能怎么上线

1. 写模块目录（`module.mjs` + 自己的文件）。要卡片就 `render({tool, text, feishu, images})`，工具结果里告诉模型「调用 v_card，ref=…」。参考 `apps/v-tool-host/examples/card-demo`。
2. `node vtool.mjs add <name> <dir>`：检查、切换、递增 generation。宿主发 `list_changed`，节点重新发布，下一回合就有 `v_<tool>`。
3. 需要给别人用：改守卫策略文件的 `public`（热读）。
4. 改：再 `add` 一次（新 rev）。坏了：`rollback`，或者等它自己退回 last-good。下线：`remove`。

V 可以自己做这几步（同 `v-map-maintainer` skill 的做法：只在 Tianyi 私聊验证，当天回 git 提 PR）。

### 4.3 在途回合

- 回合开始时工具表就定了：回合中途新增的工具，本回合看不到，下一回合才有（#760 T4 已测）。
- 已经在跑的调用，在开始时那个模块实例上跑完；被替换的实例等最后一个调用结束才 `dispose`。
- 删掉的工具，如果在途回合还去调：节点只放行当前发布的工具，返回 `MCP_TOOL_UNAVAILABLE`；宿主自己也只认当前工具表。
- 不再需要重启节点，所以 #760 里「重启节点让在途调用失败」（T5）这一条不再发生。只有改宿主 `server.mjs` 本身才要重启节点。

### 4.4 /vcc 的两点

- 真 Claude Code 在进程启动时列一次工具，之后只在收到 `list_changed` 时刷新，而 9.1 回环从不发这个通知。OpenClaw 按工具名的哈希决定是否换 live 进程：**增删工具会换进程，能看到新工具；只改参数（名字不变）时进程被复用，可能还用旧参数表**（#760 的推断，未实测）。约定：改参数时换工具名（如加 `_v2`），或者只加可选参数。
- `v_card` 是普通插件工具，走回环的插件工具构造；会话目标来自回环请求上下文（详见第 6 节 /vcc 部分）。

### 4.5 和 worker 子进程

- 节点工具：worker 在下一次派活时拿到节点工具快照（#760 的 worker 补丁，已上 V），不用 roll worker。
- `v_card`：worker 回合的工具在 worker 子进程里执行，所以 `v-render` 要同时写进 `openclaw.json` 和 `worker-openclaw.json`（和守卫一样）。热换外壳在每个进程里各自跟随 `current`，换代码不用 roll worker。
- spool 在本机文件系统上，Gateway、worker 子进程、节点进程都能读写（同一个 openclaw 用户，目录 0700）。

### 4.6 限制

- **spool 只在同一台机器上有效。** V 本机的工具节点可以；Mac 上的节点（iPhone 镜像、真实鼠标那种）只能返回文字和结构化数据，不能出卡片。要支持，可以以后加「内联小卡片」（卡片 JSON 放进工具结果，由 `v_card` 接收），代价是模型会看到这段 JSON。
- 卡片多一次工具调用（模型先调工具，再调 `v_card`）。实测耗时见第 6 节。
- 工具宿主是一个进程：一个模块死循环会拖住同一宿主里的其他模块（但不影响 Gateway）。需要强隔离的模块可以单独挂一个 MCP server（要重启一次节点）。
- 新钩子、新 Gateway 方法、新渠道：不在这条路线内。确有需要时，在 `v-render` 的固定注册面里预留通用入口（例如把 `message_received` 转给订阅的节点模块），每加一种仍要一次重启，建议攒着和其他重启一起做。

## 5. 地图卡片怎么迁

- 模块：`apps/v-tool-host/modules/map/module.mjs`，用 `pack.mjs` 组装：`module.mjs` + `surface.json` + `apps/v-map/impl/{impl,amap,relay,cards}.mjs`。查询、卡片和文字与 #766 完全同一份代码，只换了「谁来发」。
  - `v_map`：同 #766 的节点形态（结构化数据、`at`/`details` 只许 tools.invoke 直调，规则在守卫）。
  - `v_map_card`：`kind=place|pick`，读模块状态目录里的 `places.json`，生成同样的飞书卡片，静态图经上海转发取、写进 spool；返回 ref。
- 策略文件把 `v_map_card` 也加进 `public`（和 `v_map` 一样谁都能用）。
- V 上现在的 `v-map-node.service` 跑的是 #766 的 `mcp/server.mjs`（server `v`）。迁移：节点配置里 server `v` 换成工具宿主（`V_TOOL_ROOT`、`V_RENDER_SPOOL`、`V_TOOL_ENV_MAP_*`），`vtool add map <pack 目录>`，**重启一次节点**，Gateway 不动。之后地图的更新走 `vtool`，不再用 `release.mjs`。
- `v-map-cards` 已在 V 上（12-08）。迁移后它不再被用到，可以在之后某次排队的重启里顺手摘掉（摘插件要改 `plugins.*`，同样要重启，不单独为它做）；在那之前两套并存无害，守卫策略里只把 `v_map_card` 放进 `public`，模型按工具说明选 `v_map_card` + `v_card`。

## 6. VLab candidate 证据

2026-12-08 02:12–02:36 CST，`vlab.mjs candidate`，基线 `release-20261207-node-mcp-recovery`（9.1 + 已上 V 的 #760 守卫与 worker 补丁），飞书 Open API 用本机 mock，卡片点击走真实的签名加密 webhook。摘要（已脱敏）在 `docs/evidence/plugin-zero-restart-20261208/`。

每个 runtime 一次运行，Gateway 和节点各只启动一次，**每个阶段后都断言两者 pid 不变且进程存活**：

| 阶段 | 做了什么 | worker（deepseek-flash） | /vds（codex + DeepSeek） | /vcodex（codex + gpt-6.2-sol） | /vcc（claude-cli，假 claude） |
|---|---|---|---|---|---|
| ADD | `vtool add zr`（新工具名 `zr_ping`）→ 一回合调用 `v_zr_ping` | 发布 456 ms，回复带 v1 暗号 | 419 ms，通过 | 407 ms，通过 | 458 ms；假 claude 新进程列出 `v_zr_ping`，调用拿到 v1 暗号 |
| UPD | v2：`zr_ping` 加必填 `word`，新增 `zr_new` | 607 ms；`word=apple` 到了 v2 | 338 ms，通过 | 583 ms，通过 | 568 ms；工具表里 `v_zr_ping` required=`["word"]`、有 `v_zr_new`，两个调用都到 v2 |
| BAD | ① 语法错的版本 `stage` 被拒、`switch` 也拒；② 手工强切过去 → 加载失败，自动退回 v2；③ 一直抛错的版本：3 次内部错误后自动退回 v2，第 4 次就是 v2 的回答 | 全部成立 | 全部成立 | 全部成立 | 全部成立 |
| CARD | `vtool add card-demo` → 回合里 `v_demo_card` + `v_card` → 私聊出卡（图 + 3 个按钮）→ 模拟点击「我选 2. 饭」 | 卡片、图、按钮都对；点击以本人身份回到同一会话，回复 `PICKED 饭` | 同左 | 同左 | 回环上 `v_card` 发出（`via=deliveryContext chat=p2p`，116 ms），图 + 3 按钮；点击回到同一会话，由同一个 live 进程接住 |
| RNDR | `v-render` 自己换新版本（文案带 `[r2]`）→ 下一次 `v_card` | 回答来自新版本 | 同左 | 同左 | 同左 |
| DEL | `vtool remove zr` → 回合里让它调 `v_zr_ping` | 412 ms 下架；模型说没有这个工具，模块 0 次调用 | 57 ms；模型（code mode）硬调，得到 `Unknown OpenClaw tool`，模块 0 次 | 314 ms；没有这个工具，模块 0 次 | 198 ms；工具表里只剩 `v_card`、`v_demo_card`，硬调得到 `Tool not available`，模块 0 次 |
| MAP | `vtool add map` → `v_map` 找咖啡 → `v_map_card` 选店卡 → `v_card` → 点第 2 行 → `v_map_card` 地点卡 → `v_card` | 453 ms 上架；选店卡 3 行 + 地图，点击后地点卡带地图和高德导航按钮 | 459 ms，同左 | 419 ms，同左 | 不跑（要模型读查询结果） |

回合耗时（从发消息到回复写入）：带卡片的 T3，worker 2.7 s、/vds 4.5 s、/vcodex 10.6 s（/vcc 是假模型，1.1 s 只代表管道开销）；`v_card` 本身 29–116 ms（含上传图片）。地图一回合三次工具调用 14–15 s，和 #766 节点形态的单次查询相比，多出来的主要是模型多走两步。

运行中发现并已修的问题：

1. **卡片点击回到了错误的会话。** 第一轮三个 runtime 都在 CARD 失败：点击被当成群消息。原因是 OpenClaw 收到回调时，如果按钮值里没写会话类型，就去调 `im.chat.get` 问这是什么聊天，而候选里的 mock 对所有聊天都答 group（真飞书对私聊会答 p2p，所以 V 上未必出错）。修法放在 `v_card`：发卡前给每个原生回调值盖上 `c.t`（和群 id `c.h`），点击不再依赖那次查询，也不怕卡片被转发。第二轮全部通过。
2. **/vcc 一直没真正跑过。** 上一轮（#760）的 /vcc 场景里假 claude 从未被调起：Gateway 启动时 `ensureOpenClawCliOnPath()`（`src/infra/path-env.ts:262-280`）把 node 目录、`/usr/bin`、`/bin` 插到 PATH 最前，盖过了测试放的假 `claude`。Gateway 环境加 `OPENCLAW_PATH_BOOTSTRAPPED=1` 后，本次第一次在 /vcc 上真实调起。
3. **假 claude 认错了回合。** claude-cli 每回合新起进程，会把之前的对话放进提示里；假 claude 原来取第一个测试标记，于是用上一回合的标记回复、还重放了上一回合的调用。改为只看最后一个标记、已答过的不再执行。

/vcc（claude-cli 回环）上的两点实测：

- 插件工具在回环上构造时，工厂上下文里有 `messageChannel`、`deliveryContext.to`（本回合的会话目标，`user:ou_…` / `chat:oc_…`）、`accountId`、`senderIsOwner`、`config`、`sessionKey`；**没有** `requesterSenderId`，`threadId` 为空。所以 `v_card` 在 /vcc 上用 `deliveryContext.to` 就能发到正确的会话，日志里是 `via=deliveryContext`。
- 新工具和新参数在下一回合的工具表里就有（假 claude 每回合列一次工具，`v_zr_ping` 的 required 变成 `["word"]`）。真 Claude Code 的缓存行为见 4.4，候选测不到，要在 V 上用真 /vcc 验一次。

候选测不到的：真实飞书客户端里卡片的样子和点击（mock 只验证结构和回调路由）；V 的大会话和真实负载；真 Claude Code 的工具缓存。

## 7. 上线步骤（需要 Tianyi 批准，本 PR 不做）

1. 合入 dev，共享 VLab 验收。
2. 写 `scripts/configure-v-render.mjs`（照 `configure-v-node-tool-guard.mjs` 的约定：plan/apply/revert、两份配置、停服时才写、undo 文件）。
3. V 上**一次重启**：`promote-to-v` 放好 `~/.openclaw/extensions/v-render`（root 属主，见 #767），`v-self-restart --while-stopped "… configure-v-render.mjs apply"`。可以搭下一次排队的重启。
4. 起来以后不再重启 Gateway：
   - 建 spool 目录（openclaw，0700），`v-map-node.service` 的 server `v` 换成工具宿主，`vtool add map`，重启节点；
   - 守卫策略文件 `public` 加 `v_map_card`；
   - Tianyi 私聊：「附近咖啡发卡片让我选」→ 点一行 → 地图卡；四个 harness 各一次（/vcc 在 V 上实测）。
5. 回滚：`vtool remove map` / `rollback`（秒级）；`v-render` 用 `configure-v-render.mjs revert`（停服时）。

## 8. 文件

| 路径 | 内容 |
|---|---|
| `apps/v-tool-host/server.mjs` | 工具宿主 MCP server |
| `apps/v-tool-host/lib/host.mjs` | 模块加载、工具表、自动回退 |
| `apps/v-tool-host/lib/spool.mjs` | render spool（与 `apps/v-render/impl/spool.mjs` 逐字节相同，测试比对） |
| `apps/v-tool-host/vtool.mjs` | 管理命令 |
| `apps/v-tool-host/examples/{hello,card-demo}` | 示例模块 |
| `apps/v-tool-host/modules/map/` | 地图模块（`pack.mjs` 组装） |
| `apps/v-render/` | `v_card` 插件：热换外壳、`impl/`、`build.mjs` |
| `lab/candidate/plugin-zero-restart.mjs` + `-{worker,vds,vcodex,vcc}.plan.json` | VLab candidate（vcc 用 `lab/candidate/fake-claude.mjs`） |
| `docs/evidence/plugin-zero-restart-20261208/` | candidate 摘要 |

单测：`node --test apps/v-tool-host/tests/*.test.mjs apps/v-render/tests/*.test.mjs`。
