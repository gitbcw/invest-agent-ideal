/**
 * T-826 回测测试夹具。
 *
 *   - 临时库 / 项目 / Agent / 策略，以及带真实 run-basis 的工具上下文（provenance 所需）；
 *   - 一个进程内的真实 MCP 服务（Streamable HTTP）：四个 QSSE 工具接到内存假引擎上。
 *     Invest 的回测客户端经真实 MCP 线协议访问它，所以测试覆盖的是“出站请求形状 +
 *     响应解析 + 错误通道”这条真链路，而不是代码里的 mock。假引擎记录收到的每个
 *     原始请求，用来断言 Invest 没有把私有字段或运行参数混进协议。
 */
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod/v4";
import type { ServiceToolContext } from "../../src/mcp/service-tools/context.js";

export const PROJECT_ID = "invest-agent";

/** 这两个夹具函数直接执行插入语句；类型取自真实的数据库模块，手写的窄类型会和真实签名对不上。 */
export type SqlModule = Pick<typeof import("../../src/db/index.js"), "sqlite">;

/** 每个测试文件一个临时根：所有 env 必须在导入任何服务模块之前设好。 */
export function prepareTempRoot(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.NODE_ENV = "test";
  process.env.DB_PATH = path.join(root, "test.db");
  process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
  process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
  process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
  process.env.INVEST_AGENT_SANDBOX_SECRET_FILE = path.join(root, ".sandbox-secret");
  mkdirSync(path.join(root, "workspaces"), { recursive: true });
  return root;
}

