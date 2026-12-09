import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { hashPlatformPassword } from "../src/lib/platform-password.js";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
const serviceToken = `platform-auth-unit-token-${process.pid}-${Date.now()}`;
process.env.INVEST_AGENT_API_TOKEN = serviceToken;

type Auth = typeof import("../src/lib/platform-auth.js");
let auth: Auth;
let dbModule: typeof import("../src/db/index.js");
let schema: typeof import("../src/db/schema.js");

// 这些函数只拿请求头与客户端地址，不需要真实的 Fastify 请求对象。
const request = { ip: "10.0.0.9", headers: { "user-agent": "platform-auth-unit" } } as unknown as FastifyRequest;
const withHeaders = (headers: Record<string, string>) => ({ ip: "10.0.0.9", headers }) as unknown as FastifyRequest;

function createAccount(options: { roles: string[]; status?: string; lockedUntil?: string | null }) {
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const account = { userId: `platform-auth-unit-${suffix}`, username: `auth-unit-${suffix}`, password: `auth-unit-password-${suffix}` };
  const now = new Date().toISOString();
  dbModule.sqlite
    .prepare(`
      INSERT INTO platform_users (id, username, display_name, password_hash, status, must_change_password, failed_login_count, locked_until, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
    `)
    .run(account.userId, account.username, "Auth Unit", hashPlatformPassword(account.password), options.status ?? "active", options.lockedUntil ?? null, now, now);
  for (const role of options.roles) {
    dbModule.sqlite
      .prepare("INSERT INTO platform_user_roles (platform_user_id, role_id, created_at) VALUES (?, ?, ?)")
      .run(account.userId, role, now);
  }
  return account;
}

function authenticate(account: { username: string; password: string }, password = account.password) {
  return auth.authenticatePlatformUser({ username: account.username, password, request });
}

async function loginEvents(username: string) {
  const rows = await dbModule.db
    .select({ result: schema.platformLoginEvents.result, reason: schema.platformLoginEvents.reason, userId: schema.platformLoginEvents.platformUserId })
    .from(schema.platformLoginEvents)
    .where(eq(schema.platformLoginEvents.username, username))
    .orderBy(schema.platformLoginEvents.id);
  return rows;
}

function userRow(userId: string) {
  return dbModule.sqlite
    .prepare("SELECT status, failed_login_count, locked_until FROM platform_users WHERE id = ?")
    .get(userId) as { status: string; failed_login_count: number; locked_until: string | null };
}

before(async () => {
  dbModule = await import("../src/db/index.js");
  schema = await import("../src/db/schema.js");
  auth = await import("../src/lib/platform-auth.js");
});

// 平台账号鉴权的关键判断由这里的用例固定，每一条都用变异验证过（把判断改反，这里会变红）。
// 没有固定的只有不影响行为的几处：显示名与用户名的回退、服务令牌与本机旧会话的须改密标记。
test("权限判定：没有身份一律没有权限；通配权限什么都可以；其余按权限名", () => {
  assert.equal(auth.hasPlatformPermission(null, "overview.read"), false);
  const base = { userId: "u", username: "u", displayName: "u", role: "partner" as const, mustChangePassword: false, authType: "account" as const };
  assert.equal(auth.hasPlatformPermission({ ...base, permissions: [] }, "overview.read"), false);
  assert.equal(auth.hasPlatformPermission({ ...base, permissions: ["overview.read"] }, "overview.read"), true);
  assert.equal(auth.hasPlatformPermission({ ...base, permissions: ["overview.read"] }, "customers.sensitive.read"), false);
  assert.equal(auth.hasPlatformPermission({ ...base, role: "owner", permissions: ["*"] }, "customers.sensitive.read"), true);
});

