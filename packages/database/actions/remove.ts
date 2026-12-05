// 文件路径: src/database/actions/remove.ts

import type { DbDataAccessContext } from "../dbDataAccess";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { selectIdentityToken } from "identity/selectors";

import { fetchFromClientDb } from "./common";
import { deleteFileFromIndexedDb } from "../fileStorage";
import {
  scheduleDeleteReplication,
} from "./replication";
import { buildTombstoneRecord } from "../tombstones";
import { emitUserDataUpdated } from "../userDataEvents";

/**
 * removeAction:
 * 1. 先写本地 IndexedDB tombstone（确保离线/弱网下删除立即生效且防回流）
 * 2. 再异步通知单个权威主服务器删除该记录
 */
export const removeAction = async (
  payload: string | { dbKey: string; preferredServerOrigin?: string | null },
  thunkApi: DbDataAccessContext
): Promise<{ dbKey: string }> => {
  const { db: clientDb } = thunkApi.extra as import("app/store").AppExtra;
  const dbKey = typeof payload === "string" ? payload : payload.dbKey;
  const preferredServerOrigin =
    typeof payload === "string" ? undefined : payload.preferredServerOrigin;

  if (!clientDb) {
    throw new Error("Client database is undefined in removeAction");
  }

  const state = thunkApi.getState() as import("app/store").RootState;
  const { currentServer, syncServers } = getRuntimeServerContext(state);

  console.log("[removeAction] START", {
    dbKey,
    preferredServerOrigin,
    currentServer,
    hasToken: Boolean(selectIdentityToken(state)),
  });

  const localData = await fetchFromClientDb(clientDb, dbKey);

  const nowIso = new Date().toISOString();
  if (localData) {
    if (localData.id && typeof localData.id === "string") {
      void deleteFileFromIndexedDb(localData.id).catch((err) => {
        console.warn("[removeAction] Failed to delete associated file:", localData.id, err);
      });
    }
    await clientDb.put(dbKey, buildTombstoneRecord(localData, nowIso));
  } else {
    // 本地无数据（仅存于远端），写最小 tombstone 防止远端记录在 merge 时回流
    await clientDb.put(dbKey, buildTombstoneRecord({ dbKey }, nowIso));
  }

  scheduleDeleteReplication({
    currentServer,
    syncServers,
    preferredServerOrigin,
    dbKey,
    state,
    onResult: (result) => {
      if (result.failed.length > 0) {
        console.warn("[removeAction] Server delete failure after local tombstone:", result.failed);
      }
    },
    onError: (err) => {
      console.warn("[removeAction] Background server delete error:", err);
    },
  });

  emitUserDataUpdated({ deletedDbKey: dbKey });

  return { dbKey };
};
