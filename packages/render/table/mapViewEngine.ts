// 文件: render/table/mapViewEngine.ts
//
// Zero-dependency GeoJSON parser, SVG viewport projector, color mapper,
// and pluggable MapRendererProvider contract for Table Map View.

import type {
  TableColumn,
  TableDataCompleteness,
  TableMapTileSourceConfig,
  TableMapViewConfig,
  TableMeta,
} from "./types";
import { computeViewCompleteness, type ViewCoverage } from "./viewCompleteness";

/* --------------------------------------------------------------------------
 * 1. Standard GeoJSON Types (RFC 7946 subset)
 * ------------------------------------------------------------------------*/

export type GeoJsonPosition = [number, number] | [number, number, number];

export type GeoJsonGeometry =
  | { type: "Point"; coordinates: GeoJsonPosition }
  | { type: "MultiPoint"; coordinates: GeoJsonPosition[] }
  | { type: "LineString"; coordinates: GeoJsonPosition[] }
  | { type: "MultiLineString"; coordinates: GeoJsonPosition[][] }
  | { type: "Polygon"; coordinates: GeoJsonPosition[][] }
  | { type: "MultiPolygon"; coordinates: GeoJsonPosition[][][] }
  | { type: "GeometryCollection"; geometries: GeoJsonGeometry[] };

export interface GeoJsonFeature {
  type: "Feature";
  geometry: GeoJsonGeometry | null;
  properties?: Record<string, unknown> | null;
}

export interface GeoJsonFeatureCollection {
  type: "FeatureCollection";
  features: GeoJsonFeature[];
}

export type GeoJsonObject =
  | GeoJsonGeometry
  | GeoJsonFeature
  | GeoJsonFeatureCollection;

/* --------------------------------------------------------------------------
 * 2. GeoJSON Validation & Parsing
 * ------------------------------------------------------------------------*/

function isValidPosition(pos: unknown): pos is GeoJsonPosition {
  if (!Array.isArray(pos) || pos.length < 2) return false;
  const [lon, lat] = pos;
  return (
    typeof lon === "number" &&
    typeof lat === "number" &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function isValidLine(coords: unknown, minLen = 2): coords is GeoJsonPosition[] {
  return (
    Array.isArray(coords) &&
    coords.length >= minLen &&
    coords.every(isValidPosition)
  );
}

function isValidPolygonRings(rings: unknown): rings is GeoJsonPosition[][] {
  return (
    Array.isArray(rings) &&
    rings.length >= 1 &&
    rings.every((ring) => isValidLine(ring, 4))
  );
}

const MAX_GEOJSON_NESTING_DEPTH = 32;

export function isValidGeoJsonGeometry(value: unknown, depth = 0): value is GeoJsonGeometry {
  if (depth > MAX_GEOJSON_NESTING_DEPTH) return false;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const g = value as Record<string, unknown>;
  switch (g.type) {
    case "Point":
      return isValidPosition(g.coordinates);
    case "MultiPoint":
      return Array.isArray(g.coordinates) && g.coordinates.length > 0 && g.coordinates.every(isValidPosition);
    case "LineString":
      return isValidLine(g.coordinates, 2);
    case "MultiLineString":
      return (
        Array.isArray(g.coordinates) &&
        g.coordinates.length > 0 &&
        g.coordinates.every((line) => isValidLine(line, 2))
      );
    case "Polygon":
      return isValidPolygonRings(g.coordinates);
    case "MultiPolygon":
      return (
        Array.isArray(g.coordinates) &&
        g.coordinates.length > 0 &&
        g.coordinates.every(isValidPolygonRings)
      );
    case "GeometryCollection":
      return (
        Array.isArray(g.geometries) &&
        g.geometries.length > 0 &&
        g.geometries.every((child) => isValidGeoJsonGeometry(child, depth + 1))
      );
    default:
      return false;
  }
}

export type ParseGeoJsonResult =
  | { ok: true; geometries: GeoJsonGeometry[] }
  | { ok: false; reason: "empty" | "invalid_json" | "invalid_geojson"; error: string };

/**
 * Parse a cell value (object or JSON string) into one or more valid RFC 7946 geometries.
 * Never throws; returns structured failure for null, empty, malformed JSON, or invalid coordinates.
 */
export function parseGeoJsonCell(raw: unknown): ParseGeoJsonResult {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: false, reason: "empty", error: "地理字段为空" };
  }

  let candidate: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, reason: "empty", error: "地理字段为空字符串" };
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: "invalid_json", error: "GeoJSON 字符串解析失败" };
    }
  }

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ok: false, reason: "invalid_geojson", error: "GeoJSON 必须为对象" };
  }

  const obj = candidate as Record<string, unknown>;
  if (obj.type === "Feature") {
    if (!isValidGeoJsonGeometry(obj.geometry)) {
      return { ok: false, reason: "invalid_geojson", error: "Feature.geometry 无效" };
    }
    return { ok: true, geometries: flattenGeometries(obj.geometry) };
  }

  if (obj.type === "FeatureCollection") {
    if (!Array.isArray(obj.features) || obj.features.length === 0) {
      return { ok: false, reason: "invalid_geojson", error: "FeatureCollection.features 为空" };
    }
    const geometries: GeoJsonGeometry[] = [];
    for (const feature of obj.features) {
      if (feature && typeof feature === "object" && isValidGeoJsonGeometry((feature as any).geometry)) {
        geometries.push(...flattenGeometries((feature as any).geometry));
      }
    }
    if (geometries.length === 0) {
      return { ok: false, reason: "invalid_geojson", error: "FeatureCollection 中无有效几何图形" };
    }
    return { ok: true, geometries };
  }

  if (isValidGeoJsonGeometry(obj)) {
    return { ok: true, geometries: flattenGeometries(obj) };
  }

  return { ok: false, reason: "invalid_geojson", error: "不支持或格式错误的 GeoJSON 几何对象" };
}

