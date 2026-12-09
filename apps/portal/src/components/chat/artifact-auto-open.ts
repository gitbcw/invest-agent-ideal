import { isXlsxFile } from "@/lib/xlsx";
import type { ArtifactCardView, ChatMessageView } from "./types";

/**
 * T-828：对话中新产出的文件自动在右栏打开（免点击）。
 *
 * 只跟「本页亲手发起的轮次」走：发送 / 重新生成时给会话打上标记（armed），该轮
 * 最终回复在页面上首次出现时触发一次。历史加载、上翻分页、切换会话，以及刷新或
 * 切页后靠轮询恢复的轮次都没有标记，一律不弹。
 */

/** Tailwind `lg` 断点。更窄的视口上右栏是盖住整个对话的全屏遮罩。 */
export const AUTO_OPEN_MIN_VIEWPORT_WIDTH = 1024;

/**
 * 自动打开沿用 `open` 遥测事件，reason 带此标记：审计里能与用户主动打开区分，
 * 又不必改动 `artifact.event` 已钉死的事件枚举。
 */
export const AUTO_OPEN_EVENT_REASON = "source=auto";

export type ArtifactOpenSource = "user" | "auto";

/** 一帧渲染后的消息快照，用来识别相对上一帧「新落定」的助手消息。 */
export interface MessageSnapshot {
  conversationId: string | null;
  messageIds: Set<string>;
  /** 上一帧已经是终态（sent / failed）的助手消息。 */
  terminalAssistantIds: Set<string>;
}

export interface AutoOpenState {
  /** 本页亲手发起、尚未落定的轮次所在的会话。 */
  armed: Set<string>;
  snapshot: MessageSnapshot | null;
}

export function createAutoOpenState(): AutoOpenState {
  return { armed: new Set(), snapshot: null };
}

export type AutoOpenDecision =
  | { action: "open"; artifact: ArtifactCardView }
  | { action: "disarm" }
  | { action: "wait" };

/**
 * 每帧渲染后调用一次：更新快照，并给出这一帧要不要自动打开。
 *
 * - wait：这轮还没落定（或进入会话的那一帧），标记保留。
 * - disarm：这轮已结束但没有可自动打开的产物（失败、无文件、只有图片或右栏渲染不了
 *   的文件、手机端），标记作废，本轮不再弹。
 * - open：打开产物；标记同样作废，一轮只触发一次。
 */
export function observeAutoOpenFrame(
  state: AutoOpenState,
  activeId: string | null,
  messages: ChatMessageView[],
  viewportWidth: number
): AutoOpenDecision {
  const previous = state.snapshot;
  state.snapshot = snapshotMessages(activeId, messages);
  if (!activeId || !state.armed.has(activeId)) return { action: "wait" };
  const decision = resolveAutoOpen({
    // 进入会话的那一帧一律按历史处理，哪怕这个会话里还有在途的亲手发起轮次。
    sameConversation: previous?.conversationId === activeId,
    newlySettled: previous ? newlySettledAssistants(messages, previous) : [],
    viewportWidth
  });
  if (decision.action !== "wait") state.armed.delete(activeId);
  return decision;
}

/**
 * 自消息列表末尾向前，取相对上一帧新落定的助手消息；遇到第一条「上一帧见过且
 * 当时已是终态」的消息为止。上翻加载的更早消息只会在头部，落不进这一段。
 */
export function newlySettledAssistants(
  messages: ChatMessageView[],
  previous: MessageSnapshot
): ChatMessageView[] {
  const settled: ChatMessageView[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) break;
    if (message.role === "assistant" && isSettled(message) && !previous.terminalAssistantIds.has(message.messageId)) {
      settled.unshift(message);
    } else if (previous.messageIds.has(message.messageId)) {
      break;
    }
  }
  return settled;
}

/**
 * 右栏打开后能看到内容，才值得自动打开：图片走全屏灯箱，右栏渲染不了的文件打开也
 * 只是一个下载卡片，都保持点击。
 *
 * xlsx 是例外：运行时给它的持久化 previewMode 是 unsupported，但右栏会把工作簿渲染成
 * 表格（artifact 接口按同一判定解析工作簿），所以按可打开处理。
 */
export function canAutoOpen(
  artifact: Pick<ArtifactCardView, "previewMode" | "mimeType" | "fileName">
): boolean {
  if (artifact.previewMode === "image" || artifact.mimeType.startsWith("image/")) return false;
  return artifact.previewMode !== "unsupported" || isXlsxFile(artifact.fileName, artifact.mimeType);
}

/** 多个产物只自动打开最后一个可打开的（通常是最终交付物），其余留给卡片。 */
export function lastAutoOpenable(messages: ChatMessageView[]): ArtifactCardView | null {
  let found: ArtifactCardView | null = null;
  for (const message of messages) {
    for (const artifact of message.artifacts ?? []) {
      if (canAutoOpen(artifact)) found = artifact;
    }
  }
  return found;
}

export function resolveAutoOpen(input: {
  sameConversation: boolean;
  newlySettled: ChatMessageView[];
  viewportWidth: number;
}): AutoOpenDecision {
  if (!input.sameConversation || input.newlySettled.length === 0) return { action: "wait" };
  const artifact = input.viewportWidth >= AUTO_OPEN_MIN_VIEWPORT_WIDTH
    ? lastAutoOpenable(input.newlySettled.filter((message) => message.status === "sent"))
    : null;
  return artifact ? { action: "open", artifact } : { action: "disarm" };
}

export function snapshotMessages(
  conversationId: string | null,
  messages: ChatMessageView[]
): MessageSnapshot {
  return {
    conversationId,
    messageIds: new Set(messages.map((message) => message.messageId)),
    terminalAssistantIds: new Set(
      messages
        .filter((message) => message.role === "assistant" && isSettled(message))
        .map((message) => message.messageId)
    )
  };
}

function isSettled(message: ChatMessageView): boolean {
  return message.status === "sent" || message.status === "failed";
}
