import { asTrimmedString } from "core/trimmedString";
import { getServerAuthorityStore } from "database-engine/db";

/** Maps appId → owner scoped appKey (B3 single-store resolution). */
export const APP_ID_INDEX_PREFIX = "app-id-index-";

export type AppIdIndexEntry = {
  appId: string;
  appKey: string;
  userId: string;
  updatedAt: number;
};

export function appIdIndexKey(appId: string): string {
  return `${APP_ID_INDEX_PREFIX}${appId}`;
}

export async function getAppIdIndexEntry(appId: string): Promise<AppIdIndexEntry | null> {
  const raw = (await getServerAuthorityStore().get(appIdIndexKey(appId)).catch(() => null)) as AppIdIndexEntry | null;
  if (!raw || typeof raw.appKey !== "string" || !raw.appKey.trim()) return null;
  return raw;
}

export async function upsertAppIdIndex(input: {
  appId: string;
  appKey: string;
  userId: string;
}): Promise<AppIdIndexEntry> {
  const appId = input.appId.trim();
  const appKey = input.appKey.trim();
  const userId = input.userId.trim();
  const entry: AppIdIndexEntry = {
    appId,
    appKey,
    userId,
    updatedAt: Date.now(),
  };
  await getServerAuthorityStore().put(appIdIndexKey(appId), entry);
  return entry;
}

export async function deleteAppIdIndex(appId: string): Promise<void> {
  await getServerAuthorityStore().del(appIdIndexKey(appId)).catch(() => {});
}

type DbIterator = {
  iterator: (options: { gte: string; lte: string }) => AsyncIterable<[string, unknown]>;
};

export async function listAppIdsFromIndex(db: DbIterator = getServerAuthorityStore()): Promise<string[]> {
  const appIds: string[] = [];
  for await (const [key] of db.iterator({
    gte: APP_ID_INDEX_PREFIX,
    lte: `${APP_ID_INDEX_PREFIX}\xff`,
  })) {
    const appId = String(key).slice(APP_ID_INDEX_PREFIX.length);
    if (appId) appIds.push(appId);
  }
  return appIds.sort((a, b) => a.localeCompare(b));
}

export async function listAppIdIndexEntries(
  db: DbIterator = getServerAuthorityStore()
): Promise<AppIdIndexEntry[]> {
  const entries: AppIdIndexEntry[] = [];
  for await (const [key, value] of db.iterator({
    gte: APP_ID_INDEX_PREFIX,
    lte: `${APP_ID_INDEX_PREFIX}\xff`,
  })) {
    const appId = String(key).slice(APP_ID_INDEX_PREFIX.length);
    const raw = value as AppIdIndexEntry | null;
    if (!appId || !raw || typeof raw.appKey !== "string" || !raw.appKey.trim()) continue;
    entries.push({
      appId,
      appKey: raw.appKey.trim(),
      userId: asTrimmedString(raw.userId),
      updatedAt: Number(raw.updatedAt) || 0,
    });
  }
  return entries.sort((a, b) => a.appId.localeCompare(b.appId));
}