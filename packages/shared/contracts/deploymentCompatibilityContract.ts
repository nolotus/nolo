/**
 * Shared deployment compatibility contract (Phase 5C).
 *
 * Explicitly separates the four independent deployment dimensions so that
 * site origin / custom domain NEVER determines logical resource identity:
 *   1. `sourceProvider`    — where app source code lives (e.g. managed_git)
 *   2. `deploymentTarget`  — where the built artifact or worker executes
 *   3. `resourceAuthority` — which AuthorityStore + authorityEpoch owns user/app data
 *   4. `deploymentVersion` — immutable deployment generation & source commit identity
 */
import * as v from "valibot";

const NonEmptyTrimmedString = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
);

/**
 * Honest compatibility maturity classification.
 * Never collapse contract-only or unimplemented capabilities into "tested".
 */
export const CompatibilityMaturitySchema = v.picklist([
  "implemented_and_run",
  "tested",
  "contract_only",
  "not_implemented",
  "unsupported",
  "requires_user_config",
]);
export type CompatibilityMaturity = v.InferOutput<typeof CompatibilityMaturitySchema>;

export const DeploymentProfileSchema = v.picklist([
  "default_nolo",
  "local_first",
  "self_hosted",
  "cloudflare_mixed",
]);
export type DeploymentProfile = v.InferOutput<typeof DeploymentProfileSchema>;

/** Dimension 1: Source Provider */
export const SourceProviderKindSchema = v.picklist([
  "managed_git",
  "external_git",
  "local_workspace",
  "inline_bundle",
]);
export type SourceProviderKind = v.InferOutput<typeof SourceProviderKindSchema>;

export const SourceProviderDescriptorSchema = v.object({
  kind: SourceProviderKindSchema,
  repositoryId: NonEmptyTrimmedString,
  /** Optional external remote identifier (never used as logical resource identity). */
  remoteRef: v.optional(NonEmptyTrimmedString),
});
export type SourceProviderDescriptor = v.InferOutput<typeof SourceProviderDescriptorSchema>;

/** Dimension 2: Deployment Target */
export const DeploymentTargetKindSchema = v.picklist([
  "nolo_local_worker",
  "nolo_systemd_sandbox",
  "nolo_self_hosted",
  "cloudflare_mixed_edge",
  "external_static",
  "external_ssr",
  "external_worker",
]);
export type DeploymentTargetKind = v.InferOutput<typeof DeploymentTargetKindSchema>;

export const DeploymentTargetDescriptorSchema = v.object({
  kind: DeploymentTargetKindSchema,
  /** Optional target-specific region or cluster label (informational only). */
  region: v.optional(NonEmptyTrimmedString),
  /** Whether the target can receive scoped capability tokens (never full user session tokens). */
  scopedTokenOnly: v.optional(v.boolean()),
});
export type DeploymentTargetDescriptor = v.InferOutput<typeof DeploymentTargetDescriptorSchema>;

/** Dimension 3: Resource Authority */
export const ResourceAuthorityModeSchema = v.picklist([
  "local_authority",
  "nolo_cluster_authority",
  "self_hosted_authority",
]);
export type ResourceAuthorityMode = v.InferOutput<typeof ResourceAuthorityModeSchema>;

export const ResourceAuthoritySchema = v.object({
  /** Canonical http(s) origin of the Authority Server owning the logical resource. */
  authorityServer: NonEmptyTrimmedString,
  /** Monotonic/opaque epoch identifier; bumped on controlled authority moves. */
  authorityEpoch: NonEmptyTrimmedString,
  mode: ResourceAuthorityModeSchema,
});
export type ResourceAuthority = v.InferOutput<typeof ResourceAuthoritySchema>;

/** Dimension 4: Deployment Version */
export const DeploymentVersionSchema = v.object({
  deploymentId: NonEmptyTrimmedString,
  generation: v.pipe(v.number(), v.integer(), v.minValue(1)),
  sourceCommit: NonEmptyTrimmedString,
  artifactId: v.optional(NonEmptyTrimmedString),
  deployedAt: v.optional(NonEmptyTrimmedString),
});
export type DeploymentVersion = v.InferOutput<typeof DeploymentVersionSchema>;

/**
 * Complete 4-dimension deployment descriptor.
 * Note that `siteAccess` is intentionally outside logical identity: a single
 * app deployment may be reached via multiple site origins / custom domains
 * without changing its `appId`, `ownerId`, or `resourceAuthority`.
 */
export const SiteAccessBindingSchema = v.object({
  siteOrigin: NonEmptyTrimmedString,
  customDomain: v.optional(NonEmptyTrimmedString),
  isPlatformHost: v.boolean(),
});
export type SiteAccessBinding = v.InferOutput<typeof SiteAccessBindingSchema>;

export const DeploymentCompatibilityRecordSchema = v.object({
  appId: NonEmptyTrimmedString,
  ownerId: NonEmptyTrimmedString,
  spaceId: v.optional(NonEmptyTrimmedString),
  sourceProvider: SourceProviderDescriptorSchema,
  deploymentTarget: DeploymentTargetDescriptorSchema,
  resourceAuthority: ResourceAuthoritySchema,
  deploymentVersion: DeploymentVersionSchema,
  /** Presentation/routing bindings; NEVER part of logical resource identity. */
  siteAccess: v.optional(v.array(SiteAccessBindingSchema)),
});
export type DeploymentCompatibilityRecord = v.InferOutput<typeof DeploymentCompatibilityRecordSchema>;

