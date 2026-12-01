"use client";

import { useEffect, useRef } from "react";

import { echarts, type BacktestChartOption } from "./echarts";

interface EChartProps {
  option: BacktestChartOption;
  height: number;
  ariaLabel: string;
}

/**
 * 薄封装：挂载时初始化、随外层尺寸 resize、option 变化即重绘、卸载时销毁。
 * 尺寸监听挂在包裹层而不是 ECharts 的容器上（容器宽高会被写成内联像素钉住），
 * 与复盘页的 EChart 同一结论，这里保持独立注册集、不互相牵连首屏包。
 */
export function EChart({ option, height, ariaLabel }: EChartProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const container = containerRef.current;
    if (!wrapper || !container) return;
    const chart = echarts.init(container, undefined, { renderer: "canvas" });
    chartRef.current = chart;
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

  // isolate：ECharts 悬浮提示 z-index 极高，不隔离会压住右栏其他层。
  return (
    <div ref={wrapperRef} role="img" aria-label={ariaLabel} className="isolate" style={{ height }}>
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
