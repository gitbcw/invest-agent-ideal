"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowRight, ChevronRight, FileText, History, Lightbulb, LineChart, Loader2, MessageCircle, SearchCheck, Send } from "lucide-react";

import type { AutomationTask, AutomationTaskRun, UserAssetCatalogItem } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { listAssets } from "@/components/assets/api";
import { fetchAutomations, fetchAutomationRunList } from "@/components/automation/api";
import { fetchConversations } from "@/components/chat/api";
import { ACTIVE_CONVERSATION_STORAGE_KEY, conversationNavigationUrl } from "@/components/chat/conversation-navigation";
import type { ConversationListItem } from "@/components/chat/types";
import { useAppNavigate } from "@/lib/app-navigation";

interface AttentionItem {
  itemId: string;
  title: string;
  impactSummary: string;
  attentionBucket: "action_required" | "system_recovering" | "delivery_notice";
  lastFailedAt: string;
}

interface AttentionSummary { actionRequiredCount: number; systemRecoveringCount: number; deliveryNoticeCount: number; }

async function fetchAttention(): Promise<{ items: AttentionItem[] } & AttentionSummary> {
  const response = await fetch("/api/attention?status=open");
  const payload = (await response.json().catch(() => null)) as { ok?: boolean; data?: { items: AttentionItem[] } & AttentionSummary } | null;
  if (!payload || payload.ok !== true) throw new Error("待处理列表加载失败");
  return payload.data ?? { items: [], actionRequiredCount: 0, systemRecoveringCount: 0, deliveryNoticeCount: 0 };
}

// 常用工作区入口：都有独立页面，首页只放入口，不重复各页内容。
const WORKSPACES: Array<{ label: string; hint: string; href: string; icon: typeof FileText }> = [
  { label: "选股", hint: "按策略条件看候选表", href: "/screen", icon: SearchCheck },
  { label: "回测", hint: "策略在历史快照上的结果", href: "/backtest", icon: LineChart },
  { label: "复盘", hint: "行业热度与当日排行", href: "/review", icon: History },
  { label: "报告", hint: "按研究对象读报告", href: "/reports", icon: FileText },
];

const BRIEF_PROMPT = "根据我今天的待处理事项、定时任务运行情况和最新报告，生成一份今日简报：先列出需要我判断的事，再给每件事的下一步条件。";

function localDayKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function formatRelative(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const elapsed = Math.max(0, Date.now() - then);
  if (elapsed < 3_600_000) return "刚刚";
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} 小时前`;
  if (elapsed < 7 * 86_400_000) return `${Math.floor(elapsed / 86_400_000)} 天前`;
  return new Date(then).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

// 首页是落地页：某个接口迟迟不回时按「暂时无法获取」降级，不一直转圈。
const HOME_REQUEST_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label}请求超时`)), HOME_REQUEST_TIMEOUT_MS);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (cause) => { window.clearTimeout(timer); reject(cause); },
    );
  });
}

const RUN_LABEL: Record<AutomationTaskRun["status"], string> = {
  running: "运行中", succeeded: "成功", failed: "失败", skipped: "跳过", cancelled: "已取消",
};

