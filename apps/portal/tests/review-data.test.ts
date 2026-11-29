import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReviewColumn, ReviewRowSummary } from "../src/lib/protocol";
import {
  DOWN_COLOR,
  RANGE_OPTIONS,
  UP_COLOR,
  defaultTrendNames,
  flaggedDates,
  heatmapWidth,
  namesInSlice,
  pickMetric,
  rankedRows,
  rangeBounds,
  rankOption,
  trendOption,
  heatmapOption,
  formatValue,
} from "../src/components/review/review-data";

/**
 * 复盘页数据层（T-823）：范围、默认指标、排序与三种图表 option 的数据映射。
 * 只验证数据与配色规则，不验证 ECharts 渲染。
 */

const CHANGE: ReviewColumn = { key: "当日涨跌幅(%)", label: "当日涨跌幅(%)", role: "number", unit: "%" };
const FLOW: ReviewColumn = { key: "主力净流入(亿元)", label: "主力净流入(亿元)", role: "number", unit: "亿元" };
const FLOW5: ReviewColumn = { key: "5日主力净流入(亿元)", label: "5日主力净流入(亿元)", role: "number", unit: "亿元" };
const TURNOVER: ReviewColumn = { key: "成交额(亿元)", label: "成交额(亿元)", role: "number", unit: "亿元" };
const JUDGEMENT: ReviewColumn = { key: "趋势判断", label: "趋势判断", role: "text", unit: null };

function row(date: string, name: string, change: number | null, flow: number | null, flags: string[] = []): ReviewRowSummary {
  return { date, name, code: null, values: { [CHANGE.key]: change, [FLOW.key]: flow }, flags };
}

const COLUMNS = [CHANGE, FLOW, FLOW5, TURNOVER, JUDGEMENT];

test("range bounds are cut by trading days, never run before the first date, and collapse on an empty table", () => {
  const dates = Array.from({ length: 8 }, (_, index) => `2026-11-${String(index + 2).padStart(2, "0")}`);
  assert.deepEqual(rangeBounds(dates, "5d"), { from: "2026-11-05", to: "2026-11-09" });
  assert.deepEqual(rangeBounds(dates, "60d"), { from: "2026-11-02", to: "2026-11-09" }, "asking for more days than exist starts at the first date");
  assert.deepEqual(rangeBounds(dates, "all"), { from: "2026-11-02", to: "2026-11-09" });
  assert.deepEqual(rangeBounds([], "20d"), { from: "", to: "" });
  assert.equal(RANGE_OPTIONS[RANGE_OPTIONS.length - 1].key, "all");
});

test("the default metric is the main net-inflow column, an explicit choice wins, and no numeric column means no metric", () => {
  assert.equal(pickMetric(COLUMNS)?.key, FLOW.key, "5-day inflow must not shadow the main inflow column");
  assert.equal(pickMetric(COLUMNS, TURNOVER.key)?.key, TURNOVER.key);
  assert.equal(pickMetric(COLUMNS, "不存在的列")?.key, FLOW.key, "an unknown preference falls back to the default");
  assert.equal(pickMetric([CHANGE])?.key, CHANGE.key);
  assert.equal(pickMetric([JUDGEMENT]), undefined);
});

test("ranked rows drop nulls and sort ascending so the largest bar lands on top", () => {
  const rows = [row("2026-11-27", "甲", 1, 5), row("2026-11-27", "乙", 2, -3), row("2026-11-27", "丙", 3, null), row("2026-11-27", "丁", 4, 12)];
  assert.deepEqual(rankedRows(rows, FLOW.key).map((item) => item.name), ["乙", "甲", "丁"]);
});

test("the rank chart colours bars by sign, dims flagged rows and explains them in the tooltip", () => {
  const rows = [
    row("2026-11-27", "乙", 2, -3),
    row("2026-11-27", "甲", 1, 5, ["layout_mismatch"]),
  ];
  const option = rankOption({ rows, metric: FLOW });
  const series = option.series as Array<{ data: Array<{ value: number | null; itemStyle: { color: string; opacity: number } }>; label: { formatter: (params: unknown) => string } }>;
  assert.equal(option.yAxis && !Array.isArray(option.yAxis) ? (option.yAxis as { data: string[] }).data.join(",") : "", "乙,甲");
  const data = series[0].data;
  assert.equal(data[0].itemStyle.color, DOWN_COLOR, "negative is green");
  assert.equal(data[1].itemStyle.color, UP_COLOR, "positive is red");
  assert.equal(data[1].itemStyle.opacity, 0.45, "a row with flags is drawn faded");
  assert.equal(series[0].label.formatter({ dataIndex: 1 }), "+5.00");
  const tooltip = option.tooltip as { formatter: (params: unknown) => string };
  assert.match(tooltip.formatter({ dataIndex: 1 }), /仅部分还原/);
  assert.doesNotMatch(tooltip.formatter({ dataIndex: 0 }), /仅部分还原/);
});

