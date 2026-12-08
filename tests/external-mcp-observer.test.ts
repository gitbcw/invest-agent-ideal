import assert from "node:assert/strict";
import test from "node:test";
import { db, initDb } from "../src/db/index.js";
import { externalMcpToolCalls } from "../src/db/schema.js";
import {
  observedToolCallFromBody,
  readExternalMcpToolCallStats,
  reserveExternalMcpToolCall,
  resolveExternalMcpToolCallBudget,
} from "../src/services/external-mcp-observer.js";

test("recognizes only JSON-RPC tools/call requests", () => {
  assert.deepEqual(observedToolCallFromBody({ method: "tools/call", id: 7, params: { name: "get_realtime_quote" } }), {
    toolName: "get_realtime_quote",
    responseId: 7,
    requestId: "7",
    arguments: undefined,
  });
  assert.deepEqual(observedToolCallFromBody({ method: "tools/call", id: "call-7", params: { name: "get_realtime_quote" } }), {
    toolName: "get_realtime_quote",
    responseId: "call-7",
    requestId: "call-7",
    arguments: undefined,
  });
  assert.equal(observedToolCallFromBody({ method: "tools/list", id: 8 }), null);
});

test("JSON-RPC request ids do not affect invocation identity", () => {
  const state = { totalCalls: 0, identicalCallCounts: new Map<string, number>() };
  const budget = { maxCalls: 12, maxIdenticalCalls: 1 };
  const first = observedToolCallFromBody({
    jsonrpc: "2.0",
    id: 101,
    method: "tools/call",
    params: { name: "get_hist_kline", arguments: { symbol: "600519" } },
  })!;
  const second = observedToolCallFromBody({
    jsonrpc: "2.0",
    id: 202,
    method: "tools/call",
    params: { name: "get_hist_kline", arguments: { symbol: "600519" } },
  })!;
  assert.equal(reserveExternalMcpToolCall({ state, serverId: "market", toolName: first.toolName, arguments: first.arguments, budget }).allowed, true);
  assert.deepEqual(
    reserveExternalMcpToolCall({ state, serverId: "market", toolName: second.toolName, arguments: second.arguments, budget }),
    { allowed: false, reason: "identical_calls", totalCalls: 1, identicalCalls: 2 },
  );
});

test("external MCP budget distinguishes arguments and limits identical invocations", () => {
  const state = { totalCalls: 0, identicalCallCounts: new Map<string, number>() };
  const budget = { maxCalls: 4, maxIdenticalCalls: 2 };
  const first = { state, serverId: "market", toolName: "get_hist_kline", arguments: { symbol: "600519", period: "day" }, budget };
  assert.equal(reserveExternalMcpToolCall(first).allowed, true);
  assert.equal(reserveExternalMcpToolCall({ ...first, arguments: { symbol: "000001", period: "day" } }).allowed, true);
  assert.equal(reserveExternalMcpToolCall({ ...first, arguments: { period: "day", symbol: "600519" } }).allowed, true);
  const repeated = reserveExternalMcpToolCall(first);
  assert.deepEqual(repeated, { allowed: false, reason: "identical_calls", totalCalls: 3, identicalCalls: 3 });
  assert.equal(state.totalCalls, 3, "rejected calls must not consume total budget");
  assert.equal(reserveExternalMcpToolCall({ ...first, toolName: "news" }).allowed, true);
  const exhausted = reserveExternalMcpToolCall({ ...first, serverId: "qsse", toolName: "industry" });
  assert.deepEqual(exhausted, { allowed: false, reason: "total_calls", totalCalls: 4, identicalCalls: 1 });
  assert.equal([...state.identicalCallCounts.keys()].some((key) => key.includes("600519")), false, "state must not retain raw arguments");
});

