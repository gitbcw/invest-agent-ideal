import type { AgentMessage, AgentResponse } from "./protocol.js";
import { textResponse } from "./protocol.js";
import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { logger } from "../lib/logger.js";
import { dedupeRepeatedCustomerText, isLikelyInternalAgentDraft, sanitizeCustomerText, sanitizeWeixinCustomerText } from "../lib/customer-output.js";
import { formatUnknownError } from "../lib/errors.js";
import { recordAgentTrace } from "../runtime/trace.js";
import { DEFAULT_USER_ID, defaultInstanceIdForUser } from "../lib/user-context.js";
import type { UserContext } from "../lib/user-context.js";
import { buildAgentPromptContext } from "./prompt-context-builder.js";
import { extractInlineSvgVisuals } from "../services/inline-visuals.js";
import { classifyTaskError } from "../services/task-execution.js";
import { OUTPUT_VOLUME_POLICY } from "./spreadsheet-output-policy.js";
import { createMastraToolMap, filterServiceToolsByGrant } from "../mastra/tools/mastra-tools.js";
import type { MastraToolContext } from "../mastra/tools/scope-guard.js";
import { classifyThinkingDepth, THINKING_DEPTH_MODELS, type ThinkingDepthDecision } from "../services/thinking-depth-router.js";
import { getMastraBindings } from "../mastra/bindings.js";
import { runMastraTurn } from "../mastra/run-turn.js";
import { isModelAttributableFailure, isModelDisabled, recordModelFeedback, resolveAutoModel } from "../services/model-health.js";
import { createRegisteredMastraWorkspace } from "../mastra/workspace-registry.js";
import { buildAgentSpaceTurnOptions, isAgentSpaceAssemblyModeEnabled } from "./agent-space-context.js";
import { resolveExternalMastraToolsets, withExternalToolCallObserver } from "../mastra/external-mcp.js";
import { createToolResultReadTool, TOOLRESULT_READ_TOOL_NAME, TOOLRESULT_SERVER_ID } from "../mastra/tool-result-offload.js";
import {
  applyInteractiveExternalToolDiscovery,
  applyInteractiveServiceToolDiscovery,
  automationToolDiscoveryEnabled,
  interactiveToolDiscoveryEnabled,
} from "../mastra/tool-discovery.js";
import { loadConversationHistory } from "../services/conversation-history.js";
import { isConversationWorkingStateEnabled } from "../services/conversation-working-state.js";
import { buildConversationCoherenceContext } from "../services/conversation-working-state-store.js";
import { buildAgentInstructions } from "./agent-instructions.js";
import { hasExecutionBudgetForFallback, resolveTurnExecutionBudget } from "./execution-budget.js";
import { hidePreparedMarketTools, preparePortfolioScreening, type ScreeningPreparationResult } from "./screening-preparation.js";
import { MastraUserPreferenceStore } from "../services/user-preferences.js";
import { readMastraPortfolioProjection } from "../lib/mastra-portfolio-backend.js";
import { readMastraTradingStrategies } from "../lib/mastra-strategy-library.js";
import { sqlite } from "../db/index.js";

async function hasAnyTypedScheduledTask(userContext: UserContext): Promise<boolean> {
  try {
    return Boolean(sqlite.prepare(
      "SELECT 1 AS one FROM automation_tasks WHERE user_id=? AND project_id=? AND instance_id=? AND task_type IS NOT NULL LIMIT 1",
    ).get(userContext.userId, userContext.projectId ?? "invest-agent", userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId)));
  } catch {
    return false;
  }
}

/**
 * R1 feedback (2026-08-15): initialization guidance for the web channel.
 * A user with no holdings, no watchlist and no strategy pack has not
 * finished initialization; each NEW conversation must open with
 * deterministic onboarding guidance instead of silently answering
 * portfolio-adjacent questions. Later turns stay guided through the
 * service notice injected into the prompt.
 */
export async function isInitializationUnfinished(userContext: UserContext): Promise<boolean> {
  try {
    const instanceId = userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId);
    const projectId = userContext.projectId ?? "invest-agent";
    const store = new MastraUserPreferenceStore(userContext.userId, instanceId, projectId);
    const state = await store.readOnboardingState();
    if (state?.completed_at) return false;
    if (await hasAnyTypedScheduledTask(userContext)) return false;
    const portfolio = readMastraPortfolioProjection(userContext.userId, instanceId) as
      | { holdings?: unknown[]; watchlist?: unknown[] }
      | null;
    const hasHoldings = Array.isArray(portfolio?.holdings) && portfolio!.holdings!.length > 0;
    const hasWatchlist = Array.isArray(portfolio?.watchlist) && portfolio!.watchlist!.length > 0;
    // 2026-10-08 两层模型：新策略域（framework/strategy 任一已采用）即视为
    // 已有策略；老策略库（历史用户）仍作为兼容判定。
    const strategies = readMastraTradingStrategies({ userId: userContext.userId, projectId, instanceId });
    const hasDomainStrategy = Boolean(sqlite.prepare(
      "SELECT 1 AS one FROM agent_space_methods WHERE user_id=? AND project_id=? AND instance_id=? AND status='active' AND current_version_id IS NOT NULL",
    ).get(userContext.userId, projectId, instanceId));
    return !hasHoldings && !hasWatchlist && strategies.length === 0 && !hasDomainStrategy;
  } catch {
    return false;
  }
}

/**
 * Soft initialization notice (R1 feedback round 2): the service only reports
 * state; the AGENT performs the guidance — answer the user's question
 * normally and remind about initialization in passing, without blocking.
 */
function buildInitializationNotice(): string {
  return [
    "",
    "【服务提示·初始化状态】当前用户尚未完成初始化：无持仓、无观察仓、无策略包。",
    "引导要求：正常回答用户的问题，不要拒绝或只输出引导；在回答中或结尾顺带、自然地提醒一次初始化，但注意话术面向普通用户：只说「可以直接在对话里粘贴持仓（每行：股票名称 + 6 位代码），我来帮你导入」，或「网页顶部有初始化入口，两分钟就能完成」——不要向用户提及 Portal、runtime、向导编号或任何内部系统名称。",
    "用户表示不需要、已了解或明确拒绝时，本轮起不再重复提醒；用户主动要开始导入时，使用 onboarding draft 工具带领导入。",
  ].join("\n");
}

const WEIXIN_DIRECT_AGENT_TIMEOUT_MS =
  resolvePositiveTimeoutMs("WEIXIN_DIRECT_AGENT_TIMEOUT_MS", 600_000);
// The Portal Relay keeps a small buffer beyond the total execution budget so
// the connector can persist the runtime's terminal response.
let portalDirectAgentTimeoutMs =
  resolvePositiveTimeoutMs("PORTAL_DIRECT_AGENT_TIMEOUT_MS", 600_000);
export const PORTAL_EXECUTION_BUDGET_MS =
  resolvePositiveTimeoutMs("PORTAL_EXECUTION_BUDGET_MS", 1_200_000);
