# OpenClaw 首字候选的复现与边界

这套实验以网关收到消息到首个非空答案文本为主指标。它同时校验模型输出、会话记录和隔离的飞书卡片。模型假响应仅用于测试协议。测试不会向真实用户发消息。

## 第一版的两个运行时文件

对应 `openclaw-versa` 源码提交 `b4906506d76f22ed08685d848cf213b0eeba3108`。两个仓库均为候选，尚未进入发布流程。这里从 V 已有发布文件生成增量，保留线上特有的窗口读取、失效回退和写入流程。不要用上游整包替换线上产物。

- `session-manager-CNTG_BAJ.js` 在已有只读快照中沿活动位置从新到旧迭代元数据，命中原有字节或条数限制时停止。查询仍服从当前轮次的可见范围。压缩和重置边界从事件类型一侧定位。完整上下文按每批最多 256 条、相同的检查点投影方式分组读取。原生证据保留惰性读取。
- `agent-runner-memory-7VF-zwNt.js` 在确实需要历史用量或即将执行记忆写入时检查最近一轮的不可信输入。未触发写入时避免无效的尾部读取。读取失败时维持保守权限。阈值、时机、信任边界和持久化格式不变。
- 代码不改模型、推理强度、历史预算、系统提示、工具、SQLite 表和索引。构建脚本校验输入字节和锚点。运行计划再次验证输出。共享基线文件发生漂移时停止并重新核对。

| 文件                | 基线 SHA-256                                                       | 候选 SHA-256                                                       |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| session-manager     | `84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf` | `5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354` |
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

| 计划                                                                                           | 能检验什么                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `direct-long`、`direct-cold`、`direct-burst`                                                   | 独立启动原版或候选。不加模型代理、不插入 A/B 切换代码。隔离飞书，真实模型直连。                                                                            |
| `quality`、`quality-worker`、`neon-quality`                                                    | 分别跑原版和候选。前两项检查八轮指令、随机值、真实工具、外部数据干扰和连续记忆。最后一项检查 CLI 六轮对话。                                                |
| `warm`、`long`、`burst`                                                                        | 在同一 Gateway 交叉运行两组函数。三路测试同时接收一条私聊和两条群消息，逐条校验归属和卡片内容。                                                            |
| `native-median`、`native-high`                                                                 | 在热身时通过 Codex 的 thread/inject_items 放入合成档案。逐轮检查发往上游的载荷完整，另做两轮随机跨段检索。普通长会话计划只放大本地历史。                   |
| `cold-long`、`cold-high`、`cold-median`、`cold-native`、`cold-worker`                          | 每轮使用 posix_fadvise 仅释放本次合成数据库主文件的页，并记录 mincore 驻留页和 WAL 大小。数据库内部页缓存与 WAL 仍可能命中。不得在快照或共享状态目录运行。 |
| `warm-worker`、`long-worker`、`worker-pro`、`long-pro`、`neon`、`neon-long`                    | 其他运行路径的真实请求。Pro 仅在私有配置指定 Worker，核对上游型号与 high 推理档。                                                                          |
| `snapshot`                                                                                     | 通过 candidate runner 备份 VLab 数据库。仅本地深比对，不启动网关、不调用模型，不输出对话、路径或标识。                                                     |
| `same-read`、`cold`、`full`、`compaction`、`reset`、`waits`                                    | 同一可见边界、上下文和检查点对照，或诊断等待。内部计时不能当作完整首字。                                                                                   |
| `gpt-protocol`、`claude-protocol`                                                              | 本地协议桩。不能作为厂商端性能或质量证据。                                                                                                                 |
| `prompt`、`prompt-worker`、`prefix`、`prefix-worker`、`length`、`scale`、`catalog`、`encoding` | 用合成请求估计接口开销。删减指令或工具只发生在独立对照中，不构成可部署选项。                                                                               |

## 第二版的字节阈值检查

源码提交 `33db8bf5c475bb44fb92617d2b911c91c767cfb9` 追加在第一版上。现有生命周期内尚未刷新记忆，或者用量需要更新时，旧版会汇总全部可见记录的 JSONL 长度。第二版保留原查询范围，先算重置后的保留前缀，再从活动分支的最新记录逐个累计 UTF-8 字节和换行。达到原阈值后只返回布尔值。未达到时检查到末尾，仍会有逐行读取成本。精确统计、压缩判断、详细日志和需要精确字节数的回调继续汇总。读取失败时保持保守权限。

