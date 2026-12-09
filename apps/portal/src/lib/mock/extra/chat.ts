/**
 * chat 命令族的模拟数据：对话的“喜欢/不喜欢”标注与“重新生成”。
 *
 * 会话历史由连接器内置的 fixture 保存（connector.ts 负责收发），这里直接改同一份 fixture，
 * 所以标注、重新生成之后的 结果在刷新后仍然成立。夹具约定（只为验证页面，不代表运行时口径）：
 * - 标注写进消息的 metadata.userFeedback；rating 为 null 表示清除。
 * - 重新生成：旧回答标记为 superseded 留在原位，后面追加一条新的 assistant 消息。
 */
import { getMockScenario } from "@/lib/config";
import type { ConversationChatResult, ConversationMessage } from "@/lib/protocol";
import { pickFixture } from "@/lib/mock/fixtures";
import { PORTAL_TYPES } from "@/lib/protocol/envelope";
import type { MockCommandTable } from "./types";

type FeedbackRating = "like" | "dislike" | null;

function findMessage(conversationId: string, messageId: string): ConversationMessage | null {
  const list = pickFixture(getMockScenario()).messagesByConversation[conversationId];
  return list?.find((item) => item.messageId === messageId) ?? null;
}

function withoutKeys(value: Record<string, unknown> | undefined, keys: string[]): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(value ?? {}) };
  for (const key of keys) delete next[key];
  return next;
}

/** 只接受字符串 id；其它类型当作没传。 */
function idOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export const chatCommands: MockCommandTable = {
  [PORTAL_TYPES.CONVERSATION_FEEDBACK]: (payload, cmdCtx) => {
    const { conversationId, messageId, rating, comment } = (payload ?? {}) as { conversationId?: string; messageId?: string; rating?: FeedbackRating; comment?: string | null };
    const message = findMessage(idOf(conversationId), idOf(messageId));
    if (!message || message.role !== "assistant") {
      return { ok: false, code: "CONVERSATION_NOT_FOUND", message: "要标注的回答不存在" };
    }
    const metadata: Record<string, unknown> = { ...(message.metadata ?? {}) };
    if (rating === "like" || rating === "dislike") metadata.userFeedback = rating;
    else delete metadata.userFeedback;
    if (comment !== undefined) metadata.userFeedbackComment = comment?.trim() || null;
    message.metadata = metadata;
    cmdCtx.log(`feedback stored conversation=${conversationId} messageId=${message.messageId} rating=${String(rating)}`);
    // Portal 的 feedback 路由按 { message } 读取标注后的消息，再写进镜像。
    return { ok: true, data: { message } };
  },

  [PORTAL_TYPES.CONVERSATION_REGENERATE]: (payload) => {
    const request = (payload ?? {}) as { userId?: string; assistantId?: string; instanceId?: string; conversationId?: string; messageId?: string };
    const fixture = pickFixture(getMockScenario());
    const conversationId = idOf(request.conversationId);
    const list = fixture.messagesByConversation[conversationId] ?? [];
    const index = list.findIndex((item) => item.messageId === request.messageId && item.role === "assistant");
    if (index < 0) return { ok: false, code: "CONVERSATION_NOT_FOUND", message: "要重新生成的回答不存在" };

    const previous = list.find((item) => item.messageId === request.messageId);
    if (!previous) return { ok: false, code: "CONVERSATION_NOT_FOUND", message: "要重新生成的回答不存在" };
    const userMessage = [...list.slice(0, index)].reverse().find((item) => item.role === "user") ?? null;
    const now = new Date().toISOString();
    const assistantMessage: ConversationMessage = {
      messageId: `msg_regen_${index}_${Date.now().toString(36)}`,
      conversationId,
      userId: previous.userId,
      assistantId: previous.assistantId,
      instanceId: previous.instanceId,
      channel: previous.channel,
      role: "assistant",
      content: `（重新生成）${previous.content.replace(/^（重新生成）/, "")}`,
      status: "sent",
      traceId: `trace_regen_${Date.now().toString(36)}`,
      createdAt: now,
      metadata: { ...withoutKeys(previous.metadata, ["userFeedback", "userFeedbackComment"]), regenerated: true, executionDurationMs: 800 },
    };
    // 与运行时一致：旧回答不物理删除，标记为 superseded 留作审计；Portal 镜像按这个状态把它从对话里滤掉。
    list.splice(index, 1, { ...previous, status: "superseded" as (typeof previous)["status"] }, assistantMessage);

    const conversation = fixture.conversations.find((item) => item.conversationId === conversationId);
    if (conversation) {
      conversation.lastMessagePreview = assistantMessage.content.slice(0, 80);
      conversation.updatedAt = now;
    }
    if (!userMessage) return { ok: false, code: "INVALID_REQUEST", message: "这一轮找不到对应的提问" };
    const result: ConversationChatResult = { conversationId, userMessage, assistantMessage, traceId: assistantMessage.traceId };
    return { ok: true, data: result };
  },
};
