import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";

/**
 * Convert a Valibot object schema into the tool `FunctionSchema` shape expected by
 * `packages/ai/tools/index.ts` and LLM tool callers. Keeps MCP, HTTP routes, and
 * Web tools on one Valibot SSOT without hand-writing JSON Schema objects.
 */
export function valibotToolSchema<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  name: string,
  description: string,
  schema: TSchema,
) {
  const jsonSchema = toJsonSchema(schema, { errorMode: "ignore" }) as Record<string, unknown>;
  const { $schema: _drop, ...parameters } = jsonSchema;
  return {
    name,
    description,
    parameters,
  };
}
