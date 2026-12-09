import type { FastifyInstance } from "fastify";
import { renderPlatformPage, renderLoginShell } from "../../admin/platform-ui/unified-app.js";
import { sqlite } from "../../db/index.js";
import { logger } from "../../lib/logger.js";
import { beijingDateKey } from "../../lib/market-calendar.js";
import { createInvestAgentInstance, deleteInvestAgentInstance, getProjectRuntimeContext, listProjectRuntimeContexts, type AiProjectRuntimeContext } from "../../platform/project-registry.js";
import { config } from "../../lib/config.js";
import { planBackend, portfolioBackend, watchlistBackend } from "../../lib/data-backend.js";
import { dailyPlanBackend } from "../../lib/daily-plan-backend.js";
import { reviewViewpointBackend } from "../../lib/review-viewpoint-backend.js";
import { listWatchRules } from "../../services/watch-rules.js";
import { DEFAULT_INSTANCE_ID } from "../../lib/user-context.js";
import { mastraWorkspaceRegistry } from "../../mastra/workspace-registry.js";
import { createPlatformSession, hasPlatformSession, isLoopbackAddress, platformSessionCookie } from "../../lib/platform-session.js";
import { getWeixinDeliveryHealth, recordWeixinDeliveryAttempt } from "../../services/weixin-delivery.js";
import { getPlatformAuthContext } from "../../lib/platform-auth.js";
import { projectWeixinManager, summarizeInstance } from "./partner.js";
import { deletePlatformWeixinManager } from "./weixin-listeners.js";
import { safe } from "./http.js";

async function resetDefaultTestInstance(project: AiProjectRuntimeContext) {
  if (project.instanceId !== DEFAULT_INSTANCE_ID) {
    throw new Error("ONLY_DEFAULT_TEST_INSTANCE_CAN_RESET");
  }
  const now = new Date().toISOString();
  const userId = project.ownerUserId;
  const instanceId = project.instanceId;
  deletePlatformWeixinManager(instanceId);

  const userInstanceTables = [
    "portfolio",
    "watchlist",
    "stock_plans",
    "chat_history",
    "daily_plans",
    "methodology_profiles",
    "method_change_candidates",
    "review_viewpoints",
    "alert_events",
    "alert_signal_states",
    "trade_actions",
    "alert_rules",
    "sandbox_audit_logs",
    "pending_sandbox_confirmations",
    "conversation_tasks",
    "push_jobs",
    "scheduled_task_runs",
  ];
  const changes: Record<string, number> = {};
  const resetDb = sqlite.transaction(() => {
    const channelInstanceResult = sqlite.prepare(`
      DELETE FROM channel_identity_instances
      WHERE instance_id = ?
         OR channel_identity_id IN (SELECT id FROM channel_identities WHERE user_id = ?)
    `).run(instanceId, userId);
    changes.channel_identity_instances = channelInstanceResult.changes;

    const channelIdentityResult = sqlite.prepare("DELETE FROM channel_identities WHERE user_id = ?").run(userId);
    changes.channel_identities = channelIdentityResult.changes;

    // 旧表已随代码退役，但生产库在迁移前仍保留；只清当前库里实际存在的表。
    const existing = new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name));
    for (const table of userInstanceTables.filter((name) => existing.has(name))) {
      const result = sqlite.prepare(`DELETE FROM ${table} WHERE user_id = ? OR instance_id = ?`).run(userId, instanceId);
      changes[table] = result.changes;
    }

    const agentTraceResult = sqlite.prepare("DELETE FROM agent_traces WHERE user_id = ? OR instance_id = ?").run(userId, instanceId);
    changes.agent_traces = agentTraceResult.changes;

    sqlite.prepare("UPDATE users SET display_name = ?, status = 'active', updated_at = ? WHERE id = ?")
      .run("默认测试用户", now, userId);
    sqlite.prepare("UPDATE ai_instances SET name = ?, status = 'active', config = ?, updated_at = ? WHERE id = ?")
      .run("默认测试投资助手", JSON.stringify({ autoCreated: true, role: "default_test_instance", resetAt: now }), now, instanceId);
  });
  resetDb();

  await mastraWorkspaceRegistry.bootstrap({ userId, projectId: project.projectId, instanceId });
  const workspace: { backend: "mastra"; registered: true } = { backend: "mastra", registered: true };
  logger.info(`Platform 默认测试实例已重置 userId=${userId} instanceId=${instanceId}`);
  return {
    userId,
    instanceId,
    workspace,
    changes,
    resetAt: now,
  };
}

