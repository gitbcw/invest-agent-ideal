/**
 * 完整策略回测与 QSSE 的交接契约在 Invest 侧的镜像（T-826，设计 v0.2）。
 *
 * 权威定义在 QSSE 仓库 `qsse_qlib/strategy_backtest/models.py`；这里不另立契约，只做两件事：
 *   1. 冻结协议之前先在 Invest 侧做结构校验，让坏草案在用户确认前就被打回；
 *   2. 出站规范化——发给 QSSE 的对象只含契约字段，Invest 私有信息（判断的 metadata 等）
 *      不出站。QSSE 对未知字段一律拒绝，这里必须对齐。
 *
 * 关键约定（与设计一致）：
 *   - 费用、滑点、初始资金、区间、基准、数据策略都是运行级参数，不进协议；
 *   - 重放只带 replay_of_run_id 与 client_request_id，原快照只在 QSSE；
 *   - 判断必须有真实模型与 run-basis provenance（服务端盖章），证据不得晚于 as_of。
 */
import { BacktestError } from "./backtest-errors.js";

export const QSSE_SCHEMA_VERSION = "qsse.strategy_backtest.v1" as const;
export const QSSE_ENGINE_ID = "qsse-qlib" as const;
export const QSSE_DEGRADATION_CODES = ["qfq_accounting", "approximate_limit", "missing_benchmark"] as const;
export type QsseDegradationCode = (typeof QSSE_DEGRADATION_CODES)[number];
export const QSSE_FREQUENCIES = ["day", "week", "month", "year"] as const;
export type QsseFrequency = (typeof QSSE_FREQUENCIES)[number];
export const QSSE_RUN_TERMINAL_STATUSES = ["succeeded", "degraded", "blocked", "failed"] as const;
export const QSSE_RUN_STATUSES = ["queued", "preflighting", "running", ...QSSE_RUN_TERMINAL_STATUSES] as const;
export const QSSE_RUN_ID_PATTERN = /^sbr_[a-f0-9]{24}$/;
export const QSSE_SECTION_NAMES = [
  "summary", "orders", "fills", "positions", "nav", "closed_trades", "open_trades",
  "data_quality", "protocol", "judgments", "preflight", "all",
] as const;
export type QsseSectionName = (typeof QSSE_SECTION_NAMES)[number];

export const QSSE_BACKTEST_TOOLS = {
  preflight: "quant_strategy_backtest_preflight",
  run: "quant_strategy_backtest_run",
  status: "quant_strategy_backtest_status",
  result: "quant_strategy_backtest_result",
} as const;

/** 这四个 QSSE 工具只允许服务层调用：模型直连会绕过 scope、确认与 provenance。 */
export const QSSE_SERVICE_ONLY_TOOLS: readonly string[] = Object.values(QSSE_BACKTEST_TOOLS);

export interface QsseSelection {
  mode: "top_n" | "target_weight";
  top_n?: number;
  order?: "desc" | "asc";
  expression?: string | null;
  filter?: string | null;
  frequency?: QsseFrequency;
}

export interface QsseSignalRule {
  rule_key: string;
  expression: string;
  frequency?: QsseFrequency;
  required?: boolean;
}

export interface QsseExecution {
  signal_time?: "close";
  deal_time?: "next_close";
  trade_unit?: number;
  limit_threshold?: number | null;
  volume_limit?: number | null;
  force_liquidate?: false;
}

/** 执行协议：只含 QSSE 契约字段。 */
export interface QsseProtocol {
  schema_version?: typeof QSSE_SCHEMA_VERSION;
  selection: QsseSelection;
  signals?: QsseSignalRule[];
  execution?: QsseExecution;
  required_judgments?: string[];
}

/** 策略定义：策略版本身份由 Invest 服务端从已核验的策略版本填入。 */
export interface QsseDefinition {
  strategy_id: string;
  version_id: string;
  name?: string;
  market?: string;
  instruments?: string[];
  metadata?: Record<string, unknown>;
}

