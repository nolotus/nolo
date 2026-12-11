/**
 * Immutable per-run authorization, capability, and billing envelope (B3-Core pure TS layer).
 *
 * Enforces hard invariants:
 * - C1: Explicit 4-principal separation (actor, agentOwner, hostOwner, billingPrincipal).
 * - C2: Fail-closed visibility bounds (anonymous cannot hold private visibility).
 * - C3: Strictly monotonic parent -> child attenuation (`attenuateRunEnvelope`).
 * - C14: Zero commercial/platform coupling (pure OSS core); optional Web Crypto HMAC-SHA256
 *        signing for cross-host / remote-machine / 3rd-party sandbox transport.
 */

export type RunOrigin =
  | "user-request"
  | "app-gateway"
  | "automation"
  | "agent-delegation"
  | "mcp-outbound";

export type RunVisibility = "private" | "shared" | "public" | "anonymous";

export type RunKind = "top-level" | "subtask" | "readonly-subtask";

export type ExecutionBackendKind =
  | "none"
  | "local"
  | "hosted-sandbox"
  | "cloud-sandbox"
  | "remote-machine";

export type UiHostKind = "web" | "rn" | "desktop" | "cli" | "headless";

export type HostOsKind = "darwin" | "linux" | "win32";

export type BillingMode = "none" | "byok" | "platform-credits" | "guest-trial";

export interface RunPrincipals {
  /** Authenticated caller ID, or null for anonymous guests. */
  readonly actorId: string | null;
  /** Owner of the invoked Agent definition. */
  readonly agentOwnerId: string | null;
  /** Owner of the execution host (machine/sandbox), or null when execBackend === "none". */
  readonly hostOwnerId: string | null;
  /** Principal paying for platform credits / guest trial, or null for BYOK / free runs. */
  readonly billingPrincipalId: string | null;
}

export interface CapabilityVector {
  readonly execBackend: ExecutionBackendKind;
  readonly os?: HostOsKind;
  readonly processControl: boolean;
  readonly sandboxArtifactBridge: boolean;
  readonly uiHost: UiHostKind;
  /** Explicit host/machine identifier when routed to a remote machine or cloud sandbox. */
  readonly executionTargetId?: string;
}

export interface BudgetCeiling {
  readonly billingMode: BillingMode;
  readonly maxCalls?: number;
  readonly maxBudgetCents?: number;
}

export interface ApprovalPolicy {
  /** False for unattended automations / headless / guest runs. */
  readonly interactiveApproval: boolean;
  readonly preApprovedTools: readonly string[];
  readonly paidAgentPreApproved: boolean;
}

export interface AppOriginScope {
  readonly appId: string;
  readonly alias: string;
}

export interface RunEnvelope {
  readonly version: 1;
  readonly grantId: string;
  readonly parentGrantId?: string;
  readonly issuedAt: number;
  readonly agentKey: string;
  readonly origin: RunOrigin;
  readonly visibility: RunVisibility;
  readonly runKind: RunKind;
  readonly trustedPrivateInvocation: boolean;
  readonly principals: RunPrincipals;
  readonly capabilities: CapabilityVector;
  readonly budget: BudgetCeiling;
  readonly approval: ApprovalPolicy;
  readonly appOrigin?: AppOriginScope;
  /** Undefined means no positive allowlist restriction; empty array allows zero tools. */
  readonly allowedToolNames?: readonly string[];
  readonly blockedToolNames: readonly string[];
}

export interface IssueRunEnvelopeInput {
  grantId: string;
  parentGrantId?: string;
  issuedAt?: number;
  agentKey: string;
  origin: RunOrigin;
  visibility: RunVisibility;
  runKind: RunKind;
  trustedPrivateInvocation?: boolean;
  principals: RunPrincipals;
  capabilities: CapabilityVector;
  budget: BudgetCeiling;
  approval: Partial<ApprovalPolicy>;
  appOrigin?: AppOriginScope;
  allowedToolNames?: readonly string[];
  blockedToolNames?: readonly string[];
}

export interface AttenuateRunEnvelopeInput {
  grantId: string;
  issuedAt?: number;
  agentKey?: string;
  origin?: "agent-delegation";
  runKind?: RunKind;
  visibility?: RunVisibility;
  capabilities?: Partial<CapabilityVector>;
  budget?: Partial<BudgetCeiling>;
  approval?: Partial<ApprovalPolicy>;
  allowedToolNames?: readonly string[];
  blockedToolNames?: readonly string[];
}

const VISIBILITY_RANK: Record<RunVisibility, number> = {
  private: 3,
  shared: 2,
  public: 1,
  anonymous: 0,
};

const RUN_KIND_RANK: Record<RunKind, number> = {
  "top-level": 2,
  subtask: 1,
  "readonly-subtask": 0,
};

function dedupeStrings(values: readonly string[] | undefined): readonly string[] {
  if (!values || values.length === 0) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const trimmed = v.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return Object.freeze(out);
}

