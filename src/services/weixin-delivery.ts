import { and, desc, eq, gt, inArray, lte } from "drizzle-orm";
import { db } from "../db/index.js";
import { channelIdentities, pushJobs, weixinDeliveryAttempts } from "../db/schema.js";

export type WeixinDeliveryReason =
  | "sent"
  | "no_connected_account"
  | "no_recent_conversation"
  | "account_mismatch"
  | "context_expired"
  | "session_expired"
  | "wechat_api_error";

export type WeixinDeliveryResult = {
  ok: boolean;
  reason: WeixinDeliveryReason;
  errorMessage?: string;
  conversationId?: string;
  /** 本 job 已成功发出的分片数：失败返回时 >0 = 部分成功，重试应跳过。 */
  sentChunks?: number;
};

export async function recordWeixinDeliveryAttempt(input: {
  userId: string;
  instanceId: string;
  pushJobId?: string;
  source: string;
  probe?: boolean;
  result: WeixinDeliveryResult;
}) {
  const now = new Date();
  const [identity] = await db
    .select({ externalAccountId: channelIdentities.externalAccountId, lastConversationId: channelIdentities.lastConversationId, lastInboundAt: channelIdentities.updatedAt })
    .from(channelIdentities)
    .where(and(eq(channelIdentities.userId, input.userId), eq(channelIdentities.channel, "weixin-mobile")))
    .orderBy(desc(channelIdentities.updatedAt))
    .limit(1);
  const lastInboundAt = identity?.lastInboundAt ?? null;
  const parsedInbound = lastInboundAt ? Date.parse(lastInboundAt) : Number.NaN;
  const elapsedSinceLastInboundMs = Number.isFinite(parsedInbound) ? Math.max(0, now.getTime() - parsedInbound) : null;
  await db.insert(weixinDeliveryAttempts).values({
    userId: input.userId,
    instanceId: input.instanceId,
    externalAccountId: identity?.externalAccountId ?? null,
    pushJobId: input.pushJobId,
    source: input.source,
    probe: input.probe ?? false,
    result: input.result.ok ? "sent" : "failed",
    reason: input.result.reason,
    errorMessage: input.result.errorMessage,
    conversationId: input.result.conversationId ?? identity?.lastConversationId ?? null,
    lastInboundAt,
    elapsedSinceLastInboundMs,
    createdAt: now.toISOString(),
  });
}

export async function getWeixinDeliveryHealth(userId: string, instanceId: string) {
  const [identity] = await db
    .select({ externalAccountId: channelIdentities.externalAccountId, lastConversationId: channelIdentities.lastConversationId, lastInboundAt: channelIdentities.updatedAt })
    .from(channelIdentities)
    .where(and(eq(channelIdentities.userId, userId), eq(channelIdentities.channel, "weixin-mobile")))
    .orderBy(desc(channelIdentities.updatedAt))
    .limit(1);
  const attempts = await db
    .select()
    .from(weixinDeliveryAttempts)
    .where(and(eq(weixinDeliveryAttempts.userId, userId), eq(weixinDeliveryAttempts.instanceId, instanceId)))
    .orderBy(desc(weixinDeliveryAttempts.createdAt))
    .limit(60);
  const lastInboundAt = identity?.lastInboundAt ?? null;
  const parsedInbound = lastInboundAt ? Date.parse(lastInboundAt) : Number.NaN;
  return {
    lastInboundAt,
    inboundAgeMs: Number.isFinite(parsedInbound) ? Math.max(0, Date.now() - parsedInbound) : null,
    estimatedExpiryAt: Number.isFinite(parsedInbound) ? new Date(parsedInbound + 24 * 60 * 60 * 1000).toISOString() : null,
    hasConversation: Boolean(identity?.lastConversationId),
    externalAccountId: identity?.externalAccountId ?? null,
    latestAttempt: attempts[0] ? summarize(attempts[0]) : null,
    recentAttempts: attempts.map(summarize),
    observedContextWindow: observedContextWindow(attempts, lastInboundAt),
  };
}

/**
 * 微信通道上可以挂起为 awaiting_user 的推送来源：挂起（push-queue）与挂起后恢复（本模块）
 * 必须是同一集合，否则会出现永远不被恢复的挂起消息，或恢复了本不该挂起的来源。
 */
export const DEFERABLE_SOURCES: ReadonlySet<string> = new Set(["scheduler", "onboarding_commit", "automation"]);

export async function resumeAwaitingWeixinDeliveries(userId: string, instanceId: string) {
  const now = new Date().toISOString();
  const expired = await db
    .update(pushJobs)
    .set({ status: "expired", terminalReason: "expired_while_awaiting_user", updatedAt: now })
    .where(and(
      eq(pushJobs.userId, userId),
      eq(pushJobs.instanceId, instanceId),
      eq(pushJobs.channel, "weixin-mobile"),
      eq(pushJobs.status, "awaiting_user"),
      lte(pushJobs.expiresAt, now),
    ));
  // 新入站消息建立了新的微信会话：只恢复业务有效期未过期的挂起消息。
  const resumed = await db
    .update(pushJobs)
    .set({ status: "retry", nextRetryAt: now, terminalReason: null, updatedAt: now })
    .where(and(
      eq(pushJobs.userId, userId),
      eq(pushJobs.instanceId, instanceId),
      eq(pushJobs.channel, "weixin-mobile"),
      inArray(pushJobs.source, [...DEFERABLE_SOURCES]),
      eq(pushJobs.status, "awaiting_user"),
      gt(pushJobs.expiresAt, now),
    ));
  return { resumed: resumed.changes, expired: expired.changes };
}

function observedContextWindow(attempts: Array<typeof weixinDeliveryAttempts.$inferSelect>, lastInboundAt: string | null) {
  if (!lastInboundAt) return null;
  const cycle = attempts.filter((attempt) => attempt.lastInboundAt === lastInboundAt && attempt.elapsedSinceLastInboundMs !== null);
  const accepted = cycle
    .filter((attempt) => attempt.result === "sent")
    .map((attempt) => attempt.elapsedSinceLastInboundMs as number);
  const rejected = cycle
    .filter((attempt) => attempt.reason === "context_expired")
    .map((attempt) => attempt.elapsedSinceLastInboundMs as number);
  if (accepted.length === 0 && rejected.length === 0) return null;
  return {
    lastAcceptedAfterInboundMs: accepted.length > 0 ? Math.max(...accepted) : null,
    firstContextRejectedAfterInboundMs: rejected.length > 0 ? Math.min(...rejected) : null,
  };
}

function summarize(attempt: typeof weixinDeliveryAttempts.$inferSelect) {
  return {
    result: attempt.result,
    reason: attempt.reason,
    probe: attempt.probe,
    elapsedSinceLastInboundMs: attempt.elapsedSinceLastInboundMs,
    createdAt: attempt.createdAt,
  };
}
