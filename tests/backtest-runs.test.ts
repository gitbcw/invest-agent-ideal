/**
 * T-826 运行服务：出站请求形状、幂等与冲突、终态只写一次、重启恢复。
 *
 * runner 用内存客户端对象驱动（真实 MCP 线协议在 backtest-tools 里测）。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { PROJECT_ID, cleanupTempRoot, createContext, createStrategy, prepareTempRoot } from "./helpers/backtest-fixture.js";
import type { BacktestQsseClient } from "../src/services/backtest-qsse-client.js";
import { BacktestError } from "../src/services/backtest-errors.js";

const root = prepareTempRoot("invest-agent-backtest-runs-");
process.once("exit", () => cleanupTempRoot(root));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const runs = await import("../src/services/backtest-runs.js");
  const runner = await import("../src/services/backtest-runner.js");
  const protocols = await import("../src/services/backtest-protocols.js");
  const scope = { userId: "br-user-a", projectId: PROJECT_ID, instanceId: "br-instance-a", conversationId: "br-conv-a" };
  const context = await createContext(scope);
  const strategy = await createStrategy(tools, context, "运行测试策略", "按收盘价选前两只");
  const freeze = (protocol: unknown, confirmationId: string) =>
    (protocols.freezeBacktestProtocol({ context, strategyId: strategy.strategyId, protocol, confirmationId }) as { protocol: { protocolId: string } }).protocol;
  const simple = freeze({ definition: { market: "all" }, selection: { mode: "top_n", top_n: 2, expression: "$close" } }, "conf-simple");
  const withSlot = freeze({
    definition: { market: "all" }, selection: { mode: "top_n", top_n: 2, expression: "$close" },
    signals: [{ rule_key: "news", expression: "$close" }],
  }, "conf-slot");
  return { db, runs, runner, protocols, scope, context, strategy, simple, withSlot };
})();

const QSSE_RUN = `sbr_${"b".repeat(24)}`;
const JUDGMENT = {
  rule_key: "news", decision_date: "2024-03-25", as_of: "2024-03-25T16:30:00+08:00", valid_from: "2024-03-25",
  instruments: ["SH600001"], action: "exclude", rationale: "出现负面公告",
  evidence_refs: [{ ref: "ann:1", available_at: "2024-03-25T15:00:00+08:00" }],
  metadata: { keep: "local only" },
};

/** 内存里的 QSSE 客户端：status 依次吐出队列里的状态，队空后一直是 succeeded。 */
function fakeClient(options: { statuses?: string[]; reject?: string; statusThrows?: boolean; financialHash?: string } = {}) {
  const calls: Array<{ tool: string; input: unknown }> = [];
  const queue = [...(options.statuses ?? [])];
  const financialHash = options.financialHash ?? `fh_${"c".repeat(20)}`;
  const client: BacktestQsseClient = {
    async preflight(request) {
      calls.push({ tool: "preflight", input: request });
      return {};
    },
    async run(input) {
      calls.push({ tool: "run", input });
      if (options.reject) throw new BacktestError("BACKTEST_QSSE_REJECTED", options.reject);
      return { ok: true, run: { run_id: QSSE_RUN, status: "running", snapshot_id: "sbs_1" }, duplicate: false };
    },
    async status(runId) {
      calls.push({ tool: "status", input: runId });
      if (options.statusThrows) throw new BacktestError("BACKTEST_QSSE_UNAVAILABLE", "连接失败");
      return { run_id: runId, status: queue.length ? queue.shift() : "succeeded", snapshot_id: "sbs_1", financial_hash: financialHash, error: null, finished_at: "2024-06-17T08:00:00.000Z" };
    },
    async result(_runId, section = "summary") {
      calls.push({ tool: "result", input: section });
      return { section, data: section === "summary" ? { status: "succeeded", total_return: 0.25, financial_hash: financialHash } : { status: "succeeded" } };
    },
    async close() {
      calls.push({ tool: "close", input: null });
    },
  };
  return { client, calls };
}

const codeOf = (error: unknown) => (error as { code?: string }).code;

