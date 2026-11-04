/**
 * DeepSeek 思考模式 reasoning_content 回传兼容（2026-09-18 生产事故）。
 *
 * DeepSeek 对携带 tools 的请求要求所有历史 assistant 都回传 reasoning_content，
 * 包括没有工具调用的文本轮。AI SDK 只在 reasoning 文本非空时序列化该字段；
 * ToolCallFilter 删除旧工具调用后留下的文本 assistant 也需要覆盖（T-640）。
 *
 * processLLMRequest 与最终 HTTP fetch 两层都只补缺失/空字段，已有思考内容保留。
 * 占位文本为非空单空格；改写只作用于出站请求，持久化消息/审计不受影响。
 */

const PLACEHOLDER_REASONING_TEXT = " ";

interface PromptPart {
  type?: unknown;
  text?: unknown;
  [key: string]: unknown;
}

interface PromptMessage {
  role?: unknown;
  content?: unknown;
  [key: string]: unknown;
}

/** 钩子的 model 参数可能是 undefined/字符串/描述符对象/数组，防御性提取可识别文本。 */
function modelIdentifier(model: unknown): string {
  if (model == null) return "";
  if (typeof model === "string") return model;
  if (Array.isArray(model)) return model.map((entry) => modelIdentifier(entry)).join(" ");
  if (typeof model === "object") {
    const record = model as Record<string, unknown>;
    for (const key of ["id", "modelId", "name"]) {
      const value = record[key];
      if (typeof value === "string") return value;
    }
    if ("model" in record) return modelIdentifier(record.model);
  }
  return "";
}

export function isDeepseekModel(model: unknown): boolean {
  return modelIdentifier(model).toLowerCase().includes("deepseek");
}

function isUsableReasoningText(text: unknown): boolean {
  return typeof text === "string" && text.trim().length > 0;
}

/**
 * 给缺有效思考文本的 assistant 消息补占位 reasoning part。DeepSeek 在携带 tools
 * 的请求中要求所有历史 assistant 都回传该字段，包括 ToolCallFilter 删除工具调用后
 * 留下的纯文本消息（T-640）。无需改写时返回 undefined，保持引用相等。
 */
export function ensureDeepseekReasoningPlaceholders(prompt: unknown): unknown[] | undefined {
  if (!Array.isArray(prompt)) return undefined;
  let mutated = false;
  const next = prompt.map((message) => {
    if (message === null || typeof message !== "object") return message;
    const { role, content } = message as PromptMessage;
    if (role !== "assistant" || !Array.isArray(content)) return message;
    const parts = content as PromptPart[];
    const reasoningIndexes = parts
      .map((part, index) => (part?.type === "reasoning" ? index : -1))
      .filter((index) => index >= 0);
    if (reasoningIndexes.some((index) => isUsableReasoningText(parts[index]?.text))) return message;
    mutated = true;
    if (reasoningIndexes.length > 0) {
      const patched = [...parts];
      const first = reasoningIndexes[0];
      patched[first] = { ...patched[first], text: PLACEHOLDER_REASONING_TEXT };
      return { ...message, content: patched };
    }
    return { ...message, content: [{ type: "reasoning", text: PLACEHOLDER_REASONING_TEXT }, ...parts] };
  });
  return mutated ? next : undefined;
}

interface DeepseekWireMessage {
  role?: unknown;
  tool_calls?: unknown;
  reasoning_content?: unknown;
  [key: string]: unknown;
}

interface DeepseekWireBody {
  model?: unknown;
  messages?: unknown;
  tools?: unknown;
  [key: string]: unknown;
}

/**
 * HTTP 出站前的最后一道兼容门。携带 tools 时覆盖所有 assistant；无 tools 时
 * 仅维持带 tool_calls 的历史兼容。已有 reasoning_content 与非 DeepSeek 请求不改写。
 */
export function ensureDeepseekReasoningContentOnWire(body: unknown): DeepseekWireBody | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const request = body as DeepseekWireBody;
  if (typeof request.model !== "string" || !request.model.toLowerCase().includes("deepseek")) return undefined;
  if (!Array.isArray(request.messages)) return undefined;
  const hasTools = Array.isArray(request.tools) && request.tools.length > 0;

  let mutated = false;
  const messages = request.messages.map((message) => {
    if (message === null || typeof message !== "object" || Array.isArray(message)) return message;
    const wire = message as DeepseekWireMessage;
    const hasToolCalls = Array.isArray(wire.tool_calls) && wire.tool_calls.length > 0;
    if (wire.role !== "assistant" || (!hasTools && !hasToolCalls)) return message;
    if (typeof wire.reasoning_content === "string" && wire.reasoning_content.length > 0) return message;
    mutated = true;
    return { ...wire, reasoning_content: PLACEHOLDER_REASONING_TEXT };
  });
  return mutated ? { ...request, messages } : undefined;
}

function rewriteJsonBody(body: BodyInit | null | undefined): BodyInit | null | undefined {
  if (typeof body !== "string") return body;
  try {
    const parsed = JSON.parse(body) as unknown;
    const patched = ensureDeepseekReasoningContentOnWire(parsed);
    return patched ? JSON.stringify(patched) : body;
  } catch {
    return body;
  }
}

/** Build a fetch-compatible last-mile guard without logging or retaining request bodies. */
export function createDeepseekReasoningCompatFetch(delegate: typeof fetch = globalThis.fetch.bind(globalThis)): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.body !== undefined) {
      const body = rewriteJsonBody(init.body);
      return delegate(input, body === init.body ? init : { ...init, body });
    }
    if (input instanceof Request && input.method !== "GET" && input.method !== "HEAD") {
      const raw = await input.clone().text();
      const body = rewriteJsonBody(raw);
      if (body !== raw) {
        const headers = new Headers(input.headers);
        headers.delete("content-length");
        return delegate(new Request(input, { headers, body }));
      }
    }
    return delegate(input, init);
  }) as typeof fetch;
}

/** 挂在 agent inputProcessors 上；非 deepseek 模型零改写。 */
export class DeepseekReasoningCompatProcessor {
  readonly id = "deepseek-reasoning-compat";
  readonly name = "Deepseek Reasoning Compat";

  processLLMRequest(args: { prompt?: unknown; model?: unknown }): { prompt: unknown[] } | undefined {
    if (!isDeepseekModel(args.model)) return undefined;
    const patched = ensureDeepseekReasoningPlaceholders(args.prompt);
    return patched ? { prompt: patched } : undefined;
  }
}
