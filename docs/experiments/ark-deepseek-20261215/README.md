# 火山方舟 DeepSeek vs V 现用 DeepSeek 官方：首字与速度对比（2026-12-15）

**结论：不切换，哪条路线都不切。** 从 V（腾讯云新加坡）发出，方舟的首 token 比 DeepSeek 官方慢 5–30 倍，
输出速度只有官方的 1/4–1/3，长上下文（4.3 万 token）首个可见输出从约 2 s 变成 10–47 s。
原因主要是跨境网络（丢包 20%、TCP 握手按 1 s 台阶重传），方舟服务端本身也比官方慢约 0.6 s。
价格完全相同，没有省钱空间；接口兼容性没有问题。

## 1. V 现在用的「DeepSeek」是什么

只读核对生产 V 的 `openclaw.json` 和 makaron 的 `codex-home/config.toml`（2026-12-15 13:2x CST）：

| 路线 | 模型 ref | 运行时 | 线路 |
|---|---|---|---|
| 默认（defaults + makaron primary）、`/vds`、夜班 | `deepseek/vds-deepseek-flash`，thinking high，`codexAppServerRuntimeModel=deepseek-flash` | Codex app-server | `https://api.deepseek.com/v1`，`wire_api="responses"` |
| `/deepseek`（PI worker） | `deepseek/deepseek-flash`，thinking high | vlab-worker | 同一 base URL，`openai-completions` |
| `ds-flash`、`deepseek-v4-pro` | `deepseek/deepseek-v4-flash`、`deepseek/deepseek-v4-pro` | vlab-worker | 同上 |
| 压缩 | `deepseek/deepseek-flash` | — | 同上 |
| 回退 | `openai/gpt-6-luna` | — | 不是 DeepSeek |

官方文档：`deepseek-flash` 现在指向 **DeepSeek-V4.1-Flash-1214**。

## 2. 方舟这把 key 能用什么

- `GET /api/v3/models` 能列出：`deepseek-v4-1-flash-261017`（推荐）、`deepseek-v4-1-flash-260910`、
  `deepseek-v4-1-flash-economy-261017`、`deepseek-v4-pro-ga-260813`、`deepseek-v4-flash-ga-260731`。
  flash 261017 和 pro-ga 都实测调用成功。方舟的 flash 是 **10/17 的快照，比官方现在的 1214 旧**。
- 每个模型都标注支持 `chat/completions`、`responses`、`messages`；上下文 1M，最大输出 384k，
  thinking 可开可关，effort 有 none/low/high/max。
- 入口（从 V 实测）：
  - `ark.cn-shanghai.volces.com`：可用，RTT 107 ms，ping 丢包 20%。
  - `ark.cn-beijing.volces.com`：可用，RTT 246 ms，ping 丢包 20%。
  - `ark.ap-southeast-1.volces.com`（柔佛）：ping 2.7 ms，但 **443/80 端口 TCP 连不上**（Mac 上则是 connection reset），不可用。
  - `ark.ap-southeast.bytepluses.com`（BytePlus 国际站）：V 到它只要 6 ms，但这把 key 在那边报 `The API key doesn't exist`（是另一个账号体系）。
  - 对照：V → `api.deepseek.com`（CloudFront）RTT 1.6 ms，0 丢包。
- 从 V 做 TCP SYN（443）mtr：上海平均 655 ms（最小 108、最大 2146），北京平均 520 ms（最小 241、最大 1303），
  即 SYN 丢了要按 1 s 重传。TLS 握手完成要 2–4 s（官方 0.02 s）。和 10 月测 Foldin（后端也是方舟）时的现象一样，见记忆 `foldin-deepseek-fallback`。

## 3. 测速

方法：`bench.py`，单进程逐个发请求、不并发；每次新建 TLS 连接；全部流式。key 从 stdin 读，不进 argv。
场景（两家同一提示词、同样参数）：

| 场景 | 说明 |
|---|---|
| `short_off` | 一句话自我介绍，thinking 关 |
| `short_high` | 小推理题，thinking 开、effort high |
| `tool_high` | 两个函数工具，要求先调工具（实际都并行调用两次 get_weather，参数 JSON 全部合法） |
| `gen_off` | 写约 800 字，thinking 关，测输出 tok/s |
| `resp_high` / `resp_tool_high` | 同上推理题 / 工具题，走 **Responses API**（/vds 用的接口） |
| `long_cold_high` / `long_warm_high` | 42,650 token 的仓库文档 + 总结问题；cold 用随机前缀防缓存，warm 紧接着原样再发一次（缓存命中 100%） |