export interface LogicalResourceIdentity {
  readonly appId: string;
  readonly ownerId: string;
  readonly authorityServer: string;
  readonly authorityEpoch: string;
  readonly canonicalKey: string;
}

export type AuthorityAccessErrorCode =
  | "INVALID_AUTHORITY_ORIGIN"
  | "UNTRUSTED_AUTHORITY_ORIGIN"
  | "AUTHORITY_SERVER_MISMATCH"
  | "AUTHORITY_EPOCH_MISMATCH";

export type AuthorityAccessValidationResult =
  | { ok: true; authorityServer: string; authorityEpoch: string }
  | { ok: false; code: AuthorityAccessErrorCode; message: string };

/**
 * Strictly normalize an http(s) origin without credentials, path, query, or hash.
 */
export function normalizeStrictHttpOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Derive the canonical logical identity of a managed resource.
 *
 * Site origin / custom domain is intentionally excluded: accessing the same
 * App through `https://custom.example` or `https://selfhosted.example/apps/:id`
 * ALWAYS yields the exact same logical identity.
 */
export function resolveLogicalResourceIdentity(
  record: Pick<DeploymentCompatibilityRecord, "appId" | "ownerId" | "resourceAuthority">,
): LogicalResourceIdentity {
  const authorityServer = normalizeStrictHttpOrigin(record.resourceAuthority.authorityServer);
  if (!authorityServer) {
    throw new Error(`Invalid resourceAuthority.authorityServer: ${record.resourceAuthority.authorityServer}`);
  }
  const authorityEpoch = record.resourceAuthority.authorityEpoch.trim();
  if (!authorityEpoch) {
    throw new Error("resourceAuthority.authorityEpoch must be non-empty");
  }
  const appId = record.appId.trim();
  const ownerId = record.ownerId.trim();
  if (!appId || !ownerId) {
    throw new Error("appId and ownerId must be non-empty");
  }
  return {
    appId,
    ownerId,
    authorityServer,
    authorityEpoch,
    canonicalKey: JSON.stringify([authorityServer, authorityEpoch, ownerId, appId]),
  };
}

/**
 * Verify that two views of the same resource (e.g. accessed via platform origin
 * vs custom domain) resolve to the exact same logical identity.
 */
export function isSameLogicalResourceIdentity(
  left: Pick<DeploymentCompatibilityRecord, "appId" | "ownerId" | "resourceAuthority">,
  right: Pick<DeploymentCompatibilityRecord, "appId" | "ownerId" | "resourceAuthority">,
): boolean {
  try {
    return (
      resolveLogicalResourceIdentity(left).canonicalKey ===
      resolveLogicalResourceIdentity(right).canonicalKey
    );
  } catch {
    return false;
  }
}

/**
 * Validate an incoming resource authority claim against the expected authority
 * and (optionally) a closed set of trusted authority origins.
 *
 * Rejects:
 * - malformed origins
 * - unknown / untrusted authority servers
 * - mismatched authority servers
 * - stale or mismatched authorityEpoch values
 */
export function validateAuthorityAccess(input: {
  expected: Pick<ResourceAuthority, "authorityServer" | "authorityEpoch">;
  claimed: Pick<ResourceAuthority, "authorityServer" | "authorityEpoch">;
  trustedAuthorityOrigins?: Iterable<string>;
}): AuthorityAccessValidationResult {
  const expectedServer = normalizeStrictHttpOrigin(input.expected.authorityServer);
  const claimedServer = normalizeStrictHttpOrigin(input.claimed.authorityServer);
  if (!expectedServer || !claimedServer) {
    return {
      ok: false,
      code: "INVALID_AUTHORITY_ORIGIN",
      message: "Authority server origin must be a valid http(s) origin without credentials",
    };
  }

  if (input.trustedAuthorityOrigins !== undefined) {
    const trusted = new Set<string>();
    for (const raw of input.trustedAuthorityOrigins) {
      const normalized = normalizeStrictHttpOrigin(raw);
      if (normalized) trusted.add(normalized);
    }
    if (!trusted.has(claimedServer)) {
      return {
        ok: false,
        code: "UNTRUSTED_AUTHORITY_ORIGIN",
        message: `Authority server ${claimedServer} is not in trusted authority origins`,
      };
    }
  }

  if (claimedServer !== expectedServer) {
    return {
      ok: false,
      code: "AUTHORITY_SERVER_MISMATCH",
      message: `Claimed authority server ${claimedServer} does not match expected ${expectedServer}`,
    };
  }

  const expectedEpoch = input.expected.authorityEpoch.trim();
  const claimedEpoch = input.claimed.authorityEpoch.trim();
  if (!expectedEpoch || !claimedEpoch || claimedEpoch !== expectedEpoch) {
    return {
      ok: false,
      code: "AUTHORITY_EPOCH_MISMATCH",
      message: `Claimed authorityEpoch does not match current authorityEpoch`,
    };
  }

  return {
    ok: true,
    authorityServer: expectedServer,
    authorityEpoch: expectedEpoch,
  };
}
