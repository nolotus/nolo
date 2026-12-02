// packages/render/table/TableChartView.tsx
// 原生图表视图组件：使用按需加载的 LazyECharts 渲染 Bar/Line/Pie/Scatter，
// 并显式展示数据完整性（isComplete / sampledRowCount / totalRowCount / truncationWarning）。

import React, { Suspense, useMemo } from "react";
import type { TableChartViewConfig, TableMeta } from "./types";
import { buildChartViewData } from "./chartViewEngine";
import type { ViewCoverage } from "./viewCompleteness";
import { LazyECharts } from "./LazyECharts";

const TABLE_CHART_RENDER_OPTIONS = { renderer: "svg" };

export interface TableChartViewProps {
  tableMeta: Pick<TableMeta, "columns" | "displayName" | "tableId">;
  rows: Record<string, unknown>[];
  config: TableChartViewConfig;
  completeness?: ViewCoverage;
  height?: number;
  onSelectCategory?: (category: string) => void;
}

export const TableChartView: React.FC<TableChartViewProps> = ({
  tableMeta,
  rows,
  config,
  completeness,
  height = 340,
  onSelectCategory,
}) => {
  const chartData = useMemo(
    () => buildChartViewData(tableMeta, rows, config, completeness),
    [tableMeta, rows, config, completeness],
  );

  const onEvents = useMemo(
    () =>
      onSelectCategory
        ? {
            click: (params: unknown) => {
              const name = (params as any)?.name;
              if (typeof name === "string" && name) {
                onSelectCategory(name);
              }
            },
          }
        : undefined,
    [onSelectCategory],
  );

  const hasData =
    config.chartType === "scatter"
      ? chartData.scatterPoints.length > 0
      : chartData.points.length > 0;

  return (
    <div className="table-native-view table-chart-view" data-testid="table-chart-view">
      {!chartData.completeness.isComplete && chartData.completeness.truncationWarning && (
        <div
          className="table-native-view__notice table-native-view__notice--warn"
          data-testid="table-chart-truncation-warning"
          role="alert"
        >
          {chartData.completeness.truncationWarning}
        </div>
      )}

      {chartData.categoryTruncation && (
        <div className="table-native-view__notice table-native-view__notice--warn"
          data-testid="table-chart-category-warning" role="alert">
          仅展示 {chartData.categoryTruncation.displayed} / {chartData.categoryTruncation.total} 个类别。
          {config.chartType === "pie" && "饼图百分比仅按展示类别计算，不代表全部类别的占比。"}
        </div>
      )}

      {hasData ? (
        <div className="table-chart-view__canvas">
          <Suspense
            fallback={
              <div className="table-native-view__loading" data-testid="table-chart-loading">
                正在按需加载图表引擎...
              </div>
            }
          >
            <LazyECharts
              option={chartData.echartsOption}
              notMerge
              opts={TABLE_CHART_RENDER_OPTIONS}
              style={{ height }}
              onEvents={onEvents}
            />
          </Suspense>
        </div>
      ) : (
        <div className="table-native-view__empty" data-testid="table-chart-empty">
          暂无可用于 {chartData.chartType} 图表的有效数据
        </div>
      )}

      <div className="table-chart-view__footer" data-testid="table-chart-completeness-meta">
        <span>
          维度：{chartData.dimensionLabel} · 指标：{chartData.metricLabel}
        </span>
        <span>
          {chartData.completeness.isComplete
            ? `完整查询结果（${chartData.completeness.sampledRowCount} 行）`
            : `部分数据（已采样 ${chartData.completeness.sampledRowCount}${
                chartData.completeness.totalRowCount !== null
                  ? ` / ${chartData.completeness.totalRowCount}`
                  : ""
              } 行${
                chartData.completeness.queryLimit !== null
                  ? `，limit=${chartData.completeness.queryLimit}`
                  : ""
              }）`}
        </span>
      </div>
    </div>
  );
};

export default TableChartView;
