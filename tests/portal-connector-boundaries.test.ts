/**
 * Portal connector 的安全边界：trace 回放不含正文、产物事件先校验归属、
 * 进度转发与对话整理通道在 socket 缺失时不影响调用方。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-connector-boundaries-"));
process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.DB_PATH = path.join(root, "boundaries.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const fixture = (async () => {
  const database = await import("../src/db/index.js");
  database.initDb();
  const connector = await import("../src/portal/connector.js");
  return { database, connector };
})();

const PROTOCOL_VERSION = "2026-08-05";
const scope = {
  userId: "connector-boundary-user",
  assistantId: "connector-boundary-instance",
  instanceId: "connector-boundary-instance",
  projectId: "invest-agent",
  connectorId: "test-connector-boundary",
  displayName: "boundary test",
};

function command(type: string, payload: Record<string, unknown>) {
  return { protocolVersion: PROTOCOL_VERSION, requestId: `boundary-${Math.random()}`, type, sentAt: new Date().toISOString(), payload };
}

test("trace.get replays the tool timeline and metering but never the prompt or reply body", async () => {
  const { database, connector } = await fixture;
  const suffix = `${process.pid}-${Date.now()}`;
  const traceId = `trace-body-${suffix}`;
  database.sqlite.prepare(`
    INSERT INTO agent_traces
      (trace_id, user_id, project_id, instance_id, conversation_id, channel, user_text, prompt_text, reply_text_raw,
       reply_text_sanitized, mode, status, agent_model, tool_calls, total_tokens, created_at)
    VALUES (?, ?, ?, ?, ?, 'web', ?, ?, ?, ?, 'chat', 'success', 'test-model', ?, 42, ?)
  `).run(
    traceId, scope.userId, scope.projectId, scope.instanceId, `conv-${suffix}`,
    `用户正文-${suffix}`, `系统提示-${suffix}`, `原始回复-${suffix}`, `脱敏回复-${suffix}`,
    JSON.stringify([{ tool: "portfolio.read", status: "success" }]),
    new Date().toISOString(),
  );
  const response = await connector.__test__.handleCommand(scope, command("trace.get", { traceId })) as { ok: boolean; data: { trace: Record<string, unknown> } };
  assert.equal(response.ok, true);
  const { trace } = response.data;
  assert.equal(trace.traceId, traceId);
  assert.deepEqual(trace.toolCalls, [{ tool: "portfolio.read", status: "success" }]);
  assert.equal(trace.totalTokens, 42);
  const serialized = JSON.stringify(trace);
  for (const secret of [`用户正文-${suffix}`, `系统提示-${suffix}`, `原始回复-${suffix}`, `脱敏回复-${suffix}`]) {
    assert.equal(serialized.includes(secret), false, `trace replay leaks: ${secret}`);
  }
  for (const key of Object.keys(trace)) {
    assert.doesNotMatch(key, /prompt|reply|userText/i, `trace replay carries body field: ${key}`);
  }
});

test("artifact.event is refused for an artifact the caller does not own", async () => {
  const { connector } = await fixture;
  const response = await connector.__test__.handleCommand(
    scope,
    command("artifact.event", { artifactId: `artifact-${process.pid}-${Date.now()}`, event: "download" }),
  ) as { ok: boolean; error?: { code: string } };
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, "ARTIFACT_SCOPE_MISMATCH");
});

test("progress forwarding is best effort: a missing socket or a throwing send never reaches the caller", async () => {
  const { connector } = await fixture;
  const forwardNothing = connector.__test__.makeProgressForwarder(() => null);
  assert.doesNotThrow(() => forwardNothing({ kind: "first_token" }));

  const sent: string[] = [];
  const forward = connector.__test__.makeProgressForwarder(() => ({
    readyState: 1,
    send(data: string) { sent.push(data); },
    close() {},
    addEventListener() {},
  }));
  forward({ kind: "tool_call", toolName: "portfolio.read" });
  assert.equal(sent.length, 1);
  const rawEnvelope = sent[0];
  assert.ok(rawEnvelope, "exactly one progress envelope is forwarded");
  const envelope = JSON.parse(rawEnvelope) as { type: string; payload: Record<string, unknown> };
  assert.equal(envelope.type, "conversation.chat.progress");
  assert.equal(envelope.payload.toolName, "portfolio.read");

  const throwing = connector.__test__.makeProgressForwarder(() => ({
    readyState: 1,
    send() { throw new Error("socket already closed"); },
    close() {},
    addEventListener() {},
  }));
  assert.doesNotThrow(() => throwing({ kind: "turn_end" }));
  const closed = connector.__test__.makeProgressForwarder(() => ({
    readyState: 3,
    send() { throw new Error("must not send on a closed socket"); },
    close() {},
    addEventListener() {},
  }));
  assert.doesNotThrow(() => closed({ kind: "turn_end" }));
});

test("conversation.organize fails closed when the assistant has no relay socket", async () => {
  const { connector } = await fixture;
  await assert.rejects(
    () => connector.requestPortalConversationOrganize(`no-socket-${process.pid}-${Date.now()}`, { action: "list" }),
    /PORTAL_CONNECTOR_OFFLINE/,
  );
});