test("run request: default window, explicit range, and benchmark null vs omitted", async () => {
  const { runs } = await fixture;
  assert.deepEqual(runs.normalizeRunRequest({ protocolId: "p" }), { trading_days: 60, data_policy: { mode: "strict", allow: [] }, account: {} });
  const ranged = runs.normalizeRunRequest({ protocolId: "p", startDate: "2024-03-01", endDate: "2024-03-31", benchmark: null, account: { initial_cash: 500000 } });
  assert.deepEqual(ranged, {
    start_date: "2024-03-01", end_date: "2024-03-31", benchmark: null, data_policy: { mode: "strict", allow: [] }, account: { initial_cash: 500000 },
  }, "explicit dates replace the default window; null benchmark is kept (it means no benchmark)");
  assert.equal("trading_days" in ranged, false);
  assert.deepEqual(runs.normalizeRunRequest({ protocolId: "p", dataPolicy: { mode: "allow_degraded", allow: ["approximate_limit"] } }).data_policy,
    { mode: "allow_degraded", allow: ["approximate_limit"] });

  const invalid: Array<[Parameters<typeof runs.normalizeRunRequest>[0], RegExp]> = [
    [{ protocolId: "p", startDate: "2024-03-01" }, /startDate and endDate must be supplied together/],
    [{ protocolId: "p", startDate: "2024-03-31", endDate: "2024-03-01" }, /must not be later/],
    [{ protocolId: "p", startDate: "2024-03-01", endDate: "2024-03-31", tradingDays: 5 }, /cannot be combined/],
    [{ protocolId: "p", tradingDays: 0 }, /between 1 and 1000/],
    [{ protocolId: "p", benchmark: "沪深300" }, /instrument code/],
    [{ protocolId: "p", dataPolicy: { mode: "strict", allow: ["approximate_limit"] } }, /allow 需要 mode=allow_degraded/],
    [{ protocolId: "p", dataPolicy: { mode: "allow_degraded", allow: ["made_up"] } }, /dataPolicy.allow 只能包含/],
    [{ protocolId: "p", account: { initial_cash: -1 } }, /initial_cash/],
  ];
  for (const [input, pattern] of invalid) {
    assert.throws(() => runs.normalizeRunRequest(input), pattern, JSON.stringify(input));
  }
});

test("judgments are validated against the contract and stamped with server provenance", async () => {
  const f = await fixture;
  const protocol = { signals: [{ rule_key: "news" }] };
  const [judgment] = f.runs.normalizeJudgments([JUDGMENT], f.context, protocol);
  assert.ok(judgment, "one judgment in, one normalized judgment out");
  const stampedModel = judgment.qsse.provenance.model;
  assert.ok(typeof stampedModel === "object" && stampedModel !== null && "id" in stampedModel, "provenance.model must be stamped as an object");
  assert.equal(stampedModel.id, "test-model-a");
  assert.equal(judgment.qsse.provenance.recorded_by, "invest-agent-service");
  assert.equal(judgment.qsse.valid_to, null, "no end date = stays effective until overridden");
  assert.deepEqual(judgment.qsse.unknowns, []);
  assert.deepEqual(judgment.metadata, { keep: "local only" }, "Invest-private metadata is kept locally");
  assert.ok(!("metadata" in judgment.qsse) && !("_invest_metadata" in judgment.qsse), "never on the outbound contract object");

  const bare = await createContext({ userId: "br-user-bare", projectId: PROJECT_ID, instanceId: "br-instance-bare", conversationId: "br-conv-bare" }, { withProvenance: false });
  assert.throws(() => f.runs.normalizeJudgments([JUDGMENT], bare, protocol), (error: unknown) => codeOf(error) === "BACKTEST_PROVENANCE_UNAVAILABLE");

  const invalid: Array<[Record<string, unknown>, string]> = [
    [{ ...JUDGMENT, provenance: { model: { id: "x" } } }, "BACKTEST_JUDGMENT_PROVENANCE_FORBIDDEN"],
    [{ ...JUDGMENT, unknown_field: 1 }, "BACKTEST_JUDGMENT_INVALID"],
    [{ ...JUDGMENT, rule_key: "ghost" }, "BACKTEST_JUDGMENT_INVALID"],
    [{ ...JUDGMENT, as_of: "2024-03-25" }, "BACKTEST_JUDGMENT_INVALID"],
    [{ ...JUDGMENT, as_of: "2024-03-26T16:30:00+08:00" }, "BACKTEST_JUDGMENT_INVALID"],   // as_of 晚于决策日
    [{ ...JUDGMENT, decision_date: "2024-03-26" }, "BACKTEST_JUDGMENT_INVALID"],        // 决策晚于生效
    [{ ...JUDGMENT, evidence_refs: [{ ref: "x", available_at: "2024-03-25T17:00:00+08:00" }] }, "BACKTEST_EVIDENCE_AFTER_AS_OF"],
    [{ ...JUDGMENT, evidence_refs: [] }, "BACKTEST_EVIDENCE_REQUIRED"],
    [{ ...JUDGMENT, evidence_refs: [{ title: "没有定位键" }] }, "BACKTEST_EVIDENCE_INVALID"],
    [{ ...JUDGMENT, unknowns: [{ key: "u", description: "没显式标非阻断" }] }, "BACKTEST_BLOCKING_UNKNOWN"],
    [{ ...JUDGMENT, action: "target_weight" }, "BACKTEST_JUDGMENT_INVALID"],            // 缺 value
    [{ ...JUDGMENT, action: "include", value: 0.5 }, "BACKTEST_JUDGMENT_INVALID"],      // 非 target_weight 带 value
    [{ ...JUDGMENT, instruments: [] }, "BACKTEST_JUDGMENT_INVALID"],
  ];
  for (const [input, code] of invalid) {
    assert.throws(() => f.runs.normalizeJudgments([input], f.context, protocol), (error: unknown) => codeOf(error) === code, JSON.stringify(input));
  }
  const [nonBlocking] = f.runs.normalizeJudgments([{ ...JUDGMENT, unknowns: [{ key: "u", description: "次要", blocking: false }] }], f.context, protocol);
  assert.ok(nonBlocking);
  assert.deepEqual(nonBlocking.qsse.unknowns, [{ key: "u", description: "次要", blocking: false }]);
});

