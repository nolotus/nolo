/**
 * Minimal SDK & Protocol Contract for App -> Agent invocation (Phase 4A).
 *
 * Security invariants:
 * - Apps address bound Agents ONLY by explicit `alias` (never raw `agentKey`).
 * - Closed-schema inputs strictly forbid machine paths, shell commands, full
 *   account tokens, or App binding passthroughs.
 * - Ready to wire into the shared App Runtime Gateway once Phase 3B merges.
 */
import * as v from "valibot";

export const APP_AGENT_FORBIDDEN_INPUT_KEYS = [
  "agentKey",
  "primaryAgentKey",
  "machinePath",
  "workspacePath",
  "requestedWorkspacePath",
  "cwd",
  "shell",
  "command",
  "authToken",
  "accountToken",
  "accessToken",
  "refreshToken",
  "cookies",
  "cookie",
  "appBindings",
  "bindings",
  "bypassApproval",
  "bypassUserApproval",
] as const;

const FORBIDDEN_PROTOTYPE_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
const FORBIDDEN_INPUT_KEY_SET = new Set<string>([
  ...APP_AGENT_FORBIDDEN_INPUT_KEYS,
  ...FORBIDDEN_PROTOTYPE_KEYS,
]);

export const AppAgentAliasSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(64),
  v.regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, "Alias must be an alphanumeric identifier"),
  v.check(
    (alias) => !FORBIDDEN_PROTOTYPE_KEYS.has(alias.toLowerCase()),
    "Alias cannot be a reserved property name",
  ),
);

export const AppAgentSubjectRefSchema = v.strictObject({
  kind: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  id: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256)),
  role: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
});

export type AppAgentSubjectRef = v.InferOutput<typeof AppAgentSubjectRefSchema>;

export const AppAgentRunInputSchema = v.strictObject({
  prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(16_000)),
  idempotencyKey: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(128))),
  subjectRefs: v.optional(v.pipe(v.array(AppAgentSubjectRefSchema), v.maxLength(32))),
  contextSummary: v.optional(v.pipe(v.string(), v.maxLength(4_000))),
  structuredInput: v.optional(v.record(v.string(), v.unknown())),
  waitSeconds: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(60))),
});

export type AppAgentRunInput = v.InferOutput<typeof AppAgentRunInputSchema>;

export const AppAgentRuntimeTargetKindSchema = v.picklist(["server", "machine", "docker"]);
export type AppAgentRuntimeTargetKind = v.InferOutput<typeof AppAgentRuntimeTargetKindSchema>;

export interface AppAgentBinding {
  appId: string;
  alias: string;
  agentKey: string;
  ownerUserId: string;
  status: "active" | "revoked";
  /** Optional explicit runtime target pinned by owner when creating the binding. */
  runtimeTarget?: {
    kind: AppAgentRuntimeTargetKind;
    machineId?: string;
  };
  /** When true, runs require explicit user approval and cannot auto-execute. */
  requiresApproval?: boolean;
  /** Optional explicit allowlist of caller userIds (defaults to ownerUserId). */
  allowedCallerUserIds?: readonly string[];
  createdAt: string;
  revokedAt?: string;
}

export type AppAgentRunLifecycleStatus =
  | "pending"
  | "queued"
  | "started"
  | "running"
  | "waiting_approval"
  | "done"
  | "completed"
  | "failed"
  | "cancelled"
  | "orphaned"
  | "superseded"
  | "unknown";

export function parseAppAgentRunStatus(status: unknown): AppAgentRunLifecycleStatus {
  switch (status) {
    case "pending": case "queued": case "started": case "running": case "waiting_approval":
    case "done": case "completed": case "failed": case "cancelled": case "orphaned": case "superseded":
      return status;
    default:
      return "unknown";
  }
}

export type AppAgentExecutionOutcome =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked"
  | "unknown";

export interface AppAgentRunHandle {
  runId: string;
  dialogId: string;
  dialogKey: string;
  alias: string;
  status: AppAgentRunLifecycleStatus;
  executionOutcome: AppAgentExecutionOutcome;
  replayed: boolean;
  waitingForApproval?: boolean;
  approvalRequestId?: string;
}

export interface AppAgentRunStatus {
  runId: string;
  dialogId: string;
  dialogKey: string;
  alias: string;
  status: AppAgentRunLifecycleStatus;
  executionOutcome: AppAgentExecutionOutcome;
  waitingForApproval: boolean;
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  structuredResult?: Record<string, unknown>;
  resultRefs?: AppAgentSubjectRef[];
  errorMessage?: string;
}

export interface AppAgentCancelResult {
  ok: boolean;
  runId: string;
  commandId: string;
  stage: "accepted" | "cancelled" | "already_terminal" | "rejected";
  code?: string;
  message?: string;
}

export type AppAgentInvocationErrorCode =
  | "INVALID_INPUT"
  | "FORBIDDEN_FIELD"
  | "UNAUTHORIZED_CALLER"
  | "BINDING_NOT_FOUND"
  | "BINDING_REVOKED"
  | "AGENT_NOT_FOUND"
  | "APPROVAL_REQUIRED"
  | "IDEMPOTENCY_CONFLICT"
  | "MACHINE_OFFLINE_NO_FAILOVER"
  | "RUNTIME_TARGET_INCOMPATIBLE"
  | "LOCAL_WORKSPACE_FORBIDDEN_ON_REMOTE"
  | "RUN_NOT_FOUND"
  | "CANCEL_FAILED"
  | "UPSTREAM_ERROR";

