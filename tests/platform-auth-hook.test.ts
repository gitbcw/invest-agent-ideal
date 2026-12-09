import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
process.env.PLATFORM_WEIXIN_AUTO_START = "false";
const serviceToken = `platform-auth-hook-token-${process.pid}-${Date.now()}`;
process.env.INVEST_AGENT_API_TOKEN = serviceToken;

type DbModule = typeof import("../src/db/index.js");
type AuditRow = { action: string; status: string; permission: string | null; userId: string | null; role: string | null; route: string };
type Account = { userId: string; username: string; password: string; role: "owner" | "partner"; cookie: string; login: { json: () => unknown } };
type SendOptions = { cookie?: string; headers?: Record<string, string>; payload?: InjectOptions["payload"]; remoteAddress?: string };

// 只挂平台路由、不挂服务端的全局服务鉴权钩子：这里要验证的是平台路由自己的那一道门——
// 它不依赖外层就应当拒绝没有身份的请求，并把放行、拒绝、要求改密都写进审计。
// 每个用例对应钩子或登录相关路由里的一条判断：把那条判断改反，这里会变红。
let app: FastifyInstance;
let dbModule: DbModule;
let platformAdminAuditLogs: typeof import("../src/db/schema.js").platformAdminAuditLogs;

async function auditRowsFor(requestId: string): Promise<AuditRow[]> {
  return dbModule.db
    .select({
      action: platformAdminAuditLogs.action,
      status: platformAdminAuditLogs.status,
      permission: platformAdminAuditLogs.permission,
      userId: platformAdminAuditLogs.platformUserId,
      role: platformAdminAuditLogs.role,
      route: platformAdminAuditLogs.route,
    })
    .from(platformAdminAuditLogs)
    .where(eq(platformAdminAuditLogs.requestId, requestId));
}

let accountSeq = 0;
async function createAccount(options: { role: "owner" | "partner"; mustChangePassword?: boolean; ip?: string }): Promise<Account> {
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const username = `auth-hook-${options.role}-${suffix}`;
  const password = `auth-hook-password-${suffix}`;
  const userId = `platform-auth-hook-${suffix}`;
  const now = new Date().toISOString();
  const { hashPlatformPassword } = await import("../src/lib/platform-password.js");
  dbModule.sqlite
    .prepare(`
      INSERT INTO platform_users (id, username, display_name, password_hash, status, must_change_password, failed_login_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', ?, 0, ?, ?)
    `)
    .run(userId, username, "Auth Hook", hashPlatformPassword(password), options.mustChangePassword ? 1 : 0, now, now);
  dbModule.sqlite
    .prepare("INSERT INTO platform_user_roles (platform_user_id, role_id, created_at) VALUES (?, ?, ?)")
    .run(userId, options.role, now);
  // 登录接口按来源地址限流：每个账号默认用自己的来源地址，互不占用次数。
  const seq = accountSeq++;
  const { response: login } = await send("POST", "/api/platform/auth/login", { payload: { username, password }, remoteAddress: options.ip ?? `10.7.${Math.floor(seq / 250)}.${(seq % 250) + 1}` });
  assert.equal(login.statusCode, 200, login.body);
  return { userId, username, password, role: options.role, cookie: String(login.headers["set-cookie"]).split(";")[0] ?? "", login };
}

// 审计行按请求 ID 取回。Fastify 默认的请求 ID 是进程内的顺序号（req-1、req-2…），
// 别的测试写进同一张表的行会撞号，所以每个请求自带全局唯一的 ID。
let requestSeq = 0;
async function send(method: "GET" | "POST", url: string, options: SendOptions = {}) {
  const requestId = `auth-hook-${process.pid}-${requestSeq++}`;
  const injectOptions: InjectOptions = { method, url, headers: { "x-request-id": requestId, ...options.headers, ...(options.cookie ? { cookie: options.cookie } : {}) } };
  if (options.remoteAddress) injectOptions.remoteAddress = options.remoteAddress;
  if (options.payload !== undefined) injectOptions.payload = options.payload;
  const response = await app.inject(injectOptions);
  return { response, audit: await auditRowsFor(requestId) };
}
const get = (url: string, options: Omit<SendOptions, "payload"> = {}) => send("GET", url, options);
const loginAs = (username: string, password: string, remoteAddress: string) =>
  send("POST", "/api/platform/auth/login", { payload: { username, password }, remoteAddress });
