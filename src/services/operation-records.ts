/**
 * 按需操盘记录（T-826）：用户主动、经确认后保存的买卖记录，按需查询。
 *
 *   - 每条必须标记 live / paper / backtest；live 只表示用户自述实盘，未经券商核验。
 *   - 只记录，不改持仓、不触发交易；回测完成本身不产生记录。
 *   - 存在服务端事件底座 agent_space_facts（事件类型 operation_record）：
 *     同一 scope + 幂等键只保留一条；同键不同内容拒绝，不静默覆盖。
 */
import { randomUUID } from "node:crypto";
import { sqlite } from "../db/index.js";
import { canonicalJson } from "./backtest-protocols.js";
import { BacktestError } from "./backtest-errors.js";
import { isRecord } from "./backtest-contract.js";

export const OPERATION_EVENT_TYPE = "operation_record";
export const OPERATION_ENVIRONMENTS = ["live", "paper", "backtest"] as const;
export type OperationEnvironment = (typeof OPERATION_ENVIRONMENTS)[number];
export const OPERATION_ACTIONS = ["buy", "sell", "adjust"] as const;
export type OperationAction = (typeof OPERATION_ACTIONS)[number];

const SYMBOL_RE = /^\d{6}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const OPERATION_KEYS = new Set(["environment", "occurredAt", "symbol", "symbolName", "action", "quantity", "price", "notes"]);

export interface OperationRecordInput {
  environment: OperationEnvironment;
  /** 成交发生时刻：带时区的 ISO 时刻。 */
  occurredAt: string;
  /** 6 位证券代码（与本系统自选池、持仓一致，不带交易所前缀）。 */
  symbol: string;
  symbolName?: string;
  action: OperationAction;
  /** 股数，允许小数以兼容零碎股记录。 */
  quantity: number;
  price?: number | null;
  notes?: string;
}

/** 落库的记录正文；verification 固定为 self_reported（未经券商核验）。 */
export interface OperationRecord {
  factId: string;
  environment: OperationEnvironment;
  occurredAt: string;
  symbol: string;
  symbolName: string;
  action: OperationAction;
  quantity: number;
  price: number | null;
  notes: string;
  verification: "self_reported";
  createdAt: string;
}

export interface OperationScope {
  userId: string;
  projectId: string;
  instanceId: string;
}

const NOTICE: Record<OperationEnvironment, string> = {
  live: "live 仅表示用户自述实盘，未经券商核验。",
  paper: "paper 表示模拟盘记录。",
  backtest: "backtest 表示回测产生的虚拟成交。",
};

export function normalizeOperationRecord(input: unknown): OperationRecordInput {
  if (!isRecord(input)) throw new BacktestError("OPERATION_INVALID", "记录内容必须是对象");
  const unknown = Object.keys(input).filter((key) => !OPERATION_KEYS.has(key));
  if (unknown.length) throw new BacktestError("OPERATION_INVALID", `存在契约外字段：${unknown.join(", ")}`);
  if (!OPERATION_ENVIRONMENTS.includes(input.environment as OperationEnvironment)) {
    throw new BacktestError("OPERATION_INVALID", `environment 必须是 ${OPERATION_ENVIRONMENTS.join("/")}（live/paper/backtest）`);
  }
  if (!OPERATION_ACTIONS.includes(input.action as OperationAction)) {
    throw new BacktestError("OPERATION_INVALID", `action 必须是 ${OPERATION_ACTIONS.join("/")}（买入/卖出/调仓）`);
  }
  if (typeof input.occurredAt !== "string" || !ISO_INSTANT.test(input.occurredAt.trim()) || Number.isNaN(Date.parse(input.occurredAt))) {
    throw new BacktestError("OPERATION_INVALID", "occurredAt 必须是带时区的 ISO 时刻（如 2024-03-25T14:30:00+08:00）");
  }
  if (typeof input.symbol !== "string" || !SYMBOL_RE.test(input.symbol.trim())) {
    throw new BacktestError("OPERATION_INVALID", "symbol 必须是 6 位证券代码（如 600519），不带 sh/sz 前缀");
  }
  if (typeof input.quantity !== "number" || !Number.isFinite(input.quantity) || input.quantity < 0) {
    throw new BacktestError("OPERATION_INVALID", "quantity 必须是不小于 0 的股数");
  }
  if (input.price !== undefined && input.price !== null
    && (typeof input.price !== "number" || !Number.isFinite(input.price) || input.price < 0)) {
    throw new BacktestError("OPERATION_INVALID", "price 必须是不小于 0 的价格，或 null 表示未记录");
  }
  const symbolName = typeof input.symbolName === "string" ? input.symbolName.trim() : "";
  if (symbolName.length > 50) throw new BacktestError("OPERATION_INVALID", "symbolName 超过 50 字符");
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  if (notes.length > 1000) throw new BacktestError("OPERATION_INVALID", "notes 超过 1000 字符");
  return {
    environment: input.environment as OperationEnvironment,
    occurredAt: input.occurredAt.trim(),
    symbol: input.symbol.trim(),
    ...(symbolName ? { symbolName } : {}),
    action: input.action as OperationAction,
    quantity: input.quantity,
    price: input.price === undefined || input.price === null ? null : input.price,
    notes,
  };
}

function recordBody(record: OperationRecordInput): Record<string, unknown> {
  return JSON.parse(canonicalJson({
    environment: record.environment,
    occurred_at: record.occurredAt,
    symbol: record.symbol,
    symbol_name: record.symbolName ?? "",
    action: record.action,
    quantity: record.quantity,
    price: record.price,
    notes: record.notes,
    verification: "self_reported",
  })) as Record<string, unknown>;
}

