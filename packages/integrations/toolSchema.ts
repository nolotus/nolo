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

const parametersCache = new WeakMap<object, Record<string, unknown>>();

/**
 * Build an OpenAI-compatible function tool schema from a Valibot object schema
 * so TypeScript types, runtime validation, and LLM JSON Schema share one source of truth.
 *
 * Serialized parameters are memoized per Valibot schema reference via WeakMap.
 */
export function buildFunctionToolSchema<
  TSchema extends v.ObjectSchema<v.ObjectEntries, v.ErrorMessage<v.ObjectIssue> | undefined>,
>(spec: {
  name: string;
  description: string;
  parameters: TSchema;
}): OpenAIFunctionToolSchema {
  let parameters = parametersCache.get(spec.parameters);
  if (!parameters) {
    const { $schema: _ignored, ...rest } = toJsonSchema(spec.parameters) as Record<
      string,
      unknown
    >;
    if (rest.type !== "object") {
      throw new Error(
        `Tool "${spec.name}" parameters schema must serialize to JSON Schema type "object".`,
      );
    }
    parameters = rest;
    parametersCache.set(spec.parameters, parameters);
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