const serviceAuth = { authorization: `Bearer ${serviceToken}` };

before(async () => {
  dbModule = await import("../src/db/index.js");
  ({ platformAdminAuditLogs } = await import("../src/db/schema.js"));
  const { registerPlatformRoutes } = await import("../src/routes/platform.js");
  app = Fastify({ genReqId: (request) => String(request.headers["x-request-id"]) });
  registerPlatformRoutes(app);
});

after(async () => {
  await app.close();
});

test("没有身份的请求：登录相关接口与其余平台接口都返回 401，也不写审计", async () => {
  const attempts = [
    { method: "GET", url: "/api/platform/auth/me" },
    { method: "POST", url: "/api/platform/auth/logout", payload: {} },
    { method: "GET", url: "/api/platform/partner/overview" },
    { method: "GET", url: "/api/platform/instances" },
  ] as const;
  for (const attempt of attempts) {
    const { response, audit } = await send(attempt.method, attempt.url, "payload" in attempt ? { payload: attempt.payload } : {});
    assert.equal(response.statusCode, 401, `${attempt.url}: ${response.body}`);
    assert.deepEqual(response.json(), { ok: false, error: "platform authentication required" }, attempt.url);
    assert.deepEqual(audit, [], `${attempt.url} 没有身份，不写审计`);
  }
});

test("伪造或不匹配的会话 Cookie 不算身份", async () => {
  const { response, audit } = await get("/api/platform/partner/overview", { cookie: "invest_agent_platform_auth=not-a-session" });
  assert.equal(response.statusCode, 401, response.body);
  assert.deepEqual(audit, []);
});

test("首次登录须改密码的账号：返回 428，并记一条 password_change_required 审计", async () => {
  const account = await createAccount({ role: "owner", mustChangePassword: true });
  const { response, audit } = await get("/api/platform/partner/overview", { cookie: account.cookie });
  assert.equal(response.statusCode, 428, response.body);
  assert.deepEqual(response.json(), { ok: false, error: "password change required" });
  assert.deepEqual(audit, [
    { action: "password_change_required", status: "denied", permission: null, userId: account.userId, role: "owner", route: "/api/platform/partner/overview" },
  ]);
});

test("没有对应权限的账号：返回 403 并带权限名，记一条 permission_denied 审计", async () => {
  const partner = await createAccount({ role: "partner" });
  const { response, audit } = await get("/api/platform/instances", { cookie: partner.cookie });
  assert.equal(response.statusCode, 403, response.body);
  assert.deepEqual(response.json(), { ok: false, error: "platform permission denied", permission: "customers.sensitive.read" });
  assert.deepEqual(audit, [
    { action: "permission_denied", status: "denied", permission: "customers.sensitive.read", userId: partner.userId, role: "partner", route: "/api/platform/instances" },
  ]);
});

test("有权限的访问：放行并记一条 allowed 审计，合作方接口记为 partner_read_aggregate", async () => {
  const owner = await createAccount({ role: "owner" });
  const partner = await createAccount({ role: "partner" });
  const ownerAccess = await get("/api/platform/instances", { cookie: owner.cookie });
  assert.equal(ownerAccess.response.statusCode, 200, ownerAccess.response.body);
  assert.deepEqual(ownerAccess.audit, [
    { action: "platform_route_access", status: "allowed", permission: "customers.sensitive.read", userId: owner.userId, role: "owner", route: "/api/platform/instances" },
  ]);
  const partnerAccess = await get("/api/platform/partner/quality", { cookie: partner.cookie });
  assert.equal(partnerAccess.response.statusCode, 200, partnerAccess.response.body);
  assert.deepEqual(partnerAccess.audit, [
    { action: "partner_read_aggregate", status: "allowed", permission: "quality.read", userId: partner.userId, role: "partner", route: "/api/platform/partner/quality" },
  ]);
});

