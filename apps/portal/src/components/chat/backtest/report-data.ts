/**
 * 回测报告的数据整形（T-832）：全部是展示层推导——逐字段的取数、格式化与曲线
 * 排布。所有数字都来自运行终态冻结的结果（summary 缓存 + QSSE 明细分节），
 * 前端不重算任何账务；唯一推导的曲线是回撤（由 nav 序列跟踪 running peak 的
 * 展示性百分比），头部的「最大回撤」指标仍取 summary 的值，不在这里算。
 */

import type { LineSeriesOption } from "echarts/charts";

import type { BacktestChartOption } from "./echarts";

export interface NavRow {
  date: string;
  nav: number | null;
  benchmark_nav: number | null;
  excess: number | null;
  account_value: number | null;
  cash: number | null;
  stock_value: number | null;
  turnover: number | null;
  cost: number | null;
  return: number | null;
}

export interface ClosedTradeRow {
  trade_id: string | number;
  symbol: string;
  open_date: string;
  close_date: string | null;
  holding_days: number | null;
  buy_value: number | null;
  sell_value: number | null;
  net_pnl: number | null;
  return_on_cost: number | null;
}

export interface MetricCard {
  key: string;
  label: string;
  value: string;
  /** 正负着色：up 红（A 股口径涨红）、down 绿、无方向不着色。 */
  tone: "up" | "down" | "flat";
  hint?: string;
}

function rowsOf(sections: Record<string, unknown> | null, section: string): Array<Record<string, unknown>> {
  const value = sections?.[section];
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as Array<Record<string, unknown>> : [];
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export function parseNavRows(sections: Record<string, unknown> | null): NavRow[] {
  return rowsOf(sections, "nav").map((row) => ({
    date: str(row.date),
    nav: num(row.nav),
    benchmark_nav: num(row.benchmark_nav),
    excess: num(row.excess),
    account_value: num(row.account_value),
    cash: num(row.cash),
    stock_value: num(row.stock_value),
    turnover: num(row.turnover),
    cost: num(row.cost),
    return: num(row.return),
  })).filter((row) => row.date);
}

export function parseClosedTrades(sections: Record<string, unknown> | null): ClosedTradeRow[] {
  return rowsOf(sections, "closed_trades").map((row) => ({
    trade_id: row.trade_id as string | number,
    symbol: str(row.symbol),
    open_date: str(row.open_date),
    close_date: str(row.close_date) || null,
    holding_days: num(row.holding_days),
    buy_value: num(row.buy_value),
    sell_value: num(row.sell_value),
    net_pnl: num(row.net_pnl),
    return_on_cost: num(row.return_on_cost),
  }));
}

/** 展示性推导：由 nav 序列跟踪 running peak 得到每日回撤百分比（≤0）。 */
export function drawdownSeries(rows: NavRow[]): Array<{ date: string; drawdown: number }> {
  let peak: number | null = null;
  const out: Array<{ date: string; drawdown: number }> = [];
  for (const row of rows) {
    const nav = row.nav;
    if (nav === null) continue;
    peak = peak === null ? nav : Math.max(peak, nav);
    out.push({ date: row.date, drawdown: peak > 0 ? (nav / peak - 1) * 100 : 0 });
  }
  return out;
}

// ---- 格式化 ----

export function formatPct(value: unknown, digits = 2): string {
  const n = num(value);
  if (n === null) return "—";
  return `${n >= 0 ? "" : "-"}${Math.abs(n * 100).toFixed(digits)}%`;
}

/** 输入是 0~1 的比例（0.1235 → "12.35%"）。 */
export function formatRatioPct(value: unknown, digits = 2): string {
  const n = num(value);
  if (n === null) return "—";
  return `${n >= 0 ? "" : "-"}${(Math.abs(n) * 100).toFixed(digits)}%`;
}

/** 输入已经是百分数单位的值（如回撤曲线的 -3.2 → "-3.20%"），不再乘 100。 */
export function formatPercentUnits(value: unknown, digits = 2): string {
  const n = num(value);
  if (n === null) return "—";
  return `${n >= 0 ? "" : "-"}${Math.abs(n).toFixed(digits)}%`;
}

export function formatMoney(value: unknown): string {
  const n = num(value);
  if (n === null) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)} 亿`;
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(2)} 万`;
  return `${sign}${abs.toFixed(2)}`;
}

export function formatSignedMoney(value: unknown): string {
  const n = num(value);
  if (n === null) return "—";
  return n > 0 ? `+${formatMoney(n)}` : formatMoney(n);
}

