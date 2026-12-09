import { activateAutomationTask, batchAutomationTaskAction, createAutomationTask, updateAutomationTask, pauseAutomationTask, getAutomationTask, listAutomationTaskRunsPage, listAutomationTaskPage, getAutomationTaskRun } from "../../services/automation-tasks.js";
import { continueAutomationRunInChat, runAutomationTaskNow } from "../../services/automation-runner.js";
import { getAutomationTaskDetail } from "../../services/automation-detail.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { normalizeAutomationListQuery, normalizeAutomationRunListQuery, normalizeAutomationBatchActionPayload, workspaceString } from "./payload.js";

// 未校验字段原样透传给服务层（由服务层归一或校验），类型按服务层入参声明。
type CreateAutomationInput = Parameters<typeof createAutomationTask>[0];
type UpdateAutomationInput = Parameters<typeof updateAutomationTask>[0];

export async function handleAutomationCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.AUTOMATION_LIST:
      return finish(ok(message.type, message.requestId, await listAutomationTaskPage(automationScope(scope), normalizeAutomationListQuery(message.payload))));
    case TYPES.AUTOMATION_GET: {
      const taskId = String(message.payload?.taskId || "");
      if (!taskId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "taskId is required"));
      const task = await getAutomationTask({ ...automationScope(scope), taskId });
      if (!task) return finish(fail(message.type, message.requestId, "AUTOMATION_TASK_NOT_FOUND", taskId));
      return finish(ok(message.type, message.requestId, task));
    }
    case TYPES.AUTOMATION_CREATE: {
      const task = await createAutomationTask({
        ...automationScope(scope),
        name: String(message.payload?.name || ""),
        description: typeof message.payload?.description === "string" ? message.payload.description : undefined,
        schedule: message.payload?.schedule as CreateAutomationInput["schedule"],
        instruction: typeof message.payload?.instruction === "string" ? message.payload.instruction : undefined,
        inputs: Array.isArray(message.payload?.inputs) ? message.payload.inputs : undefined,
        output: message.payload?.output as CreateAutomationInput["output"],
        delivery: message.payload?.delivery as CreateAutomationInput["delivery"],
        editSource: "portal",
        editSourceRef: typeof message.requestId === "string" ? message.requestId : undefined,
      });
      return finish(ok(message.type, message.requestId, task));
    }
    case TYPES.AUTOMATION_UPDATE: {
      const taskId = String(message.payload?.taskId || "");
      if (!taskId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "taskId is required"));
      const task = await updateAutomationTask({
        ...automationScope(scope),
        taskId,
        expectedRevision: typeof message.payload?.expectedRevision === "number" ? message.payload.expectedRevision : undefined,
        name: typeof message.payload?.name === "string" ? message.payload.name : undefined,
        description: typeof message.payload?.description === "string" || message.payload?.description === null ? message.payload.description : undefined,
        schedule: message.payload?.schedule as UpdateAutomationInput["schedule"],
        instruction: typeof message.payload?.instruction === "string" ? message.payload.instruction : undefined,
        inputs: Array.isArray(message.payload?.inputs) ? message.payload.inputs : undefined,
        output: message.payload?.output as UpdateAutomationInput["output"],
        delivery: message.payload?.delivery as UpdateAutomationInput["delivery"],
        editSource: "portal",
        editSourceRef: typeof message.requestId === "string" ? message.requestId : undefined,
      });
      return finish(ok(message.type, message.requestId, task));
    }
    case TYPES.AUTOMATION_ACTIVATE: {
      const taskId = String(message.payload?.taskId || "");
      if (!taskId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "taskId is required"));
      return finish(ok(message.type, message.requestId, await activateAutomationTask({ ...automationScope(scope), taskId, expectedRevision: message.payload?.expectedRevision as number | undefined })));
    }
    case TYPES.AUTOMATION_PAUSE: {
      const taskId = String(message.payload?.taskId || "");
      if (!taskId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "taskId is required"));
      return finish(ok(message.type, message.requestId, await pauseAutomationTask({ ...automationScope(scope), taskId, expectedRevision: message.payload?.expectedRevision as number | undefined })));
    }
    case TYPES.AUTOMATION_BATCH_ACTION: {
      const payload = normalizeAutomationBatchActionPayload(message.payload);
      return finish(ok(message.type, message.requestId, await batchAutomationTaskAction({ ...automationScope(scope), ...payload })));
    }
    case TYPES.AUTOMATION_RUN_NOW: {
      const taskId = String(message.payload?.taskId || "");
      if (!taskId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "taskId is required"));
      const result = await runAutomationTaskNow({ scope: automationScope(scope), taskId, origin: "manual", idempotencyKey: String(message.payload?.idempotencyKey || `portal:${message.requestId}`) });
      return finish(ok(message.type, message.requestId, result));
    }
    case TYPES.AUTOMATION_RUNS_LIST: {
      return finish(ok(message.type, message.requestId, await listAutomationTaskRunsPage({ ...automationScope(scope), ...normalizeAutomationRunListQuery(message.payload) })));
    }
    case TYPES.AUTOMATION_RUN_GET: {
      const runId = String(message.payload?.runId || "");
      if (!runId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "runId is required"));
      const run = await getAutomationTaskRun({ ...automationScope(scope), runId });
      if (!run) return finish(fail(message.type, message.requestId, "AUTOMATION_RUN_NOT_FOUND", runId));
      return finish(ok(message.type, message.requestId, run));
    }
    case TYPES.AUTOMATION_CONTINUE_IN_CHAT: {
      const runId = String(message.payload?.runId || "");
      if (!runId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "runId is required"));
      return finish(ok(message.type, message.requestId, await continueAutomationRunInChat({ scope: automationScope(scope), runId })));
    }
    case TYPES.AUTOMATION_DETAIL: {
      const s = automationScope(scope);
      const taskId = workspaceString(message.payload, "taskId", { required: true, max: 200 })!;
      const detail = getAutomationTaskDetail(s, taskId);
      if (!detail) return finish(fail(message.type, message.requestId, "AUTOMATION_TASK_NOT_FOUND", taskId));
      return finish(ok(message.type, message.requestId, detail));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
