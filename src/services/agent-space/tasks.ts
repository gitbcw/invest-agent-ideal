/**
 * TaskDependency（W1 底座；返工 R1）与运行结果分层记录（W5）。
 *
 * 语义：依赖登记必须验证真实归属——task/agent/引用对象全部同 scope 校验；
 * agent_state 没有注册面，fail-closed 拒绝占位。
 */
import { sqlite } from "../../db/index.js";
import {
  AgentSpaceError,
  assertRowScope,
  assertScopeValid,
  newId,
  nowIso,
  recordAgentSpaceAudit,
  type UserScope,
} from "./core.js";
import { resolveMethodVersion } from "./methods.js";

export type DependencyKind = "skill" | "method" | "asset_input" | "asset_output" | "agent_state";

export interface UpsertDependencyInput {
  scope: UserScope;
  taskId: string;
  agentId?: string;
  kind: DependencyKind;
  refId: string;
  versionPolicy: "pinned" | "latest";
  pinnedVersionId?: string;
  metadata?: Record<string, unknown>;
  actor: string;
}

type DependencyRow = {
  dependency_id: string;
  task_id: string;
  user_id: string;
  project_id: string;
  instance_id: string;
  agent_id: string | null;
  kind: DependencyKind;
  ref_id: string;
  version_policy: "pinned" | "latest";
  pinned_version_id: string | null;
  metadata_json: string | null;
  created_at: string;
  updated_at: string;
};

const VALID_KINDS: DependencyKind[] = ["skill", "method", "asset_input", "asset_output", "agent_state"];

/** 任务归属校验：task 必须是同 scope 的真实 automation task。 */
function verifyTaskScope(scope: UserScope, taskId: string): void {
  const row = sqlite
    .prepare("SELECT task_id, user_id, project_id, instance_id FROM automation_tasks WHERE task_id=?")
    .get(taskId) as { task_id: string; user_id: string; project_id: string; instance_id: string } | undefined;
  if (!row) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `automation task ${taskId} not found`);
  assertRowScope(row, scope);
}

function verifyAgentScope(scope: UserScope, agentId: string): void {
  const row = sqlite
    .prepare("SELECT agent_id, user_id, project_id, instance_id FROM agent_space_agents WHERE agent_id=?")
    .get(agentId) as { agent_id: string; user_id: string; project_id: string; instance_id: string } | undefined;
  if (!row) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `agent ${agentId} not found`);
  assertRowScope(row, scope);
}

/**
 * 引用对象校验：所有 version_policy 均验证（验收 R1：latest 不得跳过）。
 * skill/method 校验对象存在 + 同 scope；pinned 时再校验版本归属/状态。
 * agent_state 在 W1 没有注册面——fail-closed，不接受占位。
 */
function verifyDependencyRef(scope: UserScope, kind: DependencyKind, refId: string, pinnedVersionId?: string): void {
  if (kind === "agent_state") {
    throw new AgentSpaceError("AGENT_SPACE_UNSUPPORTED", "agent_state dependencies are not registered until W5; fail-closed");
  }
  if (kind === "method") {
    const method = sqlite
      .prepare("SELECT method_id, user_id, project_id, instance_id FROM agent_space_methods WHERE method_id=?")
      .get(refId) as { method_id: string; user_id: string; project_id: string; instance_id: string } | undefined;
    if (!method) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `method ${refId} not found`);
    assertRowScope(method, scope);
    if (pinnedVersionId) assertPinnedMethodVersion(scope, refId, pinnedVersionId);
    return;
  }
  if (kind === "skill") {
    const skill = sqlite
      .prepare("SELECT skill_id, domain, user_id, project_id, instance_id FROM agent_space_skills WHERE skill_id=?")
      .get(refId) as { skill_id: string; domain: string; user_id: string | null; project_id: string | null; instance_id: string | null } | undefined;
    if (!skill) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `skill ${refId} not found`);
    if (skill.domain === "user") assertRowScope(skill, scope);
    if (pinnedVersionId) assertPinnedSkillVersion(scope, refId, pinnedVersionId);
    return;
  }
  // asset_input / asset_output：资产必须存在且同 scope；pinned 时版本归属一致。
  const asset = sqlite
    .prepare("SELECT asset_id, user_id, project_id, instance_id FROM user_assets WHERE asset_id=?")
    .get(refId) as { asset_id: string; user_id: string; project_id: string; instance_id: string } | undefined;
  if (!asset) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `user asset ${refId} not found`);
  assertRowScope(asset, scope);
  if (pinnedVersionId) {
    const version = sqlite
      .prepare("SELECT asset_id, user_id, project_id, instance_id FROM user_asset_versions WHERE version_id=?")
      .get(pinnedVersionId) as { asset_id: string; user_id: string; project_id: string; instance_id: string } | undefined;
    if (!version) throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `pinned asset version ${pinnedVersionId} not found`);
    if (version.asset_id !== refId) throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", "pinned asset version does not belong to asset");
    assertRowScope(version, scope);
  }
}

