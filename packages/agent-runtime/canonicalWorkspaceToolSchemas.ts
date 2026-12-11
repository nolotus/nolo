/**
 * Single Valibot canonical workspace tool contract (B3-Core PR 3).
 *
 * One definition per canonical tool produces:
 * 1. TypeScript input types (`v.InferOutput`)
 * 2. Compact LLM-facing JSON Schema (cached via WeakMap)
 * 3. Runtime validation + legacy parameter normalization (`filePath -> path`, `timeoutMs -> timeout_s`, C11)
 */

import * as v from "valibot";
import { toJsonSchema } from "@valibot/to-json-schema";

const cachedJsonSchemas = new WeakMap<object, Record<string, unknown>>();

function toCachedJsonSchema(schema: v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>): Record<string, unknown> {
  const existing = cachedJsonSchemas.get(schema);
  if (existing) return existing;
  const generated = toJsonSchema(schema, { errorMode: "ignore" }) as Record<string, unknown>;
  delete generated.$schema;
  cachedJsonSchemas.set(schema, generated);
  return generated;
}

// ── Canonical Valibot Schemas ───────────────────────────────────────────────

export const canonicalReadFileInputSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1), v.description("Relative file path inside workspace root.")),
  startLine: v.optional(v.pipe(v.number(), v.description("1-based start line (inclusive)."))),
  endLine: v.optional(v.pipe(v.number(), v.description("1-based end line (inclusive)."))),
});

export const canonicalWriteFileInputSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1), v.description("Relative file path inside workspace root.")),
  content: v.pipe(v.string(), v.description("Full file content to write.")),
  overwrite: v.optional(v.pipe(v.boolean(), v.description("Allow overwriting existing file (default false)."))),
});

export const canonicalEditFileInputSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1), v.description("Relative file path inside workspace root.")),
  oldText: v.pipe(v.string(), v.description("Exact text snippet to replace.")),
  newText: v.pipe(v.string(), v.description("Replacement text.")),
  replaceAll: v.optional(v.pipe(v.boolean(), v.description("Replace all occurrences (default false)."))),
});

export const canonicalExecShellInputSchema = v.object({
  command: v.pipe(v.string(), v.minLength(1), v.description("Shell command to run.")),
  cwd: v.optional(v.pipe(v.string(), v.description("Working directory relative to workspace root."))),
  timeout_s: v.optional(v.pipe(v.number(), v.minValue(1), v.description("Optional timeout in seconds (host-capped)."))),
});

export type CanonicalReadFileInput = v.InferOutput<typeof canonicalReadFileInputSchema>;
export type CanonicalWriteFileInput = v.InferOutput<typeof canonicalWriteFileInputSchema>;
export type CanonicalEditFileInput = v.InferOutput<typeof canonicalEditFileInputSchema>;
export type CanonicalExecShellInput = v.InferOutput<typeof canonicalExecShellInputSchema>;

// ── OpenAI Tool Declarations (Single Source of Truth) ───────────────────────

export function buildCanonicalWorkspaceOpenAiTools() {
  return [
    {
      type: "function" as const,
      function: {
        name: "readFile",
        description: "Read a text file relative to workspace root (optional 1-based startLine..endLine).",
        parameters: toCachedJsonSchema(canonicalReadFileInputSchema),
      },
    },
    {
      type: "function" as const,
      function: {
        name: "writeFile",
        description: "Create or overwrite a file relative to workspace root. Prefer editFile for partial edits.",
        parameters: toCachedJsonSchema(canonicalWriteFileInputSchema),
      },
    },
    {
      type: "function" as const,
      function: {
        name: "editFile",
        description: "Replace an exact text snippet in a file (readFile first).",
        parameters: toCachedJsonSchema(canonicalEditFileInputSchema),
      },
    },
    {
      type: "function" as const,
      function: {
        name: "execShell",
        description: "Run a shell command in workspace/sandbox with optional host-capped timeout_s.",
        parameters: toCachedJsonSchema(canonicalExecShellInputSchema),
      },
    },
  ];
}

// ── C11: Legacy Parameter Normalization (RN / Web / Old CLI compat) ─────────

export function normalizeCanonicalWorkspaceToolArgs(
  toolName: string,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...rawArgs };

  if (
    (toolName === "readFile" || toolName === "writeFile" || toolName === "editFile" || toolName === "applyEdit") &&
    normalized.path === undefined &&
    typeof normalized.filePath === "string"
  ) {
    normalized.path = normalized.filePath;
    delete normalized.filePath;
  }

  if (
    toolName === "execShell" &&
    normalized.timeout_s === undefined &&
    typeof normalized.timeoutMs === "number" &&
    Number.isFinite(normalized.timeoutMs) &&
    normalized.timeoutMs > 0
  ) {
    normalized.timeout_s = Math.max(1, Math.ceil(normalized.timeoutMs / 1000));
    delete normalized.timeoutMs;
  }

  return normalized;
}
