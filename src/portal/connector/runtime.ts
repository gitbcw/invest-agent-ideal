import { randomUUID } from "node:crypto";
import { initDb } from "../../db/index.js";
import { config } from "../../lib/config.js";
import { logger } from "../../lib/logger.js";
import { ConversationScopeError } from "../../services/conversation-log.js";
import { listProjectRuntimeContexts } from "../../platform/project-registry.js";
import { AttachmentStoreError } from "../../lib/attachment-store.js";
import { WorkspaceReportAssetError } from "../../services/workspace-report-assets.js";
import { ConversationArtifactError } from "../../services/conversation-artifacts.js";
import { AttachmentRetentionError } from "../../services/file-retention.js";
import { ConcurrentTaskLimiter, portalConcurrentTaskLimit } from "../concurrent-task-limiter.js";
import { AutomationTaskError } from "../../services/automation-tasks.js";
import { UserAssetError } from "../../services/user-assets.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { PROTOCOL_VERSION, TYPES, fail, withProtocolVersion, requiresCurrentProtocol, envelope } from "./protocol.js";
import type { AnyWebSocket } from "./relay.js";
import { send, progressForwarders, makeProgressForwarder, portalOrganizeSenders, portalOrganizePending, makeOrganizeSender } from "./relay.js";
import type { ConnectorScope } from "./scope.js";
import { env, connectorScopeAllowed, localPayloadScope, scopeFromEnv, scopeFromProject } from "./scope.js";
import { declaredScopeField } from "./payload.js";
import { handleConversationCommand } from "./conversation.js";
import { handleTelemetryCommand } from "./telemetry.js";
import { handleRuleCommand } from "./rule.js";
import { handleAutomationCommand } from "./automation.js";
import { handleAssetsCommand } from "./assets.js";
import { handleReviewCommand } from "./review.js";
import { handleArtifactCommand } from "./artifact.js";
import { handleAgentSpaceCommand } from "./agent-space.js";
import { handleAttentionCommand } from "./attention.js";
import { handlePreferenceCommand } from "./preference.js";
import { handleBacktestCommand } from "./backtest.js";

// 类型库把全局 WebSocket 声明为必有，但旧 Node 上不存在：如实降为可能缺失，缺失时由 startPortalConnectorForScope 报错。
const WebSocketCtor = globalThis.WebSocket as
  | (new (url: string) => AnyWebSocket)
  | undefined;
