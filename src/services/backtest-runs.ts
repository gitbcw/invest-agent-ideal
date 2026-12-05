/**
 * 单次回测运行（T-826）：协议版本 + 当次区间、账户参数、数据策略、冻结判断。
 *
 * 不变式：
 *   - 改日期、基准、费用、数据可用性只产生新运行；策略换版本不复用旧协议。
 *   - 判断的 provenance 由服务端用真实模型与 run-basis 盖章，模型自报的一律拒绝；
 *     证据可用时间不得晚于 as_of；阻断性未知直接拒绝（fail-closed）。
 *   - Invest 私有的判断 metadata 只落本地库，不出站；发给 QSSE 的只有契约字段。
 *   - 重放只发 client_request_id 与 replay_of_run_id，原快照与原判断都在 QSSE。
 *   - 终态结果只写一次；重启不重跑、不重复提交。
 */
import { createHash, randomUUID } from "node:crypto";
import { sqlite } from "../db/index.js";
import {
  BacktestError,
  canonicalJson,
  canonicalProtocolOf,
  getBacktestProtocol,
  resolveBacktestProvenance,
  sha256Json,
  type BacktestProtocolRecord,
  type BacktestRuntimeContext,
  type BacktestScope,
} from "./backtest-protocols.js";
import {
  QSSE_RUN_TERMINAL_STATUSES,
  QSSE_SECTION_NAMES,
  isRecord,
  normalizeAccountParams,
  normalizeDataPolicy,
  validDate,
  type QsseJudgment,
  type QsseSectionName,
} from "./backtest-contract.js";
import type { BacktestQsseClient, QsseBacktestBaseRequest, QsseBacktestRunRequest } from "./backtest-qsse-client.js";
import { notifyBacktestRunTerminalQuietly } from "./backtest-notify.js";

export const BACKTEST_TERMINAL_STATUSES = new Set([...QSSE_RUN_TERMINAL_STATUSES, "interrupted"]);
/** 有可发布的量化结果的运行。 */
export const BACKTEST_RESULT_STATUSES = new Set(["succeeded", "degraded"]);
const DEFAULT_TRADING_DAYS = 60;
const EVIDENCE_LOCATORS = ["ref", "uri", "url", "path", "evidence_id"];
const JUDGMENT_INPUT_KEYS = new Set([
  "judgment_id", "rule_key", "decision_date", "as_of", "valid_from", "valid_to", "instruments", "action",
  "value", "rationale", "evidence_refs", "unknowns", "metadata",
]);
/** 带时区的 ISO 时刻：判断发生在某个时点的收盘后，不能只给日期。 */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const CODE_RE = /^[A-Za-z0-9.]{1,32}$/;
const JUDGMENT_ACTIONS: ReadonlyArray<QsseJudgment["action"]> = ["include", "exclude", "hold", "target_weight"];

const RUN_COLUMNS = `
  run_id AS runId,user_id AS userId,project_id AS projectId,instance_id AS instanceId,
  protocol_id AS protocolId,protocol_hash AS protocolHash,request_json AS requestJson,request_hash AS requestHash,
  judgment_bundle_hash AS judgmentBundleHash,qsse_run_id AS qsseRunId,snapshot_id AS snapshotId,
  replay_of_run_id AS replayOfRunId,idempotency_key AS idempotencyKey,status,preflight_json AS preflightJson,
  result_json AS resultJson,result_hash AS resultHash,error_code AS errorCode,error_message AS errorMessage,
  trace_id AS traceId,conversation_id AS conversationId,artifact_id AS artifactId,artifact_path AS artifactPath,
  created_at AS createdAt,updated_at AS updatedAt,started_at AS startedAt,finished_at AS finishedAt,published_at AS publishedAt
`;

export interface BacktestRunRecord {
  runId: string;
  userId: string;
  projectId: string;
  instanceId: string;
  protocolId: string;
  protocolHash: string;
  requestJson: string;
  requestHash: string;
  judgmentBundleHash: string;
  qsseRunId: string | null;
  snapshotId: string | null;
  replayOfRunId: string | null;
  idempotencyKey: string;
  status: string;
  preflightJson: string | null;
  resultJson: string | null;
  resultHash: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  traceId: string | null;
  conversationId: string | null;
  artifactId: string | null;
  artifactPath: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  publishedAt: string | null;
}

