import { randomUUID } from "node:crypto";
import { sqlite } from "../../db/index.js";
import { mastraWorkspaceRegistry } from "../../mastra/workspace-registry.js";
import { isRegisteredScheduledTaskType } from "../scheduled-task-types.js";
import type { AutomationTaskStatus, AutomationTaskAssetBinding, AutomationTaskOutputPolicy, AutomationTaskDeliveryPolicy, AutomationScope, AutomationSchedule, AutomationTaskRevisionRecord, AutomationTaskRecord, AutomationListQuery, AutomationTaskSummary, AutomationTaskLookup, AutomationBatchActionResultItem, AutomationBatchActionResult } from "./types.js";
import { MAX_IDEMPOTENCY_KEY_LENGTH, AutomationTaskError } from "./types.js";
import type { AutomationTaskEditSource, NormalizedGenericDefinition } from "./definition.js";
import { normalizeEditSource, normalizeEditSourceRef, normalizeGenericDefinition, inheritRolloverPolicy } from "./definition.js";
import type { DbTaskRow, DbRevisionRow } from "./rows.js";
import { TASK_SELECT, REVISION_SELECT, taskRecordFromRow, revisionRecordFromRow, readTaskRow, requireTaskRow, requireRevisionForTask, normalizeAutomationSchedule, assertRowScope } from "./rows.js";
import { assertAutomationScope, normalizeTaskName, normalizeDescription, normalizeTaskId, nowIso } from "./common.js";
import { requireAutomationTask, setAutomationTaskStatus, hasRunningAutomationTaskRun, insertAuditRow } from "./status.js";
import { latestRunsByTask, normalizeListLimit } from "./run-list.js";

 interface CreateAutomationTaskInput extends AutomationScope {
  taskId?: string;
  name: string;
  description?: string | null;
  /** Optional registered task type (see services/scheduled-task-types.ts). */
  taskType?: string;
  schedule: AutomationSchedule | Record<string, unknown>;
  instruction?: string;
  inputs?: AutomationTaskAssetBinding[];
  output?: AutomationTaskOutputPolicy | Record<string, unknown>;
  delivery?: AutomationTaskDeliveryPolicy | Record<string, unknown>;
  /** T-459 编辑来源审计。 */
  editSource?: AutomationTaskEditSource;
  editSourceRef?: string;
}

 interface UpdateAutomationTaskInput extends AutomationScope {
  taskId: string;
  expectedRevision?: number;
  /** T-459 编辑来源审计。 */
  editSource?: AutomationTaskEditSource;
  editSourceRef?: string;
  name?: string;
  description?: string | null;
  schedule?: AutomationSchedule | Record<string, unknown>;
  instruction?: string;
  inputs?: AutomationTaskAssetBinding[];
  output?: AutomationTaskOutputPolicy | Record<string, unknown>;
  delivery?: AutomationTaskDeliveryPolicy | Record<string, unknown>;
}

 interface AutomationBatchActionItem {
  taskId: string;
  expectedRevision: number;
}

 interface AutomationBatchActionInput extends AutomationScope {
  action: "pause" | "activate" | "delete";
  items: AutomationBatchActionItem[];
  idempotencyKey: string;
}

export async function createAutomationTask(input: CreateAutomationTaskInput): Promise<AutomationTaskRecord> {
  const scope = assertAutomationScope(input);
  await mastraWorkspaceRegistry.bootstrap(scope);
  const name = normalizeTaskName(input.name);
  const description = normalizeDescription(input.description);
  const schedule = normalizeAutomationSchedule(input.schedule);
  if (input.taskType !== undefined && !isRegisteredScheduledTaskType(input.taskType)) {
    throw new AutomationTaskError("AUTOMATION_INVALID_TASK_TYPE", input.taskType);
  }
  return createGenericAutomationTask({ scope, input, name, description, schedule });
}

export async function updateAutomationTask(input: UpdateAutomationTaskInput): Promise<AutomationTaskRecord> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const task = requireTaskRow(taskId, scope);
  if (task.status === "deleted") throw new AutomationTaskError("AUTOMATION_TASK_DELETED", taskId);
  if (task.status === "archived") throw new AutomationTaskError("AUTOMATION_TASK_ARCHIVED", taskId);
  if (input.expectedRevision !== undefined && input.expectedRevision !== task.currentRevision) {
    throw new AutomationTaskError("AUTOMATION_REVISION_CONFLICT", String(input.expectedRevision));
  }
  const currentRevision = revisionRecordFromRow(requireRevisionForTask(task, scope));
  return updateGenericAutomationTask({ scope, input, task, currentRevision });
}

