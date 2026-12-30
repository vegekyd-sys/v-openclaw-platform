# 合入前候选测试：Agent 自主执行

2026-09-15 用户修正：worktree 不应被候选运行工具限制网络或能力。`candidate` 默认在 VLab 主机直接执行，没有断网沙箱，也没有预设的并发、CPU、内存、进程数、执行时长、数据大小和输出大小上限。

旧 worktree 也优先使用更新后的 dev 控制入口，`--repo` 指向自己的代码：

```sh
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner YOUR_TASK_ID --plan /absolute/candidate.plan.json
```

只有正在修改控制工具自身时才调用 worktree 内的 `lab/vlab.mjs`，避免旧 worktree 的旧 runner 继续施加已经撤销的限制。

## Agent 选择测试方式

```json
{
  "tests": ["tests/my-change.test.mjs"],
  "support": ["tests/helpers.mjs"],
  "files": [{"source": "lab/release-files/module.js", "target": "openclaw/dist/module.js"}],
  "databases": ["agents/openclaw/agent/openclaw-agent.sqlite"],
  "timeoutSeconds": 0
}
```

- `tests` 使用 Node test runner；也可以直接指定 `command` argv 数组运行 Python、shell、provider 测试等任意命令。`cwd`、`env`、`user` 可由 Agent 自行指定。
- 默认 `timeoutSeconds: 0` 表示无工具时限。需要超时时由 Agent 在 plan 中设置，不设最大值。
- 不限制分支名称、输入大小、数据库数量或大小；本机输入可来自 worktree 外，传输时映射到自己的测试目录。输入内容 hash 与目标路径校验用于防止执行错文件。
- `before` 与 `baseRelease` 均可选；Agent 需要严格基线比较时再提供。
- 配置保留真实 provider、凭据引用、插件、渠道、cron、browser 和 heartbeat 设置，不强制关闭。服务器进程环境在服务器内继承；真实凭据不回传到本机结果中。fixture 仅用于脱敏诊断，不作为执行配置。
- 默认使用 SSH 管理身份执行。OpenClaw 插件可能校验代码目录属主；Agent 可以选择 `user: "lab-db91-parity"` 来匹配共享服务身份。示例明确选用该身份做真实配置测试，而不是工具强制降权。

## 独立目录与可用上下文

| 环境变量 | 内容 |
|---|---|
| `VLAB_CANDIDATE_RUNTIME` | 当前候选 runtime，可写，直接 import 此处运行自己的代码 |
| `OPENCLAW_CONFIG_PATH` / `OPENCLAW_STATE_DIR` | 本次配置/状态副本 |
| `VLAB_CANDIDATE_DATA` | 本次数据目录，包含 workspace 与所选数据库副本 |
| `VLAB_SHARED_CONFIG_PATH` / `VLAB_SHARED_STATE_DIR` | 共享 VLab 原始路径，可按测试需要访问 |
| `VLAB_SHARED_CONFIG_FIXTURE` | 脱敏诊断配置 |
| `VLAB_CANDIDATE_UNIT` | 当前测试进程组对应的临时 systemd unit |

原来的 `/runtime`、`/data`、`/candidate` 沙箱固定路径已撤掉，请使用上表环境变量或测试进程的 cwd。配置默认重定位状态/workspace/runtime 路径并选择独立 Gateway 端口，避免普通测试意外串改；Agent 可以通过 `env` 或自己的命令选择其他路径。

代码基线仍按版本缓存。因为 runtime 现在允许写入，候选目录使用 reflink/独立文件副本，不能继续暴露可写硬链接污染缓存。选定数据库仍通过 SQLite 在线 backup API 取得一致性副本；其余数据与凭据路径由 Agent 按场景选择。

工具不自动启动 Gateway、渠道或 cron；它只执行 Agent 指定的命令。网络、provider、语音、插件或浏览器测试不再被工具判为“只能等共享 Dev”。最后集成验收覆盖哪些行为，依据改动与已有证据判断。

