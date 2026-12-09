import { config } from "../../lib/config.js";
import { DEFAULT_INSTANCE_ID, DEFAULT_PROJECT_ID, DEFAULT_USER_ID } from "../../lib/user-context.js";
import { type AiProjectRuntimeContext } from "../../platform/project-registry.js";
import type { ConversationChannel } from "../../services/conversation-log.js";
import type { PortalPayload } from "./protocol.js";

export function env(name: string, fallback?: string) {
  const value = process.env[name]?.trim();
  return value || fallback;
}

function connectorIdPrefix() {
  if (config.portal.localOnly) return "local";
  return env("PORTAL_CONNECTOR_ID_PREFIX", "local")!;
}

function connectorRuntimeLabel() {
  if (config.portal.localOnly) return "本机开发";
  return env("PORTAL_CONNECTOR_RUNTIME_LABEL", connectorIdPrefix())!;
}

function csvEnvSet(name: string): Set<string> {
  return new Set(
    (process.env[name] || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}
export function connectorScopeAllowed(project: AiProjectRuntimeContext) {
  if (config.portal.localOnly) return true;
  const include = csvEnvSet("PORTAL_CONNECTOR_INCLUDE_ASSISTANTS");
  const exclude = csvEnvSet("PORTAL_CONNECTOR_EXCLUDE_ASSISTANTS");
  const keys = new Set([project.instanceId, project.ownerUserId]);
  if (include.size > 0 && ![...keys].some((key) => include.has(key))) return false;
  if ([...keys].some((key) => exclude.has(key))) return false;
  return true;
}
export type ConnectorScope = {
  userId: string;
  assistantId: string;
  instanceId: string;
  projectId: string;
  connectorId: string;
  displayName: string;
};
export function localPayloadScope(scope: ConnectorScope, payload: PortalPayload | undefined) {
  return {
    userId: scope.userId,
    assistantId: scope.assistantId,
    instanceId: scope.instanceId,
    projectId: scope.projectId,
    // channel 由浏览器自报、这里不校验，按服务层入参类型透传。
    channel: payload?.channel as ConversationChannel | undefined,
  };
}
export function automationScope(scope: ConnectorScope) {
  return { userId: scope.userId, instanceId: scope.instanceId, projectId: scope.projectId };
}
export function scopeFromEnv(): ConnectorScope {
  const userId = env("PORTAL_USER_ID", DEFAULT_USER_ID)!;
  const instanceId = env("PORTAL_INSTANCE_ID", DEFAULT_INSTANCE_ID)!;
  const assistantId = env("PORTAL_ASSISTANT_ID", instanceId)!;
  return {
    userId,
    instanceId,
    assistantId,
    projectId: env("PORTAL_PROJECT_ID", DEFAULT_PROJECT_ID)!,
    connectorId: env("PORTAL_CONNECTOR_ID", `${connectorIdPrefix()}-${assistantId}`)!,
    displayName: env("PORTAL_CONNECTOR_DISPLAY_NAME", `${connectorRuntimeLabel()} 投资助手`)!,
  };
}
export function scopeFromProject(project: AiProjectRuntimeContext): ConnectorScope {
  return {
    userId: project.ownerUserId,
    assistantId: project.instanceId,
    instanceId: project.instanceId,
    projectId: project.legacyProjectId || DEFAULT_PROJECT_ID,
    connectorId: `${connectorIdPrefix()}-${project.instanceId}`,
    displayName: project.name ? `${connectorRuntimeLabel()} ${project.name}` : `${connectorRuntimeLabel()} ${project.ownerUserId} 投资助手`,
  };
}
