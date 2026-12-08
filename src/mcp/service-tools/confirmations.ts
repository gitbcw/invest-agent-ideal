import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { pendingSandboxConfirmations } from "../../db/schema.js";
import { ConversationArtifactError, publishConversationArtifact, type ConversationArtifact } from "../../services/conversation-artifacts.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import type { ServiceToolContext } from "./context.js";
import { attachPublishedArtifactToUserFiles } from "./artifact-publication.js";
import { requestConfirmation, latestUserMessage, isExplicitConfirmationText } from "./confirmation.js";
import { audit, stringInput, clampInteger, safeJson } from "./common.js";

async function readPendingConfirmations(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const conversationId = stringInput(input?.conversationId) || context.conversationId;
  const limit = clampInteger(input?.limit, 1, 50, 20);
  const rows = await db
    .select()
    .from(pendingSandboxConfirmations)
    .where(and(
      eq(pendingSandboxConfirmations.userId, context.userId),
      eq(pendingSandboxConfirmations.instanceId, context.instanceId),
      eq(pendingSandboxConfirmations.status, "pending")
    ))
    .orderBy(desc(pendingSandboxConfirmations.createdAt))
    .limit(limit);
  const now = Date.now();
  const confirmations = rows
    .filter((row) => new Date(row.expiresAt).getTime() > now)
    .filter((row) => !conversationId || (row.conversationId ?? "") === conversationId)
    .map((row) => ({
      confirmationId: row.id,
      operation: row.operation,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      requestBody: safeJson(row.requestBody),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }));
  // 摩擦修复（2026-09-03）：用户消息已是显式确认时，pending 里 createdAt 早于
  // 该消息的草案可直接执行——把路径显式告诉模型，避免弱模型每轮重复注册新
  // 草案导致时序校验永远不满足（确认死循环）。
  let actionHint: string | undefined;
  if (confirmations.length > 0) {
    const latest = await latestUserMessage(context);
    if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
      const ready = confirmations.find((row) => new Date(row.createdAt).getTime() < new Date(latest.createdAt).getTime());
      if (ready) {
        actionHint = `用户当前消息已确认草案 ${ready.confirmationId}（注册早于该确认）：立即调用 ${ready.operation}，传入 {confirmedByUser:true, confirmationId:"${ready.confirmationId}"}；服务端按已确认草案执行，不要注册新草案，也不要再次要求用户确认。`;
      }
    }
  }
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    conversationId: conversationId || null,
    count: confirmations.length,
    confirmations,
    ...(actionHint ? { actionHint } : {}),
  };
}

async function publishArtifact(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const relativePath = stringInput(input?.relativePath);
  if (!relativePath) throw new Error("relativePath is required");
  const title = stringInput(input?.title) || undefined;
  const kindRaw = stringInput(input?.kind);
  const kind = isArtifactKind(kindRaw) ? kindRaw : undefined;
  const saveToMyFiles = input?.saveToMyFiles === true;
  const existingFileRequest = input?.existingFileRequest === true;
  try {
    const published = await publishConversationArtifact({
      userId: context.userId,
      instanceId: context.instanceId,
      relativePath,
      kind,
      title,
      saveToMyFiles,
      existingFileRequest,
      scope: {
        projectId: context.projectId || DEFAULT_PROJECT_ID,
        assistantId: context.instanceId,
        conversationId: context.conversationId ?? null,
        source: "artifacts.publish",
      },
    });
    const available = await attachPublishedArtifactToUserFiles(published, context);
    await audit(context, {
      operation: "artifacts.publish",
      resourceType: "conversation_artifact",
      resourceId: available.artifactId,
      requestBody: { relativePath, kind, title, saveToMyFiles, existingFileRequest },
      resultSummary: `published ${available.kind}/${available.previewMode} ${available.fileName}; assetId=${available.assetId ?? "none"}`,
    });
    return {
      ok: true,
      userId: context.userId,
      instanceId: context.instanceId,
      artifact: available,
    };
  } catch (error) {
    // 结构化拒绝（而非抛出）：执行代理依赖错误文本自纠——参照 spreadsheet.transform
    // 的 catch 范式，裸异常会让它误判工具不可用并放弃本轮交付。
    if (error instanceof ConversationArtifactError
      && (error.code === "ARTIFACT_NOT_FROM_CURRENT_TURN" || error.code === "ARTIFACT_NOT_FOUND")) {
      await audit(context, {
        operation: "artifacts.publish",
        resourceType: "conversation_artifact",
        resultSummary: error.code,
        status: "error",
      }).catch(() => undefined);
    }
    if (error instanceof ConversationArtifactError && error.code === "ARTIFACT_NOT_FROM_CURRENT_TURN") {
      return {
        ok: false,
        error: "artifact_not_from_current_turn",
        userId: context.userId,
        instanceId: context.instanceId,
        relativePath,
        message: `${relativePath} 的最后写入时间早于本轮开始：它不是本轮产物（可能是上一轮失败前留下的文件），已拒绝作为本轮成果发布。`,
        hint: "若这是用户明确要求交付的已有文件，带 existingFileRequest:true 重试；否则先用工具在本轮真实生成或更新该文件，再发布。",
      };
    }
    if (error instanceof ConversationArtifactError && error.code === "ARTIFACT_NOT_FOUND") {
      return {
        ok: false,
        error: "artifact_not_found",
        userId: context.userId,
        instanceId: context.instanceId,
        relativePath,
        message: `${relativePath} 不存在：artifacts.publish 只登记已存在的文件，本身不创建文件，因此无法发布。`,
        hint: "先用 workspace 写工具在本轮把完整内容写入该路径（交付用 HTML/报告放 reports/ 下），确认写入成功后再重新调用 artifacts.publish；不要在不存在的路径上重试发布，也不要因此判定交付能力不可用。",
      };
    }
    throw error;
  }
}

function isArtifactKind(value: string | undefined): value is ConversationArtifact["kind"] {
  return value === "report" || value === "chart" || value === "data" || value === "document";
}

export async function dispatchConfirmations(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "confirmations.pending":
      return readPendingConfirmations(input, context);
    case "confirmations.request":
      return requestConfirmation(input, context);
    case "artifacts.publish":
      return publishArtifact(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
