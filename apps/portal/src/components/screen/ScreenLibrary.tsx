"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { FileSpreadsheet, Loader2, MessageCircle, Play, Plus, Search } from "lucide-react";

import type { AutomationTask, AutomationTaskRun } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { fetchAutomations, fetchAutomationRuns, runAutomationNow } from "@/components/automation/api";
import { useFilePanel } from "@/components/file-panel/FilePanelProvider";
import { useAppNavigate } from "@/lib/app-navigation";
import { semanticContextChatUrl } from "@/lib/semantic-context";
import { SCREEN_TASK_NAME_PREFIX } from "@/lib/automation-templates";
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

/** 工作簿第一张表按原样读成表格：第一行是表头，最多展示 100 行。 */
function sheetToTable(workbook: WorkbookPreviewData | null): { header: string[]; rows: string[][] } | null {
  const sheet = workbook?.sheets[0];
  if (!sheet) return null;
  const rows = sheet.rows.slice(0, 101).map((row) => {
    const cells: string[] = [];
    // 工作簿单元格的 column 从 1 开始。
    for (const cell of row.cells) cells[cell.column - 1] = cell.text;
    return Array.from({ length: sheet.columnCount }, (_, index) => cells[index] ?? "");
  });
  if (!rows.length) return null;
  return { header: rows[0], rows: rows.slice(1) };
}

/**
 * 选股页（2026-12-04）：选股方案｜候选表。选股由 Agent 按用户口径执行——方案是一个定时任务
 * （任务名以「选股」开头，模板「选股 · 按策略条件」），候选表是该任务最近一次成功运行产出的 xlsx。
 * 页面只读取和触发运行，不自己算筛选条件。
 */
export function ScreenLibrary() {
  const appNavigate = useAppNavigate();
  const searchParams = useSearchParams();
  const filePanel = useFilePanel();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const requestedId = searchParams.get("task");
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

  function select(task: AutomationTask) {
    appNavigate(`/screen?task=${encodeURIComponent(task.taskId)}`);
  }

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="screen" />
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] lg:flex" aria-label="选股方案">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#dce0dc] bg-[#eef1ee] px-3">
          <span className="text-sm font-semibold">选股方案</span>
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => appNavigate("/automations?view=templates")}>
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
            <p className="px-2 py-3 text-xs leading-relaxed text-[#7a827c]">还没有选股方案。任务名以「{SCREEN_TASK_NAME_PREFIX}」开头的定时任务会出现在这里。</p>
          ) : (
            <>
              {active.length ? <div className="flex items-center justify-between px-2 pb-1 pt-2 text-xs text-[#343b36]">进行中<span className="text-[#8a918d]">{active.length}</span></div> : null}
              <ul className="space-y-0.5">{active.map(renderTask)}</ul>
              {others.length ? <div className="flex items-center justify-between px-2 pb-1 pt-3 text-xs text-[#343b36]">已暂停或待处理<span className="text-[#8a918d]">{others.length}</span></div> : null}
              <ul className="space-y-0.5">{others.map(renderTask)}</ul>
            </>
          )}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">选股由助手按你策略里的条件执行；改条件去「策略」或直接对话。</p>
      </aside>

      <main className="flex min-h-screen min-w-0 flex-1 flex-col bg-white lg:h-screen">
        {selected ? <SchemeDetail task={selected} onChanged={load} /> : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <h1 className="text-base font-semibold">选股</h1>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-[#6f7c73]">
              {loading ? "正在加载选股方案…" : error ? error : "按策略里的条件筛出候选，每只候选带着命中规则进对话。先建一个选股方案，再在这里看每次的候选表。"}
            </p>
            <button type="button" className="btn-primary mt-4 px-3 py-1.5 text-xs" onClick={() => appNavigate("/automations?view=templates")}>
              <Plus size={14} aria-hidden="true" />从模板新建
            </button>
          </div>
        )}
      </main>
    </div>
  );

  function renderTask(task: AutomationTask) {
    const latest = task.latestRun;
    return (
      <li key={task.taskId} className="relative">
        <button
          type="button"
          className={`flex h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition ${task.taskId === selected?.taskId ? "bg-[#fff5f5] text-[#202421]" : "text-[#343b36] hover:bg-[#e8ece9]"}`}
          onClick={() => select(task)}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{task.revision.name}</span>
            <span className="block truncate text-[11px] text-[#8a918d]">{scheduleLabel(task)}{latest?.finishedAt ? ` · 上次 ${formatTime(latest.finishedAt)}` : ""}</span>
          </span>
          {latest ? <span className={`shrink-0 text-[11px] ${latest.status === "failed" ? "text-[#a2343a]" : latest.status === "running" ? "text-[#a86f18]" : "text-[#365b40]"}`}>{RUN_LABEL[latest.status] ?? latest.status}</span> : null}
        </button>
      </li>
    );
  }
}

