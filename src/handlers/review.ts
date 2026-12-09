import { logger } from "../lib/logger.js";
import { DEFAULT_INSTANCE_ID, DEFAULT_USER_ID } from "../lib/user-context.js";
import { dailyPlanBackend } from "../lib/daily-plan-backend.js";
import { periodicReviewBackend, type PeriodicReviewKind } from "../lib/periodic-review-backend.js";
import { publishServiceOwnedReviewArtifact, type ConversationArtifactRecord } from "../services/conversation-artifacts.js";
import { reviewViewpointBackend } from "../lib/review-viewpoint-backend.js";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { beijingDateKey } from "../lib/market-calendar.js";

const REVIEWS_DIR = resolve(process.env.REVIEWS_ROOT || join(process.cwd(), "reviews"));

function ensureDir() {
  if (!existsSync(REVIEWS_DIR)) mkdirSync(REVIEWS_DIR, { recursive: true });
}

export function localDateString(date = new Date()): string {
  // 统一使用北京日历日。
  return beijingDateKey(date);
}

function parseDateString(value: string): Date {
  // "YYYY-MM-DD"；缺月/日按 1 月 1 日（沿用原逻辑），缺年份得到 Invalid Date。
  const [year = NaN, month, day] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

export function weekRangeForDate(date?: string): { weekStart: string; weekEnd: string } {
  const baseDate = date ? parseDateString(date) : new Date();
  const weekStart = new Date(baseDate);
  const day = baseDate.getDay() || 7;
  weekStart.setDate(baseDate.getDate() - day + 1);
  return {
    weekStart: localDateString(weekStart),
    weekEnd: localDateString(baseDate),
  };
}

export function monthRangeForDate(date?: string): { monthStart: string; monthEnd: string; monthKey: string } {
  const baseDate = date ? parseDateString(date) : new Date();
  const monthStart = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
  return {
    monthStart: localDateString(monthStart),
    monthEnd: localDateString(baseDate),
    monthKey: `${baseDate.getFullYear()}-${String(baseDate.getMonth() + 1).padStart(2, "0")}`,
  };
}

 interface ReviewTemplate {
  sections: {
    market_overview: { enabled: boolean; label: string };
    holdings: { enabled: boolean; label: string };
    watchlist: { enabled: boolean; label: string };
    capital_flow: { enabled: boolean; label: string };
    info_filter: { enabled: boolean; label: string };
    plan: { enabled: boolean; label: string };
    ai_analysis: { enabled: boolean; label: string };
  };
  focusPoints: string[];
  customInstructions: string;
}

interface StockPlanItem {
  code: string;
  name: string;
  pool: "holding" | "watchlist";
  support: number | null;
  resistance: number | null;
  observe: string[];
  risks: string[];
  confidence: "low" | "medium" | "high";
}

interface DailyReviewContextStock extends StockPlanItem {
  price: number | null;
  changePercent: number | null;
  trend: string;
  macd: string;
  volume: string;
  description: string;
}

export interface DailyReviewSourceQualityItem {
  data: string;
  provider: string;
  endpoint: string;
  referenceUrl?: string;
  time: string;
  confidence: string;
  status: string;
}

export interface DailyReviewContext {
  date: string;
  generatedAt: string;
  isHistorical: boolean;
  previousReview: {
    date: string;
    summary: string;
    generatedAt: string;
  } | null;
  openViewpoints: Array<{
    id: string;
    view: string;
    reason: string;
    action: string;
    validation: string;
    expectedReviewDate: string;
    sourceDate: string;
  }>;
  marketIndex: string[];
  sourceQuality: DailyReviewSourceQualityItem[];
  stocks: DailyReviewContextStock[];
  holdings: DailyReviewContextStock[];
  watchlist: DailyReviewContextStock[];
  capitalFlow: string[];
  infoFilter: string;
  alerts: Array<{
    id: number;
    stockCode: string;
    stockName: string;
    eventType: string;
    signalKey: string;
    message: string;
    relationToPlan: string;
    severity: string;
    price: number | null;
    status: string;
    feedback: string | null;
    createdAt: string;
  }>;
  existingPlans: Array<{
    code: string;
    name: string;
    support?: number | null;
    resistance?: number | null;
    targetPrice?: number | null;
    stopLoss?: number | null;
    notes?: string | null;
    updatedAt?: string;
  }>;
  template: ReviewTemplate;
  dataLimits: string[];
}

function summarizeReview(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";

  const core = extractSection(normalized, /##\s*一[、.．]\s*核心结论|【核心结论】|一[、.．]\s*核心结论/);
  const source = core || normalized;
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("|") && !/^[-:| ]+$/.test(line))
    .slice(0, 8)
    .join("\n")
    .slice(0, 1200);
}

function compactLines(value: string, limit: number): string[] {
  return value
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("|") && !/^[-:| ]+$/.test(line))
    .filter((line) => !/^#{1,6}\s+/.test(line) && !/^【.+】$/.test(line) && !/^\d{4}-\d{2}-\d{2}\s*(收盘)?复盘$/.test(line))
    .filter((line) => !/^仅供参考/.test(line))
    .filter((line) => !/(完整复盘已保存|需要展开|查看今日复盘|已保存复盘内容)/.test(line))
    .slice(0, limit);
}

function firstMatchingSection(content: string, patterns: RegExp[], limit: number): string[] {
  for (const pattern of patterns) {
    const section = extractSection(content, pattern);
    const lines = compactLines(section, limit);
    if (lines.length > 0) return lines;
  }
  return [];
}

function buildWeixinReviewSummary(date: string, content: string): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";

  const core = compactLines(summarizeReview(normalized), 4);
  const fallbackCore = firstMatchingSection(normalized, [/【AI 分析】/, /【持仓情况】/, /【市场概况】/], 4);
  const alerts = firstMatchingSection(normalized, [/【今日提醒】/, /今日提醒回测/], 4);
  const tomorrow = firstMatchingSection(normalized, [/【明日关注】/, /【明日交易预案】/, /(?:##\s*)?(?:[一二三四五六七八九十]+[、.．]\s*)?明日操作与观察/, /明日重点/], 6);
  const confirmations = firstMatchingSection(normalized, [/需要你确认/, /待确认/], 4);

  const lines: string[] = [`【${date} 复盘摘要】`];

  lines.push("", "1. 核心判断");
  const wholeContentFallback = compactLines(normalized, 4);
  const coreLines = core.length > 0 ? core : fallbackCore.length > 0 ? fallbackCore : wholeContentFallback;
  lines.push(...(coreLines.length > 0 ? coreLines.map((line) => `- ${line.replace(/^[-•]\s*/, "")}`) : ["- 今日复盘已生成，核心结论见完整复盘。"]));

  if (alerts.length > 0) {
    lines.push("", "2. 今日提醒");
    lines.push(...alerts.map((line) => `- ${line.replace(/^[-•]\s*/, "")}`));
  }

  if (tomorrow.length > 0) {
    lines.push("", "3. 明日只看");
    lines.push(...tomorrow.map((line) => `- ${line.replace(/^[-•]\s*/, "")}`));
  }

  if (confirmations.length > 0) {
    lines.push("", "4. 需要你确认");
    lines.push(...confirmations.map((line) => `- ${line.replace(/^[-•]\s*/, "")}`));
  }

  lines.push("", "完整复盘已保存。需要展开可以回复「查看今日复盘」。");
  return lines.join("\n").slice(0, 1200);
}

function extractSection(content: string, heading: RegExp): string {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => heading.test(line.trim()));
  if (start < 0) return "";
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s+/.test(line) || /^【.+】$/.test(line.trim()) || /^[一二三四五六七八九十]+[、.．]/.test(line.trim())) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

function extractViewpoints(content: string, sourceDate: string): DailyReviewContext["openViewpoints"] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const headingIndex = lines.findIndex((line) => /^#{0,3}\s*(?:[一二三四五六七八九十]+[、.．]\s*)?【?观点追踪表】?\s*$/.test(line.trim()));
  if (headingIndex < 0) return [];

  const rows: DailyReviewContext["openViewpoints"] = [];
  for (const line of lines.slice(headingIndex + 1)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (rows.length > 0) break;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed) || /^【.+】$/.test(trimmed)) break;
    if (!trimmed.startsWith("|")) continue;
    if (/编号\s*\|/.test(trimmed) || /^[:|\-\s]+$/.test(trimmed.replace(/\|/g, ""))) continue;

    const cells = trimmed
      .split("|")
      .map((cell) => cell.trim())
      .filter(Boolean);
    const [id, view, reason, action, validation, expectedReviewDate] = cells;
    if (id === undefined || view === undefined || reason === undefined || action === undefined || validation === undefined || expectedReviewDate === undefined) continue;
    rows.push({ id, view, reason, action, validation, expectedReviewDate, sourceDate });
  }

  return rows.slice(0, 12);
}

