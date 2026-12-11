"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Loader2, Play, X } from "lucide-react";

import type { ReviewColumnSpec, ReviewItem, ReviewMethodGetResult, ReviewResultItem, ReviewMethodSummary, ReviewPreset, ReviewPresetAdoptResult, ReviewResultEntry, ReviewResultView, ReviewSeries, ReviewTableRow } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { activateAutomation, pauseAutomation, runAutomationNow } from "@/components/automation/api";
import { buildSampleStore } from "@/components/review/method/sample";
import { useAppNavigate } from "@/lib/app-navigation";
import { withTimeout } from "@/lib/with-timeout";
import {
  REVIEW_FREQUENCY_LABEL, STATUS_NULL_LABEL, deriveLayout, entityLabel, formatNumber, headlineMetric, metricCards,
  childTitles, numericColumns, SERIES_COLORS, statusColor, tableTitle,
} from "@/components/review/method/model";

// ECharts 只在复盘页用：与旧读模型共用同一个按需加载的包，不进首屏。
const MethodTrendChart = dynamic(() => import("./MethodCharts").then((module) => module.MethodTrendChart), { ssr: false, loading: () => <ChartLoading /> });
const MethodRankChart = dynamic(() => import("./MethodCharts").then((module) => module.MethodRankChart), { ssr: false, loading: () => <ChartLoading /> });
const MethodHeatmapChart = dynamic(() => import("./MethodCharts").then((module) => module.MethodHeatmapChart), { ssr: false, loading: () => <ChartLoading /> });

const CHART_TYPES = ["trend", "rank", "heatmap"] as const;
type ChartType = (typeof CHART_TYPES)[number];
const CHART_LABEL: Record<ChartType, string> = { trend: "趋势", rank: "排行", heatmap: "热度" };
/** 趋势线默认只画本期数值最大的几个实体，再多就分不清了；被选中的实体一定在画面里。 */
const TREND_FOCUS_COUNT = 6;
const SELECTED_COLOR = "#b7791f";
const NO_ROWS: ReviewResultItem["rows"] = [];
const NEW_METHOD_PROMPT = "帮我建一个复盘方法：每个交易日复盘一次，按我自己的做法来。先问我复盘哪些对象、每期要回答哪些问题，再整理成契约给我确认。";

interface DisplayPrefs { chartType: ChartType; metricKey: string | null }

function readPrefs(methodId: string): DisplayPrefs {
  try {
    const raw = window.localStorage.getItem(`review.prefs.v1.${methodId}`);
    const parsed = raw ? JSON.parse(raw) as Partial<DisplayPrefs> : null;
    return { chartType: parsed?.chartType && CHART_TYPES.includes(parsed.chartType) ? parsed.chartType : "trend", metricKey: typeof parsed?.metricKey === "string" ? parsed.metricKey : null };
  } catch {
    return { chartType: "trend", metricKey: null };
  }
}

function writePrefs(methodId: string, prefs: DisplayPrefs): void {
  try { window.localStorage.setItem(`review.prefs.v1.${methodId}`, JSON.stringify(prefs)); } catch { /* 存储不可用时本次会话内仍生效 */ }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await response.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
  if (!data?.ok) throw new Error(data?.error?.message || "操作失败");
  return data.data as T;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin" });
  const body = (await response.json().catch(() => null)) as { ok?: boolean; data?: T; error?: { message?: string } } | null;
  if (!body?.ok) throw new Error(body?.error?.message || "复盘数据加载失败");
  return body.data as T;
}

function ChartLoading() {
  return <div className="flex h-40 items-center justify-center text-xs text-[#8e8ea0]">图表加载中…</div>;
}

function Card({ title, extra, children, id }: { title?: string; extra?: React.ReactNode; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="rounded-xl border border-[#e2e6e2] bg-white p-4">
      {title || extra ? (
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title ? <h2 className="text-sm font-semibold text-[#1f2320]">{title}</h2> : <span />}
          {extra}
        </header>
      ) : null}
      {children}
    </section>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border border-[#dce0dc] bg-[#f1f3f1] p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          className={`rounded px-2.5 py-1 text-xs transition ${value === option.value ? "bg-white font-medium text-[#202123] shadow-sm" : "text-[#5f6a63] hover:text-[#202123]"}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function StatusDot({ item, status }: { item: ReviewItem; status: string | null }) {
  return <span aria-hidden="true" className="inline-block size-2 shrink-0 rounded-full" style={{ background: statusColor(item, status) }} />;
}

/** 轻量行内渲染：只认加粗（**文字**），其余按纯文本输出，不解析 HTML。 */
function renderInline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*)/g).map((part, index) => (
    part.startsWith("**") && part.endsWith("**") ? <strong key={index} className="font-semibold text-[#1f2320]">{part.slice(2, -2)}</strong> : <span key={index}>{part}</span>
  ));
}

