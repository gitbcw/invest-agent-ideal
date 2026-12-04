"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { FileSpreadsheet, Loader2, MessageCircle, Pencil, Play, Plus, Search } from "lucide-react";

import type { AutomationTask, AutomationTaskRun } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { activateAutomation, createAutomation, fetchAutomations, fetchAutomationRuns, runAutomationNow, updateAutomation } from "@/components/automation/api";
import { useFilePanel } from "@/components/file-panel/FilePanelProvider";
import { useAppNavigate } from "@/lib/app-navigation";
import { semanticContextChatUrl } from "@/lib/semantic-context";

import {
  buildScreenInstruction, DEFAULT_SCREEN_PARAMS, parsePercent, readScreenParams, SCREEN_COLUMNS, SCREEN_DEPTH_LABEL,
  SCREEN_OUTPUT, SCREEN_SCOPE_LABEL, screenColumnIndex, screenTaskName,
  type ScreenSchemeParams,
  SCREEN_TASK_NAME_PREFIX,
} from "@/lib/screen-scheme";
import type { WorkbookPreviewData } from "@/lib/workbook-preview";

const REQUEST_TIMEOUT_MS = 15_000;
const RUN_LABEL: Record<string, string> = { running: "选股中", succeeded: "已完成", failed: "失败", skipped: "已跳过", cancelled: "已取消" };

type Table = { header: string[]; rows: string[][] };
interface Candidate { code: string; name: string; industry: string; change: number | null; rules: string; verdict: string; next: string; }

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

/** 工作簿第一张表按原样读成表格：第一行是表头，最多展示 200 行。 */
function sheetToTable(workbook: WorkbookPreviewData | null): Table | null {
  const sheet = workbook?.sheets[0];
  if (!sheet) return null;
  const rows = sheet.rows.slice(0, 201).map((row) => {
    const cells: string[] = [];
    // 工作簿单元格的 column 从 1 开始。
    for (const cell of row.cells) cells[cell.column - 1] = cell.text;
    return Array.from({ length: sheet.columnCount }, (_, index) => cells[index] ?? "");
  });
  if (!rows.length) return null;
  return { header: rows[0], rows: rows.slice(1) };
}

