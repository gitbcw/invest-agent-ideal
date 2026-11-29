import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";

/**
 * T-823 复盘表读模型：工作簿解析（列角色推断、容错、布局不一致的行）与跨月合并，
 * 以及 scope 强制与版本缓存失效。工作簿夹具复刻生产历史工作簿里见过的缺陷形态。
 */

const root = mkdtempSync(path.join(os.tmpdir(), "invest-agent-review-table-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = path.join(root, "review-table.db");
process.env.WORKSPACE_ROOT = path.join(root, "workspaces");
process.env.RUNTIME_DATA_ROOT = path.join(root, "runtime");
process.env.MASTRA_PROJECTS_ROOT = path.join(root, "projects");
mkdirSync(path.join(root, "workspaces"), { recursive: true });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const baseScope = { userId: "review-user", projectId: "invest-agent", instanceId: "review-instance" };
const otherScope = { userId: "review-other", projectId: "invest-agent", instanceId: "review-other-instance" };
const HEADERS_17 = ["序号", "复盘日期", "行业代码", "行业名称", "当日涨跌幅(%)", "主力净流入(亿元)", "5日主力净流入(亿元)", "成交额(亿元)", "涨跌家数", "涨停公司", "已删除：公司涨幅(%)", "资金流入较强公司", "公司主力净流入(亿元)", "趋势判断", "主要原因", "验证条件/风险", "来源与时间"];
const K = {
  change: "当日涨跌幅(%)",
  flow: "主力净流入(亿元)",
  flow5: "5日主力净流入(亿元)",
  turnover: "成交额(亿元)",
  companyFlow: "公司主力净流入(亿元)",
};

type Cell = string | number | Date | null;

async function makeWorkbook(options: {
  sheetName?: string;
  title?: string | null;
  header?: string[];
  headerRow?: number;
  rows: Cell[][];
  /** 数据区中间插入的合并备注行：[相对数据区的行号, 文本]。 */
  mergedNote?: [number, string];
  extraSheets?: Array<{ name: string; rows: Cell[][] }>;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const extra of options.extraSheets ?? []) {
    const sheet = workbook.addWorksheet(extra.name);
    extra.rows.forEach((values, index) => { sheet.getRow(index + 1).values = values; });
  }
  const sheet = workbook.addWorksheet(options.sheetName ?? "数据");
  const header = options.header ?? HEADERS_17;
  const headerRow = options.headerRow ?? (options.title === null ? 1 : 2);
  if (options.title) {
    sheet.getCell(1, 1).value = options.title;
    sheet.mergeCells(1, 1, 1, header.length);
  }
  sheet.getRow(headerRow).values = header;
  let cursor = headerRow + 1;
  options.rows.forEach((values, index) => {
    if (options.mergedNote && options.mergedNote[0] === index) {
      sheet.getCell(cursor, 1).value = options.mergedNote[1];
      sheet.mergeCells(cursor, 1, cursor, header.length);
      cursor += 1;
    }
    const row = sheet.getRow(cursor);
    values.forEach((value, column) => { if (value !== null) row.getCell(column + 1).value = value as ExcelJS.CellValue; });
    cursor += 1;
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** 一行布局与表头一致的复盘数据；texts 里的缺失标记按生产形态给。 */
function alignedRow(index: number, date: string, name: string, numbers: { change: Cell; flow: Cell; flow5: Cell; turnover: Cell }, companyFlow: Cell = "数据缺失"): Cell[] {
  return [index, date, `pt0${index}`, name, numbers.change, numbers.flow, numbers.flow5, numbers.turnover, "38/9", "无涨停 / 不适用", "—", "数据缺失（未采集个股资金流）", companyFlow, "强于大盘", "节后预期修复", "验证：站稳5日线", "腾讯板块申万一级"];
}

const fixture = (async () => {
  const db = await import("../src/db/index.js");
  db.initDb();
  const reviewTable = await import("../src/services/review-table.js");
  const userAssets = await import("../src/services/user-assets.js");
  const automation = await import("../src/services/automation-tasks.js");
  const { registerTestProject } = await import("./helpers/mastra-project.js");
  await registerTestProject(baseScope);
  return { db, reviewTable, userAssets, automation };
})();

test("clean workbook: column roles come from the header, tolerant numerics parse, missing markers become null", async () => {
  const { reviewTable } = await fixture;
  const bytes = await makeWorkbook({
    title: "2026年10月行业复盘表_序号分段版",
    rows: [
      alignedRow(1, "2026-10-08", "石油石化", { change: 2.46, flow: 5.62, flow5: 0.19, turnover: 162.36 }),
      // 日期是 Excel 日期格；数值带符号、千分位、全角字符和单位；缺失标记有三种写法。
      [2, new Date(Date.UTC(2026, 9, 9)), "pt02", "公用事业", "+4.75%", "1,234.5", "１２.３亿元", "—", "112/23", "1. 国新能源\n2. 广西能源", "", "国新能源（数据缺失）", "1. 1.17\n2. 0.8", "涨跌比约5:1", "防御资金回流", "验证：净流入延续", "腾讯板块"],
      alignedRow(3, "2026-10-09", "煤炭", { change: 1.15, flow: 6.48, flow5: 12.81, turnover: 133.69 }, "安泰集团: 1.2"),
    ],
  });

  const parsed = await reviewTable.parseReviewWorkbook(bytes, { fileName: "2026年10月行业复盘表_序号分段版.xlsx" });

  assert.equal(parsed.sheet, "数据");
  assert.equal(parsed.headerRow, 2, "merged title row must not be mistaken for the header");
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.noteRows, 0);
  assert.deepEqual(parsed.issues.map((issue) => issue.kind), ["missing_values"]);

  const labelsByRole = (role: string) => parsed.columns.filter((column) => column.role === role).map((column) => column.label);
  assert.deepEqual(labelsByRole("number"), [K.change, K.flow, K.flow5, K.turnover]);
  assert.deepEqual(labelsByRole("text"), ["涨跌家数", "涨停公司", "资金流入较强公司", K.companyFlow, "趋势判断", "主要原因", "验证条件/风险", "来源与时间"]);
  assert.deepEqual(labelsByRole("code"), ["行业代码"]);
  assert.deepEqual(labelsByRole("dimension"), ["行业名称"]);
  assert.ok(!parsed.columns.some((column) => /序号|日期|已删除/.test(column.label)), "index, date and tombstone columns stay out of the chartable columns");
  assert.equal(parsed.columns.find((column) => column.label === K.flow)?.unit, "亿元");

  const [first, second] = parsed.rows;
  assert.equal(first.aligned, true);
  assert.deepEqual(first.flags, []);
  assert.deepEqual(first.values, { [K.change]: 2.46, [K.flow]: 5.62, [K.flow5]: 0.19, [K.turnover]: 162.36 });
  assert.equal(first.code, "pt01");
  assert.equal(first.texts["涨停公司"], "无涨停 / 不适用", "an informative phrase that merely contains a marker word is text, not missing");

  assert.equal(second.date, "2026-10-09", "Excel date cells normalise to YYYY-MM-DD");
  assert.deepEqual(second.values, { [K.change]: 4.75, [K.flow]: 1234.5, [K.flow5]: 12.3, [K.turnover]: null });
  assert.equal(second.texts["资金流入较强公司"], "国新能源（数据缺失）");
  assert.equal(second.texts[K.companyFlow], "1. 1.17\n2. 0.8", "numbered company lists stay text");
  assert.ok(parsed.issues.some((issue) => issue.kind === "missing_values" && issue.column === K.turnover && issue.samples.includes("2026-10-09")));
});

test("rows whose layout differs from the header keep only content-identifiable fields and are flagged", async () => {
  const { reviewTable } = await fixture;
  const bytes = await makeWorkbook({
    title: "2026年09月行业复盘表_序号分段版",
    mergedNote: [2, "备注：仅记录2026-09-04 之后的交易日"],
    rows: [
      alignedRow(1, "2026-09-03", "石油石化", { change: 0.39, flow: 1.65, flow5: 13.48, turnover: 177.19 }, "安泰集团: 1.2"),
      // 生产 09-04 形态：日期在第 1 列，成交额排在主力净流入前面，没有行业代码。
      ["2026-09-04", "农林牧渔", 4.16, 452.94, 5.77, 31.17, "1. 亚盛集团", "强势扩散", "农业链多细分涨停", "腾讯板块总览"],
      // 生产 09-07 形态：日期、序号、名称，资金两列缺失。
      ["2026-09-07", 1, "化学制品", "+4.75%", "数据缺失", "数据缺失", "1. 集泰股份", "强势突破", "化工周期预期修复", null],
      // 没有日期也不是合并备注：整行跳过并留痕。
      ["合计", "10个行业", null, null, null, null, null, null, null, null, null, null, null, null, null, null, null],
    ],
  });

  const parsed = await reviewTable.parseReviewWorkbook(bytes, { fileName: "2026年09月行业复盘表_序号分段版.xlsx" });

  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.noteRows, 1, "the merged note row is counted, not parsed as data");

  const [augustStyle, septemberStyle] = parsed.rows.slice(1);
  assert.equal(augustStyle.aligned, false);
  assert.equal(augustStyle.name, "农林牧渔");
  assert.deepEqual(augustStyle.values, { [K.change]: 4.16, [K.flow]: null, [K.flow5]: null, [K.turnover]: null }, "turnover must not be guessed into the flow column");
  assert.deepEqual(augustStyle.flags, ["layout_mismatch"]);
  assert.ok(augustStyle.raw?.includes("452.94") && augustStyle.raw?.[0] === "2026-09-04", "raw cells are preserved for drill-down");

  assert.equal(septemberStyle.name, "化学制品", "a numeric 序号 between date and name is skipped");
  assert.deepEqual(septemberStyle.values, { [K.change]: 4.75, [K.flow]: null, [K.flow5]: null, [K.turnover]: null });

  const mismatch = parsed.issues.find((issue) => issue.kind === "layout_mismatch");
  assert.equal(mismatch?.count, 2);
  assert.deepEqual(mismatch?.samples, ["2026-09-04", "2026-09-07"]);
  const skipped = parsed.issues.find((issue) => issue.kind === "skipped_rows");
  assert.equal(skipped?.count, 1);
  assert.match(skipped?.samples[0] ?? "", /^第 \d+ 行$/);
});

test("the data sheet is chosen by header match, with or without the task contract header", async () => {
  const { reviewTable } = await fixture;
  const rows = [
    alignedRow(1, "2026-08-12", "通信设备", { change: 3.84, flow: 131.49, flow5: -9.58, turnover: 1648.2 }),
    alignedRow(2, "2026-08-12", "半导体", { change: 2.16, flow: 59.67, flow5: 5.09, turnover: 2983.71 }),
  ];
  const bytes = await makeWorkbook({
    sheetName: "行业复盘",
    title: null,
    headerRow: 1,
    rows,
    extraSheets: [
      { name: "说明与来源", rows: [["项目", "说明"], ["执行日期", "2026-08-12"], ["数据覆盖", "行业资金流接口本轮仅返回3个行业"]] },
      { name: "个股明细", rows: [["复盘日期", "行业", "公司", "角色", "当日涨幅(%)", "主力净流入(亿元)"], ["2026-08-12", "通信设备", "长进光子", "行业领涨公司", 20, null]] },
    ],
  });

  for (const expectedHeader of [undefined, HEADERS_17]) {
    const parsed = await reviewTable.parseReviewWorkbook(bytes, { fileName: "2026年08月行业复盘表_序号分段版.xlsx", expectedHeader });
    assert.equal(parsed.sheet, "行业复盘");
    assert.equal(parsed.headerRow, 1);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0].name, "通信设备");
  }
});

test("a workbook without a date column and a name column in any header row is rejected explicitly", async () => {
  const { reviewTable } = await fixture;
  const bytes = await makeWorkbook({ title: null, headerRow: 1, header: ["项目", "说明", "备注"], rows: [["执行日期", "2026-08-12", null]] });
  await assert.rejects(
    reviewTable.parseReviewWorkbook(bytes, { fileName: "说明.xlsx" }),
    /REVIEW_TABLE_HEADER_NOT_FOUND/,
  );
});

test("merging months dedupes overlapping dates, repairs truncated names and never mixes a numeric and a text column", async () => {
  const { reviewTable } = await fixture;
  const august = await reviewTable.parseReviewWorkbook(await makeWorkbook({
    title: "2026年08月行业复盘表_序号分段版",
    rows: [
      alignedRow(1, "2026-08-31", "银行", { change: 0.5, flow: 1, flow5: 1, turnover: 100 }, 3.3),
      alignedRow(2, "2026-09-01", "银行", { change: 0.6, flow: 1, flow5: 1, turnover: 100 }, 3.3),
      alignedRow(3, "2026-09-02", "银行", { change: 0.7, flow: 1, flow5: 1, turnover: 100 }, 4.4),
      alignedRow(4, "2026-09-14", "汽车零部件", { change: 1, flow: 2, flow5: 3, turnover: 200 }, 5.5),
    ],
  }), { fileName: "2026年08月行业复盘表_序号分段版.xlsx" });
  const september = await reviewTable.parseReviewWorkbook(await makeWorkbook({
    title: "2026年09月行业复盘表_序号分段版",
    rows: [
      // 9 月这一列写成了编号列表：与 8 月的纯数值形态冲突。
      alignedRow(1, "2026-09-01", "银行", { change: 0.61, flow: 11, flow5: 1, turnover: 100 }, "1. 1.17\n2. 0.8"),
      alignedRow(2, "2026-09-02", "银行", { change: 0.71, flow: 12, flow5: 1, turnover: 100 }, "1. 0.4\n2. 0.9"),
      ["2026-09-07", 1, "汽车零部", "+3.74%", "数据缺失", "数据缺失", "1. 斯菱股份", "温和走强", "新能源车产业链", null],
    ],
  }), { fileName: "2026年09月行业复盘表_序号分段版.xlsx" });
  const asWorkbook = (sheet: reviewTable.ParsedSheet): reviewTable.ParsedWorkbook => ({
    ...sheet,
    versionId: `version-${sheet.headerRow}-${sheet.rows.length}`,
    fileName: sheet.rows[0].source.fileName,
  });

  const table = reviewTable.mergeReviewWorkbooks(
    { taskId: "task-1", name: "每天行业复盘", status: "active", schedule: "交易日 19:30", fileNamePattern: "{YYYY}年{MM}月行业复盘表_序号分段版.xlsx" },
    [
      { assetId: "asset-aug", monthKey: "2026-08", parsed: asWorkbook(august) },
      { assetId: "asset-sep", monthKey: "2026-09", parsed: asWorkbook(september) },
      { assetId: "asset-broken", monthKey: "2026-07", parsed: { error: "不是 xlsx 工作簿" } },
    ],
  );

  assert.deepEqual(table.dates, ["2026-08-31", "2026-09-01", "2026-09-02", "2026-09-07", "2026-09-14"]);
  assert.equal(table.rows.length, 5, "09-01 and 09-02 exist in both files; the file whose month matches the date wins");
  assert.deepEqual(
    table.rows.filter((row) => row.date === "2026-09-01").map((row) => row.values[K.flow]),
    [11],
  );
  assert.deepEqual(table.quality.duplicatesRemoved, [{ date: "2026-09-01", name: "银行" }, { date: "2026-09-02", name: "银行" }]);

  const truncated = table.rows.find((row) => row.date === "2026-09-07");
  assert.equal(truncated?.name, "汽车零部件", "a truncated name that is the unique prefix of one full name is folded into it");
  assert.deepEqual(table.quality.mergedNames, [{ from: "汽车零部", to: "汽车零部件" }]);
  assert.equal(truncated?.values[K.change], 3.74);

  const companyFlow = table.columns.find((column) => column.key === K.companyFlow);
  assert.equal(companyFlow?.role, "text", "numeric in August, text in September: the merged column is text");
  assert.ok(table.quality.issues.some((issue) => issue.kind === "role_conflict" && issue.column === K.companyFlow));
  assert.deepEqual(
    table.columns.slice(0, 4).map((column) => column.key),
    [K.change, K.flow, K.flow5, K.turnover],
    "numeric columns come first in header order",
  );
  assert.ok(table.rows.every((row) => K.change in row.values && K.turnover in row.values && "趋势判断" in row.texts), "rows from either month carry the full merged key set");

  assert.deepEqual(table.workbooks.map((workbook) => [workbook.fileName, workbook.error]), [
    ["2026年08月行业复盘表_序号分段版.xlsx", null],
    ["2026年09月行业复盘表_序号分段版.xlsx", null],
    [null, "不是 xlsx 工作簿"],
  ]);
  assert.ok(table.quality.issues.some((issue) => issue.kind === "parse_failed"));
  assert.equal(table.quality.flaggedRows, 1);
});

test("scoped reads follow the asset versions: a new version refreshes the table and another user sees nothing", async () => {
  const { reviewTable, userAssets, automation } = await fixture;
  const augustBytes = await makeWorkbook({
    title: "2026年08月行业复盘表_序号分段版",
    rows: [alignedRow(1, "2026-08-31", "银行", { change: 0.5, flow: 1, flow5: 1, turnover: 100 })],
  });
  const septemberRows = [alignedRow(1, "2026-09-01", "银行", { change: 0.6, flow: 11, flow5: 1, turnover: 100 })];
  const septemberBytes = (extra: Cell[][] = []) => makeWorkbook({ title: "2026年09月行业复盘表_序号分段版", rows: [...septemberRows, ...extra] });

  const taskId = "review-table-task";
  await userAssets.createUserAsset({ ...baseScope, fileName: "2026年08月行业复盘表_序号分段版.xlsx", bytes: augustBytes, source: "upload", taskId });
  const september = await userAssets.createUserAsset({ ...baseScope, fileName: "2026年09月行业复盘表_序号分段版.xlsx", bytes: await septemberBytes(), source: "upload", taskId });
  await automation.createAutomationTask({
    ...baseScope,
    taskId,
    name: "每天行业复盘",
    instruction: "更新表格。",
    schedule: { frequency: "trading_days" as const, time: "19:30", timezone: "Asia/Shanghai" },
    output: { mode: "update" as const, assetId: september.assetId, versionPolicy: "latest" as const, rollover: { kind: "monthly" as const, fileNamePattern: "{YYYY}年{MM}月行业复盘表_序号分段版.xlsx" } },
    delivery: { mode: "none" },
  });
  await automation.activateAutomationTask({ ...baseScope, taskId, expectedRevision: 1 });

  const tables = await reviewTable.listReviewTables(baseScope);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].task.name, "每天行业复盘");
  assert.equal(tables[0].task.schedule, "交易日 19:30");
  assert.deepEqual(tables[0].workbooks.map((workbook) => workbook.fileName), ["2026年08月行业复盘表_序号分段版.xlsx", "2026年09月行业复盘表_序号分段版.xlsx"], "both monthly workbooks are found through their versions' task_id, in month order");
  assert.deepEqual(tables[0].dates, ["2026-08-31", "2026-09-01"]);
  assert.ok(!tables[0].columns.some((column) => column.role === "code" || column.role === "dimension"), "the wire columns carry only chartable numbers and drill-down texts");

  const slice = await reviewTable.getReviewTableRows(baseScope, taskId, { from: "2026-09-01", to: "2026-09-30" });
  assert.deepEqual(slice?.dates, ["2026-09-01"]);
  assert.deepEqual(slice?.rows.map((row) => [row.date, row.name, row.values[K.flow]]), [["2026-09-01", "银行", 11]]);

  const detail = await reviewTable.getReviewRowDetail(baseScope, taskId, "2026-09-01", "银行");
  assert.equal(detail?.source.fileName, "2026年09月行业复盘表_序号分段版.xlsx");
  assert.equal(detail?.texts["趋势判断"], "强于大盘");
  assert.equal(detail?.texts["资金流入较强公司"], "", "a pure missing marker normalises to an empty text");
  assert.equal(detail?.raw, null);
  assert.equal(await reviewTable.getReviewRowDetail(baseScope, taskId, "2026-09-01", "不存在"), null);

  // 任务追加一行即产生新版本：读模型随之刷新，不依赖任何回填。
  await userAssets.uploadUserAssetVersion({ ...baseScope, assetId: september.assetId, fileName: "2026年09月行业复盘表_序号分段版.xlsx", bytes: await septemberBytes([alignedRow(2, "2026-09-02", "煤炭", { change: 1.15, flow: 6.48, flow5: 12.81, turnover: 133.69 })]), source: "upload", taskId });
  const refreshed = await reviewTable.getReviewTableRows(baseScope, taskId);
  assert.deepEqual(refreshed?.dates, ["2026-08-31", "2026-09-01", "2026-09-02"]);

  assert.deepEqual(await reviewTable.listReviewTables(otherScope), [], "tasks and workbooks are scoped to their owner");
  assert.equal(await reviewTable.getReviewTableRows(otherScope, taskId), null);
  assert.equal(await reviewTable.getReviewRowDetail(otherScope, taskId, "2026-09-01", "银行"), null);
  assert.equal(await reviewTable.getReviewTableRows(baseScope, "missing-task"), null);
});

