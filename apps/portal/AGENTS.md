# Invest Agent Portal Agent Guide

## Repository Role

This repository is the cloud user Portal: Next.js UI/API, authentication, SQLite conversation mirror, WebSocket Relay and mock connector. The sibling `invest-agent-ideal` runtime owns canonical conversations, workspace ACP execution, local SQLite, user workspaces and the real connector.

Do not import runtime internals or turn Portal into a second investment runtime. Browser requests must use authenticated Portal APIs and structured connector commands.

## Current Product Contract

- Production must support fixed public IP plus HTTP at `http://118.145.115.197:23657`; no filed domain is available. Do not require HTTPS or secure-context-only APIs.
- The right rail is a document preview area: it only hosts multi-tab preview/download of conversation artifacts. The workspace file tree was removed (2026-10-08 用户裁决); there is no `workspace.file.list/get` surface anymore.
- Images, including SVG, open in the full-screen lightbox. Markdown and safe HTML open in deduplicated right-rail tabs.
- The web UI cannot edit, rename, move or delete workspace files. Users request file changes through the AI conversation.
- Browser read-only access is not the AI filesystem boundary. Runtime write controls belong to `invest-agent-ideal`.
- The right rail starts closed, remains resizable, and must preserve open tabs across collapse/expand. Artifact-open state is a one-shot request, not persistent selected-file state.
- Files the assistant produces during a turn the user started on this page (send or regenerate) open by themselves (T-828): on desktop widths (`lg` and up), when that turn's reply settles, the last openable artifact of the new reply opens as the active tab and the other cards stay clickable. Leaving the conversation and coming back while the turn is still running keeps this. Entering a conversation never opens anything by itself, so history loading, loading an earlier page, a refresh or remount (including a turn recovered by polling afterwards) and a turn that landed while the user was elsewhere all leave the rail closed.
- Auto-open never fires for images (they keep the lightbox), files the rail cannot render (their durable `previewMode` is `unsupported`, except xlsx: the runtime marks it `unsupported` too, but the artifact route parses the workbook and the rail shows it as a table, so it opens) or phone widths (the rail is a full-screen overlay there), nor after the user has collapsed the rail or stopped the turn; a failed reply ends it too. "Openable" follows the same `isXlsxFile` check the artifact route uses; the rules live in `src/components/chat/artifact-auto-open.ts`. Opening reuses the card's open path, and its `artifact.event` `open` record carries `reason: "source=auto"` so audits can tell it from a user click.
- The review page (`/review`) is a read-only derived view of workbook-backed automation tasks. It never writes, never guesses a number the workbook does not contain (rows whose layout differs from the header stay partly empty and are flagged), and keeps ECharts in a lazy chunk loaded only on that page.
- A published backtest report (`backtest-*.xlsx`, T-832) renders in the rail as an interactive chart report by default, with the workbook table and download kept as explicit exits. All numbers come from the run's frozen terminal state via the read-only `backtest.report.view` command; the front end never recomputes account figures (its only derivation is the drawdown curve, while the max-drawdown figure stays the summary's). A run without a publishable result shows status only — never quantified numbers. Other xlsx artifacts keep the plain workbook preview; there is no run-list page or standing entry point.

## Engineering Rules

- Prefer existing protocol schemas in `src/lib/protocol/` and chat helpers over parallel contracts.
- Never expose connector tokens, absolute paths, workspace roots or cross-user scope fields.
- Keep asynchronous preview/download flows terminal: success or visible error/retry, never permanent loading.
- Preserve remote `.env`, `data/`, databases and logs during ordinary deployment.
- Keep historical plans and completed acceptance records under `docs/archive/`; current operational facts belong in `README.md`, `user-portal-protocol.md` and `docs/production-runbook.md`.

## Verification

For normal changes run:

```bash
npm run typecheck
npm test
npm run build
git diff --check
```

Local development uses `npm run dev` on `http://127.0.0.1:3100` plus `npm run dev:mock` or the real local connector. Production code deployment uses `npm run deploy:volcano`, followed by `/api/health`, public HTTP login, PM2 and fresh error-log checks.

Production deployment does not authorize a Git push or data migration. Do not replace production Portal data or runtime workspaces as part of a code release.
