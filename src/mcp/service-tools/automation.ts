import { activateAutomationTask, createAutomationTask, deleteAutomationTask, getAutomationTask, listAutomationTasks, pauseAutomationTask, updateAutomationTask } from "../../services/automation-tasks.js";
import type { ServiceToolContext } from "./context.js";
import { automationToolScope } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, stringInput } from "./common.js";

type DirectAutomationStatus = "active" | "paused";

function requestedAutomationStatus(input: Record<string, unknown> | undefined): DirectAutomationStatus | undefined {
  const status = stringInput(input?.status);
  if (status === "active" || status === "paused") return status;
  if (typeof input?.enabled === "boolean") return input.enabled ? "active" : "paused";
  if (typeof input?.activate === "boolean") return input.activate ? "active" : "paused";
  if (typeof input?.active === "boolean") return input.active ? "active" : "paused";
  return undefined;
}

function automationDefinitionInput(input: Record<string, unknown> | undefined) {
  const value = input ?? {};
  return {
    ...(stringInput(value.taskId) ? { taskId: stringInput(value.taskId) } : {}),
    name: value.name,
    ...(value.description !== undefined ? { description: value.description } : {}),
    schedule: value.schedule,
    ...(value.instruction !== undefined ? { instruction: value.instruction } : {}),
    ...(value.inputs !== undefined ? { inputs: value.inputs } : {}),
    ...(value.output !== undefined ? { output: value.output } : {}),
    ...(value.delivery !== undefined ? { delivery: value.delivery } : {}),
  };
}

function automationUpdateDefinitionInput(input: Record<string, unknown> | undefined) {
  const value = input ?? {};
  return {
    taskId: value.taskId,
    ...(value.expectedRevision !== undefined ? { expectedRevision: value.expectedRevision } : {}),
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.schedule !== undefined ? { schedule: value.schedule } : {}),
    ...(value.instruction !== undefined ? { instruction: value.instruction } : {}),
    ...(value.inputs !== undefined ? { inputs: value.inputs } : {}),
    ...(value.output !== undefined ? { output: value.output } : {}),
    ...(value.delivery !== undefined ? { delivery: value.delivery } : {}),
  };
}

