"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import type { WorkbookPreviewData } from "@/lib/workbook-preview";
import type { BacktestReportViewResult } from "@/lib/protocol";

import { WorkbookPreviewBody } from "@/components/file-panel/WorkbookPreview";
import { EChart } from "./EChart";
import {
  closedTradeChartOption,
  dailyReturnChartOption,
  dataQualityNote,
  drawdownChartOption,
  formatMoney,
  formatPct,
  formatRatioPct,
  navChartOption,
  parseClosedTrades,
  parseNavRows,
  summaryMetricCards,
  type MetricCard,
} from "./report-data";

interface BacktestReportProps {
  artifactId: string;
  fileName: string;
  /** 已解析的工作簿预览：用户切到「数据表格」或报告数据不可用时展示。 */
  workbook?: WorkbookPreviewData;
  workbookPreviewError?: string;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: BacktestReportViewResult }
  | { kind: "error"; reason: string };

type ViewMode = "report" | "table";

const RESULT_STATUS_LABEL: Record<string, string> = {
  succeeded: "回测完成",
  degraded: "回测完成（含近似）",
  blocked: "准入未通过",
  failed: "运行失败",
  interrupted: "运行被中断",
  queued: "排队中",
  preflighting: "正在检查数据准入",
  running: "回测引擎执行中",
};

