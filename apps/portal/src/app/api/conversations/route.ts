import { z } from "zod";

import { openDatabase } from "@/lib/db";
import { mapConversationRow, ConversationMirrorRepository } from "@/lib/db/conversations";
import { badRequest, ok, unauthorized } from "@/lib/http";
import { getCurrentSession } from "@/lib/auth";
import {
  PORTAL_TYPES,
  type ConversationListResult
} from "@/lib/protocol";
import { sendConnectorRequest } from "@/lib/relay/server";

// eslint-disable-next-line no-restricted-syntax -- 只校验 URL 查询参数，多余参数不进入任何写入
const ListSchema = z.object({
  channel: z.enum(["web", "weixin-mobile"]).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  cursor: z.string().optional(),
  query: z.string().trim().max(64).optional(),
  archived: z.coerce.boolean().default(false)
});

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return unauthorized();

  const url = new URL(request.url);
  const parsed = ListSchema.safeParse({
    channel: url.searchParams.get("channel") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
    cursor: url.searchParams.get("cursor") ?? undefined,
    query: url.searchParams.get("query") ?? undefined,
    archived: url.searchParams.get("archived") ?? undefined
  });
  if (!parsed.success) {
    return badRequest("参数错误", { issues: parsed.error.issues });
  }

  const db = openDatabase();
  const repo = new ConversationMirrorRepository(db);

  // 1. connector 在线 -> 先用 connector 返回的列表同步 mirror。
  // 用户级重命名/归档/删除/置顶只保存在 portal mirror 上,最终列表从本地视图生成。
  // 带搜索词的请求只查本地 mirror LIKE：搜索不需要远端同步往返，
  // 且这是搜索输入防抖后的高频路径。
  // turnActive 是运行时活动轮的瞬时状态,只随响应透传、不落 mirror——
  // 前端切页/整页导航回来后据此恢复「处理中」。
  const remoteActiveConversationIds = new Set<string>();
  if (!parsed.data.query) {
    const remote = await sendConnectorRequest<ConversationListResult>(
      session.assistantId,
      PORTAL_TYPES.CONVERSATION_LIST,
      {
        userId: session.sub,
        assistantId: session.assistantId,
        instanceId: session.instanceId,
        channel: parsed.data.channel,
        limit: 50
      }
    );

    if (remote.ok) {
      for (const conv of remote.data.items) {
        if (conv.turnActive) {
          remoteActiveConversationIds.add(conv.conversationId);
        }
        repo.upsertConversation({
          conversationId: conv.conversationId,
          userId: session.sub,
          assistantId: session.assistantId,
          instanceId: session.instanceId,
          channel: conv.channel,
          title: conv.title,
          lastMessagePreview: conv.lastMessagePreview,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt
        });
      }
    }
  }

  const local = repo.listConversations({
    userId: session.sub,
    assistantId: session.assistantId,
    instanceId: session.instanceId,
    channel: parsed.data.channel,
    limit: parsed.data.limit,
    cursor: parsed.data.cursor,
    query: parsed.data.query,
    archived: parsed.data.archived
  });

  return ok({
    items: local.items.map((row) => ({
      ...mapConversationRow(row),
      processing: repo.isConversationProcessing({
        conversationId: row.conversation_id,
        userId: session.sub,
        assistantId: session.assistantId,
        instanceId: session.instanceId
      }),
      ...(remoteActiveConversationIds.has(row.conversation_id)
        ? { turnActive: true }
        : {})
    })),
    nextCursor: local.nextCursor
  });
}
