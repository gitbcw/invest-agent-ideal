import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** schedules / notification 偏好是宽泛的 Record<string, unknown>：按段取出并收窄，缺段即断言失败。 */
function sectionOf(container: unknown, key: string): Record<string, unknown> {
  assert.ok(isPlainObject(container), `expected an object holding the "${key}" section`);
  const section = container[key];
  assert.ok(isPlainObject(section), `expected the "${key}" preference section to be an object`);
  return section;
}

test("preferences.apply updates confirmed schedule and notification settings", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-preferences-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.RUNTIME_DATA_ROOT = path.join(tempRoot, "runtime");
  process.env.WORKSPACE_BACKEND = "workspace";
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  try {
    const { and, eq } = await import("drizzle-orm");
    const { db, initDb } = await import("../src/db/index.js");
    const { conversationMessages, conversationSessions, sandboxAuditLogs } = await import("../src/db/schema.js");
    const { MastraUserPreferenceStore } = await import("../src/services/user-preferences.js");
    const { callServiceTool } = await import("../src/mcp/service-tools-core.js");
    const { findArtifactsForTurn } = await import("../src/services/conversation-artifacts.js");
    const { markTurnStart, markTurnEnd } = await import("../src/services/conversation-turns.js");

    const userId = "preferences-apply-user";
    const instanceId = "preferences-apply-instance";
    const conversationId = "preferences-apply-conversation";
    const revision = "2026-08-01T11:00:00.000Z";
    const context = {
      userId,
      instanceId,
      projectId: "invest-agent",
      conversationId,
    };

    initDb();
    const store = new MastraUserPreferenceStore(userId, instanceId, "invest-agent");
    await store.writeSchedules({
      timezone: "Asia/Shanghai",
      daily_review: { default_time: "19:00", trading_days_only: true },
      market_watch: { default_windows: ["09:55", "11:20", "14:30"], only_push_on_exception: true },
      last_confirmed_at: revision,
    });
    await store.writeNotification({
      preference: { mode: "low_disturbance" },
      last_confirmed_at: revision,
    });
    await db.insert(conversationSessions).values({
      conversationId,
      userId,
      projectId: "invest-agent",
      instanceId,
      assistantId: instanceId,
      channel: "web",
      title: "Preferences apply contract",
      createdAt: revision,
      updatedAt: revision,
    });

    const payload = {
      expectedLastConfirmedAt: revision,
      reviewSchedule: { daily_review: { default_time: "20:00" } },
      marketWatchSchedule: { default_windows: ["10:00", "14:00"] },
      notificationPreference: { mode: "active_watch" },
    };
    const requested = await callServiceTool("confirmations.request", {
      operation: "preferences.apply",
      payload,
      summary: "请确认修改提醒设置",
    }, context) as { confirmationId: string; preview: { changedPaths: string[] } };
    assert.deepEqual(requested.preview.changedPaths.sort(), ["config/notification.yaml", "config/schedules.yaml"]);

    await db.insert(conversationMessages).values({
      messageId: "preferences-apply-confirmation-message",
      conversationId,
      userId,
      projectId: "invest-agent",
      instanceId,
      assistantId: instanceId,
      channel: "web",
      role: "user",
      content: "确认修改",
      createdAt: new Date(Date.now() + 2_000).toISOString(),
    });

    const turnId = "preferences-apply-turn";
    markTurnStart({ userId, instanceId, conversationId, turnId });
    let result: { ok: boolean; changedPaths: string[]; artifacts?: Array<{ relativePath: string }> };
    try {
      result = await callServiceTool("preferences.apply", {
        confirmedByUser: true,
        confirmationId: requested.confirmationId,
        ...payload,
      }, context) as typeof result;
    } finally {
      markTurnEnd({ userId, instanceId, conversationId, turnId });
    }
    assert.equal(result.ok, true);
    assert.deepEqual(result.changedPaths.sort(), ["config/notification.yaml", "config/schedules.yaml"]);
    assert.equal(sectionOf(await store.readSchedules(), "daily_review").default_time, "20:00");
    assert.deepEqual(sectionOf(await store.readSchedules(), "market_watch").default_windows, ["10:00", "14:00"]);
    assert.equal(sectionOf(await store.readNotification(), "preference").mode, "active_watch");
    assert.equal(sectionOf(await store.readSchedules(), "market_watch").push_mode, "scheduled_intraday_brief");
    // (E8) config file snapshot artifacts retired; projections are the record.
    assert.deepEqual(result.artifacts ?? [], []);

    const audits = await db.select().from(sandboxAuditLogs).where(and(
      eq(sandboxAuditLogs.userId, userId),
      eq(sandboxAuditLogs.operation, "preferences.apply"),
      eq(sandboxAuditLogs.status, "success"),
    ));
    assert.equal(audits.length, 1);
    const artifacts = findArtifactsForTurn({ userId, instanceId, conversationId, turnId });
    // (E8) config file snapshot artifacts retired; projections are the record.
    assert.equal(artifacts.length, 0);
    await assert.rejects(
      () => callServiceTool("preferences.apply", {
        confirmedByUser: true,
        confirmationId: requested.confirmationId,
        ...payload,
      }, context),
      /pending confirmation is unavailable/
    );

    const recoveryRevision = (await store.readSchedules())?.last_confirmed_at ?? null;
    const recoveryPayload = {
      expectedLastConfirmedAt: recoveryRevision,
      reviewSchedule: { daily_review: { default_time: "21:00" } },
    };
    const recoveryRequest = await callServiceTool("confirmations.request", {
      operation: "preferences.apply",
      payload: recoveryPayload,
    }, context) as { confirmationId: string };
    await db.insert(conversationMessages).values({
      messageId: "preferences-apply-recovery-confirmation-message",
      conversationId,
      userId,
      projectId: "invest-agent",
      instanceId,
      assistantId: instanceId,
      channel: "web",
      role: "user",
      content: "确认修改",
      createdAt: new Date(Date.now() + 3_000).toISOString(),
    });
    // (E8) The workspace change-log append and the "must publish workspace
    // file" artifact failure-injection scenarios retired with the rollback
    // backend: the mastra projection write + sandbox audit is the durable
    // record and config file snapshots are no longer user deliverables (G17).
    const recoveryResult = await callServiceTool("preferences.apply", {
      confirmedByUser: true,
      confirmationId: recoveryRequest.confirmationId,
      ...recoveryPayload,
    }, context) as { ok: boolean; changedPaths: string[] };
    assert.equal(recoveryResult.ok, true);
    assert.equal(sectionOf(await store.readSchedules(), "daily_review").default_time, "21:00");
    assert.deepEqual(recoveryResult.changedPaths, ["config/schedules.yaml"]);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("reviewSchedule report_format: 校验枚举、别名归一化并随 plan 持久化", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-report-format-"));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(tempRoot, "test.db");
  process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");
  process.env.RUNTIME_DATA_ROOT = path.join(tempRoot, "runtime");
  process.env.WORKSPACE_BACKEND = "workspace";
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(tempRoot, ".sandbox-secret");

  try {
    const { initDb } = await import("../src/db/index.js");
    const { MastraUserPreferenceStore, planUserPreferenceChange, resolveReviewReportFormat } = await import("../src/services/user-preferences.js");
    initDb();
    const store = new MastraUserPreferenceStore("report-format-user", "report-format-instance", "invest-agent");

    // 非法值在校验层拒绝
    await assert.rejects(
      () => planUserPreferenceChange(store, { reviewSchedule: { weekly_review: { report_format: "ppt" } } }),
      /report_format/,
    );

    // 中文别名归一化为标准枚举
    const plan = await planUserPreferenceChange(store, { reviewSchedule: { weekly_review: { report_format: "简短" } } });
    assert.equal(sectionOf(plan.schedules, "weekly_review").report_format, "brief");
    // 未指定的 monthly_review 不被写入口径（缺省即 html）
    assert.equal(sectionOf(plan.schedules, "monthly_review").report_format, undefined);
    assert.equal(resolveReviewReportFormat(plan.schedules, "monthly"), "html");

    // apply 持久化后回读一致
    await store.writeSchedules(plan.schedules);
    assert.equal(resolveReviewReportFormat(await store.readSchedules(), "weekly"), "brief");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("review report format falls back to html when the preference is unset, unreadable or the projection is corrupt", async () => {
  const { sqlite } = await import("../src/db/index.js");
  const { MastraUserPreferenceStore, readReviewReportFormat, resolveReviewReportFormat } = await import("../src/services/user-preferences.js");
  const suffix = `${process.pid}-${Date.now()}`;
  const userId = `report-format-corrupt-user-${suffix}`;
  const instanceId = `report-format-corrupt-instance-${suffix}`;
  sqlite.prepare(
    "INSERT INTO mastra_runtime_preferences (user_id,project_id,instance_id,preferences_json,source_checksums_json,source_revision,migration_batch_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(userId, "invest-agent", instanceId, "{not json", "{}", "r1", "test", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");

  // 先证明这份投影确实读不出来，再证明读偏好的入口把它兜成 html。
  await assert.rejects(() => new MastraUserPreferenceStore(userId, instanceId, "invest-agent").readSchedules(), /MASTRA_PROJECTION_INVALID/);
  assert.equal(await readReviewReportFormat(userId, instanceId, "weekly", "invest-agent"), "html");

  assert.equal(resolveReviewReportFormat(null, "weekly"), "html");
  assert.equal(resolveReviewReportFormat({}, "monthly"), "html");
  assert.equal(resolveReviewReportFormat({ weekly_review: {} }, "weekly"), "html");
  assert.equal(resolveReviewReportFormat({ weekly_review: { report_format: "ppt" } }, "weekly"), "html", "历史残留的非法值不抛错");
  assert.equal(resolveReviewReportFormat({ weekly_review: { report_format: "简短" } }, "weekly"), "brief");
});