/** 决策首页（方案一，2026-12-04）：回答「今天要处理什么」。全部读真实接口，没有数据源的板块不展示。 */
export function DecisionHome({ username }: { username: string }) {
  const appNavigate = useAppNavigate();
  const [attention, setAttention] = useState<{ items: AttentionItem[] } & AttentionSummary>({ items: [], actionRequiredCount: 0, systemRecoveringCount: 0, deliveryNoticeCount: 0 });
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [todayRuns, setTodayRuns] = useState<AutomationTaskRun[]>([]);
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [reports, setReports] = useState<UserAssetCatalogItem[]>([]);
  const [loaded, setLoaded] = useState<Record<"attention" | "tasks" | "conversations" | "reports", boolean>>({ attention: false, tasks: false, conversations: false, reports: false });
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [question, setQuestion] = useState("");

  const load = useCallback(async () => {
    const mark = (key: keyof typeof loaded, ok: boolean) => {
      setLoaded((current) => ({ ...current, [key]: true }));
      setFailed((current) => ({ ...current, [key]: !ok }));
    };
    void withTimeout(fetchAttention(), "待处理事项").then(setAttention).catch(() => mark("attention", false)).finally(() => mark("attention", true));
    const today = localDayKey(new Date().toISOString());
    void Promise.all([withTimeout(fetchAutomations({ limit: 50 }), "任务"), withTimeout(fetchAutomationRunList({ limit: 50 }), "运行记录")])
      .then(([taskList, runList]) => {
        setTasks(taskList.items);
        setTodayRuns(runList.items.filter((run) => localDayKey(run.finishedAt ?? run.startedAt ?? run.claimedAt) === today));
      })
      .catch(() => mark("tasks", false))
      .finally(() => mark("tasks", true));
    void withTimeout(fetchConversations({ limit: 5, archived: false }), "对话")
      .then((result) => setConversations(result.items))
      .catch(() => mark("conversations", false))
      .finally(() => mark("conversations", true));
    void withTimeout(listAssets({ status: "active" }), "报告")
      .then((result) => setReports((result.catalog ?? []).filter((item) => item.catalogKind === "report" && item.updatedAt).slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5)))
      .catch(() => mark("reports", false))
      .finally(() => mark("reports", true));
  }, []);
  useEffect(() => { void load(); }, [load]);

  function submitQuestion(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (!text) return;
    appNavigate(`/chat?new=1&prompt=${encodeURIComponent(text)}`);
  }

  function openConversation(conversationId: string) {
    try {
      window.sessionStorage.setItem(ACTIVE_CONVERSATION_STORAGE_KEY, conversationId);
    } catch {
      // ChatShell still receives the URL selection when storage is unavailable.
    }
    appNavigate(conversationNavigationUrl(`${window.location.origin}/chat`, conversationId));
  }

  const taskNames = new Map(tasks.map((task) => [task.taskId, task.revision.name]));
  const actionItems = attention.items.filter((item) => item.attentionBucket === "action_required").slice(0, 3);
  const activeTasks = tasks.filter((task) => task.status === "active");
  const runCounts = todayRuns.reduce<Record<string, number>>((counts, run) => {
    counts[run.status] = (counts[run.status] ?? 0) + 1;
    return counts;
  }, {});
  const greeting = new Date().getHours() < 12 ? "上午好" : new Date().getHours() < 18 ? "下午好" : "晚上好";
  const todayLabel = new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" });

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="home" />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-[#dce0dc] bg-white px-4 py-5 sm:px-8">
          <div className="mx-auto w-full max-w-[1040px]">
            <h1 className="text-xl font-semibold tracking-tight">{greeting}，{username}</h1>
            <p className="mt-0.5 text-xs text-[#6f7c73]">{todayLabel} · 先看需要你判断的事，再决定从哪里开始</p>
            <form className="mt-4 flex items-center gap-2 rounded-xl border border-[#cfd8d1] bg-white px-3 py-2 shadow-sm focus-within:border-[#365b40]" onSubmit={submitQuestion}>
              <Lightbulb size={18} className="shrink-0 text-[#365b40]" aria-hidden="true" />
              <input
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#9aa39c]"
                placeholder="问一句：分析 600519，或今天有什么需要我判断？"
                aria-label="问一句"
              />
              <button type="submit" className="btn-primary px-3 py-1.5 text-xs" disabled={!question.trim()}>
                <Send size={14} aria-hidden="true" />发送
              </button>
            </form>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col gap-4 px-4 py-5 sm:px-8">
          <nav className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="工作区">
            {WORKSPACES.map((item) => (
              <button key={item.href} type="button" className="flex items-center gap-3 rounded-xl border border-[#dce0dc] bg-white px-3 py-2.5 text-left transition hover:bg-[#f6f8f6]" onClick={() => appNavigate(item.href)}>
                <item.icon size={18} className="shrink-0 text-[#365b40]" aria-hidden="true" />
                <span className="min-w-0"><span className="block text-sm font-medium text-[#202123]">{item.label}</span><span className="block truncate text-xs text-[#8a938c]">{item.hint}</span></span>
              </button>
            ))}
          </nav>
          <section aria-labelledby="home-attention-title">
            <div className="flex items-center justify-between">
              <h2 id="home-attention-title" className="text-sm font-semibold text-[#303632]">今天要处理的事</h2>
              <button type="button" className="flex items-center gap-0.5 text-xs text-[#365b40] hover:underline" onClick={() => appNavigate("/attention")}>
                全部待办{attention.actionRequiredCount > 0 ? `（${attention.actionRequiredCount}）` : ""}<ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 sm:gap-3">
              <SummaryCard tone="alert" title="需要你的判断" value={attention.actionRequiredCount} loading={!loaded.attention} failed={Boolean(failed.attention)} onClick={() => appNavigate("/attention")} />
              <SummaryCard tone="muted" title="系统处理中" value={attention.systemRecoveringCount} loading={!loaded.attention} failed={Boolean(failed.attention)} onClick={() => appNavigate("/attention")} />
              <SummaryCard tone="muted" title="提醒" value={attention.deliveryNoticeCount} loading={!loaded.attention} failed={Boolean(failed.attention)} onClick={() => appNavigate("/attention")} />
            </div>
            <ul className="mt-2 divide-y divide-[#e3e8e4] rounded-xl border border-[#dce0dc] bg-white">
              {!loaded.attention ? <RowLoading label="加载待处理事项…" /> : failed.attention ? <RowLoading label="待处理事项暂时无法加载" /> : actionItems.length === 0 ? (
                <li className="px-4 py-3 text-sm text-[#6f7c73]">没有需要你判断的事。</li>
              ) : actionItems.map((item) => (
                <li key={item.itemId}>
                  <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[#f6f8f6]" onClick={() => appNavigate("/attention")}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-[#202123]">{item.title}</span>
                      {item.impactSummary ? <span className="block truncate text-xs text-[#6f7c73]">{item.impactSummary}</span> : null}
                    </span>
                    <ArrowRight size={15} className="shrink-0 text-[#8a938c]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-[#dce0dc] bg-white p-4" aria-labelledby="home-tasks-title">
              <div className="flex items-center justify-between">
                <h2 id="home-tasks-title" className="text-sm font-semibold text-[#303632]">今日任务</h2>
                <button type="button" className="flex items-center gap-0.5 text-xs text-[#365b40] hover:underline" onClick={() => appNavigate("/automations")}>
                  全部任务<ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
              {!loaded.tasks ? <RowLoading label="加载任务…" /> : failed.tasks ? <p className="mt-2 text-xs text-[#8a938c]">任务运行情况暂时无法获取。</p> : (
                <>
                  <p className="mt-1 text-xs text-[#6f7c73]">
                    {activeTasks.length} 个进行中的任务 · 今日运行 {todayRuns.length} 次
                    {todayRuns.length ? `（成功 ${runCounts.succeeded ?? 0} · 失败 ${runCounts.failed ?? 0}${runCounts.running ? ` · 运行中 ${runCounts.running}` : ""}）` : ""}
                  </p>
                  <ul className="mt-2 divide-y divide-[#edf0ed]">
                    {todayRuns.slice(0, 4).map((run) => (
                      <li key={run.runId} className="flex items-center gap-2 py-2 text-sm">
                        <span className="w-12 shrink-0 text-xs text-[#8a938c]">{formatTime(run.finishedAt ?? run.startedAt ?? run.claimedAt)}</span>
                        <span className="min-w-0 flex-1 truncate">{taskNames.get(run.taskId) ?? "定时任务"}</span>
                        <span className={`shrink-0 text-xs ${run.status === "failed" ? "text-[#a2343a]" : run.status === "running" ? "text-[#a86f18]" : "text-[#365b40]"}`}>{RUN_LABEL[run.status]}</span>
                      </li>
                    ))}
                    {todayRuns.length === 0 ? <li className="py-2 text-xs text-[#8a938c]">今天还没有任务运行。</li> : null}
                  </ul>
                </>
              )}
            </section>

            <section className="rounded-xl border border-[#dce0dc] bg-white p-4" aria-labelledby="home-brief-title">
              <h2 id="home-brief-title" className="text-sm font-semibold text-[#303632]">AI 今日简报</h2>
              <p className="mt-1 text-xs text-[#6f7c73]">让助手把今天的待办、任务运行和最新报告归纳成一页，每件事附下一步条件。</p>
              <button
                type="button"
                className="btn-secondary mt-3 px-3 py-1.5 text-xs"
                onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(BRIEF_PROMPT)}`)}
              >
                <MessageCircle size={14} aria-hidden="true" />生成今日简报
              </button>
            </section>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-[#dce0dc] bg-white p-4" aria-labelledby="home-conversations-title">
              <div className="flex items-center justify-between">
                <h2 id="home-conversations-title" className="text-sm font-semibold text-[#303632]">最近对话</h2>
                <button type="button" className="flex items-center gap-0.5 text-xs text-[#365b40] hover:underline" onClick={() => appNavigate("/chat")}>
                  去问股<ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
              {!loaded.conversations ? <RowLoading label="加载对话…" /> : failed.conversations ? <p className="mt-2 text-xs text-[#8a938c]">对话列表暂时无法获取。</p> : conversations.length === 0 ? <p className="mt-2 text-xs text-[#8a938c]">还没有对话。</p> : (
                <ul className="mt-2 divide-y divide-[#edf0ed]">
                  {conversations.map((conversation) => (
                    <li key={conversation.conversationId}>
                      <button type="button" className="flex w-full items-center gap-2 py-2 text-left text-sm transition hover:text-[#365b40]" onClick={() => openConversation(conversation.conversationId)}>
                        <span className="min-w-0 flex-1 truncate">{conversation.title || "新的对话"}</span>
                        <span className="shrink-0 text-xs text-[#8a938c]">{formatRelative(conversation.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-xl border border-[#dce0dc] bg-white p-4" aria-labelledby="home-reports-title">
              <div className="flex items-center justify-between">
                <h2 id="home-reports-title" className="text-sm font-semibold text-[#303632]">最近报告</h2>
                <button type="button" className="flex items-center gap-0.5 text-xs text-[#365b40] hover:underline" onClick={() => appNavigate("/reports")}>
                  全部报告<ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
              {!loaded.reports ? <RowLoading label="加载报告…" /> : failed.reports ? <p className="mt-2 text-xs text-[#8a938c]">报告列表暂时无法获取。</p> : reports.length === 0 ? <p className="mt-2 text-xs text-[#8a938c]">还没有报告。让助手在对话里生成一份后，会出现在这里。</p> : (
                <ul className="mt-2 divide-y divide-[#edf0ed]">
                  {reports.map((report) => (
                    <li key={report.catalogId}>
                      <button type="button" className="flex w-full items-center gap-2 py-2 text-left text-sm transition hover:text-[#365b40]" onClick={() => appNavigate(`/reports?report=${encodeURIComponent(report.catalogId)}`)}>
                        <FileText size={15} className="shrink-0 text-[#8a938c]" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{report.name}</span>
                        <span className="shrink-0 text-xs text-[#8a938c]">{formatRelative(report.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}

function SummaryCard({ tone, title, value, loading, failed, onClick }: {
  tone: "alert" | "muted";
  title: string;
  value: number;
  loading: boolean;
  failed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`flex flex-col items-start gap-1 rounded-xl border px-3 py-3 text-left transition hover:bg-[#f6f8f6] sm:flex-row sm:items-center sm:justify-between sm:px-4 ${
        tone === "alert" && value > 0 ? "border-[#e6c9a4] bg-[#fdf8ec]" : "border-[#dce0dc] bg-white"
      }`}
      onClick={onClick}
    >
      <span className="text-xs text-[#303632]">{title}</span>
      <span className={`text-xl font-semibold tabular-nums sm:text-2xl ${tone === "alert" && value > 0 ? "text-[#a86f18]" : "text-[#202123]"}`}>
        {loading ? "…" : failed ? "—" : value}
      </span>
    </button>
  );
}

function RowLoading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-3 text-sm text-[#7a827c]">
      <Loader2 size={16} className="animate-spin" aria-hidden="true" />{label}
    </div>
  );
}