export interface BacktestRunInput {
  protocolId: string;
  startDate?: string;
  endDate?: string;
  tradingDays?: number;
  /** 缺省=QSSE 默认基准；null=明确不用基准。 */
  benchmark?: string | null;
  dataPolicy?: { mode?: "strict" | "allow_degraded"; allow?: string[] };
  /** 运行级账户参数（initial_cash/open_cost/close_cost/min_cost/impact_cost）。 */
  account?: Record<string, unknown>;
  judgments?: unknown[];
  replayOfRunId?: string;
  idempotencyKey?: string;
}

/** 落库的运行请求：区间、基准、数据策略、账户参数——结果里可见，改了只产生新运行。 */
export interface BacktestRunRequest {
  start_date?: string;
  end_date?: string;
  trading_days?: number;
  benchmark?: string | null;
  data_policy: { mode: "strict" | "allow_degraded"; allow: string[] };
  account: Record<string, unknown>;
}

export function normalizeRunRequest(input: BacktestRunInput): BacktestRunRequest {
  const startDate = optionalDate(input.startDate, "startDate");
  const endDate = optionalDate(input.endDate, "endDate");
  if ((startDate && !endDate) || (!startDate && endDate)) {
    throw new BacktestError("BACKTEST_RANGE_INVALID", "startDate and endDate must be supplied together");
  }
  if (startDate && endDate && startDate > endDate) {
    throw new BacktestError("BACKTEST_RANGE_INVALID", "startDate must not be later than endDate");
  }
  if (input.tradingDays !== undefined && (!Number.isInteger(input.tradingDays) || input.tradingDays < 1 || input.tradingDays > 1000)) {
    throw new BacktestError("BACKTEST_RANGE_INVALID", "tradingDays must be an integer between 1 and 1000");
  }
  if (startDate && input.tradingDays !== undefined) {
    // 带上下一步怎么做（2026-11-30 镜像：这条英文校验被模型原样重试了五次）
    throw new BacktestError(
      "BACKTEST_RANGE_INVALID",
      "tradingDays cannot be combined with an explicit date range：区间参数二选一——要么只传 startDate 与 endDate（YYYY-MM-DD），要么只传 tradingDays；用户没有明确要日期区间时三者都省略，用引擎默认的最近 60 个完整交易日。",
    );
  }
  let benchmark: string | null | undefined;
  if (input.benchmark === null) {
    benchmark = null;   // 明确不用基准
  } else if (input.benchmark !== undefined) {
    if (typeof input.benchmark !== "string" || !CODE_RE.test(input.benchmark.trim())) {
      throw new BacktestError("BACKTEST_RUN_INVALID", "benchmark must be an instrument code such as SH000300, or null");
    }
    benchmark = input.benchmark.trim();
  }
  const request: Record<string, unknown> = {
    ...(startDate && endDate ? { start_date: startDate, end_date: endDate } : { trading_days: input.tradingDays ?? DEFAULT_TRADING_DAYS }),
    ...(benchmark === undefined ? {} : { benchmark }),
    data_policy: normalizeDataPolicy(input.dataPolicy),
    account: normalizeAccountParams(input.account),
  };
  return JSON.parse(canonicalJson(request)) as BacktestRunRequest;
}

function optionalDate(value: string | null | undefined, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new BacktestError("BACKTEST_RANGE_INVALID", `${field} 必须是 YYYY-MM-DD 格式的日期（如 2026-10-19）；用户没有明确要日期区间时省略，用引擎默认窗口`);
  }
  return validDate(value, field);
}

/** 解析带时区的时刻；返回原文与用于比较的时间戳（毫秒）。 */
function instant(value: unknown, where: string): { text: string; ms: number } {
  if (typeof value !== "string" || !ISO_INSTANT.test(value.trim())) {
    throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where} 必须是带时区的 ISO 时刻（如 2024-03-25T16:30:00+08:00）`);
  }
  const ms = Date.parse(value.trim());
  if (Number.isNaN(ms)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where} 不是合法时刻`);
  return { text: value.trim(), ms };
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${field} is required`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${field} 超过 ${max} 字符`);
  return trimmed;
}

