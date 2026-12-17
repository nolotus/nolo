import { isRecord } from "core/isRecord";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";

import {
  isColumnNullable,
  RESERVED_TABLE_ROW_SYSTEM_KEYS,
  RESOURCE_REF_KINDS,
} from "./tableJsonSchema";
import type { TableColumn, TableMeta, TableResourceReference } from "./types";

export const RESERVED_ROW_KEYS: ReadonlySet<string> = new Set<string>(
  RESERVED_TABLE_ROW_SYSTEM_KEYS,
);

const DANGEROUS_OBJECT_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const ALLOWED_RESOURCE_REF_KINDS: ReadonlySet<string> = new Set<string>(RESOURCE_REF_KINDS);
const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:"]);
const GEOJSON_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
  "Feature",
  "FeatureCollection",
]);

export const MAX_JSON_FIELD_DEPTH = 16;
export const MAX_JSON_FIELD_BYTES = 64 * 1024;
const RFC3339_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:[Zz]|[+-]\d{2}:\d{2})$/;

export type RowFilterValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | number[]
  | boolean[];

export type RowFilters = Record<string, RowFilterValue>;

export type TableValidationMode = "legacy" | "strict";

export type NormalizeRowOptions = {
  mode?: "create" | "update";
  /**
   * Validation strictness:
   * - `legacy` (default): backward-compatible normalization for existing UI / import callers.
   * - `strict`: enforces JSON types, rejects unknown/reserved fields, requires valid RFC 3339
   *   timezones on `datetime` and strict calendar dates on `date`.
   */
  validationMode?: TableValidationMode;
  /** Apply `column.default` for undefined fields during `create` (default: true). */
  applyDefaults?: boolean;
};

export type NormalizeRowResult = {
  sanitizedValues: Record<string, any>;
  ignoredColumns: string[];
  errors: string[];
};

export const isDangerousPathKey = (key: string): boolean => {
  if (!key) return false;
  if (DANGEROUS_OBJECT_KEYS.has(key)) return true;
  if (!key.includes(".")) return false;
  return key.split(".").some((part) => DANGEROUS_OBJECT_KEYS.has(part));
};

const hasOwn = (value: unknown, key: string): boolean =>
  isRecord(value) &&
  !DANGEROUS_OBJECT_KEYS.has(key) &&
  Object.prototype.hasOwnProperty.call(value, key);

export const getRowValueByPath = (row: any, key: string): { exists: boolean; value: any } => {
  if (!key || isDangerousPathKey(key)) return { exists: false, value: undefined };
  if (hasOwn(row, key)) {
    return { exists: true, value: row[key] };
  }
  if (!key.includes(".")) {
    return { exists: false, value: undefined };
  }

  let current = row;
  for (const part of key.split(".")) {
    if (!part || DANGEROUS_OBJECT_KEYS.has(part) || !hasOwn(current, part)) {
      return { exists: false, value: undefined };
    }
    current = current[part];
  }
  return { exists: true, value: current };
};

const setValueByPath = (target: Record<string, any>, key: string, value: any) => {
  if (!key || isDangerousPathKey(key)) return;
  if (!key.includes(".")) {
    target[key] = value;
    return;
  }
  const parts = key.split(".").filter(Boolean);
  if (!parts.length || parts.some((part) => DANGEROUS_OBJECT_KEYS.has(part))) return;
  let current = target;
  for (const part of parts.slice(0, -1)) {
    if (!isRecord(current[part])) {
      current[part] = {};
    }
    current = current[part];
  }
  current[parts[parts.length - 1]] = value;
};

const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "");

const isValidCalendarDateString = (ymd: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const normalizeBoolean = (
  value: unknown,
  validationMode: TableValidationMode,
): boolean | undefined => {
  if (typeof value === "boolean") return value;
  if (validationMode === "strict") return undefined;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const normalized = asTrimmedLowercaseString(value);
    if (["true", "1", "yes", "y"].includes(normalized)) return true;
    if (["false", "0", "no", "n"].includes(normalized)) return false;
  }
  return undefined;
};

const normalizeDate = (
  value: unknown,
  validationMode: TableValidationMode,
): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (validationMode === "strict") return undefined;
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isValidCalendarDateString(trimmed) ? trimmed : undefined;
  }
  if (validationMode === "strict") return undefined;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10);
};

