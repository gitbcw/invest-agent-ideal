import path from "node:path";
import { sqlite } from "../../db/index.js";
import { type AutomationColumnRule, type AutomationWorkbookSchema } from "../automation-spreadsheet.js";
import { assetFormatForFileName, type AssetFormat } from "../user-assets.js";
import type { AutomationTaskStatus, AutomationTaskRunOrigin, AutomationTaskRunStatus, AutomationTaskAssetBinding, AutomationTaskOutputPolicy, AutomationTaskDeliveryPolicy, AutomationScope, AutomationSchedule, AutomationTaskRevisionRecord, AutomationTaskRecord, AutomationTaskRunRecord } from "./types.js";
import { AUTOMATION_RUN_LEASE_MS, AutomationTaskError } from "./types.js";
import { normalizeOpaqueId, parseErrorCategory, parseJsonObject, nowIso } from "./common.js";

const DEFAULT_AUTOMATION_TIMEZONE = "Asia/Shanghai";

function normalizeRolloverPolicy(value: unknown): { kind: "monthly"; fileNamePattern: string } | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "rollover must be an object");
  const record = value as Record<string, unknown>;
  if (record.kind !== "monthly") throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "rollover kind must be monthly");
  const fileNamePattern = String(record.fileNamePattern || "");
  if (!fileNamePattern || fileNamePattern.length > 160) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "rollover fileNamePattern is invalid");
  if (!fileNamePattern.includes("{YYYY}") || !fileNamePattern.includes("{MM}")) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "rollover fileNamePattern requires {YYYY} and {MM}");
  if (/[/\\]|\.\./.test(fileNamePattern)) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "rollover fileNamePattern must not contain path separators");
  return { kind: "monthly", fileNamePattern };
}
export 
 interface AutomationTaskAuditRecord extends AutomationScope {
  auditId: string;
  taskId: string;
  revisionId?: string | null;
  runId?: string | null;
  assetId?: string | null;
  action: string;
  status: string;
  details: Record<string, unknown>;
  createdAt: string;
}
export 

type DbTaskRow = {
  taskId: string;
  userId: string;
  projectId: string;
  instanceId: string;
  taskType: string | null;
  status: string;
  currentRevision: number;
  currentRevisionId: string | null;
  nextRunAt: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
};
export 

type DbRevisionRow = {
  revisionId: string;
  taskId: string;
  userId: string;
  projectId: string;
  instanceId: string;
  revision: number;
  name: string;
  description: string | null;
  instruction: string | null;
  scheduleJson: string;
  inputsJson: string | null;
  outputJson: string | null;
  deliveryJson: string | null;
  createdAt: string;
};
export 

