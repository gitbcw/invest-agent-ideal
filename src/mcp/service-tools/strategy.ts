import { createStrategy, editStrategy, listStrategies, readStrategyContent, renameStrategy, setPrimaryStrategy } from "../../services/agent-space/strategy-actions.js";
import type { ServiceToolContext } from "./context.js";
import { skillToolScope } from "./context.js";
import { prepareBoundConfirmation } from "./confirmation.js";
import { audit, stringInput } from "./common.js";

/** 策略工具的 scope（与技能工具同形状）。 */
function strategyScope(context: ServiceToolContext) {
  return skillToolScope(context);
}

export async function dispatchStrategy(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "strategy.list": {
      const items = listStrategies(strategyScope(context));
      // 投资框架不是策略：计数与陈述只算 strategies，frameworks 仅供完整呈现。
      const frameworks = items.filter((item) => item.kind === "framework");
      const strategies = items.filter((item) => item.kind !== "framework");
      const primary = strategies.find((item) => item.isPrimary) ?? null;
      await audit(context, {
        operation: name,
        resourceType: "agent_space_method",
        requestBody: {},
        resultSummary: `listed ${strategies.length} strategies + ${frameworks.length} framework entries (primary: ${primary?.name ?? "none"})`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        strategies,
        frameworks,
        primary,
        note: `用户有 ${strategies.length} 条策略${primary ? `，主策略为「${primary.name}」（常驻生效）` : "（当前无主策略）"}；另有 ${frameworks.length} 项投资框架（整体常驻的方法论体系，不属于策略，不要计入策略数量）`,
      };
    }
    case "strategy.create": {
      if (!context.conversationId) {
        return { ok: false, error: "STRATEGY_CREATE_REQUIRES_CONVERSATION", message: "创建策略只能发生在用户对话中（内容须为用户已确认的）。" };
      }
      const strategyName = stringInput(input?.name) ?? "";
      const text = stringInput(input?.text) ?? "";
      if (!strategyName.trim() || !text.trim()) throw new Error("name and non-empty text are required");
      const created = await createStrategy({
        scope: strategyScope(context),
        name: strategyName,
        text,
        actor: `agent:${context.userId}`,
        idempotencyKey: `agent:strategy-create:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_method",
        resourceId: created.strategy.strategyId,
        requestBody: { name: strategyName },
        resultSummary: `created strategy "${strategyName}"${created.becamePrimary ? " (primary)" : ""}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        strategy: created.strategy,
        note: created.becamePrimary
          ? "已保存并设为主策略：规则即日起每轮常驻生效。"
          : "已保存为策略（非主策略）。主策略未变；用户要求切换时走 strategy.set_primary 确认流。",
      };
    }
    case "strategy.edit": {
      const strategyId = stringInput(input?.strategyId) ?? "";
      const text = stringInput(input?.text) ?? "";
      const newName = stringInput(input?.name) ?? "";
      if (!strategyId) throw new Error("strategyId is required");
      if (!text.trim() && !newName.trim()) throw new Error("provide new text and/or a new name");
      if (newName.trim()) {
        const renamed = renameStrategy({ scope: strategyScope(context), strategyId, name: newName, actor: `agent:${context.userId}` });
        if (!text.trim()) {
          await audit(context, {
            operation: name,
            resourceType: "agent_space_method",
            resourceId: strategyId,
            requestBody: { strategyId, name: newName },
            resultSummary: `renamed strategy to "${renamed.name}"`,
          });
          return { ok: true, userId: context.userId, instanceId: context.instanceId, strategy: renamed, note: "策略已重命名；内容版本与绑定关系不变。" };
        }
      }
      const edited = await editStrategy({
        scope: strategyScope(context),
        strategyId,
        text,
        actor: `agent:${context.userId}`,
        idempotencyKey: `agent:strategy-edit:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_method",
        resourceId: strategyId,
        requestBody: { strategyId, ...(newName.trim() ? { name: newName } : {}) },
        resultSummary: `edited strategy "${edited.name}" (new adopted version${newName.trim() ? ", renamed" : ""})`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, strategy: edited };
    }
    case "strategy.read": {
      const strategyId = stringInput(input?.strategyId);
      if (!strategyId) throw new Error("strategyId is required");
      const read = await readStrategyContent({ scope: strategyScope(context), strategyId });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_method",
        resourceId: strategyId,
        requestBody: { strategyId },
        resultSummary: `read strategy "${read.name}" @ ${read.versionId}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, ...read };
    }
    case "strategy.set_primary": {
      const strategyId = stringInput(input?.strategyId);
      if (!strategyId) throw new Error("strategyId is required");
      const confirmation = await prepareBoundConfirmation(input, context, "strategy.set_primary");
      const boundStrategyId = stringInput(confirmation.payload.strategyId) || strategyId;
      const updated = setPrimaryStrategy({ scope: strategyScope(context), strategyId: boundStrategyId, actor: `agent:${context.userId}` });
      await confirmation.consume();
      await audit(context, {
        operation: name,
        resourceType: "agent_space_method",
        resourceId: boundStrategyId,
        requestBody: { strategyId: boundStrategyId },
        resultSummary: `switched primary strategy to "${updated.name}"`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, strategy: updated, note: "主策略已切换，下一轮起常驻生效。" };
    }
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
