import { ulid } from "database/utils/ulid";
import type { TableColumn } from "./types";

/**
 * Row-level system fields that are never inferred as user business columns.
 * Shared by both backend (`table_update_schema(inferFromRows: true)`) and
 * frontend (`TablePage` degraded grid & one-click repair).
 */
export const TABLE_SYSTEM_ROW_FIELDS: ReadonlySet<string> = new Set([
  "dbKey",
  "tenantId",
  "tableId",
  "rowId",
  "type",
  "userId",
  "authorName",
  "authorAvatar",
  "ownerId",
  "createdAt",
  "updatedAt",
  "deletedAt",
]);

const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

type InferredKind = "boolean" | "number" | "datetime" | "text";

function classifyScalarValue(value: unknown): InferredKind | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number" && Number.isFinite(value)) return "number";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (ISO_DATETIME_RE.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
      return "datetime";
    }
    return "text";
  }
  return "text";
}

function mergeInferredKind(prev: InferredKind | null, next: InferredKind | null): InferredKind | null {
  if (next === null) return prev;
  if (prev === null) return next;
  if (prev === next) return prev;
  return "text";
}

/**
 * Scan row objects and infer a deterministic `TableColumn[]` schema
 * (`text` | `number` | `boolean` | `datetime`).
 * Preserves first-seen field order and excludes all system fields.
 */
export function inferColumnsFromRows(
  rows: readonly Record<string, unknown>[],
  options: { generateId?: () => string; maxRows?: number } = {},
): TableColumn[] {
  const generateId = options.generateId ?? ulid;
  const maxRows =
    typeof options.maxRows === "number" && Number.isFinite(options.maxRows) && options.maxRows >= 0
      ? Math.floor(options.maxRows)
      : 600;
  const fieldKinds = new Map<string, InferredKind | null>();

  const limit = Math.min(rows.length, maxRows);
  for (let i = 0; i < limit; i++) {
    const row = rows[i];
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    for (const [field, value] of Object.entries(row)) {
      if (
        !field ||
        field === "__proto__" ||
        field === "prototype" ||
        field === "constructor" ||
        TABLE_SYSTEM_ROW_FIELDS.has(field)
      ) {
        continue;
      }
      const prev = fieldKinds.get(field) ?? null;
      fieldKinds.set(field, mergeInferredKind(prev, classifyScalarValue(value)));
    }
  }

  const columns: TableColumn[] = [];
  for (const [name, kind] of fieldKinds.entries()) {
    columns.push({
      id: generateId(),
      name,
      label: name,
      type: kind ?? "text",
    });
  }
  return columns;
}
