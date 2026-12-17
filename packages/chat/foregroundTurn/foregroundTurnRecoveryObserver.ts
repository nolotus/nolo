// File: chat/foregroundTurn/foregroundTurnRecoveryObserver.ts
// Observable core of the foreground-turn recovery observer.
//
// Extracted from the ForegroundTurnRecovery effect so the durable-channel
// attach, discovery timeout, terminal handling and transport-drop paths are
// unit-testable with an injected fetch + timers. The React component stays the
// single owner: exactly one bounded session per mount, and the session runs at
// most one attach attempt at a time.
//
// P0/P1 recovery contract (do not regress):
// - never re-POST the user turn — this is GET-only observation;
// - never subscribe twice; one observer per dialog attach;
// - idle dialogs close the discovery connection instead of holding an SSE;
// - a transport drop is NOT an execution failure — it is reported as such;
// - a no-evidence attach is retried a bounded number of times, then the turn
//   state is left unknown — never an infinite SSE, never a failure claim.

import { openForegroundSse, readForegroundSseResponse, type ForegroundSseTransport } from "ai/chat/foregroundSseTransport";
import { createSSEParser } from "ai/chat/parseMultilineSSE";

export const FOREGROUND_DISCOVERY_TIMEOUT_MS = 1_500;

/** Bounded backoff before each re-attach attempt (whole window ≈ 60-75s). */
export const FOREGROUND_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 15_000, 45_000,
];

const FOREGROUND_STATUS_EVENT = "foreground_turn_status";
const FOREGROUND_TERMINAL_EVENT = "foreground_turn_terminal";

export type ForegroundTurnRecoveryCallbacks = {
  /** Every parsed SSE frame (feeds the shared execution-id cache). */
  onForegroundEvent: (event: Record<string, unknown>) => void;
  /** Any foreground lifecycle frame (status or terminal) was observed. */
  onLifecycle: () => void;
  /** The server reported the detached turn is still running. */
  onRunning: () => void;
  /** Terminal event reached: reload persisted dialog messages. */
  onTerminal: () => void | Promise<void>;
  /** Discovery window elapsed with no lifecycle evidence: idle dialog. */
  onIdle: () => void;
  onAuthError?: (status: 401 | 403) => void;
  /** The transport ended or errored without an abort (status unknown). */
  onDropped: () => void;
};

export type ForegroundTurnRecoveryTimers = {
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
};

async function closeForegroundReader(
  reader: { cancel?: (reason?: unknown) => Promise<void>; releaseLock: () => void } | undefined,
  skipCancel = false,
): Promise<void> {
  if (!reader) return;
  if (!skipCancel && typeof reader.cancel === "function") {
    try {
      await reader.cancel();
    } catch {
      // cancel failure must not block releasing the reader lock
    }
  }
  try {
    reader.releaseLock();
  } catch {
    // already released
  }
}

