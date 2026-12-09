import { WebSocket, WebSocketServer } from "ws";
import { nanoid } from "nanoid";

import { getConfig } from "@/lib/config";
import { openDatabase } from "@/lib/db";
import { AuditRepository, UserRepository } from "@/lib/db/users";
import {
  ConversationMirrorRepository,
  ConversationScopeMismatchError
} from "@/lib/db/conversations";
import { reconcilePendingConversations } from "@/lib/conversation-detail-sync";
import { publishChatProgress, type ChatProgressPayload } from "@/lib/relay/progress-bus";
import {
  buildErrorResponse,
  buildOkResponse,
  makeError,
  parseEnvelope,
  PORTAL_PROTOCOL_VERSION,
  PORTAL_TYPES,
  type ConnectorHeartbeatPayload,
  type ConnectorRegisterPayload,
  type ConnectorRegisterResult,
  type ConversationChatResult,
  type ConversationGetResult,
  type ConversationListResult,
  type ConversationSyncPayload,
  type PortalEnvelope
} from "@/lib/protocol";
import {
  getGlobalRegistry,
  type ConnectorInfo
} from "./registry";

export interface RelayServerOptions {
  port?: number;
  heartbeatIntervalMs?: number;
  /**
   * 当 connector 离线时被外部观察。例如可以让 HTTP API 推送状态。
   */
  onConnectorChange?: (event: { assistantId: string; online: boolean }) => void;
}

type OutboundResponse = {
  requestId?: string;
  ok?: boolean;
  data?: unknown;
  error?: { code: string; message: string; retryable: boolean; details?: Record<string, unknown> };
};

type OutboundPending = {
  resolve: (response: OutboundResponse) => void;
  timer: NodeJS.Timeout;
};

/** conversation.organize 反向请求载荷（Agent 对话整理工具）。 */
export type ConversationOrganizePayload =
  | { action: "list"; limit?: number; query?: string }
  | { action: "rename"; items: Array<{ conversationId: string; title: string }> }
  | { action: "label"; items: Array<{ conversationId: string; labelName: string | null }> }
  | { action: "delete"; conversationIds: string[]; confirm: boolean };

const outboundPendingBySocket = new WeakMap<WebSocket, Map<string, OutboundPending>>();

function getOutboundPending(socket: WebSocket): Map<string, OutboundPending> {
  const existing = outboundPendingBySocket.get(socket);
  if (existing) return existing;

  const pending = new Map<string, OutboundPending>();
  outboundPendingBySocket.set(socket, pending);
  socket.on("message", (raw) => {
    let response: OutboundResponse | null;
    try {
      response = JSON.parse(raw.toString()) as OutboundResponse | null;
    } catch {
      return;
    }
    // 合法 JSON 也可能不是对象（null、数字、字符串）；监听器里的异常没有人接住。
    if (!response || typeof response !== "object") return;
    if (!response.requestId) return;
    const request = pending.get(response.requestId);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(response.requestId);
    request.resolve(response);
  });
  socket.on("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.resolve({
        ok: false,
        error: { code: "CONNECTOR_OFFLINE", message: "助手连接已断开", retryable: true }
      });
    }
    pending.clear();
  });
  return pending;
}

/**
 * 启动一个独立的 WebSocket Relay 服务。
 * 在 scripts/start-relay.ts 中调用,或者在自定义 Next.js server 中嵌入。
 */
