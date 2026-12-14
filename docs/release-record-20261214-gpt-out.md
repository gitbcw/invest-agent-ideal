# 发布记录：GPT 系列出链与默认模型切换（2026-12-14）

## 背景

12-13 发布 `20261213T143928Z-6a9f9ad5` 验收后本身无回归。12-14 09:00 起生产网关对 `deepseek-flash` 返回 `insufficient_balance_error`，Agent 运行连续失败（当天 14 条），每次失败后有微信推送记录。原因上游账户余额耗尽，与 12-13 发布无关。备用 `gpt-6-luna` 的探针自 12-13 发布起持续 404（网关对当前 key 的分组返回 `model_not_found`），没有兜底能力。owner 充值后 `deepseek-flash` 恢复 200，`gpt-5.6-terra` 仍 402；owner 裁决 GPT 系列用不了就不用。

## 发布内容

- 发布 ID：`20261214T114712Z-8eac8a22`；commit `8eac8a22180dab6c00c60fb0d09cd32de39e6fbc`，来源为已推送 GitHub 的本地 `main`。
- 模式：正式全量快照 `release:snapshot create` → `release:deploy`；发布时间约 19:49（UTC+8）。
- 内容：`gpt-6-luna` 双链移除、选择器出册并加入停用名单（计价条目保留）；本地开发默认模型改为 `deepseek-flash`；模型路由测试对齐新链位，新增「代码默认模型不得为停用模型或 GPT」守卫。
- 普通代码发布：生产 SQLite、真实 Workspace、`reviews/`、`.state/` 与微信状态未动。

## 生产 `.env` 变更（owner 当次授权）

- `MASTRA_DEFAULT_MODEL`：`gpt-5.6-terra`（已在停用名单）→ `deepseek-flash`，仅第 24 行；其余内容与备份逐字节一致，mode 仍为 600（size 2103 → 2104）。
- 备份：服务器 `~/invest-agent-env-backups/env-20261214-194737.bak`（mode 600）。
- 回滚该行：用备份覆盖回 `.env` 后重启 `invest-agent-mastra`。

## 发布前

- 快照内 `npm run verify` 全绿：后端 1007、Portal 134，0 失败；静态约束与构建通过。
- 生产只读预检：`/health` ok，无在途任务。

## 发布后验收

- `node scripts/volcano-acceptance.mjs --json=true --since=2026-12-14T11:49:00Z`：8/8 pass。启动约 26 分钟后 `--fast` 复验 7 pass / 1 skip（service smoke）。
- PM2：两进程 online，发布后未再重启。
- Portal：`/api/health`、`/login`、哈希静态资源均 200；6 个 Portal connector registered；3 个微信 monitor started；QQ gateway 就绪。
- service tools smoke pass，tools=68；活动 push job = 0。
- 发布后 app.log：0 ERROR、0 `Agent 运行失败`。
- `.env`：size=2104，mode=600；未输出任何值。

模型相关实测：

- 新进程未再探测 GPT；`gpt-6-luna` 404 告警不再出现。
- 19:50:51 日志 `模型恢复 model=deepseek-flash（缓刑期内连续 2 次好证据）`：发生在验收冒烟期间，即新进程内两次真实模型调用成功。
- 从生产主机直连网关：`deepseek-flash` 200；`gpt-5.6-terra` 402 `insufficient_user_quota`；`gpt-6-luna` 404 `model_not_found`。

未做与未观测：

- 发布后 26 分钟内没有定时任务触发，完整自动化任务从执行到送达的结果未观测。
- 未向真实用户发送测试消息，未用真实账号做生产浏览器操作。
- 未标记 known-good。

## 回滚

上一个 known-good：`20261213T143928Z-6a9f9ad5`。

```bash
npm run release:rollback -- 20261213T143928Z-6a9f9ad5 --confirm=rollback-code-v1
```

回滚只处理代码。回滚后 `.env` 的默认模型仍是 `deepseek-flash`，代码侧旧版自动链含 `gpt-6-luna`，但它过不了探针门禁，不会被路由到。

## 后续观察

1. 自动链只剩 `deepseek-flash` 单模型，它不健康时没有兜底；下一个自然交易日观察定时任务与真实回复。
2. 网关余额不足没有前置告警，今天是从用户侧失败推送才发现的；是否加余额或 402 的主动告警待 owner 决定。
