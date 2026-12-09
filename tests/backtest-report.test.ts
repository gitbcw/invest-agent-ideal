/**
 * T-826 回测报告：工作簿只由结果分节生成，数字原样、字节确定。
 */
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import test from "node:test";
import { backtestReportFileName, buildBacktestWorkbook, fetchBacktestSections } from "../src/services/backtest-report.js";
import type { BacktestQsseClient } from "../src/services/backtest-qsse-client.js";
import type { BacktestSections } from "../src/services/backtest-report.js";

const SECTIONS: BacktestSections = {
  summary: {
    status: "degraded", initial_cash: 1000000, final_value: 623747.75, total_return: -0.376252, trade_win_rate: 0.5, daily_win_rate: 0.48,
    closed_trade_count: 2, max_drawdown: -0.4, max_drawdown_peak: "2024-03-26", max_drawdown_trough: "2024-06-14", order_stats: { intent: 3, filled: 2, partial: 1 },
    degradations: ["approximate_limit"], window: { start_date: "2024-03-26", end_date: "2024-06-17", trading_days: 60, signal_start_date: "2024-03-25", signal_end_date: "2024-06-14" },
    benchmark: "SH000300", financial_hash: "fh_abc", an_unlisted_metric: 42,
  },
  protocol: {
    definition: { strategy_id: "method_1", version_id: "mver_1", name: "动量策略", market: "all", instruments: [] },
    protocol: { selection: { mode: "top_n", top_n: 2, expression: "$close" } },
    account: { initial_cash: 1000000, open_cost: 0.0015 },
    window: { start_date: "2024-03-26", end_date: "2024-06-17", trading_days: 60 },
  },
  orders: [
    { date: "2024-03-26", signal_date: "2024-03-25", symbol: "SH600001", side: "buy", intent_amount: 25000, intent_value: 500000, status: "filled", deal_amount: 25000, deal_value: 500000, deal_price: 20, cost: 750, slippage_cost: 0, reasons: [] },
    { date: "2024-03-26", signal_date: "2024-03-25", symbol: "SH600002", side: "buy", intent_amount: 1660000, intent_value: 49800000, status: "partial", deal_amount: 16600, deal_value: 498000, deal_price: 30, cost: 747, slippage_cost: 0, reasons: ["cash_limit", "lot_rounding"] },
  ],
  fills: [{ fill_id: "f000001", date: "2024-03-26", signal_date: "2024-03-25", symbol: "SH600001", side: "buy", amount: 25000, price: 20, value: 500000, cost: 750, slippage_cost: 0 }],
  nav: [{ date: "2024-03-26", account_value: 998503, cash: 503, stock_value: 998000, nav: 0.998503, return: -0.001497, turnover: 0.997, cost: 1497, benchmark_close: 4000, benchmark_nav: 1, excess: -0.001497 }],
  positions: [{ date: "2024-03-26", symbol: "SH600001", amount: 25000, price: 20, value: 500000, weight: 0.5008, stale_price: false }],
  closed_trades: [{
    trade_id: "t00001", symbol: "SH600001", open_date: "2024-03-26", close_date: "2024-04-10", holding_days: 12, buy_value: 500000, sell_value: 125500,
    buy_cost: 750, sell_cost: 316.25, net_pnl: -374566.25, return_on_cost: -0.74801, lot_count: 2,
    lots: [{ buy_date: "2024-03-26", sell_date: "2024-03-27", amount: 100, buy_price: 20, sell_price: 20, buy_cost: 3, sell_cost: 5, net_pnl: -8 }],
  }],
  open_trades: [{ symbol: "SH600000", open_date: "2024-04-10", amount: 31100, buy_value: 311000, buy_cost: 466.5, sell_value: 0, sell_cost: 0, realized_pnl: 0, lot_count: 0 }],
  judgments: [{ judgment_id: "j1", rule_key: "news", decision_date: "2024-03-25", as_of: "2024-03-25T16:30:00+08:00", valid_from: "2024-03-25", valid_to: null, instruments: ["SH600001"], action: "exclude", value: null, rationale: "负面公告", evidence_refs: [{ ref: "ann:1" }], provenance: { model: { id: "glm-5.3" } }, unknowns: [] }],
  data_quality: {
    status: "degraded", degradations: [{ code: "approximate_limit", impact: "涨跌停近似判定", remedy: "接入真实涨跌停价" }],
    signal_coverage: { signal_days: 60, days_with_targets: 60 }, order_reason_counts: { cash_limit: 1, lot_rounding: 1 },
    stale_valuations: { count: 0, symbols: [], valued_at_stale_price_on_last_day: [], note: "停牌按最近收盘价估值" },
  },
  preflight: { status: "degraded", issues: [{ code: "approximate_limit", severity: "degrading", detail: "近似涨跌停", remedy: "接入真实涨跌停价" }] },
};