function flattenGeometries(geom: GeoJsonGeometry, depth = 0): GeoJsonGeometry[] {
  if (depth > MAX_GEOJSON_NESTING_DEPTH) return [];
  if (geom.type === "GeometryCollection") {
    return geom.geometries.flatMap((child) => flattenGeometries(child, depth + 1));
  }
  return [geom];
}

function collectPositions(geom: GeoJsonGeometry, out: GeoJsonPosition[]): void {
  switch (geom.type) {
    case "Point":
      out.push(geom.coordinates);
      break;
    case "MultiPoint":
    case "LineString":
      for (const p of geom.coordinates) out.push(p);
      break;
    case "MultiLineString":
    case "Polygon":
      for (const ring of geom.coordinates) {
        for (const p of ring) out.push(p);
      }
      break;
    case "MultiPolygon":
      for (const poly of geom.coordinates) {
        for (const ring of poly) {
          for (const p of ring) out.push(p);
        }
      }
      break;
    case "GeometryCollection":
      for (const child of geom.geometries) collectPositions(child, out);
      break;
  }
}

/* --------------------------------------------------------------------------
 * 3. Color Mapping
 * ------------------------------------------------------------------------*/

export const DEFAULT_CATEGORICAL_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
];

export const DEFAULT_SEQUENTIAL_PALETTE = [
  "#dbeafe",
  "#93c5fd",
  "#3b82f6",
  "#1d4ed8",
  "#1e3a8a",
];

export const DEFAULT_MAP_COLOR = "#2563eb";

export interface MapLegendEntry {
  label: string;
  color: string;
}