const normalizeDateTime = (
  value: unknown,
  validationMode: TableValidationMode,
): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (validationMode === "strict") return undefined;
    return value.toISOString();
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (validationMode === "strict") {
    if (!RFC3339_DATETIME_RE.test(trimmed)) return undefined;
    const datePart = trimmed.slice(0, 10);
    if (!isValidCalendarDateString(datePart)) return undefined;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
};

const normalizeMultiSelectInput = (
  value: unknown,
  validationMode: TableValidationMode,
): string[] | undefined => {
  if (Array.isArray(value)) {
    if (validationMode === "strict" && !value.every((item) => typeof item === "string")) {
      return undefined;
    }
    return value
      .map((item) =>
        typeof item === "string" || typeof item === "number" || typeof item === "boolean"
          ? String(item).trim()
          : ""
      )
      .filter(Boolean);
  }

  if (validationMode === "legacy" && typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return undefined;
};

/**
 * Validate a URL/URI string. Rejects dangerous schemes (`javascript:`, `data:`, `vbscript:`).
 * Only `http:` and `https:` are accepted for web-standard URL fields.
 */
export const isSafeWebUrl = (raw: string): boolean => {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
};

function sanitizeJsonValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (depth > MAX_JSON_FIELD_DEPTH) {
    return { ok: false, error: `JSON 嵌套深度超过上限（${MAX_JSON_FIELD_DEPTH}）。` };
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return { ok: true, value };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false, error: "JSON 不允许 NaN 或 Infinity 数值。" };
  }
  if (typeof value !== "object") {
    return { ok: false, error: `不支持的非 JSON 值类型：${typeof value}。` };
  }
  if (seen.has(value)) {
    return { ok: false, error: "JSON 不允许循环引用。" };
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        const res = sanitizeJsonValue(item, depth + 1, seen);
        if (!res.ok) return res;
        out.push(res.value);
      }
      return { ok: true, value: out };
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return { ok: false, error: "JSON 仅支持普通对象或数组。" };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_OBJECT_KEYS.has(k)) {
        return { ok: false, error: `JSON 包含禁止的危险键名：${k}。` };
      }
      if (v === undefined) continue;
      const res = sanitizeJsonValue(v, depth + 1, seen);
      if (!res.ok) return res;
      out[k] = res.value;
    }
    return { ok: true, value: out };
  } finally {
    seen.delete(value);
  }
}

function isValidGeoJsonObject(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string" || !GEOJSON_TYPES.has(value.type)) {
    return false;
  }
  switch (value.type) {
    case "Feature":
      return "geometry" in value && (value.geometry === null || isValidGeoJsonObject(value.geometry));
    case "FeatureCollection":
      return Array.isArray(value.features) && value.features.every((f) => isValidGeoJsonObject(f));
    case "GeometryCollection":
      return Array.isArray(value.geometries) && value.geometries.every((g) => isValidGeoJsonObject(g));
    default:
      return Array.isArray(value.coordinates);
  }
}

function validateResourceReference(
  columnName: string,
  rawValue: unknown,
): { value?: TableResourceReference; error?: string } {
  if (!isRecord(rawValue)) {
    return { error: `字段 ${columnName} 需要结构化资源引用对象 { kind, id, revision? }。` };
  }
  for (const key of Object.keys(rawValue)) {
    if (DANGEROUS_OBJECT_KEYS.has(key) || (key !== "kind" && key !== "id" && key !== "revision")) {
      return { error: `字段 ${columnName} 包含不支持的资源引用属性：${key}。` };
    }
  }
  const kind = typeof rawValue.kind === "string" ? rawValue.kind.trim() : "";
  const id = typeof rawValue.id === "string" ? rawValue.id.trim() : "";
  if (!ALLOWED_RESOURCE_REF_KINDS.has(kind)) {
    return {
      error: `字段 ${columnName} 的资源类型 kind 非法，允许值：${RESOURCE_REF_KINDS.join(", ")}。`,
    };
  }
  if (!id || id.includes("://")) {
    return { error: `字段 ${columnName} 的资源 id 必须为非空规范资源 ID（不得为 URL）。` };
  }
  if (rawValue.revision !== undefined) {
    if (typeof rawValue.revision !== "string" || !rawValue.revision.trim()) {
      return { error: `字段 ${columnName} 的 revision 必须为非空字符串。` };
    }
    return {
      value: {
        kind: kind as TableResourceReference["kind"],
        id,
        revision: rawValue.revision.trim(),
      },
    };
  }
  return { value: { kind: kind as TableResourceReference["kind"], id } };
}

