import { logger } from "../lib/logger.js";
import { buildExternalRegistrations, isExternalRegistrationActivated } from "../mcp/external-mcp-registrations.js";
import { validateRegistration, type McpServerRegistration } from "../mcp/mcp-registry.js";
import { readDisabledMcpServerOverrideIds } from "../services/mcp-control-plane.js";
import { recordObservedExternalToolCall } from "../services/external-mcp-observer.js";
import { maybeOffloadToolResult } from "./tool-result-offload.js";
import { toolResultBudgetChars } from "./tool-result-budget.js";
import { withLenientInputValidation } from "./lenient-tool-input.js";

export interface ResolvedExternalMcp {
  id: string;
  url: string;
  headers: Record<string, string>;
  sessionKinds: readonly string[];
  /** 只许服务层调用、不对模型暴露的工具（来自注册项声明）。 */
  serviceOnlyTools?: readonly string[];
}

/**
 * W4（docs/open-work-items.md）：行情/数据源 MCP 的连接韧性。
 *
 * 回放实测（2026-08-17）：此前每轮对话新建一次 MCP 连接、用完即断，
 * market-data-tool 的 3s 连接抖动会直接判死整轮。本模块改为：
 * - 进程级共享连接（按 sessionKind + server 集合缓存），调用方的 disconnect 变为 no-op；
 * - 连接建立带 3 次指数退避重试（500ms/1.5s/4s）；
 * - 全部重试失败时降级返回空 toolsets 并告警——轮次继续（Agent 以
 *   「数据不可用」作答），而不是整轮失败；
 * - 连接超过 TTL 后择机换新（新旧蓝绿：新连接建成前不断旧的）。
 */

const CONNECT_ATTEMPTS = 3;
const CONNECT_BACKOFF_MS = [500, 1_500, 4_000];
const CONNECTION_TTL_MS = 10 * 60 * 1000;

interface SharedConnection {
  toolsets: Record<string, unknown>;
  disconnect: () => Promise<void>;
  connectedAt: number;
}

// 键含 server 集合:启停覆盖改变 server 集合后不得复用按旧集合建成的连接。
const connections = new Map<string, SharedConnection>();
const inflight = new Map<string, Promise<SharedConnection | null>>();

function connectionKey(sessionKind: string, servers: ResolvedExternalMcp[]): string {
  return `${sessionKind}|${servers.map((server) => server.id).join(",")}`;
}

/**
 * 求值当前 env 下应装配的外部 MCP。
 *
 * 有效启停 = env 基线 (activateIf 激活且凭据齐全) 叠加 DB 覆盖。覆盖只能禁用 env 激活的
 * server,与控制面"覆盖只作用于已注册 server"一致:env 未激活的 server 不会因覆盖被启用。
 * 每个注册项在装配前再过一次 validateRegistration (与注册时同一校验),不通过则不装配。
 */
export function listActivatedExternalMcps(
  env: NodeJS.ProcessEnv = process.env,
  registrations: readonly McpServerRegistration[] = buildExternalRegistrations(),
): ResolvedExternalMcp[] {
  const resolved: ResolvedExternalMcp[] = [];
  const disabledByOverride = readDisabledMcpServerOverrideIds();
  for (const registration of registrations) {
    if (!isExternalRegistrationActivated(registration, env) || registration.transport.kind !== "http") continue;
    const validationError = validateRegistration(registration);
    if (validationError) {
      logger.warn(`外部 MCP 注册项未通过校验,本次不装配: ${registration.id}: ${validationError}`);
      continue;
    }
    if (disabledByOverride.has(registration.id)) continue;
    const url = registration.transport.url.replace(/^<env:([A-Za-z_][A-Za-z0-9_]*)>$/, (_, name: string) => env[name] ?? "").trim();
    if (!url || (registration.transport.requiredEnvRefs ?? []).some((name) => !env[name]?.trim())) continue;
    const headers: Record<string, string> = {};
    for (const header of registration.transport.headers ?? []) {
      const value = env[header.envRef]?.trim();
      if (value) headers[header.name] = `${header.prefix ?? ""}${value}`;
    }
    resolved.push({
      id: registration.id, url, headers, sessionKinds: registration.sessionKinds,
      ...(registration.serviceOnlyTools?.length ? { serviceOnlyTools: registration.serviceOnlyTools } : {}),
    });
  }
  return resolved;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectWithRetry(servers: ResolvedExternalMcp[]): Promise<SharedConnection | null> {
  const { MCPClient } = await import("@mastra/mcp");
  let lastError: unknown;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    const client = new MCPClient({
      id: `invest-agent-mastra-${servers.map((server) => server.id).join("+")}-${Date.now()}`,
      servers: Object.fromEntries(servers.map((server) => [server.id, {
        url: new URL(server.url),
        requestInit: { headers: server.headers },
      }])),
      timeout: 30_000,
    });
    try {
      const toolsets = await client.listToolsets();
      return { toolsets: toolsets as Record<string, unknown>, disconnect: () => client.disconnect(), connectedAt: Date.now() };
    } catch (error) {
      lastError = error;
      if (attempt < CONNECT_ATTEMPTS) {
        const backoff = CONNECT_BACKOFF_MS[Math.min(attempt - 1, CONNECT_BACKOFF_MS.length - 1)];
        logger.warn(`外部 MCP 连接失败（第 ${attempt}/${CONNECT_ATTEMPTS} 次，${backoff}ms 后重试）: ${(error as Error).message}`);
        await sleep(backoff);
      }
    }
  }
  logger.error(`外部 MCP 连接在 ${CONNECT_ATTEMPTS} 次重试后仍失败，本轮降级为无数据源工具: ${(lastError as Error)?.message ?? lastError}`);
  return null;
}

