import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ConversationScopeError, chatViaConversationLog, getConversation, listConversations } from "../services/conversation-log.js";
import { DEFAULT_INSTANCE_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID, defaultInstanceIdForUser } from "../lib/user-context.js";
import { logger } from "../lib/logger.js";
import { AttachmentStoreError, type IncomingPortalAttachment } from "../lib/attachment-store.js";

export const PORTAL_HEALTH_CAPABILITIES = [
  "conversation.chat",
  "conversation.list",
  "conversation.get",
  "conversation.attachments",
  // The asset contract is the primary file surface in the Mastra runtime.
  "asset.list",
  "asset.get",
  "asset.version.get",
  "asset.versions.list",
  "asset.upload",
  "asset.archive",
  "asset.delete",
] as const;

function scopeFrom(input: {
  userId?: string;
  assistantId?: string;
  instanceId?: string;
  projectId?: string;
}) {
  const userId = input.userId?.trim() || DEFAULT_USER_ID;
  const instanceId = input.instanceId?.trim() || defaultInstanceIdForUser(userId);
  return {
    userId,
    projectId: input.projectId?.trim() || DEFAULT_PROJECT_ID,
    instanceId,
    assistantId: input.assistantId?.trim() || instanceId || DEFAULT_INSTANCE_ID,
  };
}

export function registerPortalRoutes(app: FastifyInstance) {
  const safe = (handler: (request: FastifyRequest, reply: FastifyReply) => unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await handler(request, reply);
      } catch (error) {
        if (error instanceof AttachmentStoreError) {
          return reply.status(400).send({
            ok: false,
            error: error.message,
            code: error.code,
            details: error.details,
          });
        }
        if (error instanceof ConversationScopeError) {
          return reply.status(403).send({ ok: false, error: "conversation does not belong to this scope", code: "CONVERSATION_SCOPE_MISMATCH" });
        }
        logger.error("Portal 本地接口失败:", error);
        return reply.status(500).send({
          ok: false,
          error: error instanceof Error ? error.message : "portal local api failed",
        });
      }
    };

  app.get("/api/portal/health", safe(async () => ({
    ok: true,
    mode: "local-runtime",
    capabilities: [...PORTAL_HEALTH_CAPABILITIES],
    timestamp: new Date().toISOString(),
  })));

  app.get<{
    Querystring: {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      channel?: "web" | "weixin-mobile";
      cursor?: string;
      limit?: string;
    };
  }>("/api/portal/conversations", safe(async (request) => {
    const query = request.query as {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      channel?: "web" | "weixin-mobile";
      cursor?: string;
      limit?: string;
    };
    const scope = scopeFrom(query);
    return {
      ok: true,
      ...listConversations({
        ...scope,
        channel: query.channel,
        cursor: query.cursor,
        limit: query.limit ? Number(query.limit) : undefined,
      }),
    };
  }));

  app.get<{
    Params: { conversationId: string };
    Querystring: {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      cursor?: string;
      limit?: string;
    };
  }>("/api/portal/conversations/:conversationId", safe(async (request) => {
    const query = request.query as {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      cursor?: string;
      limit?: string;
    };
    const params = request.params as { conversationId: string };
    const scope = scopeFrom(query);
    return {
      ok: true,
      ...getConversation({
        ...scope,
        conversationId: params.conversationId,
        cursor: query.cursor,
        limit: query.limit ? Number(query.limit) : undefined,
      }),
    };
  }));

  app.post<{
    Params: { conversationId: string };
    Body: {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      userMessageId?: string;
      text?: string;
      attachments?: IncomingPortalAttachment[];
      idempotencyKey?: string;
      clientSentAt?: string;
    };
  }>("/api/portal/conversations/:conversationId/messages", safe(async (request, reply) => {
    const body = request.body as {
      userId?: string;
      assistantId?: string;
      instanceId?: string;
      projectId?: string;
      userMessageId?: string;
      text?: string;
      attachments?: IncomingPortalAttachment[];
      idempotencyKey?: string;
      clientSentAt?: string;
    } | undefined;
    const params = request.params as { conversationId: string };
    const text = body?.text?.trim();
    const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
    if (!text && attachments.length === 0) {
      return reply.status(400).send({ ok: false, error: "text or attachments is required", code: "INVALID_REQUEST" });
    }
    const scope = scopeFrom(body || {});
    const result = await chatViaConversationLog({
      ...scope,
      conversationId: params.conversationId,
      userMessageId: body?.userMessageId,
      text,
      attachments,
      idempotencyKey: body?.idempotencyKey,
      clientSentAt: body?.clientSentAt,
    });
    return { ok: true, ...result };
  }));
}
