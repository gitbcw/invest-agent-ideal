"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { ChevronRight, Loader2, MessageCircle, Plus, Search } from "lucide-react";

import type { BacktestRunListItem } from "@/lib/protocol";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { ACTIVE_CONVERSATION_STORAGE_KEY, conversationNavigationUrl } from "@/components/chat/conversation-navigation";
import { useAppNavigate } from "@/lib/app-navigation";

// 图表报告走动态加载：ECharts 与报告组件不进页面首屏包（与聊天右栏同一分包）。
const BacktestReport = dynamic(
  () => import("@/components/chat/backtest/BacktestReport").then((module) => module.BacktestReport),
  { ssr: false, loading: () => <div className="flex h-full items-center justify-center text-sm text-[#8e8ea0]">正在加载回测报告…</div> },
);

const REQUEST_TIMEOUT_MS = 15_000;
const START_PROMPT = "用我的主策略最新版本做一次近一年的回测；数据只能近似时先把影响讲清楚，经我同意再跑。";

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中", preflighting: "检查数据准入", running: "运行中", succeeded: "已完成", degraded: "已完成（含近似）",
  blocked: "准入未通过", failed: "运行失败", interrupted: "已中断", cancelled: "已取消",
};
const RESULT_STATUSES = new Set(["succeeded", "degraded"]);

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("回测记录请求超时")), REQUEST_TIMEOUT_MS);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (cause) => { window.clearTimeout(timer); reject(cause); },
    );
  });
}

async function fetchRuns(): Promise<BacktestRunListItem[]> {
  const response = await fetch("/api/backtest-runs", { credentials: "same-origin" });
  const body = (await response.json().catch(() => null)) as { ok?: boolean; data?: { items?: BacktestRunListItem[] }; error?: { message?: string } } | null;
  if (!body?.ok) throw new Error(body?.error?.message || "回测记录加载失败");
  return body.data?.items ?? [];
}

function formatTime(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
}

function windowLabel(run: BacktestRunListItem): string {
  const request = run.request;
  if (request.start_date || request.end_date) return `${request.start_date ?? "…"} ~ ${request.end_date ?? "…"}`;
  return request.trading_days ? `最近 ${request.trading_days} 个交易日` : "";
}

/**
 * 回测页（2026-12-04）：回测记录｜报告。列表读 backtest.runs.list，报告复用聊天右栏的图表报告组件；
 * 已发布产物才有图表，其余运行只给状态。发起回测走对话（prepare → 确认 → run.start）。
 */
