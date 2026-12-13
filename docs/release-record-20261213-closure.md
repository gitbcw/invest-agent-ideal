# 发布记录：代码治理与可靠性收口上线（2026-12-13）

## 发布内容

- 发布 ID：`20261213T143928Z-6a9f9ad5`；commit `6a9f9ad58d51a43dacb84ad5cc82f5e54192d00a`，来源为已推送 GitHub 的本地 `main`。
- 模式：正式全量快照 `release:snapshot create` → `release:deploy`；发布时间约 22:39–22:42（UTC+8）。
- 内容：业务瘦身、代码治理第 1–4 层、界面缺陷修复、确认门与挂起投递生命周期、初始化向导持仓持久化、真实运行时验收，以及本地开发腾讯云网关默认值。明细见 [系统改进记录](quality/system-improvement-2026-12-13.md)。
- 普通代码发布：生产 `.env`、SQLite、真实 Workspace、`reviews/`、`.state/` 与微信状态不作替换。

## 发布前

- 双轴发布审查的硬问题已关闭；`git diff --check main...HEAD` 通过。
- 最终 `npm run verify`：后端 1006、Portal 134、boundary 8，静态约束和构建全绿。
- 真实隔离向导 5/5、真实生产镜像 9/9；生产灾备副本初始化 `quick_check=ok`，源快照 digest 前后一致。
- 生产只读预检：两个 PM2 进程 online，`quick_check=ok`，在途 automation run 0；发布前 awaiting_user 15。
- Workspace 备份：`2026-12-13T223928+0800`，files=1516，size=262496 KiB。
- 用户周报改动在快照创建期间临时 stash、完成后立即 pop 恢复，未进入提交或发布包。

## 发布后验收

`node scripts/volcano-acceptance.mjs --json=true`：**8/8 pass，0 fail / 0 warn / 0 manual**。

| 项 | 结果 |
| --- | --- |
| runtime health | pass |
| PM2 | 两进程 online；runtime ↺180、Portal ↺32 |
| Portal | `/api/health`、`/login`、哈希静态资源均 200 |
| service tools | smoke pass，tools=68 |
| Mastra projects | 6 个项目目录 |
| 活动 push job | 0 |
| 新进程日志 | app.log 无新增 ERROR，error 流无新增行 |
| `.env` | 存在，size=2103、mode=600；未输出任何值 |

快速复验在启动约 3 分钟后再次通过（7 pass，service smoke 因 `--fast` 跳过）。

其他生产事实：

- `.deploy/release.json` 已指向本次 release 和 commit；runtime 与 Portal 公网 health 均 200。
- 6 个 Portal connector 全部 registered；3 个微信 monitor started；QQ gateway 就绪。
- PM2 无 `MASTRA_GATEWAY_BASE_URL` / `MASTRA_DEFAULT_MODEL` 旧覆盖，模型配置继续由生产 `.env` 提供。
- 启动 90 秒后的真实模型探针：`deepseek-flash ok=true latency=281ms`，主模型健康。
- `gpt-6-luna` 探针仍为 404；该签名在发布前已每小时重复出现，是既有备用模型问题，不是本次回归。
- 新过期清算实际生效：启动首轮终结 14 条 `expired_while_awaiting_user`；发布后 awaiting_user=1（仍未过期），已到期的 awaiting=0，外部 sender 未因此调用。
- 发布后 runtime `quick_check=ok`，在途 automation run=0。

未做：未向真实用户发送测试微信/QQ，未使用真实用户账号做生产浏览器操作，未触发完整交易日工作流。

## known-good 与回滚

本次发布已完成全量验收并标记 **known-good**：`20261213T143928Z-6a9f9ad5`。

如需代码回滚，使用上一个保留的 known-good：

```bash
npm run release:rollback -- 20261205T112552Z-d64db792 --confirm=rollback-code-v1
```

回滚只处理代码，不回滚或覆盖数据库、Workspace、`.env` 与通道状态。

## 后续观察

1. 下一自然交易日观察定时任务、真实回复和最终送达，不把本次 smoke 当成全部业务场景验收。
2. `gpt-6-luna` 404 继续按既有备用模型问题处理；DeepSeek 主链本次已实测健康。
3. 运行继续会话此前一次 404 在本地最终 9/9 中未复发，保留观察，不宣称根因已修。
