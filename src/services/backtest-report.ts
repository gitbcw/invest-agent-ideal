/**
 * 回测结果工作簿（T-826）：从 QSSE 的结果分节确定性地生成 XLSX。
 *
 * 数字一律取自持久化的结果分节，模型不参与、也不能重写；同一运行的同一份结果
 * 生成的工作簿内容逐格一致（创建/修改时间取运行的结束时间）。字节不保证一致——
 * 压缩包条目带生成时刻——所以“重复发布”的幂等由发布侧复用已有产物来保证，不靠比对字节。
 * 交付沿用现有的会话附件卡片：发布后由用户在 Portal 上主动保存到「我的文件」。
 */
import ExcelJS from "exceljs";
import type { BacktestQsseClient } from "./backtest-qsse-client.js";
import { QSSE_SECTION_NAMES, type QsseSectionName } from "./backtest-contract.js";
import { BacktestError } from "./backtest-errors.js";

export type BacktestSections = Partial<Record<QsseSectionName, unknown>>;

const PAGE_LIMIT = 1000;
const MAX_PAGES = 200;

/** 把列表分节逐页取全；字典型分节取 data。QSSE 的运行目录丢了就如实报错，不伪造空结果。 */
export async function fetchBacktestSections(client: BacktestQsseClient, qsseRunId: string): Promise<BacktestSections> {
  const sections: BacktestSections = {};
  for (const section of QSSE_SECTION_NAMES) {
    if (section === "all") continue;
    const first = await client.result(qsseRunId, section, 0, PAGE_LIMIT);
    if (Array.isArray(first.items)) {
      const items = [...first.items] as unknown[];
      let page = first.has_more ? 1 : 0;
      while (page > 0 && page < MAX_PAGES) {
        const next = await client.result(qsseRunId, section, page * PAGE_LIMIT, PAGE_LIMIT);
        if (Array.isArray(next.items)) items.push(...next.items);
        // 以最新一页为准决定是否继续（此前误用第一页的 has_more，会对每个分节多发 200 次请求）
        page = next.has_more ? page + 1 : 0;
      }
      sections[section] = items;
    } else {
      sections[section] = first.data ?? null;
    }
  }
  return sections;
}

type Row = Record<string, unknown>;

function rowsOf(sections: BacktestSections, section: QsseSectionName): Row[] {
  const value = sections[section];
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") as Row[] : [];
}