export function BacktestLibrary() {
  const appNavigate = useAppNavigate();
  const searchParams = useSearchParams();
  const [runs, setRuns] = useState<BacktestRunListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const requestedId = searchParams.get("run");
  const visible = runs.filter((run) => !search.trim() || run.strategyName.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = visible.find((run) => run.runId === requestedId) ?? runs.find((run) => run.runId === requestedId) ?? null;
  const withReport = visible.filter((run) => run.artifactId && RESULT_STATUSES.has(run.status));
  const others = visible.filter((run) => !(run.artifactId && RESULT_STATUSES.has(run.status)));

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRuns(await withTimeout(fetchRuns()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "回测记录加载失败");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function continueInConversation(run: BacktestRunListItem | null) {
    if (run?.conversationId) {
      try {
        window.sessionStorage.setItem(ACTIVE_CONVERSATION_STORAGE_KEY, run.conversationId);
      } catch {
        // ChatShell still receives the URL selection when storage is unavailable.
      }
      appNavigate(conversationNavigationUrl(`${window.location.origin}/chat`, run.conversationId));
      return;
    }
    const subject = run ? `回测运行 ${run.runId}（策略：${run.strategyName}）` : "回测";
    appNavigate(`/chat?new=1&prompt=${encodeURIComponent(`帮我查看 ${subject} 的进展，结果可用时发布回测报告。`)}`);
  }

  const renderRun = (run: BacktestRunListItem) => (
    <li key={run.runId} className="relative">
      <button
        type="button"
        className={`flex h-11 w-full items-center gap-2 rounded-md px-2 pr-2 text-left text-sm transition ${run.runId === selected?.runId ? "bg-[#fff5f5] text-[#202421]" : "text-[#343b36] hover:bg-[#e8ece9]"}`}
        onClick={() => appNavigate(`/backtest?run=${encodeURIComponent(run.runId)}`)}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate">{run.strategyName}</span>
          <span className="block truncate text-[11px] text-[#8a918d]">{windowLabel(run)}</span>
        </span>
        <span className={`shrink-0 text-[11px] ${run.status === "failed" || run.status === "blocked" ? "text-[#a2343a]" : run.artifactId ? "text-[#365b40]" : "text-[#a86f18]"}`}>
          {STATUS_LABEL[run.status] ?? run.status}
        </span>
      </button>
    </li>
  );

  return (
    <div className="flex min-h-screen bg-[#f1f4f1] text-[#202123]">
      <PortalSidebar active="backtest" />
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-[#dce0dc] bg-[#f1f3f1] lg:flex" aria-label="回测记录">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#dce0dc] bg-[#eef1ee] px-3">
          <span className="text-sm font-semibold">回测记录</span>
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(START_PROMPT)}`)}>
            <Plus size={14} aria-hidden="true" />发起回测
          </button>
        </div>
        <label className="relative m-3 block">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-2.5 text-[#8b948c]" aria-hidden="true" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} className="input-base h-9 !pl-8 text-xs" placeholder="搜索策略" aria-label="搜索回测记录" />
        </label>
        <div className="flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-[#7a827c]"><Loader2 size={14} className="animate-spin" aria-hidden="true" />加载回测记录…</div>
          ) : error ? (
            <div className="px-2 py-3 text-xs text-[#a2343a]">{error}</div>
          ) : visible.length === 0 ? (
            <p className="px-2 py-3 text-xs leading-relaxed text-[#7a827c]">{runs.length ? "没有匹配的记录。" : "还没有回测记录。在问股里让助手按某个策略版本回测，运行会出现在这里。"}</p>
          ) : (
            <>
              {withReport.length ? <div className="flex items-center justify-between px-2 pb-1 pt-2 text-xs text-[#343b36]">有报告<span className="text-[#8a918d]">{withReport.length}</span></div> : null}
              <ul className="space-y-0.5">{withReport.map(renderRun)}</ul>
              {others.length ? <div className="flex items-center justify-between px-2 pb-1 pt-3 text-xs text-[#343b36]">未产出报告<span className="text-[#8a918d]">{others.length}</span></div> : null}
              <ul className="space-y-0.5">{others.map(renderRun)}</ul>
            </>
          )}
        </div>
        <p className="border-t border-[#dce0dc] px-3 py-2 text-[11px] leading-relaxed text-[#8a938c]">结果基于不可变数据快照；回测可复算不等于策略有效，也不代表真实成交。</p>
      </aside>

      <main className="flex min-h-screen min-w-0 flex-1 flex-col bg-white lg:h-screen">
        {selected ? (
          <>
            <header className="flex flex-wrap items-center gap-3 border-b border-[#dce0dc] px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-base font-semibold">{selected.strategyName}</h1>
                <p className="truncate text-xs text-[#6f7c73]">
                  {windowLabel(selected)} · {STATUS_LABEL[selected.status] ?? selected.status} · {formatTime(selected.finishedAt ?? selected.startedAt ?? selected.createdAt)}
                </p>
              </div>
              <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void load()} disabled={loading}>刷新</button>
              <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => continueInConversation(selected)}>
                <MessageCircle size={14} aria-hidden="true" />在对话中继续
              </button>
            </header>
            <div className="relative min-h-0 flex-1" style={{ minHeight: 480 }}>
              {selected.artifactId ? (
                <div className="absolute inset-0"><BacktestReport artifactId={selected.artifactId} fileName="backtest.xlsx" /></div>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#fafafa] px-6 text-center">
                  <p className="text-sm text-[#343541]">{selected.statusNote}</p>
                  {selected.error ? <p className="text-xs text-[#a2343a]">{selected.error.message}</p> : null}
                  <p className="max-w-md text-xs leading-relaxed text-[#8e8ea0]">
                    这次运行还没有发布报告产物，所以只有状态、没有任何量化数字。可以回到它的对话里查看进展，或用当前策略版本再跑一次。
                  </p>
                  <button type="button" className="btn-secondary mt-2 px-3 py-1.5 text-xs" onClick={() => continueInConversation(selected)}>回到这次运行的对话</button>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <h1 className="text-base font-semibold">回测</h1>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-[#6f7c73]">
              {loading ? "正在加载回测记录…" : error ? error : "把策略版本解释成执行协议，在历史快照上成交，先看结果图是否支持这个策略。发起回测在对话里完成：助手会先给协议，经你确认后再运行。"}
            </p>
            <button type="button" className="btn-primary mt-4 px-3 py-1.5 text-xs" onClick={() => appNavigate(`/chat?new=1&prompt=${encodeURIComponent(START_PROMPT)}`)}>
              <Plus size={14} aria-hidden="true" />发起回测
            </button>
            {runs.length ? <button type="button" className="mt-2 flex items-center text-xs text-[#365b40] hover:underline" onClick={() => appNavigate(`/backtest?run=${encodeURIComponent(runs[0].runId)}`)}>打开最近一次运行<ChevronRight size={14} aria-hidden="true" /></button> : null}
          </div>
        )}
      </main>
    </div>
  );
}
