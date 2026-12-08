/**
 * 外部只读 MCP 注册项：`market-data-tool` 与 `qsse-qlib` 经标准 HTTP MCP 接入。
 *
 * - 默认关闭 (enabled: false)，由各自的 activateIf env 开关激活。
 * - 解析后的 URL 和 Token 只进入传输请求，不进入 trace 或日志。
 * - `INVEST_AGENT_MCP_EXTERNAL_ENABLED` 只是 `market-data-tool` 的兼容别名，
 *   不被其他外部注册项继承。
 * - external-readonly 安全边界由 mcp-registry 的 validateRegistration 保证
 *   (禁止引用 service scope env)。
 */

import type { McpServerRegistration, McpActivationRule } from "./mcp-registry.js";

/** 按声明式 activateIf 规则求值一个外部注册项是否应被激活（无副作用内核，便于单测）。 */
export function evaluateActivation(
  rule: McpActivationRule | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (!rule) return false;
  if (rule.kind === "env-any-of") {
    return rule.refs.some((ref) => env[ref] === "true");
  }
  return false;
}

/** market-data-tool 默认禁用时的注册项。开启后作为外部只读 MCP 接入 Agent 会话。 */
export function buildMarketDataToolRegistration(): McpServerRegistration {
  return {
    id: "market-data-tool",
    owner: "external",
    enabled: false,
    trustClass: "external-readonly",
    transport: {
      kind: "http",
      url: "<env:MARKET_DATA_MCP_URL>",
      headers: [{ name: "Authorization", envRef: "MARKET_DATA_MCP_TOKEN", prefix: "Bearer " }],
      requiredEnvRefs: ["MARKET_DATA_MCP_URL", "MARKET_DATA_MCP_TOKEN"],
    },
    versionPolicy: { expected: "1.29.0", allowedRange: "^1" },
    // 开放式研究 + 定时只读可用; 不含 evaluation (eval 隔离会话不接入外部 MCP)
    // scheduled-screen：选股任务的运行（2026-12-04），与 scheduled-read 是两条独立连接。
    sessionKinds: ["interactive", "scheduled-read", "scheduled-screen"],
    activateIf: {
      kind: "env-any-of",
      refs: ["INVEST_AGENT_MCP_MARKET_DATA_ENABLED", "INVEST_AGENT_MCP_EXTERNAL_ENABLED"],
    },
  };
}

/**
 * qsse-qlib 量化筛选 MCP。常规定时任务不接入（避免占用回测并发）；
 * 选股任务的运行走独立的 scheduled-screen 会话（2026-12-04 用户裁决：能给 Agent 的选股工具要配齐）。
 */
export function buildQsseQlibRegistration(): McpServerRegistration {
  return {
    id: "qsse-qlib",
    owner: "external",
    enabled: false,
    trustClass: "external-readonly",
    transport: {
      kind: "http",
      url: "<env:QSSE_MCP_URL>",
      headers: [{ name: "Authorization", envRef: "QSSE_MCP_TOKEN", prefix: "Bearer " }],
      requiredEnvRefs: ["QSSE_MCP_URL", "QSSE_MCP_TOKEN"],
    },
    versionPolicy: { expected: "0.1.0", allowedRange: "^0.1" },
    sessionKinds: ["interactive", "scheduled-screen"],
    activateIf: { kind: "env-any-of", refs: ["INVEST_AGENT_MCP_QSSE_ENABLED"] },
    // 完整回测四工具只经 Invest 的 backtest.* 服务工具调用，模型不得直连。
    serviceOnlyTools: [
      "quant_strategy_backtest_preflight", "quant_strategy_backtest_run",
      "quant_strategy_backtest_status", "quant_strategy_backtest_result",
    ],
  };
}

/** 按注册项声明的 activateIf 规则，判断它在当前 env 下是否激活。 */
export function isExternalRegistrationActivated(
  reg: McpServerRegistration,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return evaluateActivation(reg.activateIf, env);
}

/** 全部外部注册项。每项仍由自己的 activateIf 规则决定是否实际注册。 */
export function buildExternalRegistrations(): McpServerRegistration[] {
  return [buildMarketDataToolRegistration(), buildQsseQlibRegistration()];
}
