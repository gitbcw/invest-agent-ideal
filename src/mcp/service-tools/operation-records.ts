import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { listOperations, normalizeOperationRecord, operationNotice, recordOperation } from "../../services/operation-records.js";
import type { ServiceToolContext } from "./context.js";
import { requestConfirmation, findExecutablePendingConfirmation, prepareBoundConfirmation, stripConfirmationFields, latestUserMessage, isExplicitConfirmationText } from "./confirmation.js";
import { audit, stringInput, clampInteger } from "./common.js";

async function recordOperationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  // 带确认：按已确认的草案执行
  if (input?.confirmedByUser === true) {
    return saveConfirmedOperation(await prepareBoundConfirmation(input, context, "operation.record"), context);
  }
  // 未带确认，但用户已明确确认过登记在前的操盘草案：按用户确认过的草案直接保存。
  const latest = await latestUserMessage(context);
  if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
    const agreed = await findExecutablePendingConfirmation(context, "operation.record", latest.createdAt);
    if (agreed) {
      const confirmation = await prepareBoundConfirmation({ confirmationId: agreed.record.id, confirmedByUser: true }, context, "operation.record");
      return saveConfirmedOperation(confirmation, context);
    }
  }
  // 其余未带确认的调用就是“登记草案”：草案由服务端登记并返回 confirmationId。
  const { summary: _summary, ...payload } = stripConfirmationFields(input);
  const registered = await requestConfirmation({ operation: "operation.record", payload, summary: "操盘记录草案" }, context);
  const warning = stringInput((registered as Record<string, unknown>).warning);
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId,
    status: "confirmation_required", confirmationRequired: true, userConfirmed: false,
    record: normalizeOperationRecord(payload), confirmationId: registered.confirmationId, expiresAt: registered.expiresAt,
    ...(warning ? { warning } : {}),
    message: "确认草案已登记（confirmationId）。把这份记录原样展示给用户，等用户明确确认后调用 operation.record（只传 confirmationId 与 confirmedByUser:true）；不要用 confirmations.request 另行登记，也不要在用户确认后重新提交记录。",
  };
}

/** 按已确认的草案落库；幂等键绑定确认单，同一确认重复执行不会写出第二条。 */
async function saveConfirmedOperation(
  confirmation: Awaited<ReturnType<typeof prepareBoundConfirmation>>,
  context: ServiceToolContext,
) {
  const saved = recordOperation(
    { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId },
    confirmation.payload,
    `confirmation:${confirmation.confirmationId}`,
  );
  await confirmation.consume();
  await audit(context, {
    operation: "operation.record", resourceType: "operation_record", resourceId: saved.record.factId,
    requestBody: {
      environment: saved.record.environment, symbol: saved.record.symbol, action: saved.record.action, quantity: saved.record.quantity,
    },
    resultSummary: saved.duplicated ? "duplicate (same idempotency key and content)" : `recorded ${saved.record.environment} ${saved.record.action}`,
  });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, record: saved.record, duplicated: saved.duplicated,
    environmentNotice: operationNotice(saved.record.environment),
    note: "记录已保存。它只是一条操盘记录：不改变持仓、不触发任何交易；需要改持仓请走持仓变更流程。",
  };
}

async function listOperationsTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const environment = input?.environment === "live" || input?.environment === "paper" || input?.environment === "backtest"
    ? input.environment : undefined;
  const symbol = stringInput(input?.symbol);
  const result = listOperations(
    { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId },
    { environment, symbol, fromDate: stringInput(input?.fromDate), toDate: stringInput(input?.toDate), limit: clampInteger(input?.limit, 1, 500, 50) },
  );
  await audit(context, {
    operation: "operation.list", resourceType: "operation_record", requestBody: { environment, symbol },
    resultSummary: `listed ${result.items.length} operation records`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...result };
}

export async function dispatchOperationRecords(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "operation.record":
      return recordOperationTool(input, context);
    case "operation.list":
      return listOperationsTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