测试结束只回收自己的临时进程组和工作目录，保留 receipt。receipt 记录实际输入、候选版本、配置来源、所执行场景和耗时。共享 Dev 在此期间更新只记为观察差异，不使已冻结输入的测试失效。

历史断网版的验收记录只说明旧版行为，当前行为以本页和 runner 为准。

## Voice D 的按需工具检查

`voice-discovery.mjs` 只在一次性的 VLab Candidate 内加载该版本的原生 Gateway 解析器。使用 D 的普通调用身份，检查哪些已发现的名字能唯一解析到带执行函数的工具。它不发出业务请求，不模拟审批。这个结果不能用来授权，连接的设备、插件依赖、凭据和策略随时可能变化。权限和操作结果以当时的 `tools.invoke` 回执为准。

用 D 服务端的会话和同一连接的 `tools.effective` 生成私有输入 `tmp/voice-d-inventory.json`。字段为 `sessionKey` 和 `ids`（去重的工具名称数组）。可选的 `nodes` 是各已连接节点公开的工具描述数组组成的数组，仅保留注册所需的描述，不传设备标识或连接信息。未提供时，隔离副本无法解析设备注册的工具。输入放在忽略目录，权限设为 0600，不提交。

```json
{
  "support": ["lab/candidate/voice-discovery.mjs", "tmp/voice-d-inventory.json"],
  "command": ["/opt/vlab/node-v22.23.1-linux-x64/bin/node", "lab/candidate/voice-discovery.mjs", "tmp/voice-d-inventory.json"],
  "user": "lab-db91-parity"
}
```

按本页开头的命令启动。只读出前缀为 `VLAB_TOOL_HINTS ` 的单行，后段为 gzip 后的 Base64 JSON（版本、名称、解析结果、简短参数签名），可选作 D 的 `preview`。插件诊断日志与私有输入都不应转发到电话。原生导出符号变化、Agent 或工作区不一致时，先检查该版本的真实解析逻辑。单测用 `node --test lab/candidate/voice-discovery.test.mjs`。

## 项目设备（仅隔离的 Voice D）

用 VLab 当前安装的 `invokeGatewayTool`、工程专用配置和 `v-project-device` 插件处理授权设备。父服务只向已固定版本的项目子进程发业务请求。同一 OpenClaw 的实时 `tools.effective` 和设备绑定的 Skill 状态也必须通过。该进程不开端口，不注册全局节点，不添加管理员权限，不代替共享主机的 shell。只在已授权的账户和程序挂载上工作。程序自行解释子命令，个人设备保留用户授权的业务边界。

`voice-device/worker.mjs` 由配对的 V Voice Candidate 服务启动，使用独立的运行目录、状态目录和系统凭据。Node 程序以 argv 运行，仅读取挂载的程序目录和本次的临时文件。设备账号的登录、管理、改地址等控制项不接受模型输入。新生成的媒体保存在项目私有目录，按内容校验。写入前原子登记，结果不明时禁止自动补单。项目进程与持有登录的设备分别在自己的边界内处理。禁止将包含账号信息的部署配置、套接字和回执提交到仓库。

账号设备可按本人授权选配回传。只有设备和账号端均配置同一条 `delivery.prefix`，对应的 `delivery.skill` 在调用时可用，且账号端提供已核实的本人身份，才允许执行。收件人固定为 `self`，目录与帮助须明确用途。项目端只从运行目录下的 `work/` 只读挂载或 `widgets/` 读取单个普通文件（最多 6 MiB），账号端只接受字节和文件名。发送依赖账号程序的消息回执，未确认时禁止重发。未授权的设备不配置此项。真实发送与试运行分开验收。

运行 `node --test lab/candidate/voice-device/device.test.mjs` 检查执行、撤权、回执和文件边界。把 `lab/candidate/voice-device/` 中的源文件放入 VLab candidate 计划的 support，命令为 Node 运行 `lab/candidate/voice-device/check.mjs`，验证当前版本的真实插件解析和跨会话拒绝。单机结果不能代替通话和设备验收。
