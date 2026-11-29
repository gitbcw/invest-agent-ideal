"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";

import type {
  ReviewColumn,
  ReviewQualityIssue,
  ReviewRowDetail,
  ReviewRowSummary,
  ReviewTableSummary,
  ReviewTableSlice,
} from "@/lib/protocol";
import { useAppNavigate } from "@/lib/app-navigation";
import { fetchReviewRow, fetchReviewRows, fetchReviewTables } from "./review-api";
import {
  RANGE_OPTIONS,
  TREND_MAX_SERIES,
  defaultTrendNames,
  flaggedDates,
  formatValue,
  namesInSlice,
  pickMetric,
  rangeBounds,
  rowsForDate,
  type RangeKey,
} from "./review-data";

// ECharts 只在浏览器里按需加载：不进首屏包，也不参与服务端渲染。三个图表落在同一个分包里。
const chartLoading = (height: number) => function ChartLoading() { return <ChartSkeleton height={height} label="图表加载中" />; };
const RankChart = dynamic(() => import("./ReviewCharts").then((module) => module.RankChart), { ssr: false, loading: chartLoading(220) });
const TrendChart = dynamic(() => import("./ReviewCharts").then((module) => module.TrendChart), { ssr: false, loading: chartLoading(300) });
const HeatmapChart = dynamic(() => import("./ReviewCharts").then((module) => module.HeatmapChart), { ssr: false, loading: chartLoading(260) });

const ISSUE_LABELS: Record<ReviewQualityIssue["kind"], string> = {
  layout_mismatch: "与表头布局不一致，仅还原了日期、行业与涨跌幅，其余数值留空",
  unparsed_number: "单元格不是数字，已按缺失处理",
  missing_values: "原始表里就是缺失标记",
  role_conflict: "不同月份的列形态不一致，已按文本处理、不出图",
  skipped_rows: "无法识别为数据行，已跳过",
  parse_failed: "工作簿解析失败",
};

interface UrlState {
  task?: string;
  range?: RangeKey;
  metric?: string;
  date?: string;
  industry?: string[];
}

function readUrlState(): UrlState {
  if (typeof window === "undefined") return {};
  const params = new URLSearchParams(window.location.search);
  const range = params.get("range");
  const industry = params.get("industry");
  return {
    task: params.get("task") || undefined,
    range: RANGE_OPTIONS.some((item) => item.key === range) ? (range as RangeKey) : undefined,
    metric: params.get("metric") || undefined,
    date: params.get("date") || undefined,
    industry: industry ? industry.split(",").map((item) => item.trim()).filter(Boolean) : undefined,
  };
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function dateLabel(date: string): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return date;
  const weekday = WEEKDAYS[new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()];
  return `${match[2]}-${match[3]} ${weekday}`;
}