function assertPinnedMethodVersion(scope: UserScope, methodId: string, pinnedVersionId: string): void {
  // 与 resolveMethodVersion 同一运行可用性口径（含约束/归属/状态），避免双路径漂移。
  resolveMethodVersion(scope, methodId, pinnedVersionId);
}

function assertPinnedSkillVersion(scope: UserScope, skillId: string, pinnedVersionId: string): void {
  const row = sqlite
    .prepare("SELECT skill_id, status, domain, user_id, project_id, instance_id FROM agent_space_skill_versions WHERE version_id=?")
    .get(pinnedVersionId) as
    | { skill_id: string; status: string; domain: string; user_id: string | null; project_id: string | null; instance_id: string | null }
    | undefined;
  if (!row) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `skill version ${pinnedVersionId} not found`);
  if (row.skill_id !== skillId) throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", "pinned skill version mismatch");
  if (row.domain === "user") assertRowScope(row, scope);
  if (row.status !== "approved" && row.status !== "superseded") {
    throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `pinned skill version is ${row.status}`);
  }
}

export function upsertTaskDependency(input: UpsertDependencyInput): DependencyRow {
  assertScopeValid(input.scope);
  if (!VALID_KINDS.includes(input.kind)) {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `kind ${input.kind}`);
  }
  verifyTaskScope(input.scope, input.taskId);
  if (input.agentId) verifyAgentScope(input.scope, input.agentId);
  if (input.versionPolicy === "pinned" && !input.pinnedVersionId) {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", "pinned policy requires pinnedVersionId");
  }
  verifyDependencyRef(input.scope, input.kind, input.refId, input.pinnedVersionId);

  const existing = sqlite
    .prepare("SELECT * FROM agent_space_task_dependencies WHERE task_id=? AND kind=? AND ref_id=?")
    .get(input.taskId, input.kind, input.refId) as DependencyRow | undefined;
  if (existing) {
    // 验收 R1：唯一键冲突更新前必须核对已有行 scope，跨域改写拒绝。
    assertRowScope(existing, input.scope);
  }

  const now = nowIso();
  const tx = sqlite.transaction(() => {
    const dependencyId = newId("tdep");
    sqlite
      .prepare(
        `INSERT INTO agent_space_task_dependencies (
           dependency_id, task_id, user_id, project_id, instance_id, agent_id,
           kind, ref_id, version_policy, pinned_version_id, metadata_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id, kind, ref_id) DO UPDATE SET
           agent_id=excluded.agent_id, version_policy=excluded.version_policy,
           pinned_version_id=excluded.pinned_version_id, metadata_json=excluded.metadata_json,
           updated_at=excluded.updated_at`,
      )
      .run(dependencyId, input.taskId, input.scope.userId, input.scope.projectId, input.scope.instanceId,
           input.agentId ?? null, input.kind, input.refId, input.versionPolicy, input.pinnedVersionId ?? null,
           input.metadata ? JSON.stringify(input.metadata) : null, now, now);
    recordAgentSpaceAudit({
      scope: input.scope,
      actor: input.actor,
      action: "task.dependency.upserted",
      objectType: "agent_space_task_dependency",
      objectId: `${input.taskId}:${input.kind}:${input.refId}`,
      toStatus: input.versionPolicy,
      detail: { taskId: input.taskId, kind: input.kind, refId: input.refId, pinnedVersionId: input.pinnedVersionId ?? null },
    });
    return sqlite
      .prepare("SELECT * FROM agent_space_task_dependencies WHERE task_id=? AND kind=? AND ref_id=?")
      .get(input.taskId, input.kind, input.refId) as DependencyRow;
  });
  return tx();
}

export function listTaskDependencies(scope: UserScope, taskId: string): DependencyRow[] {
  assertScopeValid(scope);
  return sqlite
    .prepare(
      `SELECT * FROM agent_space_task_dependencies
       WHERE task_id=? AND user_id=? AND project_id=? AND instance_id=? ORDER BY kind, ref_id`,
    )
    .all(taskId, scope.userId, scope.projectId, scope.instanceId) as DependencyRow[];
}

// ---------- W5：运行结果分层记录（执行/产物/投递/阅读） ----------

