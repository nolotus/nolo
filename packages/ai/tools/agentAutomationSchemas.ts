export const agentAutomationTriggerSchema = {
  oneOf: [
    {
      type: "object",
      description: "Cron trigger.",
      properties: {
        type: { type: "string", enum: ["cron"] },
        expression: {
          type: "string",
          description: "Cron expression, e.g. 0 9 * * *.",
        },
        timezone: {
          type: "string",
          description: "Optional timezone, e.g. Asia/Shanghai.",
        },
      },
      required: ["type", "expression"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "One-time trigger (completes after run).",
      properties: {
        type: { type: "string", enum: ["once"] },
        runAt: {
          oneOf: [{ type: "string", format: "date-time" }, { type: "integer", minimum: 1 }],
          description: "ISO 8601 date-time or Unix ms.",
        },
        timezone: { type: "string", description: "Optional display timezone." },
      },
      required: ["type", "runAt"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "Inbound email trigger: acceptAll=true or ≥1 filter (*Any=OR, cross-field=AND).",
      properties: {
        type: { type: "string", enum: ["email"] },
        acceptAll: {
          type: "boolean",
          description: "Fire on all inbound emails (no filter).",
        },
        fromContains: {
          type: "string",
          description: "Case-insensitive sender substring.",
        },
        subjectContains: {
          type: "string",
          description: "Case-insensitive subject substring.",
        },
        fromContainsAny: {
          type: "array",
          description: "OR sender substrings.",
          items: { type: "string" },
          minItems: 1,
        },
        subjectContainsAny: {
          type: "array",
          description: "OR subject substrings.",
          items: { type: "string" },
          minItems: 1,
        },
      },
      required: ["type"],
      anyOf: [
        { required: ["acceptAll"] },
        { required: ["fromContains"] },
        { required: ["subjectContains"] },
        { required: ["fromContainsAny"] },
        { required: ["subjectContainsAny"] },
      ],
      additionalProperties: false,
    },
  ],
};

export const automationMachineIdPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$";

export const agentAutomationExecutionTargetSchema = {
  oneOf: [
    {
      type: "object",
      properties: { kind: { type: "string", enum: ["server"] } },
      required: ["kind"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["machine"] },
        machineId: { type: "string", pattern: automationMachineIdPattern },
      },
      required: ["kind", "machineId"],
      additionalProperties: false,
    },
  ],
  description: "Execution target (default server; named machine never falls back).",
};

export const agentAutomationStopPolicySchema = {
  type: "object",
  properties: {
    maxRuns: { type: "integer", minimum: 1, maximum: 10000 },
    stopOnSuccess: { type: "boolean" },
  },
  additionalProperties: false,
  description: "Stop conditions for timed runs (once or cron).",
};
