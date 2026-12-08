import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createCipheriv, randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

type SessionModule = typeof import("../src/channels/qq-bind-session.js");
type ConnectModule = typeof import("../src/channels/qq-connect.js");
type StoreModule = typeof import("../src/channels/qq-binding-store.js");
type BotModule = typeof import("../src/channels/qq-bot.js");

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-qq-binding-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "binding.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.QQ_BOT_BINDING_DIR = path.join(root, "qq-binding");
// 测试进程保持封闭：不读开发机上的真实 QQ 配置。
for (const name of [
  "QQ_BOT_APP_ID", "QQ_BOT_APP_SECRET", "QQ_BOT_CREDENTIALS_PATH", "QQ_BOT_STATE_PATH",
  "QQ_BOT_USER_OPENID", "QQ_BOT_USER_OPENID_MAP",
]) {
  delete process.env[name];
}

after(() => rmSync(root, { recursive: true, force: true }));

const mod = (async () => ({
  sessions: await import("../src/channels/qq-bind-session.js"),
  store: await import("../src/channels/qq-binding-store.js"),
  bot: await import("../src/channels/qq-bot.js"),
  connect: await import("../src/channels/qq-connect.js"),
}))();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function encryptSecret(plain: string, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString("base64");
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function qrDataUrl(url: string): string {
  return `data:image/png;base64,${Buffer.from(url).toString("base64")}`;
}

function qrUrl(dataUrl: string | null | undefined): string {
  return Buffer.from(String(dataUrl).split(",")[1] ?? "", "base64").toString();
}

/** 按脚本响应腾讯「扫码连接」两个接口的 fetch 替身；create_bind_task 的密钥供回传密文。 */
function qqConnectStub(polls: Array<"pending" | "expired" | "error" | "done">, options: { createFails?: boolean; withoutOpenid?: boolean } = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let key = "";
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body });
    if (url.endsWith("/lite/create_bind_task")) {
      if (options.createFails) return jsonResponse({ retcode: 1, msg: "quota exceeded" });
      key = String(body.key);
      return jsonResponse({ retcode: 0, data: { task_id: `task-${calls.length}` } });
    }
    const step = polls.shift() ?? "pending";
    if (step === "error") return new Response("boom", { status: 500 });
    if (step === "expired") return jsonResponse({ retcode: 0, data: { status: 3 } });
    if (step === "done") {
      return jsonResponse({
        retcode: 0,
        data: { status: 2, bot_appid: 123456789, bot_encrypt_secret: encryptSecret("bot-secret", key), user_openid: options.withoutOpenid ? "" : "openid-scan" },
      });
    }
    return jsonResponse({ retcode: 0, data: { status: 1 } });
  };
  return { calls, fetchImpl };
}

type ConnectStarter = NonNullable<SessionModule["QqBindSessionDependencies"]["startConnect"]>;

/** 同步回调的连接替身：会话层必须经得起连接在 stop() 里立刻回调 onFailure。 */
function connectStub(): { started: Array<{ callbacks: ConnectModule["QqConnectCallbacks"]; stopped: boolean }>; startConnect: ConnectStarter; last: () => { callbacks: ConnectModule["QqConnectCallbacks"]; stopped: boolean } } {
  const started: Array<{ callbacks: ConnectModule["QqConnectCallbacks"]; stopped: boolean }> = [];
  const startConnect: ConnectStarter = (callbacks) => {
    const entry = { callbacks, stopped: false };
    started.push(entry);
    void callbacks.onQrDisplayed(`https://q.qq.com/qqbot/openclaw/connect.html?task_id=task-${started.length}`);
    return () => {
      entry.stopped = true;
      callbacks.onFailure(new Error("已取消"));
    };
  };
  return { started, startConnect, last: () => started[started.length - 1]! };
}

async function sessionsWith(
  startConnect: ConnectStarter,
  extra: { renderQrcode?: (url: string) => Promise<string>; idleTimeoutMs?: number } = {},
): Promise<SessionModule["QqBindSessions"]> {
  const { QqBindSessions } = (await mod).sessions;
  return new QqBindSessions({
    startConnect,
    renderQrcode: extra.renderQrcode ?? (async (url) => qrDataUrl(url)),
    ...(extra.idleTimeoutMs !== undefined ? { idleTimeoutMs: extra.idleTimeoutMs } : {}),
  });
}

