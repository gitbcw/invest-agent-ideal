/**
 * 复盘方法与结果（T-837）。设计见 docs/review-method-design.md。
 *
 * 复盘方法是用户的资产：自然语言的方法由 Agent 起草成契约（review-contract.ts），
 * 经一次确认后冻结为一个版本；之后按方法运行，Agent 按契约回答，结果落库。
 * 数据库是唯一事实源，页面是它的派生视图，不在这里计算任何投资口径。
 */
import { randomUUID } from "node:crypto";
import { sqlite } from "../db/index.js";
import { logger } from "../lib/logger.js";
import {
  normalizeReviewContract, normalizeReviewResult, reviewPeriodKey,
  type ReviewMethodContract, type ReviewResultEntry, type ReviewResultItem,
} from "./review-contract.js";
import { createAutomationTask, activateAutomationTask, pauseAutomationTask, type AutomationTaskRecord } from "./automation-tasks.js";

export interface ReviewScope {
  userId: string;
  projectId: string;
  instanceId: string;
}

/** 指令首行标记：带它的自动化任务就是某个复盘方法的运行。 */
export const REVIEW_METHOD_MARKER = "【复盘方法】";
const TASK_NAME_PREFIX = "复盘 · ";

const SCOPE_SQL = "user_id = ? AND project_id = ? AND instance_id = ?";
const scopeArgs = (scope: ReviewScope) => [scope.userId, scope.projectId, scope.instanceId];

export class ReviewMethodError extends Error {
  constructor(readonly code: "REVIEW_METHOD_NOT_FOUND" | "REVIEW_METHOD_INVALID", message: string) {
    super(message);
    this.name = "ReviewMethodError";
  }
}

const now = () => new Date().toISOString();

// ===== 方法与版本 =====

interface MethodRow {
  method_id: string; name: string; status: string; current_version_id: string | null; task_id: string | null;
  created_at: string; updated_at: string;
}

function methodRow(scope: ReviewScope, methodId: string): MethodRow {
  const row = sqlite.prepare(`SELECT * FROM review_methods WHERE method_id = ? AND ${SCOPE_SQL}`).get(methodId, ...scopeArgs(scope)) as MethodRow | undefined;
  if (!row) throw new ReviewMethodError("REVIEW_METHOD_NOT_FOUND", `复盘方法 ${methodId} 不存在`);
  return row;
}

export function reviewMethodContract(scope: ReviewScope, methodId: string, versionId?: string | null): {
  method: MethodRow; versionId: string; version: number; contract: ReviewMethodContract; frozenAt: string;
} {
  const method = methodRow(scope, methodId);
  const target = versionId ?? method.current_version_id;
  if (!target) throw new ReviewMethodError("REVIEW_METHOD_INVALID", `复盘方法「${method.name}」还没有冻结的契约`);
  const version = sqlite.prepare(`
    SELECT version_id, version, contract_json, created_at FROM review_method_versions
    WHERE method_id = ? AND version_id = ?`).get(methodId, target) as { version_id: string; version: number; contract_json: string; created_at: string } | undefined;
  if (!version) throw new ReviewMethodError("REVIEW_METHOD_NOT_FOUND", "契约版本不存在");
  return { method, versionId: version.version_id, version: version.version, contract: JSON.parse(version.contract_json) as ReviewMethodContract, frozenAt: version.created_at };
}

/** 某个自动化任务绑定的复盘方法；不是复盘任务时返回 null。 */
export function reviewMethodForTask(scope: ReviewScope, taskId: string | undefined): { method: MethodRow; versionId: string; version: number; contract: ReviewMethodContract } | null {
  if (!taskId) return null;
  const row = sqlite.prepare(`SELECT method_id FROM review_methods WHERE task_id = ? AND ${SCOPE_SQL} LIMIT 1`).get(taskId, ...scopeArgs(scope)) as { method_id: string } | undefined;
  if (!row) return null;
  const resolved = reviewMethodContract(scope, row.method_id);
  return { method: resolved.method, versionId: resolved.versionId, version: resolved.version, contract: resolved.contract };
}

export interface ReviewMethodSummary {
  methodId: string;
  name: string;
  status: string;
  version: number;
  schedule: ReviewMethodContract["schedule"];
  /** 一句话的范围说明，给列表用。 */
  scopeBrief: string;
  items: Array<{ itemId: string; shape: string; question: string; conclusion: boolean }>;
  periods: number;
  latestPeriod: string | null;
  latestResultAt: string | null;
}

