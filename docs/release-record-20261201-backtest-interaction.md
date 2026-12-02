# 发布记录：回测确认复用与同步等待交互修复，2026-12-01 19:57

owner 明确要求「部署」。本次把 111 真实回测暴露的三类问题上线：数据近似重复确认、模型提前结束并让用户转述结果、同一回合重复启动同协议回测；同时让终态 IM 与对话内同步等待并存。无数据库结构变更、无数据迁移、无 Portal 协议变更。

## 内容

- 同一 user/project/instance、同一冻结协议、同一组近似代码的已确认许可跨会话和运行复用；只复用 `dataPolicy`，不带历史窗口、账户或判断。每次仍做数据准入，新近似代码仍需确认，显式 strict 不复用许可。
- `backtest.run.get` 在交互回合有界同步等待本地终态（默认/单次上限 120 秒，超时继续等），成功后直接给出 XLSX 发布 `next`；等待可响应 abort，停止等待不取消后台运行。首个真实工具调用解除首字看门狗，避免长等待被 45 秒首字超时掐断。
- 同一 Agent 回合同协议已有非终态运行时，重复启动返回原运行，防止模型参数漂移造成第二笔回测。
- 终态通知不再因活动轮抑制；对话内汇报和 IM 可以并存，仍由 `backtest:terminal:{runId}` 保证一条运行只入队一次。

## 发布树与发布方式

- 基线：本地 `main` `e669c043afc1be95093c9198e92758769698fd6b`；生产当前副本 + 本次 17 个文件（3 份文档、9 个运行时代码文件、5 个测试文件）。工作树里用户未提交的周报 WIP、文档和原型均未带入。
- 预演 quick-check：恰好 17 个修改、0 个删除；没有用 rsync `-c`。
- 因上述未提交用户文件，未走要求全干净的 `release:snapshot` 包装器；使用 `scripts/deploy-volcano.sh` 原样副本并增加与 T-832 相同的 8 条生产目录/本地产物排除。服务器端 `npm install && npm run build`、Portal `next build`、PM2 重启。
- `.deploy/release.json`：`20261201T115500Z-e669c043`，`installedAt=2026-12-01T11:57:07Z`。该 commit 是发布基线，17 文件为已验证的未提交增量，并非声称增量已包含在该 Git commit 中。

## 验证

发布前：

- 全量 924 项测试通过，boundary 8/8，`check:agent-context`、TypeScript build、`git diff --check` 通过。
- 真实 QSSE/Qlib `smoke:backtest` 20/20，通过 Invest → HTTP MCP → QSSE → Qlib 的合成隔离链路。
- 隔离真实模型在明确沿用已确认协议的回放中复用近似许可，同回合一笔运行到 `degraded` 后发布 XLSX，并入队一条终态通知。另一次未明确要求沿用协议的回放中模型重新起草，模型随机性仍需保留观察。
- 生产预检：runtime/Portal 健康，可用内存约 4.2G，无活动对话、无未完成回测，无近期调度命中。既有回测通知 retry 保留，不清理、不重发。

发布后（19:57–19:58 CST）：

- `.env` SHA256 与发布前一致；数据库、Workspace、reviews、`.state` 未改。
- runtime `/health` 200；Portal `/api/health`、`/login` 和登录页哈希静态资源均 200；PM2 两进程 online，无 `CODEX_` 覆盖。
- 服务器 `smoke:mcp-service-tools` 通过（tools=81）；编译产物包含 `waitForBacktestRunTerminal`、近似许可复用、单回合防重跑和首字看门狗修复。
- 对既有 `degraded` 运行做只读 `backtest.run.get(waitForTerminal:true)`：立即返回 `waitTimedOut:false`，并给出 `backtest.result.publish` 的 `next`。未新跑生产回测、未发送测试消息。
- 微信 3 个项目 listener 均恢复并从既有 sync buf 续传；重启后 `app.log` ERROR/ENOENT/scope fallback 为 0。
- QSSE 三个进程未重启、未改代码。

## 停机与回滚

- Portal 构建和 runtime 重启窗口约 19:55–19:57 CST（部署脚本总耗时约 94 秒）。
- 回滚代码备份：服务器 `.deploy/pre-backtest-interaction-20261201T115459Z-code.tar.gz`；Portal 旧 `.next` 由部署脚本保留在 `.deploy/portal-previous-*`。恢复代码后 `pm2 restart invest-agent-mastra mastra-portal`，无需也不应回滚数据库或 Workspace。
- `.env` 一致性证据：`.deploy/pre-backtest-interaction-20261201T115459Z-env.sha256`。

## 遗留

- 真实微信投递仍返回 `ret=-2 prepare failed`。发布后的既有通知继续 retry，说明本次修复的是通知触发/入队语义，不是微信通道故障；队列闭合不等于送达，需按推送诊断链单独处理。
- 未在生产上自然语言新跑一笔完整回测；生产新代码做了只读终态调用验收，完整真实模型链路在本地隔离环境通过。自然表达下模型仍可能重新起草协议，不能承诺所有措辞都稳定复用。
