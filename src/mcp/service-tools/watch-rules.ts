import { createWatchRule, deleteWatchRule, dryRunWatchRuleById, listWatchRuleCatalog, listWatchRules, updateWatchRule, validateWatchRule } from "../../services/watch-rules.js";
import type { ServiceToolContext } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, normalizeWatchRuleIds } from "./common.js";

function requirePositiveInteger(value: unknown, label: string) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(numberValue) || numberValue <= 0) throw new Error(`${label} must be a positive integer`);
  return numberValue;
}

export async function dispatchWatchRules(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "watch_rules.catalog":
      return { ok: true, userId: context.userId, instanceId: context.instanceId, items: listWatchRuleCatalog() };
    case "watch_rules.list":
      return { ok: true, userId: context.userId, instanceId: context.instanceId, items: await listWatchRules(context.userId, context.instanceId) };
    case "watch_rules.validate": {
      const validation = await validateWatchRule({
        ...input,
        userId: context.userId,
        instanceId: context.instanceId,
      });
      return { ok: validation.ok, userId: context.userId, instanceId: context.instanceId, validation, errors: validation.errors };
    }
    case "watch_rules.create": {
      const confirmation = await prepareBoundConfirmation(input, context, "watch_rules.create");
      // 已确认草案的业务字段即创建入参；字段值由 createWatchRule → validateWatchRule 逐项校验。
      const draft = confirmation.payload as Record<string, unknown> & Parameters<typeof createWatchRule>[0];
      const rule = await createWatchRule({
        ...draft,
        userId: context.userId,
        instanceId: context.instanceId,
        source: { kind: "mcp_tool", actor: "workspace_codex" },
      });
      await confirmation.consume();
      await audit(context, {
        operation: "watch_rules.create",
        resourceType: "watch_rule",
        resourceId: String(rule.id),
        requestBody: input,
        resultSummary: `created ${rule.ruleType} ${rule.stockCode}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, rule };
    }
    case "watch_rules.dry_run": {
      const id = requirePositiveInteger(input?.id, "id");
      const result = await dryRunWatchRuleById(id, context.userId, context.instanceId);
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "watch_rules.update": {
      const confirmation = await prepareBoundConfirmation(input, context, "watch_rules.update");
      const id = requirePositiveInteger(confirmation.payload.id ?? input?.id, "id");
      const { id: _id, ...updates } = confirmation.payload;
      const rule = await updateWatchRule(id, {
        ...(updates as Record<string, unknown>),
        source: { kind: "mcp_tool", actor: "workspace_codex" },
      }, context.userId, context.instanceId);
      await confirmation.consume();
      await audit(context, {
        operation: "watch_rules.update",
        resourceType: "watch_rule",
        resourceId: String(rule.id),
        requestBody: input,
        resultSummary: `updated ${rule.ruleType} ${rule.stockCode}; enabled=${rule.enabled}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, rule };
    }
    case "watch_rules.delete": {
      // 2026-10-27：批量删除（单次 ≤20 条）与 Portal 巡检页同一 deleteWatchRule
      // 硬删语义；逐条确认会撞轮次上限，一次草案覆盖整批 id。
      const confirmation = await prepareBoundConfirmation(input, context, "watch_rules.delete");
      const ids = normalizeWatchRuleIds(confirmation.payload.ids ?? input?.ids);
      if (ids.length === 0) throw new Error("ids is required (non-empty, max 20)");
      const removed: number[] = [];
      const missing: number[] = [];
      for (const id of ids) {
        if (await deleteWatchRule(id, context.userId, context.instanceId)) removed.push(id);
        else missing.push(id);
      }
      await confirmation.consume();
      await audit(context, {
        operation: "watch_rules.delete",
        resourceType: "watch_rule",
        resourceId: context.instanceId,
        requestBody: input,
        resultSummary: `removed ${removed.join(",") || "-"}${missing.length ? `; missing ${missing.join(",")}` : ""}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, removedIds: removed, missingIds: missing };
    }
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