async function ensureConnection(sessionKind: string, servers: ResolvedExternalMcp[]): Promise<SharedConnection | null> {
  const key = connectionKey(sessionKind, servers);
  const cached = connections.get(key);
  if (cached && Date.now() - cached.connectedAt < CONNECTION_TTL_MS) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = (async () => {
    const next = await connectWithRetry(servers);
    if (next) {
      connections.set(key, next);
      // 同一 sessionKind 下按旧 server 集合建成的连接一并退役，避免被禁用的 server 连接残留。
      for (const [staleKey, stale] of connections) {
        if (staleKey === key || !staleKey.startsWith(`${sessionKind}|`)) continue;
        connections.delete(staleKey);
        await stale.disconnect().catch(() => undefined);
      }
      return next;
    }
    // 新连接失败：旧的仍在 TTL 外也继续用（聊胜于无），没有旧的才真正降级。
    return connections.get(key) ?? null;
  })().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

export async function resolveExternalMastraToolsets(
  sessionKind: "interactive" | "scheduled-read" | "scheduled-screen",
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ toolsets: Record<string, unknown>; disconnect: () => Promise<void> }> {
  const servers = listActivatedExternalMcps(env).filter((server) => server.sessionKinds.includes(sessionKind));
  if (servers.length === 0) return { toolsets: {}, disconnect: async () => undefined };
  const shared = await ensureConnection(sessionKind, servers);
  if (!shared) return { toolsets: {}, disconnect: async () => undefined };
  // 共享连接：调用方的 disconnect 是 no-op，连接生命周期归本模块管理。
  return { toolsets: hideServiceOnlyTools(shared.toolsets, servers), disconnect: async () => undefined };
}

/**
 * 服务专用工具不对模型暴露（注册项 serviceOnlyTools）。无论两段式发现开或关都在这里过滤：
 * 发现关掉时外部工具全量下发，目录与调度壳也只看得到过滤后的集合。
 */
export function hideServiceOnlyTools(toolsets: Record<string, unknown>, servers: Array<{ id: string; serviceOnlyTools?: readonly string[] }>): Record<string, unknown> {
  const hidden = new Map(servers.filter((server) => server.serviceOnlyTools?.length).map((server) => [server.id, server.serviceOnlyTools as readonly string[]]));
  if (hidden.size === 0) return toolsets;
  const result: Record<string, unknown> = {};
  for (const [serverId, toolset] of Object.entries(toolsets)) {
    const names = hidden.get(serverId);
    if (!names || !toolset || typeof toolset !== "object") {
      result[serverId] = toolset;
      continue;
    }
    const container = toolset as { tools?: Record<string, unknown> };
    const hasContainer = Boolean(container.tools && typeof container.tools === "object");
    const tools = hasContainer ? container.tools as Record<string, unknown> : toolset as Record<string, unknown>;
    const kept = Object.fromEntries(Object.entries(tools).filter(([name]) => !names.includes(name)));
    result[serverId] = hasContainer ? { ...(toolset as Record<string, unknown>), tools: kept } : kept;
  }
  return result;
}

/** Test hook: clear shared connections. */
export function __resetExternalMcpConnectionsForTest(): void {
  for (const connection of connections.values()) void connection.disconnect().catch(() => undefined);
  connections.clear();
  inflight.clear();
}

export interface ExternalToolCallObserverScope {
  userId: string;
  projectId: string;
  instanceId: string;
  conversationId?: string;
  runId?: string;
}

/**
 * Wrap every tool in the shared toolsets with a `external_mcp_tool_calls`
 * recorder. The old HTTP-observer path died with the ACP runtime; this
 * restores the audit evidence at the W4 shared-connection choke point.
 * Recording failures must never affect the tool call itself.
 */
export function withExternalToolCallObserver(
  toolsets: Record<string, unknown>,
  scope: ExternalToolCallObserverScope,
): Record<string, unknown> {
  const wrapped: Record<string, unknown> = {};
  for (const [serverId, toolset] of Object.entries(toolsets)) {
    wrapped[serverId] = wrapObservableToolset(String(serverId), toolset, scope);
  }
  return wrapped;
}

function serializedLength(value: unknown): number | undefined {
  try {
    return JSON.stringify(value)?.length;
  } catch {
    return undefined;
  }
}

function isToolLike(tool: unknown): tool is { execute: (...args: unknown[]) => Promise<unknown> } {
  return Boolean(tool) && typeof tool === "object" && typeof (tool as { execute?: unknown }).execute === "function";
}

/**
 * `MCPClient.listToolsets()` returns Record<serverId, Record<toolName, Tool>>;
 * a legacy `{ tools: {...} }` shape is still tolerated. Tool copies keep the
 * original prototype so instanceof checks survive.
 */
function wrapObservableToolset(serverId: string, toolset: unknown, scope: ExternalToolCallObserverScope): unknown {
  if (!toolset || typeof toolset !== "object") return toolset;
  const container = toolset as { tools?: unknown };
  const tools = container.tools && typeof container.tools === "object" ? container.tools : toolset;
  const wrappedTools: Record<string, unknown> = {};
  let wrappedAny = false;
  for (const [toolName, tool] of Object.entries(tools as Record<string, unknown>)) {
    if (isToolLike(tool)) {
      wrappedTools[toolName] = wrapObservableTool(serverId, String(toolName), tool, scope);
      wrappedAny = true;
    } else {
      wrappedTools[toolName] = tool;
    }
  }
  if (!wrappedAny) return toolset;
  if (tools === toolset) return wrappedTools;
  return { ...(toolset as Record<string, unknown>), tools: wrappedTools };
}

function wrapObservableTool(
  serverId: string,
  toolName: string,
  tool: { execute: (...args: unknown[]) => Promise<unknown> } & object,
  scope: ExternalToolCallObserverScope,
): unknown {
  const originalExecute = tool.execute;
  const wrappedExecute = async function (...args: unknown[]) {
    const startedAt = Date.now();
    let status: "completed" | "failed" = "completed";
    let errorClass: string | undefined;
    let outputChars: number | undefined;
    try {
      const result = await originalExecute.apply(tool, args);
      outputChars = serializedLength(result);
      // 审计先记全量体积，再改写超阈值结果为「预览 + result_ref」（2026-10-09
      // owner 裁决：截断升级为预览+引用；全量进 toolresult 暂存库供分片复读）。
      return maybeOffloadToolResult(result, scope, serverId, toolName, toolResultBudgetChars());
    } catch (error) {
      status = "failed";
      errorClass = error instanceof Error ? error.name : typeof error;
      if (error instanceof Error && /timeout|timed out|-32001/i.test(error.message)) {
        throw new Error(`${serverId}.${toolName} 本次请求超时，不代表数据不存在。批量请求请拆为小批次或单标的，保持同一日期、单位及指标回看窗口；至多再尝试两次。仍失败则标记该项超时/未知，不得写成条件不成立。`);
      }
      throw error;
    } finally {
      try {
        void recordObservedExternalToolCall({
          scope,
          serverId,
          toolName,
          status,
          elapsedMs: Date.now() - startedAt,
          inputChars: serializedLength(args[0]),
          outputChars,
          errorClass,
        }).catch(() => undefined);
      } catch {
        // Observability must not break the tool call.
      }
    }
  };
  const copy = Object.create(Object.getPrototypeOf(tool), Object.getOwnPropertyDescriptors(tool)) as Record<string, unknown>;
  Object.defineProperty(copy, "execute", { value: wrappedExecute, writable: true, configurable: true, enumerable: true });
  // 宽容入参矫正（2026-09-11）：Mastra 核心在 execute 之前按 inputSchema 校验，
  // 兜底档模型的字符串化参数在这一层就被拒——observer 包装碰不到。这里对
  // inputSchema 的标准 validate 再包一层：严格校验失败时按 schema 自带
  // jsonSchema 引导还原类型重校验，仅在整体通过时采用。
  if (copy.inputSchema && typeof copy.inputSchema === "object") {
    try {
      Object.defineProperty(copy, "inputSchema", {
        value: withLenientInputValidation(copy.inputSchema as object),
        writable: true,
        configurable: true,
        enumerable: true,
      });
    } catch {
      // Coercion is best-effort; the original schema stays in place.
    }
  }
  return copy;
}
