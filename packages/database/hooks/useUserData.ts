import { useRuntimeSnapshot } from "app/stateViews/runtime";
// database/hooks/useUserData.ts
import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { toast } from "app/utils/toast";

import { DataType } from "create/types";
import { useAppDispatch } from "app/store";
import {
  getItemKey,
  getUserDataItemTimestamp,
  mergeAndDedupUserData,
} from "../userDataMerge";
import { isTombstoneRecord } from "../tombstones";
import {
  clearChangeLogCursor,
  fetchIncrementalUserChanges,
  fetchStreamHeadSeq,
  hasChangeLogCursorStorage,
  isEligibleForUserChangeLogSync,
  readChangeLogCursor,
  writeChangeLogCursor,
} from "../sync/changeLogSyncClient";
import {
  createDebouncedHintCatchUp,
  subscribeSyncHintWake,
} from "../sync/syncRealtimeBridge";
import { getUserDataLoadDecision } from "../userDataLoadDecision";

import { fetchUserDataThunk } from "../actions/fetchUserData";
import { cacheMergedUserDataThunk } from "../actions/cacheMergedUserData";
import { noloQueryRequest } from "../client/queryRequest";
import { applyPendingPinnedOverrides } from "../pendingPinnedOverrides";
import {
  isLocalUserDataUpdateEvent,
  readUserDataUpdateDetail,
  subscribeUserDataUpdated,
  type UserDataUpdateDetail,
} from "../userDataEvents";

interface BaseItem {
  id?: string;
  type?: DataType | string;
  updatedAt?: string | number;
  created?: string | number;
  userId?: string;
  [key: string]: unknown;
}

const isBaseItem = (value: unknown): value is BaseItem =>
  value !== null && typeof value === "object";

interface FetchState {
  loading: boolean;
  error: Error | null;
  data: BaseItem[];
  /**
   * 这份 state 属于哪次查询身份（effectiveUserId + 类型 + 服务器 + 模式）。
   * 账号切换瞬间 state 仍是旧账号的，必须靠它判定「不属于当前身份」并立刻
   * 返回空数组，绝不能把上一账号的文档/文件条目透给新账号。
   */
  identityKey: string;
}

/**
 * 查询身份键：写到 state 上的所有权凭证。
 * 与 `useOwnedDialogPages` 的 `sameIdentity` 同一思路（state 自带身份，
 * 渲染时比对，不匹配就当没有数据）。
 */
export const resolveUserDataIdentityKey = ({
  effectiveUserId,
  typesKey,
  serverKey,
  localOnly,
  trashOnly,
  remoteSummary,
  partialDataStrategy,
}: {
  effectiveUserId: string;
  typesKey: string;
  serverKey: string;
  localOnly: boolean;
  trashOnly: boolean;
  remoteSummary: boolean;
  partialDataStrategy: PartialDataStrategy;
}): string =>
  JSON.stringify([
    effectiveUserId,
    typesKey,
    serverKey,
    localOnly ? 1 : 0,
    trashOnly ? 1 : 0,
    remoteSummary ? 1 : 0,
    partialDataStrategy,
  ]);

/**
 * 本次 loadData run 的写回是否仍应生效：
 * 期间又发起了新 run（代次变化）或查询身份已变（账号切换）都必须丢弃。
 */
export const shouldCommitUserDataWrite = ({
  runSeq,
  latestSeq,
  runIdentity,
  currentIdentity,
}: {
  runSeq: number;
  latestSeq: number;
  runIdentity: string;
  currentIdentity: string;
}): boolean => runSeq === latestSeq && runIdentity === currentIdentity;

/**
 * 渲染边界：state 不属于当前查询身份时返回空视图（不泄漏上一账号数据）。
 */
export const selectIdentityBoundUserData = ({
  stateIdentity,
  currentIdentity,
  data,
  loading,
  error,
}: {
  stateIdentity: string;
  currentIdentity: string;
  data: BaseItem[];
  loading: boolean;
  error: Error | null;
}): { data: BaseItem[]; loading: boolean; error: Error | null } =>
  stateIdentity === currentIdentity
    ? { data, loading, error }
    : { data: [], loading: true, error: null };

/**
 * 对外返回值：`identityKey` 是实现细节（state 的所有权凭证），不暴露给调用方。
 */
interface UseUserDataReturn extends Omit<FetchState, "identityKey"> {
  reload: () => Promise<void>;
  clearCache: () => void;
}