function codeList(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || !CODE_RE.test(item))) {
    throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where} must be a non-empty array of instrument codes`);
  }
  return [...new Set(value as string[])].sort();
}

/** 一条冻结判断：qsse 是出站的契约对象，metadata 是 Invest 私有说明（不出站）。 */
export interface NormalizedJudgment {
  qsse: QsseJudgment;
  metadata: Record<string, unknown>;
}

export function normalizeJudgments(inputs: unknown, context: BacktestRuntimeContext, protocol: { signals?: Array<{ rule_key: string }> }): NormalizedJudgment[] {
  if (inputs === undefined || inputs === null) return [];
  if (!Array.isArray(inputs)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", "judgments must be an array");
  const slots = new Set(protocol.signals?.map((signal) => signal.rule_key) ?? []);
  const provenance = inputs.length > 0 ? resolveBacktestProvenance(context) : null;
  const seen = new Set<string>();
  return inputs.map((raw, index) => {
    const where = `judgments[${index}]`;
    if (!isRecord(raw)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where} must be an object`);
    if (Object.prototype.hasOwnProperty.call(raw, "provenance")) {
      throw new BacktestError("BACKTEST_JUDGMENT_PROVENANCE_FORBIDDEN", `judgment provenance is service-stamped and cannot be supplied by the model (${where})`);
    }
    const unknownKeys = Object.keys(raw).filter((key) => !JUDGMENT_INPUT_KEYS.has(key));
    if (unknownKeys.length) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where} unsupported judgment fields: ${unknownKeys.join(", ")}`);

    const judgmentId = raw.judgment_id === undefined ? `jud_${randomUUID()}` : requiredText(raw.judgment_id, `${where}.judgment_id`, 200);
    if (seen.has(judgmentId)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `duplicate judgment_id: ${judgmentId}`);
    seen.add(judgmentId);
    const ruleKey = requiredText(raw.rule_key, `${where}.rule_key`, 200);
    if (!slots.has(ruleKey)) {
      throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}.rule_key 引用了协议未声明的判断槽：${ruleKey}`);
    }
    const decisionDate = validDate(raw.decision_date, `${where}.decision_date`);
    const validFrom = validDate(raw.valid_from, `${where}.valid_from`);
    const validTo = raw.valid_to === undefined || raw.valid_to === null ? null : validDate(raw.valid_to, `${where}.valid_to`);
    if (decisionDate > validFrom) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}: decision_date 不得晚于 valid_from（判断不能回溯生效）`);
    if (validTo && validTo < validFrom) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}: valid_to 不得早于 valid_from`);
    if (validTo && decisionDate > validTo) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}: decision_date 不得晚于 valid_to`);
    const asOf = instant(raw.as_of, `${where}.as_of`);
    if (asOf.text.slice(0, 10) > decisionDate) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}: as_of 不得晚于 decision_date`);

    const action = raw.action as QsseJudgment["action"];
    if (!JUDGMENT_ACTIONS.includes(action)) {
      throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `unsupported action for ${judgmentId}: ${String(raw.action)}`);
    }
    let value: number | null = null;
    if (action === "target_weight") {
      if (typeof raw.value !== "number" || !Number.isFinite(raw.value) || raw.value < 0 || raw.value > 1) {
        throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `target_weight value must be a number between 0 and 1 for ${judgmentId}`);
      }
      value = raw.value;
    } else if (raw.value !== undefined && raw.value !== null) {
      throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${action} 不接受 value，目标权重只属于 target_weight（${judgmentId}）`);
    }
    const rationale = requiredText(raw.rationale, `${where}.rationale`, 4000);

    if (!Array.isArray(raw.evidence_refs) || raw.evidence_refs.length === 0 || raw.evidence_refs.length > 50) {
      throw new BacktestError("BACKTEST_EVIDENCE_REQUIRED", `judgment ${judgmentId} requires 1-50 evidence references`);
    }
    const evidenceRefs = raw.evidence_refs.map((item, evidenceIndex) => {
      if (!isRecord(item)) throw new BacktestError("BACKTEST_EVIDENCE_INVALID", `judgment ${judgmentId} evidence references must be objects`);
      if (!EVIDENCE_LOCATORS.some((key) => typeof item[key] === "string" && (item[key] as string).trim())) {
        throw new BacktestError("BACKTEST_EVIDENCE_INVALID", `judgment ${judgmentId} evidence requires a ${EVIDENCE_LOCATORS.join("/")} reference`);
      }
      for (const key of ["available_at", "as_of", "published_at"]) {
        const stamp = item[key];
        if (stamp === undefined || stamp === null) continue;
        const available = instant(stamp, `judgment ${judgmentId} evidence_refs[${evidenceIndex}].${key}`);
        if (available.ms > asOf.ms) {
          throw new BacktestError("BACKTEST_EVIDENCE_AFTER_AS_OF", `judgment ${judgmentId} has evidence unavailable at as_of (${key}=${available.text})`);
        }
      }
      return JSON.parse(canonicalJson(item)) as Record<string, unknown>;
    });

    const rawUnknowns = raw.unknowns ?? [];
    if (!Array.isArray(rawUnknowns)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `unknowns must be an array for ${judgmentId}`);
    const unknowns = rawUnknowns.map((item, unknownIndex) => {
      if (!isRecord(item)) throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}.unknowns[${unknownIndex}] must be an object`);
      const key = requiredText(item.key, `${where}.unknowns[${unknownIndex}].key`, 200);
      const description = requiredText(item.description, `${where}.unknowns[${unknownIndex}].description`, 2000);
      // 与 QSSE 同口径：未显式标成非阻断的未知默认就是阻断
      if (item.blocking !== false) {
        throw new BacktestError("BACKTEST_BLOCKING_UNKNOWN", `judgment ${judgmentId} contains a blocking unknown: ${key}`);
      }
      return { key, description, blocking: false };
    });
    if (raw.metadata !== undefined && !isRecord(raw.metadata)) {
      throw new BacktestError("BACKTEST_JUDGMENT_INVALID", `${where}.metadata must be an object`);
    }

    return {
      qsse: {
        judgment_id: judgmentId,
        rule_key: ruleKey,
        decision_date: decisionDate,
        as_of: asOf.text,
        valid_from: validFrom,
        valid_to: validTo,
        instruments: codeList(raw.instruments, `${where}.instruments`),
        action,
        value,
        rationale,
        evidence_refs: evidenceRefs,
        provenance: (provenance ?? {}) as Record<string, unknown>,
        unknowns,
      },
      metadata: (raw.metadata ?? {}) as Record<string, unknown>,
    };
  }).sort((left, right) => left.qsse.judgment_id.localeCompare(right.qsse.judgment_id));
}

