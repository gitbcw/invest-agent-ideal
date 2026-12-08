import { sqlite } from "../../db/index.js";
import { recordSandboxAudit } from "../../lib/sandbox-audit.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { getWatchRuleById } from "../../services/watch-rules.js";
import { type UserPreferenceChangeInput } from "../../services/user-preferences.js";
import { prepareBacktestProtocol } from "../../services/backtest-protocols.js";
import type { ServiceToolContext } from "./context.js";
import { backtestScope } from "./context.js";

interface WatchlistBatchItem {
  code: string;
  name: string;
  reason: string;
}
export /** watchlist.add_many 草案/执行的条目归一化：每项必须含 6 位 code，name/reason
 * 可选；条目内 code 去重（重复登记同码在登记端就打回，避免确认语义含糊）。 */
function normalizeWatchlistBatchItems(value: unknown): WatchlistBatchItem[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("watchlist.add_many 的 items 必须是非空数组，每项 {code, name?, reason?}");
  }
  const items: WatchlistBatchItem[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("watchlist.add_many 的 items 每项必须是对象 {code, name?, reason?}");
    }
    const record = raw as Record<string, unknown>;
    const code = stringInput(record.code ?? record.stockCode);
    if (!code || !/^\d{6}$/.test(code)) {
      throw new Error(`watchlist.add_many 条目 code 必须是 6 位数字代码（如 600519）：${JSON.stringify(record)}`);
    }
    if (seen.has(code)) {
      throw new Error(`watchlist.add_many items 内 code 重复：${code}；请去重后重新登记`);
    }
    seen.add(code);
    items.push({
      code,
      name: stringInput(record.name ?? record.stockName) || code,
      reason: stringInput(record.reason) || "AI 助手根据对话加入",
    });
  }
  return items;
}

export function userPreferenceChangeInput(input: Record<string, unknown> | undefined): UserPreferenceChangeInput {
  if (input?.reviewSchedule !== undefined && (!input.reviewSchedule || typeof input.reviewSchedule !== "object" || Array.isArray(input.reviewSchedule))) {
    throw new Error("reviewSchedule 必须是对象");
  }
  if (input?.marketWatchSchedule !== undefined && (!input.marketWatchSchedule || typeof input.marketWatchSchedule !== "object" || Array.isArray(input.marketWatchSchedule))) {
    throw new Error("marketWatchSchedule 必须是对象");
  }
  if (input?.notificationPreference !== undefined && typeof input.notificationPreference !== "string" && (!input.notificationPreference || typeof input.notificationPreference !== "object" || Array.isArray(input.notificationPreference))) {
    throw new Error("notificationPreference 必须是字符串或对象");
  }
  return {
    reviewSchedule: input?.reviewSchedule && typeof input.reviewSchedule === "object" && !Array.isArray(input.reviewSchedule)
      ? input.reviewSchedule as Record<string, unknown>
      : undefined,
    marketWatchSchedule: input?.marketWatchSchedule && typeof input.marketWatchSchedule === "object" && !Array.isArray(input.marketWatchSchedule)
      ? input.marketWatchSchedule as Record<string, unknown>
      : undefined,
    notificationPreference: typeof input?.notificationPreference === "string"
      ? input.notificationPreference
      : input?.notificationPreference && typeof input.notificationPreference === "object" && !Array.isArray(input.notificationPreference)
        ? input.notificationPreference as Record<string, unknown>
        : undefined,
    expectedLastConfirmedAt: input?.expectedLastConfirmedAt === undefined
      ? undefined
      : (input.expectedLastConfirmedAt as string | null),
    confirmationId: stringInput(input?.confirmationId),
  };
}
export // 微信端交付文件时话术需要告知用户会话在网页端的位置；会话可能被用户

// 归入标签分组（分组在侧栏默认折叠），只说「去网页端查看」用户找不到。
// 只读查询 portal 元数据表（与 runtime 共库）；任何失败都退回通用话术，
// 不允许影响交付工具本身。
function resolveWebConversationLocationHint(conversationId: string | null | undefined): string {
  if (!conversationId) return "本会话在网页端左侧会话列表中";
  try {
    const meta = sqlite
      .prepare("SELECT label_id FROM portal_conversation_meta WHERE conversation_id = ?")
      .get(conversationId) as { label_id: string | null } | undefined;
    if (meta?.label_id) {
      const label = sqlite
        .prepare("SELECT name FROM conversation_labels WHERE label_id = ?")
        .get(meta.label_id) as { name: string } | undefined;
      if (label?.name) return `本会话位于网页端左侧「${label.name}」分组（分组默认折叠，需点开展开）`;
    }
  } catch {
    // portal 表不可读时退回通用定位
  }
  return "本会话在网页端左侧会话列表中";
}

