/**
 * T-826 回测终态推送（2026-12-01 增补）：运行到终态后经 push-queue 主动告知用户，
 * 填上「发起后离开对话就再也收不到结果」的缺口。
 *
 * 原则与 automation-notify 一致：
 *   - 模板正文不跑模型；查询式决策，可安全重复调用；
 *   - 幂等键 = backtest:terminal:{runId}，一条运行一生只推一次；
 *   - 通知失败不反噬运行收口（Quietly 吞异常）。
 *
 * 抑制规则：发起会话仍有活动轮时不推——模型正在轮询 run.get 并会在对话内汇报，
 * 此刻推送只会造成双份通知；轮已结束（用户已离开）才推。活动轮以
 * conversation_turn_active 为准，超过 30 分钟视为进程崩溃残留，不再抑制。
 */
import { enqueuePushJob } from "./push-queue.js";
import { sqlite } from "../db/index.js";
import { logger } from "../lib/logger.js";

export const BACKTEST_TERMINAL_MESSAGE_KIND = "backtest_terminal";

/** 与 automation 失败通知同量级的业务有效期：过期不再打扰。 */
const BACKTEST_PUSH_VALIDITY_MS = 2 * 60 * 60 * 1000;
/** 活动轮抑制的时效上限：超过视为崩溃残留的脏行。 */
const ACTIVE_TURN_MAX_AGE_MS = 30 * 60 * 1000;
/** 文案里 detail/remedy 的截断长度。 */
const DETAIL_MAX_CHARS = 160;

interface NotifyRunRow {
  runId: string;
  status: string;
  requestJson: string;
  resultJson: string | null;
  preflightJson: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  conversationId: string | null;
}

export interface BacktestNotifyResult {
  notified: boolean;
  reason: string;
}

/**
 * run 终态落库后调用（事务外）。读运行行组装模板消息并入推送队列；
 * 交给 server.ts 的推送 worker（30 秒间隔）投递，这里不直接触碰微信通道。
 */
export async function notifyBacktestRunTerminal(input: {
  scope: { userId: string; projectId: string; instanceId: string };
  runId: string;
}): Promise<BacktestNotifyResult> {
  const row = sqlite.prepare(`
    SELECT run_id AS runId,status,request_json AS requestJson,result_json AS resultJson,
           preflight_json AS preflightJson,error_code AS errorCode,error_message AS errorMessage,
           conversation_id AS conversationId
    FROM backtest_runs
    WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=?
  `).get(input.runId, input.scope.userId, input.scope.projectId, input.scope.instanceId) as NotifyRunRow | undefined;
  if (!row) return { notified: false, reason: "run_not_found" };

  const TERMINAL = new Set(["succeeded", "degraded", "blocked", "failed", "interrupted"]);
  if (!TERMINAL.has(row.status)) return { notified: false, reason: `status_${row.status}` };

  if (row.conversationId && hasFreshActiveTurn(input.scope, row.conversationId)) {
    return { notified: false, reason: "conversation_turn_active" };
  }

  const message = terminalMessage(row);
  const job = await enqueuePushJob({
    userId: input.scope.userId,
    projectId: input.scope.projectId,
    instanceId: input.scope.instanceId,
    source: "backtest",
    messageKind: BACKTEST_TERMINAL_MESSAGE_KIND,
    idempotencyKey: `backtest:terminal:${row.runId}`,
    originRunId: row.runId,
    expiresAt: new Date(Date.now() + BACKTEST_PUSH_VALIDITY_MS).toISOString(),
    message,
  });
  return { notified: true, reason: job.status === "sent" ? "already_sent" : row.status };
}

/** 挂点统一入口：吞异常保终态路径——通知失败不能反噬 run 收口。 */
export function notifyBacktestRunTerminalQuietly(input: {
  scope: { userId: string; projectId: string; instanceId: string };
  runId: string;
}): void {
  void notifyBacktestRunTerminal(input)
    .then((result) => {
      if (result.notified) logger.info(`backtest notify run=${input.runId} status=${result.reason}`);
    })
    .catch((error) => {
      logger.warn(`backtest notify skipped run=${input.runId} error=${String(error).slice(0, 140)}`);
    });
}

