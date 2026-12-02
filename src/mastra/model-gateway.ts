/**
 * Configurable OpenAI-compatible model boundary.
 *
 * This module resolves a Mastra model descriptor. For DeepSeek models it must
 * resolve a real language model instance instead of a bare config object:
 * Mastra's OpenAICompatibleConfig only consumes id/url/apiKey/headers and its
 * model router rebuilds the provider without any custom `fetch`, so transport
 * guards attached to a config object never execute (T-600 production proof:
 * 0fce96a shipped a config-level guard and the reasoning_content 400s kept
 * recurring on 10-22/10-23). Instances with `specificationVersion` are adopted
 * by Mastra as-is, guard included.
 */

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { createDeepseekReasoningCompatFetch } from "./deepseek-reasoning-compat.js";

export interface MastraModelConfig {
  /** Mastra provider/model id, for example `gateway/gpt-5.6-luna`. */
  id: string;
  /** OpenAI-compatible `/v1` base URL. */
  url: string;
  /** Kept as a string for Mastra's provider config; empty means unconfigured. */
  apiKey: string;
}

/**
 * A language model instance Mastra adopts directly (specificationVersion +
 * doStream/doGenerate), carrying the descriptor fields our own callers read
 * (run-turn reads `.id` for provider namespacing).
 */
export interface MastraGuardedChatModel {
  specificationVersion: string;
  doGenerate: (options: unknown) => PromiseLike<unknown>;
  doStream: (options: unknown) => PromiseLike<unknown>;
  modelId: string;
  id: string;
  url: string;
  apiKey: string;
  [key: string]: unknown;
}

export interface ModelGatewayOptions {
  baseUrl?: string;
  apiKey?: string;
  defaultModel?: string;
  provider?: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam: delegate transport under the DeepSeek wire guard. */
  fetch?: typeof fetch;
}

export interface MastraModelGateway {
  readonly defaultModel: string;
  resolve(model?: string): MastraModelConfig | MastraGuardedChatModel;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => typeof value === "string" && value.trim().length > 0)?.trim();
}

/** Build an injectable gateway resolver from explicit values or environment. */
export function createModelGateway(options: ModelGatewayOptions = {}): MastraModelGateway {
  const env = options.env ?? process.env;
  const baseUrl = firstNonEmpty(
    options.baseUrl,
    env.MASTRA_GATEWAY_BASE_URL,
    env.GATEWAY_BASE_URL,
    env.OPENAI_BASE_URL,
  ) ?? "";
  const apiKey = firstNonEmpty(
    options.apiKey,
    env.MASTRA_GATEWAY_API_KEY,
    env.GATEWAY_API_KEY,
    env.OPENAI_API_KEY,
  ) ?? "";
  const defaultModel = firstNonEmpty(
    options.defaultModel,
    env.MASTRA_DEFAULT_MODEL,
    env.LLM_DEFAULT_MODEL,
  ) ?? "deepseek-flash"; // GLM 临时停用（2026-12-03）：默认值不得落在被禁模型上
  const provider = firstNonEmpty(
    options.provider,
    env.MASTRA_GATEWAY_PROVIDER,
  ) ?? "gateway";

  return {
    defaultModel,
    resolve(model = defaultModel): MastraModelConfig | MastraGuardedChatModel {
      const modelName = model.trim();
      if (!modelName) throw new Error("MASTRA_MODEL_CONFIG_INVALID: model must not be empty");
      const descriptor: MastraModelConfig = { id: `${provider}/${modelName}`, url: baseUrl, apiKey };
      // T-600 治本（2026-10-24）：DeepSeek 的 reasoning_content wire 契约必须在
      // 真实 transport 上强制——挂在配置对象上的 fetch 会被 Mastra model router
      // 丢弃（0fce96a 的生产实证），所以这里直接构造带守卫的模型实例。无 baseUrl
      // （未配置网关）时退回纯描述符，保持原解析语义。
      if (baseUrl && modelName.toLowerCase().includes("deepseek")) {
        const chatModel = createOpenAICompatible({
          name: provider,
          apiKey,
          baseURL: baseUrl,
          fetch: createDeepseekReasoningCompatFetch(options.fetch ?? globalThis.fetch.bind(globalThis)),
        }).chatModel(modelName);
        return Object.assign(chatModel, descriptor) as unknown as MastraGuardedChatModel;
      }
      return descriptor;
    },
  };
}

/** Descriptive alias for callers that want to emphasize the boundary. */
export const resolveModelGateway = createModelGateway;

/** Resolve one model descriptor without creating an agent. */
export function resolveModelConfig(
  modelOrOptions?: string | ModelGatewayOptions,
  env: NodeJS.ProcessEnv = process.env,
): MastraModelConfig | MastraGuardedChatModel {
  const options = typeof modelOrOptions === "string"
    ? { defaultModel: modelOrOptions, env }
    : { ...(modelOrOptions ?? {}), env: modelOrOptions?.env ?? env };
  return createModelGateway(options).resolve(options.defaultModel);
}

/** GPT 系列（gpt-* 前缀）判定，用于思考深度等家族级默认行为。 */
export function isGptSeriesModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith("gpt-");
}

/**
 * GPT 系列默认思考深度（owner 2026-08-26）：默认 high，无 UI 入口；
 * 可用 MASTRA_GPT_REASONING_EFFORT 环境变量临时覆盖（none/minimal/low/medium/high/xhigh/max）。
 */
export function gptReasoningEffort(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.MASTRA_GPT_REASONING_EFFORT?.trim();
  return raw || "high";
}

/** GLM-5.3 系列（glm-5.3* 前缀）判定。官方不支持关闭思考，只有档位可调。 */
export function isGlmSeriesModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith("glm-5.3");
}

/**
 * GLM-5.3 系列默认思考档位（owner 2026-08-27）：官方档位 low/high/max，
 * glm-5.3 默认 max（深度推理，重负载下思考量约为输入的 1.5-2 倍，超出
 * 自动化单次尝试窗口）；owner 裁决统一调至 high（中等思考）。
 * 可用 MASTRA_GLM_REASONING_EFFORT 环境变量临时覆盖。
 */
export function glmReasoningEffort(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.MASTRA_GLM_REASONING_EFFORT?.trim();
  return raw || "high";
}
