# 业务瘦身清单（2026-12-08）

目的：这个项目在五个半月里经历多次技术迁移与业务变化，很多业务代码已失去意义。在按"代码、静态检查、验证、散文、人工评审"逐层优化之前，先把失去意义的业务整块砍掉，避免把畸形范本用护栏固定下来。

A 档 13 项已全部执行（结果见文末「A 档执行结果」）；B 档逐项裁决，裁决前不动。判断依据是生产库只读统计（仅聚合计数，2026-12-08）、代码调用关系、现行文档裁决。行数是量级估计（含只服务于该项的测试）。

## 生产数据摘要

- 空表 30 张；停更表：`codex_acp_traces`（8-16）、`market_watch_snapshots`（7-31）、`indicator_definitions`（6-22）。
- 近 60 天有调用的服务工具 38 个。读取类占大头：`portfolio.read` 492、`plans.read` 395、`watchlist.read` 354；其次 `research.news_search` 180、`reviews.save` 180、`confirmations.request` 109。
- 近 60 天零调用且非新上线：`method_changes.*`（最后 9-22）、全部对话内 `onboarding.*`（7 月）、`assets.version.commit`（9-16）、`assets.conversation.save`（8-11）、`assets.archive`（8-25）、`watch_rules.list`（7-06）。
- 会话渠道：web 226、微信 17、QQ 1。历史消息含迁移前绝对路径链接的 8 条（共 3185 条）。

## A 档：证据充分，建议直接砍

判断标准：代码层面已死（零调用、入口已不存在、数据表为空且能力已被文档裁决下线），不涉及产品取舍。

| # | 能力 | 约行数 | 证据 | 砍后会失去 |
|---|---|---|---|---|
| A1 | Sandbox HTTP 路由（33 条）、旧复盘上下文预聚合、预案观察条件、指标定义库 | 3700 以上 | 路由在仓库内零调用；sandbox token 在 ACP 退出后无签发方；写入的规则行没有任何巡检读取；`indicator_definitions` 的唯一读取方是同一批的 `plan-conditions.ts` | 无。保留 `reviews.save` 在用的保存段（约 400 行） |
| A2 | 旧持仓/自选/预案后端、旧表 SQLite 分支、空表建表语句 | 约 700 | `portfolio`、`watchlist`、`stock_plans`、`daily_plans`、`method_change_candidates`、`review_viewpoints`、`trade_actions` 表空；现役数据在 Mastra 投影 | 无 |
| A3 | ACP 残留：对话任务台账、observer 路由、codex trace 迁移函数、纯 DB 残留 | 约 750 | `conversation_tasks` 等空表；`codex_acp_traces` 停在换内核前；迁移已完成 | `codex_acp_traces` 1103 行审计数据建议导出后保留表 |
| A4 | Agent Space 无调用方函数：承诺、事实、资产授权、任务运行快照 | 约 600 | 五张表空，导出在 `src` 与 `scripts` 零调用 | 无。`recordRunOutcome`、状态包保留 |
| A5 | 旧 Workspace 兼容检查 | 约 610 | 文档写明兼容窗口 10-13 关闭；`src` 零引用 | 无 |
| A6 | Agent Space W7 导入、`automation.migrate_legacy` 命令 | 约 620 | 导入已完成（生产 6 方法、7 技能）；迁移命令是 105 条 connector 命令里唯一没有 Portal 调用方的 | 无 |
| A7 | 6 个只存在于 stdio 的初始化工具及孤儿服务链 | 700–900 | 分派分支 8-14 已删，调用必报 `Unknown service tool`；调度器每拍空跑 | 无。Portal 向导在用的两段保留 |
| A8 | 上下文包（`buildContextPacket`）、`signal-config.ts`、无调用方的 server 路由 | 约 770 | chat 与盯盘路径都传 `includeContextPacket:false`；`signal-config` 零 importer；`/agent/message`、`/.well-known/agent.json`、`/api/testing/*` 等无调用方 | 两个调试路由只被 `scheduler-push-debug` Skill 的 runbook 使用，需同步改 runbook |
| A9 | Portal 零调用方部分：T-823 的 Portal 侧、协议死类型、按 traceId 拉历史、旧式任务附件读取、CSV 转 XLSX、`dashboard.snapshot`、`connector.unregister`、零引用导出、Docker 部署残留、无人引用脚本 | 约 1100 | 前端与脚本零调用；导出零引用；生产走 PM2 | 旧式任务附件读取随 B6 |
| A10 | 一次性脚本：Mastra 迁移、回填、修复、回放、镜像操作 | 101 个文件，约 1.05 万行 | 头部注释均为一次性；对应迁移已完成 | 无。保留 5 个本地镜像脚本与 `local-mirror-test-playbook` |
| A11 | 测迁移脚本的测试 | 16 个文件，约 2250 行 | 被测脚本归档 | 无 |
| A12 | 历史文档归档：Agent Space 执行包、带日期的评测诊断记录、8–11 月发布记录与周报、验收与执行记录、已被取代的设计稿 | 约 173 个文件，约 1.5 万行 | 内容是历史过程记录，不是现行事实；`docs/README.md` 索引缺 55% 条目 | 无，移入 `docs/archive/` |
| A13 | `prototypes/agent-space-control-plane/`、误跟踪的 `.zcode/plans/` 文件 | 约 1300 | 零引用；git 历史可找回 | 无 |

