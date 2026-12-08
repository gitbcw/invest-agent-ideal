import { db } from "../db/index.js";
import { alertEvents, alertSignalStates } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { DEFAULT_INSTANCE_ID, DEFAULT_USER_ID } from "../lib/user-context.js";
import { planBackend } from "../lib/data-backend.js";
import { dailyPlanBackend } from "../lib/daily-plan-backend.js";
import { type RiskLevel } from "../lib/workspace-store.js";
import { beijingDateKey } from "../lib/market-calendar.js";
import { isActiveWatchRule, listWatchRules, dryRunWatchRule, type WatchRuleRecord } from "../services/watch-rules.js";
import { getRulePrices } from "../services/rule-price-facts.js";

/** 巡检结果 */
 interface AlertItem {
  stockCode: string;
  stockName: string;
  type: "price" | "volume" | "indicator";
  message: string;
  severity: "high" | "medium" | "low";
  /** WP3a 引入:更细粒度的风险分级,由 risk_taxonomy.yaml 决定。 */
  priority: RiskLevel;
  signalKey: string;
  relationToPlan: string;
  price?: number;
  dedupe: {
    mode: "cooldown" | "state";
    minutes: number;
  };
}

interface PlanItem {
  code: string;
  name: string;
  pool: "holding" | "watchlist" | "manual";
  support: number | null;
  resistance: number | null;
  targetPrice?: number | null;
  stopLoss?: number | null;
  observe: string[];
  notes?: string | null;
  source?: "daily_review" | "manual";
}

/**
 * 规则巡检执行器。
 *
 * 只执行当前 watch_rules(stage2) 明确规则；legacy alerts 兼容规则不再参与运行时巡检。
 * market-watch 盘中定时简报不是这里的语义。
 */
export async function runAlertCheck(options: { force?: boolean; userId?: string; instanceId?: string } = {}): Promise<AlertItem[]> {
  const userId = options.userId ?? DEFAULT_USER_ID;
  const instanceId = options.instanceId ?? DEFAULT_INSTANCE_ID;
  const planMap = await loadLatestPlanMap(userId, instanceId);
  const alertItems: AlertItem[] = [];

  const stage2Rules = (await listWatchRules(userId, instanceId)).filter((rule) => rule.enabled && isActiveWatchRule(rule));

  const priceCrossCodes = [...new Set(
    stage2Rules.filter((rule) => rule.ruleType === "price_cross").map((rule) => rule.stockCode),
  )];
  const priceFacts = priceCrossCodes.length > 0
    ? await getRulePrices(priceCrossCodes)
    : new Map();

  for (const rule of stage2Rules) {
    try {
      const evaluated = rule.ruleType === "price_cross"
        ? await dryRunWatchRule(rule, priceFacts.get(rule.stockCode) ?? null)
        : await dryRunWatchRule(rule);
      if (!evaluated.triggered) continue;
      const item = buildStage2AlertItem(rule, evaluated, planMap);
      if (item) alertItems.push(item);
    } catch (error) {
      logger.warn(`阶段二规则执行失败 rule=${rule.id} stock=${rule.stockCode}: ${(error as Error).message}`);
    }
  }

  const deduped = await filterAndRecordAlerts(userId, instanceId, alertItems);

  if (deduped.length > 0) {
    logger.info(`巡检发现 ${deduped.length} 条提醒`);
  }

  return deduped;
}

/** 格式化提醒列表为推送文本 */
export function formatAlerts(alerts: AlertItem[]): string {
  if (alerts.length === 0) return "";

  const lines: string[] = ["⏰ 行情提醒\n"];
  for (const a of alerts) lines.push(formatAlertLine(a));

  lines.push("", "—", "仅供参考，不构成投资建议");
  return lines.join("\n");
}

function formatAlertLine(alert: AlertItem): string {
  const planNote = shouldShowPlan(alert.relationToPlan)
    ? `（${alert.relationToPlan}）`
    : "";
  return `  ${alert.message}${planNote}`;
}

function shouldShowPlan(relation: string): boolean {
  if (!relation || relation === "未找到预案") return false;
  if (relation.startsWith("已找到预案，当前未触及")) return false;
  if (relation.startsWith("找到预案，但")) return false;
  return true;
}

