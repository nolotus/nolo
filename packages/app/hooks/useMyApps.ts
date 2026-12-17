import type { AppCatalogFields } from "core/appCatalog";
import { useRemoteServer } from "app/settings/storeRuntimeServer";
import { useState, useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { isAbortError } from "core/abortError";
import { useAppDispatch } from "app/store";
import { useToken, useUserId } from "identity";
import { resolveAppRouteKey } from "app/utils/appKeys";
import { fetchOwnedApps } from "app/fetchOwnedApps";
import type { AppSummary, AppVisibility, CustomDomain } from "app/types/appSummary";

type AccessibleAppListResponse = {
  workers?: Array<AppCatalogFields & {
    userFriendlyName?: string;
    name?: string;
    url?: string | null;
    appId?: string;
    appKey?: string;
    spaceId?: string | null;
    customUrl?: string;
    modifiedOn?: string;
    visibility?: AppVisibility;
  }>;
};

export type CloudflareDomainConnection = {
  resourceId: string;
  displayName: string;
};

export type CloudflareDnsConfigResult = {
  ok: boolean;
  error?: string;
  code?: string;
  url?: string;
  pendingDns?: boolean;
  zoneName?: string;
  created?: number;
  updated?: number;
  unchanged?: number;
};

type DomainMutationResponse = {
  url?: string;
  mode?: string;
  pendingDns?: boolean;
  aRecords?: string[];
  cnameTargets?: string[];
  cloudflare?: {
    resourceId?: string;
    zoneId?: string;
    zoneName?: string;
    created?: number;
    updated?: number;
    unchanged?: number;
    deleted?: number;
  };
  error?: {
    message?: string;
    code?: string;
  };
};

type DomainListResponse = {
  domains?: CustomDomain[];
  cloudflareConnections?: CloudflareDomainConnection[];
};

export function useMyAppListData(
  spaceId?: string | null,
  options: { enabled?: boolean } = {}
) {
  const dispatch = useAppDispatch();
  const userId = useUserId();
  const currentToken = useToken();
  const server = useRemoteServer();

  const [apps, setApps] = useState<AppSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = options.enabled ?? true;
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const fetchApps = useCallback(async () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (!enabled || !userId) return;
    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      if (!spaceId) {
        const ownedApps = (await dispatch(
          fetchOwnedApps({
            userId,
            server,
            limit: 200,
            authToken: currentToken,
          })
        ).unwrap()) as AppSummary[];
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        setApps(ownedApps);
        return;
      }
      const res = await fetch(`${server}/api/app/list`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ spaceId }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`获取应用列表失败 (${res.status})`);
      const json = (await res.json()) as AccessibleAppListResponse;
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;
      const workers: AppSummary[] = (json.workers ?? []).map((w: any) => ({
        name: w.userFriendlyName ?? w.name ?? w.appId ?? w.appKey ?? "Untitled App",
        url: w.url ?? null,
        sourceKind: w.sourceKind,
        capabilities: w.capabilities,
        framework: w.framework,
        deploymentState: w.deploymentState,
        appId: w.appId,
        appKey: w.appKey ?? resolveAppRouteKey(undefined, w.appId) ?? undefined,
        spaceId: w.spaceId ?? null,
        customUrl: w.customUrl,
        modifiedOn: w.modifiedOn,
        visibility: w.visibility ?? "private",
        deployMode: "platform",
      }));
      setApps(workers);
    } catch (err: any) {
      if (controller.signal.aborted || seq !== requestSeqRef.current || isAbortError(err)) {
        return;
      }
      if (err?.message === "APP_IDENTITY_COLLISION") setApps([]);
      setError(err?.message || "加载失败");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (seq === requestSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [dispatch, enabled, userId, currentToken, server, spaceId]);

  useEffect(() => {
    if (!enabled) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      requestSeqRef.current += 1;
      setLoading(false);
      return;
    }
    void fetchApps();
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      requestSeqRef.current += 1;
    };
  }, [enabled, fetchApps]);

  return {
    apps,
    setApps,
    loading,
    error,
    fetchApps,
  };
}

interface UseMyAppActionsOptions {
  setApps: Dispatch<SetStateAction<AppSummary[]>>;
}