test("审计写不进去时拒绝服务（503）；没有身份、没有权限、须改密的响应不受影响", async () => {
  const owner = await createAccount({ role: "owner" });
  const partner = await createAccount({ role: "partner" });
  const mustChange = await createAccount({ role: "owner", mustChangePassword: true });
  dbModule.sqlite.exec("CREATE TRIGGER auth_hook_audit_down BEFORE INSERT ON platform_admin_audit_logs BEGIN SELECT RAISE(ABORT, 'audit unavailable for test'); END");
  try {
    const blocked = await get("/api/platform/instances", { cookie: owner.cookie });
    assert.equal(blocked.response.statusCode, 503, blocked.response.body);
    assert.deepEqual(blocked.response.json(), { ok: false, error: "platform audit unavailable" });

    assert.equal((await get("/api/platform/instances")).response.statusCode, 401);
    assert.equal((await get("/api/platform/instances", { cookie: partner.cookie })).response.statusCode, 403);
    assert.equal((await get("/api/platform/instances", { cookie: mustChange.cookie })).response.statusCode, 428);
  } finally {
    dbModule.sqlite.exec("DROP TRIGGER auth_hook_audit_down");
  }
  const recovered = await get("/api/platform/instances", { cookie: owner.cookie });
  assert.equal(recovered.response.statusCode, 200, recovered.response.body);
});

test("关闭平台鉴权时，登录相关接口与合作方接口整体返回 404", async () => {
  const { config } = await import("../src/lib/config.js");
  const original = config.platform.authEnabled;
  config.platform.authEnabled = false;
  try {
    for (const url of ["/api/platform/auth/me", "/api/platform/partner/overview"]) {
      const { response } = await get(url);
      assert.equal(response.statusCode, 404, `${url}: ${response.body}`);
      assert.deepEqual(response.json(), { ok: false, error: "platform auth surface disabled" }, url);
    }
  } finally {
    config.platform.authEnabled = original;
  }
});

test("登录接口：缺用户名或密码、超长都返回 400；密码错误返回 401，不透露账号是否存在", async () => {
  const ip = "127.0.0.8";
  for (const payload of [
    {},
    { username: "someone" },
    { password: "whatever-password" },
    { username: "   ", password: "whatever-password" },
    { username: "u".repeat(129), password: "whatever-password" },
    { username: "someone", password: "p".repeat(257) },
  ]) {
    const { response } = await send("POST", "/api/platform/auth/login", { payload, remoteAddress: ip });
    assert.equal(response.statusCode, 400, JSON.stringify(payload).slice(0, 60));
    assert.deepEqual(response.json(), { ok: false, error: "username and password are required" });
  }
  // 上限本身是允许的：刚好 128 位用户名、256 位密码能进入登录判定。换一个来源地址，免得撞上上面的限流次数。
  const acceptedIp = "127.0.0.18";
  for (const boundary of [{ username: "u".repeat(128), password: "whatever-password" }, { username: "someone", password: "p".repeat(256) }]) {
    const { response } = await send("POST", "/api/platform/auth/login", { payload: boundary, remoteAddress: acceptedIp });
    assert.equal(response.statusCode, 401, JSON.stringify(Object.keys(boundary)).slice(0, 40));
    assert.deepEqual(response.json(), { ok: false, error: "invalid platform credentials" });
  }
  const unknown = await loginAs("no-such-account", "whatever-password", acceptedIp);
  assert.equal(unknown.response.statusCode, 401, unknown.response.body);
  assert.deepEqual(unknown.response.json(), { ok: false, error: "invalid platform credentials" });

  const account = await createAccount({ role: "owner", ip: acceptedIp });
  const wrong = await loginAs(account.username, "not-the-password", acceptedIp);
  assert.equal(wrong.response.statusCode, 401, wrong.response.body);
  assert.deepEqual(wrong.response.json(), { ok: false, error: "invalid platform credentials" });
});

