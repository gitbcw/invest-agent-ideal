import path from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { and, count, desc, eq, gte, inArray, not, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { alertEvents, alertRules, automationTaskRevisions, automationTaskRuns, agentTraces, pushJobs, sandboxAuditLogs, scheduledTaskRuns } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { beijingDateKey } from "../../lib/market-calendar.js";
import { beijingDayOf } from "../../lib/beijing-day.js";
import { config } from "../../lib/config.js";
import { getAlertInterval } from "../../scheduler/index.js";

export function readSourceQualityReports(limit = 14) {
  const dir = config.runtimeData.sourceQualityDir;
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .reverse()
    .slice(0, Math.max(1, Math.min(limit, 60)))
    .map((name) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, name), "utf-8"));
      } catch (error) {
        logger.warn(`source-quality report read failed file=${name}: ${(error as Error).message}`);
        return null;
      }
    })
    .filter(Boolean);
}
export function readSourceQualityAlerts(limit = 40) {
  const dir = config.runtimeData.sourceQualityDir;
  if (!existsSync(dir)) return [];
  const rows: unknown[] = [];
  const files = readdirSync(dir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .sort()
    .reverse();
  for (const name of files) {
    try {
      const lines = readFileSync(path.join(dir, name), "utf-8")
        .split("\n")
        .filter((line) => line.trim());
      for (const line of lines.reverse()) {
        rows.push(JSON.parse(line));
        if (rows.length >= limit) return rows;
      }
    } catch (error) {
      logger.warn(`source-quality alerts read failed file=${name}: ${(error as Error).message}`);
    }
  }
  return rows;
}

type AuditScope = "all" | "conversation" | "push";

// `since=Nd`（N 天前，UTC）→ ISO 时间下限；其余格式原样透传（视为 ISO）。
export function parseAuditSince(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const days = /^(\d{1,3})d$/.exec(value);
  if (days) return new Date(Date.now() - Number(days[1]) * 24 * 60 * 60 * 1000).toISOString();
  return value;
}
export async function loadAutomationRunAudit(input: { userId?: string; instanceId?: string; taskId?: string; status?: string; origin?: string; limit?: number; sinceIso?: string; issuesOnly?: boolean }) {
  const limit = Math.max(1, Math.min(Number(input.limit || 60), 200));
  const conditions = [];
  if (input.userId) conditions.push(eq(automationTaskRuns.userId, input.userId));
  if (input.instanceId) conditions.push(eq(automationTaskRuns.instanceId, input.instanceId));
  if (input.taskId) conditions.push(eq(automationTaskRuns.taskId, input.taskId));
  if (input.status) conditions.push(eq(automationTaskRuns.status, input.status));
  if (input.origin) conditions.push(eq(automationTaskRuns.origin, input.origin));
  if (input.sinceIso) conditions.push(gte(automationTaskRuns.createdAt, input.sinceIso));
  // 自动化「异常」= 失败与取消；succeeded/skipped/running 不算。
  if (input.issuesOnly) conditions.push(inArray(automationTaskRuns.status, ["failed", "cancelled"]));
  const rows = await db.select({
    runId: automationTaskRuns.runId,
    taskId: automationTaskRuns.taskId,
    revisionId: automationTaskRuns.revisionId,
    taskName: automationTaskRevisions.name,
    userId: automationTaskRuns.userId,
    projectId: automationTaskRuns.projectId,
    instanceId: automationTaskRuns.instanceId,
    origin: automationTaskRuns.origin,
    attempt: automationTaskRuns.attempt,
    status: automationTaskRuns.status,
    scheduledFor: automationTaskRuns.scheduledFor,
    claimedAt: automationTaskRuns.claimedAt,
    startedAt: automationTaskRuns.startedAt,
    finishedAt: automationTaskRuns.finishedAt,
    executionDeadlineAt: automationTaskRuns.executionDeadlineAt,
    deliveryStatus: automationTaskRuns.deliveryStatus,
    pushJobId: automationTaskRuns.pushJobId,
    resultSummary: automationTaskRuns.resultSummary,
    errorMessage: automationTaskRuns.errorMessage,
    errorCategory: automationTaskRuns.errorCategory,
    retryable: automationTaskRuns.retryable,
    traceId: automationTaskRuns.traceId,
    conversationId: automationTaskRuns.conversationId,
    createdAt: automationTaskRuns.createdAt,
    updatedAt: automationTaskRuns.updatedAt,
    // Automation runs are their own audit surface now (channel='automation'):
    // pull the linked trace so the tab shows the actual prompt/reply bodies.
    agentModel: agentTraces.agentModel,
    traceUserText: agentTraces.userText,
    traceReplyText: agentTraces.replyTextSanitized,
    traceRawReplyText: agentTraces.replyTextRaw,
    tracePromptText: agentTraces.promptText,
    elapsedMs: agentTraces.elapsedMs,
    totalTokens: agentTraces.totalTokens,
    inputTokens: agentTraces.inputTokens,
    outputTokens: agentTraces.outputTokens,
    thoughtTokens: agentTraces.thoughtTokens,
    costAmount: agentTraces.costAmount,
    usageSource: agentTraces.usageSource,
  }).from(automationTaskRuns)
    .innerJoin(automationTaskRevisions, eq(automationTaskRevisions.revisionId, automationTaskRuns.revisionId))
    .leftJoin(agentTraces, eq(agentTraces.traceId, automationTaskRuns.traceId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(automationTaskRuns.createdAt))
    .limit(limit);
  const summary = {
    total: rows.length,
    succeeded: rows.filter((row) => row.status === "succeeded").length,
    failed: rows.filter((row) => row.status === "failed").length,
    running: rows.filter((row) => row.status === "running").length,
    cancelled: rows.filter((row) => row.status === "cancelled").length,
    skipped: rows.filter((row) => row.status === "skipped").length,
    retryableFailures: rows.filter((row) => row.status === "failed" && row.retryable === true).length,
  };
  return { items: rows, summary, limit };
}
export async function loadAuditTimeline(input: { userId?: string; instanceId?: string; limit?: number; scope?: AuditScope; sinceIso?: string; issuesOnly?: boolean }) {
  const limit = Math.max(1, Math.min(Number(input.limit || 40), 120));
  const scope = input.scope || "all";
  const conditions = [];
  if (input.userId) conditions.push(eq(agentTraces.userId, input.userId));
  if (input.instanceId) conditions.push(eq(agentTraces.instanceId, input.instanceId));
  if (input.sinceIso) conditions.push(gte(agentTraces.createdAt, input.sinceIso));
  // 「仅异常」必须是 SQL 级过滤：客户端页内过滤只能筛当前 limit 页，翻不到更早的错误。
  if (input.issuesOnly) conditions.push(inArray(agentTraces.status, ["error", "timeout"]));
  if (scope === "conversation") conditions.push(sql`${agentTraces.channel} IN ('weixin-mobile', 'web')`);
  if (scope === "push") conditions.push(eq(agentTraces.channel, "scheduler"));
  const pushConditions = [];
  if (input.userId) pushConditions.push(eq(pushJobs.userId, input.userId));
  if (input.instanceId) pushConditions.push(eq(pushJobs.instanceId, input.instanceId));
  if (input.sinceIso) pushConditions.push(gte(pushJobs.createdAt, input.sinceIso));
  // 推送侧只有 failed/dead/expired 算异常。
  if (input.issuesOnly) pushConditions.push(inArray(pushJobs.status, ["failed", "dead", "expired"]));
  const taskConditions = [];
  if (input.userId) taskConditions.push(eq(scheduledTaskRuns.userId, input.userId));
  if (input.instanceId) taskConditions.push(eq(scheduledTaskRuns.instanceId, input.instanceId));
  if (input.sinceIso) taskConditions.push(gte(scheduledTaskRuns.createdAt, input.sinceIso));
  // claimed 是执行中的在途状态，只有结束且非成功的运行才算异常。
  if (input.issuesOnly) {
    taskConditions.push(sql`${scheduledTaskRuns.status} IS NOT NULL AND ${scheduledTaskRuns.status} NOT IN ('success', 'succeeded', 'skipped', 'claimed')`);
  }
  // The rule-alert page owns the full sampling history. Keep general audit focused on
  // actionable scheduler activity while preserving rule hits, errors, and suppression.
  taskConditions.push(not(and(
    eq(scheduledTaskRuns.taskType, "rule-alert-check"),
    eq(scheduledTaskRuns.status, "skipped"),
  )!));

  const traceRows = await db
    .select({
      kind: sql<string>`'trace'`.as("kind"),
      id: agentTraces.id,
      traceId: agentTraces.traceId,
      runId: agentTraces.runId,
      taskId: agentTraces.taskId,
      userId: agentTraces.userId,
      instanceId: agentTraces.instanceId,
      channel: agentTraces.channel,
      mode: agentTraces.mode,
      status: agentTraces.status,
      conversationId: agentTraces.conversationId,
      messageId: agentTraces.messageId,
      userText: agentTraces.userText,
      promptText: agentTraces.promptText,
      replyTextRaw: agentTraces.replyTextRaw,
      replyTextSanitized: agentTraces.replyTextSanitized,
      errorMessage: agentTraces.errorMessage,
      elapsedMs: agentTraces.elapsedMs,
      inputTokens: agentTraces.inputTokens,
      outputTokens: agentTraces.outputTokens,
      thoughtTokens: agentTraces.thoughtTokens,
      cachedReadTokens: agentTraces.cachedReadTokens,
      cachedWriteTokens: agentTraces.cachedWriteTokens,
      totalTokens: agentTraces.totalTokens,
      contextWindowUsed: agentTraces.contextWindowUsed,
      contextWindowSize: agentTraces.contextWindowSize,
      costAmount: agentTraces.costAmount,
      costCurrency: agentTraces.costCurrency,
      usageSource: agentTraces.usageSource,
      reviewContextSummary: agentTraces.reviewContextSummary,
      sandboxTokenId: agentTraces.sandboxTokenId,
      agentBackend: agentTraces.agentBackend,
      agentModel: agentTraces.agentModel,
      modelSource: agentTraces.modelSource,
      toolManifest: agentTraces.toolManifest,
      toolCalls: agentTraces.toolCalls,
      promptChars: agentTraces.promptChars,
      replyChars: agentTraces.replyChars,
      createdAt: agentTraces.createdAt,
    })
    .from(agentTraces)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(agentTraces.createdAt))
    .limit(limit);

  const pushRows = scope === "conversation" ? [] : await db
    .select({
      kind: sql<string>`'push'`.as("kind"),
      id: pushJobs.id,
      userId: pushJobs.userId,
      instanceId: pushJobs.instanceId,
      channel: pushJobs.channel,
      mode: pushJobs.source,
      status: pushJobs.status,
      conversationId: sql<string | null>`NULL`.as("conversationId"),
      messageId: sql<string | null>`NULL`.as("messageId"),
      userText: pushJobs.message,
      promptText: sql<string | null>`NULL`.as("promptText"),
      replyTextRaw: pushJobs.message,
      replyTextSanitized: pushJobs.message,
      errorMessage: pushJobs.lastError,
      elapsedMs: sql<number | null>`NULL`.as("elapsedMs"),
      inputTokens: sql<number | null>`NULL`.as("inputTokens"),
      outputTokens: sql<number | null>`NULL`.as("outputTokens"),
      thoughtTokens: sql<number | null>`NULL`.as("thoughtTokens"),
      cachedReadTokens: sql<number | null>`NULL`.as("cachedReadTokens"),
      cachedWriteTokens: sql<number | null>`NULL`.as("cachedWriteTokens"),
      totalTokens: sql<number | null>`NULL`.as("totalTokens"),
      contextWindowUsed: sql<number | null>`NULL`.as("contextWindowUsed"),
      contextWindowSize: sql<number | null>`NULL`.as("contextWindowSize"),
      costAmount: sql<number | null>`NULL`.as("costAmount"),
      costCurrency: sql<string | null>`NULL`.as("costCurrency"),
      usageSource: sql<string | null>`NULL`.as("usageSource"),
      reviewContextSummary: sql<string | null>`NULL`.as("reviewContextSummary"),
      sandboxTokenId: sql<string | null>`NULL`.as("sandboxTokenId"),
      createdAt: pushJobs.createdAt,
      updatedAt: pushJobs.updatedAt,
      sentAt: pushJobs.sentAt,
    })
    .from(pushJobs)
    .where(pushConditions.length > 0 ? and(...pushConditions) : undefined)
    .orderBy(desc(pushJobs.createdAt))
    .limit(limit);

  const taskRows = scope === "conversation" ? [] : await db
    .select({
      kind: sql<string>`'task'`.as("kind"),
      id: scheduledTaskRuns.taskKey,
      userId: scheduledTaskRuns.userId,
      instanceId: scheduledTaskRuns.instanceId,
      channel: sql<string | null>`NULL`.as("channel"),
      mode: scheduledTaskRuns.taskType,
      status: scheduledTaskRuns.status,
      conversationId: sql<string | null>`NULL`.as("conversationId"),
      messageId: sql<string | null>`NULL`.as("messageId"),
      userText: scheduledTaskRuns.taskKey,
      promptText: sql<string | null>`NULL`.as("promptText"),
      replyTextRaw: sql<string | null>`NULL`.as("replyTextRaw"),
      replyTextSanitized: sql<string | null>`NULL`.as("replyTextSanitized"),
      errorMessage: scheduledTaskRuns.errorMessage,
      elapsedMs: sql<number | null>`NULL`.as("elapsedMs"),
      inputTokens: sql<number | null>`NULL`.as("inputTokens"),
      outputTokens: sql<number | null>`NULL`.as("outputTokens"),
      thoughtTokens: sql<number | null>`NULL`.as("thoughtTokens"),
      cachedReadTokens: sql<number | null>`NULL`.as("cachedReadTokens"),
      cachedWriteTokens: sql<number | null>`NULL`.as("cachedWriteTokens"),
      totalTokens: sql<number | null>`NULL`.as("totalTokens"),
      contextWindowUsed: sql<number | null>`NULL`.as("contextWindowUsed"),
      contextWindowSize: sql<number | null>`NULL`.as("contextWindowSize"),
      costAmount: sql<number | null>`NULL`.as("costAmount"),
      costCurrency: sql<string | null>`NULL`.as("costCurrency"),
      usageSource: sql<string | null>`NULL`.as("usageSource"),
      reviewContextSummary: sql<string | null>`NULL`.as("reviewContextSummary"),
      sandboxTokenId: sql<string | null>`NULL`.as("sandboxTokenId"),
      createdAt: scheduledTaskRuns.createdAt,
      finishedAt: scheduledTaskRuns.finishedAt,
      pushJobId: scheduledTaskRuns.pushJobId,
    })
    .from(scheduledTaskRuns)
    .where(taskConditions.length > 0 ? and(...taskConditions) : undefined)
    .orderBy(desc(scheduledTaskRuns.createdAt))
    .limit(limit);

  const combined = [
    ...(scope === "push" ? [] : traceRows),
    ...pushRows,
    ...(scope === "push" ? traceRows : []),
    ...taskRows,
  ]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);

  if (scope === "push") {
    return { items: aggregatePushRuns({ traceRows, pushRows, taskRows, limit }), limit, scope };
  }

  return { items: combined, limit, scope };
}
export async function loadTraceCoverage(input: { userId?: string; instanceId?: string; days?: number }) {
  const days = Math.max(1, Math.min(Number(input.days || 30), 365));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const conditions = [gte(agentTraces.createdAt, since)];
  if (input.userId) conditions.push(eq(agentTraces.userId, input.userId));
  if (input.instanceId) conditions.push(eq(agentTraces.instanceId, input.instanceId));
  const rows = await db.select({
    status: agentTraces.status,
    traceId: agentTraces.traceId,
    model: agentTraces.agentModel,
    backend: agentTraces.agentBackend,
    channel: agentTraces.channel,
    mode: agentTraces.mode,
    runId: agentTraces.runId,
    taskId: agentTraces.taskId,
    toolCalls: agentTraces.toolCalls,
  }).from(agentTraces).where(and(...conditions));
  const completed = rows.filter((row) => row.status === "success" || row.status === "error" || row.status === "timeout");
  const countMissing = (items: typeof completed, selector: (row: typeof rows[number]) => unknown) => items.filter((row) => !selector(row)).length;
  const scheduled = completed.filter((row) => row.channel === "scheduler" || row.mode.startsWith("scheduled-"));
  const automation = completed.filter((row) => row.mode.includes("automation"));
  return {
    days,
    since,
    total: rows.length,
    completed: completed.length,
    missing: {
      traceId: countMissing(completed, (row) => row.traceId),
      model: countMissing(completed, (row) => row.model && row.backend),
      runId: countMissing(scheduled, (row) => row.runId),
      taskId: countMissing(automation, (row) => row.taskId),
    },
    eligible: { runId: scheduled.length, taskId: automation.length },
    toolCallCoverage: completed.length === 0 ? null : completed.filter((row) => row.toolCalls !== null).length / completed.length,
  };
}

