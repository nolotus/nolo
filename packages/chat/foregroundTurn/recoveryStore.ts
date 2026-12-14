import { atom, type ReadableAtom, type WritableAtom } from "nanostores";
import {
  clearForegroundExecutionClientState,
  getForegroundExecutionClientState,
  observeForegroundExecutionPayload,
} from "ai/agent/foregroundExecutionClientState";
import type { InitialHistoryRead } from "../messages/messageSessionCore";
import { observeForegroundTurnRecoveryWithRetry } from "./foregroundTurnRecoveryObserver";
import { stopForegroundTurnOnServer } from "./stopForegroundTurnOnServer";

type Phase = "idle" | "recovering" | "running" | "unknown" | "failed";
export type RecoveryState = {
  phase: Phase;
  executionId?: string;
  observedAt?: number;
  hint: string;
};
const hints: Record<Phase, string> = {
  idle: "",
  recovering: "正在同步回复…",
  running: "正在生成回复…",
  unknown: "连接中断，回复状态未知",
  failed: "服务端报告本轮未能完成",
};
const idle: RecoveryState = { phase: "idle", hint: "" };
const empty = atom(idle);
export const MAX_RECOVERY_DIALOGS = 256;
const dialogs = new Map<string, { state: WritableAtom<RecoveryState>; owner?: AbortController }>();