A 档合计：生产代码与测试约 9000 行，脚本与测试约 1.3 万行，文档约 1.5 万行移出上下文。

## B 档：需要你判断

每项附推荐。

| # | 能力 | 约行数 | 现状 | 推荐 |
|---|---|---|---|---|
| B1 | Agent 自沉淀：经验/工作流候选（`state.candidate.*`）、方法变更提报（`method_changes.*`）、方法工作副本（`assets.working_copy.read`） | 约 2500 | 四张表全空；工具近 60 天零调用；方法变更写的是旧策略投影，已被"我的策略"取代；现行文档写明"不建设自动策略进化" | 砍。连 Portal 的"待确认改进"候选块、9 个方法与技能命令的 Portal 残留一起 |
| B2 | 对话内初始化工具（`onboarding.confirm_portfolio`、`draft.*`） | 约 110 | 最后调用 7 月；Portal 向导是主入口 | 砍工具，保留 Portal 向导；7 个相关测试压成 1 个端到端文件 |
| B3 | T-823 工作簿复盘表读模型（runtime 三个命令加 Portal 侧） | 约 1390 | 文档写"已被 T-837 取代，不要再沿着它打磨"、"保留待退役" | 现在退役 |
| B4 | L2/L3 自定义指标引擎孤岛（复合规则树、脚本指标、告知门） | 约 1800 | 两个 runner 在 `src` 零引用，整条链只剩冒烟脚本；`indicator_definitions` 6-22 后无写入 | 砍。`indicators.ts` 的计算函数被规则巡检使用，必须保留。注意：12-08 的治理刚给告知门接了线并补了测试，会随之作废 |
| B5 | 旧式任务附件分支（`sourceAsset`） | 约 630 | `automation_task_assets` 空表 | runtime 停收后删 |
| B6 | 历史消息里旧报告链接的解析链路 | 约 135 | 生产 3185 条消息里 8 条含迁移前路径 | 砍，这 8 条消息里的链接不再可点 |
| B7 | 对话内表格工作流：`assets.version.commit`、`assets.conversation.save`、`assets.archive` | 约 110 | 近 60 天零调用 | 保留 `version.commit`；`conversation.save` 并入 `artifacts.publish` |
| B8 | 操盘记录（`operation.record/list`） | 约 140 | 12-01 上线，facts 表为空 | 保留，刚上线，观察一个使用周期 |
| B9 | Platform Partner 面 | 约 440（测试与冒烟） | 生产没有 partner 账号 | 保留代码与脱敏测试，归档两个冒烟与浏览器夹具 |
| B10 | `/pwa/mg` 实验页 | 约 1200 | 12-04 的决定，样例数据 | 本轮不动 |
| B11 | `/` 首页与 `/reports`（已隐藏） | 约 590 | 12-05 裁决保留 | 本轮不动 |
| B12 | 文件保留期回填 | 约 1450 | 回填已跑过，但保留期策略未定 | 保留到策略定稿 |
| B13 | 旧 Workspace YAML 后端（`WorkspaceStore` 等） | 约 970 | 11 个在用模块仍依赖 | 本轮不动，单独立项迁到 Mastra 工作区 |
| B14 | `templates/workspace` 里的旧 Python 骨架与 JSONL schema | 约 510 | 无流程引用 | 触及模板红线，逐文件确认后再定 |

