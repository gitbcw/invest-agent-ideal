# 发布记录：代码治理两轮上线（2026-12-08）

## 发布内容

- 发布 ID：`20261208T031618Z-d6781548`；commit `d678154`（`main`，含 `8bcb3af`）。
- 内容：注释审计与存量清理、死代码删除、ESLint 接入与确定性检查、共 20 余处缺陷修复。
  明细见 [quality/comment-audit-2026-12-08.md](quality/comment-audit-2026-12-08.md)。
- 模式：全量快照（`release:snapshot create` → `release:deploy`），午间休市窗口 11:37–11:39（CST）。
- Workspace 模板无变化。

## 发布前

- 本地 `npm run verify` 通过：后端 1012 例、lint、typecheck、build、边界测试 8 项、三项检查脚本。
- 生产只读检查：runtime `/health` 200，`invest-agent-mastra` 与 `mastra-portal` 在线，活动 push job = 0。
- 生产 Workspace 备份：`2026-12-08T111618+0800`，files=1516，size≈256 MiB。

## 发布后验收

`node scripts/volcano-acceptance.mjs --json=true`：pass 7 / fail 1 / manual 1。

| 项 | 结果 |
|---|---|
| 01 runtime health | pass |
| 02 PM2 online | pass（两个进程 11:38 重启后在线） |
| 03 Portal | pass（`/api/health`、`/login`、静态资源均 200；BUILD_ID 已更新） |
| 04 service-tools smoke | pass（tools=86） |
| 05 workspace preflight | **fail**：`.env` 缺 `WORKSPACE_TEMPLATE_PATH`。存量问题，与本次发布无关，见下 |
| 06 活动 push job | pass（0） |
| 07 日志 | pass（新进程启动以来无新增 ERROR） |
| 08 `.env` | pass |
| 09 只读 ACP 单点验收 | manual，未执行 |

第 05 项的核实：部署不改 `.env`（大小与发布前一致）。`WORKSPACE_ROOT` 目录为空（0 项），真实工作区在
`MASTRA_PROJECTS_ROOT`（6 个项目）——这项预检是为已退役的 Workspace 后端写的，对当前后端是空检查。
处理建议见「后续」。

其他核对：

- `.deploy/release.json` 指向本次 release 与 commit；旧 Portal 构建保留在 `.deploy/portal-previous-20261208T033659Z-2057429`。
- 新进程启动以来 app.log 75 行，6 条 WARN 均为 Portal 重启期间的 connector 重连，无与本次改动相关的告警。
- Portal connector 已注册，QQ gateway 就绪，微信 monitor 已启动（`connected` / `pushReady` 未复核）。
- `scripts/fix-review-delivery.mjs --dry-run`：9 个复盘任务已是 `wechat_summary`，1 个已归档，待修 0 个。
  **生产库未做任何写入。**

未做：Portal 页面（登录、登出跳转、聊天发送、平台后台）没有做浏览器验收。

## 过程中的问题

- 生产机 sshd 在建连阶段约 25% 直接关闭连接（12 次探测失败 3 次），首次创建快照时备份步骤因此中断
  （该步骤只读，无残留）。正式发布通过本机 `ssh` 包装复用一条保活主连接完成，全程未新建连接。

## 回滚

```bash
npm run release:rollback -- 20261205T112552Z-d64db792 --confirm=rollback-code-v1
```

上一个 known-good 发布是 `20261205T112552Z-d64db792`。本次发布尚未标记 known-good（见后续第 1 条）。

## 后续

1. 本次发布是否标记 known-good：第 05 项是过期检查，其余全过，第 09 项未做。
2. `scripts/volcano-acceptance.mjs` 第 05 项应随 Workspace 后端退役一并移除或改为对 `MASTRA_PROJECTS_ROOT` 的检查。
3. 生产机 sshd 建连被随机关闭的原因未查（限速或 MaxStartups）。
4. 生产日志里的存量告警（未处理）：Portal connector socket error、模型探针 402/429、
   `snapshot persist failed: no such table: settings`、`automation delivery status sync failed: AUTOMATION_RUN_NOT_FOUND`。
