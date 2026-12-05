import type { PortalProtocolVersion } from "./version";

/**
 * Connector <-> Relay 的统一消息信封(见协议 §Envelope)。
 *
 * 任何方向(请求、响应、事件、错误)都走 Envelope,通过 `type` 区分语义。
 */
export interface PortalEnvelope<T = unknown> {
  protocolVersion: PortalProtocolVersion;
  requestId: string;
  type: string;
  sentAt: string;
  payload: T;
}

export interface PortalResponse<T = unknown> {
  protocolVersion: PortalProtocolVersion;
  requestId: string;
  type: string;
  ok: boolean;
  sentAt: string;
  data?: T;
  error?: PortalError;
}

export type PortalErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONNECTOR_CONFLICT"
  | "CONNECTOR_OFFLINE"
  | "ASSISTANT_NOT_FOUND"
  | "CONVERSATION_NOT_FOUND"
  | "INVALID_REQUEST"
  | "TIMEOUT"
  | "CONCURRENT_TASK_LIMIT"
  | "ACP_FAILED"
  | "INTERNAL_ERROR"
  | "ARTIFACT_INVALID_PATH"
  | "ARTIFACT_NOT_FOUND"
  | "ARTIFACT_UNSUPPORTED"
  | "ARTIFACT_TOO_LARGE"
  | "ARTIFACT_UNSAFE"
  | "ARTIFACT_SCOPE_MISMATCH"
  | "REPORT_ASSET_INVALID_PATH"
  | "REPORT_ASSET_NOT_FOUND"
  | "REPORT_ASSET_UNSUPPORTED"
  | "REPORT_ASSET_TOO_LARGE"
  // File-retention governance (added 2026-07-25). All additive: existing
  // connectors keep working, the Portal gates the new features on capability.
  | "ATTACHMENT_NOT_FOUND"
  // Legacy compatibility only. Current attachment.get returns ok:true with
  // status=expired/deleted for normal lifecycle states.
  | "ATTACHMENT_EXPIRED"
  | "ATTACHMENT_DELETED"
  | "ARTIFACT_INVALID_CURSOR"
  | "ARTIFACT_EXPIRED"
  | "ARTIFACT_DELETED"
  | "ARTIFACT_NOT_DELETABLE"
  | "ARTIFACT_DELETE_CONFIRMATION_REQUIRED"
  | "ARTIFACT_DELETE_CONFIRMATION_EXPIRED"
  | "ARTIFACT_DELETE_CONFLICT"
  // Automation task errors are returned by the runtime connector. Keep the
  // public union additive so Portal routes can preserve connector error codes.
  | "AUTOMATION_INVALID_SCOPE"
  | "AUTOMATION_SCOPE_MISMATCH"
  | "AUTOMATION_TASK_NOT_FOUND"
  | "AUTOMATION_TASK_EXISTS"
  | "AUTOMATION_REVISION_NOT_FOUND"
  | "AUTOMATION_REVISION_CONFLICT"
  | "AUTOMATION_INVALID_TASK_ID"
  | "AUTOMATION_INVALID_NAME"
  | "AUTOMATION_INVALID_DESCRIPTION"
  | "AUTOMATION_INVALID_SCHEDULE"
  | "AUTOMATION_ASSET_REQUIRED"
  | "AUTOMATION_ASSET_INVALID_PATH"
  | "AUTOMATION_ASSET_UNSUPPORTED_TYPE"
  | "AUTOMATION_ASSET_TOO_LARGE"
  | "AUTOMATION_ASSET_MIME_MISMATCH"
  | "AUTOMATION_ASSET_INVALID_CONTENT"
  | "AUTOMATION_ASSET_EXISTS"
  | "AUTOMATION_ASSET_SOURCE_IMMUTABLE"
  | "AUTOMATION_ASSET_NOT_FOUND"
  | "AUTOMATION_ASSET_UNSAFE"
  | "AUTOMATION_ASSET_CHECKSUM_MISMATCH"
  | "AUTOMATION_WORKSPACE_NOT_FOUND"
  | "AUTOMATION_RUN_NOT_FOUND"
  | "AUTOMATION_RUN_IDEMPOTENCY_CONFLICT"
  | "AUTOMATION_RUN_ALREADY_FINISHED"
  | "AUTOMATION_RUN_STATUS_INVALID"
  | "AUTOMATION_RUN_LEASE_LOST"
  | "AUTOMATION_TASK_BUSY"
  | "AUTOMATION_TASK_NOT_ACTIVE"
  | "AUTOMATION_TASK_NEEDS_ATTENTION"
  | "AUTOMATION_TASK_ARCHIVED"
  | "AUTOMATION_TASK_DELETED"
  // Agent-space object errors (T-538) are raised by the runtime service layer
  // (src/services/agent-space/core.ts AgentSpaceError) and surfaced verbatim.
  | "AGENT_SPACE_SCOPE_MISMATCH"
  | "AGENT_SPACE_NOT_FOUND"
  | "AGENT_SPACE_INVALID_TRANSITION"
  | "AGENT_SPACE_APPROVAL_REQUIRED"
  | "AGENT_SPACE_IMMUTABLE"
  | "AGENT_SPACE_VERSION_INVALID"
  | "AGENT_SPACE_SYSTEM_DOMAIN_REQUIRED"
  | "AGENT_SPACE_VISIBILITY_INVALID"
  | "AGENT_SPACE_ARGUMENT_INVALID"
  | "AGENT_SPACE_IDEMPOTENCY_CONFLICT"
  | "AGENT_SPACE_OWNER_AUTH_REQUIRED"
  | "AGENT_SPACE_ADOPTION_CONSTRAINT"
  | "AGENT_SPACE_UNSUPPORTED"
  | "ATTENTION_NOT_FOUND"
  | "STATE_CANDIDATE_NOT_FOUND"
  | "REVIEW_TABLE_NOT_FOUND"
  | "REVIEW_ROW_NOT_FOUND"
  | "REVIEW_RESULT_NOT_FOUND"
  | "REVIEW_SERIES_NOT_FOUND"
  | "REVIEW_METHOD_NOT_FOUND"
  | "BACKTEST_REPORT_NOT_FOUND"
  | "AUTOMATION_BATCH_INVALID"
  | "AUTOMATION_INVALID_CURSOR"
  | "AUTOMATION_DATA_CORRUPT"
  | "ASSET_INVALID_SCOPE"
  | "ASSET_NOT_FOUND"
  | "ASSET_SCOPE_MISMATCH"
  | "ASSET_UNSUPPORTED_FORMAT"
  | "ASSET_TOO_LARGE"
  | "ASSET_MIME_MISMATCH"
  | "ASSET_INVALID_CONTENT"
  | "ASSET_ARCHIVED"
  | "ASSET_VERSION_CONFLICT"
  | "ASSET_IDEMPOTENCY_CONFLICT"
  | "ASSET_COMMIT_FAILED"
  | "ASSET_PATH_UNSAFE"
  | "ASSET_CONFIRMATION_REQUIRED"
  | "ASSET_FOLDER_NOT_FOUND"
  | "ASSET_FOLDER_NAME_CONFLICT"
  | "ASSET_FOLDER_DEPTH_EXCEEDED"
  | "ASSET_FOLDER_NOT_EMPTY"
  | "UPLOAD_REQUEST_TOO_LARGE"
  | "USER_STORAGE_QUOTA_EXCEEDED"
  | "REPORT_MAPPING_NOT_FOUND";