function hasFreshActiveTurn(scope: { userId: string; instanceId: string }, conversationId: string): boolean {
  const row = sqlite.prepare(`
    SELECT started_at AS startedAt FROM conversation_turn_active
    WHERE user_id=? AND instance_id=? AND conversation_id=?
  `).get(scope.userId, scope.instanceId, conversationId) as { startedAt?: string } | undefined;
  if (!row?.startedAt) return false;
  const age = Date.now() - Date.parse(row.startedAt);
  return Number.isFinite(age) && age >= 0 && age <= ACTIVE_TURN_MAX_AGE_MS;
}

// ===== 文案（纯模板，数字全部来自已落库的结果，不重算） =====

function terminalMessage(row: NotifyRunRow): string {
  const request = safeParse(row.requestJson) as { trading_days?: number; start_date?: string; end_date?: string };
  const window = windowLabel(request);
  const tail = row.runId.slice(-8);
  if (row.status === "succeeded" || row.status === "degraded") {
    const summary = safeParse(row.resultJson)?.summary as Record<string, unknown> | undefined;
    const metrics = summaryMetrics(summary);
    return [
      `【策略回测完成】${window}的回测已结束${metrics ? `：${metrics}` : ""}。`,
      row.status === "degraded" ? "结果含本次已同意的近似处理。" : "",
      `回到对话可查看订单、持仓与完整指标，并可导出报告（run ${tail}）。`,
    ].join("");
  }
  if (row.status === "blocked") {
    return `【策略回测未通过】${window}的回测被准入检查拦下：${blockingHint(row)}。回到对话调整区间或参数后可重新发起（run ${tail}）。`;
  }
  if (row.status === "interrupted") {
    return `【策略回测中断】服务重启导致本次回测（${window}）未完成，系统未重复执行。回到对话可重新发起（run ${tail}）。`;
  }
  const detail = row.errorMessage ? `：${truncate(row.errorMessage, DETAIL_MAX_CHARS)}` : "";
  return `【策略回测失败】${window}的回测异常终止（${row.errorCode ?? "UNKNOWN"}${detail}）。回到对话可重新发起（run ${tail}）。`;
}

function windowLabel(request: { trading_days?: number; start_date?: string; end_date?: string }): string {
  if (request.start_date && request.end_date) return `${request.start_date} 至 ${request.end_date}`;
  return `近 ${request.trading_days ?? 60} 个交易日`;
}

function summaryMetrics(summary: Record<string, unknown> | undefined): string | null {
  if (!summary) return null;
  const parts: string[] = [];
  const push = (label: string, value: unknown, format: (n: number) => string) => {
    if (typeof value === "number" && Number.isFinite(value)) parts.push(`${label} ${format(value)}`);
  };
  push("总收益", summary.total_return, signedPercent);
  push("年化", summary.annual_return, signedPercent);
  push("夏普", summary.sharpe, (n) => n.toFixed(2));
  push("最大回撤", summary.max_drawdown, signedPercent);
  return parts.length ? parts.join("，") : null;
}

function signedPercent(value: number): string {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
}

/** blocked 的原因：优先取准入结果里第一条 blocking 问题的 detail/remedy，退回 error 字段。 */
function blockingHint(row: NotifyRunRow): string {
  const issues = safeParse(row.preflightJson)?.issues;
  if (Array.isArray(issues)) {
    const blocking = issues.find((item) => item && typeof item === "object" && (item as { severity?: string }).severity === "blocking") as
      | { code?: string; detail?: string; remedy?: string }
      | undefined;
    if (blocking) {
      const head = blocking.code ? `${blocking.code}` : "准入未通过";
      const body = truncate([blocking.detail, blocking.remedy].filter(Boolean).join("；"), DETAIL_MAX_CHARS);
      return body ? `${head}——${body}` : head;
    }
  }
  const fallback = truncate(row.errorMessage ?? "", DETAIL_MAX_CHARS);
  return `${row.errorCode ?? "BLOCKED"}${fallback ? `——${fallback}` : ""}`;
}

function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function safeParse(value: string | null | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
