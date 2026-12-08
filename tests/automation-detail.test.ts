import assert from "node:assert/strict";
import test from "node:test";

import { sqlite } from "../src/db/index.js";
import { getAutomationTaskDetail } from "../src/services/automation-detail.js";

/**
 * 任务详情读模型的「最近结果」：产物必须来自服务层提交的事实（run 的
 * output_asset_id、artifact_claimed 结果记录），投递来自 push_jobs。
 */

// 测试库跨次运行保留，标识符必须每次唯一。
const runTag = `${process.pid}_${Date.now()}`;
const id = (name: string) => `${name}_${runTag}`;
const scope = { userId: id("automation-detail-user"), projectId: "invest-agent", instanceId: id("invest-agent-detail") };
const now = "2026-12-08T08:00:00.000Z";

function insertAsset(assetId: string, name: string, owner = scope) {
  sqlite.prepare(
    `INSERT INTO user_assets (asset_id, user_id, project_id, instance_id, name, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
  ).run(assetId, owner.userId, owner.projectId, owner.instanceId, name, now, now);
}

function insertRun(runId: string, taskId: string, revisionId: string, outputAssetId: string | null, createdAt: string) {
  sqlite.prepare(
    `INSERT INTO automation_task_runs (
       run_id, task_id, revision_id, user_id, project_id, instance_id, origin, idempotency_key,
       status, claimed_at, finished_at, output_asset_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, 'succeeded', ?, ?, ?, ?, ?)`,
  ).run(runId, taskId, revisionId, scope.userId, scope.projectId, scope.instanceId, `detail-${runId}`, createdAt, createdAt, outputAssetId, createdAt, createdAt);
}

function insertOutcome(runId: string, outcomeId: string, kind: string, detail: Record<string, unknown>) {
  sqlite.prepare(
    `INSERT INTO agent_space_run_outcomes (
       outcome_id, run_id, user_id, project_id, instance_id, kind, detail_json, idempotency_key, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(outcomeId, runId, scope.userId, scope.projectId, scope.instanceId, kind, JSON.stringify(detail), `detail-${outcomeId}`, now);
}

test("task detail lists the artifacts each run actually produced", () => {
  const taskId = id("task-detail-artifacts");
  const revisionId = id("rev-detail-artifacts");
  sqlite.prepare(
    `INSERT INTO automation_tasks (task_id, user_id, project_id, instance_id, task_type, status, current_revision_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'scheduled-automation', 'active', ?, ?, ?)`,
  ).run(taskId, scope.userId, scope.projectId, scope.instanceId, revisionId, now, now);
  sqlite.prepare(
    `INSERT INTO automation_task_revisions (revision_id, task_id, user_id, project_id, instance_id, revision, name, schedule_json, created_at)
     VALUES (?, ?, ?, ?, ?, 1, '产物详情任务', '{"frequency":"daily"}', ?)`,
  ).run(revisionId, taskId, scope.userId, scope.projectId, scope.instanceId, now);

  insertAsset(id("asset_ledger"), "行业复盘台账.xlsx");
  insertAsset(id("asset_report"), "周度复盘报告.md");
  insertAsset(id("asset_foreign"), "别人的文件.xlsx", { ...scope, userId: id("automation-detail-other") });

  // 最新的一次：写了工作簿，并有一条引用其他资产的产物记录（与工作簿重复的引用只列一次）。
  insertRun(id("run_newest"), taskId, revisionId, id("asset_ledger"), "2026-12-08T08:00:00.000Z");
  insertOutcome(id("run_newest"), id("rout_newest_claimed"), "artifact_claimed", { assetId: id("asset_ledger") });
  insertOutcome(id("run_newest"), id("rout_newest_exec"), "execution_succeeded", { source: "finishAutomationTaskRun" });
  // 较早的一次：只通过产物记录引用了报告，run 本身没有 output_asset_id。
  insertRun(id("run_middle"), taskId, revisionId, null, "2026-12-07T08:00:00.000Z");
  insertOutcome(id("run_middle"), id("rout_middle_claimed"), "artifact_claimed", { assetId: id("asset_report") });
  // 更早的一次：产物记录引用的是别的用户/实例的资产，不可见。
  insertRun(id("run_foreign"), taskId, revisionId, null, "2026-12-06T08:00:00.000Z");
  insertOutcome(id("run_foreign"), id("rout_foreign_claimed"), "artifact_claimed", { assetId: id("asset_foreign") });
  // 最早的一次：失败且无产物。
  insertRun(id("run_oldest"), taskId, revisionId, null, "2026-12-05T08:00:00.000Z");
  sqlite.prepare(
    `UPDATE automation_task_runs SET status='failed', error_category='validation' WHERE run_id=?`,
  ).run(id("run_oldest"));

  const detail = getAutomationTaskDetail(scope, taskId);
  assert.ok(detail);
  assert.equal(detail.goal.frequency, "daily");
  assert.deepEqual(
    detail.recentRuns.map((run) => [run.runId, run.status, run.artifacts]),
    [
      [id("run_newest"), "succeeded", ["行业复盘台账.xlsx"]],
      [id("run_middle"), "succeeded", ["周度复盘报告.md"]],
      [id("run_foreign"), "succeeded", []],
      [id("run_oldest"), "failed", []],
    ],
  );
});

test("task detail is scoped: another scope sees no such task, and recentRuns is capped", () => {
  assert.equal(getAutomationTaskDetail({ ...scope, userId: id("automation-detail-nobody") }, id("task-detail-artifacts")), null);
  assert.equal(getAutomationTaskDetail(scope, "task-detail-missing"), null);
  assert.equal(getAutomationTaskDetail(scope, id("task-detail-artifacts"), { recentRuns: 2 })?.recentRuns.length, 2);
});
