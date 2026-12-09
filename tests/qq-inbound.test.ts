import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { RuntimeAgent } from "../src/runtime/agent.js";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-qq-inbound-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "inbound.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.QQ_BOT_BINDING_DIR = path.join(root, "qq-binding");
for (const name of ["QQ_BOT_APP_ID", "QQ_BOT_APP_SECRET", "QQ_BOT_CREDENTIALS_PATH", "QQ_BOT_STATE_PATH", "QQ_BOT_USER_OPENID", "QQ_BOT_USER_OPENID_MAP"]) {
  delete process.env[name];
}

const bindingDir = path.join(root, "qq-binding");
mkdirSync(bindingDir, { recursive: true });

const USER_ID = "111";
const OPENID = "openid-111";
const BINDING = {
  userId: USER_ID,
  appId: "app-inbound",
  appSecret: "sec-inbound",
  userOpenid: OPENID,
  boundAt: "2026-12-04T00:00:00.000Z",
};

interface SentBody {
  content: string;
  msg_type: number;
  msg_id?: string;
  msg_seq?: number;
}

let closeDatabase: (() => void) | undefined;
let instanceId = "";
const originalFetch = globalThis.fetch;
let messageBodies: SentBody[] = [];
/** 按序号定制的消息接口响应（测试注入）；耗尽后默认成功。 */
let messageResponses: Array<{ status: number; body: Record<string, unknown> }> = [];

function installFakeFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("bots.qq.com/app/getAppAccessToken")) {
      return new Response(JSON.stringify({ access_token: "tok-inbound", expires_in: 7200 }), { status: 200 });
    }
    if (url.includes("/v2/users/") && url.includes("/messages")) {
      messageBodies.push(JSON.parse(String(init?.body ?? "{}")));
      const scripted = messageResponses.shift();
      if (scripted) {
        return new Response(JSON.stringify(scripted.body), { status: scripted.status });
      }
      return new Response(JSON.stringify({ id: "ack" }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;
}

before(async () => {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  closeDatabase = () => sqlite.close();

  // 建 user + 默认实例 + workspace（inbound 按 instanceId 反查 scope）。
  const { ensureDefaultAiInstanceForUser } = await import("../src/lib/user-identity.js");
  const context = await ensureDefaultAiInstanceForUser(USER_ID, "mastra", "QQ 测试用户");
  instanceId = context.instanceId;

  writeFileSync(path.join(bindingDir, `${instanceId}.json`), JSON.stringify(BINDING), { encoding: "utf-8" });
});

after(() => {
  globalThis.fetch = originalFetch;
  closeDatabase?.();
  rmSync(root, { recursive: true, force: true });
});

async function loadModules() {
  const inbound = await import("../src/channels/qq-inbound.js");
  const store = await import("../src/channels/qq-binding-store.js");
  return { inbound, store };
}

function makeFakeAgent(replyFor: (text: string) => string) {
  const calls: Array<{ id: string; text: string; context: Record<string, unknown> }> = [];
  const agent: RuntimeAgent = {
    agentId: "test",
    agentName: "test",
    capabilities: [],
    async handleMessage(message) {
      calls.push({ id: message.id, text: String(message.content.text ?? ""), context: message.context ?? {} });
      return { content: { type: "text", text: replyFor(String(message.content.text ?? "")) }, finished: true };
    },
  };
  return { agent, calls };
}

async function resetInboundState() {
  messageBodies = [];
  messageResponses = [];
}

test("QQ 入站消息进入 Agent 主链路：channel/scope 正确、回复走被动引用、会话落库", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  const { agent, calls } = makeFakeAgent(() => "这是回复。");
  inbound.setQqInboundAgentForTests(agent);
  installFakeFetch();

  const binding = store.listQqBindings()[0];
  assert.ok(binding, "绑定文件应被扫描到");
  assert.equal(binding.instanceId, instanceId);

  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-100", author: { id: OPENID }, content: "早报" },
  });

  assert.equal(calls.length, 1);
  const call = calls[0]; assert.ok(call);
  assert.equal(call.text, "早报");
  assert.equal(call.context.channel, "qq");
  assert.equal(call.context.userId, USER_ID);
  assert.equal(call.context.instanceId, instanceId);
  assert.equal(call.context.conversationId, `qq-${instanceId}`);

  assert.equal(messageBodies.length, 1);
  const sent = messageBodies[0]; assert.ok(sent);
  assert.equal(sent.msg_id, "m-100");
  assert.equal(sent.msg_seq, 1);
  assert.equal(sent.content, "这是回复。");

  const { getConversationMessageByIdempotencyKey } = await import("../src/services/conversation-log.js");
  // 与入站链路落库时的 scope 同形（qq-inbound 以 instanceId 作为 assistantId）。
  const userRow = getConversationMessageByIdempotencyKey({
    idempotencyKey: "m-100",
    scope: { userId: USER_ID, projectId: "invest-agent", instanceId, assistantId: instanceId },
    conversationId: `qq-${instanceId}`,
  });
  assert.ok(userRow, "user 行应已落库");
  assert.equal(userRow?.channel, "qq");
});

