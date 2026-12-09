"use client";

import { useEffect, useMemo, useState } from "react";

import type { BacktestReportViewResult } from "@/lib/protocol";

import { EChart } from "./EChart";
import {
  closedTradeChartOption,
  dailyReturnChartOption,
  dataQualityItems,
  drawdownChartOption,
  formatMoney,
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
}

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; data: BacktestReportViewResult }
  | { kind: "error"; reason: string };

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
        该运行还没有可发布的量化结果；图表报告只在回测完成（succeeded/degraded）后可用。运行终态后助手会在对话里汇报。
      </p>
    </div>
  );
}

function NoteGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-[#5b5c66]">{title}</div>
      <div className="space-y-1 text-xs leading-5 text-[#8e8ea0]">{children}</div>
    </div>
  );
}

function NoteLine({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mr-1.5 text-[#727c75]">{label}</span>
      {children}
    </div>
  );
}

/**
 * 报告底部「数据口径与说明」：近似、数据截止、指标口径、运行参数与运行信息。
 * 这些是读数的边界条件，放在图表之后，第一眼留给回测结果本身。
 */
function ReportNotes({ data }: { data: BacktestReportViewResult }) {
  const { run } = data;
  const approximations = useMemo(() => dataQualityItems(run), [run]);
  const quality = run.dataQuality ?? {};
  const dataAsOf = typeof quality.data_as_of === "string" && quality.data_as_of ? quality.data_as_of : null;
  const account = run.request.account ?? {};
  const readAccountRatio = (key: string) => (typeof account[key] === "number" ? formatRatioPct(account[key]) : null);
  const openCost = readAccountRatio("open_cost");
  const closeCost = readAccountRatio("close_cost");
  const initialCash = typeof summaryNumber(account.initial_cash) === "number" ? formatMoney(account.initial_cash) : null;
  const finishedAt = run.finishedAt ? run.finishedAt.slice(0, 16).replace("T", " ") : null;

  return (
    <section className="rounded-lg border border-black/5 bg-white p-3" aria-label="数据口径与说明">
      <h3 className="mb-2 text-sm font-semibold text-[#343541]">数据口径与说明</h3>
      <div className="space-y-3">
        <NoteGroup title="数据近似">
          {approximations.length > 0 ? (
            approximations.map((item) => (
              <div key={item.code} className={item.impact || item.remedy ? "text-amber-800" : undefined}>
                <div>
                  <span className="font-mono">{item.code}</span>
                </div>
                {item.impact ? <div>{item.impact}</div> : null}
                {item.remedy ? <div>补救：{item.remedy}</div> : null}
              </div>
            ))
          ) : run.status === "degraded" ? (
            <div className="text-amber-800">本次结果含已允许的近似，明细见下载的 XLSX 数据质量表。</div>
          ) : (
            <div>数据合同检查通过，本次结果不含近似。</div>
          )}
        </NoteGroup>

        <NoteGroup title="指标口径">
          <div>全部数字来自本次运行的终态结果（不可变数据快照），与附件 XLSX 同源，前端不重算账务。</div>
          <div>回撤曲线由每日净值跟踪高点推导；最大回撤以指标卡为准。</div>
          <div>交易胜率按扣费后的完整交易周期计算；完整交易周期盈亏图只统计已平仓周期。</div>
          <div>红涨绿跌。</div>
          <div>逐笔交易明细、订单、成交与持仓在下载的 XLSX 中。</div>
        </NoteGroup>

        <NoteGroup title="运行口径">
          {dataAsOf ? <NoteLine label="数据截止">{dataAsOf}</NoteLine> : null}
          {initialCash ? <NoteLine label="初始资金">{initialCash}</NoteLine> : null}
          {openCost || closeCost ? (
            <NoteLine label="交易成本">
              买入 {openCost ?? "—"} / 卖出 {closeCost ?? "—"}
            </NoteLine>
          ) : null}
          <NoteLine label="基准">{typeof run.request.benchmark === "string" && run.request.benchmark ? run.request.benchmark : "未使用"}</NoteLine>
        </NoteGroup>

        <NoteGroup title="运行信息">
          <NoteLine label="运行号">
            <span className="font-mono">{run.runId}</span>
          </NoteLine>
          <NoteLine label="协议">
            <span className="font-mono">{run.protocolId}</span>
          </NoteLine>
          {finishedAt ? <NoteLine label="完成时间">{finishedAt}</NoteLine> : null}
          {run.replayOfRunId ? (
            <NoteLine label="重放自">
              <span className="font-mono">{run.replayOfRunId}</span>
            </NoteLine>
          ) : null}
        </NoteGroup>

        <p className="text-[11px] leading-5 text-[#a0a0aa]">回测可复算不等于策略有效。</p>
      </div>
    </section>
  );
}

function summaryNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function BacktestReport({ artifactId }: BacktestReportProps) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    // 主体自带 try/catch；这里不等待。
    void (async () => {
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

  const reportData = state.kind === "ready" ? state.data : null;
  const summary = useMemo(
    () => (reportData?.run.summary && typeof reportData.run.summary === "object" ? reportData.run.summary as Record<string, unknown> : null),
    [reportData],
  );
  const cards = useMemo(() => summaryMetricCards(summary), [summary]);
  const navRows = useMemo(() => (reportData ? parseNavRows(reportData.sections) : []), [reportData]);
  const trades = useMemo(() => (reportData ? parseClosedTrades(reportData.sections) : []), [reportData]);
  const navOption = useMemo(() => (navRows.length > 0 ? navChartOption(navRows, benchmarkLabelOf(summary)) : null), [navRows, summary]);
  const drawdownOption = useMemo(() => (navRows.length > 0 ? drawdownChartOption(navRows) : null), [navRows]);
  const dailyReturnOption = useMemo(() => (navRows.some((row) => row.return !== null) ? dailyReturnChartOption(navRows) : null), [navRows]);
  const tradeOption = useMemo(() => (trades.length > 0 ? closedTradeChartOption(trades) : null), [trades]);

  if (state.kind === "loading") {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[#8e8ea0]" role="status">
        正在读取回测结果…
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="text-sm text-[#343541]">图表报告暂不可用：{state.reason}</div>
        <button
          type="button"
          className="rounded-md border border-black/10 bg-white px-3 py-1.5 text-xs font-medium text-[#343541] hover:bg-black/5"
          onClick={() => setRetryNonce((n) => n + 1)}
        >
          重试
        </button>
        <div className="text-xs text-[#8e8ea0]">完整数据可从上方下载 XLSX 查看。</div>
      </div>
    );
  }

  const { run, sectionsError } = state.data;
  const window_ = summary?.window && typeof summary.window === "object" ? summary.window as Record<string, unknown> : null;
  const benchmarkLabel = benchmarkLabelOf(summary);

  // 未终态/被阻断/失败：只有状态，没有任何量化数字
  if (!summary) {
    return (
      <div className="h-full overflow-auto bg-[#fafafa]">
        <StatusPanel data={state.data} />
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto bg-[#fafafa] p-3">
      {/* 第一眼：状态与区间，紧接着就是指标卡与图表 */}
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
        </div>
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
          </Section>
        ) : null}

        {sectionsError ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-800">
            曲线明细暂不可用：{sectionsError}；以上指标来自运行终态缓存。
          </div>
        ) : null}

        <ReportNotes data={state.data} />
      </div>
    </div>
  );
}

/** 摘要里的基准代码（如 SH000300）；没有用基准的运行返回 null。 */
function benchmarkLabelOf(summary: Record<string, unknown> | null): string | null {
  const benchmark = summary?.benchmark;
  return typeof benchmark === "string" && benchmark ? `基准 ${benchmark}` : null;
}
