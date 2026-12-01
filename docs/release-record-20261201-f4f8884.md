# 发布记录：回测结果可视化（T-832）与复盘页随发布上线（入口隐藏），2026-12-01 12:03

owner 2026-12-01 裁决「部署，复盘页先设置隐藏即可，操盘记录无需可视化」后的发布。一次上线两件事：T-832 回测报告右栏交互图表报告；T-823 复盘页（`105b5f3`，此前三次发布均被排除）随本发布上线但侧栏入口隐藏。无数据库变更、无新表。

## 内容

- `f4f8884` feat: 回测报告右栏交互图表报告（T-832）——运行时 `backtest.report.view` 只读 connector 命令 + `artifact.get` 对回测报告产物附 `backtest` 标记（scope 内按产物反查 `backtest_runs.artifact_id`）；Portal 右栏对回测报告产物默认渲染交互图表报告（指标卡、净值/基准曲线、回撤、每日收益、交易周期），数据全部来自运行终态缓存与 QSSE 不可变结果目录；「数据表格」与下载保留；echarts 懒加载分包。
- `75b9da7` chore(portal): 复盘侧栏入口隐藏——`SHOW_REVIEW_ENTRY=false`，路由与页面照常上线。
- `bcce2d3` docs：user-portal.md Backtest Report View 契约、current-state.md 状态回写。
- 随发布树带上：T-823 复盘页全部代码（`/review` 页、review-table 读模型与三个只读命令、review 组件与测试）与 11-30/12-01 两份此前未同步的发布记录（纯文档）。

## 发布树

`git archive bcce2d3` + 一处还原：`scripts/weekly/weekly-adhoc7.js` 取服务器当前版本（用户未提交的周报 WIP 不随发布，与 eedf809 同一处理）。预演对账（quick-check）：真实内容变更恰好 47 条（NEW 26 + MOD 21 = T-823 文件 + T-832 文件 + 两份发布记录文档），删除 0 条；另有 1343 条 mtime 元数据归一（内容相同）。

走 `scripts/deploy-volcano.sh` 原样副本 + eedf809 同款 8 条额外排除（`/artifacts`、`/.local`、`/.sandbox-profiles`、`/.video_agent`、`/.v2c`、`/apps/portal/.next-dev`、`/docs/weekly/2026-11-*-weekly-*.md`、`/apps/portal/tsconfig.tsbuildinfo`），未经 `release:snapshot` 包装器（工作树有用户未提交的周报 WIP，快照门禁要求全干净；与 T-826 发布同一原因）。脚本副本与发布树留在本机 `manual-releases/20261201-t832.deploy.sh` 与 `manual-releases/20261201-t832/`。

服务器侧 Portal 依赖新装了 `echarts`（T-823 引入，本机 `apps/portal/package.json` 随发布树同步）。

## 验证

- 发布前：运行时 `npm run verify` 918 项 917 过（1 项 portfolio revision 时间戳 flake，隔离重跑 5/5 过，与本改动无关）、boundary 8/8、build、check:agent-context；Portal typecheck、97 项测试、build、`git diff --check`；浏览器验收 13/13（mock，本地）。
- 预检：服务器 12:00 CST（午间休市，无调度命中）、可用内存 4.7G、活跃 push job 0、runtime `/health` ok。
- 发布后（12:03–12:05）：`release.json` = `20261201T041500Z-f4f8884f`；runtime `/health` ok；Portal `/api/health` ok、`/login` 200 且静态资源 200；`dist/portal/connector.js` 含 `backtest.report.view`、`dist/services/backtest-runs.js` 含 `findRunByArtifactId`、`dist/services/review-table.js` 在位；`.next` 新 BUILD_ID，`api/backtest-report` 与 `app/review` 路由产物在位；`smoke:mcp-service-tools` ok（tools=81）；微信 3 个 bot 监听恢复（sync buf 续传）；重启后 `app.log` ERROR 0；PM2 env 无 `CODEX_` 覆盖；`.env` 原样（mtime 仍为 11-29）。
- 边界口径：未登录 `/review` → 307 到 `/login`；未登录 `/api/backtest-report` → 401。
- 生产实况：`backtest_runs` 里已有 owner 今早（10:37 CST 发布）的一笔 degraded 运行且绑定了报告产物——在 Portal 里打开那条会话的报告卡片即可端到端验证新视图（图表数据来自该运行的终态缓存 + QSSE 不可变结果，QSSE 在线 2h+），无需重跑回测。**真实观感待 owner 确认**；复盘入口隐藏同样待 owner 登录后目视确认。

## 停机

Portal 与 runtime 在 12:02–12:03 间重建重启（Portal 构建约 1 分钟，与近几次发布相当）；QSSE 三个进程未动。

## 回滚

- 服务器 `.deploy/pre-t832-20261201T040120Z-code.tar.gz`（部署前 src/dist/package*/apps/portal/src/scripts/weekly）：解压覆盖后 `pm2 restart invest-agent-mastra mastra-portal`。Portal 回滚可直接用 `.deploy/portal-previous-*` 的 `.next`（部署脚本自动保留）。
- 数据库未动；三张 `backtest_*` 表与既有 push_jobs 语义不变。
- 复盘入口如需恢复：`SHOW_REVIEW_ENTRY=true` 重新发布 Portal 即可。

## 遗留与裁决记录

- 操盘记录可视化：owner 2026-12-01 明确「无需可视化」，不再列入路线。
- 复盘页入口隐藏是有意行为；`/review` 直链仍可用（只读派生视图，scope 隔离）。
- T-832 的浏览器验收基于 mock 夹具；生产真实回测的图表观感由 owner 用既有运行确认。
