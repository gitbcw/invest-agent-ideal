import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.INVEST_AGENT_OFFLINE_MODE = "true";
const apiToken = `wizard-token-${process.pid}-${Date.now()}`;
process.env.INVEST_AGENT_API_TOKEN = apiToken;

type TaskRow = { task_type: string; status: string; schedule_json: string };

test("onboarding wizard completion applies notify choices and times to the default tasks", async () => {
  const { createServer } = await import("../src/server.js");
  const { sqlite } = await import("../src/db/index.js");
  const app = await createServer();
  const suffix = `${process.pid}-${Date.now()}`;
  const headers = { authorization: `Bearer ${apiToken}` };
  const tasksOf = (userId: string) => Object.fromEntries(
    (sqlite.prepare(`
      SELECT t.task_type, t.status, r.schedule_json FROM automation_tasks t
      JOIN automation_task_revisions r ON r.revision_id = t.current_revision_id
      WHERE t.user_id = ?
    `).all(userId) as TaskRow[]).map((row) => [row.task_type, { status: row.status, schedule: JSON.parse(row.schedule_json) as Record<string, unknown> }]),
  );
  const complete = (payload: Record<string, unknown>) => app.inject({
    method: "POST",
    url: "/api/onboarding/wizard/complete",
    headers,
    payload: { style: "skip", ...payload },
  });

  try {
    // 未传 notify：默认任务原样创建为 active。
    const plainUser = `wizard-plain-${suffix}`;
    const plain = await complete({ userId: plainUser });
    assert.equal(plain.statusCode, 200, plain.body);
    assert.equal(plain.json().appliedDefault, true);
    const plainTasks = tasksOf(plainUser);
    assert.equal(Object.keys(plainTasks).length, 4);
    assert.ok(Object.values(plainTasks).every((task) => task.status === "active"));

    // 勾选项按时间修订并保持 active，未勾选项停用，未提及项保持原样。
    const chosenUser = `wizard-chosen-${suffix}`;
    const chosen = await complete({
      userId: chosenUser,
      notify: {
        dailyReview: { enabled: true, time: "20:15" },
        marketWatch: { enabled: true, times: ["10:00"] },
        weeklyReview: { enabled: false },
      },
    });
    assert.equal(chosen.statusCode, 200, chosen.body);
    const chosenTasks = tasksOf(chosenUser);
    assert.deepEqual(
      {
        daily: [chosenTasks["scheduled-daily-review"].status, chosenTasks["scheduled-daily-review"].schedule.time],
        watch: [chosenTasks["scheduled-market-watch"].status, chosenTasks["scheduled-market-watch"].schedule.windows],
        weekly: chosenTasks["scheduled-weekly-review"].status,
        monthly: [chosenTasks["scheduled-monthly-review"].status, chosenTasks["scheduled-monthly-review"].schedule.time],
      },
      { daily: ["active", "20:15"], watch: ["active", ["10:00"]], weekly: "paused", monthly: ["active", "09:00"] },
    );

    // 非法时间不写入，任务保持 active 与原时间。
    const invalidUser = `wizard-invalid-${suffix}`;
    const invalid = await complete({ userId: invalidUser, notify: { dailyReview: { enabled: true, time: "25:99" } } });
    assert.equal(invalid.statusCode, 200, invalid.body);
    const invalidTasks = tasksOf(invalidUser);
    assert.equal(invalidTasks["scheduled-daily-review"].status, "active");
    assert.equal(invalidTasks["scheduled-daily-review"].schedule.time, "19:00");
  } finally {
    await app.close();
  }
});
