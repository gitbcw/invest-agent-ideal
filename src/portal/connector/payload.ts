import { listWatchRuleCatalog, type WatchRuleType } from "../../services/watch-rules.js";
import { AutomationTaskError, type batchAutomationTaskAction } from "../../services/automation-tasks.js";
import { AgentSpaceError } from "../../services/agent-space/core.js";
import type { UserAssetDescriptor } from "../../services/user-assets.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";

/** review.* 载荷校验：参数错误转成失败响应，不落到运行时错误。 */
export function reviewArgs<T>(message: PortalEnvelope, read: () => T): { value: T; response?: undefined } | { value?: undefined; response: PortalResponse } {
  try {
    return { value: read() };
  } catch (error) {
    if (error instanceof AgentSpaceError) return { response: fail(message.type, message.requestId, error.code, error.message, false) };
    throw error;
  }
}

/** review.* 载荷里的可选日期范围；给了但格式不对直接拒绝，不静默忽略。 */
/** 巡检规则更新里属于规则参数的字段;出现任一才重建 params,仅启停/优先级时不碰 params。 */
export const PATROL_RULE_PARAM_FIELDS = ["operator", "value", "period", "direction", "threshold", "multiplier"];

/** 规则参数载荷：只读白名单里的字段，值未校验。 */
type PatrolRuleParamsPayload = Partial<Record<(typeof PATROL_RULE_PARAM_FIELDS)[number], unknown>>;

/** 巡检页消息的 ruleType 白名单：只接受服务目录里 active 的规则类型。 */
export function normalizePatrolRuleType(value: unknown): WatchRuleType | null {
  if (typeof value !== "string") return null;
  return listWatchRuleCatalog().some((item) => item.key === value && item.status === "active")
    ? (value as WatchRuleType)
    : null;
}

/** 按规则类型从消息 payload 构造参数（逐字段白名单，越界值回退默认，最终由服务层校验）。 */
export function buildPatrolRuleParams(ruleType: WatchRuleType, payload: PatrolRuleParamsPayload | undefined): Record<string, unknown> {
  const periodOf = (): number | undefined => (payload?.period === undefined ? undefined : Math.trunc(Number(payload.period)));
  switch (ruleType) {
    case "price_cross":
      return { operator: payload?.operator === "<=" ? "<=" : ">=", value: Number(payload?.value) };
    case "ma_cross":
      return { period: periodOf(), direction: payload?.direction === "break_below" ? "break_below" : "break_above" };
    case "macd_cross":
      return { direction: payload?.direction === "death_cross" ? "death_cross" : "golden_cross" };
    case "kdj_cross": {
      const params: Record<string, unknown> = {
        direction: payload?.direction === "death_cross" ? "death_cross" : "golden_cross",
      };
      if (payload?.threshold !== undefined) params.threshold = Number(payload.threshold);
      return params;
    }
    case "rsi_threshold": {
      const params: Record<string, unknown> = {
        direction: payload?.direction === "above" ? "above" : "below",
        threshold: Number(payload?.threshold),
      };
      const period = periodOf();
      if (period !== undefined) params.period = period;
      return params;
    }
    case "boll_break": {
      const params: Record<string, unknown> = {
        direction: payload?.direction === "break_lower" ? "break_lower" : "break_upper",
      };
      const period = periodOf();
      if (period !== undefined) params.period = period;
      if (payload?.multiplier !== undefined) params.multiplier = Number(payload.multiplier);
      return params;
    }
    case "wr_threshold": {
      const params: Record<string, unknown> = {
        direction: payload?.direction === "below" ? "below" : "above",
        threshold: Number(payload?.threshold),
      };
      const period = periodOf();
      if (period !== undefined) params.period = period;
      return params;
    }
  }
}
export function declaredScopeField(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  for (const field of ["userId", "assistantId", "instanceId", "projectId", "workspacePath", "relativePath"]) {
    if (field in (payload as Record<string, unknown>)) return field;
  }
  return null;
}

/** 负载是否可按字段读取：非 null、非数组的对象。 */
function isPayloadObject(payload: unknown): payload is PortalPayload {
  return !!payload && typeof payload === "object" && !Array.isArray(payload);
}

function normalizeStringArray<const T extends string>(value: unknown, allowed: readonly T[], field: string): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 20 || value.some((item) => typeof item !== "string" || !(allowed as readonly string[]).includes(item))) {
    throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", field);
  }
  return [...new Set(value as T[])];
}
export function normalizeAutomationListQuery(payload: unknown) {
  if (!isPayloadObject(payload)) return {};
  return {
    query: typeof payload.query === "string" ? payload.query.trim() || undefined : undefined,
    statuses: normalizeStringArray(payload.statuses, ["paused", "active", "needs_attention", "archived", "deleted"], "statuses"),
    frequencies: normalizeStringArray(payload.frequencies, ["daily", "trading_days", "weekdays", "weekly"], "frequencies"),
    deliveryModes: normalizeStringArray(payload.deliveryModes, ["none", "wechat_summary", "wechat_on_condition"], "deliveryModes"),
    outputModes: normalizeStringArray(payload.outputModes, ["none", "agent", "create", "update"], "outputModes"),
    cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
    limit: payload.limit === undefined ? undefined : Number(payload.limit),
  };
}
export function normalizeAutomationRunListQuery(payload: unknown) {
  if (!isPayloadObject(payload)) return {};
  return {
    taskId: typeof payload.taskId === "string" && payload.taskId.trim() ? payload.taskId.trim() : undefined,
    query: typeof payload.query === "string" ? payload.query.trim() || undefined : undefined,
    statuses: normalizeStringArray(payload.statuses, ["running", "succeeded", "failed", "skipped", "cancelled"], "statuses"),
    origins: normalizeStringArray(payload.origins, ["manual", "scheduled"], "origins"),
    deliveryStatuses: normalizeStringArray(payload.deliveryStatuses, ["not_requested", "pending", "sent", "suppressed", "failed"], "deliveryStatuses"),
    hasOutput: typeof payload.hasOutput === "boolean" ? payload.hasOutput : undefined,
    from: typeof payload.from === "string" ? payload.from : undefined,
    to: typeof payload.to === "string" ? payload.to : undefined,
    cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
    limit: payload.limit === undefined ? undefined : Number(payload.limit),
  };
}
/**
 * 显式声明返回类型：守卫收窄出的 action 是字面量联合，放进对象字面量后会被拓宽成 string，
 * 就对不上服务层入参了。
 */
