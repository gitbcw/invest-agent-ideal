/**
 * Agent 对话整理工具的确认边界：删除必须带有效 confirmationId；
 * Portal 侧全部失败时不消费确认，留待修正后重试。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addUserConfirmation, seedConversation } from "./helpers/backtest-fixture.js";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-conversation-organize-"));
process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.DB_PATH = path.join(root, "organize.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(root, ".sandbox-secret");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const fixture = (async () => {
  const database = await import("../src/db/index.js");
  database.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const connector = await import("../src/portal/connector.js");
  const scope = {
    userId: `organize-user-${process.pid}-${Date.now()}`,
    projectId: "invest-agent",
    instanceId: `organize-instance-${process.pid}-${Date.now()}`,
    conversationId: `organize-conversation-${process.pid}-${Date.now()}`,
  };
  seedConversation(database, scope);
  return { database, tools, connector, scope };
})();

function pendingStatus(database: { sqlite: { prepare(sql: string): { get(...args: unknown[]): unknown } } }, confirmationId: string): string | undefined {
  const row = database.sqlite.prepare("SELECT status FROM pending_sandbox_confirmations WHERE id=?").get(confirmationId) as { status: string } | undefined;
  return row?.status;
}

test("conversation.delete cannot run on a model-supplied confirm flag alone", async () => {
  const { tools, scope } = await fixture;
  const target = `organize-target-${process.pid}-${Date.now()}`;
  await assert.rejects(
    () => tools.callServiceTool("conversation.delete", { conversationIds: [target], confirmedByUser: true }, scope),
    /confirmationId is required after requesting confirmation/,
  );
});

test("a delete that removed nothing on the Portal side leaves the confirmation pending", async () => {
  const { database, tools, connector, scope } = await fixture;
  const target = `organize-target-${process.pid}-${Date.now()}`;
  const requested = await tools.callServiceTool("confirmations.request", {
    operation: "conversation.delete",
    payload: { conversationIds: [target] },
    summary: `删除对话 ${target}`,
  }, scope) as { confirmationId: string };
  assert.ok(requested.confirmationId, "the delete draft is registered");

  let portalDeleted = 0;
  connector.__test__.registerOrganizeSender(scope.instanceId, async (payload) => {
    assert.equal((payload as { confirm?: boolean }).confirm, true, "the Portal request is marked as confirmed");
    assert.deepEqual((payload as { conversationIds?: string[] }).conversationIds, [target]);
    return { deleted: portalDeleted, failed: portalDeleted > 0 ? [] : [target] };
  });
  try {
    addUserConfirmation(database, scope, `msg-${process.pid}-${Date.now()}`, "确认删除");

    const failed = await tools.callServiceTool("conversation.delete", { confirmationId: requested.confirmationId, confirmedByUser: true }, scope) as { ok: boolean; deleted: number };
    assert.equal(failed.ok, true);
    assert.equal(failed.deleted, 0);
    assert.equal(pendingStatus(database, requested.confirmationId), "pending", "a fully failed delete must not consume the confirmation");

    portalDeleted = 1;
    const succeeded = await tools.callServiceTool("conversation.delete", { confirmationId: requested.confirmationId, confirmedByUser: true }, scope) as { ok: boolean; deleted: number };
    assert.equal(succeeded.deleted, 1);
    assert.notEqual(pendingStatus(database, requested.confirmationId), "pending", "a successful delete consumes the confirmation");

    await assert.rejects(
      () => tools.callServiceTool("conversation.delete", { confirmationId: requested.confirmationId, confirmedByUser: true }, scope),
      /pending confirmation is unavailable|confirmation invalid/,
      "a consumed confirmation cannot be replayed",
    );
  } finally {
    connector.__test__.unregisterOrganizeSender(scope.instanceId);
  }
});