function objectOf(sections: BacktestSections, section: QsseSectionName): Row {
  const value = sections[section];
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

const SHEETS: Array<{ name: string; section: QsseSectionName; columns: Array<[key: string, label: string]> }> = [
  {
    name: "订单", section: "orders",
    columns: [["date", "日期"], ["signal_date", "信号日"], ["symbol", "标的"], ["side", "方向"], ["intent_amount", "意图股数"],
      ["intent_value", "意图金额"], ["status", "状态"], ["deal_amount", "成交股数"], ["deal_value", "成交金额"],
      ["deal_price", "成交价"], ["cost", "费用"], ["slippage_cost", "其中冲击成本"], ["reasons", "未成交原因"]],
  },
  {
    name: "成交", section: "fills",
    columns: [["fill_id", "成交编号"], ["date", "日期"], ["signal_date", "信号日"], ["symbol", "标的"], ["side", "方向"],
      ["amount", "股数"], ["price", "价格"], ["value", "金额"], ["cost", "费用"], ["slippage_cost", "其中冲击成本"]],
  },
  {
    name: "每日净值", section: "nav",
    columns: [["date", "日期"], ["account_value", "账户总值"], ["cash", "现金"], ["stock_value", "持仓市值"], ["nav", "净值"],
      ["return", "当日收益"], ["turnover", "换手率"], ["cost", "当日费用"], ["benchmark_close", "基准收盘"],
      ["benchmark_nav", "基准净值"], ["excess", "超额收益"]],
  },
  {
    name: "持仓", section: "positions",
    columns: [["date", "日期"], ["symbol", "标的"], ["amount", "股数"], ["price", "价格"], ["value", "市值"],
      ["weight", "权重"], ["stale_price", "是否沿用旧价"]],
  },
  {
    name: "完整交易周期", section: "closed_trades",
    columns: [["trade_id", "周期编号"], ["symbol", "标的"], ["open_date", "开仓日"], ["close_date", "平仓日"], ["holding_days", "持有交易日"],
      ["buy_value", "买入金额"], ["sell_value", "卖出金额"], ["buy_cost", "买入费用"], ["sell_cost", "卖出费用"],
      ["net_pnl", "净盈亏"], ["return_on_cost", "成本收益率"], ["lot_count", "配对批次数"]],
  },
  {
    name: "未平仓", section: "open_trades",
    columns: [["symbol", "标的"], ["open_date", "开仓日"], ["amount", "股数"], ["buy_value", "买入金额"], ["buy_cost", "买入费用"],
      ["sell_value", "已卖出金额"], ["sell_cost", "卖出费用"], ["realized_pnl", "已实现盈亏"], ["lot_count", "配对批次数"]],
  },
  {
    name: "冻结判断", section: "judgments",
    columns: [["judgment_id", "判断编号"], ["rule_key", "判断槽"], ["decision_date", "决策日"], ["as_of", "as-of"],
      ["valid_from", "生效起"], ["valid_to", "生效止"], ["instruments", "标的"], ["action", "动作"], ["value", "目标权重"],
      ["rationale", "理由"], ["evidence_refs", "证据引用"], ["model", "生成模型"]],
  },
];

const OVERVIEW_METRICS: Array<[key: string, label: string]> = [
  ["status", "运行状态"], ["initial_cash", "初始资金"], ["final_value", "期末总值"], ["total_return", "累计收益"],
  ["annual_return", "年化收益"], ["benchmark_total_return", "基准收益"], ["excess_return", "超额收益"],
  ["max_drawdown", "最大回撤"], ["max_drawdown_peak", "回撤高点日"], ["max_drawdown_trough", "回撤低点日"],
  ["sharpe", "夏普比率"], ["volatility", "年化波动率"], ["daily_win_rate", "日胜率"], ["trading_days", "交易日数"],
  ["closed_trade_count", "完整交易周期数"], ["trade_win_rate", "交易胜率（扣费后）"], ["avg_win", "平均盈利"],
  ["avg_loss", "平均亏损"], ["payoff_ratio", "盈亏比"], ["profit_factor", "profit factor"], ["gross_profit", "毛盈利"],
  ["gross_loss", "毛亏损"], ["open_trade_count", "期末未平仓周期数"], ["total_turnover", "累计换手"],
  ["total_cost", "累计费用"], ["fill_count", "成交笔数"], ["financial_hash", "财务哈希"],
];

function sideLabel(value: unknown): unknown {
  return value === "buy" ? "买入" : value === "sell" ? "卖出" : value;
}

/** 结果表单元格：方向与标的列表用人读的形式，冻结判断带上生成模型（provenance 由服务端盖章）。 */
function resultCell(row: Row, key: string): unknown {
  if (key === "side") return sideLabel(row[key]);
  if (key === "instruments") return Array.isArray(row[key]) ? (row[key] as unknown[]).join("、") : "";
  if (key === "model") return ((row.provenance as Row | undefined)?.model as Row | undefined)?.id ?? "";
  return cellValue(row, key);
}

function cellValue(row: Row, key: string): unknown {
  const value = row[key];
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => typeof item === "object" ? JSON.stringify(item) : String(item)).join("; ");
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  return value;
}

function addTableSheet(workbook: ExcelJS.Workbook, name: string, columns: Array<[string, string]>, rows: Row[], transform: (row: Row, key: string) => unknown = cellValue): void {
  const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  const header = sheet.addRow(columns.map(([, label]) => label));
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1C7C7D" } };
  header.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  for (const row of rows) sheet.addRow(columns.map(([key]) => transform(row, key)));
  if (rows.length > 0) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + rows.length, column: columns.length } };
  for (let index = 1; index <= columns.length; index += 1) {
    const widest = Math.max(columns[index - 1][1].length, ...rows.slice(0, 500).map((row) => String(transform(row, columns[index - 1][0]) ?? "").length));
    sheet.getColumn(index).width = Math.min(42, Math.max(12, widest * 2 + 2));
  }
}

