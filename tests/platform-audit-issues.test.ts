import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
process.env.INVEST_AGENT_API_TOKEN = `audit-issues-token-${process.pid}-${Date.now()}`;
process.env.PLATFORM_BOOTSTRAP_USERNAME = "owner";
process.env.PLATFORM_BOOTSTRAP_PASSWORD = `owner-password-${process.pid}-${Date.now()}`;
process.env.PLATFORM_ANONYMIZATION_SECRET = `audit-issues-secret-${process.pid}-${Date.now()}`;
process.env.PLATFORM_WEIXIN_AUTO_START = "false";

test("audit issuesOnly keeps failed pushes and finished non-successful runs, but not in-flight claimed runs", async () => {
  const { sqlite } = await import("../src/db/index.js");
  const { createServer } = await import("../src/server.js");
  const app = await createServer();
  const suffix = `${process.pid}-${Date.now()}`;
  const userId = `audit-issues-${suffix}`;
  const instanceId = `invest-agent-${userId}`;
  const now = new Date().toISOString();

  try {
    const pushStatuses = ["failed", "dead", "expired", "retry", "sent", "pending"];
    for (const status of pushStatuses) {
      sqlite.prepare(`
        INSERT INTO push_jobs (id, user_id, instance_id, message, status, next_retry_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(`audit-push-${status}-${suffix}`, userId, instanceId, `probe ${status}`, status, now, now, now);
    }
    const runStatuses = ["error", "failed", "success", "succeeded", "skipped", "claimed"];
    for (const status of runStatuses) {
      sqlite.prepare(`
        INSERT INTO scheduled_task_runs (task_key, task_type, user_id, instance_id, scheduled_for, status, claimed_at, created_at, updated_at)
        VALUES (?, 'audit_probe', ?, ?, ?, ?, ?, ?, ?)
      `).run(`audit-run-${status}-${suffix}`, userId, instanceId, now, status, now, now, now);
    }

    // 自建 owner 账号：测试库跨次保留，bootstrap 账号的密码不一定是本次设置的那个。
    const { hashPlatformPassword } = await import("../src/lib/platform-password.js");
    const username = `audit-owner-${suffix}`;
    const password = `audit-owner-password-${suffix}`;
    sqlite.prepare(`
      INSERT INTO platform_users (id, username, display_name, password_hash, status, must_change_password, failed_login_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', 0, 0, ?, ?)
    `).run(`platform-owner-${suffix}`, username, "Audit Owner", hashPlatformPassword(password), now, now);
    sqlite.prepare("INSERT INTO platform_user_roles (platform_user_id, role_id, created_at) VALUES (?, 'owner', ?)").run(`platform-owner-${suffix}`, now);
    const login = await app.inject({ method: "POST", url: "/api/platform/auth/login", payload: { username, password } });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const response = await app.inject({
      method: "GET",
      url: `/api/platform/audit?issuesOnly=true&userId=${encodeURIComponent(userId)}&instanceId=${encodeURIComponent(instanceId)}&limit=120`,
      remoteAddress: "127.0.0.1",
      headers: { cookie },
    });
    assert.equal(response.statusCode, 200, response.body);
    const items = response.json().items as Array<Record<string, unknown>>;
    const probeIds = items.map((item) => String(item.id)).filter((id) => id.endsWith(suffix));
    assert.deepEqual(
      probeIds.map((id) => id.slice("audit-".length, id.length - suffix.length - 1)).sort(),
      ["push-dead", "push-expired", "push-failed", "run-error", "run-failed"],
    );
    assert.ok(!probeIds.includes(`audit-run-claimed-${suffix}`), "在途 claimed 运行不算异常");
  } finally {
    await app.close();
  }
});
