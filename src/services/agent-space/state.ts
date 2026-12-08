/** 经验/流程状态包：按 scope 检索生效版本，供装配与注入使用。 */

import { sqlite } from "../../db/index.js";

type StateObjectTable = "agent_space_lessons" | "agent_space_workflows";

import {
  AgentSpaceError,
  assertOnlyFields,
  assertRowScope,
  assertScopeValid,
  nowIso,
  type UserScope,
} from "./core.js";

interface ScopeStateInventoryItem {
  objectType: "lesson" | "workflow";
  objectId: string;
  versionId: string | null;
  title: string;
  status: string;
  expiresAt: string | null;
  evidenceState: string | null;
  ownerKind: string | null;
  ownerId: string | null;
  content: Record<string, unknown>;
}

/** scope 内全量状态清点（R1）：含非有效对象与到期信息，跨 scope 不可见。 */
function listScopeStateInventory(scope: UserScope): ScopeStateInventoryItem[] {
  const kinds: Array<"lesson" | "workflow"> = ["lesson", "workflow"];
  const items: ScopeStateInventoryItem[] = [];
  for (const kind of kinds) {
    const table: StateObjectTable = kind === "lesson" ? "agent_space_lessons" : "agent_space_workflows";
    const versionTable = kind === "lesson" ? "agent_space_lesson_versions" : "agent_space_workflow_versions";
    const idColumn = kind === "lesson" ? "lesson_id" : "workflow_id";
    const rows = sqlite
      .prepare(
        `SELECT h.${idColumn} AS objectId, h.title, h.status, h.expires_at AS expiresAt,
                ${kind === "lesson" ? "h.evidence_state" : "NULL"} AS evidenceState,
                h.owner_kind AS ownerKind, h.owner_id AS ownerId, v.content_json AS content, v.version_id AS versionId
         FROM ${table} h LEFT JOIN ${versionTable} v ON v.version_id = h.current_version_id
         WHERE h.user_id=? AND h.project_id=? AND h.instance_id=?`,
      )
      .all(scope.userId, scope.projectId, scope.instanceId) as Array<{
      objectId: string; title: string; status: string; expiresAt: string | null; evidenceState: string | null;
      ownerKind: string | null; ownerId: string | null; content: string | null; versionId: string | null;
    }>;
    for (const r of rows) {
      items.push({
        objectType: kind, objectId: r.objectId, versionId: r.versionId, title: r.title,
        status: r.status, expiresAt: r.expiresAt, evidenceState: r.evidenceState,
        ownerKind: r.ownerKind, ownerId: r.ownerId,
        content: r.content ? JSON.parse(r.content) : {},
      });
    }
  }
  return items;
}

export interface StatePacketEntry {
  objectType: "lesson" | "workflow";
  objectId: string;
  versionId: string;
  title: string;
  content: Record<string, unknown>;
  contentChars: number;
}

export interface StatePacketExclusion {
  objectType: "lesson" | "workflow";
  objectId: string;
  reason: "out-of-scope" | "conflict-evidence" | "duplicate-content" | "budget-exhausted" | "inactive-status" | "expired";
  /** inactive-status/expired 时携带对象当前状态，供 run-basis 解释。 */
  status?: string;
}

export interface ScopedStatePacket {
  entries: StatePacketEntry[];
  exclusions: StatePacketExclusion[];
  retrieval: {
    scanned: number;
    included: number;
    budgetChars: number;
    usedChars: number;
    offset: number;
    hasMore: boolean;
    scopeOwners: Array<{ ownerKind: string; ownerId: string }>;
  };
}

/**
 * 作用域 State Packet（W5）：只检索属于本次执行上下文的状态——任务入口取
 * task 归属 + 执行 Agent 归属，会话入口取 conversation + Agent 归属；草稿/
 * 拒绝/停用/过期本就不在有效集；counterexample 证据冲突排除；同内容去重；
 * 起始检索与补查共用**硬预算**（总字符预算跨分页恒定，超预算条目永远不可
 * 达并有记录）。全部排除/去重/截断都有解释记录；状态只读——本包不创建
 * 任务、不写资产、不发通知。
 */