test("outbound requests carry only contract fields; replay sends exactly two identifiers", async () => {
  const f = await fixture;
  const protocolRow = f.protocols.getBacktestProtocol(f.context, f.withSlot.protocolId);
  const request = f.runs.normalizeRunRequest({ protocolId: f.withSlot.protocolId, tradingDays: 30, benchmark: "SH000300" });
  const judgments = f.runs.normalizeJudgments([JUDGMENT], f.context, f.protocols.canonicalProtocolOf(protocolRow));
  const base = f.runs.qsseBaseRequest(protocolRow, request, judgments) as unknown as Record<string, any>;
  assert.deepEqual(Object.keys(base).sort(), ["account", "benchmark", "data_policy", "definition", "judgments", "protocol", "trading_days"],
    "no explicit dates → no start/end keys, only the default trading_days");
  assert.equal(base.trading_days, 30);
  assert.equal(base.benchmark, "SH000300");
  assert.deepEqual(Object.keys(base.definition).sort(), ["market", "strategy_id", "version_id"]);
  assert.ok(!("definition" in base.protocol), "protocol and definition travel as separate contract objects");
  assert.ok(!JSON.stringify(base).includes("local only"));

  const started = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.withSlot.protocolId, tradingDays: 30, judgments: [JUDGMENT] }, launch: false });
  const outbound = f.runs.qsseRunRequest(f.context, f.runs.getBacktestRun(f.context, started.run.runId)) as unknown as Record<string, any>;
  assert.equal(outbound.client_request_id, started.run.runId);
  assert.deepEqual(outbound.judgments[0].provenance.model, { id: "test-model-a", source: "user-selection" });

  // 造一个已完成、带 QSSE 运行号的源运行，再发起重放
  const source = f.runs.getBacktestRun(f.context, started.run.runId);
  f.runs.updateRunFromRunner(f.context, source.runId, ["queued"], {
    status: "succeeded", qsseRunId: QSSE_RUN, snapshotId: "sbs_1", resultHash: "fh_source", result: { summary: {}, data_quality: {}, preflight: null },
  });
  const replay = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.withSlot.protocolId, replayOfRunId: source.runId }, launch: false });
  assert.equal(replay.run.replayOfRunId, source.runId);
  assert.deepEqual(f.runs.qsseRunRequest(f.context, f.runs.getBacktestRun(f.context, replay.run.runId)), { client_request_id: replay.run.runId, replay_of_run_id: QSSE_RUN });
  assert.deepEqual(replay.run.request, f.runs.publicBacktestRun(source).request, "replay reuses the source run's request");
  assert.throws(
    () => f.runs.qsseRunRequest({ ...f.context, userId: "someone-else" }, f.runs.getBacktestRun(f.context, replay.run.runId)),
    (error: unknown) => codeOf(error) === "BACKTEST_RUN_NOT_FOUND",
  );
});

