import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

/** T-506 P0（owner 2026-09-15 审查定案）：confirmations.request 登记入口按操作做
 * 字段契约校验。复现背景——9-13 mg 29 连拒 + 9-14 mgreplay 三模型复现：模型自造
 * schema（change_type/new_text/document 等形状）的畸形草案能通过登记，确认后陷入
 * A（只传 ID→恢复畸形草案缺字段）/B（重写全字段→永不匹配）双死路。契约让畸形
 * 草案在登记时即被可操作错误打回，模型同轮修正重新登记。 */

test("confirmation contract rejects schema-invented drafts with actionable errors (unit)", async () => {
  const { validateConfirmationContract } = await import("../src/lib/confirmation-contract.js");

  // watchlist.add：别名 stockCode 可用，code 格式校验与执行处理器同口径。
  assert.equal(validateConfirmationContract("watchlist.add", { stockCode: "600519", name: "贵州茅台" }).ok, true);
  const badCode = validateConfirmationContract("watchlist.add", { code: "sh600519" });
  assert.equal(badCode.ok, false);
  if (!badCode.ok) assert.match(badCode.error, /6 位数字代码/);

  // watch_rules.create：params 传数组（类型错）被拒；targetScope 可省（默认 manual）。
  const badParams = validateConfirmationContract("watch_rules.create", {
    stockCode: "600519", ruleType: "price_above", params: [1, 2],
  });
  assert.equal(badParams.ok, false);
  if (!badParams.ok) assert.match(badParams.error, /字段 params 必须是对象（当前是 数组）/);
  assert.equal(validateConfirmationContract("watch_rules.create", {
    stockCode: "600519", ruleType: "price_above", params: { threshold: 10 },
  }).ok, true);

  // watch_rules.update：id 必须是数字；至少字段契约层放行只带 id 的草案（可执行性
  // 在 validateConfirmationDraft 判），契约外字段（如 stockCode/ruleType）被拒。
  const stringId = validateConfirmationContract("watch_rules.update", { id: "102", enabled: false });
  assert.equal(stringId.ok, false);
  if (!stringId.ok) assert.match(stringId.error, /字段 id 必须是数字（当前是 string）/);
  const retype = validateConfirmationContract("watch_rules.update", { id: 102, ruleType: "ma_cross" });
  assert.equal(retype.ok, false);
  if (!retype.ok) assert.match(retype.error, /存在契约外字段：ruleType/);
  assert.equal(validateConfirmationContract("watch_rules.update", { id: 102, enabled: false }).ok, true);
  assert.equal(validateConfirmationContract("watch_rules.update", { id: 102, params: { operator: ">=", value: 40 } }).ok, true);

  // watch_rules.delete：ids 必填非空数组；单个 id 形状被拒并提示允许字段。
  const singleId = validateConfirmationContract("watch_rules.delete", { id: 102 });
  assert.equal(singleId.ok, false);
  if (!singleId.ok) {
    assert.match(singleId.error, /缺少必填字段 ids/);
    assert.match(singleId.error, /允许的字段：ids/);
  }
  const emptyIds = validateConfirmationContract("watch_rules.delete", { ids: [] });
  assert.equal(emptyIds.ok, false);
  if (!emptyIds.ok) assert.match(emptyIds.error, /字段 ids 不能是空数组/);
  assert.equal(validateConfirmationContract("watch_rules.delete", { ids: [101, 102] }).ok, true);

  // 无契约操作（语义级校验已存在）放行。
  assert.equal(validateConfirmationContract("preferences.apply", { any: "shape" }).ok, true);

  // portfolio.apply_changes（2026-10-27 dyk 调仓回归）：顶层契约锁字段集；
  // 自造结构（changes/cash_delta 等）被拒并列出允许字段；expectedLastConfirmedAt 可为 null；
  // 类型漂移（数组字段传字符串）被拒。
  const invented = validateConfirmationContract("portfolio.apply_changes", {
    changes: [{ symbol: "002648", quantity: 400, price: 25.5 }],
    cash_delta: 10200,
  });
  assert.equal(invented.ok, false);
  if (!invented.ok) {
    assert.match(invented.error, /存在契约外字段：changes、cash_delta/);
    assert.match(invented.error, /允许的字段：upsertHoldings、removeHoldingCodes、watchlistActions、cashRatioPercent、expectedLastConfirmedAt、expectedRevision、summary/);
  }
  assert.equal(validateConfirmationContract("portfolio.apply_changes", {
    upsertHoldings: [{ code: "002648", name: "卫星化学", shares: 500 }],
    expectedLastConfirmedAt: null,
  }).ok, true);
  const drift = validateConfirmationContract("portfolio.apply_changes", { upsertHoldings: "002648" });
  assert.equal(drift.ok, false);
  if (!drift.ok) assert.match(drift.error, /字段 upsertHoldings 必须是数组（当前是 string）/);
});

test("confirmations.request entry rejects malformed watchlist.add drafts and registers valid ones (integration)", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-confirm-contract-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  try {
    const { db, initDb } = await import("../src/db/index.js");
    const { conversationSessions, pendingSandboxConfirmations } = await import("../src/db/schema.js");
    const { eq } = await import("drizzle-orm");
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
    const { ensureWorkspace, resolveWorkspacePath } = await import("../src/lib/workspace.js");

    const userId = "confirm-contract-test";
    const instanceId = "invest-agent-confirm-contract-test";
    const conversationId = "confirm-contract-conversation";
    const context = { userId, instanceId, projectId: "invest-agent", conversationId, workspacePath: resolveWorkspacePath(userId) };

    initDb();
    await ensureWorkspace({ userId, tenantId: userId, projectId: "invest-agent" });
    const now = new Date().toISOString();
    await db.insert(conversationSessions).values({
      conversationId, userId, projectId: "invest-agent", instanceId, assistantId: instanceId,
      channel: "web", title: "Confirmation contract entry", createdAt: now, updatedAt: now,
    });

    // 畸形草案在登记入口被拒，且错误可操作（格式校验 + 契约外字段 + 允许字段）。
    await assert.rejects(
      () => callServiceTool("confirmations.request", {
        operation: "watchlist.add",
        payload: { code: "sh600519", name: "贵州茅台", reason: "追涨", note: "契约外字段" },
        summary: "加自选草案",
      }, context),
      (error: unknown) => {
        assert.match(String(error), /watchlist\.add 的字段契约/);
        assert.match(String(error), /6 位数字代码/);
        assert.match(String(error), /契约外字段：note/);
        assert.match(String(error), /允许的字段：/);
        return true;
      },
    );
    // 拒绝发生在登记之前：不产生 pending 记录。
    const pendings = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.userId, userId));
    assert.equal(pendings.length, 0);

    // 合法草案正常登记（回归：契约不得误伤正常流程）。
    const requested = await callServiceTool("confirmations.request", {
      operation: "watchlist.add",
      payload: { code: "600519", name: "贵州茅台", reason: "纪律修订示例" },
      summary: "加自选草案",
    }, context) as { ok: boolean; confirmationId: string };
    assert.equal(requested.ok, true);
    const [pending] = await db.select().from(pendingSandboxConfirmations).where(eq(pendingSandboxConfirmations.id, requested.confirmationId));
    assert.ok(pending, "valid draft must be registered");
    const stored = JSON.parse(pending.requestBody ?? "{}");
    assert.equal(stored.code, "600519");
    assert.equal(stored.reason, "纪律修订示例");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
