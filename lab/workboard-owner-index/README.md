# Workboard 派单候选卡索引（离线迁移草案）

范围仅为已有 Workboard SQLite 库。合入本目录不会安装索引，不改 Gateway、官方插件、夜班、启动流程或派单规则。空库重建时不会自动恢复此索引。数据库迁移需要单独安排和验收。

## 依据

12 月 29 日一次原生派单 RPC 耗时 51.823 秒。记录派单到生成 running 事件时间相隔 33.732 秒。随后同步认领事务内耗时 16.901 秒，计时起点在 BEGIN 成功后，终点在 COMMIT 前。没有逐条 SQL 计时，不能把整个请求都归给扫描。另一次更早的事件循环空白未定因。

线上文件与仓库以下产物 SHA-256 一致。

- `lab/release-files/gateway-freeze-20261215/runtime-api-1CCazqtv.js` 第 3826 行在派单前读取可能占用名额的卡。
- `lab/release-files/workboard-list-page/sqlite-store-CH-caj1l.js` 第 1094、965 行分别在预选和认领事务内读取候选卡。原计划前者遍历 lifecycle_link 索引并回表，后者扫描卡表。#625 的看板聚合与生命周期索引均已存在。

现用版本插件配置没有索引选项，CLI 没有相应迁移命令。复用 `patch-workboard-dispatch-slots.mjs` 的条件，SQLite 只索引符合条件的行，顺序为 created_at、id。时间相关的过期判断、上限和并发复核仍在原处。没有修改 dist 或源码映射。离线建索引避免 Gateway 首次打开数据库时同步执行一次全表扫描。

## 隔离验证

在仓库根目录用 Node 22.23.1 运行。旧测试依赖 captured-store 的 release-batch-20261009，按 docs/release-captured-store.md 准备。

```sh
BENCH_OWNER_INDEX=1 node --test --test-concurrency=1 lab/workboard-owner-index/index.test.mjs lab/workboard-dispatch-slots.test.mjs lab/patch-workboard-hotpath-index.test.mjs lab/workboard-sweep-worker-timeout.test.mjs
```

使用临时 WAL 数据库和已发布的 Store 方法。测试替代外围连接、事务计时和基础类型检查。包含有序候选集合、排除自身、归档切换、同名错误、36 张占满、第二个连接持写锁、成功认领、旧版本冲突和回滚。可选基准使用 6 万张合成历史卡，其中 30 张运行中，另加一张目标卡。每段 5 次，单机中位数如下，单位毫秒。

| 阶段 | 预选 SQL | 认领 SQL | 事务体含认领 SQL | 两方法总耗时 |
| --- | ---: | ---: | ---: | ---: |
| 原库 | 90.92 | 77.25 | 79.25 | 170.01 |
| 加索引 | 0.18 | 0.09 | 1.61 | 4.09 |
| 撤回 | 59.86 | 57.03 | 61.25 | 127.67 |

本机数据只验证机制。没有模拟云盘冷读、完整生产子表或并发业务，建索引耗时和线上收益均需另验。

## 后续验证和回退

1. 先在隔离副本上核实当前两个 SQL、表结构、已有索引、计划及可用磁盘。确认没有同名索引，记录原始 schema 和可恢复备份。旧库或上游版本变更需重新评估。
2. 在批准的离线窗口，无其他写入者时，以库属主执行 add.sql。创建期间会读取全部卡表、占用写锁、使用临时磁盘。遇到冲突、空间不足或错误即停止。没有后台重试或自动执行。
3. 比对两个查询的 EXPLAIN QUERY PLAN，均应出现 workboard_cards_owner_slots_v1。隔离副本还应比对查询结果、启动与生命周期巡检、认领冲突、写入耗时及回滚。后续实流量比较派单、心跳和飞书端到端记录。
4. 需要撤回时先核对 sqlite_schema 中的索引定义和本次安装记录。仅在已确认属于本次迁移的库上，于离线窗口执行 rollback.sql，复查原计划。未改业务行。
