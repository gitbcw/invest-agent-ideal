import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod/v4";
import { createInProcessToolset, summarizeToolCall } from "../src/mastra/tools/index.js";
import { TOOL_SPECS } from "../src/mastra/tools/registry.js";
import { SERVICE_TOOL_CLASSIFICATION } from "../src/mcp/service-tool-classification.js";
import { createMastraToolMap } from "../src/mastra/tools/mastra-tools.js";

const baseContext = { userId: "test-user", instanceId: "invest-agent-test", conversationId: "c1" };

function fakeCall(calls: Array<{ name: string; input: Record<string, unknown>; context: unknown }>) {
  return async (name: string, input: Record<string, unknown> | undefined, context: unknown) => {
    calls.push({ name, input: input ?? {}, context });
    return { ok: true, name };
  };
}

test("interactive tool executes through service core", async () => {
  const calls: Array<{ name: string; input: Record<string, unknown>; context: unknown }> = [];
  const tool = createInProcessToolset({ callServiceTool: fakeCall(calls) }).find((item) => item.id === "portfolio.read")!;
  const result = await tool.execute({}, baseContext);
  assert.deepEqual(result, { ok: true, name: "portfolio.read" });
  assert.equal(calls.length, 1);
});

test("explicit interactive allowlist rejects an unlisted write before service core", async () => {
  const calls: unknown[] = [];
  const tool = createInProcessToolset({ callServiceTool: fakeCall(calls as never) }).find((item) => item.id === "portfolio.apply_changes")!;
  const result = await tool.execute({}, { ...baseContext, mcpAllowedTools: ["portfolio.read"] });
  assert.equal((result as { error: string }).error, "scope_denied");
  assert.equal(calls.length, 0);
});

test("scheduled read-only grant rejects writes", async () => {
  const calls: unknown[] = [];
  const tool = createInProcessToolset({ callServiceTool: fakeCall(calls as never) }).find((item) => item.id === "watchlist.add")!;
  const result = await tool.execute({}, { ...baseContext, taskType: "scheduled-market-watch" });
  assert.equal((result as { error: string }).error, "scope_denied");
  assert.equal(calls.length, 0);
});

test("daily, weekly and monthly scheduled reviews expose reviews.save", async () => {
  for (const taskType of ["scheduled-daily-review", "scheduled-weekly-review", "scheduled-monthly-review"]) {
    const calls: Array<{ name: string; input: Record<string, unknown>; context: unknown }> = [];
    const tool = createInProcessToolset({ callServiceTool: fakeCall(calls) }).find((item) => item.id === "reviews.save")!;
    const result = await tool.execute({ content: "review", confirmedByUser: true }, { ...baseContext, taskType });
    assert.deepEqual(result, { ok: true, name: "reviews.save" }, taskType);
    assert.equal(calls.length, 1, taskType);
  }
});

test("unknown scheduled task fails closed to read-only", async () => {
  const calls: unknown[] = [];
  const tool = createInProcessToolset({ callServiceTool: fakeCall(calls as never) }).find((item) => item.id === "reviews.save")!;
  const result = await tool.execute({ content: "review", confirmedByUser: true }, { ...baseContext, taskType: "scheduled-future" });
  assert.equal((result as { error: string }).error, "scope_denied");
  assert.equal(calls.length, 0);
});

test("unknown or missing context fails closed", async () => {
  const calls: unknown[] = [];
  const tool = createInProcessToolset({ callServiceTool: fakeCall(calls as never) }).find((item) => item.id === "portfolio.read")!;
  assert.equal((await tool.execute({}, undefined) as { error: string }).error, "scope_denied");
  assert.equal((await tool.execute({}, { userId: "only-user" }) as { error: string }).error, "scope_denied");
  assert.equal(calls.length, 0);
});

test("registry has schema parity with current service classification", () => {
  const ids = new Set(TOOL_SPECS.map((spec) => spec.id));
  assert.equal(ids.size, 70);   // 2026-11-30 T-826：+7（backtest.* 五个、operation.* 两个）；2026-12-05 T-837：+5（review.* 五个）；2026-12-08：-5（Agent 自沉淀下线：state.candidate.* 两个、method_changes.* 两个、assets.working_copy.read）；对话内初始化工具下线：onboarding.* 四个
  assert.deepEqual([...ids].sort(), Object.keys(SERVICE_TOOL_CLASSIFICATION).sort());
  assert.ok(ids.has("assets.version.commit"));
  assert.ok(ids.has("automation.create"));
  assert.ok(ids.has("research.web_read"));
  assert.ok(ids.has("spreadsheet.create"));
  const portfolio = TOOL_SPECS.find((spec) => spec.id === "portfolio.apply_changes")!;
  assert.ok(z.object(portfolio.inputSchema).safeParse({}).success === false);
});

test("unclassified custom tool is rejected even for interactive context", async () => {
  const calls: unknown[] = [];
  const custom = { id: "future.unsafe", description: "", inputSchema: {} } as const;
  const [tool] = createInProcessToolset({ specs: [custom], callServiceTool: fakeCall(calls as never) });
  assert.ok(tool, "the unclassified custom spec must still produce its tool object");
  const result = await tool.execute({}, baseContext);
  assert.equal((result as { error: string }).error, "scope_denied");
  assert.equal(calls.length, 0);
});

test("tool summaries contain sizes only, never raw input or output", () => {
  const token = "super-secret-token";
  const summary = summarizeToolCall("assets.version.commit", { base64: token }, { token });
  assert.equal(summary.toolName, "assets.version.commit");
  assert.equal("base64" in summary, false);
  assert.equal(JSON.stringify(summary).includes(token), false);
});

test("Mastra map is constructed through the official createTool binding", async () => {
  const created: Array<Record<string, unknown>> = [];
  const tools = await createMastraToolMap(baseContext, {
    Agent: class {
      // 与 MastraAgentLike 对齐的占位 Agent：本用例只验证 createTool 绑定，永不调用 stream。
      stream(): never { throw new Error("not used"); }
    },
    createTool: (options) => { created.push(options); return options; },
  });
  assert.equal(Object.keys(tools).length, 70);
  assert.equal(created.length, 70);
  const firstCreated = created[0];
  assert.ok(firstCreated, "createTool must be called for the registry");
  assert.equal(firstCreated.id, "file.parse");
  assert.ok(!Object.keys(tools).includes("market_watch.snapshot"), "retired snapshot tool must stay unregistered");
});

test("Mastra execution abortSignal reaches the in-process service context", async () => {
  const created: Array<Record<string, unknown>> = [];
  let seenContext: { userId?: string; abortSignal?: AbortSignal } | undefined;
  const tools = await createMastraToolMap(baseContext, {
    Agent: class {
      // 与 MastraAgentLike 对齐的占位 Agent：本用例只验证 createTool 绑定，永不调用 stream。
      stream(): never { throw new Error("not used"); }
    },
    createTool: (options) => { created.push(options); return options; },
  }, {
    callServiceTool: async (_name, _input, context) => {
      seenContext = context as { userId?: string; abortSignal?: AbortSignal };
      return { ok: true };
    },
  });
  const runGet = tools["backtest.run.get"] as {
    execute: (input: Record<string, unknown>, context?: { abortSignal?: AbortSignal }) => Promise<unknown>;
  };
  const controller = new AbortController();
  await runGet.execute({ runId: "brun_test", waitForTerminal: false }, { abortSignal: controller.signal });
  assert.equal(seenContext?.userId, baseContext.userId);
  assert.equal(seenContext?.abortSignal, controller.signal);
});
