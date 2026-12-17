/**
 * Wave 2B — Unified Read/Write Prefix Capability Guard & Fixed-Alphabet ID Ingress
 *
 * Enforces Architecture Baseline v1 Invariants #3 & #6 at the database Kernel boundary:
 *   - Invariant #3: Fixed-alphabet segment IDs (`[A-Za-z0-9_-]{1,128}`), rejecting
 *     `:`, `/`, control characters, whitespace, `..`, and `\uffff` at ingress so
 *     prefix-neighbor bleed and key delimiter smuggling are structurally impossible.
 *   - Invariant #6: Prefix-scoped Capability Token guard covering read, scan, write,
 *     and delete operations with fail-closed namespace authorization (`usr:`, `sp:`, `sys:`).
 */

export const MAX_KEY_OR_PREFIX_LENGTH = 512;
export const CANONICAL_SEGMENT_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const ALLOWED_SPACE_SUBPREFIXES = [
  "",
  "meta",
  "cat:",
  "item:",
  "mem:",
] as const;

export const PUBLIC_SPACE_SUBPREFIXES = ["", "meta", "cat:", "item:"] as const;

/**
 * Frozen registry of legacy dash-delimited `createKey("<ns>", ...)` first segments
 * in `packages/database/keys.ts`. New namespaces must use canonical colon-delimited
 * `usr:<userId>:...`, `sp:<spaceId>:...`, or `sys:<domain>:...` instead.
 */
export const FROZEN_LEGACY_DASH_PREFIXES = [
  "blob",
  "budget",
  "file",
  "grant",
  "idx",
  "idx-tokendlg-backfill",
  "job",
  "mem",
  "memidx",
  "meta",
  "oauth",
  "row",
  "token",
  "tx",
  "usage",
  "user",
  "view",
] as const;

export type PrefixOperation = "read" | "scan" | "write" | "delete";

export type KeyNamespaceKind =
  | "canonical-user"
  | "canonical-space"
  | "canonical-system"
  | "legacy-dash"
  | "unregistered";

export interface PrefixCapabilityRequest {
  actorId: string | null | undefined;
  operation: PrefixOperation;
  keyOrPrefix: string;
  /** Optional prefix allowlist from a scoped Capability Token (fail-closed when provided). */
  grantedPrefixes?: readonly string[];
  isAdmin?: boolean;
}

export type PrefixCapabilityDecision =
  | {
      allowed: true;
      namespace: "canonical-user";
      targetUserId: string;
      prefix: string;
      requiresSpaceMembershipCheck: false;
    }
  | {
      allowed: true;
      namespace: "canonical-space";
      spaceId: string;
      subPrefix: string;
      prefix: string;
      requiresSpaceMembershipCheck: true;
    }
  | {
      allowed: true;
      namespace: "canonical-system";
      domain: string;
      prefix: string;
      requiresSpaceMembershipCheck: false;
    }
  | {
      allowed: false;
      status: 400 | 401 | 403;
      code:
        | "INVALID_PREFIX"
        | "UNAUTHENTICATED"
        | "CAPABILITY_PREFIX_DENIED"
        | "CROSS_USER_PREFIX_DENIED"
        | "SYSTEM_PREFIX_DENIED"
        | "FORBIDDEN_SUBPREFIX"
        | "FORBIDDEN_PREFIX";
      error: string;
    };

/**
 * Strict fixed-alphabet validator for canonical key segments (userId, spaceId,
 * itemId, system domain). Rejects delimiters (`:`, `/`), traversal (`..`),
 * whitespace, and control/sentinel characters.
 */
export function isValidCanonicalSegment(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!CANONICAL_SEGMENT_RE.test(value)) return false;
  if (value === "." || value === ".." || value.includes("..")) return false;
  return true;
}

export function assertValidCanonicalSegment(value: unknown, label = "segment"): string {
  if (!isValidCanonicalSegment(value)) {
    throw new Error(
      `Invalid canonical ${label}: must match ${CANONICAL_SEGMENT_RE.source} without path traversal`,
    );
  }
  return value;
}

export function hasForbiddenKeyChars(keyOrPrefix: string): boolean {
  if (typeof keyOrPrefix !== "string" || !keyOrPrefix || keyOrPrefix.length > MAX_KEY_OR_PREFIX_LENGTH) return true;
  if (/[\x00-\x1f\x7f\uffff]/.test(keyOrPrefix)) return true;
  return false;
}

const LEGACY_DASH_SET: ReadonlySet<string> = new Set(FROZEN_LEGACY_DASH_PREFIXES);

export function classifyKeyNamespace(keyOrPrefix: string): KeyNamespaceKind {
  if (keyOrPrefix.startsWith("usr:")) return "canonical-user";
  if (keyOrPrefix.startsWith("sp:")) return "canonical-space";
  if (keyOrPrefix.startsWith("sys:")) return "canonical-system";
  const dashIdx = keyOrPrefix.indexOf("-");
  if (dashIdx > 0) {
    const head = keyOrPrefix.slice(0, dashIdx);
    if (LEGACY_DASH_SET.has(head) || keyOrPrefix.startsWith("idx-tokendlg-backfill-")) {
      return "legacy-dash";
    }
  }
  return "unregistered";
}

/**
 * Segment-safe prefix containment check for Capability Tokens.
 * Ensures a grant like `usr:alice:` matches `usr:alice:sp:1` and `usr:alice:`,
 * while `usr:alice` (without trailing `:`) NEVER matches `usr:alice-2:sp:1`.
 */