type DbRunRow = {
  runId: string;
  taskId: string;
  revisionId: string;
  userId: string;
  projectId: string;
  instanceId: string;
  origin: string;
  physicalIdempotencyKey: string;
  idempotencyBaseKey: string | null;
  idempotencyKey: string;
  attempt: number;
  revisionNumber: number;
  scheduledFor: string | null;
  executionDeadlineAt: string | null;
  status: string;
  claimedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  inputAssetId: string | null;
  inputVersionsJson: string | null;
  outputAssetId: string | null;
  outputVersionId: string | null;
  outputChecksum: string | null;
  deliveryStatus: string | null;
  pushJobId: string | null;
  resultSummary: string | null;
  errorMessage: string | null;
  errorCategory: string | null;
  retryable: number | null;
  traceId: string | null;
  conversationId: string | null;
  taskName?: string | null;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type DbTaskLockRow = {
  activeRunId: string | null;
  activeRunLeaseToken: string | null;
  activeRunLeaseExpiresAt: string | null;
};
export 

const TASK_SELECT = `
  task_id AS taskId,
  user_id AS userId,
  project_id AS projectId,
  instance_id AS instanceId,
  task_type AS taskType,
  status,
  current_revision AS currentRevision,
  current_revision_id AS currentRevisionId,
  next_run_at AS nextRunAt,
  consecutive_failures AS consecutiveFailures,
  created_at AS createdAt,
  updated_at AS updatedAt
`;
export 

const REVISION_SELECT = `
  revision_id AS revisionId,
  task_id AS taskId,
  user_id AS userId,
  project_id AS projectId,
  instance_id AS instanceId,
  revision,
  name,
  description,
  instruction,
  schedule_json AS scheduleJson,
  inputs_json AS inputsJson,
  output_json AS outputJson,
  delivery_json AS deliveryJson,
  created_at AS createdAt
`;
export 

const RUN_SELECT = `
  automation_task_runs.run_id AS runId,
  automation_task_runs.task_id AS taskId,
  automation_task_runs.revision_id AS revisionId,
  automation_task_runs.user_id AS userId,
  automation_task_runs.project_id AS projectId,
  automation_task_runs.instance_id AS instanceId,
  automation_task_runs.origin,
  automation_task_runs.idempotency_key AS physicalIdempotencyKey,
  automation_task_runs.idempotency_base_key AS idempotencyBaseKey,
  COALESCE(automation_task_runs.idempotency_base_key, automation_task_runs.idempotency_key) AS idempotencyKey,
  automation_task_runs.attempt,
  (SELECT revision FROM automation_task_revisions revision_row WHERE revision_row.revision_id = automation_task_runs.revision_id LIMIT 1) AS revisionNumber,
  automation_task_runs.scheduled_for AS scheduledFor,
  automation_task_runs.execution_deadline_at AS executionDeadlineAt,
  automation_task_runs.status,
  automation_task_runs.claimed_at AS claimedAt,
  automation_task_runs.started_at AS startedAt,
  automation_task_runs.finished_at AS finishedAt,
  automation_task_runs.input_asset_id AS inputAssetId,
  automation_task_runs.input_versions_json AS inputVersionsJson,
  automation_task_runs.output_asset_id AS outputAssetId,
  automation_task_runs.output_version_id AS outputVersionId,
  automation_task_runs.output_checksum AS outputChecksum,
  automation_task_runs.delivery_status AS deliveryStatus,
  automation_task_runs.push_job_id AS pushJobId,
  automation_task_runs.result_summary AS resultSummary,
  automation_task_runs.error_message AS errorMessage,
  automation_task_runs.error_category AS errorCategory,
  automation_task_runs.retryable AS retryable,
  automation_task_runs.trace_id AS traceId,
  automation_task_runs.conversation_id AS conversationId,
  (SELECT name FROM automation_task_revisions revision_row WHERE revision_row.revision_id = automation_task_runs.revision_id LIMIT 1) AS taskName,
  automation_task_runs.lease_token AS leaseToken,
  automation_task_runs.lease_expires_at AS leaseExpiresAt,
  automation_task_runs.created_at AS createdAt,
  automation_task_runs.updated_at AS updatedAt
`;
export 

function normalizeAssetBinding(raw: Record<string, unknown>): AutomationTaskAssetBinding {
  const assetId = normalizeOpaqueId(String(raw.assetId ?? ""), "assetId");
  const role = raw.role === "update_target" ? "update_target" : raw.role === "input" ? "input" : null;
  const versionPolicy = raw.versionPolicy === "fixed" ? "fixed" : raw.versionPolicy === "latest" ? "latest" : null;
  if (!role || !versionPolicy) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "role/versionPolicy");
  const versionId = raw.versionId === undefined ? undefined : normalizeOpaqueId(String(raw.versionId), "versionId");
  if (versionPolicy === "latest" && versionId) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "latest cannot carry versionId");
  if (versionPolicy === "fixed" && !versionId) throw new AutomationTaskError("AUTOMATION_ASSET_BINDING_INVALID", "fixed requires versionId");
  return { assetId, role, versionPolicy, ...(versionId ? { versionId } : {}) };
}
export 

function normalizeOutputPolicy(raw: AutomationTaskOutputPolicy | Record<string, unknown> | undefined): AutomationTaskOutputPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { mode: "agent" };
  const value = raw as Record<string, unknown>;
  const mode = value.mode;
  if (mode === "none") return { mode: "none" };
  if (mode === "agent") return { mode: "agent" };
  if (mode === "create") {
    const format = String(value.format || "") as AssetFormat;
    const fileName = normalizeAssetFileNameForOutput(String(value.fileName || ""));
    if (!isAssetFormat(format) || assetFormatForFileName(fileName) !== format) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "create format/fileName mismatch");
    if (format === "csv") throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "new spreadsheet outputs must use xlsx");
    const titleTemplate = value.titleTemplate === undefined ? undefined : String(value.titleTemplate);
    if (titleTemplate && titleTemplate.length > 500) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "titleTemplate too long");
    return { mode: "create", format, fileName, ...(titleTemplate ? { titleTemplate } : {}) };
  }
  if (mode === "update") {
    const assetId = normalizeOpaqueId(String(value.assetId || ""), "assetId");
    if (value.versionPolicy !== "latest") throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "update requires latest versionPolicy");
    const expectedVersionId = value.expectedVersionId === undefined ? undefined : normalizeOpaqueId(String(value.expectedVersionId), "expectedVersionId");
    const rollover = normalizeRolloverPolicy(value.rollover);
    const expectedSchema = normalizeExpectedSchema(value.expectedSchema);
    return { mode: "update", assetId, versionPolicy: "latest", ...(expectedVersionId ? { expectedVersionId } : {}), ...(rollover ? { rollover } : {}), ...(expectedSchema ? { expectedSchema } : {}) };
  }
  throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "unsupported output mode");
}

