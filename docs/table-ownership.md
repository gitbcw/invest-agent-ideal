# SQLite 表归属划分

> Created: 2026-06-21(工作包 0c)
> 真理来源:本文件 + `src/db/schema.ts` + `templates/workspace/config/paths.yaml`

## 背景

理想形态下,每用户一份工作空间(由 `templates/workspace/` 复制而来),投资判断、风格规则、方法沉淀、复盘产物、记忆事件都落到工作空间内的 yaml/jsonl。当前产品语义是一用户一助手一 workspace；SQLite 中的 `instance_id` 继续作为内部兼容与隔离键，不代表用户产品层支持一用户多助手。SQLite 持久层只保留模板覆盖不到的**系统性、时间化、平台级**职责。

本文档定义每张表归属哪一层,作为后续工作包(3 协议层合并 / 4 SQLite 写入冻结 + jsonl 双写 / 5 自演进闭环)的依据。

## 三类归属

### 🟢 服务层保留(23 张)

这些表承载平台基础设施,不与具体用户的投资判断耦合,继续留在 SQLite。

| 表 | 用途 | 留 SQLite 的理由 |
|---|---|---|
| `users` | 平台用户身份 | 跨项目共享;被 `channel_identities` 和 `ai_instances` 外键引用 |
| `channel_accounts` | 微信账号(桥接 SDK 侧) | 平台资源,与具体用户无关 |
| `channel_identities` | 微信外部身份 → 平台 userId | 接入层映射,跨用户注册查询频繁 |
| `channel_identity_instances` | 渠道身份默认用户助手绑定 | 路由查询高频,工作空间不擅长关系映射 |
| `ai_projects` | AI 项目类型注册表 | 平台元数据,跨用户 |
| `ai_instances` | 用户助手注册(历史表名) | 平台元数据 + 路由依据;产品语义上一用户一助手 |
| `settings` | 系统级 KV(signal_config、巡检间隔、复盘模板) | 平台默认值,跨用户共享 |
| `agent_traces` | 运行时调用审计 | 系统审计,与用户方法无关；兼容迁移会从冻结的 `codex_acp_traces` 单向复制历史行 |
| `external_mcp_tool_calls` | 外部 MCP observer 调用证据 | service-to-external 协议边界审计；按 user/instance/conversation、server 和 tool 查询。ACP HTTP observer 退役后由 Mastra 共享连接层 `withExternalToolCallObserver` 包装写入（2026-08-18 恢复） |
| `conversation_sessions` | canonical conversation log 会话索引 | 用户门户与微信共享的权威对话历史索引;云端 portal 只保存镜像,本地 SQLite 是权威源 |
| `conversation_messages` | canonical conversation log 消息明细 | 用户门户 `conversation.list/get/chat` 和微信对话审计共用;需要分页、幂等和跨 channel 查询索引 |
| `conversation_artifacts` | 一等 AI artifact 权威索引(复盘、公司分析、指标、正式发布的图表/文档) | 文件树、过期/删除生命周期、retention 分类和同路径版本 tombstone 都靠这张表权威判定;Workspace 文件本身归该用户实例,但索引与生命周期状态归服务层 |
| `conversation_attachments` | 用户上传附件权威索引(Portal/微信图片与文档) | 7 天 TTL 由服务端 `expires_at` 决定,不再依赖 `attachments/YYYY-MM-DD/` 目录名;清理任务按行删字节并保留消息元数据 |
| `conversation_artifact_events` | artifact 遥测事件(open/success/failure/download 与 library.list 聚合哨兵) | 轻量审计,与 artifact 行分离 |
| `file_lifecycle_events` | 文件生命周期分类、回填、过期、删除与 purge 审计 | 服务层权威审计；不保存绝对路径或文件内容 |
| `artifact_delete_confirmations` | Portal artifact 删除确认与可重试状态 | 服务层权威事务状态；token 绑定 user/instance/artifact/path/checksum |
| `conversation_turn_active` | 当前会话 active turn 标记(跨进程) | MCP `artifacts.publish`/`reviews.save` 在另一进程触发时需要据此绑定 turnId |
| `sandbox_audit_logs` | 沙箱令牌调用审计 | 合规/安全审计 |
| `pending_sandbox_confirmations` | 待确认的沙箱操作 | 跨进程状态(微信消息 ↔ 沙箱执行) |
| `onboarding_drafts` | Onboarding 草稿、确认版本与异步提交快照 | 草稿期不能写 Workspace；需要跨会话确认绑定、后台提交领取、失败恢复和通知去重 |
| `conversation_tasks` | 旧会话任务草案表 | 保留作考古；conversation-task 草案系统已于 2026-06-23 删除 |
| `conversation_task_runs` | （legacy）ACP 时代异步任务台账 | Mastra 运行时无写入方（轮次状态由 `conversation_turn_active` + `agent_traces` 承担），仅启动恢复逻辑读；保留作考古 |
| `push_jobs` | 微信推送队列、会话失效后的等待重试内容 | 系统调度器职责；`message_kind`、`expires_at`、`origin_task_key`、受控 `retry_policy` 与 `terminal_reason` 是服务层权威状态；`awaiting_user` 在用户重新发起微信会话后自动重入队，不提供手动补发 |
| `attention_items` | 用户可见的失败、恢复与交付提醒投影 | 服务层从自动化运行和投递事实生成；`attention_bucket` 等字段只负责处置语义与展示计数，不取代原始 run、push 或审计记录 |
| `weixin_delivery_attempts` | 微信投递尝试、会话活性和手动探测证据 | 需要跨进程保留“距最近入站多久仍可投递”的可审计样本 |
| `scheduled_task_runs` | 定时任务运行记录 | scheduler claim / 去重 / 状态审计；生成重试预算、租约、有效期、错误类别与稳定产物引用属于服务层，不写入 Workspace |
| `automation_tasks` / `automation_task_revisions` | 用户自动化任务定义与不可变版本 | 服务层按 user/project/instance scope 权威保存；更新只追加 revision，启停和 next run 由服务控制 |
| `automation_task_assets` | 自动化任务 source/working 资产索引 | 服务层索引；字节位于 Workspace `automations/<task-id>/source|working/`，不依赖 conversation attachment TTL |
| `automation_task_runs` / `automation_task_audit_logs` | 用户自动化运行历史与审计 | 服务层；手动 run 可绑定 Portal conversation，计划 run 不创建普通 conversation |
| `indicator_definitions` | 指标定义库(系统级) | 平台元数据,owner=system |
| `alert_rules` | stage2 watch-rule 规则实例(用户配置 + 调度器高频读) | 运行时规则巡检只执行 `relation_to_plan=stage2_watch_rule` 的规则实例;需要 SQL 索引;watch.yaml 的 `exception_rules` 是协议层文本,不作为机器规则源 |
| `alert_events` | 已触发提醒事件 | 系统调度器写入(`alert-check.ts`),数据量大(每交易日数百条),cooldown 去重查询需要 SQL 索引;用户 feedback 字段补丁通过 UPDATE 完成,迁移到 jsonl 需 read-modify-write 大文件(WP4.10 决策保留) |
| `alert_signal_states` | 跨进程去重缓存 | 调度器 + server 都访问,跨进程协同(类似 `push_jobs` 性质),必须在 SQLite(WP4.10 决策保留) |


