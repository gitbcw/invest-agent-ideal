import type { HeatmapSeriesOption, LineSeriesOption } from "echarts/charts";

import type { ReviewChartOption } from "./echarts";
import type { ReviewColumn, ReviewRowSummary } from "@/lib/protocol";

/**
 * 复盘页的纯数据层：时间范围、默认指标、三种图表的 option 构造。
 * 不依赖 React 和 ECharts 运行时，可在 node:test 里直接验证。
 */

/** A 股习惯：红涨绿跌。 */
export const UP_COLOR = "#d64545";
export const DOWN_COLOR = "#2f9e6e";
const FLAT_COLOR = "#9aa39c";
const AXIS_TEXT_COLOR = "#5f6368";
const GRID_LINE_COLOR = "#e6e9e6";
const FONT_FAMILY = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif';

export const TREND_MAX_SERIES = 6;
/** 趋势图默认展示的最新交易日上榜行业数。 */
const TREND_DEFAULT_SERIES = 3;

export type RangeKey = "5d" | "10d" | "20d" | "60d" | "all";

export const RANGE_OPTIONS: Array<{ key: RangeKey; label: string; days: number }> = [
  { key: "5d", label: "近5日", days: 5 },
  { key: "10d", label: "近10日", days: 10 },
  { key: "20d", label: "近1月", days: 20 },
  { key: "60d", label: "近3月", days: 60 },
  { key: "all", label: "全部", days: 0 },
];

export interface ChartSelect {
  date: string;
  name: string;
}

/** 按交易日数截取日期范围；返回给接口的闭区间。 */
export function rangeBounds(dates: string[], key: RangeKey): { from: string; to: string } {
  if (dates.length === 0) return { from: "", to: "" };
  const sorted = [...dates].sort();
  const to = sorted[sorted.length - 1];
  const option = RANGE_OPTIONS.find((item) => item.key === key);
  const days = option?.days ?? 0;
  const from = days > 0 ? sorted[Math.max(0, sorted.length - days)] : sorted[0];
  return { from, to };
}

/** 默认指标：优先「主力净流入」，其次第一个数值列。 */
export function pickMetric(columns: ReviewColumn[], preferred?: string | null): ReviewColumn | undefined {
  const numbers = columns.filter((column) => column.role === "number");
  return (
    (preferred ? numbers.find((column) => column.key === preferred) : undefined)
    ?? numbers.find((column) => /^主力净流入/.test(column.label) && !/5日/.test(column.label))
    ?? numbers[0]
  );
}

export function rowsForDate(rows: ReviewRowSummary[], date: string): ReviewRowSummary[] {
  return rows.filter((row) => row.date === date);
}

/** 某一天有标记行（布局不一致、数值无法解析）的日期集合，用于提示。 */
export function flaggedDates(rows: ReviewRowSummary[]): Set<string> {
  return new Set(rows.filter((row) => row.flags.length > 0).map((row) => row.date));
}

/** 范围内出现过的行业：先按最新交易日的指标值排，不在最新交易日的按各自最近一天的值排其后，缺失排最后。 */
export function namesInSlice(rows: ReviewRowSummary[], metricKey: string): string[] {
  let latestDate = "";
  // 行按日期升序，最后一次写入即该行业最近一天的值。
  const latestValue = new Map<string, number | null>();
  const latestDay = new Map<string, number | null>();
  for (const row of rows) {
    const value = row.values[metricKey] ?? null;
    latestValue.set(row.name, value);
    if (row.date > latestDate) latestDate = row.date;
  }
  for (const row of rows) if (row.date === latestDate) latestDay.set(row.name, row.values[metricKey] ?? null);
  const rankOf = (name: string) => {
    const onLatestDay = latestDay.has(name);
    return { group: onLatestDay ? 0 : 1, value: onLatestDay ? (latestDay.get(name) ?? null) : (latestValue.get(name) ?? null) };
  };
  return [...latestValue.keys()].sort((left, right) => {
    const a = rankOf(left);
    const b = rankOf(right);
    if (a.value === null && b.value === null) return left.localeCompare(right, "zh-Hans-CN");
    // 没有值的行业无论在哪一天出现都排在最后。
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    if (a.group !== b.group) return a.group - b.group;
    return b.value - a.value;
  });
}

/** 趋势图默认行业：最新交易日指标值最高的几个。 */
export function defaultTrendNames(rows: ReviewRowSummary[], dates: string[], metricKey: string): string[] {
  const latest = dates[dates.length - 1];
  if (!latest) return [];
  return rowsForDate(rows, latest)
    .filter((row) => row.values[metricKey] !== null)
    .sort((left, right) => (right.values[metricKey] ?? 0) - (left.values[metricKey] ?? 0))
    .slice(0, TREND_DEFAULT_SERIES)
    .map((row) => row.name);
}

