import { randomUUID } from "node:crypto";
import { sqlite } from "../../db/index.js";
import { isAshareTradingDay } from "../../lib/market-calendar.js";
import type { AutomationTaskStatus, AutomationScope, AutomationSchedule, AutomationTaskRecord, AutomationTaskLookup } from "./types.js";
import { AutomationTaskError } from "./types.js";
import { assertAutomationScope, normalizeTaskId, sanitizeDetails, nowIso } from "./common.js";
import { taskRecordFromRow, requireTaskRow, requireRevisionForTask, normalizeAutomationSchedule, parseScheduleJson } from "./rows.js";

export 
 async function requireAutomationTask(input: AutomationTaskLookup): Promise<AutomationTaskRecord> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const row = requireTaskRow(taskId, scope);
  return taskRecordFromRow(row, scope);
}

/** Return the next wall-clock occurrence in the task's declared timezone. */
export function nextAutomationRunAt(schedule: AutomationSchedule | Record<string, unknown>, from = new Date()): string {
  const normalized = normalizeAutomationSchedule(schedule);
  const start = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  // Monthly needs a horizon beyond one month; everything else fits in 8 days.
  const horizonMinutes = normalized.frequency === "monthly" ? 40 * 24 * 60 : 8 * 24 * 60;
  const triggerTimes = new Set([normalized.time, ...(normalized.windows ?? [])]);
  // Constructing an Intl.DateTimeFormat is expensive; the timezone never
  // changes inside the scan, so build the formatter once outside the loop.
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: normalized.timezone,
    weekday: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  for (let index = 0; index <= horizonMinutes; index += 1) {
    const candidate = new Date(start + index * 60_000);
    const parts = formatter.formatToParts(candidate);
    const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(values.weekday));
    if (!triggerTimes.has(`${values.hour}:${values.minute}`)) continue;
    if ((normalized.frequency === "trading_days" || normalized.frequency === "weekdays") && !isAshareTradingDay(candidate)) continue;
    if (normalized.frequency === "weekly" && !normalized.weekdays?.includes(weekday)) continue;
    if (normalized.frequency === "monthly" && Number(values.day) !== normalized.monthlyDay) continue;
    return candidate.toISOString();
  }
  throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "no occurrence in the schedule horizon");
}
export 

async function setAutomationTaskStatus(input: AutomationTaskLookup & { expectedRevision?: number }, status: AutomationTaskStatus, correlationId?: string): Promise<AutomationTaskRecord> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const task = requireTaskRow(taskId, scope);
  if (input.expectedRevision !== undefined && input.expectedRevision !== task.currentRevision) {
    throw new AutomationTaskError("AUTOMATION_REVISION_CONFLICT", String(input.expectedRevision));
  }
  if (status === "active" && task.status === "needs_attention") {
    throw new AutomationTaskError("AUTOMATION_TASK_NEEDS_ATTENTION", taskId);
  }
  if (task.status === "deleted") throw new AutomationTaskError("AUTOMATION_TASK_DELETED", taskId);
  if (status !== "archived" && task.status === "archived") throw new AutomationTaskError("AUTOMATION_TASK_ARCHIVED", taskId);
  if (status === "archived" && task.status === "archived") return requireAutomationTask({ ...scope, taskId });
  const now = nowIso();
  const revision = requireRevisionForTask(task, scope);
  const nextRunAt = status === "active" ? nextAutomationRunAt(parseScheduleJson(revision.scheduleJson), new Date(now)) : null;
  const transaction = sqlite.transaction(() => {
    sqlite.prepare(`
      UPDATE automation_tasks SET status = ?, next_run_at = ?, consecutive_failures = CASE WHEN ? = 'active' THEN 0 ELSE consecutive_failures END, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(status, nextRunAt, status, now, taskId, scope.userId, scope.projectId, scope.instanceId);
    insertAuditRow({
      taskId,
      revisionId: task.currentRevisionId,
      scope,
      action: status === "active" ? "task.activated" : status === "archived" ? "task.archived" : "task.paused",
      status: "success",
      details: { revision: task.currentRevision, status, nextRunAt, ...(correlationId ? { correlationId } : {}) },
      createdAt: now,
    });
  });
  transaction();
  return requireAutomationTask({ ...scope, taskId });
}
export 

function hasRunningAutomationTaskRun(taskId: string, scope: AutomationScope): boolean {
  const row = sqlite.prepare(`
    SELECT run_id
    FROM automation_task_runs
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
    LIMIT 1
  `).get(taskId, scope.userId, scope.projectId, scope.instanceId) as { run_id?: string } | undefined;
  return Boolean(row?.run_id);
}
export 

function insertAuditRow(input: {
  taskId: string;
  revisionId?: string | null;
  runId?: string | null;
  assetId?: string | null;
  scope: AutomationScope;
  action: string;
  status: string;
  details?: Record<string, unknown>;
  createdAt: string;
}): void {
  sqlite.prepare(`
    INSERT INTO automation_task_audit_logs (
      audit_id, task_id, revision_id, run_id, asset_id, user_id, project_id, instance_id,
      action, status, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `ataudit_${randomUUID()}`,
    input.taskId,
    input.revisionId ?? null,
    input.runId ?? null,
    input.assetId ?? null,
    input.scope.userId,
    input.scope.projectId,
    input.scope.instanceId,
    input.action,
    input.status,
    JSON.stringify(sanitizeDetails(input.details)),
    input.createdAt,
  );
}
