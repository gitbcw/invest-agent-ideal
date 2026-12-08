import assert from "node:assert/strict";
import test from "node:test";

import { hasExecutionBudgetForFallback, resolveTurnExecutionBudget } from "../src/runtime/execution-budget.js";
import { resolveInternalAutomationBudget } from "../src/runtime/agent.js";
import { DEFAULT_AUTOMATION_RUN_LEASE_MS } from "../src/services/automation-tasks.js";
import { GENERIC_AUTOMATION_ATTEMPT_TIMEOUT_MS, GENERIC_AUTOMATION_COMMIT_RESERVE_MS, GENERIC_AUTOMATION_MAX_TOOL_CALLS } from "../src/services/generic-automation-runner.js";

test("turn execution budget caps every model attempt at the task deadline", () => {
  const nowMs = 1_000_000;
  assert.deepEqual(resolveTurnExecutionBudget({
    executionDeadlineMs: nowMs + 90_000,
    configuredTimeoutMs: 30 * 60_000,
    firstTokenTimeoutMs: 45_000,
    nowMs,
  }), {
    expired: false,
    remainingMs: 90_000,
    timeoutMs: 90_000,
    firstTokenTimeoutMs: 45_000,
  });
  assert.equal(resolveTurnExecutionBudget({
    executionDeadlineMs: nowMs,
    firstTokenTimeoutMs: 45_000,
    nowMs,
  }).expired, true);
});

test("automatic fallback requires enough remaining task budget", () => {
  const nowMs = 1_000_000;
  assert.equal(hasExecutionBudgetForFallback({ executionDeadlineMs: nowMs + 90_000, minimumRemainingMs: 120_000, nowMs }), false);
  assert.equal(hasExecutionBudgetForFallback({ executionDeadlineMs: nowMs + 121_000, minimumRemainingMs: 120_000, nowMs }), true);
  assert.equal(hasExecutionBudgetForFallback({ executionDeadlineMs: Number.NaN, minimumRemainingMs: 120_000, nowMs }), true);
});

test("generic automation internal hints cap max steps and preserve a fallback reserve", () => {
  assert.deepEqual(resolveInternalAutomationBudget({
    channel: "automation",
    taskType: "automation-execution",
    maxToolCalls: 50,
    attemptTimeoutMs: 900_000,
    fallbackMinRemainingMs: 300_000,
  }), {
    enabled: true,
    maxSteps: 30,
    attemptTimeoutMs: 840_000,
    fallbackMinRemainingMs: 300_000,
  });
  // 提示无法抬高上限：兜底预留超过服务层上限时被压回。
  assert.equal(resolveInternalAutomationBudget({
    channel: "automation",
    taskType: "automation-execution",
    maxToolCalls: 30,
    attemptTimeoutMs: 840_000,
    fallbackMinRemainingMs: 600_000,
  }).fallbackMinRemainingMs, 300_000);
  assert.equal(resolveInternalAutomationBudget({
    channel: "automation",
    taskType: "automation-execution",
    fallbackMinRemainingMs: 0,
  }).fallbackMinRemainingMs, 1);
  assert.deepEqual(resolveInternalAutomationBudget({
    channel: "api",
    taskType: "automation-execution",
    maxToolCalls: 1,
    fallbackMinRemainingMs: 1,
  }), {
    enabled: false,
    maxSteps: 20,
    fallbackMinRemainingMs: 120_000,
  });
});

test("AUTOMATION_UNLIMITED relaxes automation ceilings for co-creation observation runs (owner 2026-08-27)", () => {
  const capped = resolveInternalAutomationBudget({
    channel: "automation",
    taskType: "automation-execution",
    maxToolCalls: 999,
    attemptTimeoutMs: 9_000_000,
  });
  assert.equal(capped.maxSteps, 30);
  assert.equal(capped.attemptTimeoutMs, 840_000);

  const previous = process.env.AUTOMATION_UNLIMITED;
  try {
    process.env.AUTOMATION_UNLIMITED = "1";
    const unlimited = resolveInternalAutomationBudget({
      channel: "automation",
      taskType: "automation-execution",
      maxToolCalls: 999,
      attemptTimeoutMs: 9_000_000,
    });
    assert.equal(unlimited.maxSteps, 200, "unlimited steps cover the runner request and the run-turn guard in the same mode");
    assert.equal(unlimited.attemptTimeoutMs, 3_600_000);
  } finally {
    if (previous === undefined) delete process.env.AUTOMATION_UNLIMITED;
    else process.env.AUTOMATION_UNLIMITED = previous;
  }
});

