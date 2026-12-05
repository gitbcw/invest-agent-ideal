import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import ExcelJS from "exceljs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { db, sqlite } from "../db/index.js";
import { alertRules, conversationArtifacts, conversationMessages, mastraProjectProfiles, pendingSandboxConfirmations, sandboxAuditLogs } from "../db/schema.js";
import { resolveProjectStorageRoot } from "../services/project-storage-root.js";
import {
  ConversationArtifactError,
  MAX_HTML_BYTES,
  findConversationArtifactById,
  publishConversationArtifact,
  readConversationArtifactPayload,
  type ConversationArtifact,
  type ConversationArtifactRecord,
} from "../services/conversation-artifacts.js";
import {
  archiveUserAsset,
  createUserAsset,
  createUserAssetFolder,
  deleteUserAsset,
  deleteUserAssetFolder,
  getUserAsset,
  listUserAssets,
  listUserAssetFolders,
  listUserAssetReferences,
  listUserAssetVersions,
  moveUserAsset,
  readCurrentUserAsset,
  readUserAssetVersion,
  renameUserAsset,
  renameUserAssetFolder,
  saveConversationAttachmentAsUserAsset,
  saveConversationArtifactAsUserAsset,
  uploadUserAssetVersion,
  ensureDefaultReportFolderId,
  isReportRelativePath,
  UserAssetError,
} from "../services/user-assets.js";
import {
  activateAutomationTask,
  createAutomationTask,
  deleteAutomationTask,
  getAutomationTask,
  getAutomationTaskRun,
  listAutomationTaskRevisions,
  listAutomationTasks,
  pauseAutomationTask,
  updateAutomationTask,
} from "../services/automation-tasks.js";
import { ACTIVE_BACKEND, isWorkspaceBackend, planBackend, portfolioBackend, watchlistBackend } from "../lib/data-backend.js";
import { getMastraPortfolioRevision, isSameRevisionInstant, readMastraPortfolioProjection, replaceMastraPortfolioProjection } from "../lib/mastra-portfolio-backend.js";
import { recordSandboxAudit } from "../lib/sandbox-audit.js";
import { listReportAssetMappings, registerReportAssetMapping } from "../services/report-asset-mappings.js";
import * as state from "../services/agent-space/state.js";
import { AgentSpaceError } from "../services/agent-space/core.js";
import {
  listPortalPrivateSkills,
  portalApproveSkillVersion,
  portalCreateSkill,
  portalEditSkill,
  portalInstallSkill,
  portalRemoveInstalledSkill,
  portalSetInstalledSkillEnabled,
  resolvePortalAgent,
  resolveSkillInstallTarget,
} from "../services/agent-space/portal-actions.js";
import { requestPortalConversationOrganize } from "../portal/connector.js";
import {
  createStrategy,
  editStrategy,
  listStrategies,
  readStrategyContent,
  renameStrategy,
  setPrimaryStrategy,
} from "../services/agent-space/strategy-actions.js";
import { getVersionRow as getSkillVersionRow } from "../services/agent-space/skills.js";
import { readMethodWorkingCopy } from "../services/agent-space/method-working-copies.js";
import { comparableConfirmationBody, consumeSandboxConfirmation, createSandboxConfirmation, recordConfirmationRejection, validateSandboxConfirmation } from "../lib/sandbox-confirmation.js";
import { validateConfirmationContract } from "../lib/confirmation-contract.js";
import type { SandboxContext } from "../lib/sandbox-context.js";
import { DEFAULT_PROJECT_ID, defaultInstanceIdForUser, normalizeUserId, type UserContext } from "../lib/user-context.js";
import {
  type PortfolioHolding,
  type PortfolioWatchItem,
  type PortfolioYaml,
  type StrategyYaml,
} from "../lib/workspace-store.js";
import { localDateString, saveSkillDailyReview, saveSkillPeriodicReview } from "../handlers/review.js";
import { setPlanWatchConditions, type PlanWatchConditionInput } from "../handlers/plan-conditions.js";
import { researchReadCapability } from "../services/external-evidence-search.js";
import { createWatchRule, deleteWatchRule, dryRunWatchRuleById, getWatchRuleById, listWatchRuleCatalog, listWatchRules, updateWatchRule, validateWatchRule, validateWatchRuleUpdate } from "../services/watch-rules.js";
import { methodChangeBackend } from "../lib/method-change-backend.js";
import { deleteReviewMemoryRecordsByPrefix, upsertReviewMemoryRecord } from "../lib/review-memory-store.js";
import { parseAttachmentWithMineru, isMineruAvailable } from "../services/mineru-parse.js";
import { readAttachmentBytes } from "../services/file-retention.js";
import {
  applyConfirmedOnboardingStep,
  applyOnboardingPortfolioConfirmation,
  findOnboardingAssetsMissingCode,
  isOnboardingStep as isSharedOnboardingStep,
  normalizeOnboardingAssetList,
  normalizeOnboardingState as normalizeSharedOnboardingState,
  openMastraOnboardingStore,
  validateOnboardingStepPayload,
} from "../services/onboarding.js";
import {
  acceptOnboardingDraftStep,
  enqueueOnboardingDraftCommit,
  getOnboardingDraft,
  requestOnboardingDraftConfirmation,
  skipOnboardingDraftWatchRules,
  upsertOnboardingDraftStep,
  type DraftStepKey,
} from "../services/onboarding-drafts.js";
import { mutationResourceKeysForOperation } from "../services/mutation-resource-keys.js";
import { withResourceMutationLock } from "../services/resource-mutation-lock.js";
import { applyUserPreferenceChange, MastraUserPreferenceStore, planUserPreferenceChange, type UserPreferenceChangeInput, type UserPreferenceStore } from "../services/user-preferences.js";
import { QSSE_RUN_TERMINAL_STATUSES, toPreflightView } from "../services/backtest-contract.js";
import { BacktestError } from "../services/backtest-errors.js";
import { createBacktestQsseClient, type BacktestQsseClient } from "../services/backtest-qsse-client.js";
import {
  canonicalProtocolOf, describeProtocol, freezeBacktestProtocol, getBacktestProtocol, prepareBacktestProtocol, publicProtocol,
  type BacktestRuntimeContext,
} from "../services/backtest-protocols.js";
import {
  BACKTEST_RESULT_STATUSES, assertSection, findUnfinishedBacktestRunForTurn, getBacktestRun, listBacktestRuns,
  markRunPublished, normalizeJudgments, normalizeRunRequest, publicBacktestRun, qsseBaseRequest, startBacktestRun,
  waitForBacktestRunTerminal, type BacktestRunInput,
} from "../services/backtest-runs.js";
import { backtestReportFileName, buildBacktestWorkbook, fetchBacktestSections } from "../services/backtest-report.js";
import { listOperations, normalizeOperationRecord, operationNotice, recordOperation } from "../services/operation-records.js";
import { getCurrentTurnId } from "../services/conversation-turns.js";
import { normalizeReviewContract, normalizeReviewResult, ReviewContractError, ReviewResultError, type ReviewMethodContract } from "../services/review-contract.js";
import {
  enableReviewMethodSchedule, freezeReviewMethod, getReviewResult, getReviewSeries, listReviewMethods,
  reviewMethodContract, reviewMethodForTask, reviewPeriodKeyForResult, reviewPeriodKeyForRun, saveReviewResult, type ReviewScope,
} from "../services/review-methods.js";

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
    if (CONFIRMED_WRITE_OPERATIONS.has(name) || DRAFT_OPERATIONS.has(name) || DIRECT_AUTOMATION_OPERATIONS.has(name) || name === "confirmations.request" || name === "reviews.save" || name === "artifacts.publish" || name === "research.web_search" || name === "research.web_read" || name.startsWith("assets.") || name.startsWith("skill.") || name.startsWith("backtest.") || name.startsWith("operation.") || name.startsWith("review.")) {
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
  switch (name) {
    case "file.parse": {
      const attachmentId = stringInput(input?.attachment_id);
      if (!attachmentId) throw new Error("attachment_id is required");
      const language = stringInput(input?.language) || "ch";
      if (!isMineruAvailable()) {
        throw new Error("file.parse 不可用:MINERU_API_TOKEN 未配置。请让用户通过其他方式提供文件内容,或联系运营配置 MinerU。");
      }
      // 读附件字节 (scope 绑定 userId/instanceId,防越权读取)
      const { bytes, record } = await readAttachmentBytes({
        attachmentId,
        userId: context.userId,
        projectId: context.projectId,
        instanceId: context.instanceId,
      });
      const result = await parseAttachmentWithMineru({
        attachmentId,
        userId: context.userId,
        instanceId: context.instanceId,
        fileName: record.fileName || `${attachmentId}.pdf`,
        bytes,
        language,
      });
      await audit(context, {
        operation: "file.parse",
        resourceType: "attachment",
        resourceId: attachmentId,
        requestBody: { attachmentId, language, fileName: record.fileName },
        resultSummary: `chars=${result.markdown.length}; taskId=${result.taskId}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        attachmentId,
        fileName: record.fileName,
        markdown: result.markdown,
        taskId: result.taskId,
      };
    }
    case "market_watch.snapshot": {
      // 2026-08-28 摘除：读取入口只返回 WP7 冻结前（≤2026-07-31）的历史行，
      // 会误导盘中任务把过期事实当行情。保留此分支仅为了给旧调用方一个
      // 明确错误而不是 unknown tool。
      throw new Error("MARKET_WATCH_SNAPSHOT_RETIRED: 快照读取已下线，实时行情请使用外部 market-data MCP 工具");
    }
    case "research.news_search": {
      const query = stringInput(input?.query);
      if (!query) throw new Error("query is required");
      const days = clampInteger(input?.days, 1, 90, 14);
      const limit = clampInteger(input?.limit, 1, 10, 8);
      const result = await researchReadCapability.newsSearch({ query, days, limit, userId: context.userId });
      await audit(context, {
        operation: "research.news_search",
        resourceType: "external_evidence",
        requestBody: { query, days, limit },
        resultSummary: `count=${result.items.length}; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "research.web_search": {
      const query = stringInput(input?.query);
      if (!query) throw new Error("query is required");
      const limit = clampInteger(input?.limit, 1, 10, 8);
      const result = await researchReadCapability.webSearch({ query, limit, userId: context.userId });
      await audit(context, {
        operation: "research.web_search",
        resourceType: "external_evidence",
        requestBody: { query, limit },
        resultSummary: `provider=${result.source.provider}; count=${result.items.length}; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "research.web_read": {
      const url = stringInput(input?.url);
      if (!url) throw new Error("url is required");
      const maxCharacters = clampInteger(input?.maxCharacters, 2_000, 50_000, 20_000);
      const result = await researchReadCapability.webRead({ url, maxCharacters, userId: context.userId });
      await audit(context, {
        operation: "research.web_read",
        resourceType: "external_evidence",
        resourceId: redactUrlForAudit(result.page?.url || result.requestedUrl),
        requestBody: { url: redactUrlForAudit(url), maxCharacters },
        resultSummary: result.page
          ? `contentType=${result.page.contentType}; characters=${result.page.text.length}; warnings=${result.source.warnings.length}`
          : `page_unavailable; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "portfolio.read": {
      const rows = await portfolioBackend.listActive(context.userId, context.instanceId);
      const portfolio = readMastraPortfolioProjection(context.userId, context.instanceId) as PortfolioYaml;
      const revision = getMastraPortfolioRevision(context.userId, context.instanceId);
      await audit(context, {
        operation: "portfolio.read",
        resourceType: "portfolio",
        resourceId: context.instanceId,
        resultSummary: `holdings=${rows.length}; revision=${revision ?? "null"}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        revision,
        cash: portfolio?.cash ?? null,
        items: rows.map((row) => {
          const holding = portfolio?.holdings?.find((item) => item.code === row.code);
          return {
            id: row.rowId ?? null,
            stockCode: row.code,
            stockName: row.name,
            buyDate: row.buyDate,
            costPrice: holding?.cost ?? row.costPrice ?? null,
            shares: holding?.shares ?? null,
            weight: holding?.weight ?? null,
            notes: holding?.notes ?? null,
            sellPrice: row.sellPrice ?? null,
            sellDate: row.sellDate ?? null,
            status: row.status,
          };
        }),
      };
    }
    case "watchlist.read": {
      const rows = await watchlistBackend.list(context.userId, context.instanceId);
      await audit(context, {
        operation: "watchlist.read",
        resourceType: "watchlist",
        resourceId: context.instanceId,
        resultSummary: `watchlist=${rows.length}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        items: rows.map((row) => ({
          id: row.rowId ?? null,
          stockCode: row.code,
          stockName: row.name,
          addedAt: row.addedAt ?? null,
          reason: row.reason ?? null,
          source: row.source ?? "manual",
        })),
      };
    }
    case "plans.read": {
      const rows = await planBackend.list(context.userId, context.instanceId);
      await audit(context, {
        operation: "plans.read",
        resourceType: "stock_plans",
        resourceId: context.instanceId,
        resultSummary: `plans=${rows.length}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        count: rows.length,
        items: rows.map((row) => ({
          id: row.rowId ?? null,
          stockCode: row.code,
          stockName: row.name,
          support: row.support ?? null,
          resistance: row.resistance ?? null,
          targetPrice: row.targetPrice ?? null,
          stopLoss: row.stopLoss ?? null,
          notes: row.notes ?? null,
          planType: row.planType ?? "manual",
          strategyKey: row.strategyKey ?? null,
          updatedAt: row.updatedAt,
        })),
      };
    }
    case "conversation.history":
      return readConversationHistory(input, context);
    case "conversation.list":
      return organizeConversationsTool("list", input, context);
    case "conversation.rename":
      return organizeConversationsTool("rename", input, context);
    case "conversation.label.assign":
      return organizeConversationsTool("label", input, context);
    case "conversation.delete":
      return organizeConversationsTool("delete", input, context);
    case "assets.list":
      return listAssetsTool(input, context);
    case "assets.version.read":
      return readAssetVersionTool(input, context);
    case "assets.working_copy.read":
      return readMethodWorkingCopyTool(input, context);
    case "assets.version.commit":
      return submitAssetVersionTool(input, context);
    case "assets.conversation.save":
      return saveConversationAssetTool(input, context);
    case "assets.attachment.save":
      return saveAttachmentAsAssetTool(input, context);
    case "assets.rename":
      return renameAssetTool(input, context);
    case "assets.folder.create": {
      const name = stringInput(input?.name) ?? "";
      if (!name.trim()) throw new Error("name is required");
      const folder = await createUserAssetFolder({ ...automationToolScope(context), name, parentFolderId: stringInput(input?.parentFolderId) ?? null });
      await audit(context, { operation: "assets.folder.create", resourceType: "user_asset_folder", resourceId: folder.folderId, requestBody: { name }, resultSummary: `created folder "${folder.name}"` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folder };
    }
    case "assets.folder.rename": {
      const folderId = stringInput(input?.folderId) ?? "";
      const name = stringInput(input?.name) ?? "";
      if (!folderId || !name.trim()) throw new Error("folderId and name are required");
      const folder = await renameUserAssetFolder({ ...automationToolScope(context), folderId, name });
      await audit(context, { operation: "assets.folder.rename", resourceType: "user_asset_folder", resourceId: folderId, requestBody: { folderId, name }, resultSummary: `renamed folder to "${folder.name}"` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folder };
    }
    case "assets.folder.delete": {
      const folderId = stringInput(input?.folderId) ?? "";
      if (!folderId) throw new Error("folderId is required");
      await deleteUserAssetFolder({ ...automationToolScope(context), folderId });
      await audit(context, { operation: "assets.folder.delete", resourceType: "user_asset_folder", resourceId: folderId, requestBody: { folderId }, resultSummary: `deleted empty folder ${folderId}` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, folderId };
    }
    case "assets.move": {
      const assetId = stringInput(input?.assetId) ?? "";
      if (!assetId) throw new Error("assetId is required");
      const rawFolder = stringInput(input?.folderId);
      const asset = await moveUserAsset({ ...automationToolScope(context), assetId, folderId: rawFolder ?? null });
      await audit(context, { operation: "assets.move", resourceType: "user_asset", resourceId: assetId, requestBody: { assetId, folderId: rawFolder ?? null }, resultSummary: `moved asset "${asset.name}" to ${rawFolder ? `folder ${rawFolder}` : "root"}` });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, asset: publicAssetDescriptor(asset) };
    }
    case "assets.archive":
      return archiveAssetTool(input, context);
    case "assets.delete":
      return deleteAssetTool(input, context);
    case "automation.list":
      return listAutomationTool(input, context);
    case "automation.get":
      return getAutomationTool(input, context);
    case "automation.create":
      return createAutomationTool(input, context);
    case "automation.update":
      return updateAutomationTool(input, context);
    case "automation.activate":
      return setAutomationActiveTool(input, context);
    case "automation.pause":
      return setAutomationPausedTool(input, context);
    case "automation.delete":
      return deleteAutomationTool(input, context);
    case "confirmations.pending":
      return readPendingConfirmations(input, context);
    case "confirmations.request":
      return requestConfirmation(input, context);
    case "portfolio.apply_changes":
      return applyPortfolioChanges(input, context);
    case "onboarding.confirm_portfolio":
      return confirmOnboardingPortfolio(input, context);
    case "onboarding.draft.get":
      return readOnboardingDraft(context);
    case "onboarding.draft.upsert_step":
      return upsertOnboardingDraft(input, context);
    case "onboarding.draft.request_confirmation":
      return requestOnboardingDraftStepConfirmation(input, context);
    case "watchlist.add":
      return addWatchlist(input, context);
    case "watchlist.add_many":
      return addWatchlistMany(input, context);
    case "plans.set":
      return setPlan(input, context);
    case "plans.watch_conditions":
      return setPlanConditions(input, context);
    case "method_changes.propose":
      return proposeMethodChange(input, context);
    case "method_changes.apply":
      return applyMethodChange(input, context);
    case "preferences.apply":
      return applyUserPreferences(input, context);
    case "reviews.save":
      return saveReview(input, context);
    case "artifacts.publish":
      return publishArtifact(input, context);
    case "spreadsheet.create":
      return createSpreadsheetTool(input, context);
    case "spreadsheet.transform":
      return transformSpreadsheetTool(input, context);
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
      const rule = await createWatchRule({
        ...(confirmation.payload as any),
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
      // 2026-10-27：对齐 Portal 巡检页/沙盒 REST 已有的 update 能力，对话 Agent
      // 走同一服务函数与确认流（含 enabled:false 停用，不删除）。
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
    case "state.candidate.propose":
    case "state.candidate.revise": {
      // T-540：owner 由请求上下文强制派生（conversation 优先，其次 task run），
      // 模型不可自报——无会话且无任务的调用被结构性拒绝（不存在自主反思入口）。
      const scope = {
        userId: context.userId,
        projectId: context.projectId || DEFAULT_PROJECT_ID,
        instanceId: context.instanceId,
      };
      const owner = context.conversationId
        ? { ownerKind: "conversation" as const, ownerId: context.conversationId }
        : context.taskId
          ? { ownerKind: "task" as const, ownerId: context.taskId }
          : null;
      if (!owner) {
        return {
          ok: false,
          error: "STATE_CANDIDATE_NO_OWNER_CONTEXT",
          message: "候选只能绑定当前对话或任务运行；本调用缺少两者之一，已拒绝（不存在脱离会话/任务的自主反思路径）。",
        };
      }
      const kind = (input?.kind === "workflow" ? "workflow" : "lesson") as "lesson" | "workflow";
      const title = typeof input?.title === "string" ? input.title.trim() : "";
      if (!title) return { ok: false, error: "invalid_tool_input", tool: name, message: "title is required" };
      const content: Record<string, unknown> = {};
      if (kind === "lesson") {
        if (typeof input?.trigger !== "string" || !input.trigger.trim() || typeof input?.guidance !== "string" || !input.guidance.trim()) {
          return { ok: false, error: "invalid_tool_input", tool: name, message: "lesson requires trigger and guidance" };
        }
        content.trigger = input.trigger.trim();
        content.guidance = input.guidance.trim();
      } else {
        if (typeof input?.scenario !== "string" || !input.scenario.trim()) {
          return { ok: false, error: "invalid_tool_input", tool: name, message: "workflow requires scenario" };
        }
        content.scenario = input.scenario.trim();
        if (!Array.isArray(input?.steps) || input.steps.length === 0 || input.steps.some((step) => !step || typeof (step as { action?: unknown }).action !== "string")) {
          return { ok: false, error: "invalid_tool_input", tool: name, message: "workflow requires steps: [{ action }]" };
        }
        content.steps = input.steps;
      }
      if (name === "state.candidate.propose") {
        const created = state.createStateCandidate({
          scope,
          kind,
          title,
          content,
          ownerKind: owner.ownerKind,
          ownerId: owner.ownerId,
          origin: "agent",
          actor: `agent:${context.userId}`,
        });
        await audit(context, {
          operation: name,
          resourceType: "agent_space_state_candidate",
          resourceId: created.objectId,
          requestBody: { kind, title, ownerKind: owner.ownerKind },
          resultSummary: `proposed ${kind} candidate "${title}" (draft; requires user approval)`,
        });
        return {
          ok: true,
          userId: context.userId,
          instanceId: context.instanceId,
          candidate: { objectId: created.objectId, versionId: created.versionId, kind, title, status: "draft" },
          note: "候选已保存为草稿；用户在 Portal 审阅批准后才可能影响后续行为。请用一句人话向用户说明你提交了什么候选、适用范围与预期改变。",
        };
      }
      const objectId = typeof input?.objectId === "string" ? input.objectId.trim() : "";
      if (!objectId) return { ok: false, error: "invalid_tool_input", tool: name, message: "objectId is required" };
      const revised = state.reviseStateCandidate({ scope, kind, objectId, content, actor: `agent:${context.userId}` });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_state_candidate",
        resourceId: objectId,
        requestBody: { kind, title },
        resultSummary: `revised ${kind} candidate "${title}" (new draft version)`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        candidate: { objectId, versionId: revised.versionId, kind, title, status: "draft" },
        note: "候选已更新为新的草稿版本；仍需用户在 Portal 明确批准。",
      };
    }
    case "skill.create": {
      // 只允许交互会话（要求 conversation 上下文）：与 state.candidate 同一
      // 纪律，不存在脱离会话的自主创建。创建结果是私有 Skill 草案；用户在
      // 对话中明确要求「做成技能」时，由 agent 同轮编排 skill.install 启用。
      if (!context.conversationId) {
        return {
          ok: false,
          error: "SKILL_CREATE_REQUIRES_CONVERSATION",
          message: "创建 Skill 只能发生在用户对话中（内容须为用户已确认的）；定时/任务上下文无此工具。",
        };
      }
      const scope = {
        userId: context.userId,
        projectId: context.projectId || DEFAULT_PROJECT_ID,
        instanceId: context.instanceId,
      };
      const slug = typeof input?.slug === "string" ? input.slug.trim() : "";
      const name = typeof input?.name === "string" ? input.name.trim() : "";
      const description = typeof input?.description === "string" && input.description.trim() ? input.description.trim() : undefined;
      const text = typeof input?.text === "string" ? input.text : "";
      if (!slug || !name || !text.trim()) {
        return { ok: false, error: "invalid_tool_input", tool: name, message: "slug, name and non-empty text are required" };
      }
      const created = await portalCreateSkill({
        scope,
        slug,
        name,
        description,
        text,
        actor: `agent:${context.userId}`,
        idempotencyKey: `agent:skill-create:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      });
      await audit(context, {
        operation: name,
        resourceType: "agent_space_skill",
        resourceId: created.skill.skill_id,
        requestBody: { slug, name },
        resultSummary: `created private skill draft "${name}" (draft; enable via skill.install in-conversation)`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        skill: { skillId: created.skill.skill_id, slug: created.skill.slug, name: created.skill.name, status: "draft_pending_approval" },
        note: "Skill 已保存为私有草案；用户在对话中明确要求「做成技能/创建技能」时，创建后应立即用 skill.install 启用，并告知用户「已创建并启用」。",
      };
    }
    case "skill.list":
      return listSkillTool(input, context);
    case "skill.install":
      return installSkillTool(input, context);
    case "skill.set_enabled":
      return setSkillEnabledTool(input, context);
    case "skill.uninstall":
      return uninstallSkillTool(input, context);
    case "skill.edit":
      return editSkillTool(input, context);
    case "strategy.list": {
      const items = listStrategies(strategyScope(context));
      // 两层裁决（2026-10-08）：返回必须分组——投资框架不是策略，计数与
      // 陈述只算 strategies；frameworks 仅供完整呈现。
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
    // 完整策略回测与按需操盘记录（T-826）
    case "backtest.prepare":
      return prepareBacktestTool(input, context);
    case "backtest.protocol.freeze":
      return freezeBacktestProtocolTool(input, context);
    case "backtest.run.start":
      return startBacktestRunTool(input, context);
    case "backtest.run.get":
      return getBacktestRunTool(input, context);
    case "backtest.result.publish":
      return publishBacktestResultTool(input, context);
    // 复盘方法与结果（T-837）
    case "review.method.list":
      return listReviewMethodsTool(input, context);
    case "review.method.draft":
      return draftReviewMethodTool(input, context);
    case "review.method.freeze":
      return freezeReviewMethodTool(input, context);
    case "review.result.save":
      return saveReviewResultTool(input, context);
    case "review.results.query":
      return queryReviewResultsTool(input, context);
    case "operation.record":
      return recordOperationTool(input, context);
    case "operation.list":
      return listOperationsTool(input, context);
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}

/** Automation runs stage their bound inputs before the agent starts;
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

/** Portal「我的方法」编辑器的未发布工作副本读取：exists=false 表示无未发布修改。 */
async function readMethodWorkingCopyTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  const scope = assetScope(context);
  const workingCopy = readMethodWorkingCopy(scope, assetId);
  await audit(context, {
    operation: "assets.working_copy.read",
    resourceType: "user_asset",
    resourceId: assetId,
    requestBody: { assetId },
    resultSummary: workingCopy
      ? `baseVersionId=${workingCopy.baseVersionId}; chars=${workingCopy.draftText?.length ?? 0}; updatedAt=${workingCopy.updatedAt}`
      : "none",
  });
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    assetId,
    exists: workingCopy !== null,
    workingCopy: workingCopy === null
      ? null
      : {
          baseVersionId: workingCopy.baseVersionId,
          updatedAt: workingCopy.updatedAt,
          draftText: workingCopy.draftText,
        },
  };
}

async function readAssetVersionTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  const scope = assetScope(context);
  const result = stringInput(input?.versionId)
    ? await readUserAssetVersion({ ...scope, assetId, versionId: stringInput(input?.versionId)! })
    : await readCurrentUserAsset({ ...scope, assetId });
  let stagedPath: string | undefined;
  if (input?.stage === true) {
    const base = await serviceWorkspaceBase(context);
    const stagedDir = path.join(base, "staged-assets");
    await mkdir(stagedDir, { recursive: true });
    const safeName = path.basename(result.descriptor.fileName) || "asset.bin";
    const stagedFile = path.join(stagedDir, `${result.descriptor.versionId}-${safeName}`);
    await writeFile(stagedFile, result.bytes, { mode: 0o600 });
    stagedPath = path.relative(base, stagedFile);
  }
  await audit(context, {
    operation: "assets.version.read",
    resourceType: "user_asset_version",
    resourceId: result.descriptor.versionId,
    requestBody: { assetId, versionId: input?.versionId ?? null },
    resultSummary: "format=" + result.descriptor.format + "; sizeBytes=" + result.bytes.length + (stagedPath ? "; staged=" + stagedPath : ""),
  });
  return {
    ok: true,
    asset: publicAssetDescriptor(await getUserAsset({ ...scope, assetId })),
    version: publicAssetVersion(result.descriptor),
    base64: result.bytes.toString("base64"),
    ...(stagedPath ? { stagedPath } : {}),
  };
}

type DirectAutomationStatus = "active" | "paused";

function automationToolScope(context: ServiceToolContext) {
  return {
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  };
}

function requestedAutomationStatus(input: Record<string, unknown> | undefined): DirectAutomationStatus | undefined {
  const status = stringInput(input?.status);
  if (status === "active" || status === "paused") return status;
  if (typeof input?.enabled === "boolean") return input.enabled ? "active" : "paused";
  if (typeof input?.activate === "boolean") return input.activate ? "active" : "paused";
  if (typeof input?.active === "boolean") return input.active ? "active" : "paused";
  return undefined;
}

function automationDefinitionInput(input: Record<string, unknown> | undefined) {
  const value = input ?? {};
  return {
    ...(stringInput(value.taskId) ? { taskId: stringInput(value.taskId) } : {}),
    name: value.name,
    ...(value.description !== undefined ? { description: value.description } : {}),
    schedule: value.schedule,
    ...(value.instruction !== undefined ? { instruction: value.instruction } : {}),
    ...(value.inputs !== undefined ? { inputs: value.inputs } : {}),
    ...(value.output !== undefined ? { output: value.output } : {}),
    ...(value.delivery !== undefined ? { delivery: value.delivery } : {}),
  };
}

function automationUpdateDefinitionInput(input: Record<string, unknown> | undefined) {
  const value = input ?? {};
  return {
    taskId: value.taskId,
    ...(value.expectedRevision !== undefined ? { expectedRevision: value.expectedRevision } : {}),
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.schedule !== undefined ? { schedule: value.schedule } : {}),
    ...(value.instruction !== undefined ? { instruction: value.instruction } : {}),
    ...(value.inputs !== undefined ? { inputs: value.inputs } : {}),
    ...(value.output !== undefined ? { output: value.output } : {}),
    ...(value.delivery !== undefined ? { delivery: value.delivery } : {}),
  };
}

function hasAutomationDefinitionUpdate(input: Record<string, unknown> | undefined): boolean {
  const value = input ?? {};
  return ["name", "description", "schedule", "instruction", "inputs", "output", "delivery"]
    .some((key) => Object.prototype.hasOwnProperty.call(value, key));
}

async function listAssetsTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const scope = automationToolScope(context);
  const assets = await listUserAssets({
    ...scope,
    ...(value.status === "active" || value.status === "archived" || value.status === "all" ? { status: value.status } : {}),
    ...(typeof value.search === "string" ? { search: value.search } : {}),
    ...(typeof value.format === "string" ? { format: value.format as never } : {}),
    ...(typeof value.source === "string" ? { source: value.source as never } : {}),
    ...(typeof value.limit === "number" ? { limit: value.limit } : {}),
  });
  await audit(context, {
    operation: "assets.list",
    resourceType: "user_asset",
    resourceId: context.instanceId,
    requestBody: {
      status: value.status ?? null,
      search: value.search ?? null,
      format: value.format ?? null,
      source: value.source ?? null,
      limit: value.limit ?? null,
    },
    resultSummary: `assets=${assets.length}`,
  });
  // 2026-10-10：与 Portal「我的文件」对齐可见性——附带文件夹树与复盘报告目录
  // （报告均含 backing 资产，正文可用 assets.version.read 读取）。
  const folders = await listUserAssetFolders(scope);
  let reports: Array<{ mappingId: string; title: string; reportId: string | null; backingAssetId: string | null; createdAt: string }> = [];
  try {
    reports = listReportAssetMappings(scope).map((r) => ({
      mappingId: r.mappingId, title: r.title, reportId: r.reportId ?? null,
      backingAssetId: r.backingAssetId ?? null, createdAt: String(r.createdAt ?? ""),
    }));
  } catch {
    // 报告映射表未初始化等场景下不阻断资产列表
  }
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    count: assets.length,
    items: assets.map((asset) => publicAssetDescriptor(asset)),
    folders,
    reports,
    note: `items=资产（含 folderId 归属）；folders=文件夹树；reports=复盘报告目录（与 Portal「我的文件」一致，backingAssetId 可用 assets.version.read 读正文）。整理/归组用 assets.move 与 assets.folder.*。`,
  };
}

async function listAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const statuses = Array.isArray(value.statuses)
    ? value.statuses.filter((status): status is "paused" | "active" | "needs_attention" | "archived" | "deleted" =>
      status === "paused" || status === "active" || status === "needs_attention" || status === "archived" || status === "deleted")
    : undefined;
  const frequencies = Array.isArray(value.frequencies)
    ? value.frequencies.filter((frequency): frequency is "daily" | "trading_days" | "weekdays" | "weekly" | "monthly" =>
      frequency === "daily" || frequency === "trading_days" || frequency === "weekdays" || frequency === "weekly" || frequency === "monthly")
    : undefined;
  const deliveryModes = Array.isArray(value.deliveryModes)
    ? value.deliveryModes.filter((mode): mode is "none" | "wechat_summary" | "wechat_on_condition" =>
      mode === "none" || mode === "wechat_summary" || mode === "wechat_on_condition")
    : undefined;
  const outputModes = Array.isArray(value.outputModes)
    ? value.outputModes.filter((mode): mode is "none" | "agent" | "create" | "update" =>
      mode === "none" || mode === "agent" || mode === "create" || mode === "update")
    : undefined;
  const items = await listAutomationTasks(automationToolScope(context), {
    ...(typeof value.query === "string" ? { query: value.query } : {}),
    ...(statuses?.length ? { statuses } : {}),
    ...(frequencies?.length ? { frequencies } : {}),
    ...(deliveryModes?.length ? { deliveryModes } : {}),
    ...(outputModes?.length ? { outputModes } : {}),
    ...(typeof value.cursor === "string" ? { cursor: value.cursor } : {}),
    ...(typeof value.limit === "number" ? { limit: value.limit } : {}),
  });
  await audit(context, {
    operation: "automation.list",
    resourceType: "automation_task",
    resourceId: context.instanceId,
    requestBody: {
      query: value.query ?? null,
      statuses: statuses ?? null,
      frequencies: frequencies ?? null,
      deliveryModes: deliveryModes ?? null,
      outputModes: outputModes ?? null,
      cursor: value.cursor ?? null,
      limit: value.limit ?? null,
    },
    resultSummary: `tasks=${items.length}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, count: items.length, items };
}

async function getAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await getAutomationTask({ ...automationToolScope(context), taskId });
  await audit(context, {
    operation: "automation.get",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId },
    resultSummary: task ? `status=${task.status}; revision=${task.currentRevision}` : "not_found",
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function createAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const scope = automationToolScope(context);
  const created = await createAutomationTask({ ...scope, ...automationDefinitionInput(value), editSource: "agent", editSourceRef: context.runId ?? context.conversationId ?? context.traceId } as never);
  const requestedStatus = requestedAutomationStatus(value);
  // Direct assistant creation is an enable-on-create flow by default. A
  // caller can explicitly request paused when preparing a task for later.
  const task = requestedStatus === "paused"
    ? created
    : await activateAutomationTask({ ...scope, taskId: created.taskId, expectedRevision: created.currentRevision });
  await audit(context, {
    operation: "automation.create",
    resourceType: "automation_task",
    resourceId: task.taskId,
    requestBody: { ...automationDefinitionInput(value), status: requestedStatus ?? "active" },
    resultSummary: `created; status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function updateAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const taskId = stringInput(value.taskId);
  if (!taskId) throw new Error("taskId is required");
  const scope = automationToolScope(context);
  const current = await getAutomationTask({ ...scope, taskId });
  if (!current) throw new Error(`automation task not found: ${taskId}`);
  const requestedStatus = requestedAutomationStatus(value);

  if (!hasAutomationDefinitionUpdate(value) && requestedStatus) {
    const task = requestedStatus === "active"
      ? await activateAutomationTask({ ...scope, taskId, expectedRevision: typeof value.expectedRevision === "number" ? value.expectedRevision : undefined })
      : await pauseAutomationTask({ ...scope, taskId, expectedRevision: typeof value.expectedRevision === "number" ? value.expectedRevision : undefined });
    await audit(context, {
      operation: "automation.update",
      resourceType: "automation_task",
      resourceId: taskId,
      requestBody: { taskId, status: requestedStatus, expectedRevision: value.expectedRevision ?? null },
      resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
    });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
  }

  const revised = await updateAutomationTask({ ...scope, ...automationUpdateDefinitionInput(value), editSource: "agent", editSourceRef: context.runId ?? context.conversationId ?? context.traceId } as never);
  const shouldRemainActive = requestedStatus === "active" || (requestedStatus !== "paused" && current.status === "active");
  const task = shouldRemainActive
    ? await activateAutomationTask({ ...scope, taskId, expectedRevision: revised.currentRevision })
    : revised;
  await audit(context, {
    operation: "automation.update",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { ...automationUpdateDefinitionInput(value), status: requestedStatus ?? (current.status === "active" ? "active" : "paused") },
    resultSummary: `updated; status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function setAutomationActiveTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await activateAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision: typeof input?.expectedRevision === "number" ? input.expectedRevision : undefined,
  });
  await audit(context, {
    operation: "automation.activate",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: input?.expectedRevision ?? null },
    resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function setAutomationPausedTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const taskId = stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const task = await pauseAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision: typeof input?.expectedRevision === "number" ? input.expectedRevision : undefined,
  });
  await audit(context, {
    operation: "automation.pause",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: input?.expectedRevision ?? null },
    resultSummary: `status=${task.status}; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

async function deleteAutomationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "automation.delete");
  const taskId = stringInput(confirmation.payload.taskId) || stringInput(input?.taskId);
  if (!taskId) throw new Error("taskId is required");
  const expectedRevision = typeof confirmation.payload.expectedRevision === "number"
    ? confirmation.payload.expectedRevision
    : typeof input?.expectedRevision === "number"
      ? input.expectedRevision
      : undefined;
  const task = await deleteAutomationTask({
    ...automationToolScope(context),
    taskId,
    expectedRevision,
    editSource: "agent",
    editSourceRef: context.runId ?? context.conversationId ?? context.traceId,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "automation.delete",
    resourceType: "automation_task",
    resourceId: taskId,
    requestBody: { taskId, expectedRevision: expectedRevision ?? null },
    resultSummary: `deleted; revision=${task.currentRevision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, task };
}

/** 对话 Agent 技能工具共享的 scope / 授权上下文（与 Portal connector 同形状）。 */
function skillToolScope(context: ServiceToolContext) {
  return {
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  };
}

/** 策略工具的 scope（与技能工具同形状）。 */
function strategyScope(context: ServiceToolContext) {
  return skillToolScope(context);
}

/** 每次 Portal 动作必须独立 ctx：同一 sourceRef（userId:idempotencyKey）只能命名
 * 一个操作，approve 与 install 复用同一把钥匙会被拒绝。 */
function skillToolCtx(context: ServiceToolContext, operation: string) {
  return {
    scope: skillToolScope(context),
    actor: `agent:${context.userId}`,
    idempotencyKey: `agent:skill:${operation}:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
  };
}

/** 系统域（预置）技能的结构化拒绝：与技能管理页权限一致，对话 Agent 只能
 * 操作当前 scope 的用户私有技能（publishArtifact catch 范式，执行代理依赖
 * 错误文本自纠，裸异常会被误判为工具不可用）。 */
function skillGuardRejection(
  skillId: string,
  context: ServiceToolContext,
  action: string,
  reason?: string,
) {
  return {
    ok: false,
    error: "SKILL_NOT_USER_MANAGEABLE",
    userId: context.userId,
    instanceId: context.instanceId,
    skillId,
    message: reason
      ? `技能 ${skillId} ${reason}：对话 Agent 只能${action}当前 scope 的用户私有技能，系统域/预置技能不可操作（与技能管理页权限一致）。`
      : `技能 ${skillId} 不存在、不属于当前 scope 或是系统域（预置）技能：对话 Agent 只能${action}当前 scope 的用户私有技能，与技能管理页权限一致。`,
    hint: "先用 skill.list 查看当前 scope 的私有技能与安装状态，确认 skillId 无误；系统提供的技能请用户在技能管理页处理。",
  };
}

/** 只允许 user 域：存在性 + domain + 墓碑判定（不校验 scope 归属，跨 scope 由服务层拒绝）。
 * status='deleted' 的技能已按 2026-10-08 裁决彻底移除，所有技能操作一律拒绝。 */
function userDomainSkillRow(skillId: string): { domain: string; status: string } | undefined {
  return sqlite
    .prepare("SELECT domain, status FROM agent_space_skills WHERE skill_id=?")
    .get(skillId) as { domain: string; status: string } | undefined;
}

/** user 域且未墓碑才可由对话 Agent 操作。 */
function isAgentManageableSkill(row: { domain: string; status: string } | undefined): boolean {
  return row !== undefined && row.domain === "user" && row.status !== "deleted";
}

function latestDraftSkillVersionId(scope: ReturnType<typeof skillToolScope>, skillId: string): string | null {
  const row = sqlite
    .prepare(
      `SELECT version_id FROM agent_space_skill_versions
       WHERE skill_id=? AND user_id=? AND project_id=? AND instance_id=? AND status='draft'
       ORDER BY version_number DESC LIMIT 1`,
    )
    .get(skillId, scope.userId, scope.projectId, scope.instanceId) as { version_id: string } | undefined;
  return row?.version_id ?? null;
}

async function listSkillTool(_input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const items = listPortalPrivateSkills(skillToolScope(context));
  return { ok: true, userId: context.userId, instanceId: context.instanceId, items };
}

async function installSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const scope = skillToolScope(context);
  const row = userDomainSkillRow(skillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "安装/启用");
  const releaseId = stringInput(input?.releaseId);
  if (releaseId) {
    return skillGuardRejection(skillId, context, "安装/启用", "是系统发布（releaseId 仅用于系统域发布，对话 Agent 只能安装私有技能版本）");
  }
  let versionId = stringInput(input?.versionId) || undefined;
  if (!versionId) {
    // 无显式版本：最新草稿版本优先（skill.create/skill.edit 后一轮启用生效）；
    // 无草稿时回退当前已批准版本。
    const skill = sqlite
      .prepare(
        `SELECT current_private_version_id FROM agent_space_skills
         WHERE skill_id=? AND domain='user' AND user_id=? AND project_id=? AND instance_id=?`,
      )
      .get(skillId, scope.userId, scope.projectId, scope.instanceId) as { current_private_version_id: string | null } | undefined;
    if (!skill) return skillGuardRejection(skillId, context, "安装/启用", "不属于当前 scope");
    versionId = latestDraftSkillVersionId(scope, skillId) ?? skill.current_private_version_id ?? undefined;
    if (!versionId) throw new Error(`skill ${skillId} has no versions to install`);
  }
  const target = resolveSkillInstallTarget(scope, skillId, undefined, versionId);
  if (target.source === "private") {
    const version = getSkillVersionRow(target.versionId);
    if (version.status === "draft") {
      portalApproveSkillVersion(skillToolCtx(context, "approve-version"), skillId, version.version_id);
    }
  }
  const agent = resolvePortalAgent(scope, stringInput(input?.agentId) || undefined);
  const ctx = skillToolCtx(context, "install");
  const installation = portalInstallSkill({
    ctx,
    agentId: agent.agentId,
    skillId,
    source: target.source,
    releaseId: target.releaseId,
    versionId: target.versionId,
    installedBy: ctx.actor,
  });
  await audit(context, {
    operation: "skill.install",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: installation.installation_id,
    requestBody: { skillId, versionId: target.versionId, agentId: agent.agentId },
    resultSummary: `installed skill ${skillId}@${target.versionId} on agent ${agent.agentId}`,
  });
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    agent,
    installation: { installationId: installation.installation_id, skillId: installation.skill_id, versionId: installation.version_id, status: installation.status },
    note: "技能已安装并启用，立即生效（无需确认）。",
  };
}

async function setSkillEnabledTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  if (typeof input?.enabled !== "boolean") throw new Error("enabled must be boolean");
  const scope = skillToolScope(context);
  const ctx = skillToolCtx(context, "set-enabled");
  if (input.enabled) {
    // 启用直接生效，无需确认（裁决 2/4）。
    const row = userDomainSkillRow(skillId);
    if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "启用");
    const agent = resolvePortalAgent(scope, stringInput(input?.agentId) || undefined);
    const result = portalSetInstalledSkillEnabled(ctx, agent.agentId, skillId, true);
    await audit(context, {
      operation: "skill.set_enabled",
      resourceType: "agent_space_agent_skill_installation",
      resourceId: result.installationId,
      requestBody: { skillId, enabled: true, agentId: agent.agentId },
      resultSummary: `enabled skill ${skillId}`,
    });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已启用，立即生效（无需确认）。" };
  }
  // 停用：走确认流（裁决 2）。
  const confirmation = await prepareBoundConfirmation(input, context, "skill.set_enabled");
  const boundSkillId = stringInput(confirmation.payload.skillId) || skillId;
  const row = userDomainSkillRow(boundSkillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(boundSkillId, context, "停用");
  const agent = resolvePortalAgent(scope, stringInput(confirmation.payload.agentId) || stringInput(input?.agentId) || undefined);
  const result = portalSetInstalledSkillEnabled(ctx, agent.agentId, boundSkillId, false);
  await confirmation.consume();
  await audit(context, {
    operation: "skill.set_enabled",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: result.installationId,
    requestBody: { skillId: boundSkillId, enabled: false, agentId: agent.agentId },
    resultSummary: `disabled skill ${boundSkillId}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已停用。" };
}

async function uninstallSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  // 卸载（页面语义=删除）：必须走确认流（裁决 2）；任务引用约束由后端
  // 既有行为保持（removeInstalledSkill 对 taskBindingCount>0 拒绝）。私有技能
  // 卸载即墓碑（2026-10-08 裁决「删除就消失」），技能本体从列表与目录彻底消失。
  const confirmation = await prepareBoundConfirmation(input, context, "skill.uninstall");
  const skillId = stringInput(confirmation.payload.skillId) || stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const scope = skillToolScope(context);
  const ctx = skillToolCtx(context, "uninstall");
  const row = userDomainSkillRow(skillId);
  if (!isAgentManageableSkill(row)) return skillGuardRejection(skillId, context, "卸载");
  const agent = resolvePortalAgent(scope, stringInput(confirmation.payload.agentId) || stringInput(input?.agentId) || undefined);
  const result = portalRemoveInstalledSkill(ctx, agent.agentId, skillId);
  await confirmation.consume();
  await audit(context, {
    operation: "skill.uninstall",
    resourceType: "agent_space_agent_skill_installation",
    resourceId: result.installationId,
    requestBody: { skillId, agentId: agent.agentId },
    resultSummary: `uninstalled skill ${skillId}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, agent, result, note: "技能已删除：该技能已从列表与目录彻底移除，不可找回；如需类似能力请重新创建。" };
}

async function editSkillTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const skillId = stringInput(input?.skillId);
  if (!skillId) throw new Error("skillId is required");
  const text = typeof input?.text === "string" ? input.text : "";
  if (!text.trim()) throw new Error("text is required");
  const name = stringInput(input?.name) || undefined;
  const description = stringInput(input?.description) || undefined;
  try {
    const result = await portalEditSkill({
      scope: skillToolScope(context),
      skillId,
      text,
      name,
      description,
      actor: `agent:${context.userId}`,
      idempotencyKey: `agent:skill-edit:${context.userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    });
    await audit(context, {
      operation: "skill.edit",
      resourceType: "agent_space_skill",
      resourceId: skillId,
      requestBody: { skillId, name: name ?? null },
      resultSummary: `edited private skill ${skillId}; new draft version ${result.version.version_number}`,
    });
    return {
      ok: true,
      userId: context.userId,
      instanceId: context.instanceId,
      skillId,
      version: { versionId: result.version.version_id, versionNumber: result.version.version_number, status: result.version.status },
      note: "已保存为新版本草案；可立即用 skill.install 启用生效（启用不需要确认）。",
    };
  } catch (error) {
    if (error instanceof AgentSpaceError && (error.code === "AGENT_SPACE_NOT_FOUND" || error.code === "AGENT_SPACE_SCOPE_MISMATCH")) {
      return skillGuardRejection(skillId, context, "编辑");
    }
    throw error;
  }
}

async function submitAssetVersionTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  const fileName = stringInput(input?.fileName);
  let base64 = stringInput(input?.base64);
  const filePath = stringInput(input?.filePath);
  if (!assetId || !fileName) throw new UserAssetError("ASSET_INVALID_CONTENT", "assetId, fileName and base64 (or filePath) are required");
  if (!base64 && filePath) {
    const base = await serviceWorkspaceBase(context);
    const absolute = path.resolve(base, filePath);
    if (absolute !== base && !absolute.startsWith(base + path.sep)) throw new UserAssetError("ASSET_INVALID_CONTENT", "filePath must stay inside the current workspace");
    const entry = await lstat(absolute).catch(() => null);
    if (!entry?.isFile() || entry.isSymbolicLink() || await realpath(absolute).catch(() => "") !== absolute) {
      throw new UserAssetError("ASSET_INVALID_CONTENT", "filePath must resolve to a regular file inside the current workspace without symbolic links");
    }
    base64 = (await readFile(absolute)).toString("base64");
  }
  if (!base64) throw new UserAssetError("ASSET_INVALID_CONTENT", "assetId, fileName and base64 (or filePath) are required");
  const run = await automationAssetRun(context);
  if (run) {
    assertAutomationOutputTarget(run, assetId, "commit");
  }
  const scope = assetScope(context);
  const saved = await uploadUserAssetVersion({
    ...scope,
    assetId,
    fileName,
    mimeType: stringInput(input?.mimeType),
    bytes: decodeAssetBase64(base64),
    expectedVersionId: typeof input?.expectedVersionId === "string"
      ? input.expectedVersionId
      : run?.run.outputVersionId ?? undefined,
    source: run ? "automation" : "conversation",
    conversationId: context.conversationId ?? null,
    taskId: run?.taskId ?? null,
    runId: context.runId ?? null,
    idempotencyKey: stringInput(input?.idempotencyKey),
  });
  await audit(context, {
    operation: "assets.version.commit",
    resourceType: "user_asset",
    resourceId: saved.assetId,
    requestBody: { assetId, fileName, expectedVersionId: input?.expectedVersionId ?? null, runId: context.runId ?? null },
    resultSummary: "versionId=" + (saved.currentVersionId || "") + "; source=" + (run ? "automation" : "conversation"),
  });
  return { ok: true, asset: publicAssetDescriptor(saved), version: saved.currentVersion ? publicAssetVersion(saved.currentVersion) : null };
}

async function saveConversationAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const fileName = stringInput(input?.fileName);
  const base64 = stringInput(input?.base64);
  if (!fileName || !base64) throw new UserAssetError("ASSET_INVALID_CONTENT", "fileName and base64 are required");
  const run = await automationAssetRun(context);
  if (run) {
    assertAutomationOutputTarget(run, stringInput(input?.assetId), "save");
  }
  let saved: Awaited<ReturnType<typeof saveConversationArtifactAsUserAsset>>;
  try {
    saved = await saveConversationArtifactAsUserAsset({
      ...assetScope(context),
      name: stringInput(input?.name),
      fileName,
      mimeType: stringInput(input?.mimeType),
      bytes: decodeAssetBase64(base64),
      assetId: stringInput(input?.assetId),
      // MCP permission authorizes ordinary conversation saves. The service
      // retains its confirmation guard for callers outside this capability.
      confirmedByUser: true,
      conversationId: context.conversationId ?? null,
      taskId: run?.taskId ?? null,
      runId: context.runId ?? null,
      idempotencyKey: stringInput(input?.idempotencyKey),
    });
  } catch (error) {
    // 结构化拒绝（而非抛出）：参照 artifacts.publish / spreadsheet.transform
    // 的 catch 范式。执行代理把裸 ASSET_NOT_FOUND 泛化成「保存能力不可用」
    // 并放弃交付（2026-10-07 镜像两轮复现）；给出可自纠的下一步。
    if (error instanceof UserAssetError && error.code === "ASSET_NOT_FOUND" && stringInput(input?.assetId)) {
      return {
        ok: false,
        error: "asset_not_found",
        userId: context.userId,
        instanceId: context.instanceId,
        assetId: stringInput(input?.assetId),
        message: `${stringInput(input?.assetId)} 不是已存在的用户资产 ID：传 assetId 表示「向已有资产追加版本」，查无该资产，已拒绝。`,
        hint: "若目标是新建文件资产：去掉 assetId，只传 fileName + base64（真实文件内容的 base64，不是占位符），工具会创建新资产；若目标是更新已有资产：先 assets.list 查到真实 assetId（asset_ 前缀 opaque ID）再重试。",
      };
    }
    throw error;
  }
  await audit(context, {
    operation: "assets.conversation.save",
    resourceType: "user_asset",
    resourceId: saved.assetId,
    requestBody: { assetId: input?.assetId ?? null, fileName, runId: context.runId ?? null },
    resultSummary: "versionId=" + (saved.currentVersionId || "") + "; source=" + (run ? "automation" : "conversation"),
  });
  return { ok: true, asset: publicAssetDescriptor(saved), version: saved.currentVersion ? publicAssetVersion(saved.currentVersion) : null };
}

async function saveAttachmentAsAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const attachmentId = stringInput(input?.attachmentId);
  if (!attachmentId) throw new UserAssetError("ASSET_INVALID_CONTENT", "attachmentId is required");
  await assertInteractiveAssetMutation(context, "promote conversation attachments");
  const { bytes, record } = await readAttachmentBytes({
    attachmentId,
    userId: context.userId,
    projectId: context.projectId,
    instanceId: context.instanceId,
  });
  const saved = await saveConversationAttachmentAsUserAsset({
    ...assetScope(context),
    name: stringInput(input?.name),
    fileName: record.fileName,
    mimeType: record.mimeType,
    bytes,
    assetId: stringInput(input?.assetId),
    // Calling this capability is permitted only after the user has clearly
    // asked to retain or automate the attachment in the current conversation.
    confirmedByUser: true,
    conversationId: context.conversationId ?? record.conversationId,
    idempotencyKey: stringInput(input?.idempotencyKey) ?? `attachment-save:${attachmentId}`,
  });
  await audit(context, {
    operation: "assets.attachment.save",
    resourceType: "user_asset",
    resourceId: saved.assetId,
    requestBody: { attachmentId, assetId: input?.assetId ?? null },
    resultSummary: "versionId=" + (saved.currentVersionId || "") + "; source=upload",
  });
  return { ok: true, asset: publicAssetDescriptor(saved), version: saved.currentVersion ? publicAssetVersion(saved.currentVersion) : null };
}

async function renameAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  const name = stringInput(input?.name);
  if (!assetId || !name) throw new UserAssetError("ASSET_NOT_FOUND", "assetId and name are required");
  await assertInteractiveAssetMutation(context, "rename");
  const saved = await renameUserAsset({ ...assetScope(context), assetId, name });
  await audit(context, {
    operation: "assets.rename", resourceType: "user_asset", resourceId: saved.assetId,
    requestBody: { assetId, name }, resultSummary: "renamed",
  });
  return { ok: true, asset: publicAssetDescriptor(saved) };
}

async function archiveAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const assetId = stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  await assertInteractiveAssetMutation(context, "archive");
  const saved = await archiveUserAsset({ ...assetScope(context), assetId });
  await audit(context, {
    operation: "assets.archive", resourceType: "user_asset", resourceId: saved.assetId,
    requestBody: { assetId }, resultSummary: "archived",
  });
  return { ok: true, asset: publicAssetDescriptor(saved) };
}

async function deleteAssetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  await assertInteractiveAssetMutation(context, "delete");
  const confirmation = await prepareBoundConfirmation(input, context, "assets.delete");
  const assetId = stringInput(confirmation.payload.assetId) || stringInput(input?.assetId);
  if (!assetId) throw new UserAssetError("ASSET_NOT_FOUND", "assetId is required");
  const deleted = await deleteUserAsset({ ...assetScope(context), assetId });
  await confirmation.consume();
  await audit(context, {
    operation: "assets.delete", resourceType: "user_asset", resourceId: deleted.assetId,
    requestBody: { assetId }, resultSummary: "deletedVersions=" + deleted.deletedVersions,
  });
  return { ok: true, ...deleted };
}

type AutomationAssetRunContext = {
  taskId: string;
  run: NonNullable<Awaited<ReturnType<typeof getAutomationTaskRun>>>;
  revision: NonNullable<Awaited<ReturnType<typeof listAutomationTaskRevisions>>>[number];
};

async function automationAssetRun(context: ServiceToolContext): Promise<AutomationAssetRunContext | null> {
  if (!context.runId) return null;
  const run = await getAutomationTaskRun({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    runId: context.runId,
  });
  if (!run || run.status !== "running") throw new UserAssetError("ASSET_LEASE_LOST", "automation run is not active");
  const task = await getAutomationTask({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    taskId: run.taskId,
  });
  if (!task) throw new UserAssetError("ASSET_LEASE_LOST", "automation task is unavailable");
  const revisions = await listAutomationTaskRevisions({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    taskId: run.taskId,
  });
  const revision = revisions.find((item) => item.revisionId === run.revisionId);
  if (!revision) throw new UserAssetError("ASSET_LEASE_LOST", "automation revision is unavailable");
  return { taskId: run.taskId, run, revision };
}

async function assertInteractiveAssetMutation(context: ServiceToolContext, operation: string): Promise<void> {
  const run = await automationAssetRun(context);
  if (run) {
    throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `scheduled automation cannot ${operation} assets`);
  }
}

function assertAutomationOutputTarget(run: AutomationAssetRunContext, assetId: string | undefined, operation: "commit" | "save"): void {
  const output = run.revision.output;
  if (output.mode === "update") {
    if (!assetId || output.assetId !== assetId || run.run.outputAssetId !== assetId) {
      throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `${operation} target is not bound to the run`);
    }
    return;
  }
  if (operation === "commit" || assetId) {
    throw new UserAssetError("AUTOMATION_ASSET_BINDING_INVALID", `${operation} requires the declared output policy`);
  }
}

function assetScope(context: ServiceToolContext) {
  return { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId };
}

function decodeAssetBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) {
    throw new UserAssetError("ASSET_INVALID_CONTENT", "base64 payload is invalid");
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length) throw new UserAssetError("ASSET_INVALID_CONTENT", "asset is empty");
  return bytes;
}

function publicAssetDescriptor(asset: Awaited<ReturnType<typeof getUserAsset>> | Awaited<ReturnType<typeof createUserAsset>>): unknown {
  if (!asset) return null;
  return {
    assetId: asset.assetId,
    name: asset.name,
    status: asset.status,
    currentVersionId: asset.currentVersionId,
    currentVersion: asset.currentVersion ? publicAssetVersion(asset.currentVersion) : null,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    archivedAt: asset.archivedAt,
  };
}

function publicAssetVersion(version: Awaited<ReturnType<typeof readCurrentUserAsset>>["descriptor"]): unknown {
  const safe = { ...version } as Record<string, unknown>;
  delete safe.storagePath;
  return safe;
}

async function readConversationHistory(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const conversationId = stringInput(input?.conversationId) || context.conversationId;
  if (!conversationId) {
    return {
      ok: false,
      userId: context.userId,
      instanceId: context.instanceId,
      reason: "conversationId is unavailable",
      messages: [],
    };
  }
  const limit = clampInteger(input?.limit, 1, 50, 12);
  const rows = await db
    .select()
    .from(conversationMessages)
    .where(and(
      eq(conversationMessages.userId, context.userId),
      eq(conversationMessages.instanceId, context.instanceId),
      eq(conversationMessages.conversationId, conversationId)
    ))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(limit);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    conversationId,
    count: rows.length,
    messages: rows.reverse().map((row) => ({
      role: row.role,
      content: compactToolText(row.content),
      createdAt: row.createdAt,
    })),
  };
}

/**
 * 2026-10-19 用户裁决：Agent 对话整理（列表/改名/标签/删除）。会话元数据住在
 * Portal 镜像库，经 connector 反向通道（conversation.organize）由 Portal 侧按
 * connector 注册身份反查 Portal 主体并逐条校验归属后写库；删除走绑定确认
 * （prepareBoundConfirmation），Portal 侧另有 confirm 不变量、单次 20 条上限与软删除。
 */
async function organizeConversationsTool(
  action: "list" | "rename" | "label" | "delete",
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext,
) {
  const payload: Record<string, unknown> = { action };
  let confirmation: Awaited<ReturnType<typeof prepareBoundConfirmation>> | null = null;
  if (action === "list") {
    payload.limit = clampInteger(input?.limit, 1, 200, 50);
    const query = stringInput(input?.query);
    if (query) payload.query = query;
  } else if (action === "rename" || action === "label") {
    payload.items = Array.isArray(input?.items) ? input.items : [];
  } else {
    // 服务层强制确认（2026-10-19：首轮验证中模型自行 confirm=true 跳过确认，
    // 改为与 automation.delete 同款的绑定确认——无有效 confirmationId 无法执行）。
    confirmation = await prepareBoundConfirmation(input, context, "conversation.delete");
    const confirmedIds = Array.isArray(confirmation.payload.conversationIds)
      ? (confirmation.payload.conversationIds as unknown[]).map((id) => String(id))
      : [];
    if (!confirmedIds.length) throw new Error("conversationIds is required");
    payload.conversationIds = confirmedIds;
    payload.confirm = true;
  }
  const data = await requestPortalConversationOrganize(context.instanceId, payload) as {
    items?: unknown[];
    nextCursor?: string | null;
    renamed?: number;
    assigned?: number;
    deleted?: number;
    failed?: string[];
  };
  // Portal 侧全部失败（deleted=0）时不消费确认，允许修正后重试。
  if (confirmation && (data?.deleted ?? 0) > 0) await confirmation.consume();
  const doneCount = action === "rename" ? data?.renamed : action === "label" ? data?.assigned : data?.deleted;
  await audit(context, {
    operation: action === "label" ? "conversation.label.assign" : `conversation.${action}`,
    resourceType: "portal_conversation",
    resourceId: context.instanceId,
    requestBody: action === "delete" ? { conversationIds: payload.conversationIds } : undefined,
    resultSummary: action === "list"
      ? `listed ${data?.items?.length ?? 0} conversations`
      : `${action} done=${doneCount ?? 0} failed=${data?.failed?.length ?? 0}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...data };
}

async function readPendingConfirmations(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const conversationId = stringInput(input?.conversationId) || context.conversationId;
  const limit = clampInteger(input?.limit, 1, 50, 20);
  const rows = await db
    .select()
    .from(pendingSandboxConfirmations)
    .where(and(
      eq(pendingSandboxConfirmations.userId, context.userId),
      eq(pendingSandboxConfirmations.instanceId, context.instanceId),
      eq(pendingSandboxConfirmations.status, "pending")
    ))
    .orderBy(desc(pendingSandboxConfirmations.createdAt))
    .limit(limit);
  const now = Date.now();
  const confirmations = rows
    .filter((row) => new Date(row.expiresAt).getTime() > now)
    .filter((row) => !conversationId || (row.conversationId ?? "") === conversationId)
    .map((row) => ({
      confirmationId: row.id,
      operation: row.operation,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      requestBody: safeJson(row.requestBody),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }));
  // 摩擦修复（2026-09-03）：用户消息已是显式确认时，pending 里 createdAt 早于
  // 该消息的草案可直接执行——把路径显式告诉模型，避免弱模型每轮重复注册新
  // 草案导致时序校验永远不满足（确认死循环）。
  let actionHint: string | undefined;
  if (confirmations.length > 0) {
    const latest = await latestUserMessage(context);
    if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
      const ready = confirmations.find((row) => new Date(row.createdAt).getTime() < new Date(latest.createdAt).getTime());
      if (ready) {
        actionHint = ready.operation === "method_changes.apply"
          ? `用户当前消息已确认草案 ${ready.confirmationId}（注册早于该确认）：立即调用 ${ready.operation}，传入 {confirmedByUser:true, confirmationId:"${ready.confirmationId}"}；服务端会从已确认草案恢复 candidateId、strategyPatch 等字段，不要注册新草案，也不要再次要求用户确认。`
          : `用户当前消息已确认草案 ${ready.confirmationId}（注册早于该确认）：立即调用 ${ready.operation}，传入 {confirmedByUser:true, confirmationId:"${ready.confirmationId}"}；服务端按已确认草案执行，不要注册新草案，也不要再次要求用户确认。`;
      }
    }
  }
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    conversationId: conversationId || null,
    count: confirmations.length,
    confirmations,
    ...(actionHint ? { actionHint } : {}),
  };
}

async function confirmOnboardingPortfolio(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "onboarding.confirm_portfolio");
  const payload = confirmation.payload;
  const holdingInputs = normalizeOnboardingAssetList(payload.holdings);
  const watchInputs = normalizeOnboardingAssetList(payload.watchlist);
  if (!holdingInputs.length && !watchInputs.length) throw new Error("至少需要一个持仓或观察仓标的");
  const missingCodes = [
    ...findOnboardingAssetsMissingCode("holding", holdingInputs),
    ...findOnboardingAssetsMissingCode("watchlist", watchInputs),
  ];
  if (missingCodes.length > 0) {
    throw new Error(`持仓和观察仓写入前必须补齐 6 位证券代码: ${JSON.stringify(missingCodes)}`);
  }

  // Shared executor (services/onboarding.ts) enforces the strict code-first
  // merge; this channel only wires confirmation, audit, and the response.
  const { state: nextState, holdings, watchlist: watchItems } = await applyOnboardingPortfolioConfirmation({
    userId: context.userId,
    instanceId: context.instanceId,
    projectId: context.projectId,
    holdings: holdingInputs,
    watchlist: watchInputs,
    notes: stringInput(payload.notes),
  });
  await confirmation.consume();
  await audit(context, {
    operation: "onboarding.confirm_portfolio",
    resourceType: "onboarding_state",
    resourceId: "portfolio",
    requestBody: input,
    resultSummary: `confirmed portfolio holdings=${holdingInputs.length}; watchlist=${watchInputs.length}; current=style`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    state: nextState,
    holdings,
    watchlist: watchItems,
    ...artifactPublicationFields(publication),
  };
}

const DRAFT_OPERATIONS = new Set([
  "onboarding.draft.get",
  "onboarding.draft.upsert_step",
  "onboarding.draft.request_confirmation",
]);

const DIRECT_AUTOMATION_OPERATIONS = new Set([
  "assets.list",
  "automation.list",
  "automation.get",
  "automation.create",
  "automation.update",
  "automation.activate",
  "automation.pause",
]);

function requireDraftConversation(context: ServiceToolContext) {
  if (!context.conversationId) throw new Error("conversationId is required for onboarding drafts");
  return {
    userId: context.userId,
    instanceId: context.instanceId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    conversationId: context.conversationId,
  };
}

function draftStep(input: Record<string, unknown> | undefined): DraftStepKey {
  const step = stringInput(input?.step);
  if (step !== "portfolio" && step !== "style" && step !== "review_schedule" && step !== "market_watch_schedule" && step !== "notification" && step !== "watch_rules") {
    throw new Error(`非法 onboarding 草稿步骤: ${String(step ?? "")}`);
  }
  return step;
}

async function readOnboardingDraft(context: ServiceToolContext) {
  const draft = await getOnboardingDraft(context);
  return { ok: true, userId: context.userId, instanceId: context.instanceId, draft };
}

async function upsertOnboardingDraft(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = requireDraftConversation(context);
  const payload = asRecord(input?.payload);
  const draft = await upsertOnboardingDraftStep(scope, {
    draftId: stringInput(input?.draftId),
    step: draftStep(input),
    payload,
  });
  await audit(context, {
    operation: "onboarding.draft.upsert_step",
    resourceType: "onboarding_draft",
    resourceId: draft.id,
    requestBody: input,
    resultSummary: `draft=${draft.id}; step=${String(input?.step)}; revision=${draft.revision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, draft };
}

async function requestOnboardingDraftStepConfirmation(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = requireDraftConversation(context);
  const draftId = stringInput(input?.draftId);
  if (!draftId) throw new Error("draftId is required");
  const requested = await requestOnboardingDraftConfirmation(scope, {
    draftId,
    step: draftStep(input),
    revision: Number(input?.revision),
    sandbox: mcpSandboxContext(context, `mcp-onboarding-draft-request:${Date.now()}`),
  });
  await audit(context, {
    operation: "onboarding.draft.request_confirmation",
    resourceType: "onboarding_draft_step",
    resourceId: `${requested.draftId}:${requested.step}:${requested.revision}`,
    requestBody: input,
    resultSummary: `draft confirmation requested step=${requested.step}; revision=${requested.revision}`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...requested };
}






async function addWatchlist(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "watchlist.add");
  const payload = confirmation.payload;
  const name = stringInput(payload.name ?? payload.stockName);
  const code = stringInput(payload.code ?? payload.stockCode);
  if (!code) throw new Error("缺少 6 位股票代码；请先通过外部数据 MCP 或用户确认完成代码解析");
  if (!/^\d{6}$/.test(code)) throw new Error("stockCode 必须是 6 位数字代码（如 600519），不带 sh/sz 前缀");
  const stockCode = code;
  const existing = await watchlistBackend.find(context.userId, context.instanceId, stockCode);
  if (existing) {
    await confirmation.consume();
    return { ok: false, error: `${existing.name}(${stockCode}) 已在自选池中`, userId: context.userId };
  }
  const stockName = name || stockCode;
  const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  await watchlistBackend.add(context.userId, context.instanceId, {
    code: stockCode,
    name: stockName,
    reason: normalizeWatchlistReason(stringInput(payload.reason) || "AI 助手根据对话加入"),
    source: "ai_conversation",
    expectedRevision,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "watchlist.add",
    resourceType: "watchlist",
    resourceId: stockCode,
    requestBody: input,
    resultSummary: `added ${stockName}(${stockCode})`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    message: `已添加 ${stockName}(${stockCode}) 到自选池`,
    stockCode,
    stockName,
    ...artifactPublicationFields(publication),
  };
}

interface WatchlistBatchItem {
  code: string;
  name: string;
  reason: string;
}

/** watchlist.add_many 草案/执行的条目归一化：每项必须含 6 位 code，name/reason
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

/** 2026-10-09 fresh 微信录入回归：10 只截图录入迫使模型串行登记/执行 19 次单只
 * watchlist.add，两轮撞上交互 maxSteps=20 后以 MASTRA_EMPTY_RESPONSE 死掉（用户
 * 「确认了几次没反应」）。批量操作把 N 只收敛为 1 次登记 + 1 次执行；已在自选池
 * 的条目跳过并在结果里明示，不再让重复条目把整批打回。 */
async function addWatchlistMany(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "watchlist.add_many");
  const payload = confirmation.payload;
  const items = normalizeWatchlistBatchItems(payload.items);
  const added: Array<{ code: string; name: string }> = [];
  const skipped: Array<{ code: string; name: string; reason: string }> = [];
  for (const item of items) {
    const existing = await watchlistBackend.find(context.userId, context.instanceId, item.code);
    if (existing) {
      skipped.push({ code: item.code, name: existing.name, reason: "已在自选池" });
      continue;
    }
    // 每只写入前重读版本：watchlist 每次写入都会推进 revision，批量内沿用首读值
    // 会被乐观锁误拒（与单只 add 的时序语义一致）。
    const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
    await watchlistBackend.add(context.userId, context.instanceId, {
      code: item.code,
      name: item.name,
      reason: normalizeWatchlistReason(item.reason),
      source: "ai_conversation",
      expectedRevision,
    });
    added.push({ code: item.code, name: item.name });
  }
  await confirmation.consume();
  await audit(context, {
    operation: "watchlist.add_many",
    resourceType: "watchlist",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `added=${added.length}; skipped=${skipped.length}`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    addedCount: added.length,
    skippedCount: skipped.length,
    added,
    skipped,
    message: added.length > 0
      ? `已添加 ${added.length} 只到自选池${skipped.length > 0 ? `；${skipped.length} 只已在自选池，跳过：${skipped.map((item) => `${item.name}(${item.code})`).join("、")}` : ""}`
      : "没有新增：所有条目都已在自选池中",
    ...artifactPublicationFields(publication),
  };
}

async function setPlan(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "plans.set");
  const payload = confirmation.payload;
  const stockCode = stringInput(payload.stockCode ?? payload.code);
  if (!stockCode) throw new Error("缺少股票代码");
  if (!/^\d{6}$/.test(stockCode)) throw new Error("stockCode 必须是 6 位数字代码（如 600519），不带 sh/sz 前缀");
  const stockName = stringInput(payload.stockName ?? payload.name) || stockCode;
  const existing = await planBackend.find(context.userId, context.instanceId, stockCode);
  const expectedRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  await planBackend.upsert(context.userId, context.instanceId, {
    code: stockCode,
    name: stockName,
    support: numberOrExisting(payload.support, existing?.support),
    resistance: numberOrExisting(payload.resistance, existing?.resistance),
    targetPrice: numberOrExisting(payload.targetPrice, existing?.targetPrice),
    stopLoss: numberOrExisting(payload.stopLoss, existing?.stopLoss),
    notes: payload.notes !== undefined ? stringInput(payload.notes) ?? null : existing?.notes ?? null,
    watchConditions: Array.isArray(payload.watchConditions) ? payload.watchConditions as any : existing?.watchConditions,
    linkedAlertRuleIds: Array.isArray(payload.linkedAlertRuleIds) ? payload.linkedAlertRuleIds.map(String) : existing?.linkedAlertRuleIds,
    planType: stringInput(payload.planType) || existing?.planType || "manual",
    strategyKey: payload.strategyKey !== undefined ? stringInput(payload.strategyKey) : existing?.strategyKey ?? null,
    expectedRevision,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "plans.set",
    resourceType: "stock_plan",
    resourceId: stockCode,
    requestBody: input,
    resultSummary: `${existing ? "updated" : "created"} ${stockName}(${stockCode})`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    message: `${stockName}(${stockCode}) 预案已${existing ? "更新" : "创建"}`,
    ...artifactPublicationFields(publication),
  };
}

async function setPlanConditions(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "plans.watch_conditions");
  const payload = confirmation.payload;
  const stockCode = stringInput(payload.stockCode ?? payload.code);
  if (!stockCode) throw new Error("缺少股票代码");
  if (!Array.isArray(payload.conditions)) throw new Error("conditions 必须是数组");
  const result = await setPlanWatchConditions({
    userId: context.userId,
    instanceId: context.instanceId,
    stockCode,
    stockName: stringInput(payload.stockName ?? payload.name),
    conditions: payload.conditions as PlanWatchConditionInput[],
  });
  await confirmation.consume();
  await audit(context, {
    operation: "plans.watch_conditions",
    resourceType: "stock_plan",
    resourceId: stockCode,
    requestBody: input,
    resultSummary: `updated ${result.conditionCount} conditions for ${result.stockName}(${result.stockCode})`,
  });
  const publication: WorkspaceArtifactPublication = { artifacts: [], failures: [] };
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...result, ...artifactPublicationFields(publication) };
}

async function proposeMethodChange(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "method_changes.propose");
  const payload = confirmation.payload;
  const proposedChange = stringInput(payload.proposedChange);
  const reason = stringInput(payload.reason);
  if (!proposedChange || !reason) throw new Error("缺少 proposedChange 或 reason");
  const created = await methodChangeBackend.propose({
    userId: context.userId,
    instanceId: context.instanceId,
    sourceReviewId: stringInput(payload.sourceReviewId),
    sourceType: stringInput(payload.sourceType) || "review",
    proposedChange,
    reason,
    affectedResource: stringInput(payload.affectedResource) || "methodology_profile",
  });
  await confirmation.consume();
  await audit(context, {
    operation: "method_changes.propose",
    resourceType: "method_change_candidate",
    resourceId: String(created.id),
    requestBody: input,
    resultSummary: "proposed method change",
  });
  const strategy = await readMastraStrategyProjection(context);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    candidate: created,
    strategyRevision: strategy?.last_confirmed_at ?? null,
  };
}

type StrategyPatch = {
  profile?: NonNullable<StrategyYaml["profile"]>;
  allocation?: Record<string, unknown>;
  position_roles?: Record<string, unknown>;
  buy_rules?: unknown[];
  sell_rules?: unknown[];
  rebalance_rules?: unknown[];
  risk_rules?: unknown[];
  do_not_do_rules?: string[];
  decision_boundaries?: Record<string, unknown>;
  notes?: string;
};

const STRATEGY_PATCH_KEYS = new Set([
  "profile",
  "allocation",
  "positionRoles",
  "buyRules",
  "sellRules",
  "rebalanceRules",
  "riskRules",
  "doNotDoRules",
  "decisionBoundaries",
  "notes",
]);

const STRATEGY_PROFILE_INPUT_KEYS: Record<string, string> = {
  style: "style",
  selectedStylePack: "selected_style_pack",
  customStyleEnabled: "custom_style_enabled",
  riskPreference: "risk_preference",
  investmentHorizon: "investment_horizon",
  markets: "markets",
  userMode: "user_mode",
  investorSegment: "investor_segment",
  decisionCadence: "decision_cadence",
  preferredAssets: "preferred_assets",
};

function strategyPatchRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`strategyPatch.${field} 必须是对象`);
  }
  return { ...(value as Record<string, unknown>) };
}

function strategyPatchArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`strategyPatch.${field} 必须是数组`);
  return [...value];
}

function normalizeStrategyPatch(value: unknown): StrategyPatch {
  const raw = asRecord(value);
  const unknownKeys = Object.keys(raw).filter((key) => !STRATEGY_PATCH_KEYS.has(key));
  if (unknownKeys.length > 0) throw new Error(`strategyPatch 包含不支持的字段: ${unknownKeys.join(", ")}`);
  if (Object.keys(raw).length === 0) throw new Error("strategyPatch 不能为空");

  const patch: StrategyPatch = {};
  if (raw.profile !== undefined) {
    const profile = strategyPatchRecord(raw.profile, "profile");
    const unknownProfileKeys = Object.keys(profile).filter((key) => !STRATEGY_PROFILE_INPUT_KEYS[key]);
    if (unknownProfileKeys.length > 0) {
      throw new Error(`strategyPatch.profile 包含不支持的字段: ${unknownProfileKeys.join(", ")}`);
    }
    patch.profile = Object.fromEntries(
      Object.entries(profile).map(([key, item]) => [STRATEGY_PROFILE_INPUT_KEYS[key], item]),
    ) as NonNullable<StrategyYaml["profile"]>;
  }
  if (raw.allocation !== undefined) patch.allocation = strategyPatchRecord(raw.allocation, "allocation");
  if (raw.positionRoles !== undefined) patch.position_roles = strategyPatchRecord(raw.positionRoles, "positionRoles");
  if (raw.buyRules !== undefined) patch.buy_rules = strategyPatchArray(raw.buyRules, "buyRules");
  if (raw.sellRules !== undefined) patch.sell_rules = strategyPatchArray(raw.sellRules, "sellRules");
  if (raw.rebalanceRules !== undefined) patch.rebalance_rules = strategyPatchArray(raw.rebalanceRules, "rebalanceRules");
  if (raw.riskRules !== undefined) patch.risk_rules = strategyPatchArray(raw.riskRules, "riskRules");
  if (raw.doNotDoRules !== undefined) {
    const rules = strategyPatchArray(raw.doNotDoRules, "doNotDoRules");
    if (!rules.every((item) => typeof item === "string")) throw new Error("strategyPatch.doNotDoRules 必须是字符串数组");
    patch.do_not_do_rules = rules as string[];
  }
  if (raw.decisionBoundaries !== undefined) {
    patch.decision_boundaries = strategyPatchRecord(raw.decisionBoundaries, "decisionBoundaries");
  }
  if (raw.notes !== undefined) {
    if (typeof raw.notes !== "string") throw new Error("strategyPatch.notes 必须是字符串");
    patch.notes = raw.notes;
  }
  return patch;
}

function mergeStrategyPatch(
  existing: StrategyYaml,
  patch: StrategyPatch,
  now: string,
  confirmationId: string,
  candidateId: string,
): StrategyYaml {
  const next: StrategyYaml = {
    ...existing,
    last_confirmed_at: now,
    last_confirmed_by: "user",
    last_confirmation_id: confirmationId,
    last_method_change_candidate_id: candidateId,
  };
  if (patch.profile) next.profile = { ...(existing.profile ?? {}), ...patch.profile };
  if (patch.allocation) next.allocation = { ...(existing.allocation ?? {}), ...patch.allocation };
  if (patch.position_roles) next.position_roles = { ...(existing.position_roles ?? {}), ...patch.position_roles };
  if (patch.buy_rules) next.buy_rules = patch.buy_rules;
  if (patch.sell_rules) next.sell_rules = patch.sell_rules;
  if (patch.rebalance_rules) next.rebalance_rules = patch.rebalance_rules;
  if (patch.risk_rules) next.risk_rules = patch.risk_rules;
  if (patch.do_not_do_rules) next.do_not_do_rules = patch.do_not_do_rules;
  if (patch.decision_boundaries) {
    next.decision_boundaries = { ...(existing.decision_boundaries ?? {}), ...patch.decision_boundaries };
  }
  if (patch.notes !== undefined) next.notes = patch.notes;
  return next;
}

async function readMastraStrategyProjection(context: ServiceToolContext): Promise<StrategyYaml | null> {
  const rows = await db.select().from(mastraProjectProfiles).where(and(
    eq(mastraProjectProfiles.userId, context.userId),
    eq(mastraProjectProfiles.projectId, context.projectId || DEFAULT_PROJECT_ID),
    eq(mastraProjectProfiles.instanceId, context.instanceId),
  )).limit(1);
  if (!rows[0]) return null;
  try {
    const value = JSON.parse(rows[0].profileJson) as Record<string, unknown>;
    const profile = (value.profile && typeof value.profile === "object" ? value.profile : value) as Record<string, unknown>;
    // Omit absent profile keys instead of emitting `key: undefined` so
    // round-trip reads stay deep-equal to what callers wrote.
    const nextProfile: NonNullable<StrategyYaml["profile"]> = { markets: [] };
    if (typeof profile.style === "string") nextProfile.style = profile.style;
    const selectedStylePack = profile.selected_style_pack ?? profile.selectedStylePack;
    if (typeof selectedStylePack === "string") nextProfile.selected_style_pack = selectedStylePack;
    const riskPreference = profile.risk_preference ?? profile.riskPreference;
    if (typeof riskPreference === "string") nextProfile.risk_preference = riskPreference;
    const investmentHorizon = profile.investment_horizon ?? profile.investmentHorizon;
    if (typeof investmentHorizon === "string") nextProfile.investment_horizon = investmentHorizon;
    if (Array.isArray(profile.markets)) nextProfile.markets = profile.markets as string[];
    return {
      profile: nextProfile,
      allocation: (value.allocation && typeof value.allocation === "object" ? value.allocation : {}) as Record<string, unknown>,
      position_roles: (value.position_roles ?? value.positionRoles ?? {}) as Record<string, unknown>,
      buy_rules: Array.isArray(value.buy_rules ?? value.buyRules) ? (value.buy_rules ?? value.buyRules) as unknown[] : [],
      sell_rules: Array.isArray(value.sell_rules ?? value.sellRules) ? (value.sell_rules ?? value.sellRules) as unknown[] : [],
      rebalance_rules: Array.isArray(value.rebalance_rules ?? value.rebalanceRules) ? (value.rebalance_rules ?? value.rebalanceRules) as unknown[] : [],
      risk_rules: Array.isArray(value.risk_rules ?? value.riskRules) ? (value.risk_rules ?? value.riskRules) as unknown[] : [],
      do_not_do_rules: Array.isArray(value.do_not_do_rules ?? value.doNotDoRules) ? (value.do_not_do_rules ?? value.doNotDoRules) as string[] : [],
      decision_boundaries: (value.decision_boundaries ?? value.decisionBoundaries ?? {}) as Record<string, unknown>,
      notes: typeof value.notes === "string" ? value.notes : undefined,
      last_confirmed_at: rows[0].sourceRevision ?? undefined,
      last_confirmed_by: typeof value.last_confirmed_by === "string" ? value.last_confirmed_by : undefined,
      last_confirmation_id: typeof value.last_confirmation_id === "string" ? value.last_confirmation_id : undefined,
      last_method_change_candidate_id: typeof value.last_method_change_candidate_id === "string"
        ? value.last_method_change_candidate_id
        : undefined,
    };
  } catch (error) {
    throw new Error(`MASTRA_PROJECTION_INVALID: strategy profile payload is invalid: ${(error as Error).message}`);
  }
}

async function writeMastraStrategyProjection(context: ServiceToolContext, strategy: StrategyYaml): Promise<void> {
  const now = new Date().toISOString();
  const projectId = context.projectId || DEFAULT_PROJECT_ID;
  const existing = await db.select().from(mastraProjectProfiles).where(and(
    eq(mastraProjectProfiles.userId, context.userId), eq(mastraProjectProfiles.projectId, projectId), eq(mastraProjectProfiles.instanceId, context.instanceId),
  )).limit(1);
  // Merge with the raw existing payload so sibling projection domains stored
  // in the same row (for example tradingStrategies) survive strategy writes.
  let base: Record<string, unknown> = {};
  if (existing[0]) {
    try {
      const parsed = JSON.parse(existing[0].profileJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) base = parsed;
    } catch {
      // Invalid existing payload: replace wholesale instead of failing the write.
    }
  }
  const payload = JSON.stringify({ ...base, ...strategy });
  const values = {
    userId: context.userId, projectId, instanceId: context.instanceId, profileJson: payload,
    sourcePath: "service-owned://strategy", sourceChecksum: `service:${now}`, sourceRevision: strategy.last_confirmed_at ?? now,
    migrationBatchId: "service-owned", createdAt: existing[0]?.createdAt ?? now, updatedAt: now,
  };
  if (existing[0]) await db.update(mastraProjectProfiles).set(values).where(and(
    eq(mastraProjectProfiles.userId, context.userId), eq(mastraProjectProfiles.projectId, projectId), eq(mastraProjectProfiles.instanceId, context.instanceId),
  ));
  else await db.insert(mastraProjectProfiles).values(values);
}

async function planMethodChangeApplication(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const candidateId = stringInput(input?.candidateId);
  if (!candidateId) throw new Error("candidateId 是必填项");
  const candidate = await methodChangeBackend.get(context.userId, context.instanceId, candidateId);
  if (!candidate) throw new Error("方法变更候选不存在");

  const current = await readMastraStrategyProjection(context);
  if (!current) throw new Error("当前策略配置不存在，无法采用方法变更");
  const patch = normalizeStrategyPatch(input?.strategyPatch);
  const confirmationId = stringInput(input?.confirmationId);
  if (candidate.status === "confirmed") {
    if (
      current.last_method_change_candidate_id === candidateId
      && current.last_confirmation_id === confirmationId
    ) {
      return { candidate, current, patch, changedFields: Object.keys(patch), alreadyApplied: true };
    }
    throw new Error(`方法变更候选当前状态为 ${candidate.status}，不能重复采用`);
  }
  if (candidate.status !== "proposed") throw new Error(`方法变更候选当前状态为 ${candidate.status}，不能重复采用`);
  const expectedRevision = input?.expectedLastConfirmedAt;
  if (expectedRevision !== undefined && (expectedRevision ?? null) !== (current.last_confirmed_at ?? null)) {
    throw new Error("策略配置已发生变化，请重新读取策略并生成采用草案");
  }
  return { candidate, current, patch, changedFields: Object.keys(patch), alreadyApplied: false };
}

async function applyMethodChange(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "method_changes.apply");
  const plan = await planMethodChangeApplication(confirmation.payload, context);
  const candidateId = plan.candidate.id;
  const now = new Date().toISOString();
  let saved = plan.current;
  let confirmedCandidate = plan.candidate;
  if (!plan.alreadyApplied) {
    const next = mergeStrategyPatch(plan.current, plan.patch, now, confirmation.confirmationId, candidateId);
    await writeMastraStrategyProjection(context, next);
    const savedStrategy = await readMastraStrategyProjection(context);
    if (
      savedStrategy?.last_confirmed_at !== now
      || savedStrategy.last_confirmation_id !== confirmation.confirmationId
      || savedStrategy.last_method_change_candidate_id !== candidateId
    ) {
      await writeMastraStrategyProjection(context, plan.current);
      throw new Error("策略写入后回读校验失败，已恢复原策略");
    }
    saved = savedStrategy;

    try {
      const decidedCandidate = await methodChangeBackend.decide({
        userId: context.userId,
        instanceId: context.instanceId,
        id: candidateId,
        status: "confirmed",
        decisionNote: stringInput(input?.decisionNote) || "已采用并写入 config/strategy.yaml",
      });
      if (!decidedCandidate) throw new Error("方法变更候选不存在");
      confirmedCandidate = decidedCandidate;
    } catch (error) {
      await writeMastraStrategyProjection(context, plan.current);
      throw error;
    }
  }

  const appliedRevision = saved.last_confirmed_at ?? now;
  // (E8) workspace change-log append retired; the audit entry below is the durable record.
  await audit(context, {
    operation: "method_changes.apply",
    resourceType: "method_change_candidate",
    resourceId: candidateId,
    requestBody: input,
    resultSummary: `applied method change candidate fields=${plan.changedFields.join(",")}`,
  });
  // G17: config file snapshots are not user deliverables; mastra writes via projections.
  const publication = { artifacts: [], failures: [] };
  await confirmation.consume();
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    candidate: confirmedCandidate,
    strategy: saved,
    changedFields: plan.changedFields,
    ...artifactPublicationFields(publication),
  };
}

function userPreferenceChangeInput(input: Record<string, unknown> | undefined): UserPreferenceChangeInput {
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

async function applyUserPreferences(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "preferences.apply");
  const store: UserPreferenceStore = new MastraUserPreferenceStore(context.userId, context.instanceId, context.projectId || DEFAULT_PROJECT_ID);
  const result = await applyUserPreferenceChange(store, userPreferenceChangeInput(confirmation.payload));
  if (store.appendChangeLogOnce) await store.appendChangeLogOnce({
    ts: result.revision,
    source: "mcp",
    type: "user_preferences_applied",
    summary: stringInput(input?.summary) || "用户确认修改偏好配置",
    details: {
      operation_key: `preferences.apply:${confirmation.confirmationId}`,
      changed_paths: result.changedPaths,
      confirmation_id: confirmation.confirmationId,
      previous_revision: result.currentRevision,
      revision: result.revision,
    },
  }, `preferences.apply:${confirmation.confirmationId}`);
  await audit(context, {
    operation: "preferences.apply",
    resourceType: "user_preferences",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `updated ${result.changedPaths.join(",")}`,
  });
  // G17: config file snapshots are not user deliverables; mastra writes via projections.
  const publication = { artifacts: [], failures: [] };
  await confirmation.consume();
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    revision: result.revision,
    changedPaths: result.changedPaths,
    schedules: result.schedules,
    notification: result.notification,
    ...artifactPublicationFields(publication),
  };
}

/**
 * reviews.save 的 htmlReport 校验：自包含单文件 HTML（内联 CSS/SVG）。
 * 保守拒识 script/外链/iframe 等；渲染侧另有 Portal sandbox iframe 双保险。
 */
function validateReviewHtmlReport(html: string): void {
  if (!html.trim()) throw new Error("REVIEW_HTML_REPORT_INVALID:htmlReport 不能为空");
  if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
    throw new Error(`REVIEW_HTML_REPORT_INVALID:htmlReport 超过 ${MAX_HTML_BYTES} 字节上限`);
  }
  const forbidden: Array<[RegExp, string]> = [
    [/<script/i, "禁止包含 <script>"],
    [/javascript:/i, "禁止包含 javascript: 协议"],
    [/https?:\/\//i, "禁止包含 http(s):// 外链资源"],
    [/@import/i, "禁止包含 CSS @import"],
    [/<iframe/i, "禁止包含 <iframe>"],
  ];
  for (const [pattern, reason] of forbidden) {
    if (pattern.test(html)) throw new Error(`REVIEW_HTML_REPORT_INVALID:${reason}`);
  }
}

async function saveReview(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  // F2: scheduledCompletion 扩展为 daily/weekly/monthly 三前缀
  const convId = context.conversationId ?? "";
  const scheduledCompletion =
    convId.startsWith("scheduler:daily-review:") ||
    convId.startsWith("scheduler:weekly-review:") ||
    convId.startsWith("scheduler:monthly-review:");
  if (!scheduledCompletion) requireConfirmed(input);
  const content = stringInput(input?.content);
  if (!content) throw new Error("缺少复盘内容");
  const pushBrief = stringInput(input?.pushBrief) || stringInput(input?.summary);
  if (scheduledCompletion && !pushBrief) throw new Error("scheduled review requires pushBrief");
  const decisionRecords = normalizeRecordList(input?.decisionRecords, "decisionRecords");
  const sourceEvents = normalizeRecordList(input?.sourceEvents, "sourceEvents");
  const kind = (stringInput(input?.kind) || "daily") as "daily" | "weekly" | "monthly";
  if (!(["daily", "weekly", "monthly"] as const).includes(kind)) {
    throw new Error(`reviews.save unsupported kind: ${kind}`);
  }
  const requestedKey = kind === "daily"
    ? (stringInput(input?.date) || localDateString())
    : (stringInput(input?.reportKey) || "");
  if (scheduledCompletion) {
    assertScheduledReviewTarget(context, kind, requestedKey);
  }
  // 可视化报告（owner 2026-10-12 二次裁决：不做服务端契约强制，宽松模式）：
  // htmlReport 是否生成由运行上下文注入的报告格式偏好引导（prompt 层指令），
  // 偶发缺失由用户反馈暴露，不整轮拒绝；也不为其他偏好逐项加校验。
  // 传入时仍做内容安全校验（自包含、禁脚本/外链/iframe，Portal 渲染安全边界）。
  const htmlReport = stringInput(input?.htmlReport);
  if (htmlReport) validateReviewHtmlReport(htmlReport);
  const publicationMeta = {
    ...asRecord(input?.context),
    publication: { conversationId: context.conversationId ?? null, scheduled: scheduledCompletion },
  };

  // F2: 按 kind 分派。daily 走 saveSkillDailyReview（不变）；weekly/monthly 走 saveSkillPeriodicReview
  let saved: { date?: string; kind?: string; reportKey?: string; filePath: string; artifact?: ConversationArtifactRecord; htmlArtifact?: ConversationArtifactRecord };
  if (kind === "weekly" || kind === "monthly") {
    const reportKey = stringInput(input?.reportKey);
    if (!reportKey) throw new Error(`reviews.save requires reportKey for kind=${kind}`);
    const result = await saveSkillPeriodicReview({
      userId: context.userId,
      instanceId: context.instanceId,
      kind,
      reportKey,
      content,
      htmlReport,
      summary: pushBrief,
      context: publicationMeta,
    });
    saved = { kind: result.kind, reportKey: result.reportKey, filePath: result.filePath, artifact: result.artifact, htmlArtifact: result.htmlArtifact };
  } else {
    const result = await saveSkillDailyReview({
      userId: context.userId,
      instanceId: context.instanceId,
      date: stringInput(input?.date),
      content,
      summary: pushBrief,
      context: publicationMeta,
    });
    saved = { date: result.date, filePath: result.filePath };
  }

  const resourceId = saved.date ?? saved.reportKey ?? "unknown";
  const resourceType = kind === "daily" ? "daily_review" : `${kind}_review`;
  const publishedAt = new Date().toISOString();
  {
    const projectId = context.projectId || DEFAULT_PROJECT_ID;
    // Idempotent memory writes: keys are stable per review resource, and the
    // whole decision/source set for this resource is replaced in one
    // transaction, so a retried task run (or a same-day resave with fewer
    // records) can neither duplicate rows nor leave stale rows behind.
    sqlite.transaction(() => {
      deleteReviewMemoryRecordsByPrefix(
        { userId: context.userId, projectId, instanceId: context.instanceId },
        "service_event",
        `decision:${resourceId}:`,
      );
      deleteReviewMemoryRecordsByPrefix(
        { userId: context.userId, projectId, instanceId: context.instanceId },
        "service_event",
        `source-event:${resourceId}:`,
      );
      for (const [index, record] of decisionRecords.entries()) {
        const payload = { ...record, source_review_date: resourceId, source_review_conversation_id: context.conversationId ?? null, recorded_at: record.recorded_at ?? publishedAt, record_index: index };
        upsertReviewMemoryRecord({
          userId: context.userId,
          projectId,
          instanceId: context.instanceId,
          recordType: "service_event",
          businessKey: `decision:${resourceId}:${index}`,
          recordId: `decision-${context.userId}-${context.instanceId}-${resourceId}-${index}`,
          payload,
          sourcePath: "service-owned://reviews",
        });
      }
      for (const [index, record] of sourceEvents.entries()) {
        const payload = { ...record, source_review_date: resourceId, source_review_conversation_id: context.conversationId ?? null, recorded_at: record.recorded_at ?? publishedAt, record_index: index };
        upsertReviewMemoryRecord({
          userId: context.userId,
          projectId,
          instanceId: context.instanceId,
          recordType: "service_event",
          businessKey: `source-event:${resourceId}:${index}`,
          recordId: `source-event-${context.userId}-${context.instanceId}-${resourceId}-${index}`,
          payload,
          sourcePath: "service-owned://reviews",
        });
      }
    })();
  }
  await audit(context, {
    operation: "reviews.save",
    resourceType,
    resourceId,
    requestBody: {
      kind,
      date: input?.date,
      reportKey: input?.reportKey,
      hasContent: true,
      hasPushBrief: Boolean(pushBrief),
      hasContext: Boolean(input?.context),
      decisionRecordCount: decisionRecords.length,
      sourceEventCount: sourceEvents.length,
      scheduledCompletion,
      hasHtmlReport: Boolean(htmlReport),
    },
    resultSummary: `saved ${kind} review ${resourceId}; decisions=${decisionRecords.length}; sourceEvents=${sourceEvents.length}`,
  });
  let artifact: ConversationArtifact | undefined = saved.artifact;
  if (!artifact) {
    try {
      const reportPath = kind === "daily"
        ? `reports/daily/${saved.date}.md`
        : `reports/${kind}/${saved.reportKey}.md`;
      await mirrorReviewIntoWorkspace(context, reportPath, saved.filePath);
      const published = await publishConversationArtifact({
        userId: context.userId,
        instanceId: context.instanceId,
        relativePath: reportPath,
        kind: "report",
        title: kind === "daily" ? `每日复盘 ${saved.date}` : `${kind === "weekly" ? "周" : "月"}复盘 ${saved.reportKey}`,
        scope: {
          projectId: context.projectId || DEFAULT_PROJECT_ID,
          assistantId: context.instanceId,
          conversationId: context.conversationId ?? null,
          source: "reviews.save",
        },
      });
      artifact = await attachPublishedArtifactToUserFiles(published, context);
    } catch (error) {
      await audit(context, {
        operation: "reviews.save",
        resourceType,
        resourceId,
        requestBody: { artifactPublish: "failed" },
        resultSummary: `artifact publish failed: ${(error as Error).message}`,
        status: "error",
      }).catch(() => undefined);
      if (scheduledCompletion) {
        throw new Error(`REVIEW_ARTIFACT_PUBLISH_FAILED:${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    ...saved,
    pushBrief,
    decisionRecordCount: decisionRecords.length,
    sourceEventCount: sourceEvents.length,
    artifact,
    htmlArtifact: saved.htmlArtifact,
  };
}

async function publishArtifact(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const relativePath = stringInput(input?.relativePath);
  if (!relativePath) throw new Error("relativePath is required");
  const title = stringInput(input?.title) || undefined;
  const kindRaw = stringInput(input?.kind);
  const kind = isArtifactKind(kindRaw) ? kindRaw : undefined;
  const saveToMyFiles = input?.saveToMyFiles === true;
  // T-328：用户明确要求交付某个已有文件时的显式声明——服务层默认拒绝轮内发布
  // 非本轮写入的文件（重试轮遗产文件），这是旧文件交付的唯一放行通道。
  const existingFileRequest = input?.existingFileRequest === true;
  try {
    const published = await publishConversationArtifact({
      userId: context.userId,
      instanceId: context.instanceId,
      relativePath,
      kind,
      title,
      saveToMyFiles,
      existingFileRequest,
      scope: {
        projectId: context.projectId || DEFAULT_PROJECT_ID,
        assistantId: context.instanceId,
        conversationId: context.conversationId ?? null,
        source: "artifacts.publish",
      },
    });
    const available = await attachPublishedArtifactToUserFiles(published, context);
    await audit(context, {
      operation: "artifacts.publish",
      resourceType: "conversation_artifact",
      resourceId: available.artifactId,
      requestBody: { relativePath, kind, title, saveToMyFiles, existingFileRequest },
      resultSummary: `published ${available.kind}/${available.previewMode} ${available.fileName}; assetId=${available.assetId ?? "none"}`,
    });
    return {
      ok: true,
      userId: context.userId,
      instanceId: context.instanceId,
      artifact: available,
    };
  } catch (error) {
    // 结构化拒绝（而非抛出）：执行代理依赖错误文本自纠——参照 spreadsheet.transform
    // 的 catch 范式，裸异常会让它误判工具不可用并放弃本轮交付。
    if (error instanceof ConversationArtifactError
      && (error.code === "ARTIFACT_NOT_FROM_CURRENT_TURN" || error.code === "ARTIFACT_NOT_FOUND")) {
      await audit(context, {
        operation: "artifacts.publish",
        resourceType: "conversation_artifact",
        resultSummary: error.code,
        status: "error",
      }).catch(() => undefined);
    }
    if (error instanceof ConversationArtifactError && error.code === "ARTIFACT_NOT_FROM_CURRENT_TURN") {
      return {
        ok: false,
        error: "artifact_not_from_current_turn",
        userId: context.userId,
        instanceId: context.instanceId,
        relativePath,
        message: `${relativePath} 的最后写入时间早于本轮开始：它不是本轮产物（可能是上一轮失败前留下的文件），已拒绝作为本轮成果发布。`,
        hint: "若这是用户明确要求交付的已有文件，带 existingFileRequest:true 重试；否则先用工具在本轮真实生成或更新该文件，再发布。",
      };
    }
    if (error instanceof ConversationArtifactError && error.code === "ARTIFACT_NOT_FOUND") {
      return {
        ok: false,
        error: "artifact_not_found",
        userId: context.userId,
        instanceId: context.instanceId,
        relativePath,
        message: `${relativePath} 不存在：artifacts.publish 只登记已存在的文件，本身不创建文件，因此无法发布。`,
        hint: "先用 workspace 写工具在本轮把完整内容写入该路径（交付用 HTML/报告放 reports/ 下），确认写入成功后再重新调用 artifacts.publish；不要在不存在的路径上重试发布，也不要因此判定交付能力不可用。",
      };
    }
    throw error;
  }
}

/**
 * In-process XLSX transformation for staging-directory workbooks. The mastra
 * runtime has no command execution, so the staged automation-sheet.mjs helper
 * is unusable there; this tool applies the same structured change set with the
 * application's own ExcelJS and writes a NEW file inside the same workspace.
 * It never commits asset versions — automation output commits stay owned by
 * the runner via stagedOutput, which is why this classifies as read.
 */
async function transformSpreadsheetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  try {
    return await transformSpreadsheetToolInner(input, context);
  } catch (error) {
    // 结构化错误返回（而非抛出）：执行代理依赖 error 文本自纠参数，
    // 裸异常会让它误判工具不可用并放弃更新绑定工作簿。
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: "spreadsheet_transform_failed", message, hint: "按 message 中的期望形状修正参数后重试：inputPath 用任务说明中 stagedPath 的精确值，outputPath 为新文件名；changes 的操作项形状见 message（appendRows 项为 {sheet, values:二维数组}）；sheet 名必须与工作簿一致。" };
  }
}

async function transformSpreadsheetToolInner(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const inputPath = stringInput(value.inputPath);
  const outputPath = stringInput(value.outputPath);
  if (!inputPath || !outputPath) throw new Error("inputPath and outputPath are required");
  if (!/\.xlsx$/i.test(inputPath) || !/\.xlsx$/i.test(outputPath)) throw new Error("inputPath and outputPath must be .xlsx files inside the current workspace");
  const base = await serviceWorkspaceBase(context);
  const resolveInside = (relative: string) => {
    const absolute = path.resolve(base, relative);
    if (absolute !== base && !absolute.startsWith(base + path.sep)) throw new Error("path must stay inside the current workspace");
    return absolute;
  };
  const inputAbsolute = resolveInside(inputPath);
  const outputAbsolute = resolveInside(outputPath);
  if (outputAbsolute === inputAbsolute) throw new Error("outputPath must differ from inputPath; keep the staged input untouched");
  const inputEntry = await lstat(inputAbsolute).catch(() => null);
  const realInput = await realpath(inputAbsolute).catch(() => "");
  if (!inputEntry?.isFile() || inputEntry.isSymbolicLink() || realInput !== inputAbsolute) {
    throw new Error("inputPath must resolve to a regular workbook inside the current workspace without symbolic links");
  }
  if (context.taskType === "scheduled-automation" || context.taskType === "automation-execution") {
    if (!/^[^/\\]+\.xlsx$/i.test(outputPath) || outputAbsolute !== path.join(base, outputPath)) {
      throw new Error("outputPath is reserved for automation inputs/helpers; write a new .xlsx file name in the automation staging root (for example result.xlsx), then use that exact outputPath as stagedOutput.filePath");
    }
  }
  const outputParent = path.dirname(outputAbsolute);
  await mkdir(outputParent, { recursive: true });
  const realOutputParent = await realpath(outputParent).catch(() => "");
  if (realOutputParent !== outputParent) throw new Error("outputPath parent must stay inside the current workspace without symbolic links");
  const outputEntry = await lstat(outputAbsolute).catch(() => null);
  if (outputEntry && (outputEntry.isSymbolicLink() || !outputEntry.isFile() || await realpath(outputAbsolute).catch(() => "") !== outputAbsolute)) {
    throw new Error("outputPath must be a regular workbook inside the current workspace without symbolic links");
  }

  const SHEET_OPERATION_KEYS = ["createSheets", "renameSheets", "setCells", "appendRows", "setColumnWidths", "setRowHeights", "mergeCells", "freezePanes", "autoFilters"] as const;
  const changesValue = value.changes;
  if (!changesValue || typeof changesValue !== "object" || Array.isArray(changesValue)) {
    throw new Error(`changes must be an object with at least one operation among ${SHEET_OPERATION_KEYS.join(", ")}; e.g. {"appendRows":[{"sheet":"行业复盘","values":[["2026-08-19",1,"…"]]}]}`);
  }
  const changes = changesValue as Record<string, unknown>;
  const ignoredChangeKeys = Object.keys(changes).filter((key) => !(SHEET_OPERATION_KEYS as readonly string[]).includes(key));
  const hasOperation = SHEET_OPERATION_KEYS.some((key) => Array.isArray(changes[key]) && (changes[key] as unknown[]).length > 0);
  if (!hasOperation) throw new Error(`changes is empty or only contains unrecognized keys: provide at least one non-empty operation among ${SHEET_OPERATION_KEYS.join(", ")}; e.g. {"appendRows":[{"sheet":"行业复盘","values":[["2026-08-19",1,"…"]]}]}; refusing to produce a no-op copy of the input`);

  const { transformXlsxBytes } = await import("../services/automation-spreadsheet.js");
  const output = await transformXlsxBytes(
    await readFile(inputAbsolute),
    changes as Parameters<typeof transformXlsxBytes>[1],
  );
  await writeFile(outputAbsolute, output, { mode: 0o600 });
  await audit(context, {
    operation: "spreadsheet.transform",
    resourceType: "user_asset",
    requestBody: { inputPath, outputPath, changes: value.changes },
    resultSummary: `transformed staged workbook; bytes=${output.length}`,
  });
  return { ok: true, outputPath, bytes: output.length, ...(ignoredChangeKeys.length ? { ignoredChangeKeys } : {}) };
}

// 微信端交付文件时话术需要告知用户会话在网页端的位置；会话可能被用户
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

async function createSpreadsheetTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const value = input ?? {};
  const fileName = stringInput(value.fileName);
  const columns = Array.isArray(value.columns) ? value.columns.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
  const rows = Array.isArray(value.rows) ? value.rows : [];
  if (!fileName || !/^[^/\\]+\.xlsx$/i.test(fileName)) throw new UserAssetError("ASSET_INVALID_CONTENT", "fileName must be a plain .xlsx file name");
  if (columns.length < 1 || columns.length > 30) throw new UserAssetError("ASSET_INVALID_CONTENT", "columns must contain 1-30 labels");
  if (rows.length > 100) throw new UserAssetError("ASSET_INVALID_CONTENT", "rows may contain at most 100 records");
  for (const row of rows) if (!Array.isArray(row) || row.length > columns.length) throw new UserAssetError("ASSET_INVALID_CONTENT", "each row must be an array no wider than columns");

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Invest Agent (Mastra)";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("数据", { views: [{ state: "frozen", ySplit: 1 }] });
  const title = stringInput(value.title);
  if (title) sheet.addRow([title]);
  const header = sheet.addRow(columns);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1C7C7D" } };
  header.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  sheet.autoFilter = { from: { row: title ? 2 : 1, column: 1 }, to: { row: (title ? 2 : 1) + rows.length, column: columns.length } };
  for (const row of rows) sheet.addRow(row.map((cell: unknown) => cell === null || cell === undefined ? "" : typeof cell === "object" ? JSON.stringify(cell) : cell));
  if (title) {
    sheet.mergeCells(1, 1, 1, columns.length);
    sheet.getCell(1, 1).font = { bold: true, size: 14, color: { argb: "FF12343B" } };
  }
  for (let index = 1; index <= columns.length; index += 1) {
    const values = [columns[index - 1], ...rows.map((row) => row[index - 1])];
    const width = Math.min(42, Math.max(12, Math.max(...values.map((item) => String(item ?? "").length), 0) + 2));
    sheet.getColumn(index).width = width;
  }
  if (typeof value.notes === "string" && value.notes.trim()) {
    const noteRow = sheet.addRow([`备注：${value.notes.trim()}`]);
    sheet.mergeCells(noteRow.number, 1, noteRow.number, columns.length);
    noteRow.alignment = { wrapText: true, vertical: "top" };
  }
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  // Generic automation runs use the narrower `automation-execution` task
  // type; keep the legacy scheduler marker compatible for older callers.
  if (context.taskType === "scheduled-automation" || context.taskType === "automation-execution") {
    if (!context.workspacePath) throw new Error("spreadsheet.create requires the automation staging workspace");
    const stagingRoot = path.resolve(context.workspacePath);
    const outputPath = path.resolve(stagingRoot, fileName);
    if (outputPath !== stagingRoot && !outputPath.startsWith(`${stagingRoot}${path.sep}`)) {
      throw new Error("spreadsheet.create output must stay inside automation staging");
    }
    await writeFile(outputPath, bytes, { mode: 0o600 });
    await audit(context, {
      operation: "spreadsheet.create",
      resourceType: "automation_staged_output",
      resourceId: context.runId,
      requestBody: { fileName, columns: columns.length, rows: rows.length },
      resultSummary: `created staged xlsx; bytes=${bytes.length}`,
    });
    return {
      ok: true,
      fileName,
      outputPath: fileName,
      bytes: bytes.length,
      rows: rows.length,
      columns: columns.length,
      stagedOutput: { operation: "create", fileName, filePath: fileName },
    };
  }
  // G22 + 用户文件库治理契约：对话内生成的表格是普通聊天交付物，只走
  // deliveries/ + 会话附件卡片，不自动写入「我的文件」；用户在 Portal 卡片
  // 上点「保存」（asset.conversation.save）才登记为长期资产并占用配额。
  // 附件发布是唯一交付路径，失败即工具失败，不允许静默丢失或假成功。
  const projectId = context.projectId || DEFAULT_PROJECT_ID;
  const projectRoot = await resolveProjectStorageRoot({ userId: context.userId, projectId, instanceId: context.instanceId });
  const deliveryDir = path.join(projectRoot, "deliveries");
  await mkdir(deliveryDir, { recursive: true });
  await writeFile(path.join(deliveryDir, fileName), bytes);
  const published = await publishConversationArtifact({
    userId: context.userId,
    instanceId: context.instanceId,
    relativePath: `deliveries/${fileName}`,
    kind: "data",
    title: title || fileName.replace(/\.xlsx$/i, ""),
    idempotencyKey: `spreadsheet-artifact:${context.conversationId ?? "unknown"}:${fileName}`,
    scope: {
      projectId,
      assistantId: context.instanceId,
      conversationId: context.conversationId ?? null,
      source: "artifacts.publish",
    },
  });
  const artifact = published;
  await audit(context, { operation: "spreadsheet.create", resourceType: "conversation_artifact", resourceId: artifact.artifactId, requestBody: { fileName, columns: columns.length, rows: rows.length }, resultSummary: `delivered xlsx artifact=${artifact.artifactId} (unsaved); bytes=${bytes.length}` });
  // 渠道话术分叉：微信端没有卡片可点，但卡片会出现在网页端同一会话的回复
  // 下方——让模型把用户引导到网页端查看/保存，而不是提"点卡片上的保存"。
  const wechatChannel = context.channel === "weixin-mobile";
  return {
    ok: true,
    artifact,
    fileName,
    rows: rows.length,
    columns: columns.length,
    delivery: {
      location: "conversation_artifact_card",
      savedToMyFiles: false,
      instruction: wechatChannel
        ? `文件已生成为附件卡片，卡片挂在网页端 Portal 本次会话的回复下方（微信端只发送文字）。请告知用户：文件已生成，可在网页端打开本会话查看和下载；${resolveWebConversationLocationHint(context.conversationId)}。如需留存，在网页端卡片上点「保存到我的文件」。不要提微信里能看到卡片，也不要在正文放置任何下载链接或路径。`
        : "文件已生成为本次回复下方的附件卡片（可预览/下载）。它尚未保存到「我的文件」：请告知用户文件已生成，并说明如需留存可在卡片上点「保存到我的文件」；用户明确要求保存时才说明已入库。不要在正文放置任何下载链接或路径。",
    },
  };
}

async function attachPublishedArtifactToUserFiles(
  published: ConversationArtifactRecord,
  context: ServiceToolContext,
): Promise<ConversationArtifactRecord> {
  if (published.assetId && published.versionId) return published;
  if (published.retentionClass !== "durable_library" || published.visibility !== "library") return published;

  return withResourceMutationLock(
    { userId: published.userId, instanceId: published.instanceId },
    `artifact-user-file:${published.relativePath}`,
    async () => {
      const [previous] = await db.select({ assetId: conversationArtifacts.assetId })
        .from(conversationArtifacts)
        .where(and(
          eq(conversationArtifacts.userId, published.userId),
          eq(conversationArtifacts.projectId, published.scope.projectId),
          eq(conversationArtifacts.instanceId, published.instanceId),
          eq(conversationArtifacts.relativePath, published.relativePath),
          isNotNull(conversationArtifacts.assetId),
        ))
        .orderBy(desc(conversationArtifacts.updatedAt))
        .limit(1);
      const { payload } = await readConversationArtifactPayload({
        artifactId: published.artifactId,
        userId: published.userId,
        instanceId: published.instanceId,
      });
      // 报告产出默认归组：reports/ 路径的产出保存时进「报告」文件夹，
      // 不在「我的文件」平铺（2026-10-08）。
      const reportFolderId = isReportRelativePath(published.relativePath)
        ? await ensureDefaultReportFolderId({
            userId: published.userId,
            projectId: published.scope.projectId,
            instanceId: published.instanceId,
          })
        : undefined;
      const save = (assetId?: string) => saveConversationArtifactAsUserAsset({
        userId: published.userId,
        projectId: published.scope.projectId,
        instanceId: published.instanceId,
        assetId,
        ...(reportFolderId ? { folderId: reportFolderId } : {}),
        name: published.title,
        fileName: payload.fileName,
        mimeType: payload.mimeType,
        bytes: Buffer.from(payload.base64, "base64"),
        confirmedByUser: true,
        conversationId: context.conversationId ?? published.scope.conversationId ?? null,
        idempotencyKey: `artifact-user-file:${published.artifactId}`,
      });

      let saved;
      try {
        saved = await save(previous?.assetId ?? undefined);
      } catch (error) {
        if (!previous?.assetId || !(error instanceof UserAssetError) || !["ASSET_ARCHIVED", "ASSET_NOT_FOUND"].includes(error.code)) {
          throw error;
        }
        saved = await save();
      }
      const versionId = saved.currentVersionId;
      if (!versionId) throw new UserAssetError("ASSET_COMMIT_FAILED", "published artifact has no current version");

      await db.update(conversationArtifacts)
        .set({ assetId: saved.assetId, versionId })
        .where(and(
          eq(conversationArtifacts.artifactId, published.artifactId),
          eq(conversationArtifacts.userId, published.userId),
          eq(conversationArtifacts.projectId, published.scope.projectId),
          eq(conversationArtifacts.instanceId, published.instanceId),
        ));
      if (published.retentionClass === "durable_library" && published.kind === "report") {
        await registerReportAssetMapping({
          userId: published.userId,
          projectId: published.scope.projectId,
          instanceId: published.instanceId,
          reportId: published.artifactId,
          title: published.title,
          fileName: published.fileName,
          mimeType: published.mimeType,
          sizeBytes: published.sizeBytes,
          backingAssetId: saved.assetId,
          backingVersionId: versionId,
          readPath: published.relativePath,
        });
      }
      return { ...published, assetId: saved.assetId, versionId };
    },
  );
}

function isArtifactKind(value: string | undefined): value is ConversationArtifact["kind"] {
  return value === "report" || value === "chart" || value === "data" || value === "document";
}

type PortfolioHoldingChange = {
  code: string;
  name: string;
  weight?: number | null;
  cost?: number | null;
  shares?: number | null;
  notes?: string;
};

type PortfolioWatchlistAction = {
  code: string;
  action: "keep" | "remove";
};

type PlannedPortfolioChanges = {
  expectedLastConfirmedAt: string | null;
  current: PortfolioYaml;
  next: PortfolioYaml;
  removedHoldings: PortfolioHolding[];
  upsertedHoldings: PortfolioHolding[];
  removedWatchlist: PortfolioWatchItem[];
  keptWatchlistCodes: string[];
  allocation: {
    complete: boolean;
    holdingWeightPercent: number | null;
    cashRatioPercent: number | null;
    totalPercent: number | null;
  };
};

async function planPortfolioChanges(
  input: Record<string, unknown>,
  context: ServiceToolContext
): Promise<PlannedPortfolioChanges> {
  const current = readMastraPortfolioProjection(context.userId, context.instanceId) as PortfolioYaml;
  const currentRevision = getMastraPortfolioRevision(context.userId, context.instanceId);
  // 2026-10-09 fresh 微信录入回归（登记 6 连拒 → 模型降级 payload 丢股数/成本）：
  // expectedLastConfirmedAt 不再要求模型从 portfolio.read 回抄。缺省时服务端在规划
  // 时点绑定当前版本——登记与执行两侧的 canonical 摘要都经此绑定各自时点的版本，
  // 中途发生其它写入时两侧摘要不一致、执行被 mismatch 拒绝，乐观并发语义不变；
  // 显式传入时仍按原口径校验（登记时即须与当前版本一致）。
  let expectedLastConfirmedAt: string | null;
  if (Object.prototype.hasOwnProperty.call(input, "expectedLastConfirmedAt")) {
    const rawExpected = input.expectedLastConfirmedAt === null
      ? null
      : stringInput(input.expectedLastConfirmedAt);
    if (input.expectedLastConfirmedAt !== null && !rawExpected) {
      throw new Error("expectedLastConfirmedAt must be an ISO timestamp or null");
    }
    expectedLastConfirmedAt = rawExpected ?? null;
    if (expectedLastConfirmedAt && Number.isNaN(Date.parse(expectedLastConfirmedAt))) {
      throw new Error("expectedLastConfirmedAt must be an ISO timestamp or null");
    }
    if (!isSameRevisionInstant(currentRevision, expectedLastConfirmedAt)) {
      throw new Error(`portfolio state changed; expected revision ${expectedLastConfirmedAt ?? "null"}, current revision ${currentRevision ?? "null"}; copy the current revision verbatim from portfolio.read into expectedLastConfirmedAt`);
    }
  } else {
    expectedLastConfirmedAt = currentRevision;
  }

  const removeHoldingCodes = [...new Set(normalizeCodes(input.removeHoldingCodes))];
  if (removeHoldingCodes.some((code) => !/^\d{6}$/.test(code))) {
    throw new Error("removeHoldingCodes must contain six-digit stock codes");
  }
  const upsertHoldings = normalizeRecordList(input.upsertHoldings, "upsertHoldings")
    .map(normalizePortfolioHoldingChange);
  const watchlistActions = normalizeRecordList(input.watchlistActions, "watchlistActions")
    .map(normalizePortfolioWatchlistAction);
  const hasCashRatio = Object.prototype.hasOwnProperty.call(input, "cashRatioPercent");
  const cashRatioPercent = hasCashRatio ? finiteNumber(input.cashRatioPercent, "cashRatioPercent", 0, 100) : undefined;

  if (!removeHoldingCodes.length && !upsertHoldings.length && !watchlistActions.length && !hasCashRatio) {
    throw new Error("portfolio change set is empty: provide at least one of upsertHoldings / removeHoldingCodes / watchlistActions / cashRatioPercent（字段名须与 portfolio.apply_changes 的 inputSchema 完全一致；持仓项字段为 code、name、weight、cost、shares、notes）");
  }
  const upsertCodes = new Set(upsertHoldings.map((item) => item.code));
  const duplicateUpserts = upsertHoldings.filter((item, index) => upsertHoldings.findIndex((other) => other.code === item.code) !== index);
  if (duplicateUpserts.length) throw new Error(`upsertHoldings contains duplicate codes: ${[...new Set(duplicateUpserts.map((item) => item.code))].join(",")}`);
  const contradictoryCodes = removeHoldingCodes.filter((code) => upsertCodes.has(code));
  if (contradictoryCodes.length) throw new Error(`cannot remove and upsert the same holding: ${contradictoryCodes.join(",")}`);

  const holdings = [...(current.holdings ?? [])];
  const removedHoldings: PortfolioHolding[] = [];
  for (const code of removeHoldingCodes) {
    const index = holdings.findIndex((holding) => holding.code === code && holding.status !== "closed" && !holding.sell_date);
    if (index < 0) throw new Error(`active holding not found: ${code}`);
    removedHoldings.push(...holdings.splice(index, 1));
  }

  const upsertedHoldings: PortfolioHolding[] = [];
  for (const change of upsertHoldings) {
    const index = holdings.findIndex((holding) => holding.code === change.code);
    const existing = index >= 0 ? holdings[index] : undefined;
    const next: PortfolioHolding = {
      ...existing,
      code: change.code,
      name: change.name,
      status: "open",
      sell_date: null,
      sell_price: null,
      ...(Object.prototype.hasOwnProperty.call(change, "weight") ? { weight: change.weight } : {}),
      ...(Object.prototype.hasOwnProperty.call(change, "cost") ? { cost: change.cost } : {}),
      ...(Object.prototype.hasOwnProperty.call(change, "shares") ? { shares: change.shares } : {}),
      ...(change.notes !== undefined ? { notes: change.notes } : {}),
    };
    if (index >= 0) holdings[index] = next;
    else holdings.push(next);
    upsertedHoldings.push(next);
  }

  const watchlist = [...(current.watchlist ?? [])];
  const actionByCode = new Map<string, "keep" | "remove">();
  for (const action of watchlistActions) {
    if (actionByCode.has(action.code)) throw new Error(`watchlistActions contains duplicate code: ${action.code}`);
    actionByCode.set(action.code, action.action);
  }
  for (const holding of upsertHoldings) {
    if (watchlist.some((item) => item.code === holding.code) && !actionByCode.has(holding.code)) {
      throw new Error(`watchlist action is required when a watched stock becomes a holding: ${holding.code}`);
    }
  }
  const removedWatchlist: PortfolioWatchItem[] = [];
  const keptWatchlistCodes: string[] = [];
  for (const [code, action] of actionByCode) {
    const index = watchlist.findIndex((item) => item.code === code);
    if (index < 0) throw new Error(`watchlist item not found: ${code}`);
    if (action === "remove") removedWatchlist.push(...watchlist.splice(index, 1));
    else keptWatchlistCodes.push(code);
  }

  const currentCash = isRecord(current.cash) ? current.cash : {};
  const nextCash = hasCashRatio ? updatePortfolioCashRatio(currentCash, cashRatioPercent!) : current.cash;
  const next: PortfolioYaml = {
    ...current,
    cash: nextCash,
    holdings,
    watchlist,
    accounts: Array.isArray(current.accounts) ? current.accounts : [],
  };
  const weights = holdings.map((holding) => holding.weight);
  const knownWeights = weights.filter((weight): weight is number => typeof weight === "number" && Number.isFinite(weight));
  const allHoldingWeightsKnown = knownWeights.length === weights.length;
  const finalCashRatio: number | null = hasCashRatio ? (cashRatioPercent ?? null) : portfolioCashRatio(current.cash);
  const holdingWeightPercent = allHoldingWeightsKnown
    ? knownWeights.reduce((sum, weight) => sum + weight, 0)
    : null;
  const complete = allHoldingWeightsKnown && finalCashRatio !== null;
  const totalPercent = complete ? holdingWeightPercent! + finalCashRatio! : null;
  if (complete && Math.abs(totalPercent! - 100) > 0.01) {
    throw new Error(`portfolio allocation must total 100%; holdings=${holdingWeightPercent}, cash=${finalCashRatio}, total=${totalPercent}. Provide an explicit cashRatioPercent or correct holding weights`);
  }

  return {
    expectedLastConfirmedAt,
    current,
    next,
    removedHoldings,
    upsertedHoldings,
    removedWatchlist,
    keptWatchlistCodes,
    allocation: {
      complete,
      holdingWeightPercent,
      cashRatioPercent: finalCashRatio,
      totalPercent,
    },
  };
}

async function applyPortfolioChanges(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "portfolio.apply_changes");
  const existing = readMastraPortfolioProjection(context.userId, context.instanceId) as PortfolioYaml;
  const confirmationId = stringInput(input?.confirmationId)!;
  if (existing?.last_confirmation_id === confirmationId) {
    await confirmation.consume();
    return portfolioChangeResult(context, existing, [], [], [], []);
  }

  const plan = await planPortfolioChanges(confirmation.payload, context);
  const now = new Date().toISOString();
  const saved: PortfolioYaml = {
    ...plan.next,
    last_confirmed_at: now,
    last_confirmed_by: "user",
    last_confirmation_id: confirmationId,
  };
  // E8: mastra projection is the only portfolio write path; the workspace
  // change-log append retired with the backend (audit entry below is the record).
  replaceMastraPortfolioProjection(context.userId, context.instanceId, saved as Record<string, unknown>, plan.expectedLastConfirmedAt);
  await confirmation.consume();
  await audit(context, {
    operation: "portfolio.apply_changes",
    resourceType: "portfolio",
    resourceId: context.instanceId,
    requestBody: input,
    resultSummary: `removedHoldings=${plan.removedHoldings.length}; upsertedHoldings=${plan.upsertedHoldings.length}; removedWatchlist=${plan.removedWatchlist.length}; totalPercent=${plan.allocation.totalPercent ?? "unknown"}`,
  });
  // G17: portfolio.yaml snapshot delivery retired with the workspace backend (E8).
  const artifact: ConversationArtifact | undefined = undefined;
  return portfolioChangeResult(
    context,
    saved,
    plan.removedHoldings,
    plan.upsertedHoldings,
    plan.removedWatchlist,
    plan.keptWatchlistCodes,
    artifact,
  );
}

interface WorkspaceArtifactPublication {
  artifacts: ConversationArtifact[];
  failures: Array<{ relativePath: string; message: string }>;
}

function artifactPublicationFields(publication: WorkspaceArtifactPublication) {
  return {
    ...(publication.artifacts.length > 0 ? { artifacts: publication.artifacts } : {}),
    ...(publication.failures.length > 0 ? { artifactPublishFailures: publication.failures } : {}),
  };
}

function portfolioChangeResult(
  context: ServiceToolContext,
  portfolio: PortfolioYaml,
  removedHoldings: PortfolioHolding[],
  upsertedHoldings: PortfolioHolding[],
  removedWatchlist: PortfolioWatchItem[],
  keptWatchlistCodes: string[],
  artifact?: ConversationArtifact,
) {
  const writtenHoldings = upsertedHoldings.map((holding) => ({
    code: holding.code,
    name: holding.name,
    shares: holding.shares ?? null,
    cost: holding.cost ?? null,
    weight: holding.weight ?? null,
  }));
  // 2026-10-09 fresh 回归：模型执行后凭记忆汇报「数量成本已记账」，实际写入为
  // 空。回读明细 + 显式指令把汇报锚定在真实写入值上（null 即未录入）。
  const missingQuantity = writtenHoldings.filter((holding) => holding.shares === null && holding.weight === null && holding.cost === null);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    revision: portfolio.last_confirmed_at ?? null,
    holdings: portfolio.holdings ?? [],
    watchlist: portfolio.watchlist ?? [],
    cash: portfolio.cash ?? null,
    ...(artifact ? { artifact } : {}),
    applied: {
      removedHoldingCodes: removedHoldings.map((item) => item.code),
      upsertedHoldingCodes: upsertedHoldings.map((item) => item.code),
      upsertedHoldings: writtenHoldings,
      removedWatchlistCodes: removedWatchlist.map((item) => item.code),
      keptWatchlistCodes,
    },
    reportInstruction: missingQuantity.length > 0
      ? `向用户汇报时必须以下方回读值为准：${missingQuantity.map((holding) => `${holding.name}(${holding.code})`).join("、")} 的 shares/cost/weight 均为 null（未录入）。不要声称数量或成本价已记录；应告知用户这些值仍为空，并请用户提供后再补录。`
      : "向用户汇报写入结果时，必须以 applied.upsertedHoldings 回读的 shares/cost/weight 实际值为准，null 表示未录入。",
  };
}

const PORTFOLIO_HOLDING_FIELDS = ["code", "name", "weight", "cost", "shares", "notes"] as const;
type PortfolioHoldingField = (typeof PORTFOLIO_HOLDING_FIELDS)[number];
/** 模型常用的持仓项别名（与登记契约 aliases 同精神）；仅收无歧义的同义键。 */
const PORTFOLIO_HOLDING_ALIASES: Readonly<Record<string, PortfolioHoldingField>> = {
  stockCode: "code",
  symbol: "code",
  stockName: "name",
  costPrice: "cost",
  quantity: "shares",
  note: "notes",
};

function normalizePortfolioHoldingChange(raw: Record<string, unknown>): PortfolioHoldingChange {
  // 2026-10-27 dyk 调仓回归：模型按 symbol/quantity/costPrice 构造持仓项时，此前
  // 别名被静默丢弃（costPrice 丢失即成本不更新却不报错）、未知键一律不响。常见
  // 别名归一到契约字段（契约键优先于别名），其余未知键当场打回并列出允许字段。
  const input: Record<string, unknown> = {};
  const unknownKeys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if ((PORTFOLIO_HOLDING_FIELDS as readonly string[]).includes(key)) input[key] = value;
    else if (!(key in PORTFOLIO_HOLDING_ALIASES)) unknownKeys.push(key);
  }
  for (const [alias, field] of Object.entries(PORTFOLIO_HOLDING_ALIASES)) {
    if (alias in raw && !(field in input)) input[field] = raw[alias];
  }
  if (unknownKeys.length) {
    throw new Error(`upsertHoldings 持仓项存在契约外字段：${unknownKeys.join("、")}；允许的字段：${PORTFOLIO_HOLDING_FIELDS.join("、")}`);
  }
  const code = stringInput(input.code);
  const name = stringInput(input.name);
  if (!code || !/^\d{6}$/.test(code)) throw new Error("upsertHoldings[].code must be a six-digit stock code");
  if (!name) throw new Error(`upsertHoldings name is required for ${code}`);
  const result: PortfolioHoldingChange = { code, name };
  if (Object.prototype.hasOwnProperty.call(input, "weight")) result.weight = nullableFiniteNumber(input.weight, `weight for ${code}`, 0, 100);
  if (Object.prototype.hasOwnProperty.call(input, "cost")) result.cost = nullableFiniteNumber(input.cost, `cost for ${code}`, 0);
  if (Object.prototype.hasOwnProperty.call(input, "shares")) result.shares = nullableFiniteNumber(input.shares, `shares for ${code}`, 0);
  if (Object.prototype.hasOwnProperty.call(input, "notes")) result.notes = stringInput(input.notes) ?? "";
  return result;
}

