import { withChatRequestTimeout } from "../messages/chatErrorFormat";
import { getForegroundExecutionClientState } from "ai/agent/foregroundExecutionClientState";

/**
 * Best-effort RPC to signal the server to stop a running foreground turn.
 * Does not throw and does not surface UI errors/toasts.
 *
 * executionId is sent whenever the client has observed the server-owned
 * execution identity. Older callers do not need to be rewritten: if they omit
 * executionId this helper resolves it from the shared client execution cache.
 */
export async function stopForegroundTurnOnServer(args: {
  server: string;
  token: string;
  dialogId: string;
  executionId?: string;
  /** Exact callers must never fall back to the dialog-wide legacy stop. */
  requireExecutionId?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status?: string; code?: string }> {
  try {
    const fetchFn = args.fetchImpl ?? fetch;
    const origin = String(args.server).replace(/\/+$/, "");
    const executionId =
      args.executionId ??
      (args.requireExecutionId ? undefined : getForegroundExecutionClientState(args.dialogId)?.executionId);

    if (!executionId && args.requireExecutionId) return { ok: false };

    return await withChatRequestTimeout(async signal => {
      const response = await fetchFn(`${origin}/api/agent/turns/control`, {
        signal,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${args.token}`,
        },
        body: JSON.stringify({
          action: "stop",
          dialogId: args.dialogId,
          ...(executionId ? { executionId } : {}),
        }),
      });

      if (response.status === 401 || response.status === 403) {
        return { ok: false, code: `HTTP ${response.status}` };
      }

      let data: any = null;
      try {
        data = await response.json();
      } catch {
        // A transport-level success/failure is still useful even without JSON.
      }

      if (!response.ok) {
        return {
          ok: false,
          status: data?.data?.status,
          code: data?.error?.code,
        };
      }

      return {
        ok: true,
        status: data?.data?.status,
        code: data?.data?.code,
      };
    }, args.timeoutMs);
  } catch (error) {
    return { ok: false, ...(error instanceof Error && error.name === "TimeoutError" ? { code: "TIMEOUT" } : {}) };
  }
}

/** These responses warrant a fresh read, not a claim that this client stopped the turn. */
export function stopNeedsReconciliation(result: Awaited<ReturnType<typeof stopForegroundTurnOnServer>>): boolean {
  return result.ok && ["not-active", "done", "failed", "cancelled", "orphaned"].includes(result.status ?? "");
}
