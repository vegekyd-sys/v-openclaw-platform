# 启动恢复按状态标记的候选优化

源码见 [openclaw-versa #9](https://github.com/vegekyd-sys/openclaw-versa/pull/9)。它基于 #765 对应的 546611196b9，当前 versa/main 尚缺该移植链。合入前需要解决源码集成、独立审查和映射复核。此目录仅供评审和隔离测试。

## 原因与范围

发现 running 行后，markRecoveryStore 通过 applySessionEntryReplacements 按状态读取会话。runPreparedSqliteSessionWrite 在投影之前预热删除操作使用的引用索引。首次打开库时，即使只标记一条，甚至最终零更新，仍会分页遍历全库。

仅精确替换、唯一筛选状态为 running、跳过维护时省去这次预热。精确替换的规范化过程只保留 entry 与 sessionKey，无法删除旧别名。保留写入互斥、范围校验、CAS、事务、完整性检查及真正删除之前和提交锁内的两处预热。未改鉴权、渠道顺序或启动就绪判定。首次删除可能承担原先提前支付的索引构建成本。若以后精确替换引入删除或引用检查，需要重新审视此条件。

## 复核

在平台根目录执行以下命令。生成器先比对 session-delete-stall 及 recovery-alias-narrow 两个输入的完整哈希。任一输入变化均需重新审查。

```sh
node lab/patch-startup-status-prewarm.mjs
node --test lab/startup-status-prewarm.test.mjs lab/session-delete-stall.test.mjs lab/recovery-alias-narrow.test.mjs
node scripts/check-source-map.mjs
```

源码测试用冷连接、32 个无关会话和一个 running 会话，分别检查更新和空更新。原实现解析 36 / 34 次，候选均少于 10 次。平台测试对实际产物执行重建、语法、分支及写入顺序校验。

隔离 A/B 使用相同的启动程序和配置，只有候选加载计划中的两份产物。按 v-scale-session-fixture.mjs 构造约 18,000 行、1,410 MiB 会话内容，再添加一个合成 running 主会话。用单 Worker，禁用渠道和定时任务，私有启动脚本固定为 start 以避免 defer 提前就绪，阻止后续重放。先以活跃持有者启动，正常退出后仅对私有数据库文件请求冷读，再以无持有者重启。两组第二次都有 1/1 完整性凭据复用，都标记一条并回读到 abortedLastRun。两组均到达 outcomes 后的 ready，共享实例未改变。

|阶段，毫秒|对照|候选|
|---|---:|---:|
|首次启动恢复扫描，持有者活跃|3198.4|50.3|
|重启恢复扫描，实际标记|3360.0|112.7|
|重启监听至跳过渠道的日志|5007|1755|

单轮结果，未测真实渠道、回复、并发删除或多库线上耗时。预热按页让出事件循环。这里的收益不能解释整个启动卡顿或连续心跳延迟。不要外推整次 ready 差值。未改变 HTTP 前的旧工作区扫描。

## 回退

未发布时撤回此候选即可。若后续获准发布，按流程整体恢复前一已验收版本，核对两份文件均回到计划的 before 哈希。无需迁移数据库。