function normalizePortfolioWatchlistAction(input: Record<string, unknown>): PortfolioWatchlistAction {
  const code = stringInput(input.code);
  if (!code || !/^\d{6}$/.test(code)) throw new Error("watchlistActions[].code must be a six-digit stock code");
  if (input.action !== "keep" && input.action !== "remove") throw new Error(`watchlist action must be keep or remove for ${code}`);
  return { code, action: input.action };
}

function finiteNumber(value: unknown, field: string, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY) {
  if (value === null || value === undefined || value === "") {
    throw new Error(`${field} must be a number between ${min} and ${max}`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${field} must be a number between ${min} and ${max}`);
  }
  return number;
}

function nullableFiniteNumber(value: unknown, field: string, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY) {
  return value === null ? null : finiteNumber(value, field, min, max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function portfolioCashRatio(cash: unknown): number | null {
  if (!isRecord(cash)) return null;
  const ratio = Number(cash.ratio_percent);
  return Number.isFinite(ratio) ? ratio : null;
}

function updatePortfolioCashRatio(cash: Record<string, unknown>, ratioPercent: number) {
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

function normalizeCodes(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function normalizeRecordList(value: unknown, field: string): Record<string, unknown>[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`${field}[${index}] must be an object`);
    }
    return item as Record<string, unknown>;
  });
}

// ===== 完整策略回测与按需操盘记录（T-826） =====

const BACKTEST_PROTOCOL_SHAPE = {
  selection: "{ mode: top_n|target_weight, top_n, order: desc|asc, expression: qlib 表达式, filter?: qlib 布尔表达式, frequency: day|week|month|year }",
  signals: "[{ rule_key, expression, frequency?, required? }] 判断槽只用于公式表达不了的规则（公告、板块、人工判断）。纯定量规则只写 selection.expression，不要再声明同表达式的判断槽——必需判断槽要求对窗口内每个信号日提供逐日判断，否则数据准入阻断",
  execution: "{ trade_unit?: 100（每手股数，整数，1~100000）, limit_threshold?: 0.1（小数，0.1 即 10%，范围 0.005~1；null=不约束涨跌停）, volume_limit?: 0.25（占当日成交量的比例，0~1；null=不设上限） } 成交语义固定：T 日收盘信号、T+1 收盘成交、只做多、期末不强平",
  required_judgments: "[rule_key...] 必需判断槽；top_n 需要 selection.expression 或 signals，target_weight 必须有必需判断槽",
  definition: "{ market?: all/csi300, instruments?: [SH600519...], name?, metadata?: { notes? } } 股票池；strategy_id/version_id 由服务端填",
  unsupportedRules: "[...] 策略里无法用以上形状表达的规则；非空时服务拒绝冻结——先落实成判断槽，或经用户同意放弃",
};

const STARTED_NOTE = "回测已提交，后台只执行这一笔。现在立即按 next 调用 backtest.run.get 同步等待终态，不要结束本轮，不要重复启动，也不要让用户提供结果。succeeded/degraded 后继续 backtest.result.publish 并汇报；其它终态如实解释。终态服务还会向用户推送一条 IM 摘要。";
const START_NEEDS_NO_CONFIRMATION = "启动回测只需要 protocolId（backtest.protocol.freeze 返回的 protocol.protocolId，bproto_…），不要带 confirmedByUser。只有上一次调用返回 degradation_confirmation_required 并给了 confirmationId 时，才在用户同意后带 confirmationId 与 confirmedByUser:true。";
const REPLAY_NOTE = "重放已提交：沿用原协议、原快照与原判断，不重新做数据准入。现在立即按 next 调用 backtest.run.get 同步等待终态；replay_check.matches_source 表示财务哈希与源运行一致。";

function backtestScope(context: ServiceToolContext): BacktestRuntimeContext {
  return { ...context, projectId: context.projectId || DEFAULT_PROJECT_ID } as BacktestRuntimeContext;
}

async function withBacktestClient<T>(context: ServiceToolContext, run: (client: BacktestQsseClient) => Promise<T>): Promise<T> {
  const client = createBacktestQsseClient({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    conversationId: context.conversationId,
    runId: context.runId,
  });
  try {
    return await run(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** 新草案在展示和登记确认前先过引擎表达式预检；其它运行期阻断留到 run.start 处理。 */
async function assertProtocolDraftEngineValid(
  outcome: Extract<ReturnType<typeof prepareBacktestProtocol>, { status: "requires_confirmation" }>,
  context: ServiceToolContext,
): Promise<void> {
  const { definition, ...protocol } = outcome.protocolDraft;
  const preflight = await withBacktestClient(context, (client) => client.preflight({
    definition: definition as unknown as Record<string, unknown>,
    protocol,
    trading_days: 35,
    data_policy: { mode: "strict", allow: [] },
    account: {},
    judgments: [],
  })).then(toPreflightView).catch(() => null);
  // 引擎暂不可达不阻断草案流程；run.start 仍会完整检查并如实失败。
  if (!preflight) return;
  const invalid = preflight.issues.find((issue) => issue.code === "INVALID_EXPRESSION");
  if (invalid) {
    throw new BacktestError(
      "BACKTEST_PROTOCOL_INVALID_EXPRESSION",
      `协议表达式未通过引擎预检：${invalid.detail ?? invalid.remedy ?? "INVALID_EXPRESSION"}。请修正后重新 backtest.prepare；这份草案不会展示给用户，也不会登记确认。`,
    );
  }
}

/** 登记确认草案时校验协议可冻结（策略版本存在、草案通过结构校验），避免用户确认后才在执行端失败。 */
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

async function prepareBacktestTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const strategyId = stringInput(input?.strategyId);
  if (!strategyId) throw new Error("strategyId is required（用 strategy.list 查）");
  const versionId = stringInput(input?.versionId);
  const outcome = prepareBacktestProtocol({ context: backtestScope(context), strategyId, versionId, protocol: input?.protocol });
  await audit(context, {
    operation: "backtest.prepare", resourceType: "backtest_protocol", resourceId: strategyId,
    requestBody: { strategyId, versionId }, resultSummary: outcome.status,
  });
  const base = { ok: true, userId: context.userId, instanceId: context.instanceId, confirmationRequired: outcome.confirmationRequired };
  if (outcome.status === "reused") {
    const protocol = publicProtocol(outcome.protocol);
    return {
      ...base, status: "reused", protocol,
      next: { tool: "backtest.run.start", input: { protocolId: protocol.protocolId } },
      message: "该策略版本已有确认过的执行协议，无需再次确认：直接调用 backtest.run.start，只传 protocolId（见 next）。",
    };
  }
  if (outcome.status === "protocol_draft_required") {
    return { ...base, status: "protocol_draft_required", strategy: outcome.strategy, message: outcome.message, protocolShape: BACKTEST_PROTOCOL_SHAPE };
  }
  // 用户已确认过同策略版本的协议草案时，以那份草案为准：模型在确认轮习惯性重新
  // prepare，而它重新起草的协议常与已确认的有细微差异——不能让事后重写的草案取代
  // 用户确认过的语义，也不该因此再要一次确认（2026-11-30 镜像实测）。
  const latest = await latestUserMessage(context);
  if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
    const confirmed = await findExecutablePendingConfirmation(context, "backtest.protocol.freeze", latest.createdAt);
    const body = confirmed ? (confirmed.targetRequestBody as Record<string, unknown>) : undefined;
    if (body && stringInput(body.strategyId) === outcome.strategy.strategyId && stringInput(body.versionId) === outcome.strategy.versionId) {
      const confirmedProtocol = body.protocol as Record<string, unknown>;
      return {
        ...base, status: "requires_confirmation", userConfirmed: true,
        strategy: outcome.strategy,
        protocolDraft: confirmedProtocol,
        protocolSummary: describeProtocol(
          confirmedProtocol as unknown as Parameters<typeof describeProtocol>[0],
          confirmedProtocol.definition as Parameters<typeof describeProtocol>[1],
        ),
        confirmationId: confirmed!.record.id, expiresAt: confirmed!.record.expiresAt,
        message: "用户当前消息已经确认了这个策略版本的执行协议草案：不要再展示，也不要再要求确认，立即调用 backtest.protocol.freeze（只传 confirmationId 与 confirmedByUser:true）。本轮重新起草的协议内容不作数，以用户确认的草案为准；冻结后再启动回测。",
      };
    }
  }
  try {
    await assertProtocolDraftEngineValid(outcome, context);
  } catch (error) {
    await audit(context, {
      operation: "backtest.prepare", resourceType: "backtest_protocol", resourceId: strategyId,
      requestBody: { strategyId, versionId }, status: "denied",
      resultSummary: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  // 确认草案由服务端登记（2026-11-30 镜像定性：让模型转述 operation 与 payload 时，
  // 它凭记忆把草案登记成了 method_changes.propose，费率也被改——草案只能来自持有
  // 完整信息的服务端，模型只负责展示与等确认）。经 confirmations.request 的入口登记：
  // 用户已确认后模型仍习惯性重复 prepare，入口会把内容一致的重复登记复用成原草案
  // （注册早于确认消息），这里据此直接指路冻结，不再要第二次确认（同 09-03 确认死循环）。
  const registered = await requestConfirmation(
    { operation: outcome.confirmation.operation, payload: outcome.confirmation.payload, summary: `执行协议草案：${outcome.strategy.strategyId}` },
    context,
  );
  const userConfirmed = (registered as Record<string, unknown>).reused === true;
  const warning = stringInput((registered as Record<string, unknown>).warning);
  const warnings = outcome.warnings;
  return {
    ...base, status: "requires_confirmation", userConfirmed,
    strategy: outcome.strategy, protocolSummary: outcome.protocolSummary, protocolDraft: outcome.protocolDraft,
    confirmationId: registered.confirmationId, expiresAt: registered.expiresAt,
    ...(warning ? { warning } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    message: userConfirmed
      ? "这份执行协议草案已登记，且用户当前消息已经确认它：不要再展示，也不要再要求确认，立即调用 backtest.protocol.freeze（只传 confirmationId 与 confirmedByUser:true）。"
      : [
        "这是该策略版本首次回测，确认草案已登记（confirmationId）。",
        ...(warnings.length > 0
          ? [`先处理 warnings：${warnings.join(" ")} 若据此修改了协议，重新 backtest.prepare；不要把带着未处理问题的草案交给用户确认。`]
          : []),
        "向用户展示执行语义（protocolSummary），等用户明确确认后调用 backtest.protocol.freeze（只传 confirmationId 与 confirmedByUser:true）。",
        "费率与初始资金是运行级参数：用户在请求里给了费率或本金时，不要请用户迁就引擎默认值，启动时在 backtest.run.start 的 account 里按用户给的原值传入（万 2.5 = 0.00025）。",
        "不要再调用 confirmations.request 登记回测草案，也不要在用户确认后重新 backtest.prepare。用户对语义有异议时修改 protocol 重新 backtest.prepare，不要跳过确认。",
      ].join(""),
  };
}

async function freezeBacktestProtocolTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const confirmation = await prepareBoundConfirmation(input, context, "backtest.protocol.freeze");
  const payload = confirmation.payload;
  const strategyId = stringInput(payload.strategyId);
  if (!strategyId) throw new Error("strategyId is required");
  const frozen = freezeBacktestProtocol({
    context: backtestScope(context), strategyId, versionId: stringInput(payload.versionId),
    protocol: payload.protocol, confirmationId: confirmation.confirmationId,
  });
  await confirmation.consume();
  await audit(context, {
    operation: "backtest.protocol.freeze", resourceType: "backtest_protocol", resourceId: strategyId,
    requestBody: { strategyId, versionId: frozen.protocol.strategyVersionId, protocolHash: frozen.protocol.protocolHash },
    resultSummary: `${frozen.status} protocol ${frozen.protocol.protocolId}`,
  });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, status: frozen.status, protocol: frozen.protocol,
    // 下一步调用原样给出（2026-11-30 镜像：冻结后模型把协议 id 填进了 replayOfRunId，连拒三次）
    next: { tool: "backtest.run.start", input: { protocolId: frozen.protocol.protocolId } },
    note: `执行协议已冻结，尚未回测。下一步直接调用 backtest.run.start，只传 protocolId="${frozen.protocol.protocolId}"（不要传 confirmationId、strategyId 或 replayOfRunId）。同一策略版本之后的运行不再需要确认协议，也不要再 backtest.prepare。`,
  };
}

function runInputOf(input: Record<string, unknown> | undefined): BacktestRunInput {
  return {
    protocolId: stringInput(input?.protocolId) ?? "",
    startDate: typeof input?.startDate === "string" ? input.startDate : undefined,
    endDate: typeof input?.endDate === "string" ? input.endDate : undefined,
    tradingDays: typeof input?.tradingDays === "number" ? input.tradingDays : undefined,
    benchmark: input?.benchmark === null ? null : typeof input?.benchmark === "string" ? input.benchmark.trim() : undefined,
    dataPolicy: (input?.dataPolicy && typeof input.dataPolicy === "object" ? input.dataPolicy : undefined) as BacktestRunInput["dataPolicy"],
    account: (input?.account && typeof input.account === "object" ? input.account : undefined) as Record<string, unknown>,
    judgments: Array.isArray(input?.judgments) ? input.judgments : undefined,
    // 模型偶尔把空值序列化成字符串 "null"/"undefined"：按未提供处理，不当作一个 runId
    replayOfRunId: cleanOptionalId(input?.replayOfRunId),
  };
}

function cleanOptionalId(value: unknown): string | undefined {
  const id = stringInput(value);
  return id === "null" || id === "undefined" ? undefined : id;
}

/** 某张确认在同一 scope 内冻结出的协议 id；没有则 undefined。 */
function protocolFrozenBy(scope: BacktestRuntimeContext, confirmationId: string): string | undefined {
  const row = sqlite.prepare(`
    SELECT protocol_id FROM backtest_protocols
    WHERE confirmation_id=? AND user_id=? AND project_id=? AND instance_id=?
  `).get(confirmationId, scope.userId, scope.projectId, scope.instanceId) as { protocol_id: string } | undefined;
  return row?.protocol_id;
}

async function startBacktestRunForCurrentTurn(context: ServiceToolContext, scope: BacktestRuntimeContext, run: BacktestRunInput) {
  const activeTurn = context.conversationId
    ? getCurrentTurnId({ userId: context.userId, instanceId: context.instanceId, conversationId: context.conversationId })
    : null;
  if (activeTurn) {
    const existing = findUnfinishedBacktestRunForTurn(scope, run.protocolId);
    if (existing) return { status: "existing" as const, run: publicBacktestRun(existing) };
  }
  return startBacktestRun({ context: scope, run });
}

function startedBacktestResponse(
  context: ServiceToolContext,
  started: { status: "started" | "existing"; run: ReturnType<typeof publicBacktestRun> },
  note: string,
  extra: Record<string, unknown> = {},
) {
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, status: started.status, run: started.run, ...extra,
    next: { tool: "backtest.run.get", input: { runId: started.run.runId, waitForTerminal: true } },
    note: started.status === "existing" ? `本轮已经有一笔同协议回测在执行，复用该运行，不按漂移后的参数另跑一笔。${STARTED_NOTE}` : note,
  };
}

function findConfirmedBacktestDataPolicy(
  scope: BacktestRuntimeContext,
  protocolId: string,
  required: string[],
): { confirmationId: string; dataPolicy: NonNullable<BacktestRunInput["dataPolicy"]> } | undefined {
  const rows = sqlite.prepare(`
    SELECT id,request_body FROM pending_sandbox_confirmations
    WHERE user_id=? AND project_id=? AND instance_id=? AND operation='backtest.run.start' AND status='confirmed'
    ORDER BY updated_at DESC LIMIT 50
  `).all(scope.userId, scope.projectId, scope.instanceId) as Array<{ id: string; request_body: string }>;
  for (const row of rows) {
    const body = safeJson(row.request_body) as Record<string, unknown>;
    if (stringInput(body.protocolId) !== protocolId) continue;
    const policy = body.dataPolicy;
    if (!isRecord(policy) || policy.mode !== "allow_degraded" || !Array.isArray(policy.allow)) continue;
    const allowed = new Set(policy.allow.filter((item): item is string => typeof item === "string"));
    if (required.every((code) => allowed.has(code))) {
      return { confirmationId: row.id, dataPolicy: { mode: "allow_degraded", allow: [...required].sort() } };
    }
  }
  return undefined;
}

async function startBacktestRunTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = backtestScope(context);

  // 带了确认字段的调用分两种（2026-11-30 镜像：模型在协议冻结后反复把冻结用的
  // confirmationId 带进这里，一次实测连拒十次也没自纠）：
  //   · 带的是协议冻结的确认 —— 它在表达“协议已确认，请启动”。运行本身不需要确认
  //     （只有数据近似需要），所以忽略这两个字段、按普通运行继续。不放宽任何保证：
  //     协议必须已冻结，数据准入与降级确认照常执行。
  //   · 带的是同意近似的确认 —— 按已确认的草案执行（唯一的确认场景）。
  if (input?.confirmedByUser === true) {
    const confirmationId = stringInput(input?.confirmationId);
    const owner = confirmationId
      ? (await db
        .select({ operation: pendingSandboxConfirmations.operation })
        .from(pendingSandboxConfirmations)
        .where(eq(pendingSandboxConfirmations.id, confirmationId))
        .limit(1))[0]
      : undefined;
    if (owner?.operation !== "backtest.protocol.freeze") {
      if (!confirmationId) throw new Error(START_NEEDS_NO_CONFIRMATION);
      const confirmation = await prepareBoundConfirmation(input, context, "backtest.run.start");
      const started = await startBacktestRunForCurrentTurn(context, scope, {
        ...(confirmation.payload as unknown as BacktestRunInput), idempotencyKey: `confirmed:${confirmation.confirmationId}`,
      });
      await confirmation.consume();
      await audit(context, {
        operation: "backtest.run.start", resourceType: "backtest_run", resourceId: started.run.runId,
        requestBody: { protocolId: started.run.protocolId, confirmationId: confirmation.confirmationId },
        resultSummary: `started ${started.status} status=${started.run.status}`,
      });
      return startedBacktestResponse(context, started, STARTED_NOTE);
    }
    // 冻结的确认只用来定位协议：没带 protocolId 时，用的就是这张确认冻结出的那份协议
    const protocolId = stringInput(input?.protocolId) ?? protocolFrozenBy(scope, confirmationId!);
    if (!protocolId) throw new Error(`这张确认（${confirmationId}）没有冻结出任何协议：请先 backtest.protocol.freeze，再 backtest.run.start。`);
    input = { ...input, protocolId };
  }

  const run = runInputOf(input);
  if (!run.protocolId) throw new Error("protocolId is required（backtest.prepare 可得）");
  // id 防呆：首次运行只认协议 id；重放只认已有运行的 runId。形状不对时直接指路，
  // 不让一个“run 不存在”的查找错误把模型带偏去猜别的 id。
  if (run.replayOfRunId && !run.replayOfRunId.startsWith("brun_")) {
    throw new Error(
      `replayOfRunId 只接受已有运行的 runId（brun_…），收到的是 "${run.replayOfRunId}"。首次回测不要传 replayOfRunId，只传 protocolId（backtest.protocol.freeze 返回的 protocol.protocolId，bproto_…）。`,
    );
  }
  if (run.replayOfRunId) {
    const started = await startBacktestRunForCurrentTurn(context, scope, run);
    await audit(context, {
      operation: "backtest.run.start", resourceType: "backtest_run", resourceId: started.run.runId,
      requestBody: { protocolId: run.protocolId, replayOfRunId: run.replayOfRunId }, resultSummary: `replay ${started.status}`,
    });
    return startedBacktestResponse(context, started, REPLAY_NOTE);
  }

  // 首次提交：先做数据准入。需要用户同意近似时不启动、由服务端登记确认草案；其它阻断如实返回、不建运行。
  const protocol = getBacktestProtocol(scope, run.protocolId);
  const request = normalizeRunRequest(run);
  const judgments = normalizeJudgments(run.judgments, scope, canonicalProtocolOf(protocol));
  const preflight = toPreflightView(
    await withBacktestClient(context, (client) => client.preflight(qsseBaseRequest(protocol, request, judgments))),
  );
  if (preflight.status === "blocked" && preflight.degradations_required.length > 0) {
    // 用户已明确同意过同一协议的近似（草案注册早于那条同意消息）：直接按那份草案启动，
    // 参数以草案为准。模型重新提交的运行参数常有漂移，不能让漂移的参数另起一份草案、
    // 再以“同意早于草案”要第二次确认（2026-11-30 镜像实测；涨跌停只能近似是生产常态，
    // 这一步是必经之路）。执行前的时序与状态校验由 prepareBoundConfirmation 照常完成。
    const latest = await latestUserMessage(context);
    if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
      const agreed = await findExecutablePendingConfirmation(context, "backtest.run.start", latest.createdAt);
      const agreedBody = agreed ? (agreed.targetRequestBody as Record<string, unknown>) : undefined;
      if (agreedBody && stringInput(agreedBody.protocolId) === run.protocolId) {
        const confirmation = await prepareBoundConfirmation(
          { confirmationId: agreed!.record.id, confirmedByUser: true }, context, "backtest.run.start",
        );
        const started = await startBacktestRunForCurrentTurn(context, scope, {
          ...(confirmation.payload as unknown as BacktestRunInput), idempotencyKey: `confirmed:${confirmation.confirmationId}`,
        });
        await confirmation.consume();
        await audit(context, {
          operation: "backtest.run.start", resourceType: "backtest_run", resourceId: started.run.runId,
          requestBody: { protocolId: started.run.protocolId, confirmationId: confirmation.confirmationId },
          resultSummary: `started ${started.status} status=${started.run.status} (agreement draft registered before the user's confirmation)`,
        });
        return startedBacktestResponse(context, started, `${STARTED_NOTE} 用户已同意的数据近似按已登记的草案生效，运行参数以该草案为准。`);
      }
    }

    // 近似许可属于同协议下的用户授权事实，可跨会话和运行复用；只带许可代码，
    // 不带历史窗口、账户或判断。每次仍先 preflight，新近似代码必须重新确认。
    const previousConsent = run.dataPolicy?.mode === "strict"
      ? undefined
      : findConfirmedBacktestDataPolicy(scope, run.protocolId, preflight.degradations_required);
    if (previousConsent) {
      const started = await startBacktestRunForCurrentTurn(context, scope, { ...run, dataPolicy: previousConsent.dataPolicy });
      await audit(context, {
        operation: "backtest.run.start", resourceType: "backtest_run", resourceId: started.run.runId,
        requestBody: { protocolId: started.run.protocolId, reusedDataConsentId: previousConsent.confirmationId },
        resultSummary: `started ${started.status} status=${started.run.status} (reused confirmed data approximations)`,
      });
      return startedBacktestResponse(context, started, `${STARTED_NOTE} 本次所需近似与同协议此前已确认的许可一致，无需重复确认。`, {
        preflight, reusedDataConsent: { confirmationId: previousConsent.confirmationId, allow: previousConsent.dataPolicy.allow },
      });
    }

    // 同 backtest.prepare：同意近似的草案由服务端登记（走 confirmations.request 入口），模型不转述 payload
    const registered = await requestConfirmation(
      {
        operation: "backtest.run.start",
        payload: { ...run, dataPolicy: { mode: "allow_degraded", allow: preflight.degradations_required } },
        summary: `同意近似后回测：${run.protocolId}`,
      },
      context,
    );
    const userConfirmed = (registered as Record<string, unknown>).reused === true;
    const warning = stringInput((registered as Record<string, unknown>).warning);
    return {
      ok: true, userId: context.userId, instanceId: context.instanceId,
      status: "degradation_confirmation_required", confirmationRequired: true, userConfirmed, preflight, degradations: preflight.degradations,
      confirmationId: registered.confirmationId, expiresAt: registered.expiresAt,
      ...(warning ? { warning } : {}),
      message: userConfirmed
        ? "用户当前消息已经同意这些近似：不要再要求确认，立即带 confirmationId 与 confirmedByUser:true 调用本工具启动。"
        : "这次回测只能带着近似运行，需要用户明确同意，确认草案已登记（confirmationId）。把 degradations 里每项的 impact 和 remedy 讲给用户，等用户确认后带 confirmationId 与 confirmedByUser:true 调用本工具（不要再登记草案）。用户不同意就不要启动。",
    };
  }
  if (preflight.status === "blocked") {
    await audit(context, {
      operation: "backtest.run.start", resourceType: "backtest_run", resourceId: run.protocolId,
      requestBody: { protocolId: run.protocolId }, status: "denied",
      resultSummary: `blocked before start: ${preflight.issues.filter((item) => item.severity === "blocking").map((item) => item.code).join(",")}`,
    });
    return {
      ok: true, userId: context.userId, instanceId: context.instanceId, status: "blocked", preflight,
      message: "数据准入未通过，没有启动回测，也没有生成任何成交或绩效。把 preflight.issues 里的阻断原因与 remedy 告诉用户；解决后再重新发起。",
    };
  }
  const started = await startBacktestRunForCurrentTurn(context, scope, run);
  await audit(context, {
    operation: "backtest.run.start", resourceType: "backtest_run", resourceId: started.run.runId,
    requestBody: { protocolId: run.protocolId, request }, resultSummary: `started ${started.status} (preflight ${preflight.status})`,
  });
  return startedBacktestResponse(context, started, STARTED_NOTE, { preflight });
}

