import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { z } from "zod";

import {
  DeepseekReasoningCompatProcessor,
  ensureDeepseekReasoningPlaceholders,
  isDeepseekModel,
} from "../src/mastra/deepseek-reasoning-compat.js";
import { createModelGateway } from "../src/mastra/model-gateway.js";
import { runMastraTurn } from "../src/mastra/run-turn.js";

/**
 * 回归背景：2026-09-18 生产事故（111 daily-review 19:00 失败，2026-09-15 mg 同源）。
 * DeepSeek 网关对流式请求要求：历史 assistant 消息带 tool_calls 时必须携带
 * reasoning_content 字段（空串可过），字段缺失 → 400。序列化层只在 reasoning 文本
 * 非空时输出该字段，故占位必须是非空白文本。
 */
const toolCallPart = { type: "tool-call", toolCallId: "call_00", toolName: "get_price", input: {} };

/** assistant 消息的 content 既可以是 parts 数组，也可以是纯文本等非数组值。 */
function assistantMessage(content: unknown) {
  return { role: "assistant", content };
}

test("isDeepseekModel matches gateway descriptor, string, object and array forms", () => {
  assert.equal(isDeepseekModel("gateway/deepseek-flash"), true);
  assert.equal(isDeepseekModel({ id: "gateway/deepseek-flash" }), true);
  assert.equal(isDeepseekModel({ modelId: "deepseek-flash", url: "https://x" }), true);
  assert.equal(isDeepseekModel([{ model: { modelId: "deepseek-flash" } }]), true);
  assert.equal(isDeepseekModel("gateway/glm-5.3-flash"), false);
  assert.equal(isDeepseekModel({ id: "gateway/qwen3.8-flash" }), false);
  assert.equal(isDeepseekModel(undefined), false);
  assert.equal(isDeepseekModel(() => "deepseek"), false);
});

test("tool-call assistant without reasoning part gains a placeholder that survives serialization", () => {
  const prompt = [
    { role: "system", content: "s" },
    { role: "user", content: "u" },
    assistantMessage([{ type: "text", text: "查询" }, toolCallPart]),
    { role: "tool", content: [{ type: "text", text: "1500" }] },
  ];
  const patched = ensureDeepseekReasoningPlaceholders(prompt);
  assert.ok(patched, "expected mutation");
  const asst = patched[2] as { content: Array<{ type: string; text?: string }> };
  const reasoning = asst.content.find((part) => part.type === "reasoning");
  assert.ok(reasoning, "placeholder reasoning part inserted");
  // 序列化条件是 reasoning.length > 0（非空即输出字段）；网关校验只查字段存在
  // （生产实验：空串/单空格/占位文本均 200）。占位符只需长度非零。
  assert.ok(typeof reasoning?.text === "string" && reasoning.text.length > 0, "placeholder text must be non-empty");
  // 非 assistant 消息与已有 parts 不被破坏。
  assert.equal(patched[0], prompt[0]);
  assert.equal(patched[1], prompt[1]);
});

test("tool-call assistant with empty-string reasoning part gets a non-empty placeholder text", () => {
  const prompt = [assistantMessage([{ type: "reasoning", text: "" }, toolCallPart])];
  const patched = ensureDeepseekReasoningPlaceholders(prompt);
  assert.ok(patched);
  const asst = patched[0] as { content: Array<{ type: string; text?: string }> };
  const reasoning = asst.content.filter((part) => part.type === "reasoning");
  assert.equal(reasoning.length, 1, "no duplicate part added");
  assert.ok((reasoning[0]?.text ?? "").length > 0, "empty reasoning text must be replaced with non-empty placeholder");
});

test("usable reasoning text and non-array content are left untouched", () => {
  const withReasoning = [assistantMessage([{ type: "reasoning", text: "思考中" }, toolCallPart])];
  assert.equal(ensureDeepseekReasoningPlaceholders(withReasoning), undefined);

  const stringContent = [assistantMessage("纯文本回答")];
  assert.equal(ensureDeepseekReasoningPlaceholders(stringContent), undefined);

  assert.equal(ensureDeepseekReasoningPlaceholders("not-an-array"), undefined);
});

test("text-only assistant left by history filtering gains a reasoning placeholder (T-640)", () => {
  const prompt = [assistantMessage([{ type: "text", text: "先读取数据" }])];
  const patched = ensureDeepseekReasoningPlaceholders(prompt);
  assert.ok(patched);
  const parts = (patched[0] as { content: Array<{ type: string; text?: string }> }).content;
  assert.equal(parts[0]?.type, "reasoning");
  assert.equal(parts[0]?.text, " ");
  assert.deepEqual(parts[1], { type: "text", text: "先读取数据" });
});

test("processor only rewrites prompts for deepseek models", () => {
  const processor = new DeepseekReasoningCompatProcessor();
  const prompt = [assistantMessage([toolCallPart])];

  const deepseekResult = processor.processLLMRequest({ prompt, model: { id: "gateway/deepseek-flash" } });
  assert.ok(deepseekResult?.prompt, "deepseek prompt rewritten");

  assert.equal(processor.processLLMRequest({ prompt, model: { id: "gateway/glm-5.3-flash" } }), undefined);
  assert.equal(processor.processLLMRequest({ prompt, model: undefined }), undefined);
});

