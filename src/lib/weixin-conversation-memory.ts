import { db } from "../db/index.js";
import { chatHistory } from "../db/schema.js";
import { logger } from "./logger.js";
import { DEFAULT_INSTANCE_ID, type UserContext } from "./user-context.js";

export type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

export async function rememberConversationTurn(userContext: UserContext, userText: string, assistantText: string) {
  const now = new Date().toISOString();
  const instanceId = userContext.instanceId ?? DEFAULT_INSTANCE_ID;
  try {
    await db.insert(chatHistory).values([
      {
        userId: userContext.userId,
        instanceId,
        conversationId: userContext.conversationId ?? null,
        role: "user",
        content: compactContent(userText),
        createdAt: now,
      },
      {
        userId: userContext.userId,
        instanceId,
        conversationId: userContext.conversationId ?? null,
        role: "assistant",
        content: compactContent(assistantText),
        createdAt: now,
      },
    ]);
  } catch (error) {
    logger.warn("短期对话记忆写入失败:", error);
  }
}

export async function rememberWeixinTurn(userContext: UserContext, userText: string, assistantText: string) {
  return rememberConversationTurn({ ...userContext, channel: userContext.channel ?? "weixin-mobile" }, userText, assistantText);
}

function compactContent(value: string) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}