export function useMyAppActions({ setApps }: UseMyAppActionsOptions) {
  const currentToken = useToken();
  const server = useRemoteServer();
  const [cloudflareConnections, setCloudflareConnections] = useState<CloudflareDomainConnection[]>([]);
  const resolveAppServer = useCallback(
    (app: Pick<AppSummary, "serverOrigin"> | null | undefined) =>
      app?.serverOrigin?.trim() || server,
    [server]
  );

  const postAppMutation = useCallback(
    async <TResponse>(
      app: Pick<AppSummary, "serverOrigin"> | null | undefined,
      path: string,
      body: Record<string, unknown>,
      options?: { treat404AsOk?: boolean }
    ): Promise<{
      ok: boolean;
      status: number | null;
      data: TResponse;
    }> => {
      const targetServer = resolveAppServer(app);
      if (!currentToken || !targetServer) {
        return { ok: false, status: null, data: {} as TResponse };
      }
      try {
        const res = await fetch(`${targetServer}${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${currentToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as TResponse;
        return {
          ok: res.ok || (options?.treat404AsOk === true && res.status === 404),
          status: res.status,
          data,
        };
      } catch {
        return {
          ok: false,
          status: null,
          data: {} as TResponse,
        };
      }
    },
    [currentToken, resolveAppServer]
  );

  const deleteApp = useCallback(
    async (app: Pick<AppSummary, "name" | "appId" | "appKey" | "serverOrigin">): Promise<boolean> => {
      const name = app.name;
      const appId = app.appId;
      if (!currentToken || (!appId && !name)) return false;
      try {
        const result = await postAppMutation<Record<string, unknown>>(
          app,
          "/api/app/delete",
          appId ? { appId, name } : { name },
          { treat404AsOk: true }
        );
        if (!result.ok) return false;
        setApps((prev) =>
          prev.filter((app) =>
            appId ? app.appId !== appId : app.name !== name
          )
        );
        return true;
      } catch {
        return false;
      }
    },
    [currentToken, postAppMutation, setApps]
  );

  const shareApp = useCallback(
    async (
      app: Pick<AppSummary, "appId" | "serverOrigin">,
      visibility: AppVisibility
    ): Promise<boolean> => {
      const appId = app.appId;
      if (!currentToken || !appId) return false;
      try {
        const result = await postAppMutation<Record<string, unknown>>(
          app,
          "/api/app/share",
          { appId, visibility }
        );
        if (!result.ok) return false;
        setApps((prev) =>
          prev.map((a) => (a.appId === appId ? { ...a, visibility } : a))
        );
        return true;
      } catch {
        return false;
      }
    },
    [currentToken, postAppMutation, setApps]
  );

  const bindDomain = useCallback(
    async (
      app: Pick<AppSummary, "appId" | "serverOrigin">,
      hostname: string
    ): Promise<{
      ok: boolean;
      url?: string;
      error?: string;
      code?: string;
      mode?: string;
      pendingDns?: boolean;
      aRecords?: string[];
      cnameTargets?: string[];
    }> => {
      const appId = app.appId;
      if (!currentToken || !appId) return { ok: false, error: "未登录" };
      try {
        const result = await postAppMutation<DomainMutationResponse>(
          app,
          "/api/app/domain/bind",
          { appId, hostname }
        );
        const data = result.data;
        if (!result.ok) {
          return {
            ok: false,
            error: data?.error?.message || `绑定失败 (${result.status ?? "network"})`,
            code: data?.error?.code,
          };
        }
        const domainData = data ?? {};
        setApps((prev) =>
          prev.map((app) =>
            app.appId === appId && !domainData.pendingDns
              ? { ...app, customUrl: domainData.url ?? app.customUrl }
              : app
          )
        );
        return {
          ok: true,
          url: domainData.url,
          mode: domainData.mode,
          pendingDns: domainData.pendingDns,
          aRecords: Array.isArray(domainData.aRecords) ? domainData.aRecords : [],
          cnameTargets: Array.isArray(domainData.cnameTargets) ? domainData.cnameTargets : [],
        };
      } catch (error: any) {
        return { ok: false, error: error?.message || "绑定失败" };
      }
    },
    [currentToken, postAppMutation, setApps]
  );

  const unbindDomain = useCallback(
    async (
      app: Pick<AppSummary, "appId" | "serverOrigin">,
      hostname: string
    ): Promise<{ ok: boolean; error?: string }> => {
      const appId = app.appId;
      if (!currentToken || !appId) return { ok: false, error: "未登录" };
      try {
        const result = await postAppMutation<DomainMutationResponse>(
          app,
          "/api/app/domain/unbind",
          { appId, hostname }
        );
        const data = result.data;
        if (!result.ok) {
          return {
            ok: false,
            error: data?.error?.message || `解绑失败 (${result.status ?? "network"})`,
          };
        }
        setApps((prev) =>
          prev.map((app) =>
            app.appId === appId && app.customUrl === `https://${hostname}`
              ? { ...app, customUrl: app.url ?? undefined }
              : app
          )
        );
        return { ok: true };
      } catch (error: any) {
        return { ok: false, error: error?.message || "解绑失败" };
      }
    },
    [currentToken, postAppMutation, setApps]
  );

  const listDomains = useCallback(
    async (app: Pick<AppSummary, "appId" | "serverOrigin">): Promise<CustomDomain[]> => {
      const appId = app.appId;
      if (!currentToken || !appId) return [];
      try {
        const targetServer = resolveAppServer(app);
    if (!targetServer) return [];
    const res = await fetch(`${targetServer}/api/app/domain/list`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${currentToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ appId }),
        });
        const data = (await res.json().catch(() => ({}))) as DomainListResponse;
        if (!res.ok) return [];
        const domains = Array.isArray(data?.domains) ? data.domains : [];
        const nextCf = Array.isArray(data?.cloudflareConnections) ? data.cloudflareConnections : [];
        setCloudflareConnections((prev) => {
          if (
            prev.length === nextCf.length &&
            prev.every(
              (item, idx) =>
                item.resourceId === nextCf[idx]?.resourceId &&
                item.displayName === nextCf[idx]?.displayName
            )
          ) {
            return prev;
          }
          return nextCf;
        });
        const activeDomain = domains.find((domain: CustomDomain) => !domain.pendingDns);
        if (activeDomain?.url) {
          setApps((prev) =>
            prev.map((app) =>
              app.appId === appId ? { ...app, customUrl: activeDomain.url } : app
            )
          );
        }
        return domains;
      } catch {
        return [];
      }
    },
    [currentToken, resolveAppServer, setApps]
  );

  const configureCloudflareDns = useCallback(
    async (
      app: Pick<AppSummary, "appId" | "serverOrigin">,
      hostname: string,
      resourceId?: string
    ): Promise<CloudflareDnsConfigResult> => {
      const appId = app.appId;
      if (!currentToken || !appId) return { ok: false, error: "未登录" };
      try {
        const result = await postAppMutation<DomainMutationResponse>(
          app,
          "/api/app/domain/cloudflare-dns",
          { appId, hostname, ...(resourceId ? { resourceId } : {}) }
        );
        const data = result.data;
        if (!result.ok) {
          return {
            ok: false,
            error: data?.error?.message || `配置 Cloudflare DNS 失败 (${result.status ?? "network"})`,
            code: data?.error?.code,
          };
        }
        if (data && !data.pendingDns && data.url) {
          setApps((prev) =>
            prev.map((item) =>
              item.appId === appId ? { ...item, customUrl: data.url ?? item.customUrl } : item
            )
          );
        }
        return {
          ok: true,
          url: data?.url,
          pendingDns: data?.pendingDns,
          zoneName: data?.cloudflare?.zoneName,
          created: data?.cloudflare?.created,
          updated: data?.cloudflare?.updated,
          unchanged: data?.cloudflare?.unchanged,
        };
      } catch (error: any) {
        return { ok: false, error: error?.message || "配置 Cloudflare DNS 失败" };
      }
    },
    [currentToken, postAppMutation, setApps]
  );

  return {
    deleteApp,
    shareApp,
    bindDomain,
    unbindDomain,
    listDomains,
    cloudflareConnections,
    configureCloudflareDns,
  };
}
