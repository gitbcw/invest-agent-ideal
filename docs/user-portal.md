# User Portal Current Contract

> Status: current as of 2026-12-04

## Ownership And Runtime

The user Portal is `apps/portal` in this repository. It owns authentication, the cloud conversation mirror, browser UI and Relay. This repository also owns the Mastra runtime, local canonical conversation log, connector and SQLite/service state.

The active production Portal is served by `mastra-portal` on the 23657/23658 deployment. The legacy `22649` Portal endpoint is no longer the production target. Fixed public IP plus HTTP remains the compatibility baseline because no filed domain is available. Preview, download, attachment reads and checksum verification must work without secure-context-only APIs such as `crypto.subtle`.

## Document Preview Rail

The right rail is a multi-tab preview area for conversation artifacts. The former workspace file tree was removed (2026-10-08 用户裁决); the connector no longer serves `workspace.file.list` / `workspace.file.get`.

- The browser reads artifact bytes only through `artifact.get` / `attachment.get`; it cannot supply `userId`, `instanceId`, workspace root, glob or arbitrary filesystem path.
- Markdown and sandboxed static HTML open in deduplicated right-rail tabs. Images, including SVG, open directly in the full-screen lightbox and never create a document tab.
- Artifact-open requests are one-shot events. Closing the last tab cannot replay a stale request and reopen the file.
- On narrow screens the preview rail opens as a full-screen surface.
- The web UI cannot edit, rename, move or delete workspace files. Users request file changes through the AI conversation.

The read-only Portal boundary is not an AI filesystem security boundary. Codex ACP currently runs with workspace write access. The remaining file-level write allowlist work is tracked in [23-multi-user-sandbox-design.md](./23-multi-user-sandbox-design.md).

## Layout And Interaction

- Chat opens without the right rail. Clicking a supported conversation file/image opens the relevant view.
- The right rail is resizable. Its initial chat-to-rail allocation is approximately `1:1.2`; the user's drag choice wins for the session.
- Tabs deduplicate by `artifactId`.

## Shell, Home And Reports (2026-12-04)

用户 2026-12-04 裁决按综合设计稿方案一落地（对话是主线，报告带上下文进入对话）。

