import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/** 2026-10-27：对话 Agent 此前只能 watch_rules.create，规则改/删只有 Portal 巡检页
 * 能做（用户要清理 6 条过时规则时 Agent 只能让其手动操作）。本测试覆盖新增的
 * watch_rules.update / watch_rules.delete 走绑定确认流的完整闭环：登记契约 →
 * 可执行性预检 → 用户确认 → 只传 confirmationId 执行 → 规则落库变化 + 确认消费。 */

async function setupHarness(label: string) {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), `invest-agent-${label}-`));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  const { db, initDb } = await import("../src/db/index.js");
  const { conversationMessages, conversationSessions } = await import("../src/db/schema.js");
  const { ensureWorkspace, resolveWorkspacePath } = await import("../src/lib/workspace.js");

  const userId = `${label}-user`;
  const instanceId = `invest-agent-${label}-user`;
  const conversationId = `${label}-conversation`;
  const context = { userId, instanceId, projectId: "invest-agent", conversationId, workspacePath: resolveWorkspacePath(userId) };

  initDb();
  await ensureWorkspace({ userId, tenantId: userId, projectId: "invest-agent" });
  const now = new Date().toISOString();
  await db.insert(conversationSessions).values({
    conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
    channel: "web", title: `watch rules mutation ${label}`, createdAt: now, updatedAt: now,
  });

  let messageSeq = 0;
  const insertUserMessage = (content: string, createdAt: Date) =>
    db.insert(conversationMessages).values({
      messageId: `${label}-msg-${++messageSeq}`, conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
      channel: "web", role: "user", content, createdAt: createdAt.toISOString(),
    });

  return { tempRoot, userId, instanceId, conversationId, context, insertUserMessage };
}

test("watch_rules.delete: batch draft → user confirmation → confirmationId-only execution removes exactly the registered rules", async () => {
  const harness = await setupHarness("wr-delete");
  try {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../src/db/index.js");
    const { pendingSandboxConfirmations } = await import("../src/db/schema.js");
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
    const { createWatchRule, getWatchRuleById, listWatchRules } = await import("../src/services/watch-rules.js");
    const { userId, instanceId, context, insertUserMessage } = harness;

    const mk = (stockCode: string, stockName: string, value: number) => createWatchRule({
      userId, instanceId, stockCode, stockName, ruleType: "price_cross", params: { operator: ">=", value },
    });
    const stale1 = await mk("002460", "赣锋锂业", 55.2);
    const stale2 = await mk("002240", "盛新锂能", 34.7);
    const keep = await mk("002460", "赣锋锂业", 30);
    // 另一个用户的规则：scope 隔离，不能被本用户的草案命中。
    const foreign = await createWatchRule({
      userId: "someone-else", instanceId: "invest-agent-someone-else", stockCode: "600519", stockName: "贵州茅台",
      ruleType: "price_cross", params: { operator: ">=", value: 1800 },
    });

    await insertUserMessage("把 102 和 106 这两条过时规则删掉", new Date(Date.now() - 120_000));

    // 登记期预检：不存在 / 跨用户的 id 直接打回，错误里点名哪些 id 有问题。
    await assert.rejects(
      () => callServiceTool("confirmations.request", {
        operation: "watch_rules.delete", payload: { ids: [stale1.id, foreign.id, 99999] }, summary: "清理旧规则",
      }, context),
      (error: unknown) => {
        assert.match(String(error), /确认草案不可执行/);
        assert.match(String(error), new RegExp(`规则 ${foreign.id}、99999 不存在或不属于当前用户`));
        return true;
      },
    );
    const noPending = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.userId, userId));
    assert.equal(noPending.length, 0, "rejected drafts must not be registered");

    // 合法草案：乱序 + 重复 + 字符串 id，登记记录归一为去重升序数字数组。
    const draft = await callServiceTool("confirmations.request", {
      operation: "watch_rules.delete",
      payload: { ids: [stale2.id, String(stale1.id), stale2.id] },
      summary: "删除 2 条过时价格规则",
    }, context) as { ok: boolean; confirmationId: string };
    assert.equal(draft.ok, true);
    const [registered] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, draft.confirmationId));
    assert.ok(registered);
    assert.equal(registered.resourceType, "watch_rule");
    assert.deepEqual(JSON.parse(registered.requestBody ?? "{}"), { ids: [stale1.id, stale2.id].sort((a, b) => a - b) });

    // 未确认先执行：最近一条用户消息早于草案注册 → 时序校验拒绝，什么都没删。
    await assert.rejects(
      () => callServiceTool("watch_rules.delete", { confirmedByUser: true, confirmationId: draft.confirmationId }, context),
      /recent user confirmation predates the draft/,
    );
    assert.ok(await getWatchRuleById(stale1.id, userId, instanceId), "rule must survive a rejected execution");

    // 草案之后的非确认消息也不放行。
    await insertUserMessage("等一下，先看看 107 之后那几条是什么", new Date(Date.now() + 500));
    await assert.rejects(
      () => callServiceTool("watch_rules.delete", { confirmedByUser: true, confirmationId: draft.confirmationId }, context),
      /recent user message is not an explicit confirmation/,
    );
    assert.ok(await getWatchRuleById(stale2.id, userId, instanceId));

    await insertUserMessage("确认", new Date(Date.now() + 1_000));

    // 只传 confirmationId：从登记记录恢复草案执行。
    const result = await callServiceTool("watch_rules.delete", {
      confirmedByUser: true, confirmationId: draft.confirmationId,
    }, context) as { ok: boolean; removedIds: number[]; missingIds: number[] };
    assert.equal(result.ok, true);
    assert.deepEqual(result.removedIds, [stale1.id, stale2.id].sort((a, b) => a - b));
    assert.deepEqual(result.missingIds, []);

    assert.equal(await getWatchRuleById(stale1.id, userId, instanceId), null);
    assert.equal(await getWatchRuleById(stale2.id, userId, instanceId), null);
    assert.ok(await getWatchRuleById(keep.id, userId, instanceId), "unregistered rule must be untouched");
    assert.ok(await getWatchRuleById(foreign.id, "someone-else", "invest-agent-someone-else"), "other user's rule must be untouched");
    assert.equal((await listWatchRules(userId, instanceId)).length, 1);

    const [consumed] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, draft.confirmationId));
    assert.ok(consumed, "the executed confirmation must stay on record as consumed");
    assert.equal(consumed.status, "confirmed");

    // 已消费的确认不能重放。
    await assert.rejects(
      () => callServiceTool("watch_rules.delete", { confirmedByUser: true, confirmationId: draft.confirmationId }, context),
      /pending confirmation is unavailable/,
    );
  } finally {
    await rm(harness.tempRoot, { recursive: true, force: true });
  }
});

