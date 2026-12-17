// 文件: render/table/tableViewSchema.ts
//
// Unified TableView contract validation (Valibot), pure view lifecycle ops,
// and declarative Agent-friendly builders for Map / Chart / Form views.
//
// Design invariants:
// 1. Views store ONLY display/mapping config using stable TableColumn.id values.
// 2. Views NEVER duplicate Table Rows (strictObject rejects embedded rows/data/records).
// 3. UI and Agents share the exact same Valibot contract and builder/validator helpers.

import * as v from "valibot";
import type {
  TableChartAggregation,
  TableChartType,
  TableChartViewConfig,
  TableColumn,
  TableFormViewConfig,
  TableMapTileSourceConfig,
  TableMapViewConfig,
  TableMeta,
  TableView,
  TableViewType,
} from "./types";

/* --------------------------------------------------------------------------
 * 1. Valibot Schemas
 * ------------------------------------------------------------------------*/

export const TABLE_VIEW_TYPES = [
  "grid",
  "kanban",
  "calendar",
  "map",
  "chart",
  "form",
  "gallery",
] as const;

export const TABLE_CHART_TYPES = ["bar", "line", "pie", "scatter"] as const;
export const TABLE_CHART_AGGREGATIONS = ["sum", "avg", "count", "min", "max"] as const;
export const TABLE_MAP_TILE_PROVIDERS = [
  "osm",
  "commercial",
  "self_hosted",
  "offline",
  "none",
] as const;
export const TABLE_MAP_FALLBACK_MODES = ["svg_projection", "offline_grid", "error"] as const;

const NonEmptyIdSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256));
const OptionalNonEmptyIdSchema = v.optional(NonEmptyIdSchema);

export const TableViewSortRuleSchema = v.strictObject({
  columnId: NonEmptyIdSchema,
  direction: v.picklist(["asc", "desc"]),
});

export const TableViewGroupSchema = v.strictObject({
  columnId: NonEmptyIdSchema,
});

export const TableMapLoadBudgetSchema = v.strictObject({
  maxFeatures: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100_000))),
  maxTiles: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1_000))),
  timeoutMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(60_000))),
});

const SafeTileUrlTemplateSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(2048),
  v.check(
    (url) =>
      /^https?:\/\//i.test(url) ||
      (url.startsWith("/") && !url.startsWith("//")),
    "tileUrlTemplate 必须使用 http(s):// 或站内相对路径（/...）。",
  ),
);

export const TableMapTileSourceConfigSchema = v.strictObject({
  provider: v.picklist(TABLE_MAP_TILE_PROVIDERS),
  tileUrlTemplate: v.optional(SafeTileUrlTemplateSchema),
  attribution: v.optional(v.pipe(v.string(), v.maxLength(512))),
  minZoom: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(24))),
  maxZoom: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(24))),
  fallbackMode: v.optional(v.picklist(TABLE_MAP_FALLBACK_MODES)),
  loadBudget: v.optional(TableMapLoadBudgetSchema),
});

export const TableMapColorRuleSchema = v.strictObject({
  value: v.union([v.string(), v.pipe(v.number(), v.finite())]),
  color: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  label: v.optional(v.pipe(v.string(), v.maxLength(128))),
});

export const TableMapViewportSchema = v.strictObject({
  center: v.optional(
    v.tuple([
      v.pipe(v.number(), v.minValue(-180), v.maxValue(180)),
      v.pipe(v.number(), v.minValue(-90), v.maxValue(90)),
    ]),
  ),
  zoom: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(24))),
  fitBounds: v.optional(v.boolean()),
});

export const TableMapViewConfigSchema = v.strictObject({
  geoColumnId: NonEmptyIdSchema,
  labelColumnId: OptionalNonEmptyIdSchema,
  colorColumnId: OptionalNonEmptyIdSchema,
  colorScale: v.optional(v.picklist(["categorical", "sequential"])),
  colorPalette: v.optional(
    v.pipe(v.array(v.pipe(v.string(), v.trim(), v.minLength(1))), v.minLength(1), v.maxLength(32)),
  ),
  colorRules: v.optional(v.pipe(v.array(TableMapColorRuleSchema), v.maxLength(64))),
  defaultColor: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
  tileSource: v.optional(TableMapTileSourceConfigSchema),
  initialViewport: v.optional(TableMapViewportSchema),
});

