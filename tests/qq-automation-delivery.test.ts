import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { chunkQqText, sendQqTextMessage } from "../src/channels/qq-bot.js";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-qq-delivery-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "automation.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.QQ_BOT_BINDING_DIR = path.join(root, "qq-binding");
// 测试进程保持封闭：不读开发机上的真实 QQ 配置。
for (const name of ["QQ_BOT_APP_ID", "QQ_BOT_APP_SECRET", "QQ_BOT_CREDENTIALS_PATH", "QQ_BOT_STATE_PATH", "QQ_BOT_USER_OPENID", "QQ_BOT_USER_OPENID_MAP"]) {
  delete process.env[name];
}

let closeDatabase: (() => void) | undefined;

before(async () => {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  closeDatabase = () => sqlite.close();
});

after(() => {
  closeDatabase?.();
  rmSync(root, { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function envWithCredentials(appId: string): NodeJS.ProcessEnv {
  return {
    QQ_BOT_APP_ID: appId,
    QQ_BOT_APP_SECRET: "test-only-secret",
    QQ_BOT_USER_OPENID: "default-openid",
  };
}

test("automation notifications use QQ only with a recipient, and let admins force WeChat", async () => {
  const { resolvePushChannel } = await import("../src/services/push-queue.js");
  assert.equal(resolvePushChannel("automation", undefined, {}, true), "qq");
  assert.equal(resolvePushChannel("automation", undefined, {}, false), "weixin-mobile", "an unbound scope falls back to WeChat");
  assert.equal(resolvePushChannel("automation", undefined, {}, undefined), "weixin-mobile");
  assert.equal(resolvePushChannel("automation", undefined, { AUTOMATION_PUSH_CHANNEL: "wechat" }, true), "weixin-mobile");
  assert.equal(resolvePushChannel("automation", undefined, { AUTOMATION_PUSH_CHANNEL: "weixin-mobile" }, true), "weixin-mobile");
  assert.equal(resolvePushChannel("automation", "qq", {}, false), "qq", "an explicit channel wins");
  assert.equal(resolvePushChannel("scheduler", undefined, {}, true), "weixin-mobile");
});

test("QQ sender uses the official token and C2C message APIs with a per-user recipient", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const env = {
    ...envWithCredentials("qq-env-app"),
    QQ_BOT_USER_OPENID_MAP: JSON.stringify({ "user-a": "openid-a" }),
  };
  const result = await sendQqTextMessage(
    { userId: "user-a", message: "自动化任务已完成" },
    {
      env,
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), init });
        return requests.length === 1
          ? jsonResponse({ access_token: "test-access-token", expires_in: 7200 })
          : jsonResponse({ id: "message-id" });
      },
    },
  );

  assert.deepEqual(result, { ok: true, reason: "sent", sentChunks: 1 });
  assert.equal(requests.length, 2);
  const [tokenRequest, messageRequest] = requests; assert.ok(tokenRequest); assert.ok(messageRequest);
  assert.equal(tokenRequest.url, "https://bots.qq.com/app/getAppAccessToken");
  assert.deepEqual(JSON.parse(String(tokenRequest.init?.body)), {
    appId: "qq-env-app",
    clientSecret: "test-only-secret",
  });
  assert.equal(messageRequest.url, "https://api.sgroup.qq.com/v2/users/openid-a/messages");
  assert.equal((messageRequest.init?.headers as Record<string, string>).Authorization, "QQBot test-access-token");
  assert.deepEqual(JSON.parse(String(messageRequest.init?.body)), { content: "自动化任务已完成", msg_type: 0 });
});

