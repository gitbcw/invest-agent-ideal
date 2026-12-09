/**
 * attention 命令族的模拟数据。
 *
 * 口径对齐真实运行时（src/services/attention-items.ts）：每个失败任务一行、按 dedup_key 去重；
 * 手动关闭是幂等的——行不存在也算成功；交付兜底类（delivery_fallback）关闭后保留为“已知悉”，
 * 其余类直接删除。只有未处理（open）的行进默认列表；?status=resolved 查收口历史。
 */
import type { MockCommandTable } from "./types";

type Bucket = "action_required" | "system_recovering" | "delivery_notice";

interface MockAttentionItem {
  itemId: string;
  kind: string;
  taskId: string | null;
  runId: string | null;
  title: string;
  impactSummary: string;
  systemStatus: string;
  errorCategory: string | null;
  status: "open" | "resolved";
  failureCount: number;
  wechatNotified: boolean;
  firstFailedAt: string;
  lastFailedAt: string;
  resolvedAt: string | null;
  resolvedRunId: string | null;
  attentionBucket: Bucket;
  deliveryReason: string | null;
  recommendedAction: "review" | "wait" | "view_result" | "acknowledge";
  actionExplanation: string | null;
  effectiveUntil: string | null;
  acknowledgedAt: string | null;
}

const MINUTE = 60_000;

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * MINUTE).toISOString();
}

function ahead(minutes: number): string {
  return new Date(Date.now() + minutes * MINUTE).toISOString();
}

/** 三个标签各一条，字段取值照抄真实服务的分流结果（deliveryTriage / recordAutomationFailureAttention）。 */
function seedItems(): MockAttentionItem[] {
  return [
    {
      itemId: "attn_0a0a0a0a-fail-weekly-review",
      kind: "automation_failure",
      taskId: "task-weekly-review",
      runId: "run-weekly-review-03",
      title: "定时任务失败：每周复盘汇总",
      impactSummary: "遇到临时错误，本次没有产出",
      systemStatus: "任务已因连续失败暂停，需要处理后才会恢复",
      errorCategory: "transient",
      status: "open",
      failureCount: 3,
      wechatNotified: true,
      firstFailedAt: ago(2_900),
      lastFailedAt: ago(35),
      resolvedAt: null,
      resolvedRunId: null,
      attentionBucket: "action_required",
      deliveryReason: null,
      recommendedAction: "review",
      actionExplanation: null,
      effectiveUntil: null,
      acknowledgedAt: null,
    },
    {
      itemId: "attn_1b1b1b1b-delivery-window-closed",
      kind: "delivery_fallback",
      taskId: "task-morning-brief",
      runId: "run-morning-brief-18",
      title: "复盘成果未送达：早盘简报",
      impactSummary: "成果已生成，微信未送达；完整内容可在网页查看",
      systemStatus: "微信自动补发已停止，避免发送过期内容",
      errorCategory: null,
      status: "open",
      failureCount: 1,
      wechatNotified: false,
      firstFailedAt: ago(1_500),
      lastFailedAt: ago(1_500),
      resolvedAt: null,
      resolvedRunId: null,
      attentionBucket: "delivery_notice",
      deliveryReason: "channel_window_closed",
      recommendedAction: "view_result",
      actionExplanation: "成果已生成，但最近 24 小时没有满足微信主动发送条件的对话，微信未能送达。请在网页查看完整内容；系统不会补发过期内容。",
      effectiveUntil: ago(600),
      acknowledgedAt: null,
    },
    {
      itemId: "attn_2c2c2c2c-delivery-recovering",
      kind: "delivery_fallback",
      taskId: "task-morning-brief",
      runId: "run-morning-brief-19",
      title: "复盘成果未送达：早盘简报",
      impactSummary: "成果已生成，微信未送达；完整内容可在网页查看",
      systemStatus: "等待微信对话窗口恢复，消息仍在有效期内",
      errorCategory: null,
      status: "open",
      failureCount: 1,
      wechatNotified: false,
      firstFailedAt: ago(420),
      lastFailedAt: ago(420),
      resolvedAt: null,
      resolvedRunId: null,
      attentionBucket: "system_recovering",
      deliveryReason: "channel_window_closed",
      recommendedAction: "wait",
      actionExplanation: "成果已生成，但最近 24 小时没有满足微信主动发送条件的对话。消息仍在有效期内，渠道恢复后系统会继续尝试；你也可以现在在网页查看成果。",
      effectiveUntil: ahead(600),
      acknowledgedAt: null,
    },
  ];
}

let items = seedItems();
/** 问题处理会话：同一事项复用同一会话（与真实服务一致）。 */
const conversations = new Map<string, string>();

function summary(open: MockAttentionItem[]) {
  const count = (bucket: Bucket) => open.filter((item) => item.attentionBucket === bucket).length;
  return {
    openCount: open.length,
    actionRequiredCount: count("action_required"),
    systemRecoveringCount: count("system_recovering"),
    deliveryNoticeCount: count("delivery_notice"),
  };
}

function fail(message: string) {
  return { ok: false as const, code: "ATTENTION_NOT_FOUND" as const, message, retryable: false };
}

export const attentionCommands: MockCommandTable = {
  "attention.list": (payload) => {
    const status = (payload as { status?: string } | null)?.status === "resolved" ? "resolved" : "open";
    const matched = items.filter((item) => item.status === status);
    return { ok: true, data: { status, items: matched, ...summary(items.filter((item) => item.status === "open")) } };
  },

  "attention.get": (payload) => {
    const item = items.find((entry) => entry.itemId === (payload as { itemId?: string } | null)?.itemId);
    return item ? { ok: true, data: item } : fail("事项不存在或已被关闭");
  },

  "attention.resolve": (payload) => {
    const itemId = String((payload as { itemId?: string } | null)?.itemId ?? "");
    const item = items.find((entry) => entry.itemId === itemId);
    if (item?.kind === "delivery_fallback") {
      // 交付兜底只标记已知悉，保留在收口历史里。
      Object.assign(item, {
        status: "resolved",
        acknowledgedAt: new Date().toISOString(),
        systemStatus: "已知悉：成果仍可在网页查看",
      });
    } else if (item) {
      items = items.filter((entry) => entry.itemId !== itemId);
    }
    return { ok: true, data: { itemId, status: "resolved", discarded: true } };
  },

  "attention.open_conversation": (payload) => {
    const itemId = String((payload as { itemId?: string } | null)?.itemId ?? "");
    const item = items.find((entry) => entry.itemId === itemId && entry.status === "open");
    if (!item) return fail(`事项不存在或已被关闭：${itemId}`);
    const existing = conversations.get(itemId);
    if (existing) return { ok: true, data: { conversationId: existing, itemId, reused: true } };
    const conversationId = `attention-${item.itemId.slice(5, 17)}-mock`;
    conversations.set(itemId, conversationId);
    return { ok: true, data: { conversationId, itemId, reused: false } };
  },
};
