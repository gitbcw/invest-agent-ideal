# Production Runbook

This runbook covers current `mastra-portal` production operation.

## Current Production Deployments

### Volcano Cloud

The active Volcano Cloud portal is fixed at:

- SSH target: `claude@118.145.115.197`
- Deployment directory: `/home/claude/invest-agent-mastra/apps/portal`
- Browser URL: `http://118.145.115.197:23657`
- Relay / connector URL: `ws://127.0.0.1:23658/` for the co-located Volcano `invest-agent` runtime
- Runtime model: PM2 custom server
- PM2 process: `mastra-portal`

Port meanings:

- Volcano `23657` is the public user portal HTTP port.
- Volcano `23658` is the local WebSocket Relay port used by the co-located connector.
- Volcano `22655` belongs to the separate `invest-agent` runtime, not this portal app.
- Local Mac `22648` is the recommended SSH tunnel for Platform admin access: `ssh -L 22648:127.0.0.1:22655 claude@118.145.115.197`, then open `http://127.0.0.1:22648/platform`.
- Local Mac `23657` should stay free or be treated as the public portal port number only; do not use it for Platform tunnel.

For code updates on this deployment, run from the repository root:

```bash
./scripts/deploy-volcano.sh
```

The deploy script syncs the repository tree, preserves the remote `.env`, `data/`, databases and other runtime assets, then installs, runs `next build` for `apps/portal`, restarts `mastra-portal`, and verifies `http://118.145.115.197:23657/login`. Formal releases and code rollbacks go through `npm run release:deploy` / `npm run release:rollback`; the full flow is in `.codex/skills/volcano-ops/references/server-deployment.md`.

## Process Model

Run Portal with the custom server only:

```bash
npm ci
npm run build
NODE_ENV=production npm run start
```

The custom server starts both:

- Next.js HTTP/API on `PORTAL_PORT`, default `3100`
- WebSocket Relay on `PORTAL_RELAY_PORT`, default `3199`

Do not run `scripts/start-relay.ts` as a separate production process. The HTTP API and Relay share the in-process connector registry; splitting them makes assistants appear offline.

## Required Environment

Create a production env file outside source control, for example `/etc/invest-agent-portal.env`:

```bash
NODE_ENV=production
PORTAL_PORT=3100
PORTAL_RELAY_PORT=3199
PORTAL_DB_PATH=/var/lib/invest-agent-portal/portal.db
PORTAL_JWT_SECRET=<openssl rand -hex 32>
PORTAL_CONNECTOR_TOKEN=<openssl rand -hex 32>
PORTAL_DISTRIBUTION_TOKEN=<different openssl rand -hex 32>
PORTAL_COOKIE_NAME=portal_session
PORTAL_COOKIE_SECURE=0
PORTAL_SESSION_TTL_SEC=2592000
PORTAL_EXECUTION_BUDGET_MS=1200000
PORTAL_CONNECTOR_REQUEST_TIMEOUT_MS=1215000
PORTAL_DEFAULT_ASSISTANT_ID=invest-agent-primary
PORTAL_DEFAULT_INSTANCE_ID=invest-agent-primary
PORTAL_DEFAULT_PROJECT_ID=invest-agent
PORTAL_RUNTIME_URL=http://127.0.0.1:23655
PORTAL_RUNTIME_API_TOKEN=<the runtime's INVEST_AGENT_API_TOKEN>
```

Real environment files stay on their production servers and are never committed.

Rules:

- `PORTAL_JWT_SECRET` must not be the development default.
- `PORTAL_CONNECTOR_TOKEN` must not be the development default.
- `PORTAL_DISTRIBUTION_TOKEN` must not be the development default.
- `PORTAL_DISTRIBUTION_TOKEN` must differ from `PORTAL_CONNECTOR_TOKEN`.
- `PORTAL_RUNTIME_URL` and `PORTAL_RUNTIME_API_TOKEN` are required by the routes that call the runtime directly over HTTP (`/api/wechat/binding*`, `/api/qq/binding*`, `/api/onboarding*`); the rest of the Portal goes through the Relay. Without them the proxy falls back to `127.0.0.1:23656`, the request is refused, and the binding panels spin on 「加载中…」 with no error. The Portal logs a startup warning in production when either is missing.
- Keep `/var/lib/invest-agent-portal` persistent and backed up.
- Volcano fixed-IP HTTP production requires `PORTAL_COOKIE_SECURE=0`. This is the supported baseline, not a temporary fallback. A separate deployment with a filed domain and TLS may use `PORTAL_COOKIE_SECURE=1`.

## PM2

The production process is `mastra-portal`, defined by `apps/portal/ecosystem.config.cjs` (`tsx server.ts`, `NODE_ENV=production`, logs under `apps/portal/logs/`).

```bash
cd /home/claude/invest-agent-mastra/apps/portal
pm2 start ecosystem.config.cjs
pm2 save
pm2 status
```

Code updates are deployed by `./scripts/deploy-volcano.sh` from the repository root, which installs, rebuilds and restarts the process.

## Platform Distribution

On the local invest-agent service, set:

```bash
PORTAL_DISTRIBUTION_URL=http://118.145.115.197:23657/api/internal/distribution/provision
PORTAL_DISTRIBUTION_TOKEN=<same as server PORTAL_DISTRIBUTION_TOKEN>
```

Creating a user assistant from Platform should provision the Portal account and return a temporary password that must be changed on first login.

Do not expose Platform through the user portal. On Volcano Cloud, access Platform through the local SSH tunnel on `127.0.0.1:22648`; keep `118.145.115.197:23657` reserved for the user portal.

## Backups

Back up the SQLite database and WAL files while the service is running:

```bash
mkdir -p /var/backups/invest-agent-portal
sqlite3 /var/lib/invest-agent-portal/portal.db ".backup '/var/backups/invest-agent-portal/portal-$(date +%F-%H%M%S).db'"
```

Recommended minimum:

- Hourly backups for the last 24 hours
- Daily backups for the last 14 days
- Copy backups to a different disk or object storage

Restore:

```bash
pm2 stop mastra-portal
cp /var/lib/invest-agent-portal/portal.db /var/lib/invest-agent-portal/portal.db.broken.$(date +%s)
cp /var/backups/invest-agent-portal/<backup>.db /var/lib/invest-agent-portal/portal.db
chown -R <app-user>:<app-user> /var/lib/invest-agent-portal
pm2 start mastra-portal
```

## Prelaunch Checks

Run before opening access to users:

```bash
npm run typecheck
npm test
npm run build
PORTAL_BASE=http://118.145.115.197:23657 PORTAL_USER=primary PORTAL_PASS='<password>' npx tsx scripts/smoke.ts
```

Expected:

- Bad login returns `INVALID_CREDENTIALS`
- Good login succeeds
- Assistant status is online
- Conversation history loads
- A smoke message sends successfully
- The smoke conversation is readable from Portal history

Also verify on the local invest-agent side:

```bash
curl http://118.145.115.197:23657/api/auth/me
# should return 401 without a cookie
```

## Rollback

If a deployment fails:

```bash
# from the repository root, against the previous accepted release snapshot
npm run release:rollback -- <release-id> --confirm=rollback-code-v1
```

The rollback redeploys the snapshot's code and leaves the database, `.env` and other runtime assets untouched.

If database corruption or bad migration is suspected, restore from backup before restarting.
