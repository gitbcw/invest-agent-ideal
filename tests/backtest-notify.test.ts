/**
 * T-826 回测终态推送：运行到终态后 push-queue 落一条 backtest_terminal job。
 *
 * 覆盖：各终态文案与数字格式、幂等（一条运行一生只推一次）、发起会话有活动轮时抑制、
 * 活动轮超过 30 分钟视为崩溃残留不再抑制、interrupted 经 markRunInterrupted 通知。
 * 每个用例用独立会话：run.start 的默认幂等键含会话与请求指纹，共用会话会复用运行。
 */
import assert from "node:assert/strict";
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

const root = prepareTempRoot("invest-agent-backtest-notify-");
process.once("exit", () => cleanupTempRoot(root));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const engine = new FakeQsseEngine();
  const server = await startFakeQsse(engine);
  const scope = { userId: "btn-user", projectId: PROJECT_ID, instanceId: "btn-instance", conversationId: "btn-conv" };
  const context = await createContext(scope);
  const strategy = await createStrategy(tools, context, "动量策略", "每日按收盘价选最高的两只等权持有，不满足时空仓");
  return { db, tools, engine, server, scope, context, strategy };
})();

type Fixture = Awaited<typeof fixture>;
after(async () => {
  const f = await fixture.catch(() => null);
  await f?.server.close();
});

const PROTOCOL = {
  definition: { market: "all" },
  selection: { mode: "top_n", top_n: 2, order: "desc", expression: "$close" },
};

interface PushJobRow {
  id: string;
  message_kind: string;
  idempotency_key: string | null;
  source: string;
  channel: string;
  origin_run_id: string | null;
  expires_at: string | null;
  message: string;
  user_id: string;
}

/** 每个用例一个独立会话的上下文（同一用户/实例）；key 同时区分 traceId，避免 run.start 默认幂等键跨用例命中。 */
async function freshContext(key: string) {
  const f = await fixture;
  const scope = { userId: "btn-user", projectId: PROJECT_ID, instanceId: "btn-instance", conversationId: `btn-conv-${key}` };
  const context = await createContext(scope, { key });
  return { f, scope, context };
}

async function freezeProtocol(f: Fixture) {
  const prepared = await f.tools.callServiceTool("backtest.prepare", { strategyId: f.strategy.strategyId, protocol: PROTOCOL }, f.context) as Record<string, any>;
  if (prepared.status === "reused") return prepared.protocol as { protocolId: string };
  addUserConfirmation(f.db, f.scope, "msg-freeze-notify", "确认");
  const frozen = await f.tools.callServiceTool("backtest.protocol.freeze", { confirmationId: prepared.confirmationId, confirmedByUser: true }, f.context) as Record<string, any>;
  assert.equal(frozen.status, "frozen", JSON.stringify(frozen));
  return frozen.protocol as { protocolId: string };
}

async function startRun(f: Fixture, context: Record<string, unknown>, protocolId: string, input: Record<string, unknown> = {}) {
  const started = await f.tools.callServiceTool("backtest.run.start", { protocolId, ...input }, context) as Record<string, any>;
  assert.equal(started.status, "started", JSON.stringify(started));
  return started.run as { runId: string; status: string };
}