test("登录成功：角色决定权限（合作方只有名单内的权限，拥有者通配），并记一条成功事件", async () => {
  const partner = createAccount({ roles: ["partner"] });
  const partnerLogin = await authenticate(partner);
  assert.equal(partnerLogin.ok, true);
  if (partnerLogin.ok) {
    assert.equal(partnerLogin.context.authType, "account");
    assert.equal(partnerLogin.context.role, "partner");
    assert.deepEqual(partnerLogin.context.permissions, ["overview.read", "customers.read", "quality.read", "operations.read", "cost.read"]);
    assert.equal(partnerLogin.context.userId, partner.userId);
    assert.equal(partnerLogin.mustChangePassword, false);
    assert.ok(partnerLogin.id, "登录成功要签发会话");
  }
  assert.deepEqual(await loginEvents(partner.username), [{ result: "success", reason: "login", userId: partner.userId }]);

  const owner = createAccount({ roles: ["owner"] });
  const ownerLogin = await authenticate(owner);
  assert.equal(ownerLogin.ok, true);
  if (ownerLogin.ok) {
    assert.equal(ownerLogin.context.role, "owner");
    assert.deepEqual(ownerLogin.context.permissions, ["*"]);
  }

  // 同时拥有两个角色时按拥有者算。
  const both = createAccount({ roles: ["partner", "owner"] });
  const bothLogin = await authenticate(both);
  assert.equal(bothLogin.ok, true);
  if (bothLogin.ok) {
    assert.equal(bothLogin.context.role, "owner");
    assert.deepEqual(bothLogin.context.permissions, ["*"]);
    // 按会话查身份（已登录之后的每次请求）同样按拥有者算。
    const fromSession = await auth.getPlatformAuthContext(withHeaders({ cookie: `invest_agent_platform_auth=${bothLogin.id}` }));
    assert.equal(fromSession?.role, "owner");
    assert.deepEqual(fromSession?.permissions, ["*"]);
  }
});

test("登录失败的每种原因都返回对应的错误码，并记一条带原因的登录事件", async () => {
  const unknown = `auth-unit-nobody-${process.pid}-${Date.now()}`;
  assert.deepEqual(await authenticate({ username: unknown, password: "whatever-password" }), { ok: false, error: "INVALID_CREDENTIALS" });
  assert.deepEqual(await loginEvents(unknown), [{ result: "failure", reason: "invalid_credentials", userId: null }]);

  const disabled = createAccount({ roles: ["owner"], status: "disabled" });
  assert.deepEqual(await authenticate(disabled), { ok: false, error: "ACCOUNT_DISABLED" });
  assert.deepEqual(await loginEvents(disabled.username), [{ result: "failure", reason: "account_disabled", userId: disabled.userId }]);

  const wrongPassword = createAccount({ roles: ["owner"] });
  assert.deepEqual(await authenticate(wrongPassword, "not-the-password"), { ok: false, error: "INVALID_CREDENTIALS" });
  assert.equal(userRow(wrongPassword.userId).failed_login_count, 1);
  assert.deepEqual(await loginEvents(wrongPassword.username), [{ result: "failure", reason: "invalid_credentials", userId: wrongPassword.userId }]);

  const locked = createAccount({ roles: ["owner"], lockedUntil: new Date(Date.now() + 60_000).toISOString() });
  assert.deepEqual(await authenticate(locked), { ok: false, error: "ACCOUNT_LOCKED" }, "锁定期间密码正确也不放行");
  assert.deepEqual(await loginEvents(locked.username), [{ result: "failure", reason: "account_locked", userId: locked.userId }]);

  const roleless = createAccount({ roles: [] });
  assert.deepEqual(await authenticate(roleless), { ok: false, error: "ROLE_MISSING" });
  assert.deepEqual(await loginEvents(roleless.username), [{ result: "failure", reason: "role_missing", userId: roleless.userId }]);
});

test("锁定到期后恢复登录，并清零失败计数", async () => {
  const expired = createAccount({ roles: ["owner"], lockedUntil: new Date(Date.now() - 60_000).toISOString() });
  dbModule.sqlite.prepare("UPDATE platform_users SET failed_login_count = 3 WHERE id = ?").run(expired.userId);
  const result = await authenticate(expired);
  assert.equal(result.ok, true);
  assert.equal(userRow(expired.userId).failed_login_count, 0);
  assert.equal(userRow(expired.userId).locked_until, null);
});

