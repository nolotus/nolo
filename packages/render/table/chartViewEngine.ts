// 文件: render/table/chartViewEngine.ts
//
// Pure Chart View aggregation, ECharts option builder, and data completeness tracker.
// Never imports ECharts so it can be unit-tested and used server/agent-side at zero bundle cost.

import type {
  TableChartAggregation,
  TableChartViewConfig,
  TableDataCompleteness,
  TableMeta,
} from "./types";

import { computeViewCompleteness, type ViewCoverage } from "./viewCompleteness";

export { computeViewCompleteness as computeChartCompleteness, type ViewCompletenessInput as ChartCompletenessInput } from "./viewCompleteness";

export interface ChartCategoryPoint {
  category: string;
  value: number;
  rowCount: number;
  series?: string;
}

export interface ChartScatterPoint {
  x: number;
  y: number;
  label: string;
  rowDbKey: string;
  series?: string;
}

export interface ChartViewDataResult {
  chartType: TableChartViewConfig["chartType"];
  dimensionLabel: string;
  metricLabel: string;
  aggregation: TableChartAggregation;
  categories: string[];
  categoryTruncation: { displayed: number; total: number } | null;
  points: ChartCategoryPoint[];
  scatterPoints: ChartScatterPoint[];
  skippedNullCount: number;
  completeness: TableDataCompleteness;
  echartsOption: Record<string, unknown>;
  warnings: string[];
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function aggregateValues(
  values: number[],
  rowCount: number,
  aggregation: TableChartAggregation,
): number {
  switch (aggregation) {
    case "count":
      return rowCount;
    case "sum":
      return values.reduce((acc, v) => acc + v, 0);
    case "avg": {
      if (values.length === 0) return 0;
      const sum = values.reduce((acc, v) => acc + v, 0);
      if (Number.isFinite(sum)) return sum / values.length;
      // Fallback when sum overflows Number.MAX_VALUE on large finite inputs
      return values.reduce((acc, v) => acc + v / values.length, 0);
    }
    case "min": {
      if (values.length === 0) return 0;
      let min = values[0];
      for (let i = 1; i < values.length; i += 1) {
        if (values[i] < min) min = values[i];
      }
      return min;
    }
    case "max": {
      if (values.length === 0) return 0;
      let max = values[0];
      for (let i = 1; i < values.length; i += 1) {
        if (values[i] > max) max = values[i];
      }
      return max;
    }
  }
}

export function buildChartViewData(
  tableMeta: Pick<TableMeta, "columns" | "displayName" | "tableId">,
  rows: readonly Record<string, unknown>[],
  config: TableChartViewConfig,
  coverage?: ViewCoverage,
): ChartViewDataResult {
  const columns = tableMeta.columns ?? [];
  const dimCol = columns.find((col) => col.id === config.dimensionColumnId);
  const metricCol = config.metricColumnId
    ? columns.find((col) => col.id === config.metricColumnId)
    : undefined;
  const seriesCol = config.seriesColumnId
    ? columns.find((col) => col.id === config.seriesColumnId)
    : undefined;

  const completeness = computeViewCompleteness({ ...coverage, sampledRowCount: rows.length });

  const warnings: string[] = [];
  if (completeness.truncationWarning) {
    warnings.push(completeness.truncationWarning);
  }

  const dimensionLabel = dimCol?.label || dimCol?.name || config.dimensionColumnId;
  const metricLabel =
    config.aggregation === "count" && !metricCol
      ? "行数"
      : `${metricCol?.label || metricCol?.name || config.metricColumnId || ""} (${config.aggregation})`;

  if (!dimCol) {
    warnings.push(`维度列 ID "${config.dimensionColumnId}" 不存在。`);
    return {
      chartType: config.chartType,
      dimensionLabel,
      metricLabel,
      aggregation: config.aggregation,
      categories: [],
      categoryTruncation: null,
      points: [],
      scatterPoints: [],
      skippedNullCount: 0,
      completeness,
      echartsOption: {},
      warnings,
    };
  }

  if (config.aggregation !== "count" && !metricCol) {
    warnings.push(`聚合方式 "${config.aggregation}" 需要有效的数值指标列。`);
    return {
      chartType: config.chartType,
      dimensionLabel,
      metricLabel,
      aggregation: config.aggregation,
      categories: [],
      categoryTruncation: null,
      points: [],
      scatterPoints: [],
      skippedNullCount: 0,
      completeness,
      echartsOption: {},
      warnings,
    };
  }

  let skippedNullCount = 0;

  if (config.chartType === "scatter") {
    const primaryCol = columns.find((c) => c.isPrimary);
    const scatterPoints: ChartScatterPoint[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || typeof row !== "object") {
        skippedNullCount += 1;
        continue;
      }
      const x = toFiniteNumber(row[dimCol.name]);
      const y = metricCol ? toFiniteNumber(row[metricCol.name]) : 1;
      if (x === null || y === null) {
        skippedNullCount += 1;
        continue;
      }
      const rowDbKey = typeof row.dbKey === "string" && row.dbKey ? row.dbKey : `row-${i}`;
      const label =
        primaryCol && row[primaryCol.name] != null
          ? String(row[primaryCol.name])
          : rowDbKey;
      const series =
        seriesCol && row[seriesCol.name] != null ? String(row[seriesCol.name]) : undefined;
      scatterPoints.push({ x, y, label, rowDbKey, series });
    }

    const echartsOption: Record<string, unknown> = {
      tooltip: { trigger: "item" },
      xAxis: { type: "value", name: dimensionLabel },
      yAxis: { type: "value", name: metricLabel },
      series: [
        {
          name: metricLabel,
          type: "scatter",
          data: scatterPoints.map((pt) => ({
            value: [pt.x, pt.y],
            name: pt.label,
            rowDbKey: pt.rowDbKey,
          })),
        },
      ],
    };

    return {
      chartType: config.chartType,
      dimensionLabel,
      metricLabel,
      aggregation: config.aggregation,
      categories: [],
      categoryTruncation: null,
      points: [],
      scatterPoints,
      skippedNullCount,
      completeness,
      echartsOption,
      warnings,
    };
  }