const normalizeSingleValue = (
  column: TableColumn,
  rawValue: unknown,
  validationMode: TableValidationMode,
): { value?: any; error?: string } => {
  if (rawValue === undefined) {
    return { value: undefined };
  }

  if (rawValue === null) {
    if (!isColumnNullable(column)) {
      return { error: `字段 ${column.name} 不允许为 null。` };
    }
    return { value: null };
  }

  switch (column.type ?? "text") {
    case "number": {
      let num: number | undefined;
      if (validationMode === "strict") {
        num = typeof rawValue === "number" && Number.isFinite(rawValue) ? rawValue : undefined;
      } else {
        const finiteNumber = asOptionalFiniteNumber(rawValue);
        if (finiteNumber !== undefined) {
          num = finiteNumber;
        } else if (typeof rawValue === "string" && rawValue.trim()) {
          const parsed = Number(rawValue);
          if (Number.isFinite(parsed)) num = parsed;
        }
      }
      if (num === undefined) {
        return { error: `字段 ${column.name} 需要 number 值。` };
      }
      if (typeof column.minimum === "number" && Number.isFinite(column.minimum) && num < column.minimum) {
        return { error: `字段 ${column.name} 不能小于 ${column.minimum}。` };
      }
      if (typeof column.maximum === "number" && Number.isFinite(column.maximum) && num > column.maximum) {
        return { error: `字段 ${column.name} 不能大于 ${column.maximum}。` };
      }
      return { value: num };
    }
    case "boolean": {
      const normalized = normalizeBoolean(rawValue, validationMode);
      if (normalized === undefined) {
        return { error: `字段 ${column.name} 需要 boolean 值。` };
      }
      return { value: normalized };
    }
    case "date": {
      const normalized = normalizeDate(rawValue, validationMode);
      if (!normalized) {
        return { error: `字段 ${column.name} 需要有效的日历日期（YYYY-MM-DD）。` };
      }
      return { value: normalized };
    }
    case "datetime": {
      const normalized = normalizeDateTime(rawValue, validationMode);
      if (!normalized) {
        return {
          error:
            validationMode === "strict"
              ? `字段 ${column.name} 需要带明确时区的 RFC 3339 日期时间字符串。`
              : `字段 ${column.name} 需要可解析的日期时间字符串。`,
        };
      }
      return { value: normalized };
    }
    case "select": {
      if (validationMode === "strict" && typeof rawValue !== "string") {
        return { error: `字段 ${column.name} 需要字符串选项值。` };
      }
      const normalized =
        typeof rawValue === "string" || typeof rawValue === "number" || typeof rawValue === "boolean"
          ? String(rawValue).trim()
          : "";
      if (!normalized) {
        return { error: `字段 ${column.name} 需要非空字符串。` };
      }
      if (Array.isArray(column.options) && column.options.length > 0 && !column.options.includes(normalized)) {
        return {
          error: `字段 ${column.name} 只能是以下值之一：${column.options.join(", ")}。`,
        };
      }
      return { value: normalized };
    }
    case "multi_select": {
      const normalized = normalizeMultiSelectInput(rawValue, validationMode);
      if (!normalized) {
        return { error: `字段 ${column.name} 需要字符串数组，或逗号分隔字符串。` };
      }
      const allowed = Array.isArray(column.options) && column.options.length > 0
        ? column.options
        : column.items?.enum;
      if (Array.isArray(allowed) && allowed.length > 0) {
        const invalid = normalized.filter((item) => !allowed.includes(item));
        if (invalid.length > 0) {
          return {
            error: `字段 ${column.name} 包含非法选项：${invalid.join(", ")}。允许值：${allowed.join(", ")}。`,
          };
        }
      }
      return { value: normalized };
    }
    case "json": {
      if (typeof rawValue !== "object" || rawValue === null) {
        return { error: `字段 ${column.name} 需要 JSON 对象或数组。` };
      }
      const sanitized = sanitizeJsonValue(rawValue, 0, new WeakSet());
      if (!sanitized.ok) {
        return { error: `字段 ${column.name} 无效：${sanitized.error}` };
      }
      let encoded = "";
      try {
        encoded = JSON.stringify(sanitized.value);
      } catch {
        return { error: `字段 ${column.name} 无法序列化为合法 JSON。` };
      }
      if (new TextEncoder().encode(encoded).byteLength > MAX_JSON_FIELD_BYTES) {
        return {
          error: `字段 ${column.name} 超过大小限制（最大 ${MAX_JSON_FIELD_BYTES} 字节）。`,
        };
      }
      if (column.format === "geojson" && !isValidGeoJsonObject(sanitized.value)) {
        return { error: `字段 ${column.name} 需要符合 RFC 7946 的 GeoJSON 对象。` };
      }
      return { value: sanitized.value };
    }
    case "resource_ref": {
      return validateResourceReference(column.name, rawValue);
    }
    case "text":
    default: {
      let textValue: string | undefined;
      if (typeof rawValue === "string") {
        textValue = rawValue;
      } else if (
        validationMode === "legacy" &&
        (typeof rawValue === "number" || typeof rawValue === "boolean")
      ) {
        textValue = String(rawValue);
      } else if (validationMode === "strict") {
        return { error: `字段 ${column.name} 需要 string 值。` };
      } else if (typeof rawValue === "object") {
        return { error: `字段 ${column.name} 需要 string 值，不能传入对象或数组。` };
      } else {
        return { error: `字段 ${column.name} 需要 string 值。` };
      }

      if (typeof column.minLength === "number" && textValue.length < column.minLength) {
        return { error: `字段 ${column.name} 长度不能少于 ${column.minLength} 个字符。` };
      }
      if (typeof column.maxLength === "number" && textValue.length > column.maxLength) {
        return { error: `字段 ${column.name} 长度不能超过 ${column.maxLength} 个字符。` };
      }
      if ((column.format === "uri" || column.format === "url") && textValue !== "") {
        if (!isSafeWebUrl(textValue)) {
          return { error: `字段 ${column.name} 需要合法的 http/https URL。` };
        }
      }
      return { value: textValue };
    }
  }
};

