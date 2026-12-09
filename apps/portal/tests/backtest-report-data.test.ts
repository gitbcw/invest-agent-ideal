import assert from "node:assert/strict";
import { test } from "node:test";

import {
  closedTradeChartOption,
  dailyReturnChartOption,
  dataQualityItems,
  drawdownChartOption,
  drawdownSeries,
  formatMoney,
  formatPct,
  formatRatioPct,
  navChartOption,
  parseClosedTrades,
  parseNavRows,
  summaryMetricCards,
} from "../src/components/chat/backtest/report-data";

/**
 * 回测报告数据层（T-832）：终态数据的展示整形与格式化。
 * 只验证数据映射与口径（null 胜率、红涨绿跌、比例 vs 百分数），不验证 ECharts 渲染；
 * 账务数字全部来自运行终态，这里不做任何重算断言。
 */

const NAV_ROWS = [
  { date: "2026-10-05", nav: 1, benchmark_nav: 1, excess: 0, account_value: 1000000, cash: 80000, stock_value: 920000, turnover: 0.4, cost: 40, return: 0.01 },
  { date: "2026-10-06", nav: 1.05, benchmark_nav: 1.004, excess: 4.6, account_value: 1050000, cash: 84000, stock_value: 966000, turnover: 0.2, cost: 35, return: 0.05 },
  { date: "2026-10-07", nav: 1.02, benchmark_nav: 1.008, excess: 1.2, account_value: 1020000, cash: 81600, stock_value: 938400, turnover: 0.3, cost: 36, return: -0.02857 },
  { date: "2026-10-08", nav: 1.06, benchmark_nav: 1.01, excess: 5, account_value: 1060000, cash: 84800, stock_value: 975200, turnover: 0.25, cost: 38, return: 0.03922 },
];

test("parseNavRows/parseClosedTrades 只收对象行，非法输入返回空数组", () => {
  assert.equal(parseNavRows(null).length, 0);
  assert.equal(parseNavRows({ nav: "not-array" }).length, 0);
  assert.equal(parseNavRows({ nav: [null, "x", { date: "2026-10-05", nav: 1 }] }).length, 1);
  assert.equal(parseClosedTrades(null).length, 0);
  assert.equal(parseClosedTrades({ closed_trades: [{ trade_id: 1, symbol: "SH600519", open_date: "2026-10-06" }] }).length, 1);
});

