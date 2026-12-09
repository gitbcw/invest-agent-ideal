import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Must be set before any module that loads data-backend is imported.
process.env.WORKSPACE_BACKEND = "mastra";

test("applying the low-disturbance preset creates typed tasks and compat preferences", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-mastra-preset-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.MASTRA_PROJECTS_ROOT = path.join(tempRoot, "projects");

  try {
    const { initDb, sqlite } = await import("../src/db/index.js");
    const { applyPreset, getPreset } = await import("../src/services/presets.js");
    const { nextAutomationRunAt } = await import("../src/services/automation-tasks.js");
    const { MastraUserPreferenceStore } = await import("../src/services/user-preferences.js");

    initDb();
    const scope = { userId: "preset-user", projectId: "invest-agent", instanceId: "invest-agent-preset-user" };

    const result = await applyPreset(scope, "low-disturbance-review");
    assert.equal(result.presetId, "low-disturbance-review");
    assert.equal(result.created.length, 4);
    assert.deepEqual(result.skipped, []);

    // Four typed tasks exist; review tasks activate (P2 executor live) while
    // market-watch stays paused until its executor lands (P3).
    const rows = sqlite.prepare("SELECT task_id AS taskId, task_type AS taskType, status FROM automation_tasks WHERE user_id=? ORDER BY task_id").all(scope.userId) as Array<{ taskId: string; taskType: string; status: string }>;
    assert.equal(rows.length, 4);
    const byType = new Map(rows.map((row) => [row.taskType, row.status]));
    assert.equal(byType.get("scheduled-daily-review"), "active");
    assert.equal(byType.get("scheduled-weekly-review"), "active");
    assert.equal(byType.get("scheduled-monthly-review"), "active");
    assert.equal(byType.get("scheduled-market-watch"), "active");
    assert.deepEqual(rows.map((row) => row.taskType).sort(), ["scheduled-daily-review", "scheduled-market-watch", "scheduled-monthly-review", "scheduled-weekly-review"]);

    const revisions = sqlite.prepare("SELECT schedule_json AS scheduleJson FROM automation_task_revisions WHERE task_id LIKE 'preset_%'").all() as Array<{ scheduleJson: string }>;
    const monthlySchedule = revisions.map((row) => JSON.parse(row.scheduleJson)).find((schedule) => schedule.frequency === "monthly");
    assert.equal(monthlySchedule?.monthlyDay, 1);
    const marketWatchSchedule = JSON.parse((sqlite.prepare("SELECT schedule_json AS s FROM automation_task_revisions r JOIN automation_tasks t ON t.task_id=r.task_id WHERE t.task_type='scheduled-market-watch'").get() as { s: string }).s);
    assert.deepEqual(marketWatchSchedule.windows, ["09:55", "11:20", "14:30"]);

    // Review briefs are pushed on publish; market-watch pushes conditionally.
    const deliveries = sqlite.prepare("SELECT t.task_type AS taskType, r.delivery_json AS deliveryJson FROM automation_task_revisions r JOIN automation_tasks t ON t.task_id=r.task_id WHERE r.task_id LIKE 'preset_%'").all() as Array<{ taskType: string; deliveryJson: string }>;
    const deliveryByType = new Map(deliveries.map((row) => [row.taskType, JSON.parse(row.deliveryJson)]));
    assert.deepEqual(deliveryByType.get("scheduled-daily-review"), { mode: "wechat_summary", validityMinutes: 780 });
    assert.deepEqual(deliveryByType.get("scheduled-weekly-review"), { mode: "wechat_summary", validityMinutes: 2880 });
    assert.deepEqual(deliveryByType.get("scheduled-monthly-review"), { mode: "wechat_summary", validityMinutes: 4320 });
    assert.deepEqual(deliveryByType.get("scheduled-market-watch"), { mode: "wechat_on_condition", conditionVersion: 1 });

    // Re-applying skips existing tasks and does not duplicate.
    const second = await applyPreset(scope, "low-disturbance-review");
    assert.deepEqual(second.created, []);
    assert.equal(second.skipped.length, 4);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM automation_tasks WHERE user_id=?").get(scope.userId) as { c: number }).c, 4);

    // P4b: applyPreset no longer mirrors scheduling into runtime
    // preferences — tasks are the only schedule source.
    const store = new MastraUserPreferenceStore(scope.userId, scope.instanceId, scope.projectId);
    const schedules = await store.readSchedules() as Record<string, unknown>;
    assert.equal(schedules.daily_review, undefined);
    assert.equal(schedules.market_watch, undefined);

    // Schedule math: monthly lands on monthlyDay; windows expand trigger times.
    const monthlyNext = nextAutomationRunAt({ frequency: "monthly", time: "09:00", timezone: "Asia/Shanghai", monthlyDay: 1 }, new Date("2026-08-14T00:00:00Z"));
    assert.equal(new Date(monthlyNext).toISOString().slice(0, 10), "2026-09-01");
    const windowsNext = nextAutomationRunAt({ frequency: "trading_days", time: "14:30", timezone: "Asia/Shanghai", windows: ["09:55", "11:20", "14:30"] }, new Date("2026-08-13T01:00:00Z"));
    const windowsNextDate = new Date(windowsNext);
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(windowsNextDate);
    assert.equal(parts, "09:55");

    // Unknown preset fails closed.
    assert.throws(() => getPreset("no-such-preset"), /PRESET_UNKNOWN/);

    // Preset task ids carry the scope: a second user applying the same preset
    // does not collide with the first user's tasks.
    const suffix = `${process.pid}-${Date.now()}`;
    const scopeB = { userId: `preset-user-b-${suffix}`, projectId: "invest-agent", instanceId: `invest-agent-preset-b-${suffix}` };
    const appliedB = await applyPreset(scopeB, "low-disturbance-review");
    assert.equal(appliedB.created.length, 4, "second scope creates all four tasks");
    assert.deepEqual(appliedB.skipped, []);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM automation_tasks WHERE user_id=?").get(scopeB.userId) as { c: number }).c, 4);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS c FROM automation_tasks WHERE user_id=?").get(scope.userId) as { c: number }).c, 4);

    // A task already occupying the preset id under another scope is skipped
    // as a conflict instead of failing the whole wizard.
    const scopeC = { userId: `preset-user-c-${suffix}`, projectId: "invest-agent", instanceId: `invest-agent-preset-c-${suffix}` };
    const occupant = { userId: `preset-occupant-${suffix}`, projectId: "invest-agent", instanceId: `invest-agent-occupant-${suffix}` };
    const { createAutomationTask } = await import("../src/services/automation-tasks.js");
    await createAutomationTask({
      ...occupant,
      taskId: `preset_${scopeC.userId}_low-disturbance-review_scheduled-weekly-review`,
      name: "占用预置任务 ID",
      taskType: "scheduled-weekly-review",
      schedule: { frequency: "daily", time: "09:00", timezone: "Asia/Shanghai" },
      instruction: "occupant",
      output: { mode: "none" },
    });
    const appliedC = await applyPreset(scopeC, "low-disturbance-review");
    assert.equal(appliedC.created.length, 3);
    assert.deepEqual(appliedC.skipped, [{ taskType: "scheduled-weekly-review", reason: "task_id_conflict" }]);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
