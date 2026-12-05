"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FileSpreadsheet, Loader2, MessageCircle, Pencil, Play, Plus, Search } from "lucide-react";

import type { AutomationTask, AutomationTaskRun } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { fetchAutomations, fetchAutomationRuns, runAutomationNow } from "@/components/automation/api";
import { useFilePanel } from "@/components/file-panel/FilePanelProvider";
import { useAppNavigate } from "@/lib/app-navigation";
import { semanticContextChatUrl } from "@/lib/semantic-context";

import { ScreenSchemeForm } from "@/components/screen/ScreenSchemeForm";
import { readScreenParams, SCREEN_SCOPE_LABEL, SCREEN_TASK_NAME_PREFIX } from "@/lib/screen-scheme";
import { sheetToScreenTable, splitScreenTable, type ScreenCandidate as Candidate, type ScreenTable as Table } from "@/lib/screen-table";
import type { WorkbookPreviewData } from "@/lib/workbook-preview";

const REQUEST_TIMEOUT_MS = 15_000;
const RUN_LABEL: Record<string, string> = { running: "选股中", succeeded: "已完成", failed: "失败", skipped: "已跳过", cancelled: "已取消" };

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时")), REQUEST_TIMEOUT_MS);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (cause) => { window.clearTimeout(timer); reject(cause); },
    );
  });
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
}

function scheduleLabel(task: AutomationTask): string {
  const schedule = task.revision.schedule;
  const frequency: Record<string, string> = { daily: "每天", trading_days: "交易日", weekdays: "工作日", weekly: "每周", monthly: "每月" };
  return `${frequency[schedule.frequency] ?? schedule.frequency} ${schedule.time}`;
}

const toneOf = (status: string) => status === "failed" ? "text-[#a2343a]" : status === "running" ? "text-[#a86f18]" : "text-[#365b40]";
const changeTone = (change: number | null) => change !== null && change < 0 ? "text-[#2f9e6e]" : "text-[#d64545]";
const changeText = (change: number | null) => change === null ? "—" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;

/**
 * 选股页（2026-12-04 用户裁决）：页面只配置给 Agent 的上下文，选股由 Agent 执行，结果在这里可视化。
 * 方案 = 任务名以「选股」开头的自动化任务，参数存在指令首行；候选表 = 最近一次成功运行产出的 xlsx。
 */
