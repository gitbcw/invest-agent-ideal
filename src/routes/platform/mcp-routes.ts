import type { FastifyInstance } from "fastify";
import { applyMcpServerOverride, clearMcpServerOverride, readAllMcpServerOverrides } from "../../services/mcp-control-plane.js";
import { getMcpRegistry } from "../../mcp/mcp-registry.js";
import { safe } from "./http.js";

export function registerMcpRoutes(app: FastifyInstance) {

  // ─── T-243 Phase 2: MCP server 运行时启停控制面 ─────────────────
  //
  // 启停模型:env 是启动基线 (activateIf 规则),DB 覆盖是运行时层 (优先级更高)。
  // 覆盖只作用于已注册的 server;未注册的拒绝 (不能凭空启用未配置的 server)。
  // 权限 mcp.manage:owner 自动拥有 (*),partner 默认无。

  app.get("/api/platform/mcp/servers", safe(async () => {
    const registry = getMcpRegistry();
    const overrides = new Map(readAllMcpServerOverrides().map((o) => [o.serverId, o]));
    const servers = registry.listRegistrations().map((reg) => {
      const override = overrides.get(reg.id);
      return {
        id: reg.id,
        owner: reg.owner,
        trustClass: reg.trustClass,
        sessionKinds: reg.sessionKinds,
        enabled: reg.enabled,
        hasOverride: Boolean(override),
        override: override ?? null,
      };
    });
    return { ok: true, updatedAt: new Date().toISOString(), servers };
  }));

  app.post<{ Params: { serverId: string }; Body: { reason?: string } }>(
    "/api/platform/mcp/servers/:serverId/disable",
    safe(async (request, reply) => {
      const params = request.params as { serverId: string };
      const body = request.body as { reason?: string } | undefined;
      const { serverId } = params;
      const ok = applyMcpServerOverride(serverId, false, body?.reason);
      if (!ok) return reply.status(404).send({ ok: false, error: `未注册的 MCP server: ${serverId} (需先配置 env 并激活)` });
      return { ok: true, serverId, enabled: false };
    }),
  );

  app.post<{ Params: { serverId: string } }>(
    "/api/platform/mcp/servers/:serverId/enable",
    safe(async (request, reply) => {
      const params = request.params as { serverId: string };
      const { serverId } = params;
      const ok = applyMcpServerOverride(serverId, true);
      if (!ok) return reply.status(404).send({ ok: false, error: `未注册的 MCP server: ${serverId} (需先配置 env 并激活)` });
      return { ok: true, serverId, enabled: true };
    }),
  );

  app.delete<{ Params: { serverId: string } }>(
    "/api/platform/mcp/servers/:serverId/override",
    safe(async (request) => {
      const params = request.params as { serverId: string };
      const { serverId } = params;
      const removed = clearMcpServerOverride(serverId);
      return { ok: true, serverId, removed };
    }),
  );
}