async function loadLatestPlanMap(userId = DEFAULT_USER_ID, instanceId = DEFAULT_INSTANCE_ID): Promise<Map<string, PlanItem>> {
  const manualPlans = await planBackend.list(userId, instanceId);
  const latest = await dailyPlanBackend.getLatest(userId, instanceId);

  const map = new Map<string, PlanItem>();

  if (latest) {
    try {
      // workspace 路径 data 是对象,sqlite 路径 data 是反序列化后的对象(JSON.parse 已在 backend 内做)
      const parsed = (latest.data ?? {}) as { items?: PlanItem[] };
      for (const item of parsed.items ?? []) {
        map.set(item.code, { ...item, source: "daily_review" });
      }
    } catch (error) {
      logger.warn(`解析每日预案失败: ${(error as Error).message}`);
    }
  }

  for (const plan of manualPlans) {
    map.set(plan.code, {
      code: plan.code,
      name: plan.name,
      pool: "manual",
      support: plan.support ?? null,
      resistance: plan.resistance ?? null,
      targetPrice: plan.targetPrice ?? null,
      stopLoss: plan.stopLoss ?? null,
      observe: plan.notes ? [plan.notes] : [],
      notes: plan.notes ?? null,
      source: "manual",
    });
  }

  return map;
}

function describePlanRelation(price: number | undefined, plan: PlanItem | undefined): string {
  if (!plan) return "未找到预案";
  if (price == null) return "找到预案，但当前行情缺失";
  if (plan.stopLoss && price <= plan.stopLoss) return withPlanNote("触发预案：跌破止损位", plan);
  if (plan.targetPrice && price >= plan.targetPrice * 0.99) return withPlanNote("符合预案：接近目标位", plan);
  if (plan.support && price <= plan.support * 1.01) return "符合预案：接近支撑位";
  if (plan.resistance && price >= plan.resistance * 0.99) return "符合预案：接近压力位";
  return withPlanNote("已找到预案，当前未触及关键价位", plan);
}

function withPlanNote(text: string, plan: PlanItem): string {
  return plan.notes ? `${text}；备注：${plan.notes}` : text;
}

