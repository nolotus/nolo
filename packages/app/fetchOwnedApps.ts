import { createPlainAsyncThunk as createAsyncThunk } from "core/plainAsyncThunk";
import { DataType } from "create/types";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { toTimestampMs } from "core/timestamp";
import { fetchUserData } from "database/client/fetchUserData";
import { noloQueryRequest } from "database/client/queryRequest";
import { isTombstoneRecord, shouldReplaceWithNextRecord } from "database/tombstones";
import {
  deriveAppIdFromRouteKey,
  isAppRouteKey,
  resolveAppRouteKey,
} from "app/utils/appKeys";
import { toAppSummary, type AppSummary } from "app/types/appSummary";
import type { ContentIcon } from "render/contentIcon/types";

export type CachedOwnedAppRecord = {
  dbKey: string;
  type: DataType.APP;
  userId: string;
  appId?: string;
  appKey?: string;
  name: string;
  customUrl?: string | null;
  /** 服务端下发的访问地址：有就保留，不丢。 */
  url?: string | null;
  /** 服务端下发的原部署 server。 */
  versionServerOrigin?: string;
  visibility?: "private" | "unlisted" | "public";
  deployMode?: "platform";
  spaceId?: string | null;
  updatedAt?: string | number;
  createdAt?: string | number;
  serverOrigin?: string;
  code?: string;
  source?: unknown;
  framework?: "worker" | "react-spa" | "nolo-react";
  icon?: ContentIcon | null;
};

const normalizeCachedRecord = (
  value: unknown,
  userId: string,
  serverOrigin?: string
): CachedOwnedAppRecord | null => {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<CachedOwnedAppRecord>;
  const recordDbKey =
    typeof record.dbKey === "string" && record.dbKey.trim().length > 0
      ? record.dbKey
      : undefined;
  const explicitAppId =
    typeof record.appId === "string" && record.appId.trim().length > 0
      ? record.appId
      : undefined;
  const appKey = resolveAppRouteKey(
    typeof record.appKey === "string"
      ? record.appKey
      : isAppRouteKey(recordDbKey)
        ? recordDbKey
        : undefined,
    explicitAppId
  );
  if (!appKey) return null;
  const appId =
    explicitAppId ??
    deriveAppIdFromRouteKey(
      appKey,
      typeof record.userId === "string" && record.userId.trim().length > 0
        ? record.userId
        : userId
    );
  const name =
    typeof record.name === "string" && record.name.trim().length > 0
      ? record.name
      : appId ?? appKey;
  return {
    ...record,
    dbKey: appKey,
    type: DataType.APP,
    userId,
    appId,
    appKey,
    name,
    customUrl:
      typeof record.customUrl === "string" && record.customUrl.trim().length > 0
        ? record.customUrl
        : undefined,
    visibility: record.visibility ?? "private",
    deployMode: record.deployMode ?? "platform",
    icon: record.icon ?? null,
    spaceId:
      typeof record.spaceId === "string" && record.spaceId.trim().length > 0
        ? record.spaceId
        : null,
    updatedAt: record.updatedAt ?? record.createdAt ?? 0,
    createdAt: record.createdAt ?? record.updatedAt ?? 0,
    serverOrigin:
      typeof record.serverOrigin === "string" &&
      record.serverOrigin.trim().length > 0
        ? record.serverOrigin
        : serverOrigin,
  };
};

const buildCacheRecordFromRemote = (
  value: unknown,
  userId: string,
  serverOrigin: string
): CachedOwnedAppRecord | null => {
  const baseRecord = asRecordOrEmpty(value) as Partial<CachedOwnedAppRecord>;
  return normalizeCachedRecord(
    {
      ...baseRecord,
      serverOrigin,
    },
    userId,
    serverOrigin
  );
};

const mergeOwnedAppRecords = (
  localRecords: CachedOwnedAppRecord[],
  remoteRecords: CachedOwnedAppRecord[],
  remoteFetched: boolean
): { mergedRecords: CachedOwnedAppRecord[]; cacheWrites: CachedOwnedAppRecord[] } => {
  const mergedByKey = new Map<string, CachedOwnedAppRecord>();
  const localByKey = new Map<string, CachedOwnedAppRecord>();
  const remoteKeys = new Set(remoteRecords.map((record) => record.dbKey));

  for (const record of localRecords) {
    localByKey.set(record.dbKey, record);
    if (remoteFetched && !remoteKeys.has(record.dbKey)) continue;
    mergedByKey.set(record.dbKey, record);
  }

  for (const remoteRecord of remoteRecords) {
    const existing = mergedByKey.get(remoteRecord.dbKey);
    if (!existing || shouldReplaceWithNextRecord(remoteRecord, existing)) {
      mergedByKey.set(remoteRecord.dbKey, {
        ...existing,
        ...remoteRecord,
      });
    }
  }

  const mergedRecords = [...mergedByKey.values()]
    .filter((record) => !isTombstoneRecord(record))
    .sort((left, right) => toTimestampMs(right.updatedAt) - toTimestampMs(left.updatedAt));

  const cacheWrites = mergedRecords.filter((record) => {
    const localRecord = localByKey.get(record.dbKey);
    return !localRecord || toTimestampMs(record.updatedAt) > toTimestampMs(localRecord.updatedAt);
  });

  return { mergedRecords, cacheWrites };
};