/** Check required fields on values already normalized against the table schema. */
export function validateRequiredRowValues(columns: TableColumn[], values: Record<string, unknown>): string[] {
  const missing = columns.filter((column) => {
    if (!column.required) return false;
    if (!hasOwn(values, column.name)) return true;
    const val = values[column.name];
    // Explicit null is valid when the column explicitly declares nullable: true.
    if (val === null && column.nullable === true) return false;
    // 0 and false are valid values, never treated as missing.
    if (typeof val === "number" || typeof val === "boolean") return false;
    return isBlank(val);
  });
  return missing.length ? [`缺少必填字段：${missing.map((column) => column.name).join(", ")}。`] : [];
}

/**
 * Validate a complete merged row after create/update/replace against all
 * column constraints and (optionally) required fields.
 */
export function validateMergedTableRow(
  columns: TableColumn[],
  mergedRow: Record<string, unknown>,
  options: { validationMode?: TableValidationMode; checkRequired?: boolean } = {},
): string[] {
  const validationMode = options.validationMode ?? "legacy";
  const checkRequired = options.checkRequired !== false;
  const errors: string[] = [];
  for (const column of columns) {
    if (!hasOwn(mergedRow, column.name)) continue;
    const rawValue = mergedRow[column.name];
    if (rawValue === undefined) continue;
    const res = normalizeSingleValue(column, rawValue, validationMode);
    if (res.error) errors.push(res.error);
  }
  if (checkRequired) {
    errors.push(...validateRequiredRowValues(columns, mergedRow));
  }
  return errors;
}

