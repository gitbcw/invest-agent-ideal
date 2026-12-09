/**
 * T-832 回测报告反查（Portal 右栏可视化入口）：已发布的产物按 scope 反查回运行；
 * 其他用户的产物查不到；改绑后反查跟随新产物。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { PROJECT_ID, cleanupTempRoot, createContext, createStrategy, prepareTempRoot } from "./helpers/backtest-fixture.js";

const root = prepareTempRoot("invest-agent-backtest-report-view-");
process.once("exit", () => cleanupTempRoot(root));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const tools = await import("../src/mcp/service-tools-core.js");
  const protocols = await import("../src/services/backtest-protocols.js");
  const runs = await import("../src/services/backtest-runs.js");
  const views = await import("../src/services/backtest-run-views.js");
  const scope = { userId: "brv-user-a", projectId: PROJECT_ID, instanceId: "brv-instance-a", conversationId: "brv-conv-a" };
  const context = await createContext(scope);
  const strategy = await createStrategy(tools, context, "反查测试策略", "按收盘价选前两只");
  const frozen = (protocols.freezeBacktestProtocol({
    context, strategyId: strategy.strategyId,
    protocol: { definition: { market: "all" }, selection: { mode: "top_n", top_n: 2, expression: "$close" } },
    confirmationId: "conf-brv",
  }) as { protocol: { protocolId: string } }).protocol;
  return { runs, views, scope, context, frozen };
})();

test("已发布产物按 scope 反查回运行，改绑后跟随新产物", async () => {
  const { runs, scope, context, frozen } = await fixture;
  const started = await runs.startBacktestRun({
    context: context as never,
    run: { protocolId: frozen.protocolId, tradingDays: 20 },
    launch: false,
  });
  const runId = started.run.runId;
  runs.markRunPublished(scope, runId, "art_brv_1", "deliveries/backtest-2024-06-17-00000001.xlsx");
  const found = runs.findRunByArtifactId(scope, "art_brv_1");
  assert.ok(found, "published artifact resolves back to its run");
  assert.equal(found?.runId, runId);

  runs.markRunPublished(scope, runId, "art_brv_2", "deliveries/backtest-2024-06-17-00000002.xlsx", { rebind: true });
  assert.ok(!runs.findRunByArtifactId(scope, "art_brv_1"), "old artifact no longer resolves after rebind");
  assert.equal(runs.findRunByArtifactId(scope, "art_brv_2")?.runId, runId);
});

test("运行列表只含当前 scope，并带策略显示名", async () => {
  const { runs, views, scope, context, frozen } = await fixture;
  const started = await runs.startBacktestRun({
    context: context as never,
    run: { protocolId: frozen.protocolId, tradingDays: 20, idempotencyKey: "brv-list" },
    launch: false,
  });
  const mine = views.listBacktestRunViews(scope).find((item) => item.runId === started.run.runId);
  assert.ok(mine, "own run is listed");
  assert.equal(typeof mine?.strategyName, "string");
  // 视图只暴露内部主键（runId / protocolId），不携带 scope 列（userId / projectId / instanceId）。
  for (const column of ["userId", "projectId", "instanceId"]) {
    assert.equal(column in mine, false, `list view must not carry scope column: ${column}`);
  }
  for (const other of [
    { userId: "brv-user-b", projectId: PROJECT_ID, instanceId: "brv-instance-a" },
    { userId: "brv-user-a", projectId: PROJECT_ID, instanceId: "brv-instance-b" },
  ]) {
    assert.ok(!views.listBacktestRunViews(other).some((item) => item.runId === started.run.runId), `cross-scope list must miss: ${JSON.stringify(other)}`);
  }
});

test("其他用户/实例的反查不可见（scope 隔离）", async () => {
  const { runs, scope, context, frozen } = await fixture;
  const started = await runs.startBacktestRun({
    context: context as never,
    run: { protocolId: frozen.protocolId, tradingDays: 20, idempotencyKey: "brv-scope-isolation" },
    launch: false,
  });
  runs.markRunPublished(scope, started.run.runId, "art_brv_scope", "deliveries/backtest-2024-06-17-00000003.xlsx");
  for (const other of [
    { userId: "brv-user-b", projectId: PROJECT_ID, instanceId: "brv-instance-a" },
    { userId: "brv-user-a", projectId: PROJECT_ID, instanceId: "brv-instance-b" },
    { userId: "brv-user-a", projectId: "other-project", instanceId: "brv-instance-a" },
  ]) {
    assert.ok(!runs.findRunByArtifactId(other, "art_brv_scope"), `cross-scope lookup must miss: ${JSON.stringify(other)}`);
  }
});
