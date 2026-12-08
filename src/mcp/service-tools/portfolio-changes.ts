import { getMastraPortfolioRevision, isSameRevisionInstant, readMastraPortfolioProjection } from "../../lib/mastra-portfolio-backend.js";
import { type PortfolioHolding, type PortfolioWatchItem, type PortfolioYaml } from "../../lib/workspace-store.js";
import type { ServiceToolContext } from "./context.js";
import { finiteNumber, nullableFiniteNumber, isRecord, portfolioCashRatio, updatePortfolioCashRatio, stringInput } from "./common.js";

type PortfolioHoldingChange = {
  code: string;
  name: string;
  weight?: number | null;
  cost?: number | null;
  shares?: number | null;
  notes?: string;
};

type PortfolioWatchlistAction = {
  code: string;
  action: "keep" | "remove";
};

type PlannedPortfolioChanges = {
  expectedLastConfirmedAt: string | null;
  current: PortfolioYaml;
  next: PortfolioYaml;
  removedHoldings: PortfolioHolding[];
  upsertedHoldings: PortfolioHolding[];
  removedWatchlist: PortfolioWatchItem[];
  keptWatchlistCodes: string[];
  allocation: {
    complete: boolean;
    holdingWeightPercent: number | null;
    cashRatioPercent: number | null;
    totalPercent: number | null;
  };
};

