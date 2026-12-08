/**
 * 工具结果体积预算：外部 MCP 的大结果会整体抬高之后所有 agent 步骤的上下文，
 * 本处理器在每次模型调用前把超预算的 tool-result 改写为压缩摘要。
 *
 * 选 processLLMRequest 钩子：只改发给模型的本次调用内容，不落任何存储——
 * external_mcp_tool_calls 审计、trace、落库拿到的仍是完整结果。
 * 阈值 TOOL_RESULT_BUDGET_CHARS 默认 20,000 字符（≈1 万 token），0 关闭截断。
 *
 * 超限改写必须保持 {type:"text"|"json", value} 的 typed 形态：@mastra/core 的
 * openai 兼容序列化器只认 typed output，纯字符串 output 的 tool 消息会被整体丢弃。
 * 非超限结果一律原样透传。
 */

export const DEFAULT_TOOL_RESULT_BUDGET_CHARS = 20_000;

type LlmPrompt = { system?: unknown; messages: Array<{ role: string; content: unknown }> };

/** Processor 形态（duck-typed：字段名与 @mastra/core/processors 的 Processor 对齐，
 * 不 import 框架类型——CJS 输出下 ESM type-only import 需要 resolution-mode）。 */
interface ToolResultBudgetProcessor {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  processLLMRequest(args: { prompt: unknown }): { prompt?: unknown } | undefined;
}

const TRUNCATION_NOTICE = "工具结果超过上下文预算，未展示数据（不是数据源缺失）。禁止依据截断数据判断全量覆盖或形成全窗口结论。请用更小的 limit 或更少标的重新查询；保留指标预热窗口，不可只缩短回看期。";

function compactStructuredResult(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (!value || typeof value !== "object" || !Array.isArray(value.rows)) return {};
    const rows = value.rows as unknown[];
    return { returned_rows: rows.length };
  } catch {
    return {};
  }
}

export function toolResultBudgetChars(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number.parseInt(env.TOOL_RESULT_BUDGET_CHARS ?? "", 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TOOL_RESULT_BUDGET_CHARS;
}

/** 序列化 tool-result 的 output 值；文本直取，结构化值 JSON 化。 */
function serializeOutput(output: unknown): string | null {
  if (typeof output === "string") return output;
  if (output && typeof output === "object") {
    const record = output as { type?: string; text?: unknown; value?: unknown };
    // prompt 层自然形态 {type:"text", value}：直取 value，不双重编码。
    if (record.type === "text" && typeof record.value === "string") return record.value;
    if (record.type === "text" && typeof record.text === "string") return record.text;
    if (record.value !== undefined) {
      try {
        return JSON.stringify(record.value);
      } catch {
        return null;
      }
    }
    try {
      return JSON.stringify(output);
    } catch {
      return null;
    }
  }
  try {
    const serialized = JSON.stringify(output);
    return typeof serialized === "string" ? serialized : null;
  } catch {
    return null;
  }
}

/**
 * 纯函数核心：对 LLM prompt 中超过预算的 tool-result 输出做截断改写。
 * 非超限结果（含结构化 output）原样返回同一引用——Mastra 序列化器原生处理
 * typed 形态，任何「统一字符串化」都会导致 wire content 丢失（见文件头注）。
 */
export function applyToolResultBudget(prompt: LlmPrompt, budgetChars: number): LlmPrompt {
  let anyChanged = false;
  const messages = prompt.messages.map((message) => {
    if (message.role !== "tool" || !Array.isArray(message.content)) return message;
    let messageChanged = false;
    const content = message.content.map((part) => {
      if (!part || typeof part !== "object") return part;
      const record = part as { type?: string; output?: unknown };
      if (record.type !== "tool-result") return part;
      const text = serializeOutput(record.output);
      if (text === null) return part;
      if (budgetChars <= 0 || text.length <= budgetChars) return part;
      messageChanged = true;
      anyChanged = true;
      const compact = JSON.stringify({ status: "requires_smaller_query", data_truncated_for_context: true,
        original_chars: text.length, rows_visible_to_model: 0, ...compactStructuredResult(text), instruction: TRUNCATION_NOTICE });
      // 2026-10-18 事故修复：超限改写必须保持 typed 形态。output 为纯字符串时
      // 序列化器 switch 无匹配分支，tool 消息 content 被整体丢弃——DeepSeek 400、
      // GLM 盲读（10-11 与 10-18 两次事故同根因，网关实测 {type:"text",value} 通过）。
      return {
        ...record,
        output: { type: "text", value: compact },
      };
    });
    return messageChanged ? { ...message, content } : message;
  });
  return anyChanged ? { ...prompt, messages } : prompt;
}

/** 组装 processor；prompt 形态不符（messages 缺失/非数组）时原样放行。 */
export function createToolResultBudgetProcessor(env: NodeJS.ProcessEnv = process.env): ToolResultBudgetProcessor {
  const budget = toolResultBudgetChars(env);
  const isRewritable = (value: unknown): value is LlmPrompt =>
    Boolean(value) && typeof value === "object" && Array.isArray((value as LlmPrompt).messages);
  return {
    id: "tool-result-budget",
    name: "tool-result-budget",
    description: `Truncate tool-result outputs beyond ${budget} chars before each model call (model-facing only).`,
    processLLMRequest: (args) => {
      // Mastra's LanguageModelV2Prompt is an array, not a messages envelope.
      if (Array.isArray(args.prompt)) {
        const envelope = { messages: args.prompt };
        const rewritten = applyToolResultBudget(envelope, budget);
        return rewritten === envelope ? undefined : { prompt: rewritten.messages };
      }
      if (!isRewritable(args.prompt)) return undefined;
      const rewritten = applyToolResultBudget(args.prompt, budget);
      return rewritten === args.prompt ? undefined : { prompt: rewritten };
    },
  };
}
