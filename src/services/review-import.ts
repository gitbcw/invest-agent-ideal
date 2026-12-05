/**
 * 把 mg 的行业复盘工作簿（按月 xlsx，16 列）转换成「行业复盘」方法的契约与结果（T-837）。
 * 只读工作簿，不改任何文件；原文件是用户资产，导入不替代它。
 *
 * 解析原则与读模型一致：解析不了的数字存 null，不猜。工作簿里没有的信息
 * （结论、验证状态的判定）不补造：条目状态留空，页面显示为未跟踪。
 */
import type ExcelJS from "exceljs";
import type { ReviewMethodContract, ReviewResultEntry } from "./review-contract.js";

/** 导入产物的行是「按列名的原始形状」——与 review.result.save 的入参同一形状，保存时再过契约校验。 */
type RawRow = Record<string, unknown>;
export interface ImportedReviewItemInput { itemId: string; rows?: RawRow[]; entries?: ReviewResultEntry[]; text?: string | null }

export const MG_INDUSTRY_REVIEW_CONTRACT: ReviewMethodContract = {
  schemaVersion: 1,
  name: "行业复盘",
  scope: "每个交易日收盘后，取当日涨幅前 10 个行业；行业名称用数据源的完整名，申万一级或二级粒度均可，同一交易日内保持一致。",
  schedule: { frequency: "trading_days", time: "19:30" },
  items: [
    {
      itemId: "industries", question: "当日上榜的每个行业一行，填核心数据、趋势判断与主要原因", shape: "table",
      table: {
        entityKey: ["industry"], dateKey: "date", parent: null,
        columns: [
          { key: "industry", label: "行业", type: "text", unit: null },
          { key: "date", label: "日期", type: "text", unit: null },
          { key: "code", label: "行业代码", type: "text", unit: null },
          { key: "change", label: "当日涨跌幅", type: "number", unit: "%" },
          { key: "net_inflow", label: "主力净流入", type: "number", unit: "亿元" },
          { key: "net_inflow_5d", label: "5日主力净流入", type: "number", unit: "亿元" },
          { key: "turnover", label: "成交额", type: "number", unit: "亿元" },
          { key: "breadth", label: "涨跌家数", type: "text", unit: null },
          { key: "judgment", label: "趋势判断", type: "text", unit: null },
          { key: "reason", label: "主要原因", type: "text", unit: null },
          { key: "source", label: "来源与时间", type: "text", unit: null },
        ],
      },
      entries: null, conclusion: false, display: { component: "table" },
    },
    {
      itemId: "limit_up_companies", question: "每个上榜行业的涨停公司；多家时每个公司一行，与其主力净流入一一对应；无涨停记「无涨停」", shape: "table",
      table: {
        entityKey: ["industry", "company"], dateKey: "date", parent: "industries",
        columns: [
          { key: "industry", label: "行业", type: "text", unit: null },
          { key: "company", label: "公司", type: "text", unit: null },
          { key: "date", label: "日期", type: "text", unit: null },
          { key: "net_inflow", label: "公司主力净流入", type: "number", unit: "亿元" },
        ],
      },
      entries: null, conclusion: false, display: { component: "table" },
    },
    {
      itemId: "strong_inflow_companies", question: "每个上榜行业资金流入较强的公司", shape: "entries",
      table: null,
      entries: { fields: ["行业", "公司"], statuses: null, hit: null, miss: null, verify: null, attachTo: "industries" },
      conclusion: false, display: { component: "list" },
    },
    {
      itemId: "risks", question: "每个上榜行业的验证条件与风险：写下什么情况算成立、什么情况算失效，在之后的交易日复盘里回判", shape: "entries",
      table: null,
      entries: {
        fields: ["行业", "条件"],
        statuses: ["待验证", "已验证", "证伪", "已过期"],
        hit: "已验证", miss: "证伪",
        verify: { when: "之后的每个交易日复盘", by: "对照当日行情与资金数据，判断条件成立（已验证）还是失效（证伪）；超过 10 个交易日仍无法判定的记已过期" },
        attachTo: "industries",
      },
      conclusion: false, display: { component: "status_list" },
    },
    {
      itemId: "summary", question: "当日复盘主线，一段话；结尾写明当前行动状态（准备行动 / 继续观察 / 暂不处理）及触发条件与失效条件", shape: "text",
      table: null, entries: null, conclusion: true, display: { component: "text" },
    },
  ],
  unknowns: [],
};