test("登录接口：锁定中的账号返回 423", async () => {
  const ip = "127.0.0.9";
  const account = await createAccount({ role: "owner", ip });
  dbModule.sqlite.prepare("UPDATE platform_users SET locked_until = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), account.userId);
  const locked = await loginAs(account.username, account.password, ip);
  assert.equal(locked.response.statusCode, 423, locked.response.body);
  assert.deepEqual(locked.response.json(), { ok: false, error: "invalid platform credentials" });
});

test("登录接口：同一来源一分钟内超过 10 次返回 429，并带重试等待秒数", async () => {
  const ip = "198.51.100.1";
  for (let attempt = 1; attempt <= 10; attempt++) {
    const { response } = await loginAs("brute-force-target", "guess", ip);
    assert.equal(response.statusCode, 401, `第 ${attempt} 次: ${response.body}`);
  }
  const limited = await loginAs("brute-force-target", "guess", ip);
  assert.equal(limited.response.statusCode, 429, limited.response.body);
  assert.deepEqual(limited.response.json(), { ok: false, error: "login rate limit exceeded" });
  assert.ok(Number(limited.response.headers["retry-after"]) >= 1, "要告诉客户端等多久");
});

test("登录成功的响应带账号与是否须改密；/auth/me 返回角色与权限（不含通配），服务令牌不能当作账号会话", async () => {
  const owner = await createAccount({ role: "owner" });
  assert.deepEqual(owner.login.json(), {
    ok: true,
    user: { username: owner.username, displayName: "Auth Hook", role: "owner" },
    mustChangePassword: false,
  });
  const mustChange = await createAccount({ role: "owner", mustChangePassword: true });
  assert.equal((mustChange.login.json() as { mustChangePassword: boolean }).mustChangePassword, true);

  const partner = await createAccount({ role: "partner" });
  const partnerMe = await get("/api/platform/auth/me", { cookie: partner.cookie });
  assert.equal(partnerMe.response.statusCode, 200, partnerMe.response.body);
  assert.deepEqual(partnerMe.response.json(), {
    ok: true,
    user: {
      username: partner.username,
      displayName: "Auth Hook",
      role: "partner",
      permissions: ["overview.read", "customers.read", "quality.read", "operations.read", "cost.read"],
    },
  });
  const ownerMe = await get("/api/platform/auth/me", { cookie: owner.cookie });
  assert.deepEqual(ownerMe.response.json(), {
    ok: true,
    user: { username: owner.username, displayName: "Auth Hook", role: "owner", permissions: [] },
  });

  const viaToken = await get("/api/platform/auth/me", { headers: serviceAuth });
  assert.equal(viaToken.response.statusCode, 401, viaToken.response.body);
  assert.deepEqual(viaToken.response.json(), { ok: false, error: "platform account session required" });
});

test("改密：只接受账号会话；新密码 8–256 位；当前密码不对返回 401 并记失败审计；改完后不再要求改密", async () => {
  const account = await createAccount({ role: "owner", mustChangePassword: true });
  const newPassword = "brand-new-password-for-auth-hook";

  const viaToken = await send("POST", "/api/platform/auth/password", { headers: serviceAuth, payload: { currentPassword: account.password, newPassword } });
  assert.equal(viaToken.response.statusCode, 401, viaToken.response.body);
  assert.deepEqual(viaToken.response.json(), { ok: false, error: "platform account session required" });

  const tooShort = await send("POST", "/api/platform/auth/password", { cookie: account.cookie, payload: { currentPassword: account.password, newPassword: "short" } });
  assert.equal(tooShort.response.statusCode, 400, tooShort.response.body);
  assert.deepEqual(tooShort.response.json(), { ok: false, error: "new password must be 8-256 characters" });

  const wrongCurrent = await send("POST", "/api/platform/auth/password", { cookie: account.cookie, payload: { currentPassword: "not-the-password", newPassword } });
  assert.equal(wrongCurrent.response.statusCode, 401, wrongCurrent.response.body);
  assert.deepEqual(wrongCurrent.response.json(), { ok: false, error: "invalid current password" });
  assert.deepEqual(wrongCurrent.audit, [{ action: "password_change", status: "failure", permission: null, userId: account.userId, role: "owner", route: "/api/platform/auth/password" }]);

  const changed = await send("POST", "/api/platform/auth/password", { cookie: account.cookie, payload: { currentPassword: account.password, newPassword } });
  assert.equal(changed.response.statusCode, 200, changed.response.body);
  assert.deepEqual(changed.response.json(), { ok: true });
  assert.deepEqual(changed.audit, [{ action: "password_change", status: "allowed", permission: null, userId: account.userId, role: "owner", route: "/api/platform/auth/password" }]);

  assert.equal((await get("/api/platform/partner/overview", { cookie: account.cookie })).response.statusCode, 200, "改密后同一会话可以访问平台接口");
  assert.equal((await loginAs(account.username, newPassword, "127.0.0.6")).response.statusCode, 200, "新密码能登录");
  assert.equal((await loginAs(account.username, account.password, "127.0.0.6")).response.statusCode, 401, "旧密码失效");
});

test("退出登录：撤销会话并记一条 logout 审计；之后这份会话不再有效", async () => {
  const owner = await createAccount({ role: "owner" });
  const logout = await send("POST", "/api/platform/auth/logout", { cookie: owner.cookie });
  assert.equal(logout.response.statusCode, 200, logout.response.body);
  assert.deepEqual(logout.response.json(), { ok: true, revoked: true });
  assert.deepEqual(logout.audit, [{ action: "logout", status: "allowed", permission: null, userId: owner.userId, role: "owner", route: "/api/platform/auth/logout" }]);
  assert.equal((await get("/api/platform/partner/overview", { cookie: owner.cookie })).response.statusCode, 401, "撤销后的会话");
  assert.equal((await get("/api/platform/auth/me", { cookie: owner.cookie })).response.statusCode, 401);
});

test("本机旧会话：能按拥有者访问平台接口，但不能当作账号会话查资料或改密", async () => {
  const { createPlatformSession } = await import("../src/lib/platform-session.js");
  const options = { cookie: `invest_agent_platform_session=${createPlatformSession().id}`, remoteAddress: "127.0.0.1" };
  const overview = await get("/api/platform/partner/overview", options);
  assert.equal(overview.response.statusCode, 200, overview.response.body);
  assert.deepEqual(overview.audit, [
    { action: "partner_read_aggregate", status: "allowed", permission: "overview.read", userId: "legacy-local", role: "owner", route: "/api/platform/partner/overview" },
  ]);
  const required = { ok: false, error: "platform account session required" };
  const me = await get("/api/platform/auth/me", options);
  assert.equal(me.response.statusCode, 401, me.response.body);
  assert.deepEqual(me.response.json(), required);
  const password = await send("POST", "/api/platform/auth/password", { ...options, payload: { currentPassword: "whatever-password", newPassword: "brand-new-password" } });
  assert.equal(password.response.statusCode, 401, password.response.body);
  assert.deepEqual(password.response.json(), required);
  const logout = await send("POST", "/api/platform/auth/logout", { ...options, payload: {} });
  assert.equal(logout.response.statusCode, 200, logout.response.body);
  assert.deepEqual(logout.response.json(), { ok: true, revoked: false }, "旧会话不在持久会话表里，撤销不到");
});
