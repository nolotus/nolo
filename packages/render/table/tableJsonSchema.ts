import type { TableColumn, TableMeta } from "./types";

export const JSON_SCHEMA_DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

export type TableJsonSchemaVariant = "create" | "patch" | "row";

export const RESOURCE_REF_KINDS = [
  "page",
  "file",
  "image",
  "attachment",
  "table",
  "table_row",
  "app",
  "agent",
] as const;

export const RESERVED_TABLE_ROW_SYSTEM_KEYS = [
  "dbKey",
  "tenantId",
  "tableId",
  "rowId",
  "type",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "revision",
] as const;

/**
 * Determine whether a column allows explicit `null`.
 * - Explicit `column.nullable === true` allows `null`.
 * - Explicit `column.nullable === false` forbids `null`.
 * - Otherwise, non-required columns default to nullable=true and required columns to nullable=false.
 */
export function isColumnNullable(column: TableColumn): boolean {
  if (typeof column.nullable === "boolean") return column.nullable;
  return column.required !== true;
}

function buildColumnPropertySchema(column: TableColumn): Record<string, unknown> {
  const nullable = isColumnNullable(column);
  const withNullable = (baseType: string | string[]) => {
    if (!nullable) return baseType;
    if (Array.isArray(baseType)) {
      return baseType.includes("null") ? baseType : [...baseType, "null"];
    }
    return [baseType, "null"];
  };

  const schema: Record<string, unknown> = {};
  if (column.description) schema.description = column.description;
  else if (column.label && column.label !== column.name) schema.title = column.label;
  if (column.default !== undefined) schema.default = column.default;

  switch (column.type ?? "text") {
    case "number": {
      schema.type = withNullable("number");
      if (typeof column.minimum === "number" && Number.isFinite(column.minimum)) {
        schema.minimum = column.minimum;
      }
      if (typeof column.maximum === "number" && Number.isFinite(column.maximum)) {
        schema.maximum = column.maximum;
      }
      break;
    }
    case "boolean": {
      schema.type = withNullable("boolean");
      break;
    }
    case "date": {
      schema.type = withNullable("string");
      schema.format = "date";
      break;
    }
    case "datetime": {
      schema.type = withNullable("string");
      schema.format = "date-time";
      break;
    }
    case "select": {
      schema.type = withNullable("string");
      if (Array.isArray(column.options) && column.options.length > 0) {
        schema.enum = nullable ? [...column.options, null] : [...column.options];
      }
      break;
    }
    case "multi_select": {
      schema.type = withNullable("array");
      const itemSchema: Record<string, unknown> = { type: "string" };
      if (Array.isArray(column.options) && column.options.length > 0) {
        itemSchema.enum = [...column.options];
      } else if (column.items?.enum?.length) {
        itemSchema.enum = [...column.items.enum];
      }
      schema.items = itemSchema;
      break;
    }
    case "json": {
      if (column.format === "geojson") {
        schema.type = withNullable("object");
        schema["x-format"] = "geojson";
      } else {
        schema.type = withNullable(["object", "array"]);
        if (column.items?.type) {
          schema.items = {
            type: column.items.type,
            ...(column.items.enum?.length ? { enum: [...column.items.enum] } : {}),
          };
        }
      }
      break;
    }
    case "resource_ref": {
      const refObject: Record<string, unknown> = {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...RESOURCE_REF_KINDS] },
          id: { type: "string", minLength: 1 },
          revision: { type: "string", minLength: 1 },
        },
        required: ["kind", "id"],
        additionalProperties: false,
      };
      if (nullable) {
        schema.oneOf = [refObject, { type: "null" }];
      } else {
        Object.assign(schema, refObject);
      }
      schema["x-nolo-semantic-type"] = "resource_ref";
      break;
    }
    case "text":
    default: {
      schema.type = withNullable("string");
      if (typeof column.minLength === "number" && Number.isInteger(column.minLength) && column.minLength >= 0) {
        schema.minLength = column.minLength;
      }
      if (typeof column.maxLength === "number" && Number.isInteger(column.maxLength) && column.maxLength >= 0) {
        schema.maxLength = column.maxLength;
      }
      if (column.format === "uri" || column.format === "url") {
        schema.format = "uri";
      } else if (column.format) {
        schema.format = column.format;
      }
      break;
    }
  }

  return schema;
}