/** 表头文字 → 列 key。工作簿历史上改过表头（已删除列、领涨公司等），按前缀匹配。 */
const HEADER_KEYS: Array<[RegExp, string]> = [
  [/^复盘日期/, "date"], [/^行业代码/, "code"], [/^行业名称/, "industry"], [/^当日涨跌幅/, "change"],
  [/^主力净流入/, "net_inflow"], [/^5日主力净流入/, "net_inflow_5d"], [/^成交额/, "turnover"], [/^涨跌家数/, "breadth"],
  [/^涨停公司/, "limit_up"], [/^资金流入较强公司|^资金流入最强公司/, "strong"], [/^公司主力净流入/, "company_inflow"],
  [/^趋势判断/, "judgment"], [/^主要原因/, "reason"], [/^验证条件/, "risk"], [/^来源与时间/, "source"],
];

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "string") return String(value).trim();
  const rich = value as { richText?: Array<{ text: string }>; result?: unknown; text?: string; hyperlink?: string };
  if (Array.isArray(rich.richText)) return rich.richText.map((part) => part.text).join("").trim();
  if (rich.result !== undefined) return cellText(rich.result);
  if (typeof rich.text === "string") return rich.text.trim();
  if (typeof rich.hyperlink === "string") return rich.hyperlink.trim();
  return "";
}

function toNumber(text: string): number | null {
  if (!text) return null;
  const cleaned = text.replace(/[,，\s]/g, "").replace(/(亿元|亿|万元|万|%|％)$/, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

const pad = (value: number) => String(value).padStart(2, "0");

function toIsoDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  const text = cellText(value);
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  return match ? `${match[1]}-${pad(Number(match[2]))}-${pad(Number(match[3]))}` : null;
}

/** 名称列表里不算公司的写法：「无涨停」「不适用」「数据缺失」，以及「—」「-」「N/A」这类占位符。 */
const NOT_A_COMPANY = /^(无涨停|不适用|数据缺失|未取得|未披露|未跟踪|无$|[—–-]+|N\/?A)/i;

/** 「1.华数传媒\n2.天威视讯」或「国新能源（燃气Ⅱ）\n广西能源」→ 名称列表。 */
function parseList(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.replace(/^\s*\d+\s*[.、．)]\s*/, "").replace(/[（(][^）)]*[）)]/g, "").trim()).filter((line) => line && !NOT_A_COMPANY.test(line));
}

/** 「1. 0.31\n2. 0.14」「1.2.71」「2.47」→ 数值列表；解析不了的位是 null。 */
function parseNumbers(text: string): Array<number | null> {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length <= 1 && text && !/数据缺失|不适用|未取得/.test(text)) return [toNumber(lines[0] ?? "")];
  return lines.map((line) => {
    const cleaned = line.replace(/^\s*\d+\s*[.、．)]\s*/, "");
    const match = /^(-?\d+(?:\.\d+)?)$/.exec(cleaned);
    return match ? Number(match[1]) : null;
  });
}

interface Bucket {
  rows: RawRow[]; companies: RawRow[]; strong: ReviewResultEntry[]; risks: ReviewResultEntry[]; notes: Set<string>;
}

/** 布局与表头不一致的行里找回行业名称：取第一格简短的中文文本。找不到返回空串。 */
function recoverIndustryName(row: ExcelJS.Row): string {
  let found = "";
  row.eachCell((cell) => {
    if (found) return;
    const text = cellText(cell.value);
    if (/[\u4e00-\u9fa5]/.test(text) && text.length <= 12 && !/[，；。：、（）()\d]/.test(text)) found = text;
  });
  return found;
}

export interface ImportedReviewPeriod {
  periodKey: string;
  items: ImportedReviewItemInput[];
  /** 解析时丢弃或留空的地方，给导入报告用。 */
  notes: string[];
}

/** 表头行号从 1 开始计；历史工作簿的表头有的在第 1 行、有的在第 2 行（第 1 行是标题）。 */
function findHeaderRow(worksheet: ExcelJS.Worksheet): number | null {
  for (let rowNumber = 1; rowNumber <= Math.min(5, worksheet.rowCount); rowNumber += 1) {
    const labels: string[] = [];
    worksheet.getRow(rowNumber).eachCell((cell) => { labels.push(cellText(cell.value)); });
    if (labels.some((label) => /^行业名称/.test(label)) && labels.some((label) => /^复盘日期/.test(label))) return rowNumber;
  }
  return null;
}

