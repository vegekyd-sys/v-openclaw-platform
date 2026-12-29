# v-iphone：本人的 iPhone 是 V 的工具

Tianyi 12-07 定了方向：手机是 V 的工具，文字 V 直接用，Voice 服务作为调用方来用，和地图（`apps/v-map` 的节点形态）是同一个路子。另一个要求是：装好以后，更新它不需要重启 V 的 Gateway。

## 手机操控

个人版 V Voice 已内置执行器。它只操作所在的 iPhone。当前中继只接受一台已绑定的手机，安装 App 或登录工具订阅不会新增绑定。操作者和已签名接收端分别校验。不要向其他用户分发个人入口、配对信息或签名材料。

个人节点的 `handoff` 配置只发布「手机操控」一个工具。MCP 名为 `control`，Gateway 名为 `iphone_control`，参数只有 `task`。独立节点保留旧缓存请求的处理能力。两种名称都要经过相同的发起人、会话和参数检查。手机端签名协议不变。

升级时先部署同时识别两个名称的守卫、飞书插件与 Voice，再切换工具节点。Voice 从已配对的在线节点查询唯一描述，用同一个工具名完成提交、查询与取消。找不到工具、出现多个描述、权限被拒或回执不确定时都不重复提交。回滚时先恢复工具节点和操作说明，保留设备连接及其密钥。

### 完整开发配置

下表的四个工具仅在 `full` 配置中同时发布。

| 工具 | 参数 | 做什么 |
| --- | --- | --- |
| `iphone_look` | `{full?}` | 读当前屏幕：前台 App，加上带编号的元素 |
| `iphone_do` | `{actions, intent, finish?}` | 在 iPhone 上执行动作，返回执行后的屏幕；`intent` 必填。`{actions:[], finish:true}` 用来收尾，手机会回到任务开始时的 App |
| `iphone_skills` | `{action, name?, description?, rename?, expect?, read?, steps?}` | 手机技能库：`save` 把本任务开始以来的 do 动作存成技能，`list`/`show`/`edit`/`forget` 管理已存的。export/import、remember/write_page 不开放 |
| `iphone_control` | `{task}` 或 `{check:true}` | 把整件事交给已绑定手机执行；回 `working:` 时，稍后用 `{check:true}` 取结果 |

用法写在工具描述里：
- 遇到新的或难的手机任务，V 先用 look/do 一步步做通。
- 做成后**先** `iphone_skills save`，**再** `iphone_do {actions:[], finish:true}`。finish 本身不存技能，而 finish 或空闲超时都会结束这个任务，之后再存就拿不到步骤了。
- 以后同类的事，用 `iphone_control` 或 `{"run":"技能名"}` 一步重放。
- 发消息、付款、删除之前，手机会请本人确认。

## 三部分

```
飞书 → Gateway / Worker（守卫：只给本人）           Voice 服务（通话里，tools.invoke + holder:"voice"）
     → 节点上的 MCP server「iphone」(mcp/server.mjs)  ←┘
     → POST http://127.0.0.1:<端口>/internal/iphone-request（Bearer 令牌）
     → v-iphone 服务 (service/server.mjs)：Poki worker（队列、互斥）→ relay
     → 手机上的 Poki（手机主动拨入 /v1/<label>/connect，Ed25519 签名的 hello）
```

1. **v-iphone 服务**（`service/`）：
   - 一个独立进程，依赖只有 `ws`。
   - 手机拨入的 relay、唯一的 Poki 会话和它前面的队列都在这里。所以文字 V 和语音 V 是轮流用手机，不会交错。
   - 控制入口只收本机请求：对端和 Host 都必须是回环地址，带代理头或 Origin 的请求直接拒绝，令牌文件必须是 600，比较用 timingSafeEqual。
   - 只操作 `V_IPHONE_OWNER` 那一台手机。
   - 日志只记状态和耗时，不记任务、动作、屏幕或回答。
   - 代码来自 v-voice `lib/iphone`（`iphone-backend-entry` @ e62fa850），搬过来以后改了两处：
     - 新增 `holder:"voice"`；
     - 新增 `iphone.task` / `iphone.taskStatus` / `iphone.taskCancel`：通话里交出去的任务立即返回 taskId，之后由 Voice 轮询或取消（见下文「Voice 的接口」）。
2. **节点 MCP server**（`mcp/server.mjs`，工具定义在 `core/`）：
   - 挂在 V 本机工具节点的 `nodeHost.mcp.servers.iphone` 下，Gateway 里的工具名是 `iphone_*`。
   - 它很薄，每次调用都转给服务。
3. **守卫**（`apps/v-node-tool-guard`，#760）：
   - 节点工具默认只给本人。陌生人、Public 语音访客都会被拒，手机收不到请求。
   - `holder`、`details` 写进策略文件的 `directOnlyArgs`，只有 Gateway 直调（`tools.invoke`）能传，模型传就拒。

## 互斥

