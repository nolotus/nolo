import { useRuntimeRemoteServers, useRuntimeSnapshot } from "app/stateViews/runtime";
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
  /** 尚未在途、未失败且游标未耗尽的可立即拉取来源数。 */
  idlePendingSourceCount?: number;
  /**
   * 游标快照：任一笔源游标推进（含耗尽为 null）时变化。
   * 展示层据此判断自动续页「这一轮是否真的往前走了」，
   * 不能用过滤/去重后的行数——重复页、被过滤行都会让行数不动却仍在推进。
   */
  cursorKey: string;
  loadMore: (opts?: { retryFailed?: boolean }) => Promise<void>;
  /**
   * 下拉刷新语义：作废在途请求、重置游标后从第一页重拉。
   * 首屏新页成功返回前**绝不清空 `records`**（失败也保留旧行），
   * 成功后原子替换为新一轮首屏结果，再按服务器追加。
   */
  reload: () => Promise<void>;
}

/** `append` = 续页（loadMore）；`replace` = 首屏重拉（reload）。 */
type OwnedDialogLoadMode = "append" | "replace";

/**
 * 按来源服务器分桶的行缓存。
 *
 * 分桶是必需的真值粒度：多服务器刷新时，某个来源失败只能保留**它自己**
 * 的旧行，不能因为另一个来源成功就把整个列表替换掉（否则 B 服务器原本
 * 可见的历史对话会被 A 的首屏结果清空）。
 */
