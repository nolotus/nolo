// Legacy imperative API plus React and Redux-state compatibility readers.
import { useMemo, useSyncExternalStore } from "react";
import { legacyMessageSession } from "./messageSessionCore";
import { getMessageStore, useMessageStore } from "./storeMessage";
export { GLOBAL_MESSAGE_DIALOG_ID, type MessageSessionState } from "./messageSessionCore";

export const {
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
} = legacyMessageSession;

export const sessionForState = (state: unknown) => getMessageStore(state)?.session ?? legacyMessageSession;

/** @deprecated Prefer getters/hooks; kept for non-React call sites. */
export const selectFirstStreamProcessed = (
  state: unknown,
  dialogId?: string | null
) => sessionForState(state).getFirstStreamProcessed(dialogId);
export const selectIsLoadingInitial = (
  state: unknown,
  dialogId?: string | null
) => sessionForState(state).getIsLoadingInitial(dialogId);
export const selectIsLoadingOlder = (state: unknown, dialogId?: string | null) => sessionForState(state).getIsLoadingOlder(dialogId);
export const selectHasMoreOlder = (state: unknown, dialogId?: string | null) => sessionForState(state).getHasMoreOlder(dialogId);
export const selectMessageError = (state: unknown, dialogId?: string | null) => sessionForState(state).getMessageSessionError(dialogId);
export const selectLastStreamTimestamp = (
  state: unknown,
  dialogId?: string | null
) => sessionForState(state).getLastStreamTimestamp(dialogId);
export const selectMessagesLoadingState = (
  state: unknown,
  dialogId?: string | null
) => sessionForState(state).getMessagesLoadingState(dialogId);


export const selectHasStreamingMessage = (state: unknown, dialogId?: string | null) =>
  sessionForState(state).getHasStreamingMessage(dialogId);
export const selectCurrentDialogId = (state?: unknown) => sessionForState(state).getActiveMessageDialogId();

function useSessionValue<T>(read: (session: typeof legacyMessageSession) => T): T {
  const session = useMessageStore()?.session ?? legacyMessageSession;
  const snapshot = () => read(session);
  return useSyncExternalStore(session.subscribe, snapshot, snapshot);
}

export const useCurrentMessageDialogId = () => useSessionValue(session => session.getActiveMessageDialogId());
export const useFirstStreamProcessed = (id?: string | null) => useSessionValue(s => id == null ? false : s.getFirstStreamProcessed(id));
export const useIsLoadingInitial = (id?: string | null) => useSessionValue(s => id == null ? false : s.getIsLoadingInitial(id));
export const useIsLoadingOlder = (id?: string | null) => useSessionValue(s => id == null ? false : s.getIsLoadingOlder(id));
export const useHasMoreOlder = (id?: string | null) => useSessionValue(s => id == null ? true : s.getHasMoreOlder(id));
/** Independent of cache/bootstrap loading: a local-first init can still be pending remotely. */
export const useInitialHistoryRead = (id?: string | null) =>
  useSessionValue(s => id == null ? undefined : s.getMessageSession(id).initialHistoryRead);
export const useMessageSessionError = (id?: string | null) => useSessionValue(s => id == null ? null : s.getMessageSessionError(id));
export const useLastStreamTimestamp = (id?: string | null) => useSessionValue(s => id == null ? 0 : s.getLastStreamTimestamp(id));
export const useLastAbortTimestamp = (id?: string | null) => useSessionValue(s => id == null ? 0 : s.getLastAbortTimestamp(id));
export const useHasStreamingMessage = (id?: string | null) => useSessionValue(s => s.getHasStreamingMessage(id));
export const useForegroundTurnSettledVisible = (id?: string | null) => useSessionValue(s => s.getForegroundTurnSettledVisible(id));
const emptyLoadingState = Object.freeze({ isLoadingInitial: false, isLoadingOlder: false, hasMoreOlder: true, error: null, olderLoadError: null });
export function useMessagesLoadingState(id?: string | null) {
  const isLoadingInitial = useIsLoadingInitial(id);
  const isLoadingOlder = useIsLoadingOlder(id);
  const hasMoreOlder = useHasMoreOlder(id);
  const error = useMessageSessionError(id);
  const olderLoadError = useSessionValue(s => id == null ? null : s.getMessageSession(id).olderLoadError);
  return useMemo(() => id == null ? emptyLoadingState : { isLoadingInitial, isLoadingOlder, hasMoreOlder, error, olderLoadError },
    [id, isLoadingInitial, isLoadingOlder, hasMoreOlder, error, olderLoadError]);
}

export const resetMessageSessionStoreForTests = () => resetAllMessageSessions();
