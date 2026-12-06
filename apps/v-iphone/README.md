# v-iphone：后台 V 用本人的 iPhone

OpenClaw 工具插件。后台 V（飞书等渠道，通话外）经 Voice 服务的 Poki relay 使用 Tianyi 本人 iPhone 上的 Poki。

| 工具 | 参数 | 做什么 |
| --- | --- | --- |
| `iphone_look` | `{full?}` | 读当前屏幕：前台 App 和带编号的元素 |
| `iphone_do` | `{actions, intent, finish?}` | 执行 Poki 动作，返回之后的屏幕；`intent` 必填；`{actions:[], finish:true}` 收尾（手机回到任务开始时的 App） |
| `iphone_skills` | `{action, name?, description?, rename?, expect?, read?, steps?}` | Poki 技能库：`save` 把本任务以来的 do 动作存成技能，`list/show/edit/forget` 管理。export/import、remember/write_page 不开 |
| `iphone_ask_poki` | `{task}` 或 `{check:true}` | 整件事交给 Poki 自己的智能体；回 `working:` 时稍后 `{check:true}` 取结果 |

用法（写在工具描述里）：新的或难的手机任务，V 先用 look/do 一步步做通，做成后**先** `iphone_skills save`，**再** `iphone_do {actions:[], finish:true}`（finish 或空闲超时会结束这个任务，之后再存就拿不到步骤了；finish 本身不存技能）。以后同类的事用 `iphone_ask_poki` 或 `{"run":"技能名"}` 一步重放。发消息、付款、删除前 Poki 会请本人在手机上批准。

后台用手机期间（最后一次调用后 2 分钟内，或直到带 finish 的 do），语音交给 Poki 的任务会回 busy；语音任务进行中，这里的工具回 `status: busy`。同一台手机、同一个 Poki 会话，交错操作会互相干扰，存出来的技能也会混进对方的步骤。

## 链路

```
飞书 → Gateway / Worker 里的 v-iphone 工具
     → POST http://127.0.0.1:<Voice 端口>/internal/iphone-request（Bearer 令牌）
     → Voice 服务：lib/iphone/backend-entry.mjs → Poki worker → relay
     → 手机上的 Poki（手机主动拨入 relay，Ed25519 签名）
```

Voice 侧入口在 v-voice `lib/iphone/backend-entry.mjs`（分支 `iphone-backend-entry`，基于 PR #354）。它和通话里 device-request 租约的 `iphone.*` 是同一套操作，只是不依附通话：租约按通话发放、挂断即失效，飞书里的后台 V 拿不到。

## 只给本人

- 发起人取自渠道上下文，不取自模型参数：`requesterSenderId` + `messageChannel` → `feishu:ou_…`。
- 没有 `requesterSenderId` 时（claude-cli 的 MCP 回环曾经如此），只在 Gateway 判定 `senderIsOwner` 时按 `commands.ownerAllowFrom` 取本人 id，和 v-desktop-handoff 的兜底相同。
- 必须在配置 `owners` 里才放行。CLI、cron、只有 session key 的回合一律拒绝。
- 群里别人调用：工具报错「只有本人能用」，手机和 Voice 入口都收不到请求。

已知边界：这是工具层的规则。V 的 agent 自己有 shell，能读到同一用户下的令牌文件；与 V Browser、桌面接管的处境相同。

## 配置

两处都要写：主配置 `openclaw.json` 和 Worker 子进程读的 `experiments/agent-worker-isolation-v1/worker-openclaw.json`（Worker 回合里工具在子进程执行）。

```json
"plugins": {
  "load": { "paths": [".../extensions/v-iphone"] },
  "allow": ["…", "v-iphone"],
  "entries": {
    "v-iphone": {
      "enabled": true,
      "config": {
        "endpoint": "http://127.0.0.1:<Voice 端口>/internal/iphone-request",
        "tokenFile": "<私有令牌文件，600>",
        "owners": ["feishu:<Tianyi 的 open_id>"]
      }
    }
  }
}
```

Voice 服务设 `VOICE_IPHONE_BACKEND_TOKEN_FILE` 指向同一个令牌文件（至少 32 字符）。令牌、open_id、端口只放在 V 的私有配置里，不进 git。

上线时 `plugins.*` 不在运行中的 Gateway 上写，插件代码在 9.1 上也不能热换：用 `v-self-restart --while-stopped`，在副本上改好两份配置，停机后一次替换。顺序：VLab → Tianyi 批准合 dev → 安装 → align。

## 测试

- 单测：`node --test apps/v-iphone/plugin/tests/*.test.mjs`
- 候选（四个 harness 各一次）：`lab/candidate/v-iphone-harnesses.mjs`，plan 为 `lab/candidate/v-iphone-{worker,vds,vcc,vcodex}.plan.json`。`<scratch>/iph/v-voice-iphone.tgz` 是 `git archive <v-voice 提交> lib/iphone`。