/**
 * Export a JSON Schema Draft 2020-12 subset directly from canonical `TableMeta`.
 *
 * - `create`: writable business columns with `required` list and `additionalProperties: false`.
 * - `patch`: writable business columns with no `required` list (partial updates).
 * - `row`: complete stored row contract including read-only system metadata fields.
 *
 * Presentation-only fields (`width`, `views`, `icon`) are intentionally excluded.
 */
export function buildTableRowJsonSchema(
  tableMeta: Pick<TableMeta, "tableId" | "displayName" | "description" | "schemaVersion" | "columns">,
  variant: TableJsonSchemaVariant = "create",
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  if (variant === "row") {
    properties.dbKey = { type: "string", readOnly: true };
    properties.tenantId = { type: "string", readOnly: true };
    properties.tableId = { type: "string", readOnly: true };
    properties.rowId = { type: "string", readOnly: true };
    properties.type = { const: "table_row", readOnly: true };
    properties.createdAt = { type: "string", format: "date-time", readOnly: true };
    properties.updatedAt = { type: "string", format: "date-time", readOnly: true };
    properties.deletedAt = { type: ["string", "null"], format: "date-time", readOnly: true };
    required.push("dbKey", "tenantId", "tableId", "rowId", "type");
  }

  const columns = Array.isArray(tableMeta.columns) ? tableMeta.columns : [];
  for (const column of columns) {
    if (
      !column?.name ||
      column.name === "__proto__" ||
      column.name === "prototype" ||
      column.name === "constructor" ||
      (RESERVED_TABLE_ROW_SYSTEM_KEYS as readonly string[]).includes(column.name)
    ) {
      continue;
    }
    properties[column.name] = buildColumnPropertySchema(column);
    if ((variant === "create" || variant === "row") && column.required === true) {
      required.push(column.name);
    }
  }

  const schema: Record<string, unknown> = {
    $schema: JSON_SCHEMA_DRAFT_2020_12,
    type: "object",
    title: tableMeta.displayName || tableMeta.tableId,
    ...(tableMeta.description ? { description: tableMeta.description } : {}),
    "x-schema-version": resolveTableSchemaVersion(tableMeta.schemaVersion),
    properties,
    additionalProperties: false,
  };

  if (required.length > 0) {
    schema.required = required;
  }

  return schema;
}

export function resolveTableSchemaVersion(schemaVersion: unknown): number {
  return typeof schemaVersion === "number" && Number.isInteger(schemaVersion) && schemaVersion >= 1
    ? schemaVersion
    : 1;
}

function columnContractSignature(column: TableColumn): string {
  return JSON.stringify({
    id: column.id,
    name: column.name,
    type: column.type ?? "text",
    required: column.required === true,
    nullable: isColumnNullable(column),
    default: column.default ?? null,
    minimum: column.minimum ?? null,
    maximum: column.maximum ?? null,
    minLength: column.minLength ?? null,
    maxLength: column.maxLength ?? null,
    format: column.format ?? null,
    options: column.options ?? null,
    items: column.items ?? null,
  });
}

/**
 * Distinguish data-contract schema changes (which must bump `schemaVersion`)
 * from presentation-only / metadata-only edits (`label`, `description`, `width`, `views`).
 */
export function hasTableDataContractChanged(
  prevColumns: readonly TableColumn[],
  nextColumns: readonly TableColumn[],
): boolean {
  if (prevColumns.length !== nextColumns.length) return true;
  const prevById = new Map(prevColumns.map((col) => [col.id || col.name, columnContractSignature(col)]));
  for (const col of nextColumns) {
    const key = col.id || col.name;
    if (prevById.get(key) !== columnContractSignature(col)) return true;
  }
  return false;
}

export function computeNextTableSchemaVersion(
  currentVersion: unknown,
  prevColumns: readonly TableColumn[],
  nextColumns: readonly TableColumn[],
): number {
  const base = resolveTableSchemaVersion(currentVersion);
  return hasTableDataContractChanged(prevColumns, nextColumns) ? base + 1 : base;
}
