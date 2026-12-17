// 文件: render/table/formViewEngine.ts
//
// Derives form fields, defaults, and submission validation DIRECTLY from
// canonical TableMeta + the shared row schema and mutation validator.

import {
  buildTableRowJsonSchema,
  isColumnNullable,
  RESERVED_TABLE_ROW_SYSTEM_KEYS,
} from "./tableJsonSchema";
import { normalizeRowValues } from "./toolValueUtils";
import type {
  TableColumn,
  TableColumnType,
  TableFormViewConfig,
  TableMeta,
} from "./types";

export type FormFieldInputKind =
  | "text"
  | "number"
  | "checkbox"
  | "date"
  | "datetime-local"
  | "select"
  | "multi_select"
  | "textarea_json"
  | "uri"
  | "email";

export interface DerivedFormField {
  columnId: string;
  name: string;
  label: string;
  columnType: TableColumnType;
  inputKind: FormFieldInputKind;
  required: boolean;
  nullable: boolean;
  defaultValue: unknown;
  enumOptions?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: string;
  description?: string;
  jsonSchemaProperty: Record<string, unknown>;
}

export interface DerivedFormDescriptor {
  fields: DerivedFormField[];
  jsonSchema: Record<string, unknown>;
  publicIntakeMode: boolean;
  publicIntakeSlug?: string;
  excludedByPublicIntake: string[];
}

function resolveInputKind(column: TableColumn): FormFieldInputKind {
  switch (column.type ?? "text") {
    case "number":
      return "number";
    case "boolean":
      return "checkbox";
    case "date":
      return "date";
    case "datetime":
      return "datetime-local";
    case "select":
      return "select";
    case "multi_select":
      return "multi_select";
    case "json":
    case "resource_ref":
      return "textarea_json";
    case "text":
    default:
      if (column.format === "uri" || column.format === "url") return "uri";
      if (column.format === "email") return "email";
      return "text";
  }
}

/**
 * Derive form fields directly from TableMeta + buildTableRowJsonSchema(tableMeta, "create").
 * Never introduces a parallel FormSchema.
 */
export function deriveFormFieldsFromTableMeta(
  tableMeta: Pick<
    TableMeta,
    "tableId" | "displayName" | "description" | "schemaVersion" | "columns" | "publicIntake"
  >,
  formConfig?: TableFormViewConfig,
): DerivedFormDescriptor {
  const jsonSchema = buildTableRowJsonSchema(tableMeta, "create");
  const properties = (jsonSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const requiredSet = new Set<string>(
    Array.isArray(jsonSchema.required) ? (jsonSchema.required as string[]) : [],
  );

  const columns = Array.isArray(tableMeta.columns) ? tableMeta.columns : [];
  const columnById = new Map<string, TableColumn>(columns.map((c) => [c.id, c]));

  let orderedColumns: TableColumn[];
  if (formConfig?.fieldColumnIds && formConfig.fieldColumnIds.length > 0) {
    orderedColumns = formConfig.fieldColumnIds
      .map((id) => columnById.get(id))
      .filter((col): col is TableColumn => Boolean(col));
  } else {
    orderedColumns = [...columns];
  }

  const publicIntakeMode = formConfig?.allowPublicIntake === true;
  const publicIntakeAllowed =
    publicIntakeMode && tableMeta.publicIntake?.enabled
      ? new Set(tableMeta.publicIntake.allowedFields)
      : publicIntakeMode
        ? new Set<string>()
        : null;
  const publicIntakeRequired =
    publicIntakeMode && tableMeta.publicIntake?.enabled
      ? new Set(tableMeta.publicIntake.requiredFields ?? [])
      : null;

  const excludedByPublicIntake: string[] = [];
  const fields: DerivedFormField[] = [];

  for (const column of orderedColumns) {
    if ((RESERVED_TABLE_ROW_SYSTEM_KEYS as readonly string[]).includes(column.name)) {
      continue;
    }
    const propSchema = Object.hasOwn(properties, column.name)
      ? properties[column.name]
      : undefined;
    if (!propSchema) continue;

    if (publicIntakeAllowed && !publicIntakeAllowed.has(column.name)) {
      excludedByPublicIntake.push(column.name);
      continue;
    }

    const enumFromSchema = Array.isArray(propSchema.enum)
      ? (propSchema.enum as unknown[]).filter((v): v is string => typeof v === "string")
      : Array.isArray((propSchema.items as Record<string, unknown> | undefined)?.enum)
        ? (((propSchema.items as Record<string, unknown>).enum as unknown[]).filter(
            (v): v is string => typeof v === "string",
          ))
        : column.options;

    const required =
      requiredSet.has(column.name) || Boolean(publicIntakeRequired?.has(column.name));

    fields.push({
      columnId: column.id,
      name: column.name,
      label: column.label || column.name,
      columnType: column.type ?? "text",
      inputKind: resolveInputKind(column),
      required,
      nullable: isColumnNullable(column),
      defaultValue: propSchema.default !== undefined ? propSchema.default : column.default,
      ...(enumFromSchema && enumFromSchema.length > 0 ? { enumOptions: enumFromSchema } : {}),
      ...(typeof propSchema.minimum === "number" ? { minimum: propSchema.minimum } : {}),
      ...(typeof propSchema.maximum === "number" ? { maximum: propSchema.maximum } : {}),
      ...(typeof propSchema.minLength === "number" ? { minLength: propSchema.minLength } : {}),
      ...(typeof propSchema.maxLength === "number" ? { maxLength: propSchema.maxLength } : {}),
      ...(typeof propSchema.format === "string"
        ? { format: propSchema.format }
        : typeof propSchema["x-format"] === "string"
          ? { format: String(propSchema["x-format"]) }
          : {}),
      ...(typeof propSchema.description === "string"
        ? { description: propSchema.description }
        : {}),
      jsonSchemaProperty: propSchema,
    });
  }

  return {
    fields,
    jsonSchema,
    publicIntakeMode,
    publicIntakeSlug: formConfig?.publicIntakeSlug ?? tableMeta.publicIntake?.slug,
    excludedByPublicIntake,
  };
}

export function buildInitialFormValues(fields: readonly DerivedFormField[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      values[field.name] = field.defaultValue;
    } else if (field.columnType === "boolean") {
      values[field.name] = false;
    } else if (field.columnType === "multi_select") {
      values[field.name] = [];
    } else {
      values[field.name] = "";
    }
  }
  return values;
}

