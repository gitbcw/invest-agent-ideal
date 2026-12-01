# 发布记录：回测终态推送（bd085a4，2026-12-01 10:49 增量部署）

T-826 上线当天下午的增量发布：把上午实现并提交的回测终态推送（`bd085a4`）部署到生产。没有数据库变更，没有新表。

## 内容

- `src/services/backtest-notify.ts`（新）+ `backtest-runs.ts` / `backtest-runner.ts` / `service-tools-core.ts`：回测运行到终态后经既有 push-queue 推微信；幂等一键 `backtest:terminal:{runId}`；发起会话有活动轮（30 分钟内）时抑制；通知失败不反噬收口。`run.start` 返回 note 告知模型。
- 测试与文档：`tests/backtest-notify.test.ts`（6 项）、`tests/helpers/backtest-fixture.ts`、`docs/current-state.md`、本记录。

同批带上了上午部署后写的 `docs/release-record-20261201-eedf809.md`（纯文档）。

## 发布树

生产当前副本（rsync 拉取）+ `bd085a4` 的 8 个文件。预演对账：quick-check 下恰好 8 个变更、删除 0 条。

**踩坑（openrsync）**：本机 `/usr/bin/rsync` 是 openrsync（macOS 15 起替代 GNU rsync），`-c` 校验和模式会对 md5 已一致的文件报出幻觉差异（28 个假 `<fc`），上午的 ugrep 假阴性之外多了一个二进制级陷阱。对账不要用 `-c`，用默认 quick-check，必要时逐文件 md5 仲裁。

走 `scripts/deploy-volcano.sh` 原样副本（与上午同一份，含 8 条额外排除），从发布目录运行；脚本在服务器上 `npm install && npm run build`（dist 服务器侧构建）、重建并重启 Portal、重启 runtime。

## 验证

- 发布前：`npm run verify` 916 项、boundary 8/8、build 通过（`bd085a4` 提交前跑全量）。
- 发布后（10:50–10:51）：runtime `/health` ok；Portal `/api/health` ok；两进程 online；服务器侧构建产物 `dist/services/backtest-notify.js` 存在，`dist/services/backtest-runs.js` 含对它的引用（编译产物带上了新代码）；微信监听 3 个项目恢复；`app.log` 重启后无 ERROR；推送队列 worker 随服务启动（历史 1120 条 sent 正常）。
- 未验证：真实回测跑完后的微信推送内容——需要一次真实运行触发，等 owner 下一次回测（或专门跑一次）确认。上午的体验缺口（模型轮询 ~20 秒就结束回合、结果出来无人通知，owner 等 23 分钟）正是本发布要闭合的场景。

## 回滚

- 服务器 `.deploy/pre-push-20261201-code.tar.gz`（10:49 部署前代码，含 src/dist）：解压覆盖后 `pm2 restart invest-agent-mastra mastra-portal`。
- 或本地 `git revert bd085a4` 后按同路径重新部署。
- 数据库未动；`push_jobs` 里即使已有 `backtest_terminal` job，回滚后队列 worker 不认识该 source 也只是按通用语义投递/过期，无残留依赖。

## 停机

Portal 约 10:49:00–10:50:25（重建 + 重启，约 85 秒）；runtime 10:50:16 重启完成。
