import type { BacktestReportViewResult, BacktestRunListItem } from "@/lib/protocol";

/** mock 回测运行号：报告夹具与 ARTIFACT_GET 标记共用。 */
export const MOCK_BACKTEST_RUN_ID = "brun_mock0000000000000000000001";

/** mock 产物 id 前缀：chat-artifacts 的 backtest 模式。 */
export const MOCK_BACKTEST_ARTIFACT_PREFIX = "mock_chat_backtest_";

/** 40 个交易日的夹具净值曲线：先涨后回再修复，回撤幅度与 summary 对得上。 */
function buildNavRows(): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  let nav = 1;
  let benchmark = 1;
  const daily = [0.012, 0.008, -0.004, 0.015, 0.01, -0.002, 0.006, 0.011, -0.006, 0.009,
    0.007, -0.012, -0.008, 0.004, -0.01, 0.013, 0.006, 0.009, -0.003, 0.011,
    0.008, 0.005, -0.007, 0.012, 0.004, -0.005, 0.01, 0.007, -0.002, 0.013,
    0.006, -0.004, 0.009, 0.011, 0.003, -0.006, 0.008, 0.005, 0.012, 0.007];
  for (const [index, change] of daily.entries()) {
    nav *= 1 + change;
    benchmark *= 1 + change * 0.6 + 0.0004;
    const date = new Date(Date.UTC(2026, 9, 5) + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    rows.push({
      date,
      account_value: Number((1000000 * nav).toFixed(2)),
      cash: Number((1000000 * nav * 0.08).toFixed(2)),
      stock_value: Number((1000000 * nav * 0.92).toFixed(2)),
      nav: Number(nav.toFixed(6)),
      return: change,
      turnover: Number((0.35 + (index % 7) * 0.05).toFixed(3)),
      cost: Number((nav * 40).toFixed(2)),
      benchmark_close: null,
      benchmark_nav: Number(benchmark.toFixed(6)),
      excess: Number(((nav - benchmark) * 100).toFixed(4)),
    });
  }
  return rows;
}

function buildClosedTrades(): Array<Record<string, unknown>> {
  return [
    { trade_id: 1, symbol: "SH600519", open_date: "2026-10-06", close_date: "2026-10-16", holding_days: 8, buy_value: 170000, sell_value: 178500, buy_cost: 85, sell_cost: 89.25, net_pnl: 8325.75, return_on_cost: 0.0489, lot_count: 1 },
    { trade_id: 2, symbol: "SZ000858", open_date: "2026-10-06", close_date: "2026-10-20", holding_days: 11, buy_value: 150000, sell_value: 141000, buy_cost: 75, sell_cost: 70.5, net_pnl: -9145.5, return_on_cost: -0.0609, lot_count: 1 },
    { trade_id: 3, symbol: "SH601318", open_date: "2026-10-09", close_date: "2026-10-27", holding_days: 13, buy_value: 165000, sell_value: 173250, buy_cost: 82.5, sell_cost: 86.63, net_pnl: 8080.87, return_on_cost: 0.0487, lot_count: 2 },
    { trade_id: 4, symbol: "SZ300750", open_date: "2026-10-14", close_date: "2026-10-30", holding_days: 12, buy_value: 180000, sell_value: 168480, buy_cost: 90, sell_cost: 84.24, net_pnl: -11424.24, return_on_cost: -0.0634, lot_count: 1 },
    { trade_id: 5, symbol: "SH600036", open_date: "2026-10-21", close_date: "2026-11-06", holding_days: 12, buy_value: 158000, sell_value: 166900, buy_cost: 79, sell_cost: 83.45, net_pnl: 8737.55, return_on_cost: 0.055, lot_count: 1 },
    { trade_id: 6, symbol: "SH688111", open_date: "2026-10-28", close_date: "2026-11-12", holding_days: 11, buy_value: 172000, sell_value: 183040, buy_cost: 86, sell_cost: 91.52, net_pnl: 10962.48, return_on_cost: 0.0635, lot_count: 1 },
  ];
}

/** 与夹具工作簿概览一致的终态摘要。 */
function buildSummary(): Record<string, unknown> {
  return {
    status: "succeeded",
    initial_cash: 1000000,
    final_value: 1123456.78,
    total_return: 0.1235,
    annual_return: 2.87,
    benchmark_total_return: 0.0621,
    excess_return: 0.0614,
    max_drawdown: -0.0421,
    max_drawdown_peak: "2026-10-22",
    max_drawdown_trough: "2026-10-28",
    sharpe: 1.86,
    volatility: 0.1893,
    daily_win_rate: 0.725,
    trading_days: 40,
    closed_trade_count: 6,
    trade_win_rate: 0.6667,
    avg_win: 9026.66,
    avg_loss: -10284.87,
    payoff_ratio: 0.878,
    profit_factor: 1.32,
    gross_profit: 36106.65,
    gross_loss: -20569.74,
    open_trade_count: 0,
    total_turnover: 4.2,
    total_cost: 986.59,
    fill_count: 24,
    financial_hash: "fh_mockfixture0000000000000000000000000000",
    benchmark: "SH000300",
    window: { start_date: "2026-10-05", end_date: "2026-11-28", trading_days: 40, signal_start_date: "2026-10-05", signal_end_date: "2026-11-27" },
    degradations: [],
    order_stats: { intent: 24, filled: 24, partial: 0, rejected: 0 },
  };
}

/** BACKTEST_REPORT_GET 的夹具：40 日净值 + 6 个完整交易周期 + 终态摘要。 */
export function buildMockBacktestReport(_artifactId: string): BacktestReportViewResult {
  return {
    run: {
      runId: MOCK_BACKTEST_RUN_ID,
      protocolId: "bproto_mock0001",
      status: "succeeded",
      statusNote: "回测完成，数据合同完整通过",
      request: { trading_days: 40, benchmark: "SH000300", data_policy: { mode: "strict", allow: [] }, account: { initial_cash: 1000000 } },
      qsseRunId: "sbr_mock000000000000000000000001",
      snapshotId: "sbs_mock0001",
      replayOfRunId: null,
      financialHash: "fh_mockfixture0000000000000000000000000000",
      summary: buildSummary(),
      dataQuality: { degradations: [] },
      error: null,
      conversationId: null,
      createdAt: "2026-11-28T08:00:00.000Z",
      updatedAt: "2026-11-28T08:01:10.000Z",
      startedAt: "2026-11-28T08:00:05.000Z",
      finishedAt: "2026-11-28T08:01:08.000Z",
      publishedAt: "2026-11-28T08:01:10.000Z"
    },
    sections: {
      nav: buildNavRows(),
      closed_trades: buildClosedTrades(),
      orders: [],
      fills: [],
      positions: [],
      open_trades: [],
    }
  };
}

/** 只有对话真的产出回测报告后，列表才派生一条有报告和一条无报告运行。 */
export function buildMockBacktestRuns(artifactId: string): BacktestRunListItem[] {
  const { run } = buildMockBacktestReport(artifactId);
  return [
    { ...run, strategyName: "主策略 · 趋势跟踪", artifactId },
    {
      ...run,
      runId: "brun_mock0000000000000000000002",
      status: "running",
      statusNote: "回测仍在运行，报告尚未发布",
      summary: null,
      qsseRunId: null,
      financialHash: null,
      finishedAt: null,
      publishedAt: null,
      strategyName: "主策略 · 数据检查中",
      artifactId: null,
    },
  ];
}