指标：TTFT = 建连 + 第一个流式 token（推理或正文）；首个可见 = 建连 + 第一个正文或工具调用 delta；
「不含建连」≈ 连接池里已有长连接时的首 token；输出 tok/s = 输出 token ÷（结束 − 首 token）。

### 3.1 从 V 发出（生产流量的实际位置），2026-12-15 13:34–13:56 CST，n=5（长上下文 n=3），108 次请求 0 失败

| 场景 | 提供方 | TTFT p50 / p90 (s) | 首个可见 p50 / p90 (s) | 首 token 不含建连 p50 | 总耗时 p50 | 输出 tok/s p50 |
|---|---|---|---|---|---|---|
| short_off | **DeepSeek 官方** | **0.23 / 0.48** | 0.23 / 0.48 | 0.21 | 0.51 | 101 |
| | 方舟上海 | 3.15 / 3.84 | 3.15 / 3.84 | 1.11 | 4.12 | 75 |
| | 方舟北京 | 8.02 / 42.0 | 8.02 / 42.0 | 1.28 | 8.02 | 25 |
| short_high | **DeepSeek 官方** | **0.28 / 0.41** | 0.90 / 1.05 | 0.26 | 0.96 | 234 |
| | 方舟上海 | 1.35 / 2.92 | 1.97 / 3.78 | 1.04 | 2.08 | 208 |
| | 方舟北京 | 5.02 / 5.67 | 6.52 / 8.59 | 1.36 | 7.47 | 86 |
| tool_high | **DeepSeek 官方** | **0.37 / 0.55** | 0.54 / 0.63 | 0.34 | 0.69 | 343 |
| | 方舟上海 | 2.19 / 4.39 | 3.03 / 4.82 | 1.15 | 4.66 | 92 |
| | 方舟北京 | 4.30 / 7.02 | 4.70 / 7.33 | 1.23 | 6.39 | 67 |
| gen_off（~800 字） | **DeepSeek 官方** | **0.20 / 0.58** | 0.20 / 0.58 | 0.17 | **4.57** | **130** |
| | 方舟上海 | 2.33 / 3.89 | 2.33 / 3.89 | 1.07 | 17.79 | 38 |
| | 方舟北京 | 3.78 / 10.5 | 3.78 / 10.5 | 2.26 | 25.41 | 30 |
| resp_high（Responses） | **DeepSeek 官方** | **0.23 / 0.34** | 1.01 / 1.09 | 0.20 | 1.07 | 213 |
| | 方舟上海 | 2.33 / 3.87 | 4.97 / 6.88 | 1.36 | 5.28 | 177 |
| | 方舟北京 | 3.02 / 7.62 | 4.76 / 10.1 | 1.27 | 4.76 | 122 |
| resp_tool_high（Responses） | **DeepSeek 官方** | **0.27 / 0.49** | 0.42 / 0.67 | 0.25 | 0.55 | 303 |
| | 方舟上海 | 4.01 / 11.4 | 4.01 / 11.5 | 1.59 | 6.06 | 221 |
| | 方舟北京 | 8.91 / 28.9 | 8.91 / 28.9 | 3.90 | 9.53 | 55 |
| long_cold（4.3 万 token） | **DeepSeek 官方** | **0.76 / 1.52** | **1.80 / 2.67** | 0.73 | 1.96 | 196 |
| | 方舟上海 | 5.09 / 34.3 | 10.6 / 40.6 | 4.84 | 10.8 | 60 |
| | 方舟北京 | 13.7 / 19.8 | 30.4 / 35.0 | 11.4 | 32.3 | 33 |
| long_warm（同上，缓存 100%） | **DeepSeek 官方** | **0.89 / 1.17** | **2.13 / 3.04** | 0.86 | 2.30 | 192 |
| | 方舟上海 | 4.36 / 24.3 | 21.4 / 30.2 | 3.21 | 23.6 | 64 |
| | 方舟北京 | 10.8 / 24.1 | 46.8 / 155.6 | 9.76 | 47.3 | 7 |

