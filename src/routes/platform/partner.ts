import path from "node:path";
import { createHmac } from "node:crypto";
import { and, count, desc, eq, gte } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { alertRules, channelIdentities, channelIdentityInstances, agentTraces, pushJobs, users } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { listProjectRuntimeContexts, type AiProjectRuntimeContext } from "../../platform/project-registry.js";
import { WeixinMobileManager } from "../../channels/weixin-mobile.js";
import { config } from "../../lib/config.js";
import { planBackend, portfolioBackend, watchlistBackend } from "../../lib/data-backend.js";
import { mastraWorkspaceRegistry } from "../../mastra/workspace-registry.js";
import { getWeixinDeliveryHealth } from "../../services/weixin-delivery.js";
import { type PlatformPermission } from "../../lib/platform-auth.js";
import { weixinErrorCode } from "../../channels/weixin-shared.js";
import { readSourceQualityAlerts, traceIsSuccessful, repeatedConfirmationCount } from "./audit.js";
import { stableSuffix, shanghaiDateKey, shanghaiDateOffset, shanghaiDayStartIso } from "./time.js";

export const projectWeixinManagers = new Map<string, WeixinMobileManager>();
export function projectWeixinManager(project: AiProjectRuntimeContext) {
  const existing = projectWeixinManagers.get(project.instanceId);
  if (existing) {
    const state = existing.getState();
    if (state.backend === project.backend) return existing;
    try {
      existing.stop();
    } catch (error) {
      logger.warn(`Platform 项目微信监听重建失败: ${project.instanceId} ${(error as Error).message}`);
    }
    projectWeixinManagers.delete(project.instanceId);
  }
  const manager = new WeixinMobileManager({
    backend: project.backend,
    stateDir: path.join(config.weixin.stateDir, "project-weixin", project.instanceId.replace(/[^a-zA-Z0-9_-]/g, "-")),
    label: `${project.name}微信`,
    projectBinding: {
      projectId: project.legacyProjectId,
      instanceId: project.instanceId,
      ownerUserId: project.ownerUserId,
      ownerDisplayName: project.name,
      sharedUsers: project.projectType !== "invest-agent",
    },
  });
  projectWeixinManagers.set(project.instanceId, manager);
  return manager;
}

async function safePrivateAssetCount(label: string, project: AiProjectRuntimeContext, loader: () => Promise<unknown[]>): Promise<number> {
  try {
    return (await loader()).length;
  } catch (error) {
    logger.warn(`Platform private asset count skipped label=${label} user=${project.ownerUserId} instance=${project.instanceId}: ${(error as Error).message}`);
    return 0;
  }
}