interface UseUserDataOptions {
  allowPartialData?: boolean;
  partialDataStrategy?: PartialDataStrategy;
  remoteSummary?: boolean;
  /**
   * ponytail: recycle bin uses the same fetch + merge path, just keeps
   * only tombstoned records instead of dropping them.
   */
  trashOnly?: boolean;
  /**
   * When true, always query the device-local "local" owner and never
   * fall back to the active account or remote servers. This keeps local
   * records visible after login without leaking them across accounts.
   */
  localOnly?: boolean;
}

export type PartialDataStrategy = "always" | "never" | "hydrated-cache";

const shouldDebugUserData =
  typeof window !== "undefined" &&
  !!window.location &&
  typeof window.location.hostname === "string" &&
  /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);

const summarizeItemsByType = (items: BaseItem[]): Record<string, number> => {
  return items.reduce<Record<string, number>>((acc, item) => {
    const key =
      (typeof item.type === "string" && item.type.trim()) ||
      (typeof item.appKey === "string" && item.appKey.startsWith("app-") ? DataType.APP : "unknown");
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
};

const summarizeAppKeys = (items: BaseItem[]): string[] => {
  return items
    .filter((item) => {
      const candidates = [item.dbKey, item.contentKey, item.appKey];
      return candidates.some(
        (candidate) => typeof candidate === "string" && candidate.startsWith("app-")
      );
    })
    .slice(0, 12)
    .map(
      (item) =>
        item.dbKey ??
        item.contentKey ??
        item.appKey ??
        item.appId ??
        item.id
    )
    .filter((candidate): candidate is string => typeof candidate === "string");
};

const isUserDataPerfEnabled = (): boolean => {
  if (typeof window === "undefined") return false;
  try {
    return typeof window.localStorage !== "undefined" && window.localStorage.getItem("debugPerf") === "1";
  } catch {
    return false;
  }
};

const __udPerf = isUserDataPerfEnabled()
  ? ((window as any).__userDataPerf ??= {
      marks: {} as Record<string, number>,
      start(label: string) { this.marks[label] = performance.now(); },
      end(label: string) {
        const t = this.marks[label];
        if (t !== undefined) {
          const ms = performance.now() - t;
          console.debug(`[USERDATA-PERF] ${label}: ${ms.toFixed(1)}ms`);
          delete this.marks[label];
        }
      },
    })
  : null;

const debugUserData = (
  phase: string,
  payload: Record<string, unknown>
) => {
  if (!shouldDebugUserData) return;
  console.debug(`[useUserData] ${phase}`, payload);
};

export const buildUserDataHydrationKey = ({
  userId,
  typesKey,
  serverKey,
}: {
  userId: string;
  typesKey: string;
  serverKey: string;
}): string => `nolo-user-data-hydrated:${userId}:${typesKey}:${serverKey}`;

export const buildUserDataTombstoneSafeHydrationKey = ({
  userId,
  typesKey,
  serverKey,
}: {
  userId: string;
  typesKey: string;
  serverKey: string;
}): string =>
  `nolo-user-data-hydrated:v2:summary-tombstone-safe:${userId}:${typesKey}:${serverKey}`;

const readHydratedUserDataCacheFlag = (hydrationKey: string): boolean => {
  if (typeof window === "undefined" || !hydrationKey) return false;
  try {
    return window.localStorage.getItem(hydrationKey) === "1";
  } catch {
    return false;
  }
};

const markHydratedUserDataCacheFlag = (hydrationKey: string) => {
  if (typeof window === "undefined" || !hydrationKey) return;
  try {
    window.localStorage.setItem(hydrationKey, "1");
  } catch {
    // Best-effort local UI optimization only.
  }
};

export const shouldUsePartialLocalData = ({
  strategy,
  hasHydratedCache,
  localItemCount,
}: {
  strategy: PartialDataStrategy;
  hasHydratedCache: boolean;
  localItemCount: number;
}): boolean => {
  if (strategy === "never") return false;
  if (strategy === "hydrated-cache") {
    return hasHydratedCache && localItemCount > 0;
  }
  return true;
};

export const resolveEffectiveUserId = ({
  requestedUserId,
  currentUserId,
  currentToken,
  localOnly,
}: {
  requestedUserId: string;
  currentUserId?: string | null;
  currentToken?: string | null;
  localOnly?: boolean;
}): string => {
  if (localOnly) return "local";
  if (requestedUserId === "local" && currentToken && currentUserId) {
    return currentUserId;
  }
  return requestedUserId;
};

const withServerOrigin = (items: BaseItem[], serverOrigin: string) =>
  items.map((item) => ({
    ...item,
    serverOrigin,
  }));

const extractRemoteItems = async (
  response: Response,
  serverOrigin: string
): Promise<BaseItem[]> => {
  const data: unknown = await response.json();
  const envelope = data && typeof data === "object" && "data" in data ? data.data : undefined;
  const nested = envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : undefined;
  const items = Array.isArray(nested) ? nested.filter(isBaseItem) : [];
  return withServerOrigin(items, serverOrigin);
};

export type RemoteUserDataResult = { data: { data: BaseItem[] }; ok: boolean };

export const getItemTimestamp = (dataItem: BaseItem): number =>
  getUserDataItemTimestamp(dataItem);

/**
 * Deterministic comparator: newest updatedAt first, tie-broken by entity key
 * (contentKey/dbKey/...) so equal-timestamp items keep a stable order across
 * the progressive-merge setStates in loadData. Without the tie-breaker, rows
 * sharing a timestamp reshuffle on every setState (the "乱跳" bug).
 */
const byTimestampThenKey = (a: BaseItem, b: BaseItem) =>
  getItemTimestamp(b) - getItemTimestamp(a) ||
  (getItemKey(a) ?? "").localeCompare(getItemKey(b) ?? "");

/**
 * Apply limit per type when multiple types are queried, so a high-volume
 * type cannot starve low-volume types. Single-type queries use a plain
 * slice. The input must already be sorted (byTimestampThenKey).
 */
const applyPerTypeLimit = (
  sorted: BaseItem[],
  limit: number,
  types: DataType[],
): BaseItem[] => {
  if (types.length <= 1) return sorted.slice(0, limit);
  const byType = new Map<string, BaseItem[]>();
  for (const item of sorted) {
    const t = item.type ?? "unknown";
    const bucket = byType.get(t);
    if (bucket) bucket.push(item);
    else byType.set(t, [item]);
  }
  const result: BaseItem[] = [];
  for (const type of types) {
    const bucket = byType.get(type);
    if (bucket) result.push(...bucket.slice(0, limit));
  }
  return result;
};

export const mergeAndDedupData = (
  localData: BaseItem[],
  remoteResults: unknown[],
  options: { includeDeleted?: boolean } = {}
): BaseItem[] =>
  mergeAndDedupUserData(localData, remoteResults, options) as BaseItem[];

const loadRemoteUserData = async ({
  serverOrigin,
  queryUserId,
  types,
  limit,
  summary,
  authToken,
  since,
}: {
  serverOrigin: string;
  queryUserId: string;
  types: DataType[];
  limit: number;
  summary?: boolean;
  authToken?: string | null;
  since?: number;
}): Promise<RemoteUserDataResult> => {
  try {
    const response = await noloQueryRequest({
      server: serverOrigin,
      queryUserId,
      authToken,
      options: {
        limit,
        condition: { type: types, includeDeleted: true, ...(summary ? { summary: true } : {}) },
        ...(since ? { since } : {}),
      },
    });
    if (!response.ok) {
      return { data: { data: [] }, ok: false };
    }
    return { data: { data: await extractRemoteItems(response, serverOrigin) }, ok: true };
  } catch {
    return { data: { data: [] }, ok: false };
  }
};

export function useUserData(
  types: DataType | DataType[],
  userId: string,
  limit: number,
  options: UseUserDataOptions = {}
): UseUserDataReturn {
  const dispatch = useAppDispatch();
  const { currentUserId, currentToken, currentServer } = useRuntimeSnapshot();
  const partialDataStrategy = useMemo<PartialDataStrategy>(() => {
    if (options.partialDataStrategy) return options.partialDataStrategy;
    return options.allowPartialData ?? true ? "always" : "never";
  }, [options.allowPartialData, options.partialDataStrategy]);
  const remoteSummary = options.remoteSummary === true;

  const [{ loading, error, data, identityKey: stateIdentityKey }, setState] = useState<FetchState>({
    loading: true,
    error: null,
    data: [],
    // 初始为「无身份」：首次加载提交前渲染边界一律给空（与旧行为一致）。
    identityKey: "",
  });

  const typeArray = useMemo(
    () => (Array.isArray(types) ? types : [types]),
    [types]
  );
  const typesKey = useMemo(() => typeArray.join(","), [typeArray]);

  const loadingRef = useRef(false);
  const pendingRefreshRef = useRef(false);
  /**
   * 上一次成功发起加载用的「查询身份键」。
   * 必须与 `currentIdentityKey` 是同一真源（含 trashOnly / localOnly /
   * remoteSummary / partialDataStrategy），否则同一实例切到回收站等模式时
   * 会被误判成「参数未变」而 skip，界面永远卡在空数据 + loading。
   */
  const previousIdentityRef = useRef("");

  const localOnly = options.localOnly === true;

  const effectiveUserId = useMemo(
    () =>
      resolveEffectiveUserId({
        requestedUserId: userId,
        currentUserId,
        currentToken,
        localOnly,
      }),
    [userId, currentToken, currentUserId, localOnly]
  );
  const homeServer = useMemo(
    () =>
      typeof currentServer === "string"
        ? currentServer.trim().replace(/\/+$/, "")
        : "",
    [currentServer]
  );
  const serverKey = homeServer;

  // ── Incremental sync cursor (fallback for non-change-log queries) ──
  // Tracks the newest updatedAt timestamp returned by the authoritative home
  // server so fallback queries can pass `since` when change-log sync is
  // unavailable or ineligible (e.g., DataType.APP or older self-hosted nodes).
  const syncCursorKey = useMemo(() => {
    if (!effectiveUserId || effectiveUserId === "undefined") return "";
    // v2 for app-inclusive queries triggers a one-time full pull so existing
    // Managed/External Git Apps created before Unified App Catalog projection
    // recover into local-first caches without requiring recreation/redeploy.
    const prefix = typesKey.split(",").includes(DataType.APP) ? "ud-sync:v2" : "ud-sync";
    return `${prefix}:${effectiveUserId}:${typesKey}:${serverKey}`;
  }, [effectiveUserId, typesKey, serverKey]);
  const lastSyncRef = useRef<number | undefined>(undefined);
  // Load/reset cursor in useEffect (not render) to avoid SSR hydration
  // mismatch and to reset when the key changes (user switch, type change).
  useEffect(() => {
    if (!syncCursorKey) {
      lastSyncRef.current = undefined;
      return;
    }
    const stored =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(syncCursorKey)
        : null;
    lastSyncRef.current = stored ? Number(stored) || undefined : undefined;
  }, [syncCursorKey]);
  const hydrationKey = useMemo(() => {
    if (!effectiveUserId || effectiveUserId === "undefined") return "";
    const keyParts = {
      userId: effectiveUserId,
      typesKey,
      serverKey,
    };
    return remoteSummary
      ? buildUserDataTombstoneSafeHydrationKey(keyParts)
      : buildUserDataHydrationKey(keyParts);
  }, [effectiveUserId, remoteSummary, serverKey, typesKey]);

  const clearCache = useCallback(() => {
    previousIdentityRef.current = "";
  }, []);

  // ponytail: 在 loadData 内部 options 会被内部参数 shadow，这里提前把 trashOnly 提取出来。
  const trashOnly = options?.trashOnly === true;

  // ── 查询身份 + run 代次（账号切换竞态防护）────────────────────────────
  const currentIdentityKey = useMemo(
    () =>
      resolveUserDataIdentityKey({
        effectiveUserId,
        typesKey,
        serverKey,
        localOnly,
        trashOnly,
        remoteSummary,
        partialDataStrategy,
      }),
    [
      effectiveUserId,
      typesKey,
      serverKey,
      localOnly,
      trashOnly,
      remoteSummary,
      partialDataStrategy,
    ],
  );
  const identityKeyRef = useRef(currentIdentityKey);
  identityKeyRef.current = currentIdentityKey;
  const runSeqRef = useRef(0);

  // 身份/参数变化：作废在途 run（其写回一律丢弃），并允许新身份立即发起加载。
  // 声明顺序必须在「首次加载 effect」之前，保证先作废旧 run 再发起新的。
  useEffect(() => {
    runSeqRef.current += 1;
    loadingRef.current = false;
    pendingRefreshRef.current = false;
  }, [currentIdentityKey]);

  const loadData = useCallback(async (options?: { forceRefresh?: boolean }) => {
    if (!effectiveUserId || effectiveUserId === "undefined") {
      previousIdentityRef.current = "";
      setState({
        loading: false,
        error: null,
        data: [],
        identityKey: currentIdentityKey,
      });
      return;
    }

    const hydratedCacheReady = readHydratedUserDataCacheFlag(hydrationKey);
    // 参数是否相同 = 查询身份键是否相同（同一真源，不另抄一份维度）。
    const sameParams = previousIdentityRef.current === currentIdentityKey;
    const decision = getUserDataLoadDecision({
      loading: loadingRef.current,
      sameParams,
      forceRefresh: options?.forceRefresh,
    });

    if (decision === "queue") {
      pendingRefreshRef.current = true;
      return;
    }

    if (decision === "skip") {
      return;
    }

    loadingRef.current = true;
    previousIdentityRef.current = currentIdentityKey;
    // ── run 代次 / 身份快照：异步回来后逐次核对，过期写回一律丢弃 ──
    const runSeq = runSeqRef.current + 1;
    runSeqRef.current = runSeq;
    const runIdentity = currentIdentityKey;
    const isCurrentRun = () =>
      shouldCommitUserDataWrite({
        runSeq,
        latestSeq: runSeqRef.current,
        runIdentity,
        currentIdentity: identityKeyRef.current,
      });
    /** 只有仍是当前 run + 当前身份时才写 state（切换账号后绝不覆盖）。 */
    const commit = (next: FetchState | ((prev: FetchState) => FetchState)) => {
      if (!isCurrentRun()) return;
      setState(next as FetchState);
    };
    /**
     * 增量写回：state 属于别的身份（账号刚切换）时先清空 data，
     * 只把「正在加载」的状态带上新身份——旧账号的行绝不随状态沿用。
     */
    const stampRun = (prev: FetchState, patch: Partial<FetchState>): FetchState => ({
      ...prev,
      ...(prev.identityKey === runIdentity ? null : { data: [] as BaseItem[] }),
      ...patch,
      identityKey: runIdentity,
    });
    commit((prev) => stampRun(prev, { loading: true, error: null }));

    __udPerf?.start("local_fetch");

    try {
      __udPerf?.start("total_load");
      const localResults = await dispatch(
        fetchUserDataThunk({
          types: typeArray,
          userId: effectiveUserId,
          includeDeleted: true,
        })
      ).unwrap();
      const localData: BaseItem[] =
        localResults && typeof localResults === "object"
          ? Object.values(localResults).flatMap((value) =>
              Array.isArray(value) ? value.filter(isBaseItem) : []
            )
          : [];
      debugUserData("local-loaded", {
        userId: effectiveUserId,
        types: typeArray,
        localCount: localData.length,
        localByType: summarizeItemsByType(localData),
        localAppKeys: summarizeAppKeys(localData),
      });

      // ── Incremental sync safety: if the local cache is empty but we have a
      // sync cursor, the cache was likely cleared (new device, eviction, etc).
      // Fall back to full fetch by clearing the cursor for this load only.
      let effectiveSince = lastSyncRef.current;
      if (effectiveSince && localData.length === 0) {
        effectiveSince = undefined;
      }

      if (localOnly || (userId === "local" && !currentToken)) {
        const sortedLocalData = [...localData]
          .filter((item) => !isTombstoneRecord(item))
          .sort(byTimestampThenKey);
        const limitedLocalData = applyPendingPinnedOverrides(
          applyPerTypeLimit(sortedLocalData, limit, typeArray),
          getItemKey,
        );

        commit({
          loading: false,
          error: null,
          data: limitedLocalData,
          identityKey: runIdentity,
        });
        if (isCurrentRun()) loadingRef.current = false;
        return;
      }

      const sortedInitialLocalData = [...localData]
        .filter((item) => !isTombstoneRecord(item))
        .sort(byTimestampThenKey);
      // 重放 in-flight 乐观 pinned（防抖刷新先于远端 patch 往返完成时，
      // 防止条目在 pin 区/普通区之间抖回）。
      const limitedInitialLocalData = applyPendingPinnedOverrides(
        applyPerTypeLimit(sortedInitialLocalData, limit, typeArray),
        getItemKey,
      );

      if (
        shouldUsePartialLocalData({
          strategy: partialDataStrategy,
          hasHydratedCache: hydratedCacheReady,
          localItemCount: limitedInitialLocalData.length,
        })
      ) {
        commit((prev) =>
          stampRun(prev, { data: limitedInitialLocalData, loading: true }),
        );
      } else {
        // 对于冷缓存或明确禁用 partial data 的场景，继续等完整 merge 后再替换，
        // 避免首次进入时空列表/错位列表带来的明显闪烁。
        commit((prev) => stampRun(prev, { loading: true }));
      }

      __udPerf?.end("local_fetch");
      __udPerf?.start("remote_fetch");
      const remoteFetchStartedAt = Date.now();

      const canUseChangeLogSync =
        Boolean(homeServer) &&
        !localOnly &&
        !trashOnly &&
        Boolean(currentToken) &&
        hasChangeLogCursorStorage() &&
        isEligibleForUserChangeLogSync(typeArray, effectiveUserId, currentUserId);
      const changeLogScopeKey = `${typesKey}:${remoteSummary ? "summary" : "full"}`;
      let pendingCursorUpdate: {
        seq: number;
        epoch: number;
        fromDelta: boolean;
        truncated: boolean;
      } | null = null;

      const isResultTruncated = (items: BaseItem[]): boolean =>
        items.length > 0 &&
        (typeArray.length > 1
          ? typeArray.some((t) => items.filter((r) => r.type === t).length >= limit)
          : items.length >= limit);

      let remoteResult: RemoteUserDataResult | null = null;
      if (homeServer) {
        const cursorParams = {
          serverOrigin: homeServer,
          stream: "user" as const,
          streamId: effectiveUserId,
          scopeKey: changeLogScopeKey,
        };
        let forceFullResync = false;

        // Warm O(delta) path against the single authoritative home server.
        if (canUseChangeLogSync && localData.length > 0) {
          const storedCursor = readChangeLogCursor(cursorParams);
          if (storedCursor) {
            const delta = await fetchIncrementalUserChanges<BaseItem>({
              serverOrigin: homeServer,
              authToken: currentToken,
              afterSeq: storedCursor.seq,
              expectedEpoch: storedCursor.epoch,
              types: typeArray,
            });
            if (delta.status === "ok") {
              pendingCursorUpdate = {
                seq: delta.latestSeq,
                epoch: delta.epoch,
                fromDelta: true,
                truncated: false,
              };
              remoteResult = { data: { data: delta.items }, ok: true };
            } else if (delta.status === "resync_required") {
              clearChangeLogCursor(cursorParams);
              lastSyncRef.current = undefined;
              if (syncCursorKey && typeof localStorage !== "undefined") {
                localStorage.removeItem(syncCursorKey);
              }
              forceFullResync = true;
            }
            // Fall through to single-server bootstrap query on resync_required / unsupported / transient error
          }
        }

        // Cold bootstrap or full resync: capture headOnly=1 BEFORE full pull so headSeq <= snapshotSeq
        // (guarantees at-least-once replay of any mutation committed concurrently with the snapshot).
        if (!remoteResult) {
          const headBeforeBootstrap = canUseChangeLogSync
            ? await fetchStreamHeadSeq({
                serverOrigin: homeServer,
                authToken: currentToken,
                stream: "user",
              })
            : null;

          remoteResult = await loadRemoteUserData({
            serverOrigin: homeServer,
            queryUserId: effectiveUserId,
            authToken: currentToken,
            types: typeArray,
            limit,
            summary: remoteSummary,
            since: forceFullResync ? undefined : effectiveSince,
          });
          if (remoteResult.ok && headBeforeBootstrap?.ok) {
            const items = Array.isArray(remoteResult.data?.data) ? remoteResult.data.data : [];
            pendingCursorUpdate = {
              seq: headBeforeBootstrap.seq,
              epoch: headBeforeBootstrap.epoch,
              fromDelta: false,
              truncated: isResultTruncated(items),
            };
          }
        }
      }

      const remoteResults = remoteResult ? [remoteResult] : [];
      const remoteRecords = Array.isArray(remoteResult?.data?.data)
        ? remoteResult.data.data
        : [];
      debugUserData("remote-loaded", {
        userId: effectiveUserId,
        server: homeServer,
        count: remoteRecords.length,
        byType: summarizeItemsByType(remoteRecords),
        appKeys: summarizeAppKeys(remoteRecords),
      });

      __udPerf?.end("remote_fetch");
      __udPerf?.start("merge");
      const mergedDataWithDeleted = mergeAndDedupData(localData, remoteResults, {
        includeDeleted: true,
      });
      const mergedData = trashOnly
        ? mergedDataWithDeleted.filter((item) => isTombstoneRecord(item))
        : mergedDataWithDeleted.filter((item) => !isTombstoneRecord(item));
      const sortedData = [...mergedData].sort(byTimestampThenKey);
      const limitedData = applyPendingPinnedOverrides(
        applyPerTypeLimit(sortedData, limit, typeArray),
        getItemKey,
      );
      debugUserData("merged", {
        userId: effectiveUserId,
        mergedCount: mergedData.length,
        mergedByType: summarizeItemsByType(mergedData),
        mergedAppKeys: summarizeAppKeys(mergedData),
        limitedCount: limitedData.length,
        limitedByType: summarizeItemsByType(limitedData),
        limitedAppKeys: summarizeAppKeys(limitedData),
      });

      commit({
        loading: false,
        error: null,
        data: limitedData,
        identityKey: runIdentity,
      });
      __udPerf?.end("merge");
      __udPerf?.end("total_load");

      // ── Update incremental sync cursors ──
      const remoteSucceeded = Boolean(remoteResult?.ok);
      const persistChangeLogCursor = () => {
        if (!isCurrentRun() || !remoteSucceeded || !homeServer || !pendingCursorUpdate) return;
        if (!pendingCursorUpdate.fromDelta && pendingCursorUpdate.truncated) return;
        writeChangeLogCursor({
          serverOrigin: homeServer,
          stream: "user",
          streamId: effectiveUserId,
          scopeKey: changeLogScopeKey,
          seq: pendingCursorUpdate.seq,
          epoch: pendingCursorUpdate.epoch,
        });
      };
      if (remoteSucceeded && remoteRecords.length > 0 && !isResultTruncated(remoteRecords)) {
        const newest = remoteRecords.reduce(
          (max, item) => Math.max(max, getItemTimestamp(item)),
          0,
        );
        if (newest > 0) {
          const safeCursor = Math.max(1, Math.min(newest, remoteFetchStartedAt) - 1000);
          lastSyncRef.current = safeCursor;
          if (syncCursorKey && typeof localStorage !== "undefined") {
            localStorage.setItem(syncCursorKey, String(safeCursor));
          }
        }
      }

      // 不阻塞首屏渲染：setState 之后才异步写 LevelDB 缓存
      // hydration flag 等 cache 写成功后再打，避免标志提前但缓存未就绪。
      // 即使 summary 模式也要把远端墓碑写回本地，否则下次本地 partial 渲染会闪现
      // 已被远端删除的活记录。显式 restore 是同类事实，也必须写回本地覆盖旧墓碑。
      const canMarkHydratedCache = !remoteSummary || remoteSucceeded;
      const recordsToCache = mergedDataWithDeleted;
      if (recordsToCache.length > 0) {
        const cachePromise = dispatch(cacheMergedUserDataThunk({ records: recordsToCache })).unwrap();
        cachePromise
          .then((cacheRes) => {
            // 若本地 IndexedDB 写入失败（如 QuotaExceededError），绝不推进增量游标，防止未落盘记录永久丢失
            if (cacheRes && cacheRes.failedCount > 0) {
              console.warn("[useUserData] Skipping sync cursor advance due to local cache write failures", {
                failedCount: cacheRes.failedCount,
              });
              return;
            }
            persistChangeLogCursor();
            if (canMarkHydratedCache && partialDataStrategy === "hydrated-cache" && hydrationKey) {
              markHydratedUserDataCacheFlag(hydrationKey);
            }
          })
          .catch((cacheError: unknown) => {
            console.warn("[useUserData] Failed to persist merged user data cache", cacheError);
          });
      } else {
        persistChangeLogCursor();
        if (canMarkHydratedCache && partialDataStrategy === "hydrated-cache" && hydrationKey) {
          markHydratedUserDataCacheFlag(hydrationKey);
        }
      }
    } catch (err) {
      const error =
        err instanceof Error
          ? err
          : new Error(String(err) || "Unknown error occurred");
      toast.error("加载数据失败，请检查网络或稍后重试");

      commit((prev) => stampRun(prev, { loading: false, error }));
    } finally {
      if (isCurrentRun()) {
        loadingRef.current = false;
        if (pendingRefreshRef.current) {
          pendingRefreshRef.current = false;
          void loadData({ forceRefresh: true });
        }
      }
    }
  }, [
    typesKey,
    effectiveUserId,
    serverKey,
    hydrationKey,
    limit,
    dispatch,
    currentUserId,
    currentToken,
    userId,
    typeArray,
    partialDataStrategy,
    remoteSummary,
    homeServer,
    syncCursorKey,
    trashOnly,
    localOnly,
    currentIdentityKey,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    let refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    /** 乐观应用一次变更载荷，然后防抖触发权威重载。 */
    const applyUpdate = (detail: UserDataUpdateDetail | undefined) => {
      // 乐观移除：删除事件携带 deletedDbKey 时，立即从当前 data 中剔除该记录，
      // 不等 loadData 远端往返完成。loadData(forceRefresh) 在后台收敛权威状态。
      const deletedDbKey = detail?.deletedDbKey;
      if (typeof deletedDbKey === "string" && deletedDbKey.trim().length > 0) {
        setState((prev) => {
          if (!prev.data.some((item) => getItemKey(item) === deletedDbKey)) {
            return prev;
          }
          return {
            ...prev,
            data: prev.data.filter((item) => getItemKey(item) !== deletedDbKey),
          };
        });
      }
      // 乐观字段更新：事件携带 patchedRecord 时，立即把 changes 合并进命中
      // 记录（用于 pin 置顶等需要同步反映到 FLIP/排序的场景），不等待远端
      // patch 往返。失败回滚由调用方再发一次携带旧值的事件完成。
      const patched = detail?.patchedRecord;
      const patchedKey =
        patched && typeof patched.dbKey === "string" && patched.dbKey.trim().length > 0
          ? patched.dbKey
          : null;
      if (patchedKey && patched?.changes && typeof patched.changes === "object") {
        const changes = patched.changes;
        setState((prev) => {
          let touched = false;
          const nextData = prev.data.map((item) => {
            if (getItemKey(item) !== patchedKey) return item;
            touched = true;
            return { ...item, ...changes };
          });
          return touched ? { ...prev, data: nextData } : prev;
        });
      }
      if (refreshDebounceTimer) {
        clearTimeout(refreshDebounceTimer);
      }
      refreshDebounceTimer = setTimeout(() => {
        refreshDebounceTimer = null;
        clearCache();
        void loadData({ forceRefresh: true });
      }, 150);
    };

    // 浏览器 DOM 事件通道（兼容仍只派发 CustomEvent 的既有调用方）。
    // 同进程发射（emitUserDataUpdated）已由下方订阅中心处理，这里跳过避免重复。
    const refresh = (event: Event) => {
      if (isLocalUserDataUpdateEvent(event)) return;
      applyUpdate(readUserDataUpdateDetail(event));
    };
    // DOM 事件通道可用性：RN/Hermes 没有 window / addEventListener，
    // 直接调用会崩，必须先探测（跨端订阅中心不依赖它）。
    const domEventsUnavailable =
      typeof window === "undefined" ||
      typeof window.addEventListener !== "function" ||
      typeof window.removeEventListener !== "function";

    if (!domEventsUnavailable) window.addEventListener("nolo-user-data-updated", refresh);
    // 跨端订阅中心：RN/Hermes 没有 DOM 事件总线，这是原生端刷新生效的通道。
    const unsubscribe = subscribeUserDataUpdated(applyUpdate);

    return () => {
      if (refreshDebounceTimer) {
        clearTimeout(refreshDebounceTimer);
      }
      unsubscribe();
      if (!domEventsUnavailable) window.removeEventListener("nolo-user-data-updated", refresh);
    };
  }, [clearCache, loadData]);

  // 渲染边界：state 不属于当前查询身份（账号已切换）时立刻给空，
  // 绝不把上一账号的文档/文件条目透给新账号。
  const bounded = selectIdentityBoundUserData({
    stateIdentity: stateIdentityKey,
    currentIdentity: currentIdentityKey,
    data,
    loading,
    error,
  });

  // A2-Thin Phase 5F: wake up immediately on ~50-byte `sync_hint` SSE frames for this user
  // so changes written on another device sync in O(delta) without polling delay.
  useEffect(() => {
    if (localOnly || trashOnly || !currentToken || !effectiveUserId || effectiveUserId === "local") return;
    if (!isEligibleForUserChangeLogSync(typeArray, effectiveUserId, currentUserId)) return;
    if (!homeServer || !typesKey) return;
    const scopeKey = `${typesKey}:${remoteSummary ? "summary" : "full"}`;
    const debounced = createDebouncedHintCatchUp({
      streamKind: "user",
      streamId: effectiveUserId,
      getLocalCursor: () =>
        readChangeLogCursor({ serverOrigin: homeServer, stream: "user", streamId: effectiveUserId, scopeKey }),
      onCatchUp: () => {
        void loadData({ forceRefresh: true });
      },
      debounceMs: 150,
    });
    const unsub = subscribeSyncHintWake(debounced.onHint);
    return () => {
      unsub();
      debounced.dispose();
    };
  }, [homeServer, currentToken, currentUserId, effectiveUserId, loadData, localOnly, remoteSummary, trashOnly, typeArray, typesKey]);

  /**
   * 显式刷新：必须带 `forceRefresh`，否则同参数空闲态会在
   * `getUserDataLoadDecision` 处判定为 "skip"，下拉刷新变成空操作
   * （纯本地用户与已登录用户的窗口都刷不动）。
   */
  const reload = useCallback(() => loadData({ forceRefresh: true }), [loadData]);

  return { ...bounded, reload, clearCache };
}
