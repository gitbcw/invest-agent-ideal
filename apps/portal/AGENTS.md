# Invest Agent Portal Agent Guide

## Repository Role

This repository is the cloud user Portal: Next.js UI/API, authentication, SQLite conversation mirror, WebSocket Relay and mock connector. The runtime at this repository's root (`src/`) owns canonical conversations, the Mastra workspace, local SQLite, user workspaces and the real connector.

Do not import runtime internals or turn Portal into a second investment runtime. Browser requests must use authenticated Portal APIs and structured connector commands. The import boundary is enforced by the repository-root check `check:guardrails`.

## Current Product Contract

- Production serves a fixed public IP over plain HTTP (`http://118.145.115.197:23657`); no domain is filed. Do not require HTTPS or secure-context-only APIs.
- Shell: main nav `PortalNav`, secondary column, main area. Nav labels are two characters. Today's nav is 问股 / 选股 / 回测 / 复盘 / 待办 / 任务 / 文件 / 策略 / 技能 / 设置.
- 选股 `/screen` configures the Agent context for screening schemes (automation tasks named 「选股 · …」, params in the instruction's leading 【选股参数】 line) and visualizes the latest screening workbook. The Agent screens (quant tools first, then per-stock checks); the page never computes conditions.
- 回测 `/backtest` lists runs through the read-only `backtest.runs.list`. A run with a published artifact reuses the chart report; a run without one shows status only.
- 复盘 is `/review` (below). `/` is the decision home (real APIs only; a 15s timeout degrades per block). `/reports` groups library reports by research object and reuses the artifact viewer. Neither is in the main nav. `new=1&prompt=` prefills the chat composer without sending.
- The right rail is a document preview area: it only hosts multi-tab preview/download of conversation artifacts. There is no workspace file tree and no `workspace.file.list/get` surface.
- Images, including SVG, open in the full-screen lightbox. Markdown and safe HTML open in deduplicated right-rail tabs.
- The web UI cannot edit, rename, move or delete workspace files; users request file changes through the AI conversation. Browser read-only access is not the AI filesystem boundary. Runtime write controls belong to the runtime.
- The right rail starts closed, remains resizable, and must preserve open tabs across collapse/expand. Artifact-open state is a one-shot request, not persistent selected-file state.
- Files the assistant produces during a turn the user started on this page (send or regenerate) open by themselves: on desktop widths (`lg` and up), when that turn's reply settles, the last openable artifact of the new reply opens as the active tab and the other cards stay clickable. Leaving the conversation and coming back while the turn is still running keeps this. Entering a conversation never opens anything by itself, so history loading, loading an earlier page, a refresh or remount (including a turn recovered by polling afterwards) and a turn that landed while the user was elsewhere all leave the rail closed.
- Auto-open never fires for images (they keep the lightbox), files the rail cannot render (their durable `previewMode` is `unsupported`, except xlsx: the runtime marks it `unsupported` too, but the artifact route parses the workbook and the rail shows it as a table, so it opens) or phone widths (the rail is a full-screen overlay there), nor after the user has collapsed the rail or stopped the turn; a failed reply ends it too. "Openable" follows the same `isXlsxFile` check the artifact route uses; the rules live in `src/components/chat/artifact-auto-open.ts`. Its `artifact.event` `open` record carries `reason: "source=auto"` so audits can tell it from a user click.
- `/review` is a read-only view of review methods and their persisted results: a method is a user asset whose contract is drafted by the Agent in chat and frozen after one confirmation. The page reads only `review.methods.list`, `review.method.get`, `review.result.get` and `review.series.get`, derives its layout from the contract (conclusion → metric cards → charts → status list → drill-down detail → text → data notes) and never computes a review figure. Missing numbers show «—» and are never filled; chart type and metric are per-device display preferences in localStorage, not contract changes. Running a review or changing a method happens through chat or the bound automation task.
- A published backtest report (`backtest-*.xlsx`) renders in the rail as an interactive chart report by default, with the workbook table and download kept as explicit exits. All numbers come from the run's frozen terminal state through the read-only `backtest.report.view`; the front end never recomputes account figures (its only derivation is the drawdown curve; the max-drawdown figure stays the summary's). Other xlsx artifacts keep the plain workbook preview.
- `/pwa/mg` is an anonymous, experimental personal dashboard built from a registered profile and clearly labelled sample data. It must not read sessions, connector data or protected APIs, and an arbitrary `/pwa/:profile` value must remain 404. Per-device visibility/density overrides stay in localStorage. The fixed-IP HTTP page remains fully usable; installation, Service Worker and offline reload are secure-context enhancements only, and their caches must never include Portal APIs, login pages or real user data.

## Engineering Rules

- Prefer existing protocol schemas in `src/lib/protocol/` and chat helpers over parallel contracts.
- Never expose connector tokens, absolute paths, workspace roots or cross-user scope fields.
- Keep asynchronous preview/download flows terminal: success or visible error/retry, never permanent loading.
- Preserve remote `.env`, `data/`, databases and logs during ordinary deployment. The exclusion list and the deploy scripts are checked by the repository-root check `check:guardrails`.

## Verification

For normal changes run:

```bash
npm run typecheck
npm test
npm run build
git diff --check
```

When a change touches a page or a component's behavior, run the UI verification for that area and look at the report before asking for review:

```bash
npx tsx scripts/verify/index.mts <area>        # one or more areas; no argument runs all (about 20 minutes)
npx tsx scripts/verify/index.mts --check-coverage
```

It starts an isolated Portal (own ports, own database, own build directory, mock connector), drives real user paths, and writes evidence to `.tmp/verify-portal/latest/<area>/report.html`: for each step the user-level action, what should be seen, what was actually seen, and a screenshot. Scenarios live in `scripts/verify/scenarios/`, mock data in `src/lib/mock/extra/`. Every page route must be claimed by a scenario or registered as manual-only; `check:ui-coverage` fails otherwise and is part of the repository-root `verify` chain.

For an already-running loopback runtime/Portal, `scripts/verify/runtime.mts <onboarding|mirror>` attaches without starting or stopping services. Set `PORTAL_ACCEPTANCE_BASE`, `PORTAL_ACCEPTANCE_USER` and `PORTAL_ACCEPTANCE_PASS`; onboarding also requires `PORTAL_ACCEPTANCE_DB` pointing to the isolated runtime SQLite for mandatory read-only persistence checks. Reports go to `.tmp/verify-portal/runtime/<mode>/`. Model failures and missing fixtures remain failed steps, never skipped passes.

When a UI change alters what a user sees, update the matching scenario in the same commit and keep the expectation honest: a step that cannot be verified locally fails with the reason ("验不了：…"), it does not pass. A failing step that reflects a real product defect is left failing until the defect is fixed.

Local development uses `npm run dev` on `http://127.0.0.1:3100` plus `npm run dev:mock` or the real local connector. Production code deployment uses `scripts/deploy-volcano.sh` from the repository root (the `volcano-ops` skill describes the flow), followed by `/api/health`, public HTTP login, PM2 and fresh error-log checks.

Production deployment does not authorize a Git push or data migration. Do not replace production Portal data or runtime workspaces as part of a code release.

Historical plans and completed acceptance records belong under `docs/archive/`; current operational facts belong in `README.md` and `docs/production-runbook.md` here, and in the repository-root `docs/user-portal-protocol.md`.