const unbound = { bound: false, stage: null, message: null, qrcodeDataUrl: null, boundAt: null };

// 绑定落盘在共享临时目录里，每个用例用独立实例，互不污染。
let scopeSeq = 0;
function freshScope(): { userId: string; projectId: string; instanceId: string } {
  scopeSeq += 1;
  return { userId: "user-a", projectId: "invest-agent", instanceId: `inst-${scopeSeq}` };
}

test("QR connect creates a bind task, shows its link, polls, and returns the decrypted bot credentials", async () => {
  const { connect } = await mod;
  const stub = qqConnectStub(["pending", "done"]);
  const events: string[] = [];
  let credentials: ConnectModule["QqConnectCredentials"] | undefined;
  let failure: Error | undefined;
  const stop = connect.startQqConnect({
    onSuccess: (next) => { credentials = next; events.push("success"); },
    onFailure: (error) => { failure = error; },
    onQrDisplayed: (url) => { events.push(url); },
  }, { fetchImpl: stub.fetchImpl, intervalMs: 5, source: "invest-agent" });
  await waitFor(() => credentials !== undefined || failure !== undefined);
  assert.equal(failure, undefined);
  assert.deepEqual(credentials, { appId: "123456789", appSecret: "bot-secret", userOpenid: "openid-scan" });
  assert.deepEqual(events, [connect.buildQqConnectUrl("task-1", "invest-agent"), "success"]);
  assert.equal(stub.calls.filter((call) => call.url.endsWith("/lite/create_bind_task")).length, 1);
  stop();
});

test("QR connect rides out a transient poll failure and refreshes the task after expiry", async () => {
  const { connect } = await mod;
  const stub = qqConnectStub(["error", "pending", "expired", "done"]);
  const links: string[] = [];
  let expired = 0;
  let credentials: ConnectModule["QqConnectCredentials"] | undefined;
  const stop = connect.startQqConnect({
    onSuccess: (next) => { credentials = next; },
    onFailure: () => {},
    onQrDisplayed: (url) => { links.push(url); },
    onQrExpired: () => { expired += 1; },
  }, { fetchImpl: stub.fetchImpl, intervalMs: 5 });
  await waitFor(() => credentials !== undefined);
  assert.equal(expired, 1);
  assert.equal(links.length, 2, "an expired QR is replaced by a freshly created task");
  assert.notEqual(links[0], links[1]);
  assert.equal(stub.calls.filter((call) => call.url.endsWith("/lite/create_bind_task")).length, 2);
  assert.equal(credentials?.appSecret, "bot-secret");
  stop();
});

test("QR connect reports task creation failure and treats cancel as cancelled", async () => {
  const { connect } = await mod;
  const failing = qqConnectStub([], { createFails: true });
  let failure: Error | undefined;
  let displayed = 0;
  connect.startQqConnect({
    onSuccess: () => {},
    onFailure: (error) => { failure = error; },
    onQrDisplayed: () => { displayed += 1; },
  }, { fetchImpl: failing.fetchImpl, intervalMs: 5 });
  await waitFor(() => failure !== undefined);
  assert.equal(failure?.message, "获取绑定任务失败: quota exceeded");
  assert.equal(displayed, 0);

  const pending = qqConnectStub([]);
  let cancelled: Error | undefined;
  const stop = connect.startQqConnect({
    onSuccess: () => {},
    onFailure: (error) => { cancelled = error; },
    onQrDisplayed: () => {},
  }, { fetchImpl: pending.fetchImpl, intervalMs: 5 });
  await waitFor(() => pending.calls.some((call) => call.url.endsWith("/lite/poll_bind_result")));
  stop();
  await waitFor(() => cancelled !== undefined);
  assert.equal(cancelled?.message, "已取消");
  const callsAtCancel = pending.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(pending.calls.length, callsAtCancel, "polling stops after cancel");
});

