import { useRuntimeRemoteServer, useRuntimeSnapshot } from "app/stateViews/runtime";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getEmptySessionTombstones,
  getSessionTombstones,
  subscribeSessionTombstones,
} from "../userDataEvents";
import { fetchOwnedDialogPage, isTerminalOwnedDialogError, type OwnedDialogSummary } from "database/client/ownedDialogPage";

export interface OwnedDialogPagesState {
  records: OwnedDialogSummary[];
  identityKey: string;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  pendingSourceCount: number;
  /** 尚未在途、未失败且游标未耗尽的可立即拉取来源数（单机下为 0 或 1）。 */
  idlePendingSourceCount?: number;
  /**
   * 游标快照：游标推进（含耗尽为 null）时变化。
   * 展示层据此判断自动续页「这一轮是否真的往前走了」，
   * 不能用过滤/去重后的行数——重复页、被过滤行都会让行数不动却仍在推进。
   */
  cursorKey: string;
  loadMore: (opts?: { retryFailed?: boolean }) => Promise<void>;
  /**
   * 下拉刷新语义：作废在途请求、重置游标后从第一页重拉。
   * 首屏新页成功返回前**绝不清空 `records`**（失败也保留旧行），
   * 成功后原子替换为新一轮首屏结果。
   */
  reload: () => Promise<void>;
}

/** `append` = 续页（loadMore）；`replace` = 首屏重拉（reload）。 */
type OwnedDialogLoadMode = "append" | "replace";

interface OwnedDialogPageRecordsState {
  identityKey: string;
  records: OwnedDialogSummary[];
}

const canonicalizeValue = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const out: Record<string, unknown> = {};
  for (const [key, entryValue] of entries) out[key] = canonicalizeValue(entryValue);
  return out;
};

/**
 * 严格全字段等价指纹：只去除「所有字段完全一致」的重复摘要，
 * 绝不提前丢弃 status / unreadAt / pinned / agentKeys 等任何下游
 * mergeHistoryItems 会消费的元数据差异。
 */
const recordVersionFingerprint = (record: OwnedDialogSummary): string =>
  JSON.stringify(canonicalizeValue(record));

/**
 * 去掉「逐版本重复行」（同一 key 且同一版本），保持首次出现顺序，幂等。
 * 重复页（同一来源返回已经见过的行）因此不会让列表翻倍，
 * 而同一 key 的新版本仍保留给合并层。
 */
export function dedupeOwnedDialogRecords(
  records: readonly OwnedDialogSummary[],
): OwnedDialogSummary[] {
  const seen = new Set<string>();
  const result: OwnedDialogSummary[] = [];
  for (const record of records) {
    const fingerprint = recordVersionFingerprint(record);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    result.push(record);
  }
  return result;
}

