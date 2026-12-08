import { sqlite } from "../../db/index.js";
import type { AutomationTaskRecord } from "./types.js";
import type { DbTaskRow, DbRunRow } from "./rows.js";
import { TASK_SELECT, RUN_SELECT, taskRecordFromRow } from "./rows.js";
import { reconcileScheduledAutomationTaskRunInTransaction } from "./run-lease.js";

/** Reconcile durable terminal scheduled runs before selecting due work. */
 async function reconcileScheduledAutomationTaskRuns(at = new Date(), limit = 100): Promise<number> {
  const now = at.toISOString();
  const rows = sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    JOIN automation_tasks
      ON automation_tasks.task_id = automation_task_runs.task_id
     AND automation_tasks.user_id = automation_task_runs.user_id
     AND automation_tasks.project_id = automation_task_runs.project_id
     AND automation_tasks.instance_id = automation_task_runs.instance_id
    WHERE automation_task_runs.origin = 'scheduled'
      AND automation_task_runs.status IN ('succeeded', 'failed', 'skipped', 'cancelled')
      AND automation_task_runs.scheduled_for IS NOT NULL
      AND automation_task_runs.scheduled_for <= ?
      AND (
        automation_tasks.status = 'needs_attention'
        OR automation_tasks.next_run_at = automation_task_runs.scheduled_for
      )
    ORDER BY automation_task_runs.scheduled_for ASC, automation_task_runs.finished_at ASC, automation_task_runs.run_id ASC
    LIMIT ?
  `).all(now, Math.min(Math.max(Math.trunc(limit), 1), 500)) as DbRunRow[];
  let reconciled = 0;
  const transaction = sqlite.transaction(() => {
    for (const row of rows) {
      if (reconcileScheduledAutomationTaskRunInTransaction(row, now)) reconciled += 1;
    }
  });
  transaction();
  return reconciled;
}

export async function listDueAutomationTasks(at = new Date(), limit = 100): Promise<AutomationTaskRecord[]> {
  await reconcileScheduledAutomationTaskRuns(at, limit);
  const rows = sqlite.prepare(`
    SELECT ${TASK_SELECT}
    FROM automation_tasks
    WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ?
    ORDER BY next_run_at ASC, task_id ASC
    LIMIT ?
  `).all(at.toISOString(), Math.min(Math.max(Math.trunc(limit), 1), 500)) as DbTaskRow[];
  return rows.map((row) => taskRecordFromRow(row, { userId: row.userId, projectId: row.projectId, instanceId: row.instanceId }));
}
