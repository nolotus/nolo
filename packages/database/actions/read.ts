import { googleSessionRequestToken, googleSessionServer, scopeGoogleSessionServers } from "core/googleSessionScope";
import { isPublicBuiltinPlatformAgentKey } from "core/builtinAgents";
// 文件路径: database/actions/read.ts

import type { DbDataAccessContext } from "../dbDataAccess";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { isAbortError } from "core/abortError";
import { getSessionGenerationForState } from "identity/sessionSource";
import { getDbEntityStore } from "../storeDbEntity";
import {
  fetchFromClientDb,
  fetchFromServer,
  isReadTimeoutError,
  logger,
} from "./common";
import { resolveAgentReadServers } from "./agentReadResolution";
import {
  hasDialogContinuityMetadata,
  planAuthorityReadServers,
  shouldReplaceLocalWithRemoteRecord,
  withDialogCacheWrite,
} from "./readResolution";
import { readRequestManager } from "./readRequestManager";
import { isTombstoneRecord, shouldReplaceWithNextRecord } from "../tombstones";
import { isDialogRecordKey } from "../dialogKey";
import { resolveRecordAuthority } from "../authority/recordAuthority";

// --- 辅助函数 ---

const normalizeReadRecord = (
  dbKey: string,
  data: any,
  options: { forCache?: boolean } = {},
): any => {
  if (!data || typeof data !== "object") return data;
  return options.forCache ? data : { ...data, dbKey };
};

const isRemoteDataNewer = shouldReplaceWithNextRecord;

const saveRemoteDataToClientDb = async (
  clientDb: any,
  dbKey: string,
  remoteData: any,
  serverOrigin?: string | null,
): Promise<void> => {
  if (!clientDb) return;
  try {
    await withDialogCacheWrite(dbKey, async () => {
      const normalizedRemoteData = normalizeReadRecord(dbKey, remoteData, {
        forCache: true,
      });
      const currentData = await fetchFromClientDb(clientDb, dbKey);
      if (
        !shouldReplaceLocalWithRemoteRecord({
          localData: currentData,
          remoteData: normalizedRemoteData,
          fromDetailRead: true,
          isRemoteNewer: isRemoteDataNewer,
        })
      ) {
        return;
      }
      await clientDb.put(
        dbKey,
        serverOrigin
          ? {
              ...normalizedRemoteData,
              serverOrigin,
            }
          : normalizedRemoteData,
      );
    });
  } catch {
    // Error ignored
  }
};

// A rejected response is neither a cache candidate nor evidence of absence.
const REJECTED_RECORD = Symbol("rejected read record");

// The compatibility read action may publish the same local hit before the
// remote read resolves. The store shallow-merges records, retaining their
// field references. Any other edit (including a target clear) wins this read.
const watchDialogEntity = (owner: NonNullable<ReturnType<typeof getDbEntityStore>>, dbKey: string, localRecord: any) => {
  let baseline = owner.getById(dbKey);
  let changed = false;
  const unsubscribe = owner.subscribeKey(dbKey, () => {
    const current = owner.getById(dbKey);
    if (!current || current.runtimeBinding !== localRecord.runtimeBinding ||
        !Object.keys(localRecord).every(key => Object.is(current[key], localRecord[key]))) {
      changed = true;
    }
    baseline = current;
  });
  return { isCurrent: () => !changed && owner.getById(dbKey) === baseline, unsubscribe };
};

const revalidateFromHomeInBackground = async (
  clientDb: any,
  dbKey: string,
  readServers: string[],
  fetchRecord: (server: string) => Promise<any>,
  localData: any,
  dialogScope?: {
    isCurrent: () => boolean;
    upsert: (record: any) => void;
    entity?: ReturnType<typeof watchDialogEntity>;
  },
): Promise<void> => {
  if (!clientDb) return;
  try {
    let validRemoteData: any = null;
    let serverOrigin: string | undefined;
    for (const server of readServers) {
      let result: any = null;
      try {
        result = await fetchRecord(server);
      } catch {
        continue;
      }
      if (result === REJECTED_RECORD) return;
      if (result && typeof result === "object") {
        validRemoteData = result;
        serverOrigin = server;
        break;
      }
    }

    if (validRemoteData) {
      // Even a synchronous remote hit must publish after the local result.
      if (dialogScope?.entity) await new Promise<void>(resolve => setTimeout(resolve, 0));
      await withDialogCacheWrite(dbKey, async () => {
        if (dialogScope && !dialogScope.isCurrent()) return;
        const currentData = dialogScope ? await fetchFromClientDb(clientDb, dbKey) : localData;
        if (dialogScope && !dialogScope.isCurrent()) return;
        if (!shouldReplaceLocalWithRemoteRecord({
          localData: currentData,
          remoteData: validRemoteData,
          fromDetailRead: true,
          isRemoteNewer: isRemoteDataNewer,
        })) return;
        const record = serverOrigin ? { ...validRemoteData, serverOrigin } : validRemoteData;
        await clientDb.put(dbKey, record);
        if (dialogScope?.isCurrent()) dialogScope.upsert(normalizeReadRecord(dbKey, record));
      });
    }
  } catch {
    // Background revalidation errors ignored
  } finally {
    dialogScope?.entity?.unsubscribe();
  }
};