/** Owned-account remote history only (A2-Thin single authoritative server). Never treat this as a complete Work listing. */
export function useOwnedDialogPages(enabled: boolean): OwnedDialogPagesState {
  const { currentUserId, currentToken } = useRuntimeSnapshot();
  const targetServer = useRuntimeRemoteServer();
  const originKey = targetServer ?? "";
  const identityKey = JSON.stringify([enabled, currentUserId, currentToken, originKey]);
  const [pageState, setPageState] = useState<OwnedDialogPageRecordsState>({
    identityKey,
    records: [],
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [pendingSourceCount, setPendingSourceCount] = useState(0);
  const [idlePendingSourceCount, setIdlePendingSourceCount] = useState(0);
  const generation = useRef(0);
  const activeEffect = useRef(0);
  const inFlight = useRef(false);
  const failed = useRef(false);
  const pendingReplace = useRef(false);
  const cursor = useRef<string | null | undefined>(undefined);
  const attempts = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRetryTimer = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };

  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
    cursor.current = undefined;
    failed.current = false;
    pendingReplace.current = false;
    attempts.current = 0;
    clearRetryTimer();
    setPageState({ identityKey, records: [] });
    setError(null);
    const count = enabled && currentUserId && currentToken && targetServer ? 1 : 0;
    setPendingSourceCount(count);
    setIdlePendingSourceCount(count);
    setHasMore(count > 0);
    setLoading(false);
    const effectId = activeEffect.current + 1;
    activeEffect.current = effectId;
    return () => {
      if (activeEffect.current === effectId) generation.current += 1;
      clearRetryTimer();
    };
  }, [enabled, currentUserId, currentToken, originKey]);

  const runLoad = useCallback(async (opts?: { retryFailed?: boolean; mode?: OwnedDialogLoadMode }) => {
    if (!enabled || !currentUserId || !currentToken || !targetServer) return;
    const mode: OwnedDialogLoadMode = opts?.mode ?? "append";
    if (mode === "replace") {
      // 刷新：作废在途请求、重置游标/失败状态，但**不清空已缓存 records**。
      // 旧行保持可见，直到首屏新页成功返回才原子替换（失败则原样保留，并记住
      // 待重试的仍是 replace，避免手动 loadMore({ retryFailed: true }) 错追加）。
      generation.current += 1;
      inFlight.current = false;
      cursor.current = undefined;
      failed.current = false;
      pendingReplace.current = true;
      attempts.current = 0;
      clearRetryTimer();
      setError(null);
      setPendingSourceCount(1);
      setIdlePendingSourceCount(1);
      setHasMore(true);
      setLoading(true);
    }
    const run = generation.current;
    const updateStatus = () => {
      const hasPending = !failed.current && cursor.current !== null;
      const count = hasPending ? 1 : 0;
      const idleCount = hasPending && !inFlight.current ? 1 : 0;
      setPendingSourceCount(count);
      setIdlePendingSourceCount(idleCount);
      setHasMore(hasPending || failed.current);
      setError(failed.current ? "历史查询失败，可点击下方加载按钮重试。" : null);
      setLoading(inFlight.current);
    };
    const fetchPage = async (): Promise<void> => {
      if (run !== generation.current || inFlight.current) return;
      inFlight.current = true;
      updateStatus();
      try {
        const page = await fetchOwnedDialogPage({
          server: targetServer,
          userId: currentUserId,
          authToken: currentToken,
          cursor: cursor.current ?? null,
          limit: 100,
        });
        if (run !== generation.current) return;
        failed.current = false;
        attempts.current = 0;
        clearRetryTimer();
        cursor.current = page.nextCursor;
        const shouldReplace = mode === "replace" || pendingReplace.current;
        if (shouldReplace) pendingReplace.current = false;
        // 纯函数更新：不含闭包可变标志 → React Strict Mode 重复调用 updater 结果一致。
        setPageState((previousState) => {
          if (previousState.identityKey !== identityKey) return previousState;
          const nextRecords = shouldReplace
            ? dedupeOwnedDialogRecords(page.records)
            : dedupeOwnedDialogRecords([...previousState.records, ...page.records]);
          return {
            identityKey,
            records: nextRecords,
          };
        });
      } catch (err) {
        if (run !== generation.current) return;
        if (isTerminalOwnedDialogError(err)) {
          // 终态 HTTP 错误（400/401/403/404/410）：立即结束，不做退避重试也不污染错误态
          failed.current = false;
          pendingReplace.current = false;
          attempts.current = 0;
          clearRetryTimer();
          cursor.current = null;
          return;
        }
        failed.current = true;
        const count = attempts.current;
        if (count < 2 && timer.current === null) {
          timer.current = setTimeout(() => {
            timer.current = null;
            if (run !== generation.current || !failed.current) return;
            attempts.current = count + 1;
            void fetchPage();
          }, count === 0 ? 2000 : 4000);
        }
      } finally {
        if (run === generation.current) {
          inFlight.current = false;
          updateStatus();
        }
      }
    };
    if (inFlight.current) return;
    if (failed.current) {
      if (opts?.retryFailed === false) return;
      clearRetryTimer();
      attempts.current = 0;
    } else if (cursor.current === null) {
      return;
    }
    await fetchPage();
  }, [enabled, currentUserId, currentToken, originKey, identityKey]);

  /** 续页：保持既有语义（`retryFailed !== false` 时重试失败请求）。 */
  const loadMore = useCallback(
    (opts?: { retryFailed?: boolean }) =>
      runLoad({ retryFailed: opts?.retryFailed, mode: "append" }),
    [runLoad],
  );
  /** 下拉刷新：从第一页重拉（旧缓存保留到首屏成功返回）。 */
  const reload = useCallback(() => runLoad({ mode: "replace" }), [runLoad]);
  useEffect(() => {
    if (enabled && currentUserId && currentToken) void loadMore();
  }, [enabled, currentUserId, currentToken, originKey, loadMore]);
  const tombstones = useSyncExternalStore(
    subscribeSessionTombstones,
    getSessionTombstones,
    getEmptySessionTombstones,
  );
  const sameIdentity = pageState.identityKey === identityKey;
  const records = useMemo(
    () => {
      if (!sameIdentity) return [];
      if (tombstones.size === 0) return pageState.records;
      return pageState.records.filter((record) => {
        const key = record.contentKey || record.dbKey;
        return !key || !tombstones.has(key);
      });
    },
    [sameIdentity, pageState.records, tombstones],
  );
  const cursorKey =
    sameIdentity && targetServer && cursor.current !== undefined
      ? JSON.stringify([[targetServer, cursor.current]])
      : "";
  return {
    identityKey,
    records,
    error: sameIdentity ? error : null,
    loading: sameIdentity && loading,
    hasMore: sameIdentity && hasMore,
    pendingSourceCount: sameIdentity ? pendingSourceCount : 0,
    idlePendingSourceCount: sameIdentity ? idlePendingSourceCount : 0,
    cursorKey,
    loadMore,
    reload,
  };
}
