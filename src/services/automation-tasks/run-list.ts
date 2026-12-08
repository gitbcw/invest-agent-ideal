import { sqlite } from "../../db/index.js";
import type { AutomationTaskRunOrigin, AutomationTaskRunStatus, AutomationScope, AutomationTaskSummary, AutomationTaskRunRecord, AutomationTaskRunLookup } from "./types.js";
import { AutomationTaskError } from "./types.js";
import type { DbRunRow } from "./rows.js";
import { RUN_SELECT, runRecordFromRow, requireTaskRow, assertRowScope, parseRunOrigin, parseRunStatus } from "./rows.js";
import { assertAutomationScope, normalizeTaskId, normalizeOpaqueId } from "./common.js";

 interface AutomationTaskRunListInput extends AutomationScope {
  taskId?: string;
  query?: string;
  statuses?: AutomationTaskRunStatus[];
  origins?: AutomationTaskRunOrigin[];
  deliveryStatuses?: string[];
  hasOutput?: boolean;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

 interface AutomationRunSummary extends AutomationTaskRunRecord {
  taskName: string;
}
export 

function latestRunsByTask(scope: AutomationScope): Map<string, NonNullable<AutomationTaskSummary["latestRun"]>> {
  // automation_task_runs grows without bound, so the summary path must not
  // scan every run (with RUN_SELECT's correlated subqueries) to find one row
  // per task. The window ranks runs with the same created_at DESC, run_id DESC
  // tiebreak the old full-scan loop used.
  const rows = sqlite.prepare(`
    SELECT r.task_id AS taskId, r.run_id AS runId, r.origin, r.status,
           r.finished_at AS finishedAt, r.result_summary AS resultSummary,
           r.error_message AS errorMessage, r.attempt
    FROM (
      SELECT task_id, run_id, origin, status, finished_at, result_summary, error_message, attempt,
             ROW_NUMBER() OVER (PARTITION BY task_id ORDER BY created_at DESC, run_id DESC) AS rn
      FROM automation_task_runs
      WHERE user_id = ? AND project_id = ? AND instance_id = ?
    ) r
    WHERE r.rn = 1
  `).all(scope.userId, scope.projectId, scope.instanceId) as Array<{
    taskId: string;
    runId: string;
    origin: string;
    status: string;
    finishedAt: string | null;
    resultSummary: string | null;
    errorMessage: string | null;
    attempt: number | null;
  }>;
  const latest = new Map<string, NonNullable<AutomationTaskSummary["latestRun"]>>();
  for (const row of rows) {
    latest.set(row.taskId, {
      runId: row.runId,
      status: parseRunStatus(row.status),
      origin: parseRunOrigin(row.origin),
      finishedAt: row.finishedAt,
      resultSummary: row.resultSummary,
      errorMessage: row.errorMessage,
      attempt: row.attempt !== null && Number.isInteger(row.attempt) && row.attempt > 0 ? row.attempt : 1,
    });
  }
  return latest;
}
export 

function normalizeListLimit(value: number | undefined): number {
  return Math.min(Math.max(Math.trunc(value ?? 50), 1), 100);
}

function encodeRunCursor(run: AutomationTaskRunRecord): string {
  return Buffer.from(JSON.stringify({ createdAt: run.createdAt, attempt: run.attempt, runId: run.runId }), "utf8").toString("base64url");
}

function decodeRunCursor(value: string | undefined): { createdAt: string; attempt: number; runId: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { createdAt?: unknown; attempt?: unknown; runId?: unknown };
    if (typeof parsed.createdAt === "string" && typeof parsed.runId === "string" && parsed.runId.length > 0) {
      const attempt = Number.isInteger(parsed.attempt) && Number(parsed.attempt) > 0 ? Number(parsed.attempt) : 1;
      return { createdAt: parsed.createdAt, attempt, runId: parsed.runId };
    }
  } catch {
    // Fall through to the stable public error below.
  }
  throw new AutomationTaskError("AUTOMATION_INVALID_CURSOR", "cursor");
}

