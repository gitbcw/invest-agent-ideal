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

test("automation defaults to QQ while explicit WeChat and non-automation channels remain supported", async () => {
  const { resolvePushChannel } = await import("../src/services/push-queue.js");
  assert.equal(resolvePushChannel("automation", undefined, {}), "qq");
  assert.equal(resolvePushChannel("automation", undefined, { AUTOMATION_PUSH_CHANNEL: "wechat" }), "weixin-mobile");
  assert.equal(resolvePushChannel("automation", undefined, { AUTOMATION_PUSH_CHANNEL: "weixin-mobile" }), "weixin-mobile");
  assert.equal(resolvePushChannel("automation", "weixin-mobile", {}), "weixin-mobile");
  assert.equal(resolvePushChannel("scheduler", undefined, {}), "weixin-mobile");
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
  assert.equal(requests[0].url, "https://bots.qq.com/app/getAppAccessToken");
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    appId: "qq-env-app",
    clientSecret: "test-only-secret",
  });
  assert.equal(requests[1].url, "https://api.sgroup.qq.com/v2/users/openid-a/messages");
  assert.equal((requests[1].init?.headers as Record<string, string>).Authorization, "QQBot test-access-token");
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { content: "自动化任务已完成", msg_type: 0 });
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
  assert.equal(messageBodies[2].content, "b");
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

test("automation queue jobs default to QQ, bypass WeChat attempt accounting, and keep configurable delivery", async () => {
  const { enqueuePushJob, getPushJob, processDuePushJobs } = await import("../src/services/push-queue.js");
  const { db } = await import("../src/db/index.js");
  const { weixinDeliveryAttempts } = await import("../src/db/schema.js");

  const qqJob = await enqueuePushJob({
    userId: "queue-qq-user",
    instanceId: "queue-qq-instance",
    source: "automation",
    message: "QQ 队列测试",
  });
  assert.equal(qqJob.channel, "qq");
  const channels: string[] = [];
  const outcome = await processDuePushJobs(async (job) => {
    channels.push(job.channel);
    return { ok: true as const, reason: "sent" as const, sentChunks: 1 };
  });
  assert.equal(outcome.sent, 1);
  assert.deepEqual(channels, ["qq"]);
  assert.equal((await getPushJob(qqJob.id))?.status, "sent");
  assert.equal((await db.select().from(weixinDeliveryAttempts)).length, 0);

  process.env.AUTOMATION_PUSH_CHANNEL = "wechat";
  const wechatJob = await enqueuePushJob({
    userId: "queue-wechat-user",
    instanceId: "queue-wechat-instance",
    source: "automation",
    message: "微信队列测试",
  });
  delete process.env.AUTOMATION_PUSH_CHANNEL;
  assert.equal(wechatJob.channel, "weixin-mobile");
  await processDuePushJobs(async () => ({ ok: true as const, reason: "sent" as const }));
  assert.equal((await db.select().from(weixinDeliveryAttempts)).length, 1);
});

test("QQ configuration failure is dead immediately rather than entering the WeChat awaiting-user flow", async () => {
  const { enqueuePushJob, getPushJob, processDuePushJobs } = await import("../src/services/push-queue.js");
  const job = await enqueuePushJob({
    userId: "queue-qq-dead-user",
    instanceId: "queue-qq-dead-instance",
    source: "automation",
    message: "缺少配置不应等待微信会话",
  });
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
