

export const PROTOCOL_VERSION = "2026-08-05";

const LEGACY_PROTOCOL_VERSION = "2026-07-04";

export const TYPES = {
  REGISTER: "connector.register",
  HEARTBEAT: "connector.heartbeat",
  CONVERSATION_LIST: "conversation.list",
  CONVERSATION_GET: "conversation.get",
  CONVERSATION_CHAT: "conversation.chat",
  CONVERSATION_REGENERATE: "conversation.regenerate",
  CONVERSATION_FEEDBACK: "conversation.feedback",
  CONVERSATION_CANCEL: "conversation.cancel",
  TRACE_GET: "trace.get",
  CONVERSATION_CHAT_PROGRESS: "conversation.chat.progress",
  CONVERSATION_ORGANIZE: "conversation.organize",
  REPORT_ASSET_GET: "report.asset.get",
  REPORT_MAPPING_GET: "report.mapping.get",
  ARTIFACT_GET: "artifact.get",
  ARTIFACT_EVENT: "artifact.event",
  ATTACHMENT_GET: "attachment.get",
  AUTOMATION_LIST: "automation.list",
  AUTOMATION_GET: "automation.get",
  AUTOMATION_CREATE: "automation.create",
  AUTOMATION_UPDATE: "automation.update",
  AUTOMATION_ACTIVATE: "automation.activate",
  AUTOMATION_PAUSE: "automation.pause",
  AUTOMATION_BATCH_ACTION: "automation.batch_action",
  AUTOMATION_RUN_NOW: "automation.run_now",
  AUTOMATION_RUNS_LIST: "automation.runs.list",
  RULE_PATROL_STATUS: "rule_patrol.status",
  MODELS_STATE: "models.state",
  USAGE_SUMMARY: "usage.summary",
  USAGE_RECORDS: "usage.records",
  RULE_PATROL_RUN_NOW: "rule_patrol.run_now",
  RULE_PATROL_RULES_LIST: "rule_patrol.rules.list",
  RULE_PATROL_RULES_CREATE: "rule_patrol.rules.create",
  RULE_PATROL_RULES_UPDATE: "rule_patrol.rules.update",
  RULE_PATROL_RULES_DELETE: "rule_patrol.rules.delete",
  RULE_PATROL_RULES_DRY_RUN: "rule_patrol.rules.dry_run",
  AUTOMATION_RUN_GET: "automation.run.get",
  AUTOMATION_CONTINUE_IN_CHAT: "automation.continue_in_chat",
  ASSET_LIST: "asset.list",
  ASSET_FOLDER_LIST: "asset.folder.list",
  ASSET_FOLDER_CREATE: "asset.folder.create",
  ASSET_FOLDER_RENAME: "asset.folder.rename",
  ASSET_FOLDER_DELETE: "asset.folder.delete",
  ASSET_MOVE: "asset.move",
  ASSET_GET: "asset.get",
  ASSET_VERSION_GET: "asset.version.get",
  ASSET_VERSIONS_LIST: "asset.versions.list",
  ASSET_UPLOAD: "asset.upload",
  ASSET_CONVERSATION_SAVE: "asset.conversation.save",
  ASSET_RENAME: "asset.rename",
  ASSET_ARCHIVE: "asset.archive",
  ASSET_DELETE: "asset.delete",
  ASSET_RESTORE_VERSION: "asset.restore_version",
  ASSET_CONVERT_TO_XLSX: "asset.convert_to_xlsx",
  ASSET_REFERENCES_LIST: "asset.references.list",
  ASSET_WORKSPACE_USAGE: "asset.workspace_usage",
  ATTENTION_LIST: "attention.list",
  ATTENTION_GET: "attention.get",
  AUTOMATION_DETAIL: "automation.detail",
  PREFERENCE_GET: "preference.get",
  PREFERENCE_SET: "preference.set",
  ATTENTION_OPEN_CONVERSATION: "attention.open_conversation",
  ATTENTION_RESOLVE: "attention.resolve",
  // Review methods and structured results (T-837, 2026-12-05): read-only views of
  // the method contracts and their persisted results.
  REVIEW_METHODS_LIST: "review.methods.list",
  REVIEW_METHOD_GET: "review.method.get",
  REVIEW_RESULT_GET: "review.result.get",
  REVIEW_SERIES_GET: "review.series.get",
  REVIEW_PRESETS_LIST: "review.presets.list",
  REVIEW_PRESET_ADOPT: "review.preset.adopt",
  BACKTEST_REPORT_GET: "backtest.report.view",
  // Backtest run list (2026-12-04「回测」页): read-only recent runs for the scope.
  BACKTEST_RUNS_LIST: "backtest.runs.list",
  METHOD_LIST: "method.list",
  METHOD_ASSET_LIST: "method.asset.list",
  METHOD_GET: "method.get",
  METHOD_VERSIONS: "method.versions",
  METHOD_DIFF: "method.diff",
  METHOD_CREATE: "method.create",
  METHOD_ADD_VERSION: "method.add_version",
  METHOD_ADOPT: "method.adopt",
  STRATEGY_SET_PRIMARY: "strategy.set_primary",
  METHOD_REVOKE: "method.revoke",
  SKILL_LIST_PRIVATE: "skill.list_private",
  SKILL_LIST_INSTALLED: "skill.list_installed",
  SKILL_LIST_CATALOG: "skill.list_catalog",
  SKILL_LIST_PROJECT_FILES: "skill.list_project_files",
  SKILL_GET: "skill.get",
  SKILL_CREATE: "skill.create",
  SKILL_EDIT: "skill.edit",
  SKILL_COMPARE_VERSIONS: "skill.compare_versions",
  SKILL_SET_ENABLED: "skill.set_enabled",
  SKILL_INSTALL: "skill.install",
  SKILL_UNINSTALL: "skill.uninstall",
  SKILL_INSTALLATION_STATUS: "skill.installation_status",
  SKILL_UPGRADE: "skill.upgrade",
} as const;
/**
 * 命令处理读取的负载形状：按字段名读取的非数组对象，字段值仍是未校验的 unknown，
 * 由各处理处自行收窄。非对象负载（null、字符串、数组）按字段读取时等同字段缺失，
 * 所以入站命令统一按这个形状读。
 */
