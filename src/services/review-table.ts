import ExcelJS from "exceljs";
import { sqlite } from "../db/index.js";
import { getUserAsset, readCurrentUserAsset, type AssetScope } from "./user-assets.js";

/**
 * 复盘表读模型（T-823 复盘可视化）。
 *
 * 把自动化任务按月追加的 xlsx 复盘工作簿派生成可查询的行列数据。工作簿仍是唯一事实源：
 * 这里只读，按资产当前版本缓存解析结果——不建新表、不参与任务写入，所以不会与表脱节，
 * 也不需要回填。
 *
 * 列角色由表头文字推断（日期 / 名称 / 代码 / 数值 / 文本），不把某个用户的列集写死。
 * 历史工作簿存在列错位、格式漂移等缺陷：布局与表头一致的行按位置解析；不一致的行只
 * 还原可由内容唯一确定的字段（日期、名称、首个数值），其余留空并打标，原始单元格保留
 * 给下钻查看——宁可留空，不猜数值。
 */

export type ReviewScope = AssetScope;
export type ReviewColumnRole = "code" | "dimension" | "number" | "text";

export const REVIEW_TABLE_MAX_ROWS = 20000;
/** 未指定范围时默认返回的最近交易日数。 */
export const REVIEW_TABLE_DEFAULT_DAYS = 30;

export interface ReviewColumn {
  /** 归一化后的表头文字；行内 values / texts 以它为键，跨月工作簿按它对齐。 */
  key: string;
  label: string;
  role: ReviewColumnRole;
  unit: string | null;
}

export interface ReviewRowSummary {
  date: string;
  name: string;
  code: string | null;
  /** 数值列；缺失或无法解析为 null。 */
  values: Record<string, number | null>;
  flags: string[];
}

export interface ReviewRowDetail extends ReviewRowSummary {
  /** 文本列原文；缺失标记归一为空串。 */
  texts: Record<string, string>;
  /** 布局不一致的行：按原顺序保留的非空单元格。 */
  raw: string[] | null;
  source: { fileName: string; sheet: string; row: number };
}

export type ReviewQualityIssueKind =
  | "layout_mismatch"
  | "unparsed_number"
  | "missing_values"
  | "role_conflict"
  | "skipped_rows"
  | "parse_failed";

export interface ReviewQualityIssue {
  kind: ReviewQualityIssueKind;
  /** 涉及的列；与列无关的问题为 null。 */
  column: string | null;
  count: number;
  /** 最多 5 个代表值（日期、工作簿或行号）。 */
  samples: string[];
}

export interface ReviewQuality {
  totalRows: number;
  flaggedRows: number;
  /** 夹在数据中间的合并备注行、标题行数量，不计入数据。 */
  noteRows: number;
  issues: ReviewQualityIssue[];
  duplicatesRemoved: Array<{ date: string; name: string }>;
  mergedNames: Array<{ from: string; to: string }>;
}

export interface ReviewWorkbookInfo {
  assetId: string;
  versionId: string | null;
  fileName: string | null;
  sheet: string | null;
  headerRow: number | null;
  rows: number;
  error: string | null;
}

export interface ReviewTableSummary {
  task: {
    taskId: string;
    name: string;
    status: string;
    schedule: string | null;
    fileNamePattern: string | null;
  };
  workbooks: ReviewWorkbookInfo[];
  /** 数值列在前、文本列在后，各组内按表头顺序。 */
  columns: ReviewColumn[];
  dates: string[];
  quality: ReviewQuality;
}

export interface ReviewTableSlice {
  from: string;
  to: string;
  dates: string[];
  rows: ReviewRowSummary[];
  /** 超过 REVIEW_TABLE_MAX_ROWS 时截断。 */
  truncated: boolean;
}

type RowFlag = "layout_mismatch" | "unparsed_number";

interface ParsedRow {
  date: string;
  name: string;
  code: string | null;
  values: Record<string, number | null>;
  texts: Record<string, string>;
  flags: RowFlag[];
  raw: string[] | null;
  aligned: boolean;
  source: ReviewRowDetail["source"];
}