/** 结论卡：今天怎么样、现在该做什么。 */
function ConclusionCard({ text, actionState }: { text: string | null; actionState: string | null }) {
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold tracking-wide text-[#7a827c]">本期结论</span>
        {actionState ? (
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${actionState === "准备行动" ? "bg-[#fdf0f0] text-[#a2343a]" : actionState === "继续观察" ? "bg-[#eef3ee] text-[#2f5a3a]" : "bg-[#f1f3f1] text-[#5f6a63]"}`}>行动状态：{actionState}</span>
        ) : null}
      </div>
      {text ? (
        <div className="mt-2 space-y-2 text-[15px] leading-relaxed text-[#1f2320]">
          {text.split(/\n{2,}/).map((paragraph, index) => (
            <p key={index} className="whitespace-pre-wrap">{renderInline(paragraph.replace(/^#+\s*/gm, ""))}</p>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-[#7a827c]">这一期没有结论文本。结论由复盘运行时生成；由历史数据导入的周期没有这一项。</p>
      )}
    </Card>
  );
}

/** 指标卡：头条数字与它说明了什么。 */
function MetricCards({ cards }: { cards: ReturnType<typeof metricCards> }) {
  if (cards.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {cards.map((card) => (
        <div key={card.key} className="rounded-xl border border-[#e2e6e2] bg-white px-4 py-3">
          <p className="text-xs text-[#7a827c]">{card.label}</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[#1f2320]">{card.value}</p>
          <p className="mt-1 truncate text-xs text-[#5f6a63]" title={card.hint}>{card.hint}</p>
        </div>
      ))}
    </div>
  );
}

/** 状态清单：哪些判断待验证、哪些对了、哪些错了。 */
function StatusSection({ items, view, onSelect }: { items: ReviewItem[]; view: ReviewResultView; onSelect: (entity: string) => void }) {
  const [filter, setFilter] = useState<string | null>(null);
  const sections = items.map((item) => ({ item, spec: item.entries!, entries: view.items.find((candidate) => candidate.itemId === item.itemId)?.entries ?? [] }));
  if (sections.length === 0) return null;
  return (
    <Card title="验证条件" extra={<span className="text-xs text-[#7a827c]">点击条目在下方看对应明细</span>}>
      {sections.map(({ item, spec, entries }) => {
        const resolved = entries.filter((entry) => entry.status === spec.hit || entry.status === spec.miss).length;
        const hits = entries.filter((entry) => entry.status === spec.hit).length;
        const statuses: Array<string | null> = [...spec.statuses!, ...((entries.some((entry) => entry.status === null)) ? [null] : [])];
        // 条目备注全都相同时只在区块层面说一次，不在每一行重复。
        const notes = new Set(entries.map((entry) => entry.note).filter((note): note is string => !!note));
        const sharedNote = notes.size === 1 ? [...notes][0] : null;
        const visible = filter === null || filter === "all" ? entries : entries.filter((entry) => entry.status === filter);
        return (
          <div key={item.itemId} className="mb-4 last:mb-0">
            <p className="mb-2 text-xs text-[#5f6a63]">{item.question}</p>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Segmented
                label="按状态筛选"
                value={filter ?? "all"}
                options={[{ value: "all", label: "全部" }, ...statuses.map((status) => ({ value: status ?? "null", label: status ?? STATUS_NULL_LABEL }))]}
                onChange={(value) => setFilter(value === "all" ? null : value === "null" ? "null" : value)}
              />
              {resolved ? (
                <span className="ml-auto text-xs text-[#5f6a63]">已判定 {resolved} 条，命中 <b className="text-[#1f2320]">{Math.round((hits / resolved) * 100)}%</b></span>
              ) : (
                <span className="ml-auto text-xs text-[#7a827c]">还没有已判定的条目</span>
              )}
            </div>
            {sharedNote ? <p className="mb-1 text-xs text-[#8a918d]">{sharedNote}</p> : null}
            {visible.length === 0 ? (
              <p className="text-sm text-[#7a827c]">{entries.length ? "没有这个状态的条目。" : "这一期没有验证条件。"}</p>
            ) : (
              <ul className="divide-y divide-[#eef1ee]">
                {visible.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className="flex w-full items-start gap-2 rounded-md px-1 py-2 text-left transition hover:bg-[#f4f6f4]"
                      onClick={() => onSelect(Object.values(entry.fields)[0] ?? "")}
                    >
                      <span className="mt-1.5"><StatusDot item={item} status={entry.status === "null" ? null : entry.status} /></span>
                      <span className="min-w-0 flex-1 text-sm text-[#1f2320]">
                        {Object.entries(entry.fields).map(([field, value]) => (
                          <span key={field} className="block"><span className="text-[#8a918d]">{field}：</span>{value || "—"}</span>
                        ))}
                        {entry.note && !sharedNote ? <span className="block text-xs text-[#8a918d]">{entry.note}</span> : null}
                      </span>
                      <span className="shrink-0 text-xs" style={{ color: statusColor(item, entry.status) }}>{entry.status ?? STATUS_NULL_LABEL}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </Card>
  );
}

function valueCell(row: ReviewTableRow, column: ReviewColumnSpec) {
  return <span className="tabular-nums">{formatNumber(row.values[column.key] ?? null, column)}</span>;
}

/** 明细表：根表可展开看从属表、挂载的条目与文本列。 */
function DetailTable({ item, rows, view, layout, selected, onSelect }: {
  item: ReviewItem; rows: ReviewTableRow[]; view: ReviewResultView; layout: ReturnType<typeof deriveLayout>;
  selected: string | null; onSelect: (entity: string | null) => void;
}) {
  const columns = item.table!.columns.filter((column) => !item.table!.entityKey.includes(column.key) && column.key !== item.table!.dateKey);
  const numeric = columns.filter((column) => column.type === "number");
  const textColumns = columns.filter((column) => column.type === "text");
  const entityHeader = item.table!.entityKey.map((key) => item.table!.columns.find((column) => column.key === key)?.label ?? key).join(" / ");
  const children = layout.childrenOf(item.itemId);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="text-left text-xs text-[#7a827c]">
            <th className="py-2 pr-3 font-medium">{entityHeader}</th>
            {numeric.map((column) => <th key={column.key} className="py-2 pr-3 text-right font-medium">{column.label}{column.unit ? <span className="ml-0.5 text-[#a3aba4]">{column.unit}</span> : null}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#eef1ee]">
          {rows.length === 0 ? <tr><td colSpan={numeric.length + 1} className="py-3 text-[#7a827c]">这一期没有数据。</td></tr> : null}
          {rows.map((row) => {
            const label = entityLabel(row);
            const open = selected === label;
            return (
              <tr key={label} className={`${open ? "bg-[#f4f6f4]" : "hover:bg-[#f7f8f7]"}`}>
                <td className="py-2 pr-3">
                  <button type="button" aria-expanded={open} className="text-left text-[#1f2320] underline-offset-2 hover:underline" onClick={() => onSelect(open ? null : label)}>{label}</button>
                </td>
                {numeric.map((column) => <td key={column.key} className="py-2 pr-3 text-right">{valueCell(row, column)}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
      {selected ? <EntityPanel label={selected} item={item} view={view} layout={layout} textColumns={textColumns} children={children} onClose={() => onSelect(null)} /> : null}
    </div>
  );
}

/** 实体面板：某个实体的文本列、挂载的条目、从属表里的行。 */
function EntityPanel({ label, item, view, layout: _layout, textColumns, children, onClose }: {
  label: string; item: ReviewItem; view: ReviewResultView; layout: ReturnType<typeof deriveLayout>;
  textColumns: ReviewColumnSpec[]; children: { tables: ReviewItem[]; entries: ReviewItem[] }; onClose: () => void;
}) {
  const rows = view.items.find((candidate) => candidate.itemId === item.itemId)?.rows ?? [];
  const row = rows.find((candidate) => entityLabel(candidate) === label);
  const parts = label.split(" · ");
  // 小节标题：从属表在前、挂载的条目在后，与面板里的顺序一致。
  const [tableTitles, entryTitles] = [childTitles(item, children.tables), childTitles(item, [...children.tables, ...children.entries]).slice(children.tables.length)];
  const own = Object.values(row?.entity ?? {});
  const parentKeys = item.table?.entityKey ?? [];
  const related = (child: ReviewItem) => {
    // 从属表按同名的实体列归属到父行（子表实体键比父表多，如下属公司表的 industry / company）。
    const keys = child.table?.entityKey ?? [];
    const shared = keys.filter((key) => parentKeys.includes(key));
    const owner = row?.entity ?? {};
    return (view.items.find((candidate) => candidate.itemId === child.itemId)?.rows ?? []).filter((candidate) => shared.length > 0
      ? shared.every((key) => candidate.entity[key] === owner[key])
      : keys.every((key, index) => candidate.entity[key] === (own[index] ?? parts[index])));
  };
  const attached = (child: ReviewItem) => {
    const first = child.entries?.fields[0];
    return (view.items.find((candidate) => candidate.itemId === child.itemId)?.entries ?? []).filter((entry) => !first || own.includes(entry.fields[first] ?? "") || parts.includes(entry.fields[first] ?? ""));
  };
  return (
    <div className="mt-2 rounded-lg border border-[#dce0dc] bg-[#f7f8f7] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-[#1f2320]">{label}</span>
        <button type="button" className="rounded p-1 text-[#7a827c] hover:bg-[#e8ece9]" aria-label="收起明细" onClick={onClose}><X size={14} aria-hidden="true" /></button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          {textColumns.length === 0 ? <p className="text-xs text-[#7a827c]">这张表没有文本列。</p> : null}
          {textColumns.map((column) => (
            <p key={column.key} className="text-sm leading-relaxed text-[#343b36]"><span className="mr-1.5 text-xs text-[#8a918d]">{column.label}</span>{row?.texts[column.key] || "—"}</p>
          ))}
        </div>
        <div className="space-y-3">
          {children.tables.map((child) => (
            <div key={child.itemId}>
              <p className="mb-1 text-xs text-[#8a918d]">{tableTitles[children.tables.indexOf(child)]}</p>
              {related(child).length === 0 ? <p className="text-sm text-[#7a827c]">没有记录。</p> : (
                <ul className="space-y-0.5">
                  {related(child).slice(0, 12).map((rowOfChild) => (
                    <li key={entityLabel(rowOfChild)} className="flex justify-between gap-3 text-sm text-[#343b36]">
                      <span>{Object.entries(rowOfChild.entity).filter(([key]) => key !== child.table?.entityKey[0]).map(([, value]) => value).join(" · ") || entityLabel(rowOfChild)}</span>
                      <span className="tabular-nums">{Object.values(rowOfChild.values).map((value, index) => formatNumber(value, child.table?.columns.filter((column) => column.type === "number")[index])).join(" / ")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {children.entries.map((child) => (
            <div key={child.itemId}>
              <p className="mb-1 text-xs text-[#8a918d]">{entryTitles[children.entries.indexOf(child)]}</p>
              {attached(child).length === 0 ? <p className="text-sm text-[#7a827c]">没有记录。</p> : (
                <ul className="space-y-0.5">
                  {attached(child).slice(0, 12).map((entry: ReviewResultEntry) => (
                    <li key={entry.id} className="flex items-start gap-1.5 text-sm text-[#343b36]">
                      <span className="mt-1.5"><StatusDot item={child} status={entry.status} /></span>
                      <span className="min-w-0 flex-1">{Object.values(entry.fields).filter((value) => !own.includes(value) && !parts.includes(value)).join(" · ") || "—"}{entry.status ? <span className="ml-1.5 text-xs" style={{ color: statusColor(child, entry.status) }}>{entry.status}</span> : null}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 模板卡：适合谁、每期回答什么。点开看样例结果。 */
function PresetCard({ preset, onOpen }: { preset: ReviewPreset; onOpen: () => void }) {
  const questions = preset.contract.items.filter((item) => !item.conclusion && !(item.table?.parent ?? item.entries?.attachTo));
  return (
    <button type="button" onClick={onOpen} className="flex flex-col rounded-xl border border-[#dce0dc] bg-white p-4 text-left transition hover:border-[#365b40] hover:bg-[#f7faf8]">
      <span className="text-sm font-semibold text-[#1f2320]">{preset.name}</span>
      <span className="mt-1 text-xs leading-relaxed text-[#6f7c73]">{preset.audience}</span>
      <span className="mt-3 text-[11px] font-medium tracking-wide text-[#8a918d]">每期回答</span>
      <ul className="mt-1 space-y-1">
        {questions.map((item) => (
          <li key={item.itemId} className="text-xs leading-relaxed text-[#343b36]"><span className="mr-1.5 text-[#365b40]">·</span>{item.question.replace(/；.*$/, "").slice(0, 40)}</li>
        ))}
      </ul>
      <span className="mt-3 text-xs text-[#365b40]">{REVIEW_FREQUENCY_LABEL[preset.contract.schedule.frequency]} {preset.contract.schedule.time} · 看样例结果 ›</span>
    </button>
  );
}

/** 没有方法时的起点：模板，或者让助手照着你的做法起草。 */
function TemplateGallery({ presets, onOpen }: { presets: ReviewPreset[]; onOpen: (preset: ReviewPreset | null) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-4 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-base font-semibold">从模板开始</h1>
        <p className="mt-1 text-sm leading-relaxed text-[#6f7c73]">复盘方法就是「每期按哪几个问题过一遍」。不确定怎么写，可以先挑一个模板：点开看样例结果，用上之后再按自己的做法改。</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {presets.map((preset) => <PresetCard key={preset.presetId} preset={preset} onOpen={() => onOpen(preset)} />)}
        <button
          type="button"
          onClick={() => void onOpen(null)}
          className="flex flex-col rounded-xl border border-dashed border-[#cfd6d0] bg-[#f7f8f7] p-4 text-left transition hover:border-[#365b40]"
        >
          <span className="text-sm font-semibold text-[#1f2320]">让助手帮我定</span>
          <span className="mt-1 text-xs leading-relaxed text-[#6f7c73]">已经有一套自己的做法：告诉助手你复盘哪些对象、每期看什么，它整理成方法给你确认。</span>
          <span className="mt-auto pt-3 text-xs text-[#365b40]">去问股里说 ›</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 复盘页（T-837，2026-12-05）：复盘方法｜结果。方法是用户资产（在对话里由 Agent 起草、用户确认），
 * 页面按契约推导布局：结论卡 → 指标卡 → 图区（趋势 / 排行 / 热度是同一张表的三个看法）→ 验证条件 → 明细 → 正文。
 * 页面只读，不计算任何复盘口径；换组件、换指标只改本机的展示偏好。
 */
export function ReviewLibrary() {
  const appNavigate = useAppNavigate();
  const searchParams = useSearchParams();
  const [methods, setMethods] = useState<ReviewMethodSummary[]>([]);
  const [presets, setPresets] = useState<ReviewPreset[]>([]);
  const [templates, setTemplates] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // ?preset=<id>：模板的样例预览。数据不走接口，由契约现场生成，渲染路径与真实结果完全相同。
  const preview = presets.find((preset) => preset.presetId === searchParams.get("preset")) ?? null;
  const sampleStore = useMemo(() => (preview ? buildSampleStore(preview) : null), [preview]);
  const methodId = preview ? "" : searchParams.get("method") || (!templates && methods[0]?.methodId) || "";
  const [method, setMethod] = useState<ReviewMethodGetResult | null>(null);
  const [view, setView] = useState<ReviewResultView | null>(null);
  const [period, setPeriod] = useState<string | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [series, setSeries] = useState<Record<string, ReviewSeries>>({});
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<DisplayPrefs>({ chartType: "trend", metricKey: null });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected && detailRef.current) detailRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const loadMethods = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMethods((await withTimeout(fetchJson<{ methods: ReviewMethodSummary[] }>("/api/review-methods"))).methods);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "复盘方法加载失败");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void loadMethods(); }, [loadMethods]);

  useEffect(() => {
    fetchJson<{ presets: ReviewPreset[] }>("/api/review-presets")
      .then((value) => setPresets(value.presets))
      .catch(() => setPresets([]));
  }, []);

  useEffect(() => {
    if (preview && sampleStore) { setMethod(sampleStore.get()); setPrefs({ chartType: "trend", metricKey: null }); return; }
    if (!methodId) { setMethod(null); return; }
    let cancelled = false;
    setPrefs(readPrefs(methodId));
    fetchJson<ReviewMethodGetResult>(`/api/review-methods/${encodeURIComponent(methodId)}`)
      .then((result) => { if (!cancelled) setMethod(result); })
      .catch((cause) => { if (!cancelled) { setMethod(null); setError(cause instanceof Error ? cause.message : "复盘方法加载失败"); } });
    return () => { cancelled = true; };
  }, [methodId, preview, sampleStore]);

  useEffect(() => {
    if (!method) { setView(null); setViewLoading(false); return; }
    if (!period || !method.periods.includes(period)) setPeriod(method.periods[0] ?? null);
  }, [method, period]);

  useEffect(() => {
    if (preview && sampleStore) {
      const sample = sampleStore.result(period);
      setView(sample); setSelected(null); setViewLoading(false);
      setSeriesLoading(false);
      return;
    }
    // 没有结果的方法没有可加载的一期：把上一个方法留下的加载标志复位，否则转圈不会停。
    if (!methodId || !period) { setView(null); setViewLoading(false); return; }
    let cancelled = false;
    setViewLoading(true);
    fetchJson<ReviewResultView>(`/api/review-methods/${encodeURIComponent(methodId)}/result?period=${encodeURIComponent(period)}`)
      .then((result) => { if (!cancelled) { setView(result); setSelected(null); } })
      .catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : "复盘结果加载失败"); })
      .finally(() => { if (!cancelled) setViewLoading(false); });
    return () => { cancelled = true; };
  }, [methodId, period, method, preview, sampleStore]);

  const layout = useMemo(() => (method ? deriveLayout(method.contract) : null), [method]);
  const chartItem = layout?.chartTables[0] ?? null;
  const metric: ReviewColumnSpec | null = useMemo(() => {
    if (!chartItem) return null;
    const columns = numericColumns(chartItem);
    return columns.find((column) => column.key === prefs.metricKey) ?? headlineMetric(chartItem);
  }, [chartItem, prefs.metricKey]);

  const seriesKey = chartItem && metric ? `${chartItem.itemId}:${metric.key}` : "";
  const resultless = method !== null && method.periods.length === 0;
  useEffect(() => {
    if (!seriesKey) return;
    if (series[seriesKey]) return;
    if (preview && sampleStore) {
      const [id, key] = seriesKey.split(":");
      if (!id || !key) return;
      const sample = sampleStore.series(id, key);
      if (sample) setSeries((current) => ({ ...current, [seriesKey]: sample }));
      return;
    }
    // 还没有复盘结果的方法没有走势可取：不发请求，免得在空状态旁报“没有这列的走势”。
    if (!methodId || resultless) return;
    let cancelled = false;
    const [itemId, metricKey] = seriesKey.split(":");
    if (!itemId || !metricKey) return;
    setSeriesLoading(true);
    fetchJson<ReviewSeries>(`/api/review-methods/${encodeURIComponent(methodId)}/series?itemId=${encodeURIComponent(itemId)}&metric=${encodeURIComponent(metricKey)}`)
      .then((result) => { if (!cancelled) setSeries((current) => ({ ...current, [seriesKey]: result })); })
      .catch((cause) => { if (!cancelled) setNotice(cause instanceof Error ? cause.message : "走势加载失败"); })
      .finally(() => { if (!cancelled) setSeriesLoading(false); });
    return () => { cancelled = true; };
  }, [methodId, seriesKey, series, preview, sampleStore, resultless]);

  function updatePrefs(patch: Partial<DisplayPrefs>) {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      if (methodId) writePrefs(methodId, next);
      return next;
    });
  }

  async function runNow() {
    if (!method?.method.taskId) { setNotice("这个方法没有绑定运行任务（演示数据），无法立即复盘。"); return; }
    setBusy(true);
    setNotice(null);
    try {
      await withTimeout(runAutomationNow(method.method.taskId));
      setNotice("已触发本次复盘。运行完成后结果会出现在这里，通常需要一到几分钟。");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "触发失败");
    } finally {
      setBusy(false);
    }
  }

  function openTemplates() {
    setNotice(null);
    appNavigate("/review");
    setTemplates(true);
  }

  function openPreset(preset: ReviewPreset | null) {
    if (!preset) { void appNavigate(`/chat?new=1&prompt=${encodeURIComponent(NEW_METHOD_PROMPT)}`); return; }
    setNotice(null);
    appNavigate(`/review?preset=${encodeURIComponent(preset.presetId)}`);
  }

  /** 采用模板：方法已建好并启用定时，第一次复盘已经开始；跳到方法页等结果。 */
  async function adopt(preset: ReviewPreset) {
    setAdopting(true);
    try {
      const result = await postJson<ReviewPresetAdoptResult>("/api/review-presets/adopt", { presetId: preset.presetId });
      await loadMethods();
      setTemplates(false);
      appNavigate(`/review?method=${encodeURIComponent(result.methodId)}`);
      setNotice(!result.created
        ? "这个模板之前已经采用过，打开的是已有的方法。"
        : !result.taskId
          ? "演示环境：方法已加进列表，不会真的运行。"
          : result.runError
            ? `已按模板创建「${preset.name}」并开启定时，但第一次复盘没有启动（${result.runError}）。点「立即复盘」可以再试。`
            : `已按模板创建「${preset.name}」，定时已开启，第一次复盘正在运行。通常一到几分钟后结果会出现在这里。`);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "采用模板失败");
    } finally {
      setAdopting(false);
    }
  }

  async function toggleSchedule() {
    if (!method?.method.taskId) { setNotice("这个方法没有绑定运行任务（演示数据）。"); return; }
    setBusy(true);
    setNotice(null);
    try {
      const task = method.method.status === "active" ? await pauseAutomation(method.method.taskId) : await activateAutomation(method.method.taskId);
      setMethod({ ...method, method: { ...method.method, status: task.status } });
      setMethods((current) => current.map((item) => item.methodId === method.method.methodId ? { ...item, status: task.status } : item));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  const cards = view && layout ? metricCards(view, layout) : [];
  const gallery = !preview && !method && (templates || (methods.length === 0 && !loading && presets.length > 0));
  const periodIndex = view ? view.periods.indexOf(view.periodKey) : -1;
  const seriesData = seriesKey ? series[seriesKey] : undefined;
  // 没有选中图表项时复用同一个空数组：每次渲染新建空数组会让依赖它的记忆组件失效
  const chartRows = chartItem && view ? (view.items.find((item) => item.itemId === chartItem.itemId)?.rows ?? NO_ROWS) : NO_ROWS;
  // 趋势图里显示的实体：本期主指标最大的几个，外加被选中的那个；顺序按本期排名，颜色才稳定。
  const trendSeries = useMemo(() => {
    if (!seriesData || !metric || !chartItem) return null;
    const latest = new Map(chartRows.map((row) => [entityLabel(row), Math.abs(row.values[metric.key] ?? 0)]));
    const ranked = [...seriesData.series].sort((a, b) => (latest.get(b.entity) ?? 0) - (latest.get(a.entity) ?? 0));
    const keep = new Set(ranked.slice(0, TREND_FOCUS_COUNT).map((line) => line.entity));
    if (selected) keep.add(selected);
    return { ...seriesData, series: ranked.filter((line) => keep.has(line.entity)) };
  }, [seriesData, metric, chartItem, chartRows, selected]);
  const colorOf = (entity: string) => (selected === entity ? SELECTED_COLOR : SERIES_COLORS[Math.max(trendSeries?.series.findIndex((line) => line.entity === entity) ?? 0, 0) % SERIES_COLORS.length]);

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="review" />
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] lg:flex" aria-label="复盘方法">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#dce0dc] bg-[#eef1ee] px-3">
          <span className="text-sm font-semibold">复盘方法</span>
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(NEW_METHOD_PROMPT)}`)}>新建方法</button>
        </div>
        <button type="button" onClick={openTemplates} className="flex w-full items-center justify-between border-b border-[#dce0dc] px-4 py-2 text-left text-xs text-[#343b36] transition hover:bg-[#e8ece9]">
          <span>从模板开始</span><span className="text-[#8a918d]">{presets.length} 个模板</span>
        </button>
        <div className="flex-1 overflow-y-auto px-2 py-2 scrollbar-thin">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-[#7a827c]"><Loader2 size={14} className="animate-spin" aria-hidden="true" />加载复盘方法…</div>
          ) : methods.length === 0 ? (
            <p className="px-2 py-3 text-xs leading-relaxed text-[#7a827c]">还没有复盘方法。先从模板里挑一个，或者在问股里告诉助手你是怎么复盘的。</p>
          ) : (
            <ul className="space-y-0.5">
              {methods.map((item) => (
                <li key={item.methodId}>
                  <button
                    type="button"
                    className={`w-full rounded-md px-2 py-2 text-left text-sm transition ${item.methodId === methodId ? "bg-[#fff5f5] text-[#202421]" : "text-[#343b36] hover:bg-[#e8ece9]"}`}
                    onClick={() => { setTemplates(false); appNavigate(item.methodId === methodId ? "/review" : `/review?method=${encodeURIComponent(item.methodId)}`); }}
                  >
                    <span className="block truncate font-medium">{item.name}</span>
                    <span className="block truncate text-[11px] text-[#8a918d]">{REVIEW_FREQUENCY_LABEL[item.schedule.frequency]} {item.schedule.time} · 已积累 {item.periods} 期{item.status === "paused" ? " · 已暂停" : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">复盘方法是你自己的规则：可以从模板开始，再按自己的做法改；或在对话里由助手起草、你确认后生效。页面只展示结果，不替你判断。</p>
      </aside>

      <main className="flex min-h-screen min-w-0 flex-1 flex-col bg-white lg:h-screen">
        {error && !method ? (
          <div className="m-4 rounded-xl border border-[#e9c9c9] bg-[#fdf6f6] p-4 text-sm text-[#a2343a]">
            <p>{error}</p>
            <button type="button" className="btn-secondary mt-2 px-3 py-1 text-xs" onClick={() => void loadMethods()}>重试</button>
          </div>
        ) : null}

        {gallery ? <TemplateGallery presets={presets} onOpen={openPreset} /> : null}

        {preview && method && layout ? (
          <header className="flex flex-wrap items-center gap-2 border-b border-[#e5dcc8] bg-[#fdf9ef] px-4 py-3 sm:gap-3 sm:px-6">
            <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
              <h1 className="truncate text-base font-semibold">模板：{preview.name}</h1>
              <p className="truncate text-xs text-[#7a5a14]">下面是样例数据；使用这个模板后，每期会看到这样的结果</p>
            </div>
            <button type="button" className="btn-ghost px-2 py-1.5 text-xs" onClick={openTemplates}>换一个模板</button>
            <button type="button" className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50" disabled={adopting} onClick={() => { if (preview) void adopt(preview); }}>
              {adopting ? "正在创建…" : "使用这个模板"}
            </button>
          </header>
        ) : null}

        {method && layout ? (
          <>
            {!preview ? (
            <header className="flex flex-wrap items-center gap-2 border-b border-[#dce0dc] px-4 py-3 sm:gap-3 sm:px-6">
              <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                <h1 className="truncate text-base font-semibold">{method.contract.name}</h1>
                <p className="truncate text-xs text-[#6f7c73]">
                  {REVIEW_FREQUENCY_LABEL[method.contract.schedule.frequency]} {method.contract.schedule.time} · 第 {method.method.version} 版契约 · {method.method.status === "active" ? "定时运行中" : "定时已暂停"}
                </p>
              </div>
              {view ? (
                <nav className="flex items-center gap-1" aria-label="切换周期">
                  <button type="button" className="rounded p-1.5 text-[#5f6a63] hover:bg-[#eef1ee] disabled:opacity-40" aria-label="上一期" disabled={periodIndex >= view.periods.length - 1} onClick={() => setPeriod(view.periods[periodIndex + 1] ?? null)}><ChevronLeft size={16} aria-hidden="true" /></button>
                  <span className="min-w-[96px] text-center text-sm font-medium tabular-nums">{view.periodKey}</span>
                  <button type="button" className="rounded p-1.5 text-[#5f6a63] hover:bg-[#eef1ee] disabled:opacity-40" aria-label="下一期" disabled={periodIndex <= 0} onClick={() => setPeriod(view.periods[periodIndex - 1] ?? null)}><ChevronRight size={16} aria-hidden="true" /></button>
                </nav>
              ) : null}
              <button type="button" className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50" disabled={busy} onClick={() => void runNow()}>
                <Play size={13} aria-hidden="true" />{busy ? "处理中…" : "立即复盘"}
              </button>
              <button type="button" className="btn-secondary px-3 py-1.5 text-xs disabled:opacity-50" disabled={busy} onClick={() => void toggleSchedule()}>
                {method.method.status === "active" ? "暂停定时" : "开启定时"}
              </button>
              <button type="button" className="btn-ghost px-2 py-1.5 text-xs" onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(`我想修改复盘方法「${method.contract.name}」：`)}`)}>修改方法</button>
            </header>
            ) : null}

            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6 scrollbar-thin">
              {notice ? <p className="rounded-lg border border-[#e5dcc8] bg-[#fdf9ef] px-3 py-2 text-sm text-[#7a5a14]">{notice}</p> : null}
              {viewLoading && !view ? <div className="flex items-center gap-2 py-6 text-sm text-[#7a827c]"><Loader2 size={14} className="animate-spin" aria-hidden="true" />加载本期结果…</div> : null}
              {preview ? (
                <p className="rounded-lg border border-[#e5dcc8] bg-[#fdf9ef] px-3 py-2 text-sm text-[#7a5a14]">样例数据：对象、数字与措辞都是编的。使用模板后，助手每期按同样的问题复盘，这里换成你的真实结果。</p>
              ) : null}
              {method.periods.length === 0 && !preview ? (
                <div className="rounded-xl border border-dashed border-[#cfd6d0] p-6 text-sm text-[#5f6a63]">
                  <p className="font-medium text-[#1f2320]">这个方法还没有复盘结果。</p>
                  <p className="mt-1">点「立即复盘」现在跑一次，或等下一次定时运行。运行完成后这里会按契约展示结论、走势和验证情况。</p>
                </div>
              ) : null}
              {view && !viewLoading ? (
                <>
                  <ConclusionCard text={view.items.find((item) => item.itemId === method.contract.items.find((candidate) => candidate.conclusion)?.itemId)?.text ?? null} actionState={view.actionState} />
                  <MetricCards cards={cards} />

                  {chartItem && metric ? (
                    <Card
                      title={`${tableTitle(chartItem)}：${metric.label}`}
                      extra={
                        <div className="flex flex-wrap items-center gap-2">
                          <Segmented label="图表类型" value={prefs.chartType} options={CHART_TYPES.map((value) => ({ value, label: CHART_LABEL[value] }))} onChange={(value) => updatePrefs({ chartType: value })} />
                          <select aria-label="指标" className="input-base h-8 py-0 text-xs" value={metric.key} onChange={(event) => updatePrefs({ metricKey: event.target.value })}>
                            {numericColumns(chartItem).map((column) => <option key={column.key} value={column.key}>{column.label}{column.unit ? `（${column.unit}）` : ""}</option>)}
                          </select>
                        </div>
                      }
                    >
                      {prefs.chartType === "rank" ? <MethodRankChart rows={chartRows} metric={metric} onSelect={setSelected} /> : null}
                      {prefs.chartType !== "rank" ? (
                        seriesLoading && !seriesData ? <ChartLoading /> : seriesData ? (
                          prefs.chartType === "trend"
                            ? <MethodTrendChart series={trendSeries ?? seriesData} colorOf={colorOf} onSelect={setSelected} />
                            : <MethodHeatmapChart series={seriesData} onSelect={setSelected} />
                        ) : <p className="py-6 text-sm text-[#7a827c]">这列还没有可画的走势。</p>
                      ) : null}
                      {prefs.chartType === "trend" && trendSeries && seriesData && trendSeries.series.length < seriesData.series.length
                        ? <p className="mt-2 text-xs text-[#8a918d]">本期共 {seriesData.series.length} 个对象，趋势图只画数值最大的 {TREND_FOCUS_COUNT} 个；在下方明细里点一个对象可以把它加进来。</p>
                        : null}
                      {prefs.chartType !== "trend" && seriesData?.truncated ? <p className="mt-2 text-xs text-[#8a918d]">对象较多，只取数值最大的 {seriesData.series.length} 个。</p> : null}
                      <p className="mt-2 text-xs text-[#8a918d]">趋势、排行与热度是同一张表的三个看法：趋势看随时间的变化，排行看本期高低，热度看哪些对象在哪些期突出。点击图形可选中对象，在下方明细里看原因与依据。</p>
                    </Card>
                  ) : null}

                  <StatusSection items={layout.statusItems} view={view} onSelect={setSelected} />

                  {[...layout.chartTables, ...layout.plainTables].map((item) => (
                    <div key={item.itemId} ref={selected ? detailRef : undefined}>
                    <Card title={tableTitle(item)}>
                      <DetailTable
                        item={item}
                        rows={view.items.find((candidate) => candidate.itemId === item.itemId)?.rows ?? []}
                        view={view}
                        layout={layout}
                        selected={selected}
                        onSelect={setSelected}
                      />
                    </Card>
                    </div>
                  ))}

                  {layout.listItems.map((item) => (
                    <Card key={item.itemId} title={item.question}>
                      <EntriesList item={item} entries={view.items.find((candidate) => candidate.itemId === item.itemId)?.entries ?? []} />
                    </Card>
                  ))}

                  {layout.textItems.map((item) => (
                    <Card key={item.itemId} title={item.question}>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#343b36]">{view.items.find((candidate) => candidate.itemId === item.itemId)?.text || "这一期没有内容。"}</p>
                    </Card>
                  ))}

                  <section className="rounded-xl border border-[#e2e6e2] bg-[#f7f8f7] p-4 text-xs leading-relaxed text-[#5f6a63]" aria-label="数据说明">
                    <p className="font-medium text-[#343b36]">数据说明</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      <li>结果生成于 {view.asOf}，按第 {view.version} 版契约保存{view.status === "degraded" ? "，本期有数据缺失" : ""}。</li>
                      <li>没有取到的数据显示为「—」，不补位、不估算。</li>
                      {view.note ? <li>{view.note}</li> : null}
                      {method.contract.unknowns.map((unknown) => <li key={unknown}>{unknown}</li>)}
                    </ul>
                  </section>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}

function EntriesList({ item, entries }: { item: ReviewItem; entries: ReviewResultEntry[] }) {
  if (entries.length === 0) return <p className="text-sm text-[#7a827c]">这一期没有记录。</p>;
  return (
    <ul className="grid gap-1.5 sm:grid-cols-2">
      {entries.map((entry) => (
        <li key={entry.id} className="rounded-md border border-[#eef1ee] px-3 py-2 text-sm text-[#343b36]">
          {Object.values(entry.fields).join(" · ")}
          {entry.status ? <span className="ml-1.5 text-xs" style={{ color: statusColor(item, entry.status) }}>{entry.status}</span> : null}
        </li>
      ))}
    </ul>
  );
}
