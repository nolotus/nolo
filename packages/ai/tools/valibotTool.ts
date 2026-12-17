import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";

const jsonSchemaCache = new WeakMap<object, Record<string, unknown>>();

export interface FormatValibotIssuesOptions {
  /** Maximum number of issues to include (default 5). */
  maxIssues?: number;
  /** Maximum total character length of the formatted summary (default 400). */
  maxChars?: number;
  /** Fallback text when `issues` is empty (default "Invalid input arguments."). */
  fallback?: string;
}

const DEFAULT_MAX_ISSUES = 5;
const DEFAULT_MAX_CHARS = 400;
const DEFAULT_FALLBACK = "Invalid input arguments.";
const MAX_RECEIVED_CHARS = 32;
const RECEIVED_PREFIXES = ["but received ", "Received "] as const;

function sanitizeIssueMessage(issue: v.BaseIssue<unknown>): string {
  const message = issue.message;
  const received = issue.received;
  if (typeof received !== "string" || received.length === 0) {
    return message;
  }

  let matchedPrefix: string | null = null;
  let matchedSuffix: string | null = null;
  for (const prefix of RECEIVED_PREFIXES) {
    const candidate = `${prefix}${received}`;
    if (message.endsWith(candidate)) {
      matchedPrefix = prefix;
      matchedSuffix = candidate;
      break;
    }
  }
  if (!matchedPrefix || !matchedSuffix) {
    return message;
  }

  // For `strict_object`, `received` is the unexpected property name (e.g. `"foo"`),
  // which is helpful to show unless unusually long.
  if (issue.type === "strict_object") {
    if (received.length > MAX_RECEIVED_CHARS) {
      return `${message.slice(0, -matchedSuffix.length)}${matchedPrefix}<key>`;
    }
    return message;
  }
  // Never echo raw quoted string values (which may contain secrets or large payloads).
  if (received.length >= 2 && received.startsWith('"') && received.endsWith('"')) {
    return `${message.slice(0, -matchedSuffix.length)}${matchedPrefix}string`;
  }
  if (received.length > MAX_RECEIVED_CHARS) {
    return `${message.slice(0, -matchedSuffix.length)}${matchedPrefix}<value>`;
  }
  return message;
}

function sanitizePathSegment(key: unknown): string {
  const raw = String(key);
  if (raw.length === 0) return "";
  return raw.length > MAX_RECEIVED_CHARS ? "<key>" : raw;
}

/**
 * Formats Valibot validation issues into a concise, bounded, path-aware summary
 * without echoing raw quoted string values or oversized keys.
 */
export function formatValibotIssues(
  issues: ReadonlyArray<v.BaseIssue<unknown>>,
  options: FormatValibotIssuesOptions = {},
): string {
  const maxIssues = Math.max(1, options.maxIssues ?? DEFAULT_MAX_ISSUES);
  const maxChars = Math.max(16, options.maxChars ?? DEFAULT_MAX_CHARS);
  const fallback = options.fallback ?? DEFAULT_FALLBACK;

  if (!issues || issues.length === 0) {
    return fallback;
  }

  const shown = issues.slice(0, maxIssues);
  const parts = shown.map((issue) => {
    const path = issue.path
      ?.map((segment) => sanitizePathSegment(segment.key))
      .filter((key) => key.length > 0)
      .join(".");
    const message = sanitizeIssueMessage(issue);
    return path ? `${path}: ${message}` : message;
  });

  const remaining = issues.length - shown.length;
  let formatted = parts.join("; ");
  if (remaining > 0) {
    formatted += ` (+${remaining} more)`;
  }

  if (formatted.length > maxChars) {
    return `${formatted.slice(0, maxChars - 3).trimEnd()}...`;
  }
  return formatted;
}

/**
 * Convert a Valibot object schema into the tool `FunctionSchema` shape expected by
 * `packages/ai/tools/index.ts` and LLM tool callers. Keeps MCP, HTTP routes, and
 * Web tools on one Valibot SSOT without hand-writing JSON Schema objects.
 *
 * Results are memoized per Valibot schema reference via WeakMap (auto-GC'd).
 */
export function valibotToolSchema<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  name: string,
  description: string,
  schema: TSchema,
) {
  let parameters = jsonSchemaCache.get(schema);
  if (!parameters) {
    const jsonSchema = toJsonSchema(schema, { errorMode: "ignore" }) as Record<string, unknown>;
    const { $schema: _drop, ...rest } = jsonSchema;
    parameters = rest;
    jsonSchemaCache.set(schema, parameters);
  }
  return {
    name,
    description,
    parameters,
  };
}