export type FormValidationResult =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; fieldErrors: Record<string, string>; errors: string[] };

/** Adapt browser inputs and field selection; business rules stay in the Table validator. */
export function validateFormSubmission(
  tableMeta: Pick<
    TableMeta,
    "tableId" | "displayName" | "description" | "schemaVersion" | "columns" | "publicIntake"
  >,
  rawValues: Record<string, unknown>,
  formConfig?: TableFormViewConfig,
): FormValidationResult {
  const { fields, publicIntakeMode } = deriveFormFieldsFromTableMeta(tableMeta, formConfig);
  const extraRequired = new Set(publicIntakeMode && tableMeta.publicIntake?.enabled
    ? tableMeta.publicIntake.requiredFields : []);
  const columns = tableMeta.columns.map((column) =>
    extraRequired.has(column.name) ? { ...column, required: true } : column,
  );
  const fieldErrors: Record<string, string> = {};
  const values: Record<string, unknown> = Object.create(null);

  for (const field of fields) {
    let raw = Object.hasOwn(rawValues, field.name) ? rawValues[field.name] : undefined;
    if (typeof raw === "string" && !raw.trim()) raw = undefined;
    if (field.inputKind === "textarea_json" && typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        fieldErrors[field.name] = `${field.label} 必须是合法 JSON。`;
        continue;
      }
    }
    values[field.name] = raw;
  }

  // Visibility only limits user input, not the create contract or its defaults.
  const result = normalizeRowValues(columns, values, { mode: "create" });
  if (!result.errors.length && !Object.keys(fieldErrors).length) {
    return { ok: true, values: result.sanitizedValues };
  }

  // Attribute errors to visible fields without replacing the full-row check.
  const visibleIds = new Set(fields.map((field) => field.columnId));
  for (const column of columns) {
    if (!visibleIds.has(column.id) || Object.hasOwn(fieldErrors, column.name)) continue;
    const { errors } = normalizeRowValues([column], { [column.name]: values[column.name] }, { mode: "create" });
    if (errors.length) fieldErrors[column.name] = errors[0];
  }
  return { ok: false, fieldErrors, errors: [...new Set([...result.errors, ...Object.values(fieldErrors)])] };
}
