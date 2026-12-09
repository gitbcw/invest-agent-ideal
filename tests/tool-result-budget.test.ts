import assert from "node:assert/strict";
import test from "node:test";

import {
  applyToolResultBudget,
  createToolResultBudgetProcessor,
  DEFAULT_TOOL_RESULT_BUDGET_CHARS,
  toolResultBudgetChars,
} from "../src/mastra/tool-result-budget.js";

function toolMessage(toolCallId: string, output: unknown) {
  return { role: "tool", content: [{ type: "tool-result", toolCallId, output }] };
}

test("real SDK array prompt blocks oversized MCP result without mutating stored history", () => {
  const value = { content: [{ type: "text", text: "x".repeat(134846) }] };
  const prompt = [toolMessage("mcp-real", { type: "json", value })];
  const processor = createToolResultBudgetProcessor({});
  const result = processor.processLLMRequest({ prompt }) as { prompt: typeof prompt };
  assert.ok(Array.isArray(result.prompt));
  // 2026-10-18 契约：超限改写保持 typed 形态——Mastra 序列化器只认
  // {type:"text"|"json", value}，纯字符串 output 会导致 tool 消息 content 丢失。
  const rewrittenMessage = result.prompt[0]; assert.ok(rewrittenMessage);
  const rewrittenPart = rewrittenMessage.content[0]; assert.ok(rewrittenPart);
  const rewritten = rewrittenPart.output as { type: string; value: string };
  assert.equal(rewritten.type, "text");
  const notice = JSON.parse(rewritten.value);
  assert.equal(notice.status, "requires_smaller_query");
  assert.equal(notice.rows_visible_to_model, 0);
  const originalPart = value.content[0]; assert.ok(originalPart);
  assert.equal(originalPart.text.length, 134846);
  assert.equal(processor.processLLMRequest({ prompt: result.prompt }), undefined);
  assert.equal(
    createToolResultBudgetProcessor({ TOOL_RESULT_BUDGET_CHARS: "0" }).processLLMRequest({ prompt }),
    undefined,
    "budget=0 disables the processor entirely (typed outputs are wire-safe natively)",
  );
});

test("budget switch: default 20k, env overrides, 0 disables truncation", () => {
  assert.equal(toolResultBudgetChars({}), DEFAULT_TOOL_RESULT_BUDGET_CHARS);
  assert.equal(toolResultBudgetChars({ TOOL_RESULT_BUDGET_CHARS: "5000" }), 5000);
  assert.equal(toolResultBudgetChars({ TOOL_RESULT_BUDGET_CHARS: "0" }), 0);
  assert.equal(toolResultBudgetChars({ TOOL_RESULT_BUDGET_CHARS: "not-a-number" }), DEFAULT_TOOL_RESULT_BUDGET_CHARS);
});

test("applyToolResultBudget truncates oversized tool results and keeps toolCallId", () => {
  const big = "数".repeat(30_000);
  const prompt = {
    messages: [
      { role: "user", content: [{ type: "text", text: "研究" }] },
      toolMessage("t1", { type: "text", value: big }),
    ],
  };
  const result = applyToolResultBudget(prompt, 20_000);
  assert.notEqual(result, prompt, "oversized prompt must be rewritten");
  const rewrittenMessage = result.messages[1]; assert.ok(rewrittenMessage);
  const part = (rewrittenMessage.content as Array<{ type: string; toolCallId?: string; output: unknown }>)[0]; assert.ok(part);
  assert.equal(part.toolCallId, "t1");
  // 2026-10-18 契约：改写目标是 {type:"text", value}——纯字符串 output 会被
  // 序列化器丢弃 content（DeepSeek 400 / GLM 盲读，10-11 与 10-18 两次事故）。
  const output = part.output as { type: string; value: string };
  assert.equal(output.type, "text");
  const out = output.value;
  assert.ok(out.length < 21_500, `truncated length ${out.length}`);
  assert.ok(out.includes("截断"), "truncation notice must be appended");
  assert.equal(JSON.parse(out).rows_visible_to_model, 0);
  // 原文长度按 value 直取计数，不双重编码（serializeOutput 读 .value 修正）。
  assert.equal(JSON.parse(out).original_chars, 30_000);
  assert.ok(!out.includes("数".repeat(100)), "partial rows must not masquerade as usable data");
});