interface OwnedDialogRecordsByServer {
  identityKey: string;
  recordsByServer: Record<string, OwnedDialogSummary[]>;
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
 * 绝不提前丢弃 status / unreadAt / pinned / cybots 等任何下游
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

/**
 * 投影：按服务器稳定顺序（排序后的 servers，未知来源追加在后）合并各桶，
 * 并去掉逐版本重复行。纯函数——同一输入永远得到逐字节相同的输出。
 */
export function projectOwnedDialogRecords(
  recordsByServer: Record<string, readonly OwnedDialogSummary[]>,
  servers: readonly string[],
): OwnedDialogSummary[] {
  const known = [...servers].sort();
  const unknown = Object.keys(recordsByServer)
    .filter((server) => !known.includes(server))
    .sort();
  const merged: OwnedDialogSummary[] = [];
  for (const server of [...known, ...unknown]) {
    const bucket = recordsByServer[server];
    if (bucket && bucket.length > 0) merged.push(...bucket);
  }
  return dedupeOwnedDialogRecords(merged);
}
/** Owned-account remote history only. Never treat this as a complete Work listing. */
export function useOwnedDialogPages(enabled: boolean): OwnedDialogPagesState {
  const { currentUserId, currentToken } = useRuntimeSnapshot();
  const servers = useRuntimeRemoteServers();
  const originsKey = [...servers].sort().join("\n");
  const identityKey = JSON.stringify([enabled, currentUserId, currentToken, originsKey]);
  const [pageState, setPageState] = useState<OwnedDialogRecordsByServer>({
    identityKey,
    recordsByServer: {},
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [pendingSourceCount, setPendingSourceCount] = useState(0);
  const [idlePendingSourceCount, setIdlePendingSourceCount] = useState(0);
  const generation = useRef(0);
  const activeEffect = useRef(0);
  const inFlight = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const pendingReplace = useRef(new Set<string>());
  const cursors = useRef<Map<string, string | null>>(new Map());
  const attempts = useRef(new Map<string, number>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    generation.current += 1;
    inFlight.current = new Set();
    cursors.current = new Map();
    failed.current = new Set();
    pendingReplace.current = new Set();
    attempts.current = new Map();
    timers.current = new Map();
    setPageState({ identityKey, recordsByServer: {} });
    setError(null);
    const count = enabled && currentUserId && currentToken ? servers.length : 0;
    setPendingSourceCount(count);
    setIdlePendingSourceCount(count);
    setHasMore(count > 0);
    setLoading(false);
    const effectId = activeEffect.current + 1;
    activeEffect.current = effectId;
    return () => {
      if (activeEffect.current === effectId) generation.current += 1;
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    };
  }, [enabled, currentUserId, currentToken, originsKey]);

  const runLoad = useCallback(async (opts?: { retryFailed?: boolean; mode?: OwnedDialogLoadMode }) => {
    if (!enabled || !currentUserId || !currentToken || servers.length === 0) return;
    const mode: OwnedDialogLoadMode = opts?.mode ?? "append";
    if (mode === "replace") {
      // 刷新：作废在途请求、重置游标/失败集合，但**不清空已缓存 records**。
      // 旧行保持可见，直到首屏新页成功返回才原子替换（失败则原样保留，并记住
      // 该来源待重试的仍是 replace，避免手动 loadMore({ retryFailed: true }) 错追加）。
      generation.current += 1;
      inFlight.current = new Set();
      cursors.current = new Map();
      failed.current = new Set();
      pendingReplace.current = new Set(servers);
      attempts.current = new Map();
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current = new Map();
      setError(null);
      setPendingSourceCount(servers.length);
      setIdlePendingSourceCount(servers.length);
      setHasMore(true);
      setLoading(true);
    }
    const run = generation.current;
    const updateStatus = () => {
      const pending = servers.filter((server) => !failed.current.has(server) && cursors.current.get(server) !== null);
      const count = pending.length;
      const idleCount = pending.filter((server) => !inFlight.current.has(server)).length;
      setPendingSourceCount(count);
      setIdlePendingSourceCount(idleCount);
      setHasMore(count > 0 || failed.current.size > 0);
      setError(failed.current.size ? `${failed.current.size} 个服务器的历史查询失败，可点击下方加载按钮重试。` : null);
      setLoading(inFlight.current.size > 0);
    };
    const fetchSource = async (server: string): Promise<void> => {
      if (run !== generation.current || inFlight.current.has(server)) return;
      inFlight.current.add(server);
      updateStatus();
      try {
        const page = await fetchOwnedDialogPage({
          server, userId: currentUserId, authToken: currentToken, cursor: cursors.current.get(server) ?? null, limit: 100,
        });
        if (run !== generation.current) return;
        failed.current.delete(server);
        attempts.current.delete(server);
        const timer = timers.current.get(server);
        if (timer !== undefined) clearTimeout(timer);
        timers.current.delete(server);
        cursors.current.set(server, page.nextCursor);
        const shouldReplaceBucket = mode === "replace" || pendingReplace.current.has(server);
        if (shouldReplaceBucket) pendingReplace.current.delete(server);
        // 纯函数更新：只改**本来源**的桶，其余来源（含失败来源的旧缓存）原样保留。
        // 不含任何闭包可变标志 → React Strict Mode 重复调用 updater 结果一致。
        setPageState((previousState) => {
          if (previousState.identityKey !== identityKey) return previousState;
          const previousBucket = previousState.recordsByServer[server] ?? [];
          const nextBucket = shouldReplaceBucket
            ? dedupeOwnedDialogRecords(page.records)
            : dedupeOwnedDialogRecords([...previousBucket, ...page.records]);
          return {
            identityKey,
            recordsByServer: { ...previousState.recordsByServer, [server]: nextBucket },
          };
        });
      } catch (err) {
        if (run !== generation.current) return;
        if (isTerminalOwnedDialogError(err)) {
          // 终态 HTTP 错误（400/401/403/404/410）：立即结束该来源，不做退避重试也不污染错误态
          failed.current.delete(server);
          pendingReplace.current.delete(server);
          attempts.current.delete(server);
          const timer = timers.current.get(server);
          if (timer !== undefined) clearTimeout(timer);
          timers.current.delete(server);
          cursors.current.set(server, null);
          return;
        }
        failed.current.add(server);
        const count = attempts.current.get(server) ?? 0;
        if (count < 2 && !timers.current.has(server)) {
          const timer = setTimeout(() => {
            timers.current.delete(server);
            if (run !== generation.current || !failed.current.has(server)) return;
            attempts.current.set(server, count + 1);
            void fetchSource(server);
          }, count === 0 ? 2000 : 4000);
          timers.current.set(server, timer);
        }
      } finally {
        if (run === generation.current) {
          inFlight.current.delete(server);
          updateStatus();
        }
      }
    };
    const origins = [...servers].sort().filter((server) =>
      !inFlight.current.has(server) && (failed.current.has(server) ? opts?.retryFailed !== false : cursors.current.get(server) !== null));
    for (const server of origins) {
      if (failed.current.has(server)) {
        const timer = timers.current.get(server);
        if (timer !== undefined) clearTimeout(timer);
        timers.current.delete(server);
        attempts.current.delete(server);
      }
    }
    await Promise.all(origins.map(fetchSource));
  }, [enabled, currentUserId, currentToken, originsKey, identityKey]);
  /** 续页：保持既有语义（`retryFailed !== false` 时重试失败源）。 */
  const loadMore = useCallback(
    (opts?: { retryFailed?: boolean }) =>
      runLoad({ retryFailed: opts?.retryFailed, mode: "append" }),
    [runLoad],
  );
  /** 下拉刷新：从第一页重拉（旧缓存保留到首屏成功返回）。 */
  const reload = useCallback(() => runLoad({ mode: "replace" }), [runLoad]);
  useEffect(() => {
    if (enabled && currentUserId && currentToken) void loadMore();
  }, [enabled, currentUserId, currentToken, originsKey, loadMore]);
  const tombstones = useSyncExternalStore(
    subscribeSessionTombstones,
    getSessionTombstones,
    getEmptySessionTombstones,
  );
  const sameIdentity = pageState.identityKey === identityKey;
  const records = useMemo(
    () => {
      if (!sameIdentity) return [];
      const projected = projectOwnedDialogRecords(pageState.recordsByServer, servers);
      if (tombstones.size === 0) return projected;
      return projected.filter((record) => {
        const key = record.contentKey || record.dbKey;
        return !key || !tombstones.has(key);
      });
    },
    [sameIdentity, pageState.recordsByServer, servers, tombstones],
  );
  const cursorKey = sameIdentity
    ? JSON.stringify([...cursors.current.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : "";
  return { identityKey, records, error: sameIdentity ? error : null,
    loading: sameIdentity && loading, hasMore: sameIdentity && hasMore,
    pendingSourceCount: sameIdentity ? pendingSourceCount : 0,
    idlePendingSourceCount: sameIdentity ? idlePendingSourceCount : 0,
    cursorKey, loadMore, reload };
}
