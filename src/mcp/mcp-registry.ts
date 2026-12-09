/**
 * MCP 注册表。
 *
 * 登记进程可接入的 MCP server 及其信任级别。内建 service-tools 以占位 transport 登记,
 * 供控制面展示;外部只读 MCP 按各自 activateIf 规则 (env 开关) 注册。
 *
 * 设计要点:
 *   - 注册项只存 secret 引用名 (envRefs / headerRefs),解析后的明文只进入
 *     传输请求或子进程,绝不进入 trace 或用户可见输出。
 *   - service-scoped 注册项必须由 invest-agent 拥有;external-readonly 注册项
 *     永不获得 service scope 环境引用 (DB_PATH / Workspace / sandbox secret 等),
 *     违者 validateRegistration 拒绝。
 *   - `<env:NAME>` 模板只做纯字符串替换,绝不调用 shell 或对命令替换求值。
 *     新增外部 server 只需声明注册项,核心逻辑不含 server-specific 分支。
 */

import { logger } from "../lib/logger.js";
import {
  buildExternalRegistrations,
  isExternalRegistrationActivated,
} from "./external-mcp-registrations.js";

// ─── 注册模型 ──────────────────────────────────────────────────────

/**
 * 传输类型为 http / sse / stdio。
 *
 * command / args / url 里的 `<env:VARIABLE_NAME>` 模板在解析时用同名环境变量的值
 * 做纯字符串替换，不触发 shell。
 * requiredEnvRefs 声明所有必须在解析时存在的引用名 (含模板里出现的变量),
 * 缺任一即该 server unavailable (fail closed, 仅跳过该 server)。
 * envRefs 声明要注入子进程环境的引用名 (envRefs ⊇ requiredEnvRefs 通常成立,
 * 但并非强制:启动专用值可不进 child env)。
 */
 type McpHttpHeaderRef = {
  name: string;
  envRef: string;
  prefix?: string;
};

 type McpTransport =
  | {
      kind: "stdio";
      command: string;
      args: string[];
      envRefs?: string[];
      requiredEnvRefs?: string[];
    }
  | {
      kind: "http";
      url: string;
      headerRefs?: string[];
      headers?: McpHttpHeaderRef[];
      requiredEnvRefs?: string[];
    };

 type McpTrustClass = "service-scoped" | "external-readonly";
 type McpOwner = "invest-agent" | "external";
 type McpSessionKind = "interactive" | "scheduled-read" | "scheduled-screen" | "evaluation";

/** 声明式激活规则；未声明 activateIf 的外部 server 不激活。 */
export type McpActivationRule = { kind: "env-any-of"; refs: string[] };

export interface McpServerRegistration {
  id: string;
  owner: McpOwner;
  enabled: boolean;
  trustClass: McpTrustClass;
  transport: McpTransport;
  versionPolicy?: { expected?: string; allowedRange?: string };
  sessionKinds: McpSessionKind[];
  /** 声明式激活规则 (仅对 external-readonly 有意义)，由 evaluateActivation 求值。 */
  activateIf?: McpActivationRule;
  /**
   * 只允许 Invest 服务层调用、不对模型暴露的工具名。这些工具的效果需要 scope、确认或
   * provenance 的强制（如完整回测只能经 backtest.* 服务工具发起），模型直连会绕过它们。
   * 运行时在工具集出口统一过滤；服务层用独立的客户端连接。
   */
  serviceOnlyTools?: readonly string[];
}

// ─── service-scoped 环境引用名 ────────────────────────────────────
//
// 这些引用名描述 service-scoped server 需要的 env 变量类别。
// external-readonly server 永远拿不到这一组引用 —— 它是 service 与外部 MCP
// 之间的安全边界。
//
// 区分两类:
//   - scope refs: 从 UserContext 派生,随用户/实例/任务变化
//   - passthrough refs: 从 process.env 读取,全局不变 (含凭据)
export const SERVICE_SCOPE_ENV_REFS = [
  // scope refs (从 UserContext 派生)
  "INVEST_AGENT_MCP_USER_ID",
  "INVEST_AGENT_MCP_INSTANCE_ID",
  "INVEST_AGENT_MCP_WORKSPACE_PATH",
  "INVEST_AGENT_MCP_CONVERSATION_ID",
  "INVEST_AGENT_MCP_ALLOWED_TOOLS",
  "INVEST_AGENT_MCP_EXPECTED_REVIEW_KIND",
  "INVEST_AGENT_MCP_EXPECTED_REVIEW_KEY",
  // passthrough refs (从 env 读 + projectRoot resolve)
  "INVEST_AGENT_PROJECT_ROOT",
  "DB_PATH",
  "WORKSPACE_ROOT",
  "WORKSPACE_TEMPLATE_PATH",
  "WORKSPACE_BACKEND",
  "RUNTIME_DATA_ROOT",
  "REVIEWS_ROOT",
  // 可选凭据透传 (passthrough, 仅 service-scoped)
  "INVEST_AGENT_SANDBOX_SECRET",
  "INVEST_AGENT_SANDBOX_SECRET_FILE",
  "TUSHARE_TOKEN",
  "TDX_MCP_API_KEY",
  "TDX_MCP_URL",
  "TDX_MCP_FUNDAMENTALS_TOOL",
  "EXTERNAL_WEB_SEARCH_SEARXNG_URL",
] as const;

