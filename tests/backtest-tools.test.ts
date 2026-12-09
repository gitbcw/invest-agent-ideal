/**
 * T-826 工具层：backtest.* / operation.* 经 callServiceTool 的完整行为。
 *
 * QSSE 侧是进程内的真实 MCP 服务 + 内存假引擎（见 helpers/backtest-fixture.ts）：
 * Invest 的回测客户端经真实 MCP 线协议访问它，出站请求形状被逐项断言。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import {
  PROJECT_ID,
  FakeQsseEngine,
  addUserConfirmation,
  cleanupTempRoot,
  createContext,
  createStrategy,
  prepareTempRoot,
  startFakeQsse,
  waitForTerminal,
} from "./helpers/backtest-fixture.js";
import type { ServiceToolContext } from "../src/mcp/service-tools-core.js";
import type { publicProtocol } from "../src/services/backtest-protocols.js";

/** 冻结/复用后返回给模型的协议公开视图（服务端 publicProtocol 的返回形状）。 */
type PublicProtocol = ReturnType<typeof publicProtocol>;

const root = prepareTempRoot("invest-agent-backtest-tools-");
process.once("exit", () => cleanupTempRoot(root));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const engine = new FakeQsseEngine();
  const server = await startFakeQsse(engine);
  const scopeA = { userId: "bt-user-a", projectId: PROJECT_ID, instanceId: "bt-instance-a", conversationId: "bt-conv-a" };
  const scopeB = { userId: "bt-user-b", projectId: PROJECT_ID, instanceId: "bt-instance-b", conversationId: "bt-conv-b" };
  const contextA = await createContext(scopeA);
  const contextB = await createContext(scopeB);
  const strategy = await createStrategy(tools, contextA, "动量策略", "每日按收盘价选最高的两只等权持有，不满足时空仓");
  return { db, tools, engine, server, scopeA, scopeB, contextA, contextB, strategy };
})();

type Fixture = Awaited<typeof fixture>;
// 进程内的假 QSSE 服务显式关闭：不依赖 --test-force-exit，单跑本文件也能自然退出
after(async () => {
  const f = await fixture.catch(() => null);
  await f?.server.close();
});
const PROTOCOL = {
  definition: { market: "all" },
  selection: { mode: "top_n", top_n: 2, order: "desc", expression: "$close" },
};

/** 冻结一份协议：准备（服务端登记确认草案）→ 用户确认 → 冻结。 */
async function freezeProtocol(
  f: Fixture,
  context: ServiceToolContext,
  strategy: { strategyId: string },
  protocol: unknown = PROTOCOL,
  key = "k1",
  scope: { userId: string; projectId: string; instanceId: string; conversationId: string } = f.scopeA,
): Promise<PublicProtocol> {
  const prepared = await f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol }, context) as Record<string, any>;
  // 同版本同内容的协议第二次直接复用——这正是设计要的“零二次确认”
  if (prepared.status === "reused") return prepared.protocol;
  assert.equal(prepared.status, "requires_confirmation", JSON.stringify(prepared));
  assert.ok(prepared.confirmationId, "prepare registers the confirmation draft itself");
  addUserConfirmation(f.db, scope, `msg-freeze-${key}`, "确认");
  const frozen = await f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, context) as Record<string, any>;
  assert.equal(frozen.status, "frozen", JSON.stringify(frozen));
  assert.equal("canonicalJson" in frozen.protocol, false, "frozen answer exposes the public view, not the DB row");
  return frozen.protocol;
}

function draftRow(f: Fixture, confirmationId: string): { operation: string; request_body: string } {
  return f.db.sqlite.prepare("SELECT operation, request_body FROM pending_sandbox_confirmations WHERE id=?").get(confirmationId) as { operation: string; request_body: string };
}

test("backtest write tools never enter a scheduled grant; reads do", async () => {
  const { resolveScheduledServiceGrant, classifyServiceTool } = await import("../src/mcp/service-tool-classification.js");
  assert.equal(classifyServiceTool("backtest.prepare"), "other-write");
  assert.equal(classifyServiceTool("backtest.run.get"), "read");
  assert.equal(classifyServiceTool("backtest.run.start"), "other-write");
  assert.equal(classifyServiceTool("backtest.protocol.freeze"), "other-write");
  assert.equal(classifyServiceTool("backtest.result.publish"), "other-write");
  assert.equal(classifyServiceTool("operation.record"), "other-write");
  for (const taskType of ["scheduled-market-watch", "scheduled-daily-review", "scheduled-weekly-review", "scheduled-monthly-review", "scheduled-automation"]) {
    const grant = resolveScheduledServiceGrant(taskType);
    assert.ok(grant.includes("backtest.run.get"), `${taskType} grant keeps the read tool`);
    for (const tool of ["backtest.prepare", "backtest.run.start", "backtest.protocol.freeze", "backtest.result.publish", "operation.record"]) {
      assert.ok(!grant.includes(tool), `${taskType} grant exposes ${tool}`);
    }
  }
});

test("QSSE backtest tools are service-only: declared on the registration and hidden from the model toolset", async () => {
  const { buildQsseQlibRegistration } = await import("../src/mcp/external-mcp-registrations.js");
  const { hideServiceOnlyTools, listActivatedExternalMcps } = await import("../src/mastra/external-mcp.js");
  const { QSSE_SERVICE_ONLY_TOOLS } = await import("../src/services/backtest-contract.js");
  assert.deepEqual([...buildQsseQlibRegistration().serviceOnlyTools ?? []].sort(), [...QSSE_SERVICE_ONLY_TOOLS].sort());
  const servers = listActivatedExternalMcps();
  assert.deepEqual(servers.find((server) => server.id === "qsse-qlib")?.serviceOnlyTools, QSSE_SERVICE_ONLY_TOOLS);

  const quantScreen = { execute: async () => ({}) };
  const container = { extra: 1, tools: { quant_screen_stocks: quantScreen, quant_strategy_backtest_run: quantScreen } };
  const hidden = hideServiceOnlyTools({ "qsse-qlib": container, "market-data-tool": { tools: { get_realtime_quote: quantScreen } } }, servers);
  assert.deepEqual(Object.keys((hidden["qsse-qlib"] as { tools: object }).tools), ["quant_screen_stocks"]);
  assert.equal((hidden["qsse-qlib"] as { extra: number }).extra, 1, "container shape is preserved");
  assert.deepEqual(Object.keys((hidden["market-data-tool"] as { tools: object }).tools), ["get_realtime_quote"], "other servers untouched");
  const flat = hideServiceOnlyTools({ "qsse-qlib": { quant_backtest: quantScreen, quant_strategy_backtest_status: quantScreen } }, servers);
  assert.deepEqual(Object.keys(flat["qsse-qlib"] as object), ["quant_backtest"]);
});

