"use client";

import { useMemo } from "react";

import type { ReviewColumnSpec, ReviewSeries, ReviewTableRow } from "@/lib/protocol";

import { EChart, type ChartClick } from "../EChart";
import { entityLabel, heatmapOption, rankOption, trendOption } from "./model";

interface SelectProps {
  onSelect: (entity: string) => void;
}

/** 排行：某一期里各实体的高低。点一根条选中该实体。 */
export function MethodRankChart({ rows, metric, onSelect }: SelectProps & { rows: ReviewTableRow[]; metric: ReviewColumnSpec }) {
  const option = useMemo(() => rankOption({ rows, metric }), [rows, metric]);
  const height = Math.max(rows.length, 1) * 32 + 24;
  const handleClick = (click: ChartClick) => {
    const sorted = [...rows].sort((a, b) => (b.values[metric.key] ?? -Infinity) - (a.values[metric.key] ?? -Infinity));
    const row = sorted[click.dataIndex];
    if (row) onSelect(entityLabel(row));
  };
  return <EChart option={option} height={height} ariaLabel={`${metric.label}排行`} onSelect={handleClick} />;
}

/** 趋势：同一实体的某个数值列跨周期累积。点一条线选中该实体。 */
export function MethodTrendChart({ series, colorOf, onSelect }: SelectProps & { series: ReviewSeries; colorOf: (entity: string) => string | undefined }) {
  const option = useMemo(() => trendOption({ series, colorOf }), [series, colorOf]);
  const handleClick = (click: ChartClick) => {
    if (click.seriesName) onSelect(click.seriesName);
  };
  return <EChart option={option} height={300} ariaLabel={`${series.label}趋势`} onSelect={handleClick} />;
}

/** 热力图：实体 × 周期。点一个格子选中该实体。 */
export function MethodHeatmapChart({ series, onSelect }: SelectProps & { series: ReviewSeries }) {
  const { option, height } = useMemo(() => heatmapOption({ series, entityCount: 12 }), [series]);
  const magnitude = (line: ReviewSeries["series"][number]) => Math.max(...line.points.map((point) => Math.abs(point.value ?? 0)), 0);
  const order = useMemo(() => [...series.series].sort((a, b) => magnitude(b) - magnitude(a)).slice(0, 12), [series]);
  const handleClick = (click: ChartClick) => {
    const value = click.value as [number, number, number] | undefined;
    const line = value ? order[value[1]] : undefined;
    if (line) onSelect(line.entity);
  };
  return <EChart option={option} height={height} ariaLabel={`${series.label}热度`} onSelect={handleClick} />;
}