export async function planPortfolioChanges(
  input: Record<string, unknown>,
  context: ServiceToolContext
): Promise<PlannedPortfolioChanges> {
  const current = readMastraPortfolioProjection(context.userId, context.instanceId) as PortfolioYaml;
  const currentRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  // expectedLastConfirmedAt 缺省时服务端在规划时点绑定当前版本，乐观并发语义不变；
  // 显式传入时登记即须与当前版本一致。
  let expectedLastConfirmedAt: string | null;
  if (Object.prototype.hasOwnProperty.call(input, "expectedLastConfirmedAt")) {
    const rawExpected = input.expectedLastConfirmedAt === null
      ? null
      : stringInput(input.expectedLastConfirmedAt);
    if (input.expectedLastConfirmedAt !== null && !rawExpected) {
      throw new Error("expectedLastConfirmedAt must be an ISO timestamp or null");
    }
    expectedLastConfirmedAt = rawExpected ?? null;
    if (expectedLastConfirmedAt && Number.isNaN(Date.parse(expectedLastConfirmedAt))) {
      throw new Error("expectedLastConfirmedAt must be an ISO timestamp or null");
    }
    if (!isSameRevisionInstant(currentRevision, expectedLastConfirmedAt)) {
      throw new Error(`portfolio state changed; expected revision ${expectedLastConfirmedAt ?? "null"}, current revision ${currentRevision ?? "null"}; copy the current revision verbatim from portfolio.read into expectedLastConfirmedAt`);
    }
  } else {
    expectedLastConfirmedAt = currentRevision;
  }

  const removeHoldingCodes = [...new Set(normalizeCodes(input.removeHoldingCodes))];
  if (removeHoldingCodes.some((code) => !/^\d{6}$/.test(code))) {
    throw new Error("removeHoldingCodes must contain six-digit stock codes");
  }
  const upsertHoldings = normalizeRecordList(input.upsertHoldings, "upsertHoldings")
    .map(normalizePortfolioHoldingChange);
  const watchlistActions = normalizeRecordList(input.watchlistActions, "watchlistActions")
    .map(normalizePortfolioWatchlistAction);
  const hasCashRatio = Object.prototype.hasOwnProperty.call(input, "cashRatioPercent");
  const cashRatioPercent = hasCashRatio ? finiteNumber(input.cashRatioPercent, "cashRatioPercent", 0, 100) : undefined;

  if (!removeHoldingCodes.length && !upsertHoldings.length && !watchlistActions.length && !hasCashRatio) {
    throw new Error("portfolio change set is empty: provide at least one of upsertHoldings / removeHoldingCodes / watchlistActions / cashRatioPercent（字段名须与 portfolio.apply_changes 的 inputSchema 完全一致；持仓项字段为 code、name、weight、cost、shares、notes）");
  }
  const upsertCodes = new Set(upsertHoldings.map((item) => item.code));
  const duplicateUpserts = upsertHoldings.filter((item, index) => upsertHoldings.findIndex((other) => other.code === item.code) !== index);
  if (duplicateUpserts.length) throw new Error(`upsertHoldings contains duplicate codes: ${[...new Set(duplicateUpserts.map((item) => item.code))].join(",")}`);
  const contradictoryCodes = removeHoldingCodes.filter((code) => upsertCodes.has(code));
  if (contradictoryCodes.length) throw new Error(`cannot remove and upsert the same holding: ${contradictoryCodes.join(",")}`);

  const holdings = [...(current.holdings ?? [])];
  const removedHoldings: PortfolioHolding[] = [];
  for (const code of removeHoldingCodes) {
    const index = holdings.findIndex((holding) => holding.code === code && holding.status !== "closed" && !holding.sell_date);
    if (index < 0) throw new Error(`active holding not found: ${code}`);
    removedHoldings.push(...holdings.splice(index, 1));
  }

  const upsertedHoldings: PortfolioHolding[] = [];
  for (const change of upsertHoldings) {
    const index = holdings.findIndex((holding) => holding.code === change.code);
    const existing = index >= 0 ? holdings[index] : undefined;
    const next: PortfolioHolding = {
      ...existing,
      code: change.code,
      name: change.name,
      status: "open",
      sell_date: null,
      sell_price: null,
      ...(Object.prototype.hasOwnProperty.call(change, "weight") ? { weight: change.weight } : {}),
      ...(Object.prototype.hasOwnProperty.call(change, "cost") ? { cost: change.cost } : {}),
      ...(Object.prototype.hasOwnProperty.call(change, "shares") ? { shares: change.shares } : {}),
      ...(change.notes !== undefined ? { notes: change.notes } : {}),
    };
    if (index >= 0) holdings[index] = next;
    else holdings.push(next);
    upsertedHoldings.push(next);
  }

  const watchlist = [...(current.watchlist ?? [])];
  const actionByCode = new Map<string, "keep" | "remove">();
  for (const action of watchlistActions) {
    if (actionByCode.has(action.code)) throw new Error(`watchlistActions contains duplicate code: ${action.code}`);
    actionByCode.set(action.code, action.action);
  }
  for (const holding of upsertHoldings) {
    if (watchlist.some((item) => item.code === holding.code) && !actionByCode.has(holding.code)) {
      throw new Error(`watchlist action is required when a watched stock becomes a holding: ${holding.code}`);
    }
  }
  const removedWatchlist: PortfolioWatchItem[] = [];
  const keptWatchlistCodes: string[] = [];
  for (const [code, action] of actionByCode) {
    const index = watchlist.findIndex((item) => item.code === code);
    if (index < 0) throw new Error(`watchlist item not found: ${code}`);
    if (action === "remove") removedWatchlist.push(...watchlist.splice(index, 1));
    else keptWatchlistCodes.push(code);
  }

  const currentCash = isRecord(current.cash) ? current.cash : {};
  const nextCash = hasCashRatio ? updatePortfolioCashRatio(currentCash, cashRatioPercent!) : current.cash;
  const next: PortfolioYaml = {
    ...current,
    cash: nextCash,
    holdings,
    watchlist,
    accounts: Array.isArray(current.accounts) ? current.accounts : [],
  };
  const weights = holdings.map((holding) => holding.weight);
  const knownWeights = weights.filter((weight): weight is number => typeof weight === "number" && Number.isFinite(weight));
  const allHoldingWeightsKnown = knownWeights.length === weights.length;
  const finalCashRatio: number | null = hasCashRatio ? (cashRatioPercent ?? null) : portfolioCashRatio(current.cash);
  const holdingWeightPercent = allHoldingWeightsKnown
    ? knownWeights.reduce((sum, weight) => sum + weight, 0)
    : null;
  const complete = allHoldingWeightsKnown && finalCashRatio !== null;
  const totalPercent = complete ? holdingWeightPercent! + finalCashRatio! : null;
  if (complete && Math.abs(totalPercent! - 100) > 0.01) {
    throw new Error(`portfolio allocation must total 100%; holdings=${holdingWeightPercent}, cash=${finalCashRatio}, total=${totalPercent}. Provide an explicit cashRatioPercent or correct holding weights`);
  }

  return {
    expectedLastConfirmedAt,
    current,
    next,
    removedHoldings,
    upsertedHoldings,
    removedWatchlist,
    keptWatchlistCodes,
    allocation: {
      complete,
      holdingWeightPercent,
      cashRatioPercent: finalCashRatio,
      totalPercent,
    },
  };
}