// 总览条「今天有没有事」：近 N 天各审计面的异常计数（与时间线 status 过滤同一套口径）。
export async function loadAuditHealth(input: { days?: number }) {
  const days = Math.max(1, Math.min(Number(input.days || 7), 90));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const num = (value: unknown) => Number(value ?? 0);
  const [traceRow] = await db.select({
    total: count(),
    error: sql<number>`coalesce(sum(case when ${agentTraces.status} = 'error' then 1 else 0 end), 0)`,
    timeout: sql<number>`coalesce(sum(case when ${agentTraces.status} = 'timeout' then 1 else 0 end), 0)`,
  }).from(agentTraces).where(gte(agentTraces.createdAt, since));
  const [pushRow] = await db.select({
    total: count(),
    failed: sql<number>`coalesce(sum(case when ${pushJobs.status} = 'failed' then 1 else 0 end), 0)`,
    dead: sql<number>`coalesce(sum(case when ${pushJobs.status} = 'dead' then 1 else 0 end), 0)`,
    expired: sql<number>`coalesce(sum(case when ${pushJobs.status} = 'expired' then 1 else 0 end), 0)`,
  }).from(pushJobs).where(gte(pushJobs.createdAt, since));
  const [automationRow] = await db.select({
    total: count(),
    failed: sql<number>`coalesce(sum(case when ${automationTaskRuns.status} = 'failed' then 1 else 0 end), 0)`,
    retryableFailures: sql<number>`coalesce(sum(case when ${automationTaskRuns.status} = 'failed' and ${automationTaskRuns.retryable} = 1 then 1 else 0 end), 0)`,
  }).from(automationTaskRuns).where(gte(automationTaskRuns.createdAt, since));
  const [opsRow] = await db.select({
    total: count(),
    denied: sql<number>`coalesce(sum(case when ${sandboxAuditLogs.status} = 'denied' then 1 else 0 end), 0)`,
    error: sql<number>`coalesce(sum(case when ${sandboxAuditLogs.status} = 'error' then 1 else 0 end), 0)`,
  }).from(sandboxAuditLogs).where(gte(sandboxAuditLogs.createdAt, since));
  return {
    days,
    since,
    traces: { total: num(traceRow?.total), error: num(traceRow?.error), timeout: num(traceRow?.timeout) },
    pushes: { total: num(pushRow?.total), failed: num(pushRow?.failed), dead: num(pushRow?.dead), expired: num(pushRow?.expired) },
    automationRuns: { total: num(automationRow?.total), failed: num(automationRow?.failed), retryableFailures: num(automationRow?.retryableFailures) },
    serviceOps: { total: num(opsRow?.total), denied: num(opsRow?.denied), error: num(opsRow?.error) },
  };
}
export async function loadRuleAlertAudit(input: { userId?: string; instanceId?: string; limit?: number }) {
  const limit = Math.max(1, Math.min(Number(input.limit || 40), 120));
  const taskConditions = [eq(scheduledTaskRuns.taskType, "rule-alert-check")];
  const eventConditions = [];
  const ruleConditions = [];
  if (input.userId) {
    taskConditions.push(eq(scheduledTaskRuns.userId, input.userId));
    eventConditions.push(eq(alertEvents.userId, input.userId));
    ruleConditions.push(eq(alertRules.userId, input.userId));
  }
  if (input.instanceId) {
    taskConditions.push(eq(scheduledTaskRuns.instanceId, input.instanceId));
    eventConditions.push(eq(alertEvents.instanceId, input.instanceId));
    ruleConditions.push(eq(alertRules.instanceId, input.instanceId));
  }

  const [taskRows, eventRows, ruleRows, intervalMinutes] = await Promise.all([
    db
      .select()
      .from(scheduledTaskRuns)
      .where(and(...taskConditions))
      .orderBy(desc(scheduledTaskRuns.createdAt))
      .limit(limit),
    db
      .select()
      .from(alertEvents)
      .where(eventConditions.length > 0 ? and(...eventConditions) : undefined)
      .orderBy(desc(alertEvents.createdAt))
      .limit(limit),
    db
      .select()
      .from(alertRules)
      .where(ruleConditions.length > 0 ? and(...ruleConditions) : undefined)
      .orderBy(desc(alertRules.updatedAt))
      .limit(200),
    getAlertInterval(),
  ]);

  const latestTask = taskRows[0] || null;
  const latestEvent = eventRows[0] || null;
  const today = beijingDateKey();
  // scheduledFor 混有 dateKey 与完整 ISO 两种格式，统一归到北京日历日再比较。
  const todayTasks = taskRows.filter((item) => beijingDayOf(String(item.scheduledFor || item.createdAt)) === today);
  const todayEvents = eventRows.filter((item) => item.eventDate === today);

  return {
    intervalMinutes,
    summary: {
      enabledRules: ruleRows.filter((item) => item.enabled).length,
      rules: ruleRows.length,
      latestRunAt: latestTask?.createdAt || null,
      latestRunStatus: latestTask?.status || null,
      latestEventAt: latestEvent?.createdAt || null,
      todayRuns: todayTasks.length,
      todayHits: todayEvents.length,
      todayErrors: todayTasks.filter((item) => item.status === "error").length,
    },
    tasks: taskRows,
    events: eventRows,
    rules: ruleRows,
    limit,
  };
}

