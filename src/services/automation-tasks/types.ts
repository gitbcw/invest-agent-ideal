import { type AutomationWorkbookSchema } from "../automation-spreadsheet.js";
import { type AssetFormat } from "../user-assets.js";

export 

const MAX_TASK_NAME_LENGTH = 200;

export const MAX_DESCRIPTION_LENGTH = 12_000;

export const MAX_IDEMPOTENCY_KEY_LENGTH = 500;
/**
 * A run owns the task execution lease for this long.  The lease is persisted
 * in SQLite, rather than kept in the scheduler process, so a different
 * process can recover a run after the owner disappears.  Deployments with a
 * known ACP upper bound may override this value, while keeping it bounded.
 */
// 2026-09-05：15 → 20 分钟（T-462）。attempt 预算 570s→840s（agent.ts 与
// generic-automation-runner.ts 同步）后，840 + 300 兜底 + 30 提交 = 1170s 超出
// 15 分钟租约；租约过短会经 resolveTurnExecutionBudget 把 attempt 收口回压
// 到剩余时间，预算放大不生效。
export const DEFAULT_AUTOMATION_RUN_LEASE_MS = 20 * 60 * 1000;

export const AUTOMATION_RUN_LEASE_MS = positiveInteger(process.env.AUTOMATION_TASK_LEASE_MS, DEFAULT_AUTOMATION_RUN_LEASE_MS);
export /** Re-schedule delay after a lease-expired scheduled run is terminalized
 * (process died mid-run): short enough to deliver the schedule intent the
 * same day, long enough not to fight a restart loop. */

const LEASE_EXPIRY_RETRY_DELAY_MS = 5 * 60 * 1000;

export type AutomationTaskStatus = "paused" | "active" | "needs_attention" | "archived" | "deleted";

export type AutomationTaskRunOrigin = "manual" | "scheduled";

export type AutomationTaskRunStatus = "running" | "succeeded" | "failed" | "skipped" | "cancelled";
export  type AutomationErrorCategory =
  | "transient"
  | "timeout"
  | "dependency_unavailable"
  | "invalid_input"
  | "validation_failed"
  | "scope_or_permission"
  | "expired"
  | "cancelled"
  | "unknown";
 type AutomationTaskVersionPolicy = "latest" | "fixed";
export 
 interface AutomationTaskAssetBinding {
  assetId: string;
  role: "input" | "update_target";
  versionPolicy: AutomationTaskVersionPolicy;
  versionId?: string;
}
export 
 type AutomationTaskOutputPolicy =
  | { mode: "none" }
  /** The Agent may update a latest-version input or create one related asset. */
  | { mode: "agent" }
  | { mode: "create"; format: AssetFormat; fileName: string; titleTemplate?: string }
  | {
      mode: "update";
      assetId: string;
      versionPolicy: "latest";
      expectedVersionId?: string;
      /** Monthly file rollover (T-317): when the month changes the run may
       * create the next monthly file and the task binding rolls to it. */
      rollover?: { kind: "monthly"; fileNamePattern: string };
      /** Persisted workbook schema contract (T-480): bound at task
       * create/edit from the target asset's current version (or supplied
       * explicitly); the runner fail-fasts before model execution when the
       * bound workbook no longer matches. */
      expectedSchema?: AutomationWorkbookSchema;
    };
export 
/** validityMinutes：推送的业务时效窗口（分钟）。挂起为 awaiting_user 后，
 * 只有仍在窗口内的 job 才会在用户回来时被 resume 补发；盘中盯盘等强时效
 * 简报必须配短窗口，否则会像 2026-09-03 事故那样把昨日简报次日补发。 */
 type AutomationTaskDeliveryPolicy =
  | { mode: "none" }
  | { mode: "wechat_summary"; validityMinutes?: number }
  | { mode: "wechat_on_condition"; conditionVersion: 1; validityMinutes?: number };

export interface AutomationScope {
  userId: string;
  instanceId: string;
  projectId: string;
}

export interface AutomationSchedule {
  frequency: "daily" | "trading_days" | "weekdays" | "weekly" | "monthly";
  time: string;
  timezone: string;
  weekdays?: number[];
  /** For monthly frequency: day of month 1..28 (avoids short-month overflow). */
  monthlyDay?: number;
  /** Additional same-day trigger points (HH:mm), e.g. market-watch intraday windows. */
  windows?: string[];
  [key: string]: unknown;
}
export 
 interface AutomationTaskRevisionRecord extends AutomationScope {
  revisionId: string;
  taskId: string;
  revision: number;
  name: string;
  description?: string | null;
  instruction: string;
  schedule: AutomationSchedule;
  inputs: AutomationTaskAssetBinding[];
  output: AutomationTaskOutputPolicy;
  delivery: AutomationTaskDeliveryPolicy;
  createdAt: string;
}