function normalizeColumnRules(value: unknown, columnCount: number): Record<string, AutomationColumnRule> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "expectedSchema columnRules must be an object keyed by 1-based column number");
  }
  const rules: Record<string, AutomationColumnRule> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 1 || index > columnCount) {
      throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules key "${key}" must be a 1-based column number within columnCount`);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"] must be an object`);
    }
    const record = raw as Record<string, unknown>;
    const rule: AutomationColumnRule = {};
    if (record.kind !== undefined) {
      if (record.kind !== "number" && record.kind !== "date" && record.kind !== "text") {
        throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"].kind must be number|date|text`);
      }
      rule.kind = record.kind;
    }
    for (const listKey of ["enumValues", "allowMissing"] as const) {
      const list = record[listKey];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length > 500 || list.some((item) => typeof item !== "string" || !item.trim() || item.length > 120)) {
        throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"].${listKey} must be a string array (≤500 items, each 1-120 chars)`);
      }
      rule[listKey] = (list as string[]).map((item) => item.trim());
    }
    if (record.required !== undefined) {
      if (typeof record.required !== "boolean") {
        throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"].required must be a boolean`);
      }
      rule.required = record.required;
    }
    if (record.maxLength !== undefined) {
      if (typeof record.maxLength !== "number" || !Number.isInteger(record.maxLength) || record.maxLength < 1 || record.maxLength > 500) {
        throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"].maxLength must be an integer in [1,500]`);
      }
      rule.maxLength = record.maxLength;
    }
    if (record.balancedBrackets !== undefined) {
      if (typeof record.balancedBrackets !== "boolean") {
        throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", `expectedSchema columnRules["${key}"].balancedBrackets must be a boolean`);
      }
      rule.balancedBrackets = record.balancedBrackets;
    }
    if (Object.keys(rule).length > 0) rules[String(index)] = rule;
  }
  return Object.keys(rules).length > 0 ? rules : undefined;
}

function normalizeExpectedSchema(value: unknown): AutomationWorkbookSchema | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "expectedSchema must be an object");
  const record = value as Record<string, unknown>;
  const columnCount = record.columnCount;
  const headerRow = record.headerRow;
  if (typeof columnCount !== "number" || !Number.isInteger(columnCount) || columnCount < 1 || columnCount > 500) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "expectedSchema columnCount must be an integer in [1,500]");
  }
  if (typeof headerRow !== "number" || !Number.isInteger(headerRow) || headerRow < 1 || headerRow > 10) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "expectedSchema headerRow must be an integer in [1,10]");
  }
  const columnRules = normalizeColumnRules(record.columnRules, columnCount);
  if (record.header === undefined || record.header === null) {
    return { columnCount, headerRow, ...(columnRules ? { columnRules } : {}) };
  }
  if (!Array.isArray(record.header) || record.header.length !== columnCount || record.header.some((item) => typeof item !== "string")) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "expectedSchema header must be a string array of length columnCount");
  }
  return { columnCount, headerRow, header: record.header.map((item) => String(item).slice(0, 200)), ...(columnRules ? { columnRules } : {}) };
}
export 

