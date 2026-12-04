import { logger } from "../lib/logger.js";
import { sanitizeQqCustomerText } from "../lib/customer-output.js";
import { createRuntimeAgent, type RuntimeAgent } from "../runtime/agent.js";
import { getProjectRuntimeContext } from "../platform/project-registry.js";
import { mastraWorkspaceRegistry } from "../mastra/workspace-registry.js";
import {
  appendConversationMessage,
  attachArtifactsToAssistantMessage,
  getAssistantMessageByRequestId,
  getConversationMessageByIdempotencyKey,
  withConversationChatLock,
  type ConversationScope,
} from "../services/conversation-log.js";
import { markTurnEnd, markTurnStart } from "../services/conversation-turns.js";
import { classifyTaskError, executionResponseError, terminalTaskError } from "../services/task-execution.js";
import {
  chunkQqText,
  QQ_ERROR_CODES,
  QQ_PASSIVE_REPLY_MAX,
  qqErrorCodeFromMessage,
  sendQqTextMessage,
} from "./qq-bot.js";
import type { QqBindingRecord } from "./qq-binding-store.js";

/**
 * QQ 入站消息处理（2026-12-04）：Gateway 收到 C2C_MESSAGE_CREATE 后在这里
 * 进入与微信同一条 Agent 主链路。身份不走 channel_identities——绑定文件即
 * 身份（instanceId → project-registry 补全 scope），比微信的动态解析直接。
 * 回复优先被动（msg_id + msg_seq 1..4，60 分钟窗口），超量/超窗回落主动消息。
 */

/** 官方 C2C_MESSAGE_CREATE 事件中被消费的字段。 */
export interface QqC2cMessageEvent {
  /** 消息 ID：被动回复引用键 + 入站幂等键。 */
  id: string;
  author: { id: string };
  content: string;
  timestamp?: string;
  attachments?: unknown[];
}

let agent: RuntimeAgent = createRuntimeAgent();

/** 测试注入点：替换 Agent 主链路实现。 */
export function setQqInboundAgentForTests(next: RuntimeAgent): void {
  agent = next;
}

export function qqConversationId(instanceId: string): string {
  return `qq-${instanceId}`;
}

interface QqInboundScope {
  userId: string;
  projectId: string;
  instanceId: string;
  instanceExpansionPath?: string;
  workspacePath?: string;
  scope: ConversationScope;
  conversationId: string;
}

async function resolveInboundScope(binding: QqBindingRecord & { instanceId: string }): Promise<QqInboundScope | null> {
  let context;
  try {
    context = await getProjectRuntimeContext(binding.instanceId);
  } catch (error) {
    logger.warn(`QQ 入站消息丢弃：实例不存在 instance=${binding.instanceId}: ${(error as Error).message}`);
    return null;
  }
  if (context.ownerUserId !== binding.userId) {
    logger.warn(`QQ 入站消息丢弃：绑定用户与实例所有者不一致 instance=${binding.instanceId} binding=${binding.userId} owner=${context.ownerUserId}`);
    return null;
  }
  const workspace = await mastraWorkspaceRegistry.resolve({
    userId: context.ownerUserId,
    projectId: context.projectId,
    instanceId: context.instanceId,
  });
  const conversationId = qqConversationId(binding.instanceId);
  return {
    userId: context.ownerUserId,
    projectId: context.projectId,
    instanceId: context.instanceId,
    instanceExpansionPath: context.instanceExpansionPath,
    workspacePath: workspace?.realProjectRoot,
    conversationId,
    scope: {
      userId: context.ownerUserId,
      projectId: context.projectId,
      instanceId: context.instanceId,
      assistantId: context.instanceId,
    },
  };
}

/** 分片回复：前 4 片走被动（引用 msg_id），其后与被动失败回落主动消息。 */
async function deliverQqReply(binding: QqBindingRecord & { instanceId: string }, text: string, msgId: string): Promise<void> {
  const chunks = chunkQqText(text);
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const canPassive = index < QQ_PASSIVE_REPLY_MAX;
    let result = canPassive
      ? await sendQqTextMessage({
        userId: binding.userId,
        instanceId: binding.instanceId,
        message: chunk,
        msgId,
        msgSeq: index + 1,
      })
      : await sendQqTextMessage({ userId: binding.userId, instanceId: binding.instanceId, message: chunk });
    if (!result.ok && canPassive) {
      const code = qqErrorCodeFromMessage(result.errorMessage);
      if (code === QQ_ERROR_CODES.duplicatePassiveSeq) {
        // 相同 msg_id+msg_seq 重复发送：平台已收过，视为送达。
        continue;
      }
      if (code !== null && (QQ_ERROR_CODES.passiveExhausted as readonly number[]).includes(code)) {
        result = await sendQqTextMessage({ userId: binding.userId, instanceId: binding.instanceId, message: chunk });
      }
    }
    if (!result.ok) {
      logger.warn(`QQ 回复分片发送失败 instance=${binding.instanceId} chunk=${index + 1}/${chunks.length}: ${result.errorMessage}`);
    }
  }
}