function MetricGridView({ cards }: { cards: MetricCard[] }) {
  if (cards.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
      {cards.map((card) => (
        <div key={card.key} className="rounded-lg border border-black/5 bg-white px-3 py-2" title={card.hint}>
          <div className="text-[11px] leading-4 text-[#8e8ea0]">{card.label}</div>
          <div
            className={`mt-0.5 truncate text-base font-semibold leading-6 ${
              card.tone === "up" ? "text-[#c0392b]" : card.tone === "down" ? "text-[#1e8449]" : "text-[#202123]"
            }`}
          >
            {card.value}
          </div>
        </div>
      ))}
    </div>
  );
}

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: string | null }) {
  return (
    <section className="rounded-lg border border-black/5 bg-white p-3">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-[#343541]">{title}</h3>
        {note ? <span className="text-[11px] text-[#8e8ea0]">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** 运行没有可发布结果（未终态/被阻断/失败）时的状态面板：只给状态，不给任何量化数字。 */
function StatusPanel({ data }: { data: BacktestReportViewResult }) {
  const { run } = data;
  return (
    <div className="p-4">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <div className="font-semibold">{RESULT_STATUS_LABEL[run.status] ?? run.status}</div>
        <div className="mt-1 text-xs leading-5 text-amber-800">{run.statusNote}</div>
        {run.error ? (
          <div className="mt-2 text-xs leading-5 text-amber-800">
            {run.error.code}: {run.error.message}
          </div>
        ) : null}
      </div>
      <p className="mt-3 text-xs leading-5 text-[#8e8ea0]">
        该运行还没有可发布的量化结果；图表报告只在回测完成（succeeded/degraded）后可用。运行终态后助手会在对话里汇报，也可以直接下载原始表格。
      </p>
    </div>
  );
}

export function BacktestReport({ artifactId, fileName, workbook, workbookPreviewError }: BacktestReportProps) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [retryNonce, setRetryNonce] = useState(0);
  const [view, setView] = useState<ViewMode>("report");

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    (async () => {
      try {
        const res = await fetch("/api/backtest-report", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ artifactId })
        });
        const json = (await res.json()) as
          | { ok: true; data: BacktestReportViewResult }
          | { ok: false; error: { code: string; message: string } };
        if (cancelled) return;
        if (json.ok) {
          setState({ kind: "ready", data: json.data });
        } else {
          setState({ kind: "error", reason: json.error.message || json.error.code });
        }
      } catch (error) {
        if (cancelled) return;
        setState({ kind: "error", reason: error instanceof Error ? error.message : "读取回测报告失败" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [artifactId, retryNonce]);

  const hasWorkbook = !!workbook;
  const reportData = state.kind === "ready" ? state.data : null;
  const summary = useMemo(
    () => (reportData?.run.summary && typeof reportData.run.summary === "object" ? reportData.run.summary as Record<string, unknown> : null),
    [reportData],
  );
  const cards = useMemo(() => summaryMetricCards(summary), [summary]);
  const navRows = useMemo(() => (reportData ? parseNavRows(reportData.sections) : []), [reportData]);
  const trades = useMemo(() => (reportData ? parseClosedTrades(reportData.sections) : []), [reportData]);
  const qualityNote = reportData ? dataQualityNote(reportData.run) : null;
  const navOption = useMemo(() => (navRows.length > 0 ? navChartOption(navRows, benchmarkLabelOf(summary)) : null), [navRows, summary]);
  const drawdownOption = useMemo(() => (navRows.length > 0 ? drawdownChartOption(navRows) : null), [navRows]);
  const dailyReturnOption = useMemo(() => (navRows.some((row) => row.return !== null) ? dailyReturnChartOption(navRows) : null), [navRows]);
  const tradeOption = useMemo(() => (trades.length > 0 ? closedTradeChartOption(trades) : null), [trades]);

  if (view === "table") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ViewTabs view={view} onChange={setView} reportDisabled={!hasWorkbook} />
        <div className="min-h-0 flex-1">
          {hasWorkbook ? <WorkbookPreviewBody workbook={workbook} /> : (
            <div className="p-6 text-sm text-[#727c75]">{workbookPreviewError ?? "表格预览不可用"}</div>
          )}
        </div>
      </div>
    );
  }

  if (state.kind === "loading") {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[#8e8ea0]" role="status">
        正在读取回测结果…
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ViewTabs view={view} onChange={setView} reportDisabled={!hasWorkbook} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-sm text-[#343541]">图表报告暂不可用：{state.reason}</div>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-md border border-black/10 bg-white px-3 py-1.5 text-xs font-medium text-[#343541] hover:bg-black/5"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              重试
            </button>
            {hasWorkbook ? (
              <button
                type="button"
                className="rounded-md border border-black/10 bg-white px-3 py-1.5 text-xs font-medium text-[#343541] hover:bg-black/5"
                onClick={() => setView("table")}
              >
                查看数据表格
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const { run, sections, sectionsError } = state.data;
  const window_ = summary?.window && typeof summary.window === "object" ? summary.window as Record<string, unknown> : null;
  const benchmarkLabel = benchmarkLabelOf(summary);

  // 未终态/被阻断/失败：只有状态，没有任何量化数字（保留切表格的出口）
  if (!summary) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ViewTabs view={view} onChange={setView} reportDisabled={!hasWorkbook} />
        <div className="min-h-0 flex-1 overflow-auto bg-[#fafafa]">
          <StatusPanel data={state.data} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewTabs view={view} onChange={setView} reportDisabled={!hasWorkbook} />
      <div className="min-h-0 flex-1 overflow-auto bg-[#fafafa] p-3">
        <div className="mb-3 rounded-lg border border-black/5 bg-white p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#343541]">
            <span>{RESULT_STATUS_LABEL[run.status] ?? run.status}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                run.status === "succeeded" ? "bg-[#e8f2ec] text-[#36513e]" : "bg-amber-100 text-amber-900"
              }`}
            >
              {run.status}
            </span>
          </div>
          <div className="mt-1 text-xs leading-5 text-[#8e8ea0]">
            {window_?.start_date
              ? `${String(window_.start_date)} ~ ${String(window_.end_date)}（${String(window_.trading_days ?? "—")} 个交易日）`
              : `最近 ${String(run.request.trading_days ?? "—")} 个交易日`}
            {` · 运行号 ${run.runId}`}
            {run.finishedAt ? ` · 完成于 ${run.finishedAt.slice(0, 16).replace("T", " ")}` : ""}
          </div>
          {qualityNote ? <div className="mt-1 text-xs leading-5 text-amber-800">{qualityNote}</div> : null}
          {sectionsError ? (
            <div className="mt-1 text-xs leading-5 text-amber-800">曲线明细暂不可用：{sectionsError}；指标来自运行终态缓存。</div>
          ) : null}
        </div>

        <div className="space-y-3">
          <MetricGridView cards={cards} />

          {navOption ? (
            <Section title="净值曲线" note={benchmarkLabel ? `${benchmarkLabel}（虚线）` : null}>
              <EChart option={navOption} height={280} ariaLabel="策略净值与基准净值曲线" />
            </Section>
          ) : null}

          {drawdownOption ? (
            <Section title="回撤" note="由每日净值跟踪高点推导；最大回撤数值以上方指标卡为准">
              <EChart option={drawdownOption} height={180} ariaLabel="回撤曲线" />
            </Section>
          ) : null}

          {dailyReturnOption ? (
            <Section title="每日收益">
              <EChart option={dailyReturnOption} height={180} ariaLabel="每日收益柱状图" />
            </Section>
          ) : null}

          {tradeOption ? (
            <Section title="完整交易周期盈亏" note={`${trades.length} 笔已关闭`}>
              <EChart option={tradeOption} height={Math.min(320, Math.max(trades.length * 28 + 40, 120))} ariaLabel="交易周期净盈亏" />
              <TradeTable trades={trades} />
            </Section>
          ) : null}
        </div>

        <p className="mt-3 px-1 text-[11px] leading-5 text-[#8e8ea0]">
          全部数字来自本次运行的终态结果（不可变数据快照），与附件 XLSX 同源；明细（订单/成交/持仓/FIFO 配对）在「数据表格」或下载文件中。回测可复算不等于策略有效。
        </p>
      </div>
    </div>
  );
}

function TradeTable({ trades }: { trades: ReturnType<typeof parseClosedTrades> }) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="responsive-data-table border-collapse text-left text-xs">
        <thead className="bg-[#f4f4f4]">
          <tr>
            <th className="border border-black/5 px-2 py-1 font-semibold">标的</th>
            <th className="border border-black/5 px-2 py-1 font-semibold">开仓日</th>
            <th className="border border-black/5 px-2 py-1 font-semibold">平仓日</th>
            <th className="border border-black/5 px-2 py-1 font-semibold">持有交易日</th>
            <th className="border border-black/5 px-2 py-1 font-semibold">净盈亏</th>
            <th className="border border-black/5 px-2 py-1 font-semibold">成本收益率</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((trade, index) => (
            <tr key={`${trade.trade_id}-${index}`} className="even:bg-[#fafafa]">
              <td className="border border-black/5 px-2 py-1">{trade.symbol}</td>
              <td className="border border-black/5 px-2 py-1">{trade.open_date}</td>
              <td className="border border-black/5 px-2 py-1">{trade.close_date ?? "未平仓"}</td>
              <td className="border border-black/5 px-2 py-1">{trade.holding_days ?? "—"}</td>
              <td className={`border border-black/5 px-2 py-1 ${(trade.net_pnl ?? 0) >= 0 ? "text-[#c0392b]" : "text-[#1e8449]"}`}>
                {formatMoney(trade.net_pnl)}
              </td>
              <td className="border border-black/5 px-2 py-1">{formatPct(trade.return_on_cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ViewTabs({ view, onChange, reportDisabled }: { view: ViewMode; onChange: (view: ViewMode) => void; reportDisabled: boolean }) {
  return (
    <div className="flex shrink-0 gap-1 border-b border-black/10 bg-[#f8faf8] px-3 pt-2" role="tablist" aria-label="回测报告视图">
      <TabButton active={view === "report"} disabled={reportDisabled} label="图表报告" onClick={() => onChange("report")} />
      <TabButton active={view === "table"} disabled={false} label="数据表格" onClick={() => onChange("table")} />
    </div>
  );
}

function TabButton({ active, disabled, label, onClick }: { active: boolean; disabled: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      disabled={disabled}
      className={`border-b-2 px-3 py-2 text-xs ${active ? "border-[#52705f] bg-white font-medium text-[#36513e]" : "border-transparent text-[#727c75] hover:bg-white/70 disabled:opacity-40"}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

/** 摘要里的基准代码（如 SH000300）；没有用基准的运行返回 null。 */
function benchmarkLabelOf(summary: Record<string, unknown> | null): string | null {
  const benchmark = summary?.benchmark;
  return typeof benchmark === "string" && benchmark ? `基准 ${benchmark}` : null;
}