async function getBacktestRunTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = backtestScope(context);
  const runId = stringInput(input?.runId);
  if (!runId) {
    const runs = listBacktestRuns({ ...scope, conversationId: context.conversationId }).map(publicBacktestRun);
    await audit(context, { operation: "backtest.run.get", resourceType: "backtest_run", requestBody: {}, resultSummary: `listed ${runs.length} runs` });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, runs, note: "本会话最近的回测运行。" };
  }
  const section = stringInput(input?.section);
  const shouldWait = !section && input?.waitForTerminal !== false
    && (input?.waitForTerminal === true || Boolean(context.conversationId && !context.taskType));
  let row = getBacktestRun(scope, runId);
  let waitTimedOut = false;
  if (shouldWait) {
    const waited = await waitForBacktestRunTerminal({
      context: scope, runId, signal: context.abortSignal,
      timeoutMs: clampInteger(input?.waitTimeoutMs, 1, 120_000, 120_000),
    });
    row = waited.run;
    waitTimedOut = waited.timedOut;
  }
  let sectionData: Record<string, unknown> | null = null;
  // 明细分节按需从 QSSE 读取；只有到了 QSSE 终态的运行才有结果可读
  if (section && row.qsseRunId && (QSSE_RUN_TERMINAL_STATUSES as readonly string[]).includes(row.status)) {
    sectionData = await withBacktestClient(context, (client) => client.result(
      row.qsseRunId as string, assertSection(section),
      clampInteger(input?.offset, 0, 1_000_000, 0), clampInteger(input?.limit, 1, 1000, 200),
    ));
  }
  await audit(context, {
    operation: "backtest.run.get", resourceType: "backtest_run", resourceId: runId,
    requestBody: { section, waitForTerminal: shouldWait, waitTimedOut }, resultSummary: `status=${row.status}`,
  });
  const hasResult = BACKTEST_RESULT_STATUSES.has(row.status);
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, run: publicBacktestRun(row),
    ...(sectionData ? { section: sectionData } : {}),
    ...(shouldWait ? { waitForTerminal: true, waitTimedOut } : {}),
    ...(hasResult
      ? { next: { tool: "backtest.result.publish", input: { runId } } }
      : waitTimedOut
        ? { next: { tool: "backtest.run.get", input: { runId, waitForTerminal: true } } }
        : {}),
    ...(waitTimedOut
      ? { note: "本次同步等待窗口已到，但回测仍在执行，这不是失败。立即按 next 用相同 runId 继续等待；不要结束本轮，不要重复启动，也不要让用户提供结果。" }
      : hasResult
        ? { note: "回测已到可发布终态。立即按 next 调用 backtest.result.publish 生成 XLSX，再根据真实结果完成本轮回复。" }
        : {}),
  };
}

