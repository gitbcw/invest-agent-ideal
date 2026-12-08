import { randomUUID } from "node:crypto";

import {
  appendConversationMessage,
  createConversationSession,
  type ConversationScope,
} from "./conversation-log.js";
import {
  getAutomationTask,
  getAutomationTaskRun,
  type AutomationScope,
  type AutomationTaskRecord,
  type AutomationTaskRunRecord,
} from "./automation-tasks.js";
import { runGenericAutomationTaskNow } from "./generic-automation-runner.js";

export type AutomationRunResult = {
  run: AutomationTaskRunRecord;
  task: AutomationTaskRecord;
};

function conversationScope(scope: AutomationScope): ConversationScope {
  return { ...scope, assistantId: scope.instanceId };
}

export async function runAutomationTaskNow(input: {
  scope: AutomationScope;
  taskId: string;
  origin: "manual" | "scheduled";
  idempotencyKey: string;
  scheduledFor?: string;
}): Promise<AutomationRunResult> {
  return runGenericAutomationTaskNow(input);
}

export async function continueAutomationRunInChat(input: { scope: AutomationScope; runId: string }) {
  const run = await getAutomationTaskRun({ ...input.scope, runId: input.runId });
  if (!run) throw new Error(`AUTOMATION_RUN_NOT_FOUND:${input.runId}`);
  const task = await getAutomationTask({ ...input.scope, taskId: run.taskId });
  if (!task) throw new Error(`AUTOMATION_TASK_NOT_FOUND:${run.taskId}`);
  const conversationId = `automation-continue-${run.runId}-${randomUUID().slice(0, 8)}`;
  createConversationSession({
    scope: conversationScope(input.scope),
    conversationId,
    channel: "web",
    title: `自动化：${task.revision.name} - 运行详情`,
    metadata: { taskId: task.taskId, taskRevision: run.revisionId, runId: run.runId, origin: "automation_continue" },
  });
  appendConversationMessage({
    scope: conversationScope(input.scope),
    conversationId,
    channel: "web",
    role: "system",
    content: `这是对自动化运行 ${run.runId} 的新对话入口。运行状态：${run.status}。结果摘要：${run.resultSummary || run.errorMessage || "暂无摘要"}。本入口不会恢复后台上下文，也不会自动再次写入文件；如需继续处理，请明确提出新的互动要求。`,
    metadata: { taskId: task.taskId, taskRevision: run.revisionId, runId: run.runId, origin: "automation_continue" },
  });
  return { conversationId, run, task };
}