  type Bucket = { values: number[]; rowCount: number; bySeries: Map<string, Bucket> };
  const newBucket = (): Bucket => ({ values: [], rowCount: 0, bySeries: new Map() });
  const buckets = new Map<string, Bucket>();
  const seriesNames = new Set<string>();
  const splitSeries = config.chartType === "pie" ? undefined : seriesCol;
  const label = (raw: unknown) => raw == null || String(raw).trim() === "" ? "（空）" : String(raw);
  const valueOf = (bucket: Bucket) => {
    const raw = aggregateValues(bucket.values, bucket.rowCount, config.aggregation);
    const scaled = raw * 10_000;
    return Number.isFinite(scaled) ? Math.round(scaled) / 10_000 : raw;
  };
  const addValue = (bucket: Bucket, value: number | null) => {
    bucket.rowCount += 1;
    if (value !== null) bucket.values.push(value);
  };

  for (const row of rows) {
    if (!row || typeof row !== "object") {
      skippedNullCount += 1;
      continue;
    }
    const numeric = config.aggregation === "count" ? null : metricCol ? toFiniteNumber(row[metricCol.name]) : null;
    if (config.aggregation !== "count" && numeric === null) {
      skippedNullCount += 1;
      continue;
    }
    const category = label(row[dimCol.name]);
    const bucket = buckets.get(category) ?? newBucket();
    buckets.set(category, bucket);
    addValue(bucket, numeric);
    if (splitSeries) {
      const series = label(row[splitSeries.name]);
      const group = bucket.bySeries.get(series) ?? newBucket();
      bucket.bySeries.set(series, group);
      addValue(group, numeric);
    }
  }

  // Rank and cap dimension categories, not individual (category, series) points.
  const ranked = Array.from(buckets, ([category, bucket]) => ({ category, value: valueOf(bucket), bucket }));
  if (config.sortByValue === "asc") ranked.sort((a, b) => a.value - b.value);
  else if (config.sortByValue === "desc") ranked.sort((a, b) => b.value - a.value);
  const maxCategories =
    typeof config.maxCategories === "number" &&
    Number.isFinite(config.maxCategories) &&
    config.maxCategories >= 1
      ? Math.floor(config.maxCategories)
      : ranked.length;
  const visible = ranked.slice(0, maxCategories);
  const categoryTruncation = visible.length < ranked.length ? { displayed: visible.length, total: ranked.length } : null;
  if (categoryTruncation) {
    warnings.push(`仅展示 ${categoryTruncation.displayed} / ${categoryTruncation.total} 个类别。`);
  }
  const categories = visible.map(({ category }) => category);
  const points: ChartCategoryPoint[] = visible.flatMap(({ category, value, bucket }) => {
    if (!splitSeries) return [{ category, value, rowCount: bucket.rowCount }];
    return Array.from(bucket.bySeries, ([series, group]) => {
      seriesNames.add(series);
      return { category, series, value: valueOf(group), rowCount: group.rowCount };
    });
  });

  let echartsOption: Record<string, unknown>;
  if (config.chartType === "pie") {
    echartsOption = {
      tooltip: { trigger: "item" },
      ...(config.showLegend !== false ? { legend: { bottom: 0 } } : {}),
      series: [
        {
          name: metricLabel,
          type: "pie",
          radius: ["35%", "68%"],
          data: points.map((p) => ({ name: p.category, value: p.value })),
        },
      ],
    };
  } else {
    echartsOption = {
      tooltip: { trigger: "axis" },
      ...(config.showLegend ?? Boolean(splitSeries) ? { legend: { bottom: 0 } } : {}),
      grid: { left: 48, right: 24, top: 28, bottom: 48 },
      xAxis: { type: "category", data: categories, name: dimensionLabel },
      yAxis: { type: "value", name: metricLabel },
      series: (splitSeries ? [...seriesNames] : [metricLabel]).map((name) => ({
        name,
        type: config.chartType,
        data: visible.map(({ value, bucket }) => {
          if (!splitSeries) return value;
          const group = bucket.bySeries.get(name);
          return group ? valueOf(group) : null;
        }),
        smooth: config.chartType === "line",
      })),
    };
  }

  return {
    chartType: config.chartType,
    dimensionLabel,
    metricLabel,
    aggregation: config.aggregation,
    categories,
    categoryTruncation,
    points,
    scatterPoints: [],
    skippedNullCount,
    completeness,
    echartsOption,
    warnings,
  };
}
