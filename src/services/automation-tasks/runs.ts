import { sqlite } from "../../db/index.js";
import type { AutomationTaskRunStatus, AutomationTaskRunRecord, AutomationTaskRunLookup, FinishAutomationTaskRunInput } from "./types.js";
import { AutomationTaskError } from "./types.js";
import type { AutomationTaskRunLeaseInput } from "./run-lease.js";
import { recordExecutionOutcomeQuietly } from "./run-lease.js";
import { assertAutomationScope, normalizeOpaqueId, normalizeErrorCategory, defaultRetryable, clipNullable, nowIso } from "./common.js";
import { nextAutomationRunAt, insertAuditRow } from "./status.js";
import { runRecordFromRow, requireTaskRow, requireRevisionById, requireRunRow, parseScheduleJson } from "./rows.js";

 interface AutomationTaskRunBindingInput extends AutomationTaskRunLeaseInput {
  inputs: Array<{ assetId: string; versionId: string; fileName?: string }>;
  outputAssetId?: string | null;
  outputVersionId?: string | null;
}

 interface AutomationTaskRunDeliveryInput extends AutomationTaskRunLookup {
  status: NonNullable<AutomationTaskRunRecord["deliveryStatus"]>;
  pushJobId?: string | null;
}

export async function bindAutomationTaskRunAssets(input: AutomationTaskRunBindingInput): Promise<AutomationTaskRunRecord> {
  const scope = assertAutomationScope(input);
  const runId = normalizeOpaqueId(input.runId, "runId");
  const inputs = input.inputs.map((item) => ({
    assetId: normalizeOpaqueId(item.assetId, "assetId"),
    versionId: normalizeOpaqueId(item.versionId, "versionId"),
    ...(item.fileName ? { fileName: String(item.fileName).slice(0, 255) } : {}),
  }));
  const now = nowIso();
  const result = sqlite.prepare(`
    UPDATE automation_task_runs
    SET input_asset_id = ?, input_versions_json = ?, output_asset_id = ?, output_version_id = ?, updated_at = ?
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
      AND lease_token = ? AND lease_expires_at > ?
  `).run(
    inputs[0]?.assetId ?? null, JSON.stringify(inputs), input.outputAssetId ?? null, input.outputVersionId ?? null,
    now, runId, scope.userId, scope.projectId, scope.instanceId, input.leaseToken ?? null, now,
  );
  if (result.changes !== 1) throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", runId);
  return runRecordFromRow(requireRunRow(runId, scope));
}

export async function updateAutomationTaskRunDelivery(input: AutomationTaskRunDeliveryInput): Promise<AutomationTaskRunRecord> {
  const scope = assertAutomationScope(input);
  const runId = normalizeOpaqueId(input.runId, "runId");
  if (!["not_requested", "pending", "sent", "suppressed", "failed"].includes(input.status)) {
    throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", input.status);
  }
  sqlite.prepare(`
    UPDATE automation_task_runs SET delivery_status = ?, push_job_id = COALESCE(?, push_job_id), updated_at = ?
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
  `).run(input.status, input.pushJobId ?? null, nowIso(), runId, scope.userId, scope.projectId, scope.instanceId);
  return runRecordFromRow(requireRunRow(runId, scope));
}

/**
 * Complete a run while an outer SQLite transaction is already open. Generic
 * asset output commits use this hook so the version head and run terminal
 * state cannot become visible independently.
 */