test("非绑定者消息被忽略；重复 msg_id 幂等跳过", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  const { agent, calls } = makeFakeAgent(() => "ok");
  inbound.setQqInboundAgentForTests(agent);
  installFakeFetch();
  const binding = store.listQqBindings()[0]; assert.ok(binding, "绑定文件应被扫描到");

  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-200", author: { id: "openid-stranger" }, content: "hi" },
  });
  assert.equal(calls.length, 0, "非绑定者消息不应进入 Agent");

  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-201", author: { id: OPENID }, content: "第一条" },
  });
  assert.equal(calls.length, 1);
  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-201", author: { id: OPENID }, content: "第一条" },
  });
  assert.equal(calls.length, 1, "重复 msg_id 幂等跳过");
});

test("单条消息处理抛错时入口仍 resolve，不把异常抛回连接", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  let handled = 0;
  const agent: RuntimeAgent = {
    agentId: "test",
    agentName: "test",
    capabilities: [],
    handleMessage: async () => {
      handled += 1;
      throw new Error("agent exploded");
    },
  };
  inbound.setQqInboundAgentForTests(agent);
  installFakeFetch();
  const binding = store.listQqBindings()[0]; assert.ok(binding, "绑定文件应被扫描到");
  const msgId = `m-err-${process.pid}-${Date.now()}`;

  await assert.doesNotReject(() =>
    inbound.handleQqInboundMessage({
      binding,
      event: { id: msgId, author: { id: OPENID }, content: "会失败的消息" },
    }),
  );
  assert.equal(handled, 1, "消息应已进入 Agent");
});

test("Markdown 回复降级为 QQ 纯文本后发送", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  const { agent } = makeFakeAgent(() => "## 持仓早报\n\n- **贵州茅台** 涨 `2.1%`\n- *宁德时代* 平盘\n\n详见 [数据说明](https://example.com/a)。");
  inbound.setQqInboundAgentForTests(agent);
  installFakeFetch();
  const binding = store.listQqBindings()[0]; assert.ok(binding, "绑定文件应被扫描到");

  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-500", author: { id: OPENID }, content: "早报" },
  });

  assert.equal(messageBodies.length, 1);
  const sent = messageBodies[0]; assert.ok(sent);
  assert.equal(
    sent.content,
    "持仓早报\n\n• 贵州茅台 涨 2.1%\n• 宁德时代 平盘\n\n详见 数据说明（https://example.com/a）。",
  );
});

test("长回复分片：前 4 片被动（msg_seq 递增），第 5 片起走主动消息", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  const longReply = "段".repeat(5_000 * 4 + 100); // 5 片
  const { agent } = makeFakeAgent(() => longReply);
  inbound.setQqInboundAgentForTests(agent);
  installFakeFetch();
  const binding = store.listQqBindings()[0]; assert.ok(binding, "绑定文件应被扫描到");

  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-300", author: { id: OPENID }, content: "长文" },
  });

  assert.equal(messageBodies.length, 5);
  for (let i = 0; i < 4; i += 1) {
    const passive = messageBodies[i]; assert.ok(passive, `第 ${i + 1} 片应已发送`);
    assert.equal(passive.msg_id, "m-300", `第 ${i + 1} 片应带被动引用`);
    assert.equal(passive.msg_seq, i + 1);
  }
  const active = messageBodies[4]; assert.ok(active, "第 5 片应已发送");
  assert.equal(active.msg_id, undefined, "第 5 片应转主动消息");
});

test("被动回复超限（40034128）回落主动；重复 seq（40054005）视为已发送", async () => {
  await resetInboundState();
  const { inbound, store } = await loadModules();
  const { agent } = makeFakeAgent(() => "回复一|回复二"); // 单片，两次入站各一条
  inbound.setQqInboundAgentForTests(agent);
  const binding = store.listQqBindings()[0]; assert.ok(binding, "绑定文件应被扫描到");

  // 第一轮：被动请求被平台拒绝（超量）→ 回落主动重发。
  messageResponses = [{ status: 400, body: { code: 40034128, message: "passive quota" } }];
  installFakeFetch();
  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-400", author: { id: OPENID }, content: "a" },
  });
  assert.equal(messageBodies.length, 2, "被动失败后应主动重发一次");
  const passive = messageBodies[0]; assert.ok(passive);
  const fallback = messageBodies[1]; assert.ok(fallback);
  assert.equal(passive.msg_id, "m-400");
  assert.equal(fallback.msg_id, undefined, "回落主动不带 msg_id");

  // 第二轮：重复 seq 视为已发送，不再重发。
  await resetInboundState();
  messageResponses = [{ status: 400, body: { code: 40054005, message: "duplicate" } }];
  installFakeFetch();
  await inbound.handleQqInboundMessage({
    binding,
    event: { id: "m-401", author: { id: OPENID }, content: "b" },
  });
  assert.equal(messageBodies.length, 1, "重复 seq 不应触发重发");
});