async function createGenericAutomationTask(input: {
  scope: AutomationScope;
  input: CreateAutomationTaskInput;
  name: string;
  description: string | null;
  schedule: AutomationSchedule;
}): Promise<AutomationTaskRecord> {
  const definition = await normalizeGenericDefinition(input.scope, input.input);
  const taskId = input.input.taskId ? normalizeTaskId(input.input.taskId) : `at_${randomUUID()}`;
  if (readTaskRow(taskId)) throw new AutomationTaskError("AUTOMATION_TASK_EXISTS", taskId);
  const revisionId = `atr_${randomUUID()}`;
  const now = nowIso();
  const transaction = sqlite.transaction(() => {
    sqlite.prepare(`
      INSERT INTO automation_tasks (
        task_id, user_id, project_id, instance_id, task_type, status,
        current_revision, current_revision_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'paused', 1, ?, ?, ?)
    `).run(taskId, input.scope.userId, input.scope.projectId, input.scope.instanceId, input.input.taskType ?? null, revisionId, now, now);
    insertGenericRevision({
      revisionId, taskId, scope: input.scope, revision: 1, name: input.name,
      description: input.description, schedule: input.schedule, definition, createdAt: now,
      editSource: input.input.editSource, editSourceRef: input.input.editSourceRef,
    });
    insertGenericBindings({ taskId, revisionId, scope: input.scope, bindings: genericBindings(definition), createdAt: now });
    insertAuditRow({ taskId, revisionId, scope: input.scope, action: "task.created", status: "success", details: { revision: 1, status: "paused", kind: "generic" }, createdAt: now });
  });
  transaction();
  return requireAutomationTask({ ...input.scope, taskId });
}