// --- 主函数 ---

export const readAction = async (
  payload: {
    dbKey: string;
    signal?: AbortSignal;
    /** Validate raw records before cache writes or injecting the request key. */
    validateRecord?: (record: unknown, source: "local" | "remote") => boolean;
    preferredServerOrigin?: string | null;
    /** Record-level origin evidence only; user authority registry entries are hints. */
    authoritativeServerOrigin?: string | null;
  },
  thunkApi: DbDataAccessContext,
): Promise<any> => {
  const dbKey = payload.dbKey;
  const signal = payload.signal;
  const preferredServerOrigin = payload.preferredServerOrigin;

  if (!dbKey || typeof dbKey !== "string") {
    throw new Error("readAction requires a non-empty dbKey.");
  }

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const { db: clientDb } = thunkApi.extra as import("app/store").AppExtra;
  if (!clientDb) {
    throw new Error("Client database is not available.");
  }

  const executeRead = async (): Promise<any> => {
    const isDialogKey = isDialogRecordKey(dbKey);
    const isPublicBuiltin = isPublicBuiltinPlatformAgentKey(dbKey);
    const readStartedAt = isDialogKey ? Date.now() : 0;
    const state = thunkApi.getState() as import("app/store").RootState;
    const {
      currentToken,
      remoteServers: configuredServers,
      currentServer,
      currentUserId,
      userAuthorityRegistry,
    } = getRuntimeServerContext(state, preferredServerOrigin);
    const { validateRecord } = payload;
    const dialogOwner = isDialogKey ? getDbEntityStore(state) : undefined;
    const sessionGeneration = isDialogKey ? getSessionGenerationForState(state) : undefined;
    const fetchScopedFromServer = async (server: string, key: string, token?: string, reqSignal?: AbortSignal) => {
      const record = await fetchFromServer(server, key, googleSessionRequestToken(token, server, isPublicBuiltin), reqSignal);
      if (record && ((isDialogKey && record.dbKey != null && record.dbKey !== key) ||
          (validateRecord && !validateRecord(record, "remote")))) return REJECTED_RECORD;
      return record;
    };
    const isLoggedIn = !!currentToken;
    const now = Date.now();
    const rawLocalData = await fetchFromClientDb(clientDb, dbKey);
    const localRejected = !!rawLocalData && (
      (isDialogKey && rawLocalData.dbKey != null && rawLocalData.dbKey !== dbKey) ||
      (!!validateRecord && !validateRecord(rawLocalData, "local"))
    );
    const localData = localRejected ? null : rawLocalData;

    const authority = resolveRecordAuthority({
      dbKey,
      record: localData,
      currentUserId,
      currentServer,
      userAuthorityRegistry,
    });
    let authorityPlannedServers = planAuthorityReadServers({
      allServers: configuredServers,
      authorityServer: preferredServerOrigin ?? authority.authorityServer,
      serverOrigin: authority.serverOrigin,
    });
    if (!isPublicBuiltin) {
      authorityPlannedServers = scopeGoogleSessionServers(currentToken, currentServer, authorityPlannedServers);
    } else {
      const sessionHome = googleSessionServer(currentToken, currentServer);
      const baseServers = sessionHome ? [sessionHome] : authorityPlannedServers;
      authorityPlannedServers = resolveAgentReadServers({
        dbKey,
        configuredServers: baseServers,
      });
    }

    if (isDialogKey) {
      console.info("[readAction-perf] dialog local-read", {
        dbKey,
        localHit: !!localData,
        localReadMs: Date.now() - readStartedAt,
        serverCount: authorityPlannedServers.length,
      });
    }

    readRequestManager.cleanupMisses(now);
    readRequestManager.cleanupLocalHitRevalidations(now);

    if (localData) {
      readRequestManager.clearMiss(dbKey);
    } else {
      const retryInMs = readRequestManager.getRetryInMs(dbKey, now);
      if (typeof retryInMs === "number" && retryInMs > 0) {
        logger.debug(
          { dbKey, retryInMs },
          "[readAction] Suppressing repeated miss read",
        );
        throw new Error(
          `Read temporarily suppressed for missing key "${dbKey}".`,
        );
      }
    }

    let authoritativeServerOrigin: string | null = null;
    if (typeof payload.authoritativeServerOrigin === "string") {
      try {
        const origin = new URL(payload.authoritativeServerOrigin.trim());
        if (
          (origin.protocol === "https:" || origin.protocol === "http:") &&
          origin.pathname === "/" && !origin.search && !origin.hash &&
          !origin.username && !origin.password
        ) {
          authoritativeServerOrigin = origin.origin;
        }
      } catch {
        // Invalid origin evidence falls back to planned single home server.
      }
    }

    // 离线 / 无可用远程服务器：只看本地
    if (authorityPlannedServers.length === 0 && (localData || !authoritativeServerOrigin)) {
      if (localData) {
        if (isDialogKey) {
          console.info("[readAction-perf] dialog offline-local-hit", {
            dbKey,
            totalMs: Date.now() - readStartedAt,
          });
        }
        return normalizeReadRecord(dbKey, localData);
      }
      if (localRejected) return null;
      readRequestManager.markMiss(dbKey, now);
      throw new Error(
        `Failed to fetch data for key "${dbKey}" because network is offline and no local data is available.`,
      );
    }

    if (localData) {
      const localRecord = normalizeReadRecord(dbKey, localData);
      // Local-first: return durable local data immediately and revalidate
      // against the single authoritative home server in the background.
      const needsHydration = isDialogKey && !isTombstoneRecord(localData) && !hasDialogContinuityMetadata(localData);
      const retryInMs = needsHydration ? null : readRequestManager.getLocalHitRevalidateInMs(dbKey, now);
      if (!signal?.aborted) {
        if (retryInMs === null) {
          if (!needsHydration) readRequestManager.markLocalHitRevalidated(dbKey, now);
          const entity = dialogOwner && watchDialogEntity(dialogOwner, dbKey, localRecord);
          const dialogScope = isDialogKey ? {
            entity,
            isCurrent: () => {
              if (signal?.aborted || (entity && !entity.isCurrent())) return false;
              const currentState = thunkApi.getState() as import("app/store").RootState;
              if (getDbEntityStore(currentState) !== dialogOwner ||
                  getSessionGenerationForState(currentState) !== sessionGeneration) return false;
              const current = getRuntimeServerContext(currentState);
              return current.currentUserId === currentUserId && current.currentToken === currentToken &&
                current.currentServer === currentServer;
            },
            upsert: (record: any) => dialogOwner?.upsertOne(record),
          } : undefined;
          void revalidateFromHomeInBackground(
            clientDb,
            dbKey,
            authorityPlannedServers,
            (server) =>
              fetchScopedFromServer(
                server,
                dbKey,
                isLoggedIn ? currentToken : undefined,
                signal,
              ),
            localData,
            dialogScope,
          );
        } else {
          logger.debug(
            { dbKey, retryInMs },
            "[readAction] Skipping frequent local-hit revalidation",
          );
        }
      }
      if (isDialogKey) {
        console.info("[readAction-perf] dialog local-hit-return", {
          dbKey,
          totalMs: Date.now() - readStartedAt,
          revalidating: retryInMs === null,
        });
      }
      return localRecord;
    }

    let readTargets = authorityPlannedServers;
    if (authoritativeServerOrigin) {
      googleSessionRequestToken(currentToken, authoritativeServerOrigin, isPublicBuiltin);
      readTargets = [authoritativeServerOrigin];
    }

    let remoteRejected = false;
    for (const server of readTargets) {
      try {
        const remoteData = await fetchScopedFromServer(
          server,
          dbKey,
          isLoggedIn ? currentToken : undefined,
          signal,
        );

        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }

        if (remoteData === REJECTED_RECORD) {
          remoteRejected = true;
          continue;
        }
        if (remoteData && typeof remoteData === "object") {
          await saveRemoteDataToClientDb(
            clientDb,
            dbKey,
            remoteData,
            server,
          );
          readRequestManager.clearMiss(dbKey);
          if (isDialogKey) {
            console.info("[readAction-perf] dialog preferred-remote-hit", {
              dbKey,
              totalMs: Date.now() - readStartedAt,
              server,
            });
          }
          return normalizeReadRecord(dbKey, {
            ...remoteData,
            serverOrigin: server,
          });
        }
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          throw error;
        }
        if (isReadTimeoutError(error)) {
          logger.warn(
            { dbKey, server, error: String((error as Error).message) },
            "[readAction] Authority server timed out",
          );
        } else {
          logger.warn(
            { dbKey, server, error: String(error) },
            "[readAction] Authority server read failed",
          );
        }
      }
    }

    if (localRejected || remoteRejected) return null;
    readRequestManager.markMiss(dbKey, Date.now());
    throw new Error(
      `Failed to fetch data for key "${dbKey}" from all sources.`,
    );
  };

  const canDedup = !signal && !payload.validateRecord;
  if (canDedup) {
    const existing = readRequestManager.getInFlight(dbKey);
    if (existing) return existing;

    let inFlightPromise: Promise<any>;
    inFlightPromise = executeRead().finally(() => {
      readRequestManager.clearInFlight(dbKey, inFlightPromise);
    });
    readRequestManager.setInFlight(dbKey, inFlightPromise);
    return inFlightPromise;
  }

  return executeRead();
};