async function channelBindingsForProject(project: AiProjectRuntimeContext) {
  const bindings = await db
    .select({
      id: channelIdentityInstances.id,
      channelIdentityId: channelIdentityInstances.channelIdentityId,
      userId: channelIdentities.userId,
      userDisplayName: users.displayName,
      channel: channelIdentities.channel,
      backend: channelIdentities.backend,
      externalAccountId: channelIdentities.externalAccountId,
      externalUserId: channelIdentities.externalUserId,
      isDefault: channelIdentityInstances.isDefault,
      updatedAt: channelIdentities.updatedAt,
    })
    .from(channelIdentityInstances)
    .innerJoin(channelIdentities, eq(channelIdentityInstances.channelIdentityId, channelIdentities.id))
    .leftJoin(users, eq(channelIdentities.userId, users.id))
    .where(eq(channelIdentityInstances.instanceId, project.instanceId))
    .orderBy(desc(channelIdentities.updatedAt));

  return bindings.map((binding) => ({
    id: binding.id,
    channelIdentityId: binding.channelIdentityId,
    userId: binding.userId,
    userDisplayName: binding.userDisplayName,
    channel: binding.channel,
    backend: binding.backend,
    externalAccountId: binding.externalAccountId,
    externalUserIdSuffix: stableSuffix(binding.externalUserId),
    isDefault: binding.isDefault,
    updatedAt: binding.updatedAt,
  }));
}
export async function summarizeInstance(project: AiProjectRuntimeContext) {
  const [
    ownerRows,
    channelBindings,
    traceRows,
    recentTraceRows,
    holdingRows,
    watchlistRows,
    planRows,
    alertRuleRows,
  ] = await Promise.all([
    db.select({ id: users.id, displayName: users.displayName, status: users.status }).from(users).where(eq(users.id, project.ownerUserId)).limit(1),
    channelBindingsForProject(project),
    db.select({ count: count() }).from(agentTraces).where(eq(agentTraces.instanceId, project.instanceId)),
    db
      .select({
        id: agentTraces.id,
        channel: agentTraces.channel,
        mode: agentTraces.mode,
        status: agentTraces.status,
        userText: agentTraces.userText,
        elapsedMs: agentTraces.elapsedMs,
        createdAt: agentTraces.createdAt,
      })
      .from(agentTraces)
      .where(eq(agentTraces.instanceId, project.instanceId))
      .orderBy(desc(agentTraces.createdAt))
      .limit(5),
    safePrivateAssetCount("portfolio", project, () => portfolioBackend.listActive(project.ownerUserId, project.instanceId)),
    safePrivateAssetCount("watchlist", project, () => watchlistBackend.list(project.ownerUserId, project.instanceId)),
    safePrivateAssetCount("plan", project, () => planBackend.list(project.ownerUserId, project.instanceId)),
    db.select({ count: count() }).from(alertRules).where(and(eq(alertRules.userId, project.ownerUserId), eq(alertRules.instanceId, project.instanceId))),
  ]);

  const owner = ownerRows[0] || {
    id: project.ownerUserId,
    displayName: project.ownerUserId,
    status: "unknown",
  };
  const projectRoot = await mastraWorkspaceRegistry.resolve({ userId: project.ownerUserId, projectId: project.projectId, instanceId: project.instanceId });
  return {
    projectId: project.legacyProjectId,
    aiProjectId: project.projectId,
    instanceId: project.instanceId,
    name: project.name,
    projectType: project.projectType,
    owner,
    backend: project.backend,
    skillBundleId: project.skillBundleId,
    status: project.status,
    dashboardType: project.dashboardType,
    permissions: project.permissions,
    resourceTypes: project.resourceTypes,
    allowedTools: project.allowedTools,
    config: project.config,
    workspace: {
      // Project roots are deliberately not disclosed in Platform payloads.
      path: undefined,
      exists: Boolean(projectRoot),
      identity: {
        userId: project.ownerUserId,
        tenantId: project.ownerUserId,
        projectId: project.projectId,
        instanceId: project.instanceId,
      },
    },
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    channelBindingCount: channelBindings.length,
    channelBindings,
    traceCount: traceRows[0]?.count ?? 0,
    recentTraces: recentTraceRows,
    holdingCount: holdingRows,
    watchlistCount: watchlistRows,
    planCount: planRows,
    alertRuleCount: alertRuleRows[0]?.count ?? 0,
  };
}

type PartnerOnboardingStatus = "not_started" | "drafting" | "committing" | "completed" | "exception" | "unknown";
/** 来源质量告警 jsonl 的一行里，partnerSourceQualitySummary 判定「今天」时读取的时间字段；文件内容未经校验，都可能缺失。 */
type SourceQualityAlertTimeFields = { createdAt?: string; timestamp?: string; date?: string };
export async function partnerSourceQualitySummary() {
  const todayKey = shanghaiDateKey();
  const alerts = readSourceQualityAlerts(10_000) as SourceQualityAlertTimeFields[];
  const todayAlerts = alerts.filter((item) => {
    const value = item?.createdAt || item?.timestamp || item?.date;
    return value && String(value).slice(0, 10) === todayKey;
  });
  const status = todayAlerts.length > 0 ? "degraded" : "unknown";
  return {
    countToday: todayAlerts.length,
    status,
    latestAt: todayAlerts[0]?.createdAt || todayAlerts[0]?.timestamp || shanghaiDayStartIso(todayKey),
  };
}
export function decodePartnerCursor(value: unknown) {
  if (!value) return 0;
  try {
    const offset = Number(Buffer.from(String(value), "base64url").toString("utf8"));
    return Number.isInteger(offset) && offset >= 0 ? offset : 0;
  } catch {
    return 0;
  }
}
export function encodePartnerCursor(offset: number) {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}
export function partnerCustomerKey(instanceId: string) {
  const secret = config.platform.anonymizationSecret;
  if (!secret) throw new Error("PLATFORM_ANONYMIZATION_SECRET_REQUIRED");
  return "cus_" + createHmac("sha256", secret).update(instanceId).digest("hex").slice(0, 12);
}
export function partnerCustomerKeyCandidates(instanceId: string) {
  const secrets = [config.platform.anonymizationSecret, config.platform.anonymizationPreviousSecret].filter(Boolean);
  if (secrets.length === 0) throw new Error("PLATFORM_ANONYMIZATION_SECRET_REQUIRED");
  return secrets.map((secret) => "cus_" + createHmac("sha256", secret).update(instanceId).digest("hex").slice(0, 12));
}