async function updateGenericAutomationTask(input: {
  scope: AutomationScope;
  input: UpdateAutomationTaskInput;
  task: DbTaskRow;
  currentRevision: AutomationTaskRevisionRecord;
}): Promise<AutomationTaskRecord> {
  const definition = await normalizeGenericDefinition(input.scope, {
    ...input.input,
    instruction: input.input.instruction ?? input.currentRevision.instruction,
    inputs: input.input.inputs ?? input.currentRevision.inputs,
    output: inheritRolloverPolicy(input.input.output ?? input.currentRevision.output, input.currentRevision.output),
    delivery: input.input.delivery ?? input.currentRevision.delivery,
  });
  const revision = input.task.currentRevision + 1;
  const revisionId = `atr_${randomUUID()}`;
  const name = normalizeTaskName(input.input.name ?? input.currentRevision.name);
  const description = input.input.description === undefined
    ? input.currentRevision.description ?? null
    : normalizeDescription(input.input.description);
  const schedule = normalizeAutomationSchedule(input.input.schedule ?? input.currentRevision.schedule);
  const now = nowIso();
  const transaction = sqlite.transaction(() => {
    sqlite.prepare(`
      INSERT INTO automation_task_revisions (
        revision_id, task_id, user_id, project_id, instance_id, revision,
        name, description, instruction, schedule_json, inputs_json, output_json, delivery_json,
        created_at, edit_source, edit_source_ref
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      revisionId, input.task.taskId, input.scope.userId, input.scope.projectId, input.scope.instanceId,
      revision, name, description, definition.instruction, JSON.stringify(schedule),
      JSON.stringify(definition.inputs), JSON.stringify(definition.output), JSON.stringify(definition.delivery), now,
      normalizeEditSource(input.input.editSource), normalizeEditSourceRef(input.input.editSourceRef),
    );
    insertGenericBindings({ taskId: input.task.taskId, revisionId, scope: input.scope, bindings: genericBindings(definition), createdAt: now });
    sqlite.prepare(`
      UPDATE automation_tasks
      SET status = 'paused', current_revision = ?, current_revision_id = ?, next_run_at = NULL,
          consecutive_failures = 0, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    `).run(revision, revisionId, now, input.task.taskId, input.scope.userId, input.scope.projectId, input.scope.instanceId);
    insertAuditRow({ taskId: input.task.taskId, revisionId, scope: input.scope, action: "task.revision_created", status: "success", details: { revision, status: "paused", kind: "generic" }, createdAt: now });
  });
  transaction();
  return requireAutomationTask({ ...input.scope, taskId: input.task.taskId });
}

function genericBindings(definition: NormalizedGenericDefinition): Array<AutomationTaskAssetBinding & { role: "input" | "update_target" }> {
  const bindings = [...definition.inputs];
  const output = definition.output;
  if (output.mode === "update" && !bindings.some((binding) => binding.role === "update_target" && binding.assetId === output.assetId)) {
    bindings.push({ assetId: output.assetId, role: "update_target", versionPolicy: "latest" });
  }
  return bindings;
}

function insertGenericRevision(input: {
  revisionId: string; taskId: string; scope: AutomationScope; revision: number; name: string; description: string | null;
  schedule: AutomationSchedule; definition: NormalizedGenericDefinition; createdAt: string;
  editSource?: AutomationTaskEditSource; editSourceRef?: string;
}): void {
  sqlite.prepare(`
    INSERT INTO automation_task_revisions (
      revision_id, task_id, user_id, project_id, instance_id, revision,
      name, description, instruction, schedule_json, inputs_json, output_json, delivery_json,
      created_at, edit_source, edit_source_ref
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.revisionId, input.taskId, input.scope.userId, input.scope.projectId, input.scope.instanceId,
    input.revision, input.name, input.description, input.definition.instruction, JSON.stringify(input.schedule),
    JSON.stringify(input.definition.inputs), JSON.stringify(input.definition.output), JSON.stringify(input.definition.delivery), input.createdAt,
    normalizeEditSource(input.editSource), normalizeEditSourceRef(input.editSourceRef),
  );
}

function insertGenericBindings(input: { taskId: string; revisionId: string; scope: AutomationScope; bindings: AutomationTaskAssetBinding[]; createdAt: string }): void {
  const insert = sqlite.prepare(`
    INSERT INTO automation_task_asset_bindings (
      binding_id, task_id, revision_id, asset_id, user_id, project_id, instance_id, role, version_policy, version_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const binding of input.bindings) {
    insert.run(`atbind_${randomUUID()}`, input.taskId, input.revisionId, binding.assetId, input.scope.userId, input.scope.projectId, input.scope.instanceId, binding.role, binding.versionPolicy, binding.versionId ?? null, input.createdAt);
  }
}

export async function activateAutomationTask(input: AutomationTaskLookup & { expectedRevision?: number }): Promise<AutomationTaskRecord> {
  return setAutomationTaskStatus(input, "active");
}

export async function pauseAutomationTask(input: AutomationTaskLookup & { expectedRevision?: number }): Promise<AutomationTaskRecord> {
  return setAutomationTaskStatus(input, "paused");
}

export async function archiveAutomationTask(input: AutomationTaskLookup & { expectedRevision?: number }): Promise<AutomationTaskRecord> {
  return setAutomationTaskStatus(input, "archived");
}

/**
 * Soft delete: the task leaves the scheduler and the default list, while
 * revisions, runs, and audit history stay readable for audit. The
 * transition is terminal — a deleted task can never be revived or edited.
 */

export async function deleteAutomationTask(input: AutomationTaskLookup & {
  expectedRevision?: number;
  editSource?: AutomationTaskEditSource;
  editSourceRef?: string;
}): Promise<AutomationTaskRecord> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const task = requireTaskRow(taskId, scope);
  if (input.expectedRevision !== undefined && input.expectedRevision !== task.currentRevision) {
    throw new AutomationTaskError("AUTOMATION_REVISION_CONFLICT", String(input.expectedRevision));
  }
  if (task.status === "deleted") return requireAutomationTask({ ...scope, taskId });
  if (hasRunningAutomationTaskRun(taskId, scope)) throw new AutomationTaskError("AUTOMATION_TASK_BUSY", taskId);
  const now = nowIso();
  const transaction = sqlite.transaction(() => {
    sqlite.prepare(`
      UPDATE automation_tasks
      SET status = 'deleted', next_run_at = NULL, updated_at = ?
      WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status != 'deleted'
    `).run(now, taskId, scope.userId, scope.projectId, scope.instanceId);
    insertAuditRow({
      taskId,
      revisionId: task.currentRevisionId,
      scope,
      action: "task.deleted",
      status: "success",
      details: {
        revision: task.currentRevision,
        previousStatus: task.status,
        status: "deleted",
        editSource: normalizeEditSource(input.editSource),
        editSourceRef: normalizeEditSourceRef(input.editSourceRef),
      },
      createdAt: now,
    });
  });
  transaction();
  return requireAutomationTask({ ...scope, taskId });
}

export async function listAutomationTasks(input: AutomationScope, query: AutomationListQuery = {}): Promise<AutomationTaskSummary[]> {
  return (await listAutomationTaskPage(input, query)).items;
}

export async function listAutomationTaskPage(input: AutomationScope, query: AutomationListQuery = {}): Promise<{ items: AutomationTaskSummary[]; nextCursor?: string }> {
  const scope = assertAutomationScope(input);
  const rows = sqlite.prepare(`
    SELECT ${TASK_SELECT}
    FROM automation_tasks
    WHERE user_id = ? AND project_id = ? AND instance_id = ?
  `).all(scope.userId, scope.projectId, scope.instanceId) as DbTaskRow[];
  const defaultStatuses: AutomationTaskStatus[] = ["needs_attention", "active", "paused"];
  const statuses = query.statuses?.length ? query.statuses : defaultStatuses;
  const search = query.query?.trim().toLocaleLowerCase();
  const frequencySet = query.frequencies?.length ? new Set(query.frequencies) : null;
  const deliverySet = query.deliveryModes?.length ? new Set(query.deliveryModes) : null;
  const outputSet = query.outputModes?.length ? new Set(query.outputModes) : null;
  const latestRuns = latestRunsByTask(scope);
  const all = rows
    .map((row) => taskRecordFromRow(row, scope))
    .filter((task) => statuses.includes(task.status))
    .filter((task) => !search || `${task.revision.name}\n${task.revision.description ?? ""}`.toLocaleLowerCase().includes(search))
    .filter((task) => !frequencySet || frequencySet.has(task.revision.schedule.frequency))
    .filter((task) => !deliverySet || deliverySet.has(task.revision.delivery.mode))
    .filter((task) => !outputSet || outputSet.has(task.revision.output.mode))
    .map((task) => {
      const latest = latestRuns.get(task.taskId);
      return latest ? { ...task, latestRun: latest } : task;
    })
    .sort(compareTaskSummaries);
  const start = cursorIndex(all, query.cursor, taskCursorKey);
  const limit = normalizeListLimit(query.limit);
  const items = all.slice(start, start + limit);
  const last = items.at(-1);
  return { items, ...(last && start + limit < all.length ? { nextCursor: encodeListCursor(taskCursorKey(last)) } : {}) };
}

export async function getAutomationTask(input: AutomationTaskLookup): Promise<AutomationTaskRecord | null> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  const row = readTaskRow(taskId);
  if (!row) return null;
  assertRowScope(row, scope);
  return taskRecordFromRow(row, scope);
}

export async function listAutomationTaskRevisions(input: AutomationTaskLookup): Promise<AutomationTaskRevisionRecord[]> {
  const scope = assertAutomationScope(input);
  const taskId = normalizeTaskId(input.taskId);
  requireTaskRow(taskId, scope);
  const rows = sqlite.prepare(`
    SELECT ${REVISION_SELECT}
    FROM automation_task_revisions
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
    ORDER BY revision DESC
  `).all(taskId, scope.userId, scope.projectId, scope.instanceId) as DbRevisionRow[];
  return rows.map(revisionRecordFromRow);
}

function taskStatusRank(status: AutomationTaskStatus): number {
  return status === "needs_attention" ? 0 : status === "active" ? 1 : status === "paused" ? 2 : status === "archived" ? 3 : 4;
}

function taskCursorKey(task: AutomationTaskRecord): string {
  const primary = task.status === "active" ? (task.nextRunAt ?? "9999-12-31T23:59:59.999Z") : task.updatedAt;
  return `${taskStatusRank(task.status)}|${primary}|${task.taskId}`;
}

function compareTaskSummaries(left: AutomationTaskSummary, right: AutomationTaskSummary): number {
  const rankDifference = taskStatusRank(left.status) - taskStatusRank(right.status);
  if (rankDifference !== 0) return rankDifference;
  if (left.status === "active") {
    const nextDifference = (left.nextRunAt ?? "9999-12-31T23:59:59.999Z").localeCompare(right.nextRunAt ?? "9999-12-31T23:59:59.999Z");
    if (nextDifference !== 0) return nextDifference;
  } else {
    const updatedDifference = right.updatedAt.localeCompare(left.updatedAt);
    if (updatedDifference !== 0) return updatedDifference;
  }
  return left.taskId.localeCompare(right.taskId);
}

function encodeListCursor(key: string): string {
  return Buffer.from(JSON.stringify({ key }), "utf8").toString("base64url");
}

function decodeListCursor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { key?: unknown };
    if (typeof parsed.key === "string" && parsed.key.length > 0) return parsed.key;
  } catch {
    // Fall through to the stable public error below.
  }
  throw new AutomationTaskError("AUTOMATION_INVALID_CURSOR", "cursor");
}

function cursorIndex<T>(items: T[], cursor: string | undefined, keyOf: (item: T) => string): number {
  const decoded = decodeListCursor(cursor);
  if (!decoded) return 0;
  const index = items.findIndex((item) => keyOf(item as T) === decoded);
  return index < 0 ? 0 : index + 1;
}

export async function batchAutomationTaskAction(input: AutomationBatchActionInput): Promise<AutomationBatchActionResult> {
  const scope = assertAutomationScope(input);
  if (!["pause", "activate", "delete"].includes(input.action)) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "action");
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 100) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "items must contain 1..100 tasks");
  if (typeof input.idempotencyKey !== "string" || !input.idempotencyKey.trim() || input.idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "idempotencyKey");
  const seen = new Set<string>();
  for (const item of input.items) {
    const taskId = normalizeTaskId(item.taskId);
    if (seen.has(taskId) || !Number.isInteger(item.expectedRevision) || item.expectedRevision < 1) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "duplicate task or invalid revision");
    seen.add(taskId);
  }
  const correlationId = `atbatch_${randomUUID()}`;
  const results: AutomationBatchActionResultItem[] = [];
  for (const item of input.items) {
    const taskId = normalizeTaskId(item.taskId);
    try {
      const current = requireTaskRow(taskId, scope);
      if (input.action === "activate" && current.status === "needs_attention") {
        throw new AutomationTaskError("AUTOMATION_TASK_NEEDS_ATTENTION", taskId);
      }
      if (input.action !== "pause" && hasRunningAutomationTaskRun(taskId, scope)) {
        throw new AutomationTaskError("AUTOMATION_TASK_BUSY", taskId);
      }
      const task = input.action === "pause"
        ? await setAutomationTaskStatus({ ...scope, taskId, expectedRevision: item.expectedRevision }, "paused", correlationId)
        : input.action === "activate"
          ? await setAutomationTaskStatus({ ...scope, taskId, expectedRevision: item.expectedRevision }, "active", correlationId)
          : await deleteAutomationTask({ ...scope, taskId, expectedRevision: item.expectedRevision });
      results.push({ taskId, ok: true, task });
    } catch (error) {
      if (error instanceof AutomationTaskError) {
        const current = readTaskRow(taskId);
        if (current && current.userId === scope.userId && current.projectId === scope.projectId && current.instanceId === scope.instanceId) {
          try {
            insertAuditRow({
              taskId,
              revisionId: current.currentRevisionId,
              scope,
              action: input.action === "activate" ? "task.activated" : input.action === "delete" ? "task.deleted" : "task.paused",
              status: "failed",
              details: { revision: current.currentRevision, correlationId, errorCode: error.code },
              createdAt: nowIso(),
            });
          } catch {
            // A failed audit must never hide the original per-item result.
          }
        }
        results.push({ taskId, ok: false, error: { code: error.code, message: error.message.replace(`${error.code}:`, ""), retryable: error.code === "AUTOMATION_TASK_BUSY" } });
      } else {
        results.push({ taskId, ok: false, error: { code: "INTERNAL_ERROR", message: "批量操作失败", retryable: true } });
      }
    }
  }
  return { results, correlationId };
}
