import {
  barY,
  defineChart,
  dot,
  group,
  lineY,
  type DomChartDefinition,
} from "@tanstack/charts";
import { colorLegend } from "@tanstack/charts/legend";
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scalePoint } from "@tanstack/charts/scales/point";
import { tooltip } from "@tanstack/charts/tooltip";

type AnyRecord = Record<string, unknown>;

export interface AdaptedChartDatum {
  category?: string;
  name?: string;
  series?: string;
  value?: number;
  x?: number;
  y?: number;
  rowDbKey?: string;
}

export interface AdaptedTanStackChart {
  definition: DomChartDefinition<any, any, any>;
  ariaLabel: string;
}

function asRecord(value: unknown): AnyRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as AnyRecord)
    : null;
}

function asAxisRecord(value: unknown): AnyRecord | null {
  if (Array.isArray(value)) return asRecord(value[0]);
  return asRecord(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractAxisLabel(axis: AnyRecord | null): string | undefined {
  return typeof axis?.name === "string" && axis.name.trim()
    ? axis.name.trim()
    : undefined;
}

function extractTitle(option: AnyRecord): string | undefined {
  const title = asAxisRecord(option.title);
  if (typeof title?.text === "string" && title.text.trim()) {
    return title.text.trim();
  }
  return undefined;
}

function hasLegend(option: AnyRecord): boolean {
  if (option.legend === undefined || option.legend === false || option.legend === null) {
    return false;
  }
  const legendObj = asAxisRecord(option.legend);
  if (legendObj && legendObj.show === false) return false;
  return true;
}

/**
 * Adapts standard ECharts option payloads (bar, line, scatter, pie/donut)
 * into a native @tanstack/charts definition.
 * Returns null for exotic ECharts chart types (e.g. radar, gauge, geo, candlestick)
 * so callers can fall back to the browser CDN ECharts runtime.
 */
export function buildTanStackChartDefinition(
  option: Record<string, unknown> | null | undefined,
): AdaptedTanStackChart | null {
  if (!option || typeof option !== "object" || Array.isArray(option)) return null;

  const rawSeries = Array.isArray(option.series)
    ? option.series
    : option.series
      ? [option.series]
      : [];
  const seriesList = rawSeries
    .map(asRecord)
    .filter((item): item is AnyRecord => item !== null);

  if (seriesList.length === 0) return null;

  if (
    option.radar ||
    option.geo ||
    option.calendar ||
    option.parallel ||
    option.visualMap ||
    option.polar
  ) {
    return null;
  }

  const types = new Set(
    seriesList.map((s) => (typeof s.type === "string" ? s.type : "")),
  );
  const title = extractTitle(option);

  // 1. Pie / Donut
  if (seriesList.length === 1 && types.has("pie")) {
    const pieSeries = seriesList[0];
    const rawData = Array.isArray(pieSeries.data) ? pieSeries.data : [];
    const rows: Array<{ name: string; value: number }> = [];
    let totalValue = 0;
    for (let i = 0; i < rawData.length; i++) {
      const item = asRecord(rawData[i]);
      if (!item) continue;
      const val = toFiniteNumber(item.value);
      if (val === null || val < 0) continue;
      const name =
        typeof item.name === "string" && item.name.trim()
          ? item.name
          : `Item ${i + 1}`;
      totalValue += val;
      rows.push({ name, value: val });
    }
    if (rows.length === 0 || totalValue <= 0) return null;

    const isDonut = Array.isArray(pieSeries.radius) && pieSeries.radius.length === 2;
    const slices = pie(rows, { value: "value" });
    const definition = defineChart({
      marks: [
        polar({
          inset: 8,
          radiusRatio: 0.82,
          marks: [
            radialArc(slices, {
              innerRadius: isDonut ? ({ radius }) => radius * 0.5 : 0,
              cornerRadius: 3,
              color: "name",
              key: "name",
            }),
          ],
          scales: {
            angle: null,
            radius: null,
          },
        }),
      ],
      scales: {
        x: null,
        y: null,
      },
      ...(hasLegend(option) ? { layers: [colorLegend({ placement: "bottom" })] } : {}),
      tooltip,
    });

    const seriesName =
      typeof pieSeries.name === "string" && pieSeries.name.trim()
        ? pieSeries.name.trim()
        : undefined;
    return {
      definition,
      ariaLabel: title || seriesName || "Pie chart",
    };
  }

  // 2. Scatter
  if (types.size === 1 && types.has("scatter")) {
    const xAxis = asAxisRecord(option.xAxis);
    const yAxis = asAxisRecord(option.yAxis);
    const xLabel = extractAxisLabel(xAxis);
    const yLabel = extractAxisLabel(yAxis);

    const rows: Array<{
      x: number;
      y: number;
      name: string;
      series: string;
      rowDbKey?: string;
    }> = [];

    for (let sIdx = 0; sIdx < seriesList.length; sIdx++) {
      const s = seriesList[sIdx];
      const seriesName =
        typeof s.name === "string" && s.name.trim()
          ? s.name.trim()
          : `Series ${sIdx + 1}`;
      const rawData = Array.isArray(s.data) ? s.data : [];
      for (let i = 0; i < rawData.length; i++) {
        const entry = rawData[i];
        let x: number | null = null;
        let y: number | null = null;
        let name = `${i + 1}`;
        let rowDbKey: string | undefined;

        if (Array.isArray(entry) && entry.length >= 2) {
          x = toFiniteNumber(entry[0]);
          y = toFiniteNumber(entry[1]);
        } else {
          const obj = asRecord(entry);
          if (obj && Array.isArray(obj.value) && obj.value.length >= 2) {
            x = toFiniteNumber(obj.value[0]);
            y = toFiniteNumber(obj.value[1]);
            if (typeof obj.name === "string" && obj.name) name = obj.name;
            if (typeof obj.rowDbKey === "string") rowDbKey = obj.rowDbKey;
          }
        }
        if (x === null || y === null) continue;
        rows.push({ x, y, name, series: seriesName, rowDbKey });
      }
    }

    if (rows.length === 0) return null;
    const multiSeries = seriesList.length > 1;
    const definition = defineChart({
      marks: [
        dot(rows, {
          x: "x",
          y: "y",
          r: 5,
          ...(multiSeries ? { color: "series" } : {}),
        }),
      ],
      scales: {
        x: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          ...(xLabel ? { axis: { label: xLabel } } : {}),
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          ...(yLabel ? { axis: { label: yLabel } } : {}),
        },
      },
      ...(multiSeries && hasLegend(option)
        ? { layers: [colorLegend({ placement: "bottom" })] }
        : {}),
      tooltip,
    });

    return {
      definition,
      ariaLabel: title || yLabel || "Scatter chart",
    };
  }

  // 3. Cartesian Bar / Line (single or multi-series)
  for (const t of types) {
    if (t !== "bar" && t !== "line") return null;
  }

  const xAxis = asAxisRecord(option.xAxis);
  const yAxis = asAxisRecord(option.yAxis);
  if (!xAxis || !Array.isArray(xAxis.data) || xAxis.data.length === 0) {
    return null;
  }

  const categories = xAxis.data.map((c) => String(c ?? ""));
  const xLabel = extractAxisLabel(xAxis);
  const yLabel = extractAxisLabel(yAxis);

  const barRows: Array<{ category: string; series: string; value: number }> = [];
  const lineRows: Array<{ category: string; series: string; value: number }> = [];
  const barSeriesNames = new Set<string>();

  for (let sIdx = 0; sIdx < seriesList.length; sIdx++) {
    const s = seriesList[sIdx];
    const sType = s.type === "line" ? "line" : "bar";
    const seriesName =
      typeof s.name === "string" && s.name.trim()
        ? s.name.trim()
        : `Series ${sIdx + 1}`;
    const rawData = Array.isArray(s.data) ? s.data : [];

    for (let i = 0; i < categories.length; i++) {
      const rawPoint = rawData[i];
      const val =
        asRecord(rawPoint) !== null
          ? toFiniteNumber((rawPoint as AnyRecord).value)
          : toFiniteNumber(rawPoint);
      if (val === null) continue;
      const point = { category: categories[i], series: seriesName, value: val };
      if (sType === "bar") {
        barSeriesNames.add(seriesName);
        barRows.push(point);
      } else {
        lineRows.push(point);
      }
    }
  }

  if (barRows.length === 0 && lineRows.length === 0) return null;

  const multiSeries = seriesList.length > 1;
  const marks: any[] = [];
  if (barRows.length > 0) {
    marks.push(
      barY(barRows, {
        x: "category",
        y: "value",
        ...(multiSeries ? { color: "series" } : {}),
        ...(barSeriesNames.size > 1 ? { layout: group() } : {}),
      }),
    );
  }
  if (lineRows.length > 0) {
    marks.push(
      lineY(lineRows, {
        x: "category",
        y: "value",
        ...(multiSeries ? { color: "series" } : {}),
        points: true,
      }),
    );
  }

  const useBandScale = barRows.length > 0;
  const definition = defineChart({
    marks,
    scales: {
      x: {
        scale: () =>
          useBandScale ? scaleBand().padding(0.22) : scalePoint().padding(0.2),
        ...(xLabel ? { axis: { label: xLabel } } : {}),
      },
      y: {
        scale: scaleLinear,
        nice: true,
        grid: true,
        ...(yLabel ? { axis: { label: yLabel } } : {}),
      },
    },
    ...(multiSeries && hasLegend(option)
      ? { layers: [colorLegend({ placement: "bottom" })] }
      : {}),
    tooltip,
  });

  return {
    definition,
    ariaLabel: title || yLabel || (useBandScale ? "Bar chart" : "Line chart"),
  };
}