## 数据库

代码删除后，生产库需要一次迁移：27 张空表 DROP，`codex_acp_traces`、`market_watch_snapshots`、`indicator_results` 导出后决定去留。这是生产数据操作，执行前需要单独授权并先做库备份。

## 文档同步

- 描述已下线能力的现行文档要改写：`docs/service-tools-mcp.md`（仍写 Codex ACP）、`docs/system-overview.md`（sandbox API、ACP 流程图、legacy 编排开关）、`docs/table-ownership.md`、`docs/composite-indicator-system.md`、`docs/current-state.md` 的 T-823 小节。
- `docs/README.md` 索引：覆盖缺口 55%、12 月新文档未入、混入 16 个归档链接、`agent-space-execution` 状态过时。
- `apps/portal` 内 5 份过期文档（约 680 行）归档，`production-runbook.md` 重写。

## 建议的执行顺序

1. B 档你圈定范围。
2. 按 A1 → A2–A8 → A9 → B 的顺序分批删除，每批跑 `npm run verify`；A1 与 B4 体量最大，各自单独一批。
3. 脚本、测试、文档归档（A10–A13）与 `docs/README.md` 重写。
4. 数据库迁移单独授权后执行。
5. 发布后再进入"代码"那一层：拆 `service-tools-core.ts` 与 `automation-tasks.ts`。瘦身之后这两个文件会小很多，拆分范围要以瘦身后为准。

## A 档执行结果（2026-12-08）

分支 `chore/business-slimming-a`，约 410 个文件，+465 / −35,900 行（下表为各目录合并时的量级）。

| 范围 | 文件 | 增 / 删 |
|---|---|---|
| `src/` | 58 | +70 / −7,888 |
| `apps/portal/src/` | 20 | +4 / −658 |
| `tests/` | 34 | +90 / −2,363 |
| `scripts/` | 74 | +14 / −8,213 |
| `docs/`（181 份移入 `docs/archive/2026-12-business-slimming/`） | 195 | +185 / −15,129 |
| `.codex/skills/`、`prototypes/` | 13 | +4 / −809 |

合并时做的取舍：

- 保留 `/agent/message`、`/.well-known/agent.json`：仓库内没有调用方，但无法排除外部调用方。
- 保留 `/api/chat`、`/api/testing/scheduler/*`：冒烟与 `scheduler-push-debug` 的 runbook 在用。
- 保留 `onboarding.confirm_portfolio` 与三个 `onboarding.draft.*` 读/写草稿工具：Portal 向导在用；对话内的用法归 B2。
- `grantAsset` 保留：生产装配路径（`assembly.ts`）仍读授权表。`listInstalledSkills` 保留：仅测试使用，随 B1 一并处理。
- `agent_space_facts` 的读写保留：操盘记录（B8）在用。
- 平台后台的近 30 份复盘改为直接读 `mastra_review_memory_records`（旧 `daily_plans` 表已删）。
- `smoke:strategy-expansion` 对应的脚本读已删的 `method_change_candidates` 表，现在不可运行，随 B1 裁决。
- `ACTIVE_BACKEND`、`isWorkspaceBackend` 已删，后端只有 Mastra 一条路径。

未执行：生产库迁移（27 张空表 DROP、停更表导出），需单独授权并先备份。`scripts/volcano-acceptance.mjs` 第 05 项（Workspace 预检）仍在，待清理。

## B 档执行记录