V 的延迟写入钩子仅使用当前会话、token 数、阈值和触发种类。构建时校验对应文件的全部字节和这些字段，再允许它用布尔结果。只在私有测试目录生成四个文件，必须作为同一组使用。两个版本都不变更数据结构。回退实验时重新选择 baseline，不改共享目录。

```sh
node lab/ttft/threshold.mjs
node lab/ttft/plan.mjs size-memory candidate BAAB >tmp/ttft/size.plan.json
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" \
  --owner "$THREAD_ID" --plan tmp/ttft/size.plan.json >tmp/ttft/size.json
node lab/ttft/stats.mjs tmp/ttft/size.json
```

`threshold.mjs` 先校验输入，再将文件写入 `tmp/ttft/threshold-build/`。每份 `size-*` 计划也会执行同样的构建。完整校验值由生成器和单测固定。不要在第一版的进程内交叉测试上挂载第二版文件。

| 文件                             | 基线 SHA-256                                                       | 第二版 SHA-256                                                     |
| -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| session-manager-CNTG_BAJ.js      | `84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf` | `5056cf1a4494df75aa1ed62b53f0f2b021a14e5d7e0a2d85721a856997875354` |
| agent-runner-memory-7VF-zwNt.js  | `b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10` | `8c3bb7399cd626f94758d776909e5982c4e2199af5ffe5bbbb537d271f447e12` |
| session-accessor-K0XuW6ln.js     | `1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87` | `2becc6b2a3ca03eeae1003cedbbd4715722f94af3245dba3f0a3cf5018571731` |
| agent-runner.runtime-CAdsMsQt.js | `94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab` | `b418e6bdc6a5f042b07d884b0cfcf22cc097953aa13f92456191f56d65e5702f` |

| 计划                                                                          | 范围                                                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `size-memory`、`size-memory-long`                                             | 私有库分别写入 2.4 万或 8.75 万条合成历史。比较真实记忆检查入口和 SQLite 读取，截住外部动作。标记有效、缺失、用量过期分别交错测试，核对原始精确读数、实际触发决定与钩子的消费字段。前两条为热身。 |
| `size-unmarked`、`size-unmarked-long`                                         | Gateway 真正处理请求，使用独立进程直连 DeepSeek。初始合成历史没有当前压缩周期的记忆标记。每个计时回合都要求恰好一次因字节触发的延迟写入决定。不能据此认定延迟任务已最终落库。                     |
| `size-cold`                                                                   | 独立直连，记忆标记有效，给未触发阈值的正常路径做复验。                                                                                                                                            |
| `size-snapshot`                                                               | 私有 VLab 备份。检查不同可见范围、窗口边界和精确统计，阈值分别取 1、2 MiB、总量减一、总量、总量加一。日志只保留计数，不打印会话信息。                                                             |
| `size-quality`、`size-quality-worker`、`size-neon`、`size-gpt`、`size-claude` | 对应第一版的三条真实回归和两条本地协议测试。                                                                                                                                                      |

`cold-heavy` 是第一版额外的三路压力测试。每个会话在启动后写入 8.75 万条合成历史，共 26.25 万条，逐轮释放该私有数据库的文件页。在隔离资源允许时串行运行，结果不能外推为正常负载。

### 记忆插件和端到端验证范围

通用的隔离通道测试会过滤 Gateway 侧的 memory-core。第一版完整链路测量用于核对历史读取，不能凭它断言每条记忆检查都已经执行。第二版独立的 size-cold、size-unmarked 和 size-context 系列在两侧启用同一份本地 memory-core，保留原写入策略，禁用外部向量检索与后台索引。仅用于隔离的合成工作区，线上配置不变。

- size-context、size-context-long 分别在 2.4 万、8.75 万本地事件基础上，向原生线程加入约 37 万、69 万输入 token 的合成资料。长档用 41,000 行发运记录，为既有延迟策略留出后续轮次的增长空间。保留原字节门槛、上下文窗口和临近压缩保护。每轮核对上游全文、首次正文、聊天历史和卡片。计时后追问两个分散的随机校验码。
- size-context-marked 和 size-context-long-marked 用相同历史，已有当前周期的记忆标记。此时要求 0 次字节触发的延迟决定。未标记组每条测量必须恰好 1 次。不能将已排队等价于完成落盘。
- 独立实例按 ABBA 或 BAAB 顺序比较 baseline 与 candidate，保持同一份基础配置。首轮未通过、延迟断言不符或存在额外模型请求的场次不进入正式速度统计。

