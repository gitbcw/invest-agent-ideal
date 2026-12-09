import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/** 复刻 2026-10-27 dyk 调仓三连败（确认轮 payload 连拒后放弃）：
 * ① 草案轮模型可用持仓项别名（stockCode/quantity/costPrice/note）登记，
 *   别名归一到契约字段（costPrice 不再被静默丢弃）；未知持仓项字段当场打回。
 * ② 确认轮模型送自造结构（changes/…）时，此前只收到"change set is empty"
 *   类字段错误、永远走不到复用短路，三次失败后放弃。修复 = 可执行草案定位
 *   前移：契约不过或规划抛错都改为复用已确认草案并指路执行（原错误随
 *   warning 返回），不再登记新草案。
 * ③ 只传 confirmationId 执行恢复的是登记记录（别名归一后的业务值）。 */
test("garbage payload after user confirmation reuses the executable draft instead of dying in field errors (dyk 2026-10-27 regression)", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-confirm-dyk-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  try {
    const { eq } = await import("drizzle-orm");
    const { db, initDb } = await import("../src/db/index.js");
    const { conversationMessages, conversationSessions, pendingSandboxConfirmations } = await import("../src/db/schema.js");
    const { ensureWorkspace, resolveWorkspacePath } = await import("../src/lib/workspace.js");
    const { readMastraPortfolioProjection } = await import("../src/lib/mastra-portfolio-backend.js");
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");

    const userId = "confirm-dyk-user";
    const instanceId = "invest-agent-confirm-dyk-user";
    const conversationId = "confirm-dyk-conversation";
    const context = { userId, instanceId, projectId: "invest-agent", conversationId, workspacePath: resolveWorkspacePath(userId) };
    // dyk 生产记录的真实形状：权重按小数存、现金只有金额没有 ratio_percent——
    // 不传 cashRatioPercent 时 100% 合计校验不触发，部分更新本可直接通过。
    const revision = "2026-07-22T19:48:03+08:00";
    const seedPortfolio = {
      cash: { available: 48828, currency: "CNY", notes: "活钱" },
      holdings: [
        { code: "600036", name: "招商银行", weight: 0.1151, cost: 38, shares: 1100 },
        { code: "002648", name: "卫星化学", weight: 0.024, cost: 9.7, shares: 900 },
      ],
      watchlist: [], accounts: [],
      last_confirmed_at: revision, last_confirmed_by: "user",
    };

    initDb();
    await ensureWorkspace({ userId, tenantId: userId, projectId: "invest-agent" });
    (await import("../src/db/index.js")).sqlite.prepare(
      `INSERT INTO mastra_portfolio_states (user_id,project_id,instance_id,portfolio_json,source_path,source_checksum,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(userId, "invest-agent", instanceId, JSON.stringify(seedPortfolio), "service-owned://portfolio", "test:seed", revision, "test-seed", revision, revision);
    const now = new Date().toISOString();
    await db.insert(conversationSessions).values({
      conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
      channel: "web", title: "dyk payload regression", createdAt: now, updatedAt: now,
    });
    const insertUserMessage = (messageId: string, content: string, createdAt: Date) =>
      db.insert(conversationMessages).values({
        messageId, conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
        channel: "web", role: "user", content, createdAt: createdAt.toISOString(),
      });

    // 草案轮：模型用别名构造持仓项（dyk 实测形状），别名必须归一而非静默丢弃。
    await insertUserMessage("dyk-request", "确认保存：卫星化学 25.50 卖出 400 股，剩 500 股", new Date(Date.now() - 120_000));
    const draft = await callServiceTool("confirmations.request", {
      operation: "portfolio.apply_changes",
      payload: {
        upsertHoldings: [{ stockCode: "002648", stockName: "卫星化学", quantity: 500, costPrice: 9.7, note: "25.50卖出400股" }],
      },
      summary: "卫星化学降到500股",
    }, context) as { confirmationId: string; warning?: string };
    assert.equal(draft.warning, undefined);
    const [pendingRow] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, draft.confirmationId));
    assert.ok(pendingRow, "the draft must be registered as a pending confirmation");
    const stored = JSON.parse(pendingRow.requestBody ?? "{}");
    const storedHolding = (stored.upsertHoldings ?? [])[0] ?? {};
    assert.equal(storedHolding.code, "002648", "stockCode alias must be normalized to code in the registered draft");
    assert.equal(storedHolding.shares, 500, "quantity alias must reach shares instead of being dropped");
    assert.equal(storedHolding.cost, 9.7, "costPrice alias must reach cost instead of being dropped");

    // 草案轮对照：未知持仓项字段（price）当场打回并列出允许字段——同晚
    // watchlist.add 的契约报错让同一模型一次改对，这里把同款可操作性给到持仓项。
    await assert.rejects(
      () => callServiceTool("confirmations.request", {
        operation: "portfolio.apply_changes",
        payload: { upsertHoldings: [{ stockCode: "002648", stockName: "卫星化学", price: 25.5 }] },
        summary: "未知字段草案",
      }, context),
      (error: unknown) => {
        assert.match((error as Error).message, /持仓项存在契约外字段：price/);
        assert.match((error as Error).message, /允许的字段：code、name、weight、cost、shares、notes/);
        return true;
      },
    );

    // 用户确认（晚于草案注册）。
    await insertUserMessage("dyk-confirm", "确认生效", new Date(Date.now() + 1_000));

    // 事故行为 ①：确认轮模型送自造顶层结构（dyk 实测的 changes/形状）——
    // 不得死在字段错误里；必须复用已确认草案并指路执行，且不新建 pending。
    const inventedShape = await callServiceTool("confirmations.request", {
      operation: "portfolio.apply_changes",
      payload: { changes: [{ symbol: "002648", type: "sell", quantity: 400, price: 25.5 }], cash_delta: 10200 },
      summary: "自造结构",
    }, context) as { confirmationId: string; reused?: boolean; instruction?: string; warning?: string };
    assert.equal(inventedShape.confirmationId, draft.confirmationId, "an invalid payload must reuse the executable confirmed draft");
    assert.equal(inventedShape.reused, true);
    assert.match(inventedShape.instruction!, /portfolio\.apply_changes/, "the model must be told which tool to execute");
    assert.match(inventedShape.instruction!, new RegExp(draft.confirmationId));
    assert.match(inventedShape.warning!, /无效/, "the original field error must survive in the warning");

    // 事故行为 ②：契约通过但规划抛错（权重单位混用触发 100% 合计校验）——
    // 同样复用已确认草案，规划错误随 warning 返回，不登记、不放大失败。
    const planningFailure = await callServiceTool("confirmations.request", {
      operation: "portfolio.apply_changes",
      payload: { upsertHoldings: [{ code: "002648", name: "卫星化学", weight: 1.31 }], cashRatioPercent: 15.97 },
      summary: "规划失败形状",
    }, context) as { confirmationId: string; reused?: boolean; instruction?: string; warning?: string };
    assert.equal(planningFailure.confirmationId, draft.confirmationId);
    assert.equal(planningFailure.reused, true);
    assert.match(planningFailure.warning!, /portfolio allocation must total 100%/);

    const pendings = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.userId, userId));
    assert.equal(pendings.filter((row) => row.status === "pending").length, 1, "invalid payloads after confirmation must not register new drafts");

    // 解药：模型按指路只传 confirmationId 执行——写入的是登记记录（别名归一后的业务值）。
    const applied = await callServiceTool("portfolio.apply_changes", {
      confirmedByUser: true,
      confirmationId: draft.confirmationId,
    }, context) as { ok: boolean };
    assert.equal(applied.ok, true);
    const saved = readMastraPortfolioProjection(userId, instanceId) as {
      holdings?: Array<{ code: string; shares?: number | null; cost?: number | null; weight?: number }>;
      cash?: { available?: number };
    };
    const satellite = saved.holdings?.find((item) => item.code === "002648");
    assert.equal(satellite?.shares, 500, "the registered draft (alias-normalized) is what gets executed");
    assert.equal(satellite?.cost, 9.7);
    assert.equal(satellite?.weight, 0.024, "an untouched field must keep its stored value");
    assert.equal(saved.cash?.available, 48828);
    const [consumed] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, draft.confirmationId));
    assert.ok(consumed, "the executed draft stays on record as consumed");
    assert.equal(consumed.status, "confirmed");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