export interface QsseJudgment {
  judgment_id: string;
  rule_key: string;
  decision_date: string;
  as_of: string;
  valid_from: string;
  valid_to: string | null;
  instruments: string[];
  action: "include" | "exclude" | "hold" | "target_weight";
  value: number | null;
  rationale: string;
  evidence_refs: Array<Record<string, unknown>>;
  provenance: Record<string, unknown>;
  unknowns: Array<{ key: string; description: string; blocking: boolean }>;
}

export interface QssePreflightIssue {
  code: string;
  severity: "blocking" | "degrading" | "info";
  detail: string;
  remedy?: string;
}

/** QSSE 准入结果，外加一项便捷视图：需要用户明确同意的近似说明。 */
export interface QssePreflightView {
  status: "ready" | "degraded" | "blocked";
  issues: QssePreflightIssue[];
  degradations_required: string[];
  window: Record<string, unknown> | null;
  warmup: unknown[];
  universe_size?: number;
  data_as_of: string | null;
  degradations: QssePreflightIssue[];
}

export interface QsseRunView {
  run_id: string;
  status: (typeof QSSE_RUN_STATUSES)[number];
  replay_of_run_id?: string | null;
  snapshot_id?: string | null;
  protocol_hash?: string | null;
  window?: Record<string, unknown> | null;
  financial_hash?: string | null;
  error?: { code: string; detail: string; remedy?: string } | null;
  replay_check?: { source_run_id: string; matches_source: boolean } | null;
  preflight?: unknown;
  created_at?: string;
  finished_at?: string;
}

export interface QsseRunSubmitResult {
  ok: true;
  run: QsseRunView;
  duplicate: boolean;
}

/** 运行级账户参数：有默认值，改了只产生新运行。 */
export interface QsseAccountParams {
  initial_cash?: number;
  open_cost?: number;
  close_cost?: number;
  min_cost?: number;
  impact_cost?: number;
}

const PROTOCOL_KEYS = new Set(["schema_version", "selection", "signals", "execution", "required_judgments"]);
const SELECTION_KEYS = new Set(["mode", "top_n", "order", "expression", "filter", "frequency"]);
const SIGNAL_KEYS = new Set(["rule_key", "expression", "frequency", "required"]);
const EXECUTION_KEYS = new Set(["signal_time", "deal_time", "trade_unit", "limit_threshold", "volume_limit", "force_liquidate"]);
const DEFINITION_KEYS = new Set(["strategy_id", "version_id", "name", "market", "instruments", "metadata"]);
export const ACCOUNT_KEYS = new Set(["initial_cash", "open_cost", "close_cost", "min_cost", "impact_cost"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 4000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 去掉值为 undefined 的键；显式的 null 保留（契约里 null 有含义，如 limit_threshold=null 表示不约束）。 */
export function compact<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function keysOnly(record: Record<string, unknown>, allowed: Set<string>, where: string): void {
  const unknown = Object.keys(record).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    // 模型有强烈倾向把用户给的费率与本金写进协议（2026-11-30 镜像）：它们是运行级参数
    const accountish = unknown.every((key) => key === "account" || ACCOUNT_KEYS.has(key));
    const hint = accountish
      ? "。费率与初始资金是运行级参数（改它们只产生新运行、不改协议）：请从协议里删掉，改在 backtest.run.start 的 account 里传"
      : "";
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 含契约外字段：${unknown.join(", ")}${hint}`);
  }
}

export function text(value: unknown, where: string, { optional = false, max = MAX_TEXT } = {}): string | undefined {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必填`);
  }
  if (typeof value !== "string" || !value.trim()) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须是非空字符串`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 超过 ${max} 字符`);
  return trimmed;
}

function number(value: unknown, where: string, bounds: { min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须是有限数字`);
  if (value < bounds.min || value > bounds.max) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须在 ${bounds.min}~${bounds.max} 之间`);
  }
  return value;
}