export async function handleCommand(scope: ConnectorScope, message: PortalEnvelope<PortalPayload>) {
  const commandScope = localPayloadScope(scope, message.payload);
  const startedAt = Date.now();
  logger.info(`Portal connector command start assistant=${scope.assistantId} type=${message.type} request=${message.requestId}`);
  const finish = (response: PortalResponse) => {
    logger.info(`Portal connector command done assistant=${scope.assistantId} type=${message.type} request=${message.requestId} ok=${response.ok} elapsedMs=${Date.now() - startedAt}`);
    return withProtocolVersion(response, message.protocolVersion);
  };
  if (requiresCurrentProtocol(message.type) && message.protocolVersion !== PROTOCOL_VERSION) {
    return finish(fail(message.type, message.requestId, "PROTOCOL_VERSION_UNSUPPORTED", `命令 ${message.type} 需要协议 ${PROTOCOL_VERSION}`));
  }
  if ((message.type.startsWith("asset.") || message.type.startsWith("automation.") || message.type.startsWith("method.") || message.type.startsWith("skill.") || message.type.startsWith("attention.") || message.type.startsWith("preference.") || message.type.startsWith("review.")) && declaredScopeField(message.payload)) {
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "scope and workspace path must come from the registered connector"));
  }
  if (message.type === TYPES.CONVERSATION_CANCEL && declaredScopeField(message.payload)) {
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "scope must come from the registered connector"));
  }
  switch (message.type) {
    case TYPES.CONVERSATION_LIST:
    case TYPES.CONVERSATION_GET:
    case TYPES.CONVERSATION_CHAT:
    case TYPES.CONVERSATION_REGENERATE:
    case TYPES.CONVERSATION_FEEDBACK:
    case TYPES.CONVERSATION_CANCEL:
      return handleConversationCommand(scope, commandScope, message, finish);
    case TYPES.TRACE_GET:
    case TYPES.USAGE_SUMMARY:
    case TYPES.USAGE_RECORDS:
    case TYPES.MODELS_STATE:
      return handleTelemetryCommand(scope, commandScope, message, finish);
    case TYPES.RULE_PATROL_STATUS:
    case TYPES.RULE_PATROL_RUN_NOW:
    case TYPES.RULE_PATROL_RULES_LIST:
    case TYPES.RULE_PATROL_RULES_CREATE:
    case TYPES.RULE_PATROL_RULES_UPDATE:
    case TYPES.RULE_PATROL_RULES_DELETE:
    case TYPES.RULE_PATROL_RULES_DRY_RUN:
      return handleRuleCommand(scope, commandScope, message, finish);
    case TYPES.AUTOMATION_LIST:
    case TYPES.AUTOMATION_GET:
    case TYPES.AUTOMATION_CREATE:
    case TYPES.AUTOMATION_UPDATE:
    case TYPES.AUTOMATION_ACTIVATE:
    case TYPES.AUTOMATION_PAUSE:
    case TYPES.AUTOMATION_BATCH_ACTION:
    case TYPES.AUTOMATION_RUN_NOW:
    case TYPES.AUTOMATION_RUNS_LIST:
    case TYPES.AUTOMATION_RUN_GET:
    case TYPES.AUTOMATION_CONTINUE_IN_CHAT:
    case TYPES.AUTOMATION_DETAIL:
      return handleAutomationCommand(scope, commandScope, message, finish);
    case TYPES.ASSET_LIST:
    case TYPES.ASSET_FOLDER_LIST:
    case TYPES.ASSET_FOLDER_CREATE:
    case TYPES.ASSET_FOLDER_RENAME:
    case TYPES.ASSET_FOLDER_DELETE:
    case TYPES.ASSET_MOVE:
    case TYPES.ASSET_GET:
    case TYPES.ASSET_VERSION_GET:
    case TYPES.ASSET_VERSIONS_LIST:
    case TYPES.ASSET_UPLOAD:
    case TYPES.ASSET_CONVERSATION_SAVE:
    case TYPES.ASSET_RENAME:
    case TYPES.ASSET_ARCHIVE:
    case TYPES.ASSET_DELETE:
    case TYPES.ASSET_RESTORE_VERSION:
    case TYPES.ASSET_CONVERT_TO_XLSX:
    case TYPES.ASSET_REFERENCES_LIST:
    case TYPES.ATTACHMENT_GET:
    case TYPES.ASSET_WORKSPACE_USAGE:
      return handleAssetsCommand(scope, commandScope, message, finish);
    case TYPES.REPORT_ASSET_GET:
    case TYPES.REPORT_MAPPING_GET:
    case TYPES.REVIEW_METHODS_LIST:
    case TYPES.REVIEW_METHOD_GET:
    case TYPES.REVIEW_RESULT_GET:
    case TYPES.REVIEW_SERIES_GET:
    case TYPES.REVIEW_PRESETS_LIST:
    case TYPES.REVIEW_PRESET_ADOPT:
      return handleReviewCommand(scope, commandScope, message, finish);
    case TYPES.ARTIFACT_GET:
    case TYPES.ARTIFACT_EVENT:
      return handleArtifactCommand(scope, commandScope, message, finish);
    case TYPES.METHOD_LIST:
    case TYPES.STRATEGY_SET_PRIMARY:
    case TYPES.METHOD_ASSET_LIST:
    case TYPES.METHOD_GET:
    case TYPES.METHOD_VERSIONS:
    case TYPES.METHOD_DIFF:
    case TYPES.METHOD_CREATE:
    case TYPES.METHOD_ADD_VERSION:
    case TYPES.METHOD_ADOPT:
    case TYPES.METHOD_REVOKE:
    case TYPES.SKILL_LIST_PRIVATE:
    case TYPES.SKILL_LIST_INSTALLED:
    case TYPES.SKILL_LIST_CATALOG:
    case TYPES.SKILL_LIST_PROJECT_FILES:
    case TYPES.SKILL_GET:
    case TYPES.SKILL_CREATE:
    case TYPES.SKILL_EDIT:
    case TYPES.SKILL_COMPARE_VERSIONS:
    case TYPES.SKILL_SET_ENABLED:
    case TYPES.SKILL_INSTALL:
    case TYPES.SKILL_UPGRADE:
    case TYPES.SKILL_UNINSTALL:
    case TYPES.SKILL_INSTALLATION_STATUS:
      return handleAgentSpaceCommand(scope, commandScope, message, finish);
    case TYPES.ATTENTION_LIST:
    case TYPES.ATTENTION_GET:
    case TYPES.ATTENTION_OPEN_CONVERSATION:
    case TYPES.ATTENTION_RESOLVE:
      return handleAttentionCommand(scope, commandScope, message, finish);
    case TYPES.PREFERENCE_GET:
    case TYPES.PREFERENCE_SET:
      return handlePreferenceCommand(scope, commandScope, message, finish);
    case TYPES.BACKTEST_REPORT_GET:
    case TYPES.BACKTEST_RUNS_LIST:
      return handleBacktestCommand(scope, commandScope, message, finish);
    default:
      return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}