### 🟢 Agent Space 域（W1-W4，2026-09-20 新增，21 张）

服务层新对象域（`agent_space_*`，见 [W1-delivery](./agent-space-execution/W1-delivery.md)、[W2](./agent-space-execution/W2-delivery.md)/[W3](./agent-space-execution/W3-delivery.md)/[W4](./agent-space-execution/W4-delivery.md)）：方法/技能/发布/安装/绑定/授权、任务依赖与不可变运行快照、T-524 状态对象（Fact/Lesson/Workflow/Commitment/履约）、运行装配 run-basis 与统一审计。归属服务层 SQLite；内容底座复用 `user_assets`/`user_asset_versions`（只存引用+checksum，不复制正文；系统技能字节走内容寻址存储）；用户域对象强制 user/project/instance scope，系统域（domain='system'）scope 列为 NULL 物理分域。回滚=DROP 该前缀表集合（仅测试夹具重置），真实恢复=验证备份/定向前向修复，前向修复=重放 initDb（幂等）。

### 🟢 复盘方法与结果（T-837，2026-12-05 新增，6 张）
`review_methods`（方法与绑定的运行任务）、`review_method_versions`（冻结的契约，不可变）、`review_results`（一次运行一条，按「方法 + 周期」唯一）、`review_result_tables` / `review_result_entries` / `review_result_texts`（三种输出形态的行）。全部按 user/project/instance scope 归属服务层 SQLite，additive、不回填旧数据；设计见 [review-method-design.md](./review-method-design.md)。

