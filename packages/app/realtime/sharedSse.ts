// packages/app/realtime/sharedSse.ts
// Façade: public API stays unchanged (`subscribeSharedSse`), backed by the
// zero-dependency AbortSignal kernel in `./sharedSseKernel`.

import {
  directSseBroadcast,
  directSseLock,
  liveSseBroadcast,
  liveSseClock,
  liveSseLock,
  liveSseTransport,
  liveSseWakeSignal,
  subscribeSharedSseKernel,
  type SubscribeSharedSseArgs,
} from "./sharedSseKernel";

function supportsSharedTransport() {
  return (
    typeof BroadcastChannel !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof (navigator as any).locks?.request === "function"
  );
}

export function subscribeSharedSse(args: SubscribeSharedSseArgs): () => void {
  const shared = supportsSharedTransport();
  const { dispose, done } = subscribeSharedSseKernel(args, {
    clock: liveSseClock,
    transport: liveSseTransport,
    wakeSignal: liveSseWakeSignal,
    lock: shared ? liveSseLock : directSseLock,
    broadcast: shared ? liveSseBroadcast : directSseBroadcast,
  });
  void done.catch(() => {});
  return dispose;
}