export async function startBacktestRun(input: {
  context: BacktestRuntimeContext;
  run: BacktestRunInput;
  clientFactory?: (context: BacktestRuntimeContext, runId: string) => BacktestQsseClient;
  launch?: boolean;
}) {
  const protocol = getBacktestProtocol(input.context, input.run.protocolId);
  const replay = input.run.replayOfRunId ? getBacktestRun(input.context, input.run.replayOfRunId) : null;
  if (replay) {
    if (!BACKTEST_RESULT_STATUSES.has(replay.status) || !replay.qsseRunId) {
      throw new BacktestError("BACKTEST_REPLAY_SOURCE_INVALID", "replay source must be a succeeded/degraded run with a QSSE run id");
    }
    if (replay.protocolId !== protocol.protocolId) {
      throw new BacktestError("BACKTEST_REPLAY_PROTOCOL_MISMATCH", "replay must use the original protocol");
    }
    if (hasRunRangeOverrides(input.run)) {
      throw new BacktestError("BACKTEST_REPLAY_OVERRIDE_INVALID", "replay cannot change dates, benchmark, account, data policy or judgments");
    }
  }

  const request = replay ? (JSON.parse(replay.requestJson) as BacktestRunRequest) : normalizeRunRequest(input.run);
  const judgments = replay
    ? listBacktestJudgments(input.context, replay.runId)
    : normalizeJudgments(input.run.judgments, input.context, canonicalProtocolOf(protocol));
  const judgmentBundleHash = sha256Json(judgments.map((item) => item.qsse));
  if (replay && judgmentBundleHash !== replay.judgmentBundleHash) {
    throw new BacktestError("BACKTEST_REPLAY_JUDGMENT_MISMATCH", "original judgment bundle cannot be reconstructed");
  }
  const requestHash = sha256Json({ protocolId: protocol.protocolId, protocolHash: protocol.protocolHash, request, judgmentBundleHash, replayOfRunId: replay?.runId ?? null });
  const idempotencyKey = input.run.idempotencyKey?.trim() || defaultIdempotencyKey(input.context, requestHash);
  const existing = findRunByIdempotencyKey(input.context, idempotencyKey);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new BacktestError("BACKTEST_IDEMPOTENCY_CONFLICT", "the same idempotency key cannot submit different backtest content");
    }
    return { status: "existing" as const, run: publicBacktestRun(existing) };
  }

  const runId = `brun_${randomUUID()}`;
  const now = new Date().toISOString();
  const run: BacktestRunRecord = {
    runId,
    userId: input.context.userId,
    projectId: input.context.projectId,
    instanceId: input.context.instanceId,
    protocolId: protocol.protocolId,
    protocolHash: protocol.protocolHash,
    requestJson: canonicalJson(request),
    requestHash,
    judgmentBundleHash,
    qsseRunId: null,
    snapshotId: null,
    replayOfRunId: replay?.runId ?? null,
    idempotencyKey,
    status: "queued",
    preflightJson: null,
    resultJson: null,
    resultHash: null,
    errorCode: null,
    errorMessage: null,
    traceId: input.context.traceId ?? null,
    conversationId: input.context.conversationId ?? null,
    artifactId: null,
    artifactPath: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    publishedAt: null,
  };
  try {
    sqlite.transaction(() => {
      insertRun(run);
      insertJudgments(run, judgments);
    })();
  } catch (error) {
    const concurrent = findRunByIdempotencyKey(input.context, idempotencyKey);
    if (!concurrent) throw error;
    if (concurrent.requestHash !== requestHash) {
      throw new BacktestError("BACKTEST_IDEMPOTENCY_CONFLICT", "the same idempotency key cannot submit different backtest content");
    }
    return { status: "existing" as const, run: publicBacktestRun(concurrent) };
  }

  if (input.launch !== false) {
    const { scheduleBacktestRun } = await import("./backtest-runner.js");
    scheduleBacktestRun({ context: input.context, runId, clientFactory: input.clientFactory });
  }
  return { status: "started" as const, run: publicBacktestRun(getBacktestRun(input.context, runId)) };
}

