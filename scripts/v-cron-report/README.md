# 成片分发日报的发送回执检查

仅供每天 08:45（上海时间）的单群成片分发日报使用。任务已使用独立会话、原生 message 工具和 delivery.mode=none。一次工具调用成功后，Worker 的流事件确认超时仍可能让整轮进入重试。两次生成的正文和 runId 都会变化，单次调用的幂等键无法跨轮复用。

## 判断方式

原生 cron trigger 在启动任务前调用一次只读脚本。脚本只查当前任务、上海当日的 session_windows 和 transcript_events，按工具调用 ID 关联发往指定群的日报与飞书原生回执。它不请求飞书、不发送消息、不写新的去重数据库。不会用上次任务的成功状态替代投递回执。模型执行前失败仍可重试。

- 没有匹配的发送尝试时允许任务执行。
- 有匹配的可见消息 ID、目标、发送日期和标题，且同步结果明确没有素材更新时，返回 fire=false。此前已成功的日报不再发送。
- 有日报回执但另有素材提醒或无法判断是否需要提醒时，触发器报错，运营需核对提醒是否已发。回执不完整、读取失败、超过读取上限时也需复核。不会自动补发。上限为 12 个窗口，每窗口 160 条、每条 256 Ki 字符。只读查询有时间限制。

限制为串行重试。并发任务、未持久化或已删除的记录、跨日重试、未走 message 的发送和改名后的日报不在保证范围内。同日强制重跑也会触发检查。上线前应验证当前任务仍使用原来的标题模板、群和同步输出。触发器只能控制是否重跑，不能消除 Gateway 停顿。

## 验证和接入

本地运行 `python3 -B scripts/v-cron-report/test_guard.py`。独立 Candidate 使用 `lab/cron-report-guard.candidate.json`。仅用合成数据库和原生触发器，不运行日报，不发消息。

本 PR 不会自动安装。获批后在 VLab 用同名测试任务先核对 exec 路径和文件权限，再经既有发布流程安装只读的 `/opt/v-cron-report/guard.py`。运行账号须为该实例的服务用户，HOME 下的 `.openclaw` 须指向该实例状态目录。由操作人在目标机确认任务 ID、目标群 ID、配置版本和原先没有 trigger，保存原定义。生成条件脚本时仅在目标机提供 ID。

```sh
python3 -I -B /opt/v-cron-report/guard.py "$JOB_ID" "$CHAT_ID" --render > "$PRIVATE_DIR/report-trigger.js"
openclaw cron edit "$JOB_ID" --trigger-script "$PRIVATE_DIR/report-trigger.js"
```

回读定义确认仅新增 trigger，核对下一次自然执行和消息回执。不要手动强制执行生产日报。回滚时先确认 trigger 仍与本次安装一致，再运行 `openclaw cron edit "$JOB_ID" --clear-trigger`。不修改其他任务或全局重试策略。
