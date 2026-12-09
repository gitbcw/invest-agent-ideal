import { parsePercent, SCREEN_COLUMNS, screenColumnIndex } from "@/lib/screen-scheme";
import type { WorkbookPreviewData } from "@/lib/workbook-preview";

/**
 * 候选表的读取（T-836）：助手生成的 xlsx 结构不稳定——表头上面可能多一行标题，
 * 无候选时会把备注写进数据行。这里把表头识别和「候选 / 备注」的区分收拢在一处，页面只消费结果。
 */
export type ScreenTable = { header: string[]; rows: string[][] };
export interface ScreenCandidate {
  code: string; name: string; industry: string; price: string; change: number | null; rules: string; verdict: string; next: string;
}

/** 候选行的代码列必须是 6 位数字；其余非空行是助手写进表格的备注，不算候选。 */
const CANDIDATE_CODE = /^\D*\d{6}\D*$/;
/** 表头最多往下找几行：助手有时在第 1 行放一行标题。 */
const HEADER_SCAN_ROWS = 5;
const HEADER_MIN_MATCHES = 3;

function rowCells(row: WorkbookPreviewData["sheets"][number]["rows"][number], columnCount: number): string[] {
  const cells: string[] = [];
  // 工作簿单元格的 column 从 1 开始。
  for (const cell of row.cells) cells[cell.column - 1] = cell.text;
  return Array.from({ length: columnCount }, (_, index) => cells[index] ?? "");
}

/** 工作簿第一张表读成「表头 + 数据行」，最多 200 行数据。表头取前几行里与约定列名匹配最多的一行，都不匹配时按第一行。 */
export function sheetToScreenTable(workbook: WorkbookPreviewData | null): ScreenTable | null {
  const sheet = workbook?.sheets[0];
  if (!sheet) return null;
  const grid = sheet.rows.slice(0, 201).map((row) => rowCells(row, sheet.columnCount));
  if (!grid.length) return null;
  let headerIndex = 0;
  let best = 0;
  grid.slice(0, HEADER_SCAN_ROWS).forEach((row, index) => {
    const matches = SCREEN_COLUMNS.filter((name) => screenColumnIndex(row, name, -1) >= 0).length;
    if (matches > best) { best = matches; headerIndex = index; }
  });
  if (best < HEADER_MIN_MATCHES) headerIndex = 0;
  const header = grid[headerIndex];
  if (!header) return null;
  return { header, rows: grid.slice(headerIndex + 1) };
}

/** 按表头把候选表读成结构化候选；表头对不上时按固定列顺序。备注行里相同的单元格只留一个。 */
export function splitScreenTable(table: ScreenTable | null): { candidates: ScreenCandidate[]; notes: string[] } {
  if (!table) return { candidates: [], notes: [] };
  const index = SCREEN_COLUMNS.map((name, fallback) => screenColumnIndex(table.header, name, fallback));
  const rows = table.rows.filter((row) => row.some((cell) => cell.trim()));
  // index 与 SCREEN_COLUMNS 同序；取不到列或单元格为空都读成空串。
  const cell = (row: string[], column: number): string => {
    const at = index[column];
    return at === undefined ? "" : row[at] ?? "";
  };
  const isCandidate = (row: string[]) => CANDIDATE_CODE.test(cell(row, 0));
  const candidates = rows.filter(isCandidate).map((row) => ({
    code: cell(row, 0),
    name: cell(row, 1),
    industry: cell(row, 2),
    price: cell(row, 3),
    change: parsePercent(cell(row, 4)),
    rules: cell(row, 5),
    verdict: cell(row, 6),
    next: cell(row, 7),
  }));
  const notes = rows.filter((row) => !isCandidate(row)).map((row) => Array.from(new Set(row.map((cell) => cell.trim()).filter(Boolean))).join(" ｜ "));
  return { candidates, notes };
}
