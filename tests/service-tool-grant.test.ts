import assert from "node:assert/strict";
import test from "node:test";
import {
  SERVICE_TOOL_CLASSIFICATION,
  classifyServiceTool,
  READ_TOOLS,
  OTHER_WRITE_TOOLS,
  FINAL_ACTION_TOOLS,
  resolveScheduledServiceGrant,
  isScheduledTaskType,
} from "../src/mcp/service-tool-classification.js";

// 实际注册的工具名（从 invest-agent-service-tools.ts registerJsonTool 提取）
const REGISTERED_TOOLS = [
  "file.parse",
  "research.news_search", "research.web_search", "research.web_read",
  "assets.list", "assets.version.read",
  "assets.version.commit", "assets.working_copy.read", "assets.conversation.save", "assets.attachment.save", "assets.rename", "assets.archive", "assets.delete",
  "assets.folder.create", "assets.folder.rename", "assets.folder.delete", "assets.move",
  "automation.list", "automation.get", "automation.create", "automation.update",
  "automation.activate", "automation.pause", "automation.delete",
  "portfolio.read", "watchlist.read", "plans.read", "conversation.history",
  "conversation.list", "conversation.rename", "conversation.label.assign", "conversation.delete",
  "confirmations.pending", "watch_rules.catalog", "watch_rules.list",
  "watch_rules.validate", "watch_rules.dry_run",
  "reviews.save",
  "portfolio.apply_changes", "watchlist.add", "watchlist.add_many", "plans.set", "plans.watch_conditions",
  "method_changes.propose", "method_changes.apply", "preferences.apply", "watch_rules.create",
  "watch_rules.update", "watch_rules.delete",
  "confirmations.request", "artifacts.publish", "spreadsheet.create", "spreadsheet.transform",
  "onboarding.confirm_portfolio",
  "onboarding.draft.get", "onboarding.draft.upsert_step", "onboarding.draft.request_confirmation",
  "state.candidate.propose", "state.candidate.revise",
  "skill.create",
  "skill.list", "skill.install", "skill.set_enabled", "skill.uninstall", "skill.edit",
  "strategy.list", "strategy.create", "strategy.read", "strategy.edit", "strategy.set_primary",
  "backtest.prepare", "backtest.protocol.freeze", "backtest.run.start", "backtest.run.get", "backtest.result.publish",
  "operation.record", "operation.list",
  "review.method.list", "review.method.draft", "review.method.freeze", "review.result.save", "review.results.query",
];

// ─── 分类表完整性 ──────────────────────────────────────────────

test("classification table covers all registered tools", () => {
  for (const tool of REGISTERED_TOOLS) {
    assert.ok(
      tool in SERVICE_TOOL_CLASSIFICATION,
      `${tool} missing from classification table`,
    );
  }
  assert.equal(Object.keys(SERVICE_TOOL_CLASSIFICATION).length, REGISTERED_TOOLS.length,
    "no extra entries in classification table");
});

test("read + final-action + other-write partition equals all tools", () => {
  const all = [...READ_TOOLS, ...FINAL_ACTION_TOOLS, ...OTHER_WRITE_TOOLS].sort();
  assert.equal(all.length, REGISTERED_TOOLS.length);
});

test("classifyServiceTool defaults unknown tools to other-write", () => {
  assert.equal(classifyServiceTool("nonexistent.tool"), "other-write");
});

// ─── grant 计算 ────────────────────────────────────────────────

test("market-watch grant = reads only, no write tools", () => {
  const grant = resolveScheduledServiceGrant("scheduled-market-watch");
  for (const tool of grant) {
    assert.equal(classifyServiceTool(tool), "read", `market-watch grant contains non-read tool: ${tool}`);
  }
  // 不含 reviews.save 或任何 other-write
  assert.ok(!grant.includes("reviews.save"));
  assert.ok(!grant.includes("portfolio.apply_changes"));
  assert.ok(!grant.includes("watch_rules.create"));
  // 定时巡检只能执行规则，不能自改/清理规则（2026-10-27 新增改/删工具同样进不了基线）。
  assert.ok(!grant.includes("watch_rules.update"));
  assert.ok(!grant.includes("watch_rules.delete"));
  assert.ok(!grant.includes("spreadsheet.create"));
});

test("daily-review grant = reads + reviews.save", () => {
  const grant = resolveScheduledServiceGrant("scheduled-daily-review");
  assert.ok(grant.includes("reviews.save"));
  assert.ok(!grant.some((tool) => tool.startsWith("market.")));
  assert.ok(grant.includes("portfolio.read"));
  assert.ok(!grant.includes("spreadsheet.create"));
  // 不含 other-write
  for (const tool of grant) {
    assert.notEqual(classifyServiceTool(tool), "other-write",
      `daily grant contains other-write tool: ${tool}`);
  }
});