test("a protocol needs one explicit confirmation; the same strategy version reuses it, a new version does not", async () => {
  const f = await fixture;
  const protocolRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_protocols WHERE user_id=?").get(f.scopeA.userId) as { n: number }).n;

  const missing = await f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId }, f.contextA) as Record<string, any>;
  assert.equal(missing.status, "protocol_draft_required");
  assert.ok(missing.protocolShape.unsupportedRules, "draft-required answer tells the model where unsupported rules go");

  const prepared = await f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId, protocol: PROTOCOL }, f.contextA) as Record<string, any>;
  assert.equal(prepared.status, "requires_confirmation");
  assert.ok(prepared.protocolSummary.some((line: string) => line.includes("前 2 只")), prepared.protocolSummary.join("\n"));
  assert.ok(prepared.protocolSummary.some((line: string) => line.includes("T+1 收盘成交")), prepared.protocolSummary.join("\n"));
  assert.equal(protocolRows(), 0, "nothing is frozen before the user confirms");

  // 草案由服务端登记：模型只拿到 confirmationId，不被要求转述 operation 与 payload
  // （2026-11-30 镜像定性：转述的模型把草案登记成了 method_changes.propose）
  assert.ok(prepared.confirmationId, "prepare registers the confirmation draft itself");
  assert.ok(!("confirmation" in prepared), "the model is never asked to relay the draft");
  const draft = draftRow(f, prepared.confirmationId);
  assert.equal(draft.operation, "backtest.protocol.freeze");
  // 草案钉住用户确认的那个具体策略版本，确认后策略换了版本也不会张冠李戴
  assert.deepEqual(JSON.parse(draft.request_body), {
    strategyId: f.strategy.strategyId, versionId: prepared.strategy.versionId, protocol: prepared.protocolDraft,
  }, "the registered draft is exactly the displayed one");

  await assert.rejects(
    () => f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, f.contextA),
    /confirmation is unavailable|predates|not an explicit confirmation|confirmation invalid/,
    "freezing before the user's confirmation message is refused",
  );
  assert.equal(protocolRows(), 0);
  addUserConfirmation(f.db, f.scopeA, "msg-freeze-1", "确认");
  const frozen = await f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, f.contextA) as Record<string, any>;
  assert.equal(frozen.status, "frozen");
  assert.equal(frozen.protocol.provenance.model.id, "test-model-a", "provenance is stamped from the real tool model");
  assert.ok(frozen.protocol.provenance.run_basis.basis_id, "provenance carries the run-basis");
  assert.equal(frozen.protocol.protocol.definition.strategy_id, f.strategy.strategyId, "definition identity is filled by the service");
  assert.equal(frozen.protocol.protocol.definition.version_id, f.strategy.versionId);

  const reused = await f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId }, f.contextA) as Record<string, any>;
  assert.equal(reused.status, "reused");
  assert.equal(reused.confirmationRequired, false);
  assert.equal(reused.protocol.protocolId, frozen.protocol.protocolId);
  assert.ok(!("canonicalJson" in reused.protocol) && !("provenanceJson" in reused.protocol), "the reused answer is the public view");

  // 策略换版本：旧协议不复用
  await f.tools.callServiceTool("strategy.edit", { strategyId: f.strategy.strategyId, text: "改为选收盘价最低的两只等权持有" }, f.contextA);
  const nextVersion = await f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId }, f.contextA) as Record<string, any>;
  assert.equal(nextVersion.status, "protocol_draft_required");
  assert.equal(protocolRows(), 1);
});

test("re-preparing after the user's confirmation reuses the registered draft and points straight to freezing", async () => {
  // 2026-11-30 镜像确认死循环：用户每次回复“确认”，模型都重新 prepare 登记新草案，
  // 再以“草案登记晚于您的确认”要第二次确认——协议永远冻结不了。
  const f = await fixture;
  const scope = { userId: "bt-user-d", projectId: PROJECT_ID, instanceId: "bt-instance-d", conversationId: "bt-conv-d" };
  const context = await createContext(scope);
  const draftRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM pending_sandbox_confirmations WHERE user_id=?").get(scope.userId) as { n: number }).n;
  const strategy = await createStrategy(f.tools, context, "重复准备策略", "按收盘价选最高的两只等权持有");
  const first = await f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: PROTOCOL }, context) as Record<string, any>;
  assert.equal(first.status, "requires_confirmation");
  assert.equal(first.userConfirmed, false);

  // 用户还没确认时重复 prepare：仍是一份待确认草案，不会指路冻结
  const impatient = await f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: PROTOCOL }, context) as Record<string, any>;
  assert.equal(impatient.userConfirmed, false);
  assert.ok(!/立即调用/.test(impatient.message));
  const registered = draftRows();

  // 用户确认后，模型重新起草了一份内容不同的协议（它每轮编译都可能有细微差异）：
  // 以用户确认过的草案为准，不登记新草案、不再要确认
  addUserConfirmation(f.db, scope, "msg-re-1", "确认");
  const again = await f.tools.callServiceTool("backtest.prepare", {
    strategyId: strategy.strategyId, protocol: { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 3 } },
  }, context) as Record<string, any>;
  assert.equal(draftRows(), registered, "no new draft is registered after the user's confirmation");
  // 两份草案可能落在同一毫秒：返回的应是用户确认前已登记的其中一份（最新的一份），而不是新草案
  assert.ok([first.confirmationId, impatient.confirmationId].includes(again.confirmationId), `unexpected draft ${again.confirmationId}`);
  assert.equal(again.userConfirmed, true);
  assert.equal(again.protocolDraft.selection.top_n, 2, "the confirmed semantics are returned, not the re-drafted ones");
  assert.match(again.message, /立即调用 backtest\.protocol\.freeze/);
  const frozen = await f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: again.confirmationId, confirmedByUser: true }, context) as Record<string, any>;
  assert.equal(frozen.status, "frozen", JSON.stringify(frozen));
  assert.equal(frozen.protocol.protocol.selection.top_n, 2);
  assert.deepEqual(frozen.next, { tool: "backtest.run.start", input: { protocolId: frozen.protocol.protocolId } }, "freezing hands back the exact next call");
});