export function startRelayServer(options: RelayServerOptions = {}) {
  const cfg = getConfig();
  const port = options.port ?? cfg.relayPort;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15_000;

  // Bind loopback by default: the relay is same-host connector plumbing and
  // must not be publicly reachable even when the cloud security group opens
  // the port. Set PORTAL_RELAY_HOST explicitly to override.
  const host = process.env.PORTAL_RELAY_HOST?.trim() || "127.0.0.1";
  const wss = new WebSocketServer({ port, host });
  const registry = getGlobalRegistry();
  const db = openDatabase();
  const conversations = new ConversationMirrorRepository(db);
  const audit = new AuditRepository(db);
  const users = new UserRepository(db);

  console.log(`[relay] listening on ws://0.0.0.0:${port}`);

  const staleTimer = setInterval(() => {
    const removed = registry.reapStale(heartbeatIntervalMs);
    for (const id of removed) {
      console.log(`[relay] reaped stale connector ${id}`);
    }
  }, heartbeatIntervalMs * 2);

  wss.on("connection", (socket, req) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const token = url.searchParams.get("token") ?? req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (token !== cfg.connectorToken) {
      socket.close(4401, "UNAUTHORIZED");
      audit.recordAuthEvent({
        event: "connector_unauthorized",
        details: `remote=${req.socket.remoteAddress}`
      });
      return;
    }
    console.log(`[relay] incoming connection from ${req.socket.remoteAddress}, registry has ${registry.list().length} connectors`);
    attachConnectorHandlers(socket, registry, conversations, users, heartbeatIntervalMs, options.onConnectorChange);
  });

  return {
    wss,
    close: () => {
      clearInterval(staleTimer);
      wss.close();
      console.log("[relay] closed");
    }
  };
}

