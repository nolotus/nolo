import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";

const jsonSchemaCache = new WeakMap<object, Record<string, unknown>>();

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
