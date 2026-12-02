import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";

export interface OpenAIFunctionToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Build an OpenAI-compatible function tool schema from a Valibot object schema
 * so TypeScript types, runtime validation, and LLM JSON Schema share one source of truth.
 */
export function buildFunctionToolSchema<
  TSchema extends v.ObjectSchema<v.ObjectEntries, v.ErrorMessage<v.ObjectIssue> | undefined>,
>(spec: {
  name: string;
  description: string;
  parameters: TSchema;
}): OpenAIFunctionToolSchema {
  const { $schema: _ignored, ...parameters } = toJsonSchema(spec.parameters) as Record<
    string,
    unknown
  >;
  if (parameters.type !== "object") {
    throw new Error(
      `Tool "${spec.name}" parameters schema must serialize to JSON Schema type "object".`,
    );
  }
  return {
    type: "function",
    function: {
      name: spec.name,
      description: spec.description,
      parameters,
    },
  };
}
