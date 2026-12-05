# 选股与复盘：现有流程与硬限制（重新设计前的现状底稿）

> 2026-12-05。调研结论与落地记录，用于 T-836（选股页重新设计）与 T-837（复盘页可定制化设计）。按当时工作区现状描述，证据为 `文件:行号`；标「未确认」的是本仓库里读不到依据、需要在别处查的。设计开始前先看最后的「设计前要补的事实」。

## 1. 选股：一次运行怎么走

### 1.1 入口与汇合

- 到点触发：`src/scheduler/automation.ts` 每 60 秒扫描到期任务，调 `runAutomationTaskNow({ origin: "scheduled" })`。
- 页面「立即选股」：`src/portal/connector.ts` 的 `AUTOMATION_RUN_NOW`，调同一个函数，`origin: "manual"`。
- 选股方案没有绑定文件，在 `src/services/automation-runner.ts` 转入通用任务执行器 `runGenericAutomationTaskNow`。两条路径之后是同一段代码。
- 差别只在排期：定时失败会推进下一次运行时间并累计连续失败，连续 3 次转「需要处理」并停排期；手动运行不影响排期。

### 1.2 会话与工具

- **`scheduled-screen` 会话对选股任务不生效**。通用任务经 `createRuntimeAgent()`（`src/services/generic-automation-runner.ts:895`），而 `src/runtime/agent.ts:428` 对所有通道写死 `resolveExternalMastraToolsets("interactive")`。`scheduledExternalSessionKindForTask` 唯一的调用点在 `src/runtime/scheduled-tasks.ts:437`，那里只服务类型化的日/周/月复盘和盯盘，且四处调用都没传 `taskId`，最终回落 `scheduled-read`。
- 选股任务能拿到量化工具，是因为 `qsse-qlib` 注册的 `sessionKinds` 本来就包含 `interactive`（`src/mcp/external-mcp-registrations.ts:81`）。后果：只要环境变量 `INVEST_AGENT_MCP_QSSE_ENABLED=true`，所有自动化任务都能看到量化工具，与任务名是否以「选股」开头无关。
- 通用任务工具白名单（`generic-automation-runner.ts:141-153`）：`file.parse`、`research.news_search`、`research.web_search`、`research.web_read`、`assets.version.read`、`portfolio.read`、`watchlist.read`、`plans.read`、`spreadsheet.create`，外加外部 MCP 的行情与量化工具。
- 对模型可见的量化工具 4 个：`quant_capabilities`、`quant_validate_expression`、`quant_screen_stocks`、`quant_backtest`（`src/mastra/tool-discovery.ts:85-90`）。

### 1.3 模型与预算

| 项 | 值 | 位置 |
|---|---|---|
| 模型 | 自动链首选 `deepseek-flash`，回落 `gpt-6-luna`、`doubao-seed-2-1-turbo-260628`；可用 `GENERIC_AUTOMATION_MODEL` 钉死 | `src/services/model-health.ts:85-89` |
| 思考深度 | 产出文件的任务强制 `low`（T-396 过渡守卫） | `generic-automation-runner.ts:775-777` |
| 单次模型尝试 | 840 秒；兜底预留 300 秒；提交预留 30 秒 | `generic-automation-runner.ts:197-205` |
| 运行租约 | 20 分钟（`AUTOMATION_TASK_LEASE_MS`） | `src/services/automation-tasks.ts:38-39` |
| 工具调用步数 | 上限 30，硬顶 50，距上限 3 步强制收尾 | `src/runtime/agent.ts:152-156` |
| 首字超时与换模 | 45 秒；轮内最多换 3 跳；已发生工具调用后不再换 | `agent.ts:586-587`、`:647-660` |
| 进程内并发 | 默认 4（`AUTOMATION_MAX_CONCURRENCY`） | `src/scheduler/automation.ts:12-19` |
| 排队过期 | 超过 2 小时的到期任务直接终态化 | `scheduler/automation.ts:74-105` |
| 互斥 | 同任务同时只有一个运行（`AUTOMATION_TASK_BUSY`）；不同任务之间不互斥 | `generic-automation-runner.ts:359-361` |

`SCHEDULED_AGENT_TIMEOUT_MS`（默认 600 秒）只作用于类型化复盘任务，不作用于选股。