function integer(value: unknown, where: string, min: number, max: number): number {
  const resolved = number(value, where, { min, max });
  if (!Number.isInteger(resolved)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须是整数`);
  return resolved;
}

function oneOf<T extends string>(value: unknown, where: string, allowed: readonly T[], fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (!allowed.includes(value as T)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须是 ${allowed.join("/")}`);
  return value as T;
}

/** 首版固定的字段：调用方给了就必须等于约定值；没给也按约定值显式写出。 */
function literal<T>(value: unknown, where: string, expected: T): T {
  if (value !== undefined && value !== null && value !== expected) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 首版只支持 ${String(expected)}`);
  }
  return expected;
}

function nullableNumber(value: unknown, where: string, bounds: { min: number; max: number }): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return number(value, where, bounds);
}

export function validDate(value: unknown, where: string): string {
  const resolved = text(value, where, { max: 10 }) as string;
  if (!DATE_RE.test(resolved) || Number.isNaN(Date.parse(`${resolved}T00:00:00Z`))) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where} 必须是 YYYY-MM-DD`);
  }
  return resolved;
}

/** QSSE 侧的执行默认值；冻结协议时写全，确认摘要里列的就是这些。 */
export const QSSE_EXECUTION_DEFAULTS = { trade_unit: 100, limit_threshold: 0.1, volume_limit: 0.25 } as const;

/**
 * 规范化协议草案。冻结的协议把执行语义写全（含默认值）：用户确认的摘要列的就是整手、
 * 涨跌停阈值、成交量上限，协议哈希因此覆盖完整语义，也不随引擎默认值漂移。
 */
