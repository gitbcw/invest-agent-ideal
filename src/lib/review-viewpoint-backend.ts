/**
 * 复盘观点(review_viewpoints)后端抽象。
 *
 * mastra 后端把观点状态写入 mastra_review_memory_records,是"state"而非"event stream":
 *   - 业务 key = `${sourceDate}:${viewpointId}`,因为 viewpointId 是用户手写(如 "v1"),跨日期可能重复
 *   - replaceByDate 是"按 sourceDate 整组替换"(重跑日复盘时,旧观点被新观点替换)
 *   - resolve 是"按 viewpointId 更新状态",不带 sourceDate 时取最新一条
 */

import { sqlite } from "../db/index.js";
import { upsertReviewMemoryRecord } from "./review-memory-store.js";

export type ViewpointStatus = "open" | "validated" | "invalidated" | "pending";

export interface ReviewViewpointRecord {
  /** 记录 id,mastra 路径为 record_id。 */
  id: string;
  userId: string;
  instanceId: string;
  sourceDate: string;
  viewpointId: string;
  view: string;
  reason: string;
  action: string;
  validation: string;
  expectedReviewDate: string;
  status: ViewpointStatus;
  resolution?: string | null;
  resolvedAt?: string | null;
  /** WP5.1 扩展:观点失效信号(用于周复盘自动回测)。空数组表示未声明。 */
  invalidationSignals: string[];
  /** WP5.1 扩展:置信度,对齐 decision_record schema。默认 "unknown"。 */
  confidence: "unknown" | "low" | "medium" | "high";
  /** WP5.1 扩展:任务类型,对齐 decision_record schema。默认 "daily_review"。 */
  taskType: string;
  /** WP5.1 扩展:决策类型,对齐 decision_record schema。默认 "viewpoint"。 */
  decisionType: string;
  createdAt: string;
  updatedAt: string;
}

/** 业务字段(无 id / 状态字段),供 replaceByDate 接收。 */
export interface ViewpointDraft {
  viewpointId: string;
  view: string;
  reason: string;
  action: string;
  validation: string;
  expectedReviewDate: string;
  /** WP5.1 扩展:可选失效信号。不传默认空数组。 */
  invalidationSignals?: string[];
  /** WP5.1 扩展:可选置信度。不传默认 "unknown"。 */
  confidence?: "unknown" | "low" | "medium" | "high";
}

export interface ReplaceByDateInput {
  userId: string;
  instanceId: string;
  sourceDate: string;
  /** 该 sourceDate 下要保留的全部 viewpoints,会替换原有同 sourceDate 的所有记录。 */
  viewpoints: ViewpointDraft[];
}

export interface ResolveInput {
  userId: string;
  instanceId: string;
  viewpointId: string;
  /** 可选:精确匹配的 sourceDate。不传则按 viewpointId 找最新一条。 */
  sourceDate?: string;
  status: "validated" | "invalidated" | "pending";
  resolution?: string | null;
}

export interface ListOptions {
  status?: ViewpointStatus;
  sourceDateFrom?: string;
  sourceDateTo?: string;
  expectedReviewDateTo?: string;
  limit?: number;
}

export interface ReviewViewpointBackend {
  /** 按 sourceDate 整组替换:删除该 sourceDate 全部记录,再插入 viewpoints。空数组相当于清空当天。 */
  replaceByDate(input: ReplaceByDateInput): Promise<ReviewViewpointRecord[]>;
  /** 按 viewpointId 更新状态。sourceDate 可选精确匹配。 */
  resolve(input: ResolveInput): Promise<ReviewViewpointRecord | null>;
  /** 列表查询,支持 status / sourceDate 范围 / expectedReviewDate 过滤,按 sourceDate desc + viewpointId desc。 */
  list(userId: string, instanceId: string, options: ListOptions): Promise<ReviewViewpointRecord[]>;
}

