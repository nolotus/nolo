import { useRemoteServer } from "app/settings/storeRuntimeServer";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "app/i18n/react";
import {
  buildMyContentItemsFromUserData,
  deduplicateContentRecordsWithMappings,
  isUserContentAppRecord,
  MY_CONTENT_USER_DATA_TYPES,
  resolveUserContentRecordKey,
  type MyContentListItem,
  type UserContentRecord,
} from "app/utils/myContentItems";
import { useAllMemberSpaces } from "create/space/spaceMembershipStore";
import { useUserId } from "identity";
import { DataType } from "create/types";
import { useUserData } from "database/hooks/useUserData";
import {
  bindSyncMappingClientDb,
  ensureSyncMappingsHydrated,
  getSyncMappingVersion,
  listSyncMappings,
  subscribeSyncMappingVersion,
} from "database/sync/syncMapping";
import { getDb } from "database/client/db";
import { localFirstLog } from "app/localFirst/localFirstLog";
import {
  isDebugFlagEnabled,
  isLoopbackHostname,
} from "app/utils/domSafeEnv";

export function useMyContentItems(
  filterTypes?: DataType[],
  limit?: number,
): { items: MyContentListItem[]; loading: boolean; reload: () => Promise<void> } {
  const { t } = useTranslation();
  const currentServer = useRemoteServer();
  const userId = useUserId() ?? "";
  const hasUser = userId.trim().length > 0;
  // RN/Hermes 无 DOM：window.location 与 localStorage 都可能不存在，
  // 探测统一走 app/utils/domSafeEnv（与 useUserData 同一套守卫口径）。
  const shouldDebugLog =
    isLoopbackHostname() &&
    (!(window as any).__NOLO_DESKTOP__ || isDebugFlagEnabled("debugMyContent"));
  const memberSpaces = useAllMemberSpaces();

  // 按类型过滤拉取：传 filterTypes 时只拉对应类型；不传时拉全部类型。
  // server 端和 useUserData 都已按类型分摊 limit，单查询即可保证每类型
  // 各拿 limit 条，互不抢占。不再需要 7 个并行查询。
  const queryLimit = limit ?? 200;
  const queriedTypes = useMemo(
    () => (filterTypes && filterTypes.length > 0 ? filterTypes : MY_CONTENT_USER_DATA_TYPES),
    [filterTypes]
  );

  // Re-read listSyncMappings after put/remove/clear/hydrate without render writes.
  const mappingVersion = useSyncExternalStore(
    subscribeSyncMappingVersion,
    getSyncMappingVersion,
    () => 0
  );

  const {
    data: localRecords,
    loading: localLoading,
    reload: localReload,
  } = useUserData(queriedTypes, "local", queryLimit, {
    localOnly: true,
    partialDataStrategy: "hydrated-cache",
    remoteSummary: true,
  });

  const {
    data: accountRecords,
    loading: accountLoading,
    reload: accountReload,
  } = useUserData(queriedTypes, userId, queryLimit, {
    partialDataStrategy: "hydrated-cache",
    remoteSummary: true,
  });

  useEffect(() => {
    try {
      const db = getDb();
      if (db) {
        bindSyncMappingClientDb(db);
      }
    } catch {
      /* getDb may throw in non-browser test hosts */
    }
    void ensureSyncMappingsHydrated().catch(() => {
      /* hydrate best-effort; list stays empty until next attempt */
    });
  }, [userId]);

  const records = useMemo(() => {
    if (!hasUser) return localRecords as UserContentRecord[];
    const mappings = listSyncMappings({ accountUserId: userId });
    return deduplicateContentRecordsWithMappings(
      [...(localRecords as UserContentRecord[]), ...(accountRecords as UserContentRecord[])],
      mappings,
    );
    // mappingVersion included because dedup recompute depends on it.
  }, [localRecords, accountRecords, hasUser, userId, mappingVersion]);

  const loading = hasUser ? localLoading || accountLoading : localLoading;

  // 下拉刷新：本地窗口与账号窗口一起重拉（不改游标、不清空旧数据）。
  const reload = useCallback(async () => {
    await Promise.all([localReload(), hasUser ? accountReload() : Promise.resolve()]);
  }, [localReload, accountReload, hasUser]);

  const spaceNameById = useMemo(
    () =>
      new Map(
        memberSpaces.map((space) => [space.spaceId, space.spaceName || space.spaceId] as const),
      ),
    [memberSpaces],
  );

  const items = useMemo(
    () =>
      buildMyContentItemsFromUserData(
        records as any,
        currentServer,
        spaceNameById,
        t("homeActions.myAppsTitle", "我的应用"),
        t("homeTabs.myContent", "我的内容"),
      ),
    [records, currentServer, spaceNameById, t],
  );

  useEffect(() => {
    if (!hasUser || loading) return;
    if (!isDebugFlagEnabled("debugPerf")) return;
    if (typeof window === "undefined") return;
    const perf = window.__sidebarPerfTiming;
    perf?.measure("my_content_items_ready");
    console.debug(
      `[SIDEBAR-PERF] my_content_items_ready: ${((perf?.marks["my_content_items_ready"] ?? 0) - (perf?.marks["mount"] ?? 0)).toFixed(1)}ms since mount`,
    );
  }, [hasUser, loading]);

  useEffect(() => {
    if (loading) return;
    const mappings = hasUser ? listSyncMappings({ accountUserId: userId }) : [];
    localFirstLog("content.hydrate", {
      mergedCount: records.length,
      hasUser: hasUser ? 1 : 0,
    });
  }, [loading, hasUser, userId, records.length]);

  useEffect(() => {
    if (shouldDebugLog) {
      const appLikeRecords = (records as any[]).filter((record) => isUserContentAppRecord(record));
      const appItems = items.filter((item) => item.type === DataType.APP);
      console.debug("[my-content] merged items", {
        userId,
        mergedRecords: records.length,
        appLikeRecords: appLikeRecords.length,
        builtAppItems: appItems.length,
        memberships: memberSpaces.length,
        totalItems: items.length,
      });
    }
  }, [records, memberSpaces.length, items, shouldDebugLog, userId]);

  return { items, loading, reload };
}