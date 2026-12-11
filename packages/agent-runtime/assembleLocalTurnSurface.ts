/**
 * Unified local turn surface assembler & Effect 4.2 gate layer factory
 * shared by BOTH CLI/TUI and Desktop (Electrobun) runtimes (B3-Core PR 3).
 *
 * Eliminates CLI vs Desktop drift (e.g. Wave G manageProcess miss) by running
 * both hosts through the exact same `issueRunEnvelope` + `compileRuntimeToolSurface`
 * pipeline and providing a single reusable per-turn Effect Layer (3.43 us/call).
 */

import { Effect, Layer } from "effect";
import {
  issueRunEnvelope,
  type BillingMode,
  type HostOsKind,
  type RunEnvelope,
  type RunKind,
  type RunVisibility,
} from "./runEnvelope";
import {
  compileRuntimeToolSurface,
  type CompiledToolSurface,
} from "./compileRuntimeToolSurface";
import {
  ApprovalGateService,
  AuditSinkService,
  BillingGateService,
  DefaultApprovalGateLayer,
  EnvelopeExecutionError,
  executeWithEnvelope,
  NoopAuditSinkLayer,
  NoopBillingGateLayer,
  RunEnvelopeService,
  type RunEvent,
  type ScopedExecutionBackend,
} from "./envelopeExecutionGate";
import { normalizeCanonicalWorkspaceToolArgs } from "./canonicalWorkspaceToolSchemas";

export interface AssembleLocalTurnSurfaceInput {
  readonly grantId: string;
  readonly uiHost: "cli" | "desktop";
  readonly os: HostOsKind;
  readonly agentKey: string;
  readonly actorId: string | null;
  readonly agentOwnerId?: string | null;
  readonly visibility: RunVisibility;
  readonly runKind: RunKind;
  readonly trustedPrivateInvocation?: boolean;
  readonly exposeShellTools: boolean;
  /** Optional override for processControl capability (defaults to `exposeShellTools`). */
  readonly processControl?: boolean;
  readonly billingMode?: BillingMode;
  readonly interactiveApproval?: boolean;
  readonly preApprovedTools?: readonly string[];
  readonly explicitToolNames?: readonly string[];
  readonly packToolNames?: readonly string[];
  readonly skillGrantedToolNames?: readonly string[];
  readonly disabledToolNames?: readonly string[];
  readonly forcedToolNames?: readonly string[];
  readonly externalMcpToolNames?: readonly string[];
  readonly allowedToolNames?: readonly string[];
  readonly blockedToolNames?: readonly string[];
  readonly includePrivateDefaults?: boolean;
}

export interface AssembledLocalTurnSurface {
  readonly envelope: RunEnvelope;
  readonly surface: CompiledToolSurface;
  /** Preserved initial disabledToolNames so dynamic re-compilation can never re-enable them. */
  readonly disabledToolNames?: readonly string[];
}

/**
 * Single assembly entrypoint for CLI/TUI and Desktop turns.
 * Guarantees identical tool consolidation (`manageProcess`, `manageMemory`),
 * security fences (`C2`, `C9`, `C13`), and hot/cold `discoverTools` partitioning.
 */

export function resolveHostOsKind(platform: string = process.platform): HostOsKind {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "win32";
  return "linux";
}

export function assembleLocalTurnSurface(
  input: AssembleLocalTurnSurfaceInput,
): AssembledLocalTurnSurface {
  const envelope = issueRunEnvelope({
    grantId: input.grantId,
    agentKey: input.agentKey,
    origin: "user-request",
    visibility: input.visibility,
    runKind: input.runKind,
    trustedPrivateInvocation: input.trustedPrivateInvocation,
    principals: {
      actorId: input.actorId,
      agentOwnerId: input.agentOwnerId ?? input.actorId,
      hostOwnerId: input.actorId,
      billingPrincipalId: input.actorId,
    },
    capabilities: {
      execBackend: input.exposeShellTools ? "local" : "none",
      os: input.os,
      processControl: input.processControl ?? input.exposeShellTools,
      sandboxArtifactBridge: false,
      uiHost: input.uiHost,
    },
    budget: {
      billingMode: input.billingMode ?? "byok",
    },
    approval: {
      interactiveApproval: input.interactiveApproval ?? true,
      preApprovedTools: input.preApprovedTools ?? [],
    },
    ...(input.allowedToolNames !== undefined ? { allowedToolNames: input.allowedToolNames } : {}),
    ...(input.blockedToolNames !== undefined ? { blockedToolNames: input.blockedToolNames } : {}),
  });

  const surface = compileRuntimeToolSurface({
    envelope,
    explicitToolNames: input.explicitToolNames,
    packToolNames: input.packToolNames,
    skillGrantedToolNames: input.skillGrantedToolNames,
    disabledToolNames: input.disabledToolNames,
    forcedToolNames: input.forcedToolNames,
    externalMcpToolNames: input.externalMcpToolNames,
    includePrivateDefaults: input.includePrivateDefaults,
  });

  return Object.freeze({
    envelope,
    surface,
    ...(input.disabledToolNames && input.disabledToolNames.length > 0
      ? { disabledToolNames: Object.freeze([...input.disabledToolNames]) }
      : {}),
  });
}