- 外壳为三栏：主导航｜二级栏｜主区。主导航（`PortalNav`）图标加文字，lg 以下只留图标，lg 起可用顶部按钮收起成只留图标（状态记在本机），展开宽度 124px；分组为 决策（问股 `/chat`、选股 `/screen`）、研究（回测 `/backtest`、复盘 `/review`）、管理（待办 `/attention`、任务 `/automations`、文件 `/assets`、策略 `/strategies`、技能 `/workspace`、设置 `/settings`；使用手册、用量、修改密码、退出登录在头像菜单。十二项按「决策（首页、问股）/ 研究（选股、回测、复盘、报告）/ 管理（待办、任务、文件、策略、技能）」三个带标题的分组卡片沿整列等距铺开，设置固定在底部；不折叠、不减项，宽度不变（2026-12-05 用户反馈菜单显得又多又空）。窗口高度 ≤720px 时隐藏分组标题并压缩行高；lg 以下仍只留图标。除新增的三个页面外只改名称与位置，路由与各页既有契约不变。
- 2026-12-05 用户裁决：首页 `/` 与报告 `/reports` 先从菜单隐藏（页面保留，可按地址访问），登录后改落在问股 `/chat`。决策首页 `/`（当前无菜单入口）：问一句、最多 3 条「今天需要关注」（`/api/attention`，按需要处理、提醒、系统恢复排序）、最新报告（文件库的报告目录）、任务运行与最近对话。任务只展开失败、取消和运行中的记录，正常状态收成摘要；「让助手汇总今天」带预填问题进入问股，不自动发送。首页只读真实接口，没有结构化数据源的内容（持仓表、组合走势）不展示。任一接口 15 秒未返回按「暂时无法获取」降级。
- 问股 `/chat` 的对话历史（新建、搜索标题、标签分组、拖拽排序、重命名、删除）在二级栏；lg 以下收为抽屉，由顶栏按钮打开。对话区、右栏预览与自动打开规则不变。
- `new=1&prompt=<文本>` 进入问股时预填输入框且不发送；当前已有草稿时草稿优先。预填按普通草稿处理，发送或新建对话后清除。引导流程（`guide=`）行为不变。
- 报告页 `/reports`：二级栏按研究对象归组文件库里的报告（`catalogKind = "report"`，对象只按名称里的证券代码或去日期后的名称保守推断，推断不出归「其他」），主区复用聊天右栏的预览器；`?report=<catalogId>` 深链。xlsx 报告走文件面板的工作簿预览。「在对话中继续」沿用 Semantic Context Handoff，引用的是报告背后的文件产物。
- 选股 `/screen`（2026-12-04 用户裁决：页面只配置给 Agent 的上下文，选股由 Agent 执行，结果在页面可视化；不建独立筛选引擎）。选股方案 = 任务名以「选股」开头的自动化任务；参数（方案名、范围、条件依据、候选数量上限、复核深度、运行时间）存在任务指令首行 `【选股参数】{json}`，不新增数据库字段，契约在 `apps/portal/src/lib/screen-scheme.ts`。页面提供新建 / 编辑表单、立即选股（触发运行）与带方案进对话。结果区以候选及命中规则为主，详细复核再展示结论与下一步条件；原始八列表格按需展开。每只候选可带本次结果预填问股，不自动发送。lg 以下提供方案选择器，候选使用卡片布局。候选表取方案最近一次成功运行产出的 xlsx，页面自己不计算任何筛选条件，投资口径由用户的策略与指令决定。2026-12-05（T-836）表单重做：三步卡片（在哪里选 / 按什么选 / 要几只、看多深）+ 底部对话式补充条件；能选的不打字（范围为单选卡片，策略为下拉，数量 / 复核 / 运行时间为分段按钮）；方案名可留空，默认用所选策略名。用户保存过的取值存为该用户的界面默认值（表 `portal_user_ui_preferences`，接口 `GET/PUT /api/ui-preferences`，键 `screenDefaults`；方案名与补充条件不进默认值），下次新建沿用。参数新增 `strategyId`（方案指定的策略）与 `supplement`（补充条件原话），旧指令缺这两项时读成空串。新建方案提交前先预检：Portal 建一个临时任务（任务名「方案预检 · …」、`output.mode=agent`、不启用），指令由 `buildScreenPrecheckInstruction` 生成，立即运行后把运行记录的 `resultSummary` 按五个小节解析成确认卡片（整理后的条件 / 能否运行 / 判断依据 / 建议修正 / 量筛表达式），用户可「确认创建」「采纳建议后创建」或返回修改，临时任务随即删除；编辑已有方案直接保存，不走预检。
- 运行时侧（`src/services/screen-scheme.ts`，2026-12-05 更正）：选股方案是 generic 任务，经 `createRuntimeAgent` 走 `interactive` 会话；`scheduled-screen` 会话种类只对类型化复盘任务生效，对选股任务不起作用，量化工具靠 qsse-qlib 注册项自身的 `sessionKinds` 进入。指令首行带 `【选股参数】` 的任务由服务端注入两项确定性事实：范围是自选 / 持仓时注入代码清单（已转成量化工具 `instruments` 的 `SH600519` 格式，为空或读取失败时禁止模型自行补位）；方案指定了策略时注入该策略正文，未指定时注入用户绑定的主策略（装配层对自动化任务一律空装配，不注入任何策略正文）。候选表读取在 `apps/portal/src/lib/screen-table.ts`：表头取前几行里与约定列名匹配最多的一行，代码列不是 6 位数字的行归为备注、不算候选。现状底稿见 `screen-current-flow.md`，镜像实测见 `agent-space-execution/T836-local-mirror-screen-20261205.md`。
- 回测 `/backtest`：列表来自只读命令 `backtest.runs.list`（当前 scope 最近 50 次运行，附策略显示名 `strategyName`，取协议 `definition.name`，缺省退回 strategyId）。已发布报告产物的运行复用聊天右栏的图表报告组件（`BacktestReport`，按 `artifactId` 走 `backtest.report.view`）；没有产物的运行只显示状态与原因，不给任何量化数字。发起回测在对话里完成（预填问题进入问股，走 prepare → 确认 → run.start）。
- 复盘：主导航「复盘」即既有 `/review`。
- 导航与首页依赖真实连接器：mock connector 不应答 `attention.list` 与 `automation.runs.list`，这两块在 mock 环境下不会返回，验证需用真实连接器或浏览器夹具。

## Review View (T-837，2026-12-05 重做)

`/review` 是复盘方法的结果页。复盘方法是用户资产：在对话里由 Agent 起草成契约、用户确认一次后冻结并绑定定时运行；运行时 Agent 按契约回答，结果落运行时数据库。页面是结果的只读派生视图，不写任何数据，也不计算任何复盘口径。设计与裁决见 [review-method-design.md](./review-method-design.md)。

