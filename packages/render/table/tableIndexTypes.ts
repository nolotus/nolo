import type { TableColumn } from "./types";

export const MAX_TABLE_INDEXES = 16;
export const MAX_COMPOSITE_INDEX_COLUMNS = 4;
export const TABLE_INDEX_FORMAT_VERSION = 1;

export type TableIndexStatus = "building" | "ready" | "failed" | "dropping";

/**
 * Low-frequency index definition stored on `TableMeta.indexes`.
 * References stable `TableColumn.id` values (never display labels).
 */
export interface TableIndexDefinition {
  /** Stable index identifier (unique within the table). */
  id: string;
  /** Optional human-readable index name. */
  name?: string;
  /** Ordered list of stable `TableColumn.id` references (1..4). */
  columnIds: string[];
  /** When true, enforces permanent uniqueness across active (non-deleted) rows. */
  unique?: boolean;
  /**
   * Uniqueness semantics for null/missing values (default: "exclude"):
   * - "exclude": rows where any indexed column is null/undefined do not occupy a unique slot.
   */
  uniqueNulls?: "exclude";
}

/**
 * High-frequency index runtime state stored separately from `TableMeta`
 * under `tidx1-state-{encTenant}-{encTable}-{encIndex}`.
 */
export interface TableIndexStateRecord {
  dbKey: string;
  tenantId: string;
  tableId: string;
  indexId: string;
  formatVersion: number;
  generation: number;
  status: TableIndexStatus;
  indexedRows: number;
  lastScannedRowKey?: string;
  error?: string;
  updatedAt: string;
}

const SCALAR_INDEXABLE_TYPES = new Set([
  "text",
  "number",
  "boolean",
  "date",
  "datetime",
  "select",
]);

const INDEX_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isColumnTypeIndexable(type: string | undefined): boolean {
  return SCALAR_INDEXABLE_TYPES.has(type ?? "text");
}

export function isColumnTypeRangeSortable(type: string | undefined): boolean {
  const t = type ?? "text";
  return t === "number" || t === "date" || t === "datetime" || t === "text" || t === "select";
}

export function validateTableIndexDefinitions(
  indexes: readonly TableIndexDefinition[],
  columns: readonly TableColumn[],
): string[] {
  const errors: string[] = [];
  if (indexes.length > MAX_TABLE_INDEXES) {
    errors.push(`索引数量超过上限（最多 ${MAX_TABLE_INDEXES} 个）。`);
  }

  const columnsById = new Map(columns.map((c) => [c.id, c]));
  const seenIds = new Set<string>();

  for (const idx of indexes) {
    if (!idx?.id || !INDEX_ID_RE.test(idx.id)) {
      errors.push(`非法索引 ID：${String(idx?.id ?? "")}（仅允许字母、数字、下划线和连字符，长度 1–64）。`);
      continue;
    }
    if (seenIds.has(idx.id)) {
      errors.push(`重复的索引 ID：${idx.id}。`);
      continue;
    }
    seenIds.add(idx.id);

    if (!Array.isArray(idx.columnIds) || idx.columnIds.length === 0) {
      errors.push(`索引 ${idx.id} 必须至少指定一个列 ID。`);
      continue;
    }
    if (idx.columnIds.length > MAX_COMPOSITE_INDEX_COLUMNS) {
      errors.push(`索引 ${idx.id} 复合列数超过上限（最多 ${MAX_COMPOSITE_INDEX_COLUMNS} 列）。`);
      continue;
    }

    const seenCols = new Set<string>();
    for (const colId of idx.columnIds) {
      if (seenCols.has(colId)) {
        errors.push(`索引 ${idx.id} 包含重复列 ID：${colId}。`);
        continue;
      }
      seenCols.add(colId);

      const col = columnsById.get(colId);
      if (!col) {
        errors.push(`索引 ${idx.id} 引用了不存在的列 ID：${colId}。`);
        continue;
      }
      if (!isColumnTypeIndexable(col.type)) {
        errors.push(
          `索引 ${idx.id} 的列 ${col.name}（类型 ${col.type}）不支持二级或唯一索引（首版仅支持标量字段）。`,
        );
      }
    }
  }

  return errors;
}