test("watch_rules.delete: execution payload is compared order/format-insensitively; a different id set is rejected without writes", async () => {
  const harness = await setupHarness("wr-delete-drift");
  try {
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
    const { createWatchRule, getWatchRuleById } = await import("../src/services/watch-rules.js");
    const { userId, instanceId, context, insertUserMessage } = harness;

    const a = await createWatchRule({ userId, instanceId, stockCode: "601579", stockName: "会稽山", ruleType: "price_cross", params: { operator: ">=", value: 19.3 } });
    const b = await createWatchRule({ userId, instanceId, stockCode: "601579", stockName: "会稽山", ruleType: "ma_cross", params: { period: 25, direction: "break_below" } });
    const c = await createWatchRule({ userId, instanceId, stockCode: "002240", stockName: "盛新锂能", ruleType: "price_cross", params: { operator: "<=", value: 18 } });

    await insertUserMessage("会稽山已经不在持仓了，两条规则都删掉", new Date(Date.now() - 120_000));
    const draft = await callServiceTool("confirmations.request", {
      operation: "watch_rules.delete", payload: { ids: [b.id, a.id] }, summary: "删除会稽山 2 条规则",
    }, context) as { confirmationId: string };
    await insertUserMessage("可以", new Date(Date.now() + 1_000));

    // 显式带不同的 id 集合执行 → 与草案不一致，拒绝且不写。
    await assert.rejects(
      () => callServiceTool("watch_rules.delete", { confirmedByUser: true, confirmationId: draft.confirmationId, ids: [a.id, c.id] }, context),
      /confirmation payload mismatch/,
    );
    assert.ok(await getWatchRuleById(a.id, userId, instanceId));
    assert.ok(await getWatchRuleById(c.id, userId, instanceId));

    // 同一集合、不同顺序 + 字符串形态 → 归一后一致，正常执行。
    const result = await callServiceTool("watch_rules.delete", {
      confirmedByUser: true, confirmationId: draft.confirmationId, ids: [String(a.id), b.id],
    }, context) as { removedIds: number[] };
    assert.deepEqual(result.removedIds, [a.id, b.id].sort((x, y) => x - y));
    assert.equal(await getWatchRuleById(a.id, userId, instanceId), null);
    assert.equal(await getWatchRuleById(b.id, userId, instanceId), null);
    assert.ok(await getWatchRuleById(c.id, userId, instanceId), "rule outside the draft must survive");
  } finally {
    await rm(harness.tempRoot, { recursive: true, force: true });
  }
});