function buildStage2AlertItem(
  rule: WatchRuleRecord,
  evaluated: Awaited<ReturnType<typeof dryRunWatchRule>>,
  planMap: Map<string, PlanItem>
): AlertItem | null {
  const relationToPlan = describePlanRelation(
    typeof evaluated.facts.currentPrice === "number" ? evaluated.facts.currentPrice : undefined,
    planMap.get(rule.stockCode)
  );
  const priority = rule.notification.priority;
  const severity = severityFromPriority(priority);
  const dedupe = normalizeAlertDedupe(rule.cooldown);

  if (rule.ruleType === "price_cross") {
    const operator = String(rule.params.operator);
    const threshold = Number(rule.params.value);
    const currentPrice = Number(evaluated.facts.currentPrice);
    const signalKey = `${rule.stockCode}:watch-rule:price-cross:${operator}:${threshold}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "price",
      signalKey,
      relationToPlan,
      price: currentPrice,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发价格规则：现价 ${currentPrice} ${operator} ${threshold}`,
    };
  }

  if (rule.ruleType === "ma_cross") {
    const period = Number(rule.params.period);
    const direction = String(rule.params.direction);
    const closeToday = Number(evaluated.facts.closeToday);
    const maToday = Number(evaluated.facts.maToday);
    const signalKey = `${rule.stockCode}:watch-rule:ma-cross:${direction}:${period}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发均线规则：${direction === "break_above" ? "突破" : "跌破"} ${period} 日均线，现价 ${closeToday.toFixed(2)}，MA${period} ${maToday.toFixed(2)}`,
    };
  }

  if (rule.ruleType === "macd_cross") {
    const direction = String(rule.params.direction);
    const closeToday = Number(evaluated.facts.closeToday);
    const difToday = Number(evaluated.facts.difToday);
    const deaToday = Number(evaluated.facts.deaToday);
    const golden = direction === "golden_cross";
    const signalKey = `${rule.stockCode}:watch-rule:macd-cross:${direction}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发MACD规则：${golden ? "金叉" : "死叉"}，DIF ${difToday.toFixed(3)} ${golden ? "上穿" : "下穿"} DEA ${deaToday.toFixed(3)}，现价 ${closeToday.toFixed(2)}`,
    };
  }

  if (rule.ruleType === "kdj_cross") {
    const direction = String(rule.params.direction);
    const threshold = Number(rule.params.threshold);
    const closeToday = Number(evaluated.facts.closeToday);
    const kToday = Number(evaluated.facts.kToday);
    const dToday = Number(evaluated.facts.dToday);
    const signalKey = `${rule.stockCode}:watch-rule:kdj-cross:${direction}:${threshold}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发KDJ规则：${direction === "golden_cross" ? "金叉" : "死叉"}，K ${kToday.toFixed(2)} / D ${dToday.toFixed(2)}（阈值 ${threshold}），现价 ${closeToday.toFixed(2)}`,
    };
  }

  if (rule.ruleType === "rsi_threshold") {
    const period = Number(rule.params.period);
    const direction = String(rule.params.direction);
    const threshold = Number(rule.params.threshold);
    const closeToday = Number(evaluated.facts.closeToday);
    const rsiToday = Number(evaluated.facts.rsiToday);
    const signalKey = `${rule.stockCode}:watch-rule:rsi-threshold:${direction}:${period}:${threshold}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发RSI规则：RSI${period} ${rsiToday.toFixed(2)} 已${direction === "above" ? "高于" : "低于"} ${threshold}，现价 ${closeToday.toFixed(2)}`,
    };
  }

  if (rule.ruleType === "boll_break") {
    const period = Number(rule.params.period);
    const multiplier = Number(rule.params.multiplier);
    const direction = String(rule.params.direction);
    const upper = Number(evaluated.facts.upper);
    const lower = Number(evaluated.facts.lower);
    const closeToday = Number(evaluated.facts.closeToday);
    const breakUpper = direction === "break_upper";
    const band = breakUpper ? upper : lower;
    const signalKey = `${rule.stockCode}:watch-rule:boll-break:${direction}:${period}:${multiplier}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发布林带规则：现价 ${closeToday.toFixed(2)} ${breakUpper ? "突破上轨" : "跌破下轨"} ${band.toFixed(2)}（${period}/${multiplier}）`,
    };
  }

  if (rule.ruleType === "wr_threshold") {
    const period = Number(rule.params.period);
    const direction = String(rule.params.direction);
    const threshold = Number(rule.params.threshold);
    const closeToday = Number(evaluated.facts.closeToday);
    const wrToday = Number(evaluated.facts.wrToday);
    const signalKey = `${rule.stockCode}:watch-rule:wr-threshold:${direction}:${period}:${threshold}`;
    return {
      stockCode: rule.stockCode,
      stockName: rule.stockName,
      type: "indicator",
      signalKey,
      relationToPlan,
      price: closeToday,
      priority,
      severity,
      dedupe,
      message: `${rule.stockName}(${rule.stockCode}) 触发威廉指标规则：WR${period} ${wrToday.toFixed(2)} 已${direction === "above" ? "高于" : "低于"} ${threshold}，现价 ${closeToday.toFixed(2)}`,
    };
  }

  // volume_ratio / near_plan_level 保持退役 (WP6/WP8)；求值代码已删除,此处不会到达。
  return null;
}