/** external-readonly server 被禁止引用的 scope 名 (安全边界护栏)。 */
const FORBIDDEN_EXTERNAL_REFS = new Set<string>(SERVICE_SCOPE_ENV_REFS);

// ─── <env:NAME> 模板工具 ───────────────────────────────────────────

const ENV_TOKEN_RE = /<env:([A-Za-z_][A-Za-z0-9_]*)>/g;
// 仅用于在校验阶段报告"看起来像模板但 token 名非法"的情况
const MALFORMED_TOKEN_RE = /<env:([^>]*)>/g;

function isEnvVarName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/** 提取字符串中所有合法 `<env:NAME>` 引用的变量名 (去重)。 */
function extractEnvRefs(value: string): string[] {
  const refs = new Set<string>();
  let m: RegExpExecArray | null;
  ENV_TOKEN_RE.lastIndex = 0;
  while ((m = ENV_TOKEN_RE.exec(value)) !== null) {
    const [, name] = m;
    if (name === undefined) continue;
    refs.add(name);
  }
  return Array.from(refs);
}

/** 检测形如 `<env:...>` 但变量名非法的 token,返回首个非法原始片段。 */
function findMalformedEnvToken(value: string): string | null {
  let m: RegExpExecArray | null;
  MALFORMED_TOKEN_RE.lastIndex = 0;
  while ((m = MALFORMED_TOKEN_RE.exec(value)) !== null) {
    const [, raw = ""] = m;
    if (!isEnvVarName(raw)) return `<env:${raw}>`;
  }
  return null;
}

/**
 * 纯字符串替换 `<env:NAME>` → env[NAME] (env 中缺失或空串时替换为空串)。
 * 返回替换后的字符串。绝不调用 shell、绝不求值命令替换。
 */
function interpolateEnv(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(ENV_TOKEN_RE, (_, name: string) => env[name] ?? "");
}

// ─── 校验 ──────────────────────────────────────────────────────────

 class McpRegistryError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "McpRegistryError";
  }
}