function hasAutomationDefinitionUpdate(input: Record<string, unknown> | undefined): boolean {
  const value = input ?? {};
  return ["name", "description", "schedule", "instruction", "inputs", "output", "delivery"]
    .some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

async function listAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const statuses = Array.isArray(value.statuses)
    ? value.statuses.filter((status): status is "paused" | "active" | "needs_attention" | "archived" | "deleted" =>
      status === "paused" || status === "active" || status === "needs_attention" || status === "archived" || status === "deleted")
    : undefined;
  const frequencies = Array.isArray(value.frequencies)
    ? value.frequencies.filter((frequency): frequency is "daily" | "trading_days" | "weekdays" | "weekly" | "monthly" =>
      frequency === "daily" || frequency === "trading_days" || frequency === "weekdays" || frequency === "weekly" || frequency === "monthly")
    : undefined;
  const deliveryModes = Array.isArray(value.deliveryModes)
    ? value.deliveryModes.filter((mode): mode is "none" | "wechat_summary" | "wechat_on_condition" =>
      mode === "none" || mode === "wechat_summary" || mode === "wechat_on_condition")
    : undefined;
  const outputModes = Array.isArray(value.outputModes)
    ? value.outputModes.filter((mode): mode is "none" | "agent" | "create" | "update" =>
      mode === "none" || mode === "agent" || mode === "create" || mode === "update")
    : undefined;
  const items = await listAutomationTasks(automationToolScope(context), {
    ...(typeof value.query === "string" ? { query: value.query } : {}),
    ...(statuses?.length ? { statuses } : {}),
    ...(frequencies?.length ? { frequencies } : {}),
    ...(deliveryModes?.length ? { deliveryModes } : {}),
    ...(outputModes?.length ? { outputModes } : {}),
    ...(typeof value.cursor === "string" ? { cursor: value.cursor } : {}),
    ...(typeof value.limit === "number" ? { limit: value.limit } : {}),
  });
  await audit(context, {
    operation: "automation.list",
    resourceType: "automation_task",
    resourceId: context.instanceId,
    requestBody: {
      query: value.query ?? null,
      statuses: statuses ?? null,
      frequencies: frequencies ?? null,
      deliveryModes: deliveryModes ?? null,
      outputModes: outputModes ?? null,
      cursor: value.cursor ?? null,
      limit: value.limit ?? null,
    },
    resultSummary: `tasks=${items.length}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, count: items.length, items };
}

async function getAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await getAutomationTask({ ...automationToolScope(context), taskId });
  await audit(context, {
    operation: "automation.get",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId },
    resultSummary: task ? `status=${task.status}; revision=${task.currentRevision}` : "not_found",
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function createAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const scope = automationToolScope(context);
  const created = await createAutomationTask({ ...scope, ...automationDefinitionInput(value), editSource: "agent", editSourceRef: context.runId ?? context.conversationId ?? context.traceId } as never);
  const requestedStatus = requestedAutomationStatus(value);
  // Direct assistant creation is an enable-on-create flow by default. A
  // caller can explicitly request paused when preparing a task for later.
  const task = requestedStatus === "paused"
    ? created
    : await activateAutomationTask({ ...scope, taskId: created.taskId, expectedRevision: created.currentRevision });
  await audit(context, {
    operation: "automation.create",
    resourceType: "automation_task",
    resourceId: task.taskId,
    requestBody: { ...automationDefinitionInput(value), status: requestedStatus ?? "active" },
    resultSummary: `created; status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function updateAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const taskId = stringInput(value.taskId);
  if (!taskId) throw new Error("taskId is required");
  const scope = automationToolScope(context);
  const current = await getAutomationTask({ ...scope, taskId });
  if (!current) throw new Error(`automation task not found: ${taskId}`);
  const requestedStatus = requestedAutomationStatus(value);

  if (!hasAutomationDefinitionUpdate(value) && requestedStatus) {
    const task = requestedStatus === "active"
      ? await activateAutomationTask({ ...scope, taskId, expectedRevision: typeof value.expectedRevision === "number" ? value.expectedRevision : undefined })
      : await pauseAutomationTask({ ...scope, taskId, expectedRevision: typeof value.expectedRevision === "number" ? value.expectedRevision : undefined });
    await audit(context, {
      operation: "automation.update",
      resourceType: "automation_task",
      resourceId: taskId,
      requestBody: { taskId, status: requestedStatus, expectedRevision: value.expectedRevision ?? null },
      resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
    });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
  }

  const revised = await updateAutomationTask({ ...scope, ...automationUpdateDefinitionInput(value), editSource: "agent", editSourceRef: context.runId ?? context.conversationId ?? context.traceId } as never);
  const shouldRemainActive = requestedStatus === "active" || (requestedStatus !== "paused" && current.status === "active");
  const task = shouldRemainActive
    ? await activateAutomationTask({ ...scope, taskId, expectedRevision: revised.currentRevision })
    : revised;
  await audit(context, {
    operation: "automation.update",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { ...automationUpdateDefinitionInput(value), status: requestedStatus ?? (current.status === "active" ? "active" : "paused") },
    resultSummary: `updated; status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function setAutomationActiveTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await activateAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision: typeof input?.expectedRevision === "number" ? input.expectedRevision : undefined,
  });
  await audit(context, {
    operation: "automation.activate",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: input?.expectedRevision ?? null },
    resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function setAutomationPausedTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await pauseAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision: typeof input?.expectedRevision === "number" ? input.expectedRevision : undefined,
  });
  await audit(context, {
    operation: "automation.pause",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: input?.expectedRevision ?? null },
    resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function deleteAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "automation.delete");
  const taskId = stringInput(confirmation.payload.taskId) || stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const expectedRevision = typeof confirmation.payload.expectedRevision === "number"
    ? confirmation.payload.expectedRevision
    : typeof input?.expectedRevision === "number"
      ? input.expectedRevision
      : undefined;
  const task = await deleteAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision,
    editSource: "agent",
    editSourceRef: context.runId ?? context.conversationId ?? context.traceId,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "automation.delete",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: expectedRevision ?? null },
    resultSummary: `deleted; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

export async function dispatchAutomation(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "automation.list":
      return listAutomationTool(input, context);
    case "automation.get":
      return getAutomationTool(input, context);
    case "automation.create":
      return createAutomationTool(input, context);
    case "automation.update":
      return updateAutomationTool(input, context);
    case "automation.activate":
      return setAutomationActiveTool(input, context);
    case "automation.pause":
      return setAutomationPausedTool(input, context);
    case "automation.delete":
      return deleteAutomationTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