async function provisionPortalAccount(project: AiProjectRuntimeContext) {
  const res = await fetch(config.portal.distributionUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.portal.distributionToken}`,
    },
    body: JSON.stringify({
      username: project.ownerUserId,
      displayName: project.name,
      assistantId: project.instanceId,
      instanceId: project.instanceId,
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload.ok === false) {
    throw new Error(payload.error?.message || payload.error || `PORTAL_DISTRIBUTION_FAILED:${res.status}`);
  }
  return payload.data;
}
export function registerInstanceRoutes(app: FastifyInstance) {

  app.get("/platform", async (request, reply) => {
    // Rollback disables the new account/Partner surface. Keep the old loopback
    // compatibility page available, but never render a persisted account page
    // while the feature is disabled.
    if (!config.platform.authEnabled) {
      if (isLoopbackAddress(request.ip)) {
        if (!hasPlatformSession(request.headers.cookie)) {
          const session = createPlatformSession();
          reply.header("set-cookie", platformSessionCookie(session.id, session.maxAgeSeconds));
        }
        return reply.type("text/html; charset=utf-8").send(renderPlatformPage({
          role: "owner",
          portalPublicUrl: config.portal.publicUrl,
        }));
      }
      return reply.status(401).type("text/html; charset=utf-8").send(renderLoginShell());
    }
    const context = await getPlatformAuthContext(request);
    if (context?.authType === "account" && context.role === "partner") {
      return reply.type("text/html; charset=utf-8").send(renderPlatformPage({ role: "partner" }));
    }
    if (context?.authType === "account" && context.role === "owner" && context.mustChangePassword) {
      return reply.type("text/html; charset=utf-8").send(renderLoginShell());
    }
    if (context?.authType === "account" && context.role === "owner") {
      return reply.type("text/html; charset=utf-8").send(renderPlatformPage({
        role: "owner",
        portalPublicUrl: config.portal.publicUrl,
      }));
    }
    if (isLoopbackAddress(request.ip)) {
      if (!hasPlatformSession(request.headers.cookie)) {
        const session = createPlatformSession();
        reply.header("set-cookie", platformSessionCookie(session.id, session.maxAgeSeconds));
      }
      return reply.type("text/html; charset=utf-8").send(renderPlatformPage({
        role: "owner",
        portalPublicUrl: config.portal.publicUrl,
      }));
    }
    return reply.status(401).type("text/html; charset=utf-8").send(renderLoginShell());
  });

  app.get("/api/platform/instances", safe(async () => {
    const projects = await listProjectRuntimeContexts();
    const instances = await Promise.all(projects.map(summarizeInstance));
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      count: instances.length,
      instances,
    };
  }));

  app.post<{ Body: { userId?: string; displayName?: string; instanceName?: string } }>("/api/platform/instances", safe(async (request, reply) => {
    const body = request.body as { userId?: string; displayName?: string; instanceName?: string } | undefined;
    const userId = body?.userId?.trim();
    if (!userId) {
      return reply.status(400).send({ ok: false, error: "userId 必填" });
    }
    try {
      const project = await createInvestAgentInstance({
        userId,
        displayName: body?.displayName,
        instanceName: body?.instanceName,
        backend: config.agent.backend,
      });
      const portalCredential = await provisionPortalAccount(project);
      return {
        ok: true,
        updatedAt: new Date().toISOString(),
        instance: await summarizeInstance(project),
        portalCredential,
      };
    } catch (error) {
      if ((error as Error).message === "INVALID_USER_ID") {
        return reply.status(400).send({ ok: false, error: "userId 只能包含字母、数字、下划线和连字符，长度 2-64" });
      }
      throw error;
    }
  }));

  app.post<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/portal/credential", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") {
      return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    }
    const portalCredential = await provisionPortalAccount(project);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      portalCredential,
    };
  }));

  app.delete<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project) return reply.status(404).send({ ok: false, error: "实例不存在" });
    if (project.instanceId === "invest-agent-primary") {
      return reply.status(400).send({ ok: false, error: "主实例不能删除" });
    }
    deletePlatformWeixinManager(project.instanceId);
    const deleted = await deleteInvestAgentInstance(project.instanceId);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      deleted,
    };
  }));

  app.post<{ Params: { instanceId: string }; Body: { confirm?: string } }>("/api/platform/instances/:instanceId/reset-test", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const body = request.body as { confirm?: string } | undefined;
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project) return reply.status(404).send({ ok: false, error: "实例不存在" });
    if (project.instanceId !== DEFAULT_INSTANCE_ID) {
      return reply.status(400).send({ ok: false, error: "目前仅默认测试实例支持重置" });
    }
    if (body?.confirm !== "RESET_DEFAULT_TEST_INSTANCE") {
      return reply.status(400).send({ ok: false, error: "缺少重置确认" });
    }
    const reset = await resetDefaultTestInstance(project);
    const nextProject = await getProjectRuntimeContext(project.instanceId);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      reset,
      instance: await summarizeInstance(nextProject),
    };
  }));

  app.get<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/weixin/status", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档", status: "removed" });
    return {
      ...projectWeixinManager(project).getState(),
      delivery: await getWeixinDeliveryHealth(project.ownerUserId, project.instanceId),
    };
  }));

  app.post<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/weixin/connect/start", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    return projectWeixinManager(project).startLogin();
  }));

  app.post<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/weixin/listener/start", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    const manager = projectWeixinManager(project);
    await manager.ensureListenerStarted();
    return manager.getState();
  }));

  app.post<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/weixin/connect/stop", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project) return reply.status(404).send({ ok: false, error: "实例不存在" });
    const manager = projectWeixinManager(project);
    manager.stop();
    return manager.getState();
  }));

  app.post<{ Params: { instanceId: string }; Body: { message?: string } }>("/api/platform/instances/:instanceId/weixin/push/test", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const body = request.body as { message?: string } | undefined;
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    const manager = projectWeixinManager(project);
    const text = body?.message?.trim() || `测试提醒：${project.name} ${new Date().toLocaleString("zh-CN")}`;
    const result = await manager.pushTextDetailed(text, { userId: project.ownerUserId, instanceId: project.instanceId });
    await recordWeixinDeliveryAttempt({
      userId: project.ownerUserId,
      instanceId: project.instanceId,
      source: "platform_manual_probe",
      probe: true,
      result,
    });
    if (!result.ok) {
      return reply.status(409).send({
        ok: false,
        message: "微信探测未提交成功，请查看会话活性和失败原因。",
        delivery: await getWeixinDeliveryHealth(project.ownerUserId, project.instanceId),
        state: manager.getState(),
      });
    }
    return { ok: true, probe: true, delivery: await getWeixinDeliveryHealth(project.ownerUserId, project.instanceId), state: manager.getState() };
  }));

  app.post<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/workspace/ensure", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    await mastraWorkspaceRegistry.bootstrap({
      userId: project.ownerUserId,
      projectId: project.projectId,
      instanceId: project.instanceId,
    });
    const workspace = { backend: "mastra" as const, registered: true };
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      workspace,
      instance: await summarizeInstance(project),
    };
  }));

  app.get<{ Params: { instanceId: string } }>("/api/platform/instances/:instanceId/investment-state", safe(async (request, reply) => {
    const params = request.params as { instanceId: string };
    const project = await getProjectRuntimeContext(params.instanceId).catch(() => null);
    if (!project || project.status === "archived") return reply.status(404).send({ ok: false, error: "实例不存在或已归档" });
    const userId = project.ownerUserId;
    const instanceId = project.instanceId;
    const today = beijingDateKey();
    const startDate = beijingDateKey(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    const [holdings, watchlist, plans, watchRules, recentDailyPlans, recentViewpoints] = await Promise.all([
      portfolioBackend.listActive(userId, instanceId).catch(() => []),
      watchlistBackend.list(userId, instanceId).catch(() => []),
      planBackend.list(userId, instanceId).catch(() => []),
      listWatchRules(userId, instanceId).catch(() => []),
      dailyPlanBackend.listInRange(userId, instanceId, startDate, today).catch(() => []),
      reviewViewpointBackend.list(userId, instanceId, { limit: 5 }).catch(() => []),
    ]);
    const activeWatchRules = watchRules.filter((rule) => rule.enabled !== false);
    const openViewpoints = recentViewpoints.filter((viewpoint) => viewpoint.status === "open");
    const latestReview = recentDailyPlans.length > 0 ? recentDailyPlans[0] : null;
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      workspaceReady: true,
      instance: {
        instanceId,
        name: project.name,
        ownerUserId: userId,
      },
      summary: {
        holdingCount: holdings.length,
        watchlistCount: watchlist.length,
        planCount: plans.length,
        activeWatchRuleCount: activeWatchRules.length,
        totalWatchRuleCount: watchRules.length,
        latestReviewDate: latestReview?.planDate ?? null,
        openViewpointCount: openViewpoints.length,
      },
      holdings: holdings.slice(0, 12).map((row) => ({
        code: row.code,
        name: row.name,
        buyDate: row.buyDate,
        costPrice: row.costPrice ?? null,
      })),
      watchlist: watchlist.slice(0, 12).map((row) => ({
        code: row.code,
        name: row.name,
        reason: row.reason ?? null,
        addedAt: row.addedAt ?? null,
      })),
      plans: plans.slice(0, 12).map((row) => ({
        code: row.code,
        name: row.name,
        support: row.support ?? null,
        resistance: row.resistance ?? null,
        targetPrice: row.targetPrice ?? null,
        stopLoss: row.stopLoss ?? null,
        strategyKey: row.strategyKey ?? null,
      })),
      recentReviews: recentDailyPlans.slice(0, 5).map((row) => ({
        date: row.planDate,
        generatedAt: row.generatedAt,
        summary: row.summary ?? null,
      })),
      viewpoints: recentViewpoints.slice(0, 5).map((row) => ({
        id: row.id,
        sourceDate: row.sourceDate,
        view: row.view,
        status: row.status,
        expectedReviewDate: row.expectedReviewDate,
      })),
    };
  }));
}
