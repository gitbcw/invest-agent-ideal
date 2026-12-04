/**
 * 选股方案（2026-12-04 用户裁决）：选股页只负责配置上下文，执行交给 Agent。
 * 方案是一个任务名以「选股」开头的自动化任务；Portal 侧的同一约定见
 * apps/portal/src/lib/automation-templates.ts 的 SCREEN_TASK_NAME_PREFIX。
 *
 * 运行时只做一件事：选股任务的定时运行使用独立的 MCP 会话种类 `scheduled-screen`，
 * 在行情工具之外带上 qsse-qlib 的量化筛选工具（quant_screen_stocks 等）。
 * 其他定时任务仍是 `scheduled-read`，不占用回测并发，也不改变它们的工具集。
 */
import { sqlite } from "../db/index.js";

export const SCREEN_TASK_NAME_PREFIX = "选股";

export type ScheduledExternalSessionKind = "scheduled-read" | "scheduled-screen";

export function isScreenTaskName(name: string | null | undefined): boolean {
  return typeof name === "string" && name.trim().startsWith(SCREEN_TASK_NAME_PREFIX);
}

/** 按任务的当前版本名判断会话种类；查不到任务或名称不符时一律回落 `scheduled-read`。 */
export function scheduledExternalSessionKindForTask(input: { taskId?: string | null; userId?: string | null; instanceId?: string | null }): ScheduledExternalSessionKind {
  if (!input.taskId || !input.userId || !input.instanceId) return "scheduled-read";
  try {
    const row = sqlite.prepare(`
      SELECT r.name AS name FROM automation_tasks t
      JOIN automation_task_revisions r ON r.revision_id = t.current_revision_id
      WHERE t.task_id = ? AND t.user_id = ? AND t.instance_id = ?
    `).get(input.taskId, input.userId, input.instanceId) as { name?: string } | undefined;
    return isScreenTaskName(row?.name) ? "scheduled-screen" : "scheduled-read";
  } catch {
    return "scheduled-read";
  }
}
