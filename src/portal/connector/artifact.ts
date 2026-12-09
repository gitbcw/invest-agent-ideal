import { sqlite } from "../../db/index.js";
import { ConversationArtifactError, logArtifactEvent, readConversationArtifactPayload } from "../../services/conversation-artifacts.js";
import { findRunByArtifactId } from "../../services/backtest-runs.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope } from "./scope.js";
import { isArtifactEventName } from "./payload.js";

export async function handleArtifactCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.ARTIFACT_GET: {
      const artifactId = String(message.payload?.artifactId || "");
      // The connector no longer records open/success events here. Those
      // are owned by the Portal client (which fires them once per real
      // user interaction, deduplicated across collapse/expand). The
      // connector still records a failure when it cannot serve the
      // payload, since that signal is only visible at this layer.
      try {
        const result = await readConversationArtifactPayload({
          artifactId,
          userId: scope.userId,
          instanceId: scope.instanceId,
        });
        // T-832：回测报告产物附带运行标记，Portal 右栏据此渲染交互报告而不是裸表格。
        // 只对 xlsx 反查（一条索引查询）；非回测产物查不到，响应不带 backtest 字段。
        const backtestRun = result.payload.mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          ? findRunByArtifactId({ userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId }, artifactId)
          : undefined;
        return finish(ok(message.type, message.requestId, {
          artifactId: result.descriptor.artifactId,
          assetId: result.descriptor.assetId ?? null,
          versionId: result.descriptor.versionId ?? null,
          title: result.descriptor.title,
          fileName: result.payload.fileName,
          mimeType: result.payload.mimeType,
          sizeBytes: result.payload.sizeBytes,
          base64: result.payload.base64,
          checksum: result.payload.checksum,
          sanitized: result.payload.sanitized,
          kind: result.descriptor.kind,
          previewMode: result.descriptor.previewMode,
          createdAt: result.descriptor.createdAt,
          ...(backtestRun ? { backtest: { runId: backtestRun.runId, status: backtestRun.status } } : {}),
        }));
      } catch (error) {
        const reason = error instanceof ConversationArtifactError ? error.code : (error as Error).message;
        logArtifactEvent({
          artifactId,
          userId: scope.userId,
          instanceId: scope.instanceId,
          event: "failure",
          status: "failure",
          reason,
        });
        throw error;
      }
    }
    case TYPES.ARTIFACT_EVENT: {
      const artifactId = String(message.payload?.artifactId || "");
      const rawEvent = String(message.payload?.event || "");
      const event = isArtifactEventName(rawEvent) ? rawEvent : null;
      if (!event) {
        return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unknown artifact event: ${rawEvent}`));
      }
      // Validate that the artifact actually belongs to the caller before
      // accepting the event. Without this gate a malicious client could
      // poison telemetry with arbitrary artifact IDs.
      const owned = sqlite
        .prepare(
          `SELECT 1 FROM conversation_artifacts
           WHERE artifact_id = ? AND user_id = ? AND instance_id = ?`
        )
        .get(artifactId, scope.userId, scope.instanceId);
      if (!owned) {
        return finish(fail(message.type, message.requestId, "ARTIFACT_SCOPE_MISMATCH", "artifact does not belong to caller", false));
      }
      logArtifactEvent({
        artifactId,
        userId: scope.userId,
        instanceId: scope.instanceId,
        event,
        status: typeof message.payload?.status === "string" ? (message.payload.status as "success" | "failure" | "denied") : undefined,
        reason: typeof message.payload?.reason === "string" ? message.payload.reason : undefined,
      });
      return finish(ok(message.type, message.requestId, { accepted: true }));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
