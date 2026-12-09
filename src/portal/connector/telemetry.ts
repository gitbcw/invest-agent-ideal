import { sqlite } from "../../db/index.js";
import { CREATED_AT_BEIJING_DAY_SQL } from "../../lib/beijing-day.js";
import { usageRange } from "../usage-range.js";
import { modelRoutingSnapshot, resolveAutoModel } from "../../services/model-health.js";
import { pricingSummary } from "../../services/model-pricing.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";

function usageCursor(message: { payload?: unknown }): number {
  const payload = (message.payload ?? {}) as Record<string, unknown>;
  const cursor = Number(payload.cursor);
  return Number.isFinite(cursor) && cursor > 0 ? cursor : Number.MAX_SAFE_INTEGER;
}

function usageLimit(message: { payload?: unknown }): number {
  const payload = (message.payload ?? {}) as Record<string, unknown>;
  const limit = Number(payload.limit);
  return Number.isFinite(limit) && limit >= 1 && limit <= 200 ? Math.floor(limit) : 50;
}
export async function handleTelemetryCommand(scope: ConnectorScope,  commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.TRACE_GET: {
      const traceId = String(message.payload?.traceId || "").trim();
      const messageId = String(message.payload?.messageId || "").trim();
      if (!traceId && !messageId) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "traceId or messageId is required"));
      const row = sqlite.prepare(`
        SELECT trace_id AS traceId, message_id AS messageId, conversation_id AS conversationId, created_at AS createdAt,
               channel, mode, agent_model AS model, status, elapsed_ms AS elapsedMs, first_token_ms AS firstTokenMs,
               input_tokens AS inputTokens, output_tokens AS outputTokens, total_tokens AS totalTokens,
               cost_amount AS cost, cost_currency AS costCurrency, error_message AS errorMessage, tool_calls AS toolCalls
        FROM agent_traces
        WHERE user_id = ? AND instance_id = ? AND (trace_id = ? OR message_id = ?)
        ORDER BY id DESC LIMIT 1
      `).get(commandScope.userId, commandScope.instanceId, traceId || messageId, messageId || traceId) as Record<string, unknown> | undefined;
      if (!row) return finish(ok(message.type, message.requestId, { trace: null }));
      // 摘要级回放：只含工具时间线与计量，不含 prompt/reply 正文。
      let toolCalls: unknown[] = [];
      try {
        const parsed = JSON.parse(String(row.toolCalls ?? "[]"));
        if (Array.isArray(parsed)) toolCalls = parsed;
      } catch { toolCalls = []; }
      delete row.toolCalls;
      return finish(ok(message.type, message.requestId, { trace: { ...row, toolCalls } }));
    }
    case TYPES.USAGE_SUMMARY: {
      const usageScope = automationScope(scope);
      const range = usageRange(message);
      const totals = sqlite.prepare(`
        SELECT COUNT(*) AS calls,
               COALESCE(SUM(total_tokens), 0) AS tokens,
               COALESCE(SUM(cost_amount), 0) AS cost,
               COALESCE(SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END), 0) AS failures
        FROM agent_traces
        WHERE user_id = ? AND instance_id = ? AND created_at >= ? AND created_at <= ?
      `).get(usageScope.userId, usageScope.instanceId, range.from, range.to);
      const byModel = sqlite.prepare(`
        SELECT agent_model AS model, COUNT(*) AS calls,
               COALESCE(SUM(cost_amount), 0) AS cost,
               COALESCE(SUM(total_tokens), 0) AS tokens
        FROM agent_traces
        WHERE user_id = ? AND instance_id = ? AND created_at >= ? AND created_at <= ?
        GROUP BY agent_model ORDER BY cost DESC
      `).all(usageScope.userId, usageScope.instanceId, range.from, range.to);
      const byDay = sqlite.prepare(`
        SELECT ${CREATED_AT_BEIJING_DAY_SQL} AS day, COUNT(*) AS calls,
               COALESCE(SUM(cost_amount), 0) AS cost
        FROM agent_traces
        WHERE user_id = ? AND instance_id = ? AND created_at >= ? AND created_at <= ?
        GROUP BY day ORDER BY day
      `).all(usageScope.userId, usageScope.instanceId, range.from, range.to);
      return finish(ok(message.type, message.requestId, { range, totals, byModel, byDay }));
    }
    case TYPES.USAGE_RECORDS: {
      const usageScope = automationScope(scope);
      const range = usageRange(message);
      const cursor = usageCursor(message);
      const limit = usageLimit(message);
      const rows = sqlite.prepare(`
        SELECT id, created_at, agent_model AS model, model_source AS modelSource, conversation_id AS conversationId,
               channel, status, input_tokens AS inputTokens, output_tokens AS outputTokens, total_tokens AS totalTokens,
               cost_amount AS cost, elapsed_ms AS elapsedMs, first_token_ms AS firstTokenMs
        FROM agent_traces
        WHERE user_id = ? AND instance_id = ? AND created_at >= ? AND created_at <= ? AND id < ?
        ORDER BY id DESC LIMIT ?
      `).all(usageScope.userId, usageScope.instanceId, range.from, range.to, cursor, limit + 1);
      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows) as Array<Record<string, unknown>>;
      return finish(ok(message.type, message.requestId, {
        items,
        nextCursor: hasMore ? String(items[items.length - 1]?.id ?? cursor) : null,
      }));
    }
    case TYPES.MODELS_STATE: {
      const snapshot = modelRoutingSnapshot();
      const pricing = pricingSummary();
      const options = Object.entries(snapshot.descriptions).map(([model, description]) => {
        const entry = pricing.models.find((item) => item.model === model);
        // 展示口径（owner 2026-08-17 二次修订）：输入/输出双价；峰谷模型统一按峰值。
        const tier = entry?.timeTiered ? entry.timeTiered.peak : entry?.tier;
        return {
          model,
          description,
          inputPrice: tier?.input ?? null,
          outputPrice: tier?.output ?? null,
        };
      });
      return finish(ok(message.type, message.requestId, {
        auto: {
          textModel: resolveAutoModel({ hasImage: false }).model,
          imageModel: resolveAutoModel({ hasImage: true }).model,
        },
        chain: snapshot.chain,
        thresholds: snapshot.thresholds,
        options,
      }));
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
