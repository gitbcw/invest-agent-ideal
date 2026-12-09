#!/usr/bin/env node

// T-824（2026-11-29）：用户侧 QQ 扫码绑定接口的边界冒烟。装配完整运行时（不监听
// 端口），用替身连接覆盖鉴权、离线保护、作用域隔离与「申请二维码 → 绑定成功 →
// 解绑」全路径；不触达腾讯，不读真实凭据。

import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "invest-agent-qq-binding-route-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tempRoot, "test.db");
process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
process.env.MASTRA_PROJECTS_ROOT = path.join(tempRoot, "mastra-projects");
process.env.RUNTIME_DATA_ROOT = path.join(tempRoot, "data");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");
process.env.INVEST_AGENT_API_TOKEN = "qq-binding-route-smoke-service-token-32-chars";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
process.env.QQ_BOT_BINDING_DIR = path.join(tempRoot, "qq-binding");
for (const name of ["QQ_BOT_APP_ID", "QQ_BOT_APP_SECRET", "QQ_BOT_CREDENTIALS_PATH", "QQ_BOT_STATE_PATH", "QQ_BOT_USER_OPENID", "QQ_BOT_USER_OPENID_MAP"]) {
  delete process.env[name];
}

let app;
let sqlite;

try {
  const dbModule = await import("../dist/db/index.js");
  sqlite = dbModule.sqlite;
  const { createServer } = await import("../dist/server.js");
  const { QqBindSessions } = await import("../dist/channels/qq-bind-session.js");
  const { loadQqBinding, resolveQqBindingDir } = await import("../dist/channels/qq-binding-store.js");
  const { ensureDefaultProjectForUser } = await import("../dist/platform/project-registry.js");

  // 同步回调的连接替身：申请即出码，等待冒烟显式宣告扫码结果。
  const connect = { starts: 0, active: null };
  const qqBindSessions = new QqBindSessions({
    startConnect: (callbacks) => {
      connect.starts += 1;
      connect.active = callbacks;
      void callbacks.onQrDisplayed("https://q.qq.com/qqbot/openclaw/connect.html?task_id=smoke-task");
      return () => {};
    },
    renderQrcode: async (url) => `data:image/png;base64,${Buffer.from(url).toString("base64")}`,
  });

  dbModule.initDb();
  app = await createServer({ qqBindSessions });
  const { serviceApiToken } = await import("../dist/lib/service-auth.js");
  const auth = { authorization: `Bearer ${serviceApiToken}` };

  const userA = await ensureDefaultProjectForUser("qq-smoke-user-a");
  const userB = await ensureDefaultProjectForUser("qq-smoke-user-b");
  const scopeA = { userId: userA.ownerUserId, projectId: userA.projectId, instanceId: userA.instanceId };

  const inventory = new Set((app.routeInventory ?? []).map((route) => `${route.method} ${route.url}`));
  for (const key of ["GET /api/qq/binding", "POST /api/qq/binding/qrcode", "DELETE /api/qq/binding"]) {
    assert.equal(inventory.has(key), true, `${key} must be registered`);
  }

  // 未带服务凭据一律 401：绑定接口属于数据 API，不因新路径而漏出。
  for (const [method, url] of [["GET", "/api/qq/binding"], ["POST", "/api/qq/binding/qrcode"], ["DELETE", "/api/qq/binding"]]) {
    const denied = await app.inject({ method, url, headers: { authorization: "Bearer wrong-token" } });
    assert.equal(denied.statusCode, 401, `${method} ${url} must reject a bad token`);
    const anonymous = await app.inject({ method, url });
    assert.equal(anonymous.statusCode, 401, `${method} ${url} must reject anonymous calls`);
  }

  const initial = await app.inject({ method: "GET", url: `/api/qq/binding?instanceId=${encodeURIComponent(userA.instanceId)}`, headers: auth });
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json(), { ok: true, bound: false, stage: null, message: null, qrcodeDataUrl: null, boundAt: null });

  // 缺少作用域不能落到默认用户上。
  const missingScope = await app.inject({ method: "GET", url: "/api/qq/binding", headers: auth });
  assert.equal(missingScope.statusCode, 500);

  // 离线模式（本地镜像等）不允许向腾讯申请绑定任务。
  const offline = await app.inject({ method: "POST", url: `/api/qq/binding/qrcode?instanceId=${encodeURIComponent(userA.instanceId)}`, headers: auth });
  assert.equal(offline.statusCode, 503);
  assert.equal(offline.json().error, "offline mode blocks QQ binding");
  assert.equal(connect.starts, 0);

  // 非离线下的二维码申请：只在这一处放开离线开关，请求结束立即复原。
  const requestQr = async (instanceId) => {
    process.env.INVEST_AGENT_OFFLINE_MODE = "false";
    try {
      return await app.inject({ method: "POST", url: `/api/qq/binding/qrcode?instanceId=${encodeURIComponent(instanceId)}`, headers: auth });
    } finally {
      process.env.INVEST_AGENT_OFFLINE_MODE = "true";
    }
  };
  const waiting = await requestQr(userA.instanceId);
  assert.equal(waiting.statusCode, 200);
  const waitingBody = waiting.json();
  assert.equal(waitingBody.ok, true);
  assert.equal(waitingBody.stage, "waiting_scan");
  assert.equal(Buffer.from(waitingBody.qrcodeDataUrl.split(",")[1], "base64").toString(), "https://q.qq.com/qqbot/openclaw/connect.html?task_id=smoke-task");
  assert.equal(connect.starts, 1);

  // A 等待扫码期间，B 看不到 A 的二维码，也不受 A 的绑定影响。
  const otherUser = await app.inject({ method: "GET", url: `/api/qq/binding?instanceId=${encodeURIComponent(userB.instanceId)}`, headers: auth });
  assert.deepEqual(otherUser.json(), initial.json());

  connect.active.onSuccess({ appId: "smoke-app", appSecret: "smoke-bot-secret", userOpenid: "smoke-openid" });
  const bound = await app.inject({ method: "GET", url: `/api/qq/binding?instanceId=${encodeURIComponent(userA.instanceId)}`, headers: auth });
  const boundBody = bound.json();
  assert.equal(boundBody.bound, true);
  assert.equal(boundBody.stage, "connected");
  assert.equal(typeof boundBody.boundAt, "string");
  assert.equal(JSON.stringify(boundBody).includes("smoke-bot-secret"), false, "the API must never return the bot secret");

  const stored = loadQqBinding(scopeA);
  assert.deepEqual(
    { userId: stored.userId, appId: stored.appId, appSecret: stored.appSecret, userOpenid: stored.userOpenid },
    { userId: userA.ownerUserId, appId: "smoke-app", appSecret: "smoke-bot-secret", userOpenid: "smoke-openid" },
  );
  const bindingFile = path.join(resolveQqBindingDir(), `${userA.instanceId.replace(/[^a-zA-Z0-9_-]/g, "-")}.json`);
  assert.equal((await stat(bindingFile)).mode & 0o777, 0o600);

  // 已绑定不再申请新任务：每次扫码都会在腾讯侧新建机器人。
  const rebind = await requestQr(userA.instanceId);
  assert.equal(rebind.statusCode, 200);
  assert.equal(rebind.json().bound, true);
  assert.equal(connect.starts, 1);

  const unbind = await app.inject({ method: "DELETE", url: `/api/qq/binding?instanceId=${encodeURIComponent(userA.instanceId)}`, headers: auth });
  assert.equal(unbind.statusCode, 200);
  assert.deepEqual(unbind.json(), { ok: true, unbound: true, bound: false, stage: null, message: null, qrcodeDataUrl: null, boundAt: null });
  assert.equal(loadQqBinding(scopeA), null);

  console.log("[qq-binding-route-smoke] ok");
} finally {
  await app?.close();
  sqlite?.close();
  await rm(tempRoot, { recursive: true, force: true });
}