interface ParsedSheet {
  sheet: string;
  headerRow: number;
  columns: ReviewColumn[];
  rows: ParsedRow[];
  noteRows: number;
  issues: ReviewQualityIssue[];
}

interface ParsedWorkbook extends ParsedSheet {
  versionId: string;
  fileName: string;
}

interface LoadedWorkbook {
  assetId: string;
  monthKey: string | null;
  versionId: string | null;
  fileName: string | null;
  parsed: ParsedWorkbook | { error: string };
}

interface Table {
  task: ReviewTableSummary["task"];
  workbooks: ReviewWorkbookInfo[];
  columns: ReviewColumn[];
  rows: ParsedRow[];
  dates: string[];
  quality: ReviewQuality;
}

interface TaskRow {
  task_id: string;
  status: string;
  name: string;
  schedule_json: string | null;
  output_json: string | null;
}

interface TaskOutput {
  mode?: string;
  assetId?: string;
  rollover?: { fileNamePattern?: string };
  expectedSchema?: { header?: string[] };
}

// ---------- 单元格规整 ----------

const MISSING_MARKER_RE = /^(?:—|――|–|-|－|N\/A|n\/a|NA|null|none|数据缺失|未取得|未获取|无法获取|暂无|暂缺|不适用|未知|无数据|无)(?:[（(].*)?$/;
const NUMBER_LABEL_RE = /涨跌幅|净流入|成交额|换手率|振幅|市值|涨幅|跌幅|价格|收盘|开盘|最高|最低|量比|占比|余额|点数/;
/** 文本单元格里的列表编号前缀（「1. 」「2、」「- 」），判断缺失标记时先剥掉。 */
const LIST_PREFIX_RE = /^\s*(?:\d+[.、)）]|[-*•])\s*/;
const FREQUENCY_LABELS: Record<string, string> = {
  trading_days: "交易日",
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
  monthly: "每月",
};

function normalizeWidth(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0xff10 && code <= 0xff19) out += String.fromCharCode(code - 0xfee0);
    else if (code === 0xff0e) out += ".";
    else if (code === 0xff0b) out += "+";
    else if (code === 0xff0d) out += "-";
    else if (code === 0xff05) out += "%";
    else if (code === 0xff0c) out += ",";
    else out += ch;
  }
  return out;
}

/** 表头归一：全角括号转半角、去空白，用作跨月对齐的列键。 */
function normalizeLabel(label: string): string {
  return label.replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, "").trim();
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const cell = value as { result?: unknown; richText?: Array<{ text: string }>; text?: unknown; error?: unknown };
    if ("result" in cell) return cellText(cell.result);
    if (Array.isArray(cell.richText)) return cell.richText.map((part) => part.text).join("").trim();
    if ("text" in cell) return cellText(cell.text);
    if ("error" in cell) return "";
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return String(value).trim();
}

function unitOf(normalizedLabel: string): string | null {
  const match = normalizedLabel.match(/\(([^()]+)\)/);
  return match ? match[1] : null;
}

function labelRole(label: string): ReviewColumnRole | "date" | "index" | "unused" | null {
  const normalized = normalizeLabel(label);
  if (!normalized) return null;
  if (/已删除|废弃|占位|弃用/.test(normalized)) return "unused";
  if (/日期/.test(normalized)) return "date";
  if (/代码|编码/.test(normalized)) return "code";
  if (/名称/.test(normalized)) return "dimension";
  if (/序号|编号/.test(normalized)) return "index";
  if (/(行业|概念|板块|品类|地区|地域|主题)$/.test(normalized)) return "dimension";
  if (unitOf(normalized) || NUMBER_LABEL_RE.test(normalized)) return "number";
  return "text";
}

