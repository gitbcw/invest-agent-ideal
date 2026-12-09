/**
 * T-826 按需操盘记录：用户主动、经确认后保存；只记录，不改持仓、不触发交易。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { PROJECT_ID, addUserConfirmation, cleanupTempRoot, createContext, prepareTempRoot } from "./helpers/backtest-fixture.js";

const root = prepareTempRoot("invest-agent-operation-records-");
process.once("exit", () => cleanupTempRoot(root));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const records = await import("../src/services/operation-records.js");
  const scopeA = { userId: "op-user-a", projectId: PROJECT_ID, instanceId: "op-instance-a", conversationId: "op-conv-a" };
  const scopeB = { userId: "op-user-b", projectId: PROJECT_ID, instanceId: "op-instance-b", conversationId: "op-conv-b" };
  const contextA = await createContext(scopeA);
  const contextB = await createContext(scopeB);
  return { db, tools, records, scopeA, scopeB, contextA, contextB };
})();

const LIVE_BUY = {
  environment: "live", occurredAt: "2024-03-25T14:30:00+08:00", symbol: "600519", symbolName: "贵州茅台",
  action: "buy", quantity: 100, price: 1700.5, notes: "突破平台",
};

test("recording needs an explicit confirmation; the confirmed record is stored with its environment", async () => {
  const f = await fixture;
  const count = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_space_facts WHERE user_id=? AND event_type='operation_record'").get(f.scopeA.userId) as { n: number }).n;
  // 未带确认的调用就是“登记草案”，草案由服务端登记（2026-11-30 镜像：让模型自己登记时
  // 它把 operation 写成了 method_changes.propose）；登记不等于写入
  const requested = await f.tools.callServiceTool("operation.record", LIVE_BUY, f.contextA) as Record<string, any>;
  assert.equal(requested.ok, true, JSON.stringify(requested));
  assert.equal(requested.status, "confirmation_required");
  assert.ok(requested.confirmationId, "the draft is registered by the service");
  assert.equal(requested.record.symbol, "600519", "the draft echoes the record to show the user");
  assert.equal(count(), 0, "no record without the user's confirmation");
  await assert.rejects(
    () => f.tools.callServiceTool("operation.record", { ...LIVE_BUY, broker: "xx" }, f.contextA),
    /契约外字段/,
    "an invalid record is refused before anything is registered",
  );
  await assert.rejects(
    () => f.tools.callServiceTool("operation.record", { confirmationId: requested.confirmationId, confirmedByUser: true }, f.contextA),
    /confirmation is unavailable|predates|not an explicit confirmation/,
  );
  addUserConfirmation(f.db, f.scopeA, "op-msg-1", "确认记录");
  const saved = await f.tools.callServiceTool("operation.record", { confirmationId: requested.confirmationId, confirmedByUser: true }, f.contextA) as Record<string, any>;
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.duplicated, false);
  assert.equal(saved.record.environment, "live");
  assert.equal(saved.record.verification, "self_reported");
  assert.match(saved.environmentNotice, /未经券商核验/);
  const row = f.db.sqlite.prepare("SELECT event_type, source_type, summary_json FROM agent_space_facts WHERE fact_id=?").get(saved.record.factId) as Record<string, string>;
  assert.equal(row.event_type, "operation_record", "stored on the service-owned event base");
  assert.ok(row.summary_json, "the stored fact carries the record summary");
  assert.equal(JSON.parse(row.summary_json).symbol, "600519");
});

test("re-running the same confirmation is idempotent; the same key with different content is refused", async () => {
  const f = await fixture;
  const scope = { userId: f.scopeA.userId, projectId: PROJECT_ID, instanceId: f.scopeA.instanceId };
  const count = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_space_facts WHERE user_id=? AND event_type='operation_record'").get(scope.userId) as { n: number }).n;
  const before = count();
  const first = f.records.recordOperation(scope, { ...LIVE_BUY, symbol: "000001" }, "stable-key");
  const again = f.records.recordOperation(scope, { ...LIVE_BUY, symbol: "000001" }, "stable-key");
  assert.equal(again.duplicated, true);
  assert.equal(again.record.factId, first.record.factId);
  assert.equal(count(), before + 1, "resubmitting the same content does not create a second record");
  assert.throws(
    () => f.records.recordOperation(scope, { ...LIVE_BUY, symbol: "000001", quantity: 200 }, "stable-key"),
    (error: unknown) => (error as { code?: string }).code === "OPERATION_IDEMPOTENCY_CONFLICT",
  );
  assert.equal(count(), before + 1, "the conflict wrote nothing");
});

test("environment is mandatory and every field is validated", async () => {
  const f = await fixture;
  const invalid: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...LIVE_BUY, environment: "real" }, /environment 必须是/],
    [{ ...LIVE_BUY, symbol: "600519.SH" }, /6 位证券代码/],
    [{ ...LIVE_BUY, occurredAt: "2024-03-25T14:30:00" }, /带时区的 ISO 时刻/],
    [{ ...LIVE_BUY, action: "hold" }, /action 必须是/],
    [{ ...LIVE_BUY, quantity: -1 }, /quantity/],
    [{ ...LIVE_BUY, price: -3 }, /price/],
    [{ ...LIVE_BUY, broker: "xx" }, /契约外字段/],
  ];
  for (const [payload, pattern] of invalid) {
    assert.throws(() => f.records.normalizeOperationRecord(payload), pattern, JSON.stringify(payload));
  }
  assert.equal(f.records.normalizeOperationRecord({ ...LIVE_BUY, price: null }).price, null, "null = price not recorded");
});

test("listing filters and summarises the three environments separately", async () => {
  const f = await fixture;
  const scopeC = { userId: "op-user-c", projectId: PROJECT_ID, instanceId: "op-instance-c", conversationId: "op-conv-c" };
  await createContext(scopeC);   // 独立 scope：汇总不被其它用例的记录干扰
  const scope = { userId: scopeC.userId, projectId: PROJECT_ID, instanceId: scopeC.instanceId };
  f.records.recordOperation(scope, { ...LIVE_BUY, symbol: "600519", quantity: 100, price: 10 }, "l1");
  f.records.recordOperation(scope, { ...LIVE_BUY, environment: "paper", action: "sell", symbol: "000001", quantity: 50, price: 20, occurredAt: "2024-03-26T10:00:00+08:00" }, "p1");
  f.records.recordOperation(scope, { ...LIVE_BUY, environment: "backtest", symbol: "600519", quantity: 10, price: 5, occurredAt: "2024-03-27T10:00:00+08:00" }, "b1");

  const all = f.records.listOperations(scope);
  assert.deepEqual(all.byEnvironment, {
    live: { count: 1, quantity: 100, amount: 1000 },
    paper: { count: 1, quantity: 50, amount: 1000 },
    backtest: { count: 1, quantity: 10, amount: 50 },
  });
  assert.deepEqual(all.items.map((item) => item.symbol), ["600519", "000001", "600519"], "newest first");

  assert.deepEqual(f.records.listOperations(scope, { environment: "live" }).items.map((item) => item.environment), ["live"]);
  assert.deepEqual(f.records.listOperations(scope, { symbol: "000001" }).items.map((item) => item.environment), ["paper"]);
  assert.equal(f.records.listOperations(scope, { fromDate: "2024-03-26", toDate: "2024-03-26" }).items.length, 1);
  assert.equal(f.records.listOperations(scope, { limit: 2 }).items.length, 2);
  assert.throws(() => f.records.listOperations(scope, { environment: "real" as never }), /environment 必须/);

  const viaTool = await f.tools.callServiceTool("operation.list", { environment: "live" }, { ...scopeC, traceId: "t" }) as Record<string, any>;
  assert.equal(viaTool.ok, true);
  assert.equal(viaTool.items.length, 1);
  assert.match(viaTool.notice, /分开统计/);
});

test("records are isolated by scope and never touch holdings", async () => {
  const f = await fixture;
  const { getMastraPortfolioRevision } = await import("../src/lib/mastra-portfolio-backend.js");
  const before = getMastraPortfolioRevision(f.scopeA.userId, f.scopeA.instanceId);
  const requested = await f.tools.callServiceTool("operation.record", LIVE_BUY, f.contextA) as Record<string, any>;
  addUserConfirmation(f.db, f.scopeA, "op-msg-2", "确认");
  await f.tools.callServiceTool("operation.record", { confirmationId: requested.confirmationId, confirmedByUser: true }, f.contextA);
  assert.equal(getMastraPortfolioRevision(f.scopeA.userId, f.scopeA.instanceId), before, "recording a trade does not change the holdings revision");

  const other = await f.tools.callServiceTool("operation.list", {}, f.contextB) as Record<string, any>;
  assert.deepEqual(other.items, []);
});

test("re-submitting the record after the user's confirmation saves the confirmed draft instead of asking again", async () => {
  const f = await fixture;
  const scope = { userId: "op-user-d", projectId: PROJECT_ID, instanceId: "op-instance-d", conversationId: "op-conv-d" };
  const context = await createContext(scope);
  const draftRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM pending_sandbox_confirmations WHERE user_id=? AND operation='operation.record'").get(scope.userId) as { n: number }).n;
  const count = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM agent_space_facts WHERE user_id=? AND event_type='operation_record'").get(scope.userId) as { n: number }).n;
  const first = await f.tools.callServiceTool("operation.record", LIVE_BUY, context) as Record<string, any>;
  assert.equal(first.status, "confirmation_required");
  const registered = draftRows();
  assert.equal(count(), 0);

  // 用户确认后模型重新提交，且内容漂移（备注被改写）：保存的是用户确认过的那份草案
  addUserConfirmation(f.db, scope, "op-msg-d", "确认");
  const again = await f.tools.callServiceTool("operation.record", { ...LIVE_BUY, notes: "漂移后的备注" }, context) as Record<string, any>;
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.ok(again.record.factId, "the record is saved, no second confirmation");
  assert.equal(again.record.notes, LIVE_BUY.notes, "the confirmed content wins over the re-submitted one");
  assert.equal(draftRows(), registered, "no second draft");
  assert.equal(count(), 1);
});
