import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildRuleUpdatePayload } from "../apps/portal/src/app/api/patrol/rules/rule-update-payload";

const dir = mkdtempSync(path.join(os.tmpdir(), "invest-agent-patrol-rule-update-"));
process.env.NODE_ENV = "test";
process.env.WORKSPACE_BACKEND = "mastra";
process.env.DB_PATH = path.join(dir, "test.db");
process.env.WORKSPACE_ROOT = path.join(dir, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(dir, "runtime");
process.once("exit", () => rmSync(dir, { recursive: true, force: true }));

const root = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  return { connector: await import("../src/portal/connector.js") };
})();

const scope = {
  userId: "patrol-rule-update-user",
  assistantId: "patrol-rule-update-instance",
  instanceId: "patrol-rule-update-instance",
  projectId: "invest-agent",
  connectorId: "test-patrol-connector",
  displayName: "patrol test",
};

function command(type: string, payload: Record<string, unknown>) {
  return { protocolVersion: "2026-08-05", requestId: `patrol-${Math.random()}`, type, sentAt: new Date().toISOString(), payload };
}

test("Portal PATCH payload forwards ruleType and indicator params", () => {
  const macd = buildRuleUpdatePayload({ ruleType: "macd_cross", direction: "death_cross", enabled: false });
  assert.deepEqual(macd, { ok: true, payload: { ruleType: "macd_cross", direction: "death_cross", enabled: false } });
  const rsi = buildRuleUpdatePayload({ ruleType: "rsi_threshold", direction: "above", threshold: "70", period: 14 });
  assert.deepEqual(rsi, { ok: true, payload: { ruleType: "rsi_threshold", direction: "above", threshold: 70, period: 14 } });

  // 价格/均线类与不带 ruleType 的旧载荷:原校验不变。
  assert.deepEqual(buildRuleUpdatePayload({ operator: ">=", value: 12.5 }), { ok: true, payload: { operator: ">=", value: 12.5 } });
  assert.deepEqual(buildRuleUpdatePayload({ period: 20, direction: "break_above" }), { ok: true, payload: { period: 20, direction: "break_above" } });
  assert.equal(buildRuleUpdatePayload({ operator: "<=", value: 0 }).ok, false);
  assert.equal(buildRuleUpdatePayload({ period: 1, direction: "break_above" }).ok, false);
  assert.deepEqual(buildRuleUpdatePayload({ enabled: true }), { ok: true, payload: { enabled: true } });
  assert.equal(buildRuleUpdatePayload({ ruleType: "rsi_threshold", direction: 3 }).ok, false);
  assert.equal(buildRuleUpdatePayload({ ruleType: "rsi_threshold", threshold: "abc" }).ok, false);
  assert.equal(buildRuleUpdatePayload({}).ok, false);
});

test("connector rebuilds params by rule type, explicitly or from the stored rule", async () => {
  const { connector } = await root;
  const handle = (payload: Record<string, unknown>) =>
    connector.__test__.handleCommand(scope, command("rule_patrol.rules.update", payload)) as Promise<{ ok: boolean; error?: { code: string } }>;
  const list = async () =>
    ((await connector.__test__.handleCommand(scope, command("rule_patrol.rules.list", {}))) as unknown as { data: { items: Array<{ id: number; ruleType: string; params: Record<string, unknown>; enabled: boolean }> } }).data.items;

  const created = (await connector.__test__.handleCommand(scope, command("rule_patrol.rules.create", {
    stockCode: "600519", stockName: "规则更新测试", ruleType: "macd_cross", direction: "golden_cross", priority: "P2",
  }))) as { ok: boolean; message?: string; data: { rule: { id: number } } };
  assert.equal(created.ok, true, created.message);
  const id = created.data.rule.id;

  // Portal 转发 ruleType:指标类规则的方向可更新。
  const explicit = await handle({ id, ruleType: "macd_cross", direction: "death_cross" });
  assert.equal(explicit.ok, true, explicit.error?.code);
  assert.equal((await list()).find((rule) => rule.id === id)?.params.direction, "death_cross");

  // 不带 ruleType:按规则现有类型构造,而不是按参数形状推断。
  const inferred = await handle({ id, direction: "golden_cross" });
  assert.equal(inferred.ok, true, inferred.error?.code);
  assert.equal((await list()).find((rule) => rule.id === id)?.params.direction, "golden_cross");

  // 仅启停:不重建 params。
  const before = (await list()).find((rule) => rule.id === id)?.params;
  const toggled = await handle({ id, enabled: false });
  assert.equal(toggled.ok, true);
  assert.deepEqual((await list()).find((rule) => rule.id === id)?.params, before);

  // 类型不匹配或未知类型:拒绝,不落库。
  const mismatch = await handle({ id, ruleType: "price_cross", operator: ">=", value: 10 });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error?.code, "INVALID_REQUEST");
  const unknown = await handle({ id, ruleType: "not_a_type", direction: "golden_cross" });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error?.code, "INVALID_REQUEST");
});