type PushJobRow = typeof pushJobs.$inferSelect;
type ScheduledTaskRunRow = typeof scheduledTaskRuns.$inferSelect;

/**
 * 推送时间线聚合读到的行：只列聚合函数真正读取的列，类型取自 loadAuditTimeline 对应查询，
 * 改名列按查询里的别名写；查询多选的列靠结构类型兼容。
 */
type PushRunTraceRow = Pick<typeof agentTraces.$inferSelect,
  "id" | "runId" | "userId" | "instanceId" | "channel" | "mode" | "status" | "conversationId" | "messageId" | "userText"
  | "promptText" | "replyTextRaw" | "replyTextSanitized" | "errorMessage" | "elapsedMs" | "inputTokens" | "outputTokens"
  | "thoughtTokens" | "cachedReadTokens" | "cachedWriteTokens" | "totalTokens" | "contextWindowUsed" | "contextWindowSize"
  | "costAmount" | "costCurrency" | "usageSource" | "reviewContextSummary" | "sandboxTokenId" | "createdAt">;
type PushRunPushJobRow = Pick<PushJobRow, "id" | "userId" | "instanceId" | "channel" | "status" | "createdAt"> & {
  mode: PushJobRow["source"];
  userText: PushJobRow["message"];
  errorMessage: PushJobRow["lastError"];
  // push 查询没有选出 origin_run_id，聚合里读到的恒为 undefined。
  originRunId?: undefined;
};
type PushRunTaskRow = Pick<ScheduledTaskRunRow, "userId" | "instanceId" | "status" | "errorMessage" | "finishedAt" | "pushJobId" | "createdAt"> & {
  id: ScheduledTaskRunRow["taskKey"];
  mode: ScheduledTaskRunRow["taskType"];
  userText: ScheduledTaskRunRow["taskKey"];
  // task 查询把 task_key 选成了 id，聚合里按 taskKey 读到的恒为 undefined。
  taskKey?: undefined;
};

