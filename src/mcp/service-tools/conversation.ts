import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { conversationMessages } from "../../db/schema.js";
import { requestPortalConversationOrganize } from "../../portal/connector.js";
import type { ServiceToolContext } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, stringInput, clampInteger } from "./common.js";

async function readConversationHistory(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const conversationId = stringInput(input?.conversationId) || context.conversationId;
  if (!conversationId) {
    return {
      ok: false,
      userId: context.userId,
      instanceId: context.instanceId,
      reason: "conversationId is unavailable",
      messages: [],
    };
  }
  const limit = clampInteger(input?.limit, 1, 50, 12);
  const rows = await db
    .select()
    .from(conversationMessages)
    .where(and(
      eq(conversationMessages.userId, context.userId),
      eq(conversationMessages.instanceId, context.instanceId),
      eq(conversationMessages.conversationId, conversationId)
    ))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(limit);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    conversationId,
    count: rows.length,
    messages: rows.reverse().map((row) => ({
      role: row.role,
      content: compactToolText(row.content),
      createdAt: row.createdAt,
    })),
  };
}

/**
 * Agent 对话整理（列表/改名/标签/删除）：会话元数据住在 Portal 镜像库，经 connector
 * 反向通道（conversation.organize）由 Portal 侧校验归属后写库；删除走绑定确认。
 */
async function organizeConversationsTool(
  action: "list" | "rename" | "label" | "delete",
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext,
) {
  const payload: Record<string, unknown> = { action };
  let confirmation: Awaited<ReturnType<typeof prepareBoundConfirmation>> | null = null;
  if (action === "list") {
    payload.limit = clampInteger(input?.limit, 1, 200, 50);
    const query = stringInput(input?.query);
    if (query) payload.query = query;
  } else if (action === "rename" || action === "label") {
    payload.items = Array.isArray(input?.items) ? input.items : [];
  } else {
    confirmation = await prepareBoundConfirmation(input, context, "conversation.delete");
    const confirmedIds = Array.isArray(confirmation.payload.conversationIds)
      ? (confirmation.payload.conversationIds as unknown[]).map((id) => String(id))
      : [];
    if (!confirmedIds.length) throw new Error("conversationIds is required");
    payload.conversationIds = confirmedIds;
    payload.confirm = true;
  }
  const data = await requestPortalConversationOrganize(context.instanceId, payload) as {
    items?: unknown[];
    nextCursor?: string | null;
    renamed?: number;
    assigned?: number;
    deleted?: number;
    failed?: string[];
  };
  // Portal 侧全部失败（deleted=0）时不消费确认，允许修正后重试。
  if (confirmation && (data?.deleted ?? 0) > 0) await confirmation.consume();
  const doneCount = action === "rename" ? data?.renamed : action === "label" ? data?.assigned : data?.deleted;
  await audit(context, {
    operation: action === "label" ? "conversation.label.assign" : `conversation.${action}`,
    resourceType: "portal_conversation",
    resourceId: context.instanceId,
    requestBody: action === "delete" ? { conversationIds: payload.conversationIds } : undefined,
    resultSummary: action === "list"
      ? `listed ${data?.items?.length ?? 0} conversations`
      : `${action} done=${doneCount ?? 0} failed=${data?.failed?.length ?? 0}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...data };
}

function compactToolText(value: string, limit = 1200) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
}

export async function dispatchConversation(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "conversation.history":
      return readConversationHistory(input, context);
    case "conversation.list":
      return organizeConversationsTool("list", input, context);
    case "conversation.rename":
      return organizeConversationsTool("rename", input, context);
    case "conversation.label.assign":
      return organizeConversationsTool("label", input, context);
    case "conversation.delete":
      return organizeConversationsTool("delete", input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