### 1.4 指令与上下文

- 任务指令原样进入用户消息（`generic-automation-runner.ts:815`），同一条消息还带系统时间、输出策略、执行预算和最终 JSON 形状。
- 系统指令里没有选股专段；唯一相关的是输出策略里的「量化选股默认最多展示前 100 个候选」（`src/runtime/spreadsheet-output-policy.ts:10-14`）。
- 方案参数存在指令首行 `【选股参数】{json}`，指令整体上限 12,000 字符（`apps/portal/src/lib/automation-schemas.ts:111`）。
- 自选与持仓是结构化数据（表 `mastra_portfolio_states`），但不注入；靠模型自己调 `portfolio.read` / `watchlist.read`。股票池怎么传给 `quant_screen_stocks` 完全由模型决定。
- 策略：**自动化任务不注入任何策略正文**。镜像实测（2026-12-05，`agent_space_run_basis.basis_json` 里 `methods: []`）显示通用任务未声明依赖即空装配，主策略也读不到；`strategy.read` 也不在通用任务白名单里。交互会话才注入投资框架全文和主策略正文（`src/runtime/agent-space-context.ts:262-300`）。所以选股任务的策略正文必须由服务端另行注入（见第 7 节）。

### 1.5 产出

- 模型用 `spreadsheet.create` 生成 xlsx。入参上限：文件名 ≤180 字符、≤30 列、每列名 ≤120 字符、**最多 100 行**（`src/mastra/tools/tool-specs.ts:483-489`）。
- 校验：缺暂存文件即失败；文件名必须与任务的 `output.fileName` 完全相等，选股固定为 `选股结果.xlsx`，否则 `AUTOMATION_RUN_INVALID_RESULT`（`generic-automation-runner.ts:1054-1166`）。
- 发布：每次成功运行新建一个资产，`outputAssetId` / `outputVersionId` 写入运行记录（`:1250-1298`）。选股页读的是最近 10 次运行里第一条成功且带产物的（`ScreenLibrary.tsx:318-325`）。
- 失败：状态 `failed`，`errorMessage` 带错误码；结果不合法时自纠重试一次（需剩余 ≥240 秒）。
- 保留：代码层面没有清理运行记录的逻辑；查询每页最多 100 条。

### 1.6 量化工具的外围约束

- 单条工具结果超过 20,000 字符会被改写成「预览 + 引用」，并提示模型用更小的条数重查（`src/mastra/tool-result-budget.ts:23`）。背景是 `quant_screen_stocks` 单次返回过 119,724 字符。
- 外部工具超时会被改写成「本次请求超时，不代表数据不存在，至多再尝试两次」（`src/mastra/external-mcp.ts:235-236`）。
- 表达式字段名必须带 `$`；裸字段名曾导致选股服务挂死 25 分钟（`docs/weekly/2026-12-04-weekly-ops.md:46`）。
- 合法选股耗时约 7.5 秒，MCP 客户端超时 30 秒。

## 2. 用户偏好存储：现有两套，都没有选股键

| 存储 | 表 | 内容 | 读写入口 |
|---|---|---|---|
| 运行时偏好 | `mastra_runtime_preferences` | 日/周/月复盘排期与报告格式、盯盘窗口、通知模式 | `src/services/user-preferences.ts`：`planUserPreferenceChange` / `applyUserPreferenceChange` |
| 通知投递偏好 | `notification_preferences` | 失败/恢复通知、免打扰时段、默认投递模式 | Portal `GET/PUT /api/preferences`（schema 为 strict） |

两套都按 `(user_id, project_id, instance_id)` 隔离。「用户改过的值保存为默认」没有现成的键，需要新增。

## 3. Portal 任务协议限制

来源：`apps/portal/src/lib/automation-schemas.ts`、`src/services/automation-tasks.ts`。

- 任务数量：未见按用户计数的配额。
- `name` 1–200 字符；`description` ≤12,000；`instruction` 1–12,000 且无绑定文件时必填。
- `schedule.frequency`：`daily | trading_days | weekdays | weekly | monthly`；`time` 为 `HH:mm`；时区只能是 `Asia/Shanghai`。选股页把「手动」也存成 `daily` 且不激活。
- `output.mode`：`none | agent | create{format, fileName} | update{assetId}`。Portal 的 schema 发不出 `rollover` 和 `expectedSchema`。
- `delivery.mode`：`none | wechat_summary | wechat_on_condition`。选股固定为 `none`。