- 入口：主导航「复盘」→ `/review`；二级栏是当前用户的复盘方法列表（名称、周期、已积累的期数）。
- 数据只来自四个只读命令（`review.methods.list / review.method.get / review.result.get / review.series.get`，契约见 [user-portal-protocol.md](./user-portal-protocol.md)）；scope 一律来自注册连接器。
- 布局由契约推导，不逐个方法手写：结论卡 → 指标卡 → 图区 → 验证条件 → 明细 → 正文 → 数据说明。趋势、排行、热度是同一张表的三个看法；从属表与挂载的条目只在下钻面板里出现。
- 交互：周期前后切换（地址栏 `method` 选中方法）；点图表或验证条目选中一个对象，页面滚到明细并展开该对象的面板；「立即复盘」触发方法绑定的运行任务，「暂停 / 开启定时」切换该任务状态；「新建方法」「修改方法」带预填问题进问股。换图表类型、换指标只存本机的展示偏好（localStorage，按方法隔离），不改方法契约。
- 口径：没有取到的数字显示为「—」，不补位、不估算；带状态的条目没有状态时显示「未跟踪」；趋势图默认只画本期数值最大的 6 个对象，被选中的对象一定在画面里。有正有负的数值红涨绿跌，全同号时用单一颜色；状态色来自契约（命中绿、证伪红、未决琥珀）。
- 图表用 Apache ECharts，懒加载分包，不进聊天页；色标竖放在右侧，不压横轴。
- 2026-12-01 上线的工作簿读模型（T-823，连接器命令 `review.tables.list / review.table.get / review.row.get`）不再被页面使用，页面侧没有对应的 HTTP 路由，命令保留待退役。

## Backtest Report View (T-832)

回测 XLSX 报告产物（`backtest-*.xlsx`）在右栏打开时只渲染交互图表报告，没有「数据表格」切换（2026-12-02 owner 裁决：回测的目的是看策略可行性，第一眼看结果）；完整数据经预览头部的下载取 XLSX。常驻入口是主导航「回测」→ `/backtest`（2026-12-04 用户裁决新增，取代 2026-12-02 的「不建运行列表页」）；对话里的报告卡片仍是直接入口。

- 数据全部来自运行终态：摘要取 `backtest_runs.result_json` 缓存，明细分节（净值/订单/成交/完整交易周期等）经 `backtest.report.view` 只读命令按需从 QSSE 的不可变结果目录读取。前端不重算账务；唯一推导是回撤曲线（由每日净值跟踪高点），最大回撤数值仍取摘要。
- 入口判定：`artifact.get` 对回测报告产物附带 `backtest: { runId, status }` 标记（按产物 id 反查 `backtest_runs.artifact_id`，user/project/instance scope）；其他 xlsx 一律维持工作簿表格预览。
- 版面自上而下：状态头（状态与回测区间）→ 指标卡（胜率无样本显示「—」并注明口径，日胜率不叫交易胜率）→ 净值/基准（虚线，没有基准的运行不画）→ 回撤 → 每日收益 → 完整交易周期盈亏图 → 「数据口径与说明」。红涨绿跌。逐笔交易明细表不在右栏展示，在下载的 XLSX 里。
- 「数据口径与说明」收全部读数边界：数据近似（逐项列代码、影响、补救）、指标口径、运行口径（数据截止、初始资金、买卖成本、基准）与运行信息（运行号、协议、完成时间）。
- QSSE 暂不可达时指标仍来自终态缓存并在图表区给出原因；报告接口失败时只给重试与下载指引。
- 未终态/被阻断/失败的运行只显示状态面板，不显示任何量化数字。
- 图表 ECharts 懒加载分包（`chat/backtest/`），不进聊天首屏包；手机上右栏为全屏遮罩，报告随容器宽度重排。
- 验证：`apps/portal` 下 `npm run acceptance:backtest-report-browser`（mock connector 夹具 `mock:artifact=backtest`，真实 Chrome）覆盖报告渲染、指标口径、无表格视图、说明位于图表之后、三视口重排与普通 xlsx 不受影响。

## Experimental Personal PWA (MG)

`/pwa/mg` 是免登录的专属策略工作台实验页。它使用参考图整理的静态样例快照，持续标明「实验 / 样例数据 / 非实时行情」，不代表真实扫描、账户状态或投资信号。

- 公网实验入口（2026-12-04）：`http://118.145.115.197:22646/pwa/mg`。它由独立目录 `/home/claude/invest-agent-pwa-preview` 和 PM2 `invest-agent-mg-pwa` 提供，不是生产 Portal 入口；生产仍是 `mastra-portal` 的 `23657/23658`。实验预览不携带生产 `.env`、数据库或 Relay，回滚只需停止并删除该独立 PM2 进程。
- 公开范围由 `src/lib/personal-dashboard/registry.ts` 白名单决定；只有登记 profile 才会生成页面和 manifest，未知 profile 返回 404。新增用户需要显式增加 profile，不能因为知道用户名就公开其主页。
- 页面、策略、候选、因子、日志、信号和 PWA manifest 共用同一份 profile。显示设置只覆盖模块显隐与信息密度，按 profile 隔离保存在当前浏览器 localStorage；它既不是服务端用户配置，也不会修改共享 profile。
- 固定 IP + HTTP 下所有主页交互仍可使用，但浏览器不允许依赖 secure context 的 PWA 能力。HTTPS 或 localhost 下才注册 Service Worker，并提供安装与离线重开；安装按钮在 HTTP 下展示这一限制。
- Service Worker 按 profile 分缓存，只缓存公开实验页、manifest、图标和 Next 静态资源；不缓存 `/api/`、登录页或真实用户数据。
- 后续接真实数据时，应保持同一展示 profile，另增经过 session 与用户 scope 强制校验的只读服务端适配器。真实个人主页不能继续免验证公开，Service Worker 也不应缓存这些私有响应。
- 验证：`apps/portal` 下 `npm run acceptance:pwa-browser`，覆盖匿名访问、三视口、策略过滤、移动端安装说明关闭、偏好持久化、manifest、未知 profile、Service Worker 与离线重载。公网 HTTP 另做浏览器在线验收，不断言 secure-context-only 能力。

