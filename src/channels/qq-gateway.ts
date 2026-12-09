import { logger } from "../lib/logger.js";
import { handleQqInboundMessage, type QqC2cMessageEvent } from "./qq-inbound.js";
import { fetchQqBotAccessToken } from "./qq-bot.js";
import { listQqBindings, type QqBindingRecord } from "./qq-binding-store.js";

/**
 * QQ 官方机器人 WebSocket Gateway 接收器（2026-12-04 生产验证后落地）：
 * 每个已绑定实例一条常驻连接，IDENTIFY 订阅 C2C 单聊事件，收到消息交给
 * qq-inbound 进入 Agent 主链路。连接生命周期沿用 portal connector 的成熟
 * 模式：心跳 + 入帧看门狗 + 指数退避重连；断线后重新 IDENTIFY（不做 RESUME，
 * QQ 会重推未确认消息，入站侧按 msg_id 幂等）。
 */

const GATEWAY_URL = "https://api.sgroup.qq.com/gateway";
/** C2C_MESSAGE_CREATE 的 intents 位（官方文档：事件订阅 bitmap）。 */
const C2C_INTENTS = 1 << 25;
const RECONNECT_BASE_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
/** 官方心跳间隔约 41s；90s 无任何入帧（含 heartbeat ack）视为死链。 */
const LIVENESS_TIMEOUT_MS = 90_000;
const REFRESH_MS = 30_000;
/** 平台会重推同一 msg_id；去重窗口覆盖被动回复有效期即可。 */
const DEDUP_TTL_MS = 60 * 60 * 1000;

type AnyWebSocket = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "close", listener: (event: CloseEvent) => void): void;
  addEventListener(type: "open" | "error", listener: (event: Event) => void): void;
};

type WebSocketCtor = new (url: string) => AnyWebSocket;

/** Gateway 入帧；d 随事件类型变化且可能为空，只声明各分支实际读取的键。 */
type GatewayFrame = {
  op?: number;
  s?: number;
  t?: string;
  d?: {
    heartbeat_interval?: number;
    user?: { username?: unknown };
    id?: string;
    content?: string;
    author?: { id?: string };
    timestamp?: string;
    attachments?: unknown[];
  } | null;
};

// 类型上全局 WebSocket 恒有定义，旧 Node 运行时可能没有，所以保留 undefined 语义供启动时判空。
const globalWebSocketCtor: WebSocketCtor | undefined = globalThis.WebSocket;

 interface QqGatewayDependencies {
  webSocketImpl?: WebSocketCtor;
  fetchImpl?: typeof fetch;
  /** 替换入站处理（默认 handleQqInboundMessage）。 */
  onMessage?: (input: { binding: QqBindingRecord & { instanceId: string }; event: QqC2cMessageEvent }) => Promise<void>;
}

interface GatewayConnection {
  stop(): void;
}