export interface PortalError {
  code: PortalErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export const PORTAL_TYPES = {
  REGISTER: "connector.register",
  HEARTBEAT: "connector.heartbeat",
  UNREGISTER: "connector.unregister",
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
  ARTIFACT_PUBLISH_LEGACY: "artifact.publish.legacy",
  ARTIFACT_EVENT: "artifact.event",
  CONVERSATION_SYNC: "conversation.sync",
  DASHBOARD_SNAPSHOT: "dashboard.snapshot",
  // Attachment reads remain current. Artifact library list is retained for
  // historical mock/schema compatibility.
  ATTACHMENT_GET: "attachment.get",
  ARTIFACT_LIBRARY_LIST: "artifact.library.list",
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
  AUTOMATION_ASSET_GET: "automation.asset.get",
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
  // Workspace methods & skills (T-538): agent-space objects exposed through
  // the connector with scope derived from the registered connector scope.
  // Keep the keys aligned with the connector-side TYPES table in
  // src/portal/connector.ts.
  METHOD_LIST: "method.list",
  METHOD_ASSET_LIST: "method.asset.list",
  METHOD_WORKING_COPY_GET: "method.working_copy.get",
  METHOD_WORKING_COPY_SAVE: "method.working_copy.save",
  METHOD_WORKING_COPY_CLEAR: "method.working_copy.clear",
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
  SKILL_INSTALLATION_STATUS: "skill.installation_status",
  SKILL_LIST_PROJECT_FILES: "skill.list_project_files",
  SKILL_GET: "skill.get",
  SKILL_CREATE: "skill.create",
  SKILL_EDIT: "skill.edit",
  SKILL_COMPARE_VERSIONS: "skill.compare_versions",
  SKILL_SET_ENABLED: "skill.set_enabled",
  SKILL_INSTALL: "skill.install",
  SKILL_UNINSTALL: "skill.uninstall",
  SKILL_UPGRADE: "skill.upgrade",
  // Attention & preferences (T-539): failure-telling facts owned by the
  // service layer; Portal renders the list/card, WeChat is only a projection.
  ATTENTION_LIST: "attention.list",
  ATTENTION_GET: "attention.get",
  AUTOMATION_DETAIL: "automation.detail",
  PREFERENCE_GET: "preference.get",
  PREFERENCE_SET: "preference.set",
  ATTENTION_OPEN_CONVERSATION: "attention.open_conversation",
  ATTENTION_RESOLVE: "attention.resolve",
  STATE_CANDIDATES_LIST: "state.candidates.list",
  STATE_CANDIDATE_APPROVE: "state.candidate.approve",
  STATE_CANDIDATE_REJECT: "state.candidate.reject",
  // Review tables (T-823): read model derived from workbook-backed automation
  // tasks. Numbers travel without texts; texts are fetched on drill-down.
  REVIEW_TABLES_LIST: "review.tables.list",
  REVIEW_TABLE_GET: "review.table.get",
  REVIEW_ROW_GET: "review.row.get",
  // Review methods and structured results (T-837, 2026-12-05): read-only views of
  // method contracts and their persisted results. Scope always comes from the
  // registered connector; payloads carry no scope fields.
  REVIEW_METHODS_LIST: "review.methods.list",
  REVIEW_METHOD_GET: "review.method.get",
  REVIEW_RESULT_GET: "review.result.get",
  REVIEW_SERIES_GET: "review.series.get",
  REVIEW_PRESETS_LIST: "review.presets.list",
  REVIEW_PRESET_ADOPT: "review.preset.adopt",
  // Backtest report view (T-832): read-only terminal-state data for an
  // artifact-bound backtest run, keyed by the conversation artifact id.
  BACKTEST_REPORT_GET: "backtest.report.view",
  // Backtest run list (2026-12-04「回测」页): read-only recent runs for the scope.
  BACKTEST_RUNS_LIST: "backtest.runs.list",
  // Retained only so old route modules can return a deterministic disabled
  // response during the Portal read-only migration. The connector no longer
  // advertises or handles these commands.
  ARTIFACT_DELETE_PREPARE: "artifact.delete.prepare",
  ARTIFACT_DELETE_CONFIRM: "artifact.delete.confirm"
} as const;

export type PortalType = (typeof PORTAL_TYPES)[keyof typeof PORTAL_TYPES];
