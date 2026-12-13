import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
const apiToken = `wizard-portfolio-token-${process.pid}-${Date.now()}`;
process.env.INVEST_AGENT_API_TOKEN = apiToken;

type PortfolioRow = { portfolioJson?: string };
type PreferenceRow = { preferencesJson?: string };
type Projection = {
  cash?: unknown;
  accounts?: unknown[];
  stockPlans?: unknown[];
  holdings?: Array<Record<string, unknown>>;
  watchlist?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

let sqlite: import("better-sqlite3").Database;

const readProjection = (userId: string, instanceId: string): Projection => {
  const row = sqlite.prepare(
    "SELECT portfolio_json AS portfolioJson FROM mastra_portfolio_states WHERE user_id=? AND project_id='invest-agent' AND instance_id=?",
  ).get(userId, instanceId) as PortfolioRow | undefined;
  return row?.portfolioJson ? JSON.parse(row.portfolioJson) as Projection : {};
};

const readPreferences = (userId: string, instanceId: string): Record<string, unknown> => {
  const row = sqlite.prepare(
    "SELECT preferences_json AS preferencesJson FROM mastra_runtime_preferences WHERE user_id=? AND project_id='invest-agent' AND instance_id=?",
  ).get(userId, instanceId) as PreferenceRow | undefined;
  return row?.preferencesJson ? JSON.parse(row.preferencesJson) as Record<string, unknown> : {};
};

async function fixture() {
  const { createServer } = await import("../src/server.js");
  const db = await import("../src/db/index.js");
  sqlite = db.sqlite;
  const app = await createServer();
  const complete = (userId: string, payload: Record<string, unknown> = {}) => app.inject({
    method: "POST",
    url: "/api/onboarding/wizard/complete",
    headers: { authorization: `Bearer ${apiToken}` },
    payload: { userId, style: "skip", ...payload },
  });
  return { app, complete, db };
}

test("wizard saves mixed holdings/watchlist and completion state, preserving existing projection fields", async () => {
  const { app, complete, db } = await fixture();
  const userId = `wizard-portfolio-${process.pid}-${Date.now()}`;
  try {
    const { ensureDefaultProjectForUser } = await import("../src/platform/project-registry.js");
    const scope = await ensureDefaultProjectForUser(userId);
    const now = new Date().toISOString();
    db.sqlite.prepare(
      "INSERT INTO mastra_portfolio_states (user_id,project_id,instance_id,portfolio_json,source_path,source_checksum,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(userId, scope.projectId, scope.instanceId, JSON.stringify({
      cash: 12345,
      accounts: [{ id: "existing-account" }],
      stockPlans: [{ code: "000001", support: 10 }],
      holdings: [{ name: "旧名称", code: "600519", shares: 100, cost: 1600, custom: "keep" }],
      watchlist: [{ name: "平安银行", code: "000001", trigger: "保留" }],
      customRoot: { keep: true },
    }), "test", "test", now, "test", now, now);
    db.sqlite.prepare(
      "INSERT INTO mastra_runtime_preferences (user_id,project_id,instance_id,preferences_json,source_checksums_json,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(userId, scope.projectId, scope.instanceId, JSON.stringify({
      schedules: { daily_review: { default_time: "18:45" } },
      notification: { preference: { mode: "low_disturbance" } },
      watch: { mode: "default" },
      onboardingState: { status: "in_progress", current_step: "portfolio", notes: "keep notes", steps: { watch_rules: { done: false, completed_at: null } } },
    }), "{}", now, "test", now, now);

    const payload = { portfolioText: "贵州茅台 600519 成本 1700\n宁德时代 300750 观察\n平安银行 000001" };
    const first = await complete(userId, payload);
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json().portfolioDraft, { parsed: 3, holdings: 2, watchlist: 1 });

    const projection = readProjection(userId, scope.instanceId);
    assert.equal(projection.cash, 12345);
    assert.deepEqual(projection.accounts, [{ id: "existing-account" }]);
    assert.deepEqual(projection.stockPlans, [{ code: "000001", support: 10 }]);
    assert.deepEqual(projection.customRoot, { keep: true });
    assert.equal(projection.holdings?.length, 2);
    const moutai = projection.holdings?.find((row) => row.code === "600519");
    assert.equal(moutai?.name, "贵州茅台");
    assert.equal(moutai?.shares, 100);
    assert.equal(moutai?.cost, 1600);
    assert.equal(moutai?.custom, "keep");
    assert.match(String(moutai?.notes), /成本 1700/);
    assert.equal(projection.holdings?.find((row) => row.code === "000001")?.status, "open");
    assert.deepEqual(projection.watchlist?.map((row) => row.code), ["300750"]);
    assert.equal(projection.watchlist?.[0]?.name, "宁德时代");
    assert.equal(projection.watchlist?.[0]?.shares, undefined);

    const preferences = readPreferences(userId, scope.instanceId);
    const state = preferences.onboardingState as { status?: string; current_step?: string; completed_at?: string; notes?: string; steps?: Record<string, { done?: boolean }> };
    assert.equal(state.status, "completed");
    assert.equal(state.current_step, "completed");
    assert.ok(state.completed_at);
    assert.equal(state.notes, "keep notes");
    assert.equal(state.steps?.watch_rules?.done, false);
    assert.deepEqual(preferences.schedules, { daily_review: { default_time: "18:45" } });
    assert.deepEqual(preferences.notification, { preference: { mode: "low_disturbance" } });

    const status = await app.inject({ method: "GET", url: `/api/onboarding/wizard/status?userId=${userId}&instanceId=${scope.instanceId}`, headers: { authorization: `Bearer ${apiToken}` } });
    assert.equal(status.statusCode, 200, status.body);
    assert.equal(status.json().needsOnboarding, false);
    assert.equal(status.json().state.status, "completed");

    const replay = await complete(userId, payload);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(readProjection(userId, scope.instanceId).holdings?.length, 2);
    assert.equal(readProjection(userId, scope.instanceId).watchlist?.length, 1);
    const replayedState = readPreferences(userId, scope.instanceId).onboardingState as { completed_at?: string };
    assert.equal(replayedState.completed_at, state.completed_at);
  } finally {
    await app.close();
  }
});