async function publishBacktestResultTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const runId = stringInput(input?.runId);
  if (!runId) throw new Error("runId is required（backtest.run.get 可得）");
  const scope = backtestScope(context);
  const row = getBacktestRun(scope, runId);
  if (!BACKTEST_RESULT_STATUSES.has(row.status) || !row.qsseRunId) {
    throw new Error(`该运行的状态是 ${row.status}，没有可发布的量化结果；只有 succeeded/degraded 的运行才能发布 XLSX。`);
  }
  const wechatChannel = context.channel === "weixin-mobile";
  // 与对话内表格同一交付路径：附件卡片 + 用户主动保存，不自动写入「我的文件」
  const delivered = (artifact: ConversationArtifactRecord, duplicated: boolean) => ({
    ok: true, artifact, fileName: path.basename(artifact.relativePath), runId, duplicated,
    delivery: {
      location: "conversation_artifact_card",
      savedToMyFiles: false,
      instruction: wechatChannel
        ? `回测报告已生成为附件卡片，挂在网页端 Portal 本次会话的回复下方（微信端只发送文字）。请告知用户可在网页端打开本会话查看和下载；${resolveWebConversationLocationHint(context.conversationId)}。如需留存，在网页端卡片上点「保存到我的文件」。`
        : "回测报告已生成本次回复下方的附件卡片（可预览/下载），尚未保存到「我的文件」：用户明确要求保存时才说明已入库。报告里的数字全部来自回测结果，不要在正文重算或改写。",
    },
  });
  // 同一运行重复发布：返回已有产物，不重新生成（压缩包带生成时刻，重新生成的字节会变；内容本就相同）
  if (row.artifactId) {
    const existing = findConversationArtifactById({ userId: context.userId, instanceId: context.instanceId, artifactId: row.artifactId });
    if (existing) {
      await audit(context, {
        operation: "backtest.result.publish", resourceType: "conversation_artifact", resourceId: existing.artifactId,
        requestBody: { runId }, resultSummary: "already published; returned the existing artifact",
      });
      return delivered(existing, true);
    }
  }
  // 上一次发布的产物已被清理：重新生成并改绑。固定幂等键会命中那条（可能只是软删除的）旧记录——
  // 字节相同返回已删除产物、字节不同直接冲突——所以改绑必须用新的唯一键新建产物。
  const rebinding = Boolean(row.artifactId);
  const sections = await withBacktestClient(context, (client) => fetchBacktestSections(client, row.qsseRunId as string));
  // 工作簿只由结果分节生成，模型不参与
  const bytes = await buildBacktestWorkbook({
    runId, qsseRunId: row.qsseRunId as string, snapshotId: row.snapshotId, generatedAt: row.finishedAt ?? row.updatedAt, sections,
  });
  const fileName = backtestReportFileName(runId, row.finishedAt);
  const projectId = context.projectId || DEFAULT_PROJECT_ID;
  const projectRoot = await resolveProjectStorageRoot({ userId: context.userId, projectId, instanceId: context.instanceId });
  const deliveryDir = path.join(projectRoot, "deliveries");
  await mkdir(deliveryDir, { recursive: true });
  await writeFile(path.join(deliveryDir, fileName), bytes);
  const artifact = await publishConversationArtifact({
    userId: context.userId,
    instanceId: context.instanceId,
    relativePath: `deliveries/${fileName}`,
    kind: "data",
    title: `回测报告 ${fileName.replace(/^backtest-|\.xlsx$/g, "")}`,
    idempotencyKey: rebinding ? `backtest-report:${runId}:rebind:${Date.now()}` : `backtest-report:${runId}`,
    scope: {
      projectId,
      assistantId: context.instanceId,
      conversationId: context.conversationId ?? null,
      source: "artifacts.publish",
    },
  });
  markRunPublished(scope, runId, artifact.artifactId, `deliveries/${fileName}`, { rebind: rebinding });
  await audit(context, {
    operation: "backtest.result.publish", resourceType: "conversation_artifact", resourceId: artifact.artifactId,
    requestBody: { runId, rebinding }, resultSummary: `published backtest xlsx bytes=${bytes.length} artifact=${artifact.artifactId} (unsaved)`,
  });
  return delivered(artifact, false);
}

