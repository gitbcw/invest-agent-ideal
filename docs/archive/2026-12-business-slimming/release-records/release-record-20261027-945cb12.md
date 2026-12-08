# 发布记录：watch_rules 补齐 update/delete 服务工具（2026-10-27）

- releaseId：`20261027T031308Z-945cb12d`，commit `945cb12`，installedAt 2026-10-27T03:20:03Z，known-good 已标记（accepted 03:23Z）。
- 上一个生产部署：2026-10-24T02:05Z（`20261024T020404Z-2a10bd22`，T-600 治本）。
- 发布流程：工作区静默确认（90 分钟内写入仅本次改动文件；`logs/`、插件目录为 ignore）→ 在临时 worktree 基于 HEAD 重放本次改动生成 mine-only 补丁（11 文件 / +474 −6，零 WIP 泄漏）→ `git apply --cached` 仅入索引后提交（工作区 62 项 WIP 原样未动）→ `git stash push -u` → `release:snapshot create`（首轮 verify 831 中 2 失败：`tests/mastra-tools.test.ts` 写死 Mastra 工具数 64，同步为 66 后 amend；重跑 verify 831/831 + agent-context + build + boundary 7/7）→ `stash pop`（仅 `tests/mastra-tools.test.ts` 冲突：WIP 侧 68 vs 发布侧 66，按合并树正确值解为 70；其余 tracked 文件逐一与 stash 内容字节一致、untracked 集合一致；pop 自动暂存的 52 项恢复为全未暂存；stash 已 drop）→ `release:deploy` 从干净快照树部署（未夹带任何未提交改动）。

## 发布内容

1. **新增 MCP 服务工具 `watch_rules.update` 与 `watch_rules.delete`**：此前对话 Agent 只有 `watch_rules.create`，规则改/删只有 Portal 巡检页与沙盒 REST 具备（服务层 `updateWatchRule`/`deleteWatchRule` 早已存在），用户要清理 6 条过时规则时 Agent 只能请其手动操作。`update` 可改 params（整体替换）/cooldown/notification/stockName/targetScope/enabled，`enabled=false` 即停用不删除；`delete` 以 `ids` 批量（单次 ≤20），硬删与 Portal 盯盘规则页同语义。
2. **绑定确认流**：两者加入 `confirmations.request` 可确认操作与字段契约；登记期做可执行性预检——update 校验存在性 + 至少一个可更新字段 + 与现有值合并后的完整业务校验，delete 逐 id 校验存在且属当前 scope、>20 条整批打回；`id`/`ids` 在登记与执行两侧归一（字符串 id、乱序/重复 ids 不构成"另一个草案"，不同 id 集合仍拒）。分类 other-write，不进定时授权基线（定时巡检不得自改/清理规则）。
3. 服务层抽出 `validateWatchRuleUpdate` 供 `updateWatchRule` 与草案预检复用；Mastra 面与 MCP stdio 面同源（tool-specs）新增；中文描述、`docs/service-tools-mcp.md` 写工具清单同步。

## 验证证据

- 本地：临时 worktree（HEAD + 本次改动）`tsc --noEmit` 通过、定向 29 项通过；快照流程全量 verify 831/831 + boundary 7/7（首轮暴露工具计数基线 64→66 后修正）。
- 新增端到端测试 `tests/watch-rules-mutation-tools.test.ts`：delete 登记→确认→仅 confirmationId 执行并精确删除登记集合；登记期对不存在/跨用户 id 整批打回且不产生 pending；确认前执行（确认消息早于草案 / 非确认文本）两类拒绝且不写；已消费确认不可重放；乱序+字符串 ids 归一匹配、不同 id 集合 payload mismatch 拒绝且不写。update 停用（enabled:false）与改阈值两轮确认，未提供字段保持原值，无可更新字段/规则不存在/参数非法均在登记期打回。
- 发布后验收（03:20:00Z 重启点）：`/health` ok；Portal `/api/health`、`/login` 200；PM2 双进程 online（invest-agent-mastra ↺144、mastra-portal ↺31）；重启点后 app.log 53 行 ERROR=0 WARN=0；五个助手（111/dyk/mg/mgreplay/primary）Portal 连接器全部重新注册；微信监听与 retention 调度器启动；生产 dist 五处（registry/tool-specs/service-tools-core/confirmation-contract/classification）含新工具、`watch-rules.js` 含 `validateWatchRuleUpdate`；`.deploy/release.json` 与本发布一致；无 CODEX_ 临时 env 残留。重启窗口内旧进程 5 条 connector socket WARN（03:19:50–55Z，Portal 重建期间）为部署期预期噪声，重启后未再出现。

## 已知范围（如实标注）

- 工作区未提交 WIP（对话整理 conversation.* 四工具、attention/portal 等 62 项）本次刻意未带上线；其 `tests/mastra-tools.test.ts`（70）与 `tests/service-tool-grant.test.ts`（含 conversation.*）计数基线已在工作区按合并树同步，随 WIP 一并提交即可。
- `docs/service-tools-mcp.md` 开头 WP6/WP8 段仍写"仅 price_cross 可用"，与当前目录 7 类 active（ma/macd/kdj/rsi/boll/wr 已复活）不符，本次未改。
- 首个自然验证点：用户在对话中让 Agent 清理 6 条过时规则（102/106/101/103/105/104），预期一次 `confirmations.request` 登记 + 一次用户确认 + 一次 `watch_rules.delete` 执行即完成。
- 本地 main 领先 origin 11 个提交（push 独立授权未做）。

## 回滚

- 回退本发布（恢复上一 known-good）：`npm run release:rollback -- 20261024T020404Z-2a10bd22 --confirm=rollback-code-v1`。
- 纯代码路径（服务工具 + 契约 + 测试 + 文档），无数据迁移、无 `.env` 改动、无 schema 变更。
