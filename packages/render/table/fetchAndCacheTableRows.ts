import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";
import { isAbortError } from "core/abortError";
import { DataType } from "create/types";
import { rowKey } from "database/keys";
import { protectedSyncStateKey, type ProtectedSyncState } from "database/actions/protectedRecordSync";
import { getIsDesktopApp } from "app/utils/env";

/**
 * 服务器批量行读取上限，与 database/actions/common.ts 的 SERVER_TIMEOUT（5s）对齐。
 * 没有上限时，无响应的服务器会把表格加载拖到网关超时（实测 us.nolo.chat ~61s 才
 * 回 502），页面表现为长时间“加载中”；2026-09-17 排查记录见
 * docs/incidents/2026-09-17-table-page-focus-context-dispatch-crash.md §7。
 */
const TABLE_ROWS_FETCH_TIMEOUT_MS = 5000;

const getRowTimestamp = (row: any): number => {
  if (!row || typeof row !== "object") return 0;
  return (
    asOptionalPositiveFiniteNumber(Date.parse(row.updatedAt ?? "")) ??
    asOptionalPositiveFiniteNumber(Date.parse(row.createdAt ?? "")) ??
    0
  );
};

const shouldReplaceMergedRow = (nextRow: any, currentRow: any): boolean => {
  const nextTs = getRowTimestamp(nextRow);
  const currentTs = getRowTimestamp(currentRow);
  if (nextTs !== currentTs) return nextTs > currentTs;
  return Boolean(nextRow?.deletedAt) && !currentRow?.deletedAt;
};

const mergeTableRows = (...rowLists: any[][]): any[] => {
  const merged = new Map<string, any>();

  for (const rowList of rowLists) {
    for (const row of rowList) {
      const dbKey = row?.dbKey;
      if (!dbKey) continue;
      const existing = merged.get(dbKey);
      if (!existing || shouldReplaceMergedRow(row, existing)) {
        merged.set(dbKey, row);
      }
    }
  }

  return Array.from(merged.values());
};

const TABLE_SYNC_ENVELOPE = "table-sync-v1";
const MAX_TABLE_SYNC_PAGES = 100;

interface TableRowsSnapshot {
  rows: any[];
  deletedRows: any[];
  tableMeta: any | null;
  /** True when pagination traversal reached the last page (NOT a point-in-time snapshot proof). */
  complete: boolean;
  /** True ONLY when the server explicitly proves a consistent single-snapshot view. */
  snapshotConsistent?: boolean;
}

const getLatestTableMeta = (snapshots: TableRowsSnapshot[]): any | null => {
  let latestMeta: any | null = null;
  for (const snapshot of snapshots) {
    const tableMeta = snapshot.tableMeta;
    if (!tableMeta || typeof tableMeta !== "object") continue;
    if (!latestMeta || shouldReplaceMergedRow(tableMeta, latestMeta)) {
      latestMeta = tableMeta;
    }
  }
  return latestMeta;
};

const loadLocalTableRows = async (
  db: any,
  tenantId: string,
  tableId: string
): Promise<any[]> => {
  if (!db || typeof db.iterator !== "function") {
    return [];
  }

  const rows: any[] = [];
  const { gte, lte } = rowKey.range(tenantId, tableId);

  try {
    for await (const [, value] of db.iterator({ gte, lte })) {
      if (value?.type === DataType.TABLE_ROW) {
        rows.push(value);
      }
    }
  } catch {
    return [];
  }

  return rows;
};

