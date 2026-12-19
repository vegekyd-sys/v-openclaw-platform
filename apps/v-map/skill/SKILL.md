---
name: v-map-maintainer
description: Change and ship V's own map tool (v_map lookups and map_card cards, Amap/高德 and Google Maps) without restarting the Gateway — stage, check, switch, verify, roll back. Use when asked to fix or improve the map tool, its wording, the data it returns, or how the map cards look.
---

# 改地图工具并自己发布

地图有两半，各自有版本目录和 `current` 文件，切换都不重启 Gateway：

| | 是什么 | 跑在哪 | 发布根目录 |
|---|---|---|---|
| `v_map` | 高德与 Google Maps 查询：find / locate / route，给模型文字 + 结构化数据 | 本机工具节点的 MCP server（`server.mjs`，releases 模式） | `~/.openclaw/v-map/`（`V_MAP_ROOT`） |
| `map_card` | 把 v_map 的地点发成飞书卡片（地图卡 / 目的地卡） | Gateway 插件 `v-map-cards`（热换外壳） | 插件目录（`V_MAP_CARDS_ROOT`） |

源码在 v-openclaw-platform 的 `apps/v-map/`：`impl/*.mjs` 是全部实现（`impl.mjs` 查询与文字、`cards.mjs` 卡片样子、`card-tool.mjs` 发卡片、`providers.mjs` 与 `mainland.mjs` 选地区、`google.mjs` 境外、`amap.mjs` 高德、`relay.mjs` 上海转发）。

## 能改什么

- 可以改：`impl/*.mjs` 里的查询、文字、结构化数据、卡片布局和文案。
- 不能改（检查会拒绝）：工具名 `map`；把 `at` 放进模型能看到的参数；让来电者的位置出现在给模型的内容、结构化数据、日志或状态文件里；往 stdout/stderr 打印；大陆门店缺「打车过去」、卡片上的地点缺「导航」，或者有电话却没有「打电话」。
- 改 `plugin/surface.json`（工具说明、参数）可以，但 `switch` 会提示「要重启节点」——只重启节点（几秒），不重启 Gateway。`cards-plugin/surface.json` 改了要重启 Gateway，先问 Tianyi。
- 隐私规则本身不在这里：Gateway 的守卫只允许 `tools.invoke` 直调带 `at`，发布改不了它。

境外地点须保留同一个 Google Place ID 对应的详情和导航，使用 Google 底图，不提供滴滴或点评。只把 Place ID 写入共享地点文件。不得将 Google 服务端密钥发给页面或打印到日志。新版卡片发布工具会一并打包 `google.mjs`，不要用缺少该文件的旧版发布工具重新打包。跨两个组件的升级先准备卡片读取器，再切换查询端。

## 步骤

```bash
cd <apps/v-map 的 git 工作树>      # 先在分支上改代码、跑单测：node --test apps/v-map/tests/*.test.mjs
R=<server.mjs 所在目录>/release.mjs

# v_map
node $R stage <apps/v-map> --root ~/.openclaw/v-map          # 复制到 releases/<rev>/ 并离线检查
node $R switch <rev> --root ~/.openclaw/v-map --node-config <节点的 openclaw.json>   # 先经真实转发查一次「上海外滩」，通过才切
node $R status --root ~/.openclaw/v-map

# map_card
node $R cards stage <apps/v-map> --cards-root <v-map-cards 插件目录>
node $R cards switch <rev> --cards-root <v-map-cards 插件目录>
```

## 怎么验证

1. `status` 里 `current` 是新 rev；切换后第一次正常回答会把它记为 `last-good`（`history.log` 有 `proven`）。
2. 在 Tianyi 私聊（不在业务群）问一次「上海新天地附近的咖啡，发卡片让我选」：要有 v_map 结果、一张目的地卡片，每家带地址、「打电话」「打车过去」「导航」。点「打车过去」后 V 用滴滴先报价，**不要确认下单**。
3. 卡片：`openclaw gateway call v-map-cards.hotswap.status` 看到新 rev 在用。

## 出问题

- v_map：新版本加载失败，或连续 3 次内部错误，server 会自己切回 `last-good`，`history.log` 记 `rollback … load-failed / internal-failures`。手动回退：`node $R rollback [<rev>] --root ~/.openclaw/v-map`。
- map_card：新 rev 加载或自检失败时外壳不换（旧的继续用）；卡片画错了用 `node $R cards rollback <旧 rev> --cards-root …`。
- 卡片没有地图图片：看 `map_card` 结果的 `details.imageWhy`（`no-key`、`amap-…`、`timeout`、`feishu …`）。`details.image` 为 `"later"` 说明先发了卡片，图到了会补进同一张卡片，不是故障。
- 发布后当天把改动按仓库流程提 PR（V 上改过的东西要回到 git），说明里写 rev 和验证结果。
