import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ServiceToolContext } from "../src/mcp/service-tools-core.js";
import type { RuntimeAgent } from "../src/runtime/agent.js";

test("Portal receipts use committed rule IDs and bound downloadable files", async (t) => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "portal-turn-receipts-"));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "runtime.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.RUNTIME_DATA_ROOT = path.join(tempRoot, "runtime");
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  const { initDb } = await import("../src/db/index.js");
  const { ensureWorkspace, resolveWorkspacePath } = await import("../src/lib/workspace.js");
  const { appendConversationMessage, chatViaConversationLog, getConversationMessage } = await import("../src/services/conversation-log.js");
  const { readConversationArtifactPayload } = await import("../src/services/conversation-artifacts.js");
  const { listWatchRules } = await import("../src/services/watch-rules.js");
  const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
  const { findInProcessTool } = await import("../src/mastra/tools/index.js");
  const scope = { userId: "receipt-user", instanceId: "invest-agent-receipt-user", projectId: "invest-agent" };
  const conversationId = "web_receipt_test";
  initDb();
  await ensureWorkspace({ ...scope, tenantId: scope.userId });
  const toolContext: ServiceToolContext = { ...scope, conversationId, workspacePath: resolveWorkspacePath(scope.userId), channel: "web" };
  const chat = (text: string, reply: (traceId: string) => Promise<string>) => chatViaConversationLog({
    ...scope,
    conversationId,
    text,
    agent: {
      handleMessage: async (message) => ({
        content: { type: "text", text: await reply(message.id) },
        finished: true,
      }),
    } as RuntimeAgent,
  });

  await t.test("a stale failure does not override successful rule creation, including a duplicate retry", async () => {
    appendConversationMessage({ scope, conversationId, channel: "web", role: "user", content: "准备盯盘提醒" });
    const drafts: string[] = [];
    for (let index = 0; index < 14; index++) {
      const draft = await callServiceTool("confirmations.request", {
        operation: "watch_rules.create",
        payload: { stockCode: String(600000 + index), ruleType: "price_cross", params: { operator: ">=", value: 10 } },
        summary: "创建价格提醒",
      }, toolContext) as { confirmationId: string };
      drafts.push(draft.confirmationId);
    }

    const result = await chat("确认", async (traceId) => {
      const context = { ...toolContext, traceId };
      await assert.rejects(() => callServiceTool("watch_rules.create", {
        confirmedByUser: true,
        confirmationId: drafts[0],
        stockCode: "600000",
        ruleType: "price_cross",
        params: { operator: ">=", value: 99 },
      }, context), /payload mismatch/);

      const tool = findInProcessTool("watch_rules.create");
      assert.ok(tool);
      for (const confirmationId of drafts) {
        const request = { confirmationId, confirmedByUser: true };
        const outcome = await tool.execute(request, context) as { ok: boolean };
        assert.equal(outcome.ok, true);
      }
      await assert.rejects(() => callServiceTool(tool.id, {
        confirmationId: drafts[0], confirmedByUser: true,
      }, context), /confirmation/);
      return "**12 条提醒已创建生效，另外 2 条需要你再确认。**\n\n触发条件是价格达到阈值。";
    });

    assert.equal((await listWatchRules(scope.userId, scope.instanceId)).length, 14);
    assert.match(result.assistantMessage.content, /本轮已创建 14 条盯盘规则/);
    assert.match(result.assistantMessage.content, /触发条件/);
    assert.doesNotMatch(result.assistantMessage.content, /12 条|再确认/);
    assert.equal(getConversationMessage(result.assistantMessage.messageId)?.content, result.assistantMessage.content);
  });

  await t.test("a missing file cannot produce a downloadable or mobile delivery receipt", async () => {
    const result = await chat("把表格发给我手机", async (traceId) => {
      const publish = await callServiceTool("artifacts.publish", {
        relativePath: "deliveries/missing.xlsx", existingFileRequest: true,
      }, { ...toolContext, traceId }) as { ok: boolean; error: string };
      assert.deepEqual([publish.ok, publish.error], [false, "artifact_not_found"]);
      return "表格已经作为附件卡片挂在上一条回复下方。文件已发送到微信。";
    });
    assert.match(result.assistantMessage.content, /本轮未生成可下载附件/);
    assert.match(result.assistantMessage.content, /没有手机端文件发送回执/);
    assert.doesNotMatch(result.assistantMessage.content, /已经作为附件卡片|已发送到微信/);
    assert.equal(result.assistantMessage.metadata?.artifacts, undefined);
  });

  await t.test("a real XLSX is bound and readable: no fixed wording is added, the draft's own file claim is dropped, the mobile claim is corrected", async () => {
    let artifactId = "";
    const result = await chat("生成一张表", async (traceId) => {
      const spreadsheet = await callServiceTool("spreadsheet.create", {
        fileName: "receipt.xlsx", columns: ["价格"], rows: [[10]],
      }, { ...toolContext, traceId }) as { artifact: { artifactId: string } };
      artifactId = spreadsheet.artifact.artifactId;
      return "文件可直接下载，已发到手机端。";
    });
    const cards = result.assistantMessage.metadata?.artifacts as { artifactId: string }[];
    assert.deepEqual(cards.map((card) => card.artifactId), [artifactId]);
    // The card (and the rail auto-opening on desktop) is the receipt; no canned line is prepended.
    assert.doesNotMatch(result.assistantMessage.content, /本轮文件可从下方附件下载/);
    assert.doesNotMatch(result.assistantMessage.content, /可直接下载|已发到手机/);
    assert.match(result.assistantMessage.content, /没有手机端文件发送回执/);
    const download = await readConversationArtifactPayload({ ...scope, artifactId });
    assert.equal(Buffer.from(download.payload.base64, "base64").subarray(0, 2).toString(), "PK");
  });

  await t.test("a reply that produced a file is stored verbatim", async () => {
    const draft = "**结论：准备行动（不新增买入）**\n\n各品种按现有计划执行。";
    const result = await chat("复盘一下", async (traceId) => {
      await callServiceTool("spreadsheet.create", {
        fileName: "plan.xlsx", columns: ["品种"], rows: [["A"]],
      }, { ...toolContext, traceId });
      return draft;
    });
    assert.equal((result.assistantMessage.metadata?.artifacts as unknown[] | undefined)?.length, 1);
    assert.equal(result.assistantMessage.content, draft);
    assert.equal(getConversationMessage(result.assistantMessage.messageId)?.content, draft);
  });
});
