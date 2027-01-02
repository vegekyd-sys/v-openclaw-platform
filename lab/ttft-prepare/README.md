# 首段正文第三阶段候选

用于定位消息处理、原生模型请求和飞书卡片之间的等待。阅读 `lab/README.md` 和 `lab/candidate/README.md` 后，在任务工作树内操作。只运行经授权的模型试验。每个计划启动一个隔离 Gateway，入站为签名加密的本地 webhook，出站为回环 HTTPS 飞书和 CardKit。模型和工具是真的，不会向真实会话发消息或变更共享实例。

## 复现

- 使用 Node 24.22 构建。把 `SECOND_PLATFORM` 指到第二阶段平台工作树 `2b2604a711392b54646466f750e256907d64aa5b`，按其中 `lab/feishu-ttft/README.md` 先生成第一、二阶段输入。`SOURCE` 指到本阶段 OpenClaw 源码任务工作树，`VLAB_DEV` 指到平台注册的集成工作树，`THREAD_ID` 为任务 owner。不要在集成工作树开发。
- `tmp/live` 仅需 `build.mjs` 中 `pinned` 的目标与 `openclaw/dist/dispatcher-registry-B2AzyUtN.js`。通过 lab 的 `read-code` 读取对应 JS，在本地校验返回的摘要并按相对目录保存。不得混用不同版本。输入、回执和调试文件只放在忽略的本地目录。不要拷贝或提交账户、配置、会话和数据库。
- 计划使用 VLab 的既有模型授权。在 mock 下，Codex 测试只在服务器端以非 root 身份只读查询既有有效授权，通过本地 SDK 写入此次隔离环境，不读取或更新刷新凭据。授权缺失、过期、路径或运行身份不符时终止。禁止打印凭据。Neon 走 VLab 已配置的原生 CLI。
- Node 22 的 Gateway 子进程按生产选项启用异步上下文帧，内存仍使用候选的限制。模型流观察器只在候选的 Gateway 进程内启用。记录阶段时间、设置摘要和工具校验结果，不保存原始协议内容。

```sh
set -eu
export SECOND_PLATFORM
mkdir -p tmp/ttft/threshold-build tmp/e2e tmp/prepare
cp "$SECOND_PLATFORM"/tmp/ttft/threshold-build/*.js tmp/ttft/threshold-build/
cp "$SECOND_PLATFORM"/tmp/e2e/changed.js tmp/e2e/
cp -R "$SECOND_PLATFORM"/tmp/e2e/pl "$SECOND_PLATFORM"/tmp/e2e/ms tmp/e2e/
node lab/ttft-prepare/build.mjs tmp/live "$SOURCE" tmp/e2e/changed.js tmp/prepare/prep
node lab/ttft-prepare/build.mjs tmp/live "$SOURCE" tmp/e2e/changed.js tmp/prepare/C \
  tmp/ttft/threshold-build/agent-runner.runtime-CAdsMsQt.js
for file in tmp/prepare/C/*.js; do node --check "$file"; done
node --test lab/ttft-prepare/*.test.mjs tests/v-antigravity*.test.mjs scripts/gemini-neon-alias.test.mjs
node --test lab/ttft-prepare/verify-stream.mjs
node lab/ttft-prepare/plan.mjs astra C qa 9 10 >tmp/prepare/example.plan.json
node "$VLAB_DEV/lab/vlab.mjs" candidate --repo "$PWD" --owner "$THREAD_ID" \
  --plan "$PWD/tmp/prepare/example.plan.json" >tmp/prepare/example.receipt.json
```

`verify-stream.mjs` 从校验过的候选监控文件中取出实际的卡片写入队列，检查推送竞争、取消和正文计时。需构建本地产物后单独运行。

## 对照与判读

参数为模型、版本、场景、题数、题组。模型可选 `astra`、`neon`、`worker`、`vds` 和 `pro`。A 使用共享镜像基线，B 叠加前两个阶段的十个文件，`prep` 再加本轮的准备优化，C 包含本轮全部改动。C 的构建在两个重合文件上保留前一阶段内容，共十九个目标。计划会复核旧版代码、目标列表和输入输出摘要，运行时再校验托管 Codex 实际加载的覆盖项。这些覆盖只用于候选，不能拿去直接发布。

| 场景 | 检查项 |
| --- | --- |
| short、qa | 首次冷启动和后续心算。short 追加记忆与回忆。qa 还检查筛选、约束、随机私有文件工具读取、干扰后的回忆等。 |
| long、slowcard | 首次心算后逐字复述长文。slowcard 每次仅延迟一次模拟发卡 650 毫秒，检查慢请求和流式正文更新的竞争。 |
| rich | 首次心算后从被引用消息中恢复随机编号。每轮六个不同的失效资源加一次重复，资源各 450 毫秒，引用 860 毫秒，核查并发、去重和回复。 |
| context | 固定题数 5。分别检查 SOUL、USER、MEMORY 的随机编号，改写 SOUL 后再次检查两次。问题中没有编号，禁止工具读取。 |
| cold87、cross | 第一轮后只向此次合成库写入 87,888 条事件。后续心算前检查冷页。cross 指定 astra，用另一个进程在 800 毫秒后向同一网关的另一会话发送 Neon 题，独立校验两边的通道、模型、正文和持久化。 |
| fast、standard | 仅 Astra，检查 `sessions.patch` 的优先级是否真正体现在原生请求中。 |