export function listReviewMethods(scope: ReviewScope): ReviewMethodSummary[] {
  const rows = sqlite.prepare(`SELECT * FROM review_methods WHERE ${SCOPE_SQL} ORDER BY created_at`).all(...scopeArgs(scope)) as MethodRow[];
  return rows.flatMap((method) => {
    if (!method.current_version_id) return [];
    try {
      const resolved = reviewMethodContract(scope, method.method_id);
      const stats = sqlite.prepare(`
        SELECT COUNT(*) AS periods, MAX(period_key) AS latest, MAX(created_at) AS latestAt
        FROM review_results WHERE method_id = ? AND ${SCOPE_SQL}`).get(method.method_id, ...scopeArgs(scope)) as { periods: number; latest: string | null; latestAt: string | null };
      return [{
        methodId: method.method_id, name: method.name, status: method.status, version: resolved.version,
        schedule: resolved.contract.schedule, scopeBrief: resolved.contract.scope.slice(0, 120),
        items: resolved.contract.items.map((item) => ({ itemId: item.itemId, shape: item.shape, question: item.question, conclusion: item.conclusion })),
        periods: stats.periods, latestPeriod: stats.latest, latestResultAt: stats.latestAt,
      }];
    } catch (error) {
      logger.warn(`复盘方法 ${method.method_id} 的契约读取失败，已跳过: ${(error as Error).message}`);
      return [];
    }
  });
}

/** 任务指令：首行标记带方法 id，其后是给模型看的固定说明。 */
export function buildReviewTaskInstruction(methodId: string): string {
  return [
    `${REVIEW_METHOD_MARKER}{"v":1,"methodId":${JSON.stringify(methodId)}}`,
    "按绑定的复盘方法完成本次复盘，并用 review.result.save 保存结构化结果。结果以保存成功为准，不产出文件。",
  ].join("\n");
}

/** 从指令首行读出方法 id；没有标记或解析失败返回 null。 */
export function readReviewMethodHint(instruction: string | null | undefined): string | null {
  if (!instruction?.startsWith(REVIEW_METHOD_MARKER)) return null;
  try {
    const raw = JSON.parse(instruction.slice(REVIEW_METHOD_MARKER.length).split("\n", 1)[0]) as { v?: unknown; methodId?: unknown } | null;
    return raw && raw.v === 1 && typeof raw.methodId === "string" ? raw.methodId : null;
  } catch {
    return null;
  }
}

/**
 * 冻结一个契约版本并绑定运行任务。新方法建任务；已有方法追加版本，任务沿用。
 * 契约在落库前再校验一次，登记确认之后被改写的内容进不来。
 */