export function matchesGrantedPrefix(keyOrPrefix: string, grant: string): boolean {
  if (!grant || hasForbiddenKeyChars(grant)) return false;
  if (grant.endsWith(":")) {
    return keyOrPrefix.startsWith(grant);
  }
  return keyOrPrefix === grant || keyOrPrefix.startsWith(`${grant}:`);
}

export function isAllowedSpaceSubprefix(subPrefix: string): boolean {
  return ALLOWED_SPACE_SUBPREFIXES.some((allowedSub) =>
    allowedSub === ""
      ? subPrefix === ""
      : allowedSub === "meta"
        ? subPrefix === "meta"
        : subPrefix.startsWith(allowedSub),
  );
}

/**
 * Unified fail-closed Prefix Capability Guard for read/scan/write/delete.
 */
export function evaluatePrefixCapability(
  request: PrefixCapabilityRequest,
): PrefixCapabilityDecision {
  const { actorId, operation, keyOrPrefix, grantedPrefixes, isAdmin = false } = request;

  if (hasForbiddenKeyChars(keyOrPrefix)) {
    return {
      allowed: false,
      status: 400,
      code: "INVALID_PREFIX",
      error: "Invalid prefix",
    };
  }

  // Capability Token narrowing (fail-closed whenever a token scope is attached).
  if (grantedPrefixes !== undefined) {
    const matched = grantedPrefixes.some((grant) =>
      matchesGrantedPrefix(keyOrPrefix, grant),
    );
    if (!matched) {
      return {
        allowed: false,
        status: 403,
        code: "CAPABILITY_PREFIX_DENIED",
        error: "Prefix outside capability token scope",
      };
    }
  }

  // 1. Canonical user namespace: `usr:<userId>:<rest>`
  if (keyOrPrefix.startsWith("usr:")) {
    const match = /^usr:([^:/\s]+):(.*)$/.exec(keyOrPrefix);
    if (!match || !isValidCanonicalSegment(match[1])) {
      return {
        allowed: false,
        status: 403,
        code: "FORBIDDEN_PREFIX",
        error: "Forbidden scan prefix",
      };
    }
    const targetUserId = match[1];
    const rest = match[2] ?? "";
    if (operation === "scan" && rest !== "sp:") {
      return {
        allowed: false,
        status: 403,
        code: "FORBIDDEN_PREFIX",
        error: "Forbidden scan prefix",
      };
    }
    if (!isAdmin) {
      if (!actorId) {
        return {
          allowed: false,
          status: 401,
          code: "UNAUTHENTICATED",
          error: "Authentication required",
        };
      }
      if (actorId !== targetUserId) {
        return {
          allowed: false,
          status: 403,
          code: "CROSS_USER_PREFIX_DENIED",
          error: "Cross-user prefix access denied",
        };
      }
    }
    return {
      allowed: true,
      namespace: "canonical-user",
      targetUserId,
      prefix: keyOrPrefix,
      requiresSpaceMembershipCheck: false,
    };
  }

  // 2. Canonical space namespace: `sp:<spaceId>:<subPrefix>`
  if (keyOrPrefix.startsWith("sp:")) {
    const match = /^sp:([^:/\s]+):(.*)$/.exec(keyOrPrefix);
    if (!match || !isValidCanonicalSegment(match[1])) {
      return {
        allowed: false,
        status: 403,
        code: "FORBIDDEN_PREFIX",
        error: "Forbidden scan prefix",
      };
    }
    const spaceId = match[1];
    const subPrefix = match[2] ?? "";
    if (!isAllowedSpaceSubprefix(subPrefix)) {
      return {
        allowed: false,
        status: 403,
        code: "FORBIDDEN_SUBPREFIX",
        error: "Forbidden scan subprefix",
      };
    }
    return {
      allowed: true,
      namespace: "canonical-space",
      spaceId,
      subPrefix,
      prefix: keyOrPrefix,
      requiresSpaceMembershipCheck: true,
    };
  }

  // 3. Canonical system namespace: `sys:<domain>:<rest>` (admin or explicit grant only)
  if (keyOrPrefix.startsWith("sys:")) {
    const match = /^sys:([^:/\s]+):(.*)$/.exec(keyOrPrefix);
    if (!match || !isValidCanonicalSegment(match[1])) {
      return {
        allowed: false,
        status: 403,
        code: "FORBIDDEN_PREFIX",
        error: "Forbidden system prefix",
      };
    }
    const hasExplicitSysGrant =
      grantedPrefixes !== undefined &&
      grantedPrefixes.some((grant) => {
        if (!grant.startsWith("sys:") || grant.length <= 4) return false;
        const grantDomain = grant.slice(4).split(":")[0];
        return isValidCanonicalSegment(grantDomain) && matchesGrantedPrefix(keyOrPrefix, grant);
      });
    if (!isAdmin && !hasExplicitSysGrant) {
      return {
        allowed: false,
        status: 403,
        code: "SYSTEM_PREFIX_DENIED",
        error: "System namespace requires admin or explicit capability grant",
      };
    }
    return {
      allowed: true,
      namespace: "canonical-system",
      domain: match[1],
      prefix: keyOrPrefix,
      requiresSpaceMembershipCheck: false,
    };
  }

  // All other / arbitrary prefixes fail closed.
  return {
    allowed: false,
    status: 403,
    code: "FORBIDDEN_PREFIX",
    error: "Forbidden scan prefix",
  };
}
