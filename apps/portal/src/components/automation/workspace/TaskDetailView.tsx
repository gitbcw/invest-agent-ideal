"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, Copy, Loader2, Paperclip, Pause, Play, Send, Trash2 } from "lucide-react";
import type { AutomationTask, AutomationTaskRun } from "@/lib/protocol";
import { TaskDetailPanel } from "../TaskDetailPanel";
import { activateAutomation, deleteAutomation, fetchAutomation, fetchAutomationRuns, pauseAutomation, runAutomationNow } from "../api";
import { formatTimestamp } from "@/lib/format";
import { formatSchedule, deliveryLabel } from "./format";
import { readError } from "./query";
import { Info, InfoBlock, StatusBadge, NotFoundState, Skeleton } from "./Primitives";
import { RunRow } from "./RunRow";

export function TaskDetailView({
  taskId,
  onError,
}: {
  taskId: string;
  onError: (message: string) => void;
}) {
  const router = useRouter();
  const [task, setTask] = useState<AutomationTask | null>(null);
  const [runs, setRuns] = useState<AutomationTaskRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      fetchAutomation(taskId),
      fetchAutomationRuns({ taskId, limit: 20 }),
    ])
      .then(([next, history]) => {
        if (!cancelled) {
          setTask(next);
          setRuns(history.items);
        }
      })
      .catch((cause) => {
        if (!cancelled) onError(readError(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onError, taskId]);
  if (loading)
    return (
      <main className="mx-auto max-w-4xl px-4 py-10">
        <Skeleton />
        <div className="mt-3">
          <Skeleton />
        </div>
      </main>
    );
  if (!task)
    return <NotFoundState onBack={() => router.push("/automations")} />;
  const hasRunningRun = runs.some((run) => run.status === "running");
  const runDisabled = busy !== null || hasRunningRun;
  const isTerminal = task.status === "archived" || task.status === "deleted";
  async function toggle() {
    setBusy("status");
    try {
      const next =
        task!.status === "active"
          ? await pauseAutomation(task!.taskId, task!.currentRevision)
          : await activateAutomation(task!.taskId, task!.currentRevision);
      setTask(next);
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setBusy(null);
    }
  }
  async function runNow() {
    setBusy("run");
    try {
      const result = await runAutomationNow(task!.taskId);
      setTask(result.task);
      router.push(`/automations/runs/${encodeURIComponent(result.run.runId)}`);
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    if (!window.confirm("删除这个任务？删除后不可恢复，历史运行记录会保留，可在任务列表筛选中勾选「显示已归档和已删除」查看。")) return;
    setBusy("delete");
    try {
      const next = await deleteAutomation(task!.taskId, task!.currentRevision);
      setTask(next);
    } catch (cause) {
      onError(readError(cause));
    } finally {
      setBusy(null);
    }
  }
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-5 sm:px-6 lg:py-8">
      <TaskDetailPanel taskId={taskId} />
      <Link
        href="/automations"
        className="inline-flex items-center gap-1 text-sm text-[#6f7d73] hover:text-[#36543d]"
      >
        <ArrowLeft size={15} />
        返回任务列表
      </Link>
      <div className="mt-5 rounded-2xl border border-[#e0e7e1] bg-white p-5 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <StatusBadge status={task.status} />
              <span className="text-xs text-[#8a958c]">
                版本 {task.currentRevision}
              </span>
            </div>
            <h2 className="mt-3 text-2xl font-semibold tracking-tight">
              {task.revision.name}
            </h2>
            <p className="mt-2 max-w-2xl whitespace-pre-wrap text-sm leading-6 text-[#708076]">
              {task.revision.description ||
                task.revision.instruction ||
                "暂无任务说明"}
            </p>
            {task.status === "archived" ? (
              <p className="mt-3 text-xs text-[#8a958c]">
                此任务已归档，仅保留历史记录和产物，不能再次执行或修改；可复制为新建任务继续使用。
              </p>
            ) : null}
            {task.status === "deleted" ? (
              <p className="mt-3 text-xs text-[#8a958c]">
                此任务已删除，仅保留历史记录和产物，不能再次执行或修改；可复制为新建任务继续使用。
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {isTerminal ? (
              <Link
                href={`/automations/new?copy=${encodeURIComponent(task.taskId)}`}
                className="btn-primary"
              >
                <Copy size={16} />
                复制为新建任务
              </Link>
            ) : null}
            {!isTerminal ? (
              <Link
                href={`/automations/new?edit=${encodeURIComponent(task.taskId)}`}
                className="btn-secondary"
              >
                编辑
              </Link>
            ) : null}
            {!isTerminal ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void remove()}
                disabled={busy !== null}
              >
                <Trash2 size={16} />
                删除
              </button>
            ) : null}
            {task.status === "active" ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => void toggle()}
                disabled={busy !== null}
              >
                {busy === "status" ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Pause size={16} />
                )}
                暂停执行
              </button>
            ) : !isTerminal ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => void runNow()}
                disabled={runDisabled}
              >
                {busy === "run" ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Play size={16} />
                )}
                {hasRunningRun ? "运行中" : "立即运行一次"}
              </button>
            ) : null}
            {task.status === "active" ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void runNow()}
                disabled={runDisabled}
              >
                {busy === "run" ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <Play size={16} />
                )}
                {hasRunningRun ? "运行中" : "立即运行一次"}
              </button>
            ) : null}
            {task.status !== "active" && !isTerminal ? (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void toggle()}
                disabled={busy !== null}
              >
                <Play size={16} />
                启用定时
              </button>
            ) : null}
          </div>
        </div>
        <div className="mt-8 grid gap-3 sm:grid-cols-3">
          <Info
            label="执行规则"
            value={formatSchedule(task.revision.schedule)}
          />
          <Info
            label="下次执行"
            value={
              task.nextRunAt
                ? formatTimestamp(task.nextRunAt)
                : task.status === "paused"
                  ? "已暂停"
                  : "暂无安排"
            }
          />
          <Info
            label="连续失败"
            value={
              task.consecutiveFailures
                ? `${task.consecutiveFailures} 次，需要处理`
                : "无"
            }
            danger={task.consecutiveFailures > 0}
          />
        </div>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <InfoBlock
            title="附件"
            icon={<Paperclip size={16} />}
            text={
              (task.revision.inputs?.length ? "已附加文件" : "未添加附件")
            }
          />
          <InfoBlock
            title="结果投递"
            icon={<Send size={16} />}
            text={deliveryLabel(task.revision.delivery)}
          />
        </div>
        <div className="mt-9">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold">最近运行</h3>
              <p className="mt-1 text-xs text-[#89948b]">
                点击一条记录查看完整结果。
              </p>
            </div>
            <Link
              href={`/automations/runs?taskId=${encodeURIComponent(task.taskId)}`}
              className="text-sm text-[#55745d] hover:underline"
            >
              查看全部
            </Link>
          </div>
          <div className="mt-3 overflow-hidden rounded-xl border border-[#edf0ed]">
            {runs.length ? (
              runs.map((run) => <RunRow key={run.runId} run={run} />)
            ) : (
              <p className="px-4 py-8 text-center text-sm text-[#8a958c]">
                还没有运行记录
              </p>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