export function ReviewShell({ username }: { username: string }) {
  const appNavigate = useAppNavigate();
  const [tables, setTables] = useState<ReviewTableSummary[] | null>(null);
  const [tablesError, setTablesError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  const [rangeKey, setRangeKey] = useState<RangeKey>("20d");
  const [metricKey, setMetricKey] = useState("");
  const [taskId, setTaskId] = useState("");
  const [date, setDate] = useState("");
  // null = 还没选过，按最新交易日自动取前几个行业。
  const [trendNames, setTrendNames] = useState<string[] | null>(null);
  const [urlApplied, setUrlApplied] = useState(false);

  const [slice, setSlice] = useState<ReviewTableSlice | null>(null);
  const [sliceLoading, setSliceLoading] = useState(false);
  // 已发起请求的键放 ref：放进依赖会让键更新触发上一次的清理，把在途请求判成已取消。
  const sliceKeyRef = useRef("");
  const [sliceError, setSliceError] = useState("");

  const [detail, setDetail] = useState<DetailState | null>(null);

  useEffect(() => {
    let cancelled = false;
    setTables(null);
    setTablesError("");
    fetchReviewTables()
      .then((items) => { if (!cancelled) setTables(items); })
      .catch((error: unknown) => { if (!cancelled) setTablesError(error instanceof Error ? error.message : "加载失败"); });
    return () => { cancelled = true; };
  }, [reloadToken]);

  // 深链参数只在进入时读一次，之后以页面状态为准并写回地址栏。
  useEffect(() => {
    const state = readUrlState();
    if (state.range) setRangeKey(state.range);
    if (state.metric) setMetricKey(state.metric);
    if (state.task) setTaskId(state.task);
    if (state.date) setDate(state.date);
    if (state.industry) setTrendNames(state.industry.slice(0, TREND_MAX_SERIES));
    setUrlApplied(true);
  }, []);

  const summary: ReviewTableSummary | undefined = useMemo(() => {
    if (!tables) return undefined;
    return tables.find((item) => item.task.taskId === taskId) ?? tables[0];
  }, [tables, taskId]);

  const metric: ReviewColumn | undefined = useMemo(
    () => pickMetric(summary?.columns ?? [], metricKey),
    [summary, metricKey],
  );
  const numberColumns = summary?.columns.filter((column) => column.role === "number") ?? [];
  const textColumns = summary?.columns.filter((column) => column.role === "text") ?? [];
  const bounds = useMemo(() => rangeBounds(summary?.dates ?? [], rangeKey), [summary, rangeKey]);

  useEffect(() => {
    if (!summary || !bounds.from) { setSlice(null); sliceKeyRef.current = ""; return; }
    const key = `${summary.task.taskId}|${bounds.from}|${bounds.to}|${reloadToken}`;
    if (key === sliceKeyRef.current) return;
    sliceKeyRef.current = key;
    let cancelled = false;
    setSliceLoading(true);
    setSliceError("");
    fetchReviewRows(summary.task.taskId, bounds)
      .then((result) => { if (!cancelled) setSlice(result); })
      .catch((error: unknown) => { if (!cancelled) setSliceError(error instanceof Error ? error.message : "加载失败"); })
      .finally(() => { if (!cancelled) setSliceLoading(false); });
    return () => { cancelled = true; };
  }, [summary, bounds, reloadToken]);

  const dates = slice?.dates ?? [];
  const rows = slice?.rows ?? [];
  const metricKeyForData = metric?.key ?? "";
  const names = useMemo(() => namesInSlice(rows, metricKeyForData), [rows, metricKeyForData]);
  const flagged = useMemo(() => flaggedDates(rows), [rows]);
  const activeDate = dates.includes(date) ? date : (dates[dates.length - 1] ?? "");
  const dayRows = useMemo(() => rowsForDate(rows, activeDate), [rows, activeDate]);
  const autoTrend = useMemo(() => defaultTrendNames(rows, dates, metricKeyForData), [rows, dates, metricKeyForData]);
  const trend = (trendNames ?? autoTrend).filter((name) => names.includes(name));
  const dateIndex = dates.indexOf(activeDate);

  useEffect(() => {
    if (!urlApplied || typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (summary) params.set("task", summary.task.taskId);
    params.set("range", rangeKey);
    if (metricKey) params.set("metric", metricKey);
    if (date) params.set("date", date);
    if (trendNames) params.set("industry", trendNames.join(","));
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [urlApplied, summary, rangeKey, metricKey, date, trendNames]);

  const openDetail = useCallback((rowDate: string, name: string) => {
    setDetail({ date: rowDate, name, token: Date.now(), data: null, error: "" });
  }, []);

  // token 让「重试」重新触发同一条明细的加载。
  useEffect(() => {
    if (!detail || !summary) return;
    let cancelled = false;
    const { date: rowDate, name } = detail;
    fetchReviewRow(summary.task.taskId, rowDate, name)
      .then((data) => { if (!cancelled) setDetail((current) => (current ? { ...current, data } : current)); })
      .catch((error: unknown) => {
        if (!cancelled) setDetail((current) => (current ? { ...current, error: error instanceof Error ? error.message : "加载失败" } : current));
      });
    return () => { cancelled = true; };
  }, [detail, summary]);

  // 明细面板打开时锁住页面滚动，Esc 可关闭。
  useEffect(() => {
    if (!detail) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setDetail(null); };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [detail === null]);

  const retry = useCallback(() => setReloadToken((token) => token + 1), []);

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col">
      <div className="sticky top-0 z-20 border-b border-[#dfe3df] bg-white pt-[env(safe-area-inset-top)]">
        <header className="flex items-center gap-2 px-3 py-2 sm:px-6">
          <button
            type="button"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52705f] transition hover:bg-black/5 sm:hidden"
            aria-label="返回对话"
            onClick={() => appNavigate("/chat")}
          >
            <ArrowLeft size={20} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold">复盘</h1>
            <p className="truncate text-[11px] text-[#7a827c]">
              {summary ? `${summary.task.name}${summary.task.schedule ? ` · ${summary.task.schedule}` : ""}` : "定时复盘结果的图表视图"}
            </p>
          </div>
          <span className="hidden truncate text-[11px] text-[#7a827c] sm:block">{username}</span>
          <button
            type="button"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52705f] transition hover:bg-black/5"
            aria-label="刷新数据"
            title="刷新"
            onClick={retry}
          >
            <RefreshCw size={17} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>
        {summary ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#eef1ee] px-3 pb-2 pt-2 sm:px-6">
            {tables && tables.length > 1 ? (
              <select
                className="h-9 min-w-0 max-w-full rounded-md border border-[#dfe3df] bg-white px-2 text-sm text-[#303632]"
                aria-label="复盘表"
                value={summary.task.taskId}
                onChange={(event) => { setTaskId(event.target.value); setDate(""); setTrendNames(null); }}
              >
                {tables.map((item) => <option key={item.task.taskId} value={item.task.taskId}>{item.task.name}</option>)}
              </select>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-1" role="group" aria-label="时间范围">
              {RANGE_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`min-h-9 rounded-full px-3 text-sm transition ${rangeKey === item.key ? "bg-[#365b40] text-white" : "bg-white text-[#303632] hover:bg-[#eef1ee]"}`}
                  aria-pressed={rangeKey === item.key}
                  onClick={() => setRangeKey(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {numberColumns.length > 1 ? (
              <select
                className="h-9 min-w-0 max-w-full rounded-md border border-[#dfe3df] bg-white px-2 text-sm text-[#303632]"
                aria-label="指标"
                value={metric?.key ?? ""}
                onChange={(event) => setMetricKey(event.target.value)}
              >
                {numberColumns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
              </select>
            ) : null}
          </div>
        ) : null}
      </div>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-4 px-3 py-4 sm:space-y-6 sm:px-6 sm:py-6">
        {tablesError ? <ErrorNote message={tablesError} onRetry={retry} /> : null}
        {tables && tables.length === 0 ? (
          <Card>
            <EmptyState title="还没有可出图的复盘表" body="定时任务把复盘结果按月写进 xlsx 工作簿后，会自动出现在这里。可在「定时任务」里查看或创建。" actionLabel="去看定时任务" onAction={() => appNavigate("/automations")} />
          </Card>
        ) : null}
        {tables === null && !tablesError ? (
          <>
            <Card><ChartSkeleton height={120} label="正在加载复盘表" /></Card>
            <Card><ChartSkeleton height={220} label="" /></Card>
          </>
        ) : null}

        {summary && !bounds.from ? (
          <Card><EmptyState title="这个复盘任务还没有数据" body="等它按计划跑过一次、把结果写进工作簿，图表就会出现在这里。" /></Card>
        ) : null}

        {summary && bounds.from ? (
          <>
            {sliceError ? <ErrorNote message={sliceError} onRetry={retry} /> : null}
            {sliceLoading && !slice ? <Card><ChartSkeleton height={220} label="正在加载行数据" /></Card> : null}
            {slice && !sliceError ? (
              <>
                <Card
                  title="当日排行"
                  hint={metric ? `按${metric.label}排序，点条形看当天明细` : ""}
                  extra={(
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex h-9 w-9 items-center justify-center rounded-md text-[#52705f] transition hover:bg-black/5 disabled:opacity-30"
                        aria-label="前一个交易日"
                        disabled={dateIndex <= 0}
                        onClick={() => setDate(dates[dateIndex - 1])}
                      >
                        <ChevronLeft size={18} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                      <span className="min-w-[84px] text-center text-sm text-[#303632]">{dateLabel(activeDate)}</span>
                      <button
                        type="button"
                        className="flex h-9 w-9 items-center justify-center rounded-md text-[#52705f] transition hover:bg-black/5 disabled:opacity-30"
                        aria-label="后一个交易日"
                        disabled={dateIndex >= dates.length - 1}
                        onClick={() => setDate(dates[dateIndex + 1])}
                      >
                        <ChevronRight size={18} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                >
                  {!metric ? (
                    <EmptyState title="这张表没有可出图的数值列" body="工作簿里没有带单位或数值含义的列，暂无法生成图表；明细仍可在「我的文件」里查看。" />
                  ) : dayRows.some((row) => row.values[metric.key] !== null) ? (
                    <RankChart rows={dayRows} metric={metric} onSelect={openDetail} />
                  ) : (
                    <EmptyState title="这天没有可显示的数据" body="当天的工作簿行里该指标全部缺失。" />
                  )}
                  {flagged.has(activeDate) ? (
                    <p className="mt-2 text-[11px] text-[#7a827c]">这天有 {dayRows.filter((row) => row.flags.length > 0).length} 个行业的行与表头布局不一致，图中以浅色显示；点开可看原始内容。</p>
                  ) : null}
                </Card>

                <Card title="行业趋势" hint={metric ? `选定行业${metric.label}随时间的变化` : ""}>
                  {metric ? (
                    <>
                      <div className="mb-3 flex flex-wrap items-center gap-1">
                        {trend.map((name) => (
                          <span key={name} className="inline-flex min-h-8 items-center gap-1 rounded-full bg-white px-1 pl-3 text-sm text-[#303632] ring-1 ring-[#dfe3df]">
                            {name}
                            <button type="button" className="flex h-7 w-7 items-center justify-center rounded-full text-[#7a827c] hover:bg-black/5" aria-label={`移除 ${name}`} onClick={() => setTrendNames(trend.filter((item) => item !== name))}>
                              <X size={14} strokeWidth={2} aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                        {names.some((name) => !trend.includes(name)) && trend.length < TREND_MAX_SERIES ? (
                          <select
                            className="h-8 rounded-full border-0 bg-white px-3 text-sm text-[#365b40] ring-1 ring-[#dfe3df]"
                            aria-label="添加行业"
                            value=""
                            onChange={(event) => { if (event.target.value) setTrendNames([...trend, event.target.value]); }}
                          >
                            <option value="">+ 添加行业</option>
                            {names.filter((name) => !trend.includes(name)).map((name) => <option key={name} value={name}>{name}</option>)}
                          </select>
                        ) : null}
                        {trendNames ? <button type="button" className="min-h-8 px-2 text-xs text-[#7a827c] hover:text-[#303632]" onClick={() => setTrendNames(null)}>恢复默认</button> : null}
                      </div>
                      {trend.length > 0 ? (
                        <TrendChart dates={dates} rows={rows} names={trend} metric={metric} onSelect={openDetail} />
                      ) : (
                        <EmptyState title="还没有选行业" body="从上面的「添加行业」里选一个开始。" />
                      )}
                    </>
                  ) : null}
                </Card>

                <Card title="行业×日期热度" hint="红为正、绿为负，空白表示当天没有记录；可左右滑动">
                  {metric && names.length > 0 ? (
                    <div className="-mx-3 overflow-auto px-3 pb-2 sm:mx-0 sm:px-0" style={{ WebkitOverflowScrolling: "touch" }}>
                      <HeatmapChart dates={dates} rows={rows} names={names} metric={metric} onSelect={openDetail} />
                    </div>
                  ) : (
                    <EmptyState title="所选范围内没有记录" body="换一个更长的时间范围试试。" />
                  )}
                </Card>

                <DataNotes summary={summary} flagged={flagged} />
              </>
            ) : null}
          </>
        ) : null}
      </main>

      {detail && summary ? (
        <DetailSheet
          detail={detail}
          numberColumns={numberColumns}
          textColumns={textColumns}
          onClose={() => setDetail(null)}
          onRetry={() => setDetail({ ...detail, token: Date.now(), data: null, error: "" })}
        />
      ) : null}
    </div>
  );
}

function Card({ title, hint, extra, children }: { title?: string; hint?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-[#dfe3df] bg-white p-3 sm:p-5">
      {title ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[#202123]">{title}</h2>
            {hint ? <p className="text-[11px] text-[#7a827c]">{hint}</p> : null}
          </div>
          {extra}
        </div>
      ) : null}
      {children}
    </section>
  );
}

interface DetailState {
  date: string;
  name: string;
  token: number;
  data: ReviewRowDetail | null;
  error: string;
}

function valueTone(value: number | null): string {
  if (value === null || value === 0) return "text-[#202123]";
  return value > 0 ? "text-[#d64545]" : "text-[#2f9e6e]";
}

function ErrorNote({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#e9c9c9] bg-[#fdf5f5] px-4 py-3 text-sm text-[#8a2f2f]" role="alert">
      <span className="min-w-0 flex-1">{message || "加载失败"}</span>
      <button type="button" className="min-h-9 rounded-md bg-white px-3 text-sm text-[#8a2f2f] ring-1 ring-[#e9c9c9] hover:bg-[#faf0f0]" onClick={onRetry}>重试</button>
    </div>
  );
}

function EmptyState({ title, body, actionLabel, onAction }: { title: string; body: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div className="py-8 text-center">
      <p className="text-sm font-medium text-[#303632]">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-xs text-[#7a827c]">{body}</p>
      {actionLabel && onAction ? (
        <button type="button" className="mt-4 min-h-9 rounded-md bg-[#365b40] px-4 text-sm text-white hover:bg-[#2c4b34]" onClick={onAction}>{actionLabel}</button>
      ) : null}
    </div>
  );
}

function ChartSkeleton({ height, label }: { height: number; label: string }) {
  return (
    <div className="animate-pulse rounded-lg bg-[#eef1ee]" style={{ height }} role="status" aria-live="polite">
      <span className="sr-only">{label || "加载中"}</span>
    </div>
  );
}

function DataNotes({ summary, flagged }: { summary: ReviewTableSummary; flagged: Set<string> }) {
  const quality = summary.quality;
  const readable = summary.workbooks.filter((workbook) => workbook.error === null);
  return (
    <details className="group rounded-xl border border-[#dfe3df] bg-white px-4 py-3 text-sm">
      <summary className="cursor-pointer text-[13px] text-[#5f6368]">
        数据说明：{quality.totalRows} 行 · {summary.dates.length} 个交易日 · {readable.length} 份工作簿{quality.flaggedRows > 0 ? ` · ${quality.flaggedRows} 行有标记` : ""}
      </summary>
      <div className="mt-3 space-y-3 text-[13px] text-[#303632]">
        <p className="text-[#7a827c]">图表直接读取复盘工作簿的当前内容，工作簿是唯一事实源；这里只做展示，不改写任何数据。</p>
        {quality.issues.length > 0 ? (
          <ul className="space-y-1">
            {quality.issues.map((issue) => (
              <li key={`${issue.kind}|${issue.column ?? ""}`}>
                <span className="font-medium">{issue.column ? `${issue.column}：` : ""}{ISSUE_LABELS[issue.kind]}</span>
                <span className="text-[#7a827c]">（{issue.count} 处{issue.samples.length > 0 ? `，如 ${issue.samples.join("、")}` : ""}）</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-[#7a827c]">解析过程中没有发现格式问题。</p>}
        {flagged.size > 0 ? <p className="text-[#7a827c]">有标记的日期：{[...flagged].sort().join("、")}。</p> : null}
        <div>
          <p className="font-medium">工作簿</p>
          <ul className="mt-1 space-y-0.5 text-[#7a827c]">
            {summary.workbooks.map((workbook) => (
              <li key={workbook.assetId}>
                {workbook.fileName ?? workbook.assetId}
                {workbook.error ? ` — 解析失败：${workbook.error}` : ` — ${workbook.rows} 行${workbook.sheet ? `（工作表 ${workbook.sheet}）` : ""}`}
              </li>
            ))}
          </ul>
        </div>
        {quality.duplicatesRemoved.length > 0 ? <p className="text-[#7a827c]">跨月重复的 {quality.duplicatesRemoved.length} 行只保留了一行（优先文件月份与日期一致的那份）。</p> : null}
        {quality.mergedNames.length > 0 ? (
          <p className="text-[#7a827c]">被截断的行业名已归并：{quality.mergedNames.map((item) => `${item.from} → ${item.to}`).join("；")}。</p>
        ) : null}
      </div>
    </details>
  );
}

function DetailSheet({
  detail,
  numberColumns,
  textColumns,
  onClose,
  onRetry,
}: {
  detail: DetailState;
  numberColumns: ReviewColumn[];
  textColumns: ReviewColumn[];
  onClose: () => void;
  onRetry: () => void;
}) {
  const { data } = detail;
  const texts = data ? textColumns.filter((column) => data.texts[column.key]) : [];
  return (
    <div className="fixed inset-0 z-40 flex end-0 sm:items-center sm:justify-center" role="dialog" aria-modal="true" aria-label={`${detail.name} ${detail.date} 明细`}>
      <button type="button" className="absolute inset-0 bg-black/40" aria-label="关闭" onClick={onClose} />
      <div className="relative flex max-h-[88dvh] w-full flex-col overflow-hidden bg-white shadow-xl sm:max-h-[80vh] sm:max-w-xl sm:rounded-2xl max-sm:mt-auto max-sm:rounded-t-2xl">
        <div className="flex items-start gap-2 border-b border-[#dfe3df] px-4 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base font-semibold">{detail.name}</h3>
            <p className="text-xs text-[#7a827c]">{dateLabel(detail.date)}{data?.code ? ` · 代码 ${data.code}` : ""}</p>
          </div>
          <button type="button" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#5f6368] hover:bg-black/5" aria-label="关闭" onClick={onClose}>
            <X size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {detail.error ? <ErrorNote message={detail.error} onRetry={onRetry} /> : null}
          {!data && !detail.error ? <ChartSkeleton height={160} label="正在加载明细" /> : null}
          {data ? (
            <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {numberColumns.map((column) => (
                  <div key={column.key} className="rounded-lg bg-[#f7f8f7] px-3 py-2">
                    <dt className="truncate text-[11px] text-[#7a827c]">{column.label}</dt>
                    <dd className={`mt-0.5 text-base font-semibold tabular-nums ${valueTone(data.values[column.key] ?? null)}`}>
                      {formatValue(data.values[column.key] ?? null)}
                      {column.unit ? <span className="ml-0.5 text-[11px] font-normal text-[#7a827c]">{column.unit}</span> : null}
                    </dd>
                  </div>
                ))}
              </dl>
              {data.flags.length > 0 ? (
                <p className="mt-3 rounded-md bg-[#fdf8ec] px-3 py-2 text-xs text-[#7a5b16]">这一行与表头布局不一致，只还原了能确认的字段，其余数值留空；原始单元格见下方。</p>
              ) : null}
              {texts.length > 0 ? (
                <dl className="mt-4 space-y-3">
                  {texts.map((column) => (
                    <div key={column.key}>
                      <dt className="text-xs font-medium text-[#5f6368]">{column.label}</dt>
                      <dd className="mt-1 whitespace-pre-line text-sm leading-relaxed text-[#202123]">{data.texts[column.key]}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {data.raw && data.raw.length > 0 ? (
                <div className="mt-4">
                  <p className="text-xs font-medium text-[#5f6368]">原始单元格（按原顺序）</p>
                  <ol className="mt-1 space-y-1">
                    {data.raw.map((cell, index) => <li key={index} className="whitespace-pre-line rounded-md bg-[#f7f8f7] px-3 py-2 text-xs text-[#303632]">{cell}</li>)}
                  </ol>
                </div>
              ) : null}
              {data.source ? (
                <p className="mt-4 border-t border-[#eef1ee] pt-3 text-[11px] text-[#7a827c]">来源：{data.source.fileName} / 工作表「{data.source.sheet}」第 {data.source.row} 行</p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
