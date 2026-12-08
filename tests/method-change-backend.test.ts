import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sqlite } from "../src/db/index.js";
import { methodChangeBackend as backend } from "../src/lib/method-change-backend.js";

const RUN = `${process.pid}-${Date.now()}`;
const USER_ID = `test-method-change-user-${RUN}`;
const INSTANCE_ID = `test-instance-${RUN}`;
const PROJECT_ID = "invest-agent";

function seedProposedAged(daysAgo: number, proposedChange: string): void {
  const now = new Date();
  const created = new Date(now.getTime() - daysAgo * 24 * 3600 * 1000).toISOString();
  const candidateId = `candidate-${RUN}-${proposedChange.replace(/\W+/g, "-")}-${created}`;
  sqlite.prepare(`
    INSERT INTO mastra_review_memory_records (
      record_id, user_id, project_id, instance_id, record_type, business_key, payload_json,
      source_path, source_checksum, migration_batch_id, created_at
    ) VALUES (?, ?, ?, ?, 'method_change_service_migration', ?, ?, 'service-owned://method-changes', ?, 'service-owned', ?)
  `).run(
    `method-change-${candidateId}`,
    USER_ID,
    PROJECT_ID,
    INSTANCE_ID,
    `service:${candidateId}:${created}`,
    JSON.stringify({
      candidate_id: candidateId,
      user_id: USER_ID,
      instance_id: INSTANCE_ID,
      source_type: "review",
      proposed_change: proposedChange,
      reason: "test fixture",
      affected_resource: "methodology_profile",
      status: "proposed",
      created_at: created,
      updated_at: created,
    }),
    `service:${created}`,
    created,
  );
}

function clearFixtures(): void {
  sqlite.prepare("DELETE FROM mastra_review_memory_records WHERE user_id = ?").run(USER_ID);
}

describe("method-change-backend maxAgeDays filter", { concurrency: false }, () => {
  beforeEach(() => clearFixtures());
  afterEach(() => clearFixtures());

  it("默认不传 maxAgeDays:返回全部 proposed 候选(不论多老)", async () => {
    seedProposedAged(0.1, "fresh candidate");
    seedProposedAged(30, "stale candidate");
    const list = await backend.list(USER_ID, INSTANCE_ID, { status: "proposed" });
    assert.equal(list.length, 2, "无 maxAgeDays 时应返回全部 2 条");
  });

  it("maxAgeDays=7:仅返回 7 天内的 proposed 候选,过滤掉更老的", async () => {
    seedProposedAged(1, "fresh 1d");
    seedProposedAged(6, "fresh 6d");
    seedProposedAged(8, "stale 8d");
    seedProposedAged(30, "stale 30d");
    const list = await backend.list(USER_ID, INSTANCE_ID, { status: "proposed", maxAgeDays: 7 });
    assert.equal(list.length, 2, "maxAgeDays=7 应过滤掉 8d 和 30d");
    const changes = list.map((r) => r.proposedChange).sort();
    assert.deepEqual(changes, ["fresh 1d", "fresh 6d"]);
  });

  it("maxAgeDays 边界:恰好 7 天前后于毫秒抖动不可靠,改测 7 天 + 1 小时这种明显超窗口的", async () => {
    seedProposedAged(7, "boundary 7d (毫秒抖动内可能被返回)");
    seedProposedAged(7.05, "just over 7d");
    const list = await backend.list(USER_ID, INSTANCE_ID, { status: "proposed", maxAgeDays: 7 });
    // 7.05 天前的应被过滤,7 天边界附近可能 0 或 1,关键是更老的肯定被过滤
    assert.ok(list.length <= 1, `最多 1 条(7d 边界可能漏),实际 ${list.length}`);
    assert.ok(!list.some((r) => r.proposedChange === "just over 7d"), "7.05 天前的应被过滤");
  });

  it("maxAgeDays=0 或负数:等价于不过滤", async () => {
    seedProposedAged(60, "very old");
    const list = await backend.list(USER_ID, INSTANCE_ID, { status: "proposed", maxAgeDays: 0 });
    assert.equal(list.length, 1, "maxAgeDays=0 等价于无过滤");
  });

  it("候选按 updated_at 倒序,且不串到其他实例范围", async () => {
    seedProposedAged(2, "older");
    seedProposedAged(1, "newer");
    const list = await backend.list(USER_ID, INSTANCE_ID, { status: "proposed" });
    assert.deepEqual(list.map((r) => r.proposedChange), ["newer", "older"]);
    assert.equal((await backend.list(USER_ID, `${INSTANCE_ID}-other`, { status: "proposed" })).length, 0);
  });
});