test("external MCP budget defaults safely and permits explicit controlled disable", () => {
  assert.deepEqual(resolveExternalMcpToolCallBudget({}), { maxCalls: 12, maxIdenticalCalls: 4 });
  assert.deepEqual(resolveExternalMcpToolCallBudget({ EXTERNAL_MCP_MAX_CALLS_PER_TURN: "0", EXTERNAL_MCP_MAX_CONSECUTIVE_CALLS: "0" }), {
    maxCalls: 0,
    maxIdenticalCalls: 0,
  });
  assert.deepEqual(resolveExternalMcpToolCallBudget({ EXTERNAL_MCP_MAX_IDENTICAL_CALLS: "2", EXTERNAL_MCP_MAX_CONSECUTIVE_CALLS: "9" }), {
    maxCalls: 12,
    maxIdenticalCalls: 2,
  });
});

// ─── T-243 聚合 read API ──────────────────────────────────────────

test("readExternalMcpToolCallStats aggregates server+tool calls with success rate and p95", async () => {
  initDb();
  // 用一个隔离的 server/tool 注入样本数据,避免与其他测试数据耦合。
  const serverId = "stats-test-server";
  const toolName = "stats_test_tool";
  const baseTime = Date.now();
  // 清掉历史残留 (幂等)
  await db.delete(externalMcpToolCalls);
  const rows = [
    { status: "completed", elapsedMs: 100, errorClass: null, offsetSec: -60 },
    { status: "completed", elapsedMs: 200, errorClass: null, offsetSec: -50 },
    { status: "completed", elapsedMs: 300, errorClass: null, offsetSec: -40 },
    { status: "completed", elapsedMs: 400, errorClass: null, offsetSec: -30 },
    { status: "failed", elapsedMs: 500, errorClass: "HTTP_500", offsetSec: -20 },
  ];
  for (const row of rows) {
    await db.insert(externalMcpToolCalls).values({
      userId: "stats-user",
      projectId: "invest-agent",
      instanceId: "stats-instance",
      serverId,
      toolName,
      status: row.status,
      elapsedMs: row.elapsedMs,
      errorClass: row.errorClass,
      createdAt: new Date(baseTime + row.offsetSec * 1000).toISOString(),
    });
  }

  const summary = readExternalMcpToolCallStats({ days: 7 });
  const hit = summary.stats.find((s) => s.serverId === serverId && s.toolName === toolName);
  assert.ok(hit, "expected stat row for injected sample");
  assert.equal(hit.totalCalls, 5);
  assert.equal(hit.completed, 4);
  assert.equal(hit.failed, 1);
  assert.equal(hit.failureRate, 0.2);
  assert.equal(hit.lastErrorClass, "HTTP_500");
  // p95 over [100,200,300,400,500] → 第 95 百分位 ≈ 500
  assert.ok(hit.latencyP95Ms !== null && hit.latencyP95Ms >= 400, `p95 too low: ${hit.latencyP95Ms}`);
  // registrations 暴露已声明的注册项 (含激活状态)
  const ids = summary.registrations.map((r) => r.id);
  assert.ok(ids.includes("market-data-tool"));
  assert.ok(ids.includes("qsse-qlib"));

  await db.delete(externalMcpToolCalls);
});

test("readExternalMcpToolCallStats respects the days window", async () => {
  initDb();
  const serverId = "window-test-server";
  const toolName = "window_test_tool";
  await db.delete(externalMcpToolCalls);
  const now = Date.now();
  // 一条在窗口内 (10 分钟前),一条在窗口外 (30 天前)
  await db.insert(externalMcpToolCalls).values({
    userId: "window-user", projectId: "invest-agent", instanceId: "window-instance",
    serverId, toolName, status: "completed", elapsedMs: 100,
    createdAt: new Date(now - 10 * 60 * 1000).toISOString(),
  });
  await db.insert(externalMcpToolCalls).values({
    userId: "window-user", projectId: "invest-agent", instanceId: "window-instance",
    serverId, toolName, status: "failed", elapsedMs: 100, errorClass: "OLD",
    createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
  });

  const summary7d = readExternalMcpToolCallStats({ days: 7 });
  const hit7d = summary7d.stats.find((s) => s.serverId === serverId);
  assert.ok(hit7d);
  assert.equal(hit7d.totalCalls, 1, "only the in-window row should be counted");

  await db.delete(externalMcpToolCalls);
});
