# Service Tools MCP

`invest-agent-service-tools` is the service-owned stdio MCP server attached to Codex ACP sessions. It is the only **service-owned** capability surface exposed to workspace Agents — it carries confirmed writes and service state reads. HTTP remains an adapter for Dashboard, Platform, Portal, operations, and compatibility callers, but workspace prompts and skills must not instruct Agents to call it.

> **WP2/WP3 update**: ACP sessions can now also assemble **trusted external read-only MCP servers** (such as `market-data-tool`) via the MCP registry. ACP discovers their tools dynamically via `tools/list`; service tools and external MCPs coexist. Service tools are **not** the only ACP data source for open-ended research.
>
> **External MCP registration supports declarative stdio and HTTP transports.** Stdio launch values use generic `<env:NAME>` tokens in `command`/`args`; HTTP servers declare a URL and explicitly mapped credential headers. Both transports resolve from environment references without shell execution or per-tool adapters. Key guarantees:
>
> - **Per-server activation, default disabled.** `market-data-tool` is enabled by `INVEST_AGENT_MCP_MARKET_DATA_ENABLED=true`; the legacy `INVEST_AGENT_MCP_EXTERNAL_ENABLED=true` remains a compatibility alias for `market-data-tool` only and is **not** inherited by future external servers.
> - **Required references gate connection.** Any missing `requiredEnvRefs` value makes only that external server unavailable (skipped); the service-owned server still starts. Failure of the service-owned server remains blocking.
> - **Secret isolation.** External stdio children receive only declared `envRefs`; HTTP credentials are passed only as declared request headers. Neither transport receives service scope (`DB_PATH`, Workspace paths, user/instance identity, sandbox secrets, service credentials), and resolved credential values never enter manifests, config fingerprints, or logs.
> - **Session assembly is activation- and override-gated.** An external HTTP MCP is assembled into a session only when its `activateIf` env rule holds, its `requiredEnvRefs` are set, it passes `validateRegistration`, and no `mcp_server_overrides` row disables it. An override can only disable an env-activated server; it never activates one that env left off. Resolved URL and headers are never written to the manifest or logs.
>
> **qsse-qlib quant screening** is registered as a separate external read-only Streamable HTTP MCP and remains disabled by default. Set `INVEST_AGENT_MCP_QSSE_ENABLED=true`, `QSSE_MCP_URL` to the remote `/mcp` endpoint, and `QSSE_MCP_TOKEN` to its Bearer credential to enable it. The token is injected into ACP as an `Authorization: Bearer` header and never enters the manifest or logs. The server is interactive-only in the first release: it is excluded from scheduled and evaluation sessions to protect the two-request screening concurrency limit. ACP discovers its `quant_*` tools dynamically; Invest Agent does not maintain per-tool adapters.
>
> **market-data-tool** is also an external read-only Streamable HTTP MCP and remains disabled by default. Set `INVEST_AGENT_MCP_MARKET_DATA_ENABLED=true`, `MARKET_DATA_MCP_URL`, and `MARKET_DATA_MCP_TOKEN`. It remains available to interactive and scheduled-read sessions, but is excluded from evaluation sessions.
>
> **WP6/WP8 update**: Only `price_cross` remains an active watch-rule type. The 8 non-price rule types (ma/macd/kdj/rsi/boll/wr/volume/near_plan) are retired — `watch_rules.create` rejects them; future indicator-based screening will use an external quant tool.
>
> **WP7 update**: `market_watch_snapshots` writes are frozen; `market_watch.snapshot` reads historical rows only.
>
> **2026-08-28 update**: `market_watch.snapshot` is fully retired (unregistered from the manifest, allowlists, and classification table; and the service-core has no dispatch branch for it; calling it returns the unknown-tool error). Reason: the frozen table stopped at 2026-07-31 and the tool kept feeding stale facts to intraday tasks. Intraday market facts must come from the external `market-data-tool` MCP. Historical `market_watch_snapshots` rows remain in the database for audit only.

> **2026-09-01 工具声明收敛（T-451）**：`src/mastra/tools/tool-specs.ts` 成为 Mastra 与 MCP 两轨共用的单一工具声明。合并时取值如下：共有工具的 description/annotations 以 MCP 版为基准；`assets.version.*` 与 spreadsheet 工作流的文案和 schema 以 Mastra 版为基准（`stage`/`filePath` 超集）；`confirmations.request` 与 `artifacts.publish` 取 MCP 的新语义；automation 调度常量采用 Mastra 版（含 `monthly`/`monthlyDay`/`windows`）；写工具 `readOnlyHint=false`，`research.news_search` `openWorldHint=true`。