function resolveColorMapper(
  rows: readonly Record<string, unknown>[],
  colorColumn: TableColumn | undefined,
  config: TableMapViewConfig,
): {
  getColor: (row: Record<string, unknown>) => string;
  legend: MapLegendEntry[];
} {
  const defaultColor = config.defaultColor || DEFAULT_MAP_COLOR;
  if (!colorColumn) {
    return { getColor: () => defaultColor, legend: [] };
  }

  const ruleMap = new Map<string, { color: string; label: string }>();
  for (const rule of config.colorRules ?? []) {
    ruleMap.set(String(rule.value), {
      color: rule.color,
      label: rule.label || String(rule.value),
    });
  }

  const scale =
    config.colorScale ?? (colorColumn.type === "number" ? "sequential" : "categorical");

  if (scale === "sequential") {
    const palette =
      config.colorPalette && config.colorPalette.length > 0
        ? config.colorPalette
        : DEFAULT_SEQUENTIAL_PALETTE;
    const nums = rows
      .map((r) => Number(r[colorColumn.name]))
      .filter((n) => Number.isFinite(n));
    let min = nums.length > 0 ? nums[0] : 0;
    let max = nums.length > 0 ? nums[0] : 1;
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] < min) min = nums[i];
      if (nums[i] > max) max = nums[i];
    }
    const span = max - min;

    const legend: MapLegendEntry[] =
      nums.length > 0
        ? [
            { label: `${min}`, color: palette[0] },
            { label: `${max}`, color: palette[palette.length - 1] },
          ]
        : [];

    return {
      getColor: (row) => {
        const raw = row[colorColumn.name];
        if (raw === null || raw === undefined || raw === "") return defaultColor;
        const rule = ruleMap.get(String(raw));
        if (rule) return rule.color;
        const n = Number(raw);
        if (!Number.isFinite(n)) return defaultColor;
        const t = span === 0 ? 0.5 : Math.max(0, Math.min(1, (n - min) / span));
        const idx = Math.min(palette.length - 1, Math.floor(t * palette.length));
        return palette[idx];
      },
      legend,
    };
  }

  const palette =
    config.colorPalette && config.colorPalette.length > 0
      ? config.colorPalette
      : DEFAULT_CATEGORICAL_PALETTE;
  const categoryColors = new Map<string, string>();
  const legend: MapLegendEntry[] = [];

  for (const row of rows) {
    const raw = row[colorColumn.name];
    if (raw === null || raw === undefined || raw === "") continue;
    const key = String(raw);
    if (categoryColors.has(key)) continue;
    const rule = ruleMap.get(key);
    const color = rule ? rule.color : palette[categoryColors.size % palette.length];
    categoryColors.set(key, color);
    legend.push({ label: rule?.label || key, color });
  }

  return {
    getColor: (row) => {
      const raw = row[colorColumn.name];
      if (raw === null || raw === undefined || raw === "") return defaultColor;
      return categoryColors.get(String(raw)) ?? defaultColor;
    },
    legend,
  };
}

/* --------------------------------------------------------------------------
 * 4. SVG Projection & Pluggable MapRendererProvider Interface
 * ------------------------------------------------------------------------*/

export interface MapBoundingBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface ProjectedMapFeature {
  rowDbKey: string;
  rowIndex: number;
  label: string;
  color: string;
  colorValue: unknown;
  geometries: GeoJsonGeometry[];
  svgPoints: Array<{ x: number; y: number }>;
  svgPaths: Array<{ d: string; kind: "line" | "polygon" }>;
}

export interface MapViewProjectionResult {
  completeness: TableDataCompleteness;
  features: ProjectedMapFeature[];
  bounds: MapBoundingBox | null;
  viewport: { width: number; height: number };
  legend: MapLegendEntry[];
  tileSource: Required<Pick<TableMapTileSourceConfig, "provider" | "fallbackMode" | "attribution">> &
    TableMapTileSourceConfig;
  stats: {
    sampledRows: number;
    renderedFeatures: number;
    emptyGeoRows: number;
    invalidGeoRows: number;
    truncatedFeatureCount: number;
  };
  warnings: string[];
}

export interface MapRendererProvider {
  id: string;
  label: string;
  supportsTileLayer: boolean;
  supportedProviders: ReadonlyArray<TableMapTileSourceConfig["provider"]>;
}

export const NATIVE_SVG_MAP_PROVIDER: MapRendererProvider = {
  id: "native-svg-geojson",
  label: "Native SVG GeoJSON Projection (Zero-Dependency Fallback)",
  supportsTileLayer: false,
  supportedProviders: ["none", "offline", "osm", "self_hosted", "commercial"],
};