### B1 Agent 自沉淀（已执行，分支 `chore/business-slimming-b`）

删除：

- 工具 `state.candidate.propose`、`state.candidate.revise`、`method_changes.propose`、`method_changes.apply`、`assets.working_copy.read`。
- `agent-space/state-portal.ts`、`agent-space/method-working-copies.ts`、`lib/method-change-backend.ts`，`agent-space/state.ts` 的候选创建/批准/修订段，`workspace-store.ts` 的方法变更记录方法，`method_asset_working_copies` 表定义。
- connector 命令 `state.candidates.list/approve/reject`、`method.working_copy.get/save/clear`；Portal 的 `/api/state-candidates`、关注页“待确认改进”候选块、工作副本 schema。
- `scripts/strategy-instance-expansion-smoke.mjs` 与 `smoke:strategy-expansion`。

比清单多删的一处：方法工作副本在 Portal 前端没有任何界面使用（只剩 schema 与测试），所以整个功能删除，不只是对话工具。

执行中发现、未处理：

- 经验/工作流（`agent_space_lessons`、`agent_space_workflows` 及版本表）现已没有任何写入路径，状态包检索与注入（`buildScopedStatePacket`、`agent-space-context.ts`）读的是永远为空的表。它嵌在 run-basis 证据结构里（回测协议也用 `run_basis`），删除属于对在用结构的手术，单独立项。
- `templates/workspace` 仍引用 `memory/method_changes.jsonl`（`config/paths.yaml` 与模板说明），按模板红线未动。
- A5（旧 Workspace 兼容检查）在 A 档执行时被漏掉。补做时发现它不只是无引用的检查：`release:workspace-rollback` 执行后会调用 `workspace:preflight`，`docs/README.md` 的模板采用红线也指向它的流程文档，验收脚本第 05 项也是它。是否连同 `release:workspace-rollback` 一起退役，需要单独裁决。

### A5 旧 Workspace 兼容检查（已执行）

生产 `WORKSPACE_ROOT` 为空、真实工作区在 `MASTRA_PROJECTS_ROOT`，这套工具操作的是空目录。删除 `src/lib/workspace-compatibility.ts`、`scripts/workspace-compatibility.mjs`、`scripts/workspace-rollback.mjs`、其测试，以及 npm 脚本 `workspace:preflight`、`workspace:migrate`、`workspace:adopt-template`、`release:workspace-rollback`。

- 验收脚本第 05 项改为检查 `MASTRA_PROJECTS_ROOT` 下至少有一个项目目录；第 09 项（只读 ACP 单点验收）随 ACP 退役删除，验收不再有 MANUAL 项。
- `docs/workspace-compatibility.md`、`docs/version-snapshot-and-assisted-rollback-plan.md` 归档；模板采用的做法改为：没有自动化流程，按红线逐用户、逐文件确认并先备份。
- 未动：发布快照与代码回滚里的 Workspace 备份步骤（`backup-volcano-workspaces.sh`）仍在，它备份的是真实工作区。

上文“执行中发现、未处理”里关于 A5 的那条已由本节取代。

### B2 对话内初始化工具（已执行）

边界比清单大：Portal 向导不依赖 `services/onboarding.ts`，对草稿服务只有一次只写不读的调用（写入 `wizard:<userId>` 草稿，而读取草稿的工具要求对话上下文，实际从未被读到）。因此删除：

- 工具 `onboarding.confirm_portfolio`、`onboarding.draft.get/upsert_step/request_confirmation`。
- `services/onboarding.ts`、`services/onboarding-drafts.ts` 整文件，向导路由里的草稿写入。
- `onboarding_drafts` 表定义、建表、索引与回填；对话落库后的草稿交接更新；项目删除时的草稿清理；Partner 面初始化状态里的草稿分支（Mastra 状态与文件两个依据不变）。
- `.codex/skills/onboarding-flow-eval`、`docs/onboarding-draft-commit-design.md` 归档；`mutation-resource-keys` 的初始化锁键。
- 测试：`onboarding-contract`、`onboarding-confirm-portfolio-merge`、`mastra-onboarding-confirm-write` 三个文件删除，其余用例去掉已删工具的条目。

