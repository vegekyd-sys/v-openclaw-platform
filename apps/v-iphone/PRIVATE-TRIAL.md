# 本人 iPhone 私有试用

这条路径只给独立的 VLab Candidate 使用。它沿用节点工具和会话守卫，未合入共享环境。把 V Voice 的专用会话绑定到私有入口，原来的会话可以照常拨打。

## 两个入口如何共用一台手机

- 在本人和「V - Lab」的私聊里直接发「帮我用手机计算器算 841 ÷ 29 + 68，告诉我屏幕上的数字」。支持独立文本和只含文字的飞书富文本。已有的「手机测试」和 `/poki` 可省略。手机结果直接回复到原消息。共享机器人使用另外的会话处理逻辑，可能单独回复。
- 语音在「VLab · 我的 iPhone」中发起通话，直接说想做的事。服务端根据已绑定入口解析本人会话，给通话开放单个 `iphone_task`，无需口令前缀。等待返回结果再判断是否成功。
- 两者在同一个独立 Gateway 上调用 `iphone_ask_poki`。同一时间只允许一个操作者。忙碌、等待本人确认、连接中断和真机未确认完成都要如实返回。未收到终态前不要自动重发有副作用的命令。

## 隔离与撤回

1. 使用平台 Candidate 计划 `lab/candidate/v-iphone-real.plan.json`。每次指定新的专用 `IPH_CONTROL_DIR`，启动会清空其旧状态，仅保留 connector。指定 `IPH_MAX_HOURS` 限制生命周期。不要把它指向共享目录。
2. 若启用本人授权，`IPH_OWNER_REQUEST_KEY` 指向运行账户独占的 Ed25519 签名密钥文件。Poki 构建固定相应公钥。签名绑定手机连接、时间、一次性标识和整段任务。只有代理委托带签名，模型无法指定这些字段。设备本地单独开关及原有保护仍然生效。禁止修改保护或自动重试失败的解锁。
3. 私有节点就绪后，`voice-gateway.private.json` 仅给同一运行账户下的专用语音进程与收件进程读取。语音服务启用 `VOICE_IPHONE_TOOL=1` 并绑定 `VOICE_IPHONE_OWNER_SESSION`。语音和飞书都不得从外部参数解析身份。私有 Gateway 禁用飞书长连接。
4. `lab/candidate/iphone-owner-dm.mjs --probe` 可验证机器人、私聊读取和节点状态查询。运行环境提供 `IPH_DM_RULES`、`IPH_CONTROL_DIR`、`IPH_LAB_CONFIG`、`IPH_VOICE_DIR` 及候选的 `DEEPSEEK_API_KEY`。只有设置 `IPH_OWNER_INBOX=1` 并显式选择 `--serve` 才处理新消息。每个消息先验证私聊、发送者、正文和时间，再二次读取并按消息摘要去重。回执复核原消息和实际可见内容。禁止把规则文件、私钥、入口、会话或回执正文提交到仓库。
5. 撤回时先停专用收件进程，不再接收新任务。等当前通话和已受理任务结束，撤销专用绑定并关闭临时语音与候选服务。也可以在手机端直接断开 Poki 的这次连接。不要更改普通 V 服务或其他会话。

## 收件与回复

- 只看本人在指定私聊里启动后一分钟内发的新消息。拒绝引用、编辑、撤回、转发附件、链接、提及、删除线以及内容不一致的富文本。机器人不能给自己派活。
- 由 VLab 的 DeepSeek Flash 判断当前这句话是否明确要求立即在本人手机上执行日常任务。模型只看到消息文本，不掌握收件人、工具或凭据。唯一允许的输出是选择手机或保留在聊天里。不要把分类当成安全授权。手机端原有权限和确认仍生效。
- 选中手机后再读一次原消息，检查身份、时效和内容，按消息摘要原子占用。传给手机的是经验证的正文。拒绝异常输出，失败或超时不重放，任务不明时不写成功。由本入口发出的唯一一条消息是回复原消息的手机结果。发送后读回检验父消息、发送方、内容。另一个共享机器人发的独立卡片不算作手机结果。

## 验收

在平台源码工作树执行以下命令。

```sh
node --test lab/candidate/iphone-owner-dm.test.mjs apps/v-iphone/service/tests/*.test.mjs apps/v-iphone/tests/*.test.mjs
```

分别记录飞书发出、候选收到、工具提交、Poki 执行、原私聊可见回执。语音另记语音结束、任务接受、手机终态与语音播报。绑定成功只证明身份和连通性。单测、合成通话、本人 iPhone 实际通话需要分开记录。

锁屏任务须有独立的 iOS 状态读回、真实操作证据与最终锁定状态。若系统未确认解锁，停止测试，保留设备保护。不得把收到任务、模型回复、手动亮屏或手动重发记作锁屏完成。

## 让一轮飞书对话只产生一个回答

独立试用期间，共享机器人与私有收件进程会分别处理同一条消息。私有收件只保证自己不重复派单，无法阻止共享机器人单独回复。下面的方案把手机工具直接提供给处理消息的那个 VLab 会话。只在隔离环境演练，不能和原收件进程同时向同一部手机下发。

- 给专用节点的 iPhone MCP 进程设置 `V_IPHONE_TOOL_PROFILE=handoff`。模型只看到 `iphone_ask_poki({task})`，无需用户输入前缀或模型查询进度。工具内部的 `iphone.delegate` 等待手机答复，保留未完成状态。飞书任务结束后语音可以立即接手。默认的四工具模式不变。
- 在 Gateway 和 Worker 的 `v-node-tool-guard` 中指定本人、`ownerOnly` 的 `iphone_*`、`sessionLimits` 的精确本人私聊键和 `directOnlyArgs` 的 `holder`、`details`。每条匹配的会话限制都要满足，操作者凭据也不能跨会话调用。模型调用仍须通过本人校验。语音服务在同一个私聊身份下用直接调用取得任务编号和状态。
- 可选地用 `lab/patch-feishu-iphone-reply.mjs` 的 `patchFeishuIphoneReply` 处理对应版本的飞书 dispatcher，并在私有环境设置 `OPENCLAW_FEISHU_IPHONE_DM` 为上面同一个完整会话键。只在该私聊实际开始手机工具且没有发出预览时，使用普通飞书消息。保留已开始的卡片、其他人的聊天和普通问答。此选项只管展示，不授予任何权限。
- 在本人手机确认过结果之前，不要自动重发未完成的记录、播放等操作。已有卡片时沿用原来的完结逻辑，以免多出第二条回复。

在本任务 worktree 中可运行以下隔离测试。它用真实 VLab 对话模型、独立 Gateway、模拟飞书和模拟手机，既不登录真实机器人也不连接本人的 iPhone。

```sh
node --test apps/v-iphone/service/tests/*.test.mjs apps/v-iphone/tests/*.test.mjs \
  apps/v-node-tool-guard/plugin/tests/*.test.* lab/candidate/iphone-owner-dm.test.mjs \
  lab/feishu-iphone-reply.test.mjs
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" \
  --owner "$THREAD_ID" --plan "$PWD/lab/candidate/v-iphone-natural-vds.plan.json"
```

共享环境接入还要单独验收。先确认负责人和授权，保留私有语音服务和已绑定设备，暂停独立收件并排空在途任务。复用同一部手机、同一个任务锁，避免再建手机连接。先验证本人、群聊、普通对话和语音间的隔离，再按授权做真实私聊的收件、手机执行和可见回复验证。回退时确认共享路径不再派单，原收件进程必须从当前时间开始，不追补停用期间的消息。