Implementation:

- Runtime wiring: `src/mastra/tools/registry.ts`
- MCP entrypoint: `src/mcp/invest-agent-service-tools.ts`
- Tool core: `src/mcp/service-tools-core.ts`
- Smoke: `npm run smoke:mcp-service-tools`

Codex ACP receives an explicit MCP child-process environment. The wiring must carry the resolved database, Workspace root/template, backend mode, runtime-data root, reviews root, and sandbox-secret configuration together with the trusted user/instance/conversation scope. The child must not fall back to repository defaults, because local isolation and Volcano production use non-default state roots. Credentials stay in the child environment and must never be logged or returned in tool/customer output.

## Tool Policy

- Do not add a generic HTTP proxy tool.
- Add named tools that wrap service-owned functions or backends.
- Read tools may run directly.
- Before asking the user to confirm a durable write, call `confirmations.request` with the exact operation and payload.
- `confirmations.request` pre-validates onboarding drafts, so an invalid style or portfolio payload is rejected before the user is asked to confirm it.
- After a later user turn explicitly confirms that draft, call the write tool with its `confirmationId` and `confirmedByUser: true`.
- The service binds confirmations to user, project, instance, conversation, operation, and payload; confirmations expire and can be consumed only once.
- A confirmation is consumed only after the durable write succeeds. Failed validation or state progression remains auditable and leaves the confirmation pending instead of forcing the user to confirm the same draft again.
- Write tools must record service audit.
- ACP sessions may set a service-owned MCP allowlist for an isolated task phase. When present, the stdio server registers only those named tools; the scheduled review publication probe uses this boundary to expose only `reviews.save`.
- Holding removal and watchlist transition are exposed only as part of the revision-bound `portfolio.apply_changes` transaction. Other deletion, disabling, active push, and forced scheduler triggers are not exposed in the first write batch.
- When a required MCP capability is unavailable, the Agent reports the capability or data gap. It must not discover or call hidden HTTP routes, tokens, ports, or local files as a fallback.
- MCP and HTTP adapters reuse the same deterministic service functions; neither adapter owns independent product semantics.
- Core workspace mutations use a cross-process resource lock shared by MCP child processes, the onboarding worker, compatibility HTTP adapters, and Platform admin write routes. The lock covers confirmation/revision validation through durable write and audit, while unrelated resources and read-only research remain concurrent. Portfolio, watchlist, and stock-plan writes currently share one `portfolio` resource because they are physically stored in the same workspace YAML file.

## Current Tools

Read tools:

- Service-owned `market.*` facade tools are retired and archived under `docs/archive/service-market-data-retirement-2026-07-31/`. ACP market/provider facts should come from the external `market-data-tool` MCP discovered through the normal MCP manifest. The former `market_watch.snapshot` reader was retired on 2026-08-28 (snapshot table frozen at 2026-07-31, the tool kept serving stale facts to intraday tasks); historical rows remain in the database for audit only, with no tool entry point.
- `research.news_search`：当结构化服务数据或个股证据不足时，按关键词检索公开财经新闻；返回媒体、发布时间、链接、抓取时间和 warning，仅作为二级证据，不能填充缺失行情或财报字段。
- `research.web_search`：通用公开网页检索，用于专业数据和财经新闻工具未覆盖的长尾问题；返回排名、标题、摘要、URL、provider、抓取时间和 warning。摘要只用于发现来源，必须继续读取原文核验。provider 链按确定性顺序：配置 `DOUBAO_SEARCH_API_KEY`（且未用 `DOUBAO_SEARCH_ENABLED=false` 关闭）时优先使用豆包搜索 Custom，无可用结果或失败时回退到自建 SearXNG JSON 后端（`EXTERNAL_WEB_SEARCH_SEARXNG_URL`）；两者都未配置时使用低置信度搜狗结果页。回退只用于发现来源，不表示 SearXNG “验证”或“修正”了豆包结果；MCP 输出、审计和遥测中始终保留实际命中的 provider 身份。
- `research.web_read`：读取搜索所得的公开 HTTP(S) 页面并返回清洗正文；拒绝凭据 URL、本机/内网/保留地址和非文本内容，逐跳校验重定向，并限制超时、响应大小和最大字符数。它不是任意 HTTP 代理或文件下载器。
- `file.parse`（T-235）：把用户上传的文档附件（PDF/Word/PPT/Excel/CSV/图片）解析为 Markdown 文本。传入附件上下文里的 `attachment_id`；文件上传到 MinerU 云端解析后返回 `markdown`。需配置 `MINERU_API_TOKEN`，未配置则工具拒绝并提示 AI 如实告知限制。替代 AI 现场写解析代码。
- `portfolio.read`
- `watchlist.read`
- `plans.read`
- `conversation.history`
- `conversation.list`（2026-10-19）：列出 Portal 侧对话清单（标题/标签/消息数/时间），经 connector 反向通道 `conversation.organize` 读取；整理对话记录时先调用。
- `conversation.rename`（2026-10-19）：批量修改对话侧栏标题（单次 ≤50 条）；元数据写 Portal 镜像，逐条校验会话归属。
- `conversation.label.assign`（2026-10-19）：批量打/清侧栏标签（单次 ≤50 条），标签不存在按名创建；已有分组优先复用。
- `conversation.delete`（2026-10-19）：软删除对话（单次 ≤20 条）；绑定确认流——先 `confirmations.request` 登记 conversationIds 草案，执行须带 confirmationId + confirmedByUser=true，服务端校验绑定；不进定时授权基线。
- `assets.list`：列出当前 user/project/instance scope 下可用的用户产物描述；不返回本地路径。
- `automation.list`：读取当前 scope 的自动化任务列表和状态，用于任务管理及目标消歧。
- `automation.get`：读取当前 scope 内指定自动化任务的完整定义与状态。
- `confirmations.pending`
- `watch_rules.catalog`
- `watch_rules.list`
- `watch_rules.validate`
- `watch_rules.dry_run`
- `assets.version.read`：按当前服务 scope 读取任意同 scope 用户产物的当前或指定不可变版本；返回受控字节和 descriptor，不返回 Workspace 路径。
- `assets.working_copy.read`：读取当前 scope 的方法/策略工作副本；返回受控内容和版本信息，不返回本地路径。
- `skill.create`：在当前 scope 创建用户 Skill 草案；正式生效仍受版本和确认边界约束。
- `state.candidate.propose`：提出 Agent 改进候选；候选不自动改变正式方法、Skill 或默认行为。
- `state.candidate.revise`：修订已有 Agent 改进候选；候选不自动改变正式方法、Skill 或默认行为。

Confirmation workflow tool:

- `confirmations.request`

Onboarding workflow completion tool:

- `onboarding.complete_watch_setup`

Draft-first onboarding tools:

- `onboarding.draft.get`
- `onboarding.draft.upsert_step`
- `onboarding.draft.request_confirmation`
- `onboarding.draft.accept_step`
- `onboarding.draft.skip_watch_rules`
- `onboarding.draft.enqueue_commit`
- `onboarding.draft.commit_status`

New workspace onboarding flows use these tools instead of `onboarding.confirm_portfolio` / `onboarding.confirm_step`: intermediate confirmations only accept a service-owned draft revision. The sole exception is the optional final rule step: `skip_watch_rules` accepts only an explicit latest-user skip and makes no Workspace write. When every section is accepted, `enqueue_commit` freezes that revision. The service worker waits for the initiating assistant reply to be durably recorded, using its message ID rather than parsing customer wording, then writes and verifies the Workspace configuration once before marking onboarding complete and notifying the user.

This tool closes the final watch-setup step without another user confirmation. The service accepts only an explicit skip in the latest user message, or scoped rule IDs with successful `watch_rules.create` audit evidence from the current conversation and no active pending rule drafts.

Write tools:

- `portfolio.apply_changes`
- `onboarding.confirm_portfolio`
- `onboarding.confirm_step`
- `watchlist.add`
- `plans.set`
- `plans.watch_conditions`
- `method_changes.propose`
- `method_changes.apply`
- `preferences.apply`
- `reviews.save`
- `watch_rules.create`：用户确认后可只传 `confirmationId` 和 `confirmedByUser=true`，由服务端执行原草案。网页按本轮实际写入的规则 ID 生成回执。
- `watch_rules.update`（2026-10-27）：修改既有盯盘规则（params 整体替换、cooldown、notification、stockName/targetScope、`enabled`；`enabled:false` 即停用不删除）。绑定确认流——先 `confirmations.request` 登记 `{id, ...changes}` 草案（登记期即做存在性 + 合并后业务校验，保证草案可执行），执行须带 confirmationId + confirmedByUser=true；与 Portal 盯盘规则页、沙盒 `PATCH /api/sandbox/watch-rules/:id` 共用同一服务函数；不进定时授权基线。
- `watch_rules.delete`（2026-10-27）：批量永久删除盯盘规则（单次 ≤20 条，硬删，与 Portal 盯盘规则页同语义）。绑定确认流——先 `confirmations.request` 登记 `{ids:[...]}` 草案（登记期逐条校验 id 存在且属于当前 scope，任一无效整批打回），执行须带 confirmationId + confirmedByUser=true；ids 在登记与执行两侧统一去重升序，顺序/字符串形态差异不构成另一个草案；不进定时授权基线。
- `assets.version.commit`：普通对话可直接提交同 scope 既有产物的新版本；`expectedVersionId` 仍强制 compare-and-swap、并校验 checksum、MIME 和幂等键。受控自动化 run 仅能写入绑定 output。
- `assets.conversation.save`：普通对话可直接保存生成物为同 scope 产物（或向指定资产追加版本）；受控自动化 run 仅能写入绑定 output。
- `assets.attachment.save`：用户明确要求保存当前聊天附件、或基于它创建自动化任务时，将同 scope、未过期附件提升为“我的文件”资产；返回的 `assetId` 可绑定自动化任务。服务端读取受控附件字节，不接受 Agent 传入的附件路径或 base64。
- `assets.rename`：普通对话可直接重命名同 scope 产物。
- `assets.archive`：普通对话可直接归档同 scope 产物；归档保留内容和版本但禁止后续提交。
- `assets.delete`：永久删除同 scope 产物及版本，始终需要 `confirmations.request` 建立的显式确认。
- `automation.create`：创建通用自动化任务并默认直接启用；只有显式传入暂停状态时保持暂停。该工具不要求交互确认，服务仍强制 scope、schema、资产绑定和审计。
- `automation.update`：创建新的任务 revision；已启用任务默认保持启用，除非明确要求暂停。该工具不要求交互确认，并检查 expected revision（如提供）。
- `automation.activate`：在当前 scope 内启用任务，不要求交互确认；历史和资产保留。
- `automation.pause`：在当前 scope 内暂停任务，不要求交互确认；历史和资产保留。
- `automation.delete`：删除当前 scope 内的自动化任务（软删除为 `deleted` 终态），始终需要 `confirmations.request` 建立的显式确认。删除后任务立即停止调度、默认从 `automation.list` 消失（显式 `statuses=["deleted"]` 仍可查到），运行历史、revision 和任务资产保留备查；删除不可撤销，有正在执行的 run 时拒绝（`AUTOMATION_TASK_BUSY`）。

`portfolio.apply_changes` is a portfolio-domain transaction, not a file-field CRUD surface. The Agent first reads the current portfolio revision, resolves all holding identities, decides every watched-stock keep/remove action with the user, and supplies an explicit cash ratio when known weights would otherwise stop totaling 100%. `confirmations.request` previews and validates the exact change set before a confirmation is created. A later confirmed call rejects stale revisions, writes the complete portfolio once, preserves completed onboarding state, appends the change log, records service audit, and returns the saved state for read-back verification.

`method_changes.propose` and `method_changes.apply` are a two-stage methodology-change flow. The first tool records a candidate only and does not change `config/strategy.yaml`. After the Agent presents the exact structured strategy patch and the user confirms in a later turn, `confirmations.request` registers the `method_changes.apply` payload. The apply tool checks the expected strategy revision, writes and reads back `config/strategy.yaml`, marks the candidate `confirmed`, records the confirmation metadata, change log, and audit, consumes the confirmation once, and publishes the raw strategy file artifact for the current conversation. The candidate and strategy confirmation metadata form an idempotency marker: if a post-write step fails, the same pending confirmation can retry and complete the remaining log/audit/artifact/consumption steps without reapplying the strategy. Automatic artifact publication uses a confirmation-and-path idempotency key, so a retry after the file row was already persisted returns the original artifact descriptor instead of creating a duplicate row; a changed file or scope under the same key is rejected. Required artifact publication failure is an error, not a successful response. A stale, replayed, payload-mismatched, cross-scope, or unrelated already-decided candidate is rejected.

