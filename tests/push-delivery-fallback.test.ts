import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-delivery-fallback-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "automation.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const baseScope = { userId: "fallback-user", projectId: "invest-agent", instanceId: "fallback-instance" };

let insertRun: { run: (...args: string[]) => unknown };

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const automation = await import("../src/services/automation-tasks.js");
  const push = await import("../src/services/push-queue.js");
  const weixinDelivery = await import("../src/services/weixin-delivery.js");
  const attention = await import("../src/services/attention-items.js");
  insertRun = db.sqlite.prepare(
    "INSERT INTO automation_task_runs (run_id, task_id, revision_id, user_id, project_id, instance_id, origin, idempotency_key, claimed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)",
  );
  return { db, automation, push, weixinDelivery, attention };
})();

const insertScopedRun = (scope: { userId: string; projectId: string; instanceId: string }, runId: string) =>
  insertRun.run(runId, "fallback-task", "rev-1", scope.userId, scope.projectId, scope.instanceId, `k-${runId}-${process.pid}-${Date.now()}`, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");

const SUMMARY_MESSAGE = "**本周复盘要点**\n\n上证回落至 3813 后放量反弹，情绪回暖；持仓无触发动作。";

async function createTask(taskId: string) {
  const { automation } = await fixture;
  const task = await automation.createAutomationTask({
    ...baseScope,
    taskId,
    name: `兜底测试-${taskId}`,
    instruction: "测试任务。",
    schedule: { frequency: "trading_days" as const, time: "18:00", timezone: "Asia/Shanghai" },
    output: { mode: "none" },
    delivery: { mode: "none" },
  });
  await automation.activateAutomationTask({ ...baseScope, taskId: task.taskId, expectedRevision: 1 });
  return task;
}

test("summary push hitting closed WeChat window registers a delivery_fallback attention item (T-584)", async () => {
  const { push, attention, db } = await fixture;
  const task = await createTask(`fallback-awaiting-${process.pid}-${Date.now()}`);
  insertScopedRun(baseScope, "atrun-fallback-awaiting");
  await push.enqueuePushJob({
    ...baseScope,
    source: "automation",
    channel: "weixin-mobile",
    messageKind: "automation_summary",
    originTaskKey: task.taskId,
    originRunId: "atrun-fallback-awaiting",
    message: SUMMARY_MESSAGE,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: "automation:atrun-fallback-awaiting:delivery",
  });

  const outcome = await push.processDuePushJobs(async () => ({ ok: false, reason: "context_expired" as const }));
  assert.equal(outcome.awaitingUser, 1);

  const items = attention.listAttentionItems(baseScope);
  const fallback = items.find((item) => item.kind === "delivery_fallback");
  assert.ok(fallback, "delivery_fallback item must exist");
  assert.equal(fallback.runId, "atrun-fallback-awaiting");
  assert.ok(fallback.title.includes("兜底测试"), fallback.title);
  assert.equal(fallback.status, "open");
  assert.equal(fallback.attentionBucket, "system_recovering");
  assert.equal(fallback.deliveryReason, "channel_window_closed");
  assert.equal(fallback.recommendedAction, "wait");
  assert.match(fallback.actionExplanation ?? "", /24 小时/);
  assert.deepEqual(attention.attentionSummary(baseScope), {
    openCount: 1,
    actionRequiredCount: 0,
    systemRecoveringCount: 1,
    deliveryNoticeCount: 0,
  });

  // dedup per run：重复登记不产生第二条。
  attention.recordDeliveryFallbackAttention({
    scope: baseScope,
    taskId: task.taskId,
    runId: "atrun-fallback-awaiting",
    deliveryReason: "context_expired",
  });
  const again = attention.listAttentionItems(baseScope).filter((item) => item.kind === "delivery_fallback");
  assert.equal(again.length, 1);

  // 非 summary 的挂起推送不登记兜底。
  insertScopedRun(baseScope, "atrun-fallback-nosummary");
  await push.enqueuePushJob({
    ...baseScope,
    source: "automation",
    channel: "weixin-mobile",
    messageKind: "automation_failure",
    originRunId: "atrun-fallback-nosummary",
    message: "【定时任务失败】",
    idempotencyKey: "automation:atrun-fallback-nosummary:failure",
  });
  await push.processDuePushJobs(async () => ({ ok: false, reason: "context_expired" as const }));
  const afterNonSummary = attention.listAttentionItems(baseScope).filter((item) => item.kind === "delivery_fallback");
  assert.equal(afterNonSummary.length, 1);
  void db;
});

test("resumed summary delivery auto-resolves the fallback item", async () => {
  const { push, weixinDelivery, attention } = await fixture;
  const { resumed } = await weixinDelivery.resumeAwaitingWeixinDeliveries(baseScope.userId, baseScope.instanceId);
  assert.equal(resumed, 2, "both awaiting jobs (summary + failure notice) resume");

  const outcome = await push.processDuePushJobs(async () => true);
  assert.equal(outcome.sent, 2);

  const items = attention.listAttentionItems(baseScope, { status: "resolved" });
  const fallback = items.find((item) => item.kind === "delivery_fallback");
  assert.ok(fallback);
  assert.equal(fallback.status, "resolved", "fallback must auto-resolve after successful resume delivery");
});

test("opening the fallback conversation seeds the full summary content", async () => {
  const { push, attention } = await fixture;
  const task = await createTask(`fallback-conversation-${process.pid}-${Date.now()}`);
  insertScopedRun(baseScope, "atrun-fallback-conv");
  await push.enqueuePushJob({
    ...baseScope,
    source: "automation",
    channel: "weixin-mobile",
    messageKind: "automation_summary",
    originTaskKey: task.taskId,
    originRunId: "atrun-fallback-conv",
    message: SUMMARY_MESSAGE,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    idempotencyKey: "automation:atrun-fallback-conv:delivery",
  });
  await push.processDuePushJobs(async () => ({ ok: false, reason: "context_expired" as const }));
  const item = attention.listAttentionItems(baseScope).find((row) => row.kind === "delivery_fallback" && row.runId === "atrun-fallback-conv");
  assert.ok(item);

  const opened = attention.openAttentionConversation(baseScope, item.itemId);
  assert.ok(opened.conversationId.startsWith("attention-"));
  const { db } = await fixture;
  const seeded = db.sqlite
    .prepare("SELECT content FROM conversation_messages WHERE conversation_id = ? AND role = 'system'")
    .get(opened.conversationId) as { content: string } | undefined;
  assert.ok(seeded, "system seed message must exist");
  assert.ok(seeded!.content.includes(SUMMARY_MESSAGE), "seed must embed the full summary text");
});

test("expired awaiting summary finalizes job, run, outcome and Portal guidance without a sender call", async () => {
  const { push, attention, db } = await fixture;
  const runId = "atrun-fallback-expired";
  const task = await createTask(`fallback-expired-${process.pid}-${Date.now()}`);
  insertScopedRun(baseScope, runId);
  const job = await push.enqueuePushJob({
    ...baseScope,
    source: "automation",
    channel: "weixin-mobile",
    messageKind: "automation_summary",
    originTaskKey: task.taskId,
    originRunId: runId,
    message: SUMMARY_MESSAGE,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    idempotencyKey: `automation:${runId}:delivery`,
  });
  await push.processDuePushJobs(async () => ({ ok: false, reason: "context_expired" as const }));
  db.sqlite.prepare("UPDATE push_jobs SET expires_at=? WHERE id=?").run(new Date(Date.now() - 1_000).toISOString(), job.id);

  let sends = 0;
  const sender = async () => {
    sends += 1;
    return true;
  };
  const drains = await Promise.all([
    push.processDuePushJobs(sender),
    push.processDuePushJobs(sender),
  ]);
  assert.equal(drains.reduce((total, item) => total + item.expired, 0), 1, "concurrent workers finalize the same job once");
  assert.equal(sends, 0, "expiring a parked job must not call WeChat");
  assert.deepEqual(
    db.sqlite.prepare("SELECT status, terminal_reason FROM push_jobs WHERE id=?").get(job.id),
    { status: "expired", terminal_reason: "expired_while_awaiting_user" },
  );
  assert.equal(
    (db.sqlite.prepare("SELECT delivery_status FROM automation_task_runs WHERE run_id=?").get(runId) as { delivery_status: string }).delivery_status,
    "failed",
  );
  const outcomes = () => db.sqlite.prepare("SELECT kind FROM agent_space_run_outcomes WHERE run_id=?").all(runId) as Array<{ kind: string }>;
  assert.deepEqual(outcomes(), [{ kind: "delivery_failed" }]);

  const fallback = attention.listAttentionItems(baseScope).find((item) => item.runId === runId);
  assert.ok(fallback);
  assert.equal(fallback.status, "open");
  assert.equal(fallback.attentionBucket, "delivery_notice");
  assert.equal(fallback.recommendedAction, "view_result");
  assert.match(fallback.systemStatus, /自动补发已停止/);
  assert.match(fallback.actionExplanation ?? "", /不会补发过期内容/);

  const repeated = await push.processDuePushJobs(async () => {
    sends += 1;
    return true;
  });
  assert.equal(repeated.expired, 0);
  assert.equal(sends, 0);
  assert.deepEqual(outcomes(), [{ kind: "delivery_failed" }], "repeated drains must not duplicate the outcome");
});

test("a terminal delivery records a run outcome fact bound to its real push job", async () => {
  const { push, db } = await fixture;
  const suffix = `${process.pid}-${Date.now()}`;
  const scope = { userId: `outcome-user-${suffix}`, projectId: "invest-agent", instanceId: `outcome-instance-${suffix}` };
  const outcomesFor = (runId: string) =>
    db.sqlite
      .prepare("SELECT kind, detail_json AS detailJson FROM agent_space_run_outcomes WHERE user_id=? AND run_id=? ORDER BY created_at")
      .all(scope.userId, runId) as Array<{ kind: string; detailJson: string }>;

  // sent -> delivery_succeeded
  const sentRunId = `outcome-run-sent-${suffix}`;
  insertScopedRun(scope, sentRunId);
  const sentJob = await push.enqueuePushJob({
    ...scope,
    source: "automation",
    channel: "weixin-mobile",
    messageKind: "automation_summary",
    originRunId: sentRunId,
    message: SUMMARY_MESSAGE,
    idempotencyKey: `automation:${sentRunId}:delivery`,
  });
  const sentOutcome = await push.processDuePushJobs(async () => true);
  assert.equal(sentOutcome.sent, 1);
  assert.deepEqual(outcomesFor(sentRunId), [{ kind: "delivery_succeeded", detailJson: JSON.stringify({ pushJobId: sentJob.id }) }]);

  // dead -> delivery_failed
  const deadRunId = `outcome-run-dead-${suffix}`;
  insertScopedRun(scope, deadRunId);
  const deadJob = await push.enqueuePushJob({
    ...scope,
    source: "automation",
    channel: "qq",
    messageKind: "automation_summary",
    originRunId: deadRunId,
    message: SUMMARY_MESSAGE,
    idempotencyKey: `automation:${deadRunId}:delivery`,
  });
  const deadOutcome = await push.processDuePushJobs(async () => ({ ok: false, reason: "qq_not_configured" as const, errorMessage: "QQ bot is not configured", sentChunks: 0 }));
  assert.equal(deadOutcome.dead, 1);
  assert.deepEqual(outcomesFor(deadRunId), [{ kind: "delivery_failed", detailJson: JSON.stringify({ pushJobId: deadJob.id }) }]);

  // a retried (non-terminal) delivery records nothing yet
  const retryRunId = `outcome-run-retry-${suffix}`;
  insertScopedRun(scope, retryRunId);
  await push.enqueuePushJob({
    ...scope,
    source: "automation",
    channel: "qq",
    messageKind: "automation_summary",
    originRunId: retryRunId,
    message: SUMMARY_MESSAGE,
    idempotencyKey: `automation:${retryRunId}:delivery`,
  });
  const retryOutcome = await push.processDuePushJobs(async () => ({ ok: false, reason: "qq_api_error" as const, errorMessage: "QQ API error", sentChunks: 0 }));
  assert.equal(retryOutcome.retried, 1);
  assert.deepEqual(outcomesFor(retryRunId), []);

  // a job without an origin run records nothing
  await push.enqueuePushJob({
    ...scope,
    source: "scheduler",
    channel: "qq",
    message: "no run",
    idempotencyKey: `scheduler:${suffix}:no-run`,
  });
  const noRunOutcome = await push.processDuePushJobs(async () => true);
  assert.equal(noRunOutcome.sent, 1);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS c FROM agent_space_run_outcomes WHERE user_id=?").get(scope.userId) as { c: number }).c, 2);
});

test("the sources that can suspend a WeChat push are exactly the ones a new inbound message resumes", async () => {
  const { push, weixinDelivery } = await fixture;
  const suffix = `${process.pid}-${Date.now()}`;
  const scope = { userId: `deferable-user-${suffix}`, projectId: "invest-agent", instanceId: `deferable-instance-${suffix}` };
  const sources = [...weixinDelivery.DEFERABLE_SOURCES, "manual"];
  assert.ok(sources.length > 1 && !weixinDelivery.DEFERABLE_SOURCES.has("manual"));

  for (const source of sources) {
    await push.enqueuePushJob({
      ...scope,
      source,
      channel: "weixin-mobile",
      message: `挂起来源 ${source}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      idempotencyKey: `deferable:${suffix}:${source}`,
    });
  }
  const outcome = await push.processDuePushJobs(async () => ({ ok: false, reason: "context_expired" as const }));
  assert.equal(outcome.awaitingUser, weixinDelivery.DEFERABLE_SOURCES.size, "sources outside the set fail instead of suspending");

  const { resumed } = await weixinDelivery.resumeAwaitingWeixinDeliveries(scope.userId, scope.instanceId);
  assert.equal(resumed, weixinDelivery.DEFERABLE_SOURCES.size);
});
