import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
process.env.INVEST_AGENT_API_TOKEN = `partner-redaction-token-${process.pid}-${Date.now()}`;
process.env.PLATFORM_BOOTSTRAP_USERNAME = "owner";
process.env.PLATFORM_BOOTSTRAP_PASSWORD = `owner-password-${process.pid}-${Date.now()}`;
process.env.PLATFORM_ANONYMIZATION_SECRET = `partner-redaction-secret-${process.pid}-${Date.now()}`;
process.env.PLATFORM_WEIXIN_AUTO_START = "false";

test("partner cost breakdown buckets instances as cus_ keys, never groups by user, and blanks scope filters", async () => {
  const { sqlite } = await import("../src/db/index.js");
  const { hashPlatformPassword } = await import("../src/lib/platform-password.js");
  const { createServer } = await import("../src/server.js");
  const app = await createServer();
  const suffix = `${process.pid}-${Date.now()}`;
  const partnerUsername = `partner-cost-${suffix}`;
  const partnerPassword = `partner-password-${suffix}`;
  const now = new Date().toISOString();

  try {
    const { ensureDefaultAiInstanceForUser } = await import("../src/lib/user-identity.js");
    const userId = `cost-owner-${suffix}`;
    const { instanceId } = await ensureDefaultAiInstanceForUser(userId, "mastra", "脱敏测试用户");
    const insertTrace = sqlite.prepare(`
      INSERT INTO agent_traces (trace_id, user_id, project_id, instance_id, conversation_id, channel, user_text, mode, status, created_at, agent_model, total_tokens, input_tokens, output_tokens, cost_amount)
      VALUES (?, ?, 'invest-agent', ?, ?, 'web', 'x', 'chat', 'success', ?, 'test-model', 100, 60, 40, 0.5)
    `);
    insertTrace.run(`cost-trace-a-${suffix}`, userId, instanceId, `c-${suffix}`, now);
    insertTrace.run(`cost-trace-b-${suffix}`, userId, instanceId, `c-${suffix}`, now);

    sqlite.prepare(`
      INSERT INTO platform_users (id, username, display_name, password_hash, status, must_change_password, failed_login_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', 0, 0, ?, ?)
    `).run(`platform-partner-${suffix}`, partnerUsername, "Partner Cost", hashPlatformPassword(partnerPassword), now, now);
    sqlite.prepare("INSERT INTO platform_user_roles (platform_user_id, role_id, created_at) VALUES (?, 'partner', ?)").run(`platform-partner-${suffix}`, now);

    const login = await app.inject({ method: "POST", url: "/api/platform/auth/login", payload: { username: partnerUsername, password: partnerPassword } });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = String(login.headers["set-cookie"]).split(";")[0];

    for (const groupBy of ["instance", "user"] as const) {
      const response = await app.inject({
        method: "GET",
        url: `/api/platform/audit/usage?groupBy=${groupBy}&userId=${encodeURIComponent(userId)}&instanceId=${encodeURIComponent(instanceId)}`,
        remoteAddress: "203.0.113.10",
        headers: { cookie },
      });
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json();
      const groups = body.agentUsage.groups as Array<{ bucket: string; customerLabel?: string; totalTokens: number }>;
      const { createHmac } = await import("node:crypto");
      const expectedKey = "cus_" + createHmac("sha256", process.env.PLATFORM_ANONYMIZATION_SECRET!).update(instanceId).digest("hex").slice(0, 12);
      // Partner 不能按明文 scope 筛选：响应里是全部客户的桶，其中本实例的用量落在它自己的客户键下。
      const own = groups.filter((group) => group.bucket === expectedKey);
      assert.equal(own.length, 1, "all usage of the instance falls into its own customer bucket");
      assert.equal(own[0]!.totalTokens, 200);
      assert.equal(typeof own[0]!.customerLabel, "string");
      for (const group of groups) assert.match(String(group.bucket), /^cus_[a-f0-9]{12}$/, "every bucket is a customer key");
      assert.deepEqual(body.filters, { userId: "", instanceId: "", days: 30, groupBy: "instance" }, "scope filters are not echoed back");
      assert.deepEqual(
        { userId: body.agentUsage.filters.userId, instanceId: body.agentUsage.filters.instanceId },
        { userId: "", instanceId: "" },
        "the nested usage filters are not echoed back either",
      );
      assert.ok(!JSON.stringify(groups).includes(instanceId) && !JSON.stringify(groups).includes(userId), "group rows must not carry plaintext scope ids");
      assert.ok(!JSON.stringify(body).includes(userId) && !JSON.stringify(body).includes(instanceId), "the whole response carries no plaintext scope ids");
    }
  } finally {
    await app.close();
  }
});