export function formatValue(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const fixed = Math.abs(value) >= 100 ? value.toFixed(Math.max(0, digits - 1)) : value.toFixed(digits);
  return `${value > 0 ? "+" : ""}${fixed}`;
}

export function metricLabel(metric: ReviewColumn | undefined): string {
  if (!metric) return "指标";
  return metric.label;
}

function unitOfMetric(metric: ReviewColumn | undefined): string {
  return metric?.unit ? `（${metric.unit}）` : "";
}

const baseTooltip = {
  trigger: "item" as const,
  backgroundColor: "rgba(32,33,35,0.92)",
  borderWidth: 0,
  padding: 10,
  textStyle: { color: "#fff", fontSize: 12, fontFamily: FONT_FAMILY },
  extraCssText: "white-space:pre-line;max-width:78vw;border-radius:8px;",
};

const baseAxisStyle = {
  axisLine: { lineStyle: { color: GRID_LINE_COLOR } },
  axisTick: { show: false },
  axisLabel: { color: AXIS_TEXT_COLOR, fontSize: 11 },
  splitLine: { lineStyle: { color: GRID_LINE_COLOR, type: "dashed" as const } },
};

type ItemParam = { dataIndex: number };
type AxisParam = { axisValue: string; seriesName: string; value: unknown; marker: string };

function asItem(params: unknown): ItemParam {
  return params as ItemParam;
}

function asAxisList(params: unknown): AxisParam[] {
  return (Array.isArray(params) ? params : [params]) as AxisParam[];
}

function axisValue(item: AxisParam): number | null {
  const value = item.value;
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && typeof (value as { value?: unknown }).value === "number") return (value as { value: number }).value;
  return null;
}

function colorFor(value: number | null): string {
  if (value === null || value === 0) return FLAT_COLOR;
  return value > 0 ? UP_COLOR : DOWN_COLOR;
}

/** 排行用的行：按指标值升序（类目轴首项在最下，最大值落在最上），没有值的行不参与。 */
export function rankedRows(rows: ReviewRowSummary[], metricKey: string): ReviewRowSummary[] {
  return rows
    .filter((row) => row.values[metricKey] !== null)
    .sort((left, right) => (left.values[metricKey] ?? 0) - (right.values[metricKey] ?? 0));
}

/** 当日排行：横向条形，红涨绿跌；标记行降透明度并在提示里说明。 */
export function rankOption(input: { rows: ReviewRowSummary[]; metric: ReviewColumn }): ReviewChartOption {
  const { metric } = input;
  const key = metric.key;
  const sorted = input.rows;
  return {
    backgroundColor: "transparent",
    textStyle: { fontFamily: FONT_FAMILY },
    grid: { left: 8, right: 72, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      ...baseTooltip,
      formatter: (params: unknown) => {
        const row = sorted[asItem(params).dataIndex];
        if (!row) return "";
        return `${row.name}  ${row.date}\n${metric.label}：${formatValue(row.values[key])} ${metric.unit ?? ""}${row.flags.length > 0 ? "\n（该行与表头布局不一致，仅部分还原）" : ""}`;
      },
    },
    xAxis: {
      type: "value",
      ...baseAxisStyle,
      axisLabel: { ...baseAxisStyle.axisLabel },
    },
    yAxis: {
      type: "category",
      data: sorted.map((row) => row.name),
      ...baseAxisStyle,
      splitLine: { show: false },
      axisLabel: { ...baseAxisStyle.axisLabel, fontSize: 12, color: "#202123" },
    },
    series: [
      {
        type: "bar",
        data: sorted.map((row) => ({
          value: row.values[key],
          itemStyle: { color: colorFor(row.values[key]), borderRadius: [0, 4, 4, 0], opacity: row.flags.length > 0 ? 0.45 : 1 },
        })),
        barMaxWidth: 18,
        label: {
          show: true,
          position: "right",
          color: "#303632",
          fontSize: 12,
          formatter: (params: unknown) => formatValue(sorted[asItem(params).dataIndex]?.values[key] ?? null),
        },
      },
    ],
  };
}