export function ScreenLibrary() {
  const appNavigate = useAppNavigate();
  const searchParams = useSearchParams();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const requestedId = searchParams.get("task");
  const editing = searchParams.get("edit") === "1" || requestedId === "new";
  const visible = tasks.filter((task) => !search.trim() || task.revision.name.toLowerCase().includes(search.trim().toLowerCase()));
  const active = visible.filter((task) => task.status === "active");
  const others = visible.filter((task) => task.status !== "active");
  const selected = tasks.find((task) => task.taskId === requestedId) ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await withTimeout(fetchAutomations({ limit: 100 }));
      setTasks(result.items.filter((task) => task.revision.name.trim().startsWith(SCREEN_TASK_NAME_PREFIX)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "选股方案加载失败");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function renderTask(task: AutomationTask) {
    const latest = task.latestRun;
    const current = task.taskId === selected?.taskId && !editing;
    return (
      <li key={task.taskId}>
        <button
          type="button"
          className={`flex h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition ${current ? "bg-[#fff5f5] text-[#202421]" : "text-[#343b36] hover:bg-[#e8ece9]"}`}
          onClick={() => appNavigate(`/screen?task=${encodeURIComponent(task.taskId)}`)}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{task.revision.name}</span>
            <span className="block truncate text-[11px] text-[#8a918d]">{scheduleLabel(task)}{latest?.finishedAt ? ` · 上次 ${formatTime(latest.finishedAt)}` : ""}</span>
          </span>
          {latest ? <span className={`shrink-0 text-[11px] ${toneOf(latest.status)}`}>{RUN_LABEL[latest.status] ?? latest.status}</span> : null}
        </button>
      </li>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="screen" />
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] lg:flex" aria-label="选股方案">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#dce0dc] bg-[#eef1ee] px-3">
          <span className="text-sm font-semibold">选股方案</span>
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => appNavigate("/screen?task=new&edit=1")}>
            <Plus size={14} aria-hidden="true" />新建方案
          </button>
        </div>
        <label className="relative m-3 block">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-[#8b948c]" aria-hidden="true" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} className="input-base h-9 !pl-8 text-xs" placeholder="搜索方案" aria-label="搜索选股方案" />
        </label>
        <div className="flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-[#7a827c]"><Loader2 size={14} className="animate-spin" aria-hidden="true" />加载选股方案…</div>
          ) : error ? (
            <div className="px-2 py-3 text-xs text-[#a2343a]">{error}</div>
          ) : visible.length === 0 ? (
            <p className="px-2 py-3 text-xs leading-relaxed text-[#7a827c]">还没有选股方案。新建时可以先点一个示例，再按自己的情况改。</p>
          ) : (
            <>
              {active.length ? <div className="flex items-center justify-between px-2 pb-1 pt-2 text-xs text-[#343b36]">自动运行<span className="text-[#8a918d]">{active.length}</span></div> : null}
              <ul className="space-y-0.5">{active.map(renderTask)}</ul>
              {others.length ? <div className="flex items-center justify-between px-2 pb-1 pt-3 text-xs text-[#343b36]">手动 / 已暂停<span className="text-[#8a918d]">{others.length}</span></div> : null}
              <ul className="space-y-0.5">{others.map(renderTask)}</ul>
            </>
          )}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">选股由助手完成：先用可用的量化工具粗筛，再逐只核对；条件口径以你的策略为准。</p>
      </aside>

      <main className="flex min-h-screen min-w-0 flex-1 flex-col bg-white lg:h-screen">
        {!editing ? (
          <div className="flex items-center gap-2 border-b border-[#dce0dc] bg-white p-3 lg:hidden">
            <select
              className="input-base h-10 min-w-0 flex-1 text-sm"
              aria-label="选择选股方案"
              value={selected?.taskId ?? ""}
              disabled={loading}
              onChange={(event) => appNavigate(event.target.value ? `/screen?task=${encodeURIComponent(event.target.value)}` : "/screen")}
            >
              <option value="">选择选股方案</option>
              {tasks.map((task) => <option key={task.taskId} value={task.taskId}>{task.revision.name}</option>)}
            </select>
            <button type="button" className="btn-primary h-10 shrink-0 px-3 text-xs" onClick={() => appNavigate("/screen?task=new&edit=1")}><Plus size={14} aria-hidden="true" />新建</button>
          </div>
        ) : null}
        {editing ? (
          <ScreenSchemeForm
            task={requestedId === "new" ? null : selected}
            mode={requestedId === "new" ? "create" : "edit"}
            onSaved={(id) => { void load(); appNavigate(`/screen?task=${encodeURIComponent(id)}`); }}
            onCancel={() => appNavigate(selected ? `/screen?task=${encodeURIComponent(selected.taskId)}` : "/screen")}
          />
        ) : selected ? (
          <SchemeDetail task={selected} onChanged={load} onEdit={() => appNavigate(`/screen?task=${encodeURIComponent(selected.taskId)}&edit=1`)} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <h1 className="text-base font-semibold">选股</h1>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-[#6f7c73]">
              {loading ? "正在加载选股方案…" : error ? error : "这里只配置范围、条件和运行时间，选股由助手完成；每次的候选表在这里看。第一次配，新建时有示例可以点。"}
            </p>
            <button type="button" className="btn-primary mt-4 px-3 py-1.5 text-xs" onClick={() => appNavigate("/screen?task=new&edit=1")}>
              <Plus size={14} aria-hidden="true" />新建选股方案
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

function SchemeDetail({ task, onChanged, onEdit }: { task: AutomationTask; onChanged: () => Promise<void>; onEdit: () => void }) {
  const appNavigate = useAppNavigate();
  const filePanel = useFilePanel();
  const params = readScreenParams(task.revision.instruction);
  const [runs, setRuns] = useState<AutomationTaskRun[]>([]);
  const [table, setTable] = useState<Table | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const published = runs.find((run) => run.status === "succeeded" && run.outputAssetId && run.outputVersionId) ?? null;
  const latest = runs[0] ?? null;
  const { candidates, notes } = splitScreenTable(table);
  const showJudgment = params?.depth !== "facts";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await withTimeout(fetchAutomationRuns(task.taskId, 10)) as AutomationTaskRun[];
      setRuns(next);
      const target = next.find((run) => run.status === "succeeded" && run.outputAssetId && run.outputVersionId);
      if (!target) { setTable(null); return; }
      const response = await withTimeout(fetch(`/api/assets/${encodeURIComponent(target.outputAssetId!)}/versions/${encodeURIComponent(target.outputVersionId!)}/workbook`, { credentials: "same-origin" }));
      const body = (await response.json().catch(() => null)) as { ok?: boolean; data?: WorkbookPreviewData; error?: { message?: string } } | null;
      if (!body?.ok) throw new Error(body?.error?.message || "候选表暂时无法读取");
      setTable(sheetToScreenTable(body.data ?? null));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "候选表暂时无法读取");
    } finally {
      setLoading(false);
    }
  }, [task.taskId]);
  useEffect(() => { void load(); }, [load]);

  async function runNow() {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await runAutomationNow(task.taskId);
      setNotice("已交给助手选股，通常需要几分钟。完成后点「刷新」看候选表。");
      window.setTimeout(() => { void load(); void onChanged(); }, 8000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "触发运行失败");
    } finally {
      setBusy(false);
    }
  }

  function openWorkbook() {
    if (published?.outputAssetId && published.outputVersionId) {
      filePanel.openAssetPreview({ kind: "asset", assetId: published.outputAssetId, versionId: published.outputVersionId, title: task.revision.name });
    }
  }

  const scopeText = params ? (params.scope === "watchlist" || params.scope === "holding" ? SCREEN_SCOPE_LABEL[params.scope] : params.scopeText || "范围未写明") : "";

  function askCandidate(candidate: Candidate) {
    const objectLabel = candidate.name ? `${candidate.name}${candidate.code ? `（${candidate.code}）` : ""}` : candidate.code;
    const lines = [
      `请结合选股方案「${task.revision.name}」的这次候选结果，分析${objectLabel}。`,
      published?.finishedAt ? `结果时间：${formatTime(published.finishedAt)}。` : "",
      `收盘价：${candidate.price || "—"}，涨跌幅：${changeText(candidate.change)}。`,
      `命中规则：${candidate.rules || "—"}。`,
    ];
    if (showJudgment && candidate.verdict) lines.push(`当前结论：${candidate.verdict}。`);
    if (showJudgment && candidate.next) lines.push(`下一步条件：${candidate.next}。`);
    lines.push("请解释它为什么入选、还需要验证什么，区分事实与判断，不要给交易指令。");
    appNavigate(`/chat?new=1&prompt=${encodeURIComponent(lines.filter(Boolean).join("\n"))}`);
  }

  return (
    <>
      <header className="flex flex-wrap items-center gap-3 border-b border-[#dce0dc] px-4 py-3 sm:px-6">
        <div className="min-w-0 w-full flex-none sm:w-auto sm:flex-1">
          <h1 className="truncate text-base font-semibold">{task.revision.name}</h1>
          <p className="truncate text-xs text-[#6f7c73]">{task.status === "active" ? `自动运行 · ${scheduleLabel(task)}` : "手动运行"}{published ? ` · 候选表 ${formatTime(published.finishedAt)}` : ""}</p>
        </div>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={onEdit}><Pencil size={14} aria-hidden="true" />编辑</button>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void load()} disabled={loading}>刷新</button>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={openWorkbook} disabled={!published}><FileSpreadsheet size={14} aria-hidden="true" />打开文件</button>
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => void runNow()} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}立即选股
        </button>
        <button
          type="button"
          className="btn-secondary px-3 py-1.5 text-xs"
          onClick={() => appNavigate(semanticContextChatUrl({ kind: "automation_task", id: task.taskId, versionId: task.revision.revisionId, label: task.revision.name }))}
        >
          <MessageCircle size={14} aria-hidden="true" />在对话中继续
        </button>
      </header>
      {notice ? <div className="border-b border-emerald-200 bg-emerald-50 px-5 py-2 text-xs text-emerald-800">{notice}</div> : null}
      {error ? <div className="border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700">{error}</div> : null}
      <div className="flex-1 overflow-auto bg-[#f6f8f6] px-4 py-5 sm:px-6">
        <div className="grid gap-5 2xl:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.65fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            {loading ? (
              <div className="flex items-center gap-2 rounded-2xl border border-[#dce0dc] bg-white px-4 py-6 text-sm text-[#7a827c]"><Loader2 size={16} className="animate-spin" aria-hidden="true" />读取候选表…</div>
            ) : !published ? (
              <div className="rounded-2xl border border-[#dce0dc] bg-white px-4 py-6 text-sm leading-relaxed text-[#7a827c]">
                {latest ? `最近一次运行${RUN_LABEL[latest.status] ?? latest.status}${latest.errorMessage ? `：${latest.errorMessage}` : "，没有产出候选表。"} ` : "这个方案还没有运行过。"}点「立即选股」现在跑一次{task.status === "active" ? "，或等下一个运行时间" : ""}。
              </div>
            ) : candidates.length ? (
              <>
                <section className="overflow-hidden rounded-2xl border border-[#dce0dc] bg-white shadow-sm" aria-labelledby="screen-candidates-title">
                  <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#e3e8e4] px-4 py-4 sm:px-5">
                    <div>
                      <h2 id="screen-candidates-title" className="text-base font-semibold text-[#303632]">本次候选 <span className="ml-1 text-xl tabular-nums">{candidates.length}</span><span className="ml-1 text-sm font-normal text-[#6f7c73]">只</span></h2>
                      <p className="mt-1 text-sm text-[#6f7c73]">逐只看懂为什么入选，以及接下来等什么</p>
                    </div>
                    <p className="text-xs text-[#8a938c]">结果时间 {formatTime(published.finishedAt) || "—"}</p>
                  </div>
                  <CandidateList candidates={candidates} showJudgment={showJudgment} onAsk={askCandidate} />
                </section>
                <details className="rounded-2xl border border-[#dce0dc] bg-white px-4 py-3 sm:px-5">
                  <summary className="cursor-pointer text-sm font-medium text-[#59635c]">查看原始候选表</summary>
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full border-collapse text-sm">
                      <thead><tr>{table?.header.map((cell, index) => <th key={index} className="border-b border-[#dce0dc] px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-[#59635c]">{cell || `列 ${index + 1}`}</th>)}</tr></thead>
                      <tbody>
                        {table?.rows.map((row, rowIndex) => (
                          <tr key={rowIndex} className="hover:bg-[#f6f8f6]">
                            {row.map((cell, cellIndex) => <td key={cellIndex} className="min-w-[88px] max-w-[280px] border-b border-[#edf0ed] px-3 py-2 align-top text-[#202123]">{cell}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            ) : (
              <div className="rounded-2xl border border-[#dce0dc] bg-white px-4 py-6">
                <p className="text-sm text-[#7a827c]">{notes.length ? "这次运行没有筛出候选。助手在表里留了以下备注：" : "这次运行没有筛出候选（只有表头的空表）。"}</p>
                {notes.length ? <ul className="mt-3 space-y-2">{notes.map((note, index) => <li key={index} className="rounded-xl bg-[#f6f8f6] px-3 py-2 text-sm leading-6 text-[#59635c]">{note}</li>)}</ul> : null}
              </div>
            )}
            <p className="text-xs leading-relaxed text-[#8a938c]">候选仅供研究参考，不是交易指令。「追问」会带上这只股票本次结果中的事实与判断，进入问股后由你确认发送。</p>
          </div>
          <aside className="flex flex-col gap-4">
            <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 sm:p-5">
              <h2 className="text-base font-semibold text-[#303632]">本次筛选条件</h2>
              {params ? (
                <dl className="mt-3 space-y-3 text-sm">
                  <ConditionRow label="范围" value={scopeText} />
                  <ConditionRow label="策略条件" value={params.basis} />
                  <ConditionRow label="候选上限" value={`${params.limit || "不限"} 只`} />
                  <ConditionRow label="复核方式" value={params.depth === "facts" ? "快速初筛" : "逐只详细复核"} />
                  <ConditionRow label="运行" value={task.status === "active" ? `自动 · ${scheduleLabel(task)}` : "手动运行"} />
                </dl>
              ) : <p className="mt-2 text-sm leading-relaxed text-[#59635c]">{task.revision.instruction || task.revision.description || "这个方案没有写指令。"}</p>}
              {!params ? <p className="mt-2 text-xs text-[#a86f18]">这个方案不是在选股页建的，没有结构化参数；点「编辑」补全。</p> : null}
              <div className="mt-4 flex flex-wrap gap-2 border-t border-[#edf0ed] pt-3">
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate("/strategies")}>查看策略</button>
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate(`/automations/${encodeURIComponent(task.taskId)}`)}>任务设置</button>
              </div>
            </section>
            <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 sm:p-5">
              <h2 className="text-base font-semibold text-[#303632]">最近运行</h2>
              <ul className="mt-2 divide-y divide-[#edf0ed] text-xs">
                {runs.slice(0, 6).map((run) => (
                  <li key={run.runId} className="flex items-center gap-2 py-2.5">
                    <span className="w-14 shrink-0 whitespace-nowrap text-[#8a938c]">{formatTime(run.finishedAt ?? run.startedAt ?? run.claimedAt)}</span>
                    <span className={`shrink-0 ${toneOf(run.status)}`}>{RUN_LABEL[run.status] ?? run.status}</span>
                    <span className="min-w-0 flex-1 truncate text-[#6f7c73]">{run.resultSummary || run.errorMessage || (run.outputAssetId ? "已产出候选表" : "")}</span>
                  </li>
                ))}
                {runs.length === 0 ? <li className="py-2 text-[#8a938c]">还没有运行记录。</li> : null}
              </ul>
            </section>
          </aside>
        </div>
      </div>
    </>
  );
}