function minOptionalNonNegative(a?: number, b?: number): number | undefined {
  const validA = typeof a === "number" && Number.isFinite(a) && a >= 0 ? a : undefined;
  const validB = typeof b === "number" && Number.isFinite(b) && b >= 0 ? b : undefined;
  if (validA === undefined) return validB;
  if (validB === undefined) return validA;
  return Math.min(validA, validB);
}

/**
 * Issues a frozen, validated `RunEnvelope` at a trusted entrypoint.
 * Enforces fail-closed invariants C1 & C2 before any tool compilation or execution.
 */
export function issueRunEnvelope(input: IssueRunEnvelopeInput): RunEnvelope {
  const grantId = input.grantId.trim();
  const agentKey = input.agentKey.trim();
  if (!grantId) throw new Error("RunEnvelope requires non-empty grantId");
  if (!agentKey) throw new Error("RunEnvelope requires non-empty agentKey");

  // C2: Anonymous actor can NEVER hold private visibility or trustedPrivateInvocation.
  const actorId = input.principals.actorId?.trim() || null;
  if (!actorId && input.visibility === "private") {
    throw new Error("RunEnvelope fail-closed: anonymous actor cannot hold private visibility");
  }
  if (input.origin === "app-gateway" && !input.appOrigin?.appId?.trim()) {
    throw new Error("RunEnvelope fail-closed: app-gateway origin requires appOrigin.appId");
  }
  if (input.capabilities.execBackend === "remote-machine") {
    if (!actorId || !input.principals.hostOwnerId || input.principals.hostOwnerId !== actorId) {
      throw new Error("RunEnvelope fail-closed: remote-machine execution requires actorId === hostOwnerId");
    }
  }

  const trustedPrivateInvocation =
    input.visibility === "private" &&
    actorId !== null &&
    input.trustedPrivateInvocation === true &&
    input.runKind !== "readonly-subtask";

  const interactiveApproval =
    input.origin === "automation" || input.visibility === "anonymous"
      ? false
      : input.approval.interactiveApproval === true;

  const envelope: RunEnvelope = {
    version: 1,
    grantId,
    ...(input.parentGrantId?.trim() ? { parentGrantId: input.parentGrantId.trim() } : {}),
    issuedAt: input.issuedAt ?? Date.now(),
    agentKey,
    origin: input.origin,
    visibility: input.visibility,
    runKind: input.runKind,
    trustedPrivateInvocation,
    principals: Object.freeze({
      actorId,
      agentOwnerId: input.principals.agentOwnerId?.trim() || null,
      hostOwnerId: input.principals.hostOwnerId?.trim() || null,
      billingPrincipalId: input.principals.billingPrincipalId?.trim() || null,
    }),
    capabilities: Object.freeze({
      execBackend: input.capabilities.execBackend,
      ...(input.capabilities.os ? { os: input.capabilities.os } : {}),
      processControl:
        input.capabilities.execBackend === "local" && input.capabilities.processControl === true,
      sandboxArtifactBridge:
        input.capabilities.execBackend === "hosted-sandbox" &&
        input.capabilities.sandboxArtifactBridge === true,
      uiHost: input.capabilities.uiHost,
      ...(input.capabilities.executionTargetId?.trim()
        ? { executionTargetId: input.capabilities.executionTargetId.trim() }
        : {}),
    }),
    budget: Object.freeze({
      billingMode: input.budget.billingMode,
      ...(minOptionalNonNegative(input.budget.maxCalls) !== undefined
        ? { maxCalls: minOptionalNonNegative(input.budget.maxCalls) }
        : {}),
      ...(minOptionalNonNegative(input.budget.maxBudgetCents) !== undefined
        ? { maxBudgetCents: minOptionalNonNegative(input.budget.maxBudgetCents) }
        : {}),
    }),
    approval: Object.freeze({
      interactiveApproval,
      preApprovedTools: dedupeStrings(input.approval.preApprovedTools),
      paidAgentPreApproved: input.approval.paidAgentPreApproved === true,
    }),
    ...(input.appOrigin
      ? {
          appOrigin: Object.freeze({
            appId: input.appOrigin.appId.trim(),
            alias: input.appOrigin.alias.trim(),
          }),
        }
      : {}),
    ...(input.allowedToolNames !== undefined
      ? { allowedToolNames: dedupeStrings(input.allowedToolNames) }
      : {}),
    blockedToolNames: dedupeStrings(input.blockedToolNames),
  };

  return Object.freeze(envelope);
}

/**
 * C3: Strictly monotonic parent -> child attenuation.
 * A child envelope can NEVER widen visibility, runKind, capabilities, tools,
 * approvals, or budget beyond its parent, and ALWAYS inherits `appOrigin`.
 */
