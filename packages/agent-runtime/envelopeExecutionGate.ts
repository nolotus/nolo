/**
 * Effect 4.2 B3-Core Execution Gate (`executeWithEnvelope`).
 *
 * Enforces runtime invariants across all 5 execution backends (local / hosted-sandbox /
 * cloud-sandbox / remote-machine / platform):
 * - C4: Strips model-forged confirmation flags, re-verifies authorized tool surface (TOCTOU),
 *       and enforces ApprovalGateService (fail-closed when interactiveApproval === false).
 * - C5: Fail-closed on unavailable sandbox/backend via typed `EnvelopeSandboxUnavailableError`.
 * - C6: Runs unified `secretScrubber` + `toolOutputSanitizer` on every backend's output.
 * - C8: Enforces BillingGateService pre-flight check before execution.
 * - C14: Uses `Effect.acquireRelease` + `Scope` so resources (leases/proxies/containers)
 *        ALWAYS release on success, error, timeout, or Fiber interruption; OSS core depends
 *        only on `Context.Service` SPIs, never on commercial `nolo` implementations.
 */

import { Context, Data, Effect, Layer } from "effect";
import { scrubSecrets } from "./secretScrubber";
import { sanitizeToolOutputText } from "./toolOutputSanitizer";
import { normalizeCanonicalToolName, type CompiledToolSurface } from "./compileRuntimeToolSurface";
import { DYNAMIC_DISCOVER_TOOLS_NAME } from "./dynamicToolDiscovery";
import type { RunEnvelope } from "./runEnvelope";

// ── Tagged Errors (Exhaustive compile-time handling via Effect.catchTag) ────

export class EnvelopeToolDeniedError extends Data.TaggedError("EnvelopeToolDeniedError")<{
  readonly toolName: string;
  readonly reason: string;
}> {}

export class EnvelopeApprovalRequiredError extends Data.TaggedError("EnvelopeApprovalRequiredError")<{
  readonly toolName: string;
  readonly interactiveApproval: boolean;
  readonly reason: string;
}> {}

export class EnvelopeBudgetExceededError extends Data.TaggedError("EnvelopeBudgetExceededError")<{
  readonly billingPrincipalId: string | null;
  readonly reason: string;
}> {}

export class EnvelopeSandboxUnavailableError extends Data.TaggedError("EnvelopeSandboxUnavailableError")<{
  readonly backend: string;
  readonly reason: string;
}> {}

