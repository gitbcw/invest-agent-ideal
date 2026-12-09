/**
 * 复盘方法页的纯函数部分（T-837）：布局由契约推导，图表配置由结果生成。
 * 这里不计算任何复盘口径——只搬运、排序和着色；没有的数据留空，不补位。
 */
import type {
  ReviewColumnSpec, ReviewItem, ReviewMethodContract, ReviewResultView, ReviewSeries, ReviewTableRow,
} from "@/lib/protocol";
import type { ReviewChartOption } from "@/components/review/echarts";

export const UP_COLOR = "#d64545";
export const DOWN_COLOR = "#2f9e6e";
export const FLAT_COLOR = "#b9c1ba";
export const NEUTRAL_COLOR = "#3b6ea5";
export const SERIES_COLORS = ["#2f5a3a", "#d64545", "#3b6ea5", "#b7791f", "#6b5b95", "#2f9e6e", "#8a6d3b", "#45556c"];

/** 状态的语义来自契约：命中为绿、证伪为红、初始（未决）状态为琥珀，其余中性。没有状态（未跟踪）为灰。 */
export function statusColor(item: ReviewItem, status: string | null): string {
  const spec = item.entries;
  if (status === null || !spec?.statuses) return "#b9c1ba";
  if (status === spec.hit) return DOWN_COLOR;
  if (status === spec.miss) return UP_COLOR;
  if (status === spec.statuses[0]) return "#b7791f";
  return "#8a918d";
}

export const STATUS_NULL_LABEL = "未跟踪";

export function entityLabel(row: ReviewTableRow): string {
  return Object.values(row.entity).join(" · ");
}

export function numericColumns(item: ReviewItem): ReviewColumnSpec[] {
  return (item.table?.columns ?? []).filter((column) => column.type === "number");
}

/** 主指标：实体键与日期之外的第一个数值列。契约没有声明，就取第一个。 */
export function headlineMetric(item: ReviewItem): ReviewColumnSpec | null {
  return numericColumns(item)[0] ?? null;
}

export function formatNumber(value: number | null | undefined, column: Pick<ReviewColumnSpec, "unit"> | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  // 百元级金额仍保留一位小数不够看（55.19 会变成 55.2）；千位以上才去掉小数。
  const digits = Math.abs(value) >= 1000 ? 0 : Math.abs(value) >= 100 ? 1 : 2;
  const shown = value.toFixed(digits);
  const signed = value > 0 ? `+${shown}` : shown;
  return column?.unit ? `${signed}${column.unit}` : signed;
}

export function formatPlain(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(2);
}

/** 数值有正有负时按红涨绿跌着色，否则用单一中性色。 */
function toneRule(values: Array<number | null>): "signed" | "neutral" {
  const present = values.filter((value): value is number => value !== null);
  return present.some((value) => value > 0) && present.some((value) => value < 0) ? "signed" : "neutral";
}

function toneOf(value: number | null, rule: "signed" | "neutral"): string {
  if (rule === "neutral" || value === null) return NEUTRAL_COLOR;
  return value > 0 ? UP_COLOR : value < 0 ? DOWN_COLOR : FLAT_COLOR;
}

const AXIS_TEXT = { color: "#454d47", fontSize: 11 };
const SPLIT_LINE = { lineStyle: { color: "#eef1ee" } };

export function rankOption(input: { rows: ReviewTableRow[]; metric: ReviewColumnSpec }): ReviewChartOption {
  const sorted = [...input.rows].sort((a, b) => (b.values[input.metric.key] ?? -Infinity) - (a.values[input.metric.key] ?? -Infinity));
  const rule = toneRule(sorted.map((row) => row.values[input.metric.key] ?? null));
  const values = sorted.map((row) => row.values[input.metric.key] ?? null);
  return {
    grid: { left: 8, right: 72, top: 12, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]) as Array<{ dataIndex: number; marker: string }>;
        return list.map((entry) => {
          const row = sorted[entry.dataIndex];
          if (!row) return "";
          return `${entry.marker}${entityLabel(row)}　<b>${formatNumber(row.values[input.metric.key] ?? null, input.metric)}</b>`;
        }).join("<br/>");
      },
    },
    xAxis: { type: "value", axisLabel: AXIS_TEXT, splitLine: SPLIT_LINE },
    yAxis: {
      type: "category",
      data: sorted.map(entityLabel),
      inverse: true,
      axisLabel: AXIS_TEXT,
      axisTick: { show: false },
      axisLine: { show: false },
    },
    series: [{
      type: "bar",
      data: values.map((value) => ({ value, itemStyle: { color: toneOf(value, rule), borderRadius: value !== null && value < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0] } })),
      barMaxWidth: 22,
      label: {
        show: true,
        position: "right",
        color: "#454d47",
        fontSize: 11,
        formatter: (params: { dataIndex: number }) => formatPlain(values[params.dataIndex] ?? null),
      },
    }],
  };
}