同题组先后或反序各跑一次。冷启动单列。热态短题只取序号大于零的 arithmetic。不要按回答正误过滤耗时。工具题、回忆题和富消息单列。检查回执的 `sharedUnchanged`、`phase=done`、用例总数、每轮 `ok` 和 `unimplemented`，失败必须保留。

心算、长文、上下文及引用题按实际可见卡片快照计时。`bodyAt` 是同一最终卡片上连续保留至完整答案的首个非空前缀，排除标题、状态、元数据、被覆盖的片段或其他消息。用 `turn/start` 或 `session/prompt` 的写出时刻拆出网关准备，用原生文本事件拆出回卡耗时。原生请求区间包含网络、供应商、排队和推理。分类器确认答案可能晚于卡片实际出现正文。不要把 `firstAnswerToken` 当成观察到的用户首字。假飞书不测飞书网络、真实回执或客户端渲染。

## 额外对照 G 的发卡时序

V 平台在回复开始时预建隐藏卡片。若 Neon 的公开过程消息已经启动发送，正式答案可能在发送确认之前到达。这里让同一张卡片在等待确认时写入首段已确认的普通正文。未分类文本仍由原来的队列处理。旧会话、任务接管、进行中提问、独立完成卡和推理内容不走这条新路径。发送和正文写入仍各自处理失败。写入失败时原来的正文队列可以重试。没有改变首字打点和关闭流程。

这是可选的 VLab 候选对照。基础 F 使用三轮组合的 23 份覆盖文件，还需使用本工作树的 Neon 插件。`card-overlap-files.json` 只列已核验的候选输入位置和摘要，构建产物在任务工作树忽略目录中。已有 C 的监控文件和其他探针不变。G 仅替换飞书监控文件，输入漂移即拒绝。两版均只接回环飞书，账号、密钥和在线数据不落入仓库。

在本工作树备齐上述文件，设置前文的 `SECOND_PLATFORM`、`THREAD_ID` 和 `VLAB_DEV` 后执行。

```sh
mkdir -p tmp/overlap
node --test lab/ttft-prepare/prepare.test.mjs lab/ttft-prepare/verify-card-overlap.mjs
node lab/ttft-prepare/card-overlap-plan.mjs G 1 >tmp/overlap/G1.json
node "$VLAB_DEV/lab/vlab.mjs" candidate --owner "$THREAD_ID" --repo "$PWD" \
  --plan "$PWD/tmp/overlap/G1.json" >tmp/overlap/G1.receipt.json
```

实际对照按 F1、G1、G2、F2、F3、G3 执行。编号 1 跑短答和记忆，2 加入指令、工具和干扰项，3 测长文。预设同样的消息时序，约 500 毫秒写入模拟会话，约 620 毫秒返回。正文更新约 340 毫秒返回，第 1 组在约 220 毫秒应用更新，第 2、3 组按约 340 毫秒应用。用两组假设观察对发卡及正文生效先后的敏感性。真实服务器的更新生效点未被直接测到。

核查 `cardRequests` 的开始、应用、返回和状态，单独统计已确认正文到同一张卡片首字的等待。不能将模拟延迟折算为真实飞书或客户端的收益。

## 三阶段合入验收

`lab/gateway-ttft-0102.plan.json` 对应三阶段合入后的 26 个文件。包含核心 21 个、Codex 2 个、飞书 1 个、Neon 2 个。核心与官方插件的对应源码为 `versa:67ec9db9911f11d14d6fb6e207e0703ea0d448a6`。Neon 来自本次平台提交的 `apps/v-antigravity/plugin`。发布文件保留 V 当前构建的模块路径和已有补丁。运行 `release.mjs` 会验证清单本身及其列出的全部 SHA-256。

在平台仓库的本次提交上运行。将 `SECOND_PLATFORM` 指向平台第二阶段合入版本 `e66060db581991d637bc0a5b8ca8097e2136edcd` 的工作树，提供已锁定的验证脚本和旧版 Neon。以下命令生成隔离候选，使用本地回环飞书和 VLab 已有模型授权。

```sh
set -eu
node lab/ttft-prepare/release.mjs > /dev/null
mkdir -p tmp/prepare
node lab/ttft-prepare/release.mjs neon qa 5 346 > tmp/prepare/combined.json
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner "$OWNER" --plan tmp/prepare/combined.json
```

- 可用 `astra`、`neon`、`vds`、`worker`。隔离候选通过 24 个文件覆盖 Gateway 和官方插件，另外核对并装载两份 Neon 源文件。基准 A 同时还原 Neon 的 backend 和 runtime。共享部署一次交付清单里的全部 26 个文件。
- 验收私有文件时，agy 配置使用 `view_file`，实测 ACP 事件为 `read_file`。只认这两个明确工具名之一、同一调用 ID、完整路径散列和完成信号。还要有校验码散列匹配或该文件本轮实际被访问的证据，并检查随机答案、最终卡片和持久化历史。诊断日志中的关键词仅供排查。
- 端到端另用 VLab 测试账号。隔离回环的时点是飞书模拟端首次出现持续保留的正文。真实飞书的 API 读回、卡片更新回执和客户端渲染分别记录，不能互相代替。

共享验收前按 [同步流程](../../docs/vlab-v-sync-flow.md) 将 Neon 加载路径移入受管目录，登记 `neon-in-runtime-0102-v1` 基线。确认共享工作流已安装随本次合入的 `lab/shared/files.mjs`，校验 Codex 两个目录。持有租约后只从干净的 dev 打包，按 package、stage、deploy、parity、真实消息和 accept 的顺序验收。若尚未获准上线，回滚到基线并复查 ALIGNED。保留已验收产物和 SHA 供正式发布复用。