export function formatNumber(value: unknown): string {
  const n = num(value);
  return n === null ? "—" : String(n);
}

/** 摘要指标是 0~1 的比例还是已乘 100 的百分数，引擎两个口径都可能出现：按量级判断。 */
function ratioLike(value: unknown): number | null {
  const n = num(value);
  if (n === null) return null;
  return Math.abs(n) <= 1.0000001 ? n : n / 100;
}

function toneFor(value: unknown): MetricCard["tone"] {
  const n = num(value) ?? ratioLike(value);
  if (n === null || n === 0) return "flat";
  return n > 0 ? "up" : "down";
}

/** 指标卡：只取 summary 里实际存在的键；胜率无样本（null）显示「—」并注明。 */
export function summaryMetricCards(summary: Record<string, unknown> | null): MetricCard[] {
  if (!summary) return [];
  const cards: MetricCard[] = [];
  const push = (key: string, label: string, value: string, tone: MetricCard["tone"] = "flat", hint?: string) => {
    // 调用点都先判过存在性；带 "—" 占位的卡片（如胜率无样本）是有意保留的口径说明
    cards.push({ key, label, value, tone, hint });
  };
  const totalReturn = ratioLike(summary.total_return);
  if (totalReturn !== null) push("total_return", "累计收益", formatRatioPct(totalReturn), toneFor(totalReturn));
  const annual = ratioLike(summary.annual_return);
  if (annual !== null) push("annual_return", "年化收益", formatRatioPct(annual), toneFor(annual));
  const excess = ratioLike(summary.excess_return);
  if (excess !== null) push("excess_return", "超额收益", formatRatioPct(excess), toneFor(excess));
  const drawdown = ratioLike(summary.max_drawdown);
  if (drawdown !== null) push("max_drawdown", "最大回撤", formatRatioPct(drawdown), "down");
  const sharpe = num(summary.sharpe);
  if (sharpe !== null) push("sharpe", "夏普比率", sharpe.toFixed(2), toneFor(sharpe));
  const tradeWinRate = ratioLike(summary.trade_win_rate);
  // 交易胜率无样本是 null（不是 0）：显示占位并把口径写清楚，避免读成 0%
  if (summary.trade_win_rate === null) {
    push("trade_win_rate", "交易胜率（扣费后）", "—", "flat", "本运行没有已关闭的完整交易周期");
  } else if (tradeWinRate !== null) {
    push("trade_win_rate", "交易胜率（扣费后）", formatRatioPct(tradeWinRate), "flat");
  }
  if (summary.closed_trade_count !== undefined) push("closed_trade_count", "完整交易周期", formatNumber(summary.closed_trade_count));
  const payoff = num(summary.payoff_ratio);
  if (payoff !== null) push("payoff_ratio", "盈亏比", payoff.toFixed(2));
  const profitFactor = num(summary.profit_factor);
  if (profitFactor !== null) push("profit_factor", "Profit Factor", profitFactor.toFixed(2));
  const finalValue = num(summary.final_value);
  if (finalValue !== null) push("final_value", "期末总值", formatMoney(finalValue), toneFor(finalValue));
  const initialCash = num(summary.initial_cash);
  if (initialCash !== null) push("initial_cash", "初始资金", formatMoney(initialCash));
  const totalCost = num(summary.total_cost);
  if (totalCost !== null && totalCost !== 0) push("total_cost", "累计费用", formatMoney(totalCost), "down");
  // 换手率合法值可以大于 1（4.2 = 交易了 4.2 倍净值），不能套 ratioLike 的量级猜测
  const turnover = num(summary.total_turnover);
  if (turnover !== null) push("total_turnover", "累计换手", Math.abs(turnover) <= 1 ? formatRatioPct(turnover) : `${turnover.toFixed(2)} 倍`);
  const volatility = ratioLike(summary.volatility);
  if (volatility !== null) push("volatility", "年化波动率", formatRatioPct(volatility));
  return cards;
}

export interface DataQualityItem {
  code: string;
  impact: string | null;
  remedy: string | null;
}

/**
 * degraded 时逐项取出已允许的近似（代码、影响、补救方式），供报告底部的
 * 「数据口径与说明」展示；succeeded 或没有近似时为空数组。
 */