export async function freezeReviewMethod(
  scope: ReviewScope,
  input: { methodId?: string | null; contract: unknown; provenance: Record<string, unknown> },
): Promise<{ methodId: string; versionId: string; version: number; taskId: string; created: boolean }> {
  const contract = normalizeReviewContract(input.contract);
  const existing = input.methodId ? methodRow(scope, input.methodId) : null;
  const methodId = existing?.method_id ?? `rvm_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const versionId = `rvv_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const at = now();
  const contractJson = JSON.stringify(contract);
  const taskStatus = existing?.status ?? "paused";

  let taskId = existing?.task_id ?? null;
  let created = false;
  if (!existing) {
    const task: AutomationTaskRecord = await createAutomationTask({
      userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId,
      name: `${TASK_NAME_PREFIX}${contract.name}`,
      description: `复盘方法「${contract.name}」的定时运行。`,
      schedule: { frequency: contract.schedule.frequency, time: contract.schedule.time, timezone: "Asia/Shanghai" } as never,
      instruction: buildReviewTaskInstruction(methodId),
      output: { mode: "agent" } as never,
      delivery: { mode: "none" } as never,
      editSource: "system", editSourceRef: `review-method:${methodId}`,
    });
    taskId = task.taskId;
    created = true;
  }
  const nextVersion = (sqlite.prepare("SELECT COALESCE(MAX(version), 0) AS n FROM review_method_versions WHERE method_id = ?").get(methodId) as { n: number }).n + 1;
  const write = sqlite.transaction(() => {
    if (existing) {
      sqlite.prepare("UPDATE review_methods SET name = ?, current_version_id = ?, updated_at = ? WHERE method_id = ?")
        .run(contract.name, versionId, at, methodId);
    } else {
      sqlite.prepare(`
        INSERT INTO review_methods (method_id, user_id, project_id, instance_id, name, status, current_version_id, task_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(methodId, scope.userId, scope.projectId, scope.instanceId, contract.name, taskStatus, versionId, taskId, at, at);
    }
    sqlite.prepare(`
      INSERT INTO review_method_versions (version_id, method_id, user_id, project_id, instance_id, version, contract_json, provenance_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(versionId, methodId, scope.userId, scope.projectId, scope.instanceId, nextVersion, contractJson, JSON.stringify(input.provenance), at);
  });
  write();
  return { methodId, versionId, version: nextVersion, taskId: taskId ?? "", created };
}

/**
 * 运行产出的条目状态：契约声明了状态的项，模型没给 status 时不留成「未跟踪」——
 * 上一期已有同 id 的条目沿用它的判定，新条目记为初始状态，date 记本期。
 * 「未跟踪」只留给历史导入这类确实没判定过的数据。
 */
function settleEntryStates(
  scope: ReviewScope, input: { methodId: string; periodKey: string; items: unknown },
  contract: ReviewMethodContract, items: ReviewResultItem[],
): void {
  const tracked = contract.items.filter((item) => item.entries?.statuses);
  if (tracked.length === 0 || !items.some((item) => item.entries.some((entry) => entry.status === null || entry.date === null))) return;
  const previous = new Map<string, Map<string, ReviewResultEntry>>();
  const row = sqlite.prepare(`SELECT result_id FROM review_results WHERE method_id = ? AND period_key < ? AND ${SCOPE_SQL} ORDER BY period_key DESC LIMIT 1`)
    .get(input.methodId, input.periodKey, ...scopeArgs(scope)) as { result_id: string } | undefined;
  if (row) {
    for (const item of loadResultItems(row.result_id)) previous.set(item.itemId, new Map(item.entries.map((entry) => [entry.id, entry])));
  }
  for (const item of tracked) {
    const spec = item.entries!;
    const before = previous.get(item.itemId);
    for (const result of items.filter((candidate) => candidate.itemId === item.itemId)) {
      result.entries = result.entries.map((entry) => {
        if (entry.status !== null && entry.date !== null) return entry;
        const last = before?.get(entry.id);
        return { ...entry, status: entry.status ?? last?.status ?? spec.statuses![0], verifiedAt: entry.verifiedAt ?? last?.verifiedAt ?? null, date: entry.date ?? last?.date ?? input.periodKey };
      });
    }
  }
}

/** 新建的方法默认启用定时运行。 */
export async function enableReviewMethodSchedule(scope: ReviewScope, methodId: string): Promise<void> {
  await applyReviewMethodStatus(scope, methodId, "active");
}

async function applyReviewMethodStatus(scope: ReviewScope, methodId: string, status: "active" | "paused"): Promise<void> {
  const method = methodRow(scope, methodId);
  if (!method.task_id) throw new ReviewMethodError("REVIEW_METHOD_INVALID", "复盘方法没有绑定的运行任务");
  const lookup = { userId: scope.userId, projectId: scope.projectId, instanceId: scope.instanceId, taskId: method.task_id };
  const task = await (status === "active" ? activateAutomationTask(lookup) : pauseAutomationTask(lookup));
  sqlite.prepare("UPDATE review_methods SET status = ?, updated_at = ? WHERE method_id = ?").run(task.status, now(), methodId);
}

export async function setReviewMethodStatus(scope: ReviewScope, methodId: string, status: "active" | "paused"): Promise<void> {
  await applyReviewMethodStatus(scope, methodId, status);
}

// ===== 结果 =====

export interface ReviewResultRow {
  result_id: string; method_id: string; version_id: string; period_key: string; run_id: string | null;
  trace_id: string | null; model: string | null; status: string; as_of: string; note: string | null; created_at: string;
}

/** 保存一次运行的结果。同一周期重复保存时整体替换，旧条目的状态不残留。 */
export function saveReviewResult(
  scope: ReviewScope,
  input: {
    methodId: string; periodKey: string; items: unknown; runId?: string | null; traceId?: string | null;
    model?: string | null; status?: "succeeded" | "degraded"; note?: string | null;
    /** run：由复盘运行产出（与历史导入区分）。 */
    source?: "run";
  },
): { resultId: string; periodKey: string; versionId: string; version: number; counts: Array<{ itemId: string; rows: number; entries: number }> } {
  const resolved = reviewMethodContract(scope, input.methodId);
  // 入参与 review.result.save 同一形状：{ items: [...] }，每一项按契约归一化后才落库。
  const items = normalizeReviewResult(resolved.contract, { items: input.items });
  if (input.source === "run") settleEntryStates(scope, input, resolved.contract, items);
  const resultId = `rvr_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const at = now();
  const status = input.status ?? "succeeded";
  const write = sqlite.transaction(() => {
    sqlite.prepare(`DELETE FROM review_results WHERE method_id = ? AND period_key = ? AND ${SCOPE_SQL}`)
      .run(input.methodId, input.periodKey, ...scopeArgs(scope));
    sqlite.prepare(`
      INSERT INTO review_results (result_id, method_id, version_id, user_id, project_id, instance_id, period_key, run_id, trace_id, model, status, as_of, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(resultId, input.methodId, resolved.versionId, scope.userId, scope.projectId, scope.instanceId, input.periodKey,
        input.runId ?? null, input.traceId ?? null, input.model ?? null, status, at, input.note ?? null, at);
    const insertRow = sqlite.prepare(`
      INSERT INTO review_result_tables (result_id, item_id, entity_json, date_key, values_json, texts_json) VALUES (?, ?, ?, ?, ?, ?)`);
    const insertEntry = sqlite.prepare(`
      INSERT INTO review_result_entries (result_id, item_id, entry_id, fields_json, status, date_key, verified_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertText = sqlite.prepare("INSERT INTO review_result_texts (result_id, item_id, text) VALUES (?, ?, ?)");
    for (const item of items) {
      for (const row of item.rows) {
        insertRow.run(resultId, item.itemId, JSON.stringify(row.entity), row.date, JSON.stringify(row.values), JSON.stringify(row.texts));
      }
      for (const entry of item.entries) {
        insertEntry.run(resultId, item.itemId, entry.id, JSON.stringify(entry.fields), entry.status, entry.date, entry.verifiedAt, entry.note);
      }
      if (item.text !== null) insertText.run(resultId, item.itemId, item.text);
    }
  });
  write();
  return {
    resultId, periodKey: input.periodKey, versionId: resolved.versionId, version: resolved.version,
    counts: items.map((item) => ({ itemId: item.itemId, rows: item.rows.length, entries: item.entries.length })),
  };
}

/** 某次运行是否已经保存过复盘结果；运行器据此判定复盘任务是否成功。 */
export function hasReviewResultForRun(scope: ReviewScope, runId: string | null | undefined): boolean {
  if (!runId) return false;
  return sqlite.prepare(`SELECT 1 FROM review_results WHERE run_id = ? AND ${SCOPE_SQL} LIMIT 1`).get(runId, ...scopeArgs(scope)) !== undefined;
}

export function listReviewPeriods(scope: ReviewScope, methodId: string): Array<{ periodKey: string; status: string; createdAt: string }> {
  methodRow(scope, methodId);
  return sqlite.prepare(`SELECT period_key AS periodKey, status, created_at AS createdAt FROM review_results WHERE method_id = ? AND ${SCOPE_SQL} ORDER BY period_key DESC`)
    .all(methodId, ...scopeArgs(scope)) as Array<{ periodKey: string; status: string; createdAt: string }>;
}

export interface ReviewStatusSummary { status: string | null; count: number }

export interface ReviewResultView {
  methodId: string;
  name: string;
  version: number;
  periodKey: string;
  status: string;
  asOf: string;
  note: string | null;
  periods: string[];
  items: ReviewResultItem[];
  /** 每个带状态的条目项的当前状态分布，以及该周期内的命中与证伪数。 */
  statusSummary: Array<{ itemId: string; byStatus: ReviewStatusSummary[]; hit: number; miss: number }>;
  /** 结论项里的行动状态（模型按平台指令在结论里写明；取不到就是 null）。 */
  actionState: string | null;
}

const ACTION_STATES = ["准备行动", "继续观察", "暂不处理"] as const;

function loadResultItems(resultId: string): ReviewResultItem[] {
  const items = new Map<string, ReviewResultItem>();
  const ensure = (itemId: string) => {
    let item = items.get(itemId);
    if (!item) { item = { itemId, rows: [], entries: [], text: null }; items.set(itemId, item); }
    return item;
  };
  for (const row of sqlite.prepare("SELECT item_id, entity_json, date_key, values_json, texts_json FROM review_result_tables WHERE result_id = ? ORDER BY id").all(resultId) as Array<{ item_id: string; entity_json: string; date_key: string | null; values_json: string; texts_json: string }>) {
    ensure(row.item_id).rows.push({ entity: JSON.parse(row.entity_json), date: row.date_key, values: JSON.parse(row.values_json), texts: JSON.parse(row.texts_json) });
  }
  for (const entry of sqlite.prepare("SELECT item_id, entry_id, fields_json, status, date_key, verified_at, note FROM review_result_entries WHERE result_id = ? ORDER BY id").all(resultId) as Array<{ item_id: string; entry_id: string; fields_json: string; status: string | null; date_key: string | null; verified_at: string | null; note: string | null }>) {
    ensure(entry.item_id).entries.push({ id: entry.entry_id, fields: JSON.parse(entry.fields_json), status: entry.status, date: entry.date_key, verifiedAt: entry.verified_at, note: entry.note });
  }
  for (const text of sqlite.prepare("SELECT item_id, text FROM review_result_texts WHERE result_id = ?").all(resultId) as Array<{ item_id: string; text: string }>) {
    ensure(text.item_id).text = text.text;
  }
  return [...items.values()];
}

export function getReviewResult(scope: ReviewScope, methodId: string, periodKey?: string | null): ReviewResultView | null {
  const resolved = reviewMethodContract(scope, methodId);
  const row = periodKey
    ? sqlite.prepare(`SELECT * FROM review_results WHERE method_id = ? AND period_key = ? AND ${SCOPE_SQL}`).get(methodId, periodKey, ...scopeArgs(scope)) as ReviewResultRow | undefined
    : sqlite.prepare(`SELECT * FROM review_results WHERE method_id = ? AND ${SCOPE_SQL} ORDER BY period_key DESC LIMIT 1`).get(methodId, ...scopeArgs(scope)) as ReviewResultRow | undefined;
  if (!row) return null;
  const items = loadResultItems(row.result_id);
  const conclusion = resolved.contract.items.find((item) => item.conclusion);
  const conclusionText = items.find((item) => item.itemId === conclusion?.itemId)?.text ?? "";
  const actionState = ACTION_STATES.find((state) => conclusionText.includes(state)) ?? null;
  const statusSummary = resolved.contract.items.flatMap((item) => {
    if (!item.entries?.statuses) return [];
    const entries = items.find((candidate) => candidate.itemId === item.itemId)?.entries ?? [];
    const counts = new Map<string | null, number>();
    for (const entry of entries) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1);
    return [{
      itemId: item.itemId,
      byStatus: [
        ...item.entries.statuses.map((status) => ({ status, count: counts.get(status) ?? 0 })),
        ...(counts.has(null) ? [{ status: null as string | null, count: counts.get(null) ?? 0 }] : []),
      ],
      hit: entries.filter((entry) => entry.status === item.entries!.hit).length,
      miss: entries.filter((entry) => entry.status === item.entries!.miss).length,
    }];
  });
  return {
    methodId, name: resolved.method.name, version: resolved.version, periodKey: row.period_key, status: row.status,
    asOf: row.as_of, note: row.note, periods: listReviewPeriods(scope, methodId).map((period) => period.periodKey),
    items, statusSummary, actionState,
  };
}

/** 某个带状态的条目项截至当前仍未决的条目：按条目 id 取最新一次出现，状态仍是初始状态。 */
export function listPendingReviewEntries(scope: ReviewScope, methodId: string): Array<{ itemId: string; entries: ReviewResultEntry[] }> {
  const resolved = reviewMethodContract(scope, methodId);
  const output: Array<{ itemId: string; entries: ReviewResultEntry[] }> = [];
  for (const item of resolved.contract.items) {
    if (!item.entries?.statuses) continue;
    const open = item.entries.statuses[0];
    const latest = new Map<string, { periodKey: string; entry: ReviewResultEntry }>();
    const rows = sqlite.prepare(`
      SELECT r.period_key AS periodKey, e.entry_id AS id, e.fields_json AS fields, e.status AS status, e.date_key AS date, e.note AS note
      FROM review_result_entries e JOIN review_results r ON r.result_id = e.result_id
      WHERE r.method_id = ? AND e.item_id = ? AND ${SCOPE_SQL.replaceAll("user_id", "r.user_id").replaceAll("project_id", "r.project_id").replaceAll("instance_id", "r.instance_id")}
      ORDER BY r.period_key`).all(methodId, item.itemId, ...scopeArgs(scope)) as Array<{ periodKey: string; id: string; fields: string; status: string | null; date: string | null; note: string | null }>;
    for (const row of rows) latest.set(row.id, { periodKey: row.periodKey, entry: { id: row.id, fields: JSON.parse(row.fields), status: row.status, date: row.date, verifiedAt: null, note: row.note } });
    const pending = [...latest.values()].filter((value) => value.entry.status === open).map((value) => value.entry);
    if (pending.length) output.push({ itemId: item.itemId, entries: pending });
  }
  return output;
}

export interface ReviewSeries {
  itemId: string;
  metric: string;
  label: string;
  unit: string | null;
  dates: string[];
  series: Array<{ entity: string; points: Array<{ date: string; value: number | null }> }>;
  truncated: boolean;
}

const SERIES_MAX_ENTITIES = 12;
const SERIES_MAX_DATES = 400;

/** 一张表里某个数值列跨周期的走势；只读，不插值、不补位。 */
export function getReviewSeries(scope: ReviewScope, methodId: string, itemId: string, metric: string, entities?: string[]): ReviewSeries | null {
  const resolved = reviewMethodContract(scope, methodId);
  const item = resolved.contract.items.find((candidate) => candidate.itemId === itemId);
  const column = item?.table?.columns.find((candidate) => candidate.key === metric);
  if (!item?.table || !column || column.type !== "number") return null;
  const rows = sqlite.prepare(`
    SELECT t.date_key AS date, t.entity_json AS entity, t.values_json AS vals
    FROM review_result_tables t JOIN review_results r ON r.result_id = t.result_id
    WHERE r.method_id = ? AND t.item_id = ? AND t.date_key IS NOT NULL
      AND ${SCOPE_SQL.replaceAll("user_id", "r.user_id").replaceAll("project_id", "r.project_id").replaceAll("instance_id", "r.instance_id")}
    ORDER BY t.date_key`).all(methodId, itemId, ...scopeArgs(scope)) as Array<{ date: string; entity: string; vals: string }>;
  const byEntity = new Map<string, Map<string, number | null>>();
  const dateSet = new Set<string>();
  for (const row of rows) {
    const entity = Object.values(JSON.parse(row.entity) as Record<string, string>).join(" · ");
    const value = (JSON.parse(row.vals) as Record<string, number | null>)[metric] ?? null;
    if (!byEntity.has(entity)) byEntity.set(entity, new Map());
    byEntity.get(entity)!.set(row.date, value);
    dateSet.add(row.date);
  }
  let dates = [...dateSet].sort().slice(-SERIES_MAX_DATES);
  const truncatedDates = dateSet.size > SERIES_MAX_DATES;
  let names = [...byEntity.keys()];
  let truncated = truncatedDates;
  if (entities?.length) {
    names = names.filter((name) => entities.includes(name));
  } else if (names.length > SERIES_MAX_ENTITIES) {
    const magnitude = (name: string) => Math.max(...[...(byEntity.get(name) ?? new Map()).values()].filter((value): value is number => value !== null).map(Math.abs), 0);
    names = names.sort((a, b) => magnitude(b) - magnitude(a)).slice(0, SERIES_MAX_ENTITIES);
    truncated = true;
  }
  return {
    itemId, metric, label: column.label, unit: column.unit, dates,
    series: names.map((entity) => ({ entity, points: dates.map((date) => ({ date, value: byEntity.get(entity)?.get(date) ?? null })) })),
    truncated,
  };
}

// ===== 运行时注入 =====

/** 运行任务时注入给模型的文本：契约全文、输出要求、未决条目。 */
export function buildReviewRunFacts(scope: ReviewScope, methodId: string): string | null {
  let resolved: ReturnType<typeof reviewMethodContract>;
  try {
    resolved = reviewMethodContract(scope, methodId);
  } catch (error) {
    return `【复盘方法（服务端注入）】绑定的复盘方法不可用：${(error as Error).message}。不要猜测复盘口径，在 summary 里说明本次无法执行。`;
  }
  const pending = listPendingReviewEntries(scope, methodId);
  const pendingText = pending.length
    ? pending.map(({ itemId, entries }) => `### 需要回判的条目（${itemId}）\n每条都要在本次结果的同一 itemId 下用相同的 id 再出现一次，给出新的 status 与依据：\n${entries.map((entry) => `- id=${JSON.stringify(entry.id)} ${JSON.stringify(entry.fields)}（记录于 ${entry.date ?? "未知日期"}）`).join("\n")}`).join("\n\n")
    : "（当前没有需要回判的条目）";
  return [
    "【复盘方法契约（服务端注入，v" + resolved.version + "）】本次复盘严格按下面的契约执行：对象与范围以 scope 为准，每个复盘项回答自己的问题。",
    `scope：${resolved.contract.scope}`,
    `契约 JSON：${JSON.stringify(resolved.contract)}`,
    "【结果保存要求】研究完成后必须调用 review.result.save，items 覆盖契约里的每一个复盘项，一项都不能少：",
    "- table 形态：给 rows，每行一个实体，键用契约里的 column key；数值给数字（亿元就写亿元的原值），取不到就给 null，不要写字符串、不要估。",
    "- entries 形态：给 entries，每条的 fields 用契约里的字段名；声明了 statuses 的项必须给 status，id 用稳定的短标识（如「行业|条件摘要」），回判的旧条目沿用原 id。",
    "- text 形态：给 text（Markdown）。标记为结论的复盘项是给用户一眼看到的结论：一段话、150 字以内，不使用标题，写明当前行动状态（准备行动、继续观察或暂不处理）与触发条件、失效条件；完整的复盘内容放到其它复盘项里，不要写进结论。",
    "- 没有数据就留空并在 note 里说明原因；不要编造数字，也不要用文字替代结构化字段。",
    pendingText,
    resolved.contract.unknowns.length ? `【契约未覆盖的事项】${resolved.contract.unknowns.join("；")}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * 结果的周期键：以「复盘的是哪一天」为准——取结果里带日期的表中最常见的日期。
 * 手动运行或在非交易日补跑时，运行日期会和被复盘的交易日不同；周频、月频再按该日期归到
 * 当周、当月。结果里没有日期时退回运行日期。
 */
export function reviewPeriodKeyForResult(
  scope: ReviewScope, methodId: string, runId: string | null | undefined, items: ReviewResultItem[],
): string {
  const frequency = reviewMethodContract(scope, methodId).contract.schedule.frequency;
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const row of item.rows) {
      if (row.date) counts.set(row.date, (counts.get(row.date) ?? 0) + 1);
    }
  }
  const reviewed = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0];
  if (!reviewed) return reviewPeriodKeyForRun(scope, methodId, runId);
  const asDate = new Date(`${reviewed}T12:00:00+08:00`);
  if (Number.isNaN(asDate.getTime())) return reviewPeriodKeyForRun(scope, methodId, runId);
  return reviewPeriodKey(frequency, asDate);
}

/** 本次运行对应的周期键：优先用调度的交易日（上海日期），取不到再用当前时间。 */
export function reviewPeriodKeyForRun(scope: ReviewScope, methodId: string, runId: string | null | undefined): string {
  const frequency = reviewMethodContract(scope, methodId).contract.schedule.frequency;
  let runDate = new Date();
  if (runId) {
    const row = sqlite.prepare("SELECT scheduled_for, started_at FROM automation_task_runs WHERE run_id = ?").get(runId) as { scheduled_for: string | null; started_at: string | null } | undefined;
    const raw = row?.scheduled_for ?? row?.started_at ?? null;
    const parsed = raw ? new Date(raw) : null;
    if (parsed && !Number.isNaN(parsed.getTime())) runDate = parsed;
  }
  return reviewPeriodKey(frequency, runDate);
}