export type RunOutcomeKind =
  | "execution_succeeded"
  | "execution_failed"
  | "artifact_claimed"
  | "delivery_succeeded"
  | "delivery_failed"
  | "user_read_claimed";

const RUN_OUTCOME_KINDS: readonly RunOutcomeKind[] = [
  "execution_succeeded", "execution_failed", "artifact_claimed",
  "delivery_succeeded", "delivery_failed", "user_read_claimed",
];

/**
 * 返工 R3/R3-2：outcome 是分层**事实**记录，来源必须与本次 runId 有因果：
 * - execution_*：来源=run 真实终态——succeeded 要求 run.status='succeeded'，
 *   failed 要求 'failed'；running/pending/相反终态拒绝；
 * - artifact_claimed：当前 schema 没有可核对的 run↔产物关系（asset 绑定
 *   停在 revision 层），因此只能以显式非事实名记录声称（assetId/versionId
 *   仍须真实且同 scope）；可信产物关系表落地后才能升级 artifact_generated；
 * - delivery_*：detail.pushJobId 必须是同 scope 真实 push_jobs 行，
 *   status 匹配（sent / dead|expired）**且 origin_run_id === 本次 runId**——
 *   别的 run 的投递不可记到本 run；
 * - user_read：无受信阅读事件源，只能以 user_read_claimed 记录。
 * 审计 detail 保留验证来源（runStatus、pushJobId+originRunId、assetId）。
 */

export interface RunOutcomeRecord {
  outcomeId: string;
  runId: string;
  kind: RunOutcomeKind;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

function fetchRunRow(scope: UserScope, runId: string): { user_id: string; project_id: string; instance_id: string; status: string; task_id: string } {
  const row = sqlite
    .prepare("SELECT user_id, project_id, instance_id, status, task_id FROM automation_task_runs WHERE run_id=?")
    .get(runId) as { user_id: string; project_id: string; instance_id: string; status: string; task_id: string } | undefined;
  if (!row) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `automation run ${runId}`);
  assertRowScope(row, scope);
  return row;
}

function verifyRunScope(scope: UserScope, runId: string): void {
  fetchRunRow(scope, runId);
}

/**
 * 运行结果分层记录（W5）：执行成功、产物生成、投递成功/失败、用户阅读
 * 分别落条，append-only、带审计；幂等键（可选）同键同内容回放返回既有条，
 * 异内容冲突。run 必须真实存在且同 scope。
 */
export function recordRunOutcome(input: {
  scope: UserScope;
  runId: string;
  kind: RunOutcomeKind;
  detail?: Record<string, unknown>;
  idempotencyKey?: string;
  actor: string;
}): RunOutcomeRecord {
  assertScopeValid(input.scope);
  if (!RUN_OUTCOME_KINDS.includes(input.kind)) {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `unknown run outcome kind ${input.kind}`);
  }
  const kindName = input.kind as string;
  if (kindName === "user_read" || kindName === "artifact_generated") {
    throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${kindName} has no trusted fact source; record ${kindName === "user_read" ? "user_read_claimed" : "artifact_claimed"} instead`);
  }
  const runRow = fetchRunRow(input.scope, input.runId);
  verifyOutcomeFactSource(input.scope, input.runId, input.kind, input.detail, runRow.status);
  const detailJson = input.detail ? JSON.stringify(input.detail) : null;
  if (input.idempotencyKey) {
    const existing = sqlite
      .prepare(
        `SELECT outcome_id, run_id, kind, detail_json, created_at FROM agent_space_run_outcomes
         WHERE user_id=? AND project_id=? AND instance_id=? AND idempotency_key=?`,
      )
      .get(input.scope.userId, input.scope.projectId, input.scope.instanceId, input.idempotencyKey) as
      | { outcome_id: string; run_id: string; kind: string; detail_json: string | null; created_at: string }
      | undefined;
    if (existing) {
      if (existing.run_id !== input.runId || existing.kind !== input.kind || (existing.detail_json ?? null) !== detailJson) {
        throw new AgentSpaceError(
          "AGENT_SPACE_IDEMPOTENCY_CONFLICT",
          `run outcome idempotency key ${input.idempotencyKey} replay with different content`,
        );
      }
      return { outcomeId: existing.outcome_id, runId: existing.run_id, kind: existing.kind as RunOutcomeKind, detail: existing.detail_json ? JSON.parse(existing.detail_json) : null, createdAt: existing.created_at };
    }
  }
  const outcomeId = newId("rout");
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `INSERT INTO agent_space_run_outcomes (
           outcome_id, run_id, user_id, project_id, instance_id, kind, detail_json, idempotency_key, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(outcomeId, input.runId, input.scope.userId, input.scope.projectId, input.scope.instanceId,
           input.kind, detailJson, input.idempotencyKey ?? null, nowIso());
    recordAgentSpaceAudit({
      scope: input.scope,
      actor: input.actor,
      action: "run.outcome_recorded",
      objectType: "agent_space_run_outcome",
      objectId: outcomeId,
      toStatus: input.kind,
      detail: {
        runId: input.runId,
        kind: input.kind,
        verifiedRunStatus: runRow.status,
        ...(typeof input.detail?.pushJobId === "string" ? { pushJobId: input.detail.pushJobId } : {}),
        ...(typeof input.detail?.assetId === "string" ? { assetId: input.detail.assetId } : {}),
      },
    });
  });
  tx();
  return { outcomeId, runId: input.runId, kind: input.kind, detail: input.detail ?? null, createdAt: nowIso() };
}