const PORTFOLIO_HOLDING_FIELDS = ["code", "name", "weight", "cost", "shares", "notes"] as const;

type PortfolioHoldingField = (typeof PORTFOLIO_HOLDING_FIELDS)[number];
/** 模型常用的持仓项别名（与登记契约 aliases 同精神）；仅收无歧义的同义键。 */
const PORTFOLIO_HOLDING_ALIASES: Readonly<Record<string, PortfolioHoldingField>> = {
  stockCode: "code",
  symbol: "code",
  stockName: "name",
  costPrice: "cost",
  quantity: "shares",
  note: "notes",
};

function normalizePortfolioHoldingChange(raw: Record<string, unknown>): PortfolioHoldingChange {
  // 常见别名归一到契约字段（契约键优先于别名），其余未知键当场打回并列出允许字段。
  const input: Record<string, unknown> = {};
  const unknownKeys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if ((PORTFOLIO_HOLDING_FIELDS as readonly string[]).includes(key)) input[key] = value;
    else if (!(key in PORTFOLIO_HOLDING_ALIASES)) unknownKeys.push(key);
  }
  for (const [alias, field] of Object.entries(PORTFOLIO_HOLDING_ALIASES)) {
    if (alias in raw && !(field in input)) input[field] = raw[alias];
  }
  if (unknownKeys.length) {
    throw new Error(`upsertHoldings 持仓项存在契约外字段：${unknownKeys.join("、")}；允许的字段：${PORTFOLIO_HOLDING_FIELDS.join("、")}`);
  }
  const code = stringInput(input.code);
  const name = stringInput(input.name);
  if (!code || !/^\d{6}$/.test(code)) throw new Error("upsertHoldings[].code must be a six-digit stock code");
  if (!name) throw new Error(`upsertHoldings name is required for ${code}`);
  const result: PortfolioHoldingChange = { code, name };
  if (Object.prototype.hasOwnProperty.call(input, "weight")) result.weight = nullableFiniteNumber(input.weight, `weight for ${code}`, 0, 100);
  if (Object.prototype.hasOwnProperty.call(input, "cost")) result.cost = nullableFiniteNumber(input.cost, `cost for ${code}`, 0);
  if (Object.prototype.hasOwnProperty.call(input, "shares")) result.shares = nullableFiniteNumber(input.shares, `shares for ${code}`, 0);
  if (Object.prototype.hasOwnProperty.call(input, "notes")) result.notes = stringInput(input.notes) ?? "";
  return result;
}

function normalizePortfolioWatchlistAction(input: Record<string, unknown>): PortfolioWatchlistAction {
  const code = stringInput(input.code);
  if (!code || !/^\d{6}$/.test(code)) throw new Error("watchlistActions[].code must be a six-digit stock code");
  if (input.action !== "keep" && input.action !== "remove") throw new Error(`watchlist action must be keep or remove for ${code}`);
  return { code, action: input.action };
}

function normalizeCodes(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

export function normalizeRecordList(value: unknown, field: string): Record<string, unknown>[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${field}[${index}] must be an object`);
    }
    return item as Record<string, unknown>;
  });
}
