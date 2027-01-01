# 单会话 tasks.list 的扫描分片

DB91 的夜班查询按 sessionKey 取最近 20 条。每扫描 32 条让出一次会把与该会话无关的行也计入等待。若扫描期间登记表变化，原来的版本校验会重新扫描。新逻辑合并连续未命中的分片，最长 1,024 条。只要有候选，继续在下一个 32 条边界让出，即使权限过滤拒绝了该候选。其他查询、排序、权限判断、重试和失败条件不变。

保留原过滤器。taskIdsByRelatedSessionKey 只含 ownerKey 和 childSessionKey，单会话查询还要匹配 requesterSessionKey。上游已移除这套运行时，DB91 仍有调用方。

## 验证

在平台任务目录运行以下命令。VERSA 为 [源码 #26](https://github.com/vegekyd-sys/openclaw-versa/pull/26) 对应目录，OWNER 为当前任务标识。

```sh
node lab/task-page-slices/build.mjs "$VERSA"
node --test lab/task-page-slices/index.test.mjs
node scripts/check-source-map.mjs
for plan in base candidate; do
  node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner "$OWNER" --plan "$PWD/lab/task-page-slices/$plan.json"
done
```

两组分别运行基线和单文件替换后的处理器。测试只使用合成任务。六个并发请求与各自串行结果逐字段比较。第 10 轮起每 128 轮改变无关任务时，预期基线失败，候选能在一次重试后完成。每轮改变时，两组都必须拒绝不稳定结果。基线计划只适用于变更前的 DB91。

## 发布边界

release.json 只描述候选产物，打包时按已批准发布流程绑定当时的基线。原文件摘要必须与 before 一致。若源码合入后 SHA 变化，发布前相应更新 source-map。回滚使用发布流程恢复原文件，无存储或配置变化。重点复核密集请求下其他 RPC 响应、分页一致性、夜班运行结果超时。该改动不覆盖 Gateway 内存增长。
