// 文件: render/table/nativeViews.ts
//
// Unified public entrypoint for Phase 3C Native Table Views (Map, Chart & Form).
// Shared by UI components and Agent declarative view workflows.

export {
  TABLE_VIEW_TYPES,
  TABLE_CHART_TYPES,
  TABLE_CHART_AGGREGATIONS,
  TABLE_MAP_TILE_PROVIDERS,
  TABLE_MAP_FALLBACK_MODES,
  TableViewSchema,
  TableMapViewConfigSchema,
  TableChartViewConfigSchema,
  TableFormViewConfigSchema,
  TableMapTileSourceConfigSchema,
  validateTableViewConfig,
  isViewValidForTable,
  createTableViewInMeta,
  updateTableViewInMeta,
  deleteTableViewFromMeta,
  detectGeoColumn,
  buildMapViewConfig,
  buildChartViewConfig,
  buildFormViewConfig,
  isSupportedTableViewType,
  type ViewValidationResult,
  type ViewValidityStatus,
  type ViewMetaChange,
  type DeleteViewMetaChange,
  type BuildMapViewOptions,
  type BuildChartViewOptions,
  type BuildFormViewOptions,
} from "./tableViewSchema";

export {
  isValidGeoJsonGeometry,
  parseGeoJsonCell,
  buildMapViewProjection,
  NATIVE_SVG_MAP_PROVIDER,
  DEFAULT_CATEGORICAL_PALETTE,
  DEFAULT_SEQUENTIAL_PALETTE,
  DEFAULT_MAP_COLOR,
  type GeoJsonPosition,
  type GeoJsonGeometry,
  type GeoJsonFeature,
  type GeoJsonFeatureCollection,
  type GeoJsonObject,
  type ParseGeoJsonResult,
  type MapLegendEntry,
  type MapBoundingBox,
  type ProjectedMapFeature,
  type MapViewProjectionResult,
  type MapRendererProvider,
} from "./mapViewEngine";

export {
  computeChartCompleteness,
  buildChartViewData,
  type ChartCompletenessInput,
  type ChartCategoryPoint,
  type ChartScatterPoint,
  type ChartViewDataResult,
} from "./chartViewEngine";

export {
  deriveFormFieldsFromTableMeta,
  buildInitialFormValues,
  validateFormSubmission,
  type FormFieldInputKind,
  type DerivedFormField,
  type DerivedFormDescriptor,
  type FormValidationResult,
} from "./formViewEngine";

export {
  buildTableRowJsonSchema,
  isColumnNullable,
  resolveTableSchemaVersion,
  hasTableDataContractChanged,
  computeNextTableSchemaVersion,
  JSON_SCHEMA_DRAFT_2020_12,
  RESOURCE_REF_KINDS,
  RESERVED_TABLE_ROW_SYSTEM_KEYS,
  type TableJsonSchemaVariant,
} from "./tableJsonSchema";

export { TableMapView, type TableMapViewProps } from "./TableMapView";
export { TableChartView, type TableChartViewProps } from "./TableChartView";
export { TableFormView, type TableFormViewProps } from "./TableFormView";
export { LazyECharts, type LazyEChartsProps } from "./LazyECharts";