async function recordOperationTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  // 带确认：按已确认的草案执行
  if (input?.confirmedByUser === true) {
    return saveConfirmedOperation(await prepareBoundConfirmation(input, context, "operation.record"), context);
  }
  // 未带确认，但用户已明确确认过本会话里登记的操盘草案（草案早于那条确认消息）：按用户
  // 确认过的草案直接保存。模型在确认轮常重新提交一遍记录且内容漂移（把“下午”补成具体
  // 时刻），内容比对不等就会另起一份草案、再以“确认早于草案”要第二次确认（2026-11-30 镜像）。
  const latest = await latestUserMessage(context);
  if (latest && isExplicitConfirmationText(latest.content?.trim() || "")) {
    const agreed = await findExecutablePendingConfirmation(context, "operation.record", latest.createdAt);
    if (agreed) {
      const confirmation = await prepareBoundConfirmation({ confirmationId: agreed.record.id, confirmedByUser: true }, context, "operation.record");
      return saveConfirmedOperation(confirmation, context);
    }
  }
  // 其余未带确认的调用就是“登记草案”：草案由服务端登记并返回 confirmationId（2026-11-30 镜像：
  // 让模型自己经 confirmations.request 登记时，它两次把 operation 写成了 method_changes.propose，
  // 最后只展示内容却没登记，用户确认后又落入“草案晚于确认”的循环）。
  const { summary: _summary, ...payload } = stripConfirmationFields(input);
  const registered = await requestConfirmation({ operation: "operation.record", payload, summary: "操盘记录草案" }, context);
  const warning = stringInput((registered as Record<string, unknown>).warning);
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId,
    status: "confirmation_required", confirmationRequired: true, userConfirmed: false,
    record: normalizeOperationRecord(payload), confirmationId: registered.confirmationId, expiresAt: registered.expiresAt,
    ...(warning ? { warning } : {}),
    message: "确认草案已登记（confirmationId）。把这份记录原样展示给用户，等用户明确确认后调用 operation.record（只传 confirmationId 与 confirmedByUser:true）；不要用 confirmations.request 另行登记，也不要在用户确认后重新提交记录。",
  };
}