/** 生成工作簿。generatedAt 取运行的结束时间；同一运行的结果生成逐格一致的工作簿。 */
export async function buildBacktestWorkbook(input: {
  runId: string;
  qsseRunId: string;
  snapshotId: string | null;
  generatedAt: string;
  sections: BacktestSections;
}): Promise<Buffer> {
  if (!input.sections.summary) throw new BacktestError("BACKTEST_RESULT_UNAVAILABLE", "运行没有可发布的结果摘要");
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Invest Agent (Mastra)";
  const stamp = new Date(input.generatedAt);
  workbook.created = Number.isNaN(stamp.getTime()) ? new Date(0) : stamp;
  workbook.modified = workbook.created;

  const summary = objectOf(input.sections, "summary");
  const protocol = objectOf(input.sections, "protocol");
  const definition = (protocol.definition ?? {}) as Row;
  const window = (summary.window ?? protocol.window ?? {}) as Row;
  const account = (protocol.account ?? {}) as Row;
  const overview = workbook.addWorksheet("概览");
  overview.getColumn(1).width = 26;
  overview.getColumn(2).width = 64;
  const intro: Array<[string, unknown]> = [
    ["Invest 运行号", input.runId],
    ["QSSE 运行号", input.qsseRunId],
    ["数据快照", input.snapshotId ?? ""],
    ["策略", `${String(definition.strategy_id ?? "")} @ ${String(definition.version_id ?? "")}${definition.name ? `（${String(definition.name)}）` : ""}`],
    // 引擎会原样带回空的 instruments：没有指定标的就展示市场口径，而不是“0 只指定标的”
    ["股票池", Array.isArray(definition.instruments) && definition.instruments.length > 0 ? `${definition.instruments.length} 只指定标的` : String(definition.market ?? "")],
    ["账户区间", window.start_date ? `${String(window.start_date)} ~ ${String(window.end_date)}（${String(window.trading_days ?? "")} 个交易日）` : ""],
    ["信号区间", window.signal_start_date ? `${String(window.signal_start_date)} ~ ${String(window.signal_end_date)}` : ""],
    ["基准", String(summary.benchmark ?? "未使用")],
    ["账户参数", Object.entries(account).map(([key, value]) => `${key}=${String(value)}`).join("，")],
  ];
  for (const [label, value] of intro) {
    const row = overview.addRow([label, value]);
    row.getCell(1).font = { bold: true };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  }
  overview.addRow([]);
  for (const [key, label] of OVERVIEW_METRICS) {
    if (!(key in summary)) continue;
    const row = overview.addRow([label, cellValue(summary, key)]);
    row.getCell(1).font = { bold: true };
  }
  const orderStats = summary.order_stats;
  if (orderStats && typeof orderStats === "object") {
    for (const [key, value] of Object.entries(orderStats as Row)) overview.addRow([`订单统计·${key}`, value]);
  }
  const degradations = Array.isArray(summary.degradations) ? summary.degradations : [];
  overview.addRow(["数据状态", degradations.length ? `含已允许的近似：${degradations.join("、")}` : "数据合同完整通过"]);

  for (const sheet of SHEETS) {
    addTableSheet(workbook, sheet.name, sheet.columns, rowsOf(input.sections, sheet.section), resultCell);
  }

  // FIFO 批次配对明细：加仓/分批卖出如何归到同一持仓周期
  const lots: Row[] = [];
  for (const trade of rowsOf(input.sections, "closed_trades")) {
    for (const lot of Array.isArray(trade.lots) ? trade.lots as Row[] : []) {
      lots.push({ trade_id: trade.trade_id, symbol: trade.symbol, ...lot });
    }
  }
  addTableSheet(workbook, "FIFO批次配对", [
    ["trade_id", "周期编号"], ["symbol", "标的"], ["buy_date", "买入日"], ["sell_date", "卖出日"], ["amount", "股数"],
    ["buy_price", "买入价"], ["sell_price", "卖出价"], ["buy_cost", "买入费用"], ["sell_cost", "卖出费用"], ["net_pnl", "净盈亏"],
  ], lots);

  const quality = objectOf(input.sections, "data_quality");
  const qualityRows: Row[] = [];
  for (const item of Array.isArray(quality.degradations) ? quality.degradations as Row[] : []) {
    qualityRows.push({ category: "已允许的近似", code: item.code, detail: item.impact, remedy: item.remedy ?? "" });
  }
  const coverage = quality.signal_coverage as Row | undefined;
  if (coverage) {
    for (const [key, value] of Object.entries(coverage)) qualityRows.push({ category: "信号覆盖", code: key, detail: value, remedy: "" });
  }
  for (const [key, value] of Object.entries((quality.order_reason_counts ?? {}) as Row)) {
    qualityRows.push({ category: "未成交原因计数", code: key, detail: value, remedy: "" });
  }
  const stale = quality.stale_valuations as Row | undefined;
  if (stale) {
    qualityRows.push({ category: "停牌估值", code: "count", detail: stale.count, remedy: stale.note ?? "" });
    for (const [key, value] of Object.entries(stale)) {
      if (key !== "count" && key !== "note") qualityRows.push({ category: "停牌估值", code: key, detail: Array.isArray(value) ? (value as unknown[]).join("、") : value, remedy: "" });
    }
  }
  const preflight = objectOf(input.sections, "preflight");
  for (const issue of Array.isArray(preflight.issues) ? preflight.issues as Row[] : []) {
    qualityRows.push({ category: `准入·${String(issue.severity ?? "")}`, code: issue.code, detail: issue.detail, remedy: issue.remedy ?? "" });
  }
  addTableSheet(workbook, "数据质量", [["category", "类别"], ["code", "代码"], ["detail", "说明"], ["remedy", "补救"]], qualityRows);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export function backtestReportFileName(runId: string, finishedAt: string | null | undefined): string {
  const day = /^\d{4}-\d{2}-\d{2}/.test(finishedAt ?? "") ? String(finishedAt).slice(0, 10) : "undated";
  const suffix = runId.replace(/^brun_/, "").replace(/[^A-Za-z0-9]/g, "").slice(-8).padEnd(8, "0");
  return `backtest-${day}-${suffix}.xlsx`;
}
