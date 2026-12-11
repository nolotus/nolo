import rootPackageJson from "../../package.json";
import { normalizeServerOrigin } from "./serverOrigin";

export const RN_API_VERSION = "1";

/**
 * Single source of truth for the React Native client version.
 * Sourced from root package.json so UI (AboutScreen), HTTP headers
 * (X-Nolo-Client), and Android/iOS build scripts stay in lockstep.
 */
export const RN_APP_VERSION: string =
  typeof rootPackageJson?.version === "string" && rootPackageJson.version.trim().length > 0
    ? rootPackageJson.version.trim()
    : "0.1.0";

/**
 * Deterministic monotonic Android versionCode from semver `major.minor.patch`
 * (ignoring any prerelease/build suffix):
 *   major * 1_000_000 + minor * 1_000 + patch
 * Example: "0.277.1" -> 277001, "0.1.0" -> 1000, "1.2.3" -> 1002003.
 * Returns at least 1 so Android PackageManager never rejects versionCode 0.
 */
export function computeAndroidVersionCode(version: string): number {
  const trimmed = typeof version === "string" ? version.trim() : "";
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(trimmed);
  if (!match) return 1;
  const major = Number.parseInt(match[1] ?? "0", 10);
  const minor = Number.parseInt(match[2] ?? "0", 10);
  const patch = Number.parseInt(match[3] ?? "0", 10);
  if (
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    !Number.isFinite(patch) ||
    major < 0 ||
    minor < 0 ||
    patch < 0
  ) {
    return 1;
  }
  const code = major * 1_000_000 + minor * 1_000 + patch;
  return code >= 1 ? code : 1;
}

const KNOWN_NOLO_ORIGIN_PATTERN =
  /^https?:\/\/(?:(?:us\.)?nolo\.chat|(?:www\.)?(?:us\.)?nolotus\.com)$/i;
const LOCAL_DEV_ORIGIN_PATTERN =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|nolotus\.local)(?::\d+)?$/i;

const registeredNoloServerOrigins = new Set<string>();

function parseOrigin(raw: string): string | null {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    const normalized = normalizeServerOrigin(trimmed);
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      return `${parsed.protocol}//${parsed.host}`.toLowerCase();
    } catch {
      return null;
    }
  }
}

export function registerNoloServerOrigin(serverUrl: string | null | undefined): void {
  if (!serverUrl) return;
  const origin = parseOrigin(serverUrl);
  if (origin) {
    registeredNoloServerOrigins.add(origin);
  }
}

export function clearRegisteredNoloServerOrigins(): void {
  registeredNoloServerOrigins.clear();
}

export function isNoloServerUrl(
  url: string,
  extraAllowedOrigins?: Iterable<string>,
): boolean {
  const origin = parseOrigin(url);
  if (!origin) return false;
  if (KNOWN_NOLO_ORIGIN_PATTERN.test(origin) || LOCAL_DEV_ORIGIN_PATTERN.test(origin)) {
    return true;
  }
  if (registeredNoloServerOrigins.has(origin)) {
    return true;
  }
  if (extraAllowedOrigins) {
    for (const candidate of extraAllowedOrigins) {
      const candidateOrigin = parseOrigin(candidate);
      if (candidateOrigin && candidateOrigin === origin) {
        return true;
      }
    }
  }
  return false;
}

let rnPlatformProvider: (() => string | undefined) | null = null;

export function registerRnPlatformProvider(
  provider: (() => string | undefined) | null,
): void {
  rnPlatformProvider = provider;
}

export function detectRnPlatform(): "ios" | "android" | "rn" {
  try {
    const os = rnPlatformProvider?.();
    if (os === "ios" || os === "android") return os;
  } catch {
    // Ignore provider errors outside RN
  }
  return "rn";
}

export function buildRnClientHeaders(options?: {
  platform?: string;
  version?: string;
}): Record<string, string> {
  const platform =
    options?.platform === "ios" || options?.platform === "android"
      ? options.platform
      : detectRnPlatform();
  const version =
    typeof options?.version === "string" && options.version.trim().length > 0
      ? options.version.trim()
      : RN_APP_VERSION;
  return {
    "X-Nolo-Client": `${platform}/${version}`,
    "X-Nolo-Api-Version": RN_API_VERSION,
  };
}

export interface UpgradeRequiredPayload {
  status: 426;
  url?: string;
  message?: string;
}

type UpgradeRequiredHandler = (payload: UpgradeRequiredPayload) => void;

const UPGRADE_NOTIFY_COOLDOWN_MS = 30_000;
let lastUpgradeNotifyAt = 0;
let customUpgradeHandler: UpgradeRequiredHandler | null = null;

export function registerUpgradeRequiredHandler(handler: UpgradeRequiredHandler | null): void {
  customUpgradeHandler = handler;
}

export function resetUpgradeRequiredThrottleForTest(): void {
  lastUpgradeNotifyAt = 0;
}

export function notifyUpgradeRequired(payload?: Partial<UpgradeRequiredPayload>): void {
  const now = Date.now();
  if (now - lastUpgradeNotifyAt < UPGRADE_NOTIFY_COOLDOWN_MS) {
    return;
  }
  lastUpgradeNotifyAt = now;

  const fullPayload: UpgradeRequiredPayload = {
    status: 426,
    url: payload?.url,
    message: payload?.message || "当前客户端版本过低，请更新至最新版本后继续使用。",
  };

  if (customUpgradeHandler) {
    customUpgradeHandler(fullPayload);
    return;
  }

  console.warn("[Nolo] Client upgrade required (HTTP 426):", fullPayload.message);
}

function extractRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input && typeof input === "object" && "url" in input && typeof input.url === "string") {
    return input.url;
  }
  return "";
}

function mergeNoloHeaders(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  extraHeaders: Record<string, string>,
  HeadersCtor: typeof Headers,
): RequestInit {
  const merged = new HeadersCtor(
    init?.headers ??
      (input && typeof input === "object" && "headers" in input
        ? (input as Request).headers
        : undefined),
  );
  for (const [key, value] of Object.entries(extraHeaders)) {
    if (!merged.has(key)) {
      merged.set(key, value);
    }
  }
  return { ...init, headers: merged };
}

export function createNoloFetchWrapper(
  baseFetch: typeof fetch,
  options?: {
    HeadersCtor?: typeof Headers;
    platform?: string;
    version?: string;
  },
): typeof fetch {
  const HeadersCtor = options?.HeadersCtor ?? globalThis.Headers;
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = extractRequestUrl(input);
    const isNolo = isNoloServerUrl(url);
    const nextInit = isNolo
      ? mergeNoloHeaders(
          input,
          init,
          buildRnClientHeaders({ platform: options?.platform, version: options?.version }),
          HeadersCtor,
        )
      : init;

    const response = await baseFetch(input, nextInit);
    if (isNolo && response.status === 426) {
      notifyUpgradeRequired({ url });
    }
    return response;
  }) as typeof fetch;
}
