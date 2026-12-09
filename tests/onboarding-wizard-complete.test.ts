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
    const {
      "scheduled-daily-review": chosenDaily,
      "scheduled-market-watch": chosenWatch,
      "scheduled-weekly-review": chosenWeekly,
      "scheduled-monthly-review": chosenMonthly,
    } = chosenTasks;
    assert.ok(chosenDaily && chosenWatch && chosenWeekly && chosenMonthly, "the four default tasks exist");
    assert.deepEqual(
      {
        daily: [chosenDaily.status, chosenDaily.schedule.time],
        watch: [chosenWatch.status, chosenWatch.schedule.windows],
        weekly: chosenWeekly.status,
        monthly: [chosenMonthly.status, chosenMonthly.schedule.time],
      },
      { daily: ["active", "20:15"], watch: ["active", ["10:00"]], weekly: "paused", monthly: ["active", "09:00"] },
    );

    // 非法时间不写入，任务保持 active 与原时间。
    const invalidUser = `wizard-invalid-${suffix}`;
    const invalid = await complete({ userId: invalidUser, notify: { dailyReview: { enabled: true, time: "25:99" } } });
    assert.equal(invalid.statusCode, 200, invalid.body);
    const { "scheduled-daily-review": invalidDaily } = tasksOf(invalidUser);
    assert.ok(invalidDaily, "the daily review task exists with its untouched schedule");
    assert.equal(invalidDaily.status, "active");
    assert.equal(invalidDaily.schedule.time, "19:00");

    // 修订与激活之间若被并发改动版本，激活必须拒绝，而不是激活一个没人确认过的版本。
    // 两步之间没有 SQL，只能在 JS 层制造窗口：updateAutomationTask 收尾时「读任务行 → 读修订行」
    // 是它返回前的最后一组读取，在那次修订行读取之后改版本号，等价于它返回后被人改了版本。
    const raceUser = `wizard-race-${suffix}`;
    const rawPrepare = sqlite.prepare.bind(sqlite);
    const isTaskRead = (sql: string) => /FROM automation_tasks\s+WHERE task_id = \?/.test(sql);
    const isRevisionRead = (sql: string) => /FROM automation_task_revisions\s+WHERE (revision_id|task_id) = \?/.test(sql);
    let armed = false;
    let injected = false;
    let taskReadsAfterArm = 0;
    sqlite.prepare = ((sql: string) => {
      const statement = rawPrepare(sql);
      if (/SELECT schedule_json AS scheduleJson FROM automation_task_revisions/.test(sql)) {
        armed = true;
        return statement;
      }
      if (!armed || injected) return statement;
      if (isTaskRead(sql)) {
        const get = statement.get.bind(statement);
        statement.get = ((...args: unknown[]) => {
          taskReadsAfterArm += 1;
          return get(...args);
        }) as typeof statement.get;
      } else if (isRevisionRead(sql)) {
        const get = statement.get.bind(statement);
        statement.get = ((...args: unknown[]) => {
          const row = get(...args);
          // 第 1 组是修订前的校验读取，第 2 组是收尾读取。
          if (taskReadsAfterArm === 2) {
            injected = true;
            rawPrepare("UPDATE automation_tasks SET current_revision = current_revision + 1 WHERE user_id = ? AND task_type = 'scheduled-daily-review'").run(raceUser);
          }
          return row;
        }) as typeof statement.get;
      }
      return statement;
    }) as typeof sqlite.prepare;
    let raced;
    try {
      raced = await complete({ userId: raceUser, notify: { dailyReview: { enabled: true, time: "20:15" } } });
    } finally {
      sqlite.prepare = rawPrepare;
    }
    assert.equal(injected, true, "并发修订注入点未命中");
    assert.notEqual(raced.statusCode, 200, raced.body);
    assert.match(raced.body, /AUTOMATION_REVISION_CONFLICT/);
    const racedDaily = tasksOf(raceUser)["scheduled-daily-review"];
    assert.ok(racedDaily, "the refused activation must leave the task in place");
    assert.equal(racedDaily.status, "paused");
  } finally {
    await app.close();
  }
});
