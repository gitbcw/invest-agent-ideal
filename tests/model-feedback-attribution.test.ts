import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * 2026-11-05 微信 5 分钟事故复盘修正的验收：
 * ① 失败归因过滤：取消/并发锁/工具预算强制收尾不是模型坏证据；
 * ② 坏证据去重：轮内兜底已记过账的失败（modelFeedbackRecorded）trace 不重复记，
 *    一次失败最多一条坏证据；
 * ③ 归因成立的真实上游失败仍按阈值降级（两次真实失败才降，而非一次双记）。
 */
const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-attribution-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "attribution.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const modelHealth = await import("../src/services/model-health.js");
  const trace = await import("../src/runtime/trace.js");
  return { modelHealth, trace };
})();

const UPSTREAM_ERROR = "MastraTurnError: MASTRA_TURN_ERROR: Cannot connect to API: other side closed";
const FORCE_FINAL_ERROR = "MastraBudgetForceFinalError: MASTRA_STEP_BUDGET_FORCE_FINAL: 工具调用达 27 次（收尾阈值 27），服务端中止取数转入强制收尾";

async function recordFailureTrace(trace: typeof import("../src/runtime/trace.js"), opts: {
  model: string;
  errorMessage: string;
  modelFeedbackRecorded?: boolean;
}) {
  await trace.recordAgentTrace({
    conversationId: "attribution-test",
    channel: "weixin-mobile",
    userText: "测试",
    mode: "chat",
    agentBackend: "mastra",
    agentModel: opts.model,
    status: "error",
    errorMessage: opts.errorMessage,
    elapsedMs: 1_000,
    ...(opts.modelFeedbackRecorded !== undefined ? { modelFeedbackRecorded: opts.modelFeedbackRecorded } : {}),
  });
}

test("isModelAttributableFailure：取消/并发锁/预算收尾不归因模型，其余计入", async () => {
  const { modelHealth } = await fixture;
  const { isModelAttributableFailure } = modelHealth;
  // 非模型侧失败：不记坏证据。
  assert.equal(isModelAttributableFailure("Error: TASK_CANCELLED"), false);
  assert.equal(isModelAttributableFailure("Error: TASK_CANCELLED: execution deadline exceeded"), false);
  assert.equal(isModelAttributableFailure("MastraTurnBusyError: MASTRA_TURN_BUSY: conversation busy"), false);
  assert.equal(isModelAttributableFailure(FORCE_FINAL_ERROR), false);
  // Agent Space 的规则拒绝（授权、状态迁移、归属校验）发生在模型调用之外，不是模型证据。
  assert.equal(isModelAttributableFailure("AgentSpaceError: AGENT_SPACE_NOT_FOUND: agent missing"), false);
  assert.equal(isModelAttributableFailure("AgentSpaceError: AGENT_SPACE_APPROVAL_REQUIRED: token missing"), false);
  // 模型侧失败：保持计入（含未知错误默认归因）。
  assert.equal(isModelAttributableFailure(UPSTREAM_ERROR), true);
  assert.equal(isModelAttributableFailure("MASTRA_EMPTY_RESPONSE: 空响应"), true);
  assert.equal(isModelAttributableFailure("MASTRA_TURN_TIMEOUT: 超时"), true);
  assert.equal(isModelAttributableFailure(undefined), true);
  assert.equal(isModelAttributableFailure("SomeUnknownError: whatever"), true);
});

test("trace 失败反馈：归因过滤 + 去重后一次失败只记一条坏证据", async () => {
  const { modelHealth, trace } = await fixture;
  modelHealth.__resetModelHealthForTest();
  // 轮内兜底已记账的失败（agent.ts catch 路径置位）：trace 不再重复记。
  await recordFailureTrace(trace, { model: "deepseek-flash", errorMessage: UPSTREAM_ERROR, modelFeedbackRecorded: true });
  assert.equal(modelHealth.getModelHealth("deepseek-flash").recentCalls, 0);
  // 工具预算强制收尾（glm 11-04 事故档）：即使无人置位也不归因模型。
  await recordFailureTrace(trace, { model: "glm-5.3-flash", errorMessage: FORCE_FINAL_ERROR });
  assert.equal(modelHealth.getModelHealth("glm-5.3-flash").recentCalls, 0);
  assert.equal(modelHealth.getModelHealth("glm-5.3-flash").healthy, true);
  // 归因成立的失败（无轮内记账，如非 auto 轮）：记一条坏证据。
  await recordFailureTrace(trace, { model: "deepseek-flash", errorMessage: UPSTREAM_ERROR });
  assert.equal(modelHealth.getModelHealth("deepseek-flash").recentCalls, 1);
  assert.equal(modelHealth.getModelHealth("deepseek-flash").healthy, true);
  // 第二次真实失败才触发降级（修正前一次失败双记即凑满 consecutiveBad=2）。
  modelHealth.__resetModelHealthForTest();
  await recordFailureTrace(trace, { model: "deepseek-flash", errorMessage: UPSTREAM_ERROR });
  await recordFailureTrace(trace, { model: "deepseek-flash", errorMessage: UPSTREAM_ERROR });
  assert.equal(modelHealth.getModelHealth("deepseek-flash").healthy, false);
  assert.equal(modelHealth.getModelHealth("deepseek-flash").reason, "degraded");
});

test("成功轮反馈不受去重标记影响", async () => {
  const { modelHealth, trace } = await fixture;
  modelHealth.__resetModelHealthForTest();
  await trace.recordAgentTrace({
    conversationId: "attribution-test",
    channel: "weixin-mobile",
    userText: "测试",
    mode: "chat",
    agentBackend: "mastra",
    agentModel: "deepseek-flash",
    status: "success",
    replyTextSanitized: "回复",
    elapsedMs: 1_000,
    firstTokenMs: 1_200,
    modelFeedbackRecorded: true,
  });
  const view = modelHealth.getModelHealth("deepseek-flash");
  assert.equal(view.recentCalls, 1);
  assert.equal(view.healthy, true);
});
