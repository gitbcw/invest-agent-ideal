import assert from "node:assert/strict";
import test from "node:test";

import { sheetToScreenTable, splitScreenTable } from "../src/lib/screen-table";
import type { WorkbookPreviewData } from "../src/lib/workbook-preview";

function workbook(rows: string[][]): WorkbookPreviewData {
  return {
    sheets: [{ name: "数据", columnCount: rows[0]?.length ?? 0, rowCount: rows.length, merges: [], rows: rows.map((cells, index) => ({ index: index + 1, cells: cells.map((text, column) => ({ column: column + 1, text })) })) }],
  } as unknown as WorkbookPreviewData;
}
const HEADER = ["代码", "名称", "行业", "收盘价", "涨跌幅", "命中规则", "结论", "下一步条件"];
const ROW = (code: string, name: string) => [code, name, "电力", "11.01", "-4.34%", "站上 25 日线", "继续观察", "放量后复核"];

test("表头在第 1 行：正常读成候选", () => {
  const table = sheetToScreenTable(workbook([HEADER, ROW("000722", "湖南发展")]));
  assert.deepEqual(table?.header, HEADER);
  const { candidates, notes } = splitScreenTable(table);
  assert.equal(candidates.length, 1);
  const [candidate] = candidates;
  assert.ok(candidate);
  assert.equal(candidate.name, "湖南发展");
  assert.equal(candidate.change, -4.34);
  assert.deepEqual(notes, []);
});

test("表头上面有一行标题：标题行不当表头，也不进备注", () => {
  const title = Array(8).fill("量价均线波动策略 选股结果");
  const table = sheetToScreenTable(workbook([title, HEADER, ROW("000722", "湖南发展")]));
  assert.deepEqual(table?.header, HEADER);
  assert.equal(splitScreenTable(table).candidates.length, 1);
  assert.deepEqual(splitScreenTable(table).notes, []);
});

test("无候选时备注写进了数据行：不算候选，相同单元格只留一个", () => {
  const note = Array(8).fill("备注：范围：自选股1只。本轮无标的满足条件。");
  const { candidates, notes } = splitScreenTable(sheetToScreenTable(workbook([Array(8).fill("标题"), HEADER, note])));
  assert.deepEqual(candidates, []);
  assert.deepEqual(notes, ["备注：范围：自选股1只。本轮无标的满足条件。"]);
});

test("表头与约定列名对不上时按第一行和固定列顺序", () => {
  const table = sheetToScreenTable(workbook([["A", "B", "C"], ROW("600519", "贵州茅台")]));
  assert.deepEqual(table?.header, ["A", "B", "C"]);
  const [candidate] = splitScreenTable(table).candidates;
  assert.ok(candidate);
  assert.equal(candidate.name, "贵州茅台");
  assert.equal(sheetToScreenTable(null), null);
});