export function validateProtocolDraft(input: unknown): QsseProtocol {
  if (!isRecord(input)) {
    throw new BacktestError("BACKTEST_PROTOCOL_REQUIRED", "protocol 必须是由所选策略版本解释出的执行协议对象");
  }
  keysOnly(input, PROTOCOL_KEYS, "protocol");
  if (input.schema_version !== undefined && input.schema_version !== QSSE_SCHEMA_VERSION) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `schema_version 只支持 ${QSSE_SCHEMA_VERSION}`);
  }

  if (!isRecord(input.selection)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.selection 必填");
  keysOnly(input.selection, SELECTION_KEYS, "protocol.selection");
  const expression = text(input.selection.expression, "protocol.selection.expression", { optional: true });
  const filter = text(input.selection.filter, "protocol.selection.filter", { optional: true });
  const selection: Record<string, unknown> = {
    mode: oneOf(input.selection.mode, "protocol.selection.mode", ["top_n", "target_weight"] as const, "top_n"),
    top_n: integer(input.selection.top_n ?? 1, "protocol.selection.top_n", 1, 5000),
    order: oneOf(input.selection.order, "protocol.selection.order", ["desc", "asc"] as const, "desc"),
    ...(expression ? { expression } : {}),
    ...(filter ? { filter } : {}),
    frequency: oneOf(input.selection.frequency, "protocol.selection.frequency", QSSE_FREQUENCIES, "day"),
  };

  const rawSignals = input.signals ?? [];
  if (!Array.isArray(rawSignals) || rawSignals.length > 200) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.signals 必须是不超过 200 项的数组");
  }
  const signals = rawSignals.map((raw, index) => {
    if (!isRecord(raw)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `protocol.signals[${index}] 必须是对象`);
    const where = `protocol.signals[${index}]`;
    keysOnly(raw, SIGNAL_KEYS, where);
    if (raw.required !== undefined && typeof raw.required !== "boolean") {
      throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `${where}.required 必须是布尔值`);
    }
    return {
      rule_key: text(raw.rule_key, `${where}.rule_key`, { max: 200 }),
      expression: text(raw.expression, `${where}.expression`),
      frequency: oneOf(raw.frequency, `${where}.frequency`, QSSE_FREQUENCIES, "day"),
      required: raw.required ?? true,
    };
  });
  const ruleKeys = new Set(signals.map((signal) => signal.rule_key));
  if (ruleKeys.size !== signals.length) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.signals.rule_key 必须唯一");

  const rawExecution = input.execution ?? {};
  if (!isRecord(rawExecution)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.execution 必须是对象");
  keysOnly(rawExecution, EXECUTION_KEYS, "protocol.execution");
  const execution: Record<string, unknown> = {
    // 成交时点与不强平在首版是固定的
    signal_time: literal(rawExecution.signal_time, "protocol.execution.signal_time", "close" as const),
    deal_time: literal(rawExecution.deal_time, "protocol.execution.deal_time", "next_close" as const),
    trade_unit: integer(rawExecution.trade_unit ?? QSSE_EXECUTION_DEFAULTS.trade_unit, "protocol.execution.trade_unit", 1, 100000),
    limit_threshold: rawExecution.limit_threshold === undefined ? QSSE_EXECUTION_DEFAULTS.limit_threshold
      : nullableNumber(rawExecution.limit_threshold, "protocol.execution.limit_threshold", { min: 0.005, max: 1 }),
    volume_limit: rawExecution.volume_limit === undefined ? QSSE_EXECUTION_DEFAULTS.volume_limit
      : nullableNumber(rawExecution.volume_limit, "protocol.execution.volume_limit", { min: 1e-9, max: 1 }),
    force_liquidate: literal(rawExecution.force_liquidate, "protocol.execution.force_liquidate", false as const),
  };

  const rawRequired = input.required_judgments ?? [];
  if (!Array.isArray(rawRequired) || rawRequired.some((item) => typeof item !== "string" || !item)) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.required_judgments 必须是非空字符串数组");
  }
  const requiredJudgments = [...new Set(rawRequired as string[])];
  if (requiredJudgments.length !== rawRequired.length) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.required_judgments 不得重复");
  for (const ruleKey of requiredJudgments) {
    if (!ruleKeys.has(ruleKey)) {
      throw new BacktestError("BACKTEST_PROTOCOL_INVALID", `protocol.required_judgments 引用了未声明的判断槽：${ruleKey}`);
    }
  }
  if (selection.mode === "top_n" && !expression && signals.length === 0) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "top_n 模式需要 protocol.selection.expression 或 signals");
  }
  if (selection.mode === "target_weight" && requiredJudgments.length === 0) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "target_weight 模式需要 required_judgments");
  }

  const protocol: Record<string, unknown> = { selection, execution };
  if (signals.length > 0) protocol.signals = signals;
  if (requiredJudgments.length > 0) protocol.required_judgments = requiredJudgments;
  if (input.schema_version !== undefined) protocol.schema_version = QSSE_SCHEMA_VERSION;
  return protocol as unknown as QsseProtocol;
}

export function validateDefinitionDraft(input: unknown, version: { strategyId: string; versionId: string }): QsseDefinition {
  const draft = isRecord(input) ? input : {};
  keysOnly(draft, DEFINITION_KEYS, "protocol.definition");
  for (const [key, expected] of [["strategy_id", version.strategyId], ["version_id", version.versionId]] as const) {
    if (draft[key] !== undefined && draft[key] !== expected) {
      throw new BacktestError("BACKTEST_STRATEGY_VERSION_MISMATCH", `protocol.definition.${key} 与所选策略版本不一致（应为 ${expected}）`);
    }
  }
  const definition: Record<string, unknown> = { strategy_id: version.strategyId, version_id: version.versionId };
  const name = text(draft.name, "protocol.definition.name", { optional: true, max: 500 });
  if (name) definition.name = name;
  const market = text(draft.market, "protocol.definition.market", { optional: true, max: 100 });
  if (market) definition.market = market;
  if (draft.instruments !== undefined) {
    const list = draft.instruments;
    if (!Array.isArray(list) || list.length === 0 || list.length > 5000
      || list.some((item) => typeof item !== "string" || !/^[A-Za-z0-9.]{1,32}$/.test(item))) {
      throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.definition.instruments 必须是 1~5000 个 qlib 代码（如 SH600519）");
    }
    definition.instruments = [...new Set(list as string[])];
  }
  if (!market && !definition.instruments) {
    throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.definition 需要 market（如 all/csi300）或 instruments 之一来声明股票池");
  }
  if (draft.metadata !== undefined) {
    if (!isRecord(draft.metadata)) throw new BacktestError("BACKTEST_PROTOCOL_INVALID", "protocol.definition.metadata 必须是对象");
    definition.metadata = draft.metadata;
  }
  return definition as unknown as QsseDefinition;
}