export const toOwnedAppSummary = (
  record: CachedOwnedAppRecord,
  serverOrigin: string
): AppSummary => {
  const summary = toAppSummary(record, serverOrigin);
  if (!summary) {
    throw new Error(`Invalid app summary record: ${record.dbKey}`);
  }
  return summary;
};

const fetchRemoteOwnedApps = async (
  serverOrigin: string,
  userId: string,
  limit?: number,
  authToken?: string | null
): Promise<{ records: CachedOwnedAppRecord[]; managed?: AppSummary[]; fetched: boolean }> => {
  if (authToken) {
    try {
      const response = await fetch(`${serverOrigin.replace(/\/+$/, "")}/api/app/list`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      if (response.status === 409) {
        const error = await response.json().catch(() => null);
        if (error?.code === "APP_IDENTITY_COLLISION") throw new Error(error.code);
      }
      if (response.ok) {
        const json = await response.json();
        if (!Array.isArray(json?.workers)) return { records: [], fetched: false };
        const workers = json.workers;
        const isManagedSource = (kind: unknown) => kind === "managed-git" || kind === "external-git";
        return {
          managed: workers.filter((worker: any) => isManagedSource(worker.sourceKind))
            .map((worker: any) => toAppSummary({ ...worker, name: worker.userFriendlyName, updatedAt: worker.modifiedOn }, serverOrigin))
            .filter((summary: AppSummary | null): summary is AppSummary => summary !== null),
          records: workers.filter((worker: any) => !isManagedSource(worker.sourceKind))
            .map((worker: any) =>
              buildCacheRecordFromRemote(
                {
                  dbKey: worker.appKey,
                  appKey: worker.appKey,
                  appId: worker.appId,
                  userId,
                  name: worker.userFriendlyName ?? worker.name,
                  customUrl: worker.customUrl,
                  // 服务端下发的访问地址与原部署 server 保留下来；serverOrigin
                  // 只表示这条记录是从哪台机器读到的（副本来源）。
                  url: worker.url,
                  versionServerOrigin: worker.versionServerOrigin,
                  visibility: worker.visibility,
                  deployMode: worker.deployMode ?? "platform",
                  spaceId: worker.spaceId ?? null,
                  updatedAt: worker.modifiedOn,
                  createdAt: worker.createdAt ?? worker.modifiedOn,
                  icon: worker.icon ?? null,
                },
                userId,
                serverOrigin
              )
            )
            .filter((record: unknown): record is CachedOwnedAppRecord => !!record),
          fetched: true,
        };
      }
    } catch (error) {
      if (error instanceof Error && error.message === "APP_IDENTITY_COLLISION") throw error;
    }
  }

  try {
    const response = await noloQueryRequest({
      server: serverOrigin,
      queryUserId: userId,
      authToken,
      options: {
        limit,
        condition: { type: DataType.APP },
      },
    });
    if (!response.ok) return { records: [], fetched: false };
    const json = await response.json().catch(() => ({ data: { data: [] } }));
    const items = Array.isArray(json?.data?.data) ? json.data.data : [];
    return {
      records: items
        .map((record: unknown) =>
          buildCacheRecordFromRemote(record, userId, serverOrigin)
        )
        .filter((record: unknown): record is CachedOwnedAppRecord => !!record),
      fetched: true,
    };
  } catch {
    return { records: [], fetched: false };
  }
};

export const fetchOwnedApps = createAsyncThunk<
  AppSummary[],
  { userId: string; server: string; limit?: number; authToken?: string | null },
  any
>("app/fetchOwnedApps", async ({ userId, server, limit, authToken }, { extra }) => {
  const db = extra.db;
  const localRecordsRaw = db
    ? await fetchUserData(db, DataType.APP, userId, { includeDeleted: true }).catch(() => [])
    : [];
  const localRecords = (Array.isArray(localRecordsRaw) ? localRecordsRaw : [])
    .map((record: unknown) => normalizeCachedRecord(record, userId, server))
    .filter((record): record is CachedOwnedAppRecord => !!record);

  const normalizedServer = server.trim().replace(/\/+$/, "");
  const remoteResult = normalizedServer
    ? await fetchRemoteOwnedApps(normalizedServer, userId, limit, authToken)
    : { records: [], fetched: false };
  const { mergedRecords, cacheWrites } = mergeOwnedAppRecords(
    localRecords,
    remoteResult.records,
    remoteResult.fetched
  );

  const summaries = new Map(
    mergedRecords.map((record) => [record.appId ?? record.dbKey, toOwnedAppSummary(record, server)])
  );
  const liveLegacyIds = new Set(
    [...mergedRecords, ...remoteResult.records]
      .filter((record) => !isTombstoneRecord(record))
      .map((record) => record.appId ?? record.dbKey)
  );
  for (const app of remoteResult.managed ?? []) {
    const id = app.appId ?? app.appKey;
    if (!id) continue;
    if (liveLegacyIds.has(id)) throw new Error("APP_IDENTITY_COLLISION");
    const existingKind = summaries.get(id)?.sourceKind;
    if (existingKind === "managed-git" || existingKind === "external-git") continue;
    summaries.set(id, app);
  }

  if (db) {
    await Promise.all(
      cacheWrites.map((record) =>
        db.put(record.dbKey, {
          ...record,
          dbKey: record.dbKey,
          type: DataType.APP,
        })
      )
    ).catch(() => undefined);
  }

  return [...summaries.values()];
});
