// Compatibility entry point for DB operations and selectors. No Redux slice is mounted.
import { dbDataAccess } from "./dbDataAccess";
import { dbAction, dbOperation } from "./dbOperation";
import type { DbEntitySnapshot, DbEntityStore } from "./dbEntityStore";
import { getDbEntityStore } from "./storeDbEntity";

export { unwrapDbResult } from "./dbOperation";

function stubSnapshot(root: unknown) {
  const { db } = (root ?? {}) as { db?: DbEntitySnapshot };
  return db;
}

function selectSnapshot(root: unknown) {
  return getDbEntityStore(root)?.getSnapshot() ?? stubSnapshot(root)!;
}

// Resolve the owner on every call: a retained root still reads the live cache.
export function selectById(root: unknown, dbKey: string) {
  const owner = getDbEntityStore(root);
  return owner ? owner.getById(dbKey) : stubSnapshot(root)!.entities[dbKey];
}

export function selectEntities(root: unknown) {
  return getDbEntityStore(root)?.getEntities() ?? stubSnapshot(root)!.entities;
}

/** Read cached entities from callers that may only have a partial store snapshot. */
export function selectOptionalEntities(root: unknown) {
  return getDbEntityStore(root)?.getEntities() ?? stubSnapshot(root)?.entities;
}

export const selectIds = (root: unknown) => selectSnapshot(root).ids;
export const selectTotal = (root: unknown) => selectIds(root).length;
const allBySnapshot = new WeakMap<DbEntitySnapshot, any[]>();
export function selectAll(root: unknown) {
  const snapshot = selectSnapshot(root);
  let all = allBySnapshot.get(snapshot);
  if (!all) {
    all = snapshot.ids.map(id => snapshot.entities[id]);
    allBySnapshot.set(snapshot, all);
  }
  return all;
}

// Keep the existing untyped read payload for callers. Resolve payload creators
// at dispatch time, not during module evaluation across cyclic bundle chunks.
export const read = dbOperation("read", (payload: any, context) => dbDataAccess.read(payload, context));
/** A fresh read of the shared local database, without remote cache replacement. */
export const readLocalRecord = dbOperation("readLocalRecord", async (key: string, { extra }) => {
  if (!extra.db) throw new Error("Client database unavailable");
  return extra.db.get(key);
});
export const readAndWait = dbOperation("readAndWait", dbDataAccess.readAndWait);
export const remove = dbOperation("remove", dbDataAccess.remove);
export const purge = dbOperation("purge", dbDataAccess.purge);
export const write = dbOperation("write", dbDataAccess.write);
export const patch = dbOperation("patch", dbDataAccess.patch);
export const upsert = dbOperation("upsert", dbDataAccess.upsert);
export const upload = dbOperation("upload", dbDataAccess.upload);
export const readFileContent = dbOperation("readFileContent", dbDataAccess.readFileContent);
export const share = dbOperation("share", dbDataAccess.share);
export const upsertSSREntity = dbAction("db/upsertSSREntity", (payload: any) => ({ payload }));
// Undo an in-memory optimistic entity without deleting its durable record.
export const removeCachedEntity = dbAction("db/removeCachedEntity", (payload: string) => ({ payload }));

type CacheWrite = (owner: DbEntityStore) => void;

function cacheWrite(action: { type?: unknown; payload?: unknown }): CacheWrite | undefined {
  const payload = action.payload as any;
  switch (action.type) {
    case read.fulfilled.type:
    case readAndWait.fulfilled.type:
      if (payload && Object.keys(payload).length > 0) return owner => owner.upsertOne(payload);
      break;
    case write.fulfilled.type:
    case patch.fulfilled.type:
    case upsert.fulfilled.type:
    case upload.fulfilled.type:
      if (payload?.dbKey && Object.keys(payload).length > 0) return owner => owner.upsertOne(payload);
      break;
    case upsertSSREntity.type:
      if (payload?.dbKey) return owner => owner.upsertOne(payload);
      break;
    case remove.fulfilled.type:
    case purge.fulfilled.type: {
      // Keep the legacy TypeError on synthetic null/undefined successes.
      const { dbKey } = payload;
      if (dbKey) return owner => owner.removeOne(dbKey);
      break;
    }
    case removeCachedEntity.type:
      if (payload) return owner => owner.removeOne(payload);
      break;
  }
}

export function applyDbCacheAction(owner: DbEntityStore, action: unknown) {
  if (action && typeof action === "object") cacheWrite(action)?.(owner);
}