try {
  validatePortalRuntimeTimeouts(portalDirectAgentTimeoutMs, PORTAL_EXECUTION_BUDGET_MS);
} catch (error) {
  // Older production environments may have equal timeout values. Keep the
  // strict validator for explicit callers, but fail closed at startup with a
  // bounded direct timeout instead of taking the whole runtime offline.
  // Preserve the configured total budget when legacy environments set the
  // direct timeout equal to it; the old 10-minute cap silently halved it.
  const safeDirectTimeoutMs = PORTAL_EXECUTION_BUDGET_MS - 1;
  if (safeDirectTimeoutMs <= 0) throw error;
  logger.warn(
    `Invalid Portal timeout configuration; using safe direct timeout ${safeDirectTimeoutMs}ms: ${formatUnknownError(error)}`,
  );
  portalDirectAgentTimeoutMs = safeDirectTimeoutMs;
  validatePortalRuntimeTimeouts(portalDirectAgentTimeoutMs, PORTAL_EXECUTION_BUDGET_MS);
}
export const PORTAL_DIRECT_AGENT_TIMEOUT_MS = portalDirectAgentTimeoutMs;
const AGENT_EVALUATION_CASE_TIMEOUT_MS = Number(process.env.AGENT_EVAL_CASE_TIMEOUT_MS) || 0;

export function validatePortalRuntimeTimeouts(directAgentTimeoutMs: number, executionBudgetMs: number): void {
  if (!Number.isInteger(directAgentTimeoutMs) || directAgentTimeoutMs <= 0) {
    throw new Error(`PORTAL_DIRECT_AGENT_TIMEOUT_MS must be a positive integer: ${directAgentTimeoutMs}`);
  }
  if (!Number.isInteger(executionBudgetMs) || executionBudgetMs <= 0) {
    throw new Error(`PORTAL_EXECUTION_BUDGET_MS must be a positive integer: ${executionBudgetMs}`);
  }
  if (directAgentTimeoutMs >= executionBudgetMs) {
    throw new Error(
      `PORTAL_DIRECT_AGENT_TIMEOUT_MS (${directAgentTimeoutMs}) must be less than PORTAL_EXECUTION_BUDGET_MS (${executionBudgetMs})`,
    );
  }
}

function resolvePositiveTimeoutMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer: ${raw}`);
  }
  return value;
}

// 与 generic-automation-runner 的 GENERIC_AUTOMATION_MAX_TOOL_CALLS 同步调整
//（2026-08-26：10 -> 30）。此处是硬顶：低于 runner 值会把任务预算压回去。
const INTERNAL_AUTOMATION_MAX_STEPS = 30;
// T-595 O2 强制收尾：观测到的去重工具调用达到 maxSteps−3（=27）即中止取数。
// 生产实证（2026-10-12~15）：EMPTY 主轮载荷全部 ≥30、成功主轮 ≤14，步数在
// 工具步耗尽后循环终止于无最终文本；提前 3 步收口由补交轮兜住（100% 能产出）。
const FORCE_FINAL_TOOL_CALL_RESERVE = 3;
// 2026-10-09：重交互轮（思考深度路由 depth=high）的步数上限。默认 20 会让
// 策略模拟/多标的报告类轮次撞顶空响应（web_hjtN… 217s 实证）。
const INTERACTIVE_HEAVY_MAX_STEPS = 32;
// 对应的轮次墙钟预算（ms）：heavy 轮 32 步在 600s 内经常跑不完。
const INTERACTIVE_HEAVY_TURN_TIMEOUT_MS = 900_000;
// 2026-08-27：480s → 570s（mgreplay 回放实测 glm-5.3-flash 三步 ~480s，最终
// JSON 步差 ~90s 被掐）。570 + 300 兜底 + 30 提交 = 900s 恰为 15 分钟租约；
// 兜底仅在 attempt 早期失败时发生，全时长 attempt 后无兜底属预期。
// 2026-09-05：570s → 840s（T-462）。mg 持仓复盘成功日实测 440/452/543/580s
// 逐日爬升，9-3 已贴线、9-4 打满 570s 被 MASTRA_TURN_TIMEOUT 杀（无部分写入）。
// 840 + 300 兜底 + 30 提交 = 1170s ≤ 20 分钟租约（DEFAULT_AUTOMATION_RUN_LEASE_MS
// 已同步 15→20 分钟；与 generic-automation-runner 常量必须同步调整）。
const INTERNAL_AUTOMATION_ATTEMPT_TIMEOUT_MS = 840_000;
const INTERNAL_AUTOMATION_FALLBACK_RESERVE_MS = 300_000;
// 共创期不设限观测开关（owner 2026-08-27）：AUTOMATION_UNLIMITED=1 仅注入
// 回放/评测进程环境，不进任何生产 .env。开启后 attempt/步数放宽到观测级
//（步数 50 对齐 run-turn 守卫上限），租约由 AUTOMATION_TASK_LEASE_MS 同步放大。
function internalAutomationCeilings(): { maxSteps: number; attemptTimeoutMs: number } {
  return process.env.AUTOMATION_UNLIMITED === "1"
    ? { maxSteps: 50, attemptTimeoutMs: 3_600_000 }
    : { maxSteps: INTERNAL_AUTOMATION_MAX_STEPS, attemptTimeoutMs: INTERNAL_AUTOMATION_ATTEMPT_TIMEOUT_MS };
}

/** Service-owned limits for generic automation ACP turns. */
export function resolveInternalAutomationBudget(input: {
  channel: string;
  taskType?: string;
  maxToolCalls?: unknown;
  attemptTimeoutMs?: unknown;
  fallbackMinRemainingMs?: unknown;
}): { enabled: boolean; maxSteps: number; attemptTimeoutMs?: number; fallbackMinRemainingMs: number } {
  const enabled = input.channel === "automation" && input.taskType === "automation-execution";
  if (!enabled) return { enabled: false, maxSteps: 20, fallbackMinRemainingMs: 120_000 };
  const ceilings = internalAutomationCeilings();
  const requestedMaxSteps = typeof input.maxToolCalls === "number" && Number.isFinite(input.maxToolCalls)
    ? Math.floor(input.maxToolCalls)
    : ceilings.maxSteps;
  const requestedAttemptTimeout = typeof input.attemptTimeoutMs === "number" && Number.isFinite(input.attemptTimeoutMs)
    ? Math.floor(input.attemptTimeoutMs)
    : ceilings.attemptTimeoutMs;
  const requestedReserve = typeof input.fallbackMinRemainingMs === "number" && Number.isFinite(input.fallbackMinRemainingMs)
    ? Math.floor(input.fallbackMinRemainingMs)
    : INTERNAL_AUTOMATION_FALLBACK_RESERVE_MS;
  return {
    enabled: true,
    maxSteps: Math.min(ceilings.maxSteps, Math.max(1, requestedMaxSteps)),
    attemptTimeoutMs: Math.min(ceilings.attemptTimeoutMs, Math.max(1, requestedAttemptTimeout)),
    fallbackMinRemainingMs: Math.max(1, requestedReserve),
  };
}

export interface RuntimeAgent {
  agentId: string;
  agentName: string;
  capabilities: string[];
  handleMessage(message: AgentMessage): Promise<AgentResponse>;
}

export function createRuntimeAgent(): RuntimeAgent {
  return {
    agentId: process.env.AGENT_ID || "invest-agent",
    agentName: process.env.AGENT_NAME || "投资选股助手",
    capabilities: [
      "chat",
      "portfolio",
      "watchlist",
      "screening",
      "alert",
      "review",
      "market_data",
      "stock_plan",
    ],

    async handleMessage(message: AgentMessage): Promise<AgentResponse> {
      const text = message.content.text;
      if (!text) {
        return textResponse("请发送文字消息");
      }

      logger.info(`Agent 主链路收到消息: ${text.slice(0, 100)}`);
      const startedAt = Date.now();
      const conversationId = String(
        message.context?.conversationId || message.from || "invest-agent"
      );
      const channel = String(message.context?.channel || "unknown");
      const userId = String(message.context?.userId || DEFAULT_USER_ID);
      const mode = "chat";
      const cancelSignal = message.context?._cancelSignal instanceof AbortSignal
        ? message.context._cancelSignal
        : undefined;
      // D25/W1: per-turn model selection. Explicit model locks in; empty or
      // "auto" routes through the health-gated auto chain.
      const requestedModelRaw = typeof message.context?.model === "string" && message.context.model.trim()
        ? message.context.model.trim()
        : undefined;
      // 生产临时禁用模型即使客户端绕过选择器显式传入，也必须回落自动链。
      const requestedModel = isModelDisabled(requestedModelRaw) ? undefined : requestedModelRaw;
      const hasImageTurn = Array.isArray(message.context?.attachments)
        && message.context.attachments.some((item) => {
          const record = item as Record<string, unknown> | null;
          const mime = typeof record?.mimeType === "string" ? record.mimeType : typeof record?.type === "string" ? record.type : "";
          return mime.startsWith("image/");
        });
      const autoRoute = !requestedModel || requestedModel === "auto"
        ? resolveAutoModel({ hasImage: hasImageTurn })
        : undefined;
      let selectedModel = requestedModel && requestedModel !== "auto" ? requestedModel : autoRoute?.model;
      const modelSource = requestedModel && requestedModel !== "auto" ? "user-selection" : "auto";
      // T-327 取证：catch 里拿不到 try 内的 const，提前挂一个可写的引用。
      let promptTextForTrace: string | undefined;
      // 思考深度路由决策要同时落成功/失败轨迹：声明提升到 try 外。
      let thinkingRouter: ThinkingDepthDecision | undefined;
      // 2026-11-05 坏证据去重：轮内兜底 catch 已对失败 attempt 记过模型反馈时置
      // true，外层 trace 落库不再重复记——一次失败最多一条坏证据（此前同一失败
      // 被两处各记一次，单次故障即凑满 consecutiveBad=2 直接触发降级）。
      let modelFeedbackRecordedForTurn = false;

      try {
        if (cancelSignal?.aborted) throw new Error("TASK_CANCELLED");
        const userChannel: UserContext["channel"] =
          channel === "weixin-mobile" || channel === "dashboard" || channel === "api" || channel === "web" || channel === "qq" ? channel : "api";
        const userContext: UserContext = {
          userId,
          projectId: message.context?.projectId ? String(message.context.projectId) : undefined,
          instanceId: message.context?.instanceId ? String(message.context.instanceId) : undefined,
          instanceExpansionPath: message.context?.instanceExpansionPath ? String(message.context.instanceExpansionPath) : undefined,
          workspacePath: message.context?.workspacePath ? String(message.context.workspacePath) : undefined,
          taskType: message.context?.taskType ? String(message.context.taskType) : undefined,
          expectedReviewKind: message.context?.expectedReviewKind === "daily"
            || message.context?.expectedReviewKind === "weekly"
            || message.context?.expectedReviewKind === "monthly"
            ? message.context.expectedReviewKind
            : undefined,
          expectedReviewKey: message.context?.expectedReviewKey ? String(message.context.expectedReviewKey) : undefined,
          mcpAllowedTools: Array.isArray(message.context?.mcpAllowedTools)
            ? message.context.mcpAllowedTools.filter((item): item is string => typeof item === "string")
            : undefined,
          channel: userChannel,
          conversationId,
        };

        // 共创期思考深度路由（owner 2026-08-27，同日扩展三档+自动化轮）：
        // 交互轮落点 glm-5.3-flash 时由裁判模型（glm-flash low）按交互规则集判
        // low/high/max，非 low 换网关深度别名。自动化轮由 runner 用任务指令预判
        // 并经 context._thinkingDepthHint 传入（指令稳定但规则集会进化，故每轮
        // 重判）。规则迭代 = 修订规则集文档 + 部署，不写代码分支。
        // T-396 修复（2026-08-28）：channel="automation" 的 userChannel 兜底是
        // "api"，会落进下面的交互裁判分支，用交互规则集对执行文本二次裁判并
        // 覆盖 runner 判定——8-27 实盘翻转（同一持仓复盘任务 low/high/low/high）
        // 全部发生在这一层，runner 层判定与确定性守卫从未生效（hint 分支不可达）。
        // 修复：automation 消息只认 runner hint，不再进交互裁判。
        if (channel !== "automation"
          && selectedModel === "glm-5.3-flash"
          && (userChannel === "web" || userChannel === "weixin-mobile" || userChannel === "dashboard" || userChannel === "api" || userChannel === "qq")) {
          thinkingRouter = await classifyThinkingDepth({ text });
          if (thinkingRouter.depth !== "low") selectedModel = THINKING_DEPTH_MODELS[thinkingRouter.depth];
          logger.info(`思考深度路由 user=${userId} depth=${thinkingRouter.depth} reason=${thinkingRouter.reason}`);
        } else if (channel === "automation" && selectedModel === "glm-5.3-flash") {
          const hint = message.context?._thinkingDepthHint as { depth?: unknown; reason?: unknown } | undefined;
          // max 已裁撤（2026-08-28）：旧 hint 残值 max 降档到 high。
          if (hint && (hint.depth === "high" || hint.depth === "max" || hint.depth === "low")) {
            const depth = hint.depth === "max" ? "high" : hint.depth;
            const hintDecision: ThinkingDepthDecision = { depth, reason: hint.depth === "max" ? "max-collapsed-high" : (typeof hint.reason === "string" ? hint.reason.slice(0, 60) : "runner-hint") };
            thinkingRouter = hintDecision;
            if (hintDecision.depth !== "low") selectedModel = THINKING_DEPTH_MODELS[hintDecision.depth];
            logger.info(`思考深度路由(automation) task=${String(message.context?.taskId ?? "")} depth=${hintDecision.depth} reason=${hintDecision.reason}`);
          }
        }

        // O1: WeChat is not an onboarding channel. Users who have not finished
        // Portal initialization get light guidance instead of a full turn.
        if (userChannel === "weixin-mobile") {
          try {
            const store = new MastraUserPreferenceStore(userContext.userId, userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId), userContext.projectId ?? "invest-agent");
            const state = await store.readOnboardingState();
            const hasTypedTasks = await hasAnyTypedScheduledTask(userContext);
            if (!state?.completed_at && !hasTypedTasks) {
              return textResponse("欢迎！我已就绪。为了给你配置持仓、策略和复盘节奏，请先在电脑端登录 Portal 完成初始化（约 2 分钟），完成后我们就可以直接在这里对话了。");
            }
          } catch {
            // Preference read failures must not block the WeChat message path.
          }
        }
        const promptContext = await buildAgentPromptContext({
          userText: buildChannelForwardPrompt(text, message.context?.attachments)
            + (await isInitializationUnfinished(userContext) ? buildInitializationNotice() : ""),
          userContext,
          includeContextPacket: false,
        });
        let preparedPromptText = promptContext.promptText;
        promptTextForTrace = preparedPromptText;
        // Multi-turn context: the authoritative conversation_messages rows for
        // this conversation, minus the already-persisted current turn. The
        // adapter appends the live user message itself.
        const turnRequestId = typeof message.context?.requestId === "string" ? message.context.requestId : undefined;
        const recentHistory = loadConversationHistory({
          conversationId,
          excludeRequestId: turnRequestId ?? message.id,
          excludeCurrentText: text,
        });
        const coherenceInstanceId = userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId);
        const coherenceContext: {
          status: string;
          text?: string;
          checkpointMessageId?: string;
        } = isConversationWorkingStateEnabled(coherenceInstanceId)
          ? buildConversationCoherenceContext({
              conversationId,
              scope: {
                userId: userContext.userId,
                projectId: userContext.projectId ?? "invest-agent",
                instanceId: coherenceInstanceId,
              },
              userText: text,
              excludeRequestId: turnRequestId ?? message.id,
            })
          : { status: "disabled" as const };
        const history = coherenceContext.text
          // This context is derived from user-controlled conversation text. It
          // must stay at user priority and never be promoted into system instructions.
          ? [{ role: "user" as const, content: coherenceContext.text }, ...recentHistory]
          : recentHistory;
        // 工具上下文整轮保持同一引用：装配模式算出 run-basis、每次模型尝试前回填
        // actualModel，供完整回测给冻结的协议与判断盖 provenance（服务端不采信模型自报）。
        const toolContext: MastraToolContext = {
          ...userContext,
          instanceId: userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId),
          // Explicit turn correlation so service-tool audits link to the trace
          // without time-proximity guessing (WP3 diagnostic chain).
          traceId: message.id,
          runId: typeof message.context?.runId === "string" ? message.context.runId : undefined,
          taskId: typeof message.context?.taskId === "string" ? message.context.taskId : undefined,
        };
        const mastraTools = await createMastraToolMap(toolContext);
        const workspaceScope = {
          userId: userContext.userId,
          projectId: userContext.projectId ?? "invest-agent",
          instanceId: userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId),
        };
        // 授权即清单：带 mcpAllowedTools 的轮次（通用自动化）只下发授权的服务
        // 工具 schema（2026-08-27 glm 卡死定性：90 工具/38.7k 输入 → 思考型
        // 模型每步思考超时）。外部 MCP 数据面与 workspace/skill 不在此裁剪。
        // T-400 两段式发现（2026-08-28）：无授权的交互轮改走「常驻核心 + 目录 +
        // 调度壳」（docs/tool-injection-strategy.md），INTERACTIVE_TOOL_DISCOVERY=off
        // 可一键回退全量。
        const interactiveDiscovery = interactiveToolDiscoveryEnabled()
          && !(userContext.mcpAllowedTools && userContext.mcpAllowedTools.length > 0)
          && channel !== "automation";
        // T-401 自动化外部轨（owner 2026-08-28 裁决）：automation 轮服务轨仍走
        // 授权即清单（白名单已最小），但外部 MCP 全量 schema（~40 工具 ≈9-10k
        // token，占盯盘轮基准输入 15.3k 的六成，terra 重负载首字超时的主因）
        // 收敛为「top5 常驻 + 目录 + 调度壳」。AUTOMATION_TOOL_DISCOVERY=off
        // 一键回退全量；服务轨与交互轮开关互不影响。
        const automationExternalDiscovery = channel === "automation" && automationToolDiscoveryEnabled();
        const grantedServiceTools = interactiveDiscovery
          ? await applyInteractiveServiceToolDiscovery(mastraTools)
          : filterServiceToolsByGrant(mastraTools, userContext.mcpAllowedTools);
        // W4-R1：装配模式判定提前到 workspace 创建之前——装配 scope 的技能可见性
        // 只走注册表（装配注入 instructions），workspace 不得自动挂载 skills/
        // 目录；legacy scope 保持 skills 挂载（系统技能靠它到达模型）。
        const agentSpaceAssemblyMode = isAgentSpaceAssemblyModeEnabled(userContext.userId);
        // This returns undefined unless a service-owned bootstrap explicitly
        // registered an isolated project root for the authenticated scope.
        const scopedWorkspace = await createRegisteredMastraWorkspace({
          scope: workspaceScope,
          bindings: await getMastraBindings(),
          autoLoadSkills: !agentSpaceAssemblyMode,
          // 2026-10-10 裁决（与技能同方向）：装配模式下关闭工作区路径写入，
          // 文件读写以资产库（user_assets / assets.* 工具）为唯一权威面。
          fileWrites: !agentSpaceAssemblyMode,
        });
        const externalMcp = await resolveExternalMastraToolsets("interactive");
        const observedToolsets = withExternalToolCallObserver(externalMcp.toolsets, {
          userId,
          projectId: userContext.projectId ?? "invest-agent",
          instanceId: userContext.instanceId ?? defaultInstanceIdForUser(userId),
          conversationId,
          runId: turnRequestId ?? message.id,
        });
        // 工具结果分片读取（2026-10-09 预览+引用）：观察者层把超预算外部结果
        // 改写为「预览 + result_ref」并暂存全量；本合成组给模型一个常驻的
        // 分片读取工具，scope 与观察者同口径闭包绑定（跨会话不可读）。
        try {
          observedToolsets[TOOLRESULT_SERVER_ID] = {
            [TOOLRESULT_READ_TOOL_NAME]: await createToolResultReadTool({
              userId,
              projectId: userContext.projectId ?? "invest-agent",
              instanceId: userContext.instanceId ?? defaultInstanceIdForUser(userId),
              conversationId,
            }),
          };
        } catch (error) {
          logger.warn(`toolresult.read 挂载失败，本轮降级为仅预览: ${formatUnknownError(error)}`);
        }
        // Full-scope screening gets a deterministic, read-only data-preparation
        // pass before the Agent reasons. The Agent keeps ownership of judgment;
        // this only prevents repeated per-symbol exploration and separates ETFs.
        let preparedScreening: ScreeningPreparationResult = { enabled: false, prompt: "", stockCodes: [], etfCodes: [], toolCalls: [] };
        if (channel !== "automation") {
          try {
            const projection = readMastraPortfolioProjection(
              userContext.userId,
              userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId),
            );
            const preparation = await preparePortfolioScreening({
              userText: text,
              userContext,
              projection,
              externalToolsets: observedToolsets,
            });
            if (preparation.enabled) {
              preparedScreening = preparation;
              preparedPromptText = `${preparedPromptText}\n\n${preparation.prompt}`;
              promptTextForTrace = preparedPromptText;
              logger.info(
                `筛选数据准备完成 conversation=${conversationId} stocks=${preparation.stockCodes.length} etfs=${preparation.etfCodes.length} tools=${preparation.toolCalls.join(",") || "none"}`,
              );
            }
          } catch (error) {
            // Preparation is an optimization, not a correctness boundary. If
            // it fails, keep the ordinary Agent path and let it disclose gaps.
            logger.warn(`筛选数据准备失败，回退 Agent 自主路径: ${formatUnknownError(error)}`);
          }
        }
        const preparedObservedToolsets = hidePreparedMarketTools(observedToolsets, preparedScreening);
        // T-400：两段式外部轨——壳必须 delegate 到 observer 包装后的对象（审计
        // 继承），所以重组发生在 observer 之后。T-401：automation 通道外部轨
        // 同走两段式（服务轨仍走白名单，见上）。
        const publicToolsets = interactiveDiscovery || automationExternalDiscovery
          ? await applyInteractiveExternalToolDiscovery(preparedObservedToolsets)
          : preparedObservedToolsets;
        try {
          // Generic automation runs carry service-owned internal budget hints.
          // They are intentionally ignored for interactive/API messages and
          // capped here so a prompt cannot raise the runtime ceiling.
          const automationBudget = resolveInternalAutomationBudget({
            channel,
            taskType: userContext.taskType,
            maxToolCalls: message.context?._automationMaxToolCalls,
            attemptTimeoutMs: message.context?._attemptTimeoutMs,
            fallbackMinRemainingMs: message.context?._fallbackMinRemainingMs,
          });
          const genericAutomationExecution = automationBudget.enabled;
          // 2026-10-09：重交互任务步数放宽——多标的行情、策略模拟出报告这类
          // 轮次（思考深度路由判 high）此前 20 步频繁撞顶：流终止无最终回复，
          // 空响应兜底再把英文工作叙述当回复送出。high 轮放宽到 32；low 与
          // 自动化预算不变。上限仍在 run-turn 的 50 硬顶内。
          const interactiveHeavy = !genericAutomationExecution && thinkingRouter?.depth === "high";
          const maxSteps = genericAutomationExecution
            ? automationBudget.maxSteps
            : interactiveHeavy ? INTERACTIVE_HEAVY_MAX_STEPS : automationBudget.maxSteps;
          const inlineImages = await loadImageAttachmentParts(message.context?.attachments, userContext.workspacePath);
          const executionDeadlineMs = typeof message.context?._executionDeadlineAt === "string"
            ? Date.parse(message.context._executionDeadlineAt)
            : Number.NaN;
          const channelTimeoutMs = userChannel === "weixin-mobile"
            ? WEIXIN_DIRECT_AGENT_TIMEOUT_MS
            : userChannel === "web"
              ? PORTAL_DIRECT_AGENT_TIMEOUT_MS
              : AGENT_EVALUATION_CASE_TIMEOUT_MS > 0 ? AGENT_EVALUATION_CASE_TIMEOUT_MS : undefined;
          // 2026-10-09：重交互轮（depth=high）步数放宽到 32 后，600s 通道超时
          // 成为下一堵墙（策略模拟 20 日报告 602s 被掐）。heavy 轮放宽数到
          // 900s；relay 侧 20min 预算仍留足余量。
          const effectiveChannelTimeoutMs = interactiveHeavy && channelTimeoutMs && channelTimeoutMs < INTERACTIVE_HEAVY_TURN_TIMEOUT_MS
            ? INTERACTIVE_HEAVY_TURN_TIMEOUT_MS
            : channelTimeoutMs;
          const initialBudget = resolveTurnExecutionBudget({
            executionDeadlineMs,
            configuredTimeoutMs: genericAutomationExecution ? automationBudget.attemptTimeoutMs : effectiveChannelTimeoutMs,
            firstTokenTimeoutMs: Number(process.env.MASTRA_AUTO_FIRST_TOKEN_TIMEOUT_MS ?? 45_000),
          });
          if (initialBudget.expired) throw new Error("TASK_CANCELLED: execution deadline exceeded");
          const turnParams = {
            conversationId,
            text: preparedPromptText,
            messageId: message.id,
            history,
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(inlineImages.length > 0 ? { images: inlineImages } : {}),
            timeoutMs: initialBudget.timeoutMs,
            userContext,
            requestContext: workspaceScope,
            toolsets: publicToolsets,
            signal: cancelSignal,
            maxSteps,
            // T-595 根因修复（O2，owner 2026-10-16 批准）：automation 预算轮在
            // 工具调用逼近步数预算时强制收尾（maxSteps−3），杜绝「数据层失败→
            // 重试螺旋→步数在工具步耗尽→无最终文本→EMPTY」。收集到的调用含
            // 触发那次本身，取证随错误带出，由 runner 的 -empty-repair 补交。
            ...(genericAutomationExecution ? { forceFinalToolCalls: Math.max(1, maxSteps - FORCE_FINAL_TOOL_CALL_RESERVE) } : {}),
            ...(message.context?._onProgress ? { onProgress: message.context._onProgress as import("./protocol.js").AgentTurnProgressCallback } : {}),
          } as Parameters<typeof runMastraTurn>[0];
          // W4-R1：Agent Space 装配模式（默认关闭，按 scope 显式启用）。
          // 启用后 instructions/tools 来自装配与固定版本内容，不回落默认技
          // 能发现；装配失败即本轮失败。scoped workspace 两个分支都挂（见下）。
          let turnDeps: { agentOptions: { instructions: unknown; tools: Record<string, unknown>; workspace?: unknown } };
          if (agentSpaceAssemblyMode) {
            // 入口显式标注（_agentSpaceAssembly）优先；未标注时按 taskType 识别。
            const annotated = typeof message.context?._agentSpaceAssembly === "string" ? message.context._agentSpaceAssembly : null;
            const assemblyOptions = await buildAgentSpaceTurnOptions({
              scope: {
                userId: userContext.userId,
                projectId: userContext.projectId ?? "invest-agent",
                instanceId: userContext.instanceId ?? defaultInstanceIdForUser(userContext.userId),
              },
              conversationId,
              messageId: message.id,
              promptText: promptContext.promptText,
              channel: userChannel,
              entryKind: annotated === "generic_automation" || annotated === "scheduled" ? annotated : undefined,
              taskType: typeof userContext.taskType === "string" ? userContext.taskType : null,
              taskId: typeof message.context?.taskId === "string" ? message.context.taskId : undefined,
              runId: typeof message.context?.runId === "string" ? message.context.runId : undefined,
              grantedTools: grantedServiceTools,
              toolAllowlist: Array.isArray(userContext.mcpAllowedTools) ? (userContext.mcpAllowedTools as string[]) : null,
            });
            toolContext.runBasisKey = assemblyOptions.basisKey;
            // 挂载 scoped workspace 与旧 Workspace 挂载/技能发现无关：它是
            // scope 隔离的项目根 + 只读为主的工具策略（写工具走审计 +
            // 轮内写入语义），装配模式仍需要它来履行通道文件交付契约
            // （写 reports/ 文件 → artifacts.publish 出卡片；2026-10-07
            // 镜像验证：不挂时装配轮没有写文件路径，HTML 交付主路径整体失效）。
            turnDeps = { agentOptions: { instructions: assemblyOptions.instructions, tools: assemblyOptions.tools, ...(scopedWorkspace ? { workspace: scopedWorkspace } : {}) } };
          } else {
            turnDeps = { agentOptions: { instructions: buildAgentInstructions({ channel: userChannel }), tools: grantedServiceTools, ...(scopedWorkspace ? { workspace: scopedWorkspace } : {}) } };
          }
          // W1-P3 自动路由轮内兜底：首字超时（45s）或可重试的上游错误时，沿自动链换下一顺位模型重试。
          // 2026-08-18 加强：从只允许一跳扩展到走完整条自动链（默认最多 3 次兜底），
          // 并把网关 upstream 错误（如 Upstream error: 400）纳入可重试签名。
          const AUTO_FIRST_TOKEN_TIMEOUT_MS = Number(process.env.MASTRA_AUTO_FIRST_TOKEN_TIMEOUT_MS ?? 45_000);
          const AUTO_FALLBACK_MAX = Math.max(1, Number(process.env.MASTRA_AUTO_FALLBACK_MAX ?? 3));
          const AUTO_FALLBACK_MIN_REMAINING_MS = genericAutomationExecution
            ? automationBudget.fallbackMinRemainingMs
            : Math.max(1, Number(process.env.MASTRA_AUTO_FALLBACK_MIN_REMAINING_MS ?? 120_000));
          const isRetriableTurnError = (text: string) => {
            const normalized = text.toLowerCase();
            return normalized.includes("mastra_first_token_timeout")
              || normalized.includes("mastra_turn_timeout")
              || normalized.includes("mastra_empty_response")
              || normalized.includes("upstream")
              || normalized.includes("fetch failed")
              || normalized.includes("econnreset");
          };
          // 工具阶段失败后换模型会复制整套工具调用，放大 MCP 限流/超时和模型费用。
          // 失败异常由 runMastraTurn 携带已观测工具调用；此类轮次必须直接收敛。
          const hasObservedToolCalls = (error: unknown) => {
            const calls = (error as { toolCalls?: unknown } | null)?.toolCalls;
            return Array.isArray(calls) && calls.length > 0;
          };
          let mastraResult: Awaited<ReturnType<typeof runMastraTurn>>;
          // 完整回测的 provenance 取“本轮实际执行工具调用的模型”：自动兜底会换模型，所以每次尝试前更新
          const stampToolModel = (model: string | undefined) => {
            toolContext.actualModel = model?.trim() || undefined;
            toolContext.modelSource = thinkingRouter && thinkingRouter.depth !== "low"
              ? `thinking-router:${thinkingRouter.depth}`
              : modelSource;
          };
          if (!autoRoute) {
            stampToolModel(selectedModel);
            mastraResult = await runMastraTurn(turnParams, turnDeps);
          } else {
            const excluded: string[] = [];
            let attemptModel = selectedModel ?? "";
            let attempt = 0;
            for (;;) {
              try {
                const attemptBudget = resolveTurnExecutionBudget({
                  executionDeadlineMs,
                  configuredTimeoutMs: turnParams.timeoutMs,
                  firstTokenTimeoutMs: AUTO_FIRST_TOKEN_TIMEOUT_MS,
                });
                if (attemptBudget.expired) {
                  throw new Error("TASK_CANCELLED: execution deadline exceeded");
                }
                stampToolModel(attemptModel);
                mastraResult = await runMastraTurn(
                  { ...turnParams, model: attemptModel, timeoutMs: attemptBudget.timeoutMs, firstTokenTimeoutMs: attemptBudget.firstTokenTimeoutMs },
                  turnDeps,
                );
                break;
              } catch (error) {
                const errorText = formatUnknownError(error);
                // 2026-11-05 归因过滤：取消/并发锁/工具预算强制收尾不是模型上游
                // 故障，不记坏证据（11-04 晚 glm 因取数收尾被误降级 16 小时）。
                // 归因成立的失败在此记账并置位去重标记，外层 trace 不再重复记。
                if (isModelAttributableFailure(errorText)) {
                  recordModelFeedback(attemptModel, { ok: false, firstTokenMs: (error as { firstTokenMs?: number }).firstTokenMs });
                  modelFeedbackRecordedForTurn = true;
                }
                excluded.push(attemptModel);
                const next = resolveAutoModel({ hasImage: hasImageTurn, exclude: excluded });
                const canRetry = attempt < AUTO_FALLBACK_MAX
                  && !excluded.includes(next.model)
                  && isRetriableTurnError(errorText)
                  && !hasObservedToolCalls(error)
                  && !(cancelSignal?.aborted ?? false)
                  && hasExecutionBudgetForFallback({ executionDeadlineMs, minimumRemainingMs: AUTO_FALLBACK_MIN_REMAINING_MS });
                if (!canRetry) throw error;
                attempt += 1;
                logger.warn(`自动路由轮内兜底（第 ${attempt}/${AUTO_FALLBACK_MAX} 跳）：${attemptModel} 失败（${errorText.slice(0, 120)}），换用 ${next.model} 重试`);
                const progressCallback = message.context?._onProgress as import("./protocol.js").AgentTurnProgressCallback | undefined;
                progressCallback?.({
                  kind: "model_fallback",
                  at: new Date().toISOString(),
                  seq: 0,
                  conversationId,
                  message: `${attemptModel} 失败（${errorText.slice(0, 80)}），换用 ${next.model} 重试`,
                });
                attemptModel = next.model;
                selectedModel = attemptModel;
              }
            }
          }
          const extractedVisuals = userChannel === "web"
            ? extractInlineSvgVisuals(mastraResult.text)
            : { text: mastraResult.text, visuals: [] };
          const deduped = dedupeRepeatedCustomerText(extractedVisuals.text);
          const cleaned = userChannel === "weixin-mobile" ? sanitizeWeixinCustomerText(deduped) : sanitizeCustomerText(deduped);
          await recordAgentTrace({
            traceId: message.id,
            runId: typeof message.context?.runId === "string" ? message.context.runId : undefined,
            taskId: typeof message.context?.taskId === "string" ? message.context.taskId : undefined,
            userId, projectId: userContext.projectId, instanceId: userContext.instanceId,
            conversationId, messageId: message.id, channel, userText: text,
            promptText: promptContext.promptText, replyTextRaw: mastraResult.text,
            replyTextSanitized: cleaned, mode,
            status: "success", elapsedMs: Date.now() - startedAt, usage: mastraResult.usage,
            agentBackend: "mastra", agentModel: mastraResult.model, toolCalls: mastraResult.toolCalls,
            toolPayloads: mastraResult.toolPayloads,
            modelSource, firstTokenMs: mastraResult.firstTokenMs,
            reviewContextSummary: {
              ...(thinkingRouter ? { thinkingRouter } : {}),
              budget: mastraResult.budget,
              coherenceState: {
                status: coherenceContext.status,
                checkpointMessageId: coherenceContext.checkpointMessageId,
                injectedChars: coherenceContext.text?.length ?? 0,
              },
            },
          });
          return textResponse(cleaned, true, extractedVisuals.visuals.length > 0 ? { inlineVisuals: extractedVisuals.visuals } : undefined);
        } finally {
          await externalMcp.disconnect();
          await scopedWorkspace?.destroy?.();
        }
      } catch (error) {
        logger.error("Agent 运行失败:", error);
        const errorMessage = formatUnknownError(error);
        const taskError = classifyTaskError(errorMessage);
        const isBusy = errorMessage.includes("MASTRA_TURN_BUSY");
        // T-506 P1（BC-20260913-001）：空响应保留原始错误码而非归入
        // TASK_UNKNOWN_FAILURE——conversation 层据此生成专用降级回复，巡查/审计
        // 也能按 MASTRA_EMPTY_RESPONSE 直数（与 trace 签名对齐）。T-595 O2：
        // 强制收尾同样保留专用码，runner 据此路由进 -empty-repair 补交轮。
        const isEmptyResponse = errorMessage.includes("MASTRA_EMPTY_RESPONSE");
        const isForceFinal = errorMessage.includes("MASTRA_STEP_BUDGET_FORCE_FINAL");
        const executionErrorCode = isBusy
          ? "MASTRA_TURN_BUSY"
          : isForceFinal
            ? "MASTRA_STEP_BUDGET_FORCE_FINAL"
            : isEmptyResponse
              ? "MASTRA_EMPTY_RESPONSE"
              : taskError.code === "TASK_TIMEOUT"
                ? "MASTRA_TURN_TIMEOUT"
                : taskError.code;
        await recordAgentTrace({
          traceId: message.id,
          runId: typeof message.context?.runId === "string" ? message.context.runId : undefined,
          taskId: typeof message.context?.taskId === "string" ? message.context.taskId : undefined,
          userId,
          projectId: message.context?.projectId ? String(message.context.projectId) : undefined,
          instanceId: message.context?.instanceId ? String(message.context.instanceId) : undefined,
          conversationId,
          messageId: message.id,
          channel,
          userText: text,
          promptText: promptTextForTrace,
          mode,
          reviewContextSummary: thinkingRouter ? { thinkingRouter } : undefined,
          status: errorMessage.includes("超时") ? "timeout" : "error",
          errorMessage,
          elapsedMs: Date.now() - startedAt,
          agentBackend: "mastra",
          // T-327 取证：失败轮次也要留下实际模型与已发生的工具调用
          //（2026-08-19 mg 复盘事故排查时 error trace 全空是最大盲区）。
          agentModel: selectedModel || (error as { model?: string }).model,
          toolCalls: (error as { toolCalls?: unknown[] }).toolCalls,
          // T-459 盲区修复：run-turn 已在失败/超时轮次把载荷正文挂上错误对象，此处同样落库。
          toolPayloads: (error as { toolPayloads?: import("../mastra/types.js").MastraToolPayload[] }).toolPayloads,
          firstTokenMs: (error as { firstTokenMs?: number }).firstTokenMs,
          modelSource,
          // 轮内兜底已记账的失败不重复记（见 modelFeedbackRecordedForTurn 声明处）。
          modelFeedbackRecorded: modelFeedbackRecordedForTurn,
        });
        const partialText = typeof (error as { partialText?: unknown }).partialText === "string"
          ? (error as { partialText: string }).partialText.trim()
          : "";
        // 2026-10-09 扩展到全通道 + 改为占比判定（web_duHM… 复盘实证：叙述
        // 89% 英文但引用中文策略名/股票名，逐字「含汉字即放行」失效）。glm
        // flash 思考档的英文工作叙述会被空响应/超时兜底拼成「英文回复」；
        // 汉字占字母类字符不足 30% 的 partial 一律按内部叙述丢弃，走确定性
        // 中文降级文案。正常完成的回复不走此路径，不受影响。
        // T-595 后续（2026-10-16）：automation 通道豁免——partial 叙述会把
        // MASTRA_EMPTY_RESPONSE 伪装成 success（executionStatus=partial），
        // generic runner 的空响应修复链（回喂工具工作记录）永不触发，只能走
        // 看得见叙述散文的旧验证修复轮（T-317 三天 16≠17 列失败的根因）。
        const partialUsable = isPartialTextUsableReply(channel, partialText);
        if (partialUsable) {
          const partial = channel === "weixin-mobile"
            ? sanitizeWeixinCustomerText(partialText)
            : sanitizeCustomerText(partialText);
          return textResponse(
            `${partial}\n\n当前先给出已取得的阶段性结果；仍有部分数据或核验未完成。你可以继续追问缺口，或稍后重试以补齐结果。`,
            true,
            {
              executionStatus: "partial",
              executionErrorCode,
              executionErrorCategory: taskError.category,
              executionRetryable: true,
              executionPartial: true,
            },
          );
        }
        if (isBusy) {
          return textResponse(
            "上一条消息还在处理中，我处理完会直接回复。你可以稍等一下再发下一条。",
            true,
            { executionStatus: "failed", executionErrorCode, executionErrorCategory: "transient", executionRetryable: true },
          );
        }
        return textResponse(
          taskError.userMessage,
          true,
          {
            executionStatus: "failed",
            executionErrorCode,
            executionErrorCategory: taskError.category,
            executionRetryable: taskError.retryable,
            // T-506 P1：空响应且本轮发生过工具调用时，把计数带给 conversation 层，
            // 供其生成「工具已执行但无最终回复」的专用降级文案（BC-20260913-001）。
            ...(isEmptyResponse && Array.isArray((error as { toolCalls?: unknown[] }).toolCalls) && (error as { toolCalls?: unknown[] }).toolCalls!.length > 0
              ? { executionToolCallCount: (error as { toolCalls?: unknown[] }).toolCalls!.length }
              : {}),
          },
        );
      }
    },
  };
}

const MAX_INLINE_IMAGES_PER_TURN = 4;
const DEFAULT_IMAGE_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Load image attachments from the turn workspace so vision-capable models
 * receive them as inline image parts. Failures degrade to a text-only turn
 * (the attachment prompt still lists the file) instead of failing the turn.
 */
async function loadImageAttachmentParts(
  attachments: unknown,
  workspacePath: string | undefined,
): Promise<Array<{ mimeType: string; base64: string }>> {
  if (!Array.isArray(attachments) || !workspacePath || attachments.length === 0) return [];
  const maxBytes = Number(process.env.AGENT_IMAGE_ATTACHMENT_MAX_BYTES) || DEFAULT_IMAGE_ATTACHMENT_MAX_BYTES;
  const workspaceRoot = path.resolve(workspacePath);
  const images: Array<{ mimeType: string; base64: string }> = [];
  for (const item of attachments) {
    if (images.length >= MAX_INLINE_IMAGES_PER_TURN) break;
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const mimeType = typeof record.mimeType === "string" ? record.mimeType : "";
    const relativePath = typeof record.relativePath === "string" ? record.relativePath : "";
    const label = typeof record.fileName === "string" ? record.fileName : relativePath || "(unknown)";
    if (!mimeType.startsWith("image/") || !relativePath) continue;
    if (relativePath.includes("..") || path.isAbsolute(relativePath)) {
      logger.warn(`图片附件路径异常，跳过内联: ${relativePath}`);
      continue;
    }
    const absolute = path.join(workspaceRoot, relativePath);
    try {
      const info = await stat(absolute);
      if (!info.isFile()) continue;
      if (info.size > maxBytes) {
        logger.warn(`图片附件超过内联上限（${info.size}/${maxBytes} 字节），跳过: ${label}`);
        continue;
      }
      images.push({ mimeType, base64: (await readFile(absolute)).toString("base64") });
    } catch (error) {
      logger.warn(`图片附件读取失败（降级为纯文本轮）: ${label}: ${(error as Error).message}`);
    }
  }
  return images;
}

function buildChannelForwardPrompt(text: string, attachmentsInput?: unknown): string {
  // Channel presentation policy lives in the agent instructions now; the
  // user-message wrapper only frames attachments that need interpretation.
  const attachmentContext = buildAttachmentPrompt(attachmentsInput);
  if (!attachmentContext) return text;
  return [
    attachmentContext,
    "【用户消息】",
    text,
  ].join("\n");
}

function buildAttachmentPrompt(input: unknown): string | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const lines = input
    .map((item, index) => {
      if (!item || typeof item !== "object") return null;
      const data = item as Record<string, unknown>;
      const type = String(data.type || "");
      const mimeType = String(data.mimeType || "");
      const fileName = String(data.fileName || "");
      const attachmentId = String(data.id || data.attachmentId || "");
      const filePath = String(data.path || "");
      if (!attachmentId || !filePath) return null;
      return `${index + 1}. attachment_id=${attachmentId} type=${type || "unknown"} mime=${mimeType || "unknown"} fileName=${fileName || "-"} localPath=${filePath}`;
    })
    .filter(Boolean);
  if (lines.length === 0) return null;
  return [
    "【附件上下文】用户随消息发送了附件，附件已保存到当前 workspace 的受控目录。",
    "图片附件：已作为图片内容直接附在本条消息中，请直接查看图片识别内容；不要用文件工具读取图片字节（读出来的是二进制文本，没有意义）。如附件是持仓/观察仓/交易记录截图，请先识别成结构化草案，列出股票名称/代码/数量或金额/成本价/关注原因/不确定字段，并明确要求用户确认后再写入；不要直接落库。",
    "文档附件：PDF/Word/PPT/Excel/CSV/html/md/txt 等，若当前会话接入了文档解析工具（如 mineru），优先调用该工具把附件解析为结构化文本，不要自己写解析代码；解析后请先概括内容，再提取和投资决策相关的结构化信息、事实依据和不确定字段。",
    "所有附件：不要向用户暴露 localPath 或内部目录；如果用户明确要求保存附件、或要求基于附件创建定时任务，先调用 assets.attachment.save 将 attachment_id 保存到“我的文件”，再使用返回的 assetId；不要手工读取或编码附件字节。若只是分析附件，保持临时状态。",
    ...lines,
  ].join("\n");
}

export function buildChannelContextInstruction(channel: UserContext["channel"]): string | null {
  if (channel === "weixin-mobile") {
    return [
      "【通道上下文】这是一条来自微信用户的消息，回复会直接发回微信。",
      "渠道只影响呈现方式，不改变投资助手身份、投资纪律、事实标准或结论口径。",
      "请使用适合微信阅读的简洁 Markdown，例如分段、列表、重点加粗或必要的表格；不要输出执行过程、内部路径或调试信息。",
    ].join("");
  }
  if (channel === "qq") {
    return [
      "【通道上下文】这是一条来自 QQ 用户的消息，回复会直接发回 QQ。",
      "这是同一个 workspace-backed 投资助手，必须沿用同一套投资纪律、事实标准和结论口径；渠道只影响呈现方式。",
      "QQ 不渲染 Markdown，标记会以原始符号显示给用户：请直接用纯文本表达——分段保持简短，分点用「- 」或「1.」，重点用文字（如「重点是」）表达；不要使用标题、加粗、斜体、行内代码、表格或链接语法，也不要生成内联图示或文件交付。发送前系统仍会做一次 Markdown 降级兜底。",
      "不要输出执行过程、内部路径或调试信息。",
    ].join("");
  }
  if (channel === "web") {
    return [
      "【通道上下文】这是一条来自门户网页聊天的消息。",
      "这是同一个 workspace-backed 投资助手，必须沿用同一套投资纪律、事实标准和结论口径；渠道只影响呈现方式。",
      "网页端可以稍微更结构化，但不要输出执行过程、内部路径或调试信息。",
      `结果数量规则：${OUTPUT_VOLUME_POLICY}`,
      "门户表格交付规则：只有数据行不超过 7 条且列不超过 5 列时，才在回复正文使用 Markdown 表格。任何一个维度超限（超过 7 条数据行或超过 5 列）时，必须调用 `spreadsheet.create` 生成真实 .xlsx 文件交付（服务端会自动把附件卡片挂到回复下方，含预览与下载）；正文只保留简短结论和文件说明，绝不能用 CSV 代码块或超限 Markdown 表格代替文件。表头不计入 7 条数据行。",
      "如果用户要求制作、生成、发送、下载或复制 Excel/表格，必须调用 `spreadsheet.create` 生成真实 .xlsx；不要声称当前会话没有 Excel 二进制写入能力，也不要把本地脚本或伪造扩展名当成交付。将列名和数据行作为结构化参数传入，工具成功后在回复中告知用户文件已生成并给出文件名即可；文件以附件卡片形式出现在回复下方（可预览/下载），此时**尚未**保存到「我的文件」——正文提及可点卡片上的「保存到我的文件」留存即可，不要声称已入库；只有用户在卡片上保存或明确要求存入后才算入库。正文不要放置任何下载链接或路径（包括 sandbox:/mnt/data/…）。",
      "生成 Excel 表格时应使用清晰表头、冻结表头、筛选和适合阅读的列宽。",
      "门户内联图示的选择原则是“看比读更划算时才给”，不是等用户每次都说画图。以下情形默认主动给一张简洁 SVG：教学/讲解/介绍投资概念；两个或以上对象或方案的比较；行业景气、估值、风险或投资方法的阶段/周期；筛选漏斗；多条件决策路径；已有预案的情景分支。默认最多一张；只有用户明确要求多图、两张图或分别画图，或者单张图无法清晰表达两个彼此独立的分析维度时，才可给第二张。复杂话题本身不是生成第二张图的理由。用户明确要求“图、示意图、流程图、可视化、diagram、chart”时同样必须给。纯词义解释、单一事实或简短行情问答、文字已足够清楚的回答，以及用户明确要求文件/报告/下载/HTML 时，不要生成内联图；后者走现有 workspace 文件/artifact 路径。图示必须基于本轮已取证事实；概念图要明确为概念框架，不能伪造行情或数据。",
      "门户图示协议是硬约束：凡是决定生成内联图示的情况，只能使用下方的 `invest-svg` 内联图示，绝不能创建或发布 HTML、SVG、PNG 等 workspace 文件，也不得调用 artifacts.publish。每个图示必须用独立的 ```invest-svg 代码块包裹；代码块内只能有一个以 <svg 开始、带 viewBox=\"0 0 宽 高\" 的静态 SVG。图中必须显式设置填充色，必须包含简短 <title>；禁止 HTML、脚本、外链、图片、动画或交互。最多 2 张。图示只辅助正文，正文仍须给出事实、判断、行动和验证条件。",
      "门户文件交付规则是硬约束：仅在以下三种情况把文件作为本轮回复的 artifact 交付：用户明确要求发送、提供链接或下载某个文件；本轮实际新建或生成了文件；本轮实际修改了用户 Workspace 中的文件。仅仅读取、引用、提到、在历史消息中出现，或文件本来就存在于 Workspace，都不构成本轮交付条件。文件能否下载由服务端根据本轮绑定到消息的附件生成回执。正文不要声称已挂附件或已发送手机，也不要指向未经核实的历史卡片；没有成功的文件发送记录时，明确区分网页内下载和微信发送。不要编造链接、不要只输出绝对路径，也不要暴露内部路径。对本轮交付的文件按文件路径去重；文件写入失败、修改未生效或已删除时不要发送。开发期 `config/` 下的用户自有原始配置文件可以直接交付；当前已开放的 Workspace 写入工具会自动发布本轮实际修改的 `config/` 文件并返回一个或多个 artifact descriptor，必须使用所有成功返回的 descriptor，不要重复调用 `artifacts.publish`。`portfolio.apply_changes` 成功后服务会自动发布并绑定 `config/portfolio.yaml`；其他领域写入工具返回的 `artifacts` 同样适用。若是 Agent 直接新建或修改 `reports/`、`config/` 文件且工具没有自动发布，必须对每个变更路径调用 `artifacts.publish`；若当前 artifact 能力不覆盖该文件，不要伪造文件链接或绕过服务层。",
    ].join("");
  }
  return null;
}

/** 空响应/超时残留的 partial 叙述能否当作「阶段性回复」直接返回。会话类
 * 通道允许（用户能追问补齐）；automation 通道不允许——run 的下游是结构化
 * 输出验证器，叙述会把 EMPTY 伪装成 success、绕过服务层的空响应修复链
 * （T-595 后续，2026-10-16，T-317 三天 16≠17 列失败的根因）。 */
function isPartialTextUsableReply(channel: string, partialText: string): boolean {
  if (channel === "automation") return false;
  if (!partialText || isLikelyInternalAgentDraft(partialText)) return false;
  const cjk = (partialText.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (partialText.match(/[a-zA-Z]/g) ?? []).length;
  return cjk + latin >= 4 && cjk / (cjk + latin) >= 0.3;
}

export const __test__ = { isInitializationUnfinished, buildInitializationNotice, isPartialTextUsableReply };