执行中发现的既有缺陷（2026-12-13 本地已修复、待发布）：向导原先只把持仓文本解析成条数返回给前端，从未写入持仓或完成状态。现在完成动作会按代码合并持仓与“观察”项、保留原 projection 字段，并在同一 SQLite 事务内写持仓与 `onboardingState.completed_at`；无效行在策略和任务副作用之前拒绝。覆盖混合分类、原字段保留、幂等、回滚、并发和状态 API 的回归在 `tests/onboarding-wizard-portfolio.test.ts`。微信门禁逻辑未改。真实浏览器验收结果见 [系统改进记录](system-improvement-2026-12-13.md)。

模板 `templates/workspace/config/skills.yaml` 仍引用 `onboarding.draft.get`，按模板红线未动。

### B3 复盘表读模型（已执行）

删除 `services/review-table.ts`、其测试、connector 命令 `review.tables.list / review.table.get / review.row.get`、Portal 协议里的命令名与两个 404 错误码。Portal 的 `/review` 页已是 T-837 的复盘方法库，没有任何消费者。工作簿复盘任务本身（`output.mode=update` 的自动化任务）不受影响。

### B4 指标引擎孤岛（已执行）

删除 `composite-indicator-engine.ts`、`script-indicator-engine.ts`、`indicator-acknowledgement.ts`、`l3a-indicator-runner.ts`、`l3b-indicator-runner.ts`，四个冒烟脚本、缓存清理脚本、对应 npm 脚本名与 `composite-indicator.test.ts`；删除 `indicator_results`、`market_watch_snapshots` 表定义（两者在 `src` 里都没有写入方）。`indicators.ts`、筹码分布模型与指标能力契约保留，盯盘规则巡检不受影响。

**裁决（2026-12-08）**：“客户策略指标化”方向以后重新设计，不基于旧实现。`docs/strategy-indicator-roadmap.md`（2026-09-03 路标）与 7-27 调研归档；`composite-indicator-system.md` 改写为只描述 L1。

需要记住的一点：A 档删除的 `indicator_definitions` 注册表是那份路标的资产存储层，当时依据“空表、无读写方”删除，没有查到路标文档。重新设计时需要新建指标定义的存储，不能直接取回旧代码。

### B5 旧式任务附件分支（已执行）

删除任务带 CSV/XLSX 源文件（`sourceAsset`）与工作副本（`workingAsset`）的整条链：`automation-tasks.ts` 约 855 行、旧式运行分支、对话里继续运行旧式任务的双文件 staging、connector 的附件解码与 `automation.asset.get` 命令、Portal 任务页的源文件上传、`automation_task_assets` 表定义。通用任务与复盘任务的产物绑定、输出策略不变。

行为变化：

- `automation.create/update` 一律要求当前协议版本，带 `sourceAsset` 的请求被拒绝。
- “在对话中继续”后的会话变成普通对话（原来这类会话每条消息都走旧式分支，对通用任务会报 `CONVERSATION_SCOPE_MISMATCH`）。

未处理：

- 已有库（含生产）里 `automation_task_assets` 表、两个索引和 `automation_task_revisions.source_asset_id / working_asset_id` 两列仍物理存在，随数据库迁移一并处理。
- 任务编辑器保存时固定写 `output: { mode: "agent" }`，会把 `update`/`create` 输出的任务改回 `agent`。既有缺陷，与瘦身无关，待单独处理。

### B6 旧报告链接解析（已执行）

删除聊天渲染里的迁移前路径解析与点击处理、Portal 的 `/api/artifacts/legacy` 路由、connector 的 `artifact.publish.legacy` 命令。历史消息里 8 条带迁移前路径的链接不再可点，消息本身不受影响。

### B7 对话内表格工作流（已执行）

删除对话工具 `assets.conversation.save`、`assets.archive`，保留 `assets.version.commit`。与清单不同的一处：Portal 的“产物存入我的文件”和文件页归档走的是同名 connector 命令，这两个命令现役，保留。