export function finiteNumber(value: unknown, field: string, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY) {
  if (value === null || value === undefined || value === "") {
    throw new Error(`${field} must be a number between ${min} and ${max}`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${field} must be a number between ${min} and ${max}`);
  }
  return number;
}

export function nullableFiniteNumber(value: unknown, field: string, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY) {
  return value === null ? null : finiteNumber(value, field, min, max);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function portfolioCashRatio(cash: unknown): number | null {
  if (!isRecord(cash)) return null;
  const ratio = Number(cash.ratio_percent);
  return Number.isFinite(ratio) ? ratio : null;
}

export function updatePortfolioCashRatio(cash: Record<string, unknown>, ratioPercent: number) {
  const notes = typeof cash.notes === "string" ? cash.notes : undefined;
  const synchronizedNotes = notes && /现金.*?\d+(?:\.\d+)?\s*%/.test(notes)
    ? notes.replace(/(现金.*?)(\d+(?:\.\d+)?)(\s*%)/, `$1${ratioPercent}$3`)
    : notes;
  return {
    ...cash,
    ratio_percent: ratioPercent,
    ...(synchronizedNotes !== undefined ? { notes: synchronizedNotes } : {}),
  };
}
export /** 登记确认草案时校验协议可冻结（策略版本存在、草案通过结构校验），避免用户确认后才在执行端失败。 */

function assertProtocolFreezable(payload: Record<string, unknown>, context: ServiceToolContext): void {
  const strategyId = stringInput(payload.strategyId);
  if (!strategyId) throw new Error("确认草案不可执行：缺少 strategyId。");
  try {
    prepareBacktestProtocol({
      context: backtestScope(context), strategyId, versionId: stringInput(payload.versionId), protocol: payload.protocol,
    });
  } catch (error) {
    throw new Error(`确认草案不可执行：${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function audit(context: ServiceToolContext, input: {
  operation: string;
  resourceType: string;
  resourceId?: string;
  requestBody?: unknown;
  resultSummary?: string;
  status?: "success" | "denied" | "error";
}) {
  await recordSandboxAudit({
    traceId: context.traceId,
    context: {
      userId: context.userId,
      projectId: context.projectId || DEFAULT_PROJECT_ID,
      instanceId: context.instanceId,
      role: "user",
      channel: "api",
      backend: "mastra",
      conversationId: context.conversationId,
      permissions: ["read:self", "write:self", "review:self", "alert:self"],
      tokenId: "mcp-service-tools",
    },
    operation: input.operation,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    requestBody: input.requestBody,
    resultSummary: input.resultSummary,
    status: input.status ?? "success",
  });
}

export function stringInput(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function redactUrlForAudit(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (/token|key|secret|signature|sig|auth|credential/i.test(key)) url.searchParams.set(key, "[redacted]");
    }
    return url.toString();
  } catch {
    return "[invalid-url]";
  }
}

export function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(numberValue)) return fallback;
  return Math.min(Math.max(numberValue, min), max);
}

export function safeJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
export /** watch_rules.delete 的 id 列表归一：容错字符串数字，去重升序；超过 20 条或
 * 全无效返回空数组（由调用方按上限/必填报错）。登记与执行共用，保证确认
 * 比对对顺序与重复不敏感。 */
function normalizeWatchRuleIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids = value
    .map((item) => (typeof item === "number" ? item : Number(item)))
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)].sort((a, b) => a - b).slice(0, 20);
}
export /** 登记期存在性预检：返回当前 scope 下查不到的规则 id。 */

async function missingWatchRuleIds(ids: number[], context: ServiceToolContext): Promise<number[]> {
  const missing: number[] = [];
  for (const id of ids) {
    if (!(await getWatchRuleById(id, context.userId, context.instanceId))) missing.push(id);
  }
  return missing;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
