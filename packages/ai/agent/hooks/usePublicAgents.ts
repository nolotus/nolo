import { useCurrentServer } from "app/settings/storeRuntimeServer";
// 文件路径: ai/agent/hooks/usePublicAgents.ts

import { useEffect, useState, useCallback, useRef } from "react";
import { useTranslation } from "app/i18n/react";
import { useAppDispatch } from "app/store";

import type { Agent } from "app/types";
import { useUserId } from "identity";
import { toast } from "app/utils/toast";

import { fetchPublicAgents as fetchLocal } from "ai/agent/hooks/fetchPublicAgents";
import {
  dedupeRemotePublicAgents,
  maskRemoteAgentsByLocalTombstones,
  planPublicAgentCatalogView,
  type PublicAgentFilterOptions,
  type PublicAgentListOptions,
  shouldPruneStalePublicAgentCache as shouldPruneStalePublicAgentCacheImpl,
} from "ai/agent/publicAgentCatalog";
import {
  getPublicAgentId,
  getPublicAgentPruneDbKey,
  matchesPublicAgentIdentifiers,
} from "ai/agent/publicAgentIdentity";
import { cacheMergedUserDataThunk } from "database/actions/cacheMergedUserData";
import { remove } from "database/dbSlice";
import { isTombstoneRecord } from "database/tombstones";
import { isAbortError } from "core/abortError";
import {
  getSSRPublicAgents,
  setSSRPublicAgents,
} from "ai/agent/publicAgentsSSRStore";

/* -------------------------------------------------------------------------- */
/* 类型定义                                                                   */
/* -------------------------------------------------------------------------- */

export interface UsePublicAgentsOptions
  extends PublicAgentFilterOptions,
    PublicAgentListOptions {
  /** Filter agents that include this tool in their tools array */
  /** Return list-card metadata only from remote public-agent APIs. */
  summary?: boolean;
  initialData?: Agent[];
}

interface PublicAgentsState {
  loading: boolean;
  isRefreshing: boolean;
  error: Error | null;
  data: Agent[];
}

/* -------------------------------------------------------------------------- */
/* 删除策略：最低投入档——误删抑制开关                                          */
/* -------------------------------------------------------------------------- */

// 对齐服务端 fetchPublicAgents 的 MAX_LIMIT=100，避免不同入口拼出 limit=500/100/30 打碎 HTTP/CDN 缓存键
const REMOTE_CATALOG_LIMIT_CAP = 100;

export function shouldPruneStalePublicAgentCache({
  searchName,
}: {
  searchName?: string;
}) {
  return shouldPruneStalePublicAgentCacheImpl({ searchName });
}

/* -------------------------------------------------------------------------- */
/* 远程获取（支持 Abort）                                                     */
/* -------------------------------------------------------------------------- */

// 远程请求超时：避免单次请求挂起到浏览器默认超时（数十秒）。
const REMOTE_FETCH_TIMEOUT_MS = 8_000;

function buildPublicAgentsQueryString(options: UsePublicAgentsOptions): string {
  const params = new URLSearchParams();
  if (options.imageOutputOnly) params.set("imageOutputOnly", "1");
  if (typeof options.limit === "number") params.set("limit", String(options.limit));
  if (typeof options.offset === "number" && options.offset > 0) {
    params.set("offset", String(options.offset));
  }
  if (options.searchName) params.set("searchName", options.searchName);
  if (options.sortBy) params.set("sortBy", options.sortBy);
  if (typeof options.summary === "boolean") {
    params.set("summary", options.summary ? "1" : "0");
  }
  if (options.toolName) params.set("toolName", options.toolName);
  if (options.userId) params.set("userId", options.userId);
  return params.toString();
}