function aggregatePushRuns(input: { traceRows: PushRunTraceRow[]; pushRows: PushRunPushJobRow[]; taskRows: PushRunTaskRow[]; limit: number }) {
  const traces = [...input.traceRows];
  const pushes = [...input.pushRows];
  const pushById = new Map(pushes.map((item) => [item.id, item]));
  const tracesByRunId = new Map<string, PushRunTraceRow>();
  for (const trace of traces) {
    if (trace.runId && !tracesByRunId.has(String(trace.runId))) tracesByRunId.set(String(trace.runId), trace);
  }
  const usedTraceIds = new Set<string>();
  const usedPushIds = new Set<string>();

  const runs = input.taskRows.map((task) => {
    // Explicit correlation first (trace.runId === taskKey, WP3); time proximity
    // is a display-only fallback for legacy rows and is flagged as such so it
    // is never mistaken for governance evidence.
    let traceLink: "run_id" | "time_proximity" | "none" = "none";
    let trace: PushRunTraceRow | null | undefined = task.taskKey ? tracesByRunId.get(String(task.taskKey)) : undefined;
    if (trace) {
      traceLink = "run_id";
    } else {
      trace = nearestTrace(task.finishedAt || task.createdAt, traces, usedTraceIds);
      if (trace) traceLink = "time_proximity";
    }
    if (trace) usedTraceIds.add(String(trace.id));
    const push = task.pushJobId ? pushById.get(task.pushJobId) : null;
    if (push) usedPushIds.add(String(push.id));
    return buildPushRun({ task, trace, push, traceLink });
  });

  for (const trace of traces) {
    if (usedTraceIds.has(String(trace.id))) continue;
    // Explicit first: a push whose originRunId equals this trace's runId.
    // runId 为空串时 && 会把空串本身当作结果、跳过 ?? 兜底；聚合只认「命中的行或 null」。
    const push = ((trace.runId && pushes.find((item) => String(item.originRunId || "") === String(trace.runId) && !usedPushIds.has(String(item.id))))
      ?? nearestPush(trace.createdAt, pushes, usedPushIds)) as PushRunPushJobRow | null;
    if (push) usedPushIds.add(String(push.id));
    runs.push(buildPushRun({ trace, push, traceLink: trace ? "none" : "none" }));
  }

  for (const push of pushes) {
    if (usedPushIds.has(String(push.id))) continue;
    runs.push(buildPushRun({ push }));
  }

  return runs
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, input.limit);
}

