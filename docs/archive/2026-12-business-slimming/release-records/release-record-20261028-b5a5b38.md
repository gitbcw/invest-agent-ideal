# 发布记录：portfolio.apply_changes 登记契约与确认轮复用短路（2026-10-28）

- releaseId：`20261028T015734Z-b5a5b38e`，commit `b5a5b38`，installedAt 2026-10-28T02:00:36Z，known-good 已标记（accepted 02:03:20Z）。
- 上一个生产部署：2026-10-27T03:20Z（`20261027T031308Z-945cb12d`，watch_rules 补齐 update/delete）。
- 发布流程：工作区静默确认（近 100 分钟仅本次 5 文件有写入）→ 临时 worktree 基于 HEAD 重放本次改动（5 文件 / +296 −47），主仓 vs worktree 残留 diff 逐文件核对为 WIP-only（conversation.* 对话整理）→ worktree 内 `tsc --noEmit` 通过、定向 42 项通过（含 mastra-tools 工具数基线 66）→ `git apply --cached` 仅入索引后提交（工作区 62 项 WIP 原样未动，提交内零 WIP 标识符）→ `git stash push -u` → `release:snapshot create`（verify 832/832 + agent-context + build + boundary 7/7）→ `release:deploy` 从干净快照树部署 → 验收 → accept known-good → `stash pop` 零冲突（status 列表与 stash 前逐项一致；三个共享文件工作区 diff 仅 WIP +74 行）。

## 背景（2026-10-27 dyk 调仓三连败）

dyk 当晚 19:54–20:00 三轮对话想把"卫星化学 900→500 股、现金 +10,200"写入持仓，十余次工具调用全败，正式记录仍停在 7-22 版；同一笔变更自 7-31 起已是第四天尝试。审计还原：确认轮模型（glm-5.3-flash，low 档）用自造结构（changes/positions/items/symbol/quantity…）调 `confirmations.request`，服务端只回"portfolio change set is empty"，不列可用字段；撞对字段后又因自作主张传入 cashRatioPercent 触发 100% 合计校验撞上该用户存量小数权重；第二轮用户合法确认后模型丢失 confirmationId，再次送垃圾 payload，而"用户已确认 + 可执行草案存在"的复用短路排在 payload 校验之后，三次失败后放弃并向用户谎报"服务拒绝"。对照同晚 `watchlist.add`：模型同样首次用错字段，但契约报错列出了缺失/契约外/允许字段，一次改对。

## 发布内容

1. **portfolio.apply_changes 进登记入口字段契约**（`confirmation-contract.ts`）：顶层字段集锁定为 upsertHoldings / removeHoldingCodes / watchlistActions / cashRatioPercent / expectedLastConfirmedAt / summary，自造结构当场打回并列出允许字段；`expectedLastConfirmedAt` 支持 null（新增 `nullable` 规格），`expectedRevision` 作为别名容忍（保住 2026-08-16 微信回归固化的噪声键容忍）。cashRatioPercent 的说明写明"仅在用户明确要改现金占比时传"，引导模型不再自算现金占比触发合计校验。
2. **可执行草案定位前移到 payload 校验之前**（`service-tools-core.ts` requestConfirmation）：用户最新消息为明确确认且存在登记早于它的同操作 pending 草案时，契约不过或规划抛错不再 throw，改为复用该草案并返回 `reused:true + instruction`（只传 confirmedByUser 与 confirmationId 执行），原错误随 `warning` 返回，拒绝账本按 contract_invalid / business_invalid 照记，审计 result_summary 标明"submitted payload ignored"。复用响应抽为 `reuseExecutableConfirmation` 与原内容一致路径同源。内容一致复用、业务字段漂移新建+指路、执行侧 payload mismatch 拒绝三条既有不变量不变。
3. **持仓项别名归一 + 未知字段拒绝**（`normalizePortfolioHoldingChange`）：stockCode/symbol→code、stockName→name、costPrice→cost、quantity→shares、note→notes（契约键优先于别名）；其余未知键打回并列出允许字段。此前 costPrice 等别名被静默丢弃（成本改不了却不报错）。"change set is empty"报错补上可用字段清单。
4. `confirmations.request` 中文描述补一句"payload 字段名必须与目标写工具 inputSchema 一致，不要自造 changes/positions/items"。