const DEFAULT_LOAD_BUDGET_MAX_FEATURES = 2_000;

export function buildMapViewProjection(
  tableMeta: Pick<TableMeta, "columns">,
  rows: readonly Record<string, unknown>[],
  config: TableMapViewConfig,
  viewport: { width: number; height: number; padding?: number } = {
    width: 640,
    height: 360,
    padding: 28,
  },
  coverage?: ViewCoverage,
): MapViewProjectionResult {
  const columns = tableMeta.columns ?? [];
  const geoCol = columns.find((col) => col.id === config.geoColumnId);
  const labelCol = config.labelColumnId
    ? columns.find((col) => col.id === config.labelColumnId)
    : columns.find((col) => col.isPrimary && col.id !== config.geoColumnId);
  const colorCol = config.colorColumnId
    ? columns.find((col) => col.id === config.colorColumnId)
    : undefined;

  const tileSource = {
    provider: config.tileSource?.provider ?? ("none" as const),
    fallbackMode: config.tileSource?.fallbackMode ?? ("svg_projection" as const),
    attribution:
      config.tileSource?.attribution ??
      (config.tileSource?.provider === "osm"
        ? "© OpenStreetMap contributors (SVG Fallback)"
        : "GeoJSON Vector Projection (Offline)"),
    ...config.tileSource,
  };

  const safeWidth = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 640;
  const safeHeight = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 360;
  const coverageResult = computeViewCompleteness({ ...coverage, sampledRowCount: rows.length });
  const warnings = coverageResult.truncationWarning ? [coverageResult.truncationWarning] : [];
  if (!geoCol) {
    warnings.push(`找不到列 ID "${config.geoColumnId}"，无法解析地理数据。`);
    return {
      features: [],
      bounds: null,
      viewport: { width: safeWidth, height: safeHeight },
      legend: [],
      tileSource,
      completeness: coverageResult,
      stats: {
        sampledRows: rows.length,
        renderedFeatures: 0,
        emptyGeoRows: 0,
        invalidGeoRows: 0,
        truncatedFeatureCount: 0,
      },
      warnings,
    };
  }

  const maxFeatures = config.tileSource?.loadBudget?.maxFeatures ?? DEFAULT_LOAD_BUDGET_MAX_FEATURES;
  const { getColor, legend } = resolveColorMapper(rows, colorCol, config);

  let emptyGeoRows = 0;
  let invalidGeoRows = 0;
  let truncatedFeatureCount = 0;

  const parsedRows: Array<{
    rowDbKey: string;
    rowIndex: number;
    label: string;
    color: string;
    colorValue: unknown;
    geometries: GeoJsonGeometry[];
  }> = [];

  const allPositions: GeoJsonPosition[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const parsed = parseGeoJsonCell(row[geoCol.name]);
    if (!parsed.ok) {
      if (parsed.reason === "empty") emptyGeoRows += 1;
      else invalidGeoRows += 1;
      continue;
    }

    if (parsedRows.length >= maxFeatures) {
      truncatedFeatureCount += 1;
      continue;
    }

    for (const geom of parsed.geometries) {
      collectPositions(geom, allPositions);
    }

    const rawDbKey = typeof row.dbKey === "string" && row.dbKey ? row.dbKey : `row-${i}`;
    const rawLabel = labelCol ? row[labelCol.name] : undefined;
    parsedRows.push({
      rowDbKey: rawDbKey,
      rowIndex: i,
      label: rawLabel !== null && rawLabel !== undefined && String(rawLabel).trim()
        ? String(rawLabel)
        : rawDbKey,
      color: getColor(row),
      colorValue: colorCol ? row[colorCol.name] : undefined,
      geometries: parsed.geometries,
    });
  }

  if (invalidGeoRows > 0) {
    warnings.push(`${invalidGeoRows} 行 GeoJSON 格式无效，已自动跳过。`);
  }
  if (truncatedFeatureCount > 0) {
    warnings.push(
      `要素数量超过加载预算上限（${maxFeatures}），已截断 ${truncatedFeatureCount} 个要素，地图显示不代表全表总计。`,
    );
  }

  if (allPositions.length === 0) {
    return {
      features: [],
      bounds: null,
      viewport: { width: safeWidth, height: safeHeight },
      legend,
      tileSource,
      completeness: coverageResult,
      stats: {
        sampledRows: rows.length,
        renderedFeatures: 0,
        emptyGeoRows,
        invalidGeoRows,
        truncatedFeatureCount,
      },
      warnings,
    };
  }

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of allPositions) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const bounds: MapBoundingBox = { minLon, minLat, maxLon, maxLat };
  const rawPadding = viewport.padding ?? 28;
  const padding = Number.isFinite(rawPadding) && rawPadding >= 0 ? rawPadding : 28;
  const innerW = Math.max(1, safeWidth - padding * 2);
  const innerH = Math.max(1, safeHeight - padding * 2);
  const lonSpan = maxLon - minLon;
  const latSpan = maxLat - minLat;

  // Preserve aspect ratio within the SVG viewport
  const scale =
    lonSpan === 0 && latSpan === 0
      ? 1
      : lonSpan === 0
        ? innerH / latSpan
        : latSpan === 0
          ? innerW / lonSpan
          : Math.min(innerW / lonSpan, innerH / latSpan);

  const projectedW = lonSpan * scale;
  const projectedH = latSpan * scale;
  const offsetX = padding + (innerW - projectedW) / 2;
  const offsetY = padding + (innerH - projectedH) / 2;

  const project = ([lon, lat]: GeoJsonPosition): { x: number; y: number } => {
    const x = lonSpan === 0 ? safeWidth / 2 : offsetX + (lon - minLon) * scale;
    const y = latSpan === 0 ? safeHeight / 2 : offsetY + (maxLat - lat) * scale;
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
    };
  };

  const ringToPath = (positions: GeoJsonPosition[], close: boolean): string => {
    const pts = positions.map(project);
    const segments = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x} ${p.y}`);
    return close ? `${segments.join(" ")} Z` : segments.join(" ");
  };

  const features: ProjectedMapFeature[] = parsedRows.map((item) => {
    const svgPoints: Array<{ x: number; y: number }> = [];
    const svgPaths: Array<{ d: string; kind: "line" | "polygon" }> = [];

    for (const geom of item.geometries) {
      switch (geom.type) {
        case "Point":
          svgPoints.push(project(geom.coordinates));
          break;
        case "MultiPoint":
          for (const pos of geom.coordinates) svgPoints.push(project(pos));
          break;
        case "LineString":
          svgPaths.push({ d: ringToPath(geom.coordinates, false), kind: "line" });
          break;
        case "MultiLineString":
          for (const line of geom.coordinates) {
            svgPaths.push({ d: ringToPath(line, false), kind: "line" });
          }
          break;
        case "Polygon":
          svgPaths.push({
            d: geom.coordinates.map((ring) => ringToPath(ring, true)).join(" "),
            kind: "polygon",
          });
          break;
        case "MultiPolygon":
          for (const poly of geom.coordinates) {
            svgPaths.push({
              d: poly.map((ring) => ringToPath(ring, true)).join(" "),
              kind: "polygon",
            });
          }
          break;
        default:
          break;
      }
    }

    return {
      ...item,
      svgPoints,
      svgPaths,
    };
  });

  return {
    features,
    bounds,
    viewport: { width: safeWidth, height: safeHeight },
    legend,
    tileSource,
    completeness: truncatedFeatureCount > 0
      ? computeViewCompleteness({ ...coverage, truncated: true, sampledRowCount: rows.length })
      : coverageResult,
    stats: {
      sampledRows: rows.length,
      renderedFeatures: features.length,
      emptyGeoRows,
      invalidGeoRows,
      truncatedFeatureCount,
    },
    warnings,
  };
}
