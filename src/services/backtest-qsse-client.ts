/**
 * Invest → QSSE 的完整回测客户端：经已激活的 qsse-qlib HTTP MCP 调四个服务专用工具。
 *
 * 这四个工具不对模型暴露（见 QSSE_SERVICE_ONLY_TOOLS 与 external-mcp 的过滤）：
 * scope、确认、provenance 与审计都在 Invest 的 backtest.* 服务工具里强制，
 * 模型不能绕过它们直连 QSSE。
 *
 * 契约与 QSSE 的 quant_strategy_backtest_* 工具一致：
 *   preflight/run/status/result 都返回 {ok, ...}；业务终态 blocked/failed 是正常结果，
 *   只有 isError 的错误体才在这里转成 BacktestError 抛出。
 */
import { listActivatedExternalMcps } from "../mastra/external-mcp.js";
import { recordObservedExternalToolCall, type ExternalMcpObserverScope } from "./external-mcp-observer.js";
import { QSSE_RUN_ID_PATTERN, type QsseSectionName } from "./backtest-contract.js";
import { BacktestError } from "./backtest-errors.js";

export const QSSE_BACKTEST_TOOLS = {
  preflight: "quant_strategy_backtest_preflight",
  run: "quant_strategy_backtest_run",
  status: "quant_strategy_backtest_status",
  result: "quant_strategy_backtest_result",
} as const;

/** 与 QSSE 的 BacktestRequest 同形：definition、protocol 是必填对象，其余可选。 */
export interface QsseBacktestBaseRequest extends Record<string, unknown> {
  definition: Record<string, unknown>;
  protocol: Record<string, unknown>;
  start_date?: string;
  end_date?: string;
  trading_days?: number;
  /** 缺省=QSSE 默认基准；null=明确不用基准。 */
  benchmark?: string | null;
  data_policy: Record<string, unknown>;
  judgments: Array<Record<string, unknown>>;
  account?: Record<string, unknown>;
}

/** 提交运行；重放时只有 client_request_id 与 replay_of_run_id 两个字段。 */
export interface QsseBacktestRunRequest extends Record<string, unknown> {
  client_request_id: string;
  replay_of_run_id?: string;
  definition?: Record<string, unknown>;
  protocol?: Record<string, unknown>;
  start_date?: string;
  end_date?: string;
  trading_days?: number;
  benchmark?: string | null;
  data_policy?: Record<string, unknown>;
  judgments?: Array<Record<string, unknown>>;
  account?: Record<string, unknown>;
}

export interface BacktestQsseClient {
  preflight(request: QsseBacktestBaseRequest): Promise<Record<string, unknown>>;
  run(request: QsseBacktestRunRequest): Promise<Record<string, unknown>>;
  status(runId: string): Promise<Record<string, unknown>>;
  result(runId: string, section?: QsseSectionName, offset?: number, limit?: number): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

type ToolLike = { execute: (input: Record<string, unknown>) => Promise<unknown> };

export function createBacktestQsseClient(
  scope: ExternalMcpObserverScope,
  env: NodeJS.ProcessEnv = process.env,
): BacktestQsseClient {
  return new McpBacktestQsseClient(scope, env);
}

class McpBacktestQsseClient implements BacktestQsseClient {
  private clientPromise: Promise<{ client: { disconnect: () => Promise<void> }; tools: Record<string, ToolLike> }> | null = null;

  constructor(private readonly scope: ExternalMcpObserverScope, private readonly env: NodeJS.ProcessEnv) {}

  async preflight(request: QsseBacktestBaseRequest) {
    return this.call(QSSE_BACKTEST_TOOLS.preflight, compactRequest(request));
  }

  async run(request: QsseBacktestRunRequest) {
    return this.call(QSSE_BACKTEST_TOOLS.run, compactRequest(request));
  }

  async status(runId: string) {
    return this.call(QSSE_BACKTEST_TOOLS.status, { run_id: requireQsseRunId(runId) });
  }
  async result(runId: string, section: QsseSectionName = "summary", offset = 0, limit = 500) {
    return this.call(QSSE_BACKTEST_TOOLS.result, {
      run_id: requireQsseRunId(runId),
      section,
      offset: Math.max(0, Math.floor(offset)),
      limit: Math.max(1, Math.min(1000, Math.floor(limit))),
    });
  }

  async close() {
    if (!this.clientPromise) return;
    const resolved = await this.clientPromise.catch(() => null);
    await resolved?.client.disconnect().catch(() => undefined);
  }