export function finalizeAutomationTaskRunInTransaction(input: FinishAutomationTaskRunInput): AutomationTaskRunRecord {
  const scope = assertAutomationScope(input);
  const runId = normalizeOpaqueId(input.runId, "runId");
  if (!["succeeded", "failed", "skipped", "cancelled"].includes(input.status)) {
    throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", String(input.status));
  }
  const existing = requireRunRow(runId, scope);
  if (existing.status !== "running") {
    if (existing.status === input.status) return runRecordFromRow(existing);
    throw new AutomationTaskError("AUTOMATION_RUN_ALREADY_FINISHED", runId);
  }
  const now = nowIso();
  const resultSummary = clipNullable(input.resultSummary, 4_000);
  const errorMessage = clipNullable(input.errorMessage, 1_200);
  const traceId = clipNullable(input.traceId, 300);
  const outputChecksum = clipNullable(input.outputChecksum, 128);
  const expired = existing.executionDeadlineAt !== null && Date.parse(existing.executionDeadlineAt) <= Date.parse(now);
  const finalStatus: Exclude<AutomationTaskRunStatus, "running"> = expired ? "failed" : input.status;
  const errorCategory = expired
    ? "expired"
    : normalizeErrorCategory(input.errorCategory, finalStatus);
  const retryable = expired ? false : (input.retryable ?? defaultRetryable(errorCategory, finalStatus));
  const finalErrorMessage = expired
    ? (errorMessage || "AUTOMATION_RUN_EXECUTION_DEADLINE_EXCEEDED")
    : errorMessage;
  const task = requireTaskRow(existing.taskId, scope);
  const revision = requireRevisionById(existing.revisionId, scope, existing.taskId);
  const committedOutput = finalStatus === "succeeded";
  if (committedOutput && input.outputAssetId) {
    const output = sqlite.prepare(`SELECT asset_id FROM user_assets WHERE asset_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?`).get(input.outputAssetId, scope.userId, scope.projectId, scope.instanceId);
    if (!output) throw new AutomationTaskError("AUTOMATION_SCOPE_MISMATCH", input.outputAssetId);
  }
  const leaseToken = input.leaseToken ?? existing.leaseToken;
  const updated = sqlite.prepare(`
    UPDATE automation_task_runs
    SET status = ?, finished_at = ?, output_asset_id = ?, output_checksum = ?,
        output_version_id = ?, result_summary = ?, error_message = ?, error_category = ?, retryable = ?, trace_id = ?, lease_expires_at = NULL, updated_at = ?
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
      AND EXISTS (
        SELECT 1 FROM automation_tasks t
        WHERE t.task_id = ? AND t.user_id = ? AND t.project_id = ? AND t.instance_id = ?
          AND t.active_run_id = ?
          AND t.active_run_lease_expires_at > ?
          AND (? IS NULL OR t.active_run_lease_token = ?)
      )
  `).run(
    finalStatus, now, committedOutput ? (input.outputAssetId ?? null) : null, committedOutput ? outputChecksum : null, committedOutput ? (input.outputVersionId ?? null) : null,
    resultSummary, finalErrorMessage, errorCategory, retryable === null ? null : (retryable ? 1 : 0), traceId, now, runId, scope.userId, scope.projectId, scope.instanceId,
    existing.taskId, scope.userId, scope.projectId, scope.instanceId, runId, now, leaseToken, leaseToken,
  );
  if (updated.changes === 0) throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", runId);
  sqlite.prepare(`
    UPDATE automation_tasks
    SET active_run_id = NULL, active_run_lease_token = NULL,
        active_run_lease_expires_at = NULL, updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      AND active_run_id = ? AND (? IS NULL OR active_run_lease_token = ?)
  `).run(now, existing.taskId, scope.userId, scope.projectId, scope.instanceId, runId, leaseToken, leaseToken);
  insertAuditRow({
    taskId: existing.taskId, revisionId: existing.revisionId, runId, scope,
    action: "run.finished", status: "success",
    details: { runStatus: finalStatus, hasOutputAsset: Boolean(expired ? null : input.outputAssetId), attempt: existing.attempt, errorCategory, retryable },
    createdAt: now,
  });
  const schedule = parseScheduleJson(revision.scheduleJson);
  // Manual verification/recovery runs are observational with respect to the
  // scheduled cadence. They must not advance next_run_at or trip the
  // consecutive-failure circuit breaker for future scheduled executions.
  if (existing.origin !== "scheduled") {
    return runRecordFromRow(requireRunRow(runId, scope));
  }
  if (finalStatus === "succeeded" || finalStatus === "skipped" || finalStatus === "cancelled") {
    const nextRunAt = task.status === "active" ? nextAutomationRunAt(schedule, new Date(now)) : task.nextRunAt;
    sqlite.prepare(`
      UPDATE automation_tasks SET next_run_at = ?, consecutive_failures = 0, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(nextRunAt ?? null, now, existing.taskId, scope.userId, scope.projectId, scope.instanceId);
  } else if (finalStatus === "failed") {
    const failures = Number(task.consecutiveFailures || 0) + 1;
    const needsAttention = failures >= 3;
    const nextRunAt = task.status === "active" && !needsAttention ? nextAutomationRunAt(schedule, new Date(now)) : null;
    sqlite.prepare(`
      UPDATE automation_tasks SET consecutive_failures = ?, status = CASE WHEN ? = 1 THEN 'needs_attention' ELSE status END,
        next_run_at = ?, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(failures, needsAttention ? 1 : 0, nextRunAt, now, existing.taskId, scope.userId, scope.projectId, scope.instanceId);
  }
  return runRecordFromRow(requireRunRow(runId, scope));
}

export async function finishAutomationTaskRun(input: FinishAutomationTaskRunInput): Promise<AutomationTaskRunRecord> {
  const run = sqlite.transaction(() => finalizeAutomationTaskRunInTransaction(input))();
  // T-479：scheduled 终态的失败首条/恢复通知。dynamic import 避免与
  // automation-notify → push-queue → weixin-delivery 的静态环；通知自身吞错，
  // 不反噬终态收口。
  const { notifyAutomationRunTerminalQuietly } = await import(".././automation-notify.js");
  await notifyAutomationRunTerminalQuietly({ scope: assertAutomationScope(input), taskId: run.taskId, runId: run.runId });
  await recordExecutionOutcomeQuietly(input, run);
  return run;
}
