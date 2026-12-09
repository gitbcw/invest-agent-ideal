import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildRunDiagnostic, loadDiagnosticCoverage, parseDiagnosticEntryType } from "../../services/run-diagnostic.js";
import { db } from "../../db/index.js";
import { aiInstances, users } from "../../db/schema.js";
import { listProjectRuntimeContexts } from "../../platform/project-registry.js";
import { config } from "../../lib/config.js";
import { readExternalMcpToolCallStats } from "../../services/external-mcp-observer.js";
import { loadAgentUsageSummary, type AgentUsageGroupBy, type AgentUsageSummaryRow } from "../../services/agent-usage.js";
import { readSourceQualityReports, readSourceQualityAlerts, parseAuditSince, loadAutomationRunAudit, loadAuditTimeline, loadTraceCoverage, loadAuditHealth, loadRuleAlertAudit } from "./audit.js";
import { partnerCustomerKey, partnerCustomerLabel } from "./partner.js";
import { safe } from "./http.js";

async function auditUsers() {
  const rows = await db
    .select({ id: users.id, displayName: users.displayName, status: users.status, updatedAt: users.updatedAt })
    .from(users)
    .innerJoin(aiInstances, eq(aiInstances.ownerUserId, users.id))
    .where(eq(aiInstances.status, "active"))
    .orderBy(desc(users.updatedAt))
    .limit(200);
  return rows;
}
export function registerTelemetryRoutes(app: FastifyInstance) {

  app.get<{ Querystring: { userId?: string; instanceId?: string; limit?: string; scope?: string; since?: string; issuesOnly?: string } }>("/api/platform/audit", safe(async (request) => {
    const query = request.query as { userId?: string; instanceId?: string; limit?: string; scope?: string; since?: string; issuesOnly?: string };
    const users = await auditUsers();
    const userId = query.userId?.trim();
    const instanceId = query.instanceId?.trim();
    const limit = Number(query.limit || 40);
    const scope = query.scope === "conversation" || query.scope === "push" ? query.scope : "all";
    const sinceIso = parseAuditSince(query.since);
    const issuesOnly = query.issuesOnly === "true";
    const timeline = await loadAuditTimeline({ userId, instanceId, limit, scope, sinceIso, issuesOnly });
    const instances = await listProjectRuntimeContexts({ ownerUserId: userId || undefined });
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      filters: { userId: userId || "", instanceId: instanceId || "", limit: timeline.limit, scope: timeline.scope, since: query.since?.trim() || "", issuesOnly },
      users,
      instances: instances.map((item) => ({
        instanceId: item.instanceId,
        name: item.name,
        ownerUserId: item.ownerUserId,
        backend: item.backend,
        status: item.status,
      })),
      items: timeline.items,
    };
  }));

  app.get<{ Querystring: { userId?: string; instanceId?: string; taskId?: string; status?: string; origin?: string; limit?: string; since?: string; issuesOnly?: string } }>("/api/platform/automation-runs", safe(async (request) => {
    const query = request.query as { userId?: string; instanceId?: string; taskId?: string; status?: string; origin?: string; limit?: string; since?: string; issuesOnly?: string };
    const users = await auditUsers();
    const userId = query.userId?.trim();
    const instanceId = query.instanceId?.trim();
    const instances = await listProjectRuntimeContexts({ ownerUserId: userId || undefined });
    const sinceIso = parseAuditSince(query.since);
    const issuesOnly = query.issuesOnly === "true";
    const audit = await loadAutomationRunAudit({
      userId,
      instanceId,
      taskId: query.taskId?.trim(),
      status: query.status?.trim(),
      origin: query.origin?.trim(),
      limit: Number(query.limit || 60),
      sinceIso,
      issuesOnly,
    });
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      filters: { userId: userId || "", instanceId: instanceId || "", taskId: query.taskId?.trim() || "", status: query.status?.trim() || "", origin: query.origin?.trim() || "", limit: audit.limit, since: query.since?.trim() || "", issuesOnly },
      users,
      instances: instances.map((item) => ({ instanceId: item.instanceId, name: item.name, ownerUserId: item.ownerUserId, status: item.status })),
      ...audit,
    };
  }));

  app.get<{ Querystring: { userId?: string; instanceId?: string; limit?: string } }>("/api/platform/rule-alerts", safe(async (request) => {
    const query = request.query as { userId?: string; instanceId?: string; limit?: string };
    const users = await auditUsers();
    const userId = query.userId?.trim();
    const instanceId = query.instanceId?.trim();
    const limit = Number(query.limit || 40);
    const instances = await listProjectRuntimeContexts({ ownerUserId: userId || undefined });
    const audit = await loadRuleAlertAudit({ userId, instanceId, limit });
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      filters: { userId: userId || "", instanceId: instanceId || "", limit: audit.limit },
      users,
      instances: instances.map((item) => ({
        instanceId: item.instanceId,
        name: item.name,
        ownerUserId: item.ownerUserId,
        backend: item.backend,
        status: item.status,
      })),
      ...audit,
    };
  }));

  app.get<{ Querystring: { userId?: string; instanceId?: string; days?: string; groupBy?: string } }>("/api/platform/audit/usage", safe(async (request) => {
    const query = request.query as { userId?: string; instanceId?: string; days?: string; groupBy?: string };
    const days = Math.max(1, Math.min(Number(query.days || 30), 365));
    const requestedGroupBy =
      query.groupBy === "user" ||
      query.groupBy === "instance" ||
      query.groupBy === "day"
        ? query.groupBy
        : "day";
    // Partner 只能按客户（实例）看拆分：明文 userId / instanceId 既不回显也不作为筛选条件，
    // 否则可以拿来探测某个账号或实例是否存在。
    const isPartner = request.platformAuth?.role === "partner";
    const userId = isPartner ? undefined : query.userId?.trim();
    const instanceId = isPartner ? undefined : query.instanceId?.trim();
    const groupBy = isPartner && requestedGroupBy === "user" ? "instance" : requestedGroupBy;
    const agentGroupBy: AgentUsageGroupBy = groupBy === "instance" || groupBy === "user" ? groupBy : "day";
    const instances = await listProjectRuntimeContexts({ ownerUserId: userId || undefined });
    const agentUsage = loadAgentUsageSummary({
      instances,
      userId,
      instanceId,
      days,
      groupBy: agentGroupBy,
    });
    if (isPartner) {
      const maskedGroups = (agentUsage.groups || []).map((group: AgentUsageSummaryRow) => {
        if (agentGroupBy === "instance" && group.bucket) {
          const customerKey = partnerCustomerKey(group.bucket);
          return { ...group, bucket: customerKey, customerLabel: partnerCustomerLabel(customerKey) };
        }
        return group;
      });
      return {
        ok: true,
        updatedAt: new Date().toISOString(),
        filters: { userId: "", instanceId: "", days, groupBy },
        agentUsage: { ...agentUsage, filters: { ...agentUsage.filters, userId: "", instanceId: "" }, groups: maskedGroups },
      };
    }
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      filters: { userId: userId || "", instanceId: instanceId || "", days, groupBy },
      agentUsage,
    };
  }));

  app.get<{ Querystring: { userId?: string; instanceId?: string; days?: string; healthDays?: string } }>("/api/platform/audit/trace-coverage", safe(async (request) => {
    const query = request.query as { userId?: string; instanceId?: string; days?: string; healthDays?: string };
    const userId = query.userId?.trim();
    const instanceId = query.instanceId?.trim();
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      filters: { userId: userId || "", instanceId: instanceId || "", days: Number(query.days || 30), healthDays: Number(query.healthDays || 7) },
      coverage: await loadTraceCoverage({ userId, instanceId, days: Number(query.days || 30) }),
      diagnosticCoverage: await loadDiagnosticCoverage(Number(query.days || 30)),
      health: await loadAuditHealth({ days: Number(query.healthDays || 7) }),
    };
  }));

  // WP3 运行诊断链：入口 ID → 全链路节点 + 缺失关联计数（显式 ID 关联，无时间邻近）。
  app.get<{ Querystring: { by?: string; id?: string } }>("/api/platform/audit/run-diagnostic", safe(async (request) => {
    const query = request.query as { by?: string; id?: string };
    const by = parseDiagnosticEntryType(query.by);
    const id = query.id?.trim();
    if (!id) throw new Error("query parameter id is required");
    return buildRunDiagnostic(by, id);
  }));

  app.get<{ Querystring: { reportLimit?: string; alertLimit?: string } }>("/api/platform/source-quality", safe(async (request) => {
    const query = request.query as { reportLimit?: string; alertLimit?: string };
    const reportLimit = Number(query.reportLimit || 14);
    const alertLimit = Number(query.alertLimit || 40);
    const health = { status: "retired", message: "service-owned market data providers have been retired; use external data MCP health instead" };
    const reports = readSourceQualityReports(reportLimit);
    const alerts = readSourceQualityAlerts(alertLimit);
    return {
      ok: true,
      updatedAt: new Date().toISOString(),
      sourceQualityDir: config.runtimeData.sourceQualityDir,
      health,
      reports,
      alerts,
    };
  }));

  // 读取 observer 写入的 external_mcp_tool_calls。
  app.get<{ Querystring: { days?: string } }>("/api/platform/mcp-tools/status", safe(async (request) => {
    const query = request.query as { days?: string };
    const summary = readExternalMcpToolCallStats({ days: Number(query.days) || undefined });
    return { ok: true, ...summary };
  }));
}