/** 行业趋势：每个选中行业一条折线，日期为横轴；缺数据的交易日断开。 */
export function trendOption(input: { dates: string[]; rows: ReviewRowSummary[]; names: string[]; metric: ReviewColumn }): ReviewChartOption {
  const { dates, rows, names, metric } = input;
  const key = metric.key;
  const byKey = new Map<string, ReviewRowSummary>();
  for (const row of rows) byKey.set(`${row.date}|${row.name}`, byKey.get(`${row.date}|${row.name}`) ?? row);
  const series: LineSeriesOption[] = names.map((name, index) => ({
    type: "line",
    name,
    // 没记录的交易日断开（null），不画成 0；有标记的行把点画淡，与排行、热度图一致。
    data: dates.map((date) => {
      const row = byKey.get(`${date}|${name}`);
      if (!row || row.values[key] === null) return null;
      return row.flags.length > 0 ? { value: row.values[key], itemStyle: { opacity: 0.45 } } : row.values[key];
    }),
    connectNulls: false,
    showSymbol: true,
    symbolSize: 6,
    itemStyle: { color: SERIES_COLORS[index % SERIES_COLORS.length] },
    lineStyle: { width: 2 },
    emphasis: { focus: "series" },
  }));
  return {
    backgroundColor: "transparent",
    textStyle: { fontFamily: FONT_FAMILY },
    color: SERIES_COLORS,
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: {
      ...baseTooltip,
      trigger: "axis",
      formatter: (params: unknown) => {
        const list = asAxisList(params);
        const head = list[0]?.axisValue ?? "";
        const lines = list.map((item) => `${item.marker}${item.seriesName}  ${formatValue(axisValue(item))}`);
        return [head, ...lines].join("\n");
      },
    },
    legend: {
      type: "scroll",
      top: 0,
      left: 0,
      textStyle: { color: "#303632", fontSize: 12 },
      itemWidth: 14,
      itemHeight: 8,
    },
    xAxis: { type: "category", data: dates.map((date) => date.slice(5)), boundaryGap: false, ...baseAxisStyle, splitLine: { show: false } },
    yAxis: { type: "value", ...baseAxisStyle, scale: true },
    // 交易日多时允许双指缩放；不接管单指拖动，页面照常上下滚动。
    dataZoom: dates.length > 30 ? [{ type: "inside", xAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: true, moveOnMouseMove: false, moveOnMouseWheel: false }] : undefined,
    series,
  };
}

/** 行业×日期热力图：红正绿负，没入榜的格子留空；标记行降透明度并在提示里说明。 */
export function heatmapOption(input: { dates: string[]; rows: ReviewRowSummary[]; names: string[]; metric: ReviewColumn }): ReviewChartOption {
  const { dates, rows, names, metric } = input;
  const key = metric.key;
  const dateIndex = new Map(dates.map((date, index) => [date, index]));
  const nameIndex = new Map(names.map((name, index) => [name, index]));
  const cells = rows
    .filter((row) => nameIndex.has(row.name) && dateIndex.has(row.date) && row.values[key] !== null)
    .map((row) => ({
      value: [dateIndex.get(row.date) as number, nameIndex.get(row.name) as number, row.values[key] as number],
      flagged: row.flags.length > 0,
    }));
  let max = 0;
  for (const cell of cells) max = Math.max(max, Math.abs(cell.value[2]));
  return {
    backgroundColor: "transparent",
    textStyle: { fontFamily: FONT_FAMILY },
    grid: { left: 8, right: 8, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      ...baseTooltip,
      formatter: (params: unknown) => {
        const cell = cells[asItem(params).dataIndex];
        if (!cell) return "";
        const date = dates[cell.value[0]];
        const name = names[cell.value[1]];
        return `${name}  ${date}\n${metric.label}：${formatValue(cell.value[2])} ${metric.unit ?? ""}${cell.flagged ? "\n（该行与表头布局不一致，仅部分还原）" : ""}`;
      },
    },
    xAxis: { type: "category", data: dates.map((date) => date.slice(5)), ...baseAxisStyle, splitLine: { show: false }, axisLabel: { ...baseAxisStyle.axisLabel, interval: 0, rotate: dates.length > 10 ? 45 : 0 } },
    yAxis: { type: "category", data: names, inverse: true, ...baseAxisStyle, splitLine: { show: false }, axisLabel: { ...baseAxisStyle.axisLabel, fontSize: 11, color: "#303632" } },
    // 以 0 为中心对称取值：同样的正负幅度对应同样的深浅。
    visualMap: { show: false, type: "continuous", min: -max, max, inRange: { color: [DOWN_COLOR, "#f3f5f3", UP_COLOR] } },
    series: [
      {
        type: "heatmap",
        data: cells.map((cell) => ({ value: cell.value, itemStyle: cell.flagged ? { opacity: 0.45 } : undefined })),
        label: { show: false },
        itemStyle: { borderColor: "#fff", borderWidth: 1 },
        emphasis: { itemStyle: { borderColor: "#202123", borderWidth: 1.5 } },
      },
    ],
  };
}

/** 热力图最小列宽，容器按它设置宽度后可横向滚动。 */
export function heatmapWidth(dates: string[]): number {
  return Math.max(dates.length * 30, 320);
}

export const SERIES_COLORS = ["#365b40", "#d64545", "#3b6ea5", "#b7791f", "#6b5b95", "#2f9e6e"];
