/**
 * Lightweight versioned pub/sub signal for space module stores used with `useSyncExternalStore`.
 * Snapshots listeners before notifying so re-entrant subscribe/unsubscribe never skips or double-fires.
 */
export function createVersionedSignal() {
  const listeners = new Set<() => void>();
  let version = 0;

  return {
    notify(): void {
      version += 1;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          /* Subscriber errors must not break mutators. */
        }
      }
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): number {
      return version;
    },
  };
}
