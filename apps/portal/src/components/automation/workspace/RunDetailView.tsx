"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, FileSpreadsheet, Loader2, Paperclip, Send } from "lucide-react";
import type { AutomationTask, AutomationTaskRun } from "@/lib/protocol";
import { useFilePanel } from "@/components/file-panel/FilePanelProvider";
import { continueAutomationInChat, fetchAutomation, fetchAutomationRun } from "../api";
import { formatTimestamp } from "@/lib/format";
import { deliveryStatusLabel, sanitizeRunSummary } from "./format";
import { readError } from "./query";
import { Info, InfoBlock, NotFoundState, StatusRunBadge, Skeleton } from "./Primitives";

export function RunDetailView({
  runId,
  onError,
}: {
  runId: string;
  onError: (message: string) => void;
}) {
  const router = useRouter();
  const filePanel = useFilePanel();
  const [run, setRun] = useState<AutomationTaskRun | null>(null);
  const [task, setTask] = useState<AutomationTask | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // 记下是哪条运行记录没查到：换一条记录时不再算“找不到”
  const [missingRunId, setMissingRunId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchAutomationRun(runId)
      .then(async (next) => {
        if (cancelled) return;
        setRun(next);
        // 运行记录已经拿到：所属任务查不到（比如任务已删除）只影响“查看任务”入口，不让整页停在加载
        const taskResult = await fetchAutomation(next.taskId).catch((cause) => {
          if (!cancelled) onError(readError(cause));
          return null;
        });
        if (!cancelled && taskResult) setTask(taskResult);
      })
      .catch((cause) => {
        if (!cancelled) {
          onError(readError(cause));
          setMissingRunId(runId);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [onError, runId]);
  if (missingRunId === runId)
    return <NotFoundState onBack={() => router.push("/automations?view=runs")} />;
  if (!run)
    return (
      <main className="mx-auto max-w-3xl px-4 py-10">
        <Skeleton />
      </main>
    );
  async function continueChat() {
    const currentRun = run;
    if (!currentRun) return;
    setBusy("continue");
    try {
      const result = await continueAutomationInChat(currentRun.runId);
      router.push(
        `/chat?conversationId=${encodeURIComponent(result.conversationId)}`,
      );
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setBusy(null);
    }
  }
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 lg:py-8">
      <Link
        href="/automations/runs"
        className="inline-flex items-center gap-1 text-sm text-[#6f7d73] hover:text-[#36543d]"
      >
        <ArrowLeft size={15} />
        返回运行记录
      </Link>
      <div className="mt-5 rounded-2xl border border-[#e0e7e1] bg-white p-5 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <StatusRunBadge status={run.status} attempt={run.attempt} />
              <span className="text-xs text-[#8a958c]">
                {run.origin === "manual" ? "手动运行" : "计划运行"}
              </span>
            </div>
            <h2 className="mt-3 text-xl font-semibold">
              {run.taskName || task?.revision.name || "定时任务"}
            </h2>
            <p className="mt-1 text-xs text-[#8a958c]">运行编号 {run.runId}</p>
          </div>
          {task ? (
            <Link
              href={`/automations/${encodeURIComponent(task.taskId)}`}
              className="btn-secondary"
            >
              查看任务
            </Link>
          ) : null}
        </div>
        <div className="mt-7 grid gap-3 sm:grid-cols-2">
          <Info
            label="计划时间"
            value={run.scheduledFor ? formatTimestamp(run.scheduledFor) : "未设置"}
          />
          <Info
            label="开始时间"
            value={run.startedAt ? formatTimestamp(run.startedAt) : "尚未开始"}
          />
          <Info
            label="完成时间"
            value={run.finishedAt ? formatTimestamp(run.finishedAt) : "进行中"}
          />
          <Info
            label="任务版本"
            value={run.revision ? `版本 ${run.revision}` : run.revisionId}
          />
          <Info
            label="运行尝试"
            value={
              run.attempt && run.attempt > 1
                ? `第 ${run.attempt} 次（已恢复）`
                : "第 1 次"
            }
          />
        </div>
        <div
          className={`mt-5 rounded-xl p-4 ${run.status === "failed" ? "bg-[#fff6f4] text-[#8e4b42]" : "bg-[#f5f8f5] text-[#5c6d61]"}`}
        >
          <p className="text-sm font-medium">
            {run.status === "failed" ? "运行未完成" : "运行结果"}
          </p>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-6">
            {sanitizeRunSummary(run.errorMessage || run.resultSummary || "暂无摘要")}
          </p>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <InfoBlock
            title="输入资料"
            icon={<Paperclip size={16} />}
            text={
              run.inputVersions?.length
                ? `${run.inputVersions.length} 个输入版本已固定`
                : run.inputAssetId
                  ? "已读取任务输入资料"
                  : "本次没有输入资料"
            }
          />
          <InfoBlock
            title="通知投递"
            icon={<Send size={16} />}
            text={deliveryStatusLabel(run.deliveryStatus)}
          />
        </div>
        <div className="mt-5 border-t border-[#edf1ed] pt-4">
          <p className="text-sm font-medium">本次任务相关文件</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {run.inputVersions?.map((input, index) => (
              <button
                key={`${input.assetId}:${input.versionId}`}
                type="button"
                className="btn-secondary max-w-full"
                onClick={() => filePanel.openAssetPreview({ kind: "asset", assetId: input.assetId, versionId: input.versionId, title: input.fileName || `输入文件 ${index + 1}` })}
              >
                <Paperclip size={15} />
                <span className="max-w-[220px] truncate">{input.fileName || `已读取文件 ${index + 1}`}</span>
              </button>
            ))}
            {run.outputAssetId ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => filePanel.openAssetPreview({ kind: "asset", assetId: run.outputAssetId!, versionId: run.outputVersionId || null, title: "本次变更文件" })}
              >
                <FileSpreadsheet size={15} />
                本次变更文件
              </button>
            ) : null}
            {!run.inputVersions?.length && !run.outputAssetId ? (
              <span className="text-sm text-[#7b887e]">本次没有关联文件</span>
            ) : null}
          </div>
        </div>
        <div className="mt-7 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void continueChat()}
            disabled={busy !== null}
          >
            {busy === "continue" ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <ChevronRight size={16} />
            )}
            在对话中继续
          </button>
        </div>
      </div>
    </main>
  );
}