test("QQ sender reads bot credentials and the enabled recipient at runtime without environment secrets", async () => {
  const credentialsPath = path.join(root, "credentials.yaml");
  const statePath = path.join(root, "state.json");
  writeFileSync(credentialsPath, [
    "credentials:",
    "  dsh-qq-plugin/app-test:",
    "    payload:",
    "      appId: qq-file-app",
    "      appSecret: file-only-secret",
    "      userOpenid: credential-openid",
    "",
  ].join("\n"));
  writeFileSync(statePath, JSON.stringify({
    accounts: {
      disabled: { enabled: false, userOpenid: "disabled-openid" },
      enabled: { enabled: true, userOpenid: "credential-openid" },
    },
  }));

  const urls: string[] = [];
  const result = await sendQqTextMessage(
    { userId: "user-file", message: "运行时凭据测试" },
    {
      env: { QQ_BOT_CREDENTIALS_PATH: credentialsPath, QQ_BOT_STATE_PATH: statePath },
      fetchImpl: async (url) => {
        urls.push(String(url));
        return urls.length === 1
          ? jsonResponse({ access_token: "file-access-token", expires_in: 7200 })
          : jsonResponse({ id: "message-id" });
      },
    },
  );

  assert.equal(result.ok, true);
  assert.equal(urls[1], "https://api.sgroup.qq.com/v2/users/credential-openid/messages");
});

test("QQ chunk failure reports progress and retry sends only the remaining chunk", async () => {
  const message = "a".repeat(5000) + "b";
  assert.deepEqual(chunkQqText(message).map((chunk) => chunk.length), [5000, 1]);
  const messageBodies: Array<{ content: string; msg_type: number }> = [];
  let messageCalls = 0;
  const env = envWithCredentials("qq-chunk-app");
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url).includes("getAppAccessToken")) {
      return jsonResponse({ access_token: "chunk-access-token", expires_in: 7200 });
    }
    messageCalls += 1;
    messageBodies.push(JSON.parse(String(init?.body)));
    return messageCalls === 2 ? jsonResponse({ code: 500, message: "temporary" }, 503) : jsonResponse({ id: "ok" });
  };

  const first = await sendQqTextMessage({ userId: "user-chunk", message }, { env, fetchImpl });
  assert.deepEqual(first, {
    ok: false,
    reason: "qq_api_error",
    errorMessage: "QQ message request failed with HTTP 503 code=500",
    sentChunks: 1,
  });
  const retry = await sendQqTextMessage({ userId: "user-chunk", message, sentChunks: first.sentChunks }, { env, fetchImpl });
  assert.deepEqual(retry, { ok: true, reason: "sent", sentChunks: 2 });
  assert.equal(messageBodies.length, 3);
  const retried = messageBodies[2]; assert.ok(retried);
  assert.equal(retried.content, "b");
});

test("missing QQ configuration is a permanent delivery failure and never calls the API", async () => {
  let calls = 0;
  const result = await sendQqTextMessage(
    { userId: "missing-user", message: "不应发送" },
    {
      env: { QQ_BOT_CREDENTIALS_PATH: path.join(root, "missing.yaml") },
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse({});
      },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, "qq_not_configured");
  assert.equal(calls, 0);
});

