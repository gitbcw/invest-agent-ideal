# System Overview

> 当前基线：`main` 上的 Mastra runtime + `apps/portal`。旧 ACP/Codex、旧 Portal 仓库和迁移分支材料只用于历史审计；见 [current-state.md](./current-state.md) 与 [agent-context-quickstart.md](./agent-context-quickstart.md)。

This page is the 10-minute map for Invest Agent. It explains the current runtime shape, ownership boundaries, and where to read next.

## What This System Is

Invest Agent is a web-portal-first AI investment assistant; automation notifications go to QQ for users who bind QQ in Portal settings and to WeChat for everyone else, while WeChat remains a lightweight conversation channel and the fallback push channel. In the current product semantics, one user maps to one investment assistant and one workspace. `instanceId` still exists in code and SQLite as an internal compatibility and isolation key, but the user-facing product should not present a multi-instance selector.

The current main path is intentionally simple:

```text
WeChat message
  -> WeChat bridge resolves user / assistant / workspace
  -> Mastra runtime resolves user / conversation / Agent context
  -> Agent uses registered Skills and current user method context
  -> Agent calls service-owned tools when deterministic data or mutation is needed
  -> response returns to WeChat
```

The service remains running because it owns durable state, scheduling, local APIs, push delivery, and operational surfaces. The Agent owns reasoning, tool selection, and investment judgment; services/MCP own scope, confirmation, audit, idempotency, scheduling and durable writes.

### Local HTTP Access

The runtime binds to `127.0.0.1` by default. Other than the minimal `/health` and discovery endpoints, local HTTP APIs require `Authorization: Bearer <INVEST_AGENT_API_TOKEN>` (or `x-invest-agent-token`). Platform supports account/password login with an `HttpOnly` session cookie; the service token remains an owner-level operational credential, and HTTP Basic with username `invest-agent` remains a local compatibility path. Production must set the service token explicitly. Sandbox APIs retain their separate short-lived sandbox-token authentication. The cloud portal must use the authenticated connector protocol rather than reach these local routes from a browser.

The active model is selected through runtime model/provider configuration. The normal runtime path does not split traffic into simple/complex tiers; changing the model should be a configuration or instance/channel policy choice, not a hard-coded branch.

## Runtime Flow

```text
User channel
  WeChat
  Web portal

Runtime entry
  src/channels/weixin-message-bridge.ts
  src/routes/portal.ts
  src/portal/connector.ts

Reasoning
  src/runtime/agent.ts
  src/mastra/run-turn.ts
  src/runtime/agent-instructions.ts
  templates/skills/

Deterministic service APIs
  Platform APIs
  sandbox APIs
  watch-rule APIs
  review APIs
  market data services

State
  SQLite service tables
  user workspace yaml/jsonl/md files
  review artifacts under reviews/
```

## Service Boundary

The service is the machine room. Keep these responsibilities in code and SQLite/local runtime state:

- Platform operations.
- WeChat login, listener, and push queue.
- Scheduler, scheduled market-watch briefs, reviews, data-quality jobs, and deterministic rule inspection.
- Market data fetching, source telemetry, and source-quality reporting.
- Sandbox tokens, permissions, confirmations, and audit.
- Shared onboarding service contract used by both MCP and compatibility HTTP adapters, so state progression and durable writes have one implementation.
- Onboarding drafts, confirmation binding, frozen commit snapshots, retryable background application, and completion notifications. Workspace onboarding files change only after the final draft commit succeeds.
- Local HTTP APIs used by Platform, portal connector, operations, and compatibility callers. They are not exposed in workspace prompts or skills.
- `invest-agent-service-tools` MCP server is the only **service-owned** surface exposed to Codex ACP sessions — it carries confirmed writes (portfolio changes, onboarding, watchlist add, plan set, method-change proposals, review save, watch-rule creation) and service state reads. Write tools require explicit user confirmation and are audited by the service. In addition, the MCP registry (WP1) can assemble **trusted external read-only MCP servers** (such as `market-data-tool`, WP2) into ACP sessions for open-ended research; ACP discovers their tools dynamically via `tools/list`. The service retains admission, scope, credentials, and write boundaries.
- Canonical conversation log for user-visible web and WeChat history.

