import { DEFAULT_PROJECT_ID, defaultInstanceIdForUser, normalizeUserId } from "../lib/user-context.js";
import { mutationResourceKeysForOperation } from "../services/mutation-resource-keys.js";
import { withResourceMutationLock } from "../services/resource-mutation-lock.js";
import { BacktestError } from "../services/backtest-errors.js";
import type { ServiceToolContext } from "./service-tools/context.js";
import { CONFIRMED_WRITE_OPERATIONS } from "./service-tools/confirmation.js";
import { audit, stringInput, redactUrlForAudit } from "./service-tools/common.js";
import { dispatchResearch } from "./service-tools/research.js";
import { dispatchHoldings } from "./service-tools/holdings.js";
import { dispatchConversation } from "./service-tools/conversation.js";
import { dispatchAssets } from "./service-tools/assets.js";
import { dispatchAutomation } from "./service-tools/automation.js";
import { dispatchConfirmations } from "./service-tools/confirmations.js";
import { dispatchPreferences } from "./service-tools/preferences.js";
import { dispatchReview } from "./service-tools/review.js";
import { dispatchSpreadsheet } from "./service-tools/spreadsheet.js";
import { dispatchWatchRules } from "./service-tools/watch-rules.js";
import { dispatchSkills } from "./service-tools/skills.js";
import { dispatchStrategy } from "./service-tools/strategy.js";
import { dispatchBacktest } from "./service-tools/backtest.js";
import { dispatchOperationRecords } from "./service-tools/operation-records.js";
export type { ServiceToolContext } from "./service-tools/context.js";
export { assertScheduledReviewTarget } from "./service-tools/context.js";

export function serviceToolContextFromEnv(env: NodeJS.ProcessEnv = process.env): ServiceToolContext {
  const userId = normalizeUserId(env.INVEST_AGENT_MCP_USER_ID);
  const instanceId = (env.INVEST_AGENT_MCP_INSTANCE_ID || defaultInstanceIdForUser(userId)).trim();
  const workspacePath = env.INVEST_AGENT_MCP_WORKSPACE_PATH?.trim() || undefined;
  const conversationId = env.INVEST_AGENT_MCP_CONVERSATION_ID?.trim() || undefined;
  const runId = env.INVEST_AGENT_MCP_RUN_ID?.trim() || undefined;
  const rawExpectedKind = env.INVEST_AGENT_MCP_EXPECTED_REVIEW_KIND?.trim();
  const expectedReviewKind = rawExpectedKind === "daily" || rawExpectedKind === "weekly" || rawExpectedKind === "monthly"
    ? rawExpectedKind
    : undefined;
  const expectedReviewKey = env.INVEST_AGENT_MCP_EXPECTED_REVIEW_KEY?.trim() || undefined;
  return {
    userId,
    instanceId,
    workspacePath,
    projectId: DEFAULT_PROJECT_ID,
    conversationId,
    runId,
    expectedReviewKind,
    expectedReviewKey,
  };
}

export async function callServiceTool(
  name: string,
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext
): Promise<unknown> {
  try {
    const resourceKeys = [
      ...mutationResourceKeysForOperation(name, input),
      ...directAutomationResourceKeys(name, input),
      ...directSkillResourceKeys(name, input),
    ];
    return resourceKeys.length > 0
      ? await withResourceMutationLock(context, resourceKeys, () => dispatchServiceTool(name, input, context))
      : await dispatchServiceTool(name, input, context);
  } catch (error) {
    if (CONFIRMED_WRITE_OPERATIONS.has(name) || DIRECT_AUTOMATION_OPERATIONS.has(name) || name === "confirmations.request" || name === "reviews.save" || name === "artifacts.publish" || name === "research.web_search" || name === "research.web_read" || name.startsWith("assets.") || name.startsWith("skill.") || name.startsWith("backtest.") || name.startsWith("operation.") || name.startsWith("review.")) {
      await audit(context, {
        operation: name,
        resourceType: "service_tool",
        resourceId: name === "research.web_read"
          ? redactUrlForAudit(stringInput(input?.url))
          : stringInput(input?.step ?? input?.stockCode ?? input?.code),
        requestBody: name === "research.web_read"
          ? { url: redactUrlForAudit(stringInput(input?.url)), maxCharacters: input?.maxCharacters }
          : input,
        resultSummary: error instanceof Error ? error.message : String(error),
        status: "error",
      }).catch(() => undefined);
    }
    // 回测/操盘记录的业务错误带固定错误码：写进消息开头，模型与日志都能看到（不只是 error.code）
    if (error instanceof BacktestError) throw new Error(`${error.code}: ${error.message}`);
    throw error;
  }
}

function directAutomationResourceKeys(name: string, input: Record<string, unknown> | undefined): string[] {
  if (name === "assets.list" || name === "automation.list" || name === "automation.get") return [];
  if (name === "automation.create") {
    const taskId = stringInput(input?.taskId);
    return [taskId ? `automation-task:${taskId}` : "automation-task:create"];
  }
  if (name === "automation.update" || name === "automation.activate" || name === "automation.pause") {
    const taskId = stringInput(input?.taskId);
    return [taskId ? `automation-task:${taskId}` : "automation-task:invalid"];
  }
  if (name === "automation.delete") {
    const taskId = stringInput(input?.taskId);
    return [taskId ? `automation-task:${taskId}` : "automation-delete:invalid"];
  }
  return [];
}
/** Agent Space 技能写操作按 skillId 串行化（安装/启停/卸载/编辑互斥同技能）。 */
function directSkillResourceKeys(name: string, input: Record<string, unknown> | undefined): string[] {
  if (name === "skill.install" || name === "skill.set_enabled" || name === "skill.uninstall" || name === "skill.edit") {
    const skillId = stringInput(input?.skillId);
    return [skillId ? `agent-skill:${skillId}` : "agent-skill:invalid"];
  }
  return [];
}

async function dispatchServiceTool(
  name: string,
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext
): Promise<unknown> {
    switch (name.split(".")[0]) {
    case "file":
      return dispatchResearch(name, input, context);
    case "research":
      return dispatchResearch(name, input, context);
    case "portfolio":
      return dispatchHoldings(name, input, context);
    case "watchlist":
      return dispatchHoldings(name, input, context);
    case "plans":
      return dispatchHoldings(name, input, context);
    case "conversation":
      return dispatchConversation(name, input, context);
    case "assets":
      return dispatchAssets(name, input, context);
    case "automation":
      return dispatchAutomation(name, input, context);
    case "confirmations":
      return dispatchConfirmations(name, input, context);
    case "preferences":
      return dispatchPreferences(name, input, context);
    case "reviews":
      return dispatchReview(name, input, context);
    case "artifacts":
      return dispatchConfirmations(name, input, context);
    case "spreadsheet":
      return dispatchSpreadsheet(name, input, context);
    case "watch_rules":
      return dispatchWatchRules(name, input, context);
    case "skill":
      return dispatchSkills(name, input, context);
    case "strategy":
      return dispatchStrategy(name, input, context);
    case "backtest":
      return dispatchBacktest(name, input, context);
    case "review":
      return dispatchReview(name, input, context);
    case "operation":
      return dispatchOperationRecords(name, input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}

const DIRECT_AUTOMATION_OPERATIONS = new Set([
  "assets.list",
  "automation.list",
  "automation.get",
  "automation.create",
  "automation.update",
  "automation.activate",
  "automation.pause",
]);