`preferences.apply` updates only named post-onboarding preference domains: review schedule (including per-review report format `report_format`: html/markdown/brief/table, default html), intraday brief schedule, and notification mode. It requires an exact confirmation payload and optional expected revision, preserves unrelated schedule fields, writes and reads back the affected files, records a change log and audit, consumes the confirmation once, and publishes each changed config file. The confirmation ID is persisted in every affected configuration file so post-write failures can be retried idempotently while the confirmation remains pending. Each automatic artifact publication also uses the confirmation-and-path idempotency key, so partially completed publication retries do not duplicate artifact records. Required artifact publication failure is an error, not a successful response. It is not an arbitrary workspace YAML editor.

User-owned Workspace methods, Skills, knowledge, ordinary reports, and research scripts do not each require a named domain MCP tool. They remain Agent-maintained Workspace assets and require an exact draft plus later explicit user confirmation. User automation task lifecycle is the narrow exception: named `automation.*` tools may create/update/activate/pause directly when the request is clear; deletion (`automation.delete`) is destructive and always goes through `confirmations.request`. The Agent must ask only for missing execution-critical details such as schedule, instruction scope, or an ambiguous update target. Service-consumed deterministic state and runtime capabilities still require named service contracts so scope, schema, audit, and execution guarantees are not delegated to prompt text.

`reviews.save` is the only current write exception: a scheduled daily-review conversation may publish without an interactive confirmation record. The Agent owns the report content and calls the tool with full Markdown `content` plus an independent WeChat `pushBrief`; optional `decisionRecords` and `sourceEvents` are appended to workspace memory. The service preserves the content, mirrors/indexes the artifact, records audit, and never derives the full report from the final customer reply. Manual durable saves still require `confirmedByUser=true`.

Artifact publication tool:

- `artifacts.publish`
- `watchlist.add_many`：用户明确确认后一次调用批量加入多只自选股；一次 `confirmations.request` 登记完整 items 草案（两只及以上必须用本工具，不要循环单只 `watchlist.add`）。
- `assets.folder.create`：在用户「我的文件」资产库新建文件夹（新建文件夹/整理归类），返回 folderId 供 `assets.move` 使用。
- `assets.folder.rename`：重命名「我的文件」中的文件夹；不移动、不修改其中的资产。
- `assets.folder.delete`：删除「我的文件」中的空文件夹；文件夹仍有资产或子文件夹时拒绝（ASSET_FOLDER_NOT_EMPTY），先移动或删除内容。
- `assets.move`：把资产移入文件夹（folderId）或移回库根（省略 folderId）；「整理文件/归类」的核心工具：`assets.list` 列出 → `assets.folder.create` 建目标文件夹 → 逐个移动。
- `skill.list`：列出当前 scope 的用户私有 Skill 及安装状态（installed/disabled/none）、当前版本、待定草案版本和任务绑定数；`skill.install` 等操作前先用它发现 skillId。
- `skill.install`：安装并启用当前 scope 的用户私有 Skill，按版本固定到该 scope 的 agent，立即生效、无需确认；不传 versionId 用当前 approved 版本。
- `skill.set_enabled`：启用/停用已安装的用户私有 Skill；启用立即生效无需确认，停用必须先经 `confirmations.request` 显式确认。
- `skill.uninstall`：用户明确确认后卸载（删除）已安装的用户私有 Skill；先经 `confirmations.request` 登记确切 skillId。
- `skill.edit`：编辑用户私有 Skill（name/description/text；系统域 Skill 拒绝），保存为新草案版本，无需确认；新版本不自动生效，仍受版本与确认边界约束。
- `strategy.list`：列出当前 scope 的策略，分两组返回：strategies（用户定义的执行规则，其中一条为主策略/常驻生效）与 frameworks（投资框架=整体方法论，不计入策略数量）；`strategy.edit`/`strategy.read`/`strategy.set_primary` 前先用它发现 strategyId。
- `strategy.create`：把用户本会话已确认的内容创建为「我的策略」（可执行的买卖规则/执行口径；可复用流程应走 Skill）；无主策略时同调用即绑定为默认主策略，否则保存为非主策略。
- `strategy.edit`：就地编辑已有用户策略。两种用法：(1) 改名——只传 {strategyId, name}，仅改显示名，内容版本、主策略标记与任务绑定不变；(2) 内容更新走完整确认流程。
- `strategy.read`：读取策略当前已采用版本的全文；用户点名非主策略本轮生效（用 XX 策略分析/模拟）或需要复核/引用策略规则时使用。
- `strategy.set_primary`：切换主策略（此后每轮常驻生效的规则）；重大变更：先经 `confirmations.request` 登记确切 strategyId，等用户显式确认后再带 confirmationId 与 confirmedByUser=true 调用。
- `backtest.prepare`：用户要求回测任何策略或买卖规则时的入口（不论是否已保存为策略，未保存的先经 `strategy.create`）。必须先只传 strategyId（可选 versionId）查找已确认协议，已有则直接复用；只有返回 `protocol_draft_required` 才重新起草。新草案在展示和登记确认前先经 QSSE 表达式预检，`INVALID_EXPRESSION` 直接拒绝，不进入确认流；引擎暂不可达不阻断草案，运行时的完整准入仍是最终边界。有效草案由**服务端登记确认**，返回 confirmationId 与执行语义摘要，模型只负责展示与等确认。用户已确认后模型重复调用时，返回已确认的那份草案并指路冻结，不会另起草案再要一次确认。费率与初始资金是运行级参数，写进协议会被拒绝并指路；把选股表达式再声明成必需判断槽会收到警告。装不进支持形状的规则列在 `unsupportedRules`，服务拒绝冻结而不是静默忽略。
- `backtest.protocol.freeze`：用户确认执行语义后冻结协议，只传 confirmationId 与 confirmedByUser=true；只冻结、不启动回测。provenance（真实模型 + run-basis）由服务端盖章，缺少时拒绝。返回的 `next` 直接给出启动调用。
- `backtest.run.start`：按已冻结协议发起一次异步回测，启动只需 protocolId。默认最近 60 个完整交易日（用户没有明确要日期区间时不要自行换算日期）；改日期、基准、账户参数只产生新运行、不需要协议确认。每次仍做数据准入；同 user/project/instance、同协议、同近似代码的已确认许可跨会话/运行复用，只复用 `dataPolicy`，不带历史窗口、账户或判断，新近似代码仍需确认。启动成功后返回同步等待的 `next`；同一 Agent 回合同协议已有非终态运行时返回原运行，不按漂移参数重复提交。重放传 replayOfRunId。
- `backtest.run.get`：交互会话默认有界同步等待已有运行到终态（单次最长 120 秒；超时用相同 runId 继续等），只读本地运行状态，不重复提交 QSSE；停止等待不取消后台运行。`succeeded/degraded` 返回发布报告的 `next`，其它终态如实说明；即时查询可显式传 `waitForTerminal:false`。可按 section 分页读取明细。trade_win_rate 是扣费后完整交易周期的胜率（无样本为 null），daily_win_rate 是日胜率，两者不同。
- `backtest.result.publish`：把 succeeded/degraded 的运行生成为 XLSX 报告并以附件卡片交付；数字全部来自回测结果。保存到「我的文件」仍是用户在卡片上的主动操作。
- `review.method.list`：列出当前用户的复盘方法（名称、周期、复盘项、已累积的周期数）。用户谈到自己的复盘、想看复盘结果或想改复盘做法时使用。
- `review.method.draft`：用户要新建或修改复盘方法时使用。把用户自然语言的复盘做法（范围、周期、每期固定回答的问题）整理成契约并提交校验；契约由服务端登记确认草案并返回 confirmationId，模型只负责展示 contractSummary 与等确认。每个复盘项只有一种输出形态：table（每个实体一行，可选 dateKey 以便跨周期累积）、entries（一组条目，可带状态、验证规则与命中/证伪状态）、text（Markdown）；有且只有一个文本项是结论项。修改已有方法带 methodId，冻结后成为新版本，历史结果不受影响。不要用 confirmations.request 登记复盘方法草案。
- `review.method.freeze`：用户确认契约后冻结为新版本并绑定定时运行，只传 confirmationId 与 confirmedByUser=true。
- `review.result.save`：在复盘方法的定时运行里保存本次结构化结果，周期键由服务端按调度日期决定。items 必须覆盖契约里的每一个复盘项；取不到的数据给 null 并在 note 里说明。没有保存结果的运行不算成功。
- `review.results.query`：只读查询。不带参数列出方法；带 methodId 返回最近一个周期（或指定 periodKey）的全部复盘项与状态汇总；带 methodId、itemId、metric 返回该表某列跨周期的走势。
- `operation.record`：用户主动要求记录一笔自己的操盘（live/paper/backtest 的买入、卖出、调仓）时使用。带记录字段调用即由服务端校验并登记确认草案、返回 confirmationId 与待确认的记录；用户确认后带 confirmationId 与 confirmedByUser=true 执行，用户已确认后重复提交按已确认的草案保存。只记录：不改持仓、不触发交易；不从回测或对话自动生成。live 仅表示用户自述实盘、未经券商核验。
- `operation.list`：按需查询操盘记录，可按环境、代码、日期范围筛选；三种环境分开统计。