## Semantic Context Handoff

File, strategy, installed Skill, automation task and actionable reminder views expose a shared “在对话中继续” entry. The handoff sends only an opaque object ID and, when available, an exact version ID to Chat; the selected object is shown as a removable context chip rather than copied into the message text.

The Portal label is display-only. Before a turn reaches the Agent, the connector resolves every reference again within the authenticated `userId` / `projectId` / `instanceId` scope, replaces the label with canonical metadata and rejects missing, cross-scope or stale-version references. Object bytes and full content remain behind the existing controlled tools; selecting a reference grants no extra read or write permission and never implies adoption, modification, enablement or execution.

## Per-Turn Model Selection (Retired)

Portal chat requests never send `model`; the runtime treats an absent value the same as `"auto"` (`src/runtime/agent.ts`, `requestedModel === "auto"`). The per-turn `ModelPicker`, `/api/models` and the Portal fallback model list were removed on 2026-12-08 because nothing rendered the picker. `models.state` is still a connector command, and `UsageShell` keeps display names for historical usage rows.

Owner decisions that shaped the removed picker, in case manual selection is restored:

- 2026-08-17: two-line options with input/output prices in CNY per million tokens; peak/off-peak models shown at peak price.
- 2026-08-26 (revised the same day): GPT `sol` and `5.5` disabled; `terra` and `luna` usable with `terra` first.
- 2026-09-10 (second ruling the same day): one DeepSeek model system-wide, `deepseek-flash` (V4.1-Flash); `v4-pro`, `v4-flash` and `vision-exp` removed from every picker mapping.
- 2026-09-11: `qwen3.7-flash` retired with no alias kept, replaced by `qwen3.8-flash` at 0.8 / 2.7 CNY per million tokens.
- 2026-10-04: GPT-5.6 Terra/Luna temporarily disabled and removed from the picker; default is the automatic domestic chain.
- 2026-10-17: V4.1-Flash-1017 snapshot released; the automatic domestic chain prefers `deepseek-flash`, with `glm-5.3-flash` as fallback.

## Protocol And Lifecycle

Standalone webpage reports explicitly requested by a user are stored under `reports/html/` and published in the same Agent turn. They are permanent `durable_library` assets when they satisfy the existing MIME and 1 MiB limits. Existing semantic reports remain under their daily, weekly, monthly or company directories regardless of whether their rendering format is Markdown or HTML.

The historical `artifact.library.list` and `artifact.delete.prepare/confirm` commands no longer define the Portal file browser. The connector does not advertise deletion capabilities; the Portal client functions, routes, command types and mock handlers for that flow were removed on 2026-12-08. Artifact retention, attachment expiry and hidden trash remain runtime lifecycle concerns; they do not grant browser-side file management.

Exact envelope types, errors and command schemas are in [user-portal-protocol.md](./user-portal-protocol.md). Production deployment and health checks are in `.codex/skills/volcano-ops/references/server-deployment.md`.

## Verification

For Portal UI changes, run in `apps/portal`:

```bash
npm run typecheck
npm test
npm run build
git diff --check
```

Deploy only through the repository Portal deployment script. It preserves production `.env`, `data/`, databases and other runtime assets. After deployment, verify `/api/health`, the public HTTP login page, the `mastra-portal` PM2 process and fresh error logs.
- 设置页「推送通道怎么选」（2026-12-05 用户裁决：微信与 QQ 的优势和限制要在页面讲清楚，且要简单明确）：微信、QQ 各一张卡片，各一句话。微信「你 24 小时内给助手发过消息，才能收到推送」，依据是出站消息必须带 `context_token`、有效期 24 小时、只有用户主动发消息才刷新（对应 `context_expired` / `session_expired`）；QQ「随时都能收到，助手可以主动发消息，不用你先说话」，依据是 QQ 开放平台文档写明单聊主动消息无需用户先发消息。组件 `apps/portal/src/components/settings/PushChannelGuide.tsx`。