/** 按已确认的草案落库；幂等键绑定确认单，同一确认重复执行不会写出第二条。 */
async function saveConfirmedOperation(
  confirmation: Awaited<ReturnType<typeof prepareBoundConfirmation>>,
  context: ServiceToolContext,
) {
  const saved = recordOperation(
    { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId },
    confirmation.payload,
    `confirmation:${confirmation.confirmationId}`,
  );
  await confirmation.consume();
  await audit(context, {
    operation: "operation.record", resourceType: "operation_record", resourceId: saved.record.factId,
    requestBody: {
      environment: saved.record.environment, symbol: saved.record.symbol, action: saved.record.action, quantity: saved.record.quantity,
    },
    resultSummary: saved.duplicated ? "duplicate (same idempotency key and content)" : `recorded ${saved.record.environment} ${saved.record.action}`,
  });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, record: saved.record, duplicated: saved.duplicated,
    environmentNotice: operationNotice(saved.record.environment),
    note: "记录已保存。它只是一条操盘记录：不改变持仓、不触发任何交易；需要改持仓请走持仓变更流程。",
  };
}

async function listOperationsTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const environment = input?.environment === "live" || input?.environment === "paper" || input?.environment === "backtest"
    ? input.environment : undefined;
  const symbol = stringInput(input?.symbol);
  const result = listOperations(
    { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId },
    { environment, symbol, fromDate: stringInput(input?.fromDate), toDate: stringInput(input?.toDate), limit: clampInteger(input?.limit, 1, 500, 50) },
  );
  await audit(context, {
    operation: "operation.list", resourceType: "operation_record", requestBody: { environment, symbol },
    resultSummary: `listed ${result.items.length} operation records`,
  });
  return { ok: true, userId: context.userId, instanceId: context.instanceId, ...result };
}

