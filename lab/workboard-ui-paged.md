# workboard-ui-paged：Control UI 看板分页读取，不再整板 `workboard.cards.list {}`

状态：代码、测试、candidate 都已完成。未合入 dev，未上 V。依赖 [workboard-cards-list-bounded](workboard-cards-list-bounded.md)（PR #755）。两者要在同一次重启里一起上，或者先上本改动。

源码（openclaw-versa）：

- `versa/port-workboard-ui-paged-20261206` @ `a4a91e42fa7`，基于 #755 的 `9c4920ab867`：
  - `c0ef1666229`：UI 分页读取；
  - `ad581c4668a`：刷新间隔按读取成本拉长，加 e2e；
  - `a4a91e42fa7`：Gateway 模块叠加和 `versa/overlay-control-ui-modules.mjs`。
- 构建用的分支：`versa/control-ui-91-workboard-paged-20261206` @ `e664d37ec59`，即 `upstream: import openclaw v2026.9.1`（`b43937ee68f`）加上面两个 UI 提交。叠加文件就是从这个分支构建出来的，见「怎么重建」。

## 问题

Control UI 有四处调用 `workboard.cards.list {}`，每次都读整板：

- 看板页刷新（`workboard-DS9iU6S7.js`）；
- 看板 widget 快照（`workboard-widget-D5TLkEu3.js`）；
- 会话卡片标签（`workboard-card-chip.runtime-BngVrVcH.js` 的 `loadMatches`）；
- 派发后的重读（`mutations-C6ETBPB6.js`）。

在 V 的 nightshift 看板上，这就是 12/06 那次 49 s 主线程读取。上了 #755 以后，Gateway 会直接拒绝这种请求，所以看板页会立刻报错。

## 改动：UI 怎么读

- **看板页**：按当前选中的看板（`boardId`；选「全部」时不带）分页读，`limit 200` 加 `cursor`。Gateway 的列表顺序是先按状态（done 排最后）再按位置。所以一直读到第一张 done 卡为止，所有未完成的卡都会读到。
  - done 列显示「Showing X of Y cards」和「Load more」。
  - 刷新时保持已经读到的深度。
  - 最多读 5000 张。
- **不在列表里的父卡**：按 `cardIds` 补读，每批 200 个，存进 `linkedCards`，依赖关系的显示照旧。
- **刷新间隔**：列表需要多页时，由变更触发的刷新至少间隔 max(10 s, 10 × 上次读取耗时)。一个打开的看板页占 Gateway 主线程不超过约 10%。
- **widget**：所有 widget 共用一份分页快照。
  - 卡片 widget 找不到卡时按 id 单读。
  - mini widget 中只读到一部分的状态，用看板汇总的 `byStatus` 计数。
  - 重读间隔的规则同上。
- **卡片标签**：从会话 key（`…:subagent:workboard-<board>-<卡 uuid>`）推出卡 id，按 `cardIds` 读。推不出卡 id 的会话，读一页 `{includeArchived:false, limit:200}`；这一页没读全时，30 s 内不重读。
- **派发后**：按同样的深度重读。
- 新服务器、旧服务器都能用：旧 Gateway 不认 `limit`，返回整板且不带 `page`，UI 就当作已经读全。

## 怎么发到 V：模块叠加

V 的 Control UI 是官方 2026.9.1 的原样构建，不能直接换成新构建，原因有三：

- 浏览器把 `assets/` 当 immutable 缓存；
- RTC 的 chat bundle 引用的是官方文件名；
- 官方前端的 chunk 互相循环引用，改一个模块，约 400 个文件全部改名。

所以只叠加改过的模块：

- `versa/overlay-control-ui-modules.mjs` 去掉文件名哈希，比较官方构建和新构建：
  - 383 个模块没变；
  - 2 个只是 preload 列表不同，不动；
  - 11 个改过、1 个新增，以新构建的文件名写入。
