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