function buildPushRun(input: { task?: PushRunTaskRow; trace?: PushRunTraceRow | null; push?: PushRunPushJobRow | null; traceLink?: "run_id" | "time_proximity" | "none" }) {
  const { task, trace, push } = input;
  const status = push?.status || task?.status || trace?.status || "unknown";
  return {
    kind: "push_run",
    id: task?.id || trace?.id || push?.id,
    userId: task?.userId || trace?.userId || push?.userId,
    instanceId: task?.instanceId || trace?.instanceId || push?.instanceId,
    channel: push?.channel || trace?.channel || null,
    mode: task?.mode || trace?.mode || push?.mode || null,
    status,
    // "run_id" = explicit ID correlation (governance-grade);
    // "time_proximity" = legacy display-only guess for rows without runId;
    // "none" = unlinked (or trace-first rows where the link key differs).
    traceLink: input.traceLink ?? "none",
    conversationId: trace?.conversationId || null,
    messageId: trace?.messageId || null,
    userText: trace?.userText || task?.userText || push?.userText || null,
    promptText: trace?.promptText || null,
    replyTextRaw: trace?.replyTextRaw || null,
    replyTextSanitized: trace?.replyTextSanitized || null,
    errorMessage: task?.errorMessage || trace?.errorMessage || push?.errorMessage || null,
    elapsedMs: trace?.elapsedMs || null,
    inputTokens: trace?.inputTokens || null,
    outputTokens: trace?.outputTokens || null,
    thoughtTokens: trace?.thoughtTokens || null,
    cachedReadTokens: trace?.cachedReadTokens || null,
    cachedWriteTokens: trace?.cachedWriteTokens || null,
    totalTokens: trace?.totalTokens || null,
    contextWindowUsed: trace?.contextWindowUsed || null,
    contextWindowSize: trace?.contextWindowSize || null,
    costAmount: trace?.costAmount || null,
    costCurrency: trace?.costCurrency || null,
    usageSource: trace?.usageSource || null,
    reviewContextSummary: trace?.reviewContextSummary || null,
    sandboxTokenId: trace?.sandboxTokenId || null,
    createdAt: task?.createdAt || trace?.createdAt || push?.createdAt,
    finishedAt: task?.finishedAt || null,
    pushJobId: task?.pushJobId || push?.id || null,
    task,
    trace,
    push,
  };
}