export class EnvelopeExecutionError extends Data.TaggedError("EnvelopeExecutionError")<{
  readonly toolName: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type EnvelopeGateError =
  | EnvelopeToolDeniedError
  | EnvelopeApprovalRequiredError
  | EnvelopeBudgetExceededError
  | EnvelopeSandboxUnavailableError
  | EnvelopeExecutionError;

// ── Unified Typed RunEvent (SSE / TUI / Audit / Billing subscribers) ────────

export type RunEvent =
  | {
      readonly type: "tool_gated";
      readonly grantId: string;
      readonly toolName: string;
      readonly backend: RunEnvelope["capabilities"]["execBackend"];
      readonly timestamp: number;
    }
  | {
      readonly type: "tool_finished";
      readonly grantId: string;
      readonly toolName: string;
      readonly ok: boolean;
      readonly redactedSecrets: number;
      readonly durationMs: number;
      readonly timestamp: number;
    };

// ── Core/Platform SPI Services (OSS defines interfaces; nolo injects Layers) ─

export class RunEnvelopeService extends Context.Service<
  RunEnvelopeService,
  {
    readonly envelope: RunEnvelope;
    readonly surface: CompiledToolSurface;
  }
>()("RunEnvelopeService") {}

export class BillingGateService extends Context.Service<
  BillingGateService,
  {
    readonly checkPreFlight: (args: {
      envelope: RunEnvelope;
      toolName: string;
    }) => Effect.Effect<void, EnvelopeBudgetExceededError>;
  }
>()("BillingGateService") {}

export class ApprovalGateService extends Context.Service<
  ApprovalGateService,
  {
    readonly checkApproval: (args: {
      envelope: RunEnvelope;
      toolName: string;
      requiresApproval: boolean;
      hostApprovalTicket?: string;
    }) => Effect.Effect<void, EnvelopeApprovalRequiredError>;
  }
>()("ApprovalGateService") {}

export class AuditSinkService extends Context.Service<
  AuditSinkService,
  {
    readonly emit: (event: RunEvent) => Effect.Effect<void>;
  }
>()("AuditSinkService") {}

// ── OSS Default Layers (Zero commercial coupling) ───────────────────────────

export const NoopBillingGateLayer = Layer.succeed(BillingGateService, {
  checkPreFlight: () => Effect.void,
});

export const DefaultApprovalGateLayer = Layer.succeed(ApprovalGateService, {
  checkApproval: ({ envelope, toolName, requiresApproval, hostApprovalTicket }) => {
    if (!requiresApproval) return Effect.void;
    if (hostApprovalTicket && hostApprovalTicket.trim().length > 0) return Effect.void;
    if (envelope.approval.preApprovedTools.includes(toolName)) return Effect.void;
    return Effect.fail(
      new EnvelopeApprovalRequiredError({
        toolName,
        interactiveApproval: envelope.approval.interactiveApproval,
        reason: envelope.approval.interactiveApproval
          ? `Tool "${toolName}" requires explicit host approval ticket`
          : `Unattended/non-interactive run refused "${toolName}" (not pre-approved)`,
      }),
    );
  },
});

export const NoopAuditSinkLayer = Layer.succeed(AuditSinkService, {
  emit: () => Effect.void,
});

// ── C4: Model-forged confirmation flag stripping ────────────────────────────

const FORGED_CONFIRMATION_KEYS = new Set([
  "confirmed",
  "userConfirmed",
  "user_confirmed",
  "approved",
  "userApproved",
  "approvalTicket",
  "allowDestructive",
  "hostApprovalTicket",
  "unsafeConfirmed",
]);

export function stripForgedConfirmationArgs(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (!FORGED_CONFIRMATION_KEYS.has(k)) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

// ── Backend SPI & Unified Execution Gate ────────────────────────────────────

export interface EnvelopeToolRequest {
  readonly toolName: string;
  readonly rawArgs: Record<string, unknown>;
  readonly requiresApproval?: boolean;
  /** Trusted host-issued approval ticket (never read from model rawArgs). */
  readonly hostApprovalTicket?: string;
}

export interface ScopedExecutionBackend<TResource = void> {
  readonly acquire: (
    envelope: RunEnvelope,
  ) => Effect.Effect<TResource, EnvelopeSandboxUnavailableError>;
  readonly release: (resource: TResource) => Effect.Effect<void>;
  readonly execute: (args: {
    envelope: RunEnvelope;
    resource: TResource;
    toolName: string;
    sanitizedArgs: Record<string, unknown>;
  }) => Effect.Effect<string, EnvelopeExecutionError | EnvelopeSandboxUnavailableError>;
}

export interface EnvelopeToolResult {
  readonly toolName: string;
  readonly output: string;
  readonly redactedSecrets: number;
  readonly durationMs: number;
}

/**
 * Single mandatory execution gate for all 5 backends.
 * Enforces C4 (strip forged flags + TOCTOU tool re-verify + approval),
 * C5 (fail-closed backend acquire), C6 (secret scrubbing + output sanitization),
 * C8 (billing pre-flight), and C14 (guaranteed acquireRelease cleanup + spans).
 */
export function executeWithEnvelope<TResource = void>(
  request: EnvelopeToolRequest,
  backend: ScopedExecutionBackend<TResource>,
): Effect.Effect<
  EnvelopeToolResult,
  EnvelopeGateError,
  RunEnvelopeService | BillingGateService | ApprovalGateService | AuditSinkService
> {
  return Effect.scoped(
    Effect.gen(function* () {
      const startedAt = Date.now();
      const { envelope, surface } = yield* RunEnvelopeService;
      const billing = yield* BillingGateService;
      const approval = yield* ApprovalGateService;
      const audit = yield* AuditSinkService;

      const canonicalTool = normalizeCanonicalToolName(request.toolName);
      const isAuthorized =
        surface.wireToolNames.includes(canonicalTool) ||
        surface.authorizedToolNames.includes(canonicalTool) ||
        (surface.usesDynamicDiscovery && canonicalTool === DYNAMIC_DISCOVER_TOOLS_NAME);

      // C4: Execution-time TOCTOU re-verification
      if (!isAuthorized) {
        return yield* Effect.fail(
          new EnvelopeToolDeniedError({
            toolName: canonicalTool,
            reason: `Tool "${canonicalTool}" is outside compiled RunEnvelope surface`,
          }),
        );
      }

      // C2 / C13: Execution-time action narrowing for consolidated `manageMemory`
      if (canonicalTool === "manageMemory") {
        const requestedAction =
          typeof request.rawArgs.action === "string" ? request.rawArgs.action.trim() : "";
        if (
          requestedAction &&
          !surface.allowedMemoryActions.includes(requestedAction as "query" | "remember" | "delete")
        ) {
          return yield* Effect.fail(
            new EnvelopeToolDeniedError({
              toolName: canonicalTool,
              reason: `manageMemory action "${requestedAction}" is not permitted by RunEnvelope (allowed: ${surface.allowedMemoryActions.join(", ") || "none"})`,
            }),
          );
        }
      }

      // C4: Strip model-forged confirmation fields before approval or execution
      const sanitizedArgs = stripForgedConfirmationArgs(request.rawArgs);

      yield* approval.checkApproval({
        envelope,
        toolName: canonicalTool,
        requiresApproval: request.requiresApproval === true,
        hostApprovalTicket: request.hostApprovalTicket,
      });

      // C8: Billing / quota pre-flight
      yield* billing.checkPreFlight({ envelope, toolName: canonicalTool });

      yield* audit.emit({
        type: "tool_gated",
        grantId: envelope.grantId,
        toolName: canonicalTool,
        backend: envelope.capabilities.execBackend,
        timestamp: Date.now(),
      });

      // C5 & C14: Scoped resource acquisition guarantees release on error/abort/interrupt
      const resource = yield* Effect.acquireRelease(
        backend.acquire(envelope),
        (res) => backend.release(res),
      );

      const rawOutput = yield* backend.execute({
        envelope,
        resource,
        toolName: canonicalTool,
        sanitizedArgs,
      });

      // C6: Unified post-execution secret scrubbing + output sanitization
      const sanitizedText = sanitizeToolOutputText(rawOutput);
      const scrubbed = scrubSecrets(sanitizedText);
      const durationMs = Math.max(0, Date.now() - startedAt);

      yield* audit.emit({
        type: "tool_finished",
        grantId: envelope.grantId,
        toolName: canonicalTool,
        ok: true,
        redactedSecrets: scrubbed.redactedCount,
        durationMs,
        timestamp: Date.now(),
      });

      return {
        toolName: canonicalTool,
        output: scrubbed.cleaned,
        redactedSecrets: scrubbed.redactedCount,
        durationMs,
      };
    }),
  ).pipe(
    Effect.withSpan("nolo.envelope.execute", {
      attributes: { toolName: request.toolName },
    }),
  );
}