**Complete strategy backtest (2026-11-30, T-826)** routes through the `backtest.*` service tools above. Invest owns the protocol versions, confirmations, frozen judgments and provenance; the engine (QSSE) owns data admission, immutable snapshots and Qlib execution. The four QSSE tools (`quant_strategy_backtest_preflight/run/status/result`) are declared `serviceOnlyTools` on the `qsse-qlib` registration and are hidden from the model-facing toolset, so scope, confirmation and provenance cannot be bypassed by calling QSSE directly. Confirmation drafts are registered by the service itself and handed back as a `confirmationId`; the model never relays operation and payload through `confirmations.request`. Backtests are one-shot asynchronous runs and never reuse automation tasks or create schedules. Interactive turns synchronously wait for the existing run, publish terminal results, and enqueue one terminal IM whether or not the conversation is still active. Unfinished runs left by a process restart are finalized (if the engine already finished) or marked interrupted on startup, never resubmitted. End-to-end check against a real QSSE and real Qlib on an isolated synthetic pool: `QSSE_REPO=/path/to/qsse-qlib npm run smoke:backtest`.

`artifacts.publish` registers an already-created scoped workspace file and returns a first-class artifact descriptor for Portal message metadata. Ordinary Portal delivery uses `deliveries/` and remains temporary; set `saveToMyFiles=true` only after the user explicitly asks for a formal report or asks to retain the file. `reports/` is reserved for Workspace-native reports, while `config/` remains a development-phase raw workspace delivery surface. Config artifacts are conversation-only and are not promoted into the user library. A successful `portfolio.apply_changes` also publishes `config/portfolio.yaml` automatically in the same turn. Portal generates a download receipt after binding the artifact to the reply. This receipt covers Portal downloads only. The tool rejects absolute paths, parent traversal, escaping symlinks, unsupported or forged MIME content, oversized files, unsafe SVG, and cross-scope reads. It does not create or edit the file and cannot select another user scope.

## Verification

Run locally or on Volcano:

```bash
npm run smoke:mcp-service-tools
```

The retired ACP-era publication probe (no-push, fixed-content `reviews.save` check against an explicitly authorized test scope) was removed with the ACP runtime; scheduled publication behavior is now covered by `tests/scheduled-daily-review-contract.test.ts`.

Expected checks:

- TypeScript build passes.
- Core tools can read portfolio, watchlist, plans, conversation history, pending confirmations, historical market-watch snapshots, research evidence, and watch-rule catalog/list/validate.
- Stdio MCP protocol exposes all required read/write tools.
- A restricted stdio MCP session exposes only its allowlisted tools.
- General web tools are discoverable through MCP, page reads cannot reach local/private addresses, and search/page results preserve final URL, fetch time, provider and warnings.
- Durable writes reject missing, expired, replayed, cross-scope, payload-mismatched, or stale-revision confirmations. Portfolio writes also reject unresolved watchlist transitions and complete allocations that do not total 100%.
- Scheduled `reviews.save` accepts only the trusted scheduler conversation scope, preserves full report and push brief separately, appends optional decision/source records, and keeps manual unconfirmed saves rejected.
- `artifacts.publish` accepts allowlisted `deliveries/`, `reports/`, and development-phase `config/` files, and returns a scoped descriptor whose payload checksum matches the workspace bytes.
- Final onboarding watch setup completes after an explicit skip or verified confirmed-rule creation without a redundant completion-only confirmation.
