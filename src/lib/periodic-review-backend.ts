import { DEFAULT_INSTANCE_ID, DEFAULT_USER_ID } from "./user-context.js";
import { sqlite } from "../db/index.js";
import { upsertReviewMemoryRecord } from "./review-memory-store.js";
import { DEFAULT_PROJECT_ID } from "./user-context.js";

export type PeriodicReviewKind = "weekly" | "monthly";

 interface PeriodicReviewRecord {
  kind: PeriodicReviewKind;
  reportKey: string;
  generatedAt: string;
  summary: string | null;
  content: string;
  /** 结构化元数据，含 publication（conversationId/scheduled）。 */
  data: unknown;
}

 interface PeriodicReviewBackend {
  upsert(userId: string, instanceId: string, record: PeriodicReviewRecord): Promise<void>;
  get(userId: string, instanceId: string, kind: PeriodicReviewKind, reportKey: string): Promise<PeriodicReviewRecord | null>;
}

/** R1: weekly 键格式 YYYY-MM-DD_weekly；monthly 键格式 YYYY-MM */
const WEEKLY_KEY_RE = /^\d{4}-\d{2}-\d{2}_weekly$/;
const MONTHLY_KEY_RE = /^\d{4}-\d{2}$/;

/**
 * R1: 校验 reportKey 是否符合 kind 的规范格式，且不含路径逃逸字符。
 * 返回 null 表示合法，否则返回错误描述。
 */
export function validateReportKey(kind: PeriodicReviewKind, reportKey: string): string | null {
  if (!reportKey || typeof reportKey !== "string") return "reportKey is required";
  // 通用路径逃逸防护
  if (/[/\\]|\.\.|^\.|[\x00-\x1f]/.test(reportKey)) {
    return `reportKey contains forbidden path characters: ${reportKey}`;
  }
  if (kind === "weekly" && !WEEKLY_KEY_RE.test(reportKey)) {
    return `weekly reportKey must match YYYY-MM-DD_weekly, got: ${reportKey}`;
  }
  if (kind === "monthly" && !MONTHLY_KEY_RE.test(reportKey)) {
    return `monthly reportKey must match YYYY-MM, got: ${reportKey}`;
  }
  return null;
}

const mastraPeriodicReviewBackend: PeriodicReviewBackend = {
  async upsert(userId, instanceId, record) {
    const keyError = validateReportKey(record.kind, record.reportKey);
    if (keyError) throw new Error(`periodicReviewBackend.upsert rejected: ${keyError}`);
    const projectId = process.env.MASTRA_PROJECT_ID?.trim() || DEFAULT_PROJECT_ID;
    const businessKey = `${record.kind}:${record.reportKey}`;
    const payload = JSON.stringify({ kind: record.kind, report_key: record.reportKey, generated_at: record.generatedAt, summary: record.summary ?? null, content: record.content, data: record.data ?? null });
    upsertReviewMemoryRecord({
      userId,
      projectId,
      instanceId,
      recordType: "periodic_review",
      businessKey,
      recordId: `periodic-review-${userId}-${instanceId}-${businessKey}`,
      payload,
      sourcePath: "service-owned://periodic-reviews",
    });
  },
  async get(userId, instanceId, kind, reportKey) {
    const projectId = process.env.MASTRA_PROJECT_ID?.trim() || DEFAULT_PROJECT_ID;
    const row = sqlite.prepare("SELECT payload_json AS payloadJson FROM mastra_review_memory_records WHERE user_id=? AND project_id=? AND instance_id=? AND record_type='periodic_review' AND business_key=? LIMIT 1")
      .get(userId, projectId, instanceId, `${kind}:${reportKey}`) as { payloadJson?: string } | undefined;
    if (!row) return null;
    try {
      const value = JSON.parse(row.payloadJson || "{}") as Record<string, unknown>;
      return { kind, reportKey, generatedAt: String(value.generated_at ?? ""), summary: typeof value.summary === "string" ? value.summary : null, content: String(value.content ?? ""), data: value.data ?? null };
    } catch { throw new Error("MASTRA_PROJECTION_INVALID: periodic review payload is invalid"); }
  },
};

export const periodicReviewBackend: PeriodicReviewBackend = mastraPeriodicReviewBackend;

export { DEFAULT_USER_ID as _defaultUser, DEFAULT_INSTANCE_ID as _defaultInstance };