type BatchActionMessageFields = Pick<Parameters<typeof batchAutomationTaskAction>[0], "action" | "items" | "idempotencyKey">;
export function normalizeAutomationBatchActionPayload(payload: unknown): BatchActionMessageFields {
  if (!isPayloadObject(payload)) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "payload");
  const action = payload.action;
  if (action !== "pause" && action !== "activate" && action !== "delete") throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "action");
  if (!Array.isArray(payload.items)) throw new AutomationTaskError("AUTOMATION_BATCH_INVALID", "items");
  return {
    action,
    items: payload.items,
    idempotencyKey: typeof payload.idempotencyKey === "string" ? payload.idempotencyKey : "",
  };
}
export function isStrictBase64(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  const firstPadding = value.indexOf("=");
  return firstPadding < 0 || firstPadding >= value.length - 2;
}
/** 资产归属字段：对外响应里去掉，scope 只来自已注册的 connector。 */
type AssetOwnerField = "userId" | "projectId" | "instanceId";
/** 版本描述比资产描述多一个落盘路径。 */
type AssetVersionPrivateField = AssetOwnerField | "storagePath";
/** 服务层没有单独导出版本描述类型，从资产描述的 currentVersion 取。 */
type AssetVersionDescriptor = NonNullable<UserAssetDescriptor["currentVersion"]>;
/**
 * 去敏函数保留 `|| {}` 兜底：空入参返回空对象，所以入参和返回值都如实写成 Partial
 * （调用方传完整描述符自然满足）。
 */
type PublicAssetVersion = Partial<Omit<AssetVersionDescriptor, AssetVersionPrivateField>>;
type PublicAssetDescriptor = Partial<Omit<UserAssetDescriptor, AssetOwnerField | "currentVersion">> & { currentVersion: PublicAssetVersion | null };
export function sanitizeAssetVersion(version: Partial<AssetVersionDescriptor> | null | undefined): PublicAssetVersion {
  const { storagePath: _storagePath, userId: _userId, projectId: _projectId, instanceId: _instanceId, ...safe } = version || {};
  return safe;
}
export function sanitizeAssetDescriptor(asset: Partial<UserAssetDescriptor> | null | undefined): PublicAssetDescriptor {
  const { userId: _userId, projectId: _projectId, instanceId: _instanceId, currentVersion, ...safe } = asset || {};
  return {
    ...safe,
    ...(currentVersion ? { currentVersion: sanitizeAssetVersion(currentVersion) } : { currentVersion: null }),
  };
}
export function isArtifactEventName(value: string): value is "open" | "success" | "failure" | "download" {
  return value === "open" || value === "success" || value === "failure" || value === "download";
}

// ---------- method.*/skill.* 工作空间消息的载荷规整（scope 一律来自注册 connector） ----------

const MAX_WORKSPACE_TEXT_CHARS = 256 * 1024;
export function workspaceString(payload: PortalPayload | undefined, field: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const value = payload?.[field];
  if (value === undefined || value === null) {
    if (opts.required) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} must be a string`);
  const trimmed = value.trim();
  if (opts.required && !trimmed) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} is required`);
  const max = opts.max ?? 300;
  if (trimmed.length > max) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} exceeds ${max} chars`);
  return trimmed;
}
export function workspaceText(payload: PortalPayload | undefined, field = "text"): string {
  const value = payload?.[field];
  if (typeof value !== "string" || !value.trim()) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} is required`);
  if (value.length > MAX_WORKSPACE_TEXT_CHARS) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${field} exceeds ${MAX_WORKSPACE_TEXT_CHARS} chars`);
  return value;
}
export function workspaceConstraints(payload: PortalPayload | undefined): string[] | undefined {
  const value = payload?.adoptionConstraints;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 6 || value.some((item) => typeof item !== "string")) {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", "adoptionConstraints must be a string array");
  }
  return value as string[];
}

/** GUI 显式动作的幂等键/凭证来源引用。 */
export function workspaceActionKey(message: PortalEnvelope, payload: PortalPayload | undefined): string {
  const key = workspaceString(payload, "idempotencyKey", { max: 500 });
  return key ?? `req:${message.requestId}`;
}

/** GUI 动作审计主体：已认证 Portal 会话用户（scope 派生，浏览器不可自报）。 */
export function portalActor(scope: ConnectorScope): string {
  return `portal:${scope.userId}`;
}

/** method 与 skill 工作空间消息的统一响应包装：AgentSpaceError 透传服务层错误码。 */
export async function agentSpaceCall(message: PortalEnvelope, fn: () => unknown | Promise<unknown>): Promise<PortalResponse> {
  try {
    return ok(message.type, message.requestId, await fn());
  } catch (error) {
    if (error instanceof AgentSpaceError) {
      return fail(message.type, message.requestId, error.code, error.message, false);
    }
    throw error;
  }
}