test("a run started with the wrong kind of id is told which id to use instead of a misleading lookup failure", async () => {
  const f = await fixture;
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, PROTOCOL, "k-id-hint");
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, replayOfRunId: protocol.protocolId }, f.contextA),
    /首次回测不要传 replayOfRunId，只传 protocolId/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", { protocolId: "bproto_not-mine" }, f.contextA),
    /BACKTEST_PROTOCOL_NOT_FOUND.*不要传 confirmationId、strategyId 或 runId/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", { strategyId: protocol.protocolId }, f.contextA),
    /BACKTEST_STRATEGY_NOT_FOUND.*不要传协议、确认或运行的 id/,
  );
});

test("a run started with the protocol-freeze confirmation is started, not refused", async () => {
  // 2026-11-30 镜像：协议冻结后模型反复把冻结用的 confirmationId 带进 run.start，一次实测
  // 连拒十次也没自纠。运行本身不需要确认，这组字段只用来定位协议；降级确认照常。
  const f = await fixture;
  const scope = { userId: "bt-user-e", projectId: PROJECT_ID, instanceId: "bt-instance-e", conversationId: "bt-conv-e" };
  const context = await createContext(scope);
  const strategy = await createStrategy(f.tools, context, "启动容错策略", "按收盘价选最高的两只等权持有");
  const noLimit = { definition: { market: "all" }, selection: { mode: "top_n", top_n: 2, expression: "$close" }, execution: { limit_threshold: null, volume_limit: null } };
  const prepared = await f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: noLimit }, context) as Record<string, any>;
  addUserConfirmation(f.db, scope, "msg-start-e", "确认");
  const frozen = await f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, context) as Record<string, any>;
  assert.deepEqual(frozen.next, { tool: "backtest.run.start", input: { protocolId: frozen.protocol.protocolId } });
  assert.match(frozen.note, /只传 protocolId=/);

  // 带着冻结确认启动：照常进入数据准入并启动
  const withTicket = await f.tools.callServiceTool("backtest.run.start", {
    protocolId: frozen.protocol.protocolId, confirmationId: prepared.confirmationId, confirmedByUser: true,
  }, context) as Record<string, any>;
  assert.equal(withTicket.status, "started", JSON.stringify(withTicket));
  assert.equal(withTicket.run.protocolId, frozen.protocol.protocolId);
  assert.equal(countRuns(f, scope), 1);

  // 没带 protocolId：用的就是这张确认冻结出的协议
  const byTicket = await f.tools.callServiceTool("backtest.run.start", {
    confirmationId: prepared.confirmationId, confirmedByUser: true, tradingDays: 20,
  }, context) as Record<string, any>;
  assert.equal(byTicket.status, "started", JSON.stringify(byTicket));
  assert.equal(byTicket.run.protocolId, frozen.protocol.protocolId);
  // 只带 confirmedByUser 而没有任何确认：仍然拒绝并指路
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", { protocolId: frozen.protocol.protocolId, confirmedByUser: true }, context),
    /启动回测只需要 protocolId.*不要带 confirmedByUser/s,
  );
});

function countRuns(f: Fixture, scope: { userId: string }): number {
  return (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(scope.userId) as { n: number }).n;
}

test("draft-time pitfalls are pointed out, not silently accepted", async () => {
  const f = await fixture;
  const scope = { userId: "bt-user-f", projectId: PROJECT_ID, instanceId: "bt-instance-f", conversationId: "bt-conv-f" };
  const context = await createContext(scope);
  const strategy = await createStrategy(f.tools, context, "起草提醒策略", "按收盘价选最高的两只等权持有");

  // 费率写进协议：拒绝并指明它们是运行级参数
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: { ...PROTOCOL, execution: { open_cost: 0.00025 } } }, context),
    /BACKTEST_PROTOCOL_INVALID.*含契约外字段：open_cost。费率与初始资金是运行级参数.*backtest\.run\.start 的 account/s,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: { ...PROTOCOL, account: { initial_cash: 1000000 } } }, context),
    /BACKTEST_PROTOCOL_RUNTIME_FIELD.*account。账户参数/s,
  );

  // 把选股表达式再声明成一个必需判断槽：合法形状不拒绝，但把逐日判断的代价讲清楚
  const warned = await f.tools.callServiceTool("backtest.prepare", {
    strategyId: strategy.strategyId, protocol: { ...PROTOCOL, signals: [{ rule_key: "momentum", expression: PROTOCOL.selection.expression }] },
  }, context) as Record<string, any>;
  assert.equal(warned.status, "requires_confirmation");
  assert.equal(warned.warnings.length, 1);
  assert.match(warned.warnings[0], /判断槽 "momentum".*逐日提供有据可查的判断/s);
  assert.match(warned.message, /先处理 warnings/s);
  assert.match(warned.message, /万 2\.5 = 0\.00025/);
  // 用不同的参考表达式、确实需要人工判断的槽不告警
  const quiet = await f.tools.callServiceTool("backtest.prepare", {
    strategyId: strategy.strategyId, protocol: { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 4 }, signals: [{ rule_key: "news", expression: "$volume" }] },
  }, context) as Record<string, any>;
  assert.deepEqual(quiet.warnings, undefined);
});

