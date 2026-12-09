import { getRulePatrolStatus, listRulePatrolRuns, runRulePatrolNow } from "../../services/rule-patrol.js";
import { createWatchRule, deleteWatchRule, dryRunWatchRuleById, getWatchRuleById, listWatchRules, updateWatchRule, validateWatchRule, type WatchRuleType } from "../../services/watch-rules.js";
import { recordSandboxAudit } from "../../lib/sandbox-audit.js";
import type { PortalEnvelope, PortalPayload, PortalResponse } from "./protocol.js";
import { TYPES, ok, fail } from "./protocol.js";
import type { ConnectorScope } from "./scope.js";
import { localPayloadScope, automationScope } from "./scope.js";
import { PATROL_RULE_PARAM_FIELDS, normalizePatrolRuleType, buildPatrolRuleParams } from "./payload.js";

export async function handleRuleCommand(scope: ConnectorScope,  _commandScope: ReturnType<typeof localPayloadScope>,  message: PortalEnvelope<PortalPayload>,  finish: (response: PortalResponse) => PortalResponse): Promise<PortalResponse> {
  switch (message.type) {
    case TYPES.RULE_PATROL_STATUS: {
      const patrolScope = automationScope(scope);
      const status = getRulePatrolStatus(patrolScope);
      return finish(ok(message.type, message.requestId, { status, runs: listRulePatrolRuns(patrolScope, 20) }));
    }
    case TYPES.RULE_PATROL_RUN_NOW: {
      const patrolScope = automationScope(scope);
      return finish(ok(message.type, message.requestId, await runRulePatrolNow(patrolScope)));
    }
    case TYPES.RULE_PATROL_RULES_LIST: {
      const patrolScope = automationScope(scope);
      return finish(ok(message.type, message.requestId, { items: await listWatchRules(patrolScope.userId, patrolScope.instanceId) }));
    }
    case TYPES.RULE_PATROL_RULES_CREATE: {
      const patrolScope = automationScope(scope);
      const ruleType = normalizePatrolRuleType(message.payload?.ruleType);
      if (!ruleType) {
        return finish(fail(message.type, message.requestId, "RULE_PATROL_RULE_INVALID", "不支持的 ruleType（仅支持规则目录中的 active 类型）"));
      }
      const params = buildPatrolRuleParams(ruleType, message.payload);
      // 显式标注服务层入参类型：收窄出的 priority 字面量放进对象字面量会被拓宽成 string。
      const input: Parameters<typeof createWatchRule>[0] = {
        userId: patrolScope.userId,
        instanceId: patrolScope.instanceId,
        stockCode: String(message.payload?.stockCode || "").trim(),
        stockName: String(message.payload?.stockName || "").trim() || undefined,
        ruleType,
        targetScope: "manual" as const,
        params,
        notification: {
          priority: message.payload?.priority === "P0" || message.payload?.priority === "P1" ? message.payload.priority : "P2",
          push: true,
        },
        source: { kind: "portal_patrol_page", actor: scope.userId },
      };
      const validation = await validateWatchRule(input);
      if (!validation.ok) {
        return finish(fail(message.type, message.requestId, "RULE_PATROL_RULE_INVALID", validation.errors?.join("; ") || "规则参数无效"));
      }
      const rule = await createWatchRule(input);
      await recordSandboxAudit({
        context: { userId: patrolScope.userId, projectId: patrolScope.projectId, instanceId: patrolScope.instanceId, role: "user", channel: "dashboard", permissions: [] },
        operation: "rule_patrol.rules.create",
        resourceType: "watch_rule",
        resourceId: String(rule.id),
        requestBody: { stockCode: input.stockCode, ruleType: input.ruleType, params: input.params },
        resultSummary: `portal patrol page created ${input.ruleType} rule for ${input.stockCode}`,
        status: "success",
      }).catch(() => undefined);
      return finish(ok(message.type, message.requestId, { rule }));
    }
    case TYPES.RULE_PATROL_RULES_UPDATE: {
      const patrolScope = automationScope(scope);
      const id = Number(message.payload?.id);
      if (!Number.isInteger(id) || id <= 0) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "id is required"));
      const update: Record<string, unknown> = {};
      let ruleType: WatchRuleType | null = null;
      if (typeof message.payload?.stockName === "string" && message.payload.stockName.trim()) update.stockName = message.payload.stockName.trim();
      // 参数一律按规则类型构造:类型取显式 ruleType,未带时取规则现有类型
      // (更新不改类型)。按参数形状推断只覆盖 price_cross/ma_cross,指标类规则会丢失参数。
      const hasParamFields = PATROL_RULE_PARAM_FIELDS.some((field) => message.payload?.[field] !== undefined);
      if (message.payload?.ruleType !== undefined) {
        ruleType = normalizePatrolRuleType(message.payload.ruleType);
        if (!ruleType) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "不支持的 ruleType（仅支持规则目录中的 active 类型）"));
        const existing = await getWatchRuleById(id, patrolScope.userId, patrolScope.instanceId);
        if (!existing) return finish(fail(message.type, message.requestId, "RULE_PATROL_RULE_NOT_FOUND", String(id)));
        if (existing.ruleType !== ruleType) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `规则类型不可变更: ${existing.ruleType}`));
      } else if (hasParamFields) {
        const existing = await getWatchRuleById(id, patrolScope.userId, patrolScope.instanceId);
        if (!existing) return finish(fail(message.type, message.requestId, "RULE_PATROL_RULE_NOT_FOUND", String(id)));
        ruleType = normalizePatrolRuleType(existing.ruleType);
        if (!ruleType) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `规则类型 ${existing.ruleType} 已退役，不能更新参数`));
      }
      if (ruleType && hasParamFields) update.params = buildPatrolRuleParams(ruleType, message.payload);
      if (message.payload?.enabled === true || message.payload?.enabled === false) update.enabled = message.payload.enabled;
      if (message.payload?.priority === "P0" || message.payload?.priority === "P1" || message.payload?.priority === "P2") {
        update.notification = { priority: message.payload.priority, push: true };
      }
      if (Object.keys(update).length === 0) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "nothing to update"));
      try {
        const rule = await updateWatchRule(id, update, patrolScope.userId, patrolScope.instanceId);
        await recordSandboxAudit({
          context: { userId: patrolScope.userId, projectId: patrolScope.projectId, instanceId: patrolScope.instanceId, role: "user", channel: "dashboard", permissions: [] },
          operation: "rule_patrol.rules.update",
          resourceType: "watch_rule",
          resourceId: String(id),
          requestBody: update,
          resultSummary: `portal patrol page updated rule ${id}`,
          status: "success",
        }).catch(() => undefined);
        return finish(ok(message.type, message.requestId, { rule }));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return finish(fail(message.type, message.requestId, detail.includes("不存在") ? "RULE_PATROL_RULE_NOT_FOUND" : "RULE_PATROL_RULE_INVALID", detail));
      }
    }
    case TYPES.RULE_PATROL_RULES_DELETE: {
      const patrolScope = automationScope(scope);
      const id = Number(message.payload?.id);
      if (!Number.isInteger(id) || id <= 0) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "id is required"));
      const removed = await deleteWatchRule(id, patrolScope.userId, patrolScope.instanceId);
      if (!removed) return finish(fail(message.type, message.requestId, "RULE_PATROL_RULE_NOT_FOUND", String(id)));
      await recordSandboxAudit({
        context: { userId: patrolScope.userId, projectId: patrolScope.projectId, instanceId: patrolScope.instanceId, role: "user", channel: "dashboard", permissions: [] },
        operation: "rule_patrol.rules.delete",
        resourceType: "watch_rule",
        resourceId: String(id),
        resultSummary: `portal patrol page deleted rule ${id}`,
        status: "success",
      }).catch(() => undefined);
      return finish(ok(message.type, message.requestId, { removed: true }));
    }
    case TYPES.RULE_PATROL_RULES_DRY_RUN: {
      const patrolScope = automationScope(scope);
      const id = Number(message.payload?.id);
      if (!Number.isInteger(id) || id <= 0) return finish(fail(message.type, message.requestId, "INVALID_REQUEST", "id is required"));
      try {
        return finish(ok(message.type, message.requestId, await dryRunWatchRuleById(id, patrolScope.userId, patrolScope.instanceId)));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return finish(fail(message.type, message.requestId, detail.includes("不存在") ? "RULE_PATROL_RULE_NOT_FOUND" : "RULE_PATROL_DRY_RUN_FAILED", detail));
      }
    }
    default:
    return finish(fail(message.type, message.requestId, "INVALID_REQUEST", `unsupported command: ${message.type}`));
  }
}