test("automation queue jobs go to QQ only for bound scopes, fall back to WeChat otherwise, and honour the admin override", async () => {
  const { enqueuePushJob, getPushJob, processDuePushJobs } = await import("../src/services/push-queue.js");
  const { saveQqBinding } = await import("../src/channels/qq-binding-store.js");
  const { db } = await import("../src/db/index.js");
  const { weixinDeliveryAttempts } = await import("../src/db/schema.js");
  const { eq } = await import("drizzle-orm");
  // 全量测试共用一个进程，其它文件可能留下通道覆盖值；本用例结束后原样还回去。
  const previousChannel = process.env.AUTOMATION_PUSH_CHANNEL;
  delete process.env.AUTOMATION_PUSH_CHANNEL;

  // 测试库跨文件、跨次运行保留：先清掉别的用例遗留的到期任务，下面的计数只对本用例负责。
  for (let round = 0; round < 20; round++) {
    const sweep = await processDuePushJobs(async () => ({ ok: true as const, reason: "sent" as const }), { limit: 50 });
    if (sweep.sent + sweep.retried + sweep.dead + sweep.awaitingUser === 0) break;
  }
  const unboundJob = await enqueuePushJob({
    userId: "queue-plain-user",
    instanceId: "queue-plain-instance",
    source: "automation",
    message: "未绑定回落微信",
  });
  assert.equal(unboundJob.channel, "weixin-mobile");

  saveQqBinding(
    { userId: "queue-qq-user", instanceId: "queue-qq-instance" },
    { appId: "queue-qq-app", appSecret: "queue-qq-secret", userOpenid: "queue-qq-openid" },
  );
  const qqJob = await enqueuePushJob({
    userId: "queue-qq-user",
    instanceId: "queue-qq-instance",
    source: "automation",
    message: "QQ 队列测试",
  });
  assert.equal(qqJob.channel, "qq");
  const channels: string[] = [];
  const outcome = await processDuePushJobs(async (job) => {
    channels.push(`${job.channel}:${job.message}`);
    return { ok: true as const, reason: "sent" as const, sentChunks: 1 };
  });
  assert.equal(outcome.sent, 2);
  assert.deepEqual(channels, ["weixin-mobile:未绑定回落微信", "qq:QQ 队列测试"]);
  assert.equal((await getPushJob(qqJob.id))?.status, "sent");
  // 全量测试共用一个数据库，只数本用例的 job。
  const weixinAttempts = async (jobId: string) =>
    (await db.select().from(weixinDeliveryAttempts).where(eq(weixinDeliveryAttempts.pushJobId, jobId))).length;
  assert.equal(await weixinAttempts(unboundJob.id), 1, "the WeChat job goes through WeChat attempt accounting");
  assert.equal(await weixinAttempts(qqJob.id), 0, "the QQ job bypasses WeChat attempt accounting");

  process.env.AUTOMATION_PUSH_CHANNEL = "wechat";
  try {
    const forcedJob = await enqueuePushJob({
      userId: "queue-qq-user",
      instanceId: "queue-qq-instance",
      source: "automation",
      message: "管理员强制微信",
    });
    assert.equal(forcedJob.channel, "weixin-mobile", "the admin override wins even for a bound scope");
    await processDuePushJobs(async () => ({ ok: true as const, reason: "sent" as const }));
    assert.equal(await weixinAttempts(forcedJob.id), 1);
  } finally {
    if (previousChannel === undefined) delete process.env.AUTOMATION_PUSH_CHANNEL;
    else process.env.AUTOMATION_PUSH_CHANNEL = previousChannel;
  }
});

test("QQ configuration failure is dead immediately rather than entering the WeChat awaiting-user flow", async () => {
  const { enqueuePushJob, getPushJob, processDuePushJobs } = await import("../src/services/push-queue.js");
  // 测试库跨文件、跨次运行保留：先清掉别的用例遗留的到期任务，下面的计数只对本用例负责。
  for (let round = 0; round < 20; round++) {
    const sweep = await processDuePushJobs(async () => ({ ok: true as const, reason: "sent" as const }), { limit: 50 });
    if (sweep.sent + sweep.retried + sweep.dead + sweep.awaitingUser === 0) break;
  }
  const job = await enqueuePushJob({
    userId: "queue-qq-dead-user",
    instanceId: "queue-qq-dead-instance",
    source: "automation",
    channel: "qq",
    message: "缺少配置不应等待微信会话",
  });
  assert.equal(job.channel, "qq");
  const outcome = await processDuePushJobs(async () => ({
    ok: false as const,
    reason: "qq_not_configured" as const,
    errorMessage: "not configured",
    sentChunks: 0,
  }));
  assert.equal(outcome.dead, 1);
  assert.equal(outcome.awaitingUser, 0);
  assert.equal((await getPushJob(job.id))?.status, "dead");
  assert.equal((await getPushJob(job.id))?.terminalReason, "permanent_error");
});
