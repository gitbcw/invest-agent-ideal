import { randomUUID } from "node:crypto";
import { sqlite } from "../../db/index.js";
import { logger } from "../../lib/logger.js";
import type { AutomationScope, AutomationTaskRunRecord, ClaimAutomationTaskRunInput, ClaimAutomationTaskRunResult, ExpireStaleScheduledAutomationTaskRunInput, ExpireStaleScheduledAutomationTaskRunResult, FinishAutomationTaskRunInput } from "./types.js";
import { MAX_IDEMPOTENCY_KEY_LENGTH, AUTOMATION_RUN_LEASE_MS, LEASE_EXPIRY_RETRY_DELAY_MS, AutomationTaskError } from "./types.js";
import type { DbRunRow } from "./rows.js";
import { RUN_SELECT, selectRunByIdempotency, selectRunById, selectActiveRun, readTaskLock, tryAcquireTaskLock, clearTaskLock, assertRunIdempotencyCompatible, isLeaseExpired, parseOutputJson, runRecordFromRow, readTaskRow, requireTaskRow, requireRevisionForTask, requireRevisionById, requireRunRow, parseScheduleJson, assertRowScope } from "./rows.js";
import { assertAutomationScope, normalizeTaskId, normalizeOpaqueId, normalizeIdempotencyKey, normalizeExecutionDeadline, nowIso } from "./common.js";
import { nextAutomationRunAt, insertAuditRow } from "./status.js";

export 
 interface AutomationTaskRunLeaseInput extends AutomationScope {
  runId: string;
  leaseToken?: string | null;
}

/**
 * Assert that the caller still owns the persisted task execution lease.  The
 * runner uses this immediately before committing an output version and again
 * before finishing a run; after stale recovery the old run's token no longer
 * matches the task row and this guard deterministically rejects it.
 */

export async function assertAutomationTaskRunLease(input: AutomationTaskRunLeaseInput): Promise<AutomationTaskRunRecord> {
  const scope = assertAutomationScope(input);
  const runId = normalizeOpaqueId(input.runId, "runId");
  const row = requireRunRow(runId, scope);
  const nowMs = Date.parse(nowIso());
  assertAutomationTaskRunLeaseSync(row, scope, input.leaseToken, nowMs);
  if (row.executionDeadlineAt && Date.parse(row.executionDeadlineAt) <= nowMs) {
    throw new AutomationTaskError("AUTOMATION_RUN_EXECUTION_DEADLINE_EXCEEDED", runId);
  }
  return runRecordFromRow(row);
}