test("drawdownSeries 跟踪 running peak，回撤 ≤ 0", () => {
  const rows = parseNavRows({ nav: NAV_ROWS });
  const drawdown = drawdownSeries(rows);
  assert.deepEqual(drawdown.map((item) => item.date), ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08"]);
  const [peakDay, peakFollow, dropDay, newPeak] = drawdown;
  assert.ok(peakDay && peakFollow && dropDay && newPeak);
  assert.equal(peakDay.drawdown, 0);
  assert.ok(peakFollow.drawdown === 0, "peak day has no drawdown");
  assert.ok(dropDay.drawdown < 0);
  assert.ok(Math.abs(dropDay.drawdown - (1.02 / 1.05 - 1) * 100) < 1e-9);
  assert.ok(newPeak.drawdown === 0, "new peak resets drawdown");
});

test("summaryMetricCards：比例口径按量级换算，null 胜率给占位与口径说明", () => {
  const cards = summaryMetricCards({
    total_return: 0.1235,
    annual_return: 287,   // 已乘 100 的百分数口径
    max_drawdown: -0.0421,
    sharpe: 1.86,
    trade_win_rate: null,
    closed_trade_count: 6,
    final_value: 1123456.78,
    initial_cash: 1000000,
    total_cost: 0,        // 0 费用不占卡片
    total_turnover: 4.2,
  });
  const byKey = new Map(cards.map((card) => [card.key, card]));
  assert.equal(byKey.get("total_return")?.value, "12.35%");
  assert.equal(byKey.get("total_return")?.tone, "up");
  assert.equal(byKey.get("annual_return")?.value, "287.00%");
  assert.equal(byKey.get("max_drawdown")?.value, "-4.21%");
  assert.equal(byKey.get("max_drawdown")?.tone, "down");
  assert.equal(byKey.get("sharpe")?.value, "1.86");
  assert.equal(byKey.get("trade_win_rate")?.value, "—");
  assert.match(byKey.get("trade_win_rate")?.hint ?? "", /没有已关闭的完整交易周期/);
  assert.equal(byKey.get("final_value")?.value, "112.35 万");
  assert.equal(byKey.get("total_cost"), undefined);
  assert.equal(byKey.get("total_turnover")?.value, "4.20 倍", "换手率大于 1 显示为倍数，不做量级猜测");
});

test("summaryMetricCards：正负着色与空摘要", () => {
  const cards = summaryMetricCards({ total_return: -0.02, excess_return: 0 });
  const byKey = new Map(cards.map((card) => [card.key, card]));
  assert.equal(byKey.get("total_return")?.tone, "down");
  assert.equal(byKey.get("excess_return")?.tone, "flat");
  assert.equal(summaryMetricCards(null).length, 0);
  assert.equal(summaryMetricCards({}).length, 0);
});

test("dataQualityItems：degraded 逐项带影响与补救，其余为空", () => {
  assert.deepEqual(dataQualityItems({ status: "succeeded", dataQuality: null }), []);
  assert.deepEqual(
    dataQualityItems({
      status: "degraded",
      dataQuality: { degradations: [{ code: "approximate_limit", impact: "涨跌停近似判定", remedy: "接入真实涨跌停价" }, { code: "qfq_accounting" }, "bare_code", null, { impact: "没有代码" }] },
    }),
    [
      { code: "approximate_limit", impact: "涨跌停近似判定", remedy: "接入真实涨跌停价" },
      { code: "qfq_accounting", impact: null, remedy: null },
      { code: "bare_code", impact: null, remedy: null },
    ],
  );
  assert.deepEqual(dataQualityItems({ status: "degraded", dataQuality: { degradations: [] } }), []);
  assert.deepEqual(dataQualityItems({ status: "degraded", dataQuality: null }), []);
});

test("图表 option：基准线只在有基准数据时出现，着色按红涨绿跌", () => {
  const rows = parseNavRows({ nav: NAV_ROWS });
  const navOption = navChartOption(rows, "基准 SH000300");
  const navSeries = navOption.series as Array<{ name: string }>;
  assert.equal(navSeries.length, 2);
  const benchmark = navSeries[1];
  assert.ok(benchmark);
  assert.equal(benchmark.name, "基准 SH000300");
  const navOptionNoBenchmark = navChartOption(rows.map((row) => ({ ...row, benchmark_nav: null })), null);
  assert.equal(((navOptionNoBenchmark.series as unknown[]).length), 1);

  const daily = dailyReturnChartOption(rows) as { series: Array<{ data: Array<{ value: number; itemStyle: { color: string } } | null> }> };
  const dailySeries = daily.series[0];
  assert.ok(dailySeries);
  const points = dailySeries.data.filter(Boolean) as Array<{ value: number; itemStyle: { color: string } }>;
  assert.equal(points.length, 4);
  const firstPoint = points[0];
  const thirdPoint = points[2];
  assert.ok(firstPoint && thirdPoint);
  assert.equal(firstPoint.itemStyle.color, "#c0392b", "上涨为红");
  assert.equal(thirdPoint.itemStyle.color, "#1e8449", "下跌为绿");

  const drawdown = drawdownChartOption(rows);
  assert.ok(drawdown.series);

  const trades = parseClosedTrades({ closed_trades: [
    { trade_id: 1, symbol: "SH600519", open_date: "2026-10-06", close_date: "2026-10-16", net_pnl: 8325.75 },
    { trade_id: 2, symbol: "SZ000858", open_date: "2026-10-06", close_date: "2026-10-20", net_pnl: -9145.5 },
  ] });
  const tradeOption = closedTradeChartOption(trades) as { series: Array<{ data: Array<{ value: number | null; itemStyle: { color: string } }> }> };
  const tradeSeries = tradeOption.series[0];
  assert.ok(tradeSeries);
  const [firstTrade, secondTrade] = tradeSeries.data;
  assert.ok(firstTrade && secondTrade);
  assert.equal(firstTrade.itemStyle.color, "#1e8449", "亏损为绿（y 轴反转后第一位是最后一条交易）");
  assert.equal(secondTrade.itemStyle.color, "#c0392b");
});

test("格式化：比例/金额/符号", () => {
  assert.equal(formatRatioPct(0.1235), "12.35%");
  assert.equal(formatRatioPct(-0.0421), "-4.21%");
  assert.equal(formatPct(0.0489), "4.89%");
  assert.equal(formatPct(null), "—");
  assert.equal(formatMoney(1123456.78), "112.35 万");
  assert.equal(formatMoney(-986.59), "-986.59");
  assert.equal(formatMoney(250000000), "2.50 亿");
});