const CONFIRMED_WRITE_OPERATIONS = new Set([
  // 复盘方法契约（T-837）：首次起草或修改后冻结，草案由 review.method.draft 在服务端登记
  "review.method.freeze",
  "portfolio.apply_changes",
  "onboarding.confirm_portfolio",
  "onboarding.confirm_step",
  "watchlist.add",
  "watchlist.add_many",
  "plans.set",
  "plans.watch_conditions",
  "method_changes.propose",
  "method_changes.apply",
  "preferences.apply",
  "watch_rules.create",
  "watch_rules.update",
  "watch_rules.delete",
  "assets.delete",
  "automation.delete",
  "conversation.delete",
  "skill.set_enabled",
  "skill.uninstall",
  // 完整回测：首次为策略版本冻结执行协议、允许数据近似后启动、用户主动记录操盘。
  // 同协议换日期/基准的普通运行不走确认，直接 backtest.run.start。
  "backtest.protocol.freeze",
  "backtest.run.start",
  "operation.record",
]);

// ===== 复盘方法与结果（T-837，2026-12-05） =====

function reviewScopeOf(context: ServiceToolContext): ReviewScope {
  return { userId: context.userId, projectId: context.projectId || DEFAULT_PROJECT_ID, instanceId: context.instanceId };
}

/** 契约的人读摘要：给模型展示给用户确认用，不替代契约全文。 */
function reviewContractSummary(contract: ReviewMethodContract): string {
  return contract.items.map((item) => {
    const shape = item.shape === "table"
      ? `表格（每行：${item.table!.entityKey.join(" + ")}${item.table!.dateKey ? "，按日期累积" : ""}；列：${item.table!.columns.map((column) => column.label).join("、")}）`
      : item.shape === "entries"
        ? `条目（字段：${item.entries!.fields.join("、")}${item.entries!.statuses ? `；状态：${item.entries!.statuses.join(" / ")}` : ""}）`
        : "文本";
    return `- ${item.itemId}${item.conclusion ? "（结论）" : ""}：${item.question} → ${shape}`;
  }).join("\n");
}

async function listReviewMethodsTool(_input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const methods = listReviewMethods(reviewScopeOf(context));
  await audit(context, { operation: "review.method.list", resourceType: "review_method", requestBody: {}, resultSummary: `${methods.length} methods` });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, methods,
    note: "当前用户的复盘方法（名称、周期、复盘项与已累积的周期数）。要看某次结果用 review.results.query；要新建或修改方法用 review.method.draft。",
  };
}

/**
 * 起草复盘方法：模型把用户的自然语言方法翻译成契约，服务端校验后登记确认草案。
 * 草案只能来自这里，不让模型经 confirmations.request 转述（同回测协议的做法）。
 */
async function draftReviewMethodTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = reviewScopeOf(context);
  let contract: ReviewMethodContract;
  try {
    contract = normalizeReviewContract(input?.contract);
  } catch (error) {
    await audit(context, {
      operation: "review.method.draft", resourceType: "review_method", status: "denied", requestBody: { contract: input?.contract },
      resultSummary: error instanceof Error ? error.message : String(error),
    });
    throw new Error(`契约草案未通过校验：${(error as Error).message}。请修正后重新调用 review.method.draft，不要把未通过的草案交给用户确认。`);
  }
  const methodId = stringInput(input?.methodId) || null;
  if (methodId) reviewMethodContract(scope, methodId); // 必须是当前用户已有的方法
  const registered = await requestConfirmation(
    {
      operation: "review.method.freeze",
      payload: { ...(methodId ? { methodId } : {}), contractJson: JSON.stringify(contract) },
      summary: `复盘方法契约草案：${contract.name}`,
    },
    context,
  ) as Record<string, unknown>;
  const userConfirmed = registered.reused === true;
  const warning = stringInput(registered.warning);
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, status: "requires_confirmation", userConfirmed,
    method: { methodId: methodId ?? null, name: contract.name, version: methodId ? reviewMethodContract(scope, methodId).version + 1 : 1 },
    contract, contractSummary: reviewContractSummary(contract),
    confirmationId: registered.confirmationId, expiresAt: registered.expiresAt,
    ...(warning ? { warning } : {}),
    message: userConfirmed
      ? "这份契约草案已登记，且用户当前消息已经确认它：不要再展示，立即调用 review.method.freeze（只传 confirmationId 与 confirmedByUser:true）。"
      : [
        "复盘方法的契约草案已登记（confirmationId）。",
        `向用户展示 contractSummary（${methodId ? `这是对方法「${contract.name}」的修改，冻结后成为新版本，历史结果不受影响` : "这是新方法，冻结后会按 ${contract.schedule.frequency} ${contract.schedule.time} 自动运行"}），用用户能理解的话说明每个复盘项问什么、结果长什么样。`,
        "用户确认后调用 review.method.freeze（只传 confirmationId 与 confirmedByUser:true）。用户有异议就修改 contract 重新 review.method.draft，不要跳过确认。",
        "不要用 confirmations.request 另行登记复盘方法草案。",
      ].join(""),
  };
}

async function freezeReviewMethodTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = reviewScopeOf(context);
  const confirmation = await prepareBoundConfirmation(input, context, "review.method.freeze");
  const raw = confirmation.payload.contractJson;
  let contractJson: unknown;
  try {
    contractJson = JSON.parse(typeof raw === "string" ? raw : "");
  } catch {
    throw new Error("confirmation invalid: 草案里的契约不是合法 JSON。请重新 review.method.draft。");
  }
  const methodId = stringInput(confirmation.payload.methodId) || null;
  let frozen: Awaited<ReturnType<typeof freezeReviewMethod>>;
  try {
    frozen = await freezeReviewMethod(scope, {
      methodId, contract: contractJson,
      provenance: { confirmationId: confirmation.confirmationId, traceId: context.traceId ?? null, model: context.actualModel ?? null, modelSource: context.modelSource ?? null },
    });
  } catch (error) {
    throw new Error(`复盘方法冻结失败，没有写入任何内容：${(error as Error).message}`);
  }
  if (frozen.created) await enableReviewMethodSchedule(scope, frozen.methodId);
  await confirmation.consume();
  await audit(context, {
    operation: "review.method.freeze", resourceType: "review_method", resourceId: frozen.methodId,
    requestBody: { methodId: frozen.methodId, versionId: frozen.versionId, confirmationId: confirmation.confirmationId },
    resultSummary: `${frozen.created ? "created" : "new version"} v${frozen.version}`,
  });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId,
    methodId: frozen.methodId, versionId: frozen.versionId, version: frozen.version, created: frozen.created, taskId: frozen.taskId,
    contract: contractJson as ReviewMethodContract,
    note: frozen.created
      ? `复盘方法「${(contractJson as ReviewMethodContract).name}」已冻结为第 1 版，并已启用定时运行。Portal 的「复盘」页会按契约展示每次运行的结果。用户要现在就跑一次时，触发这个任务的立即运行（automation 任务 ${frozen.taskId}）。`
      : `复盘方法已冻结为第 ${frozen.version} 版，从下一次运行起生效；历史结果留在原版本下。`,
  };
}

/** 复盘运行里保存结果：只在绑定复盘方法的自动化任务运行中可用，周期键由服务端决定。 */
async function saveReviewResultTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = reviewScopeOf(context);
  const bound = reviewMethodForTask(scope, context.taskId);
  if (!bound) {
    throw new Error("review.result.save 只能在复盘方法的定时运行里调用。用户在对话里要求复盘时，先确认已有方法（review.method.list），再触发该方法的运行任务，不要在对话里直接保存结果。");
  }
  // 周期以被复盘的日期为准（结果里带日期的表），运行日期只是兜底。
  const runId = context.runId ?? context.traceId ?? null;
  let periodKey = reviewPeriodKeyForRun(scope, bound.method.method_id, runId);
  try {
    periodKey = reviewPeriodKeyForResult(scope, bound.method.method_id, runId, normalizeReviewResult(bound.contract, { items: input?.items }));
  } catch {
    // 结果不合法时保持运行日期，下方保存会给出具体的校验错误。
  }
  let saved: Awaited<ReturnType<typeof saveReviewResult>>;
  try {
    saved = saveReviewResult(scope, {
      methodId: bound.method.method_id, periodKey, items: input?.items, runId: context.runId ?? context.traceId ?? null,
      traceId: context.traceId ?? null, model: context.actualModel ?? null,
      status: input?.status === "degraded" ? "degraded" : "succeeded",
      note: typeof input?.note === "string" ? input.note : null, source: "run",
    });
  } catch (error) {
    if (error instanceof ReviewResultError) {
      await audit(context, {
        operation: "review.result.save", resourceType: "review_method", resourceId: bound.method.method_id, status: "denied",
        requestBody: { periodKey }, resultSummary: error.message,
      });
      throw new Error(`结果未通过契约校验，没有保存：${error.message}。请按契约修正 items 后重新调用 review.result.save；取不到的数据给 null 并在 note 里说明。`);
    }
    throw error;
  }
  await audit(context, {
    operation: "review.result.save", resourceType: "review_method", resourceId: bound.method.method_id,
    requestBody: { periodKey, versionId: saved.versionId }, resultSummary: saved.counts.map((count) => `${count.itemId}:${count.rows}rows/${count.entries}entries`).join(" "),
  });
  return {
    ok: true, userId: context.userId, instanceId: context.instanceId, saved: true, methodId: bound.method.method_id,
    periodKey, versionId: saved.versionId, counts: saved.counts,
    note: `本次复盘结果已保存（周期 ${periodKey}）。在 summary 里如实说明哪些复盘项数据完整、哪些缺失。`,
  };
}

async function queryReviewResultsTool(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const scope = reviewScopeOf(context);
  const methodId = stringInput(input?.methodId);
  if (!methodId) {
    const methods = listReviewMethods(scope);
    await audit(context, { operation: "review.results.query", resourceType: "review_method", requestBody: {}, resultSummary: `${methods.length} methods` });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, methods, note: "当前用户的复盘方法。传 methodId 查看结果。" };
  }
  const metric = stringInput(input?.metric);
  if (metric) {
    const itemId = stringInput(input?.itemId);
    if (!itemId) throw new Error("查走势需要同时给 itemId（哪个表）与 metric（哪一列）");
    const series = getReviewSeries(scope, methodId, itemId, metric, Array.isArray(input?.entities) ? input.entities.filter((item): item is string => typeof item === "string") : undefined);
    if (!series) throw new Error("itemId 不是带日期的表，或 metric 不是它的数值列");
    await audit(context, { operation: "review.results.query", resourceType: "review_method", resourceId: methodId, requestBody: { itemId, metric }, resultSummary: `${series.dates.length} dates / ${series.series.length} entities` });
    return { ok: true, userId: context.userId, instanceId: context.instanceId, kind: "series", series };
  }
  const result = getReviewResult(scope, methodId, stringInput(input?.periodKey) || null);
  if (!result) throw new Error("这个复盘方法还没有任何周期的结果");
  await audit(context, { operation: "review.results.query", resourceType: "review_method", resourceId: methodId, requestBody: { periodKey: result.periodKey }, resultSummary: `${result.items.length} items` });
  const contract = reviewMethodContract(scope, methodId).contract;
  return { ok: true, userId: context.userId, instanceId: context.instanceId, kind: "result", contract, result };
}

async function requestConfirmation(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const operation = stringInput(input?.operation);
  const payload = asRecord(input?.payload);
  if (!operation || !CONFIRMED_WRITE_OPERATIONS.has(operation)) throw new Error("operation is not confirmable");
  if (!context.conversationId) throw new Error("conversationId is required for confirmation");
  // 摩擦修复（2026-09-03 用户 111 确认死循环）：兜底模型在用户确认后每轮重复
  // 注册新草案，注册时间被反复推晚，「确认消息晚于草案注册」的时序校验永远
  // 不满足；且两轮构造的 payload 会漂移。用户已经确认过一个时序满足的草案
  // 时，内容一致的重复注册直接复用该草案并把执行路径告诉模型——重复构造
  // 的参数与注册记录以注册为准。内容不一致的是另一个草案（如新 candidate），
  // 正常新建并指路旧确认，不劫持。
  // 口径收窄（2026-09-08 用户 111 三连确认回归）：复用判定与执行校验都只比
  // 业务核心字段（代码/权重/股数/成本/现金等），持仓 name/notes 这类模型每轮
  // 必然重写的自由文本不再构成「另一个草案」；业务字段漂移（改权重/改代码/
  // 丢股数）仍正常新建并要求用户再确认。执行安全不变量不动：显式带上与注册
  // 记录不一致的业务参数执行仍然被拒。
  // 前移（2026-10-27 dyk 调仓三连败）：可执行草案的定位必须早于 payload 校验。
  // 此前契约不过或规划抛错都直接 throw，模型在确认轮送坏 payload 时只收到字段
  // 错误，永远走不到下方复用短路，连拒三次后放弃并向用户谎报"服务拒绝"。用户
  // 的确认指向的是已登记草案，与模型此刻送什么无关——payload 无效时同样复用
  // 并指路执行，原错误随 warning 返回供排查，拒绝账本照记。
  const latest = await latestUserMessage(context);
  const registeredAfterUserConfirmation = latest ? isExplicitConfirmationText(latest.content?.trim() || "") : false;
  const executable = registeredAfterUserConfirmation && latest
    ? await findExecutablePendingConfirmation(context, operation, latest.createdAt)
    : undefined;
  // T-506 P0（owner 2026-09-15 审查定案）：登记入口按操作做字段契约校验。此前畸形
  // 草案（模型自造 schema）能通过登记并进入确认阶段，之后只传 confirmationId 恢复
  // 出的草案缺字段、重写全字段又永不匹配，形成 A/B 双死路拒收循环。契约错误在
  // 此当场打回，模型可同轮修正重新登记；执行期比对与安全校验不受影响。
  const contract = validateConfirmationContract(operation, payload);
  if (!contract.ok) {
    await recordConfirmationRejection({
      scope: context, conversationId: context.conversationId,
      operation, stage: "register", reasonCode: "contract_invalid", detail: contract.error,
    });
    if (executable) return reuseExecutableConfirmation({ operation, payload, input, context, executable, ignoredPayloadError: contract.error });
    throw new Error(contract.error);
  }
  if (executable) {
    let canonical: Record<string, unknown>;
    try {
      canonical = await canonicalizeConfirmationPayload(operation, payload, context);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await recordConfirmationRejection({
        scope: context, conversationId: context.conversationId,
        operation, stage: "register", reasonCode: "business_invalid", detail,
      });
      return reuseExecutableConfirmation({ operation, payload, input, context, executable, ignoredPayloadError: detail });
    }
    const target = confirmationTarget(operation, canonical, context);
    const sameConfirmedMethodCandidate = operation === "method_changes.propose";
    if (sameConfirmedMethodCandidate || stableStringify(comparableConfirmationBody(operation, target.requestBody)) === stableStringify(comparableConfirmationBody(operation, executable.targetRequestBody))) {
      return reuseExecutableConfirmation({ operation, payload, input, context, executable });
    }
    // 内容不一致：这是新草案，正常注册（走下方通用路径），但 warning 指路
    // 用户确认已覆盖的旧草案，避免弱模型在新草案上反复要确认。
    const staleExecutableHint = `注意：用户当前消息也可用于执行已注册的草案 ${executable.record.id}（注册早于该消息）。若用户的确认指的就是它，请直接调用对应执行工具（只传该 confirmationId）；若确属新草案，展示它并等用户的下一条确认。`;
    const created = await registerConfirmationDraft(operation, payload, input, context);
    return { ...created, warning: created.warning ? `${created.warning} ${staleExecutableHint}` : staleExecutableHint };
  }
  return registerConfirmationDraft(operation, payload, input, context);
}

async function reuseExecutableConfirmation(args: {
  operation: string;
  payload: Record<string, unknown>;
  input: Record<string, unknown> | undefined;
  context: ServiceToolContext;
  executable: NonNullable<Awaited<ReturnType<typeof findExecutablePendingConfirmation>>>;
  /** 本次提交的 payload 无效（契约不过/规划抛错）时的原始错误：复用照常，错误随 warning 返回。 */
  ignoredPayloadError?: string;
}) {
  const { operation, payload, input, context, executable, ignoredPayloadError } = args;
  await audit(context, {
    operation: "confirmations.request",
    resourceType: executable.record.resourceType,
    resourceId: executable.record.resourceId ?? undefined,
    requestBody: { operation, payload, summary: stringInput(input?.summary), reusedConfirmationId: executable.record.id },
    resultSummary: ignoredPayloadError
      ? `reused pending confirmation ${executable.record.id} (user message is already an explicit confirmation; submitted payload ignored: ${ignoredPayloadError})`
      : `reused pending confirmation ${executable.record.id} (user message is already an explicit confirmation)`,
  });
  const subject = operation === "method_changes.propose" ? "方法候选" : "待执行变更";
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    confirmationId: executable.record.id,
    reused: true,
    operation,
    expiresAt: executable.record.expiresAt,
    instruction: `用户当前消息已确认这份${subject}（登记时间早于该确认消息）：请立即调用 ${operation}，传入 {confirmedByUser:true, confirmationId:"${executable.record.id}"}；服务端按已确认记录恢复业务参数并执行，不要重新登记，也不要再次要求用户确认。`,
    ...(ignoredPayloadError
      ? { warning: `本次提交的 payload 无效，已忽略且未登记为新草案（${ignoredPayloadError}）。执行只需 confirmedByUser 与 confirmationId 两个字段，不要再带业务字段。` }
      : {}),
  };
}