### Automation notification channels

New push jobs with `source=automation` choose their channel per user scope: `channel=qq` when the scope has a QQ recipient, otherwise `channel=weixin-mobile`. This covers result summaries and failure/recovery reminders without changing each task's `none`, summary, or conditional-delivery policy. Set `AUTOMATION_PUSH_CHANNEL=weixin-mobile` (or `wechat`) to force every new automation job onto WeChat regardless of binding. Existing jobs keep their persisted channel, and non-automation pushes remain on WeChat. `INVEST_AGENT_OFFLINE_MODE=true` blocks both external channels and also refuses to start a QQ bind.

The primary QQ recipient is the user's own bot bound from Portal settings (`/settings` → QQ 绑定, routes `GET/POST/DELETE /api/qq/binding`). The runtime requests a bind task from Tencent's QR-connect endpoint, renders the connect URL as a QR code, and polls; once the user scans and confirms in mobile QQ, Tencent returns the `appId`, `appSecret`, and the scanning user's `openid`. The runtime stores them per instance under `QQ_BOT_BINDING_DIR` (default `project-qq` beside the WeChat state directory, file mode `600`) and never returns the secret through the API. The scanning QQ account owns the created bot, so this bot can only message that account; unverified bots are not discoverable or addable by others. Every scan creates a new bot (individual QQ accounts are limited to five), so a bound scope is never rebound implicitly. Bindings are keyed by `instanceId` and only honored for the user who owns the instance.

Admin-managed shared bots are the alternative. QQ uses the official Bot C2C proactive-message API, with credentials resolved only at runtime and never committed: set `QQ_BOT_APP_ID` and `QQ_BOT_APP_SECRET`, or leave both unset to read `QQ_BOT_CREDENTIALS_PATH` (default `/Users/combo/MyFile/my-data/combo-ai-os/.dsh-home/.credentials.yaml`). In this mode a scope counts as a QQ recipient only when `QQ_BOT_USER_OPENID_MAP` names the user or `QQ_BOT_USER_OPENID` is set; a credential file's own `userOpenid` is never treated as a recipient for everyone, because that would deliver every user's notifications to one QQ account. At delivery time the sender resolves the recipient from `QQ_BOT_USER_OPENID_MAP`, then `QQ_BOT_USER_OPENID`, then the enabled account in `QQ_BOT_STATE_PATH` (default `qq/state.json` beside the credential file), then the credential record's `userOpenid`. Missing QQ configuration at delivery time fails the job permanently instead of waiting for a WeChat conversation.

### QQ inbound chat (2026-12-04)

Portal-bound QQ bots are bidirectional. `src/channels/qq-gateway.ts` keeps one official WebSocket Gateway connection per bound instance: IDENTIFY with the C2C intent (`1 << 25`), heartbeat per the Hello interval plus a 90s inbound liveness watchdog, exponential-backoff reconnect (5s base, 60s cap; reconnect re-IDENTIFYs without RESUME). The manager reconciles connections against `QQ_BOT_BINDING_DIR` every 30s and gets immediate `notifyBindingChanged` pings from the bind session (`onBindingSaved` / `onBindingCleared`). Inbound `C2C_MESSAGE_CREATE` events are deduplicated by `msg_id` (the platform redelivers) and dispatched to `src/channels/qq-inbound.ts`, which resolves scope from the binding file (instance owner must match the binding user), persists user/assistant rows with `channel="qq"` under conversation `qq-<instanceId>`, and runs the same Agent main path as WeChat (`handleMessage` with `channel: "qq"`). Replies prefer passive delivery (`msg_id` + `msg_seq` 1..4 within the 60-minute window); the 5th chunk onward, and any chunk rejected with passive-quota codes (40034128/40034005), falls back to proactive messages; duplicate-seq rejections (40054005) count as delivered. QQ attachments are ignored (text only). The gateway starts with the runtime (skipped in offline mode) and stops in the shutdown sequence.

Do not reintroduce service-level triage, fast-lane classification, onboarding short-circuiting, review intent detection, or context-packet wrapping for normal WeChat messages. Those behaviors belong in workspace AGENTS.md, skills, and user config.

