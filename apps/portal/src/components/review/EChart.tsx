"use client";

import { useEffect, useRef } from "react";

import { echarts, type ReviewChartOption } from "./echarts";

export interface ChartClick {
  componentType?: string;
  seriesName?: string;
  name?: string;
  dataIndex: number;
  value?: unknown;
}

interface EChartProps {
  option: ReviewChartOption;
  height: number;
  /** 需要固定宽度时传入（热力图在可横向滚动的容器里）；不传则随父容器宽度。 */
  width?: number;
  ariaLabel: string;
  onSelect?: (click: ChartClick) => void;
}

/**
 * 薄封装：挂载时初始化、随外层尺寸 resize、option 变化即重绘、卸载时销毁。
 *
 * 尺寸监听挂在包裹层而不是 ECharts 的容器上：ECharts 会把容器的宽高写成内联像素，
 * 视口变窄时容器尺寸被钉住不再变化，监听它永远不触发，图就会停在旧宽度撑破页面。
 */
export function EChart({ option, height, width, ariaLabel, onSelect }: EChartProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);
  // 点击回调每次提交后更新到引用里：图表只绑定一次点击处理器，不必随回调变化而重新绑定
  const onSelectRef = useRef(onSelect);
  useEffect(() => { onSelectRef.current = onSelect; });

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const container = containerRef.current;
    if (!wrapper || !container) return;
    const chart = echarts.init(container, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    chart.on("click", (params: unknown) => {
      // 触屏上点一下提示会一直停着；点击同时会打开明细，先把提示收起，避免浮在弹层上。
      chart.dispatchAction({ type: "hideTip" });
      const handler = onSelectRef.current;
      if (handler && typeof params === "object" && params !== null) handler(params as ChartClick);
    });
    const observer = new ResizeObserver(() => chart.resize({ width: wrapper.clientWidth, height: wrapper.clientHeight }));
    observer.observe(wrapper);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  // isolate 给图表一个独立层叠上下文：ECharts 的悬浮提示 z-index 极高，
  // 不隔离的话会压在明细弹层的遮罩上。
  return (
    <div ref={wrapperRef} role="img" aria-label={ariaLabel} className="isolate" style={{ height, ...(width ? { width } : {}) }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
