import { googleSessionRequestToken, googleSessionServer, scopeGoogleSessionServers } from "core/googleSessionScope";
import { isPublicBuiltinPlatformAgentKey } from "core/builtinAgents";
// 文件路径: database/actions/readAndWait.ts

import { readProtectedPage } from "./protectedPageRead";
import type { DbDataAccessContext } from "../dbDataAccess";
import { fetchFromClientDb, fetchFromServer } from "./common";
import { readRequestManager } from "./readRequestManager";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { resolveAgentReadServers } from "./agentReadResolution";
import {
  compareRemoteRecordsByComparableTime,
  planAuthorityReadServers,
  shouldReplaceLocalWithRemoteRecord,
} from "./readResolution";
import { resolveRecordAuthority } from "../authority/recordAuthority";

const hashTokenScope = (currentToken?: string | null): string => {
  const token = currentToken || "";
  if (!token) return "anonymous";
  let hash = 0;
  for (let index = 0; index < token.length; index += 1) {
    hash = ((hash << 5) - hash + token.charCodeAt(index)) | 0;
  }
  return `token:${Math.abs(hash).toString(36)}`;
};

const buildReadAndWaitRequestKey = (dbKey: string, currentToken?: string | null): string =>
  `${dbKey}\u0000auth:${hashTokenScope(currentToken)}`;

const isRemoteDataNewer = (remoteData: any, localData: any): boolean =>
  compareRemoteRecordsByComparableTime(remoteData, localData) > 0;

/**
 * 主函数：读取数据，并等待单个权威主服务器和本地操作都完成后才返回最合适的数据。
 * - A2-Thin 单 home 权威：只读权威主服务器（公开内置 agent 保留单个公共目录回退），
 *   不做多服务器竞速，也不做远端 read-repair 回写。
 */
export const readAndWaitAction = async (
  payload:
    | string
    | {
        dbKey: string;
        preferredServerOrigin?: string | null;
      },
  thunkApi: DbDataAccessContext
): Promise<any> => {
  const dbKey = typeof payload === "string" ? payload : payload.dbKey;
  const preferredServerOrigin =
    typeof payload === "string" ? undefined : payload.preferredServerOrigin;
  const { db } = thunkApi.extra as import("app/store").AppExtra;

  if (!db) {
    throw new Error(
      "Database instance is not available in thunk extra argument."
    );
  }

  const state = thunkApi.getState() as import("app/store").RootState;
  const {
    currentToken,
    remoteServers: configuredServers,
    currentServer,
    currentUserId,
    userAuthorityRegistry,
  } = getRuntimeServerContext(state, preferredServerOrigin);
  const isPublicBuiltin = isPublicBuiltinPlatformAgentKey(dbKey);
  const fetchScopedFromServer = (server: string, key: string, token?: string, signal?: AbortSignal) =>
    signal === undefined
      ? fetchFromServer(server, key, googleSessionRequestToken(token, server, isPublicBuiltin))
      : fetchFromServer(server, key, googleSessionRequestToken(token, server, isPublicBuiltin), signal);
  const isLoggedIn = !!currentToken;

  const executeReadAndWait = async (): Promise<any> => {
    if (dbKey.startsWith("page-") && currentUserId && currentToken && typeof db.batch === "function") {
      const protectedServers = scopeGoogleSessionServers(
        currentToken,
        currentServer,
        planAuthorityReadServers({
          allServers: configuredServers,
          authorityServer: preferredServerOrigin,
        }),
      );
      const protectedData = await readProtectedPage({
        db,
        actorId: currentUserId,
        dbKey,
        servers: protectedServers,
        token: currentToken,
        fetch,
        getCurrentAccess: () => {
          const context = getRuntimeServerContext(thunkApi.getState() as import("app/store").RootState);
          return { actorId: context.currentUserId, token: context.currentToken, servers: context.remoteServers };
        },
      });
      if (protectedData !== undefined) return { ...protectedData, dbKey };
    }

    const localData = await fetchFromClientDb(db, dbKey);
    const authority = resolveRecordAuthority({
      dbKey,
      record: localData,
      currentUserId,
      currentServer,
      userAuthorityRegistry,
    });
    let readServers = planAuthorityReadServers({
      allServers: configuredServers,
      authorityServer: preferredServerOrigin ?? authority.authorityServer,
      serverOrigin: authority.serverOrigin,
    });
    if (!isPublicBuiltin) {
      readServers = scopeGoogleSessionServers(currentToken, currentServer, readServers);
    } else {
      const sessionHome = googleSessionServer(currentToken, currentServer);
      const baseServers = sessionHome ? [sessionHome] : readServers;
      readServers = resolveAgentReadServers({
        dbKey,
        configuredServers: baseServers,
      });
    }

    // 离线或没有任何可用远程服务器：
    if (readServers.length === 0) {
      if (localData) {
        return { ...localData, dbKey };
      }
      throw new Error(
        `Failed to fetch data for key "${dbKey}" because network is offline and no local data is available.`
      );
    }

    let validRemoteData: any = null;
    for (const server of readServers) {
      try {
        const remoteData = await fetchScopedFromServer(
          server,
          dbKey,
          isLoggedIn ? currentToken : undefined
        );
        if (remoteData && typeof remoteData === "object") {
          validRemoteData = remoteData;
          break;
        }
      } catch {
        // Fall through to local fallback (or public catalog fallback for builtin agents).
      }
    }

    if (
      shouldReplaceLocalWithRemoteRecord({
        localData,
        remoteData: validRemoteData,
        isRemoteNewer: isRemoteDataNewer,
        fromDetailRead: true,
      })
    ) {
      await db.put(dbKey, validRemoteData);
      return { ...validRemoteData, dbKey };
    }

    if (localData) {
      return { ...localData, dbKey };
    }

    throw new Error("Failed to fetch data from all sources");
  };

  const inFlightKey = buildReadAndWaitRequestKey(dbKey, currentToken);
  const existing = readRequestManager.getInFlight(inFlightKey);
  if (existing) return existing;

  let inFlightPromise: Promise<any>;
  inFlightPromise = executeReadAndWait().finally(() => {
    readRequestManager.clearInFlight(inFlightKey, inFlightPromise);
  });
  readRequestManager.setInFlight(inFlightKey, inFlightPromise);
  return inFlightPromise;
};