export async function listAutomationTaskRuns(input: AutomationTaskRunListInput): Promise<AutomationRunSummary[]> {
  return (await listAutomationTaskRunsPage(input)).items;
}

export async function listAutomationTaskRunsPage(input: AutomationTaskRunListInput): Promise<{ items: AutomationRunSummary[]; nextCursor?: string }> {
  const scope = assertAutomationScope(input);
  const where = ["automation_task_runs.user_id = ?", "automation_task_runs.project_id = ?", "automation_task_runs.instance_id = ?"];
  const params: unknown[] = [scope.userId, scope.projectId, scope.instanceId];
  if (input.taskId) {
    const taskId = normalizeTaskId(input.taskId);
    requireTaskRow(taskId, scope);
    where.push("automation_task_runs.task_id = ?");
    params.push(taskId);
  }
  if (input.query?.trim()) {
    const like = `%${input.query.trim()}%`;
    where.push("(revision.name LIKE ? OR COALESCE(automation_task_runs.result_summary, '') LIKE ? OR COALESCE(automation_task_runs.error_message, '') LIKE ?)");
    params.push(like, like, like);
  }
  if (input.statuses?.length) {
    where.push(`automation_task_runs.status IN (${input.statuses.map(() => "?").join(",")})`);
    params.push(...input.statuses);
  }
  if (input.origins?.length) {
    where.push(`automation_task_runs.origin IN (${input.origins.map(() => "?").join(",")})`);
    params.push(...input.origins);
  }
  if (input.deliveryStatuses?.length) {
    where.push(`automation_task_runs.delivery_status IN (${input.deliveryStatuses.map(() => "?").join(",")})`);
    params.push(...input.deliveryStatuses);
  }
  if (input.hasOutput !== undefined) {
    where.push(input.hasOutput ? "automation_task_runs.output_asset_id IS NOT NULL" : "automation_task_runs.output_asset_id IS NULL");
  }
  if (input.from) {
    where.push("automation_task_runs.created_at >= ?");
    params.push(input.from);
  }
  if (input.to) {
    where.push("automation_task_runs.created_at < ?");
    params.push(input.to);
  }
  const cursor = decodeRunCursor(input.cursor);
  if (cursor) {
    where.push("(automation_task_runs.created_at < ? OR (automation_task_runs.created_at = ? AND (automation_task_runs.attempt < ? OR (automation_task_runs.attempt = ? AND automation_task_runs.run_id < ?))))");
    params.push(cursor.createdAt, cursor.createdAt, cursor.attempt, cursor.attempt, cursor.runId);
  }
  const limit = normalizeListLimit(input.limit);
  const rows = sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    JOIN automation_task_revisions revision ON revision.revision_id = automation_task_runs.revision_id
    WHERE ${where.join(" AND ")}
    ORDER BY automation_task_runs.created_at DESC, automation_task_runs.attempt DESC, automation_task_runs.run_id DESC
    LIMIT ?
  `).all(...params, limit + 1) as DbRunRow[];
  const items = rows.slice(0, limit).map((row) => {
    const run = runRecordFromRow(row);
    return { ...run, taskName: run.taskName ?? "定时任务" };
  });
  const last = items.at(-1);
  return { items, ...(rows.length > limit && last ? { nextCursor: encodeRunCursor(last) } : {}) };
}

export async function getAutomationTaskRun(input: AutomationTaskRunLookup): Promise<AutomationTaskRunRecord | null> {
  const scope = assertAutomationScope(input);
  const runId = normalizeOpaqueId(input.runId, "runId");
  const row = sqlite.prepare(`SELECT ${RUN_SELECT} FROM automation_task_runs WHERE run_id = ?`).get(runId) as DbRunRow | undefined;
  if (!row) return null;
  assertRowScope(row, scope);
  return runRecordFromRow(row);
}