export function normalizeAccountParams(input: unknown): QsseAccountParams {
  if (input === undefined || input === null) return {};
  if (!isRecord(input)) throw new BacktestError("BACKTEST_RUN_INVALID", "account 必须是对象");
  keysOnly(input, ACCOUNT_KEYS, "account");
  return compact({
    initial_cash: input.initial_cash === undefined ? undefined : number(input.initial_cash, "account.initial_cash", { min: 1, max: 1e13 }),
    open_cost: input.open_cost === undefined ? undefined : number(input.open_cost, "account.open_cost", { min: 0, max: 0.1 }),
    close_cost: input.close_cost === undefined ? undefined : number(input.close_cost, "account.close_cost", { min: 0, max: 0.1 }),
    min_cost: input.min_cost === undefined ? undefined : number(input.min_cost, "account.min_cost", { min: 0, max: 1e6 }),
    impact_cost: input.impact_cost === undefined ? undefined : number(input.impact_cost, "account.impact_cost", { min: 0, max: 0.1 }),
  });
}

export function normalizeDataPolicy(input: unknown): { mode: "strict" | "allow_degraded"; allow: QsseDegradationCode[] } {
  if (input === undefined || input === null) return { mode: "strict", allow: [] };
  if (!isRecord(input)) throw new BacktestError("BACKTEST_RUN_INVALID", "dataPolicy 必须是对象");
  keysOnly(input, new Set(["mode", "allow"]), "dataPolicy");
  const mode = oneOf(input.mode, "dataPolicy.mode", ["strict", "allow_degraded"] as const, "strict");
  const allow = input.allow ?? [];
  if (!Array.isArray(allow) || allow.some((item) => !(QSSE_DEGRADATION_CODES as readonly string[]).includes(item as string))) {
    throw new BacktestError("BACKTEST_RUN_INVALID", `dataPolicy.allow 只能包含 ${QSSE_DEGRADATION_CODES.join(", ")}`);
  }
  if (allow.length > 0 && mode !== "allow_degraded") throw new BacktestError("BACKTEST_RUN_INVALID", "dataPolicy.allow 需要 mode=allow_degraded");
  return { mode, allow: [...new Set(allow as QsseDegradationCode[])] };
}

/** 把 QSSE 的准入结果整理成面向用户的视图。 */
export function toPreflightView(result: Record<string, unknown>): QssePreflightView {
  const issues = Array.isArray(result.issues) ? (result.issues as QssePreflightIssue[]) : [];
  const required = Array.isArray(result.degradations_required) ? (result.degradations_required as string[]) : [];
  return {
    status: result.status === "ready" || result.status === "degraded" ? result.status : "blocked",
    issues,
    degradations_required: required,
    window: isRecord(result.window) ? result.window : null,
    warmup: Array.isArray(result.warmup) ? result.warmup : [],
    universe_size: typeof result.universe_size === "number" ? result.universe_size : undefined,
    data_as_of: typeof result.data_as_of === "string" ? result.data_as_of : null,
    degradations: issues.filter((issue) => issue.severity === "degrading"),
  };
}