const fetchTableRowsPage = async (
  server: string,
  tenantId: string,
  tableId: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  cursor: string | undefined,
  externalSignal?: AbortSignal
): Promise<TableRowsSnapshot & { nextCursor?: string }> => {
  if (externalSignal?.aborted) {
    throw new Error(`加载表 ${tableId} 行已取消`);
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TABLE_ROWS_FETCH_TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${server}/rpc/listTableRows`, {
      method: "POST",
      headers,
      credentials: "include",
      body: JSON.stringify({
        tenantId,
        tableId,
        includeDeleted: true,
        envelope: TABLE_SYNC_ENVELOPE,
        ...(cursor ? { cursor } : {}),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      let msg = `加载表 ${tableId} 行失败（${res.status}）`;
      try {
        const err = await res.json();
        if (err && typeof err.message === "string") {
          msg = err.message;
        }
      } catch {
        // ignore
      }
      throw new Error(msg);
    }

    const data = await res.json();
    if (Array.isArray(data)) {
      return {
        rows: data,
        deletedRows: [],
        tableMeta: null,
        complete: false,
      };
    }
    if (!data || typeof data !== "object" || !Array.isArray(data.rows)) {
      throw new Error("服务器返回格式错误：预期为数组");
    }
    const nextCursor =
      typeof data.nextCursor === "string" && data.nextCursor.length > 0
        ? data.nextCursor
        : undefined;
    return {
      rows: data.rows,
      deletedRows: Array.isArray(data.deletedRows) ? data.deletedRows : [],
      tableMeta: data.tableMeta ?? null,
      complete: data.complete === true && !nextCursor,
      snapshotConsistent: data.snapshotConsistent === true && !nextCursor,
      ...(nextCursor ? { nextCursor } : {}),
    };
  } catch (err) {
    if (isAbortError(err)) {
      if (externalSignal?.aborted && !timedOut) {
        throw new Error(`加载表 ${tableId} 行已取消`);
      }
      throw new Error(
        `加载表 ${tableId} 行超时：${server} 在 ${TABLE_ROWS_FETCH_TIMEOUT_MS / 1000}s 内无响应`
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
};

const fetchTableRowsFromServer = async (
  server: string,
  tenantId: string,
  tableId: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  externalSignal?: AbortSignal
): Promise<TableRowsSnapshot> => {
  const expectedPrefix = rowKey.single(tenantId, tableId, "");
  const allRows: any[] = [];
  const allDeletedRows: any[] = [];
  const seenCursors = new Set<string>();
  let latestTableMeta: any | null = null;
  let cursor: string | undefined;

  for (let page = 0; page < MAX_TABLE_SYNC_PAGES; page++) {
    const pageResult = await fetchTableRowsPage(
      server,
      tenantId,
      tableId,
      headers,
      fetchImpl,
      cursor,
      externalSignal
    );

    allRows.push(...pageResult.rows);
    allDeletedRows.push(...pageResult.deletedRows);
    if (pageResult.tableMeta) {
      latestTableMeta = pageResult.tableMeta;
    }

    if (pageResult.complete || !pageResult.nextCursor) {
      return {
        rows: allRows,
        deletedRows: allDeletedRows,
        tableMeta: latestTableMeta,
        complete: pageResult.complete && !pageResult.nextCursor,
        // Multi-page traversal without explicit server snapshot token is NEVER a consistent point-in-time snapshot (C1).
        snapshotConsistent: page === 0 && pageResult.snapshotConsistent === true && !pageResult.nextCursor,
      };
    }

    const nextCursor = pageResult.nextCursor;
    if (
      !nextCursor.startsWith(expectedPrefix) ||
      nextCursor.length <= expectedPrefix.length ||
      seenCursors.has(nextCursor) ||
      (cursor !== undefined && nextCursor <= cursor)
    ) {
      throw new Error(`加载表 ${tableId} 行分页游标异常：游标越界或未前进`);
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  // Reached page cap without server reporting complete: return partial snapshot
  // with complete=false so local rows are never pruned.
  return {
    rows: allRows,
    deletedRows: allDeletedRows,
    tableMeta: latestTableMeta,
    complete: false,
  };
};

async function hasPendingRowSyncState(db: any, actorId: string | undefined, rowDbKey: string): Promise<boolean> {
  if (!db || typeof db.get !== "function" || !actorId) return false;
  try {
    const state = (await db.get(protectedSyncStateKey(actorId, rowDbKey))) as ProtectedSyncState | null;
    if (!state || typeof state !== "object") return false;
    return (Array.isArray(state.outbox) && state.outbox.length > 0) || state.workingCopy !== null;
  } catch {
    return false;
  }
}

export const cacheMergedTableRows = async (db: any, mergedRows: any[], actorId?: string) => {
  if (!db) return;

  await Promise.all(
    mergedRows.map(async (mergedRow: any) => {
      if (!mergedRow?.dbKey) return;
      try {
        if (await hasPendingRowSyncState(db, actorId, mergedRow.dbKey)) {
          // Never overwrite a row that has an unsynced local draft / pending outbox entry (C1).
          return;
        }
        const localRow = await db.get(mergedRow.dbKey).catch(() => null);
        if (!localRow) {
          await db.put(mergedRow.dbKey, mergedRow);
          return;
        }

        const serverTs = new Date(
          mergedRow.updatedAt ?? mergedRow.createdAt ?? 0
        ).getTime();
        const localTs = new Date(
          localRow.updatedAt ?? localRow.createdAt ?? 0
        ).getTime();
        const shouldOverwrite =
          serverTs > localTs ||
          (serverTs === localTs &&
            Boolean(mergedRow.deletedAt) &&
            !Boolean(localRow.deletedAt));

        if (shouldOverwrite) {
          await db.put(mergedRow.dbKey, mergedRow);
        }
      } catch {
        // Ignore local cache errors.
      }
    })
  );
};

const clearStaleLocalRows = async (
  db: any,
  localRows: any[],
  authoritativeRows: any[],
  actorId?: string
) => {
  if (!db || typeof db.del !== "function") return;

  const authoritativeKeys = new Set(
    authoritativeRows
      .map((row) => row?.dbKey)
      .filter((dbKey): dbKey is string => typeof dbKey === "string" && dbKey.length > 0)
  );

  await Promise.all(
    localRows.map(async (row) => {
      const dbKey = row?.dbKey;
      if (typeof dbKey !== "string" || authoritativeKeys.has(dbKey)) return;
      if (await hasPendingRowSyncState(db, actorId, dbKey)) return;
      try {
        await db.del(dbKey);
      } catch {
        // Ignore local cache cleanup errors.
      }
    })
  );
};

const keepRemoteRowForPartialMerge = (
  row: any,
  localRowsByKey: Map<string, any>
): boolean => {
  const dbKey = row?.dbKey;
  if (typeof dbKey !== "string" || !dbKey) return false;
  const localRow = localRowsByKey.get(dbKey);
  if (!localRow) return true;

  const remoteDeleted = Boolean(row?.deletedAt);
  const localDeleted = Boolean(localRow?.deletedAt);
  return remoteDeleted === localDeleted;
};

export const fetchAndCacheTableRows = async ({
  db,
  tenantId,
  tableId,
  token,
  remoteServers = [],
  fetchImpl = fetch,
  signal,
}: {
  db: any;
  tenantId: string;
  tableId: string;
  token?: string | null;
  remoteServers?: string[];
  /** 测试注入缝，语义对齐 fetchWithTransientReadRetry 的 options.fetchImpl。 */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<any[]> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (typeof token === "string" && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  // 架构减法：Web 纯网页模式只向当前主服务读取，不再向全部 remoteServers 盲目扇出并发
  const isWebBrowser = typeof window !== "undefined" && !getIsDesktopApp();
  const serversToQuery = isWebBrowser && remoteServers.length > 0
    ? [remoteServers[0]]
    : remoteServers;

  const localRows = await loadLocalTableRows(db, tenantId, tableId);
  const remoteResults = await Promise.allSettled(
    serversToQuery.map((server) =>
      fetchTableRowsFromServer(server, tenantId, tableId, headers, fetchImpl, signal)
    )
  );

  const fulfilledRemoteSnapshots = remoteResults
    .filter(
      (result): result is PromiseFulfilledResult<TableRowsSnapshot> =>
        result.status === "fulfilled"
    )
    .map((result) => result.value);

  if (fulfilledRemoteSnapshots.length === 0 && localRows.length === 0) {
    const firstFailure = remoteResults.find(
      (result): result is PromiseRejectedResult =>
        result.status === "rejected"
    );
    throw new Error(firstFailure?.reason?.message || "加载表行失败");
  }

  const allRemoteSnapshotsComplete =
    serversToQuery.length > 0 &&
    remoteResults.length === serversToQuery.length &&
    fulfilledRemoteSnapshots.length === serversToQuery.length &&
    fulfilledRemoteSnapshots.every((snapshot) => snapshot.complete);
  const localRowsByKey = new Map(
    localRows
      .filter((row) => typeof row?.dbKey === "string" && row.dbKey.length > 0)
      .map((row) => [row.dbKey, row])
  );
  const remoteRowLists = fulfilledRemoteSnapshots.map((snapshot) => {
    const snapshotRows = [...snapshot.rows, ...snapshot.deletedRows];
    return allRemoteSnapshotsComplete
      ? snapshotRows
      : snapshotRows.filter((row) => keepRemoteRowForPartialMerge(row, localRowsByKey));
  });
  const authoritativeRemoteRows = remoteRowLists.flat();
  const tableDeleted =
    allRemoteSnapshotsComplete &&
    Boolean(getLatestTableMeta(fulfilledRemoteSnapshots)?.deletedAt);

  const allRemoteSnapshotsConsistent =
    allRemoteSnapshotsComplete &&
    fulfilledRemoteSnapshots.every((snapshot) => snapshot.snapshotConsistent === true);

  // C1: Pagination completion is NOT a point-in-time snapshot proof.
  // Only prune absent local rows when the remote proved snapshot consistency AND the row has no pending local mutations.
  if (allRemoteSnapshotsConsistent) {
    await clearStaleLocalRows(db, localRows, authoritativeRemoteRows, tenantId);
  }

  const authoritativeRemoteKeys = allRemoteSnapshotsConsistent
    ? new Set(
        authoritativeRemoteRows
          .map((remoteRow) => remoteRow?.dbKey)
          .filter((dbKey): dbKey is string => typeof dbKey === "string" && dbKey.length > 0)
      )
    : null;

  const pendingProtectedKeys = new Set<string>();
  for (const row of localRows) {
    if (typeof row?.dbKey === "string" && (await hasPendingRowSyncState(db, tenantId, row.dbKey))) {
      pendingProtectedKeys.add(row.dbKey);
    }
  }

  const localRowsForMerge = authoritativeRemoteKeys
    ? localRows.filter(
        (row) =>
          typeof row?.dbKey === "string" &&
          (authoritativeRemoteKeys.has(row.dbKey) || pendingProtectedKeys.has(row.dbKey))
      )
    : localRows;

  // Never let remote snapshots overwrite a row with pending local workingCopy/outbox.
  const filteredRemoteRowLists = remoteRowLists.map((list) =>
    list.filter((row) => typeof row?.dbKey !== "string" || !pendingProtectedKeys.has(row.dbKey))
  );
  const mergedRows = mergeTableRows(localRowsForMerge, ...filteredRemoteRowLists);
  await cacheMergedTableRows(db, mergedRows, tenantId);

  return tableDeleted ? [] : mergedRows.filter((row) => !row?.deletedAt);
};
