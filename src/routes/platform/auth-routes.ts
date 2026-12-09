import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db/index.js";
import { platformUsers } from "../../db/schema.js";
import { consumeRequestRateLimit } from "../../lib/request-rate-limit.js";
import { authenticatePlatformUser, clearPlatformSessionCookie, getPlatformAuthContext, platformSessionCookie as persistentPlatformSessionCookie, recordPlatformAudit, revokePlatformSession } from "../../lib/platform-auth.js";
import { hashPlatformPassword, verifyPlatformPassword } from "../../lib/platform-password.js";
import { safe } from "./http.js";

export function registerAuthRoutes(app: FastifyInstance) {

  app.post<{ Body: { username?: string; password?: string } }>("/api/platform/auth/login", safe(async (request, reply) => {
    const body = request.body as { username?: string; password?: string } | undefined;
    const rate = consumeRequestRateLimit({
      key: "platform-login:" + String(request.ip || "unknown"),
      max: 10,
      windowMs: 60_000,
    });
    if (!rate.allowed) {
      return reply.header("retry-after", String(rate.retryAfterSeconds)).status(429).send({ ok: false, error: "login rate limit exceeded" });
    }
    const username = String(body?.username || "").trim();
    const password = String(body?.password || "");
    if (!username || !password || username.length > 128 || password.length > 256) {
      return reply.status(400).send({ ok: false, error: "username and password are required" });
    }
    const result = await authenticatePlatformUser({ username, password, request });
    if (!result.ok) {
      const status = result.error === "ACCOUNT_LOCKED" ? 423 : 401;
      return reply.status(status).send({ ok: false, error: "invalid platform credentials" });
    }
    reply.header("set-cookie", persistentPlatformSessionCookie(result.id));
    return {
      ok: true,
      user: {
        username: result.context.username,
        displayName: result.context.displayName,
        role: result.context.role,
      },
      mustChangePassword: result.mustChangePassword,
    };
  }));

  app.get("/api/platform/auth/me", safe(async (request, reply) => {
    const context = await getPlatformAuthContext(request);
    if (!context || context.authType === "service_token" || context.authType === "legacy_local") {
      return reply.status(401).send({ ok: false, error: "platform account session required" });
    }
    return {
      ok: true,
      user: {
        username: context.username,
        displayName: context.displayName,
        role: context.role,
        permissions: context.permissions.filter((item) => item !== "*"),
      },
    };
  }));

  app.post<{ Body: { currentPassword?: string; newPassword?: string } }>("/api/platform/auth/password", safe(async (request, reply) => {
    const body = request.body as { currentPassword?: string; newPassword?: string } | undefined;
    const context = await getPlatformAuthContext(request);
    if (!context || context.authType !== "account") {
      return reply.status(401).send({ ok: false, error: "platform account session required" });
    }
    const currentPassword = String(body?.currentPassword || "");
    const newPassword = String(body?.newPassword || "");
    if (newPassword.length < 8 || newPassword.length > 256) {
      return reply.status(400).send({ ok: false, error: "new password must be 8-256 characters" });
    }
    const rows = await db.select().from(platformUsers).where(eq(platformUsers.id, context.userId)).limit(1);
    const user = rows[0];
    if (!user || !verifyPlatformPassword(currentPassword, user.passwordHash)) {
      await recordPlatformAudit({
        request,
        context,
        action: "password_change",
        route: "/api/platform/auth/password",
        status: "failure",
        summary: { reason: "invalid_current_password" },
      });
      return reply.status(401).send({ ok: false, error: "invalid current password" });
    }
    const now = new Date().toISOString();
    await db.update(platformUsers)
      .set({ passwordHash: hashPlatformPassword(newPassword), mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, updatedAt: now })
      .where(eq(platformUsers.id, user.id));
    await recordPlatformAudit({
      request,
      context,
      action: "password_change",
      route: "/api/platform/auth/password",
      status: "allowed",
    });
    return { ok: true };
  }));

  app.post("/api/platform/auth/logout", safe(async (request, reply) => {
    const context = await getPlatformAuthContext(request);
    const revoked = await revokePlatformSession(request);
    if (context) {
      await recordPlatformAudit({
        request,
        context,
        action: "logout",
        route: "/api/platform/auth/logout",
        status: "allowed",
      });
    }
    reply.header("set-cookie", clearPlatformSessionCookie());
    return { ok: true, revoked };
  }));
}