test("the runner drives a run to its terminal state and caches the result summary", async () => {
  const f = await fixture;
  const fake = fakeClient({ statuses: ["running", "running"] });
  // 显式区间 + 独立幂等键：同一轮里内容相同的提交会幂等返回已有运行，各用例必须用不同内容
  const started = await f.runs.startBacktestRun({
    context: f.context, run: { protocolId: f.simple.protocolId, startDate: "2024-02-01", endDate: "2024-02-29" }, launch: false,
  });
  await f.runner.runBacktest({ context: f.context, runId: started.run.runId, clientFactory: () => fake.client, pollIntervalMs: 1 });
  const row = f.runs.getBacktestRun(f.context, started.run.runId);
  assert.equal(row.status, "succeeded");
  assert.equal(row.qsseRunId, QSSE_RUN);
  assert.equal(row.snapshotId, "sbs_1");
  assert.equal(row.resultHash, `fh_${"c".repeat(20)}`, "financial hash comes from the engine");
  const view = f.runs.publicBacktestRun(row);
  assert.equal(view.summary?.total_return, 0.25);
  assert.match(view.statusNote, /数据合同完整通过/);
  assert.equal(fake.calls.filter((call) => call.tool === "status").length, 3, "polled until terminal");
  assert.equal(fake.calls.at(-1)?.tool, "close", "the engine connection is always released");
  assert.ok(row.finishedAt && row.startedAt);
});

test("a rejected submission fails the run with the engine's reason; nothing is fabricated", async () => {
  const f = await fixture;
  const fake = fakeClient({ reject: "QSSE 拒绝了请求（INVALID_PARAMETER）：benchmark 必须是代码" });
  const started = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.simple.protocolId, idempotencyKey: "rejected-run" }, launch: false });
  await f.runner.runBacktest({ context: f.context, runId: started.run.runId, clientFactory: () => fake.client, pollIntervalMs: 1 });
  const view = f.runs.publicBacktestRun(f.runs.getBacktestRun(f.context, started.run.runId));
  assert.equal(view.status, "failed");
  const failure = view.error;
  assert.ok(failure, "a failed run carries the engine's reason");
  assert.equal(failure.code, "BACKTEST_QSSE_REJECTED");
  assert.ok(typeof failure.message === "string", "the engine's message is kept as text");
  assert.match(failure.message, /INVALID_PARAMETER/);
  assert.equal(view.summary, null, "failed is a program error, not a quant result");
  assert.equal(view.financialHash, null);
});

test("the same idempotency key returns the same run; different content conflicts", async () => {
  const f = await fixture;
  const input = { protocolId: f.simple.protocolId, tradingDays: 20, idempotencyKey: "same-key" };
  const first = await f.runs.startBacktestRun({ context: f.context, run: input, launch: false });
  const again = await f.runs.startBacktestRun({ context: f.context, run: input, launch: false });
  assert.equal(again.status, "existing");
  assert.equal(again.run.runId, first.run.runId);
  await assert.rejects(
    () => f.runs.startBacktestRun({ context: f.context, run: { ...input, tradingDays: 21 }, launch: false }),
    (error: unknown) => codeOf(error) === "BACKTEST_IDEMPOTENCY_CONFLICT",
  );
  const rows = f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=? AND idempotency_key='same-key'").get(f.scope.userId) as { n: number };
  assert.equal(rows.n, 1);
});