test("rules that cannot be expressed are rejected instead of silently dropped", async () => {
  const f = await fixture;
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", {
      strategyId: f.strategy.strategyId,
      protocol: { ...PROTOCOL, unsupportedRules: ["跌破年线时减半仓"] },
    }, f.contextA),
    /BACKTEST_UNSUPPORTED_RULES.*跌破年线时减半仓/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", {
      strategyId: f.strategy.strategyId, protocol: { ...PROTOCOL, definition: { market: "all", version_id: "ver_other" } },
    }, f.contextA),
    /BACKTEST_STRATEGY_VERSION_MISMATCH/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", {
      strategyId: f.strategy.strategyId, protocol: { ...PROTOCOL, selection: { ...PROTOCOL.selection, frequency: "minute" } },
    }, f.contextA),
    /BACKTEST_PROTOCOL_INVALID.*frequency/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.prepare", {
      strategyId: f.strategy.strategyId, protocol: { ...PROTOCOL, start_date: "2024-03-01" },
    }, f.contextA),
    /BACKTEST_PROTOCOL_RUNTIME_FIELD.*start_date/,
    "the window is a run parameter and never part of a protocol",
  );
});

test("an engine-invalid protocol is rejected before a confirmation is shown or registered", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  f.engine.invalidExpressionMarker = "Foo(";
  const scope = { userId: "bt-user-invalid-draft", projectId: PROJECT_ID, instanceId: "bt-instance-invalid-draft", conversationId: "bt-conv-invalid-draft" };
  const context = await createContext(scope);
  const strategy = await createStrategy(f.tools, context, "表达式预检策略", "按收盘价选最高的两只等权持有");
  try {
    await assert.rejects(
      () => f.tools.callServiceTool("backtest.prepare", {
        strategyId: strategy.strategyId,
        protocol: {
          definition: { market: "all" },
          selection: {
            mode: "top_n", top_n: 2, order: "desc", expression: "Div($close, Ref($close, 20))",
            filter: "And(Foo($close,20), Less($volume, Mean($volume,5)))",
          },
        },
      }, context),
      /INVALID_EXPRESSION/,
    );
    const drafts = f.db.sqlite.prepare(`
      SELECT COUNT(*) AS n FROM pending_sandbox_confirmations
      WHERE user_id=? AND operation='backtest.protocol.freeze'
    `).get(scope.userId) as { n: number };
    assert.equal(drafts.n, 0, "an invalid draft must never become a user confirmation");
  } finally {
    f.engine.invalidExpressionMarker = undefined;
  }
});

test("freezing is refused when the real model / run-basis provenance is unavailable", async () => {
  const f = await fixture;
  const scopeC = { userId: "bt-user-c", projectId: PROJECT_ID, instanceId: "bt-instance-c", conversationId: "bt-conv-c" };
  const bare = await createContext(scopeC, { withProvenance: false });
  const strategy = await createStrategy(f.tools, bare, "裸上下文策略", "按成交量选股");
  const prepared = await f.tools.callServiceTool("backtest.prepare", { strategyId: strategy.strategyId, protocol: PROTOCOL }, bare) as Record<string, any>;
  assert.ok(prepared.confirmationId, "the draft is registered even without provenance; freezing is what refuses");
  addUserConfirmation(f.db, scopeC, "msg-bare", "确认");
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, bare),
    /BACKTEST_PROVENANCE_UNAVAILABLE/,
  );
  const rows = f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_protocols WHERE user_id=?").get(scopeC.userId) as { n: number };
  assert.equal(rows.n, 0);
});