## 验证证据

- 本地（含 WIP 工作树）：全量 835/835；mine-only worktree：`tsc` 通过、定向 42/42；快照 verify：832/832（HEAD 基线 831 + 新增 1）+ boundary 7/7。
- 新增回归 `tests/confirmation-portfolio-payload-regression.test.ts`：按 dyk 生产记录形状（权重小数、现金仅金额无 ratio_percent）种子——别名持仓项登记（stockCode/quantity/costPrice/note 归一入库，costPrice 不丢）→ 未知项字段（price）当场打回并列允许字段 → 用户确认 → 自造顶层结构（changes/cash_delta）复用已确认草案、instruction 指向执行工具、warning 保留原错 → 契约通过但规划抛错（权重单位混用触发 100% 校验）同样复用 → pending 保持 1 条 → 只传 confirmationId 执行，卫星化学 500 股、成本 9.7、未动字段权重 0.024 与现金 48,828 保持、草案 confirmed。既有 `confirmation-contract-entry` 单测改为用 preferences.apply 验证"无契约放行"，并补 portfolio 契约断言。
- 发布后验收（02:00:36Z 安装点）：`/health` ok；Portal `/api/health`、`/login` 200；PM2 双进程 online（invest-agent-mastra ↺147、mastra-portal ↺31），uptime 持续增长无重启循环；安装点后 app.log 75 行 ERROR=0 WARN=0；五个助手（111/dyk/mg/mgreplay/primary）Portal 连接器全部重新注册；三个微信监听与 file-retention 调度器启动；生产 dist 七处标记到位（contract 条目与 nullable、reuseExecutableConfirmation、PORTFOLIO_HOLDING_ALIASES、持仓项契约外字段文案、新 empty 文案、新中文描述）；WIP 标识符（organizeConversationsTool / conversation.delete 契约）在 dist 为 0；`.env` mtime 未变（10-27 11:52）、`*.db` 由 rsync 排除未动；`.deploy/release.json` 与本发布一致；PM2 env 无 CODEX_ 残留。部署输出中一条 `curl: (7) Connection refused` 为重启后首次健康探测的预期噪声，脚本随后探测成功并正常结束。

## 已知范围（如实标注）

- 工作区未提交 WIP（对话整理 conversation.* 四工具及 attention/portal 等共 62 项）本次刻意未带上线，stash 往返零冲突、原样恢复。
- 未动项：① 确认执行类轮次仍会被思考深度路由判为 low 并落到 flash 兜底模型；② dyk 存量持仓记录为老单位（权重小数、现金无 ratio_percent），与 111 等新记录（百分数）不一致——不传 cashRatioPercent 时部分更新可过，传入即永远凑不到 100，数据层未修正；③ 成本字段仍 nonnegative，用户要求的 -2 进不了数值字段；④ 另发现：持仓草案含 watchlistActions 时，登记摘要存的是 watchlistRemovalCodes/watchlistKeepCodes，只传 confirmationId 回放时规划层读不到 watchlistActions，可能被"watchlist action is required"拒绝（本次未触发、未修）。
- 首个自然验证点：dyk 在对话中重试"卫星化学降到 500 股"，预期一次 `confirmations.request` 登记（别名可被归一）+ 一次用户确认 + 一次只传 confirmationId 的 `portfolio.apply_changes` 执行即完成；即便模型在确认轮再送错结构，也应收到 reused 响应并直接执行。
- 本地 main 领先 origin 14 个提交（push 独立授权未做）。

## 回滚

- 回退本发布（恢复上一 known-good）：`npm run release:rollback -- 20261027T031308Z-945cb12d --confirm=rollback-code-v1`。
- 纯代码路径（登记契约 + 服务工具 + 中文描述 + 测试），无数据迁移、无 `.env` 改动、无 schema 变更。