function normalizeDeliveryPolicy(raw: AutomationTaskDeliveryPolicy | Record<string, unknown> | undefined): AutomationTaskDeliveryPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { mode: "none" };
  const value = raw as Record<string, unknown>;
  const hasValidity = value.validityMinutes !== undefined;
  if (hasValidity) {
    if (typeof value.validityMinutes !== "number" || !Number.isInteger(value.validityMinutes) || value.validityMinutes <= 0) {
      throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "delivery validityMinutes must be a positive integer");
    }
  }
  if (value.mode === "none") {
    if (hasValidity) throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "unsupported delivery policy");
    return { mode: "none" };
  }
  if (value.mode === "wechat_summary") {
    return hasValidity ? { mode: "wechat_summary", validityMinutes: value.validityMinutes as number } : { mode: "wechat_summary" };
  }
  if (value.mode === "wechat_on_condition" && value.conditionVersion === 1) {
    return hasValidity
      ? { mode: "wechat_on_condition", conditionVersion: 1, validityMinutes: value.validityMinutes as number }
      : { mode: "wechat_on_condition", conditionVersion: 1 };
  }
  throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "unsupported delivery policy");
}
export 

function selectRunByIdempotency(taskId: string, idempotencyKey: string): DbRunRow | undefined {
  return sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    WHERE task_id = ? AND (idempotency_key = ? OR idempotency_base_key = ?)
    ORDER BY attempt DESC, created_at DESC, run_id DESC
    LIMIT 1
  `).get(taskId, idempotencyKey, idempotencyKey) as DbRunRow | undefined;
}
export 

function selectRunById(runId: string, scope: AutomationScope): DbRunRow | undefined {
  return sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    WHERE run_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
  `).get(runId, scope.userId, scope.projectId, scope.instanceId) as DbRunRow | undefined;
}
export 

function selectActiveRun(taskId: string, scope: AutomationScope): DbRunRow | undefined {
  return sqlite.prepare(`
    SELECT ${RUN_SELECT}
    FROM automation_task_runs
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND status = 'running'
    ORDER BY claimed_at DESC, run_id DESC
    LIMIT 1
  `).get(taskId, scope.userId, scope.projectId, scope.instanceId) as DbRunRow | undefined;
}
export 

function readTaskLock(taskId: string, scope: AutomationScope): DbTaskLockRow | undefined {
  return sqlite.prepare(`
    SELECT active_run_id AS activeRunId,
           active_run_lease_token AS activeRunLeaseToken,
           active_run_lease_expires_at AS activeRunLeaseExpiresAt
    FROM automation_tasks
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
  `).get(taskId, scope.userId, scope.projectId, scope.instanceId) as DbTaskLockRow | undefined;
}
export 

function tryAcquireTaskLock(
  taskId: string,
  scope: AutomationScope,
  runId: string,
  leaseToken: string,
  leaseExpiresAt: string,
  now: string,
): boolean {
  const result = sqlite.prepare(`
    UPDATE automation_tasks
    SET active_run_id = ?, active_run_lease_token = ?, active_run_lease_expires_at = ?, updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      AND (
        active_run_id IS NULL
        OR active_run_lease_expires_at IS NULL
        OR active_run_lease_expires_at <= ?
      )
  `).run(
    runId,
    leaseToken,
    leaseExpiresAt,
    now,
    taskId,
    scope.userId,
    scope.projectId,
    scope.instanceId,
    now,
  );
  return result.changes > 0;
}
export 

function clearTaskLock(taskId: string, scope: AutomationScope, runId: string): void {
  sqlite.prepare(`
    UPDATE automation_tasks
    SET active_run_id = NULL, active_run_lease_token = NULL, active_run_lease_expires_at = NULL,
        updated_at = ?
    WHERE task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND active_run_id = ?
  `).run(nowIso(), taskId, scope.userId, scope.projectId, scope.instanceId, runId);
}
export 

function assertRunIdempotencyCompatible(
  existing: DbRunRow,
  revisionId: string,
  origin: AutomationTaskRunOrigin,
  scheduledFor: string | null,
  conversationId?: string | null,
): void {
  if (
    existing.revisionId !== revisionId
    || existing.origin !== origin
    || existing.scheduledFor !== scheduledFor
    // A retry may omit the conversation binding because the first claimant
    // creates the deterministic manual conversation after the DB claim.
    || (conversationId?.trim() && existing.conversationId !== conversationId.trim())
  ) {
    throw new AutomationTaskError("AUTOMATION_RUN_IDEMPOTENCY_CONFLICT", existing.idempotencyKey);
  }
}
export 

function isLeaseExpired(
  primaryExpiry: string | null | undefined,
  secondaryExpiry: string | null | undefined,
  claimedAt: string | null | undefined,
  nowMs: number,
): boolean {
  const expiry = primaryExpiry || secondaryExpiry;
  if (expiry) {
    const expiryMs = Date.parse(expiry);
    if (Number.isFinite(expiryMs)) return expiryMs <= nowMs;
  }
  const claimedMs = claimedAt ? Date.parse(claimedAt) : Number.NaN;
  return !Number.isFinite(claimedMs) || claimedMs + AUTOMATION_RUN_LEASE_MS <= nowMs;
}
export 