test("a task whose workbook has no data rows yet is listed with an empty date list (the empty-state contract)", async () => {
  const { reviewTable, userAssets, automation } = await fixture;
  const empty = await userAssets.createUserAsset({
    ...baseScope,
    fileName: "2026年12月行业复盘表_序号分段版.xlsx",
    bytes: await makeWorkbook({ title: "2026年12月行业复盘表_序号分段版", rows: [] }),
    source: "upload",
  });
  const taskId = "review-table-empty";
  await automation.createAutomationTask({
    ...baseScope,
    taskId,
    name: "还没跑过的复盘",
    instruction: "更新表格。",
    schedule: { frequency: "daily" as const, time: "19:30", timezone: "Asia/Shanghai" },
    output: { mode: "update" as const, assetId: empty.assetId, versionPolicy: "latest" as const },
    delivery: { mode: "none" },
  });

  const table = (await reviewTable.listReviewTables(baseScope)).find((item) => item.task.taskId === taskId);
  assert.ok(table);
  assert.deepEqual(table.dates, []);
  assert.equal(table.workbooks[0]?.error, null);
  assert.deepEqual(table.quality.issues, []);
  const slice = await reviewTable.getReviewTableRows(baseScope, taskId);
  assert.deepEqual(slice?.rows, []);
  assert.deepEqual(slice?.dates, []);
  assert.equal(await reviewTable.getReviewRowDetail(baseScope, taskId, "2026-12-01", "银行"), null);
});
