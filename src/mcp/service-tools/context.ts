import { mkdir, realpath } from "node:fs/promises";
import { sqlite } from "../../db/index.js";
import { resolveProjectStorageRoot } from "../../services/project-storage-root.js";
import { DEFAULT_PROJECT_ID, type UserContext } from "../../lib/user-context.js";
import { type BacktestRuntimeContext } from "../../services/backtest-protocols.js";

export interface ServiceToolContext {
  userId: string;
  instanceId: string;
  workspacePath?: string;
  taskType?: string;
  projectId?: string;
  conversationId?: string;
  /** 消息渠道（微信/网页等）。in-process Mastra 路径由 UserContext 直接透传。 */
  channel?: UserContext["channel"];
  runId?: string;
  taskId?: string;
  /** Agent-trace correlation key (runtime message id) for audit linkage. */
  traceId?: string;
  /** 交互轮取消信号：只中断工具内等待，不取消已提交的后台任务。 */
  abortSignal?: AbortSignal;
  expectedReviewKind?: "daily" | "weekly" | "monthly";
  expectedReviewKey?: string;
  /** 完整回测的 provenance 来源：本轮实际执行工具调用的模型与 run-basis（装配模式）。
   *  由运行时注入；服务端据此给冻结的协议与判断盖章，模型自报的 provenance 一律不采纳。 */
  actualModel?: string;
  modelSource?: string;
  runBasisKey?: string;
}

export function assertScheduledReviewTarget(
  context: ServiceToolContext,
  kind: "daily" | "weekly" | "monthly",
  requestedKey: string,
): void {
  if (!context.expectedReviewKind || !context.expectedReviewKey) {
    throw new Error("scheduled reviews.save missing service-enforced publication target");
  }
  if (kind !== context.expectedReviewKind || requestedKey !== context.expectedReviewKey) {
    throw new Error(
      `scheduled reviews.save target mismatch: expected ${context.expectedReviewKind}/${context.expectedReviewKey}, got ${kind}/${requestedKey}`,
    );
  }
}
export /** Automation runs stage their bound inputs before the agent starts;
 * conversations have no such staging pass, so spreadsheet tools fall back to
 * the user's registered project root (the same root deliveries/ lives under).
 * This is what lets a conversation load a saved workbook, edit it through
 * spreadsheet.transform, and commit a new version of the same asset. */
async function serviceWorkspaceBase(context: ServiceToolContext): Promise<string> {
  if (context.workspacePath) return realpath(context.workspacePath);
  const root = await resolveProjectStorageRoot({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  });
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export function automationToolScope(context: ServiceToolContext) {
  return {
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  };
}
export /** 对话 Agent 技能工具共享的 scope / 授权上下文（与 Portal connector 同形状）。 */

function skillToolScope(context: ServiceToolContext) {
  return {
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  };
}
export /** 只允许 user 域：存在性 + domain + 墓碑判定（不校验 scope 归属，跨 scope 由服务层拒绝）；
 * status='deleted' 的技能所有操作一律拒绝。 */
function userDomainSkillRow(skillId: string): { domain: string; status: string } | undefined {
  return sqlite
    .prepare("SELECT domain, status FROM agent_space_skills WHERE skill_id=?")
    .get(skillId) as { domain: string; status: string } | undefined;
}
export /** user 域且未墓碑才可由对话 Agent 操作。 */

function isAgentManageableSkill(row: { domain: string; status: string } | undefined): boolean {
  return row !== undefined && row.domain === "user" && row.status !== "deleted";
}

export function assetScope(context: ServiceToolContext) {
  return { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId };
}

export function backtestScope(context: ServiceToolContext): BacktestRuntimeContext {
  return { ...context, projectId: context.projectId || DEFAULT_PROJECT_ID } as BacktestRuntimeContext;
}