export function dataQualityItems(run: { status: string; dataQuality: Record<string, unknown> | null }): DataQualityItem[] {
  if (run.status !== "degraded") return [];
  const items = run.dataQuality?.degradations;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (typeof item === "string") return [{ code: item, impact: null, remedy: null }];
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const code = str(record.code);
    return code ? [{ code, impact: str(record.impact) || null, remedy: str(record.remedy) || null }] : [];
  });
}

// ---- 图表 option ----

const AXES = {
  grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
};

export function navChartOption(rows: NavRow[], benchmarkLabel: string | null): BacktestChartOption {
  const dates = rows.map((row) => row.date);
  const series: LineSeriesOption[] = [
    {
      name: "策略净值",
      type: "line",
      data: rows.map((row) => row.nav),
      showSymbol: false,
      lineStyle: { width: 1.6 },
      emphasis: { focus: "series" },
    },
  ];
  if (rows.some((row) => row.benchmark_nav !== null)) {
    series.push({
      name: benchmarkLabel ?? "基准净值",
      type: "line",
      data: rows.map((row) => row.benchmark_nav),
      showSymbol: false,
      lineStyle: { type: "dashed", width: 1.2 },
      emphasis: { focus: "series" },
    });
  }
  return {
    grid: AXES.grid,
    tooltip: { trigger: "axis" },
    legend: { top: 4, textStyle: { fontSize: 11 } },
    xAxis: { type: "category", data: dates, boundaryGap: false },
    yAxis: { type: "value", scale: true, axisLabel: { formatter: (v: number) => v.toFixed(2) } },
    dataZoom: rows.length > 90 ? [{ type: "inside" }, { type: "slider", height: 16, bottom: 2 }] : undefined,
    series,
  };
}

export function drawdownChartOption(rows: NavRow[]): BacktestChartOption {
  const series = drawdownSeries(rows);
  return {
    grid: AXES.grid,
    tooltip: { trigger: "axis", valueFormatter: (v: unknown) => formatPercentUnits(v) },
    xAxis: { type: "category", data: series.map((item) => item.date), boundaryGap: false },
    yAxis: { type: "value", max: 0, axisLabel: { formatter: (v: number) => `${v.toFixed(0)}%` } },
    series: [{
      name: "回撤",
      type: "line",
      data: series.map((item) => Number(item.drawdown.toFixed(4))),
      showSymbol: false,
      areaStyle: { opacity: 0.25 },
      lineStyle: { width: 1.2 },
    }],
  };
}

export function dailyReturnChartOption(rows: NavRow[]): BacktestChartOption {
  return {
    grid: AXES.grid,
    tooltip: { trigger: "axis", valueFormatter: (v: unknown) => formatPercentUnits(v) },
    xAxis: { type: "category", data: rows.map((row) => row.date) },
    yAxis: { type: "value", axisLabel: { formatter: (v: number) => `${v.toFixed(1)}%` } },
    series: [{
      name: "当日收益",
      type: "bar",
      data: rows.map((row) => {
        if (row.return === null) return null;
        const pct = Number((row.return * 100).toFixed(4));
        return { value: pct, itemStyle: { color: pct >= 0 ? "#c0392b" : "#1e8449" } };
      }),
    }],
  };
}

export function closedTradeChartOption(trades: ClosedTradeRow[]): BacktestChartOption {
  return {
    grid: { left: 8, right: 16, top: 12, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      formatter: (params: unknown) => {
        const item = Array.isArray(params) ? params[0] : params;
        const trade = trades[(item as { dataIndex?: number })?.dataIndex ?? 0];
        if (!trade) return "";
        return [
          `${trade.symbol}`,
          `${trade.open_date} ~ ${trade.close_date ?? "未平仓"}（${trade.holding_days ?? "—"} 个交易日）`,
          `净盈亏 ${formatSignedMoney(trade.net_pnl)}`,
          `成本收益率 ${formatPct(trade.return_on_cost)}`,
        ].join("<br/>");
      },
    },
    xAxis: { type: "value", axisLabel: { formatter: (v: number) => formatMoney(v) } },
    yAxis: {
      type: "category",
      data: trades.map((trade, index) => `${trade.symbol} #${index + 1}`).reverse(),
      axisLabel: { fontSize: 10 },
    },
    series: [{
      name: "净盈亏",
      type: "bar",
      data: [...trades].reverse().map((trade) => ({
        value: trade.net_pnl,
        itemStyle: { color: (trade.net_pnl ?? 0) >= 0 ? "#c0392b" : "#1e8449" },
      })),
    }],
  };
}