export function cleanupTempRoot(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

export interface TestScope {
  userId: string;
  projectId: string;
  instanceId: string;
  conversationId: string;
}

/** 建项目 + Agent，并登记一次 run-basis，返回带 provenance 的工具上下文。 */
export async function createContext(scope: TestScope, options: { withProvenance?: boolean; key?: string } = {}) {
  const db = await import("../../src/db/index.js");
  const agents = await import("../../src/services/agent-space/agents.js");
  const { assembleAndRecordRunBasis } = await import("../../src/services/agent-space/assembly.js");
  const { registerTestProject } = await import("./mastra-project.js");
  await registerTestProject(scope);
  const agent = agents.createAgent({
    scope, name: `助手 ${scope.userId}`, actor: `user:${scope.userId}`, idempotencyKey: `agent:${scope.userId}`,
  });
  // 同一用户再建会话时 createAgent 幂等返回已激活的 Agent，active->active 会被状态机拒绝
  if (agent.status !== "active") {
    agents.setAgentStatus(scope, agent.agent_id, "active", `user:${scope.userId}`);   // 只有激活的 Agent 才能组装 run basis
  }
  seedConversation(db, scope);   // 会话入口的 run basis 会校验会话归属，必须先有会话
  const basisKey = `conversation:${scope.conversationId}:message:${options.key ?? "m1"}`;
  assembleAndRecordRunBasis({ scope, agentId: agent.agent_id, entryKind: "conversation", basisKey, conversationId: scope.conversationId, actor: "test" });
  return {
    userId: scope.userId,
    projectId: scope.projectId,
    instanceId: scope.instanceId,
    conversationId: scope.conversationId,
    traceId: `trace-${options.key ?? "m1"}`,
    ...(options.withProvenance === false ? {} : { actualModel: "test-model-a", modelSource: "user-selection", runBasisKey: basisKey }),
  };
}

export async function createStrategy(tools: unknown, context: ServiceToolContext, name: string, text: string) {
  // strategy.create 返回的 strategy 是 StrategyCard：当前版本字段名为 currentVersionId。
  const created = await (tools as { callServiceTool: typeof import("../../src/mcp/service-tools-core.js").callServiceTool }).callServiceTool("strategy.create", { name, text }, context) as {
    ok: boolean; strategy: { strategyId: string; currentVersionId: string | null };
  };
  if (!created.ok) throw new Error(`strategy.create failed: ${JSON.stringify(created)}`);
  const { strategyId, currentVersionId } = created.strategy;
  if (!currentVersionId) throw new Error(`strategy.create left the strategy without an adopted version: ${JSON.stringify(created)}`);
  return { strategyId, versionId: currentVersionId };
}

export function seedConversation(db: SqlModule, scope: TestScope): void {
  const now = new Date().toISOString();
  db.sqlite.prepare(`
    INSERT OR IGNORE INTO conversation_sessions
      (conversation_id, user_id, project_id, instance_id, assistant_id, channel, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'web', 'Backtest', ?, ?)
  `).run(scope.conversationId, scope.userId, scope.projectId, scope.instanceId, scope.instanceId, now, now);
}

export function addUserConfirmation(db: SqlModule, scope: TestScope, messageId: string, content: string): void {
  db.sqlite.prepare(`
    INSERT INTO conversation_messages
      (message_id, conversation_id, user_id, project_id, instance_id, assistant_id, channel, role, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'web', 'user', ?, ?)
  `).run(messageId, scope.conversationId, scope.userId, scope.projectId, scope.instanceId, scope.instanceId, content, new Date(Date.now() + 1_000).toISOString());
}

// ===== 进程内 MCP 服务：QSSE 四工具的假引擎 =====

export type FakeQsseMode = "default" | "clean" | "blocked" | "crash";

export interface FakeQsseRun {
  run_id: string;
  status: "queued" | "preflighting" | "running" | "succeeded" | "degraded" | "blocked" | "failed";
  replay_of_run_id: string | null;
  snapshot_id: string | null;
  financial_hash: string | null;
  error: { code: string; detail: string } | null;
  replay_check: unknown;
  request: Record<string, unknown>;
  created_at: string;
  finished_at: string | null;
}

const looseRequest = {
  definition: z.object({}).passthrough(),
  protocol: z.object({}).passthrough(),
  start_date: z.string().nullable().optional(),
  end_date: z.string().nullable().optional(),
  trading_days: z.number().nullable().optional(),
  benchmark: z.string().nullable().optional(),
  data_policy: z.object({}).passthrough().optional(),
  judgments: z.array(z.unknown()).optional(),
};

export class FakeQsseEngine {
  runs = new Map<string, FakeQsseRun>();
  /** 每个工具收到的原始请求（已由 zod 解析），用于断言出站形状。 */
  calls: Array<{ tool: string; input: Record<string, unknown> }> = [];
  mode: FakeQsseMode = "default";
  /** run 工具创建运行后，隔多久进入终态（毫秒）。 */
  settleDelayMs = 40;
  /** 额外准入近似，用来验证“新近似仍需确认、旧许可不覆盖新语义”。 */
  extraDegradations: string[] = [];
  /** 命中协议表达式片段时模拟 QSSE 的 INVALID_EXPRESSION。 */
  invalidExpressionMarker?: string;
  private counter = 0;

  register(server: McpServer): void {
    const wrap = (tool: string, input: unknown) => {
      this.calls.push({ tool, input: input as Record<string, unknown> });
    };
    server.registerTool(
      "quant_strategy_backtest_preflight",
      { description: "fake preflight", inputSchema: looseRequest },
      async (input) => {
        wrap("preflight", input);
        return ok(this.preflight(input as Record<string, unknown>));
      },
    );
    server.registerTool(
      "quant_strategy_backtest_run",
      {
        description: "fake run",
        inputSchema: {
          client_request_id: z.string().min(1),
          replay_of_run_id: z.string().optional(),
          definition: z.object({}).passthrough().optional(),
          protocol: z.object({}).passthrough().optional(),
          start_date: z.string().nullable().optional(),
          end_date: z.string().nullable().optional(),
          trading_days: z.number().nullable().optional(),
          benchmark: z.string().nullable().optional(),
          data_policy: z.object({}).passthrough().optional(),
          judgments: z.array(z.unknown()).optional(),
          account: z.object({}).passthrough().optional(),
        },
      },
      async (input) => {
        wrap("run", input);
        if (this.mode === "crash") {
          return error({ ok: false, error: "NOT_INITIALIZED", detail: "数据池未就绪", retryable: true, suggestion: "稍后重试" });
        }
        return ok(this.run(input as Record<string, unknown>));
      },
    );
    server.registerTool("quant_strategy_backtest_status", { inputSchema: { run_id: z.string() } }, async (input) => {
      wrap("status", input);
      const run = this.runs.get(input.run_id);
      if (!run) return error({ ok: false, error: "NOT_FOUND", detail: `运行 ${input.run_id} 不存在`, retryable: false, suggestion: "确认 run_id" });
      return ok(this.view(run));
    });
    server.registerTool(
      "quant_strategy_backtest_result",
      { inputSchema: { run_id: z.string(), section: z.string().optional(), offset: z.number().optional(), limit: z.number().optional() } },
      async (input) => {
        wrap("result", input);
        const run = this.runs.get(input.run_id);
        if (!run) return error({ ok: false, error: "NOT_FOUND", detail: "运行不存在", retryable: false });
        return ok(this.section(run, input.section ?? "summary", input.offset ?? 0, input.limit ?? 100));
      },
    );
  }

  preflight(input: Record<string, unknown>): Record<string, unknown> {
    if (this.invalidExpressionMarker && JSON.stringify(input.protocol).includes(this.invalidExpressionMarker)) {
      return { status: "blocked", issues: [{ code: "INVALID_EXPRESSION", severity: "blocking", detail: "表达式不可执行" }], degradations_required: [], window: null };
    }
    if (this.mode === "blocked") {
      return { status: "blocked", issues: [{ code: "INSUFFICIENT_HISTORY", severity: "blocking", detail: "数据池只有 60 个交易日" }], degradations_required: [], window: null };
    }
    const policy = (input.data_policy ?? {}) as { mode?: string; allow?: string[] };
    // 与真实引擎同口径：协议保留涨跌停约束（缺省或给了阈值）就只能近似判定；显式 null 才是不约束
    const execution = ((input.protocol as Record<string, unknown> | undefined)?.execution ?? {}) as { limit_threshold?: number | null };
    const required = [...(execution.limit_threshold !== null ? ["approximate_limit"] : []), ...this.extraDegradations];
    const allowed = new Set(policy.mode === "allow_degraded" ? policy.allow ?? [] : []);
    const missing = required.filter((code) => !allowed.has(code));
    if (this.mode === "default" && missing.length > 0) {
      return {
        status: "blocked",
        issues: [
          ...missing.map((code) => ({ code, severity: "degrading", detail: `近似：${code}`, remedy: "接入完整数据" })),
          { code: "DEGRADATION_NOT_ALLOWED", severity: "blocking", detail: "当前 data_policy 未允许全部近似" },
        ],
        degradations_required: missing,
        window: { trading_days: input.trading_days ?? 60 },
      };
    }
    if (this.mode === "default" && required.length > 0) {
      return {
        status: "degraded",
        issues: required.map((code) => ({ code, severity: "degrading", detail: `近似：${code}`, remedy: "接入完整数据" })),
        degradations_required: [],
        window: { trading_days: input.trading_days ?? 60 },
      };
    }
    return { status: "ready", issues: [], degradations_required: [], window: { trading_days: input.trading_days ?? 60, start_date: input.start_date ?? "2024-03-26", end_date: input.end_date ?? "2024-06-17" } };
  }

  run(input: Record<string, unknown>): Record<string, unknown> {
    this.counter += 1;
    const runId = `sbr_${createHash("sha256").update(`${this.counter}:${String(input.client_request_id)}`).digest("hex").slice(0, 24)}`;
    const replayOf = typeof input.replay_of_run_id === "string" ? this.runs.get(input.replay_of_run_id) : undefined;
    const run: FakeQsseRun = {
      run_id: runId,
      status: "running",
      replay_of_run_id: typeof input.replay_of_run_id === "string" ? input.replay_of_run_id : null,
      snapshot_id: replayOf?.snapshot_id ?? `sbs_${runId.slice(4)}`,
      financial_hash: null,
      error: null,
      replay_check: null,
      request: input,
      created_at: new Date().toISOString(),
      finished_at: null,
    };
    this.runs.set(runId, run);
    setTimeout(() => this.settle(run), this.settleDelayMs);
    return { run: this.view(run), duplicate: false };
  }

  private settle(run: FakeQsseRun): void {
    const policy = (run.request.data_policy ?? {}) as { mode?: string };
    const replayOf = run.replay_of_run_id ? this.runs.get(run.replay_of_run_id) : null;
    run.status = this.mode === "default" ? "degraded" : "succeeded";
    if (this.mode === "default" && policy.mode !== "allow_degraded") {
      run.status = "blocked";
      run.error = { code: "DEGRADATION_NOT_ALLOWED", detail: "当前 data_policy 是 strict" };
    } else {
      run.financial_hash = replayOf?.financial_hash
        ?? createHash("sha256").update(JSON.stringify(canonical(run.request))).digest("hex");
      if (replayOf) run.replay_check = { source_run_id: replayOf.run_id, source_financial_hash: replayOf.financial_hash, replay_financial_hash: run.financial_hash, matches_source: true };
    }
    run.finished_at = new Date().toISOString();
  }

  view(run: FakeQsseRun): Record<string, unknown> {
    return {
      run_id: run.run_id, status: run.status, replay_of_run_id: run.replay_of_run_id, snapshot_id: run.snapshot_id,
      protocol_hash: null, window: null, financial_hash: run.financial_hash, error: run.error, replay_check: run.replay_check,
      preflight: null, created_at: run.created_at, finished_at: run.finished_at,
    };
  }

  section(run: FakeQsseRun, section: string, offset: number, limit: number): Record<string, unknown> {
    const summary = {
      status: run.status, reason: run.error, total_return: 0.1234, annual_return: 0.9, sharpe: 2.31, max_drawdown: -0.084,
      trade_win_rate: 0.5, daily_win_rate: 0.51,
      closed_trade_count: 2, open_trade_count: 1, order_stats: { intent: 3, filled: 2, partial: 1 }, degradations: this.mode === "default" ? ["approximate_limit"] : [],
      window: { start_date: "2024-03-26", end_date: "2024-06-17", trading_days: 60 }, financial_hash: run.financial_hash, benchmark: null,
    };
    const lists: Record<string, unknown[]> = {
      orders: [
        { date: "2024-03-26", signal_date: "2024-03-25", symbol: "SH600001", side: "buy", intent_amount: 25000, status: "filled", deal_amount: 25000, cost: 750 },
        { date: "2024-03-26", signal_date: "2024-03-25", symbol: "SH600002", side: "buy", intent_amount: 16600, status: "partial", deal_amount: 16500, cost: 747 },
        { date: "2024-03-27", signal_date: "2024-03-26", symbol: "SH600001", side: "sell", intent_amount: 100, status: "filled", deal_amount: 100, cost: 5 },
      ],
      fills: [{ fill_id: "f000001", date: "2024-03-26", symbol: "SH600001", side: "buy", amount: 25000, price: 20, value: 500000, cost: 750 }],
      nav: [{ date: "2024-03-26", account_value: 998503, cash: 503, nav: 0.998503 }],
      positions: [{ date: "2024-03-26", symbol: "SH600001", amount: 25000, price: 20, value: 500000, weight: 0.5, stale_price: false }],
      closed_trades: [{ trade_id: "t00001", symbol: "SH600001", open_date: "2024-03-26", close_date: "2024-04-10", net_pnl: -374566.25, lot_count: 2, lots: [{ buy_date: "2024-03-26", sell_date: "2024-03-27", amount: 100, net_pnl: -8 }] }],
      open_trades: [{ symbol: "SH600002", open_date: "2024-03-26", amount: 16500, realized_pnl: 0 }],
      judgments: Array.isArray(run.request.judgments) ? run.request.judgments : [],
    };
    if (section in lists) {
      const items = lists[section] as unknown[];
      const end = offset + limit;
      return { section, offset, limit, total: items.length, has_more: end < items.length, items: items.slice(offset, end) };
    }
    if (section === "summary") return { section, data: summary };
    if (section === "data_quality") return { section, data: { status: run.status, degradations: this.mode === "default" ? [{ code: "approximate_limit", impact: "近似", remedy: "接入真实涨跌停价" }] : [], signal_coverage: { signal_days: 60 } } };
    if (section === "protocol") return { section, data: { definition: run.request.definition, protocol: run.request.protocol, account: run.request.account ?? {} } };
    if (section === "preflight") return { section, data: this.preflight(run.request) };
    return { section, items: [], total: 0, offset, limit, has_more: false };
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function ok(payload: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], structuredContent: payload, isError: false };
}

function error(payload: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], structuredContent: payload, isError: true };
}