/** 一张行业复盘工作表 → 按交易日分组的结果；不是行业复盘表的工作表返回空数组。 */
export function parseIndustryReviewSheet(worksheet: ExcelJS.Worksheet, sheetName: string): ImportedReviewPeriod[] {
  const headerRowNumber = findHeaderRow(worksheet);
  if (headerRowNumber === null) return [];
  const keys = new Map<number, string>();
  worksheet.getRow(headerRowNumber).eachCell((cell, columnNumber) => {
    const label = cellText(cell.value);
    const hit = HEADER_KEYS.find(([pattern]) => pattern.test(label));
    if (hit) keys.set(columnNumber, hit[1]);
  });
  const columnOf = (key: string) => [...keys.entries()].find(([, columnKey]) => columnKey === key)?.[0];
  const read = (row: ExcelJS.Row, key: string) => {
    const columnNumber = columnOf(key);
    return columnNumber === undefined ? "" : cellText(row.getCell(columnNumber).value);
  };
  const byDate = new Map<string, Bucket>();
  const notes = new Set<string>();
  for (let rowNumber = headerRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    let industry = read(row, "industry");
    // 历史工作簿里有些日的列顺序与表头不同（行业名称那格是数字）。与读模型口径一致：
    // 这种行只还原日期与行业名称，其余留空并标注，不按表头去猜每格的含义。
    const layoutMismatched = !/[\u4e00-\u9fa5]/.test(industry);
    if (layoutMismatched) industry = recoverIndustryName(row);
    const date = toIsoDate(columnOf("date") === undefined ? null : row.getCell(columnOf("date")!).value);
    if (!industry || !date) {
      if (row.hasValues) notes.add(`第 ${rowNumber} 行没有行业名称或日期，已跳过`);
      continue;
    }
    if (!byDate.has(date)) byDate.set(date, { rows: [], companies: [], strong: [], risks: [], notes: new Set() });
    const bucket = byDate.get(date)!;
    const numbers = layoutMismatched
      ? { change: null, net_inflow: null, net_inflow_5d: null, turnover: null }
      : { change: toNumber(read(row, "change")), net_inflow: toNumber(read(row, "net_inflow")), net_inflow_5d: toNumber(read(row, "net_inflow_5d")), turnover: toNumber(read(row, "turnover")) };
    if (layoutMismatched) {
      bucket.notes.add(`「${industry}」这一行的列顺序与表头不一致，只还原了日期与行业名称`);
    } else {
      for (const [key, label] of [["change", "当日涨跌幅"], ["net_inflow", "主力净流入"], ["net_inflow_5d", "5日主力净流入"], ["turnover", "成交额"]] as const) {
        if (numbers[key] === null && read(row, key)) bucket.notes.add(`「${industry}」的${label}不是数字，已留空`);
      }
    }
    bucket.rows.push({
      industry, date,
      ...numbers,
      ...(layoutMismatched
        ? { judgment: "这一行的列顺序与工作簿表头不一致，只还原了日期与行业名称。" }
        : { code: read(row, "code"), breadth: read(row, "breadth"), judgment: read(row, "judgment"), reason: read(row, "reason"), source: read(row, "source") }),
    });
    if (layoutMismatched) continue;
    const companies = parseList(read(row, "limit_up"));
    const inflows = parseNumbers(read(row, "company_inflow"));
    companies.forEach((company, index) => {
      bucket.companies.push({ industry, company, date, net_inflow: inflows[index] ?? null });
    });
    if (companies.length > 0 && inflows.filter((value) => value !== null).length !== companies.length) {
      bucket.notes.add(`「${industry}」的涨停公司 ${companies.length} 家，公司主力净流入只对上 ${inflows.filter((value) => value !== null).length} 个`);
    }
    for (const company of parseList(read(row, "strong"))) bucket.strong.push({ id: `${date}|${industry}|${company.slice(0, 40)}`, fields: { 行业: industry, 公司: company }, status: null, date, verifiedAt: null, note: null });
    const risk = read(row, "risk");
    if (risk) bucket.risks.push({ id: `${date}|${industry}`, fields: { 行业: industry, 条件: risk }, status: null, date, verifiedAt: null, note: "由工作簿导入，未经过回判" });
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([periodKey, bucket]) => ({
    periodKey,
    items: [
      { itemId: "industries", rows: bucket.rows, entries: [], text: null },
      { itemId: "limit_up_companies", rows: bucket.companies, entries: [], text: null },
      { itemId: "strong_inflow_companies", rows: [], entries: bucket.strong, text: null },
      { itemId: "risks", rows: [], entries: bucket.risks, text: null },
      { itemId: "summary", rows: [], entries: [], text: null },
    ],
    notes: [...notes, ...bucket.notes],
  }));
}
