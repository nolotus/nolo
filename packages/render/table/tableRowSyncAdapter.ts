/**
 * Table Row Offline Sync Adapter (Phase 1D: C2 / C3 / C4).
 *
 * Thin domain adapter reusing `createProtectedRecordSync` from
 * `database/actions/protectedRecordSync.ts` — ZERO duplicated outbox,
 * lock manager, or conflict state machine.
 */
import { rowKey } from "database/keys";
import {
  createProtectedRecordSync,
  type ProtectedRecordSync,
  type ProtectedSyncDb,
  type ProtectedSyncLock,
  type ProtectedSyncOutboxEntry,
  type ProtectedSyncState,
  type WithNextMutationResult,
} from "database/actions/protectedRecordSync";
import type { JsonValue, ProtectedRecord } from "database/protectedRecordProtocol";

export type TableRowUiSyncStatus =
  | "saved_local"
  | "pending_sync"
  | "synced"
  | "sync_failed"
  | "conflict";

export interface TableRowSyncAdapterDeps {
  db: ProtectedSyncDb;
  lock?: ProtectedSyncLock;
  sendLock?: ProtectedSyncLock;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface TableRowSyncTarget {
  actorId: string;
  tenantId: string;
  tableId: string;
  rowId: string;
}

export interface SaveTableRowDraftInput extends TableRowSyncTarget {
  authorityServer: string;
  authorityEpoch: string;
  baseRevision: string | null;
  mutationId: string;
  draftRow: ProtectedRecord;
  changes: ProtectedRecord;
}

export interface FlushTableRowOutboxInput extends TableRowSyncTarget {
  authToken: string;
}

export function deriveTableRowSyncStatus(state: ProtectedSyncState): TableRowUiSyncStatus {
  if (state.blocked) {
    if (
      state.blocked.reason === "REVISION_CONFLICT" ||
      state.blocked.reason === "CONFLICT" ||
      state.remoteCandidate !== null
    ) {
      return "conflict";
    }
    return "sync_failed";
  }
  if (state.outbox.length > 0) {
    return "pending_sync";
  }
  if (state.workingCopy !== null && state.lastAck === null) {
    return "saved_local";
  }
  return "synced";
}

export function createTableRowSyncAdapter(deps: TableRowSyncAdapterDeps) {
  const sync: ProtectedRecordSync = createProtectedRecordSync({
    db: deps.db,
    lock: deps.lock,
    sendLock: deps.sendLock,
  });
  const fetchImpl = deps.fetchImpl ?? fetch;

  const targetKey = (t: TableRowSyncTarget) => rowKey.single(t.tenantId, t.tableId, t.rowId);

  const saveDraft = (input: SaveTableRowDraftInput): Promise<ProtectedSyncState> =>
    sync.saveLocalDraft({
      actorId: input.actorId,
      dbKey: targetKey(input),
      authorityServer: input.authorityServer,
      authorityEpoch: input.authorityEpoch,
      baseRevision: input.baseRevision,
      mutationId: input.mutationId,
      operation: "patch",
      payload: input.changes,
      data: input.draftRow,
    });

  const readState = (target: TableRowSyncTarget): Promise<ProtectedSyncState> =>
    sync.readState({ actorId: target.actorId, dbKey: targetKey(target) });

  const acceptRemote = (
    target: TableRowSyncTarget,
    remote: { revision: string; record: JsonValue },
  ) =>
    sync.acceptRemote({
      actorId: target.actorId,
      dbKey: targetKey(target),
      revision: remote.revision,
      record: remote.record,
    });

  const flushNext = (input: FlushTableRowOutboxInput): Promise<WithNextMutationResult> => {
    const dbKey = targetKey(input);
    return sync.withNextMutation(
      { actorId: input.actorId, dbKey },
      async (entry: ProtectedSyncOutboxEntry) => {
        const rawOrigin =
          typeof entry.authorityServer === "string"
            ? entry.authorityServer.trim().replace(/\/+$/, "")
            : "";
        let validOrigin = false;
        try {
          const parsedOrigin = new URL(rawOrigin);
          validOrigin =
            (parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:") &&
            parsedOrigin.hostname.length > 0;
        } catch {
          validOrigin = false;
        }
        const origin = rawOrigin;
        if (!validOrigin || !entry.baseRevision || !entry.authorityEpoch || !entry.payload) {
          return {
            outcome: "blocked",
            reason: "INVALID_REQUEST",
            detail: "Missing or invalid authorityServer, baseRevision, authorityEpoch, or patch payload.",
          };
        }
        let response: Response;
        try {
          response = await fetchImpl(`${origin}/api/table/update-row`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${input.authToken}`,
              "If-Match": `"${entry.baseRevision}"`,
            },
            body: JSON.stringify({
              tenantId: input.tenantId,
              tableId: input.tableId,
              rowId: input.rowId,
              dbKey,
              changes: entry.payload,
              mutationId: entry.mutationId,
              expectedRevision: entry.baseRevision,
              authorityServer: entry.authorityServer,
              authorityEpoch: entry.authorityEpoch,
            }),
          });
        } catch (err) {
          return {
            outcome: "pending",
            reason: "NETWORK_ERROR",
            detail: (err as Error)?.message ?? "Network unreachable",
          };
        }

        const body = (await response.json().catch(() => null)) as Record<string, any> | null;
        if (response.ok && body?.protectedAck?.revision && body?.protectedAck?.record) {
          return {
            outcome: "acked",
            revision: String(body.protectedAck.revision),
            record: body.protectedAck.record as JsonValue,
          };
        }
        if (response.status === 412 || body?.code === "REVISION_CONFLICT") {
          return {
            outcome: "conflict",
            reason: "REVISION_CONFLICT",
            detail: typeof body?.error === "string" ? body.error : "Row revision conflict",
          };
        }
        if (response.status === 503 || response.status >= 500) {
          return {
            outcome: "pending",
            reason: typeof body?.code === "string" ? body.code : "PROTOCOL_UNAVAILABLE",
            detail: typeof body?.error === "string" ? body.error : `HTTP ${response.status}`,
          };
        }
        return {
          outcome: "blocked",
          reason: typeof body?.code === "string" ? body.code : `HTTP_${response.status}`,
          detail: typeof body?.error === "string" ? body.error : `HTTP ${response.status}`,
        };
      },
    );
  };

  return {
    sync,
    saveDraft,
    readState,
    acceptRemote,
    flushNext,
    deriveStatus: deriveTableRowSyncStatus,
  };
}