function startPortalConnectorForScope(scope: ConnectorScope) {
  if (!WebSocketCtor) {
    throw new Error("当前 Node.js 运行时没有全局 WebSocket，请升级 Node 或改用门户项目 mock connector 联调。");
  }

  const relayUrl = config.portal.localOnly
    ? "ws://127.0.0.1:3199"
    : env("PORTAL_RELAY_URL", "ws://localhost:3199")!;
  const token = config.portal.localOnly
    ? "dev-connector-token"
    : env("PORTAL_CONNECTOR_TOKEN", "dev-connector-token")!;
  const startedAt = new Date().toISOString();
  let socket: AnyWebSocket | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let livenessTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let activeRequests = 0;
  const taskLimiter = new ConcurrentTaskLimiter(portalConcurrentTaskLimit());
  let lastInboundAt = Date.now();

  const cleanupSocket = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (livenessTimer) {
      clearInterval(livenessTimer);
      livenessTimer = null;
    }
    progressForwarders.delete(scope.assistantId);
    portalOrganizeSenders.delete(scope.instanceId);
    socket = null;
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 5_000);
  };

  const forceReconnect = (reason: string) => {
    if (closed) return;
    logger.warn(`Portal connector reconnecting assistant=${scope.assistantId}: ${reason}`);
    const current = socket;
    cleanupSocket();
    scheduleReconnect();
    try {
      current?.close(1012, reason.slice(0, 120));
    } catch {
      // Ignore close errors; reconnect is already scheduled.
    }
  };

  const connect = () => {
    if (closed) return;
    const url = new URL(relayUrl);
    url.searchParams.set("token", token);
    const safeUrl = new URL(url.toString());
    safeUrl.searchParams.set("token", "***");
    logger.info(`Portal connector connecting assistant=${scope.assistantId} url=${safeUrl.toString()}`);
    socket = new WebSocketCtor(url.toString());

    socket.addEventListener("open", () => {
      if (!socket) return;
      lastInboundAt = Date.now();
      const registered = send(socket, envelope(TYPES.REGISTER, `reg_${randomUUID()}`, {
        connectorId: scope.connectorId,
        assistantId: scope.assistantId,
        instanceId: scope.instanceId,
        userId: scope.userId,
        projectId: scope.projectId,
        displayName: scope.displayName,
        version: "0.1.0-local",
        startedAt,
        capabilities: ["conversation.chat", "conversation.regenerate", "conversation.feedback", "conversation.cancel", "trace.get", "conversation.chat.progress", "conversation.list", "conversation.get", "conversation.sync", "conversation.organize", "conversation.attachments", "report.asset.get", "report.mapping.get", "artifact.get", "artifact.event", "attachment.get", "automation.list", "automation.get", "automation.create", "automation.update", "automation.activate", "automation.pause", "automation.batch_action", "automation.run_now", "automation.runs.list", "automation.run.get", "automation.continue_in_chat", "asset.list", "asset.folder.list", "asset.folder.create", "asset.folder.rename", "asset.folder.delete", "asset.move", "asset.get", "asset.version.get", "asset.versions.list", "asset.upload", "asset.conversation.save", "asset.rename", "asset.archive", "asset.delete", "asset.restore_version", "asset.convert_to_xlsx", "asset.references.list", "asset.workspace_usage", "method.list", "method.asset.list", "method.get", "method.versions", "method.diff", "method.create", "method.add_version", "method.adopt", "method.revoke", "skill.list_private", "skill.list_installed", "skill.list_project_files", "skill.get", "skill.create", "skill.edit", "skill.compare_versions", "skill.set_enabled", "skill.install", "skill.uninstall", "skill.upgrade", "attention.list", "attention.get", "automation.detail", "preference.get", "preference.set", "attention.open_conversation", "attention.resolve", "backtest.report.view", "backtest.runs.list"],
        mode: env("PORTAL_CONNECTOR_MODE", "real"),
      }));
      if (!registered) {
        forceReconnect("register send failed");
        return;
      }
      // T-199：socket 打开即挂进度转发；断连由 cleanupSocket 清空。
      progressForwarders.set(scope.assistantId, makeProgressForwarder(() => socket));
      portalOrganizeSenders.set(scope.instanceId, makeOrganizeSender(() => socket));
      heartbeatTimer = setInterval(() => {
        if (!socket) return;
        try {
          const sent = send(socket, envelope(TYPES.HEARTBEAT, `hb_${Date.now()}`, {
            connectorId: scope.connectorId,
            assistantId: scope.assistantId,
            status: activeRequests > 0 ? "busy" : "online",
            activeRequests,
            lastActivityAt: new Date().toISOString(),
          }));
          if (!sent) forceReconnect("heartbeat send skipped because socket is not open");
        } catch (error) {
          forceReconnect(`heartbeat send failed: ${(error as Error).message}`);
        }
      }, 15_000);
      livenessTimer = setInterval(() => {
        if (!socket) return;
        const idleMs = Date.now() - lastInboundAt;
        if (idleMs > 45_000) {
          forceReconnect(`no relay acknowledgement for ${idleMs}ms`);
        }
      }, 10_000);
    });

    socket.addEventListener("message", (event: MessageEvent) => {
      void (async () => {
        if (!socket) return;
        lastInboundAt = Date.now();
        // JSON.parse 的结果未经校验：只声明命令分发实际读取的形状（payload 按字段读取），各字段在处理处收窄。
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch (error) {
          send(socket, fail("invalid", "parse-error", "INVALID_REQUEST", (error as Error).message));
          return;
        }
        // 合法 JSON 也可能不是对象（null、数字、字符串）；这个异步回调里的异常没有人接住，按解析失败回信封。
        if (!parsed || typeof parsed !== "object") {
          send(socket, fail("invalid", "parse-error", "INVALID_REQUEST", "message must be a JSON object"));
          return;
        }
        const message = parsed as PortalEnvelope<PortalPayload> | PortalResponse;
        if ("ok" in message) {
          // conversation.organize 的响应按 requestId 关联；先于 REGISTER/HEARTBEAT 检查。
          const pendingOrganize = portalOrganizePending.get(message.requestId);
          if (pendingOrganize) {
            clearTimeout(pendingOrganize.timer);
            portalOrganizePending.delete(message.requestId);
            if (message.ok) pendingOrganize.resolve(message.data);
            else pendingOrganize.reject(new Error(`[${message.error?.code || "PORTAL_ORGANIZE_FAILED"}] ${message.error?.message || "对话整理请求失败"}`));
            return;
          }
          if (message.type === TYPES.REGISTER) {
            if (message.ok) {
              logger.info(`Portal connector registered assistant=${scope.assistantId} connector=${scope.connectorId}`);
            } else {
              logger.warn(`Portal connector register rejected assistant=${scope.assistantId}: ${message.error?.message || "unknown"}`);
            }
          } else if (message.type === TYPES.HEARTBEAT && !message.ok) {
            logger.warn(`Portal connector heartbeat rejected assistant=${scope.assistantId}: ${message.error?.message || "unknown"}`);
          }
          return;
        }
        const isChatTask = message.type === TYPES.CONVERSATION_CHAT || message.type === TYPES.CONVERSATION_REGENERATE || message.type === TYPES.AUTOMATION_RUN_NOW;
        if (isChatTask && !taskLimiter.tryAcquire()) {
          send(socket, fail(
            message.type,
            message.requestId,
            "CONCURRENT_TASK_LIMIT",
            `当前已有 ${taskLimiter.limit} 个任务正在处理中，请等待其中一个完成后再试。`,
            true,
          ));
          return;
        }
        activeRequests += 1;
        try {
          send(socket, await handleCommand(scope, message));
        } catch (error) {
          logger.error(`Portal connector command failed assistant=${scope.assistantId}:`, error);
          if (error instanceof AttachmentStoreError) {
          send(socket, withProtocolVersion(fail(message.type, message.requestId, "INVALID_REQUEST", error.message, false), message.protocolVersion));
            return;
          }
          if (error instanceof WorkspaceReportAssetError) {
            send(socket, withProtocolVersion(fail(message.type, message.requestId, error.code, error.message, false), message.protocolVersion));
            return;
          }
          if (error instanceof AttachmentRetentionError) {
            send(socket, withProtocolVersion(fail(message.type, message.requestId, error.code, error.message, false), message.protocolVersion));
            return;
          }
          if (error instanceof ConversationArtifactError) {
            send(socket, withProtocolVersion(fail(message.type, message.requestId, error.code, error.message, false), message.protocolVersion));
            return;
          }
          if (error instanceof ConversationScopeError) {
            send(socket, withProtocolVersion(fail(message.type, message.requestId, "FORBIDDEN", error.message, false), message.protocolVersion));
            return;
          }
          if (error instanceof AutomationTaskError) {
            send(socket, withProtocolVersion(fail(
              message.type,
              message.requestId,
              error.code,
              error.message,
              error.code === "AUTOMATION_TASK_BUSY" || error.code === "AUTOMATION_RUN_LEASE_LOST",
            ), message.protocolVersion));
            return;
          }
          if (error instanceof UserAssetError) {
            const leaseLost = error.code === "ASSET_LEASE_LOST";
            send(socket, withProtocolVersion(fail(
              message.type,
              message.requestId,
              error.code,
              leaseLost ? "自动化运行已结束，当前文件未保存；请重新打开任务后再操作。" : error.message,
              error.code === "ASSET_VERSION_CONFLICT",
            ), message.protocolVersion));
            return;
          }
          send(socket, withProtocolVersion(fail(message.type, message.requestId, "AGENT_RUNTIME_FAILED", (error as Error).message, true), message.protocolVersion));
        } finally {
          activeRequests = Math.max(0, activeRequests - 1);
          if (isChatTask) taskLimiter.release();
        }
      })();
    });

    socket.addEventListener("close", (event: CloseEvent) => {
      logger.warn(
        `Portal connector socket closed assistant=${scope.assistantId}: code=${event?.code ?? "unknown"} reason=${event?.reason || ""}`
      );
      cleanupSocket();
      scheduleReconnect();
    });

    socket.addEventListener("error", (event: ErrorEvent) => {
      logger.warn(`Portal connector socket error assistant=${scope.assistantId}: ${event?.message || "unknown error"}`);
      const current = socket;
      cleanupSocket();
      scheduleReconnect();
      try {
        current?.close(1011, "socket error");
      } catch {
        // Some WebSocket implementations throw when closing a failed handshake.
      }
    });
  };

  connect();

  return {
    stop() {
      closed = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (livenessTimer) clearInterval(livenessTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      socket?.close(1000, "shutdown");
      socket = null;
    },
  };
}