function attachConnectorHandlers(
  socket: WebSocket,
  registry: ReturnType<typeof getGlobalRegistry>,
  conversations: ConversationMirrorRepository,
  users: UserRepository,
  heartbeatIntervalMs: number,
  onConnectorChange?: (event: { assistantId: string; online: boolean }) => void
) {
  let registered: ConnectorInfo | null = null;
  const pendingRequests = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();

  socket.on("message", (raw) => {
    let envelope: PortalEnvelope;
    try {
      envelope = parseEnvelope(raw.toString());
    } catch (err) {
      socket.send(
        JSON.stringify(
          buildErrorResponse("invalid", "parse-error", makeError("INVALID_REQUEST", (err as Error).message, false))
        )
      );
      return;
    }

    try {
      if (envelope.type === PORTAL_TYPES.REGISTER) {
        handleRegister(envelope as PortalEnvelope<ConnectorRegisterPayload>);
        return;
      }

      if (!registered) {
        socket.send(
          JSON.stringify(
            buildErrorResponse(
              envelope.type,
              envelope.requestId,
              makeError("UNAUTHORIZED", "connector not registered", false)
            )
          )
        );
        return;
      }

      if (envelope.type === PORTAL_TYPES.HEARTBEAT) {
        const payload = envelope.payload as ConnectorHeartbeatPayload;
        registry.heartbeat(registered.connectorId, {
          status: payload.status,
          activeRequests: payload.activeRequests,
          lastActivityAt: payload.lastActivityAt
        });
        socket.send(
          JSON.stringify(
            buildOkResponse(PORTAL_TYPES.HEARTBEAT, envelope.requestId, { acknowledgedAt: new Date().toISOString() })
          )
        );
        return;
      }

      // 其他都是 Relay 主动发出去的请求对应的响应
      const pending = pendingRequests.get(envelope.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingRequests.delete(envelope.requestId);
        // 注意:这是 connector 返回的 PortalResponse,不是 envelope
        pending.resolve(envelope);
        return;
      }

      if (envelope.type === PORTAL_TYPES.CONVERSATION_SYNC) {
        handleSync(envelope as PortalEnvelope<ConversationSyncPayload>);
        return;
      }

      // T-199：connector 推来的轮内进度事件（尽力而为，无需响应）。
      if (envelope.type === PORTAL_TYPES.CONVERSATION_CHAT_PROGRESS) {
        const payload = envelope.payload as { conversationId?: string; event?: unknown };
        if (typeof payload.conversationId === "string" && payload.event && typeof payload.event === "object") {
          publishChatProgress(registered.assistantId, envelope.payload as ChatProgressPayload);
        }
        return;
      }

      // conversation.organize：Agent 对话整理工具的反向请求（请求-响应，按 requestId 关联）。
      if (envelope.type === PORTAL_TYPES.CONVERSATION_ORGANIZE) {
        handleOrganize(envelope as PortalEnvelope<ConversationOrganizePayload>);
        return;
      }
    } catch (error) {
      // 监听器里的异常没有人接住，会让整个 Portal 服务退出：记日志，并尽量回一个错误信封。
      console.error(`[relay] message handling failed type=${envelope.type} requestId=${envelope.requestId}:`, error);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify(
            buildErrorResponse(envelope.type, envelope.requestId, makeError("INTERNAL_ERROR", error instanceof Error ? error.message : String(error), true))
          )
        );
      }
    }
  });

  socket.on("close", () => {
    if (registered) {
      const info = registry.unregister(registered.connectorId);
      if (info) {
        onConnectorChange?.({ assistantId: info.assistantId, online: false });
        console.log(`[relay] connector ${info.connectorId} (${info.assistantId}) disconnected`);
      }
    }
    for (const [id, pending] of pendingRequests) {
      clearTimeout(pending.timer);
      pendingRequests.delete(id);
      pending.reject(new Error("connector_closed"));
    }
  });

  socket.on("error", (err) => {
    console.error(`[relay] socket error:`, err.message);
  });

  function handleRegister(envelope: PortalEnvelope<ConnectorRegisterPayload>) {
    const payload = envelope.payload;
    const info: ConnectorInfo = {
      connectorId: payload.connectorId,
      assistantId: payload.assistantId,
      instanceId: payload.instanceId,
      userId: payload.userId,
      projectId: payload.projectId,
      displayName: payload.displayName,
      version: payload.version,
      startedAt: payload.startedAt,
      capabilities: payload.capabilities,
      mode: payload.mode,
      registeredAt: new Date().toISOString(),
      lastHeartbeatAt: new Date().toISOString(),
      status: "online",
      activeRequests: 0,
      socket
    };
    const result = registry.register(info);
    if (result.replaced) {
      console.log(
        `[relay] connector ${info.connectorId} took over assistant=${info.assistantId} from ${result.replaced.connectorId}`
      );
      try {
        result.replaced.socket.close(4410, "CONNECTOR_TAKEOVER");
      } catch {
        // The old socket may already be closing; registry state has been updated.
      }
      onConnectorChange?.({ assistantId: result.replaced.assistantId, online: false });
    }
    if (!result.accepted) {
      socket.send(
        JSON.stringify(
          buildErrorResponse(
            PORTAL_TYPES.REGISTER,
            envelope.requestId,
            makeError(
              "CONNECTOR_CONFLICT",
              `assistant ${payload.assistantId} already has active connector ${result.conflict?.activeConnectorId}`,
              false,
              result.conflict ? { conflict: result.conflict } : undefined
            )
          )
        )
      );
      socket.close(4409, "CONNECTOR_CONFLICT");
      return;
    }
    registered = info;
    const data: ConnectorRegisterResult = {
      accepted: true,
      active: true,
      serverTime: new Date().toISOString(),
      heartbeatIntervalMs
    };
    socket.send(JSON.stringify(buildOkResponse(PORTAL_TYPES.REGISTER, envelope.requestId, data)));
    console.log(
      `[relay] connector ${info.connectorId} registered (assistant=${info.assistantId}, mode=${info.mode})`
    );
    onConnectorChange?.({ assistantId: info.assistantId, online: true });
    void reconcilePendingConversations({
      repo: conversations,
      assistantId: info.assistantId,
      requestPage: (scope, conversationId, cursor, limit) =>
        sendConnectorRequest<ConversationGetResult>(
          info.assistantId,
          PORTAL_TYPES.CONVERSATION_GET,
          {
            userId: scope.userId,
            assistantId: scope.assistantId,
            instanceId: scope.instanceId,
            conversationId,
            limit,
            cursor
          }
        )
    }).catch((error) => {
      console.warn(`[relay] pending conversation reconciliation failed assistant=${info.assistantId}: ${(error as Error).message}`);
    });
  }

  function handleSync(envelope: PortalEnvelope<ConversationSyncPayload>) {
    const payload = envelope.payload;
    if (
      !registered ||
      payload.userId !== registered.userId ||
      payload.assistantId !== registered.assistantId ||
      payload.instanceId !== registered.instanceId ||
      payload.messages.some(
        (message) =>
          message.assistantId !== registered?.assistantId ||
          message.instanceId !== registered?.instanceId
      )
    ) {
      socket.send(
        JSON.stringify(
          buildErrorResponse(
            PORTAL_TYPES.CONVERSATION_SYNC,
            envelope.requestId,
            makeError("FORBIDDEN", "conversation sync scope mismatch", false)
          )
        )
      );
      return;
    }
    const conversationIds = new Set(payload.conversations.map((conversation) => conversation.conversationId));
    for (const conv of payload.conversations) {
      const existing = conversations.getConversation(conv.conversationId, {
        userId: registered.userId,
        assistantId: registered.assistantId,
        instanceId: registered.instanceId
      });
      if (existing === null && conversations.getConversation(conv.conversationId) !== null) {
        // The conversation exists but belongs to another scope — reject the
        // sync instead of silently adopting it.
        socket.send(
          JSON.stringify(
            buildErrorResponse(
              PORTAL_TYPES.CONVERSATION_SYNC,
              envelope.requestId,
              makeError("FORBIDDEN", "conversation sync scope mismatch", false)
            )
          )
        );
        return;
      }
    }
    if (payload.messages.some((message) => !conversationIds.has(message.conversationId))) {
      socket.send(
        JSON.stringify(
          buildErrorResponse(
            PORTAL_TYPES.CONVERSATION_SYNC,
            envelope.requestId,
            makeError("FORBIDDEN", "conversation sync scope mismatch", false)
          )
        )
      );
      return;
    }
    for (const conv of payload.conversations) {
      conversations.upsertConversation({
        conversationId: conv.conversationId,
        userId: payload.userId,
        assistantId: payload.assistantId,
        instanceId: payload.instanceId,
        channel: conv.channel,
        title: conv.title,
        lastMessagePreview: conv.lastMessagePreview,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt
      });
    }
    for (const msg of payload.messages) {
      try {
        conversations.upsertMessage({ ...msg, userId: registered.userId });
      } catch (error) {
        if (error instanceof ConversationScopeMismatchError) {
          socket.send(
            JSON.stringify(
              buildErrorResponse(
                PORTAL_TYPES.CONVERSATION_SYNC,
                envelope.requestId,
                makeError("FORBIDDEN", "conversation sync scope mismatch", false)
              )
            )
          );
          return;
        }
        throw error;
      }
    }
    for (const conversationId of conversationIds) {
      const pending = conversations.getReconciliation({
        conversationId,
        userId: registered.userId,
        assistantId: registered.assistantId,
        instanceId: registered.instanceId
      });
      if (!pending) continue;
      const user = pending.userMessageId
        ? payload.messages.find((message) => message.messageId === pending.userMessageId)
        : undefined;
      const requestId = user?.requestId ?? pending.requestId;
      const assistant = payload.messages.find(
        (message) => message.role === "assistant" && Boolean(requestId) && message.requestId === requestId
      );
      const userIndex = pending.userMessageId
        ? payload.messages.findIndex((message) => message.messageId === pending.userMessageId)
        : -1;
      const nextUserIndex = userIndex >= 0
        ? payload.messages.findIndex((message, index) => index > userIndex && message.role === "user")
        : -1;
      const assistantInTurn = userIndex >= 0
        ? payload.messages.find(
            (message, index) =>
              index > userIndex &&
              (nextUserIndex < 0 || index < nextUserIndex) &&
              message.role === "assistant" &&
              message.status !== "pending"
          )
        : undefined;
      if (assistant || assistantInTurn) {
        conversations.clearReconciliation({
          conversationId,
          userId: registered.userId,
          assistantId: registered.assistantId,
          instanceId: registered.instanceId
        });
      }
    }
    socket.send(
      JSON.stringify(
        buildOkResponse(PORTAL_TYPES.CONVERSATION_SYNC, envelope.requestId, {
          appliedConversations: payload.conversations.length,
          appliedMessages: payload.messages.length
        })
      )
    );
  }

  /**
   * conversation.organize：Agent 侧整理对话元数据（列表/改名/标签/删除）。
   * 会话归属以 connector 注册身份反查的 Portal 主体为准，逐条校验后写镜像；
   * 删除必须显式 confirm（工具层先走 confirmations.request），一律软删除。
   */
  function handleOrganize(envelope: PortalEnvelope<ConversationOrganizePayload>) {
    const payload = envelope.payload;
    const respond = (data: unknown) =>
      socket.send(JSON.stringify(buildOkResponse(PORTAL_TYPES.CONVERSATION_ORGANIZE, envelope.requestId, data)));
    const respondError = (message: string, code: Parameters<typeof makeError>[0] = "INVALID_REQUEST") =>
      socket.send(JSON.stringify(buildErrorResponse(PORTAL_TYPES.CONVERSATION_ORGANIZE, envelope.requestId, makeError(code, message, false))));

    if (!registered) {
      respondError("connector not registered", "UNAUTHORIZED");
      return;
    }
    const portalUser = users.getByAssistantId(registered.assistantId);
    if (!portalUser) {
      respondError(`no portal identity for assistant ${registered.assistantId}`, "ASSISTANT_NOT_FOUND");
      return;
    }
    const scope = { userId: portalUser.id, assistantId: registered.assistantId, instanceId: portalUser.instanceId };

    /** 逐条校验会话归属；返回 null 表示不存在或不属于当前助手。 */
    const scopedConversation = (conversationId: string) => {
      try {
        return conversations.getConversation(conversationId, scope);
      } catch (error) {
        if (error instanceof ConversationScopeMismatchError) return null;
        throw error;
      }
    };

    try {
      if (payload.action === "list") {
        const limit = Math.min(Math.max(Number(payload.limit) || 50, 1), 200);
        const query = typeof payload.query === "string" && payload.query.trim() ? payload.query.trim() : undefined;
        const result = conversations.listConversations({ ...scope, limit, query });
        const labelNames = new Map(conversations.listLabels(scope).map((label) => [label.label_id, label.name]));
        respond({
          items: result.items.map((row) => ({
            conversationId: row.conversation_id,
            title: row.title_override || row.title,
            labelId: row.label_id ?? null,
            labelName: row.label_id ? labelNames.get(row.label_id) ?? null : null,
            messageCount: row.message_count,
            createdAt: row.created_at,
            updatedAt: row.updated_at
          })),
          nextCursor: result.nextCursor
        });
        return;
      }

      if (payload.action === "rename") {
        const items = Array.isArray(payload.items) ? payload.items.slice(0, 50) : [];
        let renamed = 0;
        const failed: string[] = [];
        for (const item of items) {
          const conversationId = String(item?.conversationId ?? "");
          const title = String(item?.title ?? "").trim();
          if (!conversationId || !title || title.length > 200 || !scopedConversation(conversationId)) {
            failed.push(conversationId);
            continue;
          }
          conversations.renameConversation({ conversationId, ...scope, title });
          renamed += 1;
        }
        respond({ action: "rename", renamed, failed });
        return;
      }

      if (payload.action === "label") {
        const items = Array.isArray(payload.items) ? payload.items.slice(0, 50) : [];
        const labelsByName = new Map(conversations.listLabels(scope).map((label) => [label.name, label]));
        let assigned = 0;
        const failed: string[] = [];
        for (const item of items) {
          const conversationId = String(item?.conversationId ?? "");
          if (!conversationId || !scopedConversation(conversationId)) {
            failed.push(conversationId);
            continue;
          }
          try {
            if (item?.labelName === null) {
              conversations.setConversationLabel({ conversationId, ...scope, labelId: null });
            } else {
              const name = String(item?.labelName ?? "").trim();
              if (!name || name.length > 40) {
                failed.push(conversationId);
                continue;
              }
              let label = labelsByName.get(name);
              if (!label) {
                label = conversations.createLabel({ labelId: `label_${nanoid(12)}`, ...scope, name });
                labelsByName.set(name, label);
              }
              conversations.setConversationLabel({ conversationId, ...scope, labelId: label.label_id });
            }
            assigned += 1;
          } catch {
            failed.push(conversationId);
          }
        }
        respond({ action: "label", assigned, failed });
        return;
      }

      if (payload.action === "delete") {
        if (payload.confirm !== true) {
          respondError("删除对话必须携带 confirm=true（先经 confirmations.request 取得用户确认）");
          return;
        }
        const ids = Array.isArray(payload.conversationIds)
          ? payload.conversationIds.map((id) => String(id)).filter(Boolean).slice(0, 20)
          : [];
        if (!ids.length) {
          respondError("conversationIds is required");
          return;
        }
        let deleted = 0;
        const failed: string[] = [];
        for (const conversationId of ids) {
          if (!scopedConversation(conversationId)) {
            failed.push(conversationId);
            continue;
          }
          conversations.softDeleteConversation({ conversationId, ...scope });
          deleted += 1;
        }
        respond({ action: "delete", deleted, failed });
        return;
      }

      respondError(`unknown organize action: ${String((payload as { action?: unknown }).action)}`);
    } catch (error) {
      respondError((error as Error).message || "conversation organize failed", "INTERNAL_ERROR");
    }
  }
}