export const TableChartViewConfigSchema = v.strictObject({
  chartType: v.picklist(TABLE_CHART_TYPES),
  dimensionColumnId: NonEmptyIdSchema,
  metricColumnId: OptionalNonEmptyIdSchema,
  aggregation: v.picklist(TABLE_CHART_AGGREGATIONS),
  seriesColumnId: OptionalNonEmptyIdSchema,
  maxCategories: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  sortByValue: v.optional(v.picklist(["asc", "desc", "none"])),
  showLegend: v.optional(v.boolean()),
});

export const TableFormViewConfigSchema = v.strictObject({
  fieldColumnIds: v.optional(v.pipe(v.array(NonEmptyIdSchema), v.maxLength(200))),
  submitLabel: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
  successMessage: v.optional(v.pipe(v.string(), v.maxLength(256))),
  allowPublicIntake: v.optional(v.boolean()),
  publicIntakeSlug: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128))),
  resetAfterSubmit: v.optional(v.boolean()),
});

/**
 * Strict Valibot schema for TableView.
 * Uses `strictObject` so unknown keys (such as `rows`, `data`, or `records`)
 * are rejected at validation time — views may NEVER duplicate table rows.
 */
export const TableViewSchema = v.strictObject({
  id: NonEmptyIdSchema,
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128)),
  type: v.picklist(TABLE_VIEW_TYPES),
  isDefault: v.optional(v.boolean()),
  visibleColumnIds: v.array(NonEmptyIdSchema),
  sort: v.optional(v.pipe(v.array(TableViewSortRuleSchema), v.maxLength(16))),
  filter: v.optional(v.record(v.string(), v.unknown())),
  group: v.optional(v.nullable(TableViewGroupSchema)),
  map: v.optional(TableMapViewConfigSchema),
  chart: v.optional(TableChartViewConfigSchema),
  form: v.optional(TableFormViewConfigSchema),
  aiHint: v.optional(v.pipe(v.string(), v.maxLength(1_000))),
  createdAt: v.optional(v.string()),
  updatedAt: v.optional(v.string()),
});

/* --------------------------------------------------------------------------
 * 2. Validation Result Types & Validator
 * ------------------------------------------------------------------------*/

export type ViewValidationResult<T = TableView> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface ViewValidityStatus {
  valid: boolean;
  reason?: "table_deleted" | "invalid_schema" | "missing_columns";
  errors: string[];
}

function collectReferencedColumnIds(view: TableView): Array<{ path: string; columnId: string }> {
  const refs: Array<{ path: string; columnId: string }> = [];
  for (const colId of view.visibleColumnIds) {
    refs.push({ path: "visibleColumnIds", columnId: colId });
  }
  for (const rule of view.sort ?? []) {
    refs.push({ path: "sort.columnId", columnId: rule.columnId });
  }
  if (view.group?.columnId) {
    refs.push({ path: "group.columnId", columnId: view.group.columnId });
  }
  if (view.map) {
    refs.push({ path: "map.geoColumnId", columnId: view.map.geoColumnId });
    if (view.map.labelColumnId) {
      refs.push({ path: "map.labelColumnId", columnId: view.map.labelColumnId });
    }
    if (view.map.colorColumnId) {
      refs.push({ path: "map.colorColumnId", columnId: view.map.colorColumnId });
    }
  }
  if (view.chart) {
    refs.push({ path: "chart.dimensionColumnId", columnId: view.chart.dimensionColumnId });
    if (view.chart.metricColumnId) {
      refs.push({ path: "chart.metricColumnId", columnId: view.chart.metricColumnId });
    }
    if (view.chart.seriesColumnId) {
      refs.push({ path: "chart.seriesColumnId", columnId: view.chart.seriesColumnId });
    }
  }
  if (view.form?.fieldColumnIds) {
    for (const colId of view.form.fieldColumnIds) {
      refs.push({ path: "form.fieldColumnIds", columnId: colId });
    }
  }
  return refs;
}

/**
 * Validate a TableView config with Valibot and optional TableMeta column/contract checks.
 */
