import { sqlite } from "../db/index.js";
import type { ConversationArtifactRecord } from "./conversation-artifacts.js";

// These patterns remove familiar receipt wording from the model's draft.
// The receipt itself is determined by the turn's service records.
const WATCH_RECEIPT = /(?:\d+\s*条[^。！？]{0,16}(?:提醒|规则)[^。！？]{0,20}(?:已创建|已生效|创建成功|待确认)|(?:已创建|已生效|创建成功)\s*[（(：:]?\s*\d+\s*条|(?:\d+\s*条|其余|剩余)[^。！？]{0,20}(?:需.{0,5}确认|待确认))/;
const CARD_CLAIM = /(?:已(?:经)?[^。！？]{0,22}(?:附件卡片|挂在[^。！？]{0,12}(?:回复|下方|对话)|可下载)|(?:文件|表格|附件)[^。！？]{0,16}可(?:直接)?下载|(?:点|点击)[^。！？]{0,12}附件卡片[^。！？]{0,10}下载)/;
const MOBILE_CLAIM = /(?:已(?:经)?[^。！？]{0,12}(?:发(?:送)?|推送|投递)[^。！？]{0,12}(?:微信|手机)|(?:微信|手机)[^。！？]{0,12}已(?:经)?[^。！？]{0,10}(?:发(?:送)?|送达|投递))/;
const FILE_REFERENCE = /文件|表格|附件|\.xlsx\b/i;

export function renderPortalTurnReceipts(input: {
  userId: string;
  projectId: string;
  instanceId: string;
  conversationId: string;
  turnId: string;
  startedAt: string;
  text: string;
  artifacts: readonly ConversationArtifactRecord[];
}): string {
  const audit = sqlite.prepare(
    "SELECT a.operation, a.status, r.id AS ruleId FROM sandbox_audit_logs a " +
    "LEFT JOIN alert_rules r ON a.operation = 'watch_rules.create' AND a.resource_id = CAST(r.id AS TEXT) " +
    "AND r.user_id = a.user_id AND r.instance_id = a.instance_id " +
    "WHERE a.user_id = ? AND a.project_id = ? AND a.instance_id = ? AND a.conversation_id = ? AND a.trace_id = ? AND a.created_at >= ? " +
    "AND a.operation IN ('watch_rules.create', 'artifacts.publish', 'spreadsheet.create')",
  ).all(input.userId, input.projectId, input.instanceId, input.conversationId, input.turnId, input.startedAt) as {
    operation: string; status: string; ruleId: number | null;
  }[];
  const watch = audit.filter((row) => row.operation === "watch_rules.create");
  const created = new Set(watch.filter((row) => row.status === "success" && row.ruleId !== null).map((row) => row.ruleId));
  const now = new Date().toISOString();
  const published = input.artifacts.some((row) =>
    row.projectId === input.projectId && !row.deletedAt && (!row.expiresAt || row.expiresAt > now));

  const cardClaim = CARD_CLAIM.test(input.text);
  const fileAttempted = audit.some((row) => row.operation !== "watch_rules.create");
  const mobileClaim = (fileAttempted || published || FILE_REFERENCE.test(input.text)) && MOBILE_CLAIM.test(input.text);
  if (!watch.length && !published && !fileAttempted && !cardClaim && !mobileClaim) return input.text;

  const body = input.text.split("\n").map((line) => {
    const sentences = line.match(/[^。！？]+[。！？]+[*_~]*|[^。！？]+|[。！？]+/g) ?? [];
    return sentences.filter((sentence) =>
      !(watch.length && WATCH_RECEIPT.test(sentence))
      && !CARD_CLAIM.test(sentence)
      && !(mobileClaim && MOBILE_CLAIM.test(sentence)),
    ).join("");
  }).join("\n").trim();
  const receipts: string[] = [];
  if (watch.length) {
    receipts.push(created.size
      ? "本轮已创建 " + created.size + " 条盯盘规则。"
      : "本轮未创建盯盘规则。");
  }
  // A file that really was published is its own receipt: the card is on the message, and on
  // desktop the rail opens it by itself. Only a claimed file that is missing gets a line.
  if (!published && (cardClaim || fileAttempted)) receipts.push("本轮未生成可下载附件。");
  if (mobileClaim) receipts.push("本轮没有手机端文件发送回执。");
  return [...receipts, body].filter(Boolean).join("\n\n");
}