const INPUT = { runId: "brun_0123456789abcdef", qsseRunId: "sbr_0123456789abcdefghijklmnop", snapshotId: "sbs_snapshot1", generatedAt: "2024-06-17T08:00:00.000Z" };

async function rowsOf(bytes: Buffer, sheetName: string): Promise<unknown[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet(sheetName);
  assert.ok(sheet, `sheet ${sheetName} exists`);
  return (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => {
    // exceljs 行值既可能是数组也可能是列名映射；报告按位置断言，取第 2 列起。
    assert.ok(Array.isArray(row.values), "row values must be positional");
    return row.values.slice(1);
  });
}

test("the workbook reproduces the sections verbatim with typed numbers", async () => {
  const bytes = await buildBacktestWorkbook({ ...INPUT, sections: SECTIONS });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    "概览", "订单", "成交", "每日净值", "持仓", "完整交易周期", "未平仓", "冻结判断", "FIFO批次配对", "数据质量",
  ]);

  const overview = await rowsOf(bytes, "概览");
  const label = (name: string) => overview.find((row) => row[0] === name)?.[1];
  assert.equal(label("累计收益"), -0.376252, "numbers are typed, not rounded or reformatted");
  assert.equal(label("期末总值"), 623747.75);
  assert.equal(label("交易胜率（扣费后）"), 0.5);
  assert.equal(label("日胜率"), 0.48, "daily win rate is labelled separately from trade win rate");
  assert.equal(label("an_unlisted_metric"), undefined, "only curated metrics appear in the overview");
  assert.match(String(label("策略")), /method_1 @ mver_1（动量策略）/);
  assert.equal(label("股票池"), "all", "an empty instruments list falls back to the market, not '0 只指定标的'");
  assert.match(String(label("账户区间")), /2024-03-26 ~ 2024-06-17（60 个交易日）/);
  assert.match(String(label("数据状态")), /approximate_limit/);

  const orders = await rowsOf(bytes, "订单");
  assert.deepEqual(orders[0], ["日期", "信号日", "标的", "方向", "意图股数", "意图金额", "状态", "成交股数", "成交金额", "成交价", "费用", "其中冲击成本", "未成交原因"]);
  assert.deepEqual(orders[1]?.slice(0, 8), ["2024-03-26", "2024-03-25", "SH600001", "买入", 25000, 500000, "filled", 25000]);
  assert.deepEqual(orders[2]?.slice(0, 4), ["2024-03-26", "2024-03-25", "SH600002", "买入"]);
  assert.equal(orders[2]?.[12], "cash_limit; lot_rounding", "unfilled reasons are listed");
  assert.equal(orders[2]?.[8], 498000);

  const closed = await rowsOf(bytes, "完整交易周期");
  assert.equal(closed[1]?.[9], -374566.25);
  assert.equal(closed[1]?.[10], -0.74801);
  assert.deepEqual((await rowsOf(bytes, "FIFO批次配对"))[1]?.slice(0, 5), ["t00001", "SH600001", "2024-03-26", "2024-03-27", 100]);

  const judgments = await rowsOf(bytes, "冻结判断");
  assert.deepEqual(judgments[1]?.slice(0, 3), ["j1", "news", "2024-03-25"]);
  assert.equal(judgments[1]?.[5], "", "valid_to null renders blank (stays effective)");
  assert.equal(judgments[1]?.[6], "SH600001");
  assert.equal(judgments[1]?.[8], "", "value null renders blank for a non-weight action");
  assert.equal(judgments[1]?.[11], "glm-5.3", "the generating model is recorded for audit");

  const quality = await rowsOf(bytes, "数据质量");
  assert.ok(quality.some((row) => row[0] === "已允许的近似" && row[1] === "approximate_limit"));
  assert.ok(quality.some((row) => row[0] === "未成交原因计数" && row[1] === "cash_limit" && row[2] === 1));
  assert.ok(quality.some((row) => row[0] === "准入·degrading"));
});

