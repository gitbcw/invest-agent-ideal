# User Portal Current Contract

> Status: current as of 2026-11-29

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

## Review View (T-823)

`/review` 是复盘工作簿的只读图表视图。工作簿是唯一事实源，页面是它的派生读模型，不写任何数据，也不替用户改投资口径。

- 入口：侧栏「复盘」；桌面与手机同一路由，手机上页面自带返回对话的入口（非聊天页的侧栏在 640px 以下隐藏）。
- 可出图的表：update 模式且目标为 xlsx 的自动化任务，连同它全部月度工作簿（通过资产版本的 `task_id` 发现，加上当前绑定的目标）。其他用户的任务与工作簿不可见。
- 数据语义见 [user-portal-protocol.md](./user-portal-protocol.md) 的 Review Table Contract：列角色按表头推断；布局不一致的行只还原日期、名称、涨跌幅并打标，其余留空；跨月重复只留一行。
- 页面：时间范围按交易日计（近5日 / 近10日 / 近1月 / 近3月 / 全部）、指标切换；当日排行（可前后切换交易日）、行业趋势（最多 6 个行业叠加）、行业×日期热度；点任一条 / 点 / 格打开明细面板，按需再取该行文本列。地址栏同步 `task`、`range`、`metric`、`date`、`industry`，可深链分享。
- 「数据说明」如实列出覆盖的行与交易日、每类质量问题及代表日期、工作簿清单、去重与名称归并情况。
- 图表用 Apache ECharts，按需引入并独立成懒加载分包（`/review` 首屏 JS 约 110 kB，分包 gzip 后约 227 kB），不进聊天页；图表包裹层使用独立层叠上下文，悬浮提示不得压过明细面板。
- 验证：`apps/portal` 下 `npm run acceptance:review-browser`（mock connector，真实 Chrome）覆盖 390×844、768×1024、1440×900、视口实时变化、深链、下钻与接口鉴权。

## Semantic Context Handoff

File, strategy, installed Skill, automation task and actionable reminder views expose a shared “在对话中继续” entry. The handoff sends only an opaque object ID and, when available, an exact version ID to Chat; the selected object is shown as a removable context chip rather than copied into the message text.

The Portal label is display-only. Before a turn reaches the Agent, the connector resolves every reference again within the authenticated `userId` / `projectId` / `instanceId` scope, replaces the label with canonical metadata and rejects missing, cross-scope or stale-version references. Object bytes and full content remain behind the existing controlled tools; selecting a reference grants no extra read or write permission and never implies adoption, modification, enablement or execution.

## Protocol And Lifecycle

Standalone webpage reports explicitly requested by a user are stored under `reports/html/` and published in the same Agent turn. They are permanent `durable_library` assets when they satisfy the existing MIME and 1 MiB limits. Existing semantic reports remain under their daily, weekly, monthly or company directories regardless of whether their rendering format is Markdown or HTML.

The historical `artifact.library.list` and `artifact.delete.prepare/confirm` commands no longer define the Portal file browser. The connector does not advertise deletion capabilities, and legacy Portal delete routes return `405`. Artifact retention, attachment expiry and hidden trash remain runtime lifecycle concerns; they do not grant browser-side file management.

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