test("automation ceilings cover the runner request and fit inside the run lease", () => {
  // 三个数分散在 agent.ts、generic-automation-runner.ts、automation-tasks.ts：
  // agent 硬顶低于 runner 请求值会把任务预算压回；尝试 + 兜底 + 提交超过
  // 租约时 attempt 会被压回剩余时间，预算放大不生效。
  const ceiling = resolveInternalAutomationBudget({
    channel: "automation",
    taskType: "automation-execution",
    maxToolCalls: Number.MAX_SAFE_INTEGER,
    attemptTimeoutMs: Number.MAX_SAFE_INTEGER,
  });
  assert.ok(ceiling.maxSteps >= GENERIC_AUTOMATION_MAX_TOOL_CALLS, `agent step cap ${ceiling.maxSteps} must cover the runner request ${GENERIC_AUTOMATION_MAX_TOOL_CALLS}`);
  assert.ok((ceiling.attemptTimeoutMs ?? 0) >= GENERIC_AUTOMATION_ATTEMPT_TIMEOUT_MS, "agent attempt cap must cover the runner request");
  const totalMs = (ceiling.attemptTimeoutMs ?? 0) + ceiling.fallbackMinRemainingMs + GENERIC_AUTOMATION_COMMIT_RESERVE_MS;
  assert.ok(totalMs <= DEFAULT_AUTOMATION_RUN_LEASE_MS, `attempt + fallback + commit (${totalMs}ms) must fit the run lease (${DEFAULT_AUTOMATION_RUN_LEASE_MS}ms)`);
});

test("AUTOMATION_UNLIMITED: agent ceilings cover the runner request in the same mode", async () => {
  // runner 在该模式下请求工具 200 次、兜底预留 600s；其常量在模块加载时读
  // 开关，无法在本进程内切换，故按其无限制口径的字面值比对。
  const previous = process.env.AUTOMATION_UNLIMITED;
  try {
    process.env.AUTOMATION_UNLIMITED = "1";
    const budget = resolveInternalAutomationBudget({
      channel: "automation",
      taskType: "automation-execution",
      maxToolCalls: 200,
      attemptTimeoutMs: 3_600_000,
      fallbackMinRemainingMs: 600_000,
    });
    assert.equal(budget.maxSteps, 200);
    assert.equal(budget.attemptTimeoutMs, 3_600_000);
    assert.equal(budget.fallbackMinRemainingMs, 600_000);
    assert.equal(resolveInternalAutomationBudget({
      channel: "automation",
      taskType: "automation-execution",
      fallbackMinRemainingMs: 9_000_000,
    }).fallbackMinRemainingMs, 600_000);
    // 预算通过 run-turn 的步数校验，否则起跑即抛 MASTRA_MAX_STEPS_INVALID。
    const { runMastraTurn } = await import("../src/mastra/run-turn.js");
    let invokedMaxSteps: unknown;
    await runMastraTurn(
      { conversationId: `unlimited-steps-${process.pid}-${Date.now()}`, text: "test", maxSteps: budget.maxSteps },
      { agentFactory: (options) => {
        invokedMaxSteps = (options as { maxSteps?: unknown }).maxSteps;
        return { stream: () => ({ text: "ok" }) };
      } },
    );
    assert.equal(invokedMaxSteps, 200);
  } finally {
    if (previous === undefined) delete process.env.AUTOMATION_UNLIMITED;
    else process.env.AUTOMATION_UNLIMITED = previous;
  }
});