test("bot secret decryption matches the connector's AES-256-GCM envelope and the connect URL carries source", async () => {
  const { connect } = await mod;
  const key = randomBytes(32).toString("base64");
  assert.equal(connect.decryptQqBotSecret(encryptSecret("秘密", key), key), "秘密");
  const url = new URL(connect.buildQqConnectUrl("task id", "invest agent"));
  assert.equal(url.origin, "https://q.qq.com");
  assert.equal(url.pathname, "/qqbot/openclaw/connect.html");
  assert.deepEqual(Object.fromEntries(url.searchParams), { task_id: "task id", source: "invest agent", _wv: "2" });
});

test("bindings are stored per instance with owner-only permissions", async () => {
  const { store } = await mod;
  const scope = { userId: "user-a", projectId: "invest-agent", instanceId: "inst/a 1" };
  assert.equal(store.loadQqBinding(scope), null);
  assert.equal(store.loadQqBinding({ userId: "user-a" }), null, "a scope without an instance has no binding");

  const saved = store.saveQqBinding(scope, { appId: "app-1", appSecret: "secret-1", userOpenid: "openid-1" });
  assert.deepEqual(store.loadQqBinding(scope), saved);
  const file = path.join(store.resolveQqBindingDir(), "inst-a-1.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf-8")), saved);
  assert.equal(store.loadQqBinding({ ...scope, instanceId: "inst-other" }), null, "another instance has no binding");

  writeFileSync(file, "{}");
  assert.equal(store.loadQqBinding(scope), null, "an incomplete record is not a binding");

  store.saveQqBinding(scope, { appId: "app-2", appSecret: "secret-2", userOpenid: "openid-2" });
  assert.equal(store.clearQqBinding(scope), true);
  assert.equal(store.clearQqBinding(scope), false);
  assert.equal(store.loadQqBinding(scope), null);
});

