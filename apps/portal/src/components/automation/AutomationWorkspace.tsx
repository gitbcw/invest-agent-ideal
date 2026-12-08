"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PortalSidebar } from "@/components/navigation/PortalSidebar";
import { PatrolShell } from "@/components/patrol/PatrolShell";
import { type WorkspaceView, getView, isWorkspaceView, getId } from "./workspace/query";
import { ErrorBanner, NotFoundState } from "./workspace/Primitives";
import { TaskListView } from "./workspace/TaskListView";
import { RunListView } from "./workspace/RunListView";
import { TemplatesView } from "./workspace/TemplatesView";
import { EditorView } from "./workspace/EditorView";
import { TaskDetailView } from "./workspace/TaskDetailView";
import { RunDetailView } from "./workspace/RunDetailView";
import { AutomationHeader } from "./workspace/AutomationHeader";

export function AutomationWorkspace() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const view = getView(pathname, searchParams.get("view"));
  const taskId = getId(pathname, "/automations/");
  const runId = getId(pathname, "/automations/runs/");
  const [error, setError] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [visitedWorkspaceViews, setVisitedWorkspaceViews] = useState<
    Set<WorkspaceView>
  >(() => new Set([isWorkspaceView(view) ? view : "tasks"]));

  useEffect(() => {
    if (!isWorkspaceView(view)) return;
    setVisitedWorkspaceViews((current) =>
      current.has(view) ? current : new Set([...current, view]),
    );
  }, [view]);

  return (
    <div className="flex min-h-screen bg-[#f7f8f7] text-[#263129]">
      <PortalSidebar active="automations" />
      <div className="min-w-0 flex-1">
        <AutomationHeader
          view={view}
          batchMode={batchMode}
          onToggleBatch={() => setBatchMode((value) => !value)}
        />
        {error ? (
          <div className="mx-auto w-full max-w-[1440px] px-4 pt-4 sm:px-6">
            <ErrorBanner
              message={error}
              onClose={() => setError(null)}
              onRetry={() => {
                setError(null);
                setRetryKey((value) => value + 1);
              }}
            />
          </div>
        ) : null}
        {visitedWorkspaceViews.has("tasks") ? (
          <div hidden={view !== "tasks"}>
            <TaskListView
              onError={setError}
              batchMode={batchMode}
              onToggleBatch={() => setBatchMode((value) => !value)}
              onExitBatch={() => setBatchMode(false)}
              retryKey={retryKey}
            />
          </div>
        ) : null}
        {visitedWorkspaceViews.has("runs") ? (
          <div hidden={view !== "runs"}>
            <RunListView onError={setError} retryKey={retryKey} />
          </div>
        ) : null}
        {visitedWorkspaceViews.has("templates") ? (
          <div hidden={view !== "templates"}>
            <TemplatesView />
          </div>
        ) : null}
        {visitedWorkspaceViews.has("patrol") ? (
          <div hidden={view !== "patrol"} className="bg-[#f4f7f4]">
            <PatrolShell />
          </div>
        ) : null}
        {view === "new" ? <EditorView onError={setError} /> : null}
        {view === "task" && taskId ? (
          <TaskDetailView taskId={taskId} onError={setError} />
        ) : null}
        {view === "run" && runId ? (
          <RunDetailView runId={runId} onError={setError} />
        ) : null}
        {view === "task" && !taskId ? (
          <NotFoundState onBack={() => router.push("/automations")} />
        ) : null}
        {view === "run" && !runId ? (
          <NotFoundState onBack={() => router.push("/automations?view=runs")} />
        ) : null}
      </div>
    </div>
  );
}
