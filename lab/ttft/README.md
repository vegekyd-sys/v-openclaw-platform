# OpenClaw 首字候选的复现与边界

这套实验以网关收到消息到首个非空答案文本为主指标。它同时校验模型输出、会话记录和隔离的飞书卡片。模型假响应仅用于测试协议。测试不会向真实用户发消息。

## 两个运行时文件

对应 `openclaw-versa` 源码提交 `b4906506d76f22ed08685d848cf213b0eeba3108`。两个仓库均为候选，尚未进入发布流程。这里从 V 已有发布文件生成增量，保留线上特有的窗口读取、失效回退和写入流程。不要用上游整包替换线上产物。

- `session-manager-CNTG_BAJ.js` 在已有只读快照中沿活动位置从新到旧迭代元数据，命中原有字节或条数限制时停止。查询仍服从当前轮次的可见范围。压缩和重置边界从事件类型一侧定位。完整上下文按每批最多 256 条、相同的检查点投影方式分组读取。原生证据保留惰性读取。
- `agent-runner-memory-7VF-zwNt.js` 在确实需要历史用量或即将执行记忆写入时检查最近一轮的不可信输入。未触发写入时避免无效的尾部读取。读取失败时维持保守权限。阈值、时机、信任边界和持久化格式不变。
- 代码不改模型、推理强度、历史预算、系统提示、工具、SQLite 表和索引。构建脚本校验输入字节和锚点。运行计划再次验证输出。共享基线文件发生漂移时停止并重新核对。

| 文件 | 基线 SHA-256 | 候选 SHA-256 |
|---|---|---|
| session-manager | `84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf` | `5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354` |
| agent-runner-memory | `b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10` | `3a431b4ed384ddf70a60d1a464760619a57e9a2c12926b32a05e27396f6140cb` |

## 本地检查和隔离运行

在任务工作树根目录用 Node 22.23 或兼容版本执行。先读 `lab/README.md` 和 `lab/candidate/README.md`。使用已授权的 VLab 账户和 SSH 配置。除明确标出的快照和本地协议测试外，下列计划会产生真实模型调用。

```sh
mkdir -p tmp/ttft
node lab/ttft/build.mjs >tmp/ttft/patch.json
node --test lab/ttft/ttft.test.mjs
node lab/ttft/plan.mjs native-median candidate BAAB >tmp/ttft/native.plan.json
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" \
  --owner "$THREAD_ID" --plan tmp/ttft/native.plan.json >tmp/ttft/native.json
node lab/ttft/stats.mjs tmp/ttft/native.json
```

`THREAD_ID` 是本次任务的所有者。通用命令为 `node lab/ttft/plan.mjs <名称> [baseline|candidate] [ABBA|BAAB]`。完整列表见 `plan.mjs` 的 `presets`。交叉实验只选 candidate，A、B 两份实现在同一进程中交错。独立实验分别选 baseline 和 candidate。用相同发布号和配置，按 A、B、B、A 或反序运行，保留失败和异常值。每轮确认 `ok`、`sharedUnchanged`、源码提交和 dirty 标记。任何共享状态变化都须单独核对。没有合并授权时止于私有候选。

| 计划 | 能检验什么 |
|---|---|
| `direct-long`、`direct-cold`、`direct-burst` | 独立启动原版或候选。不加模型代理、不插入 A/B 切换代码。隔离飞书，真实模型直连。 |
| `quality`、`quality-worker`、`neon-quality` | 分别跑原版和候选。前两项检查八轮指令、随机值、真实工具、外部数据干扰和连续记忆。最后一项检查 CLI 三轮记忆。 |
| `warm`、`long`、`burst` | 在同一 Gateway 交叉运行两组函数。三路测试同时接收一条私聊和两条群消息，逐条校验归属和卡片内容。 |
| `native-median`、`native-high` | 在热身时通过 Codex 的 thread/inject_items 放入合成档案。逐轮检查发往上游的载荷完整，另做两轮随机跨段检索。普通长会话计划只放大本地历史。 |
| `cold-long`、`cold-high`、`cold-median`、`cold-native`、`cold-worker` | 每轮使用 posix_fadvise 仅释放本次合成数据库主文件的页，并记录 mincore 驻留页和 WAL 大小。数据库内部页缓存与 WAL 仍可能命中。不得在快照或共享状态目录运行。 |
| `warm-worker`、`long-worker`、`worker-pro`、`long-pro`、`neon`、`neon-long` | 其他运行路径的真实请求。Pro 仅在私有配置指定 Worker，核对上游型号与 high 推理档。 |
| `snapshot` | 通过 candidate runner 备份 VLab 数据库。仅本地深比对，不启动网关、不调用模型，不输出对话、路径或标识。 |
| `same-read`、`cold`、`full`、`compaction`、`reset`、`waits` | 同一可见边界、上下文和检查点对照，或诊断等待。内部计时不能当作完整首字。 |
| `gpt-protocol`、`claude-protocol` | 本地协议桩。不能作为厂商端性能或质量证据。 |
| `prompt`、`prompt-worker`、`prefix`、`prefix-worker`、`length`、`scale`、`catalog`、`encoding` | 用合成请求估计接口开销。删减指令或工具只发生在独立对照中，不构成可部署选项。 |

## 读数

- `acceptedToFirstTextMs` 从 receivedAtMs 到 firstAnswerTokenAtMs。工具参数、思考、输入中和状态消息均不算。另报入站到上游、上游到首段正文、入站到卡片首推、注入到本地卡片出现正确完整答案。模拟卡片不含真实飞书网络和客户端渲染。
- 交叉测试用本地透明代理观察 SSE。独立直连测试不测上游分段。首次启动、算术与记忆分开，P50 取中位数，P95 取向上取整的秩。小样本的 P95 往往就是最大值。控制实验的严格匹配失败单独打印。不要因收据成功而忽略这些失败。
- 路由回放可用 `node lab/ttft/preflight.mjs < 本地脱敏路由.json`。输入只含 `{"models":[["provider/model",null,"codex","high"]]}` 这一结构的路由元信息。它替换数据库和执行依赖，比较真实记忆决策与回调，不会调用列举的模型。
- 只保留脱敏数值证据。不要提交环境变量、认证材料、真实对话、配置副本或原始日志。私有运行结束后，由 runner 清理私有进程和数据。共享验证或生产发布另走项目流程。
