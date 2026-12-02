# 发布记录：回测报告改为纯图表视图，2026-12-02 10:40

owner 裁决「回测结果只需要图表，不需要数据表格；近似等各项数据的说明放到图表报告底部」，并明确要求「部署」。

## 内容

- 回测 XLSX 报告在右栏只渲染图表报告：去掉「图表报告 / 数据表格」切换和「完整交易周期盈亏」下的逐笔明细表；完整数据经预览头部的下载取 XLSX。
- 版面自上而下：状态与回测区间 → 指标卡 → 净值/回撤/每日收益/交易周期盈亏 → 「数据口径与说明」（数据近似逐项列代码、影响、补救；指标口径；运行口径；运行信息）。运行号、协议、完成时间从状态头移到说明区。
- 报告接口失败时只给重试与下载指引，不再有表格兜底。
- 随本次发布部署工具自身：`scripts/deploy-volcano.sh` 改为从 `scripts/deploy-excludes.txt` 读取排除清单（单一来源），`deploy-excludes.txt` 首次上生产。路由产物强制检查与 2026-12-01 21:01 恢复时手工带上的一致，本次无变化。

## 发布树与发布方式

- 增量模式（`release:increment`），基线 `main` `e669c043afc1be95093c9198e92758769698fd6b`：生产当前副本 + 已批准 8 个文件（5 个 Portal 源码/测试/验收脚本、1 份文档、部署脚本与排除清单）。工作树里其余未提交内容未带入。
- 预演对账：恰好 8 个传输、0 个删除。
- 排除清单核对：`deploy-excludes.txt` 完整包含旧内联清单 37 条，另加 8 条带前导斜杠的生产目录排除；`tests/workspace-compatibility.test.ts` 6/6。
- `.deploy/release.json`：`20261202T023914Z-cc88d4fa`，`installedAt=2026-12-02T02:40:44Z`。

## 验证

发布前（`apps/portal`）：`npm run typecheck`、`npm test` 97/97、`npm run build`、`git diff --check` 通过；`acceptance:backtest-report-browser` 14/14（脚本同步改为断言无表格视图、说明位于图表之后、运行信息在说明区）；本地镜像用真实 `degraded` 运行核对顶部与底部。未跑根目录 `npm run verify`，本次不改运行时代码。

发布后（10:40–10:42 CST，服务器上手动执行手册第 8 节 1–8 项）：

- runtime `/health` 200；Portal `/api/health`、`/login` 与登录页 4 个哈希静态资源均 200；PM2 `invest-agent-mastra`、`mastra-portal` online，无 `CODEX_` 覆盖。
- 六项必需构建产物齐全（含 `api/artifacts/[artifactId]/route.js` 与 `api/backtest-report/route.js`）；构建 chunk 含「数据口径与说明」，不含旧标签「数据表格」。
- `.env` 修改时间仍为 2026-11-29 19:37、权限 600；数据库、Workspace、reviews、`.state` 未改。
- `smoke:mcp-service-tools` 通过（tools=81）；3 个项目微信 listener 恢复并从既有 sync buf 续传；重启后 runtime 日志 `ERROR` 为 0。
- 活动对话 0、活动 push job 0、非终态回测 0。

## 已知偏差

- 工具自带的远端自动验收未执行：它在服务器上运行 `scripts/volcano-acceptance.mjs`，该脚本尚未发布到生产，导致 `release:increment` 以退出码 1 结束（代码同步、构建、重启均已完成）。验收改为手动执行同一组检查。下次增量发布应把 `scripts/volcano-acceptance.mjs` 列入清单。
- 未在真实用户浏览器里打开生产上的回测报告核对观感，待 owner 确认。

## 停机与回滚

- Portal 构建与 runtime 重启窗口约 10:40:42–10:40:44 CST，位于两个调度命中之间。
- 回滚：把这 8 个文件恢复为发布前版本（Portal 5 个文件回到 `e669c043` 对应内容，`deploy-volcano.sh` 回到 2026-12-01 21:01 的生产副本，删除 `deploy-excludes.txt`）后重建 Portal 并 `pm2 restart invest-agent-mastra mastra-portal`；旧 `.next` 由部署脚本保留在 `.deploy/portal-previous-*`。无需也不应回滚数据库或 Workspace。
