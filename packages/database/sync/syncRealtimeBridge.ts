// Cross-platform realtime SSE bridge for A2-Thin `sync_hint` & `device_revoked` signals.
// Piggybacks on the existing `user-{userId}` SSE connection (zero extra connections).

import {
  parseSyncHintEvent,
  shouldTriggerSyncFromHint,
  type SyncHintEvent,
} from "./changeLogSyncClient";

import {
  notifyDeviceRevokedListeners,
  parseDeviceRevokedEvent,
  subscribeDeviceRevoked,
  type DeviceRevokedEvent,
  type DeviceRevokedListener,
} from "./deviceRevokedBus";

export {
  parseDeviceRevokedEvent,
  subscribeDeviceRevoked,
  type DeviceRevokedEvent,
  type DeviceRevokedListener,
};

export type SyncHintListener = (hint: SyncHintEvent) => void;

const syncHintListeners = new Set<SyncHintListener>();

export function subscribeSyncHintWake(listener: SyncHintListener): () => void {
  syncHintListeners.add(listener);
  return () => {
    syncHintListeners.delete(listener);
  };
}



export function dispatchRealtimeSyncEvent(
  event: Record<string, unknown>,
): "sync_hint" | "device_revoked" | null {
  if (event.type === "sync_hint") {
    const hint = parseSyncHintEvent(event);
    if (!hint) return null;
    for (const listener of Array.from(syncHintListeners)) {
      try {
        listener(hint);
      } catch (err) {
        console.warn("[syncRealtimeBridge] sync_hint listener error:", err);
      }
    }
    return "sync_hint";
  }

  if (event.type === "device_revoked") {
    const revoked = parseDeviceRevokedEvent(event);
    if (!revoked) return null;
    notifyDeviceRevokedListeners(revoked);
    return "device_revoked";
  }

  return null;
}

export interface CreateDebouncedHintCatchUpOptions {
  streamKind: "user" | "space";
  streamId: string;
  getLocalCursor: () => { seq: number; epoch: number } | null | undefined;
  onCatchUp: (hint: SyncHintEvent) => void | Promise<void>;
  debounceMs?: number;
}

function isNewerHint(incoming: SyncHintEvent, current: SyncHintEvent): boolean {
  if (incoming.epoch > current.epoch) return true;
  if (incoming.epoch === current.epoch && incoming.seq > current.seq) return true;
  return false;
}

export function createDebouncedHintCatchUp(
  options: CreateDebouncedHintCatchUpOptions,
): { onHint: SyncHintListener; dispose: () => void } {
  const debounceMs =
    typeof options.debounceMs === "number" && Number.isFinite(options.debounceMs)
      ? Math.min(60_000, Math.max(0, Math.floor(options.debounceMs)))
      : 120;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingHint: SyncHintEvent | null = null;
  let inFlight = false;
  let disposed = false;

  const scheduleFlush = () => {
    if (disposed || !pendingHint || inFlight) return;
    if (debounceMs === 0) {
      flush();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  const flush = () => {
    timer = null;
    if (disposed || inFlight) return;
    const hint = pendingHint;
    pendingHint = null;
    if (!hint) return;
    if (!shouldTriggerSyncFromHint(hint, options.getLocalCursor())) return;

    inFlight = true;
    void Promise.resolve()
      .then(() => options.onCatchUp(hint))
      .catch((err) => {
        console.warn("[syncRealtimeBridge] catch-up error:", err);
      })
      .finally(() => {
        inFlight = false;
        if (!disposed && pendingHint) {
          scheduleFlush();
        }
      });
  };

  const onHint: SyncHintListener = (hint) => {
    if (disposed) return;
    if (hint.kind !== options.streamKind || hint.id !== options.streamId) return;
    if (!shouldTriggerSyncFromHint(hint, options.getLocalCursor())) return;
    if (!pendingHint || isNewerHint(hint, pendingHint)) {
      pendingHint = hint;
    }
    scheduleFlush();
  };

  const dispose = () => {
    disposed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingHint = null;
  };

  return { onHint, dispose };
}

export async function handleDeviceRevokedForCurrentDevice(
  event: DeviceRevokedEvent,
  options: {
    currentDeviceId: string | null | undefined;
    onWipeLocalCache?: () => void | Promise<void>;
    onSignOut: () => void | Promise<void>;
  },
): Promise<boolean> {
  if (!options.currentDeviceId || event.deviceId !== options.currentDeviceId) {
    return false;
  }
  try {
    if (event.wipeLocalCache && options.onWipeLocalCache) {
      await options.onWipeLocalCache();
    }
  } finally {
    await options.onSignOut();
  }
  return true;
}