export async function assertPlatformPartnerKeySafety() {
  if (!config.platform.authEnabled) return;
  const projects = await listProjectRuntimeContexts();
  const seen = new Map<string, string>();
  for (const project of projects) {
    for (const customerKey of partnerCustomerKeyCandidates(project.instanceId)) {
      const existing = seen.get(customerKey);
      if (existing && existing !== project.instanceId) {
        throw new Error("PARTNER_CUSTOMER_KEY_COLLISION:" + customerKey);
      }
      seen.set(customerKey, project.instanceId);
    }
  }
}
export function partnerCustomerLabel(customerKey: string) {
  return "客户 " + customerKey.slice(-6);
}

function partnerOnboardingStatus(input: {
  files: Record<string, boolean>;
}): PartnerOnboardingStatus {
  if (Object.values(input.files).every(Boolean)) return "completed";
  if (Object.values(input.files).some(Boolean)) return "drafting";
  return "not_started";
}

function partnerFailureCategory(status: string | null | undefined, message: string | null | undefined) {
  if (status === "sent") return null;
  // context_expired（挂起等用户消息）与 session_expired（需重新扫码）处置不同，不能合并。
  const weixinCode = weixinErrorCode(message);
  if (weixinCode === "context_expired") return "context_expired";
  if (weixinCode === "session_expired") return "session_expired";
  const text = String(message || "").toLowerCase();
  if (text.includes("wechat") || text.includes("微信")) return "wechat_delivery_error";
  if (text.includes("timeout") || text.includes("超时")) return "timeout";
  if (status === "awaiting_user") return "awaiting_user";
  return status ? "delivery_failed" : null;
}

// Overview and customers both fan out one snapshot per project on every
// request; a short shared TTL keeps the two polling pages from recomputing
// the same per-customer aggregates (and re-hitting the weixin manager state)
// within one dashboard refresh window.
const PARTNER_SNAPSHOT_TTL_MS = 30_000;

