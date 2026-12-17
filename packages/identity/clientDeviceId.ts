// A2-Thin Phase 6A: Cross-platform stable client deviceId persistence,
// server-aligned device metadata detection, and idempotent device registration/heartbeat.

import { AUTH_TOKEN_DEVICE_ID_RE } from "core/authToken";

export const DEFAULT_DEVICE_ID_STORAGE_KEY = "nolo:auth:device-id:v1";

// Strictly aligned with server `DevicePlatform` in `packages/auth/server/deviceRegistry.ts`
export type ClientDevicePlatform = "ios" | "android" | "web" | "desktop" | "cli";
export type ClientDeviceStorageRole = "thin-cache" | "selective-pin" | "durable-anchor";

export interface DeviceIdStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface ClientDeviceMeta {
  platform: ClientDevicePlatform;
  storageRole: ClientDeviceStorageRole;
  name: string;
}

export interface RegisterClientDeviceResult {
  ok: boolean;
  revoked?: boolean;
  wipeLocalCache?: boolean;
  status?: number;
  error?: string;
}

// Session-scoped fallback so callers sharing restricted/read-only storage still observe one stable ID
let memoryFallbackDeviceId: string | null = null;

function defaultStorage(): DeviceIdStorage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

function randomHex16(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    }
  } catch {
    // Fallback below
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(16, "0").slice(0, 16);
}

export function detectClientDeviceMeta(
  env?: { userAgent?: string; isDesktop?: boolean; hasWindow?: boolean },
): ClientDeviceMeta {
  const hasWindow = env?.hasWindow ?? (typeof navigator !== "undefined" && typeof window !== "undefined");
  if (!hasWindow) {
    return { platform: "cli", storageRole: "selective-pin", name: "Nolo CLI" };
  }
  const ua = env?.userAgent ?? (typeof navigator !== "undefined" && typeof navigator.userAgent === "string" ? navigator.userAgent : "");
  const isDesktop =
    env?.isDesktop ??
    (typeof window !== "undefined" &&
      (Boolean((window as any).__ELECTROBUN__) ||
        Boolean((window as any).electrobun) ||
        /NoloDesktop|Electrobun/i.test(ua)));
  if (isDesktop) {
    return { platform: "desktop", storageRole: "selective-pin", name: "Nolo Desktop" };
  }
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return { platform: "ios", storageRole: "thin-cache", name: "Nolo iOS" };
  }
  if (/Android/i.test(ua)) {
    return { platform: "android", storageRole: "thin-cache", name: "Nolo Android" };
  }
  return { platform: "web", storageRole: "thin-cache", name: "Nolo Web" };
}

/**
 * Returns the persisted stable deviceId for this client, or generates and persists a new one.
 * Always matches `AUTH_TOKEN_DEVICE_ID_RE`, and stays stable within the session even if
 * `localStorage` is unavailable or read-only.
 */
export function getOrCreateClientDeviceId(
  storage: DeviceIdStorage | null = defaultStorage(),
  platformHint?: ClientDevicePlatform,
): string {
  const usingDefault = storage === defaultStorage();
  const existing = (() => {
    try {
      return storage?.getItem(DEFAULT_DEVICE_ID_STORAGE_KEY)?.trim() ?? "";
    } catch {
      return "";
    }
  })();
  if (existing && AUTH_TOKEN_DEVICE_ID_RE.test(existing)) {
    if (usingDefault) memoryFallbackDeviceId = existing;
    return existing;
  }
  if (usingDefault && memoryFallbackDeviceId && AUTH_TOKEN_DEVICE_ID_RE.test(memoryFallbackDeviceId)) {
    return memoryFallbackDeviceId;
  }
  const platform = platformHint ?? detectClientDeviceMeta().platform;
  const generated = `dev_${platform}_${randomHex16()}`;
  try {
    storage?.setItem(DEFAULT_DEVICE_ID_STORAGE_KEY, generated);
  } catch {
    // Non-fatal if storage is read-only
  }
  if (usingDefault) {
    memoryFallbackDeviceId = generated;
  }
  return generated;
}

/**
 * Clears the persisted deviceId (e.g., on `device_revoked`) so a future sign-in
 * generates a fresh deviceId instead of looping on a permanently revoked ID.
 */
export function clearClientDeviceId(storage: DeviceIdStorage | null = defaultStorage()): void {
  if (storage === defaultStorage()) {
    memoryFallbackDeviceId = null;
  }
  try {
    storage?.removeItem?.(DEFAULT_DEVICE_ID_STORAGE_KEY);
  } catch {
    // Non-fatal
  }
}

/**
 * Registers or heartbeats the current client device via `POST /api/v1/auth/devices`.
 * Surfaces `revoked: true` when the server responds with `401 DEVICE_REVOKED`.
 */
export async function registerCurrentClientDevice(options: {
  serverOrigin: string;
  token: string;
  deviceId: string;
  name?: string;
  platform?: ClientDevicePlatform;
  storageRole?: ClientDeviceStorageRole;
  fetchImpl?: typeof fetch;
}): Promise<RegisterClientDeviceResult> {
  const rawOrigin = typeof options.serverOrigin === "string" ? options.serverOrigin : "";
  const rawToken = typeof options.token === "string" ? options.token : "";
  const rawDeviceId = typeof options.deviceId === "string" ? options.deviceId : "";
  const origin = rawOrigin.trim().replace(/\/+$/, "");
  const token = rawToken.trim();
  if (
    !origin ||
    !token ||
    /[\r\n\0]/.test(token) ||
    !AUTH_TOKEN_DEVICE_ID_RE.test(rawDeviceId)
  ) {
    return { ok: false, error: "Invalid device registration parameters" };
  }
  let normalizedOrigin: string;
  try {
    const parsedOrigin = new URL(origin);
    if (
      (parsedOrigin.protocol !== "https:" && parsedOrigin.protocol !== "http:") ||
      parsedOrigin.username ||
      parsedOrigin.password ||
      parsedOrigin.pathname !== "/" ||
      parsedOrigin.search !== "" ||
      parsedOrigin.hash !== ""
    ) {
      return { ok: false, error: "Invalid device registration parameters" };
    }
    normalizedOrigin = parsedOrigin.origin;
  } catch {
    return { ok: false, error: "Invalid device registration parameters" };
  }
  const meta = detectClientDeviceMeta();
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`${normalizedOrigin}/api/v1/auth/devices`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Nolo-Device-Id": options.deviceId,
      },
      body: JSON.stringify({
        deviceId: options.deviceId,
        name: options.name ?? meta.name,
        platform: options.platform ?? meta.platform,
        storageRole: options.storageRole ?? meta.storageRole,
      }),
    });
    if (res.ok) {
      return { ok: true, status: res.status };
    }
    let errBody: any = null;
    try {
      errBody = await res.json();
    } catch {
      errBody = null;
    }
    if (res.status === 401 && errBody?.code === "DEVICE_REVOKED") {
      return {
        ok: false,
        revoked: true,
        wipeLocalCache: errBody?.wipeLocalCache !== false,
        status: 401,
        error: typeof errBody?.error === "string" ? errBody.error : "Device revoked",
      };
    }
    return {
      ok: false,
      status: res.status,
      error: typeof errBody?.error === "string" ? errBody.error : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
