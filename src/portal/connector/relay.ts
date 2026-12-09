import { randomUUID } from "node:crypto";
import type { PortalEnvelope, PortalResponse } from "./protocol.js";
import { PROTOCOL_VERSION, TYPES, envelope } from "./protocol.js";

export type AnyWebSocket = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  // 事件对象的类型由各监听点按事件名自行声明；never 只放开入参，不在回调参数上扩散宽类型。
  addEventListener(event: string, listener: (...args: never[]) => void): void;
};
export function send(socket: AnyWebSocket, message: PortalEnvelope | PortalResponse) {
  if (socket.readyState !== 1) return false;
  socket.send(JSON.stringify(message));
  return true;
}

/** 已注册 relay socket 的轮内进度转发：尽力而为，socket 未开或断连时事件直接丢弃。 */
// 每个生产助手都有独立的 relay socket；不能用单一全局转发器，否则最后注册的
// connector 会覆盖其他用户的进度通道。
export const progressForwarders = new Map<string, (payload: Record<string, unknown>) => void>();
export function makeProgressForwarder(socketRef: () => AnyWebSocket | null): (payload: Record<string, unknown>) => void {
  return (payload) => {
    const socket = socketRef();
    if (!socket) return;
    try {
      send(socket, {
        protocolVersion: PROTOCOL_VERSION,
        requestId: `prog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type: TYPES.CONVERSATION_CHAT_PROGRESS,
        sentAt: new Date().toISOString(),
        payload,
      });
    } catch {
      // 进度事件失败不影响轮次。
    }
  };
}

/**
 * conversation.organize：Agent 对话整理工具（列表/改名/标签/删除）的反向请求通道。
 * 会话元数据（改名/标签/软删除）住在 Portal 镜像库，runtime 工具经 relay 按请求-
 * 响应关联调用；每个 assistant 独立 socket，断连时挂起请求靠超时收场。
 */
export const portalOrganizeSenders = new Map<string, (payload: Record<string, unknown>) => Promise<unknown>>();

export const portalOrganizePending = new Map<string, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();

const PORTAL_ORGANIZE_TIMEOUT_MS = 10_000;
export function makeOrganizeSender(socketRef: () => AnyWebSocket | null): (payload: Record<string, unknown>) => Promise<unknown> {
  return (payload) => {
    const socket = socketRef();
    if (!socket) return Promise.reject(new Error("PORTAL_CONNECTOR_OFFLINE"));
    const requestId = `org_${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        portalOrganizePending.delete(requestId);
        reject(new Error("PORTAL_ORGANIZE_TIMEOUT: Portal 未在时限内响应对话整理请求"));
      }, PORTAL_ORGANIZE_TIMEOUT_MS);
      portalOrganizePending.set(requestId, { resolve, reject, timer });
      const sent = send(socket, envelope(TYPES.CONVERSATION_ORGANIZE, requestId, payload));
      if (!sent) {
        clearTimeout(timer);
        portalOrganizePending.delete(requestId);
        reject(new Error("PORTAL_CONNECTOR_OFFLINE"));
      }
    });
  };
}

/** runtime 工具层入口：按 instanceId 找到该助手的 relay socket 发起整理请求。 */
export async function requestPortalConversationOrganize(
  instanceId: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const sender = portalOrganizeSenders.get(instanceId);
  if (!sender) {
    throw new Error("PORTAL_CONNECTOR_OFFLINE: Portal connector 未连接，暂时无法整理对话记录");
  }
  return sender(payload);
}