test("terminal results are write-once and changing dates never creates a protocol", async () => {
  const f = await fixture;
  const protocolCount = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_protocols WHERE user_id=?").get(f.scope.userId) as { n: number }).n;
  const fake = fakeClient();
  const march = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.simple.protocolId, startDate: "2024-03-01", endDate: "2024-03-31" }, launch: false });
  const june = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.simple.protocolId, startDate: "2024-06-03", endDate: "2024-06-28", benchmark: null }, launch: false });
  assert.equal(march.run.protocolId, june.run.protocolId);
  assert.equal(protocolCount(), 2, "simple + with-slot only: dates and benchmark never create a protocol");

  await f.runner.runBacktest({ context: f.context, runId: march.run.runId, clientFactory: () => fake.client, pollIntervalMs: 1 });
  assert.throws(
    () => f.runs.updateRunFromRunner(f.context, march.run.runId, ["succeeded"], { resultHash: "another-hash", result: { summary: { total_return: 9 }, data_quality: {}, preflight: null } }),
    (error: unknown) => codeOf(error) === "BACKTEST_RESULT_IMMUTABLE",
  );
  f.runs.failRun(f.context, march.run.runId, "LATE", "迟到的失败");
  assert.equal(f.runs.getBacktestRun(f.context, march.run.runId).status, "succeeded", "a terminal run cannot be failed afterwards");
  assert.throws(
    () => f.runs.updateRunFromRunner(f.context, march.run.runId, ["queued"], { status: "running" }),
    (error: unknown) => codeOf(error) === "BACKTEST_RUN_STATE_CONFLICT",
    "a terminal run cannot be moved back to a live state",
  );
});

test("startup recovery finalizes runs the engine already finished and interrupts the rest — never reruns", async () => {
  const f = await fixture;
  let sequence = 0;
  const stale = async (qsseRunId: string | null) => {
    sequence += 1;
    const started = await f.runs.startBacktestRun({ context: f.context, run: { protocolId: f.simple.protocolId, idempotencyKey: `stale-${sequence}` }, launch: false });
    if (qsseRunId) f.runs.updateRunFromRunner(f.context, started.run.runId, ["queued"], { status: "running", qsseRunId });
    return started.run.runId;
  };
  const finishedByEngine = await stale(`sbr_${"1".repeat(24)}`);
  const stillRunning = await stale(`sbr_${"2".repeat(24)}`);
  const neverSubmitted = await stale(null);
  const unreachable = await stale(`sbr_${"3".repeat(24)}`);
  // 其它用例留下的 queued 运行也在未完成清单里：恢复会把它们一并标中断（它们从未提交，不会去查引擎）
  const unfinishedBefore = f.runs.listUnfinishedBacktestRuns();
  const submittedBefore = unfinishedBefore.filter((row) => row.qsseRunId).map((row) => row.qsseRunId as string);
  assert.deepEqual(submittedBefore.sort(), [`sbr_${"1".repeat(24)}`, `sbr_${"2".repeat(24)}`, `sbr_${"3".repeat(24)}`].sort());

  const seen: string[] = [];
  const counts = await f.runner.recoverUnfinishedBacktestRuns({
    clientFactory: (_context: unknown, _runId: string) => ({
      async run() { throw new Error("recovery must never resubmit"); },
      async status(runId: string) {
        seen.push(runId);
        if (runId.startsWith("sbr_1111")) return { run_id: runId, status: "succeeded", snapshot_id: "sbs_x", financial_hash: "fh_recovered" };
        if (runId.startsWith("sbr_2222")) return { run_id: runId, status: "running" };
        throw new Error("engine unreachable");
      },
      async result(_id: string, section = "summary") { return { section, data: { status: "succeeded", total_return: 0.1 } }; },
      async preflight() { return {}; },
      async close() {},
    } as unknown as BacktestQsseClient),
  });
  assert.deepEqual(counts, { finalized: 1, interrupted: unfinishedBefore.length - 1 });
  assert.equal(seen.length, 3, "only runs that were actually submitted are looked up");
  const statusOf = (runId: string) => f.runs.getBacktestRun(f.context, runId).status;
  assert.equal(statusOf(finishedByEngine), "succeeded");
  assert.equal(f.runs.getBacktestRun(f.context, finishedByEngine).resultHash, "fh_recovered");
  assert.equal(statusOf(stillRunning), "interrupted");
  assert.equal(statusOf(neverSubmitted), "interrupted");
  assert.equal(statusOf(unreachable), "interrupted");
  for (const runId of [stillRunning, neverSubmitted, unreachable]) {
    assert.equal(f.runs.getBacktestRun(f.context, runId).errorCode, "BACKTEST_INTERRUPTED");
  }
  assert.deepEqual(f.runs.listUnfinishedBacktestRuns(), []);
});