type DbAuditRow = {
  auditId: string;
  taskId: string;
  revisionId: string | null;
  runId: string | null;
  assetId: string | null;
  userId: string;
  projectId: string;
  instanceId: string;
  action: string;
  status: string;
  detailsJson: string;
  createdAt: string;
};
export 

function taskRecordFromRow(row: DbTaskRow, scope: AutomationScope): AutomationTaskRecord {
  const revision = findRevisionForTask(row, scope);
  return {
    ...scope,
    taskId: row.taskId,
    taskType: row.taskType ?? null,
    status: parseTaskStatus(row.status),
    currentRevision: row.currentRevision,
    currentRevisionId: row.currentRevisionId,
    nextRunAt: row.nextRunAt,
    consecutiveFailures: Number(row.consecutiveFailures || 0),
    revision: revisionRecordFromRow(revision),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
export 

function revisionRecordFromRow(row: DbRevisionRow): AutomationTaskRevisionRecord {
  const generic = row.instruction !== null || row.inputsJson !== null || row.outputJson !== null || row.deliveryJson !== null;
  return {
    userId: row.userId,
    projectId: row.projectId,
    instanceId: row.instanceId,
    revisionId: row.revisionId,
    taskId: row.taskId,
    revision: row.revision,
    name: row.name,
    description: row.description,
    instruction: row.instruction ?? "",
    schedule: parseScheduleJson(row.scheduleJson),
    inputs: generic ? parseBindingJson(row.inputsJson) : [],
    output: generic ? parseOutputJson(row.outputJson) : { mode: "none" },
    delivery: generic ? parseDeliveryJson(row.deliveryJson) : { mode: "none" },
    createdAt: row.createdAt,
  };
}

function parseBindingJson(value: string | null): AutomationTaskAssetBinding[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) throw new Error("bindings");
    return parsed.map((item) => normalizeAssetBinding(item as Record<string, unknown>));
  } catch {
    throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", "inputs");
  }
}
export 

