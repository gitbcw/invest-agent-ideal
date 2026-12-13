import { and, asc, eq, lte } from "drizzle-orm";
import { db } from "../db/index.js";
import { pushJobs } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import {
  markDeliveryFallbackAttentionExpiredByRun,
  resolveDeliveryFallbackAttentionByRun,
} from "./attention-items.js";

type DeliveryJob = {
  id: string;
  originRunId?: string | null;
  userId: string;
  projectId: string;
  instanceId: string;
};

export async function syncAutomationDelivery(job: DeliveryJob, status: "pending" | "sent" | "failed"): Promise<void> {
  if (!job.originRunId) return;
  try {
    const { updateAutomationTaskRunDelivery } = await import("./automation-tasks.js");
    await updateAutomationTaskRunDelivery({
      userId: job.userId, projectId: job.projectId, instanceId: job.instanceId,
      runId: job.originRunId, status,
    });
  } catch (error) {
    logger.warn(`automation delivery status sync failed run=${job.originRunId}: ${(error as Error).message}`);
  }
  if (status === "pending") return;
  if (status === "sent") {
    try {
      resolveDeliveryFallbackAttentionByRun(
        { userId: job.userId, projectId: job.projectId, instanceId: job.instanceId },
        job.originRunId,
      );
    } catch (error) {
      logger.warn(`delivery fallback resolve failed run=${job.originRunId}: ${(error as Error).message}`);
    }
  }
  try {
    const { recordRunOutcome } = await import("./agent-space/tasks.js");
    recordRunOutcome({
      scope: { userId: job.userId, projectId: job.projectId, instanceId: job.instanceId },
      runId: job.originRunId,
      kind: status === "sent" ? "delivery_succeeded" : "delivery_failed",
      detail: { pushJobId: job.id },
      idempotencyKey: `automation:delivery:${job.originRunId}:${job.id}`,
      actor: "push-queue",
    });
  } catch (error) {
    logger.warn(`delivery outcome record failed run=${job.originRunId} job=${job.id}: ${(error as Error).message}`);
  }
}

export async function expireAwaitingPushJobs(options: {
  userId?: string;
  instanceId?: string;
  now?: Date;
  limit?: number;
} = {}): Promise<number> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const conditions = [
    eq(pushJobs.channel, "weixin-mobile"),
    eq(pushJobs.status, "awaiting_user"),
    lte(pushJobs.expiresAt, nowIso),
  ];
  if (options.userId) conditions.push(eq(pushJobs.userId, options.userId));
  if (options.instanceId) conditions.push(eq(pushJobs.instanceId, options.instanceId));
  const jobs = await db
    .select()
    .from(pushJobs)
    .where(and(...conditions))
    .orderBy(asc(pushJobs.expiresAt), asc(pushJobs.createdAt))
    .limit(options.limit ?? 20);

  let expired = 0;
  for (const job of jobs) {
    const claimed = await db
      .update(pushJobs)
      .set({ status: "expired", terminalReason: "expired_while_awaiting_user", nextRetryAt: nowIso, updatedAt: nowIso })
      .where(and(eq(pushJobs.id, job.id), eq(pushJobs.status, "awaiting_user")));
    if (claimed.changes === 0) continue;
    expired += 1;
    await syncAutomationDelivery(job, "failed");
    if (job.messageKind === "automation_summary" && job.originRunId) {
      try {
        markDeliveryFallbackAttentionExpiredByRun(
          { userId: job.userId, projectId: job.projectId, instanceId: job.instanceId },
          job.originRunId,
          nowIso,
        );
      } catch (error) {
        logger.warn(`delivery fallback expiry sync failed run=${job.originRunId}: ${(error as Error).message}`);
      }
    }
  }
  return expired;
}