## 4. 复盘：数据从哪来、页面能调什么

- 复盘工作簿任务是 `output.mode=update` 的通用任务，带 `rollover{fileNamePattern}` 和可选 `expectedSchema`（`docs/automation-workbook-schema-contract.md`）。到新月份时生成当月文件并自动切换绑定。列约定以各任务版本的 `expectedSchema.header` 为准，不是全局常量。
- Portal 没有「建复盘工作簿任务」的入口：模板里没有，schema 也发不出 `rollover`。存量任务怎么建的：未确认。
- 读模型（`src/services/review-table.ts`）：只认 `update` 模式任务；扫描每个工作表前 30 行找表头；数值列的判定是「表头带括号单位，或命中 `涨跌幅|净流入|成交额|换手率|…` 关键词」，再抽查 400 行确认多数可解析为数字。默认取最近 30 个交易日，最多 20,000 行。
- 图表三种（`apps/portal/src/components/review/review-data.ts`）：当日排行、行业趋势（最多 6 个名称）、行业×日期热力图。默认指标优先「主力净流入」。
- 页面现有可调项（`ReviewShell.tsx`）：任务、范围 `5d|10d|20d|60d|all`（默认 `20d`）、指标、日期、趋势图里显示哪些名称（上限 6 个）。都只在 URL 参数和本地状态里，**没有任何持久化**；没有自定义日期区间、多指标对比、导出；不能往数据里加新的维度，只能从工作簿已有的名称里选。

## 5. 对已定方向的影响

用户 2026-12-05 定的方向：表单给默认值并记住用户的修改、策略用下拉选、底部可补充条件、连同表单交给 AI 整理并确认；通道复用现有选股通道。逐条对照现状：

| 方向 | 现状能否直接支撑 | 需要动什么 |
|---|---|---|
| 记住用户改过的默认值 | 不能 | 新增偏好键（两套偏好表选一套扩） |
| 策略下拉选 | 只能列出，不能生效 | 选股任务只注入主策略正文。要让「选某条非主策略」生效，需把所选策略正文带进指令，或把 `strategy.read` 加进通用任务白名单 |
| 范围选自选 / 持仓 | 能，但不可靠 | 依赖模型主动调 `watchlist.read`，再把名单传给量化工具；股票池怎么传未确认 |
| 补充条件交给 AI 整理 | 能 | 「复用选股通道」即走通用任务运行。整理这一步是只读不产出文件的对话，而产出文件的任务会被强制 `low` 思考深度；整理步是否也受影响取决于它的 `output.mode` |
| AI 判断能否运行 | 部分能 | 工具面里有 `quant_validate_expression`（按名称推断可校验表达式，入参未确认）；数据覆盖、股票池口径在本仓库没有权威来源 |
| 多份方案 | 能 | 现有实现已支持，不需要改 |

## 6. 量化工具契约（qsse-qlib 侧，2026-12-05 补）

来源：`qsse-qlib/qsse_qlib/mcp/server.py`、`qsse_qlib/api/schemas.py`、`docs/MCP_INTEGRATION.md`。

- `quant_screen_stocks(expression, mode="top_n", top_n=20, market="all", date=None, order="desc", threshold=None, comparison="gt", instruments=None)`。
  - `expression`：qlib 表达式，字段带 `$`，逻辑用 `And(a, b)` / `Or(a, b)`；内联 `AND` / `OR` 会被自动规范化并在 `warnings` 里披露。
  - `mode`：`top_n`（排序取前 N）或 `filter`（阈值筛选）；`matrix` 不对模型开放。
  - 股票池：`market`（`all` / `csi300` / `csi500`，以 `quant_capabilities` 返回为准）或显式代码列表 `instruments`（格式 `SH600519`，优先于 `market`）。`top_n` 上限 5000。
  - 返回：`days[].stocks[]`，每项 `symbol` / `code` / `exchange` / `value`（表达式原始值，不是统一评分）/ `rank`，另带覆盖率字段与 `warnings`。