test("original prompt objects are not mutated in place", () => {
  const original = assistantMessage([{ type: "text", text: "查询" }, toolCallPart]);
  const prompt = [original];
  const patched = ensureDeepseekReasoningPlaceholders(prompt);
  assert.ok(patched);
  assert.notEqual(patched[0], original, "assistant message replaced with a copy");
  assert.equal((original.content as unknown[]).length, 2, "original parts array untouched");
  assert.equal(prompt[0], original, "input array element identity preserved");
});

/**
 * 回归背景（T-600 治本，2026-10-24）：0fce96a 把守卫 fetch 挂在 gateway 返回的
 * 配置对象上，但 Mastra 的 OpenAICompatibleConfig 只消费 id/url/apiKey/headers，
 * model router 重建 provider 时丢弃 fetch —— 守卫在生产从未执行，10-22/10-23
 * 发布后同签名复发（dyk 简报/111 盯盘/111 日复盘三槽位连续两天准点失败）。
 * 治本断言：deepseek 解析结果必须是 Mastra 直接采用的语言模型实例
 * （specificationVersion + doStream/doGenerate），守卫在实例自己的 transport 上。
 */
test("deepseek resolve returns a language model instance carrying the guarded transport (T-600)", () => {
  const gateway = createModelGateway({
    baseUrl: "https://gateway.invalid/v1",
    apiKey: "test-key",
    provider: "gateway",
  });

  const deepseek = gateway.resolve("deepseek-flash") as unknown as Record<string, unknown>;
  assert.equal(typeof deepseek.specificationVersion, "string", "must be a language model instance Mastra adopts as-is");
  assert.equal(typeof deepseek.doStream, "function");
  assert.equal(typeof deepseek.doGenerate, "function");
  assert.equal(deepseek.id, "gateway/deepseek-flash", "descriptor fields stay readable for run-turn provider namespacing");

  const glm = gateway.resolve("glm-5.3-flash") as unknown as Record<string, unknown>;
  assert.equal(glm.specificationVersion, undefined, "non-deepseek models keep the plain config path unchanged");
  assert.equal(glm.id, "gateway/glm-5.3-flash");
});

test("deepseek instance patches reasoning_content on its own outbound wire body (T-600)", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const gateway = createModelGateway({
    baseUrl: "https://gateway.invalid/v1",
    apiKey: "test-key",
    provider: "gateway",
    fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });

  const model = gateway.resolve("deepseek-flash");
  assert.ok("doGenerate" in model, "deepseek must resolve to a language model instance, not a bare config (T-600)");
  await model.doGenerate({
    prompt: [
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", toolName: "probe", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "call-1", toolName: "probe", output: { ok: true } }] },
    ],
  });

  const messages = capturedBodies[0]?.messages as Array<Record<string, unknown>>;
  assert.ok(messages, "one outbound request must have been issued");
  const assistantWithToolCalls = messages.find(
    (message) => message.role === "assistant" && Array.isArray(message.tool_calls),
  );
  assert.ok(assistantWithToolCalls, "wire body contains the assistant tool_calls message");
  assert.equal(assistantWithToolCalls.reasoning_content, " ", "guard patched the exact message DeepSeek rejects");
});

test("deepseek tool-history filtering cannot emit an assistant without reasoning (T-640)", async () => {
  let requestCount = 0;
  let toolExecutions = 0;
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => { raw += chunk.toString(); });
    request.on("end", () => {
      const body = JSON.parse(raw) as { messages?: Array<Record<string, unknown>> };
      requestCount += 1;
      const invalid = body.messages?.find((message) =>
        message.role === "assistant"
        && !(typeof message.reasoning_content === "string" && message.reasoning_content.length > 0));
      if (invalid) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "The `reasoning_content` in the thinking mode must be passed back to the API." } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requestCount <= 7) {
        const textDelta = requestCount === 1 ? '"content":"working",' : "";
        response.write(`data: {"id":"local","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{${textDelta}"tool_calls":[{"index":0,"id":"call_${requestCount}","type":"function","function":{"name":"probe","arguments":"{}"}}]},"finish_reason":null}]}\n\n`);
        response.write('data: {"id":"local","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      } else {
        response.write('data: {"id":"local","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":null}]}\n\n');
        response.write('data: {"id":"local","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n');
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const result = await runMastraTurn({
      conversationId: `t640-filter-${Date.now()}`,
      text: "call the tool seven times, then finish",
      model: "deepseek-flash",
      timeoutMs: 5_000,
      maxSteps: 10,
    }, {
      gateway: { provider: "gateway", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "local-test-key" },
      agentOptions: {
        tools: {
          probe: {
            description: "Return a fixed successful probe result",
            inputSchema: z.object({}),
            execute: async () => { toolExecutions += 1; return { ok: true }; },
          },
        },
      },
    });
    assert.equal(result.text, "done");
    assert.equal(toolExecutions, 7);
    assert.equal(requestCount, 8, "the eighth request exercises the first filtered tool-history step");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
