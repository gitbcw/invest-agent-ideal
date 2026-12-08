import { sqlite } from "../../db/index.js";
import type { AutomationTaskAuditRecord, DbAuditRow } from "./rows.js";
import { auditRecordFromRow, requireTaskRow } from "./rows.js";
import type { AutomationTaskLookup } from "./types.js";
import { assertAutomationScope, normalizeTaskId } from "./common.js";

export async function listAutomationTaskAuditLogs(input: AutomationTaskLookup): Promise<AutomationTaskAuditRecord[]> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  requireTaskRow(taskId, scope);
  const rows = sqlite.prepare(`
    SELECT
      audit_id AS auditId, task_id AS taskId, revision_id AS revisionId, run_id AS runId,
      asset_id AS assetId, user_id AS userId, project_id AS projectId, instance_id AS instanceId,
      action, status, details_json AS detailsJson, created_at AS createdAt
    FROM automation_task_audit_logs
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    ORDER BY created_at DESC, audit_id DESC
  `).all(taskId, scope.userId, scope.projectId, scope.instanceId) as Array<DbAuditRow>;
  return rows.map(auditRecordFromRow);
}