test("approximations need the user's agreement; after confirmation the run completes asynchronously and publishes an XLSX", async () => {
  const f = await fixture;
  f.engine.mode = "default";   // 生产现实：涨跌停只能近似，必须显式允许
  const protocol = await freezeProtocol(f, f.contextA, f.strategy);
  const runRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(f.scopeA.userId) as { n: number }).n;

  const asked = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  assert.equal(asked.status, "degradation_confirmation_required");
  assert.deepEqual(asked.degradations.map((item: { code: string }) => item.code), ["approximate_limit"]);
  // 同意草案同样由服务端登记：内容就是这次请求加上“允许这些近似”
  assert.ok(asked.confirmationId, "run.start registers the agreement draft itself");
  assert.ok(!("confirmation" in asked), "the model is never asked to relay the draft");
  const draft = draftRow(f, asked.confirmationId);
  assert.equal(draft.operation, "backtest.run.start");
  const draftPayload = JSON.parse(draft.request_body) as Record<string, unknown>;
  assert.deepEqual(draftPayload.dataPolicy, { mode: "allow_degraded", allow: ["approximate_limit"] });
  assert.equal(draftPayload.protocolId, protocol.protocolId);
  assert.equal(runRows(), 0, "nothing runs before the user agrees");

  addUserConfirmation(f.db, f.scopeA, "msg-run-1", "确认");
  const started = await f.tools.callServiceTool("backtest.run.start", { confirmationId: asked.confirmationId, confirmedByUser: true }, f.contextA) as Record<string, any>;
  assert.equal(started.status, "started", JSON.stringify(started));
  assert.ok(started.run.runId);
  assert.equal(runRows(), 1);

  const run = await waitForTerminal(f.tools, f.contextA, started.run.runId) as Record<string, any>;
  assert.equal(run.status, "degraded");
  assert.equal(run.summary.trade_win_rate, 0.5);
  assert.deepEqual(run.dataQuality.degradations.map((item: { code: string }) => item.code), ["approximate_limit"]);
  assert.ok(run.financialHash, "financial hash from the engine is recorded");
  assert.ok(run.snapshotId && run.qsseRunId);

  // 出站请求：只有契约字段；provenance 是服务端盖的章；运行参数不在协议里
  const outbound = f.engine.calls.filter((call) => call.tool === "run").at(-1)!.input;
  assert.equal(outbound.client_request_id, started.run.runId);
  assert.equal(outbound.trading_days, 60, "default window = last 60 complete trading days");
  assert.equal("benchmark" in outbound, false, "omitted benchmark = engine default");
  assert.deepEqual(outbound.protocol, {
    selection: { ...PROTOCOL.selection, frequency: "day" },
    // 冻结时把执行语义写全：确认摘要里列的整手/涨跌停/成交量上限都在协议里
    execution: { signal_time: "close", deal_time: "next_close", trade_unit: 100, limit_threshold: 0.1, volume_limit: 0.25, force_liquidate: false },
  });
  // definition 绑定的是冻结时的策略版本（用例 3 已把策略编辑到新版本）
  assert.deepEqual(outbound.definition, { strategy_id: f.strategy.strategyId, version_id: protocol.strategyVersionId, market: "all" });
  assert.ok(!JSON.stringify(outbound).includes("start_date"), "no explicit dates were sent");

  const detail = await f.tools.callServiceTool("backtest.run.get", { runId: run.runId, section: "closed_trades", limit: 1 }, f.contextA) as Record<string, any>;
  assert.equal(detail.section.section, "closed_trades");
  assert.equal(detail.section.items[0].net_pnl, -374566.25, "detail numbers come straight from the engine");
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.get", { runId: run.runId, section: "nope" }, f.contextA),
    /BACKTEST_SECTION_INVALID/,
  );

  const published = await f.tools.callServiceTool("backtest.result.publish", { runId: run.runId }, f.contextA) as Record<string, any>;
  assert.equal(published.ok, true, JSON.stringify(published));
  assert.match(published.fileName, /^backtest-\d{4}-\d{2}-\d{2}-[a-z0-9]{8}\.xlsx$/);
  assert.equal(published.delivery.savedToMyFiles, false, "publishing delivers a card; saving to 我的文件 is the user's action");
  assert.ok(existsSync(path.join(await projectRoot(f.scopeA), published.artifact.relativePath)), "workbook is written under deliveries/");

  // 重复发布同一运行：复用已有产物（重新生成的工作簿字节会变，内容相同，所以不靠比对字节）
  const again = await f.tools.callServiceTool("backtest.result.publish", { runId: run.runId }, f.contextA) as Record<string, any>;
  assert.equal(again.duplicated, true);
  assert.equal(again.artifact.artifactId, published.artifact.artifactId, "republishing the same run returns the existing artifact");
  const artifacts = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM conversation_artifacts WHERE user_id=? AND idempotency_key LIKE 'backtest-report:%'").get(f.scopeA.userId) as { n: number }).n;
  assert.equal(artifacts(), 1, "no second artifact for the same run");

  // 已发布的产物被清理后：可以重新发布，运行改绑到新产物
  f.db.sqlite.prepare("UPDATE conversation_artifacts SET deleted_at=? WHERE artifact_id=?").run(new Date().toISOString(), published.artifact.artifactId);
  const republished = await f.tools.callServiceTool("backtest.result.publish", { runId: run.runId }, f.contextA) as Record<string, any>;
  assert.equal(republished.duplicated, false);
  assert.notEqual(republished.artifact.artifactId, published.artifact.artifactId);
  const bound = f.db.sqlite.prepare("SELECT artifact_id AS artifactId FROM backtest_runs WHERE run_id=?").get(run.runId) as { artifactId: string };
  assert.equal(bound.artifactId, republished.artifact.artifactId, "the run now points at the new artifact");
  assert.equal(republished.artifact.deletedAt, undefined, "the rebound artifact is a live one, not the soft-deleted record");
  assert.equal(artifacts(), 2);
  const third = await f.tools.callServiceTool("backtest.result.publish", { runId: run.runId }, f.contextA) as Record<string, any>;
  assert.equal(third.duplicated, true);
  assert.equal(third.artifact.artifactId, republished.artifact.artifactId, "and republishing again reuses the rebound artifact");

  // 回测完成不产生操盘记录
  const operations = await f.tools.callServiceTool("operation.list", {}, f.contextA) as Record<string, any>;
  assert.deepEqual(operations.items, []);
});

test("null in a confirmed draft survives the confirmation flow: a no-limit protocol stays no-limit", async () => {
  const f = await fixture;
  f.engine.mode = "default";   // 只要协议保留涨跌停约束，这个引擎就会要求同意近似
  const noLimit = { ...PROTOCOL, execution: { limit_threshold: null, volume_limit: null }, selection: { ...PROTOCOL.selection, top_n: 7 } };
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, noLimit, "k-null");
  assert.ok(protocol.protocol.execution, "the frozen protocol carries the execution semantics");
  assert.equal(protocol.protocol.execution.limit_threshold, null, "the frozen protocol keeps the explicit null");
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  assert.equal(started.status, "started", `no constraint → nothing to approximate → no confirmation: ${JSON.stringify(started).slice(0, 300)}`);
  await waitForTerminal(f.tools, f.contextA, started.run.runId);
  const outbound = f.engine.calls.filter((call) => call.tool === "preflight").at(-1)!.input.protocol as { execution: Record<string, unknown> };
  assert.equal(outbound.execution.limit_threshold, null);
  assert.equal(outbound.execution.volume_limit, null);
});

test("an admission failure returns the reasons and creates no run", async () => {
  const f = await fixture;
  f.engine.mode = "blocked";
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 3 } }, "k-blocked");
  const before = (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(f.scopeA.userId) as { n: number }).n;
  const result = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  assert.equal(result.status, "blocked");
  assert.equal(result.preflight.issues[0].code, "INSUFFICIENT_HISTORY");
  assert.equal(result.run, undefined);
  assert.equal((f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(f.scopeA.userId) as { n: number }).n, before);
});