- 写入的模块里，对其他模块的引用都改回官方文件名，新增模块和改过的样式表用新名字。
- `module-overlay.json` 的 `imports` 把 10 个官方文件名映射到新文件，`styles` 列出改过的 `view-card` 样式表。
- `control-ui-module-overlay-v1`（`control-ui-DhD7PO_6.js`）：
  - Gateway 每次返回页面时读取 `module-overlay.json`，与 RTC 那一条合成一个 import map；
  - 样式表放在 `<head>` 末尾，排在页面自身的样式表之后，与 Vite 追加的位置一致。
  - 没有这个文件或格式不对时，返回的页面与今天完全一样（`lab/workboard-ui-paged.test.mjs` 逐字节对比）。

这套机制以后改 `ui/` 都能用：只要更新 `module-overlay.json` 和叠加文件，不用再改服务器。

### dist 文件

| 目标（`openclaw/dist/`） | before | after |
|---|---|---|
| `control-ui-DhD7PO_6.js` | V 现在的 `22d45d69…` | `c036df16…` |
| `control-ui/asset-manifest.json` | V 现在的 `63fdae94…` | `edab6fd0…`（V 的清单加上 36 个新文件） |
| `control-ui/module-overlay.json` | 无 | `ba0b0352…` |
| `control-ui/assets/` 下 12 个模块，各带 `.br`/`.gz` | 无 | 共 1.2 MB |

12 个模块：

- `card-listing`（新增）；
- `control-ui-core` ×2：一个只多了英文文案，一个含 `card-state`；
- `mutations`、`view-card`（js 和 css）、`workboard`、`workboard-page`、`workboard-widget`、`workboard-card`、`workboard-mini`、`workboard-card-chip.runtime`。

两个 `control-ui-core` 在 br 压缩后共 150 KB，每个浏览器只多下载一次。

生效方式：
- 服务器模块要重启 Gateway 才生效，可以和 #755 共用同一次重启；
- 资源文件不需要重启。

回滚：
- 删掉 `module-overlay.json`，下一次打开页面就回到官方模块，不用重启；
- 完整回滚要恢复两个 before 文件并重启。

### 怎么重建

```bash
# 官方前端（与 V 逐字节一致）+ RTC 叠加；构建身份见 openclaw-versa versa/README.md
pnpm ui:build   # 在 b43937ee68f 上，用发版身份
node versa/overlay-control-ui-assets.mjs <official>
# 新前端：在 versa/control-ui-91-workboard-paged-20261206 上 pnpm ui:build，得到 <patched>
node versa/overlay-control-ui-modules.mjs --patched <patched> <official>
node lab/build-workboard-ui-paged.mjs --from <official>   # 平台仓库：取叠加文件、补清单、补服务器补丁、写 plan
node --test lab/workboard-ui-paged.test.mjs
```

## 验证

- **versa 单元测试**：
  - `ui/src/lib/workboard`、`ui/src/lib/board/widgets`、`ui/src/pages/workboard` 共 257 项通过，其中 `paged-loading.test.ts` 15 项；
  - `src/gateway/control-ui.http.test.ts` 169 项通过；
  - 模块叠加 3 项、RTC 叠加 3 项通过；
  - 整个 UI 单元测试共 4560 项通过。另有 3 项（chat-avatar、chat-message-attachments）在基线 `9c4920ab867` 上同样失败，与本改动无关。
- **e2e（Playwright Chromium）**：
  - 新 e2e `workboard-paged.e2e.test.ts` 用 3 万张卡的 mock 测看板页：首个请求是 `{limit:200}`，页面显示「Showing 200 of」，点 Load more 后发出 `cursor:"200"`。
  - 关键的一组测试：用官方 2026.9.1 构建，加 RTC 叠加（清单等于 V 的 `63fdae94`），再加本叠加，按 Gateway 的方式注入 import map 后跑 workboard 和 session-dashboard 全部 21 项。结果 14 项通过，失败的 7 项与未改动的基线完全相同，是原有问题。
  - 资源请求记录显示：叠加模块全部被加载，被替换的 10 个官方 workboard 模块一次都没被请求。
  - e2e 发现过一个问题：样式表最初插在 `<head>` 开头，与 core 样式表冲突时落了下风，移动端滚动测试因此失败。改到 `<head>` 末尾后通过。