function ConditionRow({ label, value }: { label: string; value: string }) {
  return <div className="grid grid-cols-[64px_minmax(0,1fr)] gap-2"><dt className="text-[#8a938c]">{label}</dt><dd className="break-words leading-5 text-[#303632]">{value || "—"}</dd></div>;
}

function CandidateList({ candidates, showJudgment, onAsk }: { candidates: Candidate[]; showJudgment: boolean; onAsk: (candidate: Candidate) => void }) {
  const gridTemplateColumns = showJudgment
    ? "minmax(140px,0.9fr) 100px minmax(170px,1.25fr) minmax(110px,0.7fr) minmax(160px,1.1fr) 64px"
    : "minmax(160px,1fr) 110px minmax(260px,1.8fr) 64px";
  return (
    <>
      <div className="hidden xl:block">
        <div className="grid items-center gap-3 border-b border-[#edf0ed] bg-[#fafbfa] px-5 py-2.5 text-xs font-medium text-[#7a827c]" style={{ gridTemplateColumns }}>
          <span>对象</span><span>收盘 / 涨跌</span><span>为什么入选</span>{showJudgment ? <><span>当前判断</span><span>下一步条件</span></> : null}<span>操作</span>
        </div>
        <div className="divide-y divide-[#edf0ed]">
          {candidates.map((candidate, index) => (
            <div key={`${candidate.code}-${index}`} className="grid items-start gap-3 px-5 py-4 transition hover:bg-[#fafcfa]" style={{ gridTemplateColumns }}>
              <CandidateObject candidate={candidate} />
              <CandidatePrice candidate={candidate} />
              <p className="text-sm leading-6 text-[#303632]">{candidate.rules || "—"}</p>
              {showJudgment ? <><CandidateVerdict candidate={candidate} /><p className="text-sm leading-6 text-[#303632]">{candidate.next || "—"}</p></> : null}
              <CandidateAsk candidate={candidate} onAsk={onAsk} />
            </div>
          ))}
        </div>
      </div>
      <div className="divide-y divide-[#e3e8e4] xl:hidden">
        {candidates.map((candidate, index) => (
          <article key={`${candidate.code}-${index}`} className="px-4 py-5 sm:px-5">
            <div className="flex items-start justify-between gap-4">
              <CandidateObject candidate={candidate} />
              <CandidatePrice candidate={candidate} mobile />
            </div>
            <div className="mt-4 rounded-xl bg-[#f6f8f6] px-3 py-3">
              <p className="text-xs font-medium text-[#7a827c]">为什么入选</p>
              <p className="mt-1 text-sm leading-6 text-[#303632]">{candidate.rules || "—"}</p>
            </div>
            {showJudgment ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div><p className="text-xs font-medium text-[#7a827c]">当前判断</p><div className="mt-1"><CandidateVerdict candidate={candidate} /></div></div>
                <div><p className="text-xs font-medium text-[#7a827c]">下一步条件</p><p className="mt-1 text-sm leading-6 text-[#303632]">{candidate.next || "—"}</p></div>
              </div>
            ) : null}
            <div className="mt-4 flex justify-end"><CandidateAsk candidate={candidate} onAsk={onAsk} /></div>
          </article>
        ))}
      </div>
    </>
  );
}

