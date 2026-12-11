import { parseAuthTokenUserId } from "core/authToken";
import { resolvePlatformAuthToken } from "./providerResolution";

export type LocalUserIdEnvLike = Record<string, string | undefined>;

/**
 * Resolve the effective local userId from env overrides or the active auth token.
 * Shared across agent-runtime and CLI hosts.
 */
export function resolveLocalUserId(env: LocalUserIdEnvLike): string {
  const explicitUserId = env.NOLO_LOCAL_USER_ID || env.NOLO_USER_ID;
  if (explicitUserId) return explicitUserId;
  const tokenUserId = parseAuthTokenUserId(resolvePlatformAuthToken(env ?? {}));
  return tokenUserId || "local";
}

/**
 * Resolve an authenticated local actorId, or `null` when only the unauthenticated
 * `"local"` storage sentinel is available (C2 anonymous fail-closed boundary).
 */
export function resolveAuthenticatedLocalActorId(env: LocalUserIdEnvLike): string | null {
  const explicitUserId = (env.NOLO_LOCAL_USER_ID || env.NOLO_USER_ID || "").trim();
  if (explicitUserId && explicitUserId !== "local") return explicitUserId;
  const tokenUserId = parseAuthTokenUserId(resolvePlatformAuthToken(env ?? {}));
  const trimmedTokenUserId = typeof tokenUserId === "string" ? tokenUserId.trim() : "";
  return trimmedTokenUserId && trimmedTokenUserId !== "local" ? trimmedTokenUserId : null;
}