test("scheduled automation grant permits same-scope asset reads but no asset mutations", () => {
  const grant = resolveScheduledServiceGrant("scheduled-automation");
  assert.ok(grant.includes("assets.list"));
  assert.ok(grant.includes("assets.version.read"));
  assert.ok(grant.includes("spreadsheet.create"), "staging-only workbook creation must be available");
  assert.ok(grant.includes("spreadsheet.transform"));
  for (const tool of ["assets.version.commit", "assets.conversation.save", "assets.attachment.save", "assets.rename", "assets.archive", "assets.delete", "assets.folder.create", "assets.folder.rename", "assets.folder.delete", "assets.move"]) {
    assert.ok(!grant.includes(tool), `scheduled automation grant exposes ${tool}`);
  }
  // 未发布工作副本只属于交互会话：定时授权基线不得看到（草稿不影响运行行为）。
  assert.ok(!grant.includes("assets.working_copy.read"), "scheduled grant must not read unpublished working copies");
});

test("weekly/monthly grant = reads + reviews.save (F2 controlled save)", () => {
  for (const taskType of ["scheduled-weekly-review", "scheduled-monthly-review"]) {
    const grant = resolveScheduledServiceGrant(taskType);
    assert.ok(grant.includes("reviews.save"), `${taskType} should have reviews.save`);
    // 仍不含 other-write
    for (const tool of grant) {
      assert.notEqual(classifyServiceTool(tool), "other-write", `${taskType} grant has other-write: ${tool}`);
    }
  }
});

test("different final-actions produce different grants (session isolation)", () => {
  const marketWatch = resolveScheduledServiceGrant("scheduled-market-watch");
  const daily = resolveScheduledServiceGrant("scheduled-daily-review");
  // daily 多了 reviews.save
  assert.ok(daily.length > marketWatch.length);
  assert.deepEqual(
    daily.filter((t) => !marketWatch.includes(t)),
    ["reviews.save"],
  );
});

test("unknown scheduled taskType gets conservative reads-only grant", () => {
  const grant = resolveScheduledServiceGrant("scheduled-unknown-task");
  for (const tool of grant) {
    assert.equal(classifyServiceTool(tool), "read");
  }
  assert.ok(!grant.includes("reviews.save"));
});

test("R2: isScheduledTaskType recognizes any scheduled- prefix (fail closed)", () => {
  assert.ok(isScheduledTaskType("scheduled-market-watch"));
  assert.ok(isScheduledTaskType("scheduled-daily-review"));
  assert.ok(isScheduledTaskType("scheduled-weekly-review"));
  assert.ok(isScheduledTaskType("scheduled-monthly-review"));
  // R2: 未知 scheduled 类型也匹配（前缀级），走只读兜底而非全开
  assert.ok(isScheduledTaskType("scheduled-unknown-future-task"));
  assert.ok(isScheduledTaskType("scheduled-anything"));
  assert.ok(!isScheduledTaskType("interactive"));
  assert.ok(!isScheduledTaskType(undefined));
  assert.ok(!isScheduledTaskType("evaluation"));
});

test("interactive-only tools keep their class: session writes are other-write, session reads are read", () => {
  const sessionWrites = [
    "watch_rules.update", "watch_rules.delete", "automation.delete",
    "state.candidate.propose", "state.candidate.revise",
    "skill.create", "skill.install", "skill.set_enabled", "skill.uninstall", "skill.edit",
    "strategy.create", "strategy.edit", "strategy.set_primary",
    "conversation.rename", "conversation.label.assign", "conversation.delete",
    "backtest.prepare", "backtest.protocol.freeze", "backtest.run.start", "backtest.result.publish", "operation.record",
    "review.method.draft", "review.method.freeze", "review.result.save",
  ];
  const sessionReads = [
    "skill.list", "strategy.list", "strategy.read", "conversation.list",
    "backtest.run.get", "operation.list", "review.method.list", "review.results.query",
  ];
  const taskTypes = [
    "scheduled-market-watch", "scheduled-daily-review", "scheduled-weekly-review",
    "scheduled-monthly-review", "scheduled-automation",
  ];
  for (const tool of sessionWrites) {
    assert.equal(classifyServiceTool(tool), "other-write", `${tool} must not be classified read`);
    for (const taskType of taskTypes) {
      assert.ok(!resolveScheduledServiceGrant(taskType).includes(tool), `${taskType} grant exposes ${tool}`);
    }
  }
  for (const tool of sessionReads) {
    assert.equal(classifyServiceTool(tool), "read", `${tool} must be classified read`);
    assert.ok(READ_TOOLS.includes(tool));
  }
});

// ─── 无关写工具不出现在任何 scheduled grant ────────────────────

test("no scheduled grant exposes portfolio/watchlist/plan/onboarding mutations", () => {
  const dangerousTools = OTHER_WRITE_TOOLS;
  for (const taskType of [
    "scheduled-market-watch", "scheduled-daily-review",
    "scheduled-weekly-review", "scheduled-monthly-review",
  ]) {
    const grant = resolveScheduledServiceGrant(taskType);
    for (const danger of dangerousTools) {
      assert.ok(!grant.includes(danger),
        `${taskType} grant exposes dangerous tool: ${danger}`);
    }
  }
});
