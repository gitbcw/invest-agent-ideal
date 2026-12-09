import assert from "node:assert/strict";
import test from "node:test";
import { checkToolScope, scopeDeniedResult } from "../src/mastra/tools/scope-guard.js";
import { classifyServiceTool, OTHER_WRITE_TOOLS, READ_TOOLS } from "../src/mcp/service-tool-classification.js";

const context = { userId: "scope-guard-user", instanceId: "invest-agent-scope-guard" };
const writeTool = OTHER_WRITE_TOOLS[0];
assert.ok(writeTool, "分类表里应当有 other-write 工具");

// 这份测试逐条对应范围守卫的判断分支：每一条都曾经验证过——把对应的判断改反，这里会变红。
test("工具上下文缺失或残缺时一律拒绝，不抛错", () => {
  const reason = "service tool context is missing userId or instanceId";
  for (const broken of [undefined, null, "text", 7]) {
    assert.deepEqual(checkToolScope("portfolio.read", broken), { allowed: false, reason }, JSON.stringify(broken) ?? String(broken));
  }
  for (const broken of [
    {},
    { userId: "u" },
    { instanceId: "i" },
    { userId: "   ", instanceId: "i" },
    { userId: "u", instanceId: " " },
    { userId: 7, instanceId: "i" },
  ]) {
    assert.deepEqual(checkToolScope("portfolio.read", broken), { allowed: false, reason }, JSON.stringify(broken));
  }
});

test("未归类的工具拒绝，即使授权清单里有它", () => {
  assert.deepEqual(checkToolScope("not.a.tool", { ...context, mcpAllowedTools: ["not.a.tool"] }), {
    allowed: false,
    reason: "unclassified service tool rejected: not.a.tool",
  });
});

test("没有授权清单、或清单是空数组时，不额外限制", () => {
  assert.deepEqual(checkToolScope(writeTool, context), { allowed: true });
  assert.deepEqual(checkToolScope(writeTool, { ...context, mcpAllowedTools: [] }), { allowed: true });
});

test("有授权清单时只放行清单内的工具", () => {
  const scoped = { ...context, mcpAllowedTools: ["portfolio.read"] };
  assert.deepEqual(checkToolScope("portfolio.read", scoped), { allowed: true });
  assert.deepEqual(checkToolScope(writeTool, scoped), {
    allowed: false,
    reason: `tool ${writeTool} (${classifyServiceTool(writeTool)}) is not authorized by the current allowlist`,
  });
});

test("定时任务按任务类型的授权放行；未知的定时任务类型只有只读", () => {
  const scheduled = { ...context, taskType: "scheduled-automation" };
  for (const tool of READ_TOOLS) assert.equal(checkToolScope(tool, scheduled).allowed, true, tool);
  assert.equal(checkToolScope("spreadsheet.create", scheduled).allowed, true, "scheduled-automation 的 final-action");
  assert.equal(checkToolScope(writeTool, scheduled).allowed, false, `${writeTool} 不在 scheduled-automation 的授权里`);

  const unknown = { ...context, taskType: "scheduled-something-new" };
  assert.equal(checkToolScope("portfolio.read", unknown).allowed, true);
  assert.equal(checkToolScope("spreadsheet.create", unknown).allowed, false, "未知的定时任务类型不该拿到写动作");
});

test("taskType 不是定时任务时不套用定时任务的授权", () => {
  const adhoc = { ...context, taskType: "adhoc", mcpAllowedTools: ["spreadsheet.create"] };
  assert.equal(checkToolScope("spreadsheet.create", adhoc).allowed, true, "非定时任务以授权清单为准");
  assert.equal(checkToolScope("portfolio.read", adhoc).allowed, false);
  assert.deepEqual(checkToolScope(writeTool, { ...context, taskType: "adhoc" }), { allowed: true });
});

test("拒绝结果的形状", () => {
  assert.deepEqual(scopeDeniedResult(writeTool, "tool x is not authorized"), {
    ok: false,
    error: "scope_denied",
    tool: writeTool,
    message: "tool x is not authorized",
  });
});
