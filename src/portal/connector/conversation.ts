import { cancelConversationChat, chatViaConversationLog, getConversation, listConversations, setConversationMessageFeedback } from "../../services/conversation-log.js";
import { ConversationContextRefError, resolveConversationContextRefs } from "../../services/conversation-context-refs.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import { progressForwarders } from "./relay.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope } from "./scope.js";

export async function handleConversationCommand(scope: ConnectorScope,  commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  // 未校验字段原样透传给服务层（由服务层归一或校验），类型按服务层入参声明。
  switch (message.type) {
    case TYPES.CONVERSATION_LIST:
      return finish(ok(message.type, message.requestId, listConversations({
        ...commandScope,
        cursor: message.payload?.cursor as string | undefined,
        limit: message.payload?.limit as number | undefined,
      })));
    case TYPES.CONVERSATION_GET:
      return finish(ok(message.type, message.requestId, getConversation({
        ...commandScope,
        conversationId: String(message.payload?.conversationId || ""),
        cursor: message.payload?.cursor as string | undefined,
        limit: message.payload?.limit as number | undefined,
      })));
    case TYPES.CONVERSATION_CHAT: {
      if (!String(message.payload?.text || "").trim() && (!Array.isArray(message.payload?.attachments) || message.payload.attachments.length === 0)) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "text or attachments is required"));
      }
      // T-199：把轮内过程事件尽力而为转发给 relay（断连/未注册时静默丢弃）。
      const progressConversationId = String(message.payload?.conversationId || "");
      const forwardProgress = progressConversationId
        ? (event: import("../../runtime/protocol.js").AgentTurnProgressEvent) => {
            progressForwarders.get(scope.assistantId)?.({ conversationId: progressConversationId, requestId: message.requestId, event });
          }
        : undefined;
      try {
        const contextRefs = await resolveConversationContextRefs(commandScope, message.payload?.contextRefs);
        return finish(ok(message.type, message.requestId, await chatViaConversationLog({
          ...commandScope,
          conversationId: String(message.payload?.conversationId || ""),
          userMessageId: message.payload?.userMessageId as string | undefined,
          text: String(message.payload?.text || ""),
          attachments: Array.isArray(message.payload?.attachments) ? message.payload.attachments : undefined,
          contextRefs,
          idempotencyKey: message.payload?.idempotencyKey as string | undefined,
          clientSentAt: message.payload?.clientSentAt as string | undefined,
          model: typeof message.payload?.model === "string" && message.payload.model.trim() ? message.payload.model.trim() : undefined,
          ...(forwardProgress ? { onProgress: forwardProgress } : {}),
        })));
      } catch (error) {
        if (error instanceof ConversationContextRefError) {
          return finish(fail(message.type, message.requestId, error.code, error.message, false));
        }
        throw error;
      }
    }
    case TYPES.CONVERSATION_REGENERATE: {
      const conversationId = String(message.payload?.conversationId || "").trim();
      const regenerateMessageId = String(message.payload?.messageId || "").trim();
      if (!conversationId || !regenerateMessageId) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "conversationId and messageId are required"));
      }
      const progressForward = (event: import("../../runtime/protocol.js").AgentTurnProgressEvent) => {
        progressForwarders.get(scope.assistantId)?.({ conversationId, requestId: message.requestId, event });
      };
      return finish(ok(message.type, message.requestId, await chatViaConversationLog({
        ...commandScope,
        conversationId,
        regenerateAssistantMessageId: regenerateMessageId,
        idempotencyKey: message.payload?.idempotencyKey as string | undefined,
        model: typeof message.payload?.model === "string" && message.payload.model.trim() ? message.payload.model.trim() : undefined,
        onProgress: progressForward,
      })));
    }
    case TYPES.CONVERSATION_FEEDBACK: {
      const conversationId = String(message.payload?.conversationId || "").trim();
      const feedbackMessageId = String(message.payload?.messageId || "").trim();
      const rating = message.payload?.rating;
      // comment（owner 2026-08-28 点踩弹窗）：缺省 = 不动已有文字反馈；
      // null = 清除；string = 覆盖。非法类型直接拒。
      const rawComment = message.payload?.comment;
      const comment = rawComment === undefined || rawComment === null
        ? (rawComment as null | undefined)
        : typeof rawComment === "string"
          ? rawComment
          : undefined;
      if (!conversationId || !feedbackMessageId
        || (rating !== "like" && rating !== "dislike" && rating !== null)
        || (rawComment !== undefined && rawComment !== null && typeof rawComment !== "string")) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "conversationId, messageId and rating (like|dislike|null) are required; comment must be a string or null"));
      }
      try {
        return finish(ok(message.type, message.requestId, {
          message: setConversationMessageFeedback({
            ...commandScope,
            conversationId,
            messageId: feedbackMessageId,
            rating,
            comment,
          }),
        }));
      } catch (error) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", (error as Error).message));
      }
    }
    case TYPES.CONVERSATION_CANCEL: {
      const conversationId = String(message.payload?.conversationId || "").trim();
      if (!conversationId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "conversationId is required"));
      return finish(ok(message.type, message.requestId, await cancelConversationChat({
        ...commandScope,
        conversationId,
      })));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