function parseDateText(text: string): string | null {
  const match = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (!match) return null;
  const [, year, month, day] = match;
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function parseNumber(text: string): number | null {
  const normalized = normalizeWidth(text).replace(/[,，\s]/g, "");
  if (!/^[-+]?\d+(?:\.\d+)?(?:%|亿元|亿|万元|万|元)?$/.test(normalized)) return null;
  const value = Number(normalized.replace(/(?:%|亿元|亿|万元|万|元)$/, ""));
  return Number.isFinite(value) ? value : null;
}

/** 多行单元格逐行判断：全部是缺失标记才算缺失（「数据缺失\n数据缺失」）。 */
function isMissingMarker(text: string): boolean {
  const lines = text.split(/\r?\n/).map((line) => line.replace(LIST_PREFIX_RE, "").trim()).filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every((line) => MISSING_MARKER_RE.test(line));
}

function pushIssue(issues: ReviewQualityIssue[], kind: ReviewQualityIssueKind, column: string | null, samples: string | string[], count = 1): void {
  let issue = issues.find((item) => item.kind === kind && item.column === column);
  if (!issue) {
    issue = { kind, column, count: 0, samples: [] };
    issues.push(issue);
  }
  issue.count += count;
  for (const sample of Array.isArray(samples) ? samples : [samples]) {
    if (sample && issue.samples.length < 5 && !issue.samples.includes(sample)) issue.samples.push(sample);
  }
}

// ---------- 工作簿解析 ----------

interface HeaderCandidate {
  sheet: ExcelJS.Worksheet;
  headerRow: number;
  labels: string[];
  score: number;
}

/** 在各 sheet 前 30 行里找表头：必须同时有日期列和名称列，再按与任务契约表头的重合度、数值列数、数据行数打分。 */
function findHeader(workbook: ExcelJS.Workbook, expectedHeader: string[] | null): HeaderCandidate | null {
  let best: HeaderCandidate | null = null;
  const expected = new Set((expectedHeader ?? []).map(normalizeLabel).filter(Boolean));
  for (const sheet of workbook.worksheets) {
    const limit = Math.min(sheet.rowCount, 30);
    for (let rowNumber = 1; rowNumber <= limit; rowNumber += 1) {
      const labels: string[] = [];
      for (let column = 1; column <= sheet.columnCount; column += 1) labels.push(cellText(sheet.getRow(rowNumber).getCell(column).value));
      const roles = labels.map(labelRole);
      if (!roles.includes("date") || !roles.includes("dimension")) continue;
      let score = 4 + (sheet.rowCount - rowNumber) * 0.01 + labels.filter(Boolean).length * 0.1;
      for (let index = 0; index < labels.length; index += 1) {
        if (expected.has(normalizeLabel(labels[index]))) score += 3;
        else if (roles[index] === "number") score += 1;
      }
      if (!best || score > best.score) best = { sheet, headerRow: rowNumber, labels, score };
    }
  }
  return best;
}

/**
 * 定列并复核角色。名称列取带「名称」字样的那一个，其余名称样表头降为文本；
 * 表头像数值的列按单元格实况复核，多数单元格不是数字的降为文本。
 */
function resolveColumns(sheet: ExcelJS.Worksheet, headerRow: number, labels: string[]): ReviewColumn[] {
  const roles = labels.map(labelRole);
  const dimensionIndexes = roles.map((role, index) => (role === "dimension" ? index : -1)).filter((index) => index >= 0);
  const dimensionIndex = dimensionIndexes.find((index) => /名称/.test(labels[index])) ?? dimensionIndexes[0] ?? -1;
  const sampleLimit = Math.min(sheet.rowCount, headerRow + 400);
  const dateIndex = roles.indexOf("date");
  const build = (label: string, role: ReviewColumnRole, unit: string | null): ReviewColumn => ({ key: normalizeLabel(label), label: label.trim(), role, unit });

  return labels
    .map((label, index): ReviewColumn | null => {
      const role = roles[index];
      if (!normalizeLabel(label) || !role || role === "date" || role === "unused" || role === "index") return null;
      if (role === "dimension") return index === dimensionIndex ? build(label, "dimension", null) : build(label, "text", null);
      if (role === "number") {
        let samples = 0;
        let numeric = 0;
        for (let rowNumber = headerRow + 1; rowNumber <= sampleLimit; rowNumber += 1) {
          const row = sheet.getRow(rowNumber);
          // 只看日期落在日期列下的行：布局不一致的行这一列放的是别的内容，会污染判断。
          if (!parseDateText(cellText(row.getCell(dateIndex + 1).value))) continue;
          const text = cellText(row.getCell(index + 1).value);
          if (!text || isMissingMarker(text)) continue;
          samples += 1;
          if (parseNumber(text) !== null) numeric += 1;
        }
        return samples > 0 && numeric / samples < 0.5 ? build(label, "text", null) : build(label, "number", unitOf(normalizeLabel(label)));
      }
      return build(label, role, null);
    })
    .filter((column): column is ReviewColumn => column !== null);
}

export async function parseReviewWorkbook(
  bytes: Buffer,
  options: { fileName: string; expectedHeader?: string[] | null },
): Promise<ParsedSheet> {
  const workbook = new ExcelJS.Workbook();
  await (workbook.xlsx.load as unknown as (loaded: ArrayBuffer) => Promise<unknown>)(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  const header = findHeader(workbook, options.expectedHeader ?? null);
  if (!header) throw new Error("REVIEW_TABLE_HEADER_NOT_FOUND");
  const { sheet, headerRow, labels } = header;
  const columns = resolveColumns(sheet, headerRow, labels);
  const indexOf = (key: string) => labels.findIndex((label) => normalizeLabel(label) === key);
  const dateIndex = labels.findIndex((label) => labelRole(label) === "date");
  const dimensionColumn = columns.find((column) => column.role === "dimension");
  const dimensionIndex = dimensionColumn ? indexOf(dimensionColumn.key) : -1;
  const codeColumn = columns.find((column) => column.role === "code");
  const codeIndex = codeColumn ? indexOf(codeColumn.key) : -1;
  const numberColumns = columns.filter((column) => column.role === "number").map((column) => ({ column, index: indexOf(column.key) }));
  const textColumns = columns.filter((column) => column.role === "text").map((column) => ({ column, index: indexOf(column.key) }));
  const issues: ReviewQualityIssue[] = [];
  const rows: ParsedRow[] = [];
  let noteRows = 0;
  const skippedRowNumbers: number[] = [];

  for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const cells: string[] = [];
    let nonEmpty = 0;
    let firstText = "";
    let allSame = true;
    for (let column = 1; column <= labels.length; column += 1) {
      const text = cellText(row.getCell(column).value);
      cells.push(text);
      if (!text) continue;
      nonEmpty += 1;
      if (!firstText) firstText = text;
      else if (text !== firstText) allSame = false;
    }
    if (nonEmpty === 0) continue;

    let dateIndexInRow = -1;
    let date = "";
    for (let index = 0; index < cells.length; index += 1) {
      const parsed = parseDateText(cells[index]);
      if (parsed) {
        dateIndexInRow = index;
        date = parsed;
        break;
      }
    }
    // 合并的备注行 / 标题行：所有非空格是同一段文字。
    if (dateIndexInRow < 0) {
      if (nonEmpty === 1 || allSame) noteRows += 1;
      else skippedRowNumbers.push(rowNumber);
      continue;
    }

    const values: Record<string, number | null> = {};
    const texts: Record<string, string> = {};
    const flags: RowFlag[] = [];
    const source = { fileName: options.fileName, sheet: sheet.name, row: rowNumber };

    if (dateIndexInRow === dateIndex) {
      const name = dimensionIndex >= 0 ? cells[dimensionIndex]?.trim() ?? "" : "";
      if (!name) {
        skippedRowNumbers.push(rowNumber);
        continue;
      }
      for (const { column, index } of numberColumns) {
        const text = cells[index] ?? "";
        if (!text || isMissingMarker(text)) {
          values[column.key] = null;
          if (text) pushIssue(issues, "missing_values", column.label, date);
          continue;
        }
        const value = parseNumber(text);
        if (value === null) {
          values[column.key] = null;
          flags.push("unparsed_number");
          pushIssue(issues, "unparsed_number", column.label, date);
        } else {
          values[column.key] = value;
        }
      }
      for (const { column, index } of textColumns) {
        const text = cells[index] ?? "";
        texts[column.key] = isMissingMarker(text) ? "" : text;
      }
      rows.push({ date, name, code: codeIndex >= 0 ? cells[codeIndex] || null : null, values, texts, flags, raw: null, aligned: true, source });
      continue;
    }

    // 布局与表头不一致：只还原能由内容唯一确定的字段，其余留空。
    let nameIndex = -1;
    for (let index = dateIndexInRow + 1; index < cells.length; index += 1) {
      const text = cells[index];
      if (!text || parseNumber(text) !== null || parseDateText(text) || isMissingMarker(text)) continue;
      if (text.length > 30 || /[\r\n]/.test(text) || LIST_PREFIX_RE.test(text)) continue;
      nameIndex = index;
      break;
    }
    if (nameIndex < 0) {
      skippedRowNumbers.push(rowNumber);
      continue;
    }
    const firstNumber = numberColumns[0];
    if (firstNumber) {
      for (let index = nameIndex + 1; index < cells.length; index += 1) {
        const text = cells[index];
        if (!text || isMissingMarker(text)) continue;
        const value = parseNumber(text);
        if (value === null) break;
        if (Math.abs(value) <= 30) values[firstNumber.column.key] = value;
        break;
      }
    }
    for (const { column } of numberColumns) if (!(column.key in values)) values[column.key] = null;
    flags.push("layout_mismatch");
    pushIssue(issues, "layout_mismatch", null, date);
    const raw: string[] = [];
    for (const text of cells) if (text && raw[raw.length - 1] !== text) raw.push(text);
    rows.push({ date, name: cells[nameIndex].trim(), code: null, values, texts, flags, raw, aligned: false, source });
  }

  if (skippedRowNumbers.length > 0) {
    pushIssue(issues, "skipped_rows", null, skippedRowNumbers.slice(0, 5).map((rowNumber) => `第 ${rowNumber} 行`), skippedRowNumbers.length);
  }
  return { sheet: sheet.name, headerRow, columns, rows, noteRows, issues };
}

// ---------- 发现与合并 ----------

function monthKeyOf(fileName: string): string | null {
  const match = fileName.match(/(\d{4})年(\d{1,2})月/);
  return match ? `${match[1]}-${match[2].padStart(2, "0")}` : null;
}

function listTaskRows(scope: ReviewScope): TaskRow[] {
  return sqlite
    .prepare(
      `SELECT t.task_id, t.status, r.name, r.schedule_json, r.output_json
       FROM automation_tasks t
       LEFT JOIN automation_task_revisions r ON r.revision_id = t.current_revision_id
       WHERE t.user_id = ? AND t.project_id = ? AND t.instance_id = ?
       ORDER BY t.created_at ASC`,
    )
    .all(scope.userId, scope.projectId, scope.instanceId) as TaskRow[];
}

function outputOf(row: TaskRow): TaskOutput | null {
  if (!row.output_json) return null;
  try {
    return JSON.parse(row.output_json) as TaskOutput;
  } catch {
    return null;
  }
}

function scheduleLabel(scheduleJson: string | null): string | null {
  if (!scheduleJson) return null;
  try {
    const schedule = JSON.parse(scheduleJson) as { frequency?: string; time?: string };
    const frequency = FREQUENCY_LABELS[schedule.frequency ?? ""] ?? schedule.frequency ?? "";
    return `${frequency} ${schedule.time ?? ""}`.trim() || null;
  } catch {
    return null;
  }
}

/** 可出图的复盘表任务：update 模式且绑定了目标资产。 */
function reviewTaskOf(row: TaskRow): Table["task"] | null {
  const output = outputOf(row);
  if (output?.mode !== "update" || !output.assetId) return null;
  return {
    taskId: row.task_id,
    name: row.name || row.task_id,
    status: row.status,
    schedule: scheduleLabel(row.schedule_json),
    fileNamePattern: output.rollover?.fileNamePattern ?? null,
  };
}

interface WorkbookRef {
  assetId: string;
  monthKey: string | null;
  createdAt: string;
}

interface AssetRow {
  asset_id: string;
  created_at: string;
  file_name: string | null;
}

function assetRowToRef(row: AssetRow): WorkbookRef {
  return { assetId: row.asset_id, monthKey: row.file_name ? monthKeyOf(row.file_name) : null, createdAt: row.created_at };
}

/** 任务的全部月度工作簿（资产版本带 task_id 的）加上当前绑定的目标资产，按文件月份排序。 */
function listTaskWorkbooks(scope: ReviewScope, taskId: string, boundAssetId: string | null): WorkbookRef[] {
  const byAsset = new Map<string, WorkbookRef>();
  const versioned = sqlite
    .prepare(
      `SELECT DISTINCT a.asset_id, a.created_at,
              (SELECT v2.file_name FROM user_asset_versions v2 WHERE v2.version_id = a.current_version_id) AS file_name
       FROM user_assets a
       JOIN user_asset_versions v ON v.asset_id = a.asset_id
       WHERE v.task_id = ? AND a.user_id = ? AND a.project_id = ? AND a.instance_id = ? AND a.status = 'active'`,
    )
    .all(taskId, scope.userId, scope.projectId, scope.instanceId) as AssetRow[];
  for (const row of versioned) byAsset.set(row.asset_id, assetRowToRef(row));
  if (boundAssetId && !byAsset.has(boundAssetId)) {
    const bound = sqlite
      .prepare(
        `SELECT a.asset_id, a.created_at,
                (SELECT v2.file_name FROM user_asset_versions v2 WHERE v2.version_id = a.current_version_id) AS file_name
         FROM user_assets a
         WHERE a.asset_id = ? AND a.user_id = ? AND a.project_id = ? AND a.instance_id = ? AND a.status = 'active'`,
      )
      .get(boundAssetId, scope.userId, scope.projectId, scope.instanceId) as AssetRow | undefined;
    if (bound) byAsset.set(bound.asset_id, assetRowToRef(bound));
  }
  return [...byAsset.values()].sort((left, right) => {
    if (left.monthKey && right.monthKey) return left.monthKey.localeCompare(right.monthKey) || left.createdAt.localeCompare(right.createdAt);
    if (left.monthKey) return -1;
    if (right.monthKey) return 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

const parsedCache = new Map<string, ParsedWorkbook>();
const PARSED_CACHE_MAX = 16;

/** 资产版本不可变，所以解析结果按 versionId 缓存；任务追加行即产生新版本，缓存自然失效。 */
async function loadWorkbook(scope: ReviewScope, ref: WorkbookRef, expectedHeader: string[] | null): Promise<LoadedWorkbook> {
  const asset = await getUserAsset({ ...scope, assetId: ref.assetId });
  if (!asset?.currentVersion) return { ...ref, versionId: null, fileName: null, parsed: { error: "工作簿不存在或没有当前版本" } };
  const version = asset.currentVersion;
  const base = { assetId: ref.assetId, monthKey: ref.monthKey, versionId: version.versionId, fileName: version.fileName };
  if (version.format !== "xlsx") return { ...base, parsed: { error: "不是 xlsx 工作簿" } };
  const cached = parsedCache.get(version.versionId);
  if (cached) return { ...base, parsed: cached };
  try {
    const { bytes } = await readCurrentUserAsset({ ...scope, assetId: ref.assetId });
    const parsed = await parseReviewWorkbook(bytes, { fileName: version.fileName, expectedHeader });
    const entry: ParsedWorkbook = { ...parsed, versionId: version.versionId, fileName: version.fileName };
    if (parsedCache.size >= PARSED_CACHE_MAX) {
      const oldest = parsedCache.keys().next().value;
      if (oldest) parsedCache.delete(oldest);
    }
    parsedCache.set(version.versionId, entry);
    return { ...base, parsed: entry };
  } catch (error) {
    return { ...base, parsed: { error: error instanceof Error ? error.message : String(error) } };
  }
}

type Candidate = ParsedRow & { workbookIndex: number; monthKey: string | null };

export type { ParsedSheet, ParsedWorkbook };

/** 把各月工作簿的解析结果合成一张表：列取并集、名称归并、跨月去重、汇总质量问题。 */
export function mergeReviewWorkbooks(task: Table["task"], loaded: Array<{ assetId: string; monthKey: string | null; parsed: ParsedSheet | { error: string } }>): Table {
  const workbooks: ReviewWorkbookInfo[] = [];
  const quality: ReviewQuality = { totalRows: 0, flaggedRows: 0, noteRows: 0, issues: [], duplicatesRemoved: [], mergedNames: [] };
  const issues = quality.issues;
  const columns = new Map<string, ReviewColumn & { order: number }>();
  const rolesSeen = new Map<string, ReviewColumnRole[]>();
  const candidates: Candidate[] = [];

  loaded.forEach((entry, workbookIndex) => {
    if ("error" in entry.parsed) {
      const failed = entry as LoadedWorkbook;
      workbooks.push({ assetId: entry.assetId, versionId: failed.versionId ?? null, fileName: failed.fileName ?? null, sheet: null, headerRow: null, rows: 0, error: entry.parsed.error });
      pushIssue(issues, "parse_failed", null, failed.fileName ?? entry.assetId);
      return;
    }
    const sheet = entry.parsed as ParsedWorkbook;
    workbooks.push({ assetId: entry.assetId, versionId: sheet.versionId ?? null, fileName: sheet.fileName ?? entry.assetId, sheet: sheet.sheet, headerRow: sheet.headerRow, rows: sheet.rows.length, error: null });
    quality.noteRows += sheet.noteRows;
    for (const column of sheet.columns) {
      if (!columns.has(column.key)) columns.set(column.key, { ...column, order: columns.size });
      rolesSeen.set(column.key, [...(rolesSeen.get(column.key) ?? []), column.role]);
    }
    for (const issue of sheet.issues) pushIssue(issues, issue.kind, issue.column, issue.samples, issue.count);
    for (const row of sheet.rows) {
      // 复制一份再合并，缓存里的解析结果保持原样。
      candidates.push({ ...row, values: { ...row.values }, texts: { ...row.texts }, flags: [...row.flags], workbookIndex, monthKey: entry.monthKey });
    }
  });

  // 同一列表头在不同月份角色不一致时按文本处理：宁可不出图，不混入口径。
  for (const [key, roles] of rolesSeen) {
    if (roles.length > 1 && roles.some((role) => role !== roles[0])) {
      const column = columns.get(key);
      if (column) {
        column.role = "text";
        column.unit = null;
        pushIssue(issues, "role_conflict", column.label, key);
      }
    }
  }

  // 截断的行业名归并：只出现在布局不一致行里的短名，若是唯一一个完整名的前缀，并入该名。
  const alignedNames = new Set(candidates.filter((row) => row.aligned).map((row) => row.name));
  const rename = new Map<string, string>();
  for (const name of new Set(candidates.filter((row) => !row.aligned).map((row) => row.name))) {
    if (alignedNames.has(name)) continue;
    const matches = [...alignedNames].filter((full) => full.length > name.length && full.startsWith(name));
    if (matches.length === 1) {
      rename.set(name, matches[0]);
      quality.mergedNames.push({ from: name, to: matches[0] });
    }
  }
  for (const row of candidates) {
    const merged = rename.get(row.name);
    if (merged) row.name = merged;
  }

  // 跨月去重：同一天同一行业只留一行——先看文件月份与日期是否一致，再看布局是否一致，最后取靠后的工作簿。
  const bestByKey = new Map<string, { row: Candidate; score: number }>();
  for (const row of candidates) {
    const key = `${row.date}|${row.name}`;
    const score = (row.monthKey === row.date.slice(0, 7) ? 2 : 0) + (row.aligned ? 1 : 0) + row.workbookIndex * 0.01;
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, { row, score });
      continue;
    }
    const dropped = score > existing.score ? existing.row : row;
    quality.duplicatesRemoved.push({ date: dropped.date, name: dropped.name });
    if (score > existing.score) bestByKey.set(key, { row, score });
  }
  const rows = [...bestByKey.values()].map((entry) => entry.row).sort((left, right) =>
    left.date.localeCompare(right.date) || left.workbookIndex - right.workbookIndex || left.source.row - right.source.row,
  );

  // 数值列在前、文本列在后，各组内按首次出现的表头顺序。
  const ordered = [...columns.values()].sort((left, right) => left.order - right.order);
  const tableColumns: ReviewColumn[] = [
    ...ordered.filter((column) => column.role === "number"),
    ...ordered.filter((column) => column.role === "text"),
  ].map(({ order: _order, ...column }) => column);
  for (const row of rows) {
    for (const column of tableColumns) {
      if (column.role === "number" && !(column.key in row.values)) row.values[column.key] = null;
      if (column.role === "text" && !(column.key in row.texts)) row.texts[column.key] = "";
    }
  }

  quality.totalRows = rows.length;
  quality.flaggedRows = rows.filter((row) => row.flags.length > 0).length;
  issues.sort((left, right) => right.count - left.count);
  return { task, workbooks, columns: tableColumns, rows, dates: [...new Set(rows.map((row) => row.date))].sort(), quality };
}

async function loadTable(scope: ReviewScope, taskId: string): Promise<Table | null> {
  const row = listTaskRows(scope).find((item) => item.task_id === taskId);
  if (!row) return null;
  const task = reviewTaskOf(row);
  if (!task) return null;
  const output = outputOf(row);
  const expectedHeader = output?.expectedSchema?.header ?? null;
  const loaded: LoadedWorkbook[] = [];
  for (const ref of listTaskWorkbooks(scope, taskId, output?.assetId ?? null)) {
    loaded.push(await loadWorkbook(scope, ref, expectedHeader));
  }
  return mergeReviewWorkbooks(task, loaded);
}

function toSummary(table: Table): ReviewTableSummary {
  return { task: table.task, workbooks: table.workbooks, columns: table.columns, dates: table.dates, quality: table.quality };
}

function toRowSummary(row: ParsedRow): ReviewRowSummary {
  return { date: row.date, name: row.name, code: row.code, values: { ...row.values }, flags: [...row.flags] };
}

function normalizeDateArg(value: string | undefined): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

/** 当前用户全部可出图的复盘表（不含行数据）。 */
export async function listReviewTables(scope: ReviewScope): Promise<ReviewTableSummary[]> {
  const tables: ReviewTableSummary[] = [];
  for (const row of listTaskRows(scope)) {
    if (!reviewTaskOf(row)) continue;
    const table = await loadTable(scope, row.task_id);
    if (table) tables.push(toSummary(table));
  }
  return tables;
}

export async function getReviewTableSummary(scope: ReviewScope, taskId: string): Promise<ReviewTableSummary | null> {
  const table = await loadTable(scope, taskId);
  return table ? toSummary(table) : null;
}

/** 指定日期范围内的行（不含文本列）；未给范围时取最近 REVIEW_TABLE_DEFAULT_DAYS 个交易日。 */
export async function getReviewTableRows(scope: ReviewScope, taskId: string, range: { from?: string; to?: string } = {}): Promise<ReviewTableSlice | null> {
  const table = await loadTable(scope, taskId);
  if (!table) return null;
  const dates = table.dates;
  if (dates.length === 0) return { from: normalizeDateArg(range.from) ?? "", to: normalizeDateArg(range.to) ?? "", dates: [], rows: [], truncated: false };
  const to = normalizeDateArg(range.to) ?? dates[dates.length - 1];
  const from = normalizeDateArg(range.from) ?? dates[Math.max(0, dates.length - REVIEW_TABLE_DEFAULT_DAYS)];
  const rows = table.rows.filter((row) => row.date >= from && row.date <= to).map(toRowSummary);
  return {
    from,
    to,
    dates: dates.filter((date) => date >= from && date <= to),
    rows: rows.slice(0, REVIEW_TABLE_MAX_ROWS),
    truncated: rows.length > REVIEW_TABLE_MAX_ROWS,
  };
}

/** 单行完整内容（文本列 + 原始单元格），供下钻查看。 */
export async function getReviewRowDetail(scope: ReviewScope, taskId: string, date: string, name: string): Promise<ReviewRowDetail | null> {
  const table = await loadTable(scope, taskId);
  if (!table) return null;
  const row = table.rows.find((item) => item.date === date && item.name === name);
  if (!row) return null;
  const texts: Record<string, string> = {};
  for (const column of table.columns) if (column.role === "text") texts[column.key] = row.texts[column.key] ?? "";
  return { ...toRowSummary(row), texts, raw: row.raw, source: row.source };
}