/** 按表头把候选表读成结构化候选；表头对不上时按固定列顺序。 */
function toCandidates(table: Table | null): Candidate[] {
  if (!table) return [];
  const index = SCREEN_COLUMNS.map((name, fallback) => screenColumnIndex(table.header, name, fallback));
  return table.rows.filter((row) => row.some((cell) => cell.trim())).map((row) => ({
    code: row[index[0]] ?? "",
    name: row[index[1]] ?? "",
    industry: row[index[2]] ?? "",
    change: parsePercent(row[index[4]] ?? ""),
    rules: row[index[5]] ?? "",
    verdict: row[index[6]] ?? "",
    next: row[index[7]] ?? "",
  }));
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
            <p className="px-2 py-3 text-xs leading-relaxed text-[#7a827c]">还没有选股方案。新建一个，配好范围和条件，助手会按它选股。</p>
          ) : (
            <>
              {active.length ? <div className="flex items-center justify-between px-2 pb-1 pt-2 text-xs text-[#343b36]">进行中<span className="text-[#8a918d]">{active.length}</span></div> : null}
              <ul className="space-y-0.5">{active.map(renderTask)}</ul>
              {others.length ? <div className="flex items-center justify-between px-2 pb-1 pt-3 text-xs text-[#343b36]">已暂停或待处理<span className="text-[#8a918d]">{others.length}</span></div> : null}
              <ul className="space-y-0.5">{others.map(renderTask)}</ul>
            </>
          )}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">选股由助手完成：先用可用的量化工具粗筛，再逐只核对；条件口径以你的策略为准。</p>
      </aside>

      <main className="flex min-h-screen min-w-0 flex-1 flex-col bg-white lg:h-screen">
        {editing ? (
          <SchemeForm
            task={requestedId === "new" ? null : selected}
            onSaved={(id) => { void load(); appNavigate(`/screen?task=${encodeURIComponent(id)}`); }}
            onCancel={() => appNavigate(selected ? `/screen?task=${encodeURIComponent(selected.taskId)}` : "/screen")}
          />
        ) : selected ? (
          <SchemeDetail task={selected} onChanged={load} onEdit={() => appNavigate(`/screen?task=${encodeURIComponent(selected.taskId)}&edit=1`)} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <h1 className="text-base font-semibold">选股</h1>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-[#6f7c73]">
              {loading ? "正在加载选股方案…" : error ? error : "这里只配置范围、条件和运行时间，选股由助手完成；每次的候选表在这里看。"}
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

const FIELD = "block text-xs font-medium text-[#59635c]";

function SchemeForm({ task, onSaved, onCancel }: { task: AutomationTask | null; onSaved: (taskId: string) => void; onCancel: () => void }) {
  const [params, setParams] = useState<ScreenSchemeParams>(() => {
    const stored = readScreenParams(task?.revision.instruction);
    if (stored) return stored;
    // 不是在选股页建的方案：从任务名与指令里尽量还原，其余用默认值。
    return {
      ...DEFAULT_SCREEN_PARAMS,
      title: task ? task.revision.name.replace(new RegExp(`^${SCREEN_TASK_NAME_PREFIX}\\s*·\\s*`), "").trim() || DEFAULT_SCREEN_PARAMS.title : DEFAULT_SCREEN_PARAMS.title,
      basis: task?.revision.instruction?.replace(/\s+/g, " ").trim().slice(0, 500) || DEFAULT_SCREEN_PARAMS.basis,
      time: task?.revision.schedule.time ?? "15:30",
      schedule: task?.status === "active" ? "daily" : "manual",
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (next: Partial<ScreenSchemeParams>) => setParams((current) => ({ ...current, ...next }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const instruction = buildScreenInstruction(params);
    const schedule = { frequency: params.schedule === "daily" ? "trading_days" as const : "daily" as const, time: params.time, timezone: "Asia/Shanghai" as const };
    try {
      let taskId: string;
      if (task) {
        const updated = await updateAutomation(task.taskId, {
          expectedRevision: task.currentRevision, name: screenTaskName(params.title), instruction, schedule, output: SCREEN_OUTPUT, delivery: { mode: "none" },
        });
        taskId = updated.taskId;
        // 自动运行的方案要保持启用；手动方案不动启停状态。
        if (params.schedule === "daily" && updated.status === "paused") await activateAutomation(updated.taskId, updated.currentRevision);
      } else {
        const created = await createAutomation({
          name: screenTaskName(params.title), description: params.basis, instruction, schedule, output: SCREEN_OUTPUT, delivery: { mode: "none" },
        });
        taskId = created.taskId;
      }
      // 先回到方案页再启用自动运行：启用失败时方案已存在，详情页会如实显示「手动运行」，编辑保存可重试。
      onSaved(taskId);
      if (!task && params.schedule === "daily") {
        void activateAutomation(taskId, 1).catch(() => undefined);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex-1 overflow-auto px-4 py-5 sm:px-6">
      <div className="max-w-[720px]">
        <h1 className="text-base font-semibold">{task ? "编辑选股方案" : "新建选股方案"}</h1>
        <p className="mt-0.5 text-xs text-[#6f7c73]">这里配置的是给助手的上下文；选股由助手执行，先用量化工具粗筛，再逐只核对。</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block"><span className={FIELD}>方案名</span><input className="input-base mt-1 h-9 text-sm" value={params.title} maxLength={40} onChange={(event) => patch({ title: event.target.value })} /></label>
          <label className="block"><span className={FIELD}>范围</span>
            <select className="input-base mt-1 h-9 text-sm" value={params.scope} onChange={(event) => patch({ scope: event.target.value as ScreenSchemeParams["scope"] })}>
              {(Object.keys(SCREEN_SCOPE_LABEL) as ScreenSchemeParams["scope"][]).map((scope) => <option key={scope} value={scope}>{SCREEN_SCOPE_LABEL[scope]}</option>)}
            </select>
          </label>
          {params.scope === "industry" || params.scope === "custom" ? (
            <label className="block sm:col-span-2"><span className={FIELD}>范围说明</span><input className="input-base mt-1 h-9 text-sm" value={params.scopeText} maxLength={200} placeholder={params.scope === "industry" ? "例如：半导体、新能源" : "例如：沪深 300 里放量突破的"} onChange={(event) => patch({ scopeText: event.target.value })} /></label>
          ) : null}
          <label className="block sm:col-span-2"><span className={FIELD}>条件依据</span><textarea className="input-base mt-1 min-h-[72px] text-sm" value={params.basis} maxLength={500} placeholder="例如：主策略；另外排除 ST" onChange={(event) => patch({ basis: event.target.value })} /><span className="mt-1 block text-xs text-[#8a938c]">写你的策略名或一句话条件。口径由你决定，助手不会替你新增条件。</span></label>
          <label className="block"><span className={FIELD}>候选数量上限</span>
            <select className="input-base mt-1 h-9 text-sm" value={params.limit} onChange={(event) => patch({ limit: Number(event.target.value) as ScreenSchemeParams["limit"] })}>
              <option value={3}>3 只</option><option value={5}>5 只</option><option value={10}>10 只</option><option value={0}>不限</option>
            </select>
          </label>
          <label className="block"><span className={FIELD}>复核深度</span>
            <select className="input-base mt-1 h-9 text-sm" value={params.depth} onChange={(event) => patch({ depth: event.target.value as ScreenSchemeParams["depth"] })}>
              <option value="facts">{SCREEN_DEPTH_LABEL.facts}</option><option value="verdict">{SCREEN_DEPTH_LABEL.verdict}（更慢，token 更多）</option>
            </select>
          </label>
          <label className="block"><span className={FIELD}>运行时间</span>
            <select className="input-base mt-1 h-9 text-sm" value={params.schedule} onChange={(event) => patch({ schedule: event.target.value as ScreenSchemeParams["schedule"] })}>
              <option value="manual">只在页面手动运行</option><option value="daily">每个交易日自动运行</option>
            </select>
          </label>
          {params.schedule === "daily" ? (
            <label className="block"><span className={FIELD}>时间</span><input type="time" className="input-base mt-1 h-9 text-sm" value={params.time} onChange={(event) => patch({ time: event.target.value })} /></label>
          ) : null}
        </div>
        <p className="mt-4 text-xs leading-relaxed text-[#8a938c]">产出固定为候选表：代码、名称、行业、收盘价、涨跌幅、命中规则、结论、下一步条件。候选是有证据边界的参考，不是交易指令。</p>
        {error ? <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <button type="submit" className="btn-primary px-3 py-1.5 text-xs" disabled={saving || !params.title.trim()}>{saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}{task ? "保存" : "创建方案"}</button>
          <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={onCancel} disabled={saving}>取消</button>
        </div>
      </div>
    </form>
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
  const candidates = toCandidates(table);
  const changes = candidates.map((item) => item.change).filter((value): value is number => value !== null);
  const average = changes.length ? changes.reduce((sum, value) => sum + value, 0) / changes.length : null;
  const rising = changes.filter((value) => value > 0).length;
  const industries = new Map<string, number>();
  for (const item of candidates) if (item.industry) industries.set(item.industry, (industries.get(item.industry) ?? 0) + 1);
  const industryRows = [...industries.entries()].sort((a, b) => b[1] - a[1]);
  const maxChange = Math.max(0.01, ...candidates.map((item) => Math.abs(item.change ?? 0)));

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
  const conditionText = params
    ? `${scopeText} · ${params.basis} · 最多 ${params.limit || "不限"} 只 · ${SCREEN_DEPTH_LABEL[params.depth]}`
    : (task.revision.instruction || task.revision.description || "这个方案没有写指令。");

  return (
    <>
      <header className="flex flex-wrap items-center gap-3 border-b border-[#dce0dc] px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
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
      <div className="flex-1 overflow-auto px-4 py-5 sm:px-6">
        <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.8fr)]">
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatCard label="候选" value={loading ? "…" : String(candidates.length)} unit="只" />
              <StatCard label="平均涨跌幅" value={average === null ? "—" : changeText(average)} tone={average === null ? "" : average >= 0 ? "up" : "down"} />
              <StatCard label="上涨占比" value={changes.length ? `${Math.round((rising / changes.length) * 100)}%` : "—"} unit={changes.length ? `${rising} / ${changes.length}` : ""} />
              <StatCard label="涉及行业" value={String(industryRows.length)} unit="个" />
            </div>
            {loading ? (
              <div className="flex items-center gap-2 rounded-xl border border-[#dce0dc] bg-white px-4 py-6 text-sm text-[#7a827c]"><Loader2 size={16} className="animate-spin" aria-hidden="true" />读取候选表…</div>
            ) : !published ? (
              <div className="rounded-xl border border-[#dce0dc] bg-white px-4 py-6 text-sm leading-relaxed text-[#7a827c]">
                {latest ? `最近一次运行${RUN_LABEL[latest.status] ?? latest.status}${latest.errorMessage ? `：${latest.errorMessage}` : "，没有产出候选表。"} ` : "这个方案还没有运行过。"}点「立即选股」现在跑一次{task.status === "active" ? "，或等下一个运行时间" : ""}。
              </div>
            ) : candidates.length ? (
              <>
                <div className="grid gap-4 md:grid-cols-2">
                  <section className="rounded-xl border border-[#dce0dc] bg-white p-4">
                    <h2 className="text-sm font-semibold text-[#303632]">行业分布</h2>
                    <ul className="mt-3 grid gap-2">
                      {industryRows.slice(0, 8).map(([industry, count]) => (
                        <li key={industry} className="grid grid-cols-[88px_minmax(0,1fr)_28px] items-center gap-2 text-xs">
                          <span className="truncate text-[#59635c]">{industry}</span>
                          <span className="h-2 overflow-hidden rounded bg-[#eef1ee]"><span className="block h-full rounded bg-[#365b40]" style={{ width: `${Math.max(6, (count / candidates.length) * 100)}%` }} /></span>
                          <span className="text-right tabular-nums text-[#8a938c]">{count}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section className="rounded-xl border border-[#dce0dc] bg-white p-4">
                    <h2 className="text-sm font-semibold text-[#303632]">候选涨跌幅</h2>
                    <ul className="mt-3 grid max-h-[220px] gap-2 overflow-auto pr-1">
                      {candidates.slice(0, 12).map((item, index) => (
                        <li key={`${item.code}-${index}`} className="grid grid-cols-[minmax(0,96px)_minmax(0,1fr)_56px] items-center gap-2 text-xs">
                          <span className="truncate text-[#343b36]">{item.name || item.code}</span>
                          <span className="relative h-2 rounded bg-[#eef1ee]">
                            <span className="absolute inset-y-0 left-1/2 w-px bg-[#cfd8d1]" />
                            <span className={`absolute inset-y-0 rounded ${item.change !== null && item.change < 0 ? "right-1/2 bg-[#2f9e6e]" : "left-1/2 bg-[#d64545]"}`} style={{ width: `${(Math.abs(item.change ?? 0) / maxChange) * 50}%` }} />
                          </span>
                          <span className={`text-right tabular-nums ${changeTone(item.change)}`}>{changeText(item.change)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                </div>
                <section className="overflow-x-auto rounded-xl border border-[#dce0dc] bg-white p-4">
                  <h2 className="text-sm font-semibold text-[#303632]">候选表</h2>
                  <table className="mt-3 w-full border-collapse text-sm">
                    <thead><tr>{table?.header.map((cell, index) => <th key={index} className="border-b border-[#dce0dc] px-3 py-2 text-left text-xs font-medium whitespace-nowrap text-[#59635c]">{cell || `列 ${index + 1}`}</th>)}</tr></thead>
                    <tbody>
                      {table?.rows.map((row, rowIndex) => (
                        <tr key={rowIndex} className="hover:bg-[#f6f8f6]">
                          {row.map((cell, cellIndex) => <td key={cellIndex} className="min-w-[88px] max-w-[280px] border-b border-[#edf0ed] px-3 py-2 align-top text-[#202123]">{cell}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              </>
            ) : (
              <div className="rounded-xl border border-[#dce0dc] bg-white px-4 py-6 text-sm text-[#7a827c]">这次运行没有筛出候选（只有表头的空表）。</div>
            )}
            <p className="text-xs leading-relaxed text-[#8a938c]">候选是有证据边界的参考，不是交易指令；「在对话中继续」会把这个方案带进对话，可以逐只追问。</p>
          </div>
          <aside className="flex flex-col gap-4">
            <section className="rounded-xl border border-[#dce0dc] bg-white p-4">
              <h2 className="text-sm font-semibold text-[#303632]">本次上下文</h2>
              <p className="mt-2 text-xs leading-relaxed text-[#59635c]">{conditionText}</p>
              {!params ? <p className="mt-2 text-xs text-[#a86f18]">这个方案不是在选股页建的，没有结构化参数；点「编辑」补全。</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate("/strategies")}>查看策略</button>
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => appNavigate(`/automations/${encodeURIComponent(task.taskId)}`)}>任务设置</button>
              </div>
            </section>
            <section className="rounded-xl border border-[#dce0dc] bg-white p-4">
              <h2 className="text-sm font-semibold text-[#303632]">最近运行</h2>
              <ul className="mt-2 divide-y divide-[#edf0ed] text-xs">
                {runs.slice(0, 6).map((run) => (
                  <li key={run.runId} className="flex items-center gap-2 py-2">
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

function StatCard({ label, value, unit = "", tone = "" }: { label: string; value: string; unit?: string; tone?: "up" | "down" | "" }) {
  return (
    <div className="rounded-xl border border-[#dce0dc] bg-white px-3 py-3">
      <div className="text-xs text-[#6f7c73]">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${tone === "up" ? "text-[#d64545]" : tone === "down" ? "text-[#2f9e6e]" : "text-[#202123]"}`}>
        {value}{unit ? <span className="ml-1 text-xs font-normal text-[#8a938c]">{unit}</span> : null}
      </div>
    </div>
  );
}