test("names in a slice are ordered by their latest value with missing values last", () => {
  const rows = [row("2026-11-26", "甲", 1, 1), row("2026-11-26", "乙", 1, 9), row("2026-11-27", "甲", 1, 4), row("2026-11-27", "丙", 1, null)];
  assert.deepEqual(namesInSlice(rows, FLOW.key), ["甲", "乙", "丙"]);
});

test("default trend names are the top rows of the latest trading day", () => {
  const rows = [
    row("2026-11-26", "旧", 1, 99),
    row("2026-11-27", "丙", 1, 3),
    row("2026-11-27", "甲", 1, 9),
    row("2026-11-27", "乙", 1, 6),
    row("2026-11-27", "丁", 1, 1),
    row("2026-11-27", "缺", 1, null),
  ];
  assert.deepEqual(defaultTrendNames(rows, ["2026-11-26", "2026-11-27"], FLOW.key), ["甲", "乙", "丙"]);
  assert.deepEqual(defaultTrendNames(rows, [], FLOW.key), []);
});

test("the trend chart breaks the line where a day has no record and only enables zoom for long ranges", () => {
  const dates = ["2026-11-25", "2026-11-26", "2026-11-27"];
  const rows = [row("2026-11-25", "甲", 1, 1), row("2026-11-27", "甲", 1, 3), row("2026-11-26", "乙", 1, null)];
  const option = trendOption({ dates, rows, names: ["甲", "乙"], metric: FLOW });
  const series = option.series as Array<{ name: string; data: Array<unknown> }>;
  assert.deepEqual(series.map((item) => item.name), ["甲", "乙"]);
  assert.deepEqual(series[0].data, [1, null, 3], "a missing day is a gap, not a zero");
  const faded = trendOption({ dates, rows: [row("2026-11-25", "甲", 1, 1, ["layout_mismatch"])], names: ["甲"], metric: FLOW })
    .series as Array<{ data: unknown[] }>;
  assert.deepEqual(faded[0].data[0], { value: 1, itemStyle: { opacity: 0.45 } }, "a flagged row draws its point faded");
  assert.deepEqual(series[1].data, [null, null, null], "a missing value is never drawn as zero");
  assert.equal(option.dataZoom, undefined, "short ranges need no zoom control");

  const longDates = Array.from({ length: 31 }, (_, index) => `2026-10-${String(index + 1).padStart(2, "0")}`);
  const long = trendOption({ dates: longDates, rows, names: ["甲"], metric: FLOW });
  const zoom = long.dataZoom as Array<{ type: string; moveOnMouseMove: boolean }> | undefined;
  assert.equal(zoom?.[0].type, "inside");
  assert.equal(zoom?.[0].moveOnMouseMove, false, "single-finger drags must keep scrolling the page");
});

test("the heatmap maps cells to date and name indices, fades flagged rows and widens with the dates", () => {
  const dates = ["2026-11-26", "2026-11-27"];
  const names = ["甲", "乙"];
  const rows = [row("2026-11-27", "甲", 1, 7, ["layout_mismatch"]), row("2026-11-26", "乙", 1, -2), row("2026-11-26", "不在名单", 1, 1)];
  const option = heatmapOption({ dates, rows, names, metric: FLOW });
  const series = option.series as Array<{ data: Array<{ value: number[]; itemStyle?: { opacity: number } }> }>;
  assert.deepEqual(series[0].data.map((item) => item.value), [[1, 0, 7], [0, 1, -2]]);
  assert.equal(series[0].data[0].itemStyle?.opacity, 0.45, "a flagged row is drawn faded");
  assert.equal(series[0].data[1].itemStyle, undefined);
  const tooltip = option.tooltip as { formatter: (params: unknown) => string };
  assert.match(tooltip.formatter({ dataIndex: 0 }), /甲 {2}2026-11-27/);
  const visualMap = option.visualMap as { show: boolean; min: number; max: number };
  assert.equal(visualMap.show, false, "the legend is hidden; the card hint explains the colours");
  assert.deepEqual([visualMap.min, visualMap.max], [-7, 7], "the colour scale is symmetric around zero");
  assert.equal(heatmapWidth(dates), 320);
  assert.equal(heatmapWidth(Array.from({ length: 20 })), 600);
});

test("flagged dates and value formatting follow the table's own flags", () => {
  const rows = [row("2026-11-26", "甲", 1, 1, ["layout_mismatch"]), row("2026-11-27", "乙", 1, 2), row("2026-11-27", "丙", 1, 3, ["unparsed_number"])];
  assert.deepEqual([...flaggedDates(rows)], ["2026-11-26", "2026-11-27"]);
  assert.equal(formatValue(5), "+5.00");
  assert.equal(formatValue(-3.456), "-3.46");
  assert.equal(formatValue(1234.5), "+1234.5", "large values lose a decimal instead of widening");
  assert.equal(formatValue(0), "0.00");
  assert.equal(formatValue(null), "—");
});