读法：
- 即使用长连接省掉建连（「不含建连」列），方舟上海的短请求首 token 也要 1.0–1.6 s，是官方的 4–6 倍。
- 长上下文命中缓存也没用：瓶颈是把 33 万字节请求体传过境（官方 0.7 s 级，方舟 3–11 s）。V 的大会话（/vds、夜班）每轮都是这种请求。
- 方舟的输出流在跨境线上被拖慢到 25–90 tok/s；同一模型从 Mac 测是 106–114 tok/s，说明是网络不是模型。
- 尾部很长：方舟北京 short_off p90 42 s、long_warm 一次 155 s。

### 3.2 峰时复测：14:00–14:07 CST（DeepSeek 计费高峰），只测官方和方舟上海，n=3（长上下文 n=2），44 次 0 失败

| 场景 | DeepSeek 官方 TTFT p50 | 方舟上海 TTFT p50 / p90 | 首个可见 p50（官方 / 上海） | 输出 tok/s（官方 / 上海） |
|---|---|---|---|---|
| short_off | 0.18 | 3.51 / 6.46 | 0.18 / 3.51 | 116 / 30 |
| short_high | 0.22 | 2.04 / 2.97 | 0.75 / 3.47 | 212 / 123 |
| tool_high | 0.28 | 2.45 / 3.97 | 0.43 / 2.95 | 349 / 78 |
| gen_off | 0.19 | 2.47 / 3.28 | 0.19 / 2.47 | 132 / 23（总耗时 4.8 s / 23.5 s） |
| resp_high | 0.22 | 2.21 / 3.16 | 0.95 / 3.02 | 210 / 122 |
| resp_tool_high | 0.39 | 9.34 / 9.38 | 0.47 / 9.34 | 474 / 46 |
| long_cold | 0.74 | 16.7 / 26.7 | 1.28 / 22.9 | 169 / 33 |
| long_warm（缓存 100%） | 0.59 | **54.2 / 84.2** | 1.72 / 55.6 | 165 / 123 |

官方高峰时段与闲时没有差别；方舟上海在峰时更差，命中缓存的大请求首 token 中位 54 s。

### 3.3 从 Mac（上海家里，经 Clash）参考，n=3（长上下文 n=2），66 次 0 失败

| 场景 | DeepSeek 官方 TTFT p50 | 方舟上海 | 方舟北京 | 输出 tok/s（官方 / 上海 / 北京） |
|---|---|---|---|---|
| short_off | 0.20 | 0.91 | 0.87 | 106 / 148 / 124 |
| short_high | 0.20 | 0.83 | 0.90 | 191 / 188 / 195 |
| tool_high | 0.37 | 0.93 | 0.93 | 369 / 396 / 401 |
| gen_off | 0.43 | 0.89 | 0.90 | 136 / 114 / 106 |
| resp_high | 0.19 | 0.81 | 0.80 | 217 / 185 / 200 |
| resp_tool_high | 0.26 | 0.98 | 0.97 | 316 / 358 / 274 |
| long_cold | 0.56 | 1.54 | 1.51 | 294 / 160 / 193 |
| long_warm | 0.38 | 1.17 | 1.04 | 271 / 187 / 182 |

网络好的情况下，方舟服务端首 token 也比官方慢约 0.6 s，输出速度基本相当。
（Mac 走 Clash 代理，建连数字是到本地代理的，不代表服务器线路，见记忆 `foldin-deepseek-fallback`。）

完整表：`summary.md`；原始数据：`raw.evidence.json`，按 v-run1（闲时）、v-run2（峰时）、mac-run1 分组（不含 key；`python3 analyze.py raw.evidence.json` 重出 summary.md）。

## 4. 兼容性