export type PortalPayload = Record<string, unknown>;
/** 协议信封；payload 线上可以是任意 JSON 值，命令处理处用 PortalEnvelope<PortalPayload>。 */
export type PortalEnvelope<T = unknown> = {
  protocolVersion: string;
  requestId: string;
  type: string;
  sentAt: string;
  payload?: T;
};
export type PortalResponse = {
  protocolVersion: string;
  requestId: string;
  type: string;
  ok: boolean;
  sentAt: string;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
};
export function ok(type: string, requestId: string, data: unknown): PortalResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    type,
    ok: true,
    sentAt: new Date().toISOString(),
    data,
  };
}
export function fail(type: string, requestId: string, code: string, message: string, retryable = false): PortalResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    type,
    ok: false,
    sentAt: new Date().toISOString(),
    error: { code, message, retryable },
  };
}

function negotiatedProtocolVersion(requested: string): string {
  return requested === LEGACY_PROTOCOL_VERSION ? LEGACY_PROTOCOL_VERSION : PROTOCOL_VERSION;
}
export function withProtocolVersion(response: PortalResponse, requested: string): PortalResponse {
  return { ...response, protocolVersion: negotiatedProtocolVersion(requested) };
}
export function requiresCurrentProtocol(type: string): boolean {
  if (type.startsWith("asset.") || type.startsWith("method.") || type.startsWith("skill.") || type.startsWith("attention.") || type.startsWith("preference.") || type.startsWith("review.") || type === TYPES.AUTOMATION_DETAIL) return true;
  return type === TYPES.AUTOMATION_CREATE || type === TYPES.AUTOMATION_UPDATE;
}
export function envelope(type: string, requestId: string, payload: unknown): PortalEnvelope {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    type,
    sentAt: new Date().toISOString(),
    payload,
  };
}
