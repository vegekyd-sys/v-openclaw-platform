# 飞书首段正文与会话维护实验

这一目录只生成私有 candidate 的测试计划。模型调用走真实服务，飞书消息只走本地回环。实验不连接飞书账号，不接管 WebSocket，不更新共享 Gateway。运行前先读 `lab/README.md` 和 `lab/candidate/README.md`。测试目录和原始回执留在 git 忽略的 `tmp/` 中。

## 输入与构建

在平台任务工作树使用 Node 24.22。把授权使用的同一基线代码文件按原有相对路径放在 `tmp/live/` 下，只需要 `build.mjs`、`providers.mjs`、`maintenance.mjs` 和 `timer.mjs` 标出的七个 JS 文件。构建函数校验输入，计划生成器校验输出，candidate 再逐个校验实际替换目标。基线变化后需重新核对源文件和锚点。不要把配置、消息、密钥、远端运行目录或数据库放进 Git。

运行前将 `FIRST` 指向第一阶段平台工作树，将 `SECOND` 指向第二阶段源码工作树，将 `VLAB_DEV` 指向有平台注册信息的集成工作树。设置 `THREAD_ID` 为当前任务的 owner。

| 环境变量 | 对应的本地工作树与提交 |
| -------- | ---------------------- |
| FIRST | 平台历史读取候选 `6dc54bf63cb180109b006931f77776112d43292d`，对应源码 `33db8bf5c475bb44fb92617d2b911c91c767cfb9` |
| SECOND | 飞书卡片收尾、插件加载检查与别名复用、SQLite 会话维护候选选取 `d62f08508f5b1affd4111c7143ef95ad49c7fed7` |

```sh
set -e
mkdir -p tmp/ttft tmp/e2e
(cd "$FIRST" && node lab/ttft/threshold.mjs)
mkdir -p tmp/ttft/threshold-build
cp "$FIRST"/tmp/ttft/threshold-build/*.js tmp/ttft/threshold-build/
cp "$FIRST/lab/candidate/ttft/checks.mjs" tmp/e2e/
node lab/feishu-ttft/build.mjs tmp/live "$SECOND" tmp/e2e/changed.js
node lab/feishu-ttft/providers.mjs tmp/live "$SECOND" tmp/e2e/pl
node lab/feishu-ttft/maintenance.mjs tmp/live "$SECOND" tmp/e2e/ms
node lab/feishu-ttft/timer.mjs tmp/live tmp/e2e/timer.js
node lab/feishu-ttft/cross.mjs
node --test lab/feishu-ttft/*.test.mjs lab/feishu-ttft/verify-card.mjs
```

`verify-card.mjs` 从校验过的实际产物提取卡片类，模拟拒绝、超时、不可用、旧序号和正文失败。它需要本地构建，所以不在无基线文件的常规 CI 中运行。普通流式卡片已有成功提交的正文后，候选才尝试将剩余正文、注脚、摘要和关闭流式模式合到一个请求。任务卡、提问和其他特殊展示仍走原路径。它优化的是**首字之后**的收尾时间。

## 运行与判读

```sh
node lab/feishu-ttft/plan.mjs vds B 7 >tmp/e2e/test.plan.json
node "$VLAB_DEV/lab/vlab.mjs" candidate --repo "$PWD" \
  --owner "$THREAD_ID" --plan "$PWD/tmp/e2e/test.plan.json" >tmp/e2e/test.receipt.json
```

- `vds|worker|pro|neon A|P|M|B [count]` 分别验证 VDS、Worker Flash、Worker Pro 和 Neon。A 运行基线，P 只加入历史读取，M 只加入会话维护，B 组合历史读取、卡片、插件与维护改动。每个计划使用新的隔离 Gateway，拒绝模型回退。默认七轮心算，首轮热身，随后执行记忆和指令回归。VDS 与两条 Worker 路径另测工具。Neon 的回归仅覆盖记住和立即回忆。模型速度比较时保留有耗时的错误回答，同时单列失败。不同轮次的随机代号不能当成逐字相同的提示。
- `cross-vds AB|BA` 和 `cross-worker AB|BA` 在同一已预热实例中只切换两处插件检查，其他代码固定为 B。前两轮热身，余下每版各十二轮。对两种顺序都跑一次，避免把先后顺序误当收益。`metrics` 依次给出“是否有加载正在进行”和“自动启用候选计算”的调用数与耗时。两者可嵌套，耗时不能相加。交叉驱动只用于测试。
- `load A|P|M|B [count]` 使用 VDS 和合成的 3,795 条会话记录，其中 3,475 条已归档。正常热身后每轮留 65 秒，保留真实的 60 秒维护间隔。只对本次新建、单链接的私有数据库请求释放文件缓存。各版加同样的计时点，要求每个计时回合都在模型启动前发生一次维护规划，且没有新增归档。建议按 A、B、B、A 顺序运行。这里显式用 `enforce`，不能套用到跳过维护规划的 `warn` 环境。
- `snapshot` 只在一次性私有快照上以只读方式比较完整维护计划，不启动 Gateway，不调用模型。以同一时间比较活动与空闲、冷与热、保护键、压力和强制清理等条件。只有统计量输出到回执。

检查回执的 `ok`、`sharedUnchanged`、运行时校验值以及 `outcome.stdout` 中的逐行 JSON。模型测试要求路由、卡片中出现过的正文、最终卡片、会话持久化和工具断言都通过，并且没有未实现的回环接口。用 `t.received`、`t.runStart`、`t.firstAnswerToken`、`t.firstAnswerPush` 区分收到消息、开始执行模型、收到首段答案和首段推送完成。它们相对本地注入时间，单位为毫秒。`shownAt` 是回环卡片首次匹配完整期望值的时间。以上时间都不能代替真实飞书客户端的显示时间。打字中、工具状态、空卡片和收尾不计入首字。

## 计时有效性

有些模型会先把工作进度写入流式卡片，旧的 `firstAnswerPush` 可能早于 `firstAnswerToken`。若缺失或乱序，单独报告该回合，禁止交换字段或将负数改为零。只靠顺序也无法证明实际展示。心算题再通过 `bodyAt` 核验，在最终卡片的正文中寻找从那时起一直与正确答案前缀匹配的首个数字，排除引文、脚注、其他卡片和后续被纠正的片段。答案错误会导致质量检查失败，仍保留可用的原始推送耗时。此字段只适用于回环心算题。