test("after the user agrees, a repeated run.start starts from the agreed draft instead of asking again", async () => {
  // 2026-11-30 镜像：用户说“同意”后模型重新提交的运行参数有漂移，内容比对不等 → 另起一份
  // 同意草案 → “同意早于草案”→ 再要一次确认。参数以用户同意过的草案为准，直接启动。
  const f = await fixture;
  f.engine.mode = "default";
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 7 } }, "k-agreed");
  const runRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(f.scopeA.userId) as { n: number }).n;
  const draftRows = () => (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM pending_sandbox_confirmations WHERE user_id=? AND operation='backtest.run.start'").get(f.scopeA.userId) as { n: number }).n;
  const asked = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  assert.equal(asked.status, "degradation_confirmation_required");
  const drafts = draftRows();
  const runsBefore = runRows();

  addUserConfirmation(f.db, f.scopeA, "msg-agree-1", "同意");
  // 重复提交：参数漂移（换了手数口径无关的字段）且 replayOfRunId 被序列化成字符串 "null"
  const again = await f.tools.callServiceTool("backtest.run.start", {
    protocolId: protocol.protocolId, replayOfRunId: "null", account: { initial_cash: 500000 },
  }, f.contextA) as Record<string, any>;
  assert.equal(again.status, "started", JSON.stringify(again));
  assert.equal(again.run.protocolId, protocol.protocolId);
  assert.match(again.note, /按已登记的草案生效/);
  assert.equal(draftRows(), drafts, "no second agreement draft");
  assert.equal(runRows(), runsBefore + 1);
  // 启动的是已同意的草案，不是漂移后的参数（运行异步提交，等它打到引擎再看出站请求）
  await waitForTerminal(f.tools, f.contextA, again.run.runId);
  const outbound = f.engine.calls.filter((call) => call.tool === "run" && call.input.client_request_id === again.run.runId).at(-1)?.input as Record<string, any>;
  assert.ok(outbound, "the run reached the engine");
  assert.notEqual(outbound.account?.initial_cash, 500000, "the drifted account parameter is not what was agreed");
  assert.deepEqual(outbound.data_policy, { mode: "allow_degraded", allow: ["approximate_limit"] });
});

test("a replay id serialized as the string \"null\" is treated as not provided", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  const scope = { userId: "bt-user-null", projectId: PROJECT_ID, instanceId: "bt-instance-null", conversationId: "bt-conv-null" };
  const context = await createContext(scope);
  const strategy = await createStrategy(f.tools, context, "空值回放策略", "按收盘价选最高的两只等权持有");
  const protocol = await freezeProtocol(f, context, strategy, PROTOCOL, "k-null-id", scope);
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, replayOfRunId: "null" }, context) as { status: string; run: { runId: string } };
  assert.equal(started.status, "started", JSON.stringify(started));
  const row = f.db.sqlite.prepare("SELECT replay_of_run_id AS replayOfRunId FROM backtest_runs WHERE run_id=?").get(started.run.runId) as { replayOfRunId: string | null };
  assert.equal(row.replayOfRunId, null, "\"null\" is not stored as a replay id");
  const second = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, replayOfRunId: "undefined", tradingDays: 20 }, context) as { status: string; run: { runId: string } };
  assert.equal(second.status, "started", JSON.stringify(second));
});

test("an engine outage marks the run failed — a program error, not a quant result", async () => {
  const f = await fixture;
  f.engine.mode = "crash";
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 4 } }, "k-crash");
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  assert.equal(started.status, "started", JSON.stringify(started));
  const run = await waitForTerminal(f.tools, f.contextA, started.run.runId) as Record<string, any>;
  assert.equal(run.status, "failed");
  assert.equal(run.error.code, "BACKTEST_QSSE_UNAVAILABLE");
  assert.equal(run.summary, null);
  assert.equal(run.financialHash, null);
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.result.publish", { runId: run.runId }, f.contextA),
    /failed.*没有可发布的量化结果|没有可发布/,
  );
});

test("replay sends only the two identifiers and keeps the original snapshot", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 5 } }, "k-replay");
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, tradingDays: 20 }, f.contextA) as Record<string, any>;
  assert.equal(started.status, "started", JSON.stringify(started));
  assert.equal(started.preflight.status, "ready", "clean data needs no confirmation");
  const source = await waitForTerminal(f.tools, f.contextA, started.run.runId) as Record<string, any>;
  assert.equal(source.status, "succeeded");
  assert.equal(source.request.trading_days, 20);
  f.engine.calls.length = 0;

  const replayed = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, replayOfRunId: source.runId }, f.contextA) as Record<string, any>;
  assert.equal(replayed.status, "started", JSON.stringify(replayed));
  const replay = await waitForTerminal(f.tools, f.contextA, replayed.run.runId) as Record<string, any>;
  assert.equal(replay.replayOfRunId, source.runId);
  assert.equal(replay.replayCheck.matches_source, true);
  assert.equal(replay.financialHash, source.financialHash);
  assert.deepEqual(Object.keys(f.engine.calls.find((call) => call.tool === "run")!.input).sort(), ["client_request_id", "replay_of_run_id"]);
});

