import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { SandboxContext } from "../src/lib/sandbox-context.js";

const tempRoot = mkdtempSync(path.join(os.tmpdir(), "invest-agent-confirm-exec-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(tempRoot, "test.db");
process.env.WORKSPACE_ROOT = path.join(tempRoot, "workspaces");

after(() => rmSync(tempRoot, { recursive: true, force: true }));

type Guards = typeof import("../src/lib/sandbox-confirmation.js");
const target = { operation: "watchlist.add", resourceType: "watchlist", resourceId: "600519", requestBody: { code: "600519", name: "贵州茅台" } };
const alice = (tokenId: string): SandboxContext => ({
  userId: "exec-alice", projectId: "invest-agent", instanceId: "invest-agent-exec-alice", role: "user", channel: "dashboard", backend: "mastra",
  conversationId: "conv_exec_alice", permissions: [], tokenId,
});

/** 建表（可重复调用），并给出查草案状态、把草案改成过期的小工具。 */
async function setup() {
  const { initDb, sqlite } = await import("../src/db/index.js");
  initDb();
  const guards: Guards = await import("../src/lib/sandbox-confirmation.js");
  const statusOf = (id: string) => (sqlite.prepare("SELECT status FROM pending_sandbox_confirmations WHERE id = ?").get(id) as { status: string } | undefined)?.status;
  const expire = (id: string) => sqlite.prepare("UPDATE pending_sandbox_confirmations SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1_000).toISOString(), id);
  return { guards, sqlite, statusOf, expire };
}

// 确认执行前的逐项比对是“确认必须由服务层强制”的最后一道门。每条拒绝原因由这里的用例固定：
// 把任何一条比对改反或去掉，这里会变红。
test("执行确认：用户、项目、实例、会话、目标、参数逐项比对，任何一项对不上都拒绝，草案保持待确认", async () => {
  const { guards, statusOf } = await setup();
  const pending = await guards.createSandboxConfirmation(alice("turn_request"), target);
  const nextTurn = alice("turn_confirm");

  const scopes: Array<[string, Partial<SandboxContext>, string]> = [
    ["userId", { userId: "exec-bob" }, "confirmation user mismatch"],
    ["projectId", { projectId: "invest-agent-other" }, "confirmation project mismatch"],
    ["instanceId", { instanceId: "invest-agent-exec-bob" }, "confirmation instance mismatch"],
    ["conversationId", { conversationId: "conv_exec_bob" }, "confirmation conversation mismatch"],
  ];
  for (const [field, override, reason] of scopes) {
    assert.deepEqual(await guards.consumeSandboxConfirmation({ ...nextTurn, ...override }, pending.id, target), { ok: false, reason }, `改动 ${field}`);
  }

  const retargeted: Array<[string, typeof target]> = [
    ["operation", { ...target, operation: "watch_rules.delete" }],
    ["resourceType", { ...target, resourceType: "watchlist-item" }],
    ["resourceId", { ...target, resourceId: "000001" }],
  ];
  for (const [field, other] of retargeted) {
    assert.deepEqual(await guards.consumeSandboxConfirmation(nextTurn, pending.id, other), { ok: false, reason: "confirmation target mismatch" }, `改动 ${field}`);
  }
  assert.deepEqual(
    await guards.consumeSandboxConfirmation(nextTurn, pending.id, { ...target, requestBody: { code: "000001", name: "平安银行" } }),
    { ok: false, reason: "confirmation payload mismatch" },
    "执行时带的参数必须与登记的草案一致",
  );

  assert.deepEqual(await guards.consumeSandboxConfirmation(nextTurn, "no-such-confirmation", target), { ok: false, reason: "confirmation not found" });
  assert.equal(statusOf(pending.id), "pending", "被拒绝的尝试不改变草案状态");

  const consumed = await guards.consumeSandboxConfirmation(nextTurn, pending.id, target);
  assert.equal(consumed.ok, true);
  assert.equal(statusOf(pending.id), "confirmed");
  assert.deepEqual(await guards.consumeSandboxConfirmation(nextTurn, pending.id, target), { ok: false, reason: "confirmation not found" }, "同一份确认只能执行一次");
});

test("执行确认：登记草案的那一轮不能直接执行，要等用户的下一轮", async () => {
  const { guards } = await setup();
  const pending = await guards.createSandboxConfirmation(alice("turn_request"), target);
  assert.deepEqual(
    await guards.consumeSandboxConfirmation(alice("turn_request"), pending.id, target),
    { ok: false, reason: "confirmation requires a later user turn" },
  );
  // 带上确认字段执行同样不行：比对时会去掉 confirmationId / confirmedByUser。
  assert.deepEqual(
    await guards.consumeSandboxConfirmation(alice("turn_request"), pending.id, { ...target, requestBody: { ...target.requestBody, confirmedByUser: true, confirmationId: pending.id } }),
    { ok: false, reason: "confirmation requires a later user turn" },
  );
  assert.equal((await guards.consumeSandboxConfirmation(alice("turn_confirm"), pending.id, target)).ok, true);
});

test("执行确认：过期的草案拒绝执行，并标记为过期", async () => {
  const { guards, statusOf, expire } = await setup();
  const pending = await guards.createSandboxConfirmation(alice("turn_request"), target);
  expire(pending.id);
  assert.deepEqual(await guards.consumeSandboxConfirmation(alice("turn_confirm"), pending.id, target), { ok: false, reason: "confirmation expired" });
  assert.equal(statusOf(pending.id), "expired");
});

test("执行时的参数与登记的草案只是键顺序不同，算同一份；数组按元素顺序比对", async () => {
  const { guards } = await setup();
  const update = { operation: "watch_rules.update", resourceType: "watch_rule", requestBody: { enabled: false, id: 7 } };
  const pending = await guards.createSandboxConfirmation(alice("turn_request"), update);
  assert.equal((await guards.consumeSandboxConfirmation(alice("turn_confirm"), pending.id, { ...update, requestBody: { id: 7, enabled: false } })).ok, true);

  const bulk = { operation: "watch_rules.delete", resourceType: "watch_rule", requestBody: [3, 1, 2] };
  const pendingBulk = await guards.createSandboxConfirmation(alice("turn_request"), bulk);
  // 先试顺序不同的：被拒绝，草案仍是待确认；再用原样的执行成功。
  assert.deepEqual(
    await guards.consumeSandboxConfirmation(alice("turn_confirm"), pendingBulk.id, { ...bulk, requestBody: [1, 2, 3] }),
    { ok: false, reason: "confirmation payload mismatch" },
    "数组元素的顺序有意义",
  );
  assert.equal((await guards.consumeSandboxConfirmation(alice("turn_confirm"), pendingBulk.id, bulk)).ok, true, "数组参数原样比对");
});

test("持仓变更草案比对身份时忽略 name / notes，其余字段与其余操作全量比对", async () => {
  const { guards } = await setup();
  const holding = { code: "600519", name: "贵州茅台", notes: "看好", weight: 10, shares: 100 };
  const stripped = { code: "600519", weight: 10, shares: 100 };
  assert.deepEqual(
    guards.comparableConfirmationBody("portfolio.apply_changes", { upsertHoldings: [holding], cashRatioPercent: 30 }),
    { upsertHoldings: [stripped], cashRatioPercent: 30 },
  );
  assert.deepEqual(guards.comparableConfirmationBody("portfolio.apply_changes", { cashRatioPercent: 30 }), { cashRatioPercent: 30 }, "没有持仓数组时不裁剪别的字段");
  assert.deepEqual(guards.comparableConfirmationBody("watchlist.add", { code: "600519", name: "贵州茅台", notes: "看好" }), { code: "600519", name: "贵州茅台", notes: "看好" }, "其他操作不裁剪");
  assert.deepEqual(
    guards.comparableConfirmationBody("portfolio.apply_changes", { upsertHoldings: [holding, "bad-item", 3, null] }),
    { upsertHoldings: [stripped, "bad-item", 3, null] },
    "数组里不是对象的条目原样保留",
  );
  for (const value of ["text", 7, null, undefined, ["a"], ["text"], [7], [null]]) {
    assert.deepEqual(guards.comparableConfirmationBody("portfolio.apply_changes", value), value, `非对象载荷 ${JSON.stringify(value) ?? String(value)}`);
  }
});

test("拒绝台账：没有项目 ID 时记默认项目；台账写不进去也不抛错", async () => {
  const { guards, sqlite } = await setup();
  const rejection = {
    scope: { userId: "ledger-user", projectId: null, instanceId: "invest-agent-ledger-user" },
    conversationId: "conv_ledger",
    operation: "watchlist.add",
    stage: "execute",
    reasonCode: "confirmation_state",
    detail: "probe",
  } as const;
  const rows = () => sqlite
    .prepare("SELECT user_id, project_id, instance_id, conversation_id, operation, stage, reason_code, detail FROM confirmation_rejections WHERE user_id = ?")
    .all("ledger-user");
  await guards.recordConfirmationRejection(rejection);
  assert.deepEqual(rows(), [{
    user_id: "ledger-user", project_id: "invest-agent", instance_id: "invest-agent-ledger-user", conversation_id: "conv_ledger",
    operation: "watchlist.add", stage: "execute", reason_code: "confirmation_state", detail: "probe",
  }]);
  sqlite.exec("CREATE TRIGGER ledger_down BEFORE INSERT ON confirmation_rejections BEGIN SELECT RAISE(ABORT, 'ledger down'); END");
  try {
    await guards.recordConfirmationRejection(rejection);
    assert.equal(rows().length, 1, "写失败时没有多出记录");
  } finally {
    sqlite.exec("DROP TRIGGER ledger_down");
  }
});