function CandidateObject({ candidate }: { candidate: Candidate }) {
  return <div className="min-w-0"><p className="truncate text-[15px] font-semibold text-[#202123]">{candidate.name || candidate.code}</p><p className="mt-1 truncate text-xs text-[#8a938c]">{candidate.code}{candidate.industry ? ` · ${candidate.industry}` : ""}</p></div>;
}

function CandidatePrice({ candidate, mobile = false }: { candidate: Candidate; mobile?: boolean }) {
  return <div className={mobile ? "shrink-0 text-right" : ""}><p className="text-sm font-medium tabular-nums text-[#303632]">{candidate.price || "—"}</p><p className={`mt-1 text-sm tabular-nums ${changeTone(candidate.change)}`}>{changeText(candidate.change)}</p></div>;
}

function CandidateVerdict({ candidate }: { candidate: Candidate }) {
  return <span className="inline-flex rounded-full bg-[#eef3ee] px-2.5 py-1 text-xs font-medium leading-5 text-[#365b40]">{candidate.verdict || "—"}</span>;
}

function CandidateAsk({ candidate, onAsk }: { candidate: Candidate; onAsk: (candidate: Candidate) => void }) {
  return <button type="button" className="btn-ghost inline-flex shrink-0 items-center gap-1 whitespace-nowrap px-1 py-1 text-xs text-[#365b40]" aria-label={`追问 ${candidate.name || candidate.code}`} onClick={() => onAsk(candidate)}><MessageCircle size={14} aria-hidden="true" />追问</button>;
}
