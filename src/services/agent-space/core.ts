/**
 * Agent Space 域核心（W1）：scope 校验、错误契约、审计与 ID 原语。
 *
 * 设计依据 docs/agent-space-workspace-exit-design-v3.md §3 与
 * docs/archive/2026-12-business-slimming/agent-space-execution/agent-space-execution/W1-domain-contracts.md：
 * - 每个用户对象都有 user/project/instance scope，服务层在每次读写上强制；
 * - 生命周期转换、审批、授权、幂等和审计由服务层校验；
 * - 安全保证不依赖对象文本——本模块只处理引用与状态，不承载内容正文。
 */
import { randomUUID, createHash, timingSafeEqual } from "node:crypto";

import { sqlite } from "../../db/index.js";

export interface UserScope {
  userId: string;
  projectId: string;
  instanceId: string;
}

export type AgentSpaceScopeDomain = "user" | "system";

const SCOPE_KEYS = ["userId", "projectId", "instanceId"] as const;

export class AgentSpaceError extends Error {
  constructor(
    public readonly code:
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
      | "AGENT_SPACE_UNSUPPORTED",
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "AgentSpaceError";
  }
}

export function assertScopeValid(scope: UserScope): void {
  for (const key of SCOPE_KEYS) {
    const value = scope[key];
    if (!value || typeof value !== "string" || value.trim() === "") {
      throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${key} is required`);
    }
  }
}

/** 行的 scope 三元组必须与调用 scope 完全一致；不一致一律拒绝（不返回对象）。 */
export function assertRowScope(row: { user_id: string | null; project_id: string | null; instance_id: string | null }, scope: UserScope): void {
  if (row.user_id !== scope.userId || row.project_id !== scope.projectId || row.instance_id !== scope.instanceId) {
    throw new AgentSpaceError("AGENT_SPACE_SCOPE_MISMATCH", "object belongs to another scope");
  }
}

/** 用户域行必须有完整 scope；系统域行必须三列全空（物理分域）。 */
export function assertDomainRowShape(domain: AgentSpaceScopeDomain, scope: UserScope | null): void {
  if (domain === "user") {
    if (!scope) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", "user domain requires scope");
    assertScopeValid(scope);
  } else if (scope) {
    throw new AgentSpaceError("AGENT_SPACE_SYSTEM_DOMAIN_REQUIRED", "system domain must not carry a user scope");
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

export function sha256Of(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

 interface AuditInput {
  domain?: AgentSpaceScopeDomain;
  scope?: UserScope | null;
  actor: string;
  action: string;
  objectType: string;
  objectId: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  detail?: Record<string, unknown>;
}

/** 统一生命周期审计；失败抛错（审计是契约的一部分，不静默吞掉）。 */
export function recordAgentSpaceAudit(input: AuditInput): void {
  sqlite
    .prepare(
      `INSERT INTO agent_space_audit_logs (
         audit_id, domain, user_id, project_id, instance_id,
         actor, action, object_type, object_id, from_status, to_status, detail_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId("asaudit"),
      input.domain ?? "user",
      input.scope?.userId ?? null,
      input.scope?.projectId ?? null,
      input.scope?.instanceId ?? null,
      input.actor,
      input.action,
      input.objectType,
      input.objectId,
      input.fromStatus ?? null,
      input.toStatus ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
      nowIso(),
    );
}

/** 幂等创建辅助：按 (scope, idempotency_key) 查既有行，命中直接返回。 */
export function findByIdempotencyKey(
  table: string,
  scope: UserScope,
  idempotencyKey: string,
): Record<string, unknown> | undefined {
  const row = sqlite
    .prepare(`SELECT * FROM ${table} WHERE user_id=? AND project_id=? AND instance_id=? AND idempotency_key=?`)
    .get(scope.userId, scope.projectId, scope.instanceId, idempotencyKey);
  return row as Record<string, unknown> | undefined;
}

/**
 * 幂等冲突守卫（验收 R5）：同 key 重放必须与首次内容一致；
 * 内容不同属于冲突，必须拒绝而不是静默返回旧行。
 */
export function assertIdempotencyConsistent(
  existing: Record<string, unknown> | undefined,
  contentFingerprint: (row: Record<string, unknown>) => string,
  expectedFingerprint: string,
  what: string,
): void {
  if (!existing) return;
  const actual = contentFingerprint(existing);
  if (actual !== expectedFingerprint) {
    throw new AgentSpaceError(
      "AGENT_SPACE_IDEMPOTENCY_CONFLICT",
      `${what}: idempotency key replay with different content (${actual} != ${expectedFingerprint})`,
    );
  }
}

/**
 * 可信授权登记（验收 R6）：消息存在 ≠ 用户批准。批准凭证必须绑定主体、
 * scope、操作、对象、版本；会话消息只是来源证据——登记时核验该消息是
 * role=user 且 status=sent 的同 scope 真实消息（assistant/system/failed/
 * superseded 一律拒绝）。明确指令场景由可信入口（运行时确认层）在同一
 * 操作内调用本函数登记，不新增二次确认。
 */
 interface RegisterAuthorizationInput {
  scope: UserScope;
  /** 实际作出批准的用户。 */
  subjectUser: string;
  operation: string;
  objectType: string;
  objectId: string;
  versionId?: string | null;
  extraBinding?: Record<string, string>;
  /** 来源消息 id（须同 scope、role=user、status=sent）。 */
  sourceMessageId: string;
  actor: string;
}

/**
 * extraBinding 规范化（验收 R9）：键排序稳定序列化。键序无关、内容可比，
 * 登记与核验共用同一形态，避免 JSON.stringify 顺序差异进入自然键。
 */
export function canonicalExtraBindingJson(extra?: Record<string, string> | null): string {
  if (!extra) return "";
  const sorted: Record<string, string> = {};
  // 值为 undefined 的键不参与序列化（与原先 JSON.stringify 丢弃 undefined 的结果一致）。
  for (const key of Object.keys(extra).sort()) {
    const value = extra[key];
    if (value === undefined) continue;
    sorted[key] = value;
  }
  return JSON.stringify(sorted);
}

export function registerUserAuthorization(input: RegisterAuthorizationInput): { authorizationId: string; duplicated: boolean } {
  assertScopeValid(input.scope);
  // 主体校验（验收 R9）：批准主体从可信 scope 派生——必须是 scope 本人；
  // 调用方自报他人主体（冒名）直接拒绝，不落入凭证记录。
  if (input.subjectUser !== input.scope.userId) {
    throw new AgentSpaceError(
      "AGENT_SPACE_ARGUMENT_INVALID",
      `subjectUser must be the scope's own user (${input.scope.userId}); caller-supplied subject is rejected`,
    );
  }
  const message = sqlite
    .prepare("SELECT message_id, role, status, user_id, project_id, instance_id FROM conversation_messages WHERE message_id=?")
    .get(input.sourceMessageId) as
    | { message_id: string; role: string; status: string; user_id: string; project_id: string; instance_id: string }
    | undefined;
  if (!message) throw new AgentSpaceError("AGENT_SPACE_APPROVAL_REQUIRED", `source message ${input.sourceMessageId} not found`);
  assertRowScope(message, input.scope);
  if (message.role !== "user" || message.status !== "sent") {
    throw new AgentSpaceError(
      "AGENT_SPACE_APPROVAL_REQUIRED",
      `source message must be a delivered user message (got role=${message.role}, status=${message.status})`,
    );
  }
  const extraBindingJson = canonicalExtraBindingJson(input.extraBinding);
  const naturalKey = sqlite
    .prepare(
      `SELECT authorization_id FROM agent_space_authorizations
       WHERE user_id=? AND project_id=? AND instance_id=? AND operation=? AND object_type=? AND object_id=?
         AND COALESCE(version_id,'')=? AND source_ref=? AND COALESCE(extra_binding_json,'')=?`,
    )
    .get(input.scope.userId, input.scope.projectId, input.scope.instanceId, input.operation, input.objectType,
         input.objectId, input.versionId ?? "", `conversation:${input.sourceMessageId}`,
         extraBindingJson) as { authorization_id: string } | undefined;
  if (naturalKey) return { authorizationId: naturalKey.authorization_id, duplicated: true };
  const authorizationId = newId("authz");
  // R9：登记与登记审计同事务（失败无半成品，重试不重复）。
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `INSERT INTO agent_space_authorizations (
           authorization_id, user_id, project_id, instance_id, subject_user,
           operation, object_type, object_id, version_id, extra_binding_json,
           source_kind, source_ref, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'conversation', ?, 'active', ?)`,
      )
      .run(authorizationId, input.scope.userId, input.scope.projectId, input.scope.instanceId, input.subjectUser,
           input.operation, input.objectType, input.objectId, input.versionId ?? null,
           extraBindingJson === "" ? null : extraBindingJson,
           `conversation:${input.sourceMessageId}`, nowIso());
    recordAgentSpaceAudit({
      scope: input.scope,
      actor: input.actor,
      action: "authorization.registered",
      objectType: "agent_space_authorization",
      objectId: authorizationId,
      toStatus: "active",
      detail: { operation: input.operation, boundObjectType: input.objectType, boundObjectId: input.objectId, versionId: input.versionId ?? null, sourceMessageId: input.sourceMessageId, subjectUser: input.subjectUser },
    });
  });
  tx();
  return { authorizationId, duplicated: false };
}

 interface AuthorizationBinding {
  operation: string;
  objectType: string;
  objectId: string;
  versionId?: string | null;
  extraBinding?: Record<string, string>;
}