test("frozen judgments carry server-stamped provenance and never leak Invest-private metadata", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  const protocolWithSlot = {
    ...PROTOCOL,
    signals: [{ rule_key: "news", expression: "$close", required: true }],
    required_judgments: ["news"],
  };
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, protocolWithSlot, "k-judgments");
  const judgment = {
    rule_key: "news", decision_date: "2024-03-25", as_of: "2024-03-25T16:30:00+08:00", valid_from: "2024-03-25",
    instruments: ["SH600001"], action: "exclude", rationale: "出现负面公告",
    evidence_refs: [{ ref: "ann:1", available_at: "2024-03-25T15:00:00+08:00" }],
    metadata: { source_table: "内部工作表" },
  };

  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", {
      protocolId: protocol.protocolId,
      judgments: [{ ...judgment, evidence_refs: [{ ref: "ann:2", available_at: "2024-03-26T09:00:00+08:00" }] }],
    }, f.contextA),
    /BACKTEST_EVIDENCE_AFTER_AS_OF/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", {
      protocolId: protocol.protocolId, judgments: [{ ...judgment, provenance: { model: { id: "made-up" } } }],
    }, f.contextA),
    /BACKTEST_JUDGMENT_PROVENANCE_FORBIDDEN/,
  );
  await assert.rejects(
    () => f.tools.callServiceTool("backtest.run.start", {
      protocolId: protocol.protocolId, judgments: [{ ...judgment, as_of: "2024-03-25" }],
    }, f.contextA),
    /带时区的 ISO 时刻/,
  );

  f.engine.calls.length = 0;
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, judgments: [judgment] }, f.contextA) as Record<string, any>;
  assert.equal(started.status, "started", JSON.stringify(started));
  const run = await waitForTerminal(f.tools, f.contextA, started.run.runId) as Record<string, any>;   // 提交在后台异步发生
  const outbound = f.engine.calls.find((call) => call.tool === "run")!.input;
  const sent = (outbound.judgments as Array<Record<string, unknown>>)[0];
  assert.ok(sent, "the submitted judgment is sent to the engine");
  assert.equal((sent.provenance as { model: { id: string } }).model.id, "test-model-a");
  assert.ok(!JSON.stringify(sent).includes("source_table"), "Invest-private metadata stays local");
  assert.deepEqual(sent.unknowns, []);
  assert.deepEqual(Object.keys(sent).sort(), [
    "action", "as_of", "decision_date", "evidence_refs", "instruments", "judgment_id", "provenance", "rationale", "rule_key", "unknowns", "valid_from", "valid_to", "value",
  ]);
  assert.equal(run.status, "succeeded");
});

test("confirmed approximations are reused across conversations without reusing the old run parameters", async () => {
  const f = await fixture;
  f.engine.mode = "default";
  f.engine.extraDegradations = [];
  const morningScope = { userId: "bt-user-consent", projectId: PROJECT_ID, instanceId: "bt-instance-consent", conversationId: "bt-conv-consent-morning" };
  const morning = await createContext(morningScope, { key: "consent-morning" });
  const strategy = await createStrategy(f.tools, morning, "跨会话近似许可策略", "按收盘价选最高的两只等权持有");
  const protocol = await freezeProtocol(f, morning, strategy, PROTOCOL, "k-consent", morningScope);

  const asked = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, tradingDays: 30 }, morning) as Record<string, any>;
  assert.equal(asked.status, "degradation_confirmation_required");
  addUserConfirmation(f.db, morningScope, "msg-consent-morning", "确认");
  const first = await f.tools.callServiceTool("backtest.run.start", { confirmationId: asked.confirmationId, confirmedByUser: true }, morning) as Record<string, any>;
  assert.equal(first.status, "started", JSON.stringify(first));
  await waitForTerminal(f.tools, morning, first.run.runId);

  const eveningScope = { ...morningScope, conversationId: "bt-conv-consent-evening" };
  const evening = await createContext(eveningScope, { key: "consent-evening" });
  const second = await f.tools.callServiceTool("backtest.run.start", {
    protocolId: protocol.protocolId,
    startDate: "2026-10-13",
    endDate: "2026-12-01",
    account: { initial_cash: 500000 },
  }, evening) as Record<string, any>;
  assert.equal(second.status, "started", JSON.stringify(second));
  assert.deepEqual(second.reusedDataConsent.allow, ["approximate_limit"]);
  assert.equal(second.run.request.trading_days, undefined, "the new explicit window wins; the old 30-day window is not reused");
  assert.equal(second.run.request.start_date, "2026-10-13");
  assert.equal(second.run.request.end_date, "2026-12-01");
  assert.equal(second.run.request.account.initial_cash, 500000);
  assert.equal(second.next.tool, "backtest.run.get");
  await waitForTerminal(f.tools, evening, second.run.runId);
  const drafts = f.db.sqlite.prepare(`
    SELECT COUNT(*) AS n FROM pending_sandbox_confirmations
    WHERE user_id=? AND operation='backtest.run.start'
  `).get(morningScope.userId) as { n: number };
  assert.equal(drafts.n, 1, "the second conversation does not register another confirmation");

  try {
    f.engine.extraDegradations = ["qfq_accounting"];
    const laterScope = { ...morningScope, conversationId: "bt-conv-consent-new-code" };
    const later = await createContext(laterScope, { key: "consent-new-code" });
    const needsNewConsent = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, tradingDays: 20 }, later) as Record<string, any>;
    assert.equal(needsNewConsent.status, "degradation_confirmation_required", "an unseen approximation is not covered by the old consent");
    assert.deepEqual(needsNewConsent.degradations.map((item: { code: string }) => item.code).sort(), ["approximate_limit", "qfq_accounting"]);
  } finally {
    f.engine.extraDegradations = [];
  }
});

