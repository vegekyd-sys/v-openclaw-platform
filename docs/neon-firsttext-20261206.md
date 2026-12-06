# /neon 首字对齐 /vcc（2026-12-06）

Tianyi 12-06：「neon 的 session 继续研究如何 neon 首字加快，对齐 vcc」。

口径与之前相同：飞书消息 create_time → 卡片首次推出正文（`[firsttext-e2e.1]` 的 `firstPushAtMs`），并用 `cli turn:` 成功行核对回复确实成功。

## V 上的真实回合（只读，12-04 上线以来）

| | 条数 | 首字 | 说明 |
|---|---|---|---|
| /neon | 7（6 成功） | 17.1、18.3、18.4、20.1、22.3、23.1、23.4 s，中位 20.1 s | 7 条里 6 条新起了 agy 进程 |
| /vcc | 6（去掉 11:22 重启时那 2 条） | 6.7、11.6、14.9、16.6、25.7 s（25.7 那次入站就排队了 15 s） | |

两边「飞书 → Gateway → cli exec」都是 1–3 s，**差距全在 cli exec 之后**：/neon 14–22 s，/vcc 3.8–9 s。

## /neon 一轮拆开看

插件每轮打一行 `turn timing`，卡片侧有 firsttext 埋点。11:32 那轮（Tianyi 私聊，新进程续接）：

| 段 | 耗时 |
|---|---|
| 飞书 → Gateway → cli exec | 1.1 s |
| 插件准备（MCP 列表 + 代理改写） | 0.12 s |
| agy 启动（写入 → agy 收下输入） | 2.7 s |
| 模型首字（in=83k、cache=0、think=813） | 9.6 s |
| 第一段写完（#748 按段放出） | 2.6 s |
| 建卡推送 | 2.1 s |
| 合计 | 18.3 s |

- **agy 启动约 2.3–3 s 是网络往返**：agy 自己初始化只要 70 ms，之后依次请求 Google 的 `loadCodeAssist`、`fetchAvailableModels`，再请求两次 `loadCodeAssist`（VLab agy 日志）。我们改不了，只能少起进程。
- **插件代理很便宜**：MCP 列表加改写一共约 0.1 s（`prep=`）。
- **核心问题是进程常驻时间**：插件原来让空闲进程 10 分钟后退出（和 /vcc 的 `CLAUDE_LIVE_IDLE_TIMEOUT_MS` 一样）。Tianyi 两条 /neon 消息之间通常隔 10–60 分钟，所以几乎每轮都要起新进程。/vcc 新起进程很便宜（Claude 的提示缓存 1 小时），/neon 新起进程要额外付出好几秒。

## 受控测量

**V 测试群「V｜codex 首字回归 1008」**（12-06 12:21–12:36，三条不调用工具的短问题，回复都成功）：

| 回合 | 首字 | Gateway→exec | agy 启动 | 写入→首字 | 输入 / 缓存 |
|---|---|---|---|---|---|
| 新会话、新进程 | 13.7 s | 2.8 s | 2.6 s | 8.9 s | 74.5k / 0 |
| 1.5 分钟后，复用进程 | **8.5 s** | 1.4 s | — | 5.3 s | 3.4k / 74.5k |
| 12.5 分钟后，进程已回收，新进程续接 | 15.2 s | 3.6 s | 2.9 s | 9.5 s | 3.5k / 77.9k |

前后两个进程的 agent 提示（118983 字节）和 106 个工具定义逐字节相同，缓存也命中了。所以缓存命中时，「新进程」仍比「复用进程」慢 6.7 s：Gateway 侧重新建会话 2.2 s、agy 启动 2.9 s、模型 1.5 s 左右。

**VLab candidate**（真实 agy 1.5.18，`lab/candidate/neon-firsttext-lab.plan.json`，每档一个会话）：

| 回合 | high | low |
|---|---|---|
| 冷（新会话） | 14.5 s（think 877） | 10.0 s（think 302） |
| 热 | 8.5 / 7.0 s | 13.6 / 6.8 s |
| 进程回收后（1.5 分钟） | 9.4 s（缓存命中） | 6.5 s |
| 再热 | 6.2 s | 5.4 s |
| 7 分钟后新进程 | 10.9 s（缓存命中） | 8.2 s |

- **缓存跨进程保留**：同一会话换进程后仍然命中，前缀没有被 #750 的代理或 manual 打破。
- **新进程固定多约 3 s**：agy 写入到收下输入是 2.8–3.2 s，热回合只有 0.1 s。
- **thinking low 和 high**：low 让 think token 减半，冷回合快约 4 s，热回合差别在噪声里。会影响回答质量，所以不在本 PR 里改，交给 Tianyi 定。
- **模型本身的速度**：输入很小且缓存命中时，Neon 首字仍要 5–8 s；Claude 在同样条件下是 3–4 s。这是模型层面的差距，harness 改不了。

## 改动

- 空闲 agy 进程保留 60 分钟（原来 10 分钟）。插件配置 `idleTimeoutMs` 仍可调整。
  - 一个空闲进程约 280 MB RSS，V 上可用内存 48 GB。
  - core 全局最多 16 个 CLI 常驻会话；满了以后新会话会先关掉一个空闲的（`ensureCliLiveSessionCapacity`），所以不会挡住 /vcc。
  - 按 V 的测量，原来会新起进程的回合大约从 15 s 降到 8.5 s。

**长空闲不影响工具**（VLab，`lab/candidate/neon-idle-lab.plan.json`，空闲 60 分钟）：冷回合后等 12 分钟再发一轮，复用同一进程（`fresh=no`、`write->input=130 ms`）。这一轮先读 manual，再调用 `memory_search` 和 `secrets`：两次调用都到达了 OpenClaw，loopback 授权没有过期。`secrets` 返回 ok；`memory_search` 报 `index metadata is missing`，这是 candidate 没有记忆索引的老情况。#748 的按段卡片和 #750 的工具裁剪都没有动。

## 没做的方向和原因

- **预热或保活请求**：要让 Google 侧缓存保持热，就得定时发请求，会消耗 Tianyi 本来就紧张的 AI Pro 额度；而且缓存在换进程后本来就还在。
- **提前压缩（`AGY_CLI_AUTO_COMPACT_OVERRIDE`）**：Tianyi 私聊的会话会长到 23–33 万 token。缓存不命中时，模型首字要 15–30 s。agy 支持设置压缩阈值（如 `200K`），但压缩本身发生在用户回合里，而且会丢细节。V 上缓存不命中的样本太少，算不清收益，先不改。
- **缩短 #748 的按段等待**：要把第一段文字更早放出，又不影响工具行，只能靠 core 解析器里的一个空名工具块小技巧，脆弱，收益中位 0.6 s，不做。
- **thinking 档位**：见上，交给 Tianyi。
- **02:45 那次跑成 low**：原因是那个私聊会话存了 `thinkingLevel=low`（会话级设置优先于模型配置的 high），与 harness 无关；12-06 V 上的 /neon 回合都是 `gemini-4-neon-high`。