function parseOutputJson(value: string | null): AutomationTaskOutputPolicy {
  try { return normalizeOutputPolicy(value ? JSON.parse(value) : undefined); }
  catch { throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", "output"); }
}

function parseDeliveryJson(value: string | null): AutomationTaskDeliveryPolicy {
  try { return normalizeDeliveryPolicy(value ? JSON.parse(value) : undefined); }
  catch { throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", "delivery"); }
}
export 

function runRecordFromRow(row: DbRunRow): AutomationTaskRunRecord {
  let inputVersions: Array<{ assetId: string; versionId: string; fileName?: string }> = [];
  if (row.inputVersionsJson) {
    try {
      const parsed = JSON.parse(row.inputVersionsJson);
      if (Array.isArray(parsed)) inputVersions = parsed
        .filter((item) => item && typeof item.assetId === "string" && typeof item.versionId === "string")
        .map((item) => ({
          assetId: item.assetId,
          versionId: item.versionId,
          ...(typeof item.fileName === "string" ? { fileName: item.fileName } : {}),
        }));
    } catch {
      throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", "input_versions_json");
    }
  }
  return {
    userId: row.userId,
    projectId: row.projectId,
    instanceId: row.instanceId,
    runId: row.runId,
    taskId: row.taskId,
    revisionId: row.revisionId,
    origin: parseRunOrigin(row.origin),
    idempotencyKey: row.idempotencyKey,
    attempt: Number.isInteger(row.attempt) && row.attempt > 0 ? row.attempt : 1,
    revision: Number.isInteger(row.revisionNumber) && row.revisionNumber > 0 ? row.revisionNumber : 1,
    leaseToken: row.leaseToken,
    leaseExpiresAt: row.leaseExpiresAt,
    scheduledFor: row.scheduledFor,
    executionDeadlineAt: row.executionDeadlineAt,
    status: parseRunStatus(row.status),
    claimedAt: row.claimedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    inputAssetId: row.inputAssetId,
    inputVersions,
    outputAssetId: row.outputAssetId,
    outputVersionId: row.outputVersionId,
    outputChecksum: row.outputChecksum,
    deliveryStatus: row.deliveryStatus as AutomationTaskRunRecord["deliveryStatus"],
    pushJobId: row.pushJobId,
    resultSummary: row.resultSummary,
    errorMessage: row.errorMessage,
    errorCategory: parseErrorCategory(row.errorCategory),
    retryable: row.retryable === null || row.retryable === undefined ? null : Boolean(row.retryable),
    traceId: row.traceId,
    conversationId: row.conversationId,
    ...(row.taskName ? { taskName: row.taskName } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
export 

function auditRecordFromRow(row: DbAuditRow): AutomationTaskAuditRecord {
  return {
    userId: row.userId,
    projectId: row.projectId,
    instanceId: row.instanceId,
    auditId: row.auditId,
    taskId: row.taskId,
    revisionId: row.revisionId,
    runId: row.runId,
    assetId: row.assetId,
    action: row.action,
    status: row.status,
    details: parseJsonObject(row.detailsJson),
    createdAt: row.createdAt,
  };
}
export 

function readTaskRow(taskId: string): DbTaskRow | undefined {
  return sqlite.prepare(`SELECT ${TASK_SELECT} FROM automation_tasks WHERE task_id = ?`).get(taskId) as DbTaskRow | undefined;
}
export 

function requireTaskRow(taskId: string, scope: AutomationScope): DbTaskRow {
  const row = readTaskRow(taskId);
  if (!row) throw new AutomationTaskError("AUTOMATION_TASK_NOT_FOUND", taskId);
  assertRowScope(row, scope);
  return row;
}
export 

function requireRevisionForTask(task: DbTaskRow, scope: AutomationScope): DbRevisionRow {
  const row = sqlite.prepare(`
    SELECT ${REVISION_SELECT}
    FROM automation_task_revisions
    WHERE task_id = ? AND revision = ? AND user_id = ? AND project_id = ? AND instance_id = ?
  `).get(task.taskId, task.currentRevision, scope.userId, scope.projectId, scope.instanceId) as DbRevisionRow | undefined;
  if (!row) throw new AutomationTaskError("AUTOMATION_REVISION_NOT_FOUND", `${task.taskId}:${task.currentRevision}`);
  return row;
}

function findRevisionForTask(task: DbTaskRow, scope: AutomationScope): DbRevisionRow {
  const row = task.currentRevisionId
    ? sqlite.prepare(`
        SELECT ${REVISION_SELECT}
        FROM automation_task_revisions
        WHERE revision_id = ? AND task_id = ? AND user_id = ? AND project_id = ? AND instance_id = ?
      `).get(task.currentRevisionId, task.taskId, scope.userId, scope.projectId, scope.instanceId) as DbRevisionRow | undefined
    : undefined;
  return row ?? requireRevisionForTask(task, scope);
}
export 

function requireRevisionById(revisionId: string, scope: AutomationScope, taskId?: string): DbRevisionRow {
  const id = normalizeOpaqueId(revisionId, "revisionId");
  const row = sqlite.prepare(`
    SELECT ${REVISION_SELECT}
    FROM automation_task_revisions
    WHERE revision_id = ?
  `).get(id) as DbRevisionRow | undefined;
  if (!row) throw new AutomationTaskError("AUTOMATION_REVISION_NOT_FOUND", id);
  assertRowScope(row, scope);
  if (taskId && row.taskId !== taskId) throw new AutomationTaskError("AUTOMATION_REVISION_NOT_FOUND", id);
  return row;
}
export 

function requireRunRow(runId: string, scope: AutomationScope): DbRunRow {
  const row = sqlite.prepare(`SELECT ${RUN_SELECT} FROM automation_task_runs WHERE run_id = ?`).get(runId) as DbRunRow | undefined;
  if (!row) throw new AutomationTaskError("AUTOMATION_RUN_NOT_FOUND", runId);
  assertRowScope(row, scope);
  return row;
}

function normalizeAssetFileName(value: string): string {
  const trimmed = value.trim();
  if (
    !trimmed
    || trimmed.length > 255
    || trimmed.includes("\u0000")
    || path.posix.isAbsolute(trimmed)
    || path.win32.isAbsolute(trimmed)
    || /[\\/]/.test(trimmed)
    || trimmed === "."
    || trimmed === ".."
  ) {
    throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "invalid output fileName");
  }
  return trimmed;
}

function normalizeAssetFileNameForOutput(value: string): string {
  try { return normalizeAssetFileName(value); }
  catch { throw new AutomationTaskError("AUTOMATION_INVALID_OUTPUT_POLICY", "invalid output fileName"); }
}

function isAssetFormat(value: string): value is AssetFormat {
  return ["markdown", "html", "csv", "xlsx", "pdf", "png", "jpeg", "webp", "svg"].includes(value);
}
export 

function normalizeAutomationSchedule(input: AutomationSchedule | Record<string, unknown>): AutomationSchedule {
  let value: unknown = input;
  if (typeof input === "string") {
    try { value = JSON.parse(input); } catch { throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "invalid JSON"); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "object required");
  const raw = value as Record<string, unknown>;
  const frequency = String(raw.frequency ?? raw.cadence ?? raw.kind ?? "").trim() as AutomationSchedule["frequency"];
  const time = String(raw.time ?? raw.timeOfDay ?? raw.at ?? "").trim();
  const timezoneValue = raw.timezone ?? raw.tz;
  const timezone = String(timezoneValue === undefined ? DEFAULT_AUTOMATION_TIMEZONE : timezoneValue).trim();
  if (!["daily", "trading_days", "weekdays", "weekly", "monthly"].includes(frequency)) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "unsupported frequency");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "time must be HH:mm");
  if (!timezone) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "timezone required");
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(); } catch { throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", `invalid timezone ${timezone}`); }
  const weekdaysValue = raw.weekdays ?? raw.daysOfWeek;
  let weekdays: number[] | undefined;
  if (weekdaysValue !== undefined) {
    if (!Array.isArray(weekdaysValue) || weekdaysValue.length === 0 || weekdaysValue.some((day) => !Number.isInteger(day) || Number(day) < 0 || Number(day) > 6)) {
      throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "weekdays must contain integers 0..6");
    }
    weekdays = [...new Set(weekdaysValue as number[])].sort((a, b) => a - b);
  }
  if (frequency === "weekly" && (!weekdays || weekdays.length === 0)) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "weekly weekdays required");
  const monthlyDayValue = raw.monthlyDay ?? raw.dayOfMonth;
  let monthlyDay: number | undefined;
  if (monthlyDayValue !== undefined) {
    if (!Number.isInteger(Number(monthlyDayValue)) || Number(monthlyDayValue) < 1 || Number(monthlyDayValue) > 28) {
      throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "monthlyDay must be an integer 1..28");
    }
    monthlyDay = Number(monthlyDayValue);
  }
  if (frequency === "monthly" && monthlyDay === undefined) throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "monthly monthlyDay required");
  const windowsValue = raw.windows ?? raw.intradayWindows;
  let windows: string[] | undefined;
  if (windowsValue !== undefined) {
    if (!Array.isArray(windowsValue) || windowsValue.length === 0 || windowsValue.some((window) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(window)))) {
      throw new AutomationTaskError("AUTOMATION_INVALID_SCHEDULE", "windows must be non-empty HH:mm strings");
    }
    windows = [...new Set(windowsValue.map(String))].sort();
  }
  return { ...raw, frequency, time, timezone, ...(weekdays ? { weekdays } : {}), ...(monthlyDay !== undefined ? { monthlyDay } : {}), ...(windows ? { windows } : {}) };
}
export 

function parseScheduleJson(value: string): AutomationSchedule {
  try { return normalizeAutomationSchedule(JSON.parse(value) as Record<string, unknown>); } catch (error) {
    if (error instanceof AutomationTaskError) throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", value);
    throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", "schedule");
  }
}
export 

function assertRowScope(row: { userId: string; projectId: string; instanceId: string }, scope: AutomationScope): void {
  if (row.userId !== scope.userId || row.projectId !== scope.projectId || row.instanceId !== scope.instanceId) {
    throw new AutomationTaskError("AUTOMATION_SCOPE_MISMATCH", "resource");
  }
}

function parseTaskStatus(value: string): AutomationTaskStatus {
  if (["paused", "active", "needs_attention", "archived", "deleted"].includes(value)) return value as AutomationTaskStatus;
  throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", value);
}
export 

function parseRunOrigin(value: string): AutomationTaskRunOrigin {
  if (value === "manual" || value === "scheduled") return value;
  throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", value);
}
export 

function parseRunStatus(value: string): AutomationTaskRunStatus {
  if (["running", "succeeded", "failed", "skipped", "cancelled"].includes(value)) return value as AutomationTaskRunStatus;
  throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", value);
}
