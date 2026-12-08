/**
 * 巡检规则 PATCH 载荷的构造与入参校验。
 *
 * ruleType 必须原样转发:connector 按规则类型逐字段构造参数,靠参数形状推断只对
 * price_cross / ma_cross 成立,指标类规则 (macd/kdj/rsi 等) 不带 ruleType 就无法更新参数。
 * 字段的业务校验 (取值范围、类型是否匹配) 由服务层完成,这里只做形状校验。
 */
const PARAM_FIELDS = ["period", "direction", "threshold", "multiplier"] as const;

export type RuleUpdatePayloadResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: string };

export function buildRuleUpdatePayload(body: unknown): RuleUpdatePayloadResult {
  const input = (body ?? {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = {};
  if (typeof input.stockName === "string" && input.stockName.trim()) payload.stockName = input.stockName.trim();

  const ruleType = typeof input.ruleType === "string" && input.ruleType ? input.ruleType : undefined;
  if (ruleType) payload.ruleType = ruleType;

  if (ruleType === undefined || ruleType === "price_cross" || ruleType === "ma_cross") {
    if (input.operator === ">=" || input.operator === "<=") {
      const value = Number(input.value);
      if (!Number.isFinite(value) || value <= 0) return { ok: false, error: "阈值必须是正数" };
      payload.operator = input.operator;
      payload.value = value;
    }
    if (input.period !== undefined || input.direction !== undefined) {
      const period = Math.trunc(Number(input.period));
      if (!Number.isInteger(period) || period < 2 || period > 250) return { ok: false, error: "均线周期必须是 2 到 250 之间的整数" };
      payload.period = period;
      payload.direction = input.direction === "break_below" ? "break_below" : "break_above";
    }
  } else {
    for (const field of PARAM_FIELDS) {
      const value = input[field];
      if (value === undefined) continue;
      if (field === "direction") {
        if (typeof value !== "string" || !value.trim()) return { ok: false, error: "direction 必须是非空字符串" };
        payload.direction = value.trim();
        continue;
      }
      if (typeof value !== "number" && typeof value !== "string") return { ok: false, error: `${field} 必须是数字` };
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return { ok: false, error: `${field} 必须是数字` };
      payload[field] = field === "period" ? Math.trunc(numeric) : numeric;
    }
  }

  if (input.enabled === true || input.enabled === false) payload.enabled = input.enabled;
  if (input.priority === "P0" || input.priority === "P1" || input.priority === "P2") payload.priority = input.priority;
  if (Object.keys(payload).length === 0) return { ok: false, error: "没有可更新的字段" };
  return { ok: true, payload };
}