test("wizard rejects an invalid portfolio line before creating strategy, tasks, portfolio or completion state", async () => {
  const { app, complete, db } = await fixture();
  const userId = `wizard-invalid-portfolio-${process.pid}-${Date.now()}`;
  try {
    const response = await complete(userId, { portfolioText: "贵州茅台 600519\n这一行没有代码" });
    assert.equal(response.statusCode, 400, response.body);
    assert.match(response.body, /第 2 行/);
    const { ensureDefaultProjectForUser } = await import("../src/platform/project-registry.js");
    const scope = await ensureDefaultProjectForUser(userId);
    assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM automation_tasks WHERE user_id=?").get(userId) as { n: number }).n, 0);
    assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM mastra_project_profiles WHERE user_id=?").get(userId) as { n: number }).n, 0);
    assert.deepEqual(readProjection(userId, scope.instanceId), {});
    assert.equal(readPreferences(userId, scope.instanceId).onboardingState, undefined);
  } finally {
    await app.close();
  }
});

test("portfolio and completion state roll back together when the preference write fails", async () => {
  const { app, complete, db } = await fixture();
  const userId = `wizard-rollback-${process.pid}-${Date.now()}`;
  const rawPrepare = db.sqlite.prepare.bind(db.sqlite);
  let injected = false;
  try {
    db.sqlite.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO mastra_runtime_preferences")) {
        injected = true;
        throw new Error("injected preference write failure");
      }
      return rawPrepare(sql);
    }) as typeof db.sqlite.prepare;
    const response = await complete(userId, { portfolioText: "贵州茅台 600519" });
    assert.notEqual(response.statusCode, 200, "the injected failure must reach the caller");
    assert.equal(injected, true);
  } finally {
    db.sqlite.prepare = rawPrepare;
    await app.close();
  }
  const { ensureDefaultProjectForUser } = await import("../src/platform/project-registry.js");
  const scope = await ensureDefaultProjectForUser(userId);
  assert.deepEqual(readProjection(userId, scope.instanceId), {});
  assert.deepEqual(readPreferences(userId, scope.instanceId), {});
});

test("concurrent wizard portfolio saves merge different codes without lost updates", async () => {
  const { app, db } = await fixture();
  const userId = `wizard-concurrent-${process.pid}-${Date.now()}`;
  try {
    const { ensureDefaultProjectForUser } = await import("../src/platform/project-registry.js");
    const project = await ensureDefaultProjectForUser(userId);
    const scope = { userId, projectId: project.projectId, instanceId: project.instanceId };
    const { parseOnboardingWizardPortfolio, saveOnboardingWizardPortfolio } = await import("../src/services/onboarding-wizard-portfolio.js");
    await Promise.all([
      saveOnboardingWizardPortfolio(scope, parseOnboardingWizardPortfolio("贵州茅台 600519")),
      saveOnboardingWizardPortfolio(scope, parseOnboardingWizardPortfolio("宁德时代 300750 观察")),
    ]);
    const projection = readProjection(userId, scope.instanceId);
    assert.deepEqual(projection.holdings?.map((row) => row.code), ["600519"]);
    assert.deepEqual(projection.watchlist?.map((row) => row.code), ["300750"]);
    const state = readPreferences(userId, scope.instanceId).onboardingState as { status?: string };
    assert.equal(state.status, "completed");
    assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM mastra_portfolio_states WHERE user_id=?").get(userId) as { n: number }).n, 1);
  } finally {
    await app.close();
  }
});