const MAX_DAILY_PER_STOCK = 8;
export async function filterAndRecordAlerts(
  userId: string,
  instanceId: string,
  items: AlertItem[],
): Promise<AlertItem[]> {
  const now = new Date();
  const createdAt = now.toISOString();
  // event_date 是业务「事件日」，按北京日历日落键，与复盘/巡检读取口径一致。
  const eventDate = beijingDateKey(now);
  const stockCodes = [...new Set(items.map((item) => item.stockCode))];
  const triggeredKeys = new Set(items.map((item) => item.signalKey));
  await releaseInactiveSignalStates(userId, instanceId, stockCodes, triggeredKeys, now);
  if (items.length === 0) return [];

  const dailyCounts = new Map<string, number>();
  if (stockCodes.length > 0) {
    const dailyRows = await db
      .select({ stockCode: alertEvents.stockCode })
      .from(alertEvents)
      .where(and(eq(alertEvents.userId, userId), eq(alertEvents.instanceId, instanceId), inArray(alertEvents.stockCode, stockCodes), eq(alertEvents.eventDate, eventDate)));
    for (const row of dailyRows) {
      dailyCounts.set(row.stockCode, (dailyCounts.get(row.stockCode) ?? 0) + 1);
    }
  }

  const result: AlertItem[] = [];

  for (const item of items) {
    if ((dailyCounts.get(item.stockCode) ?? 0) >= MAX_DAILY_PER_STOCK) continue;

    if (usesStateDedupe(item)) {
      const active = await db
        .select()
        .from(alertSignalStates)
        .where(and(eq(alertSignalStates.userId, userId), eq(alertSignalStates.instanceId, instanceId), eq(alertSignalStates.signalKey, item.signalKey), eq(alertSignalStates.active, true)))
        .limit(1);

      if (active.length > 0) {
        await db
          .update(alertSignalStates)
          .set({
            stockName: item.stockName,
            lastPrice: item.price,
            updatedAt: createdAt,
          })
          .where(and(eq(alertSignalStates.userId, userId), eq(alertSignalStates.instanceId, instanceId), eq(alertSignalStates.signalKey, item.signalKey)));
        continue;
      }

    }

    if (item.dedupe.mode === "cooldown") {
      const cooldownSince = new Date(now.getTime() - item.dedupe.minutes * 60 * 1000).toISOString();
      const recent = await db
        .select({ id: alertEvents.id })
        .from(alertEvents)
        .where(and(
          eq(alertEvents.userId, userId),
          eq(alertEvents.instanceId, instanceId),
          eq(alertEvents.signalKey, item.signalKey),
          gte(alertEvents.createdAt, cooldownSince),
        ))
        .orderBy(desc(alertEvents.createdAt))
        .limit(1);

      if (recent.length > 0) continue;
    }

    await db.insert(alertEvents).values({
      userId,
      instanceId,
      stockCode: item.stockCode,
      stockName: item.stockName,
      eventDate,
      eventType: item.type,
      signalKey: item.signalKey,
      message: item.message,
      relationToPlan: item.relationToPlan,
      severity: item.severity,
      price: item.price,
      status: "pending",
      createdAt,
    });
    if (usesStateDedupe(item)) {
      await upsertActiveSignalState(userId, instanceId, item, createdAt);
    }
    dailyCounts.set(item.stockCode, (dailyCounts.get(item.stockCode) ?? 0) + 1);
    result.push(item);
  }

  return result;
}

async function upsertActiveSignalState(userId: string, instanceId: string, item: AlertItem, nowIso: string) {
  await db.insert(alertSignalStates).values({
    userId,
    instanceId,
    signalKey: item.signalKey,
    stockCode: item.stockCode,
    stockName: item.stockName,
    active: true,
    lastPrice: item.price,
    activatedAt: nowIso,
    updatedAt: nowIso,
  }).onConflictDoUpdate({
    target: [alertSignalStates.userId, alertSignalStates.instanceId, alertSignalStates.signalKey],
    set: {
      stockCode: item.stockCode,
      stockName: item.stockName,
      active: true,
      lastPrice: item.price,
      updatedAt: nowIso,
    },
  });
}

async function releaseInactiveSignalStates(
  userId: string,
  instanceId: string,
  stockCodes: string[],
  triggeredKeys: Set<string>,
  now: Date
) {
  if (stockCodes.length === 0) return;
  const activeRows = await db
    .select()
    .from(alertSignalStates)
    .where(and(eq(alertSignalStates.userId, userId), eq(alertSignalStates.instanceId, instanceId), inArray(alertSignalStates.stockCode, stockCodes), eq(alertSignalStates.active, true)));

  const updatedAt = now.toISOString();
  for (const row of activeRows) {
    if (triggeredKeys.has(row.signalKey)) continue;
    await db
      .update(alertSignalStates)
      .set({ active: false, updatedAt })
      .where(and(eq(alertSignalStates.userId, userId), eq(alertSignalStates.instanceId, instanceId), eq(alertSignalStates.signalKey, row.signalKey)));
  }
}

function usesStateDedupe(item: AlertItem) {
  return item.dedupe.mode === "state";
}

/** 默认冷却 120 分钟；规则显式 cooldown 优先。 */
 function normalizeAlertDedupe(value: Record<string, unknown>): AlertItem["dedupe"] {
  const minutes = Number(value.minutes ?? value.cooldownMinutes ?? 120);
  return {
    mode: value.mode === "state" ? "state" : "cooldown",
    minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 120,
  };
}
const PRIORITY_TO_SEVERITY: Record<RiskLevel, "high" | "medium" | "low"> = {
  P0: "high",
  P1: "medium",
  P2: "low",
};

/** priority 反推 severity,兼容数据库列。 */
function severityFromPriority(p: RiskLevel): "high" | "medium" | "low" {
  return PRIORITY_TO_SEVERITY[p];
}
