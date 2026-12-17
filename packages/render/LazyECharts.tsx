import React, { useEffect, useMemo, useRef } from "react";
import type { AdaptedChartDatum } from "./tanstackChartAdapter";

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

const CDN_ECHARTS_URL = "https://esm.sh/echarts@6.1.0";

type EChartsLikeInstance = {
  setOption: (option: unknown, notMerge?: boolean, lazyUpdate?: boolean) => void;
  resize: () => void;
  dispose: () => void;
  on: (eventName: string, handler: (params: unknown) => void) => void;
  off: (eventName: string, handler: (params: unknown) => void) => void;
};

type EChartsLikeModule = {
  init: (
    el: HTMLElement,
    theme?: unknown,
    opts?: unknown,
  ) => EChartsLikeInstance;
  getInstanceByDom: (el: HTMLElement) => EChartsLikeInstance | undefined;
};

let cdnEChartsPromise: Promise<EChartsLikeModule> | null = null;

function loadBrowserCdnECharts(): Promise<EChartsLikeModule> {
  if (!cdnEChartsPromise) {
    // Dynamic remote ESM fallback only for exotic ECharts options (radar/gauge/geo)
    // in legacy iframe artifacts, keeping echarts out of local node_modules & bundles.
    const dynamicImport = new Function("u", "return import(u)") as (
      url: string,
    ) => Promise<EChartsLikeModule>;
    cdnEChartsPromise = dynamicImport(CDN_ECHARTS_URL).catch((err) => {
      cdnEChartsPromise = null;
      throw err;
    });
  }
  return cdnEChartsPromise;
}

function resolveHeight(style?: React.CSSProperties): number {
  const raw = style?.height;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 300;
}

const CdnEChartsFallback: React.FC<LazyEChartsProps> = ({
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
  const chartRef = useRef<EChartsLikeInstance | null>(null);

  useEffect(() => {
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    const bound: Array<[string, (params: unknown) => void]> = [];

    loadBrowserCdnECharts()
      .then((echarts) => {
        if (cancelled) return;
        const el = containerRef.current;
        if (!el) return;
        echarts.getInstanceByDom(el)?.dispose();
        const chart = echarts.init(el, theme, opts);
        chartRef.current = chart;
        onChartReady?.(chart);
        if (option) {
          chart.setOption(option, notMerge, lazyUpdate);
        }
        if (onEvents) {
          for (const [eventName, handler] of Object.entries(onEvents)) {
            if (typeof handler !== "function") continue;
            const wrapped = (params: unknown) => handler(params, chart);
            chart.on(eventName, wrapped);
            bound.push([eventName, wrapped]);
          }
        }
        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(() => chart.resize());
          resizeObserver.observe(el);
        }
      })
      .catch(() => {
        // Ignore network/SSR fallback errors; container stays gracefully empty.
      });

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      const chart = chartRef.current;
      if (chart) {
        for (const [eventName, wrapped] of bound) {
          chart.off(eventName, wrapped);
        }
        chart.dispose();
        chartRef.current = null;
      }
    };
  }, [theme, option, notMerge, lazyUpdate, onEvents, opts, onChartReady]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ height: 300, ...style }}
    />
  );
};

export const LazyECharts = React.lazy(async () => {
  const [{ Chart }, { buildTanStackChartDefinition }] = await Promise.all([
    import("@tanstack/charts/react"),
    import("./tanstackChartAdapter"),
  ]);

  const TanStackChartWrapper: React.FC<LazyEChartsProps> = (props) => {
    const { option, style, className, onEvents, onChartReady } = props;
    const adapted = useMemo(
      () => buildTanStackChartDefinition(option),
      [option],
    );

    useEffect(() => {
      if (adapted && onChartReady) {
        onChartReady({ engine: "tanstack-charts" });
      }
    }, [adapted, onChartReady]);

    if (!adapted) {
      return <CdnEChartsFallback {...props} />;
    }

    const height = resolveHeight(style);
    const handleSelect = onEvents?.click
      ? (point: { datum?: AdaptedChartDatum } | null) => {
          const datum = point?.datum;
          if (!datum) return;
          const name = datum.category ?? datum.name;
          onEvents.click(
            {
              name,
              value: datum.value ?? [datum.x, datum.y],
              seriesName: datum.series,
              data: datum,
            },
            null,
          );
        }
      : undefined;

    return (
      <div className={className} style={{ width: "100%", ...style }}>
        <Chart
          definition={adapted.definition}
          height={height}
          ariaLabel={adapted.ariaLabel}
          onSelect={handleSelect}
        />
      </div>
    );
  };

  return { default: TanStackChartWrapper };
});
