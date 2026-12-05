"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowRight, BellRing, CheckCircle2, ChevronRight, FileText, Lightbulb, Loader2, MessageCircle } from "lucide-react";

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
  const bucketOrder: Record<AttentionItem["attentionBucket"], number> = { action_required: 0, delivery_notice: 1, system_recovering: 2 };
  const visibleAttention = [...attention.items].sort((a, b) => bucketOrder[a.attentionBucket] - bucketOrder[b.attentionBucket]).slice(0, 3);
  const activeTasks = tasks.filter((task) => task.status === "active");
  const taskFocusRuns = todayRuns.filter((run) => run.status === "failed" || run.status === "cancelled" || run.status === "running").slice(0, 4);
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
        <header className="border-b border-[#dce0dc] bg-white px-4 py-6 sm:px-8">
          <div className="mx-auto w-full max-w-[1120px]">
            <h1 className="text-2xl font-semibold tracking-tight">{greeting}，{username}</h1>
            <p className="mt-1 text-sm text-[#6f7c73]">{todayLabel} · 先看看今天有什么值得注意</p>
            <form className="mt-5 flex items-center gap-2 rounded-xl border border-[#cfd8d1] bg-white px-3 py-2 shadow-sm focus-within:border-[#365b40]" onSubmit={submitQuestion}>
              <Lightbulb size={19} className="shrink-0 text-[#365b40]" aria-hidden="true" />
              <input
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#9aa39c]"
                placeholder="问一只股票、一个策略，或今天有什么需要注意"
                aria-label="问一句"
              />
              <button type="submit" className="btn-primary shrink-0 px-3 py-1.5 text-xs" disabled={!question.trim()}>
                去问股<ArrowRight size={14} aria-hidden="true" />
              </button>
            </form>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-[1120px] flex-1 flex-col gap-5 px-4 py-6 sm:px-8">
          <section aria-labelledby="home-attention-title">
            <div className="flex items-end justify-between gap-3">
              <div>
                <h2 id="home-attention-title" className="flex items-center gap-2 text-base font-semibold text-[#303632]"><BellRing size={18} className="text-[#365b40]" aria-hidden="true" />今天需要关注</h2>
                <p className="mt-1 text-sm text-[#6f7c73]">需要处理的事和最新变化，集中在这里</p>
              </div>
              <button type="button" className="flex shrink-0 items-center gap-0.5 text-sm text-[#365b40] hover:underline" onClick={() => appNavigate("/attention")}>
                全部事项{attention.actionRequiredCount > 0 ? `（${attention.actionRequiredCount}）` : ""}<ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
            <ul className="mt-3 divide-y divide-[#e3e8e4] overflow-hidden rounded-2xl border border-[#dce0dc] bg-white shadow-sm">
              {!loaded.attention ? <li><RowLoading label="加载需要关注的事项…" /></li> : failed.attention ? <li><RowLoading label="需要关注的事项暂时无法加载" /></li> : visibleAttention.length === 0 ? (
                <li className="flex items-center gap-3 px-4 py-5 text-sm text-[#6f7c73] sm:px-5"><CheckCircle2 size={19} className="shrink-0 text-[#365b40]" aria-hidden="true" />现在没有需要你处理的事项。</li>
              ) : visibleAttention.map((item) => {
                const label = item.attentionBucket === "action_required" ? "需要处理" : item.attentionBucket === "system_recovering" ? "系统处理中" : "提醒";
                return (
                  <li key={item.itemId}>
                    <button type="button" className="flex w-full items-start gap-3 px-4 py-4 text-left transition hover:bg-[#f6f8f6] sm:items-center sm:px-5" onClick={() => appNavigate("/attention")}>
                      <span className={`mt-0.5 shrink-0 rounded-full px-2 py-1 text-xs sm:mt-0 ${item.attentionBucket === "action_required" ? "bg-[#fdf1dc] text-[#8b5a12]" : "bg-[#eef1ee] text-[#59635c]"}`}>{label}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-medium leading-6 text-[#202123]">{item.title}</span>
                        {item.impactSummary ? <span className="mt-0.5 block text-sm leading-5 text-[#6f7c73]">{item.impactSummary}</span> : null}
                      </span>
                      <ArrowRight size={17} className="mt-1 shrink-0 text-[#8a938c] sm:mt-0" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)]">
            <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 sm:p-5" aria-labelledby="home-reports-title">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="home-reports-title" className="text-base font-semibold text-[#303632]">最新报告</h2>
                  <p className="mt-1 text-sm text-[#6f7c73]">从最近的研究结果继续</p>
                </div>
                <button type="button" className="flex shrink-0 items-center gap-0.5 text-sm text-[#365b40] hover:underline" onClick={() => appNavigate("/reports")}>
                  全部报告<ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
              {!loaded.reports ? <RowLoading label="加载报告…" /> : failed.reports ? <p className="mt-3 text-sm text-[#8a938c]">报告列表暂时无法获取。</p> : reports.length === 0 ? <p className="mt-3 text-sm text-[#8a938c]">还没有报告。让助手在对话里生成一份后，会出现在这里。</p> : (
                <ul className="mt-2 divide-y divide-[#edf0ed]">
                  {reports.map((report) => (
                    <li key={report.catalogId}>
                      <button type="button" className="group flex w-full items-center gap-3 py-3 text-left" onClick={() => appNavigate(`/reports?report=${encodeURIComponent(report.catalogId)}`)}>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#eef3ee] text-[#365b40]"><FileText size={17} aria-hidden="true" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium group-hover:text-[#365b40]">{report.name}</span>
                          <span className="mt-0.5 block text-xs text-[#8a938c]">更新于{formatRelative(report.updatedAt)}</span>
                        </span>
                        <ArrowRight size={16} className="shrink-0 text-[#8a938c] transition group-hover:translate-x-0.5 group-hover:text-[#365b40]" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 sm:p-5" aria-labelledby="home-tasks-title">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id="home-tasks-title" className="text-base font-semibold text-[#303632]">任务运行</h2>
                  <p className="mt-1 text-sm text-[#6f7c73]">{activeTasks.length} 个自动任务 · 今日运行 {todayRuns.length} 次</p>
                </div>
                <button type="button" className="flex shrink-0 items-center gap-0.5 text-sm text-[#365b40] hover:underline" onClick={() => appNavigate("/automations")}>
                  全部任务<ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
              {!loaded.tasks ? <RowLoading label="加载任务…" /> : failed.tasks ? <p className="mt-3 text-sm text-[#8a938c]">任务运行情况暂时无法获取。</p> : (
                <>
                  <p className="mt-3 text-sm text-[#6f7c73]">成功 {runCounts.succeeded ?? 0} · 失败 {runCounts.failed ?? 0}{runCounts.running ? ` · 运行中 ${runCounts.running}` : ""}</p>
                  {taskFocusRuns.length ? (
                    <ul className="mt-2 divide-y divide-[#edf0ed]">
                      {taskFocusRuns.map((run) => (
                        <li key={run.runId} className="flex items-center gap-2 py-3 text-sm">
                          <span className="w-12 shrink-0 text-xs text-[#8a938c]">{formatTime(run.finishedAt ?? run.startedAt ?? run.claimedAt)}</span>
                          <span className="min-w-0 flex-1 truncate">{taskNames.get(run.taskId) ?? "定时任务"}</span>
                          <span className={`shrink-0 text-xs ${run.status === "failed" || run.status === "cancelled" ? "text-[#a2343a]" : "text-[#a86f18]"}`}>{RUN_LABEL[run.status]}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="mt-3 flex items-center gap-2 rounded-xl bg-[#f1f6f1] px-3 py-3 text-sm text-[#496452]"><CheckCircle2 size={17} className="shrink-0" aria-hidden="true" />{todayRuns.length ? "没有失败或等待继续的任务。" : "今天还没有任务运行。"}</div>
                  )}
                </>
              )}
            </section>
          </div>

          <section className="rounded-2xl border border-[#dce0dc] bg-white p-4 sm:p-5" aria-labelledby="home-conversations-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="home-conversations-title" className="text-base font-semibold text-[#303632]">继续研究</h2>
                <p className="mt-1 text-sm text-[#6f7c73]">回到最近对话，或让助手把今天汇总成一份简报</p>
              </div>
              <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(BRIEF_PROMPT)}`)}>
                <MessageCircle size={14} aria-hidden="true" />让助手汇总今天
              </button>
            </div>
            {!loaded.conversations ? <RowLoading label="加载对话…" /> : failed.conversations ? <p className="mt-3 text-sm text-[#8a938c]">对话列表暂时无法获取。</p> : conversations.length === 0 ? <p className="mt-3 text-sm text-[#8a938c]">还没有对话。</p> : (
              <ul className="mt-3 grid gap-2 sm:grid-cols-3">
                {conversations.slice(0, 3).map((conversation) => (
                  <li key={conversation.conversationId}>
                    <button type="button" className="flex h-full w-full items-center gap-3 rounded-xl bg-[#f6f8f6] px-3 py-3 text-left transition hover:bg-[#eef3ee]" onClick={() => openConversation(conversation.conversationId)}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{conversation.title || "新的对话"}</span>
                        <span className="mt-0.5 block text-xs text-[#8a938c]">{formatRelative(conversation.updatedAt)}</span>
                      </span>
                      <ArrowRight size={15} className="shrink-0 text-[#8a938c]" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

function RowLoading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-3 text-sm text-[#7a827c]">
      <Loader2 size={16} className="animate-spin" aria-hidden="true" />{label}
    </div>
  );
}
