# 生产 V 变更记录

每一节对应一个生产 V 的发版。标题就是 V 上的发版名，也是 git tag，对应 `release/captured/<发版名>{,.worker,.feishu,.codex,.dingtalk,.wecom}` 下的完整存档（钉钉、企微从 2026-10-05 起有；Codex 插件从 2026-10-14 起有，第一份是补捕获的 `v2026.9.1-db91.6-codex-ds-window-20261013.codex`，更早的发版没有 Codex 存档，那时 Codex 的改动是手写进各节的）。最新的在最前面。

- **文件变化**：由 `node scripts/release-notes.mjs --from <上一版> --to <这一版>` 生成。它把两个发版在 V 上的完整文件集合逐一比对，所以列出的就是 V 上真实变化的文件，不依赖谁的记忆。
- **来源**：每个变化的文件，都追溯到产生这份字节的 VLab 发版（负责人、dev 提交、验收证据）。追溯不到的，标为**流程外改动**，也就是在 V 上直接改的。
- **摘要**：由上线的人写一两句：为什么上，用户能感知到什么。
- **规则**：发版 PR（dev → main）必须包含这一节。CI（`tests/vlab-static.sh`）会检查：`release/captured/` 下每个发版在这里都要有章节。

流程见 `docs/vlab-v-sync-flow.md`。

## restart-ttft-20270102-joint-v1

#893 与 #894 合并上线。首条回复减少重复初始化，飞书把接收器注册提前到连接打开时。Worker 遇到另一进程正在开库，只在业务执行前对指定的锁竞争做有界等待。计划重启增加同版在线准备，保留完整性、快照一致性和回退检查。

- 共享 VLab 验收包 `restart-ttft-0102-joint-v1`，集成提交 `9193401c4c6c`，与 dev `a5852b53ef60` 文件树一致。验收产物 SHA-256 为 `3d4d457710627966e3f88d9299fe317dc0b00761f3f96de425a9383f2534f807`。配套 openclaw-versa #32 与 #31。
- 本轮首次换版关闭在线准备。生产五库同代凭证检查通过，确停至飞书默认帐号连通 451.754 秒。两槽就绪，有一槽延后预热。本次未达 30 秒目标。
- 与 `worker-start-isolation-20270101` 对比，11 个已有组件有 51 个文件变化。新增第 12 份清单，首次纳入 antigravity 的全部 6 个文件，其中 2 个随本次发布变更。另有 2 个飞书 SDK 文件在通用清单排除的依赖目录下，按发版计划逐件核对。共 55 个安装目标，均与验收产物一致。
- 自重启控制器和查询助手按对安装，SHA-256 前缀分别为 `e11e405880b8` 和 `f53f0c6ced88`。

- `core` agent-runner-memory-7VF-zwNt.js  b1b929b0 → 8c3bb739
- `core` agent-runner.runtime-CAdsMsQt.js  94b1522e → a78b8593
- `core` cli-live-session-registry-Bux1JHPe.js  83fe2b9f → 6921a49c
- `core` disk-budget-BzLS0kmH.js  aa6aaf56 → ca656127
- `core` dispatch-from-config-DOJq_7CI.js  97e69403 → 7e48e44f
- `core` execute.runtime-DRmvah87.js  cc425ab5 → 68459b5d
- `core` get-reply-CqW1y05D.js  4f28a879 → aff8e7d8
- `core` helpers-DOW8wsDw.js  ad2dc77e → bb56fbb3
- `core` lifecycle-YRwzpo9_.js  82c249a0 → 51f392ad
- `core` main-session-restart-recovery--2blnuu5.js  9f443c2a → 19b0f844
- `core` managed-image-attachments-t1kT-TqO.js  0e230aec → b94dd1cd
- `core` mcp-http-BL3X6y4w.js  715f6d64 → 3a38d276
- `core` openclaw-agent-db-CUTe8BX6.js  046d7a82 → 7a6bcdb2
- `core` openclaw-agent-db-maintenance-DYSkzMMg.js  b6c84c9a → 84bfcb79
- `core` openclaw-state-db-Bh3Bq87y.js  4d3e34c5 → b83ed1df
- `core` placement-store-CkyLHi6x.js  5bcb7a2f → 7d7a8ea5
- `core` plugin-auto-enable-CKnydTHu.js  70f3ffcc → 8b32b30c
- `core` prepare.runtime-D3AbdIWf.js  76aaac7c → 64d770a9
- `core` providers.runtime-hWZm6XxB.js  3f747968 → c37bcc50
- `core` registry-lifecycle-yJcZYGGM.js  b6defc09 → 4f530284
- `core` server-startup-post-attach-BPE6Pv6n.js  fdd10613 → e453a998
- `core` session-accessor-K0XuW6ln.js  1e8c641d → e53bed3a
- `core` session-accessor.entry-B8arwR7t.js  7db8e370 → 3f2b52cd
- `core` session-accessor.sqlite-entry-store-VfW3gyuj.js  d989625c → b1618ed3
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  1851e8ae → 0a2595fe
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  0436dce6 → d766112c
- `core` session-history-eviction-d5aiCsHS.js  2dce5e13 → cb353f93
- `core` session-manager-CNTG_BAJ.js  84317e32 → 5056cf1a
- `core` session-stable-reply-mode-B53DWmq1.js  0b962dd8 → b5150069
- `core` session-state-events-BIoqMlY_.js  df1da89b → fb16b4a8
- `core` session-transcript-reconcile-j5qhAafV.js  468372b5 → 936d84d7
- `core` sqlite-wal-B8YRh3_y.js  ebb5fff5 → 9321af0d
- `core` startup-migration-D_mLCQI1.js  1010d54a → 06a29c5c
- `core` task-registry.store.sqlite-paxOzi9K.js  81c9d4b2 → dd2e6c6c
- `core` update-startup-BUxaEXu_.js  6caceb1d → de7deb19
- `core` workspace-BFk42BX6.js  e49f5b51 → 1fdb0d5a
- `core` restart-read-ahead.mjs  — → 4a20d694
- `core` restart-read-authority.mjs  — → e5208d66
- `core` restart-read-client.mjs  — → d5ead467
- `core` restart-read-contract.mjs  — → 671a1315
- `core` restart-read-facts.mjs  — → fb0680a6
- `core` restart-read-main.mjs  — → bd308212
- `core` restart-read-server.mjs  — → a445379a
- `core` restart-read-turn.mjs  — → f74a3132
- `core` sqlite-read-witness.mjs  — → 9c012ee2
- `core` sqlite-restart-checkpoint.mjs  — → 54dfed5c
- `core` sqlite-startup-read.mjs  — → e172a913
- `worker` worker.mjs  bff93f8f → aeaf624c
- `feishu` dist/monitor.account-WFdlCDhR.js  4fbf250f → 19ee7be4
- `codex` dist/harness-DXVZ5II5.js  dddb90ef → 0dc65f70
- `codex` dist/run-attempt-D1hJO4fX.js  afa303d5 → 02f85a30

首次纳入清单的组件

- `antigravity` backend.js  630cb99e
- `antigravity` index.js  9068d34c
- `antigravity` mcp-proxy.js  cdd4a931
- `antigravity` openclaw.plugin.json  51ec9fa0
- `antigravity` package.json  57f9d18d
- `antigravity` runtime.js  c00a6efe

按计划独立校验的依赖

- `feishu` node_modules/@larksuiteoapi/node-sdk/lib/index.js  `a365ecc728d6ca50c8013718148132f56aed46bbf1fe8b0882526b00cfbd72b2`
- `feishu` node_modules/@larksuiteoapi/node-sdk/es/index.js  `f736fbac9c533407e879c7e6810472c6b374297b94daae136afed97d636fe26c`

## worker-start-isolation-20270101

#882 将默认 VDS 的启动与 Worker 预热分开。一个 Worker 启动超时时，池保留已就绪的进程并退避补位。两个都未就绪时，后台启动会重试。保留 180 秒启动期限和数据库校验。显式依赖 Worker 的会话仍需等到有可用容量。

- VLab `worker-start-isolation-0101-v1`，集成提交 `fef523c05f45`。隔离验证覆盖单槽超时、全池重试和真实模型两条路径，共享验收确认两槽就绪及两条路径回复。
- 对照 `voice-x-workspace-20270101` 的 11 份清单，仅 Worker 变更。配套自重启脚本单独部署，后台预热与最终容量分别核验。

- `worker` index.mjs  90a5ee11 → 42a25d4b
- `worker` worker-pool.mjs  1e79bb92 → 2c794a9e
- `worker` worker-runtime-lifecycle.mjs  d5e5be65 → 6eb25715

## voice-x-workspace-20270101

个人网页电话选择 X 时，工作区工具按绑定会话使用 OpenClaw 的执行策略。命令转入异步运行后保留原进程的执行许可，进程结束时释放。原有电话和其他调用方沿用各自的策略。

- 平台 #884，配套源码 openclaw-versa #24（`6b4c591249fd`），共享 VLab 版本 `voice-x-workspace-0101-v1`，集成提交 `6b74f78a0483`。
- 隔离 Gateway 开启生产同款出站保护后，验证前台命令、异步轮询和拒绝路径。共享 VLab 双人语音验收中，电话接力修改工作区文件，后台读回，结果只追加一次。
- 与 `workboard-sweep-20270101` 对比，11 份清单共 3 个核心文件变化。这里只登记生产文件，Gateway 与 Worker 修复共用一次重启，网页电话独立发布。

- `core` bash-process-registry-BIq3VUFD.js  9533f4eb → 85394a79
- `core` tool-resolution-Con11qMn.js  055335eb → 5dc77d0f
- `core` tools-invoke-shared-CjpflNGO.js  f327eda6 → 91e20654

## workboard-sweep-20270101

工作板巡检通过独立的只读 SQLite 连接读取关联和状态，每批最多 256 行。主线程保留解码、归属检查和状态写入，巡检读取失败时终止本轮。后台读取仍会使用磁盘带宽。

- 平台 #880，配套源码 `5356f216d2c2`，共享 VLab 版本 `workboard-sweep-io-0101-v1`，集成提交 `81ebe0d6470d`。
- 复核三个产物的生成、WAL 快照一致性、只读约束和停止后的行为。
- 与 `roster-flush-20270101` 对比，11 份清单共 3 个文件变化。上一版 Codex 登记和记忆整理改动保持不变。

- `core` sqlite-store-CH-caj1l.js  b698bea4 → 57211f87
- `core` extensions/workboard/index.js  c964e730 → 68664f86
- `core` workboard-sweep-reader.worker.mjs  — → 116270c4

## roster-flush-20270101

Codex 后台回收按配置中的 Agent 名单查找本地线程，保留来源、路径、年龄和写入冲突检查。记忆整理在同一压缩周期已成功完成且用量无需刷新时跳过转录字节统计。两处改动均不改变历史读取范围或任务并发策略。

- 平台 #870、#876、#877，源码 openclaw-versa #20、#22。VLab 版本 `roster-flush-0101-v2`，集成提交 `94d70c2c` 与远端 dev `b306b240` 文件树一致。
- 隔离测试复核满额回收、保护范围、重新登记和整理边界。共享 VLab 验证两个插件副本、8/8 份数据库凭证和 2/2 个 Worker。
- 与 `phone-worker-db91-20261229` 对比，11 份清单共 2 个文件变化。

- `codex` dist/index.js  980fa9b8 → c27d9881
- `core` agent-runner-memory-7VF-zwNt.js  a7a2a568 → b1b929b0

## phone-worker-db91-20261229

Worker 切换配置时复核启动和就绪状态，旧进程处理完已接手的请求。派单前逐条检查期限，避免过期任务被执行。迟到的进度确认保留原有归属，不重放请求。DB91 发现显式指定的校验目录与状态目录冲突时拒绝继续。

手机工具兼容 `iphone_control` 和已缓存的 `iphone_ask_poki`，两者沿用相同的本人权限检查和飞书私聊回复规则。本次同时激活上一版 Codex 容量回收和飞书重启补收。

- 平台 #867、#868，源码 openclaw-versa #18、#19。VLab 版本 `phone-worker-db91-1229-v1`，集成提交 `66f6a39f` 与远端 dev `b59ce246` 文件树一致。
- 共享 VLab 验证 VDS 和 Worker 的工具调用及跨轮续接，DB91 复用 8/8 份完整性凭证。隔离环境验证手机权限、重复投递和迟到的补收凭证。
- 与 `codex-capacity-feishu-20261229` 对比，11 份清单共 10 个文件变化。

- `core` db91-integrity-bootstrap.mjs  dc753d18 → 20536eb4
- `core` db91-integrity-gate.mjs  b88ee9bb → 9b0bb5f9
- `worker` index.mjs  96e78ff9 → 90a5ee11
- `worker` worker-config-watch.mjs  d1d8ace1 → 8ffc342d
- `worker` worker-pool.mjs  2a82bc5d → 1e79bb92
- `worker` worker-runtime-lifecycle.mjs  5e29a54b → d5e5be65
- `worker` worker.mjs  b62e8b8d → bff93f8f
- `feishu` dist/monitor.account-WFdlCDhR.js  1bef9457 → 4fbf250f
- `node-tool-guard` core/policy.js  f970eeb9 → c49f85bf
- `node-tool-guard` index.js  2f2bc08a → 2e510faf

## codex-capacity-feishu-20261229

Codex 在插件状态接近 5 万行时，为新绑定和进程留出容量。后台分批核实已结束的 Workboard 卡片，只释放不再被任务或会话占用、具备完整历史且能确认归属的旧绑定。高水位下也可回收能从本地恢复的目录标记。普通聊天和会话历史保留。没有安全回收对象时保留限额并告警。

飞书计划重启补收在原有凭证有效期内重试读取迟到的凭证，沿用会话权限和消息去重。

- 平台 #862、#860，源码 openclaw-versa #17、#15。VLab 版本 `codex-capacity-feishu-1229-v1`，集成提交 `78380805` 与远端 dev `59a2618d` 文件树相同。
- 隔离验收覆盖满额恢复、持续增长与退役、锁冲突、老卡重开，以及重连后 76.463 秒才到的飞书凭证和重复投递。共享 VLab 通过 VDS 工具调用、跨轮续接和绑定归属检查。
- 与 `voice-session-model-20261226` 对比，11 份清单共 7 个文件变化。

- `core` openclaw-agent-db-readonly-wb-jdztx.js  1decc43b → 2fa1612e
- `core` plugin-state-store-PhQA2Nhh.js  68cd2f15 → ef8fdcfc
- `feishu` dist/monitor.account-WFdlCDhR.js  9e3ef844 → 1bef9457
- `codex` dist/doctor-contract-api.js  1e295bae → b1401a4d
- `codex` dist/index.js  c052373e → 980fa9b8
- `codex` dist/session-catalog-yyvTWFOw.js  872e82e4 → 8e6229f6
- `codex` dist/state-retention.js  — → 2ddc4e74

## voice-session-model-20261226

电话里的新后台任务会读取绑定飞书会话的模型和推理设置。群切到 Ultra 后，下一单使用 Fireworks Nexus。已开始的任务和重试保留接单时的选择。清除会话选择后，新任务恢复默认模型。

- 平台 #858，VLab 版本 `voice-session-model-1226-v2`。集成提交 `9bc7cbfc` 与远端 dev `618647b9` 的文件树一致。复用现有 Voice 任务、Session Relay 续跑和权限检查。
- 与 Voice `04e75824` 在共享 VLab 验证六单。首单执行中切换会话模型，三单依次使用 Astra、VDS、Astra，第二单读回上一单结果。另验取消工具进程、挂断续跑、恢复默认和结果展示。前台语音为测试替身。
- 对比上一版 `feishu-restart-20261225` 的 11 份运行清单，仅以下文件变化。
- `core` session-task-lifecycle.mjs  ee510a91 → 6623cd82

## feishu-restart-20261225

计划重启前按本次 Gateway 的分发和完成回执判断忙闲。重启后，飞书根据有效停机凭证、近期会话记录和当前权限，尝试补收符合条件的私聊及群聊文本，并对迟到推送去重。保留 #851 对合并转发的身份检查。

- 平台 #835、#825，源码 openclaw-versa #7。VLab 发布 feishu-restart-1225-v1，dev afddbf69 与远端 0a932b63 的文件一致。隔离 Gateway 用模拟飞书和模型验证了三类会话及六次重推。共享 VLab 验证了飞书连接、模型、工具和回读。
- 对比 owner-grant-20261224 的 11 份清单，唯一变化为飞书 dist/monitor.account-WFdlCDhR.js，e59c83c1 → 9e3ef844。
- 独立重启工具使用线上 3a4a9706 基线，只应用上述两项脚本差量，e81c1320 → 5ef2363b。保留原查询助手，不包含未上线的 relay 改动。

## owner-grant-20261224

经平台核验的本人可以在私聊或群聊中明确授权交付带访问码的入口。“发给我”只投递本人私聊，明确要求发到群里才在群内展示。转发、其他成员和自动化不能代为授权。

- 平台 #851，源码 openclaw-versa #14，VLab 发布 owner-grant-1224-v1，dev b8643b08。飞书实测 VDS 私聊、Astra 群内交付、群转本人私聊和引文不授权。
- 对比上一版 `output-redact-20261224` 的 11 份清单，4 个文件的变化均与验收产物一致。
- `core` get-reply-CqW1y05D.js  23246a7d → 4f28a879
- `core` inbound-meta-BpeexnbO.js  0da3625d → b249790c
- `core` tool-description-presets-C6exCTZo.js  a63b7325 → 73fb1210
- `feishu` dist/monitor.account-WFdlCDhR.js  1c3c1e0d → e59c83c1

## output-redact-20261224

2026-12-24 CST。优化多行工具结果的脱敏预筛，避免重复扫描长文件名清单。保留原有脱敏规则。生产文件已落盘；运行中的网关需重启后加载。

- 平台 #843，源码 openclaw-versa #13。VLab 发布 output-redact-1224-v1，dev d4e539e9；2 万组差分一致、真实工具输出和下一轮读回通过。
- 与上一版 `feishu-footer-20261224` 的 11 份组件清单相比，仅核心脱敏文件有变化。
- `core` dist/redact-Df68iObN.js  6b756823 → 27cbddcc

## feishu-footer-20261224

2026-12-24 CST。飞书长任务完成后，独立回复在正文下方显示本轮的 Agent、Model、Provider 和 Runtime。原消息折叠为工作过程，通知摘要只保留答案。短回复沿用原卡片。

- 平台 #841，源码 openclaw-versa #12。
- 与上一版 `feishu-bplus-20261223` 的 11 份组件清单相比，仅飞书插件有变化。
- `feishu` dist/monitor.account-WFdlCDhR.js  88cfbd20 → 1c3c1e0d

## feishu-bplus-20261223

2026-12-23 CST。飞书短任务继续在原卡片中完成。长任务保留实时正文和工作进度，完成时折叠过程，将完整结果作为一条新回复发送。群聊只提醒发起人。

- 平台 #838，源码 openclaw-versa #11。
- 与上一版 `grok-weekly-20261221` 的 11 份组件清单相比，仅飞书插件有变化。
- `feishu` dist/monitor.account-WFdlCDhR.js  1d9c53e8 → 88cfbd20

## grok-weekly-20261221

2026-12-21 CST。修复 SuperGrok 周额度在尚未使用时显示无数据的问题。仅当当前完整周周期和零值计费字段一致时才补齐省略的使用率。已有使用率优先，证据不足仍显示未知。

- 平台 #833，源码 openclaw-versa #10。共享 VLab 验收包 `grok-weekly-1221-v1`，dev `17c49a10a564`，SHA256 为 `95b98f8c43af37399f28ded72254b5d0ea3a0d65f85e82483ca8e3da11398b5c`。
- VLab 用模拟计费响应验证实际插件和两种状态展示。生产 Gateway 在空闲时重启，随后用正式账号验证了 usage.status 和 CLI 的周额度与重置时间。重启后有一条飞书消息重复遇到旧运行标记，确认无活跃执行并备份后修复了该会话的状态。
- 与上一版 `v-iphone-groups-20261220` 的 11 份组件清单相比，仅以下文件有变化。

- `core` usage-u2sfe_-H.js  1bd5b374 → 314357bb

## v-iphone-groups-20261220

2026-12-20 CST。Tianyi 可以在已接入 V 的飞书群聊和群话题里请求操作自己的 iPhone。每次按当前发送者和飞书账号核验。其他群成员、缺少身份的请求、群聊直接 RPC 和其他手机工具不获得此权限。

- 平台 #830，使用共享 VLab 验收包 `iphone-groups-1220-live1`，dev `cacea5e59a51`，SHA256 为 `b6e75b144270e649638d3ead67015da7a29d4c00bc962376777770905f5219cc`。
- Gateway 空闲时重启一次。使用正式 Gateway 和 Worker 的配置及插件对已登记的群会话模拟验证本人和其他人权限。未代发群消息，未代拨通话。
- 群聊账号策略单独启用，手机工具描述按热加载机制更新，V Voice 服务另行发布。以下是 11 个平台组件相对上一版 `v-iphone-owner-20261220` 的全部变化。

- `node-tool-guard` core/policy.js  e86b484c → f970eeb9
- `node-tool-guard` index.js  3c14fd2a → 2f2bc08a
- `node-tool-guard` openclaw.plugin.json  97342aa4 → 0f6cf599

## v-iphone-owner-20261220

2026-12-20 CST。本人可以在飞书私聊或 V Voice 里把手机任务交给绑定的 iPhone。飞书只保留一次回复。群聊、其他账号和未确认身份无权调用。个人机不可用时不会改派给 V 的专用机。

- 平台 #828，飞书源码 openclaw-versa #8。生产使用共享 VLab 的 `poki-owner-dm-1220-live1`，dev `78c42be8`，验收包 SHA256 为 `9fde0ef8109a9fbb4037348b696bbdf4c6bd9e7dee7d6741c956753f5a7e2465`。
- Gateway 在空闲时重启一次。已验证正式本人私聊、重新登录的 Voice 身份可查询手机状态，其他私聊、群聊与访客被拒绝。真机操作要求手机端另行确认正式连接。
- 常驻中继单独安装，语音服务另行发布。以下仅覆盖平台 11 个组件，相对上一版 `feishu-820-824-20261220` 只有四处变化。

- `feishu` dist/monitor.account-WFdlCDhR.js  71ac5b5b → 1d9c53e8
- `node-tool-guard` core/policy.js  cd55db0a → e86b484c
- `node-tool-guard` index.js  401e07f1 → 3c14fd2a
- `node-tool-guard` openclaw.plugin.json  faed1dd6 → 97342aa4

## feishu-820-824-20261220

2026-12-20 CST。#824 把飞书原消息撤回或不存在的错误限制在当前回复，其他消息仍能流式更新。网络或账号故障保留 60 秒退避。#820 在检查重复投递时只读当前会话末尾，减少长会话的历史解析开销。

- 共享 VLab 发版 `feishu-820-824-1220`，dev `e935cc98`，验收包 SHA256 为 `cf9a46d2e96ce902cfccbaf68e4fded26eb691cb7ea400abbe6e77cf18e7051b`。真实撤回后，下一条请求从没有流式进度变为 2.88 秒首推。隔离去重基准中位数从 17.48 ms 降至 2.69 ms。
- V 重启恢复旧任务时两次遇到 230011。末次报错后 18.85 秒发出新请求，54.40 秒开始建卡，59.82 秒完成首推。飞书读回两次验收各一张原位更新的卡片，均引用对应请求。最终回执分别耗时 44.20 秒和 31.18 秒，分发至运行仍有明显等待。
- 两份运行文件已追溯到源码提交，源码 PR #5 和 #6 暂缓合入。

相对上一版 `v-map-overseas-20261220`，11 个组件只有以下两个文件变化。

- `core` transcript-DhHr8x2-.js  7bc5f107 → 328955c8
- `feishu` dist/monitor.account-WFdlCDhR.js  7bcef043 → 71ac5b5b

## v-map-overseas-20261220

2026-12-20 CST。V 和 V Voice 按查询地点选择地图。中国大陆沿用高德和已核实的大众点评店铺链接。境外可以点开 Google Maps 分店详情，接着问「怎么去第二家」。导航终点和屏幕上的分店一致，同一栋楼里的商户也能分开选。

- 共享 VLab 调用地图、卡片和路线工具，在回复中核对三家分店及第二家的步行路线。20 个文件与验收包 `7e8c80ec015890feb8be1669d5b8d802f05c8957169426751b90778e90b60301` 逐一匹配。
- 生产按东京站地名和大阪坐标找店，上海仍走高德。真实底图及分店链接通过模拟飞书收件端验证。Voice 经生产 Gateway 验证重新排序后的第二家、地图放大与步行终点。此次未代拨电话或向真人发送地图。
- 卡片热更新并单独重连地图节点，沿用 Astra 发布后的 Gateway 进程。Voice 两个节点同步切到 `4a00e462`。生产备份在 `/opt/v-release-backups/v-map-overseas-20261220-20261219T164624`，运行文件存档为 captured-store `734002d6db6e`。

相对上一版 `astra-persistent-20261220`，11 份运行目录清单中有 20 个文件变化。

**经 VLab 发版 `v-map-overseas-1220`**（dev `53f47223`）

- `v-map-cards` current  a94015c9 → 444e78b2
- `v-map-cards` releases/0.1.0-91d6efbe/amap.mjs  — → 7bd381af
- `v-map-cards` releases/0.1.0-91d6efbe/cards.mjs  — → 77b90c3a
- `v-map-cards` releases/0.1.0-91d6efbe/feishu.mjs  — → 20671c3b
- `v-map-cards` releases/0.1.0-91d6efbe/google.mjs  — → 9c9ebb49
- `v-map-cards` releases/0.1.0-91d6efbe/impl.mjs  — → b8cb0120
- `v-map-cards` releases/0.1.0-91d6efbe/relay.mjs  — → cbe99e80
- `v-map-cards` releases/0.1.0-91d6efbe/surface.json  — → bd3e67a6
- `v-map` current  ebd8aaa5 → d6edb039
- `v-map` releases/0.1.0-373ff892/impl/amap.mjs  — → 7bd381af
- `v-map` releases/0.1.0-373ff892/impl/card-tool.mjs  — → b8cb0120
- `v-map` releases/0.1.0-373ff892/impl/cards.mjs  — → 77b90c3a
- `v-map` releases/0.1.0-373ff892/impl/feishu.mjs  — → 20671c3b
- `v-map` releases/0.1.0-373ff892/impl/google.mjs  — → 9c9ebb49
- `v-map` releases/0.1.0-373ff892/impl/impl.mjs  — → a434323f
- `v-map` releases/0.1.0-373ff892/impl/mainland.mjs  — → 8d0b904f
- `v-map` releases/0.1.0-373ff892/impl/providers.mjs  — → 8a526a81
- `v-map` releases/0.1.0-373ff892/impl/relay.mjs  — → cbe99e80
- `v-map` releases/0.1.0-373ff892/manifest.json  — → 85b14e40
- `v-map` releases/0.1.0-373ff892/surface.json  — → 5929eecd

## astra-persistent-20261220

2026-12-20 CST。Astra 6.3 可在聊天中使用 Codex Persistent。发 `/astrap` 或 `/persistent` 选择当前会话，指令后带任务时只影响当轮。`/astra` 与 `/persistent off` 选择 High。`/stop` 中止当前任务。休眠时展示北京时间，提前唤醒沿用 V 的飞书插话机制。运行中的等待依赖 Gateway 在线。

- 共享 VLab 的真实飞书群验收覆盖模式切换、单轮隔离、原生休眠与中断。默认 VLab 的插话排队，单群开启 V 已使用的即时插话机制后，45 秒等待在 3.395 秒时被新消息中断，原回合更新既有卡片。
- 生产使用相同验收包 `de9ce7f15e25a8eda7f618d0184510660de2972470defbe1c8c6e9cf3b25a9ff`。未改全局模型或登录。受控重启 `20261220-002144-3c5a`，回滚目录 `/opt/v-release-backups/astra-persistent-20261220-20261219T162028`。
- 来源为 openclaw-versa `81ac1380c0e`，平台 35 项回归、Versa 3 项专项测试通过。运行文件存档为 captured-store `42238d645ce1`。

相对上一版 `cron-turn-20261218`，11 份运行目录清单中有 6 个文件变化。

**经 VLab 发版 `astra-persistent-1219`**（dev `25e2376a`）

- `core` directive-handling.impl-CoR1-5xR.js  6523693e → 81f141dd
- `core` get-reply-CqW1y05D.js  d7f3d744 → 23246a7d
- `core` thinking-DxxV8Ztb.js  128a10c2 → 88cf3a69
- `core` thinking.shared-bHYuuc1L.js  c8d0e569 → 3a1bc75d
- `codex` dist/run-attempt-D1hJO4fX.js  84513c81 → afa303d5
- `codex` dist/thread-lifecycle-DAcEJ_Om.js  9a85767c → b6be5bda

## cron-turn-20261218

2026-12-18 CST。Tianyi 授权发布平台 #818 和 #816，暂缓 #817 和源码仓库的合并。#816 的源码仍在 openclaw-versa #3，source-map 保留提交 `a23505716c16`。

- #818 修正哨兵对回复截断的判断。只有失败前已经出现过正文，才计入截断。独立安装到主机，01:10 定时执行成功。备份在 `/opt/v-release-backups/sentinel-cutoff-20261218/sentinel.py`。
- #816 复用已有的消息幂等键。定时任务写入用户消息后若从 CLI 切换到 Worker，后者能够识别同一条输入。生产备份在 `/opt/v-release-backups/cron-turn-20261218-20261217T171432`。11 个运行目录共 9364 个文件通过漂移检查。
- 本地合并后 74 项测试通过。共享 VLab 第一轮遇到旧进程登记和备用模型认证错误，重试后主模型工具调用及后续对话通过。Candidate `97bbce4f` 用已部署文件模拟写入后 CLI 失败，重复输入从 1 条减到 0 条。生产重启后观察到定时任务正常完成及带幂等键的输入，没有人为触发失败或重放任务。
- 受控重启 `20261218-012147-f65c`。语音空闲、Gateway 空闲检查通过，01:21:50 停机，01:26:34 飞书长连接就绪，01:28:30 Gateway 就绪，01:30:30 Worker 2/2、常驻任务 4/4，后置检查通过。语音服务在等待 Gateway 时重试 8 次，已恢复就绪。停机窗口内 01:25 的私聊、群聊分别于 01:30:29、01:31:17 写入会话，晚于后发消息。两处后续回复均在飞书端确认。启动耗时和延迟仍需跟进。

相对上一版 `gateway-freeze-20261215`：1 个文件变化。

**经 VLab 发版 `cron-turn-20261218`**（01a159db-a22a-7343-91b0-e9357199994e，dev `0a9d0c83`）
- `core` run-executor.runtime-J-VMYXzF.js  ccee9356 → 0443954d

## gateway-freeze-20261215

上线：2026-12-15 23:19:25 CST `[gateway] ready`。23:14:22 停 nightshift-workboard 和 memory-snapshot 定时器，复查两个都是 inactive 后立刻提交 v-self-restart 20261215-231422-5b27（`--ready-timeout 3600 --idle-timeout 1800 --if-busy abort`，先跑过 `--check`）。等空闲 89 s（90 秒内有新消息），23:15:53 停机。上次是干净退出，完整性 8/8 沿用，用时 109 ms。23:19:25 ready（启动到 ready 211 s），23:19:51 settled：workers 2/2、streams 4/4，postChecks 全 0。两个单元 23:20 恢复。字节在 23:03:39 由 promote-to-v 装到 V，备份在 `/opt/v-release-backups/gateway-freeze-20261215-20261215T150331`。重启前查过：没有语音通话（26242 无连接）；Tianyi 私聊 22:58 开始的回合 23:13:23 已结束；Gateway cgroup 里只有 4 个常驻 watcher（x-mention-bridge、page-reviews、grokbot 两个）。  ·  tag `gateway-freeze-20261215`

**摘要**：Tianyi 12-15「812 合入并且上线」。这次修的是 12-15 白天 Gateway 的五次冻结：

- 13:43、15:45、16:48，每次约 60 s：`openclaw infer model run` 每次都会建一个隐藏会话，建会话时执行 FTS 全文索引的 `DELETE ... WHERE session_id = ?`。`session_id` 是 UNINDEXED 列，这条语句会把约 2 GB 的表整表冷读一遍，主线程处于 D 态，等在 pread64 上。修复后，没有 index_state、也没有 active_events 的会话跳过这一步（`fts-delete-unindexed-session`，versa f5c52d07124；设 `OPENCLAW_V_FTS_DELETE_UNINDEXED_SKIP=0` 恢复原行为）。
- 12:31，240 s：cron 被自动停用后发通知，查投递目标时把全库读了两遍。修复后改为按 key 查（`delivery-lookup-keyed`）。
- 11:29，85 s：CLI 执行不带卡号的 `workboard dispatch` 会扫全板。修复后超过 500 张卡就拒绝（`workboard-dispatch-bounded`）。
- 另外，health 的会话摘要 Worker 失败或超时时，不再回退到主线程读全部 agent 库（`health-summary-no-main-thread`）。

**共享 VLab 验收**（2026-12-15 22:53–22:59，lease release-gateway-freeze-20261215）：
- 起点 parity ALIGNED。package、stage、deploy 共 44 s。
- `vlab.mjs test` 跑了一个 makaron 回合：调用 bash，回复 GF-OK。
- `infer model run --gateway` 跑了 5 次，都正常回复。其中 2 次期间挂了不暂停的计数断点：`deleteSessionTranscriptIndexInTransaction` 4 次，新判断函数 2 次，`deleteFtsRows` 0 次。
- 不带卡号的 dispatch 被拒（2561 张卡，超过 500）。health 带会话摘要。
- 各条路径的对照实验：`lab/candidate/fts-delete-unindexed-ab`（candidate-b3ef966b，热路径读取 588 MB → 0 MB、310 → 68 ms），以及 `lab/release-files/gateway-freeze-20261215/README.md`。

**上线后在 V 上验收**：
- 字节：4 个文件与 after 哈希一致。Gateway 23:15:53 启动，晚于 23:03:39 的安装。进程环境和 drop-in 里都没有关闭修复的变量。
- 真实回合：以 Tianyi 本人身份在测试群 oc_260a… 发消息。V（VM-8-2-ubuntu）调用 bash，回复 `GF-V-OK VM-8-2-ubuntu 23:21:01`，dispatch 13 s，replies=1。群里另有一个机器人（VM-0-6-ubuntu）也回了一条，那条不是 V 发的。
- FTS 路径（正向断言）：跑一次 `openclaw infer model run --gateway --model deepseek/deepseek-flash`，同时在 9229 上挂了 55 s 的计数断点（条件恒为假，不会暂停）。结果：`deleteSessionTranscriptIndexInTransaction` 2 次，判断函数 1 次，`deleteFtsRows` 0 次，模型正常回复。
  - 断点本身的代价：Debugger.enable 让主线程停了 1.4 s；断点挂着的这段时间 ELU 0.96、事件循环最大延迟 262 ms（23:24 有一条 liveness warning）。撤掉断点后恢复。
  - model run 结束时仍有一次约 2.2 s 的 `slow SQLite session write`。这是 11-17 就记下的已知问题，与 FTS 无关（删除次数为 0）。
- workboard：CLI 执行不带卡号的 `openclaw workboard dispatch` 被拒，提示「would examine all 50300 cards … Pass cardIds」。
- health：`gateway call health` 返回 ok，317 ms，带会话摘要（path/count/recent）。
- delivery-lookup-keyed：重启后还没有 cron 被自动停用，正向验证要等下一次真实停用，届时看还有没有 host timing gap。功能证据见 #812 的 candidate。
- 重启后 23:19–23:21 有几次 1.3–3.3 s 的持锁和约 2 s 的会话写，属于启动尾部，以前的重启也有。之后主线程空闲时每 10 s 只读 12 MB。

漂移哨兵：9364 个文件 / 11 个根，0 findings；captured-store `31971dedbd43`。promote-to-v 的 capture 这一步因为跨境 ssh 断线失败了（一次 exit 255，一次 truncated gzip），之后按 promote-to-v 第 5 步的顺序手动补完：capture → publish → 哨兵 → align。align 记为 aligned（2026-12-16 00:08:35 CST，parity 比对 18985 个文件，ALIGNED）。

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/gateway-freeze-20261215-20261215T150331`，再跑一次 v-self-restart。只想关掉 FTS 跳过：在 Gateway 环境里设 `OPENCLAW_V_FTS_DELETE_UNINDEXED_SKIP=0`。只想让 health 恢复回退主线程：设 `OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK=1`。这两项都要重启才生效。

**还没处理的触发源**：DealClaw 回信解读里的格式修复仍然调用 `openclaw infer model run --model deepseek/vds-deepseek-flash`。DeepSeek 不认这个模型名（返回 400），每次都会退到 gpt-6-luna。这需要调用方自己改。

相对上一版 `lane-yield-20261214`：4 个文件变化。

**经 VLab 发版 `gateway-freeze-20261215`**（release-gateway-freeze-20261215，dev `1703635d`）
> 验收：shared VLab 2026-12-15 22:55-23:05 CST, dev 1703635d (#812, 4 core dist; befores equal V live bytes): Gateway pid 938077 ready; vlab.mjs test makaron turn vds-deepseek-flash/codex called bash and replied GF-OK 22:55:40; infer model run --gateway deepseek-flash x5 replied (2.5-4.5 s); never-pausing call-count breakpoints over 2 model runs: deleteSessionTranscriptIndexInTransaction 4, vSessionMayOwn…
- `core` collector-DyqVHdcZ.js  376387c5 → 3bd2770e
- `core` delivery-info-rRPpTaD0.js  2f018cc4 → e4faaf6c
- `core` runtime-api-1CCazqtv.js  ec8d7bdc → e7099003
- `core` session-transcript-index-9itOio9h.js  bcabcef1 → 66e86d46

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #812 12/15 白天两次 Gateway 冻结：cron 停用通知全库查投递、无卡号派卡、health 回退主线程

## lane-yield-20261214

上线：2026-12-14 22:09:56 CST `[gateway] ready`。21:56:54 停 nightshift-workboard 和 memory-snapshot 定时器，复查两个都是 inactive 后立刻提交 v-self-restart 20261214-215655-1df3（`--ready-timeout 3600 --idle-timeout 1800 --if-busy abort`）。等空闲 477 s（有一条群消息和两个 22:00 的 cron 回合在跑），22:05:24 停机，22:05:25 启动。上次是干净退出，完整性 8/8 沿用、90 ms。22:09:56 ready（启动到 ready 271 s），22:10:28 settled：workers 2/2、streams 4/4。两个单元 22:10:18 恢复。字节在 21:45:35 由 promote-to-v 装到 V，备份在 `/opt/v-release-backups/lane-yield-20261214-20261214T134535`。重启前查过：没有语音通话；Gateway cgroup 里只有夜班的 makaron-cli 等待命令（由 #125 随重启暂停和续上）。  ·  tag `lane-yield-20261214`

**摘要**：Tianyi 12-14 21:0x 批准「807 804 都可以合入，上线后做好验证」。

- #807：群里有回合在跑时，后到的消息不再把这个群的入口占住。进了队列的消息马上加 OnIt 表情作回执（环境变量 `OPENCLAW_FEISHU_QUEUED_ACK_EMOJI`，设 `off` 关掉）。排队期间每 100 s 续一次看门狗（最长 2 h），不再在 5 分钟时被中止后当作 inflight 丢掉。
- #804：/vcc（claude-cli）的回合在 sessions_yield 之后，如果正文只是 yield 状态或 yield 的私有 message 的回显，最终回复改为 NO_REPLY；真实的等待说明照常发出。

**共享 VLab 验收**（2026-12-14 21:37–21:39，lease release-lane-yield-20261214）：起点 parity ALIGNED（18985 个文件）。package、stage、deploy 44 s，三个文件字节与 dev 一致。`feishu[default] WebSocket client started`，钉钉 connected，`vlab.mjs test` 的 makaron 回合正常（vds-deepseek-flash / codex）。功能证据用的是同一份字节的 candidate：#807 见 `docs/evidence/feishu-lane-release-20261214.md`（worker 和 /vds，followup 队列模式），#804 见 `lab/release-files/cli-yield-echo/README.md`。

**上线后在 V 测试群 oc_260a… 验收**（Tianyi 本人身份发的消息，makaron agent）：
- **/vds（codex）**：L0 让 V 前台执行 `sleep 180`，回合实际跑了 3 分钟（22:11:54 → 22:14:54）。L1、L2、L3 在这期间发出，飞书送达后 0.3–3.5 s 内日志都有 `queued behind active work; lane released, receipt OnIt`，三条都挂上了 V 的 OnIt 表情（从发送算 3–9 s，其中飞书投递占 2–5 s）。L0 完成后依次回复 vds-L0 完成 / vds-L1 / vds-L2 / vds-L3（22:14:55–22:15:06），每条一次，没有丢失，没有重复。
- **/deepseek（vlab-worker）**，跑了两轮，没有丢失，没有重复，会话记录里顺序正确。行为和 /vds 不一样，有两点：
  - worker 的 exec 最多前台 120 s（请求 yieldMs 200000 也只等了 120 s），之后转成后台命令，L0 回合随即结束。命令跑完后，"ds-L0 完成"没有单独回出来。这是已知的 exec 后台完成不唤醒问题，不是这次的改动。
  - V 是 steer 队列模式。L1 马上拿到 OnIt，但它的 dispatch 要等 worker 下一次调模型、把 L1 作为 steer 注入（约 95 s）才结束。飞书插件按群串行处理消息，所以 L2、L3 在这之前没有被收下（各等了约 76 s 和 56 s），收下后 1 s 内就打上了 OnIt。三条 steer 回复写进 L0 同一张流式卡片，飞书上只看得到最后一条（ds2-L3）。V 的 candidate 用的是 followup 模式，所以没有暴露这一点。
- **/vcc（claude-cli）**：
  - vcc-Y：sessions_spawn 后调用了 sessions_yield，模型写的是一句真实的等待说明，照常发出；子 agent 的结果「子任务完成-4711」送达。
  - vcc-Y2：让模型在 yield 后只写「Turn yielded.」。日志 `cli turn … outBytes=13 outHash=b3e16264e7c3`，与 12-14 10:41 那次事故是同一个哈希。最终回复被压成了 NO_REPLY（`dispatch complete (queuedFinal=false, replies=0)`，事故那次是 replies=1）。但流式卡片在判定之前已经把这段字显示出来，final-body 没有清掉，**群里仍然看得见「Turn yielded.」**。#804 在飞书流式卡片这条路径上还没有达到用户可见的目标，需要后续补卡片侧的处理。这不是回归，行为不比修复前差。
- Gateway：`health` ok（1.6 s），事件循环 p99 55 ms；飞书、钉钉 running + connected，企微 running；worker 池 started、没有 closing，2/2 ready。
- 哨兵（就绪后 30 分钟，22:09–22:40）：ingress_stalled 一直是 0；slow_turns_10m 最高 2（阈值 3），没有告警。Gateway 日志里 `claim→adoption stalled` 0 条，`dropping inflight` 0 条。生产流量里另有 4 条消息按新逻辑排队并打上了 OnIt。`per-chat task exceeded 600000ms` 出现 1 次（22:21，oc_b2f12716 一个跑满 10 分钟的回合）。这个上限在发版前每天出现十几到几十次，是既有行为。
- 重启的影响：Tianyi 的群 oc_b2f12716 22:11 发了「继续 刚刚断了」，那个群在重启前有 V 的后台 exec 在跑。
- 漂移哨兵：9364 个文件 / 11 个根，0 findings；promote 结束时 align 记为 aligned（22:32:20 CST）。

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/lane-yield-20261214-20261214T134535` 加一次 v-self-restart。如果只想关掉 OnIt 表情，在 Gateway 环境里设 `OPENCLAW_FEISHU_QUEUED_ACK_EMOJI=off`（要重启）。

相对上一版 `gpt63-billing-20261212`：3 个文件变化。

**经 VLab 发版 `lane-yield-20261214`**（release-lane-yield-20261214，dev `475486dc`）
- `core` cli-runner-CQZaLUVE.js  014de572 → bb6aa754
- `core` execute.runtime-DRmvah87.js  2cb9b0e9 → cc425ab5
- `feishu` dist/monitor.account-WFdlCDhR.js  1058bb83 → 7bcef043

**这期间合入 dev 的 PR**（8 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #807 fix(feishu): release the chat lane for messages queued behind active work
- #804 fix(core): a /vcc turn that only echoes its sessions_yield status stays silent
- #808 v-storage: make the 2026-12-14 storage moves permanent rules（存储脚本，不在这次 Gateway 发版里）
- #806 docs: record the 2026.12.14 memory-guard release
- #805 distro: 车脉 12-14 防护（网关内存上限、重任务规则、allowBots、去掉 owner 模式）（distro，不在 V 上）
- #803 fix(v-token-dashboard): 夜班读数改用内存临时表（#802 的真正根因）
- #802 fix(v-token-dashboard): 夜班数据读失败不再让整轮采集作废
- #794 docs(neon-acp): follow-up — explicitly backgrounded commands are not closed out

## gpt63-billing-20261212

上线：2026-12-12 12:00 CST（11:58:26 停服，12:00:41 `[gateway] ready`）。用 `v-self-restart --while-stopped` 在停机窗口里把预先改好的两份配置一次性替换进去（`/opt/v-release-backups/gpt63-billing-20261212/swap.sh`，替换前核对线上配置哈希）。上次是干净退出，完整性检查 8/8 沿用、33 ms。

**摘要**：Tianyi 12-12 批准「可以合入 上线吧 做好验收」。

- #796：`/astra` 改指 GPT-6.3 Astra（`openai/gpt-6.3-astra`）。defaults、makaron、v-codex、hy-codex 四处全部走 Codex（high）；6.2 保留为 `/astra62`，runtime 不变。Codex 客户端 0.169.1 → 0.177.3（`/opt/codex-0.177.3-v`，旧目录保留），因为 0.169.1 的模型目录里没有 6.3，OpenAI 会回 model_not_found，回合会卡住。这些都是配置和客户端改动，不在下面的文件清单里。
- #797：key 余额不足（402）时，挂起会话不再整库读 makaron 的会话（V 12-12 01:22 主线程停顿 107 s）。

**共享 VLab 验收**（2026-12-12 11:16–11:28，lease release-gpt63-billing-20261212）：
- #797 字节走 package/stage/deploy/accept。在 V 现状配置下，共享 Gateway 临时接回环 402 provider，`infer model run --gateway` 跑 3 次：402 到报错 134/54/48 ms，402 之后 /healthz 最长 0.43 s。
- #796 配置事务和 Codex 0.177.3 叠在同一份字节上：/astra（short-v、makaron、v-codex）是 6.3、走 codex、调工具并回复；/astra62、/vcodex、/vds 通过。详见 `docs/gpt63-astra-20261212.md`。

**上线后在 V 测试群 oc_260a… 验收**（Tianyi 本人身份发的消息，makaron agent）：
- `/astra` → sessionInfo gpt-6.3-astra / codex；调用 bash 回复 `VM-8-2-ubuntu 12:02:12 ASTRA63-OK`，发到回 22 s。
- `/astra62` → gpt-6.2-astra / codex；`/vcodex` → gpt-6.2-sol / codex（调用 bash）；`/vds` → vds-deepseek-flash / codex（调用 bash）；`/deepseek` → deepseek-flash / vlab-worker，群已切回 /deepseek。
- Codex app-server 进程全部是 `/opt/codex-0.177.3-v`，没有 0.169.1；两份配置 `gpt63-astra-alias.mjs verify` 通过；V 上 `session-CEfQoC2g.js` = 3db19e39，与 dev 一致。
- v-self-restart：settled 时 workers 2/2、streams 4/4；Cannot reap / model_not_found 均为 0。

回滚：v-self-restart 自己的配置备份（`*.bak-self-restart-20261212-115753-8329`）+ `promote-to-v.mjs --undo`；只回退别名：两份配置跑 `gpt63-astra-alias.mjs revert`（热生效，Codex 客户端可留在 0.177.3）。

相对上一版 `neon-acp-20261211`：1 个文件变化。

**经 VLab 发版 `gpt63-billing-20261212`**（release-gpt63-billing-20261212，dev `cbc05afd`）
- `core` session-CEfQoC2g.js  a7ff4af4 → 3db19e39

**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #798 fix(v): agent 命令的子进程不再漏出 agent-shell（12/12 10:08/10:11 冻结 40 s/93 s）（sidecar，由另一个会话单独上线，不在这次 Gateway 发版里）
- #797 fix(core): key 没钱时 Gateway 不再整库读会话（12/12 01:22 停顿 107 s）
- #796 feat(models): /astra → GPT-6.3 Astra，全部走 Codex（/astra62 回退，Codex 0.177.3）
- #795 fix(vlab): package captured dist/ sources from captured-store (unblocks sync-vlab-from-v)
- #793 release: capture + CHANGELOG for V neon-acp-20261211 (#791, #716)

## neon-acp-20261211

上线：2026-12-11 23:09 CST（v-antigravity 由 `apps/v-antigravity/install.sh` 在 v-self-restart 停机窗口里装入，`--while-stopped`，旧目录备份在 `/opt/v-release-backups/v-antigravity-before-neon-acp-20261211`。重启前核对语音：22:45–22:54 有一通语音在调工具，等它连续 10 分钟没有调用后才开始。先停 nightshift-workboard 和 memory-snapshot 定时器；v-self-restart 20261211-230513-8002：等空闲 2 s，23:05:51 停机，23:09:40 ready（226 s），settled 17 s，stream 4/4、worker 2/2、postChecks 全 0；两个单元 23:15:52 恢复，夜班 23:17 接上）  ·  tag `neon-acp-20261211`

**摘要**：Tianyi 12-11 21:5x 批准「791和716上线」。

- #791（v-antigravity，不在捕获组件表里，所以下面没有它的文件）：/neon 改走 `agy acp`。用户在任务进行中插话，模型在下一步就能读到，同一轮里处理，不再等整轮答完；插话轮也不再在 120 s 时被杀。插件 6 个文件换成 dev e177b8bc 的字节（runtime.js 86fe387d…，backend.js 844e3c26…，openclaw.plugin.json 51ec9fa0…）。
- #716：只合了文档。它建议的 worker 池配置（minWorkers 2、warmSpareWorkers 0、maxWorkers 24 不动，心跳用 /vds）此前已经在 V 上生效。这次核对：主配置和 worker 配置两份都是这几个值，重启后 2 个 worker ready。夜班派卡按 maxWorkers 算名额，24 没变。
- 这一版第一次捕获 `v-map-cards` 和 `v-map`。V 12-08 手工装了它们，#769 把它们纳入组件表后，parity 因为 VLab 没有 v-map-cards 的外壳文件而报 DIVERGED。这份捕获用于 `sync-vlab-from-v`。两份捕获里各 rev 的源码按 skill v-map-maintainer 由 V 自己提 PR。

**共享 VLab 验收**（2026-12-11 22:01–22:08，lease release-neon-acp-20261211）：
- 装法：插件按 V 的安装路径手装，VLab 两份配置的 minWorkers 5→2（maxWorkers 15 不动），22:01:56 就绪。
- 通过的项：/vds 普通回复；/neon 命令；/neon 普通回复 11 s，`agy acp` 常驻；shell；看图；memory_search（工具调到了，但 VLab 的 embedding key 无效，/vds 也同样报错）；/deepseek 的 worker 回合；`vlab.workers.roll` 后 2 个新 worker 10 s 内 ready。
- 没测的项：插话和后台命令。VLab 的 agy 账号报 Individual quota reached，要 36 h 后重置。这两项的依据是同字节的 candidate（docs/neon-acp-20261211.md）和下面的线上实测。

**上线后在 V 测试群 oc_260a… 验收**（Tianyi 本人身份发的消息）：
- /neon 普通回复：12 s，`transport=acp`，`session/resume` 接上了旧会话。
- 中途插话：sleep 45 在 23:18:45 开始，23:18:52 插话，23:19:00 执行了插话要求的命令，sleep 到 23:19:29 才结束。回复「MAIN-DONE-B STEER_DONE_B」，prompts=2，全程一个 agy 进程。
- /deepseek 普通回复 2 s，走 worker。worker 2/2，23:10 之后 liveness warning 为 0。
- 已知问题（跟进）：模型显式用后台方式起的命令（`sleep 1200`），agy 没等它结束就返回了 prompt。回合 21.6 s 正常结束，但插件没有收尾，命令跑满 20 分钟，回复里也没有说明。前台命令超时后转后台的那条路径（candidate 测的）会收尾。这次命令结束后下一轮 /neon 9 s 正常，没有出现卡住或多余的消息。

相对上一版 `cron-neon-create-20261210`：0 个文件变化。

**首次纳入存档的组件**（上一版没有它的存档，不逐个列出）：v-map-cards（36 个文件，整目录存档）、v-map（17 个文件，整目录存档）

**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #716 docs: V 的 worker 池只剩内部流量，建议 minWorkers 5→2
- #791 feat(v-antigravity): run /neon on agy acp so a steer lands mid-task
- #769 release: V 自己能换 rev 的组件（selfRev）：v-map-cards 和地图节点发布根纳入发布工具链
- #779 distro: 双 Agent（V_DUAL_AGENT=1）：同一飞书应用，员工版非 root，管理版单向可见（车脉 超级小顾/小顾）
- #789 release: capture + CHANGELOG for V cron-neon-create-20261210 (#785 #787 #788)

---
## cron-neon-create-20261210

上线：2026-12-10 23:21 CST（promote-to-v 22:50 装入并 align aligned；v-antigravity 22:36 用 `apps/v-antigravity/install.sh` 装入，旧目录备份在 `/opt/v-release-backups/v-antigravity-before-cron-neon-create-20261210`。先停 nightshift-workboard 和 memory-snapshot 定时器，v-self-restart 20261210-231711-fc01：等空闲 19 s，23:18:01 停机，23:21:10 ready（191 s），settled 13 s，stream 4/4、worker 2/2、postChecks 全 0；23:21:33 恢复两个单元，夜班 23:24 恢复派卡）  ·  tag `cron-neon-create-20261210`

**摘要**：Tianyi 12-10 批准 #785、#787、#788 合并一次上线。

- #785：sessions.create 在提交前做授权检查时，不再全表读 makaron（此前 V 冻结过 68 s 和 59.7 s）。
- #787（v-antigravity，不在捕获的 9 个根目录里，所以下面的文件列表没有它）：/neon 的后台命令不再让整轮被判成卡死。runtime.js 和 openclaw.plugin.json 换成 dev f2e9cd59 的字节。
- #788：定时任务（X @ 监听）和语音开的任务房间，和从飞书群开的一样。房间里显示「来自 X」「来自语音」，结果交回发起的聊天。

**上线后在 V 上验收**：
- #785：
  - V 上字节是 421bbe87…，含 `warm-exact-in-transaction-v1`，环境变量里没有关闭开关。
  - 测试群 oc_260a… 让 /neon 用 sessions_spawn 开一个可见子会话，sessions.create 用了 231 ms。
  - 文件日志里 23:24–23:26 没有 ≥1 s 的 slow hold，也没有 appendTranscriptEvent 调用方；最后一条是 23:23:21 启动时加载任务登记。
  - 库里子会话的 spawnedBy 指向测试群。
- #787：同一轮 /neon（gemini-4-neon）正常回复了子会话的 key。
- #788：
  - 测试群 /deepseek 用 sessions_send 交给子会话 #X8PC，结果 RELAY_OK_788_DS 交回本群。
  - Tianyi 23:30 在 X 上真实 @ 了一次。新房间「V｜调研 Midjourney v9 接入｜1210」第一条是「来自「V｜X @回复｜1109」的请求 #8CCA，来自 X」。23:35 结果交回 X 群，V 在那里核对并做了报告。
- 已知问题，不是这次引入的：在 /neon 会话里收子会话回报或中继结果时，core 以 disableTools 唤醒，而 antigravity 声明 nativeToolMode always-on，于是抛出「cannot run with tools disabled」，群里显示「任务未完成」。prepare.runtime 和 backend.js 这次都没改动，单独跟进。

相对上一版 `search-progress-20261210`：7 个文件变化。

**经 VLab 发版 `release-20261210-cron-neon-create`**（taskroom-relay-cron-voice，dev `f2e9cd59`）
> 验收：shared VLab 2026-12-10 22:18-22:33 CST, dev f2e9cd59 (#785 #787 #788): 2 core dist + 5 v-session-relay files via stage; v-antigravity runtime.js/openclaw.plugin.json hand-installed at the V install path (backup /var/tmp/v-antigravity-backup-20261210-cron-neon-create). Gateway 3284731->3561981, 38 plugins, v-session-relay 2.0 started with new code (markers relay-cron-requester-v1, warm-exact-in-tra…
- `core` session-utils-store-Dlphca2N.js  d3380fa5 → 421bbe87
- `core` sessions-spawn-tool-1FQMTkIo.js  ba127bab → 5fd99377
- `session-relay` core/copy.js  af1644a8 → 969e595f
- `session-relay` core/engine.js  670bdcc7 → decb10a1
- `session-relay` core/host.js  a2c4a8d7 → 409cc1c7
- `session-relay` core/labels.js  1a894af3 → 5c5b38c0
- `session-relay` core/requests.js  46d8abe4 → c81edc87

**这期间合入 dev 的 PR**（6 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #785 sessions.create 提交前授权检查不再全表读 makaron（V 冻结 68 s / 59.7 s）
- #787 fix(v-antigravity): /neon 后台命令不再把整轮判成卡死
- #788 feat(session-relay): cron and voice requests open task rooms like a Feishu chat (来自 X / 来自语音)
- #786 哨兵：Codex 插件自带 MCP 时自动移走并结束进程，再通知
- #784 夜班误控电视：事故记录 + 哨兵检查 Codex 插件自带 MCP
- #783 release: capture + CHANGELOG for V search-progress-20261210 (#780 #782)

## search-progress-20261210

上线：2026-12-10 13:04 CST（promote-to-v 12:58 装入并 align ALIGNED；先停 nightshift-workboard 和 memory-snapshot 定时器，v-self-restart 20261210-125930-037d：等夜班 cron 回合跑完空闲 112 s，13:01:53 停，13:04:49 就绪，用时 176 s，worker 2/2，stream 4/4）  ·  tag `search-progress-20261210`

**摘要**：Tianyi 12-10 批准 #780 和 #782 一起上。

- #780：sessions_search 原先对 makaron 的 4.2 万会话每 200 个 key 调一次 sessions.search，约 200 次主线程调用，每次搜索要 18–36 s。现在每个 agent 只调一次。
- #782：/vcc（claude-cli）和 /neon（antigravity-cli）的系统提示补上 embedded runtime 那句「多步骤工作时维护进度卡」，飞书卡片的工作清单从此对这两个 harness 也生效。上线前 30 天，这两个 harness 的复杂会话里只有 4/183 和 1/23 有清单。

**上线后在 V 测试群 oc_260a… 验收**（Tianyi 本人身份发的消息）：
- /neon 三步任务：清单 3 步实时更新；sessions_search 端到端 8.3 s，其中只有一次 sessions.search，耗时 1.28 s。这一轮的提示里明确要求了用进度卡。
- /vcc 第 1 轮三件小事：没有用清单；sessions.search 一次，1.1 s；整轮 20 s。
- /vcc 第 2 轮六步任务，提示里没提清单：模型自己建了 6 步清单并更新 2 次。
- 夜班因停机前被主动停掉，12:59–13:11 停摆，13:13:53 起恢复派卡。

相对上一版 `node-mcp-recovery-20261207`：4 个文件变化。

**经 VLab 发版 `release-20261210-search-progress`**（monitor-v-release-20261210，dev `c03eeae2`）
> 验收：shared VLab 2026-12-10 12:46 CST: real makaron turn (deepseek/deepseek-flash, run vlab-dev-1796878006482, status ok, 10.2 s total) called sessions_search query 飞书 limit 5 -> 5 results, no error; Gateway log shows exactly one sessions.search (169 ms) for the whole tool call (was ~210 calls before #780); markers sessions-search-one-call-v1 and cli-progress-card-prompt-v1 present in deployed dist; pr…
- `core` openclaw-tools-BODVdJQD.js  080bd757 → 9b4edd18
- `core` prepare.runtime-D3AbdIWf.js  58b970b3 → 76aaac7c
- `core` session-transcript-search-pRB2YScP.js  649662cd → 9312446c
- `core` src-B9mb84px.js  b082258b → 0b41c84f

**这期间合入 dev 的 PR**（13 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #782 /vcc、/neon 提示模型维护工作清单（cli-progress-card-prompt-v1）
- #780 sessions_search：每个 agent 一次 sessions.search（V 上 18–36 s → 预计 3–4 s）
- #778 docs(distro): 安装包更新流程 RELEASING.md
- #777 docs: record the no-restart card update on V (cards f5ccf275); candidate taps 「打车过去」
- #776 v-map cards: call / ride there / navigate on every place; copyable address; no 「选这家」
- #775 docs: v-map no-restart updates on V (relay c7d0946d, v_map 0714592e, cards ef9f37ea)
- #774 v-map: V 默认发目的地卡片（v_map 结果末尾一行提示，零重启）
- #772 docs(distro): 正式版 2026.12.08-agent-root.2 发布与验收记录
- #770 fix(distro): 升级数据比对挪到网关启动前，Agent 后台写工作区不再触发回滚（车脉 12-08）
- #771 docs: 记录已在 V 上线的变更：地图卡片 v-map-cards（2026-12-08）
- #766 v-map: V 自己更新地图工具 + 结构化数据 + 地图卡片/目的地卡片
- #767 fix(promote-to-v): new files get the owner of their nearest existing ancestor, not the packing Mac's uid
- #768 release: capture + CHANGELOG for V node-mcp-recovery-20261207 (#755 #756 #760 #762 #765)

## node-mcp-recovery-20261207

上线：2026-12-07 22:21 CST（promote-to-v 22:05–22:18 装入并 align ALIGNED；v-self-restart 20261207-221831-0512：22:18:35 停，停机时写守卫配置，22:21:08 就绪，用时 151 s，worker 2/2）。守卫插件因属主是 uid 501 被拒绝加载，改成 root 后再重启一次（20261207-223608-2824：22:36:28 停，22:38:29 就绪，用时 121 s）才生效。属主问题的修复见 #767  ·  tag `node-mcp-recovery-20261207`

**摘要**：#765 修了 12-07 19:07 起的崩溃循环：重启后的恢复流程会把 makaron 全部 4 万个会话逐条读出（约 30 GB），卡住主线程 4 分钟以上，12 GB 堆就 OOM。修复后只读候选行；V 规模实测每步从 8.5 s 降到 2–4 ms（candidate-40ac24bc）。同一次还上了：#762 sessions.list 只读用得上的行；#755/#756 看板列表分页，主线程不再整块拼看板；#760 节点 MCP 工具加本人守卫（策略：`v_map` 所有人可用，`at`/`details` 只允许 tools.invoke 直调传入，其余节点工具只给本人用）。上线后在 V 上开了地图节点 `v-map-node.service`（#761，工具 `v_map`），以后地图开关只重启这个节点，不动 Gateway。20:10 那次冻结后 worker 池一直是 0，这次重启后重建为 2。

相对上一版 `release-20261206-db91-bounded`：53 个文件变化。

**首次纳入存档的组件**（上一版没有它的存档，不逐个列出）：node-tool-guard（4 个文件，整目录存档）

**经 VLab 发版 `release-20261207-node-mcp-tonight`**（node-mcp-760，dev `932eec8f`）
> 验收：共享 VLab 2026-12-07 19:36 CST，dev 932eec8f（#755 #756 #760 #762，54 文件，artifact 7f527f27）。deploy pid 598053→1382212，5 workers ready；vlab.mjs test 回合 ok（deepseek/vds-deepseek-flash）；sessions.list limit200 200 行 4.4 s（含 SSH）。合并预检 candidate-12ca9e89（#755+#756+#760 文件，一次重启激活守卫 A0–A3、T1–T7 通过）；非本人 v_map candidate-9b7965a4（群里非 owner 拿到高德结果，模型带 at 被拒）。守卫配置激活（第二次受控重启）与飞书演示在 accept 之后做：accept 断言 configSha，配置一…
- `core` combined-store-gateway-BwDhjbIt.js  06cedb0d → 664a9340
- `core` control-ui-DhD7PO_6.js  22d45d69 → c036df16
- `core` control-ui/asset-manifest.json  63fdae94 → edab6fd0
- `core` mcp-http-BL3X6y4w.js  c10aece4 → 715f6d64
- `core` message-handler-D549zpG2.js  27239f8d → 700a4593
- `core` openclaw-tools-BODVdJQD.js  693e19be → 080bd757
- `core` runtime-api-1CCazqtv.js  5a7bec4f → ec8d7bdc
- `core` sessions-read-C6mAMxyQ.js  496c3f4c → fa5eb08b
- `core` v-session-entries-matching.mjs  6deffe62 → 009294ec
- `core` control-ui/assets/card-listing-6mZZeBpw.js  — → b59d2427
- `core` control-ui/assets/card-listing-6mZZeBpw.js.br  — → 92b74d9b
- `core` control-ui/assets/card-listing-6mZZeBpw.js.gz  — → 26d8fb0a
- `core` control-ui/assets/control-ui-core-C8UJuQ1a.js  — → 3f03fa7a
- `core` control-ui/assets/control-ui-core-C8UJuQ1a.js.br  — → 721bf968
- `core` control-ui/assets/control-ui-core-C8UJuQ1a.js.gz  — → c381a795
- `core` control-ui/assets/control-ui-core-DrJn59iq.js  — → 298e821a
- `core` control-ui/assets/control-ui-core-DrJn59iq.js.br  — → e7a1e059
- `core` control-ui/assets/control-ui-core-DrJn59iq.js.gz  — → 7f3dbaf4
- `core` control-ui/assets/mutations-DM2Hh4YI.js  — → badb57c0
- `core` control-ui/assets/mutations-DM2Hh4YI.js.br  — → 63a25898
- `core` control-ui/assets/mutations-DM2Hh4YI.js.gz  — → ebe4a466
- `core` control-ui/assets/view-card-BLVitEHX.js  — → 936fcbd3
- `core` control-ui/assets/view-card-BLVitEHX.js.br  — → 55a302c1
- `core` control-ui/assets/view-card-BLVitEHX.js.gz  — → 6afb914f
- `core` control-ui/assets/view-card-DbG-78_W.css  — → 11cacd87
- `core` control-ui/assets/view-card-DbG-78_W.css.br  — → d3f7abbf
- `core` control-ui/assets/view-card-DbG-78_W.css.gz  — → 7b3854c9
- `core` control-ui/assets/workboard-CkuJbUHE.js  — → 60bf76ae
- `core` control-ui/assets/workboard-CkuJbUHE.js.br  — → 1758e1ed
- `core` control-ui/assets/workboard-CkuJbUHE.js.gz  — → 8b737855
- `core` control-ui/assets/workboard-card-DZA8ONf0.js  — → 78725488
- `core` control-ui/assets/workboard-card-DZA8ONf0.js.br  — → 0e77fbda
- `core` control-ui/assets/workboard-card-DZA8ONf0.js.gz  — → 8d36daab
- `core` control-ui/assets/workboard-card-chip.runtime-BC2GGRZw.js  — → cc97a5d6
- `core` control-ui/assets/workboard-card-chip.runtime-BC2GGRZw.js.br  — → 42d65c5b
- `core` control-ui/assets/workboard-card-chip.runtime-BC2GGRZw.js.gz  — → 923d9420
- `core` control-ui/assets/workboard-mini-VQWsBNKn.js  — → 380b6c02
- `core` control-ui/assets/workboard-mini-VQWsBNKn.js.br  — → 4ba13245
- `core` control-ui/assets/workboard-mini-VQWsBNKn.js.gz  — → d675b35b
- `core` control-ui/assets/workboard-page-CHa7UPE9.js  — → 6558eaae
- `core` control-ui/assets/workboard-page-CHa7UPE9.js.br  — → 2cc12c4a
- `core` control-ui/assets/workboard-page-CHa7UPE9.js.gz  — → d01db319
- `core` control-ui/assets/workboard-widget-CMs1-djf.js  — → 4bc9c550
- `core` control-ui/assets/workboard-widget-CMs1-djf.js.br  — → e2e7a282
- `core` control-ui/assets/workboard-widget-CMs1-djf.js.gz  — → c1298d8e
- `core` control-ui/module-overlay.json  — → ba0b0352
- `worker` index.mjs  9619b65f → 96e78ff9
- `worker` worker-pool.mjs  dcfc36ff → 2a82bc5d
- `worker` worker.mjs  f90826ec → b62e8b8d
- `worker` node-plugin-tool-sync.mjs  — → a0bada1d

**经 VLab 发版 `release-20261207-node-mcp-recovery`**（node-mcp-760，dev `d242b7e2`）
> 验收：共享 VLab 2026-12-07 21:42–21:48 CST，dev d242b7e2（#755 #756 #760 #762 + #765 重启恢复修复，57 文件，artifact 5017e706；其中 54 个与已验收的 release-20261207-node-mcp-tonight 逐字节相同）。先按 undo 逐字节恢复守卫配置并 rollback A（pid 1383839→1738422→1743086），再 deploy C（pid 1743086→1747677）。线上修复文件 session-accessor 1e8c641d、recovery-store 717854be、marking 28d99bb3。vlab.mjs test 冒烟回合 ok（deepseek/vds-deepseek-flash，15 s）。修复在 V 规模下的耗时见 candi…
- `core` main-session-recovery-store-CPOjGERP.js  3f1860af → 717854be
- `core` main-session-restart-recovery-marking-UVOGOCs7.js  a243c372 → 28d99bb3
- `core` session-accessor-K0XuW6ln.js  923a9cd7 → 1e8c641d

**这期间合入 dev 的 PR**（10 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #765 fix(recovery): restart-recovery alias scans read only candidate rows (recovery-alias-narrow-v1)
- #761 v-map: one Amap tool (find/locate/route) for text V and voice V, hot-swap shell; Shanghai relay serves both
- #764 fix(vlab-shared): stage 可以放 Control UI 的静态资源（css、br/gz 预压缩件）
- #762 fix(sessions.list): 只读用得上的行、合并排队读取、调用方离开就停（12-06 22:04 卡 72 s）
- #760 不重启 Gateway 上新工具：节点 MCP + 本人守卫（VLab 验证，不合入）
- #756 fix(control-ui): page the workboard listing (module overlay on V's Control UI)
- #759 docs(distro): 正式版 2026.12.07-agent-root.1 验收记录
- #755 fix(workboard): workboard.cards.list 不再在主线程拼整块看板（12/06 Gateway 冻结 49 s）
- #758 feat(distro): Agent 在自己机器上有 root、用 v-self-restart 重启自己，同 V（车脉）
- #754 release: capture + CHANGELOG for 12-03 night, 12-06 lifecycle-neon, 12-06 db91-bounded

---
## release-20261206-db91-bounded

上线：2026-12-06 18:37 CST（promote-to-v 18:35 装入并 align ALIGNED；v-self-restart 18:35:35 提交，18:36:07 停、18:36:08 起、18:37:44 就绪，carry 8/8 preflight 111 ms，worker 2/2）  ·  tag `release-20261206-db91-bounded`

**摘要**：#749 让 makaron（59 GB）不再每次重启后整库重读：干净重启时，启动后的后台 verifier 对 8 个库都记 `deferred: its full check is still current`，不再花 28–71 分钟复查；崩溃后对 ≥1 GiB 的库有界放行、后台补检，不再把 Gateway 挡在门外 20–60 分钟（12/03 夜停机 1 小时 46 分钟的直接原因）。同一次重启装上 #753：/neon 空闲 agy 进程保留 60 分钟（原 10 分钟），插件 `extensions/v-antigravity/runtime.js` 手装（不在捕获组件表里，备份在 V `/home/openclaw/neon-staging-20261206/v-antigravity.bak-e15ff3fb`），VLab 空闲 12.5 分钟后复用同一进程、首字 8.5 s。

相对上一版 `release-20261206-lifecycle-neon`：5 个文件变化。

**经 VLab 发版 `release-20261206-db91-bounded`**（monitor-v-production-b976c1bb，dev `2ab928ea`）
> 验收：共享 VLab 2026-12-06 11:39–11:57 CST，dev 2ab928ea（#749，5 个 db91 dist）。干净重启：carry 8/8 preflight 72 ms、40 s ready；启动后 verifier 对 8 库 deferred: its full check is still current（不再重读）。kill -9 模拟崩溃：systemd 15 s 后拉起，bounded crash admission: makaron, v-codex（≥1 GiB 有界放行），6 个小库全检，preflight 5.4 s，38 s ready；verifier 11:51 起后台补 makaron 欠检。/deepseek 回合 ok，sessions.delete ok。
- `core` openclaw-database-verify-a3Yme38Y.js  bace8934 → c814e760
- `core` db91-integrity-bootstrap.mjs  f3c12078 → dc753d18
- `core` db91-integrity-gate.mjs  8e82bad0 → b88ee9bb
- `core` db91-read-ahead.mjs  9d6cc4d8 → 556663fc
- `core` db91-restart-carry.mjs  fe54e3fe → bbc8e932

---
## release-20261206-lifecycle-neon

上线：2026-12-06 11:22 CST（promote-to-v 11:1x 装入；v-self-restart 11:20:57 起、11:22:44 就绪，carry 8/8，停机 1 分 48 秒）  ·  tag `release-20261206-lifecycle-neon`

**摘要**：#751 让删除会话和 `/new` 的写事务不再整表读 FTS 和计数——12/04、12/05 的 34/44/41 s 冻结都出在 cron-reaper 删除这条路径。#750 给 /neon（Antigravity CLI）加 MCP 代理，把 112–125 个工具的声明压到 5 万字符以内，凭证卡、记忆检索等都能用；插件 6 文件手装在 `extensions/v-antigravity/`。同期 #752 修复 #750+#751 合入后 dev CI 的目录计数。

相对上一版 `release-20261203-night`：5 个文件变化。

**经 VLab 发版 `release-20261206-lifecycle-neon`**（monitor-v-production-b976c1bb，dev `08053397`）
> 验收：共享 VLab 2026-12-06 10:51–10:53 CST，dev 08053397（#750 #751）：#751 5 个 dist + #750 v-antigravity 插件 6 文件（手装，同 V 安装路径）。/neon：tool declarations 125 tools 49983/50000 chars；VLab 压测 21 群 secrets 工具调用成功、secret entry lifecycle delivered（凭证录入卡发出）。sessions.delete 测试会话 2.9 s、/new 重置 3 s，期间无 >1 s slow SQLite hold、无 liveness 延迟。
- `core` cleanup-service-CHVXsp6n.js  60bc0044 → 5857f38b
- `core` session-accessor-K0XuW6ln.js  64b40f9c → 923a9cd7
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  c06721d5 → 1851e8ae
- `core` session-transcript-index-9itOio9h.js  7d14a3c0 → bcabcef1
- `core` sessions-eI69vxPt.js  857f9ba9 → f4e01df7

---
## release-20261203-night

上线：2026-12-04 01:36 CST（promote-to-v 12-03 23:4x 装入；23:50 v-self-restart 停机后被 memory-snapshot 定时器拉起读到半写配置、非干净退出，01:11 重启全检 23 分钟后 01:36 就绪；见下）  ·  tag `release-20261203-night`

**摘要**：#744 cron-reaper 删除过期会话不再卡主线程 33–48 s；#746 Workboard 每 10 分钟巡检的后台线程失败时不再退回主线程读整库（12/03 14:40 那次 76 s 冻结）；#626 系统提示首句改为「You are V, Tianyi's personal agent.」；#745、#739 只改上线脚本和比对工具。**事故**：这次重启停了约 1 小时 46 分钟（12/03 23:50–12/04 01:36）——停机窗口里写配置 31 s，`openclaw-gateway-memory-snapshot` 以 `Requires=` 把 Gateway 拉起、读到半写配置退出，导致非干净退出→8 库全检；之后单元已改为 `Requisite=`（V 上 2026-12-04，备份 `.bak-20261204-requires`），重启守则写入 V 的记忆。/neon 配置在事故中回滚，12-06 随 lifecycle-neon 一起上线。

相对上一版 `feishu-phone-tab-applink-20261202`：6 个文件变化。

**经 VLab 发版 `release-20261203-night`**（monitor-v-production-b976c1bb，dev `c7727aab`）
> 验收：共享 VLab 2026-12-03 22:20–22:23 CST，dev c7727aab（#626 #744 #745 #746 #739）6 个 dist 文件，/neon 配置已在（configSha 7627310b，gemini-neon-alias 8 项）。/neon antigravity-cli gemini-4-neon shell 工具回合 25 s 回复 VM-0-4-ubuntu；/deepseek v4-flash exec 回合 5.5 s 回复 22:21；sessions.list lifecycleOnly（#746 巡检路径）2.9 s 正常返回 336 条，日志无 reading on the main thread、无 liveness 延迟；sessions.delete 两次 1.8/2.7 s，无删除持锁 >1 s（唯一 1.5 s 为启…
- `core` combined-store-gateway-BwDhjbIt.js  f229061c → 06cedb0d
- `core` service-CzmmKrEg.js  b9b76fc0 → 81bb9a68
- `core` session-accessor.sqlite-entry-store-VfW3gyuj.js  6aa9f488 → d989625c
- `core` sessions-read-C6mAMxyQ.js  25d353a3 → 496c3f4c
- `core` system-prompt-params-B645JcX8.js  24d19663 → 83c2a8e1
- `core` v-session-entries-matching.mjs  3e5671e2 → 6deffe62

---
## feishu-phone-tab-applink-20261202

上线：2026-12-02 01:34 CST（promote-to-v 01:31 装入；v-self-restart 01:31:56 提交，V 空闲 2 s 后 01:32:34 停、01:34:20 就绪、01:34:40 稳定，Gateway pid 1098187 → 1125741；密钥解析到起 HTTP 57 s）  ·  tag `feishu-phone-tab-applink-20261202`

**摘要**：#729 让飞书私聊里的「📞 打给 V」标签和群菜单一样，经 sidebar-semi AppLink 从右侧打开、不再内嵌（`is_built_in:false`）：Mac 飞书的内嵌会话标签没有 JSSDK、拿不到麦克风。Tianyi 12-01 在 Mac 和 iPhone 飞书真机验收。已有私聊标签在用户下次进入私聊或发消息时就地迁移（保留 tab_id），没有跑全量迁移脚本。同期 #730 修复 #723 合入后 dev CI 的目录计数（442 → 443）。

相对上一版 `memory-path-keyword-20261202`：1 个文件变化。

**经 VLab 发版 `feishu-phone-tab-applink-20261202`**（monitor-v-production-70a57a，dev `54018c47`）
> 验收：Shared VLab: Feishu v-feishu-phone-tabs.mjs sha256 ee7d94d9… loaded after deploy, Gateway ready (01:23:52), no Feishu/import errors. Deployed module exercised in place (ensurePhoneTab, fake Feishu API, new p2p tab): status verified, created, tab_config.is_built_in=false, url = applink sidebar-semi. PR #729: feishu-phone-tabs 20/20, private-conversations 4/4; Tianyi real-device acceptance 2026-12-0…
- `feishu` dist/v-feishu-phone-tabs.mjs  9544191e → ee7d94d9

**这期间合入 dev 的 PR**（2 个）：
- #729 fix(feishu): private-chat phone tab opens like the group menu
- #730 test(platform): 目录测试文件数改为 443（#723 合入后 dev CI 变红）

---
## memory-path-keyword-20261202

上线：2026-12-02 01:17 CST（promote-to-v 01:10 装入；v-self-restart 01:10 提交，空闲门等 cron「F44实发链接与逐片数据回收」和 1 条群消息 211 s，01:14:54 停、01:17:09 就绪、01:17:34 稳定，Gateway pid 1697086 → 1098187；同一次停机把 plugins.load.paths 里的 v-voice-gpt-live 改指语音发布 `gpt-live-ef406fdd…`）  ·  tag `memory-path-keyword-20261202`

**摘要**：#723 修每晚 22:00「Memory 整理」cron 造成的 Gateway 主线程 15–17 s 停顿：memory-core 的路径关键词检索原来先把每个命中路径 join 到第一个 chunk 再 LIMIT，查询含 `memory` 时把 4.8 万行（每行约 66 KB embedding）整表冷读；改为先在路径索引里排序，再按序取 chunk，凑满即停，结果和顺序不变（candidate-803d9fd1 108/108 一致，含 memory 的冷态查询 10.9–11.7 s → 2.6–3.5 s）。同一次重启上线 GPT Live 1.1 直接向 Gateway 取 ChatGPT 登录（`voice.product.gpt-live-auth`），语音服务改 `VOICE_GPT_LIVE_AUTH=gateway`、去掉拷贝的登录文件，两通合成电话无 401；委派任务提示词带上 `VOICE_MEDIA_ACCOUNT_POLICY`（语音生成的媒体走当前会话的 Makaron 账号）。启动阶段密钥解析到起 HTTP 空等 83 s（上次 64 s），原因未查。

相对上一版 `knn-late-join-20261201`：1 个文件变化。

**经 VLab 发版 `memory-path-keyword-20261202`**（monitor-v-production-70a57a，dev `998afb11`）
> 验收：Shared VLab: manager-runtime.js sha256 5b06b1ed… loaded after deploy, Gateway ready, no new errors. Functional: candidate-803d9fd1 (same bytes, shared VLab index 32,174 chunks) 108/108 runs identical ids+scores, cold memory-keyword queries 10.9-11.7 s -> 2.6-3.5 s, plain queries unchanged. Shared-Gateway memory_search tool turn (vlab-dev-1796144384924) could not reach the keyword path: shared VLab…
- `core` extensions/memory-core/manager-runtime.js  97812535 → 5b06b1ed

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #723 perf(memory): 22:00 Gateway 停顿——路径关键词检索只回表保留的路径
- #726 V Browser 0.5.0 上 V：发布记录（含 12:43 Broker 主机直改补记）、多人隔离 candidate、VLab release 模式（勿合并，待批准）
- #720 v-token-dashboard: 本机采集 + 增量（近实时）+ systemd 定时，V 与安装版共用

---
## knn-late-join-20261201

上线：2026-12-01 11:30 CST（promote-to-v 只换一个文件，未重启 Gateway：主进程只从该模块取 vectorToBlob/isVectorKnnRow，KNN 在每次搜索新起的子进程里跑）  ·  tag `knn-late-join-20261201`

**摘要**：#719 让 memory_search 的 KNN 子进程只回表真正保留的候选。原来按 k = 8 × limit（最多 1,600）把候选整行（每行约 66 KB，在 55.7 GB 的库里大多是冷页）读出来再丢掉 7/8；/vds 一次要 8–20 条，是长尾的主要来源。VLab candidate（同字节）冷态 k=1536 p50 1324 → 791 ms，热态不变，16 个查询结果逐行一致。共享 VLab 的 Gemini key 无效（原有），真实回合走不到 KNN，所以 V 上用 `lab/memory-search-transcript-scan.py` 被动对比上线前后。

相对上一版 `sqlite-chunks-20261201`：1 个文件变化。

**经 VLab 发版 `knn-late-join-20261201`**（monitor-v-production-70a57a，dev `e764ee09`）
> 验收：Shared VLab release knn-late-join-20261201 (PR #719, versa b7d0624182e: KNN child ranks inside vec0 and reads chunk rows in distance order until limit), dev e764ee09, on top of sqlite-chunks-20261201. Gateway pid 599082->881957, statePreserved. Real turn on deepseek-flash completed and called memory_search; shared VLab gemini key is invalid (pre-existing), so the KNN path is not reachable there. K…
- `core` manager-search-knn-NiSMMJUM.js  a9bd4092 → 5ccf89f1

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #719 perf(memory): memory_search 的 KNN 只回表保留的候选（冷态大窗口 −40%）+ 变慢调查

---
## sqlite-chunks-20261201

上线：2026-12-01 03:14 CST（v-self-restart 03:10 提交，等 cron「F44实发链接与逐片数据回收」2 分钟后照常重启；同一次停机写入 #716 建议的 minWorkers 5→2、warmSpareWorkers 0、心跳模型 deepseek/vds-deepseek-flash）  ·  tag `sqlite-chunks-20261201`

**摘要**：#717 修复 11-30 16:51 起 V 会话超过 SQLite 32,766 参数上限后所有整表读会话都报 `too many SQL variables`（Workboard 生命周期同步 459 次全失败、普通 sessions.list 5 次 UNAVAILABLE、#714 worker 也失效）；上线后 0 次。worker 池降到 2 个（每个约 0.5 GB），心跳改走 /vds。本次重启飞书 WS +89 s、ready +105 s，比上次（+52/+76）慢：密钥解析到起 HTTP 之间主线程空闲等待 64 s（上次 30 s），原因待查；ready 后主线程忙 101 s（上次 145 s），孤儿转录标记扫描不再出现，夜班全量快照仍约 39 s（v-nightshift#45）。

相对上一版 `sessions-list-20261201`：1 个文件变化。

**经 VLab 发版 `sqlite-chunks-20261201`**（monitor-v-production-70a57a，dev `c6d157c9`）
> 验收：Shared VLab release sqlite-chunks-20261201 (PR #717, versa 994c05ea3c5: participantRecordsBySessionKey and readSessionEntriesByStatus bind at most 500 keys per statement), dev c6d157c9, on top of sessions-list-20261201. Gateway pid 562381->599082. Real turn on deepseek-flash: sessions_list limit 5 -> 5 rows, exec hostname ok, reply OK_CHUNKS_1201 VM-0-4-ubuntu; 0 "snapshot worker failed"/"too many…
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  42478a61 → 0436dce6

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #717 fix(sessions): 会话超过 32,766 个后整表读全部报 too many SQL variables（Workboard 同步、sessions.list、两个快照 worker）
- #715 release: capture state-cron-20261130 (#710 #711) + sessions-list-20261201 (#714)

## sessions-list-20261201

上线：2026-12-01 01:59 CST（与 state-cron-20261130 同一次重启）  ·  tag `sessions-list-20261201`

**摘要**：#714 普通 sessions.list 的整表读挪到快照 worker（11-30 16:06 一次 `sessions_list` 搜索冻住 V 108 s）。上线后发现这条 worker（含 #614 的 Workboard 巡检）在 V 上自 11-30 16:51 起一直报 `too many SQL variables`（会话 33,665 行超过 SQLite 参数上限 32,766）并回退主线程，所以 V 上暂未生效；修复另开 PR。

相对上一版 `state-cron-20261130`：2 个文件变化。

**经 VLab 发版 `sessions-list-20261201`**（monitor-v-production-70a57a，dev `f2d6793c`）
> 验收：Shared VLab release sessions-list-20261201 (PR #714 sessions.list snapshot worker, versa 2a8b2869974), dev f2d6793c, on top of state-cron-20261130 (#710/#711). Gateway pid 498850->562381, Started 01:36:21.7, Feishu WS +27.6 s, ready 01:37:26.6 (+65 s), no other candidate running. Real turn agent:makaron:explicit:vlab-dev-sessions-list-accept on deepseek-flash: sessions_list {search:康浩源,limit:8,act…
- `core` combined-store-gateway-BwDhjbIt.js  a2c37612 → f229061c
- `core` sessions-read-C6mAMxyQ.js  153342c9 → 25d353a3

## state-cron-20261130

上线：2026-12-01 01:59 CST（11-30 23:3x 装好；和 sessions-list-20261201 同一次重启生效，按 Tianyi 要求不等空闲）  ·  tag `state-cron-20261130`

**摘要**：#710 启动时 state 库不再整库复制、完整性检查每进程只做一次（boot profile：listening 相对 preflight 64.6→38.8 s）；#711 定时任务结果发出后不再报 `payload.mediaUrls is not iterable`（11-19 起 176 次，消息其实已送达，但被记成投递出错、原会话没有镜像）。V 实测（从 Started 算）：飞书 WS +52 s、ready +76 s（上一次 +56/+77）；ready 后主线程又忙 121 s，大头是孤儿转录标记扫描 49 s 和夜班全量快照 30 s。

相对上一版 `plugin-retention-20261129`：2 个文件变化。

**经 VLab 发版 `state-cron-20261130`**（monitor-v-production-70a57a，dev `193d6cc7`）
> 验收：Shared VLab release state-cron-20261130 (PR #710 state startup admission, versa 2d337e75514; PR #711 cron presentation mirror payloads, platform lab/feishu-task-presentation-cron.mjs), dev 193d6cc7, Gateway pid 3143038->498850 at 2026-11-30 23:26 CST, ready 23:29:02 (VLab was running two unrelated candidate A/B jobs at the same time, so restart timing here is not representative; #710 timing eviden…
- `core` openclaw-state-db-Bh3Bq87y.js  0e366560 → 4d3e34c5
- `core` v-feishu-task-presentation-cron.mjs  80071002 → 80c409a0

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #714 perf(gateway): 普通 sessions.list 的整表读挪到 worker 线程（sessions_list 搜索冻住 V 108 秒）
- #711 fix(feishu): 定时任务结果发出后不再报 payload.mediaUrls is not iterable
- #710 perf(gateway): 启动时 state 库不再整库复制，完整性检查只做一次（listening 41→18 s）
- #709 release: capture plugin-retention-20261129 (#707)

## plugin-retention-20261129

上线：2026-11-30 00:21 CST（23:12 装好，00:18 重启生效）  ·  tag `plugin-retention-20261129`

**摘要**：重启后 ready 前后各少一段：placement 孤儿清理不再逐条读 3.2 万个会话（ready 后 41.8 s），夜班卡片和会议桥的子 agent 记录结束 24 h 后自动删掉（只删记录，会话和转录保留）。同一停机窗口里一次性清掉存量：33,392 行运行登记（384 MB）和 14,030 条 Codex 绑定（430 MB），先导出到 `backups/plugin-run-retention-20261130-0018`，可 `--restore`。实测：Started→飞书连上 56 s、→ready 77 s（上一版 76 s / 100 s）；ready 后主线程忙 83 s（上一版 115 s）；清理本身 78 s。Tianyi 原话：「合入上线，然后删」。

相对上一版 `subagent-settled-20261129`：2 个文件变化。

**经 VLab 发版 `plugin-retention-20261129`**（monitor-v-production-70a57a，dev `1d7b0b7e`）
> 验收：Shared VLab release plugin-retention-20261129 (PR #707, dev 1d7b0b7e, versa 59c363e4a1a + 438dc285b59), Gateway pid 2688136->3143038 at 2026-11-29 22:54 CST, ready 22:54:18. Real turn agent:makaron:explicit:vlab-dev-plugin-retention-accept-1795964071 on deepseek-flash: sessions_spawn child (deepseek-flash) -> sessions_yield -> child completion announce woke parent, parent replied SUBAGENT_OK_1129C…
- `core` server-worker-placement-startup-BvPREvpr.js  8e73e9eb → 72d90b4a
- `core` subagent-registry-C24yr_PF.js  4b2d1abc → 0f684d51

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #707 perf: 重启后 ready 后的 115 s 停顿（placement 清理）+ 夜班/会议桥记录不再永久保留
- #708 fix(distro): 首尔演练发现的手册与安装问题
- #706 release: capture subagent-settled-20261129 (#702)

## subagent-settled-20261129

上线：2026-11-29 11:46 CST（promote-to-v 11:4x 装好文件；v-self-restart 11:44:23 提交、2 s 判定空闲，11:44:30 停机，106 s 就绪，11:47:22 settled，workers 5/5、4 条渠道流全在；同次重启按 Tianyi 授权抓了启动 CPU profile）  ·  tag `subagent-settled-20261129`

**摘要**：重启变慢（10/13 约 46 s 到 ready → 11/28 约 160 s）的主因之一：启动时 `activateRestoredRuns` 逐条读 3.37 万条早已结束的子 agent 会话（约 3.4 GB JSON，夜班 Workboard 卡与会议桥 run 都是 cleanup=keep 永不归档），读完什么也不做。#702 跳过这些「不会再处理」的行，其余照旧；`OPENCLAW_V_SUBAGENT_ACTIVATE_SETTLED=0` 可关。源码 versa `9dc9d2c5592`。

V 验收（重启后，profile 目录 `/srv/openclaw-data/disk1/restart-profiles/20261129-114416/`）：
- 启动阶段（相对 preflight）：config 31.8 s、listening 64.6 s、飞书长连接 76.4 s、outcomes 99.9 s、**ready 100.0 s**；outcomes→ready **67 s → 0.1 s**；v-self-restart ready 161 s → 106 s，stop→settled 约 4.9 min → 2.9 min。
- ready 后主线程仍连续忙约 115 s（profile busy5，GC 15.9 s），liveness 只报 7.1 s、6.6 s（上一版 46/54 s）。Tianyi 11:45:50 的私聊到 11:48:28 才有第一条回复，体感仍慢；ready 后这段在继续查（session「V 重启变慢」）。
- 子 agent 正常：VLab 真实回合 spawn→yield→子 agent 完成唤醒父会话通过。

相对上一版 `browser-attach-20261128`：1 个文件变化。

**经 VLab 发版 `subagent-settled-20261129`**（monitor-v-production-70a57a，dev `fb1cca79`）
> 验收：Shared VLab release subagent-settled-20261129 (PR #702, dev fb1cca79, versa 9dc9d2c5592), Gateway pid 2325732->2688136 at 2026-11-29 11:32 CST. Real turn agent:makaron:explicit:vlab-dev-subagent-settled-accept-1795923214533 on deepseek-flash: sessions_spawn child (model deepseek-flash) -> sessions_yield -> child completion woke parent, parent replied SUBAGENT_OK_1129B + PARENT_DONE. Startup speedu…
- `core` subagent-registry-C24yr_PF.js  52b3b571 → 4b2d1abc

**这期间合入 dev 的 PR**（21 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #702 perf(gateway): 重启时不再逐条读取 3.4 万个已结束子 agent 的会话（ready 前 67 s）
- #705 distro: 发行包改用 V 的 browser-attach-20261128
- #704 distro: 观察期待办：默认禁用 terminal；升级前等任务跑完
- #703 distro: 把 #698 #699 #700 合进 dev
- #681 distro(workspace): 工作区升级清单、AGENTS/TOOLS 系统段标记、不许改系统文件
- #695 发行包：给 Makaron 飞书卡片 runner 提供运行路径（distro A 线）
- #691 发行包：lark-cli 不以主人名义发言（distro A 线）
- #687 发行包：Skill Workshop 配置对齐 V；VSync 身份文件说明（distro A 线）
- #686 发行包：v-ctl backup 和 restore-backup（distro A 线）
- #683 发行包：configure 不再清掉主人的飞书登录（distro A 线）
- #680 发行包：工作区随 update/rollback 升级（三方比较）（distro A 线）
- #678 发行包：默认禁用 portal 工具（distro A 线）
- #676 发行包：embedding 提供方变化时自动重建记忆索引（distro A 线）
- #675 发行包：看图默认用 DeepSeek Flash；Apify key 两个名字都给（distro A 线）
- #674 distro(workspace): 不带 Scene，带上夜班（通用版），标出需要 Vercel/Cloudflare 的功能
- #673 发行包：去掉 Scene；夜班插件和 Cloudflare 隧道做成可选；v-ctl reconfigure（distro A 线）
- #671 distro(workspace): 带上 task room 技能，盘点协作能力
- #670 发行包：客户建飞书应用的步骤和可直接导入的权限清单（distro A 线）
- #669 distro(workspace): 上手时一次申请全部飞书用户权限，和 V 对齐
- #664 distro(workspace): 全局技能钉到 V 实际用的上游版本
- #701 release: capture browser-attach-20261128 (#684, #697)

## browser-attach-20261128

上线：2026-11-28 23:46 CST（promote-to-v 23:3x 装好文件；v-self-restart 23:41:36 提交、按 Tianyi 要求跳过空闲等待，23:41:42 停机，161 s 就绪，workers 5/5、4 条渠道流全在）  ·  tag `browser-attach-20261128`

**摘要**：两个用户可感知的修复一起上线，一次重启。
- #684：Gateway 自管的 `openclaw` 浏览器 profile 有一个在途操作不响应中止时，整条 profile 永久卡死（11-27 17:56 起安全填密、browser 工具全部 45 s 超时，只能重启）。现在转换最多等 15 s 就继续，卡死自愈。源码 versa（见 PR）。
- #697：飞书发不出附件，两处。① core 只放行临时目录里的 HTML，agent workspace 里的 HTML 一律 `Delivery failed`；按 Tianyi 选的方案 A 放行 agent 自己的 workspace（与上游 `0bed68a6009` 有意分歧，PR 里写了升级时的处理）。② 飞书插件在 `renderMode auto` + block 关时，把纯文本回复里 block 带的附件和文本一起留到 final，附件丢失（上游原有缺陷）；现在附件立即发出。

V 验收（重启后）：
- 飞书时间线：23:41:42 停机 → 23:42:50 长连接建好（68 s）→ 23:44:20 `[gateway] ready`（158 s）→ 就绪后主线程停顿 46 s、54 s → 23:46:34 settled。23:46:18 在 Tianyi 私聊发探测，1.7 s 收到、40 s 出回复（codex 冷启动，runStart 等了 30 s）。
- #684：23:48–23:50 以 openclaw 身份 CLI 调 browser.request：status 245 ms、tabs []、open about:blank 1.8 s（拉起托管 Chrome）、snapshot 400 ms、status running/cdpReady/pageReady 全 true、close ok；重启以来 `browser.request … UNAVAILABLE` 0 条。卡死自愈由 candidate 证明（基线 45 s×3 卡死，补丁 17.7 s 自愈后安全填密登录成功）。
- #697：23:48:51 Tianyi 私聊（codex / gpt-6.2-sol）请 V 用一句纯文本回复附 HTML + PNG，23:49:08 文本卡片、23:49:09 file、23:49:10 image 都收到（lark-cli 回读）；Gateway 日志 `Delivery failed` 0 条。测试文件留在 `workspace/tmp/attach-accept-20261128/`。

相对上一版 `db91-lifecycle-proof-20261127`：3 个文件变化。

**经 VLab 发版 `browser-attach-20261128`**（monitor-v-production-70a57a，dev `8a6c34cd`）
> 验收：Shared VLab release browser-attach-20261128 (dev 8a6c34cd, PRs #684+#697), Gateway pid 2325732. #684: 2026-11-28 23:23 CST real CLI browser.request on openclaw profile: status 566ms, tabs [], open about:blank 8.3s (launched managed Chrome), snapshot 801ms ok, status running/cdpReady/pageReady true, close ok; no timeouts. Unwedge proven in candidate: base candidate-22091f5c wedged (45s x3), patched…
- `core` server-context.lifecycle-D0RhNtWT.js  8f0cd4f4 → c67a6756
- `core` web-media-BGCgwB8q.js  432442da → 5551c0b8
- `feishu` dist/monitor.account-WFdlCDhR.js  46711745 → 1058bb83

**这期间合入 dev 的 PR**（17 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #697 fix: deliver workspace HTML and block-borne reply attachments to Feishu
- #684 fix(browser): a stuck operation no longer wedges a browser profile until restart
- #689 storage: COS 冷归档（v-archive）+ 每晚分层流转
- #693 egress: 腾讯内网流量（COS 内网）不再经过 55 Mbit 整形
- #672 发行包：飞书群只收主人的消息，用于 task room（distro A 线）
- #668 发行包全局 skill：frontend-slides 改用 V 实际用的提交；GitHub skill 只取清单列出的文件（distro A 线）
- #667 发行包：安装 V 的全局 skill（distro A 线）
- #666 发行包探针：读取 Codex harness 的工具结果（distro A 线）
- #665 发行包：带上 V 的 v-deepseek-web 插件；接管链接服务用真实发行版路径启动（distro A 线）
- #663 发行包可选组件：桌面接管与 computer use、语音转写、VSync，lark-cli 配置（distro A 线）
- #662 distro(workspace): 客户版带上 VSync、A2A、桌面接管，每日复盘默认开
- #661 可安装的 V 发行包：构建、一键安装、升级、回退（distro A 线）
- #660 distro(workspace): installable V workspace — generic payload, v-core sync with review gate, generic Heartbeat V2
- #659 fix(autogrow): 用 ext4 superblock 判断是否需要扩文件系统
- #658 fix(storage): installer 用 sudo 清理临时目录
- #657 storage: V 存储方案 + 数据盘自动扩容 v2 + 流转监控
- #656 release: capture db91-lifecycle-proof-20261127 (#655)

## db91-lifecycle-proof-20261127

上线：2026-11-27 00:51 CST（promote-to-v 00:4x 装好文件；v-self-restart 00:45:52 提交、00:48:38 判定空闲停机，201 s 就绪，清掉 2 个 Codex 孤儿登记，workers 5/5、4 条渠道流全在）  ·  tag `db91-lifecycle-proof-20261127`

**摘要**：11-26 停摆事故（`docs/incidents/2026-11-26-gateway-tasks-max-crash-loop.md`）的 DB91 两处根治，和同批的 #652/#653/#654 一起上线。
- #655：Gateway 的子进程（agent 在 exec 里起的 `core/dist/index.js gateway…`）沿用运行中的生命周期，不再新建 epoch、改写 `last-lifecycle.json`，所以干净重启能沿用上一轮的完整校验；收据缺失时按同样的规则从 `admission.json` 补回，不再在主线程整库校验（11-26 makaron 49 GB 卡 22.7 分钟）；有并行生命周期未干净退出时拒绝沿用。源码 versa `ca494f9134f`。
- 同一次重启带上 #654 的令牌：`V_TV_MCP_TOKEN` 随 Gateway 启动进入环境，00:57 切到共享桥接。#652（TasksMax 16384 等）11-26 已用安装脚本上线，#653 是 Mac 上的采集任务，不在 V 的字节里。

V 验收（重启后）：
- 3 个文件线上字节与发版一致。启动预检 `clean-restart carry: 8/8 databases reuse the previous lifecycle's full check (c4f9600e…)`，**79 ms 通过**（11-26 非正常退出后是 716 s），admission proofs 8/8。
- 启动窗口主线程停顿 22 s / 30 s（上一版 20.3/22.4 s），飞书长连接 00:53:09 才重连；这期间 Tianyi 00:52 的一条私聊没被收到，重连后的补收为 0 条，00:56 起正常。
- 重启空闲判定漏掉了群 `oc_e0714165` 正在跑命令的回合（00:43 起批量替换素材），重启后被记为已回复、没有续跑，Tianyi 00:56 说「继续」后正常完成。
- 电视桥接（#654）：`plan` 令牌一致、副本试写只动这一条；`switch` 00:57:04 写入。**V 上 `mcp.*` 变更会触发 telegram/钉钉/飞书渠道重载**（VLab candidate 未暴露），等在跑的回合 300 s 后强制重载，01:02:15 飞书重连。之后新会话全部走桥接（转发 11 次、0 失败、只有 1 条上游 ssh），不再新起每会话 ssh；切换前已有的 17 条随 Codex 线程结束退出。

相对上一版 `v-batch-20261125`：3 个文件变化。

**经 VLab 发版 `db91-lifecycle-proof-20261127`**（monitor-v-production-70a57a，dev `4d4b6737`）
> 验收：Shared VLab release db91-lifecycle-proof-20261127 (PR #655, dev 4d4b6737, versa ca494f9134f), Gateway pid 3452690->386580. Startup: [db91-integrity] clean-restart carry 8/8 reuse previous lifecycle 9d1e4d94, full check 0, preflight passed 3054ms, admission proofs 8/8; admission.json + lifecycle.json written in epoch 339f604d, last-lifecycle points at it. Real turn agent:makaron:explicit:vlab-dev-d…
- `core` db91-integrity-bootstrap.mjs  87b7fa47 → f3c12078
- `core` db91-integrity-gate.mjs  aa68547b → 8e82bad0
- `core` db91-restart-carry.mjs  5f18d635 → fe54e3fe

## v-batch-20261125

上线：2026-11-25 22:44 CST（promote-to-v 22:24 装好文件；等 oc_2ab0b5b3 的 V Voice 子 agent 22:22 完成后提交 v-self-restart，22:39:49 空闲停机，206 s 就绪，清掉 2 个 Codex 孤儿登记，workers 5/5、4 条渠道流全在）  ·  tag `v-batch-20261125`

**摘要**：三处改动一次重启上线。
- #648：附件判断不再把二进制文件当文本内联。11/25 Jessie 群发的几个字体（.otf/.ttf）被判成 UTF-16 TSV / text/plain，乱码每轮随群聊记录重发，会话涨到 700 万 token，10:36–16:40 一条都没回（16:40 已用 sessions.reset 解开）。
- #649：/vcc（claude-cli）回合在等正在干活的前台 Agent 子 agent 时，子 agent 的活动算作回合进展，不再在 900 s 后被当成卡死中止（11/25 16:29 oc_2ab0b5b3 两路 V Voice 工作被一起杀掉）。VLab 用假 claude 回放：线上字节 916 s 被回收，补丁 1126 s 跑完。
- #650：会议插件在 `NO_REPLY` 之后、或模型编出 `<system>`/「会议桥接」轮次时不再往会议和群里发字（11/23、11/25 两场会 54 段）；附带 `vmeeting.reload` 热更新 `core/`，以后改插件逻辑不用重启 Gateway。

V 验收（重启后）：9 个文件线上字节与发版一致；`vmeeting.list` 正常、`vmeeting.reload` 存在并返回 core unchanged（新 index.js 已加载）；无 Cannot reap；夜班 22:46:28 自动恢复（1 个实例恢复、0 转人工）；启动窗口心跳延迟 20.3/22.4 s，之后 1.5/3.8 s。共享 VLab 未启用会议插件，#650 的证据是 20/20 单测与 128 条历史回复回放，加上面 V 上的方法核对。

V 线上实测（11/25 23:56–11/26 00:12，Tianyi 授权，在「V 生产发布验收 0910」群，群里只有 Tianyi 和 V）：
- /vds 普通回合：shell 跑 hostname，16 s 回复 `VB1125_OK VM-8-2-ubuntu`。
- #648：发一个 .ttf 字体，V 识别为 `font/ttf`、标注「Unsupported document format」并只给文件路径，不再内联乱码，该轮输入 1–6 KB；回复 `VB1125_FONT 收到`。
- #649：切到 /vcc（Claude Code 2.1.280），前台 `Agent` 子 agent 依次跑三次 `sleep 70`（子 agent 记录 00:07:41/00:08:53/00:10:04），回合 222 s 正常完成并回复 `VB1125_VCC 三步都完成`；期间 Gateway 没有一条 stalled/blocked_tool_call 告警（修复前同类回合 120 s 起每 30 s 告警一次，900 s 被中止）。之后群已切回 /vds。

相对上一版 `v-batch-20261124`：9 个文件变化。

**经 VLab 发版 `v-batch-20261125`**（monitor-v-production-70a57a，dev `c9635591`）
> 验收：Shared VLab, release v-batch-20261125 (#648 #649 #650, dev c9635591), Gateway pid 3452690. Bytes: attachment-classify f976aa9c, cli-live-session-registry 83fe2b9f, execute.runtime 2cb9b0e9, meeting-bridge core-loader a7d1d62f / index 2706f263 installed. Real turn: session agent:makaron:explicit:vlab-dev-batch1125-accept-1795615857414 on vds-deepseek-flash (codex harness), run vlab-dev-179561585741…
- `core` attachment-classify-1K-kUuWK.js  60734dc7 → f976aa9c
- `core` cli-live-session-registry-Bux1JHPe.js  c296fab8 → 83fe2b9f
- `core` execute.runtime-DRmvah87.js  1c8902ac → 2cb9b0e9
- `meeting-bridge` core/bridge.js  6dbfca12 → d77cc990
- `meeting-bridge` core/manager.js  b8e9a32d → 5ed7b13d
- `meeting-bridge` core/prompts.js  7818e125 → 6822e653
- `meeting-bridge` index.js  4dcfff6b → 2706f263
- `meeting-bridge` package.json  121341ce → a599b936
- `meeting-bridge` core-loader.js  — → a7d1d62f

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #649 fix: /vcc 等待正在干活的 Agent 子 agent 时不再被当成卡死中止
- #648 fix: 二进制附件不再被当成文本内联（字体被判 UTF-16 TSV）
- #650 fix(v-meeting-bridge): block text after NO_REPLY / leaked scaffolding; real pacing for V

## v-batch-20261124

上线：2026-11-24 21:46 CST（promote-to-v 21:31 装好文件、21:40 对齐 VLab；v-self-restart 21:40 提交，21:41:18 空闲停机，206 s 就绪，清掉 3 个 Codex 孤儿登记，workers 5/5、4 条渠道流全在）  ·  tag `v-batch-20261124`

**摘要**：三处改动一次重启上线。
- #643：subagents 工具、/status、/subagents 和后代计数只读调用者自己的子 agent 树，不再整表读取 subagent_runs 和会话表。11/24 01:12 一次 /vcc subagents list 曾让 Gateway 冻结 33.7 s。
- #644：workboard_list 只读它要返回的卡，不再把整个夜班看板连同子表全部读出（11/23 两次 19–30 s 冻结）。上线后 V 上首次调用 0.75 s。
- #645：夜班卡和普通对话用同一套工具。卡在 /vds 上恢复 Codex 原生 shell；OpenClaw exec 访问本机服务不再走密钥出口代理。V 上重启后 70 分钟：135 个卡线程 `exec_command` 4,541 次、OpenClaw exec 0 次；nightshiftctl 313 次，0 次 fetch failed（11/22–24 失败 2,525/2,546）。

V 验收（重启后到 22:55）：Gateway 心跳延迟除启动窗口外最大 7.2 s，与前几小时同量级；无 Cannot reap；夜班 21:48 自动恢复 18 个实例、1 个转人工；抽查 Codex 两个文件和 core runtime 文件，线上字节与发版一致。

相对上一版 `spawn-narrow-runstart-20261123`：10 个文件变化。

**经 VLab 发版 `v-batch-20261124`**（monitor-v-production-70a57a，dev `e5b75fa7`）
> 验收：Shared VLab, release v-batch-20261124 (#643 #644 #645, dev e5b75fa7), Gateway pid 2399802 restarted after the two Codex files were also copied into the Gateway copy under state/npm (runtime-components: the release channel writes only runtime/npm). Session agent:makaron:explicit:vlab-dev-batch-accept-1795524800940 on vds-deepseek-flash (codex harness): (1) run vlab-dev-1795524800940: workboard_list…
- `core` extensions/workboard/index.js  62a0a1b5 → c964e730
- `core` runtime-Cy2RRq4n.js  e4690957 → e417663b
- `core` runtime-api-1CCazqtv.js  b1bdba86 → 5a7bec4f
- `core` sqlite-store-CH-caj1l.js  9ff2826f → b698bea4
- `core` subagent-control-scope-DA4oSvgr.js  feb68aa7 → 0a869f4c
- `core` subagent-list-BS8F5xN_.js  41610a02 → a729c17a
- `core` subagent-registry-read-UaDFTyfW.js  4c88db9c → 3aafae43
- `core` subagent-registry.store.sqlite-hzGu4QSk.js  27cf50a0 → 113a34d2
- `codex` dist/harness-DXVZ5II5.js  2903634b → dddb90ef
- `codex` dist/thread-lifecycle-DAcEJ_Om.js  bdb000d5 → 9a85767c

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #645 fix: 夜班卡拿到和普通对话一样的工具（原生 shell、exec 访问本机）
- #644 perf(workboard): workboard_list 只读它返回的卡（夜班调用卡 Gateway 19–30 秒）
- #643 fix(subagents): read only the caller's subagent tree, not whole tables

## spawn-narrow-runstart-20261123

上线：2026-11-23 22:00 CST（20:3x 文件经 vrelay 装到 V；v-self-restart 21:50 提交，等空闲到 21:56:18 停机，166 s 就绪，workers 5、5 条渠道流全在）  ·  tag `spawn-narrow-runstart-20261123`

**摘要**：#640 修掉 11/23 14:52、15:08、15:25 三次 40–60 s 的 Gateway 冻结。原因是 `sessions_spawn(visible=true)` → `sessions.create` 在主线程上把整张会话表（V 上 26,779 行 / 2.64 GB）读出来逐行 JSON 解析，堆一次涨 4.6 GiB；11/16 起每次可见子会话之后都跟着 17 s 以上的停顿。现在只读新 key 解析到的那几行，candidate 对照 sessions.create 22.9 s → 0.44 s、分配 6.9 GB → 40 MB；`OPENCLAW_V_SESSION_CREATE_NARROW=0` 可关。#641 只加日志：每个对话回合打一行 `[run-start-phases.1]`，把派发到开跑之间的 1.2 s（/vds p50）拆成各步耗时，过几天用 `lab/run-start-phases-report.py` 出分步表。

相对上一版 `memory-close-passive-20261121`：7 个文件变化。

**经 VLab 发版 `spawn-narrow-runstart-20261123`**（monitor-v-production-70a57a，dev `98248401`）
> 验收：Shared VLab after deploy (pid 1284125), session agent:makaron:explicit:vlab-dev-spawn-narrow-runstart-accept-1795429442554 on vds-deepseek-flash (codex harness): (1) run vlab-dev-1795429457671 real model -> exec tool (date/uname) -> tool result VM-0-4-ubuntu read back -> reply; journal [run-start-phases.1] line for that runId with ordered steps, totalMs 2031. (2) run vlab-dev-1795429499923: model …
- `core` agent-runner.runtime-CAdsMsQt.js  ec866319 → 94b1522e
- `core` embedded-agent-DaSvA-Yk.js  182c175c → ca29ec59
- `core` get-reply-CqW1y05D.js  a22a84a9 → d7f3d744
- `core` session-accessor-K0XuW6ln.js  13af5e83 → 64b40f9c
- `core` session-create-service--hv2vsLh.js  83b8f923 → 4587339a
- `core` session-utils-store-Dlphca2N.js  b566c7e9 → d3380fa5
- `codex` dist/run-attempt-D1hJO4fX.js  23705af0 → 84513c81

**这期间合入 dev 的 PR**（10 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #641 lab: run-start-phases, time /vds dispatch -> run start per turn
- #640 fix(sessions): visible 子会话创建不再在主线程整读会话表（11/23 三次 40–60 s 停顿 + 堆 +4.6 GiB）
- #639 恢复公开用量看板的真实群聊名称
- #638 开放 V 用量看板的直接访问链接
- #637 上线 V 用户与夜班 Token 用量看板
- #636 docs: let agents merge record-only PRs of approved V changes
- #635 ci: raise the offline suite timeout to 240 s
- #634 fix(memory): raise v-memory-vector-pin LimitMEMLOCK to 3200M
- #632 release: capture usage-workboard-20261120 (#631 #617) and memory-close-passive-20261121 (#633)
- #633 fix(memory): memory_search 关闭连接时不再同步等 5 s（TRUNCATE→PASSIVE checkpoint）

V 上验收（22:00–22:03）：
- 文件：7 个文件的 sha 等于发版后的值；`session-create-service`、`session-accessor` 含 `session-create-narrow-v1`。
- 重启：NRestarts 0，没有 `Main process exited`；`restart recovery claim changed` 和 `ended during restart recovery` 都是 0；自动清理了 6 条 Codex 旧登记。
- #641：22:02 起真实回合打出 `[run-start-phases.1]`。重启后第一回合 totalMs 30232（冷启动：ensure_workspace 8.2 s、codex-connection 6.0 s、codex-context 7.9 s），第二回合 8032。
- 冷启动停顿：11.1 s、20.0 s，都在启动期内。
- #640 的生产正向路径要等下一次真实的可见子会话；VLab 实测可见 spawn 1.78 s 内受理，子会话正常回复。
- 传输：这晚 Mac→V 上行约 5 KB/s，ssh 长连接会断（255）。promote-to-v 用一个临时 ssh 包装，把大于 64 KB 的输入输出改走 vrelay；脚本本身没改。


---
## memory-close-passive-20261121

上线：2026-11-21 02:02 CST（01:5x 文件装到 V；v-self-restart 01:59 提交，等一个 cron 回合 36 s 后 02:00:48 停机，106 s 就绪，workers 5、4 个渠道流全在）  ·  tag `memory-close-passive-20261121`

**摘要**：#633 memory_search 关闭时不再同步等 5 s。11/20 22:30–23:07，V 上每次 `tools.invoke` memory_search 都要 6.1–7.5 s（平时 1.0–1.3 s）。原因是 memory_search 每次调用都临时开一个连接，关闭时在 Gateway 主线程上同步做 `wal_checkpoint(TRUNCATE)`，busy_timeout 5000。只要别的连接开着读事务，它就拿着写锁等满 5 s：期间主线程卡住，其他进程写 agent 库被拒，而且不打日志。现在关闭时改用 PASSIVE，不等读者；WAL 仍由 Gateway 的 agent 库连接定期维护。语音和所有走 memory_search 的回合都不会再无故多 5 s。

相对上一版 `usage-workboard-20261120`：1 个文件变化。

**经 VLab 发版 `memory-close-passive-20261121`**（monitor-v-production-70a57a，dev `0382a84c`）
> 验收：共享 VLab 01:49 部署后，文件含 `memory-close-passive-v1`。故障路径实测：另一进程持有读事务，之后有一次不改数据的写入（WAL 16512 字节）。此时对照的 TRUNCATE 等满 2000 ms、返回 busy=1；同一状态下 Gateway 内 `tools.invoke` memory_search 只要 61–68 ms，没有 liveness 延迟。candidate 对照（7.1 GB makaron 库副本）：原版关闭 5006–5011 ms、事件循环卡约 5 s、他进程写入 4/4 被拒；补丁关闭 1 ms、写入 4/4 成功。
- `core` manager-vector-warning-BHH19jrh.js  8e513488 → 505706a1

**这期间合入 dev 的 PR**：
- #633 fix(memory): memory_search 关闭连接时不再同步等 5 s（TRUNCATE→PASSIVE checkpoint）

V 上验收（02:03–02:05，凌晨无真实流量）：
- 文件：sha 等于发版后的值 505706a1，含 marker。
- 实测：以 openclaw 用户经 Gateway 调用两次 `tools.invoke` memory_search（只读），都 ok。Gateway 内分别 1392 ms 和 2139 ms（重启后冷缓存），没有 5 s 平台，没有 liveness 延迟。
- 冷启动停顿：02:03:17 一次 17.7 s，在启动期内（与前两次重启的 15.5 s、18.4 s 同级）。
- 重启时自动清理了 3 条 Codex 旧登记。

---
## usage-workboard-20261120

上线：2026-11-20 23:30 CST（23:06 文件装到 V；等 /vcc 的曲库长任务跑完后，v-self-restart 23:28 提交，2 s 判定空闲后停机，121 s 就绪，workers 5、4 个渠道流全在）  ·  tag `usage-workboard-20261120`

**摘要**：两件事一次上线。
- **#631 sessions.usage 只读需要的会话行**：11/20 17:51 V 两次 `openclaw gateway call sessions.usage` 把主线程卡了 29.8 s 和 65.9 s。原因是 CLI 调用只带 operator.read，没走 #604 的子进程，在主线程上整表读了 makaron 的 25,866 行会话（2.4 GB）。现在按 key 只读匹配的行，列表只取投影加上下文权重；没有 operator 角色的只读调用也进 usage 子进程。
- **#617 Workboard 全量巡检重新完整**：V 的会话超过 1 万后，每 10 分钟一次的全量列表其实一直不完整。现在请求整个会话目录，以 `hasMore=false` 判定完整；prepared 状态的启动要超过 30 分钟没有接收会话才判失败。关闭：`OPENCLAW_V_WORKBOARD_SWEEP_COMPLETE=0`。

相对上一版 `spawnbroker-egress-20261119`：2 个文件变化。

**经 VLab 发版 `usage-workboard-20261120`**（monitor-v-production-70a57a，dev `a119dd51`）
> 验收：共享 VLab 21:19 部署后文件已就位。用 `openclaw gateway call sessions.usage`（operator.read，与 V 17:51 同一路径）实测：按 key 4.4 s，key+当天 0.24 s，makaron 30 天 5.2 s 返回 490 个会话，期间没有 liveness 延迟。一次真实回合（先说明、exec 两次）输出正确；12 分钟内没有 lifecycle sync failed。缺口：VLab 上没有看到巡检完成的正向日志。
- `core` extensions/workboard/index.js  448d3ae8 → 62a0a1b5
- `core` usage-C3nh9kcO.js  44c5f048 → a39d4ef6

**这期间合入 dev 的 PR**（V 上实际变化以上面的文件为准）：
- #617 fix(workboard): 全量巡检在会话超过 1 万后重新完整（含 prepared 宽限）
- #631 fix(usage): sessions.usage 只读需要的会话行，CLI 只读调用也进 usage 子进程

V 上验收（23:31–23:43，只看真实流量，没有在业务群发测试消息，也没有在 V 上调用 sessions.usage）：
- 文件：两个文件的 sha 都等于发版后的值（a39d4ef6 / 62a0a1b5）。
- 冷启动停顿：23:31:42 一次 18.4 s，在启动期内（上一次 11-19 21:39 重启同期 15.5 s）。之后稳态只有一次 1.8 s。
- 真实回复：23:33–23:37 飞书 4 张卡片都流式出字并正常收尾，sendMs 530–690 ms。
- Workboard：重启后只有 4 张卡片状态变化（2 张完成进入 review，2 张 running），都是正常进展，没有成批判失败，也没有 `lifecycle sync failed`。
- 重启时 v-self-restart 自动清理了 3 条 Codex 旧登记。

---
## spawnbroker-egress-20261119

上线：2026-11-19 21:41 CST（21:0x 文件装到 V；v-self-restart 21:30 提交，等 cron 跑完后停机，111 s 就绪，workers 5，postChecks 全 0、无告警）  ·  tag `spawnbroker-egress-20261119`

**摘要**：两件事一次上线。
- **#625 exec 子进程交给常驻 spawn broker + Workboard 两个索引**：服务模式下 exec/relay 子进程不再由 Gateway 主线程同步 fork，改由常驻的 `v-spawn-broker.mjs` 代为启动，省掉主线程上每次 fork 的停顿；Workboard 建表时补 `workboard_cards_board_agg_idx`、`workboard_cards_lifecycle_link_idx`，看板聚合和生命周期链接不再全表扫。关闭：drop-in `Environment=OPENCLAW_V_SPAWN_BROKER=0` 后重启。说明见 `lab/spawn-broker-workboard-index.md`。
- **#627 secret egress 代理复用 TLS + 根证书 30 天**：代理的叶子证书按主机缓存，剩不到 1 小时才重签；根 CA 有效期从 1 天改为 30 天，子进程信任包不再每天过期（V 工作区里的续期脚本随之变成空操作）。

相对上一版 `meeting-bridge-20261118-e`：5 个文件变化（`meeting-bridge-20261118-e` 的捕获还没进 dev，以下按发版计划列出，前后哈希已由 promote-to-v 在 V 上核对）。

**经 VLab 发版 `spawnbroker-egress-20261119`**（release-20261119，dev `fc0ca1ac`）
> 验收：共享 VLab 上新字节加载正常，exec 输出/错误输出/退出码、HTTPS 请求正常，日志无新增错误。共享 VLab 没有 `OPENCLAW_SERVICE_MARKER`、没开 egressProxy，走不到 broker 和代理两条路径；这两条的证据来自 candidate：exec 对照 3021 次全部经 broker，HTTPS 代理真实文件 240 次全部成功，新 CA 30 天。
- `core` supervisor-BuLJGQyc.js  3dcf2b54 → 3fca1a79
- `core` sqlite-store-CH-caj1l.js  d06ee044 → 9ff2826f
- `core` v-spawn-broker.mjs  （新增）→ 4d365d79
- `core` runtime-Cy2RRq4n.js  f39ed2a4 → e4690957
- `core` ca-DsWeiCkK.js  e8b1b1ed → f8aa4896

**这期间合入 dev 的 PR**（V 上实际变化以上面的文件为准）：
- #625 exec 子进程走常驻 spawn broker + Workboard 两个索引
- #627 secret egress 代理复用 TLS 证书、根 CA 30 天

V 上验收（21:41–22:00，只看真实流量，未在业务群发测试消息）：
- broker：`[v-spawn-broker.1] {"event":"start","pid":2567683,"starts":1}`；`service-child-relay.js` 子进程的父进程是 broker，不再是 Gateway。
- 索引：`workboard_cards_board_agg_idx`、`workboard_cards_lifecycle_link_idx` 都在（只读查询）。重启前已只读预热 workboard 库。
- 证书：新 `secret-egress-proxy/gateway-*/root-ca.pem` notBefore 11-19 13:39 GMT，notAfter 12-19 13:39 GMT（30 天）。
- 重启：Codex 旧登记被 v-self-restart 自动清理，cannotReap=0；夜班 holding → resuming 自动接上。
- 冷启动停顿：21:41:45 一次 event loop 最大 14.4 s（active=0，启动期，上一次 11-18 重启同期 9.5 s）。
- 稳态（21:43–22:00）：liveness 告警 0 次（重启前一小时 4 次）；经新代理的 secret egress 请求 148 次，证书/TLS 类错误 0；broker 只启动 1 次、RSS 58 MB；Cannot reap 0。这段时间没有用户消息，首字前后对比留待真实流量。

## workboard-full-sweep-20261117

上线：2026-11-18 00:09 CST 生效（00:06 promote-to-v，漂移哨兵 0 发现，VLab 已 align；00:06:39 v-self-restart 等空闲 2 s，00:07:43 停机并清掉 1 条 Codex 孤儿登记，90 s 后就绪，00:09:16 settle：stream 4/4、worker 5/5，postChecks 全 0，NRestarts 0）  ·  tag `workboard-full-sweep-20261117`

**摘要**：Workboard 每 10 分钟一次的全量生命周期巡检不再卡 Gateway 主线程（V 上改前每 ~613 s 一次 6.8–8.6 s 的 liveness 停顿，用户侧表现为那几秒消息、卡片、语音全部停住）。
- **#614（7 个 core 文件）**：只对 Workboard 全量巡检那种 `sessions.list`（lifecycleOnly、不带 activeMinutes、参数白名单）起一次性 worker 线程，读会话库 list 投影和 `subagent_runs`，只把 12 个生命周期字段传回主线程；数据和读取代码不变，结果逐字节相同。每分钟那轮和其他所有 `sessions.list` 不变。worker 失败/超时 120 s 回到主线程原路径并记 warn；`OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0` 一键关闭（需重启）。
- 源码：openclaw-versa `versa/port-workboard-full-sweep-20261117` @ `1d013cb6c39`。

V 上核对（00:09–00:36）：7 个文件哈希与 after 一致。两轮全量巡检 00:19:33 与 00:29:46 都起了 worker 线程（Gateway 线程 14→15→14，各约 6 s，在后台），同时段 liveness 延迟 0 次（改前 22:56–23:44 每轮 6,764–8,629 ms）；`lifecycle snapshot worker failed` / `Cannot reap` / SqliteError / TypeError 均 0；`workboard.cards.list` 104–140 ms 正常；/vds（codex harness，deepseek/vds-deepseek-flash）显式会话 3 回合 21.2 s（重启后冷）/5.1 s/4.2 s 正常；RSS 2.6 GB。启动阶段 00:09:52 一次 11.8 s 停顿，同前几次重启后的启动停顿，非本次范围。

相对上一版 `infer-latency-20261117`：7 个文件变化。

**经 VLab 发版 `workboard-full-sweep-20261117`**（claude-monitor，dev `fa21ed98`）
> 验收：shared VLab 2026-11-17 23:35-23:48 CST, dev fa21ed98 (#614; 7 core dist files, all before-hashes equal V live bytes after infer-latency-20261117): Gateway pid 380392 ready. Worker path proven: every lifecycle full-sweep sessions.list (3 RPC calls with the exact Workboard params, 457 rows, 2.2 s each, and the plugin own full sweep at 23:45:27) spawned the one-shot worker thread (Gateway threads 14-…
- `core` combined-store-gateway-BwDhjbIt.js  0cbe8b81 → a2c37612
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  2583a789 → 42478a61
- `core` session-utils-list-BUP03AzS.js  5392dd65 → bbceee57
- `core` sessions-read-C6mAMxyQ.js  5044b9b0 → 153342c9
- `core` subagent-registry-read-UaDFTyfW.js  142bb515 → 4c88db9c
- `core` subagent-registry.store.sqlite-hzGu4QSk.js  23154eac → 27cf50a0
- `core` v-session-lifecycle-snapshot-worker.mjs  — → ab84850d

## infer-latency-20261117

上线：2026-11-17 21:59 CST 生效（21:48 promote-to-v，漂移哨兵 0 发现，VLab 已 align；21:48 v-self-restart 因 21:00 两个记忆整理 cron 回合在跑等空闲 500 s，21:58:12 停机并清掉 Codex 孤儿登记，100 s 后就绪，22:00:44 settle：stream 4/4、worker 5/5，NRestarts 0）  ·  tag `infer-latency-20261117`

**摘要**：`openclaw infer` 从十几秒降到三四秒，`--gateway` 不再比普通 `openclaw agent` 回合慢。
- **#613 CLI（6 个文件）**：infer 不再跑状态迁移预检（子进程整库 `sqlite.backup()` 862 MB + integrity check）；`--gateway` 只做 core 配置校验；`--local` 只加载所选 provider 的插件。
- **#613 Gateway（3 个文件）**：model run 的隐藏会话创建不触发全库维护，结束清理时不做全库引用读取和计数（只对 internal-session-effects key 生效）。11/17 11:25 那次 29.9 s 停顿就是一次 `infer --gateway` 的隐藏会话创建。
- 源码：openclaw-versa `versa/port-infer-latency-20261117`，CLI `9168f454254`、Gateway `3dfc7c4c4fb`。

V 上核对（22:01–22:05，各 5 轮交替，第 1 轮是重启后冷启动）：9 个文件哈希与 after 一致。`infer model providers --json` 3.5–3.8 s（改前 11.5 s）；`infer model run --local` 3.0–3.95 s（冷 5.7 s，改前 12.2 s）；`infer model run --gateway` 4.4–5.4 s（冷 71.8 s：工作区沙箱冷启动 15.9 s、回复后约 34 s 的首次清理，改前 13.6–31.1 s）；同模型同 prompt 的 `openclaw agent` 4.2–4.8 s（冷 11.3 s）。重启后 22:00:45 起 liveness 延迟 0 次；`Cannot reap` / SqliteError / UNIQUE / TypeError 均 0；每次 `--gateway` 结束仍有一次约 1.3 s 的 session 写（`slow SQLite session write`），低于 liveness 阈值，待查。启动阶段 22:00:39 一次 20.6 s 停顿，同 07:03、03:23 几次重启后的启动停顿，非本次范围。

相对上一版 `session-ref-index-20261117`：9 个文件变化。

**经 VLab 发版 `infer-latency-20261117`**（claude-monitor，dev `084deec0`）
> 验收：shared VLab 2026-11-17 20:15-20:19 CST, dev 084deec0 (#613; 9 core dist files, all before-hashes equal V live bytes): Gateway pid 271224 NRestarts 0. 5 alternating rounds: infer model providers --json 3.7-6.8 s (first cold); infer model run --gateway deepseek-flash 2.8-3.0 s after the first (10.3 s cold) vs openclaw agent same model/prompt 3.5-8.6 s; infer model run --local (service secrets.env lo…
- `core` command-path-policy-qUeic05b.js  4b1ccc0e → 8a9bd264
- `core` config-guard--4cC6uJU.js  8a221eb3 → 62e6c438
- `core` internal-session-effects-C8FWqbuL.js  ec7c324e → bfa63770
- `core` model-fXXfAcf8.js  e24d0391 → 154ad5bb
- `core` prepared-model-runtime.facts-CEW6RO02.js  5035f0bb → a2ea22ff
- `core` runtime-plugin-load-plan-Bm46qisR.js  132c9ec9 → 8cc6c598
- `core` session-accessor-K0XuW6ln.js  a854b511 → 13af5e83
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  c21306fa → c06721d5
- `core` simple-completion-runtime-D9F09LT6.js  13c43a6d → ed3c4e2a

## session-ref-index-20261117

上线：2026-11-17 07:02 CST 生效（03:58 promote-to-v，漂移哨兵 0 发现，VLab 已 align；前两次 v-self-restart 都因 FCloud daily refresh 04:00 连续超时重试、V 一直不空闲而在等满 1 小时后放弃，V 未被改动；第三次 07:01:17 空闲后停机，启动前清掉 2 条 Codex 孤儿登记，07:02:44 就绪，07:02:53 settle：stream 4/4、worker 5/5，NRestarts 0）  ·  tag `session-ref-index-20261117`

**摘要**：删会话不再把 Gateway 主线程卡住约 3 秒。旧代码每删一个会话，都要在写事务里整表扫一遍 session_nodes 找引用它的行（2.2 万行、每行解析 entry JSON），V 上每次 2.9–3.0 s，约每 25 分钟一次（主要是定时任务结束后清理 run 会话）。
- **#611**：每个数据库连接维护一份会话引用索引（按 rowid、current_session_id、updated_at、entry 长度做指纹，用 TEMP 触发器和 `PRAGMA data_version` 感知本连接和其他进程的写入），删除时只查索引。开关 `OPENCLAW_V_SESSION_REFERENCE_INDEX=0`（需重启生效）。
- 剩余风险：其他进程改了某行的引用却恰好没改变指纹四项时，索引不会察觉；按现有写入路径没有这种写法。
- VLab 候选：删除 15–25 s → 0.18–0.32 s。

V 上核对（07:03–08:38）：3 个文件哈希与 after 一致；`Cannot reap` / UNIQUE / SqliteError / 未捕获异常均 0。重启前当天 03:23–07:01 有 8 次删除事务 2.9–3.0 s（`runSqliteSessionDeletionTransaction`）。重启后 08:34:51–08:37:53 真实删除 3 个 cron run 会话（只读比对 session_nodes 键集合确认），这段时间没有超过 1 s 的事务、没有 liveness 告警；重启后再没有出现删除类慢事务。同期仍有三类停顿，与本次无关：启动阶段 44.6 s（同前几次重启）；每约 10 分钟一次 1–7 s 的心跳延迟（重启前同样存在）；08:34 两次 1.1/2.6 s 的大会话 transcript 整读。

相对上一版 `sessions-stall-20261117`：3 个文件变化。

**经 VLab 发版 `session-ref-index-20261117`**（claude-monitor，dev `ecf059ac`）
> 验收：shared VLab 2026-11-17 03:52-03:56 CST, dev ecf059ac (#611; 3 core dist files): Gateway pid 3795029 NRestarts 0. Real turns deleted two subagent sessions through the patched deletion path: sessions_spawn cleanup=delete -> agent:makaron:subagent:85f4ffdb-... deleted (sessions.delete 5209 ms, first deletion in the process builds the reference index while another candidate pid 3781755 was saturating …
- `core` session-accessor.sqlite-entry-store-VfW3gyuj.js  455037c6 → 6aa9f488
- `core` session-accessor.sqlite-lifecycle-dtL0ZEAl.js  efa4604b → acaa5309
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  4f4cce65 → c21306fa

## sessions-stall-20261117

上线：2026-11-17 03:23 CST 生效（03:16 promote-to-v，漂移哨兵 0 发现，VLab 已 align；03:17 v-self-restart 等空闲 208 s 后 03:21:25 停机，启动前清掉 2 条 Codex 孤儿登记，03:23:11 就绪，03:24:24 settle：stream 4/4、worker 5/5，NRestarts 0）  ·  tag `sessions-stall-20261117`

**摘要**：`sessions_search` 不再把 Gateway 主线程卡住几十秒。11/16 19:18 的 CPU profile 抓到 27 s 停顿全在这个工具里：它在 Gateway 进程内运行，一次搜索把 2.2 万个会话的整库读 6 遍，再分约 110 批逐批跑「找需要重建索引的会话」（扫 26,913 个窗口），中间从不让出主线程。
- **#608**：落后检查挪到只读 worker 线程（每库每分钟最多一次），每次调用 Gateway 前让出事件循环，候选列表每个范围只取一页（整库读 6 → 2 次）。开关 `OPENCLAW_V_TRANSCRIPT_SEARCH_LAG_OFFTHREAD=0`、`OPENCLAW_V_SESSIONS_SEARCH_YIELD=0`。
- **#609**：`sessions.list visibilityRowsOnly` 改读 session_nodes 的提升列和覆盖索引，不再整读 1.98 GB entry JSON；有歧义的行（entry_valid≠1、置顶、parent=spawned_by）仍按 JSON 解析。V 只读核对 21,913 行 0 处不一致。开关 `OPENCLAW_V_SESSIONS_VISIBILITY_COLUMNS=0`。
- VLab V 规模候选：一次搜索主线程最长阻塞，热 31.4 s → 0.89 s，清页缓存 83.7 s → 8.2 s；三组结果 hash 一致。
- 同批合入但不在 V 的 dist 里：**#607 vrelay**（Cloudflare R2 跨境大文件中转），03:20 用 `apps/v-relay/install.mjs` 装到 Mac、Air、V（V 上同时装技能 `large-file-transfer`）。

V 上核对（03:23–03:28）：6 个文件的哈希与 after 一致；`Cannot reap` / restart recovery / 未捕获异常 / OOM 均 0；启动阶段两次 liveness 停顿（03:23:10 40.8 s、03:24:01 20.7 s，同 11/14 重启后的启动停顿，非本次范围）。私聊会话 `agent:makaron:explicit:monitor-sessions-stall-20261117` 一轮 /vds（deepseek/vds-deepseek-flash）调用 sessions_search「卡顿」→ 14 条 / 7 个会话，整轮 38.6 s，期间无 liveness 停顿。vrelay：V put 191 MB 37.3 s（5.11 MiB/s），Mac get 23 s，sha256 一致，测试对象已删。V 主私聊收到更新说明并回复。

相对上一版 `startup-stall-usage-20261114`：6 个文件变化。

**经 VLab 发版 `sessions-stall-20261117`**（claude-monitor，dev `157db0cb`）
> 验收：shared VLab 2026-11-17 03:11-03:14 CST, dev 157db0cb (#607 #608 #609; 6 core dist files): Gateway pid 3766226 NRestarts 0. sessions.list {agentId:makaron,visibilityRowsOnly:true,configuredAgentsOnly:true} returned rows in 2.5 s round trip (server 269-320 ms). Real agent turns: agent:makaron:explicit:vlab-dev-sessions-stall-20261117-1794856334435 called sessions_search("验收") -> 25 results (answered…
- `core` combined-store-gateway-BwDhjbIt.js  9cb53296 → 0cbe8b81
- `core` openclaw-tools-BODVdJQD.js  0b8b6233 → 693e19be
- `core` session-accessor.sqlite-entry-BlklNPKQ.js  258aa1be → 7cba57ac
- `core` session-transcript-reconcile-j5qhAafV.js  85455fa4 → 468372b5
- `core` session-transcript-search-pRB2YScP.js  399b50e6 → 649662cd
- `core` sessions-read-C6mAMxyQ.js  5c84c606 → 5044b9b0

## startup-stall-usage-20261114

上线：2026-11-14 00:30 CST 生效（00:25 promote-to-v，漂移哨兵已更新，VLab 已 align；00:29 v-self-restart 等到空闲后停机，carry 8/8、预检 20 ms，00:30:23 listen、00:30:31 飞书就绪，NRestarts 0）  ·  tag `startup-stall-usage-20261114`

**摘要**：两处 Gateway 主线程长时间卡死。
- **#604 用量查询移出主线程**：11/12 22:00 一次「查 1 天」的 `usage.cost` 卡死 Gateway 468 s（9.1 不看日期范围，主线程同步统计 2.5 万会话、整读 457 MB 旧 rollup，回复后还整读转录），连带钉钉断线、Gateway 崩溃，断服约 18 分钟。现在 4 个 usage RPC 整个在低优先级子进程里跑，只读日期范围内有变动的会话，rollup 分批读。
- **#605 Dreaming 清理不再整表解析会话**：每次启动后 memory-core 的 Dreaming 清理（Dreaming 关着也跑）两次在主线程、写锁内解析全部 2 万条会话条目（1.85 GB）并整读 608 MB 转录，造成两次 35–50 s 停顿、堆冲到 7.6–8.4G，11/11 连续 OOM 也是它。回移上游修复，只看 dreaming 条目，判断放进 SQLite。

V 上核对（00:30–00:38）：
- 约 +350 s 那次停顿消失；启动后堆峰值 4.87 GiB（原来 7.6–8.4），之后常驻 RSS 1.9G（原来 5.3G）。
- **启动后约 1 分钟仍有两段停顿**（00:30:48–00:31:24 overdue 36 s，00:31:36–00:32:11 stalled 39 s），不是这两个修复覆盖的范围，已交 vds-bigsession-stall 继续查。
- 钉钉 `connected:true`（停顿后自己重连，无崩溃）、企业微信已认证、5 个 worker；`restart recovery claim changed` 0、`ended during restart recovery` 0、`Cannot reap` 0、未捕获异常 0。
- VLab 上 `usage.cost {agentId:makaron,days:1}` 6.7 s，在 nice 19 的 `usage-offload-child` 子进程里执行，主线程无停顿；一轮真实 /vds 正常。

相对上一版 `dingtalk-socket-guard-20261113`：7 个文件变化。

**经 VLab 发版 `startup-stall-usage-20261114b`**（claude-monitor，dev `b66fb271`）
> 验收：shared VLab 2026-11-14 00:15-00:23 CST, dev b66fb271 (#604 + #605): Gateway pid 922236 listen 00:15:44, NRestarts 0; through both Dreaming-cleanup windows (+55 s, +350 s) liveness/stall lines 0, RSS 0.77-0.78G (shared VLab session table is small, so this is no-regression; the V-scale benefit is from #605 candidate: stalls 71+60 s -> 4.5 s, RSS 6.4G -> 0.85G). #604: usage.cost {agentId:makaron,days…
- `core` commands-session-cost.runtime-C4rqe689.js  ad936731 → 149a2dc5
- `core` session-accessor.sqlite-lifecycle-dtL0ZEAl.js  f3f6fdfa → efa4604b
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  ea381f9d → 4f4cce65
- `core` session-cost-usage-C_mE_GAE.js  0514592d → 0581a16d
- `core` usage-C3nh9kcO.js  5b614d0a → 44c5f048
- `core` usage-offload-child-v1.js  — → 19297dc3
- `core` usage-offload-v1.js  — → f54e269d

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #605 fix(sessions): Gateway 启动后 Dreaming 清理不再整表解析会话（两次 35–50 s 停顿 + 堆 8G）
- #604 fix(usage): usage 报表移出 Gateway 主线程并按日期范围裁剪（11/12 卡死 8 分钟）

## dingtalk-socket-guard-20261113

上线：2026-11-13 12:42 CST 生效（09:55 文件装到 V，promote-to-v，漂移哨兵 0 发现，VLab 已 align；12:32 v-self-restart 重启，断服约 10 分钟，见下）  ·  tag `dingtalk-socket-guard-20261113`

**摘要**：钉钉断线重连时不再把整个 Gateway 打崩。11/08 10:08 和 11/12 22:08 两次 `uncaught_exception: Unexpected server response: 400` 都是钉钉插件 `stop()` 删掉了握手中连接唯一的错误监听，钉钉随后用 400 拒绝旧 ticket，没人接住；健康检查重启钉钉 6 s / 16 s 后崩溃，加上不干净退出后的全量库检查，每次断服约 9 分钟。现在 `stop()` 会补一个只记日志的错误监听并中止握手中的连接。上游 issue DingTalk-Real-AI/dingtalk-openclaw-connector#670 仍未修。11/12 那次的源头是 `usage.cost` 卡死 Gateway 8 分钟，另案处理。

重启经过：12:32:46 第一次启动 DB91 carry 8/8、22 ms 通过，但启动时 doctor 自动安装了配置里有、磁盘上没有的 `vercel-ai-gateway` 插件（该 provider 是 11/12 23:48–23:51 在 V 上直接加进 openclaw.json 的），随后按设计报 `plugin migration inputs changed during startup convergence` 退出 1；第二次启动因「上次退出不干净」做 8 库全量检查，300 s 超时退出；第三次 137 s 通过，12:42:07 飞书就绪。NRestarts=2。

V 上核对（12:45）：钉钉 `connection-DCvu-l09.mjs` = 78cf6f85；钉钉 `connected:true`、企业微信已认证；`restart recovery claim changed` 0、`ended during restart recovery` 0；12:45:23 一轮真实 /vds（codex + deepseek）完成；启动后堆峰值 7.66 GiB（12:44），随后 RSS 回落到 5.3G，无 OOM。

相对上一版 `remote-node-stable-20261111`：1 个文件变化。

**经 VLab 发版 `dingtalk-socket-guard-20261113`**（claude-monitor，dev `4c3b183e`）
> 验收：shared VLab 2026-11-13 09:50-09:53 CST: only DingTalk connection chunk under runtime npm project = 78cf6f85 (patched, loaded by Gateway pid 430482, NRestarts=0); dingtalk-connector[__default__] started and connected:true at 09:51:03; real /vds turn agent:makaron:explicit:vlab-dev-dingtalk-socket-guard-1794534784517 answered '收到 602' by vds-deepseek-flash. stop() crash path proven in candidate (old…
- `dingtalk` dist/connection-DCvu-l09.mjs  397c42c3 → 78cf6f85

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #602 fix(dingtalk): stopped Stream reconnect no longer crashes the Gateway (Unexpected server response: 400)
- #600 release: capture remote-node-stable-20261111

## remote-node-stable-20261111

上线：2026-11-11 15:05 CST 文件装到 V（promote-to-v，漂移哨兵 0 发现，VLab 已 align）；生效要等 Gateway 重启：V 上一次性 timer `remote-node-stable-idle-restart` 21:30 起走 v-self-restart 等空闲（最多 30 min，仍忙则放弃不重启）  ·  tag `remote-node-stable-20261111`

**摘要**：技能提示里的 Mac 节点那一行不再随笔记本睡醒而变。原来只列「此刻在线」的 macOS 节点，按连接顺序排；Tianyi Mac 经 ssh 隧道连 V，Mac 一睡就断、醒来重连排到最后，36 h 里这一行变了几十次，每次都让所有活跃 /vds 会话整份重收约 7.5 万字符的 workspace context（229 次重发里 84 次只因节点变化）。现在列已配对、7 天内出现过的 macOS 节点，按名字排序，离线节点保留最后一次探测结果，文案写明「睡着或离线时调用会失败」。重启后每个现有会话会因文案变化再收一次，之后不再因节点重发。`OPENCLAW_REMOTE_NODE_STABLE_ELIGIBILITY=0` 回到旧行为（要重启）。

V 上待核对（重启后）：Gateway 日志 `[gateway] ready`；一轮 /vds 正常；Tianyi Mac 睡醒之后，Codex rollout 里不再出现只因节点变化的 `<openclaw_workspace_context>` 重发。

相对上一版 `turnend-registry-20261110`：1 个文件变化。

**经 VLab 发版 `remote-node-stable-20261111`**（vds-idle-firsttext，dev `a1f242e2`）
> 验收：shared VLab 2026-11-11 14:46 CST: runtime remote-CiV-Qx_e.js = 5d169ac3 (patched); Gateway ready (pid 3141600); real /vds turn agent:makaron:explicit:vlab-dev-remote-node-stable-1794379525904 answered by deepseek/vds-deepseek-flash; VLab has no paired Mac node so the note is absent before and after; node flap behavior proven by candidate-531c7a91 (patch: 1 workspace-context delivery over 5 turns w…
- `core` remote-CiV-Qx_e.js  86731e90 → 5d169ac3

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #599 skills: Mac 节点睡醒不再改写提示词（paired macOS nodes 稳定展示）

## turnend-registry-20261110

上线：2026-11-10 17:36 CST（17:16 文件装到 V；v-self-restart 17:32 等到空闲后停机，151 s 就绪，workers 5，有 1 项告警：恢复冲突，见下）  ·  tag `turnend-registry-20261110`

**摘要**：两件事一次上线。
- **#589 agent 命令的资源隔离**：sidecar `v-agent-shell-cgroup.service`（17:1x 装上，不需要重启）把 OpenClaw exec 的 shell、服务 relay、Codex app-server 起的命令挪进 Gateway 单元下同级的 `agent-shell`，限 `memory.high` 12G、两块盘各 80 MB/s 读写。扫整个数据目录只拖慢它自己，不再挤 Gateway。什么都不拒绝、不杀。同时 Codex 回合正常结束时也回收它留在后台终端里的命令（以前只在取消/超时时回收），`OPENCLAW_CODEX_TURN_END_TERMINALS=keep` 关闭。
- **#579 新 worker 第一轮不再整表恢复两张登记表**：steering 租约先查请求方的索引行、owner 任务查询直接读库，只在兜底时恢复。`OPENCLAW_V_REGISTRY_LAZY_FIRST_TURN=0` 回到旧行为。

相对上一版 `workboard-full-context-20261110`：3 个文件变化。

**经 VLab 发版 `turnend-registry-20261110`**（claude-monitor，dev `9da16d18`）
> 验收：#579 新 worker（vlab-worker:0）第一轮 /deepseek 与第二轮耗时相当（5.5 s / 4.8 s 含 ssh），没有 12–19 s 的首轮恢复；sessions_spawn → sessions_yield → 子 agent 结果送回 → 回复「子 agent 结果：391」。#589 共享 VLab 的 Gateway 从 `state/npm/projects/openclaw-codex-8902d781d4` 加载 Codex 插件（不是发版目标路径），复制 V 字节进去并重启后复测：/vds `exec_command` 留在后台的 `sleep 4778`（后台会话 48724）在回合结束 5 s 内被回收；未打补丁时 `sleep 4777` 回合结束 42 s 后仍在跑。
- `codex` dist/run-attempt-D1hJO4fX.js  f67df60a → 23705af0
- `core` subagent-registry-C24yr_PF.js  1d9f45d6 → 52b3b571
- `core` task-registry-B4-CJZk7.js  6051d0be → 7d1871cc

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件和 sidecar 为准）：
- #589 agent 的命令进独立 cgroup + Codex 回合结束回收后台终端
- #579 首字：新 worker 第一轮不再整表恢复两张登记表
- #595 docs: captured-store 新 worktree 上手 + hooksPath 绝对路径陷阱

V 上验收（17:37–17:40，Gateway RPC 显式会话，未在群里发测试消息）：
- 回收：会话 `claude-turnend-accept-20261110` 用 /vds `exec_command` 起 `sleep 4779`（yield 1 s），回合 ok 后 5 s 内进程消失。
- 隔离：sidecar 日志 `moved pid … why=codex-command cmd=sleep 4779`；Gateway 重启后 sidecar 自己重建 `agent-shell`，Gateway 留在 `foreground`。
- 首轮：会话 `claude-registry-accept-20261110` 切 /deepseek，新 worker 第一轮从 Gateway 派发到模型调用 2.1 s（以前 5.4–5.7 s），第二轮 0.7 s；剩余约 1.4 s 是首次 MCP 目录连接。
- 重启告警：重启时私聊 `ou_0674d5a6…` 正有一轮在跑，重启后每条消息报 `restart recovery claim changed before agent adoption`（17:36–17:39 共 32 次）。17:39 按 10/12、10/15 的做法改库解开（session_nodes 与 entry_json 的 updatedAt 写同一毫秒、status→failed、清 restartRecovery* 与 activeWriterRunId；session_windows→failed；备份 `/root/incident-20261110-claim-wedge/before.json`），17:40 下一条消息正常进入 agent。根因仍是「重启时正有一轮在跑」的上游漏洞。
- 重启后冷启动停顿 40.7 s（17:35，与 02:12 同类，和本版无关）。

## workboard-full-context-20261110

上线：2026-11-10 02:07 CST（01:55 文件装到 V；v-self-restart 延后到 02:04 后等空闲，86 s 就绪，workers 5、postChecks 全 0、无告警）  ·  tag `workboard-full-context-20261110`

**摘要**：夜班卡（workboard 派出的会话）开始和普通聊天一样带上 V 的工作区上下文：AGENTS.md、SOUL、IDENTITY、USER、MEMORY。原来 workboard 派卡写死 `lightContext: true`，bootstrap 过滤后什么都不留，所以夜班卡从 Worker 时代起就没有 AGENTS.md（11/09 的卡 developer 指令约 6.6 万字符，只有记忆召回和技能列表两节）。改成所有 harness 同一份 system prompt，不按 harness 分别处理。回滚开关 `OPENCLAW_WORKBOARD_LIGHT_CONTEXT=1`（要重启）。

相对上一版 `compaction-image-skip-20261109`：2 个文件变化。

**经 VLab 发版 `workboard-full-context-20261110`**（claude-monitor，dev `58be3753`）
> 验收：VLab: workboard card v591a (Worker, 8b1b9b25) and v591b (/vds codex vds-deepseek-flash, f627fbb3) both answered R3=Speak up and SOUL=SOUL.md heading from bootstrap context, only tool workboard_complete; before #591 cards had no AGENTS.md. Evidence collected under config d53e088b; config then aligned to V default model (vds) and restored after accept.
- `core` runtime-api-1CCazqtv.js  62ecf47e → b1bdba86
- `core` workspace-BFk42BX6.js  5c74cd7c → e49f5b51

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #591 夜班卡和聊天一样带上 V 的工作区上下文（AGENTS/SOUL/IDENTITY/USER/MEMORY）

VLab 配置对齐：验收后把共享 VLab 的默认模型改成和 V 一样的 `deepseek/vds-deepseek-flash`（makaron 与 defaults），Codex 的 deepseek provider 重试次数改成 1。因为 accept 要求配置哈希等于暂存时的值，accept 时临时换回暂存时的配置（d53e088b，验收证据就是在它下面取得的），accept 后立即恢复对齐配置并重启 VLab。

V 上验收（11/10 09:00，第一张真实夜班卡，未发测试卡）：Gateway 02:04 重启后夜班空闲到 09:00。第一张卡 `372eb1d0`（GeeLark 定时发布投递）的 Codex rollout（09:00:27 开始）里出现 AGENTS.md 首行「AGENTS.md — Makaron Workspace Entry Point」；developer 指令 94,250 字符（11/09 约 66,000），workspace context 75,035 字符（11/09 61,985），多出的约 2.8 万与 VLab 量到的一致。该卡正常 `workboard_complete`（39 次请求，输入 329 万 token）；随后 5 张 GeeLark 投递卡同样带上 AGENTS.md，没有发消息或问用户的调用。Gateway 02:04 以来无 ≥30 s 停顿。成本与行为对比等上线后完成满 60 张卡再出（按 11/09 口径）。

## compaction-image-skip-20261109

上线：2026-11-09 23:05 CST（22:52 文件装到 V；v-self-restart 延后到 23:02 后等空闲，23:04 停机，86 s 就绪，workers 5、postChecks 全 0、无告警）  ·  tag `compaction-image-skip-20261109`

**摘要**：会话溢出自动压缩时，不再在 Gateway 主线程上重新缩放全部历史图片。原来 skill-workshop 复盘回合在 Gateway 里压缩大会话前，会把上百张图同步重编码一遍，而这些结果压缩时根本用不到。11/09 出现过两次：14:01 缩放 208 张、所有对话停 41 s；22:24 缩放 209 张、停 28.5 s。服务端 compact 端点那条路不变。开关 `OPENCLAW_COMPACTION_IMAGE_RESIZE_SKIP=0` 可以恢复原行为。

相对上一版 `cli-readonly-live-20261109`：2 个文件变化。

**经 VLab 发版 `compaction-image-skip-20261109`**（claude-monitor，dev `abd35ed8`）
> 验收：Shared VLab 2026-11-09 22:43-22:47 CST after deploy (history-image-prune 35009274, compact 517ec6df): dedicated session viewed three 2400x2400 PNGs with view_image (red/green/blue answered), then /compact: 'Compacted (58k -> 678)', journal shows 0 'Image resized' lines during compaction (the three >1200 px history images were not re-encoded); follow-up turn after compaction answered from the summa…
- `core` compact-gStBcHDe.js  54be6901 → 517ec6df
- `core` history-image-prune-Dg0CDQ4a.js  3e5c9c8b → 35009274

V 上验收：
- 专用会话 `agent:makaron:explicit:accept587-w`（固定 Worker flash，用 Gateway `agent` 接口，不进群）：先用 view_image 看三张 2400×2400 的 PNG，回答「红、绿、蓝」；再用 `sessions.compact` 压缩，返回 `compacted: true`，用时 25 s（主要是摘要模型调用）。压缩期间 journal 里 0 行 `Image resized`，Gateway 只有一次 5.8 s 的心跳延迟。测试图片已删。
- 第一次验收用的会话实际跑在 /vds（Codex）上，Codex 走自己的压缩路径，覆盖不到补丁，所以改用固定 Worker 的会话重做。第一次触发压缩时 CLI 握手超时：当时是重启后的冷启动窗口，23:06 有 33.5 s 停顿、23:10 有 23.5 s 停顿，之后恢复正常。
- 共享 VLab（22:43–22:47）同样通过：`/compact` 把 58k 压到 678，0 张缩放，压缩后的下一轮能正确回答。溢出场景的 A/B 对比（最长停顿 52.9 s → 1.2 s）见 PR #587 的 candidate 证据。

## cli-readonly-live-20261109

上线：2026-11-09 21:31 CST（21:29 文件装到 V；**不重启 Gateway**：CLI 每次是新进程，装上即生效；Gateway 持有写句柄，原本就不走快照，下次自然重启时加载新字节）  ·  tag `cli-readonly-live-20261109`

**摘要**：`openclaw status`、`nodes list`、`nodes status` 在 V 上每次 30–60 s、写 5–6 GB。原因是 CLI 读设备身份/令牌时把 593 MB 的状态库整库复制到 `~/.cache/openclaw`，Gateway 一直在写 WAL，复制前后 WAL 对不上就换目录重来，最多 10 次，最后失败、不带设备身份连 Gateway。现在属主相同、`-wal`/`-shm` 已存在时直接用只读连接读活库，不复制；快照目录按读者 pid 命名，属主已死且超过 10 分钟的由下一次快照分配回收。开关 `OPENCLAW_V_LIVE_WAL_READS=0` 退回旧路径。源码 `openclaw-versa` `versa/port-cli-readonly-live-20261109`（8e1a007ce88）。

**主机变更（不在 core 文件存档范围内，Tianyi 11/09 同意）**：
- 夜班 v-nightshift #42（main `3bddfed`，21:19 `ship.sh v`）：`NIGHTSHIFT_OPENCLAW_ENTRY` 改指 core，撤掉主机 drop-in `91-openclaw91.conf`（它把入口指向旧的 `/opt/openclaw-2026.9.1-v`，备份在 `backups/nightshift-workboard/20261109T131924Z-3bddfed…/legacy-entry-dropin.before`）。夜班发飞书通知走 `message send` CLI，20 s 超时撑不过整库复制，11/09 下午留下 7 份副本；现在和 Gateway、PATH 上的 CLI 是同一份 core。Gateway PID 1209984 未变。
- 删掉 `/home/openclaw/.cache/openclaw/` 下 4 份属主进程已退出的 `openclaw-sqlite-readonly-*`（19:03–20:19 留下，共约 2.3 GB）。修复后 CLI 不再分配快照，也就不会顺手回收它们。

相对上一版 `noop-mutation-nonterminal-20261109`：2 个文件变化。

**经 VLab 发版 `cli-readonly-live-20261109`**（cli-readonly-live，dev `59b97e1c`）
> 验收：共享 VLab 实测（lab-db91-parity，真实 167MB 状态库，连共享 Gateway 24993）：nodes list 2.05/0.95 s、nodes status 0.90 s、status 4.90/4.74 s，全部 rc=0，写盘 0–6 MB，无快照目录、状态目录文件不变；对照 OPENCLAW_V_LIVE_WAL_READS=0 的 nodes list 写 320 MB（两次整库复制）。真实回合 agent:makaron:explicit:vlab-dev-cli-readonly-live-1794230626324：exec date→回复同一时间，status ok。
- `core` openclaw-state-db-readonly-C7txILW9.js  07b28e22 → 6cc65a04
- `core` sqlite-readonly-location-BvtpsFvn.js  4a17b3a1 → 09ed27c7

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #586 lab: CLI 读设备身份不再整库复制状态库（status / nodes list 50 s → 3 s）

V 上验收（21:29，openclaw 用户，`/usr/local/bin/openclaw` = core）：
- `nodes list` 0.89 / 0.70 s、`nodes status` 0.71 s，写盘 0 MB；`status` 7.09 / 7.12 s、写 58 MB。全部 rc=0，没有新的快照目录。修复前同样命令 9–60 s、5.3–5.9 GB。
- `status` 剩下的 58 MB 不是状态库快照（目录没有新增），来源未查。

## noop-mutation-nonterminal-20261109

上线：2026-11-09 16:24 CST（15:57 文件装到 V；v-self-restart 延后到 16:12 后等空闲，16:16 停机、296 s 就绪，workers 5、postChecks 全 0；告警仍只有 GrokBot 群内双向桥，11/07 起的老问题）  ·  tag `noop-mutation-nonterminal-20261109`

**摘要**：回移上游 `f8db9be1a94`（#137036）。`write`、`edit`、`apply_patch` 在无改动时不再返回 `terminate: true`。原来这样一次多余的编辑会让这一轮直接结束，拿不到最终回答：/vds 的 Codex 插件会放掉回合，Worker 的循环会停。切换 /vds 后的第一张异常夜班卡 BH-ES-22（14:37）就是这样：交接文件没写就被 block。

**主机变更（不在文件存档和 parity 范围内，Tianyi 11/09 同意）**：
- `/usr/local/bin/openclaw` 15:52 从旧安装 `/opt/openclaw-2026.9.1-v/openclaw/openclaw.mjs` 改指到 Gateway 跑的 core `/opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/core/openclaw.mjs`。这样 agent exec、`v-self-restart`、企微接管卡调用的 CLI 和 Gateway 是同一份代码，也用上了 #530 的快路径。
  - 改前用 `v-self-restart --check` 在 core CLI 上校验过；改后 openclaw 和 root 两个用户的 `gateway call health`、`cron list` 都正常。
  - 回滚：`ln -sfn /opt/openclaw-2026.9.1-v/openclaw/openclaw.mjs /usr/local/bin/openclaw`。
- 删掉 `~/.cache/openclaw/` 下 6 份进程已退出的 `openclaw-sqlite-readonly-*` 状态库副本（各 576 MB，共约 3.4 GB）。这些是 `status` / `nodes list` 被杀后留下的，根因另开 session 修。

相对上一版 `codex-watchdog-relay-20261109`：2 个文件变化。

**经 VLab 发版 `noop-mutation-nonterminal-20261109`**（claude-monitor，dev `702f3301`）
> 验收：Shared VLab 2026-11-09 15:54-15:57 CST after deploy (sessions 47372f1d, core-coding-tools 981e50c5): Worker dedicated session wrote a file, made a deliberate no-op edit (tool returned 'No changes made ... identical'), then continued to exec and replied NOOP_CONT_W1 (vlab-dev-1794210878374) — before the fix a lone no-op edit ended the turn. /vds explicit sessions on VLab expose exec_command/apply_p…
- `core` core-coding-tools-DYAE1EWB.js  e5d69236 → 981e50c5
- `core` sessions-CHgQo4vL.js  163893d1 → 47372f1d

V 上验收：
- 测试群 oc_260a…（临时切到 Worker，`/model deepseek/deepseek-flash --runtime default -s`）：先 write，再做一次无改动 edit，工具返回 `No changes made … identical`；这一轮继续执行 exec，回复 NOOP_ONLINE_W（16:25）。测完切回 `/vcodex`。
- 共享 VLab（15:54–15:57）：Worker 专用会话同样通过（NOOP_CONT_W1），journal 里 0 次 `terminal dynamic tool result`。VLab 的 /vds 显式会话没有 OpenClaw 的 edit/write 动态工具，测不到 Codex 那条路；但 Codex 只在工具结果带 `terminate` 时才放掉回合，补丁去掉的正是这个标记，所以 Codex 也覆盖到了。
- /vds 监控加了 `turn released after terminal dynamic tool result` 告警，用来盯真实夜班流量。

## codex-watchdog-relay-20261109

上线：2026-11-09 12:23 CST（12:18 文件装到 V；v-self-restart 12:21 停机写配置、101 s 就绪，workers 5、postChecks 全 0；唯一告警是 GrokBot 群内双向桥 stream，11/07 23:32 起就在报错，与本次无关）  ·  tag `codex-watchdog-relay-20261109`

**摘要**：makaron 的默认模型从 Worker flash 改成 /vds（Codex + DeepSeek flash），交互群、夜班 Workboard 卡、没写模型的 cron、子 agent 一起切过去（Tianyi 11/09 定，不灰度）。同时上两处 Codex 保护：① 模型请求一直不应答时回合有界结束、交给回退（#534，此前可超过 930 s 无回复）；② hook relay 期限从进程启动算，启动晚了也会先拒绝而不是让工具照常执行（#582）。

**配置变更（不在文件存档和 parity 范围内）**：`agents.defaults.model.primary`、`agents.entries.makaron.model.primary` → `deepseek/vds-deepseek-flash`，回退保持 `[openai/gpt-6-luna]`；makaron `codex-home/config.toml` 的 `[model_providers.deepseek]` 加 `request_max_retries = 1`、`stream_max_retries = 1`（备份 `config.toml.bak-vds-default-20261109`）。worker 那份配置未改。写死 flash 的 cron 仍在 Worker。重启后用 `sessions.patch {model:null}` 复位了 38 个最近一次运行是 /vds 的手动覆盖会话（37+1，逐个核对 resolved=vds），让它们拿回回退；/vcodex、/vcc 的手动选择不动。

相对上一版 `vds-tasks-rowindex-20261108`：2 个文件变化。

**经 VLab 发版 `codex-watchdog-relay-20261109`**（claude-monitor，dev `ce84c818`）
> 验收：Shared VLab 2026-11-09 10:53-10:56 CST after syncing the Gateway Codex copy (run-attempt f67df60a) and restart: /vds dedicated session ran a foreground 'sleep 120' through the hook relay (1a9524b6) past the 90 s provider timeout without interruption and replied WD534_LONG_OK + timestamp (vlab-dev-1794192868195); Worker session exec reply WORKER_OK (vlab-dev-1794192869769); journal since 10:53 has …
- `core` native-hook-relay-cli-DTqrikhm.js  dc73ce92 → 1a9524b6
- `codex` dist/run-attempt-D1hJO4fX.js  71a11b78 → f67df60a

V 上验收：
- 上线前（V，Tianyi 同意，Gateway `agent` 接口一次性会话，6 步夜班形态任务：生成并读回 300 行文本、两次 sleep 20、写读 JSON、写报告）：c24 Worker 完成 p50/p90/max 65.6/92.9/101.7 s，/vds 72.1/79.4/84.8 s，两边 24/24；第二轮 /vds（12:07，加心跳闸门和 3 分钟收尾观察）78.6/81.9/84.2 s，24/24，心跳延迟仅一次 4.2 s。第一轮之后 10:43:46 出现过一次 39 s 主线程停顿，第二轮没有复现，原因未定。
- 上线前基线（11/08–11/09 飞书真实消息，发出→第一段回答）：Worker flash n=158 p50 20.0 s、p90 91 s；/vds n=41 p50 13.4 s、p90 44.5 s。
- 测试群 oc_ede0…（复位覆盖后不带手动模型）：exec 回合 12:27 回复可见，卡片 Runtime codex、Model vds-deepseek-flash，日志无 `configured fallbacks disabled by user model override`。
- cron：测试群一次性 `--model deepseek/vds-deepseek-flash` 任务跑在 codex harness，lark-cli 读日历、邮件都成功（10:50）。
- 共享 VLab：120 s 前台工具未被看门狗打断、relay 超时 0（见上）。故障路径（挂起/断流 95–100 s 回退、晚启动 relay 被拒）是 candidate 证据，见 #534/#536。
- 待观察：切换后第一张真实夜班卡的 harness 与完成情况；语音通话还没测。

## vds-tasks-rowindex-20261108

上线：2026-11-08 18:43 CST（18:38 文件装到 V；v-self-restart 等到空闲重启，18:43:06 就绪，workers 5、postChecks 全 0）  ·  tag `vds-tasks-rowindex-20261108`

**摘要**：两处 Gateway 主线程减负，/vds 高并发下明显变快。① /vds（Codex）每回合不再把全部任务（V 上约 1.9 万条）克隆排序后再过滤，改为先过滤再克隆（#574）。② 建会话行（会话事件快照、列表、状态）时子 agent run 走索引，不再两次扫整个注册表（1.3–1.6 万个 run），Worker 和 /vds 都受益（#578）。#576（插件启用判断记忆，成对 A/B 约 25 ms/回合）收益太小未上。

V 上验收：
- 上线前后同法对比（11/08，经 Tianyi 同意在 V 上压测：Gateway `agent` 接口给 10 个一次性显式会话各先 `/vds` 再并发派 3 步 exec 任务，不进任何群；上线后在重启 23 分钟后、避开 19:00 定时任务）：

| /vds 10 并发 | 上线前 18:14 | 上线后 19:06 |
|---|---|---|
| 到第一次调用工具 | 12.8–15.0 s，p50 14.1 | 7.6–9.0 s，p50 8.1 |
| 完成 | 47.8–51.9 s，p50 49.8 | 41.9–44.0 s，p50 43.3 |
| Gateway RSS 峰值 / 停顿 | 2.4 GB / 0 | 2.6 GB / 0 |

  两次是不同时段的单独运行（DeepSeek 时延会有波动），幅度与 VLab 成对 A/B（#574：c10 到首个工具快 2.6–6.6 s）一致。
- 测试群 oc_260a… `/vds`：三个并行 echo 正确回复；派两个可见子 agent 后 yield，18:46 最终卡片带两个结果；重启后 owner changed / 绑定报错 / settle wake failed 均为 0。测完切回 `/vcodex`。
- 共享 VLab（18:27–18:40）：/vds 并行工具、子 agent 交回、sessions.list、Worker 冒烟均正常，journal 无报错。

相对上一版 `loopback-early-status-20261108`：3 个文件变化。

**经 VLab 发版 `vds-tasks-rowindex-20261108`**（vds-tasks-rowindex-20261108，dev `84ce10f4`）
> 验收：共享 VLab 验收 2026-11-08 18:27–18:40 CST（#574 #578，dev 84ce10f4）。部署后 Gateway 就绪、journal 无 TypeError/uncaught。/vds（codex）三个并行 echo 正确回复；/vds 父会话派 2 个可见子 agent 后 sessions_yield，最终回复 VTR_FINAL VTR_SA VTR_SB；sessions.list 正常（20 行，8 行带子 agent 信息）；Worker exec 冒烟 VTR_W 正常。性能证据见 #574/#578 的 VLab 成对 A/B（c10 到首个工具快 2.6–6.6 s；每回合约 95 ms），上线后在 V 上用同法 /vds c10 前后对比（上线前基线 V 18:14：首个工具 p50≈14.1 s、完成 p50≈49.8 s）。
- `core` plugin-sdk/agent-harness-task-runtime.js  50dc439b → 595673bc
- `core` session-utils-list-BUP03AzS.js  a6d40fb5 → 5392dd65
- `core` subagent-registry.store.sqlite-hzGu4QSk.js  4bc27059 → 23154eac

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #578 perf(gateway): 会话行选子 agent run 走索引，不再两次扫整个注册表
- #574 perf(gateway): Codex 回合先过滤再克隆任务，不再整表克隆
- #580 release: 捕获 loopback-early-status-20261108 并补 CHANGELOG

## loopback-early-status-20261108

上线：2026-11-08 17:10 CST（17:05 文件装到 V，避开 17:00 定时任务；v-self-restart 等到空闲，17:05:51 重启，17:10:37 就绪，workers 5、postChecks 全 0）  ·  tag `loopback-early-status-20261108`

**摘要**：两件事一次重启上线。① /vcc（claude-cli）的定时任务点名要 `exec` 时，经 MCP 回环调 OpenClaw exec 不再报「Secret egress proxy requires an admitted agent run instance」（#573）：十二家群「每日当天行程置顶」从 11/06 08:00 起每天连 `echo ok` 都失败、lark-cli 一次没跑起来。② Worker 回复的第一个可见事件是工具调用时，模型一开始流工具调用就推「正在 …」状态行，不再等参数流完（#575）。

V 上验收（测试群 oc_260a…，lark-cli 以 Tianyi 身份）：
- 上线前基线：#575 V 11/05–07 工具类回复「工具事件 → 卡片开始」P50 0.55 s / P90 1.86 s；#573 当天 claude-cli 转录里 egress 报错 13 处。
- #575：测试群切到默认（`/model deepseek/deepseek-flash --runtime default -s`，Runtime vlab-worker），三条「exec sleep 2 && echo」消息，「工具事件 → 卡片开始」3 / 3 / 250 ms；卡片开始 → 创建完成 540–613 ms 是飞书接口耗时。
- #573：测试群建一次性定时任务（isolated、`--model anthropic/claude-opus-5-5`、`--tools exec,message`，与置顶任务同形），17:15 运行：转录里是 `mcp__openclaw__exec`，`echo EXEC_OK_573` 与 `lark-cli im +chat-list` 都成功（rc=0），无 egress 报错，回复「EXEC=成功 LARK=成功」；任务运行后自动删除，测完测试群切回 `/vcodex`。十二家的真实任务明早 08:00/08:05 自然运行时再确认。
- 未覆盖：共享 VLab 上没有复测飞书（入站被同 appId 的 versa-mirror95 分走）和 secret egress（VLab 未开）。

相对上一版 `restore-narrow-settle-parallel-20261108`：4 个文件变化。

**经 VLab 发版 `loopback-early-status-20261108`**（loopback-early-status-20261108，dev `0bd3a629`）
> 验收：共享 VLab 验收 2026-11-08 16:47–16:58 CST（#573 #575，dev 0bd3a629）。部署后 Gateway 就绪；Worker 工具回合冒烟（exec echo LES_42 → 回复 LES_42）正常。#575 飞书端到端证据为 PR 内 candidate 三组 A/B（V 飞书插件 + vlab-worker + 假飞书，工具回合卡片首推 3469→1887 ms，正文路径不变，开关关闭=改前）；共享 VLab 的飞书入站此时被 versa-mirror95（同 appId cli_aae2c999，16:54 启动）分走，未在共享 VLab 复测飞书。#573 的 secret egress proxy 在共享 VLab 未开启、且无 claude 登录，证据为 PR 内 candidate 对照（candidate-214db0f2 改前…
- `core` agent-runner.runtime-CAdsMsQt.js  09f1b500 → ec866319
- `core` builtin-openclaw-zQV8Wwjr.js  a44b846a → 10af16f4
- `core` mcp-http-BL3X6y4w.js  6a1e20fc → c10aece4
- `core` tool-resolution-Con11qMn.js  aa63296c → 055335eb

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #575 首字：工具调用一开始就推状态行（early-tool-status 在 V 当前字节上重建 + 飞书端到端 A/B）
- #573 fix(vcc): 定时任务里 OpenClaw exec 报 Secret egress proxy requires an admitted agent run instance
- #572 release: 捕获 fallback-dsml-subagent-wake-20261108 与 restore-narrow-settle-parallel-20261108 并补 CHANGELOG

## restore-narrow-settle-parallel-20261108

上线：2026-11-08 10:04 CST（09:56 文件装到 V；v-self-restart 等到空闲，10:00:04 重启，10:04:42 就绪。10:08:35 Gateway 因钉钉 WebSocket 握手 400 未捕获异常崩溃一次，10:08:41 自动拉起，见下）  ·  tag `restore-narrow-settle-parallel-20261108`

**摘要**：三件事一次重启上线。① 新 worker 第一轮不再逐个整读 1.5 万个夜班子会话（#567）：V 上新 worker 第一轮「回合开始 → 第一次调模型」从 p50 20.2 s（11/07 起 46 次，最长 24.8 s）降到上线后 2.9–5.7 s（7 次，p50 约 3.3 s），后续回合不变（0.4–0.5 s）。② 11/07 群 oc_a59571a2 卡住的子 agent 不再每分钟报 owner changed（#571，补 #569 漏掉的「找不到任务行」）：上线前约 400 次/小时，上线后 0；四个 11/07 子任务标为失败不交付，f33f3d59 停在 suspended。③ /vds 允许 DeepSeek 一次发多个互不依赖的工具调用（#570）。

V 上验收（测试群 oc_260a…，lark-cli 以 Tianyi 身份）：
- 上线前基线：新 worker 第一轮 p50 20.2 s；owner changed before settlement 400 次/小时、before suspension 31 次/小时。
- #570：10:05 /vds 三个 echo 的工具调用 call_00/01/02 在 344 ms 内由同一次模型回复发出，输出正确；V 上目录为 70e6e032，读它的 Codex app-server 10:05:16 启动（重启后）。注意 DeepSeek 在上线前也偶尔会一次发多个调用（06:11 两个 sessions_spawn），单次观察不足以单独证明开关效果，VLab candidate 的请求数对照见 #570。
- #569/#571：10:26 /vds 父会话派两个可见子 agent 后 yield，10:28 最终卡片带两个结果，日志有 `announce:requester-settle`；崩溃恢复后无 owner changed、无绑定报错、无 settle wake failed。
- #567：见摘要。11:00 前后经 Tianyi 同意在 V 上做了压测（显式测试会话 `agent:makaron:explicit:loadtest-*`，经 Gateway `agent` 接口并发派 3 步 exec 任务，不进任何群）：12 并发 12/12 完成（37–44 s），24 并发 24/24 完成（36–56 s），池子 5→9 个 worker；**按需新开的 worker（编号 5–7，开出后 2–3 s 就接回合）第一轮 4.6–4.7 s**，上线前同类按需 worker 为 19.7–24.8 s；原有预热 worker 首次接回合 4.6–5.0 s。全程 Gateway RSS ≤2.5 GB、无卡顿、主机可用内存 ≥42 GB。
- 测完测试群切回 `/vcodex`。

**上线后事故：Gateway 崩溃一次（与本次改动无关）**
- 10:00 重启正赶上周日 10:00 的定时任务，加上冷启动，10:06–10:08 RSS 涨到 10.5 GiB（03:12 那次重启后最高 7.3 GiB），主线程卡 17–26 s。
- 卡顿期间钉钉 stream 连接器用一次性 ticket 重连，握手被拖慢后钉钉返回 400，ws 抛出的 `Unexpected server response: 400` 没被接住，Gateway 10:08:35 退出（stability bundle `openclaw-stability-2026-11-08T02-08-35-114Z-3475749-uncaught_exception.json`），10:08:41 由 systemd 拉起。V 上第一次出现这种崩溃。
- 影响：10:08 约 15 个回合（主要是 10:00 的定时任务）报 Worker stream ack 超时；崩溃时残留的 Codex 进程随后消失，没有 Cannot reap。10:14–10:21 第二次冷启动卡 18–37 s，10:22 起平稳。
- 待修：钉钉连接器握手失败要被捕获而不是让进程退出。

相对上一版 `fallback-dsml-subagent-wake-20261108`：3 个文件变化。

**经 VLab 发版 `restore-narrow-settle-parallel-20261108`**（restore-narrow-settle-parallel-20261108，dev `5663f367`）
> 验收：共享 VLab 验收 2026-11-08 09:31–09:36 CST（#567 #570 #571，dev 5663f367）。部署后 Gateway 就绪，测试会话回复「收到-RNSP」。#570：/vds 三个互不依赖的 echo 在同一次模型回复里发出（call_00/01/02，185 ms 内），全程 2 次模型往返，输出正确；VLab Gateway 的 Codex 副本已手动同步 70e6e032（备份 .bak-before-570）。#569/#571：/vds 父会话派 2 个 visible 子 agent（sleep 30/45）后 sessions_yield，最终回复带两个结果；部署后 journal 无绑定错误、无 owner changed、无 settle wake failed。#567：重启后新 worker 第一轮 3.5 s、1.8 s 正常…
- `core` session-accessor.sqlite-entry-BlklNPKQ.js  789fca01 → 258aa1be
- `core` subagent-completion-admission.store-JmpNDYTF.js  8f8adebe → 55aa7576
- `codex` dist/v-deepseek-model-catalog.json  6df9d13d → 70e6e032

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #570 codex: let /vds batch independent tool calls
- #567 首字：新 worker 第一轮不再逐个整读子 agent 会话（每个新 worker 省约 15 s）
- #571 fix(subagents): #569 补漏——找不到子 agent 任务记录时也只在登记表里标失败

## fallback-dsml-subagent-wake-20261108

上线：2026-11-08 03:12 CST（文件 03:03 前推上 V；03:03 第一次重启在 Gateway 停机前取消，补完共享 VLab 功能验证后 v-self-restart 等空闲，03:12:24 就绪）  ·  tag `fallback-dsml-subagent-wake-20261108`

**摘要**：三个用户能感知的修复一次重启上线。① 工具跑完后 DeepSeek 持续 5xx 时，Worker 把这一轮交给回退链，由 luna 按转录续写，不再干等后报错（#566）。② DeepSeek 把工具调用写成带空格的 DSML 文本时，改为真的执行，不再把这段文本显示给用户（#568）。③ 父会话 yield 后，可见子 agent（`sessions_spawn visible=true`）的结果能交回父会话：11/07 群 oc_a59571a2 的 /vcc 父会话派出 4 个子 agent 后一直没收到结果（结算唤醒按函数对象判断是不是同一个 Gateway，混合批次被拒；Gateway 的 `cli` 任务行又让放弃时每分钟抛一次 owner changed）（#569）。

V 上验收（测试群 oc_260a…，lark-cli 以 Tianyi 身份发送）：
- 冒烟：03:14 发「只回复 收到-0313」，03:16 回复（冷启动约 2 分钟）。
- #569 /vds：06:12:01 父会话 `sessions_yield`，两个可见子 agent（sleep 60/90）完成后 06:13:45 跑 `announce:requester-settle:…:yield-1`，最终卡片带两个结果，无绑定报错。
- #569 /vcc（claude-cli，与 11/07 同一 runtime）：08:55:14 `sessions_yield` 返回 yielded，两个可见子 agent 完成后 08:57:04 收到子 agent 回报，08:57 最终卡片带两个结果。测完测试群切回 `/vcodex`。
- #566、#568 线上没有可主动制造的触发条件（需要 DeepSeek 真的 5xx / 输出 DSML 文本），重启后至撰写时没有出现，待真实流量确认；VLab 证据见下。
- 未修好：11/07 卡住的那批（284f7211 等 4 个）以及 11/08 00:18 的 f33f3d59 仍每分钟重试（找不到 subagent 任务行，taskId 为空），由 #571 修。
- 重启后 Gateway 停顿：03:15 冷启动一次 35 s，03:16 chat.history 103 s；之后每小时 8–11 次、最长约 5 s，与发布前相同。

相对上一版 `cron-default-owner-tools-20261107`：8 个文件变化。

**经 VLab 发版 `fallback-dsml-subagent-wake-20261108`**（fallback-dsml-subagent-wake-20261108，dev `1b6c2956`）
> 验收：共享 VLab 验收 2026-11-08 02:58 CST（#566 #568 #569，dev 1b6c2956）。部署后 Gateway 正常，测试会话回复「收到」(agent.wait ok)；9 个文件为补丁后字节。功能证据：#566 candidate-313c90ad（工具后 DeepSeek 5xx 由 luna 接续，8/8）；#568 candidate-836310c8（带空格 DSML 文本工具调用改为执行，8/8）；#569 candidate-12675a66 对照 candidate-6aeb06bf（两个可见子 agent 在 yield 父会话下交回结果 vs 绑定被拒）。
- `core` embedded-agent-DaSvA-Yk.js  21df02d9 → 182c175c
- `core` gateway-request-scope-CmMd3nUp.js  7a0b33d9 → 154750fe
- `core` model-fallback-runner-DOsPfj4O.js  3fd62e08 → eb417c8a
- `core` subagent-completion-admission.store-JmpNDYTF.js  c106a6ce → 8f8adebe
- `core` node_modules/@openclaw/ai/dist/openai-completions-stream-DZjwK8vp.mjs  9808e03c → a66edfc5（#568；捕获排除 core 的 node_modules，这一行按 VLab 发版记录手写，V 与 VLab 上的字节已核对）
- `worker` harness-failure.mjs  89419679 → 4de8c46e
- `worker` index.mjs  1bf070dc → 9619b65f
- `worker` worker-pool.mjs  f6ca5d76 → dcfc36ff
- `worker` worker.mjs  198bd1f5 → f90826ec

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #568 fix(deepseek): 带空格的 DSML 文本工具调用改为执行，不再显示给用户（+ PI 缺口报告）
- #569 fix(subagents): 子 agent 结果交不回父会话（结算唤醒绑定 + owner change 循环）
- #566 fix(fallback): 工具跑完后 DeepSeek 一直 5xx 时交给 luna 从转录续写

## cron-default-owner-tools-20261107

上线：2026-11-07 14:19 CST（文件 14:15 推上 V，14:19:50 空闲重启生效）  ·  tag `cron-default-owner-tools-20261107`

**摘要**：V 在群里建的普通定时任务（没指定工具）走 Claude 时用不了 Bash 和读写文件：建任务时自动存下的工具清单不含 Claude 自带的工具，运行时整组被关掉（19:30「X 每日两帖草稿」因此一直改不了项目页）。移植上游 #162432：这类任务运行时按 `*` 处理，跟所属会话聊天时拿到的工具一样；显式指定工具的任务、脚本和条件触发不变，已存数据不改。

相对上一版 `delete-cleanup-vcc-steer-20261106`：2 个文件变化。

**经 VLab 发版 `cron-default-owner-tools-20261107`**（cron-default-owner-tools-20261107，dev `3dba893b`）
> 验收：共享 VLab 验收 2026-11-07 14:07 CST（#563，dev 3dba893b）。部署后 Gateway 正常，测试会话回复「收到」(agent.wait ok)；两个文件含 cron-default-snapshot-runs-as-owner-v1。功能证据：candidate-45c99b20（自动工具清单 + account 策略的 claude-cli 定时任务，原生 Bash 放行并写出文件）对照 candidate-db19205a（同样任务被拒 unavailable to this run）。
- `core` isolated-agent-BxeXdw5A.js  2613b147 → 26104bd3
- `core` scheduled-tool-policy-WcH3cpLk.js  b788e48c → fab1fdca

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #563 fix(cron): 普通定时任务在 Claude 下也能改文件（运行时用所属会话的工具）
- #562 release: 捕获 delete-cleanup-vcc-steer-20261106 并补 CHANGELOG

## delete-cleanup-vcc-steer-20261106

上线：2026-11-06 02:03 CST（文件 01:36 装到 V；01:36 第一次 v-self-restart 等空闲 15 分钟未果放弃，01:53 重试，02:01 等到空闲停机，02:03:13 就绪）  ·  tag `delete-cleanup-vcc-steer-20261106`

**摘要**：两件事一次重启上线。① /vcc（claude-cli）回复进行中发的消息现在会插进当前回合（#561）：消息写进正在运行的 Claude Code 常驻进程，工具运行中插话在同一回合吸收；回答收尾时插话由 Claude 接着跑一轮，算在同一条回复里。以前一律等回复结束后单独再答。② `sessions.delete` 不再为插件状态清理整表读 entry_json（#559，V 规模每次约 2.6 GB），deleteAfterRun 定时任务和手动删会话受益。

V 上验收：
- /vcc 插话（测试群 oc_260a…，claude-opus-5-5/claude-cli）：发「用 Bash 运行 sleep 45…」，25 s 后插话「加上 BANANA」→ 只有一条回复 `om_x100b61f81b44fca0ce4e7e4521ce369`「STEP1 完成 BANANA」，V 自述插话在回合进行中收到；日志该会话只有一次 cli exec（50 s），插话没有另起一轮。同时段另一个 /vcc 会话正常完成。测完测试群已切回 `/vcodex`。
- 删会话：重启后 3 次 cron 清理删除（02:05、02:11、02:20）每次 2.0–2.1 s，没有 rss_growth；重启后到 02:23 还没有 sessions.delete RPC 调用，#559 那条路径在 V 上待真实流量验证（VLab：6.5 s / +287 MB → 2.7 s / +49 MB）。
- v-self-restart postChecks 全 0，workers 5 个就绪；哨兵 stall 0。重启后 50 s 和约 6 分钟各有一次 22 s 的 makaron 写入卡顿，前两次重启同样出现，属已有启动期行为。
- 未覆盖：/vcc 带图片的插话、node 派发与托管进程路径仍是排队；vlab-worker（V 默认运行时）不支持插话。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/delete-cleanup-vcc-steer-20261106-20261105T173107` + 重启。

相对上一版 `session-delete-admission-20261105`：3 个文件变化。

**经 VLab 发版 `delete-cleanup-vcc-steer-20261106`**（delete-cleanup-vcc-steer-20261106，dev `2a1ab0ad`）
> 验收：共享 VLab 验收 2026-11-06 01:30 CST（#559 + #561，dev 2a1ab0ad）。sessions.delete（实例 CLI，空闲临时会话）：Gateway 内 2,689 ms，VmRSS +49 MB；上线前同样测试 6,467 ms、+287 MB。群 B 可见回复 om_x100b61ff9d95b0a4cfea77dd10b40c4「DCV-OK」（vds-deepseek-flash/codex）。/vcc 插话：VLab 的 Claude 登录所在组织关闭了订阅访问，无法跑真 Claude；由 candidate-8053e38d（私有挂载命名空间 + 假 Claude Code，A/B/C 全过）与基线 candidate-7fcb802f 验证，上线后在 V 测试群实测。#559 由 candidate-e2cb6ab8 对照 cand…
- `core` execute.runtime-DRmvah87.js  106738fa → 1c8902ac
- `core` extensions/anthropic/agent-sdk.runtime.js  1372aaa4 → 7c1fa81c
- `core` session-accessor-K0XuW6ln.js  30c7b9d6 → a854b511

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #561 fix(claude-cli): /vcc 回合进行中的插话（steer）进入当前回合
- #559 fix(sessions): sessions.delete 不再为插件清理整表读 entry_json（V 上每次约 2.6 GB）
- #560 release: 捕获 session-delete-admission-20261105 并补 CHANGELOG

## session-delete-admission-20261105

上线：2026-11-05 23:35 CST（文件 23:18 装到 V，v-self-restart 23:33 提交、等空闲 2 s 后停机，23:35:41 就绪）  ·  tag `session-delete-admission-20261105`

**摘要**：V 每次删会话（主要是定时任务跑完删自己的临时运行会话，11/04 一天 132 次）都要把 session_nodes 全表 entry_json 读进内存（约 2.5 GB）并卡主线程约 9 s，这是每 10–30 分钟一次 rss_growth critical 的来源。#558 让准入保护集合按 key 精确读，并在不删 transcript 时跳过两次整表读。

V 上验收：
- 测试群 oc_260a… 回复 `om_x100b61fe622b0ca0ce1d78bbc2b52f3`「SDA-V-OK」（gpt-6.1-sol/codex）；v-self-restart postChecks 全 0，workers 5 个就绪。
- 重启后真实删除 3 次（23:38、23:42、23:53「F页面审核接续失败恢复」）：每次 1.95–2.03 s（以前准备 6–7 s + 事务 1.8–2.0 s ≈ 9 s），后两次没有 rss_growth；23:38 有一次 warning 级 rssGrowth 942 MiB，在重启后 2.5 分钟内。
- 重启后 50 s 和约 6 分钟各有一次 48 s / 22 s 的 makaron 写入卡顿，上一次重启（11/05 00:48）同样出现 50 s / 21.5 s，属已有的启动期行为，不是本次引入。
- 未覆盖：剩下约 2 s 是删除事务里 survivingNodes 整表扫描（需反向索引，后续）；sessions.delete RPC 路径（archiveTranscript:true）在 VLab 小库上每次仍 +~290 MB，疑似还有整读，已交 gw-rss-growth 会话追查。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/session-delete-admission-20261105-20261105T151831` + 重启。

相对上一版 `feishu-card-open-20261104`：2 个文件变化。

**经 VLab 发版 `session-delete-admission-20261105`**（session-delete-admission-20261105，dev `68e19995`）
> 验收：共享 VLab 验收 2026-11-05 23:17 CST（#558，dev 68e19995）。部署后两个 dist 文件 sha256 = after（2dce5e13…/f3f6fdfa…），parity 只差这两个文件。删会话：vlab.mjs test 建临时会话后用实例 CLI gateway call sessions.delete 删除 3 次（含另一回合在跑时、删正在跑的会话、空闲时），均 ok/deleted:true，Gateway 内 sessions.delete 6.5 s，回合被正确中止（Reply operation aborted by user），Gateway 无报错。群 B 可见回复：om_x100b61fdae408ca0cecd78f79170b7c「SDA-OK」（vds-deepseek-flash/codex）。cron 清理路径（11…
- `core` session-accessor.sqlite-lifecycle-dtL0ZEAl.js  1fbfab20 → f3f6fdfa
- `core` session-history-eviction-d5aiCsHS.js  0c43970f → 2dce5e13

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #558 fix(sessions): 删会话不再整表读 entry_json（每次 2.5 GB、约 7 s）
- #556 release: 捕获 feishu-card-open-20261104 并补 CHANGELOG（含 feishu-card-images）

## feishu-card-open-20261104

上线：2026-11-05 00:50 CST（文件 00:38 装到 V，v-self-restart 00:46 提交、等空闲 32 s 后重启，00:50:15 就绪）  ·  tag `feishu-card-open-20261104`

**摘要**：飞书里 V 可以自己决定什么时候把回复做成卡片：一组数字、几个关键指标、几个选项对比、行程安排或有好坏状态时，整条回复写成一个卡片 JSON 2.0，渠道原样发出、组件不限（图表、指标卡、分栏、时间线、标签、折叠），由进度卡原地定稿成这张卡，不删除重发；飞书拒收时退成同内容的文字。闲聊、短答、罗列信息仍是文字。插件之外，V 工作区（V 自己的 git，`5d17029d`）同时加了 AGENTS.md「飞书卡片 UI（自己决定什么时候用）」一节和 `skills/feishu-channel-cards/references/reply-cards.md`，没有这两处 V 不会主动出卡。Tianyi 定为试用一周（到 11/12），已在测试群告诉 V 并让它记进记忆、到期给小结。

V 上验收（测试群 oc_260a…，gpt-6.1-sol/codex）：
- 「这周花了：餐饮 820、交通 260、购物 1150，预算是 2000，帮我看看」，没提卡片：回复 `om_x100b618269bd2ca0cef696e5b0a630d` 是 V 自己选的卡片，标题「本周已花 ¥2230，超预算 ¥230」、预算/已花/超出三个指标、柱状图、占比与建议，一条消息定稿。
- 闲聊「明早喝咖啡还是茶」：回复 `om_x100b618262f5c8a0b4ce6367be40ad8` 仍是普通文字卡带脚注。
- 重启后日志 model card rejected、200570、300309、Final replace failed 均为 0；v-self-restart postChecks 全部为 0，workers 5 个就绪。
- 未覆盖：/vds、/vcodex、/vcc 下 V 自主出卡，群聊里自主出卡；卡片按钮回调没有处理器；卡片里的 `<at user_id="all">` 未过滤。已知：卡片回复比文字回复多 3–10 s（整张卡写完才定稿）。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/feishu-card-open-20261104-20261104T163824` 后重启，并在 V 工作区 `git revert 5d17029d`。来源：[PR #555](https://github.com/vegekyd-sys/v-openclaw-platform/pull/555)，源码 openclaw-versa `f73ee277c7e`（分支 `versa/feishu-card-open-20261104`）。

相对上一版 `feishu-card-images-20261104`：2 个文件变化。

**经 VLab 发版 `feishu-card-open-20261104`**（feishu-card-open-20261104，dev `965e0ac2`）
> 验收：共享 VLab 验收 2026-11-05 00:36 CST（#555，dev 965e0ac2）。「VLab 发布验收 B」群 @V - Lab（vds-deepseek-flash/codex）：要求整条回复为卡片 JSON 2.0（红色标题+VChart 饼图+markdown）→ 回复 om_x100b6181afb4d8a0b1eab750e9d93ce 为 interactive 卡片，标题「本周开支 FCO-OK」、饼图三类数据、超支 230 元，同一条消息定稿（无第二条机器人消息）；闲聊回复 om_x100b6181bc7c14a0cf1a2a98205ae7d 仍是普通文字卡带脚注。部署后 Gateway 日志 model card rejected/200570/300309/Final replace failed 均为 0。V 自主选卡（AGENTS.md 一节+…
- `feishu` dist/monitor.account-WFdlCDhR.js  d642af6e → 46711745
- `feishu` dist/reply-delivery-result-CEFTDA3f.js  0cc2f09c → de5f3524

## feishu-card-images-20261104

上线：2026-11-04 17:59 CST（文件 17:52 装到 V，v-self-restart 等空闲 205 s 后重启生效）  ·  tag `feishu-card-images-20261104`

**摘要**：飞书回复卡片里有外部图片（`![…](https://…)`）时，卡片拒收（200570），卡片关闭后最终写入也被拒（300309），而且任务卡无限重试。「V｜接电话｜1005」群 11/01 00:48 的一张语音交办生图卡因此一直空着，重试了 4916 次。现在外部图片显示为可点击链接，最终回复对已关闭卡片改用整段替换，任务卡在一个进程里连续失败 20 次就停止重试（只记一条日志，下次启动再试一次）。

V 上验收：
- 重启时那张卡（记录 `1e46fb83…`，卡片 `7702874788834905023`）17:59:38 写入成功，`delivered: true`；群里卡片更新时间 11/04 17:59，图片是链接，正文完整。
- 测试群 oc_260a… 新消息（vcodex/gpt-6.1-sol）：`CARD-IMG-V-OK` / `[测试图](url)` / 图后一行全部显示；18:01 之后日志 200570、300309、Final replace failed 均为 0。
- 已知小问题：重启时补写那张旧卡后，卡片脚注（note）更新报了 2 次 300309（17:59:37、17:59:40），正文不受影响，没有重试循环。
- 未覆盖：重试上限 20 次只在测试和 candidate 中验证过，V 上还没有触发过。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/feishu-card-images-20261104-20261104T095040` 后重启。来源：[PR #553](https://github.com/vegekyd-sys/v-openclaw-platform/pull/553)（含 [PR #542](https://github.com/vegekyd-sys/v-openclaw-platform/pull/542) 的原型），源码 openclaw-versa `cedaa9bf713`。

相对上一版 `v2026.9.1-db91.6-luna-fallback-takeover-20261104`：2 个文件变化。

**经 VLab 发版 `feishu-card-images-20261104`**（feishu-card-images-20261104，dev `2d503b31`）
> 验收：共享 VLab 验收 2026-11-04 17:48 CST（#553，dev 2d503b31）。「VLab 发布验收 B」群 @V - Lab 要求原样回复含 Markdown 外部图片 ![测试图](https://www.baidu.com/...) 的三行（vds-deepseek-flash/codex）：回复卡片（回复 om_x100b619bbbdd3ca8b0e717e51dfd1a4）内容 CARD-IMG-OK / [测试图](url) 链接 / 图片后一行全部显示；当日 Gateway 日志 200570、300309、Final replace failed 均为 0。故障路径（修复前 200570 拒写、关闭卡片 300309）由 candidate 在 VLab 实际飞书文件上复现。未覆盖：重试上限 20 次只在测试中验证；V 上卡住的记录 1e46fb83…
- `feishu` dist/monitor.account-WFdlCDhR.js  faa10628 → d642af6e
- `feishu` dist/v-feishu-task-presentation.mjs  070801aa → 6124ae69

**这期间合入 dev 的 PR**（6 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #553 fix(feishu): 卡片外部图片改链接、已关闭卡片用整段替换收尾、任务卡重试设上限
- #552 feat(parity): 模型配置/热加载开关进一致性检查；接管页与 V Browser 算版本偏移
- #551 fix(vlab): accept shared VLab reloading config like V
- #550 feat(vlab): align shared VLab's model configuration with V
- #549 fix(config): write shared VLab's live config; record the luna row hot update
- #548 fix(config): give gpt-6-luna its 850k budget before the first luna turn


## v2026.9.1-db91.6-luna-fallback-takeover-20261104

上线：2026-11-04 00:16 CST  ·  tag `v2026.9.1-db91.6-luna-fallback-takeover-20261104`

**摘要**：DeepSeek 出错（503/过载）时直接切到备用 gpt-6-luna，不再换 key 重试 DeepSeek；DeepSeek 卡住不回也会按超时切过去。luna 的会话预算从 27.2 万抬到 85 万，worker 回合后压缩改按本回合预算判断（之前 worker 查不到 luna，按默认 20 万在 18 万就压缩）。11/03 16:53–17:47 DeepSeek Flash 503 期间约 43 个回合失败，这次修的是其中「换 key 重试」和「卡住报 aborted」两类。

激活：2026-11-04 00:14 CST 重启（请求 `20261104-001354-ceac`，00:16:23 起来、00:17:41 就绪：stream 3/3、Worker 5/5，`postChecks` 全 0）。V 上 4 个文件哈希与本节一致，parity ALIGNED。

上 V 后验收（测试群 `oc_260a…`）：`/luna` 后真实回复 `LUNA-V-OK openai/gpt-6-luna`；`/deepseek` 后 exec 工具回合回复 `DS-V-OK VM-8-2-ubuntu 2026-11-04 01:47:52 CST`；之后切回 `/vcodex`。共享 VLab 上真实账号：luna 会话 22.2 万、40.6 万 token 都不压缩且两个暗号都答对（只有 #543 时 22.5 万即被压到 4 万）。

未验证：DeepSeek 503/卡住→luna 只在 candidate 里用替身验证过（c1d0a1d5、87f1e6b5、64d56e34、7f25adfc、ba3e0630、8f1d9747），V 和共享 VLab 都没人为制造故障；V 上的大会话不压缩没测（飞书消息装不下几十万 token），依据是字节与共享 VLab 一致。

已知遗留：手动切到 luna 的**第一回合**，Gateway 回合前检查按目录缓存 272000 判断（阈值 25.2 万），超过的会话会先压缩一次，第二回合起按 85 万；DeepSeek→luna 回退不受影响。sessions.list、/status 对 luna 一直显示 272000，是 Gateway 现算的展示值，不是 worker 用的存储值。工具调用之后才 503 的回合（C 类）和用户手选 v4-pro 的回合（E 类）没修。

**11/04 10:09 CST 配置热更新（不改文件，不重启）**：第一回合的缺口已补。[PR #548](https://github.com/vegekyd-sys/v-openclaw-platform/pull/548) 的 `/opt/v-ops/configure-v-luna-context.mjs apply-hot` 给两份配置加了 `models.providers.openai.models` 的 `gpt-6-luna` 行（contextTokens 850000、contextWindow 1050000，元数据同合成条目），随后 `v-workers-roll.mjs luna-context` 把 worker 从第 2 代换到第 3 代；Gateway 进程未重启（00:14 启动的那个）。备份 `/home/openclaw/.openclaw/openclaw.json.bak-luna-context-20261104T020922`。
- 验收（测试群 oc_260a…）：`/luna` 之后、第一轮之前，sessions.list 对 luna 就显示 850000（之前 272000；和回合前检查是同一个查找函数）；真实回合 `LUNA-CTX-OK openai/gpt-6-luna`；只读 entry_json 的 contextTokens 850000、compactionCount 0；已切回 `/vcodex`。
- candidate-8acb1f16：现在 V 的代码在 Gateway 冷启动首轮报 272000/252000，加配置行后 850000/830000；回合后两臂都是 830000。
- 共享 VLab **没有**改：它的 Gateway 读 `state/shared-vlab-20260909-v3/openclaw.json`，里面没有 `models.providers.openai`（V 的 terra 行也没有）。11/03 那次在 VLab 上「加了配置行没生效」就是写到了没人读的 `state/openclaw.json`。
- 回退：`configure-v-luna-context.mjs restore-hot` 后 `v-workers-roll.mjs`。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-luna-fallback-takeover-20261104` 后重启。来源：[PR #543](https://github.com/vegekyd-sys/v-openclaw-platform/pull/543)、[PR #544](https://github.com/vegekyd-sys/v-openclaw-platform/pull/544)。

相对上一版 `v2026.9.1-db91.6-codex-context-batch-20261101`：4 个文件变化。

**经 VLab 发版 `luna-fallback-takeover-20261103-v2`**（dc1e0248-release，dev `9309c767`）
> 验收：共享 VLab 验收 2026-11-03 21:43-21:47 CST（#543+#544，dev 9309c767）。DeepSeek 默认路径：vlab-dev-luna-v2-ds 会话 exec 工具调用 hostname/date 回复正确。luna 大会话：vlab-dev-luna-v2-big 会话 /model openai/gpt-6-luna，真实账号，V1 8 万 emoji input 222,060 答对 LUNA-ACCEPT-V1-OK、回合后不压缩（totalTokens 225,772，compactionCheckpointCount 无）；V2 再 8 万 emoji，答对 V1+V2 两个暗号，totalTokens 405,804 仍不压缩。对照：同一测试在只部署 #543 时回复后 auto-threshold 压缩到 40,524（vla…
- `core` agent-runner-memory-7VF-zwNt.js  befc094d → a7a2a568
- `core` embedded-agent-DaSvA-Yk.js  88a9a95e → 21df02d9
- `core` openai-chatgpt-provider-BApw3_oy.js  46bc8cc0 → 38b149c1
- `worker` index.mjs  e657c62b → 1bf070dc

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #544 fix(memory-flush): worker 里的回合后压缩按本回合预算判断（luna 回复后不再被 20 万默认值压缩）
- #543 fix(fallback): DeepSeek 故障时让 luna 接住大会话（跳过同供应商轮换 + luna 预算 85 万）
- #540 feat(ops): 让 V 能在自己身上跑发布流程

## v2026.9.1-db91.6-codex-context-batch-20261101

上线：2026-11-01 13:35 CST  ·  tag `v2026.9.1-db91.6-codex-context-batch-20261101`

**摘要**：/vcodex（gpt-6.x）终于能看到 SOUL、IDENTITY、USER、MEMORY 和 OpenClaw 的 skills 目录了。从 2026-09-05 起，Codex 用模型目录的 Default 文本替换 collaboration 说明，这些内容一直没到模型。现在改走线程 developer 消息，内容变化或压缩后才重发（#510）。另外切模型不再改写会话的推理档位，`/Grok → /deepseek` 之后 DeepSeek 继续推理（#509）。

激活：2026-11-01 13:35 CST 重启（请求 `20261101-133522-9db2`，stream 与 Worker 就绪，`postChecks` 全 0），Worker 随重启换代。

上 V 后验收（测试群 `oc_260a…`）：/vcodex 真实 gpt-6.1-sol 不调工具答对 MEMORY 里的 DealClaw 网址和 SOUL Core Truths 第一条（10/28 同一个群答「看不到」）；/vds、Worker、切换都有回复；`/Grok → /deepseek` 档位全程 high，DeepSeek effort=high 且有推理事件。重启后 `another runner` 0 次。大线程注入后缓存仍命中（383,232/385,020）。

未验证：#524 的故障路径这次没在 V 上重放，依据是字节只叠加。gpt-6.x 定时任务回合的 cron 协作说明仍被目录文本替换，未修。

回退：`promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-codex-context-batch-20261101` 后重启。来源：[PR #510](https://github.com/vegekyd-sys/v-openclaw-platform/pull/510)、[PR #509](https://github.com/vegekyd-sys/v-openclaw-platform/pull/509)，fork `93a39a13859`、`4bd4c915305`。

相对上一版 `v2026.9.1-db91.6-cli-startup-fast-20261101`：7 个文件变化。

**经 VLab 发版 `codex-context-batch-20261101-v1`**（codex-context-batch-20261101，dev `fe456570`）
> 验收：共享 VLab 验收 13:18-13:29 CST。/vcodex 真实 gpt-6.1-sol 不调工具答对 MEMORY.md 的 DealClaw 网址和 SOUL Core Truths 第一条（rollout 第 8 行 31790 字符 handoff 带 SOUL+MEMORY；marker 落盘），连发命中缓存 25216/25349。/vds 答对 SOUL，第二轮缓存 56320/56548，/vds→/vcodex→/vds 均回复。#509：/think high → /Grok 档位仍 high → /deepseek 档位仍 high，切回后回复带推理块。未覆盖：共享 VLab 无 xai 凭据，Grok 回合报 No API key 未跑通，Grok 回合写回路径（第 4 处）由 candidate 覆盖，上 V 后再验；#524 故障路径未重放，字节比对为…
- `core` apply-session-model-selection-CJtWmAQJ.js  b83769d1 → 819e5dad
- `core` directive-handling.impl-CoR1-5xR.js  d0759e89 → 6523693e
- `core` sessions-patch-iR7MNInU.js  78264539 → bd6535af
- `worker` harness-event-contract.mjs  a25315d7 → 02457ef2
- `codex` dist/compact-_t0HQrUS.js  278c8505 → 4af4b703
- `codex` dist/run-attempt-D1hJO4fX.js  d6f28b4a → 71a11b78
- `codex` dist/thread-lifecycle-DAcEJ_Om.js  6a00e8c2 → bdb000d5

---

## v2026.9.1-db91.6-cli-startup-fast-20261101

上线：2026-11-01 13:12 CST（未重启 Gateway，relay 每次新起进程，立即生效）  ·  tag `v2026.9.1-db91.6-cli-startup-fast-20261101`

**摘要**：Codex（/vds、/vcodex）每次工具调用前等的 `hooks relay` 不再加载整个 CLI。真实进程存活 0.08–0.10 s（V，18 次）；之前 mock bridge 口径是 0.38 s（n=7），两者测法不同。VLab 15 并发五步任务 p50 从 70.3 s 降到 39.0 s（关钩子 22.8 s），V 上的对照由并发调研线第二轮计时给出。

**范围**：`core/openclaw.mjs` 这条路径上的其他命令同时跳过 respawn，V 上省 0.30 s。**`/usr/local/bin/openclaw` 旧安装不改，所以这项对 agent exec、`health --json` 和用这个命令的脚本没有效果。**

验收：真实 /vds 回合三次 shell 工具正确；`cron status` 和 `gateway call health` 正常；不存在的 relay id 在 `pre_tool_use` 上 deny、`post_tool_use` 返回空。真正拦截一次工具调用是在 VLab 同一份字节上验证的（探针插件），V 上没有实际拦截过。

回退：`OPENCLAW_V_CLI_FAST_PATH=0`，或 `promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-cli-startup-fast-20261101`。说明见 `lab/cli-startup-fast.md`，证据见 `docs/evidence/openclaw-cli-startup-20261101/`。

相对上一版 `v2026.9.1-db91.6-codex-failed-thread-20261101`：3 个文件变化。

**经 VLab 发版 `cli-startup-fast-20261101-v1`**（cli-startup-0866b6，dev `c8426450`）
> 验收：Shared VLab Gateway, real /vds (deepseek/vds-deepseek-flash, Codex harness) session agent:makaron:explicit:vlab-dev-cli-startup-fast-accept-1793509330835: two tool turns returned the correct sha (2bd833b1b368, e54421c096cb); real relay processes 0.16-0.18 s (exitsnoop). Candidate on the same bytes: before_tool_call probe blocked the marked command, file not created, reply names PreToolUse; stale r…
- `core` native-hook-relay-cli-DTqrikhm.js  be7acfb8 → dc73ce92
- `core` native-hook-relay-client-GFGIwlRq.js  aa685524 → 531f2257
- `core` warning-filter.js  — → a2748562

**这期间合入 dev 的 PR**（7 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #531 test: 目录文件计数改为 361（#509 和 #530 各加 1）
- #510 Codex: deliver SOUL/MEMORY/skills context as a thread developer message (gpt-6.x never received it)
- #530 perf(cli): hooks relay 走快路径，launcher 命令跳过 respawn
- #509 切模型不再改写会话的 thinking 档位（DeepSeek↔Grok 切换调查）
- #236 test(v-browser): candidate replay of the profile="user" fallback
- #528 release: 记录 Codex 失败回合修复上线 V
- #527 release: 记录 subagent precheck 上线 V 与前后对比

## v2026.9.1-db91.6-codex-failed-thread-20261101

上线：2026-11-01 10:24 CST  ·  tag `v2026.9.1-db91.6-codex-failed-thread-20261101`

**摘要**：/vds、/vcodex 回合遇到上游失败（503、429、402、断流）后，下一条消息不再报 `Codex session became active in another runner`，也不用等约 60 秒，上游恢复后立刻能回复。上游失败那一轮本身的行为不变。

激活：2026-11-01 10:20 CST 重启（请求 `20261101-101803-db29`，等候空闲 19 s，stream 3/3），同时也是 #525 上线后第一次 Gateway 重启。生产验收 10:21–10:23 在「V 生产发布验收 0910」真实飞书群：Worker 3 条、/vds 2 条、/vcodex 1 条全部回复，重启后 `another runner`、`Cannot reap`、回复前失败均为 0。V 上没有注入故障，修复路径只在共享 VLab 和 candidate 上触发过。

来源：[PR #524](https://github.com/vegekyd-sys/v-openclaw-platform/pull/524)、[PR #526](https://github.com/vegekyd-sys/v-openclaw-platform/pull/526)，证据 `docs/evidence/codex-failed-thread-resume-20261031/`。

相对上一版 `v2026.9.1-db91.6-subagent-precheck-20261101`：2 个文件变化。

**经 VLab 发版 `codex-failed-thread-resume-20261101-v1`**（codex-failed-thread-524，dev `451ac388`）
> 验收：真实飞书群 VLab 发布验收 B /vds，Runtime codex。常规 plain 连续 5 条与切模型均正常。断流故障：循环切断 Codex 到 DeepSeek 的连接 120 次，4 次尝试均 stream disconnected，134 s 后报错卡；下一条 12.5 s（run 内 5.9 s）、再下一条 8.2 s 均由 codex 回复；10:08 起 another runner 0 次。state/npm 与 runtime 两份字节相同。A 路径失败矩阵证据见 docs/evidence/codex-failed-thread-resume-20261031，补丁字节相同。
- `codex` dist/run-attempt-D1hJO4fX.js  c34d6d77 → d6f28b4a
- `codex` dist/thread-lifecycle-DAcEJ_Om.js  4cceab62 → 6a00e8c2

## v2026.9.1-db91.6-subagent-precheck-20261101

上线：2026-11-01 10:00 CST（`vlab.workers.roll`，未重启 Gateway）

**摘要**：Worker 每次调模型前不再整表读 `subagent_runs`（V 上 13,550 行、217 MB）。先按索引查当前会话及其后代，确定没有活跃子 agent 就跳过。同一测速，首字 P50 从 7.2 s 降到 4.6 s，系统提示词就绪到调模型的空档从 2496 ms 降到 176 ms。P95 从 10.6 s 变成 18.7 s，来自 roll 产生的新 Worker 第一轮（改之前也要等约 18 s）和一轮 Gateway 入站延迟，不是本次改动带来的。真实用户流量的对比还没有。

相对上一版 `v-desktop-handback-progress-20261030`：2 个文件变化。

**经 VLab 发版 `subagent-active-precheck-20261101-v2`**（worker-subagent-precheck-525，dev `e1dcaa4b`）
- `core` history-image-prune-Dg0CDQ4a.js  dbe28902 → 3e5c9c8b
- `core` v-subagent-active-precheck.mjs  — → 9e6a45ca

来源：[PR #525](https://github.com/vegekyd-sys/v-openclaw-platform/pull/525)，源码 `versa:a4258902630`。详情见 `lab/subagent-active-precheck.md`。

## v-desktop-handback-progress-20261030

上线：2026-10-30 00:33 CST 激活完成，00:41 CST 真实生产链路验收通过。

**摘要**：接管页点击“交还给 V”后，排队、公开进度、工具状态和最终结果在原飞书群的同一张卡上展示。保留原执行链路、幂等键和原生投递回执，不重复启动模型或另发一份结果。

- 来源：[PR #511](https://github.com/vegekyd-sys/v-openclaw-platform/pull/511)，已合入 dev `60afc19494127f10bc188fdd0aa8b4c00b5c25d9`。
- VLab release `desktop-handback-progress-20261029-v1`，artifact `1876a504b6e0c7687fe5fabea0f07be0a5b88b652583f1e1c8fe8de0fc3ef46f`。117 项回归、真实页面交还、单 run、同卡进度和最终 ACK 已通过共享验收。
- 相对上一版 `v2026.9.1-db91.6-release-batch-20261028`，七组件快照仅两份飞书文件变化：`dist/monitor.account-WFdlCDhR.js`（`1925d3f2` → `faa10628`）和 `dist/v-feishu-task-presentation.mjs`（`d3f49b00` → `070801aa`）。其他六个组件字节未变。
- 桌面插件另有两份文件：`index.js`（`6c0c9db8` → `e730debb`），新增 `core/task-presentation.js`（`46bae355`）；同一提交与 VLab 已验收字节，保留原文件及权限回滚清单。
- 配置未修改。重启请求 `20261030-002355-8763` 使用 `--if-busy abort --idle-timeout 3600`，等待业务空闲 405 秒后激活；5/5 workers、2/2 streams 恢复，0 告警。真实生产 Q 验收确认同卡进度/工具/最终结果、单 run 和成功回执；VLab 已 ALIGNED。

[发布与回滚记录](docs/experiments/desktop-handback-production-20261030.md)

## v2026.9.1-db91.6-release-batch-20261028

上线：2026-10-28 19:51 CST（19:49 v-self-restart 一次，同时 --set skills）  ·  tag `v2026.9.1-db91.6-release-batch-20261028`

**摘要**：四个 PR 一次重启：
- #506：根目录 MEMORY.md 不再只在私聊预载：群聊、频道、定时任务、子 agent 也带上；Codex（/vcodex、/vds）把正文作为回合级 developer instructions 下发，不再只给一行指针。**但在 V 上还没生效**：上游另有一道记忆来源检查，V 的 MEMORY.md 自 10/12 20:09 起被记为 `untrusted`（被工具以外的途径改过，之后不可逆），所以私聊在内所有会话都不预载。修法待 Tianyi 选择。
- #480：技能目录不再截断。`skills.limits={maxSkillsInPrompt:400,maxSkillsPromptChars:48000}`，关掉 59 个技能，重启时用 `--set skills=@file` 写入主配置，Worker 配置自动推导。V 上 286 个技能全部进目录（46,108 字符）。
- #497：V 的 agent 能直接 apply 手写 skill 的 Workshop 提案；worker 会话的复盘不再被 native-attempt-bridge 拦下。
- #498：硬盘哨兵提前告警（余量线、写满预测、临时目录大文件）。主机脚本，20:14 单独装到 `/opt/v-sentinel/`，不在下面的文件列表里。

验收：
- 重启：等了 92 s 仍有 19 个 worker 回合（主要是夜班），按 wait-then-proceed 照常重启；起来后 worker 5/5，加载错误 0。
- 用 lark-cli 发真实飞书消息：
  - worker 群：技能目录里能看到 scene-cli、wecom-unified、zhongfang-aff-preshow（原来截断在 geelark 之后）。
  - `/vcodex` 群和 worker 群：都答「看不到 MEMORY.md 正文」。在 V 上用真实配置直接调用预载函数，私聊和群聊都只有 AGENTS/SOUL/IDENTITY/USER，原因是上面说的记忆来源检查，不是本次代码失效。
- 共享 VLab（release-batch-20261028-v1，artifact d221068a）：VLab 的 MEMORY.md 没有 untrusted 记录，所以 worker 和 /vds 都能在群聊里不调工具答出 MEMORY.md 里的内容。VLab 的 Codex 插件副本（state/npm）已按 V 字节同步，VLab ALIGNED。
- 同日硬盘清理 72 GB（清单 `/home/openclaw/backups/storage-maintenance/cleanup-20261028T183606.tsv`），根分区 80%。

相对上一版 `v2026.9.1-db91.6-release-batch-20261027`：6 个文件变化。

**经 VLab 发版 `release-batch-20261028-v1`**（monitor-v-production，dev `339cde9b`）
> 验收：2026-10-28 18:51-19:05 shared VLab, code d221068a (#506 MEMORY.md everywhere, #497 Skill Workshop). Real Feishu lark-cli V-Lab group on vlab-worker (deepseek-flash): listed Project Context files include workspace/w1/MEMORY.md in a GROUP session; answered the DealClaw admin URL that only MEMORY.md contains without tools. (First phrasing let the model answer 'not preloaded' while the file was presen…
- `core` experience-review-default-Dr4f0pMZ.js  798e630b → 604ab19a
- `core` openclaw-tools-BODVdJQD.js  4bed21d8 → 0b8b6233
- `core` service-query-Bt8YN8NM.js  2d2689ef → bb7aed5d
- `core` workspace-BFk42BX6.js  7aa02efc → 5c74cd7c
- `worker` native-attempt-bridge.mjs  0429d15e → a4171b1e
- `codex` dist/attempt-context-DmQUNWwT.js  f3d2f15a → d425cfe2

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #507 发布批次 20261028：MEMORY.md 全会话预载 + Skill Workshop + 硬盘哨兵 + 技能目录

## v2026.9.1-db91.6-release-batch-20261027

上线：2026-10-27 22:01 CST（21:58 v-self-restart 一次，同时 --set tools.deny）  ·  tag `v2026.9.1-db91.6-release-batch-20261027`

**摘要**：今天 V 两次冻结的根因修复，加上同批的四项改动，一次重启上线：
- #500：server-chat 处理 run 事件和 host-thaw 重启阻塞检查，原来每次都整读 makaron 全部会话（约 1 万行，每次 10–13 s、2.7 GB），现在改为按 id 走索引读（毫秒级）。16:4x 冻结 6 分钟、18:28 冻结 89 s 的两条路径都在其中。
- #487：workboard 生命周期巡检不再每分钟整读会话和卡片。
- #501：飞书自动续接（current-session cron、子 agent 回报）的启动、进度和结果显示在原群同一张卡上；排队追问有状态提示；静默的内部回报不再生成空卡。
- #484：所有 makaron 路由都去掉 openclaw 工具。配置 `agents.entries.makaron.tools.deny=["openclaw"]` 在重启时用 `--set` 写入主配置，Worker 配置自动推导；一行 core 补丁保住 Codex 的原生工具面。
- #495：飞书私聊电话直达的代码随 #501 一起上线（#501 的 monitor.account 以 #495 的字节为基础），但功能未启用：配置未改，Voice #166 未部署，新私聊未经真人验收，后续由 Codex 线完成。

验收：
- 重启：101 s 就绪，worker 5/5、stream 2/2，加载错误 0；两份配置的 deny 都是 `["openclaw"]`。
- 用 lark-cli 发真实飞书消息：
  - `/vcodex` 群：
    - 工具 101 个，没有 openclaw，有 gateway_exec；
    - 子 agent 续接在同一张卡上依次显示计划、后台行、续接进度和结果；
    - 续接回合运行中的追问显示「⏳ 请求已排队」，随后单独回复，没有串卡；
    - 三个子 agent 的静默回报，群内新增消息为 0；
    - current-session cron 先出现「↩️ 自动续接已受理」，再给出结果卡。
  - worker 群：cron 同样通过，工具 109 个，没有 openclaw。
- 重启后 22 分钟：host-thaw 0、workboard 失败 0、运行时错误 0，liveness 只延迟过一次 8.6 s（22:07）。
- 漂移 0 findings（9,251 个文件），VLab ALIGNED。共享 VLab 先验收：release-batch-20261027-v1，artifact d32688a6。

相对上一版 `v2026.9.1-db91.6-unified-session-20261027`：19 个文件变化。

**经 VLab 发版 `release-batch-20261027-v1`**（monitor-v-production，dev `8cfce5af`）
> 验收：2026-10-27 21:38-21:46 shared VLab, code d32688a6 + temporary deny openclaw config (removed again before accept; V gets it via v-self-restart --set). Real Feishu lark-cli V-Lab group: /vds tools 124 no openclaw, gateway_exec present (#484); /vds spawn_agent->yield->continuation PARENT_DONE SUB_OK_19573 in one card, no empty cards (#501); vlab-worker sessions_search ok, tools 129 no openclaw. Since…
- `core` extensions/workboard/index.js  610d45fe → 448d3ae8
- `core` isolated-agent-BxeXdw5A.js  84227fa1 → 2613b147
- `core` run-delivery.runtime-falxHVAy.js  9f2b2bdb → 6afb1b4a
- `core` runtime-api-1CCazqtv.js  3bc03ce6 → 62ecf47e
- `core` selection-BC0YSSFq.js  5a0c1a19 → b55b5352
- `core` server-session-key-ZtX3Ble7.js  30a0e1f9 → 6310b72b
- `core` session-utils-list-BUP03AzS.js  a6e3d70f → a6d40fb5
- `core` sessions-read-C6mAMxyQ.js  eb18ffa5 → 5c84c606
- `core` sqlite-store-CH-caj1l.js  12c1f546 → d06ee044
- `core` task-registry.maintenance-C4nMaDY9.js  b6fe747f → cd4a70c3
- `core` v-feishu-task-presentation-delivery.mjs  8e11035f → 47b4e136
- `core` v-feishu-task-presentation-followup.mjs  2e3922a5 → 82490569
- `core` v-feishu-task-presentation-runtime.mjs  e48e2604 → d9843369
- `core` v-session-entries-matching.mjs  d2d2c2cd → 3e5671e2
- `core` v-feishu-task-presentation-cron.mjs  — → 80071002
- `feishu` dist/monitor.account-WFdlCDhR.js  f1f45455 → 1925d3f2
- `feishu` dist/v-feishu-phone-tabs.mjs  6c3b8c2a → 9544191e
- `feishu` dist/v-feishu-task-presentation.mjs  604b98fa → d3f49b00
- `feishu` dist/feishu-private-conversations.mjs  — → 01245421

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #502 release batch 2026-10-27：#500 #487 #501 #484 #495 合入 dev
- #500 perf(gateway): 两条冻结 V 的整读查找改为索引读（server-chat run 查找 + 重启阻塞检查）

## v2026.9.1-db91.6-unified-session-20261027

上线：2026-10-27 03:32 CST；v-self-restart、生产 9 项功能验收及最终 align 已完成  ·  tag `v2026.9.1-db91.6-unified-session-20261027`

**摘要**：上线跨会话分发与回复的统一机制：完整任务交给目标会话执行，异步与多层任务收齐后回到原会话汇总。绑定飞书的 sessions_send、两条语音后台入口、原生子 agent 回报和排队追问统一复用原生任务卡，显示请求、公开过程、结果与失败/取消状态。普通逐句语音不逐条同步。

共享已验收同一产物（50 文件、artifact `e7fc1cef9fcd0af835408957dba6cc87d329509a008b0a8b6ddff0aa8d70b550`），Voice 两端发布 `ab8d078d`；平台功能修正见 #488/#489/#490，候选与测试目录见 #491。详细证据和生产收尾见 [验收报告](docs/experiments/unified-session-release-20261027.md)。

相对上一版 `v2026.9.1-db91.6-sessions-search-20261026`：30 个文件变化。

**首次纳入存档的组件**（上一版没有它的存档，不逐个列出）：session-relay（20 个文件，整目录存档）

**经 VLab 发版 `unified-session-20261027-v3`**（01a15e2e-bebb-7960-b90e-b822eb9b29de，dev `24e38152`）
> 验收：docs/experiments/unified-session-release-20261027.md; v3 actual Worker full-task1517, VDS F2 1793039822, nested F13 mixed runtimes all4 sends handed_back/wake0; native announce+queued independent actual Feishu cards; /stop cancellation actual card; real GPT Live and Grok getUserMedia RTC async cross-session target-tool/source-card/spoken timestamps1793039149/1793039643; 3003 local tests; frozen ac…
- `core` agent-command-DPfawBbr.js  d63e3307 → a7811ac0
- `core` agent-runner.runtime-CAdsMsQt.js  8c192b9d → 09f1b500
- `core` delivery.runtime-CAsclR-9.js  87623e02 → 3e943055
- `core` dispatch-from-config-DOJq_7CI.js  f150902a → 97e69403
- `core` embedded-agent-DaSvA-Yk.js  bcb20f5d → 88a9a95e
- `core` get-reply-CqW1y05D.js  9bac6b7c → a22a84a9
- `core` openclaw-tools-BODVdJQD.js  c4f575f2 → 4bed21d8
- `core` progress-card-CciYmFS8.js  b579f12f → 40c4d10a
- `core` realtime-session-harness-CEO5kVAJ.js  74bc94f5 → d8515037
- `core` sessions-spawn-tool-1FQMTkIo.js  1a7ab8f9 → ba127bab
- `core` src-B9mb84px.js  adc5204b → b082258b
- `core` subagent-announce-delivery-Dosep7Zr.js  6269e1bd → f8b6fd0f
- `core` task-registry-activity-DSlVVJwD.js  8a89045a → 2e70d33d
- `core` gpt-live-consult-continuation.js  8a9c7292 → 41f572dd
- `core` v-experience.js  5d939fa7 → 484da309
- `core` v-feishu-voice-actor.mjs  17608d69 → 9c890ca5
- `core` session-task-lifecycle.mjs  — → ee510a91
- `core` v-feishu-task-presentation-command.mjs  — → acc0fcf5
- `core` v-feishu-task-presentation-core-bridge.mjs  — → 920fd1f9
- `core` v-feishu-task-presentation-delivery.mjs  — → 8e11035f
- `core` v-feishu-task-presentation-followup.mjs  — → 2e3922a5
- `core` v-feishu-task-presentation-runtime.mjs  — → e48e2604
- `feishu` dist/index.js  17f2e4d2 → 7803f53a
- `feishu` dist/monitor.account-WFdlCDhR.js  535841d0 → f1f45455
- `feishu` dist/v-feishu-task-presentation.mjs  — → 604b98fa
- `codex` dist/bounded-turn-wzJrwKKe.js  8f36224c → a2eebda0
- `codex` dist/run-attempt-D1hJO4fX.js  80875cf3 → c34d6d77
- `codex` dist/settled-turn-context-D3SNWtUn.js  57105bab → 929c1ea9
- `codex` dist/settled-turn-finalizer-BVJx4yoc.js  5aae2e18 → 7506b388
- `codex` dist/transcript-mirror-DTUxFWa_.js  17750f19 → af4c007c

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #485 fix(config): 子 agent 回传回合上限 120 s → 6 h（announceTimeoutMs）
- #481 release: 捕获 V（sessions-search-20261026：#475 + #479 配置）+ CHANGELOG
- #455 chore(release): capture V after v2026.9.1-db91.6-nightshift-throughput-20261022


## v2026.9.1-db91.6-sessions-search-20261026

上线：2026-10-26 02:58 CST（02:56 v-self-restart 一次）  ·  tag `v2026.9.1-db91.6-sessions-search-20261026`

**摘要**：V 的 `sessions_search` 列候选会话从约 100 次 `sessions.list` 降到 2 次（#475，VLab A/B 108.9 s → 2.7 s，141 组对比 0 差异），以前它是 Gateway 主线程被会话 RPC 长时间占住的来源之一。同一次重启还带上 #479 的配置：`plugins.entries.codex.config.codexDynamicToolsExclude: ["openclaw"]`，把 `openclaw` 系统助手工具从 `/vcodex`、`/vds` 回合里拿掉（三次 Gateway 冻结都发生在这条路由上）；其他 runtime 不变。配置改动不在下面的文件列表里，由 `v-self-restart --set` 写入主配置，Worker 配置自动推导同步。

验收：v-self-restart 86 s 就绪、worker 5/5、stream 2/2、加载错误 0；两份配置均为 `["openclaw"]`。测试群「V｜codex 首字回归 1008」用 `/vcodex` 真实回合：`sessions_search` 返回 6 个会话，这一回合 Gateway 只有 3 次 `sessions.list`（172/580/2126 ms）；V 自报工具里 openclaw 没有、gateway_exec 有。Tianyi 03:04 在测试群的真实 deepseek/worker 回合正常回复。漂移 0 findings（9222 个文件），VLab ALIGNED。

相对上一版 `v-feishu-phone-entry-20261026`：4 个文件变化。

**经 VLab 发版 `sessions-search-20261026`**（monitor-v-production，dev `874f8fbc`）
> 验收：2026-10-26 02:35 shared VLab: real deepseek turn with sessions_search replied vlab_search_ok 3; sessions.list calls 2 (1153 ms, 261 ms) instead of ~100; 0 load errors, no invalid-params fallback. PR #475 A/B: 141 comparisons 0 diffs, 101 -> 2 lists, 108.9 s -> 2.7 s.
- `core` openclaw-tools-BODVdJQD.js  af27d9ae → c4f575f2
- `core` session-utils-list-BUP03AzS.js  779063a6 → a6e3d70f
- `core` sessions-read-C6mAMxyQ.js  2d2d0fb1 → eb18ffa5
- `core` src-B9mb84px.js  24cc77ba → adc5204b

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #479 把 openclaw 工具从 V 的 Codex 回合里去掉（codexDynamicToolsExclude）
- #469 release: 捕获 V（10/25 两次发版：fullread-doctor-dingtalk #468 #463 #381、dingtalk-outbound-case #472）+ CHANGELOG
- #475 perf(sessions): sessions_search 列候选从 ~100 次 sessions.list 降到 2 次（108.9 s → 2.7 s）

## v-feishu-phone-entry-20261026

上线：2026-10-26 00:27 CST（00:30 完成双节点 Voice 发布）  ·  tag `v-feishu-phone-entry-20261026`

**摘要**：PR #476 修复群聊和私聊电话入口，旧菜单原位迁移，新群与私聊自动生成对应会话的标准链接；群桌面入口在飞书侧栏打开，私聊使用内置页签。V 通过 `v-self-restart` 空闲重启，Voice PR #148 同步兼容历史收藏链接。

本次新部署仅 `feishu-phone-entry-20261026` 的 1 个 Feishu 文件；其余 3 个 DingTalk 文件已在此前的 `dingtalk-outbound-20261025` 上线，本次补齐存档。验收与限制见 [发布记录](docs/feishu-phone-entry-20261026-release.md)。

相对上一版 `v-feishu-voice-confirm-20261025`：4 个文件变化。

**经 VLab 发版 `feishu-phone-entry-20261026`**（voice-entry-migration-01a15dce，dev `396e3146`）
> 验收：Entry migration: 19 tests import deployed npm module SHA 6c3b8c2adebf; shared health RPC ok and live Feishu API read-only compatibility; identical module performed 477 real production entry migrations/readbacks. Evidence /Users/tianyicai/v-voice-releases/audits/20261025-entry-migration/shared-integration.md; no paid calls.
- `feishu` dist/v-feishu-phone-tabs.mjs  4c103733 → 6c3b8c2a

**经 VLab 发版 `dingtalk-outbound-20261025`**（monitor-v-production，dev `888e08d2`）
> 验收：2026-10-25 23:07 shared VLab: deploy ready, 0 load errors (no SessionCanonicalKeyMigration), dingtalk connected; real deepseek turn replied vlab_dingtalk_ok. Functional evidence for case restore: PR #472 candidates 4fcd72b3 (baseline 400) vs 73ba96f9 (patched, original-case ids incl. after restart).
- `dingtalk` dist/message-handler-BUoLSylZ.mjs  a973a1b6 → 5cd4d5d7
- `dingtalk` dist/runtime-C81EKBS1.mjs  fa36036c → 6c9d9e2d
- `dingtalk` dist/v-experience.mjs  a85c1d37 → 6555ba08

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #472 fix(dingtalk): 主动群发恢复 openConversationId 原始大小写（不改会话键）

## v2026.9.1-db91.6-dingtalk-outbound-case-20261025

上线：2026-10-25 23:14 CST  ·  tag `v2026.9.1-db91.6-dingtalk-outbound-case-20261025`

**摘要**：钉钉群里 V 主动发消息、发文件不再被钉钉以 `invalid.openConversationId`（400）拒收。会话键仍是小写、会话库不动；钉钉连接器在出站时把小写群 id 换回原始大小写（入站记录 + 按键只读查会话兜底，#472），并把 `channel:cid…` 目标按群发送。

验收：共享 VLab 加载错误 0、钉钉已连、真实回合正确；V 23:14 v-self-restart 一次，75 s 就绪、worker 5/5；真实钉钉群「蔡天懿」里 @V 让它用全小写 id 往本群发文件，日志 `dingtalk target cidtoqjsy6dl1d44iiu1h3qna== sent as cidToQJSy6DL1D44iIU1h3QnA==` → `File[Proactive] 发送成功`；漂移 0 findings，VLab ALIGNED（18,820 个文件）。

相对上一版 `v-feishu-voice-confirm-20261025`：3 个文件变化。

**经 VLab 发版 `dingtalk-outbound-20261025`**（monitor-v-production，dev `888e08d2`）
> 验收：2026-10-25 23:07 shared VLab: deploy ready, 0 load errors (no SessionCanonicalKeyMigration), dingtalk connected; real deepseek turn replied vlab_dingtalk_ok. Functional evidence for case restore: PR #472 candidates 4fcd72b3 (baseline 400) vs 73ba96f9 (patched, original-case ids incl. after restart).
- `dingtalk` dist/message-handler-BUoLSylZ.mjs  a973a1b6 → 5cd4d5d7
- `dingtalk` dist/runtime-C81EKBS1.mjs  fa36036c → 6c9d9e2d
- `dingtalk` dist/v-experience.mjs  a85c1d37 → 6555ba08

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #472 fix(dingtalk): 主动群发恢复 openConversationId 原始大小写（不改会话键）

## v-feishu-voice-confirm-20261025

上线：2026-10-25 21:50 CST（21:59 完成身份与 iOS 绑定验收） · tag `v-feishu-voice-confirm-20261025`

**摘要**：飞书电话页通过原会话中的确认卡连接身份，确认后原页可继续拨号并绑定 iOS。原生 SDK 卡片事件先于模型和审批分发处理，身份与工具权限仍由原生 Gateway 核对。

本次新部署仅下列 `voice-feishu-confirm-20261025` 的 2 个 Feishu 文件；其余 12 个变化是此前已在生产运行、本次补齐完整归档的内容。生产重启、双节点 Voice 与真实界面验收见 [发布验收](docs/feishu-voice-confirm-20261025-release.md)。

相对上一版 `feishu-conversations-20261024`：14 个文件变化。

**经 VLab 发版 `fullread-dingtalk-r2-20261025`**（monitor-v-production，dev `8a9f7cf3`）
> 验收：2026-10-25 shared VLab: real deepseek turn (exec+sessions_list+sessions_search) replied vlab_fullread_ok 3; 0 load errors; dingtalk/wecom connected; installed hashes match plan (operations 54ae7d7b, v-session-entries-matching d2d2c2cd); doctor CLI run by agent did not stall Gateway (0 liveness delays). #382 session-key excluded after first deploy broke health (SessionCanonicalKeyMigrationRequiredE…
- `core` combined-store-gateway-BwDhjbIt.js  4b7612af → 9cb53296
- `core` doctor-health-contributions-Dz7xROs_.js  a9b70992 → 3d9cdefb
- `core` operations-CTofDiKh.js  eb6286b4 → 54ae7d7b
- `core` registry-runtime-session-ownership-B1XvaNE7.js  f1c58a03 → d8e335dc
- `core` sessions-resolve-_D6BmQTT.js  c3d8c801 → a1b3f4b3
- `core` v-session-entries-matching.mjs  — → d2d2c2cd

**经 VLab 发版 `voice-feishu-confirm-20261025`**（voice-feishu-confirm-release-01a15dce，dev `bf271e72`）
> 验收：docs/feishu-voice-confirm-20261025-release.md; real internal/external Feishu native websocket card callbacks, same group/session distinct actors/tenants, actor-scoped catalogs 127/114, both iOS Debug39 bindings saved; candidate 6/6; platform focused 4/4; Voice955 tests; no paid audio call
- `feishu` dist/monitor.account-WFdlCDhR.js  9e804fc3 → 535841d0
- `feishu` dist/v-feishu-voice-confirm.mjs  — → 6eba4d8d

**经 VLab 发版 `noon-batch-20261016b`**（monitor-v-production，dev `5b925124`）
> 验收：共享 VLab 11:28 部署 #380+#381（9 文件：core dist 3 个上下文溢出续写、钉钉 3 个、企微 3 个；before 均等于 V 线上字节）。Gateway 11:2x ready，journal 错误 0、SessionCanonicalKeyMigration 0，worker 12 进程，钉钉 connected、企微 websocket 启动。真实回合 vlab-dev-1792121414509：模型调用 exec(date +%F; uname -m)，toolResult 2026-10-16/x86_64，最终回复两行一致，约 10 s。#380/#381 的功能证据为各自 PR 在相同字节上的 candidate 记录（PR #380 docs/experiments/context-overflow-big-sessions.md，PR #…
- `dingtalk` dist/message-handler-BUoLSylZ.mjs  d914cbce → a973a1b6
- `dingtalk` dist/runtime-C81EKBS1.mjs  af93e121 → fa36036c
- `dingtalk` dist/v-experience.mjs  5d939fa7 → a85c1d37
- `wecom` dist/src/channel.js  30eb4a17 → 4b21464a
- `wecom` dist/src/monitor.js  d4fe3561 → f015717e
- `wecom` dist/src/v-experience.mjs  5d939fa7 → a85c1d37

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #468 perf(sessions): resolve 的 sessionId/label/shortId 与插件 ownership 检查只读匹配行（~9 s → 3–70 ms）
- #457 ops(egress): V 出口限速 45→55 Mbit（带宽已升到 60 Mbps）
- #463 perf(system-agent): 内置助手的 doctor 改在子进程跑并跳过两项全量转录扫描

## v2026.9.1-db91.6-fullread-doctor-dingtalk-20261025

上线：2026-10-25 11:25 00:11 CST  ·  tag `v2026.9.1-db91.6-fullread-doctor-dingtalk-20261025`

**摘要**：Gateway 不再因为会话查找和内置助手 doctor 被卡住。`sessions.resolve` 的各个分支和 V Voice 任务开始前的会话归属检查，从每次在主线程整读 makaron 全部会话行（约 7–9 s）改成只读匹配的那几行（2–17 ms，#468）；内置系统助手的 doctor 改在子进程跑、跳过两项全量转录扫描（#463，VLab 主线程最长阻塞 264 s → 0.22 s），10/22、10/25 三次 158–310 s 的冻结都是它。钉钉 / 企微：只用工具发出内容时，预建卡片收尾为「✅ 已发送」（#381）。

钉钉 #382（群会话键保留大小写）没带：VLab 部署后 health 报 `SessionCanonicalKeyMigrationRequiredError`，已回滚；改由下一版 #472 在出站侧解决。

验收：共享 VLab 真实回合（exec + sessions_list + sessions_search）正确，加载错误 0；V 11:25 v-self-restart 一次，76 s 就绪、worker 5/5，飞书测试群 lark-cli 自测通过；漂移 0 findings，VLab ALIGNED（18,819 个文件）。

相对上一版 `feishu-conversations-20261024`：12 个文件变化。

**经 VLab 发版 `fullread-dingtalk-r2-20261025`**（monitor-v-production，dev `8a9f7cf3`）
> 验收：2026-10-25 shared VLab: real deepseek turn (exec+sessions_list+sessions_search) replied vlab_fullread_ok 3; 0 load errors; dingtalk/wecom connected; installed hashes match plan (operations 54ae7d7b, v-session-entries-matching d2d2c2cd); doctor CLI run by agent did not stall Gateway (0 liveness delays). #382 session-key excluded after first deploy broke health (SessionCanonicalKeyMigrationRequiredE…
- `core` combined-store-gateway-BwDhjbIt.js  4b7612af → 9cb53296
- `core` doctor-health-contributions-Dz7xROs_.js  a9b70992 → 3d9cdefb
- `core` operations-CTofDiKh.js  eb6286b4 → 54ae7d7b
- `core` registry-runtime-session-ownership-B1XvaNE7.js  f1c58a03 → d8e335dc
- `core` sessions-resolve-_D6BmQTT.js  c3d8c801 → a1b3f4b3
- `core` v-session-entries-matching.mjs  — → d2d2c2cd

**经 VLab 发版 `noon-batch-20261016b`**（monitor-v-production，dev `5b925124`）
> 验收：共享 VLab 11:28 部署 #380+#381（9 文件：core dist 3 个上下文溢出续写、钉钉 3 个、企微 3 个；before 均等于 V 线上字节）。Gateway 11:2x ready，journal 错误 0、SessionCanonicalKeyMigration 0，worker 12 进程，钉钉 connected、企微 websocket 启动。真实回合 vlab-dev-1792121414509：模型调用 exec(date +%F; uname -m)，toolResult 2026-10-16/x86_64，最终回复两行一致，约 10 s。#380/#381 的功能证据为各自 PR 在相同字节上的 candidate 记录（PR #380 docs/experiments/context-overflow-big-sessions.md，PR #…
- `dingtalk` dist/message-handler-BUoLSylZ.mjs  d914cbce → a973a1b6
- `dingtalk` dist/runtime-C81EKBS1.mjs  af93e121 → fa36036c
- `dingtalk` dist/v-experience.mjs  5d939fa7 → a85c1d37
- `wecom` dist/src/channel.js  30eb4a17 → 4b21464a
- `wecom` dist/src/monitor.js  d4fe3561 → f015717e
- `wecom` dist/src/v-experience.mjs  5d939fa7 → a85c1d37

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #472 fix(dingtalk): 主动群发恢复 openConversationId 原始大小写（不改会话键）
- #468 perf(sessions): resolve 的 sessionId/label/shortId 与插件 ownership 检查只读匹配行（~9 s → 3–70 ms）
- #457 ops(egress): V 出口限速 45→55 Mbit（带宽已升到 60 Mbps）
- #463 perf(system-agent): 内置助手的 doctor 改在子进程跑并跳过两项全量转录扫描

## feishu-conversations-20261024

上线：2026-10-24 03:07 CST  ·  tag `feishu-conversations-20261024`

**摘要**：新群自动提供输入框下方的电话入口，私聊保留顶部标签；已连接飞书身份的电话沿用原生会话工具权限，未识别身份可直接语音聊天。聊天验证码登录机制已移除，旧浏览器登录失效后可重新连接飞书账号。

生产新群真实入群事件自动创建底部菜单，浏览器确认无验证码入口及首页更新日志；105 项有效工具、原生 read、身份伪造拒绝及旧登录 RPC 移除通过。生产直接 exec 与原生 Gateway 均要求 admitted agent run，未绕过 Secret 代理。网页与设备同为 Voice `b071724`。

本次激活发生约 9 分钟服务中断：退出清理较慢，且首次启动暴露 VLab/生产 Feishu 目录差异。补齐到已验收插件的目录映射后恢复；发布脚本增加安装前映射检查和生产布局导入测试。详见 `docs/feishu-conversations-20261024-release.md`。

相对上一版 `v2026.9.1-db91.6-session-phone-20261023`：12 个文件变化。

**经 VLab 发版 `feishu-multiuser-phone-v1`**（01a168a1-6a0f-7fa2-87fd-6978882b531d，dev `e4b72047`）
- `core` realtime-session-harness-CEO5kVAJ.js  02f37cb2 → 74bc94f5
- `core` talk-DkFuKRod.js  80d9cec1 → f01a6e7b
- `core` v-feishu-voice-runtime.mjs  — → 4be65ba0

**经 VLab 发版 `feishu-conversations-no-code-20261024`**（01a168a1-6a0f-7fa2-87fd-6978882b531d，dev `888024d1`）
> 验收：2026-10-23T18:54:17Z real RPC PID2013260: group membership and native route resolved; 127 effective tools; native exec printf voice_parity_release_ok succeeded; forged identity rejected; removed login begin/status unavailable; new Voice module has no challenge. /tmp/feishu-release-live-check.mjs shared. No paid voice call.
- `core` server-methods-CLElG7qF.js  b75a130d → f3889a32
- `core` tools-catalog-DGR0f9wo.js  93eae85c → bbc820d3
- `core` tools-invoke-ev4-EXmh.js  20da277d → a5f191fc
- `core` tools-invoke-shared-CjpflNGO.js  ac465c5b → f327eda6
- `core` v-feishu-voice-actor.mjs  — → 17608d69
- `core` v-feishu-voice-policy.mjs  — → 88e361a3
- `core` v-feishu-voice-tools.mjs  — → c4bd3f23
- `feishu` dist/monitor.account-WFdlCDhR.js  85d6d088 → 9e804fc3
- `feishu` dist/v-feishu-phone-tabs.mjs  72c3ce04 → 4c103733


## v2026.9.1-db91.6-session-phone-20261023

上线：2026-10-23 18:23 CST  ·  tag `v2026.9.1-db91.6-session-phone-20261023`

**摘要**：正式飞书机器人接收进入私聊事件后，为已配置用户自动补齐顶部「📞 打给 V」标签。群内入口使用各自群电话映射，Voice 同步发布会话上下文、通话状态、结束纪要和 iOS 绑定能力。

本次新增部署仅为 Feishu 插件 3 个文件；下列其他 8 个文件是此前已在生产运行的发布，本次完整捕获归档。共享 VLab 的真实进入私聊事件验证通过，promotion 后 parity ALIGNED，漂移检查 0 findings，integration lease 已释放。Gateway 自动标签需受控重启激活，当前等待空闲窗口；Voice 双节点和飞书应用 1.0.24 已上线。

相对上一版 `v2026.9.1-db91.6-vector-budget-20261020`：11 个文件变化。

**经 VLab 发版 `nightshift-throughput-v1`**（nightshift-throughput，dev `e822d251`）
> 验收：shared VLab 2026-10-22 02:0x CST: deploy hashes match plan (3 files); Gateway pid 1685292->1699695 ready; vlab.workers.status started=true min5/max15 with patched worker manifest (plugin loaded); chat.send in agent:makaron:explicit:vlab-dev-nightshift-throughput-1792606007094 replied '收到 nightshift-throughput' (reply path through runMemoryFlushIfNeeded works); lab/nightshift-throughput.test.mjs 4/…
- `core` agent-runner-memory-7VF-zwNt.js  7d5eaa38 → befc094d
- `core` runtime-api-1CCazqtv.js  3300629f → 3bc03ce6
- `worker` openclaw.plugin.json  1ec103e3 → 2223bae7

**经 VLab 发版 `gateway-451-452-20261021-v1`**（gateway-451-452-64g-20261021，dev `53ed7f93`）
> 验收：/var/tmp/gateway-451-452-vlab-20261021/acceptance.json: 21 static tests; combined candidate 537 session + 8 health comparisons zero diff; 12 concurrent actual exec + persisted final replies verified; child spawn/yield/completion and continuity pass. First cold coordinator timeout and final-receipt race retained as limitations.
- `core` collector-DyqVHdcZ.js  8056582c → 376387c5
- `core` session-utils-list-BUP03AzS.js  2f30da37 → 779063a6
- `core` subagent-registry.store.sqlite-hzGu4QSk.js  f37ed94d → 4bc27059
- `core` v-health-session-summary-worker.mjs  — → b5cf6c19

**经 VLab 发版 `memsearch-overlap-20261021`**（monitor-v-production，dev `3def4ebc`）
> 验收：共享 VLab 01:02 部署 #447（dev 3def4ebc）：manager-runtime.js 272177d5→97812535，before 等于 V 线上字节。部署后哈希为 97812535，TypeError/ReferenceError/SyntaxError/InvalidConfig 均为 0。第一次验收回合失败，原因是 Agent DB process coordinator wait exceeded 5000ms：VLab 刚启动、事件循环卡了 23 s，同时副本演练也在占 IO，和本补丁无关。第二次回合 memory_search 成功，命中 6 条，degraded=vector-timeout（VLab 没有 Gemini 密钥，向量路径本来就走不通，降级到关键词是预期结果），说明 #444 外壳加 #447 并行路径能跑通。热态提速和结果等价性靠 …
- `core` extensions/memory-core/manager-runtime.js  272177d5 → 97812535

**经 VLab 发版 `feishu-auto-phone-tab-v1`**（01a162db-1bb2-7873-9c89-73f5fef546e2，dev `3cbb48e9`）
> 验收：2026-10-23 18:13:24 CST native Feishu entered V-Lab DM; live shared Gateway logged voice.phone-tab status=verified created=false, matching existing top tab. Real websocket ingress verified. Shared deploy byte hashes 3/3, ready PID1958174. Task suite 11/11, merged catalog tests passed; GitHub static CI39935751933 passed. Prior candidate exercised real Feishu APIs including 10 repeated entries, unkn…
- `feishu` dist/client-DMbIL3UH.js  9316572c → 8402132e
- `feishu` dist/monitor.account-WFdlCDhR.js  ffdf7072 → 85d6d088
- `feishu` dist/v-feishu-phone-tabs.mjs  — → 72c3ce04

**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #454 feat(gateway): Night Shift card sessions skip memory flush, keep whole notes, Worker pool above 16
- #450 fix(memory-indexer): reuse the running Gateway's DB91 integrity proof at start
- #447 perf(memory): 关键词检索改在 KNN 子进程扫描期间跑（热态 −0.2 s，结果等价）
- #448 perf(memory-indexer): 没变的 chunk 不再重写（向量表不再长空槽，log.md 占锁降到 12–20 ms）
- #446 release: 捕获 V（10/20 三次发版：#442 #441 #444）+ CHANGELOG

## v2026.9.1-db91.6-nightshift-throughput-20261022

上线：2026-10-22 02:13 CST v-self-restart 生效（PID 352681 → 760077）  ·  tag `v2026.9.1-db91.6-nightshift-throughput-20261022`

**摘要**：#454 夜班提效，Gateway 侧三项改动，一次重启生效：
- worker 插件 schema 的上限放宽（maxWorkers 16→32，warmSpareWorkers 15→31），配置同时把 `maxWorkers` 从 15 调到 24（`v-self-restart --set`，配置不在捕获里）；
- `agent:*:subagent:workboard-*` 卡片会话不再做 memory flush，避免卡片流水写进 daily memory（10-12..22 这些文件里 55–90% 是卡片流水）；
- 卡片 notes 截断上限从 4,000 提到 Workboard 自己的 12,000。

**文件变化**：
- `core/dist/runtime-api-1CCazqtv.js` 3300629f… → 3bc03ce6…
- `core/dist/agent-runner-memory-7VF-zwNt.js` 7d5eaa38… → befc094d…
- `worker/openclaw.plugin.json` 1ec103e3… → 2223bae7…

三个文件都来自 VLab 发版 `nightshift-throughput-v1`（dev e822d251，负责人 nightshift-throughput），验收证据记在 VLab 的 accept 里。

**重启**：Codex 的 memory guard 显示 ready；`--check` dry-run 用新 schema 验证 maxWorkers=24 通过。用 `--idle-timeout 60 --if-busy wait-then-proceed` 重启，等满 62 s 后照常执行，打断了 11 个夜班回合，65 s 就绪。各项检查结果：worker 5/5 ready，invalidConfig 0。被打断的卡由夜班自动重试，02:15–02:21 之间重新开跑。

**上线后验收**：
- 日志出现 "started with 5-24 elastic workers"；`vlab.workers.status` 返回 workerCapacity 24、capacity 72；
- 三个文件的哈希与计划一致；
- Gateway 拒绝卡片写 memory 的日志（"Memory flush writes are restricted"）：18:00–02:13 共 9 条，重启后 0 条；
- 夜班的 Worker 余量从 2 升到 11。

## v2026.9.1-db91.6-gateway-451-452-20261021

上线：2026-10-22 00:17 CST Gateway ready（PID 62954 → 352681）。本节记录运行时产物，尚未创建 git tag。

**摘要**：#451 将单行会话快照的子任务登记读取限定到相关会话；#452 将定时健康汇总中的会话表读取移到常驻 worker 线程，减少主线程承受同步整表读取的机会。大闭包和 worker 故障保留旧路径回退，不声称所有卡顿均已解决。

- 已验收源码：dev `53ed7f935c53d73e920d958a558df7e366533da0`；共享 VLab release `gateway-451-452-20261021-v1`，artifact SHA256 `158924f541a018f39cc2d58ec37c8cc199d05b350d8802e9a80db834fd8e7caf`。同一四文件产物部署到 V；与上一份生产捕获的 core 差异恰好为这四个文件，其他五组件无改动。
- 功能：21 项静态检查、组合 candidate 537 次会话比较及 8 次健康汇总比较零差异；VLab 实际 12 并发工具/最终回复、子任务回传、连续对话通过。健康汇总副本冷读的主线程最长阻塞 500–543ms → 7–10ms，这不是生产整库端到端数字。
- 生产：V Backup 三条已授权测试均拿到实际最终回复；普通 exec 8.683s、子任务创建到完成回传 32.003s、连续对话及新 exec 14.489s（本次 native user-event 到最终 assistant-event，非首字）。叶子子任务使用临时 cleanup=delete，单独的子会话记录在完成后被清理，回传链路与父会话工具事件保留。
- 恢复：5/5 基础 worker、2/2 stream cron、indexer/vector-pin、夜班和语音入口恢复；NRestarts=0。夜班已恢复派单，语音页面显示可拨号，未验真人语音通话。原记忆补编译已成功；按用户最新指令重启时独立质检中断，随后由原 cron 自动重新运行。
- 限制：VLab 首次冷态回合曾出现约23秒协调等待，暖机后复测通过；生产短窗口仍见约1.3–3.1秒 liveness overdue，未见同类30–60秒长停顿，不能外推长期性能已根治。未调整45会话槽/36夜班硬上限，也未归档历史记录。
- 收尾：六组件774个捕获文件逐一核SHA256；漂移哨兵9215文件/6根目录0发现；V/VLab 18813文件 ALIGNED，integration lease已释放。保留本次四文件undo及前次整库备份；未合main、未打tag。

## v2026.9.1-db91.6-vector-budget-20261020

上线：2026-10-20 23:13 CST v-self-restart 生效（PID 374689 → 2124560）  ·  tag `v2026.9.1-db91.6-vector-budget-20261020`

**摘要**：#444 给 memory_search 加兜底。query embedding 和向量 KNN 各有 8 s 预算，超时就改用关键词结果回答，并标注 degraded，不再整段 25 s 超时，也不再触发 60 s cooldown。V 上在冷向量页时实测：补丁版 8.6–8.8 s 返回关键词结果，原版要 27.7–30.8 s。热的时候结果和原版一致。
同一天还上了两样东西，都不在发版文件里：
- `v-memory-vector-pin.service`（#445）：把向量页 mlock 进内存，约 770 MB；MemAvailable 低于 2 GiB 时解锁。
- 删除了 v-memory-vector-warm（#439/#440/#443）。

**重启**：18:12 和 22:00 两次按空闲等待，都因为 V 一直在忙而放弃。23:04 Gateway 冻结 61 s（RSS 9.5 GB，host-thaw 已启动）。23:05:56 用 `--if-busy wait-then-proceed --idle-timeout 300` 重启，等满 302 s 后照常执行，打断了 3 个在跑的回合，23:11–23:13 生效，86 s 就绪。worker 5/5，各项检查都是 0；Gateway RSS 从 9.5 GB 降到 3.3 GB。

**上线后验收**：
- 测试群用 lark-cli 发消息，memory_search 成功，6 条命中，searchMs 2.97 s，没有走降级；
- 夜班 23:13:56 恢复，0 个回合需要交给人处理；
- 语音入口 200；
- drift 检查通过；
- parity ALIGNED（18,812 个文件），align 完成，lease 已释放。

相对上一版 `v2026.9.1-db91.6-voice-spawn-20261020`：2 个文件变化。

**经 VLab 发版 `vector-budget-20261020`**（monitor-v-production，dev `5d84cddf`）
> 验收：共享 VLab 21:26 部署 #444（dev 5d84cddf）：manager-runtime.js 134cc6f6→272177d5，tools-Byg09TOP.js 091c3187→076e0ed9，两份 before 都等于 V 线上字节。部署后哈希正确，TypeError/ReferenceError/SyntaxError/InvalidConfig 均为 0。真实回合里调用 memory_search，VLab 向量页是冷的，按设计走了兜底，结果带 degraded:"vector-timeout"，命中 6 条，回复正常。也就是说，端到端 tools 路径里 degraded 字段已确认带出来。热态下结果一致这一点由 PR 内 candidate 覆盖（10 条查询命中集合与原版一致）。
- `core` extensions/memory-core/manager-runtime.js  134cc6f6 → 272177d5
- `core` tools-Byg09TOP.js  091c3187 → 076e0ed9

## v2026.9.1-db91.6-voice-spawn-20261020

上线：2026-10-20 23:13 CST v-self-restart 生效（PID 374689 → 2124560）  ·  tag `v2026.9.1-db91.6-voice-spawn-20261020`

**摘要**：#441 修语音委派。父 run 只调 sessions_spawn、不 yield 时，语音任务以前大约 2 s 就判失败，电话里说「后台任务未完成」，子会话的 exec 权限也被收回。现在会等子会话完成，再接着在同一个语音任务里给出结果。V 上 10/20 14:17、14:28 各出过一次。

**重启**：和 #442、#444 同一次，见下面 vector-budget 一节。

相对上一版 `v2026.9.1-db91.6-fullread-hotpaths-20261020`：1 个文件变化。

**经 VLab 发版 `voice-spawn-20261020`**（monitor-v-production，dev `44f29820`）
> 验收：共享 VLab 18:09 部署 #441（dev 44f29820），只改一个文件：gpt-live-consult-continuation.js 2f2bcda1→8a9c7292，before 等于 V 线上字节。部署后哈希为 8a9c7292，TypeError/ReferenceError/SyntaxError/InvalidConfig/gpt-live 报错均为 0；真实回合 bash echo vs-ok 输出正确。语音委派「父 run 不 yield、只 sessions_spawn」这条路径由 PR 内测试覆盖：新增 5 例在旧代码上失败、新代码 53/53 通过，相关套件 539/539 通过。这条路径在共享 VLab 上没有真实电话可以测，要等 V 上的语音来验证。
- `core` gpt-live-consult-continuation.js  2f2bcda1 → 8a9c7292

## v2026.9.1-db91.6-fullread-hotpaths-20261020

上线：2026-10-20 23:13 CST v-self-restart 生效（PID 374689 → 2124560）  ·  tag `v2026.9.1-db91.6-fullread-hotpaths-20261020`

**摘要**：#442 去掉 Gateway 热路径上的整表读。改了五处：cron 每次运行前解析会话（resolveCronSession）、cron 清扫（sweepCronRunSessions）、任务登记维护、看板 lifecycle、以及 session 精确读。原来每次都要把 335 MB 的 session_nodes 读一遍，一次 3.7 s、1.28 GB 内存，整点前后这些操作扎堆，Gateway 就停顿 30–40 s，RSS 涨到 8–9.5 GB。候选测试：resolveCronSession 3,739 ms→0.8 ms，清扫 3,837 ms→19 ms，任务维护 542 ms→211 ms，lifecycle 265 ms→77 ms，新旧结果逐条一致。

**重启**：和 #441、#444 一起在 23:11 由 v-self-restart 生效，见下面 vector-budget 一节。

相对上一版 `v2026.9.1-db91.6-subagent-index-20261020`：5 个文件变化。

**经 VLab 发版 `fullread-hotpaths-20261020`**（monitor-v-production，dev `84ded60e`）
> 验收：共享 VLab 17:58 部署 #442（dev 84ded60e，5 个 core 文件，before 均等于 V 线上字节，after 哈希核对一致）。17:59:56 ready，TypeError/ReferenceError/SyntaxError/InvalidConfig 均为 0；真实回合（bash echo fr-ok）输出正确；sessions.list 正常。共享 VLab 的 cron 是关闭的，所以 cron 路径靠 PR 内 candidate 覆盖：用 V 数据只读副本，两份 chunk 在同一进程里对比，resolveCronSession 101 个用例一致，sweep 删掉的集合相同，任务维护账本哈希一致，lifecycle 301 次探测一致。18:01:31 的 20 s 持锁来自 VLab 自己的 session-history-eviction…
- `core` runtime-api-1CCazqtv.js  64c75937 → 3300629f
- `core` service-CzmmKrEg.js  e4fa375a → b9b76fc0
- `core` session-D4AJhdUK.js  aa29d970 → 83cf19c8
- `core` sqlite-store-CH-caj1l.js  90437478 → 12c1f546
- `core` task-registry.maintenance-C4nMaDY9.js  00e9bdb4 → b6fe747f

**这期间合入 dev 的 PR**（8 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #444 fix(memory): 向量/embedding 阶段超 8 s 就用关键词结果回答（不再 25 s 超时）
- #445 feat(memory): 向量页锁在内存里（mlock），取代定时预热
- #441 fix(voice): keep a voice task alive when its parent hands off with sessions_spawn
- #442 perf(gateway): 停掉 cron/任务维护/看板生命周期的整表读 + 夜班旧会话退役方案
- #443 fix(memory): 向量预热断点续读、IO 压力刹车、留不住就退避
- #440 fix(memory): 向量预热加内存与时间刹车
- #439 fix(memory): 预热 memory_search 向量表，语音里不再撞 25 秒截止
- #438 release: 捕获 V（subagent-index-20261020，#437 上线）+ CHANGELOG

## v2026.9.1-db91.6-subagent-index-20261020

上线：2026-10-20 02:38 CST v-self-restart 生效（新 PID 374689）  ·  tag `v2026.9.1-db91.6-subagent-index-20261020`

**摘要**：修复 iOS App 打开 main 会话（包括语音通话模式）时，Gateway 冻结 1–2 分钟。

**故障**：10/20 02:22:38 iOS App 连上并打开 `agent:makaron:main`。chat.history 用了 61.7 s 和 122 s，主线程一直被占住：语音不可用，钉钉掉线。10/14 以来每次打开都慢，从 21 s 到 94 s 不等。

**根因**：chat.history 构造会话信息时，对 main 名下的每个子运行都单独调一次全局 subagent 查询，每次都要整表重载并重建索引。夜班从 10/08 起把卡片作为 main 名下的子运行派出，每天 150–900 个，跑完的运行一直不清理。现在 main 名下有 4,345 个运行，登记表一共 4,569 个，51 MB，耗时 ≈ 子运行数 × 表大小。

**修复**：#437，单行构造只建一次读索引，所有子运行共用。V 规模 candidate：打开 main 88.7 s→0.87 s；等价比对 16,810 次，0 差异。

**上线后实测**：V 上 chat.history(main) 服务端两次分别 779 ms 和 638 ms，修复前 61.7 s / 122 s。测试群用 lark-cli 发消息，V 回复「收到」。夜班恢复，语音入口 200。parity ALIGNED，align 完成，lease 已释放。

**重启**：02:37:32 发起 v-self-restart（`--if-busy abort --idle-timeout 1800`），66 s 就绪；worker 5/5，各项检查均为 0。

**遗留**：已结束的子运行一直不清理，修复后打开 main 仍要整表读一次，约 0.7 s。

相对上一版 `v2026.9.1-db91.6-hold-roll-20261020`：1 个文件变化。

**经 VLab 发版 `subagent-index-20261020`**（monitor-v-production，dev `49e47d82`）
> 验收：共享 VLab 02:35 部署 #437（dev 49e47d82，session-utils-list-BUP03AzS.js 353e0f21→2f30da37，before 等于 V 线上字节）。部署后哈希等于 after；TypeError/ReferenceError/SyntaxError/InvalidConfig 均为 0。chat.history(agent:makaron:main, limit 50) 服务端 240 ms，返回 sessionInfo；sessions.list 正常。VLab 只有 108 个子运行，测不出加速，加速证据来自 PR 内用 V 规模数据做的 candidate 0480bf24：打开 main 88.7 s→0.87 s，sessions.describe×41 97 s→2.5 s；16,810 次等价比对 0 差异。V 上 10…
- `core` session-utils-list-BUP03AzS.js  353e0f21 → 2f30da37

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #437 perf(sessions): 单行会话只建一次 subagent 读索引（10/19 02:20 43 s 停顿）
- #436 release: 捕获 V（hold-roll-20261020，#397 + #435 上线）+ CHANGELOG

## v2026.9.1-db91.6-hold-roll-20261020

上线：2026-10-20 00:53 CST v-self-restart 生效（PID 3202008 → 287808）  ·  tag `v2026.9.1-db91.6-hold-roll-20261020`

**摘要**：两项改动，都要重启才能生效，这次一起上。
- #435：配置热更新后一定换代 worker。10/19 热更新 DeepSeek 输出上限时发现，改 `models` 有时会让正在运行的 worker 继续用旧值，见 #434。原因是插件重新注册时先改写了 worker 配置文件，监视器再看就以为「已是最新」。现在每一代 worker 记下自己启动时用的配置，只要文件和它不一致就换代。
- #397：慢事务日志带上调用方。持锁 ≥1 s 时，`slow SQLite transaction hold` 那条日志会附上进入事务的前 8 帧调用栈。用来查 10/19 18:00 那次 Gateway 持写锁 7 s、私聊回复中断。低于阈值的事务不执行任何新增代码。

**另外，这次没有改动文件、只改了配置的一项**：10/19 17:44 热更新上 V 的 #434，DeepSeek 四个模型改为窗口 980,000 + 输出上限 64,000，用的是 `/opt/v-ops/configure-v-deepseek-output-budget.mjs apply-hot`，不在发版存档的文件里。

**重启**：00:51:35 发起 v-self-restart（`--if-busy abort --idle-timeout 1800`），76 s 就绪。worker 5/5，Cannot reap / InvalidConfig / claim / stream-ack / Codex inspect / rebuilding 均为 0。

**上线后的端到端验收**：
- 测试群 `oc_ede0fdc8` 用 lark-cli 发消息，V 回复 `hr-prod-ok`（deepseek-flash / vlab-worker）。
- 飞书通道 running。
- 夜班 00:52:53 进入 resuming，00:54:20 恢复：0 个需要接回。
- 语音入口 200。
- parity ALIGNED（18,812 个文件），align 完成，lease 已释放。

相对上一版 `v2026.9.1-db91.6-codex-ds-window-20261019`：3 个文件变化。

**经 VLab 发版 `hold-roll-20261020`**（monitor-v-production，dev `9c6af8c3`）
> 验收：共享 VLab 00:46 部署 #397+#435（dev 9c6af8c3）。改动 3 个文件：node-sqlite-CL-d6drd.js b4516f85→da24951c；worker index.mjs cfa0e687→e657c62b；worker-config-watch.mjs 88354155→d1d8ace1。三份 before 都等于 V 线上字节。部署后哈希与预期一致，00:48:07 Gateway ready；TypeError/ReferenceError/SyntaxError/InvalidConfig/Worker config watch failed/did not roll 均为 0。真实回合（bash echo hr-ok）状态 ok、输出正确。#435 热重载换代路径由 PR 内 candidate 覆盖：VLab 上不手动换代，两个方向…
- `core` node-sqlite-CL-d6drd.js  b4516f85 → da24951c
- `worker` index.mjs  cfa0e687 → e657c62b
- `worker` worker-config-watch.mjs  88354155 → d1d8ace1

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #435 fix(worker): hot config changes always roll the Worker generation
- #397 慢事务日志带上进入事务的调用方（sqlite-hold-callsite-v1）
- #434 fix(config): DeepSeek 输出上限 38.4 万→6.4 万、窗口 100 万→98 万，大会话不再整轮被拒
- #433 release: 捕获 V（codex-ds-window-20261019，#362 上线）+ CHANGELOG

## v2026.9.1-db91.6-codex-ds-window-20261019

上线：2026-10-19 12:49 CST v-self-restart 生效（PID 2279279 → 3202008）  ·  tag `v2026.9.1-db91.6-codex-ds-window-20261019`

**摘要**：/vds（Codex + DeepSeek）对话记录累计到 40 MiB 时自动换一个新线程，不再撞上 DeepSeek 48 MiB 的请求体上限报 413。

**为什么会逼近 48 MiB**：之前的修复（night-batch-20261010）只限住了单张图（2048 px、≤1 MB），没有限累计量。DeepSeek 是无状态接口，每一轮都要把整段历史连同所有图片重发。10/19 08:54 出事的线程累计调了 100 次 view_image，图片共 48.4 MiB（对话记录 102 MiB），用户的「ok，再跑一条」收到英文 413 报错。

**合入前 candidate**（用 V 字节）：旧代码在 48.72 MiB 报 413；新代码换线程两次，最大请求 24.95 MiB，0 次 413；纯文字线程不受影响。

**上线后端到端验收**（Tianyi 的 lark-cli，测试群 `oc_ede0fdc8`）：
- 12:50 `/vds` 后 shell `echo ds362-prod-ok`，V 回复 `ds362-prod-ok`（vds-deepseek-flash，runtime codex）；
- 12:52 `/vcodex` 后 shell `echo gpt362-prod-ok`，V 回复 `gpt362-prod-ok`（gpt-6.1-sol，runtime codex）；
- 之后 `/deepseek` 切回群原来的 deepseek-flash。日志 413、run-attempt 报错、TypeError、Native hook relay timed out 均为 0。

**重启**：v-self-restart 12:47 发起（`--if-busy abort --idle-timeout 1800`），81 s 就绪；worker 5/5，Cannot reap / InvalidConfig / claim / stream-ack / Codex inspect / rebuilding 均为 0。

相对上一版 `v2026.9.1-db91.6-sharing-feishu-catchup-r2-20261018`：1 个文件变化。

**经 VLab 发版 `codex-ds-window-20261019`**（monitor-v-production，dev `17c29ece`）
> 验收：共享 VLab 12:04 部署 #362（dev 17c29ece，codex 插件 run-attempt-D1hJO4fX.js 8ab51650→80875cf3，before=V 线上字节）。共享 VLab 实际加载的 state/npm 副本部署前同步为同一字节（备份 .bak-before-362）。/vds 会话（runtime=codex，provider=deepseek，model=vds-deepseek-flash）连续两轮 shell echo ds362-ok / ds362-second 均 ok、输出正确，同线程续用；部署后 run-attempt 报错、TypeError/ReferenceError/SyntaxError、Native hook relay timed out、413 均为 0。线程换代路径由 #362 candidate 覆盖（V …
- `codex` dist/run-attempt-D1hJO4fX.js  8ab51650 → 80875cf3

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #362 fix(codex): /vds 线程在 DeepSeek 48 MiB 请求体上限前换线程（v1 → v2，按 V 线上字节）
- #431 release: 捕获 V（sharing-feishu-catchup-r2-20261018，#428 + #415 重新上线）+ CHANGELOG

## v2026.9.1-db91.6-sharing-feishu-catchup-r2-20261018

上线：2026-10-18 17:02 CST v-self-restart 生效（PID 2220979 → 2279279）  ·  tag `v2026.9.1-db91.6-sharing-feishu-catchup-r2-20261018`

**摘要**：重新上线 #428 + #415，内容和 `v2026.9.1-db91.6-sharing-feishu-catchup-20261018` 是同一批字节。中午那次发版在 15:47 被**误判回滚**，这次补上。

**下午的回滚是误判**：
- 12:36 上线后 3 小时，received message 为 0；前一天同一时段是 29 条。监控 session 据此判断 #415 弄坏了飞书入站，15:47 用 `promote-to-v --undo` 整体回滚，多重启了一次；
- 回滚之后旧代码同样 1 小时为 0 条。实际情况是：当天的飞书消息几乎都是 Tianyi 发的，他 12:21 之后没再找 V，也没有哪条消息发出后 V 没回；
- 回滚时漏了重装漂移哨兵的期望，V 因此报了版本漂移。已用 `install-v-release-drift.sh` 按 `codex-followup-admission-20261018` 补上，0 findings；
- 教训记在 memory `judge-ingress-by-senders-not-volume` 和 `post-release-self-acceptance-via-lark`。

**这次上线后的端到端验收**：用 Tianyi 的 lark-cli 发了真实的飞书消息。
- 私聊 `oc_e76c5073`：17:02 发出，V 回复「收到」（vds-deepseek-flash），日志依次为 received → dispatch complete (replies=1)；
- 测试群 `oc_ede0fdc8`：17:03 发出，V 回复「收到」（deepseek-flash）。

**重启**：v-self-restart 17:01:18 判定空闲，停服后清理了 1 条 Codex 孤儿登记，56 s 就绪。
- stream 1/1、worker 5/5，各项告警均为 0；
- parity ALIGNED，align 已完成；哨兵期望为 r2。

相对上一版 `v2026.9.1-db91.6-codex-followup-admission-20261018`：5 个文件变化。

**经 VLab 发版 `sharing-feishu-catchup-20261018`**（monitor-v-production，dev `ede1a7bb`）
> 验收：共享 VLab 11:50 部署 #428（session-sharing 4 文件，before=V 线上 792b1c75/a15b1426/26adfeba/36c5a27b）+ #415（飞书 monitor.account 31238429→ffdf7072），dev ede1a7bb。部署后 TypeError/ReferenceError/SyntaxError/InvalidConfig/飞书或 catch-up 报错均为 0；sessions.list limit 50 返回 50 行且带 sharingRole，服务端 188 ms；deepseek-flash 真实回合 bash echo sf-ok 正确。合入前：#428 candidate a4ab58da（70 个可见性用例逐行一致，sharing 639→11 ms）；#415 candidate 断线/停顿…
- `core` session-accessor.sqlite-entry-BlklNPKQ.js  a15b1426 → 789fca01
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  792b1c75 → 2583a789
- `core` session-utils-store-Dlphca2N.js  26adfeba → b566c7e9
- `core` sessions-read-C6mAMxyQ.js  36c5a27b → 2d2d0fb1
- `feishu` dist/monitor.account-WFdlCDhR.js  31238429 → ffdf7072

## v2026.9.1-db91.6-sharing-feishu-catchup-20261018

上线：2026-10-18 12:36 CST v-self-restart 生效（PID 2055157 → 2096230）  ·  tag `v2026.9.1-db91.6-sharing-feishu-catchup-20261018`

**摘要**：两项改动，一次重启。

- **#428**：sessions.list 的共享可见性解析改为只读所选页。以前每次调用都要把整库 4301 行的共享元数据读一遍，跟页大小无关。VLab A/B 的结果：
  - 70 个可见性用例逐行一致；
  - sharing 段（同步执行，期间占住主线程）：25 行 639 → 11 ms，全量 690 → 220 ms；
  - 共享 VLab 实测 limit 50 的服务端耗时为 188 ms。
  - 用户感知：Control UI、看板、/sessions 这类列会话的调用，每次少占主线程约 0.4–0.6 s。
  - 这 4 个文件按 V 当前字节重建，#404、#418 的改动都保留。
- **#415**：飞书 WebSocket 重连后，或事件循环停顿超过 15 s 后，主动通过 `im/v1/messages` 拉取空档期的消息补处理，不用再等飞书 5–70 分钟后重推。补拉到的消息与飞书随后的重推按消息 id 去重，只处理一次。
  - **前提未验证**：V 的飞书应用需要有读取会话历史消息的权限。没有权限时每个会话记一行 `ingress catch-up list … code=…`，功能不生效，但没有副作用。

**重启**：v-self-restart 在 12:35:47 确认空闲后停服，清理 2 条 Codex 孤儿登记，66 s 就绪。
- stream 1/1、worker 5/5；Cannot reap / InvalidConfig / claim / stream-ack / Cannot inspect Codex / rebuilding 均为 0；
- 启动后 JS 报错为 0，语音入口 200，夜班在线；
- parity ALIGNED，align 已完成。

相对上一版 `v2026.9.1-db91.6-codex-followup-admission-20261018`：5 个文件变化。

**经 VLab 发版 `sharing-feishu-catchup-20261018`**（monitor-v-production，dev `ede1a7bb`）
> 验收：共享 VLab 11:50 部署 #428（session-sharing 4 文件，before=V 线上 792b1c75/a15b1426/26adfeba/36c5a27b）+ #415（飞书 monitor.account 31238429→ffdf7072），dev ede1a7bb。部署后 TypeError/ReferenceError/SyntaxError/InvalidConfig/飞书或 catch-up 报错均为 0；sessions.list limit 50 返回 50 行且带 sharingRole，服务端 188 ms；deepseek-flash 真实回合 bash echo sf-ok 正确。合入前：#428 candidate a4ab58da（70 个可见性用例逐行一致，sharing 639→11 ms）；#415 candidate 断线/停顿…
- `core` session-accessor.sqlite-entry-BlklNPKQ.js  a15b1426 → 789fca01
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  792b1c75 → 2583a789
- `core` session-utils-store-Dlphca2N.js  26adfeba → b566c7e9
- `core` sessions-read-C6mAMxyQ.js  36c5a27b → 2d2d0fb1
- `feishu` dist/monitor.account-WFdlCDhR.js  31238429 → ffdf7072

## v2026.9.1-db91.6-codex-followup-admission-20261018

上线：2026-10-18 00:07 CST v-self-restart 生效（PID 1460897 → 1541775）；同时 #425 升级后的 v-self-restart 首次实战  ·  tag `v2026.9.1-db91.6-codex-followup-admission-20261018`

**摘要**：/vcodex、/vds 里 Codex 原生子 agent 的后续任务，不再必然被「Native hook relay timed out」拦下。

- **原因**：子 agent 第一轮结束时会释放父中继对它的认领；父回合之后再用 `followup_task` 或 `send_input` 派新活，没有人重新认领它。工具前钩子会一直等认领，直到 Codex 的 9 s 期限，然后工具被拦。10/17 21:11 Memory Librarian 的 8 次超时都属于这一类。
- **修法**：父回合给自己登记过的子线程派后续任务时，重新认领该子线程。审批、策略照常执行，规则不放松。
- **效果**：VLab 上，后续任务的 exec 从 9.7 s 后被拦，变成 0.7–1.0 s 成功（#426）。
- **不在本次修复范围**：Gateway 主线程饱和时的排队超时（B 类）。

**重启**：用 #425 升级后的 v-self-restart 执行，这是它第一次实际使用。
- 00:06:02 检测到「90 秒内有新消息」，没有立刻停服，等了 69 s，空闲后才停；
- 起来后核对通过：GrokBot stream 1/1 恢复 running，worker 5/5 就绪；Cannot reap、InvalidConfig、claim、stream-ack、Cannot inspect Codex、rebuilding 均为 0；
- 语音入口 200，夜班在线，DeepSeek 搜索配置保持；parity ALIGNED，align 完成。

相对上一版 `v2026.9.1-db91.6-disk-budget-websearch-20261017`：1 个文件变化。

**经 VLab 发版 `codex-followup-admission-20261018`**（monitor-v-production，dev `7a35038a`）
> 验收：共享 VLab 00:02 部署 #426（发版产物 #427，dev 7a35038a，codex 插件 native-subagent-monitor-CnH147jH.js 33bde1f3→b899ca81，before=V 线上字节）。共享 VLab 实际加载的 state/npm 副本在部署前同步为同一字节（备份 .bak-before-426）。/vds 回合（harness=codex，provider=deepseek，model=vds-deepseek-flash）执行 shell echo codex426-ok 正确，钩子转发正常；部署后 native-subagent-monitor 报错、TypeError/ReferenceError/SyntaxError、Native hook relay timed out 均为 0。子 agent 跟进回合路径由 #…
- `codex` dist/native-subagent-monitor-CnH147jH.js  33bde1f3 → b899ca81

## v2026.9.1-db91.6-disk-budget-websearch-20261017

上线：2026-10-17 21:58 CST 装入 #383 文件，22:18 由 web-search-deepseek 激活脚本的一次受控重启同时生效（PID 1283757 → 1460897）  ·  tag `v2026.9.1-db91.6-disk-budget-websearch-20261017`

**摘要**：两件事，一次重启。

- **#383**：会话存储超过 `session.maintenance.maxDiskBytes` 之后，维护任务不再整轮占住 session 写队列。10/15 21:11–21:40 飞书入站卡死 30 分钟，就是这个原因（`docs/incidents/2026-10-15-feishu-ingress-stall.md`）。上线时 V 用了预算的 70.7%（48 GB），按当前增速约 12 天后撞线。
- **#422/#423**：web_search 从 Parallel 免 key 档换成 DeepSeek Search；web_fetch 在内置抓取失败时由 DeepSeek Fetch 兜底。新增插件 `v-deepseek-web`，装在 `/opt/v-deepseek-web/plugin`，root 属主；两份配置都改了，内容不在下面的文件捕获范围内。
  - 基准测试：回答得分 5.77 → 7.25，单次搜索 p50 1.23 s → 0.33 s。
  - 回退：`activate-production.mjs --rollback`。

**激活时发现的问题**：GrokBot 双向桥的 stream cron（`42775b92`）一直处于 running。Gateway 的 `getSuspensionBlockerCount` 会把运行中的 stream 监听器算成 cron-run，导致 `acquireIdleFence` 永远排空不了。第一次激活因此在写配置之前放弃，没有改动任何东西。第二次先用 `cron.update` 暂停这个 stream，激活完立刻恢复，22:18:34 已经回到 running。

**重启后检查**：
- Cannot reap / InvalidConfig / claim / stream-ack / Cannot inspect Codex / rebuilding / orphan sweep failed / suspicious ownership / not registered 均为 0；
- worker 池 5/5 空闲；语音入口 200；夜班在线；
- parity ALIGNED，`vlab.mjs align` 已完成。

**生产验收**（22:35，web-search 线用两条 `web-search-deepseek-acceptance-*` 测试会话经 Gateway 跑真实回合，未投递渠道）：
- 搜索：provider=deepseek，单次 0.33 / 0.38 s，结果 7.4–7.6K 字符，在 Codex 的 1 万字符上限以内，答案正确且附来源；
- 抓取：百度百科经 deepseek 兜底（extractor=deepseek，8.7 s），链路生效，但 DeepSeek Fetch 返回的可能是它那边的旧缓存词条；
- suspicious ownership / unknown provider 为 0。

相对上一版 `v2026.9.1-db91.6-workboard-projection-20261017`：2 个文件变化。

**经 VLab 发版 `disk-budget-stall-20261017`**（monitor-v-production，dev `17afd21b`）
> 验收：共享 VLab 21:54 部署 #383（dev 17afd21b，2 个文件：disk-budget-BzLS0kmH.js 9e5c3708→aa6aaf56、session-history-eviction-d5aiCsHS.js 014136ce→0c43970f，before=V 线上字节）。哈希=after；Gateway ready，部署后 InvalidConfig/suspicious ownership/not registered/TypeError 及 disk budget 错误均为 0。deepseek-flash 真实回合（共享 VLab 已是 DeepSeek web_search 配置，#422/#423 已于 21:12–21:20 验收 5/5）：调用 web_search + bash echo dbs-ok，状态 ok、输出正确。#383 合入前…
- `core` disk-budget-BzLS0kmH.js  9e5c3708 → aa6aaf56
- `core` session-history-eviction-d5aiCsHS.js  014136ce → 0c43970f

## v2026.9.1-db91.6-workboard-projection-20261017

上线：2026-10-17 18:25 CST 装入，18:26 v-self-restart 生效  ·  tag `v2026.9.1-db91.6-workboard-projection-20261017`

**摘要**：两处修复一起上线。

- **#418**：V 每 10 分钟一次的 workboard 全量对账不再长时间卡住主线程。会话列表对它改用只返回生命周期字段的轻量模式（只对没有可见性过滤的系统调用方生效），对账时先在内存里判断，只读写真要变的卡。V 上 18:27–18:49 的 profile 显示：两次全量对账里列会话 3.6–3.9 s → 0.32–0.35 s，逐卡写入基本消失，整段 11–13 s → 约 1.4 s（剩下的是读全部卡片约 1 s）。用户感知：消息正好落在对账窗口时，不再多等 7–13 s。
- **#420**：投影重建窗口去掉整库扫描和 Worker 启动，固定开销 2.2 s → 0.02–0.2 s。大会话在回退、分叉、连续写入后，下一轮能更快接上。

重启后 Cannot reap / InvalidConfig / claim / stream-ack / Cannot inspect Codex / rebuilding / orphan sweep failed / workboard lifecycle failed 均为 0，语音入口 200，夜班在线，parity ALIGNED。还剩的主线程长段是整表读会话条目（会话生命周期清理一次 5.9 s，整表加载 2.7–3.7 s），见 PR #419 的报告，不在本次范围内。

相对上一版 `v2026.9.1-db91.6-archive-retention-cutoff-20261017`：6 个文件变化。

**经 VLab 发版 `workboard-projection-20261017`**（monitor-v-production，dev `0c59dc8d`）
> 验收：共享 VLab 18:07 部署 #418+#420（dev 0c59dc8d，6 个文件，before=V 线上字节）。六个文件哈希=after；Gateway ready，部署后 workboard lifecycle sync/recovery failed、orphan sweep failed、unexpected property、InvalidConfig 均为 0（仅既有 Codex 孤儿 838314 告警）。sessions.list 按 workboard 参数对比 968 个会话：lifecycleOnly 与普通调用的 key/updatedAt/status/hasActiveRun/abortedLastRun 逐行一致，轻量模式无 sharingRole；服务端耗时普通 1671–1838 ms、轻量 713–742 ms（交替两轮）。deepseek-fl…
- `core` config/sessions/session-transcript-reconcile.worker.js  2fa289dd → fdce59ff
- `core` extensions/workboard/index.js  5ac1a060 → 610d45fe
- `core` runtime-api-1CCazqtv.js  95373b6e → 64c75937
- `core` session-transcript-reconcile-j5qhAafV.js  9fac1d4a → 85455fa4
- `core` sessions-read-C6mAMxyQ.js  f681c2da → 36c5a27b
- `core` src-B9mb84px.js  c3a060a7 → 24cc77ba

## v2026.9.1-db91.6-archive-retention-cutoff-20261017

上线：2026-10-17 10:34 CST 装入，10:49 v-self-restart 生效  ·  tag `v2026.9.1-db91.6-archive-retention-cutoff-20261017`

**摘要**：V 的 Gateway 不再每 30–40 分钟卡一次约 7 秒。原因是每次会话 reset / delete / `/new` 都会跑一遍转录归档保留期清理，它读最老的 256 份归档，而要读的列排在 archive_blob 之后，每行都要走完整个 blob 溢出链。V 上这些归档都还没到 14 天保留期，所以每次读完都一份也删不掉。现在扫描限定在 `created_at < now - 最短保留期`，读了候选却一份没删时 1 小时内不再扫；能删的集合与原版一致。V 上 10:49 重启后 Cannot reap / InvalidConfig / claim / stream-ack / Cannot inspect Codex / rebuilding / liveness 延迟均为 0，parity ALIGNED。

相对上一版 `v2026.9.1-db91.6-projection-incremental-20261017`：1 个文件变化。

**经 VLab 发版 `archive-retention-cutoff-20261017`**（monitor-v-production，dev `52f9eb60`）
> 验收：共享 VLab 10:04 部署 #416（session-accessor.sqlite-lifecycle-state-CrB_K2kA.js，before=V 线上 adeb44f2）。Gateway ready、错误 0。真实函数 A/B（VLab 库副本 3120 份归档，原版与补丁版模块各跑两次）：全部 5 天内（V 现状）两版均删 0；10% 设为 20 天前且文件不存在，两版均先删 256 再删 56，剩 2808，结果一致。单测 4/4：40 组随机数据可删集合逐一相同，查询走 retention 索引范围。冷缓存 SQL：旧 158–164 ms 读 256 行，新 6–10 ms 读 0 行（V 上旧查询 profile 6.9 s）。
- `core` session-accessor.sqlite-lifecycle-state-CrB_K2kA.js  adeb44f2 → ea381f9d

## v2026.9.1-db91.6-projection-incremental-20261017

上线：2026-10-17 05:04 CST 装入，05:06 v-self-restart 生效  ·  tag `v2026.9.1-db91.6-projection-incremental-20261017`

**摘要**：会话分叉、回退、旁路追加之后，投影不再整段重建：从旧投影的有效前缀接着算，只重放新增行并找到与旧活跃路径的交汇点，主线程用一个写事务应用增量；无法证明安全的情况一律退回全量。用 V 数据副本测了马晴私聊、夜班群、Tianyi 主会话等 4 个会话：写入后到投影可读 4–7 s → 1.3–2.4 s，主线程最长停顿 2.8 s → ≤179 ms，投影与全量重建逐行一致，模型视图 A/B 零差异。

相对上一版 `v2026.9.1-db91.6-codex-inspection-budget-20261017`：3 个文件变化。

**经 VLab 发版 `projection-incremental-20261017`**（monitor-v-production，dev `f36d4a84`）
> 验收：共享 VLab 05:02 部署 #411。Gateway ready，错误 0、rebuilding 0；deepseek-flash 回合 exec echo 正确，/vds 回合 bash echo vds-f4-ok 正确。V 上 05:06 重启后 Cannot reap / InvalidConfig / claim / stream-ack / Cannot inspect Codex / rebuilding 均为 0，drift 0 findings。
- `core` session-transcript-index-9itOio9h.js  d0e05a56 → 7d14a3c0
- `core` session-transcript-reconcile-j5qhAafV.js  b63bdf05 → 9fac1d4a
- `core` config/sessions/session-transcript-reconcile.worker.js  95b9ddcd → 2fa289dd

## v2026.9.1-db91.6-codex-inspection-budget-20261017

上线：2026-10-17 04:11 CST 装入，04:13 v-self-restart 生效  ·  tag `v2026.9.1-db91.6-codex-inspection-budget-20261017`

**摘要**：大会话的 /vds（Codex 运行时）回合，空闲后第一句话不再报「Cannot inspect Codex processes. Process inspection exceeded its deadline」。原因是 Codex app-server 启动时登记子进程的身份读取沿用了 containment 的 2 s 时限，而同一时刻主线程正被有界历史读取占住约 2.6 s（Tianyi 主会话 10/17 03:28 复现）。现在这一步有独立的 15 s 时限并在超时时重试一次；containment 的 2 s 语义不变。共享 VLab 的 state/npm Codex 副本另行同步为同一字节后 align。

相对上一版 `v2026.9.1-db91.6-projection-checkpoint-20261017`：1 个文件变化。

**经 VLab 发版 `codex-inspection-budget-20261017`**（monitor-v-production，dev `0801d006`）
> 验收：共享 VLab 03:58 部署 #409（Codex 插件 transport-stdio-CyPldczm.js，before=V 线上字节）。Gateway ready，错误 0、Cannot inspect Codex 0；/vds 回合 bash(uname -m) → x86_64。candidate：主线程阻塞 2.6 s / 5 s 修复前 0/3、修复后 3/3，16 s 走重试 2/2（PR #409）。注意：VLab 当时加载的是 state/npm 副本，回合本身未覆盖新代码，已于 04:28 同步并重新 align。
- `codex` transport-stdio-CyPldczm.js  513e62dd → cd3d59c5

## v2026.9.1-db91.6-projection-checkpoint-20261017

上线：2026-10-17 03:39 CST 装入，03:40 v-self-restart 生效（51 s 就绪）  ·  tag `v2026.9.1-db91.6-projection-checkpoint-20261017`

**摘要**：大会话（马晴私聊 2.6 万行、夜班群 1.3 万行等）每轮回合开始的用户消息注解、媒体送达后的助手展示改写，不再让投影整段重建：之前每次改写都要在写锁里把整会话求和 1–5 s，然后后台整段重建 3–7 s，期间新消息（如生图完成后的续跑）直接报“正在重建”失败。现在投影原地保持最新，结果与全量重建逐行一致；仍需重建的分叉/回退期间，回合会等待而不是失败。V 上验收：专用会话 flash 与 /vds 回合正常，投影保持最新，重启后“重建中”报错 0。

相对上一版 `v2026.9.1-db91.6-subagent-lazy-store-20261017`：3 个文件变化。

**经 VLab 发版 `projection-checkpoint-20261017`**（projection-checkpoint，dev `b5c8ddff`）
> 验收：共享 VLab 03:35 部署 #405（3 个 core dist：session-transcript-index、session-accessor.sqlite-transcript-store、builtin-openclaw；before 均等于 V 线上字节）。Gateway ready。专用会话 agent:makaron:explicit:vlab-dev-projection-checkpoint-1792179366 真实回合：deepseek-flash(vlab-worker) exec echo flash-ok → 回复 flash-ok（12 s）；/vds 切换后 Codex 回合 exec echo vds-ok → 回复 vds-ok（15 s）。回合开始的 Codex 原生注解改写已写入（user seq 9 mirrorOrigin=codex-a…
- `core` builtin-openclaw-zQV8Wwjr.js  71c2310a → a44b846a
- `core` session-accessor.sqlite-transcript-store-DV0WFe1a.js  0592e1cd → 74fba951
- `core` session-transcript-index-9itOio9h.js  5504f5de → d0e05a56

## v2026.9.1-db91.6-subagent-lazy-store-20261017

上线：2026-10-17 02:44 CST（V 与 VLab 对齐时间）  ·  tag `v2026.9.1-db91.6-subagent-lazy-store-20261017`

**摘要**：子代理相关查询改为按 key 只读需要的行，不再每次整表解析会话库（#404），去掉每次 1.4–1.6 s 的 Gateway 主线程读取。本节由 #405 的上线会话代为补记，捕获内容为 promote-to-v 生成的原样文件。

相对上一版 `v2026.9.1-db91.6-subagent-settle-20261016`：3 个文件变化。

**经 VLab 发版 `subagent-lazy-store-20261017`**（monitor-v-production，dev `56721d76`）
> 验收：共享 VLab 02:27 部署 #404（F1，3 个 core dist：session-accessor.sqlite-entry、subagent-capabilities、subagent-completion-admission.store；before 均等于 V 线上字节）。Gateway ready，journal 错误 0、Cannot inspect Codex 0、SessionCanonicalKeyMigration 0。真实回合 vlab-dev-1792175398784：exec(date) → sessions_spawn 子代理(exec echo sub-ok-1017) → sessions_yield → 子代理完成回传 → 最终回复 2026-10-17 / sub-ok-1017，子代理深度/权限/完成清理路径全部走到且行为不变。等价性与耗时…
- `core` session-accessor.sqlite-entry-BlklNPKQ.js  6b12190c → a15b1426
- `core` subagent-capabilities-CPAHEjL-.js  76ac1cc6 → 4ee0a32e
- `core` subagent-completion-admission.store-JmpNDYTF.js  ee0d42e6 → c106a6ce

**这期间合入 dev 的 PR**（7 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #406 release: 投影检查点上线计划与真实回合 A/B 记录（#405 后续）
- #405 fix(sessions): 原地改写不再让大会话整段重建投影（投影检查点）
- #404 perf(sessions): 子代理查询只读需要的行，不再整表读会话库
- #402 fix(v-gateway): Gateway 单元禁用 swap，消除 10/16 的 50–70 秒冻结
- #403 perf(sessions): bound sharing metadata reads to the selected page
- #401 release: record PR399 production deployment and acceptance
- #400 Avoid full Workboard histories during lifecycle reconciliation

## v2026.9.1-db91.6-subagent-settle-20261016

上线：2026-10-16 23:33 CST。生产已部署；发布留档与标签状态以对应 PR 为准。

**摘要**：已结束、无需用户通知的子任务会正确结算；原生子任务完成通知和父会话让出等待的凭据完整穿过 Worker 回传，避免后续完成通知无法续接或出现错误提示。

相对上一版 `v2026.9.1-db91.6-voice-task-continuity-20261016-r3`：6 个运行时文件变化。全部来自已验收 VLab 发版 `subagent-settle-completion-20261016e`，源提交 `24ad9998da030cfafb51089b6c1a62d43ea73793`；artifact SHA `a465dd0a42bea1e8b040373de17cc51399179e7c335bf05bca92130c8054149e`。PR #399 经 CI 通过后合入 dev。#398 与 Night Shift #12 不在此次生产字节变更中。

- `core` builtin-openclaw-zQV8Wwjr.js  5638a3b7 → 71c2310a
- `core` embedded-agent-DaSvA-Yk.js  a53fe92d → bcb20f5d
- `core` subagent-announce.requester-settle-wake-B2NSziIo.js  be8a3f7f → ec4c192b
- `core` subagent-registry-read-UaDFTyfW.js  dfcf09fa → 142bb515
- `core` subagent-registry.store.sqlite-hzGu4QSk.js  bc42d6c4 → f37ed94d
- `worker` harness-result.mjs  76840da2 → 0c52961a

本次补齐 Codex 插件 72 文件的发版存档及漂移检测覆盖。其字节与 `v2026.9.1-db91.6-codex-ds-window-20261013.codex` 完全相同；不表示本次修改了 Codex 插件。

**验证**：`v-self-restart` 请求 `20261016-233206-0495`，56 秒就绪，5 个 Worker ready；配置未改，Night Shift 服务未重启。安装前静默待结算积压 194，重启后为 0；逐 runId 验证 194/194 原行仍在，待结算字段全部清除。生产飞书普通、双子任务、单子任务最终消息各一条，三个实际 exec 输出已核验。Night Shift 自动接续 10 卡、转交人工 0，已有新的执行与成功结果。

**边界**：部分卡片仍 blocked，原因待核实；压力 hold 与夜班峰值性能没有被本轮验收证明已解决。运行时回滚备份、逐文件 SHA、真实消息与执行证据见 [生产验证](docs/experiments/subagent-completion-projection.md#生产推广2026-10-16) 和 [结构化回执](docs/experiments/subagent-completion-projection.production.json)。

## v2026.9.1-db91.6-voice-task-continuity-20261016-r3

上线：2026-10-16 08:43 CST  ·  tag `v2026.9.1-db91.6-voice-task-continuity-20261016-r3`

**摘要**：语音挂断与后台任务解耦；任务可原生派生子任务、让出等待并续接，GPT Live 与豆包共用任务控制机制。

相对上一版 `v2026.9.1-db91.6-upstream-5xx-fallback-20261015`：5 个文件变化。

**经 VLab 发版 `voice-batch-shared-20261016e`**（voice-batch-shared-01a0fb0e-20261016，dev `3e97ae41`）
> 验收：Frozen Voice a9ac5168 (177 files, 5caf0813) and five core files revalidated in shared VLab. 2026-10-16 08:20-08:23 actual GPT Live and SeedDuplex synthetic natural speech -> real ASR -> native child spawn/yield/exec and parent announce -> hangup -> Feishu final message independently read back (49.263s /39.771s). Actual steer and followup both in final, foreign owner denied. Five ready idle workers…
- `core` agent-run-control-BeeIeTBf.js  03402763 → 8219c5e8
- `core` runs-5WnDPZ0V.js  40799973 → 056243f5
- `core` subagent-announce-delivery-Dosep7Zr.js  8cd70a86 → 6269e1bd

**经 VLab 发版 `voice-e7-lifetime-20261015d`**（voice-e7-01a0fb0e-20261015，dev `17dff81d`）
- `core` talk-DkFuKRod.js  dc6d6e9f → 80d9cec1
- `core` voice-task-lifetime.js  — → 49a8bf6e

**这期间合入 dev 的 PR**（8 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #392 fix(ops): wait for delegated Worker cgroups to empty
- #391 fix(ops): drain service children before restart configuration
- #390 fix(ops): honor restart lifecycle readiness budgets
- #389 fix(ops): block config writes while Gateway stop is incomplete
- #388 feat(release): consume the standalone Voice manifest safely
- #385 fix(voice): wait for canonical parent projection before continuation
- #374 fix(realtime-voice): preserve trusted run authority for task control
- #378 release: V v2026.9.1-db91.6-upstream-5xx-fallback-20261015 捕获与 CHANGELOG（#375 #377；模型改回 DeepSeek + luna 备用；超时 90 s）


### 独立 Voice 入口与插件（旁路登记）

- 仓库 `vegekyd-sys/v-voice`，冻结提交 `a9ac516860a8856470262957ad6ea0cc2670cb0e`；177 文件，清单 SHA `5caf0813a241cde4968eb9a8c2b76e7dd43abcc77235be53224cfb9474c23c6c`。实际 Gateway 插件路径和 rtc-h5 进程入口均指向该 release。Voice #10–#19、#21、#22；#18 已整合 #17。#2 多账号、#20 草稿未纳入，Grok 不在本轮模型验收范围。
- 详细登记：[manifest](release/voice/voice-a9ac5168-20261016/manifest.json)、[逐文件清单](release/voice/voice-a9ac5168-20261016/artifact-manifest.json)、[核对方式](release/voice/voice-a9ac5168-20261016/README.md)。**漂移哨兵不覆盖 Voice 目录**，必须另查实际插件配置、实际 H5 进程路径及全部 177 文件哈希。不能拿 core 的 0 findings 代替 Voice 校验。
- 入口启用专用飞书 CLI 和 `VOICE_GPT_PROVIDER=v-voice-gpt-live`、`VOICE_HOST_CALL_CONTROL=1`，默认豆包 SeedDuplex。首次入口激活遗漏后两项既有开关，已先回滚入口、修正 Voice profile 后通过官方入口控制器重新激活；没有热改产品文件，没有再次重启 Gateway。原始失败记录保留。

### 实际验收与限制

- 共享 VLab：GPT / 豆包自然口述（合成麦克风）→ 真实 ASR → 子任务 spawn / yield / exec → 原生父任务续接 → 挂断 → 飞书独立读回，分别 49.263 / 39.771 秒收到最终结果。
- V 生产：两款模型各用独立标识，真实子任务与工具时间匹配；挂断后分别 47.448 / 49.074 秒收到最终群消息，已独立读回。steer、followup 均进入最终结果，异主调用被拒。相同标识复用旧结果的负例和日期格式误判均保留，不计为新鲜工具成功。
- 两款模型最终回复插话已验证；报告打开、滚动及收起后的手机视口布局已验证。真实 iPhone Safari 未复测。GPT 一次口述结束因“下次再聊”与页面固定文案不同而停留 ending：已定位、单独修成隔离前端候选补丁，**本版未声称该变体已修复或全项通过**。
- 正式 Gateway 重启使用 `v-self-restart`，请求 `20261016-084228-af39`，71 秒就绪；主服务本次新 invocation 日志 err/关键错误均 0，夜班恢复 up。未增加“不强杀进程”配置，`SendSIGKILL=yes`。此前两次 preflight 因只读 `agent.wait` 观察连接退出，并未重启 Gateway。
- 系统盘 17,287,241,728 字节旧备份在 vdb 副本 SHA 校验通过后删除；原路径只留符号链接，未做第二份大备份。系统盘约 53 GB、vdb 约 27 GB 可用。生产六个 Voice Candidate / tunnel 均已停止，未重新启动。
- 共享 VLab 已再次 align 且 lease 已释放。Voice 源码开关与密钥、用户聊天和音频、数据库均不进入本登记。


## v2026.9.1-db91.6-upstream-5xx-fallback-20261015

上线：2026-10-15 13:01:57 CST 生效（12:58 装到 V；`v-self-restart` `20261015-125959-9db6`，同一次重启让 history-image-e3 一起生效）  ·  tag `v2026.9.1-db91.6-upstream-5xx-fallback-20261015`

**摘要**：#375 + #377。上游 DeepSeek 返回 503 / too busy / 429 / 5xx，或者首个 token 前超时，现在会切到备用模型，不再让用户干等几分钟后看到一句英文错误。10/15 上午 DeepSeek 官方故障（部分中断约 4 小时）期间，V 配了 fallback 却一次也没切过去。
- 根因有三处：9.1 把对端已经回复的 5xx 判成 timeout；worker 失败跨 IPC 回到 Gateway 后，一律被标为不可安全重放；工具执行后遇到 503 直接把错误抛给用户。
- 修复：回移上游 776f76b4b87（对端回复的 5xx 判为 server_error）；有备用模型时，同模型只重试 1 次；worker 跨 IPC 保留状态码，满足条件时交给 Gateway 的 fallback 链；工具执行后遇到 429/5xx，同模型从转录续写，最多 3 次，失败后给中文提示。
- candidate 证据：A = V 原字节，B = 补丁后。worker 路径 503/429/500/504：A 7–10 s 后英文错误、0 次 Grok 请求；B 2.2–4.9 s 看到备用回复。200 后不出 token：A 68 s，B 33 s。（candidate 87895664、cb510391、d66a5bae）
- #377 把 worker.mjs 里写死的 `../core/node_modules/@openclaw/ai` 改成从 worker 正在用的 core 推导。这一行来自 V 的 agent 09:45 热装的 heartbeat-v2 guard；它在 VLab 的目录结构下会让 worker 池起不来。

**同一次重启里的配置变更**（主配置和 worker 那份配置都改了；备份 `/root/{openclaw,worker-openclaw}.json.before-deepseek-back-20261015`）：
- DeepSeek 已恢复：makaron 恢复为 `deepseek/deepseek-flash`，short-v、dealclaw、xiaoai 恢复为 `deepseek/deepseek-v4-pro`，defaults 也恢复；**fallbacks 一律改为 `["openai/gpt-6-luna"]`**（Tianyi 定：主 DeepSeek、备用 Luna）。压缩模型恢复为 deepseek-flash。10:04–13:01 期间临时用 luna 当主模型。
- `models.providers.deepseek.timeoutSeconds` 300 → 90。

**过程记录**：
- 12:2x 为了让共享 VLab 能对齐，先把 V 上 09:45 那份热修撤回到 3e66b4b3（备份 `/root/incident-20261015-heartbeat-revert/`）。
- 本次发版用 #377 修好路径的版本重新带上 heartbeat-v2 guard（`heartbeat-v2-stream-guard.mjs` 51f6aeea 字节不变，所以上面的列表里没有它）。

相对上一版 `v2026.9.1-db91.6-history-image-e3-20261015`：9 个文件变化。

**经 VLab 发版 `upstream-5xx-fallback-20261015b`**（monitor-v-production，dev `7d6e0636`）
> 验收：共享 VLab 12:38 部署 #375+#377（10 文件，worker.mjs 3e66b4b3→198bd1f5 + heartbeat-v2-stream-guard 新增）：worker 池 14 进程正常、ERR_MODULE_NOT_FOUND/plugin service failed 0、journal err 0；vlab.mjs test 会话 vlab-dev-accept-377b-1792039585701（deepseek-flash, vlab-worker）记暗号/exec 工具 391/复述 3/3 正确各 5 s。fallback 切换以 candidate 87895664/cb510391/d66a5bae 为证（VLab makaron 无 fallbacks，xai/openai 无 key 测不到）
- `core` agent-command-DPfawBbr.js  1805b686 → d63e3307
- `core` builtin-openclaw-zQV8Wwjr.js  3e07c3fa → 5638a3b7
- `core` classify-Dm9sTbZz.js  98ea918d → a69e44f5
- `core` embedded-agent-DaSvA-Yk.js  142d248f → a53fe92d
- `core` embedded-agent-helpers-CzpaLpCq.js  79f7f268 → 63002d77
- `worker` harness-failure.mjs  3be999ce → 89419679
- `worker` index.mjs  4f6894da → cfa0e687
- `worker` worker-pool.mjs  197ec4a8 → f6ca5d76
- `worker` worker.mjs  18c949c3 → 198bd1f5


回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-upstream-5xx-fallback-20261015-20261015T045729`（需重启）。配置用上面的备份还原。

## v2026.9.1-db91.6-history-image-e3-20261015

上线：2026-10-15 11:28 CST 装到 V（未重启；随 12:30 窗口的重启生效）  ·  tag `v2026.9.1-db91.6-history-image-e3-20261015`

**摘要**：#355 + #345 合并发版（PR #372）。
- **#355 历史图片不再重复缩放**：早就被裁掉的历史图，每轮都在 worker 主线程上从 2048 px 重新缩到 1200 px，单张约 0.45 s。共享 VLab 真实飞书里，会话已有 8–12 轮带图时，命令→首次模型调用从 9.6–11.4 s 降到 7.3–8.5 s。模型请求逐字节不变；`OPENCLAW_HISTORY_IMAGE_RESIZE_SKIP=0` 可以关掉。
- **#345 DeepSeek 图片预算补漏（E3）**：provider 那一份按图片计数；中文提示能真正发到用户。

**另外 1 个文件不在 core 捕获范围内**（捕获只覆盖 `dist/`），按安装计划手写：
- `core` node_modules/@openclaw/ai/dist/openai-completions-D0QZ0AyB.mjs  6a34cb79 → 915ac13d

**下面两个「流程外改动」是 V 自己的 agent 改的**（2026-10-15 09:45–09:53 CST，用户 openclaw，从 workspace 用 `sudo install` 安装）：只给 2 个 heartbeat-v2 定时任务加了「30 s 内必须见到首个 SSE 事件」的传输期限，是在 DeepSeek 故障期间加的。10:04 重启后已经生效。#375 以这份字节为底本，所以先保留，Tianyi 可以决定撤回。

相对上一版 `restart-speed-2-reconcile-20261014`：6 个文件变化。

**经 VLab 发版 `history-image-e3-20261015b`**（claude-history-image-e3，dev `e8e01051`）
> 验收：#372（dev 5aa37e2f/打包 e8e01051）5 文件，线上哈希核对一致。真实飞书「VLab 发布验收 B」vlab-worker/deepseek-flash 16 回合（12 张 4032x3024 图 + view_image + 4 次汇总）16/16 正确。同深度 A/B（rollback→V 字节 vs 重新部署）：命令→首次模型调用 A 9.6–11.4 s vs B 7.3–8.5 s；第二次调用准备差异仅出现在 DeepSeek 503 重试回合，candidate 9745f5af/73492e00 受控对比无差异。journal err 0；503 为上游（V 同期也有）。证据 ~/v-upgrade-private/history-image-e3-20261015/shared-vlab-evidence.md
- `core` agent-runner.runtime-CAdsMsQt.js  75b5b4b1 → 8c192b9d
- `core` embedded-agent-DaSvA-Yk.js  22dad1ef → 142d248f
- `core` embedded-agent-helpers-CzpaLpCq.js  342e6269 → 79f7f268
- `core` history-image-prune-Dg0CDQ4a.js  2811753f → dbe28902

**流程外改动**（这些字节没有由任何 VLab 发版产生，是在 V 上直接改的）：
- `worker` worker.mjs  3e66b4b3 → 18c949c3
- `worker` heartbeat-v2-stream-guard.mjs  — → 51f6aeea

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-history-image-e3-20261015-20261015T031107`（需重启；包括 node_modules 下那个文件）。

## restart-speed-2-reconcile-20261014

上线：2026-10-14 16:33 CST 生效（16:32 装到 V）  ·  tag `restart-speed-2-reconcile-20261014`

**摘要**：Tianyi 于 2026-10-14 批准（「同意上 V，启动计时也打开，跟其他有效果的 PR 一起上」）。合并两项：
① #368：重启后第一条消息不再在 worker 里等 Gateway 解析密钥。worker 每一轮都通过 `secrets.resolve` 解析 agent 运行时
SecretRef，原来超时 30 s，Gateway 要等 worker 池起来才应答；现在 worker 里最多等 3 s，之后本地解析，结果相同。
② #360 的 worker 一半：会话投影重建的 reconcile worker 改为只读打开，每行只读一遍，不再在 agent 库上开不带标签的
IMMEDIATE 写事务。

**上 V 实测**（16:33:29 经 `v-self-restart` 计时重启，临时开 `OPENCLAW_GATEWAY_STARTUP_TRACE`，测完已移除）：
- 第一条消息：进入 worker 后 3 s 回退本地解析，4.4 s 开始准备 prompt（10/13 是 8–18 s）。
- 这次重启飞书连上 51 s、首个 worker 56.9 s、ready 63.8 s，比 10/13 的 31/37/43 s 慢。trace 显示多出来的在
  `cli.main.gateway-run-bootstrap`（18.6 s，10/13 08:48 约 6 s）：cron-repair、plugin-index-persistence、config-snapshot
  ×5 等启动迁移/修复，OpenClaw 只在配置或构建指纹变化后才重跑；两次之间 V 有过别的发版和配置改动，待下次同配置重启确认。
- Gateway 就绪后主线程卡 15 s + 8 s（16:34:35→16:35:01），第一条回复因此 45 s 才出现（模型首字只用了 6.8 s）。
  对比历次重启，这段卡顿一直存在（10/12 22:14 改动前 33 s、10/13 23:08 16 s），不是本次引入，作为下一轮目标。
- 原生校验器 16:39 开始、17:06:26 9 项通过（27 分钟，下午负载下）；期间 liveness 告警 7 次，之前 33 分钟 8 次。
- NRestarts 0，无 restart recovery claim、Cannot reap、EROFS。

相对上一版 `v2026.9.1-db91.6-codex-ds-window-20261013`：2 个文件变化。

**经 VLab 发版 `restart-speed-2-reconcile-20261014`**（claude-restart-speed，dev `63e988b1`）
> 验收：合并 release（#368 + #360 worker 一半），dev 63e988b1。restart-speed（#368）：candidate 配置加 V 那类 SecretRef，worker 进程探针 Gateway 启动期间 secrets 解析 18.2 s→3.2 s 后本地解析、值相同，就绪后 171→180 ms 经 Gateway 不回退（candidate-3136aa98/46d299bd）；共享 VLab 16:08 受控重启 RS2C：8/8 沿用、飞书 24.6 s、首 worker 38.6 s、ready 45.0 s，重启后 27.5 s 发消息 48.5 s 见回复（vlab-worker），exec 回合 worker 执行并原样回复随机 UUID。#360 worker：~/v-upgrade-private/restart-speed-2-…
- `core` command-secret-gateway-DCJZ8pGz.js  d139c36e → f28f2fbe
- `core` config/sessions/session-transcript-reconcile.worker.js  9e676169 → 95b9ddcd

## v2026.9.1-db91.6-codex-ds-window-20261013

上线：2026-10-13 23:09 CST 生效（22:40 装到 V；`v-self-restart` `20261013-230822-e668`，23:08:53 停 → 23:09:49 ready，56 s）  ·  tag `v2026.9.1-db91.6-codex-ds-window-20261013`

**摘要**：#361，/vds（Codex + DeepSeek）按 DeepSeek 的真实窗口（100 万 token）压缩，不再按 GPT 默认的 24.48 万。上线前 V 上 DeepSeek 线程每小时压缩约 1.56 次（10/13 共 55 次），每次压缩要读整段历史、回复变慢；上线后到 10/14 15:00 压缩 0 次，"oversized thread" 日志 52 → 0。

相对上一版 `v2026.9.1-db91.6-tooling-prepare-20261013`：core / worker / 飞书 / 钉钉 / 企微 0 个文件变化。变化全在 Codex 插件里；Codex 插件不在捕获范围内（`scripts/lib/runtime-components.mjs`：V 与 VLab 有意跑不同版本），以下按 V 上的安装计划 `/opt/v-release-backups/v2026.9.1-db91.6-codex-ds-window-20261013-20261013T144039/plan.json` 手写：

**经 VLab 发版 `codex-ds-window-20261013`**（dev `ebca7d5c`；验收记录 PR #364）
- `codex` run-attempt-D1hJO4fX.js  bb0b0354 → 8ab51650
- `codex` v-deepseek-model-catalog.json  （新增）→ 6df9d13d
- `codex` v-deepseek-base-instructions.md  （新增）→ 3b08633f

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-codex-ds-window-20261013-20261013T144039`（需重启）。

## v2026.9.1-db91.6-tooling-prepare-20261013

上线：2026-10-13 21:49 CST 生效（21:24 装到 V；`v-self-restart` `20261013-214736-a0c8`，21:48:08 停 → 21:49:09 ready，61 s，清掉 3 条 Codex 孤儿登记）  ·  tag `v2026.9.1-db91.6-tooling-prepare-20261013`

**摘要**：两件事一次重启。
- **#360（主进程那一半）会话投影重建每行只读一遍。** `sessions.transcript-index.prepare` 在主线程同步跑，上线前每小时 12.3 次慢操作、最长 21.1 s；上线后到 10/14 11:00 每小时 4.3 次、最长 8.6 s。顺带 `sessions.history.read` 慢操作 4.5/h → 0.9/h，等写锁导致的回合失败 0.83/h → 0.46/h。worker 只读打开那一半没上：共享 VLab 的发布工具拒绝路径含 `sessions/` 的目标文件，拆到下一批。
- **#358 群聊换人说话不再换 Codex 线程。** 群 oc_88d96b7e 之前每换一个发言人就新开线程、重放整段历史并频繁压缩；现在成员续用群主线程。单独效果和 #361 混在一起，分不出来。

同一晚 22:00 另外装了 #363（`/opt/v-sentinel/v-memory-indexer*`，旁路组件，不走 promote）：v-memory-indexer 的密钥改用 execve 环境传入，进程命令行上不再出现任何密钥（上线前 60 个）。

相对上一版 `v2026.9.1-db91.6-claim-workboard-20261013`：core 1 个文件变化，另有 1 个 Codex 插件文件（不在捕获范围内，按安装计划手写）。

**经 VLab 发版 `tooling-prepare-20261013`**（transcript-index-prepare，dev `94e1ba39`）
> 验收：~/v-upgrade-private/tooling-prepare-20261013/shared-vlab-evidence.md：飞书 vlab-worker 12 回合全对、无干扰批首字 4.3/4.7/4.5/5.1 s 与 claim-workboard 持平、journal ERROR 0；#358 toolset 2 线程、成员 3 次续用主人线程、暗号全对、conversations_list 被拒；#360 上线 chunk 对共享 V 数据副本 4176 会话 prepare 与 V 原版 0 差异（candidate-4f7c12e1）
- `core` session-transcript-index-9itOio9h.js  ae034fcf → 5504f5de
- `codex` thread-lifecycle-DAcEJ_Om.js  a9f76cf4 → 4cceab62

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-tooling-prepare-20261013-20261013T132420`（需重启）。

## v2026.9.1-db91.6-claim-workboard-20261013

上线：2026-10-13 17:31 CST 生效（17:16 装到 V；`v-self-restart` `20261013-173030-4f8e`，17:30:36 停 → 17:31:28 ready，51 s，清掉 3 条 Codex 孤儿登记）  ·  tag `v2026.9.1-db91.6-claim-workboard-20261013`

**摘要**：Tianyi 10/13 同意 PR 评估（docs/pr-triage-2026-10-13.md）的今晚批次，两件事一次重启。
- **#353 重启恢复认领不再把群永久卡死。** 消息准入时会话转录投影正在重建，准入写入抛错后恢复认领留在会话上，此后这个群每条消息都报 `restart recovery claim changed`，只有重启能解开。10/12 13:00–23:00 CST 有 4 群 1 私聊被卡（日志 2,128 行），回复最晚迟到约 3.5 h。现在写入失败会按本控制器自己的 run id 恢复会话原状态、清掉认领，同一条消息的重试正常被接纳。
- **#314 派卡只读需要的卡。** 启动卡片时 `buildWorkerContext` 和父卡检查不再全量读看板（4000 多张卡）。上线前 V 上 `dispatchWithOptions` P50 约 1.2 s（10/12 22:18 起 18 h 共 187 次、合计 235 s 主线程）。

**上 V 实测（重启后）**：`dispatchWithOptions` 前 4 次 150 / 182 / 231 / 279 ms（上线前 P50 1.20–1.27 s）；`restart recovery claim changed` 0。夜班随重启自动 holding → resuming（0 项需人工）。重启后 17:33 有一条私聊 Codex 回合报 `Cannot inspect Codex processes … exceeded its deadline`（重启后进程检查超时，10/06、10/12、10/13 10:55 都出现过，与本次无关），用户 17:34 起的消息正常处理。#353 的错误路径要等下一次投影重建时准入才会触发，判据是之后 `restart recovery claim changed` 仍为 0。

相对上一版 `voice-streamed-hangup-20261013b`：3 个文件变化。

**经 VLab 发版 `restart-recovery-claim-release-pr353-v1`**（pr353-regression，dev `ecc162ba`）
- `core` reply-admission-ticket-QG2vY13O.js  3001280f → 078c3742

**经 VLab 发版 `claim-workboard-20261013`**（pr-triage-batch-20261013，dev `b97766d3`）
> 验收：~/v-upgrade-private/claim-workboard-20261013/shared-vlab-evidence.md：#314 真实 RPC 父卡拦截/放行、派卡 339–392 ms、worker 提示父卡结果与最近完成工作逐项正确；飞书 vlab-worker 8 回合全对、热态首字 4.4–4.8 s 与部署前持平、ERROR 0；#353 错误路径为单元复现
- `core` runtime-api-1CCazqtv.js  6ea87f96 → 95373b6e
- `core` sqlite-store-CH-caj1l.js  321499f3 → 90437478

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-claim-workboard-20261013-20261013T091621`（需重启），只换回这 3 个文件。

## voice-streamed-hangup-20261013b

上线：2026-10-13 10:22 CST 装到 V（备份 `/opt/v-release-backups/voice-streamed-hangup-20261013b-20261013T022215`），Gateway 业务排空后受控重启生效  ·  tag `voice-streamed-hangup-20261013b`

**摘要**：Voice 控制修复（Voice #4/#5，已合入并上线 85d18ab）：后台任务还在跑时挂断能干净结束；Agent 最终回复期间用户插话，回复听得见且不再续读。Gateway 侧只更新 #344 已合入的实时委派控制器一个文件，没有新增 exec 准入、权限或 Worker 改动；最终字幕修复只切换 Voice 入口。

相对上一版 `restart-speed-20261013`：1 个文件变化。

**经 VLab 发版 `voice-streamed-hangup-20261013b`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `ecc162ba`）
> 验收：/Users/tianyicai/v-upgrade-private/voice-native-turn-control-20261012/streamed-hangup/acceptance-report.md；真实WebRTC+Agent final插话后回复听得见且不续读；后台查询未返回时挂断，最后转录到Gateway close 7.940秒，WebRTC closed、空白拨号页、mic sender disabled；Voice 57a774df，153文件0884f80922900d7bf49ae7e712fb1fe85498f9913665c591f991ea1ee49e08df。
- `core` realtime-quicksilver-delegation-controller-B0yPpiHp.js  7ddf7fae → 3e098e6a

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/voice-streamed-hangup-20261013b-20261013T022215`（需重启）。

## restart-speed-20261013

上线：2026-10-13 08:30 CST 生效（08:20 装到 V，08:26 首次重启）  ·  tag `restart-speed-20261013`

**摘要**：Tianyi 于 2026-10-13 批准（「发吧 如果有问题注意回滚 新重启速度注意计时」）。V 重启到能用从约 200 s 降到约 40 s：干净重启时 8 个 agent 库（22 GB）沿用上一生命周期的全量检查，不再每次启动前重读（崩溃、重启宿主机、撤销、过期、文件变化仍全量）；worker 预热不再和 Gateway 互相等 30 s 的 `secrets.resolve`；worker 用上 dist 解析快路径，Gateway/worker 开 Node 编译缓存。同时装 drop-in `restart-speed.conf`（`ProtectControlGroups=no`），V 的原生后台校验器从 10/05 起一直 EROFS 失败，现在每次启动后约 5 分钟和每天全量检查一次。

**上 V 实测**（`lab/restart-speed-accept.mjs --target v`，经 `v-self-restart`，秒，从发起重启算）：

| | 上线前典型（10/10–10/12） | 首次重启 08:26（无上一生命周期记录，仍全量） | 计时重启 08:30 |
|---|---|---|---|
| db91 预检 | 110–112 | 129 | 0.03（8/8 沿用） |
| 飞书连上 | ≈148 | 171 | **31.3** |
| 首个 worker 就绪 | ≈193 | 180 | **36.6** |
| `[gateway] ready` | ≈199 | 187 | **43.4** |
| 连上后发消息 → 看到回复 | — | 173 → 214 | 32.7 → 62.5 |

worker 预热 40–45 s → 7–13 s。重启后两次 exec 回合（08:31、08:32）均由 vlab-worker 执行，转录里 exec 结果与回复的随机 UUID 一致。08:43:52 原生校验器 9 项通过、0 失败（V 上自 10/05 以来第一次）；全程 NRestarts 0，无 liveness 告警、无 restart recovery 报错。未达 30 s 的部分：Gateway import/插件到飞书连上约 29 s；重启后第一条消息从进入 worker 到开始准备 prompt 约 18 s（第二条起 1–10 s），原因待查。

相对上一版 `v2026.9.1-db91.6-mirror-facts-identity-20261012`：7 个文件变化。

**经 VLab 发版 `restart-speed-20261013`**（claude-restart-speed，dev `640a60f6`）
> 验收：共享 VLab 2026-10-13 02:20 受控重启（lab/restart-speed-accept.mjs RS1）：db91 8/8 库沿用上一生命周期全量检查，预检 29 ms（部署那次重启无记录全量 193 s）；飞书 WS 23.7 s、首个 worker 37.3 s、gateway ready 43.4 s（部署那次约 234/253/257 s）；重启后 25.8 s 在「VLab 发布验收 B」发消息，53.3 s 看到回复，Runtime vlab-worker；exec 回合 7.4 s 由 worker 执行并原样回复随机 UUID；启动后原生校验器 9 项通过、0 失败，8 个 agent 库收据全部换成 native-verifier-child；worker 预热 15–19 s，快路径/编译缓存/secrets 不阻塞均生效。candidate：59…
- `core` agent-command-DPfawBbr.js  e3cab0b4 → 1805b686
- `core` index.js  3f485880 → fe549415
- `core` db91-integrity-bootstrap.mjs  7c276dfa → 87b7fa47
- `core` db91-restart-carry.mjs  — → 5f18d635
- `worker` worker.mjs  8b466a60 → 3e66b4b3
- `worker` compile-cache.mjs  — → fc88a3a9
- `worker` dist-esm-resolve-fast-path.mjs  — → 9a14e717

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #350 V 重启提速：db91 检查干净重启沿用、worker 不再等 30 秒、启动缓存、修复 V 后台校验器
- #344 Gateway: keep a minimal GPT Live result-delivery seam
- #349 fix(sentinel): 用户收不到回复时报警；夜班卡片消息不再进哨兵群

## v2026.9.1-db91.6-mirror-facts-identity-20261012

上线：2026-10-12 22:18 CST（v-self-restart 就绪）  ·  tag `v2026.9.1-db91.6-mirror-facts-identity-20261012`

**摘要**：转录镜像查重（`session.transcript.mirror-facts`）在会话投影被标脏时，不再把整段转录读进主线程，改查 identity 表（PR #315）。起因：10/12 16:50–17:24 V 整体不可用，当天 mirror-facts 慢事务累计 426 次，是 Gateway 主线程最大的同步读取来源（16 点 45 次/77 s、17 点 137 次/190 s）。

**证据分两类**：
- 修复本身：VLab candidate `e431fff2`，与上线字节相同，36,505 条事件的标脏会话 1,278 ms → 13 ms，插桩证明原版整段读、补丁走 identity，原版写出 V 同款慢事务日志 7 条、补丁 0 条；candidate `424706ba` 对 V 数据副本全库比对 identity 与整段读 0 差异。
- 回归：共享 VLab 部署后真实飞书 /vds 回合正确、转录无重复，首字热态不慢。共享 VLab 没有标脏会话，这部分不覆盖修复路径。

**上线**：Tianyi 在 pr315 验收 session 说「你上线去吧」。`promote-to-v.mjs` 22:04 装字节（捕获步骤因丢包失败，22:2x 补跑捕获、哨兵、align）；`v-self-restart` `20261012-221418-1949`，22:18:12 就绪（203 s），worker 5，Codex 孤儿登记清掉 2 条。

**上线后**：重启前 21:00 起繁忙大会话已安静，标脏重建（transcript-index.prepare）与 mirror-facts 都是 0，所以重启后的 0 还不能说明修复生效；要等下一次出现标脏重建时，看 mirror-facts 是否仍为 0。重启前后都有 5 个会话报 `restart recovery claim changed`（13:59 起，与本次无关，另行处理）。

**10/13 生产效果**：V 文件日志统计，上线前（10/12 00:00–22:18，约 22 h）`session.transcript.mirror-facts` 慢事务 511 次、合计 721 s、最长 7.3 s；上线后（至 10/13 16:10，约 18 h）9 次、合计 11 s、最长 1.5 s。同期标脏重建 `transcript-index.prepare` 仍有 104 次，说明修复路径已被真实触发（见 docs/pr-triage-2026-10-13.md 第 2 节）。

相对上一版 `v-voice-content-product-20261011`：1 个文件变化。

**经 VLab 发版 `mirror-facts-identity-20261012`**（pr315-mirror-facts，dev `3490b79a`）
> 验收：/Users/tianyicai/v-upgrade-private/pr315-mirror-facts-20261012/shared-vlab-evidence.md: 部署后真实飞书 Codex(/vds, DeepSeek Flash) 6 回合回答全对、跨重启记忆保留、转录 254 键无重复；vlab-worker 8 群首字热态 P50 4.8/4.9s vs 部署前 6.3/5.0s；Codex 3.3-4.0s vs 3.3-3.9s；部署后 mirror-facts 慢事务 0；标脏大会话 1278->13ms 与 V 同款日志见 candidate e431fff2，全库比对 0 差异见 candidate 424706ba
- `core` session-accessor-K0XuW6ln.js  5c2eb542 → 30c7b9d6


**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #315 perf(sessions): 转录镜像查重在投影追赶期间改查 identity 表，不再整段读转录
- #341 fix(v): /vcc 在 900k 自动压缩，不再贴着 1M 上限
- #339 test(v-browser-fill): 验收驱动支持生产 V；exec 回归驱动
- #337 fix(voice): 修复直接工具运行准入与飞书 CLI 身份
- #336 test(v-browser-fill): 真实飞书多 harness 验收驱动

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-mirror-facts-identity-20261012-20261012T140419`（需重启）。


## v-voice-content-product-20261011

上线：2026-10-11 02:27 CST 启动生产 Gateway，02:34 CST 切换 H5；tag `v-voice-content-product-20261011`。

**摘要**：Voice 使用简洁的 Web/H5 通话布局，报告和图片、视频可展开阅读；默认豆包 SeedDuplex，展示真实模型名；补回打招呼文字，挂断清空聊天、文档和输入，回到首次进入状态。通话期间申请 Screen Wake Lock，浏览器后台或不支持时遵循系统行为。

**来源**：共享 VLab `voice-content-product-20261011-v3`，已验收源码 `b93d0585b38dbf649f2dd999612d37be1f063b9c`（#307、#330、#332）；产物 SHA256 `b8f3387b2c9cb33bc84e4289dcfe73feb034006f70cec2b4eb405d78a8a734a2`。H5 固定同一提交，139 文件总指纹 `36b39a668767a4da812d6a6d23acb468907c20ba8244c1a08a8ddcc2633e8058`。#333 仅修正头像目录计数，不改变上线字节。

**真实运行文件差异**（对上一生产捕获逐文件比较）：
- `core` realtime-quicksilver-session-B3HKftDE.js：f0b01553 → 22ae5c48，后台完整文档保留给屏幕，语音输出简短摘要；媒体 URL 不进入过程口播。
- `core` talk-DkFuKRod.js：2d740a7c → dc6d6e9f，相同后台文档与摘要策略。
- Worker、飞书、钉钉、企微捕获无文件变化。此捕获不是将 dev 上其他修改重新部署一次。

**验收**：共享 VLab 真实 GPT Live 图片读取、完整文档、短口播、继续对话和挂断复位通过；SeedDuplex/Grok 通话以及 Candidate 视频播放证据按同一字节基线复用。生产默认 SeedDuplex、真实开场文字、合成语音提问和回答、挂断复位已通过。物理 iPhone 不熄屏和听感尚未在本轮自动验收。

**运维**：用户授权核对并暂停旧夜班任务。4 条登记实际为 10/9 孤儿运行，原生取消显示不存在；一致性备份任务/业务库，保留 365 项文件和已有付费生成结果，退出旧登记，不重新生成或重试。启动后登记显示 failed，原业务卡片仍为 1 done、3 blocked。两条额外飞书运行自然完成后才停止 Gateway。原 Gateway PID 963964 正常退出，新 PID 1158451；生产配置 SHA256 未改变；临时停止参数已移除。共享 VLab 已 align 到本次生产产物。

回滚：Gateway 用 `node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v-voice-content-product-20261011-20261010T182048` 后按流程重启；H5 恢复上一入口 `/opt/openclaw-voice-h5/releases/gpt-live-52eefaab221ed8e1e20d439133875ee2cfcb4b19/lab/gpt-live-h5`。备份保留在 V 的 `/var/lib/v-voice-release/voice-content-product-20261011-v3`，不含在 Git 中。

## v2026.9.1-db91.6-night-batch-20261010

上线：2026-10-10 23:03 CST（v-self-restart `20261010-225957-0e63`，22:59:57 请求，196 s 就绪，清掉 2 条 Codex 孤儿登记）  ·  tag `v2026.9.1-db91.6-night-batch-20261010`

**摘要**：Tianyi 10/10 定的晚间批次，一次重启上三件事。
- **#322 /vds 看图不再撑爆请求体**：DeepSeek Codex 线程关掉 Codex 原生 view_image，改用 OpenClaw view_image（JPEG、每张 ≤1 MB）；OpenClaw view_image 长边 1200 → 2048（DeepSeek 看到的像素与原图相同）；413 / 请求体过大时清掉线程绑定，下一条消息换新线程。起因：10/10 11:41 起张寒冰私聊每条都 413——Codex 原生 view_image 原样存 PNG（单张至 13.4 MB），DeepSeek 无状态、每次整段重发、上限 48 MiB。对比与证据见 `experiments/vds-image-context/README.md`。
- **#317（#316 的 v2）工具调用后的 NO_REPLY 不再冒英文兜底句**（10/10 15:03 群里加 👍 后出现 "The tool run finished, but no final summary was produced…"）。
- **#318 → #324 没有正文的流式卡片撤回**，不再留只有页脚的空卡片；#318 条件写错（每张卡都带任务状态对象），共享 VLab 真实飞书复验时抓到，#324 改为按任务状态行判断。已知副作用：卡片撤回前会闪现约 3 秒，飞书可能留「撤回了一条消息」提示，Tianyi 接受。

**重启后的一次性影响**：每个已有 /vds 会话的第一条消息换一次新线程（会话记录投影续上上下文）；默认 harness 看图长边变 2048，DeepSeek 每张图多计约 45% token。

**这次的文件**（经 VLab 发版 `night-batch-20261010-v2`，vds-view-image，dev `c85bbc45`，PR #317 #318 #322 #324）
> 验收（共享 VLab）：真实 /vds 回合两张 1080×1920 PNG 暗号全对、Codex 线程只存 JPEG；升级前已有的 /vds 会话首条消息换线程、7 s 回复、上下文保留；默认 harness 看图回归正常；candidate e8a80d8c 复现 413 卡死、修复后换线程恢复；candidate 67ce0f76 请求体 24.2 → 3.8 MB、追问首字 8.7 → 2.4 s。表情：「VLab 发布验收 B」20:03/20:07 有 THUMBSUP、群里无机器人消息、空卡片 3 s 内撤回、无 "lacked a final answer"。
> 验收（V，重启后）：专用会话 `agent:makaron:explicit:v-accept-vds-view-image-mv2j8dqp`（deliver:false）两个暗号全对、线程只存 JPEG、provider deepseek、整轮 23 s（`lab/accept-vds-view-image.mjs`）；表情在「V 生产发布验收 0910」23:11 通过（THUMBSUP、无机器人消息、23:12:04 Discarded streaming card、无追问）。重启后 Gateway 日志无 413 / Cannot reap / lacked a final answer。
- `core` builtin-openclaw-zQV8Wwjr.js  972d25fe → 3e07c3fa
- `core` openclaw-tools-BODVdJQD.js  637c86f3 → af27d9ae
- `feishu` monitor.account-WFdlCDhR.js  763bb8eb → 31238429
- Codex 插件（npm 管理，不在捕获范围）`thread-lifecycle-DAcEJ_Om.js` c0a9ce77 → a9f76cf4、`dynamic-tools-BU9tmlYm.js` 2de5868b → f3ad9f4d、`side-question-BTZAII4l.js` 9be0ea6c → 1ca216cf、`run-attempt-D1hJO4fX.js` d25e0d91 → bb0b0354

回滚：`node scripts/promote-to-v.mjs --undo /opt/v-release-backups/v2026.9.1-db91.6-night-batch-20261010-20261010T145251`（需重启）。

**记账说明**：本次捕获在 `worker-secret-egress-20261010` 撤回之后（V 的 worker.mjs 为 8b466a60、无 secret-egress-worker.mjs），撤回的捕获与章节在 #327。共享 VLab 的 production-worker 仍是撤回前的字节，align 前需按 V 同步。

## worker-secret-egress-revert-20261010

回滚：2026-10-10 22:32 CST（V 文件 `promote-to-v --undo`，随后 `vlab.workers.roll` 换代，未重启 Gateway）  ·  tag `worker-secret-egress-revert-20261010`

**摘要**：撤回 `worker-secret-egress-20261010`。那次上线让 worker 里的 exec 带上凭据库的出网占位符，但凭据库条目会**覆盖** worker 从 Gateway 服务环境继承的同名变量。`MAKARON_API_KEY` 两边值不同：17:52 起新起的 worker 里，夜班调 Makaron 用的是凭据库那把「群聊任务」账号的 key，而不是原来的个人账号 key。17:51–22:32 共 3571 次 www.makaron.app 请求被换了 key（18 点 1750、19 点 1696），夜班 DL-1010-04/05 共 31 个项目建在「群聊任务」账号下、其余额被耗到 2 积分，部分提交因余额不足失败；另有回合结束后仍在跑的后台命令因代理授权已撤销而失败（makaron 402 次、飞书 27 次）。其他重名条目：`BROWSER_USE_API_KEY` 值不同但期间无请求；三个 `VOLCANO_*` 值相同（语音 15 次替换不换账号）。修复需改为不覆盖继承的同名变量，并处理后台命令的授权生命周期，重新验证后再上。

相对上一版 `worker-secret-egress-20261010`：2 个文件变化。
- `worker` worker.mjs  8c6b2e92 → 8b466a60（复原）
- `worker` secret-egress-worker.mjs  515e211e → —（删除）

## worker-secret-egress-20261010

上线：2026-10-10 18:10 CST  ·  tag `worker-secret-egress-20261010`

**摘要**：凭据库里的 `secret` 条目（飞书凭据卡、`secrets request` 存的）以前在 worker 里的 exec 中是空的：出网代理只在 Gateway 进程里，worker 拿不到占位符，带凭据的请求不带鉴权、一律 403（10/10 群里 /vcc 派子会话调 AgentMail、Vercel 都是这样）。现在 worker 在自己进程里启动同一个原生出网代理，exec 拿到占位符，请求在允许的域名上被替换成真值；发往其他域名的会被代理拒绝（502），回合结束即撤销授权。只换 worker，`vlab.workers.roll` 生效，没有重启 Gateway。V 上验收：新一代 worker 全部 `[worker-secret-egress.1] active`（167–366 ms）；一轮 worker 回合里 `AGENTMAIL_API_KEY` 是占位符、有代理，AgentMail 列收件箱 200，返回 `hey-v@agentmail.to`。

**未完成的记账**：上一版 V 之后、这一版之前，V 还上过 `v2026.9.1-db91.6-batch-20261010-codex-feishu-workboard`、`v2026.9.1-db91.6-firsttext-card-note-20261010b`（捕获与章节在未合并的 #312）和 `batch-20261010c-workboard-sessions-tail`（尚无捕获）。所以下面只列本次的文件；`release-notes.mjs --from release-batch-20261009` 会把那几次的文件也算进来。

**这次的文件**（经 VLab 发版 `worker-secret-egress-20261010-v1`，claude-secret-egress，dev `c0e7f58a`，PR #319）
> 验收：candidate 同一字节、开启 secrets.egressProxy：开 candidate-b8d46520 值送达（len 40 哈希一致）、未授权域名 502、回合后同一代理凭据 407；关 candidate-907e033e len 0、无代理（复现 V）。共享 VLab 未开启 egressProxy：5/5 worker `disabled-by-config`、预热 5/5，真实回合在 vlab-worker:0 exec 正常。
- `worker` worker.mjs  8b466a60 → 8c6b2e92
- `worker` secret-egress-worker.mjs  — → 515e211e

## v2026.9.1-db91.6-firsttext-card-note-20261010b

上线：2026-10-10 01:27 CST（v-self-restart `20261010-012343-e920`，Tianyi 01:23 要求立即重启，187 s 就绪）  ·  tag `v2026.9.1-db91.6-firsttext-card-note-20261010b`

**摘要**：修 #298 上线后的回归。batch-20261010 上 V 后，Tianyi 体感变慢、卡片底部 footer 逐字打出。原因是提前建卡时还不知道模型，footer 只有「Agent: …」，模型选定后用流式接口（`PUT …/elements/note/content`）补全，而且这次写入排在正文后续所有更新之前。V 上「卡片建好 → 首段正文」多出 1–21 s，投递 P50 从上线前的 1.2 s 变成 1.8 s，P95 15.8 s。#304：模型一选定就在后台补全 note；需要补全时改成整组件替换（`/elements/note`），不再排在正文前面。

V 前后对比（统一口径：首字 = 飞书 create_time → 首段正文推送；同样 5 个测试群 × 2 轮，重启后满 20 min 再测）：

| | 首字 P50 / P95 | 投递 P50 / P95 |
|---|---|---|
| 上线前（00:11，旧代码，高负载） | 13.6 / 20.4 s | 1.2 / 1.3 s |
| #298（00:45） | 9.1 / 约 27 s | 1.8 / 15.8 s |
| #304（01:44） | 8.6 / 12.1 s | 0.8 / 1.0 s |

首字的变化里有一部分是负载差异；投递这一段是 #298/#304 直接影响的部分。教训见 memory `ship-only-verified-no-slowdown`：上 V 前要拿到「关键路径不变慢」的证据；首字只用统一口径报。

相对上一版 `v2026.9.1-db91.6-batch-20261010-codex-feishu-workboard`：1 个文件变化。

**经 VLab 发版 `firsttext-card-note-20261010b`**（firsttext-0jwr2n，dev `de3d64c4`）
> 验收：2026-10-10 01:20 CST firsttext-card-note-20261010b = #304 (dev de3d64c4; feishu monitor.account 96f7b0b8 -> 763bb8eb) on shared VLab (live config renderMode=auto, unchanged), group 「VLab 压测 23」, same prompts A vs B. A = V bytes (batch-20261010, #298 only): deepseek token->first answer push 0.80-0.87 s (card send ~0.55 + queued note PUT), token->visible 1.50/1.52/1.61/2.08 (P50 1.57). B (#304, two …
- `feishu` dist/monitor.account-WFdlCDhR.js  96f7b0b8 → 763bb8eb

## v2026.9.1-db91.6-batch-20261010-codex-feishu-workboard

上线：2026-10-10 00:24 CST（v-self-restart `20261010-002027-30fc`，00:14 起等空闲，00:20:27 请求，203 s 就绪）  ·  tag `v2026.9.1-db91.6-batch-20261010-codex-feishu-workboard`

**摘要**：Tianyi 10/09 晚定的统一上线（「验证过有效果的上，没效果的别上」），由监控 session 统筹。三项都在共享 VLab 拿到效果证据才进包：

- **#302 建卡只读需要的卡片。** 10/09 下午起 Gateway 主线程每小时卡 20–30 次、最长 22 s，钉钉随之断线；根因之一是 `workboard.cards.create` 每次全量 `list()` 看板（挂父卡时再全量读一次）。candidate 用 4150 张卡的真实看板：带父卡建卡 1261 → 10 ms，共享 VLab 复验 median 8 ms，行为逐项一致。派卡 `dispatchWithOptions`（今天 442 次、P50 2.9 s）同类问题留待下一批。
- **#301 /vds 记忆整理循环与回合开始整读大会话。** V 重启后首个大会话回合日志 `codex-bounded-history.1`：10339 条事件只读最近 296 条（6.9 MB，516 ms）。
- **#298 飞书卡片提前建好。** 共享 VLab A/B：投递 P50 1.4 → 1.0 s，建卡 P50 1.0 → 0.6 s。**上 V 后出现回归**（footer 逐字打出，并且挡住首段正文），由下一版 `firsttext-card-note-20261010b`（#304）修复。
- 不在本包、同晚直接装到 V 的主机工具：#295 哨兵配置检查、#294 memory-indexer 持锁时长字段。未上：#303（无效果数据）、#280（需在含 #301 的 dev 上重建）。

V 重启后：Worker 5/5 预热 ready；启动前 Codex 孤儿登记清理删掉 2 条（#205），Cannot reap 0；release-drift 0 findings；midTurnPrecheck 两份配置无变化。Codex 插件的 3 个文件（run-attempt、attempt-context、session-history）由 npm 管理，不在捕获范围，hash 见 VLab 发版记录。

相对上一版 `release-batch-20261009`：6 个文件变化。

**经 VLab 发版 `codex-big-session-20261009`**（claude-sweet-tesla-flush-loop，dev `e7720cc2`）
> 验收：2026-10-09 23:01-23:06 CST 共享 VLab（Gateway 2810555，dev e7720cc2 / PR #301）：/vds 专用会话 vlab-dev-codex-big-session 三轮（记住 KESTREL-58、答出 KESTREL-58、exec 工具返回 vds-tool-ok）；默认 deepseek-flash（vlab-worker）exec 回合返回 default-ok；/vcodex gpt-6.1-sol 两轮（记住并答出 HERON-31）；部署后文件日志无 codex-bounded-history 警告、无 Cannot inspect、无回合失败。大会话截断读取与整理循环见 candidate lab/candidate/codex-big-history.mjs（172.6 MB 无压缩 /vds 会话：新线程投影逐…
- `core` agent-runner-memory-7VF-zwNt.js  27f38ffb → 7d5eaa38
- `core` agent-runner.runtime-CAdsMsQt.js  947ba056 → 75b5b4b1
- `core` session-manager-CNTG_BAJ.js  ce091fda → 84317e32

**经 VLab 发版 `batch-20261010-codex-feishu-workboard`**（claude-sweet-tesla-flush-loop，dev `0790a0e9`）
> 验收：2026-10-09 23:40-23:56 CST 共享 VLab（dev 0790a0e9，Gateway 2815667，channels.feishu.renderMode=auto 与 V 一致）整批 #301+#298+#302： #298：VLab 压测群 A/B 各 8 条（A=V 字节+auto 23:30，B=整批 23:45，均重启后约 5 分钟），8/8 与 8/8 回复，均 vlab-worker。投递（出字→卡片可见）P50 1.4→1.0 s，建卡 P50 1.0→0.6 s；B 组 8 张卡全部 card-start precreated:true createMs:0，sendMs 0.5-1.1 s，1 张 4.2 s 为飞书发送接口本身（A 组的建卡时间也包含发送）。首字 P50 34.5→14.9 s 主要来自冷启动排队 23.9→10.7 s，不归…
- `core` runtime-api-1CCazqtv.js  220fed4c → 5b836021
- `core` sqlite-store-CH-caj1l.js  603c906a → 4ca26600
- `feishu` dist/monitor.account-WFdlCDhR.js  ec089142 → 96f7b0b8

**这期间合入 dev 的 PR**（9 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #294 fix(memory-indexer): slow-write 的持锁时长不再计入等锁时间
- #295 feat(sentinel): 主配置/worker 配置坏了先告警，不等用户或重启发现
- #302 perf(workboard): 建卡只读需要的卡片，不再全量读看板
- #301 fix(codex): /vds 记忆整理循环与回合开始整读大会话
- #300 Test: reconcile merged voice and card inventory counts
- #299 Voice: recover actual avatar display and dialogue timelines
- #298 feishu: 飞书卡片提前建好，首字不再等建卡（首字）
- #297 Persist Xiaohe and Grok voice text for daily sync
- #296 Release contextual voice avatar reactions and natural farewell controls

## release-batch-20261009

上线：2026-10-09 01:19 CST（v-self-restart `20261009-011524-19f1`，01:15:24 空闲时请求，191 s 就绪）  ·  tag `release-batch-20261009`

**摘要**：Tianyi 10/09 00:37 定的一批：共享 VLab 验收通过就直接装 V 重启。

- **#292 压缩时的交接摘要不再被当成回复发出。** 10/08 23:30 群 oc_ff5076（/vds）在回合内压缩，用户收到一整段 `# Context Checkpoint Handoff …`，真正的回答丢了。Codex 本地压缩时，摘要以 `rawResponseItem/completed`（phase `final_answer`）在压缩 item 打开期间到达，被插件当成了回复；现在压缩期间的 raw item 不再进入回复。Codex 插件（npm 管理，不在捕获范围）`run-attempt-D1hJO4fX.js` b4553661 → 1264f88b。
- **同时撤回 F**：`codex-toolset-cover-20261008`（主人与成员交替不换线程）只装到了磁盘、从未重启生效；共享 VLab 对比首字无可测改善，暂缓。`thread-lifecycle-DAcEJ_Om.js` 7ee060b1 → c0a9ce77，即 V 一直在跑的版本。
- **#285 会话索引预检不再在写锁下全表扫描**（10/08 V 上最长持锁约 10 s，打断聊天）。
- **#278 / #279 Worker 预热**：会话键检查按库文件只做一次并放进预热；预热抢不到 state-lifecycle 锁时重试，不再整段推迟到首个用户回合。私有 VLab A/B：冷启动 command→model P95 约 7 → 4–5 s。这两个 PR 10/08 合入 dev 时以 VLab 发版 `firsttext-r5-prewarm-20261008` 准备过，但那一版没有到 V（V 上没有任何 r5 文件，上面「r5 同一次重启生效」的说法不准确），这次才上。

验收（共享 VLab，01:10–01:13）：约 31 万 token 的 /vds 会话在第二轮回合内压缩，回复是真正的答案（旧代码同形状返回 `**Handoff Summary**`）；续用 4 轮一个线程、首字 2.0–4.2 s；vds↔vcodex 4/4；Worker 预热 10/10 ready、无推迟；预检无退回或报错。V 重启后：Worker 预热 5/5 ready（会话键 350–485 ms）。监控 `batch-watch-20261009`（V 上 systemd，至 11:27）盯交接摘要外泄、预检慢持锁、预热未就绪、Codex 回合报错，出问题直发飞书。

另：#287（v-memory-indexer 分批短事务）10/08 已直接装到 V 的 `/opt/v-sentinel/`（独立服务，不在 Gateway 发版链里），之前的章节漏记。

相对上一版 `codex-toolset-cover-20261008`：4 个文件变化（Codex 插件的两个文件不在捕获范围内）。

**经 VLab 发版 `release-batch-20261009`**（codex-compaction-summary，dev `b38982e8`）
- `core` agent-command-DPfawBbr.js  150d9003 → e3cab0b4
- `core` session-accessor.sqlite-transcript-state-Cz9g7S9v.js  dd00be09 → 792b1c75
- `core` session-transcript-reconcile-j5qhAafV.js  e95bb26a → b63bdf05
- `worker` worker.mjs  024306ae → 8b466a60

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #292 fix(codex): 压缩时的交接摘要不再被当成回复发出（G），并同批上 #285

---

## codex-toolset-cover-20261008

上线：待重启生效（2026-10-08 22:41 CST 装到 V 磁盘）  ·  tag `codex-toolset-cover-20261008`

**摘要**：修同一个群里主人和普通成员交替发言时，每换一次人就新开 Codex 线程、重放整段历史的问题。主人回合比成员多 12 个顶层工具（`nodes`、`gateway`、`terminal`、`conversations_*`、`codex_plugins` 等，`openclaw_direct` 里还有 `computer`），有些工具描述也跟着变，Codex 线程的工具清单在创建时固定，于是工具指纹一变就换线程。现在指纹不同时先读线程实际记录的工具：本回合每个工具在线程里都有同名、参数相同的版本（描述可不同），就续用这个线程。权限不放宽，工具调用只按本回合授权执行，成员调用主人专属工具返回 `Unknown OpenClaw tool`。方向是单向的：主人第一次发言仍换一次线程，之后两人共用主人线程。

Codex 插件（npm 管理）`thread-lifecycle-DAcEJ_Om.js` c0a9ce77 → 7ee060b1，经 VLab 发版 `codex-toolset-cover-20261008`（dev `fc8c04cb`，PR #289），旧文件在 `/opt/v-release-backups/codex-toolset-cover-20261008-20261008T144149/`；改动不在捕获范围内，所以下面的文件比对是 0。共享 VLab 验收：一个 /vds 会话、成员先说再交替 6 轮，2 个线程（109/122 个工具），成员 3 轮都留在主人线程，缓存 99% 以上，首字 2.2–2.5 s；续用与 vds↔vcodex 切换回归通过。

相对上一版 `v2026.9.1-db91.6-big-session-reads-20261008`：0 个文件变化。

---

## v2026.9.1-db91.6-big-session-reads-20261008

上线：2026-10-08 22:14 CST（v-self-restart 20261008-221101-b85e 重启生效）  ·  tag `v2026.9.1-db91.6-big-session-reads-20261008`

**摘要**：大会话不再整段同步读取（PR #286）。vlab-worker 每轮结束只读会话尾部，不再把整段历史经 IPC 回传；vcodex/vds 回合开始只读最近压缩之后的上下文窗口，Gateway 主线程不再被 70–160 MB 的会话冻住 3–11 s（VLab：3.0–3.4 s → 114–167 ms，vds 回合由失败变为成功）。上线后 V 上 worker 读取 p50 286 ms → 13 ms。新的 operationLabel `session context window read`；`OPENCLAW_V_CONTEXT_WINDOW_READ=0` 可退回全量扫描。

相对上一版 `codex-memory-flush-transient-20261008`：2 个文件变化。

**经 VLab 发版 `big-session-reads-v1`**（claude-big-session-reads，dev `6b3cff70`）
> 验收：2026-10-08 22:00 CST big-session-reads-v1 (PR #286, dev 6b3cff70): shared VLab regression - deepseek-flash via vlab-worker 2 turns with exec (session vlab-dev-bsr-accept-flash-1791467922143) ok; /vds switch + 2 Codex turns with exec and recall (vlab-dev-bsr-accept-vds-1791467956) ok, second turn recalled the first turn tool output; no errors in journal. Effect evidence from candidate (same runtime…
- `core` session-manager-CNTG_BAJ.js  8db52c1a → ce091fda
- `worker` harness-result.mjs  c1be75be → 76840da2

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #289 fix(codex): 主人与成员交替发言不再换线程

## codex-memory-flush-transient-20261008

上线：2026-10-08 21:09 CST（16:58 装到 V 磁盘）  ·  tag `codex-memory-flush-transient-20261008`

**摘要**：Tianyi 允许 21:00 后重启；V 由 codexft-idle-restart-20261008.timer 在 21:05:29 空闲时请求重启（v-self-restart `20261008-210529-4007`），21:09:03 就绪，同一次重启生效的还有 #205（Codex 孤儿登记启动前清理）和首字线 r5（各自记账）。

修的是 #275 上线后大群仍然每条消息新开 Codex 线程：大会话回复后空闲时跑的推迟记忆整理（#243）只有 read/write 两个工具，插件为它开新线程并把会话的 Codex 绑定改写成它，下一条用户消息工具集不符只能再开新线程、重放 40 多万 token。现在 `trigger === "memory"` 的回合走临时线程、不写回绑定（与 report_only 同一条路径）。Codex 插件（npm 管理）`thread-lifecycle-DAcEJ_Om.js` e7c2208f → c0a9ce77，经 VLab 发版 `codex-memory-flush-transient-20261008`（dev `a6b146fa`），旧文件在 `/opt/v-release-backups/codex-memory-flush-transient-20261008/`；改动不在捕获范围内，所以下面的文件比对是 0。

V 线上（21:09–21:37）：重启前 17:40–21:05 记忆整理 7 次中 6 次夺走绑定；重启后整理 3 次、0 次夺走绑定。oc_b4346bd5 一个线程连续 7 轮（重启后首轮补全量 46 万并压缩一次，之后每轮 12–16 万、缓存 97–98%）；你的私聊线程 d694 跨重启续用。

**已知**：同一大群里主人与普通成员交替发言时工具集不同（106 vs 94），每次切换仍会新开线程（oc_b4346bd5 21:28）；DeepSeek 窗口仍是 258,400；压缩时交接摘要会存进会话记录（飞书未见外发）。

相对上一版 `codex-vds-oversized-20261008`：0 个文件变化。

**这期间合入 dev 的 PR**（10 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #286 fix: 大会话不再整段同步读取（worker 尾部读取 + 上下文窗口读取）
- #285 perf(sessions): transcript index preflight without a full scan under the writer
- #284 fix(ops): Codex 孤儿登记清理的 drop-in 要排在 db91 的清空之后（#205 补丁）
- #282 fix(sentinel): 压缩后重试不再报「回复断掉」，补上长回合漏报
- #205 Clear dead Codex app-server registrations before the Gateway starts
- #283 撤回首字小修复 #260 #261 #268（未上 V）
- #281 firsttext: revert #260, #261, #268 from dev
- #277 fix(codex): 记忆整理回合用临时线程，不再改写会话的 Codex 绑定
- #278 VLab A/B (private candidate, 5 Workers, 8 concurrent cold turns, alternating ON/OFF ×2+2): command->model P95 7.0–7.5 -> 4.2–4.9 s, max 8.7–9.6 -> 4.8–5.8 s, in-turn scan 3.6–4.1 s CPU -> ≤6 ms; P50 unchanged; replies unaffected.
- #272 release: v2026.9.1-db91.6-voice-reliability-20261008

## codex-vds-oversized-20261008

上线：2026-10-08 13:46 CST  ·  tag `codex-vds-oversized-20261008`

**摘要**：Tianyi 于 2026-10-08 批准（「只上第二处」「现在上，空闲时重启」）。大会话里 /vds 不再每轮换 Codex 线程、重放整段历史并压缩：群 oc_64bcd621…（约 43–44 万 token）此前每轮都 `native transcript exceeded active token limit; starting a fresh thread`，首字 19–27 s，带工具的回合还要 Codex 压缩一次。原因是 Codex 不认识 deepseek-flash，按 272,000 兜底窗口（生效 258,400），新线程灌入的历史本身就超限，下一轮又被换掉。现在 DeepSeek 线程超限时保留线程、交给 Codex 自己压缩后续用（日志 `keeping oversized DeepSeek thread for native compaction`），字节上限保险和 GPT 不变。

改动不在 V 捕获范围内，所以下面的文件比对是 0：Codex 插件（npm 管理）`run-attempt-D1hJO4fX.js` 564374a6 → b4553661，经 VLab 发版 `codex-vds-oversized-20261008`（codex-vds-oversized，dev `4dd61571`），旧文件在 `/opt/v-release-backups/codex-vds-oversized-20261008/`。共享 VLab 验收：约 33 万 token 会话 3 轮同一线程、只压缩一次、第三轮缓存 99.8%；常规回归通过。

重启：2026-10-08 13:43:06 空闲时请求（v-self-restart `20261008-134306-b8b7`），13:46:23 就绪（166 s），清掉 2 条 Codex 孤儿登记。

**已知、未修**：DeepSeek 线程压缩时 Codex 把交接摘要写成一条 final_answer；若模型紧接着直接回答（中间没有工具调用），OpenClaw 可能把摘要当回复发出（VLab 复现，V 上至今未见）。另：DeepSeek 窗口仍是 258,400，提到 100 万需改全局 Codex 模型目录，暂不做（见 `lab/release-files/codex-firsttext/README.md`）。

相对上一版 `v2026.9.1-db91.6-voice-reliability-20261008`：0 个文件变化。

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #275 fix(codex): 大会话 /vds 不再每轮换线程、每轮压缩
- #261 首字：isInstalledPluginEnabled 复用已规范化的插件配置
- #260 首字：内置 chat channel id 查找结果按进程记住
- #268 feishu: 发送人名/群名缓存过期后不再阻塞消息分发（首字）

## v2026.9.1-db91.6-voice-reliability-20261008

上线：2026-10-08 01:33–01:39 CST  ·  tag `v2026.9.1-db91.6-voice-reliability-20261008`

**摘要**：PR #251 修复 Voice 的播放队列、同页麦克风复用、简单请求直接调工具与复杂任务后端委派；完整方案以 Markdown 展示，口播给出真实摘要，GPT Live 后台状态可见并在最终回复后恢复对话。共享 VLab 实际验证三模型工具/回答、复杂任务与 GPT Live 方案和后续对话；原媒体、物理 Safari 与语义保真严格 FAIL 继续保留。2026-10-08 经 Tianyi「可以安排上线」授权，推广同一份 11 个运行时文件（artifact SHA `f1a7f7eef03346182c267bbe4725d1047ae29b7084f5a1c2272b09b5923f30ab`），保留备份，受控重启 Gateway，并将原 `/voice/` H5 更新为 38 个 dd5e4cdb 文件。H5 文件集合 SHA `1f0d855faf2cf3f7ec96e8dde0a56dacfc83ae53bee25a490682786a4a237f98`。 原线上 `/voice/` 三模型实际回答及原 WebRTC/AudioWorklet 输出 PCM 已验证；临时验收页面清理、共享 lease 归还，部署版本保留。生产原姓名保真、观察器期限及媒体采样 FAIL 保留，详见 `docs/voice-release-20261008.md`。

相对上一版 `codex-firsttext-20261008`：11 个文件变化。

**经 VLab 发版 `voice-reliability-20261008`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `dd5e4cdb`）
> 验收：PR251 dd5e4cdb release functional evidence: shared direct actual native Memory single USER + hybrid delegated multi-tool/progress/auto final both models; direct-voice r2 original FAIL retained, independent source=injected-speech real Xiaohe 54 provider PCM chunks FIFO drained. Shared GPT Live 56c5e847 real Memory then Web results native speech+pending; eda62700 scoped original H5 long complete USE…
- `core` agent-tools-djVuP1H1.js  50da9780 → f414fa7f
- `core` embedded-agent.runtime-CL7poBKY.js  31e6c957 → 8ba1f8fb
- `core` realtime-quicksilver-delegation-controller-B0yPpiHp.js  a5a06fdb → 7ddf7fae
- `core` realtime-quicksilver-session-B3HKftDE.js  801c4fe7 → f0b01553
- `core` talk-DkFuKRod.js  91cf0741 → 2d740a7c
- `core` gpt-live-call-lifecycle.mjs  47afe3df → ba6f0b7e
- `core` voice-process-owner.mjs  — → c0045e63
- `worker` index.mjs  26c617fd → 4f6894da
- `worker` worker-pool.mjs  1f137ca2 → 197ec4a8
- `worker` worker.mjs  18fc5d4f → 024306ae
- `worker` voice-process-owner.mjs  — → c0045e63


## codex-firsttext-20261008

上线：2026-10-08 00:17 CST  ·  tag `codex-firsttext-20261008`

**摘要**：Tianyi 于 2026-10-07 批准（「开 PR 合进 dev 然后上 V」，并要求带上 #262）。/vds 不再每轮新开 Codex 线程，同模型连续对话续用线程、缓存可命中（V 实测第二轮缓存 98%）；Codex 的答案不再等用户消息写库才往外送（修 /vcodex 被扣 1–8 s、/vds 私聊 pre-bind 溢出整轮重试）；同一会话 vds↔vcodex 两个方向都能切，并且看得到对方那几轮（原来 vcodex→vds 报 auth profile 不可用）。同一次重启生效 #262：Gateway 和 Worker 以 `--experimental-async-context-frame` 启动（`--verify` 6/6 进程）。

两项改动都不在 V 捕获范围内，所以下面的文件比对是 0：
- Codex 插件（npm 管理，`npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/…/dist/`）：`run-attempt-D1hJO4fX.js` 694e3817 → 564374a6，`thread-lifecycle-DAcEJ_Om.js` 94d5420f → e7c2208f。经 VLab 发版 `codex-firsttext-20261007`（codex-firsttext-prebind，dev `9d4ccd63`），旧文件在 `/opt/v-release-backups/codex-firsttext-20261008/`。升级或重装该插件会丢掉这两个补丁和 /vds 补丁。
- systemd drop-in `/etc/systemd/system/openclaw-gateway.service.d/zzzzzzzzz-node-async-context-frame.conf`（`scripts/node-async-context-frame.mjs --target v --apply`）。

重启：2026-10-08 00:13:28 请求（v-self-restart `20261008-001328-7749`），00:17:56 就绪（237 s），清掉 4 条 Codex 孤儿登记。V 上专用会话验收：vds 两轮同一线程、vcodex 答出两个暗号、再切 vds 正常并复述 vcodex 的回答。

相对上一版 `v2026.9.1-db91.6-firsttext-r4-20261007`：0 个文件变化。

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #269 fix(codex): /vds 首字与线程续用、vds↔vcodex 切换
- #265 Release capture: V after firsttext-r4-20261007 (#243 #264)

## v2026.9.1-db91.6-firsttext-r4-20261007

上线：2026-10-07 16:46 CST  ·  tag `v2026.9.1-db91.6-firsttext-r4-20261007`

**摘要**：首字优化第四批，Tianyi 于 2026-10-07 08:32 UTC 批准（「r4上线吧」，#247 已按他的要求撤出）。大会话空闲后的第一条消息不再被回复前的记忆整理挡住：整理推迟到回复之后、会话空闲时再跑，新消息来了就让出，之后补跑并照常写记忆；快到压缩阈值时仍然先整理（#243）。codex 会话同样推迟，包括 token 数不新鲜的会话（#264）。上线前 24 小时 V 上有 10 条真实消息因此白等 37–90 s（7 条 codex、3 条 vlab-worker）。16:35 CST 装到 V 磁盘，16:41 v-self-restart（20261007-164108-05f1），16:44:45 Gateway ready。#262 的 async-context-frame 启动参数这次没有生效：V 上排在它后面的 db91 drop-in（state-db-fastpath-v6）重新声明了 ExecStart，--verify 查出后已把这个 drop-in 撤掉，修复后另行上线。`agent-runner.runtime` 与 `builtin-openclaw` 的字节与验收 #243 用的 VLab 发版 `mflush-vds-20261007` 相同，所以来源追溯到那一版。

相对上一版 `v2026.9.1-db91.6-firsttext-r3-20261007`：3 个文件变化。

**经 VLab 发版 `firsttext-r4c-20261007`**（firsttext-0jwr2n，dev `22c4f72f`）
> 验收：2026-10-07 15:55 CST r4c = #243 + #264 (3 core files, dev 22c4f72; #247 dropped by Tianyi) + #262 acf drop-in (--target vlab, --verify 6/6) on shared VLab: dedicated session vlab-dev-r4c-accept-1791358677236 exec + memory_search + visible reply (deepseek-flash); #243 deferral/interrupt/memory-write verified 13:10-13:28 on the same runtime/builtin bytes (memory file differs only by #264's stale-tok…
- `core` agent-runner-memory-7VF-zwNt.js  8bca065f → 27f38ffb

**经 VLab 发版 `mflush-vds-20261007`**（firsttext-0jwr2n，dev `eea51de0`）
- `core` agent-runner.runtime-CAdsMsQt.js  9b85f780 → 947ba056
- `core` builtin-openclaw-zQV8Wwjr.js  84456470 → 972d25fe

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #264 #243 follow-up: defer a Codex session's flush even when its token count is stale
- #243 perf(reply): run a housekeeping memory flush after the reply, not before it
- #262 scripts: start the Gateway and its Workers with --experimental-async-context-frame
- #263 Release capture: V after firsttext-r3-20261007 (#252 #254)

## v2026.9.1-db91.6-firsttext-r3-20261007

上线：2026-10-07 09:33 CST  ·  tag `v2026.9.1-db91.6-firsttext-r3-20261007`

**摘要**：首字优化第三批，Tianyi 于 2026-10-07 01:10 UTC 批准（「r3上V」）。Worker 启动时 skills watcher 不再误判变更而让每个 Worker 的 skills 快照失效重建（#252）；Worker 预热时提前激活 secrets 运行时快照，冷首轮的 config-resolved 段在 VLab 上从约 1.1 s 降到 0（#254）。2026-10-07 09:27 CST 装到 V 磁盘，09:28:35 v-self-restart（20261007-092835-4165）后生效，09:32:32 Gateway ready。`refresh-BzYxPady.js` 的字节与 #252 的 VLab 对照发版 `skillswatch-on-20261007` 相同，所以来源追溯到那一版。

相对上一版 `v2026.9.1-db91.6-firsttext-r2-20261007`：2 个文件变化。

**经 VLab 发版 `firsttext-r3-20261007`**（firsttext-0jwr2n，dev `e97e98bb`）
> 验收：2026-10-07 09:25 CST r3 (#252 #254) on VLab: dedicated session agent:makaron:explicit:vlab-dev-r3-accept-1791336390511 run status ok in 24 s, model deepseek-flash, tools exec + memory_search, visible final reply; Feishu bench r3-accept 8/8 answered (first answer p50 9.0 s, max 10.6 s cold); parity AHEAD by pending plan
- `core` agent-command-DPfawBbr.js  82e7ca49 → 150d9003

**经 VLab 发版 `skillswatch-on-20261007`**（firsttext-0jwr2n，dev `7569497f`）
- `core` refresh-BzYxPady.js  e886dd60 → 3e34ae21

**这期间合入 dev 的 PR**（8 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #258 candidate: vcodex-preturn-profile shows Gateway-side pre-turn stages
- #257 candidate: let vcodex-preturn-profile drive /vds
- #247 飞书：codex 回合开始就建卡片，不再等第一个答案字
- #254 首字：Worker 预热时激活 secrets 运行时快照
- #256 parity: compare Feishu renderMode in the config advisory
- #252 firsttext: skills watcher stops invalidating each Worker's skills snapshot at startup
- #255 Release capture: V after firsttext-r2-20261007 (#221 #238 #240)
- #253 parity: compare memory-core dreaming in the config advisory

## v2026.9.1-db91.6-firsttext-r2-20261007

上线：2026-10-07 01:48 CST  ·  tag `v2026.9.1-db91.6-firsttext-r2-20261007`

**摘要**：首字优化第二批。Gateway 每分钟两次后台扫描（workboard 卡片、Worker placement）不再整表读取，共享 VLab 上每分钟主线程卡顿从 1.6–2.5 s 降到约 0.2 s；带图消息的识图能力判断不再现场构建完整模型目录（#221）。文件已于 2026-10-07 01:45 CST 装到 V 磁盘，在下一次 Gateway 重启时生效（本节写入时 V 尚未重启）。附带：本版之前 V 已上 voice-native-tools-pr217（tools-invoke-shared，由其负责人上线）。

相对上一版 `v2026.9.1-db91.6-firsttext-r1-20261006`：5 个文件变化。

**经 VLab 发版 `firsttext-r2-20261007`**（firsttext-0jwr2n，dev `9cc6785a`）
> 验收：R2 (#221 #238 #240) on shared VLab 2026-10-07: health ok; real model turn exec+memory_search+write ok, 0 tool errors; idle profile minute windows 169-208 ms (batch2 base 1577-2466); image turns 3/3 toHarness 0.3-0.4 s; bench cold8 P50 12.4 s, warm16 P50 6.1 / P95 9.7 s; no errors from R2
- `core` extensions/workboard/index.js  ba56e0ab → 5ac1a060
- `core` placement-store-CkyLHi6x.js  f7c7b41c → 5bcb7a2f
- `core` runner-BIhCXp3h.js  0648f47c → f99d7111
- `core` server-worker-placement-startup-BvPREvpr.js  8366d71a → 8e73e9eb

**经 VLab 发版 `voice-native-tools-pr217-firsttext-r1-20261006`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `1ee42ed0`）
> 验收：Same frozen PR217 artifact/config; original shared native provider and speaker PCM core review reused (pr217-shared-core-review.json). User explicitly retained production trial after exec admission failure; production calendar and strict paused gates remain FAIL/unaccepted.
- `core` tools-invoke-shared-CjpflNGO.js  68ef48e5 → ac465c5b

**这期间合入 dev 的 PR**（8 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #250 parity: mark VLab channel plugins as expected config differences
- #249 parity: advisory comparison of MCP server and plugin enabled switches
- #240 perf(placement): the minute sweep stops reading every placement row
- #221 带图消息：识图能力判断不再现场构建完整模型目录
- #238 perf(workboard): stop the per-minute sweep from reading every card (retry of #225)
- #237 feat(parity): V Browser 纳入 VLab↔V 比对（plugin / Broker / Browser Gateway）
- #235 Capture of the release Tianyi Cai approved on 2026-10-06 ("可以先上线219 和220", "上线吧").
- #232 feat(v-self-restart): 让 V 能安全地重启自己

## v2026.9.1-db91.6-firsttext-r1-20261006

上线：2026-10-06 18:14 CST 安装到 V（promote-to-v，未重启；下次 Gateway 启动时生效，重启时间由 Tianyi 决定）  ·  tag `v2026.9.1-db91.6-firsttext-r1-20261006`

**摘要**：Gateway 重启后的第一条消息、以及新 Worker 接的第一单，以前要先做一遍一次性的准备（建技能快照、首次加载模块），用户多等几秒。现在 Worker 在就绪前（#219）、Gateway 在启动后空闲时（#220）提前做完，不写库、失败不影响就绪。共享 VLab 压测：重启后第一条首字 7.8–9.3 秒 → 5.4–6.1 秒，冷 Worker 第一轮 P50 12.7 → 10.6–10.7 秒；稳态各类无退化。

相对上一版 `v2026.9.1-db91.6-workboard-incremental-sweep-20261006`：5 个文件变化。

**经 VLab 发版 `firsttext-r1-20261006`**（firsttext-0jwr2n，dev `1ee42ed0`；同样字节此前也在测试发版 `firsttext-r2-20261006` 里出现过，脚本按首次出现归属，已手工更正）
- `core` agent-command-DPfawBbr.js  e8a0c7e4 → 82e7ca49
- `core` get-reply-CqW1y05D.js  fcfca37f → 9bac6b7c
- `core` get-reply-from-config.runtime-CWdWv_c6.js  71de3e3e → 727ad514
- `core` server-startup-post-attach-BPE6Pv6n.js  fbf799dd → fdd10613
- `worker` worker.mjs  898fd1fc → 18fc5d4f

**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #220 Approved by Tianyi Cai in the project chat (2026-10-06 07:49Z): 可以先上线219 和220
- #219 Approved by Tianyi Cai in the project chat (2026-10-06 07:49Z): 可以先上线219 和220
- #218 fix(desktop-handoff): 接管前自动松开 V 残留按下的按键
- #215 release: V v2026.9.1-db91.6-workboard-incremental-sweep-20261006 捕获与变更记录
- #214 feat(v-experience): V 自己的钉钉提问卡模板

## v2026.9.1-db91.6-workboard-incremental-sweep-20261006

上线：2026-10-06 00:05 CST 安装到 V（promote-to-v，未重启；下次 Gateway 启动时生效，重启时间由 Tianyi 决定）  ·  tag `v2026.9.1-db91.6-workboard-incremental-sweep-20261006`

**摘要**：workboard 的 lifecycle 对账以前每 64 秒把全部会话列一遍，每次卡 Gateway 主线程约 3 秒，赶上的消息要多等最多约 2.5 秒才开始跑。现在全量之间只列最近更新的会话，首次、每 10 分钟、有 prepared launch 时仍做全量。共享 VLab 实测每分钟对账约 0.6 秒，c10 首字 P95 6.6 秒（之前 10–14 秒）。

相对上一版 `v-experience-channels-20261005`：1 个文件变化。

**经 VLab 发版 `workboard-incremental-sweep-20261005`**（claude-workboard-incremental-sweep，dev `bdfcdde2`）
> 验收：PR #212. Shared Gateway profiled 23:42-23:54 (12 min): session-sharing resolution ran once (23:51:57, 663 ms, the 10-minute full sweep) vs every minute before; per-minute sweep bursts ~0.06-0.1 s + 0.45-0.6 s (was ~2 s on VLab / ~3 s on V); 0 workboard lifecycle sync failures in journal. Candidate receipts candidate-52bbf324 (on) / candidate-e070d2dd (off): late card linked to a session changed af…
- `core` extensions/workboard/index.js  66e7b126 → ba56e0ab

**这期间合入 dev 的 PR**（7 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #213 release: V v-experience-channels-20261005 捕获与变更记录
- #210 release: V v2026.9.1-db91.6-firsttext-runid-20261005 捕获与变更记录
- #206 release: V v2026.9.1-db91.6-firsttext-e2e-20261005 捕获与变更记录
- #200 release: V v2026.9.1-db91.6-worker-prewarm-20261005 捕获与变更记录
- #199 release: V v2026.9.1-db91.6-voice-confirmation-switch-20261005 捕获与变更记录
- #212 perf(workboard): 对账只列最近更新的会话，不再每分钟卡 Gateway 约 3 秒
- #195 release: V v2026.9.1-db91.6-placement-evidence-20261005 捕获与变更记录

## v-experience-channels-20261005

上线：2026-10-05 23:19 CST  ·  tag `v-experience-channels-20261005`

**摘要**：飞书式体验带到钉钉、企业微信、Telegram（过程卡、Ask User、插话、切换 Harness、「电脑」接管卡带截图和 接管/完成/跳过、凭据一次性链接卡），钉钉/企微的非主人只开放 `/model`（core command-auth V3）；同一次重启带上 X search 在 grok-4.6 上用 effort low（#186）和 GPT Live 本人电话接续指定飞书会话（#194）。

- 运行时：18 个文件（下表）；配置 `activate.mjs production`：`commands.allowFrom` 加 telegram / dingtalk-connector / wecom = `*`，Gateway 23:16:29 受控重启一次。
- 旁路服务（同一 dev 提交 717e1449）：`v-desktop-handoff` 更新（渠道卡片、按渠道告诉 agent 按钮名 #211）；新装 `v-secret-entry`（127.0.0.1:23960/23961），cloudflared `v-dashboard.yml` 加 `openclaw.tianyi.live/secret-entry`。
- 电话入口 `https://openclaw.tianyi.live/voice/`（`openclaw-rtc-h5`）切到 `gpt-live-717e1449…`，用 `lab/gpt-live-voice-entry-release.mjs`；shared proof 只带 core/worker 文件（脚本还不认渠道插件路径，插件已由 promote-to-v 核对并 ALIGNED）。
- 验收：VLab 真机见下方引用；V 上 23:23–23:26 x_search 真实回合 deepseek-flash 23 s / grok-4.7 33 s / vcc 44 s，tookMs 11.9–12.7 s、failures 0（改前 28–51 s、12 次中 8 次超时）；Telegram（@ClawdTY_bot）接管卡是公网「接管」按钮 + 完成 / 跳过。
- 重启后清了 4 行旧 Gateway（pid 1995562）的 Codex app-server 登记（进程均已退出），之后无 `Cannot reap`。
- 待办：钉钉提问卡模板导入自有应用（未导入时 V 上退回普通消息）；接管组件表 `handoff` 可改 `blocking: true`；非主人 `/status` 回的是上游通用「No reply was generated」。

相对上一版 `v2026.9.1-db91.6-firsttext-runid-20261005`：18 个文件变化。

**经 VLab 发版 `v-experience-channels-20261005-d`**（claude-v-experience-d0ff74，dev `717e1449`）
> 验收：Shared VLab 2026-10-05 21:15-22:52 CST, release v-experience-channels-20261005-d (dev 717e1449; same channel bytes as -c on which real-client tests ran). Real clients on Tianyi's Mac: WeCom Vlab bot - 电脑 card (screenshot + 接管/完成/跳过), 完成 tap answered as new message (846605 fix), full takeover h_8cee41d112ab 22:03 control_taken_by -> handed_back_from_page -> wake_claimed, V reported the page; ask_us…
- `core` bot-message-DC6p8sB3.js  8af1697a → f37781c4
- `core` bot-native-command-builtins-mQhamMB9.js  20c55fca → 8b7908bd
- `core` bot-native-command-dispatch-7hG7WSS2.js  c42a0baf → 58c78cb2
- `core` builtin-openclaw-zQV8Wwjr.js  029eae85 → 84456470
- `core` command-auth-DmNN2m2f.js  d24a6081 → 8b4858e3
- `core` helpers-DEd6NfQU.js  18a6c7fc → 8ee65399
- `core` talk-DkFuKRod.js  560d5cf2 → 91cf0741
- `core` telegram-ingress-drain-factory-DJM2Jqrc.js  aff8b436 → acdf98ee
- `core` x-search-shared-CJa_QAnc.js  72e642f3 → bdb1ab1e
- `core` gpt-live-call-lifecycle.mjs  73198276 → 47afe3df
- `core` v-experience.js  — → 5d939fa7
- `dingtalk` dist/connection-DCvu-l09.mjs  860176dd → 397c42c3
- `dingtalk` dist/message-handler-BUoLSylZ.mjs  5db2b71d → d914cbce
- `dingtalk` dist/runtime-C81EKBS1.mjs  d2515aab → af93e121
- `dingtalk` dist/v-experience.mjs  — → 5d939fa7
- `wecom` dist/src/channel.js  079f5c6c → 30eb4a17
- `wecom` dist/src/monitor.js  99efa7d6 → d4fe3561
- `wecom` dist/src/v-experience.mjs  — → 5d939fa7

## v2026.9.1-db91.6-firsttext-runid-20261005

上线：2026-10-05 16:55 CST 安装，**还没有重启 V**（飞书插件在 Gateway 启动时加载）  ·  tag `v2026.9.1-db91.6-firsttext-runid-20261005`

**摘要**：`[firsttext-e2e.1]` 首字记录多两项：`runId` 和 `runStartAtMs`（飞书回复对象接上 `onAgentRunStart`）。有了 runId，每条消息能和 worker 的 `[firsttext-worker-phases]` 对上；「V 收到 → 运行开始」就是消息在 Gateway 里的排队时间，统计脚本多了 queue 这一段（#209）。共享 VLab c5：5/5 条都有记录，其中 2/5 带 runId，并能和对应运行的 worker 阶段对上；部署重启后的第一轮，收到到运行开始 P50 13.8 s。

相对上一版 `v2026.9.1-db91.6-firsttext-e2e-20261005`：1 个文件变化。

**经 VLab 发版 `firsttext-runid-20261005`**（claude-firsttext-e2e）
- `feishu` monitor.account-WFdlCDhR.js  943b0116 → ec089142

**这期间合入 dev 的 PR**：
- #209 feat(feishu): 首字记录带上运行 ID 和运行开始时间

## v2026.9.1-db91.6-firsttext-e2e-20261005

上线：2026-10-05 14:57 CST 安装，**还没有重启 V**（飞书插件在 Gateway 启动时加载，下次重启才生效）  ·  tag `v2026.9.1-db91.6-firsttext-e2e-20261005`

**摘要**：以前量的首字都不是用户看到字的时刻：模型吐出第一个字、回复写进库、卡片创建时间都会偏早约 2 s。V 是在模型出第一个字之后才建卡片的，要调两次飞书接口，然后才推文字。现在飞书插件对每条回复的消息记一行 `[firsttext-e2e.1]`，内容包括：飞书发送时间、V 收到、开始分发、打字提示、第一段思考或第一个正文字到达插件、卡片开始建和建好、第一次推出内容、第一次推出正文、不走卡片的回复送达，以及 harness 和模型。不记消息内容，日志调用不会影响回复（#202）。`scripts/firsttext-e2e-report.mjs` 在 V 上读这些记录，给出首字 P50/P95/P99/Max 和分段（入站、agent、投递、建卡片）。共享 VLab 真实飞书 12/12 条都记到；热的一轮首字 P50 8.2 s、P95 9.3 s，其中入站 0.6 s、agent 6.9 s、投递 0.5 s。

这也是钉钉、企微插件第一次被捕获（`.dingtalk`、`.wecom`；捕获脚本在 #204 加了 sudo）。

相对上一版 `v2026.9.1-db91.6-worker-prewarm-20261005`：1 个文件变化。

**经 VLab 发版 `firsttext-e2e-20261005`**（claude-firsttext-e2e，dev `63d6bc1f`）
- `feishu` monitor.account-WFdlCDhR.js  b9ba9fc8 → 943b0116

**这期间合入 dev 的 PR**：
- #202 feat(feishu): 每条消息记录用户口径的首字时间

## v2026.9.1-db91.6-worker-prewarm-20261005

上线：2026-10-05 13:12 CST 安装，13:15 重启 Gateway，75 s 后 5 个 worker 全部预热完成  ·  tag `v2026.9.1-db91.6-worker-prewarm-20261005`

**摘要**：V 一直常驻 5 个 worker，但「常驻」只是进程起好了。每个 worker 接的第一单还要付一整套一次性准备，V 上实测进 worker 到出第一个字要 13 s，热的只要 2–3 s。重启、按内存回收换新、扩容之后 worker 都会变冷。V 用过的每一版 worker 都没有回合级预热，9/12 的 VLab 候选也从没上线。

现在 worker 报 ready 之前会先做三件事：拿一次 prepared-model 租约；加载 agent 命令模块的 14 个懒加载模块；打开本进程的会话库，再只读解析一次会话。最后这一步之前，进程里没有打开的库连接，每次只读查找都会新开连接，把全部会话的规范 key 重新扫一遍。预热不写库、不调模型、不调工具，失败时照常 ready。用 `OPENCLAW_WORKER_EAGER_PREPARE=0` 可以关掉（#198）。

- VLab candidate：冷 worker 进 worker 到调模型 22.6–24.2 s → 5.8–6.2 s。
- 共享 VLab 真实飞书：重启后首轮 31.5–37.5 s → 15.6–21.4 s。
- V 重启后（13:17 c15，15/15）：首轮回复中位 23.5 s，worker 第一单的准备运行时从 4 s 降到 0.13 s，但从进命令到调模型仍要 7–12 s；第二轮中位 4.2 s。剩下的冷开销（技能快照、构建工具集、首次 import，以及 Gateway 重启后的开销）留给后续。

相对上一版 `v2026.9.1-db91.6-voice-confirmation-switch-20261005`：3 个文件变化。

**经 VLab 发版 `worker-prewarm-20261005`**（claude-worker-prewarm-v，dev `a1432ea8`）
- `core` agent-command-DPfawBbr.js  f9142430 → e8a0c7e4
- `core` agent-command-DeP5kHlK.js  893415c5 → e7b522ff
- `worker` worker.mjs  4bf1472d → 898fd1fc

**这期间合入 dev 的 PR**：
- #198 perf(worker): worker 接第一单之前先做完准备（预热）

## v2026.9.1-db91.6-voice-confirmation-switch-20261005

上线：2026-10-05 12:51 CST 安装，12:52:51 受控重启 Gateway（worker 全空闲、无通话，原生 suspend/drain 后重启），12:54:27 就绪（95 s）·  tag `v2026.9.1-db91.6-voice-confirmation-switch-20261005`

**摘要**：GPT Live 电话里 V 能正常用自己的工具了，语音查飞书日历不再报 `VOICE_CONFIRMATION_REQUIRED`（PR #196）。这道门是 OpenClaw 原生的语音口头确认：`exec` 只把 cat/grep/ls 等当只读，`lark-cli` 一律要确认。过去 V 上不拦，只是因为回合跑在 worker 里、worker 看不到语音绑定；GPT Live 把语音 exec 交回 Gateway 后它才生效（生产记录：音响 V 17/17 次执行，GPT Live 11/11 次被拦）。现在默认放行，语音和文字的 V 权限一致，本人入口和普通入口都放开（Tianyi 定）；`OPENCLAW_VOICE_SPOKEN_CONFIRMATION=1` 可恢复原生门。

**V 上验收**：2026-10-05 12:55–12:57 CST，公网 https://openclaw.tianyi.live/voice/ 真实 GPT Live 通话（V 本机无头 Chrome，合成用户语音「帮我查一下今天飞书日历上有哪些安排」，访问 cookie 在服务器端签发）。会话 `gpt-live-h5-experiment-5aefdaf6`：后台 7 次 exec 全部执行、0 次被拦，`lark-cli calendar +agenda --as user` 返回三场日程；提问后 44 s 语音读出「九点半到十点半长老会、三点到六点客户沟通 · Tianyi × 袁振、六点到七点半福餐厅吃饭」，与工具结果逐条一致。

相对上一版 `v2026.9.1-db91.6-placement-evidence-20261005`：1 个文件变化。

**经 VLab 发版 `voice-confirmation-switch-v1`**（claude-voice-confirmation-switch，dev `71d3ecf2`）
> 验收：Shared VLab 2026-10-05 12:45-12:49 CST: real GPT Live call (gpt-live-1-codex, WebRTC) through the dev H5 (transient loopback unit, stopped) on the shared Gateway; synthetic USER audio "帮我查一下今天飞书日历上有哪些安排". Voice session 55062026, session gpt-live-h5-experiment-02fa6d22: backend ran 25 exec calls starting with lark-cli calendar +agenda, all executed, 0 VOICE_CONFIRMATION_REQUIRED (V before fix: 11/1…
- `core` agent-tools.before-tool-call-g2OT63u5.js  f410f20c → 618ab46a

## v2026.9.1-db91.6-placement-evidence-20261005

上线：2026-10-05 10:38 CST 安装，10:39 重启 Gateway，10:41 就绪（PID 1518653）  ·  tag `v2026.9.1-db91.6-placement-evidence-20261005`

**摘要**：Gateway 每分钟会把所有 worker placement 对应的会话读出来、逐条解析一遍，用来判断有没有孤儿记录。placement 只增不减：9/18 有 295 条，10/05 有 2394 条，大头来自夜班。这一步就变成每分钟在主线程上卡 2–3 秒，落在卡顿里的消息都要等它结束。现在只用索引判断「会话还在不在」，只有 key 已经换了新会话 id 时才解析那一条（#193）。

- VLab candidate（3172 条）：每次检查 2353→198 ms，最长阻塞 8.5 s→约 0.5 s；判断结果与原逻辑 3172/3172 一致。
- 共享 VLab 真实飞书：6 个压测群 /deepseek，每条到会话库核对回复，旧代码 24/24、新代码 24/24 成功，中位数 3.1–3.5 s。5 分钟剖析里超过 2 s 的主线程占用 10→3 次。

相对上一版 `v2026.9.1-db91.6-gpt-live-voice-20261005`：2 个文件变化。

**经 VLab 发版 `placement-evidence-20261005-b`**（claude-placement-evidence，dev `790ae74c`）
- `core` server-worker-placement-startup-BvPREvpr.js  96b5b482 → 8366d71a
- `core` session-accessor-K0XuW6ln.js  21f2a569 → 5c2eb542

**这期间合入 dev 的 PR**：
- #193 fix(gateway): 60 秒 placement 对账不再逐条解析会话

## v2026.9.1-db91.6-gpt-live-voice-20261005

上线：2026-10-05 01:34 CST 受控启动 Gateway，01:41 公网语音服务就绪。tag `v2026.9.1-db91.6-gpt-live-voice-20261005`。

**摘要**：原小何入口 https://openclaw.tianyi.live/voice/ 改为 GPT Live。保留桌面布局；手机拨号后头像连续上移缩小，第一条真实字幕到达才显示对话。接通问候、后台任务续做和模型调用挂断工具随同上线。每次拨号创建独立会话，不复用十二家群会话。

**来源**：PR #189，dev `21894155`；共享发版 `gpt-live-voice-20261005-2189415`，artifact SHA256 `e2f3c5290cadbca2e384eae727422c7f82c39adb03ffdf81c423b192d3260268`。三个实际生产 capture 位于同名 `release/captured/` 目录。完整运行时逐字节 capture、漂移哨兵与共享 align 已执行。

**验收范围**：按用户“你上线吧”授权发布已观察到的业务核心，保留历史 strict FAIL。公网原 H5/WebRTC 实测接通问候、同后台任务 Memory→Web 成功非空工具结果和语音返回；独立 controls-only 通话观察真实零参数挂断工具、告别及自动关闭。Memory/Web 严格观察器仍 FAIL（Web 原结果 envelope 在约 8000 字符截断，完整体未验证），不把它改记通过。最终答案保真和双向声学验收按用户要求暂停。

**重启与回退**：Gateway 受控重启至 PID 1116064，H5 至 PID 1124391；数据、配置与访问授权保持。原 H5 unit 的 symlink 启动不满足新 server main guard，新增受控 ExecStart drop-in 指向冻结真实路径。回退同时检查并恢复 pointer 与 drop-in；只恢复已记录身份，不覆盖并行任务。发布记录见 `release/voice/gpt-live-20261005/`，相关控制器回归 27/27 通过。

相对上一版 `loopback-requester-sender-20261004`，实际三个完整 capture 比较：7 个运行文件变化。

- `core` ./builtin-openclaw-zQV8Wwjr.js  d6cfa039 → 029eae85
- `core` ./embedded-agent-DaSvA-Yk.js  128a61c9 → 94fc21cb
- `core` ./gpt-live-call-lifecycle.mjs  713e1ba6 → 73198276
- `core` ./gpt-live-consult-continuation.js  db2ea459 → 2f2bcda1
- `core` ./realtime-quicksilver-delegation-controller-B0yPpiHp.js  ad9f99e8 → a5a06fdb
- `core` ./realtime-session-harness-CEO5kVAJ.js  eee6e604 → 02f37cb2
- `core` ./session-transcript-reconcile-j5qhAafV.js  b0200676 → e95bb26a

## loopback-requester-sender-20261004

上线：2026-10-04 11:26 CST 安装，11:27:27 重启 Gateway（V 空闲时）  ·  tag `loopback-requester-sender-20261004`

**摘要**：/vcc（claude-cli）从此能用定时任务工具了（#181）。原来 claude-cli 走的 MCP loopback 不传发送者，共享定时任务策略拿不到 `{channel, accountId, senderId}`，makaron 的 `cron.add` 一律报 `job agentId outside caller scope`，`list` 也是空的；9/27 起就这样，当时 V 改用 `openclaw cron add`（不过权限、任务无 owner）掩盖了问题。补丁回移上游 v2026.9.5 的 `requesterSenderId: senderId`，并让 loopback 上的非 owner 与 Worker/Codex 同规则。VLab 群内验收四个入口（vcc/Worker/vds/vcodex）建、列、删全通过。

本节另外记下上午已在 V 生效、但还没提交捕获的 GPT Live 三个发版（08:38 安装，08:39 重启生效）。

**同日补丁（14:43）**：接管页手机体验（#183，dev `90d57c9e`）——手势、键盘栏、接管时桌面临时竖屏、交还前先复原。只更新了 `/opt/v-desktop-handoff/service`（不在捕获的三个运行时目录内，来源以仓库 `apps/v-desktop-handoff` 为准），重启 `v-desktop-handoff.service`，没有重启 Gateway；V 上新装 `wmctrl`。备份 `/opt/v-desktop-handoff/service.bak-20261004144257`。生产验收：接管后桌面变为 528x992 且窗口铺满，公网整屏画面 0.8 s 到齐，handBack 628 ms 应答时已是 1280x800、Chrome 回到 1277x760。

**发版后配置改动（2026-10-04 21:29 CST，不改运行字节，代码仓库有迁移脚本）**：V 的 `web_search` 从 Gemini（gemini-3.5-flash-lite + Google 搜索 grounding）换成 Parallel 免 key 档（`tools.web.search.provider` gemini → `parallel-free`，新装官方 npm 插件 `@openclaw/parallel-plugin@2026.9.1` 并锁定版本，`plugins.entries.parallel` 启用并加入 `plugins.allow`；Gemini 搜索配置保留以便回退）。Gateway `openclaw.json` 和 Worker `worker-openclaw.json` 两份都改（备份 `.before-web-search-parallel-*`）。新插件装在 `npm/projects/openclaw-parallel-plugin-*`，不在捕获的三个运行时目录内。原因：60 条真实查询的基准测试中，V 的 DeepSeek 读 Parallel 原文摘录写出的回答盲评 6.6 分，读 Gemini 摘要只有 5.9 分（+0.77，95% CI +0.25~+1.32）；端到端 p50 从 8.2 s 降到 4.4 s，单次搜索从约 5.7 s 降到约 1.2 s（`experiments/web-search-bench/RESULTS-20261004.md`）。经 PR #187（dev `edf54b4a`）的 `lab/release-files/web-search-parallel/activate-production.mjs` 受控重启生效：21:06 第一次取空闲栅栏时，21:00 的 Memory Librarian 定时任务正在运行，45 s 内没能排空，脚本放弃，配置未改；等该任务结束、V 空闲后，21:27:49 自动重试并成功：停服 → 安装插件 → 写配置 → 启动，Gateway PID 700515 → 929016，21:29:39 就绪，worker 池 5，夜班自动暂停后接上。VLab 候选：parallel-free 3+8 个真实回合、Gemini 对照 3+8 个回合，全部通过（候选编号见迁移脚本 README）。生产验收（测试会话 `web-search-acceptance-1791120598`）：DeepSeek 回合调用 2 次 web_search，均走 parallel-free（1.2 s / 1.0 s，0 失败），回复正确并附官方来源，整轮 26.6 s；日志无 Parallel 报错，`worker pool is closing` 0 次。已知风险：中文本地查询排序有噪声（候选中出现过一轮连搜 12 次、用时 70 s）；每次搜索的工具结果体积从约 4K 字符涨到 10–24K 字符。跟踪：7 天每日 review（`experiments/web-search-bench/daily-review.mjs`，V 上 `/opt/v-web-search-review/`，含切换前基线）。回退：`activate-production.mjs --rollback`。

相对上一版 `hotreload-feishu-approvals-20261003`：23 个文件变化。

**经 VLab 发版 `gpt-live-call-v1-20261004-a64bf6b`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `a64bf6be`）
- `core` agent-tools.before-tool-call-g2OT63u5.js  e61b81d4 → f410f20c
- `core` bash-tools-DiAfkLAC.js  8bda4a91 → 43d9a227
- `core` builtin-openclaw-zQV8Wwjr.js  f121be94 → d6cfa039
- `core` host-capability-Dq3cEEWF.js  4535cb19 → 296b132d
- `core` realtime-quicksilver-session-B3HKftDE.js  0f98f3d3 → 801c4fe7
- `core` sessions-spawn-tool-1FQMTkIo.js  52b6ea54 → 1a7ab8f9
- `core` subagent-announce-delivery-Dosep7Zr.js  c14b886c → 8cd70a86
- `core` gpt-live-voice-exec-lifetime.js  — → 1f101c5c
- `worker` gateway-message-tool.mjs  2ae673d4 → dbdd72fb
- `worker` gateway-public-stream.mjs  5440eadb → 6cf18479
- `worker` index.mjs  b5f315bb → 26c617fd
- `worker` native-attempt-bridge.mjs  6482f3d2 → 0429d15e
- `worker` worker-pool.mjs  58558773 → 1f137ca2

**经 VLab 发版 `gpt-live-pr154-shared-20261003-d3cd1fe`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `d3cd1fe1`）
- `core` plugin-sdk/agent-harness-task-runtime.js  60913341 → 50dc439b
- `core` subagent-announce.requester-settle-wake-B2NSziIo.js  e42fc319 → be8a3f7f
- `core` subagent-registry-C24yr_PF.js  c2c0c840 → 1d9f45d6
- `worker` gateway-completion-context.mjs  e958ff1c → 612d83cd

**经 VLab 发版 `gpt-live-call-v1-20261004-4934ff6`**（01a0fb0e-739d-7681-9238-faa2c1912c6c，dev `4934ff63`）
> 验收：GPT Live authorized first-release business acceptance. Source 4934ff63340d211df72235bfe44871e07a8fde1b artifact 6174518da6d22054854c5101bf14135f0fa62368ef3f94b2be5bc22a8967bbc9. Actual original H5/WebRTC shared evidence tmp/gpt-live-pr/call-release-4934ff6-shared-native/receipt.json sha256 e592b0b3a0939cccddba4b28b29620d1e33d285607b48e12b0177829f16833f6. Six observed functionalCore true; real pare…
- `core` realtime-quicksilver-delegation-controller-B0yPpiHp.js  e7a27df5 → ad9f99e8
- `core` realtime-session-harness-CEO5kVAJ.js  b394e47d → eee6e604
- `core` talk-DkFuKRod.js  8626acc9 → 560d5cf2
- `core` gpt-live-call-lifecycle.mjs  — → 713e1ba6
- `core` gpt-live-consult-continuation.js  — → db2ea459

**经 VLab 发版 `loopback-requester-sender-v1`**（claude-loopback-sender，dev `fe4093ce`）
> 验收：Shared VLab Feishu group oc_abfb8965 (VLab 压测 01), real model turns as owner Tianyi. Baseline before deploy (same group): /vcc cron.add refused 3x "job agentId outside caller scope" and automations list empty; worker/vds/vcodex succeeded. After deploy loopback-requester-sender-v1 (source fe4093ce, PR #181): /vcc (claude-cli) add -> list shows job (total=2) -> remove ok, list back to 1; worker add/…
- `core` tool-resolution-Con11qMn.js  5d08186a → aa63296c

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #181 fix(cron): /vcc（claude-cli）按共享策略管理定时任务，与其他 harness 一致
- #180 fix(voice): wait for current transcript before delegated call control
- #179 fix(voice): delegate natural goodbye before farewell

## hotreload-feishu-approvals-20261003

上线：2026-10-03 23:44 CST 安装，23:44:55 停 Gateway，停机时写入两项 Telegram 审批配置，23:47:14 就绪  ·  tag `hotreload-feishu-approvals-20261003`

**摘要**：两件事一起上。

（1）**worker 层不再需要重启**（#172/#173）：
- 改插件配置、改主配置（模型、白名单、agent），或者执行 `openclaw gateway call vlab.workers.roll`，worker 会换一代新进程。
- 旧一代把手上的回合、排队的回合、后台生图做完再退。
- worker 配置改为从主配置自动推导，不再手工维护，首次推导在 V 上改写了 70 处。
- 9/20、9/23 那种"热重载后 worker 池永久关闭"的停摆被修掉。

（2）**OpenClaw 改动、插件、命令执行审批改发到 Tianyi 的飞书私聊**（#171），带 批准 / 总是允许 / 拒绝 按钮；同时关闭 Telegram 审批（`channels.telegram.execApprovals.enabled=false`、`approvals.plugin.enabled=false`，停机时写入）。

**V 线上验收**（lark-cli，「V 生产发布验收 0910」群）：
- base 通过：0.2.12-generations.1，5 个 worker。
- roll 通过：在途回合的 1–3000 计数在旧一代完整输出，之后排空。
- config 通过：改 `wizard.lastRunCommand` 后 worker 自动换代，在途回合完成，配置按字节还原。
- 全程 `worker pool is closing` 0 次，worker 请求失败 0 次。
- OpenClaw 改动审批：
  - 00:00 第一次，`/vcc` 发起后这一轮立即结束，审批随之取消，卡片如实改写为「已取消」。这是 9.1 原有行为：审批绑定在发起它的那一轮上（`cancelAgentRuntimeBoundApprovals`）。
  - 00:35 第二次，让 `/vcc` 在这一轮里用 sleep 轮询，把回合撑住。卡片到了 Tianyi 的飞书私聊，Telegram 0 条。00:42 Tianyi 在手机上点「批准」，卡片改为「已批准：OpenClaw 改动……改动已经写入」，配置真实写入；验完按字节还原。
- 共享 VLab 上，插件审批卡已由 Tianyi 真人点「批准」通过。

**已知**：
- 共享 VLab 上，openclaw 系统 agent 工具报 "verified inference owner changed"，是原有问题，与本次无关。
- 在群里发起的 OpenClaw 改动，如果 agent 的这一轮先结束，审批就会作废。卡片能到私聊，但已经点不了。

相对上一版 `feishu-ask-chat-answer-20261003`：8 个文件变化。

**经 VLab 发版 `hotreload-feishu-approvals-v2`**（worker-generations，dev `06d330f4`）
> 验收：Shared VLab 2026-10-03 22:51-23:38 CST, release hotreload-feishu-approvals-v2 (dev 06d330f4: #171 + #172 + #173), real Feishu via Tianyi lark-cli in VLab 发布验收 B, driver lab/hotreload-acceptance.mjs. #172: base (worker 0.2.12-generations.1, generation 1, 5 workers, Worker config derived 33 paths, reply on vlab-worker); roll (vlab.workers.roll while a 1-3000 counting reply streamed in the old genera…
- `worker` index.mjs  c047f3df → b5f315bb
- `worker` worker-pool.mjs  a9f718d0 → 58558773
- `worker` worker-config-derive.mjs  — → b202a9a8
- `worker` worker-config-watch.mjs  — → 88354155
- `worker` worker-runtime-lifecycle.mjs  — → 5e29a54b
- `feishu` dist/channel-DSYCNah8.js  fbbcd86b → bb71f2d4
- `feishu` dist/monitor.account-WFdlCDhR.js  b68229ec → b9ba9fc8
- `feishu` dist/v-feishu-approvals.js  — → 2905c12f

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #173 worker：只改 meta 不触发换代；#171+#172 合并发布计划
- #172 worker 层不重启更新：排空式换代、手动换代、主配置自动传到 worker
- #171 feat(feishu): 审批卡发到 owner 的飞书私聊

## feishu-ask-chat-answer-20261003

上线：2026-10-03 11:04 CST 安装，11:24:52 重启 Gateway（11:27:56 就绪）  ·  tag `feishu-ask-chat-answer-20261003`

**摘要**：两件事一起上。（1）Ask User 等你回答时，直接在聊天里打字回答也算数（#162）：以前普通消息会排在等待中的对话后面，任务卡住。（2）V 需要你接管电脑时，发一张「电脑」卡片（#96/#161/#163）：中间是 V 电脑的实时截图，点图片或「接管」直接进电脑并自动接管，做完点「我完成了」V 接着干，「跳过」则让 V 换个办法；卡片状态原地变成 操作中 / 已完成 / 已跳过；接管页适配手机。接管插件与接管服务在 `/opt/v-desktop-handoff/`（不在捕获范围内，11:23 同步，旧版备份在 `/opt/v-release-backups/desktop-handoff-card-20261003-*`）。V 上线后验收：Ask User 聊天回答在 Worker、vcodex、vds、vcc 四个入口均通过；接管卡片四个入口均能发卡，交还后 V 自动继续。

**同日补丁（不在捕获范围内）**：13:26 只更新了接管插件（#166），13:26:34 重启 Gateway（13:28:53 就绪）。手机飞书对同时带链接和回调的「接管」按钮只执行回调，电脑打不开，还会冒出一条「No reply was generated」；现在「接管」只打开链接，旧卡片的回调改回一句提示。13:53 手机实测：打开 → 接管 → 收到触摸操作 → 「我完成了」→ 卡片「已完成」。插件备份在 `/opt/v-release-backups/desktop-handoff-mobile-20261003-*`。

相对上一版 `v2026.9.1-db91.6-memory-search-guards-20261002`：1 个文件变化。

**经 VLab 发版 `feishu-ask-chat-answer-v1`**（handoff-and-ask-20261003，dev `e141e7c5`）
> 验收：Feishu DM to V - Lab as Tianyi, 2026-10-03 10:54-10:55 CST, deepseek-v4-flash on vlab-worker: V asked a native ask_user question (面条/米饭/饺子, inline in the active reply card, "也可以直接在聊天中回复答案"); Tianyi answered with a plain chat message 饺子; Gateway logged "ask_user chat answer ... state=answered", question.waitAnswer resolved, the question collapsed to ✓ 已选择：饺子 and V continued with 午饭定了：饺子. Same deplo…
- `feishu` dist/monitor.account-WFdlCDhR.js  69230132 → b68229ec

**这期间合入 dev 的 PR**（9 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #164 release: capture V after feishu-ask-chat-answer-20261003
- #163 fix(desktop-handoff): 卡片默认放电脑实时截图；「已跳过」不再被改成「已结束」
- #162 fix(feishu): accept chat replies while Ask User waits
- #161 feat(desktop-handoff): 「电脑」卡片（图片 + 接管/我完成了/跳过）+ 手机版接管页
- #96 feat(desktop-handoff): Feishu card with 接管电脑 / 付款 buttons; agent cannot end an active takeover
- #159 fix(memory-indexer): 不再全量重建，文件变动只增量重试（修 21:16 冻结）
- #160 chore: 夜班拆到独立仓库 vegekyd-sys/v-nightshift
- #158 release: capture V after memory-search-guards
- #156 refactor(nightshift): delivery page takes every name from the manifest

## v2026.9.1-db91.6-memory-search-guards-20261002

上线：2026-10-02 20:00 CST 安装，20:00:41 重启 Gateway（20:02:17 就绪）  ·  tag `v2026.9.1-db91.6-memory-search-guards-20261002`

**摘要**：修 V 第三次验收在 #153 上发现的三个问题。（1）只搜一个人名时，人物卡排到日志后面：单个词查询恢复原来的打分，12 道人名题 10/12 → 12/12。（2）没有空格的中文整句搜出 0 条（S12）：拆不出两个词时，改用三字组合查全文索引，现在 S12 的正确答案排第 1。（3）满分打平时排序随意：关键词分保留 1/4 的 BM25。V 的 54 题（同口径，线上索引）：第一名 50.0 → 48–50%，前三 59.3 → 63.0%，前五 68.5 → 72.2%，MRR 0.556 → 0.57–0.58。另外更正 #153 的离线预估：那次每题取 10 条再筛成 5 条，和 V 取 5 条的口径不同，数字偏高。

相对上一版 `v2026.9.1-db91.6-memory-search-weighted-20261002`：1 个文件变化。

**经 VLab 发版 `memory-search-guards-20261002`**（claude-memsearch-20261002，dev `aaeb8840`）
> 验收：2026-10-02 19:56-20:00 CST shared VLab (midTurnPrecheck on). Gateway preflight 158 s, ready 19:55:41. Two real agent turns (vlab.mjs test, makaron), 8 memory_search calls, all ok: name query 康浩源 ranks people/kang-haoyuan.md first; the spaceless question that returned 0 results now returns 5; warm toolMs 1.6-2.3 s, first turn after restart 15.6-16.2 s (cold). Integrity 22-31 ms, no host timing gap.…
- `core` extensions/memory-core/manager-runtime.js  9f9d763c → 134cc6f6

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #157 fix(memory): 单个词查询恢复原打分；中文整句无结果时用三字组合兜底
- #155 release: capture V after memory-search-weighted and midturn-precheck

## v2026.9.1-db91.6-memory-search-weighted-20261002

上线：2026-10-02 19:17 CST 安装，19:18:52 停 Gateway、打开 midTurnPrecheck、启动（19:20:19 就绪）  ·  tag `v2026.9.1-db91.6-memory-search-weighted-20261002`

**摘要**：两项改动合在一个停机窗口里上线，只重启了一次 Gateway。
- **#153 memory_search 打分**：关键词覆盖率按词的罕见程度（IDF）加权，中文按两字切词，中文和字母数字之间自动断开。修的是 #147 的副作用：`memory`、`tianyi` 这类到处都有的词会把正确页面挤出前五，没有空格的中文整句关键词得分全是 0。V 的 54 题基准（离线跑，同一份 dist）：第一名 50.0%（#147 之前）/ 46.3%（#147）→ 53.7–55.6%，前五 70.4% / 68.5% → 72.2%，MRR 0.573 / 0.549 → 0.60–0.61。
- **#152 midTurnPrecheck**：配置开关，不改运行时文件，所以下面的文件变化里没有它。在 Gateway 停止时用 `/opt/v-ops/configure-v-midturn-precheck.mjs apply` 把两份配置里的 `agents.defaults.compaction.midTurnPrecheck.enabled` 改成 true，备份是 `*.bak-midturn-precheck-20261002T111852`。回滚：停掉 Gateway 后运行 `restore`。
  - 为什么要改：一轮开始时上下文没超限，但同一轮里工具输出把它推过了上限。这时 PR #108 的 BUDGET_EXHAUSTED 在工具执行之后才抛出，不能安全重放（replaySafe=no），所以不会压缩，用户看到的是「Agent couldn't generate a response」（9/30 出现 3 次，10/02 17:41 oc_fab91abe 出现 1 次）。打开开关后，每拿到一个工具结果、调用模型之前会先检查上下文，必要时先压缩或截断再继续。
  - 证据：candidate `lab/candidate/midturn-precheck-{off,on}.plan.json`。off 的收据 b0e304dd 复现了故障：2 个工具、0 次压缩、只回了报错提示。on 的收据 4ae2af0a 在估算约 65.4 万 token 时走了 route=compact_then_truncate，压缩 1 次，摘要有真实内容，3 个工具都跑完并正常回答。共享 VLab 18:38 打开开关，跑了一轮真实工具回合，结果 ok。
  - 操作注意：apply/restore 在 Gateway 运行时会拒绝执行，因为运行中写配置会触发热加载，热加载会关掉 worker 池。
- VLab 发版打包用的是 vlab-dev 本地提交 685a6387，它的内容与 origin/dev `4dfa4a3` 逐字节相同（Codex 的合并和回退互相抵消了）。

相对上一版 `v2026.9.1-db91.6-db91-shrink-reuse-20261002`：1 个文件变化。

**经 VLab 发版 `memory-search-weighted-20261002`**（claude-memsearch-20261002，dev `685a6387`）
> 验收：2026-10-02 19:15-19:25 CST, shared VLab with #152 midTurnPrecheck enabled (both configs). Gateway preflight passed (213.6 s), ready 19:14:04, 5 workers. Three real agent turns (vlab.mjs test, makaron) calling memory_search 8 times: all ok, warm toolMs 1.4-2.1 s, one cold 9.7 s that repeated at 1.55 s; first two after restart 12.9-13.1 s (cold cache). Integrity stage 23-28 ms, no host timing gap or…
- `core` extensions/memory-core/manager-runtime.js  9594ce28 → 9f9d763c

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #153 fix(memory): 关键词覆盖率按词的罕见程度加权，中文按两字切词
- #152 Turn on mid-turn context precheck on V
- #151 refactor(nightshift): 交付页改成模板，引擎不参与交付
- #150 release: capture V after memory-search-mixed and db91-shrink-reuse

## v2026.9.1-db91.6-db91-shrink-reuse-20261002

上线：2026-10-02 15:25 CST 安装并重启 Gateway（15:26 恢复）  ·  tag `v2026.9.1-db91.6-db91-shrink-reuse-20261002`

**摘要**：修复 Gateway 冻结。WAL 维护定时器的增量清理会缩小 agent 库文件，原来文件一缩小，下一次 memory_search 打开数据库时，就在 Gateway 主线程上同步重做整库完整性检查（13:19 卡 106.6 s，14:50 卡 122.1 s，之后进入 host thaw 循环）。现在，如果文件变小是 SQLite 自己做的（主文件头里的页数 × 页大小 = 文件大小），就继续复用证明；被外部截断的文件仍然拒绝复用。

相对上一版 `v2026.9.1-db91.6-memory-search-mixed-20261002`：1 个文件变化。

**经 VLab 发版 `db91-shrink-reuse-20261002`**（claude-memsearch-20261002，dev `ddc07669`）
> 验收：2026-10-02 15:23 CST. Shared VLab Gateway restarted on the patched db91 gate: preflight passed (224 s), health 200; three end-to-end memory_search calls via tools.invoke each reused the integrity proof (stage integrity 23-24 ms), no host timing gap. Shrink reuse proven by lab/db91-shrink-reuse.test.mjs: original gate refuses reuse after incremental_vacuum + truncating checkpoint, patched reuses; b…
- `core` db91-integrity-gate.mjs  3d6807a3 → aa68547b

## v2026.9.1-db91.6-memory-search-mixed-20261002

上线：2026-10-02 14:44 CST 安装，14:45 重启 Gateway  ·  tag `v2026.9.1-db91.6-memory-search-mixed-20261002`

**摘要**：中英混合、多关键词的查询，现在会优先返回同时包含多个查询词的页面。改动包括：额外的“任意词命中”候选检索、按查询词覆盖率打关键词分、给强关键词命中补算真实向量分。62 条真实查询盲评：第一条有用 68% → 76%；V 在群里验收通过，上一轮没搜准的两条都排到了第一。

相对上一版 `v2026.9.1-db91.6-memory-search-1s-20261002`：1 个文件变化。

**经 VLab 发版 `memory-search-mixed-20261002`**（claude-memsearch-20261002，dev `8c4be526`）
> 验收：2026-10-02 14:3x CST. Quality (VLab replica of V current memory, 62 real queries, blind-judged 0-3): nDCG@8 0.486 -> 0.558, top hit useful 68% -> 76%, top-5 useful 0.526 -> 0.584; mixed CN/EN many-keyword (49): top hit 71% -> 80%; both V acceptance queries rank the right page first (client-material-libraries.md; SCHEMA.md + memory-librarian/main.md). Latency: replica interleaved A/B p50 +12 ms; sh…
- `core` extensions/memory-core/manager-runtime.js  a94e2079 → 9594ce28

**这期间合入 dev 的 PR**（5 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #149 fix(db91): SQLite 正常缩小文件后，不再在 Gateway 主线程上重做整库检查
- #147 fix(memory): 中英混合多关键词查询找不到真正含这些词的页面
- #146 feat(nightshift): 交付改成网页，不再打 zip
- #145 fix(nightshift): Gateway 自己重新开放接活时立刻恢复，不再被短暂 suspension 卡住
- #144 release: capture V after memory-search-1s-20261002

## v2026.9.1-db91.6-memory-search-1s-20261002

上线：2026-10-02 13:16 CST 安装，13:17 重启 Gateway（13:18:28 恢复，约 86 秒）  ·  tag `v2026.9.1-db91.6-memory-search-1s-20261002`

**摘要**：memory_search 返回结果前不再每次加载整个会话目录（上游 9.5 修复的回移），并预先启动一个向量查找子进程备用。V 上通过 Gateway 端到端实测（同一组 48 条查询）：中位数 3.31 → 1.07 秒，1.5 秒以内 41/48，结果 48/48 一致。重启后的头一分钟内搜索可能超时：测试中前 23 条失败，原因是冷缓存加上“超时后暂停重试一分钟”的机制，之后恢复正常。

相对上一版 `v2026.9.1-db91.6-memory-search-fast-20261002`：2 个文件变化。

**经 VLab 发版 `memory-search-1s-20261002`**（claude-memsearch-20261002，dev `ea8faac9`）
> 验收：2026-10-02 13:00 CST end-to-end through the shared VLab Gateway (tools.invoke memory_search, 48 real queries, sequential, 1 s apart, same harness before/after): toolMs p50 2813 -> 1255 ms, p90 3338 -> 1613 ms, max 4282 -> 1808 ms; top-3 results identical 48/48. First search after restart 21.0 s (cold cache, DB open 55 ms, no integrity pass). Mechanism measured inside the Gateway via inspector befo…
- `core` extensions/memory-core/manager-runtime.js  c6f97543 → a94e2079
- `core` session-search-visibility-H6aL2Pcb.js  badc3d4c → 566d4e58

**这期间合入 dev 的 PR**（3 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #143 perf(memory): memory_search toward 1 s end to end
- #142 docs(memory): V before/after for the memory_search upgrade
- #141 release: capture V after memory-search-fast-20261002

## v2026.9.1-db91.6-memory-search-fast-20261002

上线：2026-10-02 09:58 CST 安装，未重启（KNN 子进程文件对新搜索立即生效；manager-runtime.js 待下次 Gateway 启动）  ·  tag `v2026.9.1-db91.6-memory-search-fast-20261002`

**摘要**：memory_search 的向量检索子进程不再每次加载用不到的模块，启动从 1.37 s 降到 0.19 s，安装后立即生效。查询向量改为与关键词搜索同时进行，这一处要等下次 Gateway 重启。搜索结果不变。makaron 索引重建与实时索引服务 `v-memory-indexer` 在后续维护窗口上线。详见 docs/memory-search-latency-quality-20261002.md。

相对上一版 `v2026.9.1-db91.6-background-work-20261002`：3 个文件变化。

**经 VLab 发版 `memory-search-fast-20261002`**（claude-memsearch-20261002，dev `48aa6142`）
> 验收：2026-10-02 10:0x CST real makaron agent turns via vlab.mjs test (deliver:false): memory_search 5 calls all ok (6 hits each, correct top paths, provider gemini); sequential warm searchMs 3510/2738/2886 on the shared (old 1024-layout, unsynced) index right after cold start; first concurrent pair right after start 18.4/19.5 s (cold cache). 0 vector/KNN errors in Gateway log since deploy. Speed and re…
- `core` extensions/memory-core/manager-runtime.js  115e5f41 → c6f97543
- `core` extensions/memory-core/memory-search-knn.child.js  a106f839 → 97c542fb
- `core` manager-search-knn-NiSMMJUM.js  124e05bd → a9bd4092

**这期间合入 dev 的 PR**（1 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #140 perf(memory): memory_search p50 2.8s→1.6s, sync the frozen index

## v2026.9.1-db91.6-background-work-20261002

上线：2026-10-02 03:13 CST 安装并重启 Gateway（03:15 就绪）  ·  tag `v2026.9.1-db91.6-background-work-20261002`；03:16–03:40 生产飞书回归通过。

**摘要**：飞书回复卡片最后（footer 上面）多一行灰色小字，显示这个会话还有几个后台任务在跑、是什么类型（`⏳ 后台 2 项进行中 · 子 agent 1 · 后台命令 1`），卡片关了也会继续更新，全部结束后变成 `☑️ 后台任务已结束`；worker、/vds、/vcc、/vcodex 四个 harness 都可见。同时修好 Codex 原生子 agent：父会话来了新消息后子 agent 不再丢失工具中继（生产 10/02 00:15 的故障），子 agent 结束后会自动唤醒父会话把结果发回群里。[完整验收](docs/acceptance/background-work-20261002.md)。

相对上一版 `v2026.9.1-db91.6-vcodex-sol61-20260930`：捕获内 5 个文件变化；另有捕获外 1 个文件：Codex 插件 `~/.openclaw/npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex/dist/thread-lifecycle-DAcEJ_Om.js` `0e575c99 → 94d5420f`（npm 管理的目录，不在捕获与漂移哨兵里）。

**经 VLab 发版 `background-work-20261002`**（feishu-task-status，dev `84eceb39`）
> 验收：2026-10-02 02:35-03:12 CST real Feishu via lark-cli (user identity), VLab group B oc_5afced47 and 'VLab 压测 01' oc_abfb8965. Background-work line (own element above footer, after body) on all four harnesses, each: visible during streaming, still visible after the reply, ended with ☑️: /vcodex sessions_spawn+exec peak 2 (2->1->done 104s); /vcodex native spawn_agent; /vcc sessions_spawn (done 86s); /…
- `core` plugin-sdk/agent-harness-task-runtime.js  04f713bc → 60913341
- `core` subagent-registry-C24yr_PF.js  f0b833de → c2c0c840
- `core` task-registry-activity-DSlVVJwD.js  65d88753 → 8a89045a
- `core` task-registry.store.sqlite-paxOzi9K.js  e0e43ff1 → 81c9d4b2
- `feishu` dist/monitor.account-WFdlCDhR.js  4d3ea59b → 69230132

- 运行文件备份与 undo.json：`/opt/v-release-backups/v2026.9.1-db91.6-background-work-20261002-*`。
- 共享 VLab 先上了只在 VLab 的 `vlab-codex-parity-20261002`，把 VLab 的 Codex 插件对齐到 V（V 不变）。

**这期间合入 dev 的 PR**（11 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #136 feat(feishu): show a session's running background work on its reply card
- #137 fix(codex): native subagents keep their tool relay across parent turns and wake the parent
- #135 V Browser 0.4.7: cross-harness candidate, shared VLab parity, release record
- #133 ops(v): V 系统盘每日在线镜像，保留最新 3 份
- #132 fix(nightshift): 重做的卡按自己的第几次记账，付费台账不再认成上一次
- #130 docs: 记录关掉 Codex canva 插件的配置改动与验收
- #131 fix(nightshift): Gateway 一进入暂停就让夜班暂停，不等重启广播
- #128 feat(nightshift): 要求修改后自动重做这一条；审批卡不能重试
- #129 fix(codex): 关掉从没用过的 Canva 插件，/vcodex 每轮省 3–4 秒
- #127 feat(nightshift): the board says when Night Shift holds for a Gateway restart
- #125 feat(nightshift): Gateway 重启时夜班自动暂停，回来后自动接上被打断的卡

## v2026.9.1-db91.6-vcodex-sol61-20260930

上线：2026-09-30 13:01 CST  ·  tag `v2026.9.1-db91.6-vcodex-sol61-20260930`；13:04–13:10 生产飞书验收通过。

**摘要**：`/vcodex` 接入 `openai/gpt-6.1-sol`，使用 Native Codex 与独立安装的 Codex CLI 0.159.2。配置启用脚本保留默认模型和其余设置，将生产旧 Sol 6 路由保留为 `/vcodex60`；默认在 Gateway 空闲 fence 就绪后停稳服务；用户明确授权暂停现有夜班并重启后，使用原生 preserve restart intent 交接在跑任务，停稳服务，再备份并更新 Gateway/Worker 配置、启动和检查就绪，避免在线配置监听提前重启。Gateway 已重启为 PID 635943，实际 app-server 使用 0.159.2 二进制。生产工具写入与独立文件 SHA 验证、无工具上下文续聊、旧 `/vcodex60` 实际回复均通过。[完整验收与停机异常记录](docs/acceptance/vcodex-sol61-20260930.md)。

相对上一版 `v2026.9.1-db91.6-feishu-ask-user-20260930`：2 个 core 文件变化，Worker 与飞书插件字节无变化。完整捕获逐文件对比已核对。

**经 VLab 发版 `vcodex-sol61-v1`**（PR #120，dev `f3f37d0d5e59fa7b5e50b92219a636e2aecbc7b5`）

- `core` model-route-contract-B2Q_03Gg.js：0524626e → efb465d2。
- `core` openai-chatgpt-provider-BApw3_oy.js：b464def9 → 46bc8cc0。
- 共享产物 SHA-256：`3894a443e7e2e7b3d8b017f852df4842ae0d2a7835356f57ae8d430f71f60fbc`，安装同一份产物。
- 客户端版本 0.159.2，Linux 二进制 SHA-256：`1748767b230ebfc3d4ab7e4e254920d0c0ad9691fd8c11f190e7d44511a4a92e`；旧 0.156.1 目录保留。
- VLab 真实飞书验收：`/vcodex` 返回 GPT 6.1 Sol；工具写入并回读 nonce，卡片 `om_x100b64f3ef9b9080b03537b4cd7ffc2`，服务端文件 SHA-256 独立核对；下一轮无工具回复 CONTEXT_OK，卡片 `om_x100b64f3e9d8fcacb107e9aec6b4cb3`；旧 `/vcodex56` 实际回复通过。
- 仓库捕获可重建检查：core 99、Worker 94、飞书 47 个文件，0 缺失、0 字节差异；V 漂移哨兵 8734 个文件，0 findings。
- 运行文件备份与 undo.json：`/opt/v-release-backups/v2026.9.1-db91.6-vcodex-sol61-20260930-20260930T044045`。
- 暂停新增 Night Shift 调度；用户随后明确授权暂停现有夜班、重启后恢复。原生恢复交接不取消外部 Makaron 出片，不清空任务状态，临时 SIGUSR1 停机策略禁止 SIGKILL，启用结束删除临时策略。5 个项目已恢复 active 与原 automaticDispatch；两个被重启中断的卡片由现有监控重派，一个 running、一个 ready 等待项目名额。第一次停机被依赖 timer 的启动请求取消，异常清理过早还原策略导致旧进程被 systemd SIGKILL；已暂停 companion timer 完成第二次正常停机，修正脚本的 timer 与异常清理边界，详见验收记录。

**发版后配置改动（2026-09-30 21:17 CST，不改运行字节，代码仓库有迁移脚本）**：关掉 Codex 应用插件 canva（`plugins.entries.codex.config.codexPlugins.enabled` 从 true 改为 false，插件列表保留），Gateway `openclaw.json` 和 Worker `experiments/agent-worker-isolation-v1/worker-openclaw.json` 两份都改（备份 `.before-codex-plugins-off-1790774237*`）。原因：每个 `/vcodex` 回合开始前，都要先查 canva 的插件与应用清单（`plugin/read` 联网 → `app/installed` → 再一次 `plugin/read`），每轮多花 3–6 秒；清单一直缺失所以从不缓存，而 Canva 从未被调用过。经 PR #129（dev `1d4db3b`）的 `lab/release-files/codex-plugins-off/activate-production.mjs` 受控重启生效：`--preserve-inflight` 原生交接，停服后才写配置，Gateway PID 635943 → 1141805，就绪后 worker 池 5、夜班按 #125 自动暂停并接上。共享 VLab 同步改动，用真实 ChatGPT 登录测了改前改后：用户消息 → Codex 线程就绪从 4.8 / 6.2 s 降到 0.3 s（热）。生产验收：回合开始前不再有任何插件请求，run 开始 → 线程就绪从 4.2 s 降到 1.8 s（热，剩下的是 80 MB 大私聊的本地计算）。[验收记录](docs/acceptance/codex-plugins-off-20260930.md)。

## v2026.9.1-db91.6-feishu-ask-user-20260930

上线：2026-09-30 08:32 CST  ·  tag `v2026.9.1-db91.6-feishu-ask-user-20260930`

**摘要**：飞书里的 `ask_user` 现在会在回复卡片中出现可点击的提问（单选、多选、折叠的自定义回答），提交后直接回答原问题、会话继续输出；此前只显示工具名，用户无从回答。vCodex / Claude Code / VLab Worker 共用一套实现（PR #114）。只替换飞书插件 `monitor.account-WFdlCDhR.js`（7ea5490f → 4d3ea59b），无配置或依赖变更。08:26 重启 V 生效（08:29 就绪；重启前确认飞书无进行中的对话，4 张夜班卡被打断后由引擎重派）。VLab 验收沿用 PR #114 作者 9/29 在共享 VLab 的四入口真实点击（同一字节）；作者记录过 /vds 首次点击客户端 -356、/vcodex 首次点击未完成，重试成功，根因未定位。V 上飞书实测（08:35–08:38，Tianyi 私聊，lark-cli 以 Tianyi 身份发消息 + 飞书桌面客户端真实点击）：codex / gpt-6-sol 调用 ask_user → `question.request` 成功、`ask_user delivery … inline=true`，卡片出现「灯光 (Recommended)」「色彩」可点选项与「我有其他想法」；两个选项由自动化在客户端点选（每次点击即时勾选并提示「已选择，选好后继续」）；自动化 08:37:13 对「按这些选择继续」的按下没有生效，最终由 Tianyi 手动点击提交 → 08:38:04 `question.waitAnswer` 成功，同一张卡片更新为「✓ 已选择：灯光 (Recommended)、色彩」并续写 `ASK_PROD_0930_DONE 灯光、色彩`。人工点击路径一次成功；自动化按下提交按钮未生效的原因未查（可能是后台 AXPress 未触发卡片回调）。

相对上一版 `v2026.9.1-db91.6-view-image-overflow-signal-20260929`：1 个文件变化。

**经 VLab 发版 `feishu-ask-user-inline-v4`**（claude-release-0930，dev `eeb197af`）
> 验收：Byte-identical to feishu-ask-user-inline-v3 (monitor.account-WFdlCDhR.js 4d3ea59b, same base view-image-overflow-signal-v1), accepted on shared VLab 2026-09-29 by PR #114 author with real Feishu clicks: Worker deepseek-v4-flash multi-select -> ASK_V3_WORKER_DONE; /vds codex single+multi -> ASK_V3_VDS_DONE; /vcc claude-cli custom answer -> ASK_V3_VCC_DONE; /vcodex single -> ASK_V3_VCODEX_DONE (ques…
- `feishu` dist/monitor.account-WFdlCDhR.js  7ea5490f → 4d3ea59b

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #114 feat(feishu): 在流式回复卡片中回答 Ask User 并继续会话
- #113 fix(nightshift): three more ways a system stop reached a person
- #111 feat(nightshift): starts wait while too many new cards are warming up
- #112 release: capture V after view-image-overflow-signal-v1, with CHANGELOG

## v2026.9.1-db91.6-view-image-overflow-signal-20260929

上线：2026-09-29 22:05 CST  ·  tag `v2026.9.1-db91.6-view-image-overflow-signal-20260929`

**摘要**：三项修复，21:50 重启 V 生效（21:52:35 就绪）。① `view_image` 每张图在存入会话记录前压到 1 MB 以内（`core/dist/openclaw-tools-BODVdJQD.js` 336aab63 → 637c86f3，PR #105）：此前 1200 px 的 PNG 以 3–4 MB 原样存进会话，单条事件 5–19 MB，拖慢每次整会话读取和写锁；VLab 实测 4.3 MB PNG 存储从 5.6 MB 降到 1.25 MB。② 上下文放不下时报溢出而不是发 `max_tokens=1`（`core/node_modules/@openclaw/ai/dist/transports.mjs` 9b5ab8ff → 7d7ae7a8，PR #108，在 node_modules 下、不在上面的自动比对里）：中文会话估算偏高一倍，48–90 万 token 的会话被钳成 1 个输出 token，DeepSeek 回 length、回退 grok 再真溢出、历史丢失；现在走 OpenClaw 自带的溢出→自动压缩→重试。③ 同时生效的还有 9/29 09:07 已装上的 E3（DeepSeek 图片预算）。**流程外改动（主机上直接改的配置）**：worker 配置 `experiments/agent-worker-isolation-v1/worker-openclaw.json` 的 `session.maintenance.mode` 由 `enforce` 改为 `warn`（备份 `.bak-maint-warn-20260929T214*`）。这份配置与主配置漂移（maxEntries 2000、无 maxDiskBytes→默认 10 GiB，主配置 6000 / 32gb），导致每个 worker 在写锁里做磁盘清理、驱逐会话和全库 ANALYZE（9/29 18:01 一次占锁 24.7 s）；现在只由 Gateway 按主配置维护。VLab 复现与对照见 `lab/candidate/agent-db-lock-holders.mjs`。**已知遗留**：重启时正有一轮在跑的飞书群 `oc_b4346bd5…` 卡在重启恢复中间态（条目 running + 恢复标记、无进程），之后消息全部报 `restart recovery claim changed before agent adoption`，待处理。

相对上一版 `v2026.9.1-db91.6-deepseek-budget-image-20260929`：1 个文件变化。

**经 VLab 发版 `view-image-overflow-signal-v1`**（claude-release-0929，dev `b020cd43`）
> 验收：shared VLab 2026-09-29 21:4x CST: runtime markers view-image-bytes-cap-v1, completions-overflow-signal-v1, deepseek-budget-image-v1 present; real turn makaron default model + exec tool -> reply "accept-ok" (session agent:makaron:explicit:vlab-accept-chat-1790689047); real openai/gpt-6-luna view_image on a 1200x1200 4.3 MB PNG -> correct description, stored view_image event 1245362 bytes (before fi…
- `core` openclaw-tools-BODVdJQD.js  336aab63 → 637c86f3

**这期间合入 dev 的 PR**（13 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #108 fix(release): report a full context as an overflow instead of max_tokens=1
- #105 fix(core-patch): cap each view_image image at 1 MB before it is stored
- #110 fix(nightshift): a substrate fault read from the transcript follows the ledger rule too
- #109 fix(nightshift): the ⋯ menu and Archive send who is acting
- #107 feat(nightshift): a project's queue place and concurrency, in a quiet ⋯ menu
- #106 feat(nightshift): an operator or an Agent sets a project's session limit and its place in the queue
- #103 feat(nightshift): first come, first delivered across all projects
- #104 fix(nightshift): only stops a person can act on reach 需要你
- #101 fix(nightshift): accept a handoff artifact cited by absolute path inside its instance
- #100 fix(nightshift): a card blocked before its Agent's first turn retries as a start failure
- #99 feat(nightshift): open on Workflows, and on 已交付 when nothing is in production
- #98 docs(release): CHANGELOG section for the deepseek-budget-image release
- #97 release: capture V after promoting deepseek-budget-image-v1

## v2026.9.1-db91.6-deepseek-budget-image-20260929

上线：2026-09-29 09:10 CST  ·  tag `v2026.9.1-db91.6-deepseek-budget-image-20260929`

**摘要**：DeepSeek v4（deepseek-v4-pro / deepseek-v4-flash）的上下文预算不再把内嵌图片的 base64 当文本计数，每张图固定按 8192 token 计；此前一张生成图片会被估成 80–120 万 token，请求还没发出就报 `V_DEEPSEEK_CONTEXT_BUDGET_EXHAUSTED`（V 2026-09-28 14:20，回复中途中断）。默认的 deepseek-flash 不经过这段检查、不受影响。改动文件是 `core/node_modules/@openclaw/ai/dist/transports.mjs`（78223d12 → 9b5ab8ff，VLab 发版 `deepseek-budget-image-v1`，PR #94）；它在 node_modules 下，不在上面的自动文件比对里。**文件已于 09:07 装到 V，下一次 Gateway 重启后生效。** 本节同时补记了 9/28 两次没有单独成节的发版（computer-frame-prune、computer-execution-idle）。

相对上一版 `v2026.9.1-db91.6-feishu-progress-20260926`：2 个文件变化。

**经 VLab 发版 `computer-execution-idle-v1`**（v-remote-browser-control-d13c58，dev `15ea7f3f`）
> 验收：Feishu DM to V - Lab as Tianyi (lark-cli), fresh /new session, 2026-09-28 08:45-08:53 CST, after restarting vlab-cua-node so the node process runs the patched contract: /model vcc (claude-cli, claude-opus-5) computer task CUA_OK, then desktop_handoff_request in the DM issued a control link (before: denied, no trusted channel sender identity; plugin owner fallback from PR #76). /model vcodex (codex…
- `core` computer-use-contract-CisZRwLE.js  1043716b → 1f51021f

**经 VLab 发版 `computer-frame-prune-v1`**（claude-desktop-handoff，dev `1148f35a`）
> 验收：Feishu DM to V - Lab (fresh /new session, deepseek-v4-flash on vlab-worker), 2026-09-28 01:34-01:35 CST: long computer-use task on makaron.app, 7 templates clicked with a screenshot after each (21 node.invoke), reply LONG_OK, zero context-overflow/compaction errors. Before the patch the same kind of task died at ~15 screenshots with V_DEEPSEEK_CONTEXT_BUDGET_EXHAUSTED (2 MB payload, 33 messages). …
- `core` history-image-prune-Dg0CDQ4a.js  a4261a04 → 2811753f

**这期间合入 dev 的 PR**（23 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #97 release: capture V after promoting deepseek-budget-image-v1
- #95 fix(nightshift): a fan-in card keeps at most 20 parents so 30-item projects can deliver
- #94 fix(core-patch): the DeepSeek budget must not count inline image base64 as text
- #92 fix(nightshift): what the engine saw leads a 需要你 card unless the Agent filed a report
- #91 style(nightshift): drop the AGENT WORKING label on running tasks
- #90 fix(nightshift): 需要你 reasons a person can read, from the Agent when it said why
- #89 feat(nightshift): 需要你 reads the engine's queue, with a decide drawer
- #86 feat(nightshift): 需要你 — cards that stop for good become decisions a person answers
- #87 style(nightshift): phones get room to breathe, and menus open as sheets
- #84 test(nightshift): make the Session-inspection budget test deterministic
- #85 fix(nightshift): paused projects are not 在产
- #83 feat(nightshift): play the finished video again, and show project times
- #82 style(nightshift): the drawer's handoff block, as a quiet list
- #81 feat(nightshift): a lights-out factory view for the Night Shift dashboard
- #80 fix(nightshift): recover cards whose Agent run died without a terminal message
- #79 fix(nightshift): remember the concurrency that cut a person's reply
- #77 release: computer-execution-idle-20260928 on V; cua-node unit runs from the Gateway dist; docs
- #76 release: capture V after computer-frame-prune; fix claude-cli handoff links and desktop lock
- #75 fix(core-patch): prune stale computer screenshots within the current turn
- #74 fix(v): stop Claude Code background tasks from swallowing /vcc replies
- #73 docs: desktop handoff production V deployment record
- #72 feat: V desktop handoff — host desktop, shareable takeover links, agent tool
- #71 docs(release): 生产 V 的 CHANGELOG（按存档自动生成 + 补齐已有 tag）

## v2026.9.1-db91.6-feishu-progress-20260926

上线：2026-09-26 01:30 CST  ·  tag `v2026.9.1-db91.6-feishu-progress-20260926`

**摘要**：飞书回复卡片里直接显示会话的进度清单（worker、/vcodex、/vcc 三种运行方式都已验证）。由 `claude-feishu-progress-stream` 按 VLab → V 流程上线。*（摘要由 Claude 根据 PR #67/#68 与验收记录补写）*

相对上一版 `v2026.9.1-db91.6-media-relay-20260925`：2 个文件变化。

**经 VLab 发版 `feishu-progress-stream-v2`**（claude-feishu-progress-stream，dev `cb44ce5e`）
> 验收：Live Feishu DM to V - Lab on shared VLab, 2026-09-26 01:00-01:23 CST, same task on three runtimes: worker (deepseek-v4-flash), codex (/model vcodex, gpt-5.6-sol), claude-cli (/model vcc, claude-opus-5, mcp__openclaw__progress_card). Each run: one streaming card, every progress-card revision rendered exactly once by one dispatcher (progress-stream log lines), commentary present in session history. …
- `core` progress-card-CciYmFS8.js  d32a0caa → b579f12f
- `feishu` dist/monitor.account-WFdlCDhR.js  605b3124 → 7ea5490f

**这期间合入 dev 的 PR**（4 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #69 release: capture V after promoting feishu-progress-stream-v2
- #68 feat(feishu): show the progress card as a plain work checklist
- #67 feat(feishu): stream the session progress card into the reply card
- #66 fix(ops): alert on Gateway crashes and crash loops the sentinel slept through

## v2026.9.1-db91.6-media-relay-20260925

上线：2026-09-25 23:17 CST  ·  tag `v2026.9.1-db91.6-media-relay-20260925`

**摘要**：修复生图完成后不自动回图：worker 里的生图完成通知转交给 Gateway 投递。Tianyi 批准，22:47 在 V 空闲时重启生效，第一次线上生图验证（23:19）正常回图。当晚 23:22 状态库损坏的事故与本次上线无关，结论见 `docs/vlab-v-sync-flow.md` 相关记录和 Monitor 事故报告。

相对上一版 `v2026.9.1-db91.6-gpt6-20260925`：2 个文件变化。

**经 VLab 发版 `media-completion-worker-relay-v1`**（media-completion-wake-fix，dev `6d05c55c`）
> 验收：Shared VLab 2026-09-25 22:06 CST, 5 workers, real deepseek-v4-flash turn + real makaron-image render: session agent:makaron:explicit:vlab-dev-media-completion-relay-2-1790345155128, image_generate started 22:06:09, image posted to session 22:06:29 with no follow-up message; failure-notice path also delivered (vlab-dev-media-completion-relay-1790344473466, 22 s). journal since deploy: 0 "wake faile…
- `core` openclaw-tools-BODVdJQD.js  b20468a2 → 336aab63
- `worker` worker-gateway-events.mjs  fbda3387 → acbb8ed1

**这期间合入 dev 的 PR**（2 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #64 fix(vlab): deploy/rollback 超时从 10 分钟放宽到 30 分钟
- #63 release: 捕获上线 media-completion-worker-relay-v1 后的 V

## v2026.9.1-db91.6-gpt6-20260925

上线：2026-09-25 22:15 CST  ·  tag `v2026.9.1-db91.6-gpt6-20260925`

**摘要**：上线 GPT-6 Sol / Luna（/vcodex、/luna）。**这是一次流程外热修**：9/25 04:01 有会话直接在 V 上运行回迁补丁并重启，来源分支事后才补进 dev（PR #60）。同一版还把 V 上 31 个残留备份移到了 `/opt/v-release-backups/residue-20260925T135800`（不影响运行，没有文件内容变化）。

相对上一版 `v2026.9.1-db91.6-feishu-model-20260924`：2 个文件变化。

**流程外改动**（这些字节没有由任何 VLab 发版产生，是在 V 上直接改的）：
- `core` model-route-contract-B2Q_03Gg.js  b5742a35 → 0524626e
- `core` openai-chatgpt-provider-BApw3_oy.js  f31ddb3e → b464def9

**这期间合入 dev 的 PR**（12 个，不一定都部署到了 V；V 上实际变化以上面的文件为准）：
- #61 fix(vlab): 待上线版本和 V 自己的改动并存时不再死锁
- #60 补齐 GPT-6（及 /vcc、飞书过程可见等已上线工作）+ V→VLab 反向同步工具
- #59 fix(release): 哨兵发现对『未声明文件』的原地修改（GPT-6 回迁漏报）
- #58 fix(media): relay Worker media completions to the Gateway on 9.1
- #54 ops: put the V on-host sentinel and production watch tooling in git
- #57 fix(nightshift): accept a group chat as V sees it
- #56 fix(nightshift): give the Feishu sender a writable cache under ProtectHome
- #55 feat(nightshift): tell a project's requester in Feishu when it finishes
- #53 feat(ops): watch Night Shift from the host, beside the sentinel
- #52 fix(nightshift): read a card scope in bounded requests
- #47 fix(nightshift): stop dispatch when the Agent DB lease saturates; reset retry budgets
- #51 fix(release): capture V against the published package, not its patched base

## v2026.9.1-db91.6-feishu-model-20260924

上线：2026-09-24 14:15 CST  ·  tag `v2026.9.1-db91.6-feishu-model-20260924`

**摘要**：第一个有完整存档、可以从 git 重建的 V 发版，也是 main 第一次代表生产。内容等于此前一直在线上运行的 db91.6，加上 9/17 到 9/24 期间原地做过的所有改动（见下方补记）。

首个带完整存档的发版，作为之后比对的起点。
- core：相对 npm:openclaw@2026.9.1 修改 77、新增 19
- worker：94 个文件（整目录存档）
- feishu：47 个文件（整目录存档）

## 事后补记：v2026.9.1-db91.1 → v2026.9.1-db91.6（2026-09-09 ~ 2026-09-24）

> 这段时间 V 的发版没有存档，也没有 tag（db91.1 除外）。以下根据 V 上发版目录的创建时间、目录里记录的来源提交、systemd drop-in 名称、`docs/release-workflow-v2.md` 的体检结果和各线记忆整理而成。**不是逐文件的精确记录**；精确的起点是上面的 `v2026.9.1-db91.6-feishu-model-20260924`。

| 版本 | 上线时间（目录创建） | 来源提交 | 内容 |
| --- | --- | --- | --- |
| db91.1 | 2026-09-09 00:55 | `ffadb2a9` | 数据库顺序预读、锁外轨迹统计、表达式索引查询、Worker IPC 关闭保护；原生 restart intent 作为受控重启入口。详见 `docs/v2026.9.1-db91.1-release.md`（tag `v2026.9.1-db91.1`） |
| db91.2 | 2026-09-14 20:57 | `0eb72065` | 进程级全局写入协调（`db91-process-global-writer-v2`）。之前两次尝试预检失败，目录保留为 `.failed-preflight-20260914-2054/2100` |
| db91.3 | 2026-09-14 21:23 | `0eb72065` | 与 db91.2 同源，目录重建（无独立 drop-in） |
| db91.4 | 2026-09-14 22:05 | 目录记录为 `ffadb2a9`（疑为复用旧 source） | 记忆库 FTS 准入（`db91-memory-fts-v3`） |
| db91.5 | 2026-09-15 00:00 | `de711b5` | 写事务范围收窄（`db91-writer-transaction-scope-v5`） |
| db91.6 | 2026-09-15 08:32 | `f9f4a4b` | 状态库写协调与 fast path（`db91-state-db-fastpath-v6`） |

**db91.6 上线后在原地做过的修改**（没有新版本号，发版目录被直接改写；时间为文件 mtime）：
- 2026-09-16：worker 内存回收（worker-memory-recycle，worker 插件）
- 2026-09-17 11:45：`session-sharing`（会话精确查找，避免全量读 148MB）
- 2026-09-17 21:42：`tasks` / `task-summary`（任务列表存储缓存）
- 2026-09-18 21:32：`dreaming-phases` / `memory-core-host-engine-sessions`（dreaming 会话摄入）
- 2026-09-20：dreaming 通过配置开关关闭（配置层，不是代码）
- 2026-09-22 22:16：`builtin-openclaw`、`dispatch-from-config`、`openclaw-tools`、`question`（飞书密钥卡片），`realtime-session-harness`、`talk`（小何语音、owner-terminal）
- 2026-09-23 01:35–01:55：`control-ui` 与火山 RTC 前端资产（体检过程中被原地修改）
- 2026-09-23 08:24：飞书插件 `monitor.account`（密钥卡片，改在 `/opt/openclaw-experiments/worker-visible-progress-v2026.9.1-20260909/feishu`）
- 2026-09-23 ~ 09-24：`/vcc`（Claude Code harness）、飞书过程可见白名单、飞书模型切换权限（配置 + 代码，来源分支见 PR #60 及 `e9411ae`）

## v2026.9.1-db91.6

最早的一次存档（2026-09-23，仅 core，基准是 V 上被改过的原版目录），用于体检，已被上面 `feishu-model-20260924` 的完整存档取代。