function hasRunRangeOverrides(input: BacktestRunInput): boolean {
  return input.startDate !== undefined || input.endDate !== undefined || input.tradingDays !== undefined
    || input.benchmark !== undefined || input.dataPolicy !== undefined || input.account !== undefined
    || input.judgments !== undefined;
}

function defaultIdempotencyKey(context: BacktestRuntimeContext, requestHash: string): string {
  const origin = context.traceId?.trim() || context.conversationId?.trim() || "manual";
  return `backtest:${origin}:${createHash("sha256").update(requestHash).digest("hex").slice(0, 32)}`;
}

function insertRun(run: BacktestRunRecord): void {
  sqlite.prepare(`
    INSERT INTO backtest_runs (
      run_id,user_id,project_id,instance_id,protocol_id,protocol_hash,request_json,request_hash,
      judgment_bundle_hash,qsse_run_id,snapshot_id,replay_of_run_id,idempotency_key,status,preflight_json,
      result_json,result_hash,error_code,error_message,trace_id,conversation_id,artifact_id,artifact_path,
      created_at,updated_at,started_at,finished_at,published_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    run.runId, run.userId, run.projectId, run.instanceId, run.protocolId, run.protocolHash, run.requestJson,
    run.requestHash, run.judgmentBundleHash, run.qsseRunId, run.snapshotId, run.replayOfRunId, run.idempotencyKey,
    run.status, run.preflightJson, run.resultJson, run.resultHash, run.errorCode, run.errorMessage, run.traceId,
    run.conversationId, run.artifactId, run.artifactPath, run.createdAt, run.updatedAt, run.startedAt, run.finishedAt, run.publishedAt,
  );
}

function insertJudgments(run: BacktestRunRecord, judgments: NormalizedJudgment[]): void {
  const statement = sqlite.prepare(`
    INSERT INTO backtest_judgments (
      user_id,project_id,instance_id,run_id,judgment_id,rule_key,decision_date,as_of,valid_from,valid_to,
      instruments_json,action,value_json,rationale,evidence_refs_json,provenance_json,unknowns_json,metadata_json,created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  for (const { qsse, metadata } of judgments) {
    statement.run(
      run.userId, run.projectId, run.instanceId, run.runId, qsse.judgment_id, qsse.rule_key, qsse.decision_date, qsse.as_of,
      qsse.valid_from, qsse.valid_to ?? "", canonicalJson(qsse.instruments), qsse.action, canonicalJson(qsse.value), qsse.rationale,
      canonicalJson(qsse.evidence_refs), canonicalJson(qsse.provenance), canonicalJson(qsse.unknowns), canonicalJson(metadata), run.createdAt,
    );
  }
}

// ===== 读取 =====

export function findRunByIdempotencyKey(context: BacktestScope, key: string): BacktestRunRecord | undefined {
  return sqlite.prepare(`SELECT ${RUN_COLUMNS} FROM backtest_runs WHERE idempotency_key=? AND user_id=? AND project_id=? AND instance_id=?`)
    .get(key, context.userId, context.projectId, context.instanceId) as BacktestRunRecord | undefined;
}

/** 按已发布的报告产物反查运行（T-832 右栏可视化用；scope 与 getBacktestRun 同口径）。 */
export function findRunByArtifactId(context: BacktestScope, artifactId: string): BacktestRunRecord | undefined {
  return sqlite.prepare(`SELECT ${RUN_COLUMNS} FROM backtest_runs WHERE artifact_id=? AND user_id=? AND project_id=? AND instance_id=?`)
    .get(artifactId, context.userId, context.projectId, context.instanceId) as BacktestRunRecord | undefined;
}

export function getBacktestRun(context: BacktestScope, runId: string): BacktestRunRecord {
  const row = sqlite.prepare(`SELECT ${RUN_COLUMNS} FROM backtest_runs WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=?`)
    .get(runId, context.userId, context.projectId, context.instanceId) as BacktestRunRecord | undefined;
  if (!row) throw new BacktestError("BACKTEST_RUN_NOT_FOUND", "backtest run does not exist in the current scope");
  return row;
}

/** 同一 Agent 回合里已经启动的同协议运行；用于拦住模型参数漂移造成的重复提交。 */
export function findUnfinishedBacktestRunForTurn(context: BacktestRuntimeContext, protocolId: string): BacktestRunRecord | undefined {
  if (!context.traceId) return undefined;
  return sqlite.prepare(`
    SELECT ${RUN_COLUMNS} FROM backtest_runs
    WHERE user_id=? AND project_id=? AND instance_id=? AND trace_id=? AND protocol_id=?
      AND status IN ('queued','preflighting','running')
    ORDER BY created_at ASC LIMIT 1
  `).get(context.userId, context.projectId, context.instanceId, context.traceId, protocolId) as BacktestRunRecord | undefined;
}

export async function waitForBacktestRunTerminal(input: {
  context: BacktestScope;
  runId: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}): Promise<{ run: BacktestRunRecord; timedOut: boolean }> {
  const timeoutMs = input.timeoutMs ?? 120_000;
  const pollIntervalMs = input.pollIntervalMs ?? 1_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = getBacktestRun(input.context, input.runId);
    if (BACKTEST_TERMINAL_STATUSES.has(run.status)) return { run, timedOut: false };
    if (input.signal?.aborted) throw new BacktestError("BACKTEST_WAIT_ABORTED", "回测等待已停止；后台运行没有取消");
    if (Date.now() >= deadline) return { run, timedOut: true };
    await new Promise<void>((resolve, reject) => {
      const signal = input.signal;
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
      const onAbort = () => {
        clearTimeout(timer);
        reject(new BacktestError("BACKTEST_WAIT_ABORTED", "回测等待已停止；后台运行没有取消"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

/** 最近的本会话回测运行（按需查询用；不是常驻列表）。 */
export function listBacktestRuns(context: BacktestScope & { conversationId?: string }, limit = 20): BacktestRunRecord[] {
  return sqlite.prepare(`
    SELECT ${RUN_COLUMNS} FROM backtest_runs
    WHERE user_id=? AND project_id=? AND instance_id=? AND (? IS NULL OR conversation_id=?)
    ORDER BY created_at DESC LIMIT ?
  `).all(context.userId, context.projectId, context.instanceId, context.conversationId ?? null, context.conversationId ?? null, limit) as BacktestRunRecord[];
}

export function listUnfinishedBacktestRuns(): BacktestRunRecord[] {
  return sqlite.prepare(`SELECT ${RUN_COLUMNS} FROM backtest_runs WHERE status IN ('queued','preflighting','running') ORDER BY created_at ASC`)
    .all() as BacktestRunRecord[];
}

export function listBacktestJudgments(context: BacktestScope, runId: string): NormalizedJudgment[] {
  getBacktestRun(context, runId);
  const rows = sqlite.prepare(`
    SELECT judgment_id AS judgmentId,rule_key AS ruleKey,decision_date AS decisionDate,as_of AS asOf,
      valid_from AS validFrom,valid_to AS validTo,instruments_json AS instrumentsJson,action,value_json AS valueJson,
      rationale,evidence_refs_json AS evidenceRefsJson,provenance_json AS provenanceJson,unknowns_json AS unknownsJson,
      metadata_json AS metadataJson
    FROM backtest_judgments
    WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=? ORDER BY judgment_id ASC,id ASC
  `).all(runId, context.userId, context.projectId, context.instanceId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    qsse: {
      judgment_id: row.judgmentId as string,
      rule_key: row.ruleKey as string,
      decision_date: row.decisionDate as string,
      as_of: row.asOf as string,
      valid_from: row.validFrom as string,
      valid_to: (row.validTo as string | null) || null,
      instruments: JSON.parse(String(row.instrumentsJson)) as string[],
      action: row.action as QsseJudgment["action"],
      value: JSON.parse(String(row.valueJson)) as number | null,
      rationale: row.rationale as string,
      evidence_refs: JSON.parse(String(row.evidenceRefsJson)) as Array<Record<string, unknown>>,
      provenance: JSON.parse(String(row.provenanceJson)) as Record<string, unknown>,
      unknowns: JSON.parse(String(row.unknownsJson)) as QsseJudgment["unknowns"],
    },
    metadata: JSON.parse(String(row.metadataJson)) as Record<string, unknown>,
  }));
}

/** 运行结束后缓存的量化结果摘要；明细分节按需从 QSSE 读取。 */
export interface BacktestRunResult {
  summary: Record<string, unknown>;
  data_quality: Record<string, unknown>;
  preflight: unknown;
  replay_check?: unknown;
}

export function cachedResult(row: BacktestRunRecord): BacktestRunResult | null {
  return row.resultJson ? (JSON.parse(row.resultJson) as BacktestRunResult) : null;
}

const STATUS_NOTES: Record<string, string> = {
  queued: "已排队，等待提交到回测引擎",
  preflighting: "正在检查数据准入",
  running: "回测引擎执行中",
  succeeded: "回测完成，数据合同完整通过",
  degraded: "回测完成，含已获允许的近似（见 dataQuality.degradations）",
  blocked: "准入未通过，没有生成任何成交或绩效；解决原因后可重新发起",
  failed: "程序异常，不是量化结果",
  interrupted: "Invest 进程重启时该运行未结束；未自动重跑，以免重复提交",
};

export function publicBacktestRun(row: BacktestRunRecord) {
  const result = cachedResult(row);
  return {
    runId: row.runId,
    protocolId: row.protocolId,
    protocolHash: row.protocolHash,
    status: row.status,
    statusNote: STATUS_NOTES[row.status] ?? row.status,
    request: JSON.parse(row.requestJson) as BacktestRunRequest,
    qsseRunId: row.qsseRunId,
    snapshotId: row.snapshotId,
    replayOfRunId: row.replayOfRunId,
    financialHash: row.resultHash,
    summary: result?.summary ?? null,
    dataQuality: result?.data_quality ?? null,
    preflight: result?.preflight ?? (row.preflightJson ? JSON.parse(row.preflightJson) as unknown : null),
    replayCheck: result?.replay_check ?? null,
    error: row.errorCode ? { code: row.errorCode, message: row.errorMessage } : null,
    artifactId: row.artifactId,
    traceId: row.traceId,
    conversationId: row.conversationId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    publishedAt: row.publishedAt,
  };
}

// ===== 出站请求 =====

/** 协议拆成 QSSE 的 protocol 与 definition；判断只带契约字段。 */
export function qsseBaseRequest(
  protocol: BacktestProtocolRecord,
  request: BacktestRunRequest,
  judgments: NormalizedJudgment[],
): QsseBacktestBaseRequest {
  const canonical = canonicalProtocolOf(protocol);
  const { definition, ...protocolOnly } = canonical;
  const payload: Record<string, unknown> = {
    definition,
    protocol: protocolOnly,
    start_date: request.start_date,
    end_date: request.end_date,
    trading_days: request.start_date ? undefined : request.trading_days,
    benchmark: request.benchmark,
    data_policy: request.data_policy,
    account: request.account,
    judgments: judgments.map((item) => item.qsse),
  };
  return JSON.parse(canonicalJson(payload)) as QsseBacktestBaseRequest;
}

export function qsseRunRequest(context: BacktestScope, run: BacktestRunRecord): QsseBacktestRunRequest {
  if (run.replayOfRunId) {
    const source = getBacktestRun(context, run.replayOfRunId);
    if (!source.qsseRunId) throw new BacktestError("BACKTEST_REPLAY_SOURCE_INVALID", "replay source has no QSSE run id");
    return { client_request_id: run.runId, replay_of_run_id: source.qsseRunId };
  }
  const protocol = getBacktestProtocol(context, run.protocolId);
  if (protocol.protocolHash !== run.protocolHash) {
    throw new BacktestError("BACKTEST_PROTOCOL_HASH_MISMATCH", "run protocol hash does not match the frozen protocol");
  }
  return {
    ...qsseBaseRequest(protocol, JSON.parse(run.requestJson) as BacktestRunRequest, listBacktestJudgments(context, run.runId)),
    client_request_id: run.runId,
  };
}

/** 分节名校验：只允许契约里的分节。 */
export function assertSection(section: string): QsseSectionName {
  if (!(QSSE_SECTION_NAMES as readonly string[]).includes(section)) {
    throw new BacktestError("BACKTEST_SECTION_INVALID", `section 不支持：${section}；可选：${QSSE_SECTION_NAMES.join(", ")}`);
  }
  return section as QsseSectionName;
}

// ===== 状态更新 =====

export function updateRunFromRunner(context: BacktestScope, runId: string, expectedStatuses: string[], patch: {
  status?: string;
  preflight?: unknown;
  qsseRunId?: string | null;
  snapshotId?: string | null;
  result?: BacktestRunResult;
  resultHash?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}): BacktestRunRecord {
  const current = getBacktestRun(context, runId);
  if (!expectedStatuses.includes(current.status)) {
    if (patch.status && current.status === patch.status) return current;
    throw new BacktestError("BACKTEST_RUN_STATE_CONFLICT", `cannot transition ${current.status} from runner with ${expectedStatuses.join(",")}`);
  }
  if (BACKTEST_TERMINAL_STATUSES.has(current.status) && current.resultHash && patch.resultHash && current.resultHash !== patch.resultHash) {
    throw new BacktestError("BACKTEST_RESULT_IMMUTABLE", "a terminal backtest result cannot be overwritten");
  }
  const now = new Date().toISOString();
  const resultJson = patch.result === undefined ? current.resultJson : canonicalJson(patch.result);
  sqlite.prepare(`
    UPDATE backtest_runs SET status=?,preflight_json=?,qsse_run_id=?,snapshot_id=?,result_json=?,result_hash=?,
      error_code=?,error_message=?,started_at=?,finished_at=?,updated_at=?
    WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=? AND status=?
  `).run(
    patch.status ?? current.status,
    patch.preflight === undefined ? current.preflightJson : canonicalJson(patch.preflight),
    patch.qsseRunId === undefined ? current.qsseRunId : patch.qsseRunId,
    patch.snapshotId === undefined ? current.snapshotId : patch.snapshotId,
    resultJson,
    patch.resultHash === undefined ? current.resultHash : patch.resultHash,
    patch.errorCode === undefined ? current.errorCode : patch.errorCode,
    patch.errorMessage === undefined ? current.errorMessage : patch.errorMessage,
    patch.startedAt === undefined ? current.startedAt : patch.startedAt,
    patch.finishedAt === undefined ? current.finishedAt : patch.finishedAt,
    now, runId, context.userId, context.projectId, context.instanceId, current.status,
  );
  const updated = getBacktestRun(context, runId);
  if (BACKTEST_TERMINAL_STATUSES.has(updated.status)) {
    // 终态推送（T-826 增补）：幂等一键与吞错都在 backtest-notify 内，失败不影响收口
    notifyBacktestRunTerminalQuietly({ scope: context, runId });
  }
  return updated;
}

/** 把运行标成失败（未到终态时才生效）。 */
export function failRun(context: BacktestScope, runId: string, code: string, message: string): void {
  const current = getBacktestRun(context, runId);
  if (BACKTEST_TERMINAL_STATUSES.has(current.status)) return;
  updateRunFromRunner(context, runId, [current.status], {
    status: "failed", errorCode: code, errorMessage: message, finishedAt: new Date().toISOString(),
  });
}

export function markRunPublished(
  context: BacktestScope, runId: string, artifactId: string, artifactPath: string,
  options: { rebind?: boolean } = {},
): void {
  const current = getBacktestRun(context, runId);
  // rebind：上一次发布的产物已被清理，允许绑定到重新生成的产物
  if (!options.rebind && current.artifactId && (current.artifactId !== artifactId || current.artifactPath !== artifactPath)) {
    throw new BacktestError("BACKTEST_PUBLICATION_CONFLICT", "run is already bound to a different artifact");
  }
  sqlite.prepare(`
    UPDATE backtest_runs SET artifact_id=?,artifact_path=?,published_at=COALESCE(published_at,?),updated_at=?
    WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=?
  `).run(artifactId, artifactPath, new Date().toISOString(), new Date().toISOString(), runId, context.userId, context.projectId, context.instanceId);
}

/** 进程重启时仍未结束的运行：标中断，不重跑（已提交到 QSSE 的由启动恢复先尝试收尾）。 */
export function markRunInterrupted(scope: BacktestScope, runId: string): void {
  const now = new Date().toISOString();
  const result = sqlite.prepare(`
    UPDATE backtest_runs SET status='interrupted',error_code='BACKTEST_INTERRUPTED',
      error_message='Invest process restarted; no automatic retry or duplicate execution was attempted',
      finished_at=COALESCE(finished_at,?),updated_at=?
    WHERE run_id=? AND user_id=? AND project_id=? AND instance_id=? AND status IN ('queued','preflighting','running')
  `).run(now, now, runId, scope.userId, scope.projectId, scope.instanceId);
  if (result.changes > 0) {
    notifyBacktestRunTerminalQuietly({ scope, runId });
  }
}