async function registerConfirmationDraft(
  operation: string,
  payload: Record<string, unknown>,
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext
) {
  // T-506 P2：登记端业务/可执行性校验拒绝进结构化账本（含 onboarding/portfolio
  // 等既有深度校验的失败），供按原因码统计趋势。
  let preview: Awaited<ReturnType<typeof validateConfirmationDraft>> = undefined;
  try {
    preview = await validateConfirmationDraft(operation, payload, context);
  } catch (error) {
    await recordConfirmationRejection({
      scope: context, conversationId: context.conversationId,
      operation, stage: "register", reasonCode: "business_invalid", detail: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  const canonical = await canonicalizeConfirmationPayload(operation, payload, context);
  const target = confirmationTarget(operation, canonical, context);
  const pending = await createSandboxConfirmation(mcpSandboxContext(context, `mcp-request:${Date.now()}`), target);
  await audit(context, {
    operation: "confirmations.request",
    resourceType: target.resourceType,
    resourceId: target.resourceId,
    requestBody: { operation, payload, summary: stringInput(input?.summary) },
    resultSummary: `confirmation requested for ${operation}`,
  });
  // 摩擦修复（2026-08-26 用户 111 调仓确认循环）：兜底模型常在用户已回复确认后才补注册
  // 草案，这类注册注定过不了「确认消息必须晚于草案注册」的时序校验。返回值里显式预警，
  // 引导模型本轮只展示草案、等用户下一条确认，而不是当轮直接写入被拒后让用户反复重确认。
  const latest = await latestUserMessage(context);
  const registeredAfterUserConfirmation = latest ? isExplicitConfirmationText(latest.content?.trim() || "") : false;
  const completenessWarnings = portfolioDraftCompletenessWarnings(operation, preview);
  return {
    ok: true,
    userId: context.userId,
    instanceId: context.instanceId,
    confirmationId: pending.id,
    operation,
    expiresAt: pending.expiresAt,
    ...(completenessWarnings.length > 0 ? { warnings: completenessWarnings } : {}),
    ...(registeredAfterUserConfirmation
      ? { warning: `本草案注册晚于用户当前已发送的确认消息，用户本轮的确认不能用于执行此草案：请在回复中展示草案，用户下一条确认消息到达后立即调用 ${operation} 完成写入（只传 confirmationId 即可）。` }
      : {}),
    ...(preview ? { preview } : {}),
  };
}

/** 2026-10-09 fresh 微信录入回归：模型被登记校验连续打回后会降级 payload，丢掉
 * 用户已提供的股数/成本，执行端又忠实写入残缺草案（4 只持仓数量全空 + 模型谎报
 * 已记账）。登记时对「三无」持仓（shares/weight/cost 全缺）显式警告，让模型在
 * 展示草案前就发现丢字段并重新登记完整草案；不硬拒——仅改备注等局部更新是合法
 * 场景，硬拒会复刻本次事故的连拒降级循环。 */
function portfolioDraftCompletenessWarnings(operation: string, preview: unknown): string[] {
  if (operation !== "portfolio.apply_changes" || !preview || typeof preview !== "object") return [];
  const upserted = (preview as { upsertedHoldings?: Array<{ code?: unknown; name?: unknown; shares?: unknown; weight?: unknown; cost?: unknown }> }).upsertedHoldings;
  if (!Array.isArray(upserted)) return [];
  const incomplete = upserted.filter((holding) => {
    const empty = (value: unknown) => value === null || value === undefined || value === "";
    return empty(holding.shares) && empty(holding.weight) && empty(holding.cost);
  });
  if (incomplete.length === 0) return [];
  const labels = incomplete
    .map((holding) => `${String(holding.name ?? holding.code)}(${String(holding.code)})`)
    .join("、");
  return [
    `草案完整性警告：${labels} 的 shares/weight/cost 全部为空，确认执行后将写入无数量、无成本的持仓。`
    + "若用户本轮已提供股数、成本价或权重，这份草案不完整：不要向用户展示它，先用包含这些字段的完整 payload 重新调用 confirmations.request 登记新草案，旧草案会自然过期；"
    + "仅当用户确实还没提供任何数量信息（例如只报了股票名单）时才可展示此草案，并在展示时明确告知持仓数量待补。",
  ];
}

/** 用户消息已是显式确认时，寻找同 operation、未过期、且注册时间早于该确认
 * 消息的 pending 草案（取最新一条）。时序条件保证这正是用户确认所指向的
 * 草案；调用方还需比对内容后才复用。 */
async function findExecutablePendingConfirmation(
  context: ServiceToolContext,
  operation: string,
  latestUserMessageCreatedAt: string
) {
  const rows = await db
    .select()
    .from(pendingSandboxConfirmations)
    .where(and(
      eq(pendingSandboxConfirmations.userId, context.userId),
      eq(pendingSandboxConfirmations.instanceId, context.instanceId),
      eq(pendingSandboxConfirmations.status, "pending"),
      eq(pendingSandboxConfirmations.operation, operation),
    ))
    .orderBy(desc(pendingSandboxConfirmations.createdAt))
    .limit(20);
  const now = Date.now();
  const record = rows.find((row) =>
    new Date(row.expiresAt).getTime() > now &&
    (row.conversationId ?? "") === (context.conversationId ?? "") &&
    new Date(row.createdAt).getTime() < new Date(latestUserMessageCreatedAt).getTime()
  );
  if (!record) return undefined;
  return { record, targetRequestBody: safeJson(record.requestBody) };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function validateConfirmationDraft(
  operation: string,
  payload: Record<string, unknown>,
  context: ServiceToolContext
) {
  // T-506 P2（owner 2026-09-15）：登记后立即可执行性检查——让「用户确认过的草案
  // 必然能落地」，而不是确认后才在执行端炸。三个有真实业务状态的契约操作：
  if (operation === "watch_rules.create") {
    const validation = await validateWatchRule({
      ...(payload as Record<string, unknown>),
      userId: context.userId,
      instanceId: context.instanceId,
    });
    if (!validation.ok) {
      throw new Error(`确认草案未通过 watch_rules.create 业务校验：${validation.errors.join("；")}。请修正后重新登记草案（可先用 watch_rules.validate 预检）。`);
    }
  }
  if (operation === "watchlist.add") {
    const code = stringInput(payload.code ?? payload.stockCode);
    const existing = code ? await watchlistBackend.find(context.userId, context.instanceId, code) : null;
    if (existing) {
      throw new Error(`确认草案不可执行：${existing.name}(${existing.code}) 已在自选池中，无需重复添加。请告知用户现状，不要继续登记此草案。`);
    }
  }
  if (operation === "watchlist.add_many") {
    // 条目形状/去重在归一化里强制；已存在的条目不拒整批（执行端跳过并明示），
    // 只在「全部都已存在」时打回——那种草案对用户没有任何可确认的新内容。
    const items = normalizeWatchlistBatchItems(payload.items);
    const existingCodes: string[] = [];
    for (const item of items) {
      const existing = await watchlistBackend.find(context.userId, context.instanceId, item.code);
      if (existing) existingCodes.push(`${existing.name}(${existing.code})`);
    }
    if (existingCodes.length === items.length) {
      throw new Error(`确认草案不可执行：items 中的 ${existingCodes.join("、")} 已全部在自选池中，没有可新增的标的。请告知用户现状，不要继续登记此草案。`);
    }
  }
  if (operation === "watch_rules.update") {
    const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
    const { id: _id, ...updates } = payload;
    const check = Number.isInteger(id) && id > 0
      ? await validateWatchRuleUpdate(id, updates as Record<string, unknown>, context.userId, context.instanceId)
      : null;
    if (!check || !check.ok) {
      throw new Error(`确认草案不可执行：watch_rules.update ${check ? check.errors.join("；") : `规则 id ${payload.id ?? "(空)"} 无效`}。请核对后重新登记草案（可先用 watch_rules.list 查现状）。`);
    }
  }
  if (operation === "watch_rules.delete") {
    const ids = normalizeWatchRuleIds(payload.ids);
    if (ids.length === 0) {
      throw new Error("确认草案不可执行：ids 必须是非空数字数组。请用 watch_rules.list 核对规则 id 后重新登记草案。");
    }
    const rawCount = new Set((Array.isArray(payload.ids) ? payload.ids : []).map((item) => Number(item))).size;
    if (rawCount > 20) {
      throw new Error(`确认草案不可执行：单次最多删除 20 条规则（本次 ${rawCount} 条）。请分批登记。`);
    }
    const missing = await missingWatchRuleIds(ids, context);
    if (missing.length > 0) {
      throw new Error(`确认草案不可执行：规则 ${missing.join("、")} 不存在或不属于当前用户。请用 watch_rules.list 核对实际 id 后重新登记草案。`);
    }
  }
  if (operation === "assets.delete") {
    const assetId = stringInput(payload.assetId);
    const asset = assetId ? await getUserAsset({ ...assetScope(context), assetId }) : null;
    if (!asset) {
      throw new Error(`确认草案不可执行：资产 ${assetId ?? "(空)"} 不存在或不属于当前用户。请核对 assetId 后重新登记草案。`);
    }
  }
  if (operation === "automation.delete") {
    const taskId = stringInput(payload.taskId);
    let task: Awaited<ReturnType<typeof getAutomationTask>> = null;
    if (taskId) {
      // 跨 scope 的 taskId 在 getAutomationTask 里抛 SCOPE_MISMATCH；登记入口统一
      // 折成「不可执行」的契约错误，让模型核对 ID 后重报。
      task = await getAutomationTask({ ...automationToolScope(context), taskId }).catch(() => null);
    }
    if (!task || task.status === "deleted") {
      throw new Error(`确认草案不可执行：定时任务 ${taskId ?? "(空)"} 不存在、已删除或不属于当前用户。请核对 taskId 后重新登记草案。`);
    }
  }
  if (operation === "review.method.freeze") {
    // 登记后即可执行性：契约必须是合法 JSON 且过结构校验，避免用户确认后才在冻结时失败。
    try {
      normalizeReviewContract(JSON.parse(stringInput(payload.contractJson) || ""));
    } catch (error) {
      throw new Error(`确认草案不可执行：复盘方法契约无效（${error instanceof Error ? error.message : String(error)}）。请修正后重新 review.method.draft。`);
    }
  }
  if (operation === "skill.set_enabled" || operation === "skill.uninstall") {
    const skillId = stringInput(payload.skillId);
    const verb = operation === "skill.uninstall" ? "卸载" : "停用";
    if (operation === "skill.set_enabled" && payload.enabled !== false) {
      throw new Error("确认草案不可执行：skill.set_enabled 的确认流只用于停用（enabled:false）；启用无需确认，直接调用 skill.set_enabled（enabled:true）即可。");
    }
    const skill = skillId ? userDomainSkillRow(skillId) : undefined;
    if (!isAgentManageableSkill(skill)) {
      throw new Error(`确认草案不可执行：技能 ${skillId ?? "(空)"} 不存在、已删除、不属于当前用户或是系统域技能。请核对 skillId（skill.list 可查）后重新登记草案。`);
    }
    const installed = sqlite
      .prepare(
        `SELECT installation_id FROM agent_space_agent_skill_installations
         WHERE skill_id=? AND user_id=? AND project_id=? AND instance_id=? AND status IN ('installed','disabled') LIMIT 1`,
      )
      .get(skillId, context.userId, context.projectId || DEFAULT_PROJECT_ID, context.instanceId) as { installation_id: string } | undefined;
    if (!installed) {
      throw new Error(`确认草案不可执行：技能 ${skillId} 当前未安装，无需${verb}；可用 skill.list 核对安装状态。`);
    }
    const deps = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM agent_space_task_dependencies
         WHERE user_id=? AND project_id=? AND instance_id=? AND kind='skill' AND ref_id=?`,
      )
      .get(context.userId, context.projectId || DEFAULT_PROJECT_ID, context.instanceId, skillId) as { n: number };
    if (deps.n > 0) {
      throw new Error(`确认草案不可执行：有 ${deps.n} 个任务引用此技能，先调整任务依赖再${verb}。请告知用户现状，不要继续登记此草案。`);
    }
  }
  if (operation === "backtest.protocol.freeze") assertProtocolFreezable(payload, context);
  if (operation === "backtest.run.start") {
    try {
      getBacktestProtocol(backtestScope(context), stringInput(payload.protocolId) ?? "");
      normalizeRunRequest(payload as unknown as BacktestRunInput);
    } catch (error) {
      throw new Error(`确认草案不可执行：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (operation === "operation.record") {
    try {
      normalizeOperationRecord(payload);
    } catch (error) {
      throw new Error(`确认草案不可执行：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (operation === "onboarding.confirm_step") {
    const step = stringInput(payload.step);
    if (!isSharedOnboardingStep(step)) throw new Error(`非法 onboarding step: ${String(step ?? "")}`);
    validateOnboardingStepPayload(step, payload);
  }
  if (operation === "onboarding.confirm_portfolio") {
    const holdings = normalizeOnboardingAssetList(payload.holdings);
    const watchlist = normalizeOnboardingAssetList(payload.watchlist);
    if (!holdings.length && !watchlist.length) throw new Error("至少需要一个持仓或观察仓标的");
    const missingCodes = [
      ...findOnboardingAssetsMissingCode("holding", holdings),
      ...findOnboardingAssetsMissingCode("watchlist", watchlist),
    ];
    if (missingCodes.length > 0) {
      throw new Error(`持仓和观察仓写入前必须补齐 6 位证券代码: ${JSON.stringify(missingCodes)}`);
    }
  }
  if (operation === "portfolio.apply_changes") {
    return planPortfolioChanges(payload, context);
  }
  if (operation === "method_changes.apply") {
    const plan = await planMethodChangeApplication(payload, context);
    return {
      candidateId: plan.candidate.id,
      candidateStatus: plan.candidate.status,
      changedFields: plan.changedFields,
      currentStrategyRevision: plan.current.last_confirmed_at ?? null,
    };
  }
  if (operation === "preferences.apply") {
    const store: UserPreferenceStore = new MastraUserPreferenceStore(context.userId, context.instanceId, context.projectId || DEFAULT_PROJECT_ID);
    const plan = await planUserPreferenceChange(store, userPreferenceChangeInput(payload));
    return {
      changedPaths: plan.changedPaths,
      currentRevision: plan.currentRevision,
      nextRevision: plan.schedules.last_confirmed_at ?? plan.notification.last_confirmed_at ?? null,
    };
  }
  return undefined;
}

// 确认草案的载荷以“语义形态”存储与比对。模型在 confirmations.request 与执行
// 工具两轮分别构造参数，可能多带 schema 外的键（如 expectedRevision）、省略
// 可选空字段或调整键序；这些不改变用户确认的交易内容。严格 JSON 相等会把可
// 消费的确认变成永久 mismatch，表现为微信端“确认死循环”（2026-08-16）。
// 持仓类操作用规划摘要比对；其余操作做空值裁剪。
function pruneConfirmationPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(pruneConfirmationPayload).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const pruned = pruneConfirmationPayload(item);
      if (pruned !== undefined) out[key] = pruned;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (value === null || value === undefined || value === "") return undefined;
  return value;
}

// 完整回测与操盘记录的契约里 null 有含义：limit_threshold=null 是“不施加涨跌停约束”，
// price=null 是“未记录价格”。通用路径会递归裁掉空值（对持仓类草案是合理容错），在这里
// 会悄悄改掉用户确认过的执行语义，所以这三个操作只去掉 undefined、保留 null。
const NULL_SIGNIFICANT_OPERATIONS = new Set(["backtest.protocol.freeze", "backtest.run.start", "operation.record"]);

async function canonicalizeConfirmationPayload(
  operation: string,
  payload: Record<string, unknown>,
  context: ServiceToolContext
): Promise<Record<string, unknown>> {
  if (NULL_SIGNIFICANT_OPERATIONS.has(operation)) {
    return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  }
  if (operation === "portfolio.apply_changes") {
    const plan = await planPortfolioChanges(payload, context);
    const digest = {
      expectedLastConfirmedAt: plan.expectedLastConfirmedAt,
      cashRatioPercent: plan.allocation.cashRatioPercent,
      removeHoldingCodes: plan.removedHoldings.map((holding) => holding.code).sort(),
      upsertHoldings: plan.upsertedHoldings
        .map((holding) => ({
          code: holding.code,
          name: holding.name,
          weight: holding.weight ?? null,
          cost: holding.cost ?? null,
          shares: holding.shares ?? null,
          notes: holding.notes ?? null,
        }))
        .sort((a, b) => a.code.localeCompare(b.code)),
      watchlistRemovalCodes: plan.removedWatchlist.map((item) => item.code).sort(),
      watchlistKeepCodes: [...plan.keptWatchlistCodes].sort(),
    };
    return (pruneConfirmationPayload(digest) ?? {}) as Record<string, unknown>;
  }
  // 规则 id 在登记与执行两侧统一成数字（update）/ 去重升序数字数组（delete），
  // 执行侧传字符串 id 或乱序 ids 不再构成「另一个草案」。
  if (operation === "watch_rules.update") {
    const id = typeof payload.id === "number" ? payload.id : Number(payload.id);
    return (pruneConfirmationPayload({ ...payload, id: Number.isInteger(id) && id > 0 ? id : payload.id }) ?? {}) as Record<string, unknown>;
  }
  if (operation === "watch_rules.delete") {
    return (pruneConfirmationPayload({ ...payload, ids: normalizeWatchRuleIds(payload.ids) }) ?? {}) as Record<string, unknown>;
  }
  return (pruneConfirmationPayload(payload) ?? {}) as Record<string, unknown>;
}

async function prepareBoundConfirmation(
  input: Record<string, unknown> | undefined,
  context: ServiceToolContext,
  operation: string
) {
  requireConfirmed(input);
  const confirmationId = stringInput(input?.confirmationId);
  if (!confirmationId) throw new Error("confirmationId is required after requesting confirmation");
  if (!context.conversationId) throw new Error("conversationId is required for confirmed writes");
  const [registeredOperation] = await db
    .select({ operation: pendingSandboxConfirmations.operation })
    .from(pendingSandboxConfirmations)
    .where(eq(pendingSandboxConfirmations.id, confirmationId))
    .limit(1);
  if (registeredOperation && registeredOperation.operation !== operation) {
    throw new Error(`confirmation invalid: confirmationId 属于 ${registeredOperation.operation}，不能用于 ${operation}；请调用 ${registeredOperation.operation} 执行该确认。`);
  }
  await requireRecentUserConfirmation(context, operation, confirmationId);
  const { summary: _summary, ...businessFields } = stripConfirmationFields(input);
  // 摩擦修复（2026-09-03）：模型只传 confirmationId（不带业务字段）时，从注册
  // 记录恢复已确认草案执行。模型在注册与执行两轮各构造一次参数，弱模型几乎
  // 必然漂移（canonical mismatch 死锁）；注册记录才是用户确认内容的唯一事实源。
  let payload = businessFields;
  if (Object.keys(businessFields).length === 0) {
    const [registered] = await db
      .select()
      .from(pendingSandboxConfirmations)
      .where(eq(pendingSandboxConfirmations.id, confirmationId))
      .limit(1);
    if (registered) payload = restoreExecutablePayload(operation, safeJson(registered.requestBody) as Record<string, unknown>);
  }
  const canonical = await canonicalizeConfirmationPayload(operation, payload, context);
  const sandboxContext = mcpSandboxContext(context, `mcp-confirm:${Date.now()}`);
  const target = confirmationTarget(operation, canonical, context);
  const result = await validateSandboxConfirmation(
    sandboxContext,
    confirmationId,
    target
  );
  if (!result.ok) {
    // T-506 P2：执行端拒绝进结构化账本（mismatch 与确认状态分开计数）。
    await recordConfirmationRejection({
      scope: context, conversationId: context.conversationId,
      operation, stage: "execute",
      reasonCode: result.reason === "confirmation payload mismatch" ? "payload_mismatch" : "confirmation_state",
      detail: result.reason,
    });
    const hint = result.reason === "confirmation payload mismatch"
      ? "（执行参数与用户确认的草案不一致：请用与草案一致的参数重试，或只传 confirmationId 让服务端按已确认草案执行；本次未执行任何写入）"
      : "";
    throw new Error(`confirmation invalid: ${result.reason}${hint}`);
  }
  return {
    confirmationId,
    payload,
    consume: async () => {
      const consumed = await consumeSandboxConfirmation(sandboxContext, confirmationId, target);
      if (!consumed.ok) throw new Error(`confirmation invalid: ${consumed.reason}`);
    },
  };
}

/** 注册记录存的是 canonical 载荷。恢复为可执行入参：portfolio 的 canonical
 * 用 watchlistRemovalCodes/watchlistKeepCodes 摘要 watchlist 动作，执行入参
 * 用 watchlistActions；其余操作的 canonical 就是裁剪过的原始载荷，直接透传。 */
function restoreExecutablePayload(operation: string, requestBody: Record<string, unknown>): Record<string, unknown> {
  if (operation === "portfolio.apply_changes") {
    const {
      watchlistRemovalCodes = [],
      watchlistKeepCodes = [],
      ...rest
    } = requestBody as { watchlistRemovalCodes?: string[]; watchlistKeepCodes?: string[] };
    return {
      ...rest,
      watchlistActions: [
        ...watchlistRemovalCodes.map((code) => ({ code, action: "remove" })),
        ...watchlistKeepCodes.map((code) => ({ code, action: "keep" })),
      ],
    };
  }
  return requestBody;
}

function confirmationTarget(operation: string, payload: Record<string, unknown>, context: ServiceToolContext) {
  const resourceByOperation: Record<string, string> = {
    "portfolio.apply_changes": "portfolio",
    "onboarding.confirm_portfolio": "onboarding_portfolio",
    "onboarding.confirm_step": "onboarding_step",
    "watchlist.add": "watchlist",
    "watchlist.add_many": "watchlist",
    "plans.set": "stock_plan",
    "plans.watch_conditions": "stock_plan",
    "method_changes.propose": "method_change_candidate",
    "method_changes.apply": "method_change_candidate",
    "preferences.apply": "user_preferences",
    "watch_rules.create": "watch_rule",
    "watch_rules.update": "watch_rule",
    // 批量删除无单一资源 id，按实例绑定（与 preferences.apply 同法）。
    "watch_rules.delete": "watch_rule",
    "assets.delete": "user_asset",
    "automation.delete": "automation_task",
    // 对话软删除按实例绑定（批量操作无单一资源 id，与 preferences.apply 同法）。
    "conversation.delete": "portal_conversation",
    "skill.set_enabled": "agent_space_skill_installation",
    "skill.uninstall": "agent_space_skill_installation",
    "review.method.freeze": "review_method",
  "backtest.protocol.freeze": "backtest_protocol",
    "backtest.run.start": "backtest_run",
    "operation.record": "operation_record",
  };
  const resourceType = resourceByOperation[operation];
  if (!resourceType) throw new Error("operation is not confirmable");
  const resourceId = operation === "portfolio.apply_changes"
    ? context.instanceId
    : operation === "onboarding.confirm_portfolio"
    ? context.instanceId
    : operation === "onboarding.confirm_step"
      ? stringInput(payload.step)
      : operation.startsWith("plans.")
        ? stringInput(payload.stockCode ?? payload.code)
        : operation === "method_changes.apply"
        ? stringInput(payload.candidateId)
        : operation === "preferences.apply"
          ? context.instanceId
        : operation === "assets.delete"
          ? stringInput(payload.assetId) || context.instanceId
        : operation === "automation.delete"
          ? stringInput(payload.taskId)
          : operation === "conversation.delete"
            ? context.instanceId
        : operation === "watch_rules.update"
          ? (payload.id === undefined || payload.id === null ? undefined : String(payload.id))
        : operation === "watch_rules.delete"
          ? context.instanceId
          : operation === "skill.set_enabled" || operation === "skill.uninstall"
            ? stringInput(payload.skillId)
          : operation === "review.method.freeze"
            ? stringInput(payload.methodId) || context.instanceId
          : operation === "backtest.protocol.freeze"
            ? stringInput(payload.strategyId)
          : operation === "backtest.run.start"
            ? stringInput(payload.protocolId)
          : operation === "operation.record"
            ? context.instanceId
        : undefined;
  const requestBody = operation === "method_changes.apply"
    ? stripMethodChangeConfirmationMetadata(payload)
    : operation === "preferences.apply"
      ? stripPreferencesConfirmationMetadata(payload)
    : operation === "portfolio.apply_changes"
      ? stripPortfolioConfirmationMetadata(payload)
    : operation === "backtest.protocol.freeze" || operation === "backtest.run.start" || operation === "operation.record" || operation === "review.method.freeze"
      ? stripPreferencesConfirmationMetadata(payload)   // 这三个操作只剥离 summary，其余即业务参数
      : payload;
  return {
    operation,
    resourceType,
    resourceId,
    requestBody,
  };
}

function stripPortfolioConfirmationMetadata(payload: Record<string, unknown>) {
  const { summary: _summary, ...boundPayload } = payload;
  return boundPayload;
}

function stripMethodChangeConfirmationMetadata(payload: Record<string, unknown>) {
  const { summary: _summary, decisionNote: _decisionNote, ...boundPayload } = payload;
  return boundPayload;
}

/** Daily skill reviews persist server-side (data/reviews/...), while weekly and
 * monthly reviews already live in the workspace; artifacts are publishable
 * only from the workspace. Mirror a saved review into its report path without
 * ever overwriting an existing workspace file (T-325). */
async function mirrorReviewIntoWorkspace(
  context: ServiceToolContext,
  reportPath: string,
  reviewFilePath: string
): Promise<void> {
  const workspaceRoot = await resolveProjectStorageRoot({
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
  });
  const targetPath = path.resolve(workspaceRoot, reportPath);
  if (await readFile(targetPath).catch(() => null) !== null) return;
  const reviewRaw = await readFile(reviewFilePath).catch(() => null);
  if (reviewRaw === null) return;
  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, reviewRaw);
}

function stripPreferencesConfirmationMetadata(payload: Record<string, unknown>) {
  const { summary: _summary, ...boundPayload } = payload;
  return boundPayload;
}

function mcpSandboxContext(context: ServiceToolContext, tokenId: string): SandboxContext {
  return {
    userId: context.userId,
    projectId: context.projectId || DEFAULT_PROJECT_ID,
    instanceId: context.instanceId,
    role: "user",
    channel: "api",
    backend: "mastra",
    conversationId: context.conversationId,
    permissions: ["read:self", "write:self", "review:self", "alert:self"],
    tokenId,
  };
}

function stripConfirmationFields(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const { confirmationId: _confirmationId, confirmedByUser: _confirmedByUser, ...payload } = input ?? {};
  return payload;
}

function requireConfirmed(input: Record<string, unknown> | undefined) {
  if (input?.confirmedByUser !== true) {
    throw new Error("confirmedByUser=true is required after explicit user confirmation");
  }
}

async function latestUserMessage(context: ServiceToolContext): Promise<{ content: string; createdAt: string } | undefined> {
  const conditions = [
    eq(conversationMessages.userId, context.userId),
    eq(conversationMessages.instanceId, context.instanceId),
    eq(conversationMessages.role, "user"),
  ];
  if (context.conversationId) {
    conditions.push(eq(conversationMessages.conversationId, context.conversationId));
  }
  const [latest] = await db.select({
    content: conversationMessages.content,
    createdAt: conversationMessages.createdAt,
  })
    .from(conversationMessages)
    .where(and(...conditions))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(1);
  return latest;
}

async function requireRecentUserConfirmation(context: ServiceToolContext, operation: string, confirmationId: string) {
  const [confirmation] = await db.select({ createdAt: pendingSandboxConfirmations.createdAt })
    .from(pendingSandboxConfirmations)
    .where(and(
      eq(pendingSandboxConfirmations.id, confirmationId),
      eq(pendingSandboxConfirmations.userId, context.userId),
      eq(pendingSandboxConfirmations.instanceId, context.instanceId),
      eq(pendingSandboxConfirmations.status, "pending")
    ))
    .limit(1);
  if (!confirmation) throw new Error(`pending confirmation is unavailable for ${operation}`);
  const latest = await latestUserMessage(context);
  const text = latest?.content?.trim() || "";
  if (!latest || !text) throw new Error(`recent user confirmation is unavailable for ${operation}`);
  if (new Date(latest.createdAt).getTime() <= new Date(confirmation.createdAt).getTime()) {
    throw new Error(
      `recent user confirmation predates the draft for ${operation}（用户确认消息早于草案注册，本轮不能写入：请在回复中展示草案并等待用户的下一条确认消息，本轮不要重试写入工具）`
    );
  }
  if (isExplicitConfirmationText(text)) return;
  throw new Error(`recent user message is not an explicit confirmation for ${operation}`);
}

function isExplicitConfirmationText(text: string) {
  const normalized = text.replace(/\s+/g, "");
  if (!normalized) return false;
  if (/^(确认|确认保存|确认写入|确认默认复盘时间|确认盘中简报时间|确认盘中简报设置|确认默认盯盘时间|确认通知偏好|确认默认提醒边界|确认提醒边界|可以|可以的|就这样|就这个|保存|同意|没问题|ok|OK|Ok|好|好的)$/.test(normalized)) return true;
  return /确认/.test(normalized) && normalized.length <= 20;
}

async function audit(context: ServiceToolContext, input: {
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

function stringInput(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function redactUrlForAudit(value: string | undefined): string | undefined {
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

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(numberValue)) return fallback;
  return Math.min(Math.max(numberValue, min), max);
}

function compactToolText(value: string, limit = 1200) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
}

function safeJson(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function numberOrExisting(value: unknown, existing: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : existing ?? null;
}

function requirePositiveInteger(value: unknown, label: string) {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(numberValue) || numberValue <= 0) throw new Error(`${label} must be a positive integer`);
  return numberValue;
}

/** watch_rules.delete 的 id 列表归一：容错字符串数字，去重升序；超过 20 条或
 * 全无效返回空数组（由调用方按上限/必填报错）。登记与执行共用，保证确认
 * 比对对顺序与重复不敏感。 */
function normalizeWatchRuleIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids = value
    .map((item) => (typeof item === "number" ? item : Number(item)))
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)].sort((a, b) => a - b).slice(0, 20);
}

/** 登记期存在性预检：返回当前 scope 下查不到的规则 id。 */
async function missingWatchRuleIds(ids: number[], context: ServiceToolContext): Promise<number[]> {
  const missing: number[] = [];
  for (const id of ids) {
    if (!(await getWatchRuleById(id, context.userId, context.instanceId))) missing.push(id);
  }
  return missing;
}

function normalizeWatchlistReason(reason: string) {
  return reason.replace(/观察池/g, "自选池").trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