### 其他上下文和 Worker 路径

- `size-fresh` 仅有新会话和自然增长的短题。`size-warm`、`size-warm-marked` 保留约 37 万输入、2.4 万条本地事件，正常使用文件缓存。分别验证无标记与有标记。
- `size-worker`、`size-pro` 在私有 Worker 中走真实 Flash 和 Pro，检查实际模型、推理档、响应流和每次的字节触发决定。只使用合成历史和本地飞书。
- `size-recall`、`size-recall-worker`、`size-recall-pro` 用独立会话，首轮热身后放入 2.4 万条合成事件。每轮还原指令遵循、回忆、干扰与真实私有文件读取。仅文件题可发两次模型请求，首个请求必须有工具调用，工具返回与最终答复都须含本次随机校验值。VDS 的每次请求还须完整带上原生线程内约 37 万 token 的合成档案，最后再抽查两个中段值。此组不混入速度样本。

### 同题对照与空闲写入

- `size-pair-one`、`size-pair-two` 各有默认 VDS、`-worker` 和 `-pro` 三种路径。每种路径先把 one 原版和候选各跑一次，再把 two 反过来跑。每对使用相同的八道题、文件内容、校验码以及对应的两项档案查找题。两套样本之间的批次与文件校验值不同。VDS 的原生线程在第一轮载入档案，所有回合仍需检查上游请求中有完整档案。默认的 `size-recall` 系列仍随机生成校验码，各次运行互相独立。
- `fixtureMatch` 给出题目和档案的摘要。`policy` 针对每次真实模型请求分别取系统与开发者文本、工具定义、选定的生成参数的摘要。另一个版本只替换本次隔离实例标识和日期时间。它只用于检查受控字段，不改请求，也不能证明整段动态请求逐字节一致。模型流、会话记录、卡片和工具回执仍逐轮核对，保留任何未匹配的尝试。此组不参加速度统计。
- `size-idle`、`size-idle-worker` 保留真实的 120 秒空闲策略。独立网关在热身后填入 2.4 万条合成历史。用户轮给出一条需长期沿用的随机前缀，并要求本轮不调用工具。检查确实没有提前改动，等真实后台调用完成，确认仅私有目录的日期记忆文件内出现前缀，当前压缩周期的成功标记已持久化，模拟渠道在等待期间没有额外更新。再发第三题，确认同会话没有重复触发。每次都重新建立私有候选，不拷贝真实对话。

- `size-neon-cold` 在两个独立 Gateway 上分别实测 Gemini 4 Neon CLI。两侧同样启用记忆插件，热身后填入 2.4 万条未标记的合成事件，逐轮释放本库主文件页并记录实际触发情况。CLI 内部线程的模型输入规模不能直接从本地事件总数推出。

## 首次加载的单独试验

`import-control`、`import-module` 只用 baseline。独立 Gateway 就绪后都静置 5 秒，实验组在此期间只导入原生 Codex 处理模块。两组都只用合成输入，检查模型代理在第一轮之前没有请求。计时从第一条消息算起。额外的静置窗口和导入成本单列。该诊断不进入任一候选的运行时文件。

## 读数

- `acceptedToFirstTextMs` 从 receivedAtMs 到 firstAnswerTokenAtMs。该线上标记写于第一次带文本的回复回调、清理推理标签之前。代理测试另从 SSE 跳过思考、工具参数和空白，验证首段正文到达。另报入站到上游、上游到首段正文、入站到卡片首推、注入到本地卡片出现正确完整答案。模拟卡片不含真实飞书网络和客户端渲染。
- 交叉测试用本地透明代理观察 SSE。独立直连测试不测上游分段。首次启动、算术与记忆分开，P50 取中位数，P95 取向上取整的秩。小样本的 P95 往往就是最大值。控制实验的严格匹配失败单独打印。不要因收据成功而忽略这些失败。
- 路由回放可用 `node lab/ttft/preflight.mjs < 本地脱敏路由.json`。输入只含 `{"models":[["provider/model",null,"codex","high"]]}` 这一结构的路由元信息。它替换数据库和执行依赖，比较真实记忆决策与回调，不会调用列举的模型。
- 只保留脱敏数值证据。不要提交环境变量、认证材料、真实对话、配置副本或原始日志。私有运行结束后，由 runner 清理私有进程和数据。共享验证或生产发布另走项目流程。