export const normalizeRowValues = (
  columns: TableColumn[],
  values: Record<string, any>,
  options: NormalizeRowOptions = {}
): NormalizeRowResult => {
  const mode = options.mode ?? "create";
  const validationMode = options.validationMode ?? "legacy";
  const applyDefaults = options.applyDefaults !== false;
  const allowedColumns = new Map(columns.map((column) => [column.name, column]));
  const sanitizedValues: Record<string, any> = {};
  const ignoredColumns: string[] = [];
  const errors: string[] = [];

  for (const [key, value] of Object.entries(values || {})) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      errors.push(`禁止写入危险字段名：${key}。`);
      continue;
    }

    if (RESERVED_ROW_KEYS.has(key)) {
      if (validationMode === "strict") {
        errors.push(`禁止修改系统保留字段：${key}。`);
      } else {
        ignoredColumns.push(key);
      }
      continue;
    }

    const column = allowedColumns.get(key);
    if (!column) {
      if (validationMode === "strict") {
        errors.push(`未知字段：${key}。`);
      } else {
        ignoredColumns.push(key);
      }
      continue;
    }

    const normalized = normalizeSingleValue(column, value, validationMode);
    if (normalized.error) {
      errors.push(normalized.error);
      continue;
    }

    if (normalized.value !== undefined) {
      sanitizedValues[key] = normalized.value;
    }
  }

  // Apply defaults ONLY during explicit create when a column was omitted (undefined).
  if (mode === "create" && applyDefaults) {
    for (const column of columns) {
      if (column.default !== undefined && !hasOwn(sanitizedValues, column.name)) {
        const normalizedDefault = normalizeSingleValue(column, column.default, validationMode);
        if (!normalizedDefault.error && normalizedDefault.value !== undefined) {
          sanitizedValues[column.name] = normalizedDefault.value;
        }
      }
    }
  }

  if (mode === "create") errors.push(...validateRequiredRowValues(columns, sanitizedValues));

  return {
    sanitizedValues,
    ignoredColumns,
    errors,
  };
};

export const applyRowFilters = (rows: any[], filters?: RowFilters): any[] => {
  if (!filters || Object.keys(filters).length === 0) return rows;

  return rows.filter((row) =>
    Object.entries(filters).every(([key, expected]) => {
      const { exists, value: actual } = getRowValueByPath(row, key);
      if (!exists) return false;
      if (Array.isArray(expected)) {
        if (Array.isArray(actual)) {
          return expected.every((item) => actual.includes(item));
        }
        return (expected as unknown as string).includes(actual as string);
      }
      if (Array.isArray(actual)) {
        return actual.includes(expected);
      }
      return actual === expected;
    })
  );
};

export const sortRows = (
  rows: any[],
  sortBy = "updatedAt",
  sortOrder: "asc" | "desc" = "desc"
): any[] => {
  const factor = sortOrder === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = getRowValueByPath(a, sortBy).value;
    const right = getRowValueByPath(b, sortBy).value;

    if (left == null && right == null) return 0;
    if (left == null) return 1;
    if (right == null) return -1;

    if (typeof left === "number" && typeof right === "number") {
      const leftNaN = Number.isNaN(left);
      const rightNaN = Number.isNaN(right);
      if (leftNaN && rightNaN) return 0;
      if (leftNaN) return 1;
      if (rightNaN) return -1;
      if (left === right) return 0;
      return (left < right ? -1 : 1) * factor;
    }

    const leftTs = Date.parse(String(left));
    const rightTs = Date.parse(String(right));
    if (Number.isFinite(leftTs) && Number.isFinite(rightTs)) {
      return (leftTs - rightTs) * factor;
    }

    return String(left).localeCompare(String(right)) * factor;
  });
};

export const pickRowColumns = (
  row: any,
  columns?: string[],
  options: { includeBaseFields?: boolean } = {}
): any => {
  if (!Array.isArray(columns) || columns.length === 0) return row;

  const picked: Record<string, any> = {};
  for (const key of columns) {
    const { exists, value } = getRowValueByPath(row, key);
    if (exists) {
      setValueByPath(picked, key, value);
    }
  }

  if (options.includeBaseFields !== false) {
    for (const baseKey of ["dbKey", "rowId", "tenantId", "tableId", "createdAt", "updatedAt"]) {
      if (hasOwn(row, baseKey)) {
        picked[baseKey] = row[baseKey];
      }
    }
  }

  return picked;
};

export const formatKnownColumns = (tableMeta: TableMeta): string =>
  tableMeta.columns.map((column) => column.name).join(", ") || "(无列定义)";