const partnerSnapshotCache = new Map<string, { snapshot: Awaited<ReturnType<typeof partnerCustomerSnapshot>>; expiresAt: number }>();
export async function cachedPartnerCustomerSnapshot(project: AiProjectRuntimeContext) {
  const cached = partnerSnapshotCache.get(project.instanceId);
  if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
  const snapshot = await partnerCustomerSnapshot(project);
  partnerSnapshotCache.set(project.instanceId, { snapshot, expiresAt: Date.now() + PARTNER_SNAPSHOT_TTL_MS });
  return snapshot;
}
/** mastra_runtime_preferences.preferences_json 解析后，客户快照读取的那部分字段；完整载荷由 MastraUserPreferenceStore 写入。 */
type MastraPreferenceProjection = {
  notification?: { preference?: { mode?: string }; mode?: string };
};
export async function partnerCustomerSnapshot(project: AiProjectRuntimeContext) {
  const todayStart = shanghaiDayStartIso(shanghaiDateKey());
  const sevenDaysAgo = shanghaiDayStartIso(shanghaiDateOffset(-7));
  const thirtyDaysAgo = shanghaiDayStartIso(shanghaiDateOffset(-30));
  let mastraPreferences: MastraPreferenceProjection | null = null;
  let mastraOnboardingStatus: string | undefined;
  const files = (() => {
        const scope = [project.ownerUserId, project.projectId, project.instanceId];
        const portfolioProjection = sqlite.prepare("SELECT 1 AS present FROM mastra_portfolio_states WHERE user_id=? AND project_id=? AND instance_id=? LIMIT 1").get(...scope) as { present?: number } | undefined;
        const profileProjection = sqlite.prepare("SELECT 1 AS present FROM mastra_project_profiles WHERE user_id=? AND project_id=? AND instance_id=? LIMIT 1").get(...scope) as { present?: number } | undefined;
        const preferenceProjection = sqlite.prepare("SELECT preferences_json AS preferencesJson FROM mastra_runtime_preferences WHERE user_id=? AND project_id=? AND instance_id=? LIMIT 1").get(...scope) as { preferencesJson?: string } | undefined;
        if (preferenceProjection?.preferencesJson) {
          try {
            const parsed = JSON.parse(preferenceProjection.preferencesJson);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              mastraPreferences = parsed as MastraPreferenceProjection;
              const onboarding = parsed.onboardingState;
              if (onboarding && typeof onboarding === "object") mastraOnboardingStatus = typeof onboarding.status === "string" ? onboarding.status : undefined;
            }
          } catch {
            mastraPreferences = null;
          }
        }
        return {
          portfolio: Boolean(portfolioProjection),
          strategy: Boolean(profileProjection),
          reviewSchedule: Boolean(preferenceProjection),
          notification: Boolean(preferenceProjection),
        };
      })();

  // Counters are aggregated in SQL instead of pulling bounded row pages back
  // for JS filtering. Only the row sets that need per-row logic keep fetching:
  // today/7d traces (response elapsed series, success gate, repeat-confirmation
  // detection) stay narrow-columned.
  // 同步查询直接取值，只把真正异步的几项交给 Promise.all。
  const traceAgg = sqlite.prepare(`
      SELECT
        COUNT(*) AS traceCount30d,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS traceCountToday,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS traceCount7d,
        SUM(CASE WHEN created_at >= ? AND (status = 'timeout' OR (elapsed_ms IS NOT NULL AND elapsed_ms >= 30000)) THEN 1 ELSE 0 END) AS timeoutCount7d,
        SUM(CASE WHEN created_at >= ? AND (status = 'error' OR status = 'failed') THEN 1 ELSE 0 END) AS errorCount7d,
        MAX(created_at) AS latestTraceAt
      FROM agent_traces
      WHERE instance_id = ? AND created_at >= ?
    `).get(todayStart, sevenDaysAgo, sevenDaysAgo, sevenDaysAgo, project.instanceId, thirtyDaysAgo) as {
      traceCount30d: number | null;
      traceCountToday: number | null;
      traceCount7d: number | null;
      timeoutCount7d: number | null;
      errorCount7d: number | null;
      latestTraceAt: string | null;
    };
  const messageAgg = sqlite.prepare(`
      SELECT
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS messageCount7d,
        COUNT(*) AS messageCount30d,
        MAX(created_at) AS latestMessageAt
      FROM conversation_messages
      WHERE instance_id = ? AND created_at >= ?
    `).get(sevenDaysAgo, project.instanceId, thirtyDaysAgo) as {
      messageCount7d: number | null;
      messageCount30d: number | null;
      latestMessageAt: string | null;
    };
  const pushAgg = sqlite.prepare(`
      SELECT
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS pushCount7d,
        SUM(CASE WHEN created_at >= ? AND status = 'sent' THEN 1 ELSE 0 END) AS pushSentCountToday,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS pushAttemptCountToday
      FROM push_jobs
      WHERE instance_id = ? AND created_at >= ?
    `).get(sevenDaysAgo, todayStart, todayStart, project.instanceId, thirtyDaysAgo) as {
      pushCount7d: number | null;
      pushSentCountToday: number | null;
      pushAttemptCountToday: number | null;
    };
  const reviewRows = sqlite.prepare(
        "SELECT business_key AS planDate, json_extract(payload_json, '$.generated_at') AS generatedAt FROM mastra_review_memory_records " +
          "WHERE instance_id = ? AND record_type = 'daily_plan' ORDER BY business_key DESC LIMIT 30",
      )
      .all(project.instanceId) as Array<{ planDate: string; generatedAt: string | null }>;
  const [traceDetailRows, latestPush, ruleRows, bindingRows, delivery, weixinState] = await Promise.all([
    db.select({ status: agentTraces.status, elapsedMs: agentTraces.elapsedMs, userText: agentTraces.userText, createdAt: agentTraces.createdAt })
      .from(agentTraces)
      .where(and(eq(agentTraces.instanceId, project.instanceId), gte(agentTraces.createdAt, sevenDaysAgo)))
      .orderBy(desc(agentTraces.createdAt)),
    db.select({ status: pushJobs.status, sentAt: pushJobs.sentAt, createdAt: pushJobs.createdAt, lastError: pushJobs.lastError })
      .from(pushJobs)
      .where(and(eq(pushJobs.instanceId, project.instanceId), gte(pushJobs.createdAt, thirtyDaysAgo)))
      .orderBy(desc(pushJobs.createdAt))
      .limit(1),
    db.select({ count: count() })
      .from(alertRules)
      .where(and(eq(alertRules.instanceId, project.instanceId), eq(alertRules.enabled, true))),
    db.select({ count: count() })
      .from(channelIdentityInstances)
      .where(eq(channelIdentityInstances.instanceId, project.instanceId)),
    getWeixinDeliveryHealth(project.ownerUserId, project.instanceId).catch(() => null),
    Promise.resolve(projectWeixinManager(project).getState()).catch(() => null),
  ]);

  const onboardingStatus = mastraOnboardingStatus === "completed"
    ? "completed"
    : mastraOnboardingStatus === "queued" || mastraOnboardingStatus === "committing"
      ? "committing"
      : mastraOnboardingStatus === "collecting" || mastraOnboardingStatus === "confirmed"
        ? "drafting"
        : partnerOnboardingStatus({ files });
  const traceToday = traceDetailRows.filter((row) => row.createdAt >= todayStart);
  const trace7d = traceDetailRows;
  const traceCount7d = Number(traceAgg.traceCount7d || 0);
  const messageCount7d = Number(messageAgg.messageCount7d || 0);
  const latestTraceAt = traceAgg.latestTraceAt || null;
  const latestMessageAt = messageAgg.latestMessageAt || null;
  const lastActiveAt = [latestTraceAt, latestMessageAt, project.updatedAt].filter(Boolean).sort().reverse()[0] || null;
  const wechatBound = Number(bindingRows[0]?.count || 0) > 0;
  const pushReachable = Boolean(wechatBound && delivery?.hasConversation && weixinState?.stage === "connected");
  const missingSetupSteps = [
    !files.portfolio ? "portfolio" : null,
    !files.strategy ? "strategy" : null,
    !files.reviewSchedule ? "review_schedule" : null,
    !files.notification ? "notification_preference" : null,
  ].filter(Boolean) as string[];
  const failureCategory = partnerFailureCategory(latestPush[0]?.status, latestPush[0]?.lastError);
  const health = onboardingStatus === "exception"
    ? "blocked"
    : project.status !== "active" || (wechatBound && !pushReachable)
      ? "attention"
      : "ok";

  return {
    customerKey: partnerCustomerKey(project.instanceId),
    customerLabel: partnerCustomerLabel(partnerCustomerKey(project.instanceId)),
    assistantStatus: project.status,
    onboardingStatus,
    missingSetupSteps,
    wechatBound,
    pushReachable,
    lastInboundAt: delivery?.lastInboundAt || null,
    lastOutboundAt: latestPush[0]?.sentAt || latestPush[0]?.createdAt || null,
    lastActiveAt,
    conversationCountToday: traceToday.length,
    traceCount7d,
    conversationCount7d: Math.max(traceCount7d, messageCount7d),
    conversationCount30d: Math.max(Number(traceAgg.traceCount30d || 0), Number(messageAgg.messageCount30d || 0)),
    responseElapsedToday: traceToday.map((row) => row.elapsedMs).filter((value): value is number => typeof value === "number" && value >= 0),
    successfulTraceCountToday: traceToday.filter(traceIsSuccessful).length,
    traceCountToday: Number(traceAgg.traceCountToday || 0),
    reviewCount30d: reviewRows.filter((row) => row.planDate >= shanghaiDateOffset(-30)).length,
    lastReviewAt: reviewRows[0]?.generatedAt || reviewRows[0]?.planDate || null,
    pushCount7d: Number(pushAgg.pushCount7d || 0),
    pushSentCountToday: Number(pushAgg.pushSentCountToday || 0),
    pushAttemptCountToday: Number(pushAgg.pushAttemptCountToday || 0),
    lastPushStatus: latestPush[0]?.status || "none",
    failureCategory,
    notificationPreference: (() => {
      const mode = mastraPreferences?.notification && typeof mastraPreferences.notification === "object"
        ? String(mastraPreferences.notification.preference?.mode || mastraPreferences.notification.mode || "")
        : "";
      return mode === "active_watch" || mode === "evening_summary" || mode === "low_disturbance" ? mode : "unknown";
    })(),
    enabledRuleCount: Number(ruleRows[0]?.count || 0),
    health,
    portfolioConfigured: files.portfolio,
    strategyConfigured: files.strategy,
    reviewScheduleConfigured: files.reviewSchedule,
    notificationConfigured: files.notification,
    timeoutCount7d: Number(traceAgg.timeoutCount7d || 0),
    errorCount7d: Number(traceAgg.errorCount7d || 0),
    repeatConfirmationCount7d: repeatedConfirmationCount(trace7d),
    repeatConfirmationAffected: repeatedConfirmationCount(trace7d) > 0 ? 1 : 0,
  };
}
export function partnerRoutePermission(pathname: string, method: string): PlatformPermission | null {
  if (pathname.startsWith("/api/platform/auth/")) return null;
  if (pathname === "/api/platform/partner/overview") return "overview.read";
  if (pathname === "/api/platform/partner/customers" || pathname.startsWith("/api/platform/partner/customers/")) return "customers.read";
  if (pathname === "/api/platform/partner/quality") return "quality.read";
  if (pathname === "/api/platform/partner/runtime-health") return "operations.read";
  if (pathname === "/api/platform/audit/usage") return "cost.read";
  if (pathname === "/api/platform/audit/trace-coverage") return "admin_audit.read";
  if (pathname === "/api/platform/audit/run-diagnostic") return "admin_audit.read";
  if (pathname === "/api/platform/instances/" && method === "GET") return "customers.sensitive.read";
  if (pathname.includes("/investment-state")) return "customers.sensitive.read";
  if (pathname === "/api/platform/audit" || pathname === "/api/platform/automation-runs" || pathname === "/api/platform/rule-alerts") return "admin_audit.read";
  if (pathname === "/api/platform/source-quality") return "admin_audit.read";
  if (pathname === "/api/platform/mcp-tools/status") return "admin_audit.read";
  if (pathname.startsWith("/api/platform/mcp/servers/")) return "mcp.manage";
  if (method === "GET" && pathname === "/api/platform/instances") return "customers.sensitive.read";
  if (method === "POST" && pathname === "/api/platform/instances") return "instances.create";
  if (pathname.includes("/portal/credential")) return "portal.credential.issue";
  if (method === "DELETE" && pathname.startsWith("/api/platform/instances/")) return "instances.archive";
  if (pathname.includes("/reset-test")) return "instances.reset_test";
  if (pathname.includes("/weixin/connect/start") || pathname.includes("/weixin/listener/start")) return "weixin.connect";
  if (pathname.includes("/weixin/connect/stop")) return "weixin.disconnect";
  if (pathname.includes("/weixin/push/test")) return "weixin.test_push";
  if (pathname.includes("/workspace/ensure")) return "customers.sensitive.read";
  return "admin_audit.read";
}
