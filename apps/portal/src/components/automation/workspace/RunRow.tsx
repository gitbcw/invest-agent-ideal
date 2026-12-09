"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { AutomationTaskRun } from "@/lib/protocol";
import { formatTimestamp } from "@/lib/format";
import { runStatus, deliveryStatusLabel, sanitizeRunSummary } from "./format";
import { StatusRunBadge } from "./Primitives";

export function RunRow({ run }: { run: AutomationTaskRun }) {
  const meta = runStatus(run.status, run.attempt);
  return (
    <Link
      href={`/automations/runs/${encodeURIComponent(run.runId)}`}
      className="grid gap-2 border-b border-[#edf0ed] px-4 py-3.5 last:border-b-0 hover:bg-[#fbfcfb] sm:grid-cols-[minmax(220px,1.3fr)_130px_minmax(220px,2fr)_180px] sm:items-center"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
        <span className="min-w-0">
          <strong className="block truncate text-sm font-medium text-[#35443a]">
            {run.taskName || "定时任务"}
          </strong>
          <span className="mt-0.5 block text-xs text-[#8a958c]">
            第 {run.attempt ?? 1} 次尝试 ·{" "}
            {run.origin === "manual" ? "手动运行" : "计划运行"}
          </span>
        </span>
      </div>
      <StatusRunBadge status={run.status} attempt={run.attempt} />
      <div className="min-w-0">
        <p
          className={`truncate text-sm ${run.status === "failed" ? "text-[#a4544a]" : "text-[#657269]"}`}
        >
          {sanitizeRunSummary(run.errorMessage || run.resultSummary || "暂无摘要")}
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-[#829087]">
          {run.outputAssetId ? (
            <span className="rounded bg-[#f0f5f0] px-1.5 py-0.5">文件变更</span>
          ) : null}
          {run.deliveryStatus && run.deliveryStatus !== "not_requested" ? (
            <span className="rounded bg-[#f5f5f2] px-1.5 py-0.5">
              通知：{deliveryStatusLabel(run.deliveryStatus)}
            </span>
          ) : null}
        </div>
      </div>
      <span
        className="text-xs text-[#879188] sm:text-right"
        title={run.finishedAt || run.createdAt}
      >
        {formatTimestamp(run.finishedAt || run.createdAt)}
        <ChevronRight size={14} className="ml-1 inline" />
      </span>
    </Link>
  );
}