| 项 | DeepSeek 官方 | 方舟 | 差距 |
|---|---|---|---|
| Chat Completions 参数 | `thinking:{type}` + `reasoning_effort` | 同样写法生效 | 无 |
| 推理字段（chat） | `reasoning_content` | `reasoning_content` | 无 |
| 工具调用（chat） | 并行 tool_calls，参数 JSON 合法 | 同 | 无 |
| Responses API | 支持；推理以 `response.reasoning_text.delta` 明文流出 | 支持；推理以 `response.reasoning_summary_text.delta` 流出 | 事件类型不同，Codex 能处理 |
| Codex 端到端 | 生产在用 | Mac 上 Codex 0.173 + `wire_api="responses"` 跑通 exec + apply_patch（9.2 s，5 轮） | V 上 Codex 是插件自带的 0.169.x，未在 V 的二进制上测 |
| 前缀缓存 | 自动；4.3 万 token 重发命中 100% | 自动（隐式）；chat 命中 100%，Codex 多轮 97% | 无；方舟另列缓存存储费 0.017 元/百万 token/小时（页面未说明隐式缓存是否收） |
| 上下文 / 最大输出 | 1M / 384k | 1M / 384k | 无 |
| 模型 ID | `deepseek-flash`（V4.1-Flash-1214） | `deepseek-v4-1-flash-261017` | 方舟版本更旧；V 的配置要改模型 id 和 `codexAppServerRuntimeModel` |
| OpenClaw 适配 | codex harness 的 5 处补丁按 provider id `deepseek` 放行 | 新 provider id 需要补丁扩到新 id；或直接改现有 `deepseek` 的 baseUrl（全切，不能按路线） | 需要改 dist 或全量切 |
| 限流 | flash 并发上限 2500 | 文档未找到 RPM/TPM，响应头也没有 ratelimit | 未知 |
| 错误率（本次） | 0 / 58（V） | 0 / 94（V，上海+北京） | 都没出错，但方舟尾延迟极长 |

## 5. 价格（元 / 百万 token）

| 模型 | 时段 | 输入（缓存未命中） | 输入（缓存命中） | 输出 |
|---|---|---|---|---|
| DeepSeek 官方 deepseek-flash | 闲时 / 高峰 | 1 / 2 | 0.02 / 0.04 | 4 / 8 |
| 方舟 DeepSeek-V4.1-Flash | 闲时 / 高峰 | 1 / 2 | 0.02 / 0.04 | 4 / 8 |
| 方舟 V4.1-Flash 经济版 | 闲时 / 高峰 | 0.8 / 1.6 | 0.016 / 0.032 | 3.2 / 6.4（官方说明生成更慢） |
| DeepSeek 官方 deepseek-v4-pro | 闲时 / 高峰 | 4.5 / 9 | 0.15 / 0.30 | 13.5 / 27 |
| 方舟 DeepSeek-V4-Pro 正式版 | 不分时段 | 9 | 0.30 | 27 |

官方高峰：北京时间工作日 09:00–12:00、14:00–18:00；方舟页面没写时段定义。
方舟 flash 标准版与官方同价；经济版便宜 20% 但更慢；pro 方舟按官方高峰价收全天。
来源：api-docs.deepseek.com/zh-cn/quick_start/pricing、docs.volcengine.com/docs/82379/1544106（2026-12-15 读取）。

## 6. 建议

**不切换。** 默认（/vds、夜班）、/deepseek、压缩都留在 DeepSeek 官方：
1. 首字：V 上方舟上海首 token 慢 5–15 倍，北京更差；大会话首个可见输出从约 2 s 变成 10–47 s。
2. 速度：输出 tok/s 只有官方的 1/4–1/3（跨境线上被拖慢）。
3. 价格：flash 同价，没有收益；pro 反而更贵。
4. 模型：方舟的 flash 快照（261017）比官方现在的 1214 旧。

也不建议把方舟接成 DeepSeek 的备用档：同样的线路问题，10 月 Foldin（后端是方舟）实测 189–515 s 才答完；
而且 OpenClaw 只在超时时才走回退（记忆 `upstream-5xx-never-triggers-fallback`），现有回退 gpt-6-luna 已够用。

**什么时候值得重新看：** 如果拿到 **BytePlus ModelArk（国际站）** 的 key —— V 到 `ark.ap-southeast.bytepluses.com` 只有 6 ms ——
可以用同一个 `bench.py` 半小时内复测；或者火山开放 `ark.ap-southeast-1.volces.com` 的公网访问。

可选的第 5 步（VLab candidate 里用真实 V 回合测飞书首字）没有做：裸 API 已经差一个数量级，端到端只会更差。

## 7. 复现

```bash
# 长提示词：仓库 docs/*.md 按文件名顺序拼接，截取前 110000 字符（约 42,650 token）
# key 只走 stdin
( echo "DEEPSEEK_API_KEY=..."; echo "ARK_API_KEY=..." ) | python3 bench.py --label x --out x.jsonl --long long-prompt.txt --reps 5 --long-reps 3
python3 analyze.py x.jsonl
```

V 上的临时目录（含 key 的 600 文件）用完已删除；key 没有写进 V 的配置、仓库或记忆。
