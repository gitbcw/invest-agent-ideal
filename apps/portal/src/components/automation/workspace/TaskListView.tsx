"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Filter, Loader2, MoreHorizontal, Pause, Play, Search, Sparkles, Trash2, X } from "lucide-react";
import type { AutomationListQuery, AutomationTask, AutomationTaskStatus } from "@/lib/protocol";
import { activateAutomation, batchAutomationAction, deleteAutomation, fetchAutomations, pauseAutomation, runAutomationNow } from "../api";
import { formatFrequency } from "./format";
import { parseQueryList, replaceAutomationQuery, readError } from "./query";
import { Skeleton } from "./Primitives";
import { TaskRow } from "./TaskRow";

type TaskFilter = "all" | AutomationTaskStatus;

export function TaskListView({
  onError,
  batchMode,
  onToggleBatch,
  onExitBatch,
  retryKey,
}: {
  onError: (message: string) => void;
  batchMode: boolean;
  onToggleBatch: () => void;
  onExitBatch: () => void;
  retryKey: number;
}) {
  const pathname = usePathname() || "/automations";
  const router = useRouter();
  const searchParams = useSearchParams();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [menuTaskId, setMenuTaskId] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [runningTaskIds, setRunningTaskIds] = useState<Set<string>>(
    () => new Set(),
  );

  useEffect(() => {
    if (!batchMode) setSelected([]);
  }, [batchMode]);

  const search = searchParams.get("query") || "";
  const rawStatus = searchParams.get("status") || "all";
  const filter: TaskFilter = [
    "all",
    "paused",
    "active",
    "needs_attention",
    "archived",
  ].includes(rawStatus)
    ? (rawStatus as TaskFilter)
    : "all";
  // 筛选项按地址栏里的原始串记忆：searchParams 每次渲染都是新对象，直接依赖它会失去记忆效果
  const frequenciesParam = searchParams.get("frequencies");
  const deliveryModesParam = searchParams.get("deliveryModes");
  const frequencies = useMemo(() => parseQueryList(frequenciesParam), [frequenciesParam]);
  const deliveryModes = useMemo(() => parseQueryList(deliveryModesParam), [deliveryModesParam]);
  const includeArchived = searchParams.get("archived") === "1";

  const query = useMemo<AutomationListQuery>(
    () => ({
      query: search.trim() || undefined,
      statuses:
        filter === "all"
          ? includeArchived
            ? ["needs_attention", "active", "paused", "archived", "deleted"]
            : undefined
          : [filter],
      frequencies: frequencies.length
        ? (frequencies as AutomationListQuery["frequencies"])
        : undefined,
      deliveryModes: deliveryModes.length
        ? (deliveryModes as AutomationListQuery["deliveryModes"])
        : undefined,
      limit: 50,
    }),
    [
      filter,
      includeArchived,
      search,
      frequencies,
      deliveryModes,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      fetchAutomations(query)
        .then((data) => {
          if (cancelled) return;
          setTasks(data.items);
          setCursor(data.nextCursor);
          setSelected([]);
        })
        .catch((cause) => {
          if (!cancelled) onError(readError(cause));
        })
        .finally(() => {
          if (!cancelled) {
            setLoading(false);
            setHasLoaded(true);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onError, query, retryKey]);

  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    try {
      const data = await fetchAutomations({ ...query, cursor });
      setTasks((current) => [...current, ...data.items]);
      setCursor(data.nextCursor);
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setLoading(false);
    }
  }

  function updateFilters(changes: Record<string, string | null>) {
    replaceAutomationQuery(router, pathname, searchParams, changes);
  }

  function clearFilters() {
    replaceAutomationQuery(router, pathname, searchParams, {
      query: null,
      status: null,
      frequencies: null,
      deliveryModes: null,
      archived: null,
    });
    setFilterOpen(false);
  }

  function toggleSelected(id: string) {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }
  function selectVisible() {
    setSelected(
      selected.length === tasks.length ? [] : tasks.map((task) => task.taskId),
    );
  }

  async function doBatch(action: "pause" | "activate" | "delete") {
    const items = tasks.filter((task) => selected.includes(task.taskId));
    if (!items.length) return;
    if (
      action === "delete" &&
      !window.confirm(
        `删除 ${items.length} 个任务？删除后不可恢复，历史运行记录会保留，可在筛选中勾选「显示已归档和已删除」查看。`,
      )
    )
      return;
    if (action === "activate") {
      const withAssets = items.filter(
        (task) => Boolean(task.revision.inputs?.length),
      ).length;
      const withOutputUpdates = items.filter(
        (task) => task.revision.output?.mode === "update",
      ).length;
      const withPush = items.filter(
        (task) =>
          task.revision.delivery?.mode &&
          task.revision.delivery.mode !== "none",
      ).length;
      const frequenciesSummary = [
        ...new Set(
          items.map((task) =>
            formatFrequency(task.revision.schedule.frequency),
          ),
        ),
      ].join("、");
      if (
        !window.confirm(
          `确认启用 ${items.length} 个任务？执行频率包括 ${frequenciesSummary}；其中 ${withAssets} 个会读取资料，${withOutputUpdates} 个会更新已有产物，${withPush} 个会推送通知。`,
        )
      )
        return;
    }
    try {
      const result = await batchAutomationAction({
        action,
        items: items.map((task) => ({
          taskId: task.taskId,
          expectedRevision: task.currentRevision,
        })),
        idempotencyKey: `portal:batch:${action}:${Date.now()}`,
      });
      const successful = result.results.filter(
        (item): item is Extract<typeof item, { ok: true }> => item.ok,
      );
      const failed = result.results.filter((item) => !item.ok);
      const successfulIds = new Set(successful.map((item) => item.taskId));
      setTasks((current) =>
        action === "delete" && !includeArchived
          ? current.filter((task) => !successfulIds.has(task.taskId))
          : current.map(
              (task) =>
                successful.find((item) => item.taskId === task.taskId)?.task ??
                task,
            ),
      );
      setSelected(failed.map((item) => item.taskId));
      const failureDetails = failed
        .slice(0, 3)
        .map(
          (item) =>
            `${items.find((task) => task.taskId === item.taskId)?.revision.name || "任务"}：${item.error.message}`,
        )
        .join("；");
      setBatchMessage(
        `已完成 ${successful.length} 项${failed.length ? `，${failed.length} 项未完成并保留勾选${failureDetails ? `（${failureDetails}）` : ""}` : ""}`,
      );
    } catch (cause) {
      onError(readError(cause));
    }
  }

  async function doSingle(
    action: "pause" | "activate" | "delete" | "run",
    task: AutomationTask,
  ) {
    if (
      action === "delete" &&
      !window.confirm("删除这个任务？删除后不可恢复，历史运行记录会保留，可在筛选中勾选「显示已归档和已删除」查看。")
    )
      return;
    try {
      if (action === "run") {
        setRunningTaskIds((current) => new Set(current).add(task.taskId));
        try {
          const result = await runAutomationNow(task.taskId);
          router.push(
            `/automations/runs/${encodeURIComponent(result.run.runId)}`,
          );
        } finally {
          setRunningTaskIds((current) => {
            const next = new Set(current);
            next.delete(task.taskId);
            return next;
          });
        }
        return;
      }
      const next =
        action === "pause"
          ? await pauseAutomation(task.taskId, task.currentRevision)
          : action === "activate"
            ? await activateAutomation(task.taskId, task.currentRevision)
            : await deleteAutomation(task.taskId, task.currentRevision);
      if (action === "delete" && !includeArchived)
        setTasks((current) =>
          current.filter((item) => item.taskId !== task.taskId),
        );
      else
        setTasks((current) =>
          current.map((item) => (item.taskId === next.taskId ? next : item)),
        );
    } catch (cause) {
      onError(readError(cause));
    }
    setMenuTaskId(null);
  }

  const activeFilterCount =
    (filter !== "all" ? 1 : 0) +
    frequencies.length +
    deliveryModes.length +
    (includeArchived ? 1 : 0);
  return (
    <main
      className={`mx-auto w-full max-w-[1440px] px-4 py-5 sm:px-6 lg:py-7 ${batchMode && selected.length ? "pb-28" : ""}`}
    >
      <div className="mb-4 flex justify-end">
        <div className="relative sm:hidden">
          <button
            type="button"
            className="btn-secondary h-10 px-3"
            aria-label="更多任务操作"
            aria-expanded={mobileActionsOpen}
            onClick={() => setMobileActionsOpen((value) => !value)}
          >
            <MoreHorizontal size={16} />
            更多
          </button>
          {mobileActionsOpen ? (
            <div className="absolute right-0 top-12 z-20 w-36 rounded-xl border border-[#dfe6df] bg-white p-1.5 text-sm shadow-lg">
              <Link
                href="/automations?view=templates"
                className="block rounded-lg px-3 py-2 hover:bg-[#f1f5f1]"
                onClick={() => setMobileActionsOpen(false)}
              >
                模板示例
              </Link>
              <button
                type="button"
                className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[#f1f5f1]"
                onClick={() => {
                  onToggleBatch();
                  setMobileActionsOpen(false);
                }}
              >
                {batchMode ? "退出管理" : "批量管理"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm ${filter === "all" ? "bg-[#2e4834] text-white" : "bg-white text-[#69766e] ring-1 ring-[#e0e6e1]"}`}
          onClick={() => updateFilters({ status: null })}
        >
          全部 <span className="text-xs opacity-70">{tasks.length}</span>
        </button>
        {(
          [
            ["needs_attention", "需要处理"],
            ["active", "执行中"],
            ["paused", "已暂停"],
          ] as const
        ).map(([value, label]) => (
          <button
            type="button"
            key={value}
            className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm ${filter === value ? "bg-[#2e4834] text-white" : "bg-white text-[#69766e] ring-1 ring-[#e0e6e1]"}`}
            onClick={() => updateFilters({ status: value })}
          >
            {label}
          </button>
        ))}
        <div className="relative ml-auto">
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
            <div className="absolute right-0 top-12 z-20 w-72 rounded-xl border border-[#dfe6df] bg-white p-3 shadow-lg">
              <label className="block text-sm">
                <span className="block font-medium">执行频率</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={frequencies[0] || ""}
                  onChange={(event) =>
                    updateFilters({ frequencies: event.target.value || null })
                  }
                >
                  <option value="">全部频率</option>
                  <option value="daily">每天</option>
                  <option value="trading_days">交易日</option>
                  <option value="weekly">每周指定日期</option>
                </select>
              </label>
              <label className="mt-3 block text-sm">
                <span className="block font-medium">结果投递</span>
                <select
                  className="input-base mt-1 h-9 w-full text-sm"
                  value={deliveryModes[0] || ""}
                  onChange={(event) =>
                    updateFilters({ deliveryModes: event.target.value || null })
                  }
                >
                  <option value="">全部投递方式</option>
                  <option value="none">不推送</option>
                  <option value="wechat_summary">推送通知</option>
                  <option value="wechat_on_condition">满足条件时推送</option>
                </select>
              </label>
              <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-[#52705f]"
                  checked={includeArchived}
                  onChange={(event) =>
                    updateFilters({
                      archived: event.target.checked ? "1" : null,
                    })
                  }
                />
                <span>
                  <span className="block font-medium">显示已归档和已删除</span>
                  <span className="mt-0.5 block text-xs text-[#879188]">
                    已归档和已删除的任务默认隐藏，避免干扰日常处理。
                  </span>
                </span>
              </label>
              <button
                type="button"
                className="mt-3 w-full rounded-lg bg-[#f4f7f4] px-3 py-2 text-left text-xs text-[#5e6c62] hover:bg-[#edf3ed]"
                onClick={clearFilters}
              >
                清除筛选
              </button>
            </div>
          ) : null}
        </div>
      </div>
      {batchMessage ? (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-[#cfe1d1] bg-[#f0f7f1] px-3 py-2.5 text-sm text-[#45624b]">
          <span>{batchMessage}</span>
          <button
            type="button"
            className="rounded p-1 hover:bg-white"
            aria-label="关闭提示"
            onClick={() => setBatchMessage(null)}
          >
            <X size={15} />
          </button>
        </div>
      ) : null}
      {batchMode ? (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-[#dfe8e0] bg-[#f8fbf8] px-3 py-2.5 text-sm text-[#53645a]">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              aria-label="全选当前结果"
              className="h-4 w-4 accent-[#52705f]"
              checked={tasks.length > 0 && selected.length === tasks.length}
              onChange={selectVisible}
            />
            全选当前结果
          </label>
          <span className="text-xs text-[#829087]">
            仅选择当前已加载且符合筛选的任务
          </span>
        </div>
      ) : null}
      <div className="relative overflow-visible border-y border-[#e1e6e2] bg-white">
        <div className="hidden grid-cols-[minmax(260px,1.7fr)_minmax(140px,1fr)_minmax(150px,1fr)_minmax(130px,1fr)_150px_164px] gap-4 border-b border-[#edf0ed] bg-[#fbfcfb] px-5 py-3 text-xs font-medium text-[#879188] lg:grid">
          <div className="flex items-center gap-2">任务名称 / 说明</div>
          <div>执行规则</div>
          <div>最近一次</div>
          <div>下次执行</div>
          <div>状态</div>
          <div className="text-right">操作</div>
        </div>
        {loading && !hasLoaded ? (
          <div className="space-y-2 p-4">
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </div>
        ) : tasks.length ? (
          <div>
            {tasks.map((task) => (
              <TaskRow
                key={task.taskId}
                task={task}
                batchMode={batchMode}
                selected={selected.includes(task.taskId)}
                menuOpen={menuTaskId === task.taskId}
                isRunning={runningTaskIds.has(task.taskId)}
                onSelect={() => toggleSelected(task.taskId)}
                onMenu={() => setMenuTaskId(menuTaskId === task.taskId ? null : task.taskId)}
                onAction={(action) => void doSingle(action, task)}
              />
            ))}
          </div>
        ) : (
          <TaskEmpty
            searched={Boolean(
              search ||
              filter !== "all" ||
              frequencies.length ||
              deliveryModes.length ||
              includeArchived,
            )}
            onClear={clearFilters}
          />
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
            {loading ? <Loader2 size={15} className="animate-spin" /> : null}
            加载更多
          </button>
        </div>
      ) : null}
      {batchMode && selected.length ? (
        <BatchBar
          count={selected.length}
          onAction={(action) => void doBatch(action)}
          onExit={() => {
            onExitBatch();
            setSelected([]);
          }}
        />
      ) : null}
    </main>
  );
}

function BatchBar({
  count,
  onAction,
  onExit,
}: {
  count: number;
  onAction: (action: "pause" | "activate" | "delete") => void;
  onExit: () => void;
}) {
  return (
    <div className="fixed inset-x-3 bottom-3 z-30 flex flex-wrap items-center gap-2 rounded-xl border border-[#d5e1d6] bg-white/95 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_10px_30px_rgba(41,64,46,0.16)] backdrop-blur sm:inset-x-auto sm:left-1/2 sm:w-auto sm:-translate-x-1/2">
      <span className="mr-1 text-sm font-medium text-[#43594a]">
        已选 {count} 项
      </span>
      <button
        type="button"
        className="btn-secondary h-10 px-3"
        onClick={() => onAction("pause")}
      >
        <Pause size={14} />
        暂停
      </button>
      <button
        type="button"
        className="btn-secondary h-10 px-3"
        onClick={() => onAction("activate")}
      >
        <Play size={14} />
        启用
      </button>
      <button
        type="button"
        className="btn-secondary h-10 px-3 text-[#9a4d43]"
        onClick={() => onAction("delete")}
      >
        <Trash2 size={14} />
        删除
      </button>
      <button type="button" className="btn-ghost h-10 px-2" onClick={onExit}>
        退出
      </button>
    </div>
  );
}

function TaskEmpty({
  searched,
  onClear,
}: {
  searched: boolean;
  onClear: () => void;
}) {
  if (searched)
    return (
      <div className="px-6 py-20 text-center">
        <Search size={30} className="mx-auto text-[#a1aca3]" />
        <h3 className="mt-3 font-medium">没有找到匹配的任务</h3>
        <p className="mt-1 text-sm text-[#879188]">
          试试换个关键词，或清除筛选条件。
        </p>
        <button type="button" className="btn-secondary mt-5" onClick={onClear}>
          清除搜索和筛选
        </button>
      </div>
    );
  return (
    <div className="px-6 py-20 text-center">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eaf3eb] text-[#527a5d]">
        <Sparkles size={25} />
      </div>
      <h3 className="mt-4 text-lg font-semibold">还没有定时任务</h3>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#78857b]">
        点击右上角“添加自动化”，配置触发时间与工作内容；需要处理文件时，可在任务说明下添加附件。
      </p>
      <Link
        href="/automations?view=templates"
        className="mt-5 inline-flex text-sm text-[#6b806f] hover:text-[#365d41] hover:underline sm:hidden"
      >
        查看任务模板示例
      </Link>
    </div>
  );
}