test("watch_rules.update: disable via enabled:false and re-threshold via params, both through bound confirmation", async () => {
  const harness = await setupHarness("wr-update");
  try {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../src/db/index.js");
    const { pendingSandboxConfirmations } = await import("../src/db/schema.js");
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
    const { createWatchRule, getWatchRuleById } = await import("../src/services/watch-rules.js");
    const { userId, instanceId, context, insertUserMessage } = harness;

    const rule = await createWatchRule({
      userId, instanceId, stockCode: "002460", stockName: "赣锋锂业", ruleType: "price_cross",
      params: { operator: ">=", value: 55.2 }, notification: { priority: "P1", push: true },
    });
    assert.equal(rule.enabled, true);

    await insertUserMessage("先把赣锋那条 55.2 的规则停掉", new Date(Date.now() - 120_000));

    // 登记期预检：没有可更新字段 / 规则不存在 / 参数不合法都在登记时打回。
    await assert.rejects(
      () => callServiceTool("confirmations.request", { operation: "watch_rules.update", payload: { id: rule.id } }, context),
      /没有可更新字段/,
    );
    await assert.rejects(
      () => callServiceTool("confirmations.request", { operation: "watch_rules.update", payload: { id: 424242, enabled: false } }, context),
      /规则不存在/,
    );
    await assert.rejects(
      () => callServiceTool("confirmations.request", {
        operation: "watch_rules.update", payload: { id: rule.id, params: { operator: ">=", value: -1 } },
      }, context),
      /price_cross\.value 必须是正数/,
    );

    // 停用草案。
    const disableDraft = await callServiceTool("confirmations.request", {
      operation: "watch_rules.update", payload: { id: rule.id, enabled: false }, summary: "停用赣锋 55.2 规则",
    }, context) as { confirmationId: string };
    const [registered] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, disableDraft.confirmationId));
    assert.ok(registered);
    assert.equal(registered.resourceType, "watch_rule");
    assert.equal(registered.resourceId, String(rule.id));
    assert.deepEqual(JSON.parse(registered.requestBody ?? "{}"), { id: rule.id, enabled: false });

    await insertUserMessage("好", new Date(Date.now() + 1_000));
    const disabled = await callServiceTool("watch_rules.update", {
      confirmedByUser: true, confirmationId: disableDraft.confirmationId,
    }, context) as { ok: boolean; rule: { id: number; enabled: boolean; params: Record<string, unknown>; notification: { priority: string } } };
    assert.equal(disabled.ok, true);
    assert.equal(disabled.rule.id, rule.id);
    assert.equal(disabled.rule.enabled, false);
    // 未提供的字段保持原值。
    assert.deepEqual(disabled.rule.params, { operator: ">=", value: 55.2 });
    assert.equal(disabled.rule.notification.priority, "P1");
    assert.equal((await getWatchRuleById(rule.id, userId, instanceId))?.enabled, false);

    // 改阈值草案（params 整体替换），执行时显式带字符串 id 也能与草案对上。
    await insertUserMessage("阈值改成 40 再启用", new Date(Date.now() + 2_000));
    const rethresholdDraft = await callServiceTool("confirmations.request", {
      operation: "watch_rules.update",
      payload: { id: rule.id, params: { operator: ">=", value: 40 }, enabled: true },
      summary: "赣锋规则阈值 55.2 → 40 并启用",
    }, context) as { confirmationId: string };
    await insertUserMessage("确认", new Date(Date.now() + 3_000));
    const updated = await callServiceTool("watch_rules.update", {
      confirmedByUser: true, confirmationId: rethresholdDraft.confirmationId,
      id: String(rule.id), params: { operator: ">=", value: 40 }, enabled: true,
    }, context) as { rule: { enabled: boolean; params: Record<string, unknown>; source: Record<string, unknown> } };
    assert.equal(updated.rule.enabled, true);
    assert.deepEqual(updated.rule.params, { operator: ">=", value: 40 });
    assert.equal(updated.rule.source.kind, "mcp_tool");
  } finally {
    await rm(harness.tempRoot, { recursive: true, force: true });
  }
});
