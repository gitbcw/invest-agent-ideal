import type {
  ReviewColumn,
  ReviewRowDetail,
  ReviewRowSummary,
  ReviewTableSlice,
  ReviewTableSummary,
} from "@/lib/protocol";

/**
 * 复盘页的模拟数据（dev:mock 与浏览器验收用）。列集照生产行业复盘的形态，
 * 数值由确定性伪随机生成，不是真实行情。
 */

const TASK_ID = "mock-review-industry";
const NAMES = ["半导体", "通信设备", "石油石化", "公用事业", "煤炭", "银行", "医药生物", "汽车", "电力设备", "国防军工", "食品饮料", "房地产"];
const TEXT_COLUMNS = ["涨跌家数", "涨停公司", "资金流入较强公司", "趋势判断", "主要原因", "验证条件/风险", "来源与时间"];

export const MOCK_REVIEW_COLUMNS: ReviewColumn[] = [
  { key: "当日涨跌幅(%)", label: "当日涨跌幅(%)", role: "number", unit: "%" },
  { key: "主力净流入(亿元)", label: "主力净流入(亿元)", role: "number", unit: "亿元" },
  { key: "5日主力净流入(亿元)", label: "5日主力净流入(亿元)", role: "number", unit: "亿元" },
  { key: "成交额(亿元)", label: "成交额(亿元)", role: "number", unit: "亿元" },
  ...TEXT_COLUMNS.map((label) => ({ key: label, label, role: "text" as const, unit: null })),
];

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** 最近 45 个工作日，截止 2026-11-27（周五）。 */
function mockDates(): string[] {
  const dates: string[] = [];
  const cursor = new Date(Date.UTC(2026, 10, 27));
  while (dates.length < 45) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return dates.reverse();
}

function buildRows(): ReviewRowSummary[] {
  const rows: ReviewRowSummary[] = [];
  mockDates().forEach((date, dateIndex) => {
    const random = seeded(dateIndex * 7919 + 17);
    const count = 8 + Math.floor(random() * 5);
    NAMES.slice(0, count).forEach((name, nameIndex) => {
      const flagged = dateIndex % 11 === 5 && nameIndex < 2;
      const change = Number(((random() - 0.45) * 6).toFixed(2));
      const flow = Number(((random() - 0.4) * 40).toFixed(2));
      rows.push({
        date,
        name,
        code: `pt0180${String(nameIndex).padStart(4, "0")}`,
        values: flagged
          ? { "当日涨跌幅(%)": change, "主力净流入(亿元)": null, "5日主力净流入(亿元)": null, "成交额(亿元)": null }
          : {
            "当日涨跌幅(%)": change,
            "主力净流入(亿元)": flow,
            "5日主力净流入(亿元)": Number((flow * 1.8 + (random() - 0.5) * 20).toFixed(2)),
            "成交额(亿元)": Number((120 + random() * 900).toFixed(2)),
          },
        flags: flagged ? ["layout_mismatch"] : [],
      });
    });
  });
  return rows;
}

const ROWS = buildRows();
const DATES = [...new Set(ROWS.map((row) => row.date))].sort();
const FLAGGED_DATES = [...new Set(ROWS.filter((row) => row.flags.length > 0).map((row) => row.date))].sort();

export function buildMockReviewTables(): ReviewTableSummary[] {
  const flaggedRows = ROWS.filter((row) => row.flags.length > 0).length;
  return [
    {
      task: { taskId: TASK_ID, name: "每天行业复盘（模拟数据）", status: "active", schedule: "交易日 19:30", fileNamePattern: "{YYYY}年{MM}月行业复盘表_序号分段版.xlsx" },
      workbooks: [
        { assetId: "mock-asset-10", versionId: "mock-version-10", fileName: "2026年10月行业复盘表_序号分段版.xlsx", sheet: "数据", headerRow: 2, rows: ROWS.filter((row) => row.date.startsWith("2026-10")).length, error: null },
        { assetId: "mock-asset-11", versionId: "mock-version-11", fileName: "2026年11月行业复盘表_序号分段版.xlsx", sheet: "数据", headerRow: 2, rows: ROWS.filter((row) => row.date.startsWith("2026-11")).length, error: null },
      ],
      columns: MOCK_REVIEW_COLUMNS,
      dates: DATES,
      quality: {
        totalRows: ROWS.length,
        flaggedRows,
        noteRows: 0,
        issues: flaggedRows > 0
          ? [{ kind: "layout_mismatch", column: null, count: flaggedRows, samples: FLAGGED_DATES.slice(0, 5) }]
          : [],
        duplicatesRemoved: [],
        mergedNames: [],
      },
    },
  ];
}

export function mockReviewRows(range: { from?: string; to?: string }): ReviewTableSlice {
  const to = range.to ?? DATES[DATES.length - 1];
  const from = range.from ?? DATES[Math.max(0, DATES.length - 30)];
  const rows = ROWS.filter((row) => row.date >= from && row.date <= to);
  return { from, to, dates: DATES.filter((date) => date >= from && date <= to), rows, truncated: false };
}

export function mockReviewRow(date: string, name: string): ReviewRowDetail | null {
  const row = ROWS.find((item) => item.date === date && item.name === name);
  if (!row) return null;
  const flagged = row.flags.length > 0;
  const texts = Object.fromEntries(TEXT_COLUMNS.map((label) => [label, ""]));
  if (!flagged) {
    texts["涨跌家数"] = "82涨/38跌/2平";
    texts["涨停公司"] = "示例公司（模拟）";
    texts["趋势判断"] = "行业收涨且主力净流入为正，内部宽度较好；持续性与 5 日资金走向仍待确认。";
    texts["主要原因"] = "模拟数据：这一段在真实数据里是助手写下的行业当日归因。";
    texts["验证条件/风险"] = "若次日主力净流入转负且上涨家数明显收缩，则降低判断强度。";
    texts["来源与时间"] = "模拟数据，非真实行情";
  }
  return {
    ...row,
    texts,
    raw: flagged ? [date, name, String(row.values["当日涨跌幅(%)"]), "数据缺失", "数据缺失"] : null,
    source: { fileName: row.date.startsWith("2026-10") ? "2026年10月行业复盘表_序号分段版.xlsx" : "2026年11月行业复盘表_序号分段版.xlsx", sheet: "数据", row: 3 },
  };
}