export function startPortalConnector() {
  initDb();
  if (process.env.PORTAL_USER_ID || process.env.PORTAL_INSTANCE_ID || process.env.PORTAL_ASSISTANT_ID) {
    const connector = startPortalConnectorForScope(scopeFromEnv());
    return {
      stop() {
        connector.stop();
      },
    };
  }

  const connectors = new Map<string, ReturnType<typeof startPortalConnectorForScope>>();
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const refresh = async () => {
    if (stopped) return;
    const projects = (await listProjectRuntimeContexts()).filter(connectorScopeAllowed);
    const activeIds = new Set(projects.map((project) => project.instanceId));
    for (const project of projects) {
      if (connectors.has(project.instanceId)) continue;
      const scope = scopeFromProject(project);
      connectors.set(project.instanceId, startPortalConnectorForScope(scope));
      logger.info(`Portal connector manager registered assistant=${scope.assistantId}`);
    }
    for (const [instanceId, connector] of connectors) {
      if (activeIds.has(instanceId)) continue;
      connector.stop();
      connectors.delete(instanceId);
      logger.info(`Portal connector manager stopped archived assistant=${instanceId}`);
    }
  };

  void refresh().catch((error) => logger.error("Portal connector manager refresh failed:", error));
  const refreshMs = Math.max(Number(process.env.PORTAL_CONNECTOR_REFRESH_MS || 30_000), 5_000);
  refreshTimer = setInterval(() => {
    void refresh().catch((error) => logger.error("Portal connector manager refresh failed:", error));
  }, refreshMs);
  keepAliveTimer = setInterval(() => {
    // Keep standalone connector processes alive even when the runtime WebSocket
    // implementation unrefs idle sockets between heartbeats.
  }, 60_000);

  return {
    stop() {
      stopped = true;
      if (refreshTimer) clearInterval(refreshTimer);
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      for (const connector of connectors.values()) connector.stop();
      connectors.clear();
    },
  };
}