### Complete strategy backtest (T-826)

A complete backtest is a one-shot asynchronous run started from the conversation through the `backtest.*` service tools; it never reuses automation tasks, creates a schedule or pushes. Invest owns strategy references, frozen protocol versions (one explicit confirmation per strategy version), frozen judgments, provenance, user runs, audit and result publication. The engine (`qsse-qlib`) owns data admission, immutable snapshots and Qlib account-level execution. The four QSSE tools are declared `serviceOnlyTools` on the external registration and are hidden from the model-facing toolset: the service reaches them through its own MCP client, so scope, confirmation and provenance cannot be bypassed. The runtime stamps each tool turn with the model that actually executed it and the turn's run-basis; without both, freezing a protocol or a judgment is refused. On startup, runs left unfinished by a restart are finalized when the engine already finished and otherwise marked `interrupted`; nothing is resubmitted. Trading records are stored only when the user explicitly asks and confirms (`operation.record`); a finished backtest never writes one.

## Workspace Boundary

The workspace is the product-level isolation unit. User-specific investment artifacts should live there unless a source-of-truth document explicitly says they remain service-owned.

Typical workspace-owned artifacts:

- `AGENTS.md` and all `.codex/skills`, including copies originally seeded from the product template.
- Portfolio, watchlist, and stock plans.
- Investment model and trading strategies.
- Method notes and review viewpoints.
- Behavior events and method-change candidates.
- User-created composite indicator YAML or sandbox scripts.
- Review artifacts and generated reports.

The template is a seed and an optional update catalog, not the authority for an existing Workspace. Compatibility checks may report that a newer template version exists, but they do not replace user-evolved Skills. Hard guarantees such as scope, confirmation, audit, scheduler gates, and push behavior are enforced by the service/MCP layer.

This does not mean every user-owned Workspace file needs its own MCP tool. After an exact draft and a later explicit confirmation, the Agent may maintain user-owned methods, Skills, knowledge, ordinary reports, and research scripts inside its Workspace. Named domain tools are reserved for deterministic state consumed or executed by the service, such as portfolio allocation, rules, schedules, onboarding state, and publication contracts.

Research and market-evidence instructions describe the facts and quality needed rather than maintaining MCP read-tool inventories. The Agent discovers current read capabilities from MCP descriptions and schemas. Transactional workflows such as onboarding, confirmed writes, explicit-rule creation, and review publication retain precise service contracts until their multi-step state machines can be discovered with equal reliability.

The table-level split is defined in [table-ownership.md](./table-ownership.md).

## Scheduler Boundary

The scheduler is service-owned. It scans schedules and watch configuration, then invokes the Mastra runtime or deterministic rule inspection as needed. Per WP4, the scheduler only triggers and delivers — it does not pre-orchestrate research (legacy pre-aggregation, tool allowlists, and forced fallback briefs are behind `SCHEDULED_*_LEGACY_ORCH` flags, default off).

There are two different runtime lines:

- `market-watch`: scheduled brief/summary work that may return `NO_PUSH` (precise `NO_PUSH` → no delivery; no forced fallback brief in the new path).
- `rule-alert-check`: deterministic rule inspection. Per WP5/WP6/WP8, `price_cross` is the only active rule type and uses the narrow `getRulePrices` fact interface (batched per tick); the 8 non-price rule types (ma/macd/kdj/rsi/boll/wr/volume/near_plan) are retired (deprecated, creation blocked). `market_watch_snapshots` writes are frozen (WP7); historical rows are retained.

Rule inspection does not read legacy `alerts` rows, does not mean "intraday touched high", and does not imply close-confirmation semantics. It evaluates the facts available at the scheduler tick, records audit/event state, and pushes according to priority and cooldown. If `market-watch` and `rule-alert-check` hit in the same scheduler tick, rule inspection still records events but suppresses the separate rule push to avoid duplicate WeChat noise.

The current watch runtime source is [watch-runtime-phased-implementation.md](./watch-runtime-phased-implementation.md). Historical stage briefs and design notes are archived and are not current implementation inputs.