/** colorOf 取不到颜色时返回 undefined，由这里按序号退回调色板。 */
export function trendOption(input: { series: ReviewSeries; colorOf?: (entity: string) => string | undefined }): ReviewChartOption {
  const rule = toneRule(input.series.series.flatMap((line) => line.points.map((point) => point.value)));
  return {
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: { trigger: "axis", valueFormatter: (value: unknown) => formatNumber(typeof value === "number" ? value : null, input.series) },
    legend: { top: 0, type: "scroll", textStyle: { color: "#454d47", fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
    xAxis: { type: "category", data: input.series.dates.map((date) => date.slice(5)), boundaryGap: false, axisLabel: AXIS_TEXT, axisTick: { show: false } },
    yAxis: { type: "value", axisLabel: AXIS_TEXT, splitLine: SPLIT_LINE, ...(rule === "signed" ? {} : { scale: true }) },
    series: input.series.series.map((line, index) => ({
      type: "line",
      name: line.entity,
      data: line.points.map((point) => point.value),
      connectNulls: false,
      showSymbol: input.series.dates.length <= 24,
      symbolSize: 5,
      lineStyle: { width: 2, color: input.colorOf?.(line.entity) ?? SERIES_COLORS[index % SERIES_COLORS.length] },
      itemStyle: { color: input.colorOf?.(line.entity) ?? SERIES_COLORS[index % SERIES_COLORS.length] },
      emphasis: { focus: "series" },
    })),
  };
}

export function heatmapOption(input: { series: ReviewSeries; entityCount: number }): { option: ReviewChartOption; height: number } {
  // 行取最近一个周期里数值最大的若干实体；没有当期值的排在后面。
  const magnitude = (line: ReviewSeries["series"][number]) => Math.max(...line.points.map((point) => Math.abs(point.value ?? 0)), 0);
  const lines = [...input.series.series].sort((a, b) => magnitude(b) - magnitude(a)).slice(0, input.entityCount);
  const dates = input.series.dates.slice(-24);
  const data: Array<[number, number, number | null]> = [];
  for (const [y, line] of lines.entries()) {
    for (const [x, date] of dates.entries()) {
      const value = line.points.find((point) => point.date === date)?.value ?? null;
      if (value !== null) data.push([x, y, value]);
    }
  }
  const flat = data.map((entry) => entry[2] as number);
  const rule = toneRule(flat);
  const max = Math.max(...flat.map(Math.abs), 1);
  return {
    height: Math.max(lines.length, 1) * 26 + 56,
    option: {
      grid: { left: 8, right: 64, top: 12, bottom: 8, containLabel: true },
      tooltip: {
        formatter: (params: unknown) => {
          const entry = params as { value: [number, number, number] };
          return `${lines[entry.value[1]]?.entity ?? ""}　${dates[entry.value[0]] ?? ""}<br/><b>${formatNumber(entry.value[2], input.series)}</b>`;
        },
      },
      xAxis: { type: "category", data: dates.map((date) => date.slice(5)), axisLabel: { ...AXIS_TEXT, interval: Math.max(0, Math.ceil(dates.length / 8) - 1) }, axisTick: { show: false }, splitArea: { show: false } },
      yAxis: { type: "category", data: lines.map((line) => line.entity), inverse: true, axisLabel: AXIS_TEXT, axisTick: { show: false } },
      visualMap: {
        min: rule === "signed" ? -max : 0,
        max,
        calculable: false,
        // 色标竖放在右侧：横放会压住横轴的日期。
        orient: "vertical",
        right: 0,
        top: "middle",
        itemWidth: 10,
        itemHeight: 110,
        textStyle: { color: "#7a827c", fontSize: 10 },
        ...(rule === "signed"
          ? { inRange: { color: [DOWN_COLOR, "#ffffff", UP_COLOR] } }
          : { inRange: { color: ["#eef3ee", NEUTRAL_COLOR] } }),
      },
      series: [{ type: "heatmap", data, label: { show: lines.length <= 10 && dates.length <= 14, fontSize: 10, color: "#1f2320", formatter: (params: unknown) => { const value = (params as { value?: [number, number, number] }).value; return value ? formatPlain(value[2]) : ""; } } }],
    },
  };
}

// ─── 布局推导 ───

export interface ReviewLayout {
  /** 可出图的根表：有日期键且至少一个数值列，且不是别的表的从属表。 */
  chartTables: ReviewItem[];
  /** 只看当期的表（没有日期键）。 */
  plainTables: ReviewItem[];
  /** 带状态的条目项（不论是否挂载到表上）。 */
  statusItems: ReviewItem[];
  /** 不带状态的条目项。 */
  listItems: ReviewItem[];
  /** 既不是结论、也没有挂载到别的表上的文本项。 */
  textItems: ReviewItem[];
  /** 表的从属表与挂载的条目，按下钻用。 */
  childrenOf: (itemId: string) => { tables: ReviewItem[]; entries: ReviewItem[] };
}

export function deriveLayout(contract: ReviewMethodContract): ReviewLayout {
  const items = contract.items;
  return {
    chartTables: items.filter((item) => item.shape === "table" && item.table?.dateKey && numericColumns(item).length > 0 && !item.table?.parent),
    plainTables: items.filter((item) => item.shape === "table" && (!item.table?.dateKey || numericColumns(item).length === 0) && !item.table?.parent),
    // 带状态的条目一律进状态清单（挂载到表上的同时也在下钻里出现）。
    statusItems: items.filter((item) => item.shape === "entries" && item.entries?.statuses),
    listItems: items.filter((item) => item.shape === "entries" && !item.entries?.statuses && !item.entries?.attachTo),
    textItems: items.filter((item) => item.shape === "text" && !item.conclusion),
    childrenOf: (itemId) => ({
      tables: items.filter((item) => item.table?.parent === itemId),
      entries: items.filter((item) => item.entries?.attachTo === itemId),
    }),
  };
}

/** 指标卡：每个可出图的表给一行数与头条实体；带状态的条目给状态计数与命中。 */
export interface MetricCard { key: string; label: string; value: string; hint: string }

export function metricCards(view: ReviewResultView, layout: ReviewLayout): MetricCard[] {
  const cards: MetricCard[] = [];
  for (const item of layout.chartTables) {
    const rows = view.items.find((candidate) => candidate.itemId === item.itemId)?.rows ?? [];
    const metric = headlineMetric(item);
    const top = [...rows].sort((a, b) => (b.values[metric?.key ?? ""] ?? -Infinity) - (a.values[metric?.key ?? ""] ?? -Infinity))[0];
    cards.push({
      key: `${item.itemId}:count`, label: item.table?.columns.find((column) => column.key === item.table?.entityKey[0])?.label ?? "条目",
      value: String(rows.length), hint: rows.length ? `${metric?.label ?? ""}最高：${top ? entityLabel(top) : "—"}` : "本期没有数据",
    });
  }
  for (const summary of view.statusSummary) {
    const open = summary.byStatus[0]?.count ?? 0;
    const untracked = summary.byStatus.find((entry) => entry.status === null)?.count ?? 0;
    const resolved = summary.hit + summary.miss;
    cards.push({
      key: `${summary.itemId}:status`, label: "待验证",
      value: String(open),
      hint: resolved
        ? `已判定 ${resolved} 条，命中 ${Math.round((summary.hit / resolved) * 100)}%`
        : untracked ? `${untracked} 条尚未判定（历史导入）` : "还没有已判定的条目",
    });
  }
  return cards;
}

/** 卡片标题用实体的名字（如「行业」），不用写给模型看的问句。 */
export function tableTitle(item: ReviewItem): string {
  const key = item.table?.entityKey[0];
  return (key ? item.table?.columns.find((column) => column.key === key)?.label : undefined) ?? item.entries?.fields[0] ?? item.itemId;
}

/** 下钻面板里从属项的小标题：只标出它比父表多出来的那一列（行业 → 公司、行业 → 条件）。 */
export function childTitle(parent: ReviewItem, child: ReviewItem): string {
  const parentKeys = new Set(parent.table?.entityKey ?? []);
  const table = child.table;
  if (table) {
    const labels = table.columns
      .filter((column) => !parentKeys.has(column.key) && column.key !== table.dateKey && column.type === "text")
      .slice(0, 2)
      .map((column) => column.label);
    return labels.join(" / ") || child.itemId;
  }
  const parentLabels = new Set((parent.table?.columns ?? []).filter((column) => parentKeys.has(column.key)).map((column) => column.label));
  // 挂载的条目：第一个字段是用来对上父对象的键（与实体列同名时已被排除，否则也跳过），标题取它之后那个字段。
  const fields = (child.entries?.fields ?? []).filter((field) => !parentLabels.has(field));
  return fields[child.entries?.attachTo ? 1 : 0] ?? fields[0] ?? child.itemId;
}

/** 下钻面板里各小节的标题：从属项的短标签彼此重名时（两个都叫「公司」），改用它的问题前半句。 */
export function childTitles(parent: ReviewItem, children: ReviewItem[]): string[] {
  const labels = children.map((child) => childTitle(parent, child));
  return children.map((child, index) => {
    const label = labels[index];
    // 取不到短标签时退回 itemId，与 childTitle 自己的兜底一致。
    return label && labels.filter((candidate) => candidate === label).length > 1 ? child.question.slice(0, 16) : label ?? child.itemId;
  });
}

export const REVIEW_FREQUENCY_LABEL: Record<ReviewMethodContract["schedule"]["frequency"], string> = {
  trading_days: "交易日", daily: "每天", weekly: "每周", monthly: "每月",
};
