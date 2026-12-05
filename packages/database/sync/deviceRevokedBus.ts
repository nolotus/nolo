// Zero-dependency leaf event bus for `device_revoked` signals shared across
// SSE (`syncRealtimeBridge`) and HTTP 401 (`changeLogSyncClient`) without circular imports.

export interface DeviceRevokedEvent {
  deviceId: string;
  wipeLocalCache: boolean;
  revokedAt: number;
}

export type DeviceRevokedListener = (event: DeviceRevokedEvent) => void;

const deviceRevokedListeners = new Set<DeviceRevokedListener>();

export function parseDeviceRevokedEvent(raw: unknown): DeviceRevokedEvent | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const deviceId =
    typeof rec.deviceId === "string" && rec.deviceId.trim() ? rec.deviceId.trim() : null;
  if (!deviceId) return null;
  const wipeLocalCache = rec.wipeLocalCache !== false;
  const revokedAt =
    typeof rec.revokedAt === "number" && Number.isFinite(rec.revokedAt)
      ? rec.revokedAt
      : Date.now();
  return { deviceId, wipeLocalCache, revokedAt };
}

export function subscribeDeviceRevoked(listener: DeviceRevokedListener): () => void {
  deviceRevokedListeners.add(listener);
  return () => {
    deviceRevokedListeners.delete(listener);
  };
}

export function notifyDeviceRevokedListeners(event: DeviceRevokedEvent): void {
  for (const listener of deviceRevokedListeners) {
    try {
      listener(event);
    } catch {
      // Isolate listener errors
    }
  }
}