export function validateTableViewConfig(
  input: unknown,
  tableMeta?: Pick<TableMeta, "columns" | "publicIntake" | "deletedAt"> | null,
): ViewValidationResult<TableView> {
  if (tableMeta?.deletedAt) {
    return { ok: false, errors: ["目标表已删除，无法绑定或校验视图配置。"] };
  }

  const parsed = v.safeParse(TableViewSchema, input);
  if (!parsed.success) {
    const errors = parsed.issues.map((issue) => {
      const path = issue.path?.map((segment) => String(segment.key)).join(".") || "view";
      return `${path}: ${issue.message}`;
    });
    return { ok: false, errors };
  }

  const view = parsed.output as TableView;
  const errors: string[] = [];

  if (view.type === "map" && !view.map) {
    errors.push("map 视图必须提供 map 配置（含 geoColumnId）。");
  }
  if (view.type === "chart") {
    if (!view.chart) {
      errors.push("chart 视图必须提供 chart 配置（含 dimensionColumnId 和 aggregation）。");
    } else if (view.chart.aggregation !== "count" && !view.chart.metricColumnId) {
      errors.push(`chart 聚合方式 "${view.chart.aggregation}" 必须指定 metricColumnId。`);
    }
  }

  if (view.map?.tileSource) {
    const { minZoom, maxZoom } = view.map.tileSource;
    if (typeof minZoom === "number" && typeof maxZoom === "number" && minZoom > maxZoom) {
      errors.push("map.tileSource.minZoom 不能大于 maxZoom。");
    }
  }

  if (tableMeta) {
    const columnById = new Map<string, TableColumn>(
      (tableMeta.columns ?? []).map((col) => [col.id, col]),
    );
    for (const ref of collectReferencedColumnIds(view)) {
      if (!columnById.has(ref.columnId)) {
        errors.push(`${ref.path} 引用了不存在的列 ID "${ref.columnId}"。`);
      }
    }

    if (view.type === "form" && view.form?.allowPublicIntake) {
      const intake = tableMeta.publicIntake;
      if (!intake?.enabled) {
        errors.push("form.allowPublicIntake 需要表显式启用 publicIntake（避免自动暴露整张表）。");
      } else if (view.form.fieldColumnIds?.length) {
        const allowed = new Set(intake.allowedFields);
        for (const colId of view.form.fieldColumnIds) {
          const col = columnById.get(colId);
          if (col && !allowed.has(col.name)) {
            errors.push(
              `公开表单字段 "${col.name}" 不在 publicIntake.allowedFields 白名单内。`,
            );
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: view };
}

/**
 * Check whether an existing view is still valid against a TableMeta snapshot.
 * Deleting a table (tableMeta === null or tableMeta.deletedAt set) invalidates the view.
 */
export function isViewValidForTable(
  view: TableView,
  tableMeta: Pick<TableMeta, "columns" | "publicIntake" | "deletedAt"> | null | undefined,
): ViewValidityStatus {
  if (!tableMeta || tableMeta.deletedAt) {
    return {
      valid: false,
      reason: "table_deleted",
      errors: ["所属表不存在或已删除，视图已失效。"],
    };
  }

  const validation = validateTableViewConfig(view, tableMeta);
  if (!validation.ok) {
    const hasMissingCol = validation.errors.some((e) => e.includes("不存在的列 ID"));
    return {
      valid: false,
      reason: hasMissingCol ? "missing_columns" : "invalid_schema",
      errors: validation.errors,
    };
  }

  return { valid: true, errors: [] };
}

/* --------------------------------------------------------------------------
 * 3. Pure View Lifecycle Operations (mirroring tableColumnCore.ts)
 * ------------------------------------------------------------------------*/

export interface ViewMetaChange {
  meta: TableMeta;
  metaChanges: { views: TableView[]; updatedAt: string };
  view: TableView;
}

export interface DeleteViewMetaChange {
  meta: TableMeta;
  metaChanges: { views: TableView[]; updatedAt: string };
  deletedViewId: string;
}

export function createTableViewInMeta(
  meta: TableMeta,
  input: Omit<TableView, "id" | "createdAt" | "updatedAt"> & { id?: string },
  deps: { id: string; nowIso: string },
): ViewValidationResult<ViewMetaChange> {
  const existingViews = Array.isArray(meta.views) ? meta.views : [];
  const candidate: TableView = {
    ...input,
    id: input.id?.trim() || deps.id,
    createdAt: deps.nowIso,
    updatedAt: deps.nowIso,
  };

  if (existingViews.some((vItem) => vItem.id === candidate.id)) {
    return { ok: false, errors: [`视图 ID "${candidate.id}" 已存在。`] };
  }

  const validated = validateTableViewConfig(candidate, meta);
  if (!validated.ok) return validated;

  const nextViews = validated.value.isDefault
    ? [...existingViews.map((vItem) => ({ ...vItem, isDefault: false })), validated.value]
    : [...existingViews, validated.value];

  return {
    ok: true,
    value: {
      meta: { ...meta, views: nextViews, updatedAt: deps.nowIso },
      metaChanges: { views: nextViews, updatedAt: deps.nowIso },
      view: validated.value,
    },
  };
}

export function updateTableViewInMeta(
  meta: TableMeta,
  viewId: string,
  patch: Partial<Omit<TableView, "id" | "createdAt">>,
  deps: { nowIso: string },
): ViewValidationResult<ViewMetaChange> {
  const existingViews = Array.isArray(meta.views) ? meta.views : [];
  const target = existingViews.find((vItem) => vItem.id === viewId);
  if (!target) {
    return { ok: false, errors: [`视图 "${viewId}" 不存在。`] };
  }

  const merged: TableView = {
    ...target,
    ...patch,
    id: target.id,
    createdAt: target.createdAt,
    updatedAt: deps.nowIso,
  };

  const validated = validateTableViewConfig(merged, meta);
  if (!validated.ok) return validated;

  const nextViews = existingViews.map((vItem) => {
    if (vItem.id === viewId) return validated.value;
    if (validated.value.isDefault) return { ...vItem, isDefault: false };
    return vItem;
  });

  return {
    ok: true,
    value: {
      meta: { ...meta, views: nextViews, updatedAt: deps.nowIso },
      metaChanges: { views: nextViews, updatedAt: deps.nowIso },
      view: validated.value,
    },
  };
}

/**
 * Delete a view from TableMeta.
 * Invariant: deleting a View NEVER deletes the Table or its columns/rows.
 */
export function deleteTableViewFromMeta(
  meta: TableMeta,
  viewId: string,
  deps: { nowIso: string },
): ViewValidationResult<DeleteViewMetaChange> {
  const existingViews = Array.isArray(meta.views) ? meta.views : [];
  if (!existingViews.some((vItem) => vItem.id === viewId)) {
    return { ok: false, errors: [`视图 "${viewId}" 不存在。`] };
  }

  const nextViews = existingViews.filter((vItem) => vItem.id !== viewId);
  return {
    ok: true,
    value: {
      meta: { ...meta, views: nextViews, updatedAt: deps.nowIso },
      metaChanges: { views: nextViews, updatedAt: deps.nowIso },
      deletedViewId: viewId,
    },
  };
}

/* --------------------------------------------------------------------------
 * 4. Declarative Agent-Friendly View Builders
 * ------------------------------------------------------------------------*/

function resolveColumnRef(
  columns: readonly TableColumn[],
  idOrName?: string,
): TableColumn | undefined {
  if (!idOrName) return undefined;
  const trimmed = idOrName.trim();
  return (
    columns.find((col) => col.id === trimmed) ??
    columns.find((col) => col.name === trimmed)
  );
}

export function detectGeoColumn(columns: readonly TableColumn[]): TableColumn | undefined {
  return (
    columns.find((col) => col.format === "geojson") ??
    columns.find((col) => col.type === "json" && /(geo|geometry|location|coord|shape)/i.test(col.name)) ??
    columns.find((col) => /(geojson|geometry)/i.test(col.name))
  );
}

export interface BuildMapViewOptions {
  id: string;
  name?: string;
  geoColumn?: string;
  labelColumn?: string;
  colorColumn?: string;
  colorScale?: "categorical" | "sequential";
  colorPalette?: string[];
  colorRules?: TableMapViewConfig["colorRules"];
  defaultColor?: string;
  tileSource?: TableMapTileSourceConfig;
  visibleColumnIds?: string[];
  isDefault?: boolean;
  aiHint?: string;
}

/**
 * Declarative builder for Agents & UI: creates a validated Map TableView from TableMeta
 * using stable TableColumn.id references without generating any React code.
 */
export function buildMapViewConfig(
  tableMeta: Pick<TableMeta, "columns" | "publicIntake" | "deletedAt">,
  options: BuildMapViewOptions,
): ViewValidationResult<TableView> {
  const columns = tableMeta.columns ?? [];
  const geoCol = options.geoColumn
    ? resolveColumnRef(columns, options.geoColumn)
    : detectGeoColumn(columns);
  if (!geoCol) {
    return { ok: false, errors: ["无法在表结构中找到 GeoJSON 列，请显式指定 geoColumn。"] };
  }

  const labelCol = options.labelColumn
    ? resolveColumnRef(columns, options.labelColumn)
    : columns.find((col) => col.isPrimary && col.id !== geoCol.id);
  const colorCol = options.colorColumn
    ? resolveColumnRef(columns, options.colorColumn)
    : undefined;

  if (options.labelColumn && !labelCol) {
    return { ok: false, errors: [`labelColumn "${options.labelColumn}" 在表列中不存在。`] };
  }
  if (options.colorColumn && !colorCol) {
    return { ok: false, errors: [`colorColumn "${options.colorColumn}" 在表列中不存在。`] };
  }

  const mapConfig: TableMapViewConfig = {
    geoColumnId: geoCol.id,
    ...(labelCol ? { labelColumnId: labelCol.id } : {}),
    ...(colorCol ? { colorColumnId: colorCol.id } : {}),
    ...(options.colorScale
      ? { colorScale: options.colorScale }
      : colorCol?.type === "number"
        ? { colorScale: "sequential" }
        : colorCol
          ? { colorScale: "categorical" }
          : {}),
    ...(options.colorPalette ? { colorPalette: options.colorPalette } : {}),
    ...(options.colorRules ? { colorRules: options.colorRules } : {}),
    ...(options.defaultColor ? { defaultColor: options.defaultColor } : {}),
    tileSource: options.tileSource ?? {
      provider: "none",
      fallbackMode: "svg_projection",
      attribution: "GeoJSON Vector Projection (Offline)",
    },
  };

  const view: TableView = {
    id: options.id,
    name: options.name?.trim() || "地图视图",
    type: "map",
    ...(options.isDefault !== undefined ? { isDefault: options.isDefault } : {}),
    visibleColumnIds: options.visibleColumnIds ?? columns.map((col) => col.id),
    map: mapConfig,
    ...(options.aiHint ? { aiHint: options.aiHint } : {}),
  };

  return validateTableViewConfig(view, tableMeta);
}

export interface BuildChartViewOptions {
  id: string;
  name?: string;
  chartType: TableChartType;
  dimensionColumn: string;
  metricColumn?: string;
  aggregation?: TableChartAggregation;
  seriesColumn?: string;
  maxCategories?: number;
  sortByValue?: "asc" | "desc" | "none";
  showLegend?: boolean;
  visibleColumnIds?: string[];
  isDefault?: boolean;
  aiHint?: string;
}

/**
 * Declarative builder for Agents & UI: creates a validated Chart TableView from TableMeta
 * using stable TableColumn.id references without generating any React code.
 */
export function buildChartViewConfig(
  tableMeta: Pick<TableMeta, "columns" | "publicIntake" | "deletedAt">,
  options: BuildChartViewOptions,
): ViewValidationResult<TableView> {
  const columns = tableMeta.columns ?? [];
  const dimCol = resolveColumnRef(columns, options.dimensionColumn);
  if (!dimCol) {
    return { ok: false, errors: [`dimensionColumn "${options.dimensionColumn}" 在表列中不存在。`] };
  }

  const metricCol = options.metricColumn
    ? resolveColumnRef(columns, options.metricColumn)
    : undefined;
  if (options.metricColumn && !metricCol) {
    return { ok: false, errors: [`metricColumn "${options.metricColumn}" 在表列中不存在。`] };
  }

  const seriesCol = options.seriesColumn
    ? resolveColumnRef(columns, options.seriesColumn)
    : undefined;
  if (options.seriesColumn && !seriesCol) {
    return { ok: false, errors: [`seriesColumn "${options.seriesColumn}" 在表列中不存在。`] };
  }

  const aggregation: TableChartAggregation =
    options.aggregation ?? (metricCol ? "sum" : "count");

  const chartConfig: TableChartViewConfig = {
    chartType: options.chartType,
    dimensionColumnId: dimCol.id,
    ...(metricCol ? { metricColumnId: metricCol.id } : {}),
    aggregation,
    ...(seriesCol ? { seriesColumnId: seriesCol.id } : {}),
    ...(options.maxCategories !== undefined ? { maxCategories: options.maxCategories } : {}),
    ...(options.sortByValue !== undefined ? { sortByValue: options.sortByValue } : {}),
    ...(options.showLegend !== undefined ? { showLegend: options.showLegend } : {}),
  };

  const view: TableView = {
    id: options.id,
    name: options.name?.trim() || "图表视图",
    type: "chart",
    ...(options.isDefault !== undefined ? { isDefault: options.isDefault } : {}),
    visibleColumnIds: options.visibleColumnIds ?? columns.map((col) => col.id),
    chart: chartConfig,
    ...(options.aiHint ? { aiHint: options.aiHint } : {}),
  };

  return validateTableViewConfig(view, tableMeta);
}

export interface BuildFormViewOptions {
  id: string;
  name?: string;
  fieldColumns?: string[];
  submitLabel?: string;
  successMessage?: string;
  allowPublicIntake?: boolean;
  publicIntakeSlug?: string;
  resetAfterSubmit?: boolean;
  isDefault?: boolean;
  aiHint?: string;
}

/**
 * Declarative builder for Agents & UI: creates a validated Form TableView from TableMeta.
 * Fields & validation are always derived from TableMeta + tableJsonSchema.ts (no parallel FormSchema).
 */
export function buildFormViewConfig(
  tableMeta: Pick<TableMeta, "columns" | "publicIntake" | "deletedAt">,
  options: BuildFormViewOptions,
): ViewValidationResult<TableView> {
  const columns = tableMeta.columns ?? [];
  let fieldColumnIds: string[];

  if (options.fieldColumns?.length) {
    const resolved: string[] = [];
    for (const ref of options.fieldColumns) {
      const col = resolveColumnRef(columns, ref);
      if (!col) {
        return { ok: false, errors: [`fieldColumns 中的 "${ref}" 在表列中不存在。`] };
      }
      resolved.push(col.id);
    }
    fieldColumnIds = resolved;
  } else if (options.allowPublicIntake && tableMeta.publicIntake?.enabled) {
    const allowed = new Set(tableMeta.publicIntake.allowedFields);
    fieldColumnIds = columns
      .filter((col) => allowed.has(col.name))
      .map((col) => col.id);
  } else {
    fieldColumnIds = columns.map((col) => col.id);
  }

  const formConfig: TableFormViewConfig = {
    fieldColumnIds,
    ...(options.submitLabel ? { submitLabel: options.submitLabel } : {}),
    ...(options.successMessage ? { successMessage: options.successMessage } : {}),
    ...(options.allowPublicIntake !== undefined
      ? { allowPublicIntake: options.allowPublicIntake }
      : {}),
    ...(options.publicIntakeSlug
      ? { publicIntakeSlug: options.publicIntakeSlug }
      : options.allowPublicIntake && tableMeta.publicIntake?.slug
        ? { publicIntakeSlug: tableMeta.publicIntake.slug }
        : {}),
    ...(options.resetAfterSubmit !== undefined
      ? { resetAfterSubmit: options.resetAfterSubmit }
      : {}),
  };

  const view: TableView = {
    id: options.id,
    name: options.name?.trim() || "表单视图",
    type: "form",
    ...(options.isDefault !== undefined ? { isDefault: options.isDefault } : {}),
    visibleColumnIds: fieldColumnIds,
    form: formConfig,
    ...(options.aiHint ? { aiHint: options.aiHint } : {}),
  };

  return validateTableViewConfig(view, tableMeta);
}

export function isSupportedTableViewType(value: unknown): value is TableViewType {
  return typeof value === "string" && (TABLE_VIEW_TYPES as readonly string[]).includes(value);
}
