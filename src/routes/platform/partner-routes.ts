import type { FastifyInstance } from "fastify";
import { listProjectRuntimeContexts } from "../../platform/project-registry.js";
import { shanghaiDateKey, shanghaiDateOffset, shanghaiDayStartIso, percentile } from "./time.js";
import { partnerSourceQualitySummary, decodePartnerCursor, encodePartnerCursor, partnerCustomerKeyCandidates, cachedPartnerCustomerSnapshot, partnerCustomerSnapshot } from "./partner.js";
import { safe } from "./http.js";

export function registerPartnerRoutes(app: FastifyInstance) {

  app.get("/api/platform/partner/overview", safe(async (_request) => {
    const projects = await listProjectRuntimeContexts();
    const snapshots = await Promise.all(projects.map(cachedPartnerCustomerSnapshot));
    const todayDate = shanghaiDateKey();
    const todayStart = shanghaiDayStartIso(todayDate);
    const sevenDaysAgo = shanghaiDayStartIso(shanghaiDateOffset(-7));
    const sourceQuality = await partnerSourceQualitySummary();
    const customerKeys = new Set<string>();
    for (const item of snapshots) {
      if (customerKeys.has(item.customerKey)) throw new Error("PARTNER_CUSTOMER_KEY_COLLISION");
      customerKeys.add(item.customerKey);
    }
    const active7d = snapshots.filter((item) => item.lastActiveAt && item.lastActiveAt >= sevenDaysAgo).length;
    const onboardingCompleted = snapshots.filter((item) => item.onboardingStatus === "completed").length;
    const onboardingInProgress = snapshots.filter((item) => item.onboardingStatus === "drafting" || item.onboardingStatus === "committing").length;
    const onboardingException = snapshots.filter((item) => item.onboardingStatus === "exception").length;
    const tracesToday = snapshots.reduce((sum, item) => sum + item.traceCountToday, 0);
    const successfulToday = snapshots.reduce((sum, item) => sum + item.successfulTraceCountToday, 0);
    const elapsedToday = snapshots.flatMap((item) => item.responseElapsedToday);
    const pushAttemptsToday = snapshots.reduce((sum, item) => sum + item.pushAttemptCountToday, 0);
    const pushSentToday = snapshots.reduce((sum, item) => sum + item.pushSentCountToday, 0);
    const reviewsToday = snapshots.filter((item) => item.lastReviewAt && String(item.lastReviewAt).slice(0, 10) === todayDate).length;
    const qualityExceptions = snapshots.reduce((sum, item) => sum + item.errorCount7d + item.timeoutCount7d + item.repeatConfirmationCount7d, 0);
    const exceptions = [
      { type: "onboarding_stuck", count: onboardingInProgress, affectedCustomers: onboardingInProgress },
      { type: "onboarding_exception", count: onboardingException, affectedCustomers: onboardingException },
      { type: "push_failed", count: snapshots.filter((item) => item.failureCategory !== null).length, affectedCustomers: snapshots.filter((item) => item.failureCategory !== null).length },
      { type: "inactive_7d", count: snapshots.length - active7d, affectedCustomers: snapshots.length - active7d },
    ].filter((item) => item.count > 0);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      timeRange: {
        start: todayStart.slice(0, 10),
        end: todayDate,
        timezone: "Asia/Shanghai",
      },
      metrics: {
        customersTotal: snapshots.length,
        customersActivated: snapshots.filter((item) => item.assistantStatus === "active").length,
        activeCustomers7d: active7d,
        activeCustomers30d: snapshots.filter((item) => item.conversationCount30d > 0).length,
        onboardingCompleted,
        onboardingInProgress,
        onboardingException,
        conversationCountToday: tracesToday,
        conversationSuccessRateToday: tracesToday > 0 ? successfulToday / tracesToday : null,
        responseP50MsToday: percentile(elapsedToday, 0.5),
        responseP95MsToday: percentile(elapsedToday, 0.95),
        reviewCoverageToday: snapshots.length > 0 ? reviewsToday / snapshots.length : null,
        pushDeliveryRateToday: pushAttemptsToday > 0 ? pushSentToday / pushAttemptsToday : null,
        qualityExceptionCountToday: qualityExceptions,
        dataSourceExceptionCountToday: sourceQuality.countToday,
      },
      exceptions,
      dataQuality: {
        status: snapshots.length > 0 && sourceQuality.status === "ok" ? "ok" : "degraded",
        missing: snapshots.length > 0 ? [] : ["no active customer snapshots"],
        staleSources: sourceQuality.status === "ok" ? [] : ["market-data"],
      },
    };
  }));

  app.get("/api/platform/partner/customers", safe(async (request) => {
    const query = (request.query || {}) as { limit?: string; cursor?: string; status?: string; onboarding?: string; health?: string };
    const limit = Math.max(1, Math.min(Number(query.limit || 50), 50));
    const offset = decodePartnerCursor(query.cursor);
    const projects = await listProjectRuntimeContexts();
    const snapshots = await Promise.all(projects.map(cachedPartnerCustomerSnapshot));
    const filtered = snapshots.filter((item) => {
      if (query.status && item.assistantStatus !== query.status) return false;
      if (query.onboarding && item.onboardingStatus !== query.onboarding) return false;
      if (query.health && item.health !== query.health) return false;
      return true;
    });
    const ordered = filtered.sort((a, b) => a.customerKey.localeCompare(b.customerKey));
    const pageItems = ordered.slice(offset, offset + limit);
    const nextCursor = offset + limit < ordered.length ? encodePartnerCursor(offset + limit) : null;
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      page: { limit, cursor: query.cursor || null, nextCursor },
      filters: {
        status: query.status || "",
        onboarding: query.onboarding || "",
        health: query.health || "",
      },
      customers: pageItems.map((item) => ({
        customerKey: item.customerKey,
        customerLabel: item.customerLabel,
        assistantStatus: item.assistantStatus,
        onboardingStatus: item.onboardingStatus,
        missingSetupSteps: item.missingSetupSteps,
        wechatBound: item.wechatBound,
        pushReachable: item.pushReachable,
        lastInboundAt: item.lastInboundAt,
        lastOutboundAt: item.lastOutboundAt,
        lastActiveAt: item.lastActiveAt,
        conversationCount7d: item.conversationCount7d,
        lastReviewAt: item.lastReviewAt,
        lastPushStatus: item.lastPushStatus,
        notificationPreference: item.notificationPreference,
        enabledRuleCount: item.enabledRuleCount,
        health: item.health,
      })),
    };
  }));

  app.get("/api/platform/partner/customers/:customerKey/operations", safe(async (request, reply) => {
    const params = request.params as { customerKey: string };
    const projects = await listProjectRuntimeContexts();
    const project = projects.find((candidate) => partnerCustomerKeyCandidates(candidate.instanceId).includes(params.customerKey));
    const item = project ? await partnerCustomerSnapshot(project) : null;
    if (!item) return reply.status(404).send({ ok: false, error: "customer not found" });
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      customer: { customerKey: item.customerKey, customerLabel: item.customerLabel },
      setup: {
        onboardingStatus: item.onboardingStatus,
        portfolioConfigured: item.portfolioConfigured,
        strategyConfigured: item.strategyConfigured,
        reviewScheduleConfigured: item.reviewScheduleConfigured,
        notificationPreference: item.notificationPreference,
        enabledRuleCount: item.enabledRuleCount,
      },
      usage: {
        conversationCount7d: item.conversationCount7d,
        reviewCount30d: item.reviewCount30d,
        pushCount7d: item.pushCount7d,
      },
      delivery: {
        wechatBound: item.wechatBound,
        pushReachable: item.pushReachable,
        lastPushStatus: item.lastPushStatus,
        failureCategory: item.failureCategory,
      },
      quality: {
        timeoutCount7d: item.timeoutCount7d,
        errorCount7d: item.errorCount7d,
        repeatConfirmationCount7d: item.repeatConfirmationCount7d,
      },
    };
  }));

  app.get("/api/platform/partner/quality", safe(async () => {
    const snapshots = await Promise.all((await listProjectRuntimeContexts()).map(partnerCustomerSnapshot));
    const sourceQuality = await partnerSourceQualitySummary();
    const traceCount = snapshots.reduce((sum, item) => sum + item.traceCount7d, 0);
    const errors = snapshots.reduce((sum, item) => sum + item.errorCount7d, 0);
    const timeouts = snapshots.reduce((sum, item) => sum + item.timeoutCount7d, 0);
    const successful = Math.max(0, traceCount - errors - timeouts);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      items: [
        { type: "conversation_success", status: "observed", count: successful, rate: traceCount > 0 ? successful / traceCount : null, latestAt: new Date().toISOString(), affectedCustomers: snapshots.filter((item) => item.traceCount7d > 0).length },
        { type: "conversation_error", status: errors > 0 ? "attention" : "ok", count: errors, rate: traceCount > 0 ? errors / traceCount : null, latestAt: new Date().toISOString(), affectedCustomers: snapshots.filter((item) => item.errorCount7d > 0).length },
        { type: "conversation_timeout", status: timeouts > 0 ? "attention" : "ok", count: timeouts, rate: traceCount > 0 ? timeouts / traceCount : null, latestAt: new Date().toISOString(), affectedCustomers: snapshots.filter((item) => item.timeoutCount7d > 0).length },
        { type: "repeat_confirmation", status: "observed", count: snapshots.reduce((sum, item) => sum + item.repeatConfirmationCount7d, 0), rate: null, latestAt: new Date().toISOString(), affectedCustomers: snapshots.reduce((sum, item) => sum + item.repeatConfirmationAffected, 0) },
      ],
      dataQuality: {
        status: snapshots.length > 0 && sourceQuality.status === "ok" ? "ok" : "partial",
        missing: [
          ...(snapshots.length > 0 ? [] : ["no customer snapshots"]),
          ...(sourceQuality.status === "ok" ? [] : ["source-quality"]),
          ...(snapshots.some((item) => item.traceCount7d === 0) ? ["trace coverage"] : []),
        ],
      },
    };
  }));

  app.get("/api/platform/partner/runtime-health", safe(async () => {
    const snapshots = await Promise.all((await listProjectRuntimeContexts()).map(partnerCustomerSnapshot));
    const pushFailures = snapshots.filter((item) => item.failureCategory !== null).length;
    const reachable = snapshots.filter((item) => item.pushReachable).length;
    const sourceQuality = await partnerSourceQualitySummary();
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      items: [
        { type: "wechat_reachability", status: reachable === snapshots.length ? "ok" : "attention", count: reachable, affectedCustomers: snapshots.length - reachable, latestAt: new Date().toISOString() },
        { type: "push_delivery", status: pushFailures > 0 ? "attention" : "ok", count: pushFailures, affectedCustomers: pushFailures, latestAt: new Date().toISOString() },
        { type: "market_data", status: sourceQuality.status, count: sourceQuality.countToday, affectedCustomers: 0, latestAt: sourceQuality.latestAt },
      ],
      dataQuality: {
        status: sourceQuality.status,
        missing: sourceQuality.status === "ok" ? [] : ["source-quality"],
      },
    };
  }));
}
