import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { sqlite } from "../../db/index.js";
import { resolveProjectStorageRoot } from "../../services/project-storage-root.js";
import { MAX_HTML_BYTES, publishConversationArtifact, type ConversationArtifact, type ConversationArtifactRecord } from "../../services/conversation-artifacts.js";
import { DEFAULT_PROJECT_ID } from "../../lib/user-context.js";
import { localDateString, saveSkillDailyReview, saveSkillPeriodicReview } from "../../handlers/review.js";
import { deleteReviewMemoryRecordsByPrefix, upsertReviewMemoryRecord } from "../../lib/review-memory-store.js";
import { normalizeReviewContract, normalizeReviewResult, ReviewResultError, type ReviewMethodContract } from "../../services/review-contract.js";
import { enableReviewMethodSchedule, freezeReviewMethod, getReviewResult, getReviewSeries, listReviewMethods, reviewMethodContract, reviewMethodForTask, reviewPeriodKeyForResult, reviewPeriodKeyForRun, saveReviewResult, type ReviewScope } from "../../services/review-methods.js";
import type { ServiceToolContext } from "./context.js";
import { assertScheduledReviewTarget } from "./context.js";
import { attachPublishedArtifactToUserFiles } from "./artifact-publication.js";
import { normalizeRecordList } from "./portfolio-changes.js";
import { requestConfirmation, prepareBoundConfirmation, requireConfirmed } from "./confirmation.js";
import { audit, stringInput, asRecord } from "./common.js";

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
  // htmlReport 是否生成不做服务端强制；传入时仍做内容安全校验
  // （自包含、禁脚本/外链/iframe，Portal 渲染安全边界）。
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
  // 周期以被复盘的日期为准，运行日期只是兜底。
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

/** Daily skill reviews persist server-side (data/reviews/...), while weekly and
 * monthly reviews already live in the workspace; artifacts are publishable
 * only from the workspace. Mirror a saved review into its report path without
 * ever overwriting an existing workspace file. */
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

export async function dispatchReview(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "reviews.save":
      return saveReview(input, context);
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
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