/** 保存一条记录。idempotencyKey 缺省按内容生成：同一 scope 重复提交相同内容不会产生第二条。 */
export function recordOperation(scope: OperationScope, raw: unknown, idempotencyKey?: string): { record: OperationRecord; duplicated: boolean } {
  const record = normalizeOperationRecord(raw);
  const body = recordBody(record);
  const sourceId = `operation:${idempotencyKey?.trim() || randomUUID()}`;
  const existing = sqlite.prepare(`
    SELECT fact_id, summary_json, created_at FROM agent_space_facts
    WHERE COALESCE(user_id,'')=? AND COALESCE(project_id,'')=? AND COALESCE(instance_id,'')=?
      AND event_type=? AND source_id=?
  `).get(scope.userId, scope.projectId, scope.instanceId, OPERATION_EVENT_TYPE, sourceId) as { fact_id: string; summary_json: string; created_at: string } | undefined;
  if (existing) {
    if (canonicalJson(JSON.parse(existing.summary_json)) !== canonicalJson(body)) {
      throw new BacktestError("OPERATION_IDEMPOTENCY_CONFLICT", "同一幂等键已用于一条内容不同的操盘记录；换一个新的幂等键或沿用原内容");
    }
    return { record: rowToRecord({ fact_id: existing.fact_id, summary_json: existing.summary_json, created_at: existing.created_at }), duplicated: true };
  }
  const factId = `fact_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  sqlite.prepare(`
    INSERT INTO agent_space_facts (
      fact_id, domain, user_id, project_id, instance_id, event_type, source_type, source_id, summary_json, occurred_at, created_at
    ) VALUES (?, 'user', ?, ?, ?, ?, 'message', ?, ?, ?, ?)
  `).run(factId, scope.userId, scope.projectId, scope.instanceId, OPERATION_EVENT_TYPE, sourceId, canonicalJson(body), record.occurredAt, createdAt);
  return { record: rowToRecord({ fact_id: factId, summary_json: canonicalJson(body), created_at: createdAt }), duplicated: false };
}

function rowToRecord(row: { fact_id: string; summary_json: string; created_at: string }): OperationRecord {
  const body = JSON.parse(row.summary_json) as Record<string, unknown>;
  return {
    factId: row.fact_id,
    environment: body.environment as OperationEnvironment,
    occurredAt: body.occurred_at as string,
    symbol: body.symbol as string,
    symbolName: (body.symbol_name as string) || "",
    action: body.action as OperationAction,
    quantity: body.quantity as number,
    price: (body.price as number | null) ?? null,
    notes: (body.notes as string) ?? "",
    verification: "self_reported",
    createdAt: row.created_at,
  };
}

export interface OperationQuery {
  environment?: OperationEnvironment;
  symbol?: string;
  /** YYYY-MM-DD，按 occurred_at 的日期闭区间筛选。 */
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

export interface OperationSummary {
  count: number;
  quantity: number;
  amount: number;
}

/** 按需查询当前 scope 的操盘记录，并按环境汇总（三种环境分开统计，不混算）。 */
export function listOperations(scope: OperationScope, query: OperationQuery = {}): {
  items: OperationRecord[];
  byEnvironment: Record<OperationEnvironment, OperationSummary>;
  notice: string;
} {
  if (query.environment !== undefined && !OPERATION_ENVIRONMENTS.includes(query.environment)) {
    throw new BacktestError("OPERATION_INVALID", `environment 必须是 ${OPERATION_ENVIRONMENTS.join("/")}`);
  }
  if (query.symbol !== undefined && !SYMBOL_RE.test(query.symbol.trim())) {
    throw new BacktestError("OPERATION_INVALID", "symbol 筛选必须是 6 位证券代码");
  }
  for (const [key, value] of [["fromDate", query.fromDate], ["toDate", query.toDate]] as const) {
    if (value !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))) {
      throw new BacktestError("OPERATION_INVALID", `${key} 必须是 YYYY-MM-DD`);
    }
  }
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
  const rows = sqlite.prepare(`
    SELECT fact_id, summary_json, created_at FROM agent_space_facts
    WHERE COALESCE(user_id,'')=? AND COALESCE(project_id,'')=? AND COALESCE(instance_id,'')=?
      AND event_type=? AND source_type='message'
    ORDER BY occurred_at DESC, fact_id ASC
  `).all(scope.userId, scope.projectId, scope.instanceId, OPERATION_EVENT_TYPE) as Array<{ fact_id: string; summary_json: string; created_at: string }>;
  const byEnvironment: Record<OperationEnvironment, OperationSummary> = {
    live: { count: 0, quantity: 0, amount: 0 },
    paper: { count: 0, quantity: 0, amount: 0 },
    backtest: { count: 0, quantity: 0, amount: 0 },
  };
  const items: OperationRecord[] = [];
  for (const row of rows) {
    const record = rowToRecord(row);
    const day = record.occurredAt.slice(0, 10);
    if (query.environment && record.environment !== query.environment) continue;
    if (query.symbol && record.symbol !== query.symbol.trim()) continue;
    if (query.fromDate && day < query.fromDate) continue;
    if (query.toDate && day > query.toDate) continue;
    const summary = byEnvironment[record.environment];
    summary.count += 1;
    summary.quantity += record.quantity;
    summary.amount += record.price === null ? 0 : record.quantity * record.price;
    if (items.length < limit) items.push(record);
  }
  return { items, byEnvironment, notice: "三种环境的记录分开统计；live 未经券商核验，仅供参考。" };
}

export function operationNotice(environment: OperationEnvironment): string {
  return NOTICE[environment];
}
