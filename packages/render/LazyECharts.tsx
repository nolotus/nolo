import React, { useEffect, useRef } from "react";

export interface LazyEChartsProps {
  option: Record<string, unknown>;
  theme?: string | Record<string, unknown>;
  notMerge?: boolean;
  lazyUpdate?: boolean;
  style?: React.CSSProperties;
  className?: string;
  opts?: Record<string, unknown>;
  onEvents?: Record<string, (params: unknown, instance: unknown) => void>;
  onChartReady?: (instance: unknown) => void;
}

export const LazyECharts = React.lazy(async () => {
  const echarts = await import("echarts");
  const EChartsWrapper: React.FC<LazyEChartsProps> = ({
    option,
    theme,
    notMerge = false,
    lazyUpdate = false,
    style,
    className,
    opts,
    onEvents,
    onChartReady,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      echarts.getInstanceByDom(el)?.dispose();
      const chart = echarts.init(el, theme as any, opts as any);
      chartRef.current = chart;
      onChartReady?.(chart);

      const resizeObserver =
        typeof ResizeObserver !== "undefined"
          ? new ResizeObserver(() => chart.resize())
          : null;
      resizeObserver?.observe(el);

      return () => {
        resizeObserver?.disconnect();
        chart.dispose();
        chartRef.current = null;
      };
    }, [theme]);

    useEffect(() => {
      const chart = chartRef.current;
      if (!chart || !option) return;
      chart.setOption(option as any, notMerge, lazyUpdate);
    }, [option, notMerge, lazyUpdate, theme]);

    useEffect(() => {
      const chart = chartRef.current;
      if (!chart || !onEvents) return;
      const bound: Array<[string, (params: unknown) => void]> = [];
      for (const [eventName, handler] of Object.entries(onEvents)) {
        if (typeof handler !== "function") continue;
        const wrapped = (params: unknown) => handler(params, chart);
        chart.on(eventName, wrapped);
        bound.push([eventName, wrapped]);
      }
      return () => {
        for (const [eventName, wrapped] of bound) {
          chart.off(eventName, wrapped);
        }
      };
    }, [onEvents, theme]);

    return (
      <div
        ref={containerRef}
        className={className}
        style={{ height: 300, ...style }}
      />
    );
  };
  return { default: EChartsWrapper };
});