- **平台测试**：`lab/workboard-ui-paged.test.mjs` 7 项通过：
  - plan 只替换两个 before 文件，其余都是新文件；
  - 服务器补丁可以逐字节重建；
  - 没有叠加文件时页面与 V 一致，几种不合格的 `module-overlay.json` 都被忽略；
  - import map 正确合并；
  - 每个叠加模块引用的文件，在 V 或叠加里都存在；
  - `.br`/`.gz` 解压后与原文件一致，清单的 generation 正确；
  - 叠加的模块里不再有 `` `workboard.cards.list`,{} ``（官方模块里有）。
- **VLab candidate `candidate-95adeac5`**：
  - 用 #755 的 runtime-api（`ec8d7bdc…`），注册真实的 `workboard.cards.list` handler；
  - 数据是 V 看板 11/24 的只读 `.dump`：nightshift 29,012 张，其中未完成 1,962 张；
  - 由 UI 自己的 `card-listing.ts`（打包成 `lab/candidate/workboard-ui-paged-listing.bundle.mjs`）发出请求，响应像 ws 层一样 `JSON.stringify` 再解析；
  - 问题列表为空。

| 场景 | 请求 | 卡片 | 单次最长 | 主线程合计 | 传输 |
|---|---:|---:|---:|---:|---:|
| 旧 UI `{}`（#755 下） | 1 | 0（报错） | 133 ms | 133 ms | — |
| nightshift 首次加载 | 10 | 2,000（1,962 张未完成卡全部读到） | 280 ms | 2.66 s | 22.3 MB |
| 补读父卡 | 4 | 776 | 175 ms | 0.67 s | 11.9 MB |
| Load more ×3 | 3 | 600 | 285 ms | 0.81 s | 7.3 MB |
| 刷新（2,600 张深度） | 13 | 2,600 | 296 ms | 3.48 s | 29.6 MB |
| 全部看板首次加载 | 11 | 2,200（未完成卡全部读到） | 284 ms | 2.87 s | 24.3 MB |
| 卡片标签：按 id 读 20 张 | 1 | 20 | 24 ms | 24 ms | 0.3 MB |
| 卡片标签：推不出 id 的会话 | 1 | 200 | 202 ms | 202 ms | 1.7 MB |

刷新的间隔：nightshift 是 41.5 s，全部看板是 42.7 s。看板一直有变化时，一个打开的页面占 Gateway 主线程约 7.6%。作为对比，旧 UI 每次读取在 11/24 数据上要 11 s，在 12/06 的数据上会失败。

## 没有覆盖到的 / 后续

- 没有在真 Gateway 上用真浏览器打开 V 规模的看板。e2e 用的是 mock Gateway，candidate 直接调用 handler。合入后在共享 VLab 上做最终验收。
- **体积**：卡片带全部 notes（平均每张 11 KB），首次加载 22 MB，加补读父卡 12 MB，每次刷新约 30 MB。V 的公网出口有约 45 Mbit 的整形，一个打开的标签页平均约 6 Mbit/s。要再减下来，需要 `cards.list` 支持只返回摘要字段（不带 notes、events），这是服务器侧的后续工作。补读父卡其实只需要标题和状态，同样受益。
- done 列只显示已经读到的部分；按状态计数的 widget 对没读全的状态用看板汇总数字。
- 上线后要把新字节写进 `release/source-map.json`，在捕获 PR 里做：
  - 服务器模块：`versa:a4a91e42fa7`；
  - 叠加资源：`versa:e664d37ec59`，即构建分支，用 `a4a91e42fa7` 的叠加脚本生成。