/** 凭证核验的返回：replayed=true 表示这是已成功操作的幂等回放。 */
interface VerifiedAuthorization {
  kind: "authorization" | "owner-decision";
  ref: string;
  authorizationId: string;
  /** 已成功操作回放：直接携带首次执行记录的稳定结果，调用方不得重放业务转换。 */
  replayed: boolean;
  replayResult?: Record<string, unknown>;
}

function bindingMismatches(
  row: { operation: string; object_type: string; object_id: string; version_id: string | null; extra_binding_json: string | null },
  binding: AuthorizationBinding,
): string[] {
  const mismatches: string[] = [];
  if (row.operation !== binding.operation) mismatches.push(`operation ${row.operation}!=${binding.operation}`);
  if (row.object_type !== binding.objectType) mismatches.push("objectType");
  if (row.object_id !== binding.objectId) mismatches.push("objectId");
  if ((row.version_id ?? null) !== (binding.versionId ?? null)) mismatches.push("versionId");
  // R9：extraBinding 完整键集合比较——不能只比对调用方提供的子集。
  const storedExtra = row.extra_binding_json ? (JSON.parse(row.extra_binding_json) as Record<string, string>) : {};
  const providedExtra = binding.extraBinding ?? {};
  const storedKeys = Object.keys(storedExtra).sort().join(",");
  const providedKeys = Object.keys(providedExtra).sort().join(",");
  if (storedKeys !== providedKeys) {
    mismatches.push(`extraBinding key set (${storedKeys || "∅"} != ${providedKeys || "∅"})`);
  } else {
    for (const key of Object.keys(providedExtra)) {
      if (storedExtra[key] !== providedExtra[key]) mismatches.push(`extraBinding.${key}`);
    }
  }
  return mismatches;
}

