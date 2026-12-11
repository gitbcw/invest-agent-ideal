/**
 * misc 命令族的模拟数据：规则巡检（rule_patrol.*）。
 *
 * 口径对齐真实运行时（src/portal/connector/rule.ts、src/services/watch-rules.ts、rule-patrol.ts）：
 * - 试运行返回软结果 { ok, triggered, rule, facts, reason }，当前价在 facts.currentPrice；
 * - 规则不存在时报错（页面显示“试运行失败：…”）；手动巡检只评估、不推送。
 * 状态放在连接器进程内存里，页面刷新后仍在，连接器重启后回到初始样例。
 */
import type { MockCommandTable } from "./types";

interface PatrolRun {
  runId: string;
  status: "running" | "succeeded" | "failed" | "skipped";
  scheduledFor: string;
  claimedAt: string;
  finishedAt: string | null;
  resultSummary: string | null;
  errorMessage: string | null;
  pushed: boolean;
  attempt: number;
  createdAt: string;
}

interface PatrolRule {
  id: number;
  stockCode: string;
  stockName: string;
  ruleType: "price_cross" | "ma_cross";
  params: { operator?: string; value?: number; period?: number; direction?: string };
  notification: { priority: string; push: boolean };
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 试运行用的行情样例：按股票代码取当前价。 */
const QUOTES: Record<string, number> = { "600519": 1523.5, "601318": 42.8, "300750": 261.4 };

function clock(minutesAgo: number, seconds = 0): string {
  return new Date(Date.now() - minutesAgo * 60_000 - seconds * 1000).toISOString();
}

function seedRules(): PatrolRule[] {
  return [
    { id: 1, stockCode: "600519", stockName: "贵州茅台", ruleType: "price_cross", params: { operator: ">=", value: 1500 }, notification: { priority: "P2", push: true }, enabled: true, createdAt: clock(4_300), updatedAt: clock(4_300) },
    { id: 2, stockCode: "601318", stockName: "中国平安", ruleType: "price_cross", params: { operator: "<=", value: 45 }, notification: { priority: "P1", push: true }, enabled: true, createdAt: clock(2_900), updatedAt: clock(2_900) },
    { id: 3, stockCode: "300750", stockName: "宁德时代", ruleType: "ma_cross", params: { period: 25, direction: "break_below" }, notification: { priority: "P2", push: true }, enabled: false, createdAt: clock(1_500), updatedAt: clock(1_400) },
  ];
}

let rules = seedRules();
let nextRuleId = 4;
let nextRunSeq = 4;

function seedRuns(): PatrolRun[] {
  const attempt = 1;
  return [
    { runId: "patrol_run_003", status: "failed", scheduledFor: clock(15), claimedAt: clock(14), finishedAt: clock(14), resultSummary: null, errorMessage: "行情数据源超时，本轮未完成评估", pushed: false, attempt, createdAt: clock(14) },
    { runId: "patrol_run_002", status: "succeeded", scheduledFor: clock(30), claimedAt: clock(29), finishedAt: clock(28), resultSummary: "命中 1 条，已推送", errorMessage: null, pushed: true, attempt, createdAt: clock(28) },
    { runId: "patrol_run_001", status: "skipped", scheduledFor: clock(45), claimedAt: clock(44), finishedAt: clock(44), resultSummary: "无命中", errorMessage: null, pushed: false, attempt, createdAt: clock(44) },
  ];
}

let runs = seedRuns();
const INTERVAL_MINUTES = 5;

function patrolStatus() {
  return {
    status: {
      rulesTotal: rules.length,
      rulesEnabled: rules.filter((rule) => rule.enabled).length,
      latestRun: runs[0] ?? null,
      intervalMinutes: INTERVAL_MINUTES,
    },
    runs,
  };
}

function badRequest(message: string) {
  return { ok: false as const, code: "INVALID_REQUEST" as const, message, retryable: false };
}

/** 只认字符串入参；其余类型当空值。 */
function plain(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

type RuleInput = { stockCode?: unknown; stockName?: unknown; ruleType?: unknown; operator?: unknown; value?: unknown; period?: unknown; direction?: unknown; priority?: unknown };

/** 与 Portal 路由 /api/patrol/rules 相同的入参校验：这里只守边界，页面已经先校验过一遍。 */
function buildRule(input: RuleInput): { ok: true; ruleType: "price_cross" | "ma_cross"; params: PatrolRule["params"]; priority: string } | { ok: false; message: string } {
  const ruleType = input.ruleType === "ma_cross" ? "ma_cross" : "price_cross";
  if (ruleType === "ma_cross") {
    const period = Math.trunc(Number(input.period));
    if (!Number.isInteger(period) || period < 2 || period > 250) return { ok: false, message: "均线周期必须是 2 到 250 之间的整数" };
    return { ok: true, ruleType, params: { period, direction: input.direction === "break_below" ? "break_below" : "break_above" }, priority: "P2" };
  }
  const value = Number(input.value);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, message: "阈值必须是正数" };
  return {
    ok: true,
    ruleType,
    params: { operator: input.operator === "<=" ? "<=" : ">=", value },
    priority: input.priority === "P0" || input.priority === "P1" ? String(input.priority) : "P2",
  };
}

function priceCrossHit(rule: PatrolRule) {
  const price = QUOTES[rule.stockCode];
  if (price === undefined) return null;
  const hit = rule.params.operator === ">=" ? price >= Number(rule.params.value) : price <= Number(rule.params.value);
  return hit ? { stockCode: rule.stockCode, stockName: rule.stockName, message: `现价 ${price.toFixed(2)} ${rule.params.operator === ">=" ? "上穿" : "下破"} ${rule.params.value}`, severity: "medium" } : null;
}

export const miscCommands: MockCommandTable = {
  "rule_patrol.status": () => ({ ok: true, data: patrolStatus() }),

  "rule_patrol.rules.list": () => ({ ok: true, data: { items: rules } }),

  "rule_patrol.rules.create": (payload) => {
    const input = (payload ?? {}) as RuleInput;
    const stockCode = plain(input.stockCode);
    if (!/^\d{6}$/.test(stockCode)) return badRequest("股票代码必须是 6 位数字");
    const built = buildRule(input);
    if (!built.ok) return badRequest(built.message);
    const now = new Date().toISOString();
    const rule: PatrolRule = {
      id: nextRuleId,
      stockCode,
      stockName: plain(input.stockName),
      ruleType: built.ruleType,
      params: built.params,
      notification: { priority: built.priority, push: true },
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    nextRuleId += 1;
    rules = [...rules, rule];
    return { ok: true, data: { rule } };
  },

  "rule_patrol.rules.update": (payload) => {
    const input = (payload ?? {}) as RuleInput & { id?: unknown; enabled?: unknown };
    const id = Number(input.id);
    const rule = rules.find((entry) => entry.id === id);
    if (!Number.isInteger(id) || id <= 0 || !rule) return { ok: false as const, code: "INVALID_REQUEST" as const, message: "规则不存在", retryable: false };
    const patch: Partial<PatrolRule> = {};
    if (typeof input.stockName === "string" && input.stockName.trim()) patch.stockName = input.stockName.trim();
    const hasParams = ["operator", "value", "period", "direction"].some((field) => input[field as keyof RuleInput] !== undefined);
    if (input.ruleType !== undefined && input.ruleType !== rule.ruleType) return badRequest(`规则类型不可变更: ${rule.ruleType}`);
    if (hasParams) {
      const built = buildRule({ ...input, ruleType: rule.ruleType });
      if (!built.ok) return badRequest(built.message);
      patch.params = built.params;
    }
    if (input.enabled === true || input.enabled === false) patch.enabled = input.enabled;
    if (input.priority === "P0" || input.priority === "P1" || input.priority === "P2") patch.notification = { priority: input.priority, push: true };
    if (Object.keys(patch).length === 0) return badRequest("没有可更新的字段");
    rules = rules.map((entry) => (entry.id === id ? { ...entry, ...patch, updatedAt: new Date().toISOString() } : entry));
    return { ok: true, data: { rule: rules.find((entry) => entry.id === id) } };
  },

  "rule_patrol.rules.delete": (payload) => {
    const id = Number((payload as { id?: unknown } | null)?.id);
    const rule = rules.find((entry) => entry.id === id);
    if (!Number.isInteger(id) || id <= 0 || !rule) return { ok: false as const, code: "INVALID_REQUEST" as const, message: "规则不存在", retryable: false };
    rules = rules.filter((entry) => entry.id !== id);
    return { ok: true, data: { removed: true } };
  },

  "rule_patrol.rules.dry_run": (payload) => {
    const id = Number((payload as { id?: unknown } | null)?.id);
    const rule = rules.find((entry) => entry.id === id);
    if (!Number.isInteger(id) || id <= 0 || !rule) return { ok: false as const, code: "INVALID_REQUEST" as const, message: "规则不存在", retryable: false };
    const price = QUOTES[rule.stockCode];
    // 取不到行情时真实服务也返回软结果（不报错），页面据此提示条件未满足。
    if (price === undefined) return { ok: true, data: { ok: true, triggered: false, rule, facts: { warnings: ["quote_unavailable"] }, reason: "当前无法获取行情" } };
    let triggered: boolean;
    let reason: string;
    if (rule.ruleType === "ma_cross") {
      triggered = price < 250;
      reason = `${rule.stockName} 收盘价 ${price} ${triggered ? "已" : "未"}跌破 ${rule.params.period} 日均线`;
    } else {
      const operator = rule.params.operator ?? ">=";
      triggered = operator === ">=" ? price >= Number(rule.params.value) : price <= Number(rule.params.value);
      reason = `${rule.stockName} 当前价格 ${price} ${triggered ? "已满足" : "未满足"} ${operator} ${rule.params.value}`;
    }
    // 与真实服务 dryRunWatchRule 的形状一致：price_cross 给 currentPrice，ma_cross 给当日收盘 closeToday。
    const facts = rule.ruleType === "ma_cross" ? { closeToday: price, period: Number(rule.params.period), direction: "break_below" } : { currentPrice: price };
    return { ok: true, data: { ok: true, triggered, rule, facts, reason } };
  },

  "rule_patrol.run_now": () => {
    const ranAt = new Date().toISOString();
    const items = rules.filter((rule) => rule.enabled).map(priceCrossHit).filter((item): item is NonNullable<ReturnType<typeof priceCrossHit>> => item !== null);
    nextRunSeq += 1;
    const run: PatrolRun = {
      runId: `patrol_run_${String(nextRunSeq).padStart(3, "0")}`,
      status: items.length ? "succeeded" : "skipped",
      scheduledFor: ranAt,
      claimedAt: ranAt,
      finishedAt: ranAt,
      resultSummary: items.length ? `命中 ${items.length} 条，手动巡检不推送` : "无命中",
      errorMessage: null,
      pushed: false,
      attempt: 1,
      createdAt: ranAt,
    };
    runs = [run, ...runs];
    return { ok: true, data: { ranAt, items } };
  },
};
