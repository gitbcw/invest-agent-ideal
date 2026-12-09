import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// 平台「推送运行」视图把定时任务运行、调度轨迹、推送任务合并成一次运行。
// 契约（docs/run-diagnostic-view-contract.md）：按运行 ID 显式关联优先，时间邻近只给
// 没有运行 ID 的旧行兜底，且不得顶掉显式关联。
const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-audit-push-runs-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "audit.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(root, ".sandbox-secret");
mkdirSync(process.env.WORKSPACE_ROOT, { recursive: true });

type PushRun = {
  id: unknown;
  traceLink: string;
  // 没有对应行时，这三个字段不存在（buildPushRun 原样透传）。
  task?: { id: string };
  trace?: { id: number; runId: string | null };
  push?: { id: string };
};

const INSTANCE_ID = "audit-push-runs-instance";
// 固定基准时间，避免用例依赖真实时钟。
const base = Date.parse("2026-12-01T08:00:00.000Z");
const at = (offsetMs: number) => new Date(base + offsetMs).toISOString();
const MINUTE = 60_000;

let closeDatabase: (() => void) | undefined;
after(() => {
  closeDatabase?.();
  rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  closeDatabase = () => sqlite.close();
  const { loadAuditTimeline } = await import("../src/routes/platform/audit.js");
  const insertTrace = sqlite.prepare(`
    INSERT INTO agent_traces (trace_id, user_id, project_id, instance_id, run_id, conversation_id, channel, user_text, mode, status, created_at)
    VALUES (?, ?, 'invest-agent', '${INSTANCE_ID}', ?, ?, 'scheduler', 'x', 'automation', 'success', ?)
  `);
  const insertTask = sqlite.prepare(`
    INSERT INTO scheduled_task_runs (task_key, task_type, user_id, project_id, instance_id, scheduled_for, status, claimed_at, finished_at, created_at, updated_at)
    VALUES (?, 'scheduled-market-watch', ?, 'invest-agent', '${INSTANCE_ID}', ?, 'success', ?, ?, ?, ?)
  `);
  const insertPush = sqlite.prepare(`
    INSERT INTO push_jobs (id, user_id, project_id, instance_id, channel, backend, source, status, origin_run_id, message, next_retry_at, created_at, updated_at)
    VALUES (?, ?, 'invest-agent', '${INSTANCE_ID}', 'qq-bot', 'mastra', 'scheduler', 'sent', ?, '推送内容', ?, ?, ?)
  `);
  const runsOf = async (userId: string) => {
    const timeline = await loadAuditTimeline({ scope: "push", userId });
    return timeline.items as PushRun[];
  };
  return { insertTrace, insertTask, insertPush, runsOf };
}

test("任务运行按运行 ID 关联轨迹，不被时间上更近的别的轨迹顶掉", async () => {
  const { insertTrace, insertTask, runsOf } = await setup();
  const userId = `audit-explicit-${process.pid}`;

  insertTask.run("atrun_explicit", userId, at(0), at(0), at(MINUTE), at(0), at(MINUTE));
  // 这条轨迹的运行 ID 与任务一致，但时间上相隔半小时，超出时间邻近的窗口。
  insertTrace.run("trace_own", userId, "atrun_explicit", `c-own-${process.pid}`, at(30 * MINUTE));
  // 这条轨迹与任务没有 ID 关系，只是时间上更近。
  insertTrace.run("trace_other", userId, "atrun_unrelated", `c-other-${process.pid}`, at(90_000));

  const runs = await runsOf(userId);
  assert.equal(runs.length, 2, "任务与它自己的轨迹合并成一次运行，无关的轨迹单独成行");
  const taskRun = runs.find((run) => run.task?.id === "atrun_explicit");
  assert.ok(taskRun, "应有一次运行带着这条任务");
  assert.equal(taskRun.traceLink, "run_id");
  assert.equal(taskRun.trace?.runId, "atrun_explicit");
  const other = runs.find((run) => run.trace?.runId === "atrun_unrelated");
  assert.ok(other);
  assert.equal(other.task, undefined);
});

test("带 origin_run_id 的推送归到它所属的轨迹上，即使相隔超过时间邻近的窗口", async () => {
  const { insertTrace, insertPush, runsOf } = await setup();
  const userId = `audit-origin-${process.pid}`;

  insertTrace.run("trace_origin", userId, "atrun_origin", `c-origin-${process.pid}`, at(0));
  insertPush.run("push_origin", userId, "atrun_origin", at(10 * MINUTE), at(10 * MINUTE), at(10 * MINUTE));

  const runs = await runsOf(userId);
  assert.equal(runs.length, 1, "推送与它所属的轨迹合并成一次运行");
  assert.equal(runs[0]?.trace?.runId, "atrun_origin");
  assert.equal(runs[0]?.push?.id, "push_origin");
});

test("轨迹的运行 ID 是空串时，仍按时间邻近找到推送", async () => {
  const { insertTrace, insertPush, runsOf } = await setup();
  const userId = `audit-empty-${process.pid}`;

  insertTrace.run("trace_empty", userId, "", `c-empty-${process.pid}`, at(0));
  insertPush.run("push_empty", userId, null, at(2_000), at(2_000), at(2_000));

  const runs = await runsOf(userId);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.trace?.runId, "");
  assert.equal(runs[0]?.push?.id, "push_empty");
});
