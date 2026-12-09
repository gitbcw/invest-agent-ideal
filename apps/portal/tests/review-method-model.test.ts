/**
 * 复盘方法页的纯函数（T-837）：布局由契约推导，图表只搬运与着色。
 * 页面不计算任何复盘口径——这里断言的正是「没有的数据留空、不补位」。
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ReviewColumnSpec, ReviewItem, ReviewMethodContract, ReviewResultView, ReviewSeries } from "@/lib/protocol";
import { MOCK_REVIEW_CONTRACT, toReviewResultItems } from "@/lib/mock/review-methods";
import { childTitle, deriveLayout, formatNumber, heatmapOption, metricCards, rankOption, statusColor, tableTitle, trendOption } from "@/components/review/method/model";

const contract: ReviewMethodContract = MOCK_REVIEW_CONTRACT;
const item = (itemId: string): ReviewItem => contract.items.find((candidate) => candidate.itemId === itemId)!;
const metric: ReviewColumnSpec = item("industries").table!.columns.find((column) => column.key === "net_inflow")!;

function seriesOf(values: Record<string, Array<number | null>>): ReviewSeries {
  const dates = ["2026-11-02", "2026-11-03", "2026-11-04"];
  return { itemId: "industries", metric: metric.key, label: metric.label, unit: metric.unit, dates, truncated: false, series: Object.entries(values).map(([entity, points]) => ({ entity, points: dates.map((date, index) => ({ date, value: points[index] ?? null })) })) };
}

test("布局由契约推导：根表进图区与明细，从属表只用于下钻，带状态的条目进状态清单", () => {
  const layout = deriveLayout(contract);
  assert.deepEqual(layout.chartTables.map((entry) => entry.itemId), ["industries"], "从属表不单独占图区");
  assert.deepEqual(layout.plainTables, []);
  assert.deepEqual(layout.statusItems.map((entry) => entry.itemId), ["risks"], "挂载到表上的带状态条目也进状态清单");
  assert.deepEqual(layout.textItems, []);
  assert.deepEqual(layout.childrenOf("industries").tables.map((entry) => entry.itemId), ["limit_up_companies"]);
  assert.deepEqual(layout.childrenOf("industries").entries.map((entry) => entry.itemId), ["risks"]);
  assert.equal(tableTitle(item("industries")), "行业");
  assert.equal(childTitle(item("industries"), item("limit_up_companies")), "公司");
});

test("原始结果经契约分列：数值进 values、文本进 texts，解析不了的数字留空", () => {
  const items = toReviewResultItems(contract, [
    { itemId: "industries", rows: [{ industry: "传媒", date: "2026-11-02", change: 7.77, net_inflow: "55.19", net_inflow_5d: "未取得", turnover: null, judgment: "放量急涨" }] },
    { itemId: "summary", text: "结论" },
    { itemId: "risks", entries: [{ id: "a", fields: { 行业: "传媒", 条件: "维持" }, status: "待验证" }] },
  ]);
  const rows = items.find((entry) => entry.itemId === "industries")!.rows;
  const [row] = rows;
  assert.ok(row);
  assert.deepEqual(row.entity, { industry: "传媒" });
  assert.deepEqual(row.values, { change: 7.77, net_inflow: 55.19, net_inflow_5d: null, turnover: null });
  assert.equal(row.texts.judgment, "放量急涨");
  assert.equal(items.find((entry) => entry.itemId === "summary")!.text, "结论");
  const risks = items.find((candidate) => candidate.itemId === "risks");
  assert.ok(risks);
  const [entry] = risks.entries;
  assert.ok(entry);
  assert.equal(entry.status, "待验证");
});

test("数字格式：带单位、正数带加号、空值显示为「—」", () => {
  assert.equal(formatNumber(55.19, metric), "+55.19亿元");
  assert.equal(formatNumber(-4.2, metric), "-4.20亿元");
  assert.equal(formatNumber(6458, metric), "+6458亿元");
  assert.equal(formatNumber(null, metric), "—");
  assert.equal(formatNumber(3, { unit: null }), "+3.00");
});

test("状态着色来自契约：命中绿、证伪红、未决琥珀、未跟踪灰", () => {
  assert.equal(statusColor(item("risks"), "已验证"), "#2f9e6e");
  assert.equal(statusColor(item("risks"), "证伪"), "#d64545");
  assert.equal(statusColor(item("risks"), "待验证"), "#b7791f");
  assert.equal(statusColor(item("risks"), null), "#b9c1ba");
});

test("排行：按数值降序，有正有负时红涨绿跌，全正时用单一颜色；空值排在最后", () => {
  const [result] = toReviewResultItems(contract, [{ itemId: "industries", rows: [
    { industry: "甲", date: "2026-11-02", change: 2, net_inflow: 30 }, { industry: "乙", date: "2026-11-02", change: -1, net_inflow: -20 }, { industry: "丙", date: "2026-11-02", change: 1 },
  ] }]);
  assert.ok(result);
  const rows = result.rows;
  const option = rankOption({ rows, metric }) as { yAxis: { data: string[] }; series: Array<{ data: Array<{ value: number | null; itemStyle: { color: string } }> }> };
  assert.deepEqual(option.yAxis.data, ["甲", "乙", "丙"]);
  const ranked = option.series[0];
  assert.ok(ranked);
  const colors = ranked.data.map((entry) => entry.itemStyle.color);
  assert.deepEqual(colors, ["#d64545", "#2f9e6e", "#3b6ea5"]);
  const allPositive = rankOption({ rows: rows.filter((row) => (row.values.net_inflow ?? 0) >= 0), metric }) as { series: Array<{ data: Array<{ itemStyle: { color: string } }> }> };
  const allPositiveSeries = allPositive.series[0];
  assert.ok(allPositiveSeries);
  assert.ok(allPositiveSeries.data.every((entry) => entry.itemStyle.color === "#3b6ea5"));
});

test("趋势与热度：缺失的日期留空不补位，色标竖放在右侧", () => {
  const series = seriesOf({ 甲: [1, null, 3], 乙: [null, 2, null] });
  const trend = trendOption({ series }) as { series: Array<{ name: string; data: Array<number | null> }> };
  const [firstLine, secondLine] = trend.series;
  assert.ok(firstLine && secondLine);
  assert.deepEqual(firstLine.data, [1, null, 3]);
  assert.deepEqual(secondLine.data, [null, 2, null]);
  const { option, height } = heatmapOption({ series, entityCount: 12 });
  const heat = (option.series as Array<{ data: unknown[] }>)[0];
  assert.ok(heat);
  const cells = heat.data.length;
  assert.equal(cells, 3, "只有取到数值的格子才画出来");
  assert.equal((option.visualMap as { orient: string }).orient, "vertical");
  assert.ok(height >= 2 * 26 + 56);
});

test("指标卡：根表给行数与头条对象，带状态的条目给待验证数与命中", () => {
  const layout = deriveLayout(contract);
  const items = toReviewResultItems(contract, [
    { itemId: "industries", rows: [{ industry: "传媒", date: "2026-11-02", change: 7, net_inflow: 1 }, { industry: "计算机", date: "2026-11-02", change: 3, net_inflow: 9 }] },
    { itemId: "risks", entries: [
      { id: "a", fields: { 行业: "传媒" }, status: "待验证" }, { id: "b", fields: { 行业: "计算机" }, status: "已验证" }, { id: "c", fields: { 行业: "计算机" }, status: "证伪" },
    ] },
  ]);
  const view = {
    methodId: "m", name: "行业复盘", version: 1, periodKey: "2026-11-02", status: "succeeded", asOf: "", note: null, periods: ["2026-11-02"], items, actionState: null,
    statusSummary: [{ itemId: "risks", byStatus: [{ status: "待验证", count: 1 }, { status: "已验证", count: 1 }, { status: "证伪", count: 1 }], hit: 1, miss: 1 }],
  } satisfies ReviewResultView;
  const cards = metricCards(view, layout);
  assert.deepEqual(cards.find((card) => card.key === "industries:count"), { key: "industries:count", label: "行业", value: "2", hint: "当日涨跌幅最高：传媒" });
  assert.equal(cards.find((card) => card.key === "risks:status")?.hint, "已判定 2 条，命中 50%");
});
