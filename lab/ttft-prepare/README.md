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
