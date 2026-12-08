import { DEFAULT_PROJECT_ID } from "./user-context.js";
import { sqlite } from "../db/index.js";
import { upsertReviewMemoryRecord } from "./review-memory-store.js";

export interface DailyPlanRecord {
  planDate: string;
  generatedAt: string;
  summary?: string | null;
  content: string;
  /** 结构化元数据。 */
  data: unknown;
}

export interface DailyPlanBackend {
  /** upsert by (userId, instanceId, planDate)。 */
  upsert(userId: string, instanceId: string, plan: DailyPlanRecord): Promise<void>;
  /** 精确按 planDate 读。 */
  get(userId: string, instanceId: string, planDate: string): Promise<DailyPlanRecord | null>;
  /** 取 planDate < beforeDate 的最新一条。 */
  getPrevious(userId: string, instanceId: string, beforeDate: string): Promise<DailyPlanRecord | null>;
  /** 取 [startDate, endDate] 闭区间所有记录,按 planDate 倒序。 */
  listInRange(userId: string, instanceId: string, startDate: string, endDate: string): Promise<DailyPlanRecord[]>;
  /** 取最新一条。 */
  getLatest(userId: string, instanceId: string): Promise<DailyPlanRecord | null>;
}

export const dailyPlanBackend: DailyPlanBackend = {
  async upsert(userId, instanceId, plan) {
    const payload = JSON.stringify({
      plan_date: plan.planDate,
      generated_at: plan.generatedAt,
      summary: plan.summary ?? null,
      content: plan.content,
      data: plan.data ?? null,
    });
    const projectId = process.env.MASTRA_PROJECT_ID?.trim() || DEFAULT_PROJECT_ID;
    upsertReviewMemoryRecord({
      userId,
      projectId,
      instanceId,
      recordType: "daily_plan",
      businessKey: plan.planDate,
      recordId: `daily-plan-${userId}-${instanceId}-${plan.planDate}`,
      payload,
      sourcePath: "service-owned://daily-plans",
    });
  },

  async get(userId, instanceId, planDate) {
    const record = await readDailyPlan(userId, instanceId, planDate);
    return record;
  },

  async getPrevious(userId, instanceId, beforeDate) {
    const rows = readDailyRows(userId, instanceId)
      .filter((row) => row.planDate < beforeDate)
      .sort((a, b) => b.planDate.localeCompare(a.planDate));
    return rows[0] || null;
  },

  async listInRange(userId, instanceId, startDate, endDate) {
    return readDailyRows(userId, instanceId)
      .filter((row) => row.planDate >= startDate && row.planDate <= endDate)
      .sort((a, b) => b.planDate.localeCompare(a.planDate));
  },

  async getLatest(userId, instanceId) {
    return readDailyRows(userId, instanceId)
      .sort((a, b) => b.planDate.localeCompare(a.planDate))[0] || null;
  },
};

function readDailyRows(userId: string, instanceId: string): DailyPlanRecord[] {
  const rows = sqlite
    .prepare(
      "SELECT payload_json AS payloadJson FROM mastra_review_memory_records " +
        "WHERE user_id = ? AND project_id = ? AND instance_id = ? AND record_type = 'daily_plan'",
    )
    .all(userId, process.env.MASTRA_PROJECT_ID?.trim() || DEFAULT_PROJECT_ID, instanceId) as Array<{ payloadJson: string }>;
  return rows.map((row) => parseDailyPayload(row.payloadJson));
}

async function readDailyPlan(userId: string, instanceId: string, planDate: string): Promise<DailyPlanRecord | null> {
  return readDailyRows(userId, instanceId).find((row) => row.planDate === planDate) || null;
}

function parseDailyPayload(raw: string): DailyPlanRecord {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (
      !payload ||
      typeof payload.plan_date !== "string" ||
      typeof payload.generated_at !== "string" ||
      typeof payload.content !== "string"
    ) {
      throw new Error("daily plan payload is missing required fields");
    }
    return {
      planDate: payload.plan_date,
      generatedAt: payload.generated_at,
      summary: typeof payload.summary === "string" ? payload.summary : null,
      content: payload.content,
      data: payload.data ?? null,
    };
  } catch (error) {
    throw new Error(`MASTRA_PROJECTION_INVALID: daily plan payload is invalid: ${(error as Error).message}`);
  }
}