test("run.get waits for the existing run and a repeated start in the same active turn cannot duplicate it", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  f.engine.settleDelayMs = 100;
  const scope = { userId: "bt-user-wait", projectId: PROJECT_ID, instanceId: "bt-instance-wait", conversationId: "bt-conv-wait" };
  const context = await createContext(scope, { key: "wait-duplicate" });
  const strategy = await createStrategy(f.tools, context, "同步等待策略", "按收盘价选最高的两只等权持有");
  const protocol = await freezeProtocol(f, context, strategy, PROTOCOL, "k-wait-duplicate", scope);
  f.db.sqlite.prepare(`
    INSERT INTO conversation_turn_active (user_id,instance_id,conversation_id,turn_id,started_at)
    VALUES (?,?,?,?,?)
  `).run(scope.userId, scope.instanceId, scope.conversationId, "turn-wait-duplicate", new Date().toISOString());

  try {
    const first = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId, tradingDays: 30 }, context) as Record<string, any>;
    const duplicate = await f.tools.callServiceTool("backtest.run.start", {
      protocolId: protocol.protocolId, startDate: "2026-10-13", endDate: "2026-12-01", account: { initial_cash: 500000 },
    }, context) as Record<string, any>;
    assert.equal(first.status, "started", JSON.stringify(first));
    assert.equal(duplicate.status, "existing", JSON.stringify(duplicate));
    assert.equal(duplicate.run.runId, first.run.runId);
    assert.equal(duplicate.next.tool, "backtest.run.get");

    const terminal = await f.tools.callServiceTool("backtest.run.get", {
      runId: first.run.runId, waitForTerminal: true, waitTimeoutMs: 4000,
    }, context) as Record<string, any>;
    assert.equal(terminal.run.status, "succeeded", JSON.stringify(terminal));
    assert.equal(terminal.waitTimedOut, false);
    assert.deepEqual(terminal.next, { tool: "backtest.result.publish", input: { runId: first.run.runId } });
    const runs = f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM backtest_runs WHERE user_id=?").get(scope.userId) as { n: number };
    assert.equal(runs.n, 1, "parameter drift cannot create a second run in the same Agent turn");
    assert.equal(f.engine.calls.filter((call) => call.tool === "run" && call.input.client_request_id === first.run.runId).length, 1);
  } finally {
    f.db.sqlite.prepare("DELETE FROM conversation_turn_active WHERE user_id=? AND instance_id=? AND conversation_id=?")
      .run(scope.userId, scope.instanceId, scope.conversationId);
    f.engine.settleDelayMs = 40;
  }
});

test("a wait timeout continues in the same turn and aborting the wait does not cancel the run", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  f.engine.settleDelayMs = 100;
  const scope = { userId: "bt-user-abort", projectId: PROJECT_ID, instanceId: "bt-instance-abort", conversationId: "bt-conv-abort" };
  const context = await createContext(scope, { key: "wait-abort" });
  const strategy = await createStrategy(f.tools, context, "取消等待策略", "按收盘价选最高的两只等权持有");
  const protocol = await freezeProtocol(f, context, strategy, PROTOCOL, "k-wait-abort", scope);
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, context) as Record<string, any>;

  try {
    const waiting = await f.tools.callServiceTool("backtest.run.get", {
      runId: started.run.runId, waitForTerminal: true, waitTimeoutMs: 10,
    }, context) as Record<string, any>;
    assert.ok(["queued", "preflighting", "running"].includes(waiting.run.status), waiting.run.status);
    assert.equal(waiting.waitTimedOut, true);
    assert.match(waiting.note, /继续等待/);
    assert.deepEqual(waiting.next, { tool: "backtest.run.get", input: { runId: started.run.runId, waitForTerminal: true } });

    const controller = new AbortController();
    const aborted = f.tools.callServiceTool("backtest.run.get", {
      runId: started.run.runId, waitForTerminal: true, waitTimeoutMs: 4000,
    }, { ...context, abortSignal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(aborted, /BACKTEST_WAIT_ABORTED|后台运行没有取消/);
    const terminal = await waitForTerminal(f.tools, context, started.run.runId, 5000);
    assert.equal(terminal.status, "succeeded", "stopping the wait leaves the background run alive");
    assert.equal(f.engine.calls.filter((call) => call.tool === "run" && call.input.client_request_id === started.run.runId).length, 1);
  } finally {
    f.engine.settleDelayMs = 40;
  }
});

test("runs are isolated by scope", async () => {
  const f = await fixture;
  f.engine.mode = "clean";
  const protocol = await freezeProtocol(f, f.contextA, f.strategy, { ...PROTOCOL, selection: { ...PROTOCOL.selection, top_n: 6 } }, "k-scope");
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextA) as Record<string, any>;
  await waitForTerminal(f.tools, f.contextA, started.run.runId);

  await assert.rejects(() => f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId }, f.contextB), /BACKTEST_STRATEGY_NOT_FOUND/);
  await assert.rejects(() => f.tools.callServiceTool("backtest.run.get", { runId: started.run.runId }, f.contextB), /BACKTEST_RUN_NOT_FOUND/);
  await assert.rejects(() => f.tools.callServiceTool("backtest.run.start", { protocolId: protocol.protocolId }, f.contextB), /BACKTEST_PROTOCOL_NOT_FOUND/);
  await assert.rejects(() => f.tools.callServiceTool("backtest.result.publish", { runId: started.run.runId }, f.contextB), /BACKTEST_RUN_NOT_FOUND/);
  const listed = await f.tools.callServiceTool("backtest.run.get", {}, f.contextB) as Record<string, any>;
  assert.deepEqual(listed.runs, []);
});

test("a scheduled turn cannot reach backtest write tools", async () => {
  const { findInProcessTool } = await import("../src/mastra/tools/index.js");
  for (const id of ["backtest.run.start", "backtest.protocol.freeze", "backtest.result.publish", "operation.record"]) {
    const tool = findInProcessTool(id, {
      context: { userId: "u", projectId: PROJECT_ID, instanceId: "i", taskType: "scheduled-daily-review" },
    })!;
    assert.ok(tool, `${id} is on the Mastra face`);
    const result = await tool.execute({} as Record<string, unknown>) as { error?: string };
    assert.equal(result.error, "scope_denied", `${id} must be denied in a scheduled turn`);
  }
});

async function projectRoot(scope: { userId: string; projectId: string; instanceId: string }): Promise<string> {
  const { resolveProjectStorageRoot } = await import("../src/services/project-storage-root.js");
  return resolveProjectStorageRoot(scope);
}