export async function claimAutomationTaskRun(input: ClaimAutomationTaskRunInput): Promise<ClaimAutomationTaskRunResult> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const task = requireTaskRow(taskId, scope);
  if (task.status === "deleted") throw new AutomationTaskError("AUTOMATION_TASK_DELETED", taskId);
  if (task.status === "archived") throw new AutomationTaskError("AUTOMATION_TASK_ARCHIVED", taskId);
  const origin = input.origin ?? "manual";
  if (origin !== "manual" && origin !== "scheduled") {
    throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", String(origin));
  }
  const revision = input.revisionId
    ? requireRevisionById(input.revisionId, scope, taskId)
    : requireRevisionForTask(task, scope);
  if (origin === "scheduled" && revision.revision !== task.currentRevision) {
    throw new AutomationTaskError("AUTOMATION_REVISION_CONFLICT", String(revision.revision));
  }
  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
  const scheduledFor = input.scheduledFor?.trim() || null;
  if (origin === "scheduled" && task.status !== "active") {
    // A terminal replay is still idempotent after a task enters
    // needs_attention/paused. It may reconcile a stale cursor, but it must
    // never create or activate a new scheduled run for that task.
    const existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (!existing || existing.status === "running") {
      throw new AutomationTaskError("AUTOMATION_TASK_NOT_ACTIVE", taskId);
    }
    assertRowScope(existing, scope);
    assertRunIdempotencyCompatible(existing, revision.revisionId, origin, scheduledFor, input.conversationId);
  }
  const now = nowIso();
  const nowMs = Date.parse(now);
  const leaseExpiresAt = new Date(nowMs + AUTOMATION_RUN_LEASE_MS).toISOString();
  const executionDeadlineAt = normalizeExecutionDeadline(input.executionDeadlineAt)
    ?? new Date(nowMs + AUTOMATION_RUN_LEASE_MS).toISOString();
  let claimed = false;
  let run: AutomationTaskRunRecord;
  let staleRecoveredRunId: string | undefined;
  const transaction = sqlite.transaction(() => {
    // A caller retrying the same key must see the latest attempt, while the
    // physical key remains unique for historical stale attempts.
    let existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (existing) {
      assertRowScope(existing, scope);
      assertRunIdempotencyCompatible(existing, revision.revisionId, origin, scheduledFor, input.conversationId);
    }

    // The task row is the cross-origin mutex.  A valid lock always wins over
    // a caller's idempotency key: manual and scheduled runs cannot overlap.
    let lock = readTaskLock(taskId, scope);
    if (lock?.activeRunId) {
      const active = selectRunById(lock.activeRunId, scope);
      const lockExpired = isLeaseExpired(lock.activeRunLeaseExpiresAt, active?.leaseExpiresAt, active?.claimedAt, nowMs);
      if (active?.status === "running" && !lockExpired) {
        run = runRecordFromRow(active);
        return;
      }
      if (active?.status === "running") {
        recoverExpiredRun(active, scope, now);
        staleRecoveredRunId = active.runId;
        if (existing?.runId === active.runId) existing = undefined;
      }
      clearTaskLock(taskId, scope, lock.activeRunId);
      lock = undefined;
    }

    // Old rows created before the mutex migration may still be running with
    // no active_run_id. Adopt a valid row into the DB mutex; recover an
    // expired one before accepting a new attempt.
    existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (existing?.runId === staleRecoveredRunId) existing = undefined;
    if (existing?.status === "running") {
      if (!isLeaseExpired(existing.leaseExpiresAt, undefined, existing.claimedAt, nowMs)) {
        const token = existing.leaseToken || randomUUID();
        if (!tryAcquireTaskLock(taskId, scope, existing.runId, token, leaseExpiresAt, now)) {
          const active = selectActiveRun(taskId, scope);
          if (active) {
            run = runRecordFromRow(active);
            return;
          }
          throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", existing.runId);
        }
        if (!existing.leaseToken) {
          sqlite.prepare(`
            UPDATE automation_task_runs
            SET lease_token = ?, lease_expires_at = ?, updated_at = ?
            WHERE run_id = ? AND status = 'running'
          `).run(token, leaseExpiresAt, now, existing.runId);
        }
        run = runRecordFromRow(selectRunById(existing.runId, scope)!);
        return;
      }
      recoverExpiredRun(existing, scope, now);
      staleRecoveredRunId = existing.runId;
      existing = undefined;
    }

    // A different idempotency key may already have a valid run.  Find it
    // before inserting so this path is safe even for pre-migration rows that
    // have not yet acquired the task mutex.
    const active = selectActiveRun(taskId, scope);
    if (active) {
      if (!isLeaseExpired(active.leaseExpiresAt, undefined, active.claimedAt, nowMs)) {
        const token = active.leaseToken || randomUUID();
        if (!tryAcquireTaskLock(taskId, scope, active.runId, token, leaseExpiresAt, now)) {
          const winner = selectActiveRun(taskId, scope);
          if (winner) {
            run = runRecordFromRow(winner);
            return;
          }
          throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", active.runId);
        }
        if (!active.leaseToken) {
          sqlite.prepare(`
            UPDATE automation_task_runs
            SET lease_token = ?, lease_expires_at = ?, updated_at = ?
            WHERE run_id = ? AND status = 'running'
          `).run(token, leaseExpiresAt, now, active.runId);
        }
        run = runRecordFromRow(selectRunById(active.runId, scope)!);
        return;
      }
      recoverExpiredRun(active, scope, now);
      staleRecoveredRunId = active.runId;
    }

    // Terminal idempotency replays return the original result and never
    // execute ACP again.
    existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (existing?.runId === staleRecoveredRunId) existing = undefined;
    if (existing) {
      assertRowScope(existing, scope);
      assertRunIdempotencyCompatible(existing, revision.revisionId, origin, scheduledFor, input.conversationId);
      reconcileScheduledAutomationTaskRunInTransaction(existing, now);
      run = runRecordFromRow(existing);
      return;
    }

    const runId = `atrun_${randomUUID()}`;
    const leaseToken = randomUUID();
    if (!tryAcquireTaskLock(taskId, scope, runId, leaseToken, leaseExpiresAt, now)) {
      const winner = selectActiveRun(taskId, scope);
      if (winner) {
        run = runRecordFromRow(winner);
        return;
      }
      throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", taskId);
    }
    const previousAttempt = sqlite.prepare(`
      SELECT MAX(attempt) AS attempt
      FROM automation_task_runs
      WHERE task_id = ? AND (idempotency_key = ? OR idempotency_base_key = ?)
    `).get(taskId, idempotencyKey, idempotencyKey) as { attempt?: number | null } | undefined;
    const attempt = Math.max(Number(previousAttempt?.attempt || 0) + 1, 1);
    sqlite.prepare(`
      INSERT INTO automation_task_runs (
        run_id, task_id, revision_id, user_id, project_id, instance_id,
        origin, idempotency_key, idempotency_base_key, attempt, scheduled_for,
        execution_deadline_at, status, claimed_at, started_at, input_asset_id, conversation_id,
        lease_token, lease_expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      runId,
      taskId,
      revision.revisionId,
      scope.userId,
      scope.projectId,
      scope.instanceId,
      origin,
      idempotencyKey,
      idempotencyKey,
      attempt,
      scheduledFor,
      executionDeadlineAt,
      now,
      now,
      null,
      input.conversationId?.trim() || null,
      leaseToken,
      leaseExpiresAt,
      now,
      now,
    );
    claimed = true;
    run = runRecordFromRow(selectRunById(runId, scope)!);
    insertAuditRow({
      taskId,
      revisionId: revision.revisionId,
      runId: run.runId,
      scope,
      action: "run.claimed",
      status: "success",
      details: { origin, idempotencyKey, attempt, leaseExpiresAt },
      createdAt: now,
    });
  });
  transaction();
  return { claimed, run: run! };
}

/**
 * Terminalize a scheduled slot that waited in the admission queue beyond its
 * freshness budget. This is a service-owned state transition: no ACP/model
 * execution is started, and the task cursor/failure circuit breaker advance in
 * the same SQLite transaction as the terminal run insert.
 */

export async function expireStaleScheduledAutomationTaskRun(
  input: ExpireStaleScheduledAutomationTaskRunInput,
): Promise<ExpireStaleScheduledAutomationTaskRunResult> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const task = requireTaskRow(taskId, scope);
  if (task.status === "deleted") throw new AutomationTaskError("AUTOMATION_TASK_DELETED", taskId);
  if (task.status === "archived") throw new AutomationTaskError("AUTOMATION_TASK_ARCHIVED", taskId);
  const revision = input.revisionId
    ? requireRevisionById(input.revisionId, scope, taskId)
    : requireRevisionForTask(task, scope);
  if (revision.revision !== task.currentRevision) throw new AutomationTaskError("AUTOMATION_REVISION_CONFLICT", String(revision.revision));
  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
  const scheduledFor = String(input.scheduledFor || "").trim();
  if (!scheduledFor) throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", "scheduledFor is required");
  if (!Number.isFinite(input.queueDelayMs) || input.queueDelayMs < 0 || !Number.isFinite(input.maxQueueDelayMs) || input.maxQueueDelayMs < 0 || input.queueDelayMs <= input.maxQueueDelayMs) {
    throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", "scheduled slot is not stale");
  }
  if (task.status !== "active") {
    const existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (!existing || existing.status === "running") throw new AutomationTaskError("AUTOMATION_TASK_NOT_ACTIVE", taskId);
    assertRowScope(existing, scope);
    assertRunIdempotencyCompatible(existing, revision.revisionId, "scheduled", scheduledFor);
  }

  const now = nowIso();
  let expired = false;
  let run: AutomationTaskRunRecord;
  const transaction = sqlite.transaction(() => {
    const existing = selectRunByIdempotency(taskId, idempotencyKey);
    if (existing) {
      assertRowScope(existing, scope);
      assertRunIdempotencyCompatible(existing, revision.revisionId, "scheduled", scheduledFor);
      reconcileScheduledAutomationTaskRunInTransaction(existing, now);
      run = runRecordFromRow(existing);
      return;
    }

    // A run claimed by another scheduler/process has already crossed the
    // admission boundary. Leave it untouched; the caller will observe it and
    // the normal lease/finish path owns its outcome.
    const active = selectActiveRun(taskId, scope);
    if (active) {
      run = runRecordFromRow(active);
      return;
    }
    const lock = readTaskLock(taskId, scope);
    if (lock?.activeRunId) clearTaskLock(taskId, scope, lock.activeRunId);

    const currentTask = requireTaskRow(taskId, scope);
    if (currentTask.status !== "active") throw new AutomationTaskError("AUTOMATION_TASK_NOT_ACTIVE", taskId);
    if (currentTask.nextRunAt) {
      const cursorMs = Date.parse(currentTask.nextRunAt);
      const scheduledMs = Date.parse(scheduledFor);
      if (Number.isFinite(cursorMs) && Number.isFinite(scheduledMs) && cursorMs !== scheduledMs) {
        throw new AutomationTaskError("AUTOMATION_RUN_IDEMPOTENCY_CONFLICT", scheduledFor);
      }
    }

    const previousAttempt = sqlite.prepare(`
      SELECT MAX(attempt) AS attempt
      FROM automation_task_runs
      WHERE task_id = ? AND (idempotency_key = ? OR idempotency_base_key = ?)
    `).get(taskId, idempotencyKey, idempotencyKey) as { attempt?: number | null } | undefined;
    const attempt = Math.max(Number(previousAttempt?.attempt || 0) + 1, 1);
    const runId = `atrun_${randomUUID()}`;
    const errorMessage = "AUTOMATION_RUN_QUEUE_DELAY_EXCEEDED: scheduled slot expired before admission";
    sqlite.prepare(`
      INSERT INTO automation_task_runs (
        run_id, task_id, revision_id, user_id, project_id, instance_id,
        origin, idempotency_key, idempotency_base_key, attempt, scheduled_for,
        execution_deadline_at, status, claimed_at, started_at, input_asset_id, conversation_id,
        output_asset_id, output_version_id, output_checksum, result_summary, error_message,
        error_category, retryable, lease_token, lease_expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, NULL, 'failed', ?, NULL, NULL, NULL,
        NULL, NULL, NULL, NULL, ?, 'expired', 0, NULL, NULL, ?, ?)
    `).run(
      runId,
      taskId,
      revision.revisionId,
      scope.userId,
      scope.projectId,
      scope.instanceId,
      idempotencyKey,
      idempotencyKey,
      attempt,
      scheduledFor,
      now,
      errorMessage,
      now,
      now,
    );

    const failures = Number(currentTask.consecutiveFailures || 0) + 1;
    const needsAttention = failures >= 3;
    const nextRunAt = currentTask.status === "active" && !needsAttention
      ? nextAutomationRunAt(parseScheduleJson(revision.scheduleJson), new Date(now))
      : null;
    sqlite.prepare(`
      UPDATE automation_tasks
      SET consecutive_failures = ?, status = CASE WHEN ? = 1 THEN 'needs_attention' ELSE status END,
          next_run_at = ?, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'active'
    `).run(
      failures,
      needsAttention ? 1 : 0,
      nextRunAt,
      now,
      taskId,
      scope.userId,
      scope.projectId,
      scope.instanceId,
    );
    insertAuditRow({
      taskId,
      revisionId: revision.revisionId,
      runId,
      scope,
      action: "run.queue_expired",
      status: "recovered",
      details: {
        idempotencyKey,
        scheduledFor,
        queueDelayMs: Math.round(input.queueDelayMs),
        maxQueueDelayMs: Math.round(input.maxQueueDelayMs),
        attempt,
        nextRunAt,
        needsAttention,
      },
      createdAt: now,
    });
    expired = true;
    run = runRecordFromRow(selectRunById(runId, scope)!);
  });
  transaction();
  return { expired, run: run! };
}

/**
 * T-336 (2026-08-21 patrol, 111 daily review): reviews.save can complete the
 * durable publication seconds before a runtime restart kills the runner
 * before finalize. A reviews.save artifact bound to this run's conversation
 * is durable proof that the run's completion contract already held, so lease
 * recovery must finish the run instead of failing it. Restricted to
 * output.mode=none tasks: file-producing runs still owe a staged output
 * commit that a restart genuinely interrupted.
 */

function durableRunCompletionEvidence(row: DbRunRow, scope: AutomationScope): string | null {
  try {
    const revision = requireRevisionById(row.revisionId, scope, row.taskId);
    // Typed tasks (e.g. scheduled-daily-review) are structurally output:none;
    // generic tasks carry explicit output JSON where null parses as agent.
    const isGeneric = revision.instruction !== null || revision.inputsJson !== null
      || revision.outputJson !== null || revision.deliveryJson !== null;
    const outputMode = isGeneric ? parseOutputJson(revision.outputJson).mode : "none";
    if (outputMode !== "none") return null;
  } catch {
    return null;
  }
  // The automation runners address the agent turn as `automation-run:<runId>`
  // without persisting it on the run row; a claimed conversation binding (if
  // any) is also acceptable evidence.
  const conversationCandidates = row.conversationId
    ? [row.conversationId, `automation-run:${row.runId}`]
    : [`automation-run:${row.runId}`];
  for (const conversationId of conversationCandidates) {
    const published = sqlite.prepare(`
      SELECT artifact_id AS artifactId, relative_path AS relativePath
      FROM conversation_artifacts
      WHERE user_id = ? AND instance_id = ? AND conversation_id = ? AND source = 'reviews.save'
        AND deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1
    `).get(scope.userId, scope.instanceId, conversationId) as { artifactId: string; relativePath: string | null } | undefined;
    if (published) return published.relativePath ?? published.artifactId;
  }
  return null;
}

/** Idempotent cold-start finish for runs whose durable work already landed
 * (T-336): mirror the succeeded branch of finalizeAutomationTaskRunInTransaction
 * — terminal status, lock release, cursor advance, failure counter reset —
 * while keeping the idempotency key intact so replays return this run. */

function recoverExpiredRunAsCompleted(row: DbRunRow, scope: AutomationScope, now: string, evidence: string): void {
  const updated = sqlite.prepare(`
    UPDATE automation_task_runs
    SET status = 'succeeded', finished_at = ?, retryable = NULL,
        result_summary = COALESCE(result_summary, ?),
        lease_token = NULL, lease_expires_at = NULL, updated_at = ?
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
  `).run(
    now,
    `运行中重启后按已持久化发布恢复为完成（${evidence}）。`,
    now,
    row.runId,
    scope.userId,
    scope.projectId,
    scope.instanceId,
  );
  if (updated.changes === 0) return;
  sqlite.prepare(`
    UPDATE automation_tasks
    SET active_run_id = NULL, active_run_lease_token = NULL,
        active_run_lease_expires_at = NULL, updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      AND active_run_id = ?
  `).run(now, row.taskId, scope.userId, scope.projectId, scope.instanceId, row.runId);
  if (row.origin === "scheduled") {
    const task = requireTaskRow(row.taskId, scope);
    const revision = requireRevisionById(row.revisionId, scope, row.taskId);
    const nextRunAt = task.status === "active"
      ? nextAutomationRunAt(parseScheduleJson(revision.scheduleJson), new Date(now))
      : task.nextRunAt;
    sqlite.prepare(`
      UPDATE automation_tasks
      SET consecutive_failures = 0, next_run_at = ?, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(nextRunAt ?? null, now, row.taskId, scope.userId, scope.projectId, scope.instanceId);
  }
  insertAuditRow({
    taskId: row.taskId,
    revisionId: row.revisionId,
    runId: row.runId,
    scope,
    action: "run.lease_expired",
    status: "recovered_completed",
    details: {
      idempotencyKey: row.idempotencyKey,
      attempt: row.attempt,
      evidence,
    },
    createdAt: now,
  });
}

function recoverExpiredRun(row: DbRunRow, scope: AutomationScope, now: string): void {
  const completionEvidence = durableRunCompletionEvidence(row, scope);
  if (completionEvidence) {
    recoverExpiredRunAsCompleted(row, scope, now, completionEvidence);
    return;
  }
  const physicalKey = row.physicalIdempotencyKey || row.idempotencyKey;
  const suffix = `::stale:${row.runId}`;
  const archiveKey = `${physicalKey.slice(0, Math.max(1, MAX_IDEMPOTENCY_KEY_LENGTH - suffix.length))}${suffix}`;
  const updated = sqlite.prepare(`
    UPDATE automation_task_runs
    SET idempotency_key = ?, status = 'failed', finished_at = ?,
        error_message = COALESCE(error_message, ?), error_category = COALESCE(error_category, 'expired'), retryable = 0, lease_token = NULL,
        output_asset_id = NULL, output_version_id = NULL, output_checksum = NULL,
        lease_expires_at = NULL, updated_at = ?
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
  `).run(
    archiveKey,
    now,
    "AUTOMATION_RUN_LEASE_EXPIRED: execution lease expired before completion",
    now,
    row.runId,
    scope.userId,
    scope.projectId,
    scope.instanceId,
  );
  if (updated.changes === 0) return;
  sqlite.prepare(`
    UPDATE automation_tasks
    SET active_run_id = NULL, active_run_lease_token = NULL,
        active_run_lease_expires_at = NULL, updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      AND active_run_id = ?
  `).run(now, row.taskId, scope.userId, scope.projectId, scope.instanceId, row.runId);
  if (row.origin === "scheduled") {
    const task = requireTaskRow(row.taskId, scope);
    const failures = Number(task.consecutiveFailures || 0) + 1;
    const needsAttention = failures >= 3;
    // A lease expiry usually means the process died mid-run (restart, crash),
    // not that the schedule intent itself failed: retry the slot shortly
    // instead of dropping it until the next period (the 2026-09-01 dyk
    // monthly review was lost this way). The archived ::stale idempotency key
    // keeps the retry single-shot; repeated expiries still escalate to
    // needs_attention via the consecutive-failure guard above.
    const retryAt = new Date(Date.parse(now) + LEASE_EXPIRY_RETRY_DELAY_MS).toISOString();
    const nextRunAt = task.status === "active" && !needsAttention
      ? retryAt
      : null;
    sqlite.prepare(`
      UPDATE automation_tasks
      SET consecutive_failures = ?, status = CASE WHEN ? = 1 THEN 'needs_attention' ELSE status END,
          next_run_at = ?, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(failures, needsAttention ? 1 : 0, nextRunAt, now, row.taskId, scope.userId, scope.projectId, scope.instanceId);
  }
  insertAuditRow({
    taskId: row.taskId,
    revisionId: row.revisionId,
    runId: row.runId,
    scope,
    action: "run.lease_expired",
    status: "recovered",
    details: {
      idempotencyKey: row.idempotencyKey,
      attempt: row.attempt,
      archiveKey,
    },
    createdAt: now,
  });
}

const TERMINAL_AUTOMATION_RUN_STATUSES = new Set(["succeeded", "failed", "skipped", "cancelled"]);
export 
/**
 * Consume a terminal scheduled slot when the run is already durable but the
 * task cursor still points at that same slot. This is deliberately a cursor
 * repair only: failure counters and task status were decided when the run was
 * finalized, so replaying a terminal idempotency key must not activate a
 * needs_attention task or count the failure a second time.
 */

function reconcileScheduledAutomationTaskRunInTransaction(row: DbRunRow, now: string): boolean {
  if (row.origin !== "scheduled" || !TERMINAL_AUTOMATION_RUN_STATUSES.has(row.status) || !row.scheduledFor) return false;
  const scope = { userId: row.userId, projectId: row.projectId, instanceId: row.instanceId };
  const task = readTaskRow(row.taskId);
  if (!task) return false;
  assertRowScope(task, scope);

  if (task.status === "needs_attention") {
    if (task.nextRunAt === null) return false;
    const updated = sqlite.prepare(`
      UPDATE automation_tasks
      SET next_run_at = NULL, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'needs_attention'
    `).run(now, row.taskId, scope.userId, scope.projectId, scope.instanceId);
    if (updated.changes === 0) return false;
    insertAuditRow({
      taskId: row.taskId,
      revisionId: row.revisionId,
      runId: row.runId,
      scope,
      action: "scheduler.cursor_reconciled",
      status: "success",
      details: { reason: "needs_attention", previousNextRunAt: task.nextRunAt, nextRunAt: null },
      createdAt: now,
    });
    return true;
  }
  if (task.status !== "active") return false;

  const scheduledAt = Date.parse(row.scheduledFor);
  const cursorAt = task.nextRunAt ? Date.parse(task.nextRunAt) : Number.NaN;
  // Only the exact scheduled slot can be consumed. A cursor that is ahead of
  // this run has already been reconciled; an earlier cursor is still an
  // unconsumed slot and must not be skipped by a later terminal run.
  if (!Number.isFinite(scheduledAt) || (Number.isFinite(cursorAt) && cursorAt !== scheduledAt)) return false;
  const revision = requireRevisionById(row.revisionId, scope, row.taskId);
  const nextRunAt = nextAutomationRunAt(parseScheduleJson(revision.scheduleJson), new Date(now));
  if (task.nextRunAt === nextRunAt) return false;
  const updated = sqlite.prepare(`
    UPDATE automation_tasks
    SET next_run_at = ?, updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      AND status = 'active' AND (next_run_at IS NULL OR next_run_at = ?)
  `).run(nextRunAt, now, row.taskId, scope.userId, scope.projectId, scope.instanceId, task.nextRunAt);
  if (updated.changes === 0) return false;
  insertAuditRow({
    taskId: row.taskId,
    revisionId: row.revisionId,
    runId: row.runId,
    scope,
    action: "scheduler.cursor_reconciled",
    status: "success",
    details: { reason: "terminal_scheduled_run", previousNextRunAt: task.nextRunAt, nextRunAt, runStatus: row.status },
    createdAt: now,
  });
  return true;
}

/**
 * Reap expired runs even when no later claimant arrives. Manual runs on a
 * needs-attention task otherwise remain visibly running forever because that
 * task is no longer eligible for the normal scheduler claim path.
 */

export async function recoverExpiredAutomationTaskRuns(at = new Date(), limit = 100): Promise<number> {
  const now = at.toISOString();
  const nowMs = at.getTime();
  const rows = sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    WHERE status = 'running'
    ORDER BY claimed_at ASC, run_id ASC
    LIMIT ?
  `).all(Math.min(Math.max(Math.trunc(limit), 1), 500)) as DbRunRow[];
  let recovered = 0;
  const terminalized: Array<{ scope: AutomationScope; taskId: string; runId: string }> = [];
  const transaction = sqlite.transaction(() => {
    for (const row of rows) {
      const scope = { userId: row.userId, projectId: row.projectId, instanceId: row.instanceId };
      const lock = readTaskLock(row.taskId, scope);
      if (!isLeaseExpired(lock?.activeRunLeaseExpiresAt, row.leaseExpiresAt, row.claimedAt, nowMs)) continue;
      const before = selectRunById(row.runId, scope);
      recoverExpiredRun(row, scope, now);
      const after = selectRunById(row.runId, scope);
      if (before?.status === "running" && (after?.status === "failed" || after?.status === "succeeded")) {
        recovered += 1;
        terminalized.push({ scope, taskId: row.taskId, runId: row.runId });
      }
    }
  });
  transaction();
  // T-479：reaper 终态化后的失败/恢复通知决策（幂等，查询式；dynamic import 防环）。
  const { notifyAutomationRunTerminalQuietly } = await import(".././automation-notify.js");
  for (const item of terminalized) {
    await notifyAutomationRunTerminalQuietly(item);
  }
  return recovered;
}

function assertAutomationTaskRunLeaseSync(
  row: DbRunRow,
  scope: AutomationScope,
  suppliedLeaseToken: string | null | undefined,
  nowMs: number,
): void {
  if (row.status !== "running") throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", row.runId);
  const lock = readTaskLock(row.taskId, scope);
  const expectedToken = suppliedLeaseToken ?? row.leaseToken;
  if (
    !lock
    || lock.activeRunId !== row.runId
    || isLeaseExpired(lock.activeRunLeaseExpiresAt, row.leaseExpiresAt, row.claimedAt, nowMs)
    || (expectedToken && lock.activeRunLeaseToken !== expectedToken)
    || (suppliedLeaseToken === undefined && row.leaseToken && lock.activeRunLeaseToken !== row.leaseToken)
  ) {
    throw new AutomationTaskError("AUTOMATION_RUN_LEASE_LOST", row.runId, {
      activeRunId: lock?.activeRunId,
      leaseExpiresAt: lock?.activeRunLeaseExpiresAt,
    });
  }
}
export 
/**
 * W7/R1：execution outcome 与真实 run 终态同咽喉点落 Agent Space 分层事实
 * （run status 先落库，outcome 的事实校验必过；重试新 run 天然按 runId 分行）。
 * 采证增强不反噬终态收口：写失败仅告警。
 */

async function recordExecutionOutcomeQuietly(input: FinishAutomationTaskRunInput, run: AutomationTaskRunRecord): Promise<void> {
  if (run.status !== "succeeded" && run.status !== "failed") return;
  try {
    const scope = assertAutomationScope(input);
    const { recordRunOutcome } = await import(".././agent-space/tasks.js");
    recordRunOutcome({
      scope: { userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId },
      runId: run.runId,
      kind: run.status === "succeeded" ? "execution_succeeded" : "execution_failed",
      detail: { source: "finishAutomationTaskRun", errorMessage: run.errorMessage ?? null },
      idempotencyKey: `automation:execution:${run.runId}`,
      actor: "automation-runner",
    });
  } catch (error) {
    // 事实校验拒绝或写失败只说明采证缺失，不影响业务终态；日志可见。
    logger.warn(`execution outcome record failed run=${run.runId}: ${(error as Error).message}`);
  }
}
