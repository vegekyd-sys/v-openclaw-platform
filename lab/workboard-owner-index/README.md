# Workboard 派单查询索引

适用已核对 9.1 db91.6 的 Workboard WAL 库。独立数据库变更，不替换 dist，不改夜班或 Gateway 配置，不自动安装。若重建库，重新核对版本、表结构和计划。复用了 #864 的候选条件、首个索引及测试，另一个索引解决认领之后的上下文读取。无需另行执行 #864。

- runtime-api-1CCazqtv.js 的 runWorkboardDispatch 每批预选一次，每张卡在 IMMEDIATE 事务复核名额，再调用 buildWorkerContext。sqlite-store-CH-caj1l.js 中前两项原先遍历所有卡。部分索引仅保留原条件的超集，时间、归属和 36 张上限仍按原逻辑复核。
- listRecentDoneCardsForAgent 取第五张的更新时间，再取边界内全部卡。原计划遍历整板已完成卡并临时排序。第二个索引按板、状态、Agent、更新时间和 ID 覆盖第一步，第二步按时间范围取卡。并列保留，原排序、归档语义不变。
- 实际存量库副本上只读结果一致。四条 SQL 总用时原 785.5 ms，只加候选索引 284.2 ms，两项 1.8 ms，撤回 867.4 ms。单次测量仅验证机制。一次直接建第二个索引用了 9.47 s，禁止用裸 SQL 上线。改用内存临时排序、32 MiB 连接缓存和有界事务，在同一副本合计 785 ms，回滚 20 ms。建索引需要读卡表并持写锁，禁止在冷库、内存或 I/O 压力高时运行。

## 验证

从平台仓库根运行。Candidate 只写私有快照，用当前 runtime 认领合成卡、重开库并撤回，不启动真实任务。

```sh
node --test lab/workboard-owner-index/index.test.mjs
node lab/vlab.mjs candidate --repo "$PWD" --owner "$OWNER" --plan "$PWD/lab/workboard-owner-index/candidate.plan.json"
```

## 操作与撤回

先确认授权、共享租约、当前进程和版本，核对运行中代码中的五条查询、已有索引、磁盘、资源、活跃写入。用 SQLite backup 在本机独立路径保存一致性副本并验证可读，保护属主和权限。在独立副本预演，预期所有计划命中、事务用时有余量。核对部署输入三文件 SHA，以库属主在低压力窗口运行一次。

```sh
python3 -B migrate.py apply "$DB" "$BACKUP"
# 仅在需要撤回本次索引时
python3 -B migrate.py rollback "$DB" "$BACKUP"
```

零等锁，事务内核对备份中原有索引、变更后定义和计划。每 500 条虚拟机指令检查 1.5 秒预算，提交前再检查一次，失败整笔回滚。预算不能打断单次系统调用或提交。出现异常先查库中实际定义，禁止循环重试。撤回仅移除匹配本次定义的两个索引，保留其间新增业务数据。不要用旧备份覆盖活库。确认长连接可读写，原生派单、成功收尾、交互回执和 Gateway 事件循环没有回退。以有积压的相近负载时段比较派单 RPC、黄红灯等待占比、冷却、新启动和完成，区分真实探针往返与仅记录较慢调用的服务端耗时。
