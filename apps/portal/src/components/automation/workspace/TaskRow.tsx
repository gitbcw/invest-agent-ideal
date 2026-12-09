"use client";

import Link from "next/link";
import { Loader2, MoreHorizontal, Play } from "lucide-react";
import type { AutomationTask } from "@/lib/protocol";
import { semanticContextChatUrl } from "@/lib/semantic-context";
import { formatTimestamp } from "@/lib/format";
import { statusMeta, runStatusLabel, formatSchedule, formatRelative } from "./format";
import { StatusBadge } from "./Primitives";

export function TaskRow({
  task,
  batchMode,
  selected,
  menuOpen,
  isRunning,
  onSelect,
  onMenu,
  onAction,
}: {
  task: AutomationTask;
  batchMode: boolean;
  selected: boolean;
  menuOpen: boolean;
  isRunning: boolean;
  onSelect: () => void;
  onMenu: () => void;
  onAction: (action: "pause" | "activate" | "delete" | "run") => void;
}) {
  const status = statusMeta(task.status);
  const latest = task.latestRun;
  const hasRunningRun = isRunning || latest?.status === "running";
  const isTerminal = task.status === "archived" || task.status === "deleted";
  const nextExecution =
    task.status === "active" && task.nextRunAt
      ? formatRelative(task.nextRunAt)
      : task.status === "paused"
        ? "已暂停"
        : task.status === "archived"
          ? "已归档"
          : task.status === "deleted"
            ? "已删除"
            : "处理后安排";
  const nextExecutionTitle =
    task.status === "active" && task.nextRunAt
      ? formatTimestamp(task.nextRunAt)
      : undefined;
  const latestClass =
    latest?.status === "failed" ? "text-[#a4544a]" : "text-[#66736a]";
  const latestSummary = latest
    ? `${latest.status === "succeeded" ? "已完成" : latest.status === "failed" ? "失败" : runStatusLabel(latest.status)} · ${formatRelative(latest.finishedAt || task.updatedAt)}`
    : "尚未运行";
  return (
    <div
      className={`relative grid gap-3 border-b border-[#edf0ed] px-4 py-4 last:border-b-0 sm:px-5 lg:grid-cols-[minmax(260px,1.7fr)_minmax(140px,1fr)_minmax(150px,1fr)_minmax(130px,1fr)_150px_164px] lg:items-center lg:gap-4 ${selected ? "bg-[#f4f8f4]" : "hover:bg-[#fcfdfc]"}`}
    >
      <div className="min-w-0 pr-32 lg:hidden">
        <div className="flex min-w-0 items-start gap-3">
          {batchMode ? (
            <label className="mt-1 shrink-0">
              <span className="sr-only">选择 {task.revision.name}</span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#52705f]"
                checked={selected}
                onChange={onSelect}
              />
            </label>
          ) : null}
          <Link
            href={`/automations/${encodeURIComponent(task.taskId)}`}
            className="min-w-0 flex-1"
          >
            <span className="flex min-w-0 items-start gap-2">
              <span
                className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: status.dot }}
              />
              <strong className="line-clamp-2 text-sm font-semibold leading-5 text-[#314038]">
                {task.revision.name}
              </strong>
            </span>
            <span className="mt-1 block line-clamp-1 text-xs leading-5 text-[#7d887f]">
              {task.revision.description ||
                task.revision.instruction ||
                "暂无说明"}
            </span>
          </Link>
          <TaskStatusControl
            task={task}
            onToggle={() => onAction(task.status === "active" ? "pause" : "activate")}
          />
        </div>
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 text-xs">
          <span
            className={`min-w-0 leading-5 ${latestClass}`}
            title={latest?.finishedAt ?? undefined}
          >
            {formatSchedule(task.revision.schedule)} · {latestSummary}
          </span>
          <span
            className="shrink-0 whitespace-nowrap leading-5 text-[#66736a]"
            title={nextExecutionTitle}
          >
            下次 {nextExecution}
          </span>
        </div>
      </div>
      <div className="hidden lg:contents">
        <div className="flex min-w-0 items-start gap-3">
          {batchMode ? (
            <label className="mt-1 shrink-0">
              <span className="sr-only">选择 {task.revision.name}</span>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#52705f]"
                checked={selected}
                onChange={onSelect}
              />
            </label>
          ) : null}
          <Link
            href={`/automations/${encodeURIComponent(task.taskId)}`}
            className="min-w-0 flex-1"
          >
            <span className="flex items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: status.dot }}
              />
              <strong className="truncate text-sm font-semibold text-[#314038]">
                {task.revision.name}
              </strong>
            </span>
            <span className="mt-1 block line-clamp-2 text-xs leading-5 text-[#7d887f]">
              {task.revision.description ||
                task.revision.instruction ||
                "暂无说明"}
            </span>
          </Link>
        </div>
        <div className="text-xs text-[#66736a]">
          {formatSchedule(task.revision.schedule)}
        </div>
        <div className={`text-xs ${latestClass}`}>
          <span title={latest?.finishedAt ?? undefined}>{latestSummary}</span>
        </div>
        <div className="text-xs text-[#66736a]" title={nextExecutionTitle}>
          {nextExecution}
        </div>
        <TaskStatusControl
          task={task}
          onToggle={() => onAction(task.status === "active" ? "pause" : "activate")}
        />
      </div>
      <div className="absolute right-3 top-3 flex items-center gap-1 lg:static lg:justify-self-end">
        {!isTerminal ? (
          <span className="group relative inline-flex">
            <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#59675e] hover:bg-[#eef3ee] disabled:cursor-not-allowed disabled:text-[#a4ada6]" aria-label={hasRunningRun ? "运行中" : "测试运行"} disabled={hasRunningRun} onClick={() => onAction("run")}>
              {hasRunningRun ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} strokeWidth={1.8} />}
            </button>
            <span role="tooltip" className="pointer-events-none absolute bottom-full right-0 z-20 mb-1 whitespace-nowrap rounded-md bg-[#202421] px-2 py-1 text-xs text-white opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100">
              {hasRunningRun ? "运行中" : "测试运行"}
            </span>
          </span>
        ) : null}
        <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#7b877e] hover:bg-[#eef3ee]" aria-label={`打开 ${task.revision.name} 的更多操作`} title="更多操作" onClick={onMenu}>
          <MoreHorizontal size={17} />
        </button>
        {menuOpen ? (
          <div className="absolute right-0 top-10 z-20 w-36 rounded-xl border border-[#dfe6df] bg-white p-1.5 text-sm shadow-lg">
            <Link href={semanticContextChatUrl({ kind: "automation_task", id: task.taskId, versionId: task.revision.revisionId, label: task.revision.name })} className="block rounded-lg px-3 py-2 hover:bg-[#f1f5f1]">在对话中继续</Link>
            {isTerminal ? <Link href={`/automations/new?copy=${encodeURIComponent(task.taskId)}`} className="block rounded-lg px-3 py-2 hover:bg-[#f1f5f1]">复制为新建任务</Link> : null}
            {!isTerminal ? <Link href={`/automations/new?edit=${encodeURIComponent(task.taskId)}`} className="block rounded-lg px-3 py-2 hover:bg-[#f1f5f1]">编辑任务</Link> : null}
            {!isTerminal ? <button type="button" className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[#f1f5f1]" onClick={() => onAction(task.status === "active" ? "pause" : "activate")}>{task.status === "active" ? "暂停执行" : "启用执行"}</button> : null}
            {!isTerminal ? <button type="button" className="block w-full rounded-lg px-3 py-2 text-left text-[#a04c42] hover:bg-[#fff5f3]" onClick={() => onAction("delete")}>删除任务</button> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TaskStatusControl({
  task,
  onToggle,
}: {
  task: AutomationTask;
  onToggle: () => void;
}) {
  if (task.status !== "active" && task.status !== "paused") {
    return <StatusBadge status={task.status} />;
  }
  const active = task.status === "active";
  const label = active ? "已启用" : "已暂停";
  const action = active ? "暂停定时执行" : "启用定时执行";
  return (
    <div className="inline-flex items-center gap-2">
      <span className="text-xs text-[#66736a]">{label}</span>
      <span className="group relative inline-flex">
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-label={action}
          className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${active ? "bg-[#52705f]" : "bg-[#cbd4cc]"}`}
          onClick={onToggle}
        >
          <span className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${active ? "translate-x-5" : "translate-x-0"}`} />
        </button>
        <span role="tooltip" className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-[#202421] px-2 py-1 text-xs text-white opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100">
          {action}
        </span>
      </span>
    </div>
  );
}