test("the same run yields the same workbook content; empty sections are not fabricated", async () => {
  // 字节不保证一致（压缩包条目带生成时刻），不变量是内容逐格一致；重复发布的幂等由发布侧复用产物保证
  const first = await buildBacktestWorkbook({ ...INPUT, sections: SECTIONS });
  const second = await buildBacktestWorkbook({ ...INPUT, sections: structuredClone(SECTIONS) });
  const load = async (bytes: Buffer) => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    return workbook.worksheets.map((sheet) => [sheet.name, (sheet.getRows(1, sheet.rowCount) ?? []).map((row) => row.values)]);
  };
  assert.deepEqual(await load(second), await load(first));

  const sparse = await buildBacktestWorkbook({ ...INPUT, sections: { summary: { status: "blocked", reason: { code: "X", detail: "y" } } } });
  const orders = await rowsOf(sparse, "订单");
  assert.deepEqual(orders, [["日期", "信号日", "标的", "方向", "意图股数", "意图金额", "状态", "成交股数", "成交金额", "成交价", "费用", "其中冲击成本", "未成交原因"]], "no rows when there are none");

  await assert.rejects(
    () => buildBacktestWorkbook({ ...INPUT, sections: { orders: [] } }),
    (error: unknown) => (error as { code?: string }).code === "BACKTEST_RESULT_UNAVAILABLE",
  );
});

test("file names are plain, dated and derived from the run", () => {
  assert.equal(backtestReportFileName("brun_0123456789abcdef", "2024-06-17T08:00:00.000Z"), "backtest-2024-06-17-89abcdef.xlsx");
  assert.equal(backtestReportFileName("brun_x", null), "backtest-undated-x0000000.xlsx", "undated when the run has no finish time");
});

test("fetch pages list sections to the end and keeps dict sections whole", async () => {
  const calls: Array<[string, number, number]> = [];
  const client = {
    async result(_id: string, section = "summary", offset = 0, limit = 100) {
      calls.push([section, offset, limit]);
      if (section === "orders") {
        const all = Array.from({ length: 1502 }, (_, index) => ({ date: String(index) }));
        const items = all.slice(offset, offset + limit);
        return { section, offset, limit, total: all.length, has_more: offset + limit < all.length, items };
      }
      return { section, data: { status: "succeeded" } };
    },
  } as unknown as BacktestQsseClient;
  const sections = await fetchBacktestSections(client, "sbr_x");
  assert.equal((sections.orders as unknown[]).length, 1502);
  assert.deepEqual(calls.filter(([section]) => section === "orders").map(([, offset]) => offset), [0, 1000], "paged with the engine's page limit");
  assert.deepEqual(Object.keys(sections).sort(), ["closed_trades", "data_quality", "fills", "judgments", "nav", "open_trades", "orders", "positions", "preflight", "protocol", "summary"]);
});