test("applyToolResultBudget passes through in-budget and disabled prompts untouched", () => {
  const stringPrompt = { messages: [toolMessage("t1", "短结果")] };
  assert.equal(applyToolResultBudget(stringPrompt, 20_000), stringPrompt);
  const jsonPrompt = { messages: [toolMessage("t-json", { type: "json", value: { quote: 12.34 } })] };
  assert.equal(applyToolResultBudget(jsonPrompt, 20_000), jsonPrompt, "typed json output is wire-safe natively (2026-10-18 correction)");
  const bigPrompt = { messages: [toolMessage("t1", { type: "text", value: "x".repeat(50_000) })] };
  assert.equal(applyToolResultBudget(bigPrompt, 0), bigPrompt, "0 budget disables truncation and normalization");
});

test("applyToolResultBudget serializes json-value outputs for budgeting", () => {
  const rows = Array.from({ length: 5_000 }, (_, i) => ({ code: `60000${i}`, name: `股票${i}`, 涨跌幅: i % 10 }));
  const prompt = { messages: [toolMessage("t-json", { type: "json", value: { rows } })] };
  const result = applyToolResultBudget(prompt, 20_000);
  const rewrittenMessage = result.messages[0]; assert.ok(rewrittenMessage);
  const part = (rewrittenMessage.content as Array<{ output: { type: string; value: string } }>)[0]; assert.ok(part);
  assert.equal(part.output.type, "text");
  assert.ok(part.output.value.includes("截断"), "json output gets truncated as text");
});

test("sub-budget structured tool results pass through untouched (2026-10-18 correction)", () => {
  const prompt = {
    messages: [toolMessage("t-small-json", { type: "json", value: { quote: 12.34, source: "fixture" } })],
  };
  const result = applyToolResultBudget(prompt, 20_000);
  assert.equal(result, prompt, "the Mastra serializer handles typed outputs natively; stringifying them drops wire content");
});

test("structured row results retain coverage metadata instead of only a misleading head slice", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ({ date: `2026-09-${String((i % 30) + 1).padStart(2, "0")}`, symbol: `S${i}`, volume: i }));
  const prompt = { messages: [toolMessage("rows", { type: "text", text: JSON.stringify({ columns: ["date", "symbol", "volume"], rows, meta: { source: "mcp" } }) })] };
  const result = applyToolResultBudget(prompt, 2000);
  const rewrittenMessage = result.messages[0]; assert.ok(rewrittenMessage);
  const part = (rewrittenMessage.content as Array<{ output: { value: string } }>)[0]; assert.ok(part);
  const output = part.output;
  assert.match(output.value, /data_truncated_for_context/);
  assert.match(output.value, /returned_rows/);
  assert.match(output.value, /更小的 limit/);
});

test("processor returns rewritten prompt only when changed", () => {
  const processor = createToolResultBudgetProcessor({ TOOL_RESULT_BUDGET_CHARS: "100" });
  assert.equal(processor.id, "tool-result-budget");
  const small = { messages: [toolMessage("t1", "ok")] };
  assert.equal(processor.processLLMRequest?.({ prompt: small } as never), undefined);
  // 形态异常的 prompt 原样放行：截断是增强，不得让整轮失败。
  for (const malformed of [{ messages: "not-an-array" }, { foo: 1 }, null]) {
    assert.equal(processor.processLLMRequest?.({ prompt: malformed } as never), undefined, `malformed prompt must pass through: ${JSON.stringify(malformed)}`);
  }
  const huge = { messages: [toolMessage("t2", { type: "text", text: "y".repeat(500) })] };
  const outcome = processor.processLLMRequest?.({ prompt: huge } as never) as { prompt: typeof huge };
  assert.ok(outcome?.prompt, "oversized prompt is returned rewritten");
  const rewrittenMessage = outcome.prompt.messages[0]; assert.ok(rewrittenMessage);
  const rewrittenPart = (rewrittenMessage.content as Array<{ toolCallId: string }>)[0]; assert.ok(rewrittenPart);
  assert.equal(rewrittenPart.toolCallId, "t2");
});