export function attenuateRunEnvelope(
  parent: RunEnvelope,
  narrow: AttenuateRunEnvelopeInput,
): RunEnvelope {
  const childVisibility =
    narrow.visibility && VISIBILITY_RANK[narrow.visibility] < VISIBILITY_RANK[parent.visibility]
      ? narrow.visibility
      : parent.visibility;

  const childRunKind =
    narrow.runKind && RUN_KIND_RANK[narrow.runKind] < RUN_KIND_RANK[parent.runKind]
      ? narrow.runKind
      : parent.runKind === "top-level"
        ? "subtask"
        : parent.runKind;

  // Capabilities can only narrow (e.g. drop execBackend to "none", drop processControl/bridge).
  const childExecBackend: ExecutionBackendKind =
    narrow.capabilities?.execBackend === "none" ? "none" : parent.capabilities.execBackend;

  const childCapabilities: CapabilityVector = {
    execBackend: childExecBackend,
    ...(childExecBackend !== "none" && parent.capabilities.os
      ? { os: parent.capabilities.os }
      : {}),
    processControl:
      childExecBackend === "local" &&
      parent.capabilities.processControl &&
      narrow.capabilities?.processControl !== false,
    sandboxArtifactBridge:
      childExecBackend === "hosted-sandbox" &&
      parent.capabilities.sandboxArtifactBridge &&
      narrow.capabilities?.sandboxArtifactBridge !== false,
    uiHost: narrow.capabilities?.uiHost ?? parent.capabilities.uiHost,
    ...(childExecBackend !== "none" && parent.capabilities.executionTargetId
      ? { executionTargetId: parent.capabilities.executionTargetId }
      : {}),
  };

  // Intersect allowlists if both exist; union blocklists.
  let childAllowed: readonly string[] | undefined;
  if (parent.allowedToolNames !== undefined && narrow.allowedToolNames !== undefined) {
    const parentSet = new Set(parent.allowedToolNames);
    childAllowed = dedupeStrings(narrow.allowedToolNames.filter((t) => parentSet.has(t.trim())));
  } else if (parent.allowedToolNames !== undefined) {
    childAllowed = parent.allowedToolNames;
  } else if (narrow.allowedToolNames !== undefined) {
    childAllowed = dedupeStrings(narrow.allowedToolNames);
  }

  const childBlocked = dedupeStrings([
    ...parent.blockedToolNames,
    ...(narrow.blockedToolNames ?? []),
  ]);

  // Intersect pre-approved tools; approvals can only drop to false.
  const parentPreApprovedSet = new Set(parent.approval.preApprovedTools);
  const childPreApproved =
    narrow.approval?.preApprovedTools !== undefined
      ? dedupeStrings(
          narrow.approval.preApprovedTools.filter((t) => parentPreApprovedSet.has(t.trim())),
        )
      : parent.approval.preApprovedTools;

  // Budget can only stay equal or shrink; guest-trial mode cannot escape to uncapped credits.
  const childBillingMode: BillingMode =
    parent.budget.billingMode === "guest-trial"
      ? "guest-trial"
      : narrow.budget?.billingMode === "none"
        ? "none"
        : parent.budget.billingMode;

  return issueRunEnvelope({
    grantId: narrow.grantId,
    parentGrantId: parent.grantId,
    issuedAt: narrow.issuedAt ?? Date.now(),
    agentKey: narrow.agentKey ?? parent.agentKey,
    origin: narrow.origin ?? "agent-delegation",
    visibility: childVisibility,
    runKind: childRunKind,
    trustedPrivateInvocation:
      parent.trustedPrivateInvocation &&
      childVisibility === "private" &&
      childRunKind !== "readonly-subtask",
    principals: parent.principals,
    capabilities: childCapabilities,
    budget: {
      billingMode: childBillingMode,
      maxCalls: minOptionalNonNegative(parent.budget.maxCalls, narrow.budget?.maxCalls),
      maxBudgetCents: minOptionalNonNegative(
        parent.budget.maxBudgetCents,
        narrow.budget?.maxBudgetCents,
      ),
    },
    approval: {
      interactiveApproval:
        parent.approval.interactiveApproval && narrow.approval?.interactiveApproval !== false,
      preApprovedTools: childPreApproved,
      paidAgentPreApproved:
        parent.approval.paidAgentPreApproved && narrow.approval?.paidAgentPreApproved !== false,
    },
    // C3: App origin scope is ALWAYS inherited across delegation boundaries.
    ...(parent.appOrigin ? { appOrigin: parent.appOrigin } : {}),
    ...(childAllowed !== undefined ? { allowedToolNames: childAllowed } : {}),
    blockedToolNames: childBlocked,
  });
}

function canonicalEnvelopePayload(envelope: RunEnvelope): string {
  return JSON.stringify(envelope);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Signs a `RunEnvelope` with HMAC-SHA256 using Web Crypto (zero external deps)
 * for tamper-evident cross-host / remote-machine / 3rd-party sandbox transport.
 */
export async function signRunEnvelope(envelope: RunEnvelope, secret: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(canonicalEnvelopePayload(envelope)),
  );
  return bytesToHex(new Uint8Array(sig));
}

/** Verifies an HMAC-SHA256 signature produced by `signRunEnvelope` in constant time. */
export async function verifyRunEnvelopeSignature(
  envelope: RunEnvelope,
  signatureHex: string,
  secret: string,
): Promise<boolean> {
  const sigBytes = hexToBytes(signatureHex.trim());
  if (!sigBytes) return false;
  const key = await importHmacKey(secret);
  return crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    new TextEncoder().encode(canonicalEnvelopePayload(envelope)),
  );
}
