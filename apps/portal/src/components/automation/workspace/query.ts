import { useRouter } from "next/navigation";
import type { AutomationApiError } from "../api";

export type View = "tasks" | "runs" | "templates" | "patrol" | "new" | "task" | "run";

export type WorkspaceView = Extract<View, "tasks" | "runs" | "templates" | "patrol">;

export function getView(pathname: string | null, workspaceView?: string | null): View {
  const path = pathname || "/automations";
  if (path === "/automations" && workspaceView === "runs") return "runs";
  if (path === "/automations" && workspaceView === "templates")
    return "templates";
  if (path === "/automations" && workspaceView === "patrol")
    return "patrol";
  if (path.endsWith("/templates")) return "templates";
  if (path.endsWith("/new")) return "new";
  if (path.includes("/runs/") && path !== "/automations/runs") return "run";
  if (path.endsWith("/runs")) return "runs";
  if (path !== "/automations" && path.startsWith("/automations/"))
    return "task";
  return "tasks";
}

export function isWorkspaceView(view: View): view is WorkspaceView {
  return view === "tasks" || view === "runs" || view === "templates" || view === "patrol";
}

export function getId(pathname: string | null, prefix: string) {
  if (!pathname?.startsWith(prefix)) return null;
  const value = pathname.slice(prefix.length).split("/")[0];
  return value && value !== "runs" && value !== "templates" && value !== "new"
    ? decodeURIComponent(value)
    : null;
}

export function getQuery(key: string) {
  if (typeof window === "undefined") return undefined;
  return new URLSearchParams(window.location.search).get(key) || undefined;
}

export function parseQueryList(value: string | null): string[] {
  return value
    ? value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

export function replaceAutomationQuery(
  router: ReturnType<typeof useRouter>,
  pathname: string,
  current: { toString: () => string },
  changes: Record<string, string | null>,
) {
  const params = new URLSearchParams(current.toString());
  for (const [key, value] of Object.entries(changes)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  params.delete("cursor");
  const suffix = params.toString();
  router.replace(`${pathname}${suffix ? `?${suffix}` : ""}`, { scroll: false });
}

export function readError(cause: unknown) {
  const error = cause as Partial<AutomationApiError>;
  return typeof error?.message === "string" && error.message
    ? error.message
    : "自动化请求失败，请稍后重试";
}