export function validateRegistration(reg: McpServerRegistration): string | null {
  if (!reg.id || typeof reg.id !== "string") return "registration id is required";
  if (!/^[a-zA-Z0-9_.-]+$/.test(reg.id)) return `invalid registration id: ${reg.id}`;
  if (reg.trustClass === "service-scoped" && reg.owner !== "invest-agent") {
    return `service-scoped server must be owned by invest-agent: ${reg.id}`;
  }
  if (reg.trustClass === "external-readonly" && reg.owner === "invest-agent") {
    return `external-readonly server should not be owned by invest-agent: ${reg.id}`;
  }
  if (!Array.isArray(reg.sessionKinds) || reg.sessionKinds.length === 0) {
    return `sessionKinds must be non-empty: ${reg.id}`;
  }
  // 声明式激活规则校验: 仅支持已知 kind, refs 必须是合法 env 变量名。
  if (reg.activateIf) {
    if (reg.activateIf.kind !== "env-any-of") {
      return `unknown activateIf kind for ${reg.id}: ${String(reg.activateIf.kind)}`;
    }
    if (!Array.isArray(reg.activateIf.refs) || reg.activateIf.refs.length === 0) {
      return `activateIf.refs must be non-empty: ${reg.id}`;
    }
    for (const ref of reg.activateIf.refs) {
      if (!isEnvVarName(ref)) {
        return `invalid activateIf ref name for ${reg.id}: ${ref}`;
      }
    }
  }
  // transport 一致性
  if (reg.transport.kind === "stdio") {
    if (!reg.transport.command) return `stdio server missing command: ${reg.id}`;
    if (!Array.isArray(reg.transport.args)) return `stdio server missing args: ${reg.id}`;

    // 模板 token 校验 (仅 stdio)
    const { command, args, envRefs = [], requiredEnvRefs = [] } = reg.transport;

    // 1) 非法 token 名 (如 `<env:not a valid name>`)
    for (const candidate of [command, ...args]) {
      const malformed = findMalformedEnvToken(candidate);
      if (malformed) {
        return `invalid env token in transport for ${reg.id}: ${malformed}`;
      }
    }

    // 2) 所有模板里出现的变量必须声明在 requiredEnvRefs 里
    const templateRefs = new Set<string>();
    for (const candidate of [command, ...args]) {
      for (const ref of extractEnvRefs(candidate)) templateRefs.add(ref);
    }
    const declared = new Set(requiredEnvRefs);
    const undeclared = Array.from(templateRefs).filter((r) => !declared.has(r));
    if (undeclared.length) {
      return (
        `transport template references missing requiredEnvRefs for ${reg.id}: ${undeclared.join(", ")}`
      );
    }

    // 3) required/env refs 呻必须是合法变量名
    for (const ref of [...requiredEnvRefs, ...envRefs]) {
      if (!isEnvVarName(ref)) {
        return `invalid env reference name for ${reg.id}: ${ref}`;
      }
    }
  } else if (reg.transport.kind === "http") {
    if (!reg.transport.url) return `http server missing url: ${reg.id}`;
    const refs = [
      ...(reg.transport.headerRefs || []),
      ...(reg.transport.headers || []).map((header) => header.envRef),
      ...(reg.transport.requiredEnvRefs || []),
    ];
    for (const ref of refs) {
      if (!isEnvVarName(ref)) return `invalid env reference name for ${reg.id}: ${ref}`;
    }
    const malformed = findMalformedEnvToken(reg.transport.url);
    if (malformed) return `invalid env token in transport for ${reg.id}: ${malformed}`;
    const templateRefs = extractEnvRefs(reg.transport.url);
    const declared = new Set(reg.transport.requiredEnvRefs || []);
    const undeclared = templateRefs.filter((ref) => !declared.has(ref));
    if (undeclared.length) {
      return `transport template references missing requiredEnvRefs for ${reg.id}: ${undeclared.join(", ")}`;
    }
    const duplicateHeaders = new Set<string>();
    for (const header of reg.transport.headers || []) {
      if (!header.name || !header.envRef) return `http header ref is incomplete: ${reg.id}`;
      if (duplicateHeaders.has(header.name.toLowerCase())) {
        return `duplicate http header: ${reg.id} ${header.name}`;
      }
      duplicateHeaders.add(header.name.toLowerCase());
    }
  }
  // external-readonly 安全边界:不得引用 forbidden scope
  if (reg.trustClass === "external-readonly") {
    if (reg.transport.kind === "stdio") {
      const refs = [...(reg.transport.envRefs || []), ...(reg.transport.requiredEnvRefs || [])];
      const leaked = refs.filter((r) => FORBIDDEN_EXTERNAL_REFS.has(r));
      if (leaked.length) {
        return `external-readonly server ${reg.id} must not reference service scope env: ${leaked.join(", ")}`;
      }
    } else {
      const refs = [
        ...(reg.transport.headerRefs || []),
        ...(reg.transport.headers || []).map((header) => header.envRef),
        ...(reg.transport.requiredEnvRefs || []),
      ];
      const leaked = refs.filter((r) => FORBIDDEN_EXTERNAL_REFS.has(r));
      if (leaked.length) {
        return `external-readonly server ${reg.id} must not reference service scope env: ${leaked.join(", ")}`;
      }
    }
  }
  return null;
}

// ─── 注册表 ────────────────────────────────────────────────────────

/**
 * 构建内建 `invest-agent-service-tools` 注册项。
 *
 * command / args 是不展开的 `<runtime:*>` 占位符:实际接入由 src/mcp/invest-agent-service-tools.ts
 * 在进程内完成,不经注册表拉起子进程;注册项只用于校验与控制面展示。
 */
