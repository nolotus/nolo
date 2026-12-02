// packages/render/table/TableMapView.tsx
// 原生地图视图组件：零额外依赖的 SVG/GeoJSON 矢量投影渲染器 + 可插拔 MapRendererProvider 接口。

import React, { useMemo, useState } from "react";
import type { TableMapViewConfig, TableMeta } from "./types";
import {
  buildMapViewProjection,
  NATIVE_SVG_MAP_PROVIDER,
  type MapRendererProvider,
  type MapViewProjectionResult,
} from "./mapViewEngine";

import type { ViewCoverage } from "./viewCompleteness";

interface MapViewportProps {
  projection: MapViewProjectionResult;
  label: string;
  selectedKey: string | null;
  onSelect: (rowDbKey: string) => void;
}

export type MapViewProvider = MapRendererProvider & { renderViewport?: React.ComponentType<MapViewportProps> };

export interface TableMapViewProps {
  tableMeta: Pick<TableMeta, "columns" | "displayName" | "tableId">;
  rows: Record<string, unknown>[];
  config: TableMapViewConfig;
  selectedRowDbKey?: string | null;
  onSelectRow?: (rowDbKey: string, row: Record<string, unknown>) => void;
  provider?: MapViewProvider;
  completeness?: ViewCoverage;
  width?: number;
  height?: number;
}

export const TableMapView: React.FC<TableMapViewProps> = ({
  tableMeta,
  rows,
  config,
  selectedRowDbKey: controlledSelectedKey,
  onSelectRow,
  provider,
  completeness,
  width = 720,
  height = 400,
}) => {
  const [internalSelectedKey, setInternalSelectedKey] = useState<string | null>(null);
  const selectedKey =
    controlledSelectedKey !== undefined ? controlledSelectedKey : internalSelectedKey;

  const projection = useMemo(
    () => buildMapViewProjection(tableMeta, rows, config, { width, height, padding: 32 }, completeness),
    [tableMeta, rows, config, width, height, completeness],
  );

  const rowByDbKey = useMemo(() => {
    const map = new Map<string, Record<string, unknown>>();
    rows.forEach((row, index) => {
      const key = typeof row.dbKey === "string" && row.dbKey ? row.dbKey : `row-${index}`;
      map.set(key, row);
    });
    return map;
  }, [rows]);

  const handleSelect = (rowDbKey: string) => {
    setInternalSelectedKey(rowDbKey);
    const row = rowByDbKey.get(rowDbKey);
    if (row && onSelectRow) {
      onSelectRow(rowDbKey, row);
    }
  };

  const selectedFeature = selectedKey
    ? projection.features.find((f) => f.rowDbKey === selectedKey) ?? null
    : null;

  const Viewport = provider?.renderViewport ?? SvgMapViewport;

  return (
    <div className="table-native-view table-map-view" data-testid="table-map-view">
      {projection.warnings.length > 0 && (
        <div
          className="table-native-view__notice table-native-view__notice--warn"
          data-testid="table-map-warnings"
          role="status"
        >
          {projection.warnings.join(" ")}
        </div>
      )}

      <div className="table-map-view__canvas-wrap">
        {projection.features.length === 0 ? (
          <div className="table-native-view__empty" data-testid="table-map-empty">
            暂无可渲染的有效 GeoJSON 地理数据
            {projection.stats.emptyGeoRows > 0
              ? `（${projection.stats.emptyGeoRows} 行为空）`
              : ""}
          </div>
        ) : (
          <Viewport
            projection={projection}
            label={`${tableMeta.displayName || tableMeta.tableId} 地图视图`}
            selectedKey={selectedKey}
            onSelect={handleSelect}
          />
        )}
      </div>

      <div className="table-map-view__footer">
        <div className="table-map-view__meta">
          <span>
            已渲染 {projection.stats.renderedFeatures} / {projection.stats.sampledRows} 个已加载行
          </span>
          {selectedFeature && (
            <span data-testid="table-map-selected-label">
              · 已选中：{selectedFeature.label}
            </span>
          )}
        </div>
        {projection.legend.length > 0 && (
          <div className="table-map-view__legend" aria-label="图例">
            {projection.legend.map((entry) => (
              <span key={`${entry.label}-${entry.color}`} className="table-map-view__legend-item">
                <span
                  className="table-map-view__legend-swatch"
                  style={{ backgroundColor: entry.color }}
                />
                <span>{entry.label}</span>
              </span>
            ))}
          </div>
        )}
        <div className="table-map-view__attribution" data-testid="table-map-attribution">
          {projection.tileSource.attribution} · {(provider ?? NATIVE_SVG_MAP_PROVIDER).label}
        </div>
      </div>
    </div>
  );
};

const SvgMapViewport: React.FC<MapViewportProps> = ({ projection, label, selectedKey, onSelect }) => (
  <svg
    className="table-map-view__svg"
    viewBox={`0 0 ${projection.viewport.width} ${projection.viewport.height}`}
    role="img"
    aria-label={label}
  >
    <rect
      x={0}
      y={0}
      width={projection.viewport.width}
      height={projection.viewport.height}
      fill="var(--background-secondary, #f8fafc)"
      rx={8}
    />
    {projection.features.map((feature) => {
      const isSelected = feature.rowDbKey === selectedKey;
      return (
        <g
          key={feature.rowDbKey}
          data-testid={`map-feature-${feature.rowDbKey}`}
          data-selected={isSelected ? "true" : "false"}
          className={`table-map-view__feature${isSelected ? " is-selected" : ""}`}
          onClick={() => onSelect(feature.rowDbKey)}
          style={{ cursor: "pointer" }}
        >
          <title>{feature.label}</title>
          {feature.svgPaths.map((path, idx) => (
            <path
              key={idx}
              d={path.d}
              fill={path.kind === "polygon" ? feature.color : "none"}
              fillOpacity={path.kind === "polygon" ? (isSelected ? 0.65 : 0.35) : 0}
              stroke={isSelected ? "#0f172a" : feature.color}
              strokeWidth={isSelected ? 3 : 2}
            />
          ))}
          {feature.svgPoints.map((pt, idx) => (
            <circle
              key={idx}
              cx={pt.x}
              cy={pt.y}
              r={isSelected ? 8 : 6}
              fill={feature.color}
              stroke={isSelected ? "#0f172a" : "#ffffff"}
              strokeWidth={isSelected ? 2.5 : 1.5}
            />
          ))}
        </g>
      );
    })}
  </svg>
);

export default TableMapView;
