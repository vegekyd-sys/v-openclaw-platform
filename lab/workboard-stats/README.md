# Workboard 统计

DB91 的工具和只读 RPC 共用 WorkboardCoreStore.stats。旧路径先装载所有卡及子表，逐卡解码和排序后才返回计数。插件配置 schema 为空，CLI 的 list 和 dispatch 不改变这条路径。列表上限和生命周期巡检的改动均未覆盖统计。

本次移植 [上游 #146237](https://github.com/openclaw/openclaw/commit/7c4ec21c429998538a430670ce3dbf307690b1a1) 的统计部分。DB91 没有上游对应的 Kysely 存储层，沿用本版 SQLite 和 #880 的只读线程、超时及每批 256 行的确认机制。写卡时 board_id 由 cardBoardId 写入，缺省为 default。统计按规范化后的板 ID 绑定查询，未指定时覆盖所有板。归档计入分布与最近更新时间，只有未归档 ready 计入等待时间。对象键顺序可能变化。显式 cardIds 和无聚合接口的存储沿用 list。没有调整删板、调度、权限或表结构。

## 复验

- 在配套源码工作区用 Node 22.23.1 运行 `node scripts/run-vitest.mjs extensions/workboard/`。
- 在平台根目录用 Node 24.1.0 运行 `node lab/workboard-stats/build.mjs /path/to/source-worktree`。生成器核对三个原始散列并转译本次变动，保留 DB91 其他补丁。按源码提交更新 release/source-map.json 中的三项映射。
- 用 Node 22.23.1 运行 `node --test lab/workboard-stats/index.test.mjs lab/workboard-sweep-io/index.test.mjs` 和 `node scripts/check-source-map.mjs --report`。
- 运行 `node /Users/tianyicai/vlab-dev/lab/vlab.mjs candidate --repo "$PWD" --owner "$CODEX_THREAD_ID" --plan "$PWD/lab/workboard-stats/candidate.json"`。计划不取数据库。测试进程清空继承环境，用私有 HOME、空配置及合成库，在进程内注册真实插件，使用模拟宿主，不启动 Gateway 或渠道。

先比较九组小板请求，再给其他板增加 8,000 张各含 16 KiB 正文的卡。对照旧版和候选在同一库上的结果及 5 ms 定时器最大间隔。旧版和候选顺序固定，耗时受页缓存影响。另验证只读权限声明、工具工作区守卫、事件表缺失、查询失败及巡检兼容。数字仅适用于该合成场景。

## 风险和回退

全板分组仍需扫描，磁盘竞争、WAL 保留和高基数分组仍可能增加成本。同一存储一次只执行一个统计查询，并发请求会排队。错误或超时返回失败，不在主线程重读。巡检开关仅影响巡检。若后续获批发布，应把 release.json 的三个文件作为同一单元，出现异常时按标准流程一并恢复至 before 散列，保留库和配置。旧版将恢复整板读取风险。