## Portal Boundary

The user portal is a separate cloud entrance. It is not a Platform rewrite.

```text
Browser
  -> cloud portal login/chat/history
  -> cloud Relay
  <-> local portal connector
  -> local canonical conversation log
  -> workspace-scoped ACP
```

This repository owns the local side:

- `GET /api/portal/health`
- `GET /api/portal/conversations`
- `GET /api/portal/conversations/:conversationId`
- `POST /api/portal/conversations/:conversationId/messages`
- `npm run portal:connector`
- `conversation_sessions` and `conversation_messages` as the local authority

The cloud portal may mirror conversation history for UX, but it must not become the source of truth, read local files, access workspace state directly, or expose Platform management commands.

### File retention & library governance

Portal file lifecycle is service-owned and deterministic. User uploads (Portal/WeChat images and documents) keep bytes for 7 days via the authoritative `conversation_attachments.expires_at` column, then only metadata remains. Ordinary AI chat artifacts are written under `deliveries/**` and remain 7-day `transient_generated` until the user explicitly saves them. `reviews.save` output and `artifacts.publish` calls with `saveToMyFiles=true` are promoted to permanent `durable_library` when their MIME is allowlisted and size is `<= 1 MiB`; supported formal files are registered in `user_assets`, so they appear in “我的文件”. Workspace `reports/**` is reserved for Workspace-native reports rather than ordinary Portal delivery. During the internal development phase, scoped conversation artifacts may also expose the user's raw `config/**` files, including the automatically published `config/portfolio.yaml`; these files are conversation-only and do not enter the curated library. The model never decides importance — the service layer enforces the retention result from explicit publication intent, source, size, and MIME. Raw `memory/*.jsonl`, `financials/companies/**`, Skills, audit/task/alerts and the full Workspace filesystem remain outside the artifact delivery surface.

The daily attachment-cleanup and 30-day trash-purge jobs run through the scheduler with `scheduled_task_runs` locks. The first real production cleanup is gated behind `FILE_RETENTION_CLEANUP_ENABLED=true` plus a backup + dry-run + explicit operator confirmation. See `package.json` for `retention:*` commands; the original implementation work package is archived under `docs/archive/portal/2026-07/`.

## Platform Boundary

Platform is the internal operations surface for assistant/workspace management, holdings/watchlist/plans/reviews read-only summaries, rule inspection, source quality, audit, and connector-related admin workflows. It has two preset roles: `owner` has authorized administrative access; `partner` is read-only and sees only anonymized operating and quality summaries, never raw conversations or customer investment content. The legacy local Dashboard page was retired on 2026-07-16; `/dashboard` now 301-redirects to `/platform`. `/admin/weixin` likewise 301s to `/platform#instances`; nothing in the repository links to either legacy entry, and whether to remove the two routes is still undecided.

Platform is not the public user portal.

## Data Source Policy

Use local reliable data services first, AI external search second, and explicit data gap last. MVP should not assume expensive paid financial data. If a market fact cannot be obtained from a reliable source, say what is missing instead of filling the gap.

The accepted decision is [data-source-policy-decision.md](./data-source-policy-decision.md).

## Read Next

- New contributor: [../AGENTS.md](../AGENTS.md), then choose a task channel in [README.md](./README.md).
- Runtime work: [watch-runtime-phased-implementation.md](./watch-runtime-phased-implementation.md), [table-ownership.md](./table-ownership.md), [23-multi-user-sandbox-design.md](./23-multi-user-sandbox-design.md).
- Portal current contract: [user-portal.md](./user-portal.md). Exact connector schemas: [user-portal-protocol.md](./user-portal-protocol.md). Initial design and acceptance documents are archived and provide historical context only.
- Platform work: [platform-partner-admin-design.md](./platform-partner-admin-design.md).
- Onboarding work: [onboarding-draft-commit-design.md](./onboarding-draft-commit-design.md), [service-tools-mcp.md](./service-tools-mcp.md).
- Investment workflow work: [investment-model-design.md](./investment-model-design.md), [trading-strategy-design.md](./trading-strategy-design.md), [04-core-workflows.md](./04-core-workflows.md).