function normalizeViewpointStatus(value: string): "validated" | "invalidated" | "pending" | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (["validated", "命中", "已验证", "正确", "有效"].includes(normalized)) return "validated";
  if (["invalidated", "未命中", "失效", "错误", "无效"].includes(normalized)) return "invalidated";
  if (["pending", "待验证", "继续观察", "未验证"].includes(normalized)) return "pending";
  return null;
}

function extractViewpointResolutions(content: string): Array<{
  id: string;
  status: "validated" | "invalidated" | "pending";
  resolution: string;
}> {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  // WP5.2:新增"日复盘观点回测/周观点回测"标题,兼容周复盘 agent 输出。
  const headingIndex = lines.findIndex((line) => /^#{0,3}\s*(?:[一二三四五六七八九十]+[、.．]\s*)?【?(?:上一轮观点回测|观点回测表|历史观点回测|日复盘观点回测|周观点回测)】?\s*$/.test(line.trim()));
  if (headingIndex < 0) return [];

  const rows: Array<{ id: string; status: "validated" | "invalidated" | "pending"; resolution: string }> = [];
  for (const line of lines.slice(headingIndex + 1)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (rows.length > 0) break;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed) || /^【.+】$/.test(trimmed)) break;
    if (!trimmed.startsWith("|")) continue;
    if (/编号\s*\|/.test(trimmed) || /^[:|\-\s]+$/.test(trimmed.replace(/\|/g, ""))) continue;

    const cells = trimmed
      .split("|")
      .map((cell) => cell.trim())
      .filter(Boolean);
    const [id, statusCell, ...rest] = cells;
    if (id === undefined || statusCell === undefined || rest.length === 0) continue;

    const status = normalizeViewpointStatus(statusCell);
    if (!status) continue;
    rows.push({
      id,
      status,
      resolution: rest.join("；").slice(0, 1200),
    });
  }
  return rows.slice(0, 24);
}

