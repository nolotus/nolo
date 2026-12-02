import { googleSessionRequestToken } from "core/googleSessionScope";
import { isPublicBuiltinPlatformAgentKey } from "core/builtinAgents";
import { googleSessionServer, scopeGoogleSessionServers } from "core/googleSessionScope";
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
  partitionReadServers,
  planAuthorityReadServers,
  pickBestSettledRemoteRecord,
  shouldReplaceLocalWithRemoteRecord,
  shouldReplicateLocalRecord,
  withDialogCacheWrite,
} from "./readResolution";
import { readRequestManager } from "./readRequestManager";
import { isTombstoneRecord, shouldReplaceWithNextRecord } from "../tombstones";
import { scheduleExistingRecordReplication } from "./replication";
import { isDialogRecordKey } from "../dialogKey";
import { resolveRecordAuthority } from "../authority/recordAuthority";

// --- 辅助函数 ---

const normalizeReadRecord = (
  dbKey: string,
  data: any,
  options: { forCache?: boolean } = {},
): any => {
  if (!data || typeof data !== "object") return data;
  const baseRecord = options.forCache ? data : { ...data, dbKey };
  return baseRecord;
};

const isRemoteDataNewer = shouldReplaceWithNextRecord;

const syncLocalDataToServer = async (
  replicationContext: {
    currentServer: string | undefined;
    syncServers: string[] | undefined;
    state: unknown;
  },
  dbKey: string,
  localData: any,
): Promise<void> => {
  try {
    scheduleExistingRecordReplication({
      currentServer: replicationContext.currentServer,
      syncServers: replicationContext.syncServers,
      dbKey,
      localData,
      state: replicationContext.state,
    });
  } catch (err) {
    // Error ignored
  }
};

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
  } catch (err) {
    // Error ignored
  }
};

// A rejected response is neither a cache candidate nor evidence of absence.
const REJECTED_RECORD = Symbol("rejected read record");
const hasRejectedRecord = (results: PromiseSettledResult<unknown>[]) =>
  results.some((result) => result.status === "fulfilled" && result.value === REJECTED_RECORD);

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