- **文字 V 在用手机时**（最后一次调用后 2 分钟内，或直到带 finish 的 do），通话里交给 Poki 的任务回 `busy`。
- 文字 V 交给 Poki 的任务还在 working 时，手机最长占 5 分钟。
- **通话里的任务进行中**，文字 V 的调用回 `status: busy`。
- 为什么要互斥：两边用的是同一台手机、同一个 Poki 会话，交错操作会互相干扰，存出来的技能也会混进对方的步骤。

## 更新不重启 Gateway

| 改什么 | 怎么生效 | 实测（VLab） |
| --- | --- | --- |
| `core/*.js`：工具描述、参数、操作映射 | 原地换文件。MCP server 每秒检查一次，重新加载后发 `notifications/tools/list_changed`，节点自动刷新 | 0.9 s 后 Gateway 看到新描述 |
| `mcp/server.mjs` | 只重启节点 | 3.9 s 后工具回来 |
| `service/`：relay、Poki 逻辑 | 只重启 v-iphone 服务，手机自己重连 | 0.6 s 后手机重连上 |

三种更新后 Gateway 的 pid 都没变。只有第一次装守卫和节点时需要重启一次 Gateway，做法见 #760（`docs/node-mcp-zero-restart-20261207.md`「一次性安装」）；守卫和 worker 的节点工具补丁已在 12-07 的 release（`release-20261207-node-mcp-tonight`）里（共享 VLab 12-07 19:36 已装，V 待这个 release 上线）；之后 v-iphone 本身上线和更新都不需要重启 Gateway。

## 上线（需要 Tianyi 同意）

1. 合入 dev 后，从 dev 的提交打包，装到 V 的 `/opt/v-iphone/`（`core/`、`mcp/`、`service/`），然后在 `service/` 里跑 `npm ci --omit=dev`。
2. 私有文件放在 openclaw 用户下，权限都是 600：
   - connector 文件：`{"phones":[{"owner":"tianyi","label":…,"secretHash":…}]}`，只存哈希，不存 secret 原文；
   - 令牌：至少 32 字符。
3. systemd 单元 `v-iphone.service`：以 openclaw 用户运行 `node /opt/v-iphone/service/server.mjs`，环境变量是 `V_IPHONE_PORT`、`V_IPHONE_CONNECTOR_FILE`、`V_IPHONE_TOKEN_FILE`，`Restart=always`。
4. 节点配置加上 server `iphone`：

   ```json
   {"command": "<node>", "args": ["/opt/v-iphone/mcp/server.mjs"],
    "env": {"V_IPHONE_ENDPOINT": "http://127.0.0.1:<端口>/internal/iphone-request", "V_IPHONE_TOKEN_FILE": "<令牌文件>"},
    "requestTimeoutMs": 330000}
   ```

   改完重启节点，不碰 Gateway。
5. 在守卫的策略文件里加 `"directOnlyArgs": {"iphone_*": ["holder", "details"]}`。这个文件按 mtime 现读，不用重启。
6. 手机的公网入口（Tianyi 12-07 已批）：
   - VLab 阶段沿用现在的 cloudflare 地址。
   - 正式上线时换成 tianyi.live，并把 ingress 指到 v-iphone 服务的端口，不再指向 Voice。
   - 做法：先备份 ingress，再改 ingress、重启 cloudflared，放在没有通话的时段。
7. Voice 改成调用方：
   - 用 `tools.invoke` 调 `iphone_control {task, holder:"voice", details:true}`，结果在 `output.details.structuredContent`。
   - 关掉 Voice 自己的 relay（不再设 `VOICE_IPHONE_CONNECTOR_FILE`）。

## Voice 的接口

Voice 不推进度，自己来拉（和 iPhone 会话 12-07 商定）。这样「等你在手机上确认」这个信号不会丢：12-06 那次微信任务失败，就是因为通话里没人知道 Poki 在等确认。

调用全部走 `tools.invoke`，用这通电话自己的 `agentId` / `sessionKey`，`name: "iphone_control"`，参数里带 `holder: "voice"` 和 `details: true`。结果在 `output.details.structuredContent`。

| 做什么 | args | 立即返回 |
| --- | --- | --- |
| 交出一件事 | `{task, holder:"voice", details:true}` | `{status:"working", taskId, state:"working", approvalWaiting:false, approvalId:null, steps:0, ms, text:""}`；也可能直接回 `status` 为 `busy` / `offline`，这时没有 taskId |
| 查进度 | `{check:true, taskId, holder:"voice", details:true}` | `{status:"ok", taskId, state, approvalWaiting, approvalId, steps, ms, text}` |
| 放弃 | `{cancel:true, taskId, holder:"voice", details:true}` | 同上；之后再查，`state` 会变成 `cancelled` |

查进度只读服务进程里已有的状态：不调手机，不占锁，所以可以每 1–5 s 查一次。服务自己每 5 s 读一次 Poki 的 `status`。