async function syncReviewViewpoints(userId: string, instanceId: string, sourceDate: string, content: string) {
  const resolutions = extractViewpointResolutions(content);
  for (const item of resolutions) {
    await reviewViewpointBackend.resolve({
      userId, instanceId,
      viewpointId: item.id,
      // resolution 表里没有 sourceDate 列,按 viewpointId 找最新一条
      status: item.status,
      resolution: item.resolution,
    });
  }

  const extracted = extractViewpoints(content, sourceDate);
  await reviewViewpointBackend.replaceByDate({
    userId, instanceId, sourceDate,
    viewpoints: extracted.map((item) => ({
      viewpointId: item.id,
      view: item.view,
      reason: item.reason,
      action: item.action,
      validation: item.validation,
      expectedReviewDate: item.expectedReviewDate,
    })),
  });
}

export async function saveSkillDailyReview(input: {
  userId?: string;
  instanceId?: string;
  date?: string;
  content: string;
  summary?: string;
  context?: unknown;
}): Promise<{ date: string; filePath: string }> {
  const userId = input.userId ?? DEFAULT_USER_ID;
  const instanceId = input.instanceId ?? DEFAULT_INSTANCE_ID;
  const date = input.date ?? localDateString();
  ensureDir();
  const filePath =
    userId === DEFAULT_USER_ID
      ? join(REVIEWS_DIR, `${date}.md`)
      : join(REVIEWS_DIR, userId, `${date}.md`);
  if (userId !== DEFAULT_USER_ID) mkdirSync(join(REVIEWS_DIR, userId), { recursive: true });
  writeFileSync(filePath, input.content, "utf-8");

  const generatedAt = new Date().toISOString();
  const pushSummary = input.summary ?? buildWeixinReviewSummary(date, input.content);
  await dailyPlanBackend.upsert(userId, instanceId, {
    planDate: date,
    generatedAt,
    summary: pushSummary,
    content: input.content,
    data: {
      source: "skill",
      pushSummary,
      savedAt: generatedAt,
      context: input.context ?? null,
    },
  });
  await syncReviewViewpoints(userId, instanceId, date, input.content);
  logger.info(`skill 日复盘已保存: ${filePath}`);
  return { date, filePath };
}

