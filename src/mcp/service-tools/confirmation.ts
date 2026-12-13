import { and, desc, eq } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { conversationMessages, pendingSandboxConfirmations } from "../../db/schema.js";
import { getUserAsset } from "../../services/user-assets.js";
import { getAutomationTask } from "../../services/automation-tasks.js";
import { watchlistBackend } from "../../lib/data-backend.js";
import { comparableConfirmationBody, consumeSandboxConfirmation, createSandboxConfirmation, recordConfirmationRejection, validateSandboxConfirmation } from "../../lib/sandbox-confirmation.js";
import { validateConfirmationContract } from "../../lib/confirmation-contract.js";
import type { SandboxContext } from "../../lib/sandbox-context.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { validateWatchRule, validateWatchRuleUpdate } from "../../services/watch-rules.js";
import { MastraUserPreferenceStore, planUserPreferenceChange, type UserPreferenceStore } from "../../services/user-preferences.js";
import { getBacktestProtocol } from "../../services/backtest-protocols.js";
import { normalizeRunRequest, type BacktestRunInput } from "../../services/backtest-runs.js";
import { normalizeOperationRecord } from "../../services/operation-records.js";
import { normalizeReviewContract } from "../../services/review-contract.js";
import type { ServiceToolContext } from "./context.js";
import { automationToolScope, userDomainSkillRow, isAgentManageableSkill, assetScope, backtestScope } from "./context.js";
import { normalizeWatchlistBatchItems, userPreferenceChangeInput, assertProtocolFreezable, audit, stringInput, safeJson, normalizeWatchRuleIds, missingWatchRuleIds, asRecord } from "./common.js";
import { planPortfolioChanges } from "./portfolio-changes.js";

export const CONFIRMED_WRITE_OPERATIONS = new Set([
  // 复盘方法契约（T-837）：首次起草或修改后冻结，草案由 review.method.draft 在服务端登记
  "review.method.freeze",
  "portfolio.apply_changes",
  "watchlist.add",
  "watchlist.add_many",
  "plans.set",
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

export async function requestConfirmation(input: Record<string, unknown> | undefined, context: ServiceToolContext) {
  const operation = stringInput(input?.operation);
  const payload = asRecord(input?.payload);
  if (!operation || !CONFIRMED_WRITE_OPERATIONS.has(operation)) throw new Error("operation is not confirmable");
  if (!context.conversationId) throw new Error("conversationId is required for confirmation");
  // 可执行草案的定位必须早于 payload 校验：用户的确认指向已登记草案，与模型此刻送什么无关。
  const latest = await latestUserMessage(context);
  const registeredAfterUserConfirmation = latest ? isExplicitConfirmationText(latest.content?.trim() || "") : false;
  const executable = registeredAfterUserConfirmation && latest
    ? await findExecutablePendingConfirmation(context, operation, latest.createdAt)
    : undefined;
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
    if (stableStringify(comparableConfirmationBody(operation, target.requestBody)) === stableStringify(comparableConfirmationBody(operation, executable.targetRequestBody))) {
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
  const subject = "待执行变更";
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
export /** 用户消息已是显式确认时，寻找同 operation、未过期、且注册时间早于该确认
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
  // 登记时的可执行性检查：让用户确认过的草案必然能落地。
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
      throw new Error(`确认草案不可执行：watch_rules.update ${check ? check.errors.join("；") : `规则 id ${String(payload.id ?? "(空)")} 无效`}。请核对后重新登记草案（可先用 watch_rules.list 查现状）。`);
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
  if (operation === "portfolio.apply_changes") {
    return planPortfolioChanges(payload, context);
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

// 确认草案的载荷以“语义形态”存储与比对：多带 schema 外的键、省略可选空字段或
// 调整键序不改变用户确认的内容。持仓类操作用规划摘要比对；其余操作做空值裁剪。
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

// 回测与操盘记录的契约里 null 有含义（如 limit_threshold=null 表示不施加涨跌停约束），
// 通用路径裁掉空值会改掉用户确认过的执行语义，所以这些操作保留 null。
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

export async function prepareBoundConfirmation(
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
  // 只传 confirmationId 时从注册记录恢复草案：注册记录才是用户确认内容的唯一事实源。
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
    "watchlist.add": "watchlist",
    "watchlist.add_many": "watchlist",
    "plans.set": "stock_plan",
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
      : operation.startsWith("plans.")
        ? stringInput(payload.stockCode ?? payload.code)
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
  const requestBody = operation === "preferences.apply"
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

export function stripConfirmationFields(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const { confirmationId: _confirmationId, confirmedByUser: _confirmedByUser, ...payload } = input ?? {};
  return payload;
}

export function requireConfirmed(input: Record<string, unknown> | undefined) {
  if (input?.confirmedByUser !== true) {
    throw new Error("confirmedByUser=true is required after explicit user confirmation");
  }
}

export async function latestUserMessage(context: ServiceToolContext): Promise<{ content: string; createdAt: string } | undefined> {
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

export function isExplicitConfirmationText(text: string) {
  const normalized = text.replace(/\s+/g, "");
  if (!normalized) return false;
  if (
    /[?？]/.test(normalized)
    || /[吗么呢]$/.test(normalized)
    || /^(?:是否|能否|能不能|可不可以|要不要|需不需要|用不用)/.test(normalized)
    || /确认[不没]确认/.test(normalized)
    || /(?:请(?:你|您)?|帮我|帮忙)确认|确认(?:一下|下)/.test(normalized)
    || /(?:不需要|不用|不必|不要|不能|无法|未能|尚未|暂未|暂不|先别|别|不|没|没有|还没有|还未|未|待)确认/.test(normalized)
    || /确认(?:不了|失败|不通过|未通过)/.test(normalized)
  ) return false;
  if (/^(确认|确认保存|确认写入|确认默认复盘时间|确认盘中简报时间|确认盘中简报设置|确认默认盯盘时间|确认通知偏好|确认默认提醒边界|确认提醒边界|可以|可以的|就这样|就这个|保存|同意|没问题|ok|OK|Ok|好|好的)$/.test(normalized)) return true;
  return /确认/.test(normalized) && normalized.length <= 20;
}