  private async call(toolName: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const startedAt = Date.now();
    let outputChars: number | undefined;
    let status: "completed" | "failed" = "completed";
    let errorClass: string | undefined;
    try {
      const { tools } = await this.connect();
      const tool = tools[toolName];
      if (!tool) {
        throw new BacktestError("BACKTEST_QSSE_CONTRACT_UNAVAILABLE", `QSSE tool is not registered: ${toolName}`);
      }
      const raw = await tool.execute(input);
      outputChars = safeSize(raw);
      const result = unwrapMcpResult(raw);
      if (result.isError === true || result.ok === false) {
        throw toBacktestError(result);
      }
      return result;
    } catch (error) {
      status = "failed";
      errorClass = error instanceof BacktestError ? error.code : error instanceof Error ? error.name : typeof error;
      throw error;
    } finally {
      await recordObservedExternalToolCall({
        scope: this.scope,
        serverId: "qsse-qlib",
        toolName,
        status,
        elapsedMs: Date.now() - startedAt,
        inputChars: safeSize(input),
        outputChars,
        errorClass,
      }).catch(() => undefined);
    }
  }

  private async connect() {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const server = listActivatedExternalMcps(this.env).find((item) => item.id === "qsse-qlib");
        if (!server) {
          throw new BacktestError(
            "BACKTEST_QSSE_UNAVAILABLE",
            "QSSE 完整回测 MCP 未配置或未启用；需要 INVEST_AGENT_MCP_QSSE_ENABLED=true、QSSE_MCP_URL 和 QSSE_MCP_TOKEN",
          );
        }
        const { MCPClient } = await import("@mastra/mcp");
        const client = new MCPClient({
          id: `invest-backtest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          servers: { "qsse-qlib": { url: new URL(server.url), requestInit: { headers: server.headers } } },
          timeout: 60_000,
        });
        try {
          const toolsets = await client.listToolsets() as Record<string, unknown>;
          const toolset = toolsets["qsse-qlib"] as Record<string, unknown> | { tools?: Record<string, unknown> } | undefined;
          const tools = (toolset && "tools" in toolset && toolset.tools ? toolset.tools : toolset) as Record<string, ToolLike> | undefined;
          if (!tools) throw new BacktestError("BACKTEST_QSSE_UNAVAILABLE", "QSSE MCP returned no toolset");
          return { client, tools };
        } catch (error) {
          await client.disconnect().catch(() => undefined);
          throw error;
        }
      })();
    }
    try {
      return await this.clientPromise;
    } catch (error) {
      this.clientPromise = null;
      if (error instanceof BacktestError) throw error;
      throw new BacktestError("BACKTEST_QSSE_UNAVAILABLE", `QSSE MCP connection failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** QSSE 错误体 → BacktestError：服务不可达归一类，业务拒绝保留原错误码与建议。 */
function toBacktestError(result: Record<string, unknown>): BacktestError {
  const code = typeof result.error === "string" ? result.error : "UNKNOWN";
  const detail = typeof result.detail === "string" ? result.detail : "";
  const suggestion = typeof result.suggestion === "string" ? result.suggestion : "";
  if (code === "NOT_INITIALIZED" || code === "INTERNAL" || code === "UNKNOWN") {
    return new BacktestError("BACKTEST_QSSE_UNAVAILABLE", `QSSE 暂不可用（${code}）：${detail}${suggestion ? `；${suggestion}` : ""}`, result);
  }
  return new BacktestError("BACKTEST_QSSE_REJECTED", `QSSE 拒绝了请求（${code}）：${detail}${suggestion ? `；${suggestion}` : ""}`, result);
}

function compactRequest<T extends Record<string, unknown>>(request: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));
}

function requireQsseRunId(runId: string): string {
  const normalized = runId.trim();
  if (!normalized || !QSSE_RUN_ID_PATTERN.test(normalized)) {
    throw new BacktestError("BACKTEST_QSSE_RUN_ID_REQUIRED", "QSSE run_id 必须是 sbr_ 开头的 24 位十六进制运行号");
  }
  return normalized;
}

function unwrapMcpResult(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      return unwrapMcpResult(JSON.parse(raw));
    } catch {
      throw new BacktestError("BACKTEST_QSSE_RESPONSE_INVALID", "QSSE returned non-JSON text");
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BacktestError("BACKTEST_QSSE_RESPONSE_INVALID", "QSSE returned an empty or non-object result");
  }
  const record = raw as Record<string, unknown>;
  if (record.structuredContent && typeof record.structuredContent === "object" && !Array.isArray(record.structuredContent)) {
    return unwrapMcpResult(record.structuredContent);
  }
  if (Array.isArray(record.content)) {
    const text = record.content.find((item) => item && typeof item === "object" && (item as { type?: unknown }).type === "text") as { text?: unknown } | undefined;
    if (typeof text?.text === "string") {
      try {
        const parsed = JSON.parse(text.text) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return { ...unwrapMcpResult(parsed), ...(record.isError === true ? { isError: true } : {}) };
        }
      } catch {
        if (record.isError === true) return { isError: true, error: "UNKNOWN", detail: text.text };
      }
    }
  }
  return record;
}

function safeSize(value: unknown): number | undefined {
  try {
    return JSON.stringify(value)?.length;
  } catch {
    return undefined;
  }
}