export class AppAgentInvocationError extends Error {
  constructor(
    readonly code: AppAgentInvocationErrorCode,
    message: string,
    readonly status: number = 400,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "AppAgentInvocationError";
  }
}

/**
 * Inspect raw App input before schema parsing to emit a clear `FORBIDDEN_FIELD`
 * error whenever an App attempts privilege escalation (passing agentKey, shell,
 * machine paths, tokens, or binding passthroughs).
 */
export function assertNoForbiddenAppAgentInputFields(raw: unknown): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppAgentInvocationError("INVALID_INPUT", "App agent run input must be a JSON object.", 400);
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_INPUT_KEY_SET.has(key)) {
      throw new AppAgentInvocationError(
        "FORBIDDEN_FIELD",
        `App agent input cannot specify restricted field '${key}'.`,
        403,
        { field: key },
      );
    }
  }
  if (record.structuredInput && typeof record.structuredInput === "object") {
    const visited = new WeakSet<object>();
    const scanStructured = (value: unknown, pathPrefix: string): void => {
      if (!value || typeof value !== "object") return;
      if (visited.has(value)) return;
      visited.add(value);
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          scanStructured(value[i], `${pathPrefix}[${i}]`);
        }
        return;
      }
      const obj = value as Record<string, unknown>;
      for (const key of Object.getOwnPropertyNames(obj)) {
        const fieldPath = `${pathPrefix}.${key}`;
        if (FORBIDDEN_INPUT_KEY_SET.has(key)) {
          throw new AppAgentInvocationError(
            "FORBIDDEN_FIELD",
            `structuredInput cannot specify restricted field '${key}'.`,
            403,
            { field: fieldPath },
          );
        }
        scanStructured(obj[key], fieldPath);
      }
    };
    scanStructured(record.structuredInput, "structuredInput");
  }
}

export function validateAppAgentAlias(alias: unknown): string {
  const parsed = v.safeParse(AppAgentAliasSchema, alias);
  if (!parsed.success) {
    throw new AppAgentInvocationError(
      "INVALID_INPUT",
      `Invalid agent alias: ${parsed.issues[0]?.message ?? "must be a valid identifier"}`,
      400,
    );
  }
  return parsed.output;
}

export function validateAppAgentRunInput(raw: unknown): AppAgentRunInput {
  assertNoForbiddenAppAgentInputFields(raw);
  const parsed = v.safeParse(AppAgentRunInputSchema, raw);
  if (!parsed.success) {
    throw new AppAgentInvocationError(
      "INVALID_INPUT",
      `Invalid App agent run input: ${parsed.issues[0]?.message ?? "schema validation failed"}`,
      400,
    );
  }
  return parsed.output;
}

/** Transport interface implemented by the App Runtime Host Bridge / Gateway. */
export interface AppAgentSdkTransport {
  run(alias: string, input: AppAgentRunInput): Promise<AppAgentRunHandle>;
  getRun(runId: string, alias?: string): Promise<AppAgentRunStatus>;
  cancel(runId: string, alias?: string): Promise<AppAgentCancelResult>;
}

export interface NoloBoundAgentHandle {
  run(input: AppAgentRunInput): Promise<AppAgentRunHandle>;
  getRun(runId: string): Promise<AppAgentRunStatus>;
  cancel(runId: string): Promise<AppAgentCancelResult>;
}

export interface NoloAppAgentSdk {
  agent(alias: string): NoloBoundAgentHandle;
  getRun(runId: string): Promise<AppAgentRunStatus>;
  cancel(runId: string): Promise<AppAgentCancelResult>;
}

/**
 * Minimal App-facing SDK facade:
 *   const handle = await nolo.agent("analyst").run({ prompt: "..." });
 *   const status = await nolo.getRun(handle.runId);
 *   await nolo.cancel(handle.runId);
 */
function withValidatedRunId<T>(
  runId: string,
  fn: (trimmedRunId: string) => Promise<T>,
): Promise<T> {
  if (typeof runId !== "string" || !runId.trim()) {
    return Promise.reject(new AppAgentInvocationError("INVALID_INPUT", "runId is required.", 400));
  }
  return fn(runId.trim());
}

export function createNoloAppAgentSdk(transport: AppAgentSdkTransport): NoloAppAgentSdk {
  return {
    agent(alias: string): NoloBoundAgentHandle {
      const validatedAlias = validateAppAgentAlias(alias);
      return {
        async run(input: AppAgentRunInput) {
          const validatedInput = validateAppAgentRunInput(input);
          return transport.run(validatedAlias, validatedInput);
        },
        getRun(runId: string) {
          return withValidatedRunId(runId, (id) => transport.getRun(id, validatedAlias));
        },
        cancel(runId: string) {
          return withValidatedRunId(runId, (id) => transport.cancel(id, validatedAlias));
        },
      };
    },
    getRun(runId: string) {
      return withValidatedRunId(runId, (id) => transport.getRun(id));
    },
    cancel(runId: string) {
      return withValidatedRunId(runId, (id) => transport.cancel(id));
    },
  };
}
