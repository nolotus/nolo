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
      description: "One-time scheduled trigger. Completes after a successful run.",
      properties: {
        type: { type: "string", enum: ["once"] },
        runAt: {
          oneOf: [{ type: "string", format: "date-time" }, { type: "integer", minimum: 1 }],
          description: "ISO 8601 date-time with offset or Unix epoch milliseconds.",
        },
        timezone: { type: "string", description: "Optional display timezone." },
      },
      required: ["type", "runAt"],
      additionalProperties: false,
    },
    {
      type: "object",
      description:
        "Inbound email trigger. Cheap code-side filters are evaluated before starting an Agent run. " +
        "Set acceptAll=true to fire on every inbound email. Otherwise provide at least one of " +
        "fromContains, subjectContains, fromContainsAny, or subjectContainsAny — within a single " +
        "field, *Any arrays are OR'd; across fields they are AND'd.",
      properties: {
        type: { type: "string", enum: ["email"] },
        acceptAll: {
          type: "boolean",
          description:
            "When true the automation fires on every inbound email for the bound agent mailbox — no content filtering.",
        },
        fromContains: {
          type: "string",
          description: "Case-insensitive substring match against sender email address.",
        },
        subjectContains: {
          type: "string",
          description: "Case-insensitive substring match against email subject.",
        },
        fromContainsAny: {
          type: "array",
          description:
            "OR'd substring match against sender email — matches if ANY listed needle appears in the From header.",
          items: { type: "string" },
          minItems: 1,
        },
        subjectContainsAny: {
          type: "array",
          description:
            "OR'd substring match against email subject — matches if ANY listed needle appears in the Subject.",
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
  description: "Execution location. Defaults to server. A named machine never falls back to server.",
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
