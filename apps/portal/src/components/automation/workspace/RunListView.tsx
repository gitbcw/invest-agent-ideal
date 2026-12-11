"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Clock3, Filter, X } from "lucide-react";
import type { AutomationTaskRun, AutomationRunsListRequest } from "@/lib/protocol";
import { fetchAutomationRuns } from "../api";
import { startDateForQuery, endDateForQuery, groupRunsByDate } from "./format";
import { parseQueryList, replaceAutomationQuery, readError } from "./query";
import { Skeleton } from "./Primitives";
import { RunRow } from "./RunRow";

export function RunListView({
  onError,
  retryKey,
}: {
  onError: (message: string) => void;
  retryKey: number;
}) {
  const pathname = usePathname() || "/automations/runs";
  const router = useRouter();
  const searchParams = useSearchParams();
  const [runs, setRuns] = useState<AutomationTaskRun[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [filterOpen, setFilterOpen] = useState(false);
  const search = searchParams.get("query") || "";
  // 筛选项按地址栏里的原始串记忆：searchParams 每次渲染都是新对象，直接依赖它会失去记忆效果
  const statusesParam = searchParams.get("statuses");
  const originsParam = searchParams.get("origins");
  const deliveryStatusesParam = searchParams.get("deliveryStatuses");
  const statuses = useMemo(() => parseQueryList(statusesParam), [statusesParam]);
  const origins = useMemo(() => parseQueryList(originsParam), [originsParam]);
  const deliveryStatuses = useMemo(() => parseQueryList(deliveryStatusesParam), [deliveryStatusesParam]);
  const hasOutputParam = searchParams.get("hasOutput") || "";
  // 从任务详情“查看全部”进来时地址带 taskId：只看这个任务，并在列表上方给出可清除的标记
  const taskId = searchParams.get("taskId") || "";
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const query = useMemo<AutomationRunsListRequest>(
    () => ({
      query: search.trim() || undefined,
      taskId: taskId || undefined,
      statuses: statuses.length
        ? (statuses as AutomationRunsListRequest["statuses"])
        : undefined,
      origins: origins.length
        ? (origins as AutomationRunsListRequest["origins"])
        : undefined,
      deliveryStatuses: deliveryStatuses.length ? deliveryStatuses : undefined,
      hasOutput:
        hasOutputParam === "yes"
          ? true
          : hasOutputParam === "no"
            ? false
            : undefined,
      from: startDateForQuery(from),
      to: endDateForQuery(to),
      limit: 50,
    }),
    [
      search,
      taskId,
      statuses,
      origins,
      deliveryStatuses,
      hasOutputParam,
      from,
      to,
    ],
  );
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      fetchAutomationRuns(query)
        .then((data) => {
          if (!cancelled) {
            setRuns(data.items);
            setCursor(data.nextCursor);
          }
        })
        .catch((cause) => {
          if (!cancelled) onError(readError(cause));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onError, query, retryKey]);
  const groups = useMemo(() => groupRunsByDate(runs), [runs]);
  const activeFilterCount =
    statuses.length +
    origins.length +
    deliveryStatuses.length +
    (taskId ? 1 : 0) +
    (hasOutputParam ? 1 : 0) +
    (from ? 1 : 0) +
    (to ? 1 : 0);
  const noResultsWithFilters = Boolean(search || activeFilterCount);
  function updateFilters(changes: Record<string, string | null>) {
    replaceAutomationQuery(router, pathname, searchParams, changes);
  }
  function clearFilters() {
    replaceAutomationQuery(router, pathname, searchParams, {
      query: null,
      taskId: null,
      statuses: null,
      origins: null,
      deliveryStatuses: null,
      hasOutput: null,
      from: null,
      to: null,
    });
    setFilterOpen(false);
  }
  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    try {
      const data = await fetchAutomationRuns({ ...query, cursor });
      setRuns((current) => [...current, ...data.items]);
      setCursor(data.nextCursor);
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setLoading(false);
    }
  }
  return (
    <main className="mx-auto w-full max-w-[1200px] px-4 py-5 sm:px-6 lg:py-7">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
            运行记录
          </h2>
          <p className="mt-1 text-sm text-[#768178]">
            查看所有任务的执行结果、失败原因和投递状态。
          </p>
          {taskId ? (
            <div className="mt-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-[#dfe6df] bg-white px-3 py-1.5 text-sm text-[#405047]">
              <span className="shrink-0">只看这个任务：</span>
              <span className="truncate font-medium">
                {runs.find((run) => run.taskId === taskId)?.taskName || taskId}
              </span>
              <button
                type="button"
                aria-label="清除任务筛选"
                className="shrink-0 rounded p-0.5 text-[#8a958c] hover:bg-[#f1f6f1] hover:text-[#405047]"
                onClick={() => updateFilters({ taskId: null })}
              >
                <X size={14} />
              </button>
            </div>
          ) : null}
        </div>
        <div className="relative">
          <button
            type="button"
            className={`btn-secondary h-10 px-3 ${filterOpen ? "bg-[#f1f6f1]" : ""}`}
            onClick={() => setFilterOpen((value) => !value)}
            aria-expanded={filterOpen}
          >
            <Filter size={15} />
            筛选
            {activeFilterCount ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#dcebdd] px-1 text-[11px] text-[#3e6447]">
                {activeFilterCount}
              </span>
            ) : null}
            <ChevronDown size={14} />
          </button>
          {filterOpen ? (
            <div className="absolute right-0 top-12 z-20 w-80 rounded-xl border border-[#dfe6df] bg-white p-3 shadow-lg">
              <label className="block text-sm">
                <span className="block font-medium">运行状态</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={statuses[0] || ""}
                  onChange={(event) =>
                    updateFilters({ statuses: event.target.value || null })
                  }
                >
                  <option value="">全部状态</option>
                  <option value="running">运行中</option>
                  <option value="succeeded">成功</option>
                  <option value="failed">失败</option>
                  <option value="skipped">已跳过</option>
                  <option value="cancelled">已取消</option>
                </select>
              </label>
              <label className="mt-3 block text-sm">
                <span className="block font-medium">触发来源</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={origins[0] || ""}
                  onChange={(event) =>
                    updateFilters({ origins: event.target.value || null })
                  }
                >
                  <option value="">全部来源</option>
                  <option value="scheduled">计划运行</option>
                  <option value="manual">手动运行</option>
                </select>
              </label>
              <label className="mt-3 block text-sm">
                <span className="block font-medium">通知投递</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={deliveryStatuses[0] || ""}
                  onChange={(event) =>
                    updateFilters({
                      deliveryStatuses: event.target.value || null,
                    })
                  }
                >
                  <option value="">全部投递状态</option>
                  <option value="pending">等待投递</option>
                  <option value="sent">已发送</option>
                  <option value="suppressed">按条件未发送</option>
                  <option value="failed">投递失败</option>
                  <option value="not_requested">未请求</option>
                </select>
              </label>
              <label className="mt-3 block text-sm">
                <span className="block font-medium">文件变更</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={hasOutputParam}
                  onChange={(event) =>
                    updateFilters({ hasOutput: event.target.value || null })
                  }
                >
                  <option value="">全部</option>
                  <option value="yes">有文件变更</option>
                  <option value="no">没有文件变更</option>
                </select>
              </label>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <label className="text-sm">
                  <span className="block font-medium">开始日期</span>
                  <input
                    type="date"
                    className="input-base mt-1 h-9 w-full text-sm"
                    value={from}
                    onChange={(event) =>
                      updateFilters({ from: event.target.value || null })
                    }
                  />
                </label>
                <label className="text-sm">
                  <span className="block font-medium">结束日期</span>
                  <input
                    type="date"
                    className="input-base mt-1 h-9 w-full text-sm"
                    value={to}
                    onChange={(event) =>
                      updateFilters({ to: event.target.value || null })
                    }
                  />
                </label>
              </div>
              <button
                type="button"
                className="mt-3 w-full rounded-lg bg-[#f4f7f4] px-3 py-2 text-left text-xs text-[#5e6c62] hover:bg-[#edf3ed]"
                onClick={clearFilters}
              >
                清除搜索和筛选
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="border-y border-[#e1e6e2] bg-white">
        {loading && !runs.length ? (
          <div className="space-y-2 p-4">
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </div>
        ) : runs.length ? (
          <div className="p-3 sm:p-5">
            {groups.map((group) => (
              <section key={group.key} className="mb-6 last:mb-0">
                <h3 className="mb-2 px-2 text-sm font-semibold text-[#5d6b61]">
                  {group.label}
                </h3>
                <div className="overflow-hidden rounded-lg border border-[#edf0ed]">
                  {group.runs.map((run) => (
                    <RunRow key={run.runId} run={run} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="px-6 py-20 text-center">
            <Clock3 size={32} className="mx-auto text-[#a2aca4]" />
            <h3 className="mt-3 font-medium">
              {noResultsWithFilters
                ? "没有找到匹配的运行记录"
                : "还没有运行记录"}
            </h3>
            <p className="mt-1 text-sm text-[#879188]">
              {noResultsWithFilters
                ? "试试换个关键词，或清除筛选条件。"
                : "任务执行后，结果会按日期出现在这里。"}
            </p>
            {noResultsWithFilters ? (
              <button
                type="button"
                className="btn-secondary mt-5"
                onClick={clearFilters}
              >
                清除搜索和筛选
              </button>
            ) : (
              <Link
                href="/automations"
                className="btn-secondary mt-5 inline-flex"
              >
                返回任务列表
              </Link>
            )}
          </div>
        )}
      </div>
      {cursor ? (
        <div className="flex justify-center py-5">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadMore()}
            disabled={loading}
          >
            加载更多
          </button>
        </div>
      ) : null}
    </main>
  );
}
