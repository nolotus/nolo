import type { RemoteHistoryFailure } from "./fetchAndCacheMessages";

export const GLOBAL_MESSAGE_DIALOG_ID = "__global__";
export const MAX_MESSAGE_SESSIONS = 128;

export type InitialHistoryRead =
  | { status: "pending" }
  | { status: "settled"; authoritativeOk: boolean; authorityServer: string | null; remoteFailures: RemoteHistoryFailure[] };

export interface MessageSessionState {
  firstStreamProcessed: boolean;
  isLoadingInitial: boolean;
  initialHistoryRead?: InitialHistoryRead;
  isLoadingOlder: boolean;
  olderLoadError: Error | null;
  hasMoreOlder: boolean;
  /** Banner owned by initial history reads. Send failures are message records. */
  error: Error | null;
  historyRequestWithTurnProgress?: string;
  lastStreamTimestamp: number;
  currentInitMsgsRequestId?: string;
  currentLoadOlderRequestId?: string;
  // Wave11: index of the dialog's active streaming message id, written in the
  // same spot as `isStreaming` on the Redux record. UI reads this via
  // useHasStreamingMessage (useSyncExternalStore) instead of scanning Redux
  // msgs so streaming tokens don't re-render the whole list / title.
  streamingMessageId: string | null;
  // Wave17: server-owned foreground canonical handoff guard. Holds a finished
  // (non-streaming) transient message id that is waiting for its canonical DB
  // row to become visible. While set (and not expired), initMsgs.fulfilled must
  // treat the dialog as "local rows to preserve" and upsert instead of replace —
  // otherwise a lagging DB snapshot wipes the finished transient off screen
  // (2026-10-03 flicker/disappear incident, ~350ms persistence race).
  canonicalHandoffTransient: { id: string; expiresAt: number } | null;
  // Latency batch (2026-10-13): this dialog's foreground turn finished its
  // VISIBLE projection (SSE `done` consumed, cursor stopped, transient
  // finalized) while the send/Stop ownership gate may still be held for the
  // canonical handoff. MessageList must not fall back to the `starting` pending
  // row ("正在处理…") in that window: holding the gate is not "still working".
  foregroundTurnSettledVisible: boolean;
  // Wave12: last stream-clear timestamp for this dialog — written in the same
  // reducer pass as clearAllStreaming (user abort or logout all:true system
  // clear; see messageSlice clearAllStreaming). Memory-only, so async message
  // persistence can never overwrite it; lets UI edge-detection tell aborted
  // turns apart from normal completions.
  lastAbortTimestamp: number;
}

const createEmptyMessageSessionState = (): MessageSessionState => ({
  firstStreamProcessed: false,
  isLoadingInitial: false,
  isLoadingOlder: false,
  olderLoadError: null,
  hasMoreOlder: true,
  error: null,
  lastStreamTimestamp: 0,
  currentInitMsgsRequestId: undefined,
  currentLoadOlderRequestId: undefined,
  streamingMessageId: null,
  canonicalHandoffTransient: null,
  foregroundTurnSettledVisible: false,
  lastAbortTimestamp: 0,
});