### 🟢 完整策略回测（T-826，2026-11-30 新增，3 张）

`backtest_protocols`（策略版本的执行协议：canonical JSON、协议哈希、服务端盖章的 provenance、确认单号；触发器禁止 UPDATE/DELETE，冻结后不可变）、`backtest_runs`（单次运行：运行级请求、判断 bundle 哈希、QSSE 运行号与快照号、状态、缓存的摘要与财务哈希；无 schedule、无 nextRunAt；终态只写一次）、`backtest_judgments`（冻结判断：决策日、as-of、生效期、证据引用、provenance；触发器禁止 UPDATE/DELETE，只追加）。全部按 user/project/instance scope 归属服务层 SQLite，additive、不回填旧数据。按需操盘记录不建新表：作为 `agent_space_facts` 的 `operation_record` 事件存放（同 scope + 幂等键唯一）。回滚=DROP 这三张表（仅测试夹具重置）；前向修复=重放 initDb（幂等，含 `backtest_judgments.decision_date` 补列迁移）。契约见 [backtest-v0.2-design.md](./backtest-v0.2-design.md)。

### 🔴 迁移至工作空间(10 张)

这些表承载**用户的投资判断、风格规则、方法、复盘产物、记忆事件**,在工作空间内有 yaml/jsonl 对应物。迁移后,SQLite 写入冻结,新数据只写工作空间。

> **Mastra 运行时补充(2026-09-07, T-415 恢复演练确认)**: Mastra 生产模式下,`portfolio`/`watchlist`/`stock_plans`/`trade_actions` 的服务侧权威投影是 `mastra_portfolio_states`(每用户实例一行,`portfolio_json` 保留完整导入载荷,`source_path=service-owned://portfolio`,乐观锁 `source_revision`;实现见 `src/lib/mastra-portfolio-backend.ts`)。工作空间 `config/portfolio.yaml` 是迁移导入源;上表冻结旧表在生产为空属正常。灾备恢复验收时,持仓按「工作区 YAML + `mastra_portfolio_states` 行」双恢复核验。

| 表 | 工作空间对应物 | 备注 |
|---|---|---|
| `portfolio` | `config/portfolio.yaml`(holdings) | 持仓 |
| `watchlist` | `config/portfolio.yaml`(watchlist) | 自选 |
| `stock_plans` | `config/portfolio.yaml` 或新 `config/plans.yaml` | 交易预案 |
| `daily_plans` | `plans/daily/<date>.yaml` | 日复盘/预案状态(upsert by plan_date) |
| `investment_profiles` | `config/strategy.yaml`(profile + allocation + position_roles + rules) | 投资风格画像(workspace 模式下舍弃 customStyle / notificationPolicy / decisionPolicy) |
| `methodology_profiles` | `knowledge/methods/{fundamental,technical,macro,risk}.md` | 方法沉淀(workspace 模式下舍弃 sourcePolicy) |
| `method_change_candidates` | `memory/method_changes.jsonl` | 方法修订候选 |
| `strategy_versions` | service-owned SQLite | 已采用策略不可变快照与用户确认回滚指针 |
| `review_viewpoints` | `memory/review_viewpoints.jsonl` | 观点记录(read-modify-write,按 sourceDate 整组替换) |
| `trade_actions` | `memory/behavior_events.jsonl`(event_type=action_confirmed) | 交易动作日志 |
| `indicator_results` | `reports/metrics/indicators/*.json` + `memory/source_events.jsonl`(元数据) | 指标计算结果 |

### ⚪ 丢弃(2 张)

| 表 | 丢弃理由 |
|---|---|
| `chat_history` | 历史会话状态;微信侧的会话记忆已切到 `memory/behavior_events.jsonl`(event_type=wechat_conversation_turn) |

> `chat_history` 当前仅作为旧式对话记忆回退表保留;新用户可见对话历史以 `conversation_sessions` / `conversation_messages` 为 canonical conversation log。90 天后由 `scripts/drop-migrated-tables.mjs` 统一清理。

## 归属判断标准

判断一张表去哪一层,看下面四问:

1. **跨用户吗?** 跨用户共享(如 `users`、`ai_projects`)→ 服务层。
2. **跨进程吗?** 跨进程协同(如 `push_jobs` 在调度器和微信桥之间传递)→ 服务层。
3. **平台元数据吗?** 不含用户输入的判断(如 `indicator_definitions`)→ 服务层。
4. **以上都不是 + 含用户投资判断?** → 工作空间。

边界 case:
- `alert_rules` / `alert_events` / `alert_signal_states`(WP4.10 决策:全部保留 SQLite):`alert_rules` 中 stage2 watch_rules 是当前规则巡检机器源。调度器高频读 / 大流量写入 / 跨进程协同 / cooldown 去重查询需要 SQL 索引,迁移收益不抵风险。历史讨论详见 `docs/archive/ideal-refactor-plan.md` WP4.10。原 `alerts` 表已于 2026-07-16 DROP,详见 `drop_legacy_alerts_table_v1` 迁移记录。
- `indicator_results`:既包含用户视角的指标计算结果,也复用 `indicator_definitions` 平台元数据。归到迁移,但平台元数据(定义)留在服务层。
- `daily_plans`:落 `plans/daily/<date>.yaml`(每 date 一份 yaml,upsert by plan_date)。语义是状态(非事件流),用 yaml 不用 jsonl。

## 迁移顺序(供工作包 3 / 4 / 5 参考)

迁移按"风险递增、依赖递增"分三波:

### 第一波(工作包 3,低风险)✅ 已完成

只读迁移,服务端 handler 改为读工作空间 yaml,SQLite 写入保持不变。

- ~~`investment_profiles` → `config/strategy.yaml`(单向读)~~ (待 4.x 后续)
- ~~`methodology_profiles` → `knowledge/methods/*.md`(单向读)~~ (待 4.x 后续)
- ~~`portfolio` / `watchlist` 读路径 → `config/portfolio.yaml`~~ ✅ 通过 WorkspaceStore 落地

### 第二波(工作包 4,中风险)✅ portfolio/watchlist/plan 已完成

SQLite 写入冻结,新增 yaml/jsonl 双写,旧表保留只读。

已完成(2026-06-21):
- ✅ `portfolio` 读写 → `config/portfolio.yaml`(holdings) — `portfolioBackend`
- ✅ `watchlist` 读写 → `config/portfolio.yaml`(watchlist) — `watchlistBackend`
- ✅ `stock_plans` 读写 → `config/portfolio.yaml`(stock_plans) — `planBackend`
- ✅ `trade_actions` 写 → `memory/behavior_events.jsonl`(event_type=action_confirmed)
- ✅ Dashboard CRUD API(/api/portfolio, /api/watchlist, /api/plans)已切到 backend;Dashboard 页面已于 2026-07-16 退役,CRUD 端点迁移至 Platform / 领域 HTTP 适配器
- ✅ 调度器 alert-check 已收敛到 stage2 watch_rules;scheduled market-watch 已切到 backend/workspace 配置读；自动 pre-market 推送已删除
- ✅ monitor / alert / review handler 已切到 backend 读
- ✅ `daily_plans` 读写 → `plans/daily/<date>.yaml` — `dailyPlanBackend`(2026-06-21 WP4.7)
- ✅ `method_change_candidates` 读写 → `memory/method_changes.jsonl`(版本快照,append-only) — `methodChangeBackend`(2026-06-21 WP4.9)
- ✅ `review_viewpoints` 读写 → `memory/review_viewpoints.jsonl`(read-modify-write,按 sourceDate 整组替换) — `reviewViewpointBackend`(2026-06-21 WP4.8)

未完成(残留双轨):
- ~~`alerts` 表仍作为 legacy UI/API 兼容表存在~~ (已于 2026-07-16 DROP,见 `drop_legacy_alerts_table_v1` 迁移;原 legacy UI/API 适配器随 Dashboard 退役一并删除)

已完成(2026-06-21):
- ✅ `chat_history` 写入路径切到 `memory/behavior_events.jsonl`(event_type=wechat_conversation_turn);SQLite 表保留只读回退,由 `WORKSPACE_BACKEND` 切换

已完成(2026-06-21):
- ✅ `plan-conditions.setPlanWatchConditions` 切到 `planBackend.upsert`(`stock_plans` 不再直写;alertRules 写入保留,因为系统层未切)。`linkedAlertRuleIds` 统一为 `string[]`,与 PlanRow 接口对齐