type AuthorizationRecordRow = {
  authorization_id: string; user_id: string; project_id: string; instance_id: string; subject_user: string;
  operation: string; object_type: string; object_id: string; version_id: string | null;
  extra_binding_json: string | null; status: string; consumed_at: string | null; result_json: string | null;
};

/**
 * 批准凭证核验（验收 R6/R9）：只接受
 * - `authorization:<id>`：绑定必须与本次操作的对象/版本/附加字段完全一致
 *   （extraBinding 按完整键集合比较：缺键/多键/改值都是不匹配，键序无关）；
 *   active → 本次消耗（只由 runAuthorizedWrite 在业务事务内调用）；consumed 且绑定匹配 →
 *   幂等回放，携带首次成功操作记录的稳定结果；revoked 等其余状态拒绝。
 * - `owner-decision:<ref>`：须 owner 令牌；首个执行在同一事务内落稳定操作
 *   记录（source_kind='owner_decision'），此后同 ref+同绑定重放返回记录的
 *   稳定结果、不重新执行业务；同 ref 换绑定拒绝（一个 ref 只命名一个操作）。
 *   不依赖可变业务行判断回放（验收 R9 第五轮）。
 * 旧的 `conversation:<messageId>` 形态不作为凭证。
 */
function verifyAuthorization(
  scope: UserScope | null,
  binding: AuthorizationBinding,
  approvalRef: string,
  ownerToken?: string,
): VerifiedAuthorization {
  const trimmed = approvalRef?.trim();
  if (!trimmed) throw new AgentSpaceError("AGENT_SPACE_APPROVAL_REQUIRED", "approvalRef is required");
  const authzMatch = /^authorization:([A-Za-z0-9_-]+)$/.exec(trimmed);
  if (authzMatch) {
    if (!scope) {
      throw new AgentSpaceError("AGENT_SPACE_APPROVAL_REQUIRED", "authorization credentials require a user scope");
    }
    const row = sqlite
      .prepare("SELECT * FROM agent_space_authorizations WHERE authorization_id=?")
      .get(authzMatch[1]!) as AuthorizationRecordRow | undefined;
    if (!row) throw new AgentSpaceError("AGENT_SPACE_APPROVAL_REQUIRED", `authorization ${authzMatch[1]} not found`);
    assertRowScope(row, scope);
    const mismatches = bindingMismatches(row, binding);
    if (mismatches.length > 0) {
      throw new AgentSpaceError(
        "AGENT_SPACE_APPROVAL_REQUIRED",
        `authorization ${row.authorization_id} is bound to a different target (${mismatches.join(", ")}); replay across object/action/version is rejected`,
      );
    }
    if (row.status !== "active" && row.status !== "consumed") {
      throw new AgentSpaceError("AGENT_SPACE_APPROVAL_REQUIRED", `authorization is ${row.status}`);
    }
    if (row.status === "active") {
      sqlite.prepare("UPDATE agent_space_authorizations SET consumed_at=?, status='consumed' WHERE authorization_id=? AND status='active'")
        .run(nowIso(), row.authorization_id);
      return { kind: "authorization", ref: row.authorization_id, authorizationId: row.authorization_id, replayed: false };
    }
    // consumed 且绑定匹配（R9②）：消耗只发生在成功提交的事务里，因此这里必然
    // 是同一成功请求的重试——返回首次操作记录的稳定结果，不重新执行业务。
    if (!row.result_json) {
      throw new AgentSpaceError(
        "AGENT_SPACE_APPROVAL_REQUIRED",
        `authorization ${row.authorization_id} is consumed without a recorded outcome; replay is refused (fail-closed)`,
      );
    }
    return {
      kind: "authorization",
      ref: row.authorization_id,
      authorizationId: row.authorization_id,
      replayed: true,
      replayResult: JSON.parse(row.result_json) as Record<string, unknown>,
    };
  }
  const ownerMatch = /^owner-decision:(.+)$/.exec(trimmed);
  if (ownerMatch) {
    requireOwnerAuthorization(ownerToken, `owner-decision ${ownerMatch[1]}`);
    // 系统域（scope=null）以空串三元组入列，与用户域记录物理同表、键隔离。
    const scopeCols = scope ? [scope.userId, scope.projectId, scope.instanceId] : ["", "", ""];
    const existing = sqlite
      .prepare(
        `SELECT * FROM agent_space_authorizations
         WHERE source_kind='owner_decision' AND source_ref=? AND user_id=? AND project_id=? AND instance_id=?`,
      )
      .get(trimmed, scopeCols[0], scopeCols[1], scopeCols[2]) as AuthorizationRecordRow | undefined;
    if (existing) {
      const mismatches = bindingMismatches(existing, binding);
      if (mismatches.length > 0) {
        throw new AgentSpaceError(
          "AGENT_SPACE_APPROVAL_REQUIRED",
          `owner decision ${trimmed} is bound to a different target (${mismatches.join(", ")}); one ref names exactly one operation`,
        );
      }
      if (existing.status !== "consumed" || !existing.result_json) {
        throw new AgentSpaceError(
          "AGENT_SPACE_APPROVAL_REQUIRED",
          `owner decision ${trimmed} is ${existing.status} without a recorded outcome; replay is refused (fail-closed)`,
        );
      }
      return {
        kind: "owner-decision",
        ref: ownerMatch[1]!,
        authorizationId: existing.authorization_id,
        replayed: true,
        replayResult: JSON.parse(existing.result_json) as Record<string, unknown>,
      };
    }
    // 首个执行：随业务事务原子落记录（status=consumed；业务失败则记录一并
    // 回滚，重试重新插入）。
    const authorizationId = newId("authz");
    sqlite
      .prepare(
        `INSERT INTO agent_space_authorizations (
           authorization_id, user_id, project_id, instance_id, subject_user,
           operation, object_type, object_id, version_id, extra_binding_json,
           source_kind, source_ref, status, consumed_at, created_at
         ) VALUES (?, ?, ?, ?, 'owner', ?, ?, ?, ?, ?, 'owner_decision', ?, 'consumed', ?, ?)`,
      )
      .run(authorizationId, scopeCols[0], scopeCols[1], scopeCols[2], binding.operation, binding.objectType,
           binding.objectId, binding.versionId ?? null, canonicalExtraBindingJson(binding.extraBinding) || null,
           trimmed, nowIso(), nowIso());
    return { kind: "owner-decision", ref: ownerMatch[1]!, authorizationId, replayed: false };
  }
  throw new AgentSpaceError(
    "AGENT_SPACE_APPROVAL_REQUIRED",
    "approvalRef must be authorization:<id> (bound to this exact operation/object/version) or owner-decision:<ref> (with owner token)",
  );
}

 interface AuthorizedWriteInput<T> {
  scope: UserScope | null;
  binding: AuthorizationBinding;
  approvalRef: string;
  ownerToken?: string;
  /** 首次执行：业务写入与审计，已在凭证消耗之后、结果记录之前。 */
  write: (approval: Pick<VerifiedAuthorization, "kind">) => { recorded: Record<string, unknown>; value?: T };
  /** 同一凭证的重放：按首次记录的稳定结果构造返回值，不重新执行写入。 */
  replay: (recorded: Record<string, unknown>) => T;
}

