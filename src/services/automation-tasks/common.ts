import { sqlite } from "../../db/index.js";
import type { AutomationTaskRunStatus, AutomationErrorCategory, AutomationScope } from "./types.js";
import { MAX_TASK_NAME_LENGTH, MAX_DESCRIPTION_LENGTH, MAX_IDEMPOTENCY_KEY_LENGTH, AutomationTaskError } from "./types.js";

/** Instantiate a monthly rollover fileNamePattern for a date, e.g.
 * "{YYYY}年{MM}行业复盘表.xlsx" -> "2026年09月行业复盘表.xlsx". */

export function instantiateMonthlyFileName(pattern: string, now = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return pattern.replaceAll("{YYYY}", year).replaceAll("{MM}", month);
}

 function normalizeAutomationScope(input: AutomationScope): AutomationScope {
  const userId = normalizeScopePart(input?.userId, "userId");
  const instanceId = normalizeScopePart(input?.instanceId, "instanceId");
  const projectId = normalizeScopePart(input?.projectId, "projectId");
  return { userId, instanceId, projectId };
}
export 
/**
 * Validates the caller scope and, when an instance registry row exists, makes
 * sure the requested instance cannot be borrowed by another user/project.
 * Task rows still repeat all three scope columns so every resource query can
 * enforce the same boundary without relying on a caller-provided task ID.
 */
 function assertAutomationScope(input: AutomationScope): AutomationScope {
  const scope = normalizeAutomationScope(input);
  const instance = sqlite.prepare(
    `SELECT owner_user_id AS ownerUserId, project_id AS projectId FROM ai_instances WHERE id = ?`,
  ).get(scope.instanceId) as { ownerUserId: string; projectId: string } | undefined;
  if (instance && (instance.ownerUserId !== scope.userId || instance.projectId !== scope.projectId)) {
    throw new AutomationTaskError("AUTOMATION_SCOPE_MISMATCH", scope.instanceId);
  }
  return scope;
}
export 

function normalizeTaskName(value: string): string {
  const name = String(value ?? "").trim();
  if (!name || name.length > MAX_TASK_NAME_LENGTH) throw new AutomationTaskError("AUTOMATION_INVALID_NAME", name || "empty");
  return name;
}
export 

function normalizeDescription(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const description = String(value).trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) throw new AutomationTaskError("AUTOMATION_INVALID_DESCRIPTION", "description too long");
  return description || null;
}
export 

function normalizeTaskId(value: string): string {
  const taskId = normalizeOpaqueId(value, "taskId");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId)) throw new AutomationTaskError("AUTOMATION_INVALID_TASK_ID", taskId);
  return taskId;
}
export 

function normalizeOpaqueId(value: string, label: string): string {
  const result = String(value ?? "").trim();
  if (!result || result.length > 300 || /[\u0000-\u001f\u007f]/.test(result)) {
    throw new AutomationTaskError("AUTOMATION_INVALID_SCOPE", label);
  }
  return result;
}

function normalizeScopePart(value: string, label: string): string {
  return normalizeOpaqueId(value, label);
}
export 

function normalizeIdempotencyKey(value: string): string {
  const key = String(value ?? "").trim();
  if (!key || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new AutomationTaskError("AUTOMATION_RUN_IDEMPOTENCY_CONFLICT", key || "empty");
  return key;
}

const AUTOMATION_ERROR_CATEGORIES: AutomationErrorCategory[] = [
  "transient", "timeout", "dependency_unavailable", "invalid_input", "validation_failed",
  "scope_or_permission", "expired", "cancelled", "unknown",
];
export 

function normalizeExecutionDeadline(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Date.parse(String(value));
  if (!Number.isFinite(parsed)) throw new AutomationTaskError("AUTOMATION_INVALID_DEADLINE", "executionDeadlineAt");
  return new Date(parsed).toISOString();
}
export 

function parseErrorCategory(value: string | null | undefined): AutomationErrorCategory | null {
  if (value === null || value === undefined || value === "") return null;
  if (AUTOMATION_ERROR_CATEGORIES.includes(value as AutomationErrorCategory)) return value as AutomationErrorCategory;
  throw new AutomationTaskError("AUTOMATION_DATA_CORRUPT", value);
}
export 

function normalizeErrorCategory(value: AutomationErrorCategory | null | undefined, status: AutomationTaskRunStatus): AutomationErrorCategory | null {
  if (status === "succeeded") return null;
  if (value !== null && value !== undefined) {
    if (!AUTOMATION_ERROR_CATEGORIES.includes(value)) throw new AutomationTaskError("AUTOMATION_RUN_STATUS_INVALID", String(value));
    return value;
  }
  if (status === "failed") return "unknown";
  if (status === "cancelled") return "cancelled";
  return null;
}
export 

function defaultRetryable(category: AutomationErrorCategory | null, status: AutomationTaskRunStatus): boolean | null {
  if (status === "succeeded") return null;
  if (category === "expired" || category === "cancelled" || category === "invalid_input" || category === "validation_failed" || category === "scope_or_permission" || category === "dependency_unavailable") return false;
  if (status === "failed") return true;
  return null;
}
export 

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
export 

function sanitizeDetails(input?: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (/absolute|fullpath|base64|bytes/i.test(key)) continue;
    if (typeof value === "string") result[key] = value.slice(0, 500);
    else if (typeof value === "number" || typeof value === "boolean" || value === null) result[key] = value;
    else if (Array.isArray(value)) result[key] = value.slice(0, 20);
  }
  return result;
}
export 

function clipNullable(value: string | null | undefined, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  const clipped = String(value).trim().slice(0, maxLength);
  return clipped || null;
}
export 

function nowIso(): string { return new Date().toISOString(); }