- 可用字段：仓库文档示例为 16 个；生产 2026-12-05 实调返回 19 个（多 `at_limit_down` / `at_limit_up` / `factor`），`markets` 只有 `all`，数据截至 2026-12-04。含 `close` / `open` / `high` / `low` / `volume` / `change`、资金流 5 个、筹码 4 个。没有基本面、公告、行业归属、换手率。
- 数据：滚动 60 个交易日，价格为前复权。
- `quant_validate_expression(expression)`：不执行，返回表达式是否可执行、引用字段、所需回看天数、当前历史天数、历史是否充足。
- 行情工具（market-data-tool）是逐只查询的降级通道，不做批量筛选。

结论：量筛只能表达价、量、资金流、筹码四类条件；「排除 ST」「基本面」「行业归属」这类条件只能由助手在粗筛结果上逐只核对。所以「方案能不能运行」要按两类条件分别判断。

## 7. 2026-12-05 已落地的改动（T-836，已提交 `06732ef`，未发布）

| 项 | 改动 | 位置 |
|---|---|---|
| 范围清单注入 | 指令首行带参数标记的任务，范围是自选 / 持仓时由服务端注入代码清单，已转 `instruments` 格式；为空或失败时禁止模型补位 | `src/services/screen-scheme.ts` `buildScreenSchemeFacts`，`generic-automation-runner.ts` 消息组装 |
| 策略正文注入 | 方案指定 `strategyId` 时注入该策略正文，未指定时注入用户绑定的主策略；不存在或读取失败如实告知 | 同上 `buildScreenStrategyFact`、`primaryStrategyId` |
| 界面默认值 | 新表 `portal_user_ui_preferences`，`GET/PUT /api/ui-preferences`，键 `screenDefaults` | `apps/portal/src/lib/ui-preferences.ts`、`src/app/api/ui-preferences/route.ts` |
| 表单 | 三步卡片 + 底部对话式补充条件；策略下拉；方案名可留空；新建与编辑分开初始化（编辑等方案到位再填充） | `apps/portal/src/components/screen/ScreenSchemeForm.tsx` |
| 候选表解析 | 表头取前几行里与约定列名匹配最多的一行；代码列不是 6 位数字的行归为备注，不算候选 | `apps/portal/src/lib/screen-table.ts` |
| 预检确认 | 提交先建临时任务跑一次，回复按五小节解析成确认卡片，确认后才建方案 | 同上，`buildScreenPrecheckInstruction` / `parseScreenPrecheck` |

镜像实测（2026-12-05）：在真实模型与生产只读 MCP 上端到端跑通，记录见 `agent-space-execution/T836-local-mirror-screen-20261205.md`。仍未覆盖：范围多于 1 只股票时的耗时、有候选时的表格展示。另外新表单的控件从下拉框改成了单选卡片和分段按钮，视频录制脚本 `record.mjs` 的 `screen-new` 场景需要随之更新后才能重录。

## 8. 设计前仍要补的事实

1. 范围较大（自选或持仓多于 5 只）时的耗时与候选质量；有候选时候选表是否稳定 8 列（镜像里三次运行都是 0 只候选）。
2. 30 步工具调用、`low` 思考深度下，「全市场粗筛 + 逐只复核」能否在预算内完成。
3. `quant_screen_stocks` 秒败族（T-791）的拒因。
4. `chip_profit_rate` 等字段的单位（百分比或小数），助手预检时未能核实。
5. 存量复盘工作簿任务的创建来源；各用户复盘任务的实际表头（T-837）。

## 9. 相关当前文档

`docs/current-state.md`（系统现状、QSSE 数据池）、`docs/user-portal.md`（Portal 页面契约）、`docs/user-portal-protocol.md`（Portal 命令契约）、`docs/automation-workbook-schema-contract.md`（工作簿契约）、`docs/tool-injection-strategy.md`（工具发现）、`docs/service-tools-mcp.md`（外部 MCP；其中 qsse 段的「仅 interactive、两请求并发」描述已过时）、`docs/weekly/2026-12-04-weekly-ops.md`（选股页状态与 12-01 挂死事故）。
