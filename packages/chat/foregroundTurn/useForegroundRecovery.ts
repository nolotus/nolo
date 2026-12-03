import { useSyncExternalStore } from "react";
import { getForegroundExecutionClientState, subscribeForegroundExecutions } from "ai/agent/foregroundExecutionClientState";
import { foregroundRecoveryStore } from "./recoveryStore";

export function useForegroundRecovery(dialogKey?: string | null) {
  const store = foregroundRecoveryStore(dialogKey);
  return useSyncExternalStore(store.listen, store.get, store.get);
}

export function useForegroundExecutionId(dialogId: string) {
  const snapshot = () => getForegroundExecutionClientState(dialogId)?.executionId;
  return useSyncExternalStore(subscribeForegroundExecutions, snapshot, snapshot);
}