const evictRecoveryDialogIfNeeded = () => {
  while (dialogs.size >= MAX_RECOVERY_DIALOGS) {
    let evicted = false;
    // Tier 1: evict the oldest idle, unowned, unsubscribed entry first.
    for (const [candidateKey, candidate] of dialogs) {
      if (!candidate.owner && candidate.state.lc === 0 && candidate.state.get().phase === "idle") {
        dialogs.delete(candidateKey);
        evicted = true;
        break;
      }
    }
    if (evicted) continue;
    // Tier 2: evict the oldest unowned, unsubscribed entry (even if in a non-idle terminal phase).
    // Never evict an entry with an active owner AbortController or active atom subscribers (lc > 0).
    for (const [candidateKey, candidate] of dialogs) {
      if (!candidate.owner && candidate.state.lc === 0) {
        dialogs.delete(candidateKey);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }
};

const entry = (key: string) => {
  let dialog = dialogs.get(key);
  if (dialog) {
    dialogs.delete(key);
    dialogs.set(key, dialog);
    return dialog;
  }
  evictRecoveryDialogIfNeeded();
  dialog = { state: atom(idle) };
  dialogs.set(key, dialog);
  return dialog;
};

export const __getRecoveryDialogCountForTest = (): number => dialogs.size;

export const foregroundRecoveryStore = (key?: string | null): ReadableAtom<RecoveryState> =>
  key ? entry(key).state : empty;

type History = { read?: InitialHistoryRead; replyMaybePending: boolean; latestUserMessageId?: string };
type Observe = typeof observeForegroundTurnRecoveryWithRetry;

export function startForegroundRecovery(args: {
  dialogKey: string;
  dialogId: string;
  origin: string;
  token: string;
  reread: () => void;
  observe?: Observe;
  now?: () => number;
}) {
  const { dialogKey, dialogId, origin, token } = args;
  const dialog = entry(dialogKey);
  dialog.owner?.abort();
  const owner = new AbortController();
  dialog.owner = owner;
  let attach: AbortController | undefined;
  let exhausted = false;
  let waitingForRead = false;
  let lastRead: InitialHistoryRead | undefined;
  let history: History = { replyMaybePending: false };
  let terminalPhase: Phase | undefined;
  // Retain the previous identity across reconnect: the channel can replay
  // its latest event, even if it belongs to the previous user message.
  let previousExecutionId: string | undefined;
  let observedAt: number | undefined;
  let executionId = getForegroundExecutionClientState(dialogId)?.executionId;
  const current = () => dialog.owner === owner && !owner.signal.aborted;
  const publish = (phase: Phase) => {
    if (current()) dialog.state.set({ phase, executionId, observedAt, hint: hints[phase] });
  };
  const reconcile = () => {
    waitingForRead = true;
    lastRead = history.read;
    args.reread();
  };
  const applyHistory = () => {
    if (waitingForRead || history.read?.status !== "settled") return;
    if (!history.read.authoritativeOk) { publish("unknown"); return; }
    if (terminalPhase || (!history.replyMaybePending && (!executionId || exhausted))) {
      attach?.abort();
      attach = undefined;
      if (executionId && exhausted) {
        previousExecutionId = executionId;
        clearForegroundExecutionClientState(dialogId, executionId);
      }
      executionId = undefined;
      publish(terminalPhase ?? "idle");
    } else if (exhausted) {
      publish("unknown");
    }
  };
  owner.signal.addEventListener("abort", () => attach?.abort(), { once: true });
  if (executionId) publish("recovering");
  const connect = () => {
    if (!current() || attach) return;
    if (history.read?.status !== "settled" || history.read.authoritativeOk) publish("recovering");
    const connection = new AbortController();
    attach = connection;
    const valid = () => current() && !connection.signal.aborted;
    const settleUnknown = () => {
      if (!valid()) return;
      exhausted = true;
      publish("unknown");
      reconcile();
    };
    void (args.observe ?? observeForegroundTurnRecoveryWithRetry)({
      controller: connection, origin, token, dialogId,
      acceptLifecycle: (event) => event.dialogId === dialogId && typeof event.executionId === "string" &&
        event.executionId !== previousExecutionId &&
        (event.type !== "foreground_turn_terminal" || !executionId || event.executionId === executionId),
      callbacks: {
        onForegroundEvent: (event) => {
          if (!valid() || event.dialogId !== dialogId) return;
          if (event.type === "foreground_turn_status" && event.status === "running" && typeof event.executionId === "string") {
            executionId = event.executionId;
            observedAt = (args.now ?? Date.now)();
            observeForegroundExecutionPayload(event);
          } else if (event.type === "foreground_turn_terminal" && typeof event.executionId === "string") {
            previousExecutionId = event.executionId;
            observeForegroundExecutionPayload(event);
            executionId = undefined;
            observedAt = (args.now ?? Date.now)();
            terminalPhase = event.status === "failed" ? "failed" : "idle";
          }
        },
        onLifecycle: () => {},
        onRunning: () => {
          if (valid()) publish(history.read?.status === "settled" && !history.read.authoritativeOk ? "unknown" : "running");
        },
        onTerminal: () => {
          if (!valid()) return;
          publish(terminalPhase === "failed" ? "failed" : "recovering");
          reconcile();
        },
        onRetryScheduled: () => { if (valid()) reconcile(); },
        onAuthError: settleUnknown,
        onDropped: settleUnknown,
        onExhausted: settleUnknown,
      },
    })
      .catch(settleUnknown)
      .finally(() => {
        if (attach === connection) attach = undefined;
      });
  };
  return {
    updateHistory(next: History) {
      if (!current()) return;
      const cachedExecution = getForegroundExecutionClientState(dialogId)?.executionId;
      const newExecution = cachedExecution && cachedExecution !== executionId && cachedExecution !== previousExecutionId;
      const newUserMessage = next.replyMaybePending && next.latestUserMessageId &&
        history.latestUserMessageId && next.latestUserMessageId !== history.latestUserMessageId;
      history = next;
      if ((terminalPhase || exhausted) && (newUserMessage || newExecution)) {
        attach?.abort();
        attach = undefined;
        if (executionId) {
          previousExecutionId = executionId;
          clearForegroundExecutionClientState(dialogId, executionId);
        }
        executionId = newExecution ? cachedExecution : undefined;
        terminalPhase = undefined;
        exhausted = false;
        waitingForRead = false;
        observedAt = undefined;
        publish("recovering");
      }
      if (!terminalPhase && cachedExecution !== previousExecutionId) executionId ??= cachedExecution;
      if (waitingForRead && next.read && next.read !== lastRead && next.read.status === "settled") waitingForRead = false;
      applyHistory();
      if ((next.replyMaybePending || executionId) && !terminalPhase && !exhausted) connect();
      else if (!next.read && !waitingForRead) publish("idle");
    },
    refresh() { if (current()) reconcile(); },
    retry() {
      if (!current()) return;
      attach?.abort();
      attach = undefined;
      exhausted = false;
      terminalPhase = undefined;
      publish("recovering");
      reconcile();
      if (history.replyMaybePending || executionId) connect();
    },
    dispose() {
      if (dialog.owner !== owner) return;
      owner.abort();
      dialog.owner = undefined;
      dialog.state.set(idle);
      if (dialogs.size > MAX_RECOVERY_DIALOGS && dialog.state.lc === 0) {
        dialogs.delete(dialogKey);
      }
    },
  };
}

export async function stopObservedForegroundTurn(args: {
  server: string;
  token: string;
  dialogId: string;
  executionId: string;
  fetchImpl?: typeof fetch;
}) {
  if (!args.executionId || getForegroundExecutionClientState(args.dialogId)?.executionId !== args.executionId) {
    return { ok: false, code: "STALE_EXECUTION_ID" };
  }
  return stopForegroundTurnOnServer({ ...args, requireExecutionId: true });
}

/** Only the transition back into active starts another recovery generation. */
export function foregroundAppStateListener(initial: string | null, onResume: () => void, onSuspend: () => void) {
  let state = initial;
  return (next: string) => {
    if (next === "active" && (state === "background" || state === "inactive")) onResume();
    if (state === "active" && (next === "background" || next === "inactive")) onSuspend();
    state = next;
  };
}
