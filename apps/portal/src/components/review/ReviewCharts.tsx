import { useCallback, useMemo } from "react";

import type { ReviewColumn, ReviewRowSummary } from "@/lib/protocol";

import { EChart, type ChartClick } from "./EChart";
import { heatmapOption, heatmapWidth, rankOption, rankedRows, trendOption } from "./review-data";

interface ChartProps {
  metric: ReviewColumn;
  onSelect: (date: string, name: string) => void;
}

/** 当日排行：点某根条打开该行业当天的明细。 */
export function RankChart({ rows, metric, onSelect }: ChartProps & { rows: ReviewRowSummary[] }) {
  const sorted = useMemo(() => rankedRows(rows, metric.key), [rows, metric.key]);
  const option = useMemo(() => rankOption({ rows: sorted, metric }), [sorted, metric]);
  const handleClick = useCallback((click: ChartClick) => {
    const row = sorted[click.dataIndex];
    if (row) onSelect(row.date, row.name);
  }, [sorted, onSelect]);
  return (
    <EChart
      option={option}
      height={Math.max(sorted.length, 1) * 34 + 24}
      ariaLabel={`${metric.label}当日行业排行`}
      onSelect={handleClick}
    />
  );
}

/** 行业趋势：点某个点打开该行业那天的明细。 */
export function TrendChart({ dates, rows, names, metric, onSelect }: ChartProps & { dates: string[]; rows: ReviewRowSummary[]; names: string[] }) {
  const option = useMemo(() => trendOption({ dates, rows, names, metric }), [dates, rows, names, metric]);
  const handleClick = useCallback((click: ChartClick) => {
    const date = dates[click.dataIndex];
    if (date && click.seriesName) onSelect(date, click.seriesName);
  }, [dates, onSelect]);
  return <EChart option={option} height={300} ariaLabel={`${metric.label}行业趋势`} onSelect={handleClick} />;
}

/** 行业×日期热力图：容器可横向滚动，图宽随交易日数增长。 */
export function HeatmapChart({ dates, rows, names, metric, onSelect }: ChartProps & { dates: string[]; rows: ReviewRowSummary[]; names: string[] }) {
  const option = useMemo(() => heatmapOption({ dates, rows, names, metric }), [dates, rows, names, metric]);
  const handleClick = useCallback((click: ChartClick) => {
    const value = click.value as number[] | undefined;
    if (!value) return;
    const date = dates[value[0]];
    const name = names[value[1]];
    if (date && name) onSelect(date, name);
  }, [dates, names, onSelect]);
  return (
    <EChart
      option={option}
      width={heatmapWidth(dates)}
      height={Math.max(names.length, 1) * 22 + 60}
      ariaLabel={`${metric.label}行业与日期热度`}
      onSelect={handleClick}
    />
  );
}