function startQqGatewayConnection(
  binding: QqBindingRecord & { instanceId: string },
  deps: QqGatewayDependencies,
): GatewayConnection {
  const WebSocketCtorLocal = deps.webSocketImpl ?? globalWebSocketCtor;
  if (!WebSocketCtorLocal) {
    throw new Error("当前 Node.js 运行时没有全局 WebSocket，无法启动 QQ Gateway");
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  const onMessage = deps.onMessage ?? handleQqInboundMessage;

  let socket: AnyWebSocket | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let livenessTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let lastInboundAt = Date.now();
  let reconnectDelayMs = RECONNECT_BASE_MS;

  const cleanupSocket = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (livenessTimer) {
      clearInterval(livenessTimer);
      livenessTimer = null;
    }
    socket = null;
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, RECONNECT_MAX_MS);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  };

  const forceReconnect = (reason: string) => {
    if (closed) return;
    logger.warn(`QQ gateway 重连 instance=${binding.instanceId}: ${reason}`);
    const current = socket;
    cleanupSocket();
    scheduleReconnect();
    try {
      current?.close(1012, reason.slice(0, 120));
    } catch {
      // 重连已排程，关闭失败可忽略。
    }
  };

  const sendFrame = (payload: unknown): boolean => {
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch (error) {
      logger.warn(`QQ gateway 发送失败 instance=${binding.instanceId}: ${(error as Error).message}`);
      return false;
    }
  };

  const connect = async () => {
    if (closed) return;
    let wsUrl: string;
    let token: string;
    try {
      const config = { appId: binding.appId, appSecret: binding.appSecret, userOpenid: binding.userOpenid };
      token = await fetchQqBotAccessToken(config, fetchImpl);
      const response = await fetchImpl(GATEWAY_URL, { headers: { Authorization: `QQBot ${token}` } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof (data as { url?: unknown }).url !== "string") {
        throw new Error(`gateway url 获取失败 HTTP ${response.status}`);
      }
      wsUrl = (data as { url: string }).url;
    } catch (error) {
      logger.warn(`QQ gateway 接入失败 instance=${binding.instanceId}: ${(error as Error).message}`);
      scheduleReconnect();
      return;
    }

    logger.info(`QQ gateway 连接中 instance=${binding.instanceId}`);
    const ws = new WebSocketCtorLocal(wsUrl);
    socket = ws;
    let lastSeq: number | null = null;

    ws.addEventListener("open", () => {
      lastInboundAt = Date.now();
      // 等 Hello（op 10）到达后再 IDENTIFY；见 message 分支。
    });

    ws.addEventListener("message", (event) => {
      lastInboundAt = Date.now();
      let frame: GatewayFrame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      // JSON 文本 "null" 能解析成功但不是帧对象；这里的异常没人接住，不能让它抛出去。
      if (!frame || typeof frame !== "object") return;
      if (typeof frame.s === "number") lastSeq = frame.s;
      if (frame.op === 10 && frame.d?.heartbeat_interval) {
        const identified = sendFrame({
          op: 2,
          d: {
            token: `QQBot ${token}`,
            intents: C2C_INTENTS,
            shard: [0, 1],
            properties: { $os: "linux", $browser: "invest-agent", $device: "invest-agent" },
          },
        });
        if (!identified) return;
        reconnectDelayMs = RECONNECT_BASE_MS;
        heartbeatTimer = setInterval(() => {
          sendFrame({ op: 1, d: lastSeq });
        }, frame.d.heartbeat_interval);
        livenessTimer = setInterval(() => {
          if (Date.now() - lastInboundAt > LIVENESS_TIMEOUT_MS) {
            forceReconnect(`无入帧 ${Date.now() - lastInboundAt}ms`);
          }
        }, 10_000);
        return;
      }
      if (frame.op === 0 && frame.t === "READY") {
        logger.info(`QQ gateway 就绪 instance=${binding.instanceId} bot=${String(frame.d?.user?.username ?? "")}`);
        return;
      }
      if (frame.op === 0 && frame.t === "C2C_MESSAGE_CREATE" && frame.d) {
        const d = frame.d;
        if (typeof d.id !== "string" || typeof d.content !== "string" || typeof d.author?.id !== "string") return;
        void onMessage({
          binding,
          event: { id: d.id, author: { id: d.author.id }, content: d.content, timestamp: d.timestamp, attachments: d.attachments },
        }).catch((error) => {
          logger.warn(`QQ gateway 入站回调异常 instance=${binding.instanceId}: ${(error as Error).message}`);
        });
        return;
      }
      // op 11（心跳 ack）/ RESUMED / 其他事件：保活即静默。
    });

    ws.addEventListener("close", (event) => {
      logger.warn(`QQ gateway 连接关闭 instance=${binding.instanceId}: code=${event?.code ?? "unknown"} reason=${String(event?.reason ?? "").slice(0, 120)}`);
      cleanupSocket();
      scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      logger.warn(`QQ gateway 连接错误 instance=${binding.instanceId}`);
      const current = socket;
      cleanupSocket();
      scheduleReconnect();
      try {
        current?.close(1011, "socket error");
      } catch {
        // 忽略关闭失败。
      }
    });
  };

  void connect();

  return {
    stop() {
      closed = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (livenessTimer) clearInterval(livenessTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      try {
        socket?.close(1000, "shutdown");
      } catch {
        // 忽略关闭失败。
      }
      socket = null;
    },
  };
}

export class QqGatewayManager {
  readonly #connections = new Map<string, GatewayConnection>();
  readonly #seenMsgIds = new Map<string, number>();
  readonly #deps: QqGatewayDependencies;
  #refreshTimer: ReturnType<typeof setInterval> | null = null;
  #started = false;

  constructor(deps: QqGatewayDependencies = {}) {
    this.#deps = deps;
  }

  /** 启动：全量上线已落盘绑定，并周期 reconcile（新绑定/解绑最终一致）。 */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    void this.refresh();
    this.#refreshTimer = setInterval(() => {
      void this.refresh();
    }, REFRESH_MS);
    this.#refreshTimer.unref?.();
  }

  /** 绑定/解绑后的即时信号；失败不影响绑定流程。 */
  notifyBindingChanged(): void {
    if (!this.#started) return;
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const bindings = listQqBindings();
    const activeIds = new Set(bindings.map((binding) => binding.instanceId));
    for (const binding of bindings) {
      if (this.#connections.has(binding.instanceId)) continue;
      try {
        this.#connections.set(binding.instanceId, startQqGatewayConnection(binding, {
          ...this.#deps,
          onMessage: this.#wrapOnMessage(),
        }));
        logger.info(`QQ gateway 上线 instance=${binding.instanceId}`);
      } catch (error) {
        logger.warn(`QQ gateway 连接创建失败 instance=${binding.instanceId}: ${(error as Error).message}`);
      }
    }
    for (const [instanceId, connection] of this.#connections) {
      if (activeIds.has(instanceId)) continue;
      connection.stop();
      this.#connections.delete(instanceId);
      logger.info(`QQ gateway 下线 instance=${instanceId}`);
    }
  }

  /** 入站统一过 msg_id 去重（平台会重推），再交给配置的处理函数。 */
  #wrapOnMessage(): NonNullable<QqGatewayDependencies["onMessage"]> {
    const forward = this.#deps.onMessage ?? handleQqInboundMessage;
    return async (input) => {
      if (!this.#admitMessage(input.event.id)) {
        logger.info(`QQ gateway 重复事件丢弃 instance=${input.binding.instanceId} msg=${input.event.id.slice(-8)}`);
        return;
      }
      await forward(input);
    };
  }

  /** 平台会重推同一 msg_id；返回 true 表示首次见到。 */
  #admitMessage(msgId: string): boolean {
    const now = Date.now();
    if (this.#seenMsgIds.size > 500) {
      for (const [id, expiresAt] of this.#seenMsgIds) {
        if (expiresAt <= now) this.#seenMsgIds.delete(id);
      }
    }
    if (this.#seenMsgIds.has(msgId)) {
      this.#seenMsgIds.set(msgId, now + DEDUP_TTL_MS);
      return false;
    }
    this.#seenMsgIds.set(msgId, now + DEDUP_TTL_MS);
    return true;
  }

  stop(): void {
    this.#started = false;
    if (this.#refreshTimer) clearInterval(this.#refreshTimer);
    this.#refreshTimer = null;
    for (const connection of this.#connections.values()) connection.stop();
    this.#connections.clear();
    this.#seenMsgIds.clear();
  }

  /** 仅测试使用。 */
  __dedupAdmit(msgId: string): boolean {
    return this.#admitMessage(msgId);
  }
}

/** 进程级单例；测试请用 new QqGatewayManager(deps)。 */
export const qqGatewayManager = new QqGatewayManager();
