/**
 * T-402 工具结果体积预算（context engineering 三层启用的第 1 层）。
 *
 * 背景（2026-08-28 生产实测）：外部 MCP 大结果工具（quant_screen_stocks 单发
 * 119,724 字符 ≈6 万 token）把之后所有 agent 步骤的上下文整体抬高——mg 8-27
 * 有轮 4 次调用烧 46.5 万 input。行业归类为 context engineering 的「工具结果
 * 累积」问题，Mastra 官方推荐处理器钩子实现（toModelOutput 仅覆盖自建工具，
 * 外部 MCP 工具走本处理器）。
 *
 * 选 processLLMRequest 钩子：只改发给模型的本次调用内容，不落任何存储——
 * external_mcp_tool_calls 审计、trace、落库拿到的仍是完整结果。
 * 阈值 TOOL_RESULT_BUDGET_CHARS 默认 20,000 字符（≈1 万 token），0 只关闭截断；
 * provider 要求的结构化 output 字符串化始终生效。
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
 * 纯函数核心：先把 LLM prompt 中的结构化 tool-result output 统一转为字符串，
 * 再对超过预算的结果做截断。
 * 返回新对象（浅拷贝被改的消息与 part），未超限时原样返回同一引用。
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
      const oversized = budgetChars > 0 && text.length > budgetChars;
      if (!oversized && typeof record.output === "string") return part;
      messageChanged = true;
      anyChanged = true;
      const output = oversized
        ? JSON.stringify({ status: "requires_smaller_query", data_truncated_for_context: true,
            original_chars: text.length, rows_visible_to_model: 0, ...compactStructuredResult(text), instruction: TRUNCATION_NOTICE })
        : text;
      // 2026-10-11 生产故障修复：LanguageModelV2 prompt 的 tool-result part
      // 要求 output 为字符串；此前写成 {type:"text",text} 对象会被 openai 兼容
      // 适配层原样塞进 content，GLM 网关拒绝（messages[N]: content should be a
      // string or a list）。该路径在首个超预算工具结果（assets.list 含文件夹
      // 与报告目录，~47k 字符）出现前从未被触发。
      return {
        ...record,
        output,
      };
    });
    return messageChanged ? { ...message, content } : message;
  });
  return anyChanged ? { ...prompt, messages } : prompt;
}

/** 组装 processor。形态异常（messages 缺失/非数组）一律 pass-through——
 * 截断是增强，绝不因 prompt 形态差异让整轮失败（F1a/F1b 故障演练教训）。 */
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