test("a save interrupted before rename leaves no readable binding and keeps the previous one", async () => {
  const { store } = await mod;
  const suffix = `${process.pid}-${Date.now()}`;
  const dir = path.join(root, `atomic-${suffix}`);
  mkdirSync(dir, { recursive: true });
  const scope = { userId: `atomic-user-${suffix}`, instanceId: `atomic-inst-${suffix}` };
  const credentials = (n: number) => ({ appId: `app-${n}`, appSecret: `secret-${n}`, userOpenid: `openid-${n}` });
  const target = path.join(store.resolveQqBindingDir(dir), `${scope.instanceId}.json`);
  const tempFiles = () => readdirSync(dir).filter((name) => name.endsWith(".tmp"));

  // 没有旧绑定：写入阶段失败，不留下任何可解析的绑定。
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = (() => {
    throw new Error("disk full");
  }) as typeof fs.writeFileSync;
  try {
    assert.throws(() => store.saveQqBinding(scope, credentials(1), dir), /disk full/);
  } finally {
    fs.writeFileSync = originalWrite;
  }
  assert.equal(store.loadQqBinding(scope, dir), null);
  assert.equal(readdirSync(dir).length, 0);

  // 已有旧绑定：改名阶段失败，旧绑定原样可读，新凭据没有落到目标路径。
  const first = store.saveQqBinding(scope, credentials(2), dir);
  const originalRename = fs.renameSync;
  fs.renameSync = (() => {
    throw new Error("rename failed");
  }) as typeof fs.renameSync;
  try {
    assert.throws(() => store.saveQqBinding(scope, credentials(3), dir), /rename failed/);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.deepEqual(store.loadQqBinding(scope, dir), first);
  assert.deepEqual(JSON.parse(readFileSync(target, "utf-8")), first);
  assert.deepEqual(tempFiles(), [], "the temp file holding the rejected secret is removed");
  rmSync(dir, { recursive: true, force: true });
});

test("start shows a QR encoding the bind link, and state never carries credentials", async () => {
  const { store } = await mod;
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();

  const waiting = await sessions.start(scope);
  assert.equal(waiting.bound, false);
  assert.equal(waiting.stage, "waiting_scan");
  assert.equal(waiting.message, "等待扫码…");
  assert.equal(qrUrl(waiting.qrcodeDataUrl), "https://q.qq.com/qqbot/openclaw/connect.html?task_id=task-1");

  stub.last().callbacks.onSuccess({ appId: "app-1", appSecret: "bot-secret", userOpenid: "openid-1" });
  const bound = sessions.state(scope);
  assert.equal(bound.bound, true);
  assert.equal(bound.stage, "connected");
  assert.equal(bound.qrcodeDataUrl, null);
  assert.equal(JSON.stringify(bound).includes("bot-secret"), false);
  assert.deepEqual(store.loadQqBinding(scope), {
    userId: "user-a", appId: "app-1", appSecret: "bot-secret", userOpenid: "openid-1", boundAt: bound.boundAt,
  });
  assert.equal(stub.last().stopped, true, "the connect loop stops once the scan succeeds");
});

test("a scan result without an openid is rejected and nothing is stored", async () => {
  const { store } = await mod;
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();
  await sessions.start(scope);
  stub.last().callbacks.onSuccess({ appId: "app-1", appSecret: "bot-secret" });
  const state = sessions.state(scope);
  assert.equal(state.bound, false);
  assert.equal(state.stage, "error");
  assert.match(state.message ?? "", /未返回收件人标识/);
  assert.equal(store.loadQqBinding(scope), null);
  assert.equal(stub.last().stopped, true);
});

test("connect failure is surfaced through state and a retry starts a fresh bind", async () => {
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();
  await sessions.start(scope);
  stub.last().callbacks.onFailure(new Error("HTTP 500 from https://q.qq.com/lite/poll_bind_result"));
  const failed = sessions.state(scope);
  assert.equal(failed.stage, "error");
  assert.equal(failed.message, "绑定失败：HTTP 500 from https://q.qq.com/lite/poll_bind_result");
  assert.equal(failed.qrcodeDataUrl, null);

  const retried = await sessions.start(scope);
  assert.equal(stub.started.length, 2);
  assert.equal(retried.stage, "waiting_scan");
  assert.equal(qrUrl(retried.qrcodeDataUrl), "https://q.qq.com/qqbot/openclaw/connect.html?task_id=task-2");
});

test("concurrent starts share one bind loop, and a bound scope never starts another", async () => {
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();

  const [first, second] = await Promise.all([sessions.start(scope), sessions.start(scope)]);
  assert.equal(stub.started.length, 1, "a second click reuses the running bind instead of creating another bot task");
  assert.equal(first.stage, "waiting_scan");
  assert.equal(second.qrcodeDataUrl, first.qrcodeDataUrl);

  stub.last().callbacks.onSuccess({ appId: "app-1", appSecret: "bot-secret", userOpenid: "openid-1" });
  const again = await sessions.start(scope);
  assert.equal(again.bound, true);
  assert.equal(stub.started.length, 1, "every scan creates a bot on Tencent's side, so a bound scope must not rebind");
});

test("expiry keeps the waiting stage so the portal keeps polling, then the refreshed QR replaces the old one", async () => {
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();
  const first = await sessions.start(scope);

  stub.last().callbacks.onQrExpired?.();
  const expired = sessions.state(scope);
  assert.equal(expired.stage, "waiting_scan");
  assert.equal(expired.message, "二维码已过期，正在刷新…");
  assert.equal(expired.qrcodeDataUrl, first.qrcodeDataUrl, "the stale QR stays visible until the replacement arrives");

  await stub.last().callbacks.onQrDisplayed("https://q.qq.com/qqbot/openclaw/connect.html?task_id=task-1-refreshed");
  const refreshed = sessions.state(scope);
  assert.equal(refreshed.stage, "waiting_scan");
  assert.equal(qrUrl(refreshed.qrcodeDataUrl), "https://q.qq.com/qqbot/openclaw/connect.html?task_id=task-1-refreshed");
});

test("cancel abandons a running bind without an error, and clear also removes a stored binding", async () => {
  const { store } = await mod;
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect);
  const scope = freshScope();

  await sessions.start(scope);
  sessions.cancel(scope);
  assert.deepEqual(sessions.state(scope), unbound);
  assert.equal(stub.last().stopped, true);

  await sessions.start(scope);
  stub.last().callbacks.onSuccess({ appId: "app-1", appSecret: "bot-secret", userOpenid: "openid-1" });
  assert.equal(store.loadQqBinding(scope)?.appId, "app-1");
  sessions.clear(scope);
  assert.equal(store.loadQqBinding(scope), null);
  assert.deepEqual(sessions.state(scope), unbound);
});