/** Gateway 回调入口；自身吞异常——单条消息处理失败不能反噬连接。 */
export async function handleQqInboundMessage(input: {
  binding: QqBindingRecord & { instanceId: string };
  event: QqC2cMessageEvent;
}): Promise<void> {
  const { binding, event } = input;
  try {
    if (event.author.id !== binding.userOpenid) {
      // 专属机器人理论上只有绑定者关注；他人消息忽略并留痕。
      logger.warn(`QQ 入站消息丢弃：发送者不是绑定者 instance=${binding.instanceId}`);
      return;
    }
    const inbound = await resolveInboundScope(binding);
    if (!inbound) return;

    const userText = event.content.trim();
    if (!userText) {
      if (event.attachments?.length) {
        await deliverQqReply(binding, "我收到了你发送的图片或文件，但 QQ 渠道目前只支持文字消息，请用文字描述你的问题。", event.id);
        return;
      }
      return;
    }
    if (event.attachments?.length) {
      logger.info(`QQ 入站消息携带附件，暂忽略 instance=${binding.instanceId}`);
    }

    // 入站幂等：平台会重推同一 msg_id；已完成轮次直接跳过。
    const existing = getConversationMessageByIdempotencyKey({
      idempotencyKey: event.id,
      scope: inbound.scope,
      conversationId: inbound.conversationId,
    });
    if (existing?.requestId && getAssistantMessageByRequestId({ conversationId: inbound.conversationId, requestId: existing.requestId })) {
      logger.info(`QQ 重复入站消息已处理 instance=${binding.instanceId} msg=${event.id.slice(-8)}`);
      return;
    }

    appendConversationMessage({
      scope: inbound.scope,
      conversationId: inbound.conversationId,
      channel: "qq",
      role: "user",
      content: userText,
      requestId: event.id,
      idempotencyKey: event.id,
    });

    const turnId = event.id;
    markTurnStart({ userId: inbound.userId, instanceId: inbound.instanceId, conversationId: inbound.conversationId, turnId });
    let response;
    try {
      response = await withConversationChatLock(
        { userId: inbound.userId, instanceId: inbound.instanceId, conversationId: inbound.conversationId },
        () => agent.handleMessage({
          id: turnId,
          from: inbound.conversationId,
          timestamp: Date.now(),
          content: { type: "text", text: userText },
          context: {
            channel: "qq",
            conversationId: inbound.conversationId,
            requestId: event.id,
            userId: inbound.userId,
            projectId: inbound.projectId,
            instanceId: inbound.instanceId,
            instanceExpansionPath: inbound.instanceExpansionPath,
            workspacePath: inbound.workspacePath,
          },
        }),
      );
      const responseError = executionResponseError(response);
      if (responseError) {
        const terminal = terminalTaskError(responseError);
        response = { content: { type: "text", text: terminal.userMessage }, finished: true };
      }
    } catch (error) {
      const classified = terminalTaskError(classifyTaskError(error));
      response = { content: { type: "text", text: classified.userMessage }, finished: true };
    } finally {
      markTurnEnd({ userId: inbound.userId, instanceId: inbound.instanceId, conversationId: inbound.conversationId, turnId });
    }

    // QQ 文本消息不渲染 Markdown：落库与发送统一用降级后的纯文本。
    const replyText = sanitizeQqCustomerText(response.content.text?.trim() || "处理完成，但没有生成文本回复。");
    const assistantMessage = appendConversationMessage({
      scope: inbound.scope,
      conversationId: inbound.conversationId,
      channel: "qq",
      role: "assistant",
      content: replyText,
      requestId: turnId,
    });
    try {
      attachArtifactsToAssistantMessage({
        conversationId: inbound.conversationId,
        assistantMessageId: assistantMessage.messageId,
        userId: inbound.userId,
        instanceId: inbound.instanceId,
        turnId,
      });
    } catch (error) {
      logger.warn(`QQ 回复附件卡片绑定失败 conversation=${inbound.conversationId}: ${(error as Error).message}`);
    }

    await deliverQqReply(binding, replyText, event.id);
  } catch (error) {
    logger.error(`QQ 入站消息处理失败 instance=${binding.instanceId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
