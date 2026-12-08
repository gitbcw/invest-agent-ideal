import { eq } from "drizzle-orm";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { db, sqlite } from "../../db/index.js";
import { pendingSandboxConfirmations } from "../../db/schema.js";
import { resolveProjectStorageRoot } from "../../services/project-storage-root.js";
import { findConversationArtifactById, publishConversationArtifact, type ConversationArtifactRecord } from "../../services/conversation-artifacts.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { QSSE_RUN_TERMINAL_STATUSES, toPreflightView } from "../../services/backtest-contract.js";
import { BacktestError } from "../../services/backtest-errors.js";
import { createBacktestQsseClient, type BacktestQsseClient } from "../../services/backtest-qsse-client.js";
import { canonicalProtocolOf, describeProtocol, freezeBacktestProtocol, getBacktestProtocol, prepareBacktestProtocol, publicProtocol, type BacktestRuntimeContext } from "../../services/backtest-protocols.js";
import { BACKTEST_RESULT_STATUSES, assertSection, findUnfinishedBacktestRunForTurn, getBacktestRun, listBacktestRuns, markRunPublished, normalizeJudgments, normalizeRunRequest, publicBacktestRun, qsseBaseRequest, startBacktestRun, waitForBacktestRunTerminal, type BacktestRunInput } from "../../services/backtest-runs.js";
import { backtestReportFileName, buildBacktestWorkbook, fetchBacktestSections } from "../../services/backtest-report.js";
import { getCurrentTurnId } from "../../services/conversation-turns.js";
import type { ServiceToolContext } from "./context.js";
import { backtestScope } from "./context.js";
import { resolveWebConversationLocationHint, isRecord, audit, stringInput, clampInteger, safeJson } from "./common.js";
import { requestConfirmation, findExecutablePendingConfirmation, prepareBoundConfirmation, latestUserMessage, isExplicitConfirmationText } from "./confirmation.js";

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
  // 用户已确认过同策略版本的协议草案时以那份草案为准，本轮重新起草的不作数。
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
  // 确认草案由服务端登记，模型只负责展示与等确认；入口复用了用户已确认的原草案时
  // （reused）直接指路冻结。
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

  // 带确认字段的调用：协议冻结的确认只用来定位协议，按普通运行继续；
  // 同意近似的确认按已确认的草案执行。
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
    const protocolId = stringInput(input?.protocolId) ?? protocolFrozenBy(scope, confirmationId!);
    if (!protocolId) throw new Error(`这张确认（${confirmationId}）没有冻结出任何协议：请先 backtest.protocol.freeze，再 backtest.run.start。`);
    input = { ...input, protocolId };
  }

  const run = runInputOf(input);
  if (!run.protocolId) throw new Error("protocolId is required（backtest.prepare 可得）");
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

  const protocol = getBacktestProtocol(scope, run.protocolId);
  const request = normalizeRunRequest(run);
  const judgments = normalizeJudgments(run.judgments, scope, canonicalProtocolOf(protocol));
  const preflight = toPreflightView(
    await withBacktestClient(context, (client) => client.preflight(qsseBaseRequest(protocol, request, judgments))),
  );
  if (preflight.status === "blocked" && preflight.degradations_required.length > 0) {
    // 用户已明确同意过同一协议的近似（草案注册早于那条同意消息）：直接按那份草案
    // 启动，参数以草案为准。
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

    // 同协议下已确认的近似许可可跨会话和运行复用，只带许可代码，不带历史窗口、账户或判断。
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
  // 同一运行重复发布：返回已有产物，不重新生成（重新生成的工作簿字节会变）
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

export async function dispatchBacktest(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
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
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