/**
 * 周/月复盘受控保存（统一 reviews.save 契约）。
 * periodicReviewBackend upsert（带 publication metadata），并发布 service-owned 的 md 与 html 产物。
 */
export async function saveSkillPeriodicReview(input: {
  userId?: string;
  instanceId?: string;
  kind: PeriodicReviewKind;
  reportKey: string;
  content: string;
  /** 可选：自包含 HTML 可视化报告；提供时额外发布 .html 产物并在返回值带出。 */
  htmlReport?: string;
  summary?: string;
  context?: unknown;
}): Promise<{ kind: PeriodicReviewKind; reportKey: string; filePath: string; artifact?: ConversationArtifactRecord; htmlArtifact?: ConversationArtifactRecord }> {
  const userId = input.userId ?? DEFAULT_USER_ID;
  const instanceId = input.instanceId ?? DEFAULT_INSTANCE_ID;
  // backend.upsert 会再校验一次，这里提前拦截给出清晰错误。
  const { validateReportKey } = await import("../lib/periodic-review-backend.js");
  const keyError = validateReportKey(input.kind, input.reportKey);
  if (keyError) throw new Error(`saveSkillPeriodicReview rejected: ${keyError}`);

  // 复盘产物由 service 持有；发布到用户项目是显式的资产工作流，不在这里隐式完成。
  {
    const generatedAt = new Date().toISOString();
    await periodicReviewBackend.upsert(userId, instanceId, {
      kind: input.kind, reportKey: input.reportKey, generatedAt, summary: input.summary ?? null, content: input.content,
      data: { source: "skill", savedAt: generatedAt, context: input.context ?? null },
    });
    const { artifact, htmlArtifact } = await publishServiceOwnedReviewArtifact({
      userId,
      instanceId,
      projectId: process.env.MASTRA_PROJECT_ID?.trim() || "invest-agent",
      assistantId: instanceId,
      conversationId: (input.context && typeof input.context === "object" && "publication" in input.context && input.context.publication && typeof input.context.publication === "object" && "conversationId" in input.context.publication)
        ? (typeof input.context.publication.conversationId === "string" ? input.context.publication.conversationId : null)
        : null,
      kind: input.kind,
      reportKey: input.reportKey,
      content: input.content,
      html: input.htmlReport,
      title: `${input.kind === "weekly" ? "周" : "月"}复盘 ${input.reportKey}`,
    });
    return {
      kind: input.kind,
      reportKey: input.reportKey,
      filePath: `reports/${input.kind}/${input.reportKey}.md`,
      artifact,
      htmlArtifact,
    };
  }
}