/** 在回环临时端口上启动真实 MCP 服务，并把 env 指向它（Invest 的回测客户端按 env 找 qsse-qlib）。 */
export async function startFakeQsse(engine: FakeQsseEngine): Promise<{ url: string; token: string; close: () => Promise<void> }> {
  const token = `test-${Date.now()}`;
  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== "POST") {
        res.writeHead(req.method === "DELETE" ? 200 : 405).end();
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const mcp = new McpServer({ name: "fake-qsse", version: "0.0.0" });
      engine.register(mcp);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
      } catch (error) {
        // 处理函数里的异常没有人接住，会让测试进程直接退出；回 500，让用例因断言失败而暴露问题。
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const url = `http://127.0.0.1:${address.port}/mcp`;
  process.env.INVEST_AGENT_MCP_QSSE_ENABLED = "true";
  process.env.QSSE_MCP_URL = url;
  process.env.QSSE_MCP_TOKEN = token;
  return {
    url,
    token,
    close: async () => {
      delete process.env.INVEST_AGENT_MCP_QSSE_ENABLED;
      delete process.env.QSSE_MCP_URL;
      delete process.env.QSSE_MCP_TOKEN;
      // 先断开 keep-alive 连接：否则 server.close 会一直等空闲连接超时才回调
      await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
    },
  };
}

/** 轮询直到运行到终态（Invest 侧 runner 异步收尾）。 */
export async function waitForTerminal(tools: { callServiceTool: typeof import("../../src/mcp/service-tools-core.js").callServiceTool }, context: ServiceToolContext, runId: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await tools.callServiceTool("backtest.run.get", { runId }, context) as { run: { status: string } };
    if (["succeeded", "degraded", "blocked", "failed", "interrupted"].includes(result.run.status)) return result.run;
    if (Date.now() > deadline) throw new Error(`run ${runId} not terminal: ${result.run.status}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
