# 恢复记录：Portal 制品 API 路由缺失，2026-12-01 21:01

owner 报告回测完成后打开制品出现：`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`。本次不是回测报告数据或前端 JSON 解析逻辑的问题，而是增量发布漏删了制品 API。

## 定位

- 最新报告为 `art_WYSW28M6a-_oYictQBn-qG_O`，运行 `brun_e2e3fe64-ef77-4e49-bd23-2989c9857cd6` 已是 `degraded` 且产物已发布。
- 用只读测试会话请求 `GET /api/artifacts/art_WYSW28M6a-_oYictQBn-qG_O`，稳定返回 **404、`text/html`、Next 默认 404 页面**，与前端错误完全一致。
- 生产 `apps/portal/src/app/api/artifacts/` 和对应 `.next` 路由均不存在。
- 根因：19:57 手工增量发布树使用裸 `artifacts` 排除，嵌套的 `apps/portal/src/app/api/artifacts/` 也被排除；随后 `deploy-volcano.sh --delete-delay` 将生产制品路由删除。20:45 的二次发布沿用了同一缺树。健康检查和登录页检查未覆盖该目录，因而两次都误判为通过。

## 恢复与防复发

- 用生产当前副本 + 本地完整 `apps/portal/src/app/api/artifacts/` 恢复 7 个路由文件；其它代码不变。预演只新增这 7 个文件。
- 改用原始 `scripts/deploy-volcano.sh` 重建 Portal，未再叠加自定义排除规则。`release.json` 为 `20261201T125935Z-e669c043`。
- `scripts/deploy-volcano.sh` 新增必需构建产物检查：
  - `.next/server/app/api/artifacts/[artifactId]/route.js`
  - `.next/server/app/api/backtest-report/route.js`
  任一路由缺失时部署失败并恢复旧 Portal，不再只看 `/health` 和登录页。
- 操作手册补充：根目录排除必须用 `/artifacts`，禁止裸 `artifacts`；手工预演除文件清单外必须检查制品路由实际存在。
- 回滚备份：`.deploy/pre-artifact-routes-restore-20261201T125934Z-code.tar.gz`；`.env` 一致性证据：`.deploy/pre-artifact-routes-restore-20261201T125934Z-env.sha256`。

## 验收

- 恢复后 `artifact.get` 返回 **200、`application/json`、`ok:true`**，带正确 `backtest` 标记；工作簿包含概览、订单、成交、每日净值、持仓、完整交易周期、未平仓、冻结判断、FIFO 批次配对、数据质量等工作表。
- 同一测试会话 `POST /api/backtest-report` 返回 **200 JSON**，运行状态 `degraded`，summary、orders、fills、positions、nav、closed_trades、open_trades、data_quality、protocol、judgments、preflight 分节齐全。
- Portal `/api/health`、`/login`、哈希静态资源正常；`.env` SHA256 不变；微信 3 个项目 listener 恢复，重启后 ERROR 为 0。
- `tests/workspace-compatibility.test.ts` 的部署契约新增两个路由产物断言并通过，`bash -n scripts/deploy-volcano.sh` 和 `git diff --check` 通过。

## 教训

增量发布不能只靠 quick-check 文件数判断“变更符合预期”。被排除的目录同样要核对，特别是 API 这类一旦缺失就会把 JSON 请求变成 HTML 错误页的路径。后续手工发布记录必须同时列出新增/修改和关键排除项。
