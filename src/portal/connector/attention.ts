import { attentionSummary, getAttentionItem, listAttentionItems } from "../../services/attention-items.js";
import { closeAttentionItem, openAttentionConversation } from "../../services/attention-items.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { workspaceString, agentSpaceCall } from "./payload.js";

export async function handleAttentionCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.ATTENTION_LIST: {
      const s = automationScope(scope);
      const status = message.payload?.status === "resolved" ? "resolved" : "open";
      const rawLimit = Number(message.payload?.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : undefined;
      return finish(
        await agentSpaceCall(message, () => {
          const summary = attentionSummary(s);
          return {
            status,
            items: listAttentionItems(s, { status, ...(limit ? { limit } : {}) }),
            openCount: summary.openCount,
            actionRequiredCount: summary.actionRequiredCount,
            systemRecoveringCount: summary.systemRecoveringCount,
            deliveryNoticeCount: summary.deliveryNoticeCount,
          };
        }),
      );
    }
    case TYPES.ATTENTION_GET: {
      const s = automationScope(scope);
      const itemId = workspaceString(message.payload, "itemId", { required: true, max: 100 })!;
      const item = getAttentionItem(s, itemId);
      if (!item) return finish(fail(message.type, message.requestId, "ATTENTION_NOT_FOUND", itemId));
      return finish(ok(message.type, message.requestId, item));
    }
    case TYPES.ATTENTION_OPEN_CONVERSATION: {
      const s = automationScope(scope);
      const itemId = workspaceString(message.payload, "itemId", { required: true, max: 100 })!;
      return finish(await agentSpaceCall(message, () => openAttentionConversation(s, itemId)));
    }
    case TYPES.ATTENTION_RESOLVE: {
      const s = automationScope(scope);
      const itemId = workspaceString(message.payload, "itemId", { required: true, max: 100 })!;
      try {
        return finish(ok(message.type, message.requestId, closeAttentionItem(s, itemId)));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("ATTENTION_NOT_FOUND")) {
          return finish(fail(message.type, message.requestId, "ATTENTION_NOT_FOUND", itemId));
        }
        throw error;
      }
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