const processRemoteDataInBackground = async (
  clientDb: any,
  dbKey: string,
  remotePromises: Promise<any>[],
  remoteServers: string[],
  localData: any,
  replicationContext: {
    currentServer: string | undefined;
    syncServers: string[] | undefined;
    state: unknown;
  },
  dialogScope?: {
    isCurrent: () => boolean;
    upsert: (record: any) => void;
    entity?: ReturnType<typeof watchDialogEntity>;
  },
): Promise<void> => {
  if (!clientDb) return;
  try {
    const settledResults = await Promise.allSettled(remotePromises);
    const remoteResult = pickBestSettledRemoteRecord({
      settledResults,
      isBetterCandidate: (current, latest) =>
        shouldReplaceWithNextRecord(current, latest),
    });
    const validRemoteData = remoteResult ? remoteResult.data : null;
    const serverOrigin =
      remoteResult && remoteServers[remoteResult.index]
        ? remoteServers[remoteResult.index]
        : undefined;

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
    if (
      (!dialogScope || dialogScope.isCurrent()) &&
      !hasRejectedRecord(settledResults) &&
      shouldReplicateLocalRecord({
        localData,
        remoteData: validRemoteData,
        remoteTargetCount: remotePromises.length,
      })
    ) {
      await syncLocalDataToServer(replicationContext, dbKey, localData);
    }
  } catch (err) {
    // Background sync errors ignored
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

  // 2. 尽早检查中止信号，快速退出
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const { db: clientDb } = thunkApi.extra as import("app/store").AppExtra;
  if (!clientDb) {
    throw new Error("Client database is not available.");
  }

  const executeRead = async (): Promise<any> => {
    const isDialogKey = isDialogRecordKey(dbKey);
    const readStartedAt = isDialogKey ? Date.now() : 0;
    const state = thunkApi.getState() as import("app/store").RootState;
    const {
      currentToken,
      remoteServers: configuredServers,
      currentServer,
      currentUserId,
      syncServers,
      userAuthorityRegistry,
    } = getRuntimeServerContext(state, preferredServerOrigin);
    const allServers = resolveAgentReadServers({ dbKey, configuredServers });
    const { validateRecord } = payload;
    const dialogOwner = isDialogKey ? getDbEntityStore(state) : undefined;
    const sessionGeneration = isDialogKey ? getSessionGenerationForState(state) : undefined;
    const fetchScopedFromServer = async (server: string, key: string, token?: string, signal?: AbortSignal) => {
      const record = await fetchFromServer(server, key, googleSessionRequestToken(token, server, isPublicBuiltinPlatformAgentKey(key)), signal);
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
    if (isDialogKey) {
      console.info("[readAction-perf] dialog local-read", {
        dbKey,
        localHit: !!localData,
        localReadMs: Date.now() - readStartedAt,
        serverCount: allServers.length,
      });
    }
    const authority = resolveRecordAuthority({
      dbKey,
      record: localData,
      currentUserId,
      currentServer,
      userAuthorityRegistry,
    });
    let authorityPlannedServers = planAuthorityReadServers({
      allServers,
      authorityServer: preferredServerOrigin ?? authority.authorityServer,
      serverOrigin: authority.serverOrigin,
    });
    if (!isPublicBuiltinPlatformAgentKey(dbKey)) authorityPlannedServers = scopeGoogleSessionServers(currentToken, currentServer, authorityPlannedServers);
    let { preferredServer, fallbackServers, orderedServersForLocalHit } =
      partitionReadServers({
        allServers: authorityPlannedServers,
        preferredServerOrigin:
          googleSessionServer(currentToken, currentServer) ?? preferredServerOrigin ?? authority.authorityServer,
      });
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
        // Invalid evidence is unknown ownership: retain the existing fan-out.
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
      // Local-first: return durable local data immediately and only revalidate
      // against remote servers in the background. This avoids turning a
      // preferred-server timeout into a visible read failure for data we
      // already have locally (for example createDialog -> initDialog).
      // A projection still needs hydration. In particular, a reopened screen
      // must not cool down behind a read whose previous screen just aborted.
      const needsHydration = isDialogKey && !isTombstoneRecord(localData) && !hasDialogContinuityMetadata(localData);
      const retryInMs = needsHydration ? null : readRequestManager.getLocalHitRevalidateInMs(dbKey, now);
      if (!signal?.aborted) {
        if (retryInMs === null) {
          if (!needsHydration) readRequestManager.markLocalHitRevalidated(dbKey, now);
          const remotePromises = orderedServersForLocalHit.map((server) =>
            fetchScopedFromServer(
              server,
              dbKey,
              isLoggedIn ? currentToken : undefined,
              signal,
            ),
          );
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
          void processRemoteDataInBackground(
            clientDb,
            dbKey,
            remotePromises,
            orderedServersForLocalHit,
            localData,
            { currentServer, syncServers, state },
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

    if (authoritativeServerOrigin) {
      googleSessionRequestToken(currentToken, authoritativeServerOrigin, isPublicBuiltinPlatformAgentKey(dbKey));
      preferredServer = authoritativeServerOrigin;
      fallbackServers = [];
    }

    let preferredRejected = false;
    if (preferredServer) {
      try {
        const preferredRemoteData = await fetchScopedFromServer(
          preferredServer,
          dbKey,
          isLoggedIn ? currentToken : undefined,
          signal,
        );

        preferredRejected = preferredRemoteData === REJECTED_RECORD;
        if (preferredRemoteData && !preferredRejected) {
          await saveRemoteDataToClientDb(
            clientDb,
            dbKey,
            preferredRemoteData,
            preferredServer,
          );
          readRequestManager.clearMiss(dbKey);
          if (isDialogKey) {
            console.info("[readAction-perf] dialog preferred-remote-hit", {
              dbKey,
              totalMs: Date.now() - readStartedAt,
              server: preferredServer,
            });
          }
          return normalizeReadRecord(dbKey, {
            ...preferredRemoteData,
            serverOrigin: preferredServer,
          });
        }
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          throw error;
        }
        if (isReadTimeoutError(error)) {
          logger.warn(
            { dbKey, preferredServer, error: String((error as Error).message) },
            "[readAction] Preferred server timed out; falling back to remaining servers",
          );
        } else {
          logger.warn(
            { dbKey, preferredServer, error: String(error) },
            "[readAction] Preferred server read failed; falling back to remaining servers",
          );
        }
      }
    }

    // 3. 将 signal 传递给所有网络请求
    const remotePromises = fallbackServers.map((server) =>
      fetchScopedFromServer(
        server,
        dbKey,
        isLoggedIn ? currentToken : undefined,
        signal,
      ),
    );

    // 如果本地没有数据，则等待网络请求结果
    const settledResults = await Promise.allSettled(remotePromises);

    // 4. 在处理网络结果前，再次检查中止信号
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const remoteResult = pickBestSettledRemoteRecord({
      settledResults,
      isBetterCandidate: (current, latest) =>
        shouldReplaceWithNextRecord(current, latest),
    });
    if (remoteResult) {
      const { data: validRemoteData } = remoteResult;
      const serverOrigin = fallbackServers[remoteResult.index];
      if (!signal?.aborted) {
        await saveRemoteDataToClientDb(
          clientDb,
          dbKey,
          validRemoteData,
          serverOrigin,
        );
      }
      readRequestManager.clearMiss(dbKey);
      const remoteData = serverOrigin
        ? { ...validRemoteData, dbKey, serverOrigin }
        : { ...validRemoteData, dbKey };
      return normalizeReadRecord(dbKey, remoteData);
    }

    if (localRejected || preferredRejected || hasRejectedRecord(settledResults)) return null;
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