test("an idle bind times out with an actionable message", async () => {
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect, { idleTimeoutMs: 5 });
  const scope = freshScope();
  await sessions.start(scope);
  await waitFor(() => sessions.state(scope).stage === "error");
  assert.equal(sessions.state(scope).message, "二维码已超时，请重新生成");
  assert.equal(stub.last().stopped, true);
});

test("a QR render failure ends the bind instead of leaving it waiting forever", async () => {
  const stub = connectStub();
  const sessions = await sessionsWith(stub.startConnect, { renderQrcode: async () => { throw new Error("canvas unavailable"); } });
  const state = await sessions.start({ userId: "user-b", instanceId: "inst-b" });
  assert.equal(state.stage, "error");
  assert.equal(state.message, "二维码生成失败: canvas unavailable");
  assert.equal(stub.last().stopped, true);
});

test("delivery prefers the scope's own bound bot, and treats the same instance under another user as unconfigured", async () => {
  const { bot, store } = await mod;
  store.saveQqBinding({ userId: "user-a", instanceId: "inst-a" }, { appId: "app-1", appSecret: "secret-1", userOpenid: "openid-1" });
  const requests: Array<{ url: string; body: string }> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), body: String(init?.body) });
    return requests.length % 2 === 1
      ? jsonResponse({ access_token: "token", expires_in: 7200 })
      : jsonResponse({ id: "message-id" });
  };
  const env = { QQ_BOT_CREDENTIALS_PATH: path.join(root, "missing.yaml") };

  const sent = await bot.sendQqTextMessage({ userId: "user-a", instanceId: "inst-a", message: "绑定后投递" }, { env, fetchImpl });
  assert.deepEqual(sent, { ok: true, reason: "sent", sentChunks: 1 });
  assert.deepEqual(JSON.parse(requests[0]!.body), { appId: "app-1", clientSecret: "secret-1" });
  assert.equal(requests[1]!.url, "https://api.sgroup.qq.com/v2/users/openid-1/messages");

  const other = await bot.sendQqTextMessage({ userId: "user-b", instanceId: "inst-a", message: "不应使用他人绑定" }, { env, fetchImpl });
  assert.equal(other.ok === false && other.reason, "qq_not_configured");
  assert.equal(requests.length, 2);
});

test("recipient check counts bound or explicitly mapped scopes only, never a credential file's own openid", async () => {
  const { bot, store } = await mod;
  store.saveQqBinding({ userId: "user-a", instanceId: "inst-a" }, { appId: "app-1", appSecret: "secret-1", userOpenid: "openid-1" });
  assert.equal(bot.hasQqRecipient({ userId: "user-a", instanceId: "inst-a" }), true);
  assert.equal(bot.hasQqRecipient({ userId: "user-b", instanceId: "inst-a" }), false);

  const credentialsPath = path.join(root, "credentials.yaml");
  writeFileSync(credentialsPath, [
    "credentials:",
    "  dsh-qq-plugin/app-shared:",
    "    payload:",
    "      appId: shared-app",
    "      appSecret: shared-secret",
    "      userOpenid: admin-openid",
    "",
  ].join("\n"));
  assert.equal(
    bot.hasQqRecipient({ userId: "user-c", instanceId: "inst-c" }, { QQ_BOT_CREDENTIALS_PATH: credentialsPath }),
    false,
    "a shared bot's own openid must not turn every user into a QQ recipient",
  );
  assert.equal(
    bot.hasQqRecipient(
      { userId: "user-c", instanceId: "inst-c" },
      { QQ_BOT_CREDENTIALS_PATH: credentialsPath, QQ_BOT_USER_OPENID_MAP: JSON.stringify({ "user-c": "openid-c" }) },
    ),
    true,
    "an explicit admin mapping is a recipient",
  );
  assert.equal(
    bot.hasQqRecipient({ userId: "user-c", instanceId: "inst-c" }, { QQ_BOT_USER_OPENID: "shared", QQ_BOT_CREDENTIALS_PATH: path.join(root, "missing.yaml") }),
    false,
    "a mapping without usable bot credentials is not a recipient",
  );
});
