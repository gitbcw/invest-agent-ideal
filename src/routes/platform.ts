export { projectWeixinManagerForInstance, autoStartPlatformWeixinListeners, stopPlatformWeixinListeners } from "./platform/weixin-listeners.js";
export { assertPlatformPartnerKeySafety } from "./platform/partner.js";
import type { FastifyInstance } from "fastify";
import { logger } from "../lib/logger.js";
import { config } from "../lib/config.js";
import { getPlatformAuthContext, hasPlatformPermission, recordPlatformAudit } from "../lib/platform-auth.js";
import { partnerRoutePermission } from "./platform/partner.js";
import { registerAuthRoutes } from "./platform/auth-routes.js";
import { registerPartnerRoutes } from "./platform/partner-routes.js";
import { registerInstanceRoutes } from "./platform/instance-routes.js";
import { registerTelemetryRoutes } from "./platform/telemetry-routes.js";
import { registerMcpRoutes } from "./platform/mcp-routes.js";

export function registerPlatformRoutes(app: FastifyInstance) {

  app.addHook("preHandler", async (request: any, reply: any) => {
    // split 至少返回一段；取不到路径时按空路径处理，后续任何 /api/platform/ 前缀判断都不成立。
    const pathname = String(request.url || "").split("?")[0] ?? "";
    if (!pathname.startsWith("/api/platform/")) return;
    if (!config.platform.authEnabled && (
      pathname.startsWith("/api/platform/auth/") ||
      pathname.startsWith("/api/platform/partner/")
    )) {
      return reply.status(404).send({ ok: false, error: "platform auth surface disabled" });
    }
    if (pathname === "/api/platform/auth/login") return;

    const context = await getPlatformAuthContext(request);
    if (pathname.startsWith("/api/platform/auth/")) {
      if (!context) return reply.status(401).send({ ok: false, error: "platform authentication required" });
      request.platformAuth = context;
      return;
    }
    if (!context) return reply.status(401).send({ ok: false, error: "platform authentication required" });
    if (context.authType === "account" && context.mustChangePassword) {
      await recordPlatformAudit({
        request,
        context,
        action: "password_change_required",
        route: pathname,
        status: "denied",
        summary: { method: request.method },
      }).catch((error) => logger.warn("Platform 改密门槛审计写入失败: " + (error as Error).message));
      return reply.status(428).send({ ok: false, error: "password change required" });
    }

    const permission = partnerRoutePermission(pathname, String(request.method || "GET").toUpperCase());
    if (permission && !hasPlatformPermission(context, permission)) {
      try {
        await recordPlatformAudit({
          request,
          context,
          action: "permission_denied",
          route: pathname,
          permission,
          status: "denied",
          summary: { method: request.method },
        });
      } catch (error) {
        logger.error("Platform 拒绝审计写入失败:", error);
      }
      return reply.status(403).send({ ok: false, error: "platform permission denied", permission });
    }
    const customerMatch = pathname.match(/\/customers\/(cus_[a-f0-9]{12})/);
    try {
      await recordPlatformAudit({
        request,
        context,
        action: pathname.startsWith("/api/platform/partner/") ? "partner_read_aggregate" : "platform_route_access",
        route: pathname,
        permission: permission || undefined,
        targetCustomerKey: customerMatch?.[1],
        status: "allowed",
        summary: { method: request.method },
      });
    } catch (error) {
      logger.error("Platform 授权审计写入失败:", error);
      return reply.status(503).send({ ok: false, error: "platform audit unavailable" });
    }
    request.platformAuth = context;
  });
  registerAuthRoutes(app);
  registerPartnerRoutes(app);
  registerInstanceRoutes(app);
  registerTelemetryRoutes(app);
  registerMcpRoutes(app);
}