`state` 的取值：
- `working`：还在做。此时 `approvalWaiting:true` 表示有一步在等本人在手机上确认；`approvalId` 变了说明换了一次确认；`steps` 是已做的步数。
- `done`：做完了，`text` 是结果。
- `not_done`：没做完，`text` 是原因。
- `failed`：Poki 没给结果。
- `still_working`：5 分钟内没做完，后面可以让文字 V 再问。
- `unavailable`：Poki 的 ask_poki 没开，或者没设模型。`text` 写了怎么打开。
- `busy`：Poki 自己正在做别的事，这件没开始。
- `lost`：结果没拿到，手机上可能已经做了。三种情况会这样：连接换过；中途断线；taskId 不认识（服务重启过，或结果已超过 10 分钟被清掉）。
- `cancelled`：Voice 放弃了。Poki 在手机上做到哪儿不会被撤销。

交出时返回的 `status`：
- `working`：已经开始。
- `busy`：手机被占着。可能是文字 V 正在一步步操作（最后一次调用后 2 分钟内），也可能是上一件通话任务还没完。
- `offline`：手机没连上来。

内容只在 `text` 里，而且只在 `done` / `not_done` / `failed` 这几种结果出来以后才有。进度字段只有 id 和计数，不带确认摘要，也不带步骤内容，因为里面可能有正在输入的文字。

锁按任务算，不按通话算：
- 从交出开始，到 `state` 不再是 `working` 为止，手机都归这件任务。期间文字 V 的调用会回 `busy`。
- 挂断不会自动释放。Voice 可以让任务继续做完（phase1 的设计是任务比通话活得长），也可以发 `cancel`。
- 不管哪种，任务结束锁就放开；最长 5 分钟。

只给本人：
- 守卫把 `tools.invoke` 直调当成操作员调用（Voice 持有 Gateway 的操作员凭据），不按 sessionKey 判断是不是本人。所以本人这一条要由 Voice 自己守住：只在本人的通话里调用。
- Public 访客的会话（`:ou_voicepublic…`、`voice:guest:`）一律拒绝，即使是直调也一样。

Gateway 卡住的时候（以前出现过 50–90 s），交出和查进度都会跟着卡住。Voice 应该把这当成「结果暂时拿不到」，而不是失败。任务本身在 v-iphone 服务里继续跑，不依赖 Gateway。

## 测试

- 单测：
  - `node --test apps/v-iphone/tests/*.test.mjs`：工具定义、客户端、MCP server（含热更新）。
  - `cd apps/v-iphone/service && npm ci && node --test tests/*.test.mjs`：relay、worker、控制入口、互斥。
- 候选：
  - 脚本 `lab/candidate/v-iphone-node.mjs`，plan 是 `lab/candidate/v-iphone-node-{worker,vds,vcodex}.plan.json`。
  - worker 那个 plan 还带探针：Voice 那条路、互斥、Public 访客、三种更新，每一步都核对 Gateway pid 没变。

### 语音通话等待手机进展

当任务快照中有非负整数 `revision` 时，Voice 可以立即带上 `{check:true, taskId, afterRevision:revision, waitMs:2000}`。只有通话服务的直接调用能使用这个接口。版本不同、任务结束或任务已过期时立即返回。若版本相同，最多等 2 秒。进度变化、审批出现或撤回、收到终态都会唤醒等待者。旧客户端和无版本的服务继续用普通查询。

等待只读内存，每个任务最多同时有 8 个等待者，超出会收到 HTTP 429。断开等待不会撤销任务。工具超时或丢失结果时不重新提交。只有用户明确取消时才使用取消接口。

计时从服务收到请求开始。`firstStepMs` 记录首次观察到 Poki 报告正在执行某一步的时刻。手机报告状态存在采样间隔，不能用这个数推断屏幕首次变化的确切时间。验收要另记说话结束、工具调用、手机端动作开始、手机终态与通话收到回执的时刻。

### 飞书群里的个人手机（候选）

群聊中的每条消息都重新核对飞书提供的账号和发送者。只有写入本人私聊限制的同一个人能调用 `iphone_control`。群成员、没有发送者的任务和直接群聊 RPC 均无权调用。群话题与按发送者拆分的会话也遵循此规则。群里只报告任务所需的公开结果，私人内容留在个人会话。

- 平台计划见 `lab/iphone-owner-groups.plan.json`。更新守卫后，在对应实例的节点策略里设置 `iphoneGroupAccount` 为该飞书机器人的账号 ID，保留原有的 `owners`、`sessionLimits["iphone_*"]` 和 `directOnlyArgs`。不要把群 ID 填进个人白名单。移除该字段即可停用群消息入口。
- 同步更新节点的 `core/tools.js` 和 V 工作区的 `tianyi-iphone` 设备选择说明。保留原先的双机区分、离线停止和锁屏保护。
- 群聊电话由 V Voice 单独核实本人和群聊准入。只有手机操作经本人绑定调用，其他工具、通话上下文与原有回执仍属于该群。