export interface AutomationTaskRecord extends AutomationScope {
  taskId: string;
  /** Registered scheduled task type; null for plain generic tasks. */
  taskType?: string | null;
  status: AutomationTaskStatus;
  currentRevision: number;
  currentRevisionId?: string | null;
  nextRunAt?: string | null;
  consecutiveFailures: number;
  revision: AutomationTaskRevisionRecord;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationListQuery {
  query?: string;
  statuses?: AutomationTaskStatus[];
  frequencies?: AutomationSchedule["frequency"][];
  deliveryModes?: AutomationTaskDeliveryPolicy["mode"][];
  outputModes?: AutomationTaskOutputPolicy["mode"][];
  cursor?: string;
  limit?: number;
}
export 
 interface AutomationTaskSummary extends AutomationTaskRecord {
  latestRun?: Pick<AutomationTaskRunRecord, "runId" | "status" | "origin" | "finishedAt" | "resultSummary" | "errorMessage" | "attempt">;
}

export interface AutomationTaskRunRecord extends AutomationScope {
  runId: string;
  taskId: string;
  revisionId: string;
  origin: AutomationTaskRunOrigin;
  idempotencyKey: string;
  /** Monotonic attempt number for recovery of an expired lease. */
  attempt: number;
  /** Revision number captured by this run; unlike the task's current revision, this never changes later. */
  revision: number;
  /** Opaque ownership token used to fence an old ACP process after recovery. */
  leaseToken?: string | null;
  leaseExpiresAt?: string | null;
  scheduledFor?: string | null;
  executionDeadlineAt?: string | null;
  status: AutomationTaskRunStatus;
  claimedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  inputAssetId?: string | null;
  inputVersions?: Array<{ assetId: string; versionId: string; fileName?: string }>;
  outputAssetId?: string | null;
  outputVersionId?: string | null;
  outputChecksum?: string | null;
  deliveryStatus?: "not_requested" | "pending" | "sent" | "suppressed" | "failed" | null;
  pushJobId?: string | null;
  resultSummary?: string | null;
  errorMessage?: string | null;
  errorCategory?: AutomationErrorCategory | null;
  retryable?: boolean | null;
  traceId?: string | null;
  conversationId?: string | null;
  /** Task name captured from the run's revision for global run history. */
  taskName?: string;
  createdAt: string;
  updatedAt: string;
}
export 
 interface AutomationTaskLookup extends AutomationScope {
  taskId: string;
}

export type AutomationBatchActionResultItem =
  | { taskId: string; ok: true; task: AutomationTaskRecord }
  | { taskId: string; ok: false; error: { code: string; message: string; retryable: boolean } };

export interface AutomationBatchActionResult {
  results: AutomationBatchActionResultItem[];
  correlationId: string;
}
export 
 interface AutomationTaskRunLookup extends AutomationScope {
  runId: string;
}
export 
 interface ClaimAutomationTaskRunInput extends AutomationScope {
  taskId: string;
  revisionId?: string;
  origin?: AutomationTaskRunOrigin;
  idempotencyKey: string;
  executionDeadlineAt?: string | null;
  scheduledFor?: string | null;
  conversationId?: string | null;
}
export 
 interface ClaimAutomationTaskRunResult {
  claimed: boolean;
  run: AutomationTaskRunRecord;
}
export 
 interface ExpireStaleScheduledAutomationTaskRunInput extends AutomationScope {
  taskId: string;
  revisionId?: string;
  idempotencyKey: string;
  scheduledFor: string;
  queueDelayMs: number;
  maxQueueDelayMs: number;
}
export 
 interface ExpireStaleScheduledAutomationTaskRunResult {
  expired: boolean;
  run: AutomationTaskRunRecord;
}
export 
 interface FinishAutomationTaskRunInput extends AutomationScope {
  runId: string;
  /** Optional fence token. Existing callers may omit it; the active DB lease is still required. */
  leaseToken?: string | null;
  status: Exclude<AutomationTaskRunStatus, "running">;
  resultSummary?: string | null;
  errorMessage?: string | null;
  errorCategory?: AutomationErrorCategory | null;
  retryable?: boolean | null;
  outputAssetId?: string | null;
  outputVersionId?: string | null;
  outputChecksum?: string | null;
  traceId?: string | null;
}

export class AutomationTaskError extends Error {
  constructor(
    public readonly code:
      | "AUTOMATION_INVALID_SCOPE"
      | "AUTOMATION_SCOPE_MISMATCH"
      | "AUTOMATION_TASK_NOT_FOUND"
      | "AUTOMATION_TASK_EXISTS"
      | "AUTOMATION_REVISION_NOT_FOUND"
      | "AUTOMATION_REVISION_CONFLICT"
      | "AUTOMATION_INVALID_TASK_ID"
      | "AUTOMATION_INVALID_NAME"
      | "AUTOMATION_INVALID_DESCRIPTION"
      | "AUTOMATION_INVALID_SCHEDULE"
      | "AUTOMATION_INVALID_TASK_TYPE"
      | "AUTOMATION_INVALID_DEADLINE"
      | "AUTOMATION_INVALID_OUTPUT_POLICY"
      | "AUTOMATION_ASSET_BINDING_INVALID"
      | "AUTOMATION_RUN_NOT_FOUND"
      | "AUTOMATION_RUN_IDEMPOTENCY_CONFLICT"
      | "AUTOMATION_RUN_ALREADY_FINISHED"
      | "AUTOMATION_RUN_STATUS_INVALID"
      | "AUTOMATION_RUN_LEASE_LOST"
      | "AUTOMATION_RUN_EXECUTION_DEADLINE_EXCEEDED"
      | "AUTOMATION_RUN_INVALID_RESULT"
      | "AUTOMATION_RUN_ZERO_WRITE_NO_DATA"
      | "ASSET_SUBMISSION_FAILED"
      | "AUTOMATION_TASK_BUSY"
      | "AUTOMATION_TASK_NOT_ACTIVE"
      | "AUTOMATION_TASK_NEEDS_ATTENTION"
      | "AUTOMATION_TASK_ARCHIVED"
      | "AUTOMATION_TASK_DELETED"
      | "AUTOMATION_BATCH_INVALID"
      | "AUTOMATION_INVALID_CURSOR"
      | "AUTOMATION_DATA_CORRUPT",
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(`${code}:${message}`);
    this.name = "AutomationTaskError";
  }
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