export const mastraReviewViewpointBackend: ReviewViewpointBackend = {
  async replaceByDate(input) {
    const now = new Date().toISOString();
    const projectId = process.env.MASTRA_PROJECT_ID?.trim() || "invest-agent";
    return sqlite.transaction(() => {
      sqlite.prepare("DELETE FROM mastra_review_memory_records WHERE user_id = ? AND project_id = ? AND instance_id = ? AND record_type = 'review_viewpoint_service_state' AND business_key LIKE ?").run(input.userId, projectId, input.instanceId, `${input.sourceDate}:%`);
      const recordsOut: ReviewViewpointRecord[] = [];
      for (const draft of input.viewpoints) {
        const payload = { viewpoint_id: draft.viewpointId, source_date: input.sourceDate, view: draft.view, reason: draft.reason, action: draft.action, validation: draft.validation, expected_review_date: draft.expectedReviewDate, status: "open", resolution: null, resolved_at: null, invalidation_signals: draft.invalidationSignals ?? [], confidence: draft.confidence ?? "unknown", task_type: "daily_review", decision_type: "viewpoint", created_at: now, updated_at: now };
        const recordId = `viewpoint-${input.userId}-${input.instanceId}-${input.sourceDate}-${draft.viewpointId}`;
        upsertReviewMemoryRecord({
          userId: input.userId,
          projectId,
          instanceId: input.instanceId,
          recordType: "review_viewpoint_service_state",
          businessKey: `${input.sourceDate}:${draft.viewpointId}`,
          recordId,
          payload,
          sourcePath: "service-owned://review-viewpoints",
        });
        recordsOut.push(mastraViewpointFromPayload(payload, input.userId, input.instanceId, recordId)!);
      }
      return recordsOut;
    })();
  },
  async resolve(input) {
    const current = (await this.list(input.userId, input.instanceId, { sourceDateFrom: input.sourceDate, sourceDateTo: input.sourceDate })).find((row) => row.viewpointId === input.viewpointId);
    if (!current) return null;
    const now = new Date().toISOString();
    const projectId = process.env.MASTRA_PROJECT_ID?.trim() || "invest-agent";
    const payload = { viewpoint_id: current.viewpointId, source_date: current.sourceDate, view: current.view, reason: current.reason, action: current.action, validation: current.validation, expected_review_date: current.expectedReviewDate, status: input.status, resolution: input.resolution ?? null, resolved_at: input.status === "pending" ? null : now, invalidation_signals: current.invalidationSignals, confidence: current.confidence, task_type: current.taskType, decision_type: current.decisionType, created_at: current.createdAt, updated_at: now };
    sqlite.prepare("UPDATE mastra_review_memory_records SET payload_json = ?, source_checksum = ?, created_at = ? WHERE record_id = ? AND user_id = ? AND project_id = ? AND instance_id = ? AND record_type = 'review_viewpoint_service_state'").run(JSON.stringify(payload), `service:${now}`, now, current.id, input.userId, projectId, input.instanceId);
    return mastraViewpointFromPayload(payload, input.userId, input.instanceId, current.id);
  },
  async list(userId, instanceId, options) {
    const rows = sqlite.prepare(
      "SELECT record_id AS recordId, payload_json AS payloadJson FROM mastra_review_memory_records " +
        "WHERE user_id = ? AND project_id = ? AND instance_id = ? AND record_type = 'review_viewpoint_service_state' " +
        "ORDER BY created_at DESC, record_id DESC",
    ).all(userId, process.env.MASTRA_PROJECT_ID?.trim() || "invest-agent", instanceId) as Array<{ recordId: string; payloadJson: string }>;
    const result: ReviewViewpointRecord[] = [];
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
        const parsed = mastraViewpointFromPayload(payload, userId, instanceId, row.recordId);
        if (!parsed) continue;
        if (options.status && parsed.status !== options.status) continue;
        if (options.sourceDateFrom && parsed.sourceDate < options.sourceDateFrom) continue;
        if (options.sourceDateTo && parsed.sourceDate > options.sourceDateTo) continue;
        if (options.expectedReviewDateTo && parsed.expectedReviewDate > options.expectedReviewDateTo) continue;
        result.push(parsed);
      } catch {
        // Invalid historical rows are not promoted into runtime state.
      }
    }
    result.sort((a, b) => b.sourceDate.localeCompare(a.sourceDate) || b.viewpointId.localeCompare(a.viewpointId));
    return options.limit ? result.slice(0, options.limit) : result;
  },
};

function mastraViewpointFromPayload(payload: Record<string, unknown>, userId: string, instanceId: string, id: string): ReviewViewpointRecord | null {
  const value = (key: string) => payload[key];
  if (typeof value("viewpoint_id") !== "string" || typeof value("source_date") !== "string" || typeof value("view") !== "string") return null;
  return {
    id,
    userId,
    instanceId,
    sourceDate: value("source_date") as string,
    viewpointId: value("viewpoint_id") as string,
    view: value("view") as string,
    reason: typeof value("reason") === "string" ? value("reason") as string : "",
    action: typeof value("action") === "string" ? value("action") as string : "",
    validation: typeof value("validation") === "string" ? value("validation") as string : "",
    expectedReviewDate: typeof value("expected_review_date") === "string" ? value("expected_review_date") as string : "",
    status: value("status") === "validated" || value("status") === "invalidated" || value("status") === "pending" ? value("status") as ViewpointStatus : "open",
    resolution: typeof value("resolution") === "string" ? value("resolution") as string : null,
    resolvedAt: typeof value("resolved_at") === "string" ? value("resolved_at") as string : null,
    invalidationSignals: Array.isArray(value("invalidation_signals")) ? value("invalidation_signals") as string[] : [],
    confidence: value("confidence") === "low" || value("confidence") === "medium" || value("confidence") === "high" ? value("confidence") as "low" | "medium" | "high" : "unknown",
    taskType: typeof value("task_type") === "string" ? value("task_type") as string : "daily_review",
    decisionType: typeof value("decision_type") === "string" ? value("decision_type") as string : "viewpoint",
    createdAt: typeof value("created_at") === "string" ? value("created_at") as string : "",
    updatedAt: typeof value("updated_at") === "string" ? value("updated_at") as string : "",
  };
}

export const reviewViewpointBackend: ReviewViewpointBackend = mastraReviewViewpointBackend;