/** notify 是收口后的 fire-and-forget，推送 job 异步落库——轮询等它出现（或确认不出现）。 */
async function waitForPushJob(f: Fixture, runId: string, expectPresent: boolean, timeoutMs = 5_000): Promise<PushJobRow | null> {
  const startAt = Date.now();
  const deadline = startAt + timeoutMs;
  for (;;) {
    const row = f.db.sqlite.prepare(`
      SELECT id, message_kind, idempotency_key, source, channel, origin_run_id, expires_at, message, user_id
      FROM push_jobs WHERE idempotency_key=?
    `).get(`backtest:terminal:${runId}`) as PushJobRow | undefined;
    if (row) return row;
    if (!expectPresent && Date.now() - startAt > 700) return null;
    if (Date.now() > deadline) throw new Error(`push job for ${runId} not created`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function insertActiveTurn(f: Fixture, conversationId: string, startedAt: string): void {
  f.db.sqlite.prepare(`
    INSERT INTO conversation_turn_active (user_id, instance_id, conversation_id, turn_id, started_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(f.scope.userId, f.scope.instanceId, conversationId, `turn-${Date.now()}-${Math.random()}`, startedAt);
}

test("degraded 终态：推送模板含窗口、四项指标与近似说明，幂等键绑定 runId", async () => {
  const { f, context } = await freshContext("degraded");
  const protocol = await freezeProtocol(f);
  const run = await startRun(f, context, protocol.protocolId, {
    tradingDays: 30,
    dataPolicy: { mode: "allow_degraded", allow: ["approximate_limit"] },
  });
  const terminal = await waitForTerminal(f.tools, context, run.runId);
  assert.equal(terminal.status, "degraded");

  const job = await waitForPushJob(f, run.runId, true);
  assert.ok(job, "terminal push job exists");
  assert.equal(job.message_kind, "backtest_terminal");
  assert.equal(job.source, "backtest");
  assert.equal(job.channel, "weixin-mobile");
  assert.equal(job.origin_run_id, run.runId);
  assert.equal(job.user_id, f.scope.userId);
  assert.match(job.message, /【策略回测完成】近 30 个交易日的回测已结束/);
  assert.match(job.message, /总收益 \+12\.34%/);
  assert.match(job.message, /年化 \+90\.00%/);
  assert.match(job.message, /夏普 2\.31/);
  assert.match(job.message, /最大回撤 -8\.40%/);
  assert.match(job.message, /已同意的近似处理/);
  assert.match(job.message, /回到对话可查看订单、持仓与完整指标/);
  assert.match(job.message, new RegExp(`run ${run.runId.slice(-8)}`));
  assert.ok(job.expires_at && Date.parse(job.expires_at) > Date.now(), "job carries a future validity window");
});

test("发起会话有活动轮时不推送；轮结束后补推（幂等不因抑制被消费）", async () => {
  const { f, scope, context } = await freshContext("suppress");
  const protocol = await freezeProtocol(f);
  insertActiveTurn(f, scope.conversationId, new Date().toISOString());
  const run = await startRun(f, context, protocol.protocolId, {
    tradingDays: 30,
    dataPolicy: { mode: "allow_degraded", allow: ["approximate_limit"] },
  });
  const terminal = await waitForTerminal(f.tools, context, run.runId);
  assert.equal(terminal.status, "degraded");
  assert.equal(await waitForPushJob(f, run.runId, false), null, "active turn suppresses the push");

  // 模型轮结束（turn 行删除）后由后续任意触发补推：直接调用 notify 验证决策与幂等
  f.db.sqlite.prepare("DELETE FROM conversation_turn_active WHERE user_id=? AND instance_id=? AND conversation_id=?")
    .run(scope.userId, scope.instanceId, scope.conversationId);
  const notify = await import("../src/services/backtest-notify.js");
  const first = await notify.notifyBacktestRunTerminal({ scope, runId: run.runId });
  const second = await notify.notifyBacktestRunTerminal({ scope, runId: run.runId });
  assert.equal(first.notified, true);
  assert.equal(second.notified, true, "repeat call is idempotent");
  const rows = f.db.sqlite.prepare("SELECT id FROM push_jobs WHERE idempotency_key=?").all(`backtest:terminal:${run.runId}`);
  assert.equal(rows.length, 1, "one push per run lifetime");
});

test("活动轮超过 30 分钟视为崩溃残留：照常推送", async () => {
  const { f, scope, context } = await freshContext("stale-turn");
  const protocol = await freezeProtocol(f);
  insertActiveTurn(f, scope.conversationId, new Date(Date.now() - 31 * 60 * 1000).toISOString());
  const run = await startRun(f, context, protocol.protocolId, {
    tradingDays: 30,
    dataPolicy: { mode: "allow_degraded", allow: ["approximate_limit"] },
  });
  await waitForTerminal(f.tools, context, run.runId);
  const job = await waitForPushJob(f, run.runId, true);
  assert.ok(job, "stale turn row no longer suppresses");
});

test("blocked 终态：文案给准入原因与补救方向", async () => {
  const { f, scope, context } = await freshContext("blocked");
  const protocol = await freezeProtocol(f);
  // 工具层对“需要降级确认”的运行会先登记确认草案，到不了 blocked 终态；
  // 这里直接走服务层，模拟引擎准入拦截（真实 QSSE 的 INSUFFICIENT_HISTORY 形态）
  const { startBacktestRun, updateRunFromRunner } = await import("../src/services/backtest-runs.js");
  const { run } = await startBacktestRun({ context, run: { protocolId: protocol.protocolId, tradingDays: 39 }, launch: false });
  updateRunFromRunner(scope, run.runId, ["queued", "preflighting", "running"], {
    status: "blocked",
    errorCode: "INSUFFICIENT_HISTORY",
    errorMessage: "数据池只有 60 个交易日",
    preflight: { issues: [{ code: "INSUFFICIENT_HISTORY", severity: "blocking", detail: "数据池只有 60 个交易日", remedy: "20 日动量最多支持 39 个交易日" }] },
    finishedAt: new Date().toISOString(),
  });
  const job = await waitForPushJob(f, run.runId, true);
  assert.ok(job);
  assert.match(job!.message, /【策略回测未通过】近 39 个交易日/);
  assert.match(job!.message, /INSUFFICIENT_HISTORY——数据池只有 60 个交易日；20 日动量最多支持 39 个交易日/);
  assert.match(job!.message, /回到对话调整区间或参数后可重新发起/);
});

test("failed 终态（引擎不可达）：文案带错误码", async () => {
  const { f, context } = await freshContext("failed");
  f.engine.mode = "crash";
  try {
    const protocol = await freezeProtocol(f);
    const run = await startRun(f, context, protocol.protocolId, { tradingDays: 30 });
    const terminal = await waitForTerminal(f.tools, context, run.runId);
    assert.equal(terminal.status, "failed");
    const job = await waitForPushJob(f, run.runId, true);
    assert.ok(job);
    assert.match(job!.message, /【策略回测失败】近 30 个交易日/);
    assert.match(job!.message, /异常终止（[A-Z_]+/);
  } finally {
    f.engine.mode = "default";
  }
});

test("interrupted：markRunInterrupted 推送中断说明", async () => {
  const { f, scope, context } = await freshContext("interrupted");
  const protocol = await freezeProtocol(f);
  const { startBacktestRun, markRunInterrupted } = await import("../src/services/backtest-runs.js");
  const { run } = await startBacktestRun({ context, run: { protocolId: protocol.protocolId, tradingDays: 30 }, launch: false });
  markRunInterrupted(scope, run.runId);
  const job = await waitForPushJob(f, run.runId, true);
  assert.ok(job);
  assert.match(job!.message, /【策略回测中断】/);
  assert.match(job!.message, /系统未重复执行/);
});