export async function observeForegroundTurnRecovery(args: {
  controller: AbortController;
  origin: string;
  dialogId: string;
  token: string;
  callbacks: ForegroundTurnRecoveryCallbacks;
  fetchImpl?: typeof fetch;
  transport?: ForegroundSseTransport;
  acceptLifecycle?: (event: Record<string, unknown>) => boolean;
  timers?: ForegroundTurnRecoveryTimers;
}): Promise<void> {
  const {
    controller,
    origin,
    dialogId,
    token,
    callbacks,
  } = args;
  const fetchImpl = args.fetchImpl;
  const transport: ForegroundSseTransport = args.transport ?? (fetchImpl
    ? async (url, init) => readForegroundSseResponse(await fetchImpl(url, init))
    : openForegroundSse);
  const timers = args.timers ?? {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  let sawForegroundLifecycle = false;

  const discoveryTimer = timers.setTimeout(() => {
    if (sawForegroundLifecycle) return;
    callbacks.onIdle();
    controller.abort("foreground-recovery-idle");
  }, FOREGROUND_DISCOVERY_TIMEOUT_MS);

  try {
    const cleanOrigin = String(origin).replace(/\/+$/, "");
    const response = await transport(
      `${cleanOrigin}/api/events/dialog-${encodeURIComponent(dialogId)}`,
      {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      },
    );
    if (controller.signal.aborted) {
      await closeForegroundReader(response.reader);
      return;
    }
    if (response.status === 401 || response.status === 403) {
      await closeForegroundReader(response.reader);
      callbacks.onAuthError?.(response.status);
      return;
    }
    if (!response.ok || !response.reader) {
      await closeForegroundReader(response.reader);
      // No lifecycle evidence was acquired; settle this display-only attach.
      callbacks.onIdle();
      return;
    }

    const reader = response.reader;
    const decoder = new TextDecoder();
    const parseSSE = createSSEParser();
    const cancelOnAbort = () => {
      if (typeof reader.cancel === "function") {
        void reader.cancel(controller.signal.reason).catch(() => {});
      }
    };
    controller.signal.addEventListener("abort", cancelOnAbort, { once: true });
    let streamDone = false;
    try {
      for (;;) {
        if (controller.signal.aborted) return;
        const { done, value } = await reader.read();
        let chunk: string;
        if (done) {
          streamDone = true;
          // Flush any trailing UTF-8 bytes and finalize a pending SSE event block
          // that arrived right before EOF without a trailing blank line.
          chunk = `${decoder.decode()}

`;
        } else {
          chunk = decoder.decode(value, { stream: true });
        }
        for (const event of parseSSE(chunk)) {
          if (controller.signal.aborted) return;
          if (!event || typeof event !== "object") continue;
          const frame = event as Record<string, unknown>;
          if ((frame.type === FOREGROUND_STATUS_EVENT || frame.type === FOREGROUND_TERMINAL_EVENT) &&
            args.acceptLifecycle && !args.acceptLifecycle(frame)) continue;

          // Live and recovery streams feed one execution-id cache. This keeps a
          // recovered Stop scoped to the turn the user actually observed
          // without making the cache execution authority.
          callbacks.onForegroundEvent(frame);

          const type = typeof frame.type === "string" ? frame.type : "";
          const isBackgroundRunning =
            (type === "status" && frame.status === "running") ||
            (type === "agent_run" &&
              frame.phase !== "finished" &&
              typeof frame.run === "object" &&
              frame.run !== null &&
              (frame.run as { status?: unknown }).status === "running");
          const isBackgroundTerminal =
            type === "done" ||
            type === "failed" ||
            type === "cancelled" ||
            (type === "agent_run" && frame.phase === "finished");
          if (
            type === FOREGROUND_STATUS_EVENT ||
            type === FOREGROUND_TERMINAL_EVENT ||
            isBackgroundRunning ||
            isBackgroundTerminal
          ) {
            sawForegroundLifecycle = true;
            callbacks.onLifecycle();
          }
          if (type === FOREGROUND_TERMINAL_EVENT || isBackgroundTerminal) {
            timers.clearTimeout(discoveryTimer);
            await callbacks.onTerminal();
            controller.abort("foreground-recovery-terminal");
            return;
          }
          if ((type === FOREGROUND_STATUS_EVENT && frame.status === "running") || isBackgroundRunning) {
            timers.clearTimeout(discoveryTimer);
            callbacks.onRunning();
          }
        }
        if (done) break;
      }
    } finally {
      controller.signal.removeEventListener("abort", cancelOnAbort);
      await closeForegroundReader(reader, streamDone);
    }
    // The server keeps the channel open with heartbeats after terminal, so a
    // normal end means the transport went away mid-observation. An end that
    // follows our own idle/cleanup abort is intentional, not a drop.
    if (!controller.signal.aborted) callbacks.onDropped();
  } catch (error) {
    if (controller.signal.aborted) return;
    console.warn("[chat] foreground turn recovery observer disconnected", {
      dialogId,
      error,
    });
    callbacks.onDropped();
  } finally {
    timers.clearTimeout(discoveryTimer);
  }
}

/**
 * Session-level callbacks for the bounded recovery window. Unlike the
 * single-attach callbacks, `onIdle` is not exposed: a no-evidence attempt is
 * either re-attached after a bounded backoff or reported via `onExhausted`.
 * The turn state is never rendered as failed here.
 */
export type ForegroundTurnRecoverySessionCallbacks = {
  /** Every parsed SSE frame from any attempt (feeds the execution-id cache). */
  onForegroundEvent: (event: Record<string, unknown>) => void;
  /** Any foreground lifecycle frame (status or terminal) was observed. */
  onLifecycle: () => void;
  /** The server reported the detached turn is still running. */
  onRunning: () => void;
  /** Terminal event reached: reload persisted dialog messages (at most once). */
  onTerminal: () => void | Promise<void>;
  /** A bounded attach attempt is starting (0 = the initial attach). */
  onAttemptStart?: (attempt: number) => void;
  /** A no-evidence attempt settled; a re-attach follows after delayMs. */
  onRetryScheduled?: (retry: number, delayMs: number) => void;
  /** Retry budget ended after observing lifecycle: status unknown. */
  onDropped?: () => void;
  /** The bounded window ended with zero lifecycle evidence. */
  onExhausted?: () => void;
  onAuthError?: (status: 401 | 403) => void;
};

/**
 * Bounded observation session for a detached foreground turn.
 *
 * A single discovery attach can settle with zero lifecycle evidence (idle
 * timeout, attach error, silent drop) while the server is in fact still
 * generating — the reply area must not stay silent forever. This session
 * re-attaches the durable dialog channel a bounded number of times with
 * backoff (FOREGROUND_RETRY_DELAYS_MS, one attach at a time). It never
 * re-POSTs the turn and it always ends: terminal → reload once; lifecycle
 * then drop → status-unknown settle; zero evidence for the whole window →
 * onExhausted (unknown, not a failure).
 */
export async function observeForegroundTurnRecoveryWithRetry(args: {
  /** Session-level cancel (component unmount / dialog switch / local owner). */
  controller: AbortController;
  origin: string;
  dialogId: string;
  token: string;
  callbacks: ForegroundTurnRecoverySessionCallbacks;
  fetchImpl?: typeof fetch;
  transport?: ForegroundSseTransport;
  /** Native reconnects after a running frame; legacy consumers can settle immediately. */
  retryAfterLifecycleDrop?: boolean;
  acceptLifecycle?: (event: Record<string, unknown>) => boolean;
  timers?: ForegroundTurnRecoveryTimers;
}): Promise<void> {
  const { controller, origin, dialogId, token, callbacks } = args;
  const timers = args.timers ?? {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  if (controller.signal.aborted) return;

  let ended = false;
  let attemptController: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveRetryWait: (() => void) | null = null;

  const clearRetryTimer = () => {
    if (retryTimer === null) return;
    timers.clearTimeout(retryTimer);
    retryTimer = null;
  };
  const settleSession = () => {
    ended = true;
    clearRetryTimer();
    resolveRetryWait?.();
    resolveRetryWait = null;
    attemptController?.abort("foreground-recovery-session-end");
  };
  // An abort from the owning component (unmount / dialog switch) must clear
  // the pending retry timer and prevent any further attempt or callback.
  const onSessionAbort = () => {
    ended = true;
    clearRetryTimer();
    resolveRetryWait?.();
    resolveRetryWait = null;
    attemptController?.abort("foreground-recovery-cleanup");
  };
  controller.signal.addEventListener("abort", onSessionAbort, { once: true });

  const waitForRetry = (delayMs: number) => {
    if (ended || controller.signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      resolveRetryWait = resolve;
      retryTimer = timers.setTimeout(() => {
        retryTimer = null;
        resolveRetryWait = null;
        resolve();
      }, delayMs);
    });
  };

  let sawLifecycle = false;
  try {
    for (
      let attempt = 0;
      attempt <= FOREGROUND_RETRY_DELAYS_MS.length;
      attempt += 1
    ) {
      if (ended || controller.signal.aborted) return;

      callbacks.onAttemptStart?.(attempt);
      if (ended || controller.signal.aborted) return;
      attemptController = new AbortController();
      let attemptSawLifecycle = false;
      let attemptDropped = false;

      await observeForegroundTurnRecovery({
        controller: attemptController,
        origin,
        dialogId,
        token,
        fetchImpl: args.fetchImpl,
        transport: args.transport,
        acceptLifecycle: args.acceptLifecycle,
        timers,
        callbacks: {
          onForegroundEvent: callbacks.onForegroundEvent,
          onLifecycle: () => {
            attemptSawLifecycle = true;
            sawLifecycle = true;
            callbacks.onLifecycle();
          },
          onRunning: callbacks.onRunning,
          onTerminal: async () => {
            try {
              await callbacks.onTerminal();
            } finally {
              settleSession();
            }
          },
          onAuthError: status => {
            settleSession();
            callbacks.onAuthError?.(status);
          },
          onIdle: () => {
            // Consumed by the session: re-attach after backoff or exhaust.
          },
          onDropped: () => {
            attemptDropped = true;
          },
        },
      });

      if (ended || controller.signal.aborted) return;

      if (attemptSawLifecycle && (!attemptDropped || !args.retryAfterLifecycleDrop)) {
        if (attemptDropped) callbacks.onDropped?.();
        return;
      }

      if (attempt < FOREGROUND_RETRY_DELAYS_MS.length) {
        const delayMs = FOREGROUND_RETRY_DELAYS_MS[attempt];
        callbacks.onRetryScheduled?.(attempt + 1, delayMs);
        if (ended || controller.signal.aborted) return;
        await waitForRetry(delayMs);
      } else {
        if (sawLifecycle) callbacks.onDropped?.();
        else callbacks.onExhausted?.();
        return;
      }
    }
  } finally {
    clearRetryTimer();
    controller.signal.removeEventListener("abort", onSessionAbort);
  }
}

/**
 * Recovery is entered only for a reply that may still be pending in this tab:
 * the last persisted row is the user's and no local controller owns the turn.
 * Idle completed dialogs (last row is a reply) and locally-owned turns stay
 * dormant, so they never flash recovery noise or start retries.
 */
export function shouldStartForegroundTurnRecovery(input: {
  dialogId: string | null | undefined;
  token: string | null | undefined;
  server: unknown;
  hasLocalForegroundOwner: boolean;
  replyMaybePending: boolean;
}): boolean {
  return (
    Boolean(input.dialogId) &&
    Boolean(input.token) &&
    Boolean(input.server) &&
    !input.hasLocalForegroundOwner &&
    input.replyMaybePending
  );
}