已完成(2026-06-21):
- ✅ `investment_profiles` / `methodology_profiles` 读写 → `config/strategy.yaml` + `knowledge/methods/*.md`(当时由 `profile-context.ts` / `conversation-tasks.ts:applyInvestmentProfileTask` / `sandbox.ts:/api/sandbox/profiles*` 切到 WorkspaceStore,通过 `WORKSPACE_BACKEND` 切换)
  - 字段舍弃:`customStyle`、`notificationPolicy`、`decisionPolicy`、`sourcePolicy`(运行时无消费,语义已被 yaml 其他字段覆盖)
  - 2026-06-22 后续清理(方向 B 重构):`src/lib/profile-context.ts` 已删除,prompt 注入路径不再走"代码预拉数据塞 prompt"。2026-07-15 后 workspace Agent 只通过具名 MCP 工具读取或写入服务事实；HTTP sandbox 路由保留为非 Agent 兼容适配器。
  - 2026-06-23 范围收缩 WP A3:`src/lib/conversation-tasks.ts` 整文件删除,所有 Draft 中间层下线,`conversation_tasks` 表保留作考古。

切换方式:当前默认使用 workspace backend；只有显式设置 `WORKSPACE_BACKEND=sqlite` 时才切到 SQLite 兼容后端。

### 第三波(工作包 5,高风险)⏳ 未启动

自演进闭环数据迁移,涉及日 → 周 → 月级联。

- 周复盘读 jsonl 回看日观点(viewpoints)
- 月复盘读 jsonl 回看周归因(method_changes)
- `alert_signal_states` / `indicator_results` 改为工作空间内运行时缓存
- `conversation_sessions` / `conversation_messages` 不迁移到 workspace:它们是用户门户、微信、审计和云端镜像对账共用的服务级 canonical conversation log。

## 旧表的处置策略

迁移完成后,**不立即 DROP**:

1. 新代码不再写入旧表(冻结)。
2. 旧表保留 90 天作为只读回退。
3. 90 天后由 `scripts/drop-migrated-tables.mjs`(待写)统一清理。
4. `chat_history` 在工作包 4 完成后即可清空(不需要保留)。旧形态的 `agent_traces` 会改名为 `agent_traces_legacy_runtime_v1` 保留，新的 `agent_traces` 是运行时审计表。

## 主用户数据不迁移(2026-06-21 决策)

**决定**:不做主用户数据迁移。SQLite 里 primary 用户的所有数据(806 条)视为**测试期积累**,不进入新工作空间。

理由:
- 工作空间模型的本意是"用户拿到清爽模板开始";迁移测试数据违背初衷
- 806 条中约 700 条是调度器自产噪声(alert_events/indicator_results/alert_signal_states)
- 剩余约 110 条用户手输数据也是测试期配置,真实使用时会重新输入
- 工作包 3/4 切 handler 到读工作空间后,primary 用户从空模板启动,正好验证冷启动

SQLite 数据库继续保留在 `./data/invest-agent.db`,需要查时直接 `sqlite3` 临时查询。注意 workspace 默认根目录不是仓库内 `./data/workspaces`,而是运行时配置 `WORKSPACE_ROOT`；未显式覆盖时,当前默认实现会落到 `../../my-data/projects/invest-agent-ideal/workspaces`。

## 这份归属文档的实际用途

调整定位:**不是为迁移服务,而是为 handler 切换服务**。

- 工作包 3/4 切换 handler 到读工作空间时,需要知道"这张表读哪个 yaml/jsonl"
- "迁移目标"列实际含义是"handler 切换后的目标格式"
- 真实用户通过 `ensureWorkspace` 自动复制空模板,与本归属文档无关
- 边界 case(alert_signal_states / indicator_results)的"工作空间运行时缓存"形式在工作包 4/5 落地

## 与 sandbox 的边界

工作空间内由用户或 skill 直接维护的 yaml/jsonl 不走服务审计。workspace Agent 通过具名 MCP 写工具调用服务、再由服务回写 workspace 或 SQLite 时，必须记录 `sandbox_audit_logs`；HTTP 兼容适配器执行同类写入时遵守同一审计边界。

这个边界来自 `docs/23-multi-user-sandbox-design.md` 的"工作空间是用户私有领域,沙箱只审计跨域调用"。