async function fetchRemoteAgents(
  serverUrl: string,
  options: UsePublicAgentsOptions,
  signal?: AbortSignal
): Promise<{ data: Agent[]; hasMore?: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  if (signal?.aborted) {
    // 外层 signal 在进入前已取消：立即中止，避免后续 fetch 悬挂
    controller.abort();
  } else {
    signal?.addEventListener("abort", onOuterAbort, { once: true });
  }
  const baseUrl = serverUrl.replace(/\/+$/, "");
  const queryString = buildPublicAgentsQueryString(options);
  const getUrl = `${baseUrl}/api/v1/public/agents${queryString ? `?${queryString}` : ""}`;
  try {
    let response = await fetch(getUrl, {
      method: "GET",
      signal: controller.signal,
    });

    // 兼容未升级到 GET /api/v1/public/agents 的旧版远端节点：仅 404 时回退 POST RPC
    if (response.status === 404) {
      response = await fetch(`${baseUrl}/rpc/getPublicAgents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options),
        signal: controller.signal,
      });
    }

    if (!response.ok) {
      throw new Error(`Remote fetch failed with status ${response.status}`);
    }

    const data = await response.json();
    return data as { data: Agent[]; hasMore?: boolean };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

/* -------------------------------------------------------------------------- */
/* Hook 主体                                                                  */
/* -------------------------------------------------------------------------- */

export function usePublicAgents({
  limit = 20,
  sortBy = "recommended",
  searchName = "",
  userId,
  imageOutputOnly = false,
  toolName,
  summary = false,
  initialData = [],
}: UsePublicAgentsOptions = {}) {
  // Public-agent discovery queries the single authoritative server
  // (configured currentServer first, falling back to runtimeOrigin).
  const currentServer = useCurrentServer();
  const currentUserId = useUserId();
  const dispatch = useAppDispatch();
  const { t } = useTranslation();

  const [state, setState] = useState<PublicAgentsState>({
    loading: initialData.length === 0,
    isRefreshing: initialData.length > 0,
    error: null,
    data: initialData,
  });

  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const pendingExcludedIdsRef = useRef<Set<string>>(new Set());

  const fetchData = useCallback(async () => {
    const uiOptions: UsePublicAgentsOptions = {
      limit,
      sortBy,
      searchName,
      userId,
      imageOutputOnly,
      toolName,
      summary,
    };
    const myReqId = ++requestIdRef.current;

    // 保留已有数据（如首页 SSR 预载的 9 条），同时用 isRefreshing 告知 UI 后台正在补拉全量
    setState((prev) => ({
      ...prev,
      loading: prev.data.length === 0,
      isRefreshing: prev.data.length > 0,
      error: null,
    }));

    const excludedIds = pendingExcludedIdsRef.current;
    // 只请求当前站点：public agents 由当前集群独立提供（数据同源），多 server 合并
    // 只增加等待与跨集群 tombstone/缓存互相污染（历史「explore 只有 6/9 个」误判根源之一）。
    const runtimeOrigin =
      typeof window !== "undefined" &&
      typeof window.location?.origin === "string" &&
      /^https?:\/\//.test(window.location.origin)
        ? window.location.origin
        : undefined;
    // currentServer 优先（配置的当前 server 是权威源；runtimeOrigin 仅在无配置时兜底）
    const targetServer =
      (typeof currentServer === "string" && currentServer.trim().length > 0
        ? currentServer.trim()
        : undefined) ?? runtimeOrigin;

    /* -------------------------- 1) 无远程时仅走本地 ----------------------- */

    let localResult: { data: Agent[]; tombstones: Array<Record<string, any>> } = {
      data: [],
      tombstones: [],
    };
    let localDataForUi: Agent[] = [];
    let localSortedForFallback: Agent[] = [];

    const readLocalSafe = async () => {
      try {
        return await fetchLocal(uiOptions);
      } catch {
        // 本地失败不阻塞远程
        return { data: [] as Agent[], tombstones: [] as Array<Record<string, any>> };
      }
    };

    // 若没有任何可用远程（离线或未配置），则只读本地并结束
    if (!targetServer) {
      localResult = await readLocalSafe();
      if (myReqId !== requestIdRef.current) return;

      localDataForUi =
        excludedIds.size > 0
          ? localResult.data.filter(
              (agent) => !matchesPublicAgentIdentifiers(agent, excludedIds)
            )
          : localResult.data;

      localSortedForFallback = planPublicAgentCatalogView({
        localAgents: localDataForUi,
        remoteAgents: [],
        hasAuthoritativeRemoteResult: false,
        currentUserId,
        options: uiOptions,
      }).localFallbackAgents;

      if (excludedIds.size > 0) {
        const stillPending = new Set(
          Array.from(excludedIds).filter((identifier) =>
            localResult.data.some((agent) =>
              matchesPublicAgentIdentifiers(agent, new Set([identifier]))
            )
          )
        );
        pendingExcludedIdsRef.current = stillPending;
      }
      setState((prev) => ({
        ...prev,
        data: localSortedForFallback,
        loading: false,
        isRefreshing: false,
      }));
      return;
    }

    /* -------------------------- 2) 远程优先渲染 + 本地异步对账 ------------- */

    try {
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      const remoteLimit = Math.min(REMOTE_CATALOG_LIMIT_CAP, Math.max(limit, 1));
      // 列表卡片只读摘要字段：登录态也保持 summary=true，避免 3x 体积膨胀；
      // 本地写入已在下方 `if (!summary)` 守卫，且 Redux 预填不会覆盖完整记录。
      const remoteOptions: UsePublicAgentsOptions = {
        ...uiOptions,
        limit: remoteLimit,
        summary: Boolean(summary),
      };

      let localSettled = false;
      const localPromise = readLocalSafe().then((res) => {
        localSettled = true;
        return res;
      });
      const remotePromise = fetchRemoteAgents(
        targetServer,
        remoteOptions,
        abortRef.current.signal
      );

      let remotePayload: { data: Agent[]; hasMore?: boolean } | null = null;
      let hasAuthoritativeRemoteResult = false;
      try {
        remotePayload = await remotePromise;
        hasAuthoritativeRemoteResult = true;
      } catch (fetchErr) {
        if (abortRef.current?.signal.aborted && isAbortError(fetchErr)) {
          return;
        }
      }

      if (myReqId !== requestIdRef.current) return;

      const rawRemoteData = dedupeRemotePublicAgents(
        (remotePayload?.data ?? [])
          .filter((agent: Agent) => !isTombstoneRecord(agent))
          .map((agent: Agent) => ({
            ...agent,
            originServer: targetServer,
          }))
      );

      // 远程先回且本地 IndexedDB 尚未扫完时，先立刻渲染远程权威列表，避免慢本地库阻塞首屏
      let paintedImmediateKey: string | null = null;
      if (hasAuthoritativeRemoteResult && !localSettled) {
        const immediateRemoteForUi =
          excludedIds.size > 0
            ? rawRemoteData.filter(
                (agent) => !matchesPublicAgentIdentifiers(agent, excludedIds)
              )
            : rawRemoteData;
        const immediatePlan = planPublicAgentCatalogView({
          localAgents: [],
          remoteAgents: immediateRemoteForUi,
          hasAuthoritativeRemoteResult: true,
          currentUserId,
          options: uiOptions,
        });
        paintedImmediateKey = immediatePlan.visibleAgents
          .map((agent) => getPublicAgentId(agent) ?? agent.id ?? "")
          .join(",");
        setState({
          loading: false,
          isRefreshing: false,
          error: null,
          data: immediatePlan.visibleAgents,
        });
      }

      localResult = await localPromise;
      if (myReqId !== requestIdRef.current) return;

      localDataForUi =
        excludedIds.size > 0
          ? localResult.data.filter(
              (agent) => !matchesPublicAgentIdentifiers(agent, excludedIds)
            )
          : localResult.data;

      if (!hasAuthoritativeRemoteResult) {
        localSortedForFallback = planPublicAgentCatalogView({
          localAgents: localDataForUi,
          remoteAgents: [],
          hasAuthoritativeRemoteResult: false,
          currentUserId,
          options: uiOptions,
        }).localFallbackAgents;
      }

      const remoteData = maskRemoteAgentsByLocalTombstones(
        rawRemoteData,
        localResult.tombstones ?? [],
        { currentUserId }
      );
      const remoteDataForUi =
        excludedIds.size > 0
          ? remoteData.filter(
              (agent) => !matchesPublicAgentIdentifiers(agent, excludedIds)
            )
          : remoteData;

      if (remoteData.length > 0) {
        // Full catalog: persist to clientDb as before.
        // Summary plaza cards: still soft-seed Redux only (via caller seed on
        // hover/open). Full clientDb write of summary rows can overwrite richer
        // records — keep that path gated to non-summary.
        if (!summary) {
          dispatch(cacheMergedUserDataThunk({ records: remoteData }));
        }
      }

      const viewPlan = planPublicAgentCatalogView({
        localAgents: localDataForUi ?? [],
        remoteAgents: remoteDataForUi,
        hasAuthoritativeRemoteResult,
        currentUserId,
        options: uiOptions,
      });

      /* -------------------------- 3) 条件化删除本地缓存 -------------------- */

      const canPruneScene =
        shouldPruneStalePublicAgentCache({
          searchName,
        }) && remotePayload?.hasMore !== true;

      if (
        canPruneScene &&
        viewPlan.pruneIds.length > 0 &&
        myReqId === requestIdRef.current
      ) {
        // 提示用户：本地残留但远程权威列表已不存在的公开 AI 正在被清理，
        // 避免「昨晚还在、今天突然没了」的无缘无故感。
        toast.info(
          t("publicAgents.removedFromPlaza", "{{count}} AI removed from the plaza", {
            count: viewPlan.pruneIds.length,
          }),
        );
        viewPlan.pruneIds.forEach((id) => {
          const localItem = localResult.data.find(
            (agent) => getPublicAgentId(agent) === id
          );
          const dbKey = getPublicAgentPruneDbKey(localItem);
          if (dbKey) {
            dispatch(remove(dbKey));
          }
        });
      }

      if (myReqId !== requestIdRef.current) return;

      if (excludedIds.size > 0) {
        const stillPending = new Set(
          Array.from(excludedIds).filter((identifier) => {
            const identifierSet = new Set([identifier]);
            return (
              localResult.data.some((agent) =>
                matchesPublicAgentIdentifiers(agent, identifierSet)
              ) ||
              remoteData.some((agent) =>
                matchesPublicAgentIdentifiers(agent, identifierSet)
              )
            );
          })
        );
        pendingExcludedIdsRef.current = stillPending;
      }

      // 默认推荐全量目录拉取成功后，同步回浏览器端共享 SSR store，
      // 避免首页（9 条）与 /explore 往返切页时再次闪回 9 条。
      const isDefaultRecommendedCatalog =
        hasAuthoritativeRemoteResult &&
        typeof window !== "undefined" &&
        !searchName &&
        !userId &&
        !imageOutputOnly &&
        !toolName &&
        sortBy === "recommended";
      if (
        isDefaultRecommendedCatalog &&
        viewPlan.visibleAgents.length > getSSRPublicAgents().length
      ) {
        setSSRPublicAgents(viewPlan.visibleAgents);
      }

      const finalKey = viewPlan.visibleAgents
        .map((agent) => getPublicAgentId(agent) ?? agent.id ?? "")
        .join(",");
      if (paintedImmediateKey === null || !hasAuthoritativeRemoteResult || localDataForUi.length > 0 || finalKey !== paintedImmediateKey) {
        setState({
          loading: false,
          isRefreshing: false,
          // 远程失败时（hasAuthoritative=false）必须显式标记 error，
          // 否则 error UI 永远无法覆盖「远程失败」场景。
          error: hasAuthoritativeRemoteResult
            ? null
            : new Error("public agents remote fetch failed"),
          data: viewPlan.visibleAgents,
        });
      }
    } catch (err: any) {
      if (isAbortError(err)) return;
      if (myReqId !== requestIdRef.current) return;

      // 远程失败：标记 error（UI 显示"加载失败+重试"），不再静默回退本地缓存——
      // 静默 fallback 是历史「explore 只有 6/9 个」误判的根源（缓存不完整还无提示）。
      // 已渲染数据保留（避免白屏闪烁），无数据时才用本地缓存兜底。
      setState((prev) => ({
        ...prev,
        data: prev.data.length > 0 ? prev.data : localSortedForFallback,
        loading: false,
        isRefreshing: false,
        error: new Error("public agents remote fetch failed"),
      }));
    }
  }, [
    limit,
    sortBy,
    searchName,
    userId,
    imageOutputOnly,
    toolName,
    summary,
    currentServer,
    currentUserId,
    dispatch,
  ]);

  useEffect(() => {
    fetchData();
    return () => {
      requestIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, [
    fetchData,
    imageOutputOnly,
    searchName,
    sortBy,
    toolName,
    summary,
    userId,
  ]);

  const retry = useCallback((excludedAgentIds: string[] = []) => {
    if (excludedAgentIds.length > 0) {
      pendingExcludedIdsRef.current = new Set([
        ...pendingExcludedIdsRef.current,
        ...excludedAgentIds.map((value) => String(value)),
      ]);
    }

    setState((prev) => {
      const nextData =
        excludedAgentIds.length > 0
          ? prev.data.filter(
              (agent) =>
                !matchesPublicAgentIdentifiers(
                  agent,
                  new Set(excludedAgentIds.map((value) => String(value)))
                )
            )
          : prev.data;
      return {
        ...prev,
        data: nextData,
        loading:
          excludedAgentIds.length === 0 &&
          nextData.length === 0,
        isRefreshing:
          excludedAgentIds.length === 0 &&
          nextData.length > 0,
        error: null,
      };
    });
    fetchData();
  }, [fetchData]);

  return { ...state, retry };
}
