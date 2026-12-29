# Codex 共享容量与已结算绑定退役

对应 [openclaw-versa #17](https://github.com/vegekyd-sys/openclaw-versa/pull/17)，源码 `9f87718193dd2e17eeb2d5b96cfef6d8c733b735`。基于 voice-session-model-1226-v2，保留 #707 的 plugin run 清理，未改 Workboard 调度、Worker 和数据库结构。

## 重建与隔离验证

在平台任务 worktree 执行。CAPACITY_VERSA 指定上述源码，CAPACITY_CODEX 指向 voice-session-model-20261226.codex 的 captured-store dist 目录。生成器校验所有输入 SHA，Node v24.1.0 编译改动函数并使用 DB91.6 既有分块。before 下的只读模块是该版原字节。

```sh
node lab/patch-codex-capacity.mjs "$CAPACITY_VERSA" "$CAPACITY_CODEX"
node --test lab/patch-codex-capacity.test.mjs lab/shared/files.test.mjs
node lab/candidate/codex-capacity/plan.mjs test > "$TMPDIR/quota-test.json"
node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner "$OWNER" --plan "$TMPDIR/quota-test.json"
```

另有 live 模式，仅在已授权真实模型验收时使用。它在临时私有目录建立新配置、独立 SQLite 数据库和 npm 安装记录，加载本次发布字节。只从 VLab 获取 DeepSeek 所需密钥，关闭渠道、定时任务和浏览器。第一次真实请求保存口令，退出该私有 Gateway 后在测试库补齐终态卡片与时间，填至 50,000 行，启动后等待服务自行回收并通过新线程验证原转录。不要把该测试指向共享或生产目录。

## 保护、验证和回退

总额仍为 50,000 行。目录标记给其他写入留 512 行，绑定给进程登记留 16 行。新建检查沿用原写事务和计数。保留原命名空间、主键、doctor、租约、转录、原生线程和历史卡片。后台按 rowid 游标交错处理历史区间，每轮最多读 128 张卡、释放 16 条绑定，高水位另核验至多 8 条目录标记。Agent 只读连接与条件删除遇锁即让路。现存 run、task 或会话关联、身份冲突、活动中、待恢复、租约、代际栅栏和字段证据不足时保留。#707 默认 24 小时仅是下限，task 默认终态保留 7 天。普通聊天、无法与规范键匹配的历史绑定和长期阻塞的卡片不会在此路径退役。

观察 `Codex state retention` 汇总和三个命名空间计数。高位持续无释放时核实保留期、未清理任务、字段匹配和锁冲突。全为受保护数据或持续写入快于安全回收时仍会拒绝新增。跨库无分布式事务，删除前在状态写锁内重新读取卡片、归属、转录索引及绑定原值，重开时以 OpenClaw 转录为准。

只部署 plan 中的六个文件。若同窗有另行批准的产物，组合清单须共同验收。共享 VLab 持租约核对并同步 state/npm 的 Codex 副本，保留前像。生产按同产物流程发布，切换前在各自机器上备份 Codex 行。代码回退同时恢复两侧文件并撤掉新增模块，旧版本可直接读取保留行。代码回退不会自动恢复已释放的映射。确需还原时只考虑仍为空、同会话代、无新租约和栅栏、有额度的原键，禁止整库覆盖。