/**
 * 授权写入的唯一入口：凭证核验与消耗、业务写入与审计、结果记录在同一事务内
 * 完成。核验或写入失败则整体回滚，凭证不失耗；已成功操作的重放只返回首次
 * 记录的结果。调用方只提供绑定与两个回调，不接触凭证核验与结果记录。
 */
export function runAuthorizedWrite<T>(input: AuthorizedWriteInput<T>): T {
  const tx = sqlite.transaction((): T => {
    const approval = verifyAuthorization(input.scope, input.binding, input.approvalRef, input.ownerToken);
    if (approval.replayed) return input.replay(approval.replayResult ?? {});
    const outcome = input.write(approval);
    recordAuthorizationOutcome(approval.authorizationId, outcome.recorded);
    return outcome.value as T;
  });
  return tx();
}

/**
 * 把成功授权操作的稳定结果记到凭证上（授权→结果关联）。只在
 * runAuthorizedWrite 的事务内、业务变更与审计之后调用，与消耗原子提交。
 */
function recordAuthorizationOutcome(authorizationId: string, result: Record<string, unknown>): void {
  const changes = sqlite
    .prepare("UPDATE agent_space_authorizations SET result_json=? WHERE authorization_id=? AND status='consumed'")
    .run(JSON.stringify(result), authorizationId);
  if (changes.changes !== 1) {
    throw new AgentSpaceError(
      "AGENT_SPACE_IDEMPOTENCY_CONFLICT",
      `authorization ${authorizationId} is not in consumed state; outcome could not be recorded`,
    );
  }
}