function SchemeDetail({ task, onChanged }: { task: AutomationTask; onChanged: () => Promise<void> }) {
  const appNavigate = useAppNavigate();
  const filePanel = useFilePanel();
  const [runs, setRuns] = useState<AutomationTaskRun[]>([]);
  const [workbook, setWorkbook] = useState<WorkbookPreviewData | null>(null);
  const [table, setTable] = useState<{ header: string[]; rows: string[][] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const published = runs.find((run) => run.status === "succeeded" && run.outputAssetId && run.outputVersionId) ?? null;
  const latest = runs[0] ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await withTimeout(fetchAutomationRuns(task.taskId, 10)) as AutomationTaskRun[];
      setRuns(next);
      const target = next.find((run) => run.status === "succeeded" && run.outputAssetId && run.outputVersionId);
      if (!target) { setWorkbook(null); setTable(null); return; }
      const response = await withTimeout(fetch(`/api/assets/${encodeURIComponent(target.outputAssetId!)}/versions/${encodeURIComponent(target.outputVersionId!)}/workbook`, { credentials: "same-origin" }));
      const body = (await response.json().catch(() => null)) as { ok?: boolean; data?: WorkbookPreviewData; error?: { message?: string } } | null;
      if (!body?.ok) throw new Error(body?.error?.message || "候选表暂时无法读取");
      setWorkbook(body.data ?? null);
      setTable(sheetToTable(body.data ?? null));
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
      setNotice("已触发运行。选股通常需要几分钟，完成后刷新查看。");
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

  const instruction = task.revision.instruction || task.revision.description || "";

  return (
    <>
      <header className="flex flex-wrap items-center gap-3 border-b border-[#dce0dc] px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{task.revision.name}</h1>
          <p className="truncate text-xs text-[#6f7c73]">{scheduleLabel(task)} · {task.status === "active" ? "进行中" : task.status === "paused" ? "已暂停" : "需要处理"}{published ? ` · 候选表 ${formatTime(published.finishedAt)}` : ""}</p>
        </div>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void load()} disabled={loading}>刷新</button>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={openWorkbook} disabled={!published}><FileSpreadsheet size={14} aria-hidden="true" />打开文件</button>
        <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void runNow()} disabled={busy || task.status !== "active"}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}立即选股
        </button>
        <button
          type="button"
          className="btn-primary px-3 py-1.5 text-xs"
          onClick={() => appNavigate(semanticContextChatUrl({ kind: "automation_task", id: task.taskId, versionId: task.revision.revisionId, label: task.revision.name }))}
        >
          <MessageCircle size={14} aria-hidden="true" />在对话中继续
        </button>
      </header>
      {notice ? <div className="border-b border-emerald-200 bg-emerald-50 px-5 py-2 text-xs text-emerald-800">{notice}</div> : null}
      {error ? <div className="border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700">{error}</div> : null}
      <div className="flex-1 overflow-auto px-4 py-5 sm:px-6">
        <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.6fr)_minmax(260px,0.8fr)]">
          <section className="rounded-xl border border-[#dce0dc] bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-[#303632]">候选表</h2>
              <span className="text-xs text-[#8a938c]">{published ? `来自 ${formatTime(published.finishedAt)} 的运行` : "还没有产出"}</span>
            </div>
            {loading ? (
              <div className="flex items-center gap-2 py-6 text-sm text-[#7a827c]"><Loader2 size={16} className="animate-spin" aria-hidden="true" />读取候选表…</div>
            ) : !published ? (
              <p className="py-6 text-sm leading-relaxed text-[#7a827c]">
                {latest ? `最近一次运行${RUN_LABEL[latest.status] ?? latest.status}${latest.errorMessage ? `：${latest.errorMessage}` : "，没有产出候选表。"} ` : "这个方案还没有运行过。"}
                {task.status === "active" ? "点「立即选股」现在跑一次，或等下一个运行时间。" : "方案当前未启用，先到「任务」里恢复。"}
              </p>
            ) : table ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead><tr>{table.header.map((cell, index) => <th key={index} className="border-b border-[#dce0dc] px-3 py-2 text-left text-xs font-medium text-[#59635c] whitespace-nowrap">{cell || `列 ${index + 1}`}</th>)}</tr></thead>
                  <tbody>
                    {table.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="hover:bg-[#f6f8f6]">
                        {row.map((cell, cellIndex) => <td key={cellIndex} className="min-w-[88px] max-w-[280px] border-b border-[#edf0ed] px-3 py-2 align-top text-[#202123]">{cell}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {table.rows.length === 0 ? <p className="py-6 text-sm text-[#7a827c]">这次运行没有筛出候选（只有表头的空表）。</p> : null}
              </div>
            ) : (
              <p className="py-6 text-sm text-[#7a827c]">候选表是空的。</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-[#8a938c]">候选是有证据边界的参考，不是交易指令；「在对话中继续」会把这个方案带进对话，可以逐只追问。</p>
          </section>
          <aside className="rounded-xl border border-[#dce0dc] bg-white p-4">
            <h2 className="text-sm font-semibold text-[#303632]">本次条件</h2>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-[#59635c]">{instruction || "这个方案没有写指令。"}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate("/strategies")}>查看策略</button>
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate(`/automations/${encodeURIComponent(task.taskId)}`)}>编辑方案</button>
            </div>
            <h2 className="mt-5 text-sm font-semibold text-[#303632]">最近运行</h2>
            <ul className="mt-2 divide-y divide-[#edf0ed] text-xs">
              {runs.slice(0, 6).map((run) => (
                <li key={run.runId} className="flex items-center gap-2 py-2">
                  <span className="w-14 shrink-0 whitespace-nowrap text-[#8a938c]">{formatTime(run.finishedAt ?? run.startedAt ?? run.claimedAt)}</span>
                  <span className={`shrink-0 ${run.status === "failed" ? "text-[#a2343a]" : run.status === "running" ? "text-[#a86f18]" : "text-[#365b40]"}`}>{RUN_LABEL[run.status] ?? run.status}</span>
                  <span className="min-w-0 flex-1 truncate text-[#6f7c73]">{run.resultSummary || run.errorMessage || (run.outputAssetId ? "已产出候选表" : "")}</span>
                </li>
              ))}
              {runs.length === 0 ? <li className="py-2 text-[#8a938c]">还没有运行记录。</li> : null}
            </ul>
          </aside>
        </div>
      </div>
    </>
  );
}