export function createMessageSessionStore() {
  let activeDialogId: string | null = null;
  const sessionByDialogId: Record<string, MessageSessionState> = Object.create(null);
  const emptySession = Object.freeze(createEmptyMessageSessionState());

  const listeners = new Set<() => void>();
  let version = 0;
  let batchDepth = 0;
  let dirty = false;
  function batch<T>(run: () => T): T {
    batchDepth++;
    try { return run(); } finally {
      if (--batchDepth === 0 && dirty) {
        dirty = false;
        notify();
      }
    }
  }

  const notify = (): void => {
    if (batchDepth) { dirty = true; return; }
    version += 1;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* subscriber errors must not break mutators */
      }
    }
  };

  const action = <T,>(type: string, payload?: T) =>
    ({ type, payload }) as { type: string; payload?: T };

  function setActiveMessageDialogId(dialogId: string | null): void {
    activeDialogId = dialogId;
    notify();
  }

  function getActiveMessageDialogId(): string | null {
    return activeDialogId;
  }

  const resolveDialogId = (dialogId?: string | null): string =>
    dialogId ?? activeDialogId ?? GLOBAL_MESSAGE_DIALOG_ID;

  function evictColdSessionsIfNeeded(protectedKey: string): void {
    const keys = Object.keys(sessionByDialogId);
    if (keys.length < MAX_MESSAGE_SESSIONS) return;
    let remaining = keys.length;
    for (const candidateKey of keys) {
      if (remaining < MAX_MESSAGE_SESSIONS) break;
      if (
        candidateKey === GLOBAL_MESSAGE_DIALOG_ID ||
        candidateKey === activeDialogId ||
        candidateKey === protectedKey
      ) {
        continue;
      }
      const s = sessionByDialogId[candidateKey];
      if (!s) continue;
      const hasLiveGuard =
        s.canonicalHandoffTransient !== null &&
        Date.now() < s.canonicalHandoffTransient.expiresAt;
      if (s.streamingMessageId || s.isLoadingInitial || s.isLoadingOlder || hasLiveGuard) {
        continue;
      }
      delete sessionByDialogId[candidateKey];
      remaining -= 1;
    }
  }

  function ensureMessageSession(
    dialogId?: string | null
  ): MessageSessionState {
    const key = resolveDialogId(dialogId);
    if (!sessionByDialogId[key]) {
      evictColdSessionsIfNeeded(key);
      sessionByDialogId[key] = createEmptyMessageSessionState();
    }
    return sessionByDialogId[key];
  }

  function getMessageSession(
    dialogId?: string | null
  ): MessageSessionState {
    return (
      sessionByDialogId[resolveDialogId(dialogId)] ??
      emptySession
    );
  }

  function patchMessageSession(
    dialogId: string | null | undefined,
    patch: Partial<MessageSessionState>
  ) {
    const session = ensureMessageSession(dialogId);
    sessionByDialogId[resolveDialogId(dialogId)] = { ...session, ...patch };
    notify();
    return action("messageSession/patch", { dialogId, patch });
  }

  function resetMessageSession(dialogId?: string | null) {
    const key = resolveDialogId(dialogId);
    sessionByDialogId[key] = createEmptyMessageSessionState();
    notify();
    return action("messageSession/reset", { dialogId: key });
  }

  function deleteMessageSession(dialogId: string) {
    delete sessionByDialogId[dialogId];
    if (activeDialogId === dialogId) {
      activeDialogId = null;
    }
    if (!sessionByDialogId[GLOBAL_MESSAGE_DIALOG_ID]) {
      sessionByDialogId[GLOBAL_MESSAGE_DIALOG_ID] =
        createEmptyMessageSessionState();
    }
    notify();
    return action("messageSession/delete", { dialogId });
  }

  function resetAllMessageSessions() {
    for (const key of Object.keys(sessionByDialogId)) {
      delete sessionByDialogId[key];
    }
    sessionByDialogId[GLOBAL_MESSAGE_DIALOG_ID] =
      createEmptyMessageSessionState();
    activeDialogId = null;
    notify();
    return action("messageSession/resetAll");
  }

  function markMessageStreamActivity(dialogId?: string | null) {
    patchMessageSession(dialogId, { firstStreamProcessed: true, lastStreamTimestamp: Date.now() });
    return action("messageSession/streamActivity", { dialogId });
  }

  // Wave12 — written in the same reducer pass as clearAllStreaming (also hit by
  // logout all:true system clear) so the streaming→completed edge detector can
  // tell "aborted turn" apart from a normal completion. Memory-only (unlike
  // message metadata, which async persist may overwrite).
  function markMessageSessionAbort(dialogId?: string | null) {
    patchMessageSession(dialogId, { lastAbortTimestamp: Date.now() });
    return action("messageSession/abort", { dialogId });
  }

  // ===== Wave11: streaming-message id index =====
  // Written in the same spot as `isStreaming` on the Redux record (see
  // messageSlice reducers), so the store is the single source of truth for
  // "is anything streaming in this dialog" without scanning Redux msgs.

  function setStreamingMessageId(
    dialogId: string | null | undefined,
    messageId: string | null
  ): void {
    const session = ensureMessageSession(dialogId);
    if (session.streamingMessageId === messageId) return;
    patchMessageSession(dialogId, { streamingMessageId: messageId });
  }

  function getStreamingMessageId(
    dialogId?: string | null
  ): string | null {
    if (dialogId === null) return null;
    return getMessageSession(dialogId).streamingMessageId;
  }

  function getHasStreamingMessage(dialogId?: string | null): boolean {
    if (dialogId === null) return false;
    return !!getMessageSession(dialogId).streamingMessageId;
  }

  // ===== Wave17: canonical handoff transient guard =====
  // A finished transient stays in Redux while waiting for its canonical row.
  // Until the canonical row is confirmed (or the guard expires), a lagging
  // initMsgs snapshot must not be allowed to replace the local bucket.

  function protectTransientForCanonicalHandoff(
    dialogId: string | null | undefined,
    messageId: string,
    ttlMs: number
  ): void {
    const safeTtlMs =
      typeof ttlMs === "number" && Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 0;
    patchMessageSession(dialogId, { canonicalHandoffTransient: {
      id: messageId, expiresAt: Date.now() + safeTtlMs,
    } });
  }

  function releaseTransientCanonicalHandoff(
    dialogId: string | null | undefined,
    messageId?: string
  ): void {
    const session = ensureMessageSession(dialogId);
    const current = session.canonicalHandoffTransient;
    if (!current) return;
    // Guard release is id-scoped: a stale late reconciler must not clear the
    // protection of a newer overlapping handoff.
    if (messageId !== undefined && current.id !== messageId) return;
    patchMessageSession(dialogId, { canonicalHandoffTransient: null });
  }

  function getCanonicalHandoffTransientId(
    dialogId?: string | null
  ): string | null {
    if (dialogId === null) return null;
    const guard = getMessageSession(dialogId).canonicalHandoffTransient;
    if (!guard) return null;
    if (Date.now() >= guard.expiresAt) return null;
    return guard.id;
  }

  // ===== getters / select* wrappers (ignore Redux state) =====

  function getFirstStreamProcessed(dialogId?: string | null): boolean {
    return getMessageSession(dialogId).firstStreamProcessed;
  }
  function getIsLoadingInitial(dialogId?: string | null): boolean {
    return getMessageSession(dialogId).isLoadingInitial;
  }
  function getIsLoadingOlder(dialogId?: string | null): boolean {
    return getMessageSession(dialogId).isLoadingOlder;
  }
  function getHasMoreOlder(dialogId?: string | null): boolean {
    return getMessageSession(dialogId).hasMoreOlder;
  }
  function getMessageSessionError(
    dialogId?: string | null
  ): Error | null {
    return getMessageSession(dialogId).error;
  }
  function getLastStreamTimestamp(dialogId?: string | null): number {
    return getMessageSession(dialogId).lastStreamTimestamp;
  }

  function getLastAbortTimestamp(dialogId?: string | null): number {
    return getMessageSession(dialogId).lastAbortTimestamp;
  }
  function getMessagesLoadingState(dialogId?: string | null) {
    const session = getMessageSession(dialogId);
    return {
      isLoadingInitial: session.isLoadingInitial,
      isLoadingOlder: session.isLoadingOlder,
      olderLoadError: session.olderLoadError,
      hasMoreOlder: session.hasMoreOlder,
      error: session.error,
    };
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot(): number {
    return version;
  }

  function markForegroundTurnSettledVisible(
    dialogId?: string | null
  ): void {
    const session = ensureMessageSession(dialogId);
    if (session.foregroundTurnSettledVisible) return;
    patchMessageSession(dialogId, { foregroundTurnSettledVisible: true });
  }

  function clearForegroundTurnSettledVisible(
    dialogId?: string | null
  ): void {
    const session = ensureMessageSession(dialogId);
    if (!session.foregroundTurnSettledVisible) return;
    patchMessageSession(dialogId, { foregroundTurnSettledVisible: false });
  }

  function getForegroundTurnSettledVisible(
    dialogId?: string | null
  ): boolean {
    if (dialogId === null) return false;
    return getMessageSession(dialogId).foregroundTurnSettledVisible;
  }

  /** React 读取路径（useSyncExternalStore），与 useHasStreamingMessage 同形。 */
  return {
    batch,
    setActiveMessageDialogId,
    getActiveMessageDialogId,
    ensureMessageSession,
    getMessageSession,
    patchMessageSession,
    resetMessageSession,
    deleteMessageSession,
    resetAllMessageSessions,
    markMessageStreamActivity,
    markMessageSessionAbort,
    setStreamingMessageId,
    getStreamingMessageId,
    getHasStreamingMessage,
    protectTransientForCanonicalHandoff,
    releaseTransientCanonicalHandoff,
    getCanonicalHandoffTransientId,
    getFirstStreamProcessed,
    getIsLoadingInitial,
    getIsLoadingOlder,
    getHasMoreOlder,
    getMessageSessionError,
    getLastStreamTimestamp,
    getLastAbortTimestamp,
    getMessagesLoadingState,
    subscribe,
    getSnapshot,
    markForegroundTurnSettledVisible,
    clearForegroundTurnSettledVisible,
    getForegroundTurnSettledVisible,
  };
}

export const legacyMessageSession = createMessageSessionStore();