const OWNER_ADMIN_SETTINGS_KEY = "agent_space.owner_admin_token";

/**
 * owner/系统域授权（验收 R2）：系统域写操作与 owner 决策不能凭调用方自报
 * actor 字符串获得权限。令牌来自服务侧 settings（运维写入）或进程环境变量，
 * 两者都缺位时 fail-closed。测试与运维通过受控入口注入，不经模型可达面。
 */
export function requireOwnerAuthorization(token: string | undefined, what: string): void {
  const provided = token?.trim();
  if (!provided) {
    throw new AgentSpaceError("AGENT_SPACE_OWNER_AUTH_REQUIRED", `${what} requires an owner token`);
  }
  let expected: string | undefined;
  const row = sqlite.prepare("SELECT value FROM settings WHERE key=?").get(OWNER_ADMIN_SETTINGS_KEY) as { value: string } | undefined;
  expected = row?.value?.trim() || process.env.AGENT_SPACE_OWNER_ADMIN_TOKEN?.trim();
  if (!expected || !secretEquals(provided, expected)) {
    throw new AgentSpaceError("AGENT_SPACE_OWNER_AUTH_REQUIRED", `${what}: owner token mismatch`);
  }
}

/** 两侧先各自取 SHA-256 再恒定时间比较：长度不同时不提前返回，比较耗时与期望令牌的长度和内容无关。 */
function secretEquals(provided: string, expected: string): boolean {
  return timingSafeEqual(createHash("sha256").update(provided).digest(), createHash("sha256").update(expected).digest());
}

/** 运行时白名单字段校验（验收 R1）：引用载荷不得携带未声明字段。 */
export function assertOnlyFields(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(value).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${what}: unexpected fields ${extra.join(",")}`);
  }
}