// Legacy display-only correlation: used solely for rows written before WP3
// added explicit runId linkage. Never treat a time-proximity match as
// governance evidence (WP3 ④).
function nearestTrace(anchor: string | null | undefined, traces: PushRunTraceRow[], used: Set<string>) {
  return nearestByTime(anchor, traces.filter((item) => !used.has(String(item.id))), 5 * 60 * 1000);
}

function nearestPush(anchor: string | null | undefined, pushes: PushRunPushJobRow[], used: Set<string>) {
  return nearestByTime(anchor, pushes.filter((item) => !used.has(String(item.id))), 5 * 1000);
}

function nearestByTime<Row extends { id: string | number; createdAt: string }>(anchor: string | null | undefined, items: Row[], maxDeltaMs: number) {
  const time = Date.parse(String(anchor || ""));
  if (!Number.isFinite(time)) return null;
  let best: Row | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const itemTime = Date.parse(String(item.createdAt || ""));
    if (!Number.isFinite(itemTime)) continue;
    const delta = Math.abs(itemTime - time);
    if (delta < bestDelta && delta <= maxDeltaMs) {
      best = item;
      bestDelta = delta;
    }
  }
  return best;
}
export function traceIsSuccessful(row: { status: string; elapsedMs: number | null }) {
  return row.status !== "error" &&
    row.status !== "failed" &&
    row.status !== "timeout" &&
    row.status !== "pending" &&
    row.status !== "claimed" &&
    row.status !== "running" &&
    row.status !== "skipped" &&
    !(typeof row.elapsedMs === "number" && row.elapsedMs >= 30_000);
}
export function repeatedConfirmationCount(rows: Array<{ userText?: string | null; createdAt: string }>) {
  const confirmations = rows
    .filter((row) => /^(确认|确认完成|确认默认时间)$/.test(String(row.userText || "").trim()))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let count = 0;
  let previous: number | undefined;
  for (const row of confirmations) {
    const current = Date.parse(row.createdAt);
    if (previous !== undefined && Number.isFinite(previous) && Number.isFinite(current) && current - previous <= 24 * 60 * 60 * 1000) count += 1;
    previous = current;
  }
  return count;
}