test("连续 5 次密码错误后锁定账号", async () => {
  const brute = createAccount({ roles: ["owner"] });
  for (let attempt = 1; attempt <= 4; attempt++) {
    assert.deepEqual(await authenticate(brute, "wrong-password"), { ok: false, error: "INVALID_CREDENTIALS" }, `第 ${attempt} 次`);
  }
  assert.deepEqual(await authenticate(brute, "wrong-password"), { ok: false, error: "ACCOUNT_LOCKED" }, "第 5 次触发锁定");
  const lockedUntil = Date.parse(userRow(brute.userId).locked_until ?? "");
  assert.ok(lockedUntil > Date.now(), "锁定时间应当在将来");
  assert.deepEqual(await authenticate(brute), { ok: false, error: "ACCOUNT_LOCKED" }, "锁定期间用对的密码也放不进来");
  const events = await loginEvents(brute.username);
  assert.deepEqual(events.slice(0, 4).map((event) => event.reason), ["invalid_credentials", "invalid_credentials", "invalid_credentials", "invalid_credentials"]);
  assert.equal(events[4]?.reason, "too_many_attempts");
});

test("会话：有效会话换来账号身份；过期、撤销、账号停用后都不再算身份", async () => {
  const owner = createAccount({ roles: ["owner"] });
  const login = await authenticate(owner);
  assert.equal(login.ok, true);
  if (!login.ok) return;
  const cookie = `invest_agent_platform_auth=${login.id}`;

  const context = await auth.getPlatformAuthContext(withHeaders({ cookie }));
  assert.equal(context?.authType, "account");
  assert.equal(context?.sessionId, login.id);
  assert.equal(context?.userId, owner.userId);
  assert.equal(context?.role, "owner");
  assert.equal(await auth.getPlatformAuthContext(withHeaders({})), null, "没有凭据就没有身份");
  assert.equal(await auth.hasPersistentPlatformSession(undefined), false);
  assert.equal(await auth.hasPersistentPlatformSession("invest_agent_platform_auth=not-a-session"), false);
  assert.equal(await auth.hasPersistentPlatformSession(cookie), true);

  dbModule.sqlite.prepare("UPDATE platform_sessions SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", login.id);
  assert.equal(await auth.getPlatformAuthContext(withHeaders({ cookie })), null, "过期会话");
  assert.equal(await auth.hasPersistentPlatformSession(cookie), false);

  const second = await authenticate(owner);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  const secondCookie = `invest_agent_platform_auth=${second.id}`;
  assert.equal(await auth.revokePlatformSession(withHeaders({ cookie: "invest_agent_platform_auth=nothing" })), false, "撤销不存在的会话如实返回 false");
  assert.equal(await auth.revokePlatformSession(withHeaders({ cookie: secondCookie })), true);
  assert.equal(await auth.revokePlatformSession(withHeaders({ cookie: secondCookie })), false, "同一会话只能撤销一次");
  assert.equal(await auth.getPlatformAuthContext(withHeaders({ cookie: secondCookie })), null, "撤销后的会话");

  const third = await authenticate(owner);
  assert.equal(third.ok, true);
  if (!third.ok) return;
  dbModule.sqlite.prepare("UPDATE platform_users SET status = 'disabled' WHERE id = ?").run(owner.userId);
  assert.equal(await auth.getPlatformAuthContext(withHeaders({ cookie: `invest_agent_platform_auth=${third.id}` })), null, "账号停用后会话随之失效");
});

test("服务令牌换来拥有者身份，与账号会话区分", async () => {
  const context = await auth.getPlatformAuthContext(withHeaders({ authorization: `Bearer ${serviceToken}` }));
  assert.equal(context?.authType, "service_token");
  assert.equal(context?.role, "owner");
  assert.deepEqual(context?.permissions, ["*"]);
  assert.equal(context?.userId, "service-token");
});