export function buildScopedStatePacket(input: {
  scope: UserScope;
  ownerKind: "conversation" | "task" | "agent";
  ownerId: string;
  /** 额外纳入的 Agent 归属状态（执行 Agent）；与主归属并列。 */
  agentId?: string | null;
  budgetChars: number;
  offset?: number;
  /** 分页大小：与 hasMore 构成续页契约（预算内集合切片）。 */
  pageSize?: number;
}): ScopedStatePacket {
  assertScopeValid(input.scope);
  const budgetChars = Math.max(0, Math.floor(input.budgetChars));
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const pageSize = input.pageSize !== undefined ? Math.max(1, Math.floor(input.pageSize)) : undefined;
  const scopeOwners: Array<{ ownerKind: string; ownerId: string }> = [{ ownerKind: input.ownerKind, ownerId: input.ownerId }];
  if (input.agentId && !(input.ownerKind === "agent" && input.ownerId === input.agentId)) {
    scopeOwners.push({ ownerKind: "agent", ownerId: input.agentId });
  }
  // 返工 R1：清点 scope 内全部状态（含非有效），过期/停用等静默过滤改为
  // 可审计排除；跨 scope 对象从查询层就不可枚举。
  const inventory = listScopeStateInventory(input.scope);
  const exclusions: StatePacketExclusion[] = [];
  const candidates: Array<{ objectType: "lesson" | "workflow"; objectId: string; versionId: string; title: string; content: Record<string, unknown>; evidenceState: string | null }> = [];
  const now = nowIso();
  for (const item of inventory) {
    if (item.status === "expired" || (item.expiresAt !== null && item.expiresAt <= now)) {
      exclusions.push({ objectType: item.objectType, objectId: item.objectId, reason: "expired", status: item.status });
      continue;
    }
    if (item.status !== "active") {
      exclusions.push({ objectType: item.objectType, objectId: item.objectId, reason: "inactive-status", status: item.status });
      continue;
    }
    const matches = scopeOwners.some((o) => item.ownerKind === o.ownerKind && item.ownerId === o.ownerId);
    if (!matches) {
      exclusions.push({ objectType: item.objectType, objectId: item.objectId, reason: "out-of-scope" });
      continue;
    }
    if (item.evidenceState === "counterexample") {
      exclusions.push({ objectType: item.objectType, objectId: item.objectId, reason: "conflict-evidence", status: item.evidenceState });
      continue;
    }
    candidates.push({ objectType: item.objectType, objectId: item.objectId, versionId: item.versionId ?? "", title: item.title, content: item.content, evidenceState: item.evidenceState });
  }
  const inScope = candidates;
  // 去重：同内容（规范化 JSON 摘要）只保留首个，重复记录原因。
  const seenContent = new Set<string>();
  const deduped: typeof inScope = [];
  for (const candidate of inScope) {
    const fingerprint = `${candidate.objectType}:${JSON.stringify(candidate.content)}`;
    if (seenContent.has(fingerprint)) {
      exclusions.push({ objectType: candidate.objectType, objectId: candidate.objectId, reason: "duplicate-content" });
      continue;
    }
    seenContent.add(fingerprint);
    deduped.push(candidate);
  }
  // 硬预算：按稳定顺序累计；超预算条目记录并永远不可达（分页不越过预算）。
  const budgeted: typeof deduped = [];
  let used = 0;
  for (const candidate of deduped) {
    const chars = JSON.stringify(candidate.content).length;
    if (used + chars > budgetChars) {
      exclusions.push({ objectType: candidate.objectType, objectId: candidate.objectId, reason: "budget-exhausted" });
      continue;
    }
    used += chars;
    budgeted.push(candidate);
  }
  // 返工 R2：pageSize 与 hasMore 构成真实续页契约——预算内集合按页切片，
  // hasMore 在仍有下一页时为 true。
  const page = pageSize === undefined ? budgeted.slice(offset) : budgeted.slice(offset, offset + pageSize);
  return {
    entries: page.map((candidate) => ({
      objectType: candidate.objectType,
      objectId: candidate.objectId,
      versionId: candidate.versionId,
      title: candidate.title,
      content: candidate.content,
      contentChars: JSON.stringify(candidate.content).length,
    })),
    exclusions,
    retrieval: {
      scanned: candidates.length,
      included: page.length,
      budgetChars,
      usedChars: used,
      offset,
      hasMore: offset + page.length < budgeted.length,
      scopeOwners,
    },
  };
}

/**
 * 按冻结 versionId 读取状态对象内容（W5 注入侧）：内容来自不可变版本行，
 * 与 run-basis 记录的 versionId 一致，保证查证可重现。
 */
export function readStateVersionContent(
  scope: UserScope,
  objectType: "lesson" | "workflow",
  versionId: string,
): Record<string, unknown> {
  assertScopeValid(scope);
  const table = objectType === "lesson" ? "agent_space_lesson_versions" : "agent_space_workflow_versions";
  const idColumn = objectType === "lesson" ? "lesson_id" : "workflow_id";
  const parentTable = objectType === "lesson" ? "agent_space_lessons" : "agent_space_workflows";
  const row = sqlite
    .prepare(
      `SELECT v.content_json AS content, p.user_id AS user_id, p.project_id AS project_id, p.instance_id AS instance_id
       FROM ${table} v JOIN ${parentTable} p ON p.${idColumn} = v.${idColumn}
       WHERE v.version_id=?`,
    )
    .get(versionId) as { content: string; user_id: string | null; project_id: string | null; instance_id: string | null } | undefined;
  if (!row) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `${objectType} version ${versionId}`);
  assertRowScope(row, scope);
  return JSON.parse(row.content) as Record<string, unknown>;
}