function verifyOutcomeFactSource(scope: UserScope, runId: string, kind: RunOutcomeKind, detail: Record<string, unknown> | undefined, runStatus: string): void {
  if (kind === "execution_succeeded" || kind === "execution_failed") {
    // R3-2：执行事实从 run 真实终态严格匹配；running/相反终态拒绝。
    const required = kind === "execution_succeeded" ? "succeeded" : "failed";
    if (runStatus !== required) {
      throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `${kind} requires the run terminal status '${required}' (got '${runStatus}')`);
    }
    return;
  }
  if (kind === "artifact_claimed") {
    const assetId = typeof detail?.assetId === "string" ? detail.assetId : "";
    if (!assetId) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", "artifact_generated requires detail.assetId referencing a real asset");
    const asset = sqlite
      .prepare("SELECT user_id, project_id, instance_id FROM user_assets WHERE asset_id=?")
      .get(assetId) as { user_id: string; project_id: string; instance_id: string } | undefined;
    if (!asset) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `user asset ${assetId} (artifact fact source)`);
    assertRowScope(asset, scope);
    if (typeof detail?.versionId === "string") {
      const version = sqlite
        .prepare("SELECT asset_id FROM user_asset_versions WHERE version_id=?")
        .get(detail.versionId) as { asset_id: string } | undefined;
      if (!version || version.asset_id !== assetId) {
        throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", "artifact versionId does not belong to the referenced asset");
      }
    }
    return;
  }
  if (kind === "delivery_succeeded" || kind === "delivery_failed") {
    // R3-2：投递事实必须属于**本次 run**——origin_run_id 严格匹配。
    const pushJobId = typeof detail?.pushJobId === "string" ? detail.pushJobId : "";
    if (!pushJobId) throw new AgentSpaceError("AGENT_SPACE_ARGUMENT_INVALID", `${kind} requires detail.pushJobId referencing a real push job`);
    const job = sqlite
      .prepare("SELECT user_id, project_id, instance_id, status, origin_run_id FROM push_jobs WHERE id=?")
      .get(pushJobId) as { user_id: string; project_id: string; instance_id: string; status: string; origin_run_id: string | null } | undefined;
    if (!job) throw new AgentSpaceError("AGENT_SPACE_NOT_FOUND", `push job ${pushJobId} (delivery fact source)`);
    assertRowScope(job, scope);
    if (job.origin_run_id !== runId) {
      throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `${kind} requires the push job to belong to run ${runId} (origin_run_id=${job.origin_run_id ?? "null"})`);
    }
    if (kind === "delivery_succeeded" && job.status !== "sent") {
      throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `delivery_succeeded requires the push job to be sent (got ${job.status})`);
    }
    if (kind === "delivery_failed" && job.status !== "dead" && job.status !== "expired") {
      throw new AgentSpaceError("AGENT_SPACE_VERSION_INVALID", `delivery_failed requires the push job to be dead/expired (got ${job.status})`);
    }
  }
}

/** 运行结果时间线（按发生顺序）。 */
export function listRunOutcomes(scope: UserScope, runId: string): RunOutcomeRecord[] {
  assertScopeValid(scope);
  verifyRunScope(scope, runId);
  return (
    sqlite
      .prepare(
        `SELECT outcome_id, run_id, kind, detail_json, created_at FROM agent_space_run_outcomes
         WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=? ORDER BY rowid`,
      )
      .all(runId, scope.userId, scope.projectId, scope.instanceId) as Array<{
      outcome_id: string; run_id: string; kind: string; detail_json: string | null; created_at: string;
    }>
  ).map((r) => ({
    outcomeId: r.outcome_id, runId: r.run_id, kind: r.kind as RunOutcomeKind,
    detail: r.detail_json ? JSON.parse(r.detail_json) : null, createdAt: r.created_at,
  }));
}
