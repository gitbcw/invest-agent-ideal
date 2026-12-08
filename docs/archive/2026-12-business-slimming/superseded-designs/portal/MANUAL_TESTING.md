# Portal Manual Testing

> Current as of 2026-07-26. The retired curated-library/delete acceptance is archived at `docs/archive/manual-testing/MANUAL_TESTING-2026-07-25.md`.

## Local Setup

```bash
npm run seed
npm run dev
npm run dev:mock
```

Open `http://127.0.0.1:3100/chat` and sign in with a seeded test account. For real connector testing, start the local `invest-agent-ideal` runtime and connector instead of relying on mock-only behavior.

## Core Chat

1. Unauthenticated `/chat` redirects to `/login`.
2. Valid login opens conversation history; invalid credentials fail without leaking account state.
3. New conversation, send, waiting state, assistant reply and refresh persistence work.
4. Slow, failed and offline connector states reach explicit UI states; offline disables sending while cached history remains readable.
5. Left sidebar collapse preserves new-chat, search and user-menu access. Conversation rows remain clearly separated and selected state is visible.

## Workspace And Preview

1. Initial chat load does not open the right rail.
2. The workspace folder control opens the right rail and tree; folders start collapsed rather than recursively expanded.
3. The tree contains only Markdown, HTML and supported images. Verify hidden/runtime paths such as `.git`, `.state`, `.trash`, `.env*`, SQLite, logs, build output, caches and `node_modules` are absent.
4. Markdown opens in a right-rail tab. HTML opens in the sandboxed HTML viewer.
5. PNG/JPEG/WebP/SVG from either a conversation or the workspace opens directly in the full-screen lightbox and never creates a document tab.
6. Repeated clicks on the same workspace file activate one existing tab; they do not create duplicates.
7. Closing the final tab leaves it closed. Wait through at least one assistant-status refresh and confirm the file does not reopen.
8. A conversation artifact with `workspacePath` expands its ancestor folders, scrolls to and highlights the matching file.
9. A conversation-only artifact opens without expanding or changing the workspace tree.
10. Collapse and reopen the workspace tree. Its folder control moves between the tree header and document header, and the tree changes document width rather than floating above it.
11. Drag the right divider and verify the layout stays stable at desktop widths. The first-open chat-to-right-rail allocation is approximately `1:1.2`.
12. No workspace item exposes edit, rename, move or delete controls. Legacy artifact delete API routes return `405`.

## Artifact Auto-Open (T-828)

The steps below can be run unattended against a local mock-mode Portal (`npm run seed && npm run dev`, plus `npm run dev:mock` in a second terminal): `npm run acceptance:auto-open-browser` drives the xlsx, bin and html turns in headless Chrome and exits non-zero on any failed check.

With `npm run dev:mock` running, a prompt containing `mock:artifact=<modes>` (comma-separated `md`, `html`, `png`, `csv`, `xlsx`, `bin`) makes the mock reply carry those files. Prompts without the marker behave as before.

1. Desktop, new conversation: send `生成一份报告 mock:artifact=html`. When the reply settles the right rail opens by itself with the HTML tab active; no card click is needed.
2. Send `mock:artifact=md,html,png`: three cards appear, the HTML opens, and the image does not open the lightbox.
3. Send `mock:artifact=xlsx`: the right rail opens by itself with the workbook rendered as a table. The runtime marks xlsx `unsupported`, so this case is the one that tells "the rail cannot render it" apart from "the runtime's previewMode is unsupported".
4. Send `mock:artifact=png`, then `mock:artifact=bin`: nothing opens; the lightbox and the "暂不支持预览" tab stay behind a click.
4. Open `持仓风险快检` (its last reply carries a Markdown file), load an earlier page, reload the page and switch conversations: the right rail stays closed every time. Clicking its card still opens it.
5. Restart the mock with `npm run mock:slow` (12 s replies). Send `mock:artifact=html` and reload the page before the reply lands: the reply is recovered by polling and the right rail stays closed.
6. Still in slow mode, open any card so the right rail is visible, send `mock:artifact=html` and collapse the rail while the reply is pending: it stays collapsed when the reply lands. The next send opens it again.
7. Clicking a card still opens it and dragging the divider still works; collapsing ("折叠工作区") closes the rail as before.

## HTTP Production Compatibility

Run the same preview checks against `http://118.145.115.197:23657` after deployment:

- Markdown/HTML loads or reaches a visible retryable error.
- Every image type, including SVG, opens in the lightbox.
- Attachment and artifact checksum validation succeeds without `crypto.subtle`.
- No view remains indefinitely on “加载制品中...”.

## Automated Baseline

```bash
npm run typecheck
npm test
npm run build
git diff --check
```

After production deployment also verify:

```bash
curl -fsS http://127.0.0.1:23657/api/health
curl -sS -o /dev/null -w '%{http_code}\n' http://118.145.115.197:23657/login
pm2 describe mastra-portal
```