export function buildBuiltinServiceToolsRegistration(): McpServerRegistration {
  return {
    id: "invest-agent-service-tools",
    owner: "invest-agent",
    enabled: true,
    trustClass: "service-scoped",
    transport: {
      kind: "stdio",
      command: "<runtime:exec-path>",
      args: ["<runtime:dist-mcp-path>"],
      envRefs: [...SERVICE_SCOPE_ENV_REFS],
    },
    sessionKinds: ["interactive", "scheduled-read", "evaluation"],
  };
}

export class McpRegistry {
  private readonly registrations = new Map<string, McpServerRegistration>();

  constructor(builtins: McpServerRegistration[] = [buildBuiltinServiceToolsRegistration()]) {
    for (const reg of builtins) {
      this.register(reg);
    }
  }

  /** 注册一项。重复 id 或校验失败抛 McpRegistryError (fail closed)。 */
  register(reg: McpServerRegistration): void {
    const err = validateRegistration(reg);
    if (err) throw new McpRegistryError(err, "invalid_registration");
    if (this.registrations.has(reg.id)) {
      throw new McpRegistryError(`duplicate server id: ${reg.id}`, "duplicate_id");
    }
    this.registrations.set(reg.id, { ...reg });
  }

  getRegistration(id: string): McpServerRegistration | undefined {
    return this.registrations.get(id);
  }

  setEnabled(id: string, enabled: boolean): void {
    const reg = this.registrations.get(id);
    if (!reg) throw new McpRegistryError(`unknown server id: ${id}`, "unknown_id");
    reg.enabled = enabled;
  }

  /** 列出全部注册项 (含禁用)。 */
  listRegistrations(): McpServerRegistration[] {
    return Array.from(this.registrations.values());
  }

}

// ─── 全局单例 ──────────────────────────────────────────────────────
//
// 进程内单例。测试可通过 new McpRegistry() 构造独立实例。

let globalRegistry: McpRegistry | undefined;

export function getMcpRegistry(): McpRegistry {
  if (!globalRegistry) {
    globalRegistry = new McpRegistry();
    // 外部只读 MCP 按各自 activateIf 规则接入:env 激活的才注册并启用
    // (注册项默认 enabled=false)。activation 判断由 external-mcp-registrations.ts
    // 拥有,本模块不含 server-specific 逻辑。
    for (const reg of buildExternalRegistrations()) {
      if (!isExternalRegistrationActivated(reg)) continue;
      globalRegistry.register(reg);
      globalRegistry.setEnabled(reg.id, true);
    }
  }
  return globalRegistry;
}

/** 仅供测试重置全局单例。 */
export function resetMcpRegistryForTest(): void {
  globalRegistry = undefined;
}

 type ResolvedExternalHttpServer = {
  url: string;
  headers: Array<{ name: string; value: string }>;
};

/** Resolve an external HTTP MCP URL and its declared secret headers. */
export function resolveExternalHttpServer(
  reg: McpServerRegistration,
  env: NodeJS.ProcessEnv,
): ResolvedExternalHttpServer | null {
  if (reg.transport.kind !== "http") return null;
  // 注册时已校验；这里再 fail closed，保证直接调用该解析器时也不会把 service scope
  // 作为外部 HTTP 请求的 URL、required ref 或 header 传出。
  if (reg.trustClass === "external-readonly") {
    const refs = [
      ...(reg.transport.headerRefs || []),
      ...(reg.transport.headers || []).map((header) => header.envRef),
      ...(reg.transport.requiredEnvRefs || []),
      ...extractEnvRefs(reg.transport.url),
    ];
    if (refs.some((ref) => FORBIDDEN_EXTERNAL_REFS.has(ref))) return null;
  }
  const required = reg.transport.requiredEnvRefs || [];
  const missing = required.filter((ref) => !env[ref] || env[ref] === "");
  if (missing.length) return null;
  const url = interpolateEnv(reg.transport.url, env);
  if (!url) return null;
  const headers: Array<{ name: string; value: string }> = [];
  for (const ref of reg.transport.headerRefs || []) {
    const value = env[ref];
    if (value) headers.push({ name: "Authorization", value: `Bearer ${value}` });
  }
  for (const header of reg.transport.headers || []) {
    const value = env[header.envRef];
    if (value) headers.push({ name: header.name, value: `${header.prefix || ""}${value}` });
  }
  return { url, headers };
}

/** 调试用:导出安全边界引用集。 */
export function isForbiddenExternalRef(ref: string): boolean {
  return FORBIDDEN_EXTERNAL_REFS.has(ref);
}

export { logger as _registryLogger };
