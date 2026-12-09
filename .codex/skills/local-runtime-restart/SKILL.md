---
name: local-runtime-restart
description: Restart and verify the local Invest Agent runtime. Use when the user asks to start, restart, refresh, or recover the local service, when the local port is occupied, or when a running local service needs a reload.
---
# Local Runtime Restart
Operate the local development runtime only. The local service is `npm run dev` from the repository root (`tsx watch src/index.ts`). It reloads on source changes by itself, so a restart is only needed after a crash, a stuck process, an environment change, or a port conflict. The port is `22655` unless `PORT` is set in `.env`.

## Guardrails
- Treat this as local-only. Do not apply these commands to Volcano Cloud or another host.
- Do not print `.env`, tokens, connector URLs, or raw logs that may include credentials.
- Do not kill a listener before identifying its parent: a process manager recreates it.
- Do not stop unrelated processes.

## Workflow
1. Find the listener and its owner:
```bash
lsof -nP -iTCP:<port> -sTCP:LISTEN
ps -p <listener-pid> -o pid=,ppid=,command=
```
   If the parent is a process manager, restart through it. The process name and port come from the manager's config, not from this page: `pm2 list`, and for PM2 with this repository's `ecosystem.config.js` the name is `invest-agent-mastra` on port `23655`.
2. Start the service from the repository root:
```bash
npm run dev
```
3. Verify the new process owns the port and the service is healthy:
```bash
curl -fsS http://127.0.0.1:<port>/health
lsof -nP -iTCP:<port> -sTCP:LISTEN
```
4. On failure, inspect errors without relaying sensitive content:
```bash
npm run logs:errors
```

Report the process state, health response, listening port, and any actionable error category.

## Port Conflict
If the port is occupied by this repository's own stale service, stop that process and continue. If it belongs to another application or to a manager-managed service you did not identify, stop and report the owner rather than killing it.

## Separate Experiment Runtime
`npm run mastra:local` starts a separate experiment runtime on port `23656`. Restart it by stopping that process and re-running the command; the workflow above is for the main service.