/**
 * 通过已注册的 connector 发送请求并等待响应。
 * 供 HTTP API 路由调用。
 *
 * 超时单位毫秒,默认跟配置走;门户同步聊天当前要求至少 10 分钟。
 */
export async function sendConnectorRequest<T>(
  assistantId: string,
  type: string,
  payload: unknown,
  timeoutMs = getConfig().connectorRequestTimeoutMs
): Promise<{ ok: true; data: T } | { ok: false; code: string; message: string; retryable: boolean; details?: Record<string, unknown> }> {
  const registry = getGlobalRegistry();
  const connector = registry.getByAssistant(assistantId);
  if (!connector) {
    return {
      ok: false,
      code: "CONNECTOR_OFFLINE",
      message: "助手暂时离线",
      retryable: true
    };
  }

  const requestId = `req_${nanoid(16)}`;
  const envelope: PortalEnvelope = {
    protocolVersion: PORTAL_PROTOCOL_VERSION,
    requestId,
    type,
    sentAt: new Date().toISOString(),
    payload
  };

  return new Promise((resolve) => {
    const startedAt = Date.now();
    const pending = getOutboundPending(connector.socket);
    console.log(`[relay] request start type=${type} requestId=${requestId} assistant=${assistantId} connector=${connector.connectorId} timeoutMs=${timeoutMs}`);
    const timer = setTimeout(() => {
      pending.delete(requestId);
      console.warn(`[relay] request timeout type=${type} requestId=${requestId} assistant=${assistantId} elapsedMs=${Date.now() - startedAt} timeoutMs=${timeoutMs}`);
      resolve({
        ok: false,
        code: "TIMEOUT",
        message: "助手响应超时",
        retryable: true
      });
    }, timeoutMs);

    pending.set(requestId, {
      timer,
      resolve: (response) => {
        const obj = response as OutboundResponse & { data?: T };
        console.log(`[relay] request done type=${type} requestId=${requestId} assistant=${assistantId} ok=${Boolean(obj.ok)} elapsedMs=${Date.now() - startedAt}`);
        if (obj.ok) {
          resolve({ ok: true, data: obj.data as T });
        } else if (obj.error) {
          resolve({
            ok: false,
            code: obj.error.code,
            message: obj.error.message,
            retryable: obj.error.retryable,
            details: obj.error.details
          });
        } else {
          resolve({
            ok: false,
            code: "INTERNAL_ERROR",
            message: "未知错误",
            retryable: false
          });
        }
      }
    });

    try {
      connector.socket.send(JSON.stringify(envelope));
    } catch {
      clearTimeout(timer);
      pending.delete(requestId);
      resolve({ ok: false, code: "CONNECTOR_OFFLINE", message: "助手连接已断开", retryable: true });
    }
  });
}

export type ConversationListResultResponse = ConversationListResult;
export type ConversationGetResultResponse = ConversationGetResult;
export type ConversationChatResultResponse = ConversationChatResult;
