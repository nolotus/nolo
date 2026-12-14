// 文件路径: database/actions/patch.ts

import { patchProtectedPage } from "./protectedPagePatch";
import type { DbDataAccessContext } from "../dbDataAccess";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { actionToast as toast } from "./actionToast";
import { fetchFromServer } from "./common";
import { isRecord } from "core/isRecord";
import { toTimestampMs } from "core/timestamp";
import {
  scheduleConfiguredPatchReplication,
} from "./replication";
import { emitUserDataUpdated } from "../userDataEvents";

/**
 * 深度合并两个对象。源对象中的 null 值会删除目标对象中对应的键。
 */
const FORBIDDEN_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const deepMerge = (target: any, source: any): any => {
  const output = isRecord(target) ? { ...target } : {};
  for (const key in source) {
    if (
      Object.prototype.hasOwnProperty.call(source, key) &&
      !FORBIDDEN_MERGE_KEYS.has(key)
    ) {
      if (source[key] === null && Object.prototype.hasOwnProperty.call(output, key)) {
        delete output[key]; // null 值用于删除键
      } else if (isRecord(source[key])) {
        output[key] = deepMerge(isRecord(output[key]) ? output[key] : {}, source[key]); // 递归合并
      } else {
        output[key] = source[key]; // 直接赋值
      }
    }
  }
  return output;
};

const inferNextUpdatedAt = (currentData: any): number | string | undefined => {
  const previousUpdatedAt = currentData?.updatedAt;
  const previousCreatedAt = currentData?.createdAt;
  const previousMetaCreatedAt = currentData?.meta?.createdAt;
  const previousTimestamp = Math.max(
    toTimestampMs(previousUpdatedAt),
    toTimestampMs(previousCreatedAt),
    toTimestampMs(previousMetaCreatedAt)
  );
  const nextTimestamp = Math.max(Date.now(), previousTimestamp + 1);

  if (
    typeof previousUpdatedAt === "number" ||
    typeof previousCreatedAt === "number" ||
    typeof previousMetaCreatedAt === "number"
  ) {
    return nextTimestamp;
  }

  if (
    typeof previousUpdatedAt === "string" ||
    typeof previousCreatedAt === "string"
  ) {
    return new Date(nextTimestamp).toISOString();
  }

  return undefined;
};

/**
 * Patch Action: 对现有数据项应用增量更新。
 * 1. 从本地数据库读取现有数据；本地未命中时先从权威主服务器水合。
 * 2. 将传入的 'changes' 对象与现有数据进行深度合并。
 * 3. 将合并后的新数据写回本地数据库。
 * 4. 异步将 'changes' 对象同步到单个权威主服务器。
 */
export const patchAction = async (
  {
    dbKey,
    changes,
    preferredServerOrigin,
    requireServerConfirmation,
  }: { dbKey: string; changes: any; preferredServerOrigin?: string | null; requireServerConfirmation?: boolean },
  thunkApi: DbDataAccessContext
): Promise<any> => {
  const { db } = thunkApi.extra as import("app/store").AppExtra;
  if (!db) {
    const errorMsg = "Database instance is not available.";
    toast.error(errorMsg);
    throw new Error(errorMsg);
  }

  if (!dbKey || !changes || typeof changes !== "object") {
    const errorMsg = "Patch action requires a valid dbKey and changes object.";
    toast.error(errorMsg);
    throw new Error(errorMsg);
  }

  const state = thunkApi.getState() as import("app/store").RootState;
  const { currentServer, currentToken, currentUserId } =
    getRuntimeServerContext(state);

  try {
    let currentData = await db.get(dbKey);
    if (!currentData) {
      const hydrateServer = preferredServerOrigin ?? currentServer;
      const remoteData = hydrateServer
        ? await fetchFromServer(hydrateServer, dbKey, currentToken)
        : null;
      if (!remoteData) {
        throw new Error(
          `Cannot apply patch: Data not found locally or on server for key: ${dbKey}.`
        );
      }
      const latestLocal = await db.get(dbKey);
      currentData = latestLocal ?? remoteData;
    }

    const patchChanges = Object.prototype.hasOwnProperty.call(changes, "updatedAt")
      ? changes
      : {
          ...changes,
          ...(inferNextUpdatedAt(currentData) !== undefined
            ? { updatedAt: inferNextUpdatedAt(currentData) }
            : {}),
        };

    const newData = deepMerge(currentData, patchChanges);
    const persistedData =
      newData && typeof newData === "object" ? { ...newData, dbKey } : { dbKey };
    if (dbKey.startsWith("page-") && currentUserId && typeof db.batch === "function") {
      const protectedData = await patchProtectedPage({ db, actorId: currentUserId, dbKey,
        data: persistedData, changes: patchChanges, requireServerConfirmation,
        buildData: (latest) => ({ ...deepMerge(latest, patchChanges), dbKey }),
        isAuthorityAllowed: (origin) => {
          const context = getRuntimeServerContext(thunkApi.getState() as import("app/store").RootState);
          return context.currentUserId === currentUserId && context.remoteServers.some((server) => {
            try { return new URL(server).origin === origin; } catch { return false; }
          });
        },
        token: async () => {
          const context = getRuntimeServerContext(thunkApi.getState() as import("app/store").RootState);
          return context.currentUserId === currentUserId ? context.currentToken ?? null : null;
        }, fetch });
      if (protectedData !== undefined) return protectedData;
    }
    await db.put(dbKey, persistedData);
    if (Object.prototype.hasOwnProperty.call(changes, "restoredAt") && changes.restoredAt) {
      emitUserDataUpdated({ restoredDbKey: dbKey });
    }

    // 异步同步到单个权威主服务器（即发即忘）
    scheduleConfiguredPatchReplication({
      currentServer,
      preferredServerOrigin,
      dbKey,
      changes: patchChanges,
      state,
    });

    return persistedData;
  } catch (error: any) {
    const errorMessage = `Failed to update data for ${dbKey}.`;
    toast.error(errorMessage);
    throw new Error(error.message || errorMessage);
  }
};