/**
 * Builds ONE reusable per-turn Effect 4.2 Layer for local CLI/Desktop runs.
 * Built once per turn (not per tool call) to keep gate overhead at ~3.4 us/call.
 */
export function createLocalEnvelopeGateLayer(args: {
  assembled: AssembledLocalTurnSurface;
  onRunEvent?: (event: RunEvent) => void;
}) {
  const auditLayer = args.onRunEvent
    ? Layer.succeed(AuditSinkService, {
        emit: (event) => Effect.sync(() => { args.onRunEvent!(event); }),
      })
    : NoopAuditSinkLayer;

  return Layer.mergeAll(
    Layer.succeed(RunEnvelopeService, {
      envelope: args.assembled.envelope,
      surface: args.assembled.surface,
    }),
    NoopBillingGateLayer,
    DefaultApprovalGateLayer,
    auditLayer,
  );
}

/**
 * Adapts an existing async local tool executor map into a B3-Core `ScopedExecutionBackend`
 * with automatic C11 legacy parameter normalization (`filePath -> path`, `timeoutMs -> timeout_s`).
 */
export function createLocalExecutorBackend(
  invoke: (toolName: string, args: Record<string, unknown>) => Promise<string>,
): ScopedExecutionBackend<void> {
  return {
    acquire: () => Effect.void,
    release: () => Effect.void,
    execute: ({ toolName, sanitizedArgs }) =>
      Effect.tryPromise({
        try: () => invoke(toolName, normalizeCanonicalWorkspaceToolArgs(toolName, sanitizedArgs)),
        catch: (cause) =>
          new EnvelopeExecutionError({
            toolName,
            message: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      }),
  };
}

/**
 * Single source of truth for expanding consolidated local tool names
 * (`manageProcess`, `manageMemory`) into their legacy fallback policy names
 * across BOTH CLI/TUI (`buildLocalPolicyToolNames`) and Desktop
 * (`buildDesktopLocalPolicyToolNames`), eliminating host policy drift.
 */
export function expandConsolidatedLocalPolicyToolNames(args: {
  policyNames: readonly string[];
  requestedToolNames?: readonly string[];
  includeTaskWait?: boolean;
}): string[] {
  const expanded = [...args.policyNames];
  const requestedSet = args.requestedToolNames ? new Set(args.requestedToolNames) : null;

  if (expanded.includes("manageProcess")) {
    const legacyProcessTools = [
      "launchProcess",
      "listProcesses",
      "readProcessOutput",
      "taskStop",
      ...(args.includeTaskWait !== false || requestedSet?.has("taskWait") ? ["taskWait"] : []),
    ];
    for (const legacy of legacyProcessTools) {
      if (!requestedSet || requestedSet.has(legacy)) {
        expanded.push(legacy);
      }
    }
  }

  if (expanded.includes("manageMemory")) {
    for (const legacy of ["queryMemory", "rememberMemory", "deleteMemory"]) {
      if (!requestedSet || requestedSet.has(legacy)) {
        expanded.push(legacy);
      }
    }
  }

  return [...new Set(expanded)];
}


export interface LocalEnvelopeGateExecutionInput<TResult extends { content?: unknown }> {
  readonly toolName: string;
  readonly rawArgumentsJson: string;
  readonly requiresApproval?: boolean;
  readonly hostApprovalTicket?: string;
  /**
   * Optional mid-turn expanded tool names (for example after `loadSkill`).
   * Re-compiled monotonically through `compileRuntimeToolSurface` so Stage 3
   * security fences (`visibility`, `runKind`, `allowedToolNames`, `blockedToolNames`)
   * remain strictly enforced.
   */
  readonly dynamicGrantedToolNames?: readonly string[];
  readonly invoke: (sanitizedArgumentsJson: string) => Promise<TResult>;
}

export type LocalEnvelopeGateRunner = <TResult extends { content?: unknown }>(
  args: LocalEnvelopeGateExecutionInput<TResult>,
) => Promise<TResult>;

function createTaggedGateError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function parsePlainJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function shallowRecordChanged(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  const beforeKeys = Object.keys(before);
  const afterKeys = Object.keys(after);
  if (beforeKeys.length !== afterKeys.length) return true;
  for (const key of beforeKeys) {
    if (!Object.prototype.hasOwnProperty.call(after, key) || !Object.is(before[key], after[key])) {
      return true;
    }
  }
  return false;
}

/**
 * Builds ONE reusable per-turn Effect 4.2 execution gate runner for CLI and Desktop
 * (`localLoop.ts` -> `toolCallTransaction.ts`), preserving full structured tool
 * results (`metadata`, `imageParts`, etc.) and underlying error causes while enforcing:
 * - C4: TOCTOU tool surface re-verification + forged confirmation flag stripping + approval gate
 * - C5: Fail-closed sandbox/backend errors
 * - C6: Unified `sanitizeToolOutputText` + `scrubSecrets`
 * - C8: Billing pre-flight gate
 * - C11: Canonical workspace tool parameter normalization (`filePath -> path`, `timeoutMs -> timeout_s`)
 * - C14: Scoped `acquireRelease` + `withSpan` + typed `RunEvent` audit trail
 */
export function createLocalEnvelopeGateRunner(args: {
  assembled: AssembledLocalTurnSurface;
  onRunEvent?: (event: RunEvent) => void;
}): LocalEnvelopeGateRunner {
  const baseLayer = createLocalEnvelopeGateLayer({
    assembled: args.assembled,
    onRunEvent: args.onRunEvent,
  });
  const baseAuthorizedSet = new Set<string>([
    ...args.assembled.surface.authorizedToolNames,
    ...args.assembled.surface.wireToolNames,
  ]);
  let cachedDynamicKey = "";
  let cachedDynamicLayer = baseLayer;

  const resolveGateLayer = (dynamicGrantedToolNames?: readonly string[]) => {
    if (!dynamicGrantedToolNames || dynamicGrantedToolNames.length === 0) {
      return baseLayer;
    }
    const extraTools = dynamicGrantedToolNames.filter((name) => name && !baseAuthorizedSet.has(name));
    if (extraTools.length === 0) {
      return baseLayer;
    }
    const key = [...new Set(extraTools)].sort().join("\0");
    if (key === cachedDynamicKey) {
      return cachedDynamicLayer;
    }
    const expandedSurface = compileRuntimeToolSurface({
      envelope: args.assembled.envelope,
      explicitToolNames: args.assembled.surface.authorizedToolNames,
      skillGrantedToolNames: extraTools,
      ...(args.assembled.disabledToolNames
        ? { disabledToolNames: args.assembled.disabledToolNames }
        : {}),
    });
    cachedDynamicKey = key;
    cachedDynamicLayer = createLocalEnvelopeGateLayer({
      assembled: {
        envelope: args.assembled.envelope,
        surface: expandedSurface,
      },
      onRunEvent: args.onRunEvent,
    });
    return cachedDynamicLayer;
  };

  return async <TResult extends { content?: unknown }>(
    call: LocalEnvelopeGateExecutionInput<TResult>,
  ): Promise<TResult> => {
    const parsedObject = parsePlainJsonObject(call.rawArgumentsJson);
    const rawArgs = parsedObject ?? {};
    let capturedResult: TResult | undefined;

    const program = executeWithEnvelope(
      {
        toolName: call.toolName,
        rawArgs,
        requiresApproval: call.requiresApproval,
        hostApprovalTicket: call.hostApprovalTicket,
      },
      {
        acquire: () => Effect.void,
        release: () => Effect.void,
        execute: ({ toolName: canonicalTool, sanitizedArgs }) =>
          Effect.tryPromise({
            try: async () => {
              let finalArgsJson = call.rawArgumentsJson;
              if (parsedObject !== null) {
                const normalizedArgs = normalizeCanonicalWorkspaceToolArgs(
                  canonicalTool,
                  sanitizedArgs,
                );
                if (shallowRecordChanged(parsedObject, normalizedArgs)) {
                  finalArgsJson = JSON.stringify(normalizedArgs);
                }
              }
              const result = await call.invoke(finalArgsJson);
              capturedResult = result;
              return typeof result.content === "string" ? result.content : "";
            },
            catch: (cause) =>
              new EnvelopeExecutionError({
                toolName: canonicalTool,
                message: cause instanceof Error ? cause.message : String(cause),
                cause,
              }),
          }),
      },
    ).pipe(
      Effect.provide(resolveGateLayer(call.dynamicGrantedToolNames)),
      Effect.map((envelopeResult) => {
        if (capturedResult === undefined) {
          return {
            ok: true as const,
            result: { content: envelopeResult.output } as TResult,
          };
        }
        return {
          ok: true as const,
          result:
            typeof capturedResult.content === "string" &&
            capturedResult.content !== envelopeResult.output
              ? { ...capturedResult, content: envelopeResult.output }
              : capturedResult,
        };
      }),
      Effect.catchTags({
        EnvelopeToolDeniedError: (e) =>
          Effect.succeed({
            ok: false as const,
            error: createTaggedGateError("ENVELOPE_TOOL_DENIED", e.reason),
          }),
        EnvelopeApprovalRequiredError: (e) =>
          Effect.succeed({
            ok: false as const,
            error: createTaggedGateError("ENVELOPE_APPROVAL_REQUIRED", e.reason),
          }),
        EnvelopeBudgetExceededError: (e) =>
          Effect.succeed({
            ok: false as const,
            error: createTaggedGateError("ENVELOPE_BUDGET_EXCEEDED", e.reason),
          }),
        EnvelopeSandboxUnavailableError: (e) =>
          Effect.succeed({
            ok: false as const,
            error: createTaggedGateError("ENVELOPE_SANDBOX_UNAVAILABLE", e.reason),
          }),
        EnvelopeExecutionError: (e) =>
          Effect.succeed({
            ok: false as const,
            error: e.cause !== undefined ? e.cause : new Error(e.message),
          }),
      }),
    );

    const outcome = await Effect.runPromise(program);
    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.result;
  };
}
