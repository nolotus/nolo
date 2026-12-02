import { normalizeHost } from "./normalizeHost";

/** Default platform hosts for public-cluster and unconfigured development instances. */
export const STATIC_PLATFORM_HOSTS = [
  "nolo.chat",
  "us.nolo.chat",
  "localhost",
  "127.0.0.1",
  "::1",
] as const;

/** Extract normalized hostname from a full http(s) URL (e.g. APP_BASE_URL), or null. */
export function extractHostnameFromOrigin(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return normalizeHost(parsed.hostname) || null;
  } catch {
    return null;
  }
}

/** Closed allowlist from static hosts plus optional deployment host(s). */
export function createPlatformHostSet(
  ...extraHosts: Array<string | null | undefined>
): Set<string> {
  const hosts = new Set<string>(STATIC_PLATFORM_HOSTS);
  for (const extraHost of extraHosts) {
    const extra = normalizeHost(extraHost);
    if (extra) hosts.add(extra);
  }
  return hosts;
}

/** Custom deployments trust only configured names and the local loopback hosts. */
export function createDeploymentPlatformHostSet(env: Readonly<Record<string, string | undefined>>): Set<string> {
  const host = extractHostnameFromOrigin(env.APP_BASE_URL);
  const extraHost = normalizeHost(env.PLATFORM_SERVER_HOST);
  const isPublicOrigin = host === "nolo.chat" || host === "us.nolo.chat";
  const usesDefaults = !env.APP_BASE_URL?.trim() && !env.PLATFORM_SERVER_HOST?.trim();
  if (isPublicOrigin || usesDefaults) return createPlatformHostSet(extraHost);
  return new Set(["localhost", "127.0.0.1", "::1", host, extraHost].filter((value): value is string => Boolean(value)));
}

/** Default allowlist with no deployment extra (tests / pure callers). */
export const DEFAULT_PLATFORM_HOSTS = createPlatformHostSet();

export function isPlatformHost(
  value?: string | null,
  platformHosts: ReadonlySet<string> = DEFAULT_PLATFORM_HOSTS,
): boolean {
  const normalized = normalizeHost(value);
  if (!normalized) return false;
  if (platformHosts.has(normalized)) return true;
  return platformHosts.has("nolo.chat") && platformHosts.has("us.nolo.chat") && normalized.endsWith(".nolo.chat");
}
